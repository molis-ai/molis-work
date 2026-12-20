import { announceSessionWrite } from "./changes.js";
import type {} from "@molis-ai/molis-work-plugin-sdk";
import type { ExternalToolEntry } from "@molis-ai/molis-work-contracts/platform/external-tools";
import type { UiRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import type {
  ExternalSessionAttributionInput,
  ExternalSessionAttributionSuggestInput,
  ExternalSessionAttributionSuggestOutput,
  ExternalSessionDiscoveryRunInput,
  ExternalSessionDiscoveryRunOutput,
  ExternalSessionHistoryAuthorizeInput,
  ExternalSessionHistoryInput,
  ExternalSessionHistoryOutput,
  ExternalSessionListInput,
  ExternalSessionListOutput,
  ExternalSessionProjectAiRead,
  ExternalSessionProjectAiReadSetInput,
  ExternalSessionRow,
  ExternalSessionScopeSetInput,
  ExternalSessionScopeView,
  ExternalSessionSource,
  ExternalSessionToolSearchInput,
  ExternalSessionToolSearchOutput,
} from "@molis-ai/molis-work-contracts/services/sessions";

export const SESSIONS_SURFACE = "sessions";

export function sessionSelection(session_keys: readonly string[], session_selection: NonNullable<ExternalSessionHistoryAuthorizeInput["expected"]>) {
  return { sources: [{ kind: "sessions", selected: true }], session_keys, session_selection };
}

export interface SessionToolMeta {
  readonly session_feature?: ExternalToolEntry["session_feature"];
  readonly id: string;
  readonly display_name: string;
  readonly vendor: string;
  readonly surface: "cli" | "ide" | "desktop" | "cloud";
  readonly region: "global" | "cn" | "unspecified";
  readonly group: "connected" | "export_only" | "unsupported";
  readonly unsupported_kind: "not_open" | "pending" | null;
  readonly gap: string | null;
  readonly can_tool_search: boolean;
  readonly export_command: string | null;
}

export interface SessionScopeWithMeta extends ExternalSessionScopeView {
  readonly tool_meta: readonly SessionToolMeta[];
}

export interface PersonSessionListOutput extends Omit<ExternalSessionListOutput, "sessions" | "sources"> {
  readonly sessions: ExternalSessionRow[];
  readonly sources: ExternalSessionSource[];
}

export interface PersonSessionHistoryOutput extends Omit<ExternalSessionHistoryOutput, "session"> {
  readonly session: ExternalSessionRow;
}

const req = (): UiRequest => molisWorkRequest;

export function currentRoutePrefix(): string {
  return document.body?.dataset.routePrefix || "";
}

export function currentProjectId(): string {
  return document.body?.dataset.projectId || "";
}

function endpoint(path: string, projectOverride?: string): string {
  if (projectOverride) return `/projects/${encodeURIComponent(projectOverride)}${path}`;
  return `${currentRoutePrefix()}${path}`;
}

const query = <T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> =>
  req()(endpoint(path), { method: "POST", body, readOnly: true, signal }) as Promise<T>;

const post = <T>(path: string, body: unknown, proj?: string): Promise<T> =>
  req()(endpoint(path, proj), { method: "POST", body }) as Promise<T>;

export const sessionsApi = {
  list: (input: ExternalSessionListInput, signal?: AbortSignal) => query<PersonSessionListOutput>("/api/sessions/list", input, signal),
  history: (input: ExternalSessionHistoryInput) => query<PersonSessionHistoryOutput>("/api/sessions/history", input),
  scopeRead: (includeCounts = true) =>
    req()(endpoint(`/api/sessions/scope${includeCounts ? "" : "?counts=0"}`), { method: "GET" }) as Promise<SessionScopeWithMeta>,
  scopeSet: (input: ExternalSessionScopeSetInput) => post<SessionScopeWithMeta>("/api/sessions/scope", input).then(scope => announceSessionWrite("scope", scope)),
  projectAiReadSet: (projectId: string, input: ExternalSessionProjectAiReadSetInput) =>
    post<ExternalSessionProjectAiRead>("/api/sessions/project-ai-read", input, projectId && projectId !== currentProjectId() ? projectId : undefined)
      .then(permit => announceSessionWrite({ kind: "permit", projectId: permit.project.project_id }, permit)),
  discoveryRun: (input: ExternalSessionDiscoveryRunInput = {}) => post<ExternalSessionDiscoveryRunOutput>("/api/sessions/discovery", input),
  attributionSet: (input: ExternalSessionAttributionInput) => post<ExternalSessionRow>("/api/sessions/attribution", input).then(row => announceSessionWrite("scope", row)),
  attributionSuggest: (input: ExternalSessionAttributionSuggestInput) => post<ExternalSessionAttributionSuggestOutput>("/api/sessions/suggest", input),
  toolSearch: (input: ExternalSessionToolSearchInput, signal?: AbortSignal) => query<ExternalSessionToolSearchOutput>("/api/sessions/tool-search", input, signal),
};

export function formatActivityTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return globalThis.format.date(iso, "datetime");
}
