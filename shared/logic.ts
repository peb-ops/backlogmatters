import type { BoardColumn, BoardFilter, BoardKind, Epic, ItemEvent, ItemType, StatusCategory, Swimlanes, Dependency, Issue, Item, Moscow, Release, Status, Urgency } from './types';

export const STALE_DAYS = 30;
/** MoSCoW guideline: keep must-haves to about 60% of capacity so there is room for surprises. */
export const MUST_SHARE_LIMIT = 0.6;

export const MOSCOW: Moscow[] = ['must', 'should', 'could', 'wont'];
export const TYPE_LABEL: Record<ItemType, string> = { story: 'Story', task: 'Task', bug: 'Bug' };
export const MOSCOW_LABEL: Record<Moscow, string> = { must: 'Must', should: 'Should', could: 'Could', wont: "Won't" };
export const MOSCOW_ABOUT: Record<Moscow, string> = {
  must: 'The release fails without it',
  should: 'Important, but there is a workaround',
  could: 'Nice to have if there is room',
  wont: 'Agreed to leave out this time',
};
const MOSCOW_WEIGHT: Record<Moscow, number> = { must: 8, should: 5, could: 2, wont: 0 };

export const URGENCIES: Urgency[] = ['wait', 'soon', 'now'];
export const URGENCY_LABEL: Record<Urgency, string> = { wait: 'Can wait', soon: 'Soon', now: 'Now' };
export const URGENCY_ABOUT: Record<Urgency, string> = {
  wait: 'Nothing is lost by waiting',
  soon: 'Waiting starts to cost us',
  now: 'It is already hurting us',
};
const URGENCY_WEIGHT: Record<Urgency, number> = { wait: 0, soon: 2, now: 4 };

export interface Size {
  name: string;
  points: number;
  about: string;
}
/** T-shirt sizes and the points each one stands for. */
export const SIZES: Size[] = [
  { name: 'XS', points: 1, about: 'A few hours for one person' },
  { name: 'S', points: 2, about: 'A day or two' },
  { name: 'M', points: 3, about: 'Most of a week' },
  { name: 'L', points: 5, about: 'A couple of weeks' },
  { name: 'XL', points: 8, about: 'A month or more; consider splitting it' },
];

export type ColumnInput = Pick<BoardColumn, 'name' | 'wipLimit' | 'statusIds'>;

/** Columns for a new board. Kanban: one per status. Scrum: one per category. Columns with no statuses are left out. */
export function templateColumns(kind: BoardKind, statuses: Pick<Status, 'id' | 'name' | 'category' | 'position'>[]): ColumnInput[] {
  const ordered = [...statuses].sort((a, b) => a.position - b.position);
  if (kind === 'kanban') return ordered.map((s) => ({ name: s.name, wipLimit: null, statusIds: [s.id] }));
  return (
    [
      ['To do', 'todo'],
      ['In progress', 'in_progress'],
      ['Done', 'done'],
    ] as const
  )
    .map(([name, category]) => ({ name, wipLimit: null, statusIds: ordered.filter((s) => s.category === category).map((s) => s.id) }))
    .filter((c) => c.statusIds.length > 0);
}

/** Saved board filter: a missing or empty field matches everything; AND across fields, OR within one. `null` means "not set". */
export function matchesFilter(item: Pick<Item, 'type' | 'epicId' | 'assigneeName' | 'moscow' | 'labelIds'>, f: BoardFilter): boolean {
  const ok = <T>(allowed: T[] | undefined, value: T) => !allowed?.length || allowed.includes(value);
  return (
    ok(f.types, item.type) &&
    ok(f.epicIds, item.epicId) &&
    ok(f.assignees, item.assigneeName) &&
    ok(f.moscow, item.moscow) &&
    (!f.labelIds?.length || item.labelIds.some((id) => f.labelIds!.includes(id)))
  );
}

export type LaneFields = Pick<Item, 'id' | 'title' | 'storyId' | 'epicId' | 'type' | 'moscow' | 'assigneeId' | 'assigneeName'>;

/** A swimlane. `patch` is the item change that moves a card into it; null when cards cannot be moved in, as with stories, which have their own column. */
export interface Lane {
  key: string;
  name: string;
  patch: Partial<LaneFields> | null;
  /** The epic a story row is shown under. */
  group?: { key: string; name: string };
}

/** Which lane an item belongs to. With accounts on, assignee lanes are by user; otherwise by the typed name. */
export function laneKey(item: LaneFields, by: Swimlanes, accounts: boolean): string {
  if (by === 'story' || by === 'epic') {
    const storyId = item.type === 'story' ? item.id : item.storyId;
    if (storyId != null) return `s${storyId}`;
    return by === 'story' || item.epicId == null ? 'none' : String(item.epicId);
  }
  if (by === 'type') return item.type;
  if (by === 'moscow') return item.moscow ?? 'none';
  if (by === 'assignee') return accounts && item.assigneeId != null ? `u${item.assigneeId}` : item.assigneeName ? `n${item.assigneeName}` : 'none';
  return '';
}

/**
 * The lanes that have at least one of `items`, in display order; the "not set" lane goes last. By story or epic, every
 * story in `items` has its own lane, so `items` must include the story of each task. By story, "No story" is always
 * there, to drop tasks in that should leave their story.
 */
export function buildLanes(by: Swimlanes, items: LaneFields[], epics: Pick<Epic, 'id' | 'title'>[], accounts: boolean): Lane[] {
  if (by === 'none') return [{ key: '', name: '', patch: {} }];
  let all: Lane[];
  if (by === 'story' || by === 'epic') {
    const rows = (epicId?: number | null): Lane[] =>
      items
        .filter((i) => i.type === 'story' && (epicId === undefined || i.epicId === epicId))
        .map((i) => ({ key: `s${i.id}`, name: i.title, patch: by === 'epic' ? { storyId: i.id, epicId: i.epicId } : { storyId: i.id } }));
    if (by === 'story') return [...rows(), { key: 'none', name: 'No story', patch: { storyId: null } }];
    all = [...epics, { id: null, title: 'No epic' }].flatMap(({ id, title }) => {
      const key = id == null ? 'none' : String(id);
      return [...rows(id), { key, name: 'No story', patch: { storyId: null, epicId: id } }].map((l) => ({ ...l, group: { key, name: title } }));
    });
  }
  else if (by === 'type') all = (Object.keys(TYPE_LABEL) as ItemType[]).map((t) => ({ key: t, name: TYPE_LABEL[t], patch: t === 'story' ? null : { type: t } }));
  else if (by === 'moscow') all = [...MOSCOW.map((m) => ({ key: m, name: MOSCOW_LABEL[m], patch: { moscow: m } })), { key: 'none', name: 'Not set', patch: { moscow: null } }];
  else {
    const people = new Map<string, Lane>();
    for (const i of items) {
      const key = laneKey(i, by, accounts);
      if (key === 'none' || people.has(key)) continue;
      // A name without a user (typed while accounts were off) cannot be assigned again with accounts on.
      const patch = !accounts ? { assigneeName: i.assigneeName } : key.startsWith('u') ? { assigneeId: i.assigneeId } : null;
      people.set(key, { key, name: i.assigneeName ?? '', patch });
    }
    all = [...[...people.values()].sort((a, b) => a.name.localeCompare(b.name)), { key: 'none', name: 'Unassigned', patch: accounts ? { assigneeId: null } : { assigneeName: null } }];
  }
  const used = new Set(items.map((i) => laneKey(i, by, accounts)));
  return all.filter((l) => used.has(l.key));
}

/** Items per column id, in the given (rank) order. Items whose status is in no column are left out. */
export function groupByColumn<T extends Pick<Item, 'statusId'>>(columns: Pick<BoardColumn, 'id' | 'statusIds'>[], items: T[]): Map<number, T[]> {
  const columnOf = new Map<number, number>();
  for (const c of columns) for (const s of c.statusIds) columnOf.set(s, c.id);
  const groups = new Map(columns.map((c) => [c.id, [] as T[]]));
  for (const item of items) {
    const column = columnOf.get(item.statusId);
    if (column != null) groups.get(column)!.push(item);
  }
  return groups;
}

/** Status an item gets when dropped on a column: kept if already in it, else the column's first status by workflow position. */
export function statusOnDrop(column: Pick<BoardColumn, 'statusIds'>, statuses: Pick<Status, 'id' | 'position'>[], currentStatusId: number): number {
  if (column.statusIds.includes(currentStatusId)) return currentStatusId;
  return statuses.filter((s) => column.statusIds.includes(s.id)).sort((a, b) => a.position - b.position)[0].id;
}

/**
 * Full backlog order after moving `itemId` next to `targetId` (before it, or after it when `after`).
 * Without a target the item keeps its place.
 */
export function moveInRanking(ranking: number[], itemId: number, targetId: number | null, after: boolean): number[] {
  if (targetId == null || targetId === itemId) return ranking;
  const rest = ranking.filter((id) => id !== itemId);
  const at = rest.indexOf(targetId);
  if (at < 0) return ranking;
  rest.splice(after ? at + 1 : at, 0, itemId);
  return rest;
}

/** The size whose points are closest from above, so imported estimates such as 13 points show as XL. */
export function sizeOf(points: number | null): Size | null {
  if (points == null) return null;
  return SIZES.find((s) => points <= s.points) ?? SIZES[SIZES.length - 1];
}

/** Urgency after taking the due date into account: within a week is "now", within a month is "soon". */
export function effectiveUrgency(item: Pick<Item, 'urgency' | 'dueDate'>, now = Date.now()): Urgency | null {
  let fromDate: Urgency | null = null;
  if (item.dueDate) {
    const days = Math.ceil((Date.parse(item.dueDate) - now) / 86_400_000);
    fromDate = days <= 7 ? 'now' : days <= 30 ? 'soon' : 'wait';
  }
  if (!item.urgency || !fromDate) return item.urgency ?? fromDate;
  return URGENCY_WEIGHT[fromDate] > URGENCY_WEIGHT[item.urgency] ? fromDate : item.urgency;
}

type Scored = Pick<Item, 'moscow' | 'urgency' | 'dueDate' | 'effort'>;

/**
 * Suggested score: benefit per unit of work, (MoSCoW weight + urgency weight) / points.
 * Null until a category and a size are set, and for won't-haves.
 */
export function score(item: Scored, now = Date.now()): number | null {
  if (item.moscow == null || item.moscow === 'wont' || item.effort == null || item.effort <= 0) return null;
  const urgency = effectiveUrgency(item, now);
  return Math.round(((MOSCOW_WEIGHT[item.moscow] + (urgency ? URGENCY_WEIGHT[urgency] : 0)) / item.effort) * 100) / 100;
}

/** Suggested order: must-haves first, then should, could, uncategorised and won't; best score first within each. */
export function bySuggestion(a: Scored, b: Scored, now = Date.now()): number {
  const group = (i: Scored) => (i.moscow == null ? 3 : i.moscow === 'wont' ? 4 : MOSCOW.indexOf(i.moscow));
  return group(a) - group(b) || (score(b, now) ?? -1) - (score(a, now) ?? -1);
}

function tokens(title: string): Set<string> {
  return new Set(title.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean));
}

function similarTokens(a: Set<string>, b: Set<string>): boolean {
  if (a.size === 0 || b.size === 0) return false;
  let shared = 0;
  for (const t of a) if (b.has(t)) shared++;
  const jaccard = shared / (a.size + b.size - shared);
  return jaccard === 1 || (Math.min(a.size, b.size) >= 4 && jaccard >= 0.8);
}

export function similarTitles(a: string, b: string): boolean {
  return similarTokens(tokens(a), tokens(b));
}

/** True if making `blockerId` block `blockedId` would create a circular chain. */
export function wouldCreateCycle(deps: Dependency[], blockerId: number, blockedId: number): boolean {
  if (blockerId === blockedId) return true;
  const blocks = new Map<number, number[]>();
  for (const d of deps) blocks.set(d.blockerId, [...(blocks.get(d.blockerId) ?? []), d.blockedId]);
  const seen = new Set<number>();
  const stack = [blockedId];
  while (stack.length) {
    const id = stack.pop()!;
    if (id === blockerId) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...(blocks.get(id) ?? []));
  }
  return false;
}

/** The items whose size counts: a story with tasks is left out, because its tasks carry the work. `all` is the whole project. */
export function counted<T extends Pick<Item, 'id'>>(items: T[], all: Pick<Item, 'storyId'>[]): T[] {
  const withTasks = new Set(all.map((i) => i.storyId));
  return items.filter((i) => !withTasks.has(i.id));
}

/** Grooming and dependency problems for the open items of one project. */
export function computeIssues(
  items: Item[],
  deps: Dependency[],
  releases: Release[],
  now = Date.now(),
): Issue[] {
  const issues: Issue[] = [];
  const open = items.filter((i) => i.category !== 'done');
  const needsSize = new Set(counted(open, items));

  const today = new Date(now).toISOString().slice(0, 10);
  for (const i of open) {
    // Won't-haves are parked on purpose, so they are not expected to be groomed.
    if (i.moscow === 'wont') continue;
    if (i.moscow == null) issues.push({ itemId: i.id, kind: 'no_moscow', detail: 'No MoSCoW category' });
    if (i.effort == null && needsSize.has(i)) issues.push({ itemId: i.id, kind: 'unestimated', detail: 'No size estimate' });
    if (i.type === 'story' && !i.acceptanceCriteria.trim())
      issues.push({ itemId: i.id, kind: 'missing_ac', detail: 'Story has no acceptance criteria' });
    if (i.type === 'story' && i.epicId == null)
      issues.push({ itemId: i.id, kind: 'no_epic', detail: 'Story is not in an epic' });
    const age = Math.floor((now - Date.parse(i.updatedAt)) / 86_400_000);
    if (age >= STALE_DAYS) issues.push({ itemId: i.id, kind: 'stale', detail: `Not updated for ${age} days` });
    if (i.dueDate && i.dueDate < today) issues.push({ itemId: i.id, kind: 'overdue', detail: `Was due on ${i.dueDate}` });
    if (i.moscow === 'must' && i.releaseId == null && releases.length > 0)
      issues.push({ itemId: i.id, kind: 'must_unscheduled', detail: 'Must-have that is not in any release' });
  }

  const toks = open.map((i) => tokens(i.title));
  const flagged = new Set<number>();
  for (let a = 0; a < open.length; a++) {
    for (let b = a + 1; b < open.length; b++) {
      if (!similarTokens(toks[a], toks[b])) continue;
      for (const [x, y] of [[a, b], [b, a]]) {
        if (flagged.has(open[x].id)) continue;
        flagged.add(open[x].id);
        issues.push({ itemId: open[x].id, kind: 'duplicate', detail: `Title is similar to #${open[y].number}` });
      }
    }
  }

  const byId = new Map(items.map((i) => [i.id, i]));
  const releaseById = new Map(releases.map((r) => [r.id, r]));
  for (const d of deps) {
    const blocker = byId.get(d.blockerId);
    const blocked = byId.get(d.blockedId);
    if (!blocker || !blocked || blocker.category === 'done' || blocked.category === 'done') continue;
    if (blocked.rank < blocker.rank)
      issues.push({ itemId: blocked.id, kind: 'dep_order', detail: `Ranked above #${blocker.number}, which blocks it` });
    const blockedRelease = blocked.releaseId == null ? undefined : releaseById.get(blocked.releaseId);
    if (!blockedRelease) continue;
    const blockerRelease = blocker.releaseId == null ? undefined : releaseById.get(blocker.releaseId);
    if (!blockerRelease) {
      issues.push({
        itemId: blocked.id,
        kind: 'dep_release',
        detail: `Scheduled in ${blockedRelease.name}, but blocker #${blocker.number} is not scheduled`,
      });
    } else if (
      blockerRelease.id !== blockedRelease.id &&
      blockerRelease.startDate &&
      blockedRelease.startDate &&
      blockerRelease.startDate > blockedRelease.startDate
    ) {
      issues.push({
        itemId: blocked.id,
        kind: 'dep_release',
        detail: `Scheduled in ${blockedRelease.name}, before blocker #${blocker.number} (${blockerRelease.name})`,
      });
    }
  }
  return issues;
}

export interface BurndownPoint {
  /** The point is the end of this day; the first point (the day before the start date) is the sprint's starting total. */
  date: string;
  /** Null for days after today. */
  remaining: number | null;
  ideal: number;
}

/** A date as YYYY-MM-DD in the browser's (or server's) time zone. */
export const localDay = (iso: string | number | Date) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const addDays = (day: string, n: number) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

type ItemState = { exists: boolean; releaseId: number | null; storyId: number | null; category: StatusCategory | undefined; effort: number | null };

/**
 * Remaining points at the end of each sprint day, rebuilt by undoing history newer than that day from each item's current
 * state. Items with no history keep their current state. A story counts until the day it gets tasks. Returns null when the release has no dates.
 */
export function burndown(
  release: Pick<Release, 'id' | 'startDate' | 'endDate'>,
  items: Pick<Item, 'id' | 'releaseId' | 'storyId' | 'category' | 'effort'>[],
  events: Pick<ItemEvent, 'itemId' | 'at' | 'field' | 'oldValue' | 'newValue'>[],
  today: string,
  dayOf: (iso: string) => string = localDay,
): BurndownPoint[] | null {
  const { startDate, endDate } = release;
  if (!startDate || !endDate || endDate < startDate) return null;
  const byItem = new Map<number, { day: string; e: (typeof events)[number] }[]>();
  for (const e of events) byItem.set(e.itemId, [...(byItem.get(e.itemId) ?? []), { day: dayOf(e.at), e }]);
  for (const list of byItem.values()) list.sort((a, b) => b.e.at.localeCompare(a.e.at));

  const state = (item: (typeof items)[number], day: string): ItemState => {
    const s: ItemState = { exists: true, releaseId: item.releaseId, storyId: item.storyId, category: item.category, effort: item.effort };
    for (const { day: d, e } of byItem.get(item.id) ?? []) {
      if (d <= day) break;
      if (e.field === 'created') s.exists = false;
      else if (e.field === 'status') s.category = e.oldValue?.category;
      else if (e.field === 'release') s.releaseId = e.oldValue?.id ?? null;
      else if (e.field === 'size') s.effort = e.oldValue?.points ?? null;
      else if (e.field === 'story') s.storyId = e.oldValue?.id ?? null;
    }
    return s;
  };
  const open = (s: ItemState) => s.exists && s.releaseId === release.id && s.category !== 'done';
  const countedOn = (day: string) => counted(items, items.map((i) => state(i, day)).filter((s) => s.exists));
  const remainingAt = (day: string) => countedOn(day).reduce((n, i) => (open(state(i, day)) ? n + (state(i, day).effort ?? 0) : n), 0);

  // Starting total: anything in the sprint at some point on the start day (planning often happens that day), unless it was
  // already done before the day began. A removal that day then shows as a drop on day 1.
  const before = addDays(startDate, -1);
  const start = countedOn(startDate).reduce((n, i) => {
    const [earlier, planned] = [state(i, before), state(i, startDate)];
    const joined = (byItem.get(i.id) ?? []).some(({ day, e }) => day === startDate && e.field === 'release' && e.newValue?.id === release.id);
    const inSprint = (earlier.exists && earlier.releaseId === release.id) || (planned.exists && planned.releaseId === release.id) || joined;
    if (!inSprint || (earlier.exists ? earlier.category : planned.category) === 'done') return n;
    return n + (planned.effort ?? earlier.effort ?? 0);
  }, 0);

  const days = [before];
  while (days[days.length - 1] < endDate) days.push(addDays(days[days.length - 1], 1));
  const steps = days.length - 1;
  return days.map((date, i) => ({
    date,
    remaining: date > today ? null : i === 0 ? start : remainingAt(date),
    ideal: Math.round((start * (steps - i) * 100) / steps) / 100,
  }));
}
