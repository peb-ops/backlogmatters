import express, { type Request, type Router } from 'express';
import { z } from 'zod';
import { MAX_FILE_BYTES, wouldCreateCycle } from '../../../shared/logic';
import type { Access, Item, Project, Status } from '../../../shared/types';
import { HttpError, refuseTokens, requireAccounts, requireAdmin, requireUser } from '../auth';
import type { ItemInput, Store } from '../store';
import { exportCsv, exportJson, importCsv, importJson } from '../transfer';

const text = z.string().max(20000);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable();

const projectFields = z.object({
  name: z.string().trim().min(1).max(100),
  key: z.string().trim().toUpperCase().regex(/^[A-Z][A-Z0-9]{1,5}$/, 'Use 2 to 6 letters or numbers, starting with a letter'),
  description: z.string().max(2000),
});
const projectPatch = projectFields.omit({ key: true }).extend({ archived: z.boolean(), ownerId: z.number().int() }).partial();

const epicFields = z.object({
  title: z.string().trim().min(1).max(200),
  description: text,
  color: z.string().regex(/^#[0-9a-f]{6}$/i),
  done: z.boolean(),
});

const releaseFields = z.object({
  name: z.string().trim().min(1).max(100),
  startDate: date,
  endDate: date,
  capacity: z.number().min(0).max(100000).nullable(),
  status: z.enum(['planned', 'active', 'done']),
});

const itemFields = z.object({
  title: z.string().trim().min(1).max(200),
  type: z.enum(['story', 'task', 'bug']),
  statusId: z.number().int(),
  description: text,
  acceptanceCriteria: text,
  epicId: z.number().int().nullable(),
  releaseId: z.number().int().nullable(),
  storyId: z.number().int().nullable(),
  moscow: z.enum(['must', 'should', 'could', 'wont']).nullable(),
  urgency: z.enum(['wait', 'soon', 'now']).nullable(),
  dueDate: date,
  effort: z.number().positive().max(1000).nullable(),
});

const statusFields = z.object({
  name: z.string().trim().min(1, 'Name is required').max(30, 'Use at most 30 characters'),
  category: z.enum(['todo', 'in_progress', 'done']),
});

const boardName = z.string().trim().min(1, 'Name is required').max(50, 'Use at most 50 characters');
const moscow = z.enum(['must', 'should', 'could', 'wont']);
const boardConfig = z.object({
  name: boardName,
  columns: z
    .array(
      z.object({
        id: z.number().int().optional(),
        name: z.string().trim().min(1, 'Each column needs a name').max(30, 'Use at most 30 characters for a column name'),
        wipLimit: z.number().int().min(1).max(99).nullable(),
        statusIds: z.array(z.number().int()).min(1, 'Each column needs at least one status').max(1000),
      }),
    )
    .min(1, 'A board needs at least one column')
    .max(100),
  filter: z
    .object({
      types: z.array(z.enum(['story', 'task', 'bug'])),
      epicIds: z.array(z.number().int().nullable()),
      assignees: z.array(z.string().max(60).nullable()),
      labelIds: z.array(z.number().int()),
      moscow: z.array(moscow.nullable()),
    })
    .partial()
    .strict(),
});

const webhookUrl = z
  .string()
  .trim()
  .max(2000)
  .refine((s) => URL.canParse(s) && /^https?:$/.test(new URL(s).protocol), 'Enter an address that starts with http:// or https://')
  .refine((s) => !URL.canParse(s) || !(new URL(s).username || new URL(s).password), 'Leave the user name and password out of the address');

const labelName = z.string().trim().min(1, 'Label names need 1 to 30 characters').max(30, 'Label names need 1 to 30 characters');
// Duplicates that differ only in case collapse to the first spelling.
const labelList = z
  .array(labelName)
  .max(100)
  .transform((names) => names.filter((n, i) => names.findIndex((o) => o.toLowerCase() === n.toLowerCase()) === i))
  .refine((names) => names.length <= 10, 'An item can have at most 10 labels');

const paging = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

const nameFilter = z.string().trim().max(100).optional();
const searchQuery = paging.extend({ q: z.string().trim().max(200).optional(), label: nameFilter, status: nameFilter, assignee: nameFilter });

const LEVEL: Record<Access, number> = { viewer: 0, editor: 1, owner: 2 };

function param(req: Request, name = 'id'): number {
  const n = Number(req.params[name]);
  if (!Number.isInteger(n)) throw new HttpError(404, 'Not found');
  return n;
}

/**
 * `r` gets the public routes, served under both /api and /api/v1: keep their paths and response fields compatible.
 * `internal` gets the routes only this app's own client uses; they can change at any time.
 */
export function projectRoutes(r: Router, internal: Router, store: Store, accounts: boolean, filesLimitMb: number): void {
  for (const router of [r, internal]) {
    router.use(requireUser);
    router.use('/projects/:id/members', requireAccounts(accounts));
  }

  // Projects the user cannot see are reported as missing rather than forbidden.
  function project(req: Request, projectId: number | undefined, need: Access = 'viewer'): Project {
    const p = projectId == null ? undefined : store.getProject(req.user!, projectId);
    if (!p) throw new HttpError(404, 'Not found');
    if (LEVEL[p.access] < LEVEL[need]) throw new HttpError(403, 'You do not have permission to do that');
    return p;
  }

  function checkLinks(p: Project, data: { epicId?: number | null; releaseId?: number | null; statusId?: number }): void {
    if (data.statusId != null && store.getStatus(data.statusId)?.projectId !== p.id) throw new HttpError(400, 'Unknown status');
    if (data.epicId != null && store.getEpic(data.epicId)?.projectId !== p.id) throw new HttpError(400, 'That epic is not in this project');
    if (data.releaseId != null && store.getRelease(data.releaseId)?.projectId !== p.id) throw new HttpError(400, 'That release is not in this project');
  }

  /** `item` is the item as saved, if there is one. */
  function checkStory(p: Project, data: Pick<ItemInput, 'storyId' | 'type' | 'statusId'>, item?: Item): void {
    if (item && store.hasTasks(item.id)) {
      if (data.type && data.type !== 'story') throw new HttpError(400, 'This story has tasks. Take them out before changing its type');
      if (data.statusId != null && data.statusId !== item.statusId) throw new HttpError(400, 'The status of this story follows its tasks. Change the tasks instead');
    }
    const { type, storyId } = { type: 'story', storyId: null, ...item, ...data };
    if (storyId == null) return;
    if (type === 'story') throw new HttpError(400, 'A story cannot belong to another story');
    const story = store.getItem(storyId);
    if (story?.projectId !== p.id || story.type !== 'story' || story.id === item?.id) throw new HttpError(400, 'That story is not in this project');
  }

  // Accounts on: a user with access, by id. Accounts off: free text. Null clears both; absent leaves them alone.
  function assignee(p: Project, body: unknown): ItemInput {
    if (!accounts) {
      if ((body as any)?.assigneeId !== undefined) throw new HttpError(400, 'Type a name to assign while sign-in is off');
      const { assigneeName } = z.object({ assigneeName: z.string().trim().min(1).max(60).nullable().optional() }).parse(body);
      return assigneeName === undefined ? {} : { assigneeId: null, assigneeName };
    }
    const { assigneeId } = z.object({ assigneeId: z.number().int().nullable().optional() }).parse(body);
    if (assigneeId === undefined) return {};
    if (assigneeId === null) return { assigneeId: null, assigneeName: null };
    const user = store.getUser(assigneeId);
    if (!user || !store.hasAccess(p.id, user.id)) throw new HttpError(400, 'That person has no access to this project');
    return { assigneeId, assigneeName: user.displayName };
  }

  // ---- notifications ----

  internal.use('/notifications', requireAccounts(accounts));
  internal.get('/notifications', (req, res) => res.json(store.listNotifications(req.user!)));
  internal.post('/notifications/read', (req, res) => {
    const { itemId } = z.object({ itemId: z.number().int() }).parse(req.body);
    store.readNotifications(req.user!.id, itemId);
    res.status(204).end();
  });

  // ---- projects ----

  r.get('/projects',(req, res) => res.json(store.listProjects(req.user!)));

  r.post('/projects', (req, res) => {
    if (req.user!.role === 'viewer') throw new HttpError(403, 'You do not have permission to do that');
    const data = projectFields.partial({ description: true }).parse(req.body);
    if (store.keyTaken(data.key)) throw new HttpError(409, `The key ${data.key} is already used by another project`);
    const id = store.createProject({ ...data, ownerId: req.user!.id });
    res.status(201).json(store.getProject(req.user!, id));
  });

  r.get('/projects/:id', (req, res) => res.json(project(req, param(req))));

  // Everything in a project except its items, which are paged below.
  r.get('/projects/:id/epics', (req, res) => res.json(store.listEpics(project(req, param(req)).id)));
  r.get('/projects/:id/releases', (req, res) => res.json(store.listReleases(project(req, param(req)).id)));
  r.get('/projects/:id/statuses', (req, res) => res.json(store.listStatuses(project(req, param(req)).id)));
  r.get('/projects/:id/labels', (req, res) => res.json(store.listLabels(project(req, param(req)).id)));
  r.get('/projects/:id/dependencies', (req, res) => res.json(store.listDependencies(project(req, param(req)).id)));
  r.get('/projects/:id/members', (req, res) => res.json(store.listMembers(project(req, param(req)).id)));

  internal.get('/projects/:id/board', (req, res) => res.json(store.board(project(req, param(req)))));

  r.patch('/projects/:id', (req, res) => {
    const p = project(req, param(req), 'owner');
    const patch = projectPatch.parse(req.body);
    if (patch.ownerId != null) {
      const owner = store.getUser(patch.ownerId);
      if (!owner || owner.disabled || owner.role === 'viewer') throw new HttpError(400, 'The new owner must be an active manager or administrator');
    }
    store.updateProject(p.id, patch);
    res.json(store.getProject(req.user!, p.id) ?? null);
  });

  r.delete('/projects/:id', (req, res) => {
    store.deleteProject(project(req, param(req), 'owner').id);
    res.status(204).end();
  });

  internal.put('/projects/:id/members/:userId', (req, res) => {
    const p = project(req, param(req), 'owner');
    const { role } = z.object({ role: z.enum(['editor', 'viewer']) }).parse(req.body);
    const user = store.getUser(param(req, 'userId'));
    if (!user || user.disabled) throw new HttpError(404, 'User not found');
    if (user.id === p.ownerId) throw new HttpError(400, 'The owner already has full access');
    store.setMember(p.id, user.id, role);
    res.status(204).end();
  });

  internal.delete('/projects/:id/members/:userId', (req, res) => {
    store.removeMember(project(req, param(req), 'owner').id, param(req, 'userId'));
    res.status(204).end();
  });

  // ---- statuses ----

  // Rules that span all of a project's statuses: unique names and at least one status per category.
  function checkStatuses(statuses: Pick<Status, 'id' | 'name' | 'category'>[]): void {
    const names = new Set(statuses.map((s) => s.name.toLowerCase()));
    if (names.size < statuses.length) throw new HttpError(400, 'A status with that name already exists');
    if (!(['todo', 'in_progress', 'done'] as const).every((c) => statuses.some((s) => s.category === c)))
      throw new HttpError(400, 'Each category needs at least one status (To do, In progress, Done)');
  }

  function projectStatus(req: Request): { p: Project; status: Status; all: Status[] } {
    const p = project(req, param(req), 'editor');
    const all = store.listStatuses(p.id);
    const status = all.find((s) => s.id === param(req, 'statusId'));
    if (!status) throw new HttpError(404, 'Not found');
    return { p, status, all };
  }

  r.post('/projects/:id/statuses', (req, res) => {
    const p = project(req, param(req), 'editor');
    const data = statusFields.parse(req.body);
    checkStatuses([...store.listStatuses(p.id), { id: 0, ...data }]);
    res.status(201).json(store.getStatus(store.createStatus(p.id, data)));
  });

  // Registered before the :statusId routes so "order" is not taken for an id.
  r.put('/projects/:id/statuses/order', (req, res) => {
    const p = project(req, param(req), 'editor');
    const { ids } = z.object({ ids: z.array(z.number().int()).max(1000) }).parse(req.body);
    const existing = store.listStatuses(p.id).map((s) => s.id);
    if (ids.length !== existing.length || new Set(ids).size !== ids.length || !ids.every((id) => existing.includes(id)))
      throw new HttpError(400, 'The order must list every status of the project once');
    store.reorderStatuses(ids);
    res.status(204).end();
  });

  r.patch('/projects/:id/statuses/:statusId', (req, res) => {
    const { status, all } = projectStatus(req);
    const data = statusFields.partial().parse(req.body);
    checkStatuses(all.map((s) => (s.id === status.id ? { ...s, ...data } : s)));
    store.updateStatus(status.id, data, req.user!.id);
    res.json(store.getStatus(status.id));
  });

  r.delete('/projects/:id/statuses/:statusId', (req, res) => {
    const { status, all } = projectStatus(req);
    const rest = all.filter((s) => s.id !== status.id);
    checkStatuses(rest);
    let moveTo: number | undefined;
    if (store.countItemsWithStatus(status.id) > 0) {
      moveTo = Number(req.query.moveTo);
      if (!req.query.moveTo) throw new HttpError(400, 'Choose where its items go');
      if (!rest.some((s) => s.id === moveTo)) throw new HttpError(400, 'Unknown status');
    }
    store.deleteStatus(status.id, moveTo, req.user!.id);
    res.status(204).end();
  });

  // ---- boards ----

  function projectBoard(req: Request) {
    const p = project(req, param(req), 'editor');
    const board = store.listBoards(p.id).find((b) => b.id === param(req, 'boardId'));
    if (!board) throw new HttpError(404, 'Not found');
    return { p, board };
  }

  internal.post('/projects/:id/boards', (req, res) => {
    const p = project(req, param(req), 'editor');
    const { name, kind } = z.object({ name: boardName, kind: z.enum(['scrum', 'kanban']) }).parse(req.body);
    const id = store.createBoard(p.id, name, kind);
    res.status(201).json(store.listBoards(p.id).find((b) => b.id === id));
  });

  internal.put('/projects/:id/boards/:boardId', (req, res) => {
    const { p, board } = projectBoard(req);
    const data = boardConfig.parse(req.body);
    const statusIds = data.columns.flatMap((c) => c.statusIds);
    const known = new Set(store.listStatuses(p.id).map((s) => s.id));
    if (!statusIds.every((id) => known.has(id))) throw new HttpError(400, 'Unknown status');
    if (new Set(statusIds).size !== statusIds.length) throw new HttpError(400, 'Each status can be in only one column');
    const ownColumns = new Set(board.columns.map((c) => c.id));
    const columnIds = data.columns.map((c) => c.id).filter((id) => id != null);
    if (!columnIds.every((id) => ownColumns.has(id!)) || new Set(columnIds).size !== columnIds.length) throw new HttpError(400, 'Unknown column');
    store.updateBoard(board.id, data);
    res.json(store.listBoards(p.id).find((b) => b.id === board.id));
  });

  internal.post('/projects/:id/boards/:boardId/clear', (req, res) => {
    const { board } = projectBoard(req);
    if (board.kind !== 'kanban') throw new HttpError(400, 'Only Kanban boards can be cleared');
    store.clearBoard(board.id);
    res.status(204).end();
  });

  internal.delete('/projects/:id/boards/:boardId', (req, res) => {
    store.deleteBoard(projectBoard(req).board.id);
    res.status(204).end();
  });

  // ---- labels ----

  function projectLabel(req: Request) {
    const p = project(req, param(req), 'editor');
    const label = store.getLabel(param(req, 'labelId'));
    if (label?.projectId !== p.id) throw new HttpError(404, 'Not found');
    return label;
  }

  r.patch('/projects/:id/labels/:labelId', (req, res) => {
    const label = projectLabel(req);
    const { name } = z.object({ name: labelName }).parse(req.body);
    store.renameLabel(label.id, name);
    res.status(204).end();
  });

  r.delete('/projects/:id/labels/:labelId', (req, res) => {
    store.deleteLabel(projectLabel(req).id);
    res.status(204).end();
  });

  // ---- epics ----

  r.post('/projects/:id/epics', (req, res) => {
    const p = project(req, param(req), 'editor');
    const data = epicFields.partial().required({ title: true }).parse(req.body);
    res.status(201).json(store.getEpic(store.createEpic(p.id, data)));
  });

  r.patch('/epics/:id', (req, res) => {
    const epic = store.getEpic(param(req));
    project(req, epic?.projectId, 'editor');
    store.updateEpic(epic!.id, epicFields.partial().parse(req.body));
    res.json(store.getEpic(epic!.id));
  });

  r.delete('/epics/:id', (req, res) => {
    const epic = store.getEpic(param(req));
    project(req, epic?.projectId, 'editor');
    store.deleteEpic(epic!.id);
    res.status(204).end();
  });

  // ---- releases ----

  function checkOneActive(projectId: number, releaseId: number | null, status: string | undefined): void {
    const active = store.activeRelease(projectId);
    if (status === 'active' && active && active.id !== releaseId) throw new HttpError(400, 'Complete the active sprint first');
  }

  // History the burndown needs: every item now in the release or ever moved in or out of it.
  r.get('/projects/:id/releases/:releaseId/history', (req, res) =>
    res.json(store.listReleaseEvents(projectRelease(req, 'viewer').release.id)),
  );

  function projectRelease(req: Request, need: Access = 'editor') {
    const p = project(req, param(req), need);
    const release = store.getRelease(param(req, 'releaseId'));
    if (release?.projectId !== p.id) throw new HttpError(404, 'Not found');
    return { p, release };
  }

  r.post('/projects/:id/releases/:releaseId/start', (req, res) => {
    const { p, release } = projectRelease(req);
    if (release.status !== 'planned') throw new HttpError(400, 'Only a planned release can be started');
    checkOneActive(p.id, release.id, 'active');
    store.startRelease(release.id);
    res.json(store.getRelease(release.id));
  });

  r.post('/projects/:id/releases/:releaseId/complete', (req, res) => {
    const { p, release } = projectRelease(req);
    if (release.status !== 'active') throw new HttpError(400, 'Only the active sprint can be completed');
    const { moveTo } = z.object({ moveTo: z.number().int().nullable() }).parse(req.body);
    if (moveTo != null) {
      const target = store.getRelease(moveTo);
      if (target?.projectId !== p.id || target.status !== 'planned') throw new HttpError(400, 'Move the open items to a planned release or the backlog');
    }
    const moved = store.completeRelease(release.id, moveTo, req.user!.id);
    res.json({ moved });
  });

  r.post('/projects/:id/releases', (req, res) => {
    const p = project(req, param(req), 'editor');
    const data = releaseFields.partial().required({ name: true }).parse(req.body);
    checkOneActive(p.id, null, data.status);
    res.status(201).json(store.getRelease(store.createRelease(p.id, data)));
  });

  r.patch('/releases/:id', (req, res) => {
    const release = store.getRelease(param(req));
    project(req, release?.projectId, 'editor');
    const patch = releaseFields.partial().parse(req.body);
    checkOneActive(release!.projectId, release!.id, patch.status);
    store.updateRelease(release!.id, patch);
    res.json(store.getRelease(release!.id));
  });

  r.delete('/releases/:id', (req, res) => {
    const release = store.getRelease(param(req));
    project(req, release?.projectId, 'editor');
    store.deleteRelease(release!.id, req.user!.id);
    res.status(204).end();
  });

  // ---- items ----

  r.get('/projects/:id/items', (req, res) => {
    const p = project(req, param(req));
    const { limit, offset } = paging.parse(req.query);
    res.json({ items: store.listItems(p.id, limit, offset), total: p.itemCount, limit, offset });
  });

  r.get('/search', (req, res) => {
    const { limit, offset, ...filter } = searchQuery.parse(req.query);
    res.json({ ...store.searchItems(req.user!, filter, limit, offset), limit, offset });
  });
  internal.get('/search-options', (req, res) => res.json(store.searchOptions(req.user!)));

  r.get('/items/:id', (req, res) => {
    const item = store.getItem(param(req));
    project(req, item?.projectId);
    res.json(item);
  });

  r.post('/projects/:id/items', (req, res) => {
    const p = project(req, param(req), 'editor');
    const data = itemFields.partial().required({ title: true }).parse(req.body);
    if (data.storyId != null) data.type ??= 'task';
    checkLinks(p, data);
    checkStory(p, data);
    const { labels } = z.object({ labels: labelList.optional() }).parse(req.body);
    const extra = assignee(p, req.body);
    const id = store.transaction(() => {
      const made = store.createItem(p.id, { ...data, ...extra }, req.user!.id, labels);
      store.notifyAssigned(made, req.user!.id);
      return made;
    });
    res.status(201).json(store.getItem(id));
  });

  r.patch('/items/:id', (req, res) => {
    const item = store.getItem(param(req));
    const p = project(req, item?.projectId, 'editor');
    const patch = itemFields.partial().parse(req.body);
    checkLinks(p, patch);
    checkStory(p, patch, item);
    const { labels } = z.object({ labels: labelList.optional() }).parse(req.body);
    const extra = assignee(p, req.body);
    store.transaction(() => {
      store.updateItem(item!.id, { ...patch, ...extra }, req.user!.id, labels);
      if (extra.assigneeId != null && extra.assigneeId !== item!.assigneeId) store.notifyAssigned(item!.id, req.user!.id);
    });
    res.json(store.getItem(item!.id));
  });

  function projectItem(req: Request, need: Access = 'viewer') {
    const p = project(req, param(req), need);
    const item = store.getItem(param(req, 'itemId'));
    if (item?.projectId !== p.id) throw new HttpError(404, 'Not found');
    return { p, item };
  }

  r.get('/projects/:id/items/:itemId/activity', (req, res) => res.json(store.listEvents(projectItem(req).item.id)));

  // ---- comments ----
  const commentBody = z.object({
    body: z.string().trim().min(1, 'Write something first').max(5000, 'A comment can be at most 5000 characters'),
  });

  function itemComment(req: Request) {
    const { p, item } = projectItem(req);
    const comment = store.getComment(param(req, 'commentId'));
    if (comment?.itemId !== item.id) throw new HttpError(404, 'Not found');
    return { p, comment };
  }

  r.get('/projects/:id/items/:itemId/comments', (req, res) => res.json(store.listComments(projectItem(req).item.id)));

  r.post('/projects/:id/items/:itemId/comments', (req, res) => {
    const { item } = projectItem(req, 'editor');
    const { body } = commentBody.parse(req.body);
    const id = store.transaction(() => {
      const made = store.createComment(item.id, req.user!.id, body);
      store.notifyComment(item.id, req.user!.id, made);
      return made;
    });
    res.status(201).json(store.getComment(id));
  });

  r.patch('/projects/:id/items/:itemId/comments/:commentId', (req, res) => {
    const { p, comment } = itemComment(req);
    if (comment.userId !== req.user!.id || p.access === 'viewer') throw new HttpError(403, 'Only the author can edit a comment');
    store.updateComment(comment.id, commentBody.parse(req.body).body);
    res.json(store.getComment(comment.id));
  });

  r.delete('/projects/:id/items/:itemId/comments/:commentId', (req, res) => {
    const { p, comment } = itemComment(req);
    const mine = comment.userId === req.user!.id && p.access !== 'viewer';
    if (!mine && p.access !== 'owner') throw new HttpError(403, 'Only the author or the project owner can delete a comment');
    store.deleteComment(comment.id);
    res.status(204).end();
  });

  // ---- attachments ----

  const fileName = z
    .string()
    .transform((name) => name.split(/[\\/]/).pop()!.trim())
    .pipe(
      z
        .string()
        .min(1, 'The file needs a name')
        .max(200, 'Use at most 200 characters')
        .regex(/^\P{Cc}+$/u, 'The file name has characters that are not allowed')
        // They can make "inv<U+202E>fdp.exe" look like "invexe.pdf". Arabic and Hebrew names do not need them.
        .regex(/^[^\u202A-\u202E\u2066-\u2069]+$/, 'The file name has invisible characters that change the direction of the text. Rename the file'),
    );

  function itemAttachment(req: Request, need?: Access) {
    const { item } = projectItem(req, need);
    const attachment = store.listAttachments(item.id).find((a) => a.id === param(req, 'attachmentId'));
    if (!attachment) throw new HttpError(404, 'Not found');
    return attachment;
  }

  r.get('/projects/:id/items/:itemId/attachments', (req, res) => res.json(store.listAttachments(projectItem(req).item.id)));

  r.post(
    '/projects/:id/items/:itemId/attachments',
    // Before the file is read, so nobody can make the server take in files they may not add.
    (req, _res, next) => {
      projectItem(req, 'editor');
      next();
    },
    express.raw({ type: 'application/octet-stream', limit: MAX_FILE_BYTES }),
    (req, res) => {
      const { item } = projectItem(req, 'editor');
      const { name } = z.object({ name: fileName }).parse(req.query);
      if (!Buffer.isBuffer(req.body)) throw new HttpError(400, 'Send the file as the request body, with Content-Type application/octet-stream');
      if (store.attachmentBytes() + req.body.length > filesLimitMb * 1024 * 1024)
        throw new HttpError(413, `There is no room for this file. All files in BacklogMatters together can take ${filesLimitMb} MB. Delete files to make room`);
      const id = store.createAttachment(item.id, req.user!.id, name, req.body);
      res.status(201).json(store.listAttachments(item.id).find((a) => a.id === id));
    },
  );

  r.get('/projects/:id/items/:itemId/attachments/:attachmentId', (req, res) => {
    const { id, name } = itemAttachment(req);
    // Always a download of no particular type, so an uploaded page or image never runs as part of the app.
    // Not res.attachment(): it sends letters such as é in an encoding that browsers have to guess.
    const plain = name.replace(/[^ -~]|["\\%]/g, '_');
    const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    res.set('Content-Disposition', `attachment; filename="${plain}"; filename*=UTF-8''${encoded}`);
    res.type('application/octet-stream').send(store.attachmentData(id));
  });

  r.delete('/projects/:id/items/:itemId/attachments/:attachmentId', (req, res) => {
    store.deleteAttachment(itemAttachment(req, 'editor').id);
    res.status(204).end();
  });

  r.delete('/items/:id', (req, res) => {
    const item = store.getItem(param(req));
    project(req, item?.projectId, 'editor');
    store.deleteItem(item!.id, req.user!.id);
    res.status(204).end();
  });

  r.put('/projects/:id/rank', (req, res) => {
    const p = project(req, param(req), 'editor');
    const { itemIds } = z.object({ itemIds: z.array(z.number().int()).max(100000) }).parse(req.body);
    store.reorder(p.id, itemIds);
    res.status(204).end();
  });

  // ---- dependencies ----

  r.post('/items/:id/dependencies', (req, res) => {
    const blocked = store.getItem(param(req));
    const p = project(req, blocked?.projectId, 'editor');
    const { blockerId } = z.object({ blockerId: z.number().int() }).parse(req.body);
    if (store.getItem(blockerId)?.projectId !== p.id) throw new HttpError(400, 'Both items must be in the same project');
    if (wouldCreateCycle(store.listDependencies(p.id), blockerId, blocked!.id))
      throw new HttpError(400, 'That would make the items block each other in a circle');
    store.addDependency(blockerId, blocked!.id);
    res.status(204).end();
  });

  r.delete('/items/:id/dependencies/:blockerId', (req, res) => {
    const blocked = store.getItem(param(req));
    project(req, blocked?.projectId, 'editor');
    store.removeDependency(param(req, 'blockerId'), blocked!.id);
    res.status(204).end();
  });

  // ---- webhook ----

  // Administrators only, because it makes the server call addresses on its own network. With accounts off the local user is one.
  internal.use('/projects/:id/webhook', refuseTokens, requireAdmin);

  internal.get('/projects/:id/webhook', (req, res) => {
    const p = project(req, param(req));
    const webhook = store.getWebhook(p.id);
    res.json(webhook ? { ...webhook, deliveries: store.listDeliveries(p.id) } : null);
  });

  internal.put('/projects/:id/webhook', (req, res) => {
    const p = project(req, param(req));
    store.setWebhook(p.id, z.object({ url: webhookUrl }).parse(req.body).url);
    res.status(204).end();
  });

  internal.delete('/projects/:id/webhook', (req, res) => {
    store.setWebhook(project(req, param(req)).id, null);
    res.status(204).end();
  });

  // ---- import / export ----

  internal.get('/projects/:id/export', (req, res) => {
    const board = store.board(project(req, param(req)));
    const csv = req.query.format === 'csv';
    res.setHeader('Content-Disposition', `attachment; filename="${board.project.key}-backlog.${csv ? 'csv' : 'json'}"`);
    if (csv) res.type('text/csv').send('﻿' + exportCsv(board));
    else res.json(exportJson(store, board));
  });

  internal.post('/projects/:id/import', (req, res) => {
    const p = project(req, param(req), 'editor');
    const { format, content } = z.object({ format: z.enum(['csv', 'json']), content: z.string() }).parse(req.body);
    res.json((format === 'csv' ? importCsv : importJson)(store, p.id, req.user!.id, content, accounts));
  });
}
