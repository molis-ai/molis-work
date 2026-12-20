import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openImagesDatabase } from "./fixtures/plugin-home-stores.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import { imagesManifest } from "@molis-ai/molis-work-plugin-images";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionClient, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  PLUGIN_DATA_EXPORT_FORMAT, PLUGIN_DATA_EXPORT_PERMISSION, PLUGIN_PACKAGE_FILES, pluginDataActions,
  type PluginDataExportResult, type PluginDataSectionDeclaration, type PluginManifest, type PluginPackageBundle,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import { PAGES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-pages";
import { CODING_PLUGIN_ID } from "@molis-ai/molis-work-plugin-coding";
import { partitionPluginScope, pluginInstallActions } from "@molis-ai/molis-work-app-local-host";
import { addProjectPlugin } from "@molis-ai/molis-work-test-kit/local-host-http";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { packageAuthor, codeBundle, type PackageFiles } from "./fixtures/code-package.js";
import { sandboxTimeout, operationsOf, person, ref, refused } from "./fixtures/home-sandbox.js";
import { openTestHome } from "./fixtures/test-home.js";

/** An offered action by the last part of its id (`notes.list` for `<plugin>.notes.list`): a code package's actions carry no `local_id`. */
const operate = (client: ActionClient, caller: ActionCallContext, views: readonly ActionView[], name: string, input: unknown) => {
  const view = views.find(item => item.capability_id.endsWith('.' + name));
  assert.ok(view, `${name} is offered`);
  return client.invoke(caller, { capability_id: view.capability_id, provider_id: view.provider.provider_id }, input);
};

// Audit #7 (PEQ-09): built-in and installed third-party plugins both expose their declared business data
// sections through `plugins.data.sections@1` and read-only `plugins.data.export@1` in the same format.

const THIRD_PARTY_ID = "5e66b395-880b-4d92-bfcc-971e584be24b";
const SCHEMA = "CREATE TABLE tp_items (id INTEGER PRIMARY KEY, label TEXT NOT NULL); CREATE TABLE sample_replica_notes (n INTEGER, s TEXT, b BLOB);";
const ACTIONS = { add: "exportable.items.add", list: "exportable.items.list" } as const;
const DATABASE = { version: 1, schema: SCHEMA, read_permission: "tp:read", write_permission: "tp:write" };
const FILES = { entries: [{ name: "notes", kind: "directory" as const }], read_permission: "owner-files:read", write_permission: "owner-files:write" };
const CODE = `const ADD = ${JSON.stringify(ACTIONS.add)}, LIST = ${JSON.stringify(ACTIONS.list)};
const bytesOf = base64 => Uint8Array.from(atob(base64), char => char.charCodeAt(0));
export default {
  start(context) {
    const services = context.services;
    return { views: [], actions: [
      { capability_id: ADD, version: 1, handle: async (caller, input) => {
        await services.database.transaction(caller.beforeEffect, tx => { tx.run("INSERT INTO tp_items(label) VALUES (?)", [input.label]); tx.run("INSERT INTO sample_replica_notes VALUES (9007199254740993, '9007199254740993', X'0102')", []); });
        if (input.fileBase64) await services.ownerFiles.write(writer => { writer.mkdir("notes"); writer.writeFile("notes/hello.txt", bytesOf(input.fileBase64), "create"); });
        return true;
      } },
      { capability_id: LIST, version: 1, handle: () =>
        services.database.all("SELECT CAST(id AS TEXT) AS id, label FROM tp_items ORDER BY id").map(row => ({ id: String(row.id), label: String(row.label) })) },
    ] };
  },
};
`;

/** A code package that keeps its items in its own partition library (`databases.partition`) and a note in its declared files (`owner_files`). */
function exportablePackage(): PluginPackageBundle {
  return codeBundle(packageAuthor(), (files: PackageFiles, manifest: PluginManifest) => {
    const common = { scope: "project", audiences: ["user", "agent", "workflow", "mcp"], subject_kinds: [] } as const;
    Object.assign(manifest, {
      name: "Exportable Notes",
      permissions: ["storage:private", DATABASE.read_permission, DATABASE.write_permission, FILES.read_permission, FILES.write_permission]
        .map(permission => ({ permission, reason: "导出样例" })),
      databases: { partition: DATABASE },
      owner_files: FILES,
      actions: [
        { capability_id: ACTIONS.add, operation: "command", action: { ...common, title: "Add an item", description: "Keep one more item.", kind: "operation", effect: "local_write",
          permissions: ["storage:private", DATABASE.write_permission, FILES.write_permission],
          input_schema: { type: "object", properties: { label: { type: "string", maxLength: 100 }, fileBase64: { type: "string", maxLength: 400 } }, required: ["label"] },
          output_schema: { type: "boolean" } } },
        { capability_id: ACTIONS.list, operation: "query", action: { ...common, title: "List items", description: "Read the items.", kind: "query", effect: "read",
          permissions: ["storage:private", DATABASE.read_permission], input_schema: { type: "object", properties: {} },
          output_schema: { type: "array", items: { type: "object", properties: { id: { type: "string" }, label: { type: "string" } }, required: ["id", "label"] } } } },
      ],
    });
    files[PLUGIN_PACKAGE_FILES.entry] = CODE;
  }, { pluginId: THIRD_PARTY_ID });
}

test("Audit #7 plugins.data.sections and plugins.data.export serve built-in and installed third-party plugins through the same contract", sandboxTimeout, async t => {
  const home = await openTestHome(t);
  const projectA = await home.createProject("Export A");
  const projectB = await home.createProject("Export B");
  const projectClient = home.host.actionClient(projectA.reference);
  const homeClient = home.host.homeActionClient();

  const installCaller = { ...person(), project_id: projectA.project_id };
  const preview = await projectClient.invoke(installCaller, ref(pluginInstallActions.preview), { bundle: exportablePackage() }) as { preview_id: string };
  await projectClient.invoke(installCaller, ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });

  const prefixA = `/projects/${encodeURIComponent(projectA.project_id)}`;
  const overview = await home.web.get<{ plugins: Array<{ plugin_id: string; install_id: string }> }>(`${prefixA}/api/plugin-trust/overview`);
  assert.ok(overview.plugins.find(row => row.plugin_id === THIRD_PARTY_ID)?.install_id, "installing granted every declared permission");

  const projectCaller: ActionCallContext = {
    actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: projectA.project_id,
    permissions: ["storage:private", DATABASE.read_permission, DATABASE.write_permission, FILES.read_permission, FILES.write_permission, PLUGIN_DATA_EXPORT_PERMISSION],
  };
  const homeCaller: ActionCallContext = {
    actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: null,
    permissions: [PLUGIN_DATA_EXPORT_PERMISSION],
  };

  // Write one row into the installed third-party plugin's project database and one declared owner file.
  const views = await operationsOf(projectClient, projectCaller, THIRD_PARTY_ID);
  assert.equal(await operate(projectClient, projectCaller, views, "items.add", {
    label: "from-third-party", fileBase64: Buffer.from("hello-owner-file", "utf8").toString("base64"),
  }), true);
  assert.deepEqual(await operate(projectClient, projectCaller, views, "items.list", {}), [{ id: "1", label: "from-third-party" }]);

  // List sections: both built-in Pages (its partition library) and the installed third-party plugin are discovered.
  const listed = await projectClient.invoke(projectCaller, ref(pluginDataActions.sections), {}) as {
    sections: PluginDataSectionDeclaration[];
  };
  assert.ok(listed.sections.some(section => section.plugin_id === PAGES_PLUGIN_ID && section.scope === "project"));
  assert.ok(listed.sections.some(section => section.plugin_id === THIRD_PARTY_ID && section.scope === "project" && section.tables.includes("tp_items") && section.files.includes("notes")));

  // Export built-in Pages data in the standard format.
  const pagesExport = await projectClient.invoke(projectCaller, ref(pluginDataActions.export), {
    plugin_id: PAGES_PLUGIN_ID, project_id: projectA.project_id,
  }) as PluginDataExportResult;
  assert.equal(pagesExport.format, PLUGIN_DATA_EXPORT_FORMAT);
  assert.equal(pagesExport.version, 1);
  assert.equal(pagesExport.plugin_id, PAGES_PLUGIN_ID);
  assert.equal(pagesExport.project_id, projectA.project_id);
  assert.ok(pagesExport.sections.length > 0);

  // Export installed third-party plugin data in the exact same format and verify rows + owner_files match.
  const tpExport = await projectClient.invoke(projectCaller, ref(pluginDataActions.export), {
    plugin_id: THIRD_PARTY_ID, project_id: projectA.project_id,
  }) as PluginDataExportResult;
  assert.equal(tpExport.format, PLUGIN_DATA_EXPORT_FORMAT);
  assert.equal(tpExport.version, 1);
  assert.equal(tpExport.plugin_id, THIRD_PARTY_ID);
  assert.equal(tpExport.project_id, projectA.project_id);
  assert.equal(tpExport.sections.length, 1);
  const tpItems = (tpExport.sections[0]!.items as Array<{ table: string; rows: Array<Record<string, unknown>> }>).find(item => item.table === "tp_items");
  const samples = (tpExport.sections[0]!.items as Array<{ table: string; rows: unknown[] }>).find(item => item.table === "sample_replica_notes");
  assert.deepEqual(samples?.rows, [{ n: { integer: "9007199254740993" }, s: "9007199254740993", b: { base64: "AQI=" } }]);
  assert.ok(tpItems, "exported tp_items table");
  assert.deepEqual(tpItems.rows.map(row => row.label), ["from-third-party"]);
  const ownerFile = tpExport.sections[0]!.files?.find(file => file.path === "notes/hello.txt");
  assert.ok(ownerFile, "P2-10: declared owner_files entry exported");
  assert.equal(Buffer.from(ownerFile.content_base64 ?? "", "base64").toString("utf8"), "hello-owner-file");

  // P1-2: project-bound caller requesting a different real project_id is refused with actions.scope_mismatch.
  await assert.rejects(
    projectClient.invoke(projectCaller, ref(pluginDataActions.sections), { project_id: projectB.project_id }),
    refused("actions.scope_mismatch"),
  );
  await assert.rejects(
    projectClient.invoke(projectCaller, ref(pluginDataActions.export), { plugin_id: THIRD_PARTY_ID, project_id: projectB.project_id }),
    refused("actions.scope_mismatch"),
  );
  await assert.rejects(
    projectClient.invoke({ ...projectCaller, assert_authority_current: () => { throw new Error("revoked-caller"); } },
      ref(pluginDataActions.export), { plugin_id: THIRD_PARTY_ID, project_id: projectA.project_id }),
    /revoked-caller/,
  );

  // P2-10 (decision 70, batch 113): the export holds every row however many there are; it no longer stops at 5000.
  const tpDbPath = partitionPluginScope(home.home, projectA.project_id, THIRD_PARTY_ID, THIRD_PARTY_ID).libraryPath();
  const db = openTestSqlite(tpDbPath, { fileMustExist: true });
  try {
    db.exec("BEGIN");
    const insert = db.prepare("INSERT INTO tp_items(label) VALUES (?)");
    for (let i = 0; i < 5005; i += 1) insert.run(`row-${i}`);
    db.exec("COMMIT");
  } finally { db.close(); }
  const wholeExport = await projectClient.invoke(projectCaller, ref(pluginDataActions.export), {
    plugin_id: THIRD_PARTY_ID, project_id: projectA.project_id,
  }) as PluginDataExportResult;
  assert.deepEqual(Object.keys(wholeExport.sections[0]!).sort(), ["files", "items", "plugin_id", "schema_version", "section_id", "title"]);
  const wholeItems = (wholeExport.sections[0]!.items as Array<{ table: string; rows: unknown[] }>).find(item => item.table === "tp_items");
  assert.equal(wholeItems?.rows.length, 5006, "P2-10: the row written before and all 5005 written now");

  // Project-only plugin without project_id is refused; unknown plugin_id is refused; Home-scoped Shelf owner_files refused under project scope.
  const refusal = (code: string, key: string) => (error: unknown) => error instanceof ActionError && error.code === code && error.text_key === key;
  assert.ok(listed.sections.some(section => section.plugin_id === "system.shelf" && section.scope === "home"), "P1-2: Shelf sections are home-scoped");
  await assert.rejects(
    projectClient.invoke(projectCaller, ref(pluginDataActions.export), { plugin_id: "system.shelf", project_id: projectA.project_id }),
    refusal("actions.scope_mismatch", "workbench.plugin-data.error.shared-data"),
  );
  await assert.rejects(
    homeClient.invoke(homeCaller, ref(pluginDataActions.export), { plugin_id: CODING_PLUGIN_ID }),
    refusal("host.plugin_data_project_required", "workbench.plugin-data.error.project-required"),
  );
  await assert.rejects(
    homeClient.invoke(homeCaller, ref(pluginDataActions.export), { plugin_id: "05886b24-0ec3-48a5-b7c3-708cee407978" }),
    refusal("host.plugin_data_not_found", "workbench.plugin-data.error.plugin-not-found"),
  );
});

test("UPP-06 B2R-06 Images data export reads owner files only from the requested partition's installation", async t => {
  const home = await openTestHome(t), project = await home.createProject("Pictures", [builtinPluginUuid("images")]);
  await addProjectPlugin(home.web, "personal", builtinPluginUuid("images"));
  const client = home.host.homeActionClient();
  const caller: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: null, permissions: [PLUGIN_DATA_EXPORT_PERMISSION] };
  for (const partition of ["personal", project.project_id]) {
    const dir = join(partitionRoot(home.home, partition), "plugin-files", imagesManifest.plugin_uuid, "assets");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "same-name.png"), partition);
    const db = openImagesDatabase(home.home, partition);
    try {
      db.prepare(`INSERT INTO jobs (id,request_id,input_hash,connection_id,connection_name,api_format,model,prompt,size,aspect_ratio,status,images_json,error,created_at)
        VALUES ('job','request','digest','service','Test','openai-images','test',?,'auto','1:1','completed','[]','',?)`)
        .run("image for " + partition, new Date().toISOString());
    } finally { db.close(); }
  }
  for (const partition of ["personal", project.project_id]) {
    const snapshot = await client.invoke(caller, ref(pluginDataActions.export), { plugin_id: imagesManifest.plugin_uuid, project_id: partition }) as PluginDataExportResult;
    assert.deepEqual(snapshot.sections.flatMap(section => section.files ?? []).map(file => [file.path, Buffer.from(file.content_base64!, "base64").toString()]),
      [["assets/same-name.png", partition]]);
    const jobs = snapshot.sections.flatMap(section => section.items).find(item =>
      typeof item === "object" && item !== null && "table" in item && item.table === "jobs") as { rows: { prompt: string }[] };
    assert.deepEqual(jobs.rows.map(row => row.prompt), ["image for " + partition]);
  }
  // An empty directory outside the requesting partition is not one of its readable libraries.
  const libraries = join(partitionRoot(home.home, project.project_id), "libraries");
  const other = join(home.home, "empty-export-fixture");
  await mkdir(other);
  await rename(libraries, libraries + ".saved");
  await symlink(other, libraries, "dir");
  await assert.rejects(client.invoke(caller, ref(pluginDataActions.export),
    { plugin_id: imagesManifest.plugin_uuid, project_id: project.project_id }), { code: "actions.forbidden" });

  // C-11: readPartitionLibraryItems refuses a partition library carrying a foreign space even if storage-space.json is absent.
  await rm(libraries, { force: true });
  await rename(libraries + ".saved", libraries);
  await rm(join(home.home, "storage-space.json"), { force: true });
  await assert.rejects(client.invoke(caller, ref(pluginDataActions.export),
    { plugin_id: imagesManifest.plugin_uuid, project_id: project.project_id }), { code: "actions.forbidden" });

  // PR-01: direct local person check rejects scene_binding and non-human principals even with audience: "user".
  for (const [label, extra] of [
    ["scene_binding", { scene_binding: { scene_id: "s1", binding_id: "b1" } }],
    ["system principal", { principal: { kind: "system", subsystem: "scheduler" } }],
    ["plugin principal", { principal: { kind: "plugin", plugin_uuid: imagesManifest.plugin_uuid } }],
  ] as const) {
    await assert.rejects(
      client.invoke({ ...caller, ...extra } as ActionCallContext, ref(pluginDataActions.sections), {}),
      { code: "actions.forbidden" },
      label,
    );
  }
});
