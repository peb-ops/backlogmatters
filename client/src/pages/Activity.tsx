import { useEffect, useState, type KeyboardEvent } from 'react';
import type { Comment, ItemEvent } from '../../../shared/types';
import { api } from '../api';
import type { ProjectCtx } from '../board';
import { ErrorNote } from '../ui';

const FIELD: Record<ItemEvent['field'], string> = {
  created: 'created',
  status: 'status',
  assignee: 'assignee',
  release: 'release',
  moscow: 'MoSCoW',
  size: 'size',
  title: 'title',
};

export function describeEvent(e: ItemEvent): string {
  if (e.field === 'created') return `created the item in ${e.newValue!.text}`;
  if (e.field === 'status' && !e.oldValue) return `In “${e.newValue!.text}” before history was recorded`;
  const text = (v: ItemEvent['oldValue']) => (v ? `“${v.text}”` : 'none');
  return `changed ${FIELD[e.field]} from ${text(e.oldValue)} to ${text(e.newValue)}`;
}

export function timeAgo(at: string, now = Date.now()): string {
  const s = Math.round((now - Date.parse(at)) / 1000);
  if (s < 60) return 'just now';
  const [n, unit] = s < 3600 ? [s / 60, 'minute'] : s < 86400 ? [s / 3600, 'hour'] : s < 86400 * 30 ? [s / 86400, 'day'] : [0, ''];
  if (!unit) return new Date(at).toLocaleDateString();
  const whole = Math.floor(n);
  return `${whole} ${unit}${whole === 1 ? '' : 's'} ago`;
}

type Entry = { kind: 'event'; at: string; event: ItemEvent } | { kind: 'comment'; at: string; comment: Comment };

/** History and comments for one item, merged newest first, with a box to add a comment on top. */
export function Activity({ ctx, itemId }: { ctx: ProjectCtx; itemId: number }) {
  const base = `/projects/${ctx.board.project.id}/items/${itemId}`;
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState<{ id: number; body: string } | null>(null);

  const load = () =>
    Promise.all([api<ItemEvent[]>('GET', `${base}/activity`), api<Comment[]>('GET', `${base}/comments`)]).then(([events, comments]) => {
      const all: Entry[] = [
        ...events.map((event) => ({ kind: 'event' as const, at: event.at, event })),
        ...comments.map((comment) => ({ kind: 'comment' as const, at: comment.createdAt, comment })),
      ];
      setEntries(all.sort((a, b) => b.at.localeCompare(a.at)));
    }, (e) => setError(e.message));
  useEffect(() => void load(), [base]);

  // ctx.run reloads the board too, which keeps the comment count on cards current.
  const change = async (call: () => Promise<unknown>) => (await ctx.run(call)) && (await load(), true);
  const add = async () => {
    if (draft.trim() && (await change(() => api('POST', `${base}/comments`, { body: draft })))) setDraft('');
  };
  const saveEdit = async () => {
    if (editing && (await change(() => api('PATCH', `${base}/comments/${editing.id}`, { body: editing.body })))) setEditing(null);
  };
  const remove = (id: number) => confirm('Delete this comment?') && change(() => api('DELETE', `${base}/comments/${id}`));
  const ctrlEnter = (submit: () => void) => (e: KeyboardEvent) => e.key === 'Enter' && (e.ctrlKey || e.metaKey) && (e.preventDefault(), submit());
  const who = (name: string | null) => (ctx.accounts ? (name ?? 'Someone') : 'You');

  return (
    <>
      {ctx.canEdit && (
        <div className="comment-box">
          <textarea
            aria-label="Comment"
            placeholder="Add a comment"
            rows={3}
            maxLength={5000}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={ctrlEnter(add)}
          />
          <button type="button" className="primary" onClick={add} disabled={!draft.trim()}>
            Add comment
          </button>
        </div>
      )}
      <ErrorNote message={error} />
      {!entries ? (
        !error && <p className="muted">Loading…</p>
      ) : !entries.length ? (
        <p className="muted">No activity yet.</p>
      ) : (
        <ul className="activity">
          {entries.map((entry) => {
            const time = (at: string) => (
              <time dateTime={at} title={new Date(at).toLocaleString()} className="muted">
                {timeAgo(at)}
              </time>
            );
            if (entry.kind === 'event') {
              const e = entry.event;
              // Status events from "none" were added by the upgrade, not by a person.
              const byUpgrade = e.field === 'status' && !e.oldValue;
              return (
                <li key={`e${e.id}`}>
                  {!byUpgrade && <strong>{who(e.userName)} </strong>}
                  {describeEvent(e)} {time(e.at)}
                </li>
              );
            }
            const c = entry.comment;
            const mine = ctx.canEdit && c.userId === ctx.user.id;
            return (
              <li key={`c${c.id}`} className="comment">
                <div>
                  <strong>{who(c.userName)}</strong> {time(c.createdAt)}
                  {c.editedAt && <span className="muted"> (edited)</span>}
                  <span className="grow" />
                  {mine && editing?.id !== c.id && (
                    <button type="button" className="link" onClick={() => setEditing({ id: c.id, body: c.body })}>
                      Edit
                    </button>
                  )}
                  {(mine || ctx.board.project.access === 'owner') && (
                    <button type="button" className="link" onClick={() => remove(c.id)}>
                      Delete
                    </button>
                  )}
                </div>
                {editing?.id === c.id ? (
                  <div className="comment-box">
                    <textarea
                      aria-label="Edit comment"
                      rows={3}
                      maxLength={5000}
                      value={editing.body}
                      onChange={(e) => setEditing({ ...editing, body: e.target.value })}
                      onKeyDown={ctrlEnter(saveEdit)}
                    />
                    <button type="button" onClick={() => setEditing(null)}>
                      Cancel
                    </button>
                    <button type="button" className="primary" onClick={saveEdit} disabled={!editing.body.trim()}>
                      Save comment
                    </button>
                  </div>
                ) : (
                  <p className="comment-body">{c.body}</p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
