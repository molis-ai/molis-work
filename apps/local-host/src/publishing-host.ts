import type { IncomingMessage, ServerResponse } from "node:http";
import type { ContextLedgerApi } from "@molis-ai/molis-work-contracts/modules/context-ledger";
import { PROJECT_WORKSPACE_PROVIDER_ID, partitionPluginActions } from "@molis-ai/molis-work-contracts/modules/projects";
import {
  ActionError, PERSONAL_SPACE_PROJECT_ID, bindActionHandler, requireSynchronous,
  type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type BoundActionClient,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectHuman, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { publishingActions } from "@molis-ai/molis-work-contracts/services/placement";
import { subjectContextPage } from "@molis-ai/molis-work-plugin-sdk";
import { PLACEMENT_LEDGER_ACCESS, PublishingService, publishingErrors, type PublishingPorts } from "@molis-ai/molis-work-service-placement";
import { ensureStorageSpace } from "@molis-ai/molis-work-storage";
import { effectivePluginManifests, partitionReachesPlugin } from "./effective-plugin-manifests.js";
import { readPartitionReachSync } from "./partition-plugin-scope.js";
import { pluginRouteControl } from "./plugin-actions-client.js";
import { assetRefOf } from "./plugin-fixed-versions.js";
import { pluginPagesFor } from "./plugin-page-authority.js";
import { keptVersionsChanged } from "./plugin-route-operations.js";
import { keptVersionIn, publisherOf, withdrawKeptVersion, withPartitionLibrary } from "./publishing-record.js";
import { localizeActionErrorResponse } from "@molis-ai/molis-work-host-base";
import { openAssetBlob } from "./version-bodies.js";
import { readLocalWebBody as readBody, requestAbortSignal, sendLocalWebJson as sendJson, writeLocalJson } from "./web-http.js";

// ---- Publishing host service & action handlers ----

export interface PublishingHostPorts {
  readonly homeDirectory: string;
  readonly permissions: () => Pick<UnifiedPermissionService, "check" | "assetPublishing"> | undefined;
  readonly scope: PublishingPorts["scope"];
  readonly projects: PublishingPorts["projects"];
  readonly ledger: ContextLedgerApi;
  readonly published?: PublishingPorts["published"];
}

export function createPublishing(ports: PublishingHostPorts): PublishingService {
  const { homeDirectory: home } = ports;
  const permissions = () => {
    const service = ports.permissions();
    if (!service) throw new ActionError("actions.service_unavailable", "Publishing requires the permission service", { kind: "unavailable", text_key: "common.error.unavailable" });
    return service;
  };
  return new PublishingService({
    get grants() { return permissions().assetPublishing; },
    write: (partitionId, work) => withPartitionLibrary(home, partitionId, true, work),
    read: (partitionId, work) => withPartitionLibrary(home, partitionId, false, work),
    spaceId: () => ensureStorageSpace(home).spaceId,
    scope: ports.scope,
    projects: ports.projects,
    publisher: kind => publisherOf(effectivePluginManifests(undefined, home), kind),
    kinds: () => effectivePluginManifests(PERSONAL_SPACE_PROJECT_ID, home).flatMap(item => item.push?.kinds.map(kind => kind.kind) ?? []),
    version: (partitionId, owner, versionUuid) => {
      const version = keptVersionIn(home, partitionId, owner, versionUuid);
      return version && { ref: assetRefOf(owner, version), object: { kind: version.object_kind, id: version.object_id }, withdrawn_at: version.withdrawn_at };
    },
    withdrawVersion: (partitionId, owner, versionUuid, at) => { withdrawKeptVersion(home, partitionId, owner, versionUuid, at); },
    target: partitionId => {
      const reach = readPartitionReachSync(home, partitionId);
      if (!reach) return null;
      return { archived: reach.recycled, pluginEnabled: plugin => partitionReachesPlugin(plugin, effectivePluginManifests(undefined, home).find(item => item.plugin_uuid === plugin), reach.reachable, reach.disabled) };
    },
    enablePlugin: async (partitionId, pluginUuid) => {
      const { client, caller } = await ports.scope(partitionId);
      await client.invoke(caller, { ...partitionPluginActions.set, provider_id: PROJECT_WORKSPACE_PROVIDER_ID }, { changes: [{ plugin_id: pluginUuid as PluginUuid, enabled: true }] });
    },
    content: (caller, versionUuid) => openAssetBlob({ homeDirectory: home, permissions: ports.permissions }, caller, versionUuid).bytes(),
    derived: (object, from, caller) => {
      const { scope } = PLACEMENT_LEDGER_ACCESS;
      const commands = new Proxy(ports.ledger.commands, {
        get(target, key) {
          const value: unknown = Reflect.get(target, key);
          return typeof value === "function"
            ? (...args: unknown[]) => {
                caller?.signal?.throwIfAborted();
                requireSynchronous(caller?.assert_authority_current?.(), "Final authority check must be synchronous");
                return Reflect.apply(value, target, args);
              }
            : value;
        },
      });
      commands.put(PLACEMENT_LEDGER_ACCESS, { key: JSON.stringify(["saved_from", object.kind, object.id]), type: "placement.saved_from", cause: "placement.saved_copy",
        source: { module: "plugins", object_type: object.kind, id: object.id, version: null, scope, project_id: null },
        target: { module: "projects", object_type: "push_reference", id: JSON.stringify([from.reference_id, from.version_uuid]), version: null, scope, project_id: object.project_id } });
    },
    changed: partitionIds => { for (const partitionId of partitionIds) keptVersionsChanged(pluginPagesFor(home), partitionId); },
    published: (caller, publication, projects) => { ports.published?.(caller, publication, projects); },
    now: () => new Date(),
  });
}

function ownProject(caller: ActionExecutionContext, projectId: string): string {
  if ((!isDirectHuman(caller) || caller.audience !== "user") && caller.project_id !== projectId) throw publishingErrors.reference_missing("Publication reference not found in this project", { key: "workbench.publishing.error.reference-missing" });
  return projectId;
}

export function publishingHandlers(service: (caller: ActionExecutionContext) => PublishingService, after: () => void): ActionHandlerBinding[] {
  return [
    bindActionHandler(publishingActions.publish, (input, caller) => service(caller).publish(caller, input).finally(after)),
    bindActionHandler(publishingActions.preview, (input, caller) => service(caller).preview(input.subjects)),
    bindActionHandler(publishingActions.published, (_input, caller) => ({ published: service(caller).list() })),
    bindActionHandler(publishingActions.resume, async (input, caller) => ({ targets: await service(caller).resume(caller, input.version_uuid).finally(after) })),
    bindActionHandler(publishingActions.targets, (input, caller) => service(caller).targets(input.subject)),
    bindActionHandler(publishingActions.withdraw, (input, caller) => service(caller).withdraw(caller, input.version_uuid).finally(after)),
    bindActionHandler(publishingActions.references, (input, caller) => ({ references: service(caller).references(ownProject(caller, input.project_id)) })),
    bindActionHandler(publishingActions.reference, (input, caller) => service(caller).reference(ownProject(caller, input.project_id), input.reference_id)),
    bindActionHandler(publishingActions.subject, async (input, caller) =>
      subjectContextPage(await service(caller).subject(caller, caller.project_id!, input.subject_id), input, caller)),
    bindActionHandler(publishingActions.open, (input, caller) => service(caller).open(caller, ownProject(caller, input.project_id), input.reference_id, input.version_uuid)),
    bindActionHandler(publishingActions.choose, async (input, caller) => {
      const projectId = ownProject(caller, input.project_id);
      await caller.beforeEffect();
      return { reference: service(caller).choose(projectId, input.reference_id, input.version_uuid) };
    }),
    bindActionHandler(publishingActions.saveCopy, (input, caller) =>
      service(caller).saveCopy(caller, ownProject(caller, input.project_id), input.reference_id, input.request_id, input.version_uuid)),
  ];
}

// ---- Publishing HTTP routes ----

const ROUTES: Readonly<Record<string, ActionDefinition<unknown, unknown>>> = {
  "/api/publishing/preview": publishingActions.preview,
  "/api/publishing/publish": publishingActions.publish,
  "/api/publishing/resume": publishingActions.resume,
  "/api/publishing/targets": publishingActions.targets,
  "/api/publishing/published": publishingActions.published,
  "/api/publishing/withdraw": publishingActions.withdraw,
  "/api/publishing/references": publishingActions.references,
  "/api/publishing/reference": publishingActions.reference,
  "/api/publishing/open": publishingActions.open,
  "/api/publishing/choose": publishingActions.choose,
  "/api/publishing/save-copy": publishingActions.saveCopy,
};

export async function handlePublishingHttp(request: IncomingMessage, response: ServerResponse, url: URL, actions: () => BoundActionClient): Promise<boolean> {
  const action = Object.hasOwn(ROUTES, url.pathname) ? ROUTES[url.pathname] : undefined;
  if (!action) return false;
  if (request.method !== "POST") { sendJson(response, 405, { error: "Method not allowed" }); return true; }
  const disconnected = requestAbortSignal(request, response);
  try {
    const control = action.operation === "query" ? pluginRouteControl(disconnected.signal, () => {}) : undefined;
    sendJson(response, 200, await actions().invoke(action, await readBody(request), control));
  } catch (error) {
    const failure = localizeActionErrorResponse(error);
    writeLocalJson(response, failure.status, failure.body);
  } finally { disconnected.dispose(); }
  return true;
}
