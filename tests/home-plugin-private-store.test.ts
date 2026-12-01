import { pluginDocuments } from "./fixtures/plugin-documents.js";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { describeSqliteSchema } from "@molis-ai/molis-work-storage";
import type { PluginUpgradeContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { goalsActions } from "@molis-ai/molis-work-plugin-goals";
import { homeStores, MolisWorkLocalHost, projectActionAvailability } from "@molis-ai/molis-work-app-local-host";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { grantHomeProbe, homeProbe, person, serveHomeRuntime } from "./fixtures/home-runtime.js";

const runtimePath = (home: string) => join(home, "plugin-runtime", "plugin-runtime.db");
function readStore(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try { return { version: db.prepare("PRAGMA user_version").get()!.user_version, schema: describeSqliteSchema(db),
    installs: db.prepare("SELECT install_id, record_json FROM plugin_runtime_installs ORDER BY install_id").all(),
    releases: db.prepare("SELECT * FROM plugin_runtime_release_artifacts ORDER BY plugin_id").all() }; }
  finally { db.close(); }
}

// RAC-2365 RAC-2367 W3-06-F-05: independent current-schema facts at a wrong version or with KV removed; no historical DDL.
async function rejectedStore(version: 1 | 2) {
  const home = await mkdtemp(join(tmpdir(), "home-runtime-version-"));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  await mkdir(join(home, "plugin-runtime"));
  const db = new DatabaseSync(runtimePath(home));
  try {
    db.exec(homeStores().stores.find(store => store.path === "plugin-runtime")!.library!.baseline.schema);
    db.prepare("INSERT INTO plugin_runtime_installs (install_id, record_json, publisher_trust) VALUES (?,?,?)").run("original-install", JSON.stringify({ plugin_id: "5bca2afd-da80-4ccf-b6e9-fa3414079f23", install_id: "original-install",
      installation_generation: "original-generation", grants: ["storage:private", "retained:read"], state: "installed", version: "1.0.0", publisher_trust: "unsigned" }), "unsigned");
    db.prepare("INSERT INTO plugin_runtime_release_artifacts VALUES (?,?,?,?,?)").run("5bca2afd-da80-4ccf-b6e9-fa3414079f23", "original-publisher", "1.0.0", "original-digest", "{\"module_source\":\"original release\"}");
    if (version === 1) db.exec("DROP TABLE plugin_private_values");
    db.exec(`PRAGMA user_version = ${version}`);
  } finally { db.close(); }
  return home;
}

for (const version of [2, 1] as const) {
  test(`W3-06-F-05 W3-06-F-08 RAC-402 RAC-404 Home ${version === 2 ? "wrong-version 2" : "incomplete current 1"} refuses Goals authority intact while its recovery page opens`, { timeout: 60_000 }, async t => {
    const home = await rejectedStore(version), before = readStore(runtimePath(home));
    const beforeBytes = await readFile(runtimePath(home));
    const { host, project, request } = await serveHomeRuntime(t, { homeDirectory: home,
      actionAvailability: projectActionAvailability((options, operation) => withCatalog(options, operation), home) });
    const withCatalog = host.configurePersonalPlanning(home, withMolisWorkProjectCatalog);
    const first = host.homePlugins!.ready();
    const refusal = version === 2 ? { code: "storage.store_too_new" } : { code: "actions.execution_failed" };
    await assert.rejects(first, refusal);
    assert.equal(host.homePlugins!.ready(), first, "ordinary preparation keeps the failure and never retries");
    const one = await project("A broken Home has a recovery page");
    // The stopped Runtime registered no Goals action. Public discovery stays available (W3-06-F-08): since 44B no plugin is always on,
    // so what a project offers no longer waits on the damaged Home ledger.
    const client = host.actionClient(one.reference, false), caller = person(["goals:read"], one.project_id);
    await assert.rejects(client.invoke(caller, goalsActions.snapshot, {}), { code: "actions.missing" });
    await assert.doesNotReject(async () => client.discover(caller));
    const page = await request(`/projects/${one.project_id}`, { headers: { accept: "text/html" } });
    assert.equal(page.status, 200, await page.clone().text());
    assert.match(page.headers.get("content-type") ?? "", /^text\/html\b/iu);
    const html = await page.text();
    assert.equal(html.match(/<!doctype html>/giu)?.length, 1, "one Host document owns the failure response");
    assert.equal(html.match(/<html[\s>]/giu)?.length, 1);
    assert.equal(html.match(/<body[\s>]/giu)?.length, 1);
    assert.match(html, /<body\b[^>]*\bdata-home-plugin-store-unavailable\b/iu);
    assert.deepEqual(pluginDocuments(html), [], "the recovery Host must not carry a plugin's separate document");
    assert.doesNotMatch(html, /<(?:iframe|object|embed)\b|\bsrcdoc\s*=/iu, "no plugin page is mounted inside the recovery document");
    assert.doesNotMatch(html, /<script\b[^>]*\bsrc\s*=/iu, "only the inline Host theme/desktop bootstrap may run");
    assert.doesNotMatch(html, /\btarget\s*=\s*["']?_blank\b|\bwindow\s*\.\s*open\s*\(/iu, "recovery stays in the current Host page");
    assert.doesNotMatch(html, /id="molis-work-data"/u, "the failure response has no Goals snapshot");
    assert.match(html, /data-home-plugin-unavailable/u);
    assert.match(html, /查看插件状态/u);
    assert.match(html, /Home 插件运行库不可用/u);
    // A Home plugin's own entry keeps its own failure. Since batch 109-3 the Home runs only its own surfaces (Shelf), a platform part with
    // no lifecycle operations, reached at `/api/platform/<name>/…` only (S-34), so its own route stands in for the probe's former `enable`.
    const part = host.homePlugins!.registered()[0]!.manifest.plugin_uuid.slice("system.".length);
    const own = await request(`/api/platform/${part}/view-revision`, { method: "POST", body: {} });
    assert.equal(own.status, 503, "the unavailable Home entry keeps its own failure");
    assert.deepEqual(readStore(runtimePath(home)), before, "no installs, grants, generations, releases, version or schema were changed");
    assert.deepEqual(await readFile(runtimePath(home)), beforeBytes, "rendering leaves the bad ledger bytes intact");
    assert.equal(host.homePlugins!.ready(), first);
    const retry = host.homePlugins!.retry();
    assert.equal(host.homePlugins!.retry(), retry, "explicit concurrent retries share one attempt");
    await assert.rejects(retry, refusal);
    assert.deepEqual(readStore(runtimePath(home)), before);
    assert.deepEqual(await readFile(runtimePath(home)), beforeBytes, "explicit refusal retry also leaves the ledger bytes intact");
  });
}

// "W3-06-F-04 Home KV survives shutdown, isolates installs and rejects an interleaved stale update from another connection" ran two fixture
// plugins in the Home runtime. Batch 109-3 removed that runtime for every plugin but the Home's own surfaces, and a test can no longer
// put a plugin there; a plugin's private values are its partition's, which the case below checks.

test("W3-06-F-04 candidate preflight is read-only and failed startup restores the original Home KV", { timeout: 60_000 }, async t => {
  // The probe runs in a project's partition (batch 109-3: no Home runtime runs an ordinary plugin), whose private values it keeps there.
  const probe = homeProbe(undefined, undefined, "project"), next = homeProbe("homeprobe", "1.1.0", "project");
  // The test acts as the Host's code: the candidate is the one other object admitted to the process (S-75 ⑥).
  const { host, project } = await serveHomeRuntime(t, { pluginFixtures: { project: [probe.definition], installed: new Set([next.definition]) } });
  const { platform, install } = await grantHomeProbe(host, await project("Candidate preflight"), probe);
  probe.contexts.at(-1)!.services!.storage!.set("draft", "original draft");
  let checked: PluginUpgradeContext["services"];
  next.definition.validateUpgrade = async ({ context }) => { checked = context.services; assert.equal(context.services!.storage!.get("draft"), "original draft"); };
  next.definition.start = async context => { context.services!.storage!.set("draft", "candidate corruption"); throw new Error("candidate failed"); };
  await assert.rejects(platform.runtime.upgrade({ install_id: install.install_id, definition: next.definition, grants: probe.permissions }), /启动失败/u);
  assert.deepEqual(Object.keys(checked!).sort(), ["storage"]);
  assert.deepEqual(Object.keys(checked!.storage!).sort(), ["get"]);
  assert.equal(platform.runtime.get(install.install_id).version, "1.0.0");
  assert.equal(platform.runtime.get(install.install_id).state, "running");
  assert.equal(probe.contexts.at(-1)!.services!.storage!.get("draft"), "original draft");
});
