CREATE TABLE team_guidance_drafts (
  change_seq INTEGER PRIMARY KEY REFERENCES project_guidance_replica_changes(seq) ON DELETE CASCADE,
  revision_id TEXT NOT NULL UNIQUE REFERENCES guidance_revisions(revision_id) ON DELETE CASCADE
);
CREATE TABLE push_targets (
  partition_id TEXT NOT NULL,
  version_uuid TEXT NOT NULL,
  lineage_id TEXT NOT NULL,
  owner TEXT NOT NULL,
  object_kind TEXT NOT NULL,
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
  published_at TEXT NOT NULL,
  published_by TEXT NOT NULL,
  withdrawn_at TEXT,
  settled INTEGER NOT NULL DEFAULT 0 CHECK (settled IN (0, 1)),
  PRIMARY KEY (partition_id, version_uuid)
);
CREATE TABLE push_references (
  reference_id TEXT PRIMARY KEY,
  lineage_id TEXT NOT NULL UNIQUE,
  owner TEXT NOT NULL,
  object_kind TEXT NOT NULL,
  version_uuid TEXT NOT NULL,
  chosen_at TEXT
);
CREATE TABLE push_reference_versions (
  reference_id TEXT NOT NULL REFERENCES push_references(reference_id) ON DELETE CASCADE,
  version_uuid TEXT NOT NULL,
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
  published_at TEXT NOT NULL,
  withdrawn_at TEXT,
  PRIMARY KEY (reference_id, version_uuid)
);
CREATE TABLE publishing_replica_state (id INTEGER PRIMARY KEY CHECK(id=1), device TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT 0, applying INTEGER NOT NULL DEFAULT 0);
CREATE TABLE publishing_replica_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL);
CREATE TABLE publishing_replica_heads (key TEXT PRIMARY KEY, revision INTEGER NOT NULL);
CREATE TABLE publishing_replica_outbox (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, operation TEXT NOT NULL);
CREATE TABLE publishing_replica_conflicts (key TEXT PRIMARY KEY, event TEXT NOT NULL, reason TEXT NOT NULL, waiting INTEGER NOT NULL DEFAULT 0);
CREATE TABLE publishing_replica_resolutions (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, choice TEXT NOT NULL, local_json TEXT NOT NULL, remote_json TEXT NOT NULL);
CREATE TABLE publishing_replica_extras (key TEXT PRIMARY KEY, json TEXT NOT NULL);
CREATE TABLE publishing_replica_reasserts (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, held INTEGER NOT NULL DEFAULT 0);
INSERT INTO publishing_replica_state VALUES(1,'0f1e2d3c4b5a69788796a5b4c3d2e1f0',0,0);
CREATE INDEX context_edges_target_idx ON context_edges
    (scope_kind, scope_id, relation_type, json_extract(target_json, '$.module'), json_extract(target_json, '$.id'), edge_key);
CREATE INDEX push_targets_lineage ON push_targets(lineage_id, partition_id);
CREATE INDEX push_targets_version ON push_targets(version_uuid);
CREATE INDEX push_targets_unsettled ON push_targets(partition_id, version_uuid) WHERE settled = 0;
CREATE INDEX publishing_replica_changes_key ON publishing_replica_changes(key);
CREATE TRIGGER push_targets_published AFTER INSERT ON push_targets BEGIN INSERT INTO publishing_replica_changes(key) SELECT json_array((SELECT project_id FROM project_root),'publishing','target',NEW.partition_id||' '||NEW.version_uuid) WHERE (SELECT applying FROM publishing_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER push_targets_changed AFTER UPDATE OF published_at, published_by, withdrawn_at ON push_targets BEGIN INSERT INTO publishing_replica_changes(key) SELECT json_array((SELECT project_id FROM project_root),'publishing','target',NEW.partition_id||' '||NEW.version_uuid) WHERE (SELECT applying FROM publishing_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER push_references_registered AFTER INSERT ON push_references BEGIN INSERT INTO publishing_replica_changes(key) SELECT json_array((SELECT project_id FROM project_root),'publishing','reference',NEW.reference_id) WHERE (SELECT applying FROM publishing_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER push_references_chosen AFTER UPDATE ON push_references BEGIN INSERT INTO publishing_replica_changes(key) SELECT json_array((SELECT project_id FROM project_root),'publishing','reference',NEW.reference_id) WHERE (SELECT applying FROM publishing_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER push_reference_versions_added AFTER INSERT ON push_reference_versions BEGIN INSERT INTO publishing_replica_changes(key) SELECT json_array((SELECT project_id FROM project_root),'publishing','reference',NEW.reference_id) WHERE (SELECT applying FROM publishing_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER push_reference_versions_changed AFTER UPDATE ON push_reference_versions BEGIN INSERT INTO publishing_replica_changes(key) SELECT json_array((SELECT project_id FROM project_root),'publishing','reference',NEW.reference_id) WHERE (SELECT applying FROM publishing_replica_state WHERE id=1)=0 AND (1=1); END;
COMMIT;
PRAGMA user_version=1;
