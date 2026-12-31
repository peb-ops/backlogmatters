import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type KeyboardCoordinateGetter,
} from '@dnd-kit/core';
import { CSS } from '@dnd-kit/utilities';
import { useState, type FormEvent } from 'react';
import type { Item, Release, ReleaseStatus } from '../../../shared/types';
import { api } from '../api';
import { points, type ProjectCtx } from '../board';
import { MOSCOW, MOSCOW_LABEL, MUST_SHARE_LIMIT, counted, sizeOf } from '../../../shared/logic';
import { Chevron, Field, Menu, Modal, MoscowChip, toNumber } from '../ui';
import { BurndownDialog } from '../Burndown';

const STATUS: Record<ReleaseStatus, string> = { planned: 'Planned', active: 'Active', done: 'Done' };

/** Drop id of a sprint or release, or of Unscheduled. */
const placeId = (releaseId: number | null) => `place-${releaseId}`;

/** Where the pointer is, or without one the top left of the dragged row. */
const collisions: CollisionDetection = (args) =>
  pointerWithin({ ...args, pointerCoordinates: args.pointerCoordinates ?? { x: args.collisionRect.left + 1, y: args.collisionRect.top + 1 } });

/** Arrow keys go to the next or previous place, however these are laid out. */
const nextPlace: KeyboardCoordinateGetter = (event, { context: { over, droppableContainers, droppableRects } }) => {
  const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.code];
  if (!step) return;
  event.preventDefault();
  const places = droppableContainers.getEnabled();
  const place = places[places.findIndex((p) => p.id === over?.id) + step];
  const rect = place && droppableRects.get(place.id);
  return rect && { x: rect.left + 8, y: rect.top + 8 };
};

export function Plan({ ctx }: { ctx: ProjectCtx }) {
  const { board, canEdit } = ctx;
  const [editing, setEditing] = useState<Release | 'new' | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }), useSensor(KeyboardSensor, { coordinateGetter: nextPlace }));
  // Shown in its new place until the server has answered.
  const [pending, setPending] = useState<Item | null>(null);
  const items = pending ? board.items.map((i) => (i.id === pending.id ? pending : i)) : board.items;
  const unscheduled = items.filter((i) => i.releaseId == null && i.category !== 'done');
  const placeName = (id: unknown) => board.releases.find((r) => placeId(r.id) === id)?.name ?? 'Unscheduled';
  const title = (id: unknown) => board.items.find((i) => i.id === id)?.title;

  /** `from` is what the keyboard was on in the row, which is made anew in the other list. */
  async function move(item: Item, releaseId: number | null, from: '.handle' | '.menu > button') {
    if (releaseId === item.releaseId) return;
    setPending({ ...item, releaseId });
    await ctx.run(() => api('PATCH', `/items/${item.id}`, { releaseId }));
    setPending(null);
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`#plan-${item.id} ${from}`)?.focus());
  }

  return (
    <>
      <div className="toolbar">
        <p className="muted grow">Assign items to releases or sprints and compare the estimated points with each one’s capacity.</p>
        {canEdit && (
          <button className="primary" onClick={() => setEditing('new')}>
            New release
          </button>
        )}
      </div>
      <DndContext
        sensors={sensors}
        collisionDetection={collisions}
        accessibility={{
          announcements: {
            onDragStart: ({ active }) => `Picked up ${title(active.id)}.`,
            onDragOver: ({ over }) => (over ? `Over ${placeName(over.id)}.` : 'Not over a sprint or release.'),
            onDragEnd: ({ active, over }) => (over ? `Dropped ${title(active.id)} in ${placeName(over.id)}.` : `${title(active.id)} stays where it was.`),
            onDragCancel: ({ active }) => `${title(active.id)} stays where it was.`,
          },
        }}
        onDragEnd={({ active, over }) => over && move(board.items.find((i) => i.id === active.id)!, over.data.current!.releaseId, '.handle')}
      >
        <div className="grid plan">
          <Column ctx={ctx} title="Unscheduled" items={unscheduled} move={move} />
          <div className="releases">
            {board.releases.map((r) => (
              <Column key={r.id} ctx={ctx} title={r.name} release={r} items={items.filter((i) => i.releaseId === r.id)} move={move} onEdit={canEdit ? () => setEditing(r) : undefined} />
            ))}
            {board.releases.length === 0 && <p className="empty">No sprints or releases yet.</p>}
          </div>
        </div>
      </DndContext>
      {editing && <ReleaseForm ctx={ctx} release={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

type Move = (item: Item, releaseId: number | null, from: '.handle' | '.menu > button') => void;

function Column(props: { ctx: ProjectCtx; title: string; items: Item[]; release?: Release; move: Move; onEdit?: () => void }) {
  const { ctx, release, items } = props;
  const [chart, setChart] = useState(false);
  const finished = release?.status === 'done';
  const [unfolded, setUnfolded] = useState(false);
  const used = points(items, ctx.board.items);
  const unestimated = counted(items, ctx.board.items).filter((i) => i.effort == null).length;
  const over = release?.capacity != null && used > release.capacity;
  const split = MOSCOW.map((moscow) => ({ moscow, pts: points(items.filter((i) => i.moscow === moscow), ctx.board.items) })).filter((s) => s.pts > 0);
  const categorised = split.reduce((sum, s) => sum + s.pts, 0);
  const mustShare = release?.capacity ? (split.find((s) => s.moscow === 'must')?.pts ?? 0) / release.capacity : 0;

  const releaseId = release?.id ?? null;
  const { setNodeRef, isOver, active } = useDroppable({ id: placeId(releaseId), data: { releaseId }, disabled: !ctx.canEdit });
  const drop = isOver && !items.some((i) => i.id === active?.id);

  return (
    <section ref={setNodeRef} className={drop ? 'card column drop' : 'card column'}>
      <header>
        <h2>{props.title}</h2>
        {release && <span className="chip">{STATUS[release.status]}</span>}
        {release && release.status !== 'planned' && (
          <button className="ghost" onClick={() => setChart(true)}>
            Burndown
          </button>
        )}
        {props.onEdit && (
          <button className="ghost" onClick={props.onEdit}>
            Edit
          </button>
        )}
      </header>
      {chart && release && <BurndownDialog ctx={ctx} release={release} onClose={() => setChart(false)} />}
      {release && (release.startDate || release.endDate) && (
        <p className="meta">
          {release.startDate ?? '…'} to {release.endDate ?? '…'}
        </p>
      )}
      <p className="meta">
        {used} pt{release?.capacity != null && ` of ${release.capacity} capacity`}
        {unestimated > 0 && ` · ${unestimated} not estimated`}
      </p>
      {over && <p className="meta over">⚠ Over capacity by {used - release!.capacity!} pt</p>}
      {release?.capacity != null && release.capacity > 0 && (
        <div className="meter stacked">
          {split.map((s) => (
            <div key={s.moscow} className={`moscow-${s.moscow}`} style={{ width: `${(s.pts / Math.max(release.capacity!, used)) * 100}%` }} />
          ))}
          <div className="other" style={{ width: `${((used - categorised) / Math.max(release.capacity, used)) * 100}%` }} />
        </div>
      )}
      {split.length > 0 && <p className="meta">{split.map((s) => `${MOSCOW_LABEL[s.moscow]} ${s.pts}`).join(' · ')} pt</p>}
      {mustShare > MUST_SHARE_LIMIT && (
        <p className="meta over">
          Must-haves take {Math.round(mustShare * 100)}% of capacity. Aim for {MUST_SHARE_LIMIT * 100}% or less so there is room for surprises.
        </p>
      )}
      {finished && (
        <button className="link fold-tasks" aria-expanded={unfolded} aria-label={`Items of ${props.title}: ${items.length}`} onClick={() => setUnfolded(!unfolded)}>
          <Chevron /> {items.length} {items.length === 1 ? 'item' : 'items'}
        </button>
      )}
      {(!finished || unfolded) && (
        <>
          {items.length === 0 && <p className="muted">No items.</p>}
          <ul className="plain">
            {items.map((item) => (
              <Row key={item.id} ctx={ctx} item={item} move={props.move} />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function Row({ ctx, item, move }: { ctx: ProjectCtx; item: Item; move: Move }) {
  const { setNodeRef, attributes, listeners, transform, isDragging } = useDraggable({ id: item.id, disabled: !ctx.canEdit });
  return (
    <li ref={setNodeRef} id={`plan-${item.id}`} style={{ transform: CSS.Translate.toString(transform) }} className={`${item.category === 'done' ? 'done' : ''} ${isDragging ? 'dragging' : ''}`}>
      {ctx.canEdit && (
        <button className="handle" aria-label={`Drag ${item.title}`} {...attributes} {...listeners}>
          ⠿
        </button>
      )}
      <MoscowChip moscow={item.moscow} />
      <button className="link title" onClick={() => ctx.open(item.id)}>
        <span className="muted">{ctx.itemKey(item)}</span> {item.title}
      </button>
      {(ctx.issues.get(item.id) ?? []).some((i) => i.kind === 'dep_release') && (
        <span className="chip warn" title={ctx.issues.get(item.id)!.filter((i) => i.kind === 'dep_release').map((i) => i.detail).join('\n')}>
          ⚠
        </span>
      )}
      <span className="num" title={item.effort == null ? 'No size yet' : `${item.effort} points`}>
        {sizeOf(item.effort)?.name ?? '–'}
      </span>
      {ctx.canEdit && (
        <Menu
          name={`Move ${item.title} to`}
          value={ctx.board.releases.find((r) => r.id === item.releaseId)?.name ?? 'Unscheduled'}
          className="ghost"
          options={[{ id: null, name: 'Unscheduled' }, ...ctx.board.releases].map((r) => ({
            id: r.id ?? undefined,
            label: r.name,
            checked: r.id === item.releaseId,
            onPick: () => move(item, r.id, '.menu > button'),
          }))}
        >
          Move to
        </Menu>
      )}
    </li>
  );
}

function ReleaseForm({ ctx, release, onClose }: { ctx: ProjectCtx; release: Release | null; onClose: () => void }) {
  const [form, setForm] = useState({
    name: release?.name ?? '',
    startDate: release?.startDate ?? null,
    endDate: release?.endDate ?? null,
    capacity: release?.capacity ?? null,
    status: release?.status ?? ('planned' as ReleaseStatus),
  });
  const save = async (e: FormEvent) => {
    e.preventDefault();
    const request = release ? api('PATCH', `/releases/${release.id}`, form) : api('POST', `/projects/${ctx.board.project.id}/releases`, form);
    if (await ctx.run(() => request)) onClose();
  };
  const remove = async () => {
    if (confirm(`Delete ${release!.name}? Its items become unscheduled.`) && (await ctx.run(() => api('DELETE', `/releases/${release!.id}`)))) onClose();
  };
  return (
    <Modal title={release ? 'Edit release' : 'New release'} onClose={onClose}>
      <form onSubmit={save}>
        <Field label="Name">
          <input required autoFocus maxLength={100} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </Field>
        <div className="cols">
          <Field label="Start">
            <input type="date" value={form.startDate ?? ''} onChange={(e) => setForm({ ...form, startDate: e.target.value || null })} />
          </Field>
          <Field label="End">
            <input type="date" value={form.endDate ?? ''} onChange={(e) => setForm({ ...form, endDate: e.target.value || null })} />
          </Field>
          <Field label="Capacity (points)">
            <input type="number" min={0} step={0.5} value={form.capacity ?? ''} onChange={(e) => setForm({ ...form, capacity: toNumber(e.target.value) })} />
          </Field>
          <Field label="Status">
            <select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value as ReleaseStatus })}>
              {Object.entries(STATUS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <footer>
          {release && (
            <button type="button" className="danger" onClick={remove}>
              Delete
            </button>
          )}
          <span className="spacer" />
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="primary">Save</button>
        </footer>
      </form>
    </Modal>
  );
}
