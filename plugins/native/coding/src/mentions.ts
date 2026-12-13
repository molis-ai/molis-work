import { symbolMentionNames } from "./symbol-mention.js";
import { isSkippedFolder } from "@molis-ai/molis-work-contracts/services/materials";
import { workspaceReadActions, type WorkspaceFileQuery, type WorkspaceFileResult, type WorkspaceSymbols } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { ActionError, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { MENTIONS_MARKER } from "./continuation.js";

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
  if (!context.services?.actions) throw new ActionError("actions.unredeemed", "宿主未提供系统动作调用入口");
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
export async function attachMentions(read: ReadFile, workspaceId: string, task: string, readSymbols: ReadSymbols): Promise<{ task: string; attached: string[] }> {
  const paths = mentionedPaths(task);
  if (!paths.length) return { task, attached: [] };
  const parts: string[] = [], attached: string[] = [];
  let budget = TOTAL;
  for (const mention of paths) {
    const [path, symbol] = mention.split("#") as [string, string | undefined];
    if (symbol) {
      const segments = path.split("/");
      const result = await readSymbols(segments).catch(() => ({ outcome: "unreadable" as const }));
      const definition = result.outcome === "symbols" && symbolMentionNames(result.symbols).find(item => item.token === symbol);
      if (!definition || result.outcome !== "symbols") {
        parts.push(`### ${mention}\nDefinition unavailable (${result.outcome === "symbols" ? "symbol not found" : result.outcome}).`);
        continue;
      }
      const file = await read({ workspace_id: workspaceId, path: segments, kind: "text" }).catch(() => null);
      if (file?.outcome !== "text" || file.fingerprint !== result.fingerprint) {
        parts.push(`### ${mention}\nThe file changed or could not be read. Read the current definition from the workspace.`);
        continue;
      }
      const { start, end } = definition.range;
      const lines = file.text.match(/[^\r\n]*(?:\r\n|\r|\n|$)/g)!;
      const selected = lines.slice(start.line, end.line + 1);
      selected[selected.length - 1] = selected.at(-1)!.slice(0, end.character);
      selected[0] = selected[0]!.slice(start.character);
      const full = selected.join("");
      const body = full.slice(0, Math.max(0, Math.min(PER_FILE, budget)));
      if (!body && full) { parts.push(`### ${mention}\nAttachment budget reached. Read the definition from the workspace.`); continue; }
      budget -= body.length; attached.push(mention);
      const fence = body.includes("```") ? "~~~~" : "```";
      parts.push(`### ${mention} (${path}, lines ${start.line + 1}–${end.line + 1})\n${fence}\n${body}\n${fence}`
        + (body.length < full.length ? `\n${full.length - body.length} characters omitted. Read the rest from ${path}.` : ""));
      continue;
    }
    const isBare = !path.includes(".") && !path.includes("/");
    const result = await read({ workspace_id: workspaceId, path: path.split("/").filter(Boolean), kind: "text" }).catch(() => ({ outcome: "missing" as const }));
    if (result.outcome !== "text") {
      const folder = await read({ workspace_id: workspaceId, path: path.split("/").filter(Boolean), kind: "directory" }).catch(() => null);
      if (folder?.outcome === "directory") {
        const names = folder.entries.map(entry => entry.name + (entry.kind === "directory" ? "/" : "")).sort((a, b) => Number(!a.endsWith("/")) - Number(!b.endsWith("/")) || a.localeCompare(b));
        const listing = names.slice(0, 200).join("\n") + (names.length > 200 || folder.truncated ? `\n…（还有更多，没有全部列出）` : "");
        budget -= listing.length; attached.push(path.replace(/\/?$/, "/"));
        parts.push(`### ${path.replace(/\/?$/, "/")}（目录，列出一层）\n\`\`\`\n${listing || "（空目录）"}\n\`\`\``);
        continue;
      }
      if (isBare) continue;
      const why = { missing: "工作区里没有这个文件", "too-large": "文件太大，没有附上", binary: "不是文本文件", denied: "不在授权的工作区内", unsupported: "不能作为文本读取", bytes: "不能作为文本读取", changed: "读取时文件正在变化", directory: "这是目录，不是文件" }[result.outcome] ?? "读取失败";
      parts.push(`### ${path}\n（没有附上：${why}。需要时请用读取工具查看。）`);
      continue;
    }
    const room = Math.min(PER_FILE, budget);
    if (room <= 0) { parts.push(`### ${path}\n（没有附上：这一轮附带的文件已达上限。需要时请用读取工具查看。）`); continue; }
    const cut = result.text.length > room, body = cut ? result.text.slice(0, result.text.lastIndexOf("\n", room) > 0 ? result.text.lastIndexOf("\n", room) : room) : result.text;
    budget -= body.length; attached.push(path);
    const fence = body.includes("```") ? "~~~~" : "```";
    parts.push(`### ${path}${cut ? `（只附了前 ${body.split("\n").length} 行，共 ${result.text.split("\n").length} 行；其余请用读取工具查看）` : ""}\n${fence}\n${body}\n${fence}`);
  }
  if (!parts.length) return { task, attached: [] };
  return { task: task + MENTIONS_MARKER + "以下是你在任务里用 @ 提到的文件、目录和定义，在发送这一刻的内容（只读；之后的改动以工作区为准）。\n\n" + parts.join("\n\n"), attached };
}

