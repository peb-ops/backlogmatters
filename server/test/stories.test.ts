import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import type { Item, ItemEvent, ItemType, Status } from '../../shared/types';
import { createApp } from '../src/app';
import { migrate, openDb } from '../src/db';
import { Store } from '../src/store';

let server: Server;
let base: string;
let pid: number;
let statuses: Status[];
let story: Item;
let projects = 0;

async function call<T = any>(method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'bm' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, data: (text ? JSON.parse(text) : null) as T };
}
const add = async (type: ItemType, more: object = {}, project = pid) => {
  const made = await call<Item>('POST', `/projects/${project}/items`, { title: `A ${type}`, type, ...more });
  expect(made.status).toBe(201);
  return made.data;
};
const task = (more: object = {}) => add('task', { storyId: story.id, ...more });
const get = async (item: Item) => (await call<Item>('GET', `/items/${item.id}`)).data;
const storyStatus = async () => (await get(story)).category;
const statusId = (name: string) => statuses.find((s) => s.name === name)!.id;
const move = async (item: Item, name: string) => expect((await call('PATCH', `/items/${item.id}`, { statusId: statusId(name) })).status).toBe(200);

beforeAll(async () => {
  server = createApp(new Store(openDb(':memory:')), { accounts: false }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
});
afterAll(() => server.close());

beforeEach(async () => {
  pid = (await call('POST', '/projects', { name: 'Stories', key: `S${++projects}` })).data.id;
  statuses = (await call<Status[]>('GET', `/projects/${pid}/statuses`)).data;
  story = await add('story');
});

it('follows its tasks as they are added, moved, finished, reopened, taken out and deleted', async () => {
  await move(story, 'Done');
  const a = await task();
  expect(await storyStatus()).toBe('todo');
  const b = await task({ type: 'bug' });
  await move(a, 'In progress');
  expect(await storyStatus()).toBe('in_progress');
  await move(a, 'Done');
  expect(await storyStatus()).toBe('in_progress');
  await move(b, 'Done');
  expect(await storyStatus()).toBe('done');
  expect((await get(story)).doneAt).not.toBeNull();
  await move(b, 'Backlog');
  expect(await storyStatus()).toBe('in_progress');
  await call('PATCH', `/items/${b.id}`, { storyId: null });
  expect(await storyStatus()).toBe('done');
  const c = await task();
  expect(await storyStatus()).toBe('in_progress');
  expect((await call('DELETE', `/items/${c.id}`)).status).toBe(204);
  expect(await storyStatus()).toBe('done');
});

it('updates both stories when a task moves between them', async () => {
  const other = await add('story');
  const a = await task({ statusId: statusId('Done') });
  await task();
  expect(await storyStatus()).toBe('in_progress');
  await call('PATCH', `/items/${a.id}`, { storyId: other.id });
  expect(await storyStatus()).toBe('todo');
  expect((await get(other)).category).toBe('done');
  const [event] = (await call<ItemEvent[]>('GET', `/projects/${pid}/items/${a.id}/activity`)).data;
  expect(event).toMatchObject({ field: 'story', oldValue: { id: story.id }, newValue: { id: other.id, text: 'A story' } });
});

it('keeps a to-do status chosen earlier while no task has started', async () => {
  await move(story, 'Ready to start');
  await task();
  expect((await get(story)).statusId).toBe(statusId('Ready to start'));
});

it('follows when a status changes category or is deleted', async () => {
  const review = (await call<Status>('POST', `/projects/${pid}/statuses`, { name: 'Review', category: 'in_progress' })).data;
  await task({ statusId: review.id });
  expect(await storyStatus()).toBe('in_progress');
  await call('PATCH', `/projects/${pid}/statuses/${review.id}`, { category: 'done' });
  expect(await storyStatus()).toBe('done');
  expect((await call('DELETE', `/projects/${pid}/statuses/${review.id}?moveTo=${statusId('Backlog')}`)).status).toBe(204);
  expect(await storyStatus()).toBe('todo');
});

it('refuses links and changes that make no sense', async () => {
  const elsewhere = (await call('POST', '/projects', { name: 'Other', key: `O${projects}` })).data.id;
  const foreign = await add('story', {}, elsewhere);
  const a = await task();
  const refused = async (item: Item, patch: object, message: RegExp) => {
    const res = await call('PATCH', `/items/${item.id}`, patch);
    expect([res.status, res.data.error]).toEqual([400, expect.stringMatching(message)]);
  };
  await refused(a, { storyId: foreign.id }, /not in this project/);
  await refused(a, { storyId: 999999 }, /not in this project/);
  await refused(a, { storyId: a.id }, /not in this project/);
  await refused(await add('story'), { storyId: story.id }, /cannot belong/);
  await refused(a, { type: 'story' }, /cannot belong/);
  await refused(story, { type: 'task' }, /has tasks/);
  await refused(story, { statusId: statusId('Done') }, /follows its tasks/);
  const alone = await add('story');
  await refused(alone, { type: 'task', storyId: alone.id }, /not in this project/);
  expect((await call('PATCH', `/items/${story.id}`, { title: 'Renamed', statusId: story.statusId })).status).toBe(200);
  expect((await call('PATCH', `/items/${a.id}`, { type: 'story', storyId: null })).status).toBe(200);
});

it('makes an item added to a story a task by default', async () => {
  expect((await call<Item>('POST', `/projects/${pid}/items`, { title: 'No type', storyId: story.id })).data).toMatchObject({ type: 'task', storyId: story.id });
});

it('keeps the tasks when their story is deleted', async () => {
  const a = await task();
  expect((await call('DELETE', `/items/${story.id}`)).status).toBe(204);
  expect(await get(a)).toMatchObject({ storyId: null, title: 'A task' });
  const [event] = (await call<ItemEvent[]>('GET', `/projects/${pid}/items/${a.id}/activity`)).data;
  expect(event).toMatchObject({ field: 'story', oldValue: { text: 'A story' }, newValue: null });
});

it('imports an export that has story changes in its history', async () => {
  await task();
  const moved = await add('task');
  await call('PATCH', `/items/${moved.id}`, { storyId: story.id });
  // Import and export belong to the app's own API, not to v1.
  const app = base.replace('/v1', '');
  const content = await (await fetch(`${app}/projects/${pid}/export?format=json`)).text();
  expect(content).toContain('"story"');
  const target = (await call('POST', '/projects', { name: 'Copy', key: `C${projects}` })).data.id;
  const res = await fetch(`${app}/projects/${target}/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'bm' },
    body: JSON.stringify({ format: 'json', content }),
  });
  expect(await res.json()).toMatchObject({ items: 3 });
});

it('gives the burndown the history of tasks outside the sprint, also after they left the story', async () => {
  const release = (await call('POST', `/projects/${pid}/releases`, { name: 'S1' })).data;
  await call('PATCH', `/items/${story.id}`, { releaseId: release.id });
  const current = await task();
  const former = await task();
  await call('PATCH', `/items/${former.id}`, { storyId: null });
  const unrelated = await add('task');
  const res = await fetch(`${base.replace('/v1', '')}/projects/${pid}/releases/${release.id}/history`);
  expect(res.status).toBe(200);
  const events = (await res.json()) as ItemEvent[];
  const ids = events.map((e) => e.itemId);
  expect(ids).toEqual(expect.arrayContaining([story.id, current.id, former.id]));
  expect(ids).not.toContain(unrelated.id);
  expect(events.find((e) => e.field === 'story')).toMatchObject({ itemId: former.id, oldValue: { id: story.id }, newValue: null });
});

it('switches boards without rows to story rows and keeps the rest of every board', () => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  migrate(db, 10);
  db.exec(`
    INSERT INTO users (id, username, display_name, password_hash, role, created_at) VALUES (1, 'a', 'A', 'x', 'admin', 't');
    INSERT INTO projects (id, key, name, owner_id, created_at) VALUES (1, 'P', 'P', 1, 't');
    INSERT INTO statuses (id, project_id, name, category, position) VALUES (1, 1, 'New', 'todo', 0);
    INSERT INTO boards (id, project_id, name, kind, position, filter, swimlanes) VALUES (1, 1, 'Plain', 'kanban', 0, '{"types":["bug"]}', 'none'), (2, 1, 'People', 'scrum', 1, '{}', 'assignee');
    INSERT INTO board_columns (id, board_id, name, position) VALUES (1, 1, 'To do', 0);
    INSERT INTO board_column_statuses (column_id, status_id, board_id) VALUES (1, 1, 1);
  `);
  const all = (table: string) => db.prepare(`SELECT * FROM ${table}`).all() as Record<string, unknown>[];
  const [boards, columns, links] = [all('boards'), all('board_columns'), all('board_column_statuses')];
  migrate(db, 11);
  expect(all('boards')).toEqual([{ ...boards[0], swimlanes: 'story' }, boards[1]]);
  // Later the choice went away altogether.
  migrate(db);
  expect(all('boards')).toEqual(boards.map(({ swimlanes: _, ...rest }) => rest));
  expect(all('board_columns')).toEqual(columns);
  expect(all('board_column_statuses')).toEqual(links);
});

it('upgrades an old database without touching its items', () => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  migrate(db, 9);
  db.exec(`
    INSERT INTO users (id, username, display_name, password_hash, role, created_at) VALUES (1, 'a', 'A', 'x', 'admin', 't');
    INSERT INTO projects (id, key, name, owner_id, created_at) VALUES (1, 'P', 'P', 1, 't');
    INSERT INTO statuses (id, project_id, name, category, position) VALUES (1, 1, 'New', 'todo', 0);
    INSERT INTO items (id, project_id, number, title, type, status_id, rank, created_at, updated_at) VALUES (1, 1, 1, 'Old', 'story', 1, 0, 't0', 't1');
  `);
  const before = db.prepare('SELECT * FROM items').get() as object;
  expect(before).not.toHaveProperty('story_id');
  migrate(db);
  expect(db.prepare('SELECT * FROM items').get()).toEqual({ ...before, story_id: null });
});
