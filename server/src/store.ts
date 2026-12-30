import { randomBytes } from 'node:crypto';
import type Database from 'better-sqlite3';
import { MOSCOW_LABEL, computeIssues, sizeOf, templateColumns, type ColumnInput } from '../../shared/logic';
import type {
  AccessToken,
  Attachment,
  Access,
  Board,
  BoardColumn,
  BoardDef,
  BoardFilter,
  BoardKind,
  Dependency,
  Comment,
  Epic,
  EventField,
  EventValue,
  Item,
  ItemEvent,
  Label,
  Member,
  NotificationList,
  MemberRole,
  Project,
  Release,
  Role,
  SearchOptions,
  SearchResult,
  Status,
  User,
  UserSummary,
  WebhookDelivery,
  WebhookEvent,
} from '../../shared/types';

const USER = `u.id, u.username, u.display_name AS displayName, u.role, u.disabled, u.created_at AS createdAt`;
const EPIC = `id, project_id AS projectId, title, description, color, done`;
// When the item last moved into a done-category status. Migration 8 gave items already done an event, so updated_at is
// only a fallback.
const DONE_AT = `CASE WHEN (SELECT s.category FROM statuses s WHERE s.id = items.status_id) = 'done' THEN COALESCE(
    (SELECT MAX(e.at) FROM item_events e WHERE e.item_id = items.id AND e.field IN ('created', 'status')
      AND json_extract(e.new_value, '$.category') = 'done' AND COALESCE(json_extract(e.old_value, '$.category'), '') != 'done'),
    items.updated_at) END`;
const COMMENTS = `SELECT c.id, c.item_id AS itemId, c.user_id AS userId, u.display_name AS userName, c.body,
  c.created_at AS createdAt, c.edited_at AS editedAt FROM comments c LEFT JOIN users u ON u.id = c.user_id`;
const RELEASE = `id, project_id AS projectId, name, start_date AS startDate, end_date AS endDate, capacity, status`;
const ITEM = `id, project_id AS projectId, number, epic_id AS epicId, release_id AS releaseId, story_id AS storyId, type, title,
  description, acceptance_criteria AS acceptanceCriteria, status_id AS statusId,
  (SELECT s.category FROM statuses s WHERE s.id = items.status_id) AS category, moscow, urgency, due_date AS dueDate, effort, rank,
  assignee_id AS assigneeId, assignee_name AS assigneeName, created_at AS createdAt, updated_at AS updatedAt,
  (SELECT json_group_array(label_id) FROM (SELECT il.label_id FROM item_labels il JOIN labels l ON l.id = il.label_id
    WHERE il.item_id = items.id ORDER BY lower(l.name))) AS labelIds,
  ${DONE_AT} AS doneAt,
  (SELECT COUNT(*) FROM comments c WHERE c.item_id = items.id) AS commentCount`;
const LABEL = `id, project_id AS projectId, name`;

const STATUS = `id, project_id AS projectId, name, category, position`;
const DEFAULT_STATUSES = [['Backlog', 'todo'], ['Ready to start', 'todo'], ['In progress', 'in_progress'], ['Done', 'done']] as const;

const now = () => new Date().toISOString();
const snake = (s: string) => s.replace(/[A-Z]/g, (m) => '_' + m.toLowerCase());
const toUser = (r: any): User | undefined => r && { ...r, disabled: !!r.disabled };
const toEpic = (r: any): Epic => ({ ...r, done: !!r.done });
const toItem = (r: any): Item => ({ ...r, labelIds: JSON.parse(r.labelIds) });
const json = (v: string | null) => (v == null ? null : JSON.parse(v));
const same = (a: unknown, b: unknown) => (a ?? null) === (b ?? null);

const ITEM_KEY = `(SELECT p.key FROM projects p WHERE p.id = items.project_id) || '-' || items.number`;
const ITEM_ARCHIVED = `(SELECT p.archived FROM projects p WHERE p.id = items.project_id)`;

export interface Delivery {
  id: number;
  type: WebhookEvent;
  at: string;
  payload: string;
  attempts: number;
  url: string;
  secret: string;
}

const KEEP_DELIVERIES_MS = 7 * 24 * 60 * 60 * 1000;

export type EpicInput = Partial<Omit<Epic, 'id' | 'projectId'>>;
export type ReleaseInput = Partial<Omit<Release, 'id' | 'projectId'>>;
export type ItemInput = Partial<
  Pick<
    Item,
    'epicId' | 'releaseId' | 'storyId' | 'type' | 'title' | 'description' | 'acceptanceCriteria' | 'statusId' | 'moscow' | 'urgency' | 'dueDate' | 'effort' | 'assigneeId' | 'assigneeName'
  >
>;

/**
 * All database access goes through this class, so the storage engine can be
 * replaced (for example by a server database in company-wide deployments)
 * without touching the routes.
 */
export class Store {
  private importing = false;

  constructor(readonly db: Database.Database) {}

  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }

  /** A transaction that saves no webhook events. */
  importTransaction<T>(fn: () => T): T {
    this.importing = true;
    try {
      return this.transaction(fn);
    } finally {
      this.importing = false;
    }
  }

  /** Call it in the transaction of the change, so neither is saved without the other. Without a webhook there is nothing to save. */
  private saveEvent(projectId: number, type: WebhookEvent, data: Record<string, unknown>): void {
    if (this.importing || !this.getWebhook(projectId)) return;
    const project = this.db.prepare('SELECT key FROM projects WHERE id = ?').pluck().get(projectId);
    const at = now();
    this.insert('events', { projectId, type, at, nextAt: at, payload: JSON.stringify({ project, ...data }) });
  }

  getWebhook(projectId: number): { url: string; secret: string } | undefined {
    return this.db.prepare('SELECT url, secret FROM webhooks WHERE project_id = ?').get(projectId) as { url: string; secret: string } | undefined;
  }

  /** A new address keeps the secret. null removes the webhook and everything still to be sent to it. */
  setWebhook(projectId: number, url: string | null): void {
    this.transaction(() => {
      if (url == null) {
        this.db.prepare('DELETE FROM webhooks WHERE project_id = ?').run(projectId);
        this.db.prepare('DELETE FROM events WHERE project_id = ?').run(projectId);
        return;
      }
      this.db
        .prepare('INSERT INTO webhooks (project_id, url, secret) VALUES (?, ?, ?) ON CONFLICT (project_id) DO UPDATE SET url = excluded.url')
        .run(projectId, url, `whsec_${randomBytes(32).toString('base64')}`);
    });
  }

  listDeliveries(projectId: number): WebhookDelivery[] {
    return this.db
      .prepare(
        `SELECT id, type, at, attempts, next_at AS nextAt, sent_at AS sentAt, result,
           COALESCE(json_extract(payload, '$.project') || '-' || json_extract(payload, '$.item.number'), json_extract(payload, '$.sprint.name')) AS subject
         FROM events WHERE project_id = ? ORDER BY id DESC LIMIT 20`,
      )
      .all(projectId) as WebhookDelivery[];
  }

  projectsToSend(): number[] {
    return this.db.prepare('SELECT DISTINCT project_id FROM events WHERE next_at <= ?').pluck().all(now()) as number[];
  }

  nextDelivery(projectId: number): Delivery | undefined {
    return this.db
      .prepare(
        `SELECT e.id, e.type, e.at, e.payload, e.attempts, w.url, w.secret FROM events e JOIN webhooks w ON w.project_id = e.project_id
         WHERE e.project_id = ? AND e.next_at <= ? ORDER BY e.id LIMIT 1`,
      )
      .get(projectId, now()) as Delivery | undefined;
  }

  /** `nextAt` is when to try again; null when it was sent or given up on. Also drops finished deliveries that are old. */
  recordDelivery(id: number, sent: boolean, result: string, nextAt: string | null): void {
    this.transaction(() => {
      this.db
        .prepare('UPDATE events SET attempts = attempts + 1, result = ?, next_at = ?, sent_at = ? WHERE id = ?')
        .run(result, nextAt, sent ? now() : null, id);
      this.db.prepare('DELETE FROM events WHERE next_at IS NULL AND at < ?').run(new Date(Date.now() - KEEP_DELIVERIES_MS).toISOString());
    });
  }

  private saveReleaseEvent(id: number, before?: Release['status']): void {
    const sprint = this.getRelease(id)!;
    if (sprint.status === before) return;
    if (sprint.status === 'active') this.saveEvent(sprint.projectId, 'sprint.started', { sprint });
    if (sprint.status === 'done') this.saveEvent(sprint.projectId, 'sprint.completed', { sprint });
  }

  // Field names are camelCase keys chosen by the caller's schema, never raw user input.
  private insert(table: string, fields: Record<string, unknown>): number {
    const keys = Object.keys(fields).filter((k) => fields[k] !== undefined);
    const sql = `INSERT INTO ${table} (${keys.map(snake).join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`;
    return Number(this.db.prepare(sql).run(...keys.map((k) => this.bind(fields[k]))).lastInsertRowid);
  }

  private update(table: string, id: number, fields: Record<string, unknown>): void {
    const keys = Object.keys(fields).filter((k) => fields[k] !== undefined);
    if (!keys.length) return;
    const sql = `UPDATE ${table} SET ${keys.map((k) => `${snake(k)} = ?`).join(', ')} WHERE id = ?`;
    this.db.prepare(sql).run(...keys.map((k) => this.bind(fields[k])), id);
  }

  private bind(v: unknown): unknown {
    return typeof v === 'boolean' ? Number(v) : v;
  }

  // ---- users ----

  countUsers(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
  }

  activeAdminCount(): number {
    const row = this.db.prepare(`SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND disabled = 0 AND username != 'local user'`).get();
    return (row as { n: number }).n;
  }

  getUser(id: number): User | undefined {
    return toUser(this.db.prepare(`SELECT ${USER} FROM users u WHERE u.id = ?`).get(id));
  }

  getCredentials(username: string): { id: number; passwordHash: string; disabled: number } | undefined {
    return this.db
      .prepare('SELECT id, password_hash AS passwordHash, disabled FROM users WHERE username = ?')
      .get(username) as any;
  }

  getPasswordHash(id: number): string | undefined {
    return (this.db.prepare('SELECT password_hash AS h FROM users WHERE id = ?').get(id) as any)?.h;
  }

  listUsers(): User[] {
    // The built-in local user is not a person to manage, so administration never sees it.
    return this.db.prepare(`SELECT ${USER} FROM users u WHERE u.username != 'local user' ORDER BY u.display_name`).all().map((r) => toUser(r)!);
  }

  listActiveUsers(): UserSummary[] {
    return this.db
      .prepare('SELECT id, username, display_name AS displayName FROM users WHERE disabled = 0 ORDER BY display_name')
      .all() as UserSummary[];
  }

  createUser(u: { username: string; displayName: string; passwordHash: string; role: Role }): User {
    return this.getUser(this.insert('users', { ...u, createdAt: now() }))!;
  }

  /**
   * The built-in account everything runs as while sign-in is switched off. It is kept
   * disabled with an unusable password so nobody can sign in as it once accounts are on,
   * and its username contains a space, which real usernames cannot.
   */
  localUser(): User {
    const find = () => toUser(this.db.prepare(`SELECT ${USER} FROM users u WHERE u.username = 'local user'`).get());
    return (
      find() ??
      this.transaction(() => {
        const made = this.createUser({ username: 'local user', displayName: 'Local user', passwordHash: '!', role: 'admin' });
        this.updateUser(made.id, { disabled: true });
        return find()!;
      })
    );
  }

  updateUser(id: number, patch: { displayName?: string; role?: Role; disabled?: boolean }): void {
    this.update('users', id, patch);
  }

  setPassword(id: number, passwordHash: string): void {
    this.update('users', id, { passwordHash });
  }

  // ---- sessions ----

  createSession(tokenHash: string, userId: number, expiresAt: string): void {
    this.db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(tokenHash, userId, expiresAt);
  }

  sessionUser(tokenHash: string): User | undefined {
    return toUser(
      this.db
        .prepare(
          `SELECT ${USER} FROM sessions s JOIN users u ON u.id = s.user_id
           WHERE s.token_hash = ? AND s.expires_at > ? AND u.disabled = 0`,
        )
        .get(tokenHash, now()),
    );
  }

  deleteSession(tokenHash: string): void {
    this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
  }

  deleteUserSessions(userId: number): void {
    this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  }

  purgeExpiredSessions(): void {
    this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now());
  }

  // ---- access tokens ----

  createToken(t: { userId: number; name: string; tokenHash: string; readOnly: boolean; expiresAt: string | null }): number {
    return this.insert('access_tokens', { ...t, createdAt: now() });
  }

  listTokens(userId: number): AccessToken[] {
    const rows = this.db
      .prepare('SELECT id, name, read_only AS readOnly, created_at AS createdAt, expires_at AS expiresAt FROM access_tokens WHERE user_id = ? ORDER BY id DESC')
      .all(userId) as (Omit<AccessToken, 'readOnly'> & { readOnly: number })[];
    return rows.map((t) => ({ ...t, readOnly: !!t.readOnly }));
  }

  /** The owner of a token that is still valid, and whether it may only read. */
  findToken(tokenHash: string): { user: User; readOnly: boolean } | undefined {
    const row = this.db
      .prepare(
        `SELECT t.user_id AS userId, t.read_only AS readOnly FROM access_tokens t JOIN users u ON u.id = t.user_id
         WHERE t.token_hash = ? AND (t.expires_at IS NULL OR t.expires_at > ?) AND u.disabled = 0`,
      )
      .get(tokenHash, now()) as { userId: number; readOnly: number } | undefined;
    return row && { user: this.getUser(row.userId)!, readOnly: !!row.readOnly };
  }

  /** False when the user has no such token. */
  deleteToken(userId: number, id: number): boolean {
    return this.db.prepare('DELETE FROM access_tokens WHERE id = ? AND user_id = ?').run(id, userId).changes > 0;
  }

  deleteUserTokens(userId: number): void {
    this.db.prepare('DELETE FROM access_tokens WHERE user_id = ?').run(userId);
  }

  // ---- projects ----

  /** Projects the user can see. Administrators see every project. */
  listProjects(user: User, onlyId?: number): Project[] {
    const rows = this.db
      .prepare(
        `SELECT p.id, p.key, p.name, p.description, p.owner_id AS ownerId, u.display_name AS ownerName,
                p.archived, p.created_at AS createdAt, m.role AS memberRole,
                (SELECT COUNT(*) FROM items i WHERE i.project_id = p.id) AS itemCount,
                (SELECT COUNT(*) FROM items i WHERE i.project_id = p.id 
                  AND NOT EXISTS (SELECT 1 FROM statuses s WHERE s.id = i.status_id AND s.category = 'done')) AS openCount
         FROM projects p
         JOIN users u ON u.id = p.owner_id
         LEFT JOIN project_members m ON m.project_id = p.id AND m.user_id = @uid
         WHERE (@all = 1 OR p.owner_id = @uid OR m.user_id IS NOT NULL)
           AND (@pid IS NULL OR p.id = @pid)
         ORDER BY p.archived, p.name`,
      )
      .all({ uid: user.id, all: user.role === 'admin' ? 1 : 0, pid: onlyId ?? null }) as any[];
    return rows.map(({ memberRole, ...p }) => {
      let access: Access = user.role === 'admin' || p.ownerId === user.id ? 'owner' : memberRole;
      if (user.role === 'viewer') access = 'viewer';
      return { ...p, archived: !!p.archived, access };
    });
  }

  getProject(user: User, id: number): Project | undefined {
    return this.listProjects(user, id)[0];
  }

  keyTaken(key: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM projects WHERE key = ?').get(key);
  }

  /** New projects start with the default workflow: Backlog, Ready to start, In progress, Done. */
  createProject(p: { key: string; name: string; description?: string; ownerId: number }): number {
    return this.transaction(() => {
      const id = this.insert('projects', { ...p, createdAt: now() });
      DEFAULT_STATUSES.forEach(([name, category], position) => this.insert('statuses', { projectId: id, name, category, position }));
      this.createBoard(id, 'Kanban', 'kanban');
      return id;
    });
  }

  updateProject(id: number, patch: { name?: string; description?: string; archived?: boolean; ownerId?: number }): void {
    this.update('projects', id, patch);
  }

  deleteProject(id: number): void {
    this.db.prepare('DELETE FROM projects WHERE id = ?').run(id);
  }

  listMembers(projectId: number): Member[] {
    return this.db
      .prepare(
        `SELECT u.id, u.username, u.display_name AS displayName, m.role
         FROM project_members m JOIN users u ON u.id = m.user_id
         WHERE m.project_id = ? ORDER BY u.display_name`,
      )
      .all(projectId) as Member[];
  }

  setMember(projectId: number, userId: number, role: MemberRole): void {
    this.db
      .prepare(
        `INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, ?)
         ON CONFLICT (project_id, user_id) DO UPDATE SET role = excluded.role`,
      )
      .run(projectId, userId, role);
  }

  /** Owner or member; administrators who are neither do not count. */
  hasAccess(projectId: number, userId: number): boolean {
    return !!this.db
      .prepare(
        `SELECT 1 FROM projects p WHERE p.id = @pid AND (p.owner_id = @uid
           OR EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = p.id AND m.user_id = @uid))`,
      )
      .get({ pid: projectId, uid: userId });
  }

  removeMember(projectId: number, userId: number): void {
    this.db.prepare('DELETE FROM project_members WHERE project_id = ? AND user_id = ?').run(projectId, userId);
  }

  // ---- epics ----

  listEpics(projectId: number): Epic[] {
    return this.db.prepare(`SELECT ${EPIC} FROM epics WHERE project_id = ? ORDER BY done, title`).all(projectId).map(toEpic);
  }

  getEpic(id: number): Epic | undefined {
    const row = this.db.prepare(`SELECT ${EPIC} FROM epics WHERE id = ?`).get(id);
    return row ? toEpic(row) : undefined;
  }

  createEpic(projectId: number, data: EpicInput & { title: string }): number {
    return this.insert('epics', { ...data, projectId });
  }

  updateEpic(id: number, patch: EpicInput): void {
    this.update('epics', id, patch);
  }

  deleteEpic(id: number): void {
    this.db.prepare('DELETE FROM epics WHERE id = ?').run(id);
  }

  // ---- releases ----

  listReleases(projectId: number): Release[] {
    return this.db
      .prepare(`SELECT ${RELEASE} FROM releases WHERE project_id = ? ORDER BY start_date IS NULL, start_date, id`)
      .all(projectId) as Release[];
  }

  getRelease(id: number): Release | undefined {
    return this.db.prepare(`SELECT ${RELEASE} FROM releases WHERE id = ?`).get(id) as Release | undefined;
  }

  createRelease(projectId: number, data: ReleaseInput & { name: string }): number {
    return this.transaction(() => {
      const id = this.insert('releases', { ...data, projectId });
      this.saveReleaseEvent(id);
      return id;
    });
  }

  updateRelease(id: number, patch: ReleaseInput): void {
    this.transaction(() => {
      const before = this.getRelease(id)!.status;
      this.update('releases', id, patch);
      this.saveReleaseEvent(id, before);
    });
  }

  activeRelease(projectId: number): Release | undefined {
    return this.db.prepare(`SELECT ${RELEASE} FROM releases WHERE project_id = ? AND status = 'active'`).get(projectId) as Release | undefined;
  }

  /** Planned → active; the start date becomes today if it was empty. The caller checks no other release is active. */
  startRelease(id: number): void {
    const today = now().slice(0, 10);
    this.transaction(() => {
      this.db.prepare(`UPDATE releases SET status = 'active', start_date = COALESCE(start_date, ?) WHERE id = ?`).run(today, id);
      this.saveReleaseEvent(id, 'planned');
    });
  }

  /** Moves the release's unfinished items to `moveTo` (null = backlog) and marks it done. Finished items keep the release. */
  completeRelease(id: number, moveTo: number | null, userId: number): number {
    return this.transaction(() => {
      const open = this.db
        .prepare(
          `SELECT i.id FROM items i JOIN statuses s ON s.id = i.status_id WHERE i.release_id = ? AND s.category != 'done'`,
        )
        .all(id) as { id: number }[];
      // One update per item, through the normal item path.
      for (const { id: itemId } of open) this.updateItem(itemId, { releaseId: moveTo }, userId);
      this.update('releases', id, { status: 'done' });
      this.saveReleaseEvent(id, 'active');
      return open.length;
    });
  }

  /** Unschedules the release's items through the item path, so each gets a history event, then deletes it. */
  deleteRelease(id: number, userId: number): void {
    this.transaction(() => {
      for (const { id: itemId } of this.db.prepare('SELECT id FROM items WHERE release_id = ?').all(id) as { id: number }[])
        this.updateItem(itemId, { releaseId: null }, userId);
      this.db.prepare('DELETE FROM releases WHERE id = ?').run(id);
    });
  }

  // ---- statuses ----

  listStatuses(projectId: number): Status[] {
    return this.db.prepare(`SELECT ${STATUS} FROM statuses WHERE project_id = ? ORDER BY position, id`).all(projectId) as Status[];
  }

  getStatus(id: number): Status | undefined {
    return this.db.prepare(`SELECT ${STATUS} FROM statuses WHERE id = ?`).get(id) as Status | undefined;
  }

  createStatus(projectId: number, data: Pick<Status, 'name' | 'category'>): number {
    const { n } = this.db.prepare('SELECT COALESCE(MAX(position) + 1, 0) AS n FROM statuses WHERE project_id = ?').get(projectId) as { n: number };
    return this.insert('statuses', { ...data, projectId, position: n });
  }

  updateStatus(id: number, patch: Partial<Pick<Status, 'name' | 'category'>>, userId: number): void {
    this.transaction(() => {
      this.update('statuses', id, patch);
      this.syncStories(this.getStatus(id)!.projectId, userId);
    });
  }

  /** `ids` must be exactly the project's status ids; the route checks that. */
  reorderStatuses(ids: number[]): void {
    this.transaction(() => {
      const set = this.db.prepare('UPDATE statuses SET position = ? WHERE id = ?');
      ids.forEach((id, index) => set.run(index, id));
    });
  }

  countItemsWithStatus(id: number): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM items WHERE status_id = ?').get(id) as { n: number }).n;
  }

  /** Moves the status's items to `moveTo`, then deletes it and drops board columns left with no status. */
  deleteStatus(id: number, moveTo: number | undefined, userId: number): void {
    this.transaction(() => {
      if (moveTo != null)
        for (const { id: itemId } of this.db.prepare('SELECT id FROM items WHERE status_id = ?').all(id) as { id: number }[])
          this.updateItem(itemId, { statusId: moveTo }, userId);
      this.syncStories(this.getStatus(id)!.projectId, userId);
      this.db.prepare('DELETE FROM board_column_statuses WHERE status_id = ?').run(id);
      this.db.prepare('DELETE FROM statuses WHERE id = ?').run(id);
      // Every saved column has a status, so the only empty ones are those this delete just emptied.
      this.db
        .prepare('DELETE FROM board_columns WHERE NOT EXISTS (SELECT 1 FROM board_column_statuses m WHERE m.column_id = board_columns.id)')
        .run();
    });
  }

  // ---- boards ----

  /** Two queries for all boards of a project: the boards, then every column with its statuses. */
  listBoards(projectId: number): BoardDef[] {
    const boards = (
      this.db
        .prepare(
          `SELECT id, project_id AS projectId, name, kind, position, filter, cleared_at AS clearedAt
           FROM boards WHERE project_id = ? ORDER BY position, id`,
        )
        .all(projectId) as any[]
    ).map((b): BoardDef => ({ ...b, filter: JSON.parse(b.filter), columns: [] }));
    const byId = new Map(boards.map((b) => [b.id, b]));
    const rows = this.db
      .prepare(
        `SELECT c.id, c.board_id AS boardId, c.name, c.position, c.wip_limit AS wipLimit, m.status_id AS statusId
         FROM board_columns c JOIN boards b ON b.id = c.board_id
         LEFT JOIN board_column_statuses m ON m.column_id = c.id LEFT JOIN statuses s ON s.id = m.status_id
         WHERE b.project_id = ? ORDER BY c.position, c.id, s.position, s.id`,
      )
      .all(projectId) as any[];
    const columns = new Map<number, BoardColumn>();
    for (const { boardId, statusId, ...c } of rows) {
      if (!columns.has(c.id)) {
        const column: BoardColumn = { ...c, statusIds: [] };
        columns.set(c.id, column);
        byId.get(boardId)!.columns.push(column);
      }
      if (statusId != null) columns.get(c.id)!.statusIds.push(statusId);
    }
    return boards;
  }

  createBoard(projectId: number, name: string, kind: BoardKind): number {
    return this.transaction(() => {
      const { n } = this.db.prepare('SELECT COALESCE(MAX(position) + 1, 0) AS n FROM boards WHERE project_id = ?').get(projectId) as { n: number };
      const id = this.insert('boards', { projectId, name, kind, position: n });
      this.saveColumns(id, templateColumns(kind, this.listStatuses(projectId)));
      return id;
    });
  }

  /** Replaces the board's config. Columns with an `id` are kept (the route checks they belong to this board); the rest are new. */
  updateBoard(id: number, data: { name: string; columns: (ColumnInput & { id?: number })[]; filter: BoardFilter }): void {
    this.transaction(() => {
      this.update('boards', id, { name: data.name, filter: JSON.stringify(data.filter) });
      this.saveColumns(id, data.columns);
    });
  }

  private saveColumns(boardId: number, columns: (ColumnInput & { id?: number })[]): void {
    const kept = columns.map((c) => c.id).filter((id): id is number => id != null);
    this.db.prepare('DELETE FROM board_column_statuses WHERE board_id = ?').run(boardId);
    this.db
      .prepare(`DELETE FROM board_columns WHERE board_id = ? AND id NOT IN (SELECT value FROM json_each(?))`)
      .run(boardId, JSON.stringify(kept));
    const map = this.db.prepare('INSERT INTO board_column_statuses (column_id, status_id, board_id) VALUES (?, ?, ?)');
    columns.forEach(({ id, name, wipLimit, statusIds }, position) => {
      const columnId = id ?? this.insert('board_columns', { boardId, name, position, wipLimit });
      if (id != null) this.update('board_columns', id, { name, position, wipLimit });
      for (const statusId of statusIds) map.run(columnId, statusId, boardId);
    });
  }

  clearBoard(id: number, at = now()): void {
    this.update('boards', id, { clearedAt: at });
  }

  deleteBoard(id: number): void {
    this.db.prepare('DELETE FROM boards WHERE id = ?').run(id);
  }

  // ---- items ----

  /** In rank order. A limit of -1 means all items. */
  listItems(projectId: number, limit = -1, offset = 0): Item[] {
    return this.db
      .prepare(`SELECT ${ITEM} FROM items WHERE project_id = ? ORDER BY rank, id LIMIT ? OFFSET ?`)
      .all(projectId, limit, offset)
      .map(toItem);
  }

  /**
   * Items in the projects this user can see. Every word of `q` must appear in the key, title, description or acceptance
   * criteria; the other filters match whole names. An exact key comes first, archived projects and done items last.
   */
  searchItems(
    user: User,
    filter: { q?: string; label?: string; status?: string; assignee?: string },
    limit: number,
    offset: number,
  ): { items: SearchResult[]; total: number } {
    const fold = (s?: string) => s?.toLowerCase() || null;
    const q = fold(filter.q);
    const params = {
      q,
      words: JSON.stringify(q?.split(/\s+/) ?? []),
      label: fold(filter.label),
      status: fold(filter.status),
      assignee: fold(filter.assignee),
      projects: this.visibleProjects(user),
    };
    const where = `WHERE items.project_id IN (SELECT value FROM json_each(@projects))
      AND (@status IS NULL OR (SELECT fold(s.name) FROM statuses s WHERE s.id = items.status_id) = @status)
      AND (@assignee IS NULL OR fold(items.assignee_name) = @assignee)
      AND (@label IS NULL OR EXISTS (SELECT 1 FROM item_labels il JOIN labels l ON l.id = il.label_id
        WHERE il.item_id = items.id AND fold(l.name) = @label))
      AND NOT EXISTS (SELECT 1 FROM json_each(@words) w WHERE instr(
        fold(${ITEM_KEY} || char(10) || items.title || char(10) || items.description || char(10) || items.acceptance_criteria), w.value) = 0)`;
    const { total } = this.db.prepare(`SELECT COUNT(*) AS total FROM items ${where}`).get(params) as { total: number };
    const rows = this.db
      .prepare(
        `SELECT ${ITEM}, ${ITEM_KEY} AS key, ${ITEM_ARCHIVED} AS projectArchived,
           (SELECT p.name FROM projects p WHERE p.id = items.project_id) AS projectName,
           (SELECT s.name FROM statuses s WHERE s.id = items.status_id) AS statusName,
           (SELECT json_group_array(name) FROM (SELECT l.name FROM item_labels il JOIN labels l ON l.id = il.label_id
             WHERE il.item_id = items.id ORDER BY lower(l.name))) AS labels
         FROM items ${where}
         ORDER BY fold(${ITEM_KEY}) IS @q DESC, ${ITEM_ARCHIVED},
           (SELECT s.category = 'done' FROM statuses s WHERE s.id = items.status_id), items.updated_at DESC, items.id DESC
         LIMIT @limit OFFSET @offset`,
      )
      .all({ ...params, limit, offset }) as any[];
    return { items: rows.map((r) => ({ ...toItem(r), labels: JSON.parse(r.labels), projectArchived: !!r.projectArchived }) as SearchResult), total };
  }

  searchOptions(user: User): SearchOptions {
    const names = (column: string, table: string) =>
      this.db
        .prepare(
          `SELECT MIN(${column}) FROM ${table} WHERE ${column} IS NOT NULL AND project_id IN (SELECT value FROM json_each(?))
           GROUP BY fold(${column}) ORDER BY fold(${column})`,
        )
        .pluck()
        .all(this.visibleProjects(user)) as string[];
    return { labels: names('name', 'labels'), statuses: names('name', 'statuses'), assignees: names('assignee_name', 'items') };
  }

  private visibleProjects(user: User): string {
    return JSON.stringify(this.listProjects(user).map((p) => p.id));
  }

  getItem(id: number): Item | undefined {
    const row = this.db.prepare(`SELECT ${ITEM} FROM items WHERE id = ?`).get(id);
    return row ? toItem(row) : undefined;
  }

  /** New items take the next number in the project and go to the bottom of the ranking. */
  createItem(projectId: number, data: ItemInput & { title: string }, createdBy?: number, labels?: string[]): number {
    return this.transaction(() => {
      const { n } = this.db.prepare('SELECT next_number AS n FROM projects WHERE id = ?').get(projectId) as { n: number };
      this.db.prepare('UPDATE projects SET next_number = ? WHERE id = ?').run(n + 1, projectId);
      const { r } = this.db
        .prepare('SELECT COALESCE(MAX(rank), -1) + 1 AS r FROM items WHERE project_id = ?')
        .get(projectId) as { r: number };
      const at = now();
      const statusId = data.statusId ?? this.listStatuses(projectId).find((s) => s.category === 'todo')!.id;
      const id = this.insert('items', { ...data, statusId, projectId, number: n, rank: r, createdBy, createdAt: at, updatedAt: at });
      this.recordEvent(id, createdBy ?? null, at, 'created', null, this.statusValue(statusId));
      if (labels) this.setItemLabels(projectId, id, labels);
      this.saveEvent(projectId, 'item.created', { item: this.getItem(id) });
      if (data.storyId != null) this.syncStory(data.storyId, createdBy ?? null);
      return id;
    });
  }

  /** Writes only the fields that differ and records a history event for each tracked one. A no-op patch changes nothing. */
  updateItem(id: number, patch: ItemInput, userId: number | null, labels?: string[]): void {
    this.transaction(() => {
      const old = this.getItem(id)!;
      if (labels) this.setItemLabels(old.projectId, id, labels);
      const relabeled = !!labels && this.getItem(id)!.labelIds.join() !== old.labelIds.join();
      const changed = (Object.keys(patch) as (keyof ItemInput)[]).filter((k) => patch[k] !== undefined && !same(patch[k], old[k]));
      if (!changed.length) {
        if (relabeled) this.saveEvent(old.projectId, 'item.updated', { item: this.getItem(id) });
        return;
      }
      const next = { ...old, ...patch };
      const at = now();
      const event = (field: EventField, value: (i: Item) => EventValue | null) => this.recordEvent(id, userId, at, field, value(old), value(next));
      if (changed.includes('statusId')) event('status', (i) => this.statusValue(i.statusId));
      if (changed.includes('assigneeId') || changed.includes('assigneeName'))
        event('assignee', (i) => (i.assigneeName ? { ...(i.assigneeId != null && { id: i.assigneeId }), text: i.assigneeName } : null));
      if (changed.includes('releaseId'))
        event('release', (i) => (i.releaseId == null ? null : { id: i.releaseId, text: this.getRelease(i.releaseId)?.name ?? '' }));
      if (changed.includes('moscow')) event('moscow', (i) => (i.moscow ? { text: MOSCOW_LABEL[i.moscow] } : null));
      if (changed.includes('effort')) event('size', (i) => (i.effort == null ? null : { text: sizeOf(i.effort)!.name, points: i.effort }));
      if (changed.includes('title')) event('title', (i) => ({ text: i.title }));
      if (changed.includes('storyId')) event('story', (i) => (i.storyId == null ? null : { id: i.storyId, text: this.getItem(i.storyId)!.title }));
      this.update('items', id, { ...Object.fromEntries(changed.map((k) => [k, patch[k]])), updatedAt: at });
      this.saveEvent(old.projectId, 'item.updated', { item: this.getItem(id) });
      if (changed.includes('storyId') || changed.includes('statusId'))
        for (const storyId of new Set([old.storyId, next.storyId])) if (storyId != null) this.syncStory(storyId, userId);
    });
  }

  hasTasks(storyId: number): boolean {
    return !!this.db.prepare('SELECT 1 FROM items WHERE story_id = ?').get(storyId);
  }

  /** Gives a story with tasks the status category its tasks add up to. A story already in that category keeps its status. */
  private syncStory(id: number, userId: number | null): void {
    const categories = this.db
      .prepare('SELECT DISTINCT s.category FROM items i JOIN statuses s ON s.id = i.status_id WHERE i.story_id = ?')
      .pluck()
      .all(id) as Status['category'][];
    if (!categories.length) return;
    const category = categories.length === 1 ? categories[0] : 'in_progress';
    const story = this.getItem(id)!;
    if (story.category === category) return;
    this.updateItem(id, { statusId: this.listStatuses(story.projectId).find((s) => s.category === category)!.id }, userId);
  }

  /** Puts imported tasks in their stories, skipping links that do not go from a task or bug to a story. Imported history already covers these links, so no events. */
  linkStories(projectId: number, links: { taskId: number; storyId: number }[], userId: number): void {
    const link = this.db.prepare(
      `UPDATE items SET story_id = @storyId WHERE id = @taskId AND type <> 'story'
       AND EXISTS (SELECT 1 FROM items WHERE id = @storyId AND type = 'story')`,
    );
    for (const l of links) link.run(l);
    this.syncStories(projectId, userId);
  }

  private syncStories(projectId: number, userId: number): void {
    const ids = this.db.prepare('SELECT DISTINCT story_id FROM items WHERE project_id = ? AND story_id IS NOT NULL').pluck().all(projectId) as number[];
    for (const id of ids) this.syncStory(id, userId);
  }

  private statusValue(statusId: number): EventValue {
    const s = this.getStatus(statusId)!;
    return { id: s.id, text: s.name, category: s.category };
  }

  private recordEvent(itemId: number, userId: number | null, at: string, field: EventField, oldValue: EventValue | null, newValue: EventValue | null): void {
    this.insert('item_events', {
      itemId,
      userId,
      at,
      field,
      oldValue: oldValue && JSON.stringify(oldValue),
      newValue: newValue && JSON.stringify(newValue),
    });
  }

  // ---- comments ----

  /** Oldest first. */
  listComments(itemId: number): Comment[] {
    return this.db.prepare(`${COMMENTS} WHERE c.item_id = ? ORDER BY c.created_at, c.id`).all(itemId) as Comment[];
  }

  listProjectComments(projectId: number): Comment[] {
    return this.db
      .prepare(`${COMMENTS} WHERE c.item_id IN (SELECT id FROM items WHERE project_id = ?) ORDER BY c.created_at, c.id`)
      .all(projectId) as Comment[];
  }

  /** Import only: adds comments with their original dates, and replaces the item's history with the given events. */
  importHistory(
    itemId: number,
    comments: Pick<Comment, 'userId' | 'body' | 'createdAt' | 'editedAt'>[],
    events: Pick<ItemEvent, 'userId' | 'at' | 'field' | 'oldValue' | 'newValue'>[],
  ): void {
    for (const c of comments) this.insert('comments', { itemId, ...c });
    if (!events.length) return;
    this.db.prepare('DELETE FROM item_events WHERE item_id = ?').run(itemId);
    for (const e of events) this.recordEvent(itemId, e.userId, e.at, e.field, e.oldValue, e.newValue);
  }

  getComment(id: number): Comment | undefined {
    const row = this.db.prepare('SELECT item_id AS itemId FROM comments WHERE id = ?').get(id) as { itemId: number } | undefined;
    return row && this.listComments(row.itemId).find((c) => c.id === id);
  }

  createComment(itemId: number, userId: number, body: string): number {
    return this.transaction(() => {
      const id = this.insert('comments', { itemId, userId, body, createdAt: now() });
      const item = this.getItem(itemId)!;
      this.saveEvent(item.projectId, 'comment.added', { item, comment: this.getComment(id) });
      return id;
    });
  }

  updateComment(id: number, body: string): void {
    this.update('comments', id, { body, editedAt: now() });
  }

  deleteComment(id: number): void {
    this.db.prepare('DELETE FROM comments WHERE id = ?').run(id);
  }

  /** Tells the assignee that `actorId` gave them the item. */
  notifyAssigned(itemId: number, actorId: number): void {
    this.notify(itemId, actorId, [this.getItem(itemId)!.assigneeId]);
  }

  /** Tells the item's creator, its assignee and everyone who commented on it. */
  notifyComment(itemId: number, actorId: number, commentId: number): void {
    const people = this.db
      .prepare(
        `SELECT created_by FROM items WHERE id = @itemId UNION SELECT assignee_id FROM items WHERE id = @itemId
         UNION SELECT user_id FROM comments WHERE item_id = @itemId`,
      )
      .pluck()
      .all({ itemId }) as (number | null)[];
    this.notify(itemId, actorId, people, commentId);
  }

  /** Leaves out projects the user can no longer see. */
  listNotifications(user: User): NotificationList {
    const from = `FROM notifications n JOIN items i ON i.id = n.item_id JOIN projects p ON p.id = i.project_id LEFT JOIN users a ON a.id = n.actor_id
      WHERE n.user_id = @uid AND p.id IN (SELECT value FROM json_each(@projects))`;
    const params = { uid: user.id, projects: this.visibleProjects(user) };
    const rows = this.db
      .prepare(
        `SELECT n.id, CASE WHEN n.comment_id IS NULL THEN 'assigned' ELSE 'comment' END AS kind, a.display_name AS actorName, p.id AS projectId,
           i.id AS itemId, p.key || '-' || i.number AS itemKey, i.title AS itemTitle, n.created_at AS createdAt, n.read_at IS NOT NULL AS read
         ${from} ORDER BY n.id DESC LIMIT 50`,
      )
      .all(params) as any[];
    return {
      unread: this.db.prepare(`SELECT count(*) ${from} AND n.read_at IS NULL`).pluck().get(params) as number,
      notifications: rows.map((r) => ({ ...r, read: !!r.read })),
    };
  }

  /** Reads everything about the item at once, because opening it shows all of it. */
  readNotifications(userId: number, itemId: number): void {
    this.db.prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND item_id = ? AND read_at IS NULL').run(now(), userId, itemId);
  }

  /** Skips the person who did it, disabled accounts and people who cannot see the project (any more). */
  private notify(itemId: number, actorId: number, userIds: (number | null)[], commentId?: number): void {
    const { projectId } = this.getItem(itemId)!;
    for (const userId of userIds) {
      if (userId == null || userId === actorId) continue;
      const user = this.getUser(userId);
      if (!user || user.disabled || !this.getProject(user, projectId)) continue;
      this.insert('notifications', { userId, actorId, itemId, commentId, createdAt: now() });
    }
  }

  listAttachments(itemId: number): Attachment[] {
    return this.db
      .prepare(
        `SELECT a.id, a.item_id AS itemId, a.user_id AS userId, u.display_name AS userName, a.name, length(a.data) AS size, a.created_at AS createdAt
         FROM attachments a LEFT JOIN users u ON u.id = a.user_id WHERE a.item_id = ? ORDER BY a.id`,
      )
      .all(itemId) as Attachment[];
  }

  /** The size of all files in all projects together. */
  attachmentBytes(): number {
    return this.db.prepare('SELECT COALESCE(SUM(length(data)), 0) FROM attachments').pluck().get() as number;
  }

  createAttachment(itemId: number, userId: number, name: string, data: Buffer): number {
    return this.insert('attachments', { itemId, userId, name, createdAt: now(), data });
  }

  attachmentData(id: number): Buffer {
    return this.db.prepare('SELECT data FROM attachments WHERE id = ?').pluck().get(id) as Buffer;
  }

  deleteAttachment(id: number): void {
    this.db.prepare('DELETE FROM attachments WHERE id = ?').run(id);
  }

  /** History for the burndown: of the items now in the release or ever moved in or out of it, and of the tasks those stories have or had. */
  listReleaseEvents(releaseId: number): ItemEvent[] {
    return (
      this.db
        .prepare(
          `WITH planned AS (
             SELECT id FROM items WHERE release_id = @r
             UNION SELECT item_id FROM item_events WHERE field = 'release'
               AND (json_extract(old_value, '$.id') = @r OR json_extract(new_value, '$.id') = @r))
           SELECT id, item_id AS itemId, user_id AS userId, NULL AS userName, at, field, old_value AS oldValue, new_value AS newValue
           FROM item_events WHERE field IN ('created', 'status', 'release', 'size', 'story') AND item_id IN (
             SELECT id FROM planned
             UNION SELECT id FROM items WHERE story_id IN planned
             UNION SELECT item_id FROM item_events WHERE field = 'story'
               AND (json_extract(old_value, '$.id') IN planned OR json_extract(new_value, '$.id') IN planned))
           ORDER BY at, id`,
        )
        .all({ r: releaseId }) as any[]
    ).map((e) => ({ ...e, oldValue: json(e.oldValue), newValue: json(e.newValue) }));
  }

  /** Oldest first. */
  listProjectEvents(projectId: number): ItemEvent[] {
    return (
      this.db
        .prepare(
          `SELECT e.id, e.item_id AS itemId, e.user_id AS userId, u.display_name AS userName, e.at, e.field,
                  e.old_value AS oldValue, e.new_value AS newValue
           FROM item_events e LEFT JOIN users u ON u.id = e.user_id
           WHERE e.item_id IN (SELECT id FROM items WHERE project_id = ?) ORDER BY e.at, e.id`,
        )
        .all(projectId) as any[]
    ).map((e) => ({ ...e, oldValue: json(e.oldValue), newValue: json(e.newValue) }));
  }

  /** Newest first. */
  listEvents(itemId: number): ItemEvent[] {
    return (
      this.db
        .prepare(
          `SELECT e.id, e.item_id AS itemId, e.user_id AS userId, u.display_name AS userName, e.at, e.field,
                  e.old_value AS oldValue, e.new_value AS newValue
           FROM item_events e LEFT JOIN users u ON u.id = e.user_id WHERE e.item_id = ? ORDER BY e.at DESC, e.id DESC`,
        )
        .all(itemId) as any[]
    ).map((e) => ({ ...e, oldValue: json(e.oldValue), newValue: json(e.newValue) }));
  }

  /** Deleting a story keeps its tasks. They leave it through the item path, so each gets a history event. */
  deleteItem(id: number, userId: number): void {
    this.transaction(() => {
      const item = this.getItem(id)!;
      const { storyId } = item;
      for (const taskId of this.db.prepare('SELECT id FROM items WHERE story_id = ?').pluck().all(id) as number[])
        this.updateItem(taskId, { storyId: null }, userId);
      this.db.prepare('DELETE FROM items WHERE id = ?').run(id);
      this.saveEvent(item.projectId, 'item.deleted', { item });
      if (storyId != null) this.syncStory(storyId, userId);
    });
  }

  /** Applies a new order. Ids not listed keep their relative order after the listed ones. */
  reorder(projectId: number, itemIds: number[]): void {
    this.transaction(() => {
      const existing = this.listItems(projectId).map((i) => i.id);
      const known = new Set(existing);
      const listed = [...new Set(itemIds)].filter((id) => known.has(id));
      const listedSet = new Set(listed);
      const order = [...listed, ...existing.filter((id) => !listedSet.has(id))];
      const set = this.db.prepare('UPDATE items SET rank = ? WHERE id = ?');
      order.forEach((id, index) => set.run(index, id));
    });
  }

  // ---- labels ----

  listLabels(projectId: number): Label[] {
    return this.db.prepare(`SELECT ${LABEL} FROM labels WHERE project_id = ? ORDER BY lower(name), id`).all(projectId) as Label[];
  }

  getLabel(id: number): Label | undefined {
    return this.db.prepare(`SELECT ${LABEL} FROM labels WHERE id = ?`).get(id) as Label | undefined;
  }

  /** The label with this name (ignoring case), created if missing. */
  labelId(projectId: number, name: string): number {
    return this.findLabel(projectId, name)?.id ?? this.insert('labels', { projectId, name });
  }

  private findLabel(projectId: number, name: string): Label | undefined {
    return this.db.prepare(`SELECT ${LABEL} FROM labels WHERE project_id = ? AND lower(name) = lower(?)`).get(projectId, name) as Label | undefined;
  }

  /** Replaces the item's labels; unknown names become new labels. Names must already be trimmed and unique ignoring case. */
  setItemLabels(projectId: number, itemId: number, names: string[]): void {
    this.transaction(() => {
      this.db.prepare('DELETE FROM item_labels WHERE item_id = ?').run(itemId);
      const link = this.db.prepare('INSERT INTO item_labels (item_id, label_id) VALUES (?, ?)');
      for (const name of names) link.run(itemId, this.labelId(projectId, name));
    });
  }

  /** Renaming onto another label's name merges the two: its items move to that label. */
  renameLabel(id: number, name: string): void {
    this.transaction(() => {
      const label = this.getLabel(id)!;
      const other = this.findLabel(label.projectId, name);
      if (!other || other.id === id) return this.update('labels', id, { name });
      this.db.prepare('INSERT OR IGNORE INTO item_labels (item_id, label_id) SELECT item_id, ? FROM item_labels WHERE label_id = ?').run(other.id, id);
      this.db.prepare('DELETE FROM labels WHERE id = ?').run(id);
    });
  }

  deleteLabel(id: number): void {
    this.db.prepare('DELETE FROM labels WHERE id = ?').run(id);
  }

  // ---- dependencies ----

  listDependencies(projectId: number): Dependency[] {
    return this.db
      .prepare(
        `SELECT d.blocker_id AS blockerId, d.blocked_id AS blockedId
         FROM dependencies d JOIN items i ON i.id = d.blocked_id WHERE i.project_id = ?`,
      )
      .all(projectId) as Dependency[];
  }

  addDependency(blockerId: number, blockedId: number): void {
    this.db.prepare('INSERT OR IGNORE INTO dependencies (blocker_id, blocked_id) VALUES (?, ?)').run(blockerId, blockedId);
  }

  removeDependency(blockerId: number, blockedId: number): void {
    this.db.prepare('DELETE FROM dependencies WHERE blocker_id = ? AND blocked_id = ?').run(blockerId, blockedId);
  }

  // ---- aggregate ----

  board(project: Project): Board {
    const items = this.listItems(project.id);
    const releases = this.listReleases(project.id);
    const dependencies = this.listDependencies(project.id);
    return {
      project,
      epics: this.listEpics(project.id),
      releases,
      statuses: this.listStatuses(project.id),
      boards: this.listBoards(project.id),
      labels: this.listLabels(project.id),
      items,
      dependencies,
      members: this.listMembers(project.id),
      issues: computeIssues(items, dependencies, releases),
    };
  }

  /** Writes a complete copy of the database to a new file. */
  async backup(file: string): Promise<void> {
    await this.db.backup(file);
  }
}
