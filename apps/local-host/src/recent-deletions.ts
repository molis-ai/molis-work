import { randomUUID } from "node:crypto";
import { PERSONAL_SPACE_PROJECT_ID, declaredUndo, undoesHere, type ActionProvider, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostCapabilityDescriptor } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { CallPrincipal } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { AgentCapabilityWords } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { CallContext, CallDescription, CallObservation } from "@molis-ai/molis-work-kernel";
import { withHomeDatabase, type HomeTables } from "@molis-ai/molis-work-storage";

/**
 * 「最近删除」 (decision 143): what anyone deleted that its owner still gives back (`ActionMetadata.deletes`), in one list of the person's. The owner
 * keeps the thing itself and its days; here stand its title, who deleted it, and the owner's own undo with its exact input.
 */
export const KEPT_DAYS = 30;

export const RECENT_DELETIONS_HOME_TABLES: HomeTables = {
  block: "home",
  owner: "apps/local-host",
  schema: `CREATE TABLE IF NOT EXISTS recent_deletions (
    deletion_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, deleted_at TEXT NOT NULL, body TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS recent_deletions_by_time ON recent_deletions(deleted_at);`,
  forgetProject: { id: "recent-deletions", label: null, forget: (db, projectId) => { db.prepare("DELETE FROM recent_deletions WHERE project_id = ?").run(projectId); } },
};

export interface Deletion {
  readonly title: string;
  readonly by: { readonly kind: CallPrincipal["kind"]; readonly id?: string };
  readonly capability_id: string;
  readonly words: AgentCapabilityWords;
  readonly reference: ExactActionReference;
  readonly input: Record<string, unknown>;
}
type Rows = Parameters<Parameters<typeof withHomeDatabase<unknown>>[2]>[0]["writer"];
export const inRows = <T>(home: string, work: (rows: Rows) => T): T => withHomeDatabase<T>(home, RECENT_DELETIONS_HOME_TABLES, ({ writer }) => work(writer) as never);
export const oldest = (now: Date) => new Date(now.getTime() - KEPT_DAYS * 86_400_000).toISOString();

const doer = (principal: CallPrincipal | undefined): Deletion["by"] => principal?.kind === "plugin" ? { kind: "plugin", id: principal.plugin_uuid }
  : principal?.kind === "mcp_client" ? { kind: "mcp_client", id: principal.client_id } : { kind: principal?.kind ?? "system" };

const providedBy = (registered: readonly HostCapabilityDescriptor[], { capability_id, provider_id }: Pick<CallDescription, "capability_id" | "provider_id">, projectId: string | null): HostCapabilityDescriptor | undefined =>
  registered.find(({ capability_id: id, action_provider }) => id === capability_id && action_provider?.provider_id === provider_id && (!action_provider?.project_id || action_provider.project_id === projectId));

/** Told of every finished call. A deletion that can be got back is kept in the list; getting it back, from here or anywhere else, takes it out. */
export function noteDeletion(home: string, registered: () => readonly HostCapabilityDescriptor[], caller: CallContext, call: CallDescription, { outcome, input, result }: CallObservation, now = new Date()): void {
  if (!outcome.ok || call.operation !== "command") return;
  const project_id = caller.project_id ?? PERSONAL_SPACE_PROJECT_ID;
  if (call.definition?.action.deletes) {
    const all = registered();
    const provider: ActionProvider | undefined = providedBy(all, call, caller.project_id)?.action_provider, { action } = call.definition;
    const undo = provider && declaredUndo({ capability_id: call.capability_id, operation: "command", action, provider, availability: { available: true } }, result);
    const target = undo && providedBy(all, undo.reference, caller.project_id);
    const named = (result as { title?: unknown } | undefined)?.title;
    if (!provider || !undo || target?.operation !== "command" || !target.action || !undoesHere({ action: target.action }) || typeof named !== "string") return;
    const { title, title_text } = action;
    const body: Deletion = { title: named, by: doer(caller.principal), capability_id: call.capability_id, ...undo,
      words: { title, title_text, provider: { provider_id: provider.provider_id, kind: provider.kind, title: provider.title, title_text: provider.title_text, title_args: provider.title_args, text_prefix: provider.text_prefix, plugin_id: provider.plugin_id } } };
    inRows(home, rows => {
      rows.prepare("DELETE FROM recent_deletions WHERE deleted_at < ?").run(oldest(now));
      rows.prepare("INSERT INTO recent_deletions (deletion_id, project_id, deleted_at, body) VALUES (?, ?, ?, ?)").run(randomUUID(), project_id, now.toISOString(), JSON.stringify(body));
    });
    return;
  }
  // Only an action that some deletion names as its undo can take one out: no other call reads the list.
  if (!registered().some(({ action, action_provider }) => action?.deletes && action.undo?.capability_id === call.capability_id && action_provider?.provider_id === call.provider_id)) return;
  const given = (input ?? {}) as Record<string, unknown>;
  inRows(home, rows => {
    for (const row of rows.prepare("SELECT deletion_id, body FROM recent_deletions WHERE project_id = ?").all(project_id)) {
      const { reference, input: exact } = JSON.parse(String(row.body)) as Deletion;
      if (reference.capability_id === call.capability_id && reference.provider_id === call.provider_id && Object.entries(exact).every(([field, value]) => JSON.stringify(given[field]) === JSON.stringify(value))) {
        rows.prepare("DELETE FROM recent_deletions WHERE deletion_id = ?").run(String(row.deletion_id));
      }
    }
  });
}
