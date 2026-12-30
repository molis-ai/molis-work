import { hostTextOrigin, judgmentAvailable } from "@molis-ai/molis-work-service-models";
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  ActionError, actionResultSubject, declaredUndo, isDeliveredIntake, isFileContentSource, takesSelectedText,
  type ActionReference, type ActionSubject, type ActionView, type FragmentActionOffer, type PersonIntake,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { MATERIALS_NOTICE } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import {
  CONTEXTUAL_REQUEST_BYTES, type ContextualCandidate, type ContextualDraft, type ContextualJudgeRequest, type ContextualJudgeResponse, type SurfaceFocus, type SurfaceLanding,
} from "@molis-ai/molis-work-contracts/services/contextual";
import { searchActions, type SearchReferencesResponse } from "@molis-ai/molis-work-contracts/services/search";
import { activeLocale, dropHomeTable, homeSlot, homeTable, homeTablesKey, readErrorWord, readWorkbenchText, resolveActionErrorText } from "@molis-ai/molis-work-host-base";
import type { ActionSelection } from "@molis-ai/molis-work-kernel";
import { contextualCandidates, judgmentFraming, PLACE, UNSURE_KEY, UNSURE_OPTION, type JudgmentWording } from "./ranking.js";
import { isRecord, isExactAction, sameActionReference, actionReferenceOf } from "@molis-ai/molis-work-plugin-sdk";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { screenModelMaterial } from "@molis-ai/molis-work-service-agent-host";
import type { PluginTextReader } from "@molis-ai/molis-work-ui-host";
import { resolveActionLibraryWords } from "../action-words.js";
import { platformPrompt, promptRevision } from "../agent-definitions/instructions.js";
import { CONTEXTUAL_NEXT, CONTEXTUAL_SURFACE } from "../agent-definitions/system-prompts.js";
import { directEligible } from "@molis-ai/molis-work-service-assistant";
import { draftIntake, draftPorts, draftSeveral, type DraftInput, type DraftMaterial, type DraftPorts, type DraftTarget } from "../drafting/draft-service.js";
import { askJudgment } from "../judgment-model.js";
import { onHomePermissionRevoked } from "../permission-host.js";
import { pluginPagesFor } from "../plugin-page-authority.js";
import { modelRoundLocale } from "../product-home.js";
import { readLocalWebBody, sendLocalWebJson as sendJson, sendLocalWebRefusal } from "../web-http.js";
import {
  chosenCandidate, contextualErrors, draftReferenceActions, fragmentOffersInput, intakeKey, invalid, offerFor,
  prepareAttach, prepareSubjectOffer, readEntry, readJudgeRequest, readString, runAttach, unavailableChoice,
  type ConfirmReferences, type ContextualDirectory,
} from "./contextual-service.js";
import { fileSourceOf, handOver, handOverPlaces } from "./hand-over.js";
import { createContextualJudgmentService, type ContextualEvaluate, type ContextualJudgmentService } from "./judgment-service.js";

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
    ...(intake.material_field ? { material_field: intake.material_field } : {}), ...(intake.needs ? { needs: intake.needs } : {}), input_schema: view.action.input_schema };
}

/** The words in hand: every selected part, in order, as the page reported them. */
const passage = (focus: SurfaceFocus): string => focus.selection_text ?? focus.targets.map(target => target.text).join("\n");

function sourceOf(focus: SurfaceFocus): NonNullable<DraftMaterial["source"]> {
  const around = focus.surroundings;
  return { kind: focus.object.kind, ...(focus.object.title ? { title: focus.object.title } : {}),
    ...(around?.heading_path.length ? { heading_path: around.heading_path } : {}), ...(around?.before ? { before: around.before } : {}),
    ...(around?.after ? { after: around.after } : {}), ...(focus.belongs_to ? { belongs_to: focus.belongs_to.title } : {}) };
}

/** What the entry's provider computes from the passage in hand, as the start of a draft. */
async function preparedBy(view: ActionView & { action: { intake: PersonIntake } }, views: readonly ActionView[], actions: ContextualDirectory, focus: SurfaceFocus, requestId: string): Promise<DraftInput["prepared"]> {
  const offer = await offerFor(view, views, actions, fragmentOffersInput(focus, requestId, focus.granularity === "object"));
  return offer && isRecord(offer.input) ? { input: offer.input, ...(offer.summary ? { summary: offer.summary } : {}), ...(offer.editable?.length ? { editable: offer.editable } : {}) } : undefined;
}

/** How the person asked for it: their own words as they are, or one thing per separate matter in them. */
interface DraftAsk { readonly said?: string; readonly as_written?: boolean; readonly several?: boolean; readonly complete?: boolean }

/** The words in hand one part at a time, each as if it alone had been selected: the selected blocks, or the lines of one. */
function partsOf(focus: SurfaceFocus): SurfaceFocus[] {
  const targets = focus.targets.length > 1 ? focus.targets : passage(focus).split("\n").map(text => ({ ...focus.targets[0]!, text }));
  return targets.filter(target => target.text.trim()).map(target => ({ ...focus, granularity: "block" as const, selection_text: undefined, targets: [target] }));
}

/** A sentence written on a plugin's own page, as something in hand: its provider's `prepare` reads it like a selection. */
const sentenceFocus = (pluginId: string, text: string): SurfaceFocus => ({ context_id: "sentence", plugin_id: pluginId, activity: "editing", granularity: "block",
  object: { kind: "project", id: "sentence" }, targets: [{ kind: "block", role: "paragraph", text }] });

/** The draft of one chosen creation entry for what is in hand, with the sentence the person added, if they did. */
async function draftForCandidate(candidate: ContextualCandidate, focus: SurfaceFocus, ask: DraftAsk, requestId: string, views: readonly ActionView[], context: DraftRequestContext): Promise<ContextualDraft & { items?: ContextualDraft[] }> {
  const view = entryView(views, candidate.action, candidate.offer_id);
  if (!view) throw contextualErrors.stale("Destination no longer offered", { key: "workbench.contextual.error.destination-changed" });
  const text = passage(focus);
  if (!text.trim()) throw contextualErrors.empty("Nothing to insert", { key: "workbench.context-bus.there-nothing-put" });
  return draftFor(view, focus, { text, source: sourceOf(focus), ...(ask.said ? { said: ask.said } : {}) }, ask, requestId, views, context, candidate.key);
}

async function draftFor(view: ActionView & { action: { intake: PersonIntake } }, focus: SurfaceFocus, material: DraftMaterial, ask: DraftAsk, requestId: string,
  views: readonly ActionView[], context: DraftRequestContext, key?: string): Promise<ContextualDraft & { items?: ContextualDraft[] }> {
  const { intake } = view.action, prepare = (at: SurfaceFocus) => preparedBy(view, views, context.actions, at, requestId);
  const named = { ...(key ? { key } : {}), intake_id: intake.intake_id, title: intake.verb, provider_title: view.provider.title,
    ...(intake.multiple ? { multiple: true as const } : {}),
    action: actionReferenceOf(view) };
  // A sentence with no page around it is drafted by the model from the words alone; the provider's own reading serves when no model is asked.
  const prepared = material.source || ask.as_written ? await prepare(focus) : undefined;
  const input: DraftInput = { target: targetOf(view), material, request_id: requestId, ...(prepared ? { prepared } : {}), ...(ask.as_written ? { as_written: true } : {}), ...(ask.complete ? { complete: true } : {}) };
  if (!ask.several) return { ...named, ...await draftIntake(input, context.ports, context.signal) };
  if (!intake.multiple) throw invalid("several");
  const parts = await Promise.all(partsOf(focus).map(async at => { const each = await prepare(at); return { material: { ...material, text: passage(at) }, ...(each ? { prepared: each } : {}) }; }));
  const items = (await draftSeveral(input, parts, context.ports, context.signal)).map(outcome => ({ ...named, ...outcome }));
  return { ...items[0]!, items };
}

/** The draft of a creation entry for a sentence the person wrote on the plugin's own page. */
async function draftForSentence(entry: ReturnType<typeof readEntry>, said: string, ask: DraftAsk, requestId: string, views: readonly ActionView[], context: DraftRequestContext): Promise<ContextualDraft> {
  const view = entryView(views, entry, entry.intake_id);
  if (!view) throw contextualErrors.stale("Creation entry no longer exists", { key: "workbench.contextual.error.entry-missing" });
  if (!view.availability.available) throw unavailableChoice(view.availability);
  return draftFor(view, sentenceFocus(view.provider.plugin_id ?? view.provider.provider_id, said), { text: said }, ask, requestId, views, context);
}

/**
 * `POST /api/contextual/draft`. With a `key`: the creation entry the person chose for what they have in hand, optionally with a sentence
 * of their own added (`said`). Without one: the entry a plugin's page names (`action`, `intake_id`) and the sentence written there.
 * `as_written` keeps the words as they are, with no model; `several` (an entry that takes `multiple`) answers one draft per thing in `items`.
 */
export async function draftRequest(body: Record<string, unknown>, views: readonly ActionView[], context: DraftRequestContext,
  ownerOf?: (kind: string) => string | undefined): Promise<ContextualDraft & { items?: ContextualDraft[]; destinations?: ContextualDestination[] }> {
  const requestId = readString(body.request_id, "request_id");
  const said = body.said === undefined ? undefined : readString(body.said, "said");
  const ask: DraftAsk = { ...(body.as_written === true ? { as_written: true } : {}), ...(body.several === true ? { several: true } : {}), ...(body.complete === true ? { complete: true } : {}) };
  // A plugin's page names its own entry, with the sentence written there and nothing in hand.
  if (body.focus === undefined) {
    if (said === undefined) throw invalid("said");
    return draftForSentence(body.action === undefined ? pageEntry(body, views) : readEntry(body), said, ask, requestId, views, context);
  }
  const { focus, landing } = readJudgeRequest(body, ownerOf);
  const key = body.key === undefined ? namedKey(body, views, focus, landing) : readString(body.key, "key");
  const draft = await draftChosen(views, focus, landing, key, { ...ask, ...(said ? { said } : {}) }, requestId, context);
  return { ...draft, destinations: destinationsFor(views, focus, landing) };
}

/** The entry a page names by the id its owner declared and the plugin it belongs to. */
const namedKey = (body: Record<string, unknown>, views: readonly ActionView[], focus: SurfaceFocus, landing: SurfaceLanding | undefined): string =>
  intakeKey(views, focus, landing, readString(body.intake_id, "intake_id"), body.plugin_id === undefined ? undefined : readString(body.plugin_id, "plugin_id"));

function pageEntry(body: Record<string, unknown>, views: readonly ActionView[]): ReturnType<typeof readEntry> {
  const intake_id = readString(body.intake_id, "intake_id"), plugin = readString(body.plugin_id, "plugin_id");
  const named = views.filter(view => view.provider.plugin_id === plugin && view.action.intake?.intake_id === intake_id);
  if (named.length !== 1) throw contextualErrors.stale("Creation entry no longer exists", { key: "workbench.contextual.error.entry-missing" });
  return { capability_id: named[0]!.capability_id, provider_id: named[0]!.provider.provider_id, intake_id };
}

/** A creation entry the same words could go to instead. */
export interface ContextualDestination { readonly key: string; readonly title: string; readonly plugin_title: string; readonly plugin_id?: string; readonly multiple?: true;
  /** Its owner declared how what it makes is taken back, so letting something go on it may make it at once. */
  readonly at_once?: true }

/** Every entry that makes something from what is in hand, in directory order; one that only files a proposal goes through the Assistant's card. */
function destinationsFor(views: readonly ActionView[], focus: SurfaceFocus, landing: SurfaceLanding | undefined): ContextualDestination[] {
  return contextualCandidates(views, focus, landing).filter(item => item.origin === "intake" && item.available && !item.always_card).map(item => {
    const view = views.find(entry => isExactAction(entry, item.action));
    const intake = view?.action.intake;
    return { key: item.key, title: item.title, plugin_title: item.provider_title, ...(view?.provider.plugin_id ? { plugin_id: view.provider.plugin_id } : {}),
      ...(intake && "multiple" in intake && intake.multiple ? { multiple: true as const } : {}), ...(view && directEligible(view, views, () => true) ? { at_once: true as const } : {}) };
  });
}

/** Every entry that takes what is being dragged: what the bar would recommend first, another plugin's before the one it comes from. */
export function dropDestinations(views: readonly ActionView[], focus: SurfaceFocus, landing: SurfaceLanding | undefined, recommended: readonly string[]): ContextualDestination[] {
  const rank = (one: ContextualDestination) => recommended.includes(one.key) ? 0 : one.plugin_id === focus.plugin_id ? 2 : 1;
  return destinationsFor(views, focus, landing).sort((a, b) => rank(a) - rank(b));
}

/** A destination the person chose in the bar. Only creation entries are drafted here; adding to an object is prepared elsewhere. */
export async function draftChosen(views: readonly ActionView[], focus: SurfaceFocus, landing: SurfaceLanding | undefined, key: string, ask: DraftAsk, requestId: string, context: DraftRequestContext): Promise<ContextualDraft & { items?: ContextualDraft[] }> {
  const candidate = chosenCandidate(views, focus, landing, key);
  if (candidate.origin !== "intake") throw contextualErrors.not_drafted("Destination does not support drafting", { key: "workbench.contextual.error.draft-unavailable" });
  return draftForCandidate(candidate, focus, ask, requestId, views, context);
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
  const view = views.find(item => isExactAction(item, reference));
  return view && view.availability.available ? view.provider.plugin_install_id ?? view.provider.provider_id : undefined;
};

/**
 * Whether the drafted entry may be created without a card: its owner's undo is offered now (the Assistant's `directEligible`),
 * and nothing is left to confirm. The person clicked it themselves, so the Assistant's confirm-each-time setting
 * (`confirm_always`) is not read (anti-corruption §10.28, ruling 2).
 */
function directCreationAllowed(view: ActionView, views: readonly ActionView[], draft: ContextualDraft): boolean {
  const intake = view.action.intake;
  return !!intake && !isDeliveredIntake(intake) && intake.effect !== "proposes" && draft.missing.length === 0 && directEligible(view, views, () => true);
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
  const draft = await draftChosen(views, focus, landing, key, {}, requestId, context);
  const view = views.find(item => isExactAction(item, draft.action));
  if (!view || !directCreationAllowed(view, views, draft)) return { created: false, draft };
  return { created: true, draft, ...await runMade(owner, view, views, draft.input, context.actions, context.signal, lifetime) };
}

/** Runs the owner's action with the person's authority, and keeps how to take back what it made when the owner declared that. */
async function runMade(owner: UndoOwner, view: ActionView, views: readonly ActionView[], input: unknown, actions: DraftRequestContext["actions"], signal: AbortSignal, lifetime: AbortSignal):
  Promise<Pick<ContextualCreated, "subject" | "undo_token">> {
  const output = await actions.invoke(actionReferenceOf(view), input);
  const subject = actionResultSubject(view.action, input, output)?.subject;
  const undo = declaredUndo(view, output), install = undo && installOf(views, undo.reference);
  return { ...(subject ? { subject } : {}), ...(undo && install && !signal.aborted && !lifetime.aborted ? { undo_token: keepUndo(owner, views, install, undo, lifetime) } : {}) };
}

/** What became of one confirmed draft: made, or why not, so the page keeps that one with its words. */
export type ContextualMade = Pick<ContextualCreated, "subject" | "undo_token"> | { readonly error: string };

/**
 * `POST /api/contextual/make`: the drafts the person read, changed and confirmed on the page. The entry is looked up again in their own
 * directory and must take selected text; the action checks each input itself. One alone that fails is refused as the action refused it.
 */
export async function makeConfirmed(owner: UndoOwner, body: Record<string, unknown>, views: readonly ActionView[], context: Pick<DraftRequestContext, "actions" | "signal">, lifetime: AbortSignal = context.signal): Promise<{ made: ContextualMade[] }> {
  const entry = readEntry(body), view = entryView(views, entry, entry.intake_id);
  if (!view) throw contextualErrors.stale("Creation entry no longer exists", { key: "workbench.contextual.error.entry-missing" });
  if (!view.availability.available) throw unavailableChoice(view.availability);
  // A proposal is confirmed on the Assistant's card, which also says where it has to be approved.
  if (view.action.intake.effect === "proposes") throw contextualErrors.not_drafted("A proposal goes through a card", { key: "workbench.contextual.error.draft-unavailable" });
  const inputs = body.inputs;
  if (!Array.isArray(inputs) || !inputs.length || !inputs.every(isRecord) || (inputs.length > 1 && !view.action.intake.multiple)) throw invalid("inputs");
  const run = (input: unknown) => runMade(owner, view, views, input, context.actions, context.signal, lifetime);
  if (inputs.length === 1) return { made: [await run(inputs[0])] };
  const made: ContextualMade[] = [];
  for (const input of inputs) {
    context.signal.throwIfAborted();
    try { made.push(await run(input)); }
    catch (error) { made.push({ error: resolveActionErrorText(error) ?? readErrorWord("common.error.unavailable") }); }
  }
  return { made };
}

// --- Into something that already exists (`attach.find`) ---

export interface ContextualTarget { readonly subject: ActionSubject; readonly title: string; readonly plugin_title: string; readonly verb: string; readonly action: ActionReference & { provider_id: string } }

const findable = (views: readonly ActionView[], focus: SurfaceFocus) => views.filter(({ action, availability }) => action.attach?.find && availability.available
  && (!action.attach.places || action.attach.places.includes(focus.place ?? "main")));

/** `POST /api/contextual/find`: the objects by that name the words in hand can be added to, from the system search the person already uses. */
export async function findTargets(body: Record<string, unknown>, views: readonly ActionView[], actions: ContextualDirectory): Promise<{ targets: ContextualTarget[]; indexing?: true }> {
  const { focus } = readJudgeRequest(body, kindOwners(views)), takers = findable(views, focus);
  const search = views.find(view => view.capability_id === searchActions.references.capability_id && view.availability.available);
  if (!takers.length || !search) return { targets: [] };
  const kinds = [...new Set(takers.map(view => view.action.attach!.item_kind))];
  const { candidates, status } = await actions.invoke(actionReferenceOf(search),
    { kinds, query: readString(body.query, "query") }) as SearchReferencesResponse;
  // Not found and not looked through yet are different answers.
  return { ...(status === "indexing" ? { indexing: true as const } : {}), targets: candidates.flatMap(item => takers.filter(view => view.action.attach!.item_kind === item.kind && item.id !== focus.object.id).map(view => ({
    subject: { kind: item.kind, id: item.id }, title: item.label, plugin_title: item.plugin_title, verb: view.action.attach!.verb,
    action: actionReferenceOf(view) }))) };
}

/** `POST /api/contextual/put`: adds the words in hand to the object the person picked, read again from its owner right before (H3). */
export async function putInto(owner: UndoOwner, body: Record<string, unknown>, views: readonly ActionView[], confirm: ConfirmReferences | undefined, context: Pick<DraftRequestContext, "actions" | "signal">,
  lifetime: AbortSignal = context.signal): Promise<Pick<ContextualCreated, "subject" | "undo_token">> {
  const { focus } = readJudgeRequest(body, kindOwners(views)), target = isRecord(body.target) ? body.target : {}, reference = isRecord(body.action) ? body.action : {};
  const at = { kind: readString(target.kind, "target.kind"), id: readString(target.id, "target.id") };
  const view = findable(views, focus).find(item => isExactAction(item, reference) && item.action.attach!.item_kind === at.kind);
  if (!view) throw contextualErrors.not_offered("Target is not an attachment destination", { key: "common.error.conflict" });
  const text = passage(focus);
  if (!text.trim()) throw contextualErrors.empty("No text to attach", { key: "workbench.context-bus.there-nothing-put" });
  const [usable] = confirm ? await confirm([at], [at.kind]) : [false];
  if (!usable) throw contextualErrors.reference_unavailable("Attachment reference is unavailable", { key: "workbench.contextual.error.reference-unavailable" });
  const fields = isRecord(view.action.input_schema.properties) ? view.action.input_schema.properties : {};
  return runMade(owner, view, views, { id: at.id, [view.action.attach!.material_field!]: text, ...("source" in fields ? { source: { title: focus.object.title || focus.object.kind } } : {}) },
    context.actions, context.signal, lifetime);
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
  /** Home whose text model (or connected judgment service) answers the judgment; absent means rules only. */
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
  /** Whether the person keeps this object from AI in this project: no word of it goes to the judgment. */
  readonly keptFromAi?: (subject: { readonly kind: string; readonly id: string }) => boolean;
}

/** `directory` names whose directory this is: the Home, the project and the person (BCC-11). A project id alone is not unique across Homes. */
interface Directory {
  views: readonly ActionView[];
  hints: ReadonlyMap<string, string>;
  /** What a person calls an entry's destination. The entry itself keeps its original `title`, which a drafting model reads. */
  names: ReadonlyMap<string, string>;
  fragments: ReturnType<typeof resolveActionLibraryWords>["fragments"];
}
type Caller = Pick<ContextualHttpPorts, "keptFromAi"> & { readonly project_id: string; readonly directory: string; readonly actions: ContextualActions; catalog(): Promise<Directory> };

const DIRECTORY_TTL_MS = 3_000;
/** One service per Home: per-pane cancellation and the judgment cache outlive a single request, and go with the Home's Host. */
const services = homeSlot("contextual-judgment", (home: string) => createJudgmentService(home));
let homeless: ContextualJudgmentService<Caller> | undefined;
type DirectoryCache = Map<string, { at: number; load: Promise<Directory> }>;
type DirectoryCacheEntry = { readonly cache: DirectoryCache; stop(): void };
/** Per-Home short-lived action directory cache: clears on permission revocation, plugin directory changes, and Home close. */
const directoryCaches = homeSlot(
  "contextual-directories",
  (home: string): DirectoryCacheEntry => {
    const cache: DirectoryCache = new Map();
    let entry: DirectoryCacheEntry | undefined;
    const stopRevocations = onHomePermissionRevoked(home, () => cache.clear());
    const events = pluginPagesFor(home).events;
    const stopDirectory = events.subscribe(events.cursor, frame => {
      if (frame.kind === "directory") cache.clear();
    }, undefined, () => {
      cache.clear();
      if (entry) dropHomeTable(home, directoryCaches, entry);
    });
    return entry = { cache, stop() { stopRevocations(); stopDirectory(); cache.clear(); } };
  },
  { release: entry => entry.stop() },
);
let homelessDirectories: DirectoryCache | undefined;
const actionKey = (provider: string, capability: string) => JSON.stringify([provider, capability]);

// The rule result and the later judgment share one discovery. A slow judgment keeps the exact display
// words of the directory that supplied its choices even if another request refreshes the cache.
function callerFor(ports: ContextualHttpPorts): Caller {
  const home = ports.homeDirectory ? homeTablesKey(ports.homeDirectory) : null;
  const directories = home ? homeTable(home, directoryCaches).cache : (homelessDirectories ??= new Map());
  const directory = JSON.stringify([home, ports.scope, ports.actor_id, activeLocale()]);
  const actions = wordedActions(ports);
  let held: Promise<Directory> | undefined;
  return { project_id: ports.scope, directory, actions, ...(ports.keptFromAi ? { keptFromAi: ports.keptFromAi } : {}), catalog() {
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
    const names = new Map([...words.verbs].flatMap(([view, { title }]) => title === undefined ? [] : [[actionKey(view.provider.provider_id, view.capability_id), title] as const]));
    if (words.verbs.size === 0 && words.providers.size === 0) return { views, hints, names, fragments: words.fragments };
    return { hints, names, fragments: words.fragments, views: views.map(view => {
      const verb = words.verbs.get(view), provider = words.providers.get(view);
      if (verb === undefined && provider === undefined) return view;
      const { intake, attach } = view.action;
      return { ...view, ...(provider === undefined ? {} : { provider: { ...view.provider, title: provider } }),
        ...(verb === undefined ? {} : { action: { ...view.action,
          ...(intake ? { intake: { ...intake, ...(verb.intake === undefined ? {} : { verb: verb.intake }), ...(verb.needs ? { needs: verb.needs } : {}),
            ...(verb.file === undefined ? {} : { accepts: intake.accepts!.map(material => material.kind === "file" ? { ...material, hint: verb.file! } : material) }) } as PersonIntake } : {}),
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
 * What the person has had kept for where they are, through `memory.recall` (P3): a few short items, by the plugin's own cards, how they like to work,
 * and what is kept for this object or what it belongs to. What they selected is not sent along: it chooses nothing.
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
  const out = await invoke(actionReferenceOf(view), {
    situation: { plugin_id: focus.plugin_id, object_kind: focus.object.kind,
      objects: [{ plugin_id: focus.plugin_id, kind: focus.object.kind, id: focus.object.id },
        ...(focus.belongs_to ? [{ plugin_id: focus.belongs_to.plugin_id, kind: focus.belongs_to.kind, id: focus.belongs_to.id }] : [])] },
    limit: 6, budget_chars: 800 }, signal) as { state?: string; items?: readonly { kind?: unknown; text?: unknown }[] };
  if (out.state === "off") return { state: "off", items: [] };
  return { state: "ok", items: (out.items ?? []).filter(item => typeof item.text === "string" && item.text)
    .map(item => ({ kind: typeof item.kind === "string" ? item.kind : "memory", text: String(item.text) })) };
}

const readBody = (request: IncomingMessage) => readLocalWebBody(request, CONTEXTUAL_REQUEST_BYTES);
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
  return caller.actions.invoke(actionReferenceOf(view), {
    event_id: eventId, signal, subject: { capability_id: candidate.action.capability_id, label: cutHead(candidate.title, 40) },
    situation: { plugin_id: focus.plugin_id, object_kind: focus.object.kind, label: cutHead(situationLabel, 40) },
    occurrence: cutHead(focus.context_id, 120) });
}

const WORDING_CALLER = "contextual.judgment";

/** One short string that changes whenever the person saves or restores either question; `-` stands for the default. */
export const judgmentWordingRevision = (home: string): string =>
  `${promptRevision(home, CONTEXTUAL_NEXT) ?? "-"}.${promptRevision(home, CONTEXTUAL_SURFACE) ?? "-"}`;

function prepareQuestions(home: string, focus?: SurfaceFocus, asks = { place: false }) {
  const read = (prompt: typeof CONTEXTUAL_NEXT) => platformPrompt(home, prompt, "", WORDING_CALLER);
  const next = read(CONTEXTUAL_NEXT), surface = read(CONTEXTUAL_SURFACE);
  const { opening, hint, forms } = judgmentFraming(focus);
  const parts = [next, surface, read(opening), ...(hint ? [read(hint)] : []), ...(asks.place ? [read(PLACE)] : []), ...Object.values(forms).map(read), read(MATERIALS_NOTICE)];
  const callId = randomUUID();
  return { words: { next: next.system, surface: surface.system }, recordUse: () => { for (const part of parts) part.recordUse(callId); } };
}

export const judgmentWording = (home: string): JudgmentWording => prepareQuestions(home).words;

function serviceFor(home: string | undefined): ContextualJudgmentService<Caller> {
  return home ? homeTable(home, services) : homeless ??= createJudgmentService(undefined);
}

function createJudgmentService(home: string | undefined): ContextualJudgmentService<Caller> {
  return createContextualJudgmentService<Caller>({
    directory, keptFromAi: (caller, subject) => caller.keptFromAi?.(subject) ?? false,
    ...(home ? { evaluate: contextualEvaluator(home), configured: () => contextualModelReady(home),
      wording: { revision: () => judgmentWordingRevision(home), text: (focus, asks) => prepareQuestions(home, focus, asks) },
      locale: () => modelRoundLocale(home) } : {}),
    recall: async (focus, caller, signal) => recallForJudgment(focus, await directory(caller), caller.actions.invoke, signal),
    screen: screenModelMaterial,
  });
}

/** Whether anything can answer now. Unreadable model settings count as yes: asking then fails, and the bar says it failed. */
function contextualModelReady(home: string): boolean {
  try { return judgmentAvailable(home); } catch { return true; }
}

/** The model the person has judgments made by, asked the bar's questions in one call; one that only picks may also say that nothing stands out. */
const contextualEvaluator = (home: string): ContextualEvaluate<Caller> => async ({ state, questions, caller, signal, recordUse }) => {
  const asked = Object.fromEntries(Object.entries(questions).map(([name, { instructions, criteria }]) => [name, { type: "choice" as const, instructions, options: criteria,
    ...(name === "next" ? { unsure: UNSURE_OPTION.body } : {}),
    // Only the entry's slot hangs on it: an answer without it still ranks the actions.
    ...(name === "place" ? { optional: true as const } : {}) }]));
  const { answers, model } = await askJudgment(home, undefined, hostTextOrigin({ project_id: caller.project_id }))({ questions: asked, state, signal, recordUse });
  // A model that found nothing standing out says so in this module's own word for it.
  return { model, body: { answers: Object.fromEntries(Object.entries(answers).map(([name, { choice, probabilities }]) => [name, { choice: choice ?? UNSURE_KEY, ...(probabilities ? { probabilities } : {}) }])) } };
};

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
  // What one item of a surface is, for a surface that opens several kinds (119-4): the owner of each is asked for it, as the person.
  if (url.pathname === "/api/contextual/object") {
    if (request.method !== "POST") { sendJson(response, 405, { error: "Method not allowed" }); return true; }
    try {
      const body = await readBody(request), surface = readString(body.surface, "surface"), id = readString(body.id, "id");
      if (body.kind !== undefined) { sendJson(response, 200, { object: await surfaceFile(ports.actions(), surface, readString(body.kind, "kind"), id) }); return true; }
      sendJson(response, 200, { object: await surfaceObject(await ports.actions().discover(({ action }) => Boolean(action.search_source?.kinds.some(entry => entry.surface === surface))), ports.confirmReferences, surface, id) });
    } catch (error) { sendLocalWebRefusal(response, error); }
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
  // Where something from outside the window can go in this space (the desktop's edge wheel); with `kind`, where an object goes as the file its owner answers for.
  if (url.pathname === "/api/contextual/places") {
    if (request.method !== "GET") { sendJson(response, 405, { error: "Method not allowed" }); return true; }
    try {
      const { views, names } = await wordedActions(ports).catalog(), kind = url.searchParams.get("kind");
      sendJson(response, 200, { places: kind !== null && !fileSourceOf(kind, views) ? [] : handOverPlaces(views, view => names.get(actionKey(view.provider.provider_id, view.capability_id))) });
    }
    catch (error) { sendLocalWebRefusal(response, error); }
    return true;
  }
  const match = /^\/api\/contextual\/(candidates|destinations|judge|cancel|prepare|signal|draft|attach|create|make|find|put|hand-over|undo)$/u.exec(url.pathname);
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
        return draftRequest(body, views, { actions, ports: draftPorts(ports.homeDirectory, ports.scope), signal }, kindOwners(views));
      }));
      return true;
    }
    // What the person confirmed on the page, or picked to add their words to: neither is about a pane.
    if (route === "make" || route === "find" || route === "put" || route === "hand-over") {
      const actions = wordedActions(ports), owner = { project: ports.scope, actor: ports.actor_id };
      sendJson(response, 200, await whileWaited<object>(response, async signal => {
        const views = await actions.discover();
        if (route === "hand-over") return handOver(ports.scope, body, views, { actions, signal },
          (view, input) => runMade(owner, view, views, input, actions, signal, ports.undoLifetime ?? signal));
        return route === "find" ? findTargets(body, views, actions) : route === "put" ? putInto(owner, body, views, ports.confirmReferences, { actions, signal }, ports.undoLifetime)
          : makeConfirmed(owner, body, views, { actions, signal }, ports.undoLifetime);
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
        const key = body.intake_id === undefined ? readString(body.key, "key") : namedKey(body, views, focus, landing);
        return createChosen({ project: ports.scope, actor: ports.actor_id }, views, focus, landing, key, readString(body.request_id, "request_id"),
          { actions, ports: draftPorts(ports.homeDirectory, ports.scope), signal }, ports.undoLifetime);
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
    if (route === "destinations") {
      const [{ plan }, views] = await Promise.all([service.candidates(judgeRequest, caller), caller.actions.discover()]);
      sendJson(response, 200, { destinations: dropDestinations(views, judgeRequest.focus, judgeRequest.landing, plan.primary) });
      return true;
    }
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
    if (!sameActionReference(offer.action, candidate.action)) throw notOffered();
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

type SurfaceClaim = { kind: string; plugin_id: string };

/** Every kind each surface opens, with the plugin that owns it. */
function surfaceClaims(directory: readonly ActionView[]): Map<string, SurfaceClaim[]> {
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
  return new Map([...claims].map(([surface, claim]) => [surface, [...claim].map(entry => { const [kind, plugin_id] = JSON.parse(entry) as [string, string]; return { kind, plugin_id }; })]));
}

/** surface → the one kind it opens and the plugin that owns it; surfaces claimed by several kinds or plugins are left out. */
export const surfaceKinds = (directory: readonly ActionView[]): Record<string, SurfaceClaim> =>
  Object.fromEntries([...surfaceClaims(directory)].flatMap(([surface, claims]) => claims.length === 1 ? [[surface, claims[0]!]] : []));

/** The kind of one item of a surface, by whose owner reads it for the person now; null when none does. */
export async function surfaceObject(directory: readonly ActionView[], confirm: ConfirmReferences | undefined, surface: string, id: string): Promise<SurfaceClaim | null> {
  const claims = surfaceClaims(directory).get(surface) ?? [];
  const read = claims.length && confirm ? await confirm(claims.map(({ kind }) => ({ kind, id })), claims.map(({ kind }) => kind)) : [];
  return claims.find((_, index) => read[index]) ?? null;
}

/** A file that a plugin's page names and that is no item of the surface: its owner says whether it is there, by its name alone. */
async function surfaceFile(actions: ReturnType<ContextualHttpPorts["actions"]>, surface: string, kind: string, id: string): Promise<SurfaceClaim | null> {
  const source = fileSourceOf(kind, await actions.discover(({ action }) => isFileContentSource(action)));
  if (!source?.action.file_source?.kinds.some(entry => entry.kind === kind && entry.surface === surface)) return null;
  await actions.invoke(actionReferenceOf(source), { subject: { kind, id }, name_only: true });
  return { kind, plugin_id: source.provider.plugin_id ?? source.provider.provider_id };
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
