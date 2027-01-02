import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { PTY_MESSAGE_MAX_BYTES, type UiTerminalCommand, type UiTerminalEvent } from "@molis-ai/molis-work-contracts/platform/ui";
import { createPageTerminal, createTerminalConnection } from "@molis-ai/molis-work-app-workbench/terminal";
import { pluginSurfaceClients } from "@molis-ai/molis-work-app-workbench/testing";
import { installTextForTest, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { SHELF_PLUGIN_ID } from "./fixtures/builtin-plugin-uuids.js";
import { shippedPagePack } from "./fixtures/page-text-packs.js";
import { pageText } from "./fixtures/page-text.js";

// PG-053 (specs/archive/repository-anti-corruption/slices/pg053-plugin-terminals.md): the terminal the shell gives a page it draws itself.
// The Shelf and Characters clients that use it have their own tests.

const ROOT = fileURLToPath(new URL("..", import.meta.url));

class FakeSocket {
  static readonly OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: Array<Record<string, unknown>> = [];
  private readonly listeners = new Map<string, Array<(event: { data?: string; code?: number }) => void>>();
  constructor(readonly url: string) { FakeSocket.all.push(this); queueMicrotask(() => this.fire("open", {})); }
  addEventListener(name: string, listener: (event: { data?: string; code?: number }) => void) { this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener]); }
  send(text: string) {
    const message = JSON.parse(text) as Record<string, unknown>;
    this.sent.push(message);
    if (message.type === "auth") { this.readyState = FakeSocket.OPEN; queueMicrotask(() => this.fire("message", { data: JSON.stringify({ type: "ready" }) })); }
  }
  say(message: Record<string, unknown>) { this.fire("message", { data: JSON.stringify(message) }); }
  drop(code = 1006) { this.readyState = 3; this.fire("close", { code }); }
  private fire(name: string, event: { data?: string; code?: number }) { for (const listener of this.listeners.get(name) ?? []) listener(event); }
}

function page(t: TestContext) {
  t.after(installTextForTest({ locale: "zh", packs: [shippedPagePack("workbench", "zh")] }));
  FakeSocket.all = [];
  const install = (key: string, value: unknown) => {
    const before = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    t.after(() => { if (before) Object.defineProperty(globalThis, key, before); else Reflect.deleteProperty(globalThis, key); });
  };
  install("t", uiText);
  install("WebSocket", FakeSocket);
  install("location", { protocol: "http:", host: "127.0.0.1:4207" });
  install("document", { querySelector: () => ({ getAttribute: () => "control-token" }) });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const rendered: Array<{ panelId: string }> = [];
  const terminal = createPageTerminal(async (_element, options) => { rendered.push({ panelId: options.panelId }); return { focus() {}, fit() {}, dispose() {} }; });
  const events: UiTerminalEvent[] = [];
  terminal.listen(event => events.push(event));
  const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
  return { terminal, events, rendered, flush, socket: () => FakeSocket.all.at(-1)! };
}

test("RAC-900 the page terminal opens the shell's /pty channel with the control token and attaches to a panel without starting it", async t => {
  const f = page(t);
  const sent = f.terminal.send({ type: "attach", panelId: "character-run-1", cols: 100, rows: 30 });
  await f.flush(); await sent;
  assert.equal(f.socket().url, "ws://127.0.0.1:4207/pty");
  assert.deepEqual(f.socket().sent, [{ type: "auth", token: "control-token" }, { type: "spawn", panelId: "character-run-1", cols: 100, rows: 30, attachOnly: true }]);
  await f.terminal.mount({} as HTMLElement, { panelId: "character-run-1" });
  assert.deepEqual(f.rendered, [{ panelId: "character-run-1" }], "the renderer draws the screen, and is given the page terminal to write through");
});

test("RAC-900 what the server says about a panel reaches listeners in a page's words; the channel's own ready does not", async t => {
  const f = page(t);
  const sent = f.terminal.send({ type: "attach", panelId: "p1" });
  await f.flush(); await sent;
  const socket = f.socket();
  socket.say({ type: "spawned", panelId: "p1", attached: true, started: false, replay: "hello" });
  socket.say({ type: "data", panelId: "p1", data: "x" });
  socket.say({ type: "exit", panelId: "p1", exitCode: 3, signal: 0 });
  socket.say({ type: "error", message: "boom" });
  assert.deepEqual(f.events, [
    { type: "spawned", panelId: "p1", attached: true, started: false, replay: "hello" },
    { type: "data", panelId: "p1", data: "x" },
    { type: "exit", panelId: "p1", exitCode: 3, signal: 0 },
    { type: "error", message: "boom" },
  ]);
});

test("RAC-901 the page terminal sends attach, write, resize and kill and nothing else: no page can start a process or add fields through it", async t => {
  const f = page(t);
  const sent = f.terminal.send({ type: "attach", panelId: "p1" });
  await f.flush(); await sent;
  const refused = async (command: unknown) => assert.rejects(f.terminal.send(command as UiTerminalCommand), /refused/u);
  await refused({ type: "spawn", panelId: "p1", command: "/bin/sh", cwd: "/" });
  await refused({ type: "auth", token: "x" });
  await refused({ type: "write" });
  await refused(null);
  await f.terminal.send({ type: "write", panelId: "p1", data: "ls\r", cwd: "/etc" } as UiTerminalCommand);
  await f.terminal.send({ type: "resize", panelId: "p1", cols: 90, rows: 20 });
  await f.terminal.send({ type: "kill", panelId: "p1", signal: 9 } as UiTerminalCommand);
  assert.deepEqual(f.socket().sent.slice(2), [
    { type: "write", panelId: "p1", data: "ls\r" }, { type: "resize", panelId: "p1", cols: 90, rows: 20 }, { type: "kill", panelId: "p1" },
  ]);
});

test("decision 91: a long terminal paste is sent in byte-bounded messages ahead of the next keystroke", async t => {
  const f = page(t), panelId = "长终端";
  const paste = "\0\t🙂\r\n\\\"".repeat(120_000) + " 末尾 ";
  assert.ok(Buffer.byteLength(JSON.stringify(paste)) > PTY_MESSAGE_MAX_BYTES);
  await Promise.all([f.terminal.send({ type: "write", panelId, data: paste }), f.terminal.send({ type: "write", panelId, data: "\r" })]);
  const writes = f.socket().sent.filter(message => message.type === "write");
  const chunks = writes.slice(0, -1);
  assert.ok(chunks.length > 1 && chunks.every(chunk => chunk.panelId === panelId && Buffer.byteLength(JSON.stringify(chunk)) <= PTY_MESSAGE_MAX_BYTES));
  assert.deepEqual(Buffer.concat(chunks.map(chunk => Buffer.from(String(chunk.data)))), Buffer.from(paste), "UTF-8 survives each message boundary");
  assert.equal(writes.at(-1)?.data, "\r");
  f.socket().drop(1009);
  const refused = f.events.at(-1);
  assert.equal(refused?.type, "error");
  assert.equal(refused?.type === "error" && refused.message.replace(/\D/gu, ""), String(PTY_MESSAGE_MAX_BYTES));
});

test("RAC-900 a dropped channel is reported and, once back, the panels the page had attached are attached again without being started", async t => {
  const f = page(t);
  const sent = f.terminal.send({ type: "attach", panelId: "p1", cols: 80, rows: 24 });
  await f.flush(); await sent;
  await f.terminal.send({ type: "attach", panelId: "p2" });
  await f.terminal.send({ type: "kill", panelId: "p2" });
  f.socket().drop();
  assert.deepEqual(f.events, [{ type: "disconnected" }]);
  t.mock.timers.tick(400);
  await f.flush();
  assert.equal(FakeSocket.all.length, 2);
  assert.deepEqual(f.socket().sent, [{ type: "auth", token: "control-token" }, { type: "spawn", panelId: "p1", cols: 80, rows: 24, attachOnly: true }],
    "p2 was stopped and is not attached again");
});

test("RAC-2566 the workbench's terminal client only attaches: no spawn carries a program, folder or environment", async t => {
  const f = page(t);
  const sent = f.terminal.send({ type: "attach", panelId: "p1", cols: 80, rows: 24, command: "/bin/sh", args: ["-c", "id"], cwd: "/", env: { PATH: "/tmp" } } as UiTerminalCommand);
  await f.flush(); await sent;
  assert.deepEqual(f.socket().sent.filter(message => message.type === "spawn"), [{ type: "spawn", panelId: "p1", cols: 80, rows: 24, attachOnly: true }]);
});

test("RAC-902 Shelf exports no terminal client", () => {
  assert.equal(JSON.parse(readFileSync(join(ROOT, "modules/shelf", "package.json"), "utf8")).exports["./terminal-client"], undefined, "no workbench imports a Shelf terminal");
});

const bundleBrowserEntry = (entry: string) => buildSync({
  entryPoints: [join(ROOT, entry)],
  bundle: true,
  write: false,
  metafile: true,
  format: "iife",
  platform: "browser",
  target: "es2022",
  loader: { ".css": "text" },
  logLevel: "silent",
});

test("RAC-715 the platform's terminal entry takes in no plugin package", () => {
  const { metafile } = bundleBrowserEntry("apps/workbench/src/terminal-client.ts");
  const taken = Object.keys(metafile.inputs).filter(path => /(^|\/)plugins\/native\/|molis-work-plugin-/u.test(path));
  assert.deepEqual(taken, [], "a plugin's client code is the plugin's own bundle");
});

test("RAC-716 Shelf has its own bundle with no terminal well", () => {
  const shelf = pluginSurfaceClients().find(entry => entry.id === SHELF_PLUGIN_ID);
  assert.ok(shelf);
  assert.equal(shelf.bundle, SHELF_PLUGIN_ID);
  const own = bundleBrowserEntry("modules/shelf/src/surface/browser/factory.ts").outputFiles[0]!.text;
  assert.doesNotMatch(own, /data-shelf-tty|molisWorkShelfTui|molisWorkPty/);
});

// The channel under the page terminal (`createTerminalConnection`): one authentication, a shared connect, and reconnecting after a close.
function installConnectionGlobals(t: TestContext, values: Record<string, unknown>) {
  for (const [key, value] of Object.entries(values)) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    t.after(() => {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
}

class BrowserSocket extends EventTarget {
  static OPEN = 1;
  static instances: BrowserSocket[] = [];
  readyState = 0;
  readonly sent: unknown[] = [];
  constructor(readonly url: string) { super(); BrowserSocket.instances.push(this); }
  onSend?: (message: Record<string, unknown>) => void;
  send(text: string) { const message = JSON.parse(text); this.sent.push(message); this.onSend?.(message); }
  open() { this.readyState = 1; this.dispatchEvent(new Event("open")); }
  message(data: unknown) { this.dispatchEvent(Object.assign(new Event("message"), { data: JSON.stringify(data) })); }
  close() { this.readyState = 3; this.dispatchEvent(new Event("close")); }
}

test("Terminal channel authenticates once, shares in-flight connect, routes data, and reconnects after close", async (t) => {
  BrowserSocket.instances = [];
  installConnectionGlobals(t, { WebSocket: BrowserSocket });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const messages: unknown[] = [];
  const disconnected: string[] = [];
  let reconnects = 0;
  const connection = createTerminalConnection({
    controlToken: () => "control-token", url: () => "ws://localhost/pty", text: pageText("zh"),
    onMessage: (m) => messages.push(m), onDisconnected: (e) => disconnected.push(e.message),
    reconnect: async () => { reconnects += 1; },
  });
  const pending = connection.connect();
  assert.equal(connection.connect(), pending);
  assert.equal(BrowserSocket.instances.length, 1);
  const ws = BrowserSocket.instances[0]!;
  ws.open();
  assert.deepEqual(ws.sent, [{ type: "auth", token: "control-token" }]);
  ws.message({ type: "ready" });
  await pending;
  await connection.send({ type: "write", panelId: "panel-a", data: "hello" });
  assert.deepEqual(ws.sent.at(-1), { type: "write", panelId: "panel-a", data: "hello" });
  ws.message({ type: "data", panelId: "panel-a", data: "output" });
  assert.deepEqual(messages, [{ type: "data", panelId: "panel-a", data: "output" }]);
  ws.close();
  assert.deepEqual(disconnected, ["终端连接已断开"]);
  t.mock.timers.tick(399);
  assert.equal(reconnects, 0);
  t.mock.timers.tick(1);
  assert.equal(reconnects, 1);
  connection.scheduleReconnect();
  connection.stop();
  t.mock.timers.tick(8_000);
  assert.equal(reconnects, 1);
});

test("Closed authentication handshake rejects pending connect and allows a fresh connection", async (t) => {
  BrowserSocket.instances = [];
  installConnectionGlobals(t, { WebSocket: BrowserSocket });
  const connection = createTerminalConnection({
    controlToken: () => "token", url: () => "ws://localhost/pty", text: pageText("zh"),
    onMessage() {}, onDisconnected() {}, reconnect: async () => {},
  });
  const first = connection.connect();
  BrowserSocket.instances[0]!.close();
  await assert.rejects(first, /终端连接已断开/);
  const next = connection.connect();
  assert.equal(BrowserSocket.instances.length, 2);
  BrowserSocket.instances[1]!.open();
  BrowserSocket.instances[1]!.message({ type: "ready" });
  await next;
  connection.stop();
});
