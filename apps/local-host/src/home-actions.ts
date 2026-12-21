import { draftReferenceActions, type DraftReferences } from "./contextual/contextual-service.js";
import { resolveActionSubject, canonicalJsonText, compareCodeUnits, createActionDefinition, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import { homeOfferActions, createHomeOfferHandlers, type HomeActionOffer } from "./home-offer-actions.js";
import { callerDirectory, prepareSubjectOffers } from "./contextual/contextual-service.js";
import { homeEventActions, createHomeEventHandlers } from "./home-event-actions.js";
import type { HostActionClient } from "./local-host-project-line.js";
import { createHash, randomUUID } from "node:crypto";
import { judgmentRecommendationKeys, subjectOfferMismatch } from "@molis-ai/molis-work-kernel";
import { judgmentViewForCaller, modelReadsAction, ActionError, bindActionHandler, exactActionView, sceneConfigurationActions, requireSynchronous, ACTION_SUBJECT_SCHEMA, type ActionSubject, retainActionAuthority, type ActionSchema, type InferActionInput, type ActionCallContext, type ActionDefinition, type ActionProviderRegistration, type ActionReference,
  type ActionSceneBinding, type ActionSceneClient, type ActionSceneDefinition, type ActionSceneHandlerBinding, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { HOME_DOCK_SCENE_ID, type JudgmentRecord, type JudgmentRuleRecord } from "@molis-ai/molis-work-contracts/modules/functions";
import { ruleFunctionKey, ruleFunctionReference, type FunctionsActionPorts } from "@molis-ai/molis-work-module-judgment-rules";
import { withFunctionsService, type FunctionsHostOptions } from "./judgment-rules-host.js";

import { HOME_ACTION_PERMISSIONS, HOME_PROVIDER_ID } from "./local-provider-permissions.js";
export { HOME_ACTION_PERMISSIONS, HOME_PROVIDER_ID };

type HomeSubject = ActionSubject;
interface HomeSubjectContext extends HomeSubject { content: string; revision: string; reader: ActionReference }
interface HomeSubjectState extends HomeSubjectContext { request_id: string; offers: HomeActionOffer[] }
interface HomeJudgmentState {
  function_key: string | null; functions: { function_key: string; name: string }[];
  capabilities: ActionView[]; binding: ActionSceneBinding | null;
}
interface HomeRecommendations { judgments: JudgmentRecord[] }
const empty = { type: "object", properties: {} } as const;
const text = { type: "string" };
const subjectSchema = ACTION_SUBJECT_SCHEMA;
const judgmentProperties = { judgment_id: text, function_key: text, function_config_hash: { type: ["string", "null"] },
  subject: { type: "object", properties: { kind: { type: "string", minLength: 1 }, id: text, project_id: text }, required: ["kind", "id", "project_id"] },
  scene_id: { const: HOME_DOCK_SCENE_ID }, outcome: { enum: ["ok", "needs_review"] },
  suggested_behavior_ids: { type: "array", items: text }, error_code: { type: ["string", "null"] }, created_at: text };
const resultSchema = { type: "object", properties: { judgments: { type: "array", items: { type: "object", properties: judgmentProperties, required: Object.keys(judgmentProperties) } } }, required: ["judgments"] };

export const homeDockScene: ActionSceneDefinition = {
  scene_id: HOME_DOCK_SCENE_ID, version: 1, title: "首页下一步",
  description: "根据首页事项内容推荐下一步，保留判断记录，由用户选择执行。",
  trigger: "插件事项到达或用户重新判断；按所选规则声明的对象类型适用", scope: "project", subject_kinds: [],
  permissions: ["home:read", "model:invoke"], configuration_permissions: ["home:write"], event_schema: subjectSchema,
  input_schema: { type: "object", properties: { content: { type: "string", minLength: 1 } }, required: ["content"] },
  result_type: "molis.behavior-recommendation.v1", recommendation_source: "subject-offers",
  // The Host assembles this scene's default rule in the Home's Functions library from effective plugin manifests.
  // The shared scene service checks the rule's complete finite set against the
  // current declared choices. The consumer checks actual object inputs as well.
  result_schema: { type: "object", properties: { status: { enum: ["ok", "needs_review"] },
    suggested_behavior_ids: { type: "array", items: {} } }, required: ["status", "suggested_behavior_ids"] },
};
const define = <O>() => <const S extends ActionSchema>(id: string, title: string, description: string, operation: ActionShape, input: S, output: ActionSchema,
  permissions: string[], requiredScene?: { scene_id: string; version: number }, execution?: ActionDefinition["action"]["execution"]) =>
  createActionDefinition<InferActionInput<S>, O>(id, operation, {
    title, description, ...(execution ? { execution } : {}), audiences: ["user", "agent", "workflow", "mcp"], permissions,
    ...(requiredScene ? { required_scene: requiredScene } : {}), subject_kinds: [], input_schema: input, output_schema: output,
    ...(id === "home.judgment.evaluate" ? { scheduling: "concurrent" as const } : {}),
  });
export const homeActions = {
  ...homeEventActions,
  ...homeOfferActions,
  readJudgment: define<HomeJudgmentState>()("home.judgment.read", "首页判断规则", "Read the project home rule, selectable rules, eligible capabilities and current binding. No model call.", "query", empty, {
    type: "object", properties: { function_key: { type: ["string", "null"] }, functions: { type: "array", items: { type: "object", properties: { function_key: text, name: text }, required: ["function_key", "name"] } },
      capabilities: { type: "array", items: { type: "object" } }, binding: { type: ["object", "null"] } }, required: ["function_key", "functions", "capabilities", "binding"],
  }, ["home:read"]),
  writeJudgment: define<{ function_key: string | null }>()("home.judgment.write", "设置首页判断", "Bind a rule to this project's home page. Clear function_key to disable judgment. Change the binding only, without reevaluating events.", "local_write", {
    type: "object", properties: { function_key: { type: ["string", "null"] } }, required: ["function_key"],
  }, { type: "object", properties: { function_key: { type: ["string", "null"] } }, required: ["function_key"] }, ["home:write"]),
  evaluate: define<HomeRecommendations>()("home.judgment.evaluate", "重新判断首页事项", "Apply the enabled home rule to each of 1 to 20 supplied events. Save and return new judgments. Uses a model and may incur charges. Unavailable when home judgment is disabled.", "local_write", {
    type: "object", properties: { subjects: { type: "array", minItems: 1, maxItems: 20, items: subjectSchema } }, required: ["subjects"],
  }, resultSchema, [...homeDockScene.permissions], homeDockScene, { cost: "metered" }),
  recommendations: define<HomeRecommendations>()("home.recommendations.read", "当前首页建议", "Read existing recommendations and available actions for accessible home events. Return an empty list when no rule is active. No model call or reevaluation.", "query", empty, resultSchema, ["home:read"]),
};
/** All Home provider permissions (defined in `local-provider-permissions.ts` to keep `local-owner-permissions.ts` cycle-free). */
export const homeDockBindingId = (project: string) => `${HOME_DOCK_SCENE_ID}:${project}`;

const sameRule = (left: ActionSceneBinding | null, right: ActionSceneBinding) => !!left?.enabled && left.binding_id === right.binding_id
  && left.function.capability_id === right.function.capability_id && left.function.provider_id === right.function.provider_id;
const sameBinding = (left: ActionSceneBinding | null, right: ActionSceneBinding) => sameRule(left, right) && left!.revision === right.revision;

/** Home owns its consumption contract; Functions remains the owner of saved bindings and history. */
export interface HomeSceneServices {
  actions: HostActionClient; scenes: ActionSceneClient; functions?: FunctionsHostOptions;
  pageDrafts?: Pick<DraftReferences, "handlers">;
  /** A running Host owns this connection; standalone scene callers use a scoped service. */
  readFunctions?: FunctionsActionPorts["read"];
  /** Whether the project reaches the plugin behind a provider (`projectPluginJudge`), so an unavailable source the project lists is shown instead of taken for one it does not have. */
  projectPlugins?: (projectId: string) => Promise<(pluginId: string) => boolean | undefined>;
}

/** The home provider's scenes, and every action it may register (with the Home's pages and drafts, and its scenes' configuration): reserved from the Host's start (`platformActions()`). */
export const HOME_SCENES: readonly ActionSceneDefinition[] = [homeDockScene];
// The platform always names itself when it reaches its own scene (user decision 94 lets plugins offer same-named scenes).
const homeDockRef = { scene_id: HOME_DOCK_SCENE_ID, version: homeDockScene.version, provider_id: HOME_PROVIDER_ID } as const;
const isHomeDock = (value: { scene_id: string; scene_provider_id?: string }) => value.scene_id === HOME_DOCK_SCENE_ID && value.scene_provider_id === HOME_PROVIDER_ID;
/** The Home Dock's usage row of one binding, the one way every Home Dock path reads it. */
const homeDockUsage = async (scenes: ActionSceneClient, caller: ActionCallContext, bindingId: string) =>
  (await scenes.usages(caller)).find(value => isHomeDock(value) && value.binding_id === bindingId);
export const HOME_PROVIDER_DEFINITIONS: readonly ActionDefinition[] = [...Object.values(homeActions), ...Object.values(draftReferenceActions),
  ...HOME_SCENES.flatMap(scene => Object.values(sceneConfigurationActions(scene)))];

export function homeActionProvider(home: string, projectId: string, services: HomeSceneServices, onRecorded: (judgment: JudgmentRecord, caller: ActionCallContext) => void): ActionProviderRegistration {
  const read = services.readFunctions ?? (<T>(operation: Parameters<typeof withFunctionsService<T>>[1]) => withFunctionsService(home, operation, services.functions));
  const bindingFor = (rule: JudgmentRuleRecord): ActionSceneBinding => ({ binding_id: homeDockBindingId(projectId), scene_id: HOME_DOCK_SCENE_ID,
    scene_version: 1, project_id: projectId, function: ruleFunctionReference(rule), enabled: true,
    title: homeDockScene.title, href: `/projects/${encodeURIComponent(projectId)}/` });
  const binding = (): ActionSceneBinding | null => read(service => service.actionSceneBinding(HOME_DOCK_SCENE_ID, projectId));
  const modelTitle = "Home next steps";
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
    const value = binding();
    if (!value?.enabled) throw new ActionError("actions.binding_missing", "No home judgment rule is enabled", { text_key: "workbench.home.error.rule-missing" });
    const fn = await exactActionView(services.actions, caller, value.function);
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
  // The same offer may be shown in several languages. Its pinned provider, target, key and complete input determine freshness.
  const offerRevision = (offers: HomeActionOffer[]) => createHash("sha256").update(canonicalJsonText(offers
    .map(({ recommendation_key, source, action, input }) => ({ recommendation_key, source, action, input }))
    .sort((a, b) => compareCodeUnits(a.recommendation_key!, b.recommendation_key!)))!).digest("hex");
  const referenceAvailable = (directory: readonly ActionView[], reference: ActionReference) => directory.some(action =>
    action.capability_id === reference.capability_id
    && action.provider.provider_id === reference.provider_id && action.availability.available);
  const record = async (caller: ActionCallContext, state: HomeSubjectState, value: ActionSceneBinding,
    result: { status: "ok" | "needs_review"; suggested_behavior_ids: string[]; error_code?: string; config_hash?: string }) => {
    const selected = result.status === "ok" ? [...new Set(result.suggested_behavior_ids)] : [];
    if (selected.some(key => !state.offers.some(offer => offer.recommendation_key === key))) {
      result = { ...result, status: "needs_review", suggested_behavior_ids: [], error_code: "actions.recommendation_unavailable" };
    }
    const chosen = state.offers.filter(offer => result.status === "ok" && selected.includes(offer.recommendation_key!));
    const usage = await homeDockUsage(services.scenes, caller, value.binding_id);
    if (!usage?.availability.available) throw new ActionError("actions.binding_changed", "Home judgment binding is no longer available", { text_key: "workbench.home.error.reevaluate" });
    // The subject must still be there and readable by this caller; gone or no longer readable, nothing is recorded (C-09).
    await resolve(state, caller).catch(error => {
      if (error instanceof ActionError && error.code === "actions.subject_unavailable") throw new ActionError("actions.subject_changed", "Home subject or its source is no longer available", { text_key: "workbench.home.error.item-changed" });
      throw error;
    });
    // The subject, its offers or the rule edited while the model answered leave the judgment the model's, paid for: it is recorded with
    // the provenance it was made under and stays history, as `recommendations` shows only judgments that still match (decision 70, D-34).
    await caller.validate_authority?.(state.reader);
    await caller.validate_authority?.(value.function);
    for (const offer of chosen) { await caller.validate_authority?.(offer.source); await caller.validate_authority?.(offer.action); }
    const directory = await services.actions.discover(caller);
    if (!referenceAvailable(directory, state.reader) || !referenceAvailable(directory, value.function)) throw new ActionError("actions.provider_changed", "Home judgment or subject provider unavailable", { text_key: "workbench.home.error.source-changed" });
    // Turned off or pointed at another rule: no longer this binding's answer (C-09).
    if (!sameRule(binding(), value)) throw new ActionError("actions.binding_changed", "Home judgment rule was disabled or replaced", { text_key: "workbench.home.error.rule-changed" });
    for (const reference of [state.reader, value.function, ...chosen.flatMap(offer => [offer.source, offer.action])]) requireSynchronous(caller.assert_authority_current?.(reference, homeDockScene.permissions), "Final authority check must be synchronous");
    const ruleKey = ruleFunctionKey(value.function);
    const judgment = read(service => service.recordSceneJudgment({ function_key: ruleKey ?? value.function.capability_id,
      function_config_hash: ruleKey ? result.config_hash : undefined,
      subject: { kind: state.kind, id: state.id, project_id: projectId }, scene_id: HOME_DOCK_SCENE_ID,
      outcome: result.status, suggested_behavior_ids: result.status === "ok" ? selected : [], error_code: result.error_code ?? null,
      scene_provenance: { binding_id: value.binding_id, binding_revision: value.revision!, function: value.function, subject_revision: state.revision,
        offer_request_id: state.request_id, offer_revision: offerRevision(chosen) },
    }));
    onRecorded(judgment, caller);
    return judgment;
  };
  const handler: ActionSceneHandlerBinding = {
    scene_id: HOME_DOCK_SCENE_ID, version: 1, bindings: () => { const value = binding(); return value ? [value] : []; },
    targets: caller => { const value = binding(); return [{ binding_id: homeDockBindingId(projectId), title: modelReadsAction(caller) ? modelTitle : homeDockScene.title,
      href: `/projects/${encodeURIComponent(projectId)}/`, revision: value?.revision ?? null }]; },
    bind: (caller, value) => {
      if (!caller.permissions.includes("home:write")) throw new ActionError("actions.forbidden", "Missing home rule write permission", { text_key: "workbench.home.error.rule-permission" });
      if (value.binding_id !== homeDockBindingId(projectId)) throw new ActionError("actions.binding_invalid", "Home binding belongs to another project", { text_key: "common.error.invalid" });
      read(service => service.saveActionSceneBinding(projectId, value));
    },
    prepare: async (caller, event) => {
      const subject = event as HomeSubject;
      const fn = await assertSubjectFits(subject, caller);
      const keys = judgmentRecommendationKeys(fn)!;
      const context = await resolve(subject, caller);
      const request_id = randomUUID();
      const offers = (await prepareOffers(subject, caller, request_id)).filter(offer => keys.includes(offer.recommendation_key!));
      if (!offers.length) throw new ActionError("actions.subject_unavailable", "No action can be recommended for this subject", { text_key: "workbench.home.error.no-offers" });
      // The judgment already supplies the meaning of every choice. Only its currently usable options belong in the item data.
      const content = JSON.stringify({ content: context.content, offers: offers.map(({ offer_id, recommendation_key }) => ({ offer_id, recommendation_key })) });
      return { input: { content }, state: { ...context, request_id, offers } satisfies HomeSubjectState };
    },
    consume: (caller, _input, result, execution) => record(caller, execution.state as HomeSubjectState, execution.binding,
      result as { status: "ok" | "needs_review"; suggested_behavior_ids: string[] }),
    failed: (caller, _input, error, execution) => record(caller, execution.state as HomeSubjectState, execution.binding,
      { status: "needs_review", suggested_behavior_ids: [], error_code: error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : "actions.judgment_failed" }),
  };
  return { provider: { provider_id: HOME_PROVIDER_ID, title: "首页", title_text: { owner: "workbench", key: "workbench.provider.home" }, kind: "system", project_id: projectId },
    definitions: [...Object.values(homeActions), ...(services.pageDrafts ? Object.values(draftReferenceActions) : [])], scenes: HOME_SCENES, scene_handlers: [handler], handlers: [
      ...(services.pageDrafts?.handlers() ?? []),
      ...createHomeOfferHandlers(services.actions),
      ...createHomeEventHandlers(services.actions, homeActions.recommendations, services.projectPlugins),
      bindActionHandler(homeActions.readJudgment, async (_input, caller) => {
        const capabilities: ActionView[] = [];
        for (const action of (await services.actions.discover(caller)).filter(action => action.action.kind === "judgment")) {
          if ((await services.scenes.discoverScenes(caller, action)).some(scene => isHomeDock({ scene_id: scene.definition.scene_id, scene_provider_id: scene.provider.provider_id }) && scene.compatible)) capabilities.push(judgmentViewForCaller(caller, action));
        }
        const current = binding();
        return { function_key: current?.enabled ? ruleFunctionKey(current.function) : null, capabilities,
          binding: current && modelReadsAction(caller) ? { ...current, title: modelTitle } : current,
          functions: capabilities.flatMap(action => {
            const function_key = ruleFunctionKey({ provider_id: action.provider.provider_id, capability_id: action.capability_id });
            return function_key ? [{ function_key, name: action.action.title }] : [];
          }) };
      }),
      bindActionHandler(homeActions.writeJudgment, async (input, caller) => {
        const key = input.function_key?.trim() || null;
        if (!key) { const current = binding(); if (current) await services.scenes.bind(caller, { ...current, scene_provider_id: HOME_PROVIDER_ID, enabled: false }); }
        else {
          const rule = read(service => service.getByKey(key, projectId));
          if (!rule) throw new ActionError("actions.binding_invalid", "No judgment rule selected", { text_key: "workbench.home.error.choose-rule" });
          await services.scenes.bind(caller, { ...bindingFor(rule), scene_provider_id: HOME_PROVIDER_ID });
        }
        return { function_key: key };
      }),
      bindActionHandler(homeActions.evaluate, async (input, caller) => {
        const subjects = [...new Map(input.subjects.map(subject => [JSON.stringify([subject.kind, subject.id]), subject])).values()];
        for (const subject of subjects) { await assertSubjectFits(subject, caller); await resolve(subject, caller); }
        const judgments: JudgmentRecord[] = [];
        const authority = retainActionAuthority(caller, { ...homeActions.evaluate, provider_id: HOME_PROVIDER_ID }, caller.beforeEffect);
        for (const subject of subjects) judgments.push(await services.scenes.runScene(authority, homeDockRef, homeDockBindingId(projectId), subject) as JudgmentRecord);
        return { judgments };
      }),
      bindActionHandler(homeActions.recommendations, async (_input, caller) => {
        const usage = await homeDockUsage(services.scenes, caller, homeDockBindingId(projectId));
        if (!usage?.enabled || !usage.availability.available) return { judgments: [] };
        if (!sameBinding(binding(), usage)) return { judgments: [] };
        const candidates = read(service => service.latestSceneJudgments(projectId, HOME_DOCK_SCENE_ID, null));
        const judgments: JudgmentRecord[] = [];
        const readers = new Map<string, ActionReference>();
        const selectedOffers = new Map<string, HomeActionOffer[]>();
        for (const latest of candidates) {
          const provenance = latest.scene_provenance;
          if (!provenance?.offer_request_id || !provenance.offer_revision || provenance.binding_id !== usage.binding_id || provenance.binding_revision !== usage.revision
            || provenance.function.capability_id !== usage.function.capability_id
            || provenance.function.provider_id !== usage.function.provider_id) continue;
          try {
            await assertSubjectFits(latest.subject, caller);
            const current = await resolve(latest.subject, caller);
            const offers = (await prepareOffers(latest.subject, caller, provenance.offer_request_id)).filter(offer => latest.suggested_behavior_ids.includes(offer.recommendation_key!));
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
            await caller.validate_authority?.(usage.function);
            for (const offer of selectedOffers.get(judgment.judgment_id)!) {
              await caller.validate_authority?.(offer.source); await caller.validate_authority?.(offer.action);
            }
            authorized.push(judgment);
          }
          catch { caller.signal?.throwIfAborted(); }
        }
        const directory = await services.actions.discover(caller);
        if (!referenceAvailable(directory, usage.function)) return { judgments: [] };
        if (subjectOfferMismatch(directory.find(action => action.capability_id === usage.function.capability_id)!, directory)) return { judgments: [] };
        if (!sameBinding(binding(), usage)) return { judgments: [] };
        return { judgments: authorized.filter(judgment => referenceAvailable(directory, readers.get(judgment.judgment_id)!)) };
      }),
    ] };
}
