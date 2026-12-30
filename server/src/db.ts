import Database from 'better-sqlite3';

// Append new entries; never edit an existing one. user_version tracks how many have run.
const MIGRATIONS: string[] = [
  `
  CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin','manager','viewer')),
    disabled INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL
  );
  CREATE TABLE projects (
    id INTEGER PRIMARY KEY,
    key TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    owner_id INTEGER NOT NULL REFERENCES users(id),
    archived INTEGER NOT NULL DEFAULT 0,
    next_number INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );
  CREATE TABLE project_members (
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('editor','viewer')),
    PRIMARY KEY (project_id, user_id)
  );
  CREATE TABLE epics (
    id INTEGER PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    color TEXT NOT NULL DEFAULT '#6b7280',
    done INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE releases (
    id INTEGER PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    start_date TEXT,
    end_date TEXT,
    capacity REAL,
    status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','active','done'))
  );
  CREATE TABLE items (
    id INTEGER PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    number INTEGER NOT NULL,
    epic_id INTEGER REFERENCES epics(id) ON DELETE SET NULL,
    release_id INTEGER REFERENCES releases(id) ON DELETE SET NULL,
    type TEXT NOT NULL DEFAULT 'story' CHECK (type IN ('story','task','bug')),
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    acceptance_criteria TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','ready','in_progress','done')),
    value INTEGER,
    urgency INTEGER,
    effort REAL,
    rank INTEGER NOT NULL,
    created_by INTEGER REFERENCES users(id),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (project_id, number)
  );
  CREATE INDEX items_project_rank ON items(project_id, rank);
  CREATE TABLE dependencies (
    blocker_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    blocked_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    PRIMARY KEY (blocker_id, blocked_id)
  );
  `,
  // Numeric value and urgency (1-10) become a MoSCoW category and an urgency level, plus an optional due date.
  `
  ALTER TABLE items RENAME COLUMN urgency TO urgency_score;
  ALTER TABLE items ADD COLUMN moscow TEXT CHECK (moscow IN ('must','should','could','wont'));
  ALTER TABLE items ADD COLUMN urgency TEXT CHECK (urgency IN ('wait','soon','now'));
  ALTER TABLE items ADD COLUMN due_date TEXT;
  UPDATE items SET
    moscow = CASE WHEN value >= 8 THEN 'must' WHEN value >= 5 THEN 'should' WHEN value >= 2 THEN 'could' WHEN value >= 1 THEN 'wont' END,
    urgency = CASE WHEN urgency_score >= 8 THEN 'now' WHEN urgency_score >= 4 THEN 'soon' WHEN urgency_score >= 1 THEN 'wait' END;
  ALTER TABLE items DROP COLUMN value;
  ALTER TABLE items DROP COLUMN urgency_score;
  `,
  // Fixed item statuses become per-project statuses, each in a category. In place: dropping items would cascade to dependencies.
  `
  CREATE TABLE statuses (
    id INTEGER PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    category TEXT NOT NULL CHECK (category IN ('todo','in_progress','done')),
    position INTEGER NOT NULL
  );
  CREATE INDEX statuses_project ON statuses(project_id, position);
  INSERT INTO statuses (project_id, name, category, position)
    SELECT p.id, d.name, d.category, d.position FROM projects p, (
      SELECT 'New' AS name, 'todo' AS category, 0 AS position UNION ALL SELECT 'Ready', 'todo', 1
      UNION ALL SELECT 'In progress', 'in_progress', 2 UNION ALL SELECT 'Done', 'done', 3
    ) d;
  -- Nullable only because SQLite cannot add a NOT NULL foreign key column; the store always sets it.
  ALTER TABLE items ADD COLUMN status_id INTEGER REFERENCES statuses(id);
  UPDATE items SET status_id = (
    SELECT s.id FROM statuses s WHERE s.project_id = items.project_id
      AND s.position = CASE items.status WHEN 'new' THEN 0 WHEN 'ready' THEN 1 WHEN 'in_progress' THEN 2 ELSE 3 END
  );
  ALTER TABLE items DROP COLUMN status;
  `,
  // Assignee: a user when accounts are on, else free text. The name is kept so it still shows after access is removed.
  `
  ALTER TABLE items ADD COLUMN assignee_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
  ALTER TABLE items ADD COLUMN assignee_name TEXT;
  `,
  // Boards: columns map project statuses. Every project gets a "Kanban" board with one column per status.
  `
  CREATE TABLE boards (
    id INTEGER PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('scrum','kanban')),
    position INTEGER NOT NULL,
    filter TEXT NOT NULL DEFAULT '{}',
    swimlanes TEXT NOT NULL DEFAULT 'none' CHECK (swimlanes IN ('none','epic','assignee','type','moscow')),
    cleared_at TEXT
  );
  CREATE INDEX boards_project ON boards(project_id, position);
  CREATE TABLE board_columns (
    id INTEGER PRIMARY KEY,
    board_id INTEGER NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    position INTEGER NOT NULL,
    wip_limit INTEGER
  );
  CREATE INDEX board_columns_board ON board_columns(board_id, position);
  CREATE TABLE board_column_statuses (
    column_id INTEGER NOT NULL REFERENCES board_columns(id) ON DELETE CASCADE,
    status_id INTEGER NOT NULL REFERENCES statuses(id) ON DELETE CASCADE,
    board_id INTEGER NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    UNIQUE (board_id, status_id)
  );
  CREATE INDEX board_column_statuses_column ON board_column_statuses(column_id);
  INSERT INTO boards (project_id, name, kind, position) SELECT id, 'Kanban', 'kanban', 0 FROM projects;
  -- Column position copies the status position, which is unique per project, so it also links each column to its status.
  INSERT INTO board_columns (board_id, name, position)
    SELECT b.id, s.name, s.position FROM boards b JOIN statuses s ON s.project_id = b.project_id;
  INSERT INTO board_column_statuses (column_id, status_id, board_id)
    SELECT c.id, s.id, b.id FROM board_columns c JOIN boards b ON b.id = c.board_id
    JOIN statuses s ON s.project_id = b.project_id AND s.position = c.position;
  `,
  // Free-form labels per project, unique by name ignoring case.
  `
  CREATE TABLE labels (
    id INTEGER PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL
  );
  CREATE UNIQUE INDEX labels_project_name ON labels(project_id, lower(name));
  CREATE TABLE item_labels (
    item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    label_id INTEGER NOT NULL REFERENCES labels(id) ON DELETE CASCADE,
    PRIMARY KEY (item_id, label_id)
  );
  CREATE INDEX item_labels_label ON item_labels(label_id);
  `,
  // At most one active release (sprint) per project. Extra active ones become planned, keeping the one that started last.
  `
  UPDATE releases SET status = 'planned' WHERE status = 'active' AND id != (
    SELECT r.id FROM releases r WHERE r.project_id = releases.project_id AND r.status = 'active'
    ORDER BY r.start_date IS NULL, r.start_date DESC, r.id DESC LIMIT 1
  );
  CREATE UNIQUE INDEX releases_one_active ON releases(project_id) WHERE status = 'active';
  `,
  // Activity history. old_value/new_value hold a JSON snapshot ({ id?, text, category?, points? }) or NULL for "none".
  `
  CREATE TABLE item_events (
    id INTEGER PRIMARY KEY,
    item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    at TEXT NOT NULL,
    field TEXT NOT NULL,
    old_value TEXT,
    new_value TEXT
  );
  CREATE INDEX item_events_item ON item_events(item_id, at);
  -- Items already done get a status event (from "none") at their last update, so their done time stays fixed.
  INSERT INTO item_events (item_id, user_id, at, field, old_value, new_value)
    SELECT i.id, NULL, i.updated_at, 'status', NULL, json_object('id', s.id, 'text', s.name, 'category', s.category)
    FROM items i JOIN statuses s ON s.id = i.status_id WHERE s.category = 'done';
  `,
  `
  CREATE TABLE comments (
    id INTEGER PRIMARY KEY,
    item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL,
    edited_at TEXT
  );
  CREATE INDEX comments_item ON comments(item_id);
  `,
  // The story a task or bug belongs to.
  `
  ALTER TABLE items ADD COLUMN story_id INTEGER REFERENCES items(id) ON DELETE SET NULL;
  CREATE INDEX items_story ON items(story_id);
  `,
  // Boards can have a row per story. Boards without rows switch to it; the column is replaced to widen its check.
  `
  ALTER TABLE boards RENAME COLUMN swimlanes TO old_swimlanes;
  ALTER TABLE boards ADD COLUMN swimlanes TEXT NOT NULL DEFAULT 'story' CHECK (swimlanes IN ('none','story','epic','assignee','type','moscow'));
  UPDATE boards SET swimlanes = old_swimlanes WHERE old_swimlanes <> 'none';
  ALTER TABLE boards DROP COLUMN old_swimlanes;
  `,
  // Every board now has rows by epic and story, so there is nothing to choose.
  `
  ALTER TABLE boards DROP COLUMN swimlanes;
  `,
  // Access tokens for scripts and assistants. No expires_at means the token does not expire.
  `
  CREATE TABLE access_tokens (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    read_only INTEGER NOT NULL CHECK (read_only IN (0,1)),
    created_at TEXT NOT NULL,
    expires_at TEXT
  );
  CREATE INDEX access_tokens_user ON access_tokens(user_id);
  `,
  // Files on items. In the database, so a backup is still one file. data is last, so lists do not read through it.
  `
  CREATE TABLE attachments (
    id INTEGER PRIMARY KEY,
    item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL,
    data BLOB NOT NULL
  );
  CREATE INDEX attachments_item ON attachments(item_id);
  `,
  // Without a comment it is about being assigned the item. It goes away with the item or the comment.
  `
  CREATE TABLE notifications (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    comment_id INTEGER REFERENCES comments(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    read_at TEXT
  );
  CREATE INDEX notifications_user ON notifications(user_id, read_at);
  CREATE INDEX notifications_item ON notifications(item_id);
  CREATE INDEX notifications_comment ON notifications(comment_id);
  `,
  // What webhooks have to send. payload is the state right after the change (for a deleted item, right before it).
  // AUTOINCREMENT, so a receiver never sees an id twice for different events.
  `
  CREATE TABLE events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    at TEXT NOT NULL,
    payload TEXT NOT NULL
  );
  CREATE INDEX events_project ON events(project_id);
  `,
  // One webhook per project. The secret is readable, because every request is signed with it.
  // next_at: when to send the event, null once it is sent or given up on. Events saved before there were webhooks have no receiver.
  `
  CREATE TABLE webhooks (
    project_id INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    url TEXT NOT NULL,
    secret TEXT NOT NULL
  );
  DELETE FROM events;
  ALTER TABLE events ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE events ADD COLUMN next_at TEXT;
  ALTER TABLE events ADD COLUMN sent_at TEXT;
  ALTER TABLE events ADD COLUMN result TEXT;
  CREATE INDEX events_next ON events(next_at) WHERE next_at IS NOT NULL;
  `,
];

/** Brings the database up to `target` migrations. Tests pass a lower target to build an old database. */
export function migrate(db: Database.Database, target = MIGRATIONS.length): void {
  const version = db.pragma('user_version', { simple: true }) as number;
  for (let i = version; i < target; i++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[i]);
      db.pragma(`user_version = ${i + 1}`);
    })();
  }
}

export function openDb(file: string): Database.Database {
  const db = new Database(file);
  db.pragma('foreign_keys = ON');
  // SQLite's own lower() only handles A to Z.
  db.function('fold', { deterministic: true }, (s) => (s == null ? null : String(s).toLowerCase()));
  migrate(db);
  return db;
}
