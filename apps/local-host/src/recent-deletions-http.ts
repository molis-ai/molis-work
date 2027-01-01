import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError, undoesHere, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { webManagementAuthenticated } from "@molis-ai/molis-work-host-base";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { capabilityStepReader } from "./action-words.js";
import { authorizationOwnerTitles } from "./authorization-management.js";
import { authorizationSettingsControl } from "./authorization-settings-control.js";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import { bindLocalWebActions } from "./local-web-actions.js";
import { spaceName } from "./personal-space.js";
import type { WebRequestContext } from "./web-routing.js";
import { readLocalWebBody, sendLocalWebJson, sendLocalWebRefusal, sendMethodNotAllowed } from "./web-http.js";
import { KEPT_DAYS, inRows, oldest, type Deletion } from "./recent-deletions.js";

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
    const client = bindLocalWebActions(localHost, reference, [], { assertCurrent: control.assertCurrent, signal: control.signal });
    const target = await client.discoverOne(found.reference);
    if (!target || target.operation !== "command" || !undoesHere(target)) {
      throw new ActionError("actions.forbidden", "Undo command must only make a local change", { text_key: "common.error.forbidden" });
    }
    await client.invoke(found.reference as ActionDefinition<unknown, unknown>, found.input);
    sendLocalWebJson(response, 200, { restored: true });
  } catch (error) {
    if (!response.destroyed) sendLocalWebRefusal(response, error);
  }
  return true;
}
