import { ActionError, type ActionCallContext, type ActionClient, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PluginInstanceRecord, PluginManifest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ScheduleActionOwner } from "@molis-ai/molis-work-service-scheduler";
import { hostServiceEffect } from "./plugin-service-permissions.js";

export interface PluginSchedulerPorts {
  readonly client: ActionClient;
  readonly plugin_caller: HostPluginCaller;
  readonly provider_id: string;
  readonly record: () => PluginInstanceRecord | null;
}

interface PendingRefresh { action: ActionReference; invalidate?: () => void }
const pendingRefresh = new WeakMap<NonNullable<ActionCallContext["validate_authority"]>, PendingRefresh>();

/** Only the scheduler's own call can defer its refresh until the owner's receipt is checked. Nested commands keep theirs. */
export function refreshAfterScheduledAction(caller: ActionCallContext, action: ActionReference, refresh: () => void): void {
  const pending = caller.validate_authority && pendingRefresh.get(caller.validate_authority);
  if (pending && pending.action.provider_id === action.provider_id && pending.action.capability_id === action.capability_id
    && pending.action.version === action.version) pending.invalidate = refresh;
  else refresh();
}

function stillCurrent(check: () => void): boolean {
  try {
    check();
  } catch {
    return false;
  }
  return true;
}

/** The platform supplies identity and the action gateway; plugins only declare what may be woken. */
export function pluginSchedulerOwner(manifest: PluginManifest, context: PluginStartContext, ports: PluginSchedulerPorts, assertActive: () => void) {
  const installation = ports.record(), generation = installation?.installation_generation;
  if (!generation) throw new ActionError("actions.unredeemed", "调度服务需要当前插件安装记录");
  const declarations = structuredClone(manifest.background?.wakeups ?? []);
  const definitions = structuredClone(manifest.actions ?? []);
  const declared = (reference: ActionReference) => declarations.some(item => item.action.capability_id === reference.capability_id && item.action.version === reference.version);
  const current = (permissions: readonly string[], running = false) => {
    assertActive();
    const record = ports.record();
    if (!record || record.installation_generation !== generation || ["uninstalled", "quarantined"].includes(record.state) || (running && record.state !== "running")) {
      throw new ActionError("actions.forbidden", "调度任务所属的插件安装已经停止或改变");
    }
    for (const permission of permissions) {
      context.requireGrant(permission);
      // A platform service is the permission service's to answer, live, in `requireGrant`; a string the plugin names itself is its installation's grants, read again here.
      if (hostServiceEffect(permission) === undefined && !record.grants.includes(permission)) throw new ActionError("actions.forbidden", "调度任务的授权已经撤销");
    }
  };
  const definitionFor = (reference: ActionReference) => {
    const definition = definitions.find(item => item.capability_id === reference.capability_id && item.version === reference.version);
    if (!declared(reference) || !definition || definition.operation !== "command" || !definition.action.audiences.includes("plugin")) {
      throw new ActionError("actions.forbidden", "插件没有声明这个定时唤醒动作");
    }
    return definition;
  };
  const assertAction = (reference: ActionReference) => current(definitionFor(reference).action.permissions, true);
  const owner: ScheduleActionOwner = {
    plugin_id: manifest.plugin_uuid, install_id: context.install_id, installation_generation: generation,
    actions: declarations.map(item => item.action), assertCurrent: assertAction,
    async invoke(reference, input, control, binding) {
      const definition = definitionFor(reference);
      const check = () => { control.beforeEffect(); assertAction(reference); };
      check();
      const action = { ...reference, provider_id: ports.provider_id };
      const pending: PendingRefresh = { action };
      let accepted = false;
      pendingRefresh.set(check, pending);
      try {
        const result = await ports.client.invoke({ actor_id: ports.plugin_caller.actor_id, project_id: ports.plugin_caller.project_id,
          audience: "plugin", principal: { kind: "plugin", plugin_uuid: ports.plugin_caller.plugin_id }, permissions: context.grants, host_plugin: ports.plugin_caller, plugin_install_id: context.install_id, signal: control.signal,
          allowed_actions: [action], validate_authority: check, assert_authority_current: check,
          // The plugins the call that registered it came through (kept with the wakeup): each wakeup still answers to them (C-11).
          ...(binding.enclosing_plugins?.length ? { enclosing_plugins: binding.enclosing_plugins } : {}),
        }, { ...definition, provider_id: ports.provider_id }, input).catch((error: unknown) => {
          // Refused because of a plugin it was registered through (switched off, removed, or no longer allowed what the wakeup names): the
          // wakeup's record says so, instead of failing as if the plugin itself were at fault (统筹 12-05 security review).
          if (binding.enclosing_plugins?.length && error instanceof ActionError && error.code === "actions.plugin_permission") {
            throw new ActionError("actions.plugin_permission", "登记这个定时时所在调用来自的插件已停用、已卸载，或不再允许这项操作", { details: { enclosing_plugins: [...binding.enclosing_plugins] } });
          }
          throw error;
        });
        check();
        if (result === undefined) { accepted = true; return; }
        if (!result || typeof result !== "object" || Array.isArray(result)) throw new ActionError("actions.output_invalid", "定时动作没有返回有效回执");
        const reply = result as Record<string, unknown>, status = reply.status;
        if ((reply.detail !== undefined && typeof reply.detail !== "string") || (status !== undefined && status !== "ok" && status !== "failed" && status !== "plugin_unavailable")
          || (reply.view_changed !== undefined && reply.view_changed !== false)) {
          throw new ActionError("actions.output_invalid", "定时动作回执的内容或状态无效");
        }
        accepted = status === "ok" || status === undefined;
        if (reply.view_changed === false && (status === "ok" || status === undefined)) pending.invalidate = undefined;
        return { ...(typeof reply.detail === "string" ? { detail: reply.detail } : {}),
          ...(status ? { status } : {}) };
      } finally {
        pendingRefresh.delete(check);
        // A wakeup cancelled or revoked after its write tells no page (BL-schedule-view-refresh-followups): product behaviour, not a security floor.
        if (accepted && pending.invalidate && stillCurrent(check)) pending.invalidate();
      }
    },
  };
  return { owner, current, definitionFor, generation, declares: declared };
}
