import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { MOSCOW, MOSCOW_ABOUT, MOSCOW_LABEL, SIZES, URGENCIES, URGENCY_ABOUT, URGENCY_LABEL, effectiveUrgency, score, sizeOf } from '../../../shared/logic';
import type { Item, ItemType } from '../../../shared/types';
import { api } from '../api';
import { TYPE_LABEL, type ProjectCtx } from '../board';
import { Field, Menu, Modal, ScoringHelp, StoryProgress, TokenInput, toNumber, type MenuOption } from '../ui';
import { Activity } from './Activity';
import { Files } from './Files';

/** What the ticket can change, named as the API names it. */
type Fields = Pick<
  Item,
  'title' | 'type' | 'statusId' | 'epicId' | 'releaseId' | 'storyId' | 'moscow' | 'urgency' | 'dueDate' | 'effort' | 'description' | 'acceptanceCriteria' | 'assigneeId' | 'assigneeName'
> & { labels: string[] };

function without(draft: Partial<Fields>, drop: (key: keyof Fields) => boolean): Partial<Fields> {
  return Object.fromEntries(Object.entries(draft).filter(([key]) => !drop(key as keyof Fields)));
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="fact">
      <span>{label}</span>
      {children}
    </label>
  );
}

/** A fact whose options need explaining. */
function MenuFact<T extends string>(props: {
  label: string;
  value: T | null;
  options: { value: T; label: string; about: string; className?: string }[];
  onPick: (value: T | null) => void;
}) {
  const chosen = props.options.find((o) => o.value === props.value);
  const options: MenuOption[] = props.options.map((o) => ({ ...o, checked: o === chosen, onPick: () => props.onPick(o.value) }));
  options.push({ label: 'Not set', checked: !chosen, onPick: () => props.onPick(null) });
  return (
    <div className="fact">
      <span aria-hidden="true">{props.label}</span>
      <Menu name={props.label} value={chosen?.label ?? 'Not set'} className={chosen ? chosen.className : 'unset'} options={options}>
        {chosen?.label ?? 'Not set'}
      </Menu>
    </div>
  );
}

/** Every change is saved on its own: picked values at once, typed ones when their field is left. */
export function ItemDialog({ ctx, item, onClose }: { ctx: ProjectCtx; item: Item; onClose: () => void }) {
  const { board, canEdit } = ctx;
  const saved: Fields = { ...item, labels: item.labelIds.map((id) => board.labels.find((l) => l.id === id)!.name) };
  // Changes that are not saved yet, shown on top of the saved item.
  const [draft, setDraft] = useState<Partial<Fields>>({});
  const form: Fields = { ...saved, ...draft };
  // Typed fields that still have to be sent.
  const edited = useRef(new Set<keyof Fields>());
  // One save at a time, so an older value can never arrive last.
  const queue = useRef(Promise.resolve());
  const [note, setNote] = useState('');
  useEffect(() => {
    if (!note) return;
    const timer = setTimeout(() => setNote(''), 3000);
    return () => clearTimeout(timer);
  }, [note]);

  const save = (patch: Partial<Fields>, typed?: keyof Fields) => {
    setDraft((d) => ({ ...d, ...patch }));
    setNote('');
    queue.current = queue.current.then(async () => {
      const ok = await ctx.run(() => api('PATCH', `/items/${item.id}`, patch));
      if (ok) setNote('Saved');
      // Typed text survives a failed save; a picked value goes back to the saved one.
      if (!ok && typed) edited.current.add(typed);
      else setDraft((d) => without(d, (key) => key in patch && d[key] === patch[key]));
    });
  };
  const type = (patch: Partial<Fields>) => {
    for (const key of Object.keys(patch) as (keyof Fields)[]) edited.current.add(key);
    setDraft((d) => ({ ...d, ...patch }));
  };
  const undo = (field: keyof Fields) => {
    edited.current.delete(field);
    setDraft((d) => without(d, (key) => key === field));
  };
  const commit = (field: keyof Fields) => {
    if (!edited.current.delete(field)) return;
    const value = field === 'title' || field === 'assigneeName' ? form[field]?.trim() || null : form[field];
    if (field === 'title' && !value) {
      undo(field);
      setNote('A ticket needs a title, so the old one was kept.');
    } else save({ [field]: value }, field);
  };
  const typing = (field: keyof Fields) => ({
    onBlur: () => commit(field),
    onKeyDown: (e: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (e.key === 'Escape' && edited.current.has(field)) {
        // Only undoes the edit; the ticket stays open.
        e.stopPropagation();
        undo(field);
      } else if (e.key === 'Enter' && (field === 'title' || e.currentTarget instanceof HTMLInputElement)) {
        e.preventDefault();
        commit(field);
      }
    },
  });
  const unsent = useRef(false);
  const [newTask, setNewTask] = useState('');
  /** Saves what is still being edited, then closes the ticket or goes on to another one. */
  const leave = async (then: () => void) => {
    if (canEdit) {
      // Escape and a click beside the dialog close it before the field is left.
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      for (const field of [...edited.current]) commit(field);
      if (unsent.current && !confirm('Discard the comment you are writing?')) return;
      if (newTask.trim() && !confirm('Discard the task you are adding?')) return;
      await queue.current;
      if (edited.current.size) return;
    }
    then();
  };
  const close = () => leave(onClose);

  const story = board.items.find((i) => i.id === item.storyId);
  const tasks = board.items.filter((i) => i.storyId === item.id);
  const addTask = async (e: FormEvent) => {
    e.preventDefault();
    if (!newTask.trim()) return;
    // Planned with its story; both can be changed in the task.
    const body = { title: newTask, type: 'task', storyId: item.id, epicId: item.epicId, releaseId: item.releaseId };
    if (await ctx.run(() => api('POST', `/projects/${board.project.id}/items`, body))) setNewTask('');
  };

  const people = [{ id: board.project.ownerId, displayName: board.project.ownerName }, ...board.members];
  // Keep a former member visible as the assignee.
  if (item.assigneeId != null && !people.some((p) => p.id === item.assigneeId)) people.push({ id: item.assigneeId, displayName: item.assigneeName ?? '' });
  const usedNames = [...new Set(board.items.map((i) => i.assigneeName).filter((n): n is string => !!n))].sort();

  const blockers = board.dependencies.filter((d) => d.blockedId === item.id).map((d) => board.items.find((i) => i.id === d.blockerId)!);
  const blocking = board.dependencies.filter((d) => d.blockerId === item.id).map((d) => board.items.find((i) => i.id === d.blockedId)!);
  const candidates = board.items.filter((i) => i.id !== item.id && !blockers.includes(i));
  const issues = ctx.issues.get(item.id) ?? [];
  const formScore = score(form);
  const size = sizeOf(form.effort);
  const raised = effectiveUrgency(form);
  const dueHint =
    form.dueDate && raised && raised !== form.urgency
      ? `This date makes the urgency “${URGENCY_LABEL[raised]}”.`
      : 'Urgency rises on its own as the date gets close.';

  const remove = async () => {
    if (confirm(`Delete ${ctx.itemKey(item)}? This cannot be undone.`) && (await ctx.run(() => api('DELETE', `/items/${item.id}`)))) onClose();
  };

  return (
    <Modal
      title={ctx.itemKey(item)}
      className="ticket"
      onClose={close}
      actions={
        canEdit && (
          <Menu name="More actions" className="ghost" options={[{ label: 'Delete', className: 'danger', onPick: remove }]}>
            More
          </Menu>
        )
      }
    >
      <p className="saved" role="status">
        {note}
      </p>
      <div className="ticket-title">
        {story && (
          <button type="button" className="link" onClick={() => leave(() => ctx.open(story.id))}>
            Part of {ctx.itemKey(story)} {story.title}
          </button>
        )}
        {/* A text area, so a long title wraps instead of being cut off. */}
        <textarea
          aria-label="Title"
          rows={1}
          maxLength={200}
          disabled={!canEdit}
          value={form.title}
          onChange={(e) => type({ title: e.target.value.replace(/\n/g, ' ') })}
          {...typing('title')}
        />
      </div>

      <fieldset className="facts" disabled={!canEdit}>
        <div className="fact-group">
          <Fact label="Status">
            <select className="status" disabled={tasks.length > 0} value={form.statusId} onChange={(e) => save({ statusId: Number(e.target.value) })}>
              {board.statuses.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
            {tasks.length > 0 && <small>Follows its tasks</small>}
          </Fact>
          <Fact label="Assignee">
            {ctx.accounts ? (
              <select value={form.assigneeId ?? ''} onChange={(e) => save({ assigneeId: toNumber(e.target.value) })}>
                <option value="">Not set</option>
                {people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.displayName}
                  </option>
                ))}
              </select>
            ) : (
              <>
                <input
                  list="assignee-names"
                  maxLength={60}
                  placeholder="Not set"
                  value={form.assigneeName ?? ''}
                  onChange={(e) => type({ assigneeName: e.target.value })}
                  {...typing('assigneeName')}
                />
                <datalist id="assignee-names">
                  {usedNames.map((n) => (
                    <option key={n} value={n} />
                  ))}
                </datalist>
              </>
            )}
          </Fact>
        </div>
        <div className="fact-group">
          <MenuFact
            label="Priority"
            value={form.moscow}
            onPick={(moscow) => save({ moscow })}
            options={MOSCOW.map((m) => ({ value: m, label: MOSCOW_LABEL[m], about: MOSCOW_ABOUT[m], className: `moscow-${m}` }))}
          />
          <MenuFact
            label="Urgency"
            value={form.urgency}
            onPick={(urgency) => save({ urgency })}
            options={URGENCIES.map((u) => ({ value: u, label: URGENCY_LABEL[u], about: URGENCY_ABOUT[u] }))}
          />
          <MenuFact
            label="Size"
            value={size?.name ?? null}
            onPick={(name) => save({ effort: SIZES.find((s) => s.name === name)?.points ?? null })}
            options={SIZES.map((s) => ({ value: s.name, label: s.name, about: s.about }))}
          />
          <Fact label="Due date">
            {/* Typed, because the browser reports years such as 0002 while one is being entered. */}
            <input
              type="date"
              className={form.dueDate ? '' : 'unset'}
              value={form.dueDate ?? ''}
              onChange={(e) => type({ dueDate: e.target.value || null })}
              {...typing('dueDate')}
            />
            {form.dueDate && <small>{dueHint}</small>}
          </Fact>
        </div>
        <div className="fact-group">
          <Fact label="Release">
            <select value={form.releaseId ?? ''} onChange={(e) => save({ releaseId: toNumber(e.target.value) })}>
              <option value="">Not set</option>
              {board.releases.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </Fact>
          <Fact label="Epic">
            <select value={form.epicId ?? ''} onChange={(e) => save({ epicId: toNumber(e.target.value) })}>
              <option value="">Not set</option>
              {board.epics.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.title}
                </option>
              ))}
            </select>
          </Fact>
          {form.type !== 'story' && (
            <Fact label="Story">
              <select value={form.storyId ?? ''} onChange={(e) => save({ storyId: toNumber(e.target.value) })}>
                <option value="">Not set</option>
                {board.items
                  .filter((i) => i.type === 'story' && i.id !== item.id)
                  .map((i) => (
                    <option key={i.id} value={i.id}>
                      {ctx.itemKey(i)} {i.title}
                    </option>
                  ))}
              </select>
            </Fact>
          )}
          <Fact label="Type">
            {/* A story cannot be part of another story. */}
            <select
              disabled={tasks.length > 0}
              value={form.type}
              onChange={(e) => save({ type: e.target.value as ItemType, ...(e.target.value === 'story' && item.storyId != null && { storyId: null }) })}
            >
              {Object.entries(TYPE_LABEL).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
            {tasks.length > 0 && <small>Fixed while it has tasks</small>}
          </Fact>
          <Fact label="Labels">
            <TokenInput label="Labels" values={form.labels} suggestions={board.labels.map((l) => l.name)} onChange={(labels) => save({ labels })} max={10} />
          </Fact>
          <div className="fact">
            <span>Blocked by</span>
            {blockers.map((b) => (
              <div key={b.id} className="blocker">
                <span className={b.category === 'done' ? 'struck' : ''}>
                  {ctx.itemKey(b)} {b.title}
                </span>
                {canEdit && (
                  <button
                    type="button"
                    className="ghost"
                    aria-label={`Remove blocker ${ctx.itemKey(b)}`}
                    onClick={() => ctx.run(() => api('DELETE', `/items/${item.id}/dependencies/${b.id}`))}
                  >
                    ×
                  </button>
                )}
              </div>
            ))}
            {(blockers.length === 0 || (canEdit && candidates.length > 0)) && (
              <select
                value=""
                aria-label="Add a blocker"
                onChange={(e) => ctx.run(() => api('POST', `/items/${item.id}/dependencies`, { blockerId: Number(e.target.value) }))}
              >
                <option value="">{blockers.length ? 'Add another…' : 'Nothing'}</option>
                {candidates.map((c) => (
                  <option key={c.id} value={c.id}>
                    {ctx.itemKey(c)} {c.title}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>
      </fieldset>

      <div className="work">
        <fieldset disabled={!canEdit}>
          <Field label="Description">
            <textarea
              rows={3}
              placeholder="Not set"
              value={form.description}
              onChange={(e) => type({ description: e.target.value })}
              {...typing('description')}
            />
          </Field>
          <Field label="Finished when (acceptance criteria)">
            <textarea
              rows={3}
              placeholder="Not set"
              value={form.acceptanceCriteria}
              onChange={(e) => type({ acceptanceCriteria: e.target.value })}
              {...typing('acceptanceCriteria')}
            />
          </Field>
        </fieldset>
        {form.type === 'story' && (
          <section className="tasks" aria-label="Tasks">
            <h3>Tasks</h3>
            <StoryProgress tasks={tasks} />
            {tasks.length > 0 && (
              <ul>
                {tasks.map((t) => (
                  <li key={t.id}>
                    <button type="button" className={`link ${t.category === 'done' ? 'struck' : ''}`} onClick={() => leave(() => ctx.open(t.id))}>
                      {ctx.itemKey(t)} {t.title}
                    </button>
                    <span className="chip">{board.statuses.find((s) => s.id === t.statusId)!.name}</span>
                    {canEdit && (
                      <button
                        type="button"
                        className="ghost"
                        aria-label={`Take ${ctx.itemKey(t)} out of this story`}
                        title="Take out of this story"
                        onClick={() => ctx.run(() => api('PATCH', `/items/${t.id}`, { storyId: null }))}
                      >
                        ×
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {canEdit && (
              <form onSubmit={addTask}>
                <input aria-label="Add a task" placeholder="Add a task" maxLength={200} value={newTask} onChange={(e) => setNewTask(e.target.value)} />
                {newTask.trim() && <button className="primary">Add</button>}
              </form>
            )}
          </section>
        )}
        <Files ctx={ctx} item={item} />
        {issues.length > 0 && (
          <>
            <h3>Needs attention</h3>
            <ul className="issues">
              {issues.map((i) => (
                <li key={i.kind + i.detail}>{i.detail}</li>
              ))}
            </ul>
          </>
        )}
        {blocking.length > 0 && <p className="muted">Blocks: {blocking.map((b) => ctx.itemKey(b)).join(', ')}</p>}
        <p className="muted">
          {size && tasks.length > 0 && 'Its tasks carry the points, so its own size is not added to totals. '}
          {size && form.effort !== size.points && `Imported estimate of ${form.effort} points, shown as ${size.name}. `}
          {formScore != null
            ? `Suggested score ${formScore}: benefit for the work involved. Higher is better.`
            : form.moscow === 'wont'
              ? 'Won’t-haves are left out of the suggested order.'
              : 'Pick a priority and a size to get a suggested score.'}
        </p>
        <ScoringHelp />
      </div>
      <Activity ctx={ctx} item={item} unsent={unsent} />
    </Modal>
  );
}
