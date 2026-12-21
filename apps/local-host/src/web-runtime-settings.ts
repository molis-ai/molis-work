import { promises as fs } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path, { dirname, join } from "node:path";
import type { WebPartitionStorageUse, WebPluginStorageUse, WebStorageUse } from "@molis-ai/molis-work-app-workbench";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { isPluginUuid, PLUGIN_LIBRARIES_DIRECTORY, pluginLibraryPath } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { listCatalogProjectsForUninstall, partitionRoot, projectOutputDirectoryPath } from "@molis-ai/molis-work-module-projects";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ASSET_BLOBS_DIRECTORY, ASSET_STAGING_DIRECTORY, LocalCatalogMetadata, LocalSqliteStorage, openAssetBlobStore, OWNER_FILES_DIRECTORY, ownerFilesBase, readProductEnv } from "@molis-ai/molis-work-storage";
import { authorizationSettingsControl, webEffectControl } from "./authorization-settings-control.js";
import { hostLog } from "./host-log.js";
import { isSupportedRuntimeId, type SupportedRuntimeId } from "./installer/runtime-integration-contract.js";
import type { RuntimeIntegrationService } from "./installer/runtime-integration.js";
import type { MolisWorkUninstallServiceOptions, UninstallProjectAccess } from "./installer/uninstall-files.js";
import { MolisWorkUninstallService } from "./installer/uninstall.js";
import type { MolisWorkWebServiceAction } from "./installer/web-service-platform.js";
import type { MolisWorkWebServiceManager } from "./installer/web-service.js";
import { attachmentFilesByOwner } from "./material-attachments.js";
import { bytesIn } from "./path-bytes.js";
import { isPersonalSpace } from "./personal-space.js";
import { keptPluginDeclarations } from "./plugin-directory.js";
import { ACCOUNT_SPACES_DIRECTORY, resolveConfiguredHome, TEAM_REPLICAS_DIRECTORY } from "./product-home.js";
import { isOwnedCatalogOwner } from "./project-catalog-contract.js";
import type { MolisWorkLocalHost } from "./project-host.js";
import { projectSyncCatalog } from "./project-sync-catalog.js";
import { readWorkbenchText } from "./ui-error-words.js";
import { pluginDisplayName } from "./ui-text-provider.js";
import { decodeLocalWebPathPart, readLocalWebBody as readBody, requestAbortSignal, sendLocalWebJson as sendJson, sendLocalWebRefusal } from "./web-http.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";

export function serviceProcessId(): number {
  const inherited = Number(readProductEnv("WEB_SERVICE_PROCESS_ID"));
  return Number.isSafeInteger(inherited) && inherited > 0 ? inherited : process.pid;
}

function supportedRuntimeId(value: string): SupportedRuntimeId | null {
  return isSupportedRuntimeId(value) ? value : null;
}

type RuntimeEffectControl = ReturnType<typeof webEffectControl>;

async function withRuntimeEffect(
  request: IncomingMessage,
  response: ServerResponse,
  host: Pick<MolisWorkLocalHost, "lifecycle"> | undefined,
  assertAccountCurrent: (() => void) | undefined,
  run: (control: RuntimeEffectControl) => Promise<void>,
): Promise<true> {
  const control = webEffectControl(request, response, host, assertAccountCurrent);
  try {
    control.assertCurrent();
    await run(control);
  } catch (error) {
    sendLocalWebRefusal(response, error);
  } finally {
    control.dispose();
  }
  return true;
}

async function readCheckedBody(request: IncomingMessage, control: RuntimeEffectControl) {
  const body = await readBody(request);
  control.assertCurrent();
  return body;
}

export async function handleLocalRuntimeSettingsHttp(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  runtimeIntegrations: RuntimeIntegrationService,
  webService: MolisWorkWebServiceManager,
  assertAccountCurrent?: () => void,
  host?: Pick<MolisWorkLocalHost, "lifecycle">,
): Promise<boolean> {
  if (request.method === "GET" && url.pathname === "/api/settings/runtimes") {
    sendJson(response, 200, { runtimes: await runtimeIntegrations.detectAll() });
    return true;
  }
  if (request.method === "GET" && url.pathname === "/api/settings/web-service") {
    sendJson(response, 200, await webService.detect());
    return true;
  }
  if (request.method === "POST" && url.pathname === "/api/settings/web-service/plan") {
    return withRuntimeEffect(request, response, host, assertAccountCurrent, async control => {
      const body = await readCheckedBody(request, control);
      const action = typeof body.action === "string"
        && ["install", "start", "stop", "restart", "remove"].includes(body.action)
        ? body.action as MolisWorkWebServiceAction
        : null;
      if (!action) {
        sendLocalWebRefusal(response, new ActionError("actions.input_invalid", "Invalid resident service operation", { text_key: "common.error.invalid" }));
        return;
      }
      sendJson(response, 200, await webService.prepare(action));
    });
  }
  if (request.method === "POST" && url.pathname === "/api/settings/web-service/confirm") {
    return withRuntimeEffect(request, response, host, assertAccountCurrent, async control => {
      const body = await readCheckedBody(request, control);
      const planId = typeof body.plan_id === "string" ? body.plan_id : "";
      const decision = body.decision === "confirmed" || body.decision === "declined" ? body.decision : null;
      if (!planId || !decision) {
        sendLocalWebRefusal(response, new ActionError("actions.input_invalid", "Missing service plan or decision", { text_key: "workbench.web.error.confirm-plan" }));
        return;
      }
      const confirmation = await webService.confirmFromWeb({ plan_id: planId, decision }, serviceProcessId(), control.assertCurrent);
      if (confirmation.afterResponse) {
        response.once("finish", () => {
          void confirmation.afterResponse!().catch((error) => hostLog.error("web", "restart_failed", error));
        });
      }
      sendJson(response, confirmation.result.status === "restarting" ? 202 : 200, confirmation.result);
    });
  }
  const runtimePlanMatch = url.pathname.match(/^\/api\/settings\/runtimes\/([^/]+)\/plan$/);
  if (request.method === "POST" && runtimePlanMatch) {
    return withRuntimeEffect(request, response, host, assertAccountCurrent, async control => {
      const runtimeId = supportedRuntimeId(decodeLocalWebPathPart(runtimePlanMatch[1]));
      const body = await readCheckedBody(request, control);
      const action = body.action === "connect" || body.action === "remove" ? body.action : null;
      if (!runtimeId || !action) {
        sendLocalWebRefusal(response, new ActionError("actions.input_invalid", "Invalid runtime integration request", { text_key: "common.error.invalid" }));
        return;
      }
      sendJson(response, 200, await runtimeIntegrations.prepare(runtimeId, action));
    });
  }
  const runtimeConfirmMatch = url.pathname.match(/^\/api\/settings\/runtimes\/([^/]+)\/confirm$/);
  if (request.method === "POST" && runtimeConfirmMatch) {
    return withRuntimeEffect(request, response, host, assertAccountCurrent, async control => {
      const runtimeId = supportedRuntimeId(decodeLocalWebPathPart(runtimeConfirmMatch[1]));
      const body = await readCheckedBody(request, control);
      const decision = body.decision === "confirmed" || body.decision === "declined" ? body.decision : null;
      const planId = typeof body.plan_id === "string" ? body.plan_id.trim() : "";
      if (!runtimeId || !decision || !planId) {
        sendLocalWebRefusal(response, new ActionError("actions.input_invalid", "Missing runtime plan or decision", { text_key: "workbench.web.error.confirm-plan" }));
        return;
      }
      const result = await runtimeIntegrations.confirm({ runtime_id: runtimeId, plan_id: planId, decision }, control.assertCurrent);
      const successful = ["connected", "already_connected", "removed", "already_removed", "declined"].includes(result.status);
      sendJson(response, successful ? 200 : 409, result);
    });
  }
  return false;
}

/** Read-only Catalog inspection for local uninstall. */
export function createLocalUninstallService(options: Omit<MolisWorkUninstallServiceOptions, "projects">, _withMolisWorkProjectCatalog?: LocalWebCatalogRunner): MolisWorkUninstallService {
  const homeDirectory = resolveConfiguredHome(options.homeDirectory);
  const projects: UninstallProjectAccess = {
    async inspect() {
      const databasePath = path.join(homeDirectory, "projects", "catalog.db");
      try { await fs.stat(databasePath); } catch { return { projects: [], conflict: null }; }
      let storage: LocalSqliteStorage | null = null;
      try {
        storage = new LocalSqliteStorage(databasePath, { readonly: true });
        // The catalog's metadata table is storage's; only a catalog that names this product as its owner has its project list read.
        if (!isOwnedCatalogOwner(new LocalCatalogMetadata(storage.db).owner())) return { projects: [], conflict: readWorkbenchText("workbench.local.error.foreign-catalog", undefined, textArgs({ path: databasePath })) };
        return { projects: listCatalogProjectsForUninstall(storage.db, path.join(homeDirectory, "projects")), conflict: null };
      } catch {
        return { projects: [], conflict: readWorkbenchText("workbench.local.error.catalog-unreadable") };
      } finally { storage?.close(); }
    },
  };
  return new MolisWorkUninstallService({ ...options, homeDirectory, projects });
}

/** A library and what SQLite keeps beside it while it is open or after a crash. */
const LIBRARY_FILES = ["", "-wal", "-shm", "-journal"] as const;

/**
 * Whether the Home has something at a path under it. Every level on the way has to be a real folder and the last one what is expected there;
 * a link or anything else in its place throws, so nothing outside the Home is measured as if it were in it (C-03).
 */
async function isThere(home: string, targetPath: string, kind: "folder" | "file"): Promise<boolean> {
  if (targetPath === home) return true;
  if (!await isThere(home, dirname(targetPath), "folder")) return false;
  const info = await lstat(targetPath).catch((error: NodeJS.ErrnoException) => {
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
      for (const entryPath of paths) if (await isThere(home, entryPath, kind)) total += await bytesIn(entryPath, { signal, except: counted });
      return total;
    } catch {
      signal?.throwIfAborted();
      return null;
    } finally {
      for (const entryPath of paths) counted.add(entryPath);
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
        files: sum(await measure("folder", [ownerFilesBase(root, pluginId)]), await broughtTo(entryId => entryId === pluginId)),
        fixed: fixedBytes(kept.filter(row => row.owner === pluginId)),
      });
    }
    // The Assistant is no plugin and keeps what it was given, whichever project the work is in, under the personal space. The 成果库's own
    // bodies and big originals are assets (batch 111-3b), counted from their rows below.
    const rest = sum(await measure("folder", [root]), await broughtTo(pluginId => !isPluginUuid(pluginId)));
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
    sendJson(response, 200, use);
  } catch (error) {
    sendLocalWebRefusal(response, error);
  } finally {
    disconnected.dispose();
  }
  return true;
}
