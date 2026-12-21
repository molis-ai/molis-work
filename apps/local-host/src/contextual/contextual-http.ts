import { randomUUID } from "node:crypto";
import { MATERIALS_NOTICE } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { draftReferenceActions } from "./draft-references.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readWorkbenchText } from "../ui-error-words.js";
import { ActionError, type ActionReference, type ActionView, type FragmentActionOffer } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ActionSelection } from "@molis-ai/molis-work-kernel";
import { FUNCTIONS_DEFAULT_MODEL } from "@molis-ai/molis-work-contracts/modules/functions";
import type { ContextualJudgeRequest, ContextualJudgeResponse, SurfaceFocus, SurfaceLanding } from "@molis-ai/molis-work-contracts/services/contextual";
import { contextualCandidates, judgmentFraming, type JudgmentWording } from "@molis-ai/molis-work-kernel/contextual";
import { modelDispatch, screenModelMaterial } from "@molis-ai/molis-work-service-agent-host";
import { platformPrompt, promptRevision } from "../agent-definitions/instructions.js";
import { CONTEXTUAL_NEXT, CONTEXTUAL_SURFACE } from "../agent-definitions/system-prompts.js";
import { draftPorts } from "../drafting/draft-wiring.js";
import { resolvePrologueInference } from "../prologue-inference-host.js";
import { modelRoundLocale } from "../reply-language.js";
import { typeSafeSource } from "../typesafe-connection.js";
import type { PluginTextReader } from "@molis-ai/molis-work-ui-host";
import { resolveActionLibraryWords } from "../action-words.js";
import { activeLocale } from "../web-locale.js";
import { readLocalWebBody as readBody, sendLocalWebJson as sendJson, sendLocalWebRefusal } from "../web-http.js";
import { prepareAttach, runAttach, type ConfirmReferences } from "./contextual-attach.js";
import { chosenCandidate, intakeKey, unavailableChoice } from "./contextual-choice.js";
import { createChosen, dismissCreatedUndo, undoCreated } from "./contextual-create.js";
import { draftRequest } from "./contextual-draft.js";
import { contextualErrors, invalid, readJudgeRequest, readString } from "./contextual-request.js";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { fragmentOffersInput, prepareSubjectOffer, sameReference } from "./contextual-service.js";
import { createContextualJudgmentService, type ContextualJudgmentService } from "./judgment-service.js";
import { homeSlot, homeTable } from "../home-tables.js";

/**
 * Workbench transport for context-driven interaction (specs/archive/contextual-interaction §4, §7). Candidates and their
 * prepared inputs come from the directory under the local person's own authority in this project; the judgment only
 * ranks them, through Jev on the Home's TypeSafe connection via Prologue. A chosen action runs here only when the person
 * confirmed it at its landing (`attach`), or it is a creation entry its owner can undo (`create`, and `undo` takes it back);
 * otherwise the page that owns the object runs it after the person confirms (P1), or the Assistant does through its cards (P2).
 */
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

/**
 * The wording of the two questions the bar puts to the judgment service, as the person left it in 设置 › 提示词. The judgment service reads the
 * revision on every judgment to know whether a cached answer was asked under the same words (a read of the register that records nothing),
 * and reads both questions together so the send records the same revisions it asked.
 */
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
    catch (error) {
      sendLocalWebRefusal(response, error);
    }
    return true;
  }
  const draftReference = /^\/api\/contextual\/draft-reference\/(issue|take)$/.exec(url.pathname);
  if (draftReference) {
    if (request.method !== "POST") { sendJson(response, 405, { error: "Method not allowed" }); return true; }
    try {
      const action = draftReference[1] === "issue" ? draftReferenceActions.issue : draftReferenceActions.take;
      sendJson(response, 200, await ports.actions().invoke(action, await readBody(request)));
    } catch (error) {
      sendLocalWebRefusal(response, error);
    }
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
  // An attach is computed from the landing and the passage, without a model (contextual-attach.ts).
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
