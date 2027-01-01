import { join } from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { parseFilePath, parseWorkspaceFileSubjectId, workspaceFileSubjectId, WORKSPACE_FILE_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { MATERIALS_PROVIDER_ID } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { EXTERNAL_SESSION_SUBJECT_KIND, SESSIONS_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/sessions";
import { PRESENT, type Standing, type WaitedThing, workPartition } from "@molis-ai/molis-work-service-assistant";
import type { MolisWorkLocalHost } from "../project-host.js";
import { checkWorkspaceFile, workspaceFileMark } from "../workspace-files.js";

const noFile = () => new ActionError("actions.subject_unavailable", "No such file in the project's folders", { text_key: "workbench.materials-stage.outside" });
const pathIn = (said: string): string[] => { try { return parseFilePath(said.split("/")); } catch { throw noFile(); } };

/** What of this computer and of other AI tools the Assistant can wait for though no plugin lists it (120-4), and how each stands now. */
export function assistantWaitedThings(localHost: Pick<MolisWorkLocalHost, "assistantFileAccess" | "sessions">): readonly WaitedThing[] {
  return [{
    kind: WORKSPACE_FILE_SUBJECT_KIND,
    async stands(work, id, asked): Promise<Standing | undefined> {
      const { folders, authorizePath } = localHost.assistantFileAccess(workPartition(work)), listed = parseWorkspaceFileSubjectId(id), named = listed && folders.find(one => one.workspace_id === listed.workspace_id);
      // By the id a listing gave it, or by its path in the folder the round works in.
      const folder = named ?? (asked && folders.find(one => asked.folder === undefined ? one.default : one.workspace_id === asked.folder));
      if (!folder) throw noFile();
      if (folder.state === "missing") return undefined;
      const path = named ? listed!.path : pathIn(id), { workspace_id } = folder, query = { workspace_id, path };
      const thing = { subject: { plugin_uuid: MATERIALS_PROVIDER_ID, kind: WORKSPACE_FILE_SUBJECT_KIND, id: workspaceFileSubjectId(workspace_id, path) }, title: path.at(-1)! };
      // A default location that is not made yet has no files. What may not be read there is refused all the same.
      if (folder.state === "not_created") authorizePath(join(folder.canonical_path, ...path), workspace_id);
      const seen = folder.state === "not_created" ? { outcome: "missing" as const } : await workspaceFileMark(query, folders, { authorizePath });
      // What looks like the id of a folder that is not here is no path that will come to be.
      if (seen.outcome === "missing") { if (listed && !named) throw noFile(); return { ...thing, absent: true }; }
      if (seen.outcome !== "file") return undefined;
      return { ...thing, state: PRESENT, revision: seen.mark, changed_at: seen.changed_at,
        digest: async () => { const read = await checkWorkspaceFile(query, folders, true, { authorizePath }); return read.outcome === "file" ? read.fingerprint ?? undefined : undefined; } };
    },
  }, {
    kind: EXTERNAL_SESSION_SUBJECT_KIND, ends: ["stopped"], again: true,
    async stands(work, id) {
      const stands = await localHost.sessions?.service.follows.stands(id, workPartition(work));
      // How much was said is its version: that it stopped is no news while nothing more was.
      return stands && { subject: { plugin_uuid: SESSIONS_PROVIDER_ID, kind: EXTERNAL_SESSION_SUBJECT_KIND, id }, title: stands.title, state: stands.stopped ? "stopped" : "working", revision: String(stands.total) };
    },
  }];
}
