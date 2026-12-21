import type { IncomingMessage } from "node:http";
import { ActionError, requireSynchronous, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  ASSET_MANAGE_PERMISSIONS, capability, permissionScopeKey, permissionSubjectOf, subjectKeyOf,
  type CallPrincipal, type EditableAssetKind, type EffectClass, type PermissionScope, type UnifiedPermissionService,
} from "@molis-ai/molis-work-contracts/platform/permissions";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { PROLOGUE_RUNTIME_ID, type AgentHost } from "@molis-ai/molis-work-service-agent-host";
import { spaceSubjectKey, type LocalPermissionService } from "@molis-ai/molis-work-service-permissions";
import type { MolisWorkLocalHost } from "./project-host.js";
import { webEntryDoor, webEntryProvider } from "./web-entry-actions.js";

/** Permission service with optional revocation-epoch tracking (every real Host UPS implements `LocalPermissionService`). */
export type RevocationTrackedPermissionService =
  Pick<UnifiedPermissionService, "check"> & Partial<Pick<LocalPermissionService, "revocationEpoch" | "revokedSince">>;

const HOME_SCOPE_KEY = permissionScopeKey({ kind: "home" });

/** Whose conversation is calling (its session owner, from the runtime's own index) and whose board it reaches. */
export interface BoardPermissionAsk {
  readonly caller: { readonly project_id: string; readonly plugin_id: string };
  readonly target: { readonly project: string };
  readonly action: "read" | "write";
}

/** The capability a conversation board is read or written under. */
const BOARD_CAPABILITY = capability.tool("conversation-board");

/**
 * The runtime's board rule, answered by the Host's one permission service and nothing else. The caller is the model working in a
 * conversation, never the person: the Assistant's conversations call as the Assistant, every other as the plugin that owns it. The
 * space it works in comes from the session's owner, which the Host recorded, never from input. Only an `allow` lets it through; a
 * prompt, a refusal, a check that throws, or a Host without a permission service is a refusal.
 */
export function hostBoardPermission(service: UnifiedPermissionService | undefined): (ask: BoardPermissionAsk) => boolean {
  return ({ caller, target, action }) => {
    if (!service) return false;
    const principal: CallPrincipal = caller.plugin_id === ASSISTANT_PLUGIN_ID ? { kind: "assistant" } : { kind: "plugin", plugin_uuid: caller.plugin_id };
    try {
      return service.check({
        scope: { kind: "partition", partitionId: target.project },
        subject: permissionSubjectOf(principal),
        caller: { principal, project_id: caller.project_id },
        capability: BOARD_CAPABILITY,
        effect: action === "read" ? "read" : "local_write",
      }).verdict === "allow";
    } catch {
      return false;
    }
  };
}

const editScope = (project_id: string | null): PermissionScope => project_id ? { kind: "partition", partitionId: project_id } : { kind: "home" };

/** Who may change one asset of `kind` (`asset:edit:<kind>:<id>`), as the Home's permission service answers it; only an allow lets it through. */
export function hostAssetEditPermission(
  service: Pick<UnifiedPermissionService, "check"> | undefined,
  kind: EditableAssetKind,
): (id: string, caller: ActionCallContext, effect?: EffectClass, principalOverride?: CallPrincipal) => boolean {
  return (id, { principal, project_id, delegated_by, scene_binding, user_action, call_id }, effect = "local_write", principalOverride) => {
    if (!service) return false;
    const effectivePrincipal = principalOverride ?? principal;
    try {
      return service.check({
        // The asset is the Home's, but the caller is enabled (C-09) in the space it calls from: a project plugin is enabled in its project.
        scope: editScope(project_id),
        subject: permissionSubjectOf(effectivePrincipal),
        caller: { principal, project_id, delegated_by, scene_binding, user_action, call_id },
        capability: capability.assetEdit(kind, id),
        effect,
      }).verdict === "allow";
    } catch {
      return false;
    }
  };
}

/**
 * `hostAssetEditPermission` held by one request from now until its write: the returned check asks again, and stays false once the person
 * revoked this asset's edit grant (or a kind-level manage service grant such as `service:functions:manage`), also when they grant it again
 * at once, which serves only a new request (C-09).
 */
export function holdAssetEditPermission(
  service: RevocationTrackedPermissionService | undefined,
  kind: EditableAssetKind,
  capturedEpoch?: number,
): (id: string, caller: ActionCallContext, effect?: EffectClass, principalOverride?: CallPrincipal) => () => boolean {
  const mayEdit = hostAssetEditPermission(service, kind);
  const managePermission = ASSET_MANAGE_PERMISSIONS[kind];
  const manageCapability = managePermission ? capability.service(managePermission) : undefined;
  return (id, caller, effect = "local_write", principalOverride) => {
    if (!service) return () => false;
    const since = capturedEpoch ?? service.revocationEpoch?.();
    const scopeKey = permissionScopeKey(editScope(caller.project_id));
    const subject = permissionSubjectOf(principalOverride ?? caller.principal);
    const subjectKey = subjectKeyOf(subject);
    const assetCapability = capability.assetEdit(kind, id);
    return () => {
      if (!mayEdit(id, caller, effect, principalOverride)) return false;
      if (since === undefined || !service.revokedSince) return true;
      if (service.revokedSince(since, scopeKey, subjectKey, assetCapability)) return false;
      if (manageCapability && subject.kind === "plugin") {
        if (service.revokedSince(since, scopeKey, subjectKey, manageCapability)) return false;
        if (scopeKey !== HOME_SCOPE_KEY && service.revokedSince(since, HOME_SCOPE_KEY, subjectKey, manageCapability)) return false;
      }
      if (subject.kind === "mcp_client" && service.revokedSince(since, scopeKey, subjectKey, capability.clientUse)) return false;
      return true;
    };
  };
}

export type CommandTier = "cautious" | "workspace-auto";

/** What 「空间配置 › 权限与放行 › 命令执行」 shows for one space. */
export interface CommandTierState {
  readonly partition_id: string;
  readonly exists: boolean;
  readonly tier: CommandTier;
  /** When the person chose 高效工作区; null while the space is cautious. */
  readonly set_at: string | null;
  /** The Host's own report that commands run inside a working system sandbox; without it the tier lets no command run by itself. */
  readonly sandbox: boolean;
}

/**
 * What the route knows about the request, riding with the door's credential and never in the input: the space it verified, the Home's
 * permission service, how to read the Host's sandbox report, and a plugin page's fence when the request came through one (the review card).
 */
export interface CommandTierEntry {
  readonly partitionId: string;
  readonly exists: boolean;
  readonly permissions: LocalPermissionService;
  sandbox(): Promise<boolean>;
  readonly page?: { assertCurrent(): void; beforeEffect(): Promise<void> };
}

const commandTierDoor = webEntryDoor<CommandTierEntry>("settings:command-tier");

/**
 * The tier is the space's own `trust:workspace-auto` allow in the permission service (`setProjectTrustTier`), read from its in-memory index
 * as `check` reads it: an allow with no deny beside it. Nothing else keeps it.
 */
export function storedCommandTier(permissions: LocalPermissionService, partitionId: string): { tier: CommandTier; set_at: string | null } {
  const rows = permissions.listGrantsSync({
    scopeKey: permissionScopeKey({ kind: "partition", partitionId }),
    subjectKey: spaceSubjectKey(partitionId),
    capabilityPrefix: capability.workspaceAuto,
  }).filter(row => row.capability === capability.workspaceAuto);
  const allow = rows.find(row => row.effect === "allow");
  return allow && !rows.some(row => row.effect === "deny") ? { tier: "workspace-auto", set_at: allow.createdAt } : { tier: "cautious", set_at: null };
}

async function readTier(entry: CommandTierEntry): Promise<CommandTierState> {
  return { partition_id: entry.partitionId, exists: entry.exists, ...storedCommandTier(entry.permissions, entry.partitionId), sandbox: await entry.sandbox() };
}

export const commandTierActions = {
  read: commandTierDoor.define({
    capability_id: "settings.command_tier.read",
    scope: "home",
    effect: "read",
    title: "读取命令执行档位",
    description: "读取本人为这个空间选的命令执行档位，以及本机系统沙箱是否可用。",
    input_schema: { type: "object", properties: {} },
  }, async (entry, _input, caller) => {
    requireSynchronous(caller.assert_authority_current?.());
    entry.page?.assertCurrent();
    return readTier(entry);
  }),
  set: commandTierDoor.define({
    capability_id: "settings.command_tier.set",
    scope: "home",
    effect: "local_write",
    title: "设定命令执行档位",
    description: "本人把这个空间的命令执行设为谨慎或高效工作区；改回谨慎马上生效，按原档位自动执行的那一轮停下。",
    input_schema: { type: "object", properties: { tier: { enum: ["cautious", "workspace-auto"] } }, required: ["tier"] },
  }, async (entry, input, caller) => {
    if (!entry.exists) throw new ActionError("actions.missing", "Space not found", { text_key: "workbench.authorization.error.space-missing" });
    await caller.beforeEffect(); await entry.page?.beforeEffect();
    // The person's own call is the only caller the permission service lets change it (C-05); turning it off stops the turns it answered (C-09).
    await entry.permissions.setProjectTrustTier(caller, entry.partitionId, input.tier);
    return readTier(entry);
  }),
};

export const commandTierProvider = () => webEntryProvider("system.command-tier", "命令执行档位", Object.values(commandTierActions),
  { owner: "workbench", key: "workbench.provider.command-tier" });

/**
 * Whether the Host's Agent Runtime reports a working system sandbox (`AgentRuntimeAdapter.commandSandbox`, the one its command reviews
 * read). A Home without that Runtime has nowhere a command could run by itself, which reads as unavailable.
 */
export async function commandSandbox(agentHost: Pick<AgentHost, "adapter">, ready: () => Promise<void>): Promise<boolean> {
  try {
    await ready();
    return agentHost.adapter(PROLOGUE_RUNTIME_ID).commandSandbox?.() === true;
  } catch { return false; }
}

/** One request's call through the door: a read, or the person's choice of tier (`change`). */
export function commandTierCall(input: {
  readonly host: MolisWorkLocalHost;
  readonly request: Pick<IncomingMessage, "headers">;
  readonly entry: CommandTierEntry;
  readonly signal?: AbortSignal;
  assertCurrent(): void;
}, change?: { readonly tier: CommandTier }): Promise<CommandTierState> {
  const call = { host: input.host, request: input.request, entry: input.entry, assertCurrent: input.assertCurrent, ...(input.signal ? { signal: input.signal } : {}) };
  return change === undefined ? commandTierDoor.invoke(call, commandTierActions.read.definition, {}) : commandTierDoor.invoke(call, commandTierActions.set.definition, change);
}

/**
 * The Host settings pages' own doors (S-77, S-94): each is a `webEntryDoor`, so a credential one issued is good for its own handlers only,
 * for the person, with the project its request named, and only while that request lasts. Each route builds the person's caller and calls
 * through `enter`.
 */

/** The Home settings' agreements (S-77): listing, taking back and agreeing to a default source. No project. */
export const pluginConsentSettingsDoor = webEntryDoor<null>("settings:plugin-consents");

/** The project settings' door for taking a plugin installed in that project off or repairing it (S-94, BL-915), and for removing a Skill of one's own. */
export const pluginPermissionSettingsDoor = webEntryDoor<null>("settings:plugin-permissions");

/** The Host settings' list of the plugins that run as the Home's own instance (BL-700, S-94). No project. */
export const homePluginPermissionSettingsDoor = webEntryDoor<null>("settings:home-plugin-permissions");
