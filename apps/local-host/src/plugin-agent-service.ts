import { MODEL_FAILURE_TEXT_KEYS } from "@molis-ai/molis-work-contracts/services/models";
import { ActionError, type ActionLocale, defineErrorCodes, EFFECT_CLASSES, type RetainedActionAuthority, validActionResultSummaryRef } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PluginAgentClient, PluginAgentRunInput, PluginAgentRunResult, PluginDefinition, PluginInstanceRecord, PluginInteractionClient, PluginInteractionNextSteps, PluginInteractionStep, PluginManifest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { type AgentRunHandle, type AgentRuntimeAdapter, type AgentRunView, type AgentWorkspace, isTerminalAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import { AGENT_QUESTION_TYPES, AGENT_QUESTION_UNAVAILABLE_CODES, type AgentPendingQuestion } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import type { AssistantCard } from "@molis-ai/molis-work-contracts/services/assistant";
import { newCallId, withCallId } from "@molis-ai/molis-work-kernel";
import { assertCapturedPluginActionCurrent, createPluginBackgroundClient, currentPluginInvocation, inPluginInstance, markPluginActionChecked, pluginActivationOpen, type PluginInstance, pluginInvocationReadOnly, pluginModelErrors } from "@molis-ai/molis-work-plugin-runtime";
import { createExecutionLifetime } from "@molis-ai/molis-work-plugin-sdk";
import { t as uiText, textRefProblems } from "@molis-ai/molis-work-plugin-sdk/ui";
import { PROLOGUE_RUNTIME_ID, roleWorksInFolder, withDefaults } from "@molis-ai/molis-work-service-agent-host";
import type { AgentHostComposition } from "./agent-host-composition.js";
import { CARD_RESULT_OPEN, cardOutcomeSteps, interactionNextSteps } from "./agent-question-card.js";
import { agentQuestionView } from "./agent-question-card.js";
import { assistantCardView } from "./assistant/assistant-view-html.js";
import { outlivesCall } from "./extension-host/marshal.js";
import { pluginAgentRuntime, type PluginPlatformHome } from "./home-side.js";
import { hostLog, pageLocale, readText, runWithLocale } from "@molis-ai/molis-work-host-base";
import { existingPartitionPluginHost } from "./partition-plugin-hosts.js";
import { onHomePermissionRevoked, onPluginAuthorityChanged } from "./permission-host.js";
import { AGENT_RUN_PERMISSION } from "./plugin-callers.js";
import { runBackgroundWorkIn } from "./product-home.js";
import { installHostUiText } from "./ui-text-provider.js";
import { isWebLocale } from "./web-locale.js";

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
        || "definition" in scope && (scope.definition.operation !== "command" || scope.definition.action.scheduling !== "concurrent" || !scope.definition.action.permissions.includes(permission))) {
        throw new ActionError("actions.forbidden", "Agent run requires a permitted concurrent command or background job", { text_key: "common.error.forbidden" });
      }
      const role = manifest.agent && withDefaults(manifest.agent).roles.find(item => item.role_id === input.role_id);
      if (!role) throw new ActionError("actions.forbidden", "Plugin did not declare the agent role", { text_key: "common.error.forbidden" });
      if (typeof input.task !== "string" || !input.task.trim() || typeof input.title !== "string" || !input.title.trim()
        || input.goal !== undefined && (typeof input.goal !== "string" || !input.goal.trim())
        || input.workspace_id !== undefined && (typeof input.workspace_id !== "string" || !input.workspace_id)
        || input.timeout_ms !== undefined && (!Number.isSafeInteger(input.timeout_ms) || input.timeout_ms <= 0)) {
        throw new ActionError("actions.input_invalid", "Invalid agent task, title, goal, workspace or timeout", { text_key: "common.error.invalid" });
      }
      const reports = input.report_action !== undefined;
      if (reports && (typeof input.report_action !== "string" || !input.report_action)) throw new ActionError("actions.input_invalid", "Invalid agent report action name", { text_key: "common.error.invalid" });
      // Only a role that says it is read-only is given the project to read. One that says nothing of its execution only reads too, and is given nothing.
      const said = manifest.agent!.roles.find(item => item.role_id === role.role_id)!.execution, reads = said === "read-only";
      if (reports && said !== undefined && !reads) {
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
        const result = await runPreparedAgent(runtime, caller, input, workspace, { ...prepared.authority, one_call: true, beforeStart: beforeEffect, assertBeforeStart: assertCurrent, beforeDispatch: beforeEffect, assertBeforeDispatch: assertCurrent, revocationSignal: lifetime.signal }, { signal: lifetime.signal, deadline: clock?.signal }, assertCurrent, reads || reports, reported,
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
      await effect(() => adapter.conversation!.setGoal(session, { description: goal }, withDefaults(authority.manifest).conversation.done));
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

/**
 * Definitions that declare a background command or an activation's jobs; only they get `services.background`, whether the plugin is the Host's
 * own build or an installed code package in the ExtensionHost (S-67, PG-017 P3, PG-038).
 */
export function hasPluginBackground(definition: PluginDefinition): boolean {
  return !!definition.manifest.actions?.some(action => action.action.background_job) || !!definition.manifest.background?.jobs.length;
}

/** What the executor says about the activation its jobs run in (PG-038): who it acts as, its project, how to read its record again. */
interface PluginJobGate {
  readonly actor_id: string;
  readonly home?: string;
  /** The Runtime's original context, if the executor decorated it with a Host grant check. */
  readonly activation?: PluginInstance;
  /** A project instance's project; none for a Home instance. */
  readonly project_id?: string;
  /** Reads the installation's record from the Runtime's repository; absent when the Host cannot, and then no job runs. */
  readonly record?: () => PluginInstanceRecord | null;
}

export function pluginBackgroundFor(definition: PluginDefinition, context: PluginStartContext, assertActive: () => void, jobs: PluginJobGate) {
  // A plugin with an Agent goes on with its sessions as a job of its activation (`runJob`), whether or not its own code keeps any.
  if (!hasPluginBackground(definition) && !definition.manifest.agent) return undefined;
  const declarations = definition.manifest.background?.jobs ?? [];
  const home = jobs.home;
  const withLocale = home ? <T>(run: (locale: ActionLocale) => T) => runBackgroundWorkIn(home, run) : undefined;
  const subscribeGrantChanges = home ? (check: () => void) => onHomePermissionRevoked(home, check) : undefined;
  const background = createPluginBackgroundClient({ install_id: context.install_id, installation_generation: context.installation_generation, assertActive, requireGrant: permission => context.requireGrant(permission),
    installationPermissions: definition.manifest.permissions.map(row => row.permission), withLocale, subscribeGrantChanges,
    ...(declarations.length || definition.manifest.agent ? { jobs: { declarations, activation: jobs.activation ?? context, actor_id: jobs.actor_id, plugin_uuid: definition.manifest.plugin_uuid, ...(jobs.project_id ? { project_id: jobs.project_id } : {}),
      assertInstallationCurrent: installationCheck(jobs.record),
      subscribe: subscribeGrantChanges,
      enabling: () => jobs.project_id ? existingPartitionPluginHost(home)?.enabling(definition.manifest.plugin_uuid, jobs.project_id) : undefined,
      // Each job is an operation of its own: the call records name it, never the call that kept it.
      operation: run => withCallId(newCallId(), () => withLocale ? withLocale(run) : run()) } } : {}) });
  // A run and a kept job are the activation's, not the call's that made them: a plugin in the ExtensionHost cancels them from a later call.
  const { start, keep } = background.client;
  return { ...background, client: Object.freeze({
    async start<T>(...args: Parameters<typeof start<T>>) { const run = await start<T>(...args); return outlivesCall(run, run.result); },
    keep(...args: Parameters<typeof keep>) { const kept = keep(...args); return outlivesCall(kept, kept.done); },
  }) };
}

/**
 * The states that say the installation itself is gone. Not `disabled` or `installed`: the Runtime starts from those and saves the
 * record running only once `start()` returned, so a job kept there would be refused; whether the activation was stopped since is
 * the live activation's answer (`assertActive`).
 */
const GONE: ReadonlySet<PluginInstanceRecord["state"]> = new Set(["uninstalled", "quarantined"]);

/**
 * A job's check of the installation's record, read again each time: the same installation and generation as when the activation
 * opened (read while it starts), not uninstalled or quarantined; its permissions are `requireGrant`'s. Without a reader nothing is trusted
 * and every check refuses.
 */
function installationCheck(read: (() => PluginInstanceRecord | null) | undefined) {
  const generation = read?.()?.installation_generation;
  return () => {
    const current = read?.();
    if (!current || generation === undefined || current.installation_generation !== generation || GONE.has(current.state)) {
      throw new ActionError("actions.forbidden", "Background job installation changed or was removed", { text_key: "workbench.plugins.error.installation-changed" });
    }
  };
}

const interactionErrors = defineErrorCodes("host", { plugin_interaction_invalid: "invalid" });

const CARD_STATUSES = new Set<unknown>(["ready", "needs-input", "running", "done", "failed", "unknown", "stale", "dismissed"]);
const EFFECTS = new Set<unknown>(EFFECT_CLASSES);
const CARD_INPUTS = new Set<unknown>(["date", "datetime"]);
const QUESTION_TYPES = new Set<unknown>(AGENT_QUESTION_TYPES);
const fieldsOf = (value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const text = (value: unknown) => typeof value === "string";
const number = (value: unknown) => typeof value === "number" && Number.isFinite(value);
const optionalText = (item: Record<string, unknown>, keys: readonly string[]) => keys.every(key => item[key] === undefined || text(item[key]));
const optionalBoolean = (item: Record<string, unknown>, keys: readonly string[]) => keys.every(key => item[key] === undefined || typeof item[key] === "boolean");
const optionalNumber = (item: Record<string, unknown>, keys: readonly string[]) => keys.every(key => item[key] === undefined || number(item[key]));
const choice = (value: unknown) => { const item = fieldsOf(value); return !!item && text(item.value) && text(item.label); };
const cardFieldOf = (value: unknown) => { const item = fieldsOf(value); return !!item && text(item.key) && text(item.label) && text(item.value) && typeof item.editable === "boolean"
  && (item.raw === undefined || text(item.raw)) && (item.options === undefined || Array.isArray(item.options) && item.options.every(choice)) && (item.input === undefined || CARD_INPUTS.has(item.input)); };
const missingOf = (value: unknown) => { const item = fieldsOf(value); return !!item && text(item.field) && text(item.question); };
const presentationOf = (value: unknown) => { const item = fieldsOf(value); if (!item || !text(item.summary)) return false;
  if (item.summary_text !== undefined && !validActionResultSummaryRef(item.summary_text)) return false;
  if (item.title !== undefined && !text(item.title) || item.text !== undefined && !text(item.text)) return false;
  if (item.link === undefined) return true; const link = fieldsOf(item.link); return !!link && text(link.label) && text(link.href); };
const originOf = (value: unknown) => { if (value === undefined) return true; const item = fieldsOf(value); return !!item && text(item.surface) && (item.title === undefined || text(item.title)); };
const sourceObjectOf = (value: unknown) => { if (value === undefined) return true; const item = fieldsOf(value); return !!item && text(item.kind) && text(item.id)
  && (item.version === undefined || item.version === null || text(item.version) || number(item.version)) && (item.title === undefined || text(item.title)); };
/**
 * A card's outcome as a plugin hands it over: its own words as they came, or one of the platform's shared words the SDK's card rules
 * write (`common.*`). Never another owner's key: a plugin does not show its words as another's.
 */
const outcomeOf = (value: unknown) => { if (value === undefined) return true; const item = fieldsOf(value); return !!item && textRefProblems(item, { owned: true }).length === 0
  && (item.literal !== undefined || item.owner === "workbench" && text(item.key) && (item.key as string).startsWith("common.")); };
const questionDefaultOf = (value: unknown) => value === undefined || text(value) || number(value) || Array.isArray(value) && value.every(number);
const agentOptionOf = (value: unknown) => { const item = fieldsOf(value); return !!item && number(item.index) && text(item.label)
  && (item.description === undefined || text(item.description)) && (item.recommended === undefined || typeof item.recommended === "boolean"); };
const agentQuestionOf = (value: unknown) => { const item = fieldsOf(value); return !!item && number(item.index) && text(item.prompt) && QUESTION_TYPES.has(item.type)
  && typeof item.required === "boolean" && Array.isArray(item.options) && item.options.every(agentOptionOf) && typeof item.multiple === "boolean" && typeof item.allow_other === "boolean"
  && optionalText(item, ["id", "help", "unit"]) && optionalBoolean(item, ["multiline", "integer"]) && optionalNumber(item, ["max_count"])
  && questionDefaultOf(item.default) && (item.min === undefined || text(item.min) || number(item.min)) && (item.max === undefined || text(item.max) || number(item.max))
  && (item.ref_kinds === undefined || Array.isArray(item.ref_kinds) && item.ref_kinds.every(text)); };

/**
 * Validate fields and nested values before preparing the view. The status and effect of a card select its controls.
 * The SDK escapes the display text when the plugin renders the view.
 */
function question(value: unknown): AgentPendingQuestion {
  const given = fieldsOf(value);
  if (!given || !text(given.pending_id) || !text(given.kind) || !text(given.prompt) || !Array.isArray(given.options) || !given.options.every(choice)
    || typeof given.allows_free_text !== "boolean" || !optionalNumber(given, ["pending_revision", "sequence"]) || !optionalBoolean(given, ["answerable"])
    || (given.parked !== undefined && given.parked !== true) || !optionalText(given, ["unavailable_reason"])
    || (given.unavailable_code !== undefined && !AGENT_QUESTION_UNAVAILABLE_CODES.some(code => code === given.unavailable_code))
    || (given.questions !== undefined && !(Array.isArray(given.questions) && given.questions.every(agentQuestionOf))))
    throw interactionErrors.plugin_interaction_invalid("Invalid plugin question card or nested question", { key: "common.error.invalid" });
  return value as AgentPendingQuestion;
}
function card(value: unknown): AssistantCard {
  const given = fieldsOf(value);
  if (!given || !text(given.card_id) || !text(given.title) || !text(given.summary) || !text(given.provider) || !text(given.capability_title)
    || !CARD_STATUSES.has(given.status) || !EFFECTS.has(given.effect) || !Array.isArray(given.fields) || !given.fields.every(cardFieldOf)
    || !Array.isArray(given.missing) || !given.missing.every(missingOf) || (given.presentation !== undefined && !presentationOf(given.presentation))
    || !originOf(given.from) || !sourceObjectOf(given.source_object) || !outcomeOf(given.outcome))
    throw interactionErrors.plugin_interaction_invalid("Invalid plugin action card or nested field", { key: "common.error.invalid" });
  return value as AssistantCard;
}
function steps(value: unknown): PluginInteractionNextSteps {
  const given = fieldsOf(value), followUps = given?.follow_ups;
  if (!given || !Array.isArray(given.questions) || !Array.isArray(given.cards) || (given.finished !== undefined && typeof given.finished !== "boolean")
    || (followUps !== undefined && !(Array.isArray(followUps) && followUps.every(step => { const item = fieldsOf(step); return item && text(item.id) && text(item.label) && text(item.source); }))))
    throw interactionErrors.plugin_interaction_invalid("Invalid plugin next steps or follow-up", { key: "common.error.invalid" });
  return { questions: given.questions.map(question), cards: given.cards.map(card), finished: given.finished === true,
    ...(Array.isArray(followUps) ? { follow_ups: followUps as PluginInteractionStep[] } : {}) };
}

/**
 * Resolve the labels in the caller's language or, for a route, in the requesting page's language.
 */
function inCallLanguage<T>(prepare: () => T): Promise<T> {
  const scope = currentPluginInvocation(), locale = scope ? scope.caller.locale : pageLocale();
  return Promise.resolve().then(() => {
    installHostUiText();
    return runWithLocale(locale !== undefined && isWebLocale(locale) ? locale : "zh", prepare);
  });
}

/**
 * `services.interaction` (PG-062): the question card, the action card and the next-step row a plugin's own page shows for an
 * Agent's round, using the same labels and controls as the Assistant (specs/ai-interaction-experience A1, H2, AC-25). It reads only what the plugin
 * passes and writes nothing, so every activation gets it without a permission (S-56). One frozen object, shared by every activation.
 */
export const pluginInteraction = Object.freeze<PluginInteractionClient>({
  question: (value, options) => inCallLanguage(() => agentQuestionView(question(value), readText, undefined, undefined, options?.reask === true)),
  card: (value, options) => inCallLanguage(() => assistantCardView(card(value), readText, undefined, options?.redo === true)),
  nextSteps: value => inCallLanguage(() => {
    const input = steps(value);
    // Once the round is over, the result of its card that ran last, pressed by the selector its page keeps the card under.
    const ran = input.finished ? cardOutcomeSteps(input.cards, "", readText, item => `[data-card=${JSON.stringify(item.card_id)}] [data-ix-press=${JSON.stringify(CARD_RESULT_OPEN)}]`) : [];
    const all = interactionNextSteps(input.questions, input.cards, [], [...ran, ...(input.follow_ups ?? [])], readText);
    return { steps: all, label: uiText.text("workbench.plugin-interaction.next") };
  }),
});
