import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { createTextReader, ownedTextRef, pluginTextOwner, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import assert from "node:assert/strict";
import { join } from "node:path";
import { openSqliteConnection } from "@molis-ai/molis-work-storage";
import { AsyncLocalStorage } from "node:async_hooks";
import test from "node:test";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { captureRuntimeStageOwner, pluginPagesFor, runningPluginPlatform } from "@molis-ai/molis-work-app-local-host/testing";
import { registerPluginText } from "@molis-ai/molis-work-ui-host";
import { pluginLocaleReader } from "@molis-ai/molis-work-plugin-runtime";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import m_running_plugin_text_assert from "node:assert/strict";
import m_running_plugin_text_test from "node:test";
import type { PluginManifest as m_running_plugin_text_PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { runningPluginText, type RunningRelease } from "@molis-ai/molis-work-app-local-host/testing";
import { pluginManifestDigest, SqlitePluginRuntimeRepository } from "@molis-ai/molis-work-plugin-runtime";
import { openHomePluginStore, pluginPackageText, PluginPackageStore, PREINSTALLED_LIST } from "@molis-ai/molis-work-app-local-host/testing";
import { installedPluginWords, pluginIdText } from "../apps/local-host/dist/ui-text-provider.js";
import { homeWithWordedPackage, listedWord, wordedPackage } from "./fixtures/worded-installations.js";

const header = "x-molis-work-page-session";
async function pageSession(origin: string, path: string) {
  const response = await fetch(origin + path);
  assert.equal(response.status, 200);
  const cookie = response.headers.getSetCookie().find(value => value.startsWith("molis-work-web-"))?.split(";")[0];
  const proof = /<meta name="molis-work-page-session" content="([^"]+)"/.exec(await response.text())?.[1];
  assert.ok(cookie && proof);
  return { cookie, [header]: proof };
}

const owner = "f7ddaeee-0bd3-4d76-9a83-9d749aad6f25";
const manifest = { plugin_uuid: owner, ui: { contributions: [], locales: { default: "zh", available: ["zh", "en"], text_prefix: "text-page" } } } as unknown as PluginManifest;

/** The synthetic running page below belongs to a plugin selected in each of these isolated partitions. */
function selectTextOwner(home: string, ...projects: string[]) {
  const catalog = openSqliteConnection(join(home, "projects", "catalog.db"));
  try {
    const select = catalog.prepare("INSERT INTO partition_plugins (partition_id, plugin_id, enabled_at, enabled_by) VALUES (?, ?, ?, ?)");
    for (const project of projects) select.run(project, owner, new Date().toISOString(), "web-user");
  } finally { catalog.close(); }
}

test("ordinary punctuation survives locale loading and HTML rendering for every plugin kind", () => {
  for (const entrypoints of [[], [{ deployment: "local", entrypoint: "./index.mjs" }]] as const) {
    const declared = { ...manifest, entrypoints }, key = "text-page.stage.title";
    const reader = pluginLocaleReader(declared, () => JSON.stringify({ owner, locale: "en", messages: { [key]: "R&D's {value}" } }));
    const pack = reader!.pack("en");
    assert.ok(pack);
    const say = createTextReader({ packs: [pack], locale: "en" });
    const ref = ownedTextRef({ key, args: textArgs({ value: "<b>" }) }, pluginTextOwner(declared));
    assert.equal(say.text(ref), "R&D's <b>");
    assert.equal(say(ref), "R&amp;D&#039;s &lt;b&gt;");
  }
});

function connectText(home: string, projectId: string, title: string) {
  const instance = { install_id: "same-install", installation_generation: "same-generation" };
  const read: string[] = [];
  const reader = pluginLocaleReader(manifest, path => {
    read.push(path);
    const locale = path.endsWith("en.json") ? "en" : "zh";
    return JSON.stringify({ format_version: 1, owner, locale, messages: { "text-page.stage.title": locale === "en" ? title : "界面词" } });
  });
  const disposeText = registerPluginText(reader!, { activation: instance, t: false });
  const disposePage = pluginPagesFor(home).connect({ manifest, install_id: instance.install_id, instance, project_id: projectId, actor_id: "web-user", assertCurrent() {} });
  return { read, close() { disposePage(); disposeText(); } };
}

test("S-ui-text-page FSS-09 FSS-37 only the originating shell can batch exact running mounts", { timeout: 30_000 }, async t => {
  const f = await serveHomeRuntime(t), first = await f.project("Text owner"), second = await f.project("Different project");
  selectTextOwner(f.home, first.project_id, second.project_id);
  const prefix = `/projects/${first.project_id}`, wrongProject = `/projects/${second.project_id}`;
  const start = connectText(f.home, first.project_id, "First view"), other = connectText(f.home, second.project_id, "Different project view");
  t.after(() => { start.close(); other.close(); });
  const session = await pageSession(f.origin, prefix + "/"), stranger = await pageSession(f.origin, prefix + "/");
  const grant = async () => {
    const reply = await f.request(prefix + "/api/host/plugin-pages", { authorized: false, method: "POST", headers: session, body: { plugin_id: owner } });
    assert.equal(reply.status, 200, await reply.clone().text());
    return (await reply.json()).page_id as string;
  };
  const id = await grant(), otherMount = await grant();
  const locale = (ids: string[], route = prefix, headers: Record<string, string> = session) =>
    f.request(route + "/api/ui/locales?" + new URLSearchParams([["locale", "en"], ...ids.map(id => ["page", id])]), { authorized: false, headers });
  for (const refused of [await locale([id], prefix, stranger), await locale([id], wrongProject),
    await locale([id], prefix, { ...session, "x-molis-plugin-page": id }),
    await locale([id], prefix, { ...session, "x-molis-context-page": id }),
    await locale([id], prefix, { ...session, origin: "https://outside.invalid" }),
    await locale([id, "a0000000-0000-0000-0000-000000000000"])]) {
    assert.equal(refused.status, 403, await refused.text());
  }
  assert.deepEqual(start.read, [], "rejected batches never read an otherwise authorized pack");
  const response = await locale([id, otherMount]);
  assert.equal(response.status, 200, await response.clone().text());
  const body = await response.json();
  assert.deepEqual(body.language, { tag: "en", html_lang: "en", intl: "en-US", direction: "ltr" }, "FSS-34: the frame receives only the selected language description");
  assert.equal(body.languages, undefined, "the frame never gets the platform catalog");
  assert.deepEqual(body.owners.map((source: { pages: string[] }) => source.pages), [[id, otherMount]], "both mounts use one pack projection");
  assert.deepEqual(body.owners[0].packs.map((pack: { messages: Record<string, string> }) => pack.messages["text-page.stage.title"]), ["First view"]);
  assert.ok(body.shared.every((pack: { messages: object }) => Object.keys(pack.messages).every(key => key.startsWith("common."))));
  assert.deepEqual(start.read, ["locales/en.json", "locales/zh.json"]);
  assert.deepEqual(other.read, []);
  const closed = await f.request(prefix + "/api/host/plugin-pages/" + id, { authorized: false, method: "DELETE", headers: session, body: {} });
  assert.equal(closed.status, 200);
  assert.equal((await locale([id])).status, 403);
  start.close();
  const replacement = connectText(f.home, first.project_id, "Replacement view");
  try {
    assert.equal((await locale([otherMount])).status, 403, "the old grant cannot borrow the replacement with the same persisted ids");
    const fresh = await locale([await grant()]);
    assert.equal(fresh.status, 200);
    assert.equal((await fresh.json()).owners[0].packs[0].messages["text-page.stage.title"], "Replacement view");
  } finally { replacement.close(); }
});

test("S-ui-text-page FSS-09 a scope that ends during the batch check delivers no language pack", { timeout: 40_000 }, async t => {
  const f = await serveHomeRuntime(t), project = await f.project("In flight text owner");
  selectTextOwner(f.home, project.project_id);
  const prefix = `/projects/${project.project_id}`;
  const pages = pluginPagesFor(f.home);
  const open = pages.open.bind(pages), batch = pages.withPageText.bind(pages);
  t.after(() => { pages.open = open; pages.withPageText = batch; });
  for (const end of ["page", "activation", "session"] as const) {
    const fixture = connectText(f.home, project.project_id, "Never delivered");
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), completed = Promise.withResolvers<void>();
    const session = await pageSession(f.origin, prefix + "/");
    pages.open = (plugin, project, actor, scope, selected) => open(plugin, project, actor, async shown => {
      await scope?.(shown); entered.resolve(); await release.promise;
    }, selected);
    pages.withPageText = async (...args) => {
      try { await batch(...args); } finally { completed.resolve(); }
    };
    try {
      const grant = await f.request(prefix + "/api/host/plugin-pages", { authorized: false, method: "POST", headers: session, body: { plugin_id: owner } });
      assert.equal(grant.status, 200);
      const { page_id } = await grant.json();
      const pending = f.request(prefix + "/api/ui/locales?" + new URLSearchParams({ locale: "en", page: page_id }), { authorized: false, headers: session })
        .then(response => ({ response }), error => ({ error }));
      await entered.promise;
      assert.deepEqual(fixture.read, []);
      if (end === "page") {
        assert.equal((await f.request(prefix + "/api/host/plugin-pages/" + page_id, { authorized: false, method: "DELETE", headers: session, body: {} })).status, 200);
      } else if (end === "activation") fixture.close();
      else assert.equal((await f.request("/api/web-session", { authorized: false, method: "DELETE", headers: session })).status, 200);
      release.resolve();
      const outcome = await pending;
      await completed.promise;
      if (end === "session") assert.ok("error" in outcome, "session withdrawal closes the held HTTP transport");
      else {
        assert.ok("response" in outcome);
        assert.equal(outcome.response.status, 403);
        assert.doesNotMatch(await outcome.response.text(), /Never delivered/);
      }
      assert.deepEqual(fixture.read, [], end + " withdrawal stops the batch before reading");
    } finally { release.resolve(); fixture.close(); }
  }
});

test("S-ui-text-page FSS-09 the Coding page receives only its own activation pack and cannot borrow another plugin or a restarted Coding activation", { timeout: 40_000 }, async t => {
  const f = await serveHomeRuntime(t), project = await f.project("Isolated Coding");
  const prefix = "/projects/" + project.project_id;
  const index = await f.request("/api/settings/project-plugins");
  assert.equal(index.status, 200);
  const { projects } = await index.json() as { projects: Array<{ project_id: string; revision: string }> };
  let revision = projects.find(row => row.project_id === project.project_id)?.revision;
  assert.ok(revision);
  for (const plugin_id of ["coding", "git"].map(builtinPluginUuid)) {
    const membership = await f.request("/api/settings/projects/" + project.project_id + "/plugins", { method: "POST", body: { plugin_id, expected_revision: revision } });
    assert.equal(membership.status, 200, await membership.clone().text());
    revision = (await membership.json() as { revision: string }).revision;
    assert.ok(revision);
  }
  const headers = await pageSession(f.origin, prefix + `/?openPlugin=${builtinPluginUuid("coding")}`);
  const entry = PAGE_REGISTRATIONS.find(row => row.manifest.plugin_uuid === builtinPluginUuid("coding"));
  assert.ok(entry);
  const codingPlatform = await f.host.withProject(project.reference, runtime => runningPluginPlatform(runtime.store, runtime.project_id, entry.manifest.plugin_uuid));
  assert.ok(codingPlatform);
  const coding = captureRuntimeStageOwner(codingPlatform, "project", entry);
  assert.ok(coding, JSON.stringify(codingPlatform.supervisor.state(entry.manifest.plugin_uuid)));
  const { contribution_id, surfaces } = coding.view.descriptor;
  const main = surfaces?.find(surface => surface.surface_id === "workbench");
  assert.ok(main);
  const open = () => f.request(prefix + "/api/host/plugin-pages", { authorized: false, method: "POST", headers, body: {
    plugin_id: entry.manifest.plugin_uuid, producer: coding.producer, mount: { contribution_id, surface: main.surface_id, target_slot_id: main.target_slot_id },
  } });
  const grant = async () => {
    const response = await open();
    assert.equal(response.status, 200, await response.clone().text());
    return (await response.json()).page_id as string;
  };
  const read = (...ids: string[]) => f.request(prefix + "/api/ui/locales?" + new URLSearchParams([["locale", "en"], ...ids.map(id => ["page", id])]), { authorized: false, headers });
  const old = await grant(), another = await grant();
  const catalog = await f.host.ensureWebCatalog(f.home, openMolisWorkProjectCatalog).withCatalog({ homeDirectory: f.home }, value => value);
  const projectionRequest = new AsyncLocalStorage<boolean>(), pages = pluginPagesFor(f.home);
  const projectWords = pages.withPageText.bind(pages), readMembership = catalog.projectPluginMembership.bind(catalog);
  t.mock.method(pages, "withPageText", (...args: Parameters<typeof projectWords>) => projectionRequest.run(true, () => projectWords(...args)));
  let membershipReads = 0;
  t.mock.method(catalog, "projectPluginMembership", (...args: Parameters<typeof readMembership>) => {
    if (projectionRequest.getStore()) membershipReads += 1;
    return readMembership(...args);
  });
  const first = await read(old, another);
  assert.equal(first.status, 200, await first.clone().text());
  assert.equal(membershipReads, 1, "both real page grants share one project membership read");
  const body = await first.json() as { owners: Array<{ owner: string; pages: string[]; packs: Array<{ messages: Record<string, string> }> }> };
  assert.equal(body.owners.length, 1, "Coding's page receives only Coding's own activation pack (C-10 isolation)");
  assert.equal(body.owners[0]!.owner, entry.manifest.plugin_uuid);
  assert.deepEqual(body.owners[0]!.pages, [old, another]);
  assert.equal(body.owners.some(item => item.owner === "920e5488-c8d1-41dc-a336-5bcfd3581a69"), false, "Git's text pack never leaks into Coding's page");
  await codingPlatform.runtime.stop(coding.install_id);
  await codingPlatform.supervisor.restart(entry.manifest.plugin_uuid);
  assert.equal(codingPlatform.supervisor.state(entry.manifest.plugin_uuid)?.status, "running");
  const late = await read(old);
  assert.equal(late.status, 403, await late.clone().text());
  assert.doesNotMatch(await late.text(), /coding\.files\.reading/u);
  const fresh = await read(await grant());
  assert.equal(fresh.status, 200, await fresh.clone().text());
  const inspect = f.host.inspectActions.bind(f.host), selected = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  f.host.inspectActions = async (...args) => { selected.resolve(); await resume.promise; return inspect(...args); };
  const opening = open();
  try {
    await selected.promise;
    const restarted = codingPlatform.supervisor.state(entry.manifest.plugin_uuid);
    assert.ok(restarted?.install_id);
    await codingPlatform.runtime.stop(restarted.install_id);
    await codingPlatform.supervisor.restart(entry.manifest.plugin_uuid);
    resume.resolve();
    const changed = await opening;
    assert.equal(changed.status, 409, await changed.clone().text());
    assert.equal((await changed.json()).code, "actions.provider_changed");
  } finally { resume.resolve(); f.host.inspectActions = inspect; }
});


// --- Consolidated from tests/security-invariants-running-plugin-text.test.ts ---
{
// S-31/S-page-entry-actions identity: a word may only be read from a release whose installation record still names this very
// running Manifest (state, plugin, generation, signature and digest). The test uses the Host's public reader, not a
// private import, so the refusal itself is exercised.
const manifest = { plugin_uuid: "1f390ec9-90d4-40dc-9d14-6a9f4f341144", publisher: { publisher_id: "Example" } } as m_running_plugin_text_PluginManifest;
const source = { activation: { install_id: "install-1", installation_generation: 2 }, manifest };
const release: RunningRelease = { plugin_id: "1f390ec9-90d4-40dc-9d14-6a9f4f341144", install_id: "install-1" };
const record = () => ({ state: "running", plugin_id: "1f390ec9-90d4-40dc-9d14-6a9f4f341144", installation_generation: 2,
  manifest_digest: pluginManifestDigest(manifest) });
const platform = (overrides: { source?: typeof source | null; record?: ReturnType<typeof record> } = {}) => ({
  supervisor: { activeInstance: (id: string) => id === manifest.plugin_uuid && overrides.source !== null ? { source: () => overrides.source ?? source } : undefined },
  runtime: { get: () => overrides.record ?? record() },
} as never);

m_running_plugin_text_test("identity 1: a matching running release returns its Manifest and reader", () => {
  const found = runningPluginText(platform(), release);
  m_running_plugin_text_assert.equal(found?.manifest, manifest);
  m_running_plugin_text_assert.equal(found?.reader, null, "a fake activation has no registered text reader");
});

m_running_plugin_text_test("identity 2: no platform, no source, and each durable identity mismatch refuse", () => {
  m_running_plugin_text_assert.equal(runningPluginText(null, release), null);
  m_running_plugin_text_assert.equal(runningPluginText(platform({ source: null }), release), null);
  m_running_plugin_text_assert.equal(runningPluginText(platform(), { ...release, install_id: "other" }), null, "release install id");
  const wrong = (field: string) => ({ ...record(), [field]: field === "installation_generation" ? 3 : `other-${field}` });
  for (const field of ["state", "plugin_id", "installation_generation", "manifest_digest"]) {
    m_running_plugin_text_assert.equal(runningPluginText(platform({ record: wrong(field) }), release), null, field);
  }
  const otherManifest = { ...manifest, plugin_uuid: "0274a02e-b2b8-4eaa-9fc4-b04dc5c037fb" } as m_running_plugin_text_PluginManifest;
  m_running_plugin_text_assert.equal(runningPluginText(platform({ source: { activation: source.activation, manifest: otherManifest } }), release), null, "manifest plugin id");
});

// A stopped installation's words come only from the package its own install record runs (129-6 ③): the same for a preinstalled plugin
// and one a person installed, and none from an uninstalled row, a row of another plugin or install id, or a package a person installed
// under a UUID the release lists (S-75), whichever way the words are asked for (by Manifest, by UUID, or with the Manifest).
m_running_plugin_text_test("identity 3: a stopped installation reads only the package its own installed record runs", async t => {
  const fixture = await homeWithWordedPackage(t), home = fixture.home, own = fixture.manifest.plugin_uuid;
  const todo = PREINSTALLED_LIST.find(entry => entry.plugin_uuid === builtinPluginUuid("todo"))!.manifest;
  const name = (manifest: m_running_plugin_text_PluginManifest) => pluginPackageText(manifest, home)?.pack("en")?.messages[(manifest.name_text as { key: string }).key];
  m_running_plugin_text_assert.equal(name(todo), listedWord(todo, "en", "todo.directory.name"));
  m_running_plugin_text_assert.equal(name(fixture.manifest), fixture.word("en", "worded.name"));
  const words = (manifest: m_running_plugin_text_PluginManifest) =>
    [pluginPackageText(manifest, home), pluginIdText(manifest.plugin_uuid, home), installedPluginWords(manifest.plugin_uuid, home)];
  m_running_plugin_text_assert.ok(words(fixture.manifest).every(Boolean), "its own installed row gives its words every way");
  const rows = (change: (rows: InstanceType<typeof SqlitePluginRuntimeRepository>, db: { exec(sql: string): void }) => void) => {
    const { db } = openHomePluginStore(home);
    try { change(new SqlitePluginRuntimeRepository(db), db); } finally { db.close(); }
  };
  // S-75: a package a person installed under the listed todo UUID, with words of its own, kept and named by a row with no `package_source`.
  const taker = wordedPackage(todo.plugin_uuid), kept = new PluginPackageStore(home).save(taker.bundle, taker.pkg);
  rows(store => {
    const { package_source: _release, ...taken } = { ...store.get(todo.plugin_uuid)!, package_digest: kept.digest, manifest_digest: pluginManifestDigest(taker.pkg.manifest) };
    store.save(taken);
  });
  m_running_plugin_text_assert.deepEqual(words(taker.pkg.manifest), [null, null, null], "a person's package under a listed UUID lends it none");
  const worded = (() => { let row: ReturnType<InstanceType<typeof SqlitePluginRuntimeRepository>["get"]> = null; rows(store => { row = store.get(own); }); return row!; })();
  rows(store => store.save({ ...worded, state: "uninstalled", uninstalled_at: worded.installed_at }));
  m_running_plugin_text_assert.deepEqual(words(fixture.manifest), [null, null, null], "an uninstalled row names no words");
  rows(store => store.save({ ...worded, plugin_id: todo.plugin_uuid }));
  m_running_plugin_text_assert.deepEqual(words(fixture.manifest), [null, null, null], "a row of its install id naming another plugin");
  rows((store, db) => { db.exec(`DELETE FROM plugin_runtime_installs WHERE install_id = '${own}'`); store.save({ ...worded, install_id: "another-install" }); });
  m_running_plugin_text_assert.deepEqual(words(fixture.manifest), [null, null, null], "a row of the plugin under another install id");
});
}
