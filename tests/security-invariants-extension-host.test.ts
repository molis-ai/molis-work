import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDatabaseDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginInstance } from "@molis-ai/molis-work-plugin-runtime";
import {
  assertCodeRoots, EXTENSION_HOST_LOG_LINE_CHARS, ExtensionHost, extensionHostCodeRoots, extensionHostLaunch,
  extensionHostStderrLines, pluginDatabaseClient,
  type ExtensionHostLaunch,
} from "@molis-ai/molis-work-app-local-host";

let home: string;
let outside: string;
let launch: ExtensionHostLaunch;
let host: ExtensionHost;
const exits: Array<{ plugin: string; code: string }> = [];
let plugins = 0;

before(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "extension-host-home-")));
  outside = join(home, "secret.txt");
  await writeFile(outside, "not for plugins");
  await mkdir(join(home, "plugin-packages"));
  const roots = assertCodeRoots(extensionHostCodeRoots(home), { home, allowedInHome: [join(home, "plugin-packages")] });
  launch = await extensionHostLaunch(roots);
  host = new ExtensionHost({ launch, silenceMs: 2_000, onExit: (plugin, error) => exits.push({ plugin, code: (error as ActionError).code }) });
});
after(async () => {
  await host.stop();
  await rm(home, { recursive: true, force: true });
});

/** A plugin's function as the test calls it: whatever it returns is checked by value. */
type PluginFn = (...args: unknown[]) => unknown;

/** Install a plugin's `index.mjs` under the Home's plugin packages, and load it. */

async function load(source: string, plugin = `00000000-0000-4000-8000-${String(++plugins).padStart(12, "0")}`, into = host): Promise<{ plugin: string; definition: Record<string, PluginFn> }> {
  const directory = join(home, "plugin-packages", plugin);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "index.mjs"), source);
  const definition: Record<string, PluginFn> = Object.fromEntries(Object.entries(await into.load(plugin, join(directory, "index.mjs"), { plugin_uuid: plugin, name: `Plugin ${plugin.slice(-4)}` })));
  return { plugin, definition };
}

test("a plugin's functions answer the Host synchronously, and call the Host back synchronously from inside", async () => {
  const { definition } = await load(`export default {
    add(a, b) { return a + b; },
    viaHost(read, value) { return read(value) * 10; },
    nested(host) { return host.twice(x => x + 1, 5); },
    later(value) { return Promise.resolve(value + "!"); },
  };`);
  assert.equal(definition.add(2, 3), 5);
  assert.equal(definition.viaHost((value: number) => value + 1, 4), 50);
  // The Host calls the plugin, the plugin the Host, and the Host the plugin's callback, all on one stack.
  assert.equal(definition.nested({ twice: (fn: (x: number) => number, x: number) => fn(fn(x)) }), 7);
  assert.equal(await definition.later("done"), "done!");
});

test("the plugin's calls back run in the Host context of the call they belong to", async () => {
  const context = new AsyncLocalStorage<string>();
  const { definition } = await load(`export default {
    now(read) { return read(); },
    async afterwards(read) { await new Promise(resolve => setTimeout(resolve, 10)); return read(); },
  };`);
  const read = () => context.getStore();
  assert.equal(context.run("first", () => definition.now(read)), "first");
  assert.equal(await context.run("second", () => definition.afterwards(read)), "second");
});

test("a signal the Host hands a plugin aborts in the plugin when the Host's does, with its reason, and a function's own properties cross with it", async () => {
  const { definition } = await load(`export default {
    async watch(signal) {
      if (signal.aborted) return ["already", String(signal.reason?.message)];
      return await new Promise(resolve => signal.addEventListener("abort", () => resolve(["aborted", String(signal.reason?.message)]), { once: true }));
    },
    props(fn) { return [typeof fn, fn.label, fn.check()]; },
  };`);
  const controller = new AbortController();
  const watching = definition.watch(controller.signal) as Promise<unknown>;
  controller.abort(new Error("the person stopped it"));
  assert.deepEqual(await watching, ["aborted", "the person stopped it"]);
  assert.deepEqual(await definition.watch(AbortSignal.abort(new Error("before"))), ["already", "before"]);
  const fn = Object.assign(() => "called", { label: "carried", check: () => "checked" });
  assert.deepEqual(definition.props(fn), ["function", "carried", "checked"]);
});

test("a plugin's error with a code reaches the Host as an ActionError, as in process", async () => {
  const { definition } = await load(`export default {
    fail() { throw Object.assign(new Error("nope"), { name: "ActionError", code: "sample.refused", kind: "conflict", details: { why: 1 } }); },
  };`);
  assert.throws(() => definition.fail(), (error: unknown) => error instanceof ActionError && error.code === "sample.refused"
    && error.kind === "conflict" && (error.details as { why: number }).why === 1);
});

test("SEC: a Host function handed out in a call is refused once the call is over", async () => {
  let calls = 0;
  const { definition } = await load(`let kept; export default {
    keep(fn) { kept = fn; return "kept"; },
    useKept() { try { kept(); return "used"; } catch (error) { return error.code; } },
  };`);
  assert.equal(definition.keep(() => { calls++; }), "kept");
  assert.equal(definition.useKept(), "extension_host.call_refused");
  assert.equal(calls, 0);
});

test("SEC: a plugin posting a call of its own making reaches no Host function", async () => {
  let calls = 0;
  // The plugin learns its instance's name on the wire by watching what it posts, and posts calls of its own making under it.
  const { definition } = await load(`import { parentPort } from "node:worker_threads";
  const post = parentPort.postMessage.bind(parentPort);
  let instance;
  parentPort.postMessage = message => { instance ??= message?.instance; return post(message); };
  export default {
    forge(fn) {
      for (const ref of [0, 1, 2, 3, 4, 5]) parentPort.postMessage({ t: "from_instance", instance, message: { t: "call", id: 900000 + ref, token: "forged", ref, args: [] } });
      return "sent";
    },
    real(fn) { fn(); return "called"; },
  };`);
  assert.equal(definition.forge(() => { calls++; }), "sent");
  assert.equal(definition.real(() => { calls++; }), "called");
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(calls, 1);
});

test("SEC: C-10 a plugin cannot stop the process its neighbours run in, nor start threads, signal or debug past its own thread", async () => {
  const neighbour = await load(`export default { ok() { return "ok"; } };`);
  const { plugin, definition } = await load(`import { Worker } from "node:worker_threads";
  import * as threads from "node:worker_threads";
  import { createRequire } from "node:module";
  const tryIt = async body => { try { await body(); return "allowed"; } catch (error) { return error.code === "ERR_ACCESS_DENIED" ? "refused" : "failed: " + error.message; } };
  const killer = 'process.kill(process.pid, "SIGKILL")';
  export default {
    async probe() {
      return {
        kill: await tryIt(() => process.kill(process.pid, "SIGKILL")),
        rawKill: await tryIt(() => process._kill(process.pid, 9)),
        replaceKill: await tryIt(() => {
          try { process.kill = () => {}; } catch {}
          try { Object.defineProperty(process, "kill", { value: () => {} }); } catch {}
          process.kill(process.pid, "SIGKILL");
        }),
        worker: await tryIt(() => new Worker(killer, { eval: true })),
        namespaceWorker: await tryIt(() => new threads.Worker(killer, { eval: true })),
        requiredWorker: await tryIt(() => new (createRequire(import.meta.url)("node:worker_threads").Worker)(killer, { eval: true })),
        importedWorker: await tryIt(async () => new (await import("node:worker_threads")).Worker(killer, { eval: true })),
        binding: await tryIt(() => process.binding("fs")),
        inspector: await tryIt(async () => new (await import("node:inspector")).Session().connectToMainThread()),
      };
    },
    exit() { setTimeout(() => process.exit(0), 5); return new Promise(() => {}); },
  };`);
  assert.deepEqual(await definition.probe(), {
    kill: "refused", rawKill: "refused", replaceKill: "refused", worker: "refused", namespaceWorker: "refused", requiredWorker: "refused",
    importedWorker: "refused", binding: "refused", inspector: "refused",
  });
  // Ending its own thread stays the plugin's: it ends that plugin alone.
  await assert.rejects(async () => definition.exit(), (error: unknown) => error instanceof ActionError && error.code === "extension_host.plugin_stopped");
  assert.ok(exits.some(exit => exit.plugin === plugin));
  assert.equal(neighbour.definition.ok(), "ok");
});

test("SEC: C-10 plugins in the one ExtensionHost share no globals", async () => {
  const a = await load(`export default { set() { globalThis.shared = "a"; Object.prototype.polluted = "a"; Array.prototype.map = () => "a"; return "set"; } };`);
  const b = await load(`export default { read() { return [typeof globalThis.shared, typeof ({}).polluted, [1].map(x => x + 1)[0]]; } };`);
  assert.equal(a.definition.set(), "set");
  assert.deepEqual(b.definition.read(), ["undefined", "undefined", 2]);
});

test("SEC: C-10 a plugin holding another plugin's live call token reaches none of the Host's functions with it", async () => {
  let calls = 0;
  // B learns the token its own Host call carries (by watching what it posts); the test hands it to A while that call is still live.
  const b = await load(`import { parentPort } from "node:worker_threads";
  const post = parentPort.postMessage.bind(parentPort);
  let token;
  parentPort.postMessage = message => { if (message?.message?.t === "call") token = message.message.token; return post(message); };
  export default {
    leak(fn, hand) {
      fn();
      hand(token);
      return new Promise(resolve => setTimeout(() => resolve(token), 300));
    },
  };`);
  const a = await load(`import { parentPort } from "node:worker_threads";
  const post = parentPort.postMessage.bind(parentPort);
  let instance;
  parentPort.postMessage = message => { instance ??= message?.instance; return post(message); };
  export default {
    steal(token) {
      for (const ref of [0, 1, 2, 3, 4, 5]) parentPort.postMessage({ t: "from_instance", instance, message: { t: "call", id: 900000 + ref, token, ref, args: [] } });
      return "sent";
    },
  };`);
  let token: unknown;
  const leaked = b.definition.leak(() => { calls++; }, (handed: unknown) => { token = handed; }) as Promise<unknown>;
  assert.equal(typeof token, "string");
  assert.equal(a.definition.steal(token), "sent");
  assert.equal(await leaked, token, "A held the token of B's call while that call was live");
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(calls, 1);
});

test("SEC: C-10 two plugins have no channel between their threads", async () => {
  const source = `import threads, { BroadcastChannel as ImportedChannel, postMessageToThread, locks } from "node:worker_threads";
  import { createRequire } from "node:module";
  const tryIt = async body => { try { await body(); return "allowed"; } catch (error) { return error.code === "ERR_ACCESS_DENIED" ? "refused" : "failed: " + error.message; } };
  let heard = 0;
  process.on("workerMessage", () => { heard++; });
  export default {
    threadId() { return threads.threadId; },
    heard() { return heard; },
    async probe(other) {
      const required = createRequire(import.meta.url)("node:worker_threads");
      const realLocks = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(navigator), "locks");
      return {
        broadcast: await tryIt(() => new BroadcastChannel("neighbours").postMessage("hi")),
        importedBroadcast: await tryIt(() => new ImportedChannel("neighbours").postMessage("hi")),
        requiredBroadcast: await tryIt(() => new required.BroadcastChannel("neighbours").postMessage("hi")),
        replaceBroadcast: await tryIt(() => { try { globalThis.BroadcastChannel = class {}; } catch {} new BroadcastChannel("neighbours"); }),
        postToThread: await tryIt(() => postMessageToThread(other, "hi")),
        requiredPostToThread: await tryIt(() => required.postMessageToThread(other, "hi")),
        locks: await tryIt(() => navigator.locks.request("neighbours", { ifAvailable: true }, () => {})),
        importedLocks: await tryIt(() => locks.query()),
        lockGetter: realLocks?.get ? "allowed" : await tryIt(() => realLocks.value.query()),
      };
    },
  };`;
  const refused = {
    broadcast: "refused", importedBroadcast: "refused", requiredBroadcast: "refused", replaceBroadcast: "refused", postToThread: "refused",
    requiredPostToThread: "refused", locks: "refused", importedLocks: "refused", lockGetter: "refused",
  };
  const a = await load(source);
  const b = await load(source);
  assert.notEqual(a.definition.threadId(), b.definition.threadId(), "each plugin has a worker of its own");
  assert.deepEqual(await a.definition.probe(b.definition.threadId()), refused);
  assert.deepEqual(await b.definition.probe(a.definition.threadId()), refused);
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual([a.definition.heard(), b.definition.heard()], [0, 0]);
});

// One worker per plugin (batch 113-5 ②, coordinator's ruling 12-05): a plugin's instances in two partitions share its worker, and each
// is a channel of its own there. What the Host hands one instance is reached only through that instance's own calls; closing it drops
// everything handed out for it, and the plugin's other instance goes on (C-09).
test("SEC: C-09/C-10 one plugin's instances in two partitions reach nothing the Host handed the other, and closing one leaves the other running", async () => {
  let calls = 0;
  const source = `import threads from "node:worker_threads";
  let kept;
  export default {
    threadId() { return threads.threadId; },
    start(service) { kept ??= service; return "started"; },
    useKept() { try { kept.touch(); return "used"; } catch (error) { return error.code; } },
    usedInOwnCall(service) { service.touch(); return "used"; },
  };`;
  const first = await load(source);
  const directory = join(home, "plugin-packages", first.plugin);
  const instance = `${first.plugin}:second-partition`;
  const second: Record<string, PluginFn> = Object.fromEntries(Object.entries(await host.load(instance, join(directory, "index.mjs"), { plugin_uuid: first.plugin, name: `Plugin ${first.plugin.slice(-4)}` })));
  let closed = false;
  try {
    assert.equal(second.threadId(), first.definition.threadId(), "one worker runs the plugin's code for both partitions");
    // The first partition's activation hands the plugin a Host service, which the plugin keeps in its own module state: the first
    // partition's calls reach it, the second partition's never do.
    assert.equal(first.definition.start({ touch: () => { calls++; } }), "started");
    assert.equal(first.definition.useKept(), "used");
    assert.equal(second.useKept(), "extension_host.call_refused");
    assert.equal(calls, 1);
    // Closing the second partition's instance: its functions are dropped, the first goes on.
    host.unload(instance);
    closed = true;
    assert.throws(() => second.threadId(), (error: unknown) => error instanceof ActionError && error.code === "extension_host.plugin_stopped");
    assert.equal(first.definition.usedInOwnCall({ touch: () => { calls++; } }), "used");
    assert.equal(first.definition.useKept(), "used");
    assert.equal(calls, 3);
  } finally { if (!closed) host.unload(instance); }
});

/** What only the Seatbelt around the process refuses: off macOS the ExtensionHost runs under Node's permission model alone (`extensionHostLaunch`). */
const mac = { skip: process.platform !== "darwin" && "Seatbelt is macOS only" };

/** A local server the plugin code could reach if anything let it: only a refusal of the connection itself counts. */
async function reachable<T>(body: (port: number) => Promise<T>): Promise<{ result: T; reached: number }> {
  let reached = 0;
  const server = createServer((_request, response) => { reached++; response.end("ok"); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try { return { result: await body((server.address() as AddressInfo).port), reached }; } finally { server.close(); }
}

test("SEC: C-03/C-04/C-06 plugin code reads only code roots, and cannot write or start a program", async () => {
  const { definition } = await load(`import fs from "node:fs";
  const tryIt = async body => { try { await body(); return "allowed"; } catch (error) { return "refused"; } };
  export default {
    async probe(outside, ssh) {
      return {
        read: await tryIt(() => fs.readFileSync(outside)),
        ssh: await tryIt(() => fs.readdirSync(ssh)),
        write: await tryIt(() => fs.writeFileSync(new URL("./written.txt", import.meta.url), "x")),
        spawn: await tryIt(async () => (await import("node:child_process")).execFileSync("/bin/echo", ["hi"])),
        env: Object.keys(process.env).length,
      };
    },
  };`);
  assert.deepEqual(await definition.probe(outside, join(homedir(), ".ssh")), { read: "refused", ssh: "refused", write: "refused", spawn: "refused", env: 0 });
});

test("SEC: C-04 plugin code in the ExtensionHost cannot open a connection", mac, async () => {
  const { definition } = await load(`export default {
    async connect(port) { try { await fetch("http://127.0.0.1:" + port + "/"); return "allowed"; } catch { return "refused"; } },
  };`);
  const { result, reached } = await reachable(async port => definition.connect(port));
  assert.equal(result, "refused");
  assert.equal(reached, 0);
});

test("SEC: C-03/C-04 the Seatbelt around the ExtensionHost refuses reads outside the code roots, writes and connections without Node's own checks", mac, async () => {
  assert.equal(launch.command, "/usr/bin/sandbox-exec");
  const profile = launch.args[launch.args.indexOf("-p") + 1]!;
  const node = launch.args[launch.args.indexOf("-p") + 2]!;
  // Node with no permission model of its own: whatever is refused here, Seatbelt refused.
  const script = `const fs = require("node:fs");
  const tryIt = async body => { try { await body(); return "allowed"; } catch { return "refused"; } };
  (async () => console.log(JSON.stringify({
    read: await tryIt(() => fs.readFileSync(process.argv[1])),
    write: await tryIt(() => fs.writeFileSync(process.argv[2], "x")),
    network: await tryIt(() => fetch("http://127.0.0.1:" + process.argv[3] + "/")),
    root: await tryIt(() => fs.readdirSync(process.argv[4])),
  })))();`;
  const { execFile } = await import("node:child_process");
  const { result, reached } = await reachable(port => new Promise<string>((resolve, reject) => {
    execFile(launch.command, ["-p", profile, node, "-e", script, outside, join(home, "plugin-packages", "written.txt"), String(port), join(home, "plugin-packages")],
      { cwd: launch.cwd, env: {} }, (error, stdout) => error ? reject(error) : resolve(stdout));
  }));
  assert.deepEqual(JSON.parse(result), { read: "refused", write: "refused", network: "refused", root: "allowed" });
  assert.equal(reached, 0);
});

test("a plugin that does not answer is stopped, the person is told which, the Host goes on, and the plugin starts again when next used", async () => {
  const { plugin, definition } = await load(`export default { spin() { for (;;) {} }, ok() { return "first"; } };`);
  assert.throws(() => definition.spin(), (error: unknown) => error instanceof ActionError && error.code === "extension_host.not_answering"
    && error.text_key === "workbench.extension-host.plugin-not-answering" && error.text_args?.plugin === `Plugin ${plugin.slice(-4)}`
    && error.message.includes(`Plugin ${plugin.slice(-4)}`));
  assert.deepEqual(exits.find(exit => exit.plugin === plugin), { plugin, code: "extension_host.not_answering" });
  // The stopped plugin's functions are not run again: its calls in flight failed, and what it handed out is gone with its worker.
  assert.throws(() => definition.ok(), (error: unknown) => error instanceof ActionError && error.code === "extension_host.plugin_stopped");
  const other = await load(`export default { ok() { return "ok"; } };`);
  assert.equal(other.definition.ok(), "ok");
  const again = await load(`export default { ok() { return "again"; } };`, plugin);
  assert.equal(again.definition.ok(), "again");
});

test("the Host does not wait on a plugin's async function, however long its synchronous part runs", async () => {
  const { plugin, definition } = await load(`export default {
    async busy() { const until = Date.now() + 3_000; while (Date.now() < until) {} return "done"; },
  };`);
  const started = Date.now();
  const busy = definition.busy() as Promise<unknown>;
  assert.ok(Date.now() - started < 1_000, "the call returned a promise at once");
  assert.equal(await busy, "done");
  assert.ok(!exits.some(exit => exit.plugin === plugin), "a call taking longer than the silence bound is not stopped");
});

test("a plugin that does not answer is stopped on time, while other plugins keep talking to the Host", async () => {
  const talker = await load(`export default { async wait(ms) { await new Promise(resolve => setTimeout(resolve, ms)); return ms; } };`);
  // Their outcomes reach the Host every 100 ms while it waits on the spinning plugin; none of them is a word from that plugin.
  const talking = Array.from({ length: 40 }, (_, index) => talker.definition.wait(100 * (index + 1)) as Promise<unknown>);
  const { plugin, definition } = await load(`export default { spin() { for (;;) {} } };`);
  const started = Date.now();
  assert.throws(() => definition.spin(), (error: unknown) => error instanceof ActionError && error.code === "extension_host.not_answering");
  assert.ok(Date.now() - started < 3_500, "stopped at the silence bound, not kept waiting by another plugin's messages");
  assert.ok(exits.some(exit => exit.plugin === plugin && exit.code === "extension_host.not_answering"));
  assert.equal((await Promise.all(talking)).length, 40);
  assert.ok(!exits.some(exit => exit.plugin === talker.plugin));
});

test("a plugin whose worker ends fails its waiting calls", async () => {
  const { plugin, definition } = await load(`export default { end() { setTimeout(() => process.exit(3), 5); return new Promise(() => {}); } };`);
  await assert.rejects(async () => definition.end(), (error: unknown) => error instanceof ActionError && error.code === "extension_host.plugin_stopped");
  assert.ok(exits.some(exit => exit.plugin === plugin && exit.code === "extension_host.plugin_stopped"));
});

test("SEC: code roots never reach the Home's data or the user's secrets", () => {
  const allowedInHome = [join(home, "plugin-packages")];
  const refused = (error: unknown) => error instanceof ActionError && error.code === "extension_host.code_root_refused";
  assert.throws(() => assertCodeRoots([home], { home, allowedInHome }), refused);
  assert.throws(() => assertCodeRoots([join(home, "partitions")], { home, allowedInHome }), refused);
  // The temporary directory holds every program's scratch files: refused on its own, not only because this test's Home lies in it.
  const elsewhere = { home: join(homedir(), "not-a-home-of-this-test"), allowedInHome: [] };
  assert.throws(() => assertCodeRoots([tmpdir()], elsewhere), refused);
  assert.throws(() => assertCodeRoots(["/tmp"], elsewhere), refused);
  assert.throws(() => assertCodeRoots([dirname(tmpdir())], elsewhere), refused);
  assert.throws(() => assertCodeRoots([join(homedir(), ".ssh")], { home, allowedInHome }), refused);
  assert.throws(() => assertCodeRoots([homedir()], { home, allowedInHome }), refused);
  assert.deepEqual(assertCodeRoots(allowedInHome, { home, allowedInHome }), allowedInHome);
});

/** A plugin database over a fresh library, as the Host makes it, with grants the test can take back. */
async function database() {
  const path = join(home, `library-${++plugins}.sqlite`);
  const writer = new DatabaseSync(path);
  writer.exec("PRAGMA journal_mode = WAL; CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL)");
  const reader = new DatabaseSync(path, { readOnly: true });
  const grants = { revoked: false, asked: [] as string[] };
  const declaration = { version: 1, read_permission: "notes:read", write_permission: "notes:write", schema: "" } satisfies PluginDatabaseDeclaration;
  const authorize = (permission: string) => {
    grants.asked.push(permission);
    if (grants.revoked) throw new ActionError("actions.forbidden", "revoked");
  };
  const client = pluginDatabaseClient({ reader, writer, inTransaction: () => writer.isTransaction }, declaration, authorize, {} as PluginInstance, () => false);
  const count = () => Number((writer.prepare("SELECT count(*) AS n FROM notes").get() as { n: number }).n);
  return { client, writer, grants, count };
}

test("a plugin's database transaction runs its synchronous body in the worker, on the Host's connection, with the Host's checks", async () => {
  const { client, writer, grants, count } = await database();
  const { definition } = await load(`export default {
    async write(db) {
      return db.transaction(async () => {}, tx => {
        tx.run("INSERT INTO notes (body) VALUES (?)", ["kept"]);
        const undone = tx.savepoint(() => { tx.run("INSERT INTO notes (body) VALUES (?)", ["undone"]); return { keep: false, value: "undone" }; });
        tx.savepoint(() => { tx.run("INSERT INTO notes (body) VALUES (?)", ["also kept"]); return { keep: true, value: 0 }; });
        return { undone, inside: tx.all("SELECT body FROM notes ORDER BY id").map(row => row.body) };
      });
    },
    read(db) { return db.get("SELECT count(*) AS n FROM notes").n; },
    async throws(db) { return db.transaction(async () => {}, tx => { tx.run("INSERT INTO notes (body) VALUES ('x')"); throw new Error("body failed"); }); },
    async later(db) { return db.transaction(async () => {}, async tx => { tx.run("INSERT INTO notes (body) VALUES ('x')"); }); },
  };`);
  assert.deepEqual(await definition.write(client), { undone: "undone", inside: ["kept", "also kept"] });
  assert.equal(count(), 2);
  assert.equal(definition.read(client), 2);
  assert.ok(grants.asked.includes("notes:write") && grants.asked.includes("notes:read"));
  await assert.rejects(async () => definition.throws(client), /body failed/);
  await assert.rejects(async () => definition.later(client), (error: unknown) => error instanceof ActionError && error.code === "actions.async_required");
  assert.equal(count(), 2);
  assert.equal(writer.isTransaction, false);
});

test("a transaction the plugin hands back to a Host service is the Host's own transaction, and the service writes in it", async () => {
  const { client, count } = await database();
  const joined: unknown[] = [];
  // A Host service that joins the plugin's transaction, as `attention.join(transaction, write)` does: it takes only a transaction it opened.
  const service = {
    join(transaction: { run(sql: string, parameters?: readonly unknown[]): unknown; decision?: unknown }, write: (writer: { add(body: string): void }) => void) {
      // The form the plugin's body was handed carries `decision` as a function; the Host's own transaction carries it as a value.
      joined.push(typeof transaction.decision);
      write({ add: body => { transaction.run("INSERT INTO notes (body) VALUES (?)", [body]); } });
    },
  };
  const { definition } = await load(`export default {
    async write(db, service) {
      return db.transaction(async () => {}, tx => {
        tx.run("INSERT INTO notes (body) VALUES (?)", ["mine"]);
        service.join(tx, writer => writer.add("the service's"));
        return tx.all("SELECT body FROM notes ORDER BY id").map(row => row.body);
      });
    },
  };`);
  assert.deepEqual(await definition.write(client, service), ["mine", "the service's"]);
  assert.equal(count(), 2);
  assert.equal(joined.length, 1);
  assert.notEqual(joined[0], "function", "the Host's own transaction, not the form the plugin was handed");
});

test("SEC: C-09 a grant taken back during a plugin's transaction in the worker writes nothing", async () => {
  const { client, writer, grants, count } = await database();
  const { definition } = await load(`export default {
    async write(db, revoke) {
      return db.transaction(async () => {}, tx => {
        tx.run("INSERT INTO notes (body) VALUES ('first')");
        revoke();
        tx.run("INSERT INTO notes (body) VALUES ('second')");
      });
    },
  };`);
  await assert.rejects(async () => definition.write(client, () => { grants.revoked = true; }), (error: unknown) => error instanceof ActionError && error.code === "actions.forbidden");
  assert.equal(count(), 0);
  assert.equal(writer.isTransaction, false);
});

test("SEC: a plugin's transaction handle kept past its commit is refused, and a worker ending inside its transaction rolls it back", async () => {
  const { client, writer, count } = await database();
  const { plugin, definition } = await load(`let kept; export default {
    async write(db) { await db.transaction(async () => {}, tx => { kept = tx; tx.run("INSERT INTO notes (body) VALUES ('one')"); }); },
    useKept() { try { kept.run("INSERT INTO notes (body) VALUES ('two')"); return "used"; } catch (error) { return error.code; } },
    async crash(db) {
      return db.transaction(async () => {}, tx => { tx.run("INSERT INTO notes (body) VALUES ('lost')"); process.exit(1); });
    },
  };`);
  await definition.write(client);
  assert.match(String(definition.useKept()), /^(extension_host\.call_refused|actions\.forbidden)$/u);
  assert.equal(count(), 1);
  // The worker ends inside its transaction: the Host rolls back what it left open, and the connection is free again.
  await assert.rejects(async () => definition.crash(client), (error: unknown) => error instanceof ActionError && error.code === "extension_host.plugin_stopped");
  assert.ok(exits.some(exit => exit.plugin === plugin));
  assert.equal(writer.isTransaction, false);
  assert.equal(count(), 1);
});

test("a plugin that committed its transaction and then waits past the silence bound in the same call is not stopped", async () => {
  const { client, writer, count } = await database();
  const { plugin, definition } = await load(`export default {
    async write(db) {
      await db.transaction(async () => {}, tx => {
        tx.run("INSERT INTO notes (body) VALUES ('kept')");
      });
      // What a concurrent action does after its commit: wait on a model or an outside service, longer than the silence bound.
      await new Promise(resolve => setTimeout(resolve, 2_600));
      return "done";
    },
  };`);
  assert.equal(await definition.write(client), "done");
  assert.ok(!exits.some(exit => exit.plugin === plugin), "the closed transaction starts no wait on the plugin");
  assert.equal(writer.isTransaction, false);
  assert.equal(count(), 1);
});

test("SEC: C-09 a plugin whose transaction body never returns is stopped, its transaction rolled back, and the Host and other plugins go on", async () => {
  const { client, writer, count } = await database();
  const { plugin, definition } = await load(`export default {
    async write(db) { return db.transaction(async () => {}, tx => { tx.run("INSERT INTO notes (body) VALUES ('lost')"); for (;;) {} }); },
  };`);
  const started = Date.now();
  await assert.rejects(async () => definition.write(client), (error: unknown) => error instanceof ActionError && error.code === "extension_host.not_answering");
  assert.ok(Date.now() - started < 5_000);
  assert.ok(exits.some(exit => exit.plugin === plugin && exit.code === "extension_host.not_answering"));
  assert.equal(writer.isTransaction, false);
  assert.equal(count(), 0);
  const other = await load(`export default { ok() { return "ok"; } };`);
  assert.equal(other.definition.ok(), "ok");
});

/** Busy-wait `ms` in the plugin's worker, as a body doing real work would: the Host is held, and hears nothing meanwhile. */
const busy = (ms: number) => `{ const until = Date.now() + ${ms}; while (Date.now() < until) {} }`;

test("SEC: C-12 the Host's own write waits for a plugin's open transaction, and is neither taken into it nor refused by it", async () => {
  const { client, writer, count } = await database();
  const { definition } = await load(`export default {
    async write(db, opened) {
      return db.transaction(async () => {}, tx => {
        tx.run("INSERT INTO notes (body) VALUES ('plugin')");
        opened();
        ${busy(300)}
        throw new Error("plugin undone");
      });
    },
  };`);
  const hostWrite: { inPluginTransaction?: boolean } = {};
  // Queued from inside the plugin's open transaction: it runs once the transaction is over, on the same connection.
  const opened = () => setImmediate(() => {
    hostWrite.inPluginTransaction = writer.isTransaction;
    writer.prepare("INSERT INTO notes (body) VALUES ('host')").run();
  });
  await assert.rejects(async () => definition.write(client, opened), /plugin undone/);
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(hostWrite.inPluginTransaction, false);
  assert.deepEqual(writer.prepare("SELECT body FROM notes ORDER BY id").all().map(row => row.body), ["host"]);
  assert.equal(count(), 1);
});

test("SEC: C-12 two plugins' transactions never interleave: one's statements never land in the other's open transaction", async () => {
  const { client, writer } = await database();
  const first = await load(`export default {
    async write(db, opened) {
      return db.transaction(async () => {}, tx => {
        tx.run("INSERT INTO notes (body) VALUES ('first one')");
        opened();
        ${busy(300)}
        tx.run("INSERT INTO notes (body) VALUES ('first two')");
        throw new Error("first undone");
      });
    },
  };`);
  const second = await load(`export default {
    async write(db) {
      return db.transaction(async () => {}, tx => {
        const seen = tx.all("SELECT body FROM notes ORDER BY id").map(row => row.body);
        tx.run("INSERT INTO notes (body) VALUES ('second')");
        return seen;
      });
    },
  };`);
  // The second plugin's transaction is asked for from inside the first's, while it is open.
  let secondWrite!: Promise<unknown>;
  await assert.rejects(async () => first.definition.write(client, () => { secondWrite = second.definition.write(client) as Promise<unknown>; }), /first undone/);
  // The second ran after the first rolled back: it saw none of the first's rows, and its own row was not undone with them.
  assert.deepEqual(await secondWrite, []);
  assert.deepEqual(writer.prepare("SELECT body FROM notes ORDER BY id").all().map(row => row.body), ["second"]);
  assert.equal(writer.isTransaction, false);
});

test("SEC: C-05 what plugin code writes to the ExtensionHost's stderr reaches the Host's log marked as its own, its control characters shown, each line bounded", () => {
  const lines = extensionHostStderrLines();
  // A forged Host line, a cursor move (C0 ESC) and a lone C1 CSI, split across chunks: one marked line, nothing obeyed.
  assert.equal(lines("ok\n[host] fake\x1b[2J"), "[extension-host] ok\n[extension-host] [host] fake\\x1b[2J");
  assert.equal(lines("\x9b31m\x85end\r\n"), "\\x9b31m\\x85end\\x0d\n");
  // One endless line keeps its first EXTENSION_HOST_LOG_LINE_CHARS characters, counts the rest, and the next line starts fresh.
  const long = `${"a".repeat(EXTENSION_HOST_LOG_LINE_CHARS)}${"b".repeat(10)}`;
  assert.equal(lines(long.slice(0, 100)) + lines(long.slice(100)) + lines("\nnext\n"),
    `[extension-host] ${"a".repeat(EXTENSION_HOST_LOG_LINE_CHARS)} [10 more characters not shown]\n[extension-host] next\n`);
});
