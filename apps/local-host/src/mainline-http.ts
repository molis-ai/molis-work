import { workLineWindow } from "@molis-ai/molis-work-contracts/services/work-line";
import { randomUUID } from "node:crypto";
import type { HostPersonEntry } from "./project-host-ports.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  ActionError, LOCAL_PERSON_ACTOR_ID, actionErrorFromAvailability, findSubjectReader, isItemPartAction,
  type defineWorkEventsAction,
  type ActionDefinition, type ActionProvider, type ActionReference, type ActionSubject, type ActionSubjectContext, type BoundActionClient, type OpenTarget, type SubjectContextRequest,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { PLATFORM_RECEIVE_STATION } from "@molis-ai/molis-work-contracts/platform/ui";
import {
  mainlineActions, mainlineItemActions, WORK_ITEM_KIND,
  type MainlineContentsResult, type MainlineItemSource, type MainlineReadResult, type ObjectOpenResult, type WorkItem, type WorkLineReadResult,
} from "@molis-ai/molis-work-contracts/services/mainline";
import { placementActions } from "@molis-ai/molis-work-contracts/services/placement";
import { elsewhereActions } from "@molis-ai/molis-work-contracts/services/project-line";
import { relationActions } from "@molis-ai/molis-work-contracts/services/relations";
import type { SurfaceRequest } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { SHELF_ADMIT_ACTION } from "@molis-ai/molis-work-module-shelf/contract";
import { actionReferenceOf, readPages, isExactAction } from "@molis-ai/molis-work-plugin-sdk";
import { isWorkEventSource, openedObject } from "@molis-ai/molis-work-service-mainline";
import { pluginTextOwner, resolveManifestText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { resolveActionLibraryWords } from "./action-words.js";
import { shippedOwnerManifest } from "./host-surfaces.js";
import { ASSISTANT_WORK_LINE_ACTIONS, matterEvidence, onlyOpenHolder } from "@molis-ai/molis-work-service-assistant";
import { convertTargets, placementRequestId } from "./placement-actions.js";
import { WORKSPACE_FILE_SUBJECT_KIND, WORKSPACE_FOLDER_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { LOCAL_OWNER_PERMISSIONS, MATERIALS_OWNER_PERMISSIONS, bindLocalWebActions } from "./local-web-actions.js";
import { LOCAL_JSON_CONTROL_BYTES, dispatchNativePluginJsonHttp } from "./native-plugin-http.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import { answerPluginRouteStream } from "./plugin-route-operations.js";
import { responseAbortSignal } from "./web-entry-actions.js";
import { readWorkbenchText, webManagementAuthenticated } from "@molis-ai/molis-work-host-base";
import { handlePersonActionRoutes, invokePersonPageAction } from "./side-files-http.js";
import { confirmPositionOffer, positionOfferScope, surfaceClick, withSurfaceResponse } from "./surface-home-http.js";
import { needsPositionWindow, positionCorrection, positionOfferIntent, positionRecovery, takePositionOffer, withPositionOfferWindow } from "./surface-position-offers.js";
import { manifestWordResolver, platformSurfaceText } from "./ui-text-provider.js";
import { readLocalWebBody, sendLocalWebJson, sendLocalWebRefusal, sendMethodNotAllowed } from "./web-http.js";
import { projectActionLocaleReaders } from "./web-mcp-action-settings.js";

// ---- Display view projections ----

export interface MainlineItemDisplay {
  readonly item_id: string;
  readonly state: "ok" | "missing" | "denied";
  readonly title: string;
  readonly light: boolean;
  readonly source: ActionSubject | null;
  readonly plugin_title: string | null;
  readonly open: OpenTarget | null;
}

export interface MainlineSourceDisplay extends MainlineItemSource {
  readonly label: string;
  /** What making one is called, in its plugin's own words. */
  readonly create_title?: string;
}

export interface MainlineContentEntry {
  readonly subject: ActionSubject;
  readonly origin: "held" | "related" | "association";
  readonly removable: boolean;
  readonly state: "ok" | "missing" | "denied";
  readonly title: string;
  readonly kind_label: string;
  readonly plugin_title: string | null;
  readonly open: { surface: string; id: string; title: string } | null;
}

// A matter may refer to a file or a folder. Only its own bind and description need folder access.
const projectMaterial = (kind: unknown) => kind === WORKSPACE_FILE_SUBJECT_KIND || kind === WORKSPACE_FOLDER_SUBJECT_KIND;
const subjectKey = (subject: ActionSubject): string => `${subject.kind}:${subject.id}`;

function errorState(error: unknown): "missing" | "denied" {
  const code = error instanceof ActionError ? error.code : "";
  return code === "actions.forbidden" || code === "placement.forbidden" ? "denied" : "missing";
}

/**
 * What one object is called and where it opens, as its owner says. A page asks this of everything it lists, so the owner is found in the
 * directory the request has already read (`client.discover` answers from it) and gives the first of its text only: a read of the whole
 * directory for each object made this page wait seconds.
 */
async function readObject(client: BoundActionClient, subject: ActionSubject): Promise<ObjectOpenResult & { readonly provider: ActionProvider }> {
  const lookup = findSubjectReader(await client.discover(), subject.kind);
  if (lookup.found !== "one") {
    const state = lookup.found === "unavailable" ? lookup.view.availability : undefined;
    throw state && !state.available ? actionErrorFromAvailability(state)
      : new ActionError("actions.subject_unavailable", "No single reader for this subject", { text_key: "common.error.subject-unavailable" });
  }
  const { view } = lookup;
  const context = await client.invoke<SubjectContextRequest, ActionSubjectContext>({ ...view, ...actionReferenceOf(view) }, { subject_id: subject.id, page_size: 1 });
  if (subjectKey(context.subject) !== subjectKey(subject)) throw new ActionError("actions.subject_mismatch", "Subject does not match the selection", { text_key: "common.error.subject-mismatch" });
  return { ...openedObject(context), provider: view.provider };
}

async function resolveSourceItem(client: BoundActionClient, item: WorkItem): Promise<MainlineItemDisplay> {
  if (!item.source) {
    return { item_id: item.item_id, state: "ok", title: item.name ?? item.item_id, light: true, source: null, plugin_title: null, open: null };
  }
  try {
    const { title, target, provider } = await readObject(client, item.source);
    return { item_id: item.item_id, state: "ok", title, light: false, source: item.source, plugin_title: provider.title, open: target };
  } catch (error) {
    return { item_id: item.item_id, state: errorState(error), title: "", light: false, source: item.source, plugin_title: null, open: null };
  }
}

/** What a plugin here makes from a name alone, for `placement.create`: its station, and what one is called in the reader's language. */
export interface MainlineMakeDisplay { readonly station: string; readonly label: string; readonly icon: string }

/** What a matter can become, and what can be made straight into it. A kind an item can become is not offered twice. */
async function creationDisplay(host: HostPersonEntry, project: LocalHostProjectReference, client: BoundActionClient, sources: readonly MainlineItemSource[]): Promise<{ sources: MainlineSourceDisplay[]; makes: MainlineMakeDisplay[] }> {
  const [discovered, projectReaders] = await Promise.all([
    client.discover().catch(() => []),
    projectActionLocaleReaders(host, project),
  ]);
  const words = resolveActionLibraryWords(discovered, { host, projectReaders });
  const titlesByOwner = new Map<string, string>();
  for (const view of discovered) {
    const providerTitle = words.providers.get(view) ?? view.provider.title;
    if (providerTitle && !titlesByOwner.has(view.provider.provider_id)) {
      titlesByOwner.set(view.provider.provider_id, providerTitle);
    }
  }
  const becomes = new Set(sources.filter((source) => source.create).map((source) => source.kind));
  return {
    sources: sources.map((source) => {
      const making = source.create ? discovered.find((view) => view.provider.plugin_id === source.owner && isItemPartAction(view, "create", source.kind, source.date)) : undefined, create_title = making && (words.verbs.get(making)?.title ?? making.action.title);
      return { ...source, label: titlesByOwner.get(source.owner) ?? source.kind, ...(create_title ? { create_title } : {}) };
    }),
    makes: discovered.flatMap((view) => {
      const station = view.action.workflow_content;
      return station?.role === "create" && view.availability.available && !view.action.subject_kinds.some((kind) => becomes.has(kind))
        ? [{ station: station.id, label: words.verbs.get(view)?.title ?? station.title, icon: station.icon }] : [];
    }),
  };
}

async function describeEntry(client: BoundActionClient, projectId: string, subject: ActionSubject, origin: MainlineContentEntry["origin"]): Promise<MainlineContentEntry> {
  const entry = { subject, origin, removable: origin === "held", kind_label: subject.kind };
  try {
    const { title, target, provider } = await readObject(client, subject);
    return { ...entry, state: "ok", title, plugin_title: provider.title, open: target?.id ? { surface: target.surface, id: target.id, title } : null };
  } catch (error) {
    // Not read here: what this project no longer has may have been moved to another one, which placement follows.
    try {
      const { state, title, open, plugin } = await client.invoke(placementActions.describe, { object: { kind: subject.kind, id: subject.id, project_id: projectId } });
      if (state === "ok") return { ...entry, state, title, plugin_title: plugin?.title ?? null, open: open ? { surface: open.surface, id: open.id, title } : null };
      return { ...entry, state: state === "unavailable" ? "denied" : "missing", title: "", plugin_title: null, open: null };
    } catch { return { ...entry, state: errorState(error), title: "", plugin_title: null, open: null }; }
  }
}

type ItemForm = { markup: string; done: boolean };
type ReadForms = (subjects: ActionSubject[]) => Promise<Map<string, ItemForm>>;

async function handleItemsView(response: ServerResponse, host: HostPersonEntry, project: LocalHostProjectReference, client: BoundActionClient, forms: ReadForms): Promise<void> {
  const result = await client.invoke(mainlineItemActions.read, { counts: true });
  const [resolved, { sources, makes }] = await Promise.all([
    Promise.all(result.mainline.items.map((item) => resolveSourceItem(client, item))),
    creationDisplay(host, project, client, result.sources),
  ]);
  const presentations = await forms(resolved.flatMap(item => item.source && item.state === "ok" ? [item.source] : []));
  const byId = new Map(resolved.map(item => [item.item_id, item]));
  const taskItems = Object.fromEntries((result.counts?.task_items ?? []).flatMap(({ subject, item_id }) => {
    const item = byId.get(item_id);
    return item?.state === "ok" ? [[subjectKey(subject), { item_id, name: item.title }]] : [];
  }));
  sendLocalWebJson(response, 200, {
    mainline: result.mainline,
    sources,
    counts: result.counts ?? { items: {}, groups: {} },
    resolved: Object.fromEntries(resolved.map(entry => [entry.item_id, entry.source && entry.state === "ok" ? { ...entry, presentation: presentations.get(subjectKey(entry.source)) } : entry])),
    task_items: taskItems,
    makes,
    subject_items: Object.fromEntries((result.counts?.subject_items ?? []).map(({ subject, item_id }) => [subjectKey(subject), item_id])),
  });
}

async function handleContentsView(request: IncomingMessage, response: ServerResponse, client: BoundActionClient, projectId: string, forms: ReadForms, signal: AbortSignal, materials: BoundActionClient, assistant: HostPersonEntry["assistantStore"]): Promise<void> {
  const body = await readLocalWebBody(request, 16_000);
  const itemId = typeof body.item_id === "string" ? body.item_id.trim() : "";
  if (!itemId) {
    sendLocalWebRefusal(response, new ActionError("actions.input_invalid", "Invalid mainline contents request", { text_key: "common.error.invalid" }));
    return;
  }
  const [mainlineResult, contents]: [MainlineReadResult, MainlineContentsResult] = await Promise.all([
    client.invoke(mainlineItemActions.read, {}),
    client.invoke(mainlineItemActions.contents, { item_id: itemId }),
  ]);
  const item = mainlineResult.mainline.items.find((entry) => entry.item_id === itemId);
  const seen = new Set<string>();
  const queued: Array<{ subject: ActionSubject; origin: MainlineContentEntry["origin"] }> = [];
  const pushUnique = (subject: ActionSubject, origin: MainlineContentEntry["origin"]) => {
    const key = subjectKey(subject);
    if (seen.has(key)) return;
    seen.add(key);
    queued.push({ subject, origin });
  };
  const entries: MainlineContentEntry[] = [];
  const describeQueued = async () => {
    signal.throwIfAborted();
    const batch = await Promise.all(queued.map(({ subject, origin }) => describeEntry(projectMaterial(subject.kind) ? materials : client, projectId, subject, origin)));
    for (const entry of batch) entries.push(entry);
    queued.length = 0;
  };
  for await (const page of readPages<ActionSubject>(async pageRequest => {
    const batch = pageRequest.cursor == null ? contents : await client.invoke(mainlineItemActions.contents, { item_id: itemId, ...pageRequest });
    return { items: batch.held, next_cursor: batch.next_cursor };
  }, signal)) {
    for (const subject of page.items) pushUnique(subject, "held");
    await describeQueued();
  }
  for (const group of contents.related) {
    for (const subject of group.subjects) pushUnique(subject, "related");
  }
  if (item?.source) {
    try {
      const desc = await client.invoke(placementActions.describe, { object: { kind: item.source.kind, id: item.source.id, project_id: projectId } });
      if (desc.state === "ok") {
        for (const link of desc.associations) {
          // Its object may still lie in it, from when it was a lightweight one: a matter is nothing in itself.
          if ((link.target.kind === "object" || link.target.kind === "attached") && !(link.target.object.kind === WORK_ITEM_KIND && link.target.object.id === itemId)) {
            pushUnique({ kind: link.target.object.kind, id: link.target.object.id }, "association");
          }
        }
      }
    } catch { /* Source placement associations are optional when unavailable. */ }
  }
  await describeQueued();
  const conversations = entries.filter(entry => entry.state === "ok" && entry.subject.kind === "assistant_work" && entry.origin !== "association");
  const evidence = assistant && conversations.length ? await matterEvidence(
    { store: assistant(), actorId: LOCAL_PERSON_ACTOR_ID }, projectId, itemId, conversations.map(one => one.subject.id),
    async subject => onlyOpenHolder(mainlineResult.mainline, (await client.invoke(mainlineItemActions.holdsList, { subject })).targets)?.item_id,
  ) : new Map<string, never>();
  const folders = entries.filter(entry => entry.state === "ok" && entry.subject.kind === WORKSPACE_FOLDER_SUBJECT_KIND);
  const covered = (subject: ActionSubject) => projectMaterial(subject.kind) && folders.some(({ subject: folder }) =>
    subject.id.startsWith(folder.id.endsWith(":") ? folder.id : folder.id + "/"));
  const suggestions = [];
  // The owner's current description, including permission checks, is the only source of a suggested name.
  for (const [key, { subject, reason }] of evidence) {
    signal.throwIfAborted();
    if (reason === "created" || seen.has(key) || covered(subject) || item?.source && subjectKey(item.source) === key) continue;
    const entry = await describeEntry(projectMaterial(subject.kind) ? materials : client, projectId, subject, "related");
    if (entry.state === "ok") suggestions.push({ ...entry, reason });
  }
  const rows = await forms(entries.filter(entry => entry.state === "ok").map(entry => entry.subject));
  sendLocalWebJson(response, 200, { item_id: itemId, entries: entries.map(entry =>
    ({ ...entry, ...(entry.state === "ok" && entry.origin === "held" && evidence.get(subjectKey(entry.subject))?.reason === "created" ? { made: true } : {}),
      presentation: rows.get(subjectKey(entry.subject)) })), suggestions, issues: contents.issues });
}

export async function handleMainlineViewHttp(request: IncomingMessage, response: ServerResponse, url: URL, host: HostPersonEntry, project: LocalHostProjectReference): Promise<boolean> {
  const isItems = url.pathname === "/api/mainline/items/view";
  const isContents = url.pathname === "/api/mainline/items/contents/view";
  if (!isItems && !isContents) return false;
  if (request.method !== "POST") { sendMethodNotAllowed(response, ["POST"]); return true; }
  if (pluginPageRequest(request)) {
    sendLocalWebRefusal(response, new ActionError("actions.forbidden", "Plugin pages cannot read this mainline view", { text_key: "common.error.forbidden" }));
    return true;
  }
  const controller = new AbortController();
  const cancel = () => controller.abort();
  request.once("aborted", cancel);
  response.once("close", cancel);
  try {
    // Discover once per permission scope. The materials directory must not leak into other lookups.
    const reader = (permissions: readonly string[]): BoundActionClient => {
      const bound = bindLocalWebActions(host, project, permissions, { signal: controller.signal });
      let directory: ReturnType<BoundActionClient["discover"]> | undefined;
      return { invoke: bound.invoke, discoverOne: bound.discoverOne, discover: () => directory ??= bound.discover() };
    };
    const client = reader(LOCAL_OWNER_PERMISSIONS);
    const forms: ReadForms = subjects => host.mainlinePresentations(project.project_id, client, subjects, controller.signal);
    if (isItems) await handleItemsView(response, host, project, client, forms);
    else await handleContentsView(request, response, client, project.project_id, forms, controller.signal,
      reader([...LOCAL_OWNER_PERMISSIONS, ...MATERIALS_OWNER_PERMISSIONS]), host.assistantStore);
  } catch (error) {
    sendLocalWebRefusal(response, error);
  } finally {
    request.off("aborted", cancel);
    response.off("close", cancel);
  }
  return true;
}

// ---- Mainline HTTP routes & attention reader ----

const ROUTES = new Map<string, ActionDefinition>([
  ["line", mainlineActions.line as ActionDefinition],
  ["waiting", mainlineActions.waiting as ActionDefinition],
  ["place", mainlineActions.place as ActionDefinition],
  ["tasks", mainlineActions.tasks as ActionDefinition],
  ["tasks/command", mainlineActions.command as ActionDefinition],
  ["tasks/decide", mainlineActions.decide as ActionDefinition],
  ["open", mainlineActions.open as ActionDefinition],
  ["items/read", mainlineItemActions.read as ActionDefinition],
  ["items/subject", mainlineItemActions.subject as ActionDefinition],
  ["items/create", mainlineItemActions.create as ActionDefinition],
  ["items/convert", mainlineItemActions.convert as ActionDefinition],
  ["items/detach", mainlineItemActions.detach as ActionDefinition],
  ["first", mainlineItemActions.first as ActionDefinition],
  ["objects/complete", mainlineItemActions.completeObject as ActionDefinition],
  ["items/rename", mainlineItemActions.rename as ActionDefinition],
  ["items/move", mainlineItemActions.move as ActionDefinition],
  ["items/complete", mainlineItemActions.complete as ActionDefinition],
  ["items/remove", mainlineItemActions.remove as ActionDefinition],
  ["items/restore", mainlineItemActions.restore as ActionDefinition],
  ["groups/edit", mainlineItemActions.groups as ActionDefinition],
  ["switch", mainlineItemActions.switch as ActionDefinition],
  ["items/contents", mainlineItemActions.contents as ActionDefinition],
  ["holds/list", mainlineItemActions.holdsList as ActionDefinition],
  ["holds/bind", mainlineItemActions.holdsBind as ActionDefinition],
  ["holds/release", mainlineItemActions.holdsRelease as ActionDefinition],
  ["holds/candidates", mainlineItemActions.holdsCandidates as ActionDefinition],
  ["holds/create", mainlineItemActions.holdsCreate as ActionDefinition],
  ["elsewhere/read", elsewhereActions.read as ActionDefinition],
  ["conversations/finish", ASSISTANT_WORK_LINE_ACTIONS.setFinished as ActionDefinition],
  ["relations/find", relationActions.find as ActionDefinition],
  ["relations/decide", relationActions.decide as ActionDefinition],
  ["relations/undo", relationActions.undo as ActionDefinition],
]);

/** 「检查事项关联」: the page is told which matter is being read, line by line, and leaving it or pressing 「停止」 stops the reading. */
async function handleRelationsCheck(request: IncomingMessage, response: ServerResponse, url: URL, host: HostPersonEntry, project: LocalHostProjectReference): Promise<boolean> {
  if (url.pathname !== "/api/mainline/relations/check" || request.method !== "POST") return false;
  const signal = responseAbortSignal(response);
  await readLocalWebBody(request, 1_000);
  return answerPluginRouteStream(response, async emit => {
    if (pluginPageRequest(request)) throw new ActionError("actions.forbidden", "Plugin pages cannot have the person's work items read", { text_key: "common.error.forbidden" });
    return { status: 200, body: await invokePersonPageAction(host, project, relationActions.check, {}, signal, false, emit) as unknown as Record<string, unknown> };
  });
}


/** Enough for a page to know whether what it shows of the matters is still so. */
export interface MainlineSummary { readonly revision: string; readonly has_items: boolean; readonly current: string | null; readonly source_kinds: readonly string[] }

export function mainlineAttention(
  request: IncomingMessage,
  host: HostPersonEntry,
  project: LocalHostProjectReference,
  presentReviews = false,
): {
  line(item?: string | null, slice?: { plugin: string; partition: string | null; now: string }): Promise<WorkLineReadResult & { read_at: string }>;
  contains(subject: ActionSubject, signal: AbortSignal): Promise<{ on_line: boolean }>;
  summary(): Promise<MainlineSummary>;
} | null {
  if (pluginPageRequest(request)) return null;
  return {
    line: async (item, slice) => {
      const window = { ...workLineWindow(slice ? Date.parse(slice.now) : Date.now()), ...(item ? { item } : {}),
        ...(slice ? { source_plugin_uuid: slice.plugin, source_partition_id: slice.partition } : {}) };
      const line = await (presentReviews && webManagementAuthenticated(request)
        ? invokePersonPageAction(host, project, mainlineActions.line, window)
        : bindLocalWebActions(host, project, LOCAL_OWNER_PERMISSIONS).invoke(mainlineActions.line, window));
      return { ...line, read_at: window.now };
    },
    contains: (subject, signal) => bindLocalWebActions(host, project, LOCAL_OWNER_PERMISSIONS, { signal })
      .invoke(mainlineActions.contains, { subject, window: workLineWindow() }),
    summary: async () => {
      const state = await bindLocalWebActions(host, project, LOCAL_OWNER_PERMISSIONS).invoke(mainlineItemActions.read, {});
      return { revision: state.mainline.revision, has_items: state.mainline.items.length > 0, current: state.mainline.current, source_kinds: state.sources.map(source => source.kind) };
    },
  };
}

const SUBJECT_PART = /^[A-Za-z0-9._:-]{1,200}$/u;

/**
 * What an event on the line says, whole: the line carries a long text only as its summary, and what is put somewhere is not to lose the rest.
 * Only a registrant of work events is asked, whatever the page names. Undefined when the event is no longer there: the page's own text stands.
 */
async function wholeEventText(host: HostPersonEntry, project: LocalHostProjectReference, title: string, event: unknown, signal: AbortSignal): Promise<string | undefined> {
  const { source, event_id, address } = (event ?? {}) as { source?: Partial<ActionReference>; event_id?: unknown; address?: unknown };
  if (!source || typeof event_id !== "string") return undefined;
  const actions = bindLocalWebActions(host, project, LOCAL_OWNER_PERMISSIONS, { signal });
  const view = (await actions.discover()).find(one => isWorkEventSource(one) && one.availability.available && isExactAction(one, source));
  if (!view) return undefined;
  const { events } = await actions.invoke(actionReferenceOf(view) as unknown as ReturnType<typeof defineWorkEventsAction>, workLineWindow());
  const found = events.find(one => one.event_id === event_id);
  return found && [title, found.content, typeof address === "string" ? address : ""].filter(Boolean).join("\n");
}

/**
 * 「放到…」 on a card of something done (WLN-11, M4): where it can go (the platform's Shelf, then each place a plugin of the project
 * declares, the same list 「转成…」 offers) and putting it there as the person. A plugin's place receives through the placement
 * service's convert, so the new object records the card's object it came from; the Shelf receives through its own action.
 */
async function handleReceiveRoutes(request: IncomingMessage, response: ServerResponse, url: URL, host: HostPersonEntry, project: LocalHostProjectReference): Promise<boolean> {
  if (url.pathname !== "/api/mainline/receive" && url.pathname !== "/api/mainline/receive/targets") return false;
  const controller = new AbortController();
  const cancel = () => controller.abort(new ActionError("actions.cancelled", "Request closed", { text_key: "common.error.cancelled" }));
  const disconnected = () => { if (!response.writableEnded) cancel(); };
  request.once("aborted", cancel);
  response.once("close", disconnected);
  try { return await dispatchNativePluginJsonHttp(request, response, url, { prefix: "/api/mainline", maxBodyBytes: LOCAL_JSON_CONTROL_BYTES,
    async handle({ method, pathname, body }) {
      if (method !== "POST") return null;
      if (pluginPageRequest(request)) throw new ActionError("actions.forbidden", "Plugin pages cannot place items for the person", { text_key: "common.error.forbidden" });
      // The one list of where content can go. Shelf is not in it: it is the platform's own, keeps a copy and is there whatever plugins the space has.
      const places = async () => {
        const [views, projectReaders] = await Promise.all([bindLocalWebActions(host, project, LOCAL_OWNER_PERMISSIONS).discover(), projectActionLocaleReaders(host, project)]);
        // Making something and putting this on it is not here: what others wrote to this event would become what that thing says of itself.
        return convertTargets(views, resolveActionLibraryWords(views, { host, projectReaders })).filter(({ kind }) => kind !== "attach");
      };
      if (pathname.endsWith("/targets")) {
        const targets = (await places()).map(({ kind, id, title, icon }) => ({ place: `${kind}:${id}`, title, icon: icon ?? "plus" }));
        const shelfManifest = shippedOwnerManifest(PLATFORM_RECEIVE_STATION);
        const shelfTitle = shelfManifest?.name_text !== undefined
          ? resolveManifestText(pluginTextOwner(shelfManifest), shelfManifest.name, shelfManifest.name_text, manifestWordResolver(platformSurfaceText(shelfManifest)))
          : readWorkbenchText("workbench.work-line.shelf");
        return { status: 200, body: { targets: [{ place: PLATFORM_RECEIVE_STATION, title: shelfTitle,
          ...(shelfManifest?.name_text && { title_text: { owner: shelfManifest.plugin_uuid, ...shelfManifest.name_text } }), icon: "bookmark" }, ...targets] } };
      }
      const input = body as Record<string, unknown>;
      const title = typeof input.title === "string" ? input.title : "";
      const text = await wholeEventText(host, project, title, input.event, controller.signal) ?? (typeof input.text === "string" ? input.text : "");
      if (!title || !text) throw new ActionError("actions.input_invalid", "Missing mainline title or body", { text_key: "workbench.mainline.error.title-body" });
      const place = typeof input.place === "string" && input.place ? input.place : PLATFORM_RECEIVE_STATION;
      if (place === PLATFORM_RECEIVE_STATION) return { status: 200, body: await invokePersonPageAction(host, project, { ...SHELF_ADMIT_ACTION, provider_id: PLATFORM_RECEIVE_STATION } as ActionDefinition, { title, text }, controller.signal) as object };
      const source = input.source as { kind?: unknown; id?: unknown } | undefined;
      if (typeof source?.kind !== "string" || typeof source.id !== "string" || !SUBJECT_PART.test(source.kind) || !SUBJECT_PART.test(source.id)) throw new ActionError("actions.input_invalid", "Missing or invalid placement subject", { text_key: "common.error.invalid" });
      const to = (await places()).find(({ kind, id }) => `${kind}:${id}` === place)?.to;
      if (!to) throw new ActionError("placement.target_unavailable", "No receiver for this text", { text_key: "workbench.index.no-plugin-here-can-receive-content" });
      const requestId = input.request_id === undefined ? randomUUID() : placementRequestId(input.request_id);
      const converted = await invokePersonPageAction(host, project, placementActions.convert, { source: { kind: source.kind, id: source.id, project_id: project.project_id },
        to, to_project_id: project.project_id, request_id: `receive:${requestId}`, payload: { title, body: text } }, controller.signal);
      return { status: 200, body: converted as object };
    } });
  } finally {
    request.off("aborted", cancel);
    response.off("close", disconnected);
  }
}

/** The workbench's own doors to the mainline service in one project (`person-action-http.ts`): a plugin reads its own tasks, and stops them, through its own actions. */
export async function handleMainlineHttp(request: IncomingMessage, response: ServerResponse, url: URL, host: HostPersonEntry, project: LocalHostProjectReference): Promise<boolean> {
  if (await handleMainlineViewHttp(request, response, url, host, project)) return true;
  if (await handleReceiveRoutes(request, response, url, host, project)) return true;
  if (await handleRelationsCheck(request, response, url, host, project)) return true;
  return handlePersonActionRoutes(request, response, url, host, project, {
    prefix: "/api/mainline", routes: ROUTES, refusal: "Plugin pages cannot manage background tasks for the person",
    readsMaterial: (definition, body) => definition === mainlineItemActions.holdsBind && projectMaterial((body as { subject?: ActionSubject } | null)?.subject?.kind),
  });
}

// ---- Mainline event surface route ----

const EVENT_SURFACES_PATH = "/api/mainline/event/surfaces";
const eventSubjectKey = (subject: ActionSubject) => JSON.stringify([subject.kind, subject.id]);
const named = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 200;

export function handleMainlineEventSurfacesHttp(request: IncomingMessage, response: ServerResponse, url: URL, host: HostPersonEntry, reference: LocalHostProjectReference) {
  if (url.pathname !== EVENT_SURFACES_PATH) return false;
  return withSurfaceResponse(request, response, async signal => {
    const body = await readLocalWebBody(request, 16_000), wanted = body.subject as Partial<ActionSubject> | undefined;
    if (Object.keys(body).some(name => !["subject", "expanded", "click", "offer", "correct", "recovery"].includes(name)) || body.expanded !== undefined && body.expanded !== true
      || [body.click, body.offer, body.correct, body.recovery].filter(value => value !== undefined).length > 1 || body.offer !== undefined && body.expanded !== undefined
      || !wanted || typeof wanted !== "object" || Object.keys(wanted).some(name => name !== "kind" && name !== "id") || !named(wanted.kind) || !named(wanted.id))
      throw new ActionError("actions.input_invalid", "Invalid event card request", { text_key: "common.error.invalid" });
    const subject: ActionSubject = { kind: wanted.kind, id: wanted.id }, reads = mainlineAttention(request, host, reference);
    const membership = await reads?.contains(subject, signal);
    signal.throwIfAborted();
    if (!membership?.on_line) throw new ActionError("actions.subject_unavailable", "Event missing or unreadable on this work item", { text_key: "workbench.mainline.error.event-missing" });
    const click = surfaceClick(body.click), intent = positionOfferIntent(body.offer), correction = positionCorrection(body.correct), recovery = positionRecovery(body.recovery);
    const scope = positionOfferScope(reference.project_id, "line-event", eventSubjectKey(subject));
    if (intent) {
      const claimed = takePositionOffer(scope, intent);
      if (!claimed) { sendLocalWebJson(response, 200, { closed: true }); return true; }
      try { return await confirmPositionOffer(host, reference, signal, undefined, claimed, response); }
      finally { claimed.window.close(); }
    }
    const selection = { slot: { kind: "conversation" }, subjects: [subject], delivery_subjects: [subject], expanded: true } satisfies SurfaceRequest;
    return withPositionOfferWindow(scope, needsPositionWindow(click?.target.kind), window =>
      host.surfacePosition(reference, selection, "/projects/" + encodeURIComponent(reference.project_id), signal, undefined, async access => {
        const value = correction ? await access.correct(correction) : click ? await access.open(click.owner, click.target, 0, window && { window }) : await access.display(recovery);
        access.current();
        sendLocalWebJson(response, 200, value);
        return true;
      }, undefined, window));
  });
}
