import { randomBytes } from "node:crypto";
import { prepareKnowledgeDispatch, type KnowledgeCatalogAccess, type PreparedKnowledgeCatalog } from "./knowledge-dispatch.js";
import type { AgentSessionLifecycleCapability } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ActionError, SUBJECT_REFERENCE_TYPE, SUBJECT_STATE_TYPE, actionReachesAudience, isSubjectReader, isSearchEntriesSource, searchRevisionOf, type ActionSubjectState } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ActionCallContext, ActionExecutionContext, ActionHandlerBinding, ActionProviderRegistration, ActionReference, ActionSubject, ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { fencedMaterials, instructed } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import {
  KNOWLEDGE_PROVIDER_ID,
  KNOWLEDGE_READ_PERMISSION,
  knowledgeActions,
  knowledgeManageActions,
  type KnowledgeCardsRequest,
  type KnowledgeEditRequest,
  type KnowledgeExcludeRequest,
  type KnowledgeGlobRequest,
  type KnowledgeGrepRequest,
  type KnowledgeListRequest,
  type KnowledgeLocateRequest,
  type KnowledgeOrganizeRequest,
  type KnowledgeOutlineRequest,
  type KnowledgeReadRequest,
  type KnowledgeReceiptsRequest,
  type KnowledgeSearchRequest,
} from "@molis-ai/molis-work-contracts/services/knowledge";
import { searchSourceKey, type SearchIndexPort } from "@molis-ai/molis-work-contracts/services/search";
import { KnowledgeCards, KnowledgeOrganizer, KnowledgeService, knowledgeCatalog, knowledgeCutPieces, knowledgeLocateData, knowledgeReader, locateSections, type KnowledgeAccess, type KnowledgeDraft, type KnowledgeLocateDraft,
  type KnowledgeCatalogSnapshot, type KnowledgeLocator, type KnowledgeWriter, type KnowledgeSource, type KnowledgeSourceState, knowledgeCardSource } from "@molis-ai/molis-work-service-knowledge";
import type { SearchService } from "@molis-ai/molis-work-service-search";
import { openKnowledgeCards } from "@molis-ai/molis-work-storage";
import { KNOWLEDGE_LOCATE, KNOWLEDGE_ORGANIZE } from "./agent-definitions/system-prompts.js";
import { resolveModelPrompt } from "./agent-definitions/instructions.js";
import { hostTextGeneration, type HostTextGeneration } from "./host-complete-text.js";
import { readKeptJson } from "@molis-ai/molis-work-service-agent-host";
import { outsidePluginAction } from "@molis-ai/molis-work-plugin-runtime";
import { runBackgroundWorkIn } from "./ui-locale-memory.js";
import { outsideWebSessionRequest } from "./web-sessions.js";
import { matchingActions, selectedActionClient, type HostActionClient } from "./local-host-types.js";

export interface KnowledgeHostPorts {
  homeDirectory: string;
  sessionLifecycle?(runtimeId: string): AgentSessionLifecycleCapability | undefined;
  search: Pick<SearchService, "query" | "indexedCatalog">;
  /** The search index: the catalog of each project is what it holds (spec §4.4). */
  index: Pick<SearchIndexPort, "catalog" | "document" | "sources" | "related">;
  clientFor(caller: ActionCallContext): HostActionClient;
  /** The project owner's authority, which indexing and organizing read every source with. */
  ownerContext?(projectId: string): Promise<ActionCallContext>;
  /** Whether background catch-up and organizing may run for this project (never wakes sleeping partition plugins). */
  backgroundReady?(projectId: string): boolean;
  /** The project's text model now (tests give their own); by default the Home's configured text model. */
  writer?(): KnowledgeWriter | null;
  /** The text model `knowledge.locate` asks (tests give their own); by default the Home's configured text model. */
  locator?(): KnowledgeLocator | null;
  quota?: { pieces: number; chars: number };
  onError?(error: unknown, where: string): void;
}

export interface KnowledgeHost {
  readonly registration: ActionProviderRegistration;
  readonly organizer: KnowledgeOrganizer;
  /** Something in a project's catalog may have changed: organize it shortly after. */
  changed(projectId: string | null): void;
  /** Cancel any pending background organize timer when a project closes or sleeps. */
  projectClosed(projectId: string): void;
  /**
   * Resolves once nothing waits or runs for the project: no pending organize timer (it fires or is cleared first), no catch-up under
   * way and no organizing pass. What it settled on is the result to read, not a guess at how long that takes.
   */
  settled(projectId: string): Promise<void>;
  projectDeleted(projectId: string): void;
  /** How many pieces a caller whose directory is `views` would see listed in a project, by source (no titles, no text). */
  tally(projectId: string, views: readonly ActionView[]): { total: number; sources: Array<{ plugin_title: string; count: number }> };
  /** A round's catalog for that caller (specs/project-knowledge §6.4): whole when small, otherwise the pieces related to `words`. */
  catalog(projectId: string, views: readonly ActionView[], words: string, access: KnowledgeAccess): Promise<PreparedKnowledgeCatalog>;
  close(): Promise<void>;
}

const KICK_DELAY_MS = 2_000;
// Only what a card cannot be without is required: a title and a brief. Keywords and section notes are typed but optional, and
// cardOrganized keeps the notes that name a given section with a summary, so one stray note no longer costs the whole card
// (measured with MiniMax: a missing keywords field, a note carrying the section's title instead of a summary; spec §14 K1).
const CARD_SCHEMA = { type: "object", properties: { title: { type: "string" }, brief: { type: "string" }, keywords: { type: "array", items: { type: "string" } },
  sections: { type: "array", items: { type: "object", properties: { anchor: { type: "string" }, summary: { type: "string" } } } } },
  required: ["title", "brief"] } as const;

/** The Home's text model writing one card with the registered instruction; null when no text model is configured. */
export function knowledgeModelWriter(homeDirectory: string, generate: HostTextGeneration | undefined = hostTextGeneration({ homeDirectory })): KnowledgeWriter | null {
  if (!generate) return null;
  return async (input, signal, beforeDispatch, reader) => {
    let recordUse: (() => void) | undefined;
    // Plain-text section titles may be an entire paragraph. The preview already shows its opening; the offset addresses the rest.
    const data = input.material ? { ...input, sections: input.sections.map(({ anchor, offset }) => ({ anchor, offset })) } : input;
    const prompt = resolveModelPrompt(homeDirectory, instructed(KNOWLEDGE_ORGANIZE, fencedMaterials(data, randomBytes(8).toString("hex"))), KNOWLEDGE_ORGANIZE.prompt_id,
      { onDispatch: record => { recordUse = record; } });
    // The use is recorded when the call is dispatched, not when its text is read: a call refused first (the generation log's
    // `actions.forbidden`) is no use of the prompt, and counting it made two generations over the same Home differ.
    // The Host's clock ends only the wait for an answer; the card is sized by the model's window, not by a number of ours (D-30).
    const result = await generate(prompt, {
      structured: { mode: "local", name: "knowledge_card", schema: CARD_SCHEMA as never }, signal,
      ...(reader ? { readText: reader.read, assertDispatchCurrent: reader.assertCurrent } : {}),
      beforeDispatch: async () => { beforeDispatch?.(); await reader?.prepare(); recordUse?.(); }, maxOutputTokens: "model-window" });
    return keptCard(result);
  };
}

/**
 * The card as the model wrote it, kept although it may not be all it was asked to be (decision 70): a structure that did not check out
 * or a reply cut off is read as far as it goes, and what organizing cannot use is left out where the card is made (`cardOrganized`). An
 * answer with no card fields at all (prose) is kept as the card's brief, under the title the card has: the person reads it and edits it.
 */
function keptCard(result: { structured?: unknown; value: string }): KnowledgeDraft {
  const read = result.structured === undefined ? readKeptJson(result.value) : { value: result.structured };
  const value = read?.value as Partial<Record<keyof KnowledgeDraft, unknown>> | undefined;
  const written = (field: unknown) => typeof field === "string" && field.trim().length > 0;
  if (value && typeof value === "object" && !Array.isArray(value) && (written(value.title) || written(value.brief))) return value as KnowledgeDraft;
  return { title: "", brief: result.value.trim() };
}

const LOCATE_SCHEMA = { type: "object", properties: { sections: { type: "array", items: { type: "object",
  properties: { piece: { type: "integer" }, anchor: { type: "string" }, reason: { type: "string" } } } } }, required: ["sections"] } as const;

/** The Home's text model choosing sections for `knowledge.locate` with the registered instruction; null when none is configured. */
export function knowledgeModelLocator(homeDirectory: string): KnowledgeLocator | null {
  const generate = hostTextGeneration({ homeDirectory });
  if (!generate) return null;
  return async input => {
    let recordUse: (() => void) | undefined;
    const prompt = resolveModelPrompt(homeDirectory, instructed(KNOWLEDGE_LOCATE, knowledgeLocateData(input, randomBytes(8).toString("hex"))), KNOWLEDGE_LOCATE.prompt_id,
      { onDispatch: record => { recordUse = record; } });
    // Dispatched like a card's call: recorded at dispatch, so a refused locate call is no use of the prompt either.
    const result = await generate(prompt, { structured: { mode: "local", name: "knowledge_sections", schema: LOCATE_SCHEMA as never },
      beforeDispatch: async () => { recordUse?.(); }, maxOutputTokens: "model-window" });
    // An answer that is not all it was asked to be is read as far as it goes (decision 70); `locateSections` keeps the picks that are real.
    const draft = (result.structured ?? readKeptJson(result.value)?.value) as KnowledgeLocateDraft | undefined;
    if (!draft || typeof draft !== "object") throw new Error("模型没有给出合格式的选节结果");
    return draft;
  };
}

/** Bind one current source, reader and optional state query. The card token is only a conservative strategy marker. */
function subjectOwner(views: readonly ActionView[], project: string, subject: ActionSubject, source?: KnowledgeSource) {
  const readers = views.filter(view => view.availability.available && isSubjectReader(view.action) && view.action.subject_kinds.includes(subject.kind)
    && (view.provider.project_id ?? project) === project
    && (!source || view.provider.provider_id === source.provider_id && (view.provider.plugin_id ?? view.provider.provider_id) === source.plugin_id));
  if (readers.length !== 1 || !readers[0]!.availability.available) return null;
  const reader = readers[0]!;
  const same = (view: ActionView) => view.provider.provider_id === reader.provider.provider_id && view.provider.plugin_id === reader.provider.plugin_id
    && view.provider.plugin_install_id === reader.provider.plugin_install_id && view.provider.project_id === reader.provider.project_id;
  const states = views.filter(view => same(view) && view.action.input_type === SUBJECT_REFERENCE_TYPE && view.action.output_type === SUBJECT_STATE_TYPE && view.action.subject_kinds.includes(subject.kind));
  if (states.length > 1 || states[0] && !states[0].availability.available) return null;
  if (!source && !states.length) return { reader, source: undefined, state: undefined };
  const sources = views.filter(view => same(view) && isSearchEntriesSource(view.action) && view.action.search_source?.kinds.some(kind => kind.kind === subject.kind)
    && (!source || searchSourceKey({ project_id: view.provider.project_id ?? (view.action.scope === "project" ? project : null), provider_id: view.provider.provider_id,
      capability_id: view.capability_id }) === source.source_key));
  if (sources.length !== 1 || !sources[0]!.availability.available) return null;

  return { reader, source: sources[0]!, state: states[0] };
}

const isKnowledgeSourceAction = ({ action }: { readonly action: ActionView["action"] }) =>
  isSearchEntriesSource(action)
  || isSubjectReader(action)
  || (action.input_type === SUBJECT_REFERENCE_TYPE && action.output_type === SUBJECT_STATE_TYPE);

/** Only this invocation's current directory and ordinary Action controls authorize the query; errors never mean deleted. */
async function querySubjectState(access: KnowledgeAccess, subject: ActionSubject, source?: KnowledgeSource, views?: readonly ActionView[]): Promise<KnowledgeSourceState> {
  const caller = knowledgeReader(access);
  if (!caller.project_id) return "unknown";
  try {
    const currentViews = views ?? await matchingActions(access.client as HostActionClient, caller, isKnowledgeSourceAction);
    const owner = subjectOwner(currentViews, caller.project_id, subject, source);
    if (!owner) return "unknown";
    if (!owner.state) {
      if (source?.state_required) return "unknown";
      if (views) caller.assert_authority_current?.();
      return undefined;
    }
    if (!owner.source) return "unknown";
    const ref = (view: ActionView) => ({ capability_id: view.capability_id, provider_id: view.provider.provider_id });
    for (const view of [owner.source, owner.reader]) await caller.validate_authority?.(ref(view));
    const capture = (access as KnowledgeCatalogAccess).captureSubjectState;
    let captured = false;
    const control = capture && source ? capture(subject, source, owner.reader, owner.state, owner.source) : undefined;
    const result = await access.client.invoke(control ? { ...caller, subject_state_capture: { ...control, accept: held => { control.accept(held); captured = true; } } } : caller,
      ref(owner.state), { subject_id: subject.id }) as ActionSubjectState;
    if (capture && !captured) return "unknown";
    for (const view of [owner.source, owner.reader, owner.state]) caller.assert_authority_current?.(ref(view), view.action.permissions);
    if (!result || result.subject?.kind !== subject.kind || result.subject.id !== subject.id || !["active", "archived", "deleted"].includes(result.state)) return "unknown";
    return result.state;
  } catch { return "unknown"; }
}

const allowedForPlugin = (view: ActionView) =>
  !(isSubjectReader(view.action) || isSearchEntriesSource(view.action)) || actionReachesAudience(view.action, "agent");

function pluginKnowledgeClient(client: HostActionClient): HostActionClient {
  return {
    discover: async caller => (await client.discover(caller)).filter(allowedForPlugin),
    discoverOne: async (caller, reference) => {
      const view = await client.discoverOne(caller, reference);
      return view && allowedForPlugin(view) ? view : undefined;
    },
    discoverMatching: async (caller, select) => (await matchingActions(client, caller, select)).filter(allowedForPlugin),
    invoke: async (caller, reference, input) => {
      const target = await client.discoverOne(caller, reference);
      if (target && !allowedForPlugin(target)) throw new ActionError("actions.forbidden", "插件不能代读仅限本人的对象来源");
      return client.invoke(caller, reference, input);
    },
  };
}

/**
 * Host wiring for project knowledge (specs/project-knowledge): the provider `system.knowledge` over the system search it rides
 * on, the Home's card store, and organizing in the background. It is registered and closed together with search
 * (search-actions.ts), since every card comes from search's index.
 */
export function createKnowledgeHost(ports: KnowledgeHostPorts): KnowledgeHost {
  const store = openKnowledgeCards({ homeDirectory: ports.homeDirectory });
  // The catalog is the search index as its owner authorizes now; a subject whose owner reports state is listed only while that owner
  // still recognizes it, and its revision follows the text the index holds, so a changed state-owning subject is organized again.
  // Sources the index does not hold completely yet (after a Home restore it holds none) are named, so their cards are not judged.
  const catalog = async (projectId: string): Promise<KnowledgeCatalogSnapshot | null> => {
    if (!ports.ownerContext || closed) return null;
    const caller = await ports.ownerContext(projectId), client = ports.clientFor(caller);
    const current = await ports.search.indexedCatalog({ caller, client: selectedActionClient(client, isKnowledgeSourceAction) });
    if (closed) return null;
    const unsettled = new Set(current.unsettled());
    const pieces = knowledgeCatalog(current, projectId).map(piece => { piece.assertCurrent = current.assertCurrent; return piece; });
    return { unsettled, pieces: pieces.flatMap(piece => {
      const owner = subjectOwner(current.views, projectId, piece.subject, piece), previous = store.get(projectId, piece.subject);
      if (!owner || !owner.state && previous && knowledgeCardSource(previous).state_required) return [];
      if (!owner.state) return [piece];
      return [{ ...piece, revision: `content-v1:${searchRevisionOf([piece.title, piece.summary, piece.content])}`,
        prepareRead: async () => {
          const dispatch = prepareKnowledgeDispatch(caller, store, runtimeId => ports.sessionLifecycle?.(runtimeId));
          try {
            const state = await querySubjectState({ caller, client, captureSubjectState: dispatch.capture } as KnowledgeCatalogAccess, piece.subject, piece, current.views);
            const control = state === "active" && dispatch.select([piece]);
            if (!control) throw new ActionError("actions.forbidden", "原资料当前不可用于整理");
            return control;
          } catch (error) { dispatch.dispose(); throw error; }
        } }];
    }),
    sourceState: (source, subject) => {
      if (closed || (ports.backgroundReady && !ports.backgroundReady(projectId))) return Promise.resolve("unknown");
      return querySubjectState({ caller, client }, subject, source, current.views);
    } };
  };
  const organizer = new KnowledgeOrganizer({ store, catalog,
    sourceState: async (projectId, source, subject) => {
      if (!ports.ownerContext || (ports.backgroundReady && !ports.backgroundReady(projectId))) return "unknown";
      const caller = await ports.ownerContext(projectId);
      return querySubjectState({ caller, client: ports.clientFor(caller) }, subject, source);
    },
    writer: ports.writer ?? (() => knowledgeModelWriter(ports.homeDirectory)), ...(ports.quota ? { quota: ports.quota } : {}), ...(ports.onError ? { onError: ports.onError } : {}) });
  const discoverViews = (asked: KnowledgeAccess) => matchingActions(asked.client as HostActionClient, knowledgeReader(asked), isKnowledgeSourceAction);
  const service = new KnowledgeService({ sourceState: querySubjectState, discoverViews, search: (access, input) => ports.search.query({ client: access.client, caller: knowledgeReader(access) }, input), cards: store,
    cut: projectId => knowledgeCutPieces(ports.index, projectId),
    related: (projectId, query, limit, snippets) => ports.index.related(projectId, query, limit, snippets).map(document => ({ kind: document.kind, id: document.object_id, snippet: document.snippet })) });
  const cards = new KnowledgeCards(store, organizer);
  const timers = new Map<string, { readonly timer: ReturnType<typeof setTimeout>; readonly done: { readonly promise: Promise<void>; resolve(): void } }>();
  /** Ends a project's pending timer, firing or not: whoever waits in `settled` hears it. */
  const clearTimer = (projectId: string) => {
    const pending = timers.get(projectId);
    if (!pending) return;
    clearTimeout(pending.timer); timers.delete(projectId); pending.done.resolve();
  };
  const settling = new Set<Promise<void>>();
  let closed = false;
  // Something in the project changed with nobody searching: its sources are brought current with the owner's authority first, so
  // the catalog (each round's directory and counts, the cards) holds the new piece before anyone asks for it.
  const settle = async (projectId: string) => {
    if (closed || (ports.backgroundReady && !ports.backgroundReady(projectId))) return;
    if (ports.ownerContext) {
      try {
        const owner = await ports.ownerContext(projectId);
        if (closed || (ports.backgroundReady && !ports.backgroundReady(projectId))) return;
        await service.catchUp({ client: ports.clientFor(owner), caller: owner });
      } catch (error) { ports.onError?.(error, "knowledge.catch_up"); return; }
    }
    if (!closed && (!ports.backgroundReady || ports.backgroundReady(projectId))) await organizer.kick(projectId);
  };
  const changed = (projectId: string | null, debounce = false) => {
    if (closed || !projectId) return;
    if (timers.has(projectId)) {
      if (!debounce) return;
      clearTimer(projectId);
    }
    let resolve!: () => void;
    const done = { promise: new Promise<void>(settle => { resolve = settle; }), resolve: () => resolve() };
    const timer = setTimeout(() => {
      timers.delete(projectId);
      const work = outsidePluginAction(() => outsideWebSessionRequest(() => runBackgroundWorkIn(ports.homeDirectory, () => settle(projectId)))).finally(() => settling.delete(work));
      settling.add(work);
      done.resolve();
      void work.catch(error => ports.onError?.(error, "knowledge.catch_up"));
    }, KICK_DELAY_MS);
    (timer as { unref?: () => void }).unref?.();
    timers.set(projectId, { timer, done });
  };
  /**
   * A Plugin holding `knowledge:read` (Coding reading what the person picked for its round) reads the project's knowledge with the
   * project owner's authority, as indexing and organizing do: a Plugin is not offered the sources' own readers. The receipt, the
   * round's fill and the pieces kept from agents are still the Plugin's call's, and it stays bound to that call's own authority.
   */
  const access = async (caller: ActionExecutionContext, action: ActionReference): Promise<KnowledgeAccess> => {
    const asked: KnowledgeAccess = { client: ports.clientFor(caller), caller, workspace: caller, beforeEffect: caller.beforeEffect };
    if (caller.audience !== "plugin" || !caller.project_id || !caller.permissions.includes(KNOWLEDGE_READ_PERMISSION) || !ports.ownerContext) return asked;
    const owner = await ports.ownerContext(caller.project_id), origin = { ...action, provider_id: KNOWLEDGE_PROVIDER_ID };
    return { ...asked, client: pluginKnowledgeClient(asked.client), reader: { ...owner, ...(caller.signal ? { signal: caller.signal } : {}),
      validate_authority: async reference => { await caller.validate_authority?.(origin); await owner.validate_authority?.(reference); },
      assert_authority_current: (reference, permissions) => { caller.assert_authority_current?.(origin); owner.assert_authority_current?.(reference, permissions); } } };
  };
  // Listing brings the project's sources current first (a catch-up that fails still lists what is there); cards for what it found
  // are there before the list is read, and organizing them follows shortly after.
  const caughtUp = async (caller: ActionExecutionContext) => {
    const caught = await service.catchUp(await access(caller, knowledgeActions.list)).catch(error => { ports.onError?.(error, "knowledge.catch_up"); return { listing: false }; });
    if (caller.project_id) await organizer.reconcile(caller.project_id).catch(error => ports.onError?.(error, "knowledge.reconcile"));
    changed(caller.project_id);
    return caught.listing;
  };
  // What a search or grep hands back carries refs, which resolve through the cards: a piece found before its card was written gets
  // one now, so the ref it was given reads it.
  const known = async (projectId: string | null | undefined, subjects: readonly ActionSubject[]) => {
    if (projectId && subjects.some(subject => !store.get(projectId, subject))) await organizer.reconcile(projectId).catch(error => ports.onError?.(error, "knowledge.reconcile"));
  };
  const handlers: ActionHandlerBinding[] = [
    { ...knowledgeActions.list, handle: async (caller, input) => service.list(await access(caller, knowledgeActions.list), input as KnowledgeListRequest, await caughtUp(caller)) },
    // A search brings the project's sources current; what it found new is organized shortly after.
    { ...knowledgeActions.search, handle: async (caller, input) => { const found = await service.search(await access(caller, knowledgeActions.search), input as KnowledgeSearchRequest);
      await known(caller.project_id, found.cards.map(card => card.subject)); changed(caller.project_id);
      return { ...found, cards: await service.activeResults(await access(caller, knowledgeActions.search), found.cards) }; } },
    { ...knowledgeActions.outline, handle: async (caller, input) => service.outline(await access(caller, knowledgeActions.outline), input as KnowledgeOutlineRequest) },
    { ...knowledgeActions.read, handle: async (caller, input) => service.read(await access(caller, knowledgeActions.read), input as KnowledgeReadRequest) },
    { ...knowledgeActions.grep, handle: async (caller, input) => { const found = await service.grep(await access(caller, knowledgeActions.grep), input as KnowledgeGrepRequest);
      await known(caller.project_id, found.found.map(piece => piece.subject));
      if (found.found.length) {
        const asked = await access(caller, knowledgeActions.grep);
        const views = await discoverViews(asked);
        for (const piece of found.found) await service.assertActive(asked, piece.subject, views);
      }
      return found; } },
    { ...knowledgeActions.glob, handle: async (caller, input) => service.glob(await access(caller, knowledgeActions.glob), input as KnowledgeGlobRequest) },
    // Waits on the model: the section trees are read with the caller's authority, and a call no longer current answers nothing.
    { ...knowledgeActions.locate, handle: async (caller, input) => { const asked = await access(caller, knowledgeActions.locate);
      const request = input as KnowledgeLocateRequest;
      const selected = service.named(asked, request.subjects);
      return locateSections({ ...request, subjects: selected }, subject => service.outline(asked, { subject }), (ports.locator ?? (() => knowledgeModelLocator(ports.homeDirectory)))(),
        async () => { await caller.beforeEffect(); if (selected.length) { const views = await discoverViews(asked); for (const subject of selected) await service.assertActive(asked, subject, views); } }); } },
    // A page past the first comes from the same catch-up as the first: paging through every card catches up once. Cards named by
    // key are for a list that shows those pieces: the project is not caught up for them, and a piece with no card yet gets one.
    { ...knowledgeManageActions.cards, handle: async (caller, input) => { const asked = input as KnowledgeCardsRequest;
      if (asked.subjects) { await known(caller.project_id, asked.subjects); return cards.list(caller, asked); }
      return cards.list(caller, asked, asked.offset ? false : await caughtUp(caller)); } },
    { ...knowledgeManageActions.receipts, handle: (caller, input) => cards.receipts(caller, input as KnowledgeReceiptsRequest) },
    { ...knowledgeManageActions.edit, handle: async (caller, input) => { await caller.beforeEffect(); return cards.edit(caller, input as KnowledgeEditRequest); } },
    { ...knowledgeManageActions.exclude, handle: async (caller, input) => { await caller.beforeEffect(); return cards.exclude(caller, input as KnowledgeExcludeRequest); } },
    { ...knowledgeManageActions.organize, handle: async (caller, input) => { await caller.beforeEffect(); return cards.organize(caller, input as KnowledgeOrganizeRequest); } },
  ];
  return {
    registration: { provider: { provider_id: KNOWLEDGE_PROVIDER_ID, title: "项目资料", title_text: { owner: "workbench", key: "workbench.provider.knowledge" }, kind: "system" },
      definitions: [...Object.values(knowledgeActions), ...Object.values(knowledgeManageActions)], handlers },
    organizer,
    changed: projectId => changed(projectId, true),
    projectClosed: projectId => { clearTimer(projectId); },
    projectDeleted: projectId => { clearTimer(projectId); organizer.removeProject(projectId); store.removeProject(projectId); },
    settled: async projectId => {
      for (;;) {
        const pending = timers.get(projectId);
        if (pending) { await pending.done.promise; continue; }
        if (settling.size) { await Promise.allSettled([...settling]); continue; }
        await organizer.idle(projectId);
        if (!timers.has(projectId) && !settling.size) return;
      }
    },
    tally: (projectId, views) => service.tally(projectId, views),
    catalog: async (projectId, views, words, access) => {
      if (access.caller.project_id !== projectId) throw new Error("资料目录与调用者项目不一致");
      const action = { ...knowledgeActions.list, provider_id: KNOWLEDGE_PROVIDER_ID };
      await access.caller.validate_authority?.(action);
      const dispatch = prepareKnowledgeDispatch(access.caller, store, runtimeId => ports.sessionLifecycle?.(runtimeId));
      try {
        const catalog = await service.catalog(projectId, views, words, { ...access, captureSubjectState: dispatch.capture } as KnowledgeCatalogAccess);
        access.caller.assert_authority_current?.(action, knowledgeActions.list.action.permissions);
        const control = dispatch.select(catalog.pieces);
        return { catalog, ...(control ? { control } : {}) };
      } catch (error) { dispatch.dispose(); throw error; }
    },
    close: async () => {
      service.close();
      closed = true;
      for (const projectId of [...timers.keys()]) clearTimer(projectId);
      await organizer.close();
      await Promise.all([...settling]);
      store.close();
    },
  };
}
