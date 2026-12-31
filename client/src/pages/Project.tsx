import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Board, Project, User } from '../../../shared/types';
import { api } from '../api';
import { indexBoard, recall, remember, type ProjectCtx } from '../board';
import { Menu } from '../ui';
import { Backlog } from './Backlog';
import { BoardView } from './BoardView';
import { Epics } from './Epics';
import { Health } from './Health';
import { ItemDialog } from './ItemDialog';
import { PriorityMap } from './Map';
import { Plan } from './Plan';
import { Settings } from './Settings';

/** Address, name and icon of each page: the daily ones first. */
const PAGES = [
  ['board', 'Board', 'M4 4h4v16H4zM10 4h4v10h-4zM16 4h4v13h-4z'],
  ['backlog', 'Backlog', 'M9 6h12M9 12h12M9 18h12M4 6h.01M4 12h.01M4 18h.01'],
  ['plan', 'Plan', 'M4 5h16v16H4zM4 10h16M8 3v4M16 3v4'],
  ['epics', 'Epics', 'M12 3l9 5-9 5-9-5zM3 13l9 5 9-5'],
  ['map', 'Priority map', 'M4 4h16v16H4zM4 12h16M12 4v16'],
  ['health', 'Health', 'M3 12h4l3-8 4 16 3-8h4'],
  ['settings', 'Settings', 'M4 7h8M18 7h2M4 17h2M12 17h8M15 4v6M9 14v6'],
] as const;
const NARROW_KEY = 'bm.sidebar.narrow';
const isPage = (name: string | null) => PAGES.some(([page]) => page === name);

/** The page a project opens on when the address names none. */
export function lastPage(id: number): string {
  const page = recall(`bm.page.${id}`);
  return page && isPage(page) ? page : 'board';
}

export function Icon({ path }: { path: string }) {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={path} />
    </svg>
  );
}

/** The browser does this itself after Escape, but not after a tap outside the menu. */
function returnFocus(e: Event) {
  if ((e as ToggleEvent).newState === 'closed') document.querySelector<HTMLElement>('.pages-button')?.focus();
}

interface Props {
  id: number;
  tab: string;
  /** The item to open, when the address names one. */
  itemId: number | null;
  user: User;
  accounts: boolean;
}

export function ProjectPage({ id, tab, itemId, user, accounts }: Props) {
  const [board, setBoard] = useState<Board | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [error, setError] = useState('');
  const [openId, setOpenId] = useState<number | null>(null);
  const [narrow, setNarrow] = useState(() => recall(NARROW_KEY) === '1');
  useEffect(() => remember(NARROW_KEY, narrow ? '1' : '0'), [narrow]);
  useEffect(() => {
    if (isPage(tab)) remember(`bm.page.${id}`, tab);
  }, [id, tab]);
  useEffect(() => {
    if (itemId) setOpenId(itemId);
  }, [itemId]);
  const close = () => {
    setOpenId(null);
    // Without this, a reload would open the item again.
    if (itemId) location.replace(`#/p/${id}/${tab}`);
  };

  useEffect(() => {
    api<Project[]>('GET', '/projects').then(setProjects).catch((e) => setError(e.message));
  }, []);
  const reload = useCallback(() => api<Board>('GET', `/projects/${id}/board`).then(setBoard), [id]);
  useEffect(() => {
    reload().catch((e) => setError(e.message));
    // Also for an item from a notification: it can be newer than the board that is shown.
  }, [reload, itemId]);

  const run = useCallback(
    async (change: () => Promise<unknown>) => {
      try {
        await change();
        setError('');
        return true;
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        return false;
      } finally {
        // Reload even after a failure so the screen never shows a change that was not saved.
        await reload().catch(() => {});
      }
    },
    [reload],
  );

  const ctx = useMemo<ProjectCtx | null>(() => {
    if (!board) return null;
    return {
      board,
      user,
      accounts,
      canEdit: board.project.access !== 'viewer',
      isOwner: board.project.access === 'owner',
      ...indexBoard(board),
      itemKey: (item) => `${board.project.key}-${item.number}`,
      open: setOpenId,
      run,
    };
  }, [board, user, accounts, run]);

  if (!ctx) return error ? <p className="center error">{error}</p> : <p className="center muted">Loading…</p>;

  const { project } = ctx.board;
  const openItem = ctx.board.items.find((i) => i.id === openId);
  const flagged = ctx.issues.size;

  return (
    <div className={narrow ? 'project-page narrow' : 'project-page'}>
      <nav
        id="project-pages"
        className="sidebar"
        aria-label="Project pages"
        ref={(el) => el?.addEventListener('toggle', returnFocus)}
        onClick={(e) => (e.target as Element).closest('a, [role=menuitem]') && e.currentTarget.hidePopover()}
        {...{ popover: 'auto' }}
      >
        <Menu
          name="Switch project"
          value={project.name}
          className="ghost"
          options={[
            ...projects.filter((p) => p.id !== id && !p.archived).map((p) => ({ id: p.id, label: p.name, about: p.key, onPick: () => (location.hash = `#/p/${p.id}`) })),
            { label: 'All projects', onPick: () => (location.hash = '#/') },
          ]}
        >
          <Icon path="M3 6h6l2 3h10v10H3zM15 13l2 2 2-2" />
          <span className="name">{project.name}</span>
        </Menu>
        {PAGES.map(([name, label, icon]) => (
          <a key={name} href={`#/p/${id}/${name}`} aria-current={tab === name ? 'page' : undefined}>
            <Icon path={icon} />
            <span className="name">{label}</span>
            {name === 'health' && flagged > 0 && <span className="count">{flagged}</span>}
          </a>
        ))}
        <button className="ghost" onClick={() => setNarrow(!narrow)}>
          <Icon path={narrow ? 'M9 5l7 7-7 7' : 'M15 5l-7 7 7 7'} />
          <span className="name">{narrow ? 'Show names' : 'Hide names'}</span>
        </button>
      </nav>
      <div className="page">
        <div className="heading">
          <h1>
            <span className="chip">{project.key}</span> {project.name}
          </h1>
          {project.archived && <span className="chip muted">Archived</span>}
          {!ctx.canEdit && <span className="chip muted">Read only</span>}
        </div>
        {tab === 'board' ? (
          <BoardView ctx={ctx} />
        ) : tab === 'map' ? (
          <PriorityMap ctx={ctx} />
        ) : tab === 'plan' ? (
          <Plan ctx={ctx} />
        ) : tab === 'epics' ? (
          <Epics ctx={ctx} />
        ) : tab === 'health' ? (
          <Health ctx={ctx} />
        ) : tab === 'settings' ? (
          <Settings ctx={ctx} />
        ) : (
          <Backlog ctx={ctx} />
        )}
        {openItem && <ItemDialog key={openItem.id} ctx={ctx} item={openItem} onClose={close} />}
        {error && (
          <div className="toast" role="alert">
            {error}
            <button className="ghost" onClick={() => setError('')} aria-label="Dismiss">
              ✕
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
