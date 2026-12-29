// MCP server: lets AI assistants work with BacklogMatters through its public API, /api/v1.
// It runs on the assistant's side over stdin and stdout, so nothing here may print to stdout.
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';
import { version } from '../../package.json';
import { SIZES, sizeOf } from '../../shared/logic';
import type { Comment, Dependency, Epic, Item, Label, Member, Project, Release, SearchPage, SearchResult, Status } from '../../shared/types';

const base = (process.env.BM_URL || 'http://127.0.0.1:4780').replace(/\/+$/, '');
/** Needed when sign-in is on. Encoded, so a badly pasted token is refused by the server instead of breaking the request. */
const token = encodeURI(process.env.BM_TOKEN?.trim() ?? '');

async function call<T = void>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${base}/api/v1${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'bm', ...(token && { Authorization: `Bearer ${token}` }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error(
      `BacklogMatters is not running at ${base}. Start it from its own folder with "docker compose up -d", or with BacklogMatters.bat, then try again.`,
    );
  }
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => null);
  if (res.status === 401)
    throw new Error(
      `${token ? 'The access token in BM_TOKEN is wrong, expired or revoked' : `BacklogMatters at ${base} has sign-in switched on, so it needs an access token`}. ` +
        "Create one on your account page in BacklogMatters, set it as BM_TOKEN in the MCP server's environment, then restart the MCP server.",
    );
  if (!res.ok || data === null) throw new Error(data?.error ?? `Unexpected answer from ${base} (${res.status})`);
  return data as T;
}

async function findProject(key: string): Promise<Project> {
  const projects = await call<Project[]>('GET', '/projects');
  const found = projects.find((p) => p.key === key.trim().toUpperCase());
  if (!found) throw new Error(`There is no project ${key}. Projects: ${projects.map((p) => p.key).join(', ') || 'none yet'}`);
  return found;
}

async function findItem(key: string): Promise<SearchResult> {
  const wanted = key.trim().toUpperCase();
  // Search puts an exact key first.
  const [found] = (await call<SearchPage>('GET', `/search?limit=1&q=${encodeURIComponent(wanted)}`)).items;
  if (found?.key !== wanted) throw new Error(`There is no item ${key}. Item keys look like WEB-12; use search_items to find one.`);
  return found;
}

async function allItems(projectId: number): Promise<Item[]> {
  const items: Item[] = [];
  for (;;) {
    const page = await call<{ items: Item[]; total: number }>('GET', `/projects/${projectId}/items?limit=200&offset=${items.length}`);
    items.push(...page.items);
    if (!page.items.length || items.length >= page.total) return items;
  }
}

const progress = (tasks: Item[]) => ({ done: tasks.filter((t) => t.category === 'done').length, total: tasks.length });

type Named = Item & { key: string; statusName: string; labels: string[]; story: string | null };
const brief = (i: Named) => ({
  key: i.key,
  title: i.title,
  type: i.type,
  status: i.statusName,
  priority: i.moscow,
  urgency: i.urgency,
  dueDate: i.dueDate,
  size: sizeOf(i.effort)?.name ?? null,
  assignee: i.assigneeName,
  labels: i.labels,
  epicId: i.epicId,
  story: i.story,
  sprintId: i.releaseId,
});

/** Items found by search have only the id of their story, so its number is looked up. */
async function briefFound(found: SearchResult[]) {
  const ids = [...new Set(found.flatMap((i) => i.storyId ?? []))];
  const number = new Map(await Promise.all(ids.map(async (id) => [id, (await call<Item>('GET', `/items/${id}`)).number] as const)));
  return found.map((i) => brief({ ...i, story: i.storyId == null ? null : `${i.key.split('-')[0]}-${number.get(i.storyId)}` }));
}

const projectKey = z.string().describe('Project key, for example WEB');
const itemKey = z.string().describe('Item key, for example WEB-12');
const date = z.string().describe('YYYY-MM-DD');
const itemFields = {
  type: z.enum(['story', 'task', 'bug']).optional(),
  description: z.string().optional(),
  acceptanceCriteria: z.string().optional(),
  status: z.string().optional().describe('Status name from get_project'),
  priority: z.enum(['must', 'should', 'could', 'wont']).nullable().optional(),
  urgency: z.enum(['wait', 'soon', 'now']).nullable().optional(),
  dueDate: date.nullable().optional(),
  size: z.enum(SIZES.map((s) => s.name)).nullable().optional().describe(SIZES.map((s) => `${s.name}: ${s.about}`).join('. ')),
  assignee: z.string().nullable().optional().describe("The person's name; null unassigns"),
  labels: z.array(z.string()).optional().describe('Replaces all labels of the item. New names become new labels.'),
  epicId: z.number().int().nullable().optional(),
  story: z.string().nullable().optional().describe('Key of the story this task or bug belongs to, for example WEB-12; null takes it out'),
  sprintId: z.number().int().nullable().optional().describe('null puts the item back in the backlog'),
};
type ItemFields = z.infer<z.ZodObject<typeof itemFields>> & { title?: string };

/** With sign-in on, items are assigned to people with access to the project, by id. */
async function findPerson(projectId: number, name: string): Promise<number> {
  const [project, members] = await Promise.all([call<Project>('GET', `/projects/${projectId}`), call<Member[]>('GET', `/projects/${projectId}/members`)]);
  const people = [{ id: project.ownerId, displayName: project.ownerName, username: '' }, ...members];
  const wanted = name.trim().toLowerCase();
  const found = people.filter((p) => wanted && [p.displayName.toLowerCase(), p.username.toLowerCase()].includes(wanted));
  if (found.length === 1) return found[0].id;
  const names = people.map((p) => (p.username ? `${p.displayName} (${p.username})` : p.displayName)).join(', ');
  throw new Error(`${found.length ? `More than one person is called "${name}"; use the username` : `Nobody called "${name}" has access to this project`}. People: ${names}`);
}

/** Translates the tools' field names to the API's. */
async function itemBody(projectId: number, { status, priority, size, assignee, story, sprintId, ...same }: ItemFields) {
  let statusId: number | undefined;
  if (status !== undefined) {
    const statuses = await call<Status[]>('GET', `/projects/${projectId}/statuses`);
    statusId = statuses.find((s) => s.name.toLowerCase() === status.trim().toLowerCase())?.id;
    if (statusId === undefined) throw new Error(`There is no status "${status}". Statuses: ${statuses.map((s) => s.name).join(', ')}`);
  }
  const effort = size && SIZES.find((s) => s.name === size)!.points;
  const storyId = story ? (await findItem(story)).id : (story as null | undefined);
  const person = token ? { assigneeId: assignee == null ? assignee : await findPerson(projectId, assignee) } : { assigneeName: assignee };
  return { ...same, ...person, storyId, statusId, moscow: priority, effort, releaseId: sprintId };
}

const READ = { readOnlyHint: true };
const ADD = { destructiveHint: false };

function createServer(): McpServer {
  const server = new McpServer(
    { name: 'backlogmatters', version },
    {
      instructions:
        'BacklogMatters tracks projects, epics, sprints and items (stories, tasks, bugs). Start with list_projects, then get_project for its ' +
        'status names and its epic and sprint ids. Items are listed in priority order, so the first open item is the next one to work on. ' +
        'Move an item by changing its status with update_item. A task or bug can belong to a story; a story with tasks gets its status from them.',
    },
  );

  function tool<S extends z.ZodRawShape>(
    name: string,
    description: string,
    annotations: { readOnlyHint?: boolean; destructiveHint?: boolean },
    shape: S,
    run: (args: z.infer<z.ZodObject<S>>) => Promise<unknown>,
  ): void {
    // Strict, so a misspelled argument is an error instead of being ignored. Errors thrown by `run` reach the assistant as tool errors.
    server.registerTool(name, { description, annotations, inputSchema: z.strictObject(shape) }, async (args) => ({
      content: [{ type: 'text' as const, text: JSON.stringify(await run(args as z.infer<z.ZodObject<S>>)) }],
    }));
  }

  // ---- read ----

  tool('list_projects', 'List all projects with their keys and item counts.', READ, {}, async () =>
    (await call<Project[]>('GET', '/projects')).map(({ key, name, description, archived, openCount, itemCount }) => ({
      key, name, description, archived, openCount, itemCount,
    })),
  );

  tool('get_project', 'Get a project with its statuses, epics, sprints and labels.', READ, { project: projectKey }, async (a) => {
    const p = await findProject(a.project);
    const [statuses, epics, sprints, labels] = await Promise.all([
      call<Status[]>('GET', `/projects/${p.id}/statuses`),
      call<Epic[]>('GET', `/projects/${p.id}/epics`),
      call<Release[]>('GET', `/projects/${p.id}/releases`),
      call<Label[]>('GET', `/projects/${p.id}/labels`),
    ]);
    return {
      key: p.key,
      name: p.name,
      description: p.description,
      archived: p.archived,
      statuses: statuses.map(({ name, category }) => ({ name, category })),
      epics: epics.map(({ projectId, color, ...e }) => e),
      sprints: sprints.map(({ projectId, ...s }) => s),
      labels: labels.map((l) => l.name),
    };
  });

  tool(
    'get_board',
    'Get the items of a project grouped by status, each group in priority order. A story shows the progress of all its tasks. Done items are only counted unless includeDone is set.',
    READ,
    { project: projectKey, sprintId: z.number().int().optional().describe('Only items in this sprint'), includeDone: z.boolean().optional() },
    async (a) => {
      const p = await findProject(a.project);
      const [statuses, labels, all] = await Promise.all([
        call<Status[]>('GET', `/projects/${p.id}/statuses`),
        call<Label[]>('GET', `/projects/${p.id}/labels`),
        allItems(p.id),
      ]);
      const labelName = new Map(labels.map((l) => [l.id, l.name]));
      const keyOf = new Map(all.map((i) => [i.id, `${p.key}-${i.number}`]));
      const items = all.filter((i) => a.sprintId === undefined || i.releaseId === a.sprintId);
      return statuses.map((s) => {
        const own = items.filter((i) => i.statusId === s.id);
        const listed = s.category !== 'done' || a.includeDone;
        return {
          status: s.name,
          count: own.length,
          ...(listed && {
            items: own.map((i) => ({
              ...brief({
                ...i,
                key: keyOf.get(i.id)!,
                statusName: s.name,
                labels: i.labelIds.map((id) => labelName.get(id) ?? ''),
                story: i.storyId == null ? null : keyOf.get(i.storyId) ?? null,
              }),
              ...(i.type === 'story' && { progress: progress(all.filter((t) => t.storyId === i.id)) }),
            })),
          }),
        };
      });
    },
  );

  tool(
    'search_items',
    'Find items in all projects. All words must match the key, title, description or acceptance criteria.',
    READ,
    {
      words: z.string().optional(),
      label: z.string().optional(),
      status: z.string().optional(),
      assignee: z.string().optional(),
      limit: z.number().int().min(1).max(200).optional().describe('Default 50'),
      offset: z.number().int().min(0).optional(),
    },
    async ({ words, ...rest }) => {
      const query = new URLSearchParams();
      for (const [name, value] of Object.entries({ q: words, ...rest })) if (value !== undefined) query.set(name, String(value));
      const page = await call<SearchPage>('GET', `/search?${query}`);
      return { total: page.total, items: await briefFound(page.items) };
    },
  );

  tool('get_item', 'Get one item with its full text, comments and the open items that block it. A story also has its tasks and progress.', READ, { item: itemKey }, async (a) => {
    const item = await findItem(a.item);
    const [[shown], comments, dependencies, tasks] = await Promise.all([
      briefFound([item]),
      call<Comment[]>('GET', `/projects/${item.projectId}/items/${item.id}/comments`),
      call<Dependency[]>('GET', `/projects/${item.projectId}/dependencies`),
      item.type === 'story' ? allItems(item.projectId).then((all) => all.filter((t) => t.storyId === item.id)) : null,
    ]);
    const blockers = await Promise.all(dependencies.filter((d) => d.blockedId === item.id).map((d) => call<Item>('GET', `/items/${d.blockerId}`)));
    const prefix = item.key.split('-')[0];
    return {
      ...shown,
      ...(tasks && { progress: progress(tasks), tasks: tasks.map((t) => ({ key: `${prefix}-${t.number}`, title: t.title, done: t.category === 'done' })) }),
      description: item.description,
      acceptanceCriteria: item.acceptanceCriteria,
      blockedBy: blockers.filter((b) => b.category !== 'done').map((b) => ({ key: `${prefix}-${b.number}`, title: b.title })),
      comments: comments.map((c) => ({ by: c.userName, at: c.createdAt, body: c.body })),
    };
  });

  // ---- write ----

  tool(
    'create_project',
    'Create a project. It starts with the statuses Backlog, Ready to start, In progress and Done.',
    ADD,
    { name: z.string(), key: z.string().describe('2 to 6 letters or numbers, used in item keys'), description: z.string().optional() },
    async (a) => {
      const p = await call<Project>('POST', '/projects', a);
      return { key: p.key, name: p.name };
    },
  );

  tool('create_epic', 'Create an epic, a group of related items.', ADD, { project: projectKey, title: z.string(), description: z.string().optional() }, async ({ project, ...body }) => {
    const { projectId, color, ...epic } = await call<Epic>('POST', `/projects/${(await findProject(project)).id}/epics`, body);
    return epic;
  });

  tool(
    'create_sprint',
    'Create a planned sprint (called a release in the app). Start it with start_sprint.',
    ADD,
    { project: projectKey, name: z.string(), startDate: date.optional(), endDate: date.optional(), capacity: z.number().optional().describe('In points') },
    async ({ project, ...body }) => {
      const { projectId, ...sprint } = await call<Release>('POST', `/projects/${(await findProject(project)).id}/releases`, body);
      return sprint;
    },
  );

  tool('create_item', 'Create an item at the bottom of the backlog.', ADD, { project: projectKey, title: z.string(), ...itemFields }, async ({ project, ...fields }) => {
    const p = await findProject(project);
    const made = await call<Item>('POST', `/projects/${p.id}/items`, await itemBody(p.id, fields));
    return (await briefFound([await findItem(`${p.key}-${made.number}`)]))[0];
  });

  tool('update_item', 'Edit, move, assign or plan an item. Only the given fields change; null clears one.', {}, { item: itemKey, title: z.string().optional(), ...itemFields }, async ({ item, ...fields }) => {
    const { id, key, projectId } = await findItem(item);
    await call('PATCH', `/items/${id}`, await itemBody(projectId, fields));
    return (await briefFound([await findItem(key)]))[0];
  });

  tool(
    'rank_item',
    'Change the priority order: move an item to the top of its project, or directly before another item.',
    {},
    { item: itemKey, before: itemKey.optional().describe('Key of the item to put it before. Leave out for the top.') },
    async (a) => {
      const item = await findItem(a.item);
      let itemIds = [item.id];
      if (a.before !== undefined) {
        const target = await findItem(a.before);
        if (target.projectId !== item.projectId || target.id === item.id) throw new Error('Choose a different item in the same project');
        itemIds = (await allItems(item.projectId)).map((i) => i.id).filter((id) => id !== item.id);
        itemIds.splice(itemIds.indexOf(target.id), 0, item.id);
      }
      await call('PUT', `/projects/${item.projectId}/rank`, { itemIds });
      return { moved: item.key, before: a.before ?? 'everything else' };
    },
  );

  tool('start_sprint', 'Start a planned sprint. A project can have one active sprint.', {}, { project: projectKey, sprintId: z.number().int() }, async (a) => {
    const { projectId, ...sprint } = await call<Release>('POST', `/projects/${(await findProject(a.project)).id}/releases/${a.sprintId}/start`);
    return sprint;
  });

  tool(
    'complete_sprint',
    'Complete the active sprint and move its unfinished items.',
    {},
    { project: projectKey, sprintId: z.number().int(), moveOpenItemsTo: z.number().int().nullable().describe('Id of a planned sprint, or null for the backlog') },
    async (a) =>
      call('POST', `/projects/${(await findProject(a.project)).id}/releases/${a.sprintId}/complete`, { moveTo: a.moveOpenItemsTo }),
  );

  tool('add_comment', 'Add a comment to an item.', ADD, { item: itemKey, body: z.string() }, async (a) => {
    const item = await findItem(a.item);
    const c = await call<Comment>('POST', `/projects/${item.projectId}/items/${item.id}/comments`, { body: a.body });
    return { item: item.key, by: c.userName, at: c.createdAt };
  });

  return server;
}

serveStdio(createServer, { onerror: (e) => console.error(e.message) });
