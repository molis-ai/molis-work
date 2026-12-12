-- Cloud team IM tables (share D1 with sync, isolated by tenant_id + room_id).
CREATE TABLE im_rooms (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  catalog_space TEXT,
  archived_at INTEGER,
  last_sequence INTEGER NOT NULL DEFAULT 0 CHECK (last_sequence >= 0),
  UNIQUE (tenant_id, project_id)
);
CREATE INDEX ix_im_rooms_tenant_updated ON im_rooms(tenant_id, updated_at DESC, id DESC);

CREATE TABLE im_threads (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES im_rooms(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  source_message_id TEXT,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX ix_im_threads_room_updated ON im_threads(room_id, updated_at DESC, id DESC);

CREATE TABLE im_messages (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  room_id TEXT NOT NULL REFERENCES im_rooms(id) ON DELETE CASCADE,
  thread_id TEXT REFERENCES im_threads(id) ON DELETE CASCADE,
  author_user_id TEXT NOT NULL,
  author_display_name TEXT NOT NULL,
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 16000),
  quote_id TEXT REFERENCES im_messages(id),
  shared_message_id TEXT REFERENCES im_messages(id),
  subjects_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(subjects_json)),
  client_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (room_id, author_user_id, client_id)
);
CREATE INDEX ix_im_messages_room_thread_seq ON im_messages(room_id, thread_id, sequence);
CREATE INDEX ix_im_messages_room_seq ON im_messages(room_id, sequence);

CREATE TABLE im_read_positions (
  user_id TEXT NOT NULL,
  room_id TEXT NOT NULL REFERENCES im_rooms(id) ON DELETE CASCADE,
  target TEXT NOT NULL, -- 'main' or 'thread:<thread_id>'
  sequence INTEGER NOT NULL CHECK (sequence >= 0),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, room_id, target)
);

-- Publishing is scoped by the authenticated project owner. Removing the
-- share revokes access but preserves discussion history for a later re-share.
CREATE TABLE im_project_shares (
  tenant_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  title TEXT NOT NULL,
  PRIMARY KEY (tenant_id,project_id)
);

-- How many times Auth has refused an account's writes to a team, counted by every request that asked. A write reads
-- the count before its own membership check and commits only while it is unchanged, so a refusal seen by any request
-- after that check began stops the write inside its own transaction (S-team-discussion).
CREATE TABLE im_member_denials (
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  denials INTEGER NOT NULL CHECK (denials > 0),
  PRIMARY KEY (tenant_id,user_id)
);

-- Failed predicates abort the D1 batch; successful requests insert zero rows.
CREATE TABLE im_transaction_guards (
  access_denied INTEGER CONSTRAINT im_access_denied CHECK(access_denied IS NULL),
  invalid_reference INTEGER CONSTRAINT im_invalid_reference CHECK(invalid_reference IS NULL)
);
