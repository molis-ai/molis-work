import type { IncomingMessage } from "node:http";
import { ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, permissionScopeKey } from "@molis-ai/molis-work-contracts/platform/permissions";
import { PROLOGUE_RUNTIME_ID, type AgentHost } from "@molis-ai/molis-work-service-agent-host";
import { spaceSubjectKey, type LocalPermissionService } from "@molis-ai/molis-work-service-permissions";
import type { MolisWorkLocalHost } from "./project-host.js";
import { webEntryDoor, webEntryProvider } from "./web-entry-actions.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";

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
interface Entry {
  readonly partitionId: string;
  readonly exists: boolean;
  readonly permissions: LocalPermissionService;
  sandbox(): Promise<boolean>;
  readonly page?: { assertCurrent(): void; beforeEffect(): Promise<void> };
}

const door = webEntryDoor<Entry>("settings:command-tier", () => uiText.text("workbench.authorization.command-tier-entry-refused"));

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

async function readTier(entry: Entry): Promise<CommandTierState> {
  return { partition_id: entry.partitionId, exists: entry.exists, ...storedCommandTier(entry.permissions, entry.partitionId), sandbox: await entry.sandbox() };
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
  readonly host: MolisWorkLocalHost; readonly request: Pick<IncomingMessage, "headers">; readonly entry: Entry; readonly signal?: AbortSignal; assertCurrent(): void;
}, change?: { readonly tier: CommandTier }): Promise<CommandTierState> {
  const call = { host: input.host, request: input.request, entry: input.entry, assertCurrent: input.assertCurrent, ...(input.signal ? { signal: input.signal } : {}) };
  return change === undefined ? door.invoke(call, commandTierActions.read.definition, {}) : door.invoke(call, commandTierActions.set.definition, change);
}
