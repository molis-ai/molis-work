import { lstat, readdir } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname, join } from "node:path";
import type { WebPartitionStorageUse, WebPluginStorageUse, WebStorageUse } from "@molis-ai/molis-work-app-workbench";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { isPluginUuid, PLUGIN_LIBRARIES_DIRECTORY, pluginLibraryPath } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { artifactOriginalsDirectory } from "@molis-ai/molis-work-module-artifacts";
import { partitionRoot, projectOutputDirectoryPath } from "@molis-ai/molis-work-module-projects";
import { ASSET_BLOBS_DIRECTORY, ASSET_STAGING_DIRECTORY, openAssetBlobStore, OWNER_FILES_DIRECTORY, ownerFilesBase } from "@molis-ai/molis-work-storage";
import { authorizationSettingsControl } from "./authorization-settings-control.js";
import { attachmentFilesByOwner } from "./material-attachments.js";
import { bytesIn } from "./path-bytes.js";
import { isPersonalSpace } from "./personal-space.js";
import { keptPluginDeclarations } from "./plugin-directory.js";
import { ACCOUNT_SPACES_DIRECTORY, resolveConfiguredHome, TEAM_REPLICAS_DIRECTORY } from "./product-home.js";
import type { MolisWorkLocalHost } from "./project-host.js";
import { projectSyncCatalog } from "./project-sync-catalog.js";
import { pluginDisplayName } from "./ui-text-provider.js";
import { requestAbortSignal, sendLocalWebJson, sendLocalWebRefusal } from "./web-http.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";

/** A library and what SQLite keeps beside it while it is open or after a crash. */
const LIBRARY_FILES = ["", "-wal", "-shm", "-journal"] as const;

/**
 * Whether the Home has something at a path under it. Every level on the way has to be a real folder and the last one what is expected there;
 * a link or anything else in its place throws, so nothing outside the Home is measured as if it were in it (C-03).
 */
async function isThere(home: string, path: string, kind: "folder" | "file"): Promise<boolean> {
  if (path === home) return true;
  if (!await isThere(home, dirname(path), "folder")) return false;
  const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (info && !(kind === "folder" ? info.isDirectory() : info.isFile())) throw new Error(`Not a ${kind}`);
  return info !== null;
}

/**
 * What each partition and each plugin in it takes on disk. Only `home/home.db` is asked; every other size comes from the file system, so no
 * partition library is opened and no project wakes up. `home` is the Home's real path.
 */
export async function measureStorageUse(home: string, partitions: ReturnType<typeof projectSyncCatalog>, signal?: AbortSignal): Promise<WebStorageUse> {
  const fixed = openAssetBlobStore(home).bytesByOwner(), attached = attachmentFilesByOwner(home), declarationOf = keptPluginDeclarations(home);
  const fixedBytes = (rows: typeof fixed) => rows.reduce((total, row) => total + row.bytes, 0);
  // Fixed versions are counted from their rows, which say whose they are. A signed-out Home also holds the signed-in accounts' own Homes.
  const counted = new Set([ASSET_BLOBS_DIRECTORY, ACCOUNT_SPACES_DIRECTORY, TEAM_REPLICAS_DIRECTORY].map(name => join(home, name)));
  /** What the paths take without what was counted before; from here on they are counted, so every file is in exactly one number. */
  const measure = async (kind: "folder" | "file", paths: readonly string[]): Promise<number | null> => {
    try {
      let total = 0;
      for (const path of paths) if (await isThere(home, path, kind)) total += await bytesIn(path, { signal, except: counted });
      return total;
    } catch {
      signal?.throwIfAborted();
      return null;
    } finally {
      for (const path of paths) counted.add(path);
    }
  };
  const sum = (one: number | null, other: number | null) => one === null || other === null ? null : one + other;
  const namesIn = async (folder: string): Promise<string[] | null> => {
    try { return await isThere(home, folder, "folder") ? await readdir(folder) : []; } catch { return null; }
  };

  const measured: WebPartitionStorageUse[] = [];
  for (const { project_id: id, display_name: title, recycled } of partitions) {
    const root = partitionRoot(home, id), kept = fixed.filter(row => row.partition_id === id), brought = attached.filter(row => row.partition_id === id);
    const broughtTo = (mine: (pluginId: string) => boolean) => measure("file", brought.filter(row => mine(row.plugin_id)).map(row => row.path));
    const libraries = await namesIn(join(root, PLUGIN_LIBRARIES_DIRECTORY)), files = await namesIn(join(root, OWNER_FILES_DIRECTORY));
    const pluginIds = new Set([...(libraries ?? []).filter(name => name.endsWith(".db")).map(name => name.slice(0, -".db".length)),
      ...files ?? [], ...kept.map(row => row.owner), ...brought.map(row => row.plugin_id)].filter(isPluginUuid));
    const plugins: WebPluginStorageUse[] = [];
    for (const pluginId of [...pluginIds].sort()) {
      const declaration = declarationOf(pluginId), library = join(root, pluginLibraryPath(pluginId));
      plugins.push({
        plugin_id: pluginId,
        title: declaration ? pluginDisplayName(declaration.manifest, declaration.text) : null,
        data: await measure("file", LIBRARY_FILES.map(suffix => library + suffix)),
        files: sum(await measure("folder", [ownerFilesBase(root, pluginId)]), await broughtTo(id => id === pluginId)),
        fixed: fixedBytes(kept.filter(row => row.owner === pluginId)),
      });
    }
    // The Assistant is no plugin and keeps what it was given, whichever project the work is in, under the personal space.
    const rest = sum(await measure("folder", [root, artifactOriginalsDirectory(home, id)]), await broughtTo(pluginId => !isPluginUuid(pluginId)));
    measured.push({
      partition_id: id, title, personal: isPersonalSpace({ project_id: id }), recycled, plugins,
      // Where the plugins' folders cannot be listed, what is theirs and what is the platform's cannot be told apart.
      platform: libraries && files && rest !== null ? rest + fixedBytes(kept.filter(row => !isPluginUuid(row.owner))) : null,
      outputs: await measure("folder", [projectOutputDirectoryPath(join(home, "outputs"), id)]),
    });
  }
  // A version still being written is staged among the fixed ones, and no row names it yet.
  const listed = new Set(partitions.map(partition => partition.project_id)), rest = await measure("folder", [home, join(home, ASSET_STAGING_DIRECTORY)]);
  return { partitions: measured, shared: rest === null ? null : rest + fixedBytes(fixed.filter(row => !listed.has(row.partition_id))) };
}

/** `GET /api/settings/storage`: 设置 › 存储占用, measured when the person asks and dropped when they leave. */
export async function handleStorageUseHttp(request: IncomingMessage, response: ServerResponse, url: URL, homeDirectory: string | undefined,
  withCatalog: LocalWebCatalogRunner, host: MolisWorkLocalHost, accountCurrent?: () => void): Promise<boolean> {
  if (request.method !== "GET" || url.pathname !== "/api/settings/storage") return false;
  const disconnected = requestAbortSignal(request, response, new ActionError("actions.cancelled", "Storage use request closed", { text_key: "common.error.cancelled" }));
  try {
    const { assertCurrent } = authorizationSettingsControl(request, response, host, accountCurrent);
    assertCurrent();
    // A copy still being made is hidden like a recycled project, but nobody put it in the recycle bin: what it takes so far is in `shared`.
    const partitions = await withCatalog({ homeDirectory }, catalog => projectSyncCatalog(catalog).filter(row => !catalog.recycle.isStagedCopy(row.project_id)));
    const use = await measureStorageUse(resolveConfiguredHome(homeDirectory), partitions, disconnected.signal);
    assertCurrent();
    sendLocalWebJson(response, 200, use);
  } catch (error) {
    sendLocalWebRefusal(response, error);
  } finally {
    disconnected.dispose();
  }
  return true;
}
