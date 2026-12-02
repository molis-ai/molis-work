import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createTerminalConnection, createTerminalPanels, type PanelRecord, type TerminalPanelsOptions } from "@molis-ai/molis-work-app-workbench/terminal";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pagePack, pageText } from "./fixtures/page-text.js";

function installGlobals(t: TestContext, values: Record<string, unknown>) {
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
  installGlobals(t, { WebSocket: BrowserSocket });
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
  installGlobals(t, { WebSocket: BrowserSocket });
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

/** A terminal as the platform lists it (`work_terminals.list`, PEQ-17). */
function listedPanel(subjectId: string, running = true) {
  return { key: `key-${subjectId}`, panel_id: `panel-${subjectId}`, title: "Terminal", runtime: "command", program: { command: "cat", args: [] },
    running, created_at: "2026-10-31T00:00:00.000Z" };
}

function panelsFixture(t: TestContext) {
  t.after(installTextForTest({ locale: "zh", packs: [pagePack("workbench", "zh")] }));
  BrowserSocket.instances = [];
  const state = { plugin: "a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9", kind: "sample_note", id: "note-a", readOnly: false };
  const sessions = new Map<string, { hasOutput: boolean; recentOutput: string; lastOutputAt: number;
    term: { write(text: string): void; reset(): void; focus(): void };
    fit: { fit(): void; proposeDimensions(): { cols: number; rows: number } } }>();
  const written: string[] = [];
  let resets = 0;
  const requests: Array<{ url: string; method: string; body?: string }> = [];
  const screen = {
    get: (id: string) => sessions.get(id), has: (id: string) => sessions.has(id),
    ensure: (id: string) => {
      if (!sessions.has(id)) sessions.set(id, { hasOutput: false, recentOutput: "", lastOutputAt: 0,
        term: { write: (text) => written.push(text), reset: () => { resets += 1; }, focus() {} },
        fit: { fit() {}, proposeDimensions: () => ({ cols: 100, rows: 30 }) } });
      return sessions.get(id)!;
    },
    remove: (id: string) => sessions.delete(id),
  };
  const io = {
    respond: async (_url: string, _init: RequestInit): Promise<Response> => Response.json({ panels: [] }),
  };
  installGlobals(t, {
    WebSocket: BrowserSocket,
    location: { protocol: "http:", host: "localhost" },
    requestAnimationFrame: (callback: () => void) => { callback(); return 1; },
  });
  // The page's request helper (packages/ui-host): GET without a body, POST with one; a refusal throws, `as: "response"` hands back the answer.
  const request: TerminalPanelsOptions["request"] = async <T,>(url: string, init: Parameters<TerminalPanelsOptions["request"]>[1] = {}) => {
    const method = init.method ?? (init.body === undefined ? "GET" : "POST");
    requests.push({ url, method, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
    const response = await io.respond(url, { method });
    if (init.as === "response") return response as T;
    const body = await response.json() as { error?: string } | null;
    if (!response.ok) throw Object.assign(new Error(body?.error ?? init.fallback ?? "failed"), { status: response.status });
    return body as T;
  };
  const shown: Array<string | null> = [];
  const statuses: Array<{ text: string; kind: unknown }> = [];
  const options: TerminalPanelsOptions = {
    screens: screen as unknown as TerminalPanelsOptions["screens"],
    subject: () => ({ plugin_id: state.plugin, subject_kind: state.kind, subject_id: state.id }),
    readOnly: () => state.readOnly, readOnlyMessage: () => "subject read-only",
    canControlPanel: (panel): panel is PanelRecord => Boolean(
      panel && !state.readOnly && panel.plugin_id === state.plugin && panel.subject_kind === state.kind && panel.subject_id === state.id,
    ),
    text: pageText("zh"), errorText: (error) => String(error), route: (path) => "/projects/project-a" + path,
    request,
    controlToken: () => "token", setStatus(text, kind) { statuses.push({ text, kind }); }, setMenuOpen() {}, renderTabs() {},
    showTerminal: (id) => shown.push(id),
  };
  return { controller: createTerminalPanels(options), io, state, requests, sessions, shown, written, statuses, resets: () => resets };
}

test("Switching subjects invalidates an in-flight panel response without adopting the old object's terminals", async (t) => {
  const f = panelsFixture(t);
  let finishOld!: (response: Response) => void;
  f.io.respond = async (url) => url.includes("/sample_note/note-a")
    ? new Promise<Response>((resolve) => { finishOld = resolve; })
    : Response.json({ panels: [listedPanel("note-b", false)] });
  const oldLoad = f.controller.loadPanels();
  f.state.id = "note-b";
  f.controller.resetSubject();
  assert.deepEqual(f.controller.panels, []);
  assert.equal(f.controller.activeId, null);
  await f.controller.loadPanels();
  finishOld(Response.json({ panels: [listedPanel("note-a", false)] }));
  await oldLoad;
  assert.deepEqual(f.controller.panels.map((p) => p.subject_id), ["note-b"]);
  assert.equal(f.controller.activeId, "panel-note-b");
  assert.equal(f.shown.at(-1), "panel-note-b");
  assert.equal(BrowserSocket.instances.length, 0);
});

test("RAC-2566 PEQ-17 Panel loading attaches without starting; reopen asks /api/work-terminals to start the same key with its program, then only attaches", async (t) => {
  const f = panelsFixture(t);
  const panel = listedPanel("note-a");
  // The Host's process: gone when listed, started by platform work-terminal open; the channel only ever attaches.
  let running = false;
  f.io.respond = async (_url, init) => {
    if (init.method === "POST") { running = true; return Response.json({ panel_id: panel.panel_id, key: panel.key, started: true }); }
    return Response.json({ panels: [panel] });
  };
  const connected = f.controller.connect();
  const ws = BrowserSocket.instances[0]!;
  ws.open(); ws.message({ type: "ready" }); await connected;
  ws.onSend = (message) => {
    if (message.type === "spawn") ws.message({ type: "spawned", panelId: message.panelId, attached: running, started: false });
  };
  await f.controller.loadPanels();
  const attach = ws.sent.find((m) => (m as { type: string }).type === "spawn") as Record<string, unknown>;
  assert.deepEqual(attach, { type: "spawn", panelId: panel.panel_id, attachOnly: true, cols: 100, rows: 30 });
  assert.equal(f.controller.isAlive(panel.panel_id), false);
  assert.equal(f.controller.panels[0]?.status, "exited");
  assert.equal(f.requests.filter((r) => r.method === "POST").length, 0, "nothing is told the process ended");
  await f.controller.reopenPanel();
  const opened = f.requests.find((r) => r.method === "POST")!;
  assert.equal(opened.url, "/projects/project-a/api/work-terminals/a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9/sample_note/note-a");
  assert.deepEqual(JSON.parse(opened.body!), { key: panel.key, command: "cat", args: [] });
  const reopen = ws.sent.at(-1) as Record<string, unknown>;
  assert.equal(reopen.attachOnly, true);
  assert.equal(reopen.panelId, panel.panel_id);
  assert.equal(f.controller.isAlive(panel.panel_id), true);
  assert.equal(f.controller.panels[0]?.status, "open");
  assert.equal(f.resets(), 1);
  f.state.readOnly = true;
  const previousRequestCount = f.requests.length;
  await f.controller.reopenPanel();
  assert.equal(f.requests.length, previousRequestCount);
  f.controller.stop();
});

test("Channel reconnect reattaches the live process and restores replay without relaunching it", async (t) => {
  const f = panelsFixture(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const panel = listedPanel("note-a");
  f.io.respond = async () => Response.json({ panels: [panel] });
  const connected = f.controller.connect();
  const first = BrowserSocket.instances[0]!;
  first.open(); first.message({ type: "ready" }); await connected;
  first.onSend = (message) => {
    if (message.type === "spawn") first.message({ type: "spawned", panelId: panel.panel_id, attached: true, replay: "initial output" });
  };
  await f.controller.loadPanels();
  assert.equal(f.controller.isAlive(panel.panel_id), true);
  first.close();
  t.mock.timers.tick(400);
  const second = BrowserSocket.instances[1]!;
  let restored!: () => void;
  const restore = new Promise<void>((resolve) => { restored = resolve; });
  second.onSend = (message) => {
    if (message.type === "spawn") {
      assert.equal(message.attachOnly, true);
      assert.equal(message.panelId, panel.panel_id);
      second.message({ type: "spawned", panelId: panel.panel_id, attached: true, replay: "restored output" });
      restored();
    }
  };
  second.open(); second.message({ type: "ready" });
  await restore;
  // The spawn handler resolves the in-flight request before its continuation applies replay.
  await Promise.resolve(); await Promise.resolve();
  assert.equal(f.resets(), 1);
  assert.equal(f.written.at(-1), "restored output");
  assert.equal(f.controller.isAlive(panel.panel_id), true);
  assert.equal(f.requests.filter((r) => r.method === "POST").length, 0);
  f.controller.stop();
});

test("D0267 a failed panel refresh preserves the visible panels and reports the current failure", async t => {
  const f = panelsFixture(t);
  f.io.respond = async () => Response.json({ panels: [listedPanel("note-a", false)] });
  await f.controller.loadPanels();
  const previous = f.controller.panels;
  f.io.respond = async () => { throw Error("refresh refused"); };
  await f.controller.loadPanels();
  assert.deepEqual(f.controller.panels, previous);
  assert.match(f.statuses.at(-1)!.text, /refresh refused/); assert.equal(f.statuses.at(-1)!.kind, "error");
  let reject!: (reason: Error) => void;
  f.io.respond = () => new Promise((_resolve, no) => { reject = no; });
  const old = f.controller.loadPanels();
  f.state.id = "note-b"; f.controller.resetSubject(); f.statuses.length = 0;
  reject(Error("old failure")); await old;
  assert.deepEqual(f.statuses, [], "old failures cannot overwrite the next subject's status");
});
