-- Current D1 baseline v1. No in-request schema creation or old-version fallback.
CREATE TABLE sync_schema (version INTEGER PRIMARY KEY CHECK(version=1));
INSERT INTO sync_schema(version) VALUES (1);
-- Auth/Billing own permissions. Only negative observations are durable here.
CREATE TABLE team_revocations (
  space TEXT NOT NULL, user_id TEXT NOT NULL, scope TEXT NOT NULL,
  version INTEGER NOT NULL CHECK(version > 0),
  -- 1 while a standing refusal is on record: asking again and being refused again writes nothing.
  denied INTEGER NOT NULL DEFAULT 0 CHECK(denied IN (0,1)),
  PRIMARY KEY(space,user_id,scope)
) WITHOUT ROWID;

-- A batch can use the same assertion from Rust or a service-side DO.
-- No guard row is kept. A stale operation aborts the entire batch.
CREATE TABLE team_access_guard (proof TEXT NOT NULL);
CREATE TRIGGER check_team_access BEFORE INSERT ON team_access_guard BEGIN
  SELECT CASE WHEN json_type(NEW.proof,'$.versions.membership') IS NOT 'integer'
    OR json_type(NEW.proof,'$.space') IS NOT 'text'
    OR json_type(NEW.proof,'$.userId') IS NOT 'text'
    OR EXISTS (
      SELECT 1 FROM team_revocations r JOIN json_each(NEW.proof,'$.versions') e ON r.scope=e.key
      WHERE r.space=json_extract(NEW.proof,'$.space') AND r.user_id=json_extract(NEW.proof,'$.userId') AND r.version<>e.value
    ) THEN RAISE(ABORT,'TEAM_ACCESS_CHANGED') END;
  SELECT RAISE(IGNORE);
END;

CREATE TABLE sync_usage (
  space TEXT PRIMARY KEY,
  used_bytes INTEGER NOT NULL CHECK(used_bytes>=0)
);
-- Capacity published by the Worker from its operator binding in each charged write transaction.
CREATE TABLE sync_quota (
  space TEXT PRIMARY KEY,
  limit_bytes INTEGER NOT NULL CHECK(limit_bytes>=0)
);
CREATE TABLE sync_policy (
  space TEXT PRIMARY KEY,
  revision INTEGER NOT NULL,
  json TEXT NOT NULL,
  namespaces TEXT NOT NULL,
  -- Namespaces the Host declared with cascade_children: purging one of their keys purges keys filed under it.
  cascades TEXT NOT NULL DEFAULT '[]'
);
-- size<=100663296 is the physical per-object floor (blob_store::MAX_BYTES: 24 parts of 4 MiB), not the account quota.
CREATE TABLE sync_blobs (
  space TEXT NOT NULL,digest TEXT NOT NULL,size INTEGER NOT NULL CHECK(size>0 AND size<=100663296),
  ready INTEGER NOT NULL DEFAULT 0 CHECK(ready IN (0,1)),
  generation TEXT NOT NULL DEFAULT (lower(hex(randomblob(16)))),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()*1000),
  deleting INTEGER NOT NULL DEFAULT 0 CHECK(deleting IN (0,1)),
  PRIMARY KEY(space,digest),UNIQUE(space,digest,generation)
);
CREATE INDEX sync_blobs_gc ON sync_blobs(deleting,created_at);
CREATE TABLE sync_blob_parts (
  space TEXT NOT NULL,digest TEXT NOT NULL,part INTEGER NOT NULL,checksum TEXT NOT NULL,generation TEXT NOT NULL,
  PRIMARY KEY(space,digest,part),FOREIGN KEY(space,digest,generation) REFERENCES sync_blobs(space,digest,generation)
);
CREATE TRIGGER sync_blob_admission BEFORE INSERT ON sync_blobs BEGIN
  SELECT CASE WHEN COALESCE((SELECT used_bytes FROM sync_usage WHERE space=NEW.space),0)>COALESCE((SELECT limit_bytes FROM sync_quota WHERE space=NEW.space),0)-NEW.size
    THEN RAISE(ABORT,'SYNC_QUOTA_EXCEEDED') END;
END;
CREATE TRIGGER sync_blob_charge AFTER INSERT ON sync_blobs BEGIN
  INSERT INTO sync_usage VALUES(NEW.space,NEW.size) ON CONFLICT(space) DO UPDATE SET used_bytes=used_bytes+excluded.used_bytes;
END;
CREATE TRIGGER sync_blob_release AFTER DELETE ON sync_blobs BEGIN
  UPDATE sync_usage SET used_bytes=used_bytes-OLD.size WHERE space=OLD.space;
END;
CREATE TABLE sync_receipts (
  space TEXT NOT NULL,namespace TEXT NOT NULL,operation TEXT NOT NULL,fingerprint TEXT NOT NULL,
  revision INTEGER NOT NULL,key TEXT NOT NULL,base INTEGER NOT NULL,action TEXT NOT NULL,source_revision INTEGER,expires_at INTEGER,PRIMARY KEY(space,namespace,operation)
);
CREATE INDEX sync_receipts_expiry ON sync_receipts(expires_at) WHERE expires_at IS NOT NULL;
CREATE TABLE sync_gc_jobs (
  space TEXT NOT NULL,digest TEXT NOT NULL,generation TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,last_error TEXT,state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','done')),
  PRIMARY KEY(space,digest,generation)
);
CREATE INDEX sync_gc_jobs_queue ON sync_gc_jobs(state,attempts,space,digest);
CREATE TABLE sync_maintenance_state (id INTEGER PRIMARY KEY CHECK(id=1),cursor TEXT);
CREATE TABLE sync_rate_windows (bucket TEXT PRIMARY KEY,window INTEGER NOT NULL,hits INTEGER NOT NULL);
CREATE INDEX sync_rate_windows_expiry ON sync_rate_windows(window);
CREATE TABLE sync_events (
  revision INTEGER PRIMARY KEY AUTOINCREMENT,
  space TEXT NOT NULL,
  namespace TEXT NOT NULL,
  operation TEXT NOT NULL,
  key TEXT NOT NULL,
  base INTEGER NOT NULL,
  value TEXT NOT NULL,
  attachments TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  action TEXT NOT NULL DEFAULT 'write' CHECK(action IN ('write','restore','archive')),
  -- Server decision for the base, never taken from a submitted mutation.
  replacement_days INTEGER CHECK(replacement_days>=0),
  source_revision INTEGER CHECK(source_revision IS NULL OR action='restore'),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()*1000),
  content_bytes INTEGER GENERATED ALWAYS AS (CASE WHEN value='null' THEN 0 ELSE length(CAST(value AS BLOB)) END) STORED,
  policy_revision INTEGER NOT NULL,
  CHECK(length(CAST(value AS BLOB))<=524288),
  UNIQUE(space, namespace, operation),
  UNIQUE(space,namespace,key,revision)
);
CREATE INDEX sync_events_pull ON sync_events(space, namespace, revision);
CREATE TABLE sync_event_blobs (
  space TEXT NOT NULL,digest TEXT NOT NULL,revision INTEGER NOT NULL,
  PRIMARY KEY(space,digest,revision)
);
CREATE INDEX sync_event_blobs_revision ON sync_event_blobs(revision);
CREATE TABLE sync_history_pins (
  space TEXT NOT NULL,namespace TEXT NOT NULL,key TEXT NOT NULL,revision INTEGER NOT NULL,
  retained_at INTEGER NOT NULL DEFAULT (unixepoch()*1000),
  PRIMARY KEY(space,namespace,revision),
  FOREIGN KEY(space,namespace,key,revision) REFERENCES sync_events(space,namespace,key,revision) ON DELETE CASCADE
);
CREATE INDEX sync_history_pins_key ON sync_history_pins(space,namespace,key);
-- Both times refer to replacement, independent of later subscription changes.
CREATE TABLE sync_version_retention (
  space TEXT NOT NULL,namespace TEXT NOT NULL,key TEXT NOT NULL,revision INTEGER NOT NULL,
  retained_at INTEGER NOT NULL, retained_until INTEGER NOT NULL,
  PRIMARY KEY(space,namespace,revision),
  FOREIGN KEY(space,namespace,key,revision) REFERENCES sync_events(space,namespace,key,revision) ON DELETE CASCADE
);
CREATE INDEX sync_version_retention_deadline ON sync_version_retention(retained_until);
CREATE INDEX sync_version_retention_key ON sync_version_retention(space,namespace,key);
CREATE TABLE sync_heads (
  space TEXT NOT NULL, namespace TEXT NOT NULL, key TEXT NOT NULL, revision INTEGER NOT NULL,
  deleted_at INTEGER,purged_at INTEGER,trash_revision INTEGER,
  PRIMARY KEY(space, namespace, key)
);
-- Keep the revision lookup covering when a team scope filters on the project key.
CREATE INDEX sync_heads_revision ON sync_heads(space, namespace, revision, key);
CREATE INDEX sync_heads_trash ON sync_heads(space,deleted_at,purged_at,revision);
CREATE INDEX sync_heads_expiry ON sync_heads(deleted_at,purged_at);
CREATE INDEX sync_heads_purge ON sync_heads(purged_at,revision);
CREATE INDEX sync_heads_purged_key ON sync_heads(space,key) WHERE purged_at IS NOT NULL;
-- A single, live visibility predicate for history reads and transactional restore.
CREATE VIEW sync_visible_versions AS
SELECT e.*, h.revision AS current_revision, p.retained_at IS NOT NULL AS pinned,
       COALESCE(p.retained_at,r.retained_at) AS retained_at,
       CASE WHEN p.revision IS NULL AND e.revision<>h.revision THEN r.retained_until END AS deadline
FROM sync_events e JOIN sync_heads h ON h.space=e.space AND h.namespace=e.namespace AND h.key=e.key
LEFT JOIN sync_history_pins p ON p.space=e.space AND p.namespace=e.namespace AND p.revision=e.revision
LEFT JOIN sync_version_retention r ON r.space=e.space AND r.namespace=e.namespace AND r.revision=e.revision
WHERE h.purged_at IS NULL AND (h.deleted_at IS NULL OR h.deleted_at>unixepoch()*1000-2592000000)
    AND (h.revision=e.revision OR p.revision IS NOT NULL OR r.retained_until>unixepoch()*1000);
CREATE TRIGGER sync_events_validate BEFORE INSERT ON sync_events BEGIN
  SELECT CASE WHEN EXISTS(SELECT 1 FROM sync_receipts WHERE space=NEW.space AND namespace=NEW.namespace
    AND operation=NEW.operation AND fingerprint<>NEW.fingerprint) THEN RAISE(ABORT,'IDEMPOTENCY_CONFLICT') END;
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM sync_policy p, json_each(p.namespaces) n
    WHERE p.space=NEW.space AND p.revision=NEW.policy_revision AND n.value=NEW.namespace
  ) THEN RAISE(ABORT, 'SYNC_POLICY_CONFLICT') END;
  SELECT CASE WHEN COALESCE((SELECT revision FROM sync_heads WHERE space=NEW.space AND namespace=NEW.namespace AND key=NEW.key),0)<>NEW.base
    THEN RAISE(ABORT, 'SYNC_VERSION_CONFLICT') END;
  SELECT CASE WHEN NEW.source_revision IS NOT NULL AND NOT EXISTS(SELECT 1 FROM sync_visible_versions source WHERE source.space=NEW.space AND source.namespace=NEW.namespace AND source.key=NEW.key AND source.revision=NEW.source_revision)
    THEN RAISE(ABORT,'SYNC_RECOVERY_MISSING') END;
  SELECT CASE WHEN EXISTS (SELECT 1 FROM sync_heads WHERE space=NEW.space AND namespace=NEW.namespace AND key=NEW.key AND purged_at IS NOT NULL)
    THEN RAISE(ABORT,'SYNC_ITEM_PURGED') END;
  SELECT CASE WHEN EXISTS (SELECT 1 FROM sync_heads WHERE space=NEW.space AND namespace=NEW.namespace AND key=NEW.key AND deleted_at IS NOT NULL AND deleted_at<=unixepoch()*1000-2592000000) AND NEW.value<>'null'
    THEN RAISE(ABORT,'SYNC_ITEM_EXPIRED') END;
  -- An undo keeps its own receipt identity. Recheck the precise body in the same
  -- transaction, even if a concurrent purge finished after the restore read.
  SELECT CASE WHEN NEW.action='restore' AND NEW.source_revision IS NULL AND NOT EXISTS(
    SELECT 1 FROM sync_heads h JOIN sync_visible_versions e ON e.revision=h.trash_revision
    WHERE h.space=NEW.space AND h.namespace=NEW.namespace AND h.key=NEW.key
      AND h.revision=NEW.base AND h.deleted_at IS NOT NULL AND e.value<>'null')
    THEN RAISE(ABORT,'SYNC_RECOVERY_MISSING') END;
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM json_each(NEW.attachments) ref WHERE NOT EXISTS (
      SELECT 1 FROM sync_blobs b WHERE b.space=NEW.space AND b.digest=json_extract(ref.value,'$.digest')
        AND b.size=json_extract(ref.value,'$.size') AND b.ready=1 AND b.deleting=0
    )
  ) THEN RAISE(ABORT,'SYNC_BLOB_NOT_READY') END;
  SELECT CASE WHEN NEW.content_bytes>0 AND COALESCE((SELECT used_bytes FROM sync_usage WHERE space=NEW.space),0)
    - CASE WHEN NEW.replacement_days=0 AND NEW.action<>'archive' THEN COALESCE((
        SELECT e.content_bytes FROM sync_events e WHERE e.revision=NEW.base AND NOT EXISTS(
          SELECT 1 FROM sync_history_pins p WHERE p.space=NEW.space AND p.namespace=NEW.namespace AND p.revision=e.revision)
      ),0) ELSE 0 END > COALESCE((SELECT limit_bytes FROM sync_quota WHERE space=NEW.space),0)-NEW.content_bytes
    THEN RAISE(ABORT, 'SYNC_QUOTA_EXCEEDED') END;
END;
CREATE TRIGGER sync_events_commit AFTER INSERT ON sync_events BEGIN
  INSERT INTO sync_event_blobs SELECT NEW.space,json_extract(ref.value,'$.digest'),NEW.revision FROM json_each(NEW.attachments) ref;
  INSERT INTO sync_version_retention(space,namespace,key,revision,retained_at,retained_until)
    SELECT h.space,h.namespace,h.key,h.revision,NEW.created_at,
      NEW.created_at+86400000* CASE WHEN NEW.value='null' THEN 30 ELSE COALESCE(NEW.replacement_days,30) END
      FROM sync_heads h
    WHERE h.space=NEW.space AND h.namespace=NEW.namespace AND h.key=NEW.key AND NEW.action<>'archive'
    ON CONFLICT(space,namespace,revision) DO UPDATE SET retained_until=MAX(sync_version_retention.retained_until,excluded.retained_until);
  INSERT INTO sync_heads SELECT NEW.space,NEW.namespace,NEW.key,NEW.revision,CASE WHEN NEW.value='null' THEN NEW.created_at ELSE NULL END,NULL,
      CASE WHEN NEW.value='null' THEN NULLIF(NEW.base,0) END WHERE NEW.action<>'archive'
    ON CONFLICT(space,namespace,key) DO UPDATE SET revision=excluded.revision,
      trash_revision=CASE WHEN excluded.deleted_at IS NULL THEN NULL WHEN sync_heads.deleted_at IS NULL THEN excluded.trash_revision ELSE sync_heads.trash_revision END,
      deleted_at= CASE WHEN excluded.deleted_at IS NULL THEN NULL ELSE COALESCE(sync_heads.deleted_at,excluded.deleted_at) END;
  INSERT INTO sync_receipts(space,namespace,operation,fingerprint,revision,key,base,action,source_revision) VALUES (NEW.space,NEW.namespace,NEW.operation,NEW.fingerprint,NEW.revision,NEW.key,NEW.base,NEW.action,NEW.source_revision);
  INSERT INTO sync_history_pins(space,namespace,key,revision) SELECT NEW.space,NEW.namespace,NEW.key,NEW.revision WHERE NEW.action='archive';
  INSERT INTO sync_usage VALUES (NEW.space,NEW.content_bytes)
    ON CONFLICT(space) DO UPDATE SET used_bytes=used_bytes+excluded.used_bytes;
  -- The new aggregate already includes its business versions. Never discard pins,
  -- archived conflicts or the last live body needed by the trash.
  DELETE FROM sync_events WHERE NEW.replacement_days=0 AND NEW.action<>'archive'
    AND NEW.value<>'null' AND revision=NEW.base
    AND NOT EXISTS(SELECT 1 FROM sync_history_pins WHERE space=NEW.space AND namespace=NEW.namespace AND revision=NEW.base);
  -- Preserve the first draft in a burst. Fold intermediate writes in the publishing transaction.
  UPDATE sync_version_retention SET retained_until=MIN(retained_until,(
      SELECT created_at+86400000 FROM sync_events WHERE revision=NEW.base))
    WHERE NEW.replacement_days IS NULL AND NEW.action='write' AND NEW.value<>'null' AND space=NEW.space AND namespace=NEW.namespace AND revision=NEW.base
      AND NOT EXISTS(SELECT 1 FROM sync_history_pins p WHERE p.space=NEW.space AND p.namespace=NEW.namespace AND p.revision=NEW.base)
      AND EXISTS(SELECT 1 FROM sync_events e WHERE e.revision=NEW.base AND e.action='write' AND e.value<>'null'
        AND e.created_at>=unixepoch()*1000-86400000 AND EXISTS(SELECT 1 FROM sync_events older WHERE older.space=NEW.space
          AND older.namespace=NEW.namespace AND older.key=NEW.key AND older.revision<NEW.base AND older.action='write'
          AND older.value<>'null' AND older.created_at>=e.created_at-86400000));
  DELETE FROM sync_events WHERE NEW.action='write' AND NEW.value<>'null' AND revision=NEW.base
    AND action='write' AND value<>'null' AND created_at>=unixepoch()*1000-300000
    AND NOT EXISTS(SELECT 1 FROM sync_history_pins p WHERE p.space=NEW.space AND p.namespace=NEW.namespace AND p.revision=NEW.base)
    AND EXISTS(SELECT 1 FROM sync_events older WHERE older.space=NEW.space AND older.namespace=NEW.namespace
      AND older.key=NEW.key AND older.revision<NEW.base AND older.action='write' AND older.value<>'null'
      AND older.created_at>=unixepoch()*1000-300000);
END;
CREATE TRIGGER sync_events_immutable BEFORE UPDATE ON sync_events BEGIN
  SELECT RAISE(ABORT, 'SYNC_EVENTS_IMMUTABLE');
END;
CREATE TRIGGER sync_events_release AFTER DELETE ON sync_events BEGIN
  DELETE FROM sync_event_blobs WHERE revision=OLD.revision;
  UPDATE sync_receipts SET expires_at=unixepoch()*1000+2592000000
    WHERE space=OLD.space AND namespace=OLD.namespace AND operation=OLD.operation;
  UPDATE sync_usage SET used_bytes=used_bytes-OLD.content_bytes WHERE space=OLD.space;
END;

-- Work owns project grants. Each principal is a (user, membership) pair, never a team role.
CREATE TABLE team_project_access (
  space TEXT NOT NULL, project TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
  state TEXT NOT NULL CHECK(json_valid(state)), PRIMARY KEY(space,project)
) WITHOUT ROWID;
CREATE VIEW team_project_grants AS
  SELECT a.space,a.project,g.value->>'userId' AS user_id,g.value->>'membershipId' AS membership,
         g.value->>'role' AS role, a.state->>'$.lead.membershipId'=g.value->>'membershipId'
           AND a.state->>'$.lead.userId'=g.value->>'userId' AS responsible
  FROM team_project_access a,json_each(a.state,'$.members') g;
CREATE TABLE team_project_epochs (
  space TEXT NOT NULL, project TEXT NOT NULL, user_id TEXT NOT NULL, epoch INTEGER NOT NULL,
  PRIMARY KEY(space,project,user_id)
) WITHOUT ROWID;
CREATE TRIGGER project_grants_changed AFTER UPDATE ON team_project_access BEGIN
  -- A later invite at the same role must not release an old local queue.
  INSERT INTO team_project_epochs(space,project,user_id,epoch)
  SELECT OLD.space,OLD.project,g.value->>'userId',1 FROM json_each(OLD.state,'$.members') g
    WHERE NOT EXISTS (SELECT 1 FROM json_each(NEW.state,'$.members') n
      WHERE n.value->>'userId'=g.value->>'userId' AND n.value->>'membershipId'=g.value->>'membershipId'
        AND (n.value->>'role'=g.value->>'role' OR n.value->>'role'='manager' OR g.value->>'role'='viewer'))
  ON CONFLICT(space,project,user_id) DO UPDATE SET epoch=epoch+1;
  INSERT INTO team_revocations(space,user_id,scope,version)
  SELECT OLD.space,g.value->>'userId','projects',1 FROM json_each(OLD.state,'$.members') g
    WHERE NOT EXISTS (SELECT 1 FROM json_each(NEW.state,'$.members') n WHERE n.value=g.value)
  ON CONFLICT(space,user_id,scope) DO UPDATE SET version=version+1;
END;
CREATE TABLE team_project_audit (
  id INTEGER PRIMARY KEY, space TEXT NOT NULL, project TEXT NOT NULL, actor TEXT NOT NULL,
  operation TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL, result TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT(unixepoch()*1000), UNIQUE(space,actor,operation)
);
-- The inbox is a durable delivery queue. Read it only after rechecking the recipient grant.
CREATE TABLE team_project_inbox (
  event INTEGER NOT NULL REFERENCES team_project_audit(id), user_id TEXT NOT NULL,
  membership TEXT NOT NULL, PRIMARY KEY(user_id,membership,event)
) WITHOUT ROWID;
-- An assignment identifier only fences old grants. Admission always calls Billing.
CREATE TABLE team_project_seats (
  space TEXT NOT NULL, user_id TEXT NOT NULL, seat TEXT NOT NULL,
  PRIMARY KEY(space,user_id)
) WITHOUT ROWID;
CREATE TRIGGER project_first_refusal AFTER INSERT ON team_project_seats WHEN NEW.seat='' BEGIN
  UPDATE team_project_access SET revision=revision+1, state=json_set(state,'$.pending',
    json((SELECT json_group_array(json(value)) FROM json_each(state,'$.pending')
      WHERE value->>'$.from.userId'<>NEW.user_id AND value->>'$.to.userId'<>NEW.user_id)))
    WHERE space=NEW.space AND EXISTS(SELECT 1 FROM json_each(state,'$.pending')
      WHERE value->>'$.from.userId'=NEW.user_id OR value->>'$.to.userId'=NEW.user_id);
END;
CREATE TRIGGER project_seat_changed AFTER UPDATE OF seat ON team_project_seats
WHEN OLD.seat<>NEW.seat BEGIN
  INSERT INTO team_revocations(space,user_id,scope,version) VALUES(NEW.space,NEW.user_id,'membership',1)
    ON CONFLICT(space,user_id,scope) DO UPDATE SET version=version+1;
  INSERT INTO team_project_audit(space,project,actor,operation,action,detail,result)
    SELECT space,project,'system:billing',lower(hex(randomblob(16))),'seat_revoked',
      json_object('before',json_extract(state,'$.lead'),'target',NEW.user_id),'success'
    FROM team_project_access WHERE space=NEW.space AND OLD.seat<>''
      AND EXISTS(SELECT 1 FROM json_each(state,'$.members') WHERE value->>'userId'=NEW.user_id);
  UPDATE team_project_access SET revision=revision+1,
    state=json_set(state,
      '$.members',json((SELECT json_group_array(json(value)) FROM json_each(state,'$.members') WHERE value->>'userId'<>NEW.user_id)),
      '$.pending',json((SELECT json_group_array(json(value)) FROM json_each(state,'$.pending')
        WHERE value->>'$.from.userId'<>NEW.user_id AND value->>'$.to.userId'<>NEW.user_id)),
      '$.assistant',json(CASE WHEN state->>'$.lead.userId'<>NEW.user_id AND state->>'assistant'=1 THEN 'true' ELSE 'false' END))
    WHERE space=NEW.space AND OLD.seat<>'' AND (
      EXISTS(SELECT 1 FROM json_each(state,'$.members') WHERE value->>'userId'=NEW.user_id)
      OR EXISTS(SELECT 1 FROM json_each(state,'$.pending') WHERE value->>'$.from.userId'=NEW.user_id OR value->>'$.to.userId'=NEW.user_id));
END;
CREATE TABLE team_project_template (
  space TEXT PRIMARY KEY, revision INTEGER NOT NULL, plugins TEXT NOT NULL CHECK(json_valid(plugins))
);
CREATE TABLE team_project_cas (ok INTEGER NOT NULL);
CREATE TRIGGER check_project_revision BEFORE INSERT ON team_project_cas BEGIN
  SELECT CASE WHEN NEW.ok IS NOT 1 THEN RAISE(ABORT,'TEAM_PROJECT_CONFLICT') END;
  SELECT RAISE(IGNORE);
END;

-- The current catalog head, shared by guidance, discussion, approvals and live rooms.
CREATE VIEW team_live_projects AS
  SELECT h.space,h.key AS project,e.value
  FROM sync_heads h JOIN sync_events e ON e.revision=h.revision AND e.space=h.space AND e.namespace=h.namespace AND e.key=h.key
  WHERE h.namespace='["io.molis.work.module.projects.v1","projects"]'
    AND h.deleted_at IS NULL AND h.purged_at IS NULL;

CREATE TABLE team_project_guard (space TEXT NOT NULL, project TEXT NOT NULL);
CREATE TRIGGER check_team_project BEFORE INSERT ON team_project_guard BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM team_live_projects WHERE space=NEW.space AND project=NEW.project
  ) THEN RAISE(ABORT,'TEAM_PROJECT_DENIED') END;
  SELECT RAISE(IGNORE);
END;

-- Only a removal changes this epoch. Renaming the project keeps its rooms open.
CREATE TABLE team_room_epochs (
  space TEXT NOT NULL, project TEXT NOT NULL, plugin TEXT NOT NULL, revision INTEGER NOT NULL,
  PRIMARY KEY(space,project,plugin)
) WITHOUT ROWID;
CREATE TRIGGER invalidate_removed_rooms BEFORE UPDATE OF revision ON sync_heads
WHEN OLD.namespace='["io.molis.work.module.projects.v1","projects"]' AND OLD.deleted_at IS NULL BEGIN
  INSERT INTO team_room_epochs(space,project,plugin,revision)
  SELECT OLD.space,OLD.key,prior.value,NEW.revision
  FROM sync_events previous,json_each(previous.value,'$.plugins') prior
  WHERE previous.revision=OLD.revision AND json_extract(previous.value,'$.spaceId')=OLD.space
    AND prior.type='text' AND NOT EXISTS (
      SELECT 1 FROM sync_events current,json_each(current.value,'$.plugins') retained
      WHERE current.revision=NEW.revision AND retained.value=prior.value)
  ON CONFLICT(space,project,plugin) DO UPDATE SET revision=excluded.revision;
END;
CREATE VIEW team_live_rooms AS
  SELECT p.space,p.project,plugin.value AS plugin,COALESCE(epoch.revision,0) AS epoch
  FROM team_live_projects p JOIN json_each(p.value,'$.plugins') plugin
  LEFT JOIN team_room_epochs epoch ON epoch.space=p.space AND epoch.project=p.project AND epoch.plugin=plugin.value
  WHERE plugin.type='text' AND json_extract(p.value,'$.spaceId')=p.space;
CREATE TABLE team_room_guard (space TEXT, project TEXT, plugin TEXT, epoch INTEGER);
CREATE TRIGGER check_team_room BEFORE INSERT ON team_room_guard BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM team_live_rooms
    WHERE space=NEW.space AND project=NEW.project AND plugin=NEW.plugin AND epoch=NEW.epoch)
    THEN RAISE(ABORT,'TEAM_PROJECT_DENIED') END;
  SELECT RAISE(IGNORE);
END;

-- Room replay and metered AI each reference one atomically committed payload.
CREATE TABLE team_content_parts (
  payload TEXT NOT NULL, part INTEGER NOT NULL, bytes BLOB NOT NULL, PRIMARY KEY(payload,part)
) WITHOUT ROWID;
CREATE TABLE team_room_ops (
  room TEXT NOT NULL, seq INTEGER NOT NULL, operation TEXT NOT NULL, payload TEXT NOT NULL,
  compressed INTEGER NOT NULL, parts INTEGER NOT NULL,
  PRIMARY KEY(room,seq), UNIQUE(room,operation)
) WITHOUT ROWID;

-- Only a completed manifest and all its parts together form a readable result.
-- Financial recovery lives in the body-free ai_billing_receipts voucher, never here.
-- Cancelling competes for the same reference, never a second billable operation.
CREATE TABLE team_ai_results (
  reference TEXT PRIMARY KEY, parts INTEGER, model TEXT,
  -- The model stopped at the output limit: the text is what it wrote until then.
  truncated INTEGER NOT NULL DEFAULT 0,
  cancelled INTEGER NOT NULL DEFAULT 0
);

-- Workbench custody always follows the live tenant owner. A member's access is
-- bound to one Auth membership, never to a display name or the reserved local project.
CREATE TABLE team_desks (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  space TEXT NOT NULL, member TEXT NOT NULL, author TEXT NOT NULL, name TEXT NOT NULL,
  tenant TEXT NOT NULL, checked INTEGER NOT NULL DEFAULT 0,
  archived INTEGER, custodian TEXT, UNIQUE(space, member)
);
CREATE INDEX desk_reconciliation ON team_desks(checked,id) WHERE archived IS NULL;
CREATE TABLE team_desk_items (
  desk TEXT NOT NULL REFERENCES team_desks(id), item TEXT NOT NULL, revision INTEGER NOT NULL,
  title TEXT NOT NULL, kind TEXT NOT NULL, content TEXT NOT NULL, updated INTEGER NOT NULL,
  source TEXT, trashed INTEGER NOT NULL DEFAULT 0 CHECK(trashed IN(0,1)),
  PRIMARY KEY(desk,item)
) WITHOUT ROWID;
CREATE TRIGGER desk_charge AFTER INSERT ON team_desk_items BEGIN
  INSERT INTO sync_usage(space,used_bytes)
    SELECT space,length(CAST(NEW.content||NEW.title AS BLOB)) FROM team_desks WHERE id=NEW.desk
    ON CONFLICT(space) DO UPDATE SET used_bytes=used_bytes+excluded.used_bytes;
  SELECT CASE WHEN EXISTS (SELECT 1 FROM sync_usage u JOIN team_desks d USING(space)
    WHERE d.id=NEW.desk AND u.used_bytes>coalesce((SELECT limit_bytes FROM sync_quota WHERE space=u.space),0))
    THEN RAISE(ABORT,'DESK_QUOTA') END;
END;
CREATE TRIGGER desk_resize AFTER UPDATE OF content,title ON team_desk_items BEGIN
  UPDATE sync_usage SET used_bytes=used_bytes+length(CAST(NEW.content||NEW.title AS BLOB))-length(CAST(OLD.content||OLD.title AS BLOB))
    WHERE space=(SELECT space FROM team_desks WHERE id=NEW.desk);
  SELECT CASE WHEN EXISTS (SELECT 1 FROM sync_usage u JOIN team_desks d USING(space)
    WHERE d.id=NEW.desk AND u.used_bytes>coalesce((SELECT limit_bytes FROM sync_quota WHERE space=u.space),0)
      AND length(CAST(NEW.content||NEW.title AS BLOB))>length(CAST(OLD.content||OLD.title AS BLOB)))
    THEN RAISE(ABORT,'DESK_QUOTA') END;
END;
CREATE TABLE team_desk_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, space TEXT NOT NULL, desk TEXT NOT NULL, actor TEXT NOT NULL,
  actor_member TEXT NOT NULL, actor_name TEXT NOT NULL, action TEXT NOT NULL, item TEXT,
  target TEXT, operation TEXT, fingerprint TEXT, result TEXT NOT NULL,
  created INTEGER NOT NULL DEFAULT (unixepoch()), UNIQUE(space,actor_member,operation)
);
CREATE INDEX desk_access_log ON team_desk_events(space,desk,id);
CREATE TABLE team_desk_offers (
  id TEXT PRIMARY KEY, space TEXT NOT NULL, desk TEXT NOT NULL, item TEXT NOT NULL, revision INTEGER NOT NULL,
  issuer TEXT NOT NULL, issuer_member TEXT NOT NULL, issuer_version INTEGER NOT NULL,
  owner_epoch INTEGER NOT NULL, issuer_seat TEXT NOT NULL,
  recipient TEXT NOT NULL, recipient_member TEXT NOT NULL, recipient_seat TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','accepted','withdrawn','declined','expired')),
  delivery TEXT, FOREIGN KEY(desk,item) REFERENCES team_desk_items(desk,item)
);
CREATE UNIQUE INDEX desk_one_handover ON team_desk_offers(desk,item,revision) WHERE state IN ('pending','accepted');
CREATE INDEX desk_recipient ON team_desk_offers(space,recipient_member,state);
CREATE TRIGGER desk_seat_change AFTER UPDATE OF seat ON team_project_seats WHEN OLD.seat<>NEW.seat BEGIN
 UPDATE team_desk_offers SET state='expired' WHERE space=NEW.space AND state='pending'
   AND (issuer=NEW.user_id OR recipient=NEW.user_id);
END;

-- Scheduling requires an acknowledged warning for *this* expired paid period.
-- A pre-expiry notice alone never qualifies. The row also fences idempotent retries.
CREATE TABLE sync_lifecycle_notices (
  space TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('USER','TENANT')), owner_id TEXT NOT NULL,
  period_end INTEGER NOT NULL, cleanup_at INTEGER NOT NULL CHECK(cleanup_at>=period_end+7776000000),
  notice_id TEXT NOT NULL, notified_at INTEGER NOT NULL, checked_at INTEGER NOT NULL DEFAULT 0,
  cleared_at INTEGER, lease_until INTEGER, PRIMARY KEY(space,period_end)
);
CREATE INDEX sync_lifecycle_due ON sync_lifecycle_notices(MAX(cleanup_at,notified_at+604800000,checked_at))
  WHERE cleared_at IS NULL AND notified_at>=period_end;

-- Commit the whole cloud retirement atomically, including a durable queue for
-- object deletion. No synthetic event or tombstone is sent to offline clients.
CREATE TRIGGER sync_space_retired AFTER UPDATE OF cleared_at ON sync_lifecycle_notices
WHEN OLD.cleared_at IS NULL AND NEW.cleared_at IS NOT NULL BEGIN
  SELECT CASE WHEN OLD.notified_at<OLD.period_end OR OLD.notified_at+604800000>unixepoch()*1000
    OR OLD.cleanup_at>unixepoch()*1000
    OR NEW.lease_until IS NULL OR NEW.lease_until<=unixepoch()*1000+3000
    OR NEW.lease_until>unixepoch()*1000+65000 THEN RAISE(ABORT,'SYNC_LEASE_INVALID') END;

  -- Keep revocation epochs and rotate every live room, including epoch zero.
  INSERT INTO team_room_epochs(space,project,plugin,revision)
    SELECT space,project,plugin,epoch+1 FROM team_live_rooms WHERE space=NEW.space
    ON CONFLICT(space,project,plugin) DO UPDATE SET revision=excluded.revision;
  UPDATE team_project_access SET state='{"members":[]}' WHERE space=NEW.space;
  DELETE FROM team_project_access WHERE space=NEW.space;
  DELETE FROM team_project_seats WHERE space=NEW.space;
  DELETE FROM team_project_template WHERE space=NEW.space;
  DELETE FROM team_project_inbox WHERE event IN (SELECT id FROM team_project_audit WHERE space=NEW.space);
  DELETE FROM team_desk_offers WHERE space=NEW.space;
  DELETE FROM team_desk_items WHERE desk IN (SELECT id FROM team_desks WHERE space=NEW.space);
  DELETE FROM team_desks WHERE space=NEW.space;

  DELETE FROM sync_events WHERE space=NEW.space;
  DELETE FROM sync_heads WHERE space=NEW.space;
  DELETE FROM sync_receipts WHERE space=NEW.space;
  DELETE FROM sync_policy WHERE space=NEW.space;
  DELETE FROM sync_quota WHERE space=NEW.space;
  UPDATE sync_blobs SET deleting=1 WHERE space=NEW.space;
  INSERT INTO sync_gc_jobs(space,digest,generation)
    SELECT space,digest,generation FROM sync_blobs WHERE space=NEW.space
    ON CONFLICT(space,digest,generation) DO NOTHING;
  -- As in regular GC, bytes remain charged until the corresponding generation is gone.
  UPDATE sync_usage SET used_bytes=COALESCE((SELECT SUM(size) FROM sync_blobs WHERE space=NEW.space),0)
    WHERE space=NEW.space;
  SELECT CASE WHEN NEW.lease_until<=unixepoch()*1000+3000 THEN RAISE(ABORT,'SYNC_LEASE_INVALID') END;
END;
