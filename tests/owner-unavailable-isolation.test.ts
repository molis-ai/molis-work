import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { describePluginTablesRefusal, describeUnavailable, diagnosticId, homeStores, storeRefusal } from "@molis-ai/molis-work-app-local-host/testing";
import { hostSettingsSectionLabel } from "@molis-ai/molis-work-app-workbench";
import { renderOwnerUnavailableCard, type OwnerUnavailableReason } from "@molis-ai/molis-work-app-workbench/testing";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { sqliteVersionRefusal } from "@molis-ai/molis-work-storage";
import { WORKBENCH_TEXT_OWNER, installTextForTest, parseLocalePack } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pageText } from "./fixtures/page-text.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";

/** The workbench's own words, for the tests that draw or name a part outside a page. */
function withWorkbenchText(t: { after(fn: () => void): void }) {
  const file = new URL("../apps/workbench/resources/locales/zh.json", import.meta.url);
  const pack = parseLocalePack(readFileSync(file, "utf8"), { file: file.pathname, owner: WORKBENCH_TEXT_OWNER });
  assert.ok(pack.ok);
  t.after(installTextForTest({ locale: "zh", packs: [pack.value] }));
}

// A store of the Home that cannot be used (another version or shape, refused and never converted) stops only its own part, which says so in
// place with the ways out; everything else keeps working.

const DIAGNOSTIC = /^D-[0-9A-F]{8}$/u;
const refusalAt = (path: string) => ({ code: "storage.schema_version_mismatch", path });

test("UPG3-01 every library of the Home names the part it stops, in words the settings and plugins already use", t => {
  withWorkbenchText(t);
  const plugins = new Set(PAGE_REGISTRATIONS.map(entry => entry.manifest.plugin_uuid));
  const libraries = homeStores().stores.filter(store => store.library !== undefined).map(store => join(store.path, store.library!.file ?? `${store.path}.db`));
  assert.ok(libraries.length > 0);
  for (const path of [join("projects", "catalog.db"), join("projects", "p1", "molis-work.db"), ...libraries]) {
    const owner = describeUnavailable(refusalAt(path));
    assert.ok(owner, `${path} names no part`);
    const { block } = owner;
    if (block.kind === "setting") assert.ok(hostSettingsSectionLabel(block.page), `${path} names settings page ${block.page}, which the settings do not have`);
    if (block.kind === "plugin") assert.ok(plugins.has(block.plugin_id), `${path} names plugin ${block.plugin_id}, which the build does not ship`);
  }
  assert.deepEqual(describeUnavailable(refusalAt(join("projects", "catalog.db")))?.block, { kind: "projects" }, "the catalog stops the project list");
});

test("UPG3-04 the diagnostic number is the same for one store every time, another for another store, and carries no path", () => {
  const catalog = join("projects", "catalog.db");
  const owner = describeUnavailable(refusalAt(catalog));
  assert.ok(owner);
  assert.deepEqual({ block: owner.block, reason: owner.reason, project_id: owner.project_id }, { block: { kind: "projects" }, reason: "structure_mismatch", project_id: null });
  assert.match(owner.diagnostic_id, DIAGNOSTIC);
  assert.equal(owner.diagnostic_id, diagnosticId(catalog));
  assert.equal(describeUnavailable(refusalAt(catalog))?.diagnostic_id, owner.diagnostic_id);
  assert.notEqual(diagnosticId(catalog), diagnosticId(join("projects", "p1", "molis-work.db")));
  assert.equal(owner.diagnostic_id.includes("catalog"), false);
  const library = describeUnavailable({ code: "storage.schema_version_mismatch", path: join("projects", "p1", "molis-work.db") });
  assert.deepEqual(library && { block: library.block, reason: library.reason, project_id: library.project_id }, { block: { kind: "project" }, reason: "structure_mismatch", project_id: "p1" });
  assert.equal(describeUnavailable({ ...refusalAt(catalog), newer: true })?.reason, "store_too_new", "a store from a newer version is named as such");
  assert.equal(describeUnavailable({ ...refusalAt(catalog), newer: true })?.diagnostic_id, owner.diagnostic_id, "the number follows the store, not the reason");
});

test("UPG3-01 RAC-403 a refusal of anything that is not one of this Home's stores gets no explanation, whatever its code", async t => {
  const home = await mkdtemp(join(tmpdir(), "owner-unavailable-")); t.after(() => rm(home, { recursive: true, force: true }));
  const unrelated = sqliteVersionRefusal("unrelated.db", 2, 1);
  assert.deepEqual(storeRefusal(unrelated), { code: "storage.schema_version_mismatch", path: "unrelated.db", newer: true });
  assert.equal(storeRefusal(sqliteVersionRefusal("older.db", 1, 2))?.newer, false, "an older store is not a newer one");
  assert.equal(describeUnavailable(storeRefusal(unrelated)!), undefined);
  assert.equal(storeRefusal(new Error("storage.schema_version_mismatch")), undefined);
  assert.equal(storeRefusal(new ActionError("storage.schema_version_mismatch", "no path", { text_key: "" })), undefined, "a refusal that names no path names no store");
  assert.equal(storeRefusal(new ActionError("actions.execution_failed", "x", { text_key: "", details: { path: join("projects", "catalog.db") } })), undefined);
  assert.equal(describePluginTablesRefusal(home, builtinPluginUuid("goals"), null, { code: "plugin.project_database.shape_mismatch" }), undefined,
    "a plugin's tables that do not match their declaration are the plugin's own matter");
  const newer = describePluginTablesRefusal(home, builtinPluginUuid("goals"), null, { code: "storage.schema_version_mismatch", details: { recorded_version: 3, declared_version: 2 } });
  assert.equal(newer?.reason, "store_too_new");
  assert.deepEqual(newer?.block, { kind: "plugin", plugin_id: builtinPluginUuid("goals") });
});

test("UPG3-02 the card gives each reason its own sentence and a reload only where reloading can help", t => {
  withWorkbenchText(t);
  const card = (reason: OwnerUnavailableReason) =>
    renderOwnerUnavailableCard({ title: "Pages", reason, diagnostic_id: "D-3F9A2C81", reload_href: "/projects/p1/" });
  const sentences = new Set<string>();
  for (const reason of ["store_too_new", "structure_mismatch", "unreadable"] as const) {
    const html = card(reason);
    assert.match(html, new RegExp(`data-owner-unavailable="${reason}"`, "u"));
    assert.match(html, /role="alert"/u);
    assert.match(html, /data-copy-value="D-3F9A2C81"/u, "every card lets the number be copied");
    assert.equal(/href="\/projects\/p1\/"/u.test(html), reason !== "store_too_new", `${reason}: a newer store stays refused however often it reloads`);
    sentences.add(/<p>([^<]+)<\/p>/u.exec(html)![1]!);
  }
  assert.equal(sentences.size, 3, "each reason says its own sentence");
});

test("UPG3-03 UPG3-02 a catalog from a newer version stops the project list in place: the Home's own pages still open, reads say unavailable, writes are refused, its bytes stay", { timeout: 60_000 }, async t => {
  const f = await serveHomeRuntime(t);
  const project = await f.project("Kept as it is");
  const file = join(f.home, "projects", "catalog.db");
  const db = new DatabaseSync(file);
  try { db.exec("UPDATE catalog_meta SET value = '99' WHERE key = 'schema_version'"); } finally { db.close(); }
  const bytes = readFileSync(file);
  const words = pageText("zh");
  for (const path of ["/", `/projects/${project.project_id}/`]) {
    const page = await f.request(path, { headers: { accept: "text/html" } });
    assert.equal(page.status, 200, path);
    const html = await page.text();
    assert.match(html, /data-owner-unavailable-page/u, path);
    assert.match(html, /data-owner-unavailable="store_too_new"/u, path);
    assert.ok(html.includes(words("workbench.owner-unavailable.title", { part: words("workbench.owner-unavailable.block.projects") })), path);
    assert.ok(html.includes(words("workbench.owner-unavailable.store-too-new")), path);
    const actions = /data-owner-unavailable="store_too_new"[\s\S]*?<div class="mw-empty__actions">([\s\S]*?)<\/div>/u.exec(html)?.[1];
    assert.ok(actions !== undefined && !actions.includes("<a "), `${path}: no reload, which could not help`);
    assert.match(html, /data-copy-value="D-[0-9A-F]{8}"/u, path);
  }
  const appearance = await f.request("/settings/appearance", { headers: { accept: "text/html" } });
  assert.equal(appearance.status, 200);
  assert.doesNotMatch(await appearance.text(), /data-owner-unavailable/u, "settings that are not the project list still open");
  const list = await f.request("/api/settings/projects");
  assert.equal(list.status, 503, "a read says unavailable, with no substitute list");
  const body = await list.json() as { code?: string; details?: { block?: string; diagnostic_id?: string } };
  assert.equal(body.code, "storage.schema_version_mismatch");
  const write = await f.request("/api/settings/projects", { method: "POST", body: { title: "Not now" } });
  assert.ok(write.status >= 400, `a write is refused (${write.status})`);
  assert.deepEqual(readFileSync(file), bytes, "neither the card nor the refusals touch the catalog");
});
