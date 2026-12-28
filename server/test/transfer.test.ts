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
      ['To do', null, ['New', 'Ready']],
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
