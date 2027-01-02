import type { HomeTables } from "@molis-ai/molis-work-storage";
import { assistantIdentityJournal } from "./assistant-identity.js";
import { forgetProactiveProject } from "./assistant-proactive.js";

/** The Assistant's own tables in the Home's library. */
export const ASSISTANT_TABLES_SCHEMA = `
CREATE TABLE IF NOT EXISTS assistant_works (
  work_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, revision INTEGER NOT NULL, updated_at TEXT NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0, predecessor_id TEXT, body TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS assistant_works_by_actor ON assistant_works(actor_id, archived, updated_at);
CREATE UNIQUE INDEX IF NOT EXISTS assistant_works_by_predecessor ON assistant_works(actor_id, predecessor_id) WHERE predecessor_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS assistant_rounds (
  work_id TEXT NOT NULL, run_id TEXT NOT NULL, position INTEGER NOT NULL, body TEXT NOT NULL,
  PRIMARY KEY(work_id, run_id)
);
CREATE INDEX IF NOT EXISTS assistant_rounds_by_path ON assistant_rounds(json_extract(body,'$.path[#-1].at')) WHERE json_extract(body,'$.path') IS NOT NULL;
CREATE TABLE IF NOT EXISTS assistant_cards (
  card_id TEXT PRIMARY KEY, work_id TEXT NOT NULL, revision INTEGER NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, body TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS assistant_cards_by_work ON assistant_cards(work_id, created_at);
CREATE TABLE IF NOT EXISTS assistant_work_cards (
  card_id TEXT PRIMARY KEY, work_id TEXT NOT NULL, revision INTEGER NOT NULL, created_at TEXT NOT NULL, body TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS assistant_work_cards_by_work ON assistant_work_cards(work_id, created_at);
CREATE TABLE IF NOT EXISTS assistant_settings (
  actor_id TEXT NOT NULL, key TEXT NOT NULL, revision INTEGER NOT NULL, value TEXT NOT NULL, PRIMARY KEY(actor_id, key)
);
CREATE TABLE IF NOT EXISTS assistant_followups (
  followup_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, work_id TEXT NOT NULL, body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS assistant_usage (
  run_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, work_id TEXT NOT NULL, ended_at TEXT NOT NULL, input INTEGER, output INTEGER, cached INTEGER,
  input_source TEXT NOT NULL, output_source TEXT NOT NULL, cached_source TEXT NOT NULL, fresh INTEGER
);
CREATE INDEX IF NOT EXISTS assistant_usage_by_day ON assistant_usage(actor_id, ended_at);
CREATE TABLE IF NOT EXISTS assistant_unsettled (
  change_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, work_id TEXT NOT NULL, told INTEGER NOT NULL DEFAULT 0, body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS assistant_observed (
  actor_id TEXT NOT NULL, work_id TEXT NOT NULL, state TEXT NOT NULL, seen_at TEXT NOT NULL, PRIMARY KEY(actor_id, work_id)
);
CREATE TABLE IF NOT EXISTS assistant_requests (
  actor_id TEXT NOT NULL, request_id TEXT NOT NULL, work_id TEXT, state TEXT NOT NULL, result TEXT, created_at TEXT NOT NULL,
  PRIMARY KEY(actor_id, request_id)
);
CREATE INDEX IF NOT EXISTS assistant_requests_by_work ON assistant_requests(actor_id, work_id, created_at, request_id);
CREATE TABLE IF NOT EXISTS assistant_change_waits (change_id TEXT PRIMARY KEY, work_id TEXT NOT NULL, body TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS assistant_change_waits_by_work ON assistant_change_waits(work_id);
CREATE TABLE IF NOT EXISTS assistant_wait_checks (
  run_id TEXT NOT NULL, work_id TEXT NOT NULL, project_id TEXT NOT NULL, look TEXT NOT NULL, PRIMARY KEY(run_id, look)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS assistant_wait_checks_by_work ON assistant_wait_checks(work_id);
CREATE TABLE IF NOT EXISTS assistant_looks (
  look_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, project_id TEXT NOT NULL, day TEXT NOT NULL, nth INTEGER NOT NULL,
  started_at TEXT NOT NULL, ended_at TEXT, work_id TEXT, run_id TEXT, handed_in INTEGER NOT NULL DEFAULT 0,
  outcome TEXT CHECK(outcome IN ('done','failed','stopped','unknown')), quiet TEXT CHECK(quiet IN ('nothing_new','in_hand','too_little')), UNIQUE(actor_id, project_id, day, nth)
);
CREATE TABLE IF NOT EXISTS assistant_glances (
  glance_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, project_id TEXT NOT NULL, day TEXT NOT NULL, at TEXT NOT NULL, upto TEXT NOT NULL, run_id TEXT,
  answer TEXT NOT NULL CHECK(answer IN ('worth','not_worth','cannot_tell'))
);
CREATE INDEX IF NOT EXISTS assistant_glances_by_day ON assistant_glances(actor_id, day);
CREATE INDEX IF NOT EXISTS assistant_looks_by_day ON assistant_looks(actor_id, day);
CREATE TABLE IF NOT EXISTS assistant_suggestions (
  suggestion_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, project_id TEXT NOT NULL, look_id TEXT NOT NULL, day TEXT NOT NULL, said_at TEXT NOT NULL,
  spoken_at TEXT, seen_at TEXT, answer TEXT CHECK (answer IN ('started','declined','withdrawn','later')), answered_at TEXT, back_on TEXT, body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS assistant_drafts (
  suggestion_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, project_id TEXT NOT NULL, written_at TEXT NOT NULL, body TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS assistant_suggestions_by_project ON assistant_suggestions(actor_id, project_id, said_at);
${assistantIdentityJournal.schema}`;

export const ASSISTANT_HOME_TABLES: HomeTables = {
  block: "home",
  owner: "horizontal/assistant",
  schema: ASSISTANT_TABLES_SCHEMA,
  // The conversations name their project in their body and go with it in a step of their own, which stops them first (`purgeAssistantWorks`).
  forgetProject: { id: "assistant-proactive", label: null, forget: forgetProactiveProject },
};
