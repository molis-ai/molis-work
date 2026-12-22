import type { IncomingMessage } from "node:http";
import { ActionError, requireSynchronous, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  ASSET_MANAGE_PERMISSIONS, capability, permissionScopeKey, permissionSubjectOf, subjectKeyOf,
  type CallPrincipal, type EditableAssetKind, type EffectClass, type PermissionScope, type UnifiedPermissionService,
} from "@molis-ai/molis-work-contracts/platform/permissions";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { PROLOGUE_RUNTIME_ID, type AgentHost } from "@molis-ai/molis-work-service-agent-host";
import { spaceSubjectKey, type LocalPermissionService } from "@molis-ai/molis-work-service-permissions";
import type { HostActionClients } from "./project-host-ports.js";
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
  /** When the person chose 高效工作区; null while the space is cautious, and while it is efficient only by default. */
  readonly set_at: string | null;
  /** The Host's own report that commands run inside a working system sandbox; without it the tier lets no command run by itself. */
  readonly sandbox: boolean;
  /**
   * The person's informed consent to run commands on this computer while it has no working system sandbox (D-28): one decision for
   * the whole computer, kept in the Home. `offered` only when the Runtime reports no sandbox and running without one can work here
   * (not on Windows, where the Job companion is not installed; not while the Runtime cannot report at all). Without it no command runs.
   */
  readonly unsandboxed: { readonly allowed: boolean; readonly set_at: string | null; readonly offered: boolean };
}

/**
 * What the route knows about the request, riding with the door's credential and never in the input: the space it verified, the Home's
 * permission service, how to read the Host's sandbox report, and a plugin page's fence when the request came through one (the review card).
 */
export interface CommandTierEntry {
  readonly partitionId: string;
  readonly exists: boolean;
  readonly permissions: LocalPermissionService;
  /** The Runtime's report: true with a working sandbox, false without one, null when no Runtime could report. */
  sandbox(): Promise<boolean | null>;
  /** Hands the person's stored decision to the Agent Runtime if it runs (it starts with it otherwise). Settings only. */
  consent?(): Promise<void>;
  readonly page?: { assertCurrent(): void; beforeEffect(): Promise<void> };
}

const commandTierDoor = webEntryDoor<CommandTierEntry>("settings:command-tier");

/**
 * The tier is the space's own `trust:workspace-auto` row in the permission service (`setProjectTrustTier`), read from its in-memory index as
 * `check` reads it: efficient unless the person stored `cautious` (a deny; user 2026-12-21). Nothing else keeps it.
 */
export function storedCommandTier(permissions: LocalPermissionService, partitionId: string): { tier: CommandTier; set_at: string | null } {
  const rows = permissions.listGrantsSync({
    scopeKey: permissionScopeKey({ kind: "partition", partitionId }),
    subjectKey: spaceSubjectKey(partitionId),
    capabilityPrefix: capability.workspaceAuto,
  }).filter(row => row.capability === capability.workspaceAuto);
  const allow = rows.find(row => row.effect === "allow");
  return rows.some(row => row.effect === "deny") ? { tier: "cautious", set_at: null } : { tier: "workspace-auto", set_at: allow?.createdAt ?? null };
}

const CONSENT_SUBJECT = subjectKeyOf({ kind: "human" });

/** The person's consent to run commands without a working sandbox, as the permission service keeps it: an allow with no deny beside it. */
export function storedSandboxConsent(permissions: Pick<LocalPermissionService, "listGrantsSync">): { readonly allowed: boolean; readonly set_at: string | null } {
  const rows = permissions.listGrantsSync({ scopeKey: "home", subjectKey: CONSENT_SUBJECT, capabilityPrefix: capability.commandsWithoutSandbox })
    .filter(row => row.capability === capability.commandsWithoutSandbox);
  const allow = rows.find(row => row.effect === "allow");
  return allow && !rows.some(row => row.effect === "deny") ? { allowed: true, set_at: allow.createdAt } : { allowed: false, set_at: null };
}

/** Running without a sandbox can work here: the Runtime reports none, and this is not Windows (no Job companion is installed). */
const consentOffered = (sandbox: boolean | null) => sandbox === false && process.platform !== "win32";

async function readTier(entry: CommandTierEntry): Promise<CommandTierState> {
  const sandbox = await entry.sandbox();
  return { partition_id: entry.partitionId, exists: entry.exists, ...(entry.exists ? storedCommandTier(entry.permissions, entry.partitionId) : { tier: "cautious" as const, set_at: null }), sandbox: sandbox === true,
    unsandboxed: { ...storedSandboxConsent(entry.permissions), offered: consentOffered(sandbox) } };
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
  /**
   * 「仍允许运行命令」 (D-28, the person's decision of 2026-12-20): the person's own informed consent to run commands on this computer
   * while it has no working system sandbox, given and withdrawn only in 「命令执行」. Giving it reaches the running Runtime at once;
   * withdrawing it removes the allow, and the revocation stops the commands still running without a sandbox before this answers.
   */
  unsandboxed: commandTierDoor.define({
    capability_id: "settings.command_tier.unsandboxed",
    scope: "home",
    effect: "local_write",
    title: "设定无沙箱时是否运行命令",
    description: "本人在这台电脑没有系统沙箱时，知情后允许或撤回运行命令；撤回马上生效，正在运行的命令会停下。",
    input_schema: { type: "object", properties: { allowed: { type: "boolean" } }, required: ["allowed"] },
  }, async (entry, input, caller) => {
    if (!entry.consent) throw new ActionError("actions.forbidden", "Not available here", { text_key: "common.error.forbidden" });
    // Given only where it can mean something; withdrawing is always possible.
    if (input.allowed && !consentOffered(await entry.sandbox())) throw new ActionError("actions.unavailable", "Consent not offered on this computer", { text_key: "common.error.unavailable" });
    await caller.beforeEffect(); await entry.page?.beforeEffect();
    // The person's own call is the only caller the permission service lets change it (C-05); a revocation stops what it allowed (C-09)
    // through the Host composition's listener. Giving it then reaches a running Runtime as the stored decision.
    await entry.permissions.patchToggle(caller, { scope: { kind: "home" }, subjectKey: CONSENT_SUBJECT, capability: capability.commandsWithoutSandbox, enabled: input.allowed });
    await entry.consent();
    return readTier(entry);
  }),
};

export const commandTierProvider = () => webEntryProvider("system.command-tier", "命令执行档位", Object.values(commandTierActions),
  { owner: "workbench", key: "workbench.provider.command-tier" });

/**
 * Whether the Host's Agent Runtime reports a working system sandbox (`AgentRuntimeAdapter.commandSandbox`, the one its command reviews
 * read). A Home without that Runtime has nowhere a command could run by itself, which reads as unavailable.
 */
export async function commandSandbox(agentHost: Pick<AgentHost, "adapter">, ready: () => Promise<void>): Promise<boolean | null> {
  try {
    await ready();
    const report = agentHost.adapter(PROLOGUE_RUNTIME_ID).commandSandbox?.();
    return typeof report === "boolean" ? report : null;
  } catch { return null; }
}

/**
 * Hands the person's decision, as stored at this moment, to the Agent Runtime when one is registered, without starting one: a Runtime
 * that starts later reads the stored decision itself. Every hand-over reads the store, so whichever comes last leaves the Runtime as
 * the store says (`AgentRuntimeAdapter.setCommandSandboxConsent`).
 */
export async function commandSandboxConsent(agentHost: Pick<AgentHost, "adapter">, permissions: Pick<LocalPermissionService, "listGrantsSync">): Promise<void> {
  let runtime;
  try { runtime = agentHost.adapter(PROLOGUE_RUNTIME_ID); } catch { return; }
  await runtime.setCommandSandboxConsent?.(storedSandboxConsent(permissions).allowed);
}

/** One request's call through the door: a read, the person's choice of tier, or their consent to run commands without a sandbox (`change`). */
export function commandTierCall(input: {
  readonly host: Pick<HostActionClients, "actionClient" | "homeActionClient">;
  readonly request: Pick<IncomingMessage, "headers">;
  readonly entry: CommandTierEntry;
  readonly signal?: AbortSignal;
  assertCurrent(): void;
}, change?: { readonly tier: CommandTier } | { readonly unsandboxed: boolean }): Promise<CommandTierState> {
  const call = { host: input.host, request: input.request, entry: input.entry, assertCurrent: input.assertCurrent, ...(input.signal ? { signal: input.signal } : {}) };
  if (change === undefined) return commandTierDoor.invoke(call, commandTierActions.read.definition, {});
  return "tier" in change ? commandTierDoor.invoke(call, commandTierActions.set.definition, change) : commandTierDoor.invoke(call, commandTierActions.unsandboxed.definition, { allowed: change.unsandboxed });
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
