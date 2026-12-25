import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ProjectPluginInstalledView } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host";
import { ownerFilesRoot } from "../apps/local-host/dist/plugin-owner-files.js";
import { PLUGIN_STUDIO_PROVIDER_ID, StudioDrafts, type StudioDraft, type StudioQaState } from "@molis-ai/molis-work-plugin-studio";
import { person, sandboxTimeout } from "./fixtures/home-sandbox.js";
import { openTestHome } from "./fixtures/test-home.js";

test("114-1 one package of a draft goes into a project and into the personal space, each with data of its own", sandboxTimeout, async t => {
  const home = await openTestHome(t), project = await home.createProject("读书");
  const call = <T>(capability_id: string, input: object) => home.host.homeActionClient().invoke({ ...person(PERSONAL_SPACE_PROJECT_ID), project_id: null }, { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: `plugin_builder.${capability_id}` }, input) as Promise<T>;
  const { draft } = await call<{ draft: StudioDraft }>("drafts.create", { title: "书单" });
  const folder = new StudioDrafts(home.home, () => ownerFilesRoot(home.home, PERSONAL_SPACE_PROJECT_ID)).folders(draft.build_uuid).draft;
  const action = (capability_id: string, effect: "read" | "local_write", input_schema: object) => ({ capability_id, operation: effect === "read" ? "query" : "command", action: { title: capability_id, description: capability_id, kind: effect === "read" ? "query" : "operation",
    scope: "project", effect, audiences: ["user"], permissions: [], subject_kinds: [], input_schema, output_schema: { type: "object" } } });
  writeFileSync(join(folder, "manifest.json"), JSON.stringify({ plugin_uuid: draft.plugin_uuid, name: "书单", entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
    permissions: [{ permission: "storage:private", reason: "books" }, { permission: "books:read", reason: "books" }, { permission: "books:write", reason: "books" }], artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
    databases: { partition: { version: 1, schema: "CREATE TABLE IF NOT EXISTS books (id INTEGER PRIMARY KEY, title TEXT NOT NULL)", read_permission: "books:read", write_permission: "books:write" } },
    actions: [action("books.add", "local_write", { type: "object", properties: { title: { type: "string", minLength: 1 } }, required: ["title"] }), action("books.list", "read", { type: "object" })] }));
  writeFileSync(join(folder, "src/index.ts"), `export default { start(context: any) { const db = context.services.database; return { views: [], actions: [
    { capability_id: "books.add", version: 1, async handle(_caller: any, input: any) { await db.transaction((tx: any) => tx.run("INSERT INTO books (title) VALUES (?)", [input.title])); return {}; } },
    { capability_id: "books.list", version: 1, handle() { return { titles: db.all("SELECT title FROM books ORDER BY id").map((row: any) => row.title) }; } },
  ] }; } };\n`);
  const built = await call<{ ok: boolean; version: string; errors: unknown[] }>("build", { build_uuid: draft.build_uuid });
  assert.deepEqual(built.errors, []);
  const { bundle, build_ok, qa } = await call<{ bundle: PluginPackageBundle; build_ok: boolean; qa: StudioQaState }>("package", { build_uuid: draft.build_uuid });
  assert.equal(build_ok, true);
  assert.deepEqual(qa, { version: built.version, requirements: [] }, "nothing was asked to be verified, and that keeps nobody from installing");

  const spaces = [project.project_id, PERSONAL_SPACE_PROJECT_ID];
  for (const space of spaces) {
    const base = `/projects/${encodeURIComponent(space)}/api/plugin-trust`;
    const { preview_id } = await home.web.post<{ preview_id: string }>(`${base}/install/preview`, { bundle });
    await home.web.post(`${base}/install/confirm`, { preview_id, consent: true });
    const { plugins } = await home.web.get<{ plugins: ProjectPluginInstalledView[] }>(`${base}/overview`);
    assert.equal(plugins.find(item => item.plugin_id === draft.plugin_uuid)?.state, "running", space);
  }
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home.home });
  t.after(() => catalog.close());
  const referenceOf = (space: string) => space === project.project_id ? project.reference : molisWorkHostProjectReference({ projectId: space, databasePath: catalog.getProject(space).database_path });
  const own = (space: string, name: string, input: object) => home.host.actionClient(referenceOf(space)).invoke(person(space), { provider_id: draft.plugin_uuid, capability_id: name }, input);
  for (const space of spaces) await own(space, "books.add", { title: space });
  for (const space of spaces) assert.deepEqual(await own(space, "books.list", {}), { titles: [space] });
});
