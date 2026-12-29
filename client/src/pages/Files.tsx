import { useEffect, useRef, useState } from 'react';
import { MAX_FILE_BYTES } from '../../../shared/logic';
import type { Attachment, Item } from '../../../shared/types';
import { ApiError, api } from '../api';
import type { ProjectCtx } from '../board';
import { ErrorNote } from '../ui';
import { timeAgo } from './Activity';

function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  return kb < 1024 ? `${Math.round(kb)} KB` : `${(kb / 1024).toFixed(1)} MB`;
}

/** The files of an item. Adding and deleting one is saved at once, like every change in the ticket. */
export function Files({ ctx, item }: { ctx: ProjectCtx; item: Item }) {
  const base = `/projects/${ctx.board.project.id}/items/${item.id}/attachments`;
  const [files, setFiles] = useState<Attachment[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  // Every change reloads the board, which brings a new `item`.
  useEffect(() => {
    let stale = false;
    api<Attachment[]>('GET', base).then(
      (list) => {
        if (stale) return;
        setFiles(list);
        setError('');
      },
      (e) => !stale && setError(e.message),
    );
    return () => {
      stale = true;
    };
  }, [base, item]);

  const add = async (picked: File[]) => {
    setBusy(true);
    await ctx.run(async () => {
      const failed: string[] = [];
      for (const file of picked) {
        try {
          // The server checks this too; here it saves sending a large file for nothing.
          if (file.size > MAX_FILE_BYTES) throw new ApiError('This is too large. The limit is 10 MB', 413);
          await api('POST', `${base}?name=${encodeURIComponent(file.name)}`, file);
        } catch (e) {
          // Anything else means there was no answer, and the browser's own message does not help.
          failed.push(`${file.name} was not added. ${e instanceof ApiError ? e.message : 'It could not be read or sent'}.`);
        }
      }
      if (failed.length) throw new Error(failed.join(' '));
    });
    setBusy(false);
  };
  const remove = async (file: Attachment) => {
    if (!confirm(`Delete ${file.name}? This cannot be undone.`)) return;
    // The button that had the focus goes away with the file.
    if (await ctx.run(() => api('DELETE', `${base}/${file.id}`))) document.getElementById('add-files')?.focus();
  };

  if (!files.length && !ctx.canEdit && !error) return null;
  return (
    <section className="tasks" aria-label="Files">
      <h3>Files</h3>
      <ErrorNote message={error} />
      {files.length > 0 && (
        <ul>
          {files.map((f) => (
            <li key={f.id}>
              <a className="link" href={`/api${base}/${f.id}`} download={f.name}>
                {f.name}
              </a>
              <span className="muted" title={`Added ${ctx.accounts ? `by ${f.userName ?? 'someone'} ` : ''}${timeAgo(f.createdAt)}`}>
                {fileSize(f.size)}
              </span>
              {ctx.canEdit && (
                <button type="button" className="ghost" aria-label={`Delete ${f.name}`} title="Delete" onClick={() => remove(f)}>
                  ✕
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {ctx.canEdit && (
        <>
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              const picked = [...e.target.files!];
              // So the same file can be picked again after a failure.
              e.target.value = '';
              if (picked.length) add(picked);
            }}
          />
          {/* Not disabled while busy: that would take the focus away. */}
          <button type="button" id="add-files" aria-disabled={busy} onClick={() => !busy && picker.current!.click()}>
            {busy ? 'Adding…' : 'Add files'}
          </button>
        </>
      )}
    </section>
  );
}
