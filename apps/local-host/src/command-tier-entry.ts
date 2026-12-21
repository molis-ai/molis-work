import type { IncomingMessage } from "node:http";
import { ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, permissionScopeKey, subjectKeyOf } from "@molis-ai/molis-work-contracts/platform/permissions";
import { PROLOGUE_RUNTIME_ID, type AgentHost } from "@molis-ai/molis-work-service-agent-host";
import { spaceSubjectKey, type LocalPermissionService } from "@molis-ai/molis-work-service-permissions";
import type { HostActionClients } from "./project-host-ports.js";
import { webEntryDoor, webEntryProvider } from "./web-entry-actions.js";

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
interface Entry {
  readonly partitionId: string;
  readonly exists: boolean;
  readonly permissions: LocalPermissionService;
  /** The Runtime's report: true with a working sandbox, false without one, null when no Runtime could report. */
  sandbox(): Promise<boolean | null>;
  /** Hands the person's stored decision to the Agent Runtime if it runs (it starts with it otherwise). Settings only. */
  consent?(): Promise<void>;
  readonly page?: { assertCurrent(): void; beforeEffect(): Promise<void> };
}

const door = webEntryDoor<Entry>("settings:command-tier");

/**
 * The tier is the space's own `trust:workspace-auto` allow in the permission service (`setProjectTrustTier`), read from its in-memory index
 * as `check` reads it: an allow with no deny beside it. Nothing else keeps it.
 */
export function storedCommandTier(permissions: LocalPermissionService, partitionId: string): { tier: CommandTier; set_at: string | null } {
  const rows = permissions.listGrantsSync({ scopeKey: permissionScopeKey({ kind: "partition", partitionId }), subjectKey: spaceSubjectKey(partitionId),
    capabilityPrefix: capability.workspaceAuto }).filter(row => row.capability === capability.workspaceAuto);
  const allow = rows.find(row => row.effect === "allow");
  return allow && !rows.some(row => row.effect === "deny") ? { tier: "workspace-auto", set_at: allow.createdAt } : { tier: "cautious", set_at: null };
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

async function readTier(entry: Entry): Promise<CommandTierState> {
  const sandbox = await entry.sandbox();
  return { partition_id: entry.partitionId, exists: entry.exists, ...storedCommandTier(entry.permissions, entry.partitionId), sandbox: sandbox === true,
    unsandboxed: { ...storedSandboxConsent(entry.permissions), offered: consentOffered(sandbox) } };
}

export const commandTierActions = {
  read: door.define({ capability_id: "settings.command_tier.read", scope: "home", effect: "read", title: "读取命令执行档位",
    description: "读取本人为这个空间选的命令执行档位，以及本机系统沙箱是否可用。", input_schema: { type: "object", properties: {} } },
  async (entry, _input, caller) => {
    requireSynchronous(caller.assert_authority_current?.());
    entry.page?.assertCurrent();
    return readTier(entry);
  }),
  set: door.define({ capability_id: "settings.command_tier.set", scope: "home", effect: "local_write", title: "设定命令执行档位",
    description: "本人把这个空间的命令执行设为谨慎或高效工作区；改回谨慎马上生效，按原档位自动执行的那一轮停下。",
    input_schema: { type: "object", properties: { tier: { enum: ["cautious", "workspace-auto"] } }, required: ["tier"] } },
  async (entry, input, caller) => {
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
  unsandboxed: door.define({ capability_id: "settings.command_tier.unsandboxed", scope: "home", effect: "local_write", title: "设定无沙箱时是否运行命令",
    description: "本人在这台电脑没有系统沙箱时，知情后允许或撤回运行命令；撤回马上生效，正在运行的命令会停下。",
    input_schema: { type: "object", properties: { allowed: { type: "boolean" } }, required: ["allowed"] } },
  async (entry, input, caller) => {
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
  readonly host: Pick<HostActionClients, "actionClient" | "homeActionClient">; readonly request: Pick<IncomingMessage, "headers">; readonly entry: Entry; readonly signal?: AbortSignal; assertCurrent(): void;
}, change?: { readonly tier: CommandTier } | { readonly unsandboxed: boolean }): Promise<CommandTierState> {
  const call = { host: input.host, request: input.request, entry: input.entry, assertCurrent: input.assertCurrent, ...(input.signal ? { signal: input.signal } : {}) };
  if (change === undefined) return door.invoke(call, commandTierActions.read.definition, {});
  return "tier" in change ? door.invoke(call, commandTierActions.set.definition, change) : door.invoke(call, commandTierActions.unsandboxed.definition, { allowed: change.unsandboxed });
}
