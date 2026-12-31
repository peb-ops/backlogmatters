import { useEffect, useState } from 'react';
import type { SearchOptions, SearchPage, SearchResult } from '../../../shared/types';
import { api, useAction } from '../api';
import { TYPE_LABEL } from '../board';
import { Avatar, ErrorNote, LabelChips } from '../ui';

const FILTERS = [
  ['label', 'labels'],
  ['status', 'statuses'],
  ['assignee', 'assignees'],
] as const;

/** `query` is the part of the address after "?", so results survive a reload and the Back button. */
export function Search({ query }: { query: string }) {
  const [options, setOptions] = useState<SearchOptions | null>(null);
  const load = useAction();
  useEffect(() => {
    load.run(() => api<SearchOptions>('GET', '/search-options').then(setOptions));
  }, []);

  const params = new URLSearchParams(query);
  const setFilter = (name: string, value: string) => {
    if (value) params.set(name, value);
    else params.delete(name);
    location.hash = `#/search?${params}`;
  };
  const searching = ['q', ...FILTERS.map(([name]) => name)].some((name) => params.get(name)?.trim());

  return (
    <>
      <div className="heading">
        <h1>Search</h1>
      </div>
      <div className="toolbar">
        {FILTERS.map(([name, plural]) => {
          const value = params.get(name) ?? '';
          const names = options?.[plural] ?? [];
          return (
            <select key={name} aria-label={`Filter by ${name}`} value={value} onChange={(e) => setFilter(name, e.target.value)}>
              <option value="">All {plural}</option>
              {value && !names.includes(value) && <option>{value}</option>}
              {names.map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          );
        })}
      </div>
      <ErrorNote message={load.error} />
      {searching ? <Results key={query} query={query} /> : <p className="empty">Type a word or an item key in the search box at the top, or pick a filter. It looks in all your projects.</p>}
    </>
  );
}

function Results({ query }: { query: string }) {
  const [items, setItems] = useState<SearchResult[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const load = useAction();
  const more = () =>
    load.run(async () => {
      const page = await api<SearchPage>('GET', `/search?${query}&offset=${items.length}`);
      setItems([...items, ...page.items]);
      setTotal(page.total);
    });
  useEffect(() => {
    more();
  }, []);

  return (
    <>
      <p className="muted" role="status">
        {total == null ? (load.busy ? 'Searching…' : '') : total === 0 ? 'No items match. Try fewer words or another filter.' : `${total} ${total === 1 ? 'item' : 'items'}`}
      </p>
      <ErrorNote message={load.error} />
      <ol className="rows results">
        {items.map((item) => (
          <li key={item.id} className={`row ${item.category === 'done' ? 'done' : ''}`}>
            <span className="chip quiet">{TYPE_LABEL[item.type]}</span>
            <a className="title" href={`#/p/${item.projectId}/backlog/${item.id}`}>
              <span className="muted">{item.key}</span> {item.title}
            </a>
            {item.projectArchived && <span className="chip muted">Archived</span>}
            <span className="muted">{item.projectName}</span>
            <LabelChips ids={item.labelIds} labels={item.labelIds.map((id, i) => ({ id, projectId: item.projectId, name: item.labels[i] }))} />
            {item.assigneeName && <Avatar name={item.assigneeName} />}
            <span className="chip">{item.statusName}</span>
          </li>
        ))}
      </ol>
      {total != null && items.length < total && (
        <button onClick={more} disabled={load.busy}>
          Show more
        </button>
      )}
    </>
  );
}
