import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { Project, User } from '../../shared/types';
import { createApp } from '../src/app';
import { createToken } from '../src/auth';
import { openDb } from '../src/db';
import { Store } from '../src/store';

let db: ReturnType<typeof openDb>;
let store: Store;
let server: Server;
let base: string;
let cookie: string;
let mia: User;
let project: Project;

async function listen(accounts: boolean) {
  server = createApp(store, { accounts }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
}

const send = (method: string, url: string, headers: Record<string, string>, body?: unknown) =>
  fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'bm', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const admin = (method: string, url: string, body?: unknown) => send(method, url, { Cookie: cookie }, body);
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const status = async (token: string) => (await send('GET', '/v1/projects', bearer(token))).status;
const make = (userId = mia.id, expiresAt: string | null = null, readOnly = false) => createToken(store, userId, { name: 'Script', readOnly, expiresAt });

beforeEach(async () => {
  db = openDb(':memory:');
  store = new Store(db);
  await listen(true);
  const setup = await send('POST', '/auth/setup', {}, { username: 'boss', displayName: 'Boss', password: 'correct horse' });
  cookie = setup.headers.get('set-cookie')!.split(';')[0];
  mia = await (await admin('POST', '/admin/users', { username: 'mia', displayName: 'Mia', password: 'password1', role: 'manager' })).json();
  project = await (await admin('POST', '/v1/projects', { name: 'Private', key: 'PRI' })).json();
});
afterEach(() => server.close());

it('runs a request as the owner of the token and stores only its hash', async () => {
  const { token } = make();
  expect((await (await send('GET', '/auth/state', bearer(token))).json()).user.username).toBe('mia');
  expect((await send('GET', '/v1/projects', { Authorization: `bearer ${token}` })).status).toBe(200);
  expect(JSON.stringify(db.prepare('SELECT * FROM access_tokens').all())).not.toContain(token);
});

it('refuses bad, expired and revoked tokens, also next to a valid cookie', async () => {
  const expired = make(mia.id, new Date(Date.now() - 1000).toISOString());
  const revoked = make();
  expect(await status(revoked.token)).toBe(200);
  expect(store.deleteToken(mia.id + 1, revoked.id)).toBe(false);
  expect(store.deleteToken(mia.id, revoked.id)).toBe(true);
  expect(await status(make(mia.id, new Date(Date.now() + 60_000).toISOString()).token)).toBe(200);
  for (const value of ['Bearer', 'Bearer nope', `Bearer ${expired.token}`, `Bearer ${revoked.token}`]) {
    expect((await send('GET', '/v1/projects', { Authorization: value, Cookie: cookie })).status, value).toBe(401);
  }
});

it('uses the token, not the cookie, when a request has both', async () => {
  const res = await send('GET', '/v1/projects', { ...bearer(make().token), Cookie: cookie });
  expect(await res.json()).toEqual([]);
});

it('gives a token exactly the project access of its owner', async () => {
  const { token } = make();
  const items = `/v1/projects/${project.id}/items`;
  const add = () => send('POST', items, bearer(token), { title: 'Try' });
  expect((await send('GET', items, bearer(token))).status).toBe(404);
  store.setMember(project.id, mia.id, 'viewer');
  expect((await send('GET', items, bearer(token))).status).toBe(200);
  expect((await add()).status).toBe(403);
  store.setMember(project.id, mia.id, 'editor');
  expect((await add()).status).toBe(201);
});

it('stops the tokens of a disabled user for good', async () => {
  const { token } = make();
  await admin('PATCH', `/admin/users/${mia.id}`, { disabled: true });
  expect(await status(token)).toBe(401);
  await admin('PATCH', `/admin/users/${mia.id}`, { disabled: false });
  expect(await status(token)).toBe(401);
});

it('stops the tokens of a user whose password is reset, and nobody else\'s', async () => {
  const { token } = make();
  const other = make(store.getCredentials('boss')!.id);
  expect((await admin('POST', `/admin/users/${mia.id}/password`, { password: 'password2' })).status).toBe(204);
  expect(await status(token)).toBe(401);
  expect(await status(other.token)).toBe(200);
});

it('stops your tokens when you change your own password, and nobody else\'s', async () => {
  const boss = make(store.getCredentials('boss')!.id);
  const other = make();
  expect((await admin('POST', '/auth/password', { current: 'wrong one', next: 'new password' })).status).toBe(400);
  expect(await status(boss.token)).toBe(200);
  expect((await admin('POST', '/auth/password', { current: 'correct horse', next: 'new password' })).status).toBe(204);
  expect(await status(boss.token)).toBe(401);
  expect(await status(other.token)).toBe(200);
});

it('lets a read-only token read but not change anything', async () => {
  const boss = store.getCredentials('boss')!.id;
  const { token } = make(boss, null, true);
  const items = `/v1/projects/${project.id}/items`;
  expect((await send('GET', items, bearer(token))).status).toBe(200);
  // Refused for every path and method, so routes added later are covered too.
  for (const [method, url] of [
    ['POST', '/v1/projects'],
    ['POST', items],
    ['PATCH', `/v1/projects/${project.id}`],
    ['PUT', `/v1/projects/${project.id}/rank`],
    ['DELETE', `/v1/projects/${project.id}`],
    ['POST', `/projects/${project.id}/import`],
    ['POST', '/not-a-route'],
  ]) {
    const res = await send(method, url, { ...bearer(token), Cookie: cookie }, { title: 'No', name: 'No', key: 'NO' });
    expect([res.status, (await res.json()).error], `${method} ${url}`).toEqual([403, 'This access token is read-only']);
  }
  expect((await admin('GET', `/v1/projects/${project.id}`)).status).toBe(200);
  expect((await send('POST', items, bearer(make(boss).token), { title: 'Yes' })).status).toBe(201);
});

it('refuses tokens on admin, backup, password and token routes, even for administrators', async () => {
  const { token } = make(store.getCredentials('boss')!.id);
  for (const [method, url] of [
    ['GET', '/admin/users'],
    ['POST', '/admin/users'],
    ['PATCH', `/admin/users/${mia.id}`],
    ['POST', `/admin/users/${mia.id}/password`],
    ['GET', '/admin/backup'],
    ['GET', '/backup'],
    ['GET', '/BACKUP/'],
    ['POST', '/auth/password'],
    ['GET', '/auth/tokens'],
    ['POST', '/auth/tokens'],
    ['DELETE', '/auth/tokens/1'],
    ['POST', '/auth/login'],
    ['POST', '/auth/logout'],
  ]) {
    const res = await send(method, url, { ...bearer(token), Cookie: cookie }, method === 'GET' ? undefined : {});
    expect([res.status, (await res.json()).error], `${method} ${url}`).toEqual([403, 'Access tokens cannot be used for this']);
  }
  expect((await admin('GET', '/admin/users')).status).toBe(200);
  expect((await admin('GET', '/backup')).status).toBe(200);
});

it('lets people create, list and revoke only their own tokens', async () => {
  const before = Date.now();
  const res = await admin('POST', '/auth/tokens', { name: ' Nightly ', readOnly: true, expiresInDays: 30 });
  expect(res.status).toBe(201);
  const { id, token } = await res.json();
  expect(await status(token)).toBe(200);
  expect((await send('POST', '/v1/projects', bearer(token), { name: 'No' })).status).toBe(403);

  const others = make();
  const list = await (await admin('GET', '/auth/tokens')).json();
  expect(list).toEqual([{ id, name: 'Nightly', readOnly: true, createdAt: expect.any(String), expiresAt: expect.any(String) }]);
  expect(Math.round((Date.parse(list[0].expiresAt) - before) / 86_400_000)).toBe(30);

  expect((await admin('DELETE', `/auth/tokens/${others.id}`)).status).toBe(404);
  expect(await status(others.token)).toBe(200);
  expect((await admin('DELETE', `/auth/tokens/${id}`)).status).toBe(204);
  expect(await status(token)).toBe(401);
  expect(await (await admin('GET', '/auth/tokens')).json()).toEqual([]);
});

it('checks new tokens and needs someone signed in', async () => {
  const good = { name: 'Script', readOnly: false, expiresInDays: null };
  for (const bad of [{ name: ' ' }, { readOnly: undefined }, { expiresInDays: 0 }, { expiresInDays: 1e9 }, { expiresInDays: undefined }]) {
    expect((await admin('POST', '/auth/tokens', { ...good, ...bad })).status, JSON.stringify(bad)).toBe(400);
  }
  expect((await admin('POST', '/auth/tokens', good)).status).toBe(201);
  expect((await send('GET', '/auth/tokens', {})).status).toBe(401);
  expect((await send('POST', '/auth/tokens', {}, good)).status).toBe(401);
  expect((await send('DELETE', '/auth/tokens/1', {})).status).toBe(401);
});

it('ignores tokens when sign-in is off', async () => {
  server.close();
  await listen(false);
  expect(await status('nope')).toBe(200);
  expect((await send('GET', '/auth/tokens', {})).status).toBe(404);
});
