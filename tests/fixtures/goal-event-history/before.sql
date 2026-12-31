PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE acceptance_checks (
    seq INTEGER PRIMARY KEY,
    check_id TEXT NOT NULL UNIQUE,
    subject_no INTEGER NOT NULL REFERENCES acceptance_subjects(subject_no),
    clock INTEGER NOT NULL,
    requirement_id TEXT NOT NULL,
    requirement_version INTEGER NOT NULL,
    round INTEGER NOT NULL,
    kind TEXT NOT NULL,
    verdict TEXT NOT NULL CHECK (verdict IN ('supports', 'contradicts')),
    gap TEXT CHECK (gap IS NULL OR gap IN ('evidence_missing', 'evidence_stale', 'wrong_object', 'evidence_unreadable', 'check_failed')),
    checked_version TEXT NOT NULL,
    method TEXT NOT NULL,
    observed TEXT NOT NULL,
    evidence_json TEXT NOT NULL CHECK (json_valid(evidence_json) AND json_type(evidence_json) = 'array'),
    reporter_session TEXT,
    actor_id TEXT NOT NULL,
    reported_at TEXT NOT NULL
  );
CREATE TABLE acceptance_criteria (
    criterion_id TEXT PRIMARY KEY,
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    statement TEXT NOT NULL,
    decision_method TEXT NOT NULL,
    pass_condition TEXT NOT NULL,
    target_json TEXT,
    required_evidence_json TEXT NOT NULL DEFAULT '[]'
  );
CREATE TABLE acceptance_decisions (
    seq INTEGER PRIMARY KEY,
    decision_id TEXT NOT NULL,
    subject_no INTEGER NOT NULL REFERENCES acceptance_subjects(subject_no),
    clock INTEGER NOT NULL,
    requirement_id TEXT NOT NULL,
    requirement_version INTEGER NOT NULL,
    stands_round INTEGER NOT NULL,
    version TEXT NOT NULL,
    decision TEXT NOT NULL CHECK (decision IN ('accepted', 'returned')),
    note TEXT,
    origin TEXT NOT NULL CHECK (origin IN ('trusted_decision')),
    origin_ref TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    decided_at TEXT NOT NULL,
    UNIQUE (decision_id, requirement_id)
  );
CREATE TABLE acceptance_deliveries (
    seq INTEGER PRIMARY KEY,
    subject_no INTEGER NOT NULL REFERENCES acceptance_subjects(subject_no),
    round INTEGER NOT NULL,
    version TEXT NOT NULL,
    summary TEXT,
    touches_json TEXT CHECK (touches_json IS NULL OR (json_valid(touches_json) AND json_type(touches_json) = 'array')),
    made_in_session TEXT,
    made_in_run TEXT,
    actor_id TEXT NOT NULL,
    delivered_at TEXT NOT NULL,
    UNIQUE (subject_no, round),
    UNIQUE (subject_no, version)
  );
CREATE TABLE acceptance_evidence (
    seq INTEGER PRIMARY KEY,
    evidence_id TEXT NOT NULL,
    subject_no INTEGER NOT NULL REFERENCES acceptance_subjects(subject_no),
    requirement_id TEXT NOT NULL,
    requirement_version INTEGER NOT NULL,
    round INTEGER NOT NULL,
    version_uuid TEXT NOT NULL,
    title TEXT NOT NULL,
    withdrawn INTEGER NOT NULL CHECK (withdrawn IN (0, 1)),
    actor_id TEXT NOT NULL,
    recorded_at TEXT NOT NULL,
    UNIQUE (evidence_id, withdrawn, recorded_at)
  );
CREATE TABLE acceptance_replica_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL);
CREATE TABLE acceptance_replica_conflicts (key TEXT PRIMARY KEY, event TEXT NOT NULL, reason TEXT NOT NULL, waiting INTEGER NOT NULL DEFAULT 0);
CREATE TABLE acceptance_replica_extras (key TEXT PRIMARY KEY, json TEXT NOT NULL);
CREATE TABLE acceptance_replica_heads (key TEXT PRIMARY KEY, revision INTEGER NOT NULL);
CREATE TABLE acceptance_replica_outbox (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, operation TEXT NOT NULL);
CREATE TABLE acceptance_replica_reasserts (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, held INTEGER NOT NULL DEFAULT 0);
CREATE TABLE acceptance_replica_resolutions (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, choice TEXT NOT NULL, local_json TEXT NOT NULL, remote_json TEXT NOT NULL);
CREATE TABLE acceptance_replica_state (id INTEGER PRIMARY KEY CHECK(id=1), device TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT 0, applying INTEGER NOT NULL DEFAULT 0);
CREATE TABLE acceptance_requirements (
    seq INTEGER PRIMARY KEY,
    subject_no INTEGER NOT NULL REFERENCES acceptance_subjects(subject_no),
    requirement_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    statement TEXT NOT NULL,
    expected TEXT,
    part TEXT,
    requires_person INTEGER NOT NULL,
    withdrawn INTEGER NOT NULL DEFAULT 0,
    position INTEGER NOT NULL,
    by_person INTEGER NOT NULL,
    actor_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (subject_no, requirement_id, version)
  );
CREATE TABLE acceptance_subjects (
    subject_no INTEGER PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES project_root(project_id) ON DELETE CASCADE,
    provider_id TEXT NOT NULL,
    subject_kind TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (project_id, provider_id, subject_kind, subject_id)
  );
CREATE TABLE acceptance_sync_resolving (marker INTEGER PRIMARY KEY CHECK (marker = 1));
CREATE TABLE artifact_versions (
    version_uuid TEXT NOT NULL,
    artifact_id TEXT NOT NULL,
    visibility TEXT NOT NULL CHECK (visibility IN ('library', 'internal')),
    version INTEGER NOT NULL CHECK (version > 0),
    artifact_type_id TEXT NOT NULL,
    schema_version INTEGER NOT NULL CHECK (schema_version > 0),
    content_kind TEXT NOT NULL CHECK (content_kind IN ('inline', 'reference')),
    payload_json TEXT,
    content_ref TEXT,
    content_digest TEXT NOT NULL,
    size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
    metadata_json TEXT NOT NULL DEFAULT '{}',
    scope TEXT NOT NULL CHECK (scope = 'personal'),
    availability TEXT NOT NULL CHECK (availability IN ('available', 'unavailable')),
    unavailable_reason TEXT,
    lifecycle_state TEXT NOT NULL CHECK (lifecycle_state IN ('active', 'archived')),
    supersedes_version INTEGER,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    archived_at TEXT,
    archived_by TEXT,
    origin_json TEXT,
    title TEXT,
    media_type TEXT,
    trace_json TEXT NOT NULL DEFAULT '[]',
    PRIMARY KEY (artifact_id, visibility, version),
    FOREIGN KEY (artifact_id, visibility)
      REFERENCES artifacts(artifact_id, visibility) ON DELETE CASCADE,
    FOREIGN KEY (artifact_id, visibility, supersedes_version)
      REFERENCES artifact_versions(artifact_id, visibility, version),
    CHECK (
      (content_kind = 'inline' AND payload_json IS NOT NULL AND content_ref IS NULL)
      OR (content_kind = 'reference' AND payload_json IS NULL AND content_ref IS NOT NULL)
    ),
    -- A 成果 is a reference to its body (batch 111-3b): its owner's version, or the body the 成果库 keeps itself. Only a process item keeps its content in the row.
    CHECK (visibility = 'internal' OR content_kind = 'reference'),
    CHECK (
      visibility = 'internal'
      OR (origin_json IS NOT NULL AND title IS NOT NULL AND length(title) > 0 AND media_type IS NOT NULL)
    )
  );
CREATE TABLE artifacts (
    artifact_id TEXT NOT NULL,
    visibility TEXT NOT NULL CHECK (visibility IN ('library', 'internal')),
    project_id TEXT NOT NULL REFERENCES project_root(project_id) ON DELETE CASCADE,
    owner_actor_id TEXT NOT NULL,
    producer_plugin_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    -- 1 for a line that only indexes versions its owner keeps (batch 111): rebuilt from the owner on each device, never replicated.
    kept_by_owner INTEGER NOT NULL DEFAULT 0 CHECK (kept_by_owner IN (0, 1)),
    PRIMARY KEY (artifact_id, visibility),
    UNIQUE (artifact_id, visibility, project_id)
  );
CREATE TABLE artifacts_replica_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL);
CREATE TABLE artifacts_replica_conflicts (key TEXT PRIMARY KEY, event TEXT NOT NULL, reason TEXT NOT NULL, waiting INTEGER NOT NULL DEFAULT 0);
CREATE TABLE artifacts_replica_extras (key TEXT PRIMARY KEY, json TEXT NOT NULL);
CREATE TABLE artifacts_replica_heads (key TEXT PRIMARY KEY, revision INTEGER NOT NULL);
CREATE TABLE artifacts_replica_outbox (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, operation TEXT NOT NULL);
CREATE TABLE artifacts_replica_reasserts (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, held INTEGER NOT NULL DEFAULT 0);
CREATE TABLE artifacts_replica_resolutions (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, choice TEXT NOT NULL, local_json TEXT NOT NULL, remote_json TEXT NOT NULL);
CREATE TABLE artifacts_replica_state (id INTEGER PRIMARY KEY CHECK(id=1), device TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT 0, applying INTEGER NOT NULL DEFAULT 0);
CREATE TABLE attention_dispositions (
      project_id TEXT NOT NULL REFERENCES project_root(project_id) ON DELETE CASCADE,
      owner_plugin_uuid TEXT NOT NULL,
      entry_id TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('open', 'in_progress', 'done', 'dismissed')),
      seen_revision INTEGER NOT NULL CHECK (seen_revision >= 1),
      seen_incarnation TEXT NOT NULL,
      content_digest TEXT NOT NULL,
      by_actor TEXT NOT NULL,
      at TEXT NOT NULL,
      PRIMARY KEY (project_id, owner_plugin_uuid, entry_id)
    );
CREATE TABLE attention_replica_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL);
CREATE TABLE attention_replica_conflicts (key TEXT PRIMARY KEY, event TEXT NOT NULL, reason TEXT NOT NULL, waiting INTEGER NOT NULL DEFAULT 0);
CREATE TABLE attention_replica_extras (key TEXT PRIMARY KEY, json TEXT NOT NULL);
CREATE TABLE attention_replica_heads (key TEXT PRIMARY KEY, revision INTEGER NOT NULL);
CREATE TABLE attention_replica_outbox (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, operation TEXT NOT NULL);
CREATE TABLE attention_replica_reasserts (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, held INTEGER NOT NULL DEFAULT 0);
CREATE TABLE attention_replica_resolutions (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, choice TEXT NOT NULL, local_json TEXT NOT NULL, remote_json TEXT NOT NULL);
CREATE TABLE attention_replica_state (id INTEGER PRIMARY KEY CHECK(id=1), device TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT 0, applying INTEGER NOT NULL DEFAULT 0);
CREATE TABLE boards (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          active_goal_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
CREATE TABLE context_edges (
    scope_kind TEXT NOT NULL CHECK (scope_kind = 'personal'),
    scope_id TEXT NOT NULL,
    edge_key TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision > 0),
    relation_type TEXT NOT NULL,
    source_json TEXT NOT NULL,
    target_json TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    cause TEXT NOT NULL,
    recorded_at TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('active', 'removed')),
    PRIMARY KEY (scope_kind, scope_id, edge_key, revision)
  );
CREATE TABLE events (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          event_id TEXT NOT NULL UNIQUE,
          project_id TEXT NOT NULL REFERENCES project_root(project_id) ON DELETE CASCADE,
          actor_id TEXT NOT NULL,
          type TEXT NOT NULL,
          object_type TEXT NOT NULL,
          object_id TEXT NOT NULL,
          reason TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          at TEXT NOT NULL
        );
CREATE TABLE feed_item_events (
      event_id TEXT PRIMARY KEY,
      item_id TEXT NOT NULL,
      type TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      at TEXT NOT NULL
    );
CREATE TABLE feed_items (
      item_id TEXT NOT NULL,
      source_id TEXT,
      signal_id TEXT,
      signal_revision INTEGER,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      body TEXT,
      source_kind TEXT NOT NULL,
      source_label TEXT NOT NULL,
      external_id TEXT,
      url TEXT,
      origin_status TEXT NOT NULL,
      priority TEXT NOT NULL,
      tags_json TEXT NOT NULL DEFAULT '[]',
      author TEXT,
      disposition TEXT NOT NULL CHECK (disposition IN ('inbox', 'saved', 'promoted', 'archived')),
      read_at TEXT,
      revision INTEGER NOT NULL DEFAULT 1,
      source_created_at TEXT NOT NULL,
      source_updated_at TEXT NOT NULL,
      imported_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (item_id)
    );
CREATE TABLE feed_materials (
      material_id TEXT NOT NULL,
      item_id TEXT NOT NULL,
      canonical_url TEXT,
      title TEXT NOT NULL,
      source_name TEXT NOT NULL,
      published_at TEXT,
      preview TEXT NOT NULL DEFAULT '',
      content_hash TEXT,
      content_ref TEXT,
      content_available INTEGER NOT NULL DEFAULT 0,
      content_type TEXT,
      character_count INTEGER,
      captured_at TEXT,
      provenance_json TEXT NOT NULL DEFAULT '{}',
      imported_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (material_id),
      FOREIGN KEY (item_id) REFERENCES feed_items(item_id) ON DELETE CASCADE
    );
CREATE TABLE feed_out_rules (
      rule_id TEXT NOT NULL,
      name TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      match_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      admission TEXT NOT NULL,
      judgment_json TEXT,
      revision TEXT NOT NULL,
      PRIMARY KEY (rule_id)
    );
CREATE TABLE feed_source_runs (
      run_id TEXT NOT NULL,
      operation_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      phase TEXT NOT NULL CHECK (phase IN ('running', 'terminal', 'interrupted')),
      outcome TEXT,
      empty INTEGER NOT NULL DEFAULT 0,
      error_code TEXT,
      receipt_json TEXT,
      created_count INTEGER NOT NULL DEFAULT 0,
      deduped_count INTEGER NOT NULL DEFAULT 0,
      recovery_count INTEGER NOT NULL DEFAULT 0,
      started_at TEXT NOT NULL,
      completed_at TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (run_id),
      UNIQUE (operation_id)
    );
CREATE TABLE feed_sources (
      source_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      definition_id TEXT,
      sync_kind TEXT NOT NULL DEFAULT 'manual' CHECK (sync_kind IN ('public_source', 'github', 'gmail', 'connector', 'manual')),
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      origin TEXT NOT NULL CHECK (origin = 'molis_work'),
      config_json TEXT NOT NULL DEFAULT '{}',
      schedule_json TEXT NOT NULL DEFAULT '{"mode":"manual"}',
      credential_ref TEXT,
      account_label TEXT,
      last_sync_at TEXT,
      last_outcome TEXT,
      last_error_code TEXT,
      imported_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (source_id)
);
CREATE TABLE goal_event_agreements (
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    outcome TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    event_id TEXT,
    PRIMARY KEY (goal_id, version)
  );
CREATE TABLE goal_event_applied_decisions (
    decision_id TEXT PRIMARY KEY,
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    governance_decision_id TEXT NOT NULL,
    request_id TEXT,
    event_id TEXT NOT NULL,
    selected_option_id TEXT,
    conclusion TEXT NOT NULL,
    accepts_requirements INTEGER NOT NULL CHECK (accepts_requirements IN (0, 1)),
    effects_json TEXT NOT NULL DEFAULT '[]',
    scope_json TEXT NOT NULL,
    commitment_json TEXT NOT NULL DEFAULT '{"outcome":"","requirements":[]}',
    authorized_change_json TEXT,
    config_version INTEGER,
    agreement_version INTEGER,
    actor_id TEXT NOT NULL,
    authority_source TEXT NOT NULL CHECK (authority_source IN ('web', 'management')),
    recorded_at TEXT NOT NULL
  );
CREATE TABLE goal_event_closures (
    closure_id TEXT PRIMARY KEY,
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    event_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('complete', 'cancel')),
    result TEXT,
    reason TEXT NOT NULL,
    completion_applied INTEGER NOT NULL CHECK (completion_applied IN (0, 1)),
    expected_config_version INTEGER NOT NULL,
    expected_agreement_version INTEGER NOT NULL DEFAULT 0,
    config_version INTEGER,
    agreement_version INTEGER,
    unmet_reasons_json TEXT NOT NULL DEFAULT '[]',
    superseded INTEGER NOT NULL CHECK (superseded IN (0, 1)),
    superseded_reason TEXT,
    recorded_at TEXT NOT NULL,
    acceptance_round INTEGER
  );
CREATE TABLE goal_event_concerns (
    concern_id TEXT PRIMARY KEY,
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    event_id TEXT NOT NULL,
    title TEXT NOT NULL,
    statement TEXT NOT NULL,
    scope_json TEXT NOT NULL,
    blocks_closure INTEGER NOT NULL CHECK (blocks_closure IN (0, 1)),
    status TEXT NOT NULL CHECK (status IN ('open', 'resolved', 'accepted', 'overturned')),
    resolution_reason TEXT,
    resolution_event_id TEXT,
    cited_decision_id TEXT,
    previous_status TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    cited_subjects_json TEXT NOT NULL DEFAULT '[]'
  );
CREATE TABLE goal_event_config_versions (
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    actor_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    config_event_id TEXT NOT NULL,
    PRIMARY KEY (goal_id, version)
  );
CREATE TABLE goal_event_configs (
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    current_version INTEGER NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by TEXT NOT NULL,
    PRIMARY KEY (goal_id)
  );
CREATE TABLE goal_event_decision_requests (
    request_id TEXT PRIMARY KEY,
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    event_id TEXT NOT NULL,
    question TEXT NOT NULL,
    options_json TEXT NOT NULL,
    scope_json TEXT NOT NULL,
    purpose TEXT NOT NULL DEFAULT 'suggestion' CHECK (purpose IN ('suggestion', 'action', 'agreement_change')),
    proposed_change_json TEXT,
    commitment_json TEXT,
    status TEXT NOT NULL CHECK (status IN ('pending', 'decided')),
    created_at TEXT NOT NULL
  );
CREATE TABLE goal_event_progress_summaries (
    summary_id TEXT PRIMARY KEY,
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    event_id TEXT NOT NULL,
    summary_text TEXT NOT NULL,
    based_on_cursor INTEGER NOT NULL,
    next_step TEXT,
    next_actor TEXT,
    actor_id TEXT NOT NULL,
    recorded_at TEXT NOT NULL
  );
CREATE TABLE goal_event_requirement_bindings (
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    type_id TEXT NOT NULL,
    requirement_id TEXT NOT NULL,
    created_in_config_version INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (goal_id, type_id, requirement_id)
  );
CREATE TABLE goal_event_state_owners (
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    owner TEXT NOT NULL CHECK (owner = 'event_work'),
    source TEXT NOT NULL CHECK (source IN ('intent', 'configuration', 'continue')),
    adopted_at TEXT NOT NULL,
    adopted_by TEXT NOT NULL,
    PRIMARY KEY (goal_id)
  );
CREATE TABLE goal_event_types (
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    type_id TEXT NOT NULL,
    type_version INTEGER NOT NULL,
    name TEXT NOT NULL,
    purpose TEXT NOT NULL,
    semantic_family TEXT,
    source_json TEXT NOT NULL,
    fields_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    created_in_config_version INTEGER NOT NULL,
    actor_id TEXT NOT NULL,
    PRIMARY KEY (goal_id, type_id, type_version)
  );
CREATE TABLE goal_event_work_status (
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    work_status TEXT NOT NULL CHECK (work_status IN ('open', 'completed', 'cancelled')),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (goal_id)
  );
CREATE TABLE goal_relations (
    relation_id TEXT PRIMARY KEY,
    from_goal_id TEXT NOT NULL REFERENCES goals(goal_id),
    to_goal_id TEXT NOT NULL REFERENCES goals(goal_id),
    type TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('proposed', 'active', 'inactive')),
    reason TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    deactivated_at TEXT
  );
CREATE TABLE goal_requirement_links (
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    requirement_id TEXT NOT NULL,
    origin_json TEXT,
    created_in_config_version INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (goal_id, requirement_id)
  );
CREATE TABLE goal_trash_records (
    trash_record_id TEXT PRIMARY KEY,
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    trashed_at TEXT NOT NULL,
    trashed_by TEXT NOT NULL,
    trash_reason TEXT NOT NULL,
    restored_at TEXT,
    restored_by TEXT,
    restore_reason TEXT
  );
CREATE TABLE goal_trash_relation_records (
    trash_record_id TEXT NOT NULL REFERENCES goal_trash_records(trash_record_id) ON DELETE CASCADE,
    relation_id TEXT NOT NULL REFERENCES goal_relations(relation_id) ON DELETE CASCADE,
    deactivated_at TEXT NOT NULL,
    restored_at TEXT,
    PRIMARY KEY (trash_record_id, relation_id)
  );
CREATE TABLE goal_tree_item_effects (
    effect_id TEXT PRIMARY KEY,
    proposal_id TEXT NOT NULL REFERENCES goal_tree_proposals(proposal_id) ON DELETE CASCADE,
    item_id TEXT NOT NULL REFERENCES goal_tree_proposal_items(item_id) ON DELETE CASCADE,
    approval_id TEXT NOT NULL,
    result TEXT NOT NULL CHECK (result IN ('confirmed', 'rejected', 'revised', 'conflict')),
    runtime_actor_id TEXT,
    reason TEXT NOT NULL,
    revision_proposal_id TEXT REFERENCES goal_tree_proposals(proposal_id),
    materialized_objects_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL
  );
CREATE TABLE goal_tree_proposal_items (
    item_id TEXT PRIMARY KEY,
    proposal_id TEXT NOT NULL REFERENCES goal_tree_proposals(proposal_id) ON DELETE CASCADE,
    ordinal INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('goal', 'relation')),
    operation TEXT NOT NULL CHECK (operation IN ('create', 'deactivate')),
    payload_json TEXT NOT NULL,
    source_refs_json TEXT NOT NULL,
    reason TEXT NOT NULL,
    explanation_json TEXT,
    confidence REAL NOT NULL,
    affected_objects_json TEXT NOT NULL,
    baseline_versions_json TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('pending', 'conflict', 'superseded', 'approved', 'applied', 'rejected', 'dismissed')),
    conflict_json TEXT,
    materialized_objects_json TEXT NOT NULL DEFAULT '[]',
    revision_proposal_id TEXT REFERENCES goal_tree_proposals(proposal_id),
    supersedes_item_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(proposal_id, ordinal)
  );
CREATE TABLE goal_tree_proposals (
    proposal_id TEXT PRIMARY KEY,
    root_goal_id TEXT REFERENCES goals(goal_id) ON DELETE SET NULL,
    submitted_by TEXT NOT NULL,
    submitted_session_id TEXT,
    state TEXT NOT NULL CHECK (state IN ('pending', 'superseded', 'approved', 'partially_applied', 'rejected', 'dismissed', 'closed')),
    version INTEGER NOT NULL,
    supersedes_proposal_id TEXT REFERENCES goal_tree_proposals(proposal_id),
    base_event_cursor INTEGER NOT NULL,
    summary TEXT NOT NULL,
    narrative_json TEXT,
    decision_json TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    decided_at TEXT
  );
CREATE TABLE goal_work_events (
    event_id TEXT PRIMARY KEY,
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('configuration', 'report', 'system')),
    type_id TEXT,
    type_version INTEGER,
    title TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    actor_kind TEXT,
    received_at TEXT NOT NULL,
    journal_seq INTEGER NOT NULL,
    config_version INTEGER
  );
CREATE TABLE goals (
    goal_id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    outcome TEXT NOT NULL,
    why TEXT NOT NULL,
    business_logic TEXT NOT NULL,
    in_scope_json TEXT NOT NULL DEFAULT '[]',
    out_of_scope_json TEXT NOT NULL DEFAULT '[]',
    constraints_json TEXT NOT NULL DEFAULT '[]',
    required_inputs_json TEXT NOT NULL DEFAULT '[]',
    promised_outputs_json TEXT NOT NULL DEFAULT '[]',
    decomposition_review_json TEXT,
    definition_state TEXT NOT NULL CHECK (definition_state IN ('draft', 'accepted')),
    decomposition_state TEXT NOT NULL CHECK (decomposition_state IN ('abstract', 'frontier_open', 'closed_leaf', 'closed_compound')),
    validity_state TEXT NOT NULL CHECK (validity_state IN ('valid', 'needs_revalidation', 'invalidated')),
    fulfillment_state TEXT NOT NULL CHECK (fulfillment_state IN ('unmet', 'satisfied')),
    trashed_at TEXT,
    trashed_by TEXT,
    archived_at TEXT,
    archived_by TEXT,
    priority INTEGER NOT NULL DEFAULT 0,
    accepted_by TEXT,
    accepted_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
CREATE TABLE guidance_entries (
  guidance_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project_root(project_id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  kind TEXT NOT NULL CHECK (kind IN ('context', 'requirement', 'constraint', 'convention', 'workflow', 'quality_bar')),
  content TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  source_refs_json TEXT NOT NULL DEFAULT '[]',
  created_by TEXT NOT NULL,
  confirmation_summary TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(project_id, position),
  UNIQUE(project_id, kind, content_hash)
);
CREATE TABLE guidance_proposals (
  proposal_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project_root(project_id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('add', 'edit', 'deactivate', 'restore')),
  guidance_id TEXT,
  kind TEXT CHECK (kind IS NULL OR kind IN ('context', 'requirement', 'constraint', 'convention', 'workflow', 'quality_bar')),
  content TEXT,
  source_refs_json TEXT NOT NULL DEFAULT '[]',
  reason TEXT NOT NULL,
  proposed_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE guidance_revisions (
  revision_id TEXT PRIMARY KEY,
  guidance_id TEXT NOT NULL REFERENCES guidance_entries(guidance_id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES project_root(project_id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('context', 'requirement', 'constraint', 'convention', 'workflow', 'quality_bar')),
  content TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  source_refs_json TEXT NOT NULL DEFAULT '[]',
  active INTEGER NOT NULL CHECK (active IN (0, 1)),
  changed_by TEXT NOT NULL,
  change_kind TEXT NOT NULL CHECK (change_kind IN ('created', 'edited', 'deactivated', 'restored')),
  confirmation_summary TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(guidance_id, revision)
);
CREATE TABLE home_layouts (
    actor_id TEXT PRIMARY KEY,
    layout_json TEXT NOT NULL,
    previous_json TEXT,
    updated_at TEXT NOT NULL
  );
CREATE TABLE home_layouts_replica_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL);
CREATE TABLE home_layouts_replica_conflicts (key TEXT PRIMARY KEY, event TEXT NOT NULL, reason TEXT NOT NULL, waiting INTEGER NOT NULL DEFAULT 0);
CREATE TABLE home_layouts_replica_extras (key TEXT PRIMARY KEY, json TEXT NOT NULL);
CREATE TABLE home_layouts_replica_heads (key TEXT PRIMARY KEY, revision INTEGER NOT NULL);
CREATE TABLE home_layouts_replica_outbox (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, operation TEXT NOT NULL);
CREATE TABLE home_layouts_replica_reasserts (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, held INTEGER NOT NULL DEFAULT 0);
CREATE TABLE home_layouts_replica_resolutions (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, choice TEXT NOT NULL, local_json TEXT NOT NULL, remote_json TEXT NOT NULL);
CREATE TABLE home_layouts_replica_state (id INTEGER PRIMARY KEY CHECK(id=1), device TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT 0, applying INTEGER NOT NULL DEFAULT 0);
CREATE TABLE home_pieces (
    actor_id TEXT NOT NULL,
    piece_id TEXT NOT NULL,
    content_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (actor_id, piece_id)
  );
CREATE TABLE home_pieces_replica_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL);
CREATE TABLE home_pieces_replica_conflicts (key TEXT PRIMARY KEY, event TEXT NOT NULL, reason TEXT NOT NULL, waiting INTEGER NOT NULL DEFAULT 0);
CREATE TABLE home_pieces_replica_extras (key TEXT PRIMARY KEY, json TEXT NOT NULL);
CREATE TABLE home_pieces_replica_heads (key TEXT PRIMARY KEY, revision INTEGER NOT NULL);
CREATE TABLE home_pieces_replica_outbox (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, operation TEXT NOT NULL);
CREATE TABLE home_pieces_replica_reasserts (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, held INTEGER NOT NULL DEFAULT 0);
CREATE TABLE home_pieces_replica_resolutions (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, choice TEXT NOT NULL, local_json TEXT NOT NULL, remote_json TEXT NOT NULL);
CREATE TABLE home_pieces_replica_state (id INTEGER PRIMARY KEY CHECK(id=1), device TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT 0, applying INTEGER NOT NULL DEFAULT 0);
CREATE TABLE idempotency_records (
          project_id TEXT NOT NULL REFERENCES project_root(project_id) ON DELETE CASCADE,
          actor_id TEXT NOT NULL,
          operation TEXT NOT NULL,
          idempotency_key TEXT NOT NULL,
          request_hash TEXT NOT NULL,
          outcome_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY (project_id, actor_id, operation, idempotency_key)
        );
CREATE TABLE inbox_scene_bindings (
      scene_id TEXT PRIMARY KEY,
      action_binding_json TEXT NOT NULL,
      binding_revision TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
CREATE TABLE input_bindings (
    binding_id TEXT PRIMARY KEY,
    goal_id TEXT NOT NULL REFERENCES goals(goal_id),
    input_name TEXT NOT NULL,
    source_type TEXT NOT NULL,
    source_ref TEXT NOT NULL,
    snapshot_digest TEXT,
    state TEXT NOT NULL CHECK (state IN ('proposed', 'confirmed', 'inactive')),
    reason TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
CREATE TABLE listener_deliveries (
      source_id TEXT NOT NULL,
      operation_id TEXT NOT NULL,
      raw_event_id TEXT NOT NULL,
      provider_dedupe_id TEXT NOT NULL,
      raw_event_json TEXT NOT NULL,
      cursor_after_json TEXT,
      adapter_plugin_id TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('pending', 'retry_wait', 'accepted', 'quarantined')),
      attempt INTEGER NOT NULL DEFAULT 0,
      signal_id TEXT,
      last_error_code TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (source_id, raw_event_id)
    );
CREATE TABLE listener_instances (
      source_id TEXT NOT NULL,
      cursor_json TEXT NOT NULL DEFAULT '{}',
      state TEXT NOT NULL CHECK (state IN ('idle', 'listening', 'retry_wait', 'quarantined')),
      attempt INTEGER NOT NULL DEFAULT 0,
      retry_at TEXT,
      last_error_code TEXT,
      lease_owner TEXT,
      lease_expires_at TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (source_id)
    );
CREATE TABLE material_recent_uses (
  caller_kind TEXT NOT NULL CHECK (caller_kind IN ('user', 'plugin')),
  caller_id TEXT NOT NULL,
  subject_kind TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  ref_json TEXT NOT NULL,
  sequence INTEGER NOT NULL,
  used_at TEXT NOT NULL,
  PRIMARY KEY (caller_kind, caller_id, subject_kind, subject_id)
);
CREATE TABLE molis_storage_space (singleton INTEGER PRIMARY KEY CHECK(singleton=1), space_id TEXT NOT NULL, descriptor TEXT NOT NULL);
CREATE TABLE opaque_blobs (
    namespace TEXT NOT NULL, key TEXT NOT NULL, opaque TEXT NOT NULL, cas_token TEXT NOT NULL,
    PRIMARY KEY (namespace, key)
  );
CREATE TABLE plugin_event_cursors (
      project_id TEXT NOT NULL,
      subscriber_plugin_id TEXT NOT NULL,
      subscriber_install_id TEXT NOT NULL,
      subscriber_generation TEXT NOT NULL,
      revision TEXT NOT NULL DEFAULT '',
      source_plugin_id TEXT NOT NULL,
      event_type_id TEXT NOT NULL,
      type_version INTEGER NOT NULL,
      delivered_sequence INTEGER NOT NULL DEFAULT 0,
      state TEXT NOT NULL,
      retry_at TEXT,
      last_error_code TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (project_id, subscriber_plugin_id, subscriber_install_id, subscriber_generation, source_plugin_id, event_type_id, type_version)
    );
CREATE TABLE plugin_event_resolutions (
      resolution_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, subscriber_plugin_id TEXT NOT NULL, record_json TEXT NOT NULL
    );
CREATE TABLE plugin_events (
      event_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      sequence INTEGER NOT NULL,
      event_type_id TEXT NOT NULL,
      type_version INTEGER NOT NULL,
      source_plugin_id TEXT NOT NULL,
      source_install_id TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      correlation_id TEXT,
      occurred_at TEXT NOT NULL
    );
CREATE TABLE plugin_input_groups (
      project_id TEXT NOT NULL,
      plugin_id TEXT NOT NULL,
      group_id TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (project_id, plugin_id)
    );
CREATE TABLE plugin_notifications (
      notification_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      sender_plugin_id TEXT NOT NULL,
      sender_install_id TEXT NOT NULL,
      sender_generation TEXT NOT NULL,
      key TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      body TEXT NOT NULL,
      open_plugin_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      delivered_at TEXT,
      item_id TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error_code TEXT,
      UNIQUE (sender_install_id, sender_generation, key)
    );
CREATE TABLE plugin_port_artifact_bindings (
      project_id TEXT NOT NULL,
      target_plugin_id TEXT NOT NULL,
      target_port TEXT NOT NULL,
      version_uuid TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (project_id, target_plugin_id, target_port)
    );
CREATE TABLE plugin_port_bindings (
      project_id TEXT NOT NULL,
      target_plugin_id TEXT NOT NULL,
      target_port TEXT NOT NULL,
      source_plugin_id TEXT NOT NULL,
      source_port TEXT NOT NULL,
      origin TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (project_id, target_plugin_id, target_port)
    );
CREATE TABLE plugin_port_outputs (
      project_id TEXT NOT NULL,
      plugin_id TEXT NOT NULL,
      port TEXT NOT NULL,
      version_uuid TEXT,
      invalidated_reason TEXT,
      scope_key TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (project_id, plugin_id, port)
    );
CREATE TABLE plugin_private_values (
      install_id TEXT NOT NULL,
      item_key TEXT NOT NULL,
      item_value TEXT NOT NULL,
      PRIMARY KEY (install_id, item_key)
    );
CREATE TABLE process_items_replica_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL);
CREATE TABLE process_items_replica_conflicts (key TEXT PRIMARY KEY, event TEXT NOT NULL, reason TEXT NOT NULL, waiting INTEGER NOT NULL DEFAULT 0);
CREATE TABLE process_items_replica_extras (key TEXT PRIMARY KEY, json TEXT NOT NULL);
CREATE TABLE process_items_replica_heads (key TEXT PRIMARY KEY, revision INTEGER NOT NULL);
CREATE TABLE process_items_replica_outbox (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, operation TEXT NOT NULL);
CREATE TABLE process_items_replica_reasserts (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, held INTEGER NOT NULL DEFAULT 0);
CREATE TABLE process_items_replica_resolutions (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, choice TEXT NOT NULL, local_json TEXT NOT NULL, remote_json TEXT NOT NULL);
CREATE TABLE process_items_replica_state (id INTEGER PRIMARY KEY CHECK(id=1), device TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT 0, applying INTEGER NOT NULL DEFAULT 0);
CREATE TABLE project_approval_rules (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project_root(project_id) ON DELETE CASCADE,
  scope_json TEXT NOT NULL CHECK (json_valid(scope_json)),
  rule_order INTEGER NOT NULL CHECK (rule_order > 0),
  requires_person INTEGER CHECK (requires_person IN (0, 1)),
  revision INTEGER NOT NULL CHECK (revision > 0),
  state TEXT NOT NULL CHECK (state IN ('active', 'replaced', 'withdrawn')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  reason TEXT NOT NULL,
  changed_by TEXT,
  changed_at TEXT,
  change_reason TEXT,
  CHECK ((changed_by IS NULL) = (changed_at IS NULL)),
  CHECK ((changed_at IS NULL) = (change_reason IS NULL))
);
CREATE TABLE project_approvals_replica_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL);
CREATE TABLE project_approvals_replica_conflicts (key TEXT PRIMARY KEY, event TEXT NOT NULL, reason TEXT NOT NULL, waiting INTEGER NOT NULL DEFAULT 0);
CREATE TABLE project_approvals_replica_extras (key TEXT PRIMARY KEY, json TEXT NOT NULL);
CREATE TABLE project_approvals_replica_heads (key TEXT PRIMARY KEY, revision INTEGER NOT NULL);
CREATE TABLE project_approvals_replica_outbox (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, operation TEXT NOT NULL);
CREATE TABLE project_approvals_replica_reasserts (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, held INTEGER NOT NULL DEFAULT 0);
CREATE TABLE project_approvals_replica_resolutions (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, choice TEXT NOT NULL, local_json TEXT NOT NULL, remote_json TEXT NOT NULL);
CREATE TABLE project_approvals_replica_state (id INTEGER PRIMARY KEY CHECK(id=1), device TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT 0, applying INTEGER NOT NULL DEFAULT 0);
CREATE TABLE project_guidance_replica_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL);
CREATE TABLE project_guidance_replica_conflicts (key TEXT PRIMARY KEY, event TEXT NOT NULL, reason TEXT NOT NULL, waiting INTEGER NOT NULL DEFAULT 0);
CREATE TABLE project_guidance_replica_extras (key TEXT PRIMARY KEY, json TEXT NOT NULL);
CREATE TABLE project_guidance_replica_heads (key TEXT PRIMARY KEY, revision INTEGER NOT NULL);
CREATE TABLE project_guidance_replica_outbox (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, operation TEXT NOT NULL);
CREATE TABLE project_guidance_replica_reasserts (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, held INTEGER NOT NULL DEFAULT 0);
CREATE TABLE project_guidance_replica_resolutions (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, choice TEXT NOT NULL, local_json TEXT NOT NULL, remote_json TEXT NOT NULL);
CREATE TABLE project_guidance_replica_state (id INTEGER PRIMARY KEY CHECK(id=1), device TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT 0, applying INTEGER NOT NULL DEFAULT 0);
CREATE TABLE project_review_decisions (
  decision_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project_root(project_id) ON DELETE CASCADE,
  request_id TEXT,
  request_key TEXT,
  record_json TEXT NOT NULL CHECK (json_valid(record_json)),
  recorded_at TEXT NOT NULL,
  CHECK ((request_id IS NULL) = (request_key IS NULL)),
  UNIQUE(project_id, request_id),
  UNIQUE(project_id, request_key)
);
CREATE TABLE project_root (
      project_id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL
    );
CREATE TABLE project_runtime_setting_receipts (
    project_id TEXT NOT NULL, actor_id TEXT NOT NULL, request_id TEXT NOT NULL,
    request_json TEXT NOT NULL, result_json TEXT NOT NULL,
    PRIMARY KEY (project_id, actor_id, request_id)
  );
CREATE TABLE project_runtime_settings (project_id TEXT PRIMARY KEY, runtime_id TEXT, revision INTEGER NOT NULL DEFAULT 0);
CREATE TABLE schedule_conversation_tasks (
      task_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      instructions TEXT NOT NULL,
      hour INTEGER NOT NULL,
      minute INTEGER NOT NULL,
      notify_important INTEGER NOT NULL CHECK (notify_important IN (0, 1)),
      enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
      archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
      unread INTEGER NOT NULL CHECK (unread IN (0, 1)),
      job_id TEXT,
      last_run_at TEXT,
      last_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      repeat TEXT NOT NULL DEFAULT 'daily',
      run_at TEXT,
      subject_kind TEXT,
      subject_id TEXT
    );
CREATE TABLE schedule_conversation_turns (
      turn_id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('user', 'assistant', 'system')),
      text TEXT NOT NULL,
      important INTEGER NOT NULL CHECK (important IN (0, 1)),
      created_at TEXT NOT NULL,
      FOREIGN KEY (task_id) REFERENCES schedule_conversation_tasks(task_id)
    );
CREATE TABLE schedule_missed_runs (
    run_id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('task', 'operation', 'reminder')),
    ref TEXT NOT NULL, title TEXT NOT NULL, due_at TEXT NOT NULL, missed_at TEXT NOT NULL,
    decision TEXT CHECK (decision IN ('run_now', 'skip')), decided_at TEXT
  );
CREATE TABLE schedule_operation_occurrences (
    operation_id TEXT NOT NULL, due_at TEXT NOT NULL, record_json TEXT NOT NULL,
    PRIMARY KEY (operation_id, due_at)
  );
CREATE TABLE schedule_operations (
    id TEXT PRIMARY KEY, job_id TEXT NOT NULL UNIQUE, record_json TEXT NOT NULL
  );
CREATE TABLE schedule_plugin_reminders (
    id TEXT PRIMARY KEY, plugin_id TEXT NOT NULL, installation_id TEXT,
    record_json TEXT NOT NULL
  );
CREATE TABLE signal_events (
      event_id TEXT PRIMARY KEY,
      signal_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('signal.accepted', 'signal.changed')),
      revision INTEGER NOT NULL,
      at TEXT NOT NULL
    );
CREATE TABLE signal_revisions (
      signal_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      content_hash TEXT NOT NULL,
      draft_json TEXT NOT NULL,
      accepted_at TEXT NOT NULL,
      PRIMARY KEY (signal_id, revision)
    );
CREATE TABLE signals (
      signal_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      provider_dedupe_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      occurred_at TEXT NOT NULL,
      observed_at TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      content_refs_json TEXT NOT NULL DEFAULT '[]',
      raw_event_id TEXT NOT NULL,
      adapter_plugin_id TEXT NOT NULL,
      provenance_json TEXT NOT NULL,
      revision INTEGER NOT NULL,
      content_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (signal_id),
      UNIQUE (source_id, provider_dedupe_id)
    );
CREATE TABLE source_events (
      event_id TEXT PRIMARY KEY,
      source_id TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('source.created', 'source.updated', 'source.status_changed', 'source.retired')),
      payload_json TEXT NOT NULL,
      at TEXT NOT NULL
    );
CREATE TABLE surface_corrections (
    actor_id TEXT NOT NULL,
    slot_key TEXT NOT NULL,
    subject_kind TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    correction TEXT NOT NULL,
    form TEXT,
    position INTEGER,
    revision INTEGER NOT NULL,
    recorded_at TEXT NOT NULL,
    PRIMARY KEY (actor_id, slot_key, subject_kind, subject_id, correction)
  );
CREATE TABLE surface_corrections_replica_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL);
CREATE TABLE surface_corrections_replica_conflicts (key TEXT PRIMARY KEY, event TEXT NOT NULL, reason TEXT NOT NULL, waiting INTEGER NOT NULL DEFAULT 0);
CREATE TABLE surface_corrections_replica_extras (key TEXT PRIMARY KEY, json TEXT NOT NULL);
CREATE TABLE surface_corrections_replica_heads (key TEXT PRIMARY KEY, revision INTEGER NOT NULL);
CREATE TABLE surface_corrections_replica_outbox (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, operation TEXT NOT NULL);
CREATE TABLE surface_corrections_replica_reasserts (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, held INTEGER NOT NULL DEFAULT 0);
CREATE TABLE surface_corrections_replica_resolutions (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, choice TEXT NOT NULL, local_json TEXT NOT NULL, remote_json TEXT NOT NULL);
CREATE TABLE surface_corrections_replica_state (id INTEGER PRIMARY KEY CHECK(id=1), device TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT 0, applying INTEGER NOT NULL DEFAULT 0);
CREATE TABLE sync_061d56ba1ed3d2fee926330c0745_aggregate_editor_versions (key TEXT PRIMARY KEY, version INTEGER NOT NULL);
CREATE TABLE sync_061d56ba1ed3d2fee926330c0745_context (id INTEGER PRIMARY KEY CHECK(id=1), project_id TEXT);
CREATE TABLE sync_061d56ba1ed3d2fee926330c0745_replica_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL);
CREATE TABLE sync_061d56ba1ed3d2fee926330c0745_replica_conflicts (key TEXT PRIMARY KEY, event TEXT NOT NULL, reason TEXT NOT NULL, waiting INTEGER NOT NULL DEFAULT 0);
CREATE TABLE sync_061d56ba1ed3d2fee926330c0745_replica_extras (key TEXT PRIMARY KEY, json TEXT NOT NULL);
CREATE TABLE sync_061d56ba1ed3d2fee926330c0745_replica_heads (key TEXT PRIMARY KEY, revision INTEGER NOT NULL);
CREATE TABLE sync_061d56ba1ed3d2fee926330c0745_replica_outbox (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, operation TEXT NOT NULL);
CREATE TABLE sync_061d56ba1ed3d2fee926330c0745_replica_reasserts (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, held INTEGER NOT NULL DEFAULT 0);
CREATE TABLE sync_061d56ba1ed3d2fee926330c0745_replica_resolutions (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, choice TEXT NOT NULL, local_json TEXT NOT NULL, remote_json TEXT NOT NULL);
CREATE TABLE sync_061d56ba1ed3d2fee926330c0745_replica_state (id INTEGER PRIMARY KEY CHECK(id=1), device TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT 0, applying INTEGER NOT NULL DEFAULT 0);
CREATE TABLE sync_3a20b05f2f687b57636be36d9431_aggregate_editor_versions (key TEXT PRIMARY KEY, version INTEGER NOT NULL);
CREATE TABLE sync_3a20b05f2f687b57636be36d9431_context (id INTEGER PRIMARY KEY CHECK(id=1), project_id TEXT);
CREATE TABLE sync_3a20b05f2f687b57636be36d9431_replica_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL);
CREATE TABLE sync_3a20b05f2f687b57636be36d9431_replica_conflicts (key TEXT PRIMARY KEY, event TEXT NOT NULL, reason TEXT NOT NULL, waiting INTEGER NOT NULL DEFAULT 0);
CREATE TABLE sync_3a20b05f2f687b57636be36d9431_replica_extras (key TEXT PRIMARY KEY, json TEXT NOT NULL);
CREATE TABLE sync_3a20b05f2f687b57636be36d9431_replica_heads (key TEXT PRIMARY KEY, revision INTEGER NOT NULL);
CREATE TABLE sync_3a20b05f2f687b57636be36d9431_replica_outbox (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, operation TEXT NOT NULL);
CREATE TABLE sync_3a20b05f2f687b57636be36d9431_replica_reasserts (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, held INTEGER NOT NULL DEFAULT 0);
CREATE TABLE sync_3a20b05f2f687b57636be36d9431_replica_resolutions (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, choice TEXT NOT NULL, local_json TEXT NOT NULL, remote_json TEXT NOT NULL);
CREATE TABLE sync_3a20b05f2f687b57636be36d9431_replica_state (id INTEGER PRIMARY KEY CHECK(id=1), device TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT 0, applying INTEGER NOT NULL DEFAULT 0);
CREATE TABLE sync_a29e9249f39c9c9c08d406eb37f3_aggregate_editor_versions (key TEXT PRIMARY KEY, version INTEGER NOT NULL);
CREATE TABLE sync_a29e9249f39c9c9c08d406eb37f3_context (id INTEGER PRIMARY KEY CHECK(id=1), project_id TEXT);
CREATE TABLE sync_a29e9249f39c9c9c08d406eb37f3_replica_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL);
CREATE TABLE sync_a29e9249f39c9c9c08d406eb37f3_replica_conflicts (key TEXT PRIMARY KEY, event TEXT NOT NULL, reason TEXT NOT NULL, waiting INTEGER NOT NULL DEFAULT 0);
CREATE TABLE sync_a29e9249f39c9c9c08d406eb37f3_replica_extras (key TEXT PRIMARY KEY, json TEXT NOT NULL);
CREATE TABLE sync_a29e9249f39c9c9c08d406eb37f3_replica_heads (key TEXT PRIMARY KEY, revision INTEGER NOT NULL);
CREATE TABLE sync_a29e9249f39c9c9c08d406eb37f3_replica_outbox (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, operation TEXT NOT NULL);
CREATE TABLE sync_a29e9249f39c9c9c08d406eb37f3_replica_reasserts (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, held INTEGER NOT NULL DEFAULT 0);
CREATE TABLE sync_a29e9249f39c9c9c08d406eb37f3_replica_resolutions (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, choice TEXT NOT NULL, local_json TEXT NOT NULL, remote_json TEXT NOT NULL);
CREATE TABLE sync_a29e9249f39c9c9c08d406eb37f3_replica_state (id INTEGER PRIMARY KEY CHECK(id=1), device TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT 0, applying INTEGER NOT NULL DEFAULT 0);
CREATE TABLE sync_b62d7ad0f1b67df61dc50a73cd68_aggregate_editor_versions (key TEXT PRIMARY KEY, version INTEGER NOT NULL);
CREATE TABLE sync_b62d7ad0f1b67df61dc50a73cd68_context (id INTEGER PRIMARY KEY CHECK(id=1), project_id TEXT);
CREATE TABLE sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL);
CREATE TABLE sync_b62d7ad0f1b67df61dc50a73cd68_replica_conflicts (key TEXT PRIMARY KEY, event TEXT NOT NULL, reason TEXT NOT NULL, waiting INTEGER NOT NULL DEFAULT 0);
CREATE TABLE sync_b62d7ad0f1b67df61dc50a73cd68_replica_extras (key TEXT PRIMARY KEY, json TEXT NOT NULL);
CREATE TABLE sync_b62d7ad0f1b67df61dc50a73cd68_replica_heads (key TEXT PRIMARY KEY, revision INTEGER NOT NULL);
CREATE TABLE sync_b62d7ad0f1b67df61dc50a73cd68_replica_outbox (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, operation TEXT NOT NULL);
CREATE TABLE sync_b62d7ad0f1b67df61dc50a73cd68_replica_reasserts (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, held INTEGER NOT NULL DEFAULT 0);
CREATE TABLE sync_b62d7ad0f1b67df61dc50a73cd68_replica_resolutions (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, choice TEXT NOT NULL, local_json TEXT NOT NULL, remote_json TEXT NOT NULL);
CREATE TABLE sync_b62d7ad0f1b67df61dc50a73cd68_replica_state (id INTEGER PRIMARY KEY CHECK(id=1), device TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT 0, applying INTEGER NOT NULL DEFAULT 0);
CREATE TABLE sync_c84d4c4e5cf33c0cd25515d359db_aggregate_editor_versions (key TEXT PRIMARY KEY, version INTEGER NOT NULL);
CREATE TABLE sync_c84d4c4e5cf33c0cd25515d359db_context (id INTEGER PRIMARY KEY CHECK(id=1), project_id TEXT);
CREATE TABLE sync_c84d4c4e5cf33c0cd25515d359db_replica_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL);
CREATE TABLE sync_c84d4c4e5cf33c0cd25515d359db_replica_conflicts (key TEXT PRIMARY KEY, event TEXT NOT NULL, reason TEXT NOT NULL, waiting INTEGER NOT NULL DEFAULT 0);
CREATE TABLE sync_c84d4c4e5cf33c0cd25515d359db_replica_extras (key TEXT PRIMARY KEY, json TEXT NOT NULL);
CREATE TABLE sync_c84d4c4e5cf33c0cd25515d359db_replica_heads (key TEXT PRIMARY KEY, revision INTEGER NOT NULL);
CREATE TABLE sync_c84d4c4e5cf33c0cd25515d359db_replica_outbox (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, operation TEXT NOT NULL);
CREATE TABLE sync_c84d4c4e5cf33c0cd25515d359db_replica_reasserts (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, held INTEGER NOT NULL DEFAULT 0);
CREATE TABLE sync_c84d4c4e5cf33c0cd25515d359db_replica_resolutions (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, choice TEXT NOT NULL, local_json TEXT NOT NULL, remote_json TEXT NOT NULL);
CREATE TABLE sync_c84d4c4e5cf33c0cd25515d359db_replica_state (id INTEGER PRIMARY KEY CHECK(id=1), device TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT 0, applying INTEGER NOT NULL DEFAULT 0);
CREATE INDEX artifact_versions_type_idx
    ON artifact_versions(visibility, artifact_type_id, schema_version, lifecycle_state);
CREATE UNIQUE INDEX artifact_versions_uuid_idx ON artifact_versions(version_uuid);
CREATE INDEX artifacts_project_idx
    ON artifacts(project_id, visibility, created_at DESC, artifact_id);
CREATE INDEX acceptance_checks_by_subject ON acceptance_checks (subject_no, requirement_id, clock);
CREATE INDEX acceptance_decisions_by_subject ON acceptance_decisions (subject_no, requirement_id, clock);
CREATE INDEX acceptance_evidence_by_subject ON acceptance_evidence (subject_no, recorded_at);
CREATE INDEX acceptance_goal_idx ON acceptance_criteria(goal_id);
CREATE INDEX acceptance_replica_changes_key ON acceptance_replica_changes(key);
CREATE INDEX artifacts_replica_changes_key ON artifacts_replica_changes(key);
CREATE INDEX attention_replica_changes_key ON attention_replica_changes(key);
CREATE INDEX context_edges_source_idx ON context_edges
    (scope_kind, scope_id, relation_type, json_extract(source_json, '$.module'), json_extract(source_json, '$.id'));
CREATE INDEX events_project_idx ON events(project_id, seq);
CREATE INDEX feed_item_events_project_item_idx
      ON feed_item_events(item_id, at, event_id);
CREATE UNIQUE INDEX feed_items_project_signal_idx
      ON feed_items(signal_id) WHERE signal_id IS NOT NULL;
CREATE UNIQUE INDEX feed_items_project_source_external_idx
      ON feed_items(source_id, external_id)
      WHERE source_id IS NOT NULL AND external_id IS NOT NULL;
CREATE INDEX feed_items_project_updated_idx
      ON feed_items(disposition, source_updated_at DESC);
CREATE INDEX feed_materials_project_item_idx
      ON feed_materials(item_id, updated_at DESC, material_id);
CREATE INDEX feed_out_rules_project_enabled_idx
      ON feed_out_rules(enabled, created_at, rule_id);
CREATE INDEX feed_source_runs_project_source_idx
      ON feed_source_runs(source_id, started_at DESC);
CREATE INDEX feed_sources_project_updated_idx
      ON feed_sources(updated_at DESC, source_id);
CREATE INDEX goal_event_applied_decisions_goal_idx
    ON goal_event_applied_decisions(goal_id, recorded_at);
CREATE INDEX goal_event_closures_goal_idx
    ON goal_event_closures(goal_id, recorded_at);
CREATE INDEX goal_event_concerns_goal_idx
    ON goal_event_concerns(goal_id, status);
CREATE INDEX goal_event_decision_requests_goal_idx
    ON goal_event_decision_requests(goal_id, status);
CREATE INDEX goal_event_progress_summaries_goal_idx
    ON goal_event_progress_summaries(goal_id, recorded_at);
CREATE INDEX goal_event_types_goal_idx
    ON goal_event_types(goal_id, type_id, type_version);
CREATE UNIQUE INDEX goal_trash_one_open_per_goal
    ON goal_trash_records(goal_id)
    WHERE restored_at IS NULL;
CREATE INDEX goal_trash_records_goal_idx
    ON goal_trash_records(goal_id, restored_at, trashed_at);
CREATE INDEX goal_trash_relation_records_relation_idx
    ON goal_trash_relation_records(relation_id, restored_at);
CREATE INDEX goal_tree_item_effects_proposal_idx ON goal_tree_item_effects(proposal_id, item_id, created_at, effect_id);
CREATE INDEX goal_tree_proposal_items_project_idx
    ON goal_tree_proposal_items(state, item_id);
CREATE INDEX goal_tree_proposal_items_proposal_idx
    ON goal_tree_proposal_items(proposal_id, ordinal, item_id);
CREATE INDEX goal_tree_proposals_project_idx
    ON goal_tree_proposals(root_goal_id, state, created_at DESC, proposal_id);
CREATE INDEX goal_tree_proposals_supersedes_idx
    ON goal_tree_proposals(supersedes_proposal_id);
CREATE INDEX goal_work_events_goal_seq_idx
    ON goal_work_events(goal_id, journal_seq);
CREATE INDEX goals_archive_idx ON goals(archived_at);
CREATE INDEX goals_current_directory_idx ON goals(updated_at DESC, goal_id) WHERE archived_at IS NULL AND trashed_at IS NULL;
CREATE INDEX goals_ready_idx ON goals(definition_state, decomposition_state, validity_state, fulfillment_state);
CREATE INDEX goals_trash_idx ON goals(trashed_at);
CREATE INDEX guidance_entries_project_idx ON guidance_entries(project_id, position, guidance_id);
CREATE INDEX guidance_proposals_project_idx ON guidance_proposals(project_id, created_at, proposal_id);
CREATE INDEX guidance_revisions_project_idx ON guidance_revisions(project_id, guidance_id, revision DESC);
CREATE INDEX home_layouts_replica_changes_key ON home_layouts_replica_changes(key);
CREATE INDEX home_pieces_replica_changes_key ON home_pieces_replica_changes(key);
CREATE INDEX input_bindings_active_goal_idx ON input_bindings(goal_id, created_at, binding_id) WHERE state != 'inactive';
CREATE INDEX listener_deliveries_recovery_idx
      ON listener_deliveries(source_id, state, updated_at, raw_event_id);
CREATE INDEX material_recent_uses_caller_idx
  ON material_recent_uses(caller_kind, caller_id, sequence);
CREATE UNIQUE INDEX plugin_events_board_sequence ON plugin_events (project_id, sequence);
CREATE INDEX plugin_events_board_type_source
      ON plugin_events (project_id, event_type_id, type_version, source_plugin_id, sequence);
CREATE INDEX plugin_notifications_pending ON plugin_notifications (project_id, created_at) WHERE delivered_at IS NULL;
CREATE INDEX process_items_replica_changes_key ON process_items_replica_changes(key);
CREATE INDEX project_approval_rules_order ON project_approval_rules(project_id, rule_order, id);
CREATE INDEX project_approval_rules_scope ON project_approval_rules(project_id, scope_json, state, id);
CREATE INDEX project_approvals_replica_changes_key ON project_approvals_replica_changes(key);
CREATE INDEX project_guidance_replica_changes_key ON project_guidance_replica_changes(key);
CREATE INDEX project_review_decisions_history ON project_review_decisions(project_id, recorded_at, decision_id);
CREATE INDEX relations_from_idx ON goal_relations(from_goal_id, state);
CREATE INDEX relations_to_idx ON goal_relations(to_goal_id, state);
CREATE INDEX schedule_conversation_tasks_enabled_idx
      ON schedule_conversation_tasks(enabled, updated_at);
CREATE INDEX schedule_conversation_turns_task_idx
      ON schedule_conversation_turns(task_id, created_at);
CREATE INDEX schedule_plugin_reminders_owner ON schedule_plugin_reminders(plugin_id, installation_id);
CREATE INDEX signal_events_project_source_idx
      ON signal_events(source_id, at, event_id);
CREATE INDEX signals_project_source_observed_idx
      ON signals(source_id, observed_at DESC, signal_id);
CREATE INDEX source_events_project_source_idx
      ON source_events(source_id, at, event_id);
CREATE INDEX surface_corrections_replica_changes_key ON surface_corrections_replica_changes(key);
CREATE INDEX sync_061d56ba1ed3d2fee926330c0745_replica_changes_key ON sync_061d56ba1ed3d2fee926330c0745_replica_changes(key);
CREATE INDEX sync_3a20b05f2f687b57636be36d9431_replica_changes_key ON sync_3a20b05f2f687b57636be36d9431_replica_changes(key);
CREATE INDEX sync_a29e9249f39c9c9c08d406eb37f3_replica_changes_key ON sync_a29e9249f39c9c9c08d406eb37f3_replica_changes(key);
CREATE INDEX sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes_key ON sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key);
CREATE INDEX sync_c84d4c4e5cf33c0cd25515d359db_replica_changes_key ON sync_c84d4c4e5cf33c0cd25515d359db_replica_changes(key);
CREATE TRIGGER acceptance_checks_mark AFTER INSERT ON acceptance_checks BEGIN INSERT INTO acceptance_replica_changes(key) SELECT (SELECT json_array(s.project_id,'acceptance',s.provider_id,s.subject_kind,s.subject_id) FROM acceptance_subjects s WHERE s.subject_no=NEW.subject_no) WHERE (SELECT applying FROM acceptance_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER acceptance_checks_no_delete BEFORE DELETE ON acceptance_checks
  WHEN NOT EXISTS (SELECT 1 FROM acceptance_sync_resolving) BEGIN SELECT RAISE(ABORT, 'acceptance records are append-only'); END;
CREATE TRIGGER acceptance_checks_no_update BEFORE UPDATE ON acceptance_checks
  WHEN NOT EXISTS (SELECT 1 FROM acceptance_sync_resolving) BEGIN SELECT RAISE(ABORT, 'acceptance records are append-only'); END;
CREATE TRIGGER acceptance_decisions_mark AFTER INSERT ON acceptance_decisions BEGIN INSERT INTO acceptance_replica_changes(key) SELECT (SELECT json_array(s.project_id,'acceptance',s.provider_id,s.subject_kind,s.subject_id) FROM acceptance_subjects s WHERE s.subject_no=NEW.subject_no) WHERE (SELECT applying FROM acceptance_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER acceptance_decisions_no_delete BEFORE DELETE ON acceptance_decisions
  WHEN NOT EXISTS (SELECT 1 FROM acceptance_sync_resolving) BEGIN SELECT RAISE(ABORT, 'acceptance records are append-only'); END;
CREATE TRIGGER acceptance_decisions_no_update BEFORE UPDATE ON acceptance_decisions
  WHEN NOT EXISTS (SELECT 1 FROM acceptance_sync_resolving) BEGIN SELECT RAISE(ABORT, 'acceptance records are append-only'); END;
CREATE TRIGGER acceptance_deliveries_mark AFTER INSERT ON acceptance_deliveries BEGIN INSERT INTO acceptance_replica_changes(key) SELECT (SELECT json_array(s.project_id,'acceptance',s.provider_id,s.subject_kind,s.subject_id) FROM acceptance_subjects s WHERE s.subject_no=NEW.subject_no) WHERE (SELECT applying FROM acceptance_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER acceptance_deliveries_no_delete BEFORE DELETE ON acceptance_deliveries
  WHEN NOT EXISTS (SELECT 1 FROM acceptance_sync_resolving) BEGIN SELECT RAISE(ABORT, 'acceptance records are append-only'); END;
CREATE TRIGGER acceptance_deliveries_no_update BEFORE UPDATE ON acceptance_deliveries
  WHEN NOT EXISTS (SELECT 1 FROM acceptance_sync_resolving) BEGIN SELECT RAISE(ABORT, 'acceptance records are append-only'); END;
CREATE TRIGGER acceptance_evidence_mark AFTER INSERT ON acceptance_evidence BEGIN INSERT INTO acceptance_replica_changes(key) SELECT (SELECT json_array(s.project_id,'acceptance',s.provider_id,s.subject_kind,s.subject_id) FROM acceptance_subjects s WHERE s.subject_no=NEW.subject_no) WHERE (SELECT applying FROM acceptance_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER acceptance_evidence_no_delete BEFORE DELETE ON acceptance_evidence
  WHEN NOT EXISTS (SELECT 1 FROM acceptance_sync_resolving) BEGIN SELECT RAISE(ABORT, 'acceptance records are append-only'); END;
CREATE TRIGGER acceptance_evidence_no_update BEFORE UPDATE ON acceptance_evidence
  WHEN NOT EXISTS (SELECT 1 FROM acceptance_sync_resolving) BEGIN SELECT RAISE(ABORT, 'acceptance records are append-only'); END;
CREATE TRIGGER acceptance_requirements_mark AFTER INSERT ON acceptance_requirements BEGIN INSERT INTO acceptance_replica_changes(key) SELECT (SELECT json_array(s.project_id,'acceptance',s.provider_id,s.subject_kind,s.subject_id) FROM acceptance_subjects s WHERE s.subject_no=NEW.subject_no) WHERE (SELECT applying FROM acceptance_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER acceptance_requirements_no_delete BEFORE DELETE ON acceptance_requirements
  WHEN NOT EXISTS (SELECT 1 FROM acceptance_sync_resolving) BEGIN SELECT RAISE(ABORT, 'acceptance records are append-only'); END;
CREATE TRIGGER acceptance_requirements_no_update BEFORE UPDATE ON acceptance_requirements
  WHEN NOT EXISTS (SELECT 1 FROM acceptance_sync_resolving) BEGIN SELECT RAISE(ABORT, 'acceptance records are append-only'); END;
CREATE TRIGGER artifacts_sync_identity_delete AFTER DELETE ON artifacts WHEN OLD.visibility='library' AND OLD.kept_by_owner=0 BEGIN INSERT INTO artifacts_replica_changes(key) SELECT json_array(OLD.project_id,'artifact',OLD.artifact_id) WHERE (SELECT applying FROM artifacts_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER artifacts_sync_identity_insert AFTER INSERT ON artifacts WHEN NEW.visibility='library' AND NEW.kept_by_owner=0 AND EXISTS (SELECT 1 FROM artifact_versions v WHERE v.artifact_id=NEW.artifact_id AND v.visibility='library' AND v.supersedes_version IS NULL AND v.content_kind='reference' AND v.content_ref IS NOT NULL AND v.content_ref<>v.version_uuid AND v.content_ref NOT GLOB 'unavailable://*') BEGIN INSERT INTO artifacts_replica_changes(key) SELECT json_array(NEW.project_id,'artifact',NEW.artifact_id) WHERE (SELECT applying FROM artifacts_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER artifacts_sync_identity_update AFTER UPDATE ON artifacts WHEN NEW.visibility='library' AND NEW.kept_by_owner=0 AND EXISTS (SELECT 1 FROM artifact_versions v WHERE v.artifact_id=NEW.artifact_id AND v.visibility='library' AND v.supersedes_version IS NULL AND v.content_kind='reference' AND v.content_ref IS NOT NULL AND v.content_ref<>v.version_uuid AND v.content_ref NOT GLOB 'unavailable://*') BEGIN INSERT INTO artifacts_replica_changes(key) SELECT json_array(NEW.project_id,'artifact',NEW.artifact_id) WHERE (SELECT applying FROM artifacts_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER artifacts_sync_version_delete AFTER DELETE ON artifact_versions WHEN OLD.visibility='library' AND (SELECT project_id FROM artifacts WHERE artifact_id=OLD.artifact_id AND visibility='library') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM artifacts WHERE artifact_id=OLD.artifact_id AND visibility='library' AND kept_by_owner=1) AND OLD.content_kind='reference' AND OLD.content_ref IS NOT NULL AND OLD.content_ref<>OLD.version_uuid AND OLD.content_ref NOT GLOB 'unavailable://*' BEGIN INSERT INTO artifacts_replica_changes(key) SELECT json_array((SELECT project_id FROM artifacts WHERE artifact_id=OLD.artifact_id AND visibility='library'),'artifact',OLD.artifact_id) WHERE (SELECT applying FROM artifacts_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER artifacts_sync_version_insert AFTER INSERT ON artifact_versions WHEN NEW.visibility='library' AND (SELECT project_id FROM artifacts WHERE artifact_id=NEW.artifact_id AND visibility='library') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM artifacts WHERE artifact_id=NEW.artifact_id AND visibility='library' AND kept_by_owner=1) AND NEW.content_kind='reference' AND NEW.content_ref IS NOT NULL AND NEW.content_ref<>NEW.version_uuid AND NEW.content_ref NOT GLOB 'unavailable://*' AND EXISTS (SELECT 1 FROM artifact_versions v WHERE v.artifact_id=NEW.artifact_id AND v.visibility='library' AND v.supersedes_version IS NULL AND v.content_kind='reference' AND v.content_ref IS NOT NULL AND v.content_ref<>v.version_uuid AND v.content_ref NOT GLOB 'unavailable://*') BEGIN INSERT INTO artifacts_replica_changes(key) SELECT json_array((SELECT project_id FROM artifacts WHERE artifact_id=NEW.artifact_id AND visibility='library'),'artifact',NEW.artifact_id) WHERE (SELECT applying FROM artifacts_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER artifacts_sync_version_update AFTER UPDATE ON artifact_versions WHEN NEW.visibility='library' AND (SELECT project_id FROM artifacts WHERE artifact_id=NEW.artifact_id AND visibility='library') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM artifacts WHERE artifact_id=NEW.artifact_id AND visibility='library' AND kept_by_owner=1) AND NEW.content_kind='reference' AND NEW.content_ref IS NOT NULL AND NEW.content_ref<>NEW.version_uuid AND NEW.content_ref NOT GLOB 'unavailable://*' AND EXISTS (SELECT 1 FROM artifact_versions v WHERE v.artifact_id=NEW.artifact_id AND v.visibility='library' AND v.supersedes_version IS NULL AND v.content_kind='reference' AND v.content_ref IS NOT NULL AND v.content_ref<>v.version_uuid AND v.content_ref NOT GLOB 'unavailable://*') BEGIN INSERT INTO artifacts_replica_changes(key) SELECT json_array((SELECT project_id FROM artifacts WHERE artifact_id=NEW.artifact_id AND visibility='library'),'artifact',NEW.artifact_id) WHERE (SELECT applying FROM artifacts_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER home_pieces_delete AFTER DELETE ON home_pieces BEGIN INSERT INTO home_pieces_replica_changes(key) SELECT json_array((SELECT project_id FROM project_root),'home_pieces',OLD.piece_id) WHERE (SELECT applying FROM home_pieces_replica_state WHERE id=1)=0 AND ((SELECT count(*) FROM project_root)=1); END;
CREATE TRIGGER home_pieces_insert AFTER INSERT ON home_pieces BEGIN INSERT INTO home_pieces_replica_changes(key) SELECT json_array((SELECT project_id FROM project_root),'home_pieces',NEW.piece_id) WHERE (SELECT applying FROM home_pieces_replica_state WHERE id=1)=0 AND ((SELECT count(*) FROM project_root)=1); END;
CREATE TRIGGER home_pieces_update AFTER UPDATE ON home_pieces BEGIN INSERT INTO home_pieces_replica_changes(key) SELECT json_array((SELECT project_id FROM project_root),'home_pieces',NEW.piece_id) WHERE (SELECT applying FROM home_pieces_replica_state WHERE id=1)=0 AND ((SELECT count(*) FROM project_root)=1); END;
CREATE TRIGGER process_items_sync_identity_delete AFTER DELETE ON artifacts WHEN OLD.visibility='internal' AND OLD.kept_by_owner=0 BEGIN INSERT INTO process_items_replica_changes(key) SELECT json_array(OLD.project_id,'process_item',OLD.artifact_id) WHERE (SELECT applying FROM process_items_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER process_items_sync_identity_insert AFTER INSERT ON artifacts WHEN NEW.visibility='internal' AND NEW.kept_by_owner=0 BEGIN INSERT INTO process_items_replica_changes(key) SELECT json_array(NEW.project_id,'process_item',NEW.artifact_id) WHERE (SELECT applying FROM process_items_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER process_items_sync_identity_update AFTER UPDATE ON artifacts WHEN NEW.visibility='internal' AND NEW.kept_by_owner=0 BEGIN INSERT INTO process_items_replica_changes(key) SELECT json_array(NEW.project_id,'process_item',NEW.artifact_id) WHERE (SELECT applying FROM process_items_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER process_items_sync_version_delete AFTER DELETE ON artifact_versions WHEN OLD.visibility='internal' AND (SELECT project_id FROM artifacts WHERE artifact_id=OLD.artifact_id AND visibility='internal') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM artifacts WHERE artifact_id=OLD.artifact_id AND visibility='internal' AND kept_by_owner=1) BEGIN INSERT INTO process_items_replica_changes(key) SELECT json_array((SELECT project_id FROM artifacts WHERE artifact_id=OLD.artifact_id AND visibility='internal'),'process_item',OLD.artifact_id) WHERE (SELECT applying FROM process_items_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER process_items_sync_version_insert AFTER INSERT ON artifact_versions WHEN NEW.visibility='internal' AND (SELECT project_id FROM artifacts WHERE artifact_id=NEW.artifact_id AND visibility='internal') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM artifacts WHERE artifact_id=NEW.artifact_id AND visibility='internal' AND kept_by_owner=1) BEGIN INSERT INTO process_items_replica_changes(key) SELECT json_array((SELECT project_id FROM artifacts WHERE artifact_id=NEW.artifact_id AND visibility='internal'),'process_item',NEW.artifact_id) WHERE (SELECT applying FROM process_items_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER process_items_sync_version_update AFTER UPDATE ON artifact_versions WHEN NEW.visibility='internal' AND (SELECT project_id FROM artifacts WHERE artifact_id=NEW.artifact_id AND visibility='internal') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM artifacts WHERE artifact_id=NEW.artifact_id AND visibility='internal' AND kept_by_owner=1) BEGIN INSERT INTO process_items_replica_changes(key) SELECT json_array((SELECT project_id FROM artifacts WHERE artifact_id=NEW.artifact_id AND visibility='internal'),'process_item',NEW.artifact_id) WHERE (SELECT applying FROM process_items_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER attention_attention_dispositions_delete AFTER DELETE ON attention_dispositions BEGIN INSERT INTO attention_replica_changes(key) SELECT json_array(OLD.project_id,'project_attention',OLD.project_id) WHERE (SELECT applying FROM attention_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER attention_attention_dispositions_insert AFTER INSERT ON attention_dispositions BEGIN INSERT INTO attention_replica_changes(key) SELECT json_array(NEW.project_id,'project_attention',NEW.project_id) WHERE (SELECT applying FROM attention_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER attention_attention_dispositions_update AFTER UPDATE ON attention_dispositions BEGIN INSERT INTO attention_replica_changes(key) SELECT json_array(NEW.project_id,'project_attention',NEW.project_id) WHERE (SELECT applying FROM attention_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER home_layouts_delete AFTER DELETE ON home_layouts BEGIN INSERT INTO home_layouts_replica_changes(key) SELECT json_array((SELECT project_id FROM project_root),'home_layouts',(SELECT project_id FROM project_root)) WHERE (SELECT applying FROM home_layouts_replica_state WHERE id=1)=0 AND ((SELECT count(*) FROM project_root)=1); END;
CREATE TRIGGER home_layouts_insert AFTER INSERT ON home_layouts BEGIN INSERT INTO home_layouts_replica_changes(key) SELECT json_array((SELECT project_id FROM project_root),'home_layouts',(SELECT project_id FROM project_root)) WHERE (SELECT applying FROM home_layouts_replica_state WHERE id=1)=0 AND ((SELECT count(*) FROM project_root)=1); END;
CREATE TRIGGER home_layouts_update AFTER UPDATE ON home_layouts BEGIN INSERT INTO home_layouts_replica_changes(key) SELECT json_array((SELECT project_id FROM project_root),'home_layouts',(SELECT project_id FROM project_root)) WHERE (SELECT applying FROM home_layouts_replica_state WHERE id=1)=0 AND ((SELECT count(*) FROM project_root)=1); END;
CREATE TRIGGER project_approvals_decisions_insert AFTER INSERT ON project_review_decisions BEGIN INSERT INTO project_approvals_replica_changes(key) SELECT json_array(NEW.project_id,'project_approvals',NEW.project_id) WHERE (SELECT applying FROM project_approvals_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER project_approvals_rules_insert AFTER INSERT ON project_approval_rules BEGIN INSERT INTO project_approvals_replica_changes(key) SELECT json_array(NEW.project_id,'project_approvals',NEW.project_id) WHERE (SELECT applying FROM project_approvals_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER project_approvals_rules_update AFTER UPDATE ON project_approval_rules BEGIN INSERT INTO project_approvals_replica_changes(key) SELECT json_array(NEW.project_id,'project_approvals',NEW.project_id) WHERE (SELECT applying FROM project_approvals_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER project_guidance_entries_insert AFTER INSERT ON guidance_entries BEGIN INSERT INTO project_guidance_replica_changes(key) SELECT json_array(NEW.project_id,'project_guidance',NEW.project_id) WHERE (SELECT applying FROM project_guidance_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER project_guidance_entries_update AFTER UPDATE ON guidance_entries BEGIN INSERT INTO project_guidance_replica_changes(key) SELECT json_array(NEW.project_id,'project_guidance',NEW.project_id) WHERE (SELECT applying FROM project_guidance_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER project_guidance_revisions_insert AFTER INSERT ON guidance_revisions BEGIN INSERT INTO project_guidance_replica_changes(key) SELECT json_array(NEW.project_id,'project_guidance',NEW.project_id) WHERE (SELECT applying FROM project_guidance_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER surface_corrections_delete AFTER DELETE ON surface_corrections BEGIN INSERT INTO surface_corrections_replica_changes(key) SELECT json_array((SELECT project_id FROM project_root),'surface_corrections',(SELECT project_id FROM project_root)) WHERE (SELECT applying FROM surface_corrections_replica_state WHERE id=1)=0 AND ((SELECT count(*) FROM project_root)=1); END;
CREATE TRIGGER surface_corrections_insert AFTER INSERT ON surface_corrections BEGIN INSERT INTO surface_corrections_replica_changes(key) SELECT json_array((SELECT project_id FROM project_root),'surface_corrections',(SELECT project_id FROM project_root)) WHERE (SELECT applying FROM surface_corrections_replica_state WHERE id=1)=0 AND ((SELECT count(*) FROM project_root)=1); END;
CREATE TRIGGER surface_corrections_update AFTER UPDATE ON surface_corrections BEGIN INSERT INTO surface_corrections_replica_changes(key) SELECT json_array((SELECT project_id FROM project_root),'surface_corrections',(SELECT project_id FROM project_root)) WHERE (SELECT applying FROM surface_corrections_replica_state WHERE id=1)=0 AND ((SELECT count(*) FROM project_root)=1); END;
CREATE TRIGGER "sync_061d56ba1ed3d2fee926330c0745_track_0_delete" AFTER DELETE ON "feed_sources" BEGIN INSERT INTO sync_061d56ba1ed3d2fee926330c0745_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_061d56ba1ed3d2fee926330c0745_context" WHERE id=1),'project_sources',(SELECT project_id FROM "sync_061d56ba1ed3d2fee926330c0745_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_061d56ba1ed3d2fee926330c0745_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_061d56ba1ed3d2fee926330c0745_track_0_insert" AFTER INSERT ON "feed_sources" BEGIN INSERT INTO sync_061d56ba1ed3d2fee926330c0745_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_061d56ba1ed3d2fee926330c0745_context" WHERE id=1),'project_sources',(SELECT project_id FROM "sync_061d56ba1ed3d2fee926330c0745_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_061d56ba1ed3d2fee926330c0745_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_061d56ba1ed3d2fee926330c0745_track_0_update" AFTER UPDATE ON "feed_sources" BEGIN INSERT INTO sync_061d56ba1ed3d2fee926330c0745_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_061d56ba1ed3d2fee926330c0745_context" WHERE id=1),'project_sources',(SELECT project_id FROM "sync_061d56ba1ed3d2fee926330c0745_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_061d56ba1ed3d2fee926330c0745_replica_state WHERE id=1)=0;INSERT INTO sync_061d56ba1ed3d2fee926330c0745_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_061d56ba1ed3d2fee926330c0745_context" WHERE id=1),'project_sources',(SELECT project_id FROM "sync_061d56ba1ed3d2fee926330c0745_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_061d56ba1ed3d2fee926330c0745_context" WHERE id=1),'project_sources',(SELECT project_id FROM "sync_061d56ba1ed3d2fee926330c0745_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_061d56ba1ed3d2fee926330c0745_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_061d56ba1ed3d2fee926330c0745_track_1_delete" AFTER DELETE ON "source_events" BEGIN INSERT INTO sync_061d56ba1ed3d2fee926330c0745_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_061d56ba1ed3d2fee926330c0745_context" WHERE id=1),'project_sources',(SELECT project_id FROM "sync_061d56ba1ed3d2fee926330c0745_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_061d56ba1ed3d2fee926330c0745_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_061d56ba1ed3d2fee926330c0745_track_1_insert" AFTER INSERT ON "source_events" BEGIN INSERT INTO sync_061d56ba1ed3d2fee926330c0745_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_061d56ba1ed3d2fee926330c0745_context" WHERE id=1),'project_sources',(SELECT project_id FROM "sync_061d56ba1ed3d2fee926330c0745_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_061d56ba1ed3d2fee926330c0745_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_061d56ba1ed3d2fee926330c0745_track_1_update" AFTER UPDATE ON "source_events" BEGIN INSERT INTO sync_061d56ba1ed3d2fee926330c0745_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_061d56ba1ed3d2fee926330c0745_context" WHERE id=1),'project_sources',(SELECT project_id FROM "sync_061d56ba1ed3d2fee926330c0745_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_061d56ba1ed3d2fee926330c0745_replica_state WHERE id=1)=0;INSERT INTO sync_061d56ba1ed3d2fee926330c0745_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_061d56ba1ed3d2fee926330c0745_context" WHERE id=1),'project_sources',(SELECT project_id FROM "sync_061d56ba1ed3d2fee926330c0745_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_061d56ba1ed3d2fee926330c0745_context" WHERE id=1),'project_sources',(SELECT project_id FROM "sync_061d56ba1ed3d2fee926330c0745_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_061d56ba1ed3d2fee926330c0745_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_3a20b05f2f687b57636be36d9431_track_0_delete" AFTER DELETE ON "signals" BEGIN INSERT INTO sync_3a20b05f2f687b57636be36d9431_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_3a20b05f2f687b57636be36d9431_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_3a20b05f2f687b57636be36d9431_track_0_insert" AFTER INSERT ON "signals" BEGIN INSERT INTO sync_3a20b05f2f687b57636be36d9431_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_3a20b05f2f687b57636be36d9431_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_3a20b05f2f687b57636be36d9431_track_0_update" AFTER UPDATE ON "signals" BEGIN INSERT INTO sync_3a20b05f2f687b57636be36d9431_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_3a20b05f2f687b57636be36d9431_replica_state WHERE id=1)=0;INSERT INTO sync_3a20b05f2f687b57636be36d9431_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_3a20b05f2f687b57636be36d9431_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_3a20b05f2f687b57636be36d9431_track_1_delete" AFTER DELETE ON "signal_revisions" BEGIN INSERT INTO sync_3a20b05f2f687b57636be36d9431_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_3a20b05f2f687b57636be36d9431_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_3a20b05f2f687b57636be36d9431_track_1_insert" AFTER INSERT ON "signal_revisions" BEGIN INSERT INTO sync_3a20b05f2f687b57636be36d9431_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_3a20b05f2f687b57636be36d9431_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_3a20b05f2f687b57636be36d9431_track_1_update" AFTER UPDATE ON "signal_revisions" BEGIN INSERT INTO sync_3a20b05f2f687b57636be36d9431_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_3a20b05f2f687b57636be36d9431_replica_state WHERE id=1)=0;INSERT INTO sync_3a20b05f2f687b57636be36d9431_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_3a20b05f2f687b57636be36d9431_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_3a20b05f2f687b57636be36d9431_track_2_delete" AFTER DELETE ON "signal_events" BEGIN INSERT INTO sync_3a20b05f2f687b57636be36d9431_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_3a20b05f2f687b57636be36d9431_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_3a20b05f2f687b57636be36d9431_track_2_insert" AFTER INSERT ON "signal_events" BEGIN INSERT INTO sync_3a20b05f2f687b57636be36d9431_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_3a20b05f2f687b57636be36d9431_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_3a20b05f2f687b57636be36d9431_track_2_update" AFTER UPDATE ON "signal_events" BEGIN INSERT INTO sync_3a20b05f2f687b57636be36d9431_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_3a20b05f2f687b57636be36d9431_replica_state WHERE id=1)=0;INSERT INTO sync_3a20b05f2f687b57636be36d9431_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_3a20b05f2f687b57636be36d9431_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_3a20b05f2f687b57636be36d9431_track_3_delete" AFTER DELETE ON "feed_items" BEGIN INSERT INTO sync_3a20b05f2f687b57636be36d9431_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_3a20b05f2f687b57636be36d9431_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_3a20b05f2f687b57636be36d9431_track_3_insert" AFTER INSERT ON "feed_items" BEGIN INSERT INTO sync_3a20b05f2f687b57636be36d9431_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_3a20b05f2f687b57636be36d9431_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_3a20b05f2f687b57636be36d9431_track_3_update" AFTER UPDATE ON "feed_items" BEGIN INSERT INTO sync_3a20b05f2f687b57636be36d9431_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_3a20b05f2f687b57636be36d9431_replica_state WHERE id=1)=0;INSERT INTO sync_3a20b05f2f687b57636be36d9431_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_3a20b05f2f687b57636be36d9431_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_3a20b05f2f687b57636be36d9431_track_4_delete" AFTER DELETE ON "feed_materials" BEGIN INSERT INTO sync_3a20b05f2f687b57636be36d9431_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_3a20b05f2f687b57636be36d9431_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_3a20b05f2f687b57636be36d9431_track_4_insert" AFTER INSERT ON "feed_materials" BEGIN INSERT INTO sync_3a20b05f2f687b57636be36d9431_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_3a20b05f2f687b57636be36d9431_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_3a20b05f2f687b57636be36d9431_track_4_update" AFTER UPDATE ON "feed_materials" BEGIN INSERT INTO sync_3a20b05f2f687b57636be36d9431_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_3a20b05f2f687b57636be36d9431_replica_state WHERE id=1)=0;INSERT INTO sync_3a20b05f2f687b57636be36d9431_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_3a20b05f2f687b57636be36d9431_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_3a20b05f2f687b57636be36d9431_track_5_delete" AFTER DELETE ON "feed_item_events" BEGIN INSERT INTO sync_3a20b05f2f687b57636be36d9431_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_3a20b05f2f687b57636be36d9431_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_3a20b05f2f687b57636be36d9431_track_5_insert" AFTER INSERT ON "feed_item_events" BEGIN INSERT INTO sync_3a20b05f2f687b57636be36d9431_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_3a20b05f2f687b57636be36d9431_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_3a20b05f2f687b57636be36d9431_track_5_update" AFTER UPDATE ON "feed_item_events" BEGIN INSERT INTO sync_3a20b05f2f687b57636be36d9431_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_3a20b05f2f687b57636be36d9431_replica_state WHERE id=1)=0;INSERT INTO sync_3a20b05f2f687b57636be36d9431_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_3a20b05f2f687b57636be36d9431_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_3a20b05f2f687b57636be36d9431_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_a29e9249f39c9c9c08d406eb37f3_track_0_delete" AFTER DELETE ON "schedule_conversation_tasks" BEGIN INSERT INTO sync_a29e9249f39c9c9c08d406eb37f3_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_a29e9249f39c9c9c08d406eb37f3_context" WHERE id=1),'schedule_task',OLD."task_id") AS key WHERE 1=1) WHERE (SELECT applying FROM sync_a29e9249f39c9c9c08d406eb37f3_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_a29e9249f39c9c9c08d406eb37f3_track_0_insert" AFTER INSERT ON "schedule_conversation_tasks" BEGIN INSERT INTO sync_a29e9249f39c9c9c08d406eb37f3_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_a29e9249f39c9c9c08d406eb37f3_context" WHERE id=1),'schedule_task',NEW."task_id") AS key WHERE 1=1) WHERE (SELECT applying FROM sync_a29e9249f39c9c9c08d406eb37f3_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_a29e9249f39c9c9c08d406eb37f3_track_0_update" AFTER UPDATE ON "schedule_conversation_tasks" BEGIN INSERT INTO sync_a29e9249f39c9c9c08d406eb37f3_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_a29e9249f39c9c9c08d406eb37f3_context" WHERE id=1),'schedule_task',NEW."task_id") AS key WHERE 1=1) WHERE (SELECT applying FROM sync_a29e9249f39c9c9c08d406eb37f3_replica_state WHERE id=1)=0;INSERT INTO sync_a29e9249f39c9c9c08d406eb37f3_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_a29e9249f39c9c9c08d406eb37f3_context" WHERE id=1),'schedule_task',OLD."task_id") AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_a29e9249f39c9c9c08d406eb37f3_context" WHERE id=1),'schedule_task',NEW."task_id") AS key WHERE 1=1) WHERE (SELECT applying FROM sync_a29e9249f39c9c9c08d406eb37f3_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_a29e9249f39c9c9c08d406eb37f3_track_1_delete" AFTER DELETE ON "schedule_conversation_turns" BEGIN INSERT INTO sync_a29e9249f39c9c9c08d406eb37f3_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_a29e9249f39c9c9c08d406eb37f3_context" WHERE id=1),'schedule_task',OLD."task_id") AS key WHERE 1=1) WHERE (SELECT applying FROM sync_a29e9249f39c9c9c08d406eb37f3_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_a29e9249f39c9c9c08d406eb37f3_track_1_insert" AFTER INSERT ON "schedule_conversation_turns" BEGIN INSERT INTO sync_a29e9249f39c9c9c08d406eb37f3_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_a29e9249f39c9c9c08d406eb37f3_context" WHERE id=1),'schedule_task',NEW."task_id") AS key WHERE 1=1) WHERE (SELECT applying FROM sync_a29e9249f39c9c9c08d406eb37f3_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_a29e9249f39c9c9c08d406eb37f3_track_1_update" AFTER UPDATE ON "schedule_conversation_turns" BEGIN INSERT INTO sync_a29e9249f39c9c9c08d406eb37f3_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_a29e9249f39c9c9c08d406eb37f3_context" WHERE id=1),'schedule_task',NEW."task_id") AS key WHERE 1=1) WHERE (SELECT applying FROM sync_a29e9249f39c9c9c08d406eb37f3_replica_state WHERE id=1)=0;INSERT INTO sync_a29e9249f39c9c9c08d406eb37f3_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_a29e9249f39c9c9c08d406eb37f3_context" WHERE id=1),'schedule_task',OLD."task_id") AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_a29e9249f39c9c9c08d406eb37f3_context" WHERE id=1),'schedule_task',NEW."task_id") AS key WHERE 1=1) WHERE (SELECT applying FROM sync_a29e9249f39c9c9c08d406eb37f3_replica_state WHERE id=1)=0; END;
CREATE TRIGGER sync_b62d7ad0f1b67df61dc50a73cd68_context_delete BEFORE DELETE ON context_edges WHEN OLD.scope_kind='personal' AND ((json_extract(OLD.source_json,'$.module')='plugins' AND json_extract(OLD.source_json,'$.plugin_id')='1bb0edb2-133e-4ec8-a8aa-f6461b1ba891') OR (json_extract(OLD.target_json,'$.module')='plugins' AND json_extract(OLD.target_json,'$.plugin_id')='1bb0edb2-133e-4ec8-a8aa-f6461b1ba891')) BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT json_array(OLD.scope_id,'project_goals',OLD.scope_id) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER sync_b62d7ad0f1b67df61dc50a73cd68_context_insert AFTER INSERT ON context_edges WHEN NEW.scope_kind='personal' AND ((json_extract(NEW.source_json,'$.module')='plugins' AND json_extract(NEW.source_json,'$.plugin_id')='1bb0edb2-133e-4ec8-a8aa-f6461b1ba891') OR (json_extract(NEW.target_json,'$.module')='plugins' AND json_extract(NEW.target_json,'$.plugin_id')='1bb0edb2-133e-4ec8-a8aa-f6461b1ba891')) BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT json_array(NEW.scope_id,'project_goals',NEW.scope_id) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER sync_b62d7ad0f1b67df61dc50a73cd68_context_update AFTER UPDATE ON context_edges WHEN NEW.scope_kind='personal' AND ((json_extract(NEW.source_json,'$.module')='plugins' AND json_extract(NEW.source_json,'$.plugin_id')='1bb0edb2-133e-4ec8-a8aa-f6461b1ba891') OR (json_extract(NEW.target_json,'$.module')='plugins' AND json_extract(NEW.target_json,'$.plugin_id')='1bb0edb2-133e-4ec8-a8aa-f6461b1ba891')) BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT json_array(NEW.scope_id,'project_goals',NEW.scope_id) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER sync_b62d7ad0f1b67df61dc50a73cd68_journal AFTER INSERT ON events WHEN substr(NEW.type,1,37)='1bb0edb2-133e-4ec8-a8aa-f6461b1ba891:' AND NEW.type NOT IN ('1bb0edb2-133e-4ec8-a8aa-f6461b1ba891:board.created') BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT json_array(NEW.project_id,'project_goals',NEW.project_id) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_0_delete" AFTER DELETE ON "boards" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE (1=1) AND (EXISTS (SELECT 1 FROM "goals" AS sync_exists))) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_0_insert" AFTER INSERT ON "boards" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE (1=1) AND (EXISTS (SELECT 1 FROM "goals" AS sync_exists))) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_0_update" AFTER UPDATE ON "boards" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE (1=1) AND (EXISTS (SELECT 1 FROM "goals" AS sync_exists))) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0;INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE (1=1) AND (EXISTS (SELECT 1 FROM "goals" AS sync_exists)) EXCEPT SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE (1=1) AND (EXISTS (SELECT 1 FROM "goals" AS sync_exists))) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_10_delete" AFTER DELETE ON "goal_work_events" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_10_insert" AFTER INSERT ON "goal_work_events" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_10_update" AFTER UPDATE ON "goal_work_events" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0;INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_11_delete" AFTER DELETE ON "goal_requirement_links" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_11_insert" AFTER INSERT ON "goal_requirement_links" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_11_update" AFTER UPDATE ON "goal_requirement_links" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0;INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_12_delete" AFTER DELETE ON "goal_event_state_owners" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_12_insert" AFTER INSERT ON "goal_event_state_owners" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_12_update" AFTER UPDATE ON "goal_event_state_owners" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0;INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_13_delete" AFTER DELETE ON "goal_event_agreements" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_13_insert" AFTER INSERT ON "goal_event_agreements" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_13_update" AFTER UPDATE ON "goal_event_agreements" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0;INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_14_delete" AFTER DELETE ON "goal_event_progress_summaries" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_14_insert" AFTER INSERT ON "goal_event_progress_summaries" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_14_update" AFTER UPDATE ON "goal_event_progress_summaries" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0;INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_15_delete" AFTER DELETE ON "goal_event_concerns" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_15_insert" AFTER INSERT ON "goal_event_concerns" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_15_update" AFTER UPDATE ON "goal_event_concerns" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0;INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_16_delete" AFTER DELETE ON "goal_event_decision_requests" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_16_insert" AFTER INSERT ON "goal_event_decision_requests" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_16_update" AFTER UPDATE ON "goal_event_decision_requests" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0;INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_17_delete" AFTER DELETE ON "goal_event_applied_decisions" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_17_insert" AFTER INSERT ON "goal_event_applied_decisions" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_17_update" AFTER UPDATE ON "goal_event_applied_decisions" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0;INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_18_delete" AFTER DELETE ON "goal_event_closures" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_18_insert" AFTER INSERT ON "goal_event_closures" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_18_update" AFTER UPDATE ON "goal_event_closures" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0;INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_19_delete" AFTER DELETE ON "goal_event_work_status" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_19_insert" AFTER INSERT ON "goal_event_work_status" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_19_update" AFTER UPDATE ON "goal_event_work_status" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0;INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_1_delete" AFTER DELETE ON "goals" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_1_insert" AFTER INSERT ON "goals" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_1_update" AFTER UPDATE ON "goals" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0;INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_20_delete" AFTER DELETE ON "input_bindings" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_20_insert" AFTER INSERT ON "input_bindings" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_20_update" AFTER UPDATE ON "input_bindings" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0;INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_21_delete" AFTER DELETE ON "goal_tree_proposals" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_21_insert" AFTER INSERT ON "goal_tree_proposals" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_21_update" AFTER UPDATE ON "goal_tree_proposals" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0;INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_22_delete" AFTER DELETE ON "goal_tree_proposal_items" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_22_insert" AFTER INSERT ON "goal_tree_proposal_items" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_22_update" AFTER UPDATE ON "goal_tree_proposal_items" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0;INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_23_delete" AFTER DELETE ON "goal_tree_item_effects" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_23_insert" AFTER INSERT ON "goal_tree_item_effects" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_23_update" AFTER UPDATE ON "goal_tree_item_effects" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0;INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_2_delete" AFTER DELETE ON "acceptance_criteria" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_2_insert" AFTER INSERT ON "acceptance_criteria" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_2_update" AFTER UPDATE ON "acceptance_criteria" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0;INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_3_delete" AFTER DELETE ON "goal_relations" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_3_insert" AFTER INSERT ON "goal_relations" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_3_update" AFTER UPDATE ON "goal_relations" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0;INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_4_delete" AFTER DELETE ON "goal_trash_records" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_4_insert" AFTER INSERT ON "goal_trash_records" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_4_update" AFTER UPDATE ON "goal_trash_records" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0;INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_5_delete" AFTER DELETE ON "goal_trash_relation_records" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_5_insert" AFTER INSERT ON "goal_trash_relation_records" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_5_update" AFTER UPDATE ON "goal_trash_relation_records" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0;INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_6_delete" AFTER DELETE ON "goal_event_configs" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_6_insert" AFTER INSERT ON "goal_event_configs" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_6_update" AFTER UPDATE ON "goal_event_configs" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0;INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_7_delete" AFTER DELETE ON "goal_event_config_versions" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_7_insert" AFTER INSERT ON "goal_event_config_versions" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_7_update" AFTER UPDATE ON "goal_event_config_versions" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0;INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_8_delete" AFTER DELETE ON "goal_event_types" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_8_insert" AFTER INSERT ON "goal_event_types" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_8_update" AFTER UPDATE ON "goal_event_types" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0;INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_9_delete" AFTER DELETE ON "goal_event_requirement_bindings" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_9_insert" AFTER INSERT ON "goal_event_requirement_bindings" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_b62d7ad0f1b67df61dc50a73cd68_track_9_update" AFTER UPDATE ON "goal_event_requirement_bindings" BEGIN INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0;INSERT INTO sync_b62d7ad0f1b67df61dc50a73cd68_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_b62d7ad0f1b67df61dc50a73cd68_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_b62d7ad0f1b67df61dc50a73cd68_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_c84d4c4e5cf33c0cd25515d359db_track_0_delete" AFTER DELETE ON "feed_out_rules" BEGIN INSERT INTO sync_c84d4c4e5cf33c0cd25515d359db_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_c84d4c4e5cf33c0cd25515d359db_context" WHERE id=1),'feed_rule',OLD."rule_id") AS key WHERE 1=1) WHERE (SELECT applying FROM sync_c84d4c4e5cf33c0cd25515d359db_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_c84d4c4e5cf33c0cd25515d359db_track_0_insert" AFTER INSERT ON "feed_out_rules" BEGIN INSERT INTO sync_c84d4c4e5cf33c0cd25515d359db_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_c84d4c4e5cf33c0cd25515d359db_context" WHERE id=1),'feed_rule',NEW."rule_id") AS key WHERE 1=1) WHERE (SELECT applying FROM sync_c84d4c4e5cf33c0cd25515d359db_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_c84d4c4e5cf33c0cd25515d359db_track_0_update" AFTER UPDATE ON "feed_out_rules" BEGIN INSERT INTO sync_c84d4c4e5cf33c0cd25515d359db_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_c84d4c4e5cf33c0cd25515d359db_context" WHERE id=1),'feed_rule',NEW."rule_id") AS key WHERE 1=1) WHERE (SELECT applying FROM sync_c84d4c4e5cf33c0cd25515d359db_replica_state WHERE id=1)=0;INSERT INTO sync_c84d4c4e5cf33c0cd25515d359db_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_c84d4c4e5cf33c0cd25515d359db_context" WHERE id=1),'feed_rule',OLD."rule_id") AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_c84d4c4e5cf33c0cd25515d359db_context" WHERE id=1),'feed_rule',NEW."rule_id") AS key WHERE 1=1) WHERE (SELECT applying FROM sync_c84d4c4e5cf33c0cd25515d359db_replica_state WHERE id=1)=0; END;
