import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCorners,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type KeyboardCode,
} from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useEffect, useMemo, useState } from 'react';
import { buildLanes, groupByColumn, laneKey, matchesFilter, moveInRanking, sizeOf, statusOnDrop, type Lane } from '../../../shared/logic';
import type { BoardColumn, Item } from '../../../shared/types';
import { api } from '../api';
import { TYPE_LABEL, type ProjectCtx } from '../board';
import { Avatar, LabelChips, MoscowChip, StoryProgress, progressText } from '../ui';
import { BoardConfig, NewBoard } from './BoardConfig';
import { NoSprint, SprintBar } from './Sprint';

// Space picks up and drops; Enter is left free to open the item.
const KEYS = { start: ['Space'], cancel: ['Escape'], end: ['Space'] } as Record<'start' | 'cancel' | 'end', KeyboardCode[]>;
// Droppable id of one lane's part of a column. Without swimlanes there is one lane with key ''.
const cellKey = (lane: string, column: number | 'stories') => `${lane}|${column}`;
// The fixed first column. Stories stay in it, because their status follows their tasks.
const STORIES = { id: 'stories' as const, name: 'Stories', wipLimit: null };

export function BoardView({ ctx }: { ctx: ProjectCtx }) {
  const { board, canEdit } = ctx;
  const storageKey = `bm.board.${board.project.id}`;
  const [chosen, setChosen] = useState(() => Number(localStorage.getItem(storageKey)));
  const [dialog, setDialog] = useState<'new' | 'configure' | null>(null);
  const current = board.boards.find((b) => b.id === chosen) ?? board.boards[0];
  // Quick filters and collapsed lanes are not saved and reset when switching boards.
  const [search, setSearch] = useState('');
  const [onlyMine, setOnlyMine] = useState(false);
  const [onlyBugs, setOnlyBugs] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const clearQuick = () => {
    setSearch('');
    setOnlyMine(false);
    setOnlyBugs(false);
  };
  const choose = (id: number) => {
    localStorage.setItem(storageKey, String(id));
    setChosen(id);
    clearQuick();
    setCollapsed(new Set());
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
  const savedFilter = !!current && Object.values(current.filter).some((v) => v?.length);
  const swimlanes = current?.swimlanes ?? 'none';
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
  // With a row per story, a shown task brings its story along, so that its row has a name.
  const byStory = swimlanes === 'story' || swimlanes === 'epic';
  const stories = useMemo(() => {
    const ids = new Set<number | null>(shown.map((i) => i.id));
    if (byStory) for (const i of [...groups.values()].flat()) ids.add(i.storyId);
    return items.filter((i) => i.type === 'story' && ids.has(i.id));
  }, [items, shown, groups, byStory]);
  const lanes = useMemo(() => buildLanes(swimlanes, [...stories, ...[...groups.values()].flat()], board.epics, ctx.accounts), [swimlanes, stories, groups, board.epics]);
  const cells = useMemo(() => {
    const map = new Map<string, Item[]>();
    for (const [columnId, list] of [[STORIES.id, stories] as const, ...groups])
      for (const i of list) {
        const key = cellKey(laneKey(i, swimlanes, ctx.accounts), columnId);
        map.set(key, [...(map.get(key) ?? []), i]);
      }
    return map;
  }, [stories, groups, swimlanes]);
  const shownCount = [...groups.values()].reduce((n, g) => n + g.length, stories.length);

  function onDragEnd({ active, over }: DragEndEvent) {
    if (!current || !over) return;
    const item = items.find((i) => i.id === active.id)!;
    // The drop target is either a cell (string id) or a card in one (number id).
    const overItem = typeof over.id === 'string' ? null : Number(over.id);
    const target = overItem == null ? String(over.id) : [...cells].find(([, list]) => list.some((i) => i.id === overItem))?.[0];
    if (!target) return;
    const split = target.lastIndexOf('|');
    const laneId = target.slice(0, split);
    const column = current.columns.find((c) => c.id === Number(target.slice(split + 1)))!;
    const patch = laneId === laneKey(item, swimlanes, ctx.accounts) ? {} : lanes.find((l) => l.key === laneId)?.patch;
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
    const done = board.statuses.find((s) => s.id === statusId)!.category === 'done';
    const doneAt = !done ? null : item.doneAt && item.category === 'done' ? item.doneAt : new Date().toISOString();
    const byId = new Map(items.map((i) => [i.id, i]));
    setPending(newRanking.map((id) => (id === item.id ? { ...item, ...change, doneAt } : byId.get(id)!)));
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
        </>
      )}
    </div>
  );

  const dialogs = (
    <>
      {dialog === 'new' && <NewBoard ctx={ctx} onClose={() => setDialog(null)} onCreated={choose} />}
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

  const toggle = (key: string) => {
    const next = new Set(collapsed);
    if (!next.delete(key)) next.add(key);
    setCollapsed(next);
  };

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
      <DndContext sensors={sensors} collisionDetection={closestCorners} onDragEnd={onDragEnd}>
        {swimlanes === 'none' ? (
          <div className="kanban">
            <section className="kanban-column" aria-label={STORIES.name}>
              <ColumnHeader column={STORIES} count={stories.length} />
              <Cell ctx={ctx} id={cellKey('', STORIES.id)} items={stories} disabled />
            </section>
            {current.columns.map((column) => (
              <section key={column.id} className="kanban-column" aria-label={column.name}>
                <ColumnHeader column={column} count={groups.get(column.id)!.length} />
                <Cell ctx={ctx} id={cellKey('', column.id)} items={groups.get(column.id)!} />
              </section>
            ))}
          </div>
        ) : (
          <div className="kanban lanes">
            <div className="lane-row lane-heads">
              <section className="kanban-column" aria-label={STORIES.name}>
                <ColumnHeader column={STORIES} count={stories.length} />
              </section>
              {current.columns.map((column) => (
                <section key={column.id} className="kanban-column" aria-label={column.name}>
                  <ColumnHeader column={column} count={groups.get(column.id)!.length} />
                </section>
              ))}
            </div>
            {swimlanes === 'story'
              ? lanes.map((lane) => (
                  <section key={lane.key} className="lane" aria-label={`Lane ${lane.name}`}>
                    <LaneRow ctx={ctx} lane={lane} columns={current.columns} cells={cells} byStory />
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
                    byStory={byStory}
                    open={!collapsed.has(key)}
                    onToggle={() => toggle(key)}
                  />
                ))}
          </div>
        )}
      </DndContext>
      {dialogs}
    </>
  );
}

interface RowProps {
  ctx: ProjectCtx;
  columns: BoardColumn[];
  cells: Map<string, Item[]>;
  byStory: boolean;
}

/** A heading that folds, with one row under it, or a row per story when grouped by epic. */
function LaneGroup({ name, lanes, open, onToggle, ...row }: RowProps & { name: string; lanes: Lane[]; open: boolean; onToggle: () => void }) {
  const count = lanes.flatMap((l) => [STORIES, ...row.columns].map((c) => row.cells.get(cellKey(l.key, c.id))?.length ?? 0)).reduce((n, x) => n + x, 0);
  return (
    <section className="lane" aria-label={`Lane ${name}`}>
      <header>
        <button className="ghost" aria-expanded={open} onClick={onToggle}>
          {open ? '▾' : '▸'} {name}
        </button>
        <span className="num">{count}</span>
      </header>
      {open && lanes.map((lane) => <LaneRow key={lane.key} lane={lane} {...row} />)}
    </section>
  );
}

function LaneRow({ ctx, lane, columns, cells, byStory }: RowProps & { lane: Lane }) {
  const name = lane.group ? `${lane.group.name}, ${lane.name}` : lane.name;
  return (
    <div className="lane-row">
      {[STORIES, ...columns].map((c) => (
        <div key={c.id} className="lane-cell" role="group" aria-label={`${c.name}, ${name}`}>
          <Cell
            ctx={ctx}
            id={cellKey(lane.key, c.id)}
            items={cells.get(cellKey(lane.key, c.id)) ?? []}
            disabled={!lane.patch || c.id === STORIES.id}
            empty={!byStory ? undefined : c.id === STORIES.id ? lane.name : ''}
          />
        </div>
      ))}
    </div>
  );
}

function ColumnHeader({ column, count }: { column: Pick<BoardColumn, 'name' | 'wipLimit'>; count: number }) {
  const over = column.wipLimit != null && count > column.wipLimit;
  return (
    <header>
      <span className="grow">{column.name}</span>
      <span className={`num ${over ? 'over-limit' : ''}`}>
        {column.wipLimit != null ? `${count} / ${column.wipLimit}` : count}
        {over && ' over limit'}
      </span>
    </header>
  );
}

function Cell({ ctx, id, items, disabled, empty = 'No items' }: { ctx: ProjectCtx; id: string; items: Item[]; disabled?: boolean; empty?: string }) {
  const { setNodeRef, isOver } = useDroppable({ id, disabled: !ctx.canEdit || disabled });
  return (
    <SortableContext items={items.map((i) => i.id)} strategy={verticalListSortingStrategy}>
      <ol ref={setNodeRef} className={`kanban-cards ${isOver ? 'drop' : ''}`}>
        {items.map((item) => (
          <Card key={item.id} ctx={ctx} item={item} />
        ))}
        {items.length === 0 && empty && <li className="muted">{empty}</li>}
      </ol>
    </SortableContext>
  );
}

function Card({ ctx, item }: { ctx: ProjectCtx; item: Item }) {
  const isStory = item.type === 'story';
  const sortable = useSortable({ id: item.id, disabled: !ctx.canEdit || isStory });
  const tasks = isStory ? ctx.board.items.filter((i) => i.storyId === item.id) : [];
  const story = ctx.board.items.find((i) => i.id === item.storyId);
  const epic = ctx.board.epics.find((e) => e.id === item.epicId);
  const status = ctx.board.statuses.find((s) => s.id === item.statusId)?.name;
  const blockers = ctx.blockers.get(item.id) ?? [];
  const size = sizeOf(item.effort);
  const key = ctx.itemKey(item);
  const style = {
    transform: CSS.Transform.toString(sortable.transform),
    transition: sortable.transition,
    borderLeftColor: epic?.color,
  };
  const { onKeyDown, ...listeners } = sortable.listeners ?? {};

  return (
    <li
      ref={sortable.setNodeRef}
      style={style}
      className={`card-item ${isStory ? 'story' : ''} ${epic ? 'has-epic' : ''} ${sortable.isDragging ? 'dragging' : ''}`}
      {...(isStory ? {} : sortable.attributes)}
      {...listeners}
      tabIndex={0}
      role="button"
      aria-label={`${key} ${item.title}, ${status}, ${item.assigneeName ?? 'unassigned'}${isStory ? `, ${progressText(tasks)}` : story ? `, part of ${story.title}` : ''}`}
      onClick={() => ctx.open(item.id)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !sortable.isDragging) ctx.open(item.id);
        else onKeyDown?.(e);
      }}
    >
      <div className="card-top">
        <span className="muted">{key}</span>
        {/* In the Stories column the type is known, but the status is not. */}
        <span className={`chip ${isStory ? 'muted' : `type-${item.type}`}`}>{isStory ? status : TYPE_LABEL[item.type]}</span>
        {blockers.length > 0 && (
          <span className="chip warn" title={`Blocked by ${blockers.map((b) => ctx.itemKey(b)).join(', ')}`}>
            Blocked
          </span>
        )}
      </div>
      <div className="card-title">{item.title}</div>
      {story && <div className="card-story muted">Part of {story.title}</div>}
      {isStory && <StoryProgress tasks={tasks} />}
      <LabelChips ids={item.labelIds} labels={ctx.board.labels} />
      <div className="card-bottom">
        <MoscowChip moscow={item.moscow} />
        <span className="num" title={size ? `Size ${size.name}` : 'No size yet'}>
          {size?.name ?? '–'}
        </span>
        {item.commentCount > 0 && (
          <span className="num muted" role="img" aria-label={`${item.commentCount} comment${item.commentCount === 1 ? '' : 's'}`}>
            💬 {item.commentCount}
          </span>
        )}
        <span className="grow" />
        {item.assigneeName && <Avatar name={item.assigneeName} />}
      </div>
    </li>
  );
}
