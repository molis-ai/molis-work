import { ActionError, type ActionLocale, type ActionResultOwnerScope, defineErrorCodes, EFFECT_CLASSES, requireSynchronous, validActionResultLinkRef, validActionResultSummaryRef, withPluginWork, WORK_EXECUTOR_TELLINGS } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PluginActionDirectory, PluginAgentClient, PluginAgentStartInput, PluginDefinition, PluginInstanceRecord, PluginInteractionClient, PluginInteractionNextSteps, PluginInteractionStep, PluginManifest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { characterRoleActions, type CharacterRoleCatalog, type CharacterTaskSelection, parseCharacterChoiceRef } from "@molis-ai/molis-work-contracts/modules/characters";
import { AGENT_QUESTION_TYPES, AGENT_QUESTION_UNAVAILABLE_CODES, type AgentPendingQuestion } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import type { AssistantCard } from "@molis-ai/molis-work-contracts/services/assistant";
import { newCallId, withCallId } from "@molis-ai/molis-work-kernel";
import { assertCapturedPluginActionCurrent, assertPluginActionCurrent, assertPluginReadCurrent, awaitPluginEffect, createPluginBackgroundClient, currentPluginInvocation, inPluginInstance, markPluginActionChecked, outsidePluginAction, pluginActivationOpen, type PluginInstance, pluginInvocationReadOnly } from "@molis-ai/molis-work-plugin-runtime";
import { pluginTextOwner, t as uiText, textRefProblems } from "@molis-ai/molis-work-plugin-sdk/ui";
import { withDefaults } from "@molis-ai/molis-work-service-agent-host";
import type { OwnRole } from "./agent-works.js";
import { CARD_RESULT_OPEN, cardOutcomeSteps, interactionNextSteps } from "./agent-question-card.js";
import { agentQuestionView } from "./agent-question-card.js";
import { pressedByPerson } from "@molis-ai/molis-work-service-assistant";
import { assistantCardView } from "./assistant/assistant-view-html.js";
import { outlivesCall } from "./extension-host/marshal.js";
import { pluginAgentRuntime, type PluginPlatformHome } from "./home-side.js";
import { activeLocale, drawWithPluginWords, pageLocale, readText, runWithLocale, runWithPluginText, runWithRegisteredText, textScope } from "@molis-ai/molis-work-host-base";
import { existingPartitionPluginHost } from "./partition-plugin-hosts.js";
import { homePermissionServiceFor, onHomePermissionRevoked } from "./permission-host.js";
import { AGENT_RUN_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ACTIONS_DELEGATE_PERMISSION } from "./plugin-callers.js";
import { unattendedGrant } from "./plugin-unattended.js";
import { runBackgroundWorkIn } from "./product-home.js";
import { installHostUiText } from "./ui-text-provider.js";
import { DEFAULT_WEB_LOCALE, isWebLocale } from "./web-locale.js";

const permission = AGENT_RUN_PERMISSION;

const refused = {
  call: () => new ActionError("actions.forbidden", "Work for an AI starts from a permitted concurrent command or a kept job", { text_key: "common.error.forbidden" }),
  role: () => new ActionError("actions.forbidden", "Plugin did not declare the agent role", { text_key: "common.error.forbidden" }),
  input: (field: string, must: string) => new ActionError("actions.input_invalid", `${field} must be ${must}`, { text_key: "common.error.invalid" }),
  report: () => new ActionError("actions.forbidden", "Agent reporting requires a read-only role of the plugin's own", { text_key: "common.error.forbidden" }),
  lost: () => new ActionError("actions.forbidden", "Plugin installation stopped or lost its grant", { text_key: "workbench.plugins.error.access-lost" }),
  // Another's AI would do for this plugin all the person's own may: only the person has it do so (C-11).
  person: () => new ActionError("actions.person_required", "Only the person has work done outside the plugin", { text_key: "common.error.forbidden" }),
  unserved: () => new ActionError("actions.unavailable", "Agent service is not connected", { text_key: "common.error.unavailable" }),
};
const wordy = (value: unknown): value is string => typeof value === "string" && !!value.trim();
/** What a plugin asked for, or which field of it is not what it must be. */
function checkedWork(given: PluginAgentStartInput): PluginAgentStartInput {
  const input = structuredClone(given), { request_id, title, task, goal, workspace_id, report_action, materials = [], caller_tells = [], role } = input;
  if (!wordy(request_id) || request_id.length > 200) throw refused.input("request_id", "text of 1 to 200 characters");
  for (const [field, value] of Object.entries({ title, task })) if (!wordy(value)) throw refused.input(field, "text, and not empty");
  for (const [field, value] of Object.entries({ goal, workspace_id, report_action })) if (value !== undefined && !wordy(value)) throw refused.input(field, "text and not empty, or left out");
  if (!Array.isArray(materials) || !materials.every(item => typeof item?.title === "string" && typeof item.text === "string")) throw refused.input("materials", "a list of { title, text }");
  if (!Array.isArray(caller_tells) || !caller_tells.every(one => WORK_EXECUTOR_TELLINGS.includes(one))) throw refused.input("caller_tells", `a list of ${WORK_EXECUTOR_TELLINGS.join(", ")}`);
  if (role !== undefined && !wordy(role) && (role as { kind?: unknown } | null)?.kind !== "assistant" && !parseCharacterChoiceRef(role)) throw refused.input("role", "the id of a role of the plugin's own, or a role from the role list");
  return input;
}

/**
 * `services.agents` of one activation: who may have what done. The work itself is the Home's (`agent-works.ts`), and goes on without the call that
 * asked for it. Until it is under way that call counts at every step: cancelled or withdrawn, nothing is left running.
 */
export function pluginAgentsFor(home: PluginPlatformHome | null | undefined, manifest: PluginManifest, context: PluginStartContext,
  caller: HostPluginCaller, record: () => PluginInstanceRecord | null, directory: () => PluginActionDirectory | undefined) {
  const { project_id, plugin_id } = caller;
  if (!home || !project_id) return undefined;
  const generation = record()?.installation_generation, whose = { plugin_id, project_id };
  let active = true;
  /** The installation is the one that asked, runs, and holds this now. */
  const holds = (...permissions: readonly string[]) => {
    caller.assertActive();
    if (!pluginActivationOpen(context)) throw refused.lost();
    for (const one of permissions) context.requireGrant(one);
    const current = record();
    if (!active || !generation || !current || current.installation_generation !== generation || current.state !== "running") throw refused.lost();
  };
  const named = (id: unknown) => { const asked = typeof id === "object" && id && (id as { request_id?: unknown }).request_id; return typeof asked === "string" ? { request_id: asked } : String(id); };
  const works = () => { const runtime = pluginAgentRuntime(home); if (!runtime) throw refused.unserved(); return runtime.works; };
  const client = Object.freeze<PluginAgentClient>({
    async start(given, control) {
      const input = checkedWork(given), scope = currentPluginInvocation();
      if (!scope || !inPluginInstance(scope, context) || scope.caller.project_id !== project_id || pluginInvocationReadOnly(scope)
        || "definition" in scope && (scope.definition.operation !== "command" || scope.definition.action.scheduling !== "concurrent")) throw refused.call();
      const { role: named, report_action, title, task, goal, request_id, workspace_id, materials = [], caller_tells = [] } = input;
      const own = typeof named === "string" ? named : named?.kind === "plugin" && named.plugin_id === plugin_id ? named.role_id : undefined;
      const role = own === undefined ? undefined : manifest.agent && withDefaults(manifest.agent).roles.find(item => item.role_id === own);
      if (own !== undefined && !role) throw refused.role();
      // A role of the plugin's own spends for whoever calls the action, so that lists it. What leaves the plugin is the person's to press, or goes to the
      // plugin their card named for work with nobody there (S-unattended-work).
      const work = own === undefined && scope.caller.principal.kind === "workflow" && !scope.caller.judgment_use ? scope.caller.principal.workflow_id : undefined, to = typeof named === "object" && named.kind === "plugin" ? named.plugin_id : undefined;
      const let_go = () => work !== undefined && to !== undefined && unattendedGrant(homePermissionServiceFor(home.directory), project_id, plugin_id, work)?.coverage.hands?.some(one => one.plugin_id === to) === true;
      if (own !== undefined ? "definition" in scope && !scope.definition.action.permissions.includes(permission) : !pressedByPerson(scope.caller) && !let_go()) throw own === undefined ? refused.person() : refused.call();
      const needs = own === undefined ? [permission, ACTIONS_DELEGATE_PERMISSION] : [permission], signals = [scope.signal, control?.signal].filter(signal => signal !== undefined), signal = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
      const assertCurrent = () => { signal?.throwIfAborted(); holds(...needs); if (work !== undefined && !let_go()) throw refused.person(); assertCapturedPluginActionCurrent(scope, context); requireSynchronous(control?.assert_authority_current?.(), "Final authority check must be synchronous"); };
      const beforeEffect = async () => {
        assertCurrent();
        if ("definition" in scope) await scope.caller.beforeEffect(); else await scope.caller.validate_permissions?.([permission]);
        await control?.beforeEffect();
        assertCurrent(); markPluginActionChecked(scope);
      };
      assertCurrent();
      const pieces_of_work = control?.work ? withPluginWork(scope.caller.pieces_of_work, plugin_id, control.work) : scope.caller.pieces_of_work;
      return works().start(caller, { request_id, title, task, goal, workspace_id, materials, caller_tells, ...(pieces_of_work?.length ? { pieces_of_work } : {}), asked_in: scope.caller.runtime_session_id, work,
        by: role ? ownRole(role) : { ...(named === undefined ? {} : { role: named as CharacterTaskSelection }) } }, { beforeEffect, assertCurrent, signal });

      function ownRole(role: OwnRole["own"]): OwnRole {
        // Only a role that says it is read-only is given the project to read. One that says nothing of its execution only reads too, and is given nothing.
        const said = manifest.agent!.roles.find(item => item.role_id === role.role_id)!.execution, round = said === undefined ? { reads: false } : said === "read-only" ? { reads: true } : {};
        if (report_action === undefined) return { own: role, round };
        if (!("reads" in round)) throw refused.report();
        // It reports to this installation, for as long as that may have the work done, long after the call that asked has answered.
        const stands = () => outsidePluginAction(() => holds(permission));
        return { own: role, round, report: { reference: { capability_id: report_action, provider_id: context.provider_id }, beforeEffect: async () => stands(), assertCurrent: stands } };
      }
    },
    async roles() {
      holds(permission, ACTIONS_DELEGATE_PERMISSION); assertPluginReadCurrent(context);
      const reach = directory();
      if (!reach) throw refused.unserved();
      // As whoever called: the plugin tells nobody of a role they may not read themselves (C-11).
      return works().roles(whose, () => reach.invoke<CharacterRoleCatalog>(characterRoleActions.list, {}));
    },
    async read(id, change) {
      holds(); assertPluginReadCurrent(context);
      if (!change) return works().read(whose, named(id));
      const signals = [currentPluginInvocation()?.signal, change.signal].filter(signal => signal !== undefined);
      const at = await works().readAfter(whose, named(id), change.after, signals.length ? AbortSignal.any(signals) : undefined);
      holds(); assertPluginReadCurrent(context);
      return at;
    },
    async stop(id, also) {
      await awaitPluginEffect(); assertPluginActionCurrent(context); holds();
      // What the person does there themselves ends at their own press alone.
      if (also && !pressedByPerson(currentPluginInvocation()!.caller)) throw refused.person();
      await works().stop(whose, named(id), { beforeEffect: async () => { await awaitPluginEffect(); }, assertCurrent: () => { holds(); assertPluginActionCurrent(context); } }, also && { theirs: true });
    },
  });
  return { client, dispose() { active = false; } };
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
const WORKBENCH_ONLY_SCOPE: ActionResultOwnerScope = Object.freeze({ owner: "workbench" });

function trustedInteractionScope(
  owner?: ActionResultOwnerScope | Pick<PluginManifest, "plugin_uuid" | "ui">,
): ActionResultOwnerScope {
  if (!owner) return WORKBENCH_ONLY_SCOPE;
  if ("plugin_uuid" in owner) {
    const words = pluginTextOwner(owner);
    return Object.freeze({ owner: words.owner, prefix: words.prefix });
  }
  return Object.freeze({
    owner: owner.owner ?? "workbench",
    ...(owner.prefix ? { prefix: owner.prefix } : {}),
  });
}

const presentationOf = (value: unknown, scope: ActionResultOwnerScope) => { const item = fieldsOf(value); if (!item || !text(item.summary)) return false;
  if (item.summary_text !== undefined && !validActionResultSummaryRef(item.summary_text, scope)) return false;
  if (item.title !== undefined && !text(item.title) || item.text !== undefined && !text(item.text)) return false;
  if (item.link === undefined) return true; const link = fieldsOf(item.link);
  return !!link && text(link.label) && (link.label_text === undefined || validActionResultLinkRef(link.label_text, scope)) && text(link.href); };
const originOf = (value: unknown) => { if (value === undefined) return true; const item = fieldsOf(value); return !!item && text(item.surface) && (item.title === undefined || text(item.title)); };
const sourceObjectOf = (value: unknown) => { if (value === undefined) return true; const item = fieldsOf(value); return !!item && text(item.kind) && text(item.id)
  && (item.version === undefined || item.version === null || text(item.version) || number(item.version)) && (item.title === undefined || text(item.title)); };
/**
 * A card's outcome as a plugin hands it over: its own words as they came, an allowlisted or same-owner action-result
 * summary ref (`validActionResultSummaryRef`), or one of the platform's shared words the SDK's card rules write (`common.*`).
 * Never another owner's key: a plugin does not show its words as another's.
 */
const outcomeOf = (value: unknown, scope: ActionResultOwnerScope) => { if (value === undefined) return true; const item = fieldsOf(value); return !!item && textRefProblems(item, { owned: true }).length === 0
  && (item.literal !== undefined || validActionResultSummaryRef(item, scope) || item.owner === "workbench" && text(item.key) && (item.key as string).startsWith("common.")); };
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
function card(value: unknown, scope: ActionResultOwnerScope): AssistantCard {
  const given = fieldsOf(value);
  if (!given || !text(given.card_id) || !text(given.title) || !text(given.summary) || !text(given.provider) || !text(given.capability_title)
    || !CARD_STATUSES.has(given.status) || !EFFECTS.has(given.effect) || !Array.isArray(given.fields) || !given.fields.every(cardFieldOf)
    || !Array.isArray(given.missing) || !given.missing.every(missingOf) || (given.presentation !== undefined && !presentationOf(given.presentation, scope))
    || !originOf(given.from) || !sourceObjectOf(given.source_object) || !outcomeOf(given.outcome, scope))
    throw interactionErrors.plugin_interaction_invalid("Invalid plugin action card or nested field", { key: "common.error.invalid" });
  return value as AssistantCard;
}
function steps(value: unknown, scope: ActionResultOwnerScope): PluginInteractionNextSteps {
  const given = fieldsOf(value), followUps = given?.follow_ups;
  if (!given || !Array.isArray(given.questions) || !Array.isArray(given.cards) || (given.finished !== undefined && typeof given.finished !== "boolean")
    || (followUps !== undefined && !(Array.isArray(followUps) && followUps.every(step => { const item = fieldsOf(step); return item && text(item.id) && text(item.label) && text(item.source); }))))
    throw interactionErrors.plugin_interaction_invalid("Invalid plugin next steps or follow-up", { key: "common.error.invalid" });
  return { questions: given.questions.map(question), cards: given.cards.map(entry => card(entry, scope)), finished: given.finished === true,
    ...(Array.isArray(followUps) ? { follow_ups: followUps as PluginInteractionStep[] } : {}) };
}

/**
 * Resolve the labels in the caller's language or, for a route, in the requesting page's language. A call no page made has the language of
 * the work it belongs to, when that has one.
 */
function inCallLanguage<T>(prepare: () => T, ownerId?: string): Promise<T> {
  const scope = currentPluginInvocation(), locale = (scope ? scope.caller.locale : pageLocale()) ?? activeLocale();
  const { activation, registered } = textScope();
  const run = () => {
    if (registered && (!ownerId || registered.owner === ownerId)) return runWithRegisteredText(registered, prepare);
    if (activation) return runWithPluginText(activation, prepare);
    return ownerId && ownerId !== "workbench" ? drawWithPluginWords(ownerId, prepare) : prepare();
  };
  return Promise.resolve().then(() => {
    installHostUiText();
    return runWithLocale(isWebLocale(locale) ? locale : DEFAULT_WEB_LOCALE, run);
  });
}

/**
 * `services.interaction` (PG-062): the question card, the action card and the next-step row a plugin's own page shows for an
 * Agent's round, using the same labels and controls as the Assistant (specs/ai-interaction-experience A1, H2, AC-25). It reads only what the plugin
 * passes and writes nothing, so every activation gets it without a permission (S-56). Always bound to the activation's own trusted
 * owner scope (never trusting card payload fields); un-scoped callers fail closed to allowlisted workbench keys only.
 */
export function pluginInteractionFor(
  owner?: ActionResultOwnerScope | Pick<PluginManifest, "plugin_uuid" | "ui">,
): PluginInteractionClient {
  const scope = trustedInteractionScope(owner);
  return Object.freeze<PluginInteractionClient>({
    question: (value, options) => inCallLanguage(() => agentQuestionView(question(value), readText, undefined, undefined, options?.reask === true), scope.owner),
    card: (value, options) => inCallLanguage(() => assistantCardView(card(value, scope), readText, undefined, options?.redo === true), scope.owner),
    nextSteps: value => inCallLanguage(() => {
      const input = steps(value, scope);
      // Once the round is over, the result of its card that ran last, pressed by the selector its page keeps the card under.
      const ran = input.finished ? cardOutcomeSteps(input.cards, "", readText, item => `[data-card=${JSON.stringify(item.card_id)}] [data-ix-press=${JSON.stringify(CARD_RESULT_OPEN)}]`) : [];
      const all = interactionNextSteps(input.questions, input.cards, [], [...ran, ...(input.follow_ups ?? [])], readText);
      return { steps: all, label: uiText.text("workbench.plugin-interaction.next") };
    }, scope.owner),
  });
}

/** Fail-closed workbench-only interaction client for platform/un-scoped callers (accepts only allowlisted workbench/common keys). */
export const pluginInteraction: PluginInteractionClient = pluginInteractionFor(WORKBENCH_ONLY_SCOPE);
