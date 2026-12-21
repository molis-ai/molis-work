import { ATTENTION_TABLE_SQL, type PartitionPluginDatabaseDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";

// The Goals tables in a partition's main database, as the statements GOALS_PROJECT_DATABASE (./project-database.ts) declares in the Manifest.
// The library holds exactly one partition (U3, batch 109), so no row names it: `boards` is a single row, and nothing else keeps a project id.

/** The Goal tree: Goals, criteria, relations, and trash. */
export const GOALS_TABLES_SQL = `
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

  CREATE INDEX goals_ready_idx ON goals(definition_state, decomposition_state, validity_state, fulfillment_state);
  CREATE INDEX goals_current_directory_idx ON goals(updated_at DESC, goal_id) WHERE archived_at IS NULL AND trashed_at IS NULL;
  CREATE INDEX goals_trash_idx ON goals(trashed_at);
  CREATE INDEX goals_archive_idx ON goals(archived_at);

  CREATE TABLE acceptance_criteria (
    criterion_id TEXT PRIMARY KEY,
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    statement TEXT NOT NULL,
    decision_method TEXT NOT NULL,
    pass_condition TEXT NOT NULL,
    target_json TEXT,
    required_evidence_json TEXT NOT NULL DEFAULT '[]'
  );
  CREATE INDEX acceptance_goal_idx ON acceptance_criteria(goal_id);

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
  CREATE INDEX relations_from_idx ON goal_relations(from_goal_id, state);
  CREATE INDEX relations_to_idx ON goal_relations(to_goal_id, state);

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
  CREATE UNIQUE INDEX goal_trash_one_open_per_goal
    ON goal_trash_records(goal_id)
    WHERE restored_at IS NULL;
  CREATE INDEX goal_trash_records_goal_idx
    ON goal_trash_records(goal_id, restored_at, trashed_at);

  CREATE TABLE goal_trash_relation_records (
    trash_record_id TEXT NOT NULL REFERENCES goal_trash_records(trash_record_id) ON DELETE CASCADE,
    relation_id TEXT NOT NULL REFERENCES goal_relations(relation_id) ON DELETE CASCADE,
    prior_state TEXT NOT NULL CHECK (prior_state = 'active'),
    deactivated_at TEXT NOT NULL,
    restored_at TEXT,
    PRIMARY KEY (trash_record_id, relation_id)
  );
  CREATE INDEX goal_trash_relation_records_relation_idx
    ON goal_trash_relation_records(relation_id, restored_at);

`;

/**
 * The board that names the partition's current Goal, owned by Goals: one row (`id` 1), as the library holds one partition. The
 * partition's name is the Catalog's, never kept here.
 */
export const GOALS_BOARDS_SQL = `
        CREATE TABLE boards (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          active_goal_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
`;

/** What a person confirmed as the source of a Goal's input. */
export const GOALS_INPUT_BINDINGS_SQL = `
  CREATE TABLE input_bindings (
    binding_id TEXT PRIMARY KEY,
    goal_id TEXT NOT NULL REFERENCES goals(goal_id),
    input_name TEXT NOT NULL,
    source_type TEXT NOT NULL,
    source_ref TEXT NOT NULL,
    source_edge_key TEXT,
    snapshot_digest TEXT,
    state TEXT NOT NULL CHECK (state IN ('proposed', 'confirmed', 'inactive')),
    reason TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX input_bindings_active_goal_idx ON input_bindings(goal_id, created_at, binding_id) WHERE state != 'inactive';
`;

// Governance's tables in a project's library (proposals, their items and decisions, and the user's recorded event decisions), as
// GOALS_PROJECT_DATABASE (./project-database.ts) declares them. Moved here whole from modules/governance-collaboration (S8, PG-020);
// the text of each statement is as it was.

/** Goal tree proposals with their items. */
export const GOALS_GOVERNANCE_SQL = `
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
  CREATE INDEX goal_tree_proposals_project_idx
    ON goal_tree_proposals(root_goal_id, state, created_at DESC, proposal_id);
  CREATE INDEX goal_tree_proposals_supersedes_idx
    ON goal_tree_proposals(supersedes_proposal_id);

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
    requires_user_confirmation INTEGER NOT NULL DEFAULT 1,
    state TEXT NOT NULL CHECK (state IN ('pending', 'conflict', 'superseded', 'approved', 'applied', 'rejected', 'dismissed')),
    conflict_json TEXT,
    materialized_objects_json TEXT NOT NULL DEFAULT '[]',
    revision_proposal_id TEXT REFERENCES goal_tree_proposals(proposal_id),
    supersedes_item_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(proposal_id, ordinal)
  );
  CREATE INDEX goal_tree_proposal_items_proposal_idx
    ON goal_tree_proposal_items(proposal_id, ordinal, item_id);
  CREATE INDEX goal_tree_proposal_items_project_idx
    ON goal_tree_proposal_items(state, item_id);
`;

/** Goals owns the outcome of materializing each item; the platform owns the approval and who gave it. */
export const GOALS_TREE_EFFECTS_SQL = `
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
  CREATE INDEX goal_tree_item_effects_proposal_idx ON goal_tree_item_effects(proposal_id, item_id, created_at, effect_id);
`;

// Event work's recorded facts in a project's library, as GOALS_PROJECT_DATABASE (./project-database.ts) declares them.

/**
 * Which requirement Goals hung on the platform's acceptance store for a Goal, and where it came from (`create_input`, an imported
 * acceptance criterion with its pass condition, or an imported human approval with its policy binding). Only the origin lives here;
 * the statement, its version, and its state belong to the platform's acceptance store.
 */
export const GOALS_REQUIREMENT_LINKS_SQL = `  CREATE TABLE IF NOT EXISTS goal_requirement_links (
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    requirement_id TEXT NOT NULL,
    origin_json TEXT,
    created_in_config_version INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (goal_id, requirement_id)
  );
`;

/** Event configuration, types, requirement bindings, work events, and platform requirement origin links. */
export const GOALS_EVENT_FACTS_SQL = `
  CREATE TABLE IF NOT EXISTS goal_event_configs (
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    current_version INTEGER NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by TEXT NOT NULL,
    PRIMARY KEY (goal_id)
  );

  CREATE TABLE IF NOT EXISTS goal_event_config_versions (
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    actor_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    config_event_id TEXT NOT NULL,
    PRIMARY KEY (goal_id, version)
  );

  CREATE TABLE IF NOT EXISTS goal_event_types (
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
  CREATE INDEX IF NOT EXISTS goal_event_types_goal_idx
    ON goal_event_types(goal_id, type_id, type_version);

  CREATE TABLE IF NOT EXISTS goal_event_requirement_bindings (
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    type_id TEXT NOT NULL,
    requirement_id TEXT NOT NULL,
    created_in_config_version INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (goal_id, type_id, requirement_id)
  );

  CREATE TABLE IF NOT EXISTS goal_work_events (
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
  CREATE INDEX IF NOT EXISTS goal_work_events_goal_seq_idx
    ON goal_work_events(goal_id, journal_seq);

${GOALS_REQUIREMENT_LINKS_SQL}`;

// Event work's derived state in a project's library, as GOALS_PROJECT_DATABASE (./project-database.ts) declares it.

/** Who owns a Goal's event state, its agreements, summaries, concerns, decisions, closures, and status. */
export const GOALS_EVENT_STATE_SQL = `
  CREATE TABLE IF NOT EXISTS goal_event_state_owners (
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    owner TEXT NOT NULL CHECK (owner = 'event_work'),
    source TEXT NOT NULL CHECK (source IN ('intent', 'configuration', 'continue')),
    adopted_at TEXT NOT NULL,
    adopted_by TEXT NOT NULL,
    PRIMARY KEY (goal_id)
  );

  CREATE TABLE IF NOT EXISTS goal_event_agreements (
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    outcome TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    event_id TEXT,
    PRIMARY KEY (goal_id, version)
  );

  CREATE TABLE IF NOT EXISTS goal_event_progress_summaries (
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
  CREATE INDEX IF NOT EXISTS goal_event_progress_summaries_goal_idx
    ON goal_event_progress_summaries(goal_id, recorded_at);

  CREATE TABLE IF NOT EXISTS goal_event_concerns (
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
  CREATE INDEX IF NOT EXISTS goal_event_concerns_goal_idx
    ON goal_event_concerns(goal_id, status);

  CREATE TABLE IF NOT EXISTS goal_event_decision_requests (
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
  CREATE INDEX IF NOT EXISTS goal_event_decision_requests_goal_idx
    ON goal_event_decision_requests(goal_id, status);

  CREATE TABLE IF NOT EXISTS goal_event_applied_decisions (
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
  CREATE INDEX IF NOT EXISTS goal_event_applied_decisions_goal_idx
    ON goal_event_applied_decisions(goal_id, recorded_at);

  CREATE TABLE IF NOT EXISTS goal_event_closures (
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
  CREATE INDEX IF NOT EXISTS goal_event_closures_goal_idx
    ON goal_event_closures(goal_id, recorded_at);

  CREATE TABLE IF NOT EXISTS goal_event_work_status (
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    work_status TEXT NOT NULL CHECK (work_status IN ('open', 'completed', 'cancelled')),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (goal_id)
  );
`;

/**
 * Private partition library for Goals (`<partition>/libraries/<goals_uuid>.db`, 113-4 ②).
 * Project guidance, project approvals, and requirements/acceptance stay in the platform partition database (`molis-work.db`).
 * Goals' domain journal, context ledger, and consumed-decision guard live as Host-managed tables in this same WAL library.
 */
export const GOALS_DATABASE: PartitionPluginDatabaseDeclaration = {
  deletion: { label: { key: "goals.project-deletion.data" }, order: 8 },
  version: 1,
  schema: [
    GOALS_BOARDS_SQL,
    GOALS_TABLES_SQL,
    GOALS_INPUT_BINDINGS_SQL,
    GOALS_EVENT_FACTS_SQL,
    GOALS_EVENT_STATE_SQL,
    GOALS_GOVERNANCE_SQL,
    ATTENTION_TABLE_SQL,
  ].join("\n") + GOALS_TREE_EFFECTS_SQL,
  read_permission: "storage:private",
  write_permission: "storage:private",
};
