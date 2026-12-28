import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  MeasuringStrategy,
  closestCorners,
  pointerWithin,
  useDndContext,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
  type KeyboardCode,
} from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { buildLanes, columnKind, groupByColumn, laneKey, matchesFilter, moveInRanking, sizeOf, statusOnDrop, type ColumnKind, type Lane } from '../../../shared/logic';
import type { BoardColumn, Item } from '../../../shared/types';
import { api } from '../api';
import { type ProjectCtx } from '../board';
import { Avatar, ErrorNote, Field, LabelChips, Modal, MoscowChip, progressText } from '../ui';
import { BoardConfig, NewBoard, useSave } from './BoardConfig';
import { NoSprint, SprintBar } from './Sprint';

// Space picks up and drops; Enter is left free to open the item.
const KEYS = { start: ['Space'], cancel: ['Escape'], end: ['Space'] } as Record<'start' | 'cancel' | 'end', KeyboardCode[]>;
// Droppable id of one row's part of a column.
const cellKey = (lane: string, column: number) => `${lane}|${column}`;

/** What is folded, by key: `g|` for an epic, `d|` for the finished tasks of a row, else a row. Finished work starts folded. */
interface Folds {
  isOpen(key: string, finished: boolean): boolean;
  set(key: string, finished: boolean, open: boolean): void;
}

// A folded row or epic counts only when the pointer is on it; otherwise the nearest cell is the target.
const collisions: CollisionDetection = (args) => {
  const isFold = (c: (typeof args.droppableContainers)[number]) => !!c.data.current?.open;
  const folds = pointerWithin({ ...args, droppableContainers: args.droppableContainers.filter(isFold) });
  return folds.length ? folds : closestCorners({ ...args, droppableContainers: args.droppableContainers.filter((c) => !isFold(c)) });
};

export function BoardView({ ctx }: { ctx: ProjectCtx }) {
  const { board, canEdit } = ctx;
  const storageKey = `bm.board.${board.project.id}`;
  const [chosen, setChosen] = useState(() => Number(localStorage.getItem(storageKey)));
  const [dialog, setDialog] = useState<'new' | 'configure' | 'story' | null>(null);
  const current = board.boards.find((b) => b.id === chosen) ?? board.boards[0];
  // Quick filters are not saved and reset when switching boards.
  const [search, setSearch] = useState('');
  const [onlyMine, setOnlyMine] = useState(false);
  const [onlyBugs, setOnlyBugs] = useState(false);
  const clearQuick = () => {
    setSearch('');
    setOnlyMine(false);
    setOnlyBugs(false);
  };
  const choose = (id: number) => {
    localStorage.setItem(storageKey, String(id));
    setChosen(id);
    clearQuick();
  };

  // Items as shown while a move is being saved, so a card does not jump back.
  const [pending, setPending] = useState<Item[] | null>(null);
  useEffect(() => setPending(null), [board]);
  const items = pending ?? board.items;

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates, keyboardCodes: KEYS }),
  );

  const quickActive = onlyMine || onlyBugs || search.trim() !== '';
  // Only choices that differ from the default are kept, so other work still folds when it is finished.
  const foldsKey = `bm.folds.${board.project.id}`;
  const [folded, setFolded] = useState<Record<string, boolean>>(() => JSON.parse(localStorage.getItem(foldsKey) ?? '{}'));
  useEffect(() => localStorage.setItem(foldsKey, JSON.stringify(folded)), [folded]);
  // A search opens everything it finds, and what is folded meanwhile is not kept.
  const [found, setFound] = useState<Record<string, boolean>>({});
  useEffect(() => setFound({}), [search, onlyMine, onlyBugs]);
  const folds: Folds = {
    isOpen: (key, finished) => (quickActive ? (found[key] ?? true) : (folded[key] ?? !finished)),
    set: (key, finished, open) => {
      if (quickActive) return setFound((f) => ({ ...f, [key]: open }));
      setFolded(({ [key]: _, ...rest }) => (open === !finished ? rest : { ...rest, [key]: open }));
    },
  };
  const holding = useRef(0);
  const stopHolding = () => window.clearTimeout(holding.current);
  useEffect(() => stopHolding, []);
  const onDragOver = ({ over }: DragOverEvent) => {
    stopHolding();
    const open = over?.data.current?.open;
    if (open) holding.current = window.setTimeout(open, 500);
  };

  const savedFilter = !!current && Object.values(current.filter).some((v) => v?.length);
  // Scrum boards show only the active sprint; Kanban boards ignore sprints.
  const scrum = current?.kind === 'scrum';
  const sprint = board.releases.find((r) => r.status === 'active');
  // "Clear done" on a Kanban board hides items that were done when it was pressed.
  const cleared = (i: Item) => !scrum && !!current?.clearedAt && !!i.doneAt && i.doneAt <= current.clearedAt;
  const toClear = current && !scrum ? items.filter((i) => i.doneAt && !cleared(i) && matchesFilter(i, current.filter)) : [];
  const toClearCount = toClear.filter((i) => i.type === 'story' || current!.columns.some((c) => c.statusIds.includes(i.statusId))).length;
  const shown = useMemo(() => {
    if (!current) return [];
    const q = search.trim().toLowerCase();
    // A story is in the sprint when it or one of its tasks is.
    const inSprint = new Set(items.filter((i) => i.releaseId === sprint?.id).flatMap((i) => [i.id, i.storyId]));
    return items.filter(
      (i) =>
        (!scrum || inSprint.has(i.id)) &&
        !cleared(i) &&
        matchesFilter(i, current.filter) &&
        (!onlyMine || i.assigneeId === ctx.user.id) &&
        (!onlyBugs || i.type === 'bug') &&
        (!q || i.title.toLowerCase().includes(q) || ctx.itemKey(i).toLowerCase().includes(q)),
    );
  }, [current, items, search, onlyMine, onlyBugs, scrum, sprint]);
  // Per column across all lanes (for WIP counts), then per lane and column.
  const groups = useMemo(() => (current ? groupByColumn(current.columns, shown.filter((i) => i.type !== 'story')) : new Map<number, Item[]>()), [current, shown]);
  // A shown task brings its story along, so that its row has a name.
  const stories = useMemo(() => {
    const ids = new Set<number | null>(shown.map((i) => i.id));
    for (const i of [...groups.values()].flat()) ids.add(i.storyId);
    return items.filter((i) => i.type === 'story' && ids.has(i.id));
  }, [items, shown, groups]);
  const lanes = useMemo(() => buildLanes([...stories, ...[...groups.values()].flat()], board.epics), [stories, groups, board.epics]);
  const cells = useMemo(() => {
    const map = new Map<string, Item[]>();
    for (const [columnId, list] of groups)
      for (const i of list) {
        const key = cellKey(laneKey(i), columnId);
        map.set(key, [...(map.get(key) ?? []), i]);
      }
    return map;
  }, [groups]);
  const shownCount = [...groups.values()].reduce((n, g) => n + g.length, stories.length);

  function onDragEnd({ active, over }: DragEndEvent) {
    stopHolding();
    if (!current || !over || over.data.current?.open) return;
    const item = items.find((i) => i.id === active.id)!;
    // The drop target is either a cell (string id) or a card in one (number id).
    const overItem = typeof over.id === 'string' ? null : Number(over.id);
    const target = overItem == null ? String(over.id) : [...cells].find(([, list]) => list.some((i) => i.id === overItem))?.[0];
    if (!target) return;
    const split = target.lastIndexOf('|');
    const laneId = target.slice(0, split);
    const column = current.columns.find((c) => c.id === Number(target.slice(split + 1)))!;
    const patch = laneId === laneKey(item) ? {} : lanes.find((l) => l.key === laneId)?.patch;
    if (!patch) return;
    const statusId = statusOnDrop(column, board.statuses, item.statusId);

    // Within a cell, dragging downwards lands after the card it is dropped on; otherwise before it.
    const list = (cells.get(target) ?? []).map((i) => i.id);
    const from = list.indexOf(item.id);
    const after = overItem != null && from >= 0 && from < list.indexOf(overItem);
    const ranking = items.map((i) => i.id);
    const newRanking = moveInRanking(ranking, item.id, overItem, after);
    const rankChanged = newRanking.some((id, index) => id !== ranking[index]);
    const change = { ...patch, ...(statusId !== item.statusId ? { statusId } : {}) };
    if (!Object.keys(change).length && !rankChanged) return;

    // Until the reload, guess the done time so a cleared card moved back into done does not vanish meanwhile.
    const { category } = board.statuses.find((s) => s.id === statusId)!;
    const doneAt = category !== 'done' ? null : item.doneAt && item.category === 'done' ? item.doneAt : new Date().toISOString();
    const byId = new Map(items.map((i) => [i.id, i]));
    setPending(newRanking.map((id) => (id === item.id ? { ...item, ...change, category, doneAt } : byId.get(id)!)));
    ctx.run(async () => {
      if (Object.keys(change).length) await api('PATCH', `/items/${item.id}`, change);
      if (rankChanged) await api('PUT', `/projects/${board.project.id}/rank`, { itemIds: newRanking });
    });
  }

  const clearDone = () => {
    const n = toClearCount;
    if (confirm(`Hide ${n} done item${n === 1 ? '' : 's'} from this board? They stay in the backlog.`))
      ctx.run(() => api('POST', `/projects/${board.project.id}/boards/${current!.id}/clear`));
  };

  const picker = (
    <div className="toolbar">
      {board.boards.length > 0 && (
        <select value={current?.id} onChange={(e) => choose(Number(e.target.value))} aria-label="Board">
          {board.boards.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
      )}
      {canEdit && <button onClick={() => setDialog('new')}>New board</button>}
      {canEdit && current && <button onClick={() => setDialog('configure')}>Configure board</button>}
      {savedFilter && <span className="chip muted">Filtered</span>}
      {canEdit && current?.kind === 'kanban' && (
        <button onClick={clearDone} disabled={!toClearCount}>
          Clear done
        </button>
      )}
      {current && (
        <>
          <span className="spacer" />
          <input type="search" placeholder="Search cards" aria-label="Search cards" value={search} onChange={(e) => setSearch(e.target.value)} />
          {ctx.accounts && (
            <button aria-pressed={onlyMine} className={onlyMine ? 'pressed' : ''} onClick={() => setOnlyMine(!onlyMine)}>
              Only mine
            </button>
          )}
          <button aria-pressed={onlyBugs} className={onlyBugs ? 'pressed' : ''} onClick={() => setOnlyBugs(!onlyBugs)}>
            Only bugs
          </button>
          {canEdit && (
            <button className="primary" onClick={() => setDialog('story')}>
              Add a story
            </button>
          )}
        </>
      )}
    </div>
  );

  const dialogs = (
    <>
      {dialog === 'new' && <NewBoard ctx={ctx} onClose={() => setDialog(null)} onCreated={choose} />}
      {dialog === 'story' && <NewStory ctx={ctx} releaseId={scrum ? (sprint?.id ?? null) : null} onClose={() => setDialog(null)} />}
      {dialog === 'configure' && current && <BoardConfig key={current.id} ctx={ctx} def={current} onClose={() => setDialog(null)} />}
    </>
  );

  if (!current)
    return (
      <>
        {picker}
        <p className="empty">No boards yet.</p>
        {dialogs}
      </>
    );

  if (scrum && !sprint)
    return (
      <>
        {picker}
        <NoSprint ctx={ctx} />
        {dialogs}
      </>
    );

  return (
    <>
      {picker}
      {scrum && sprint && <SprintBar ctx={ctx} sprint={sprint} />}
      {shownCount === 0 && (savedFilter || quickActive) && (
        <p className="empty">
          No items match these filters.{' '}
          {quickActive && (
            <button className="link" onClick={clearQuick}>
              Clear quick filters
            </button>
          )}
        </p>
      )}
      <DndContext
        sensors={sensors}
        collisionDetection={collisions}
        // Rows that open during a drag move everything below them.
        measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
        onDragOver={onDragOver}
        onDragEnd={onDragEnd}
        onDragCancel={stopHolding}
      >
          <div className="kanban" style={{ '--columns': current.columns.length } as CSSProperties}>
            <div className="lane-row lane-heads">
              <section className="kanban-column" aria-label="Stories">
                <ColumnHeader column={{ name: 'Stories', wipLimit: null }} count={stories.length} />
              </section>
              {current.columns.map((column) => (
                <section key={column.id} className={`kanban-column kind-${columnKind(column, board.statuses)}`} aria-label={column.name}>
                  <ColumnHeader column={column} count={groups.get(column.id)!.length} />
                </section>
              ))}
            </div>
            {!board.epics.length
              ? lanes.map((lane) => (
                  <section key={lane.key} className="lane" aria-label={`Lane ${lane.name}`}>
                    <LaneRow ctx={ctx} lane={lane} columns={current.columns} cells={cells} folds={folds} />
                  </section>
                ))
              : [...new Map(lanes.map((l) => [(l.group ?? l).key, l.group ?? l])).values()].map(({ key, name }) => (
                  <LaneGroup
                    key={key}
                    ctx={ctx}
                    name={name}
                    lanes={lanes.filter((l) => (l.group ?? l).key === key)}
                    columns={current.columns}
                    cells={cells}
                    folds={folds}
                  />
                ))}
          </div>
      </DndContext>
      {dialogs}
    </>
  );
}

interface RowProps {
  ctx: ProjectCtx;
  columns: BoardColumn[];
  cells: Map<string, Item[]>;
  folds: Folds;
}

const tasksIn = (ctx: ProjectCtx, lanes: Lane[]) => {
  const keys = new Set(lanes.map((l) => l.key));
  return ctx.board.items.filter((i) => i.type !== 'story' && keys.has(laneKey(i)));
};
const storyIn = (ctx: ProjectCtx, lane: Lane) => (lane.patch.storyId == null ? undefined : ctx.board.items.find((i) => i.id === lane.patch.storyId));

const isDone = (item: Item) => item.category === 'done';
const isFinished = (ctx: ProjectCtx, lane: Lane) => {
  const story = storyIn(ctx, lane);
  const tasks = tasksIn(ctx, [lane]);
  return story ? isDone(story) : tasks.length > 0 && tasks.every(isDone);
};

/** Lets a task that is held over something folded open it. By keyboard, open it before picking the task up. */
function useHoldToOpen(key: string, folded: boolean, open: () => void) {
  const { activatorEvent } = useDndContext();
  return useDroppable({ id: `fold|${key}`, disabled: !folded || !(activatorEvent instanceof PointerEvent), data: { open } }).setNodeRef;
}

/** An epic's bar, which folds the rows under it. */
function LaneGroup({ name, lanes, ...row }: RowProps & { name: string; lanes: Lane[] }) {
  const key = `g|${lanes[0].group!.key}`;
  const finished = lanes.every((l) => isFinished(row.ctx, l));
  const open = row.folds.isOpen(key, finished);
  const toggle = () => row.folds.set(key, finished, !open);
  const holdRef = useHoldToOpen(key, !open, toggle);
  const stories = lanes.map((l) => storyIn(row.ctx, l)).filter((s) => !!s);
  const tasks = tasksIn(row.ctx, lanes);
  const epic = row.ctx.board.epics.find((e) => e.id === lanes[0].patch.epicId);
  return (
    <section className="lane" aria-label={`Lane ${name}`}>
      <header>
        <button ref={holdRef} className={`epic-bar ${epic ? '' : 'none'}`} aria-expanded={open} onClick={toggle}>
          <Chevron />
          {epic && <span className="dot" style={{ background: epic.color }} />}
          <strong>{name}</strong>
          <span>
            {stories.length} {stories.length === 1 ? 'story' : 'stories'}
          </span>
          <span className="spacer" />
          <span>{tasks.length ? progressText(tasks, 'tasks') : progressText(stories, 'stories')}</span>
        </button>
      </header>
      {open && lanes.map((lane) => <LaneRow key={lane.key} lane={lane} {...row} />)}
    </section>
  );
}

/** A story and its tasks, or the tasks without a story. Folded, it shows one block per task. */
function LaneRow({ ctx, lane, columns, cells, folds }: RowProps & { lane: Lane }) {
  const name = lane.group ? `${lane.group.name}, ${lane.name}` : lane.name;
  const story = storyIn(ctx, lane);
  const tasks = tasksIn(ctx, [lane]);
  const finished = isFinished(ctx, lane);
  const open = folds.isOpen(lane.key, finished);
  const toggle = () => folds.set(lane.key, finished, !open);
  const holdRef = useHoldToOpen(lane.key, !open, toggle);
  if (!open)
    return (
      <div className="lane-row">
        <button ref={holdRef} className="folded-row" aria-expanded={false} onClick={toggle}>
          <span className="folded-name">
            <Chevron />
            <strong>{lane.name}</strong>
            <span className="card-facts">{story && !tasks.length ? ctx.board.statuses.find((s) => s.id === story.statusId)?.name : progressText(tasks)}</span>
          </span>
          {columns.map((c) => (
            <span key={c.id} className={`blocks kind-${columnKind(c, ctx.board.statuses)}`} aria-hidden="true">
              {cells.get(cellKey(lane.key, c.id))?.map((i) => <span key={i.id} />)}
            </span>
          ))}
        </button>
      </div>
    );
  return (
    <div className="lane-row">
      <div className="lane-cell story-cell" role="group" aria-label={`Stories, ${name}`}>
        <button className="ghost fold" aria-label={`Fold ${lane.name}`} aria-expanded onClick={toggle}>
          <Chevron />
        </button>
        {story ? (
          <StoryCard ctx={ctx} story={story} tasks={tasks} />
        ) : (
          <div>
            <strong>{lane.name}</strong>
            {tasks.length > 0 && <div className="card-facts">{progressText(tasks)}</div>}
          </div>
        )}
      </div>
      {columns.map((c) => (
        <Cell
          key={c.id}
          ctx={ctx}
          id={cellKey(lane.key, c.id)}
          kind={columnKind(c, ctx.board.statuses)}
          label={`${c.name}, ${name}`}
          items={cells.get(cellKey(lane.key, c.id)) ?? []}
          doneOpen={folds.isOpen(`d|${lane.key}`, true)}
          onToggleDone={(open) => folds.set(`d|${lane.key}`, true, open)}
        />
      ))}
    </div>
  );
}

function Chevron() {
  return (
    <svg className="chevron" aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 2l5 5-5 5" />
    </svg>
  );
}

function ColumnHeader({ column, count }: { column: Pick<BoardColumn, 'name' | 'wipLimit'>; count: number }) {
  const over = column.wipLimit != null && count > column.wipLimit;
  return (
    <header>
      <span>{column.name}</span>
      <span className={`num ${over ? 'over-limit' : ''}`}>
        {column.wipLimit != null ? `${count} / ${column.wipLimit}` : count}
        {over && ' over limit'}
      </span>
    </header>
  );
}

interface CellProps {
  ctx: ProjectCtx;
  id: string;
  kind: ColumnKind;
  label: string;
  items: Item[];
  doneOpen: boolean;
  onToggleDone: (open: boolean) => void;
}

function Cell({ ctx, id, kind, label, items, doneOpen, onToggleDone }: CellProps) {
  const { setNodeRef, isOver } = useDroppable({ id, disabled: !ctx.canEdit });
  const finished = items.filter(isDone).length;
  const visible = doneOpen ? items : items.filter((i) => !isDone(i));
  return (
    <div ref={setNodeRef} className={`lane-cell kind-${kind} ${isOver ? 'drop' : ''}`} role="group" aria-label={label}>
      {finished > 0 && (
        <button className="finished" aria-expanded={doneOpen} onClick={() => onToggleDone(!doneOpen)}>
          {doneOpen ? 'Hide finished' : `${finished} finished`}
        </button>
      )}
      <SortableContext items={visible.map((i) => i.id)} strategy={verticalListSortingStrategy}>
        <ol className="kanban-cards">
          {visible.map((item) => (
            <Card key={item.id} ctx={ctx} item={item} />
          ))}
        </ol>
      </SortableContext>
    </div>
  );
}

const cardLabel = (ctx: ProjectCtx, item: Item, more: string) =>
  `${ctx.itemKey(item)} ${item.title}, ${ctx.board.statuses.find((s) => s.id === item.statusId)?.name}, ${item.assigneeName ?? 'unassigned'}${more}`;

/** The first cell of a story's row. It cannot be dragged: its status follows its tasks. */
function StoryCard({ ctx, story, tasks }: { ctx: ProjectCtx; story: Item; tasks: Item[] }) {
  const done = tasks.length ? tasks.filter(isDone).length / tasks.length : Number(isDone(story));
  return (
    <div className="card-item story">
      <div className="card-main">
        <button className="card-title" aria-label={cardLabel(ctx, story, `, ${progressText(tasks)}`)} onClick={() => ctx.open(story.id)}>
          {story.title}
        </button>
        <svg className="ring" aria-hidden="true" width="32" height="32" viewBox="0 0 36 36" fill="none" strokeWidth="5">
          <circle cx="18" cy="18" r="15" />
          {done > 0 && <circle className="done" cx="18" cy="18" r="15" pathLength="1" strokeDasharray={`${done} 1`} transform="rotate(-90 18 18)" />}
        </svg>
      </div>
      <Facts ctx={ctx} item={story}>
        <span>{ctx.itemKey(story)}</span>
        {/* Without tasks, the story has a status of its own. */}
        {!tasks.length && <span>{ctx.board.statuses.find((s) => s.id === story.statusId)?.name}</span>}
        <span>{progressText(tasks)}</span>
      </Facts>
    </div>
  );
}

function Card({ ctx, item }: { ctx: ProjectCtx; item: Item }) {
  const sortable = useSortable({ id: item.id, disabled: !ctx.canEdit });
  const story = ctx.board.items.find((i) => i.id === item.storyId);
  const { onKeyDown, ...listeners } = sortable.listeners ?? {};
  return (
    <li
      ref={sortable.setNodeRef}
      style={{ transform: CSS.Transform.toString(sortable.transform), transition: sortable.transition }}
      className={`card-item ${sortable.isDragging ? 'dragging' : ''}`}
      {...sortable.attributes}
      {...listeners}
      tabIndex={0}
      role="button"
      aria-label={cardLabel(ctx, item, story ? `, part of ${story.title}` : '')}
      onClick={() => ctx.open(item.id)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !sortable.isDragging) ctx.open(item.id);
        else onKeyDown?.(e);
      }}
    >
      <div className="card-main">
        <span className="card-title">{item.title}</span>
        <span className="card-key">{ctx.itemKey(item)}</span>
      </div>
      <Facts ctx={ctx} item={item} />
    </li>
  );
}

/** The small second line of a card, with only what is set; when empty it takes no space. */
function Facts({ ctx, item, children }: { ctx: ProjectCtx; item: Item; children?: ReactNode }) {
  const blockers = ctx.blockers.get(item.id) ?? [];
  const size = sizeOf(item.effort);
  return (
    <div className="card-facts">
      {children}
      {item.type === 'bug' && <span className="chip type-bug">Bug</span>}
      {blockers.length > 0 && (
        <span className="chip warn" title={`Blocked by ${blockers.map((b) => ctx.itemKey(b)).join(', ')}`}>
          Blocked
        </span>
      )}
      {item.moscow && <MoscowChip moscow={item.moscow} />}
      {size && (
        <span className="num" title={`Size ${size.name}`}>
          {size.name}
        </span>
      )}
      <LabelChips ids={item.labelIds} labels={ctx.board.labels} />
      {item.commentCount > 0 && (
        <span className="num" role="img" aria-label={`${item.commentCount} comment${item.commentCount === 1 ? '' : 's'}`}>
          💬 {item.commentCount}
        </span>
      )}
      {item.assigneeName && <Avatar name={item.assigneeName} />}
    </div>
  );
}

/** Asks for a title, then opens the new story in the ticket for the rest. */
function NewStory({ ctx, releaseId, onClose }: { ctx: ProjectCtx; releaseId: number | null; onClose: () => void }) {
  const [title, setTitle] = useState('');
  const [epicId, setEpicId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const { error, save } = useSave(ctx);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const made = await save(() => api<Item>('POST', `/projects/${ctx.board.project.id}/items`, { type: 'story', title, epicId, releaseId }));
    setBusy(false);
    if (!made) return;
    onClose();
    ctx.open(made.id);
  };
  return (
    <Modal title="Add a story" onClose={onClose}>
      <form onSubmit={submit}>
        <Field label="Title" hint="Something a user can do when it is finished.">
          <input required maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} autoFocus />
        </Field>
        {ctx.board.epics.length > 0 && (
          <Field label="Epic">
            <select value={epicId ?? ''} onChange={(e) => setEpicId(e.target.value ? Number(e.target.value) : null)}>
              <option value="">No epic</option>
              {ctx.board.epics.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.title}
                </option>
              ))}
            </select>
          </Field>
        )}
        <ErrorNote message={error} />
        <footer>
          <span className="spacer" />
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={busy}>
            Add
          </button>
        </footer>
      </form>
    </Modal>
  );
}
