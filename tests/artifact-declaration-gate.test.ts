import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DEMO_PROJECT_ID, LocalProjectDatabase, MolisWorkLocalHost, bindProjectArtifacts, molisWorkHostProjectReference, resolveWebControlToken, seedDemoBoard, openProjectVersionStores } from "@molis-ai/molis-work-app-local-host";
import { createCodingPlugin } from "@molis-ai/molis-work-plugin-coding";
import { pagesManifest } from "@molis-ai/molis-work-plugin-pages";
import { withMolisWorkProjectCatalog as withCatalog } from "@molis-ai/molis-work-app-desktop";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { pinnedArtifact } from "./fixtures/artifacts.js";
import { keepLibraryVersion } from "./fixtures/library-versions.js";

const controlToken = "artifact-declaration-gate-control-token-0123456789";
const coding = { plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", plugin_version: "1.20.0", binding_signature: "4195638c-0ef3-4d89-9f95-e97baad5e8c8" };
const pages = { plugin_id: "94020ba8-1177-4976-a21a-f2ee58b702e2", plugin_version: "1.0.0", binding_signature: "official-pages-binding" };
const write = (artifact_id: string, artifact_type_id: string, producer: typeof coding, title: string) => ({ project_id: DEMO_PROJECT_ID, actor_id: "fixture",
  artifact_id, version: 1, artifact_type_id, schema_version: 1, producer, content: { kind: "inline" as const, payload: { title } },
  ...pinnedArtifact(title, { kind: "fixture", id: artifact_id }, "1") });
/** The same version as a 成果: a reference to the body the 成果库 keeps (batch 111-3b), so `keepLibraryVersion` takes the body as `payload`. */
const kept = ({ content, ...fields }: ReturnType<typeof write>) => ({ ...fields, payload: content.payload });

async function fixture(t: test.TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "molis-work-artifact-declarations-"));
  const databasePath = join(directory, "fixture.db");
  await new MolisWorkLocalHost({ homeDirectory: directory, completeText: null }).close();
  seedDemoBoard(databasePath);
  const store = new LocalProjectDatabase(databasePath);
  const library = openProjectVersionStores(store);
  const server = createMolisWorkWebServer({ databasePath, projectId: DEMO_PROJECT_ID, homeDirectory: directory, controlToken });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  t.after(async () => { await new Promise<void>(resolve => server.close(() => resolve())); store.close(); await rm(directory, { recursive: true, force: true }); });
  await (await fetch(origin + "/health")).text();
  return { store, library, origin, home: directory };
}

// specs/artifact-positioning A7: what a built-in plugin writes must match what its Manifest declares, store by store,
// and requires a bound project supervisor just like any external plugin.
test("a built-in plugin writes only the types its Manifest declares, each to the store it declares it for", async t => {
  const { store, library, home } = await fixture(t);
  // Without a supervisor bound to this project, even a built-in plugin is refused identically to an external plugin.
  assert.throws(() => library.processItems.commands.registerVersion(write("changeset-unsupervised", "workspace.run-changeset.v1", coding, "变更集")), { code: "artifacts.artifact.type_undeclared", kind: "invalid", text_key: "common.error.invalid",
      details: { artifact_type_id: "workspace.run-changeset.v1", producer_plugin_id: coding.plugin_id } });
  const codingManifest = createCodingPlugin().manifest;
  const unbind = bindProjectArtifacts(store.db, {
    alive: () => true,
    effectiveManifests: () => [codingManifest, pagesManifest],
    knownPluginIds: () => [codingManifest.plugin_uuid, pagesManifest.plugin_uuid],
  });
  t.after(unbind);
  // Pages declares documents as 成果 and nothing else.
  await assert.rejects(keepLibraryVersion(home, library.artifacts, kept(write("pages-stray", "io.molis.work.pages.outline", pages, "未声明"))), { code: "artifacts.artifact.type_undeclared" });
  // Coding's change set is a process item; its report is a 成果. Neither goes to the other store.
  await assert.rejects(keepLibraryVersion(home, library.artifacts, kept(write("changeset-in-library", "workspace.run-changeset.v1", coding, "变更集"))), { code: "artifacts.artifact.type_undeclared" });
  assert.throws(() => library.processItems.commands.registerVersion(write("report-as-process", "coding.report.v1", coding, "报告")), { code: "artifacts.artifact.type_undeclared" });
  assert.equal(library.artifacts.query.listArtifacts(DEMO_PROJECT_ID).filter(item => ["pages-stray", "changeset-in-library"].includes(item.artifact_id)).length, 0);
  assert.equal(library.processItems.commands.registerVersion(write("changeset-ok", "workspace.run-changeset.v1", coding, "变更集")).replayed, false);
  // A plugin not installed in this project's supervisor is refused.
  const installed = { plugin_id: "9c02db83-9fd2-4388-bb7c-330a04f47e14", plugin_version: "1.0.0", binding_signature: "installed-binding" };
  await assert.rejects(keepLibraryVersion(home, library.artifacts, kept(write("installed-1", "com.example.note", installed, "安装的插件"))), { code: "artifacts.artifact.type_undeclared" });
});

test("process items never reach the 成果库, the side panel's files or the system search", { timeout: 60_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "molis-work-process-items-hidden-"));
  const project = await withCatalog({ homeDirectory: home }, catalog => catalog.createProject({ display_name: "过程项", actor_id: "owner" }));
  await withCatalog({ homeDirectory: home }, catalog => assert.throws(() => catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: "artifacts", actor_id: "owner" }), (error: unknown) => error instanceof Error && "code" in error && error.code === "catalog.plugin_not_found"));
  const ref = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  const token = resolveWebControlToken({ homeDirectory: home });
  const server = createMolisWorkWebServer({ homeDirectory: home, localHost: host, controlToken: token });
  try {
    const at = (input: ReturnType<typeof write>) => ({ ...input, project_id: project.project_id });
    await host.withProject(ref, async runtime => {
      const codingManifest = createCodingPlugin().manifest;
      const unbind = bindProjectArtifacts(runtime.store.db, {
        alive: () => true,
        effectiveManifests: () => [codingManifest],
        knownPluginIds: () => [codingManifest.plugin_uuid],
      });
      try {
        runtime.processItems.commands.registerVersion(at(write("coding-changeset:s:r", "workspace.run-changeset.v1", coding, "过程项甲乙丙")));
        // A 成果 with a title of the same shape is the positive control: every list below does show 成果.
        await keepLibraryVersion(home, runtime.artifacts, { ...kept(at(write("coding-report:s:r", "coding.report.v1", coding, "成果甲乙丙"))),
          payload: { title: "成果甲乙丙", body: "成果甲乙丙", summary: "成果甲乙丙" } });
      } finally {
        unbind();
      }
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); assert.ok(address && typeof address === "object");
    const base = `http://127.0.0.1:${address.port}`, origin = `${base}/projects/${project.project_id}`;
    const json = async (path: string, init?: RequestInit) => JSON.stringify(await (await fetch(origin + path, init)).json());

    const library = await json("/api/artifacts/versions");
    assert.match(library, /成果甲乙丙/);
    assert.doesNotMatch(library, /过程项甲乙丙|coding-changeset/);

    const sources = JSON.parse(await json("/api/side/files/sources")).sources as Array<{ id: string }>;
    const files: string[] = [];
    for (const source of sources) files.push(await json(`/api/side/files/entries?source=${encodeURIComponent(source.id)}`));
    assert.match(files.join("\n"), /成果甲乙丙/);
    assert.doesNotMatch(files.join("\n"), /过程项甲乙丙|coding-changeset/);

    const headers = { "content-type": "application/json", origin: base, "x-molis-work-control-token": token };
    const search = (query: string) => json("/api/search/query", { method: "POST", headers: { ...headers, "x-molis-work-idempotency-key": randomUUID() },
      body: JSON.stringify({ query, scope: "project", limit: 20 }) });
    assert.match(await search("成果甲乙丙"), /成果甲乙丙/);
    assert.doesNotMatch(await search("过程项甲乙丙"), /过程项甲乙丙/);
  } finally {
    await new Promise<void>(resolve => server.listening ? server.close(() => resolve()) : resolve());
    await host.close();
    await rm(home, { recursive: true, force: true });
  }
});
