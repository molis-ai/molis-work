import { createHash, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { isDeepStrictEqual } from "node:util";
import { HOME_DOCK_USE_ID, type JudgmentRecord } from "@molis-ai/molis-work-contracts/modules/functions";
import { ACTION_REFERENCE_SCHEMA, ACTION_SUBJECT_SCHEMA, ActionError, assertWorkEventWindow, bindActionHandler, defineJudgmentSlotActions, exactActionView, judgmentViewForCaller, modelReadsAction, OPEN_TARGET_SCHEMA, requireSynchronous, retainActionAuthority, sameSlotRule, SUBJECT_OFFER_SCHEMA, SUBJECT_OFFERS_INPUT_SCHEMA, withinWorkEventWindow, WORK_EVENT_SCHEMA, WORK_EVENT_SOURCE_SCHEMA, WORK_EVENT_WINDOW_SCHEMA, WORK_EVENTS_INPUT_TYPE, WORK_EVENTS_OUTPUT_TYPE, type ActionCallContext, type ActionClient, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type ActionProviderRegistration, type ActionReference, type ExactActionReference, type JudgmentSlot, type JudgmentUse, type ActionSchema, type ActionSubject, type ActionView, type BoundActionClient, type InferActionInput, type OpenTarget, type SubjectOffersInput, type WorkEventView, type WorkEventWindow } from "@molis-ai/molis-work-contracts/platform/actions";
import { judgmentRecommendationKeys, subjectOfferChoices, subjectOfferMismatch, type SubjectOfferChoiceView } from "@molis-ai/molis-work-kernel";
import { ruleFunctionKey, ruleFunctionReference, type FunctionsActionPorts } from "@molis-ai/molis-work-module-judgment-rules";
import { refusalFromAvailability } from "@molis-ai/molis-work-plugin-runtime";
import { canonicalJsonText, compareCodeUnits, createActionDefinition, judgmentNotAnswered, resolveActionSubject, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { gatherWorkEvents, type WorkEventSliceReader } from "@molis-ai/molis-work-service-mainline";
import { callerDirectory, confirmSubjectOffer, draftReferenceActions, prepareSubjectOffers, type DraftReferences, type PreparedSubjectOffer, type PreparedSubjectOffers } from "./contextual/contextual-service.js";
import { hostLog, localizeWebErrorMessage, readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { functionsModelAvailable, parseRuleKey, withFunctionsService, type FunctionsHostOptions } from "./judgment-rules-host.js";
import { createProjectJudgments, type JudgmentUsePorts, type ProjectJudgments } from "./judgment-uses.js";
import { matchingActions, type HostActionClient } from "./local-host-project-line.js";
import { HOME_ACTION_PERMISSIONS, HOME_PROVIDER_ID } from "./local-provider-permissions.js";
import { readLocalWebBody, sendLocalWebJson, sendLocalWebRefusal } from "./web-http.js";

import { recurrenceReadAction } from "@molis-ai/molis-work-contracts/platform/recurrence";
import { recurrenceReadHandler } from "./recurrence-reading.js";
export { HOME_ACTION_PERMISSIONS, HOME_PROVIDER_ID };
export type { WorkEventView } from "@molis-ai/molis-work-contracts/platform/actions";
export type HomeActionOffer = PreparedSubjectOffer;
export type HomeActionOffers = PreparedSubjectOffers;
export interface HomeEventView extends WorkEventView { recent: boolean }
export interface HomeEventsResult { events: HomeEventView[]; issues: string[] }

const offerAvailability = {
  anyOf: [
    { type: "object", properties: { available: { const: true } }, required: ["available"] },
    { type: "object", properties: { available: { const: false }, code: { type: "string" }, reason: { type: "string" } }, required: ["available", "code", "reason"] },
  ],
};
const recommendationKey = { type: "string", pattern: "^offer\\.[a-f0-9]{58}$" } as const;
const preparedOffer = { ...SUBJECT_OFFER_SCHEMA, properties: { ...SUBJECT_OFFER_SCHEMA.properties, source: ACTION_REFERENCE_SCHEMA, recommendation_key: recommendationKey }, required: [...SUBJECT_OFFER_SCHEMA.required, "source"] } as const;
const choicesInput = { type: "object", properties: { subject_kind: { type: "string", minLength: 1 } } } as const;
const executeInput = { ...SUBJECT_OFFERS_INPUT_SCHEMA, properties: { ...SUBJECT_OFFERS_INPUT_SCHEMA.properties, offer: preparedOffer }, required: [...SUBJECT_OFFERS_INPUT_SCHEMA.required, "offer"] } as const;
const openEventInput = { type: "object", properties: { window: WORK_EVENT_WINDOW_SCHEMA, source: ACTION_REFERENCE_SCHEMA, event_id: { type: "string", minLength: 1 }, target: OPEN_TARGET_SCHEMA }, required: ["window", "source", "event_id", "target"] } as const;
const homeReadMeta = { scope: "project" as const, scheduling: "concurrent" as const, audiences: ["user", "agent", "workflow", "mcp"] as const, permissions: ["home:read"], subject_kinds: [] };
const eventSchema = { ...WORK_EVENT_SCHEMA, properties: { ...WORK_EVENT_SCHEMA.properties, id: { type: "string" }, recent: { type: "boolean" }, source: ACTION_REFERENCE_SCHEMA, origin: WORK_EVENT_SOURCE_SCHEMA, suggested_behavior_ids: { type: "array", items: { type: "string" } } }, required: [...WORK_EVENT_SCHEMA.required, "id", "recent", "source", "origin", "suggested_behavior_ids"] };

export type HomeOfferExecutionInput = InferActionInput<typeof executeInput>;
export type HomeEventOpenInput = InferActionInput<typeof openEventInput>;

export const homeOfferActions: {
  choices: ActionDefinition<InferActionInput<typeof choicesInput>, { choices: SubjectOfferChoiceView[] }>;
  offers: ActionDefinition<InferActionInput<typeof SUBJECT_OFFERS_INPUT_SCHEMA>, HomeActionOffers>;
  execute: ActionDefinition<HomeOfferExecutionInput, { title: string; result: unknown }>;
} = {
  choices: {
    capability_id: "home.actions.choices", operation: "query", action: {
      ...homeReadMeta, title: "事项动作的规则选项", description: "Discover action identities a rule may choose from the source plugin's declarations. Prepare and validate the actual input for the event separately.", kind: "query", effect: "read",
      input_schema: choicesInput,
      output_schema: {
        type: "object", properties: {
          choices: {
            type: "array", items: {
              type: "object", properties: {
                key: recommendationKey, offer_id: { type: "string" }, title: { type: "string" }, source: ACTION_REFERENCE_SCHEMA, action: ACTION_REFERENCE_SCHEMA,
                provider_title: { type: "string" }, subject_kinds: { type: "array", items: { type: "string" } }, availability: offerAvailability,
              }, required: ["key", "offer_id", "title", "source", "action", "provider_title", "subject_kinds", "availability"],
            },
          },
        }, required: ["choices"],
      },
    },
  },
  offers: {
    capability_id: "home.actions.prepare", operation: "query", action: {
      ...homeReadMeta, title: "事项可用动作", description: "Discover actions currently offered for this event and check permissions and complete inputs without executing anything.", kind: "query", effect: "read",
      input_schema: SUBJECT_OFFERS_INPUT_SCHEMA,
      output_schema: { type: "object", properties: { offers: { type: "array", items: { ...preparedOffer, properties: { ...preparedOffer.properties, availability: offerAvailability }, required: [...preparedOffer.required, "availability"] } }, issues: { type: "array", items: { type: "string" } }, sources: { type: "array", items: ACTION_REFERENCE_SCHEMA } }, required: ["offers", "issues", "sources"] },
    },
  },
  execute: {
    capability_id: "home.actions.execute", operation: "command", action: {
      ...homeReadMeta, title: "执行事项动作", description: "Revalidate the original provider, action and input before invoking the shared execution service. The original action owns idempotency and recovery.", kind: "operation", effect: "local_write",
      input_schema: executeInput,
      output_schema: { type: "object", properties: { title: { type: "string" }, result: {} }, required: ["title", "result"] },
    },
  },
};

/**
 * `home.actions.*` keep their contracts for every caller (Dock, Agents, workflows, MCP) and are thin over the contextual
 * service (specs/archive/contextual-interaction §6.4.3): the same derivation, preparation and pre-run check as the context row.
 */
export function createHomeOfferHandlers(client: ActionClient): ActionHandlerBinding[] {
  return [
    bindActionHandler(homeOfferActions.choices, async (input, caller) => ({ choices: subjectOfferChoices(await client.discover(caller), input.subject_kind) })),
    bindActionHandler(homeOfferActions.offers, (input, caller) => prepareSubjectOffers(callerDirectory(client, caller), input)),
    bindActionHandler(homeOfferActions.execute, async (input, caller) => {
      const offer = await confirmSubjectOffer(callerDirectory(client, caller), input);
      const guarded: ActionCallContext = {
        ...caller,
        validate_authority: async reference => {
          await caller.validate_authority?.(reference);
          await caller.validate_authority?.(offer.source);
          const source = await exactActionView(client, caller, offer.source);
          if (!source?.availability.available) throw new ActionError("actions.offer_source_changed", "Original action provider withdrawn", { text_key: "workbench.home.error.item-changed" });
        },
      };
      return { title: offer.title, result: await client.invoke(guarded, offer.action, offer.input) };
    }),
  ];
}

export const homeEventActions: {
  events: ActionDefinition<InferActionInput<typeof WORK_EVENT_WINDOW_SCHEMA>, HomeEventsResult>;
  openEvent: ActionDefinition<HomeEventOpenInput, { target: OpenTarget }>;
} = {
  events: {
    capability_id: "home.events.read", operation: "query", action: {
      ...homeReadMeta, title: "首页事项", description: "Read events in the current window from authorized plugins. Preserve each provider and object identity.", kind: "query", effect: "read", input_schema: WORK_EVENT_WINDOW_SCHEMA,
      output_schema: { type: "object", properties: { events: { type: "array", items: eventSchema }, issues: { type: "array", items: { type: "string" } } }, required: ["events", "issues"] },
    },
  },
  openEvent: {
    capability_id: "home.events.open", operation: "query", action: {
      ...homeReadMeta, title: "打开首页事项", description: "Reread the source provider and verify the displayed target. Return the current object or group for the interface to open. Leave business data unchanged.", kind: "query", effect: "read",
      input_schema: openEventInput,
      output_schema: { type: "object", properties: { target: OPEN_TARGET_SCHEMA }, required: ["target"] },
    },
  },
};

/** Home and the project chooser share the same recent/history window. */
export function homeEventWindow(now: Date): WorkEventWindow {
  const day = 24 * 60 * 60 * 1000;
  return { from: new Date(now.getTime() - 14 * day).toISOString(), to: new Date(now.getTime() + 7 * day).toISOString(), now: now.toISOString() };
}

const sameActionRef = (a: ActionReference, b: ActionReference) => a.capability_id === b.capability_id && a.provider_id === b.provider_id;
const isWorkEventSource = ({ action }: Pick<ActionView, "action">) => action.input_type === WORK_EVENTS_INPUT_TYPE && action.output_type === WORK_EVENTS_OUTPUT_TYPE;

/** The browser selects one installation on a slice refresh and retains ownership of each displayed answer. */
export interface RecentDisplayRead {
  select(view: ActionView): boolean;
  slice: WorkEventSliceReader;
  issue(view: ActionView, message: string): void;
}

/** `projectPlugins` asks whether the project reaches a provider's plugin: absent (old callers and tests) keeps the previous rule, turning off only `plugin_disabled`. */
export function createHomeEventReader(client: HostActionClient, recommendations?: ActionReference, projectPlugins?: (projectId: string) => Promise<(pluginId: string) => boolean | undefined>, recentOnly: boolean | RecentDisplayRead = false) {
  return async (caller: ActionCallContext, window: WorkEventWindow, pinned?: ActionReference): Promise<HomeEventsResult> => {
    assertWorkEventWindow(window);
    const directory = await matchingActions(client, caller, definition => isWorkEventSource(definition)
      || (!pinned && !!recommendations && definition.capability_id === recommendations.capability_id));
    const display = typeof recentOnly === "object" ? recentOnly : undefined;
    const sources = directory.filter(view => isWorkEventSource(view) && (!recentOnly || !!view.action.recent_event_kinds?.length)
      && (!display || display.select(view)) && (!pinned || sameActionRef(pinned, { ...view, provider_id: view.provider.provider_id })));
    if (pinned && sources.length !== 1) throw new ActionError("actions.event_source_changed", "Original home event source unavailable", { text_key: "workbench.home.error.source-changed" });
    const events: HomeEventView[] = [], issues: string[] = [];
    // A source that failed while reading is not reported again as withdrawn: the same reference is one line, by its exact identity.
    const issue = (view: ActionView, message: string) => { issues.push(message); display?.issue(view, message); };
    const reported = new Set<string>(), sourceKey = (source: ActionView) => JSON.stringify([source.provider.provider_id, source.capability_id]);
    // The exposure judgement is only needed for a source that cannot answer; when it is needed and the read fails, the person sees
    // that code (not a plugin silently turned off). A read with no such source never asks for it.
    let reaches: ((pluginId: string) => boolean | undefined) | undefined, judgedFailed = false;
    const reachesOf = async (pluginId: string): Promise<boolean | undefined> => {
      if (!reaches && !judgedFailed && projectPlugins && caller.project_id) {
        try { reaches = await projectPlugins(caller.project_id); }
        catch (error) {
          if (!(error instanceof ActionError && error.code === "host.catalog_unavailable")) throw error;
          judgedFailed = true;
          issues.push(uiText.text("workbench.home-event-actions.catalog-unavailable") + uiText.text("common.punctuation.in-parens", { value: "host.catalog_unavailable" }));
        }
      }
      return reaches?.(pluginId);
    };
    // The registrants are asked by the mainline service's one gatherer (specs/work-line §5): once each, in parallel, each bounded.
    for (const { view: source, events: said, failure } of await gatherWorkEvents(caller, client, window, sources, display?.slice)) {
      if (!source.availability.available) {
        const refusal = refusalFromAvailability(source.availability);
        if (pinned) throw refusal;
        // A source behind a plugin this project reaches that cannot answer (turned off, or refused by policy) is shown; one it does
        // not reach is not installed here and has nothing to report. Without the judgement, the old rule still turns off silently.
        const pluginId = source.provider.plugin_id;
        // Main already showed every unavailable source but `plugin_disabled`; the judgement only decides that ambiguous code.
        const judged = projectPlugins && caller.project_id && pluginId !== undefined ? await reachesOf(pluginId) : undefined;
        if (refusal.code !== "actions.plugin_disabled" || judged === true) {
          issue(source, uiText.text("common.punctuation.label-value", { label: source.action.title, value: localizeWebErrorMessage(refusal, "common.error.unavailable") }));
          reported.add(sourceKey(source));
        }
      } else if (failure?.kind === "failed") {
        if (pinned) throw failure.error;
        issue(source, uiText.text("common.punctuation.label-value", {
          label: source.action.title,
          value: failure.error instanceof ActionError ? localizeWebErrorMessage(failure.error, "common.error.unavailable") : uiText.text("workbench.home-event-actions.could-not-read-items"),
        }));
        reported.add(sourceKey(source));
      } else {
        events.push(...(said ?? []).map(event => ({
          ...event,
          recent: !!event.event_kind && source.action.recent_event_kinds?.includes(event.event_kind) === true
            && withinWorkEventWindow(event.occurred_at, window) && Date.parse(event.occurred_at) <= Date.parse(window.now),
          suggested_behavior_ids: [],
        })));
      }
    }
    if (!pinned && recommendations && directory.some(view => view.capability_id === recommendations.capability_id && view.availability.available)) {
      try {
        const result = await client.invoke(caller, recommendations, {}) as { judgments: Array<{ subject: { kind: string; id: string }; suggested_behavior_ids: string[] }> };
        const bySubject = new Map(result.judgments.map(record => [JSON.stringify([record.subject.kind, record.subject.id]), record.suggested_behavior_ids]));
        for (const event of events) event.suggested_behavior_ids = bySubject.get(JSON.stringify([event.subject.kind, event.subject.id])) ?? [];
      } catch (error) {
        // Recommendations are optional: a failed judgment never hides the original event. It leaves its code, not its content.
        hostLog.warn("home", "recommendations_failed", error, { capability: `${recommendations.capability_id}` });
      }
    }
    const current = await matchingActions(client, caller, isWorkEventSource);
    // Only sources that were read can have been withdrawn during the read; ones unavailable from the start were handled above.
    const withdrawn = sources.filter(source => source.availability.available && !current.some(view => view.capability_id === source.capability_id && view.provider.provider_id === source.provider.provider_id && view.availability.available));
    if (pinned && withdrawn.length) throw new ActionError("actions.event_source_changed", "Home event source withdrawn during read", { text_key: "workbench.home.error.source-changed" });
    for (const source of withdrawn) if (!reported.has(sourceKey(source))) {
      issue(source, uiText.text("common.punctuation.label-value", { label: source.action.title, value: uiText.text("workbench.home-event-actions.source-unavailable") }));
    }
    return { events: events.filter(event => !withdrawn.some(source => sameActionRef(event.source, { ...source, provider_id: source.provider.provider_id }))), issues };
  };
}

export function createHomeEventHandlers(client: HostActionClient, recommendations: ActionReference, projectPlugins?: (projectId: string) => Promise<(pluginId: string) => boolean | undefined>): ActionHandlerBinding[] {
  const collect = createHomeEventReader(client, recommendations, projectPlugins);
  return [
    bindActionHandler(homeEventActions.events, (input, caller) => collect(caller, input)),
    bindActionHandler(homeEventActions.openEvent, async (input, caller) => {
      const event = (await collect(caller, input.window, input.source)).events.find(item => item.event_id === input.event_id);
      if (!event?.open || !isDeepStrictEqual(event.open, input.target)) throw new ActionError("actions.event_changed", "Home event or open target changed", { text_key: "workbench.home.error.item-changed" });
      await caller.validate_authority?.(input.source);
      if (!(await matchingActions(client, caller, isWorkEventSource)).some(view => sameActionRef(input.source, { ...view, provider_id: view.provider.provider_id }) && view.availability.available)) {
        throw new ActionError("actions.event_source_changed", "Original home event source unavailable", { text_key: "workbench.home.error.source-changed" });
      }
      return { target: event.open };
    }),
  ];
}

type HomeSubject = ActionSubject;
interface HomeSubjectContext extends HomeSubject { content: string; revision: string; reader: ActionReference }
interface HomeSubjectState extends HomeSubjectContext { request_id: string; offers: HomeActionOffer[] }
interface HomeJudgmentState {
  function_key: string | null; functions: { function_key: string; name: string }[];
  capabilities: ActionView[]; slot: JudgmentSlot | null;
}
interface HomeRecommendations { judgments: JudgmentRecord[] }
const empty = { type: "object", properties: {} } as const;
const text = { type: "string" };
const subjectSchema = ACTION_SUBJECT_SCHEMA;
const judgmentProperties = {
  judgment_id: text, function_key: text, function_config_hash: { type: ["string", "null"] },
  subject: { type: "object", properties: { kind: { type: "string", minLength: 1 }, id: text, project_id: text }, required: ["kind", "id", "project_id"] },
  use_id: { const: HOME_DOCK_USE_ID }, outcome: { enum: ["ok", "needs_review"] },
  suggested_behavior_ids: { type: "array", items: text }, error_code: { type: ["string", "null"] }, created_at: text,
};
const resultSchema = { type: "object", properties: { judgments: { type: "array", items: { type: "object", properties: judgmentProperties, required: Object.keys(judgmentProperties) } } }, required: ["judgments"] };

/** The home page's next step. Its options are the offers plugins declare, so its default rule is assembled from the effective Manifests. */
const HOME_DOCK_TITLE_KEY = "workbench.home.judgment-use.title";
export const homeDockUse: JudgmentUse = {
  use_id: HOME_DOCK_USE_ID, title: "Home next steps", title_text: { key: HOME_DOCK_TITLE_KEY },
  description: "Recommend next steps from the content of a Home item and keep the judgment. The person chooses what to run.", description_text: { key: "workbench.home.judgment-use.description" },
  trigger: "When a plugin item reaches Home or the person asks to evaluate it again; only for the object kinds the chosen rule declares", trigger_text: { key: "workbench.home.judgment-use.trigger" },
  subject_kinds: [], option_source: "subject-offers",
};
/** Home's place in the lists of where rules are used, as this caller reads it. */
const homeSlotTitle = (caller: ActionCallContext): string => modelReadsAction(caller) ? homeDockUse.title : readWorkbenchText(HOME_DOCK_TITLE_KEY);
const HOME_JUDGE_PERMISSIONS = ["home:read", "model:invoke"];

const define = <O>() => <const S extends ActionSchema>(id: string, title: string, description: string, operation: ActionShape, input: S, output: ActionSchema,
  permissions: string[], execution?: ActionDefinition["action"]["execution"]) =>
  createActionDefinition<InferActionInput<S>, O>(id, operation, {
    title, description, ...(execution ? { execution } : {}), audiences: ["user", "agent", "workflow", "mcp"], permissions,
    subject_kinds: [], input_schema: input, output_schema: output,
    ...(id === "home.judgment.evaluate" ? { scheduling: "concurrent" as const } : {}),
  });

export const homeActions = {
  ...homeEventActions,
  ...homeOfferActions,
  readJudgment: define<HomeJudgmentState>()("home.judgment.read", "首页判断规则", "Read the project home rule, selectable rules, eligible capabilities and the rule in use. No model call.", "query", empty, {
    type: "object", properties: {
      function_key: { type: ["string", "null"] }, functions: { type: "array", items: { type: "object", properties: { function_key: text, name: text }, required: ["function_key", "name"] } },
      capabilities: { type: "array", items: { type: "object" } }, slot: { type: ["object", "null"] },
    }, required: ["function_key", "functions", "capabilities", "slot"],
  }, ["home:read"]),
  writeJudgment: define<{ function_key: string | null }>()("home.judgment.write", "设置首页判断", "Use a rule on this project's home page. Clear function_key to disable judgment. Existing events are not reevaluated.", "local_write", {
    type: "object", properties: { function_key: { type: ["string", "null"] } }, required: ["function_key"],
  }, { type: "object", properties: { function_key: { type: ["string", "null"] } }, required: ["function_key"] }, ["home:write"]),
  evaluate: define<HomeRecommendations>()("home.judgment.evaluate", "重新判断首页事项", "Apply the enabled home rule to each of 1 to 20 supplied events. Save and return new judgments. Uses a model and may incur charges. Unavailable when home judgment is disabled.", "local_write", {
    type: "object", properties: { subjects: { type: "array", minItems: 1, maxItems: 20, items: subjectSchema } }, required: ["subjects"],
  }, resultSchema, HOME_JUDGE_PERMISSIONS, { cost: "metered" }),
  recommendations: define<HomeRecommendations>()("home.recommendations.read", "当前首页建议", "Read existing recommendations and available actions for accessible home events. Return an empty list when no rule is active. No model call or reevaluation.", "query", empty, resultSchema, ["home:read"]),
};

/** Read one sentence into a repeat rule, for the editor every plugin shares. */
const HOME_PLATFORM_ACTIONS: readonly ActionDefinition[] = [recurrenceReadAction];

/** All Home provider permissions (defined in `local-provider-permissions.ts` to keep `local-owner-permissions.ts` cycle-free). */
export const homeDockSlotId = (project: string) => `${HOME_DOCK_USE_ID}:${project}`;

/** The home page's place in the list of where rules are used, and choosing a rule for it. */
export const homeSlotActions = defineJudgmentSlotActions(homeDockUse,
  { capability_id: "home.judgment.slots", title: "首页判断的位置", description: "List where this project's home page uses a judgment rule and which one it uses.", permissions: ["home:read"] },
  { capability_id: "home.judgment.slots.change", title: "首页用哪条判断规则", description: "Use a rule on this project's home page, or stop using one. Existing events are not reevaluated.", permissions: ["home:write"], scheduling: "concurrent" });

/** Home owns its judgment; Functions keeps its saved slot and history. */
export interface HomeJudgmentServices {
  actions: HostActionClient; asking?: JudgmentUsePorts["asking"]; functions?: FunctionsHostOptions;
  pageDrafts?: Pick<DraftReferences, "handlers">;
  /** A running Host owns this connection; standalone callers use a scoped service. */
  readFunctions?: FunctionsActionPorts["read"];
  /** Whether the project reaches the plugin behind a provider (`projectPluginJudge`), so an unavailable source the project lists is shown instead of taken for one it does not have. */
  projectPlugins?: (projectId: string) => Promise<(pluginId: string) => boolean | undefined>;
}

/** The home provider's judgment uses, and every action it may register (with the Home's pages and drafts): reserved from the Host's start (`platformActions()`). */
export const HOME_JUDGMENT_USES: readonly JudgmentUse[] = [homeDockUse];
export const HOME_PROVIDER_DEFINITIONS: readonly ActionDefinition[] = [...Object.values(homeActions), ...Object.values(homeSlotActions), ...HOME_PLATFORM_ACTIONS, ...Object.values(draftReferenceActions)];

const offerRevision = (offers: HomeActionOffer[]) => createHash("sha256").update(canonicalJsonText(offers
  .map(({ recommendation_key, source, action, input }) => ({ recommendation_key, source, action, input }))
  .sort((a, b) => compareCodeUnits(a.recommendation_key!, b.recommendation_key!)))!).digest("hex");

const referenceAvailable = (directory: readonly ActionView[], reference: ActionReference) => directory.some(action =>
  action.capability_id === reference.capability_id
  && action.provider.provider_id === reference.provider_id && action.availability.available);

/** The home page's slot with its rule chosen: what a judgment is made under. */
type ChosenSlot = JudgmentSlot & { readonly rule: ExactActionReference; readonly revision: string };

interface HomeDockRuntime {
  readonly projectId: string;
  readonly services: HomeJudgmentServices;
  readonly read: FunctionsActionPorts["read"];
  readonly judgments: ProjectJudgments;
  readonly onRecorded: (judgment: JudgmentRecord, caller: ActionCallContext) => void;
  slot(): ChosenSlot | null;
  resolve(subject: HomeSubject, caller: ActionCallContext): Promise<HomeSubjectContext>;
  assertSubjectFits(subject: HomeSubject, caller: ActionCallContext): Promise<ActionView>;
  prepareOffers(subject: HomeSubject, caller: ActionCallContext, request_id: string): Promise<HomeActionOffer[]>;
}
const declaredDock = { use: homeDockUse, owner: HOME_PROVIDER_ID };

async function recordHomeDockJudgment(
  dock: HomeDockRuntime,
  caller: ActionExecutionContext,
  state: HomeSubjectState,
  slot: ChosenSlot,
  result: { status: "ok" | "needs_review"; suggested_behavior_ids: readonly string[]; error_code?: string; config_hash?: string },
) {
  const selected = result.status === "ok" ? [...new Set(result.suggested_behavior_ids)] : [];
  if (selected.some(key => !state.offers.some(offer => offer.recommendation_key === key))) {
    result = { ...result, status: "needs_review", suggested_behavior_ids: [], error_code: "actions.recommendation_unavailable" };
  }
  const chosen = state.offers.filter(offer => result.status === "ok" && selected.includes(offer.recommendation_key!));
  // The subject must still be there and readable by this caller; gone or no longer readable, nothing is recorded (C-09).
  await dock.resolve(state, caller).catch(error => {
    if (error instanceof ActionError && error.code === "actions.subject_unavailable") throw new ActionError("actions.subject_changed", "Home subject or its source is no longer available", { text_key: "workbench.home.error.item-changed" });
    throw error;
  });
  // The subject, its offers or the rule edited while the model answered leave the judgment the model's, paid for: it is recorded with
  // the provenance it was made under and stays history, as `recommendations` shows only judgments that still match (decision 70, D-34).
  await caller.beforeEffect();
  await caller.validate_authority?.(state.reader);
  await caller.validate_authority?.(slot.rule);
  for (const offer of chosen) { await caller.validate_authority?.(offer.source); await caller.validate_authority?.(offer.action); }
  const directory = await dock.services.actions.discover(caller);
  if (!referenceAvailable(directory, state.reader) || !referenceAvailable(directory, slot.rule)) throw new ActionError("actions.provider_changed", "Home judgment or subject provider unavailable", { text_key: "workbench.home.error.source-changed" });
  // Turned off or given another rule: no longer this slot's answer (C-09).
  if (!sameSlotRule(dock.slot(), slot.rule)) throw new ActionError("actions.binding_changed", "Home judgment rule was disabled or replaced", { text_key: "workbench.home.error.rule-changed" });
  for (const reference of [state.reader, slot.rule, ...chosen.flatMap(offer => [offer.source, offer.action])]) {
    requireSynchronous(caller.assert_authority_current?.(reference, HOME_JUDGE_PERMISSIONS), "Final authority check must be synchronous");
  }
  const ruleKey = ruleFunctionKey(slot.rule);
  const judgment = dock.read(service => service.recordUseJudgment({
    function_key: ruleKey ?? slot.rule.capability_id,
    function_config_hash: ruleKey ? result.config_hash : undefined,
    subject: { kind: state.kind, id: state.id, project_id: dock.projectId }, use_id: HOME_DOCK_USE_ID,
    outcome: result.status, suggested_behavior_ids: result.status === "ok" ? selected : [], error_code: result.error_code ?? null,
    provenance: {
      slot_id: slot.slot_id, slot_revision: slot.revision, function: slot.rule, subject_revision: state.revision,
      offer_request_id: state.request_id, offer_revision: offerRevision(chosen),
    },
  }));
  dock.onRecorded(judgment, caller);
  return judgment;
}

/** One event judged from start to end: what it says and what can be done with it now, the rule's answer, and the record of it. */
async function judgeHomeSubject(dock: HomeDockRuntime, caller: ActionExecutionContext, subject: HomeSubject): Promise<JudgmentRecord> {
  const slot = dock.slot();
  if (!slot?.enabled) throw new ActionError("actions.binding_missing", "No home judgment rule is enabled", { text_key: "workbench.home.error.rule-missing" });
  const keys = judgmentRecommendationKeys(await dock.assertSubjectFits(subject, caller))!;
  // Its text goes to the judgment's model: one the person keeps from AI is not judged.
  const context = await dock.resolve(subject, { ...caller, for_model: true }), request_id = randomUUID();
  const offers = (await dock.prepareOffers(subject, caller, request_id)).filter(offer => keys.includes(offer.recommendation_key!));
  if (!offers.length) throw new ActionError("actions.subject_unavailable", "No action can be recommended for this subject", { text_key: "workbench.home.error.no-offers" });
  const state: HomeSubjectState = { ...context, request_id, offers };
  // The judgment already supplies the meaning of every choice. Only its currently usable options belong in the item data.
  const content = JSON.stringify({ content: context.content, offers: offers.map(({ offer_id, recommendation_key }) => ({ offer_id, recommendation_key })) });
  let result: Parameters<typeof recordHomeDockJudgment>[4];
  try { result = await dock.judgments.judge(caller, declaredDock, slot.rule, content); }
  catch (error) {
    caller.signal?.throwIfAborted();
    // With no model to ask, or a rule edited or withdrawn meanwhile, there was no judgment, so nothing is recorded as one.
    if (judgmentNotAnswered(error)) throw error;
    result = { status: "needs_review", suggested_behavior_ids: [], error_code: error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : "actions.judgment_failed" };
  }
  return recordHomeDockJudgment(dock, caller, state, slot, result);
}

async function readHomeDockRecommendations(dock: HomeDockRuntime, caller: ActionCallContext): Promise<HomeRecommendations> {
  const slot = dock.slot();
  if (!slot?.enabled) return { judgments: [] };
  try { await dock.judgments.check(caller, declaredDock, slot.rule); } catch (error) {
    caller.signal?.throwIfAborted();
    if (error instanceof ActionError) return { judgments: [] };
    throw error;
  }
  const candidates = dock.read(service => service.latestUseJudgments(dock.projectId, HOME_DOCK_USE_ID, null));
  const judgments: JudgmentRecord[] = [];
  const readers = new Map<string, ActionReference>();
  const selectedOffers = new Map<string, HomeActionOffer[]>();
  for (const latest of candidates) {
    const provenance = latest.provenance;
    if (!provenance?.offer_request_id || !provenance.offer_revision || provenance.slot_id !== slot.slot_id || provenance.slot_revision !== slot.revision
      || !sameSlotRule(slot, provenance.function)) continue;
    try {
      await dock.assertSubjectFits(latest.subject, caller);
      const current = await dock.resolve(latest.subject, caller);
      const offers = (await dock.prepareOffers(latest.subject, caller, provenance.offer_request_id)).filter(offer => latest.suggested_behavior_ids.includes(offer.recommendation_key!));
      if (current.revision === provenance.subject_revision && offers.length === latest.suggested_behavior_ids.length
        && offerRevision(offers) === provenance.offer_revision) {
        judgments.push(latest); readers.set(latest.judgment_id, current.reader); selectedOffers.set(latest.judgment_id, offers);
      }
    } catch {
      caller.signal?.throwIfAborted();
      // Missing, changed or ungranted source objects remain history only.
    }
  }
  const authorized: JudgmentRecord[] = [];
  for (const judgment of judgments) {
    try {
      await caller.validate_authority?.(readers.get(judgment.judgment_id)!);
      await caller.validate_authority?.(slot.rule);
      for (const offer of selectedOffers.get(judgment.judgment_id)!) {
        await caller.validate_authority?.(offer.source); await caller.validate_authority?.(offer.action);
      }
      authorized.push(judgment);
    } catch { caller.signal?.throwIfAborted(); }
  }
  const directory = await dock.services.actions.discover(caller);
  // With no model to ask again, what was judged before still stands.
  const rule = directory.find(action => sameActionRef(slot.rule, { ...action, provider_id: action.provider.provider_id }));
  if (!rule || !rule.availability.available && rule.availability.code !== "actions.model_required") return { judgments: [] };
  if (subjectOfferMismatch(rule, directory)) return { judgments: [] };
  if (!sameSlotRule(dock.slot(), slot.rule) || dock.slot()?.revision !== slot.revision) return { judgments: [] };
  return { judgments: authorized.filter(judgment => referenceAvailable(directory, readers.get(judgment.judgment_id)!)) };
}

/** The slot as the lists of places show it: a home page always has one, with or without a rule. */
const homeSlots = (dock: HomeDockRuntime, caller: ActionCallContext) => {
  const slot = dock.slot(), empty = { slot_id: homeDockSlotId(dock.projectId), rule: null, enabled: false, revision: null };
  return { use_id: HOME_DOCK_USE_ID, slots: [{ ...(slot ?? empty), title: homeSlotTitle(caller), href: homeHref(dock.projectId) }] };
};
const homeHref = (projectId: string) => `/projects/${encodeURIComponent(projectId)}/`;

async function changeHomeSlot(dock: HomeDockRuntime, caller: ActionExecutionContext, change: { rule?: ExactActionReference; enabled: boolean }): Promise<void> {
  const rule = change.rule ?? dock.slot()?.rule;
  if (!rule) throw new ActionError("actions.binding_missing", "No home judgment rule selected", { text_key: "workbench.home.error.rule-missing" });
  if (change.enabled) await dock.judgments.check(caller, declaredDock, rule);
  await caller.beforeEffect();
  dock.read(service => service.saveJudgmentSlot(HOME_DOCK_USE_ID, dock.projectId, { rule, enabled: change.enabled }));
}

export function homeActionProvider(home: string, projectId: string, services: HomeJudgmentServices, onRecorded: (judgment: JudgmentRecord, caller: ActionCallContext) => void): ActionProviderRegistration {
  const read = services.readFunctions ?? (<T>(operation: Parameters<typeof withFunctionsService<T>>[1]) => withFunctionsService(home, operation, services.functions));
  const judgments = createProjectJudgments({ actions: services.actions, ...(services.asking && { asking: services.asking }), read, modelAvailable: () => functionsModelAvailable(home, services.functions), homeDirectory: home });
  const slot = (): ChosenSlot | null => {
    const stored = read(service => service.judgmentSlot(HOME_DOCK_USE_ID, projectId));
    return stored && { ...stored, slot_id: homeDockSlotId(projectId), title: homeDockUse.title, href: homeHref(projectId) };
  };
  const resolve = async (subject: HomeSubject, caller: ActionCallContext): Promise<HomeSubjectContext> => {
    const { context, reader } = await resolveActionSubject(services.actions, caller, subject);
    // Pin both original reader identity and the actual content. The owner revision
    // can include related objects and must not stand in for provider identity.
    const revision = createHash("sha256").update(JSON.stringify([reader.capability_id, reader.provider_id,
      context.subject.kind, context.subject.id, context.revision, context.title, context.content, context.truncated,
      (context.attached_to ?? []).map(item => JSON.stringify([item.kind, item.id])).sort()])).digest("hex");
    return { ...subject, content: [context.title, context.content].filter(Boolean).join("\n"), revision, reader };
  };
  const assertSubjectFits = async (subject: HomeSubject, caller: ActionCallContext) => {
    const value = slot();
    if (!value?.enabled) throw new ActionError("actions.binding_missing", "No home judgment rule is enabled", { text_key: "workbench.home.error.rule-missing" });
    const fn = await exactActionView(services.actions, caller, value.rule);
    if (!fn?.availability.available) throw new ActionError("actions.binding_changed", "Home judgment function unavailable", { text_key: "workbench.home.error.rule-unavailable" });
    if (fn.action.subject_kinds.length && !fn.action.subject_kinds.includes(subject.kind)) throw new ActionError("actions.subject_incompatible", "Home rule does not accept this subject kind", { text_key: "workbench.home.error.rule-incompatible" });
    return fn;
  };
  // The Dock's options are the contextual service's prepared subject offers (specs/archive/contextual-interaction §6.4.3): the
  // same offers, keys and checks the context row and the Assistant's starting points use.
  const prepareOffers = async (subject: HomeSubject, caller: ActionCallContext, request_id: string): Promise<HomeActionOffer[]> => {
    const result = await prepareSubjectOffers(callerDirectory(services.actions, caller), { subject: { kind: subject.kind, id: subject.id }, request_id });
    return result.offers.filter(offer => offer.availability.available && offer.recommendation_key);
  };
  const dock: HomeDockRuntime = { projectId, services, read, judgments, onRecorded, slot, resolve, assertSubjectFits, prepareOffers };
  return {
    provider: { provider_id: HOME_PROVIDER_ID, title: "首页", title_text: { owner: "workbench", key: "workbench.provider.home" }, kind: "system", project_id: projectId },
    definitions: [...Object.values(homeActions), ...Object.values(homeSlotActions), ...HOME_PLATFORM_ACTIONS, ...(services.pageDrafts ? Object.values(draftReferenceActions) : [])],
    judgment_uses: HOME_JUDGMENT_USES,
    handlers: [
      ...(services.pageDrafts?.handlers() ?? []),
      recurrenceReadHandler(home),
      ...createHomeOfferHandlers(services.actions),
      ...createHomeEventHandlers(services.actions, homeActions.recommendations, services.projectPlugins),
      bindActionHandler(homeActions.readJudgment, async (_input, caller) => {
        const usable = (await judgments.rules(caller, declaredDock)).filter(rule => rule.fits), directory = await services.actions.discover(caller);
        const capabilities = usable.flatMap(rule => {
          const view = directory.find(item => sameActionRef(rule.reference, { ...item, provider_id: item.provider.provider_id }));
          return view ? [judgmentViewForCaller(caller, view)] : [];
        });
        const current = slot();
        return {
          function_key: current?.enabled ? ruleFunctionKey(current.rule) : null, capabilities,
          slot: current && { ...current, title: homeSlotTitle(caller) },
          functions: usable.flatMap(rule => rule.function_key ? [{ function_key: rule.function_key, name: rule.title }] : []),
        };
      }),
      bindActionHandler(homeActions.writeJudgment, async (input, caller) => {
        const key = input.function_key?.trim() || null;
        if (!key) { if (slot()) await changeHomeSlot(dock, caller, { enabled: false }); }
        else {
          const rule = read(service => service.getByKey(key, projectId));
          if (!rule) throw new ActionError("actions.binding_invalid", "No judgment rule selected", { text_key: "workbench.home.error.choose-rule" });
          await changeHomeSlot(dock, caller, { rule: ruleFunctionReference(rule), enabled: true });
        }
        return { function_key: key };
      }),
      bindActionHandler(homeSlotActions.slots, (_input, caller) => homeSlots(dock, caller)),
      bindActionHandler(homeSlotActions.change, async (input, caller) => {
        if (input.slot_id !== homeDockSlotId(projectId)) throw new ActionError("actions.binding_missing", "Not a place on this project's home page", { text_key: "common.error.invalid" });
        await changeHomeSlot(dock, caller, input);
        return homeSlots(dock, caller);
      }),
      bindActionHandler(homeActions.evaluate, async (input, caller) => {
        const subjects = [...new Map(input.subjects.map(subject => [JSON.stringify([subject.kind, subject.id]), subject])).values()];
        for (const subject of subjects) { await assertSubjectFits(subject, caller); await resolve(subject, { ...caller, for_model: true }); }
        const records: JudgmentRecord[] = [];
        const authority = { ...caller, ...retainActionAuthority(caller, { ...homeActions.evaluate, provider_id: HOME_PROVIDER_ID }, caller.beforeEffect) };
        for (const subject of subjects) records.push(await judgeHomeSubject(dock, authority, subject));
        return { judgments: records };
      }, { availability: () => {
        const current = slot();
        if (!current?.enabled) return { available: false, code: "actions.binding_required", reason: "Home has no enabled judgment rule", text_key: "workbench.home.error.rule-missing" };
        return judgments.available(current.rule);
      } }),
      bindActionHandler(homeActions.recommendations, (_input, caller) => readHomeDockRecommendations(dock, caller)),
    ],
  };
}

export interface HomeDockHttpOptions { actions: BoundActionClient; invalidateWebView(): void }

/** Retains the public URL; configuration and discovery use the same system actions as other callers. */
export async function handleHomeDockJudgmentHttp(request: IncomingMessage, response: ServerResponse, url: URL,
  options: HomeDockHttpOptions): Promise<boolean> {
  if (["/api/home/actions/choices", "/api/home/actions/prepare", "/api/home/actions/execute"].includes(url.pathname) && request.method === "POST") {
    try {
      const body: unknown = await readLocalWebBody(request);
      const result = url.pathname.endsWith("/choices") ? await options.actions.invoke(homeActions.choices, body as { subject_kind?: string }) : url.pathname.endsWith("/execute")
        ? await options.actions.invoke(homeActions.execute, body as HomeOfferExecutionInput)
        : await options.actions.invoke(homeActions.offers, body as SubjectOffersInput);
      if (url.pathname.endsWith("/execute")) options.invalidateWebView();
      sendLocalWebJson(response, 200, result);
    } catch (error) {
      sendLocalWebRefusal(response, error);
    }
    return true;
  }
  if (url.pathname !== "/api/home/dock-judgment" || !["GET", "POST"].includes(request.method ?? "")) return false;
  try {
    if (request.method === "POST") {
      const functionKey = parseRuleKey(await readLocalWebBody(request));
      if (functionKey === undefined) throw new ActionError("actions.input_invalid", "Expected a published function or an empty selection", { text_key: "workbench.home.error.choose-function" });
      await options.actions.invoke(homeActions.writeJudgment, { function_key: functionKey });
      options.invalidateWebView();
    }
    sendLocalWebJson(response, 200, await options.actions.invoke(homeActions.readJudgment, {}));
  } catch (error) {
    sendLocalWebRefusal(response, error);
  }
  return true;
}
