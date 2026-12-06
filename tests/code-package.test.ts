/**
 * The code package (`PLUGIN_PACKAGE_FILES`), the one install format every plugin is built to, and the definition the Host runs it
 * by: its code runs in the Home's ExtensionHost, one worker per plugin with each running instance a channel of its own there, started
 * again on the next use when it ended.
 */
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_PACKAGE_FILES, type PluginContribution, type PluginManifest, type PluginPackagePayload, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import {
  assertCodeRoots, BUILTIN_PLUGINS_DIRECTORY, codePackageDefinition, ExtensionHost, extensionHostCodeRoots, extensionHostLaunch, PLATFORM_PLUGIN_REGISTRATIONS,
  codeClientKey, codeClientRequest, installedCodeClient, PLUGIN_STOP_HOOK_MS, readCodePackage,
} from "@molis-ai/molis-work-app-local-host";
import { attentionOwnerPlugin } from "./fixtures/attention-owner-plugin.js";
import { writeFixturePackage } from "./fixtures/plugin-code-package.js";

const PLUGIN = "6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b", PUBLISHED_AT = "2026-12-03T00:00:00.000Z";
type Release = Parameters<typeof codePackageDefinition>[0];

function manifest(over: Partial<PluginManifest> = {}): PluginManifest {
  return { plugin_uuid: PLUGIN, version: "1.0.0", name: "Counter", kind: "app",
    publisher: { publisher_id: "example", signature: "code-package-test" }, entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
    permissions: [], capabilities: { provides: [], consumes: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, ...over };
}

function payload(files: Record<string, string>, declared = manifest()): PluginPackagePayload {
  const all = { [PLUGIN_PACKAGE_FILES.manifest]: JSON.stringify(declared), ...files };
  return { manifest: declared, files: Object.entries(all).map(([path, content]) => ({ path, content_base64: Buffer.from(content).toString("base64") })) };
}

const refused = (run: () => unknown, detail: RegExp) => assert.throws(run, (error: unknown) =>
  error instanceof ActionError && error.code === "plugin.declaration_invalid" && detail.test(JSON.stringify({ message: error.message, details: error.details })));

test("a code package is read into its Manifest, its code and its page, exactly as shipped", () => {
  const read = readCodePackage(payload({ [PLUGIN_PACKAGE_FILES.entry]: "export default {};\n", [PLUGIN_PACKAGE_FILES.client]: "export default () => {};\n" }));
  assert.equal(read.manifest.plugin_uuid, PLUGIN);
  assert.equal(Buffer.from(read.code).toString(), "export default {};\n");
  assert.equal(Buffer.from(read.client!).toString(), "export default () => {};\n");
  assert.equal("permissions" in read, false, "the package adds nothing to what its Manifest declares");
});

test("a code package holding a file its format has no place for, a different manifest.json, or empty code is refused", () => {
  const entry = { [PLUGIN_PACKAGE_FILES.entry]: "export default {};\n" };
  refused(() => readCodePackage(payload({ ...entry, "extra.js": "1" })), /extra\.js/);
  const shipped = payload(entry);
  shipped.files = shipped.files.map(file => file.path === PLUGIN_PACKAGE_FILES.manifest
    ? { ...file, content_base64: Buffer.from(JSON.stringify(manifest({ name: "Other" }))).toString("base64") } : file);
  refused(() => readCodePackage(shipped), /manifest\.json/);
  refused(() => readCodePackage(payload({ [PLUGIN_PACKAGE_FILES.entry]: "" })), /index\.mjs/);
  refused(() => readCodePackage(payload({ ...entry, [PLUGIN_PACKAGE_FILES.client]: "" })), /client\.mjs/);
});

let home: string;
let host: ExtensionHost;
let entries = 0;

before(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "code-package-home-")));
  await mkdir(join(home, "plugin-packages"));
  const roots = assertCodeRoots(extensionHostCodeRoots(home), { home, allowedInHome: [join(home, "plugin-packages")] });
  const launch = await extensionHostLaunch(roots);
  host = new ExtensionHost({ launch, silenceMs: 1_000 });
});
after(async () => {
  await host.stop();
  await rm(home, { recursive: true, force: true });
});

/** A code package's code as installed, and the definition the Host runs it by. */
async function installed(source: string) {
  const directory = join(home, "plugin-packages", `edition-${++entries}`);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, PLUGIN_PACKAGE_FILES.entry), source);
  const release: Release = { pluginId: PLUGIN, directory, publishedAt: PUBLISHED_AT, packaged: { manifest: manifest(), code: { entrySha256: "test" } } };
  return codePackageDefinition(release, { host: async () => host });
}

// Each instance of the code counts on its own (the package exports a function, called once per instance); a count of 1 after a restart
// is a fresh worker.
const COUNTER = `export default () => {
  let starts = 0, calls = 0;
  return {
    start(context) {
      starts += 1;
      return { kind: "app", views: [], actions: [{ capability_id: "counter.count", handle() { calls += 1; return { starts, calls, project: context.project_id }; } },
        { capability_id: "counter.hang", handle() { for (;;) {} } }] };
    },
    stop() { starts = -1; },
  };
};\n`;

/** The same counter exported as one definition: every instance shares it, and the module state it closes over. */
const SHARED_COUNTER = `let calls = 0;
export default {
  start(context) {
    return { kind: "app", views: [], actions: [{ capability_id: "counter.count", handle() { calls += 1; return { calls, project: context.project_id }; } }] };
  },
};\n`;

const context = (project_id: string): PluginStartContext => ({ install_id: "install-1", installation_generation: "g1", provider_id: PLUGIN, plugin_id: PLUGIN,
  version: "1.0.0", deployment: "local", grants: [], project_id, requireGrant() {} });
/** The handler of `id`, called as the test calls it: with no caller, which the counter does not read. */
const action = (contribution: PluginContribution, id: string): (() => unknown) => {
  const found = contribution.actions?.find(item => item.capability_id === id);
  assert.ok(found, `${id} is contributed`);
  return () => found.handle(undefined as never, undefined);
};

test("each partition's instance of a code package runs in the plugin's one worker, with a definition of its own when the package exports a function", async () => {
  const definition = await installed(COUNTER);
  assert.equal(definition.execution, "sandbox", "the code does not run in the Host process");
  const first = await definition.start(context("p1")), second = await definition.start(context("p2"));
  assert.deepEqual(await action(first, "counter.count")(), { starts: 1, calls: 1, project: "p1" });
  assert.deepEqual(await action(first, "counter.count")(), { starts: 1, calls: 2, project: "p1" });
  assert.deepEqual(await action(second, "counter.count")(), { starts: 1, calls: 1, project: "p2" }, "nothing is shared with the other partition's instance");
  await definition.stop!(context("p1"));
  await definition.stop!(context("p2"));
});

test("a code package that exports one definition shares it, and its own module state, between its instances", async () => {
  const definition = await installed(SHARED_COUNTER);
  const first = await definition.start(context("p1")), second = await definition.start(context("p2"));
  assert.deepEqual(await action(first, "counter.count")(), { calls: 1, project: "p1" });
  assert.deepEqual(await action(second, "counter.count")(), { calls: 2, project: "p2" });
  await definition.stop!(context("p1"));
  await definition.stop!(context("p2"));
});

test("a code package's instance that stopped answering is started again on its next use; the hanging call is not repeated", async () => {
  const definition = await installed(COUNTER);
  const contribution = await definition.start(context("p1"));
  assert.deepEqual(await action(contribution, "counter.count")(), { starts: 1, calls: 1, project: "p1" });
  assert.throws(() => action(contribution, "counter.hang")(), (error: unknown) => error instanceof ActionError && error.code === "extension_host.not_answering");
  // The same function the Runtime holds reaches a new worker, started with the context the instance was started with.
  assert.deepEqual(await action(contribution, "counter.count")(), { starts: 1, calls: 1, project: "p1" });
  assert.deepEqual(await action(contribution, "counter.count")(), { starts: 1, calls: 2, project: "p1" });
  await definition.stop!(context("p1"));
});

test("a stopped instance of a code package is not started again by a call it handed out", async () => {
  const definition = await installed(COUNTER);
  const contribution = await definition.start(context("p1"));
  await definition.stop!(context("p1"));
  assert.throws(() => action(contribution, "counter.count")(), (error: unknown) => error instanceof ActionError && error.code === "extension_host.plugin_stopped");
  // Started again by the Runtime, it runs as new.
  const again = await definition.start(context("p1"));
  assert.deepEqual(await action(again, "counter.count")(), { starts: 1, calls: 1, project: "p1" });
  await definition.stop!(context("p1"));
});

// A start that takes a while in every worker, and a stop hook that never ends.
const SLOW = `export default {
  async start() {
    await new Promise(resolve => setTimeout(resolve, 300));
    return { kind: "app", views: [], actions: [{ capability_id: "slow.ok", handle() { return "ok"; } }, { capability_id: "slow.hang", handle() { for (;;) {} } }] };
  },
  stop() { return new Promise(() => {}); },
};\n`;
const stoppedError = (error: unknown) => error instanceof ActionError && error.code === "extension_host.plugin_stopped";

test("a code package's stop hook that never ends holds up no stop: the Host stops waiting as it does for any plugin's, and ends the worker", async () => {
  const definition = await installed(SLOW);
  const contribution = await definition.start(context("p1"));
  const began = Date.now();
  await definition.stop!(context("p1"));
  assert.ok(Date.now() - began < PLUGIN_STOP_HOOK_MS + 2_000, "the stop returns once the Host stops waiting for the hook");
  assert.throws(() => action(contribution, "slow.ok")(), stoppedError);
  // Its worker is gone: a worker still running under the instance would refuse the next start of the same partition.
  const again = await definition.start(context("p1"));
  assert.equal(await action(again, "slow.ok")(), "ok");
  await definition.stop!(context("p1"));
});

test("an instance stopped while its code is being started again stays stopped: the call that started it fails and nothing runs on", async () => {
  const definition = await installed(SLOW);
  const contribution = await definition.start(context("p1"));
  assert.throws(() => action(contribution, "slow.hang")(), (error: unknown) => error instanceof ActionError && error.code === "extension_host.not_answering");
  // The next call starts the code again; the instance is stopped before that start is done.
  const restarting = action(contribution, "slow.ok")() as Promise<unknown>;
  await definition.stop!(context("p1"));
  await assert.rejects(restarting, stoppedError);
  assert.throws(() => action(contribution, "slow.ok")(), stoppedError, "a later call is refused, not started again");
  const again = await definition.start(context("p1"));
  assert.equal(await action(again, "slow.ok")(), "ok", "no worker of the stopped instance is left under its key");
  await definition.stop!(context("p1"));
});

test("a code package whose start fails leaves no worker running and can be started again", async () => {
  const definition = await installed(`let tries = 0; export default { start() { tries += 1; throw new Error("not ready"); } };\n`);
  await assert.rejects(definition.start(context("p1")), /not ready/);
  await assert.rejects(definition.start(context("p1")), /not ready/, "a failed start leaves nothing behind that refuses the next");
});

test("a code package's page code is served only at the address its Host handed out: the installed hash and this Host's key for it (C-01)", async () => {
  const directory = join(home, "plugin-packages", "client-edition");
  await mkdir(directory, { recursive: true });
  const source = "export default (host) => { host.ready?.(); };\n", sha = createHash("sha256").update(source).digest("hex");
  await writeFile(join(directory, PLUGIN_PACKAGE_FILES.client), source);
  const release = (code: { entrySha256: string; clientSha256?: string }): Release => ({ pluginId: PLUGIN, directory, publishedAt: PUBLISHED_AT, packaged: { manifest: manifest(), code } });
  const withClient = release({ entrySha256: "e", clientSha256: sha }), key = codeClientKey(PLUGIN, sha);
  const read = (version: string | null, given: string | null, of = withClient) => installedCodeClient(of, { version, key: given });
  assert.equal(read(sha, key)?.toString(), source);
  assert.equal(read(null, key), null, "no version, no code");
  assert.equal(read("0".repeat(64), key), null, "another version is not this one");
  assert.equal(read(sha, null), null, "an address without the key, as another site would have to guess it");
  assert.equal(read(sha, createHmac("sha256", "guessed-secret").update("client.mjs\0" + PLUGIN + "\0" + sha).digest("hex")), null, "a key made without this Host's secret");
  assert.equal(read(sha, codeClientKey("7a1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b", sha)), null, "another plugin's key");
  assert.equal(read(sha, key, release({ entrySha256: "e" })), null, "a package without page code serves none");
  await writeFile(join(directory, PLUGIN_PACKAGE_FILES.client), source + "// changed\n");
  assert.equal(read(sha, key), null, "a kept file that changed since install is not served");
});

test("a code package's page code is answered only to the plugin frame's script load: an opaque origin, loading a script (C-01)", () => {
  assert.equal(codeClientRequest({ origin: "null", "sec-fetch-dest": "script" }), true);
  assert.equal(codeClientRequest({ origin: "https://example.com", "sec-fetch-dest": "script" }), false, "a web page's own script load");
  assert.equal(codeClientRequest({ origin: "http://127.0.0.1:4207", "sec-fetch-dest": "script" }), false, "the workbench itself does not load plugin code");
  assert.equal(codeClientRequest({ origin: "null", "sec-fetch-dest": "empty" }), false, "a fetch from an opaque origin");
  assert.equal(codeClientRequest({ "sec-fetch-dest": "document" }), false, "a navigation");
  assert.equal(codeClientRequest({}), false, "a request that says nothing about itself");
});

// Batch 113-5 ②: every plugin this build ships is built to the same code package, and its code loads in the ExtensionHost under the code
// roots alone, giving the definition its registration describes.
test("every plugin this build ships is a code package whose code loads in the ExtensionHost and makes its definition", { timeout: 120_000 }, async () => {
  const shipped = PLATFORM_PLUGIN_REGISTRATIONS.filter(entry => entry.project_runtime);
  assert.ok(shipped.length > 0);
  for (const entry of shipped) {
    const directory = join(BUILTIN_PLUGINS_DIRECTORY, entry.manifest.plugin_uuid);
    const manifestFile = JSON.parse(readFileSync(join(directory, PLUGIN_PACKAGE_FILES.manifest), "utf8")) as PluginManifest;
    assert.deepEqual(manifestFile, JSON.parse(JSON.stringify(entry.manifest)), `${entry.project_plugin_id}: its manifest.json is its Manifest`);
    const instance = `bundled:${entry.manifest.plugin_uuid}`;
    try {
      const definition = await host.load(instance, join(directory, PLUGIN_PACKAGE_FILES.entry), { plugin_uuid: entry.manifest.plugin_uuid, name: entry.manifest.name });
      assert.equal(typeof definition.start, "function", `${entry.project_plugin_id}: its code makes a definition with a start`);
      assert.equal(definition.manifest.plugin_uuid, entry.manifest.plugin_uuid);
    } finally { host.unload(instance); }
  }
});

// A test plugin is a code package too (batch 113-5 ②): its code is bundled into the Home's plugin packages and runs in the ExtensionHost.
test("a test plugin's code bundles into a code package in the Home and runs in the ExtensionHost", async () => {
  const fixture = attentionOwnerPlugin("pkgowner");
  const written = await writeFixturePackage(home, fixture.definition.manifest,
    `import { attentionOwnerPlugin } from "./attention-owner-plugin.ts";\nexport default () => attentionOwnerPlugin("pkgowner").definition;\n`);
  const instance = `fixture:${fixture.id}`;
  try {
    const definition = await host.load(instance, written.entry, { plugin_uuid: fixture.id, name: fixture.definition.manifest.name });
    assert.equal(definition.manifest.plugin_uuid, fixture.id);
    assert.deepEqual(definition.manifest.permissions, JSON.parse(JSON.stringify(fixture.definition.manifest.permissions)));
    assert.equal(typeof definition.start, "function");
  } finally { host.unload(instance); }
});
