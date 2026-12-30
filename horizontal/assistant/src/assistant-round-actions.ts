import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PluginInstanceRecord, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { skillSelectionKey } from "@molis-ai/molis-work-plugin-sdk/skill-ref";
import { workReference, workPartition } from "./assistant-service-shared.js";
import { ARRANGEMENT_SESSION } from "@molis-ai/molis-work-contracts/services/arrangement";
import { actionCancelledBeforeDispatch, boundReferenceKinds, namedSkills, onRoundStopped, type AgentStartAuthority, type ReferenceKindProblem, projectReferenceKinds } from "@molis-ai/molis-work-service-agent-host";
import type { AgentActionOffer, AgentOfferCard, AgentActionStep, AgentDelegation, AgentDelivery, AgentMemoryTools, AgentActionReviewAuthority, AgentDelegationTargetOwner, AgentMcpToolFacts } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { SkillRef, SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { PLUGIN_CONNECTIONS_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import { SKILLS_PROVIDER_ID, skillCatalogActions, type SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import { MEMORY_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/memory";
import { actionResultKind, isIrreversible, CONNECTOR_ACCOUNTS_LIST_CAPABILITY_ID, requireSynchronous, type ActionCallContext, type ActionReference, type ActionView, type RetainedActionAuthority, LOCAL_PERSON_ACTOR_ID, ActionError, type ActionProvider, isSubjectReader, type ActionClient, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, type PermissionScope, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { assertActionInput, currentCallId, newCallId } from "@molis-ai/molis-work-kernel";
import { actionKey, directEligible } from "./change-undos.js";
import { ASSISTANT_AGENT, ASSISTANT_PROMPTS } from "./assistant-agent.js";
import type { StoredWork } from "./assistant-store.js";
import { hostLog, requestDateTimeLocale } from "@molis-ai/molis-work-host-base";
import { handedOver, declaredAndHeld } from "@molis-ai/molis-work-service-permissions";
import type { UiLanguageTag } from "@molis-ai/molis-work-contracts/platform/ui";
import { assistantErrors } from "./assistant-errors.js";
import { acceptanceSubjectOf } from "./assistant-line-actions.js";
import type { PluginContextReader } from "@molis-ai/molis-work-contracts/platform/plugin-context";
import type { assistantWorkConnections } from "./assistant-work-connections.js";
import { isPresentationValuesAction } from "@molis-ai/molis-work-contracts/platform/presentation";
import { extractActionDelegation, isExactAction, actionReferenceOf } from "@molis-ai/molis-work-plugin-sdk";
import { listArg, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { AssistantContribution } from "@molis-ai/molis-work-contracts/services/assistant";

const SKILL_LIST = { capability_id: skillCatalogActions.list.capability_id, provider_id: SKILLS_PROVIDER_ID };

/** The Assistant acts for the local person; its calls are audited as the Assistant's, and its policy state lives in UnifiedPermissionService. */
const ASSISTANT_ACTOR = LOCAL_PERSON_ACTOR_ID;

function publishResult(publish: () => void, assertCurrent: () => void, capabilityId: string): void {
  try { assertCurrent(); } catch { return; }
  // A projection failure must not turn a committed operation into a retry.
  try { publish(); } catch (error) { hostLog.warn("assistant", "relation_unrecorded", error, { step: "command", capability_id: capabilityId }); }
}

function observeUnsettledCommand(view: ActionView | undefined, call: Promise<unknown>, signal: AbortSignal | undefined,
  unsettled: ((view: Omit<ActionView, "availability">, call: Promise<unknown>, step?: AgentActionStep) => void) | undefined, step?: AgentActionStep): void {
  if (!view || view.operation !== "command" || !unsettled || !signal || signal.aborted) return;
  const left = () => unsettled(view, call, step);
  signal.addEventListener("abort", left, { once: true });
  call.then(() => signal.removeEventListener("abort", left), () => signal.removeEventListener("abort", left));
}



/**
 * What comes of a conversation a plugin opened goes to it, so what is the person's own is read there only while that plugin declares and holds
 * it (decision 127): their files and conversations, what is in their connected accounts, and what an action asks every plugin for by name (Feed).
 * Its own actions are its own.
 */
export function mayBeGiven(permissions: Pick<UnifiedPermissionService, "check" | "holdsService"> | undefined, plugin: string, space: string | null, view: Pick<ActionView, "action" | "provider">): boolean {
  if (view.provider.plugin_id === plugin) return true;
  const { permissions: named, explicit_plugin_permissions = [] } = view.action, declared = [...handedOver(named), ...explicit_plugin_permissions], account = named.includes(PLUGIN_CONNECTIONS_PERMISSION);
  return (!declared.length || permissions !== undefined && declaredAndHeld(permissions, plugin, space, declared))
    && (!account || permissions?.holdsService({ plugin_uuid: plugin, space, permission: PLUGIN_CONNECTIONS_PERMISSION, effect: "external_send" }) === true);
}

function upsRefusesAssistantAction(
  permissions: Pick<UnifiedPermissionService, "check" | "holdsService">,
  view: Omit<ActionView, "availability">,
  caller: ActionCallContext,
): boolean {
  const scope: PermissionScope = view.action.scope === "home" || !caller.project_id
    ? { kind: "home" }
    : { kind: "partition", partitionId: caller.project_id };
  const decision = permissions.check({
    scope,
    subject: { kind: "assistant" },
    caller: { principal: { kind: "assistant" }, project_id: caller.project_id, ...(caller.call_id ? { call_id: caller.call_id } : {}) },
    capability: capability.action(view.capability_id),
    provider_id: view.provider.provider_id,
    effect: view.action.effect,
  });
  return decision.verdict === "deny" || caller.answers_plugins?.some(plugin => !mayBeGiven(permissions, plugin, caller.project_id || null, view)) === true;
}

/** Whether the person refused their Assistant this one action where the caller is. */
export const assistantRefused = (permissions: Pick<UnifiedPermissionService, "check" | "holdsService"> | undefined, view: Omit<ActionView, "availability">, caller: ActionCallContext): boolean =>
  !permissions || upsRefusesAssistantAction(permissions, view, caller);

export function assistantActionRows<View extends Omit<ActionView, "availability">>(
  catalog: readonly View[],
  caller: ActionCallContext,
  permissions: Pick<UnifiedPermissionService, "check" | "holdsService">,
): View[] {
  if (!permissions) throw assistantErrors.authority("Assistant permission service missing", { key: "common.error.invalid" });
  return catalog.filter(view => view.action.audiences.includes("agent") && (!view.provider.project_id || view.provider.project_id === caller.project_id)
    // Memory reaches the Assistant through its own tools and owner checks.
    && view.provider.provider_id !== MEMORY_PROVIDER_ID
    && !upsRefusesAssistantAction(permissions, view, caller));
}

export const assistantActionContext = (work: StoredWork, options: { call_id?: string; locale?: UiLanguageTag; signal?: AbortSignal } = {}): ActionCallContext => ({
  actor_id: ASSISTANT_ACTOR, audit_actor_id: "assistant:" + work.work_id, call_id: options.call_id ?? newCallId(),
  ...(work.session_id ? { runtime_session_id: work.session_id } : {}), project_id: workPartition(work),
  audience: "agent", principal: { kind: "assistant" }, permissions: [], locale: options.locale, signal: options.signal,
  ...(work.handed_for ? { pieces_of_work: work.handed_for } : {}),
  ...(work.opened_by ? { answers_plugins: [work.opened_by] } : {}),
  // An arranging conversation sees the arranging actions and no others; any other conversation never sees them.
  ...(work.arrangement ? { agent_session: ARRANGEMENT_SESSION } : {}),
  // The work speaks for itself in the platform's requirements and acceptance (S-acceptance-subject-owner, S-assistant-delivery-own-object).
  acting_for: (({ provider_id, subject }) => ({ provider_id, kind: subject.kind, id: subject.id }))(acceptanceSubjectOf(work)),
});

/** The assistant's granted directory uses installed action metadata as its initial scope. Dispatch rechecks availability. */
export function assistantActionScope(caller: ActionCallContext, rows: readonly Omit<ActionView, "availability">[]): ActionCallContext {
  return { ...caller, permissions: [...new Set(rows.flatMap(view => view.action.permissions))], allowed_actions: rows.map(row => ({
    capability_id: row.capability_id, provider_id: row.provider.provider_id,
  })) };
}

const invokeDirectly: ReturnType<typeof assistantWorkConnections> = Object.assign(
  (_action: ActionReference, _input: unknown, invoke: () => Promise<unknown>) => invoke(), { visibility: async () => undefined });

/**
 * Assistant round action adapter backed directly by `UnifiedPermissionService`: exposes every action this Home offers to agents
 * in the work's scope, minus actions explicitly denied in UPS or switched off for the Assistant (`P1-06`).
 */
export function assistantRoundActions(
  localHost: RoundActionHost,
  work: StoredWork,
  /** Records a suggestion for the person, checked against the capabilities offered now. */
  offer?: (offer: AgentActionOffer, views: readonly ActionView[], signal?: AbortSignal) => Promise<{ offer_id: string }>,
  /** Told after a command succeeded, with the action as offered and the step it was, so the work can keep a relation to what it changed and the round what it made. */
  changed?: (view: ActionView, input: unknown, output: unknown, step?: AgentActionStep) => void,
  /** Hands independent sub-tasks to separate works (absent for a delegated work: one level deep). */
  delegation?: AgentDelegation,
  /** Told of a change its owner was still running when the round stopped or ran out of time, to learn how it ended. */
  unsettled?: (view: Omit<ActionView, "availability">, call: Promise<unknown>, step?: AgentActionStep) => void,
  /** Remember, list and forget for the person (absent when forming memories is switched off). */
  memory?: AgentMemoryTools,
  /** What the person chose for single actions: to be asked each time, or whether a change that can be undone runs without asking. */
  answers?: RoundAnswers,
  /** Told the moment a change is really handed to its owner (a stopped round's step that never was reads as not run). */
  dispatched?: (view: ActionView) => void,
  /** What the Assistant knows of the turn itself (`assistantTurnContext`); what the Agent host knows of the round joins it when the round starts. */
  turn?: PluginContextReader,
  locale?: UiLanguageTag,
  /** The Skills the person named for this round (its materials): the round's frozen list, so a `manual` one can be read. */
  roundSkills: readonly SkillSelection[] = [],
  /** A delegated work's report of what it delivers against the requirements it was handed (absent when it was handed none). */
  delivery?: AgentDelivery,
  /** False when the person asked for this round without automatic Skills (「这次不用技能」): only the named ones can be read. */
  autoSkills = true,
  holdActionPolicy?: (key: string, automatic?: boolean) => () => void,
  accountChoice = invokeDirectly,
  selected_files?: ActionCallContext["selected_files"],
  /** Keeps several things as one card (decision 132). `find` is one action as this round is offered it now. */
  offerCard?: (card: AgentOfferCard, find: (reference: ActionReference) => Promise<ActionView | undefined>, signal?: AbortSignal) => Promise<{ offer_id?: string; left_out: number[] }>,
  /** Asked before a change is put to the person or made: throws when something else of theirs stands in its way (`relation-gate.ts`). */
  mayChange?: MayChange,
): AgentStartAuthority {
  const reference = workReference(work);
  // This round's number: the request that sent the message when there is one, else a new one. The tools run later, in the Runtime's loop,
  // outside any scope, so the number goes into every call's context.
  const callId = currentCallId() ?? newCallId();
  // The text budget of the Skills the round picks for itself, from its model's window once the Runtime froze it (D-15; `budgetSkills`).
  let autoChars: number | undefined;
  // The Skills the round's role works with, as the Agent Host froze them when the round started (`skill_round.assembled`).
  let assembled: readonly SkillRef[] | undefined;
  const supplemented = new Set<string>();
  let context_reader = turn;
  const base = (sessionId = work.session_id ?? undefined, signal?: AbortSignal): ActionCallContext => ({ ...assistantActionContext(work, { call_id: callId, locale, signal }), selected_files, runtime_session_id: sessionId, context_reader,
    // This round's Skill reads are the Assistant's (`skill_round`, specs/archive/capability-pack/contract-design.md §2.3): the catalog
    // lists the ones written for it first and lets it read a `manual` one only when the person named it. Host-written, never from input.
    // The round's number lets the catalog add up the Skills the round reads of its own choice against their budget (SKL-02).
    skill_round: { consumer: "assistant", named: roundSkills, round: callId, ...(autoSkills ? {} : { auto: false as const }),
      ...(assembled?.length ? { assembled } : {}), ...(autoChars === undefined ? {} : { auto_chars: autoChars }) } });
  const catalog = createRoundActionCatalog(localHost, work, reference, base);
  return {
    call_id: callId,
    manifest: ASSISTANT_AGENT,
    prompts: ASSISTANT_PROMPTS,
    authorizedDirectories: [],
    // The Skills the round's role works with, listed through the round's own authorized catalog call: none where it is not offered one.
    // The Assistant's other Skills are its method list's; its rounds freeze none at start.
    roleSkills: async (_consumer, refs) => {
      const { caller, metadata } = await catalog.contextForOne(SKILL_LIST);
      if (!metadata) return [];
      return (await catalog.service().invoke({ ...caller, skill_round: { ...caller.skill_round!, assembled: refs } }, SKILL_LIST, { view: "model" }) as { skills: SkillCatalogEntry[] }).skills;
    },
    actions: async (_runtimeId, { validate, session, skillRound, context: round } = {}) => {
      if (skillRound?.assembled) assembled = skillRound.assembled;
      // The Skills the person named are this round's own list, which a supplement may add to.
      if (round) context_reader = { ...round, skills: () => namedSkills(roundSkills), ...turn };
      const sessionId = session?.session_id ?? work.session_id ?? undefined;
      const currentContext = (signal?: AbortSignal) => catalog.context(validate, signal, sessionId);
      return {
        budgetSkills: chars => { autoChars = chars; },
        includeSkills(named, categories) {
          for (const category of categories) supplemented.add(category);
          roundSkills = [...new Map([...roundSkills, ...named].map(ref => [skillSelectionKey(ref), ref])).values()];
        },
        discover: () => catalog.discover(validate, sessionId),
        discoverOne: action => catalog.discoverOne(action, validate, sessionId),
        prepareReview: (view, input, automaticPolicy, call) => prepareRoundActionReview({
          localHost, work, reference, base, sessionId, validate, catalog, currentContext, holdActionPolicy, answers, accountChoice, supplemented, mayChange,
        }, view, input, automaticPolicy, call),
        ...(offer ? { offer: async (proposal: AgentActionOffer, signal?: AbortSignal) => {
          const view = await catalog.discoverOne(proposal.reference, validate, sessionId);
          signal?.throwIfAborted();
          return offer(proposal, view ? [view] : [], signal);
        } } : {}),
        ...(offerCard ? { offerCard: (card: AgentOfferCard, signal?: AbortSignal) => offerCard(card, action => catalog.discoverOne(action, validate, sessionId), signal) } : {}),
        ...(delegation ? { delegate: delegation } : {}),
        ...(delivery ? { deliver: delivery } : {}),
        ...(memory ? { memory } : {}),
        // A delegated work reports to the work that handed it over, which reads it with the identifiers it needs.
        ...(work.delegated_by ? { reader: "work" as const } : {}),
        // A change that can be undone runs without a confirmation unless the person chose otherwise.
        direct: view => directEligible(view, [...catalog.knownViews.values()], runsUnasked(answers)),
        // Exactly the validation dispatch performs, so a bad input is refused before the person is asked.
        check: async (action, input) => {
          const view = await catalog.discoverOne(action, validate, sessionId);
          if (!view) throw assistantErrors.action_revoked("Assistant action disabled or unavailable", { key: "workbench.assistant.error.action-unavailable" });
          assertActionInput(view.action.input_schema, input);
        },
        invoke: (action, input, signal, memorySelection, review, holdRead, step) => invokeRoundAction({
          localHost, reference, base, sessionId, validate, catalog, currentContext, accountChoice, supplemented, unsettled, dispatched, changed, mayChange,
        }, action, input, signal, memorySelection, review, holdRead, step),
      };
    },
  };
}

/** What the person chose for single actions, as a round asks for it (`AssistantActionPolicies`). */
export interface RoundAnswers {
  asksEachTime(view: ActionView): boolean;
  runsUnasked(view: ActionView): boolean;
}
const runsUnasked = (answers: RoundAnswers | undefined) => (view: ActionView): boolean => answers?.runsUnasked(view) ?? true;

/** `beforeEffect`: whether the round still goes on and may act, asked right before anything is kept. */
type MayChange = (caller: ActionCallContext, view: ActionView, input: unknown, step: AgentActionStep | undefined, beforeEffect: () => Promise<void>) => Promise<void>;
type ActionMetadata = Omit<ActionView, "availability">;

/** The records of what is installed in one place, observed without starting any of it. */
interface ActionInstallations {
  get(installId: string): PluginInstanceRecord | null | undefined;
  manifest(installId: string): PluginManifest | undefined;
}

/** Whose installations act in a round: its project's (null when that is not open) and the Home's own. */
export interface ActionInstallationHost {
  projectActionInstallations(project: LocalHostProjectReference): Promise<ActionInstallations | null>;
  readonly homeActionInstallations?: ActionInstallations;
}

/** What a round's actions take of the Host: its directory, its clients, the holds a proposal takes, and whether the person allows it. */
export interface RoundActionHost extends Partial<ActionInstallationHost> {
  inspectActions(caller: ActionCallContext, reference?: LocalHostProjectReference): Promise<readonly ActionView[]>;
  inspectActionMetadata(caller: ActionCallContext, reference?: LocalHostProjectReference): readonly ActionMetadata[];
  inspectOneActionMetadata?(caller: ActionCallContext, action: ActionReference, reference?: LocalHostProjectReference): ActionMetadata | undefined;
  inspectPreparedActionMetadata?(caller: ActionCallContext, reference?: LocalHostProjectReference): Promise<readonly ActionMetadata[]>;
  inspectPreparedOneActionMetadata?(caller: ActionCallContext, action: ActionReference, reference?: LocalHostProjectReference): Promise<ActionMetadata | undefined>;
  actionClient(reference: LocalHostProjectReference): ActionClient;
  prepareActionReview(caller: ActionCallContext, view: ActionView, input: unknown, project?: LocalHostProjectReference, related?: ExactActionReference): AgentActionReviewAuthority;
  holdMcpTool?(view: ActionView): Promise<{ readonly facts: AgentMcpToolFacts; assertCurrent(): void } | undefined>;
  readonly permissions: { readonly service: Pick<UnifiedPermissionService, "check" | "holdsService"> } | undefined;
}

function createRoundActionCatalog(
  localHost: RoundActionHost,
  work: StoredWork,
  reference: ReturnType<typeof workReference>,
  base: (sessionId?: string, signal?: AbortSignal) => ActionCallContext,
) {
  const ups = () => {
    const service = localHost.permissions?.service;
    if (!service) throw assistantErrors.authority("Assistant permission service missing", { key: "common.error.invalid" });
    return service;
  };
  const accepted = <View extends Omit<ActionView, "availability">>(rows: readonly View[], caller: ActionCallContext) =>
    assistantActionRows(rows, caller, ups());
  const inspectCatalog = (caller: ActionCallContext): Promise<readonly Omit<ActionView, "availability">[]> =>
    localHost.inspectPreparedActionMetadata ? localHost.inspectPreparedActionMetadata(caller, reference) : localHost.inspectActions(caller, reference);
  const inspectOneMetadata = async (caller: ActionCallContext, action: ActionReference): Promise<Omit<ActionView, "availability"> | undefined> => {
    if (localHost.inspectPreparedOneActionMetadata) return localHost.inspectPreparedOneActionMetadata(caller, action, reference);
    if (localHost.inspectOneActionMetadata) return localHost.inspectOneActionMetadata(caller, action, reference);
    return (await inspectCatalog(caller)).find(view => view.capability_id === action.capability_id
      && (!action.provider_id || view.provider.provider_id === action.provider_id));
  };
  const validateAuthority = (caller: ActionCallContext, validate?: () => void | Promise<void>) => async (action: ActionReference) => {
    await validate?.();
    const found = await inspectOneMetadata(caller, action);
    if (!found || (action.provider_id && found.provider.provider_id !== action.provider_id) || accepted([found], caller).length !== 1) {
      throw assistantErrors.action_revoked("Assistant action disabled or unavailable", { key: "workbench.assistant.error.action-unavailable" });
    }
    await validate?.();
  };
  let offered: readonly Omit<ActionView, "availability">[] = [];
  const context = async (validate?: () => void | Promise<void>, signal?: AbortSignal, sessionId = work.session_id ?? undefined): Promise<ActionCallContext> => {
    const caller = base(sessionId, signal);
    const allowed = accepted(await inspectCatalog(caller), caller);
    offered = allowed;
    return { ...assistantActionScope(caller, allowed), retain_background_authority: goingOn(signal, sessionId),
      // Re-read at dispatch: an action switched off, removed or denied in UPS after the round began is refused.
      validate_authority: validateAuthority(caller, validate) };
  };
  const contextForOne = async (action: ActionReference, validate?: () => void | Promise<void>, signal?: AbortSignal, sessionId = work.session_id ?? undefined)
    : Promise<{ caller: ActionCallContext; metadata: Omit<ActionView, "availability"> | undefined }> => {
    const caller = base(sessionId, signal);
    let found: Omit<ActionView, "availability"> | undefined;
    try {
      found = await inspectOneMetadata(caller, action);
    } catch (error) {
      if (!action.provider_id && error instanceof ActionError && error.code === "actions.provider_ambiguous") {
        const full = await context(validate, signal, sessionId);
        const matches = offered.filter(row => row.capability_id === action.capability_id);
        return { caller: full, metadata: matches.length === 1 ? matches[0] : undefined };
      }
      throw error;
    }
    if (!found || (action.provider_id && found.provider.provider_id !== action.provider_id)) {
      return { caller: { ...assistantActionScope(caller, []), validate_authority: validateAuthority(caller, validate) }, metadata: undefined };
    }
    const allowed = accepted([found], caller);
    if (allowed.length !== 1) {
      return { caller: { ...assistantActionScope(caller, []), validate_authority: validateAuthority(caller, validate) }, metadata: undefined };
    }
    if (found.action.required_actions?.length || found.action.required_roles?.length) {
      return { caller: await context(validate, signal, sessionId), metadata: found };
    }
    return { caller: { ...assistantActionScope(caller, allowed), validate_authority: validateAuthority(caller, validate) }, metadata: found };
  };
  /**
   * What a command the round calls may go on with in the background: the Assistant's own reach, asked anew for each action every time, so one the
   * person switches off or refuses stops it. It outlives a round that ran its course, and ends with one that was stopped.
   */
  const goingOn = (signal: AbortSignal | undefined, sessionId?: string): NonNullable<ActionCallContext["retain_background_authority"]> => (references, permissions = []) => {
    const caller = base(sessionId), ended = new AbortController();
    const reach = () => {
      ended.signal.throwIfAborted();
      const rows = references.map(action => localHost.inspectOneActionMetadata ? localHost.inspectOneActionMetadata(caller, action, reference)
        : localHost.inspectActionMetadata(caller, reference).find(row => isExactAction(row, action)));
      const found = accepted(rows.filter(row => row !== undefined), caller), held = new Set(found.flatMap(row => row.action.permissions));
      if (found.length !== references.length || !permissions.every(permission => held.has(permission))) {
        throw assistantErrors.action_revoked("Assistant action disabled or unavailable", { key: "workbench.assistant.error.action-unavailable" });
      }
    };
    const unfollow = signal && onRoundStopped(signal, reason => ended.abort(reason));
    reach();
    return Object.assign(async () => { reach(); }, { assertCurrent: reach, signal: ended.signal, dispose: () => unfollow?.(),
      forTargets: (targets: readonly ActionReference[], options?: { readonly permissions?: readonly string[] }): RetainedActionAuthority => { reach(); return goingOn(signal, sessionId)(targets, options?.permissions); } });
  };
  const service = () => localHost.actionClient(reference);
  // What this round was last shown, with availability: a change runs directly only if its undo is available now.
  let discovered: readonly ActionView[] = [];
  const knownViews = new Map<string, ActionView>();
  const remember = (view: ActionView) => { knownViews.set(actionKey(actionReferenceOf(view)), view); };
  const discover = async (validate?: () => void | Promise<void>, sessionId?: string) => {
    discovered = await service().discover(await context(validate, undefined, sessionId));
    knownViews.clear();
    for (const view of discovered) remember(view);
    return discovered;
  };
  const lookupOne = async (action: ActionReference, validate?: () => void | Promise<void>, sessionId?: string): Promise<ActionView | undefined> => {
    const { caller, metadata } = await contextForOne(action, validate, undefined, sessionId);
    if (!metadata) {
      if (action.provider_id) knownViews.delete(actionKey(action));
      return undefined;
    }
    const view = await service().discoverOne(caller, action);
    if (!view || (action.provider_id && view.provider.provider_id !== action.provider_id) || accepted([view], caller).length !== 1) {
      if (action.provider_id) knownViews.delete(actionKey(action));
      return undefined;
    }
    remember(view);
    return view;
  };
  const discoverOne = async (action: ActionReference, validate?: () => void | Promise<void>, sessionId?: string): Promise<ActionView | undefined> => {
    await validate?.();
    const view = await lookupOne(action, validate, sessionId);
    if (view?.action.undo && view.operation === "command" && !isIrreversible(view.action.effect)) {
      await lookupOne({ capability_id: view.action.undo.capability_id, provider_id: view.provider.provider_id }, validate, sessionId);
    }
    return view;
  };
  return { accepted, context, contextForOne, service, offered: () => offered, discovered: () => discovered, knownViews, discover, lookupOne, discoverOne };
}

type RoundActionCatalog = ReturnType<typeof createRoundActionCatalog>;

interface RoundActionCallBase {
  localHost: RoundActionHost;
  reference: ReturnType<typeof workReference>;
  base: (sessionId?: string, signal?: AbortSignal) => ActionCallContext;
  sessionId: string | undefined;
  catalog: RoundActionCatalog;
  currentContext: (signal?: AbortSignal) => Promise<ActionCallContext>;
  accountChoice: ReturnType<typeof assistantWorkConnections>;
  supplemented: ReadonlySet<string>;
}

async function prepareRoundActionReview(deps: RoundActionCallBase & {
  work: StoredWork;
  validate: (() => void | Promise<void>) | undefined;
  holdActionPolicy?: (key: string, automatic?: boolean) => () => void;
  answers?: RoundAnswers | undefined;
  mayChange?: MayChange | undefined;
}, view: ActionView, input: unknown, automaticPolicy?: "reversible" | "delegated", call?: Parameters<NonNullable<NonNullable<Awaited<ReturnType<NonNullable<AgentStartAuthority["actions"]>>>>["prepareReview"]>>[3]) {
  const { localHost, work, reference, base, sessionId, validate, catalog, currentContext, holdActionPolicy, answers, accountChoice, supplemented, mayChange } = deps;
  const { accepted, knownViews, lookupOne, discover } = catalog;
  await validate?.();
  await mayChange?.(await currentContext(), view, input, call?.step, async () => { await validate?.(); call?.assertCurrent(); });
  const caller = base(sessionId), action = actionReferenceOf(view);
  const undo = automaticPolicy && view.action.undo;
  const undoRef = undo ? { capability_id: undo.capability_id, provider_id: action.provider_id } : undefined;
  const related = undoRef ? (knownViews.get(actionKey(undoRef)) ?? await lookupOne(undoRef, validate, sessionId)) : undefined;
  const policy = holdActionPolicy?.(actionKey(action), automaticPolicy === "reversible");
  const confirmation = holdActionPolicy?.(actionKey(action), true);
  const undoPolicy = related && holdActionPolicy?.(actionKey(actionReferenceOf(related)));
  const assertEnabled = () => {
    policy?.(); undoPolicy?.();
    if (accepted([view], caller).length !== 1 || related && accepted([related], caller).length !== 1)
      throw assistantErrors.action_revoked("Action or undo permission revoked", { key: "workbench.assistant.error.undo-revoked" });
    if (automaticPolicy && (undo && !related || !directEligible(view, related ? [related] : [], runsUnasked(answers)))) throw assistantErrors.action_revoked("Original action now requires confirmation", { key: "workbench.authorization.candidate.confirmation-required" });
  };
  assertEnabled();
  const account_visible = view.action.account ? await accountChoice.visibility(supplemented) : undefined;
  const permissions = view.action.account?.send?.upload ? (await currentContext()).permissions
    : [...view.action.permissions, ...related?.action.permissions ?? []];
  const held = localHost.prepareActionReview({ ...caller, account_visible, permissions,
    allowed_actions: related ? [action, actionReferenceOf(related)] : [action], assert_authority_current: assertEnabled }, view, input, reference, related && actionReferenceOf(related));
  const mcp = await localHost.holdMcpTool?.(view);
  const assertCurrent = () => { held.assertCurrent(); mcp?.assertCurrent(); };
  const confirmationRequired = () => { confirmation?.(); return answers?.asksEachTime(view) === true; };
  assertCurrent();
  const originalCatalog = catalog.discovered();
  const installations = localHost.projectActionInstallations?.bind(localHost);
  return { ...held, assertCurrent, beforeEffect: async () => { await validate?.(); await held.beforeEffect(); mcp?.assertCurrent(); },
    ...(mcp ? { resolveDelegation: async () => ({ mcp_tool: { ...mcp.facts, confirmationRequired } }) }
    : installations ? { resolveDelegation: async () => {
      const views = originalCatalog.length ? originalCatalog
        : view.action.delegation && view.action.delegation !== "confirmation-only" && view.action.delegation.targets.length
          ? await discover(validate, sessionId) : [];
      return assistantActionDelegation({ projectActionInstallations: installations, homeActionInstallations: localHost.homeActionInstallations },
        work, view, input, views, confirmationRequired,
        (reader, kind, id) => localHost.prepareActionReview({ ...caller, permissions: reader.action.permissions }, reader,
          { subjects: [{ kind, id }], fields: [] }, reference).assertCurrent);
    } } : {}),
  };
}

async function invokeRoundAction(deps: RoundActionCallBase & {
  validate: (() => void | Promise<void>) | undefined;
  unsettled?: (view: Omit<ActionView, "availability">, call: Promise<unknown>, step?: AgentActionStep) => void;
  dispatched?: (view: ActionView) => void;
  changed?: (view: ActionView, input: unknown, output: unknown, step?: AgentActionStep) => void;
  mayChange?: MayChange | undefined;
}, action: ActionReference, input: unknown, signal: AbortSignal | undefined, memorySelection: Parameters<NonNullable<Awaited<ReturnType<NonNullable<AgentStartAuthority["actions"]>>>["invoke"]>>[3], review: Parameters<NonNullable<Awaited<ReturnType<NonNullable<AgentStartAuthority["actions"]>>>["invoke"]>>[4], holdRead: Parameters<NonNullable<Awaited<ReturnType<NonNullable<AgentStartAuthority["actions"]>>>["invoke"]>>[5], step?: AgentActionStep) {
  const { localHost, reference, base, sessionId, catalog, currentContext, accountChoice, supplemented, unsettled, dispatched, changed, mayChange } = deps;
  const { knownViews, accepted, service } = catalog;
  memorySelection?.assert_current();
  const stoppedBeforeDispatch = (view: Omit<ActionView, "availability">) => {
    const refused = Promise.reject(Object.assign(actionCancelledBeforeDispatch("Turn stopped before dispatch", review), { text_key: "common.error.cancelled" }));
    refused.catch(() => undefined);
    unsettled?.(view, refused, step);
    return refused;
  };
  let caller: ActionCallContext;
  try { caller = await currentContext(signal); }
  catch (error) {
    if (!signal?.aborted) throw error;
    const cached = knownViews.get(actionKey(action)) ?? catalog.offered().find(row => isExactAction(row, action));
    if (cached?.operation === "command") return await stoppedBeforeDispatch(cached);
    const metadataCaller = base(sessionId);
    let view: Omit<ActionView, "availability"> | undefined;
    try {
      const raw = localHost.inspectOneActionMetadata
        ? localHost.inspectOneActionMetadata(metadataCaller, action, reference)
        : localHost.inspectActionMetadata(metadataCaller, reference).find(row => isExactAction(row, action));
      view = raw && accepted([raw], metadataCaller)[0];
    } catch { throw error; }
    if (view?.operation === "command") return await stoppedBeforeDispatch(view);
    throw error;
  }
  const meta = catalog.offered().find(row => isExactAction(row, action));
  const view = knownViews.get(actionKey(meta ? actionReferenceOf(meta) : action)) ?? knownViews.get(actionKey(action)) ?? (meta ? { ...meta, availability: { available: true as const } } : undefined);
  if (signal?.aborted && view && view.operation === "command") {
    return await stoppedBeforeDispatch(view);
  }
  review?.assertCurrent();
  // Also what the person approved on its card: another conversation may have changed the thing since the card was put to them.
  if (view) {
    const stopped = () => signal?.aborted && view.operation === "command";
    try { await mayChange?.(caller, view, input, step, async () => { signal?.throwIfAborted(); review?.assertCurrent(); await deps.validate?.(); }); }
    catch (error) { if (stopped()) return await stoppedBeforeDispatch(view); throw error; }
    if (stopped()) return await stoppedBeforeDispatch(view);
  }
  if (view && view.operation === "command") dispatched?.(view);
  const assertCurrent: NonNullable<ActionCallContext["assert_authority_current"]> = (ref, required) => {
    memorySelection?.assert_current(); review?.assertCurrent(); caller.assert_authority_current?.(ref, required);
  };
  const account_visible = view?.action.account || action.capability_id === CONNECTOR_ACCOUNTS_LIST_CAPABILITY_ID
    ? await accountChoice.visibility(supplemented) : undefined;
  const call = accountChoice(action, input, () => service().invoke({ ...caller, account_visible, reviewed_account: review?.reviewedAccount,
    ...(holdRead && caller.skill_round ? { skill_round: { ...caller.skill_round, hold_read: holdRead } } : {}),
    ...(memorySelection ? { memory_context_selection: memorySelection } : {}), assert_authority_current: assertCurrent }, action, input), supplemented);
  observeUnsettledCommand(view, call, signal, unsettled, step);
  const output = await call;
  if (view?.operation === "command" && changed && !signal?.aborted) publishResult(() => changed(view, input, output, step),
    () => requireSynchronous(assertCurrent(action, view.action.permissions), "Final authority check must be synchronous"), view.capability_id);
  return output;
}

type Owner = { readonly identity: AgentDelegationTargetOwner; assertCurrent(): void };

/** One project installation reader per proposal, independent of the directory discovery that chose the original action. */
export async function assistantActionOwners(host: ActionInstallationHost, work: StoredWork, catalog: readonly ActionView[]) {
  const project = work.project_ref;
  const records = project && await host.projectActionInstallations(project);
  const capture = (provider: ActionProvider) => {
    const installId = provider.plugin_install_id;
    if (provider.kind !== "plugin" || !installId || provider.project_id && provider.project_id !== project?.project_id) return undefined;
    const installed = provider.project_id ? records : host.homeActionInstallations;
    const read = () => installed?.get(installId);
    const original = read();
    if (!original || original.state !== "running" || original.plugin_id !== provider.plugin_id || original.install_id !== installId) return undefined;
    const generation = original.installation_generation;
    return {
      generation,
      pluginId: original.plugin_id,
      installId,
      manifest: () => installed?.manifest(installId),
      assertCurrent() {
        const current = read();
        if (!current || current.state !== "running" || current.install_id !== installId || current.plugin_id !== original.plugin_id
          || current.installation_generation !== generation || current.manifest_digest !== original.manifest_digest) {
          throw new ActionError("actions.provider_changed", "Authorized provider was disabled or replaced", { text_key: "workbench.assistant.error.provider-changed" });
        }
      },
    };
  };
  const installations = new Map<string, ReturnType<typeof capture>>();
  const installation = (provider: ActionProvider) => {
    const key = JSON.stringify([provider.project_id ?? null, provider.plugin_install_id ?? null, provider.plugin_id ?? null]);
    if (!installations.has(key)) installations.set(key, capture(provider));
    return installations.get(key);
  };
  const owner = (kind: string) => {
    const readers = catalog.filter(row => row.operation === "query" && isPresentationValuesAction(row.action)
      && row.action.subject_kinds.includes(kind) && row.availability.available && row.provider.project_id === project?.project_id);
    if (readers.length !== 1) return undefined;
    const reader = readers[0]!, held = installation(reader.provider);
    if (!held) return undefined;
    return { reader, identity: { provider_id: reader.provider.provider_id, installation_generation: held.generation, kind },
      titleField: () => held.manifest()?.presentation?.objects?.find(item => item.kind === kind)?.fields.find(field => field.role === "title")?.key,
      assertCurrent: held.assertCurrent };
  };
  return { installation, owner };
}

export async function assistantActionDelegation(host: ActionInstallationHost, work: StoredWork, view: ActionView, input: unknown, catalog: readonly ActionView[],
  confirmationRequired: () => boolean,
  captureReader: (view: ActionView, kind: string, id: string) => () => void): ReturnType<NonNullable<AgentActionReviewAuthority["resolveDelegation"]>> {
  const facts = await assistantActionOwners(host, work, catalog), provider = facts.installation(view.provider);
  const extracted = extractActionDelegation(view.action, input), targetOwners: Record<string, Owner> = Object.create(null);
  if (extracted.state === "resolved" && view.action.delegation && view.action.delegation !== "confirmation-only") {
    for (const target of view.action.delegation.targets) {
      const id = extracted.operations.find(operation => Object.hasOwn(operation.targets, target.key))?.targets[target.key];
      if (!id) continue;
      const owner = facts.owner(target.kind);
      if (!owner) continue;
      const readerCurrent = captureReader(owner.reader, target.kind, id);
      targetOwners[target.key] = { identity: owner.identity, assertCurrent: () => { readerCurrent(); owner.assertCurrent(); } };
    }
  }
  return { confirmationRequired,
    assertProviderCurrent: () => {
      if (!provider) throw new ActionError("actions.provider_changed", "Cannot verify the authorized installation", { text_key: "workbench.authorization.candidate.provider-unverified" });
      provider.assertCurrent();
    }, target_owners: targetOwners };
}

/**
 * What each plugin contributes for the Assistant, read from the unified action directory, and what is missing with
 * why it matters. A plugin that follows the conventions is used without an Assistant branch of its own; one that does
 * not is named here with the exact gap, so its developer can close it.
 */

type Schema = { properties?: Record<string, { title?: unknown; description?: unknown }> };

// A kind left out of the reference questions' list (BL-152), said to the plugin's author; the model never sees this.
const REFERENCE_GAPS: Record<ReferenceKindProblem["reason"], (problem: ReferenceKindProblem) => string> = {
  kind: problem => uiText.text("workbench.assistant-contributions.reference-kind", { kinds: listArg(problem.kinds), limit: problem.limit }),
  title: problem => uiText.text("workbench.assistant-contributions.reference-title", { kinds: listArg(problem.kinds), limit: problem.limit }),
  limit: problem => uiText.text("workbench.assistant-contributions.reference-limit", { kinds: listArg(problem.kinds), limit: problem.limit }),
};

const examples = (views: readonly ActionView[]) => listArg(views.slice(0, 3).map(view => view.action.title));

export function assistantContributions(views: readonly ActionView[]): AssistantContribution[] {
  const referenceGaps = new Map<string, AssistantContribution["gaps"]>();
  for (const problem of boundReferenceKinds(projectReferenceKinds(views, undefined)).problems) {
    referenceGaps.set(problem.plugin_id, [...referenceGaps.get(problem.plugin_id) ?? [], { area: "context", text: REFERENCE_GAPS[problem.reason](problem) }]);
  }
  const agents = views.filter(view => view.action.audiences.includes("agent"));
  // A result is read back by whichever provider reads its kind, as the Assistant's work does.
  const readableAnywhere = new Set(agents.filter(view => isSubjectReader(view.action)).flatMap(view => view.action.subject_kinds));
  const providers = new Map<string, ActionView[]>();
  for (const view of agents) providers.set(view.provider.provider_id, [...providers.get(view.provider.provider_id) ?? [], view]);
  return [...providers.values()].map(rows => {
    const provider = rows[0]!.provider;
    const readers = rows.filter(view => isSubjectReader(view.action));
    const kinds = [...new Set(rows.flatMap(view => view.action.subject_kinds))];
    const readable = [...new Set(readers.flatMap(view => view.action.subject_kinds))];
    const commands = rows.filter(view => view.operation === "command" && view.action.effect !== "read");
    // Linked: the change names one kind of object as its result (result_subject is read with it), and that kind can be
    // read back. A result whose kind nobody reads would sit in the work as a bare identifier.
    // One that answers with something else than its kind (`result_subject: false`) says so itself: neither a linked result nor a gap.
    const other = commands.filter(view => view.action.result_subject === false), named = commands.filter(view => actionResultKind(view.action));
    const linked = named.filter(view => readableAnywhere.has(actionResultKind(view.action)!));
    const searchable = rows.some(view => Boolean((view.action as { search_source?: unknown }).search_source));
    const undescribed = rows.filter(view => !view.action.description?.trim() || view.action.description.trim() === view.action.title.trim());
    const untitled = rows.filter(view => Object.values((view.action.input_schema as Schema | undefined)?.properties ?? {}).some(field => !field.title && !field.description));
    const gaps: AssistantContribution["gaps"] = [...referenceGaps.get(provider.plugin_id ?? provider.provider_id) ?? []];
    const unread = kinds.filter(kind => !readableAnywhere.has(kind));
    if (unread.length && !readable.length) gaps.push({ area: "context", text: uiText.text("workbench.assistant-contributions.without-reader", { kinds: listArg(unread) }) });
    else for (const kind of unread) gaps.push({ area: "context", text: uiText.text("workbench.assistant-contributions.unreadable-kind", { kind }) });
    const unnamed = commands.filter(view => !named.includes(view) && !other.includes(view)), unreadable = named.filter(view => !linked.includes(view));
    if (unnamed.length) gaps.push({ area: "results", text: uiText.text("workbench.assistant-contributions.unnamed-result", { count: unnamed.length, examples: examples(unnamed) }) });
    if (unreadable.length) gaps.push({ area: "results", text: uiText.text("workbench.assistant-contributions.unreadable-result", { count: unreadable.length, kinds: listArg([...new Set(unreadable.map(view => actionResultKind(view.action)!))]), examples: examples(unreadable) }) });
    if (undescribed.length) gaps.push({ area: "capabilities", text: uiText.text("workbench.assistant-contributions.no-purpose", { count: undescribed.length, examples: examples(undescribed) }) });
    if (untitled.length) gaps.push({ area: "capabilities", text: uiText.text("workbench.assistant-contributions.unlabeled-input", { count: untitled.length, examples: examples(untitled) }) });
    return { provider_id: provider.provider_id, title: provider.title, ...(provider.plugin_id ? { plugin_id: provider.plugin_id } : {}),
      actions: rows.length, reads: rows.filter(view => view.action.effect === "read").length, changes: commands.length,
      readable_kinds: readable, linked_changes: linked.length, searchable, gaps };
  }).sort((a, b) => b.gaps.length - a.gaps.length || a.title.localeCompare(b.title, requestDateTimeLocale()));
}
