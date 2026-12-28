import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useState, type FormEvent } from 'react';
import { MOSCOW, MOSCOW_LABEL } from '../../../shared/logic';
import type { BoardDef, BoardFilter, BoardKind, Status, Swimlanes } from '../../../shared/types';
import { api } from '../api';
import { TYPE_LABEL, type ProjectCtx } from '../board';
import { ErrorNote, Field, Modal } from '../ui';

/** Calls the API and keeps any error in the dialog; on success reloads the project. */
export function useSave(ctx: ProjectCtx) {
  const [error, setError] = useState('');
  const save = async <T,>(call: () => Promise<T>): Promise<T | undefined> => {
    try {
      const result = await call();
      await ctx.run(() => Promise.resolve());
      return result;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  return { error, save };
}

export function NewBoard({ ctx, onClose, onCreated }: { ctx: ProjectCtx; onClose: () => void; onCreated: (id: number) => void }) {
  const [name, setName] = useState('');
  const [kind, setKind] = useState<BoardKind>('kanban');
  const { error, save } = useSave(ctx);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const made = await save(() => api<BoardDef>('POST', `/projects/${ctx.board.project.id}/boards`, { name, kind }));
    if (made) {
      onCreated(made.id);
      onClose();
    }
  };
  return (
    <Modal title="New board" onClose={onClose}>
      <form onSubmit={submit}>
        <Field label="Name">
          <input required maxLength={50} value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        </Field>
        <fieldset className="plain">
          <legend>Template</legend>
          <label className="check">
            <input type="radio" name="kind" checked={kind === 'kanban'} onChange={() => setKind('kanban')} />
            Kanban: one column per status
          </label>
          <label className="check">
            <input type="radio" name="kind" checked={kind === 'scrum'} onChange={() => setKind('scrum')} />
            Scrum: To do, In progress, Done
          </label>
        </fieldset>
        <ErrorNote message={error} />
        <footer>
          <span className="spacer" />
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="primary">Create</button>
        </footer>
      </form>
    </Modal>
  );
}

interface DraftColumn {
  key: string;
  id?: number;
  name: string;
  wipLimit: string;
  statusIds: number[];
}

export function BoardConfig({ ctx, def, onClose }: { ctx: ProjectCtx; def: BoardDef; onClose: () => void }) {
  const { statuses } = ctx.board;
  const [name, setName] = useState(def.name);
  const [swimlanes, setSwimlanes] = useState<Swimlanes>(def.swimlanes);
  const [columns, setColumns] = useState<DraftColumn[]>(() =>
    def.columns.map((c) => ({ key: `c${c.id}`, id: c.id, name: c.name, wipLimit: c.wipLimit == null ? '' : String(c.wipLimit), statusIds: c.statusIds })),
  );
  const [added, setAdded] = useState(0);
  const [filter, setFilter] = useState<BoardFilter>(def.filter);
  const { error, save } = useSave(ctx);
  const { board } = ctx;
  const people = [...new Set([board.project.ownerName, ...board.members.map((m) => m.displayName), ...board.items.map((i) => i.assigneeName)])]
    .filter((n): n is string => !!n)
    .sort((a, b) => a.localeCompare(b));
  const sensors = useSensors(useSensor(PointerSensor), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));

  const change = (key: string, patch: Partial<DraftColumn>) => setColumns((cs) => cs.map((c) => (c.key === key ? { ...c, ...patch } : c)));
  const mapped = new Set(columns.flatMap((c) => c.statusIds));
  const unmapped = statuses.filter((s) => !mapped.has(s.id));

  function onDragEnd({ active, over }: DragEndEvent) {
    if (!over || active.id === over.id) return;
    const keys = columns.map((c) => c.key);
    setColumns(arrayMove(columns, keys.indexOf(String(active.id)), keys.indexOf(String(over.id))));
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const body = {
      name,
      columns: columns.map((c) => ({ id: c.id, name: c.name, wipLimit: c.wipLimit.trim() ? Number(c.wipLimit) : null, statusIds: c.statusIds })),
      // Empty lists mean "no restriction"; leave them out.
      filter: Object.fromEntries(Object.entries(filter).filter(([, v]) => v?.length)),
      swimlanes,
    };
    if (await save(() => api<BoardDef>('PUT', `/projects/${ctx.board.project.id}/boards/${def.id}`, body))) onClose();
  };

  const remove = async () => {
    if (!confirm(`Delete board '${def.name}'? Items are not affected.`)) return;
    if ((await save(() => api('DELETE', `/projects/${ctx.board.project.id}/boards/${def.id}`).then(() => true))) === true) onClose();
  };

  return (
    <Modal title="Configure board" onClose={onClose}>
      <form onSubmit={submit} className="board-config">
        <Field label="Name">
          <input required maxLength={50} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Swimlanes" hint="Group cards into rows. Dragging a card into another row changes that field.">
          <select value={swimlanes} onChange={(e) => setSwimlanes(e.target.value as Swimlanes)}>
            <option value="none">None</option>
            <option value="story">Story</option>
            <option value="epic">Epic, with a row per story</option>
            <option value="assignee">Assignee</option>
            <option value="type">Type</option>
            <option value="moscow">MoSCoW</option>
          </select>
        </Field>
        <h3>Columns</h3>
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
          <SortableContext items={columns.map((c) => c.key)} strategy={verticalListSortingStrategy}>
            <ol className="plain config-columns">
              {columns.map((c) => (
                <ColumnRow
                  key={c.key}
                  column={c}
                  statuses={statuses}
                  takenElsewhere={new Set(columns.filter((o) => o.key !== c.key).flatMap((o) => o.statusIds))}
                  onChange={(patch) => change(c.key, patch)}
                  onRemove={() => setColumns((cs) => cs.filter((o) => o.key !== c.key))}
                />
              ))}
            </ol>
          </SortableContext>
        </DndContext>
        <button
          type="button"
          onClick={() => {
            setColumns((cs) => [...cs, { key: `new${added}`, name: 'New column', wipLimit: '', statusIds: [] }]);
            setAdded((n) => n + 1);
          }}
        >
          Add column
        </button>
        {unmapped.length > 0 && (
          <p className="muted">Unmapped statuses: {unmapped.map((s) => s.name).join(', ')} — items in them won’t appear on this board.</p>
        )}
        <h3>Filter</h3>
        <p className="muted">Show only matching items. Nothing ticked in a group means no restriction.</p>
        <div className="filter-groups">
          <CheckGroup
            legend="Type"
            options={Object.entries(TYPE_LABEL).map(([value, label]) => ({ value: value as keyof typeof TYPE_LABEL, label }))}
            values={filter.types}
            onChange={(types) => setFilter({ ...filter, types })}
          />
          <CheckGroup
            legend="Epic"
            options={[...board.epics.map((e) => ({ value: e.id as number | null, label: e.title })), { value: null, label: 'No epic' }]}
            values={filter.epicIds}
            onChange={(epicIds) => setFilter({ ...filter, epicIds })}
          />
          <CheckGroup
            legend="Assignee"
            options={[...people.map((n) => ({ value: n as string | null, label: n })), { value: null, label: 'Unassigned' }]}
            values={filter.assignees}
            onChange={(assignees) => setFilter({ ...filter, assignees })}
          />
          {board.labels.length > 0 && (
            <CheckGroup
              legend="Label"
              options={board.labels.map((l) => ({ value: l.id, label: l.name }))}
              values={filter.labelIds}
              onChange={(labelIds) => setFilter({ ...filter, labelIds })}
            />
          )}
          <CheckGroup
            legend="MoSCoW"
            options={[...MOSCOW.map((m) => ({ value: m as (typeof MOSCOW)[number] | null, label: MOSCOW_LABEL[m] })), { value: null, label: 'Not set' }]}
            values={filter.moscow}
            onChange={(moscow) => setFilter({ ...filter, moscow })}
          />
        </div>
        <ErrorNote message={error} />
        <footer>
          <button type="button" className="danger" onClick={remove}>
            Delete board
          </button>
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

function ColumnRow(props: {
  column: DraftColumn;
  statuses: Status[];
  takenElsewhere: Set<number>;
  onChange: (patch: Partial<DraftColumn>) => void;
  onRemove: () => void;
}) {
  const { column: c } = props;
  const sortable = useSortable({ id: c.key });
  const style = { transform: CSS.Transform.toString(sortable.transform), transition: sortable.transition };
  const toggle = (id: number, on: boolean) => props.onChange({ statusIds: on ? [...c.statusIds, id] : c.statusIds.filter((s) => s !== id) });
  return (
    <li ref={sortable.setNodeRef} style={style} className="config-column">
      <button type="button" className="handle" aria-label={`Reorder ${c.name}`} {...sortable.attributes} {...sortable.listeners}>
        ⠿
      </button>
      <div className="grow">
        <div className="toolbar">
          <input className="grow" required maxLength={30} value={c.name} aria-label="Column name" onChange={(e) => props.onChange({ name: e.target.value })} />
          <input
            type="number"
            min={1}
            max={99}
            className="wip"
            placeholder="No limit"
            aria-label={`WIP limit of ${c.name}`}
            value={c.wipLimit}
            onChange={(e) => props.onChange({ wipLimit: e.target.value })}
          />
          <button type="button" className="ghost" aria-label={`Remove ${c.name}`} onClick={props.onRemove}>
            ✕
          </button>
        </div>
        <div className="status-checks">
          {props.statuses.map((s) => (
            <label key={s.id} className="check">
              <input
                type="checkbox"
                checked={c.statusIds.includes(s.id)}
                disabled={props.takenElsewhere.has(s.id)}
                onChange={(e) => toggle(s.id, e.target.checked)}
              />
              {s.name}
            </label>
          ))}
        </div>
      </div>
    </li>
  );
}

function CheckGroup<T>(props: { legend: string; options: { value: T; label: string }[]; values: T[] | undefined; onChange: (values: T[]) => void }) {
  const values = props.values ?? [];
  return (
    <fieldset>
      <legend>{props.legend}</legend>
      {props.options.map((o) => (
        <label key={String(o.value)} className="check">
          <input
            type="checkbox"
            aria-label={`${props.legend}: ${o.label}`}
            checked={values.includes(o.value)}
            onChange={(e) => props.onChange(e.target.checked ? [...values, o.value] : values.filter((v) => v !== o.value))}
          />
          {o.label}
        </label>
      ))}
    </fieldset>
  );
}
