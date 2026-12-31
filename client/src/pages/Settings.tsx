import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import type { ImportResult, Label, MemberRole, Status, StatusCategory, UserSummary } from '../../../shared/types';
import { api } from '../api';
import type { ProjectCtx } from '../board';
import { Field, Modal } from '../ui';
import { Webhook } from './Webhook';

const CATEGORY_LABEL: Record<StatusCategory, string> = { todo: 'To do', in_progress: 'In progress', done: 'Done' };

export function Settings({ ctx }: { ctx: ProjectCtx }) {
  const sections = [
    ctx.isOwner && { name: 'Project details', body: <Details ctx={ctx} /> },
    ctx.isOwner && ctx.accounts && { name: 'Who has access', body: <Members ctx={ctx} /> },
    { name: 'Workflow', body: <Workflow ctx={ctx} /> },
    { name: 'Labels', body: <Labels ctx={ctx} /> },
    { name: 'Import and export', body: <Transfer ctx={ctx} /> },
    !ctx.accounts && { name: 'Backup', body: <Backup /> },
    ctx.user.role === 'admin' && { name: 'Webhook', body: <Webhook projectId={ctx.board.project.id} /> },
  ].filter((section) => !!section);
  return (
    <>
      {/* Buttons, because the address after # names the page. */}
      <nav className="section-links" aria-label="Settings sections">
        {sections.map(({ name }) => (
          <button key={name} className="link" onClick={() => document.getElementById(`settings-${name}`)?.focus()}>
            {name}
          </button>
        ))}
      </nav>
      {!ctx.isOwner && <p className="muted">Only the project owner or an administrator can change the project details and who has access.</p>}
      {sections.map(({ name, body }) => (
        <div key={name} id={`settings-${name}`} className="settings-section" role="group" aria-label={name} tabIndex={-1}>
          {body}
        </div>
      ))}
    </>
  );
}

function Transfer({ ctx }: { ctx: ProjectCtx }) {
  const { project } = ctx.board;
  const [result, setResult] = useState<ImportResult | null>(null);

  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setResult(null);
    const format = file.name.toLowerCase().endsWith('.json') ? 'json' : 'csv';
    const content = await file.text();
    await ctx.run(() => api<ImportResult>('POST', `/projects/${project.id}/import`, { format, content }).then(setResult));
  };

  return (
    <section className="card">
      <h2>Import and export</h2>
      <p className="muted">
        CSV opens in Excel and can be exchanged with Jira or Trello. The BacklogMatters file (JSON) keeps everything, including releases and
        dependencies, and is the best way to pass a backlog to another person.
      </p>
      <div className="toolbar">
        <a className="button" href={`/api/projects/${project.id}/export?format=csv`}>
          Export CSV
        </a>
        <a className="button" href={`/api/projects/${project.id}/export`}>
          Export BacklogMatters file
        </a>
        {ctx.canEdit && (
          <label className="button">
            Import a CSV or BacklogMatters file…
            <input type="file" accept=".csv,.json" hidden onChange={onFile} />
          </label>
        )}
      </div>
      {ctx.canEdit && <p className="muted">Importing adds items to this project. It never changes or removes existing ones.</p>}
      {result && (
        <p className="ok">
          Imported {result.items} items, {result.epics} new epics, {result.releases} new releases and {result.dependencies} dependencies.
          {result.skipped > 0 && ` Skipped ${result.skipped} rows without a title.`}
        </p>
      )}
    </section>
  );
}

/** Shown only with accounts off; with accounts on, administrators download backups from the administration page. */
function Backup() {
  return (
    <section className="card">
      <h2>Backup</h2>
      <p className="muted">
        Downloads a copy of the whole database: every project, not only this one. Keep it somewhere safe, such as another drive or a cloud
        folder. To restore it, close BacklogMatters and put the file in the data folder as backlogmatters.db.
      </p>
      <div className="toolbar">
        <a className="button" href="/api/backup">
          Download backup
        </a>
      </div>
    </section>
  );
}

function Details({ ctx }: { ctx: ProjectCtx }) {
  const { project } = ctx.board;
  const [form, setForm] = useState({ name: project.name, description: project.description });
  const save = (e: FormEvent) => {
    e.preventDefault();
    ctx.run(() => api('PATCH', `/projects/${project.id}`, form));
  };
  const remove = async () => {
    const typed = prompt(`This permanently deletes ${project.name} and its ${project.itemCount} items. Type ${project.key} to confirm.`);
    if (typed?.trim().toUpperCase() !== project.key) return;
    if (await ctx.run(() => api('DELETE', `/projects/${project.id}`))) location.hash = '#/';
  };
  return (
    <section className="card">
      <h2>Project details</h2>
      <form onSubmit={save}>
        <Field label="Name">
          <input required maxLength={100} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </Field>
        <Field label="Description">
          <textarea rows={3} maxLength={2000} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
        </Field>
        <footer>
          <button type="button" className="danger" onClick={remove}>
            Delete project
          </button>
          <span className="spacer" />
          <button type="button" onClick={() => ctx.run(() => api('PATCH', `/projects/${project.id}`, { archived: !project.archived }))}>
            {project.archived ? 'Restore from archive' : 'Archive'}
          </button>
          <button className="primary">Save</button>
        </footer>
      </form>
    </section>
  );
}

function Members({ ctx }: { ctx: ProjectCtx }) {
  const { project, members } = ctx.board;
  const [users, setUsers] = useState<UserSummary[]>([]);
  useEffect(() => {
    api<UserSummary[]>('GET', '/users').then(setUsers, () => {});
  }, []);
  const candidates = users.filter((u) => u.id !== project.ownerId && !members.some((m) => m.id === u.id));
  const setRole = (userId: number, role: MemberRole) => ctx.run(() => api('PUT', `/projects/${project.id}/members/${userId}`, { role }));

  return (
    <section className="card">
      <h2>Who has access</h2>
      <ul className="plain">
        <li>
          <span className="title">{project.ownerName}</span>
          <span className="chip">Owner</span>
        </li>
        {members.map((m) => (
          <li key={m.id}>
            <span className="title">
              {m.displayName} <span className="muted">{m.username}</span>
            </span>
            <select value={m.role} aria-label={`Access for ${m.displayName}`} onChange={(e) => setRole(m.id, e.target.value as MemberRole)}>
              <option value="editor">Can edit</option>
              <option value="viewer">Can view</option>
            </select>
            <button className="ghost" onClick={() => ctx.run(() => api('DELETE', `/projects/${project.id}/members/${m.id}`))}>
              Remove
            </button>
          </li>
        ))}
      </ul>
      {candidates.length > 0 ? (
        <select value="" aria-label="Add a person" onChange={(e) => setRole(Number(e.target.value), 'editor')}>
          <option value="">Add a person…</option>
          {candidates.map((u) => (
            <option key={u.id} value={u.id}>
              {u.displayName} ({u.username})
            </option>
          ))}
        </select>
      ) : (
        <p className="muted">Everyone with an account already has access. An administrator can add more people.</p>
      )}
      <p className="muted">People whose account role is Viewer can only view, whatever access they are given here.</p>
    </section>
  );
}

function CategorySelect(props: { value: StatusCategory; onChange: (c: StatusCategory) => void; label: string; disabled?: boolean }) {
  return (
    <select aria-label={props.label} value={props.value} disabled={props.disabled} onChange={(e) => props.onChange(e.target.value as StatusCategory)}>
      {Object.entries(CATEGORY_LABEL).map(([value, label]) => (
        <option key={value} value={value}>
          {label}
        </option>
      ))}
    </select>
  );
}

function Workflow({ ctx }: { ctx: ProjectCtx }) {
  const { project, statuses, items } = ctx.board;
  const url = `/projects/${project.id}/statuses`;
  const [name, setName] = useState('');
  const [category, setCategory] = useState<StatusCategory>('todo');
  const [deleting, setDeleting] = useState<Status | null>(null);
  const sensors = useSensors(useSensor(PointerSensor), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
  const count = (s: Status) => items.filter((i) => i.statusId === s.id).length;

  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (await ctx.run(() => api('POST', url, { name, category }))) setName('');
  };

  function onDragEnd({ active, over }: DragEndEvent) {
    if (!over || active.id === over.id) return;
    const ids = statuses.map((s) => s.id);
    const order = arrayMove(ids, ids.indexOf(Number(active.id)), ids.indexOf(Number(over.id)));
    ctx.run(() => api('PUT', `${url}/order`, { ids: order }));
  }

  return (
    <section className="card">
      <h2>Workflow</h2>
      <p className="muted">The statuses an item can have, in board order. Done statuses count as finished everywhere in the app.</p>
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
        <SortableContext items={statuses.map((s) => s.id)} strategy={verticalListSortingStrategy}>
          <ul className="plain">
            {statuses.map((s) => (
              <StatusRow key={s.id} ctx={ctx} status={s} count={count(s)} onDelete={() => (count(s) ? setDeleting(s) : ctx.run(() => api('DELETE', `${url}/${s.id}`)))} />
            ))}
          </ul>
        </SortableContext>
      </DndContext>
      {ctx.canEdit && (
        <form className="toolbar" onSubmit={add}>
          <input required maxLength={30} placeholder="New status" aria-label="New status name" value={name} onChange={(e) => setName(e.target.value)} />
          <CategorySelect label="New status category" value={category} onChange={setCategory} />
          <button className="primary">Add status</button>
        </form>
      )}
      {deleting && <DeleteStatus ctx={ctx} status={deleting} count={count(deleting)} onClose={() => setDeleting(null)} />}
    </section>
  );
}

function StatusRow({ ctx, status, count, onDelete }: { ctx: ProjectCtx; status: Status; count: number; onDelete: () => void }) {
  const url = `/projects/${ctx.board.project.id}/statuses/${status.id}`;
  const [name, setName] = useState(status.name);
  useEffect(() => setName(status.name), [status.name]);
  const sortable = useSortable({ id: status.id, disabled: !ctx.canEdit });
  const style = { transform: CSS.Transform.toString(sortable.transform), transition: sortable.transition };
  const rename = () => {
    if (name.trim() === status.name) return;
    ctx.run(() => api('PATCH', url, { name })).then((ok) => ok || setName(status.name));
  };

  return (
    <li ref={sortable.setNodeRef} style={style} className={sortable.isDragging ? 'row dragging' : undefined}>
      {ctx.canEdit ? (
        <button className="handle" aria-label={`Reorder ${status.name}`} {...sortable.attributes} {...sortable.listeners}>
          ⠿
        </button>
      ) : (
        <span className="handle" />
      )}
      {ctx.canEdit ? (
        <input
          className="title"
          aria-label={`Name of ${status.name}`}
          maxLength={30}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={rename}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        />
      ) : (
        <span className="title">{status.name}</span>
      )}
      <CategorySelect label={`Category of ${status.name}`} value={status.category} disabled={!ctx.canEdit} onChange={(category) => ctx.run(() => api('PATCH', url, { category }))} />
      <span className="muted status-count">{count === 1 ? '1 item' : `${count} items`}</span>
      {ctx.canEdit && (
        <button className="ghost" aria-label={`Delete ${status.name}`} onClick={onDelete}>
          Delete
        </button>
      )}
    </li>
  );
}

function DeleteStatus({ ctx, status, count, onClose }: { ctx: ProjectCtx; status: Status; count: number; onClose: () => void }) {
  const others = ctx.board.statuses.filter((s) => s.id !== status.id);
  const [moveTo, setMoveTo] = useState(others[0]?.id);
  const remove = async (e: FormEvent) => {
    e.preventDefault();
    if (await ctx.run(() => api('DELETE', `/projects/${ctx.board.project.id}/statuses/${status.id}?moveTo=${moveTo}`))) onClose();
  };

  return (
    <Modal title={`Delete ${status.name}`} onClose={onClose}>
      <form onSubmit={remove}>
        <Field label={`${count === 1 ? '1 item has' : `${count} items have`} status ${status.name}. Move them to:`}>
          <select autoFocus value={moveTo} onChange={(e) => setMoveTo(Number(e.target.value))}>
            {others.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </Field>
        <footer>
          <span className="spacer" />
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="danger">Delete</button>
        </footer>
      </form>
    </Modal>
  );
}

function Labels({ ctx }: { ctx: ProjectCtx }) {
  const { labels, items } = ctx.board;
  return (
    <section className="card">
      <h2>Labels</h2>
      <p className="muted">Add labels to items in the item dialog. Renaming a label to an existing name merges the two.</p>
      {labels.length === 0 && <p className="muted">No labels yet.</p>}
      <ul className="plain">
        {labels.map((l) => (
          <LabelRow key={l.id} ctx={ctx} label={l} count={items.filter((i) => i.labelIds.includes(l.id)).length} />
        ))}
      </ul>
    </section>
  );
}

function LabelRow({ ctx, label, count }: { ctx: ProjectCtx; label: Label; count: number }) {
  const url = `/projects/${ctx.board.project.id}/labels/${label.id}`;
  const [name, setName] = useState(label.name);
  useEffect(() => setName(label.name), [label.name]);
  const rename = () => {
    if (name.trim() === label.name) return;
    ctx.run(() => api('PATCH', url, { name })).then((ok) => ok || setName(label.name));
  };
  const remove = () => {
    if (confirm(`Delete label '${label.name}'? It is removed from ${count === 1 ? '1 item' : `${count} items`}.`)) ctx.run(() => api('DELETE', url));
  };
  return (
    <li>
      {ctx.canEdit ? (
        <input
          className="title"
          aria-label={`Name of label ${label.name}`}
          maxLength={30}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={rename}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        />
      ) : (
        <span className="title">{label.name}</span>
      )}
      <span className="muted status-count">{count === 1 ? '1 item' : `${count} items`}</span>
      {ctx.canEdit && (
        <button className="ghost" aria-label={`Delete label ${label.name}`} onClick={remove}>
          Delete
        </button>
      )}
    </li>
  );
}
