import type { HomeTables } from "@molis-ai/molis-work-storage";

/** The letters that were pressed and did not come to their end yet, or left lately (`page-letters.ts`). */
export const PAGE_LETTERS_HOME_TABLES: HomeTables = {
  block: "home",
  owner: "apps/local-host",
  schema: `CREATE TABLE IF NOT EXISTS page_letters (
    request_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, plugin_id TEXT NOT NULL, action_json TEXT NOT NULL, input_json TEXT,
    recipients TEXT NOT NULL, subject TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('pressed', 'leaving', 'sent')), pressed_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS page_letters_plugin ON page_letters (project_id, plugin_id, pressed_at);`,
  forgetProject: { id: "page-letters", label: null, forget: (db, projectId) => { db.prepare("DELETE FROM page_letters WHERE project_id = ?").run(projectId); } },
};
