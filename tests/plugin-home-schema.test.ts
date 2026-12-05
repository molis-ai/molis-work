import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { HomePluginDatabaseDeclaration, PluginManifest, PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import { assertPluginHomeSchema, inspectPluginHomeSchema, inspectPluginProjectSchema, type PluginProjectSchemaInspector } from "@molis-ai/molis-work-plugin-runtime";
import { describeSqliteSchema, homeSqlitePath, listSqliteObjects } from "@molis-ai/molis-work-storage";
import { homeStores, installedLibrarySnapshots, pluginInstallActions } from "@molis-ai/molis-work-app-local-host";
import { newPublisher, packageFiles, payloadOf, signedPackage, type PackageFiles } from "./fixtures/code-package.js";
import { fixture, person, ref } from "./fixtures/home-sandbox.js";

// A package's own library (`databases.partition`) is checked before it is installed: the same lexical and DDL rules as the platform's
// Home declarations (`inspectPluginHomeSchema`), without the project's `project_root` exception, run on a scratch database in memory.

const declaration: HomePluginDatabaseDeclaration = { store_name: "schema-probe", version: 1, schema: "CREATE TABLE own_rows (id INTEGER PRIMARY KEY, text TEXT);",
  read_permission: "own:read", write_permission: "own:write" };
const inspector: PluginProjectSchemaInspector = { scratch: () => new DatabaseSync(":memory:"), objects: listSqliteObjects, shape: describeSqliteSchema };
const invalid = { code: "plugin.project_database.declaration_invalid" };

test("RAC2866 Home lexical checks reject non-CREATE statements before scratch execution, while quoted and commented semicolons keep their SQLite meaning", () => {
  let scratched = false;
  const unused = { ...inspector, scratch() { scratched = true; return inspector.scratch(); } };
  for (const schema of [
    "ATTACH DATABASE '/tmp/no' AS other;", "DETACH DATABASE other;", "PRAGMA journal_mode = OFF;",
    "CREATE VIEW v AS SELECT 1;", "CREATE VIRTUAL TABLE v USING fts5(body);",
    "CREATE TRIGGER t AFTER INSERT ON own_rows BEGIN SELECT 1; END;",
    "CREATE TABLE main.own_rows (id);", 'CREATE TABLE "main"."own_rows" (id);',
    "CREATE TABLE made AS SELECT 1;", "CREATE TABLE own_rows (id); PRAGMA user_version=2;",
    "CREATE TABLE own_rows (id); /* not closed", "CREATE TABLE own_rows (id TEXT DEFAULT 'not closed);",
  ]) assert.throws(() => inspectPluginHomeSchema({ ...declaration, schema }, unused), invalid, schema);
  assert.equal(scratched, false, "no rejected statement reaches even an empty database");
  const schema = `-- ; CREATE is only a comment\nCREATE TABLE "own;rows" (id INTEGER PRIMARY KEY, text TEXT DEFAULT 'a;''b');
    /* ; DROP TABLE is only a comment */ CREATE INDEX "own;index" ON "own;rows"(text);`;
  assert.deepEqual(inspectPluginHomeSchema({ ...declaration, schema }, inspector).objects, ["own;index", "own;rows"]);
});

test("RAC2866 Home has no project_root foreign-key exception; PLIB-03's project wrapper keeps it", () => {
  const schema = "CREATE TABLE own_rows (project_id TEXT REFERENCES project_root(project_id));";
  assert.throws(() => inspectPluginHomeSchema({ ...declaration, schema }, inspector), invalid);
  assert.deepEqual(inspectPluginProjectSchema({ ...declaration, schema }, inspector).tables, ["own_rows"]);
  assert.doesNotThrow(() => inspectPluginHomeSchema({ ...declaration, schema: "CREATE TABLE parent(id PRIMARY KEY); CREATE TABLE child(id REFERENCES parent(id));" }, inspector));
  assert.throws(() => inspectPluginHomeSchema({ ...declaration, schema: "CREATE TABLE own_rows (id INTEGER PRIMARY KEY AUTOINCREMENT);" }, inspector), invalid);
});

test("RAC2866 the 262144 UTF-8 byte and 128 explicit CREATE boundaries are enforced before scratch, without imposing them on project declarations", () => {
  const prefix = declaration.schema + "/*汉";
  const exact = prefix + "x".repeat(262144 - Buffer.byteLength(prefix) - 2) + "*/";
  assert.equal(Buffer.byteLength(exact), 262144);
  assert.doesNotThrow(() => assertPluginHomeSchema(exact));
  assert.doesNotThrow(() => inspectPluginHomeSchema({ ...declaration, schema: exact }, inspector));
  assert.throws(() => assertPluginHomeSchema(exact + " "), invalid);
  const statements = Array.from({ length: 128 }, (_, i) => `CREATE TABLE own_${i}(id INTEGER PRIMARY KEY);`).join("\n");
  assert.equal(inspectPluginHomeSchema({ ...declaration, schema: statements }, inspector).tables.length, 128);
  const oneMore = statements + "CREATE TABLE own_128(id);";
  let scratched = false;
  assert.throws(() => inspectPluginHomeSchema({ ...declaration, schema: oneMore }, { ...inspector, scratch() { scratched = true; return inspector.scratch(); } }), invalid);
  assert.equal(scratched, false);
  assert.equal(inspectPluginProjectSchema({ ...declaration, schema: oneMore }, inspector).tables.length, 129);
});

test("RAC2866 a code package whose library DDL is refused is refused at the Host's preview, whoever signed it, and makes no library, ledger or change outside it", async t => {
  const h = await fixture(t), sentinel = join(h.home, "sentinel");
  writeFileSync(sentinel, "keep");
  // The Host lays out its own Home folders on its first project call; the comparison starts after that.
  await h.projectClient().discover(person());
  // A refusal leaves its one content-free diagnostic line under logs/; nothing else may appear.
  const entries = () => readdirSync(h.home).filter(name => name !== "logs").sort();
  const before = entries();
  const library = (schema: string) => (_files: PackageFiles, manifest: PluginManifest) => {
    manifest.databases = { partition: { ...declaration, schema, read_permission: "storage:private", write_permission: "storage:private" } };
  };
  // DDL the SDK refuses lexically cannot be signed; the Host still reads the Manifest of an unsigned payload before its signature. DDL that
  // passes the lexical check (a foreign key out of the library) is signed by its author and refused only by the Host's scratch inspection.
  const bundleOf = (schema: string): PluginPackageBundle => {
    try { return signedPackage(newPublisher(), library(schema)); } catch (error) {
      assert.equal((error as { code?: string }).code, "plugin.manifest_invalid", schema);
      const { files, manifest } = packageFiles("example", library(schema));
      return { payload: payloadOf(manifest, files), signature: null, publisher_key: null };
    }
  };
  for (const schema of ["CREATE TABLE own_rows(id); ATTACH DATABASE '/tmp/forbidden' AS stolen;",
    "CREATE TABLE own_rows(id REFERENCES project_root(project_id));", "CREATE TABLE own_rows(id REFERENCES someone_else(id));"]) {
    await assert.rejects(h.projectClient().invoke(person(), ref(pluginInstallActions.preview), { bundle: bundleOf(schema) }),
      (error: { code?: string }) => ["plugin.manifest_invalid", invalid.code].includes(error.code ?? ""), schema);
    assert.equal(existsSync(homeSqlitePath(h.home, declaration.store_name)), false);
    assert.deepEqual(installedLibrarySnapshots(h.home, homeStores()), [], "no ledger owner is written for a refused library");
    assert.deepEqual(entries(), before, "nothing new in the Home");
    assert.equal(readFileSync(sentinel, "utf8"), "keep");
  }
});
