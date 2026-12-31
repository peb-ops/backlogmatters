import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { MOSCOW, MOSCOW_LABEL, URGENCY_LABEL, bySuggestion, effectiveUrgency, groupUnderStories, score, sizeOf, type StoryGroup } from '../../../shared/logic';
import type { Item, ItemType } from '../../../shared/types';
import { api } from '../api';
import { TYPE_LABEL, recall, remember, type ProjectCtx } from '../board';
import { Avatar, Chevron, LabelChips, Modal, MoscowChip, ScoringText, progressText } from '../ui';

export function Backlog({ ctx }: { ctx: ProjectCtx }) {
  const { board, canEdit } = ctx;
  const [search, setSearch] = useState('');
  const [epic, setEpic] = useState('all');
  const [moscow, setMoscow] = useState('all');
  const [showDone, setShowDone] = useState(false);
  const [help, setHelp] = useState(false);
  const [sort, setSort] = useState<'rank' | 'score'>('rank');
  // Order shown while a drag is being saved, so the row does not jump back.
  const [pending, setPending] = useState<Item[] | null>(null);
  useEffect(() => setPending(null), [board]);

  const ranked = pending ?? board.items;
  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = ranked.filter(
      (i) =>
        (showDone || i.category !== 'done') &&
        (epic === 'all' || (epic === 'none' ? i.epicId == null : i.epicId === Number(epic))) &&
        (moscow === 'all' || (moscow === 'none' ? i.moscow == null : i.moscow === moscow)) &&
        (!q || i.title.toLowerCase().includes(q) || ctx.itemKey(i).toLowerCase().includes(q)),
    );
    return sort === 'score' ? [...list].sort((a, b) => bySuggestion(a, b)) : list;
  }, [ranked, search, epic, moscow, showDone, sort]);

  const groups = useMemo(() => groupUnderStories(visible, ranked), [visible, ranked]);

  // Stories start folded. A filter opens what it finds, and what is folded meanwhile is not kept.
  const openKey = `bm.backlog.open.${board.project.id}`;
  const [opened, setOpened] = useState<Record<string, boolean>>(() => JSON.parse(recall(openKey) ?? '{}'));
  useEffect(() => remember(openKey, JSON.stringify(opened)), [opened]);
  const [found, setFound] = useState<Record<string, boolean>>({});
  useEffect(() => setFound({}), [search, epic, moscow]);
  const filtering = search.trim() !== '' || epic !== 'all' || moscow !== 'all';
  // A story that is only there for its tasks, such as a finished one, is open too.
  const isOpen = (story: Item) => (filtering ? found : opened)[story.id] ?? (filtering || !visible.includes(story));
  const toggle = (story: Item) => (filtering ? setFound : setOpened)((old) => ({ ...old, [story.id]: !isOpen(story) }));

  // Stories move among each other, and tasks within their story: the story of the dragged task, or null.
  const [level, setLevel] = useState<number | null>();
  const draggable = canEdit && sort === 'rank';
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  /** Puts the shown items in their new order into the same slots they held in the full ranking. */
  function saveOrder(next: StoryGroup<Item>[]) {
    const order = next.flatMap((g) => [g.item, ...g.tasks]);
    const ids = new Set(order.map((i) => i.id));
    let at = 0;
    const full = ranked.map((i) => (ids.has(i.id) ? order[at++] : i));
    setPending(full);
    ctx.run(() => api('PUT', `/projects/${board.project.id}/rank`, { itemIds: full.map((i) => i.id) }));
  }

  /** Moves a story with its tasks, or a task within its story, to the place of another. */
  function move(id: number, target: number) {
    const place = (list: Item[]) => [list.findIndex((i) => i.id === id), list.findIndex((i) => i.id === target)] as const;
    const [from, to] = place(groups.map((g) => g.item));
    if (from >= 0 && to >= 0) return saveOrder(arrayMove(groups, from, to));
    saveOrder(
      groups.map((g) => {
        const [taskFrom, taskTo] = place(g.tasks);
        return taskFrom >= 0 && taskTo >= 0 ? { ...g, tasks: arrayMove(g.tasks, taskFrom, taskTo) } : g;
      }),
    );
  }

  function onDragEnd({ active, over }: DragEndEvent) {
    setLevel(undefined);
    if (over && active.id !== over.id) move(Number(active.id), Number(over.id));
  }

  const entry = (item: Item, position: string, parent: number | null, first: Item) => ({
    ctx,
    item,
    position,
    parent,
    draggable,
    droppable: level === undefined || level === parent,
    onTop: draggable && item !== first ? () => move(item.id, first.id) : undefined,
  });

  return (
    <>
      <div className="toolbar backlog-bar">
        <input type="search" placeholder="Search title or key" value={search} onChange={(e) => setSearch(e.target.value)} />
        <select value={epic} onChange={(e) => setEpic(e.target.value)} aria-label="Filter by epic">
          <option value="all">All epics</option>
          <option value="none">No epic</option>
          {board.epics.map((e) => (
            <option key={e.id} value={e.id}>
              {e.title}
            </option>
          ))}
        </select>
        <select value={moscow} onChange={(e) => setMoscow(e.target.value)} aria-label="Filter by priority">
          <option value="all">All priorities</option>
          {MOSCOW.map((m) => (
            <option key={m} value={m}>
              {MOSCOW_LABEL[m]}
            </option>
          ))}
          <option value="none">No priority yet</option>
        </select>
        <select value={sort} onChange={(e) => setSort(e.target.value as 'rank' | 'score')} aria-label="Sort">
          <option value="rank">Your ranking</option>
          <option value="score">Suggested order</option>
        </select>
        <label className="check">
          <input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} />
          Show done
        </label>
        {filtering && (
          <button
            className="ghost"
            onClick={() => {
              setSearch('');
              setEpic('all');
              setMoscow('all');
            }}
          >
            Clear filters
          </button>
        )}
        <button className="help-button" aria-label="How priority and scores work" title="How priority and scores work" onClick={() => setHelp(true)}>
          ?
        </button>
      </div>
      {help && (
        <Modal title="How priority, urgency, size and the suggested order work" className="help" onClose={() => setHelp(false)}>
          <ScoringText />
        </Modal>
      )}
      {sort === 'score' && <p className="muted">Must-haves first, then the most benefit for the least work. Switch to “Your ranking” to drag items.</p>}
      {canEdit && <QuickAdd ctx={ctx} />}
      {visible.length === 0 && <p className="empty">{board.items.length ? 'No items match these filters.' : 'This backlog is empty. Add the first item above.'}</p>}
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragStart={({ active }) => setLevel(active.data.current!.parent)} onDragCancel={() => setLevel(undefined)} onDragEnd={onDragEnd}>
        <SortableContext items={groups.map((g) => g.item.id)} strategy={verticalListSortingStrategy}>
          {groups.length > 0 && (
            <div className="row item-row item-heads">
              <span className="position">Order</span>
              <span className="title">Title</span>
              <span>Priority</span>
              <span className="num">Size</span>
              <span className="num">Score</span>
              <span>Status</span>
            </div>
          )}
          <ol className="rows">
            {groups.map(({ item, tasks }, index) => {
              const all = board.items.filter((i) => i.storyId === item.id);
              const open = tasks.length > 0 && isOpen(item);
              return (
                <Entry
                  key={item.id}
                  {...entry(item, `${index + 1}`, null, groups[0].item)}
                  progress={
                    tasks.length > 0 ? (
                      <button className="link fold-tasks" aria-expanded={open} aria-label={`Tasks of ${item.title}: ${progressText(all)}`} onClick={() => toggle(item)}>
                        <Chevron /> {progressText(all)}
                      </button>
                    ) : (
                      all.length > 0 && <span className="chip quiet">{progressText(all)}</span>
                    )
                  }
                >
                  {open && (
                    <SortableContext items={tasks.map((t) => t.id)} strategy={verticalListSortingStrategy}>
                      <ol className="story-tasks">
                        {tasks.map((task, i) => (
                          <Entry key={task.id} {...entry(task, `${index + 1}.${i + 1}`, item.id, tasks[0])} />
                        ))}
                      </ol>
                    </SortableContext>
                  )}
                </Entry>
              );
            })}
          </ol>
        </SortableContext>
      </DndContext>
    </>
  );
}

function QuickAdd({ ctx }: { ctx: ProjectCtx }) {
  const [title, setTitle] = useState('');
  const [type, setType] = useState<ItemType>('task');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    if (await ctx.run(() => api('POST', `/projects/${ctx.board.project.id}/items`, { title, type }))) setTitle('');
  };
  return (
    <form className="toolbar" onSubmit={submit}>
      <select value={type} onChange={(e) => setType(e.target.value as ItemType)} aria-label="Type">
        {Object.entries(TYPE_LABEL).map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
      <input className="grow" placeholder="Add an item and press Enter" maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} />
      <button className="primary">Add</button>
    </form>
  );
}

interface EntryProps {
  ctx: ProjectCtx;
  item: Item;
  position: string;
  parent: number | null;
  draggable: boolean;
  droppable: boolean;
  onTop?: () => void;
  progress?: ReactNode;
  children?: ReactNode;
}

/** An item, with the tasks of a story inside it, so that they move along when it is dragged. */
function Entry(props: EntryProps) {
  const { ctx, item } = props;
  const sortable = useSortable({ id: item.id, data: { parent: props.parent }, disabled: { draggable: !props.draggable, droppable: !props.draggable || !props.droppable } });
  const style = { transform: CSS.Translate.toString(sortable.transform), transition: sortable.transition };
  const epic = ctx.board.epics.find((e) => e.id === item.epicId);
  const issues = ctx.issues.get(item.id) ?? [];
  const blockers = ctx.blockers.get(item.id) ?? [];
  const itemScore = score(item);
  const size = sizeOf(item.effort);
  const urgency = effectiveUrgency(item);

  return (
    <li ref={sortable.setNodeRef} style={style} className={sortable.isDragging ? 'dragging' : undefined}>
      <div className={`row item-row ${item.category === 'done' ? 'done' : ''}`}>
        {props.draggable ? (
          <button className="handle" aria-label={`Reorder ${item.title}`} {...sortable.attributes} {...sortable.listeners}>
            ⠿
          </button>
        ) : (
          <span className="handle" />
        )}
        <span className="position">{props.position}</span>
        <button className="link title" onClick={() => ctx.open(item.id)}>
          <span className="muted">{ctx.itemKey(item)}</span> {item.title}
        </button>
        <div className="facts-line">
          <span className="chip quiet">{TYPE_LABEL[item.type]}</span>
          {props.progress}
          {blockers.length > 0 && (
            <span className="chip warn" title={`Blocked by ${blockers.map((b) => ctx.itemKey(b)).join(', ')}`}>
              Blocked
            </span>
          )}
          {issues.length > 0 && (
            <span className="chip warn" title={issues.map((i) => i.detail).join('\n')}>
              ⚠ {issues.length}
            </span>
          )}
          {epic && (
            <span className="chip quiet">
              <span className="dot" style={{ background: epic.color }} />
              {epic.title}
            </span>
          )}
          {urgency && urgency !== 'wait' && (
            <span className={`chip urgency-${urgency}`} title={item.dueDate ? `Due ${item.dueDate}` : 'Urgency'}>
              {URGENCY_LABEL[urgency]}
            </span>
          )}
          <LabelChips ids={item.labelIds} labels={ctx.board.labels} />
          {item.assigneeName && <Avatar name={item.assigneeName} />}
        </div>
        <span className="priority">
          <MoscowChip moscow={item.moscow} />
        </span>
        <span className="num size" title={size ? `Size ${size.name}: ${size.about} (${item.effort} points)` : 'No size yet'}>
          {size?.name ?? '–'}
        </span>
        <span className="num score" title="Suggested score: benefit (priority plus urgency) for the work involved. Higher is better.">
          {itemScore ?? '–'}
        </span>
        {/* A story with tasks takes its status from them. */}
        {ctx.canEdit && !ctx.board.items.some((i) => i.storyId === item.id) ? (
          <select
            value={item.statusId}
            aria-label="Status"
            onChange={(e) => ctx.run(() => api('PATCH', `/items/${item.id}`, { statusId: Number(e.target.value) }))}
          >
            {ctx.board.statuses.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        ) : (
          <span className="chip status">{ctx.board.statuses.find((s) => s.id === item.statusId)?.name}</span>
        )}
        <button className="ghost" title="Move to top" aria-label="Move to top" onClick={props.onTop} style={{ visibility: props.onTop ? 'visible' : 'hidden' }}>
          ⤒
        </button>
      </div>
      {props.children}
    </li>
  );
}
