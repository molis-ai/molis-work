-- The same account's sessions and devices share one vote per immutable project review.
CREATE TABLE team_approval_votes (
    space TEXT NOT NULL,
    project TEXT NOT NULL,
    review TEXT NOT NULL,
    version TEXT NOT NULL,
    user_id TEXT NOT NULL,
    choice TEXT NOT NULL,
    PRIMARY KEY (space, project, review, version, user_id)
) WITHOUT ROWID;

CREATE TRIGGER retire_team_votes AFTER UPDATE OF cleared_at ON sync_lifecycle_notices
WHEN OLD.cleared_at IS NULL AND NEW.cleared_at IS NOT NULL AND NEW.kind='TENANT' BEGIN
  DELETE FROM team_approval_votes WHERE space=NEW.space;
END;
