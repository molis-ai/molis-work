import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { projectGuidanceActions as guidanceActions, type AddProjectGuidanceInput, type DecideProjectGuidanceProposalInput, type UpdateProjectGuidanceInput } from "@molis-ai/molis-work-contracts/modules/project-guidance";
import { ActionError, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { ProjectLine } from "@molis-ai/molis-work-contracts/services/project-line";
import { localizeWebErrorMessage, readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { assertVersionedFileWritable, type VersionedFile } from "@molis-ai/molis-work-storage";
import { entryUserAction, webEntryMessage } from "./entry-user-action.js";
import { bindLocalWebActions, LOCAL_OWNER_PERMISSIONS } from "./local-web-actions.js";
import { dispatchNativePluginJsonHttp } from "./native-plugin-http.js";
import { PERSONAL_SPACE_PROJECT_ID } from "./personal-space.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import { resolveConfiguredHome } from "./product-home.js";
import type { HostPersonEntry } from "./project-host-ports.js";
import { readVersionedFileOr } from "./directory-access.js";
import { currentLocale, isWebLocale } from "./web-locale.js";

/**
 * What the project chooser remembers about each project on this machine: when it was last opened (its order, and which
 * one is preselected), the sentence that introduced it and its line of matters as last read. Presentation memory only: it
 * never gates anything, and nothing reads it as a project fact. A project that cannot be found here simply has never been opened from this Home.
 */
export const PROJECT_ARRIVAL_RELATIVE_PATH = path.join("config", "project-arrival.json");

interface ProjectArrivalRecord {
  last_opened_at: string | null;
  /** The sentence the person accepted when the project was made from their materials (the first paragraph of the summary they kept). */
  description: string | null;
  /** Its line of matters as it was last read while the project was open (`project-lines.ts`), so the list shows it without opening the project. */
  line: ProjectLine | null;
}

const PROJECT_ARRIVAL_SCHEMA_VERSION = 1;

interface ProjectArrivalState {
  schema_version: typeof PROJECT_ARRIVAL_SCHEMA_VERSION;
  last_project_id: string | null;
  /** The language the person last opened a project in: what is kept with nobody asking is read in it. */
  language: string | null;
  projects: Record<string, ProjectArrivalRecord>;
}

const EMPTY: ProjectArrivalState = Object.freeze({ schema_version: PROJECT_ARRIVAL_SCHEMA_VERSION, last_project_id: null, language: null, projects: {} });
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

/** A line as it was kept, or none when it is not one: the next reading of the project keeps it again. */
function keptLine(value: unknown): ProjectLine | null {
  const line = value as ProjectLine | null | undefined;
  return line && typeof line === "object" && instant(line.read_at) && Number.isSafeInteger(line.waiting) && Number.isSafeInteger(line.yours) && Array.isArray(line.rows)
    && line.rows.every(row => typeof row?.title === "string" && Array.isArray(row.subjects) && typeof row.way?.code === "string")
    && (line.past === null || typeof line.past?.title === "string" && instant(line.past.at) !== null)
    && (line.now === null || typeof line.now?.title === "string" && Array.isArray(line.now.subjects) && typeof line.now.reason?.code === "string") ? line : null;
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
      projects[id] = { last_opened_at: instant(item.last_opened_at), description, line: keptLine(item.line) };
    }
  }
  return { schema_version: PROJECT_ARRIVAL_SCHEMA_VERSION, last_project_id: typeof record.last_project_id === "string" && record.last_project_id ? record.last_project_id : null, language: isWebLocale(record.language) ? record.language : null, projects };
}

export const PROJECT_ARRIVAL_FILE: VersionedFile<ProjectArrivalState> = { version: PROJECT_ARRIVAL_SCHEMA_VERSION, field: "schema_version", parse: normalize };

export function readProjectArrival(homeDirectory?: string): ProjectArrivalState {
  return readVersionedFileOr(PROJECT_ARRIVAL_FILE, statePath(homeDirectory), () => ({ ...EMPTY, projects: {} }), resolveConfiguredHome(homeDirectory));
}

const recordOf = (state: ProjectArrivalState, projectId: string): ProjectArrivalRecord => state.projects[projectId] ?? { last_opened_at: null, description: null, line: null };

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
    state.projects[projectId] = { ...recordOf(state, projectId), last_opened_at: now.toISOString() };
    state.last_project_id = projectId;
    state.language = currentLocale();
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
    state.projects[projectId] = { ...recordOf(state, projectId), description: description?.trim() ? description.trim() : null };
    writeArrival(homeDirectory, state);
  } catch { /* Presentation memory only. */ }
}

/** The project's line of matters, kept for the list. Best effort, like the rest; one that reads the same is not written again. */
export function keepProjectLine(homeDirectory: string | undefined, projectId: string, line: ProjectLine): void {
  try {
    const state = readProjectArrival(homeDirectory), record = recordOf(state, projectId);
    if (record.line && isDeepStrictEqual({ ...record.line, read_at: "" }, { ...line, read_at: "" })) return;
    state.projects[projectId] = { ...record, line };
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

const GUIDANCE_PREFIX = "/api/project-guidance";
const stringArray = (value: unknown) => Array.isArray(value) ? value.map(String) : undefined;

/** Saving has committed; a separately refused re-read must not falsify its receipt. */
async function afterGuidanceWrite(actions: BoundActionClient) {
  try { return { project_guidance: await actions.invoke(guidanceActions.read, {}) }; }
  catch (error) { return { project_guidance: null, project_guidance_error: localizeWebErrorMessage(error, "common.error.unavailable") }; }
}

/**
 * The project settings' guidance section (contract-design §9): read it, add an entry (`POST /api/project-guidance`), edit, stop or
 * restore an entry or undo the latest change (`POST /api/project-guidance/<id>`), or accept or dismiss a proposal (`POST /api/project-guidance/proposals/<id>`), as the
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
          : body.action === "undo"
            ? readWorkbenchText("workbench.project-guidance.confirmation.undo")
            : readWorkbenchText("workbench.project-guidance.confirmation.restore");
      const result = guidanceId
        ? await actions.invoke(guidanceActions.update, {
          ...common, guidance_id: guidanceId, action: String(body.action ?? "") as UpdateProjectGuidanceInput["action"],
          undo_revision_id: body.undo_revision_id == null ? undefined : String(body.undo_revision_id),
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
