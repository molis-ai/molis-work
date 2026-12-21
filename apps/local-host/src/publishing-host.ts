import { ActionError, bindActionHandler, PERSONAL_SPACE_PROJECT_ID, requireSynchronous, type ActionExecutionContext, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { partitionPluginActions, PROJECT_WORKSPACE_PROVIDER_ID } from "@molis-ai/molis-work-contracts/modules/projects";
import type { PluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { isDirectHuman, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { publishingActions } from "@molis-ai/molis-work-contracts/services/placement";
import type { ContextLedgerApi } from "@molis-ai/molis-work-contracts/modules/context-ledger";
import { PLACEMENT_LEDGER_ACCESS, PublishingService, publishingErrors, type PublishingPorts } from "@molis-ai/molis-work-service-placement";
import { subjectContextPage } from "@molis-ai/molis-work-plugin-sdk";
import { ensureStorageSpace } from "@molis-ai/molis-work-storage";
import { openAssetBlob } from "./asset-reader.js";
import { effectivePluginManifests, partitionReachesPlugin } from "./effective-plugin-manifests.js";
import { keptVersionIn, withdrawKeptVersion } from "./kept-version-index.js";
import { publisherOf } from "./fixed-local-refs.js";
import { assetRefOf } from "./plugin-fixed-versions.js";
import { pluginPagesFor } from "./plugin-page-authority.js";
import { keptVersionsChanged } from "./plugin-route-operations.js";
import { readPartitionReachSync } from "./partition-plugin-scope.js";
import { withPartitionLibrary } from "./publishing-record.js";

export interface PublishingHostPorts {
  readonly homeDirectory: string;
  readonly permissions: () => Pick<UnifiedPermissionService, "check" | "assetPublishing"> | undefined;
  readonly scope: PublishingPorts["scope"];
  readonly projects: PublishingPorts["projects"];
  readonly ledger: ContextLedgerApi;
  /** Keeps a record of what the Assistant published and tells the person. */
  readonly published?: PublishingPorts["published"];
}

/** Host wiring of publishing (batch 111-1): where its tables, the owners' versions, the grants and the plugins are. Nothing about any plugin is known here. */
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

/** Whoever is not the person asks only about the project they work in. */
function ownProject(caller: ActionExecutionContext, projectId: string): string {
  if ((!isDirectHuman(caller) || caller.audience !== "user") && caller.project_id !== projectId) throw publishingErrors.reference_missing("Publication reference not found in this project", { key: "workbench.publishing.error.reference-missing" });
  return projectId;
}

/** `service` works for one call: what it asks of plugins ends with that call, its authority and its Host. `after`: something may be left to carry out. */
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
