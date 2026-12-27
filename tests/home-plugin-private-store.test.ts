import { pageText } from "./fixtures/page-text.js";
import { platformDocuments } from "./fixtures/frame-documents.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { describeSqliteSchema, homeSqlitePath, personalStorageSpace, releaseHeldHomeSqlite } from "@molis-ai/molis-work-storage";
import { goalsActions } from "@molis-ai/molis-work-plugin-goals";
import { openHomePluginStore, projectActionAvailability, readPartitionPrivateValues } from "@molis-ai/molis-work-app-local-host/testing";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { grantHomeProbe, homeProbe, person, serveHomeRuntime } from "./fixtures/home-runtime.js";

const runtimePath = (home: string) => homeSqlitePath(home, "home");
function readStore(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try { return { schema: describeSqliteSchema(db),
    installs: db.prepare("SELECT install_id, record_json FROM plugin_runtime_installs ORDER BY install_id").all() }; }
  finally { db.close(); }
}

// C-11 + SLIM-05: a Home store whose space ownership becomes foreign refuses Goals authority intact without mutating bytes while the recovery page opens safely.
test("W3-06-F-05 W3-06-F-08 RAC-402 RAC-404 foreign-space home.db refuses Goals authority intact while its recovery page opens (C-11)", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "home-runtime-foreign-"));
  const { host, project, request } = await serveHomeRuntime(t, { homeDirectory: home,
    actionAvailability: projectActionAvailability((options, operation) => withCatalog(options, operation), home) });
  // After the Host's own cleanup, which was registered first: a Host whose Home has gone never ends.
  t.after(async () => { releaseHeldHomeSqlite(home); await rm(home, { recursive: true, force: true }); });
  const withCatalog = host.configurePersonalPlanning(home, withMolisWorkProjectCatalog);
  const one = await project("A broken Home has a recovery page");
  const { db } = openHomePluginStore(home), own = db.prepare("SELECT space_id, descriptor FROM molis_storage_space WHERE singleton=1").get() as { space_id: string; descriptor: string };
  try {
    db.prepare("INSERT INTO plugin_runtime_installs (install_id, record_json) VALUES (?,?)").run("original-install", JSON.stringify({ plugin_id: "5bca2afd-da80-4ccf-b6e9-fa3414079f23", install_id: "original-install",
      installation_generation: "original-generation", grants: ["storage:private", "retained:read"], state: "installed" }));
    const foreign = personalStorageSpace("https://issuer.example", "test", "other-person");
    db.prepare("UPDATE molis_storage_space SET space_id=?, descriptor=? WHERE singleton=1").run(foreign.spaceId, JSON.stringify(foreign));
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  } finally { db.close(); }
  releaseHeldHomeSqlite(home);
  const before = readStore(runtimePath(home)), beforeBytes = await readFile(runtimePath(home));
  const refusal = { code: "actions.forbidden", text_key: "common.error.forbidden" };
  assert.throws(() => openHomePluginStore(home), refusal);
  // Whichever store is opened first says so: by its code, the project's own in its message, the Home's plugin store as it refuses above.
  const foreignSpace = (error: { code?: unknown; message?: string }) => error.code === "storage.space_ownership_mismatch" || error.message === "SPACE_OWNERSHIP_MISMATCH"
    || error.code === refusal.code && error.message === "Plugin store belongs to a different space";
  const client = host.actionClient(one.reference, false), caller = person(["goals:read"], one.project_id);
  await assert.rejects(client.invoke(caller, goalsActions.snapshot, {}), foreignSpace);
  await assert.rejects(async () => client.discover(caller), foreignSpace);
  const page = await request(`/projects/${one.project_id}`, { headers: { accept: "text/html" } });
  assert.equal(page.status, 200, await page.clone().text());
  assert.match(page.headers.get("content-type") ?? "", /^text\/html\b/iu);
  const html = await page.text();
  assert.equal(html.match(/<!doctype html>/giu)?.length, 1, "one Host document owns the failure response");
  assert.equal(html.match(/<html[\s>]/giu)?.length, 1);
  assert.equal(html.match(/<body[\s>]/giu)?.length, 1);
  assert.match(html, /<body\b[^>]*\bdata-home-plugin-store-unavailable\b/iu);
  assert.doesNotMatch(html, /data-plugin-initial|data-plugin-page-source|data-plugin-client/u);
  assert.deepEqual(platformDocuments(html), [], "the recovery Host must not carry a plugin's separate document");
  assert.doesNotMatch(html, /<(?:iframe|object|embed)\b|\bsrcdoc\s*=/iu, "no plugin page is mounted inside the recovery document");
  assert.doesNotMatch(html, /<script\b[^>]*\bsrc\s*=/iu, "only the inline Host theme/desktop bootstrap may run");
  assert.doesNotMatch(html, /\btarget\s*=\s*["']?_blank\b|\bwindow\s*\.\s*open\s*\(/iu, "recovery stays in the current Host page");
  assert.doesNotMatch(html, /id="molis-work-data"/u, "the failure response has no Goals snapshot");
  assert.match(html, /data-home-plugin-unavailable/u);
  assert.ok(html.includes(pageText("zh")("workbench.plugin-store-unavailable.saved-project-plugins")));
  assert.match(html, /data-stored-project-plugin=/u);
  assert.doesNotMatch(html, /original-install|original-generation|retained:read/u, "the recovery page reads no names or grants from the foreign ledger");
  assert.ok(html.includes(pageText("zh")("workbench.plugin-store-unavailable.home-plugin-store-unavailable")));
  const settings = await request(`/settings/${builtinPluginUuid("coding")}`, { headers: { accept: "text/html" } });
  assert.equal(settings.status, 200);
  assert.match(settings.headers.get("content-type") ?? "", /^text\/html\b/iu);
  const settingsHtml = await settings.text();
  assert.match(settingsHtml, /<body\b[^>]*\bdata-home-plugin-store-unavailable\b/iu);
  assert.doesNotMatch(settingsHtml, /data-plugin-initial|data-plugin-page-source|data-plugin-client/u);
  assert.deepEqual(platformDocuments(settingsHtml), [], "settings show recovery without mounting the plugin");
  assert.deepEqual(readStore(runtimePath(home)), before, "no installs, grants, generations or schema were changed");
  assert.deepEqual(await readFile(runtimePath(home)), beforeBytes, "rendering leaves the bad ledger bytes intact");
  assert.throws(() => openHomePluginStore(home), refusal);
  assert.deepEqual(readStore(runtimePath(home)), before);
  assert.deepEqual(await readFile(runtimePath(home)), beforeBytes, "rechecking the refusal also leaves the ledger bytes intact");
  // The Host had already begun some of its own parts here, and closing them reads the store: it has its owner back for that.
  releaseHeldHomeSqlite(home);
  const back = new DatabaseSync(runtimePath(home));
  try { back.prepare("UPDATE molis_storage_space SET space_id=?, descriptor=? WHERE singleton=1").run(own.space_id, own.descriptor); } finally { back.close(); }
});

test("W3-06-F-04 SLIM-14 a failed candidate startup marks the install crashed while keeping partition private KV intact", { timeout: 60_000 }, async t => {
  const probe = homeProbe(undefined, undefined, "project"), next = homeProbe("homeprobe", "1.1.0", "project");
  const { home, host, project } = await serveHomeRuntime(t, { pluginFixtures: { project: [probe.definition], installed: new Set([next.definition]) } });
  const space = await project("Candidate preflight");
  const { platform, install } = await grantHomeProbe(host, space, probe);
  probe.contexts.at(-1)!.services!.storage!.set("draft", "original draft");
  next.definition.start = async () => { throw new Error("candidate failed"); };
  await assert.rejects(platform.runtime.upgrade({ install_id: install.install_id, definition: next.definition, grants: probe.permissions }), { code: "plugin.executor_failed", kind: "invalid", text_key: "workbench.project-plugin-stages.start-failed" });
  assert.equal(platform.runtime.get(install.install_id).state, "crashed");
  assert.deepEqual(readPartitionPrivateValues(partitionRoot(home, space.project_id), install.install_id, home), [{ item_key: "draft", item_value: "original draft" }]);
});
