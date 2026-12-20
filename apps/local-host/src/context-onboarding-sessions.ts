import { Buffer } from "node:buffer";
import { ActionError, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  EXTERNAL_SESSION_HISTORY_MAX, EXTERNAL_SESSION_LIST_MAX, sessionsActions,
  type ExternalSessionEntry, type ExternalSessionHistoryOutput, type ExternalSessionListOutput, type ExternalSessionRow, type ExternalSessionRowSummary,
} from "@molis-ai/molis-work-contracts/services/sessions";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readWorkbenchText } from "./ui-error-words.js";
import { contextFailure, type ContextFailure } from "./context-onboarding-errors.js";
import type { ImportFile } from "./context-onboarding-store.js";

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

function entryText(entry: ExternalSessionEntry): string {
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
  return `### ${head}\n\n${entry.text}${entry.truncated ? `\n\n${readWorkbenchText("workbench.context-onboarding.sessions-md.entry-truncated")}` : ""}`;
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

function sessionMarkdown(row: ExternalSessionRow | ExternalSessionRowSummary, entries: readonly ExternalSessionEntry[], partial: boolean, older: boolean): string {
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
  return lines.filter(line => line !== "").join("\n") + "\n\n" + entries.map(entryText).join("\n\n") + "\n";
}

/** Why the round cannot read the sessions, said to the person; undefined for a failure that is not a refusal. */
export function sessionReadRefusal(error: unknown): ContextFailure | undefined {
  if (!(error instanceof ActionError)) return undefined;
  if (error.code === "sessions.project_ai_read_off") return { code: error.code, text_key: "workbench.context-onboarding.error.session-permit" };
  if (error.code === "sessions.scope_changed" || error.code === "sessions.not_found") return { code: error.code, text_key: "workbench.context-onboarding.error.session-changed" };
  if (error.code === "actions.dependency_missing" || error.code === "actions.forbidden") return { code: error.code, text_key: "workbench.context-onboarding.error.session-access" };
  return undefined;
}

/**
 * The project's sessions as this round's files, newest first; one that cannot be read is skipped with its reason. When none can be read
 * (the permit is off, nothing is filed to the project) the answer is why, for the round to say; the round's other sources still go on.
 */
export async function readOnboardingSessions(client: BoundActionClient, signal?: AbortSignal,
  stage?: (bytes: Buffer) => Promise<string>): Promise<{ name: string; locator: string; files: ImportFile[]; titles: Record<string, string>; notice?: ContextFailure } | { refused: ContextFailure }> {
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
  const files: ImportFile[] = [], titles: Record<string, string> = {};
  let notice: ContextFailure | undefined;
  for (const row of rows) {
    signal?.throwIfAborted();
    const path = sessionFilePath(row.session_key);
    titles[path] = sessionTitle(row);
    const pages: (readonly ExternalSessionEntry[])[] = [];
    const visited = new Set<string>();
    let before: string | null = null, partial = false;
    try {
      do {
        signal?.throwIfAborted();
        const page: ExternalSessionHistoryOutput = await client.invoke(sessionsActions.historyRead, { session_key: row.session_key, limit: EXTERNAL_SESSION_HISTORY_MAX, ...(before ? { from: { before } } : {}) });
        signal?.throwIfAborted();
        if (page.entries.length) pages.push(page.entries);
        partial = page.read_state === "partial";
        before = page.older_cursor;
        if (partial || !before) break;
        if (visited.has(before)) { partial = true; break; }
        visited.add(before);
      } while (before);
    } catch (error) {
      if (signal?.aborted) throw error;
      notice = sessionReadRefusal(error);
      partial = true;
      if (!pages.length) {
        files.push({ path, failure: notice ?? contextFailure(error) });
        if (notice) break;
        continue;
      }
    }
    if (pages.length) {
      // A journey stages each transcript as it arrives so the whole project's history need not fit in RAM.
      const bytes = Buffer.from(sessionMarkdown(row, joinParts(pages.reverse().flat()), partial, Boolean(before)));
      files.push(stage ? { path, staged: await stage(bytes) } : { path, bytes });
    } else files.push({ path, failure: partial
      ? { code: "actions.source_unavailable", text_key: "workbench.context-onboarding.error.session-interrupted" }
      : { code: "actions.missing", text_key: "workbench.context-onboarding.error.session-empty" } });
    if (notice) break;
  }
  return { name: readWorkbenchText("workbench.context-onboarding.sessions-md.source-name"), locator: "sessions", files, titles, notice };
}
