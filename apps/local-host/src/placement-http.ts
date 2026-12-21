import { pluginRouteControl } from "./plugin-route-control.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { localizeActionErrorResponse } from "@molis-ai/molis-work-host-base";
import { placementActions, placementAttachActions, type PlacedObject, type PlacementConvertRequest, type PlacementCreateRequest } from "@molis-ai/molis-work-contracts/services/placement";
import { requestAbortSignal, readLocalWebBody as readBody, sendLocalWebJson as sendJson, writeLocalJson } from "./web-http.js";

/** Discover generic conversion targets (workflow receivers and attachable creators) without hardcoding plugin names. */
async function listConvertTargets(client: BoundActionClient) {
  const views = await client.discover();
  const targets: Array<{ kind: "station" | "attach"; id: string; title: string; icon?: string }> = [];
  const seenStations = new Set<string>();
  for (const view of views) {
    const station = view.action.workflow_content;
    if (station?.role === "receive" && view.availability.available && !seenStations.has(station.id)) {
      seenStations.add(station.id);
      targets.push({ kind: "station", id: station.id, title: station.title, icon: station.icon });
    }
  }
  const byRelation = new Map<string, { providerId: string; listTarget?: { kind: string; noun: string }; hasCreate: boolean; ambiguous: boolean }>();
  for (const view of views) {
    const rel = view.action.placement_relation;
    if (!rel || !view.availability.available) continue;
    let entry = byRelation.get(rel.relation);
    if (!entry) { entry = { providerId: view.provider.provider_id, hasCreate: false, ambiguous: false }; byRelation.set(rel.relation, entry); }
    else if (entry.providerId !== view.provider.provider_id) { entry.ambiguous = true; continue; }
    if (rel.role === "list" && rel.target) entry.listTarget = { kind: rel.target.kind, noun: rel.target.noun };
    if (rel.role === "create") entry.hasCreate = true;
  }
  const attachCounts = new Map<string, number>();
  for (const entry of byRelation.values()) {
    if (!entry.ambiguous && entry.hasCreate && entry.listTarget) {
      attachCounts.set(entry.listTarget.kind, (attachCounts.get(entry.listTarget.kind) ?? 0) + 1);
    }
  }
  for (const entry of byRelation.values()) {
    if (!entry.ambiguous && entry.hasCreate && entry.listTarget && attachCounts.get(entry.listTarget.kind) === 1) {
      targets.push({ kind: "attach", id: entry.listTarget.kind, title: entry.listTarget.noun });
    }
  }
  return { targets };
}

/** Workbench transport for placement; the bound client carries the local person's own authority. */
export async function handlePlacementHttp(request: IncomingMessage, response: ServerResponse, url: URL, actions: () => BoundActionClient): Promise<boolean> {
  const match = url.pathname.match(/^\/api\/placement\/(describe|spaces|related|attach-targets|convert-targets|link|unlink|move|copy|convert|attach|create)$/u);
  if (!match) return false;
  const route = match[1]!;
  const read = route === "spaces" || route === "related";
  if (request.method !== (read ? "GET" : "POST")) { sendJson(response, 405, { error: "Method not allowed" }); return true; }
  const disconnected = requestAbortSignal(request, response);
  try {
    const client = actions();
    if (route === "spaces") sendJson(response, 200, await client.invoke(placementActions.spaces, {}));
    else if (route === "related") sendJson(response, 200, await client.invoke(placementActions.related, { project_id: url.searchParams.get("project_id") ?? "" }));
    else if (route === "convert-targets") sendJson(response, 200, await listConvertTargets(client));
    else {
      const body = await readBody(request) as Record<string, unknown>;
      const page = pluginPageRequest(request);
      const control = page ? pluginRouteControl(page.signal, page.assertCurrent) : undefined;
      const result = route === "describe" ? await client.invoke(placementActions.describe, { object: page ? page.ownedObject(body.object as PlacedObject) : body.object as PlacedObject }, control)
        : route === "link" ? await client.invoke(placementActions.link, { object: body.object as PlacedObject, project_id: String(body.project_id ?? "") })
        : route === "unlink" ? await client.invoke(placementActions.unlink, { key: String(body.key ?? "") })
        : route === "attach-targets" ? await client.invoke(placementAttachActions.targets, { project_id: String(body.project_id ?? ""), object: body.object as PlacedObject,
          ...(typeof body.target_kind === "string" ? { target_kind: body.target_kind } : {}), ...(typeof body.cursor === "string" ? { cursor: body.cursor } : {}),
          ...(typeof body.page_size === "number" ? { page_size: body.page_size } : {}) }, pluginRouteControl(page ? AbortSignal.any([disconnected.signal, page.signal]) : disconnected.signal, () => page?.assertCurrent()))
        : route === "move" ? await client.invoke(placementActions.move, { object: body.object as PlacedObject, to_project_id: String(body.to_project_id ?? "") })
        : route === "copy" ? await client.invoke(placementActions.copy, { object: body.object as PlacedObject, to_project_id: String(body.to_project_id ?? ""), request_id: String(body.request_id ?? "") })
        : route === "attach" ? await client.invoke(placementAttachActions.attach, { object: body.object as PlacedObject, project_id: String(body.project_id ?? ""),
          target: body.target as { kind: string; id: string }, ...(typeof body.read_revision === "string" && body.read_revision ? { read_revision: body.read_revision } : {}),
          ...(body.mode === "live" || body.mode === "fixed" ? { mode: body.mode } : {}),
          ...(body.material_ref && typeof body.material_ref === "object" ? { material_ref: body.material_ref as MaterialRef } : {}) })
        : route === "create" ? await client.invoke(placementAttachActions.create, body as unknown as PlacementCreateRequest)
        : await client.invoke(placementActions.convert, { ...body as unknown as PlacementConvertRequest, ...(page ? { source: page.ownedObject(body.source as PlacedObject) } : {}) }, control);
      page?.assertCurrent(); sendJson(response, 200, result);
    }
  } catch (error) {
    const failure = localizeActionErrorResponse(error);
    writeLocalJson(response, failure.status, failure.body);
  } finally { disconnected.dispose(); }
  return true;
}
