import { existsSync, lstatSync } from "node:fs";
import { type ActionCallContext, ActionError, type ActionProviderRegistration, bindActionHandler, defineErrorCodes, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { isDirectHuman, isDirectPerson } from "@molis-ai/molis-work-contracts/platform/permissions";
import { PLUGIN_DATA_EXPORT_FORMAT, PLUGIN_DATA_EXPORT_VERSION, PLUGIN_DATA_PROVIDER_ID, type PluginArtifactClient, pluginDataActions, type PluginDatabaseDeclaration, type PluginDataExportResult, type PluginDataFileSnapshot, type PluginDataSectionDeclaration, pluginDataSectionsFromManifest, type PluginDataSectionSnapshot, type PluginManifest, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { assertActionInput } from "@molis-ai/molis-work-kernel";
import { createPluginArtifactOperations, type PluginArtifactOperationsInput } from "@molis-ai/molis-work-module-artifacts";
import { assertPluginActionCurrent, currentPluginInvocation, inPluginInstance, installIdentity, platformClient } from "@molis-ai/molis-work-plugin-runtime";
import { checkedOwnerFilesBase, openHomeSqliteFile, readDatabaseSpace, readStorageSpace, type SqliteDatabase } from "@molis-ai/molis-work-storage";
import type { CopyOutTypes } from "./artifact-type-registry.js";
import { exportablePluginDeclarations, type PluginDeclaration } from "./effective-plugin-manifests.js";
import { HOST_SURFACE_REGISTRATIONS } from "./platform-sync-catalog.js";
import { partitionPluginScope } from "./partition-plugin-scope.js";
import { openPluginOwnerFiles, ownerFilesRoot } from "./plugin-owner-files.js";
import { pluginSyncBusinessTables } from "./plugin-sync-database.js";
import { LocalProjectDatabase } from "./project-database-schema.js";
import { sqliteTableExists } from "@molis-ai/molis-work-plugin-sdk";

const exportErrors = defineErrorCodes("host", {
  plugin_data_not_found: "not_found",
  plugin_data_project_required: "invalid",
});

export interface PluginDataExportPorts {
  readonly homeDirectory: string;
  resolveProject(projectId: string): Promise<LocalHostProjectReference | null>;
}

function discoveredSections({ manifest }: PluginDeclaration) {
  if (!manifest) return [];
  const shared = HOST_SURFACE_REGISTRATIONS.some(surface => surface.manifest.plugin_uuid === manifest.plugin_uuid);
  return pluginDataSectionsFromManifest(manifest, shared ? "home" : "project").map(section => ({ manifest, section }));
}

function allowedTables(declaration: PluginDatabaseDeclaration): string[] {
  return [...pluginSyncBusinessTables(declaration).keys()];
}

function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

type ReadableSqlite = { prepare(sql: string): { setReadBigInts(enabled: boolean): void; get(...params: readonly unknown[]): unknown; all(...params: readonly unknown[]): unknown[] } };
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
    const exists = sqliteTableExists(db, table);
    if (!exists) continue;
    const cols = db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all() as TableColumnInfo[];
    const hasProjectCol = projectId !== undefined && cols.some(col => col.name === "project_id");
    if (options?.requireProjectColumn && projectId !== undefined && !hasProjectCol) {
      throw new ActionError(
        "actions.scope_mismatch",
        `Plugin ${options.pluginId ?? ""} table ${table} is not project-scoped`,
        { text_key: "workbench.plugin-data.error.shared-data" },
      );
    }
    const orderClause = tableOrderClause(db, table, cols);
    const orderSql = orderClause ? ` ${orderClause}` : "";
    // Every row: an export holds the plugin's data whole, however much there is (decision 70).
    const statement = db.prepare(`SELECT * FROM ${quoteIdent(table)}${hasProjectCol ? " WHERE project_id = ?" : ""}${orderSql}`);
    statement.setReadBigInts(true);
    const raw = (hasProjectCol ? statement.all(projectId) : statement.all()) as Record<string, unknown>[];
    items.push({ table, rows: raw.map(row => normalizeRow(row)) });
  }
  return items;
}

function normalizeRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    // SQLite scalar values never contain objects. Tag binary data and large integers to keep them distinct from text.
    if (value instanceof Uint8Array) out[key] = { base64: Buffer.from(value).toString("base64") };
    else if (typeof value === "bigint") out[key] = Number.isSafeInteger(Number(value)) ? Number(value) : { integer: value.toString() };
    else out[key] = value;
  }
  return out;
}

function readOwnerFileSnapshots(
  homeDirectory: string,
  discovered: PluginDeclaration,
  manifest: PluginManifest,
  section: PluginDataSectionDeclaration,
  projectId: string | null,
): PluginDataFileSnapshot[] {
  const declaration = manifest.owner_files;
  if (!declaration || section.files.length === 0) return [];
  // C-03: only a platform part or an isolated installation (every installed plugin runs in the extension process) can own this file tree.
  if (discovered.source !== "platform" && discovered.record?.execution !== "sandbox") {
    throw new ActionError("actions.forbidden", `Plugin ${manifest.plugin_uuid} cannot read owner files directly`, { text_key: "common.error.forbidden" });
  }
  if (projectId !== null && section.scope === "home") {
    throw new ActionError("actions.scope_mismatch", `Plugin ${manifest.plugin_uuid} owner files are not project-scoped`, { text_key: "workbench.plugin-data.error.shared-data" });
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

/**
 * The rows of a project's own library of a plugin (`databases.partition`): `<project root>/libraries/<plugin_uuid>.db`, read-only. The file is that
 * project's alone, so no row is filtered by a project column; a project in which the plugin never opened has nothing to export.
 */
function readPartitionLibraryItems(homeDirectory: string, manifest: PluginManifest,
  tables: readonly string[], projectId: string): TableItems {
  const scope = partitionPluginScope(homeDirectory, projectId, manifest.plugin_uuid, installIdentity(manifest));
  const rawPath = scope.libraryPath();
  const stat = lstatSync(rawPath, { throwIfNoEntry: false });
  if (!stat) return [];
  if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink > 1) {
    throw new ActionError("actions.forbidden", "Untrusted plugin partition database file", { kind: "forbidden", text_key: "common.error.forbidden" });
  }
  const file = scope.assertOwnPath(rawPath);
  const db = openHomeSqliteFile(file, { readOnly: true });
  try {
    const expected = readStorageSpace(homeDirectory), actual = readDatabaseSpace(db);
    if ((actual !== null && (!expected || JSON.stringify(actual) !== JSON.stringify(expected)))
      || (expected !== null && actual === null)) {
      throw new ActionError("actions.forbidden", "Plugin partition database belongs to another space", { kind: "forbidden", text_key: "common.error.forbidden" });
    }
    return readTableItems(db, tables);
  } finally { db.close(); }
}

function readSectionSnapshot(
  homeDirectory: string,
  discovered: PluginDeclaration,
  manifest: PluginManifest,
  section: PluginDataSectionDeclaration,
  projectId: string | null,
  projectDb: SqliteDatabase | undefined,
  carriesFiles: boolean,
): PluginDataSectionSnapshot {
  const dbDecl = section.scope === "project" ? manifest.databases?.partition : undefined;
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
  if (!projectDb || !projectId) throw exportErrors.plugin_data_project_required("Project plugin export requires a project", { key: "workbench.plugin-data.error.project-required" });
  const items = readPartitionLibraryItems(homeDirectory, manifest, tables, projectId);
  return {
    plugin_id: section.plugin_id, section_id: section.section_id, schema_version: section.schema_version, title: section.title,
    items, ...fileFields,
  };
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
  if (input.project_id && !projectRef) throw exportErrors.plugin_data_not_found("Export project not found", { key: "workbench.plugin-slots.error.project-not-found" });
  const projectStore = projectRef ? new LocalProjectDatabase(projectRef.storage_key, { existingOnly: true }) : undefined;
  try {
    const discovered = exportablePluginDeclarations(ports.homeDirectory).get(input.plugin_id);
    if (!discovered) throw exportErrors.plugin_data_not_found(`Plugin ${input.plugin_id} not found for export`, { key: "workbench.plugin-data.error.plugin-not-found" });
    const declared = discoveredSections(discovered);
    if (declared.length > 0 && !projectStore && declared.every(({ section }) => section.scope === "project")) {
      throw exportErrors.plugin_data_project_required("Project plugin export requires a project", { key: "workbench.plugin-data.error.project-required" });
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
  if (!isDirectPerson(caller)) {
    throw new ActionError("actions.forbidden", "Only the person can list or export plugin data", { text_key: "workbench.plugin-data.error.person-required" });
  }
}

function resolveRequestedProjectId(caller: ActionCallContext, requested?: string): string | undefined {
  if (caller.project_id && requested && requested !== caller.project_id) {
    throw new ActionError("actions.scope_mismatch", "Export request does not match the current project", { text_key: "common.error.project-mismatch" });
  }
  return requested ?? caller.project_id ?? undefined;
}

export function pluginDataActionProvider(ports: PluginDataExportPorts): ActionProviderRegistration {
  return {
    provider: { provider_id: PLUGIN_DATA_PROVIDER_ID, title: "插件数据分段与导出", title_text: { owner: "workbench", key: "workbench.provider.plugin-data" }, kind: "system" },
    definitions: [pluginDataActions.sections, pluginDataActions.export],
    availability: caller => {
      if (!isDirectPerson(caller)) {
        return { available: false, code: "actions.forbidden", kind: "forbidden", reason: "Only the person can list or export plugin data", text_key: "workbench.plugin-data.error.person-required" };
      }
      return { available: true };
    },
    handlers: [
      bindActionHandler(pluginDataActions.sections, (input, caller) => {
        assertPersonCaller(caller);
        caller.signal?.throwIfAborted();
        requireSynchronous(caller.assert_authority_current?.());
        resolveRequestedProjectId(caller, input.project_id);
        const manifests = exportablePluginDeclarations(ports.homeDirectory);
        const selected = input.plugin_id
          ? (manifests.has(input.plugin_id) ? [manifests.get(input.plugin_id)!] : [])
          : [...manifests.values()];
        return {
          sections: selected.flatMap(entry => discoveredSections(entry).map(({ manifest, section }) => {
            if (section.tables.length > 0) return section;
            const dbDecl = section.scope === "project" ? manifest.databases?.partition : undefined;
            return dbDecl ? { ...section, tables: allowedTables(dbDecl) } : section;
          })),
        };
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

/** The 成果库 and process items of one open project, as the Host holds them; undefined while that project is not open. */
export type HomeProjectArtifactStores = (projectId: string) => Pick<PluginArtifactOperationsInput, "api" | "process"> | undefined;

/**
 * What a Home instance reads of the 成果 and process items it consumes (44B): those of the project the running action was called for,
 * resolved on each call, so the Home instance holds no project of its own. Only `read` and `listConsumable`, under the same rules as a
 * project instance (the Manifest's `artifacts.consumes` / `process_items.consumes`, `artifact:read`, the caller still current). A Home
 * instance pins nothing into a project: what it produces is its own Home store's. Undefined when the Manifest consumes nothing.
 * A platform part that takes text out of projects (`copyOut`, Shelf) consumes, on each call, the types their producers mark `copy_out`,
 * and sees a version only when its own producer marked the type (another producer of the same process item type did not consent).
 */
export function homePluginArtifactsFor(declared: PluginManifest, context: PluginStartContext, stores: HomeProjectArtifactStores | undefined,
  assertActive: () => void, copyOut?: (projectId: string) => CopyOutTypes): PluginArtifactClient | undefined {
  if (!stores || !copyOut && !declared.artifacts.consumes.length && !declared.process_items?.consumes.length) return undefined;
  const forCall = () => {
    assertActive();
    const scope = currentPluginInvocation();
    if (!inPluginInstance(scope, context)) throw new ActionError("actions.forbidden", "Project artifacts require an active call from this plugin", { text_key: "common.error.forbidden" });
    const projectId = scope!.caller.project_id;
    if (!projectId) throw new ActionError("actions.scope_mismatch", "Project artifact read requires a caller project", { text_key: "common.error.forbidden" });
    const open = stores(projectId);
    if (!open) throw new ActionError("actions.unavailable", "Artifact project is not open", { text_key: "workbench.plugin-artifacts.error.project-closed" });
    const copy = copyOut?.(projectId);
    const manifest: PluginManifest = copy ? { ...declared, artifacts: { ...declared.artifacts, consumes: copy.artifacts },
      process_items: { produces: declared.process_items?.produces ?? [], consumes: copy.process_items } } : declared;
    const client = createPluginArtifactOperations({ ...open, manifest, project_id: projectId, actor_id: scope!.caller.actor_id, assertInput: assertActionInput,
      authorize: permission => context.requireGrant(permission), assertCallerCurrent: () => assertPluginActionCurrent(context), personActs: () => isDirectHuman(scope!.caller) }).client;
    return { client, allows: copy ? copy.allows : () => true };
  };
  const allowed = (record: NonNullable<ReturnType<PluginArtifactClient["read"]>>, allows: CopyOutTypes["allows"]) =>
    allows({ kind: "origin" in record ? "artifact" : "process_item", producer_plugin_id: record.producer_plugin_id,
      artifact_type_id: record.artifact_type_id, schema_version: record.schema_version });
  return platformClient<PluginArtifactClient>({
    // A version its producer did not mark reads as absent, as one of another project would.
    read: reference => {
      const { client, allows } = forCall(), record = client.read(reference);
      return record && allowed(record, allows) ? record : null;
    },
    async content(reference) {
      const { client, allows } = forCall(), record = client.read(reference);
      if (!record || !allowed(record, allows)) return null;
      const content = await client.content({ version_uuid: record.version_uuid });
      if (copyOut && !allowed(record, forCall().allows)) return null;
      return content;
    },
    listConsumable: filter => {
      const { client, allows } = forCall();
      return client.listConsumable(filter).filter(allows);
    } });
}
