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

CREATE TRIGGER retire_team_memory AFTER UPDATE OF cleared_at ON sync_lifecycle_notices
WHEN OLD.cleared_at IS NULL AND NEW.cleared_at IS NOT NULL AND NEW.kind='TENANT' BEGIN
  DELETE FROM team_memory WHERE space=NEW.space;
END;
