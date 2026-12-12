-- Only the latest text is retained. A withdrawal is a body-free tombstone.
CREATE TABLE team_memory (
  space TEXT NOT NULL,
  id TEXT NOT NULL,
  publisher TEXT NOT NULL,
  text TEXT,
  reviewed_by TEXT,
  revision INTEGER NOT NULL,
  PRIMARY KEY (space, id)
);
CREATE UNIQUE INDEX uq_team_memory_revision ON team_memory(space, revision);
