import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { MOSCOW, MOSCOW_ABOUT, MOSCOW_LABEL, SIZES, URGENCIES, URGENCY_ABOUT, URGENCY_LABEL, effectiveUrgency, score, sizeOf } from '../../../shared/logic';
import type { Item, ItemType } from '../../../shared/types';
import { api } from '../api';
import { TYPE_LABEL, type ProjectCtx } from '../board';
import { Choice, Field, Modal, ScoringHelp, TokenInput, toNumber } from '../ui';
import { Activity } from './Activity';

/** What the ticket can change, named as the API names it. */
type Fields = Pick<
  Item,
  'title' | 'type' | 'statusId' | 'epicId' | 'releaseId' | 'moscow' | 'urgency' | 'dueDate' | 'effort' | 'description' | 'acceptanceCriteria' | 'assigneeId' | 'assigneeName'
> & { labels: string[] };

function without(draft: Partial<Fields>, drop: (key: keyof Fields) => boolean): Partial<Fields> {
  return Object.fromEntries(Object.entries(draft).filter(([key]) => !drop(key as keyof Fields)));
}

/** Every change is saved on its own: picked values at once, typed ones when their field is left. */
export function ItemDialog({ ctx, item, onClose }: { ctx: ProjectCtx; item: Item; onClose: () => void }) {
  const { board, canEdit } = ctx;
  const [tab, setTab] = useState<'details' | 'activity'>('details');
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
      } else if (e.key === 'Enter' && e.currentTarget instanceof HTMLInputElement) commit(field);
    },
  });
  const close = async () => {
    if (canEdit) {
      // Escape and a click beside the dialog close it before the field is left.
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      for (const field of [...edited.current]) commit(field);
      await queue.current;
      if (edited.current.size) return;
    }
    onClose();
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
    <Modal title={ctx.itemKey(item)} onClose={close}>
      <nav className="tabs" role="tablist">
        {(['details', 'activity'] as const).map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            className={tab === t ? 'active' : ''}
            onClick={() => setTab(t)}
          >
            {t === 'details' ? 'Details' : 'Activity & comments'}
          </button>
        ))}
      </nav>
      {tab === 'activity' && <Activity ctx={ctx} itemId={item.id} />}
      <p className="saved" role="status">
        {note}
      </p>
      <div hidden={tab !== 'details'}>
        <fieldset disabled={!canEdit}>
          <Field label="Title">
            <input required maxLength={200} value={form.title} onChange={(e) => type({ title: e.target.value })} {...typing('title')} />
          </Field>
          <div className="cols">
            <Field label="Type">
              <select value={form.type} onChange={(e) => save({ type: e.target.value as ItemType })}>
                {Object.entries(TYPE_LABEL).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Status">
              <select value={form.statusId} onChange={(e) => save({ statusId: Number(e.target.value) })}>
                {board.statuses.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Assignee">
              {ctx.accounts ? (
                <select value={form.assigneeId ?? ''} onChange={(e) => save({ assigneeId: toNumber(e.target.value) })}>
                  <option value="">Unassigned</option>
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
                    placeholder="Unassigned"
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
            </Field>
            <Field label="Epic">
              <select value={form.epicId ?? ''} onChange={(e) => save({ epicId: toNumber(e.target.value) })}>
                <option value="">None</option>
                {board.epics.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.title}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Release">
              <select value={form.releaseId ?? ''} onChange={(e) => save({ releaseId: toNumber(e.target.value) })}>
                <option value="">Unscheduled</option>
                {board.releases.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <Field label="Labels">
            <TokenInput label="Labels" values={form.labels} suggestions={board.labels.map((l) => l.name)} onChange={(labels) => save({ labels })} max={10} />
          </Field>
          <Choice
            label="Priority: how much does the release need this?"
            value={form.moscow}
            onChange={(moscow) => save({ moscow })}
            options={MOSCOW.map((m) => ({ value: m, label: MOSCOW_LABEL[m], about: MOSCOW_ABOUT[m], className: `moscow-${m}` }))}
          />
          <Choice
            label="Urgency: what does waiting cost?"
            value={form.urgency}
            onChange={(urgency) => save({ urgency })}
            options={URGENCIES.map((u) => ({ value: u, label: URGENCY_LABEL[u], about: URGENCY_ABOUT[u] }))}
          />
          <Field label="Due date (optional)" hint={dueHint}>
            {/* Typed, because the browser reports years such as 0002 while one is being entered. */}
            <input type="date" value={form.dueDate ?? ''} onChange={(e) => type({ dueDate: e.target.value || null })} {...typing('dueDate')} />
          </Field>
          <Choice
            label="Size: how big is the work?"
            value={size?.name ?? null}
            onChange={(name) => save({ effort: SIZES.find((s) => s.name === name)?.points ?? null })}
            options={SIZES.map((s) => ({ value: s.name, label: s.name, about: s.about }))}
          />
          <p className="muted">
            {size && form.effort !== size.points && `Imported estimate of ${form.effort} points, shown as ${size.name}. `}
            {formScore != null
              ? `Suggested score ${formScore}: benefit for the work involved. Higher is better.`
              : form.moscow === 'wont'
                ? 'Won’t-haves are left out of the suggested order.'
                : 'Pick a priority and a size to get a suggested score.'}
          </p>
          <ScoringHelp />
          <Field label="Description">
            <textarea rows={4} value={form.description} onChange={(e) => type({ description: e.target.value })} {...typing('description')} />
          </Field>
          <Field label="Acceptance criteria">
            <textarea rows={4} value={form.acceptanceCriteria} onChange={(e) => type({ acceptanceCriteria: e.target.value })} {...typing('acceptanceCriteria')} />
          </Field>
        </fieldset>

        <h3>Blocked by</h3>
        {blockers.length === 0 && <p className="muted">Nothing blocks this item.</p>}
        <ul className="plain">
          {blockers.map((b) => (
            <li key={b.id}>
              <span className={b.category === 'done' ? 'struck' : ''}>
                {ctx.itemKey(b)} {b.title}
              </span>
              {canEdit && (
                <button type="button" className="ghost" onClick={() => ctx.run(() => api('DELETE', `/items/${item.id}/dependencies/${b.id}`))}>
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
        {canEdit && candidates.length > 0 && (
          <select
            value=""
            aria-label="Add a blocker"
            onChange={(e) => ctx.run(() => api('POST', `/items/${item.id}/dependencies`, { blockerId: Number(e.target.value) }))}
          >
            <option value="">Add an item that blocks this one…</option>
            {candidates.map((c) => (
              <option key={c.id} value={c.id}>
                {ctx.itemKey(c)} {c.title}
              </option>
            ))}
          </select>
        )}
        {blocking.length > 0 && (
          <p className="muted">Blocks: {blocking.map((b) => ctx.itemKey(b)).join(', ')}</p>
        )}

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

        {canEdit && (
          <footer>
            <button type="button" className="danger" onClick={remove}>
              Delete
            </button>
          </footer>
        )}
      </div>
    </Modal>
  );
}
