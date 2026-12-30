import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError, PERSONAL_SPACE_PROJECT_ID, declaredUndo, type ActionDefinition, type ActionProvider, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostCapabilityDescriptor } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { CallPrincipal } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { AgentCapabilityWords } from "@molis-ai/molis-work-contracts/services/agent-host";
import { webManagementAuthenticated } from "@molis-ai/molis-work-host-base";
import type { CallContext, CallDescription, CallObservation } from "@molis-ai/molis-work-kernel";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { withHomeDatabase, type HomeTables } from "@molis-ai/molis-work-storage";
import { capabilityStepReader } from "./action-words.js";
import { authorizationOwnerTitles } from "./authorization-management.js";
import { authorizationSettingsControl } from "./authorization-settings-control.js";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import { bindLocalWebActions } from "./local-web-actions.js";
import { spaceName } from "./personal-space.js";
import type { WebRequestContext } from "./web-routing.js";
import { readLocalWebBody, sendLocalWebJson, sendLocalWebRefusal, sendMethodNotAllowed } from "./web-http.js";

/**
 * 「最近删除」 (decision 143): what anyone deleted that its owner still gives back (`ActionMetadata.deletes`), in one list of the person's. The owner
 * keeps the thing itself and its days; here stand its title, who deleted it, and the owner's own undo with its exact input.
 */
const KEPT_DAYS = 30;

export const RECENT_DELETIONS_HOME_TABLES: HomeTables = {
  block: "home",
  owner: "apps/local-host",
  schema: `CREATE TABLE IF NOT EXISTS recent_deletions (
    deletion_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, deleted_at TEXT NOT NULL, body TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS recent_deletions_by_time ON recent_deletions(deleted_at);`,
  forgetProject: { id: "recent-deletions", label: null, forget: (db, projectId) => { db.prepare("DELETE FROM recent_deletions WHERE project_id = ?").run(projectId); } },
};

interface Deletion {
  readonly title: string;
  readonly by: { readonly kind: CallPrincipal["kind"]; readonly id?: string };
  readonly capability_id: string;
  readonly words: AgentCapabilityWords;
  readonly reference: ExactActionReference;
  readonly input: Record<string, unknown>;
}
type Rows = Parameters<Parameters<typeof withHomeDatabase<unknown>>[2]>[0]["writer"];
const inRows = <T>(home: string, work: (rows: Rows) => T): T => withHomeDatabase<T>(home, RECENT_DELETIONS_HOME_TABLES, ({ writer }) => work(writer) as never);
const oldest = (now: Date) => new Date(now.getTime() - KEPT_DAYS * 86_400_000).toISOString();

const doer = (principal: CallPrincipal | undefined): Deletion["by"] => principal?.kind === "plugin" ? { kind: "plugin", id: principal.plugin_uuid }
  : principal?.kind === "mcp_client" ? { kind: "mcp_client", id: principal.client_id } : { kind: principal?.kind ?? "system" };

const providedBy = (registered: readonly HostCapabilityDescriptor[], { capability_id, provider_id }: CallDescription, projectId: string | null): HostCapabilityDescriptor | undefined =>
  registered.find(({ capability_id: id, action_provider }) => id === capability_id && action_provider?.provider_id === provider_id && (!action_provider?.project_id || action_provider.project_id === projectId));

/** Told of every finished call. A deletion that can be got back is kept in the list; getting it back, from here or anywhere else, takes it out. */
export function noteDeletion(home: string, registered: () => readonly HostCapabilityDescriptor[], caller: CallContext, call: CallDescription, { outcome, input, result }: CallObservation, now = new Date()): void {
  if (!outcome.ok || call.operation !== "command") return;
  const project_id = caller.project_id ?? PERSONAL_SPACE_PROJECT_ID;
  if (call.definition?.action.deletes) {
    const provider: ActionProvider | undefined = providedBy(registered(), call, caller.project_id)?.action_provider, { action } = call.definition;
    const undo = provider && declaredUndo({ capability_id: call.capability_id, operation: "command", action, provider, availability: { available: true } }, result);
    if (!provider || !undo) return;
    const { title, title_text } = action, named = (result as { title?: unknown }).title;
    const body: Deletion = { title: typeof named === "string" ? named : "", by: doer(caller.principal), capability_id: call.capability_id, ...undo,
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

/** One row of the page: what it was, of which plugin, where, who deleted it, and until when it can be put back. */
export interface RecentDeletionView { readonly id: string; readonly title: string; readonly kind: string; readonly place: string; readonly by: string; readonly deleted_at: string; readonly kept_until: string }

const gone = () => new ActionError("actions.missing", "Deletion is no longer listed", { text_key: "workbench.recent-deletions.gone" });

/** `GET /api/settings/deleted` lists them, the latest first; `POST` with an `id` puts that one back, as the person's own act. */
export async function handleRecentDeletionsHttp({ request, response, url, serverOptions, localHost, composition }: Pick<WebRequestContext, "request" | "response" | "url" | "serverOptions" | "localHost" | "composition"> & { request: IncomingMessage; response: ServerResponse }): Promise<boolean> {
  if (url.pathname !== "/api/settings/deleted") return false;
  if (request.method !== "GET" && request.method !== "POST") { sendMethodNotAllowed(response, ["GET", "POST"]); return true; }
  const control = authorizationSettingsControl(request, response, localHost, serverOptions.assertAccountCurrent), home = serverOptions.homeDirectory;
  try {
    control.assertCurrent();
    if (!home || !webManagementAuthenticated(request)) throw new ActionError("actions.forbidden", "Management entry required", { text_key: "common.error.forbidden" });
    const partitions = await composition.withCatalog({ homeDirectory: home }, catalog => catalog.listPartitions());
    const kept = inRows(home, rows => rows.prepare("SELECT deletion_id, project_id, deleted_at, body FROM recent_deletions WHERE deleted_at >= ? ORDER BY deleted_at DESC").all(oldest(new Date())))
      .map(row => ({ id: String(row.deletion_id), project_id: String(row.project_id), deleted_at: String(row.deleted_at), ...JSON.parse(String(row.body)) as Deletion }));
    if (request.method === "GET") {
      const read = capabilityStepReader({ homeDirectory: home }), names = kept.some(({ by }) => by.id) ? await authorizationOwnerTitles(localHost).catch(() => new Map<string, string>()) : new Map<string, string>();
      const who = ({ kind, id }: Deletion["by"]) => kind === "human" ? t.text("workbench.common.label") : kind === "assistant" ? t.text("workbench.settings-renderer.assistant")
        : id ? names.get(id) ?? id : t.text("workbench.recent-deletions.by-system");
      const placeOf = (project: string) => { const found = partitions.find(partition => partition.project_id === project); return found ? spaceName(found) : ""; };
      const items = kept.map(({ id, title, by, capability_id, words, project_id, deleted_at }): RecentDeletionView => ({ id, title, kind: read.titles(capability_id, words).provider.title, by: who(by), deleted_at,
        place: placeOf(project_id), kept_until: new Date(Date.parse(deleted_at) + KEPT_DAYS * 86_400_000).toISOString() }));
      control.assertCurrent();
      sendLocalWebJson(response, 200, { items });
      return true;
    }
    const { id } = await readLocalWebBody(request), found = kept.find(item => item.id === id), place = partitions.find(partition => partition.project_id === found?.project_id);
    if (!found || !place) throw gone();
    const reference = molisWorkHostProjectReference({ projectId: place.project_id, databasePath: place.database_path });
    await bindLocalWebActions(localHost, reference, [], { assertCurrent: control.assertCurrent, signal: control.signal }).invoke(found.reference as ActionDefinition<unknown, unknown>, found.input);
    sendLocalWebJson(response, 200, { restored: true });
  } catch (error) {
    if (!response.destroyed) sendLocalWebRefusal(response, error);
  }
  return true;
}
