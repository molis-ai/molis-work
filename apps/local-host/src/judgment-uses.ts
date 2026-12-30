import { ActionError, actionErrorFromAvailability, judgmentSlotUse, JUDGMENT_RESULT_TYPE, modelReadsAction, judgmentViewForCaller, type ActionAvailability, type ActionCallContext, type ActionReference, type ActionSchema, type ActionView, type ExactActionReference, type JudgmentMismatch, type JudgmentSlots, type JudgmentUse, type JudgmentUseResult } from "@molis-ai/molis-work-contracts/platform/actions";
import { ruleFunctionKey, type JudgmentRulePlace } from "@molis-ai/molis-work-contracts/modules/functions";
import type { PluginJudgmentRule } from "@molis-ai/molis-work-contracts/platform/plugin-judgments";
import { actionSchemaAccepts, judgmentMismatchUnavailable, subjectOfferMismatch, type RegisteredJudgmentUses } from "@molis-ai/molis-work-kernel";
import { isReadyToEvaluate, ruleFunctionAction, type FunctionsActionPorts } from "@molis-ai/molis-work-module-judgment-rules";
import { resolveActionLibraryWords, type ActionLocaleReaders } from "./action-words.js";
import { actionProviderReaders, providerWord, resolveActionProviderTitle } from "./ui-text-provider.js";
import { actionErrorKind, actionReferenceOf } from "@molis-ai/molis-work-plugin-sdk";
import { matchingActions, type HostActionClient } from "./local-host-project-line.js";

/**
 * How a declared judgment use reaches a judgment (124-3a, S-89): which rules can serve it, whether one can right now, and asking it. The
 * plugins' `services.judgments`, the home page and the pages where rules are written all go through here, so a rule means the same in
 * each. Nothing here stores which rule a place uses or what was answered: both are the owner's.
 */
export interface DeclaredJudgmentUse {
  readonly use: JudgmentUse;
  /** The plugin's UUID, or the platform provider's id. */
  readonly owner: string;
}

/** What a use hands a judgment: one text. */
const USE_INPUT: ActionSchema = { type: "object", properties: { content: { type: "string", minLength: 1 } }, required: ["content"] };
const resultOf = (use: JudgmentUse): ActionSchema => ({ type: "object", required: ["status", "suggested_behavior_ids"], properties: { status: { enum: ["ok", "needs_review"] },
  suggested_behavior_ids: { type: "array", items: use.options ? { enum: use.options.map(option => option.key) } : {} } } });

export const judgmentUseOwner = (provider: Pick<ActionView["provider"], "plugin_id" | "provider_id">): string => provider.plugin_id ?? provider.provider_id;
const sameReference = (left: ActionReference, right: ActionReference) => left.capability_id === right.capability_id && (!right.provider_id || left.provider_id === right.provider_id);

/** Why `judgment` cannot serve `use`, as a code a page words through `t()`; `undefined` when it can. `directory` is needed only for offers. */
export function judgmentMismatch({ use, owner }: DeclaredJudgmentUse, judgment: Pick<ActionView, "operation" | "capability_id" | "action"> | undefined, directory: readonly ActionView[] = []): JudgmentMismatch | undefined {
  if (!judgment) return { code: "judgment_missing" };
  const { action } = judgment;
  if (action.kind !== "judgment") return { code: "not_judgment" };
  if (action.result_use && (action.result_use.use_id !== use.use_id || action.result_use.owner !== owner)) return { code: "other_use" };
  if (use.subject_kinds.some(kind => !action.subject_kinds.includes(kind))) return { code: "subject_kinds" };
  if (!actionSchemaAccepts(action.input_schema, USE_INPUT)) return { code: "input" };
  if (action.output_type !== JUDGMENT_RESULT_TYPE || !action.output_schema || !actionSchemaAccepts(resultOf(use), action.output_schema)) return { code: "result" };
  return use.option_source === "subject-offers" ? subjectOfferMismatch(judgment, directory) : undefined;
}

export interface JudgmentUsePorts {
  readonly actions: HostActionClient;
  /** Asks the rule as a step of the action that asked, so no line of the project or the Home is held while a model answers, however the
   * judgment is declared (`LocalHost.actionClient(reference, true)`). Absent, `actions` does. */
  readonly asking?: Pick<HostActionClient, "invoke">;
  /** The rule library, when this Host has one. */
  readonly read?: FunctionsActionPorts["read"];
  /** Whether there is a model to judge with now. */
  readonly modelAvailable?: () => boolean;
  readonly projectReaders?: ActionLocaleReaders;
  readonly homeDirectory?: string;
}

/** The judgments of one project as its callers reach them. */
export type ProjectJudgments = ReturnType<typeof createProjectJudgments>;

export function createProjectJudgments(ports: JudgmentUsePorts) {
  const { actions } = ports;
  /** The judgments of the caller's directory and, for a use answered with offers, the whole directory the offers are read from. */
  const directoryFor = async (caller: ActionCallContext, use: JudgmentUse) => {
    if (use.option_source === "subject-offers") {
      const directory = await actions.discover(caller);
      return { judgments: directory.filter(view => view.action.kind === "judgment"), directory };
    }
    return { judgments: await matchingActions(actions, caller, definition => definition.action.kind === "judgment"), directory: [] };
  };
  const titles = (views: readonly ActionView[], caller: ActionCallContext) => modelReadsAction(caller) ? undefined
    : resolveActionLibraryWords(views, {
        ...(ports.projectReaders ? { projectReaders: ports.projectReaders } : {}),
        ...(ports.homeDirectory ? { homeDirectory: ports.homeDirectory } : {}),
        ...(caller.locale ? { locale: caller.locale } : {}),
      });
  const deleted = (rule: ActionReference, caller: ActionCallContext): boolean => {
    const key = ruleFunctionKey(rule);
    return key !== null && ports.read !== undefined && ports.read(service => service.getByKey(key, caller.project_id ?? undefined)) === null;
  };
  /** The rule as this caller may use it for this use, or the refusal under `code`; a rule its owner deleted is said as deleted. */
  const usable = async (caller: ActionCallContext, declared: DeclaredJudgmentUse, rule: ActionReference, code: "actions.judgment_incompatible" | "actions.binding_invalid"): Promise<ExactActionReference> => {
    const { judgments, directory } = await directoryFor(caller, declared.use);
    const view = judgments.find(item => sameReference(actionReferenceOf(item), rule));
    // One of the same name from somebody else is never taken for it: the person chooses again.
    const mismatch = view ? judgmentMismatch(declared, view, directory) : deleted(rule, caller) ? { code: "judgment_deleted" } as const
      : { code: judgments.some(item => item.capability_id === rule.capability_id) ? "judgment_provider_changed" : "judgment_missing" } as const;
    const refused = mismatch ? judgmentMismatchUnavailable(mismatch.code === "judgment_deleted" ? "actions.judgment_deleted" : code, mismatch) : view!.availability;
    if (!refused.available) throw actionErrorFromAvailability(refused);
    return actionReferenceOf(view!);
  };
  /** The person's rules are answered by a model; a judgment another plugin provides brings whatever answers it. */
  const available = (rule: ActionReference): ActionAvailability => ruleFunctionKey(rule) !== null && ports.modelAvailable?.() === false
    ? { available: false, code: "actions.model_required", reason: "No model to judge with", text_key: "common.error.model-required" } : { available: true };
  /** A rule may be chosen before there is a model to ask it: what comes meanwhile waits, or says what is missing. */
  const check = async (caller: ActionCallContext, declared: DeclaredJudgmentUse, rule: ActionReference): Promise<void> => {
    try { await usable(caller, declared, rule, "actions.judgment_incompatible"); }
    catch (error) { if (!(error instanceof ActionError && error.code === "actions.model_required")) throw error; }
  };
  return {
    available, check,

    async rules(caller: ActionCallContext, declared: DeclaredJudgmentUse): Promise<PluginJudgmentRule[]> {
      const { judgments, directory } = await directoryFor(caller, declared.use), words = titles(judgments, caller);
      return judgments.map(view => {
        const mismatch = judgmentMismatch(declared, view, directory), shown = judgmentViewForCaller(caller, view), reference = actionReferenceOf(view);
        return { reference, function_key: ruleFunctionKey(reference), title: words?.titles.get(view) ?? shown.action.title,
          provider_title: words?.providers.get(view) ?? shown.provider.title, fits: !mismatch,
          availability: mismatch ? judgmentMismatchUnavailable("actions.judgment_incompatible", mismatch) : shown.availability };
      });
    },

    /**
     * What a slot's rule is called and whether it can answer. A page asks for the person with only what that page needs, so for a person a
     * rule is read from their own library; an Agent, an outside client or a workflow is told only about one it may use itself (C-09). Only
     * a rule that serves this use is named, and running it asks the caller's authority as always.
     */
    async describe(caller: ActionCallContext, declared: DeclaredJudgmentUse, rule: ActionReference): Promise<{ title: string; availability: ActionAvailability } | null> {
      const key = ruleFunctionKey(rule);
      if (key === null || !ports.read) {
        const view = await actions.discoverOne(caller, rule);
        if (!view) return null;
        const mismatch = judgmentMismatch(declared, view, declared.use.option_source ? await actions.discover(caller) : []);
        return mismatch ? null : { title: titles([view], caller)?.titles.get(view) ?? view.action.title, availability: view.availability };
      }
      const record = ports.read(service => {
        const stored = service.getByKey(key, caller.project_id ?? undefined);
        return stored && service.asAsked(stored);
      });
      if (!record) return { title: "", availability: judgmentMismatchUnavailable("actions.judgment_deleted", { code: "judgment_deleted" }) };
      if (caller.audience !== "user" && !await actions.discoverOne(caller, rule)) return { title: "", availability: judgmentMismatchUnavailable("actions.binding_invalid", { code: "judgment_missing" }) };
      const action = ruleFunctionAction(record), directory = declared.use.option_source ? await actions.discover(caller) : [];
      const mismatch = isReadyToEvaluate(record) ? judgmentMismatch(declared, action, directory) : { code: "judgment_missing" } as const;
      if (mismatch) return { title: "", availability: judgmentMismatchUnavailable("actions.binding_invalid", mismatch) };
      const view: ActionView = { ...action, provider: { provider_id: rule.provider_id!, title: "", kind: "system" }, availability: { available: true } };
      return { title: titles([view], caller)?.titles.get(view) ?? record.name, availability: available(rule) };
    },

    /** Asks the rule as this caller. The rule is looked at again once it has answered: one withdrawn meanwhile answers nobody (C-09). */
    async judge(caller: ActionCallContext, declared: DeclaredJudgmentUse, rule: ActionReference, content: string): Promise<JudgmentUseResult & { config_hash?: string }> {
      const reference = await usable(caller, declared, rule, "actions.binding_invalid");
      const result = await (ports.asking ?? actions).invoke({ ...caller, judgment_use: { use_id: declared.use.use_id } }, reference, { content }) as { status?: unknown; suggested_behavior_ids?: unknown; config_hash?: unknown };
      await usable(caller, declared, reference, "actions.binding_invalid");
      const answered = Array.isArray(result.suggested_behavior_ids) ? result.suggested_behavior_ids.filter((id): id is string => typeof id === "string") : [];
      const allowed = declared.use.options && new Set(declared.use.options.map(option => option.key));
      if (allowed && answered.some(id => !allowed.has(id))) throw new ActionError("actions.output_invalid", "Judgment answered outside its options", { text_key: "common.error.upstream" });
      return { status: result.status === "ok" ? "ok" : "needs_review", suggested_behavior_ids: result.status === "ok" ? answered : [],
        ...(typeof result.config_hash === "string" ? { config_hash: result.config_hash } : {}) };
    },

    /** The declared uses whose owner lists its slots to this caller, each with those slots. */
    async places(caller: ActionCallContext, registered: readonly RegisteredJudgmentUses[], rule: ActionReference): Promise<JudgmentRulePlace[]> {
      const lists = await matchingActions(actions, caller, definition => judgmentSlotUse(definition, "slots") !== undefined);
      const readers = actionProviderReaders(owner => ports.projectReaders?.get(owner), undefined, ports.homeDirectory);
      const found = await Promise.all(lists.filter(view => view.availability.available).map(async view => {
        let listed: Partial<JudgmentSlots> | null;
        // An owner that cannot list its places leaves the others' standing.
        try { listed = await actions.invoke(caller, actionReferenceOf(view), {}) as JudgmentSlots | null; } catch (error) {
          caller.signal?.throwIfAborted();
          if (actionErrorKind(error) === "cancelled") throw error;
          return [];
        }
        const use_id = listed?.use_id, slots = Array.isArray(listed?.slots) ? listed.slots as JudgmentSlots["slots"] : [];
        const source = registered.find(({ provider }) => provider.provider_id === view.provider.provider_id), use = source?.uses.find(item => item.use_id === use_id);
        if (!source || !use || !slots.length) return [];
        const declared = { use, owner: judgmentUseOwner(source.provider) };
        let refused: ActionAvailability = { available: true };
        try { await usable(caller, declared, rule, "actions.judgment_incompatible"); } catch (error) {
          if (!(error instanceof ActionError)) throw error;
          caller.signal?.throwIfAborted();
          if (error.code !== "actions.model_required") refused = { available: false, code: error.code, reason: error.message, ...(error.text_key ? { text_key: error.text_key } : {}), ...(error.text_args ? { text_args: error.text_args } : {}) } as ActionAvailability;
        }
        return slots.map((slot): JudgmentRulePlace => ({
          use_id: use.use_id,
          use_title: modelReadsAction(caller) ? use.title : providerWord(readers, source.provider, use.title, use.title_text, caller.locale),
          provider_id: source.provider.provider_id,
          provider_title: modelReadsAction(caller) ? source.provider.title : resolveActionProviderTitle(source.provider, { locale: caller.locale, readerForOwner: readers }),
          slot_id: slot.slot_id, title: slot.title, ...(slot.href ? { href: slot.href } : {}),
          state: !slot.rule ? "none" : sameReference(slot.rule, rule) ? slot.enabled ? "on" : "off" : slot.enabled ? "other" : "none",
          availability: refused.available ? slot.availability ?? refused : refused }));
      }));
      return found.flat();
    },

    /** Puts the rule to use at one place, or takes it out, through the owner's own action. */
    async configure(caller: ActionCallContext, registered: readonly RegisteredJudgmentUses[], change: { use_id: string; provider_id: string; slot_id: string; enabled: boolean }, rule: ExactActionReference): Promise<void> {
      const part = (which: "slots" | "change") => matchingActions(actions, caller, (definition, provider) => provider.provider_id === change.provider_id && judgmentSlotUse(definition, which) === change.use_id);
      const [[list], [write]] = await Promise.all([part("slots"), part("change")]);
      const listed = list && await actions.invoke(caller, actionReferenceOf(list), {}) as JudgmentSlots | undefined;
      if (!write || !listed?.slots.some(slot => slot.slot_id === change.slot_id)) {
        throw new ActionError("actions.binding_missing", "The place this rule would be used is missing or inaccessible", { text_key: "workbench.judgment-rules.error.binding-missing" });
      }
      const current = listed.slots.find(slot => slot.slot_id === change.slot_id)!.rule;
      // Taking a rule out of use never touches the one that has replaced it meanwhile.
      if (!change.enabled && !(current && sameReference(current, rule))) {
        throw new ActionError("actions.binding_changed", "This place uses another rule now", { text_key: "workbench.judgment-rules.error.place-changed" });
      }
      const source = registered.find(({ provider }) => provider.provider_id === change.provider_id), use = source?.uses.find(item => item.use_id === change.use_id);
      if (!source || !use) throw new ActionError("actions.binding_missing", "Nobody declares this judgment use here", { text_key: "workbench.judgment-rules.error.binding-missing" });
      if (change.enabled) await check(caller, { use, owner: judgmentUseOwner(source.provider) }, rule);
      await actions.invoke(caller, actionReferenceOf(write), { use_id: change.use_id, slot_id: change.slot_id, rule, enabled: change.enabled });
    },
  };
}
