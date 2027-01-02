import { actionReferenceOf, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  ActionError, SUBJECT_REFERENCE_TYPE, SUBJECT_STATE_TYPE, actionReachesAudience, bindActionHandler,
  isSearchEntriesSource, isSubjectReader, searchRevisionOf,
  type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type ActionInputAuthority, type ActionProviderRegistration,
  type ActionReference, type ActionSubject, type ActionSubjectState, type ActionView,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { fencedMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { AgentSessionLifecycleCapability } from "@molis-ai/molis-work-contracts/services/agent-host";
import { KNOWLEDGE_CARD_STATES, KNOWLEDGE_PROVIDER_ID, KNOWLEDGE_READ_PERMISSION, knowledgeActions, knowledgeManageActions, knowledgeStandingAction, type KnowledgeCardState, type KnowledgeCardsResponse, type PreparedKnowledgeCatalog } from "@molis-ai/molis-work-contracts/services/knowledge";
import { searchSourceKey, type SearchIndexPort } from "@molis-ai/molis-work-contracts/services/search";
import { outsidePluginAction } from "@molis-ai/molis-work-plugin-runtime";
import { localizeActionErrorResponse, outsideWebSessionRequest } from "@molis-ai/molis-work-host-base";
import {
  aiReadingAuthority, isKept, KnowledgeCards, KnowledgeOrganizer, KnowledgeService, knowledgeCardSource, knowledgeCatalog,
  knowledgeCutPieces, knowledgeErrors, knowledgeLocateData, knowledgeReader, locateSections, openKnowledgeCards,
  type GoesWithout, type KnowledgeAccess, type KnowledgeCatalogSnapshot, type KnowledgeDraft, type KnowledgeLocateDraft, type KnowledgeOrganizerOptions,
  type KnowledgeLocator, type KnowledgeSource, type KnowledgeSourceState, type KnowledgeWriter,
} from "@molis-ai/molis-work-service-knowledge";
import type { SearchService } from "@molis-ai/molis-work-service-search";
import { preparePrompt, promptRequest } from "./agent-definitions/instructions.js";
import { KNOWLEDGE_LOCATE, KNOWLEDGE_ORGANIZE } from "./agent-definitions/system-prompts.js";
import { hostTextGeneration, hostTextOrigin, type HostTextGeneration, type HostTextObservationOrigin } from "@molis-ai/molis-work-service-models";
import { onAttentionChangeOf } from "@molis-ai/molis-work-service-attention";
import { onPluginChanged } from "./partition-plugin-scope.js";
import { matchingActions, selectedActionClient, type HostActionClient } from "./local-host-project-line.js";
import { LOCAL_OWNER_PERMISSIONS, localWebActionContext } from "./local-web-actions.js";
import { dispatchNativePluginJsonHttp } from "./native-plugin-http.js";
import { runBackgroundWorkIn } from "./product-home.js";
import type { HostPersonEntry } from "./project-host-ports.js";

import { prepareKnowledgeDispatch, type KnowledgeCatalogAccess } from "./knowledge-dispatch.js";

export { prepareKnowledgeDispatch, type KnowledgeCatalogAccess };

// ---- Knowledge host & model writers ----

export interface KnowledgeHostPorts {
  homeDirectory: string;
  sessionLifecycle?(runtimeId: string): AgentSessionLifecycleCapability | undefined;
  search: Pick<SearchService, "query" | "refresh" | "indexedCatalog">;
  index: Pick<SearchIndexPort, "catalog" | "document" | "sources" | "related">;
  clientFor(caller: ActionCallContext): HostActionClient;
  ownerContext?(projectId: string): Promise<ActionCallContext>;
  backgroundReady?(projectId: string): boolean;
  writer?: KnowledgeOrganizerOptions["writer"];
  locator?(): KnowledgeLocator | null;
  quota?: { pieces: number; chars: number };
  sameContent?: KnowledgeOrganizerOptions["sameContent"];
  /** Whether a fixed version tells of something this caller goes without. */
  goesWithout?: GoesWithout;
  onError?(error: unknown, where: string): void;
}

export interface KnowledgeHost {
  readonly registration: ActionProviderRegistration;
  readonly organizer: KnowledgeOrganizer;
  changed(projectId: string | null): void;
  projectClosed(projectId: string): void;
  settled(projectId: string): Promise<void>;
  projectDeleted(projectId: string): void;
  tally: KnowledgeService["tally"];
  catalog(projectId: string, views: readonly ActionView[], words: string, access: KnowledgeAccess): Promise<PreparedKnowledgeCatalog>;
  /** What a call that answers a model may be given of the pieces the person keeps from AI (`aiReadingAuthority`). */
  aiReading(caller: ActionCallContext, definition: ActionDefinition, input: unknown): ActionInputAuthority | undefined;
  keptFromAi(projectId: string, subject: ActionSubject): boolean;
  close(): Promise<void>;
}

const KICK_DELAY_MS = 2_000;
const CARD_SCHEMA = { type: "object", properties: { title: { type: "string" }, brief: { type: "string" }, keywords: { type: "array", items: { type: "string" } },
  sections: { type: "array", items: { type: "object", properties: { anchor: { type: "string" }, summary: { type: "string" } } } } },
  required: ["title", "brief"] } as const;
const LOCATE_SCHEMA = { type: "object", properties: { sections: { type: "array", items: { type: "object",
  properties: { piece: { type: "integer" }, anchor: { type: "string" }, reason: { type: "string" } } } } }, required: ["sections"] } as const;

export function knowledgeModelWriter(homeDirectory: string, projectId: string | null, generate: HostTextGeneration | undefined = hostTextGeneration({ homeDirectory })): KnowledgeWriter | null {
  if (!generate) return null;
  return async (input, signal, beforeDispatch, reader) => {
    const data = input.material ? { ...input, sections: input.sections.map(({ anchor, offset }) => ({ anchor, offset })) } : input;
    const prompt = preparePrompt(homeDirectory, { material_notice_offsets: [0], ...KNOWLEDGE_ORGANIZE, data: fencedMaterials(data, randomBytes(8).toString("hex")) });
    const result = await generate(prompt.user, promptRequest(prompt, {
      structured: { name: "knowledge_card", schema: CARD_SCHEMA as never }, signal,
      ...(reader && input.material ? { readText: reader.read } : {}),
      ...(reader ? { assertDispatchCurrent: reader.assertCurrent } : {}),
      origin: hostTextOrigin({ project_id: projectId }),
      beforeDispatch: async () => { beforeDispatch?.(); await reader?.prepare(); }, maxOutputTokens: "model-window" }));
    return keptCard(result);
  };
}

function keptCard(result: { structured?: unknown; value: string }): KnowledgeDraft {
  const value = result.structured as Partial<Record<keyof KnowledgeDraft, unknown>> | undefined;
  const written = (field: unknown) => typeof field === "string" && field.trim().length > 0;
  if (isRecord(value) && (written(value.title) || written(value.brief))) return value as KnowledgeDraft;
  return { title: "", brief: result.value.trim(), unstructured_reply: true };
}

export function knowledgeModelLocator(homeDirectory: string, caller?: HostTextObservationOrigin): KnowledgeLocator | null {
  const generate = hostTextGeneration({ homeDirectory });
  if (!generate) return null;
  return async (input, signal, beforeDispatch) => {
    const prompt = preparePrompt(homeDirectory, { material_notice_offsets: [0], ...KNOWLEDGE_LOCATE, data: knowledgeLocateData(input, randomBytes(8).toString("hex")) });
    const result = await generate(prompt.user, promptRequest(prompt, { structured: { name: "knowledge_sections", schema: LOCATE_SCHEMA as never },
      maxOutputTokens: "model-window", ...(signal ? { signal } : {}), ...(beforeDispatch ? { beforeDispatch } : {}), ...(caller ? { origin: caller } : {}) }));
    const draft = result.structured as KnowledgeLocateDraft | undefined;
    if (!draft || typeof draft !== "object") throw knowledgeErrors.answer_invalid("Model returned an invalid section selection", { key: "common.error.upstream" });
    return draft;
  };
}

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
  isSearchEntriesSource(action) || isSubjectReader(action)
  || (action.input_type === SUBJECT_REFERENCE_TYPE && action.output_type === SUBJECT_STATE_TYPE);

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
    for (const view of [owner.source, owner.reader]) await caller.validate_authority?.(actionReferenceOf(view));
    const capture = (access as KnowledgeCatalogAccess).captureSubjectState;
    let captured = false;
    const control = capture && source ? capture(subject, source, owner.reader, owner.state, owner.source) : undefined;
    const result = await access.client.invoke(control ? { ...caller, subject_state_capture: { ...control, accept: held => { control.accept(held); captured = true; } } } : caller,
      actionReferenceOf(owner.state), { subject_id: subject.id }) as ActionSubjectState;
    if (capture && !captured) return "unknown";
    for (const view of [owner.source, owner.reader, owner.state]) caller.assert_authority_current?.(actionReferenceOf(view), view.action.permissions);
    if (!result || result.subject?.kind !== subject.kind || result.subject.id !== subject.id || !["active", "archived", "deleted"].includes(result.state)) return "unknown";
    return result.state;
  } catch { return "unknown"; }
}

const allowedForPlugin = (view: Pick<ActionView, "action">) =>
  !(isSubjectReader(view.action) || isSearchEntriesSource(view.action)) || actionReachesAudience(view.action, "agent");

function pluginKnowledgeClient(client: HostActionClient): HostActionClient {
  return {
    discover: async (caller: ActionCallContext) => (await client.discover(caller)).filter(allowedForPlugin),
    discoverOne: async (caller: ActionCallContext, reference) => {
      const view = await client.discoverOne(caller, reference);
      return view && allowedForPlugin(view) ? view : undefined;
    },
    discoverMatching: async (caller: ActionCallContext, select) => (await matchingActions(client, caller, select)).filter(allowedForPlugin),
    invoke: async (caller: ActionCallContext, reference, input) => {
      const target = await client.discoverOne(caller, reference);
      if (target && !allowedForPlugin(target)) throw new ActionError("actions.forbidden", "Plugins cannot read owner-only sources", { text_key: "workbench.knowledge.error.owner-only" });
      return client.invoke(caller, reference, input);
    },
  };
}

/** What an AI may look things up in, as the local person has it: a search source only the person finds things in (their conversations) lists nothing here. */
async function buildKnowledgeCatalogSnapshot(
  ports: KnowledgeHostPorts,
  store: ReturnType<typeof openKnowledgeCards>,
  projectId: string,
  isClosed: () => boolean,
): Promise<KnowledgeCatalogSnapshot | null> {
  if (!ports.ownerContext || isClosed()) return null;
  const caller = await ports.ownerContext(projectId), client = ports.clientFor(caller);
  const current = await ports.search.indexedCatalog({ caller, client: selectedActionClient(client, view => isKnowledgeSourceAction(view) && (!isSearchEntriesSource(view.action) || allowedForPlugin(view))) });
  if (isClosed()) return null;
  // Each read of `views` checks every source's authority again. What follows runs without a pause, so one check covers all the pieces; `prepareRead` checks anew.
  const unsettled = new Set(current.unsettled()), views = current.views;
  const pieces = knowledgeCatalog(current, projectId).map(piece => { piece.assertCurrent = current.assertCurrent; return piece; });
  return {
    unsettled,
    pieces: pieces.flatMap(piece => {
      const owner = subjectOwner(views, projectId, piece.subject, piece), previous = store.get(projectId, piece.subject);
      if (!owner || !owner.state && previous && knowledgeCardSource(previous).state_required) return [];
      if (!owner.state) return [piece];
      return [{ ...piece, revision: `content-v1:${searchRevisionOf([piece.title, piece.summary, piece.content])}`,
        prepareRead: async () => {
          const dispatch = prepareKnowledgeDispatch(caller, store, runtimeId => ports.sessionLifecycle?.(runtimeId));
          try {
            const state = await querySubjectState({ caller, client, captureSubjectState: dispatch.capture } as KnowledgeCatalogAccess, piece.subject, piece, current.views);
            const control = state === "active" && dispatch.select([piece]);
            if (!control) throw new ActionError("actions.forbidden", "Source is unavailable for organization", { text_key: "workbench.knowledge.error.source-unavailable" });
            return control;
          } catch (error) { dispatch.dispose(); throw error; }
        } }];
    }),
    sourceState: (source, subject) => {
      if (isClosed() || (ports.backgroundReady && !ports.backgroundReady(projectId))) return Promise.resolve("unknown");
      return querySubjectState({ caller, client }, subject, source, current.views);
    },
  };
}

function createKnowledgeHandlers(
  ports: KnowledgeHostPorts,
  service: KnowledgeService,
  cards: KnowledgeCards,
  discoverViews: (asked: KnowledgeAccess) => Promise<readonly ActionView[]>,
  access: (caller: ActionExecutionContext, action: ActionReference) => Promise<KnowledgeAccess>,
  caughtUp: (caller: ActionExecutionContext) => Promise<boolean>,
  known: (projectId: string | null | undefined, subjects: readonly ActionSubject[]) => Promise<void>,
  changed: (projectId: string | null) => void,
): ActionHandlerBinding[] {
  return [
    bindActionHandler(knowledgeActions.list, async (input, caller) => service.list(await access(caller, knowledgeActions.list), input, await caughtUp(caller))),
    bindActionHandler(knowledgeActions.search, async (input, caller) => {
      const found = await service.search(await access(caller, knowledgeActions.search), input);
      await known(caller.project_id, found.cards.map(card => card.subject)); changed(caller.project_id);
      return { ...found, cards: await service.activeResults(await access(caller, knowledgeActions.search), found.cards) };
    }),
    bindActionHandler(knowledgeActions.outline, async (input, caller) => service.outline(await access(caller, knowledgeActions.outline), input)),
    bindActionHandler(knowledgeStandingAction, async (input, caller) => service.standing(await access(caller, knowledgeStandingAction), input.subjects)),
    bindActionHandler(knowledgeActions.read, async (input, caller) => service.read(await access(caller, knowledgeActions.read), input)),
    bindActionHandler(knowledgeActions.grep, async (input, caller) => {
      const found = await service.grep(await access(caller, knowledgeActions.grep), input);
      await known(caller.project_id, found.found.map(piece => piece.subject));
      if (found.found.length) {
        const asked = await access(caller, knowledgeActions.grep);
        const views = await discoverViews(asked);
        for (const piece of found.found) await service.assertActive(asked, piece.subject, views);
      }
      return found;
    }),
    bindActionHandler(knowledgeActions.glob, async (input, caller) => service.glob(await access(caller, knowledgeActions.glob), input)),
    bindActionHandler(knowledgeActions.locate, async (input, caller) => {
      const asked = await access(caller, knowledgeActions.locate);
      const selected = service.named(asked, input.subjects);
      return locateSections({ ...input, subjects: selected }, subject => service.outline(asked, { subject }), (ports.locator ?? (() => knowledgeModelLocator(ports.homeDirectory, caller)))(),
        async () => { await caller.beforeEffect(); if (selected.length) { const views = await discoverViews(asked); for (const subject of selected) await service.assertActive(asked, subject, views); } }, caller.signal);
    }),
    bindActionHandler(knowledgeManageActions.cards, async (asked, caller) => {
      if (asked.subjects) { await known(caller.project_id, asked.subjects); return cards.list(caller, asked); }
      return cards.list(caller, asked, asked.offset ? false : await caughtUp(caller));
    }),
    bindActionHandler(knowledgeManageActions.receipts, (input, caller) => cards.receipts(caller, input)),
    bindActionHandler(knowledgeManageActions.edit, async (input, caller) => { await caller.beforeEffect(); return cards.edit(caller, input); }),
    bindActionHandler(knowledgeManageActions.exclude, async (input, caller) => { await caller.beforeEffect(); return cards.exclude(caller, input); }),
    bindActionHandler(knowledgeManageActions.organize, async (input, caller) => { await caller.beforeEffect(); return cards.organize(caller, input); }),
  ];
}

export function createKnowledgeHost(ports: KnowledgeHostPorts): KnowledgeHost {
  const store = openKnowledgeCards({ homeDirectory: ports.homeDirectory });
  let closed = false;
  const organizer = new KnowledgeOrganizer({
    store,
    catalog: projectId => buildKnowledgeCatalogSnapshot(ports, store, projectId, () => closed),
    sourceState: async (projectId, source, subject) => {
      if (!ports.ownerContext || (ports.backgroundReady && !ports.backgroundReady(projectId))) return "unknown";
      const caller = await ports.ownerContext(projectId);
      return querySubjectState({ caller, client: ports.clientFor(caller) }, subject, source);
    },
    writer: ports.writer ?? (projectId => knowledgeModelWriter(ports.homeDirectory, projectId)),
    ...(ports.quota ? { quota: ports.quota } : {}), ...(ports.sameContent ? { sameContent: ports.sameContent } : {}),
    ...(ports.onError ? { onError: ports.onError } : {}),
  });
  const discoverViews = (asked: KnowledgeAccess) => matchingActions(asked.client as HostActionClient, knowledgeReader(asked), isKnowledgeSourceAction);
  const service = new KnowledgeService({
    sourceState: querySubjectState, discoverViews, ...(ports.goesWithout ? { goesWithout: ports.goesWithout } : {}),
    search: (access, input) => ports.search.query({ client: access.client, caller: knowledgeReader(access) }, input),
    cards: store,
    cut: projectId => knowledgeCutPieces(ports.index, projectId),
    related: (projectId, query, limit, { only, snippets }) => ports.index.related(projectId, query, limit, { only: ({ kind, object_id }) => only({ kind, id: object_id }), snippets }).map(document => ({ kind: document.kind, id: document.object_id, snippet: document.snippet })),
  });
  const cards = new KnowledgeCards(store, organizer);
  const timers = new Map<string, { readonly timer: ReturnType<typeof setTimeout>; readonly done: { readonly promise: Promise<void>; resolve(): void } }>();
  const clearTimer = (projectId: string) => {
    const pending = timers.get(projectId);
    if (!pending) return;
    clearTimeout(pending.timer); timers.delete(projectId); pending.done.resolve();
  };
  /** The project's sources in the search index are current before its cards are listed or written. */
  const catchUp = async (asked: KnowledgeAccess): Promise<{ listing: boolean; unfinished: readonly Promise<void>[] }> => {
    const { sources, unfinished } = await ports.search.refresh({ client: asked.client, caller: knowledgeReader(asked) }, { scope: "project" });
    return { listing: sources.some(source => source.state === "indexing"), unfinished };
  };
  const settling = new Set<Promise<void>>();
  let stopWaiting!: () => void;
  const closing = new Promise<void>(resolve => { stopWaiting = resolve; });
  const ready = (projectId: string) => !closed && (!ports.backgroundReady || ports.backgroundReady(projectId));
  const settle = async (projectId: string) => {
    if (!ready(projectId)) return;
    let unfinished: readonly Promise<void>[] = [];
    if (ports.ownerContext) {
      try {
        const owner = await ports.ownerContext(projectId);
        if (!ready(projectId)) return;
        ({ unfinished } = await catchUp({ client: ports.clientFor(owner), caller: owner }));
      } catch (error) { ports.onError?.(error, "knowledge.catch_up"); return; }
    }
    if (ready(projectId)) await organizer.kick(projectId);
    // What a slow source lists after that has no card yet, and nothing else comes back for it. None waits for another.
    await Promise.all(unfinished.map(async pass => {
      await Promise.race([pass, closing]);
      if (ready(projectId)) await organizer.kick(projectId);
    }));
  };
  const changed = (projectId: string | null, debounce = false) => {
    if (closed || !projectId) return;
    if (timers.has(projectId)) {
      if (!debounce) return;
      clearTimer(projectId);
    }
    let resolve!: () => void;
    const done = { promise: new Promise<void>(doneResolve => { resolve = doneResolve; }), resolve: () => resolve() };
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
  const access = async (caller: ActionExecutionContext, action: ActionReference): Promise<KnowledgeAccess> => {
    const asked: KnowledgeAccess = { client: ports.clientFor(caller), caller, workspace: caller, beforeEffect: caller.beforeEffect };
    if (caller.audience !== "plugin" || !caller.project_id || !caller.permissions.includes(KNOWLEDGE_READ_PERMISSION) || !ports.ownerContext) return asked;
    const owner = await ports.ownerContext(caller.project_id), origin = { ...action, provider_id: KNOWLEDGE_PROVIDER_ID };
    return { ...asked, client: pluginKnowledgeClient(asked.client), reader: { ...owner, ...(caller.reads_without?.length ? { reads_without: caller.reads_without } : {}), ...(caller.signal ? { signal: caller.signal } : {}),
      validate_authority: async reference => { await caller.validate_authority?.(origin); await owner.validate_authority?.(reference); },
      assert_authority_current: (reference, permissions) => { caller.assert_authority_current?.(origin); owner.assert_authority_current?.(reference, permissions); } } };
  };
  const caughtUp = async (caller: ActionExecutionContext) => {
    const caught = await catchUp(await access(caller, knowledgeActions.list)).catch(error => { ports.onError?.(error, "knowledge.catch_up"); return { listing: false }; });
    if (caller.project_id) await organizer.reconcile(caller.project_id).catch(error => ports.onError?.(error, "knowledge.reconcile"));
    changed(caller.project_id);
    return caught.listing;
  };
  const known = async (projectId: string | null | undefined, subjects: readonly ActionSubject[]) => {
    if (projectId && subjects.some(subject => !store.get(projectId, subject))) await organizer.reconcile(projectId).catch(error => ports.onError?.(error, "knowledge.reconcile"));
  };
  const sameContentCache = new Map<string, ReturnType<NonNullable<KnowledgeHostPorts["sameContent"]>>>();
  const clearSameContent = (projectId?: string | null) => {
    if (!projectId) sameContentCache.clear();
    else sameContentCache.delete(projectId);
  };
  const stopAttentionSame = onAttentionChangeOf(projectId => clearSameContent(projectId));
  const stopPluginSame = onPluginChanged(changedHome => { if (changedHome === ports.homeDirectory) clearSameContent(); });
  const liveSameContent: KnowledgeHostPorts["sameContent"] = ports.sameContent
    ? projectId => {
      if (sameContentCache.has(projectId)) return sameContentCache.get(projectId);
      const resolver = ports.sameContent!(projectId);
      if (!resolver) return undefined;
      const bySubject = new Map<string, (other: ActionSubject) => boolean>();
      const cached = (subject: ActionSubject) => {
        const key = `${subject.kind}\u0000${subject.id}`;
        let fn = bySubject.get(key);
        if (!fn) bySubject.set(key, fn = resolver(subject));
        return fn;
      };
      sameContentCache.set(projectId, cached);
      return cached;
    }
    : undefined;
  const handlers = createKnowledgeHandlers(ports, service, cards, discoverViews, access, caughtUp, known, changed);
  return {
    registration: { provider: { provider_id: KNOWLEDGE_PROVIDER_ID, title: "项目资料", title_text: { owner: "workbench", key: "workbench.provider.knowledge" }, kind: "system" },
      definitions: [...Object.values(knowledgeActions), knowledgeStandingAction, ...Object.values(knowledgeManageActions)], handlers },
    organizer,
    changed: projectId => { clearSameContent(projectId); changed(projectId, true); },
    projectClosed: projectId => { clearSameContent(projectId); clearTimer(projectId); },
    projectDeleted: projectId => { clearSameContent(projectId); clearTimer(projectId); organizer.removeProject(projectId); store.removeProject(projectId); },
    settled: async projectId => {
      for (;;) {
        const pending = timers.get(projectId);
        if (pending) { await pending.done.promise; continue; }
        if (settling.size) { await Promise.allSettled([...settling]); continue; }
        await organizer.idle(projectId);
        if (!timers.has(projectId) && !settling.size) return;
      }
    },
    tally: (projectId, views, reader) => service.tally(projectId, views, reader),
    catalog: async (projectId, views, words, catalogAccess) => {
      if (catalogAccess.caller.project_id !== projectId) throw new Error("Knowledge catalog and caller belong to different projects");
      const action = { ...knowledgeActions.list, provider_id: KNOWLEDGE_PROVIDER_ID };
      await catalogAccess.caller.validate_authority?.(action);
      const dispatch = prepareKnowledgeDispatch(catalogAccess.caller, store, runtimeId => ports.sessionLifecycle?.(runtimeId));
      try {
        const catalog = await service.catalog(projectId, views, words, { ...catalogAccess, captureSubjectState: dispatch.capture } as KnowledgeCatalogAccess);
        catalogAccess.caller.assert_authority_current?.(action, knowledgeActions.list.action.permissions);
        const control = dispatch.select(catalog.pieces);
        return { catalog, ...(control ? { control } : {}) };
      } catch (error) { dispatch.dispose(); throw error; }
    },
    aiReading: (caller, definition, input) => aiReadingAuthority(store, caller, definition, input, undefined, liveSameContent, ports.goesWithout),
    keptFromAi: (projectId, subject) => {
      const excluded = store.excluded(projectId);
      if (!excluded.length) return false;
      if (isKept(excluded, subject)) return true;
      const same = liveSameContent?.(projectId);
      return same ? excluded.some(piece => same(piece)(subject)) : false;
    },
    close: async () => {
      stopAttentionSame();
      stopPluginSame();
      clearSameContent();
      service.close();
      closed = true;
      stopWaiting();
      for (const projectId of [...timers.keys()]) clearTimer(projectId);
      await organizer.close();
      await Promise.all([...settling]);
      store.close();
    },
  };
}

// ---- Knowledge HTTP routes ----

const KNOWLEDGE_HTTP_PAGE = 200;
const KNOWLEDGE_HTTP_RECENT = 50;
const GET_ROUTES: ReadonlySet<string> = new Set(["overview", "receipts", "states", "card", "glob", "search"]);
const POST_ROUTES: ReadonlySet<string> = new Set(["states", "edit", "exclude", "organize"]);

export async function handleKnowledgeHttp(request: IncomingMessage, response: ServerResponse, url: URL,
  ports: { localHost: HostPersonEntry; projectRef: LocalHostProjectReference }): Promise<boolean> {
  return dispatchNativePluginJsonHttp(request, response, url, { prefix: "/api/knowledge", maxBodyBytes: 200_000,
    async handle({ method, pathname, query, body }) {
      const route = pathname.slice("/api/knowledge/".length);
      if (!(method === "GET" ? GET_ROUTES : POST_ROUTES).has(route)) return null;
      if (method === "GET" && route === "card" && !(query.get("kind") && query.get("id"))) return { status: 200, body: { card: null } };
      const client = ports.localHost.actionClient(ports.projectRef);
      const context = await localWebActionContext(ports.localHost, ports.projectRef, LOCAL_OWNER_PERMISSIONS);
      const call = (definition: { capability_id: string }, input: unknown) =>
        client.invoke(context, { capability_id: definition.capability_id, provider_id: KNOWLEDGE_PROVIDER_ID }, input);
      const offset = Math.max(0, Number.parseInt(query.get("offset") ?? "0", 10) || 0);
      if (method === "GET" && route === "overview") {
        const states = (query.get("state") ?? "").split(",").filter((value): value is KnowledgeCardState => (KNOWLEDGE_CARD_STATES as readonly string[]).includes(value));
        const list = call(knowledgeManageActions.cards, { ...(states.length ? { states } : {}), limit: KNOWLEDGE_HTTP_PAGE, offset });
        if (query.get("view") === "cards") return { status: 200, body: await list };
        const [cards, receipts] = await Promise.all([list, call(knowledgeManageActions.receipts, { limit: KNOWLEDGE_HTTP_RECENT })]);
        return { status: 200, body: { ...(cards as object), recent: receipts } };
      }
      if (method === "GET" && route === "receipts") {
        const kind = query.get("kind"), id = query.get("id");
        return { status: 200, body: await call(knowledgeManageActions.receipts, { ...(kind && id ? { subject: { kind, id } } : {}), limit: KNOWLEDGE_HTTP_RECENT, offset }) };
      }
      if (method === "GET" && route === "states") {
        const page = await call(knowledgeManageActions.cards, { limit: KNOWLEDGE_HTTP_PAGE, offset }) as KnowledgeCardsResponse;
        const states = page.cards.map(card => ({ kind: card.subject.kind, id: card.subject.id, state: card.state, excluded: card.excluded, changed: !!card.suggestion }));
        const next = offset + page.cards.length;
        return { status: 200, body: { states, total: page.total, next_offset: next < page.total ? next : null, model_ready: page.model_ready, listing: page.listing } };
      }
      if (method === "GET" && route === "card") {
        const named = await call(knowledgeManageActions.cards, { subject: { kind: query.get("kind")!, id: query.get("id")! }, limit: 1 }) as KnowledgeCardsResponse;
        return { status: 200, body: { card: named.cards[0] ?? null } };
      }
      if (method === "GET" && route === "glob") return { status: 200, body: await call(knowledgeActions.glob, { pattern: query.get("pattern") ?? "", limit: KNOWLEDGE_HTTP_PAGE }) };
      if (method === "GET" && route === "search") return { status: 200, body: await call(knowledgeActions.search, { query: query.get("q") ?? "", limit: 30 }) };
      if (route === "states") {
        const subjects = body?.subjects ?? [];
        const named = await call(knowledgeManageActions.cards, { subjects, limit: Array.isArray(subjects) ? Math.max(1, subjects.length) : 1 }) as KnowledgeCardsResponse;
        return { status: 200, body: { states: named.cards.map(card => ({ kind: card.subject.kind, id: card.subject.id, state: card.state, excluded: card.excluded,
          changed: !!card.suggestion })), model_ready: named.model_ready } };
      }
      if (route === "edit") return { status: 200, body: await call(knowledgeManageActions.edit, body) };
      if (route === "exclude") return { status: 200, body: await call(knowledgeManageActions.exclude, body) };
      if (route === "organize") {
        try { return { status: 200, body: await call(knowledgeManageActions.organize, body) }; }
        catch (error) {
          if (error instanceof ActionError && error.text_key) return localizeActionErrorResponse(error);
          throw error;
        }
      }
      return null;
    },
  });
}
