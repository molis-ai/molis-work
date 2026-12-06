import { createHash } from "node:crypto";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { ActionError, bindActionHandler, defineErrorCodes, requireSynchronous, type ActionCallContext, type ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import {
  PLUGIN_DATA_EXPORT_FORMAT, PLUGIN_DATA_EXPORT_VERSION, PLUGIN_DATA_PROVIDER_ID, pluginDataActions, pluginDataSectionsFromManifest,
  type HomePluginDatabaseDeclaration, type PluginDataExportResult, type PluginDataFileSnapshot, type PluginDataSectionDeclaration,
  type PluginDataSectionSnapshot, type PluginDatabaseDeclaration, type PluginManifest,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import {
  installIdentity, pluginManifestDigest, SqlitePluginRuntimeReleaseArtifactRepository, SqlitePluginRuntimeRepository, type PluginRuntimeDatabase,
} from "@molis-ai/molis-work-plugin-runtime";
import { describeSqliteBaseline, openHomeSqliteFile, pluginLibraryFile, readDatabaseSpace, readStorageSpace, snapshotFileStat, type SqliteDatabase } from "@molis-ai/molis-work-storage";
import { openReadOnlyHomePluginStore } from "./home-plugin-store.js";
import { installedLibrarySnapshots } from "./installed-plugin-libraries.js";
import { installedPluginManifest } from "./plugin-installation-directory.js";
import { openPluginOwnerFiles } from "./plugin-owner-files.js";
import { shippedParts } from "./plugin-registry.js";
import { checkedOwnerFilesBase } from "@molis-ai/molis-work-storage";
import { ownerFilesRoot } from "./plugin-sandbox-owner-files.js";
import { LocalProjectDatabase } from "./project-database.js";
import { partitionPluginScope } from "./partition-plugin-assembly.js";
import { PluginPackageStore } from "./plugin-package-store.js";

const exportErrors = defineErrorCodes("host", {
  plugin_data_not_found: "not_found",
  plugin_data_project_required: "invalid",
});

export interface PluginDataExportPorts {
  readonly homeDirectory: string;
  resolveProject(projectId: string): Promise<LocalHostProjectReference | null>;
}

interface DiscoveredScopeRecord {
  readonly manifest: PluginManifest;
  /** The UUID the install record holds: a Home library is this installation's only when it is named for it. */
  readonly pluginId: string;
  /** The publisher the install record holds: a Home library is this installation's only when the ledger records the same one. */
  readonly publisherSignature: string;
  readonly sandboxInstallId?: string;
  readonly active: boolean;
  readonly updatedAt: string;
  readonly installId: string;
}

interface DiscoveredPluginData {
  readonly builtin: boolean;
  readonly builtinManifest?: PluginManifest;
  home?: DiscoveredScopeRecord;
  project?: DiscoveredScopeRecord;
}

function isMoreAuthoritative(candidate: DiscoveredScopeRecord, current: DiscoveredScopeRecord | undefined): boolean {
  if (!current) return true;
  if (candidate.active !== current.active) return candidate.active;
  const candidateTime = Date.parse(candidate.updatedAt);
  const currentTime = Date.parse(current.updatedAt);
  if (Number.isFinite(candidateTime) && Number.isFinite(currentTime) && candidateTime !== currentTime) {
    return candidateTime > currentTime;
  }
  if (candidate.updatedAt !== current.updatedAt) return candidate.updatedAt > current.updatedAt;
  return candidate.installId > current.installId;
}

function discoveredSections(discovered: DiscoveredPluginData): Array<{ manifest: PluginManifest; section: PluginDataSectionDeclaration }> {
  if (discovered.builtin) {
    const manifest = discovered.builtinManifest!;
    return pluginDataSectionsFromManifest(manifest).map(section => ({ manifest, section }));
  }
  if (discovered.home && discovered.project) {
    const sections: Array<{ manifest: PluginManifest; section: PluginDataSectionDeclaration }> = [];
    for (const section of pluginDataSectionsFromManifest(discovered.project.manifest)) {
      if (section.scope === "project") sections.push({ manifest: discovered.project.manifest, section });
    }
    for (const section of pluginDataSectionsFromManifest(discovered.home.manifest)) {
      if (section.scope === "home") sections.push({ manifest: discovered.home.manifest, section });
    }
    return sections;
  }
  const manifest = (discovered.project ?? discovered.home)?.manifest;
  return manifest ? pluginDataSectionsFromManifest(manifest).map(section => ({ manifest, section })) : [];
}

/** An installation's Manifest as the host can vouch for it: its stored release, else a pinned package whose digest matches the record. */
export function loadVerifiedManifest(
  db: PluginRuntimeDatabase,
  packages: PluginPackageStore,
  row: ReturnType<SqlitePluginRuntimeRepository["list"]>[number],
): PluginManifest | undefined {
  let manifest: PluginManifest | undefined = row.state === "uninstalled"
    ? new SqlitePluginRuntimeReleaseArtifactRepository(db).get(row.plugin_id, row.publisher_signature, row.version, row.manifest_digest)?.manifest
    : installedPluginManifest(db, row.install_id)?.manifest;
  if (!manifest && row.execution === "sandbox") {
    try {
      const candidate = packages.load(row.plugin_id, row.publisher_signature, row.version).packaged.manifest;
      if (candidate && pluginManifestDigest(candidate) === row.manifest_digest) {
        manifest = candidate;
      }
    } catch {
      /* missing or unreadable package is skipped during discovery */
    }
  }
  if (!manifest || manifest.plugin_uuid !== row.plugin_id) return undefined;
  return manifest;
}

function collectManifests(homeDirectory: string, projectDb?: SqliteDatabase): Map<string, DiscoveredPluginData> {
  const found = new Map<string, DiscoveredPluginData>();
  const quarantined = new Set<string>();
  for (const entry of shippedParts()) {
    found.set(entry.manifest.plugin_uuid, { builtin: true, builtinManifest: entry.manifest });
  }
  const packages = new PluginPackageStore(homeDirectory);
  const readRepo = (db: PluginRuntimeDatabase, scope: "home" | "project") => {
    for (const row of new SqlitePluginRuntimeRepository(db).list()) {
      if (row.state === "quarantined") {
        quarantined.add(row.plugin_id);
        continue;
      }
      if (row.state === "uninstalled" && !row.retain_private_data) continue;
      const manifest = loadVerifiedManifest(db, packages, row);
      if (!manifest) continue;
      const existing = found.get(manifest.plugin_uuid);
      if (existing?.builtin) continue;
      const candidate: DiscoveredScopeRecord = {
        manifest,
        pluginId: row.plugin_id,
        publisherSignature: row.publisher_signature,
        ...(row.execution === "sandbox" ? { sandboxInstallId: row.install_id } : {}),
        active: row.state !== "uninstalled",
        updatedAt: row.updated_at,
        installId: row.install_id,
      };
      const entry = existing ?? { builtin: false };
      if (isMoreAuthoritative(candidate, entry[scope])) {
        entry[scope] = candidate;
      }
      found.set(manifest.plugin_uuid, entry);
    }
  };
  // One install table, the Home's (batch 109): a project's installations are its rows too; the project's library keeps none.
  const homeStore = openReadOnlyHomePluginStore(homeDirectory);
  if (homeStore) {
    try {
      readRepo(homeStore, "home");
      if (projectDb) readRepo(homeStore, "project");
    } finally {
      homeStore.close();
    }
  }
  for (const pluginId of quarantined) {
    if (!found.get(pluginId)?.builtin) found.delete(pluginId);
  }
  return found;
}

function allowedTables(declaration: PluginDatabaseDeclaration): string[] {
  return Object.keys(describeSqliteBaseline(declaration).tables)
    .filter(name => name !== "molis_storage_space" && !name.includes("replica_") && name !== "aggregate_editor_versions");
}

function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

type ReadableSqlite = { prepare(sql: string): { get(...params: readonly unknown[]): unknown; all(...params: readonly unknown[]): unknown[] } };
type TableColumnInfo = { name: string; pk: number };

function tableOrderClause(db: ReadableSqlite, table: string, cols: readonly TableColumnInfo[]): string {
  const quoted = quoteIdent(table);
  try {
    db.prepare(`SELECT rowid FROM ${quoted} LIMIT 0`).all();
    return "ORDER BY rowid";
  } catch {
    const pkCols = cols
      .filter(col => col.pk > 0)
      .sort((a, b) => a.pk - b.pk)
      .map(col => quoteIdent(col.name));
    return pkCols.length > 0 ? `ORDER BY ${pkCols.join(", ")}` : "";
  }
}

type TableItems = Array<{ table: string; rows: Record<string, unknown>[] }>;

function readTableItems(
  db: ReadableSqlite,
  tables: readonly string[],
  projectId?: string,
  options?: { requireProjectColumn?: boolean; pluginId?: string },
): TableItems {
  const items: TableItems = [];
  for (const table of tables) {
    const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
    if (!exists) continue;
    const cols = db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all() as TableColumnInfo[];
    const hasProjectCol = projectId !== undefined && cols.some(col => col.name === "project_id");
    if (options?.requireProjectColumn && projectId !== undefined && !hasProjectCol) {
      throw new ActionError(
        "actions.scope_mismatch",
        `插件 ${options.pluginId ?? ""} 的非分区 Home 表 ${table} 不按项目隔离，不能在项目范围内导出`,
      );
    }
    const orderClause = tableOrderClause(db, table, cols);
    const orderSql = orderClause ? ` ${orderClause}` : "";
    // Every row: an export holds the plugin's data whole, however much there is (decision 70).
    const raw = (hasProjectCol
      ? db.prepare(`SELECT * FROM ${quoteIdent(table)} WHERE project_id = ?${orderSql}`).all(projectId)
      : db.prepare(`SELECT * FROM ${quoteIdent(table)}${orderSql}`).all()) as Record<string, unknown>[];
    items.push({ table, rows: raw.map(row => normalizeRow(row)) });
  }
  return items;
}

function normalizeRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    out[key] = value instanceof Uint8Array ? Buffer.from(value).toString("base64") : typeof value === "bigint" ? Number(value) : value;
  }
  return out;
}

function readOwnerFileSnapshots(
  homeDirectory: string,
  discovered: DiscoveredPluginData,
  manifest: PluginManifest,
  section: PluginDataSectionDeclaration,
  projectId: string | null,
): PluginDataFileSnapshot[] {
  const declaration = manifest.owner_files;
  if (!declaration || section.files.length === 0) return [];
  const scopeRecord = section.scope === "home" ? discovered.home : discovered.project;
  // Non-builtin, non-sandbox (e.g. execution: "host") plugins never fall back to real homeDirectory.
  if (!discovered.builtin && !scopeRecord?.sandboxInstallId) {
    throw new ActionError("actions.forbidden", `插件 ${manifest.plugin_uuid} 既不是内置插件也不是装进来的代码包，不能直接读取主人文件`);
  }
  const builtinPartition = discovered.builtin && section.scope === "project" && manifest.databases?.partition;
  const isHomeScoped = section.scope === "home" || (discovered.builtin ? !builtinPartition : manifest.runtime?.scope === "home" && !discovered.project?.sandboxInstallId);
  if (projectId !== null && isHomeScoped) {
    throw new ActionError("actions.scope_mismatch", `插件 ${manifest.plugin_uuid} 的 Home 级文件不按项目隔离，不能在项目范围内导出`);
  }
  // A root holds one installation per UUID, so its files are the UUID's folder (`pluginOwnerFilesFor`), shipped or installed alike.
  const base = checkedOwnerFilesBase(ownerFilesRoot(homeDirectory, section.scope === "project" ? projectId : null), manifest.plugin_uuid);
  if (!existsSync(base)) return [];
  const reader = openPluginOwnerFiles(base, declaration);
  const files: PluginDataFileSnapshot[] = [];
  // Every declared file with its content: how many and how large is the plugin's own business, not the export's (decision 70).
  const visit = (relative: string, kind: "file" | "directory") => {
    const info = reader.stat(relative);
    if (!info) return;
    if (kind === "directory" && info.kind === "directory") {
      for (const child of reader.list(relative)) visit(`${relative}/${child.name}`, child.kind);
      return;
    }
    if (info.kind !== "file") return;
    const content = reader.read(relative);
    files.push({ path: relative, byte_length: info.byte_length, ...(content ? { content_base64: Buffer.from(content).toString("base64") } : {}) });
  };
  for (const entry of declaration.entries) {
    if (!section.files.includes(entry.name)) continue;
    visit(entry.name, entry.kind);
  }
  return files;
}

interface VerifiedInstalledHomeLibrary {
  readonly file: string;
  readonly stat: ReturnType<typeof snapshotFileStat>;
  readonly version: number;
}

function verifyInstalledHomeLibrary(
  realHome: string,
  discovered: DiscoveredPluginData,
  manifest: PluginManifest,
  dbDecl: HomePluginDatabaseDeclaration,
): VerifiedInstalledHomeLibrary | null {
  const owner = discovered.home?.pluginId, publisherSignature = discovered.home?.publisherSignature;
  if (!owner || owner !== manifest.plugin_uuid || !publisherSignature) {
    throw new ActionError("actions.forbidden", "缺少插件的 Home 安装记录，拒绝导出 Home 库");
  }
  const row = installedLibrarySnapshots(realHome).find(entry => entry.plugin_id === owner);
  const file = pluginLibraryFile(realHome, owner);
  const present = lstatSync(file, { throwIfNoEntry: false }) !== undefined;
  if (!row) {
    if (present) throw new ActionError("actions.forbidden", "Home 库缺少账本归属记录，拒绝导出");
    return null;
  }
  const digest = createHash("sha256").update(dbDecl.schema).digest("hex");
  if (row.publisher_signature !== publisherSignature || row.version !== dbDecl.version || row.schema_digest !== digest) {
    throw new ActionError("actions.forbidden", "Home 库账本记下的归属或结构与当前插件不符，拒绝导出");
  }
  if (!present) return null;
  const stat = snapshotFileStat(file);
  return { file, stat, version: row.version };
}

/**
 * The rows of a project's own library of a plugin (`databases.partition`): `<project root>/libraries/<plugin_uuid>.db`, read-only. The file is that
 * project's alone, so no row is filtered by a project column; a project in which the plugin never opened has nothing to export.
 */
function readPartitionLibraryItems(homeDirectory: string, discovered: DiscoveredPluginData,
  tables: readonly string[], projectId: string): TableItems {
  const manifest = discovered.builtinManifest;
  if (!discovered.builtin || !manifest) throw new ActionError("actions.forbidden", "第三方插件的分区独立库暂不支持导出");
  const scope = partitionPluginScope(homeDirectory, projectId, manifest.plugin_uuid, installIdentity(manifest));
  const file = scope.assertOwnPath(scope.libraryPath());
  if (!existsSync(file)) return [];
  const db = openHomeSqliteFile(file, { readOnly: true });
  try { return readTableItems(db, tables); } finally { db.close(); }
}

function readSectionSnapshot(
  homeDirectory: string,
  discovered: DiscoveredPluginData,
  manifest: PluginManifest,
  section: PluginDataSectionDeclaration,
  projectId: string | null,
  projectDb: SqliteDatabase | undefined,
  carriesFiles: boolean,
): PluginDataSectionSnapshot {
  const dbDecl = section.scope === "home" ? manifest.databases?.home : manifest.databases?.project ?? manifest.databases?.partition;
  const files = carriesFiles ? readOwnerFileSnapshots(homeDirectory, discovered, manifest, section, projectId) : [];
  const fileFields = files.length > 0 ? { files } : {};
  if (!dbDecl) {
    return {
      plugin_id: section.plugin_id, section_id: section.section_id, schema_version: section.schema_version, title: section.title,
      items: [], ...fileFields,
    };
  }
  const permitted = new Set(allowedTables(dbDecl));
  const tables = (section.tables.length > 0 ? section.tables : [...permitted]).filter(table => permitted.has(table));
  if (section.scope === "project") {
    if (!projectDb || !projectId) throw exportErrors.plugin_data_project_required("导出项目级插件数据需要指定 project_id");
    const items = manifest.databases?.project ? readTableItems(projectDb, tables, projectId)
      : readPartitionLibraryItems(homeDirectory, discovered, tables, projectId);
    return {
      plugin_id: section.plugin_id, section_id: section.section_id, schema_version: section.schema_version, title: section.title,
      items, ...fileFields,
    };
  }
  const homeDecl = manifest.databases?.home;
  if (!homeDecl) {
    return {
      plugin_id: section.plugin_id, section_id: section.section_id, schema_version: section.schema_version, title: section.title,
      items: [], ...fileFields,
    };
  }
  const realHome = realpathSync(homeDirectory);
  let verifiedInstalled: VerifiedInstalledHomeLibrary | null = null;
  if (!discovered.builtin) {
    verifiedInstalled = verifyInstalledHomeLibrary(realHome, discovered, manifest, homeDecl);
    if (!verifiedInstalled) {
      return {
        plugin_id: section.plugin_id, section_id: section.section_id, schema_version: section.schema_version, title: section.title,
        items: [], ...fileFields,
      };
    }
  }
  const file = pluginLibraryFile(realHome, manifest.plugin_uuid);
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) {
    return {
      plugin_id: section.plugin_id, section_id: section.section_id, schema_version: section.schema_version, title: section.title,
      items: [], ...fileFields,
    };
  }
  const db = openHomeSqliteFile(file, { readOnly: true });
  try {
    if (verifiedInstalled) {
      const after = snapshotFileStat(verifiedInstalled.file);
      if (after.dev !== verifiedInstalled.stat.dev || after.ino !== verifiedInstalled.stat.ino) {
        throw new ActionError("actions.forbidden", "第三方 Home 库文件在核验后发生变化，拒绝导出");
      }
      const actualVersion = Number(db.prepare("PRAGMA user_version").get()?.user_version);
      if (actualVersion !== verifiedInstalled.version) {
        throw new ActionError("actions.forbidden", "第三方 Home 库版本与账本记录不符，拒绝导出");
      }
      const expectedSpace = readStorageSpace(realHome);
      const actualSpace = readDatabaseSpace(db);
      if (!expectedSpace || !actualSpace || JSON.stringify(expectedSpace) !== JSON.stringify(actualSpace)) {
        throw new ActionError("actions.forbidden", "第三方 Home 库不属于当前空间，拒绝导出");
      }
    }
    const items = readTableItems(
      db,
      tables,
      projectId ?? undefined,
      { requireProjectColumn: projectId !== null, pluginId: manifest.plugin_uuid },
    );
    return {
      plugin_id: section.plugin_id, section_id: section.section_id, schema_version: section.schema_version, title: section.title,
      items, ...fileFields,
    };
  } finally {
    db.close();
  }
}

/** Export a plugin's declared business data sections read-only (works identically for built-in and installed plugins). */
export async function exportPluginData(
  ports: PluginDataExportPorts,
  input: { plugin_id: string; project_id?: string },
  signal?: AbortSignal,
  assertCurrent?: () => void,
): Promise<PluginDataExportResult> {
  signal?.throwIfAborted();
  assertCurrent?.();
  const projectRef = input.project_id ? await ports.resolveProject(input.project_id) : null;
  signal?.throwIfAborted();
  assertCurrent?.();
  if (input.project_id && !projectRef) throw exportErrors.plugin_data_not_found("项目不存在");
  const projectStore = projectRef ? new LocalProjectDatabase(projectRef.storage_key, { existingOnly: true }) : undefined;
  try {
    const discovered = collectManifests(ports.homeDirectory, projectStore?.db).get(input.plugin_id);
    if (!discovered) throw exportErrors.plugin_data_not_found(`找不到插件 ${input.plugin_id}`);
    const declared = discoveredSections(discovered);
    if (declared.length > 0 && !projectStore && declared.every(({ section }) => section.scope === "project")) {
      throw exportErrors.plugin_data_project_required("导出项目级插件数据需要指定 project_id");
    }
    const eligible = declared.filter(({ section }) => section.scope === "home" || projectStore !== undefined);
    // Owner files are the plugin's, listed on every section; they are exported once per scope (the first section of that scope carries
    // them, since Home and project files live apart).
    const filesCarried = new Set<PluginDataSectionDeclaration["scope"]>();
    const sections = eligible.map(({ manifest, section }) => {
      const carriesFiles = !filesCarried.has(section.scope);
      filesCarried.add(section.scope);
      return readSectionSnapshot(ports.homeDirectory, discovered, manifest, section, projectRef?.project_id ?? null, projectStore?.db, carriesFiles);
    });
    return { format: PLUGIN_DATA_EXPORT_FORMAT, version: PLUGIN_DATA_EXPORT_VERSION, plugin_id: input.plugin_id, project_id: projectRef?.project_id ?? null, exported_at: new Date().toISOString(), sections };
  } finally {
    projectStore?.close();
  }
}

/** Only the person acting directly may inspect or export plugin data; an Agent, plugin, or delegated call is refused. */
function assertPersonCaller(caller: ActionCallContext): void {
  if (caller.audience !== "user" || caller.host_plugin || caller.delegated_by || caller.calling_plugin_uuid) {
    throw new ActionError("actions.forbidden", "插件数据分段与导出只能由本人操作");
  }
}

function resolveRequestedProjectId(caller: ActionCallContext, requested?: string): string | undefined {
  if (caller.project_id && requested && requested !== caller.project_id) {
    throw new ActionError("actions.scope_mismatch", "请求与当前项目不一致");
  }
  return requested ?? caller.project_id ?? undefined;
}

export function pluginDataActionProvider(ports: PluginDataExportPorts): ActionProviderRegistration {
  return {
    provider: { provider_id: PLUGIN_DATA_PROVIDER_ID, title: "插件数据分段与导出", title_text: { owner: "workbench", key: "workbench.provider.plugin-data" }, kind: "system" },
    definitions: [pluginDataActions.sections, pluginDataActions.export],
    availability: caller => {
      if (caller.audience !== "user" || caller.host_plugin || caller.delegated_by || caller.calling_plugin_uuid) {
        return { available: false, code: "actions.forbidden", kind: "forbidden", reason: "插件数据分段与导出只能由本人操作" };
      }
      return { available: true };
    },
    handlers: [
      bindActionHandler(pluginDataActions.sections, async (input, caller) => {
        assertPersonCaller(caller);
        const assertCurrent = () => {
          caller.signal?.throwIfAborted();
          requireSynchronous(caller.assert_authority_current?.());
        };
        assertCurrent();
        const projectId = resolveRequestedProjectId(caller, input.project_id);
        const projectRef = projectId ? await ports.resolveProject(projectId) : null;
        assertCurrent();
        const projectStore = projectRef ? new LocalProjectDatabase(projectRef.storage_key, { existingOnly: true }) : undefined;
        try {
          const manifests = collectManifests(ports.homeDirectory, projectStore?.db);
          const selected = input.plugin_id
            ? (manifests.has(input.plugin_id) ? [manifests.get(input.plugin_id)!] : [])
            : [...manifests.values()];
          return {
            sections: selected.flatMap(entry => discoveredSections(entry).map(({ manifest, section }) => {
              if (section.tables.length > 0) return section;
              const dbDecl = section.scope === "home" ? manifest.databases?.home : manifest.databases?.project ?? manifest.databases?.partition;
              return dbDecl ? { ...section, tables: allowedTables(dbDecl) } : section;
            })),
          };
        } finally {
          projectStore?.close();
        }
      }),
      bindActionHandler(pluginDataActions.export, async (input, caller) => {
        assertPersonCaller(caller);
        const assertCurrent = () => {
          caller.signal?.throwIfAborted();
          requireSynchronous(caller.assert_authority_current?.());
        };
        assertCurrent();
        const projectId = resolveRequestedProjectId(caller, input.project_id);
        return exportPluginData(
          ports,
          { plugin_id: input.plugin_id, ...(projectId ? { project_id: projectId } : {}) },
          caller.signal,
          assertCurrent,
        );
      }),
    ],
  };
}
