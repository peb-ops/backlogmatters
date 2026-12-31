import { counted } from '../../shared/logic';
import type { Board, Issue, IssueKind, Item, User } from '../../shared/types';

/** Everything a project tab needs: the loaded data plus the actions shared by all tabs. */
export interface ProjectCtx {
  board: Board;
  user: User;
  /** Feature flag: whether sign-in and sharing between people are switched on. */
  accounts: boolean;
  canEdit: boolean;
  isOwner: boolean;
  issues: Map<number, Issue[]>;
  /** Unfinished items blocking each item. */
  blockers: Map<number, Item[]>;
  itemKey(item: Item): string;
  open(itemId: number): void;
  /** Runs a change, reloads the project, and reports any error. Resolves to whether it succeeded. */
  run(change: () => Promise<unknown>): Promise<boolean>;
}

export { TYPE_LABEL } from '../../shared/logic';
export const ISSUE_LABEL: Record<IssueKind, string> = {
  no_moscow: 'No priority',
  must_unscheduled: 'Must-have not scheduled',
  overdue: 'Overdue',
  unestimated: 'No size',
  missing_ac: 'No acceptance criteria',
  no_epic: 'Not in an epic',
  stale: 'Stale',
  duplicate: 'Possible duplicate',
  dep_order: 'Ranked above its blocker',
  dep_release: 'Scheduled before its blocker',
};

export function indexBoard(board: Board) {
  const issues = new Map<number, Issue[]>();
  for (const issue of board.issues) issues.set(issue.itemId, [...(issues.get(issue.itemId) ?? []), issue]);
  const byId = new Map(board.items.map((i) => [i.id, i]));
  const blockers = new Map<number, Item[]>();
  for (const d of board.dependencies) {
    const blocker = byId.get(d.blockerId);
    if (blocker && blocker.category !== 'done') blockers.set(d.blockedId, [...(blockers.get(d.blockedId) ?? []), blocker]);
  }
  return { issues, blockers };
}

/** "Sam Lee" → "SL", "sam" → "S". */
export const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('');

/** Total size of some of a project's items. `all` is every item of the project, to tell which stories have tasks. */
export const points = (items: Item[], all: Item[]) => counted(items, all).reduce((sum, i) => sum + (i.effort ?? 0), 0);

/** Choices kept in this browser. A browser can refuse to store anything; the app then works without them. */
export function recall(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function remember(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Nothing to do: see above.
  }
}
