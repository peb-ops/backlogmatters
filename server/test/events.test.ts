import { beforeEach, expect, it } from 'vitest';
import { openDb } from '../src/db';
import { Store } from '../src/store';
import { exportJson, importCsv, importJson } from '../src/transfer';

let db: ReturnType<typeof openDb>;
let store: Store;
let projectId: number;
let userId: number;

/** The events saved since the last call. */
function saved(): { type: string; payload: any }[] {
  const rows = db.prepare('SELECT type, payload FROM events ORDER BY id').all() as { type: string; payload: string }[];
  db.exec('DELETE FROM events');
  return rows.map((r) => ({ type: r.type, payload: JSON.parse(r.payload) }));
}
const types = () => saved().map((e) => e.type);

beforeEach(() => {
  db = openDb(':memory:');
  store = new Store(db);
  userId = store.createUser({ username: 'mia', displayName: 'Mia', passwordHash: 'x', role: 'manager' }).id;
  projectId = store.createProject({ key: 'EVT', name: 'Events', ownerId: userId });
  store.setWebhook(projectId, 'http://127.0.0.1/');
});

it('saves one event with the new state for each item change', () => {
  const id = store.createItem(projectId, { title: 'Pay' }, userId, ['ui']);
  const [made] = saved();
  expect(made).toMatchObject({ type: 'item.created', payload: { project: 'EVT', item: { id, number: 1, title: 'Pay' } } });
  expect(made.payload.item.labelIds).toHaveLength(1);

  store.updateItem(id, { title: 'Pay now' }, userId, ['ui', 'api']);
  const changes = saved();
  expect(changes).toMatchObject([{ type: 'item.updated', payload: { item: { title: 'Pay now' } } }]);
  expect(changes[0].payload.item.labelIds).toHaveLength(2);

  store.updateItem(id, {}, userId, ['ui']);
  expect(types()).toEqual(['item.updated']);
  store.updateItem(id, { title: 'Pay now' }, userId, ['ui']);
  expect(types()).toEqual([]);

  store.createComment(id, userId, 'Hello');
  expect(saved()).toMatchObject([{ type: 'comment.added', payload: { item: { id }, comment: { body: 'Hello', userName: 'Mia' } } }]);
  store.deleteItem(id, userId);
  expect(saved()).toMatchObject([{ type: 'item.deleted', payload: { item: { id, title: 'Pay now' } } }]);
});

it('saves changes that follow from another change', () => {
  const story = store.createItem(projectId, { title: 'Story', type: 'story' }, userId);
  const done = store.listStatuses(projectId).find((s) => s.category === 'done')!.id;
  const task = store.createItem(projectId, { title: 'Task', type: 'task', storyId: story }, userId);
  saved();
  store.updateItem(task, { statusId: done }, userId);
  expect(saved().map((e) => e.payload.item.id)).toEqual([task, story]);
  store.deleteItem(story, userId);
  expect(saved().map((e) => [e.type, e.payload.item.id])).toEqual([['item.updated', task], ['item.deleted', story]]);
});

it('saves a sprint starting and completing, by button or by edit', () => {
  const sprint = store.createRelease(projectId, { name: 'S1' });
  store.createItem(projectId, { title: 'Open', releaseId: sprint }, userId);
  saved();
  store.startRelease(sprint);
  expect(saved()).toMatchObject([{ type: 'sprint.started', payload: { sprint: { id: sprint, status: 'active' } } }]);
  store.updateRelease(sprint, { name: 'Sprint 1' });
  expect(types()).toEqual([]);
  store.completeRelease(sprint, null, userId);
  expect(types()).toEqual(['item.updated', 'sprint.completed']);

  const other = store.createRelease(projectId, { name: 'S2' });
  store.updateRelease(other, { status: 'active' });
  store.updateRelease(other, { status: 'done' });
  expect(types()).toEqual(['sprint.started', 'sprint.completed']);
});

it('saves no event when the change is rolled back', () => {
  expect(() =>
    store.transaction(() => {
      store.createItem(projectId, { title: 'Lost' }, userId);
      throw new Error('stop');
    }),
  ).toThrow('stop');
  expect(types()).toEqual([]);
});

it('saves no events for imports, and saves them again afterwards', () => {
  const sprint = store.createRelease(projectId, { name: 'S1', status: 'active' });
  const story = store.createItem(projectId, { title: 'Story', type: 'story' }, userId);
  const done = store.listStatuses(projectId).find((s) => s.category === 'done')!.id;
  const task = store.createItem(projectId, { title: 'Task', type: 'task', storyId: story, releaseId: sprint, statusId: done }, userId, ['ui']);
  store.createComment(task, userId, 'Hello');
  const file = JSON.stringify(exportJson(store, store.board(store.getProject(store.getUser(userId)!, projectId)!)));
  const target = store.createProject({ key: 'TWO', name: 'Two', ownerId: userId });
  store.setWebhook(target, 'http://127.0.0.1/');
  saved();

  importJson(store, target, userId, file);
  importCsv(store, target, userId, 'title\nFrom CSV');
  expect(store.listItems(target)).toHaveLength(3);
  expect(types()).toEqual([]);

  expect(() => importJson(store, target, userId, 'not json')).toThrow();
  store.createItem(target, { title: 'By hand' }, userId);
  expect(types()).toEqual(['item.created']);
});
