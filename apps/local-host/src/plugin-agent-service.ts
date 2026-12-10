import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PluginAgentClient, PluginAgentRunInput, PluginAgentRunResult, PluginInstanceRecord, PluginManifest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isTerminalAgentPhase, type AgentRunHandle, type AgentRunView, type AgentRuntimeAdapter, type AgentWorkspace } from "@molis-ai/molis-work-contracts/services/agent-host";
import { assertCapturedPluginActionCurrent, currentPluginInvocation, inPluginInstance, markPluginActionChecked, pluginActivationOpen, pluginInvocationReadOnly } from "@molis-ai/molis-work-plugin-runtime";
import { createExecutionLifetime } from "@molis-ai/molis-work-plugin-sdk";
import { PROLOGUE_RUNTIME_ID } from "@molis-ai/molis-work-service-agent-host";
import type { AgentHostComposition } from "./agent-host-composition.js";
import { pluginAgentRuntime, type PluginPlatformHome } from "./home-side.js";
import { hostLog } from "./host-log.js";
import { onPluginAuthorityChanged } from "./permission-host.js";
import { AGENT_RUN_PERMISSION } from "./plugin-service-permissions.js";

const permission = AGENT_RUN_PERMISSION;

/** A run belongs to its invocation, including cancellation; only this service retains its cleanup handle. */
export function pluginAgentsFor(home: PluginPlatformHome | null | undefined, manifest: PluginManifest, context: PluginStartContext,
  caller: HostPluginCaller, record: () => PluginInstanceRecord | null) {
  if (!home) return undefined;
  const generation = record()?.installation_generation, controllers = new Set<AbortController>();
  let active = true;
  const client = Object.freeze<PluginAgentClient>({
    async run(given) {
      const input = structuredClone(given), scope = currentPluginInvocation();
      if (!scope || !inPluginInstance(scope, context) || scope.caller.project_id !== caller.project_id || pluginInvocationReadOnly(scope)
        || "scene" in scope || "definition" in scope && (scope.definition.operation !== "command" || scope.definition.action.scheduling !== "concurrent" || !scope.definition.action.permissions.includes(permission))) {
        throw new ActionError("actions.forbidden", "Agent 必须由本插件声明权限的并行动作或后台作业启动");
      }
      const role = manifest.agent?.roles.find(item => item.role_id === input.role_id);
      if (!role) throw new ActionError("actions.forbidden", "插件没有声明这个 Agent 角色");
      if (typeof input.task !== "string" || !input.task.trim() || input.task.length > 200_000 || typeof input.title !== "string" || !input.title.trim() || input.title.length > 240
        || input.workspace_id !== undefined && (typeof input.workspace_id !== "string" || !input.workspace_id)
        || input.timeout_ms !== undefined && (!Number.isSafeInteger(input.timeout_ms) || input.timeout_ms <= 0)) {
        throw new ActionError("actions.input_invalid", "Agent 任务、标题、工作区或时限无效");
      }
      const reports = input.report_action !== undefined;
      if (reports && (typeof input.report_action !== "string" || !input.report_action)) throw new ActionError("actions.input_invalid", "报告动作名称无效");
      const reads = role.execution === "read-only";
      if (reports && (role.execution !== undefined && !reads || role.workspace === "none")) {
        throw new ActionError("actions.forbidden", "报告动作只用于可使用工具的只读角色");
      }
      const check = () => {
        caller.assertActive();
        if (!pluginActivationOpen(context)) throw new ActionError("actions.forbidden", "Agent 所属的插件安装已经停止或撤权");
        context.requireGrant(permission);
        const current = record();
        if (!active || !generation || !current || current.installation_generation !== generation || current.state !== "running") {
          throw new ActionError("actions.forbidden", "Agent 所属的插件安装已经停止或撤权");
        }
        assertCapturedPluginActionCurrent(scope, context);
      };
      check();
      const controller = new AbortController(); controllers.add(controller);
      // Cancellation, stopping and revocation end the run and discard its answer (C-09). The plugin's own clock, if it gave one (D-30: no
      // clock of the platform's), ends only the wait for an answer: a run that has answered is the plugin's (decision 70).
      const lifetime = createExecutionLifetime({ signal: scope.signal ? AbortSignal.any([scope.signal, controller.signal]) : controller.signal,
        watch: { check, subscribe: changed => onPluginAuthorityChanged(home.directory, context, changed) },
        // Events cover Home revocations and the activation's end; this interval covers the calling action's pull-only authority (`assert_authority_current`, e.g. a delegation), which only asking can notice.
        monitor: { intervalMs: 100, check } });
      const clock = input.timeout_ms === undefined ? undefined
        : createExecutionLifetime({ timeout: { milliseconds: input.timeout_ms, reason: new ActionError("actions.timeout", "后台 Agent 在插件给的时限内没有答完") } });
      const waiting = clock ? AbortSignal.any([lifetime.signal, clock.signal]) : lifetime.signal;
      const assertCurrent = () => { lifetime.assertActive(); check(); };
      const beforeEffect = async () => {
        assertCurrent();
        if ("definition" in scope) await scope.caller.beforeEffect(); else await scope.caller.validate_permissions?.([permission]);
        assertCurrent(); markPluginActionChecked(scope);
      };
      try {
        const runtime = pluginAgentRuntime(home);
        if (!runtime) throw new ActionError("actions.connection_required", "此 Home 的 Agent 服务尚未接通");
        await beforeEffect(); await lifetime.wait(runtime.ready); assertCurrent();
        let report: unknown;
        const prepared = await lifetime.wait(runtime.preparePlugin(caller, reads, input.report_action === undefined ? undefined : {
          reference: { capability_id: input.report_action, provider_id: context.provider_id },
          beforeEffect, assertCurrent: () => { waiting.throwIfAborted(); assertCurrent(); },
          accept: output => { report = output; },
        })); assertCurrent();
        let workspace: AgentWorkspace;
        if (role.workspace === "none" || role.workspace === "business") {
          if (input.workspace_id !== undefined) throw new ActionError("actions.input_invalid", "此角色不接收工作区");
          workspace = { workspace: role.workspace };
        } else {
          // What names no folder runs in the default directory (SSC-17); a named read-only folder is refused when the round starts (SSC-15).
          const chosen = input.workspace_id ? prepared.workspaces.find(item => item.workspace_id === input.workspace_id) : prepared.output;
          if (!chosen?.realpath_verified) throw new ActionError("actions.forbidden", "这个项目没有授权的工作区");
          workspace = { directory: { canonical_path: chosen.canonical_path, realpath_verified: true } };
        }
        const result = await runPreparedAgent(runtime, caller, input, workspace, { ...prepared.authority, beforeStart: beforeEffect, assertBeforeStart: assertCurrent, beforeDispatch: beforeEffect, assertBeforeDispatch: assertCurrent, revocationSignal: lifetime.signal }, waiting, assertCurrent, reads || reports);
        return report === undefined ? result : { ...result, report };
      } finally { controllers.delete(controller); lifetime.dispose(); clock?.dispose(); }
    },
  });
  return { client, dispose() { active = false; for (const controller of controllers) controller.abort(new ActionError("actions.forbidden", "插件已停止")); controllers.clear(); } };
}

async function runPreparedAgent(runtime: AgentHostComposition, caller: HostPluginCaller, input: PluginAgentRunInput, workspace: AgentWorkspace,
  authority: Awaited<ReturnType<AgentHostComposition["preparePlugin"]>>["authority"], signal: AbortSignal, check: () => void, gateway: boolean): Promise<PluginAgentRunResult> {
  const adapter = runtime.agentHost.adapter(PROLOGUE_RUNTIME_ID);
  const owner = { project_id: caller.project_id!, plugin_id: caller.plugin_id, install_id: caller.install_id, actor_id: caller.actor_id, role_id: input.role_id, ...workspace };
  const effect = <T>(operation: () => Promise<T>) => adapter.withEffect ? adapter.withEffect({ beforeEffect: async () => { await authority.beforeStart?.(); }, assert_current: check }, operation) : operation();
  let handle: AgentRunHandle | undefined, completed = false;
  try {
    const session = await effect(() => runtime.agentHost.createSession(PROLOGUE_RUNTIME_ID, { ...owner, title: input.title }, authority));
    check();
    handle = await effect(() => runtime.agentHost.start(PROLOGUE_RUNTIME_ID, { ...owner, session, task: input.task, ...(gateway ? { action_gateway: true } : {}) }, authority));
    check();
    const view = await awaitAgentResult(adapter, handle, signal, check);
    check();
    completed = isTerminalAgentPhase(view.phase);
    if (view.phase !== "completed") throw new ActionError("actions.execution_failed", view.stop_reason || `Agent 以 ${view.phase} 结束`);
    const text = [...view.turns].reverse().find(turn => turn.kind === "assistant")?.text ?? "";
    // A reporting round may finish with just its tool call. Its receipt and its reply are independent.
    if (input.report_action === undefined && !text.trim()) throw new ActionError("actions.output_invalid", "Agent 没有写出正文");
    return { session, run: handle.ref, text };
  } finally {
    // Cleanup controls only the handle created above. Revocation cannot prevent stopping that run.
    if (handle && !completed) await adapter.control(handle.ref, { kind: "cancel" }).catch(error => { hostLog.warn("plugin", "agent_cancel_failed", error); });
  }
}

function awaitAgentResult(adapter: AgentRuntimeAdapter, handle: AgentRunHandle, signal: AbortSignal, check: () => void): Promise<AgentRunView> {
  return new Promise((resolve, reject) => {
    let settled = false, stop = () => {};
    const finish = (outcome: () => void) => { if (settled) return; settled = true; signal.removeEventListener("abort", abort); queueMicrotask(stop); outcome(); };
    const abort = () => finish(() => reject(signal.reason));
    signal.addEventListener("abort", abort, { once: true });
    try {
      check();
      stop = adapter.observe(handle.ref, view => {
        if (settled) return;
        try {
          check();
          if (view.phase === "awaiting-input" || view.phase === "awaiting-review") throw new ActionError("actions.execution_failed", "后台 Agent 需要人工处理，已取消本次执行");
          if (isTerminalAgentPhase(view.phase)) finish(() => resolve(view));
        } catch (error) { finish(() => reject(error)); }
      });
      if (settled) stop();
    } catch (error) { finish(() => reject(error)); }
  });
}
