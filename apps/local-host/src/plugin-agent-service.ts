import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PluginAgentClient, PluginAgentRunInput, PluginAgentRunResult, PluginInstanceRecord, PluginManifest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isTerminalAgentPhase, type AgentRunHandle, type AgentRunView, type AgentRuntimeAdapter, type AgentWorkspace } from "@molis-ai/molis-work-contracts/services/agent-host";
import { assertCapturedPluginActionCurrent, currentPluginInvocation, inPluginInstance, markPluginActionChecked, pluginActivationOpen, pluginInvocationReadOnly } from "@molis-ai/molis-work-plugin-runtime";
import type { AgentRoleDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { createExecutionLifetime } from "@molis-ai/molis-work-plugin-sdk";
import { PROLOGUE_RUNTIME_ID } from "@molis-ai/molis-work-service-agent-host";
import type { AgentHostComposition } from "./agent-host-composition.js";
import { pluginAgentRuntime, type PluginPlatformHome } from "./home-side.js";
import { hostLog } from "./host-log.js";
import { onPluginAuthorityChanged } from "./permission-host.js";
import { AGENT_RUN_PERMISSION } from "./plugin-service-permissions.js";
import { compileActionSchema } from "@molis-ai/molis-work-kernel";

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
      if (typeof input.task !== "string" || !input.task.trim() || typeof input.title !== "string" || !input.title.trim()
        || input.workspace_id !== undefined && (typeof input.workspace_id !== "string" || !input.workspace_id)
        || input.timeout_ms !== undefined && (!Number.isSafeInteger(input.timeout_ms) || input.timeout_ms <= 0)) {
        throw new ActionError("actions.input_invalid", "Agent 任务、标题、工作区或时限无效");
      }
      const reads = readsProject(role);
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
        const prepared = await lifetime.wait(runtime.preparePlugin(caller, reads)); assertCurrent();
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
        return await runPreparedAgent(runtime, caller, input, workspace, { ...prepared.authority, beforeStart: beforeEffect, assertBeforeStart: assertCurrent, beforeDispatch: beforeEffect, assertBeforeDispatch: assertCurrent, revocationSignal: lifetime.signal }, { signal: lifetime.signal, deadline: clock?.signal }, assertCurrent, reads);
      } finally { controllers.delete(controller); lifetime.dispose(); clock?.dispose(); }
    },
  });
  return { client, dispose() { active = false; for (const controller of controllers) controller.abort(new ActionError("actions.forbidden", "插件已停止")); controllers.clear(); } };
}

/**
 * Whether a round reads the project's data through the action gateway: every role that runs read-only does, with the space's default
 * (batch 113 P3a; D-23 「创建定时任务即自动授最小读权（同域默认放行，免写授权记录）」, decision 70: a task inherits what the partition has
 * enabled). It reads the project's read queries only, besides whatever folder its workspace gives it; a role that writes is given no actions.
 */
function readsProject(role: AgentRoleDeclaration): boolean {
  return role.execution === "read-only";
}

async function runPreparedAgent(runtime: AgentHostComposition, caller: HostPluginCaller, input: PluginAgentRunInput, workspace: AgentWorkspace,
  authority: Awaited<ReturnType<AgentHostComposition["preparePlugin"]>>["authority"], wait: { signal: AbortSignal; deadline?: AbortSignal },
  check: () => void, gateway: boolean): Promise<PluginAgentRunResult> {
  const adapter = runtime.agentHost.adapter(PROLOGUE_RUNTIME_ID);
  const owner = { project_id: caller.project_id!, plugin_id: caller.plugin_id, install_id: caller.install_id, actor_id: caller.actor_id, role_id: input.role_id, ...workspace };
  const effect = <T>(operation: () => Promise<T>) => adapter.withEffect ? adapter.withEffect({ beforeEffect: async () => { await authority.beforeStart?.(); }, assert_current: check }, operation) : operation();
  let handle: AgentRunHandle | undefined, completed = false;
  let value: unknown;
  if (input.output) {
    const { schema } = input.output;
    if (schema?.type !== "object") throw new ActionError("actions.input_invalid", "Agent 输出需要对象 schema");
    const validate = compileActionSchema(schema);
    authority = { ...authority, output: { schema, submit(result) {
      check();
      wait.deadline?.throwIfAborted();
      if (!validate(result)) throw new ActionError("actions.output_invalid", "Agent 提交的结果不符合 schema");
      if (value !== undefined) throw new ActionError("actions.output_invalid", "Agent 已提交本轮结果");
      value = result;
    } } };
  }
  try {
    const session = await effect(() => runtime.agentHost.createSession(PROLOGUE_RUNTIME_ID, { ...owner, title: input.title }, authority));
    check();
    // Prologue keeps the original task and supplies its round-scoped text reader when the task exceeds the inline budget.
    handle = await effect(() => runtime.agentHost.start(PROLOGUE_RUNTIME_ID, { ...owner, session, task: input.task, ...(gateway ? { action_gateway: true } : {}) }, authority));
    check();
    const view = await awaitAgentResult(adapter, handle, wait, check, () => value !== undefined);
    check();
    completed = isTerminalAgentPhase(view.phase);
    if (value === undefined && view.phase !== "completed") throw new ActionError("actions.execution_failed", view.stop_reason || `Agent 以 ${view.phase} 结束`);
    const text = [...view.turns].reverse().find(turn => turn.kind === "assistant")?.text;
    if (value === undefined && !text?.trim()) throw new ActionError("actions.output_invalid", "Agent 没有写出正文");
    return { session, run: handle.ref, text: text ?? "", ...(value === undefined ? {} : { value }) };
  } finally {
    // Cleanup controls only the handle created above. Revocation cannot prevent stopping that run.
    if (handle && !completed) await adapter.control(handle.ref, { kind: "cancel" }).catch(error => { hostLog.warn("plugin", "agent_cancel_failed", error); });
  }
}

function awaitAgentResult(adapter: AgentRuntimeAdapter, handle: AgentRunHandle, { signal, deadline }: { signal: AbortSignal; deadline?: AbortSignal },
  check: () => void, answered: () => boolean): Promise<AgentRunView> {
  return new Promise((resolve, reject) => {
    let settled = false, stop = () => {};
    const finish = (outcome: () => void) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", abort);
      deadline?.removeEventListener("abort", expire);
      queueMicrotask(stop);
      outcome();
    };
    const abort = () => finish(() => reject(signal.reason));
    const expire = () => { if (!answered()) finish(() => reject(deadline!.reason)); };
    signal.addEventListener("abort", abort, { once: true });
    deadline?.addEventListener("abort", expire, { once: true });
    try {
      check();
      if (deadline?.aborted) expire();
      if (settled) return;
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
