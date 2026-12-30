export type Role = 'admin' | 'manager' | 'viewer';
export type Access = 'owner' | 'editor' | 'viewer';
export type MemberRole = 'editor' | 'viewer';
export type ItemType = 'story' | 'task' | 'bug';
/** Every project status belongs to one category; app logic only ever looks at the category. */
export type StatusCategory = 'todo' | 'in_progress' | 'done';
export type ReleaseStatus = 'planned' | 'active' | 'done';
/** MoSCoW category: must have, should have, could have, won't have (this time). */
export type Moscow = 'must' | 'should' | 'could' | 'wont';
export type Urgency = 'wait' | 'soon' | 'now';
export type IssueKind =
  | 'no_moscow'
  | 'unestimated'
  | 'missing_ac'
  | 'no_epic'
  | 'stale'
  | 'overdue'
  | 'must_unscheduled'
  | 'duplicate'
  | 'dep_order'
  | 'dep_release';

export interface User {
  id: number;
  username: string;
  displayName: string;
  role: Role;
  disabled: boolean;
  createdAt: string;
}

export interface UserSummary {
  id: number;
  username: string;
  displayName: string;
}

/** An access token as listed; the token itself is only in the response that creates it. */
export interface AccessToken {
  id: number;
  name: string;
  readOnly: boolean;
  createdAt: string;
  /** Null when it does not expire. */
  expiresAt: string | null;
}

export type WebhookEvent = 'item.created' | 'item.updated' | 'item.deleted' | 'comment.added' | 'sprint.started' | 'sprint.completed';

/** One event sent, or still to be sent, to the webhook of a project. */
export interface WebhookDelivery {
  id: number;
  type: WebhookEvent;
  /** The item key or the sprint name. */
  subject: string;
  at: string;
  attempts: number;
  /** When it is tried next; null once it was sent or given up on. */
  nextAt: string | null;
  sentAt: string | null;
  /** The outcome of the last attempt, such as "HTTP 500". */
  result: string | null;
}

export interface WebhookSettings {
  url: string;
  secret: string;
  /** Newest first. */
  deliveries: WebhookDelivery[];
}

export interface AuthState {
  /** Feature flag: whether sign-in, user management and the administration page are switched on. */
  accounts: boolean;
  needsSetup: boolean;
  user: User | null;
}

export interface Project {
  id: number;
  key: string;
  name: string;
  description: string;
  ownerId: number;
  ownerName: string;
  archived: boolean;
  createdAt: string;
  access: Access;
  itemCount: number;
  openCount: number;
}

export interface Member extends UserSummary {
  role: MemberRole;
}

export interface Epic {
  id: number;
  projectId: number;
  title: string;
  description: string;
  color: string;
  done: boolean;
}

export interface Release {
  id: number;
  projectId: number;
  name: string;
  startDate: string | null;
  endDate: string | null;
  capacity: number | null;
  status: ReleaseStatus;
}

export interface Status {
  id: number;
  projectId: number;
  name: string;
  category: StatusCategory;
  position: number;
}

export interface Item {
  id: number;
  projectId: number;
  number: number;
  epicId: number | null;
  releaseId: number | null;
  /** The story this task or bug belongs to; always null for a story. A story with tasks takes its status from them. */
  storyId: number | null;
  type: ItemType;
  title: string;
  description: string;
  acceptanceCriteria: string;
  statusId: number;
  /** Read-only: the category of the item's status. */
  category: StatusCategory;
  moscow: Moscow | null;
  /** Urgency chosen by hand. The due date can raise it; see effectiveUrgency. */
  urgency: Urgency | null;
  dueDate: string | null;
  /** Points. Chosen in the app as a T-shirt size; see SIZES. */
  effort: number | null;
  rank: number;
  /** Set only when accounts are on. */
  assigneeId: number | null;
  /** The assignee's display name (accounts on) or the typed name (accounts off). */
  assigneeName: string | null;
  /** Ordered by label name. */
  labelIds: number[];
  /** When the item last became done; null unless its status is in the done category. */
  doneAt: string | null;
  commentCount: number;
  createdAt: string;
  updatedAt: string;
}

export type EventField = 'created' | 'status' | 'assignee' | 'release' | 'moscow' | 'size' | 'title' | 'story';

/** A value as it was when recorded, so it still reads right after the status or release is renamed or deleted. */
export interface EventValue {
  id?: number;
  text: string;
  /** Status values only. */
  category?: StatusCategory;
  /** Size values only. */
  points?: number;
}

/** One recorded change. A null value means "none" (unassigned, no release, ...). Created events carry the first status. */
export interface ItemEvent {
  id: number;
  itemId: number;
  userId: number | null;
  userName: string | null;
  at: string;
  field: EventField;
  oldValue: EventValue | null;
  newValue: EventValue | null;
}

export interface Comment {
  id: number;
  itemId: number;
  userId: number | null;
  userName: string | null;
  body: string;
  createdAt: string;
  /** Set when the author edits it. */
  editedAt: string | null;
}

/** A file on an item, without its content. */
export interface Attachment {
  id: number;
  itemId: number;
  userId: number | null;
  userName: string | null;
  name: string;
  /** In bytes. */
  size: number;
  createdAt: string;
}

export interface NotificationList {
  unread: number;
  /** The latest ones, newest first. */
  notifications: {
    id: number;
    kind: 'assigned' | 'comment';
    actorName: string | null;
    projectId: number;
    itemId: number;
    itemKey: string;
    itemTitle: string;
    createdAt: string;
    read: boolean;
  }[];
}

export interface Dependency {
  blockerId: number;
  blockedId: number;
}

export interface Issue {
  itemId: number;
  kind: IssueKind;
  detail: string;
}

export type BoardKind = 'scrum' | 'kanban';
export interface Label {
  id: number;
  projectId: number;
  name: string;
}


/** Saved board filter: AND across fields, OR within a field; a missing or empty field matches everything. */
export interface BoardFilter {
  types?: ItemType[];
  epicIds?: (number | null)[];
  assignees?: (string | null)[];
  labelIds?: number[];
  moscow?: (Moscow | null)[];
}

export interface BoardColumn {
  id: number;
  name: string;
  position: number;
  wipLimit: number | null;
  /** In status position order. */
  statusIds: number[];
}

/** A board configuration. Named so to avoid clashing with `Board`, the project payload. */
export interface BoardDef {
  id: number;
  projectId: number;
  name: string;
  kind: BoardKind;
  position: number;
  columns: BoardColumn[];
  filter: BoardFilter;
  clearedAt: string | null;
}

export interface Board {
  project: Project;
  epics: Epic[];
  releases: Release[];
  statuses: Status[];
  /** Ordered by position. */
  boards: BoardDef[];
  /** Sorted by name. */
  labels: Label[];
  items: Item[];
  dependencies: Dependency[];
  members: Member[];
  issues: Issue[];
}

/** An item found by search, with the names a reader needs outside its project. */
export interface SearchResult extends Item {
  /** For example WEB-12. */
  key: string;
  projectName: string;
  projectArchived: boolean;
  statusName: string;
  /** In the same order as `labelIds`. */
  labels: string[];
}

export interface SearchPage {
  items: SearchResult[];
  total: number;
  limit: number;
  offset: number;
}

/** Names to filter a search by, from the projects the user can see. */
export interface SearchOptions {
  labels: string[];
  statuses: string[];
  assignees: string[];
}

export interface ImportResult {
  items: number;
  epics: number;
  releases: number;
  dependencies: number;
  skipped: number;
}
