import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { User } from '../../shared/types';
import { createApp } from '../src/app';
import { openDb } from '../src/db';
import { Store } from '../src/store';

const store = new Store(openDb(':memory:'));
const server = createApp(store, { accounts: false }).listen(0, '127.0.0.1');
const user = (username: string, role: User['role']) => store.createUser({ username, displayName: username, passwordHash: 'x', role });
const owner = user('owner', 'manager');
const other = user('other', 'manager');
let web: number, old: number, secret: number;

const find = (filter: Parameters<Store['searchItems']>[1], as = owner) => store.searchItems(as, filter, 50, 0);
const titles = (filter: Parameters<Store['searchItems']>[1], as = owner) => find(filter, as).items.map((i) => i.title);

beforeAll(() => {
  web = store.createProject({ key: 'WEB', name: 'Web', ownerId: owner.id });
  old = store.createProject({ key: 'OLD', name: 'Old', ownerId: owner.id });
  secret = store.createProject({ key: 'SEC', name: 'Secret', ownerId: other.id });
  const login = store.createItem(web, { title: 'Login page', description: 'Uses 100% of the ÉCRAN', assigneeName: 'Zoé' });
  store.setItemLabels(web, login, ['UI', 'Élan']);
  store.createItem(web, { title: 'Mentions WEB-1', acceptanceCriteria: 'login works' });
  const done = store.listStatuses(web).find((s) => s.category === 'done')!.id;
  store.createItem(web, { title: 'Login finished', statusId: done });
  store.createItem(old, { title: 'Login archived' });
  store.updateProject(old, { archived: true });
  const hidden = store.createItem(secret, { title: 'Login secret', assigneeName: 'Hidden person' });
  store.setItemLabels(secret, hidden, ['Hidden label']);
});
afterAll(() => server.close());

describe('search', () => {
  it('needs every word, in any searched field and any case', () => {
    expect(titles({ q: 'PAGE login' })).toEqual(['Login page']);
    expect(titles({ q: 'login works' })).toEqual(['Mentions WEB-1']);
    expect(titles({ q: 'écran' })).toEqual(['Login page']);
    expect(titles({ q: 'login nothing' })).toEqual([]);
  });

  it('treats % and _ as ordinary characters', () => {
    expect(titles({ q: '100%' })).toEqual(['Login page']);
    expect(titles({ q: 'l_gin' })).toEqual([]);
  });

  it('puts an exact key first, and done then archived last', () => {
    expect(titles({ q: 'web-1' })).toEqual(['Login page', 'Mentions WEB-1']);
    expect(titles({ q: 'login' }).slice(2)).toEqual(['Login finished', 'Login archived']);
  });

  it('combines name filters with the text', () => {
    expect(titles({ label: 'ui', assignee: 'ZOÉ', q: 'login' })).toEqual(['Login page']);
    expect(titles({ label: 'élan' })).toEqual(['Login page']);
    expect(titles({ status: 'done' })).toEqual(['Login finished']);
    expect(titles({ status: 'done', label: 'ui' })).toEqual([]);
  });

  it('returns the names a reader needs', () => {
    const [item] = find({ q: 'WEB-1' }).items;
    expect(item).toMatchObject({ key: 'WEB-1', projectName: 'Web', projectArchived: false, statusName: 'Backlog', labels: ['UI', 'Élan'] });
    expect(item.labelIds).toHaveLength(2);
  });

  it('never reveals a project the user cannot see', () => {
    expect(find({ q: 'secret' })).toEqual({ items: [], total: 0 });
    expect(find({ q: 'SEC-1' }).total).toBe(0);
    const options = store.searchOptions(owner);
    expect(options).toMatchObject({ labels: ['UI', 'Élan'], assignees: ['Zoé'] });
    expect(titles({ q: 'secret' }, other)).toEqual(['Login secret']);
    store.setMember(secret, owner.id, 'viewer');
    expect(titles({ q: 'secret' })).toEqual(['Login secret']);
    store.removeMember(secret, owner.id);
  });

  it('is served by v1, paged, and rejects bad input', async () => {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/search`;
    const body = await (await fetch(`${base}?q=login&limit=1&offset=1&label=`)).json();
    expect(body).toMatchObject({ total: 5, limit: 1, offset: 1 });
    expect(body.items).toHaveLength(1);
    // The published fields: adding is fine, removing or renaming breaks other people's programs.
    expect(Object.keys(body.items[0])).toEqual(
      expect.arrayContaining(['id', 'projectId', 'title', 'key', 'projectName', 'projectArchived', 'statusName', 'labels', 'labelIds', 'category', 'assigneeName']),
    );
    for (const bad of ['limit=0', `q=${'x'.repeat(201)}`, 'q=a&q=b']) expect((await fetch(`${base}?${bad}`)).status, bad).toBe(400);
  });
});
