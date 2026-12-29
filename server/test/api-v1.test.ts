import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import spec from '../../docs/openapi.json';
import { createApp } from '../src/app';
import { hashPassword } from '../src/auth';
import { openDb } from '../src/db';
import { Store } from '../src/store';

/**
 * The public contract. Adding a field is fine. A failure here means a published field was renamed or removed,
 * which breaks other people's programs: put it back instead of changing this list.
 */
const FIELDS = {
  project: ['id', 'key', 'name', 'description', 'ownerId', 'ownerName', 'archived', 'createdAt', 'access', 'itemCount', 'openCount'],
  item: [
    'id', 'projectId', 'number', 'epicId', 'releaseId', 'type', 'title', 'description', 'acceptanceCriteria', 'statusId', 'category', 'moscow',
    'urgency', 'storyId', 'dueDate', 'effort', 'rank', 'assigneeId', 'assigneeName', 'labelIds', 'doneAt', 'commentCount', 'createdAt', 'updatedAt',
  ],
  epic: ['id', 'projectId', 'title', 'description', 'color', 'done'],
  release: ['id', 'projectId', 'name', 'startDate', 'endDate', 'capacity', 'status'],
  status: ['id', 'projectId', 'name', 'category', 'position'],
  label: ['id', 'projectId', 'name'],
  comment: ['id', 'itemId', 'userId', 'userName', 'body', 'createdAt', 'editedAt'],
  attachment: ['id', 'itemId', 'userId', 'userName', 'name', 'size', 'createdAt'],
  event: ['id', 'itemId', 'userId', 'userName', 'at', 'field', 'oldValue', 'newValue'],
  dependency: ['blockerId', 'blockedId'],
  member: ['id', 'username', 'displayName', 'role'],
};
function contract(kind: keyof typeof FIELDS, value: any): void {
  expect(Object.keys(value ?? {}), kind).toEqual(expect.arrayContaining(FIELDS[kind]));
  const documented = spec.components.schemas[`${kind[0].toUpperCase()}${kind.slice(1)}` as Capitalize<typeof kind>].properties;
  expect(Object.keys(documented).sort(), `${kind} in docs/openapi.json`).toEqual(Object.keys(value ?? {}).sort());
}

const servers: Server[] = [];
async function start(accounts: boolean) {
  const store = new Store(openDb(':memory:'));
  const server = createApp(store, { accounts }).listen(0, '127.0.0.1');
  servers.push(server);
  await new Promise((resolve) => server.once('listening', resolve));
  const root = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const client = () => {
    let cookie = '';
    return async (method: string, path: string, body?: unknown) => {
      const res = await fetch(root + path, {
        method,
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'bm', Cookie: cookie },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      cookie = res.headers.get('set-cookie')?.split(';')[0] ?? cookie;
      const text = await res.text();
      return { status: res.status, data: text ? JSON.parse(text) : null };
    };
  };
  return { store, client };
}
afterAll(() => servers.forEach((s) => s.close()));

describe('v1 without sign-in', () => {
  let call: Awaited<ReturnType<Awaited<ReturnType<typeof start>>['client']>>;
  let store: Store;
  let p: string;
  let ids: number[];

  beforeAll(async () => {
    const app = await start(false);
    store = app.store;
    call = app.client();
    const made = await call('POST', '/v1/projects', { name: 'Public', key: 'PUB' });
    expect(made.status).toBe(201);
    p = `/v1/projects/${made.data.id}`;
    ids = [];
    for (const title of ['One', 'Two', 'Three']) ids.push((await call('POST', `${p}/items`, { title, labels: ['api'] })).data.id);
  });

  it('keeps every published field', async () => {
    const epic = (await call('POST', `${p}/epics`, { title: 'Epic' })).data;
    const release = (await call('POST', `${p}/releases`, { name: 'Sprint 1' })).data;
    contract('epic', epic);
    contract('release', release);
    contract('comment', (await call('POST', `/v1/projects/${epic.projectId}/items/${ids[0]}/comments`, { body: 'Hi' })).data);
    expect((await call('POST', `/v1/items/${ids[1]}/dependencies`, { blockerId: ids[0] })).status).toBe(204);
    store.createAttachment(ids[0], 1, 'notes.txt', Buffer.from('Hi'));

    contract('project', (await call('GET', '/v1/projects')).data[0]);
    contract('project', (await call('GET', p)).data);
    contract('item', (await call('GET', `/v1/items/${ids[0]}`)).data);
    contract('item', (await call('GET', `${p}/items`)).data.items[0]);
    contract('epic', (await call('GET', `${p}/epics`)).data[0]);
    contract('release', (await call('GET', `${p}/releases`)).data[0]);
    contract('status', (await call('GET', `${p}/statuses`)).data[0]);
    contract('label', (await call('GET', `${p}/labels`)).data[0]);
    contract('dependency', (await call('GET', `${p}/dependencies`)).data[0]);
    contract('comment', (await call('GET', `${p}/items/${ids[0]}/comments`)).data[0]);
    contract('attachment', (await call('GET', `${p}/items/${ids[0]}/attachments`)).data[0]);
    contract('event', (await call('GET', `${p}/items/${ids[0]}/activity`)).data[0]);
  });

  it('pages items in rank order', async () => {
    await call('PUT', `${p}/rank`, { itemIds: [ids[2], ids[0], ids[1]] });
    const first = (await call('GET', `${p}/items?limit=2`)).data;
    expect(first.items.map((i: any) => i.id)).toEqual([ids[2], ids[0]]);
    expect(first).toMatchObject({ total: 3, limit: 2, offset: 0 });
    expect((await call('GET', `${p}/items?limit=2&offset=2`)).data.items.map((i: any) => i.id)).toEqual([ids[1]]);
    expect((await call('GET', `${p}/items`)).data).toMatchObject({ limit: 50, offset: 0 });
    for (const bad of ['limit=0', 'limit=201', 'limit=x', 'offset=-1']) expect((await call('GET', `${p}/items?${bad}`)).status, bad).toBe(400);
  });

  it('runs a sprint and moves an item to done', async () => {
    const sprint = (await call('POST', `${p}/releases`, { name: 'Sprint 2' })).data;
    const done = (await call('GET', `${p}/statuses`)).data.find((s: any) => s.category === 'done');
    expect((await call('POST', `${p}/releases/${sprint.id}/start`)).data.status).toBe('active');
    const item = (await call('PATCH', `/v1/items/${ids[0]}`, { releaseId: sprint.id, statusId: done.id })).data;
    expect(item).toMatchObject({ releaseId: sprint.id, category: 'done' });
    expect((await call('POST', `${p}/releases/${sprint.id}/complete`, { moveTo: null })).status).toBe(200);
  });

  it('keeps app-only routes out of v1', async () => {
    for (const path of ['board', 'export']) {
      expect((await call('GET', `${p}/${path}`)).status, path).toBe(404);
      expect((await call('GET', `${p.replace('/v1', '')}/${path}`)).status, path).toBe(200);
    }
    expect((await call('POST', `${p}/boards`, { name: 'B', kind: 'kanban' })).status).toBe(404);
    expect((await call('POST', `${p}/import`, { format: 'csv', content: '' })).status).toBe(404);
    for (const path of ['/v1/auth/state', '/v1/users', '/v1/admin/users', '/v1/backup', '/v1/search-options']) expect((await call('GET', path)).status, path).toBe(404);
  });

  it('reports missing items and projects', async () => {
    for (const path of ['/v1/items/9999', '/v1/projects/9999', '/v1/projects/9999/items']) expect((await call('GET', path)).status, path).toBe(404);
  });
});

describe('v1 with sign-in', () => {
  it('follows project permissions', async () => {
    const { store, client } = await start(true);
    const boss = client();
    await boss('POST', '/auth/setup', { username: 'boss', displayName: 'Boss', password: 'correct horse' });
    for (const username of ['vic', 'oto']) store.createUser({ username, displayName: username, passwordHash: hashPassword('password1'), role: 'manager' });
    const project = (await boss('POST', '/v1/projects', { name: 'Private', key: 'PRI' })).data;
    const p = `/v1/projects/${project.id}`;
    const item = (await boss('POST', `${p}/items`, { title: 'Secret' })).data;
    const vicId = store.listActiveUsers().find((u) => u.username === 'vic')!.id;
    await boss('PUT', `/projects/${project.id}/members/${vicId}`, { role: 'viewer' });
    contract('member', (await boss('GET', `${p}/members`)).data[0]);
    expect((await boss('PUT', `${p}/members/${vicId}`, { role: 'editor' })).status).toBe(404);

    const [nobody, vic, oto] = [client(), client(), client()];
    await vic('POST', '/auth/login', { username: 'vic', password: 'password1' });
    await oto('POST', '/auth/login', { username: 'oto', password: 'password1' });
    const reads = [p, `${p}/items`, `/v1/items/${item.id}`, ...['epics', 'releases', 'statuses', 'labels', 'dependencies', 'members'].map((x) => `${p}/${x}`)];
    for (const path of reads) {
      expect((await nobody('GET', path)).status, path).toBe(401);
      expect((await vic('GET', path)).status, path).toBe(200);
      expect((await oto('GET', path)).status, path).toBe(404);
    }
    expect((await vic('PATCH', `/v1/items/${item.id}`, { title: 'Changed' })).status).toBe(403);
  });
});
