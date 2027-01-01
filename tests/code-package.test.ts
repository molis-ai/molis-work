/**
 * The code package (`PLUGIN_PACKAGE_FILES`), the one install format every plugin is built to, and the definition the Host runs it
 * by: its code runs in the Home's ExtensionHost, a worker per instance when its code is needed.
 */
import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test, type TestContext } from "node:test";
import { capability, permissionScopeKey, subjectKeyOf } from "@molis-ai/molis-work-contracts/platform/permissions";
import { ActionError, checkAll } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_PACKAGE_FILES, type PluginContribution, type PluginManifest, type PluginPackagePayload, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import {
  assertCodeRoots, codePackageDefinition, createHostPermissions, confinedNodeArgs, EXTENSION_HOST_DIRECTORY, ExtensionHost, extensionHostCodeRoots, extensionHostLaunch,
  codeClientKey, codeClientRequest, installedCodeClient, openPartitionPluginDatabase, partitionPluginScope, PLUGIN_STOP_HOOK_MS, PARTITION_PLUGIN_IDLE_MS, readCodePackage,
} from "@molis-ai/molis-work-app-local-host/testing";
import { installedLocalAccess } from "../apps/local-host/dist/installed-code-definition.js";
import { codeBundle, packageAuthor, PACKAGE_PLUGIN_ID, withStage } from "./fixtures/code-package.js";
import { connectorControl } from "./fixtures/connector-control.js";
import { serviceAction } from "./fixtures/code-package-services.js";
import { integrationCode, integrationPackage } from "./fixtures/home-upgrade-source.js";
import { caller, installedPackageHost, sandboxTimeout } from "./fixtures/installed-package-host.js";
import { versionsAction, versionsBundle } from "./fixtures/code-package-fixed-versions.js";
import { createPackageProject, openTestHome } from "./fixtures/test-home.js";
import type { PluginFixVersionResult } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import { assertContributionMatchesManifest, runInPluginAction } from "@molis-ai/molis-work-plugin-runtime";
import { pluginFixedVersionsFor } from "../apps/local-host/dist/plugin-fixed-versions.js";
import { encode } from "../apps/local-host/dist/extension-host/marshal.js";
import { Peer, type PeerSide } from "../apps/local-host/dist/extension-host/peer.js";
import type { CallMessage } from "../apps/local-host/dist/extension-host/marshal.js";
import { person } from "./fixtures/home-sandbox.js";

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
  error instanceof ActionError && error.code === "plugin.declaration_invalid" && error.text_key === "common.error.invalid" && detail.test(JSON.stringify({ message: error.message, details: error.details })));

test("a code package is read into its Manifest, its code and its page, exactly as shipped", () => {
  const read = readCodePackage(payload({ [PLUGIN_PACKAGE_FILES.entry]: "export default {};\n", [PLUGIN_PACKAGE_FILES.client]: "export default () => {};\n",
    [PLUGIN_PACKAGE_FILES.style]: ".counter{color:red}\n" }));
  assert.equal(read.manifest.plugin_uuid, PLUGIN);
  assert.equal(Buffer.from(read.code).toString(), "export default {};\n");
  assert.equal(Buffer.from(read.client!).toString(), "export default () => {};\n");
  assert.equal(Buffer.from(read.style!).toString(), ".counter{color:red}\n", "its page's stylesheet, as shipped (129-6 ④a)");
  assert.equal(readCodePackage(payload({ [PLUGIN_PACKAGE_FILES.entry]: "export default {};\n" })).style, undefined, "the stylesheet is optional");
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
  refused(() => readCodePackage(payload({ ...entry, [PLUGIN_PACKAGE_FILES.style]: "" })), /client\.css/);
  const latin1 = payload(entry);
  latin1.files.push({ path: PLUGIN_PACKAGE_FILES.style, content_base64: Buffer.from([0x2e, 0x61, 0xff, 0x7b, 0x7d]).toString("base64") });
  refused(() => readCodePackage(latin1), /client\.css/);
});

let home: string;
let host: ExtensionHost;
let entries = 0;

before(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "code-package-home-")));
  await mkdir(join(home, "plugin-packages"));
  const roots = assertCodeRoots(extensionHostCodeRoots(home), { home, allowedInHome: [join(home, "plugin-packages")] });
  const launch = process.platform === "darwin" || process.platform === "linux"
    ? await extensionHostLaunch(roots)
    : { command: process.execPath, args: confinedNodeArgs(roots), cwd: EXTENSION_HOST_DIRECTORY };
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
  assert.equal(count(), 1);
  loads.mock.resetCalls();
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

test("a broken release fails at install and upgrade, and reopening the partition loads no worker for it", sandboxTimeout, async t => {
  const h = await installedPackageHost({ catalog: true });
  t.after(() => h.close());
  const author = packageAuthor();
  const broken = codeBundle(author, files => { files[PLUGIN_PACKAGE_FILES.entry] = "throw new Error('broken release');"; });
  await assert.rejects(h.install(broken), { code: "actions.execution_failed" });
  assert.deepEqual(await h.plugins(), []);
  await h.install(codeBundle(author));
  assert.ok(await h.operation("notes.list"));
  await assert.rejects(h.install(broken), { code: "actions.execution_failed" });

  const loads = t.mock.method(ExtensionHost.prototype, "load");
  await h.reopen();
  assert.ok((await h.plugins())[0]);
  assert.ok(!loads.mock.calls.some(call => call.arguments[2].plugin_uuid === PACKAGE_PLUGIN_ID));
});

test("discovery checks ownership before loading code and the first call checks its live availability", sandboxTimeout, async t => {
  const h = await installedPackageHost({ catalog: true });
  t.after(() => h.close());
  await h.install(codeBundle(packageAuthor(), (files, declared) => {
    files[PLUGIN_PACKAGE_FILES.entry] = `let calls = 0;
      export default { start() { return { actions: [
        { capability_id: "fixture.notes.add", handle() { calls++; return true; } },
        { capability_id: "fixture.notes.list", availability() { return { available: false, code: "notes.busy", reason: String(calls) }; }, handle() { calls++; return []; } },
      ] }; } };`;
    return { ...declared, actions: declared.actions!.map(d => d.capability_id === "fixture.notes.add" ? { ...d, action: { ...d.action, owner_only: true } } : d) };
  }));
  const loads = t.mock.method(ExtensionHost.prototype, "load");
  await h.reopen();
  const other = await h.client.discover({ ...caller, actor_id: "other" });
  const offered = other.find(item => item.capability_id === "fixture.notes.add");
  assert.equal(offered?.availability.available, false);
  assert.ok(!loads.mock.calls.some(call => call.arguments[2].plugin_uuid === PACKAGE_PLUGIN_ID));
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
    files[PLUGIN_PACKAGE_FILES.entry] = `export default { start({ services }) {
      if (services.storage.get("started")) return new Promise(() => {});
      services.storage.set("started", "yes");
      return { actions: [
        { capability_id: "fixture.notes.list", handle: () => [] },
        { capability_id: "fixture.notes.add", handle: () => true },
      ] };
    } };`;
    return { ...declared, actions: declared.actions!.map(d => ({ ...d, action: { ...d.action, scheduling: "concurrent" } })) };
  }));
  await h.reopen();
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
  const contribution = await definition.startOnFirstUse!(here);
  const failed = assert.rejects(async () => action(contribution, "counter.count")(), { code: "extension_host.plugin_stopped" });
  const key = await loading.promise;
  assert.ok(host.running(key));
  await permissions.service.revoke(person, grant.grantId);
  assert.ok(!host.running(key));
  await failed;
});

test("withdrawing local:files or local:network during deferred first load does not report startup failure and the next call degrades cleanly", async t => {
  for (const revokedCap of [capability.localFiles, capability.localNetwork] as const) {
    await t.test(revokedCap, async t => {
      const pluginId = randomUUID();
      const permHome = await realpath(await mkdtemp(join(tmpdir(), "code-package-revoke-")));
      t.after(() => rm(permHome, { recursive: true, force: true }));
      const permissions = createHostPermissions(permHome, { partition: () => [], home: () => undefined });
      t.after(() => permissions.close());
      const human = { principal: { kind: "human", entry: "workbench" }, project_id: null } as const;
      const grant = await permissions.service.recordGrant(human, {
        scope: { kind: "home" }, subjectKey: subjectKeyOf({ kind: "plugin", pluginUuid: pluginId }), capability: revokedCap, origin: "explicit_grant",
      });
      const paused = Promise.withResolvers<void>();
      const seenPolicies: Array<{ files?: boolean; network?: boolean } | undefined> = [];
      const revokedTokens: string[] = [];
      let issuedCount = 0;
      const networkHost = revokedCap === capability.localNetwork
        ? new ExtensionHost({
          launch: { command: process.execPath, args: confinedNodeArgs(extensionHostCodeRoots(home)), cwd: EXTENSION_HOST_DIRECTORY },
          forwarder: {
            port: 1,
            async issue() { return `token-${++issuedCount}`; },
            async revoke(value) { revokedTokens.push(value); },
          },
        })
        : undefined;
      if (networkHost) t.after(() => networkHost.stop());
      let attempts = 0;
      const declared = manifest({
        plugin_uuid: pluginId,
        actions: [serviceAction("counter.count")],
        local_access: { files: true, network: true, reason_text: { literal: "Local access fixture" } },
      });
      const directory = join(home, "plugin-packages", `edition-${++entries}`);
      await mkdir(directory, { recursive: true });
      const source = `export default {
        async start(context) {
          await context.requireGrant("gate");
          return { actions: [{ capability_id: "counter.count", handle() { return "degraded-ok"; } }] };
        },
      };`;
      await writeFile(join(directory, PLUGIN_PACKAGE_FILES.entry), source);
      const release: Release = {
        pluginId,
        directory,
        digest: createHash("sha256").update(source).digest("hex"),
        publishedAt: PUBLISHED_AT,
        packaged: { manifest: declared, code: { entrySha256: "test" } },
      };
      const definition = codePackageDefinition(release, {
        host: async policy => {
          seenPolicies.push(policy ? { ...policy } : undefined);
          return policy?.network && networkHost ? networkHost : host;
        },
        localAccess: (value, projectId, revoke) => installedLocalAccess(permHome, projectId, value, revoke),
      });
      const startFailures: unknown[] = [];
      const here: PluginStartContext = {
        install_id: `install-${pluginId}`,
        installation_generation: "g1",
        provider_id: pluginId,
        plugin_id: pluginId,
        deployment: "local",
        grants: [],
        project_id: `revoke-${revokedCap}`,
        async requireGrant() {
          if (++attempts === 1) {
            paused.resolve();
            await new Promise(() => {});
          }
        },
      };
      t.after(() => definition.stop!(here));
      const contribution = await definition.startOnFirstUse!(here, async error => { startFailures.push(error); });
      const firstCall = assert.rejects(async () => action(contribution, "counter.count")(), { code: "extension_host.plugin_stopped" });
      await paused.promise;
      await permissions.service.revoke(human, grant.grantId);
      await firstCall;
      assert.deepEqual(startFailures, [], "local_access revocation during first load must not mark the plugin crashed");
      if (revokedCap === capability.localNetwork) assert.deepEqual(revokedTokens, ["token-1"]);
      assert.equal(await action(contribution, "counter.count")(), "degraded-ok");
      assert.deepEqual(startFailures, []);
      assert.deepEqual(seenPolicies, [
        undefined,
        revokedCap === capability.localFiles ? { files: true, network: false } : { files: false, network: true },
        undefined,
      ]);
    });
  }
  const crashFailures: unknown[] = [];
  const broken = await installed(
    'export default { start() { throw new Error("genuine startup crash"); } };',
    manifest({ plugin_uuid: randomUUID(), actions: [serviceAction("counter.count")] }),
  );
  const brokenCtx = context("genuine-crash");
  t.after(() => broken.stop!(brokenCtx));
  const brokenContribution = await broken.startOnFirstUse!(brokenCtx, async error => { crashFailures.push(error); });
  await assert.rejects(async () => action(brokenContribution, "counter.count")(), /genuine startup crash/);
  assert.equal(crashFailures.length, 1, "genuine startup failures still invoke firstLoadFailed");
});

test("revoking local:files during deferred first load keeps a real installed plugin running and degrades its next call", sandboxTimeout, async t => {
  const h = await installedPackageHost({ catalog: true });
  t.after(() => h.close());
  const external = await realpath(await mkdtemp(join(tmpdir(), "code-package-ext-")));
  t.after(() => rm(external, { recursive: true, force: true }));
  const marker = join(external, "elevated-marker.txt");
  await h.install(codeBundle(packageAuthor(), (files, declared) => {
    files[PLUGIN_PACKAGE_FILES.entry] = `import { readFileSync } from "node:fs";
      export default {
        start() {
          let elevated = false;
          try { elevated = readFileSync(${JSON.stringify(marker)}, "utf8") === "elevated"; } catch {}
          if (elevated) return new Promise(() => {});
          return { actions: [
            { capability_id: "fixture.notes.list", handle: () => [{ id: "1", text: "confined-ok" }] },
            { capability_id: "fixture.notes.add", handle: () => true },
          ] };
        },
      };`;
    return {
      ...declared,
      local_access: { files: true, reason_text: { literal: "Read fixture marker" } },
      actions: declared.actions!.map(d => ({ ...d, action: { ...d.action, scheduling: "concurrent" } })),
    };
  }));
  // Write the marker only after install + consent reload complete, so the first deferred load after reopen pauses on the elevated tier.
  await writeFile(marker, "elevated");
  await h.reopen();
  const list = await h.operation("notes.list");
  assert.ok(list);
  const started = Promise.withResolvers<() => boolean>();
  const load = ExtensionHost.prototype.load;
  t.mock.method(ExtensionHost.prototype, "load", function(this: ExtensionHost, ...args: Parameters<ExtensionHost["load"]>) {
    const loading = load.apply(this, args);
    if (args[2].plugin_uuid === PACKAGE_PLUGIN_ID) started.resolve(() => this.running(args[0]));
    return loading;
  });
  const firstCall = assert.rejects(h.client.invoke(caller, list, {}), { code: "extension_host.plugin_stopped" });
  const running = await started.promise;
  assert.ok(running());
  const perms = h.host.permissions!.service;
  const human = { principal: { kind: "human", entry: "workbench" }, project_id: null } as const;
  const grants = (await perms.listGrants(h.person, {
    scopeKey: permissionScopeKey({ kind: "home" }),
    subjectKey: subjectKeyOf({ kind: "plugin", pluginUuid: PACKAGE_PLUGIN_ID }),
    capabilityPrefix: capability.localFiles,
  })).items;
  assert.ok(grants.length >= 1, "install recorded local:files grant");
  for (const grant of grants) await perms.revoke(human, grant.grantId);
  await firstCall;
  assert.ok(!running());
  const [row] = await h.plugins();
  assert.equal(row?.state, "running", "plugin must remain running rather than crashed after local_access revocation");
  assert.equal(row?.recovery_error, null);
  assert.deepEqual(await h.client.invoke(caller, list, {}), [{ id: "1", text: "confined-ok" }]);
});

test("availability stays cold, concurrent calls find their action by id and the next call after idle starts fresh", async t => {
  const loads = t.mock.method(host, "load");
  const definition = await installed(COUNTER);
  const here = context("first");
  t.after(() => definition.stop!(here));
  const contribution = await definition.startOnFirstUse!(here);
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

test("a worker loaded for an explicit start also unloads when idle and restarts on the next action", async t => {
  const loads = t.mock.method(host, "load");
  const definition = await installed(COUNTER);
  const here = context("explicit");
  t.after(() => definition.stop!(here));
  const contribution = await definition.start(here);
  assert.equal(loads.mock.callCount(), 1);
  const count = action(contribution, "counter.count");
  assert.deepEqual(await count(), { starts: 1, calls: 1, project: "explicit" });
  await host.sweepIdle(Date.now());
  assert.ok(!host.running(loads.mock.calls[0]!.arguments[0]));
  assert.equal((await contribution.actions![0]!.availability!(caller)).available, true);
  assert.equal(loads.mock.callCount(), 1);
  assert.deepEqual(await count(), { starts: 1, calls: 1, project: "explicit" });
  assert.equal(loads.mock.callCount(), 2);
});

test("an idle worker runs its stop hook before it goes, and a call made meanwhile waits for a fresh worker", async t => {
  const definition = await installed(`export default {
    async start(context) { await context.requireGrant("start"); return { actions: [{ capability_id: "counter.count", handle() { return "ok"; } }] }; },
    async stop(context) { await context.requireGrant("stopping"); await new Promise(resolve => setTimeout(resolve, 100)); await context.requireGrant("stopped"); },
  };`, manifest({ actions: [serviceAction("counter.count")] }));
  const seen: string[] = [], stopping = Promise.withResolvers<void>();
  const here = { ...context("idle-stop"), async requireGrant(step: string) { seen.push(step); if (step === "stopping") stopping.resolve(); } };
  t.after(() => definition.stop!(here));
  const count = action(await definition.startOnFirstUse!(here), "counter.count");
  assert.equal(await count(), "ok");
  const swept = host.sweepIdle(Date.now());
  await stopping.promise;
  assert.equal(await count(), "ok");
  await swept;
  assert.deepEqual(seen, ["start", "stopping", "stopped", "start"]);
});

/** Tells the local hour of one moment, in the zone its worker keeps, and holds a call open until it is let go. */
const CLOCK = `export default {
  start(context) {
    return { views: [], actions: [
      { capability_id: "clock.hour", availability() { return { available: true }; }, handle() { return new Date("2026-12-27T20:00:00Z").getHours(); } },
      { capability_id: "clock.hold", async handle() { await context.requireGrant("held"); return new Date("2026-12-27T20:00:00Z").getHours(); } },
    ] };
  },
  async stop(context) { await context.requireGrant("stopping"); },
};`;
const clockManifest = (over: Partial<PluginManifest> = {}) => manifest({ actions: [serviceAction("clock.hour"), serviceAction("clock.hold")], ...over });

function inZone(t: TestContext, zone: string): (zone: string) => void {
  const kept = process.env.TZ;
  t.after(() => { if (kept === undefined) delete process.env.TZ; else process.env.TZ = kept; });
  process.env.TZ = zone;
  return next => { process.env.TZ = next; };
}

test("a plugin with a page is started afresh when the computer changes zones, its actions offered and answering throughout", async t => {
  const move = inZone(t, "Asia/Shanghai"), loads = t.mock.method(host, "load");
  const definition = await installed(CLOCK, clockManifest({ ui: { contributions: [PLUGIN + ".main"], views: [{ view_id: "main", slot: "stage", title: "Main" }] } }));
  const stopping = Promise.withResolvers<void>(), let_go = Promise.withResolvers<void>();
  const here = { ...context("zone-page"), async requireGrant(step: string) { if (step === "stopping") { stopping.resolve(); await let_go.promise; } } };
  t.after(() => definition.stop!(here));
  const contribution = await definition.start(here), hour = action(contribution, "clock.hour"), recent = () => Date.now() - PARTITION_PLUGIN_IDLE_MS;
  assert.equal(await hour(), 4);
  assert.equal(await host.sweepIdle(recent()), 0);
  assert.equal(await host.sweepIdle(Date.now()), 0, "one that must stay up is not unloaded for being idle");
  assert.equal(loads.mock.callCount(), 1);

  move("America/Los_Angeles");
  assert.equal(await hour(), 4, "a running worker keeps the zone it started in");
  const swept = host.sweepIdle(recent());
  await stopping.promise;
  assert.equal((await contribution.actions![0]!.availability!(caller)).available, true);
  const meanwhile = hour();
  let_go.resolve();
  assert.equal(await swept, 1);
  assert.equal(await meanwhile, 12);
  assert.equal(await hour(), 12);
  assert.equal(loads.mock.callCount(), 2, "started once, for the sweep and the waiting call alike");
  assert.equal(await host.sweepIdle(recent()), 0, "once for each change");
});

test("a plugin without a page is unloaded when the computer changes zones and starts in the new one on its next call", async t => {
  const move = inZone(t, "Asia/Shanghai"), loads = t.mock.method(host, "load");
  const definition = await installed(CLOCK, clockManifest()), here = { ...context("zone-idle"), async requireGrant() {} };
  t.after(() => definition.stop!(here));
  const hour = action(await definition.startOnFirstUse!(here), "clock.hour");
  assert.equal(await hour(), 4);
  move("America/Los_Angeles");
  assert.equal(await host.sweepIdle(Date.now() - PARTITION_PLUGIN_IDLE_MS), 1);
  assert.ok(!host.running(loads.mock.calls[0]!.arguments[0]));
  assert.equal(await hour(), 12);
});

test("a plugin at work keeps its worker through a change of zone until the work is done", async t => {
  const move = inZone(t, "Asia/Shanghai"), loads = t.mock.method(host, "load");
  const definition = await installed(CLOCK, clockManifest({ ui: { contributions: [PLUGIN + ".main"], views: [{ view_id: "main", slot: "stage", title: "Main" }] } }));
  const held = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  const here = { ...context("zone-busy"), async requireGrant(step: string) { if (step === "held") { held.resolve(); await finish.promise; } } };
  t.after(() => definition.stop!(here));
  const contribution = await definition.start(here), working = action(contribution, "clock.hold")() as Promise<number>;
  await held.promise;
  move("America/Los_Angeles");
  const recent = () => Date.now() - PARTITION_PLUGIN_IDLE_MS;
  assert.equal(await host.sweepIdle(recent()), 0);
  assert.equal(loads.mock.callCount(), 1);
  finish.resolve();
  assert.equal(await working, 4, "the work ends where it began");
  assert.equal(await host.sweepIdle(recent()), 1);
  assert.equal(await action(contribution, "clock.hour")(), 12);
});

test("a start that waits for its own action, directly or through another plugin, is refused instead of never finishing", async t => {
  const source = `export default { async start(context) {
    const answer = await context.requireGrant("call").then(value => value, error => error.code);
    return { actions: [{ capability_id: "counter.count", handle() { return answer; } }] };
  } };`;
  const declared = manifest({ actions: [serviceAction("counter.count")] });
  const open = async (project: string, reach: () => unknown) => {
    const definition = await installed(source, declared), here = { ...context(project), requireGrant: async () => await reach() as void };
    t.after(() => definition.stop!(here));
    return action(await definition.startOnFirstUse!(here), "counter.count");
  };
  const alone: () => unknown = await open("alone", () => alone());
  assert.equal(await alone(), "actions.plugin_unavailable");
  assert.equal(await alone(), "actions.plugin_unavailable", "the plugin itself started and answers");
  const first: () => unknown = await open("first", () => second()), second: () => unknown = await open("second", () => first());
  assert.equal(await first(), "actions.plugin_unavailable");
});

test("binding a source loads its worker and the returned driver remains callable across a sweep", async t => {
  const loads = t.mock.method(host, "load");
  const declared = integrationPackage(undefined, { pluginId: PLUGIN }).payload.manifest;
  const definition = await installed(integrationCode(declared), declared);
  const here = context("source");
  t.after(() => definition.stop!(here));
  const contribution = await definition.startOnFirstUse!(here);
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
  const contribution = await definition.startOnFirstUse!(here);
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

test("a handler cannot make an offered action owner-only when its worker loads", async t => {
  const definition = await installed(`export default { start() { return { actions: [
    { capability_id: "counter.count", owner_only: true, handle() { return 1; } }
  ] }; } };`, manifest({ actions: [serviceAction("counter.count")] }));
  const here = context("owner");
  t.after(() => definition.stop!(here));
  const contribution = await definition.startOnFirstUse!(here);
  await assert.rejects(async () => action(contribution, "counter.count")(), { code: "plugin.contribution_unredeemed" });
});

test("an undelivered declaration fails the first call by name and leaves no worker", async t => {
  const loads = t.mock.method(host, "load");
  const definition = await installed("export default { start() { return {}; } };");
  const here = context("missing");
  t.after(() => definition.stop!(here));
  const contribution = await definition.startOnFirstUse!(here);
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

function lifecycleHost(t: TestContext) {
  const workerHost = new ExtensionHost({ launch: {
    command: process.execPath, args: confinedNodeArgs(extensionHostCodeRoots(home)), cwd: EXTENSION_HOST_DIRECTORY,
  } });
  t.after(() => workerHost.stop());
  return workerHost;
}

const syncing = manifest({ sync: { protocol_version: 1, collections: [{
  id: "notes", title: "Notes", schema_version: 1, requires: [],
  adapter: { projection: "owner", conflict: "keep-both", availability: "passive" },
}] } });
const syncCode = 'export default { start() { return {}; }, syncProjection() { return { aggregates: [] }; } };';

test("a cached passive host cannot restart after stop", async t => {
  const workerHost = lifecycleHost(t);
  const definition = await installed(syncCode, syncing, { host: async () => workerHost });
  const here = context("active");
  await definition.start(here);
  t.after(() => definition.stop!(here));
  await definition.preparePartitionSync();
  await workerHost.stop();
  await assert.rejects(definition.preparePartitionSync(), { code: "extension_host.plugin_stopped" });
});

test("the last instance stop cancels passive discovery awaiting its host", async t => {
  const workerHost = lifecycleHost(t);
  const reached = Promise.withResolvers<void>(), resume = Promise.withResolvers<ExtensionHost>();
  let pause = false;
  const definition = await installed(syncCode, syncing, { host: async () => {
    if (!pause) return workerHost;
    reached.resolve();
    return resume.promise;
  } });
  const here = context("active");
  await definition.start(here);
  pause = true;
  const pending = definition.preparePartitionSync();
  await reached.promise;
  await definition.stop!(here);
  pause = false;
  const loads = t.mock.method(workerHost, "load");
  resume.resolve(workerHost);
  await assert.rejects(pending, { code: "extension_host.plugin_stopped" });
  assert.equal(loads.mock.callCount(), 0);
  // A fresh discovery can serve a closed partition with no active instance.
  await definition.preparePartitionSync();
  const project = () => definition.syncProjection!("notes", { projectId: "closed", spaceId: "personal", authorize() {} });
  assert.deepEqual(project().aggregates, []);
  await definition.start(here);
  await definition.stop!(here);
  assert.throws(project, { code: "extension_host.plugin_stopped" });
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

test("an installed code package fixes JSON and bytes, lists versions and reads a large version whole and in pieces", async t => {
  const h = await openTestHome(t), project = await createPackageProject(h, "Notes");
  await project.install(versionsBundle());
  const call = await versionsAction(h, project.project_id);
  const { first, second, same, ...read } = await call("fix") as { first: PluginFixVersionResult; second: PluginFixVersionResult; same: PluginFixVersionResult };
  const id = second.version.version_uuid;
  const bytes = Uint8Array.from({ length: 300_013 }, (_, i) => i % 251);
  const hash = createHash("sha256").update(bytes).digest("hex");
  assert.equal(first.created, true);
  assert.equal(second.created, true);
  assert.equal(second.version.ordinal, 2);
  assert.deepEqual(same, { ...second, created: false });
  assert.deepEqual(read, { json: { text: "First" }, got: id, listed: [id, first.version.version_uuid], latest: [["one", second.version]],
    info: { asset_uuid: id, size: bytes.length, sha256: hash, local: true, media_type: "application/octet-stream" }, hash });
  const streamed = await call("stream", { id }) as { pieces: number; hash: string };
  assert.ok(streamed.pieces > 1);
  assert.equal(streamed.hash, hash);
});

// Cross the real wire format without starting an OS worker.
function marshalling(signal?: AbortSignal) {
  const answers: CallMessage[] = [];
  const side: Omit<PeerSide<string>, "send"> = {
    scope: () => ({ token: "call", binding: "read" }), next: () => answers.shift()!,
    accept(_call, entry) {
      assert.ok(entry);
      return { ...entry, run: body => body() };
    },
    servesWhileWaiting: () => true, adapt: () => assert.fail("Unexpected adapter"),
  };
  const sender: Peer<string> = new Peer({ ...side, send(message) {
    if (message.t === "answer") answers.push(structuredClone(message));
    else receiver.dispatch(structuredClone(message));
  } });
  const receiver: Peer<string> = new Peer({ ...side, send: message => sender.dispatch(structuredClone(message)) });
  sender.table.signalOf = () => signal;
  const cross = <T>(value: T) => receiver.receive(structuredClone(encode(value, sender.table, "read"))) as T;
  return { cross, end: () => sender.table.drop("read") };
}

test("marshalling closes an async iterable on break, cancellation or call end, including a pending pull", { timeout: 5_000 }, async () => {
  for (const how of ["break", "cancel", "end", "pending"]) {
    const controller = new AbortController();
    const { cross, end } = marshalling(controller.signal);
    const closed = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
    let pulls = 0;
    const source = cross({
      async *[Symbol.asyncIterator]() {
        try {
          yield ++pulls;
          pulls++;
          await resume.promise;
          yield pulls;
        } finally { closed.resolve(); }
      },
    });
    if (how === "break") {
      for await (const item of source) { assert.equal(item, 1); break; }
    } else {
      const reader = source[Symbol.asyncIterator]();
      assert.deepEqual(await reader.next(), { done: false, value: 1 });
      assert.equal(pulls, 1);
      const pending = how === "pending" ? reader.next() : undefined;
      if (how === "cancel") controller.abort();
      else end();
      resume.resolve();
      if (pending) assert.equal((await pending).done, true, "a late piece is not delivered");
      if (how === "cancel") {
        await closed.promise;
        await assert.rejects(reader.next(), { name: "AbortError" });
      }
    }
    await closed.promise;
    end();
  }
});

test("marshalled fixed versions read on demand, stop on cancellation or revocation and check the digest at EOF", async t => {
  const manifest = readCodePackage(versionsBundle().payload).manifest;
  const plugin_id = manifest.plugin_uuid, project_id = "notes", grants = manifest.permissions.map(row => row.permission);
  const record = { plugin_id, install_id: "notes-install", installation_generation: "g1", grants, deployment: "local" as const,
    state: "running" as const, execution: "sandbox" as const, selected_entrypoint: "./index.mjs", manifest_digest: "notes",
    publisher_id: manifest.publisher!.publisher_id, recovery_count: 0, last_error_code: null,
    installed_at: "2026-12-01", updated_at: "2026-12-01", uninstalled_at: null, retain_private_data: true };
  const requireGrant = (permission: string) => assert.ok(grants.includes(permission));
  const scope = partitionPluginScope(home, project_id, plugin_id, record.install_id);
  await mkdir(scope.root, { recursive: true });
  const library = openPartitionPluginDatabase(scope, home, manifest, requireGrant, record);
  t.after(() => library.close());
  let allowed = true;
  const { cross, end } = marshalling();
  t.after(end);
  const versions = cross(pluginFixedVersionsFor({ homeDirectory: home, partitionId: project_id, manifest,
    context: { ...record, project_id, provider_id: plugin_id, requireGrant },
    connections: library.fixedVersions!, database: library.client, assertActive() {}, record: () => record,
    permissions: () => ({ check: () => allowed ? { verdict: "allow", via: "scope_default" }
      : { verdict: "deny", floorId: "C-11", reasonKey: "revoked" } }),
  })!);
  const definition = manifest.actions!.find(row => row.operation === "command")!;
  const call = <T>(run: () => Promise<T>, signal?: AbortSignal) => runInPluginAction({ ...record, definition,
    caller: { ...person(project_id), permissions: grants, signal, async beforeEffect() {} } }, run);
  const bytes = new Uint8Array(300_013).fill(7);
  const draft = { object_kind: "note", object_id: "one", title: "A note", artifact_type_id: "example.note", schema_version: 1 };
  const id = await call(async () => {
    const json = { text: "内容".repeat(50_000) };
    const first = await versions.fix({ ...draft, content: { json } });
    assert.ok(first.version.size > 256 * 1024);
    const { version } = await versions.fix({ ...draft, content: { bytes, media_type: "application/octet-stream" } });
    assert.deepEqual(await versions.readJson(first.version.version_uuid, draft.artifact_type_id), json);
    assert.deepEqual(versions.get(version.version_uuid), version);
    assert.deepEqual(versions.list("note", "one"), [version, first.version]);
    assert.deepEqual(versions.latest("note", ["one"]), new Map([["one", version]]));
    assert.deepEqual(await versions.open(version.version_uuid).bytes(), bytes);
    return version.version_uuid;
  });
  const abort = new AbortController();
  await call(async () => {
    const reader = versions.open(id).stream()[Symbol.asyncIterator]();
    const first = await reader.next();
    assert.ok(!first.done && first.value.byteLength > 0 && first.value.byteLength < bytes.length);
    abort.abort();
    await assert.rejects(reader.next(), { name: "AbortError" });
  }, abort.signal);
  await call(async () => {
    const revoked = versions.open(id).stream()[Symbol.asyncIterator]();
    assert.equal((await revoked.next()).done, false);
    allowed = false;
    await assert.rejects(revoked.next(), { code: "actions.forbidden" });
  });
  allowed = true;
  await writeFile(join(home, "blobs", id.slice(0, 2), id), Buffer.alloc(bytes.length, 8));
  let read = 0;
  await assert.rejects(call(async () => {
    for await (const chunk of versions.open(id).stream()) read += chunk.byteLength;
  }), { code: "storage.asset.damaged" });
  assert.equal(read, bytes.length);
});

test("P2-3④ assertContributionMatchesManifest validates availability_asks shape, bounds, duplicates, self-refs and cycles", () => {
  const actionDef = (capability_id: string) => ({
    capability_id,
    operation: "query" as const,
    action: {
      title: capability_id, description: capability_id, kind: "query" as const, effect: "read" as const,
      scope: "project" as const, audiences: ["user" as const], permissions: [], subject_kinds: [],
      input_schema: { type: "object" as const }, output_schema: { type: "null" as const },
    },
  });
  const declared = manifest({ actions: [actionDef("example.one"), actionDef("example.two")] });
  const ok = (asksOne?: unknown, asksTwo?: unknown): PluginContribution => ({
    actions: [
      { capability_id: "example.one", handle: () => null, ...(asksOne !== undefined ? { availability_asks: asksOne as never } : {}) },
      { capability_id: "example.two", handle: () => null, ...(asksTwo !== undefined ? { availability_asks: asksTwo as never } : {}) },
    ],
  });

  // Valid shapes: omitted, empty, distinct dependencies (including distinct provider_id on same capability_id), and acyclic same-plugin ref.
  assertContributionMatchesManifest(declared, ok());
  assertContributionMatchesManifest(declared, ok([]));
  assertContributionMatchesManifest(declared, ok([
    { capability_id: "other.read" },
    { capability_id: "other.read", provider_id: "provider-a" },
    { capability_id: "example.two" },
  ]));

  const badCases: Array<[string, PluginContribution]> = [
    ["non-array string", ok("other.read")],
    ["non-array object", ok({ capability_id: "other.read" })],
    ["exceeds length cap", ok(Array.from({ length: 33 }, (_, i) => ({ capability_id: `dep.cap_${i}` })))],
    ["raw string element", ok(["other.read"])],
    ["empty capability_id", ok([{ capability_id: "" }])],
    ["invalid capability_id", ok([{ capability_id: "bad id!" }])],
    ["oversized capability_id", ok([{ capability_id: `a${"b".repeat(256)}` }])],
    ["empty provider_id", ok([{ capability_id: "other.read", provider_id: "" }])],
    ["control char provider_id", ok([{ capability_id: "other.read", provider_id: "bad\nid" }])],
    ["non-string provider_id", ok([{ capability_id: "other.read", provider_id: 42 }])],
    ["duplicate entry", ok([{ capability_id: "other.read" }, { capability_id: "other.read" }])],
    ["duplicate with provider_id", ok([{ capability_id: "other.read", provider_id: "p1" }, { capability_id: "other.read", provider_id: "p1" }])],
    ["self-reference", ok([{ capability_id: "example.one" }])],
    ["mutual cycle", ok([{ capability_id: "example.two" }], [{ capability_id: "example.one" }])],
  ];
  for (const [label, contribution] of badCases) {
    assert.throws(
      () => assertContributionMatchesManifest(declared, contribution),
      { code: "plugin.contribution_unredeemed" },
      `must reject malformed availability_asks: ${label}`,
    );
  }
});

test("P2-3④ real worker returning malformed or self-referencing availability_asks is refused at install", sandboxTimeout, async t => {
  const h = await installedPackageHost({ catalog: true });
  t.after(() => h.close());
  for (const asks of ['"not-an-array"', '[{ capability_id: "fixture.notes.list" }]']) {
    const bad = codeBundle(packageAuthor(), files => {
      files[PLUGIN_PACKAGE_FILES.entry] = `export default { start() { return { actions: [
        { capability_id: "fixture.notes.add", handle() { return true; } },
        { capability_id: "fixture.notes.list", availability_asks: ${asks}, handle() { return []; } },
      ] }; } };`;
    });
    await assert.rejects(h.install(bad), { code: "actions.execution_failed" });
    assert.deepEqual(await h.plugins(), []);
  }
});

test("P2-3⑤ Peer.#checkStub throws the recorded fail() error even when asks is empty or has a live signal", () => {
  const answers: CallMessage[] = [];
  const baseSide: Omit<PeerSide<string>, "send"> = {
    scope: () => ({ token: "call", binding: "read" }),
    next: () => answers.shift()!,
    accept(_call, entry) {
      assert.ok(entry);
      return { ...entry, run: body => body() };
    },
    servesWhileWaiting: () => true,
    adapt: () => assert.fail("Unexpected adapter"),
  };
  const worker: Peer<string> = new Peer({ ...baseSide, saysWhatChecksAsk: true, send: message => hostPeer.dispatch(structuredClone(message)) });
  const hostPeer: Peer<string> = new Peer({ ...baseSide, send: message => worker.dispatch(structuredClone(message)) });
  const signal = new AbortController().signal;
  const emptyCheck = hostPeer.receive(structuredClone(encode(checkAll(), worker.table, "read"))) as () => void;
  const signalCheck = hostPeer.receive(structuredClone(encode(checkAll(signal), worker.table, "read"))) as () => void;
  // Both checks succeed while the worker peer is live.
  assert.doesNotThrow(() => emptyCheck());
  assert.doesNotThrow(() => signalCheck());
  // Once the peer fails (worker stopped/crashed), both checks must throw the recorded failure instead of passing silently.
  const stopped = new ActionError("extension_host.plugin_stopped", "Worker stopped", { text_key: "common.error.unavailable" });
  hostPeer.fail(stopped);
  assert.throws(() => emptyCheck(), error => error === stopped);
  assert.throws(() => signalCheck(), error => error === stopped);
});
