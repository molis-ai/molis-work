/**
 * Spec §5.5 pillar three (SLIM-17): the Studio's Isolated Test Sandbox. A draft's build runs as an installed code package runs (the same
 * definition, an ExtensionHost worker, the same library client), on an empty temporary partition of its own, with its Manifest's
 * permissions granted in memory only. Its staged code is never taken for an installed plugin, and reset, deletion, closing and starting
 * the Host all remove it. Its reports never refuse anything.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { after, before, test, type TestContext } from "node:test";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { workbenchPlatformText } from "@molis-ai/molis-work-app-workbench";
import { registerHomeTables } from "@molis-ai/molis-work-storage";
import {
  assertCodeRoots, closePluginStudioSandbox, confinedNodeArgs, EXTENSION_HOST_DIRECTORY, ExtensionHost, extensionHostCodeRoots, extensionHostLaunch,
  handlePluginStudioSandboxPreviewHttp, PluginPackageStore, pluginStudioSandboxFor, STUDIO_SANDBOX_DIRECTORY,
} from "@molis-ai/molis-work-app-local-host/testing";
import { PLUGIN_STUDIO_HOME_TABLES, PLUGIN_STUDIO_PERMISSIONS, PLUGIN_STUDIO_PROVIDER_ID, pluginStudioActionProvider, StudioDrafts, type StudioQaState, type StudioSandboxCall, type StudioSandboxReport } from "@molis-ai/molis-work-plugin-studio";
import { comes } from "../apps/local-host/dist/plugin-studio/qa-layout.js";
import { simulatedPrincipal } from "./fixtures/principals.js";
import { writeHandbookPlugin } from "./fixtures/handbook-plugin.js";
import { adds, checksBooks, counts, reopen } from "./fixtures/studio-books.js";
import { declaredAction } from "./fixtures/studio-manifest.js";

registerHomeTables(PLUGIN_STUDIO_HOME_TABLES);

const NOTES_SQL = "CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL)";
const NOTES_ACTIONS = [declaredAction("notes.add", { permissions: ["notes:write"] }), declaredAction("notes.list", { query: true, permissions: ["notes:read"] }), declaredAction("notes.network"), declaredAction("notes.hang")];
const manifest = (pluginUuid: string, actions: readonly object[] = NOTES_ACTIONS) => ({
  plugin_uuid: pluginUuid, name: "Notes", publisher: { publisher_id: "studio" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  permissions: [{ permission: "storage:private", reason: "notes" }, { permission: "notes:read", reason: "notes" }, { permission: "notes:write", reason: "notes" },
    { permission: "ui:register", reason: "views" }],
  capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
  databases: { partition: { version: 1, schema: NOTES_SQL, read_permission: "notes:read", write_permission: "notes:write" } }, actions,
});
const NOTES_PLUGIN = `
export default {
  start(context: any) {
    const db = context.services.database;
    return { views: [], actions: [
      { capability_id: "notes.add", version: 1, async handle(caller: any, input: any) {
        await db.transaction((tx: any) => tx.run("INSERT INTO notes (text) VALUES (?)", [input.text]));
        context.services.ui.invalidate({ topics: ["home"], reason: "note added" });
        return { added: input.text };
      } },
      { capability_id: "notes.list", version: 1, handle() { return db.all("SELECT text FROM notes ORDER BY id").map((row: any) => row.text); } },
      { capability_id: "notes.network", version: 1, handle() { context.requireGrant("network:fetch"); return "reached"; } },
      { capability_id: "notes.hang", version: 1, handle() { return new Promise(() => {}); } },
    ] };
  },
};
`;

let home: string, data: string, host: ExtensionHost;
before(async () => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "molis-work-studio-sandbox-home-")));
  data = realpathSync(mkdtempSync(join(tmpdir(), "molis-work-studio-sandbox-data-")));
  mkdirSync(join(home, "plugin-packages"));
  const roots = assertCodeRoots(extensionHostCodeRoots(home), { home, allowedInHome: [join(home, "plugin-packages")] });
  const launch = process.platform === "darwin" || process.platform === "linux"
    ? await extensionHostLaunch(roots)
    : { command: process.execPath, args: confinedNodeArgs(roots), cwd: EXTENSION_HOST_DIRECTORY };
  host = new ExtensionHost({ launch, silenceMs: 5_000 });
});
after(async () => {
  await closePluginStudioSandbox(home).catch(() => undefined);
  await host.stop();
  rmSync(home, { recursive: true, force: true });
  rmSync(data, { recursive: true, force: true });
});

/** Every file under `root`, relative to it. */
const files = (root: string): string[] => !existsSync(root) ? [] : readdirSync(root, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile()).map(entry => relative(root, join(entry.parentPath, entry.name))).sort();

test("SLIM-17 a draft's build runs in the sandbox with its own empty library; its code is never an installed package; reset empties it", async () => {
  // A leftover from a run that ended without closing goes when the Host starts its sandbox.
  mkdirSync(join(home, "plugin-packages", STUDIO_SANDBOX_DIRECTORY, "stale"), { recursive: true });
  writeFileSync(join(home, "plugin-packages", STUDIO_SANDBOX_DIRECTORY, "stale", "index.mjs"), "export default {};\n");
  const sandbox = pluginStudioSandboxFor(home, { extensionHost: async () => host, dataRoot: data });
  assert.deepEqual(files(join(home, "plugin-packages", STUDIO_SANDBOX_DIRECTORY)), []);

  const partition = () => join(home, "projects", "personal");
  const service = new ActionService();
  service.registerProvider(pluginStudioActionProvider(home, partition, { sandbox: () => sandbox }));
  const person: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user", principal: simulatedPrincipal("user"), permissions: [...PLUGIN_STUDIO_PERMISSIONS] };
  const call = <T>(capability: string, input: Record<string, unknown>) => service.invoke(person, { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: capability }, input) as Promise<T>;

  const drafts = new StudioDrafts(home, partition);
  const draft = await drafts.create("Notes");
  const folders = drafts.folders(draft.build_uuid);
  writeFileSync(join(folders.draft, "manifest.json"), JSON.stringify(manifest(draft.plugin_uuid)));
  writeFileSync(join(folders.draft, "src/index.ts"), NOTES_PLUGIN);

  // Nothing built yet: the sandbox says so, it does not throw.
  const unbuilt = await call<StudioSandboxReport>("plugin_builder.sandbox.test", { build_uuid: draft.build_uuid });
  assert.equal(unbuilt.ok, false);
  assert.partialDeepStrictEqual(unbuilt.problems[0], { code: "build-missing", text_key: "workbench.plugin-studio.error.build-required" });

  const built = await call<{ ok: boolean; errors: unknown[] }>("plugin_builder.build", { build_uuid: draft.build_uuid });
  assert.deepEqual(built.errors, []);
  // SQLite's own side files come and go with its connections; everything else in the Home is compared.
  const homeFiles = () => files(home).filter(path => !path.startsWith(`plugin-packages/${STUDIO_SANDBOX_DIRECTORY}/`) && !/-(wal|shm|journal)$/u.test(path));
  const before = homeFiles();
  const report = await call<StudioSandboxReport>("plugin_builder.sandbox.test", { build_uuid: draft.build_uuid });
  assert.deepEqual(report.problems, []);
  assert.equal(report.ok, true);
  assert.deepEqual(report.actions.map(item => item.capability_id), ["notes.add", "notes.list", "notes.network", "notes.hang"]);

  const added = await call<StudioSandboxCall>("plugin_builder.sandbox.invoke", { build_uuid: draft.build_uuid, capability_id: "notes.add", input: { text: "first" } });
  assert.equal(added.ok, true, JSON.stringify(added.error));
  assert.deepEqual(added.invalidated, [{ topics: ["home"], reason: "note added" }]);
  const listed = await call<StudioSandboxCall>("plugin_builder.sandbox.invoke", { build_uuid: draft.build_uuid, capability_id: "notes.list" });
  assert.deepEqual(listed.output, ["first"]);
  const own = { build_uuid: draft.build_uuid, conversation: "person" }, same = sandbox.instance(own);
  assert.ok(same);
  assert.equal(await sandbox.reopen({ ...own, plugin_uuid: draft.plugin_uuid, build: folders.build, locale: null }), null);
  assert.equal(sandbox.instance(own), same);
  const reopened = await call<StudioSandboxCall>("plugin_builder.sandbox.invoke", { build_uuid: draft.build_uuid, capability_id: "notes.list" });
  assert.deepEqual(reopened.output, ["first"], "restarting keeps the sandbox database without reseeding it");

  // Its permissions are its Manifest's, in memory: one it did not declare is refused, and is reported rather than thrown.
  const network = await call<StudioSandboxCall>("plugin_builder.sandbox.invoke", { build_uuid: draft.build_uuid, capability_id: "notes.network" });
  assert.equal(network.ok, false);
  assert.ok(network.error?.text);
  assert.partialDeepStrictEqual(network.error, { code: "plugin.grant_denied", text_key: "workbench.plugin-studio.error.permission-missing" });

  // Its library is in its own temporary partition; the Home gained only the staged code, which no reader of kept packages sees.
  // In a fresh folder of its own under the temporary root (`mkdtemp`), not at a name anyone can predict.
  const library = files(data).find(path => path.includes(`${draft.build_uuid}/s-`) && path.endsWith(`/libraries/${draft.plugin_uuid}.db`));
  assert.ok(library);
  assert.match(library.split("/")[0]!, /^molis-work-studio-sandbox-[0-9a-f]{16}-.{6}$/u);
  assert.deepEqual(homeFiles(), before,
    "no real partition, permission record, consent or library of the Home was written");
  assert.ok(files(join(home, "plugin-packages", STUDIO_SANDBOX_DIRECTORY, draft.build_uuid)).some(path => path.endsWith("/index.mjs")));
  writeFileSync(join(home, "plugin-packages", STUDIO_SANDBOX_DIRECTORY, "bundle.json"), "{}");
  assert.deepEqual(new PluginPackageStore(home).releasesOf(draft.plugin_uuid), []);
  assert.equal(new PluginPackageStore(home).record(draft.plugin_uuid), null);
  assert.throws(() => new PluginPackageStore(home).load(draft.plugin_uuid), { code: "plugin.package_missing" });

  // Reset stops it and empties it: the next start begins with an empty library.
  await call("plugin_builder.sandbox.reset", { build_uuid: draft.build_uuid });
  assert.deepEqual(files(data).filter(path => path.includes(draft.build_uuid)), []);
  assert.deepEqual(files(join(home, "plugin-packages", STUDIO_SANDBOX_DIRECTORY, draft.build_uuid)), []);
  const fresh = await call<StudioSandboxCall>("plugin_builder.sandbox.invoke", { build_uuid: draft.build_uuid, capability_id: "notes.list" });
  assert.deepEqual(fresh.output, []);

  // Deleting the draft takes its sandbox with it.
  await call("plugin_builder.drafts.delete", { build_uuid: draft.build_uuid });
  assert.deepEqual(files(data).filter(path => path.includes(draft.build_uuid)), []);
  assert.deepEqual(files(join(home, "plugin-packages", STUDIO_SANDBOX_DIRECTORY, draft.build_uuid)), []);
});

test("SLIM-17 a call that never returns holds up neither reset nor deleting the draft; the caller's cancellation ends its wait", async () => {
  const sandbox = pluginStudioSandboxFor(home, { extensionHost: async () => host, dataRoot: data });
  const partition = () => join(home, "projects", "personal");
  const service = new ActionService();
  service.registerProvider(pluginStudioActionProvider(home, partition, { sandbox: () => sandbox }));
  const person: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user", principal: simulatedPrincipal("user"), permissions: [...PLUGIN_STUDIO_PERMISSIONS] };
  const drafts = new StudioDrafts(home, partition);
  const draft = await drafts.create("Hangs");
  const folders = drafts.folders(draft.build_uuid);
  writeFileSync(join(folders.draft, "manifest.json"), JSON.stringify(manifest(draft.plugin_uuid)));
  writeFileSync(join(folders.draft, "src/index.ts"), NOTES_PLUGIN);
  await drafts.build(draft.build_uuid);
  const where = { build_uuid: draft.build_uuid, plugin_uuid: draft.plugin_uuid, build: folders.build, locale: null };

  // Cancelled by its caller: the wait ends at once.
  const controller = new AbortController();
  const waiting = sandbox.invoke(where, { capability_id: "notes.hang", input: {} }, controller.signal);
  setTimeout(() => controller.abort(), 50);
  await assert.rejects(waiting, (error: { code?: string }) => error.code === "actions.cancelled");

  // Not cancelled: reset still returns, and the hung call ends with the worker.
  const hung = sandbox.invoke(where, { capability_id: "notes.hang", input: {} });
  await new Promise(resolve => setTimeout(resolve, 50));
  await sandbox.reset({ build_uuid: draft.build_uuid });
  assert.equal((await hung).ok, false);

  // And deleting the draft returns while another call hangs.
  const again = sandbox.invoke(where, { capability_id: "notes.hang", input: {} });
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(await service.invoke(person, { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: "plugin_builder.drafts.delete" },
    { build_uuid: draft.build_uuid }), { removed: true });
  assert.equal((await again).ok, false);
  assert.deepEqual(files(join(home, "plugin-packages", STUDIO_SANDBOX_DIRECTORY, draft.build_uuid)), []);
});

/** A draft whose build is `source`, built, and where the sandbox calls find it. */
async function builtDraft(title: string, source: string, declared: Record<string, unknown> = {}) {
  const drafts = new StudioDrafts(home, () => join(home, "projects", "personal"));
  const draft = await drafts.create(title);
  const folders = drafts.folders(draft.build_uuid);
  writeFileSync(join(folders.draft, "manifest.json"), JSON.stringify({ ...manifest(draft.plugin_uuid), ...declared }));
  writeFileSync(join(folders.draft, "src/index.ts"), source);
  await drafts.build(draft.build_uuid);
  return { draft, where: { build_uuid: draft.build_uuid, plugin_uuid: draft.plugin_uuid, build: folders.build, locale: null } };
}

function sandboxWorkers(t: TestContext, hooks: { start?(): Promise<void>; stop?(): Promise<void> } = {}) {
  const live = new Set<string>();
  t.mock.method(host, "running", (key: string) => live.has(key));
  t.mock.method(host, "unload", async (key: string) => { live.delete(key); });
  const load = t.mock.method(host, "load", async (key: string) => {
    live.add(key);
    return { start: async () => { await hooks.start?.(); return { actions: NOTES_ACTIONS.map(({ capability_id }) => ({ capability_id, handle: () => null })), views: [] }; }, stop: hooks.stop };
  });
  return { live, load };
}

for (const stop of ["reset", "close"] as const) {
  test(`SLIM-17 sandbox ${stop} cancels queued starts, calls and previews before they stage a build`, async t => {
    const { live, load } = sandboxWorkers(t);
    const sandbox = pluginStudioSandboxFor(home, { extensionHost: async () => host, dataRoot: data });
    const { draft, where } = await builtDraft("Queued build", NOTES_PLUGIN);
    const pending = Promise.all([sandbox.start(where), sandbox.invoke(where, { capability_id: "notes.list", input: {} }), sandbox.preview(where)]);
    if (stop === "reset") await sandbox.reset({ build_uuid: draft.build_uuid });
    else await closePluginStudioSandbox(home);
    const results = await pending;
    try {
      assert.equal(load.mock.callCount(), 0);
      assert.equal(live.size, 0);
      assert.deepEqual(results.map(result => result.ok), [false, false, false]);
      assert.deepEqual(files(join(home, "plugin-packages", STUDIO_SANDBOX_DIRECTORY, draft.build_uuid)), []);
      assert.deepEqual(files(data).filter(path => path.includes(draft.build_uuid)), []);
    } finally {
      if (results.some(result => result.ok)) await sandbox.reset({ build_uuid: draft.build_uuid });
    }
  });
}

test("SLIM-17 sandbox reset invalidates a replacement waiting for the previous worker to stop", async t => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const { live } = sandboxWorkers(t, { stop: async () => { entered.resolve(); await release.promise; } });
  const sandbox = pluginStudioSandboxFor(home, { extensionHost: async () => host, dataRoot: data });
  const { draft, where } = await builtDraft("Replacing build", NOTES_PLUGIN);
  assert.equal((await sandbox.start(where)).ok, true);
  const replacing = sandbox.start(where);
  await entered.promise;
  await sandbox.reset({ build_uuid: draft.build_uuid });
  release.resolve();
  try {
    assert.equal((await replacing).ok, false);
    assert.equal(live.size, 0);
    assert.deepEqual(files(data).filter(path => path.includes(draft.build_uuid)), []);
    assert.equal((await sandbox.start(where)).ok, true);
    assert.equal(live.size, 1);
  } finally { await sandbox.reset({ build_uuid: draft.build_uuid }); }
});

test("SLIM-17 sandbox close waits for a replacement to release the previous worker and its folders", async t => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const { live, load } = sandboxWorkers(t, { stop: async () => { entered.resolve(); await release.promise; } });
  const sandbox = pluginStudioSandboxFor(home, { extensionHost: async () => host, dataRoot: data });
  const { draft, where } = await builtDraft("Closing during replacement", NOTES_PLUGIN);
  assert.equal((await sandbox.start(where)).ok, true);
  const code = join(home, "plugin-packages", STUDIO_SANDBOX_DIRECTORY, draft.build_uuid);
  const library = files(data).find(path => path.includes(draft.build_uuid) && path.endsWith(`libraries/${draft.plugin_uuid}.db`));
  assert.ok(library);
  const replacing = sandbox.start(where);
  await entered.promise;
  let closed = false;
  const closing = closePluginStudioSandbox(home).then(() => { closed = true; });
  await new Promise(resolve => setImmediate(resolve));
  const duringStop = { closed, workers: live.size, code: existsSync(code), library: existsSync(join(data, library)) };
  release.resolve();
  const [report] = await Promise.all([replacing, closing]);
  assert.deepEqual(duringStop, { closed: false, workers: 1, code: true, library: true });
  assert.equal(report.ok, false);
  assert.equal(load.mock.callCount(), 1);
  assert.equal(live.size, 0);
  assert.equal(existsSync(code), false);
  assert.equal(existsSync(join(data, library)), false);
});

test("SLIM-17 cancelling the wait leaves an unfinished sandbox start for reset to collect", async t => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const { live, load } = sandboxWorkers(t, { start: async () => { entered.resolve(); await release.promise; } });
  const sandbox = pluginStudioSandboxFor(home, { extensionHost: async () => host, dataRoot: data });
  const { draft, where } = await builtDraft("Cancelled wait", NOTES_PLUGIN);
  const caller = new AbortController();
  const start = sandbox.start(where, caller.signal);
  const queued = sandbox.invoke(where, { capability_id: "notes.list", input: {} }, caller.signal);
  await entered.promise;
  caller.abort();
  try {
    await assert.rejects(start, { code: "actions.cancelled", text_key: "common.error.cancelled" });
    await assert.rejects(queued, { code: "actions.cancelled", text_key: "common.error.cancelled" });
    assert.equal(live.size, 1);
    assert.ok(files(data).some(path => path.includes(draft.build_uuid)));
    await sandbox.reset({ build_uuid: draft.build_uuid });
    assert.equal(live.size, 0);
    assert.deepEqual(files(data).filter(path => path.includes(draft.build_uuid)), []);
  } finally { release.resolve(); }
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(load.mock.callCount(), 1);
  assert.equal(live.size, 0);
});

test("SLIM-17 a reset that is still stopping an earlier sandbox never removes a sandbox started after it", async () => {
  const sandbox = pluginStudioSandboxFor(home, { extensionHost: async () => host, dataRoot: data });
  // Its stop hook takes a while, so the reset is still stopping it when the next start stages its code and opens its library.
  const slowStop = NOTES_PLUGIN.replace("export default {", "export default {\n  stop() { return new Promise(resolve => setTimeout(resolve, 300)); },");
  const { draft, where } = await builtDraft("Slow stop", slowStop);
  assert.equal((await sandbox.start(where)).ok, true);
  const resetting = sandbox.reset({ build_uuid: draft.build_uuid });
  const starting = sandbox.start(where);
  await resetting;
  assert.equal((await starting).ok, true);
  const added = await sandbox.invoke(where, { capability_id: "notes.add", input: { text: "kept" } });
  assert.equal(added.ok, true, JSON.stringify(added.error));
  assert.ok(files(join(home, "plugin-packages", STUDIO_SANDBOX_DIRECTORY, draft.build_uuid)).some(path => path.endsWith("index.mjs")), "the new start's code is still staged");
  assert.ok(files(data).some(path => path.includes(draft.build_uuid) && path.endsWith(`libraries/${draft.plugin_uuid}.db`)), "the new start's library is still there");
  assert.deepEqual((await sandbox.invoke(where, { capability_id: "notes.list", input: {} })).output, ["kept"]);
  await sandbox.reset({ build_uuid: draft.build_uuid });
});

test("SLIM-17 a caller who cancels stops waiting on a start that hangs, and on the calls queued behind it", async () => {
  const sandbox = pluginStudioSandboxFor(home, { extensionHost: async () => host, dataRoot: data });
  const { draft, where } = await builtDraft("Hangs on start", "export default { start() { return new Promise(() => {}); } };\n", { databases: undefined });
  const starting = new AbortController(), calling = new AbortController();
  const start = sandbox.start(where, starting.signal);
  const call = sandbox.invoke(where, { capability_id: "notes.list", input: {} }, calling.signal);
  setTimeout(() => { starting.abort(); calling.abort(); }, 50);
  await assert.rejects(start, (error: { code?: string }) => error.code === "actions.cancelled");
  await assert.rejects(call, (error: { code?: string }) => error.code === "actions.cancelled");
  // The start that hangs is still cut off by a reset.
  await sandbox.reset({ build_uuid: draft.build_uuid });
  assert.deepEqual(files(join(home, "plugin-packages", STUDIO_SANDBOX_DIRECTORY, draft.build_uuid)), []);
});

test("SLIM-17 a sandbox refusal uses the draft's own words in the caller's language and cannot borrow platform words", async () => {
  const drafts = new StudioDrafts(home, () => join(home, "projects", "personal"));
  const draft = await drafts.create("Translated notes");
  const folders = drafts.folders(draft.build_uuid);
  const locales = { default: "en", available: ["en", "ja"], text_prefix: "notes" };
  writeFileSync(join(folders.draft, "manifest.json"), JSON.stringify({ ...manifest(draft.plugin_uuid, [declaredAction("notes.check")]), ui: { contributions: [], locales } }));
  mkdirSync(join(folders.draft, "locales"), { recursive: true });
  for (const [locale, sentence] of Object.entries({ en: "Check {name}", ja: "「{name}」を確認してください" })) {
    writeFileSync(join(folders.draft, "locales", locale + ".json"), JSON.stringify({
      format_version: 1, owner: draft.plugin_uuid, locale, messages: { "notes.error.check": sentence },
    }));
  }
  writeFileSync(join(folders.draft, "src/index.ts"), `
    export default { start() { return { actions: [{ capability_id: "notes.check", version: 1, handle(_caller: any, input: any) {
      throw Object.assign(new Error("Draft diagnostic"), { code: "notes.invalid", kind: "invalid",
        text_key: input.foreign ? "workbench.plugin-studio.error.draft-missing" : "notes.error.check", text_args: { name: input.name } });
    } }] }; } };`);
  assert.deepEqual((await drafts.build(draft.build_uuid)).errors, []);
  const sandbox = pluginStudioSandboxFor(home, { extensionHost: async () => host, dataRoot: data });
  const name = "  One & 二  ";
  const check = (locale: string, foreign = false) => sandbox.invoke({ ...draft, build: folders.build, locale },
    { capability_id: "notes.check", input: { name, foreign } });
  try {
    for (const [locale, text] of [["en", `Check ${name}`], ["ja", `「${name}」を確認してください`]] as const) {
      const result = await check(locale);
      assert.equal(result.ok, false);
      assert.partialDeepStrictEqual(result.error, { code: "notes.invalid", text_key: "notes.error.check", text_args: { name }, text });
    }
    const foreign = await check("ja", true);
    assert.partialDeepStrictEqual(foreign.error, { code: "notes.invalid", text_key: "common.error.invalid", text: workbenchPlatformText.pack("ja")!.messages["common.error.invalid"] });
    assert.ok(foreign.error && !("text_args" in foreign.error));
  } finally { await sandbox.reset({ build_uuid: draft.build_uuid }); }
});

test("SLIM-17 a build whose start throws is reported with its stack; closing the Host removes every sandbox", async () => {
  const sandbox = pluginStudioSandboxFor(home, { extensionHost: async () => host, dataRoot: data });
  const drafts = new StudioDrafts(home, () => join(home, "projects", "personal"));
  const draft = await drafts.create("Broken");
  const folders = drafts.folders(draft.build_uuid);
  writeFileSync(join(folders.draft, "manifest.json"), JSON.stringify({ ...manifest(draft.plugin_uuid, []), databases: undefined }));
  writeFileSync(join(folders.draft, "src/index.ts"), "export default { start() { throw new Error('not ready yet'); } };\n");
  await drafts.build(draft.build_uuid);
  const report = await sandbox.start({ build_uuid: draft.build_uuid, plugin_uuid: draft.plugin_uuid, build: folders.build, locale: null });
  assert.equal(report.ok, false);
  assert.partialDeepStrictEqual(report.problems[0], { code: "start-failed", text_key: "workbench.plugin-studio.error.start-failed" });
  assert.doesNotMatch(report.problems[0]!.text, /not ready yet/);
  assert.ok(report.problems[0]!.stack);
  assert.match(report.problems[0]!.stack, /not ready yet/);

  writeFileSync(join(folders.draft, "src/index.ts"), "export default { start() { return { actions: [], views: [] }; } };\n");
  await drafts.build(draft.build_uuid);
  assert.equal((await sandbox.start({ build_uuid: draft.build_uuid, plugin_uuid: draft.plugin_uuid, build: folders.build, locale: null })).ok, true);
  await closePluginStudioSandbox(home);
  assert.deepEqual(files(join(home, "plugin-packages", STUDIO_SANDBOX_DIRECTORY)), []);
  assert.deepEqual(files(data).filter(path => path.includes(draft.build_uuid)), []);
});

test("114-3b an error in the draft names the draft's own files and lines, wherever it is thrown, and nothing of this computer", async () => {
  const sandbox = pluginStudioSandboxFor(home, { extensionHost: async () => host, dataRoot: data });
  const drafts = new StudioDrafts(home, () => join(home, "projects", "personal"));
  const draft = await drafts.create("Weeks"), folders = drafts.folders(draft.build_uuid);
  const of = { build_uuid: draft.build_uuid, plugin_uuid: draft.plugin_uuid, build: folders.build, locale: null };
  const actions = [declaredAction("notes.add", { permissions: ["notes:write"] }), declaredAction("notes.list", { query: true, permissions: ["notes:read"] }), declaredAction("notes.network")];
  writeFileSync(join(folders.draft, "manifest.json"), JSON.stringify(manifest(draft.plugin_uuid, actions)));
  writeFileSync(join(folders.draft, "src/week.ts"), [
    "/** The Monday of a day. */",
    "export function weekOf(day: any): number {",
    "  const at = day;",
    "  return at.getTime();",
    "}",
    "",
  ].join("\n"));
  writeFileSync(join(folders.draft, "src/index.ts"), `import { weekOf } from "./week.ts";
export default { start(context: any) { return { views: [], actions: [
  { capability_id: "notes.add", version: 1, async handle() { await null; return weekOf("2026-12-30"); } },
  { capability_id: "notes.list", version: 1, handle() { return context.services.database.all("SELECT nothing FROM nowhere"); } },
  { capability_id: "notes.network", version: 1, async handle() { await null; return await context.services.actions.invoke({ capability_id: "nobody.offers.this", version: 1 }, {}); } },
] }; } };
`);
  const built = await drafts.build(draft.build_uuid);
  assert.deepEqual(built.errors, []);
  assert.deepEqual(built.outputs.filter(path => path.endsWith(".map")), [], "the map goes into no package");
  const stackOf = async (capability_id: string) => { const call = await sandbox.invoke(of, { capability_id, input: {} }); assert.equal(call.ok, false); return call.error!.stack!; };
  const thrown = await stackOf("notes.add");
  assert.deepEqual(thrown.split("\n").slice(0, 2), ["TypeError: at.getTime is not a function", "    at weekOf (src/week.ts:4:13)"]);
  assert.match(thrown, /\(src\/index\.ts:3:\d+\)/u);
  // The platform refused what the draft asked of it: the draft's line that asked is named.
  assert.match(await stackOf("notes.list"), /src\/index\.ts:4:\d+/u);
  // Refused only later, the error comes from a message: the line that asked is still named.
  const later = await stackOf("notes.network");
  assert.doesNotMatch(later, /^TypeError/u, later);
  assert.match(later, /src\/index\.ts:5:\d+/u, later);
  for (const said of [thrown, later, await stackOf("notes.list")]) for (const path of [home, data, process.cwd()]) assert.ok(!said.includes(path), said);

  writeFileSync(join(folders.draft, "src/index.ts"), "import { weekOf } from './week.ts';\nexport default { start() {\n  weekOf('2026-12-30');\n} };\n");
  await drafts.build(draft.build_uuid);
  const report = await sandbox.start(of);
  assert.match(report.problems[0]!.stack!, /^TypeError: at\.getTime is not a function\n {4}at weekOf \(src\/week\.ts:4:13\)\n.*src\/index\.ts:3:3/u);
});

test("SLIM-17 closing the Host after its Home folder was deleted closes cleanly", async () => {
  // Not resolved on purpose: the Host closes with the path it was given, which may differ from the real one (/var and /private/var).
  const gone = mkdtempSync(join(tmpdir(), "molis-work-studio-gone-"));
  mkdirSync(join(gone, "plugin-packages"));
  pluginStudioSandboxFor(gone, { extensionHost: async () => host, dataRoot: data });
  rmSync(gone, { recursive: true, force: true });
  await closePluginStudioSandbox(gone);
  // A Home that never had a sandbox, and whose folder is gone too.
  await closePluginStudioSandbox(join(gone, "never-made"));
  assert.equal(existsSync(gone), false);
});

test("PR-10 / P0-19: drafts.delete and drafts.create enforce C-09 cancel/revocation across awaits", async () => {
  const partition = () => join(home, "projects", "personal");
  const drafts = new StudioDrafts(home, partition);
  const existing = await drafts.create("Keep me");
  const existingRoot = drafts.folders(existing.build_uuid).draft;
  const resetEntered = Promise.withResolvers<void>();
  const resetRelease = Promise.withResolvers<void>();
  const service = new ActionService();
  service.registerProvider(pluginStudioActionProvider(home, partition, {
    sandbox: () => ({
      start: async () => { throw new Error("unused"); },
      invoke: async () => { throw new Error("unused"); },
      preview: async () => { throw new Error("unused"); },
      rehearse: async () => { throw new Error("unused"); },
      readRehearsal: () => null, triedFor: () => "",
      spaces: async () => { throw new Error("unused"); }, trySpace: async () => { throw new Error("unused"); }, leaveSpace: async () => { throw new Error("unused"); },
      kept: () => [],
      reset: async () => { throw new Error("unused"); },
      observePage: async () => { throw new Error("Unexpected page check"); },
      running: () => null, instance: () => null, reopen: async () => null,
      clear: async () => { resetEntered.resolve(); await resetRelease.promise; },
    }),
  }));

  // 1. Abort + revoke while sandbox.clear is pending during drafts.delete -> DB row & folder survive.
  const deleteAbort = new AbortController();
  let deleteAllowed = true;
  const deleting = service.invoke({
    actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user",
    principal: simulatedPrincipal("user"), permissions: [...PLUGIN_STUDIO_PERMISSIONS],
    signal: deleteAbort.signal,
    assert_authority_current: () => { if (!deleteAllowed) throw new Error("DELETE_REVOKED"); },
  }, { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: "plugin_builder.drafts.delete" }, { build_uuid: existing.build_uuid });
  await resetEntered.promise;
  deleteAllowed = false;
  deleteAbort.abort();
  resetRelease.resolve();
  await assert.rejects(deleting, (error: unknown) =>
    error instanceof Error && (error.name === "AbortError" || /DELETE_REVOKED|cancelled/i.test(error.message)));
  assert.equal(drafts.get(existing.build_uuid).build_uuid, existing.build_uuid, "draft row must remain in home.db");
  assert.equal(existsSync(existingRoot), true, "draft folder must remain on disk");

  // 2. Abort + revoke in beforeEffect during drafts.create -> zero DB rows added, zero leftover folder.
  const beforeCount = drafts.list().length;
  const createAbort = new AbortController();
  let createAllowed = true;
  await assert.rejects(
    drafts.create("Should not exist", {
      signal: createAbort.signal,
      assertCurrent: () => { if (!createAllowed) throw new Error("CREATE_REVOKED"); },
      beforeEffect: async () => { createAllowed = false; createAbort.abort(); },
    }),
    (error: unknown) => error instanceof Error && (error.name === "AbortError" || /CREATE_REVOKED/.test(error.message)),
  );
  assert.equal(drafts.list().length, beforeCount, "aborted create must insert zero draft rows");
});

const MAIN_STAGE = { surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" };
const STAGED_NOTES = `
export default { start(context: any) {
  const notes: string[] = [];
  const surfaces = SURFACES;
  return { views: [{ descriptor: { contribution_id: "CONTRIBUTION", kind: "primary-page", label: "Notes", slots: [], surfaces } }], actions: [
    { capability_id: "staged.add", version: 1, handle(_caller: any, input: any) { notes.push(input.text); return notes.length; } },
    { capability_id: "staged.list", version: 1, handle(_caller: any, input: any) { return { rows: notes, input }; } },
  ] };
} };
`;

/** Writes a draft whose page is drawn from a first read, and says where its page stands as `surfaces` has it. */
function writeStagedNotes(folder: string, pluginUuid: string, surfaces: readonly object[] = [MAIN_STAGE]): void {
  const contribution = pluginUuid + ".main";
  const action = (capability_id: string, operation: string, effect: string) => ({ capability_id, operation, action: {
    local_id: capability_id, title: capability_id, description: capability_id, scope: "project", audiences: ["user", "agent"], subject_kinds: [], permissions: [],
    kind: operation === "query" ? "query" : "operation", effect, input_schema: { type: "object" }, output_schema: {},
  } });
  writeFileSync(join(folder, "manifest.json"), JSON.stringify({ ...manifest(pluginUuid), databases: undefined, permissions: [{ permission: "ui:register", reason: "views" }],
    actions: [action("staged.add", "command", "local_write"), action("staged.list", "query", "read")],
    ui: { contributions: [contribution], views: [{ view_id: "main", slot: "stage", title: "Notes", contribution_id: contribution, stage_data: { action: "staged.list", read_input: ["cursor"] } }] } }));
  writeFileSync(join(folder, "src/index.ts"), STAGED_NOTES.replace("CONTRIBUTION", contribution).replace("SURFACES", JSON.stringify(surfaces)));
}

test("the preview reads its stage and hears of changes only from its own live sandbox, by the installed page's rules", async () => {
  const sandbox = pluginStudioSandboxFor(home, { extensionHost: async () => host, dataRoot: data });
  const drafts = new StudioDrafts(home, () => join(home, "projects", "personal")), draft = await drafts.create("Staged notes");
  const folders = drafts.folders(draft.build_uuid);
  writeStagedNotes(folders.draft, draft.plugin_uuid);
  const built = await drafts.build(draft.build_uuid);
  assert.equal(built.ok, true, JSON.stringify(built.errors));
  const where = { build_uuid: draft.build_uuid, plugin_uuid: draft.plugin_uuid, build: folders.build, locale: null };
  const preview = await sandbox.preview(where);
  assert.ok(preview.ok && preview.preview_url, JSON.stringify(preview.problems));

  const server = createServer(async (request, response) => {
    const origin = `http://${request.headers.host}`;
    if (!await handlePluginStudioSandboxPreviewHttp(request, response, new URL(request.url!, origin), home, origin)) { response.writeHead(404); response.end(); }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const origin = `http://127.0.0.1:${address.port}`, signed = preview.preview_url.split("?")[1]!;
    const post = async (route: string, body: unknown, query = signed) => {
      const response = await fetch(`${origin}/api/plugin-studio/sandbox-preview/${draft.build_uuid}/${route}?${query}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      return { status: response.status, body: await response.json() as StudioSandboxCall };
    };
    const stage = (path = "", plugin = draft.plugin_uuid) => post("stage", { path: `/api/stage/${plugin}${path}` });
    const forged = signed.replace(/k=[0-9a-f]+/u, "k=" + "0".repeat(64));

    assert.deepEqual((await stage("?cursor=2")).body.output, { producer: preview.instance_id, page: { data: { rows: [], input: { cursor: "2" } }, request: { cursor: "2" } } });
    for (const refused of [await stage("?page=2"), await stage("?cursor=1&cursor=2"), await stage("", "00000000-0000-4000-8000-000000000001"), await post("stage", {})]) {
      assert.equal(refused.body.ok, false);
      assert.ok(refused.status >= 400, String(refused.status));
    }
    assert.equal((await post("stage", { path: `/api/stage/${draft.plugin_uuid}` }, forged)).status, 404);
    assert.equal((await fetch(`${origin}/studio-sandbox/${draft.build_uuid}/events?${forged}`)).status, 404);

    const events = await fetch(`${origin}/studio-sandbox/${draft.build_uuid}/events?${signed}`);
    assert.equal(events.status, 200);
    const reader = events.body!.pipeThrough(new TextDecoderStream()).getReader();
    const frame = async () => JSON.parse((await reader.read()).value!.slice("data: ".length)) as Record<string, unknown>;
    assert.equal((await post("invoke", { capability_id: "staged.add", input: { text: "a" } }, signed + "&p=this-page")).body.output, 1);
    assert.partialDeepStrictEqual(await frame(), { kind: "invalidate", plugin_uuid: draft.plugin_uuid, topics: ["self"], origin_page: "this-page" });
    await sandbox.invoke(where, { capability_id: "staged.add", input: { text: "b" } });
    assert.equal("origin_page" in await frame(), false, "a change from elsewhere names no page, so every open preview hears of it");
    assert.equal((await post("invoke", { capability_id: "staged.list", provider_id: "another-plugin", input: {} })).body.error?.code, "actions.forbidden");

    await sandbox.reset({ build_uuid: draft.build_uuid });
    assert.equal((await reader.read()).done, true, "the stream ends with the sandbox it followed");
    assert.equal((await stage()).status, 404);
    assert.equal((await fetch(`${origin}/studio-sandbox/${draft.build_uuid}/events?${signed}`)).status, 404);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test("a page the Host would not find is named as the draft starts, with what its page has to declare", async () => {
  const sandbox = pluginStudioSandboxFor(home, { extensionHost: async () => host, dataRoot: data });
  const drafts = new StudioDrafts(home, () => join(home, "projects", "personal"));
  for (const surfaces of [[], [{ ...MAIN_STAGE, surface_id: "main" }], [{ ...MAIN_STAGE, target_slot_id: "workbench.side" }], [MAIN_STAGE, { ...MAIN_STAGE, target_slot_id: "workbench.side" }]]) {
    const draft = await drafts.create("Lost page"), folders = drafts.folders(draft.build_uuid);
    writeStagedNotes(folders.draft, draft.plugin_uuid, surfaces);
    assert.equal((await drafts.build(draft.build_uuid)).ok, true);
    const where = { build_uuid: draft.build_uuid, plugin_uuid: draft.plugin_uuid, build: folders.build, locale: "en" }, report = await sandbox.start(where);
    assert.equal(report.ok, false);
    assert.equal(report.problems[0]!.code, "page-surface");
    assert.ok(report.problems[0]!.detail?.includes(JSON.stringify(MAIN_STAGE)) && report.problems[0]!.detail.includes(JSON.stringify(surfaces)), report.problems[0]!.detail);
    assert.equal(sandbox.running(where), null);
    assert.deepEqual((await sandbox.preview(where)).problems, report.problems);
  }
});

test("114-1 what one member tests never clears another's: each conversation has a sandbox of its own, and deleting the draft clears them all", async () => {
  const sandbox = pluginStudioSandboxFor(home, { extensionHost: async () => host, dataRoot: data }), drafts = new StudioDrafts(home, () => join(home, "projects", "personal"));
  const draft = await drafts.create("Shared"), folders = drafts.folders(draft.build_uuid);
  writeFileSync(join(folders.draft, "manifest.json"), JSON.stringify(manifest(draft.plugin_uuid)));
  writeFileSync(join(folders.draft, "src/index.ts"), NOTES_PLUGIN);
  const { version } = await drafts.build(draft.build_uuid);
  const of = (conversation?: string) => ({ build_uuid: draft.build_uuid, plugin_uuid: draft.plugin_uuid, build: folders.build, locale: "en", ...(conversation ? { conversation } : {}) });
  const notes = async (conversation?: string) => (await sandbox.invoke(of(conversation), { capability_id: "notes.list", input: {} })).output;
  for (const conversation of [undefined, "qa", "frontend"]) await sandbox.invoke(of(conversation), { capability_id: "notes.add", input: { text: conversation ?? "person" } });
  assert.equal((await sandbox.start(of("frontend"))).version, version, "a fresh start empties the caller's own");
  assert.deepEqual([await notes(), await notes("qa"), await notes("frontend")], [["person"], ["qa"], []]);
  assert.equal(sandbox.running(of("qa")), version);
  await sandbox.reset(of("qa"));
  assert.equal(sandbox.running(of("qa")), null);
  assert.deepEqual(await notes(), ["person"]);
  await sandbox.clear(draft.build_uuid);
  assert.deepEqual([sandbox.running(of()), sandbox.running(of("frontend"))], [null, null]);
  assert.deepEqual(files(data).filter(path => path.includes(draft.build_uuid)), []);
});

test("56-3 an input the action's schema refuses is refused in the sandbox too, and an undeclared field reaches no handler", async () => {
  const sandbox = pluginStudioSandboxFor(home, { extensionHost: async () => host, dataRoot: data }), drafts = new StudioDrafts(home, () => join(home, "projects", "personal"));
  const draft = await drafts.create("Strict"), folders = drafts.folders(draft.build_uuid);
  const declared = { capability_id: "strict.echo", operation: "query", action: { title: "Echo", description: "Answer what it was given.", kind: "query", scope: "project", effect: "read", audiences: ["user"], permissions: [], subject_kinds: [],
    input_schema: { type: "object", properties: { text: { type: "string", minLength: 1 } }, required: ["text"] }, output_schema: { type: "object" } } };
  writeFileSync(join(folders.draft, "manifest.json"), JSON.stringify({ ...manifest(draft.plugin_uuid), actions: [declared] }));
  writeFileSync(join(folders.draft, "src/index.ts"), "export default { start() { return { views: [], actions: [{ capability_id: \"strict.echo\", version: 1, handle(_caller: any, input: any) { return { given: input }; } }] }; } };\n");
  assert.deepEqual((await drafts.build(draft.build_uuid)).errors, []);
  const of = { build_uuid: draft.build_uuid, plugin_uuid: draft.plugin_uuid, build: folders.build, locale: "en" };
  const call = (input: unknown) => sandbox.invoke(of, { capability_id: "strict.echo", input });
  assert.deepEqual((await call({ text: "a", actor_id: "someone" })).output, { given: { text: "a" } });
  for (const input of [{}, { text: 3 }, { text: "" }, null]) {
    const refused = await call(input);
    assert.equal(refused.ok, false, JSON.stringify(input));
    assert.equal(refused.error?.code, "actions.input_invalid", JSON.stringify(input));
  }
  await sandbox.clear(draft.build_uuid);
});

test("a draft keeps private values and ranks its own texts in the sandbox as it does once installed; a reset empties them", async () => {
  const sandbox = pluginStudioSandboxFor(home, { extensionHost: async () => host, dataRoot: data }), drafts = new StudioDrafts(home, () => join(home, "projects", "personal"));
  const draft = await drafts.create("Private"), folders = drafts.folders(draft.build_uuid);
  writeFileSync(join(folders.draft, "manifest.json"), JSON.stringify(manifest(draft.plugin_uuid, ["private.set", "private.get", "private.words"].map(id => declaredAction(id)))));
  writeFileSync(join(folders.draft, "src/index.ts"), `export default { start({ services }: any) { return { views: [], actions: [
    { capability_id: "private.set", version: 1, handle(_caller: any, input: any) { services.storage.set("last", input.text); return services.storage.get("last"); } },
    { capability_id: "private.get", version: 1, handle() { return { last: services.storage.get("last") ?? null, first: services.retrieval.rank("salary", ["weather", "salary table"])[0] }; } },
    { capability_id: "private.words", version: 1, async handle() { return (await services.interaction.nextSteps({ questions: [], cards: [], finished: true })).label; } },
  ] }; } };\n`);
  assert.deepEqual((await drafts.build(draft.build_uuid)).errors, []);
  const of = { build_uuid: draft.build_uuid, plugin_uuid: draft.plugin_uuid, build: folders.build, locale: "en" };
  const call = async (capability_id: string, input: unknown = {}) => { const answer = await sandbox.invoke(of, { capability_id, input }); assert.equal(answer.ok, true, JSON.stringify(answer.error)); return answer.output; };
  const before = files(home).filter(path => !path.startsWith(`plugin-packages/${STUDIO_SANDBOX_DIRECTORY}/`) && !/-(wal|shm|journal)$/u.test(path));
  assert.equal(await call("private.set", { text: "kept" }), "kept");
  assert.deepEqual(await call("private.get"), { last: "kept", first: 1 });
  const label = async (locale: string) => (await sandbox.invoke({ ...of, locale }, { capability_id: "private.words", input: {} })).output;
  assert.notEqual(await label("en"), await label("zh"), "the platform's own words are in the preview's language");
  assert.deepEqual(files(home).filter(path => !path.startsWith(`plugin-packages/${STUDIO_SANDBOX_DIRECTORY}/`) && !/-(wal|shm|journal)$/u.test(path)), before, "nothing of it is written in the Home");
  await sandbox.clear(draft.build_uuid);
  assert.deepEqual(await call("private.get"), { last: null, first: 1 });
  await sandbox.clear(draft.build_uuid);
});

test("114-2 QA a plugin that does not start a second time has failed, and QA is told where; a sandbox that went meanwhile says nothing of it", { timeout: 60_000 }, async t => {
  const h = await checksBooks(t, [{ statement: "A book stays", expected: "It is there after reopening", via: "saved" }, { statement: "Books are listed", expected: "All of them", via: "action" }]);
  await h.build("await keep('Its own first book');");
  assert.equal((await h.call<StudioSandboxReport>("sandbox.test")).ok, true, "once it starts");
  const [stays, listed] = await h.record([0, [adds({ title: "Emma" }), reopen, counts(2)]], [1, [counts(2)]]);
  assert.deepEqual([stays!.result, stays!.recorded, stays!.steps.map(({ kind, ok }) => [kind, ok])], ["failed", true, [["invoke", true], ["reopen", false]]]);
  assert.match(stays!.problem!, /src\/index\.ts:\d+/u, "where in the draft's own files");
  assert.deepEqual([listed!.result, listed!.recorded], [null, false], "its sandbox is over: nothing more was run in it");
  await h.build("await new Promise(resolve => setTimeout(resolve, 300));");
  await h.call("sandbox.test");
  const cut = h.record([0, [adds({ title: "Emma" }), reopen, counts(1)]]);
  cut.catch(() => undefined);
  const underWay = async () => (await h.call<StudioQaState>("requirements.get")).requirements[0]!;
  while ((await underWay()).verification?.steps.length !== 1) await new Promise(resolve => setTimeout(resolve, 10));
  await h.call("sandbox.reset");
  await assert.rejects(cut, { code: "plugin_builder.qa_unfounded" });
  assert.equal((await underWay()).result, null);
});

test("114-2 QA a finding that is written wrong is answered with what is wrong and not recorded, and the others of the call are", { timeout: 60_000 }, async t => {
  const routes = ["action", "saved", "table", "page", "page_saved", "layout", "person", "refused", "action"] as const;
  const h = await checksBooks(t, routes.map((via, at) => ({ statement: `Need ${at}`, expected: "So it is", via })), { answers: "already" });
  const click = { kind: "click", node: "node_add", shows: "Book saved" };
  const wrong: readonly (readonly [number, object[]])[] = [
    [0, [adds({ title: "Emma" })]], [1, [adds({ title: "Emma" }), counts(1)]], [2, [{ kind: "tables" }, reopen, counts(1)]], [3, [{ ...click, hides: "Gone" }]], [4, [click, reopen, counts(1)]], [5, [{ kind: "layout" }]], [6, [counts(0)]], [7, [adds({ title: "" }, { refused: "actions.input_invalid" }), counts(0)]]];
  const answers = await h.record(...wrong, [8, [counts(0)]]);
  for (const { result, recorded } of answers.slice(0, -1)) assert.deepEqual([result, recorded], [null, false]);
  assert.equal(new Set(answers.slice(0, -1).map(({ problem }) => problem)).size, wrong.length, "each is told its own");
  assert.equal(answers.at(-1)!.result, "passed");
  assert.deepEqual(await h.titles(), [], "nothing of them was carried out");
  // A drag says what it goes over, or what it takes hold of and how far.
  for (const drag of [{ node: "node_add" }, { text: " " }, { node: "node_add", text: "Emma", by: { right: 5 } }]) assert.match((await h.record([3, [{ kind: "drag", ...drag, shows: "Book saved" }]]))[0]!.problem!, /^Give drag /u);
  // Written right, but true before the control was used.
  assert.deepEqual((await h.record([3, [click]])).map(({ result, recorded }) => [result, recorded]), [[null, false]]);
});

test("114-2 QA words have gone once they stay away, not where the page is drawn anew with them", async () => {
  const answers = (...given: boolean[]) => async () => given.length > 1 ? given.shift()! : given[0]!, current = () => undefined;
  assert.equal(await comes(answers(true, false), current, 400, 120), false, "it was so for a moment");
  assert.equal(await comes(answers(false, true, false, true), current, 5_000, 120), true);
  assert.equal(await comes(answers(true, false), current, 400), true, "what comes counts at once");
});

test("114-2 QA the examples QA is given work as they are written", { timeout: 60_000 }, async t => {
  const prompt = readFileSync(new URL("../horizontal/plugin-studio/prompts/plugin-studio-qa.md", import.meta.url), "utf8");
  const examples = [...prompt.matchAll(/`(\{"kind".*?\})`/gu)].map(([, example]) => JSON.parse(example!) as { kind: string; refused?: string; checks?: unknown });
  const of = (kind: string, more: (example: typeof examples[number]) => boolean = () => true) => examples.find(example => example.kind === kind && more(example))!;
  const h = await checksBooks(t, [{ statement: "Lists", expected: "One book", via: "action" }, { statement: "Press", expected: "It says so", via: "page" }, { statement: "Keeps", expected: "One more", via: "saved" }, { statement: "Refuses", expected: "It is not taken", via: "refused" }]);
  await h.put("Middlemarch");
  for (const example of examples.filter(({ kind }) => kind === "invoke")) { const [answer] = await h.record(example.refused ? [3, [example, of("reopen"), counts(1)]] : [0, [example]]); assert.equal(answer!.result, "passed", `${JSON.stringify(example)} ${answer!.problem}`); }
  assert.ok(of("invoke", ({ refused }) => refused !== undefined) && of("invoke", ({ checks }) => checks !== undefined) && of("tables") && of("layout"));
  assert.equal((await h.record([2, [adds({ title: "Emma" }), of("reopen"), counts(2)]]))[0]!.result, "passed");
  const used = examples.filter(({ kind }) => ["click", "drag", "scroll"].includes(kind));
  assert.deepEqual([...new Set(used.map(({ kind }) => kind))].sort(), ["click", "drag", "scroll"]);
  for (const example of used) assert.equal((await h.record([1, [example]]))[0]!.result, "passed");
});

// The development handbook is all a member of the Studio has to go by, so what it shows as a whole plugin is one: taken from the chapter as
// it is written, it builds without a warning, starts, and its page and actions work.
test("114-1 the handbook's complete plugin builds as it is written and runs in the Studio's sandbox", { timeout: 60_000 }, async t => {
  const sandbox = pluginStudioSandboxFor(home, { extensionHost: async () => host, dataRoot: data });
  const drafts = new StudioDrafts(home, () => join(home, "projects", "personal"));
  const draft = await drafts.create("Reading list"), folders = drafts.folders(draft.build_uuid);
  t.after(async () => { await sandbox.clear(draft.build_uuid); });
  writeHandbookPlugin(folders.draft, draft.plugin_uuid);
  const built = await drafts.build(draft.build_uuid);
  assert.deepEqual([built.errors, built.warnings], [[], []]);
  assert.deepEqual(drafts.description(draft.build_uuid)!.manifest.actions!.map(({ action }) => action.audiences), [["user", "agent"], ["user", "agent"]], "what it says nothing of is open to the Assistant too");

  const of = { build_uuid: draft.build_uuid, plugin_uuid: draft.plugin_uuid, build: folders.build, locale: "en" }, call = async (capability_id: string, input: object) => sandbox.invoke(of, { capability_id: `reading.books.${capability_id}`, input });
  assert.equal((await sandbox.preview(of)).ok, true);
  assert.deepEqual((await call("list", {})).output, { books: [], next_cursor: null });
  assert.equal((await call("add", { title: " " })).error?.code, "actions.input_invalid");
  for (let at = 1; at <= 31; at++) assert.equal((await call("add", { title: `Book ${at}` })).ok, true);
  type List = { books: { title: string }[]; next_cursor: string | null };
  const first = (await call("list", {})).output as List, rest = (await call("list", { cursor: first.next_cursor })).output as List;
  assert.equal(first.books.length, 30);
  assert.equal(rest.next_cursor, null);
  assert.equal(new Set([...first.books, ...rest.books].map(({ title }) => title)).size, 31, "every book once, over two pages");
});
