import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { Attachment, Item, Project, User } from '../../shared/types';
import { createApp } from '../src/app';
import { createToken, hashPassword } from '../src/auth';
import { openDb } from '../src/db';
import { Store } from '../src/store';
import { exportJson } from '../src/transfer';

let db: ReturnType<typeof openDb>;
let store: Store;
let server: Server;
let base: string;
let boss: User;
let mia: User;
let project: Project;
let item: Item;
let files: string;

const as = (user: User, readOnly = false) => createToken(store, user.id, { name: 'Test', readOnly, expiresAt: null }).token;
const send = (method: string, url: string, token: string, body?: Buffer | string, type = 'application/octet-stream') =>
  fetch(base + url, {
    method,
    headers: { 'X-Requested-With': 'bm', Authorization: `Bearer ${token}`, ...(body !== undefined && { 'Content-Type': type }) },
    body: body as BodyInit | undefined,
  });
const upload = (token: string, name: string, body: Buffer | string = 'hello') => send('POST', `${files}?name=${encodeURIComponent(name)}`, token, body);
const error = async (res: Response) => [res.status, (await res.json()).error];

beforeEach(async () => {
  db = openDb(':memory:');
  store = new Store(db);
  const person = (username: string) => store.createUser({ username, displayName: username.toUpperCase(), passwordHash: hashPassword('password1'), role: 'manager' });
  boss = person('boss');
  mia = person('mia');
  server = createApp(store, { accounts: true }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  const post = (url: string, body: unknown) => send('POST', url, as(boss), JSON.stringify(body), 'application/json').then((r) => r.json());
  project = await post('/projects', { name: 'Files', key: 'FIL' });
  item = await post(`/projects/${project.id}/items`, { title: 'With files' });
  files = `/projects/${project.id}/items/${item.id}/attachments`;
});
afterEach(() => server.close());

it('gives back exactly the bytes that were uploaded', async () => {
  const token = as(boss);
  const data = Buffer.from([0, 255, 13, 10, 128, 0]);
  const res = await upload(token, 'C:\\temp\\Café “plan”.bin', data);
  expect(res.status).toBe(201);
  const made: Attachment = await res.json();
  expect(made).toEqual({ id: made.id, itemId: item.id, userId: boss.id, userName: 'BOSS', name: 'Café “plan”.bin', size: 6, createdAt: expect.any(String) });
  expect(await (await send('GET', files, token)).json()).toEqual([made]);

  const file = await send('GET', `${files}/${made.id}`, token);
  expect(Buffer.from(await file.arrayBuffer())).toEqual(data);
  expect(file.headers.get('content-disposition')).toContain(`filename*=UTF-8''${encodeURIComponent('Café “plan”.bin')}`);

  expect((await upload(token, 'empty.txt', Buffer.alloc(0))).status).toBe(201);
  expect((await send('DELETE', `${files}/${made.id}`, token)).status).toBe(204);
  expect((await send('GET', `${files}/${made.id}`, token)).status).toBe(404);
});

it('always serves a file as a download', async () => {
  const token = as(boss);
  for (const name of ['page.html', 'image.svg', 'script.js', 'doc.pdf']) {
    const { id } = await (await upload(token, name, '<script>alert(1)</script>')).json();
    const { headers } = await send('GET', `${files}/${id}`, token);
    expect(headers.get('content-disposition'), name).toBe(`attachment; filename="${name}"; filename*=UTF-8''${name}`);
    expect(headers.get('content-type'), name).toBe('application/octet-stream');
    expect(headers.get('x-content-type-options'), name).toBe('nosniff');
  }
});

it('sends names with accents, quotes and other scripts safely', async () => {
  const token = as(boss);
  for (const [name, header] of [
    ['Café.txt', `filename="Caf_.txt"; filename*=UTF-8''Caf%C3%A9.txt`],
    [`it's "50%" (1)*.txt`, `filename="it's _50__ (1)*.txt"; filename*=UTF-8''it%27s%20%2250%25%22%20%281%29%2A.txt`],
    ['計画.txt', `filename="__.txt"; filename*=UTF-8''%E8%A8%88%E7%94%BB.txt`],
  ]) {
    const { id } = await (await upload(token, name)).json();
    expect((await send('GET', `${files}/${id}`, token)).headers.get('content-disposition')).toBe(`attachment; ${header}`);
  }
});

it('takes files up to 10 MB and says why a larger one is refused', async () => {
  const token = as(boss);
  const limit = 10 * 1024 * 1024;
  expect((await upload(token, 'fits.bin', Buffer.alloc(limit))).status).toBe(201);
  expect(await error(await upload(token, 'large.bin', Buffer.alloc(limit + 1)))).toEqual([413, 'This is too large. The limit is 10 MB']);
  expect(store.listAttachments(item.id).map((a) => a.name)).toEqual(['fits.bin']);
});

it('refuses a bad name or the wrong kind of body', async () => {
  const token = as(boss);
  for (const name of ['', ' ', 'folder/', 'a\r\nb.txt', 'x'.repeat(201)]) expect((await upload(token, name)).status, JSON.stringify(name)).toBe(400);
  expect((await send('POST', files, token, 'hello')).status).toBe(400);
  expect(await error(await send('POST', `${files}?name=a.json`, token, '{}', 'application/json'))).toEqual([400, expect.stringContaining('application/octet-stream')]);
  expect(store.listAttachments(item.id)).toEqual([]);
});

it('refuses names that hide their real ending, and takes other scripts', async () => {
  const token = as(boss);
  for (const code of [0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069])
    expect(await error(await upload(token, `inv${String.fromCodePoint(code)}fdp.exe`)), code.toString(16)).toEqual([400, expect.stringContaining('direction of the text')]);
  // The last one has a right-to-left mark, which such names can really need.
  const names = ['تقرير.pdf', 'דוח 2026.pdf', '計画.txt', 'गणना.txt', 'דוח\u200f.pdf'];
  for (const name of names) expect((await upload(token, name)).status, name).toBe(201);
  expect(store.listAttachments(item.id).map((a) => a.name)).toEqual(names);
});

it('refuses a file when all files together would be over the limit', async () => {
  const small = createApp(store, { accounts: true, filesLimitMb: 1 }).listen(0, '127.0.0.1');
  await new Promise((resolve) => small.once('listening', resolve));
  const usual = base;
  base = `http://127.0.0.1:${(small.address() as AddressInfo).port}/api/v1`;
  try {
    const token = as(boss);
    const half = Buffer.alloc(512 * 1024);
    const { id } = await (await upload(token, 'one.bin', half)).json();
    // Another project counts too.
    const other = store.createProject({ key: 'OTH', name: 'Other', ownerId: boss.id });
    const there = `/projects/${other}/items/${store.createItem(other, { title: 'Other' }, boss.id)}/attachments`;
    expect((await send('POST', `${there}?name=two.bin`, token, half)).status).toBe(201);
    expect(await error(await upload(token, 'three.bin', 'x'))).toEqual([413, expect.stringContaining('together can take 1 MB')]);
    expect((await send('GET', `${files}/${id}`, token)).status).toBe(200);
    await send('DELETE', `${files}/${id}`, token);
    expect((await upload(token, 'three.bin', half)).status).toBe(201);
  } finally {
    base = usual;
    small.close();
  }
});

it('follows the access to the project', async () => {
  const { id } = await (await upload(as(boss), 'secret.txt')).json();
  const token = as(mia);
  const tries = async (t = token) => [
    (await send('GET', files, t)).status,
    (await send('GET', `${files}/${id}`, t)).status,
    (await upload(t, 'mine.txt')).status,
    (await send('DELETE', `${files}/${id}`, t)).status,
  ];
  expect(await tries()).toEqual([404, 404, 404, 404]);
  store.setMember(project.id, mia.id, 'viewer');
  expect(await tries()).toEqual([200, 200, 403, 403]);
  store.setMember(project.id, mia.id, 'editor');
  expect(await tries(as(mia, true))).toEqual([200, 200, 403, 403]);
  expect((await fetch(`${base}${files}/${id}`)).status).toBe(401);

  // Through a project or item it does not belong to.
  const own = await (await send('POST', '/projects', token, JSON.stringify({ name: 'Own', key: 'OWN' }), 'application/json')).json();
  store.removeMember(project.id, mia.id);
  const other = await (await send('POST', `/projects/${own.id}/items`, token, '{"title":"Mine"}', 'application/json')).json();
  for (const itemId of [item.id, other.id]) expect((await send('GET', `/projects/${own.id}/items/${itemId}/attachments/${id}`, token)).status).toBe(404);
});

it('removes files with their item and leaves them out of the JSON export', async () => {
  await upload(as(boss), 'kept-out.txt');
  expect(JSON.stringify(exportJson(store, store.board(store.listProjects(boss)[0])))).not.toContain('kept-out.txt');
  store.deleteItem(item.id, boss.id);
  expect(db.prepare('SELECT count(*) FROM attachments').pluck().get()).toBe(0);
});
