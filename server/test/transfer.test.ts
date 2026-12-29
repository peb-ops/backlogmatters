import { describe, expect, it } from 'vitest';
import { openDb } from '../src/db';
import { Store } from '../src/store';
import { exportCsv, exportJson, importCsv, importJson } from '../src/transfer';

function setup() {
  const store = new Store(openDb(':memory:'));
  const boss = store.createUser({ username: 'boss', displayName: 'The Boss', passwordHash: '!', role: 'admin' });
  const mia = store.createUser({ username: 'mia', displayName: 'Mia', passwordHash: '!', role: 'manager' });
  const project = (key: string) => store.getProject(boss, store.createProject({ key, name: key, ownerId: mia.id }))!;
  return { store, boss, mia, project };
}

describe('JSON export version 2', () => {
  it('round-trips statuses, boards, labels, assignees, comments and history', () => {
    const { store, boss, mia, project } = setup();
    const src = project('SRC');
    const [, , doing, done] = store.listStatuses(src.id);
    const review = store.createStatus(src.id, { name: 'Review', category: 'in_progress' });
    const epic = store.createEpic(src.id, { title: 'Checkout' });
    const sprint = store.createRelease(src.id, { name: 'Sprint 1', startDate: '2026-03-01', endDate: '2026-03-10' });
    const a = store.createItem(src.id, { title: 'Pay', epicId: epic, releaseId: sprint, effort: 3, assigneeId: mia.id, assigneeName: 'Mia' }, mia.id);
    const b = store.createItem(src.id, { title: 'Ship', assigneeName: 'Someone gone' }, mia.id);
    store.setItemLabels(src.id, a, ['Frontend', 'urgent']);
    store.updateItem(a, { statusId: doing.id }, mia.id);
    store.updateItem(a, { statusId: done.id }, mia.id);
    store.createComment(a, mia.id, 'Looks good');
    store.createComment(b, boss.id, 'Who owns this?');

    const kanban = store.listBoards(src.id)[0];
    store.updateBoard(kanban.id, {
      name: 'Kanban',
      columns: [
        { name: 'To do', wipLimit: null, statusIds: store.listStatuses(src.id).filter((s) => s.category === 'todo').map((s) => s.id) },
        { name: 'Doing', wipLimit: 2, statusIds: [doing.id, review] },
        { name: 'Done', wipLimit: null, statusIds: [done.id] },
      ],
      filter: { labelIds: [store.labelId(src.id, 'Frontend')], epicIds: [epic, null], types: ['story'] },
    });
    store.clearBoard(kanban.id, '2026-03-05T00:00:00.000Z');
    store.createBoard(src.id, 'Team', 'scrum');

    const file = JSON.parse(JSON.stringify(exportJson(store, store.board(src))));
    file.boards[0].swimlanes = 'assignee'; // in files from older versions, and ignored
    expect(file.version).toBe(2);
    expect(file.items[0]).not.toHaveProperty('assigneeId');

    // Into a new project where only the owner (Mia) has access, so the boss is not a known author there.
    const dst = project('DST');
    store.createUser({ username: 'other', displayName: 'Other', passwordHash: '!', role: 'manager' });
    const result = importJson(store, dst.id, mia.id, JSON.stringify(file), true);
    expect(result).toMatchObject({ items: 2, epics: 1, releases: 1 });

    const copy = store.board(store.getProject(boss, dst.id)!);
    expect(copy.statuses.map((s) => [s.name, s.category])).toEqual(store.listStatuses(src.id).map((s) => [s.name, s.category]));
    expect(copy.labels.map((l) => l.name).sort()).toEqual(['Frontend', 'urgent']);

    const name = (id: number) => copy.statuses.find((s) => s.id === id)!.name;
    const [k, team] = [copy.boards.find((x) => x.name === 'Kanban')!, copy.boards.find((x) => x.name === 'Team')!];
    expect(copy.boards).toHaveLength(2);
    expect(k.columns.map((c) => [c.name, c.wipLimit, c.statusIds.map(name)])).toEqual([
      ['To do', null, ['Backlog', 'Ready to start']],
      ['Doing', 2, ['In progress', 'Review']],
      ['Done', null, ['Done']],
    ]);
    expect(k.clearedAt).toBe('2026-03-05T00:00:00.000Z');
    expect(k.filter).toEqual({ types: ['story'], epicIds: [copy.epics[0].id, null], labelIds: [copy.labels.find((l) => l.name === 'Frontend')!.id] });
    expect(team.kind).toBe('scrum');

    // Importing again with an older clear time and broken timestamps: the board keeps its later clear, bad events are dropped.
    store.clearBoard(k.id, '2026-04-01T00:00:00.000Z');
    const broken = { ...file, items: [file.items[0]], comments: [], boards: file.boards.slice(0, 1) };
    broken.events = file.events.filter((e: any) => e.itemId === file.items[0].id).map((e: any, i: number) => (i ? e : { ...e, at: 'yesterday' }));
    importJson(store, dst.id, mia.id, JSON.stringify(broken), true);
    expect(store.listBoards(dst.id).find((x) => x.id === k.id)!.clearedAt).toBe('2026-04-01T00:00:00.000Z');
    const again = store.listItems(dst.id).filter((i) => i.title === file.items[0].title).pop()!;
    expect(store.listEvents(again.id)).toHaveLength(broken.events.length - 1);

    const pay = copy.items.find((i) => i.title === 'Pay')!;
    const ship = copy.items.find((i) => i.title === 'Ship')!;
    expect(pay).toMatchObject({ assigneeId: mia.id, assigneeName: 'Mia', category: 'done', releaseId: copy.releases[0].id });
    expect(pay.labelIds.map((id) => copy.labels.find((l) => l.id === id)!.name)).toEqual(['Frontend', 'urgent']);
    expect(ship).toMatchObject({ assigneeId: null, assigneeName: 'Someone gone' });
    // Done time comes from the imported history, not the import.
    expect(pay.doneAt).toBe(store.board(src).items.find((i) => i.title === 'Pay')!.doneAt);

    expect(store.listComments(pay.id).map((c) => [c.userName, c.body])).toEqual([['Mia', 'Looks good']]);
    expect(store.listComments(ship.id).map((c) => [c.userName, c.body])).toEqual([['Mia', '(originally by The Boss) Who owns this?']]);
    const events = store.listEvents(pay.id);
    expect(events.map((e) => e.field)).toEqual(['status', 'status', 'created']);
    expect(events[0].newValue).toEqual({ id: copy.statuses.find((s) => s.name === 'Done')!.id, text: 'Done', category: 'done' });
  });

  it('never saves imported comments or history in the name of someone else', () => {
    const { store, boss, mia, project } = setup();
    const file = JSON.stringify({
      format: 'backlogmatters',
      version: 2,
      items: [{ id: 1, title: 'Plan', type: 'task', assigneeName: 'The Boss' }],
      comments: [
        { itemId: 1, author: ' the boss ', body: 'Approved', createdAt: '2026-03-01T00:00:00.000Z' },
        { itemId: 1, author: 'Mia', body: 'Mine', createdAt: '2026-03-02T00:00:00.000Z' },
      ],
      events: [{ itemId: 1, user: 'The Boss', at: '2026-03-01T00:00:00.000Z', field: 'created', oldValue: null, newValue: { text: 'Backlog', category: 'todo' } }],
    });
    const load = (key: string, accounts: boolean) => {
      const p = project(key);
      store.setMember(p.id, boss.id, 'editor');
      store.setMember(p.id, mia.id, 'editor');
      importJson(store, p.id, mia.id, file, accounts);
      const [item] = store.listItems(p.id);
      return { item, comments: store.listComments(item.id).map((c) => [c.userName, c.body]), events: store.listEvents(item.id).map((e) => e.userName) };
    };
    const signedIn = load('ON', true);
    expect(signedIn.comments).toEqual([['Mia', '(originally by the boss) Approved'], ['Mia', 'Mine']]);
    expect(signedIn.events).toEqual(['Mia']);
    // Assigning work to someone is something an editor may do.
    expect(signedIn.item.assigneeId).toBe(boss.id);

    // Without sign-in there is nobody to pretend to be, so authors are kept.
    const signedOut = load('OFF', false);
    expect(signedOut.comments).toEqual([['The Boss', 'Approved'], ['Mia', 'Mine']]);
    expect(signedOut.events).toEqual(['The Boss']);
  });

  it('still imports a version 1 file', () => {
    const { store, mia, project } = setup();
    const p = project('OLD');
    const v1 = {
      format: 'backlogmatters',
      version: 1,
      epics: [{ id: 1, title: 'Epic' }],
      releases: [{ id: 1, name: 'R1', status: 'planned' }],
      items: [
        { id: 1, title: 'Started', status: 'in_progress', epicId: 1, releaseId: 1, value: 9, effort: 5 },
        { id: 2, title: 'Finished', status: 'done' },
      ],
      dependencies: [{ blockerId: 1, blockedId: 2 }],
    };
    expect(importJson(store, p.id, mia.id, JSON.stringify(v1))).toEqual({ items: 2, epics: 1, releases: 1, dependencies: 1, skipped: 0 });
    const items = store.listItems(p.id);
    expect(items.map((i) => [i.title, i.category, i.moscow])).toEqual([['Started', 'in_progress', 'must'], ['Finished', 'done', null]]);
    expect(store.listBoards(p.id).map((b) => b.name)).toEqual(['Kanban']);
  });
});

describe('tasks in stories', () => {
  /** A task ranked before its story, a story in a status of its own, and a task that changed story. */
  function sample() {
    const s = setup();
    const src = s.project('SRC');
    const [, , doing, done] = s.store.listStatuses(src.id);
    const testing = s.store.createStatus(src.id, { name: 'Testing', category: 'in_progress' });
    const add = (title: string, type: 'story' | 'task' | 'bug', more = {}) => s.store.createItem(src.id, { title, type, ...more }, s.mia.id);
    const pay = add('Pay', 'task', { statusId: done.id });
    const old = add('Old story', 'story');
    const shop = add('Shop', 'story');
    add('Crash', 'bug', { storyId: shop, statusId: doing.id });
    s.store.updateItem(pay, { storyId: old }, s.mia.id);
    s.store.updateItem(pay, { storyId: shop }, s.mia.id);
    s.store.updateItem(shop, { statusId: testing }, s.mia.id);
    return { ...s, src };
  }
  const view = (store: Store, projectId: number) => {
    const items = store.listItems(projectId);
    const status = new Map(store.listStatuses(projectId).map((s) => [s.id, s.name]));
    return items.map((i) => [i.title, i.type, status.get(i.statusId), items.find((x) => x.id === i.storyId)?.title ?? null]);
  };
  const expected = [
    ['Pay', 'task', 'Done', 'Shop'],
    ['Old story', 'story', 'Done', null],
    ['Shop', 'story', 'Testing', null],
    ['Crash', 'bug', 'In progress', 'Shop'],
  ];

  it('keeps stories, their status and history through JSON', () => {
    const { store, mia, project, src } = sample();
    expect(view(store, src.id)).toEqual(expected);
    const dst = project('DST');
    importJson(store, dst.id, mia.id, JSON.stringify(exportJson(store, store.board(src))));
    expect(view(store, dst.id)).toEqual(expected);

    const id = (projectId: number, title: string) => store.listItems(projectId).find((i) => i.title === title)!.id;
    const story = store.listEvents(id(dst.id, 'Pay')).filter((e) => e.field === 'story');
    expect(story.map((e) => e.newValue)).toEqual([
      { id: id(dst.id, 'Shop'), text: 'Shop' },
      { id: id(dst.id, 'Old story'), text: 'Old story' },
    ]);
    for (const title of ['Pay', 'Shop']) expect(store.listEvents(id(dst.id, title))).toHaveLength(store.listEvents(id(src.id, title)).length);
  });

  it('keeps stories through CSV', () => {
    const { store, mia, project, src } = sample();
    const dst = project('DST');
    store.createStatus(dst.id, { name: 'Testing', category: 'in_progress' });
    importCsv(store, dst.id, mia.id, exportCsv(store.board(src)));
    expect(view(store, dst.id)).toEqual(expected);
  });

  it('imports items with a wrong link without the link', () => {
    const { store, mia, project } = setup();
    const csv = project('CSV');
    importCsv(store, csv.id, mia.id, [
      'Key,Type,Title,Status,Story',
      'A-1,,No type,Done,a-2',
      'A-2,story,Shop,New,',
      'A-3,task,Missing,New,A-9',
      'A-4,task,In a task,New,A-3',
      'A-5,story,Nested,New,A-2',
      'A-6,task,In itself,New,A-6',
    ].join('\n'));
    expect(view(store, csv.id)).toEqual([
      ['No type', 'task', 'Done', 'Shop'],
      ['Shop', 'story', 'Done', null],
      ['Missing', 'task', 'Backlog', null],
      ['In a task', 'task', 'Backlog', null],
      ['Nested', 'story', 'Backlog', null],
      ['In itself', 'task', 'Backlog', null],
    ]);

    const json = project('JSON');
    const items = [{ id: 1, title: 'Shop', type: 'story', storyId: 1 }, { id: 2, title: 'Missing', type: 'task', storyId: 9 }, { id: 3, title: 'In a task', type: 'task', storyId: 2 }];
    importJson(store, json.id, mia.id, JSON.stringify({ format: 'backlogmatters', version: 2, items }));
    expect(view(store, json.id).map((i) => i[3])).toEqual([null, null, null]);
  });

  it('still imports files from before stories had tasks', () => {
    const { store, mia, project } = setup();
    const p = project('OLD');
    importCsv(store, p.id, mia.id, 'Key,Type,Title,Status,Epic\nA-1,Story,Shop,New,Web\nA-2,,Pay,Done,Web');
    importJson(store, p.id, mia.id, JSON.stringify({ format: 'backlogmatters', version: 2, items: [{ id: 1, title: 'Mail', type: 'task', status: 'New' }] }));
    expect(view(store, p.id)).toEqual([['Shop', 'story', 'Backlog', null], ['Pay', 'story', 'Done', null], ['Mail', 'task', 'Backlog', null]]);
  });
});

describe('files with the old default statuses', () => {
  const names = (store: Store, projectId: number) => store.listStatuses(projectId).map((s) => s.name);
  const placed = (store: Store, projectId: number) => {
    const status = new Map(store.listStatuses(projectId).map((s) => [s.id, s.name]));
    return store.listItems(projectId).map((i) => [i.title, status.get(i.statusId)]);
  };
  const statuses = [
    { id: 1, name: 'New', category: 'todo', position: 0 },
    { id: 2, name: 'Ready', category: 'todo', position: 1 },
    { id: 3, name: 'In progress', category: 'in_progress', position: 2 },
    { id: 4, name: 'Done', category: 'done', position: 3 },
  ];
  const file = {
    format: 'backlogmatters',
    version: 2,
    statuses,
    boards: [{ name: 'Kanban', kind: 'kanban', columns: statuses.map((s) => ({ name: s.name, statuses: [s.name] })) }],
    items: [{ id: 1, title: 'Idea', type: 'task', status: 'New' }, { id: 2, title: 'Next', type: 'task', status: 'Ready' }],
  };
  const defaults = ['Backlog', 'Ready to start', 'In progress', 'Done'];

  it('puts CSV items in the matching to-do status', () => {
    const { store, mia, project } = setup();
    const p = project('CSV');
    importCsv(store, p.id, mia.id, 'Title,Status\nIdea,New\nNext,Ready\nLater,Backlog\nSoon,Ready to start');
    expect(placed(store, p.id)).toEqual([['Idea', 'Backlog'], ['Next', 'Ready to start'], ['Later', 'Backlog'], ['Soon', 'Ready to start']]);
    expect(names(store, p.id)).toEqual(defaults);
  });

  it('matches them to the current defaults in JSON, on the board too', () => {
    const { store, mia, project } = setup();
    const p = project('JSON');
    importJson(store, p.id, mia.id, JSON.stringify(file));
    expect(names(store, p.id)).toEqual(defaults);
    expect(placed(store, p.id)).toEqual([['Idea', 'Backlog'], ['Next', 'Ready to start']]);
    const ids = store.listStatuses(p.id).map((s) => s.id);
    expect(store.listBoards(p.id)[0].columns.map((c) => [c.name, c.statusIds])).toEqual(defaults.map((name, i) => [name, [ids[i]]]));
  });

  it('keeps New and Ready where the project has them, or the file has both names', () => {
    const { store, mia, project } = setup();
    const old = project('OLD');
    const [backlog, ready] = store.listStatuses(old.id);
    store.updateStatus(backlog.id, { name: 'New' }, mia.id);
    store.updateStatus(ready.id, { name: 'Ready' }, mia.id);
    importJson(store, old.id, mia.id, JSON.stringify(file));
    expect(names(store, old.id)).toEqual(['New', 'Ready', 'In progress', 'Done']);
    expect(placed(store, old.id)).toEqual([['Idea', 'New'], ['Next', 'Ready']]);

    const both = project('BOTH');
    importJson(store, both.id, mia.id, JSON.stringify({ ...file, statuses: [...statuses, { id: 5, name: 'Backlog', category: 'todo', position: 4 }] }));
    expect(placed(store, both.id)).toEqual([['Idea', 'New'], ['Next', 'Ready to start']]);
  });
});

describe('CSV assignee and labels', () => {
  it('imports Jira columns, including the repeated Labels column', () => {
    const { store, mia, project } = setup();
    const p = project('JIRA');
    const csv = [
      'Issue key,Summary,Issue Type,Status,Assignee,Labels,Labels',
      'J-1,Login page,Story,To Do,Mia,frontend,auth',
      'J-2,Fix crash,Bug,In Progress,Contractor,"backend; urgent",',
    ].join('\n');
    importCsv(store, p.id, mia.id, csv, true);
    const board = store.board(store.getProject(mia, p.id)!);
    const labels = (title: string) => board.items.find((i) => i.title === title)!.labelIds.map((id) => board.labels.find((l) => l.id === id)!.name);
    expect(board.items.map((i) => [i.title, i.assigneeId, i.assigneeName])).toEqual([
      ['Login page', mia.id, 'Mia'],
      ['Fix crash', null, 'Contractor'],
    ]);
    expect(labels('Login page')).toEqual(['auth', 'frontend']);
    expect(labels('Fix crash')).toEqual(['backend', 'urgent']);

    const out = exportCsv(board).split('\r\n');
    expect(out[0].endsWith('Blocked By,Assignee,Labels')).toBe(true);
    expect(out[1].endsWith(',Mia,"auth, frontend"')).toBe(true);
  });
});
