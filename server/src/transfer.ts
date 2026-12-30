import { z } from 'zod';
import { MOSCOW_LABEL, SIZES, URGENCY_LABEL, sizeOf, wouldCreateCycle } from '../../shared/logic';
import type { Board, BoardFilter, Dependency, EventField, EventValue, ImportResult, ItemType, Moscow, Status, StatusCategory, Urgency } from '../../shared/types';
import { HttpError } from './auth';
import type { Store } from './store';

// ---- CSV ----

export function parseCsv(text: string): string[][] {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

// A leading apostrophe stops spreadsheet apps from running a cell as a formula.
const FORMULA_START = /^[=+\-@\t\r]/;

export function toCsv(rows: (string | number | null)[][]): string {
  const cell = (v: string | number | null) => {
    let s = v == null ? '' : String(v);
    if (typeof v === 'string' && FORMULA_START.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}

const unguard = (s: string) => (s.startsWith("'") && FORMULA_START.test(s.slice(1)) ? s.slice(1) : s);

// ---- export ----

export function exportCsv(board: Board): string {
  const epic = new Map(board.epics.map((e) => [e.id, e.title]));
  const release = new Map(board.releases.map((r) => [r.id, r.name]));
  const status = statusNames(board);
  const key = new Map(board.items.map((i) => [i.id, `${board.project.key}-${i.number}`]));
  const label = new Map(board.labels.map((l) => [l.id, l.name]));
  const header = ['Key', 'Type', 'Title', 'Description', 'Acceptance Criteria', 'Status', 'Epic', 'Story', 'Release', 'MoSCoW', 'Urgency', 'Due Date', 'Size', 'Effort', 'Blocked By', 'Assignee', 'Labels'];
  const rows = board.items.map((i) => [
    key.get(i.id)!,
    i.type,
    i.title,
    i.description,
    i.acceptanceCriteria,
    status.get(i.statusId) ?? '',
    i.epicId == null ? '' : epic.get(i.epicId) ?? '',
    i.storyId == null ? '' : key.get(i.storyId) ?? '',
    i.releaseId == null ? '' : release.get(i.releaseId) ?? '',
    i.moscow && MOSCOW_LABEL[i.moscow],
    i.urgency && URGENCY_LABEL[i.urgency],
    i.dueDate,
    sizeOf(i.effort)?.name ?? null,
    i.effort,
    board.dependencies.filter((d) => d.blockedId === i.id).map((d) => key.get(d.blockerId)).join(' '),
    i.assigneeName,
    i.labelIds.map((id) => label.get(id)).join(', '),
  ]);
  return toCsv([header, ...rows]);
}

/** Version 2: everything a project holds. Ids are only for links inside the file; people travel by display name. */
export function exportJson(store: Store, board: Board) {
  const { project, epics, releases, dependencies } = board;
  const status = statusNames(board);
  const label = new Map(board.labels.map((l) => [l.id, l.name]));
  const epicTitle = new Map(epics.map((e) => [e.id, e.title]));
  const items = board.items.map(({ statusId, category, doneAt, commentCount, assigneeId, labelIds, ...i }) => ({
    ...i,
    status: status.get(statusId) ?? '',
    labels: labelIds.map((id) => label.get(id)!),
  }));
  return {
    format: 'backlogmatters' as const,
    version: 2,
    exportedAt: new Date().toISOString(),
    project: { key: project.key, name: project.name, description: project.description },
    statuses: board.statuses.map(({ id, name, category, position }) => ({ id, name, category, position })),
    boards: board.boards.map((b) => ({
      name: b.name,
      kind: b.kind,
      clearedAt: b.clearedAt,
      columns: b.columns.map((c) => ({ name: c.name, wipLimit: c.wipLimit, statuses: c.statusIds.map((id) => status.get(id)!) })),
      filter: {
        types: b.filter.types,
        epics: b.filter.epicIds?.map((id) => (id == null ? null : epicTitle.get(id)!)),
        assignees: b.filter.assignees,
        labels: b.filter.labelIds?.map((id) => label.get(id)!),
        moscow: b.filter.moscow,
      },
    })),
    labels: board.labels.map((l) => l.name),
    epics,
    releases,
    items,
    dependencies,
    comments: store.listProjectComments(project.id).map((c) => ({ itemId: c.itemId, author: c.userName, body: c.body, createdAt: c.createdAt, editedAt: c.editedAt })),
    events: store.listProjectEvents(project.id).map((e) => ({ itemId: e.itemId, user: e.userName, at: e.at, field: e.field, oldValue: e.oldValue, newValue: e.newValue })),
  };
}

// ---- import ----

const COLUMNS: Record<string, string[]> = {
  key: ['key', 'issue key', 'id', 'issue id', 'card id'],
  type: ['type', 'issue type', 'issuetype'],
  title: ['title', 'summary', 'name', 'card name'],
  description: ['description', 'card description'],
  acceptanceCriteria: ['acceptance criteria', 'acceptance_criteria'],
  status: ['status', 'list name', 'list'],
  epic: ['epic', 'epic name', 'epic link', 'parent summary'],
  story: ['story'],
  release: ['release', 'sprint', 'fix version', 'fix version/s', 'fix versions', 'iteration'],
  moscow: ['moscow', 'priority', 'value', 'business value'],
  urgency: ['urgency', 'time criticality'],
  dueDate: ['due date', 'due', 'duedate'],
  size: ['size', 't-shirt size'],
  effort: ['effort', 'points', 'story points', 'estimate'],
  blockedBy: ['blocked by', 'blocked_by'],
  assignee: ['assignee', 'assigned to', 'owner'],
  labels: ['labels', 'label', 'tags'],
};

/** Trimmed, at most 30 characters, unique ignoring case, at most 10 (the limits the app enforces). */
function toLabels(names: string[]): string[] {
  const out: string[] = [];
  for (const n of names.map((x) => x.trim().slice(0, 30)))
    if (n && !out.some((o) => o.toLowerCase() === n.toLowerCase())) out.push(n);
  return out.slice(0, 10);
}

const statusNames = (board: Board) => new Map(board.statuses.map((s) => [s.id, s.name]));

/** Picks a project status for an imported value: same name first, otherwise the first status of the guessed category. */
export function toStatus(statuses: Status[], raw: string): number {
  const s = raw.toLowerCase().replace(/[_-]/g, ' ').trim();
  const named = statuses.find((x) => x.name.toLowerCase() === s);
  if (named) return named.id;
  const category: StatusCategory = /done|closed|resolved|complete/.test(s) ? 'done' : /progress|doing|review|testing/.test(s) ? 'in_progress' : 'todo';
  // Ready-like values go to the second to-do status when there is one, as they did with the fixed statuses.
  const inCategory = statuses.filter((x) => x.category === category);
  return (category === 'todo' && /ready|selected|groomed|refined/.test(s) && inCategory[1] ? inCategory[1] : inCategory[0]).id;
}

function toType(raw: string): ItemType {
  const s = raw.toLowerCase();
  if (s.includes('bug') || s.includes('defect')) return 'bug';
  if (s.includes('task')) return 'task';
  return 'story';
}

function toNumber(raw: unknown, min: number, max: number): number | null {
  if (raw == null || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}

const numeric = (raw: unknown) => (typeof raw === 'number' || /^\d+(\.\d+)?$/.test(String(raw).trim()) ? Number(raw) : null);

/** Accepts MoSCoW words, Jira priority names, and the 1-10 values of older exports. */
export function toMoscow(raw: unknown): Moscow | null {
  if (raw == null || raw === '') return null;
  const n = numeric(raw);
  if (n != null) return n >= 8 ? 'must' : n >= 5 ? 'should' : n >= 2 ? 'could' : n >= 1 ? 'wont' : null;
  const s = String(raw).toLowerCase();
  if (/must|highest|critical|blocker/.test(s)) return 'must';
  if (/should|high/.test(s)) return 'should';
  if (/won|lowest/.test(s)) return 'wont';
  if (/could|medium|low/.test(s)) return 'could';
  return null;
}

export function toUrgency(raw: unknown): Urgency | null {
  if (raw == null || raw === '') return null;
  const n = numeric(raw);
  if (n != null) return n >= 8 ? 'now' : n >= 4 ? 'soon' : n >= 1 ? 'wait' : null;
  const s = String(raw).toLowerCase();
  if (/now|urgent|immediate|asap/.test(s)) return 'now';
  if (/soon/.test(s)) return 'soon';
  if (/wait|later|whenever/.test(s)) return 'wait';
  return null;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** A timestamp as stored (ISO, UTC), or null when it does not parse. */
const toTime = (raw: unknown) => {
  const t = typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(raw) ? Date.parse(raw) : NaN;
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};
const toDate = (raw: unknown) => (typeof raw === 'string' && DATE.test(raw.trim()) ? raw.trim() : null);

/** Points from an explicit estimate, or failing that from a T-shirt size. */
function toEffort(points: unknown, size: unknown): number | null {
  const name = String(size ?? '').trim().toUpperCase();
  return toNumber(points, 0.01, 1000) ?? SIZES.find((s) => s.name === name)?.points ?? null;
}

/** Creates epics and releases by name on demand so imported rows can refer to ones that do not exist yet. */
class Importer {
  result: ImportResult = { items: 0, epics: 0, releases: 0, dependencies: 0, skipped: 0 };
  private epics: Map<string, number>;
  private releases: Map<string, number>;
  private deps: Dependency[];
  private statuses: Status[];

  constructor(
    private store: Store,
    private projectId: number,
    private userId: number,
    private accounts: boolean,
  ) {
    this.epics = new Map(store.listEpics(projectId).map((e) => [e.title.toLowerCase(), e.id]));
    this.releases = new Map(store.listReleases(projectId).map((r) => [r.name.toLowerCase(), r.id]));
    this.deps = store.listDependencies(projectId);
    this.statuses = store.listStatuses(projectId);
  }

  /** A person with access to the project, matched by display name. */
  person(name: string | null | undefined): number | null {
    const n = name?.trim().toLowerCase();
    if (!n) return null;
    return this.store.listActiveUsers().find((u) => u.displayName.toLowerCase() === n && this.store.hasAccess(this.projectId, u.id))?.id ?? null;
  }

  /** Who an imported comment or event is saved under. With accounts on never someone else, or a file could put words in their mouth. */
  author(name: string | null | undefined): number | null {
    const id = this.person(name);
    return this.accounts && id !== this.userId ? null : id;
  }

  /** Accounts on: a matching person, else the name alone. Accounts off: the name (assignees are free text then). */
  assignee(raw: string | null | undefined) {
    const name = raw?.trim().slice(0, 60) || null;
    const id = this.accounts ? this.person(name) : null;
    return { assigneeId: id, assigneeName: id == null ? name : this.store.getUser(id)!.displayName };
  }

  status(raw: string): number {
    return toStatus(this.statuses, raw);
  }

  epic(title: string, extra: { description?: string; color?: string; done?: boolean } = {}): number | null {
    title = title.trim().slice(0, 200);
    if (!title) return null;
    let id = this.epics.get(title.toLowerCase());
    if (id == null) {
      id = this.store.createEpic(this.projectId, { title, ...extra });
      this.epics.set(title.toLowerCase(), id);
      this.result.epics++;
    }
    return id;
  }

  release(name: string, extra: Parameters<Store['createRelease']>[1] | {} = {}): number | null {
    name = name.trim().slice(0, 100);
    if (!name) return null;
    let id = this.releases.get(name.toLowerCase());
    if (id == null) {
      // Only one release can be active; a second one arrives as planned.
      if ('status' in extra && extra.status === 'active' && this.store.activeRelease(this.projectId)) extra = { ...extra, status: 'planned' };
      id = this.store.createRelease(this.projectId, { ...extra, name });
      this.releases.set(name.toLowerCase(), id);
      this.result.releases++;
    }
    return id;
  }

  item(data: Parameters<Store['createItem']>[1], labels: string[] = []): number {
    this.result.items++;
    const id = this.store.createItem(
      this.projectId,
      {
        ...data,
        title: data.title.slice(0, 200),
        description: data.description?.slice(0, 20000),
        acceptanceCriteria: data.acceptanceCriteria?.slice(0, 20000),
      },
      this.userId,
    );
    if (labels.length) this.store.setItemLabels(this.projectId, id, toLabels(labels));
    return id;
  }

  dependency(blockerId: number | undefined, blockedId: number | undefined): void {
    if (blockerId == null || blockedId == null || wouldCreateCycle(this.deps, blockerId, blockedId)) return;
    this.store.addDependency(blockerId, blockedId);
    this.deps.push({ blockerId, blockedId });
    this.result.dependencies++;
  }
}

export function importCsv(store: Store, projectId: number, userId: number, content: string, accounts = false): ImportResult {
  const [header, ...rows] = parseCsv(content);
  if (!header) throw new HttpError(400, 'The file is empty');
  const names = header.map((h) => h.trim().toLowerCase());
  const index: Record<string, number> = {};
  for (const [field, aliases] of Object.entries(COLUMNS)) index[field] = names.findIndex((n) => aliases.includes(n));
  if (index.title < 0) throw new HttpError(400, 'The file needs a "Title" or "Summary" column');
  // Jira repeats the Labels column once per label.
  const labelColumns = names.flatMap((n, i) => (COLUMNS.labels.includes(n) ? [i] : []));

  return store.importTransaction(() => {
    const imp = new Importer(store, projectId, userId, accounts);
    const idByKey = new Map<string, number>();
    const blockedBy: [number, string][] = [];
    const inStory: [number, string][] = [];
    for (const row of rows) {
      const get = (field: string) => (index[field] < 0 ? '' : unguard((row[index[field]] ?? '').trim()));
      const title = get('title');
      if (!title) {
        imp.result.skipped++;
        continue;
      }
      if (get('type').toLowerCase() === 'epic') {
        imp.epic(title, { description: get('description').slice(0, 20000) });
        continue;
      }
      const labels = labelColumns.flatMap((i) => unguard((row[i] ?? '').trim()).split(/[,;]/));
      const id = imp.item({
        ...imp.assignee(get('assignee')),
        title,
        type: toType(get('type') || (get('story') && 'task')),
        statusId: imp.status(get('status')),
        description: get('description'),
        acceptanceCriteria: get('acceptanceCriteria'),
        epicId: imp.epic(get('epic')),
        releaseId: imp.release(get('release')),
        moscow: toMoscow(get('moscow')),
        urgency: toUrgency(get('urgency')),
        dueDate: toDate(get('dueDate')),
        effort: toEffort(get('effort'), get('size')),
      }, labels);
      if (get('key')) idByKey.set(get('key').toLowerCase(), id);
      if (get('blockedBy')) blockedBy.push([id, get('blockedBy')]);
      if (get('story')) inStory.push([id, get('story').toLowerCase()]);
    }
    for (const [id, keys] of blockedBy)
      for (const key of keys.split(/[\s,;]+/).filter(Boolean)) imp.dependency(idByKey.get(key.toLowerCase()), id);
    store.linkStories(projectId, inStory.flatMap(([taskId, key]) => (idByKey.has(key) ? { taskId, storyId: idByKey.get(key)! } : [])), userId);
    return imp.result;
  });
}

const eventValue = z
  .object({ id: z.number().optional(), text: z.string().transform((t) => t.slice(0, 200)), category: z.enum(['todo', 'in_progress', 'done']).optional(), points: z.number().optional() })
  .nullable();
const stringList = z.array(z.string()).optional();

const exportFile = z.object({
  format: z.literal('backlogmatters'),
  version: z.number().optional(),
  statuses: z
    .array(z.object({ id: z.number(), name: z.string(), category: z.enum(['todo', 'in_progress', 'done']), position: z.number().optional() }))
    .default([]),
  boards: z
    .array(
      z.object({
        name: z.string(),
        kind: z.enum(['scrum', 'kanban']),
        clearedAt: z.string().nullish(),
        columns: z.array(z.object({ name: z.string(), wipLimit: z.number().nullish(), statuses: z.array(z.string()) })),
        filter: z
          .object({
            types: z.array(z.enum(['story', 'task', 'bug'])).optional(),
            epics: z.array(z.string().nullable()).optional(),
            assignees: z.array(z.string().nullable()).optional(),
            labels: stringList,
            moscow: z.array(z.enum(['must', 'should', 'could', 'wont']).nullable()).optional(),
          })
          .default({}),
      }),
    )
    .default([]),
  labels: z.array(z.string()).default([]),
  comments: z
    .array(z.object({ itemId: z.number(), author: z.string().nullish(), body: z.string(), createdAt: z.string(), editedAt: z.string().nullish() }))
    .default([]),
  events: z
    .array(
      z.object({
        itemId: z.number(),
        user: z.string().nullish(),
        at: z.string(),
        field: z.enum(['created', 'status', 'assignee', 'release', 'moscow', 'size', 'title', 'story']),
        oldValue: eventValue,
        newValue: eventValue,
      }),
    )
    .default([]),
  epics: z
    .array(z.object({ id: z.number(), title: z.string(), description: z.string().optional(), color: z.string().optional(), done: z.boolean().optional() }))
    .default([]),
  releases: z
    .array(
      z.object({
        id: z.number(),
        name: z.string(),
        startDate: z.string().nullish(),
        endDate: z.string().nullish(),
        capacity: z.number().nullish(),
        status: z.string().optional(),
      }),
    )
    .default([]),
  items: z
    .array(
      z.object({
        id: z.number(),
        title: z.string(),
        type: z.string().optional(),
        status: z.string().optional(),
        description: z.string().optional(),
        acceptanceCriteria: z.string().optional(),
        epicId: z.number().nullish(),
        storyId: z.number().nullish(),
        releaseId: z.number().nullish(),
        moscow: z.string().nullish(),
        // Exports made before MoSCoW carried a numeric value and urgency.
        value: z.number().nullish(),
        urgency: z.union([z.string(), z.number()]).nullish(),
        dueDate: z.string().nullish(),
        effort: z.number().nullish(),
        rank: z.number().optional(),
        assigneeName: z.string().nullish(),
        labels: stringList,
      }),
    )
    .default([]),
  dependencies: z.array(z.object({ blockerId: z.number(), blockedId: z.number() })).default([]),
});

/** Default statuses of new projects before they were renamed, with their names now. */
const RENAMED_DEFAULTS = [['New', 'Backlog'], ['Ready', 'Ready to start']];

const COLOR = /^#[0-9a-f]{6}$/i;

export function importJson(store: Store, projectId: number, userId: number, content: string, accounts = false): ImportResult {
  let raw: unknown;
  try {
    raw = JSON.parse(content);
  } catch {
    throw new HttpError(400, 'The file is not valid JSON');
  }
  const parsed = exportFile.safeParse(raw);
  if (!parsed.success) throw new HttpError(400, 'This is not a BacklogMatters export file');
  const file = parsed.data;

  return store.importTransaction(() => {
    // An older file's default statuses are the project's current ones, unless either side uses both names.
    const has = (list: { name: string }[], name: string) => list.some((s) => s.name.trim().toLowerCase() === name.toLowerCase());
    const current = store.listStatuses(projectId);
    const renamed = new Map(
      RENAMED_DEFAULTS.filter(([from, to]) => has(current, to) && !has(current, from) && !has(file.statuses, to)).map(([from, to]) => [from.toLowerCase(), to]),
    );
    const rename = (name: string) => renamed.get(name.trim().toLowerCase()) ?? name;
    // Statuses first (matched by name, else added), so items and boards below find them.
    const statusIds = new Map<number, number>();
    for (const st of [...file.statuses].sort((a, b) => (a.position ?? 0) - (b.position ?? 0))) {
      const name = rename(st.name).trim().slice(0, 30);
      if (!name) continue;
      const existing = store.listStatuses(projectId).find((x) => x.name.toLowerCase() === name.toLowerCase());
      statusIds.set(st.id, existing?.id ?? store.createStatus(projectId, { name, category: st.category }));
    }
    const imp = new Importer(store, projectId, userId, accounts);
    for (const name of toLabels(file.labels)) store.labelId(projectId, name);
    const epicIds = new Map<number, number | null>();
    for (const e of file.epics)
      epicIds.set(e.id, imp.epic(e.title, { description: e.description?.slice(0, 20000), color: COLOR.test(e.color ?? '') ? e.color : undefined, done: e.done }));
    const releaseIds = new Map<number, number | null>();
    for (const r of file.releases)
      releaseIds.set(
        r.id,
        imp.release(r.name, {
          startDate: toDate(r.startDate),
          endDate: toDate(r.endDate),
          capacity: toNumber(r.capacity, 0, 100000),
          status: r.status === 'active' || r.status === 'done' ? r.status : 'planned',
        }),
      );
    const itemIds = new Map<number, number>();
    for (const i of [...file.items].sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0))) {
      if (!i.title.trim()) {
        imp.result.skipped++;
        continue;
      }
      itemIds.set(
        i.id,
        imp.item({
          title: i.title.trim(),
          type: toType(i.type ?? ''),
          statusId: imp.status(rename(i.status ?? '')),
          description: i.description,
          acceptanceCriteria: i.acceptanceCriteria,
          epicId: i.epicId == null ? null : epicIds.get(i.epicId) ?? null,
          releaseId: i.releaseId == null ? null : releaseIds.get(i.releaseId) ?? null,
          moscow: toMoscow(i.moscow ?? i.value),
          urgency: toUrgency(i.urgency),
          dueDate: toDate(i.dueDate),
          effort: toNumber(i.effort, 0.01, 1000),
          ...imp.assignee(i.assigneeName),
        }, i.labels),
      );
    }
    for (const d of file.dependencies) imp.dependency(itemIds.get(d.blockerId), itemIds.get(d.blockedId));
    importBoards(store, projectId, file, rename);
    importHistory(store, imp, userId, file, itemIds, statusIds, releaseIds);
    // After the history, which would otherwise replace the event of a story whose status has to change.
    const links = file.items.flatMap((i) => {
      const [taskId, storyId] = [itemIds.get(i.id), i.storyId == null ? undefined : itemIds.get(i.storyId)];
      return taskId == null || storyId == null ? [] : { taskId, storyId };
    });
    store.linkStories(projectId, links, userId);
    return imp.result;
  });
}

type ExportFile = z.infer<typeof exportFile>;

/** Same-named boards take the file's layout; others are added. */
function importBoards(store: Store, projectId: number, file: ExportFile, rename: (status: string) => string) {
  const statusByName = new Map(store.listStatuses(projectId).map((s) => [s.name.toLowerCase(), s.id]));
  const epicByTitle = new Map(store.listEpics(projectId).map((e) => [e.title.toLowerCase(), e.id]));
  for (const b of file.boards) {
    const name = b.name.trim().slice(0, 50);
    if (!name) continue;
    const used = new Set<number>();
    const columns = b.columns
      .map((c) => ({
        name: rename(c.name).trim().slice(0, 30) || 'Column',
        wipLimit: toNumber(c.wipLimit, 1, 99) && Math.round(c.wipLimit!),
        // Each status can be in only one column of a board.
        statusIds: c.statuses.flatMap((n) => {
          const id = statusByName.get(rename(n).trim().toLowerCase());
          return id == null || used.has(id) ? [] : (used.add(id), [id]);
        }),
      }))
      .filter((c) => c.statusIds.length)
      .slice(0, 100);
    const filter: BoardFilter = {
      types: b.filter.types,
      epicIds: b.filter.epics?.flatMap((t) => (t == null ? [null] : epicByTitle.has(t.toLowerCase()) ? [epicByTitle.get(t.toLowerCase())!] : [])),
      assignees: b.filter.assignees,
      labelIds: b.filter.labels && toLabels(b.filter.labels).map((n) => store.labelId(projectId, n)),
      moscow: b.filter.moscow,
    };
    const existing = store.listBoards(projectId).find((x) => x.name.toLowerCase() === name.toLowerCase() && x.kind === b.kind);
    const id = existing?.id ?? store.createBoard(projectId, name, b.kind);
    if (columns.length) store.updateBoard(id, { name, columns, filter });
    // Never move an existing board's clear back in time, which would bring back cards already cleared there.
    const clearedAt = toTime(b.clearedAt);
    if (clearedAt && (!existing?.clearedAt || clearedAt > existing.clearedAt)) store.clearBoard(id, clearedAt);
  }
}

/** Comments and history, with ids in the recorded values pointing at this project's statuses and releases. */
function importHistory(
  store: Store,
  imp: Importer,
  userId: number,
  file: ExportFile,
  itemIds: Map<number, number>,
  statusIds: Map<number, number>,
  releaseIds: Map<number, number | null>,
) {
  const remap = (field: EventField, v: EventValue | null): EventValue | null => {
    if (!v) return v;
    const { id, ...rest } = v;
    const mapped = id == null ? undefined : field === 'status' || field === 'created' ? statusIds.get(id) : field === 'release' ? releaseIds.get(id) ?? undefined : field === 'story' ? itemIds.get(id) : field === 'assignee' ? imp.assignee(v.text).assigneeId ?? undefined : undefined;
    return mapped == null ? rest : { id: mapped, ...rest };
  };
  for (const [oldId, newId] of itemIds) {
    const comments = file.comments
      .filter((c) => c.itemId === oldId && c.body.trim())
      .map((c) => {
        const author = imp.author(c.author);
        const name = c.author?.trim().slice(0, 60);
        const body = author == null && name ? `(originally by ${name}) ${c.body}` : c.body;
        return { userId: author ?? userId, body: body.slice(0, 5000), createdAt: toTime(c.createdAt) ?? new Date().toISOString(), editedAt: toTime(c.editedAt) };
      });
    // Events with a time that does not parse are dropped: done times and the burndown depend on it.
    const events = file.events
      .filter((e) => e.itemId === oldId && toTime(e.at))
      .map((e) => ({ userId: imp.author(e.user) ?? userId, at: toTime(e.at)!, field: e.field, oldValue: remap(e.field, e.oldValue), newValue: remap(e.field, e.newValue) }));
    store.importHistory(newId, comments, events);
  }
}
