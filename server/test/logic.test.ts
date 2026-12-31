import { describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { burndown, bySuggestion, computeIssues, counted, buildLanes,
  columnKind, effectiveUrgency, groupByColumn, groupUnderStories, laneKey, matchesFilter, moveInRanking, score, similarTitles, sizeOf, statusOnDrop, templateColumns, wouldCreateCycle } from '../../shared/logic';
import type { Item, Release } from '../../shared/types';
import { migrate } from '../src/db';
import { Store } from '../src/store';
import { parseCsv, toCsv, toMoscow, toUrgency } from '../src/transfer';

const NOW = Date.parse('2026-10-05T00:00:00Z');

function item(over: Partial<Item>): Item {
  return {
    id: 1, projectId: 1, number: 1, epicId: 1, releaseId: null, type: 'story', title: 'Item', description: '',
    acceptanceCriteria: 'Given, when, then', statusId: 1, category: 'todo', moscow: 'should', urgency: 'wait', dueDate: null, effort: 2, rank: 0, storyId: null, assigneeId: null, assigneeName: null, labelIds: [], doneAt: null, commentCount: 0,
    createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z', ...over,
  };
}

const kinds = (items: Item[], deps = [] as { blockerId: number; blockedId: number }[], releases: Release[] = []) =>
  computeIssues(items, deps, releases, NOW).map((i) => `${i.itemId}:${i.kind}`);

describe('score', () => {
  const of = (moscow: Item['moscow'], urgency: Item['urgency'], effort: number | null, dueDate: string | null = null) =>
    score({ moscow, urgency, effort, dueDate }, NOW);

  it('divides the MoSCoW and urgency weights by the points', () => {
    expect(of('must', 'now', 3)).toBe(4);
    expect(of('should', null, 2)).toBe(2.5);
    expect(of('could', 'soon', 8)).toBe(0.5);
  });
  it('is null without a category or a size, and for won’t-haves', () => {
    expect(of(null, 'now', 3)).toBeNull();
    expect(of('must', 'now', null)).toBeNull();
    expect(of('wont', 'now', 1)).toBeNull();
  });
  it('lets a close due date raise urgency but never lower it', () => {
    expect(effectiveUrgency({ urgency: 'wait', dueDate: '2026-10-09' }, NOW)).toBe('now');
    expect(effectiveUrgency({ urgency: null, dueDate: '2026-10-25' }, NOW)).toBe('soon');
    expect(effectiveUrgency({ urgency: 'now', dueDate: '2027-06-01' }, NOW)).toBe('now');
    expect(effectiveUrgency({ urgency: null, dueDate: null }, NOW)).toBeNull();
    expect(of('must', 'wait', 4, '2026-10-01')).toBe(3);
  });
});

describe('suggested order', () => {
  it('puts must-haves first, then the best score, with uncategorised and won’t-haves last', () => {
    const items = [
      { id: 'wont', moscow: 'wont', urgency: 'now', effort: 1, dueDate: null },
      { id: 'none', moscow: null, urgency: 'now', effort: 1, dueDate: null },
      { id: 'could-quick', moscow: 'could', urgency: 'now', effort: 1, dueDate: null },
      { id: 'must-big', moscow: 'must', urgency: null, effort: 8, dueDate: null },
      { id: 'must-quick', moscow: 'must', urgency: null, effort: 1, dueDate: null },
    ] as const;
    expect([...items].sort((a, b) => bySuggestion(a, b, NOW)).map((i) => i.id)).toEqual(['must-quick', 'must-big', 'could-quick', 'none', 'wont']);
  });
});

describe('sizes', () => {
  it('shows points as the nearest size at or above them', () => {
    expect([1, 2, 3, 4, 5, 8, 13].map((p) => sizeOf(p)!.name)).toEqual(['XS', 'S', 'M', 'L', 'L', 'XL', 'XL']);
    expect(sizeOf(null)).toBeNull();
  });
});

describe('import conversions', () => {
  it('reads MoSCoW words, Jira priorities and old 1-10 values', () => {
    expect(['Must have', "Won't", 'Could', 'Highest', 'High', 'Low', 'Lowest', '9', '5', '1', 'banana', ''].map(toMoscow)).toEqual([
      'must', 'wont', 'could', 'must', 'should', 'could', 'wont', 'must', 'should', 'wont', null, null,
    ]);
  });
  it('reads urgency words and old 1-10 values', () => {
    expect(['Now', 'Soon', 'Can wait', '9', '5', '2', ''].map(toUrgency)).toEqual(['now', 'soon', 'wait', 'now', 'soon', 'wait', null]);
  });
});

describe('similarTitles', () => {
  it('ignores case, punctuation and word order', () => {
    expect(similarTitles('Reset password', 'password: RESET!')).toBe(true);
  });
  it('allows one differing word only in longer titles', () => {
    expect(similarTitles('Export the backlog to a CSV file', 'Export the backlog to CSV file')).toBe(true);
    expect(similarTitles('Export backlog', 'Import backlog')).toBe(false);
  });
});

describe('wouldCreateCycle', () => {
  const deps = [{ blockerId: 1, blockedId: 2 }, { blockerId: 2, blockedId: 3 }];
  it('rejects self, direct and indirect loops', () => {
    expect(wouldCreateCycle(deps, 1, 1)).toBe(true);
    expect(wouldCreateCycle(deps, 2, 1)).toBe(true);
    expect(wouldCreateCycle(deps, 3, 1)).toBe(true);
  });
  it('accepts a new forward link', () => {
    expect(wouldCreateCycle(deps, 1, 3)).toBe(false);
    expect(wouldCreateCycle(deps, 3, 4)).toBe(false);
  });
});

describe('computeIssues', () => {
  it('reports nothing for a well-groomed item', () => {
    expect(kinds([item({})])).toEqual([]);
  });
  it('flags missing estimate, acceptance criteria and epic', () => {
    expect(kinds([item({ effort: null, acceptanceCriteria: ' ', epicId: null })])).toEqual(['1:unestimated', '1:missing_ac', '1:no_epic']);
  });
  it('only expects acceptance criteria and an epic on stories', () => {
    expect(kinds([item({ type: 'bug', acceptanceCriteria: '', epicId: null })])).toEqual([]);
  });
  it('flags stale items but ignores done ones', () => {
    expect(kinds([item({ updatedAt: '2026-08-01T00:00:00Z' })])).toEqual(['1:stale']);
    expect(kinds([item({ updatedAt: '2026-08-01T00:00:00Z', category: 'done', effort: null })])).toEqual([]);
  });
  it('flags a missing category, a passed due date and an unscheduled must-have', () => {
    const release: Release = { id: 1, projectId: 1, name: 'R1', startDate: null, endDate: null, capacity: null, status: 'planned' };
    expect(kinds([item({ moscow: null })])).toEqual(['1:no_moscow']);
    expect(kinds([item({ dueDate: '2026-10-04' })])).toEqual(['1:overdue']);
    expect(kinds([item({ dueDate: '2026-10-05' })])).toEqual([]);
    expect(kinds([item({ moscow: 'must' })], [], [release])).toEqual(['1:must_unscheduled']);
    expect(kinds([item({ moscow: 'must' })])).toEqual([]);
    expect(kinds([item({ moscow: 'must', releaseId: 1 })], [], [release])).toEqual([]);
  });
  it('does not expect won’t-haves to be groomed', () => {
    expect(kinds([item({ moscow: 'wont', effort: null, acceptanceCriteria: '', epicId: null, updatedAt: '2026-01-01T00:00:00Z' })])).toEqual([]);
  });
  it('flags both items of a duplicate pair', () => {
    expect(kinds([item({ title: 'Reset password' }), item({ id: 2, number: 2, title: 'reset  Password' })])).toEqual(['1:duplicate', '2:duplicate']);
  });
  it('finds the same similar titles as comparing every pair', () => {
    // Pseudo-random, so a failure can be repeated. Few different words, so many titles are similar.
    let seed = 7;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    let total = 0;
    for (let round = 0; round < 40; round++) {
      const items: Item[] = [];
      for (let i = 0; i < 80; i++) {
        const words = i && random(3) === 0 ? items[random(i)].title.split(' ') : Array.from({ length: random(16) }, () => `w${random(30)}`);
        if (random(2)) words.splice(random(words.length + 1), random(2), `w${random(30)}`);
        items.push(item({ id: i + 1, number: i + 1, title: words.join(' ') }));
      }
      const expected: string[] = [];
      const flagged = new Set<number>();
      for (const a of items)
        for (const b of items.slice(a.id))
          if (similarTitles(a.title, b.title))
            for (const [x, y] of [[a, b], [b, a]])
              if (!flagged.has(x.id) && flagged.add(x.id)) expected.push(`${x.id}: Title is similar to #${y.number}`);
      const found = computeIssues(items, [], [], NOW).filter((i) => i.kind === 'duplicate');
      expect(found.map((i) => `${i.itemId}: ${i.detail}`)).toEqual(expected);
      total += expected.length;
    }
    expect(total).toBeGreaterThan(500);
  });
  it('flags an item ranked above its open blocker', () => {
    const items = [item({ id: 1, number: 1, title: 'A', rank: 0 }), item({ id: 2, number: 2, title: 'B', rank: 1 })];
    expect(kinds(items, [{ blockerId: 2, blockedId: 1 }])).toEqual(['1:dep_order']);
    expect(kinds(items, [{ blockerId: 1, blockedId: 2 }])).toEqual([]);
    items[1].category = 'done';
    expect(kinds(items, [{ blockerId: 2, blockedId: 1 }])).toEqual([]);
  });
  it('flags an item scheduled before its blocker', () => {
    const releases: Release[] = [
      { id: 1, projectId: 1, name: 'R1', startDate: '2026-10-01', endDate: null, capacity: null, status: 'planned' },
      { id: 2, projectId: 1, name: 'R2', startDate: '2026-11-01', endDate: null, capacity: null, status: 'planned' },
    ];
    const blocker = item({ id: 1, number: 1, title: 'A', rank: 0 });
    const blocked = item({ id: 2, number: 2, title: 'B', rank: 1, releaseId: 1 });
    const dep = [{ blockerId: 1, blockedId: 2 }];
    expect(kinds([blocker, blocked], dep, releases)).toEqual(['2:dep_release']);
    blocker.releaseId = 2;
    expect(kinds([blocker, blocked], dep, releases)).toEqual(['2:dep_release']);
    blocker.releaseId = 1;
    expect(kinds([blocker, blocked], dep, releases)).toEqual([]);
  });
});

describe('database migration to MoSCoW', () => {
  it('converts numeric value and urgency and keeps everything else', () => {
    const db = new Database(':memory:');
    migrate(db, 1);
    db.exec(`
      INSERT INTO users (id, username, display_name, password_hash, role, created_at) VALUES (1, 'a', 'A', 'x', 'admin', 't');
      INSERT INTO projects (id, key, name, owner_id, created_at) VALUES (1, 'P', 'P', 1, 't');
      INSERT INTO items (project_id, number, title, value, urgency, effort, rank, created_at, updated_at) VALUES
        (1, 1, 'High', 9, 9, 3, 0, 't', 't'), (1, 2, 'Mid', 6, 5, 2, 1, 't', 't'),
        (1, 3, 'Low', 2, 1, 1, 2, 't', 't'), (1, 4, 'Blank', NULL, NULL, NULL, 3, 't', 't');
    `);
    migrate(db);
    const rows = db.prepare('SELECT title, moscow, urgency, due_date, effort FROM items ORDER BY number').all();
    expect(rows).toEqual([
      { title: 'High', moscow: 'must', urgency: 'now', due_date: null, effort: 3 },
      { title: 'Mid', moscow: 'should', urgency: 'soon', due_date: null, effort: 2 },
      { title: 'Low', moscow: 'could', urgency: 'wait', due_date: null, effort: 1 },
      { title: 'Blank', moscow: null, urgency: null, due_date: null, effort: null },
    ]);
  });
});

describe('database migration to per-project statuses', () => {
  it('seeds four statuses per project, maps items and keeps dependencies', () => {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    migrate(db, 2);
    db.exec(`
      INSERT INTO users (id, username, display_name, password_hash, role, created_at) VALUES (1, 'a', 'A', 'x', 'admin', 't');
      INSERT INTO projects (id, key, name, owner_id, created_at) VALUES (1, 'P', 'P', 1, 't'), (2, 'Q', 'Q', 1, 't');
      INSERT INTO items (id, project_id, number, title, status, rank, created_at, updated_at) VALUES
        (1, 1, 1, 'A', 'new', 0, 't', 't'), (2, 1, 2, 'B', 'ready', 1, 't', 't'),
        (3, 1, 3, 'C', 'in_progress', 2, 't', 't'), (4, 2, 1, 'D', 'done', 0, 't', 't');
      INSERT INTO dependencies (blocker_id, blocked_id) VALUES (1, 2);
    `);
    migrate(db);
    const statuses = db.prepare('SELECT project_id, name, category, position FROM statuses ORDER BY project_id, position').all();
    expect(statuses).toHaveLength(8);
    expect(statuses.slice(0, 4)).toEqual([
      { project_id: 1, name: 'New', category: 'todo', position: 0 },
      { project_id: 1, name: 'Ready', category: 'todo', position: 1 },
      { project_id: 1, name: 'In progress', category: 'in_progress', position: 2 },
      { project_id: 1, name: 'Done', category: 'done', position: 3 },
    ]);
    const rows = db
      .prepare('SELECT i.title, s.project_id AS p, s.name FROM items i JOIN statuses s ON s.id = i.status_id ORDER BY i.id')
      .all();
    expect(rows).toEqual([
      { title: 'A', p: 1, name: 'New' },
      { title: 'B', p: 1, name: 'Ready' },
      { title: 'C', p: 1, name: 'In progress' },
      { title: 'D', p: 2, name: 'Done' },
    ]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM dependencies').get()).toEqual({ n: 1 });
    expect((db.prepare('PRAGMA table_info(items)').all() as { name: string }[]).map((c) => c.name)).not.toContain('status');
    db.prepare('DELETE FROM projects WHERE id = 1').run();
    expect(db.prepare('SELECT COUNT(*) AS n FROM statuses').get()).toEqual({ n: 4 });
  });
});

describe('database migration to one active release', () => {
  it('keeps the active release that started last and makes the others planned', () => {
    const db = new Database(':memory:');
    migrate(db, 6);
    db.exec(`
      INSERT INTO users (id, username, display_name, password_hash, role, created_at) VALUES (1, 'a', 'A', 'x', 'admin', 't');
      INSERT INTO projects (id, key, name, owner_id, created_at) VALUES (1, 'P', 'P', 1, 't'), (2, 'Q', 'Q', 1, 't');
      INSERT INTO releases (id, project_id, name, start_date, status) VALUES
        (1, 1, 'Old', '2026-01-01', 'active'), (2, 1, 'New', '2026-02-01', 'active'), (3, 1, 'Undated', NULL, 'active'),
        (4, 2, 'Only', NULL, 'active'), (5, 2, 'Done', NULL, 'done');
    `);
    migrate(db);
    expect(db.prepare('SELECT id, status FROM releases ORDER BY id').all()).toEqual([
      { id: 1, status: 'planned' },
      { id: 2, status: 'active' },
      { id: 3, status: 'planned' },
      { id: 4, status: 'active' },
      { id: 5, status: 'done' },
    ]);
    expect(() => db.prepare(`UPDATE releases SET status = 'active' WHERE id = 1`).run()).toThrow(/UNIQUE/);
  });
});

describe('database migration to activity history', () => {
  it('gives items already done a fixed done time that later edits do not move', () => {
    const db = new Database(':memory:');
    migrate(db, 7);
    db.exec(`
      INSERT INTO users (id, username, display_name, password_hash, role, created_at) VALUES (1, 'a', 'A', 'x', 'admin', 't');
      INSERT INTO projects (id, key, name, owner_id, created_at) VALUES (1, 'P', 'P', 1, 't');
      INSERT INTO statuses (id, project_id, name, category, position) VALUES (1, 1, 'New', 'todo', 0), (2, 1, 'Done', 'done', 1);
      INSERT INTO items (id, project_id, number, title, status_id, rank, created_at, updated_at) VALUES
        (1, 1, 1, 'Old done', 2, 0, 't0', '2026-01-02T00:00:00Z'),
        (2, 1, 2, 'Open', 1, 1, 't0', '2026-01-03T00:00:00Z');
    `);
    migrate(db);
    const store = new Store(db);
    expect(store.getItem(1)!.doneAt).toBe('2026-01-02T00:00:00Z');
    expect(store.getItem(2)!.doneAt).toBeNull();
    store.updateItem(1, { title: 'Renamed', description: 'More' }, 1);
    expect(store.getItem(1)!.doneAt).toBe('2026-01-02T00:00:00Z');
    expect(store.listEvents(1).map((e) => [e.field, e.oldValue?.text ?? null, e.newValue?.text])).toEqual([
      ['title', 'Old done', 'Renamed'],
      ['status', null, 'Done'],
    ]);
  });
});

describe('database migration to boards', () => {
  it('gives every existing project a Kanban board with one column per status', () => {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    migrate(db, 2);
    db.exec(`
      INSERT INTO users (id, username, display_name, password_hash, role, created_at) VALUES (1, 'a', 'A', 'x', 'admin', 't');
      INSERT INTO projects (id, key, name, owner_id, created_at) VALUES (1, 'P', 'P', 1, 't'), (2, 'Q', 'Q', 1, 't');
    `);
    migrate(db, 4);
    db.exec(`
      INSERT INTO statuses (project_id, name, category, position) VALUES (1, 'Review', 'in_progress', 7);
      UPDATE statuses SET position = 9 WHERE project_id = 1 AND name = 'New';
    `);
    migrate(db);
    const rows = db
      .prepare(
        `SELECT b.project_id AS p, b.name AS board, b.kind, c.name AS col, s.name AS status
         FROM boards b JOIN board_columns c ON c.board_id = b.id
         JOIN board_column_statuses m ON m.column_id = c.id JOIN statuses s ON s.id = m.status_id
         ORDER BY b.project_id, c.position`,
      )
      .all();
    expect(rows.map((r: any) => `${r.p}:${r.board}:${r.kind}:${r.col}=${r.status}`)).toEqual([
      '1:Kanban:kanban:Ready=Ready',
      '1:Kanban:kanban:In progress=In progress',
      '1:Kanban:kanban:Done=Done',
      '1:Kanban:kanban:Review=Review',
      '1:Kanban:kanban:New=New',
      '2:Kanban:kanban:New=New',
      '2:Kanban:kanban:Ready=Ready',
      '2:Kanban:kanban:In progress=In progress',
      '2:Kanban:kanban:Done=Done',
    ]);
  });
});

describe('board templates', () => {
  const statuses = [
    { id: 11, name: 'Done', category: 'done', position: 3 },
    { id: 12, name: 'New', category: 'todo', position: 0 },
    { id: 13, name: 'Doing', category: 'in_progress', position: 2 },
    { id: 14, name: 'Ready', category: 'todo', position: 1 },
  ] as const;

  it('makes one Kanban column per status in status order', () => {
    expect(templateColumns('kanban', [...statuses]).map((c) => [c.name, c.statusIds])).toEqual([
      ['New', [12]],
      ['Ready', [14]],
      ['Doing', [13]],
      ['Done', [11]],
    ]);
  });

  it('groups Scrum columns by category and skips empty ones', () => {
    expect(templateColumns('scrum', [...statuses]).map((c) => [c.name, c.statusIds])).toEqual([
      ['To do', [12, 14]],
      ['In progress', [13]],
      ['Done', [11]],
    ]);
    expect(templateColumns('scrum', [statuses[0]]).map((c) => c.name)).toEqual(['Done']);
  });
});

describe('board filter', () => {
  const bug = item({ id: 1, type: 'bug', epicId: 1, assigneeName: 'Sam', moscow: 'must', labelIds: [7] });
  const story = item({ id: 2, type: 'story', epicId: null, assigneeName: null, moscow: null, labelIds: [] });
  const shown = (f: Parameters<typeof matchesFilter>[1]) => [bug, story].filter((i) => matchesFilter(i, f)).map((i) => i.id);

  it('matches everything when empty', () => {
    expect(shown({})).toEqual([1, 2]);
    expect(shown({ types: [], epicIds: [], assignees: [], labelIds: [], moscow: [] })).toEqual([1, 2]);
  });

  it('checks each field, with null meaning not set', () => {
    expect(shown({ types: ['bug'] })).toEqual([1]);
    expect(shown({ epicIds: [null] })).toEqual([2]);
    expect(shown({ assignees: ['Sam'] })).toEqual([1]);
    expect(shown({ assignees: [null] })).toEqual([2]);
    expect(shown({ moscow: [null] })).toEqual([2]);
    expect(shown({ labelIds: [7] })).toEqual([1]);
    expect(shown({ labelIds: [8] })).toEqual([]);
  });

  it('ORs within a field and ANDs across fields', () => {
    expect(shown({ epicIds: [1, null] })).toEqual([1, 2]);
    expect(shown({ types: ['story', 'bug'], moscow: ['must'] })).toEqual([1]);
    expect(shown({ types: ['story'], labelIds: [7] })).toEqual([]);
  });
});

describe('board rows', () => {
  const epics = [{ id: 2, title: 'Beta' }, { id: 1, title: 'Alpha' }];
  const story = item({ id: 1, title: 'Trip', epicId: 1 });
  const task = item({ id: 2, type: 'task', storyId: 1, epicId: 2 });
  const loner = item({ id: 9, title: 'Loner', epicId: null });

  it('puts a task with its story, and one without a story under its own epic', () => {
    const loose = item({ id: 3, type: 'bug', epicId: 1 });
    expect([story, task, loose, item({ id: 4, type: 'task', epicId: null })].map(laneKey)).toEqual(['s1', 's1', 'e1', 'none']);
  });

  it('groups rows by the epic of the story, "No epic" last, and hides empty ones', () => {
    const rows = buildLanes([loner, story, task, item({ id: 3, type: 'bug', epicId: 1 })], epics);
    expect(rows.map((l) => [l.group?.name, l.key, l.name, l.patch])).toEqual([
      ['Alpha', 's1', 'Trip', { storyId: 1, epicId: 1 }],
      ['Alpha', 'e1', 'Tasks without a story', { storyId: null, epicId: 1 }],
      ['No epic', 's9', 'Loner', { storyId: 9, epicId: null }],
    ]);
  });

  it('has only story rows in a project without epics, and always a row for tasks without a story', () => {
    const rows = buildLanes([loner], []);
    expect(rows.map((l) => [l.group, l.key])).toEqual([[undefined, 's9'], [undefined, 'none']]);
    expect(buildLanes([], []).map((l) => l.key)).toEqual(['none']);
  });
});

describe('groupUnderStories', () => {
  const story = item({ id: 1 });
  const [first, second] = [2, 3].map((id) => item({ id, type: 'task', storyId: 1 }));
  const bug = item({ id: 4, type: 'bug' });
  const ids = (shown: Item[], all = [story, first, second, bug]) => groupUnderStories(shown, all).map((g) => [g.item.id, ...g.tasks.map((t) => t.id)]);

  it('puts tasks under their story, in their own order', () => {
    expect(ids([bug, story, second, first])).toEqual([[4], [1, 3, 2]]);
  });

  it('places a group at its first item, also when a task is ranked above its story', () => {
    expect(ids([first, bug, story])).toEqual([[1, 2], [4]]);
  });

  it('adds the story of a shown task, and never drops an item', () => {
    expect(ids([second])).toEqual([[1, 3]]);
    expect(ids([second], [second])).toEqual([[3]]);
    expect(ids([])).toEqual([]);
  });
});

it('colours a column by its last status, and one with only the first status as new', () => {
  const statuses = (['done', 'todo', 'todo', 'in_progress'] as const).map((category, i) => ({ id: i, position: (i + 3) % 4, category }));
  const kinds = [[1], [2], [1, 2], [3, 1], [0], []].map((statusIds) => columnKind({ statusIds }, statuses));
  expect(kinds).toEqual(['new', 'todo', 'todo', 'in_progress', 'done', 'new']);
});

describe('board drag and drop', () => {
  const columns = [
    { id: 1, statusIds: [10, 11] },
    { id: 2, statusIds: [12] },
  ];
  const statuses = [
    { id: 10, position: 1 },
    { id: 11, position: 0 },
    { id: 12, position: 2 },
    { id: 13, position: 3 },
  ];

  it('groups items into columns in rank order and leaves out unmapped statuses', () => {
    const groups = groupByColumn(columns, [
      { id: 'a', statusId: 12 },
      { id: 'b', statusId: 10 },
      { id: 'c', statusId: 13 },
      { id: 'd', statusId: 11 },
    ]);
    expect([...groups].map(([col, items]) => [col, items.map((i) => i.id)])).toEqual([
      [1, ['b', 'd']],
      [2, ['a']],
    ]);
  });

  it('keeps the status when it is already in the column, else takes the first by position', () => {
    expect(statusOnDrop(columns[0], statuses, 10)).toBe(10);
    expect(statusOnDrop(columns[0], statuses, 12)).toBe(11);
    expect(statusOnDrop(columns[1], statuses, 10)).toBe(12);
  });

  it('moves an item before or after its new neighbour in the full ranking', () => {
    expect(moveInRanking([1, 2, 3, 4], 4, 2, false)).toEqual([1, 4, 2, 3]);
    expect(moveInRanking([1, 2, 3, 4], 1, 3, true)).toEqual([2, 3, 1, 4]);
    expect(moveInRanking([1, 2, 3], 2, null, false)).toEqual([1, 2, 3]);
  });
});

describe('csv', () => {
  it('round-trips quotes, commas and line breaks', () => {
    const rows = [['Title', 'Notes'], ['Say "hi", twice', 'line one\nline two']];
    expect(parseCsv(toCsv(rows))).toEqual(rows);
  });
  it('handles a byte order mark, CRLF and blank lines', () => {
    expect(parseCsv('﻿a,b\r\n\r\n1,2\r\n')).toEqual([['a', 'b'], ['1', '2']]);
  });
  it('neutralises spreadsheet formulas on export', () => {
    expect(toCsv([['=SUM(A1)', 5]])).toBe("'=SUM(A1),5\r\n");
  });
});

describe('counted', () => {
  it('leaves out a story with tasks, wherever its tasks are, and keeps one without', () => {
    const all = [item({ id: 1 }), item({ id: 2, type: 'task', storyId: 1, releaseId: 9 }), item({ id: 3 })];
    expect(counted(all, all).map((i) => i.id)).toEqual([2, 3]);
    expect(counted([all[0]], all)).toEqual([]);
  });

  it('does not ask for the size of a story with tasks', () => {
    const story = item({ id: 1, effort: null });
    expect(kinds([story])).toContain('1:unestimated');
    expect(kinds([story, item({ id: 2, type: 'task', storyId: 1, title: 'Other' })])).not.toContain('1:unestimated');
  });
});

describe('burndown', () => {
  const sprint = { id: 7, startDate: '2026-03-01', endDate: '2026-03-10' };
  const utc = (iso: string) => iso.slice(0, 10);
  const at = (day: number) => `2026-03-${String(day).padStart(2, '0')}T12:00:00Z`;
  type Ev = Parameters<typeof burndown>[2][number];
  const done = (itemId: number, day: number): Ev => ({ itemId, at: at(day), field: 'status', oldValue: { text: 'Doing', category: 'in_progress' }, newValue: { text: 'Done', category: 'done' } });
  const tenItems = Array.from({ length: 10 }, (_, k) => ({ id: k + 1, releaseId: 7, storyId: null, category: 'done' as const, effort: 3 }));
  const tenDone = tenItems.map((i) => done(i.id, i.id));
  const remaining = (points: ReturnType<typeof burndown>) => points!.map((p) => p.remaining);

  it('matches the ideal line when 3 of 30 points finish each day', () => {
    const points = burndown(sprint, tenItems, tenDone, '2026-03-20', utc)!;
    expect(points.map((p) => p.date)).toEqual(['2026-02-28', ...Array.from({ length: 10 }, (_, k) => `2026-03-${String(k + 1).padStart(2, '0')}`)]);
    expect(remaining(points)).toEqual([30, 27, 24, 21, 18, 15, 12, 9, 6, 3, 0]);
    expect(points.map((p) => p.ideal)).toEqual(remaining(points));
  });

  it('rises on the day an item is added, and falls when one is removed', () => {
    const added = { id: 20, releaseId: 7, storyId: null, category: 'todo' as const, effort: 5 };
    const removed = { id: 21, releaseId: null, storyId: null, category: 'todo' as const, effort: 2 };
    const events: Ev[] = [
      ...tenDone,
      { itemId: 20, at: at(3), field: 'release', oldValue: null, newValue: { id: 7, text: 'S' } },
      { itemId: 21, at: at(5), field: 'release', oldValue: { id: 7, text: 'S' }, newValue: null },
    ];
    const base = remaining(burndown(sprint, tenItems, tenDone, '2026-03-20', utc));
    const points = remaining(burndown(sprint, [...tenItems, added, removed], events, '2026-03-20', utc));
    expect(points.map((p, k) => p! - base[k]!)).toEqual([2, 2, 2, 7, 7, 5, 5, 5, 5, 5, 5]);
  });

  it('follows reopening, resizing and creation, and stops at today', () => {
    const items = [
      { id: 1, releaseId: 7, storyId: null, category: 'in_progress' as const, effort: 3 },
      { id: 2, releaseId: 7, storyId: null, category: 'todo' as const, effort: 5 },
      { id: 3, releaseId: 7, storyId: null, category: 'todo' as const, effort: 1 },
    ];
    const events: Ev[] = [
      done(1, 2),
      { itemId: 1, at: at(4), field: 'status', oldValue: { text: 'Done', category: 'done' }, newValue: { text: 'Doing', category: 'in_progress' } },
      { itemId: 2, at: at(3), field: 'size', oldValue: { text: 'S', points: 2 }, newValue: { text: 'M', points: 5 } },
      { itemId: 3, at: at(5), field: 'created', oldValue: null, newValue: { text: 'New', category: 'todo' } },
    ];
    expect(remaining(burndown(sprint, items, events, '2026-03-06', utc))).toEqual([5, 5, 2, 5, 8, 9, 9, null, null, null, null]);
  });

  it('counts what was planned on the start day, but not what was already done', () => {
    const items = [
      { id: 1, releaseId: 7, storyId: null, category: 'todo' as const, effort: 5 },
      { id: 2, releaseId: 7, storyId: null, category: 'done' as const, effort: 8 },
    ];
    const events: Ev[] = [{ itemId: 1, at: '2026-03-01T09:00:00Z', field: 'release', oldValue: null, newValue: { id: 7, text: 'S' } }];
    expect(remaining(burndown(sprint, items, events, '2026-03-02', utc))!.slice(0, 3)).toEqual([5, 5, 5]);
  });

  it('counts an item taken out on the start day in the starting total, then drops it', () => {
    const items = [
      { id: 1, releaseId: 7, storyId: null, category: 'todo' as const, effort: 5 },
      { id: 2, releaseId: null, storyId: null, category: 'todo' as const, effort: 3 },
    ];
    const events: Ev[] = [
      { itemId: 2, at: '2026-03-01T09:00:00Z', field: 'release', oldValue: null, newValue: { id: 7, text: 'S' } },
      { itemId: 2, at: '2026-03-01T15:00:00Z', field: 'release', oldValue: { id: 7, text: 'S' }, newValue: null },
    ];
    expect(remaining(burndown(sprint, items, events, '2026-03-02', utc))!.slice(0, 3)).toEqual([8, 5, 5]);
  });

  it('counts a story until it is split into tasks, then the tasks', () => {
    const items = [
      { id: 1, releaseId: 7, storyId: null, category: 'in_progress' as const, effort: 8 },
      { id: 2, releaseId: 7, storyId: 1, category: 'done' as const, effort: 2 },
      { id: 3, releaseId: 7, storyId: 1, category: 'todo' as const, effort: 3 },
    ];
    const events: Ev[] = [
      { itemId: 2, at: at(3), field: 'created', oldValue: null, newValue: { text: 'New', category: 'todo' } },
      { itemId: 3, at: at(3), field: 'story', oldValue: null, newValue: { id: 1, text: 'Big' } },
      { itemId: 3, at: at(3), field: 'release', oldValue: null, newValue: { id: 7, text: 'S' } },
      done(2, 4),
    ];
    expect(remaining(burndown(sprint, items, events, '2026-03-05', utc))!.slice(0, 6)).toEqual([8, 8, 8, 5, 3, 3]);
  });

  it('needs both dates', () => {
    expect(burndown({ id: 7, startDate: '2026-03-01', endDate: null }, tenItems, [], '2026-03-02')).toBeNull();
  });
});
