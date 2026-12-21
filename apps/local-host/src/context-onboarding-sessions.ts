import { Buffer } from "node:buffer";
import { ActionError, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  EXTERNAL_SESSION_HISTORY_MAX, EXTERNAL_SESSION_LIST_MAX, sessionsActions, sessionsErrors,
  type ExternalSessionEntry, type ExternalSessionHistoryOutput, type ExternalSessionListOutput, type ExternalSessionRow, type ExternalSessionRowSummary,
} from "@molis-ai/molis-work-contracts/services/sessions";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { contextFailure, type ContextFailure } from "./context-onboarding-errors.js";
import type { ImportFile } from "./context-onboarding-store.js";
import type { StagedText } from "./context-onboarding-staging.js";

/**
 * Existing work in other AI tools, brought into a project's onboarding round (batch 35 item 1, SRB-09). The round reads as the project's
 * AI: through the public `sessions.list@1` and `sessions.history.read@1`, by a caller that is not the person, so the project's AI read
 * permit decides (sessions-rebuild contract design §7.4). Only sessions filed to the project (confirmed or automatic) in tools the
 * person allowed are read; Onboarding keeps no reader, index or tool list of its own. Each session becomes one Markdown file in the
 * round, its entries in order with who said each and when, so the organizer can keep the person's words, the tool's replies and its
 * receipts apart and date what happened by the record, not by today.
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
