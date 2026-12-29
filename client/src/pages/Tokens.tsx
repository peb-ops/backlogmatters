import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { AccessToken } from '../../../shared/types';
import { api, useAction } from '../api';
import { ErrorNote, Field } from '../ui';

const NEW = { name: '', readOnly: true, expiresInDays: 90 as number | null };
const day = (at: string) => new Date(at).toLocaleDateString();

/** The signed-in person's own access tokens. */
export function Tokens() {
  const [tokens, setTokens] = useState<AccessToken[]>([]);
  const [form, setForm] = useState(NEW);
  const [created, setCreated] = useState<{ id: number; token: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const action = useAction();
  const reload = useCallback(async () => setTokens(await api<AccessToken[]>('GET', '/auth/tokens')), []);
  useEffect(() => {
    action.run(reload);
  }, [reload]);

  const create = (e: FormEvent) => {
    e.preventDefault();
    action.run(async () => {
      setCreated(await api<{ id: number; token: string }>('POST', '/auth/tokens', form));
      setCopied(false);
      setForm(NEW);
      await reload();
    });
  };
  const revoke = (t: AccessToken) =>
    confirm(`Revoke '${t.name}'? Anything that uses it stops working at once.`) &&
    action.run(async () => {
      await api('DELETE', `/auth/tokens/${t.id}`);
      if (created?.id === t.id) setCreated(null);
      await reload();
    });

  return (
    <section className="card tokens-card">
      <h2>Access tokens</h2>
      <p className="muted">
        Let a script or assistant work as you, without your password. A token can open the same projects as you, but not administration, backups or
        your account.
      </p>
      <form onSubmit={create}>
        <Field label="Name">
          <input required maxLength={80} placeholder="What it is for" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </Field>
        <Field label="Access">
          <select value={form.readOnly ? 'read' : 'write'} onChange={(e) => setForm({ ...form, readOnly: e.target.value === 'read' })}>
            <option value="read">Read only</option>
            <option value="write">Read and write</option>
          </select>
        </Field>
        <Field label="Expires">
          <select value={form.expiresInDays ?? ''} onChange={(e) => setForm({ ...form, expiresInDays: Number(e.target.value) || null })}>
            <option value="30">In 30 days</option>
            <option value="90">In 90 days</option>
            <option value="365">In a year</option>
            <option value="">Never</option>
          </select>
        </Field>
        {/* A second token would replace one that has not been copied yet. */}
        <button className="primary" disabled={action.busy || !!created}>
          Create token
        </button>
      </form>
      <ErrorNote message={action.error} />
      {created && (
        <div className="new-token" role="status">
          <p>
            <strong>Copy this token now.</strong> It will not be shown again.
          </p>
          <input readOnly aria-label="New token" value={created.token} onFocus={(e) => e.target.select()} />
          {/* Browsers only offer the clipboard on https and localhost; elsewhere the field is copied by hand. */}
          {navigator.clipboard && (
            <button onClick={() => action.run(() => navigator.clipboard.writeText(created.token).then(() => setCopied(true)))}>{copied ? 'Copied' : 'Copy'}</button>
          )}
          <button onClick={() => setCreated(null)}>Done</button>
        </div>
      )}
      {tokens.length > 0 && (
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Access</th>
              <th>Created</th>
              <th>Expires</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {tokens.map((t) => (
              <tr key={t.id}>
                <td>{t.name}</td>
                <td>{t.readOnly ? 'Read only' : 'Read and write'}</td>
                <td>{day(t.createdAt)}</td>
                <td>{!t.expiresAt ? 'Never' : Date.parse(t.expiresAt) <= Date.now() ? 'Expired' : day(t.expiresAt)}</td>
                <td className="actions">
                  <button aria-label={`Revoke ${t.name}`} onClick={() => revoke(t)}>
                    Revoke
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
