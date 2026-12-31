import { useState, type FormEvent } from 'react';
import type { Item, Release } from '../../../shared/types';
import { api } from '../api';
import { points, type ProjectCtx } from '../board';
import { ErrorNote, Field, Modal } from '../ui';
import { useSave } from './BoardConfig';
import { BurndownDialog } from '../Burndown';

const planned = (ctx: ProjectCtx) => ctx.board.releases.filter((r) => r.status === 'planned');

/** Header of a Scrum board: the active sprint, its points and Complete sprint. */
export function SprintBar({ ctx, sprint }: { ctx: ProjectCtx; sprint: Release }) {
  const [completing, setCompleting] = useState(false);
  const [chart, setChart] = useState(false);
  const items = ctx.board.items.filter((i) => i.releaseId === sprint.id);
  const done = points(items.filter((i) => i.category === 'done'), ctx.board.items);
  return (
    <div className="sprint-bar">
      <strong>{sprint.name}</strong>
      {(sprint.startDate || sprint.endDate) && (
        <span className="muted">
          {sprint.startDate ?? '…'} to {sprint.endDate ?? '…'}
        </span>
      )}
      <span className="num" title="Done points of all points in the sprint">
        {done} / {points(items, ctx.board.items)} points done
      </span>
      <span className="spacer" />
      <button onClick={() => setChart(true)}>Burndown</button>
      {chart && <BurndownDialog ctx={ctx} release={sprint} onClose={() => setChart(false)} />}
      {ctx.canEdit && <button onClick={() => setCompleting(true)}>Complete sprint</button>}
      {completing && <CompleteSprint ctx={ctx} sprint={sprint} open={items.filter((i) => i.category !== 'done')} onClose={() => setCompleting(false)} />}
    </div>
  );
}

/** Scrum board without an active sprint. */
export function NoSprint({ ctx }: { ctx: ProjectCtx }) {
  const choices = planned(ctx);
  const [id, setId] = useState(choices[0]?.id);
  const { error, save } = useSave(ctx);
  const start = (e: FormEvent) => {
    e.preventDefault();
    save(() => api('POST', `/projects/${ctx.board.project.id}/releases/${id}/start`));
  };
  return (
    <div className="empty">
      <p>No active sprint.</p>
      {ctx.canEdit &&
        (choices.length === 0 ? (
          <p className="muted">
            Create a release on the <a href={`#/p/${ctx.board.project.id}/plan`}>Plan page</a> first.
          </p>
        ) : (
          <form className="toolbar center-row" onSubmit={start}>
            <select aria-label="Release to start" value={id} onChange={(e) => setId(Number(e.target.value))}>
              {choices.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
            <button className="primary">Start sprint</button>
          </form>
        ))}
      {error && <ErrorNote message={error} />}
    </div>
  );
}

function CompleteSprint({ ctx, sprint, open, onClose }: { ctx: ProjectCtx; sprint: Release; open: Item[]; onClose: () => void }) {
  // Releases are listed by start date, so the first planned one is the next sprint.
  const choices = planned(ctx);
  const [moveTo, setMoveTo] = useState<number | null>(choices[0]?.id ?? null);
  const { error, save } = useSave(ctx);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (await save(() => api('POST', `/projects/${ctx.board.project.id}/releases/${sprint.id}/complete`, { moveTo }).then(() => true))) onClose();
  };
  return (
    <Modal title={`Complete ${sprint.name}`} onClose={onClose}>
      <form onSubmit={submit}>
        {open.length === 0 ? (
          <p>All items in this sprint are done.</p>
        ) : (
          <Field label={`${open.length === 1 ? '1 open item' : `${open.length} open items`}. Move them to:`}>
            <select value={moveTo ?? ''} onChange={(e) => setMoveTo(e.target.value ? Number(e.target.value) : null)}>
              {choices.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
              <option value="">Backlog (no release)</option>
            </select>
          </Field>
        )}
        {error && <ErrorNote message={error} />}
        <footer>
          <span className="spacer" />
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="primary">Complete sprint</button>
        </footer>
      </form>
    </Modal>
  );
}
