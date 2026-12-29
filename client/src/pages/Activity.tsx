import { useEffect, useState, type KeyboardEvent, type MutableRefObject } from 'react';
import type { Comment, Item, ItemEvent } from '../../../shared/types';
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
  story: 'story',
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

/**
 * The lower part of the ticket: a comment box that is always there, and a link that unfolds comments and history, newest first.
 * `unsent` tells the ticket whether closing would throw away something written here.
 */
export function Activity({ ctx, item, unsent }: { ctx: ProjectCtx; item: Item; unsent: MutableRefObject<boolean> }) {
  const base = `/projects/${ctx.board.project.id}/items/${item.id}`;
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState<Comment | null>(null);

  useEffect(() => {
    const original = entries?.find((e) => e.kind === 'comment' && e.comment.id === editing?.id);
    unsent.current = !!draft.trim() || (original?.kind === 'comment' && original.comment.body !== editing!.body);
  });

  // Every change reloads the board, which brings a new `item`, so the list follows changes made anywhere in the ticket.
  useEffect(() => {
    if (!open) return;
    let stale = false;
    Promise.all([api<ItemEvent[]>('GET', `${base}/activity`), api<Comment[]>('GET', `${base}/comments`)]).then(
      ([events, comments]) => {
        if (stale) return;
        const all: Entry[] = [
          ...events.map((event) => ({ kind: 'event' as const, at: event.at, event })),
          ...comments.map((comment) => ({ kind: 'comment' as const, at: comment.createdAt, comment })),
        ];
        setEntries(all.sort((a, b) => b.at.localeCompare(a.at)));
        setError('');
      },
      (e) => !stale && setError(e.message),
    );
    return () => {
      stale = true;
    };
  }, [open, item]);

  const add = async () => {
    if (!draft.trim() || !(await ctx.run(() => api('POST', `${base}/comments`, { body: draft })))) return;
    setDraft('');
    setOpen(true);
  };
  const saveEdit = async () => {
    if (editing && (await ctx.run(() => api('PATCH', `${base}/comments/${editing.id}`, { body: editing.body })))) setEditing(null);
  };
  const remove = (id: number) => confirm('Delete this comment?') && ctx.run(() => api('DELETE', `${base}/comments/${id}`));
  const ctrlEnter = (submit: () => void) => (e: KeyboardEvent) => e.key === 'Enter' && (e.ctrlKey || e.metaKey) && (e.preventDefault(), submit());
  const who = (name: string | null) => (ctx.accounts ? (name ?? 'Someone') : 'You');

  return (
    <>
      {open && (
        <section className="talk" id="talk">
          <h3>Comments and history</h3>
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
                        <button type="button" className="link" onClick={() => setEditing(c)}>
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
        </section>
      )}
      <div className="say">
        {ctx.canEdit && (
          <textarea
            aria-label="Comment"
            placeholder="Write a comment"
            rows={1}
            maxLength={5000}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={ctrlEnter(add)}
          />
        )}
        {draft.trim() && (
          <button type="button" className="primary" onClick={add}>
            Add comment
          </button>
        )}
        <button type="button" className="link" aria-expanded={open} aria-controls="talk" onClick={() => setOpen(!open)}>
          {item.commentCount === 0 ? 'History' : `${item.commentCount} ${item.commentCount === 1 ? 'comment' : 'comments'} and history`}
        </button>
      </div>
    </>
  );
}
