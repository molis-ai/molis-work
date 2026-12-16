import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDatabaseDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import { partitionSchemaProblems } from "@molis-ai/molis-work-plugin-sdk";
import type { PluginRuntimeDatabase } from "./repository.js";

/** The SQLite version the Host's runtime payload and authorizer boundaries are verified against (matches `.nvmrc` Node 24.15.0). */
export const PLUGIN_STATEMENT_SQLITE_VERSION = "3.51.3";

export const pluginProjectDatabaseErrors = defineErrorCodes("plugin.project_database", {
  declaration_invalid: "invalid",
});

/** One entry of a database's schema table, as storage's `listSqliteObjects` gives it. */
export interface PluginSchemaObject { readonly type: string; readonly name: string; readonly table: string; readonly automatic: boolean }
/** The structure of a database's tables, as storage's `describeSqliteSchema` gives it; compared whole, read here only for foreign keys. */
export interface PluginSchemaShape {
  readonly tables: Readonly<Record<string, { readonly foreign_keys: ReadonlyArray<{ readonly table: string; readonly to: string | null }> }>>;
}
/** What the Host lends: an empty in-memory database to try a declaration on (closed after), and storage's two descriptions. */
export interface PluginProjectSchemaInspector {
  scratch(): PluginRuntimeDatabase & { close(): void };
  objects(db: PluginRuntimeDatabase): readonly PluginSchemaObject[];
  shape(db: PluginRuntimeDatabase): PluginSchemaShape;
}

export interface PluginProjectDatabaseRecord {
  readonly plugin_id: string;
  readonly version: number;
  /** The tables and indexes the declaration made, by name; SQLite's own indexes for keys are not listed. */
  readonly objects: readonly string[];
  readonly created_at: string;
}

/** What a declaration makes, tried on an empty database: its tables, its objects by name, and their shape. */
interface DeclaredSchema { readonly tables: readonly string[]; readonly objects: readonly string[]; readonly shape: PluginSchemaShape["tables"] }

const invalid = (message: string) => pluginProjectDatabaseErrors.declaration_invalid(message, { key: "common.error.invalid" });
/** SQLite folds only ASCII letters when it compares names. */
const fold = (name: string) => name.replace(/[A-Z]/gu, letter => letter.toLowerCase());

/** Pure, bounded lexical validation via shared SDK SSOT. The package reader uses this without executing any SQLite. */
export function assertPluginHomeSchema(schema: string): void {
  const problems = partitionSchemaProblems("databases.partition", schema);
  if (problems.length > 0) throw invalid("Partition schema failed declaration checks");
}

/** Validates a plugin library schema on an empty scratch database. */
export function inspectPluginHomeSchema(declaration: PluginDatabaseDeclaration, inspector: PluginProjectSchemaInspector): DeclaredSchema {
  assertPluginHomeSchema(declaration.schema);
  return inspectSchema(declaration.schema, inspector);
}

function inspectSchema(schema: string, inspector: PluginProjectSchemaInspector): DeclaredSchema {
  const scratch = inspector.scratch();
  let objects: readonly PluginSchemaObject[], shape: PluginSchemaShape;
  try {
    try { scratch.exec(schema); } catch { throw invalid("Plugin schema failed on an empty database"); }
    objects = inspector.objects(scratch);
    shape = inspector.shape(scratch);
  } finally { scratch.close(); }
  for (const object of objects) {
    if (object.type !== "table" && object.type !== "index") throw invalid(`Plugin schema contains unsupported object type ${object.type}`);
    if (fold(object.name) === "sqlite_sequence") throw invalid("Plugin schema must not use AUTOINCREMENT");
    if (!object.automatic && fold(object.name).startsWith("sqlite_")) throw invalid("Plugin schema uses a reserved sqlite_ name");
  }
  const tables = objects.filter(object => object.type === "table").map(object => object.name);
  const own = new Set(tables.map(fold));
  for (const described of Object.values(shape.tables)) {
    for (const key of described.foreign_keys) {
      if (!own.has(fold(key.table))) {
        throw invalid("Foreign key references a table outside the plugin schema");
      }
    }
  }
  return { tables, objects: objects.filter(object => !object.automatic).map(object => object.name).sort(), shape: shape.tables };
}
