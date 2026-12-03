import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { ExtensionHost } from "../apps/local-host/dist/extension-host/extension-host.js";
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

/** Install a plugin's `index.mjs` under the Home's plugin packages, and load it. */
async function load(source: string): Promise<{ plugin: string; definition: Record<string, any> }> {
  const plugin = `00000000-0000-4000-8000-${String(++plugins).padStart(12, "0")}`;
  const directory = join(home, "plugin-packages", plugin);
  await mkdir(directory);
  await writeFile(join(directory, "index.mjs"), source);
  return { plugin, definition: await host.load(plugin, join(directory, "index.mjs")) as unknown as Record<string, any> };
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
    const probe = await definition.probe(outside, join(homedir(), ".ssh"), (server.address() as AddressInfo).port);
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

test("a plugin whose worker ends fails its waiting calls", async () => {
  const { plugin, definition } = await load(`export default { end() { setTimeout(() => process.exit(3), 5); return new Promise(() => {}); } };`);
  await assert.rejects(definition.end(), (error: unknown) => error instanceof ActionError && error.code === "extension_host.plugin_stopped");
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
