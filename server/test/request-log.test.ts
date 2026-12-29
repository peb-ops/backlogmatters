import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterEach, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { createToken, hashPassword } from '../src/auth';
import { openDb } from '../src/db';
import { Store } from '../src/store';

let server: Server;
let base: string;
let lines: string[];
let store: Store;

async function start(accounts: boolean) {
  lines = [];
  store = new Store(openDb(':memory:'));
  server = createApp(store, { accounts, log: (line) => lines.push(line) }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
/** The line is written once the response is out, which can be just after the client has it. */
async function logged(count: number): Promise<string[]> {
  for (let i = 0; i < 100 && lines.length < count; i++) await new Promise((r) => setTimeout(r, 10));
  return lines.map((l) => l.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z /, '').replace(/ \d+ms/, ' #ms'));
}
const send = (method: string, path: string, body?: unknown, headers = {}) =>
  fetch(base + path, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'bm', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });

afterEach(() => server.close());

it('writes one line per API request, without a name when sign-in is off', async () => {
  await start(false);
  await send('GET', '/api/v1/projects');
  await send('GET', '/api/v1/items/999');
  await send('GET', '/not-the-api');
  await send('POST', '/api/v1/projects', { name: 'Log', key: 'LOG' });
  expect(await logged(3)).toEqual(['GET /api/v1/projects 200 #ms', 'GET /api/v1/items/999 404 #ms', 'POST /api/v1/projects 201 #ms']);
});

it('names the user when sign-in is on, and never logs secrets or contents', async () => {
  await start(true);
  const mia = store.createUser({ username: 'mia', displayName: 'Mia Secretname', passwordHash: hashPassword('password1'), role: 'admin' });
  const { token } = createToken(store, mia.id, { name: 'Secrettoken', readOnly: false, expiresAt: null });
  const auth = { Authorization: `Bearer ${token}` };
  await send('GET', '/api/v1/search?q=secretword', undefined, auth);
  await send('POST', '/api/v1/projects', { name: 'Secretproject', key: 'SEC' }, auth);
  await send('GET', '/api/v1/projects', undefined, { Authorization: 'Bearer secretwrong' });
  const cookie = (await send('POST', '/api/auth/login', { username: 'mia', password: 'password1' })).headers.get('set-cookie')!;
  await send('POST', '/api/auth/login', { username: 'secrettypo', password: 'secretpass' });
  await send('GET', '/api/v1/projects', undefined, { Cookie: cookie.split(';')[0] });
  expect(await logged(6)).toEqual([
    'GET /api/v1/search 200 #ms mia',
    'POST /api/v1/projects 201 #ms mia',
    'GET /api/v1/projects 401 #ms',
    'POST /api/auth/login 200 #ms',
    'POST /api/auth/login 401 #ms',
    'GET /api/v1/projects 200 #ms mia',
  ]);
  const all = lines.join('\n');
  for (const secret of [token, cookie.split(/[=;]/)[1], 'password1']) expect(all).not.toContain(secret);
  expect(all).not.toMatch(/secret/i);
});
