/**
 * The code package (`PLUGIN_PACKAGE_FILES`), the one install format every plugin is built to, and the definition the Host runs it
 * by: its code runs in the Home's ExtensionHost, one worker per running instance, started again on the next use when it ended.
 */
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_PACKAGE_FILES, type PluginContribution, type PluginManifest, type PluginPackagePayload, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import {
  assertCodeRoots, codePackageDefinition, confinedNodeArgs, EXTENSION_HOST_DIRECTORY, ExtensionHost, extensionHostCodeRoots, extensionHostLaunch,
  codeClientKey, codeClientRequest, installedCodeClient, PLUGIN_STOP_HOOK_MS, readCodePackage,
} from "@molis-ai/molis-work-app-local-host";

const PLUGIN = "6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b", PUBLISHED_AT = "2026-12-03T00:00:00.000Z";
type Release = Parameters<typeof codePackageDefinition>[0];

function manifest(over: Partial<PluginManifest> = {}): PluginManifest {
  return { plugin_uuid: PLUGIN, name: "Counter", kind: "app",
    publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
    permissions: [], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, ...over };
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
  const launch = process.platform === "darwin" ? await extensionHostLaunch(roots) : { command: process.execPath, args: confinedNodeArgs(roots), cwd: EXTENSION_HOST_DIRECTORY };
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
  const release: Release = { pluginId: PLUGIN, directory, digest: createHash("sha256").update(source).digest("hex"), publishedAt: PUBLISHED_AT, packaged: { manifest: manifest(), code: { entrySha256: "test" } } };
  return codePackageDefinition(release, { host: async () => host });
}

// Each start of the code counts in its own worker: a count of 1 after a restart is a fresh worker.
const COUNTER = `let starts = 0, calls = 0;
export default {
  start(context) {
    starts += 1;
    return { kind: "app", views: [], actions: [{ capability_id: "counter.count", handle() { calls += 1; return { starts, calls, project: context.project_id }; } },
      { capability_id: "counter.hang", handle() { for (;;) {} } }] };
  },
  stop() { starts = -1; },
};\n`;

const context = (project_id: string): PluginStartContext => ({ install_id: "install-1", installation_generation: "g1", provider_id: PLUGIN, plugin_id: PLUGIN,
  deployment: "local", grants: [], project_id, requireGrant() {} });
/** The handler of `id`, called as the test calls it: with no caller, which the counter does not read. */
const action = (contribution: PluginContribution, id: string): (() => unknown) => {
  const found = contribution.actions?.find(item => item.capability_id === id);
  assert.ok(found, `${id} is contributed`);
  return () => found.handle(undefined as never, undefined);
};

test("each partition's instance of a code package runs its code in a worker of its own", async () => {
  const definition = await installed(COUNTER);
  assert.equal(definition.execution, "sandbox", "the code does not run in the Host process");
  const first = await definition.start(context("p1")), second = await definition.start(context("p2"));
  assert.deepEqual(await action(first, "counter.count")(), { starts: 1, calls: 1, project: "p1" });
  assert.deepEqual(await action(first, "counter.count")(), { starts: 1, calls: 2, project: "p1" });
  assert.deepEqual(await action(second, "counter.count")(), { starts: 1, calls: 1, project: "p2" }, "nothing is shared with the other partition's instance");
  await definition.stop!(context("p1"));
  await definition.stop!(context("p2"));
});

test("an instance stopped while its start was still reaching the ExtensionHost loads no worker", async () => {
  const directory = join(home, "plugin-packages", `edition-${++entries}`);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, PLUGIN_PACKAGE_FILES.entry), COUNTER);
  // The Host is handed over only after the stop: the start was still waiting for it.
  let reach!: () => void;
  const reached = new Promise<void>(resolve => { reach = resolve; });
  const loaded = new Set<string>();
  // The same ExtensionHost, with its loads counted.
  const watched: ExtensionHost = Object.create(host);
  watched.load = (key, entry, about) => { loaded.add(key); return host.load(key, entry, about); };
  const release: Release = { pluginId: PLUGIN, digest: "test", directory, publishedAt: PUBLISHED_AT, packaged: { manifest: manifest(), code: { entrySha256: "test" } } };
  const definition = codePackageDefinition(release, { host: async () => { await reached; return watched; } });
  const starting = definition.start(context("stopped-early"));
  await definition.stop!(context("stopped-early"));
  reach();
  await assert.rejects(starting, { code: "extension_host.plugin_stopped" });
  assert.deepEqual([...loaded], [], "no worker was loaded for the stopped instance");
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
  const release = (code: { entrySha256: string; clientSha256?: string }): Release => ({ pluginId: PLUGIN, directory, digest: createHash("sha256").update(source).digest("hex"), publishedAt: PUBLISHED_AT, packaged: { manifest: manifest(), code } });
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
