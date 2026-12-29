import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { createToken, hashPassword } from '../src/auth';
import { openDb } from '../src/db';
import { Store } from '../src/store';

const server = createApp(new Store(openDb(':memory:')), { accounts: false }).listen(0, '127.0.0.1');
const clients: Client[] = [];

async function connect(url: string, token = ''): Promise<Client> {
  const client = new Client({ name: 'test', version: '1.0.0' });
  const env = { ...(process.env as Record<string, string>), BM_URL: url, BM_TOKEN: token };
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ['--import', 'tsx', 'server/src/mcp.ts'], env }));
  clients.push(client);
  return client;
}

let mcp: Client;
async function raw(name: string, args: Record<string, unknown> = {}, client = mcp) {
  const res = await client.callTool({ name, arguments: args });
  return { failed: !!res.isError, text: (res.content as { text: string }[])[0].text };
}
async function ok(name: string, args: Record<string, unknown> = {}): Promise<any> {
  const { failed, text } = await raw(name, args);
  expect(failed, text).toBe(false);
  return JSON.parse(text);
}

beforeAll(async () => {
  if (!server.listening) await new Promise((resolve) => server.once('listening', resolve));
  mcp = await connect(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
}, 20_000);
afterAll(async () => {
  await Promise.all(clients.map((c) => c.close()));
  server.close();
});

describe('MCP server', () => {
  it('has no delete tools and marks the read tools', async () => {
    const { tools } = await mcp.listTools();
    expect(tools.filter((t) => t.annotations?.readOnlyHint).map((t) => t.name).sort()).toEqual(['get_board', 'get_item', 'get_project', 'list_projects', 'search_items']);
    expect(tools.map((t) => t.name).filter((n) => /delete|remove/.test(n))).toEqual([]);
    expect(tools).toHaveLength(14);
  });

  it('goes from a new project to a finished item', async () => {
    await ok('create_project', { name: 'Web', key: 'web' });
    expect((await ok('list_projects'))[0]).toMatchObject({ key: 'WEB', itemCount: 0 });
    const epic = await ok('create_epic', { project: 'WEB', title: 'Checkout' });
    const sprint = await ok('create_sprint', { project: 'WEB', name: 'Sprint 1', startDate: '2027-01-04', endDate: '2027-01-15' });
    const first = await ok('create_item', { project: 'WEB', title: 'Cart', type: 'story', size: 'M', labels: ['ui'], epicId: epic.id, sprintId: sprint.id });
    expect(first).toMatchObject({ key: 'WEB-1', status: 'Backlog', size: 'M', labels: ['ui'], epicId: epic.id, sprintId: sprint.id });
    for (const title of ['Pay', 'Mail']) await ok('create_item', { project: 'WEB', title });

    await ok('rank_item', { item: 'WEB-3' });
    await ok('rank_item', { item: 'WEB-1', before: 'web-2' });
    const order = async () => (await ok('get_board', { project: 'WEB' }))[0].items.map((i: any) => i.key);
    expect(await order()).toEqual(['WEB-3', 'WEB-1', 'WEB-2']);
    await ok('rank_item', { item: 'WEB-2', before: 'WEB-1' });
    expect(await order()).toEqual(['WEB-3', 'WEB-2', 'WEB-1']);

    expect((await ok('start_sprint', { project: 'WEB', sprintId: sprint.id })).status).toBe('active');
    const moved = await ok('update_item', { item: 'WEB-1', status: 'in progress', assignee: 'Sam', priority: 'must' });
    expect(moved).toMatchObject({ status: 'In progress', assignee: 'Sam', priority: 'must', title: 'Cart', size: 'M', labels: ['ui'] });
    await ok('add_comment', { item: 'WEB-1', body: 'Works on phones too' });
    await ok('update_item', { item: 'WEB-1', status: 'Done', assignee: null });
    await ok('update_item', { item: 'WEB-2', sprintId: sprint.id });
    expect(await ok('complete_sprint', { project: 'WEB', sprintId: sprint.id, moveOpenItemsTo: null })).toEqual({ moved: 1 });

    const item = await ok('get_item', { item: 'WEB-1' });
    expect(item).toMatchObject({ status: 'Done', assignee: null, blockedBy: [] });
    expect(item.comments).toMatchObject([{ body: 'Works on phones too' }]);
    const board = await ok('get_board', { project: 'WEB' });
    expect(board.at(-1)).toEqual({ status: 'Done', count: 1 });
    expect((await ok('get_board', { project: 'WEB', sprintId: sprint.id, includeDone: true })).at(-1).items).toHaveLength(1);
    expect(await ok('search_items', { words: 'cart', status: 'done' })).toMatchObject({ total: 1, items: [{ key: 'WEB-1' }] });
    expect((await ok('get_project', { project: 'WEB' })).sprints[0].status).toBe('done');
  });

  it('lists blockers that are still open', async () => {
    const api = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
    const id = async (key: string) => (await (await fetch(`${api}/search?q=${key}`)).json()).items[0].id;
    for (const blocker of ['WEB-1', 'WEB-3'])
      await fetch(`${api}/items/${await id('WEB-2')}/dependencies`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'bm' },
        body: JSON.stringify({ blockerId: await id(blocker) }),
      });
    expect((await ok('get_item', { item: 'WEB-2' })).blockedBy).toEqual([{ key: 'WEB-3', title: 'Mail' }]);
  });

  it('puts tasks in a story and shows its progress', async () => {
    await ok('create_project', { name: 'Stories', key: 'STO' });
    const sprint = await ok('create_sprint', { project: 'STO', name: 'Sprint 1' });
    await ok('create_item', { project: 'STO', title: 'Shop', type: 'story', sprintId: sprint.id });
    expect(await ok('create_item', { project: 'STO', title: 'Pay', story: 'sto-1' })).toMatchObject({ key: 'STO-2', type: 'task', story: 'STO-1' });
    await ok('create_item', { project: 'STO', title: 'Mail', type: 'task' });
    expect((await ok('update_item', { item: 'STO-3', story: 'STO-1' })).story).toBe('STO-1');
    expect((await ok('update_item', { item: 'STO-2', status: 'Done' })).story).toBe('STO-1');

    const story = await ok('get_item', { item: 'STO-1' });
    expect(story).toMatchObject({ status: 'In progress', story: null, progress: { done: 1, total: 2 } });
    expect(story.tasks).toEqual([{ key: 'STO-2', title: 'Pay', done: true }, { key: 'STO-3', title: 'Mail', done: false }]);
    expect(await ok('get_item', { item: 'STO-3' })).not.toHaveProperty('tasks');
    // The tasks are not in the sprint, and still count.
    const board = await ok('get_board', { project: 'STO', sprintId: sprint.id });
    expect(board.flatMap((s: any) => s.items ?? [])).toMatchObject([{ key: 'STO-1', progress: { done: 1, total: 2 } }]);
    expect((await ok('search_items', { words: 'mail STO' })).items).toMatchObject([{ key: 'STO-3', story: 'STO-1' }]);

    expect((await ok('update_item', { item: 'STO-3', story: null })).story).toBe(null);
    expect((await ok('get_item', { item: 'STO-1' })).progress).toEqual({ done: 1, total: 1 });
    for (const [wrong, message] of [['STO-2', 'not in this project'], ['WEB-1', 'not in this project'], ['STO-99', 'no item STO-99']]) {
      const res = await raw('update_item', { item: 'STO-3', story: wrong });
      expect(res.failed, wrong).toBe(true);
      expect(res.text).toContain(message);
    }
  });

  it('reads boards longer than one page', async () => {
    await ok('create_project', { name: 'Long', key: 'LONG' });
    const p = (await (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/projects`)).json()).find((x: any) => x.key === 'LONG');
    for (let n = 1; n <= 205; n++)
      await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/projects/${p.id}/items`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'bm' },
        body: JSON.stringify({ title: `Item ${n}` }),
      });
    expect((await ok('get_board', { project: 'LONG' }))[0].items.at(-1).key).toBe('LONG-205');
  });

  it('explains mistakes', async () => {
    const cases: [string, Record<string, unknown>, string][] = [
      ['get_project', { project: 'NOPE' }, 'Projects: '],
      ['get_item', { item: 'WEB-99' }, 'no item WEB-99'],
      ['update_item', { item: 'WEB-1', status: 'Doing' }, 'Statuses: Backlog, Ready to start, In progress, Done'],
      ['update_item', { item: 'WEB-1', state: 'Done' }, 'state'],
      ['rank_item', { item: 'WEB-1', before: 'LONG-1' }, 'same project'],
      ['create_item', { project: 'WEB', title: '' }, 'title'],
    ];
    for (const [name, args, message] of cases) {
      const res = await raw(name, args);
      expect(res.failed, name).toBe(true);
      expect(res.text).toContain(message);
    }
  });

  it('works with sign-in on when given a token', async () => {
    const store = new Store(openDb(':memory:'));
    const person = (username: string, displayName: string) => store.createUser({ username, displayName, passwordHash: hashPassword('password1'), role: 'manager' });
    const [mia, sam, twin] = [person('mia', 'Mia'), person('sam', 'Sam Lee'), person('sam2', 'Sam Lee')];
    const locked = createApp(store, { accounts: true }).listen(0, '127.0.0.1');
    await new Promise((resolve) => locked.once('listening', resolve));
    const url = `http://127.0.0.1:${(locked.address() as AddressInfo).port}`;
    const make = (readOnly: boolean) => createToken(store, mia.id, { name: 'MCP', readOnly, expiresAt: null });
    const full = make(false);
    const [client, reader, wrong] = await Promise.all([connect(url, ` ${full.token}\n`), connect(url, make(true).token), connect(url, 'bm_wrong…')]);
    const use = (name: string, args: Record<string, unknown> = {}, c = client) => raw(name, args, c);
    try {
      expect((await use('create_project', { name: 'Team', key: 'TEAM' })).failed).toBe(false);
      const project = store.listProjects(mia)[0];
      expect(project.ownerName).toBe('Mia');
      store.setMember(project.id, sam.id, 'editor');

      const made = await use('create_item', { project: 'TEAM', title: 'Plan', assignee: 'sam lee' });
      expect(JSON.parse(made.text)).toMatchObject({ key: 'TEAM-1', assignee: 'Sam Lee' });
      expect(store.listItems(project.id)[0].assigneeId).toBe(sam.id);
      expect(JSON.parse((await use('update_item', { item: 'TEAM-1', assignee: 'Mia' })).text).assignee).toBe('Mia');
      expect(JSON.parse((await use('update_item', { item: 'TEAM-1', status: 'Done' })).text).assignee).toBe('Mia');
      expect(JSON.parse((await use('update_item', { item: 'TEAM-1', assignee: null })).text).assignee).toBe(null);
      expect(await use('update_item', { item: 'TEAM-1', assignee: 'Zoe' })).toMatchObject({ failed: true, text: expect.stringContaining('People: Mia, Sam Lee (sam)') });
      store.setMember(project.id, twin.id, 'viewer');
      expect(await use('update_item', { item: 'TEAM-1', assignee: 'Sam Lee' })).toMatchObject({ failed: true, text: expect.stringContaining('use the username') });
      expect((await use('update_item', { item: 'TEAM-1', assignee: 'sam2' })).failed).toBe(false);
      expect(store.listItems(project.id)[0].assigneeId).toBe(twin.id);

      expect((await use('list_projects', {}, reader)).failed).toBe(false);
      expect(await use('add_comment', { item: 'TEAM-1', body: 'No' }, reader)).toMatchObject({ failed: true, text: expect.stringContaining('read-only') });

      store.deleteToken(mia.id, full.id);
      for (const c of [client, wrong]) {
        const refused = await use('list_projects', {}, c);
        expect(refused).toMatchObject({ failed: true, text: expect.stringContaining('BM_TOKEN is wrong, expired or revoked') });
        expect(refused.text).not.toContain('bm_');
      }
    } finally {
      locked.close();
    }
  }, 20_000);

  it('says when the app is not running, or needs a token', async () => {
    const stopped = await raw('list_projects', {}, await connect('http://127.0.0.1:1'));
    expect(stopped).toMatchObject({ failed: true, text: expect.stringContaining('docker compose up -d') });
    const locked = createApp(new Store(openDb(':memory:'))).listen(0, '127.0.0.1');
    await new Promise((resolve) => locked.once('listening', resolve));
    const refused = await raw('list_projects', {}, await connect(`http://127.0.0.1:${(locked.address() as AddressInfo).port}`));
    locked.close();
    expect(refused).toMatchObject({ failed: true, text: expect.stringContaining('needs an access token') });
  }, 20_000);
});
