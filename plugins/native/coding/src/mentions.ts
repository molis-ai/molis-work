import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { joinMaterialText, type MaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { codingData, taskFields, type CodingTask } from "./model-data.js";
import { symbolMentionNames } from "./symbol-mention.js";
import { isSkippedFolder } from "@molis-ai/molis-work-contracts/services/materials";
import { workspaceReadActions, type WorkspaceFileQuery, type WorkspaceFileResult, type WorkspaceSymbols } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { ActionError, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";

/**
 * Naming files with @, as in Claude Code or Cursor. The picker lists the workspace's files; when the round starts,
 * each file named with @ is read through the Host's read-only workspace file action and attached after the person's words,
 * labelled as its content at the moment of sending. Nothing is written, and a file that cannot be read says why.
 */

type ReadFile = (query: WorkspaceFileQuery) => Promise<WorkspaceFileResult>;
/** A file or folder of the linked workspace, through the Host's one read action, holding `workspace:read`. */
export const workspaceFileReader = (
  context: PluginStartContext,
  control?: Pick<ActionExecutionContext, "signal" | "beforeEffect" | "assert_authority_current">,
): ReadFile => async query => {
  if (!context.services?.actions) throw new ActionError("actions.unredeemed", "Action service is missing", { text_key: "common.error.unavailable" });
  control?.signal?.throwIfAborted();
  return context.services.actions.invoke(workspaceReadActions.file, query, control);
};
const FILE_LIMIT = 4_000, DIRECTORY_LIMIT = 400, DEPTH_LIMIT = 10;
const PER_FILE = 24_000, TOTAL = 60_000;

/**
 * Every file under the workspace a picker should offer, breadth first, without dependency or build folders. Folders
 * are offered too, written with a trailing "/", so a whole folder can be named with @ as in Claude Code.
 */
export async function workspaceFileIndex(read: ReadFile, workspaceId: string): Promise<{ files: string[]; truncated: boolean }> {
  const files: string[] = [], folders: string[] = [], queue: string[][] = [[]];
  let reads = 0, truncated = false;
  while (queue.length) {
    const path = queue.shift()!;
    if (++reads > DIRECTORY_LIMIT) { truncated = true; break; }
    const result = await read({ workspace_id: workspaceId, path, kind: "directory" });
    if (result.outcome !== "directory") continue;
    if (result.truncated) truncated = true;
    for (const entry of result.entries) {
      if (entry.kind === "directory") { if (!isSkippedFolder(entry.name, "mentions") && entry.path.length < DEPTH_LIMIT) { queue.push([...entry.path]); folders.push(entry.path.join("/") + "/"); } }
      else if (entry.kind === "file") { files.push(entry.path.join("/")); if (files.length >= FILE_LIMIT) { truncated = true; queue.length = 0; break; } }
    }
  }
  const depth = (path: string) => path.replace(/\/$/, "").split("/").length;
  return { files: [...files, ...folders].sort((a, b) => depth(a) - depth(b) || a.localeCompare(b)), truncated };
}

/**
 * Paths named with @ at the start of a word: "@src/a.ts" or "@README.md", never an email address. A symbol in a file
 * is named "@src/a.ts#currentStreak", as Cursor lets you pick a symbol: only its definition is attached.
 */
export function mentionedPaths(task: string): string[] {
  // R8: the composer’s @path#symbol syntax (F4), including encoded names and duplicate positions.
  const found = [...task.matchAll(/(^|\s)@("(?:[^"\\]|\\.)+"|[\p{L}\p{M}\p{N}_.\-/]*[\p{L}\p{M}\p{N}_-])(#(?:[\p{L}\p{M}\p{N}_$-]|%[\da-fA-F]{2})+(?::\d+:\d+)?)?/gu)]
    .flatMap(match => {
      let path = match[2]!;
      if (path.startsWith('"')) {
        try { path = JSON.parse(path); } catch { return []; }
      }
      return [path.replace(/^\.\//, "") + (match[3] ?? "")];
    }).filter(path => !path.split("#")[0]!.split("/").includes(".."));
  // Every file named is tried: past the round's budget a file is named as not attached, never silently left out.
  return [...new Set(found)];
}

type ReadSymbols = (path: readonly string[]) => Promise<WorkspaceSymbols>;

/**
 * The task with each mentioned file's content attached, as it is now. Only readable text is attached. A mentioned
 * folder attaches its listing (one level, sub-folders marked with "/"), which is what the model needs to go on reading.
 */
export async function attachMentions(read: ReadFile, workspaceId: string, task: string | MaterialText, readSymbols: ReadSymbols,
  request?: string, signal?: AbortSignal): Promise<CodingTask & { attached: string[] }> {
  const base = typeof task === "string" ? { text: task } : task;
  // Only the original request can name a file. The data following it may contain other people's @references.
  const paths = mentionedPaths(request ?? base.text.slice(0, base.material_notice_offsets?.[0]));
  if (!paths.length) return { ...taskFields(base), attached: [] };
  const parts: object[] = [], attached: string[] = [];
  let budget = TOTAL;
  for (const mention of paths) {
    signal?.throwIfAborted();
    const [path, symbol] = mention.split("#") as [string, string | undefined];
    if (symbol) {
      const segments = path.split("/");
      const result = await readSymbols(segments).catch(() => ({ outcome: "unreadable" as const }));
      const definition = result.outcome === "symbols" && symbolMentionNames(result.symbols).find(item => item.token === symbol);
      if (!definition || result.outcome !== "symbols") {
        parts.push({ mention, unavailable: result.outcome === "symbols" ? "missing_symbol" : result.outcome });
        continue;
      }
      signal?.throwIfAborted();
      const file = await read({ workspace_id: workspaceId, path: segments, kind: "text" }).catch(() => null);
      if (file?.outcome !== "text" || file.fingerprint !== result.fingerprint) {
        parts.push({ mention, unavailable: file?.outcome === "text" ? "changed" : "unreadable" });
        continue;
      }
      const { start, end } = definition.range;
      const lines = file.text.match(/[^\r\n]*(?:\r\n|\r|\n|$)/g)!;
      const selected = lines.slice(start.line, end.line + 1);
      selected[selected.length - 1] = selected.at(-1)!.slice(0, end.character);
      selected[0] = selected[0]!.slice(start.character);
      const full = selected.join("");
      const body = cutHead(full, Math.max(0, Math.min(PER_FILE, budget)));
      if (!body && full) { parts.push({ mention, unavailable: "budget" }); continue; }
      budget -= body.length; attached.push(mention);
      parts.push({ mention, path, start_line: start.line + 1, end_line: end.line + 1, text: body, omitted: full.length - body.length });
      continue;
    }
    const isBare = !path.includes(".") && !path.includes("/");
    const result = await read({ workspace_id: workspaceId, path: path.split("/").filter(Boolean), kind: "text" }).catch(() => ({ outcome: "missing" as const }));
    if (result.outcome !== "text") {
      signal?.throwIfAborted();
      const folder = await read({ workspace_id: workspaceId, path: path.split("/").filter(Boolean), kind: "directory" }).catch(() => null);
      if (folder?.outcome === "directory") {
        const names = folder.entries.map(entry => entry.name + (entry.kind === "directory" ? "/" : "")).sort((a, b) => Number(!a.endsWith("/")) - Number(!b.endsWith("/")) || a.localeCompare(b));
        const entries = names.slice(0, 200);
        const directory = path.replace(/\/?$/, "/");
        budget -= entries.join("\n").length;
        attached.push(directory);
        parts.push({ directory, entries, truncated: names.length > entries.length || folder.truncated });
        continue;
      }
      if (isBare) continue;
      parts.push({ path, unavailable: result.outcome });
      continue;
    }
    const room = Math.min(PER_FILE, budget);
    if (room <= 0) { parts.push({ path, unavailable: "budget" }); continue; }
    const lineEnd = result.text.length > room ? result.text.lastIndexOf("\n", room) : -1;
    const body = cutHead(result.text, lineEnd > 0 ? lineEnd : room);
    budget -= body.length; attached.push(path);
    parts.push({ path, text: body, omitted: result.text.length - body.length, total_lines: result.text.split("\n").length });
  }
  signal?.throwIfAborted();
  if (!parts.length) return { ...taskFields(base), attached: [] };
  return { ...taskFields(joinMaterialText(base, "\n\n", codingData("workspace_mentions", parts))), attached };
}
