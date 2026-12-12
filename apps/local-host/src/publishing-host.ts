import { ActionError, type ActionExecutionContext, type ActionHandlerBinding, type SubjectContextRequest } from "@molis-ai/molis-work-contracts/platform/actions";
import { partitionPluginActions, PROJECT_WORKSPACE_PROVIDER_ID } from "@molis-ai/molis-work-contracts/modules/projects";
import type { PluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import type { UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { publishingActions, type PublishedItemInput } from "@molis-ai/molis-work-contracts/services/placement";
import type { ContextLedgerApi } from "@molis-ai/molis-work-contracts/modules/context-ledger";
import { PLACEMENT_LEDGER_ACCESS, PublishingService, publishingErrors, type PublishingPorts } from "@molis-ai/molis-work-service-placement";
import { subjectContextPage } from "@molis-ai/molis-work-plugin-sdk";
import { ensureStorageSpace } from "@molis-ai/molis-work-storage";
import { openAssetBlob } from "./asset-reader.js";
import { effectivePluginManifests, partitionReachesPlugin } from "./effective-plugin-manifests.js";
import { keptVersionIn, withdrawKeptVersion } from "./kept-version-index.js";
import { assetRefOf } from "./plugin-fixed-versions.js";
import { pluginPagesFor } from "./plugin-page-authority.js";
import { keptVersionsChanged } from "./plugin-refresh.js";
import { readPartitionReachSync } from "./partition-plugin-reach.js";
import { withPartitionLibrary } from "./publishing-record.js";

export interface PublishingHostPorts {
  readonly homeDirectory: string;
  readonly permissions: () => Pick<UnifiedPermissionService, "check" | "assetPublishing"> | undefined;
  readonly scope: PublishingPorts["scope"];
  readonly ledger: ContextLedgerApi;
  /** Keeps a record of what the Assistant published and tells the person. */
  readonly published?: PublishingPorts["published"];
}

/** Host wiring of publishing (batch 111-1): where its tables, the owners' versions, the grants and the plugins are. Nothing about any plugin is known here. */
export function createPublishing(ports: PublishingHostPorts): PublishingService {
  const { homeDirectory: home } = ports;
  const permissions = () => {
    const service = ports.permissions();
    if (!service) throw new ActionError("actions.service_unavailable", "权限服务不可用，不能发布", { kind: "unavailable" });
    return service;
  };
  return new PublishingService({
    get grants() { return permissions().assetPublishing; },
    write: (partitionId, work) => withPartitionLibrary(home, partitionId, true, work),
    read: (partitionId, work) => withPartitionLibrary(home, partitionId, false, work),
    spaceId: () => ensureStorageSpace(home).spaceId,
    scope: ports.scope,
    publisher: kind => {
      for (const { plugin_uuid, push, artifacts } of effectivePluginManifests(undefined, home)) {
        const declared = push?.kinds.find(item => item.kind === kind);
        if (declared) return { plugin_uuid, preview_action: declared.preview_action, continue_action: declared.continue_action,
          compare_action: artifacts?.produces?.find(type => type.pin?.capability_id === declared.pin_action)?.compare?.capability_id ?? null };
      }
      return null;
    },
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
    derived: (object, from) => {
      const { scope } = PLACEMENT_LEDGER_ACCESS;
      ports.ledger.commands.put(PLACEMENT_LEDGER_ACCESS, { key: JSON.stringify(["saved_from", object.kind, object.id]), type: "placement.saved_from", cause: "placement.saved_copy",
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
  if (caller.audience !== "user" && caller.project_id !== projectId) throw publishingErrors.reference_missing("这个项目里没有这条引用");
  return projectId;
}

/** `service` works for one call: what it asks of plugins ends with that call, its authority and its Host. `after`: something may be left to carry out. */
export function publishingHandlers(service: (caller: ActionExecutionContext) => PublishingService, after: () => void): ActionHandlerBinding[] {
  const item = (caller: ActionExecutionContext, input: unknown) => { const value = input as PublishedItemInput; return { ...value, project_id: ownProject(caller, value.project_id) }; };
  return [
    { ...publishingActions.publish, handle: (caller, input) => service(caller).publish(caller, input as never).finally(after) },
    { ...publishingActions.targets, handle: (caller, input) => service(caller).targets((input as { subject: { kind: string; id: string } }).subject) },
    { ...publishingActions.withdraw, handle: (caller, input) => service(caller).withdraw(caller, (input as { version_uuid: string }).version_uuid).finally(after) },
    { ...publishingActions.references, handle: (caller, input) => ({ references: service(caller).references(ownProject(caller, (input as { project_id: string }).project_id)) }) },
    { ...publishingActions.reference, handle: (caller, input) => { const at = item(caller, input); return service(caller).reference(at.project_id, at.reference_id); } },
    { ...publishingActions.subject, handle: async (caller, input) => {
      const request = input as SubjectContextRequest;
      return subjectContextPage(await service(caller).subject(caller, caller.project_id!, request.subject_id), request, caller);
    } },
    { ...publishingActions.open, handle: (caller, input) => { const at = item(caller, input); return service(caller).open(caller, at.project_id, at.reference_id, at.version_uuid); } },
    { ...publishingActions.choose, handle: async (caller, input) => {
      const at = item(caller, input);
      await caller.beforeEffect();
      return { reference: service(caller).choose(at.project_id, at.reference_id, at.version_uuid!) };
    } },
    { ...publishingActions.saveCopy, handle: (caller, input) => { const at = item(caller, input); return service(caller).saveCopy(caller, at.project_id, at.reference_id, at.request_id!, at.version_uuid); } },
  ];
}
