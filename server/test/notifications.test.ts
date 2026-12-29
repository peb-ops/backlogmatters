import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { Item, User } from '../../shared/types';
import { createApp } from '../src/app';
import { createToken, hashPassword } from '../src/auth';
import { openDb } from '../src/db';
import { Store } from '../src/store';
import { importCsv } from '../src/transfer';

let db: ReturnType<typeof openDb>;
let store: Store;
let server: Server;
let base: string;
let boss: User, mia: User, ben: User, outsider: User;
let projectId: number;

async function start(accounts: boolean) {
  server = createApp(store, { accounts }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
}
async function send(method: string, url: string, user: User | null, body?: unknown) {
  const auth = user ? { Authorization: `Bearer ${createToken(store, user.id, { name: 'Test', readOnly: false, expiresAt: null }).token}` } : {};
  const res = await fetch(base + url, {
    method,
    headers: { 'X-Requested-With': 'bm', 'Content-Type': 'application/json', ...auth } as Record<string, string>,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(res.ok, `${method} ${url}: ${res.status}`).toBe(true);
  return res.status === 204 ? undefined : res.json();
}
const create = (user: User, more = {}): Promise<Item> => send('POST', `/v1/projects/${projectId}/items`, user, { title: 'Item', ...more });
const comment = (item: Item, user: User | null) => send('POST', `/v1/projects/${projectId}/items/${item.id}/comments`, user, { body: 'Hello' });
/** Who was told what since the last call, such as "boss > mia: assigned". */
function told(): string[] {
  const rows = db
    .prepare(
      `SELECT a.username || ' > ' || u.username || ': ' || CASE WHEN n.comment_id IS NULL THEN 'assigned' ELSE 'comment' END
       FROM notifications n JOIN users u ON u.id = n.user_id JOIN users a ON a.id = n.actor_id ORDER BY u.username`,
    )
    .pluck()
    .all() as string[];
  db.exec('DELETE FROM notifications');
  return rows;
}

beforeEach(async () => {
  db = openDb(':memory:');
  store = new Store(db);
  const person = (username: string, role: User['role'] = 'manager') =>
    store.createUser({ username, displayName: username, passwordHash: hashPassword('password1'), role });
  boss = person('boss', 'admin');
  mia = person('mia');
  ben = person('ben');
  outsider = person('outsider');
  projectId = store.createProject({ key: 'NOT', name: 'Notify', ownerId: mia.id });
  store.setMember(projectId, ben.id, 'editor');
  await start(true);
});
afterEach(() => server.close());

it('tells someone who is assigned an item, once', async () => {
  const item = await create(mia, { assigneeId: ben.id });
  expect(told()).toEqual(['mia > ben: assigned']);
  await send('PATCH', `/v1/items/${item.id}`, mia, { assigneeId: ben.id, title: 'Same person' });
  await send('PATCH', `/v1/items/${item.id}`, mia, { title: 'Nothing about people' });
  await send('PATCH', `/v1/items/${item.id}`, mia, { assigneeId: null });
  expect(told()).toEqual([]);
  await send('PATCH', `/v1/items/${item.id}`, boss, { assigneeId: mia.id });
  expect(told()).toEqual(['boss > mia: assigned']);
});

it('tells the creator, the assignee and earlier commenters about a comment, each once', async () => {
  const item = await create(mia);
  await comment(item, ben);
  expect(told()).toEqual(['ben > mia: comment']);
  await send('PATCH', `/v1/items/${item.id}`, mia, { assigneeId: ben.id });
  told();
  // Ben is both the assignee and an earlier commenter. The administrator sees every project.
  await comment(item, boss);
  expect(told()).toEqual(['boss > ben: comment', 'boss > mia: comment']);
  await comment(item, mia);
  expect(told()).toEqual(['mia > ben: comment', 'mia > boss: comment']);
});

it('never tells you about what you did yourself', async () => {
  const item = await create(mia, { assigneeId: mia.id });
  await comment(item, mia);
  await comment(item, mia);
  await send('PATCH', `/v1/items/${item.id}`, mia, { assigneeId: null });
  await send('PATCH', `/v1/items/${item.id}`, mia, { assigneeId: mia.id });
  expect(told()).toEqual([]);
});

it('tells nobody who cannot see the project, or whose account is disabled', async () => {
  store.setMember(projectId, outsider.id, 'editor');
  const item = await create(outsider);
  await comment(item, ben);
  expect(told()).toEqual(['ben > outsider: comment']);
  store.removeMember(projectId, outsider.id);
  store.updateUser(ben.id, { disabled: true });
  await comment(item, mia);
  expect(told()).toEqual([]);
});

it('drops the notification with its comment or item', async () => {
  const item = await create(mia, { assigneeId: ben.id });
  const { id } = await comment(item, mia);
  const count = () => db.prepare('SELECT count(*) FROM notifications').pluck().get();
  expect(count()).toBe(2);
  await send('DELETE', `/v1/projects/${projectId}/items/${item.id}/comments/${id}`, mia);
  expect(count()).toBe(1);
  await send('DELETE', `/v1/items/${item.id}`, mia);
  expect(count()).toBe(0);
});

it('lists them newest first, and counts down as they are read', async () => {
  const one = await create(mia, { title: 'One', assigneeId: ben.id });
  const two = await create(mia, { title: 'Two', assigneeId: ben.id });
  await comment(one, mia);
  const list = async (user = ben) => {
    const { unread, notifications } = await send('GET', '/notifications', user);
    return [unread, ...notifications.map((n: any) => `${n.actorName} ${n.kind} ${n.itemKey} ${n.itemTitle}${n.read ? ' (read)' : ''}`)];
  };
  expect(await list()).toEqual([3, 'mia comment NOT-1 One', 'mia assigned NOT-2 Two', 'mia assigned NOT-1 One']);
  // Someone else reading does not touch Ben's.
  await send('POST', '/notifications/read', mia, { itemId: one.id });
  expect((await list())[0]).toBe(3);
  await send('POST', '/notifications/read', ben, { itemId: one.id });
  expect(await list()).toEqual([1, 'mia comment NOT-1 One (read)', 'mia assigned NOT-2 Two', 'mia assigned NOT-1 One (read)']);
  expect(await list(mia)).toEqual([0]);
  store.removeMember(projectId, ben.id);
  expect(await list()).toEqual([0]);
  store.setMember(projectId, ben.id, 'viewer');
  await send('POST', '/notifications/read', ben, { itemId: two.id });
  expect((await list())[0]).toBe(0);
});

it('does not tell people about imported items', () => {
  importCsv(store, projectId, mia.id, 'title,assignee\nImported,ben', true);
  expect(db.prepare('SELECT assignee_id FROM items').pluck().all()).toEqual([ben.id]);
  expect(told()).toEqual([]);
});

it('stores nothing in single-user mode', async () => {
  server.close();
  await start(false);
  projectId = (await send('POST', '/v1/projects', null, { name: 'Alone', key: 'ONE' })).id;
  const item = await send('POST', `/v1/projects/${projectId}/items`, null, { title: 'Mine', assigneeName: 'mia' });
  await comment(item, null);
  await comment(item, null);
  expect(told()).toEqual([]);
  expect((await fetch(`${base}/notifications`)).status).toBe(404);
});
