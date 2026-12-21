import { ActionError, type RetainedActionAuthority } from "@molis-ai/molis-work-contracts/platform/actions";
import { MODEL_FAILURE_TEXT_KEYS } from "@molis-ai/molis-work-contracts/modules/model-providers";
import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PluginAgentClient, PluginAgentRunInput, PluginAgentRunResult, PluginInstanceRecord, PluginManifest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isTerminalAgentPhase, type AgentRunHandle, type AgentRunView, type AgentRuntimeAdapter, type AgentWorkspace } from "@molis-ai/molis-work-contracts/services/agent-host";
import { assertCapturedPluginActionCurrent, currentPluginInvocation, inPluginInstance, markPluginActionChecked, pluginActivationOpen, pluginInvocationReadOnly, pluginModelErrors } from "@molis-ai/molis-work-plugin-runtime";
import { createExecutionLifetime } from "@molis-ai/molis-work-plugin-sdk";
import { PROLOGUE_RUNTIME_ID, roleWorksInFolder } from "@molis-ai/molis-work-service-agent-host";
import type { AgentHostComposition } from "./agent-host-composition.js";
import { pluginAgentRuntime, type PluginPlatformHome } from "./home-side.js";
import { hostLog } from "@molis-ai/molis-work-host-base";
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
        throw new ActionError("actions.forbidden", "Agent run requires a permitted concurrent command or background job", { text_key: "common.error.forbidden" });
      }
      const role = manifest.agent?.roles.find(item => item.role_id === input.role_id);
      if (!role) throw new ActionError("actions.forbidden", "Plugin did not declare the agent role", { text_key: "common.error.forbidden" });
      if (typeof input.task !== "string" || !input.task.trim() || typeof input.title !== "string" || !input.title.trim()
        || input.goal !== undefined && (typeof input.goal !== "string" || !input.goal.trim())
        || input.workspace_id !== undefined && (typeof input.workspace_id !== "string" || !input.workspace_id)
        || input.timeout_ms !== undefined && (!Number.isSafeInteger(input.timeout_ms) || input.timeout_ms <= 0)) {
        throw new ActionError("actions.input_invalid", "Invalid agent task, title, goal, workspace or timeout", { text_key: "common.error.invalid" });
      }
      const reports = input.report_action !== undefined;
      if (reports && (typeof input.report_action !== "string" || !input.report_action)) throw new ActionError("actions.input_invalid", "Invalid agent report action name", { text_key: "common.error.invalid" });
      const reads = role.execution === "read-only";
      if (reports && role.execution !== undefined && !reads) {
        throw new ActionError("actions.forbidden", "Agent reporting requires a read-only role", { text_key: "common.error.forbidden" });
      }
      let continuation: RetainedActionAuthority | undefined;
      let authorityScope = scope;
      const check = () => {
        caller.assertActive();
        if (!pluginActivationOpen(context)) throw new ActionError("actions.forbidden", "Plugin installation stopped or lost its grant", { text_key: "workbench.plugins.error.access-lost" });
        context.requireGrant(permission);
        const current = record();
        if (!active || !generation || !current || current.installation_generation !== generation || current.state !== "running") {
          throw new ActionError("actions.forbidden", "Plugin installation stopped or lost its grant", { text_key: "workbench.plugins.error.access-lost" });
        }
        assertCapturedPluginActionCurrent(authorityScope, context);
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
        : createExecutionLifetime({ timeout: { milliseconds: input.timeout_ms, reason: new ActionError("actions.timeout", "Background agent exceeded the plugin timeout", { text_key: "common.error.timeout" }) } });
      const assertCurrent = () => { lifetime.assertActive(); check(); };
      const beforeEffect = async () => {
        assertCurrent();
        if (continuation) await continuation();
        else if ("definition" in scope) await scope.caller.beforeEffect();
        else await scope.caller.validate_permissions?.([permission]);
        assertCurrent(); markPluginActionChecked(scope);
      };
      let retained = false;
      const cancelContinuation = () => controller.abort(continuation?.signal?.reason);
      const release = () => {
        continuation?.signal?.removeEventListener("abort", cancelContinuation);
        continuation?.dispose?.();
        controllers.delete(controller); lifetime.dispose();
      };
      try {
        const runtime = pluginAgentRuntime(home);
        if (!runtime) throw new ActionError("actions.unavailable", "Agent service is not connected", { text_key: "common.error.unavailable" });
        await beforeEffect(); await lifetime.wait(runtime.ready); assertCurrent();
        let report: unknown;
        const reported = () => report !== undefined;
        const prepared = await lifetime.wait(runtime.preparePlugin(caller, reads, input.report_action === undefined ? undefined : {
          reference: { capability_id: input.report_action, provider_id: context.provider_id },
          beforeEffect, assertCurrent: () => { if (!reported()) clock?.signal.throwIfAborted(); assertCurrent(); },
          accept: output => { report = output; },
        })); assertCurrent();
        let workspace: AgentWorkspace;
        // A role with no tool that works in a folder runs without one; any other runs in the folder it names or the default directory.
        if (!roleWorksInFolder(role)) {
          if (input.workspace_id !== undefined) throw new ActionError("actions.input_invalid", "Agent role does not accept a workspace", { text_key: "common.error.invalid" });
          workspace = {};
        } else {
          // What names no folder runs in the default directory (SSC-17); a named read-only folder is refused when the round starts (SSC-15).
          const chosen = input.workspace_id ? prepared.workspaces.find(item => item.workspace_id === input.workspace_id) : prepared.output;
          if (!chosen?.realpath_verified) throw new ActionError("actions.forbidden", "Project has no verified workspace for the agent", { text_key: "workbench.plugin-agent.error.workspace-required" });
          workspace = { directory: { canonical_path: chosen.canonical_path, realpath_verified: true } };
        }
        const result = await runPreparedAgent(runtime, caller, input, workspace, { ...prepared.authority, beforeStart: beforeEffect, assertBeforeStart: assertCurrent, beforeDispatch: beforeEffect, assertBeforeDispatch: assertCurrent, revocationSignal: lifetime.signal }, { signal: lifetime.signal, deadline: clock?.signal }, assertCurrent, reads || reports, reported,
          (adapter, handle) => {
            if ("definition" in scope && scope.caller.retainAuthority && scope.caller.current_action) {
              const source = scope.caller;
              continuation = scope.caller.retainAuthority([scope.caller.current_action]);
              // Keep the original signal and provider results. Only the handler's closing check gets its retained registration.
              authorityScope = { ...scope, caller: { ...source, assert_authority_current: continuation.assertCurrent } };
              continuation.signal?.addEventListener("abort", cancelContinuation, { once: true });
              continuation.signal?.throwIfAborted();
            }
            retainWaitingAuthority(adapter, handle, lifetime.signal, release);
            retained = true;
          });
        return result.phase === "completed" && report !== undefined ? { ...result, report } : result;
      } finally { if (!retained) release(); clock?.dispose(); }
    },
  });
  return { client, dispose() { active = false; for (const controller of controllers) controller.abort(new ActionError("actions.forbidden", "Agent plugin stopped", { text_key: "common.error.plugin-unavailable" })); controllers.clear(); } };
}

async function runPreparedAgent(runtime: AgentHostComposition, caller: HostPluginCaller, input: PluginAgentRunInput, workspace: AgentWorkspace,
  authority: Awaited<ReturnType<AgentHostComposition["preparePlugin"]>>["authority"], { signal, deadline }: { signal: AbortSignal; deadline?: AbortSignal }, check: () => void, gateway: boolean,
  reported: () => boolean, retain: (adapter: AgentRuntimeAdapter, handle: AgentRunHandle) => void): Promise<PluginAgentRunResult> {
  const adapter = runtime.agentHost.adapter(PROLOGUE_RUNTIME_ID);
  const owner = { project_id: caller.project_id!, plugin_id: caller.plugin_id, install_id: caller.install_id, actor_id: caller.actor_id, role_id: input.role_id, ...workspace };
  const effect = <T>(operation: () => Promise<T>) => adapter.withEffect ? adapter.withEffect({ beforeEffect: async () => { await authority.beforeStart?.(); }, assert_current: check }, operation) : operation();
  let handle: AgentRunHandle | undefined, cancelOnExit = true;
  try {
    const session = await effect(() => runtime.agentHost.createSession(PROLOGUE_RUNTIME_ID, { ...owner, title: input.title }, authority));
    check();
    const { goal } = input;
    if (goal !== undefined) {
      await effect(() => adapter.conversation!.setGoal(session, { description: goal }));
      check();
    }
    // Prologue keeps the full task and supplies a round-scoped reader when it exceeds the inline budget.
    handle = await effect(() => runtime.agentHost.start(PROLOGUE_RUNTIME_ID, { ...owner, session, task: input.task, ...(gateway ? { action_gateway: true } : {}) }, authority));
    check();
    let view: AgentRunView;
    do {
      view = await awaitAgentResult(adapter, handle, { signal, deadline }, check, reported);
      if (view.submitted_result) deadline = undefined;
      // Published views only identify the pending request. Its owner supplies the actual choices and revision.
      if (view.phase === "awaiting-input") view = await adapter.read(handle.ref);
    } while (view.phase !== "awaiting-input" && view.phase !== "awaiting-review" && !isTerminalAgentPhase(view.phase));
    check();
    signal.throwIfAborted();
    if (!reported()) deadline?.throwIfAborted();
    if (view.phase === "awaiting-input" || view.phase === "awaiting-review") {
      retain(adapter, handle);
      cancelOnExit = false;
      return view.phase === "awaiting-input" ? { session, run: handle.ref, phase: view.phase, questions: view.awaiting_input } : { session, run: handle.ref, phase: view.phase };
    }
    cancelOnExit = !isTerminalAgentPhase(view.phase);
    const submitted = view.submitted_result;
    const answered = submitted !== undefined || reported();
    // Keep an accepted answer when the following turn fails. Cancellation and revocation still end delivery.
    if (view.phase !== "completed" && !(view.phase === "failed" && answered)) {
      // A model call the provider failed reads as a single call's does: the Host's exits give the words and the step from the reason.
      if (view.model_failure) throw pluginModelErrors.model_failed(`Agent model call failed: ${view.model_failure}`,
        { key: MODEL_FAILURE_TEXT_KEYS[view.model_failure] }, { reason: `model_provider.${view.model_failure}` });
      throw new ActionError("actions.execution_failed", `Agent run ended in phase ${view.phase}`, { text_key: "common.error.internal" });
    }
    const text = [...view.turns].reverse().find(turn => turn.kind === "assistant")?.text ?? "";
    // A reporting round may finish with just its tool call. Its receipt and its reply are independent.
    if (input.report_action === undefined && !submitted && !text.trim()) throw new ActionError("actions.output_invalid", "Agent wrote no reply text", { text_key: "common.error.internal" });
    return { session, run: handle.ref, phase: "completed", text, ...(submitted ? { submitted_result: submitted } : {}) };
  } finally {
    // Cleanup controls only the handle created above. Revocation cannot prevent stopping that run.
    if (handle && cancelOnExit) await adapter.control(handle.ref, { kind: "cancel" }).catch(error => { hostLog.warn("plugin", "agent_cancel_failed", error); });
  }
}

/** The runtime already follows this signal. Keep its original authority live after the plugin receives the waiting receipt. */
function retainWaitingAuthority(adapter: AgentRuntimeAdapter, handle: AgentRunHandle, signal: AbortSignal, release: () => void): void {
  let stop: (() => void) | undefined;
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    signal.removeEventListener("abort", finish);
    stop?.();
    release();
  };
  signal.throwIfAborted();
  signal.addEventListener("abort", finish, { once: true });
  try {
    stop = adapter.observe(handle.ref, view => { if (isTerminalAgentPhase(view.phase)) finish(); });
    if (finished) stop(); // A terminal view may be delivered during subscription.
  }
  catch (error) { finish(); throw error; }
}

function awaitAgentResult(adapter: AgentRuntimeAdapter, handle: AgentRunHandle, { signal, deadline }: { signal: AbortSignal; deadline?: AbortSignal }, check: () => void, reported: () => boolean): Promise<AgentRunView> {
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
    const expire = () => { if (!reported()) finish(() => reject(deadline?.reason)); };
    signal.addEventListener("abort", abort, { once: true });
    deadline?.addEventListener("abort", expire, { once: true });
    try {
      signal.throwIfAborted();
      if (!reported()) deadline?.throwIfAborted();
      check();
      stop = adapter.observe(handle.ref, view => {
        if (settled) return;
        try {
          check();
          if (view.submitted_result) deadline?.removeEventListener("abort", expire);
          if (view.phase === "awaiting-input" || view.phase === "awaiting-review" || isTerminalAgentPhase(view.phase)) finish(() => resolve(view));
        } catch (error) { finish(() => reject(error)); }
      });
      if (settled) stop();
    } catch (error) { finish(() => reject(error)); }
  });
}
