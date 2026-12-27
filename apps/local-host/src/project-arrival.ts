import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { composeProjectBrief, type BriefEvent, type BriefProgressItem, type ProjectBriefInput, type ProjectBriefModel, type ProjectBriefSummary } from "@molis-ai/molis-work-app-workbench";
import { projectGuidanceActions as guidanceActions, type AddProjectGuidanceInput, type DecideProjectGuidanceProposalInput, type UpdateProjectGuidanceInput } from "@molis-ai/molis-work-contracts/modules/project-guidance";
import { ActionError, isResumeSummaryAction, type ActionSubject, type BoundActionClient, type OpenTarget, type ResumeSummary, type ResumeSummaryInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { mainlineActions } from "@molis-ai/molis-work-contracts/services/mainline";
import { workLineWindow } from "@molis-ai/molis-work-contracts/services/work-line";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { localizeWebErrorMessage, readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { collectPages } from "@molis-ai/molis-work-plugin-sdk";
import { cutWithEllipsis } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { assertVersionedFileWritable, type VersionedFile } from "@molis-ai/molis-work-storage";
import { projectOrNull } from "./catalog-lookup.js";
import { entryUserAction, webEntryMessage } from "./entry-user-action.js";
import { homeActions, homeEventWindow, type HomeEventView } from "./home-actions.js";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import { bindLocalWebActions, LOCAL_OWNER_PERMISSIONS } from "./local-web-actions.js";
import { dispatchNativePluginJsonHttp } from "./native-plugin-http.js";
import { isPersonalSpace, PERSONAL_SPACE_PROJECT_ID } from "./personal-space.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import { resolveConfiguredHome } from "./product-home.js";
import { pinnedProjectGuidanceRead } from "./project-guidance-actions.js";
import type { HostPersonEntry } from "./project-host-ports.js";
import { readVersionedFileOr } from "./directory-access.js";
import { requestAbortSignal, sendLocalWebJson, sendLocalWebRefusal } from "./web-http.js";
import { currentLocale } from "./web-locale.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";
import { lookingForArea } from "./web-routing.js";

/**
 * What the project chooser remembers about each project on this machine: when it was last opened (its order, and which
 * one is preselected) and the sentence that introduced it. Presentation memory only: it never gates anything and holds
 * no project fact. A project that cannot be found here simply has never been opened from this Home.
 */
export const PROJECT_ARRIVAL_RELATIVE_PATH = path.join("config", "project-arrival.json");

interface ProjectArrivalRecord {
  last_opened_at: string | null;
  /** The sentence the person accepted when the project was made from their materials (the first paragraph of the summary they kept). */
  description: string | null;
}

const PROJECT_ARRIVAL_SCHEMA_VERSION = 1;

interface ProjectArrivalState {
  schema_version: typeof PROJECT_ARRIVAL_SCHEMA_VERSION;
  last_project_id: string | null;
  projects: Record<string, ProjectArrivalRecord>;
}

const EMPTY: ProjectArrivalState = Object.freeze({ schema_version: PROJECT_ARRIVAL_SCHEMA_VERSION, last_project_id: null, projects: {} });
/** A reload of the project page is not a new visit: opens closer together than this keep the first stamp. */
const REOPEN_WINDOW_MS = 5_000;
// R8 max number of project entries kept in local chooser presentation memory (not a text truncation cap).
const MAX_PROJECTS = 2_000;

function statePath(homeDirectory?: string): string {
  return path.join(resolveConfiguredHome(homeDirectory), PROJECT_ARRIVAL_RELATIVE_PATH);
}

function instant(value: unknown): string | null {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
}

function normalize(value: unknown): ProjectArrivalState {
  if (!value || typeof value !== "object") return { ...EMPTY, projects: {} };
  const record = value as Record<string, unknown>;
  const projects: Record<string, ProjectArrivalRecord> = {};
  if (record.projects && typeof record.projects === "object") {
    for (const [id, entry] of Object.entries(record.projects as Record<string, unknown>).slice(0, MAX_PROJECTS)) {
      if (!entry || typeof entry !== "object") continue;
      const item = entry as Record<string, unknown>;
      const description = typeof item.description === "string" && item.description.trim() ? item.description.trim() : null;
      projects[id] = { last_opened_at: instant(item.last_opened_at), description };
    }
  }
  return { schema_version: PROJECT_ARRIVAL_SCHEMA_VERSION, last_project_id: typeof record.last_project_id === "string" && record.last_project_id ? record.last_project_id : null, projects };
}

export const PROJECT_ARRIVAL_FILE: VersionedFile<ProjectArrivalState> = { version: PROJECT_ARRIVAL_SCHEMA_VERSION, field: "schema_version", parse: normalize };

export function readProjectArrival(homeDirectory?: string): ProjectArrivalState {
  return readVersionedFileOr(PROJECT_ARRIVAL_FILE, statePath(homeDirectory), () => ({ ...EMPTY, projects: {} }), resolveConfiguredHome(homeDirectory));
}

function writeArrival(homeDirectory: string | undefined, state: ProjectArrivalState): void {
  const target = statePath(homeDirectory);
  assertVersionedFileWritable(PROJECT_ARRIVAL_FILE, target, resolveConfiguredHome(homeDirectory));
  mkdirSync(path.dirname(target), { recursive: true });
  const staging = `${target}.${process.pid}.tmp`;
  writeFileSync(staging, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  renameSync(staging, target);
}

/** A project was opened. Best effort: a failure to remember never gets in the way of opening. */
export function markProjectOpened(homeDirectory: string | undefined, projectId: string, now: Date = new Date()): void {
  try {
    const state = readProjectArrival(homeDirectory);
    const previous = state.projects[projectId];
    const last = previous?.last_opened_at ? Date.parse(previous.last_opened_at) : 0;
    if (state.last_project_id === projectId && now.getTime() - last < REOPEN_WINDOW_MS) return;
    state.projects[projectId] = { description: previous?.description ?? null, last_opened_at: now.toISOString() };
    state.last_project_id = projectId;
    writeArrival(homeDirectory, state);
  } catch { /* Presentation memory only. */ }
}

/** The first paragraph of a summary that says something (a heading is a title, not a description), flattened to one sentence a chooser row can carry. */
export function descriptionFromSummary(summary: string): string | null {
  const paragraph = summary.split(/\n\s*\n/u)
    .map(part => part.split("\n").filter(line => !/^\s*#{1,6}\s/u.test(line)).join(" ")
      // Emphasis, links and the [S1] marks that point at a source read as their words only.
      .replace(/\*\*([^*]+)\*\*/gu, "$1").replace(/\[([^\]]+)\]\([^)]*\)/gu, "$1").replace(/\s*\[S\d+\]/gu, "").replace(/`([^`]+)`/gu, "$1")
      .replace(/\s+/gu, " ").trim())
    .find(part => part.length > 0);
  return paragraph ?? null;
}

/** The sentence that introduces a project, kept when its summary is accepted. Best effort, like the rest. */
export function setProjectDescription(homeDirectory: string | undefined, projectId: string, description: string | null): void {
  try {
    const state = readProjectArrival(homeDirectory);
    const previous = state.projects[projectId];
    state.projects[projectId] = { last_opened_at: previous?.last_opened_at ?? null, description: description?.trim() ? description.trim() : null };
    writeArrival(homeDirectory, state);
  } catch { /* Presentation memory only. */ }
}

/**
 * A project that is no longer in the catalog leaves no memory behind. The chooser reads the catalog anyway, so it is the
 * one place that knows which projects exist; the personal space is made on first use and keeps its memory either way.
 * Returns what remains.
 */
export function pruneProjectArrival(homeDirectory: string | undefined, liveProjectIds: ReadonlySet<string>, persist = true): ProjectArrivalState {
  const state = readProjectArrival(homeDirectory);
  const alive = (id: string) => liveProjectIds.has(id) || id === PERSONAL_SPACE_PROJECT_ID;
  const stale = Object.keys(state.projects).filter(id => !alive(id));
  const lastGone = state.last_project_id !== null && !alive(state.last_project_id);
  if (!stale.length && !lastGone) return state;
  for (const id of stale) delete state.projects[id];
  if (lastGone) state.last_project_id = null;
  try { if (persist) writeArrival(homeDirectory, state); } catch { /* Presentation memory only. */ }
  return state;
}

interface ProjectBriefResponse { html: string; summary: ProjectBriefSummary }

interface ProjectArrivalHttpPorts {
  localHost: HostPersonEntry;
  withCatalog: LocalWebCatalogRunner;
  renderBrief(model: ProjectBriefModel): string;
}

/** A reader that does not answer in time is as good as unreadable: the line says so and the project still opens. The first read after the Host starts also opens the project, so it is given the time that takes; nothing on the page waits for it. */
const READ_TIMEOUT_MS = 15_000;
/** Looking from project to project and back asks the same questions; one answer is good for a few seconds. */
const BRIEF_TTL_MS = 5_000;
/** Reading a project opens it, which is not free: however quickly the person moves down the list, only this many are read at once. */
const MAX_CONCURRENT_READS = 2;

/** At most `max` runs at a time; the rest wait their turn in the order they came, and a failure gives its place to the next. */
export function createReadLimiter(max: number) {
  let active = 0;
  const waiting: Array<() => void> = [];
  return async function limited<T>(run: () => Promise<T>): Promise<T> {
    if (active < max) active++;
    else await new Promise<void>(resolve => waiting.push(resolve)); // the finisher hands its place over, so the count never passes max
    try { return await run(); }
    finally {
      const next = waiting.shift();
      if (next) next(); else active--;
    }
  };
}

async function settleBriefRead<T>(read: Promise<T>): Promise<{ ok: true; value: T } | { ok: false }> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const value = await Promise.race([read, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), READ_TIMEOUT_MS); })]);
    return { ok: true, value };
  } catch { return { ok: false }; }
  finally { if (timer) clearTimeout(timer); }
}

const subjectKey = ({ kind, id }: ActionSubject) => JSON.stringify([kind, id]);
const briefOpen = (open: OpenTarget | null): BriefEvent["open"] => open && { surface: open.surface, id: open.kind === "surface" ? null : open.id, title: open.title };

function briefEvent(event: HomeEventView, waiting: ReadonlySet<string>): BriefEvent {
  return {
    event_id: event.event_id, recent: event.recent, title: event.title, summary: event.summary, occurred_at: event.occurred_at, placement: event.placement, waiting: waiting.has(subjectKey(event.subject)),
    ...(event.scheduled_at === undefined ? {} : { scheduled_at: event.scheduled_at }),
    open: briefOpen(event.open),
    source_title: event.origin.title,
  };
}

/** A sentence from a goal's record, on one line and no longer than the card has room for. */
function oneLine(value: string): string {
  return cutWithEllipsis(value.replace(/\s+/gu, " ").trim(), 140, { trimEnd: true });
}

export function createProjectArrivalHttp(ports: ProjectArrivalHttpPorts) {
  const cache = new Map<string, { at: number; value: ProjectBriefResponse }>();
  const inflight = new Map<string, { result: Promise<ProjectBriefResponse | null>; stop: AbortController; readers: number }>();
  const limited = createReadLimiter(MAX_CONCURRENT_READS);

  const briefResponse = (input: ProjectBriefInput): ProjectBriefResponse => {
    const model = composeProjectBrief(input);
    if (!model) throw new ActionError("actions.service_unavailable", "No reader answered for the project summary", { text_key: "workbench.project-arrival-http.can-t-read-project-summary-right-now" });
    return { html: ports.renderBrief(model), summary: model.summary };
  };

  async function readBrief(homeDirectory: string | undefined, projectId: string, connection: AbortSignal): Promise<ProjectBriefResponse | null> {
    connection.throwIfAborted();
    const project = await ports.withCatalog({ homeDirectory }, catalog => projectOrNull(catalog, projectId));
    if (!project) {
      // The personal space is made the first time it is opened; until then it has nothing to read.
      if (projectId !== PERSONAL_SPACE_PROJECT_ID) return null;
      return briefResponse({ project_id: projectId, personal: true, opened_at: null, description: null, progress: [], events: [], waiting: [], now: new Date().toISOString() });
    }
    const personal = isPersonalSpace(project), now = new Date();
    const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
    const signal = AbortSignal.any([connection, AbortSignal.timeout(READ_TIMEOUT_MS)]);
    const actions = bindLocalWebActions(ports.localHost, reference, LOCAL_OWNER_PERMISSIONS, { signal });
    const remembered = readProjectArrival(homeDirectory).projects[project.project_id];
    // What the project is on comes from the plugins that publish progress in their resume summary (`progress`); a summary without it
    // names nothing in progress, so the brief says nothing of it. Several publishers: the first by provider id, so the brief does not change with
    // discovery order.
    const readResume = async (): Promise<{ items: BriefProgressItem[]; detail: string | null; focusId?: string } | null> => {
      const views = (await lookingForArea(() => actions.declaredMatching(definition => isResumeSummaryAction(definition.action))))
        .slice().sort((left, right) => left.provider.provider_id.localeCompare(right.provider.provider_id));
      if (!views.length) return null;
      const sources = await Promise.all(views.map(view => {
        const action = { ...view, provider_id: view.provider.provider_id };
        const read = (page: ResumeSummaryInput) => lookingForArea(() => actions.invoke<ResumeSummaryInput, ResumeSummary>(action, page));
        return settleBriefRead(read({}).then(summary => ({ summary, read })));
      }));
      const source = sources.flatMap(entry => entry.ok ? [entry.value] : []).find(entry => entry.summary.progress);
      if (!source?.summary.progress) {
        if (sources.some(entry => !entry.ok)) throw new ActionError("actions.service_unavailable", "Project progress was not read", { text_key: "workbench.project-arrival-http.can-t-read-project-summary-right-now" });
        return null;
      }
      const progress = await collectPages(async page => {
        const next = page.cursor == null ? source.summary : await source.read(page);
        if (!next.progress) throw new ActionError("actions.output_invalid", "Project summary has no progress field", { text_key: "common.error.internal" });
        return next.progress;
      }, signal);
      return {
        items: progress.map(item => ({
          item_id: item.id, title: item.title, work_status: item.status,
          next_hint: item.next_hint, updated_at: item.updated_at,
        })),
        detail: source.summary.focus?.detail ?? null,
        focusId: source.summary.focus?.subject.id,
      };
    };
    const [resume, events, waits, guidance] = await Promise.all([
      personal ? Promise.resolve({ ok: true as const, value: { items: [] as BriefProgressItem[], detail: null, focusId: undefined } }) : settleBriefRead(readResume()),
      settleBriefRead(actions.invoke(homeActions.events, homeEventWindow(now))),
      settleBriefRead(actions.invoke(mainlineActions.waiting, workLineWindow(now.getTime()))),
      // The introduction the person accepted at creation is kept here; a project made another way may carry long-term notes instead.
      remembered?.description || personal ? Promise.resolve({ ok: false as const }) : settleBriefRead(actions.invoke(pinnedProjectGuidanceRead, {})),
    ]);
    const progressList: BriefProgressItem[] | null = resume.ok ? resume.value?.items ?? [] : null;
    const waiting = waits.ok ? waits.value.items : null, waitingKeys = new Set((waiting ?? []).map(item => subjectKey(item.subject)));
    const eventList: BriefEvent[] | null = events.ok ? events.value.events.map(event => briefEvent(event, waitingKeys)) : null;
    const detail = resume.ok && resume.value !== null ? resume.value.detail : null;
    const context = guidance.ok ? guidance.value.entries.find(entry => entry.active && entry.kind === "context") : undefined;
    return briefResponse({
      project_id: project.project_id, personal,
      opened_at: remembered?.last_opened_at ?? null,
      description: remembered?.description ?? (context ? descriptionFromSummary(context.content) : null),
      progress: progressList, events: eventList, waiting: waiting && waiting.map(({ title, summary, since, open }) => ({ title, caption: summary, since, open: briefOpen(open) })),
      current_id: resume.ok ? resume.value?.focusId : undefined,
      current_detail: detail ? oneLine(detail) : null,
      now: now.toISOString(),
    });
  }

  return async function handleProjectArrivalHttp(request: IncomingMessage, response: ServerResponse, url: URL, homeDirectory: string | undefined): Promise<boolean> {
    const match = /^\/api\/projects\/([^/]+)\/brief$/u.exec(url.pathname);
    if (!match || request.method !== "GET") return false;
    let projectId: string;
    try { projectId = decodeURIComponent(match[1]!); } catch { sendLocalWebRefusal(response, new ActionError("actions.missing", "Project not found", { text_key: "workbench.project-arrival-http.that-molis-work-project-was-not-found" })); return true; }
    // The sheet is worded in the request's language, so a brief read in one is not served in another.
    const key = `${currentLocale()}\n${homeDirectory ?? ""}\n${projectId}`;
    const fresh = cache.get(key);
    if (fresh && Date.now() - fresh.at < BRIEF_TTL_MS) { sendLocalWebJson(response, 200, fresh.value); return true; }
    const connection = requestAbortSignal(request, response);
    let shared = inflight.get(key);
    if (!shared || shared.stop.signal.aborted) {
      const stop = new AbortController();
      const result = limited(() => readBrief(homeDirectory, projectId, stop.signal)).finally(() => {
        if (inflight.get(key)?.stop === stop) inflight.delete(key);
      });
      shared = { result, stop, readers: 0 };
      inflight.set(key, shared);
    }
    shared.readers++;
    const release = () => { if (--shared.readers === 0) shared.stop.abort(); };
    connection.signal.addEventListener("abort", release, { once: true });
    if (connection.signal.aborted) release();
    try {
      const brief = await shared.result;
      if (connection.signal.aborted) return true;
      if (!brief) { sendLocalWebRefusal(response, new ActionError("actions.missing", "Project not found", { text_key: "workbench.project-arrival-http.that-molis-work-project-was-not-found" })); return true; }
      cache.set(key, { at: Date.now(), value: brief });
      if (cache.size > 64) cache.delete(cache.keys().next().value!);
      sendLocalWebJson(response, 200, brief);
    } catch (error) {
      if (!connection.signal.aborted) {
        sendLocalWebRefusal(response, error instanceof ActionError ? error
          : new ActionError("actions.execution_failed", "Project summary read failed", { text_key: "workbench.project-arrival-http.can-t-read-project-summary-right-now", cause: error }));
      }
    } finally {
      connection.signal.removeEventListener("abort", release);
      if (!connection.signal.aborted) release();
      connection.dispose();
    }
    return true;
  };
}

const GUIDANCE_PREFIX = "/api/project-guidance";
const stringArray = (value: unknown) => Array.isArray(value) ? value.map(String) : undefined;

/** Saving has committed; a separately refused re-read must not falsify its receipt. */
async function afterGuidanceWrite(actions: BoundActionClient) {
  try { return { project_guidance: await actions.invoke(guidanceActions.read, {}) }; }
  catch (error) { return { project_guidance: null, project_guidance_error: localizeWebErrorMessage(error, "common.error.unavailable") }; }
}

/**
 * The project settings' guidance section (contract-design §9): read it, add an entry (`POST /api/project-guidance`), edit, stop or
 * restore one (`POST /api/project-guidance/<id>`), or accept or dismiss a proposal (`POST /api/project-guidance/proposals/<id>`), as the
 * person at this machine. The page request is the `user_action`; a plugin's page cannot write the person's guidance.
 */
export async function handleProjectGuidanceHttp(request: IncomingMessage, response: ServerResponse, url: URL,
  host: HostPersonEntry, reference: LocalHostProjectReference): Promise<boolean> {
  return await dispatchNativePluginJsonHttp(request, response, url, {
    prefix: GUIDANCE_PREFIX,
    async handle({ method, pathname, body }) {
      let rest = pathname.slice(GUIDANCE_PREFIX.length);
      const proposal = rest.startsWith("/proposals/");
      if (proposal) rest = rest.slice("/proposals".length);
      let guidanceId = "";
      if (rest.startsWith("/")) {
        try { guidanceId = decodeURIComponent(rest.slice(1)); }
        catch { throw new ActionError("actions.input_invalid", "Malformed project guidance id", { text_key: "common.error.invalid" }); }
      }
      if (rest && (!guidanceId || guidanceId.includes("/"))) return null;
      if (proposal && !guidanceId) return null;
      const actions = bindLocalWebActions(host, reference, LOCAL_OWNER_PERMISSIONS,
        { user_action: () => entryUserAction("web", reference.project_id, webEntryMessage(request)) });
      if (method === "GET") return rest ? null : { status: 200, body: await actions.invoke(guidanceActions.read, {}) };
      if (pluginPageRequest(request)) throw new ActionError("actions.forbidden", "Plugin pages cannot edit project guidance", { text_key: "workbench.project.error.guidance-owner" });
      if (proposal) {
        const decided = await actions.invoke(guidanceActions.decide, { proposal_id: guidanceId, decision: String(body.decision ?? "") as DecideProjectGuidanceProposalInput["decision"] });
        return { status: 200, body: { ...decided, ...await afterGuidanceWrite(actions) } };
      }
      const common = { source_refs: stringArray(body.source_refs), reason: String(body.reason ?? "") };
      const confirmationSummary = body.action === "edit"
        ? readWorkbenchText("workbench.project-guidance.confirmation.edit")
        : body.action === "deactivate"
          ? readWorkbenchText("workbench.project-guidance.confirmation.deactivate")
          : readWorkbenchText("workbench.project-guidance.confirmation.restore");
      const result = guidanceId
        ? await actions.invoke(guidanceActions.update, {
          ...common, guidance_id: guidanceId, action: String(body.action ?? "") as UpdateProjectGuidanceInput["action"],
          kind: body.kind == null ? undefined : String(body.kind) as UpdateProjectGuidanceInput["kind"],
          content: body.content == null ? undefined : String(body.content),
          confirmation_summary: confirmationSummary,
          idempotency_key: String(body.idempotency_key ?? `web-project-guidance-update-${randomUUID()}`),
        })
        : await actions.invoke(guidanceActions.add, {
          ...common, source_refs: common.source_refs ?? [], kind: String(body.kind ?? "") as AddProjectGuidanceInput["kind"],
          content: String(body.content ?? ""), confirmation_summary: readWorkbenchText("workbench.project-guidance.confirmation.add"),
          idempotency_key: String(body.idempotency_key ?? `web-project-guidance-${randomUUID()}`),
        });
      return { status: 200, body: { ...result, ...await afterGuidanceWrite(actions) } };
    },
  });
}
