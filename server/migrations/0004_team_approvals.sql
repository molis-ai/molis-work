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
