/**
 * The code package (`PLUGIN_PACKAGE_FILES`), the one install format every plugin is built to, and the definition the Host runs it
 * by: its code runs in the Home's ExtensionHost, a worker per instance when its code is needed.
 */
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_PACKAGE_FILES, type PluginContribution, type PluginManifest, type PluginPackagePayload, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import {
  assertCodeRoots, codePackageDefinition, createHostPermissions, confinedNodeArgs, EXTENSION_HOST_DIRECTORY, ExtensionHost, extensionHostCodeRoots, extensionHostLaunch,
  codeClientKey, codeClientRequest, installedCodeClient, PLUGIN_STOP_HOOK_MS, PARTITION_PLUGIN_IDLE_MS, readCodePackage,
} from "@molis-ai/molis-work-app-local-host";
import { installedLocalAccess } from "../apps/local-host/dist/installed-local-access.js";
import { codeBundle, packageAuthor, PACKAGE_PLUGIN_ID, withStage } from "./fixtures/code-package.js";
import { connectorControl } from "./fixtures/connector-control.js";
import { serviceAction } from "./fixtures/code-package-services.js";
import { integrationCode, integrationPackage } from "./fixtures/home-upgrade-source.js";
import { caller, installedPackageHost, sandboxTimeout } from "./fixtures/installed-package-host.js";

const PLUGIN = "6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b", PUBLISHED_AT = "2026-12-03T00:00:00.000Z";
type Release = Parameters<typeof codePackageDefinition>[0];

function manifest(over: Partial<PluginManifest> = {}): PluginManifest {
  return { plugin_uuid: PLUGIN, name: "Counter",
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
async function installed(source: string, declared = manifest({ actions: [serviceAction("counter.hang"), serviceAction("counter.count")] }),
  ports: Parameters<typeof codePackageDefinition>[1] = { host: async () => host }) {
  const directory = join(home, "plugin-packages", `edition-${++entries}`);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, PLUGIN_PACKAGE_FILES.entry), source);
  const release: Release = { pluginId: PLUGIN, directory, digest: createHash("sha256").update(source).digest("hex"), publishedAt: PUBLISHED_AT, packaged: { manifest: declared, code: { entrySha256: "test" } } };
  return codePackageDefinition(release, ports);
}

const view = manifest({ ui: { contributions: [PLUGIN + ".main"], views: [{ view_id: "main", slot: "stage", title: "Main" }] } });

// Each start of the code counts in its own worker: a count of 1 after a restart is a fresh worker.
const COUNTER = `let starts = 0, calls = 0;
export default {
  start(context) {
    starts += 1;
    return { views: [], actions: [{ capability_id: "counter.count", availability() { return { available: calls === 0, reason: "already called" }; }, handle() { calls += 1; return { starts, calls, project: context.project_id }; } },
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

test("a project opens with its actions registered and loads once for concurrent first calls, while a page loads at open", sandboxTimeout, async t => {
  const h = await installedPackageHost({ catalog: true });
  t.after(() => h.close());
  const loads = t.mock.method(ExtensionHost.prototype, "load");
  const count = () => loads.mock.calls.filter(call => call.arguments[2].plugin_uuid === PACKAGE_PLUGIN_ID).length;
  const author = packageAuthor();
  await h.install(codeBundle(author));
  await h.reopen();
  const list = await h.operation("notes.list");
  assert.ok(list);
  assert.equal(count(), 0);
  assert.deepEqual(await Promise.all([h.client.invoke(caller, list, {}), h.client.invoke(caller, list, {})]), [[], []]);
  assert.equal(count(), 1);

  await h.install(codeBundle(author, withStage));
  await h.reopen();
  const before = count();
  assert.ok(await h.operation("notes.list"));
  assert.equal(count(), before + 1);
});

test("the first call must pass the loaded action's owner and availability checks before its handler runs", sandboxTimeout, async t => {
  const h = await installedPackageHost({ catalog: true });
  t.after(() => h.close());
  await h.install(codeBundle(packageAuthor(), files => {
    files[PLUGIN_PACKAGE_FILES.entry] = `let calls = 0;
      export default { start() { return { actions: [
        { capability_id: "fixture.notes.add", owner_only: true, handle() { calls++; return true; } },
        { capability_id: "fixture.notes.list", availability() { return { available: false, code: "notes.busy", reason: String(calls) }; }, handle() { calls++; return []; } },
      ] }; } };`;
  }));
  const add = await h.operation("notes.add"), list = await h.operation("notes.list");
  assert.ok(add && list);
  await assert.rejects(h.client.invoke({ ...caller, actor_id: "other" }, add, { text: "blocked" }), { code: "actions.owner_mismatch" });
  await assert.rejects(h.client.invoke(caller, list, {}), { code: "notes.busy", message: "0" });
  await h.reopen();
  await assert.rejects(h.client.invoke(caller, list, {}), { code: "notes.busy", message: "0" });
  assert.equal(await h.client.invoke(caller, add, { text: "mine" }), true);
  await assert.rejects(h.client.invoke(caller, list, {}), { code: "notes.busy", message: "1" });
});

test("disabling a plugin during its first load ends the worker and refuses later calls", sandboxTimeout, async t => {
  const h = await installedPackageHost({ catalog: true });
  t.after(() => h.close());
  await h.install(codeBundle(packageAuthor(), (files, declared) => {
    files[PLUGIN_PACKAGE_FILES.entry] = "export default { start() { return new Promise(() => {}); } };";
    return { ...declared, actions: declared.actions!.map(d => ({ ...d, action: { ...d.action, scheduling: "concurrent" } })) };
  }));
  const list = await h.operation("notes.list");
  assert.ok(list);
  const started = Promise.withResolvers<() => boolean>();
  const load = ExtensionHost.prototype.load;
  t.mock.method(ExtensionHost.prototype, "load", function(this: ExtensionHost, ...args: Parameters<ExtensionHost["load"]>) {
    const loading = load.apply(this, args);
    if (args[2].plugin_uuid === PACKAGE_PLUGIN_ID) started.resolve(() => this.running(args[0]));
    return loading;
  });
  const failed = assert.rejects(h.client.invoke(caller, list, {}), { code: "extension_host.plugin_stopped" });
  const running = await started.promise;
  assert.ok(running());
  await h.control("disable", { plugin_id: PACKAGE_PLUGIN_ID });
  await failed;
  assert.ok(!running());
  await assert.rejects(h.client.invoke(caller, list, {}), { code: "actions.plugin_disabled" });
  assert.ok(!running());
});

test("withdrawing local access during the first load ends the worker before the grant change returns", async t => {
  const permissions = createHostPermissions(home, { partition: () => [], home: () => undefined });
  t.after(() => permissions.close());
  const person = { principal: { kind: "human", entry: "workbench" }, project_id: null } as const;
  const grant = await permissions.service.recordGrant(person, {
    scope: { kind: "home" }, subjectKey: "plugin:" + PLUGIN, capability: capability.localFiles, origin: "explicit_grant",
  });
  const loading = Promise.withResolvers<string>();
  const load = host.load.bind(host);
  t.mock.method(host, "load", (...args: Parameters<ExtensionHost["load"]>) => {
    const pending = load(...args);
    loading.resolve(args[0]);
    return pending;
  });
  const definition = await installed("export default { start() { return new Promise(() => {}); } };",
    manifest({ actions: [serviceAction("counter.count")], local_access: { files: true, reason_text: { literal: "Read a fixture" } } }), {
      host: async () => host,
      localAccess: (value, projectId, revoke) => installedLocalAccess(home, projectId, value, revoke),
    });
  const here = context("revoke");
  t.after(() => definition.stop!(here));
  const contribution = await definition.start(here);
  const failed = assert.rejects(async () => action(contribution, "counter.count")(), { code: "extension_host.plugin_stopped" });
  const key = await loading.promise;
  assert.ok(host.running(key));
  await permissions.service.revoke(person, grant.grantId);
  assert.ok(!host.running(key));
  await failed;
});

test("availability stays cold, concurrent calls find their action by id and the next call after idle starts fresh", async t => {
  const loads = t.mock.method(host, "load");
  const definition = await installed(COUNTER);
  const here = context("first");
  t.after(() => definition.stop!(here));
  const contribution = await definition.start(here);
  const availability = contribution.actions!.find(h => h.capability_id === "counter.count")!.availability!;
  assert.equal((await availability(caller)).available, true);
  assert.equal(loads.mock.callCount(), 0);
  const count = action(contribution, "counter.count");
  const results = await Promise.all([count(), count()]);
  assert.deepEqual(results, [{ starts: 1, calls: 1, project: "first" }, { starts: 1, calls: 2, project: "first" }]);
  assert.equal(loads.mock.callCount(), 1);
  assert.equal((await availability(caller)).available, false);
  const key = loads.mock.calls[0]!.arguments[0];
  await host.sweepIdle(Date.now() - PARTITION_PLUGIN_IDLE_MS);
  assert.ok(host.running(key));
  await host.sweepIdle(Date.now());
  assert.ok(!host.running(key));
  assert.deepEqual(await count(), { starts: 1, calls: 1, project: "first" });
  assert.equal(loads.mock.callCount(), 2);
});

test("binding a source loads its worker and the returned driver remains callable across a sweep", async t => {
  const loads = t.mock.method(host, "load");
  const declared = integrationPackage(undefined, { pluginId: PLUGIN }).payload.manifest;
  const definition = await installed(integrationCode(declared), declared);
  const here = context("source");
  t.after(() => definition.stop!(here));
  const contribution = await definition.start(here);
  assert.equal(loads.mock.callCount(), 0);
  const bound = await contribution.sources!["example-feed"]!({ source_id: "inbox", connection_id: null, credential_ref: null, has_account: false, config: {} });
  assert.equal(loads.mock.callCount(), 1);
  await host.sweepIdle(Date.now());
  const health = await bound.connector_driver.health(connectorControl());
  assert.equal(health.ok, true);
});

test("a route without a page loads on first request and stays alive while streaming", async t => {
  const loads = t.mock.method(host, "load");
  const definition = await installed(`export default { start() { return { routes: [{ route_id: "run", async handle(request) {
    request.emit({ message: "started" });
    await request.body.finish();
    return { status: 200, body: "complete" };
  } }] }; } };`, manifest({ routes: [{ route_id: "run", method: "POST", path: "/run", stream: "ndjson" }] }));
  const here = context("stream");
  t.after(() => definition.stop!(here));
  const contribution = await definition.start(here);
  assert.equal(loads.mock.callCount(), 0);
  const progress = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  const result = contribution.routes![0]!.handle({ method: "POST", pathname: "/run", actor_id: "me", params: {}, query: {},
    emit: () => progress.resolve(), body: { finish: () => finish.promise } });
  await progress.promise;
  await host.sweepIdle(Date.now());
  finish.resolve();
  assert.deepEqual(await result, { status: 200, body: "complete" });
  await host.sweepIdle(Date.now());
  assert.ok(!host.running(loads.mock.calls[0]!.arguments[0]));
});

test("an undelivered declaration fails the first call by name and leaves no worker", async t => {
  const loads = t.mock.method(host, "load");
  const definition = await installed("export default { start() { return {}; } };");
  const here = context("missing");
  t.after(() => definition.stop!(here));
  const contribution = await definition.start(here);
  const count = action(contribution, "counter.count");
  await assert.rejects(async () => count(), { code: "plugin.contribution_unredeemed", message: /counter.count/ });
  assert.ok(!host.running(loads.mock.calls[0]!.arguments[0]));
});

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

test("an instance stopped while its start was still reaching the ExtensionHost loads no worker", async t => {
  const reached = Promise.withResolvers<void>();
  const loads = t.mock.method(host, "load");
  const definition = await installed(COUNTER, view, { host: async () => { await reached.promise; return host; } });
  const starting = definition.start(context("stopped-early"));
  await definition.stop!(context("stopped-early"));
  reached.resolve();
  await assert.rejects(starting, { code: "extension_host.plugin_stopped" });
  assert.equal(loads.mock.callCount(), 0, "no worker was loaded for the stopped instance");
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
    return { views: [], actions: [{ capability_id: "slow.ok", handle() { return "ok"; } }, { capability_id: "slow.hang", handle() { for (;;) {} } }] };
  },
  stop() { return new Promise(() => {}); },
};\n`;
const stoppedError = (error: unknown) => error instanceof ActionError && error.code === "extension_host.plugin_stopped";

test("a code package's stop hook that never ends holds up no stop: the Host stops waiting as it does for any plugin's, and ends the worker", async () => {
  const definition = await installed(SLOW, manifest({ actions: [serviceAction("slow.ok"), serviceAction("slow.hang")] }));
  const contribution = await definition.start(context("p1"));
  assert.equal(await action(contribution, "slow.ok")(), "ok");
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
  const definition = await installed(SLOW, manifest({ actions: [serviceAction("slow.ok"), serviceAction("slow.hang")] }));
  const contribution = await definition.start(context("p1"));
  assert.equal(await action(contribution, "slow.ok")(), "ok");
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
  const definition = await installed(`let tries = 0; export default { start() { tries += 1; throw new Error("not ready"); } };\n`, view);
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
