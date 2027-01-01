import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { parseFilePath, parseWorkspaceFileSubjectId, workspaceFileSubjectId, WORKSPACE_FILE_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { MATERIALS_PROVIDER_ID } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { EXTERNAL_SESSION_SUBJECT_KIND, SESSIONS_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/sessions";
import { type Standing, type WaitedThing, workPartition } from "@molis-ai/molis-work-service-assistant";
import type { MolisWorkLocalHost } from "../project-host.js";
import { sessionStands } from "../sessions-actions.js";

/** A mark that changes when the file does; nothing where the path leads out of the folder, or to what is no file. */
async function markOf(root: string, path: readonly string[]): Promise<string | "absent" | undefined> {
  const base = await realpath(root);
  let real: string;
  try { real = await realpath(join(base, ...path)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return "absent"; throw error; }
  const inside = relative(base, real);
  if (!inside || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) return undefined;
  // Not followed again: a path swapped for a link after it was resolved is not the file.
  const { size, mtimeNs, ino, ...seen } = await lstat(real, { bigint: true });
  return seen.isFile() ? `${size}:${mtimeNs}:${ino}` : undefined;
}

const pathIn = (said: string): string[] | undefined => { try { return parseFilePath(said.split("/")); } catch { return undefined; } };

/** What of this computer and of other AI tools the Assistant can wait for though no plugin lists it (120-4), and how each stands now. */
export function assistantWaitedThings(localHost: Pick<MolisWorkLocalHost, "assistantFolders" | "assistantDefaultFolder" | "sessions">): readonly WaitedThing[] {
  return [{
    kind: WORKSPACE_FILE_SUBJECT_KIND, title: "Project folder file", looked_after: true,
    async stands(work, id): Promise<Standing | undefined> {
      // By the id a listing gave it, or by its path in the folder the Assistant works in there.
      const project = workPartition(work), listed = parseWorkspaceFileSubjectId(id), named = listed && localHost.assistantFolders(project, listed.workspace_id)[0];
      const workspace_id = named ? listed.workspace_id : localHost.assistantDefaultFolder(project), folder = named ?? (workspace_id === undefined ? undefined : localHost.assistantFolders(project, workspace_id)[0]);
      const path = named ? listed.path : pathIn(id);
      if (workspace_id === undefined || !folder?.access || folder.canonical_path === undefined || !path) return undefined;
      const mark = await markOf(folder.canonical_path, path), thing = { subject: { plugin_uuid: MATERIALS_PROVIDER_ID, kind: WORKSPACE_FILE_SUBJECT_KIND, id: workspaceFileSubjectId(workspace_id, path) }, title: path.at(-1)! };
      return mark === undefined ? undefined : mark === "absent" ? { ...thing, absent: true } : { ...thing, state: "present", revision: mark };
    },
  }, {
    kind: EXTERNAL_SESSION_SUBJECT_KIND, title: "Session of another AI tool", until: ["stopped"], again: true,
    async stands(work, id) {
      const stands = await localHost.sessions?.service.follows.stands(id, workPartition(work));
      return stands && { subject: { plugin_uuid: SESSIONS_PROVIDER_ID, kind: EXTERNAL_SESSION_SUBJECT_KIND, id }, title: stands.title, ...sessionStands(stands) };
    },
  }];
}
