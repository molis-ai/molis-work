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
  codeClientKey, codeClientRequest, installedCodeClient, openPartitionPluginDatabase, partitionPluginScope, PLUGIN_STOP_HOOK_MS, readCodePackage,
} from "@molis-ai/molis-work-app-local-host";
import { versionsAction, versionsBundle } from "./fixtures/code-package-fixed-versions.js";
import { createPackageProject, openTestHome } from "./fixtures/test-home.js";
import type { PluginFixVersionResult } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import { runInPluginAction } from "@molis-ai/molis-work-plugin-runtime";
import { pluginFixedVersionsFor } from "../apps/local-host/dist/plugin-fixed-versions.js";
import { encode } from "../apps/local-host/dist/extension-host/marshal.js";
import { Peer, type PeerSide } from "../apps/local-host/dist/extension-host/peer.js";
import type { CallMessage } from "../apps/local-host/dist/extension-host/protocol.js";
import { person } from "./fixtures/home-sandbox.js";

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
    assert.deepEqual(await versions.readJson(first.version.version_uuid), json);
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
