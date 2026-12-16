import { isSkippedFolder } from "@molis-ai/molis-work-contracts/services/materials";
import { retainActionAuthority, type ActionReference, type ActionSubject, type ActionSubjectContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { projectDirectoryActions, projectDirectoryErrors, type ProjectDirectories } from "@molis-ai/molis-work-contracts/modules/projects";
import { KNOWLEDGE_PROVIDER_ID, type KnowledgeGlobRequest, type KnowledgeGlobResponse } from "@molis-ai/molis-work-contracts/services/knowledge";
import {
  parseWorkspaceFileSubjectId,
  resolveWorkspaceFileSubject,
  workspaceFileSubjectId,
  workspaceReadActions,
  WORKSPACE_FILE_SUBJECT_KIND,
  type WorkspaceFileResult,
} from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { failureReason, knowledgeErrors, reasonOf } from "./errors.js";
import { pathPattern } from "./glob.js";
import type { KnowledgeAccess } from "./index.js";

type Origin = { capability_id: string };

const NOT_TEXT = {
  "too-large": "workbench.knowledge.error.file-too-large",
  binary: "workbench.knowledge.error.binary",
  unsupported: "workbench.knowledge.error.not-text",
  missing: "workbench.native-files.file-no-longer-exists",
  denied: "workbench.knowledge.error.path-denied",
  changed: "workbench.knowledge.error.changed",
  directory: "workbench.knowledge.error.not-text",
  bytes: "workbench.knowledge.error.not-text",
} as const satisfies Record<Exclude<WorkspaceFileResult["outcome"], "text">, string>;

/**
 * The project's linked folders, read for project knowledge (spec §7, K0b) only through the Host's one workspace read action and
 * always with the caller's own authority: a caller without the grant to read the folder gets nothing from here.
 */
export class KnowledgeWorkspace {
  /** Files whose path matches the pattern, walking only folders that could hold a match; bounded in files and folders listed. */
  async glob(access: KnowledgeAccess, input: KnowledgeGlobRequest, origin: Origin): Promise<KnowledgeGlobResponse> {
    const pattern = pathPattern(input.pattern);
    if (!pattern) throw knowledgeErrors.invalid("Invalid workspace glob", { key: "workbench.knowledge.error.relative-path" });
    const limit = input.limit ?? Infinity;
    const { invoke, folders } = await this.reader(access, origin, input.workspace_id);
    const result: KnowledgeGlobResponse = { files: [], more: pattern.more, unread: [] };
    for (const folder of folders) {
      const queue: string[][] = pattern.starts.map(start => [...start]);
      while (queue.length) {
        (access.workspace ?? access.caller).signal?.throwIfAborted();
        access.caller.signal?.throwIfAborted();
        const path = queue.shift()!;
        if (result.files.length >= limit) { result.more = true; break; }
        const read = await invoke({ workspace_id: folder.workspace_id, path, kind: "directory" }).catch((error: unknown) => {
          (access.workspace ?? access.caller).signal?.throwIfAborted();
          access.caller.signal?.throwIfAborted();
          if (error instanceof Error && error.name === "AbortError") throw error;
          return { outcome: "error" as const, error };
        });
        if (read.outcome !== "directory") {
          // A starting folder the pattern names but the project does not have is simply not there.
          if (read.outcome !== "missing") result.unread.push({ workspace_id: folder.workspace_id, path: path.join("/"), reason: "error" in read ? reasonOf(read.error) : failureReason({
            code: "knowledge.unreadable", text_key: read.outcome === "text" ? "workbench.knowledge.error.unreadable" : NOT_TEXT[read.outcome],
          }) });
          continue;
        }
        result.more ||= read.truncated;
        for (const entry of read.entries) {
          if (entry.kind === "directory") {
            const hidden = isSkippedFolder(entry.name, "workspace");
            if ((!hidden || pattern.names(entry.name)) && pattern.mayContain(entry.path)) queue.push([...entry.path]);
          } else if (entry.kind === "file" && pattern.matches(entry.path)) {
            if (result.files.length >= limit) { result.more = true; break; }
            result.files.push({ subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: workspaceFileSubjectId(folder.workspace_id, entry.path) },
              workspace_id: folder.workspace_id, workspace_name: folder.display_name, path: entry.path.join("/") });
          }
        }
      }
    }
    return result;
  }

  /** A workspace file as the piece `knowledge.read`, `outline` and `grep` read: its text now, with the fingerprint as its revision. */
  async file(access: KnowledgeAccess, subject: ActionSubject, origin: Origin): Promise<ActionSubjectContext> {
    const named = parseWorkspaceFileSubjectId(subject.id);
    if (!named) throw knowledgeErrors.invalid("Invalid workspace file reference", { key: "common.error.invalid" });
    const { invoke, folders } = await this.reader(access, origin, named, subject);
    // Read from this device's folder for the id; the reference, and the subject handed back, keep the id they were written with.
    const read = await invoke({ workspace_id: folders[0]!.workspace_id, path: named.path, kind: "text" });
    if (read.outcome !== "text") throw knowledgeErrors.unreadable(`Workspace text read returned ${read.outcome}`, { key: NOT_TEXT[read.outcome] });
    return { subject, revision: read.fingerprint, title: named.path.join("/"), content: read.text, truncated: false, next_cursor: null };
  }

  /**
   * The workspace read action and the project's folders, as this caller may reach them now. The grant comes first: a caller without it
   * learns nothing about the folders. A file names its folder by id: one of the project's own, or another device's that a folder here
   * was named for (`resolveWorkspaceFileSubject`); an id that is neither is `projects.directory_unmapped`, so the caller can say why.
   */
  private async reader(access: KnowledgeAccess, origin: Origin, target: string | { workspace_id: string; path: string[] } | undefined, subject?: ActionSubject) {
    const caller = retainActionAuthority(access.workspace ?? access.caller, { ...origin, provider_id: KNOWLEDGE_PROVIDER_ID });
    const views = await access.client.discover(caller);
    const files = available(views, workspaceReadActions.file), get = available(views, projectDirectoryActions.get);
    if (!files || !get) throw knowledgeErrors.unreadable("Workspace file read not authorized", { key: "workbench.knowledge.error.workspace-denied" });
    const directories = await access.client.invoke(caller, get, {}) as ProjectDirectories;
    const usable = directories.directories.filter(item => item.state === "ok" && item.realpath_verified);
    let workspaceId = typeof target === "string" ? target : undefined;
    if (typeof target === "object") {
      const resolved = resolveWorkspaceFileSubject(subject!, directories);
      if (!resolved) throw projectDirectoryErrors.directory_unmapped("Workspace has no mapping on this device", { key: "workbench.knowledge.error.directory-unmapped" }, { source_workspace_id: target.workspace_id, path: target.path });
      workspaceId = resolved.workspace_id;
    }
    const folders = workspaceId === undefined ? usable : usable.filter(item => item.workspace_id === workspaceId);
    if (!folders.length) throw knowledgeErrors.unreadable("No matching workspace directory", {
      key: workspaceId === undefined ? "workbench.knowledge.error.directory-required" : "workbench.knowledge.error.directory-detached",
    });
    return { folders, invoke: (input: { workspace_id: string; path: readonly string[]; kind: "directory" | "text" }) => access.client.invoke(caller, files, input) as Promise<WorkspaceFileResult> };
  }
}

function available(views: readonly ActionView[], definition: { capability_id: string }): ActionReference & { provider_id: string } | null {
  const view = views.find(item => item.capability_id === definition.capability_id && item.availability.available);
  return view ? { capability_id: view.capability_id, provider_id: view.provider.provider_id } : null;
}
