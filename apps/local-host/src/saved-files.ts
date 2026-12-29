import { isUsableVersion } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { importedFileOf, isLibraryKeptVersion } from "@molis-ai/molis-work-module-artifacts";
import type { SavedFileRequest, SavedFiles } from "@molis-ai/molis-work-service-connectors";
import type { ProjectVersionStores } from "./project-version-stores.js";
import { pinnedFile } from "./system-materials-actions.js";
import { libraryBodyJsonNow, openLibraryOriginal } from "./version-bodies.js";

/** The saved files a delivery to an outside service may carry, read from the caller's open project under that caller's own rights (C-11). */
export function projectSavedFiles(home: string, stores: (projectId: string) => ProjectVersionStores | undefined,
  permissions: () => Pick<UnifiedPermissionService, "check"> | undefined): SavedFiles {
  const versionOf = ({ project_id, reference, snapshot }: SavedFileRequest) => {
    const store = stores(project_id);
    const saved = snapshot ? undefined : store?.artifacts.query.getArtifactVersion(project_id, reference);
    const record = snapshot ? store?.processItems.query.getArtifactVersion(project_id, reference) : saved;
    return record && record.project_id === project_id ? { record, saved } : undefined;
  };
  return (caller: ActionCallContext, request: SavedFileRequest) => {
    const version = versionOf(request);
    if (!version) return undefined;
    const { record, saved } = version;
    const { content, selection } = pinnedFile(caller, record, request.workspace_file, request.snapshot);
    const current = () => {
      const now = versionOf(request)?.record;
      return now?.content_digest === record.content_digest && isUsableVersion(now);
    };
    if (selection) return undefined;
    if (content) return { name: content.path.at(-1)!, data: Buffer.from(content.text), current };
    if (request.workspace_file !== null || saved?.origin.kind !== "imported" || saved.availability !== "available") return undefined;
    // The body is in the row, or one the 成果库 keeps itself (batch 111-3b), read at once for the card the person reviews.
    const reader = { homeDirectory: home, permissions }, kept = isLibraryKeptVersion(saved);
    const file = importedFileOf(kept ? { ...saved, payload: libraryBodyJsonNow(reader, caller, saved) as typeof saved.payload } : saved);
    if (!file) return undefined;
    const { filename, mime, stored } = file;
    if (!stored) return { name: filename, data: file.bytes, current };
    // Only a body the 成果库 keeps itself names an original kept beside it.
    if (!kept) return undefined;
    return { name: filename, bytes: stored.size_bytes, sha256: stored.sha256, current,
      async read(signal: AbortSignal) {
        // The asset is checked to be the original the body names before it is opened, and its bytes against that digest as they are read.
        return Buffer.from(await openLibraryOriginal(reader, { ...caller, signal }, saved, { mime, ...stored }).bytes());
      } };
  };
}
