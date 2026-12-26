import { withHomeDatabase, type HomeTables } from "@molis-ai/molis-work-storage";

/**
 * Each piece of work a plugin has an AI do (`services.agents`), by the id the plugin knows it by: whose it is, and which conversation does it.
 * `place`: the Assistant, or the plugin whose conversation it is. `over`: `done` once it was done, `ended` when it was ended before that or did not get done,
 * `refused` when the person said no to it going to that plugin: then there is no conversation. `asked`: what the conversation was opened for, as a digest.
 * `work`: what the person let run with nobody there (`unattendedWorkId`) and began it, at `begun_at`; it ends with that permission.
 */
export const AGENT_WORKS_HOME_TABLES: HomeTables = {
  block: "home",
  owner: "apps/local-host",
  schema: `CREATE TABLE IF NOT EXISTS agent_works (
    id TEXT PRIMARY KEY, plugin_id TEXT NOT NULL, project_id TEXT NOT NULL, request_id TEXT NOT NULL,
    place TEXT NOT NULL, conversation_id TEXT NOT NULL, session_id TEXT NOT NULL, run_id TEXT, asked TEXT, over TEXT, work TEXT, begun_at TEXT NOT NULL,
    UNIQUE (plugin_id, project_id, request_id)
  );
  CREATE INDEX IF NOT EXISTS agent_works_session ON agent_works (session_id);`,
  forgetProject: { id: "agent-works", label: null, forget: (db, projectId) => { db.prepare("DELETE FROM agent_works WHERE project_id = ?").run(projectId); } },
};

/** One piece of work. */
export interface AgentWorkRow {
  readonly id: string; readonly plugin_id: string; readonly project_id: string; readonly request_id: string;
  readonly place: string; readonly conversation_id: string; readonly session_id: string;
  /** Its first round; none while it is being started, or when that was refused. */
  readonly run_id: string | null;
  readonly asked: string | null;
  readonly over: "done" | "ended" | "refused" | null;
  readonly work: string | null;
  readonly begun_at: string;
}

const inWorks = <T>(home: string, work: Parameters<typeof withHomeDatabase<T>>[2]): T => withHomeDatabase<T>(home, AGENT_WORKS_HOME_TABLES, work);

export function agentWorkRows(home: string, where: string, ...values: readonly string[]): AgentWorkRow[] {
  return inWorks<AgentWorkRow[]>(home, ({ writer }) => writer.prepare(`SELECT * FROM agent_works WHERE ${where}`).all(...values) as unknown as AgentWorkRow[]);
}

export function keepAgentWork<R extends AgentWorkRow>(home: string, row: R): R {
  inWorks<void>(home, ({ writer }) => {
    writer.prepare("INSERT OR REPLACE INTO agent_works (id, plugin_id, project_id, request_id, place, conversation_id, session_id, run_id, asked, over, work, begun_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(row.id, row.plugin_id, row.project_id, row.request_id, row.place, row.conversation_id, row.session_id, row.run_id, row.asked, row.over, row.work, row.begun_at);
  });
  return row;
}

/** What was said first stands. */
export function settleAgentWork(home: string, { id }: Pick<AgentWorkRow, "id">, over: "done" | "ended"): void {
  inWorks<void>(home, ({ writer }) => { writer.prepare("UPDATE agent_works SET over = ? WHERE id = ? AND over IS NULL").run(over, id); });
}

/**
 * A plugin was uninstalled, from that project or everywhere: installed anew, it finds none of the work it had done before, by request or by id. What
 * was still going is kept under nobody's name, as ended, so that nothing goes on from it. Answers those, for whoever can end them.
 */
export function forgetAgentWorks(home: string, plugin_id: string, project_id: string | null): AgentWorkRow[] {
  const whose = `plugin_id = ?${project_id === null ? "" : " AND project_id = ?"}`, values = project_id === null ? [plugin_id] : [plugin_id, project_id];
  const open = agentWorkRows(home, `${whose} AND over IS NULL AND run_id IS NOT NULL`, ...values);
  inWorks<void>(home, ({ writer }) => {
    writer.prepare(`DELETE FROM agent_works WHERE ${whose} AND (over = 'done' OR run_id IS NULL)`).run(...values);
    writer.prepare(`UPDATE agent_works SET plugin_id = '', request_id = id, over = 'ended' WHERE ${whose}`).run(...values);
  });
  return open;
}
