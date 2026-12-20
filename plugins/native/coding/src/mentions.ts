import { isSkippedFolder } from "@molis-ai/molis-work-contracts/services/materials";
import { parseFilePath, workspaceFileSubjectId, workspaceFolderRevision, workspaceReadActions, WORKSPACE_FILE_SUBJECT_KIND, WORKSPACE_FOLDER_SUBJECT_KIND,
  type WorkspaceFileQuery, type WorkspaceFileResult } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { ActionError, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";

/**
 * Naming files, folders and definitions with @, as in Claude Code or Cursor. The picker lists the workspace's files and folders, read
 * through the Host's read-only workspace file action; choosing one takes its exact reference (`workspacePick`), which goes with the
 * round as one of the person's picks, read by the platform when the round starts. Nothing is written, and nothing is read back from
 * the words the person typed.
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
// R8 autocomplete scan guard: stops breadth-first traversal at physical picker limits and returns `truncated: true` instead of rejecting.
const FILE_LIMIT = 4_000, DIRECTORY_LIMIT = 400, DEPTH_LIMIT = 10;

/** One entry of the workspace a picker offers: a file or a folder, by its path in the workspace (segments joined with "/"). */
export interface WorkspaceEntry { path: string; kind: "file" | "folder" }

/**
 * Every file and folder under the workspace a picker should offer, breadth first, without dependency or build folders, shallow
 * paths first. A folder can be named as a whole, as in Claude Code; it is an entry of its own kind, never a path with a "/" after it.
 */
export async function workspaceFileIndex(read: ReadFile, workspaceId: string): Promise<{ entries: WorkspaceEntry[]; truncated: boolean }> {
  const entries: WorkspaceEntry[] = [], queue: string[][] = [[]];
  let reads = 0, files = 0, truncated = false;
  while (queue.length) {
    const path = queue.shift()!;
    if (++reads > DIRECTORY_LIMIT) { truncated = true; break; }
    const result = await read({ workspace_id: workspaceId, path, kind: "directory" });
    if (result.outcome !== "directory") continue;
    if (result.truncated) truncated = true;
    for (const entry of result.entries) {
      if (entry.kind === "directory") { if (!isSkippedFolder(entry.name, "mentions") && entry.path.length < DEPTH_LIMIT) { queue.push([...entry.path]); entries.push({ path: entry.path.join("/"), kind: "folder" }); } }
      else if (entry.kind === "file") { entries.push({ path: entry.path.join("/"), kind: "file" }); if (++files >= FILE_LIMIT) { truncated = true; queue.length = 0; break; } }
    }
  }
  const depth = (entry: WorkspaceEntry) => entry.path.split("/").length;
  return { entries: entries.sort((a, b) => depth(a) - depth(b) || a.path.localeCompare(b.path)), truncated };
}

/**
 * A file or folder the person chose with @, as its exact reference: a file pinned to the sha256 of its text as read now (`size:<bytes>`
 * when the Host cannot read it as one text), a folder to the sha256 of its one-level listing (`workspaceFolderRevision`). The round
 * reads its latest revision when it starts (`read-latest`), so the pin only says what was seen. One that is gone, not readable as text
 * or not a folder is refused here, so the composer says so and puts nothing in.
 */
export async function workspacePick(read: ReadFile, workspaceId: string, path: readonly string[], kind: "file" | "folder"): Promise<{ ref: MaterialRef }> {
  const segments = parseFilePath(path), id = workspaceFileSubjectId(workspaceId, segments);
  if (kind === "folder") {
    const listing = await read({ workspace_id: workspaceId, path: segments, kind: "directory" });
    if (listing.outcome !== "directory") throw new ActionError("actions.subject_unavailable", "Folder is not readable", { text_key: "coding.palette.folder-unreadable" });
    return { ref: { subject: { kind: WORKSPACE_FOLDER_SUBJECT_KIND, id }, pin: { mode: "current", read_revision: await workspaceFolderRevision(listing.entries) } } };
  }
  const file = await read({ workspace_id: workspaceId, path: segments, kind: "text" });
  const revision = file.outcome === "text" ? file.fingerprint : file.outcome === "too-large" ? `size:${file.bytes}` : null;
  if (!revision) throw new ActionError(file.outcome === "missing" ? "actions.subject_unavailable" : "actions.subject_incompatible", "File is not readable as text",
    { text_key: "coding.palette.unreadable" });
  return { ref: { subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id }, pin: { mode: "current", read_revision: revision } } };
}
