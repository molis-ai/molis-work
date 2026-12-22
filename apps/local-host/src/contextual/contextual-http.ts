import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { FUNCTIONS_DEFAULT_MODEL } from "@molis-ai/molis-work-contracts/modules/functions";
import {
  ActionError, actionResultSubject, declaredUndo, FRAGMENT_OFFERS_INPUT_TYPE, isDeliveredIntake, takesSelectedText,
  type ActionReference, type ActionSubject, type ActionView, type FragmentActionOffer, type PersonIntake,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { MATERIALS_NOTICE } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type {
  ContextualCandidate, ContextualDraft, ContextualJudgeRequest, ContextualJudgeResponse, SurfaceFocus, SurfaceLanding,
} from "@molis-ai/molis-work-contracts/services/contextual";
import { activeLocale, readWorkbenchText } from "@molis-ai/molis-work-host-base";
import type { ActionSelection } from "@molis-ai/molis-work-kernel";
import { contextualCandidates, judgmentFraming, type JudgmentWording } from "@molis-ai/molis-work-kernel/contextual";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { modelDispatch, screenModelMaterial } from "@molis-ai/molis-work-service-agent-host";
import type { PluginTextReader } from "@molis-ai/molis-work-ui-host";
import { resolveActionLibraryWords } from "../action-words.js";
import { platformPrompt, promptRevision } from "../agent-definitions/instructions.js";
import { CONTEXTUAL_NEXT, CONTEXTUAL_SURFACE } from "../agent-definitions/system-prompts.js";
import { directEligible } from "../assistant/assistant-round-actions.js";
import { typeSafeSource } from "../configured-models.js";
import { draftIntake, draftPorts, type DraftInput, type DraftMaterial, type DraftPorts, type DraftTarget } from "../drafting/draft-service.js";
import { homeSlot, homeTable } from "../home-tables.js";
import { modelRoundLocale } from "../product-home.js";
import { resolvePrologueInference } from "../prologue-inference-host.js";
import { readLocalWebBody as readBody, sendLocalWebJson as sendJson, sendLocalWebRefusal } from "../web-http.js";
import {
  chosenCandidate, contextualErrors, draftReferenceActions, fragmentOffersInput, intakeKey, invalid,
  prepareAttach, prepareSubjectOffer, readEntry, readJudgeRequest, readString, runAttach, sameReference, unavailableChoice,
  type ConfirmReferences, type ContextualDirectory,
} from "./contextual-service.js";
import { createContextualJudgmentService, type ContextualJudgmentService } from "./judgment-service.js";

// --- Drafting for creation entries ---

export interface DraftRequestContext {
  readonly actions: ContextualDirectory;
  readonly ports: DraftPorts;
  /** Ends the draft's wait: drafting sets no clock of its own (SUP-06). */
  readonly signal: AbortSignal;
}

/**
 * The view that declares this entry, still in the caller's directory under the identity the candidate or page named. Only an entry that
 * takes the selected text is drafted (contract-design §2.1): one the platform delivers to, or a blank one, has no words to draft from, and a
 * page that names one by its id is refused (`actions.input_invalid`), not answered as if it were gone.
 */
function entryView(views: readonly ActionView[], reference: { capability_id: string; provider_id?: string }, intakeId: string): (ActionView & { action: { intake: PersonIntake } }) | undefined {
  const view = views.find(item => item.capability_id === reference.capability_id
    && (!reference.provider_id || item.provider.provider_id === reference.provider_id) && item.action.intake?.intake_id === intakeId);
  if (view && !takesSelectedText(view.action.intake!)) throw new ActionError("actions.input_invalid", "Creation entry does not accept text", { text_key: "workbench.contextual.error.no-text" });
  return view as (ActionView & { action: { intake: PersonIntake } }) | undefined;
}

function targetOf(view: ActionView & { action: { intake: PersonIntake } }): DraftTarget {
  const { intake } = view.action;
  return { intake_id: intake.intake_id, item_kind: intake.item_kind, title: intake.title, verb: intake.verb, describe: intake.describe, examples: intake.examples,
    ...(intake.material_field ? { material_field: intake.material_field } : {}), input_schema: view.action.input_schema };
}

/** The words in hand: every selected part, in order, as the page reported them. */
const passage = (focus: SurfaceFocus): string => focus.selection_text ?? focus.targets.map(target => target.text).join("\n");

function sourceOf(focus: SurfaceFocus): NonNullable<DraftMaterial["source"]> {
  const around = focus.surroundings;
  return { kind: focus.object.kind, ...(focus.object.title ? { title: focus.object.title } : {}),
    ...(around?.heading_path.length ? { heading_path: around.heading_path } : {}), ...(around?.before ? { before: around.before } : {}),
    ...(around?.after ? { after: around.after } : {}), ...(focus.belongs_to ? { belongs_to: focus.belongs_to.title } : {}) };
}

/** What the entry's provider computes from the passage without a model: the offer of its own `prepare` query that is named like the entry. */
async function preparedBy(view: ActionView & { action: { intake: PersonIntake } }, views: readonly ActionView[], actions: ContextualDirectory, focus: SurfaceFocus, requestId: string): Promise<DraftInput["prepared"]> {
  const { intake } = view.action;
  const reference = intake.prepare;
  const query = reference && views.find(item => item.provider.provider_id === view.provider.provider_id && item.capability_id === reference.capability_id
    && item.operation === "query" && item.action.input_type === FRAGMENT_OFFERS_INPUT_TYPE && item.availability.available);
  if (!query) return undefined;
  const { offers } = await actions.invoke({ capability_id: query.capability_id, provider_id: query.provider.provider_id },
    fragmentOffersInput(focus, requestId, focus.granularity === "object")) as { offers: readonly FragmentActionOffer[] };
  const offer = offers.find(item => item.offer_id === intake.intake_id && item.action.capability_id === view.capability_id
    && (!item.action.provider_id || item.action.provider_id === view.provider.provider_id));
  return offer && isRecord(offer.input) ? { input: offer.input, ...(offer.summary ? { summary: offer.summary } : {}), ...(offer.editable?.length ? { editable: offer.editable } : {}) } : undefined;
}

/** The draft of one chosen creation entry for what is in hand, with the sentence the person added, if they did. */
async function draftForCandidate(candidate: ContextualCandidate, focus: SurfaceFocus, said: string | undefined, requestId: string, views: readonly ActionView[], context: DraftRequestContext): Promise<ContextualDraft> {
  const view = entryView(views, candidate.action, candidate.offer_id);
  if (!view) throw contextualErrors.stale("Destination no longer offered", { key: "workbench.contextual.error.destination-changed" });
  const text = passage(focus);
  if (!text.trim()) throw contextualErrors.empty("Nothing to insert", { key: "workbench.context-bus.there-nothing-put" });
  const prepared = await preparedBy(view, views, context.actions, focus, requestId);
  const outcome = await draftIntake({ target: targetOf(view), material: { text, source: sourceOf(focus), ...(said ? { said } : {}) }, request_id: requestId, ...(prepared ? { prepared } : {}) },
    context.ports, context.signal);
  return { key: candidate.key, intake_id: view.action.intake.intake_id, title: view.action.intake.verb, action: candidate.action, provider_title: candidate.provider_title, ...outcome };
}

/** The draft of a creation entry for a sentence the person wrote on the plugin's own page. */
async function draftForSentence(entry: ReturnType<typeof readEntry>, said: string, requestId: string, views: readonly ActionView[], context: DraftRequestContext): Promise<ContextualDraft> {
  const view = entryView(views, entry, entry.intake_id);
  if (!view) throw contextualErrors.stale("Creation entry no longer exists", { key: "workbench.contextual.error.entry-missing" });
  if (!view.availability.available) throw unavailableChoice(view.availability);
  const outcome = await draftIntake({ target: targetOf(view), material: { text: said }, request_id: requestId }, context.ports, context.signal);
  return { intake_id: view.action.intake.intake_id, title: view.action.intake.verb, provider_title: view.provider.title, ...outcome,
    action: { capability_id: view.capability_id, provider_id: view.provider.provider_id } };
}

/**
 * `POST /api/contextual/draft`. With a `key`: the creation entry the person chose for what they have in hand, optionally with a sentence
 * of their own added (`said`). Without one: the entry a plugin's page names (`action`, `intake_id`) and the sentence written there.
 */
export async function draftRequest(body: Record<string, unknown>, views: readonly ActionView[], context: DraftRequestContext,
  ownerOf?: (kind: string) => string | undefined): Promise<ContextualDraft> {
  const requestId = readString(body.request_id, "request_id");
  const said = body.said === undefined ? undefined : readString(body.said, "said");
  if (body.key === undefined) {
    if (said === undefined) throw invalid("said");
    return draftForSentence(readEntry(body), said, requestId, views, context);
  }
  const { focus, landing } = readJudgeRequest(body, ownerOf);
  return draftChosen(views, focus, landing, readString(body.key, "key"), said, requestId, context);
}

/** A destination the person chose in the bar. Only creation entries are drafted here; adding to an object is prepared elsewhere. */
export async function draftChosen(views: readonly ActionView[], focus: SurfaceFocus, landing: SurfaceLanding | undefined, key: string, said: string | undefined, requestId: string, context: DraftRequestContext): Promise<ContextualDraft> {
  const candidate = chosenCandidate(views, focus, landing, key);
  if (candidate.origin !== "intake") throw contextualErrors.not_drafted("Destination does not support drafting", { key: "workbench.contextual.error.draft-unavailable" });
  return draftForCandidate(candidate, focus, said, requestId, views, context);
}

// --- Direct creation and single-use undo tokens (S-40) ---

export interface ContextualCreated {
  readonly created: boolean;
  readonly draft: ContextualDraft;
  /** The Item it created, when the action names it. */
  readonly subject?: ActionSubject;
  /** Spends the undo of this creation, once (`/api/contextual/undo`). */
  readonly undo_token?: string;
}

/** Whose undo it is: the project the page belongs to and the person whose authority made the thing. */
export interface UndoOwner { readonly project: string; readonly actor: string }
const undos = new Map<string, UndoOwner & { install: string; reference: ActionReference & { provider_id: string }; input: Record<string, unknown>; release(): void }>();

/** The installation a provider's calls come from, as its registration names it. */
const installOf = (views: readonly ActionView[], reference: ActionReference & { provider_id: string }): string | undefined => {
  const view = views.find(item => item.capability_id === reference.capability_id && item.provider.provider_id === reference.provider_id);
  return view && view.availability.available ? view.provider.plugin_install_id ?? view.provider.provider_id : undefined;
};

/**
 * Whether the drafted entry may be created without a card: its owner's undo is offered now (the Assistant's `directEligible`),
 * and nothing is left to confirm. The person clicked it themselves, so the Assistant's confirm-each-time setting
 * (`confirm_always`) is not read (anti-corruption §10.28, ruling 2).
 */
function directCreationAllowed(view: ActionView, views: readonly ActionView[], draft: ContextualDraft): boolean {
  const intake = view.action.intake;
  return !!intake && !isDeliveredIntake(intake) && intake.effect !== "proposes" && !intake.multiple && draft.missing.length === 0 && directEligible(view, views, new Set());
}

function keepUndo(owner: UndoOwner, views: readonly ActionView[], install: string,
  undo: { reference: ActionReference & { provider_id: string }; input: Record<string, unknown> }, lifetime: AbortSignal): string {
  for (const held of undos.values()) {
    if (held.project !== owner.project || held.actor !== owner.actor) continue;
    const now = installOf(views, held.reference);
    if (now !== undefined && now !== held.install) held.release();
  }
  const token = randomUUID();
  const release = () => {
    undos.delete(token);
    lifetime.removeEventListener("abort", release);
  };
  undos.set(token, { project: owner.project, actor: owner.actor, install, ...undo, release });
  lifetime.addEventListener("abort", release, { once: true });
  return token;
}

const staleUndo = () => contextualErrors.stale("Contextual undo is no longer valid", { key: "workbench.contextual.error.undo-expired" });

/** Claiming and dismissing a card both release only its owner's token. */
function takeUndo(owner: UndoOwner, token: string) {
  const held = undos.get(token);
  if (!held || held.project !== owner.project || held.actor !== owner.actor) throw staleUndo();
  held.release();
  return held;
}

export async function createChosen(owner: UndoOwner, views: readonly ActionView[], focus: SurfaceFocus, landing: SurfaceLanding | undefined, key: string, requestId: string,
  context: DraftRequestContext, lifetime: AbortSignal = context.signal): Promise<ContextualCreated> {
  const draft = await draftChosen(views, focus, landing, key, undefined, requestId, context);
  const view = views.find(item => item.capability_id === draft.action.capability_id && item.provider.provider_id === draft.action.provider_id);
  if (!view || !directCreationAllowed(view, views, draft)) return { created: false, draft };
  const output = await context.actions.invoke(draft.action, draft.input);
  const subject = actionResultSubject(view.action, draft.input, output)?.subject;
  const undo = declaredUndo(view, output), install = undo && installOf(views, undo.reference);
  return { created: true, draft, ...(subject ? { subject } : {}),
    ...(undo && install && !context.signal.aborted && !lifetime.aborted ? { undo_token: keepUndo(owner, views, install, undo, lifetime) } : {}) };
}

export function dismissCreatedUndo(owner: UndoOwner, token: string): void {
  takeUndo(owner, token);
}

/**
 * 「撤销」 on what the bar just created: the owner's undo, through the person's own actions; the owner refuses one that no longer
 * applies. A token of another project or person is refused without being spent; once its owner presents it, it is spent, also
 * when the undo is then refused.
 */
export async function undoCreated(owner: UndoOwner, token: string, actions: DraftRequestContext["actions"]): Promise<{ undone: true }> {
  const held = takeUndo(owner, token);
  if (installOf(await actions.discover(), held.reference) !== held.install) throw staleUndo();
  await actions.invoke(held.reference, held.input);
  return { undone: true };
}

// --- Workbench HTTP transport (`/api/contextual/*`) ---

interface ContextualActions {
  discover(select?: ActionSelection): Promise<readonly ActionView[]>;
  invoke(reference: ActionReference, input: unknown, signal?: AbortSignal): Promise<unknown>;
}

export interface ContextualHttpPorts {
  /** Home whose TypeSafe connection and Prologue inference the judgment uses; absent means rules only. */
  readonly homeDirectory?: string;
  /** Separates panes of different projects served by one process. */
  readonly scope: string;
  /** The person whose authority `actions()` carries: an undo kept for them is theirs only (S-40). */
  readonly actor_id: string;
  /** Ends outstanding undos with the issuing page session or its local Web server. */
  readonly undoLifetime?: AbortSignal;
  /** The local person's authority in this project, bound for this request. */
  actions(): ContextualActions;
  /** The words of the plugins installed in this project, so their buttons and names read in the page's language; built-in ones need none. */
  readonly textReaders?: () => Promise<ReadonlyMap<string, PluginTextReader | null>>;
  /** Whether each object is still one the person may use in this project, read from its owner now (H3); absent refuses 「放进左边」. */
  readonly confirmReferences?: ConfirmReferences;
}

/** `directory` names whose directory this is: the Home, the project and the person (BCC-11). A project id alone is not unique across Homes. */
interface Directory {
  views: readonly ActionView[];
  hints: ReadonlyMap<string, string>;
  fragments: ReturnType<typeof resolveActionLibraryWords>["fragments"];
}
type Caller = { readonly directory: string; readonly actions: ContextualActions; catalog(): Promise<Directory> };

const DIRECTORY_TTL_MS = 3_000;
/** One service per Home: per-pane cancellation and the judgment cache outlive a single request, and go with the Home's Host. */
const services = homeSlot("contextual-judgment", (home: string) => createJudgmentService(home));
let homeless: ContextualJudgmentService<Caller> | undefined;
const directories = new Map<string, { at: number; load: Promise<Directory> }>();
const actionKey = (provider: string, capability: string) => JSON.stringify([provider, capability]);

// The rule result and the later judgment share one discovery. A slow judgment keeps the exact display
// words of the directory that supplied its choices even if another request refreshes the cache.
function callerFor(ports: ContextualHttpPorts): Caller {
  const directory = JSON.stringify([ports.homeDirectory ?? null, ports.scope, ports.actor_id, activeLocale()]);
  const actions = wordedActions(ports);
  let held: Promise<Directory> | undefined;
  return { directory, actions, catalog() {
    if (held) return held;
    const cached = directories.get(directory);
    if (cached && Date.now() - cached.at < DIRECTORY_TTL_MS) return held = cached.load;
    const load = actions.catalog();
    directories.set(directory, { at: Date.now(), load });
    load.catch(() => { if (directories.get(directory)?.load === load) directories.delete(directory); });
    return held = load;
  } };
}
const directory = async (caller: Caller) => (await caller.catalog()).views;

/** Only the returned toolbar sees localized descriptions. Judgment and its cache use the declared hint. */
async function displayPlan(caller: Caller, result: ContextualJudgeResponse): Promise<ContextualJudgeResponse> {
  const { hints, fragments } = await caller.catalog();
  if (!hints.size && !fragments.size) return result;
  const candidates = result.plan.candidates.map(candidate => {
    // A fragment choice declares its own purpose. Several choices may invoke the very same action.
    if (!candidate.origin) {
      const words = fragments.get(candidate.key);
      return words ? { ...candidate, ...words } : candidate;
    }
    const hint = hints.get(actionKey(candidate.action.provider_id, candidate.action.capability_id));
    return hint ? { ...candidate, hint } : candidate;
  });
  return { ...result, plan: { ...result.plan, candidates } };
}

/**
 * The directory in the page's language (decision 97): a destination's button (`verb_text`) and its provider's name (`title_text`) are read from
 * their owners' words, so everything built from it — candidates, drafts, created things — says them as the page does. Identity is untouched.
 */
function wordedActions(ports: ContextualHttpPorts): ContextualActions & { catalog(): Promise<Directory> } {
  const actions = ports.actions();
  let readers: Promise<ReadonlyMap<string, PluginTextReader | null>> | undefined;
  const catalog = async (select?: ActionSelection): Promise<Directory> => {
    const views = await actions.discover(select);
    readers ??= ports.textReaders?.() ?? Promise.resolve(new Map());
    const words = resolveActionLibraryWords(views, { projectReaders: await readers });
    const hints = new Map<string, string>();
    for (const [view, hint] of words.descriptions) hints.set(actionKey(view.provider.provider_id, view.capability_id), hint);
    if (words.verbs.size === 0 && words.providers.size === 0) return { views, hints, fragments: words.fragments };
    return { hints, fragments: words.fragments, views: views.map(view => {
      const verb = words.verbs.get(view), provider = words.providers.get(view);
      if (verb === undefined && provider === undefined) return view;
      const { intake, attach } = view.action;
      return { ...view, ...(provider === undefined ? {} : { provider: { ...view.provider, title: provider } }),
        ...(verb === undefined ? {} : { action: { ...view.action,
          ...(verb.intake !== undefined && intake ? { intake: { ...intake, verb: verb.intake } } : {}),
          ...(verb.attach !== undefined && attach ? { attach: { ...attach, verb: verb.attach } } : {}) } }) };
    }) };
  };
  return { catalog, discover: async select => (await catalog(select)).views,
    invoke: (reference, input, signal) => actions.invoke(reference, input, signal) };
}

/** The platform memory's capability when this directory has it; absent means no memory here, and nothing changes. */
const memoryAction = (views: readonly ActionView[], capabilityId: "memory.recall" | "memory.signals.report") =>
  views.find(view => view.capability_id === capabilityId && view.availability.available);

/**
 * Preferences and conventions for this situation, through `memory.recall` (P3): a few short items, matched by plugin,
 * object kind and what it belongs to, and recorded by the memory service as used for ranking these actions.
 */
export async function recallForJudgment(
  focus: SurfaceFocus,
  views: readonly ActionView[],
  invoke: ContextualActions["invoke"],
  signal?: AbortSignal,
): Promise<{ state: "ok" | "off"; items: readonly { kind: string; text: string }[] }> {
  const view = memoryAction(views, "memory.recall");
  if (!view) return { state: "ok", items: [] };
  signal?.throwIfAborted();
  const query = [focus.surroundings?.heading_path.at(-1), ...focus.targets.map(target => target.text)].filter(Boolean).join(" ");
  const out = await invoke({ capability_id: view.capability_id, provider_id: view.provider.provider_id }, {
    query, situation: { plugin_id: focus.plugin_id, object_kind: focus.object.kind,
      objects: [{ plugin_id: focus.plugin_id, kind: focus.object.kind, id: focus.object.id },
        ...(focus.belongs_to ? [{ plugin_id: focus.belongs_to.plugin_id, kind: focus.belongs_to.kind, id: focus.belongs_to.id }] : [])] },
    limit: 6, budget_chars: 800, used_for: readWorkbenchText("workbench.contextual.recall-used-for") }, signal) as { state?: string; items?: readonly { kind?: unknown; text?: unknown }[] };
  if (out.state === "off") return { state: "off", items: [] };
  return { state: "ok", items: (out.items ?? []).filter(item => typeof item.text === "string" && item.text)
    .map(item => ({ kind: typeof item.kind === "string" ? item.kind : "memory", text: String(item.text) })) };
}

const SIGNALS: ReadonlySet<string> = new Set(["accepted", "ignored", "rewritten", "undone"]);
const WHERE: Readonly<Record<string, string>> = {
  word: "workbench.contextual.where.word",
  range: "workbench.contextual.where.range",
  block: "workbench.contextual.where.block",
  blocks: "workbench.contextual.where.blocks",
  objects: "workbench.contextual.where.objects",
};

/**
 * What the person did with an offered action (P3), for the memory service to count: the capability and its title only,
 * never the content. Nothing is reported when this directory has no memory, and a stale key is refused.
 */
async function reportSignal(focus: SurfaceFocus, landing: SurfaceLanding | undefined, key: string, signal: string, eventId: string, caller: Caller) {
  const views = await directory(caller);
  const view = memoryAction(views, "memory.signals.report");
  if (!view) return { state: "unavailable" as const };
  const candidate = contextualCandidates(views, focus, landing).find(item => item.key === key);
  if (!candidate) throw contextualErrors.stale("Action no longer offered for this selection", { key: "workbench.context-bus.action-no-longer-offered-what-have-open" });
  const surface = views.find(item => (item.provider.plugin_id ?? item.provider.provider_id) === focus.plugin_id)?.provider.title;
  const where = readWorkbenchText(focus.activity === "completed" ? "workbench.contextual.where.completed"
    : focus.activity === "editing" ? "workbench.contextual.where.editing"
      : WHERE[focus.granularity] ?? "workbench.contextual.where.default");
  const situationLabel = surface ? readWorkbenchText("workbench.contextual.situation-in-surface", undefined, textArgs({ surface, where })) : where;
  return caller.actions.invoke({ capability_id: view.capability_id, provider_id: view.provider.provider_id }, {
    event_id: eventId, signal, subject: { capability_id: candidate.action.capability_id, label: cutHead(candidate.title, 40) },
    situation: { plugin_id: focus.plugin_id, object_kind: focus.object.kind, label: cutHead(situationLabel, 40) },
    occurrence: cutHead(focus.context_id, 120) });
}

const WORDING_CALLER = "contextual.judgment";

/** One short string that changes whenever the person saves or restores either question; `-` stands for the default. */
export const judgmentWordingRevision = (home: string): string =>
  `${promptRevision(home, CONTEXTUAL_NEXT) ?? "-"}.${promptRevision(home, CONTEXTUAL_SURFACE) ?? "-"}`;

function prepareQuestions(home: string, focus?: SurfaceFocus) {
  const read = (prompt: typeof CONTEXTUAL_NEXT) => platformPrompt(home, prompt, "", WORDING_CALLER);
  const next = read(CONTEXTUAL_NEXT), surface = read(CONTEXTUAL_SURFACE);
  const { opening, hint, forms } = judgmentFraming(focus);
  const parts = [next, surface, read(opening), ...(hint ? [read(hint)] : []), ...Object.values(forms).map(read), read(MATERIALS_NOTICE)];
  const callId = randomUUID();
  return { words: { next: next.system, surface: surface.system }, recordUse: () => { for (const part of parts) part.recordUse(callId); } };
}

export const judgmentWording = (home: string): JudgmentWording => prepareQuestions(home).words;

function serviceFor(home: string | undefined): ContextualJudgmentService<Caller> {
  return home ? homeTable(home, services) : homeless ??= createJudgmentService(undefined);
}

function createJudgmentService(home: string | undefined): ContextualJudgmentService<Caller> {
  return createContextualJudgmentService<Caller>({
    directory,
    ...(home ? { evaluate: jevEvaluator(home), configured: () => typeSafeSource(home).source !== "none",
      wording: { revision: () => judgmentWordingRevision(home), text: focus => prepareQuestions(home, focus) },
      locale: () => modelRoundLocale(home) } : {}),
    recall: async (focus, caller, signal) => recallForJudgment(focus, await directory(caller), caller.actions.invoke, signal),
    screen: screenModelMaterial,
  });
}

/** Multi-question Jev through the Home's Prologue inference; the key never leaves this process's memory. */
function jevEvaluator(home: string): NonNullable<Parameters<typeof createContextualJudgmentService>[0]["evaluate"]> {
  return async ({ state, questions, signal, recordUse }) => {
    const selected = typeSafeSource(home);
    if (selected.source === "none") throw new ActionError("actions.connection_required", "No TypeSafe service connection configured", { text_key: "workbench.contextual.error.judgment-connection" });
    const configuration = JSON.stringify(selected.configuration);
    const inference = await resolvePrologueInference(home);
    const credential_ref = "typesafe:contextual";
    const body = await inference.evaluateTypeSafe({ endpoint: selected.endpoint, model: FUNCTIONS_DEFAULT_MODEL, state, questions,
      credential_ref, signal, beforeDispatch: modelDispatch(() => signal.throwIfAborted(), recordUse),
      // The connection may be changed while the question waits; an answer is only used from the one it was asked on.
      resolveCredential: ref => {
        if (ref !== credential_ref) return null;
        const current = typeSafeSource(home);
        return JSON.stringify(current.configuration) === configuration ? current.resolveCredential() : null;
      } });
    const model = typeof (body as { model?: unknown }).model === "string" ? (body as { model: string }).model : FUNCTIONS_DEFAULT_MODEL;
    return { body, basis: "jev", model: `Jev · ${model}` };
  };
}

/** Runs `work` with a signal that fires when the page stopped waiting for the answer (the person moved on). */
async function whileWaited<T>(response: ServerResponse, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const aborted = new AbortController();
  const stop = () => { if (!response.writableFinished) aborted.abort(); };
  response.once("close", stop);
  try { return await work(aborted.signal); } finally { response.off("close", stop); }
}

export async function handleContextualHttp(request: IncomingMessage, response: ServerResponse, url: URL, ports: ContextualHttpPorts): Promise<boolean> {
  // Which object kind each surface opens, from the plugins' own search-source declarations: when a surface opens an
  // item but does not name it itself, the workbench names it. Only a surface that opens exactly one kind is listed.
  if (url.pathname === "/api/contextual/surfaces") {
    if (request.method !== "GET") { sendJson(response, 405, { error: "Method not allowed" }); return true; }
    try { sendJson(response, 200, { surfaces: surfaceKinds(await ports.actions().discover(({ action }) => Boolean(action.search_source?.kinds.some(entry => entry.surface)))) }); }
    catch (error) { sendLocalWebRefusal(response, error); }
    return true;
  }
  const draftReference = /^\/api\/contextual\/draft-reference\/(issue|take)$/.exec(url.pathname);
  if (draftReference) {
    if (request.method !== "POST") { sendJson(response, 405, { error: "Method not allowed" }); return true; }
    try {
      const action = draftReference[1] === "issue" ? draftReferenceActions.issue : draftReferenceActions.take;
      sendJson(response, 200, await ports.actions().invoke(action, await readBody(request)));
    } catch (error) { sendLocalWebRefusal(response, error); }
    return true;
  }
  const match = /^\/api\/contextual\/(candidates|judge|cancel|prepare|signal|draft|attach|create|undo)$/u.exec(url.pathname);
  if (!match) return false;
  const route = match[1]!;
  const dismissUndo = route === "undo" && request.method === "DELETE";
  if (request.method !== "POST" && !dismissUndo) { sendJson(response, 405, { error: "Method not allowed" }); return true; }
  const service = serviceFor(ports.homeDirectory);
  try {
    const body = await readBody(request);
    // A draft is asked by a pane that has something in hand, or by a plugin's own page with a sentence: it needs no pane of its own.
    if (route === "draft") {
      const actions = wordedActions(ports);
      sendJson(response, 200, await whileWaited(response, async signal => {
        const views = await actions.discover();
        return draftRequest(body, views, { actions, ports: draftPorts(ports.homeDirectory), signal }, kindOwners(views));
      }));
      return true;
    }
    // A creation entry chosen on the bar: created at once when its owner declared how it is undone, else drafted for a card.
    if (route === "create") {
      const actions = wordedActions(ports);
      const ownerOf = needsOwnerPlugin(body) ? kindOwners(await actions.discover()) : undefined;
      const { focus, landing } = readJudgeRequest(body, ownerOf);
      // A page that names the entry by the id its owner declared (`intake_id`) instead of a key it never saw listed.
      sendJson(response, 200, await whileWaited(response, async signal => {
        const views = await actions.discover();
        const key = body.intake_id === undefined ? readString(body.key, "key") : intakeKey(views, focus, landing, readString(body.intake_id, "intake_id"),
          body.plugin_id === undefined ? undefined : readString(body.plugin_id, "plugin_id"));
        return createChosen({ project: ports.scope, actor: ports.actor_id }, views, focus, landing, key, readString(body.request_id, "request_id"),
          { actions, ports: draftPorts(ports.homeDirectory), signal }, ports.undoLifetime);
      }));
      return true;
    }
    // The page only hands back the token: a body that names anything else (an undo, its input) is refused (S-40).
    if (route === "undo") {
      if (Object.keys(body).some(field => field !== "undo_token")) throw invalid("undo");
      const owner = { project: ports.scope, actor: ports.actor_id }, token = readString(body.undo_token, "undo_token");
      if (dismissUndo) {
        dismissCreatedUndo(owner, token);
        sendJson(response, 200, {});
      } else sendJson(response, 200, await undoCreated(owner, token, ports.actions()));
      return true;
    }
    const pane = `${ports.scope}\u0000${readString(body.pane_id, "pane_id")}`;
    if (route === "cancel") { service.cancel(pane); sendJson(response, 200, { ok: true }); return true; }
    // The directory is kept per page language too: it carries the words of that language.
    const caller = callerFor(ports);
    const ownerOf = needsOwnerPlugin(body) ? kindOwners(await caller.actions.discover()) : undefined;
    const judgeRequest: ContextualJudgeRequest = { ...readJudgeRequest(body, ownerOf), pane_id: pane };
    if (route === "candidates") { sendJson(response, 200, await displayPlan(caller, await service.candidates(judgeRequest, caller))); return true; }
    if (route === "judge") {
      // The page gave up on this context (the person moved on): stop waiting on the model for it.
      sendJson(response, 200, await whileWaited(response, async signal => displayPlan(caller, await service.judge(judgeRequest, caller, signal))));
      return true;
    }
    if (route === "signal") {
      const signal = readString(body.signal, "signal");
      if (!SIGNALS.has(signal)) throw invalid("signal");
      sendJson(response, 200, await reportSignal(judgeRequest.focus, judgeRequest.landing, readString(body.key, "key"), signal, readString(body.event_id, "event_id"), caller));
      return true;
    }
    // A confirmed 「放进左边」: the owner showed the preview and the person confirmed it there.
    sendJson(response, 200, await whileWaited(response, signal => {
      const actions: ContextualActions = { discover: () => caller.actions.discover(), invoke: (reference, input) => caller.actions.invoke(reference, input, signal) };
      return route === "attach"
        ? runAttach(actions, ports.confirmReferences, judgeRequest.focus, judgeRequest.landing, readString(body.key, "key"))
        : prepare(judgeRequest.focus, judgeRequest.landing, readString(body.key, "key"), readString(body.request_id, "request_id"), { ...caller, actions });
    }));
  } catch (error) {
    sendLocalWebRefusal(response, error);
  }
  return true;
}

/**
 * The chosen offer's complete input, prepared by the provider that declared it for exactly this fragment. Preparing
 * writes nothing; the offer must still be a candidate of this context and name the same action it did when judged.
 */
async function prepare(focus: SurfaceFocus, landing: SurfaceLanding | undefined, key: string, requestId: string, caller: Caller) {
  const candidate = chosenCandidate(await caller.actions.discover(), focus, landing, key);
  // An attach is computed from the landing and the passage, without a model.
  if (candidate.origin === "attach") return prepareAttach(caller.actions, focus, landing, key);
  // An intake is not prepared by an offers query that the provider answers: the person's passage is drafted into its input (`/api/contextual/draft`).
  if (candidate.origin === "intake") throw contextualErrors.not_drafted("Destination requires a draft", { key: "workbench.contextual.error.draft-first" });
  // One of the object's subject offers: prepared exactly as the Home / Dock prepares it, by the query that declared it.
  if (candidate.origin === "subject") {
    const notOffered = () => contextualErrors.not_offered("Subject action not offered", { key: "workbench.contextual.error.not-offered", args: { plugin: candidate.provider_title, action: candidate.title } });
    const offer = await prepareSubjectOffer(caller.actions, { kind: focus.object.kind, id: focus.object.id }, requestId, candidate.source,
      item => item.recommendation_key === candidate.key).catch(error => { throw error instanceof ActionError && error.code === "actions.offer_changed" ? notOffered() : error; });
    if (!sameReference(offer.action, candidate.action)) throw notOffered();
    if (!offer.availability.available) throw unavailableChoice(offer.availability);
    return { key, offer_id: candidate.offer_id, title: offer.title, intent: candidate.intent, apply: candidate.apply,
      action: candidate.action, provider_title: candidate.provider_title, input: offer.input, origin: "subject" as const };
  }
  // A whole-object action (整篇) is prepared for the object itself: the provider reads its own current content.
  const whole = candidate.scope === "object" || focus.granularity === "object";
  const input = fragmentOffersInput(focus, requestId, whole);
  const { offers } = await caller.actions.invoke(candidate.source, input) as { offers: readonly FragmentActionOffer[] };
  const offer = offers.find(item => item.offer_id === candidate.offer_id);
  if (!offer || offer.action.capability_id !== candidate.action.capability_id
    || (offer.action.provider_id && offer.action.provider_id !== candidate.action.provider_id)) {
    throw contextualErrors.not_offered("Fragment action not offered", { key: "workbench.contextual.error.not-offered", args: { plugin: candidate.provider_title, action: candidate.title } });
  }
  return { key, offer_id: candidate.offer_id, title: candidate.title, intent: candidate.intent, apply: candidate.apply,
    action: candidate.action, provider_title: candidate.provider_title, input: offer.input, ...(whole ? { scope: "object" as const } : {}),
    ...(offer.summary ? { summary: offer.summary } : {}), ...(offer.editable?.length ? { editable: offer.editable } : {}), ...(offer.missing?.length ? { missing: offer.missing } : {}) };
}

/** surface → the one kind it opens and the plugin that owns it; surfaces claimed by several kinds or plugins are left out. */
export function surfaceKinds(directory: readonly ActionView[]): Record<string, { kind: string; plugin_id: string }> {
  const claims = new Map<string, Set<string>>();
  for (const view of directory) {
    const source = (view.action as { search_source?: { kinds?: readonly { kind: string; surface?: string }[] } }).search_source;
    const owner = view.provider.plugin_id ?? view.provider.provider_id;
    for (const entry of source?.kinds ?? []) {
      if (!entry.surface) continue;
      const claim = claims.get(entry.surface) ?? new Set<string>();
      claim.add(JSON.stringify([entry.kind, owner]));
      claims.set(entry.surface, claim);
    }
  }
  const out: Record<string, { kind: string; plugin_id: string }> = {};
  for (const [surface, claim] of claims) {
    if (claim.size !== 1) continue;
    const [kind, plugin_id] = JSON.parse([...claim][0]!) as [string, string];
    out[surface] = { kind, plugin_id };
  }
  return out;
}

function needsOwnerPlugin(body: Record<string, unknown>): boolean {
  const focus = body.focus;
  if (!focus || typeof focus !== "object") return false;
  const owner = (focus as Record<string, unknown>).belongs_to;
  return Boolean(owner && typeof owner === "object" && typeof (owner as Record<string, unknown>).kind === "string"
    && !(typeof (owner as Record<string, unknown>).plugin_id === "string" && (owner as Record<string, unknown>).plugin_id));
}

function kindOwners(directory: readonly ActionView[]): (kind: string) => string | undefined {
  const owners = new Map<string, Set<string>>();
  for (const { kind, plugin_id } of Object.values(surfaceKinds(directory))) {
    const set = owners.get(kind) ?? new Set<string>();
    set.add(plugin_id);
    owners.set(kind, set);
  }
  return kind => {
    const found = owners.get(kind);
    return found && found.size === 1 ? [...found][0] : undefined;
  };
}
