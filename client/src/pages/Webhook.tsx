import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { WebhookDelivery, WebhookEvent, WebhookSettings } from '../../../shared/types';
import { api, useAction } from '../api';
import { ErrorNote, Field } from '../ui';

const EVENT_LABEL: Record<WebhookEvent, string> = {
  'item.created': 'Item created',
  'item.updated': 'Item updated',
  'item.deleted': 'Item deleted',
  'comment.added': 'Comment added',
  'sprint.started': 'Sprint started',
  'sprint.completed': 'Sprint completed',
};
const time = (at: string) => new Date(at).toLocaleString();

function Outcome({ d }: { d: WebhookDelivery }) {
  if (d.sentAt) return <span className="ok">Sent</span>;
  if (!d.attempts) return <>Waiting</>;
  return (
    <span className="error">
      Failed: {d.result}. {d.nextAt ? `Trying again ${time(d.nextAt)}` : `Gave up after ${d.attempts} attempts`}
    </span>
  );
}

/** For administrators only; the server refuses everyone else. */
export function Webhook({ projectId }: { projectId: number }) {
  const path = `/projects/${projectId}/webhook`;
  /** undefined until it is loaded; the form waits for that, or a late answer would replace what was typed. */
  const [webhook, setWebhook] = useState<WebhookSettings | null>();
  const [url, setUrl] = useState('');
  const action = useAction();
  const reload = useCallback(async () => {
    const found = await api<WebhookSettings | null>('GET', path);
    setWebhook(found);
    return found;
  }, [path]);
  const reloadAll = useCallback(async () => setUrl((await reload())?.url ?? ''), [reload]);
  useEffect(() => {
    action.run(reloadAll);
  }, [reloadAll]);

  const save = (e: FormEvent) => {
    e.preventDefault();
    action.run(async () => {
      await api('PUT', path, { url });
      await reloadAll();
    });
  };
  const remove = () =>
    confirm('Remove the webhook? Events still waiting are not sent, and a new webhook gets a new secret.') &&
    action.run(async () => {
      await api('DELETE', path);
      await reloadAll();
    });

  return (
    <section className="card" aria-labelledby="webhook-heading">
      <h2 id="webhook-heading">Webhook</h2>
      <p className="muted">Tells another program when an item is created, updated or deleted, a comment is added, or a sprint starts or completes.</p>
      {webhook === undefined && <ErrorNote message={action.error} />}
      {webhook !== undefined && (
        <form onSubmit={save}>
          <Field label="Address">
            <input required maxLength={2000} placeholder="https://example.com/hook" value={url} onChange={(e) => setUrl(e.target.value)} />
          </Field>
          {webhook && (
            <Field label="Signing secret" hint="The receiver uses it to check that a request comes from BacklogMatters. Keep it private.">
              <input readOnly value={webhook.secret} onFocus={(e) => e.target.select()} />
            </Field>
          )}
          <ErrorNote message={action.error} />
          <footer>
            {webhook && (
              <button type="button" className="danger" disabled={action.busy} onClick={remove}>
                Remove
              </button>
            )}
            <span className="spacer" />
            <button className="primary" disabled={action.busy}>
              Save
            </button>
          </footer>
        </form>
      )}
      {webhook && (
        <>
          <div className="toolbar">
            <h3>Recent deliveries</h3>
            <span className="spacer" />
            <button disabled={action.busy} onClick={() => action.run(reload)}>
              Refresh
            </button>
          </div>
          {webhook.deliveries.length === 0 ? (
            <p className="muted">Nothing sent yet.</p>
          ) : (
            <table className="deliveries">
              <thead>
                <tr>
                  <th>Event</th>
                  <th>When</th>
                  <th>Result</th>
                </tr>
              </thead>
              <tbody>
                {webhook.deliveries.map((d) => (
                  <tr key={d.id}>
                    <td>
                      {EVENT_LABEL[d.type]} <span className="muted">{d.subject}</span>
                    </td>
                    <td>{time(d.at)}</td>
                    <td>
                      <Outcome d={d} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </section>
  );
}
