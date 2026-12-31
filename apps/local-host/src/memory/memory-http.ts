import type { IncomingMessage, ServerResponse } from "node:http";
import {
  ActionError, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID,
  type ActionCallContext, type ActionDefinition, type InferActionInput,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { SettingsValues } from "@molis-ai/molis-work-contracts/platform/settings";
import {
  isMemorySessionScene, MEMORY_CONFIGURE_PERMISSION, MEMORY_EVERYWHERE, MEMORY_PROVIDER_ID, memoryActions,
  type MemoryBoard, type MemoryCandidate, type MemoryCategory, type MemoryConversation, type MemoryListResponse, MemoryNamed, MemoryNameGiven,
  type MemoryOperationsPage, type MemoryPageResponse, type MemoryReaderCards, type MemoryReadersView, type MemoryKeptHere, type MemoryNightCalls, type MemoryRound, type MemoryTidied,
} from "@molis-ai/molis-work-contracts/services/memory";
import { conversationActions } from "@molis-ai/molis-work-contracts/services/conversations";
import { localizeActionErrorResponse, resolveActionErrorText } from "@molis-ai/molis-work-host-base";
import {
  decodePreferenceSetting, MEMORY_SETTING_KEYS, memoryErrors, memorySettingActions,
  type MemoryCaller, type MemoryService,
} from "@molis-ai/molis-work-service-memory";
import { LOCAL_OWNER_PERMISSIONS, localWebActionContext } from "../local-web-actions.js";
import { dispatchNativePluginJsonHttp } from "../native-plugin-http.js";
import type { HostActionClients, HostActionDirectory, HostAuthorizationAccess, HostHomeParts, HostPluginReach, HostProjects } from "../project-host-ports.js";
import { memoryCommandBody } from "./memory-effect.js";
import { pluginMemoryScene } from "./memory-plugin-scene.js";
import type { AssistantMemoryBindingReader, bindMemorySession, MemorySessionOwnerView } from "./memory-session-binding.js";
import { objectTitles } from "./memory-upkeep.js";

const LOCAL_PERSON = LOCAL_PERSON_ACTOR_ID;

const memoryConversationInputSchema = {
  type: "object",
  properties: {
    incognito: { type: "boolean" },
    no_earlier: { type: "boolean" },
  },
  required: ["incognito"],
} as const;

export type MemoryConversationSetInput = InferActionInput<typeof memoryConversationInputSchema>;

/** Sets incognito mode for the currently bound conversation session (person-only, via `system.memory`). */
export const memoryConversationSetAction: ActionDefinition<InferActionInput<typeof memoryConversationInputSchema>, { readonly conversation: MemoryConversation }> = {
  capability_id: "memory.conversation.set",
  operation: "command",
  action: {
    title: "Set conversation incognito mode",
    description: "Turn incognito mode on or off for this conversation, and optionally withhold earlier memories from it.",
    kind: "operation",
    effect: "local_write",
    scope: "home",
    audiences: ["user"],
    permissions: [MEMORY_CONFIGURE_PERMISSION],
    subject_kinds: [],
    input_schema: memoryConversationInputSchema,
    output_schema: {
      type: "object",
      properties: {
        conversation: {
          type: "object",
          properties: {
            incognito: { type: "boolean" },
            no_earlier: { type: "boolean" },
          },
          required: ["incognito", "no_earlier"],
        },
      },
      required: ["conversation"],
    },
  },
};

const memoryConversationSkipInputSchema = { type: "object", properties: { memory_id: { type: "string", minLength: 1, maxLength: 200 }, skip: { type: "boolean" } }, required: ["memory_id", "skip"] } as const;

/** 本次对话不用: keeps one memory out of the currently bound conversation from its next message on, or lets it back (person-only). */
export const memoryConversationSkipAction: ActionDefinition<InferActionInput<typeof memoryConversationSkipInputSchema>, { readonly skipped: string[] }> = {
  capability_id: "memory.conversation.skip",
  operation: "command",
  action: {
    title: "Keep a memory out of this conversation",
    description: "Stop or resume giving this conversation one memory, from its next message on. The memory itself and every other conversation are unchanged.",
    kind: "operation",
    effect: "local_write",
    scope: "home",
    audiences: ["user"],
    permissions: [MEMORY_CONFIGURE_PERMISSION],
    subject_kinds: [],
    input_schema: memoryConversationSkipInputSchema,
    output_schema: { type: "object", properties: { skipped: { type: "array", items: { type: "string" } } }, required: ["skipped"] },
  },
};

export interface MemoryHttpHost {
  namesOf(memoryId: string, projectId?: string, signal?: AbortSignal): Promise<MemoryNameGiven[]>;
  readonly service: Pick<MemoryService, "lastUpkeep" | "askedLast" | "usedInSession" | "keptInSession" | "addedAtNight" | "conversation" | "skippedInSession" | "sessionClear" | "nameWentBy">;
  bindSession(input: { caller: ActionCallContext; kind: string; id: string; pluginId?: string; providerId?: string;
    mode: "read" | "write" | "delete";
    projectRef?: LocalHostProjectReference; assistantBinding?: AssistantMemoryBindingReader; operation_id?: string }): ReturnType<typeof bindMemorySession>;
  caller(context: ActionCallContext, work?: { work_id: string; title: string } | null): MemoryCaller;
  readerCards(categories: readonly MemoryCategory[]): MemoryReaderCards[];
  projectNames(): Promise<MemoryBoard["projects"]>;
  characters(): MemoryBoard["characters"];
}

export interface MemoryHttpPorts {
  localHost: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostPluginReach & HostProjects;
  projectRef?: LocalHostProjectReference;
  assistantBinding?: AssistantMemoryBindingReader;
}

interface HttpRouteContext {
  readonly url: URL;
  readonly ports: MemoryHttpPorts;
  readonly hostOf: () => MemoryHttpHost | undefined;
  readonly abort: AbortController;
  readonly session: ActionCallContext["memory_session"];
  readonly sessionOwner: MemorySessionOwnerView | undefined;
  readonly context: () => Promise<ActionCallContext>;
  readonly call: (definition: { capability_id: string }, input: unknown) => Promise<unknown>;
  readonly preferenceView: (result: unknown) => { preference_setting: SettingsValues["values"][number]; prefs: ReturnType<typeof decodePreferenceSetting> };
  readonly pageLabels: (page: MemoryPageResponse) => Promise<{ objects: Awaited<ReturnType<typeof objectTitles>> }>;
  readonly readerCards: () => Promise<MemoryReaderCards[]>;
}

const routeScope = (value: unknown) => value === "project" || value === "personal" ? value : undefined;
/** What each settings page lists: the person's own (everywhere, or only in the personal space), or a project's. */
const spacesOf = (projectRef: LocalHostProjectReference | undefined, page: "personal" | "project") =>
  page === "project" && projectRef ? [projectRef.project_id] : [MEMORY_EVERYWHERE, PERSONAL_SPACE_PROJECT_ID];

function parseMemorySessionRoute(parts: string[], url: URL): { kind: string; id: string; pluginId?: string; providerId?: string; rest: string[] } {
  const providers = url.searchParams.getAll("memory_session_provider");
  if (providers.length > 1) throw memoryErrors.invalid("Duplicate session memory provider parameter", { key: "common.error.invalid" });
  const providerId = providers.length === 1 ? providers[0]! : undefined;
  if (parts[1] === "assistant") {
    if (parts.length < 3) throw memoryErrors.invalid("Missing session memory route", { key: "common.error.invalid" });
    if (providerId !== undefined) throw memoryErrors.invalid("Assistant session cannot specify a plugin provider", { key: "common.error.invalid" });
    return { kind: "assistant", id: parts[2]!, rest: parts.slice(3) };
  }
  if (parts.length < 4) throw memoryErrors.invalid("Plugin session requires scene, plugin and session IDs", { key: "common.error.invalid" });
  return { kind: parts[1]!, pluginId: parts[2]!, ...(providerId !== undefined ? { providerId } : {}), id: parts[3]!, rest: parts.slice(4) };
}

async function bindHttpSession(
  host: MemoryHttpHost,
  ports: MemoryHttpPorts,
  url: URL,
  method: string,
  parts: string[],
  body: Record<string, unknown>,
  operationId: string | undefined,
  baseContext: () => Promise<ActionCallContext>,
) {
  const { projectRef } = ports;
  const named = parseMemorySessionRoute(parts, url), carrier = named.kind === "assistant" ? ports.assistantBinding?.(named.id).carried_by : undefined;
  const scene = carrier && projectRef ? pluginMemoryScene(carrier.plugin_id, undefined, projectRef.project_id) : undefined;
  const parsed: ReturnType<typeof parseMemorySessionRoute> = carrier && scene && isMemorySessionScene(scene)
    ? { kind: scene, pluginId: carrier.plugin_id, id: carrier.session_id, rest: named.rest } : named;
  const rest = !parsed.rest.length && method === "GET" ? ["overview"] : parsed.rest;
  const reading = method === "GET" || rest[0] === "recall";
  const deleting = rest[0] === "clear" && rest.length === 1 || rest[0] === "change" && body.action === "remove";
  const held = await host.bindSession({
    caller: await baseContext(), kind: parsed.kind, id: parsed.id,
    ...(parsed.pluginId !== undefined ? { pluginId: parsed.pluginId } : {}),
    ...(parsed.providerId !== undefined ? { providerId: parsed.providerId } : {}),
    projectRef,
    mode: reading ? "read" : deleting ? "delete" : "write",
    ...(deleting && rest[0] === "clear" && operationId ? { operation_id: operationId } : {}),
    ...(ports.assistantBinding ? { assistantBinding: ports.assistantBinding } : {}),
  });
  return { rest, session: held.context, sessionOwner: held.owner, dispose: held.dispose };
}

async function handleMemoryGet(ctx: HttpRouteContext, parts: string[]): Promise<{ status: number; body: unknown } | null> {
  const { url, ports: { projectRef }, hostOf, abort, session, sessionOwner, context, call, preferenceView, pageLabels, readerCards } = ctx;
  if (parts.length === 1 && parts[0] === "page") {
    const encoded = url.searchParams.get("input") ?? "{}";
    if (encoded.length > 70000) throw memoryErrors.invalid("Memory page query exceeds the input limit", { key: "workbench.memory.error.query-too-long" });
    let input: unknown;
    try { input = JSON.parse(encoded); } catch { throw memoryErrors.invalid("Memory page query is not JSON", { key: "common.error.invalid" }); }
    const page = await call(memoryActions.page, input) as MemoryPageResponse;
    return { status: 200, body: { ...page, labels: await pageLabels(page) } };
  }
  // Side sections retain their contracts; formal memories use the same bounded page as subsequent requests.
  if (parts.length === 1 && parts[0] === "overview") {
    const wanted = routeScope(url.searchParams.get("scope")) ?? (projectRef ? "project" : "personal");
    // Counting reads every memory: only where the numbers themselves are asked for.
    const counting = url.searchParams.get("counts") === "1" ? call(memoryActions.list, { spaces: spacesOf(projectRef, wanted) }).then(list => ({ counts: (list as MemoryListResponse).counts })) : undefined;
    const spaces = session ? undefined : spacesOf(projectRef, wanted);
    const [page, prefs, readers, candidates, changes, counts] = await Promise.all([
      call(memoryActions.page, spaces ? { spaces } : {}), call(memorySettingActions.read, { keys: [MEMORY_SETTING_KEYS[wanted]] }).then(preferenceView),
      call(memoryActions.readers, { scope: wanted }),
      call(memoryActions.candidates, spaces ? { spaces } : {}).catch(error => {
        if (abort.signal.aborted) throw error;
        // The failed Action keeps its diagnostic; null means unread, never an empty candidate list.
        return { candidates: null };
      }), call(memoryActions.changes, { ...(spaces ? { spaces } : {}), limit: 30 }), counting,
    ]);
    return { status: 200, body: { scope: wanted, ...(page as object), project_id: wanted === "project" ? projectRef?.project_id : null, ...(prefs as object), readers, ...(candidates as object), ...(changes as object), ...counts, pairs: null,
      ...(sessionOwner ? { session_owner: sessionOwner } : {}),
      labels: await pageLabels(page as MemoryPageResponse), last_upkeep: hostOf()?.service.lastUpkeep(LOCAL_PERSON) ?? null } };
  }
  // The 「记忆」 page in one read, each part the person's own action.
  if (parts.length === 1 && parts[0] === "board") {
    const host = hostOf()!, characters = host.characters(), [{ categories }, { items }, waiting, projects] = await Promise.all([
      call(memoryActions.cards, {}) as Promise<{ categories: MemoryBoard["categories"] }>, call(memoryActions.list, {}) as Promise<MemoryListResponse>,
      // The failed Action keeps its diagnostic; null means unread, never an empty list.
      (call(memoryActions.candidates, {}) as Promise<{ candidates: MemoryBoard["waiting"] }>).then(one => one.candidates, error => { if (abort.signal.aborted) throw error; return null; }),
      host.projectNames(),
    ]);
    return { status: 200, body: { categories, waiting, projects, characters, rows: items.map(item => ({ memory_id: item.memory_id, version: item.version, text: item.text, cards: item.cards, spaces: item.spaces, kind: item.kind,
      source: item.source, basis: item.basis, state: item.state, state_reason: item.state_reason, expires_at: item.expires_at, ...(item.pattern ? { pattern: item.pattern } : {}), ...(item.check_first ? { check_first: true as const } : {}), ...(item.always ? { always: true as const } : {}), looked_at: item.looked_at,
      character: item.character_id ? { id: item.character_id, title: item.character_title ?? "" } : null, said: item.evidence[0]?.kind === "said" ? item.evidence[0].text ?? null : null })) } satisfies MemoryBoard };
  }
  if (parts.length === 1 && parts[0] === "tidied") {
    const [{ changes }, { pairs }] = await Promise.all([call(memoryActions.changes, { limit: 30 }) as Promise<Pick<MemoryTidied, "changes">>, call(memoryActions.pairs, {}) as Promise<Pick<MemoryTidied, "pairs">>]);
    const { service } = hostOf()!, { failed, ...asked } = service.askedLast(LOCAL_PERSON) ?? {} as Partial<MemoryNightCalls>, why = failed && resolveActionErrorText(new ActionError(failed.code, "The model gave no answer", { text_key: failed.text_key ?? "common.error.unavailable" }));
    return { status: 200, body: { changes: changes.filter(one => one.by !== "person"), pairs, last_upkeep: service.lastUpkeep(LOCAL_PERSON), asked: asked.night === undefined || asked.calls === undefined ? null : { ...asked, night: asked.night, calls: asked.calls, ...(why ? { failed: why } : {}) } } satisfies MemoryTidied };
  }
  // 「设置 › 记忆」: the switches of this scope, who may use memories and what of them each opens, and what a stop left half done. One
  // stopped before it was decided forgot nothing: those memories are all still there, and the person asks again if they want to.
  if (parts.length === 1 && parts[0] === "choices") {
    const wanted = routeScope(url.searchParams.get("scope")) ?? (projectRef ? "project" : "personal");
    const [prefs, nightly, readers, who, unfinished] = await Promise.all([call(memorySettingActions.read, { keys: [MEMORY_SETTING_KEYS[wanted]] }).then(preferenceView),
      // One for all of a person's memories, so it is on their own page alone.
      wanted === "personal" ? (call(memorySettingActions.read, { keys: [MEMORY_SETTING_KEYS.nightly] }) as Promise<SettingsValues>).then(({ values: [one] }) => one) : undefined,
      call(memoryActions.readers, { scope: wanted }) as Promise<MemoryReadersView>, readerCards(), call(memoryActions.operations, {}) as Promise<MemoryOperationsPage>]);
    return { status: 200, body: { ...prefs, ...(nightly ? { nightly } : {}), readers, who, unfinished: unfinished.items.filter(one => one.forgetting !== "not-accepted").length } };
  }
  // Asked again whenever a conversation's latest answer is drawn, so it reads no more than the line under that answer says.
  if (session && parts.length === 1 && parts[0] === "kept") {
    const since = url.searchParams.get("since") ?? "", host = hostOf()!, project_id = projectRef?.project_id ?? null;
    if (new Date(Date.parse(since) || 0).toISOString() !== since) throw memoryErrors.invalid("What was kept is asked for from a time on", { key: "common.error.invalid" });
    // Theirs wherever it is used by now: one they moved to another project was still kept here.
    const { actor_id } = host.caller(await context()), caller: MemoryCaller = { actor_id, project_id: null, consumer: "ui", person: true, signal: abort.signal };
    const plugin_id = sessionOwner!.plugin_id, reader: MemoryCaller = { actor_id, project_id, session_id: session.session.session_id, ...(plugin_id ? { consumer: "agent", plugin_id } : { consumer: "assistant" }) };
    const kept = [...await host.service.keptInSession(caller, session.session, since), ...await host.service.addedAtNight(caller, reader, since)];
    session.assertCurrent();
    const title = kept.length && project_id ? (await host.projectNames()).find(one => one.project_id === project_id)?.display_name : undefined;
    return { status: 200, body: { kept, place: { project_id, ...(title ? { title } : {}) } } satisfies MemoryKeptHere };
  }
  if (session && parts.length === 1 && parts[0] === "skipped") return { status: 200, body: { skipped: hostOf()!.service.skippedInSession(LOCAL_PERSON, session.session.session_id) } };
  if (session && parts.length === 1 && parts[0] === "round") {
    const host = hostOf()!, reader = sessionOwner!.plugin_id ?? "assistant", own: MemoryRound["own"] = [];
    for (let cursor: string | undefined, more = true; more;) {
      const page = await call(memoryActions.page, cursor ? { cursor } : {}) as MemoryPageResponse;
      own.push(...page.items.flatMap(({ memory_id, text, classification }) => classification?.lifecycle === "session" ? [{ memory_id, text }] : []));
      cursor = page.cursor; more = !page.exhausted && !!cursor;
    }
    const [who, noted] = await Promise.all([readerCards(), context().then(caller => host.service.sessionClear.noted(host.caller(caller)))]);
    return { status: 200, body: { used: host.service.usedInSession(session.session), noted, own, conversation: host.service.conversation(LOCAL_PERSON, session.session.session_id),
      reader: who.find(one => one.reader === reader) ?? { reader, name: sessionOwner!.title ?? reader, opens: [], closed: [] } } satisfies MemoryRound };
  }
  if (parts.length === 2 && parts[0] === "items") {
    const item = (await call(memoryActions.list, {}) as MemoryListResponse).items.find(one => one.memory_id === parts[1]);
    if (!item) throw memoryErrors.not_found("Memory not found in the current scope", { key: "workbench.memory.error.not-found" });
    return { status: 200, body: { item } };
  }
  // Asked for apart: whether a thing still has its name is its plugin's to say, and the memory is not kept waiting for that.
  if (parts.length === 3 && parts[0] === "items" && parts[2] === "names") {
    const given = await hostOf()!.namesOf(parts[1]!, projectRef?.project_id, abort.signal), who = given.length ? await readerCards() : [];
    return { status: 200, body: { names: given.map(({ name, at, by }): MemoryNamed => ({ name, at, by: who.find(one => one.reader === (by ?? "assistant"))?.name ?? "" })) } };
  }
  // What a name went by, asked where the person changes it: the Assistant's (`by` absent) or a plugin's.
  if (parts.length === 1 && parts[0] === "named") {
    const { by, kind = "", id = "", name = "" } = Object.fromEntries(url.searchParams);
    return { status: 200, body: { memory_ids: hostOf()!.service.nameWentBy(LOCAL_PERSON, { by: by || null, project_id: projectRef?.project_id ?? PERSONAL_SPACE_PROJECT_ID, kind, id }, name) } };
  }
  if (parts.length === 1 && parts[0] === "card-readers") return { status: 200, body: await call(memoryActions.cardReaders, { card_id: url.searchParams.get("card") ?? "" }) };
  if (parts.length === 3 && parts[0] === "items" && parts[2] === "history") return { status: 200, body: await call(memoryActions.history, { memory_id: parts[1] }) };
  return null;
}

async function handleMemoryPost(ctx: HttpRouteContext, parts: string[], body: Record<string, unknown>): Promise<{ status: number; body: unknown } | null> {
  const { ports: { projectRef }, session, call, preferenceView } = ctx;
  // 无痕 for this conversation: the person's choice, beside what the conversation was given.
  if (session && parts.length === 1 && parts[0] === "conversation") {
    const { incognito, no_earlier } = body as Partial<MemoryConversation>;
    if (typeof incognito !== "boolean" || no_earlier !== undefined && typeof no_earlier !== "boolean") throw memoryErrors.invalid("Incognito is on or off", { key: "common.error.invalid" });
    return { status: 200, body: await call(memoryConversationSetAction, { incognito, ...(no_earlier !== undefined ? { no_earlier } : {}) }) };
  }
  if (session && parts.length === 1 && parts[0] === "skip") return { status: 200, body: await call(memoryConversationSkipAction, body) };
  if (parts.length === 1 && parts[0] === "look") return { status: 200, body: await call(memoryActions.look, body) };
  if (session && parts.length === 1 && parts[0] === "clear") return { status: 200, body: await call(memoryActions.sessionClear, body) };
  if (parts.length === 1 && parts[0] === "recall") return { status: 200, body: await call(memoryActions.recall, body) };
  if (parts.length === 1 && parts[0] === "cards") return { status: 200, body: await call(memoryActions.changeCards, body) };
  if (parts.length === 1 && parts[0] === "card-readers") return { status: 200, body: await call(memoryActions.saveCardReader, body) };
  if (parts.length === 1 && parts[0] === "items") return { status: 200, body: await call(memoryActions.write, body) };
  // One page route for every change of a memory; deleting is its own action (`memory.remove`, destructive).
  if (parts.length === 1 && parts[0] === "change") return { status: 200, body: await call(body.action === "remove" ? memoryActions.remove : memoryActions.change, body) };
  if (parts.length === 1 && parts[0] === "prefs") {
    if (session) throw memoryErrors.forbidden("Session routes cannot change memory preferences", { key: "workbench.memory.error.preferences-page" });
    const written = await call(memorySettingActions.write, body);
    return { status: 200, body: body.key === MEMORY_SETTING_KEYS.nightly ? { nightly: (written as SettingsValues).values[0] } : preferenceView(written) };
  }
  if (parts.length === 1 && parts[0] === "readers") {
    if (session) throw memoryErrors.forbidden("Session routes cannot change who may use memories", { key: "workbench.memory.error.preferences-page" });
    return { status: 200, body: { readers: await call(memoryActions.saveReader, body) } };
  }
  if (parts.length === 3 && parts[0] === "candidates" && parts[2] === "accept") return { status: 200, body: await call(memoryActions.accept, {
    candidate_id: parts[1], expected_version: body.expected_version,
    ...(body.expected_target_version === undefined ? {} : { expected_target_version: body.expected_target_version }),
    ...(typeof body.text === "string" && body.text.trim() ? { text: body.text } : {}) }) };
  if (parts.length === 3 && parts[0] === "candidates" && parts[2] === "discard") return { status: 200, body: await call(memoryActions.discard, { candidate_id: parts[1], expected_version: body.expected_version }) };
  if (parts.length === 3 && parts[0] === "changes" && parts[2] === "undo") return { status: 200, body: await call(memoryActions.undo, { change_id: parts[1] }) };
  if (parts.length === 1 && parts[0] === "erase") return { status: 200, body: await call(memoryActions.erase, { memory_id: body.memory_id, passage: body.passage }) };
  if (parts.length === 1 && parts[0] === "forget") return { status: 200, body: await call(memoryActions.forget, body) };
  if (parts.length === 3 && parts[0] === "forget" && parts[2] === "undo") return { status: 200, body: await call(memoryActions.takeBack, { forget_id: parts[1] }) };
  if (parts.length === 1 && parts[0] === "signals") return { status: 200, body: await call(memoryActions.signal, body) };
  if (parts.length === 3 && parts[0] === "pairs" && parts[2] === "resolve") return { status: 200, body: await call(memoryActions.resolvePair, { pair_id: parts[1], keep: body.keep }) };
  if (parts.length === 1 && parts[0] === "upkeep") return { status: 200, body: await call(memoryActions.upkeep, {}) };
  if (parts.length === 1 && parts[0] === "clear") {
    // Asked for without spaces it is everything in this page's scope (all spaces from Home, or this project and personal from a project page).
    const spaces = body.spaces ?? (projectRef
      ? [...new Set([projectRef.project_id, MEMORY_EVERYWHERE, PERSONAL_SPACE_PROJECT_ID])]
      : [...new Set([MEMORY_EVERYWHERE, PERSONAL_SPACE_PROJECT_ID, ...((await call(memoryActions.list, {})) as MemoryListResponse).items.flatMap(one => one.spaces),
        ...((await call(memoryActions.candidates, {})) as { candidates: MemoryCandidate[] }).candidates.flatMap(one => one.spaces)])]);
    return { status: 200, body: await call(memoryActions.clear, { ...body, spaces }) };
  }
  if (parts.length === 1 && parts[0] === "export") return { status: 200, body: await call(memoryActions.export, body) };
  if (parts.length === 1 && parts[0] === "import") return { status: 200, body: await call(memoryActions.import, body) };
  return null;
}

/** 「以前的对话」: what was said before, in every project of the person's, for the page beside their memories. */
async function handleConversationsGet({ searchParams }: URL, parts: readonly string[], ask: (action: { capability_id: string }, input: object) => Promise<unknown>): Promise<{ status: number; body: unknown } | null> {
  const given = (...names: string[]) => Object.fromEntries(names.flatMap(name => { const value = searchParams.get(name); return value ? [[name, value]] : []; })), marks = (...names: string[]) => Object.fromEntries(names.flatMap(name => searchParams.has(name) ? [[name, true]] : []));
  const limit = searchParams.has("limit") ? { limit: Number(searchParams.get("limit")) } : {};
  if (parts.length === 1) return { status: 200, body: await ask(conversationActions.search, { ...given("query", "cursor", "from"), ...(searchParams.has("of") ? { of: searchParams.getAll("of") } : {}), ...limit, all: true }) };
  if (parts.length === 2 && parts[1] === "read") return { status: 200, body: await ask(conversationActions.read, { ...given("conversation", "around"), ...marks("outside", "discussion"), ...limit, all: true }) };
  return null;
}

/**
 * `/api/memory/*` for the settings pages and the work panel: each call is the shared directory's `memory.*` action,
 * invoked with the local person's own context in this page's scope (the project page reaches that project's memories).
 */
export async function dispatchMemoryHttp(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  ports: MemoryHttpPorts,
  hostOf: () => MemoryHttpHost | undefined,
): Promise<boolean> {
  const abort = new AbortController();
  let releaseSession: (() => void) | undefined;
  const disconnected = () => { if (!response.writableEnded) abort.abort(new ActionError("actions.cancelled", "Memory request cancelled", { text_key: "common.error.cancelled" })); };
  request.once("aborted", disconnected); response.once("close", disconnected);
  try {
    return await dispatchNativePluginJsonHttp(request, response, url, {
      prefix: "/api/memory",
      maxBodyBytes: 400_000,
      async handle({ method, pathname, body: rawBody }) {
        try {
          const initialHost = hostOf();
          if (!initialHost) throw memoryErrors.unavailable("Memory service is not ready", { key: "workbench.settings-assistant.memory-not-ready-yet-look-again-shortly" });
          let parts = pathname.slice("/api/memory/".length).split("/").map(decodeURIComponent);
          const { projectRef } = ports;
          const client = projectRef ? ports.localHost.actionClient(projectRef) : ports.localHost.homeActionClient();
          const { body, operation_id } = memoryCommandBody(rawBody);
          // N42: one person context serves this whole request, prepared when the route first really calls an action; a path this
          // door does not answer prepares none. The session entry below needs the base caller to bind, so it prepares it itself.
          // These two read the route as the door received it, before a session entry shortens `parts`.
          const explicitRecall = method === "POST" && parts.length === 1 && parts[0] === "recall";
          let pending: Promise<ActionCallContext> | undefined;
          const baseContext = () => pending ??= localWebActionContext(ports.localHost, projectRef, LOCAL_OWNER_PERMISSIONS, abort.signal).then(caller => ({ ...caller,
            ...(method === "POST" && operation_id ? { memory_operation_id: operation_id } : {}),
            ...(explicitRecall ? { memory_read_mode: "explicit" as const } : {}) }));
          let session: ActionCallContext["memory_session"];
          let sessionOwner: MemorySessionOwnerView | undefined;
          if (parts[0] === "sessions") {
            const bound = await bindHttpSession(initialHost, ports, url, method, parts, body, operation_id, baseContext);
            parts = bound.rest;
            session = bound.session;
            sessionOwner = bound.sessionOwner;
            releaseSession = bound.dispose;
          }
          const context = async (): Promise<ActionCallContext> => {
            const caller = await baseContext();
            return session ? { ...caller, memory_session: session } : caller;
          };
          const call = async (definition: { capability_id: string }, input: unknown) =>
            client.invoke(await context(), { capability_id: definition.capability_id, provider_id: MEMORY_PROVIDER_ID }, input);
          const preferenceView = (result: unknown) => {
            const setting = (result as SettingsValues).values[0];
            if (setting?.state !== "ok") throw memoryErrors.unavailable("Memory preference read returned no usable value", { key: "common.error.unavailable" });
            return { preference_setting: setting, prefs: decodePreferenceSetting(setting.value) };
          };
          const pageLabels = async (page: MemoryPageResponse) => ({ objects: await objectTitles(ports.localHost, projectRef,
            page.items.flatMap(item => item.applies.objects ?? []), await context()).catch(() => ({})) });
          const readerCards = async () => hostOf()!.readerCards((await call(memoryActions.cards, {}) as { categories: MemoryCategory[] }).categories);
          const routeCtx: HttpRouteContext = { url, ports, hostOf, abort, session, sessionOwner, context, call, preferenceView, pageLabels, readerCards };
          if (method === "GET" && parts[0] === "conversations") return await handleConversationsGet(url, parts, async (action, input) => client.invoke(await context(), action, input));
          if (method === "GET") return await handleMemoryGet(routeCtx, parts);
          if (method === "POST") return await handleMemoryPost(routeCtx, parts, body);
          return null;
        } catch (error) {
          // Resolve Memory's workbench keys on the original refusal. The generic plugin route can only resolve shared keys.
          if (!(error instanceof ActionError)) throw error;
          return localizeActionErrorResponse(error);
        }
      },
    });
  } finally { releaseSession?.(); request.off("aborted", disconnected); response.off("close", disconnected); }
}
