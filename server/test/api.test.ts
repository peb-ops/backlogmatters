import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Board, BoardDef, Comment, ImportResult, Item, ItemEvent, Project, Release, User, Status } from '../../shared/types';
import { createApp } from '../src/app';
import { openDb } from '../src/db';
import { Store } from '../src/store';

let server: Server;
let base: string;

/** One signed-in browser: remembers its session cookie between calls. */
function client() {
  let cookie = '';
  return async function call<T = any>(method: string, url: string, body?: unknown, headers: Record<string, string> = { 'X-Requested-With': 'bm' }) {
    const res = await fetch(base + url, {
      method,
      headers: { 'Content-Type': 'application/json', Cookie: cookie, ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const textBody = await res.text();
    let data: any = textBody;
    try {
      data = JSON.parse(textBody);
    } catch {}
    return { status: res.status, data: data as T };
  };
}

const admin = client();
const manager = client();
const viewer = client();
const outsider = client();
let project: Project;
let items: Item[];

beforeAll(async () => {
  server = createApp(new Store(openDb(':memory:'))).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

afterAll(() => server.close());

describe('setup and sign-in', () => {
  it('asks for setup on a fresh database and rejects unauthenticated use', async () => {
    expect((await admin('GET', '/auth/state')).data).toEqual({ accounts: true, needsSetup: true, user: null });
    expect((await admin('GET', '/projects')).status).toBe(401);
  });

  it('labels every API response, including errors, with the build it came from', async () => {
    for (const path of ['/auth/state', '/projects', '/nope']) {
      expect((await fetch(base + path)).headers.get('x-bm-build')).toBe('dev');
    }
  });

  it('creates the first administrator once', async () => {
    const first = await admin<User>('POST', '/auth/setup', { username: 'boss', displayName: 'The Boss', password: 'correct horse' });
    expect(first.status).toBe(201);
    expect(first.data.role).toBe('admin');
    expect((await outsider('POST', '/auth/setup', { username: 'evil', displayName: 'Evil', password: 'correct horse' })).status).toBe(409);
    expect((await admin('GET', '/auth/state')).data.user.username).toBe('boss');
  });

  it('blocks state-changing requests without the app header', async () => {
    expect((await admin('POST', '/projects', { name: 'X', key: 'XX' }, {})).status).toBe(403);
  });

  it('lets the administrator create users who can then sign in', async () => {
    for (const [username, role] of [['mia', 'manager'], ['vic', 'viewer'], ['oto', 'manager']] as const) {
      const made = await admin('POST', '/admin/users', { username, displayName: username.toUpperCase(), password: 'password1', role });
      expect(made.status).toBe(201);
    }
    expect((await admin('POST', '/admin/users', { username: 'MIA', displayName: 'Dup', password: 'password1', role: 'viewer' })).status).toBe(409);
    expect((await manager('POST', '/auth/login', { username: 'mia', password: 'wrong-password' })).status).toBe(401);
    expect((await manager('POST', '/auth/login', { username: 'mia', password: 'password1' })).status).toBe(200);
    expect((await viewer('POST', '/auth/login', { username: 'vic', password: 'password1' })).status).toBe(200);
    expect((await outsider('POST', '/auth/login', { username: 'oto', password: 'password1' })).status).toBe(200);
    expect((await manager('GET', '/admin/users')).status).toBe(403);
  });

  it('keeps at least one active administrator', async () => {
    const me = (await admin('GET', '/auth/state')).data.user as User;
    expect((await admin('PATCH', `/admin/users/${me.id}`, { role: 'manager' })).status).toBe(400);
    expect((await admin('PATCH', `/admin/users/${me.id}`, { disabled: true })).status).toBe(400);
    expect((await admin('GET', '/admin/users')).status).toBe(200);
  });
});

describe('projects and access', () => {
  it('lets managers create projects but not viewers', async () => {
    const made = await manager<Project>('POST', '/projects', { name: 'Web Shop', key: 'web' });
    expect(made.status).toBe(201);
    project = made.data;
    expect(project).toMatchObject({ key: 'WEB', access: 'owner', ownerName: 'MIA' });
    expect((await manager('POST', '/projects', { name: 'Again', key: 'WEB' })).status).toBe(409);
    expect((await viewer('POST', '/projects', { name: 'Nope', key: 'NOPE' })).status).toBe(403);
  });

  it('hides projects from people who are not members', async () => {
    expect((await outsider('GET', `/projects/${project.id}/board`)).status).toBe(404);
    expect((await outsider<Project[]>('GET', '/projects')).data).toEqual([]);
    expect((await admin<Project[]>('GET', '/projects')).data).toHaveLength(1);
  });

  it('gives members read or edit access according to their role', async () => {
    const users = (await admin<User[]>('GET', '/admin/users')).data;
    const id = (name: string) => users.find((u) => u.username === name)!.id;
    expect((await manager('PUT', `/projects/${project.id}/members/${id('vic')}`, { role: 'editor' })).status).toBe(204);
    expect((await manager('PUT', `/projects/${project.id}/members/${id('oto')}`, { role: 'viewer' })).status).toBe(204);
    // A global viewer stays read-only even when added as an editor.
    expect((await viewer<Board>('GET', `/projects/${project.id}/board`)).data.project.access).toBe('viewer');
    expect((await viewer('POST', `/projects/${project.id}/items`, { title: 'Nope' })).status).toBe(403);
    expect((await outsider('POST', `/projects/${project.id}/items`, { title: 'Nope' })).status).toBe(403);
    expect((await outsider('DELETE', `/projects/${project.id}`)).status).toBe(403);
    await manager('PUT', `/projects/${project.id}/members/${id('oto')}`, { role: 'editor' });
    expect((await outsider('PATCH', `/projects/${project.id}`, { name: 'Mine now' })).status).toBe(403);
  });
});

describe('backlog', () => {
  const board = async () => (await manager<Board>('GET', `/projects/${project.id}/board`)).data;

  it('numbers new items and adds them at the bottom', async () => {
    for (const title of ['Checkout', 'Search', 'Wishlist']) {
      expect((await manager('POST', `/projects/${project.id}/items`, { title })).status).toBe(201);
    }
    items = (await board()).items;
    expect(items.map((i) => [i.number, i.rank, i.title])).toEqual([[1, 0, 'Checkout'], [2, 1, 'Search'], [3, 2, 'Wishlist']]);
    expect((await manager('POST', `/projects/${project.id}/items`, { title: '  ' })).status).toBe(400);
  });

  it('reorders items, keeping unlisted ones in place after the listed ones', async () => {
    expect((await manager('PUT', `/projects/${project.id}/rank`, { itemIds: [items[2].id, items[0].id] })).status).toBe(204);
    expect((await board()).items.map((i) => i.title)).toEqual(['Wishlist', 'Checkout', 'Search']);
  });

  it('validates fields and links on update', async () => {
    expect((await manager('PATCH', `/items/${items[0].id}`, { moscow: 'maybe' })).status).toBe(400);
    expect((await manager('PATCH', `/items/${items[0].id}`, { epicId: 9999 })).status).toBe(400);
    const epic = (await manager('POST', `/projects/${project.id}/epics`, { title: 'Buying' })).data;
    const release = (await manager('POST', `/projects/${project.id}/releases`, { name: 'R1', capacity: 10 })).data;
    const saved = await manager<Item>('PATCH', `/items/${items[0].id}`, { epicId: epic.id, releaseId: release.id, moscow: 'must', urgency: 'soon', dueDate: '2027-03-01', effort: 3 });
    expect(saved.data).toMatchObject({ epicId: epic.id, releaseId: release.id, moscow: 'must', urgency: 'soon', dueDate: '2027-03-01', effort: 3 });
  });

  it('records dependencies, refuses circles and reports ordering problems', async () => {
    const [checkout, search] = items;
    expect((await manager('POST', `/items/${checkout.id}/dependencies`, { blockerId: search.id })).status).toBe(204);
    expect((await manager('POST', `/items/${search.id}/dependencies`, { blockerId: checkout.id })).status).toBe(400);
    const issues = (await board()).issues.filter((i) => i.itemId === checkout.id).map((i) => i.kind);
    // Checkout is ranked above Search and scheduled in R1 while Search is unscheduled.
    expect(issues).toEqual(expect.arrayContaining(['dep_order', 'dep_release']));
  });
});

describe('assignee with accounts on', () => {
  it('assigns people with access, refuses others, and keeps the name after access is removed', async () => {
    const users = (await admin<User[]>('GET', '/admin/users')).data;
    const id = (name: string) => users.find((u) => u.username === name)!.id;
    const item = (await manager<Item>('POST', `/projects/${project.id}/items`, { title: 'Assign me', assigneeId: id('mia') })).data;
    expect(item).toMatchObject({ assigneeId: id('mia'), assigneeName: 'MIA' });
    const url = `/items/${item.id}`;
    expect((await manager<Item>('PATCH', url, { assigneeId: id('oto') })).data).toMatchObject({ assigneeId: id('oto'), assigneeName: 'OTO' });
    // The administrator sees every project but is neither owner nor member.
    expect((await manager('PATCH', url, { assigneeId: id('boss') })).data).toEqual({ error: 'That person has no access to this project' });
    expect((await manager('PATCH', url, { assigneeId: 99999 })).status).toBe(400);
    expect((await manager<Item>('PATCH', url, { title: 'Renamed' })).data.assigneeName).toBe('OTO');

    await manager('DELETE', `/projects/${project.id}/members/${id('oto')}`);
    expect((await manager<Item>('PATCH', url, { title: 'Still assigned' })).data).toMatchObject({ assigneeId: id('oto'), assigneeName: 'OTO' });
    await manager('PUT', `/projects/${project.id}/members/${id('oto')}`, { role: 'editor' });

    expect((await manager<Item>('PATCH', url, { assigneeId: null })).data).toMatchObject({ assigneeId: null, assigneeName: null });
    await manager('DELETE', url);
  });
});

describe('boards', () => {
  it('gives new projects a Kanban board and creates, configures and deletes boards', async () => {
    const p = (await manager<Project>('POST', '/projects', { name: 'Boards', key: 'BRD' })).data;
    const url = `/projects/${p.id}/boards`;
    const load = async () => (await manager<Board>('GET', `/projects/${p.id}/board`)).data;
    const { statuses, boards } = await load();
    const [fresh, ready, doing, done] = statuses.map((s) => s.id);
    expect(boards.map((b) => [b.name, b.kind, b.swimlanes, b.filter])).toEqual([['Kanban', 'kanban', 'story', {}]]);
    expect(boards[0].columns.map((c) => [c.name, c.statusIds, c.wipLimit])).toEqual([
      ['New', [fresh], null],
      ['Ready', [ready], null],
      ['In progress', [doing], null],
      ['Done', [done], null],
    ]);

    const scrum = (await manager<BoardDef>('POST', url, { name: 'Sprint board', kind: 'scrum' })).data;
    expect(scrum.position).toBe(1);
    expect(scrum.columns.map((c) => [c.name, c.statusIds])).toEqual([
      ['To do', [fresh, ready]],
      ['In progress', [doing]],
      ['Done', [done]],
    ]);
    expect((await manager('POST', url, { name: '', kind: 'scrum' })).status).toBe(400);

    const [todo, progress, finished] = scrum.columns;
    const config = {
      name: 'Team',
      filter: { types: ['bug'] },
      swimlanes: 'epic',
      columns: [
        { id: finished.id, name: 'Shipped', wipLimit: null, statusIds: [done] },
        { name: 'Next', wipLimit: 3, statusIds: [ready] },
        { id: progress.id, name: 'Doing', wipLimit: 2, statusIds: [doing, fresh] },
      ],
    };
    const saved = (await manager<BoardDef>('PUT', `${url}/${scrum.id}`, config)).data;
    expect(saved).toMatchObject({ name: 'Team', filter: { types: ['bug'] }, swimlanes: 'epic' });
    expect(saved.columns.map((c) => [c.name, c.wipLimit, c.statusIds])).toEqual([
      ['Shipped', null, [done]],
      ['Next', 3, [ready]],
      ['Doing', 2, [fresh, doing]],
    ]);
    expect(saved.columns[0].id).toBe(finished.id);
    expect(saved.columns.some((c) => c.id === todo.id)).toBe(false);

    const put = (columns: unknown[], extra = {}) => manager('PUT', `${url}/${scrum.id}`, { ...config, columns, ...extra });
    expect((await put([{ name: 'A', wipLimit: null, statusIds: [done] }, { name: 'B', wipLimit: null, statusIds: [done] }])).data).toEqual({
      error: 'Each status can be in only one column',
    });
    expect((await put([{ name: 'A', wipLimit: null, statusIds: [] }])).status).toBe(400);
    expect((await put([])).status).toBe(400);
    expect((await put([{ name: 'A', wipLimit: 100, statusIds: [done] }])).status).toBe(400);
    expect((await put([{ name: 'x'.repeat(31), wipLimit: null, statusIds: [done] }])).status).toBe(400);
    const foreignStatus = (await manager<Board>('GET', `/projects/${project.id}/board`)).data.statuses[0].id;
    expect((await put([{ name: 'A', wipLimit: null, statusIds: [foreignStatus] }])).data).toEqual({ error: 'Unknown status' });
    const kanbanColumn = boards[0].columns[0].id;
    expect((await put([{ id: kanbanColumn, name: 'A', wipLimit: null, statusIds: [done] }])).data).toEqual({ error: 'Unknown column' });
    expect((await put(config.columns, { swimlanes: 'nope' })).status).toBe(400);
    expect((await put(config.columns, { filter: { colour: ['red'] } })).status).toBe(400);
    expect((await put(config.columns, { filter: { epicIds: ['1'] } })).status).toBe(400);
    expect((await manager('PUT', `/projects/${project.id}/boards/${scrum.id}`, config)).status).toBe(404);

    const item = (await manager<Item>('POST', `/projects/${p.id}/items`, { title: 'Survives' })).data;
    expect((await manager('DELETE', `${url}/${scrum.id}`)).status).toBe(204);
    const after = await load();
    expect(after.boards.map((b) => b.id)).toEqual([boards[0].id]);
    expect(after.items.map((i) => i.id)).toEqual([item.id]);
  });

  it('removes deleted statuses from columns and drops emptied columns', async () => {
    const p = (await manager<Project>('POST', '/projects', { name: 'Shrink', key: 'SHR' })).data;
    const [fresh, ready] = (await manager<Board>('GET', `/projects/${p.id}/board`)).data.statuses.map((s) => s.id);
    await manager('POST', `/projects/${p.id}/boards`, { name: 'Scrum', kind: 'scrum' });
    expect((await manager('DELETE', `/projects/${p.id}/statuses/${fresh}`)).status).toBe(204);
    const [kanban, scrum] = (await manager<Board>('GET', `/projects/${p.id}/board`)).data.boards;
    expect(kanban.columns.map((c) => c.name)).toEqual(['Ready', 'In progress', 'Done']);
    expect(scrum.columns[0]).toMatchObject({ name: 'To do', statusIds: [ready] });
  });

  it('adds new statuses to no board', async () => {
    const p = (await manager<Project>('POST', '/projects', { name: 'Grow', key: 'GRW' })).data;
    await manager('POST', `/projects/${p.id}/statuses`, { name: 'Review', category: 'in_progress' });
    expect((await manager<Board>('GET', `/projects/${p.id}/board`)).data.boards[0].columns).toHaveLength(4);
  });

  it('refuses board changes from viewers', async () => {
    const url = `/projects/${project.id}/boards`;
    const board = (await viewer<Board>('GET', `/projects/${project.id}/board`)).data.boards[0];
    expect((await viewer('POST', url, { name: 'Nope', kind: 'kanban' })).status).toBe(403);
    expect((await viewer('PUT', `${url}/${board.id}`, { name: 'Nope' })).status).toBe(403);
    expect((await viewer('DELETE', `${url}/${board.id}`)).status).toBe(403);
  });
});

describe('sprints', () => {
  it('starts one sprint at a time and completes it, moving open items', async () => {
    const p = (await manager<Project>('POST', '/projects', { name: 'Sprints', key: 'SPR' })).data;
    const base = `/projects/${p.id}/releases`;
    const release = async (name: string, extra = {}) => (await manager<Release>('POST', base, { name, ...extra })).data;
    const s1 = await release('Sprint 1');
    const s2 = await release('Sprint 2', { startDate: '2027-02-01' });
    const s3 = await release('Sprint 3', { startDate: '2027-01-01' });
    const b = (await manager<Board>('GET', `/projects/${p.id}/board`)).data;
    const done = b.statuses.find((s) => s.category === 'done')!.id;

    const started = (await manager<Release>('POST', `${base}/${s1.id}/start`)).data;
    expect(started).toMatchObject({ status: 'active', startDate: new Date().toISOString().slice(0, 10) });
    const busy = { error: 'Complete the active sprint first' };
    expect((await manager('POST', `${base}/${s2.id}/start`)).data).toEqual(busy);
    expect((await manager('PATCH', `/releases/${s2.id}`, { status: 'active' })).data).toEqual(busy);
    expect((await manager('POST', base, { name: 'Also active', status: 'active' })).data).toEqual(busy);
    expect((await manager('PATCH', `/releases/${s1.id}`, { status: 'active', capacity: 5 })).status).toBe(200);
    expect((await manager('POST', `${base}/${s1.id}/start`)).status).toBe(400);
    expect((await viewer('POST', `${base}/${s2.id}/start`)).status).toBe(404);

    const add = async (title: string, extra = {}) => (await manager<Item>('POST', `/projects/${p.id}/items`, { title, releaseId: s1.id, ...extra })).data;
    const open = [await add('A'), await add('B'), await add('C')];
    const finished = await add('Done one', { statusId: done });

    const complete = (moveTo: unknown) => manager('POST', `${base}/${s1.id}/complete`, { moveTo });
    expect((await complete(s1.id)).status).toBe(400);
    const other = (await manager<Project>('POST', '/projects', { name: 'Other', key: 'OTH' })).data;
    const foreign = (await manager<Release>('POST', `/projects/${other.id}/releases`, { name: 'X' })).data;
    expect((await complete(foreign.id)).data).toEqual({ error: 'Move the open items to a planned release or the backlog' });
    expect((await complete(null)).data).toEqual({ moved: 3 });
    const after = (await manager<Board>('GET', `/projects/${p.id}/board`)).data;
    expect(open.map((i) => after.items.find((x) => x.id === i.id)!.releaseId)).toEqual([null, null, null]);
    expect(after.items.find((x) => x.id === finished.id)!.releaseId).toBe(s1.id);
    expect(after.releases.find((r) => r.id === s1.id)!.status).toBe('done');
    expect((await complete(null)).status).toBe(400);

    // Next sprint: open items move to another planned release.
    await manager('POST', `${base}/${s3.id}/start`);
    const leftover = await add('Leftover', { releaseId: s3.id });
    expect((await manager('POST', `${base}/${s3.id}/complete`, { moveTo: s2.id })).data).toEqual({ moved: 1 });
    expect((await manager<Item>('PATCH', `/items/${leftover.id}`, {})).data.releaseId).toBe(s2.id);

    // Import brings a second active release in as planned.
    await manager('POST', `${base}/${s2.id}/start`);
    const file = { format: 'backlogmatters', version: 1, epics: [], items: [], dependencies: [], releases: [{ id: 1, name: 'Imported', status: 'active' }] };
    await manager('POST', `/projects/${p.id}/import`, { format: 'json', content: JSON.stringify(file) });
    const imported = (await manager<Board>('GET', `/projects/${p.id}/board`)).data.releases.find((r) => r.name === 'Imported');
    expect(imported?.status).toBe('planned');
  });
});

describe('activity history', () => {
  const activity = async (projectId: number, itemId: number, as = manager) => (await as<ItemEvent[]>('GET', `/projects/${projectId}/items/${itemId}/activity`)).data;
  const summary = (events: ItemEvent[]) => events.map((e) => [e.field, e.oldValue?.text ?? null, e.newValue?.text ?? null]);

  it('records creation and each tracked change, newest first, but not saves that change nothing', async () => {
    const b = (await manager<Board>('GET', `/projects/${project.id}/board`)).data;
    const [todo, ready, doing] = b.statuses;
    const users = (await admin<User[]>('GET', '/admin/users')).data;
    const mia = users.find((u) => u.username === 'mia')!.id;
    const item = (await manager<Item>('POST', `/projects/${project.id}/items`, { title: 'Tracked' })).data;
    expect(await activity(project.id, item.id)).toMatchObject([
      { field: 'created', userName: 'MIA', oldValue: null, newValue: { id: todo.id, text: todo.name, category: 'todo' } },
    ]);

    await manager('PATCH', `/items/${item.id}`, { title: 'Tracked work', effort: 3 });
    expect(summary(await activity(project.id, item.id)).slice(0, 2)).toEqual([['title', 'Tracked', 'Tracked work'], ['size', null, 'M']]);

    // The dialog sends every field on save; unchanged values record nothing and leave updatedAt alone.
    const before = (await manager<Item>('PATCH', `/items/${item.id}`, {})).data;
    const { id, projectId, number, category, rank, assigneeId, assigneeName, labelIds, createdAt, updatedAt, ...fields } = before;
    const again = (await manager<Item>('PATCH', `/items/${item.id}`, { ...fields, assigneeId, labels: [] })).data;
    expect(again.updatedAt).toBe(before.updatedAt);
    expect(await activity(project.id, item.id)).toHaveLength(3);

    // A drag on the board is a status change; an assignee change is one event even though id and name both change.
    await manager('PATCH', `/items/${item.id}`, { statusId: ready.id });
    await manager('PATCH', `/items/${item.id}`, { statusId: doing.id, assigneeId: mia, moscow: 'must', releaseId: b.releases[0].id });
    expect(summary(await activity(project.id, item.id))).toEqual([
      ['moscow', null, 'Must'],
      ['release', null, b.releases[0].name],
      ['assignee', null, 'MIA'],
      ['status', ready.name, doing.name],
      ['status', todo.name, ready.name],
      ['title', 'Tracked', 'Tracked work'],
      ['size', null, 'M'],
      ['created', null, todo.name],
    ]);

    expect((await activity(project.id, item.id, viewer)).length).toBe(8);
    const other = (await manager<Project>('POST', '/projects', { name: 'Elsewhere', key: 'ELS' })).data;
    expect((await manager('GET', `/projects/${other.id}/items/${item.id}/activity`)).status).toBe(404);
    await manager('DELETE', `/items/${item.id}`);
  });

  it('records one event per item for sprint completion, status deletion and release deletion', async () => {
    const p = (await manager<Project>('POST', '/projects', { name: 'Bulk', key: 'BLK' })).data;
    const sprint = (await manager<Release>('POST', `/projects/${p.id}/releases`, { name: 'S1' })).data;
    const add = async (title: string) => (await manager<Item>('POST', `/projects/${p.id}/items`, { title, releaseId: sprint.id })).data;
    const [a, c] = [await add('A'), await add('C')];
    await manager('POST', `/projects/${p.id}/releases/${sprint.id}/start`);
    await manager('POST', `/projects/${p.id}/releases/${sprint.id}/complete`, { moveTo: null });
    for (const i of [a, c]) expect(summary(await activity(p.id, i.id))[0]).toEqual(['release', 'S1', null]);
    // The burndown history still finds items that left the sprint.
    const history = (await manager<ItemEvent[]>('GET', `/projects/${p.id}/releases/${sprint.id}/history`)).data;
    expect(history.filter((e) => e.field === 'release').map((e) => e.itemId).sort()).toEqual([a.id, c.id].sort());
    expect(history.filter((e) => e.field === 'created')).toHaveLength(2);

    const b = (await manager<Board>('GET', `/projects/${p.id}/board`)).data;
    const [newStatus, ready] = b.statuses;
    await manager('DELETE', `/projects/${p.id}/statuses/${newStatus.id}?moveTo=${ready.id}`);
    for (const i of [a, c]) expect(summary(await activity(p.id, i.id))[0]).toEqual(['status', newStatus.name, ready.name]);

    const r2 = (await manager<Release>('POST', `/projects/${p.id}/releases`, { name: 'R2' })).data;
    await manager('PATCH', `/items/${a.id}`, { releaseId: r2.id });
    await manager('DELETE', `/releases/${r2.id}`);
    expect(summary(await activity(p.id, a.id)).slice(0, 2)).toEqual([['release', 'R2', null], ['release', null, 'R2']]);
  });
});

describe('comments', () => {
  it('lets editors comment, authors edit, and authors or the owner delete', async () => {
    // mia owns the project; oto is an editor; vic is a viewer.
    const item = (await manager<Item>('POST', `/projects/${project.id}/items`, { title: 'Discussed' })).data;
    const url = `/projects/${project.id}/items/${item.id}/comments`;
    const post = await outsider<Comment>('POST', url, { body: '  Line one\nLine two  ' });
    expect(post.status).toBe(201);
    expect(post.data).toMatchObject({ userName: 'OTO', body: 'Line one\nLine two', editedAt: null });
    const own = (await manager<Comment>('POST', url, { body: '<b>x</b>' })).data;
    expect(own.body).toBe('<b>x</b>');

    expect((await viewer('POST', url, { body: 'Nope' })).status).toBe(403);
    expect((await manager('POST', url, { body: '   ' })).status).toBe(400);
    expect((await manager('POST', url, { body: 'x'.repeat(5001) })).data).toEqual({ error: 'body: A comment can be at most 5000 characters' });
    expect((await manager('POST', url, { body: 'x'.repeat(5000) })).status).toBe(201);

    const list = (await viewer<Comment[]>('GET', url)).data;
    expect(list.map((c) => c.userName)).toEqual(['OTO', 'MIA', 'MIA']);
    expect((await manager<Board>('GET', `/projects/${project.id}/board`)).data.items.find((i) => i.id === item.id)!.commentCount).toBe(3);

    // Only the author edits, even the owner cannot.
    expect((await manager('PATCH', `${url}/${post.data.id}`, { body: 'Hijack' })).status).toBe(403);
    const edited = (await outsider<Comment>('PATCH', `${url}/${post.data.id}`, { body: 'Line one, fixed' })).data;
    expect(edited).toMatchObject({ body: 'Line one, fixed' });
    expect(edited.editedAt).not.toBeNull();

    // An editor cannot delete someone else's; the owner can delete anyone's.
    expect((await outsider('DELETE', `${url}/${own.id}`)).status).toBe(403);
    expect((await viewer('DELETE', `${url}/${own.id}`)).status).toBe(403);
    expect((await manager('DELETE', `${url}/${post.data.id}`)).status).toBe(204);
    expect((await manager('DELETE', `${url}/${own.id}`)).status).toBe(204);

    // A comment id from another item is not found.
    const other = (await manager<Item>('POST', `/projects/${project.id}/items`, { title: 'Other' })).data;
    const last = (await manager<Comment[]>('GET', url)).data[0];
    expect((await manager('DELETE', `/projects/${project.id}/items/${other.id}/comments/${last.id}`)).status).toBe(404);
    await manager('DELETE', `/items/${other.id}`);
    await manager('DELETE', `/items/${item.id}`);
  });
});

describe('clear done', () => {
  const tick = () => new Promise((r) => setTimeout(r, 5)); // keeps done times and cleared_at apart

  it('stamps when items became done and clears Kanban boards only', async () => {
    const p = (await manager<Project>('POST', '/projects', { name: 'Clearing', key: 'CLR' })).data;
    const get = async () => (await manager<Board>('GET', `/projects/${p.id}/board`)).data;
    const { statuses } = await get();
    const [, , doing, done] = statuses;
    const closed = (await manager<Status>('POST', `/projects/${p.id}/statuses`, { name: 'Closed', category: 'done' })).data;
    const add = async (title: string) => (await manager<Item>('POST', `/projects/${p.id}/items`, { title })).data;
    const [a, b] = [await add('A'), await add('B')];
    expect(a.doneAt).toBeNull();

    await manager('PATCH', `/items/${a.id}`, { statusId: done.id });
    const finished = (await get()).items.find((i) => i.id === a.id)!;
    expect(finished.doneAt).not.toBeNull();
    // Moving between two done statuses keeps the original done time.
    await tick();
    await manager('PATCH', `/items/${a.id}`, { statusId: closed.id });
    expect((await get()).items.find((i) => i.id === a.id)!.doneAt).toBe(finished.doneAt);
    // Reopened: no done time; finished again: a new one.
    await manager('PATCH', `/items/${a.id}`, { statusId: doing.id });
    expect((await get()).items.find((i) => i.id === a.id)!.doneAt).toBeNull();
    await tick();
    await manager('PATCH', `/items/${a.id}`, { statusId: done.id });
    expect((await get()).items.find((i) => i.id === a.id)!.doneAt! > finished.doneAt!).toBe(true);
    // Created straight into done.
    const c = (await manager<Item>('POST', `/projects/${p.id}/items`, { title: 'C', statusId: done.id })).data;
    expect(c.doneAt).toBe(c.createdAt);

    const scrum = (await manager<BoardDef>('POST', `/projects/${p.id}/boards`, { name: 'Sprint', kind: 'scrum' })).data;
    const kanban = (await get()).boards.find((x) => x.kind === 'kanban')!;
    expect((await manager('POST', `/projects/${p.id}/boards/${scrum.id}/clear`)).data).toEqual({ error: 'Only Kanban boards can be cleared' });
    expect((await viewer('POST', `/projects/${p.id}/boards/${kanban.id}/clear`)).status).toBe(404);
    await tick();
    expect((await manager('POST', `/projects/${p.id}/boards/${kanban.id}/clear`)).status).toBe(204);
    const after = await get();
    const cleared = after.boards.find((x) => x.id === kanban.id)!.clearedAt!;
    expect(after.boards.find((x) => x.id === scrum.id)!.clearedAt).toBeNull();
    expect(after.items.filter((i) => i.doneAt && i.doneAt <= cleared).map((i) => i.title).sort()).toEqual(['A', 'C']);

    // Finished after the clear: shown.
    await tick();
    await manager('PATCH', `/items/${b.id}`, { statusId: done.id });
    expect((await get()).items.find((i) => i.id === b.id)!.doneAt! > cleared).toBe(true);
  });
});

describe('labels', () => {
  it('creates labels on assign, collapses case duplicates, limits, renames with merge and deletes', async () => {
    const p = (await manager<Project>('POST', '/projects', { name: 'Labels', key: 'LAB' })).data;
    const labelsOf = async () => (await manager<Board>('GET', `/projects/${p.id}/board`)).data;
    const a = (await manager<Item>('POST', `/projects/${p.id}/items`, { title: 'A', labels: [' Frontend ', 'frontend', 'API'] })).data;
    let b = await labelsOf();
    expect(b.labels.map((l) => l.name)).toEqual(['API', 'Frontend']);
    expect(a.labelIds).toEqual(b.labels.map((l) => l.id));

    // Existing names are reused whatever their case.
    const second = (await manager<Item>('POST', `/projects/${p.id}/items`, { title: 'B', labels: ['FRONTEND', 'customer-x'] })).data;
    b = await labelsOf();
    expect(b.labels.map((l) => l.name)).toEqual(['API', 'customer-x', 'Frontend']);
    const id = (name: string) => b.labels.find((l) => l.name === name)!.id;
    expect(second.labelIds).toEqual([id('customer-x'), id('Frontend')]);

    const url = `/items/${a.id}`;
    expect((await manager('PATCH', url, { labels: Array.from({ length: 11 }, (_, i) => `l${i}`) })).data).toEqual({ error: 'labels: An item can have at most 10 labels' });
    expect((await manager('PATCH', url, { labels: ['x'.repeat(31)] })).status).toBe(400);
    expect((await manager('PATCH', url, { labels: [' '] })).status).toBe(400);
    // Leaving labels out keeps them; an empty list clears them, and the label stays in the project.
    expect((await manager<Item>('PATCH', url, { title: 'A2' })).data.labelIds).toHaveLength(2);
    expect((await manager<Item>('PATCH', url, { labels: [] })).data.labelIds).toEqual([]);
    expect((await labelsOf()).labels).toHaveLength(3);
    await manager('PATCH', url, { labels: ['API', 'Frontend'] });

    // Renaming API to "frontend" merges: item A keeps one Frontend link.
    const labelUrl = `/projects/${p.id}/labels`;
    expect((await manager('PATCH', `${labelUrl}/${id('API')}`, { name: 'frontend' })).status).toBe(204);
    b = await labelsOf();
    expect(b.labels.map((l) => l.name)).toEqual(['customer-x', 'Frontend']);
    expect(b.items.find((i) => i.id === a.id)!.labelIds).toEqual([id('Frontend')]);
    expect((await manager('PATCH', `${labelUrl}/${id('customer-x')}`, { name: 'Customer X' })).status).toBe(204);

    expect((await manager('DELETE', `${labelUrl}/${id('Frontend')}`)).status).toBe(204);
    b = await labelsOf();
    expect(b.labels.map((l) => l.name)).toEqual(['Customer X']);
    expect(b.items.map((i) => i.labelIds.length)).toEqual([0, 1]);

    // Labels of another project are not reachable here, and viewers cannot change labels.
    expect((await manager('DELETE', `/projects/${project.id}/labels/${b.labels[0].id}`)).status).toBe(404);
    expect((await viewer('DELETE', `/projects/${project.id}/labels/${b.labels[0].id}`)).status).toBe(403);
  });
});

describe('project statuses', () => {
  it('seeds the default workflow, defaults new items and rejects other projects\' statuses', async () => {
    const p = (await manager<Project>('POST', '/projects', { name: 'Flow', key: 'FLOW' })).data;
    const b = (await manager<Board>('GET', `/projects/${p.id}/board`)).data;
    expect(b.statuses.map((s) => [s.name, s.category])).toEqual([
      ['New', 'todo'],
      ['Ready', 'todo'],
      ['In progress', 'in_progress'],
      ['Done', 'done'],
    ]);
    const item = (await manager<Item>('POST', `/projects/${p.id}/items`, { title: 'First' })).data;
    expect(item).toMatchObject({ statusId: b.statuses[0].id, category: 'todo' });
    const done = (await manager<Item>('PATCH', `/items/${item.id}`, { statusId: b.statuses[3].id })).data;
    expect(done.category).toBe('done');
    const foreign = (await manager<Board>('GET', `/projects/${project.id}/board`)).data.statuses[0].id;
    expect((await manager('PATCH', `/items/${item.id}`, { statusId: foreign })).status).toBe(400);

    const json = (await manager<any>('GET', `/projects/${p.id}/export`)).data;
    expect(json.items[0]).toMatchObject({ status: 'Done' });
    expect(json.items[0].statusId).toBeUndefined();
    const copy = (await manager<Project>('POST', '/projects', { name: 'Flow copy', key: 'FLOWC' })).data;
    await manager('POST', `/projects/${copy.id}/import`, { format: 'json', content: JSON.stringify(json) });
    const copied = (await manager<Board>('GET', `/projects/${copy.id}/board`)).data;
    expect(copied.items[0].statusId).toBe(copied.statuses[3].id);
  });

  it('adds, renames, reorders and deletes statuses with the workflow rules', async () => {
    const p = (await manager<Project>('POST', '/projects', { name: 'Rules', key: 'RULE' })).data;
    const url = `/projects/${p.id}/statuses`;
    const statuses = async () => (await manager<Board>('GET', `/projects/${p.id}/board`)).data.statuses;
    const [fresh, ready, , done] = await statuses();

    const review = (await manager<Status>('POST', url, { name: ' Review ', category: 'in_progress' })).data;
    expect(review).toMatchObject({ name: 'Review', category: 'in_progress', position: 4 });
    expect((await manager('POST', url, { name: 'review', category: 'todo' })).data).toEqual({ error: 'A status with that name already exists' });
    expect((await manager('PATCH', `${url}/${ready.id}`, { name: 'REVIEW' })).status).toBe(400);
    expect((await manager<Status>('PATCH', `${url}/${ready.id}`, { name: 'Selected' })).data.name).toBe('Selected');
    expect((await manager('POST', url, { name: 'x'.repeat(31), category: 'todo' })).status).toBe(400);

    const lastDone = 'Each category needs at least one status (To do, In progress, Done)';
    expect((await manager('DELETE', `${url}/${done.id}`)).data).toEqual({ error: lastDone });
    expect((await manager('PATCH', `${url}/${done.id}`, { category: 'todo' })).data).toEqual({ error: lastDone });

    const ids = (await statuses()).map((s) => s.id);
    expect((await manager('PUT', `${url}/order`, { ids: ids.slice(1) })).status).toBe(400);
    expect((await manager('PUT', `${url}/order`, { ids: [...ids].reverse() })).status).toBe(204);
    expect((await statuses()).map((s) => s.id)).toEqual([...ids].reverse());

    const item = (await manager<Item>('POST', `/projects/${p.id}/items`, { title: 'Moving', statusId: fresh.id })).data;
    expect((await manager('DELETE', `${url}/${fresh.id}`)).data).toEqual({ error: 'Choose where its items go' });
    expect((await manager('DELETE', `${url}/${fresh.id}?moveTo=${fresh.id}`)).status).toBe(400);
    expect((await manager('DELETE', `${url}/${fresh.id}?moveTo=${review.id}`)).status).toBe(204);
    const after = (await manager<Board>('GET', `/projects/${p.id}/board`)).data;
    expect(after.statuses.some((s) => s.id === fresh.id)).toBe(false);
    expect(after.items.find((i) => i.id === item.id)).toMatchObject({ statusId: review.id, category: 'in_progress' });
    // Review now holds the moved item; a status without items needs no target.
    expect((await manager('DELETE', `${url}/${review.id}`)).data).toEqual({ error: 'Choose where its items go' });
    const spare = (await manager<Status>('POST', url, { name: 'Spare', category: 'todo' })).data;
    expect((await manager('DELETE', `${url}/${spare.id}`)).status).toBe(204);
  });

  it('refuses status changes from viewers', async () => {
    const url = `/projects/${project.id}/statuses`;
    const first = (await viewer<Board>('GET', `/projects/${project.id}/board`)).data.statuses[0];
    expect((await viewer('POST', url, { name: 'Nope', category: 'todo' })).status).toBe(403);
    expect((await viewer('PATCH', `${url}/${first.id}`, { name: 'Nope' })).status).toBe(403);
    expect((await viewer('PUT', `${url}/order`, { ids: [] })).status).toBe(403);
    expect((await viewer('DELETE', `${url}/${first.id}`)).status).toBe(403);
  });
});

describe('import and export', () => {
  it('exports CSV and JSON that import into another project', async () => {
    const csv = (await manager<string>('GET', `/projects/${project.id}/export?format=csv`)).data;
    expect(csv).toContain('WEB-1,story,Checkout');
    const json = (await manager<any>('GET', `/projects/${project.id}/export`)).data;
    expect(json.format).toBe('backlogmatters');

    for (const [key, format, content] of [['CSVP', 'csv', csv], ['JSNP', 'json', JSON.stringify(json)]] as const) {
      const target = (await manager<Project>('POST', '/projects', { name: `Copy ${format}`, key })).data;
      const result = (await manager<ImportResult>('POST', `/projects/${target.id}/import`, { format, content })).data;
      expect(result).toEqual({ items: 3, epics: 1, releases: 1, dependencies: 1, skipped: 0 });
      const copy = (await manager<Board>('GET', `/projects/${target.id}/board`)).data;
      expect(copy.items.map((i) => i.title)).toEqual(['Wishlist', 'Checkout', 'Search']);
      const checkout = copy.items[1];
      expect(checkout).toMatchObject({ moscow: 'must', urgency: 'soon', dueDate: '2027-03-01', effort: 3 });
      expect(copy.epics.find((e) => e.id === checkout.epicId)?.title).toBe('Buying');
      expect(copy.dependencies).toEqual([{ blockerId: copy.items[2].id, blockedId: checkout.id }]);
    }
  });

  it('reads Jira-style columns and turns Epic rows into epics', async () => {
    const target = (await manager<Project>('POST', '/projects', { name: 'Jira', key: 'JIRA' })).data;
    const content = 'Issue Type,Summary,Story Points,Status,Sprint,Priority\nEpic,Payments,,,,\nBug,Card declined,2,In Progress,Sprint 4,Highest\nStory,,1,,,\n';
    const result = (await manager<ImportResult>('POST', `/projects/${target.id}/import`, { format: 'csv', content })).data;
    expect(result).toEqual({ items: 1, epics: 1, releases: 1, dependencies: 0, skipped: 1 });
    const imported = (await manager<Board>('GET', `/projects/${target.id}/board`)).data;
    expect(imported.items[0]).toMatchObject({ type: 'bug', title: 'Card declined', effort: 2, category: 'in_progress', moscow: 'must' });
    const sized = (await manager<ImportResult>('POST', `/projects/${target.id}/import`, { format: 'csv', content: 'Title,MoSCoW,Size\nSized,Could,L\n' })).data;
    expect(sized.items).toBe(1);
    const again = (await manager<Board>('GET', `/projects/${target.id}/board`)).data;
    expect(again.items[1]).toMatchObject({ title: 'Sized', moscow: 'could', effort: 5 });
    expect((await manager('POST', `/projects/${target.id}/import`, { format: 'csv', content: 'a,b\n1,2' })).status).toBe(400);
  });
});

describe('account safety', () => {
  it('signs a user out everywhere when an administrator disables them', async () => {
    const vic = (await admin<User[]>('GET', '/admin/users')).data.find((u) => u.username === 'vic')!;
    expect((await admin('PATCH', `/admin/users/${vic.id}`, { disabled: true })).status).toBe(200);
    expect((await viewer('GET', '/projects')).status).toBe(401);
    expect((await viewer('POST', '/auth/login', { username: 'vic', password: 'password1' })).status).toBe(401);
  });

  it('changes a password only with the current one', async () => {
    expect((await manager('POST', '/auth/password', { current: 'nope', next: 'new-password' })).status).toBe(400);
    expect((await manager('POST', '/auth/password', { current: 'password1', next: 'new-password' })).status).toBe(204);
    expect((await manager('GET', '/projects')).status).toBe(200);
    expect((await client()('POST', '/auth/login', { username: 'mia', password: 'new-password' })).status).toBe(200);
  });

  it('lets an administrator download a backup', async () => {
    expect((await manager('GET', '/admin/backup')).status).toBe(403);
    const res = await admin<string>('GET', '/admin/backup');
    expect(res.status).toBe(200);
    expect(res.data.startsWith('SQLite format 3')).toBe(true);
  });
});
