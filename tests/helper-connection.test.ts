import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import net from "node:net";
import { dirname } from "node:path";
import test, { type TestContext } from "node:test";
import { HelperConnection } from "@molis-ai/molis-work-service-computer";
import { helperTransport } from "./fixtures/surface-transport.js";

function captureServer(t: TestContext) {
  const server = net.createServer();
  t.mock.method(net, "createServer", (accept: (socket: net.Socket) => void) => server.on("connection", accept));
  return server;
}

test("helper close releases an accepted socket still waiting for hello", async t => {
  const server = captureServer(t), accepted = Promise.withResolvers<net.Socket>();
  server.once("connection", accepted.resolve);
  const f = await helperTransport(t);
  const starting = f.helper.ensure().catch((error: Error) => error);
  await f.connected;
  const socket = await accepted.promise;
  const closing = f.helper.close();
  if (!socket.destroyed) f.hello();
  const result = await starting;
  const released = socket.destroyed;
  socket.destroy();
  await closing;
  assert.equal(released, true);
  assert.ok(result instanceof Error && "code" in result && result.code === "computer.closed");
  assert.equal(f.helper.generation, 0);
  assert.equal(f.helper.ready, false);
});

test("a timed-out helper and another pre-hello connection cannot replace the accepted helper", async t => {
  const server = captureServer(t);
  const peers: Array<{ socket: net.Socket; hello(): void }> = [];
  let launched = Promise.withResolvers<void>();
  const helper = new HelperConnection({
    appPath: process.execPath, platform: { os: "darwin", darwinMajor: 23 },
    launch: (_app, args) => {
      const connect = () => {
        const pid = peers.length + 1, socket = new net.Socket();
        server.emit("connection", socket);
        peers.push({ socket, hello: () => socket.emit("data", JSON.stringify({ event: "hello", token: args[args.indexOf("--token") + 1], status: { pid } }) + "\n") });
      };
      connect();
      if (peers.length === 2) connect();
      launched.resolve();
    },
  });
  t.after(async () => { for (const peer of peers) peer.socket.destroy(); await helper.close(); });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const first = assert.rejects(helper.ensure(), { code: "computer.start_failed" });
  await launched.promise;
  t.mock.timers.runAll();
  await first;
  launched = Promise.withResolvers<void>();
  const second = helper.ensure();
  await launched.promise;
  peers[1]!.hello();
  if (!peers[2]!.socket.destroyed) peers[2]!.hello();
  if (!peers[0]!.socket.destroyed) peers[0]!.hello();
  assert.equal((await second).pid, 2);
  assert.equal(helper.status()?.pid, 2);
  assert.equal(helper.generation, 1);
  assert.equal(peers[0]!.socket.destroyed, true);
  assert.equal(peers[1]!.socket.destroyed, false);
  assert.equal(peers[2]!.socket.destroyed, true);
});

test("a failed helper listen removes its directory and the next start binds a new server", async t => {
  const f = await helperTransport(t), failure = new Error("bind failed");
  let directory = "";
  t.mock.method(net.Server.prototype, "listen", function (this: net.Server, path: string) {
    directory = dirname(path);
    queueMicrotask(() => this.emit("error", failure));
    return this;
  }, { times: 1 });
  await assert.rejects(f.helper.ensure(), error => error === failure);
  assert.equal(existsSync(directory), false);
  const starting = f.helper.ensure();
  await f.connected;
  f.hello();
  assert.equal((await starting).pid, process.pid);
});

test("a helper that cannot be used at all is a helper failure to the round that asked for it, and a plain reason to a page", async t => {
  const helper = new HelperConnection({ appPath: null, platform: { os: "darwin", darwinMajor: 25 } });
  t.after(() => helper.close());
  await assert.rejects(helper.call("snapshot"), { name: "HelperError", code: "computer.missing" });
  assert.notEqual(helper.unsupported()?.name, "HelperError");
});

test("a helper that keeps failing is started a few times a minute for the platform; a start the person asks for is always tried", async t => {
  let launched = 0;
  const helper = new HelperConnection({ appPath: process.execPath, platform: { os: "darwin", darwinMajor: 23 }, launch: () => { launched += 1; }, startTimeoutMs: 5 });
  t.after(() => helper.close());
  for (let at = 0; at < 5; at++) await assert.rejects(helper.ensure({ by_person: true }), { code: "computer.start_failed" });
  for (let at = 0; at < 3; at++) await assert.rejects(helper.ensure(), { code: "computer.start_failed" });
  await assert.rejects(helper.ensure(), { code: "computer.restarting_too_often" });
  assert.equal(launched, 8, "the refused one started nothing");
  await assert.rejects(helper.ensure({ by_person: true }), { code: "computer.start_failed" });
});
