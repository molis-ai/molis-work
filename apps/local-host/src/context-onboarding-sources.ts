import { Buffer } from "node:buffer";
import { textArgs, tryOwnedTextRef } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ActionError, type ActionErrorText, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { codeRootFile, contextFileSkip } from "@molis-ai/molis-work-contracts/services/materials";
import {
  EXTERNAL_SESSION_HISTORY_MAX, EXTERNAL_SESSION_LIST_MAX, sessionsActions, sessionsErrors,
  type ExternalSessionEntry, type ExternalSessionHistoryOutput, type ExternalSessionListOutput, type ExternalSessionRow, type ExternalSessionRowSummary,
} from "@molis-ai/molis-work-contracts/services/sessions";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { connectorAccountControl } from "./connectors/oauth.js";
import { listConnectorConnectionViews, resolveApiConnection, supportsAccountSource, withAccount } from "./connectors/access.js";
import { withConnectorConnections, withConnectorRequest } from "./connectors/store.js";
import { contextFailure, isStagedDigest, type ContextFailure, type ContextFileMetadata, type ContextJourney, type ContextSource, type ContextSourceKind, type ImportFile, type StagedText } from "./context-onboarding-store.js";
import { homeIntegrationRegistry } from "./integration-registry.js";

const CONTEXT_DIRECTORY_KINDS = ["downloads", "documents", "desktop", "custom"] as const;
const KINDS: ContextSourceKind[] = ["files", "directory", ...CONTEXT_DIRECTORY_KINDS, "browser", "mail", "chat", "sessions"];
const isContextDirectory = (kind: ContextSourceKind) => CONTEXT_DIRECTORY_KINDS.some(id => id === kind);
/** A file onboarding takes in: the page's own rule (`contextFileSkip`), checked again here; explicit file picks may stage secret-like files so `prepareContextDocument` can hold them for the person's 2-way choice (strip or exclude, `C2`, `S-onboarding-secret-hold`). */
const supportedContextFile = (path: string, allowSecretName = false) => {
  const skip = contextFileSkip(path);
  return skip === null || (allowSecretName && skip === "secret");
};
/**
 * The folder this round may hand to a plugin that takes a code folder: the person's own chosen folder (`custom`, never Downloads,
 * Documents or Desktop), still selected, read from its path, with a build or package file at its top (ONB-44). Null when there is none.
 */
export function codeRoot(journey: Pick<ContextJourney, "sources">): string | null {
  const source = journey.sources.find(s => s.kind === "custom" && s.selected && s.path);
  return source?.path && source.metadata?.files.some(file => codeRootFile(file.path)) ? source.path : null;
}
const invalidInput = (message: string, text: ActionErrorText) => new ActionError("actions.input_invalid", message, { text_key: text.key, text_args: text.args });

function relativePath(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > 4096 || /[\\\u0000-\u001f]/u.test(value)
    || value.split("/").some(part => !part || part === "." || part === "..")) throw invalidInput("Invalid relative file path", { key: "common.error.invalid" });
  return value;
}
/** A file's place in its source, as the person chose it: a relative path of a kind onboarding reads or holds for secret review. */
export function contextFilePath(value: unknown): string {
  const path = relativePath(value);
  if (!supportedContextFile(path, true)) throw invalidInput("Unsupported context file", { key: "workbench.material.error.format" });
  return path;
}
export function includedContextFiles(source: ContextSource): ContextFileMetadata[] {
  return (source.metadata?.files ?? []).filter(file => !(source.excluded ?? []).some(path => file.path === path || file.path.startsWith(path + "/")));
}
/**
 * The person's sources for a round, checked for shape. There is no count or size limit (user 2026-10-22): files are uploaded one by
 * one into the journey's staging and named here by digest; reading queues them and says how far it is.
 */
export function contextSources(value: unknown): ContextSource[] {
  if (!Array.isArray(value) || value.length > KINDS.length) throw invalidInput("Invalid onboarding source list", { key: "common.error.invalid" });
  const seen = new Set<string>();
  return value.map((raw: unknown) => {
    if (!raw || typeof raw !== "object") throw invalidInput("Invalid onboarding source", { key: "common.error.invalid" });
    const source = raw as Record<string, unknown>;
    if (!KINDS.includes(source.kind as ContextSourceKind) || seen.has(String(source.kind))) throw invalidInput("Unknown or duplicate source kind", { key: "common.error.invalid" });
    // A misplaced explicit selection must never silently become the onboarding reader's project-wide request.
    if (source.kind === "sessions" && (Object.hasOwn(source, "session_keys") || Object.hasOwn(source, "session_selection"))) {
      throw invalidInput("Session selection belongs to the round", { key: "common.error.invalid" });
    }
    seen.add(String(source.kind));
    const result: ContextSource = { kind: source.kind as ContextSourceKind, selected: source.selected === true };
    for (const key of ["path", "text", "url", "connection_id", "service_id"] as const) {
      if (source[key] !== undefined) {
        if (typeof source[key] !== "string" || (key !== "text" && (source[key] as string).length > 4096)) throw invalidInput("Invalid source scope", { key: "common.error.invalid" });
        result[key] = source[key] as string;
      }
    }
    if (result.url) {
      let url: URL;
      try { url = new URL(result.url); } catch { throw invalidInput("Invalid web source URL", { key: "workbench.material.error.url" }); }
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw invalidInput("Invalid web source URL", { key: "workbench.material.error.url" });
    }
    if (source.days !== undefined) {
      if (![0, 7, 30, 90].includes(Number(source.days))) throw invalidInput("Invalid mail time range", { key: "common.error.invalid" });
      result.days = Number(source.days) as ContextSource["days"];
    }
    if (result.kind === "mail") result.days = source.days === 7 ? 7 : 30;
    if (source.metadata !== undefined) {
      const metadata = source.metadata as Record<string, unknown>;
      if (!metadata || !Array.isArray(metadata.files)) throw invalidInput("Invalid file preview", { key: "common.error.invalid" });
      const paths = new Set<string>();
      const rawReasons = metadata.skipped_reasons && typeof metadata.skipped_reasons === "object"
        ? metadata.skipped_reasons as Record<string, unknown>
        : null;
      const safeCount = (n: unknown) => Number.isSafeInteger(n) && Number(n) >= 0 ? Number(n) : 0;
      const skippedReasons = rawReasons
        ? {
            ignored: safeCount(rawReasons.ignored),
            secret: safeCount(rawReasons.secret),
            unreadable: safeCount(rawReasons.unreadable),
            ...(rawReasons.time !== undefined ? { time: safeCount(rawReasons.time) } : {}),
          }
        : undefined;
      const ignoredRules = Array.isArray(metadata.ignored_rules)
        ? metadata.ignored_rules.filter((r): r is string => typeof r === "string" && r.length > 0 && r.length <= 120).slice(0, 32)
        : undefined;
      const allowSecret = result.kind === "files";
      result.metadata = {
        files: metadata.files.map((file: ContextFileMetadata) => {
          const path = relativePath(file?.path);
          if (paths.has(path) || !supportedContextFile(path, allowSecret) || !Number.isSafeInteger(file.size) || file.size < 0 || !Number.isSafeInteger(file.modified_ms) || file.modified_ms < 0 || typeof file.identity !== "string" || file.identity.length > 200) throw invalidInput("Invalid preview file metadata", { key: "common.error.invalid" });
          paths.add(path); return { path, size: file.size, modified_ms: file.modified_ms, identity: file.identity };
        }),
        skipped: safeCount(metadata.skipped),
        truncated: metadata.truncated === true,
        ...(metadata.cancelled === true ? { cancelled: true } : {}),
        ...(metadata.total_entries !== undefined ? { total_entries: safeCount(metadata.total_entries) } : {}),
        ...(skippedReasons ? { skipped_reasons: skippedReasons } : {}),
        ...(ignoredRules?.length ? { ignored_rules: ignoredRules } : {}),
      };
    }
    if (source.staged_digests !== undefined) {
      if (!source.staged_digests || typeof source.staged_digests !== "object" || Array.isArray(source.staged_digests)) throw invalidInput("Invalid staged file index", { key: "common.error.invalid" });
      const digests: Record<string, string> = {};
      for (const [rawPath, digest] of Object.entries(source.staged_digests as Record<string, unknown>)) {
        const path = relativePath(rawPath);
        if (!supportedContextFile(path, result.kind === "files") || !isStagedDigest(digest)) throw invalidInput("Invalid staged file index", { key: "common.error.invalid" });
        digests[path] = digest;
      }
      result.staged_digests = digests;
    }
    if (source.excluded !== undefined) {
      if (!Array.isArray(source.excluded)) throw invalidInput("Invalid file exclusions", { key: "common.error.invalid" });
      result.excluded = [...new Set(source.excluded.map(relativePath))];
    }
    if (source.files !== undefined) {
      if (!Array.isArray(source.files)) throw invalidInput("Invalid file list", { key: "common.error.invalid" });
      const paths = new Set<string>();
      result.files = source.files.map((file: ImportFile) => {
        const path = relativePath(file?.path);
        if (paths.has(path) || !supportedContextFile(path, result.kind === "files")) throw invalidInput("Unsupported or duplicate file", { key: "workbench.context-onboarding.error.file-duplicate" });
        paths.add(path);
        if ((isContextDirectory(result.kind) || result.metadata) && !includedContextFiles(result).some(f => f.path === path)) throw invalidInput("File outside the preview selection", { key: "workbench.context-onboarding.error.outside-preview" });
        if (typeof file.reason === "string" && file.reason.length <= 600 && file.staged === undefined) return { path, failure: { code: "actions.source_unavailable", text_key: "workbench.context-onboarding.couldn-t-read-file" } };
        // Only a digest of this journey's staging names a file; its bytes came through the upload route, never in the selection.
        if (!isStagedDigest(file.staged)) throw invalidInput("Invalid staged file content", { key: "workbench.context-onboarding.error.select-again" });
        return { path, staged: file.staged };
      });
    }
    return result;
  });
}
export async function readContextSource(home: string, source: ContextSource, signal?: AbortSignal): Promise<{ name: string; locator: string; files: ImportFile[]; current?(): void }> {
  signal?.throwIfAborted();
  if (source.kind === "browser") {
    if (!source.text?.trim()) throw invalidInput("Missing pasted page text", { key: "workbench.context-onboarding.error.paste" });
    return {
      name: readWorkbenchText("workbench.context-onboarding.source.browser-name"),
      locator: "upload",
      files: [{
        path: readWorkbenchText("workbench.context-onboarding.source.browser-file"),
        bytes: Buffer.from(`# ${readWorkbenchText("workbench.context-onboarding.source.browser-heading")}\n\n${source.url ? `${readWorkbenchText("workbench.context-onboarding.source.browser-url", undefined, textArgs({ url: source.url }))}\n\n` : ""}${source.text}`),
      }],
    };
  }
  if (source.kind === "mail") return readOnboardingMail(home, source, signal);
  // Read through the round's project, as its AI: the service passes the reader its own client (`readOnboardingSessions`).
  if (source.kind === "sessions") throw invalidInput("External session reader unavailable", { key: "workbench.context-onboarding.error.session-access" });
  const derivedFiles = !source.files?.length && source.staged_digests && source.metadata
    ? includedContextFiles(source).flatMap(f => source.staged_digests?.[f.path] ? [{ path: f.path, staged: source.staged_digests[f.path]! }] : [])
    : undefined;
  const files = source.files?.length ? source.files : derivedFiles;
  if (!files?.length) throw invalidInput("No selected files to read", {
    key: isContextDirectory(source.kind) ? "workbench.context-onboarding.error.read-preview" : "workbench.context-onboarding.error.choose-files",
  });
  return { name: readWorkbenchText(source.kind === "chat" ? "workbench.context-onboarding.source.chat-name" : "workbench.context-onboarding.source.files-name"), locator: "upload", files };
}

/** A selected connection identifies its service. Without one, only a single connected account is unambiguous. */
export async function readOnboardingMail(home: string, source: ContextSource, outerSignal?: AbortSignal) {
  outerSignal?.throwIfAborted();
  const registry = await homeIntegrationRegistry(home);
  const mailboxes = registry.mailboxes();
  const serviceId = source.service_id?.trim();
  const eligible = mailboxes.filter(box => !serviceId || box.service_id === serviceId);
  if (!eligible.length) throw invalidInput("No matching mail service", { key: "workbench.context-onboarding.error.mail-unavailable" });
  const accounts = listConnectorConnectionViews(home).filter(row => supportsAccountSource(row) && row.state === "connected"
    && eligible.some(box => box.service_id === row.service_id));
  const selected = source.connection_id ? accounts.find(row => row.connection_id === source.connection_id)
    : accounts.length === 1 ? accounts[0] : undefined;
  if (!selected) {
    if (source.connection_id) throw invalidInput("Selected mailbox connection unavailable", { key: "workbench.context-onboarding.error.mail-reconnect" });
    if (!accounts.length && eligible.length === 1) throw invalidInput("Mailbox connection required", { key: "workbench.context-onboarding.error.mail-connect", args: { account: eligible[0]!.account_title, service: eligible[0]!.title } });
    throw invalidInput("Mailbox connection not selected", { key: "workbench.context-onboarding.error.mail-choice" });
  }
  const { connection_id: id, service_id } = selected;
  const box = eligible.find(item => item.service_id === service_id)!;
  const provider = registry.accountRead("recent_mail", box.integration_id);
  const revision = withConnectorConnections(home, store => store.require(id, service_id).updated_at, "required");
  const current = () => {
    outerSignal?.throwIfAborted();
    provider.current();
    const latest = withConnectorConnections(home, store => {
      const row = store.require(id, service_id);
      return store.state(row) === "connected" && row.updated_at === revision;
    }, "required");
    if (!latest) throw new ActionError("actions.conflict", "Mailbox connection changed", { text_key: "workbench.context-onboarding.error.mail-changed", text_args: { service: box.title } });
  };
  return withConnectorRequest(home, id, outerSignal, async signal => {
    const control = connectorAccountControl(home, id, { signal, current });
    const access = await resolveApiConnection(home, id, control, service_id);
    const days = source.days === 7 ? 7 : 30;
    try {
      const read = await withAccount(home, provider.service.declaration, { kind: "recent_mail", access }, provider.scope,
        control, call => provider.reader.read({ days }, call));
      const files: ImportFile[] = read.map(file => {
        const path = contextFilePath(file.path);
        if (typeof file.text === "string") return { path, bytes: Buffer.from(file.text) };
        const reasonRef = file.reason_ref ? tryOwnedTextRef(file.reason_ref, provider.service.textOwner) : null;
        if (!reasonRef && typeof file.reason !== "string") throw invalidInput("Invalid staged file content", { key: "workbench.context-onboarding.error.select-again" });
        const reason = typeof file.reason === "string" ? file.reason.trim() : "";
        return {
          path,
          ...(reasonRef ? { reason_ref: reasonRef } : reason ? { reason } : {}),
          failure: { code: "actions.source_unavailable", text_key: "workbench.context-onboarding.couldn-t-read-file" },
        };
      });
      current();
      return { name: `${box.title} · ${selected.account_label ?? selected.display_name}`, locator: "upload", files, current };
    } catch (error) {
      current();
      if (error instanceof ActionError) {
        if (error.code === "connector.plugin_requests.origin_refused") throw new ActionError("actions.forbidden", "Mailbox request origin refused", { text_key: "workbench.context-onboarding.error.mail-origin", text_args: { service: box.title } });
        if (error.code === "connector.plugin_requests.too_large") throw invalidInput("Mail response too large", { key: "workbench.context-onboarding.error.mail-large" });
        const status = error.details?.status;
        if (status === 401 || status === 403) throw new ActionError("actions.forbidden", "Mailbox read permission denied", { text_key: "workbench.context-onboarding.error.mail-permission", text_args: { service: box.title, account: box.account_title }, recovery: "reconnect" });
        if (typeof status === "number") throw new ActionError("actions.unavailable", `Mailbox returned HTTP ${status}`, { text_key: "workbench.context-onboarding.error.mail-read", text_args: { service: box.title, status } });
      }
      throw error;
    }
  });
}

/**
 * Existing work in other AI tools, brought into a project's onboarding round (batch 35 item 1, SRB-09). The round reads as the project's
 * AI: through the public `sessions.list@1` and `sessions.history.read@1`, by a caller that is not the person, so the project's AI read
 * permit decides (sessions-rebuild contract design §7.4). Only sessions filed to the project (confirmed or automatic) in tools the
 * person allowed are read; Onboarding keeps no reader, index or tool list of its own.
 */

/** The file name a session is read under; `sessionKeyOf` reads it back so adoption can keep one material per session. */
export const sessionFilePath = (session_key: string) => `sessions/${session_key}.md`;
export function sessionKeyOf(path: string): string | null {
  const match = /^sessions\/([^/]+)\.md$/u.exec(path);
  return match ? match[1]! : null;
}

const ROLE_KEYS: Record<ExternalSessionEntry["role"], string> = {
  you: "workbench.context-onboarding.sessions-md.role-you",
  tool: "workbench.context-onboarding.sessions-md.role-tool",
  tool_step: "workbench.context-onboarding.sessions-md.role-tool-step",
  note: "workbench.context-onboarding.sessions-md.role-note",
};

export type SessionPosition = Pick<ExternalSessionEntry, "role" | "at" | "position"> & { start: number; end: number };

function entryHeading(entry: ExternalSessionEntry): string {
  const stepStatus = entry.step
    ? readWorkbenchText(entry.step.status === "ok"
      ? "workbench.context-onboarding.sessions-md.step-ok"
      : entry.step.status === "failed"
        ? "workbench.context-onboarding.sessions-md.step-failed"
        : "workbench.context-onboarding.sessions-md.step-unknown")
    : "";
  const head = [
    readWorkbenchText(ROLE_KEYS[entry.role]),
    entry.step ? readWorkbenchText("workbench.context-onboarding.sessions-md.step-label", undefined, textArgs({ name: entry.step.name, status: stepStatus })) : "",
    entry.at ?? readWorkbenchText("workbench.context-onboarding.sessions-md.time-unknown"),
  ].filter(Boolean).join(" · ");
  return `### ${head}\n\n`;
}

/**
 * The round reads as the project's AI, so a long entry comes in parts (`part`); the file keeps it as the one entry it is, the parts
 * joined in order. One whose first or last parts were not read is marked as read only in part.
 */
function joinParts(entries: readonly ExternalSessionEntry[]): ExternalSessionEntry[] {
  const joined: Array<{ entry: ExternalSessionEntry; part?: NonNullable<ExternalSessionEntry["part"]> }> = [];
  for (const { part, ...entry } of entries) {
    const last = joined.at(-1);
    if (part && last?.part && last.part.of === part.of && last.part.index + 1 === part.index) {
      last.entry = { ...last.entry, text: last.entry.text + entry.text, truncated: last.entry.truncated || entry.truncated };
      last.part = part;
    } else if (part) {
      joined.push({ entry: { ...entry, position: part.of, truncated: entry.truncated || part.index !== 0 }, part });
    } else {
      joined.push({ entry });
    }
  }
  return joined.map(({ entry, part }) => (part && part.index !== part.count - 1 ? { ...entry, truncated: true } : entry));
}

/** What the material is called: the tool's own title (untrusted, and redacted for the AI), else the tool's name. */
const sessionTitle = (row: ExternalSessionRow | ExternalSessionRowSummary) => row.title?.trim() || readWorkbenchText("workbench.context-onboarding.sessions-md.title-fallback", undefined, textArgs({ tool: row.tool.display_name }));

function sessionMarkdown(row: ExternalSessionRow | ExternalSessionRowSummary, entries: readonly ExternalSessionEntry[], partial: boolean, older: boolean, positions?: SessionPosition[]): string {
  const title = sessionTitle(row);
  const meta = row.directory
    ? readWorkbenchText("workbench.context-onboarding.sessions-md.meta-with-dir", undefined, textArgs({ tool: row.tool.display_name, directory: row.directory, at: row.last_activity_at }))
    : readWorkbenchText("workbench.context-onboarding.sessions-md.meta", undefined, textArgs({ tool: row.tool.display_name, at: row.last_activity_at }));
  const lines = [
    `# ${title}`,
    "",
    meta,
    "",
    readWorkbenchText("workbench.context-onboarding.sessions-md.intro"),
    older ? `\n${readWorkbenchText("workbench.context-onboarding.sessions-md.older-omitted")}` : "",
    partial ? `\n${readWorkbenchText("workbench.context-onboarding.sessions-md.partial-read")}` : "",
  ];
  let markdown = lines.filter(line => line !== "").join("\n");
  for (const entry of entries) {
    markdown += "\n\n" + entryHeading(entry);
    const start = markdown.length;
    markdown += entry.text;
    positions?.push({ start, end: markdown.length, role: entry.role, at: entry.at, position: entry.position });
    if (entry.truncated) markdown += "\n\n" + readWorkbenchText("workbench.context-onboarding.sessions-md.entry-truncated");
  }
  return markdown + "\n";
}

/** Why the round cannot read the sessions, said to the person; undefined for a failure that is not a refusal. */
export function sessionReadRefusal(error: unknown, workbench = false): ContextFailure | undefined {
  if (!(error instanceof ActionError)) return undefined;
  if (error.code === "sessions.project_ai_read_off") return { code: error.code, text_key: "workbench.context-onboarding.error.session-permit" };
  if (error.code === "sessions.scope_changed" || error.code === "sessions.not_found") return { code: error.code,
    text_key: workbench ? "workbench.sessions.organize-changed" : "workbench.context-onboarding.error.session-changed" };
  if (error.code === "actions.dependency_missing" || error.code === "actions.forbidden") return { code: error.code, text_key: "workbench.context-onboarding.error.session-access" };
  return undefined;
}

async function projectSessions(client: BoundActionClient, signal?: AbortSignal) {
  const rows: (ExternalSessionRow | ExternalSessionRowSummary)[] = [];
  const listed = new Set<string>(), cursors = new Set<string>();
  let cursor: string | null = null;
  try {
    do {
      signal?.throwIfAborted();
      const page: ExternalSessionListOutput = await client.invoke(sessionsActions.list, { view: "project", limit: EXTERNAL_SESSION_LIST_MAX, ...(cursor ? { cursor } : {}) });
      signal?.throwIfAborted();
      for (const row of page.sessions) {
        if (listed.has(row.session_key)) continue;
        listed.add(row.session_key);
        rows.push(row);
      }
      cursor = page.next_cursor;
      if (cursor && cursors.has(cursor)) throw new ActionError("actions.output_invalid", "Repeated session list cursor", { text_key: "common.error.internal" });
      if (cursor) cursors.add(cursor);
    } while (cursor);
  } catch (error) {
    if (signal?.aborted) throw error;
    const refused = sessionReadRefusal(error);
    if (refused) return { refused };
    throw error;
  }
  if (!rows.length) return { refused: { code: "actions.missing", text_key: "workbench.context-onboarding.sessions-none" } };
  return rows;
}

interface SessionSelection {
  project_id: string;
  keys: readonly string[];
  beforeNextPage(): Promise<void>;
  stagePositions(positions: SessionPosition[]): Promise<StagedText>;
}

/**
 * Onboarding walks the project newest first. A workbench round reads only its exact selection, with metadata supplied by the same
 * authorized history page as the entries. Both paths stage identical files so adopting a transcript twice reuses its project version.
 */
export async function readOnboardingSessions(client: BoundActionClient, signal?: AbortSignal,
  stage?: (bytes: Buffer) => Promise<string>, selection?: SessionSelection): Promise<{ name: string; locator: string; files: ImportFile[]; titles: Record<string, string>; notice?: ContextFailure } | { refused: ContextFailure }> {
  const targets = selection?.keys ?? await projectSessions(client, signal);
  if ("refused" in targets) return targets;
  const files: ImportFile[] = [], titles: Record<string, string> = {};
  let notice: ContextFailure | undefined;
  for (const target of targets) {
    signal?.throwIfAborted();
    const session_key = typeof target === "string" ? target : target.session_key;
    let row = typeof target === "string" ? undefined : target;
    const path = sessionFilePath(session_key);
    const pages: (readonly ExternalSessionEntry[])[] = [];
    const visited = new Set<string>();
    let before: string | null = null, partial = false;
    try {
      do {
        signal?.throwIfAborted();
        // A fresh grant might allow the next page even though the previous grant was withdrawn between pages.
        if (selection && (before || files.length)) await selection.beforeNextPage();
        const page: ExternalSessionHistoryOutput = await client.invoke(sessionsActions.historyRead, { session_key, limit: EXTERNAL_SESSION_HISTORY_MAX, ...(before ? { from: { before } } : {}) });
        signal?.throwIfAborted();
        if (selection) {
          const filing = page.session?.attribution;
          if (page.session_key !== session_key || page.session?.session_key !== session_key ||
            (filing?.state !== "automatic" && filing?.state !== "confirmed") || filing.project.project_id !== selection.project_id) {
            throw sessionsErrors.scope_changed("History page does not belong to the selected session and project", { key: "workbench.sessions.organize-changed" });
          }
          row ??= page.session;
        }
        if (page.entries.length) pages.push(page.entries);
        partial = page.read_state === "partial";
        before = page.older_cursor;
        if (partial || !before) break;
        if (visited.has(before)) { partial = true; break; }
        visited.add(before);
      } while (before);
    } catch (error) {
      if (signal?.aborted) throw error;
      notice = sessionReadRefusal(error, !!selection) ?? (selection ? contextFailure(error) : undefined);
      partial = true;
      if (!pages.length) {
        files.push({ path, failure: notice ?? contextFailure(error) });
        if (notice) break;
        continue;
      }
    }
    if (pages.length && row) {
      // A journey stages each transcript as it arrives so the whole project's history need not fit in RAM.
      titles[path] = sessionTitle(row);
      const entries = joinParts(pages.reverse().flat());
      const positions = selection ? [] as SessionPosition[] : undefined;
      const bytes = Buffer.from(sessionMarkdown(row, entries, partial, Boolean(before), positions));
      const file: ImportFile = stage ? { path, staged: await stage(bytes) } : { path, bytes };
      if (selection && positions) {
        if (partial || entries.some(entry => entry.truncated)) notice ??= { code: "actions.source_unavailable", text_key: "workbench.sessions.organize-partial" };
        else file.session_positions = await selection.stagePositions(positions);
      }
      files.push(file);
    } else files.push({ path, failure: partial
      ? { code: "actions.source_unavailable", text_key: "workbench.context-onboarding.error.session-interrupted" }
      : { code: "actions.missing", text_key: "workbench.context-onboarding.error.session-empty" } });
    if (notice) break;
  }
  return { name: readWorkbenchText("workbench.context-onboarding.sessions-md.source-name"), locator: "sessions", files, titles, notice };
}
