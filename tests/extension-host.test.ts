import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDatabaseDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginInstance } from "@molis-ai/molis-work-plugin-runtime";
import { ExtensionHost } from "../apps/local-host/dist/extension-host/extension-host.js";
import { pluginDatabaseClient } from "../apps/local-host/dist/plugin-database-client.js";
import { assertCodeRoots, confinedNodeArgs, EXTENSION_HOST_DIRECTORY, extensionHostCodeRoots, extensionHostLaunch, type ExtensionHostLaunch } from "../apps/local-host/dist/extension-host/launch.js";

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
  launch = process.platform === "darwin"
    ? await extensionHostLaunch(roots)
    : { command: process.execPath, args: confinedNodeArgs(roots), cwd: EXTENSION_HOST_DIRECTORY };
  host = new ExtensionHost({ launch, silenceMs: 2_000, onExit: (plugin, error) => exits.push({ plugin, code: (error as ActionError).code }) });
});
after(async () => {
  await host.stop();
  await rm(home, { recursive: true, force: true });
});

/** A plugin's function as the test calls it: whatever it returns is checked by value. */
type PluginFn = (...args: unknown[]) => unknown;

/** Install a plugin's `index.mjs` under the Home's plugin packages, and load it. */

async function load(source: string): Promise<{ plugin: string; definition: Record<string, PluginFn> }> {
  const plugin = `00000000-0000-4000-8000-${String(++plugins).padStart(12, "0")}`;
  const directory = join(home, "plugin-packages", plugin);
  await mkdir(directory);
  await writeFile(join(directory, "index.mjs"), source);
  const definition: Record<string, PluginFn> = Object.fromEntries(Object.entries(await host.load(plugin, join(directory, "index.mjs"))));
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
  const { definition } = await load(`import { parentPort } from "node:worker_threads";
  export default {
    forge(fn) {
      for (const ref of [0, 1, 2, 3, 4, 5]) parentPort.postMessage({ t: "call", id: 900000 + ref, token: "forged", ref, args: [] });
      return "sent";
    },
    real(fn) { fn(); return "called"; },
  };`);
  assert.equal(definition.forge(() => { calls++; }), "sent");
  assert.equal(definition.real(() => { calls++; }), "called");
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(calls, 1);
});

test("SEC: C-03/C-04/C-06 plugin code reads only code roots, and cannot write, connect or start a program", async () => {
  const { definition } = await load(`import fs from "node:fs";
  const tryIt = async body => { try { await body(); return "allowed"; } catch (error) { return "refused"; } };
  export default {
    async probe(outside, ssh, port) {
      return {
        read: await tryIt(() => fs.readFileSync(outside)),
        ssh: await tryIt(() => fs.readdirSync(ssh)),
        write: await tryIt(() => fs.writeFileSync(new URL("./written.txt", import.meta.url), "x")),
        spawn: await tryIt(async () => (await import("node:child_process")).execFileSync("/bin/echo", ["hi"])),
        network: await tryIt(() => fetch("http://127.0.0.1:" + port + "/")),
        env: Object.keys(process.env).length,
      };
    },
  };`);
  // A server the plugin could reach if anything let it: only a refusal of the connection itself counts.
  let reached = 0;
  const server = createServer((_request, response) => { reached++; response.end("ok"); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const probe = await definition.probe(outside, join(homedir(), ".ssh"), (server.address() as AddressInfo).port) as Record<string, unknown>;
    // Off macOS the ExtensionHost does not start in production (`extensionHostLaunch`); Node alone does not hold the network.
    assert.deepEqual(probe, { read: "refused", ssh: "refused", write: "refused", spawn: "refused", network: process.platform === "darwin" ? "refused" : probe.network, env: 0 });
    if (process.platform === "darwin") assert.equal(reached, 0);
  } finally { server.close(); }
});

test("a plugin that does not answer is stopped, and the Host goes on", async () => {
  const { plugin, definition } = await load(`export default { spin() { for (;;) {} } };`);
  assert.throws(() => definition.spin(), (error: unknown) => error instanceof ActionError && error.code === "extension_host.not_answering");
  assert.deepEqual(exits.find(exit => exit.plugin === plugin), { plugin, code: "extension_host.not_answering" });
  const other = await load(`export default { ok() { return "ok"; } };`);
  assert.equal(other.definition.ok(), "ok");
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
  assert.throws(() => assertCodeRoots([tmpdir()], { home, allowedInHome }), refused);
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
  const declaration = { store_name: "notes", version: 1, read_permission: "notes:read", write_permission: "notes:write", schema: "" } satisfies PluginDatabaseDeclaration;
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
    async slow(db) {
      return db.transaction(async () => {}, tx => {
        const until = Date.now() + 300;
        while (Date.now() < until) {}
        return tx.get("SELECT count(*) AS n FROM notes").n;
      });
    },
  };`);
  assert.deepEqual(await definition.write(client), { undone: "undone", inside: ["kept", "also kept"] });
  assert.equal(count(), 2);
  assert.equal(definition.read(client), 2);
  assert.ok(grants.asked.includes("notes:write") && grants.asked.includes("notes:read"));
  await assert.rejects(async () => definition.throws(client), /body failed/);
  await assert.rejects(async () => definition.later(client), (error: unknown) => error instanceof ActionError && error.code === "actions.async_required");
  assert.equal(count(), 2);
  assert.equal(writer.isTransaction, false);
  // The body runs in the worker while the Host goes on: a Host timer fires before the body is done.
  let fired = false;
  setTimeout(() => { fired = true; }, 20);
  const slow = definition.slow(client);
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(fired, true);
  assert.equal(await slow, 2);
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

test("SEC: a plugin's transaction handle kept past its commit is refused, and a session never outlives its call", async () => {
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
