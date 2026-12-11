-- A changes cursor refers to at most one current entry or tombstone in a team.
CREATE UNIQUE INDEX uq_team_memory_revision ON team_memory(space, revision);
DROP INDEX ix_team_memory_revision;
