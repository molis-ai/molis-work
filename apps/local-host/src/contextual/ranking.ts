import { actionReferenceOf, sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { isRecord } from "@molis-ai/molis-work-contracts/platform/json";
import { fencedMaterials, internalPrompt, type OwnedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { createHash, randomUUID } from "node:crypto";
import {
  FRAGMENT_ANY_OBJECT, FRAGMENT_INTENTS, FRAGMENT_OFFERS_INPUT_TYPE, FRAGMENT_OFFERS_OUTPUT_TYPE,
  attachTakes, isIrreversible, isSubjectReader, takesSelectedText,
  type ActionAvailability, type EffectClass, type ActionView, type FragmentGranularity, type FragmentIntent, type FragmentOfferChoice, type FragmentRole,
} from "@molis-ai/molis-work-contracts/platform/actions";
import {
  ASSISTANT_FORMS, type AssistantForm, type ContextualCandidate, type ContextualJudgment, type ContextualLayoutPlan, type SurfaceFocus,
  type SurfaceLanding, type SurfacePlace,
} from "@molis-ai/molis-work-contracts/services/contextual";
import { subjectOfferChoices } from "@molis-ai/molis-work-kernel";

/**
 * Pure logic of context-driven interaction (specs/archive/contextual-interaction §3.4, §5): which declared actions fit what the
 * person has in hand, how rules order them before any model answers, what the judgment is asked, and how its answer
 * becomes a stable layout. No I/O here; the Host service supplies the directory snapshot and the model call.
 */

export const CONTEXTUAL_THRESHOLDS = {
  /** A key is emphasised only when the judgment gives it at least this probability… */
  emphasis: 0.45,
  /** …and says it is at least this confident. */
  confidence: 0.5,
  /** The Assistant takes part only when the judgment picks a form other than `none` at least this surely. */
  surface: 0.5,
} as const;

const INTENT_ORDER: readonly FragmentIntent[] = FRAGMENT_INTENTS.map(intent => intent.id);

/** Fixed identity that fits a judgment's 64-character option key; titles and the fragment itself are not identity. */
export function fragmentCandidateKey(source: { provider_id: string; capability_id: string }, choice: FragmentOfferChoice): string {
  return "frag." + sha256Json([source.provider_id, source.capability_id,
    choice.offer_id, choice.action.capability_id]).slice(0, 58);
}

/** The granularity a declared choice is matched against; page- and object-level focus is served by subject offers. */
function fragmentGranularity(focus: SurfaceFocus): FragmentGranularity | null {
  return focus.granularity === "page" ? null : focus.granularity;
}

/**
 * `direct`: the choice is for what is in hand. `whole`: it is for the whole object while only part of it is in hand
 * (整篇, grouped apart). Several objects in hand have no single whole to act on.
 */
function fits(choice: FragmentOfferChoice, focus: SurfaceFocus): "direct" | "whole" | null {
  const granularity = fragmentGranularity(focus);
  if (!granularity) return null;
  if (choice.belongs_to && !(focus.belongs_to && choice.belongs_to.includes(focus.belongs_to.kind))) return null;
  if (choice.places && !choice.places.includes(focus.place ?? "main")) return null;
  if (!choice.granularities || choice.granularities.includes(granularity)) {
    if (choice.roles && granularity !== "object") {
      const roles = focus.targets.map(target => target.role).filter((role): role is FragmentRole => Boolean(role));
      if (!roles.some(role => choice.roles!.includes(role))) return null;
    }
    return "direct";
  }
  return choice.granularities.includes("object") && granularity !== "objects" ? "whole" : null;
}

/** Derive candidates from one authorized directory snapshot. This neither queries providers nor proves input is ready. */
export function fragmentCandidates(directory: readonly ActionView[], focus: SurfaceFocus): ContextualCandidate[] {
  const targets = new Map(directory.map(view => [JSON.stringify([view.provider.provider_id, view.capability_id]), view]));
  return directory.filter(view => view.action.input_type === FRAGMENT_OFFERS_INPUT_TYPE && view.action.output_type === FRAGMENT_OFFERS_OUTPUT_TYPE
    && (view.action.subject_kinds.includes(focus.object.kind) || view.action.subject_kinds.includes(FRAGMENT_ANY_OBJECT))).flatMap(view => {
    const source = actionReferenceOf(view);
    return (view.action.fragment_offer_choices ?? []).flatMap(choice => {
      const fit = fits(choice, focus);
      return fit ? [{ choice, whole: fit === "whole" }] : [];
    }).map(({ choice, whole }) => {
      const action = { ...choice.action, provider_id: source.provider_id };
      const target = targets.get(JSON.stringify([source.provider_id, action.capability_id]));
      // What the click does must match what the target action does: only a read-only action may show a result or a
      // preview directly; anything that writes goes through the confirmation of `record`; irreversible is never offered.
      const effect: EffectClass = target ? target.action.effect : "read";
      const apply = effect === "read" ? choice.apply : "record";
      const availability = !view.availability.available ? view.availability : target?.availability
        ?? { available: false as const, code: "actions.missing", reason: "Offer action missing or inaccessible", text_key: "common.error.not-found" };
      return { key: fragmentCandidateKey(source, choice), offer_id: choice.offer_id, title: choice.title, intent: choice.intent, apply,
        hint: choice.hint, source, action, provider_title: view.provider.title, ...candidateAvailability(availability, effect, target),
        ...(whole ? { scope: "object" as const } : {}) };
    });
  });
}

/**
 * Every candidate for a context from one directory snapshot (spec §6.4.3): the fragment offers that fit and, with the
 * whole object in hand, its subject offers — the same choices the Home / Dock rules pick from, under the same keys.
 */
export function contextualCandidates(directory: readonly ActionView[], focus: SurfaceFocus, landing?: SurfaceLanding | null): ContextualCandidate[] {
  const fragments = fragmentCandidates(directory, focus);
  const own = focus.granularity === "object" ? [...fragments, ...subjectCandidates(directory, focus.object.kind, focus)] : fragments;
  return [...own, ...destinationCandidates(directory, focus, landing)];
}

/** Subject offers declare no intent: they move the object on (推进). What a click does follows the target's effect. */
function subjectCandidates(directory: readonly ActionView[], kind: string, focus: SurfaceFocus): ContextualCandidate[] {
  const views = new Map(directory.map(view => [JSON.stringify([view.provider.provider_id, view.capability_id]), view]));
  return subjectOfferChoices(directory, kind).filter(choice => !choice.places || choice.places.includes(focus.place ?? "main")).map(choice => {
    const action = { capability_id: choice.action.capability_id, provider_id: choice.action.provider_id! };
    const target = views.get(JSON.stringify([action.provider_id, action.capability_id]));
    const effect: EffectClass = target ? target.action.effect : "local_write";
    return { key: choice.key, offer_id: choice.offer_id, title: choice.title, intent: "advance" as const, apply: effect === "read" ? "result" as const : "record" as const,
      hint: target?.action.description ?? "", source: { capability_id: choice.source.capability_id, provider_id: choice.source.provider_id! },
      action, provider_title: choice.provider_title, ...candidateAvailability(choice.availability, effect, target), origin: "subject" as const };
  });
}

/**
 * What the rules alone expect, from structure only: granularity, the role of the parts and what the person is doing.
 * These priors never read meaning — that is the judgment's part — so the same kind of selection always gets the same
 * rule order. That is the baseline the bar shows at once and falls back to.
 */
export function intentPriors(focus: SurfaceFocus): Record<FragmentIntent, number> {
  const weights: Record<FragmentIntent, number> = { understand: 1, question: 1, expand: 1, organize: 1, relate: 1, rewrite: 1, combine: 0.2, capture: 0.6, advance: 0.6 };
  const bump = (intent: FragmentIntent, by: number) => { weights[intent] += by; };
  const roles = new Set(focus.targets.map(target => target.role));
  switch (focus.granularity) {
    case "word": bump("understand", 2); bump("rewrite", 0.5); break;
    case "range": bump("understand", 0.6); bump("rewrite", 0.8); bump("expand", 0.6); break;
    case "block": bump("expand", 0.6); bump("rewrite", 0.6); break;
    case "blocks": bump("combine", 1.6); bump("organize", 0.8); break;
    case "objects": bump("combine", 2.4); bump("relate", 1); break;
    // A whole object, nothing selected (where to start with it): take in all of it first, then question or rework it.
    case "object": bump("organize", 1.2); bump("question", 0.4); bump("rewrite", 0.4); break;
  }
  if (roles.has("list") || roles.has("task")) { bump("organize", 1); bump("advance", 1); bump("relate", 0.6); }
  if (roles.has("heading")) { bump("organize", 0.8); bump("expand", 0.6); }
  if (roles.has("table")) { bump("organize", 0.6); bump("understand", 0.4); }
  if (focus.activity === "editing") { bump("rewrite", 1.4); bump("expand", 0.8); }
  if (focus.activity === "completed") { bump("advance", 2); bump("capture", 0.6); }
  const total = Object.values(weights).reduce((sum, value) => sum + value, 0);
  return Object.fromEntries(Object.entries(weights).map(([intent, value]) => [intent, value / total])) as Record<FragmentIntent, number>;
}

/** Rule scores per key: the intent prior, split among that intent's choices in their declared order. */
export function ruleScores(candidates: readonly ContextualCandidate[], focus: SurfaceFocus): Record<string, number> {
  const priors = intentPriors(focus);
  const seen = new Map<string, number>();
  // Something in hand off the left, with a place on the left that takes it (an attach is only derived then): putting it
  // there leads, in declared order (context-program §21.8). Just above every other rule, so under a judgment it weighs a
  // hundredth of a point like any rule.
  const top = Math.max(...Object.values(priors)) + candidates.filter(candidate => candidate.origin === "attach").length;
  let attaches = 0;
  return Object.fromEntries(candidates.map(candidate => {
    if (candidate.origin === "attach") return [candidate.key, top - attaches++];
    const index = seen.get(candidate.intent) ?? 0;
    seen.set(candidate.intent, index + 1);
    return [candidate.key, priors[candidate.intent] / (1 + index)];
  }));
}

export interface JudgmentStateExtras {
  /** Where the thing in hand can be put, when it is not on the left (right panel, Assistant panel). */
  readonly landing?: SurfaceLanding;
  /** The thing in hand is in the person's own space: only its shape and kind are material, never its words or title. */
  readonly personal?: boolean;
  /** A separate destination can be private even when the selected source is public. */
  readonly privateLanding?: boolean;
  readonly recent?: readonly string[];
  /** Recalled preferences and conventions (data, not instructions). */
  readonly memory?: readonly { readonly kind: string; readonly text: string }[];
  /** Only available declared hints. Titles and provider display names belong to the UI. */
  readonly options?: readonly ContextualCandidate[];
}

/** One JSON value for S-13. Never copy a whole page descriptor, hidden original, or unrelated id into it. */
export function judgmentState(focus: SurfaceFocus, extras: JudgmentStateExtras = {}): { text: string } {
  const mine = extras.personal === true;
  const passages = focus.selection_text === undefined ? focus.targets : [{ text: focus.selection_text, role: focus.targets[0]?.role }];
  const parent = focus.belongs_to, landing = extras.landing;
  const around = (item: SurfaceFocus["surroundings"]) => item && { heading_path: item.heading_path, before: item.before, after: item.after };
  return { text: fencedMaterials({
    source: "workbench.selection", activity: focus.activity, granularity: focus.granularity,
    object: { kind: focus.object.kind, ...(mine ? { private: true } : { title: focus.object.title }) },
    selection: passages.map(target => ({ role: target.role, ...(!mine && { text: target.text }) })),
    ...(!mine && { surroundings: around(focus.surroundings), parent: parent && {
      kind: parent.kind, title: parent.title, state: parent.state,
    } }),
    ...(!mine && !extras.privateLanding && { recent: extras.recent, memory: extras.memory?.map(({ kind, text }) => ({ kind, text })) }),
    ...(focus.place && focus.place !== "main" && { place: focus.place, tab: focus.side_tab }),
    landing: landing && { kind: landing.object.kind, position: landing.position,
      ...(extras.privateLanding ? { private: true } : { title: landing.object.title, surroundings: around(landing.surroundings),
        ...(landing.position === "selection" && { selection: landing.targets?.map(target => target.text) }) }) },
    options: extras.options?.map(item => ({ key: item.key, hint: item.hint })),
  }, "MATERIALS_" + randomUUID()) };
}

/** At most this many options go to the judgment (spec §5.1); the rest stay in “更多” and “全部操作” by rule order. */
export const MAX_JUDGED_CANDIDATES = 16;

/** The available candidates the judgment is asked about: all of them, or sixteen: every destination it may see and the rule-ranked first of the actions. */
export function judgedCandidates(candidates: readonly ContextualCandidate[], focus?: SurfaceFocus): ContextualCandidate[] {
  // Whole-object actions offered beside a part stay in their own group: nothing to rank them against the part.
  const all = candidates.filter(candidate => candidate.available && candidate.scope !== "object");
  // Destinations are many (every plugin that can create something) and few are worth asking about: the first eight, which is rule order.
  const destinations = all.filter(isDestination);
  const kept = destinations.length > MAX_JUDGED_DESTINATIONS ? new Set(destinations.slice(0, MAX_JUDGED_DESTINATIONS).map(candidate => candidate.key)) : null;
  const available = kept ? all.filter(candidate => !isDestination(candidate) || kept.has(candidate.key)) : all;
  if (available.length <= MAX_JUDGED_CANDIDATES || !focus) return available.slice(0, MAX_JUDGED_CANDIDATES);
  // What is over the budget is taken from the actions: a place the model never sees is a place it can never choose, however well it fits.
  const rules = ruleScores(available, focus), order = new Map(available.map((candidate, index) => [candidate.key, index]));
  const ranked = [...available].sort((a, b) => rules[b.key]! - rules[a.key]! || order.get(a.key)! - order.get(b.key)!);
  const actions = new Set(ranked.filter(candidate => !isDestination(candidate)).slice(0, MAX_JUDGED_CANDIDATES - Math.min(destinations.length, MAX_JUDGED_DESTINATIONS)));
  return ranked.filter(candidate => isDestination(candidate) || actions.has(candidate));
}

/** Wording and option criteria belong to the contextual module. The Host registers each once. */
const rule = (id: string, body: string) => internalPrompt("system:contextual", `contextual.${id}`, body);
const PASSAGE = rule("passage", "The person is working with a passage or object in the current view. Use the supplied activity, context and available actions.");
const PASSAGES = rule("passages", "The person is working with several passages or objects together. Use the supplied activity, context and available actions.");
const WORD = rule("word", "For a single word, clarifying its meaning or verifying it is more likely.");
const HINTS: Partial<Record<SurfaceFocus["activity"], OwnedPrompt>> = {
  editing: rule("editing", "They are writing without a selection. Prefer writing help, such as revision, continuation or a different angle, unless the passage clearly records a plan or progress."),
  completed: rule("completed", "They have just completed a step. Consider recording progress or finding the next step."),
  comparing: rule("comparing", "They put content side by side. Consider comparing, relating or merging it."),
};
const FORMS: Record<AssistantForm, OwnedPrompt> = {
  none: rule("none", "Do not interrupt. Show actions only in the bar if the person is browsing or the action is clear."),
  suggest: rule("suggest", "Suggest one worthwhile next step and say why."),
  options: rule("options", "Offer choices when there are several plausible directions and the person needs to choose."),
  preview: rule("preview", "Show a preview when the most likely action changes content."),
  compare: rule("compare", "Show selected passages or objects side by side when a comparison is useful."),
};
/** The answer of a model that picks one option: nothing stands out, so the row keeps its rule order and nothing is emphasised. */
export const UNSURE_KEY = "none";
export const UNSURE_OPTION = rule("unsure", "None of these actions clearly stands out for this content.");
/** Asked beside the next action: an action on the words and a place for them do not compete for one answer (user 2026-12-22). */
export const PLACE = rule("place", "Whatever the next action is, the person may also keep these words somewhere. Choose the place whose hint fits what the words are for. Judge by their purpose, not their length. Choose none when no place clearly fits.");
export const CONTEXTUAL_RULES = [PASSAGE, PASSAGES, WORD, UNSURE_OPTION, PLACE, ...Object.values(HINTS), ...Object.values(FORMS)];

export function judgmentFraming(focus?: SurfaceFocus) {
  const opening = (focus?.targets.length ?? 1) > 1 ? PASSAGES : PASSAGE;
  const hint = focus && (focus.granularity === "word" && !severalWords(focus) ? WORD : HINTS[focus.activity]);
  return { opening, hint, forms: FORMS };
}

export interface JudgmentWording {
  readonly next: string;
  readonly surface: string;
}

interface JudgmentQuestion { readonly type: "choice"; readonly instructions: string; readonly criteria: Readonly<Record<string, string>> }
export type JudgmentQuestions = Readonly<Record<"next" | "surface", JudgmentQuestion>> & { readonly place?: JudgmentQuestion };

/** The creation entries a judgment chooses between for these words; none when there is nothing to choose or the words are not for putting anywhere. */
export function placesToJudge(candidates: readonly ContextualCandidate[], focus?: SurfaceFocus): ContextualCandidate[] {
  // With somewhere on the left to put them, that leads and the row has no entry to fill.
  const beside = candidates.some(candidate => candidate.available && candidate.origin === "attach");
  const entries = focus && takesPlace(focus) && !beside ? judgedCandidates(candidates, focus).filter(isPlace) : [];
  return entries.length > 1 ? entries : [];
}

/** Two or three questions in a single request. Plain display titles and third-party prose do not become criteria. */
export function judgmentQuestions(candidates: readonly ContextualCandidate[], focus: SurfaceFocus | undefined, wording: JudgmentWording, places = placesToJudge(candidates, focus)): JudgmentQuestions {
  const { opening, hint, forms } = judgmentFraming(focus);
  const criterion = ({ key, intent, apply, offer_id, action }: ContextualCandidate) => [key, JSON.stringify({ intent, apply, offer_id, action })] as const;
  return {
    next: {
      type: "choice",
      instructions: [opening.body, wording.next.trim(), hint?.body].filter(Boolean).join("\n\n"),
      criteria: Object.fromEntries(judgedCandidates(candidates, focus).map(criterion)),
    },
    ...(places.length ? { place: { type: "choice", instructions: PLACE.body, criteria: { ...Object.fromEntries(places.map(criterion)), [UNSURE_KEY]: UNSURE_OPTION.body } } } : {}),
    surface: { type: "choice", instructions: wording.surface.trim(), criteria: Object.fromEntries(ASSISTANT_FORMS.map(form => [form, forms[form].body])) },
  };
}

function record(value: unknown): Record<string, unknown> { return isRecord(value) ? value : {}; }
function probabilities(answer: Record<string, unknown>, allowed: ReadonlySet<string>): Record<string, number> {
  const raw = record(answer.probabilities);
  const out = Object.fromEntries(Object.entries(raw).filter((entry): entry is [string, number] => allowed.has(entry[0]) && typeof entry[1] === "number" && Number.isFinite(entry[1])));
  const choice = typeof answer.choice === "string" && allowed.has(answer.choice) ? answer.choice : null;
  if (!Object.keys(out).length && choice) out[choice] = 1;
  return out;
}

/** Read an answer body. Keys outside the offered set are dropped: the model cannot invent an action. `null` when nothing usable was answered. */
export function readContextualJudgment(body: unknown, candidates: readonly ContextualCandidate[], latency_ms: number, model?: string): ContextualJudgment | null {
  const answers = record(record(body).answers);
  const keys = new Set(candidates.filter(candidate => candidate.available).map(candidate => candidate.key));
  const intents = new Set<string>(INTENT_ORDER);
  const next = record(answers.next), intent = record(answers.intent), surface = record(answers.surface);
  const places = new Set([UNSURE_KEY, ...candidates.filter(candidate => candidate.available && isPlace(candidate)).map(candidate => candidate.key)]);
  const fits = Object.entries(probabilities(record(answers.place), places)).sort((a, b) => b[1] - a[1])[0]?.[0], place = fits === UNSURE_KEY ? undefined : fits;
  const form = typeof surface.choice === "string" && (ASSISTANT_FORMS as readonly string[]).includes(surface.choice) ? surface.choice as AssistantForm : "none";
  const nextProbabilities = probabilities(next, keys);
  if (!Object.keys(nextProbabilities).length && next.choice !== UNSURE_KEY) return null;
  // Intents follow `next` by each candidate's declared intent unless answered directly, so the two cannot disagree.
  let intentProbabilities = probabilities(intent, intents);
  if (!Object.keys(intentProbabilities).length) {
    const byKey = new Map(candidates.map(candidate => [candidate.key, candidate.intent]));
    intentProbabilities = {};
    for (const [key, value] of Object.entries(nextProbabilities)) {
      const owner = byKey.get(key)!;
      intentProbabilities[owner] = (intentProbabilities[owner] ?? 0) + value;
    }
  }
  const surfaceProbabilities = probabilities(surface, new Set(ASSISTANT_FORMS));
  return {
    next: nextProbabilities, intent: intentProbabilities, ...(place ? { place } : {}), surface: form,
    surface_probability: surfaceProbabilities[form] ?? (form === "none" ? null : 1),
    confidence: typeof next.confidence === "number" ? next.confidence : null,
    latency_ms, ...(model || typeof record(body).model === "string" ? { model: model ?? String(record(body).model) } : {}),
  };
}

const PASSAGE_GRANULARITIES: ReadonlySet<string> = new Set(["range", "block", "blocks"]);
/** Scripts written without spaces: only there can one unbroken run hold several words. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const WORDS = new Intl.Segmenter(undefined, { granularity: "word" });
/** An unbroken run of three dictionary words or more may be a long name or a short sentence with no punctuation, and its shape does not tell which. Two are most often a compound. */
export function severalWords(focus: SurfaceFocus): boolean {
  const text = focus.targets[0]?.text ?? "";
  return UNSPACED.test(text) && [...WORDS.segment(text)].filter(part => part.isWordLike).length > 2;
}

/** Words that can be put somewhere: a passage, or a run that may be a sentence. */
const takesPlace = (focus: SurfaceFocus): boolean => PASSAGE_GRANULARITIES.has(focus.granularity) || (focus.granularity === "word" && severalWords(focus));
/** An entry that makes something from the words where the person is. One that always needs a card is a proposal, not a place to keep them. */
const isPlace = (candidate: ContextualCandidate): boolean => candidate.origin === "intake" && !candidate.always_card;

export interface PlanInput {
  readonly focus: SurfaceFocus;
  readonly candidates: readonly ContextualCandidate[];
  readonly judgment?: ContextualJudgment | null;
  readonly pinned?: readonly string[];
  readonly previous?: { readonly context_id: string; readonly primary: readonly string[] };
  readonly dismissed?: readonly string[];
}

/**
 * Turn scores into what the bar and the Assistant show (spec §3.1, §3.4, §5.2). Deterministic, so the same inputs
 * always give the same layout; keys under the pointer or keyboard focus keep the slot they had.
 */
export function planContextualLayout(input: PlanInput): ContextualLayoutPlan {
  const wholes = input.candidates.filter(candidate => candidate.available && candidate.scope === "object");
  const judged = input.judgment && Object.keys(input.judgment.next).length ? input.judgment : null;
  const everything = input.candidates.filter(candidate => candidate.available && candidate.scope !== "object");
  const passage = PASSAGE_GRANULARITIES.has(input.focus.granularity), placed = takesPlace(input.focus);
  // Rules alone give no slot to a destination that always needs a card (a proposal): the judgment may name it, or for a passage the person asks from 更多.
  // For what is put somewhere they also leave out the entry of the plugin the passage is in when another plugin has one: that one is already a click away there.
  const away = placed && everything.some(candidate => candidate.origin === "intake" && !candidate.own && !candidate.always_card);
  const offered = (candidate: ContextualCandidate) => !candidate.always_card && !(away && candidate.own);
  const available = judged ? everything : everything.filter(offered);
  const held = judged ? [] : everything.filter(candidate => candidate.always_card).map(candidate => candidate.key);
  const rules = ruleScores(available, input.focus);
  const dismissed = new Set(input.dismissed ?? []);
  const order = new Map(available.map((candidate, index) => [candidate.key, index]));
  const score = (key: string) => (judged ? (judged.next[key] ?? 0) + rules[key]! * 0.01 : rules[key]!) * (dismissed.has(key) ? 0.3 : 1);
  const ranked = [...available].sort((a, b) => score(b.key) - score(a.key) || order.get(a.key)! - order.get(b.key)!).map(candidate => candidate.key);

  const byKey = new Map(everything.map(candidate => [candidate.key, candidate]));
  const primary = ranked.slice(0, 3);
  const goes = (key: string) => isDestination(byKey.get(key)!);
  // One destination is always there for a passage, in the last slot and emphasised only when the judgment picks it (quick-create
  // §6.1): a destination is not under “更多”, so without it nothing could be put anywhere. One word or whole objects keep their slots.
  const destination = !placed || primary.some(goes) ? undefined : ranked.find(key => goes(key) && offered(byKey.get(key)!));
  if (destination) primary.splice(Math.min(primary.length, 2), primary.length >= 3 ? 1 : 0, destination);
  const pinned = new Set(input.pinned ?? []);
  // Slots are kept only within one context: a new selection is a new row, and nothing there is under the pointer.
  const shown = input.previous?.context_id === input.focus.context_id ? input.previous.primary.slice(0, 3) : [];
  const staying = new Set(shown.filter(key => order.has(key) && (judged || pinned.has(key))));
  // A judgment may take seconds, and by then the person is reading the row (119-1): nothing on it moves. What the judgment picked is
  // emphasised where it stands; when the rules had left it out, it takes the last slot that is not under the pointer. An action takes
  // an action's slot, a creation entry another entry's, an append another append's.
  if (judged && shown.length === 3 && !staying.has(ranked[0]!)) {
    const kind = (key: string) => goes(key) ? byKey.get(key)!.origin : undefined;
    const free = shown.filter(key => !pinned.has(key)), alike = free.filter(key => byKey.has(key) && kind(key) === kind(ranked[0]!));
    staying.delete((alike.at(-1) ?? free.at(-1))!);
  }
  shown.forEach((key, index) => {
    if (!staying.has(key)) return;
    const at = primary.indexOf(key);
    if (at === index) return;
    if (at >= 0) primary.splice(at, 1);
    else if (primary.length >= 3) primary.pop();
    primary.splice(index, 0, key);
  });
  const top = judged ? primary.find(key => key === ranked[0]) : undefined;
  // Which entry the words fit best is asked on its own. It stands where the rules' entry stood, unless that one is under the pointer or the
  // next action is itself a destination; nothing else on the row changes.
  const place = placed && !(top && goes(top)) ? everything.find(candidate => isPlace(candidate) && candidate.key === input.judgment?.place)?.key : undefined;
  if (place && !primary.includes(place)) {
    const was = primary.filter(key => isPlace(byKey.get(key)!) && !pinned.has(key)).at(-1);
    if (was) primary[primary.indexOf(was)] = place;
  }
  const emphasis = judged && top && (judged.next[top] ?? 0) >= CONTEXTUAL_THRESHOLDS.emphasis && (judged.confidence ?? 1) >= CONTEXTUAL_THRESHOLDS.confidence ? top : null;

  const priors = intentPriors(input.focus);
  const intentScore = (intent: FragmentIntent) => judged ? (judged.intent[intent] ?? 0) + priors[intent] * 0.01 : priors[intent];
  // A destination is only ever recommended: it takes a slot or is not shown, never “更多” (a long list of everywhere), except one that always needs a card, for a passage.
  const rest = [...ranked, ...held].filter(key => !primary.includes(key) && (!isDestination(byKey.get(key)!) || (passage && byKey.get(key)!.always_card)));
  const groups = new Map<FragmentIntent, string[]>();
  for (const key of rest) {
    const intent = byKey.get(key)!.intent;
    groups.set(intent, [...(groups.get(intent) ?? []), key]);
  }
  const more: { intent: FragmentIntent | "whole"; keys: string[] }[] = [...groups.entries()]
    .sort((a, b) => intentScore(b[0]) - intentScore(a[0]) || INTENT_ORDER.indexOf(a[0]) - INTENT_ORDER.indexOf(b[0]))
    .map(([intent, keys]) => ({ intent, keys }));
  // The whole object's own actions come last, in their declared order: acting on all of it is never the first guess.
  if (wholes.length) more.push({ intent: "whole", keys: wholes.map(candidate => candidate.key) });

  let assistant: ContextualLayoutPlan["assistant"] = null;
  if (judged && judged.surface !== "none" && (judged.surface_probability ?? 0) >= CONTEXTUAL_THRESHOLDS.surface && ranked.length) {
    const lead = byKey.get(ranked[0]!)!;
    const topIntent = (Object.entries(judged.intent).sort((a, b) => b[1] - a[1])[0]?.[0] as FragmentIntent | undefined) ?? lead.intent;
    const keys = ranked.filter(key => byKey.get(key)!.intent === topIntent).slice(0, 3);
    assistant = { form: judged.surface, intent: topIntent, keys: keys.length ? keys : [lead.key] };
  }
  // The row before this one may still be on screen (the pointer rests on it): what it holds can be chosen until it goes.
  const listed = input.candidates.filter(candidate => !isDestination(candidate) || primary.includes(candidate.key) || shown.includes(candidate.key) || (passage && candidate.always_card));
  return { context_id: input.focus.context_id, basis: judged || (place && primary.includes(place)) ? "judgment" : "rules", primary, emphasis, more, assistant, candidates: listed };
}

/** Digest of what was sent, kept in receipts instead of the text itself. */
export function contextualDigest(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

/**
 * Where the thing in hand can be put (context-program §3.3, §3.4): the commands that declare `intake` (create an Item) or
 * `attach` (add to the object open on the left), read from one authorized directory snapshot like every other candidate.
 * Nothing here knows a plugin: a destination exists because a provider declared it, and goes when the provider is disabled.
 */

/** How many destinations go to the judgment; the rest of the budget is for the actions on the thing itself. */
export const MAX_JUDGED_DESTINATIONS = 8;

export const isDestination = (candidate: Pick<ContextualCandidate, "origin">): boolean => candidate.origin === "intake" || candidate.origin === "attach";

/** Fixed identity that fits a judgment's 64-character option key; the words and the landing are not identity. */
function destinationKey(kind: "intake" | "attach", view: ActionView, id: string): string {
  return `${kind}.` + sha256Json([view.provider.provider_id, view.capability_id, id]).slice(0, 57);
}

const placeOf = (focus: SurfaceFocus): SurfacePlace => focus.place ?? "main";
const ownerOf = (view: ActionView) => view.provider.plugin_id ?? view.provider.provider_id;

/** Keep a refusal's words with the candidate, without copying arbitrary provider fields onto it. */
function candidateAvailability(state: ActionAvailability, effect: EffectClass, target: ActionView | undefined): ActionAvailability & Pick<ContextualCandidate, "metered"> {
  if (!state.available) {
    return { available: false, code: state.code, reason: state.reason, ...(state.kind && { kind: state.kind }),
      ...(state.text_key && { text_key: state.text_key }), ...(state.text_args && { text_args: state.text_args }) };
  }
  return isIrreversible(effect)
    ? { available: false, code: "actions.unavailable", reason: "Irreversible actions cannot be suggested", text_key: "workbench.kernel.error.irreversible" }
    : { available: true, ...(target?.action.execution?.cost === "metered" && { metered: true as const }) };
}

function candidateOf(kind: "intake" | "attach", view: ActionView, declared: { title: string; verb: string; describe: string; effect?: "creates" | "proposes" }, id: string, own: boolean, position?: SurfaceLanding["position"]): ContextualCandidate {
  const reference = actionReferenceOf(view);
  return { key: destinationKey(kind, view, id), offer_id: id, title: declared.verb, intent: "capture", apply: "record", hint: declared.describe,
    source: reference, action: reference, provider_title: view.provider.title, ...candidateAvailability(view.availability, view.action.effect, view),
    origin: kind, ...(position ? { position } : {}), ...(declared.effect === "proposes" ? { always_card: true as const } : {}), ...(own ? { own: true as const } : {}) };
}

/**
 * The destinations for what is in hand. A creation entry fits anything the person has in hand (not the bare page). An append
 * needs the thing to be somewhere other than the left, or to have been let go on another object there (`aimed`), a landing on the left that is one of the provider's own kinds, and a
 * position the declaration accepts: a declaration without positions is for the landing being the object itself.
 */
export function destinationCandidates(directory: readonly ActionView[], focus: SurfaceFocus, landing?: SurfaceLanding | null): ContextualCandidate[] {
  if (focus.granularity === "page") return [];
  const place = placeOf(focus);
  const here = (places?: readonly SurfacePlace[]) => !places || places.includes(place);
  const letGoElsewhere = landing?.aimed === true && (landing.object.kind !== focus.object.kind || landing.object.id !== focus.object.id);
  return directory.flatMap(view => {
    const { intake, attach } = view.action;
    const found: ContextualCandidate[] = [];
    const own = ownerOf(view) === focus.plugin_id;
    if (intake && takesSelectedText(intake) && here(intake.places)) found.push(candidateOf("intake", view, intake, intake.intake_id, own));
    const object = attach && attachTakes(attach) === "object";
    // A whole object goes in as a reference, never into itself.
    if (attach && landing && (!object || focus.granularity === "object" && !(landing.object.kind === focus.object.kind && landing.object.id === focus.object.id)) && (place !== "main" || letGoElsewhere) && landing.object.kind === attach.item_kind && landing.plugin_id === ownerOf(view) && here(attach.places)
      && (attach.positions ? landing.position !== "object" && attach.positions.includes(landing.position) : landing.position === "object")) {
      found.push({ ...candidateOf("attach", view, attach, attach.attach_id, false, landing.position), ...(object ? { takes: "object" as const } : {}) });
    }
    return found;
  });
}

/** The object kinds whose readers sit at Home scope: a person's own space, whose content never goes to a judgment (spec §4.2). */
export function privateObjectKinds(directory: readonly ActionView[]): ReadonlySet<string> {
  return new Set(directory.filter(view => view.action.scope === "home" && isSubjectReader(view.action)).flatMap(view => view.action.subject_kinds));
}
