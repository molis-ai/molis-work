import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { WebSocket, WebSocketServer } from "ws";

import { attachMolisWorkBrowserSocket } from "@molis-ai/molis-work-app-local-host/testing";
import { BrowserHost } from "@molis-ai/molis-work-service-browser";
import { readErrorWord } from "@molis-ai/molis-work-host-base";
import { BROWSER_SOCKET_PATH, type BrowserClientMessage, type BrowserServerMessage } from "@molis-ai/molis-work-contracts/services/browser";
import { listenerAttachments } from "./fixtures/web-core-attachments.js";

/*
 * BL-browser-socket-close-pending-bind: the side panel's browser socket binds its page (watch, attach) only after the
 * project check. When the panel closes while that check is still running, the binding that finishes afterwards must not
 * hang a listener on the page. The check is a promise the test completes by hand, after the server has handled the close.
 */

const TOKEN = "browser-socket-close-pending-bind-token";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

type BrowserPage = ReturnType<BrowserHost["page"]>;
type BrowserListener = Parameters<BrowserPage["watch"]>[0];

/** What the socket hung on one project's page, in order. */
interface Recorded { readonly listeners: Set<BrowserListener>; readonly calls: string[] }

interface Harness {
  readonly host: BrowserHost;
  readonly pages: Map<string, Recorded>;
  readonly checks: Map<string, ReturnType<typeof deferred<boolean>>>;
  readonly checked: (projectId: string) => Promise<void>;
  /** Resolves once the server-side socket of the next connection has emitted `close` (its close handler has run). */
  readonly serverClosed: () => Promise<void>;
  readonly connect: () => Promise<{ ws: WebSocket; messages: BrowserServerMessage[] }>;
}

async function harness(
  t: TestContext,
  immediate: Record<string, boolean> = {},
): Promise<Harness> {
  // A real host and real pages that never start Chrome: binding is recorded instead of reaching a browser.
  const home = await mkdtemp(join(tmpdir(), "browser-socket-close-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const host = new BrowserHost({ homeDirectory: home, locate: () => null });
  const pages = new Map<string, Recorded>();
  const record = (projectId: string) => { let found = pages.get(projectId); if (!found) pages.set(projectId, found = { listeners: new Set(), calls: [] }); return found; };
  const hang = (projectId: string, kind: string) => (listener: BrowserListener) => {
    const page = record(projectId); page.calls.push(kind); page.listeners.add(listener);
    return () => { page.calls.push("detach"); page.listeners.delete(listener); };
  };
  // Each page the socket asks for records its bindings; pages the socket never asks for are never created.
  const create = host.page.bind(host);
  t.mock.method(host, "page", (projectId: string) => {
    const known = host.existingPage(projectId);
    if (known) return known;
    const page = create(projectId);
    t.mock.method(page, "watch", hang(projectId, "watch"));
    t.mock.method(page, "attach", hang(projectId, "attach"));
    t.mock.method(page, "setVisible", (_listener: BrowserListener, visible: boolean) => { record(projectId).calls.push(`visible:${visible}`); });
    return page;
  });
  const checks = new Map<string, ReturnType<typeof deferred<boolean>>>();
  const asked = new Map<string, ReturnType<typeof deferred<void>>>();
  const askedFor = (projectId: string) => { let found = asked.get(projectId); if (!found) asked.set(projectId, found = deferred<void>()); return found; };
  const projectExists = (projectId: string) => {
    askedFor(projectId).resolve();
    if (projectId in immediate) return immediate[projectId]!;
    const check = deferred<boolean>(); checks.set(projectId, check); return check.promise;
  };
  // The server-side socket is the module's own: watch its `close` from the `connection` it emits.
  let closed = deferred<void>();
  const emit = WebSocketServer.prototype.emit;
  let sawConnection = false;
  t.mock.method(WebSocketServer.prototype, "emit", function (this: WebSocketServer, event: string | symbol, ...rest: unknown[]) {
    if (event === "connection") { sawConnection = true; const current = closed; (rest[0] as WebSocket).once("close", () => current.resolve()); }
    return emit.call(this, event, ...rest);
  });
  const server: Server = createServer((_request, response) => { response.writeHead(404); response.end(); });
  attachMolisWorkBrowserSocket(listenerAttachments(server), TOKEN, () => host, { projectExists });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  // Upgraded sockets are no longer the HTTP server's connections: end the clients first, or `close` waits on them.
  const clients = new Set<WebSocket>();
  t.after(() => new Promise<void>(resolve => { for (const client of clients) client.terminate(); server.closeAllConnections(); server.close(() => resolve()); }));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  return {
    host, pages, checks,
    checked: projectId => askedFor(projectId).promise,
    serverClosed: async () => { assert.ok(sawConnection, "the browser socket's server connection was observed"); await closed.promise; closed = deferred<void>(); },
    connect: async () => {
      const ws = new WebSocket(origin.replace(/^http/u, "ws") + BROWSER_SOCKET_PATH, { headers: { Origin: origin } });
      const messages: BrowserServerMessage[] = [];
      ws.on("message", (raw, binary) => { if (!binary) messages.push(JSON.parse(String(raw)) as BrowserServerMessage); });
      await new Promise<void>((resolve, reject) => { ws.once("open", () => resolve()); ws.once("error", reject); });
      ws.send(JSON.stringify({ type: "auth", token: TOKEN } satisfies BrowserClientMessage));
      await until(() => messages.some(message => message.type === "ready"), "the socket to accept the control token");
      clients.add(ws);
      return { ws, messages };
    },
  };
}

async function until(done: () => boolean, what: string, ms = 5_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

const sendTo = (ws: WebSocket, message: BrowserClientMessage) => ws.send(JSON.stringify(message));
const closeAndWait = async (h: Harness, ws: WebSocket) => { const server = h.serverClosed(); ws.close(); await server; };
const settle = () => new Promise(resolve => setImmediate(resolve));

test("BL-browser-socket-close-pending-bind: a watch whose project check finishes after the panel closed hangs no listener", async t => {
  const h = await harness(t);
  const { ws } = await h.connect();
  sendTo(ws, { type: "watch", project_id: "p1" });
  sendTo(ws, { type: "visible", visible: true });
  await h.checked("p1");
  await closeAndWait(h, ws);
  h.checks.get("p1")!.resolve(true);
  await settle(); await settle();
  assert.deepEqual(h.pages.get("p1")?.calls ?? [], [], "the late watch binding hangs nothing and the queued message finds no page");
  assert.equal(h.pages.get("p1")?.listeners.size ?? 0, 0);
});

test("BL-browser-socket-close-pending-bind: closing releases the listener already held, and a later attach finishing after it hangs none", async t => {
  const h = await harness(t, { held: true });
  const { ws } = await h.connect();
  sendTo(ws, { type: "attach", project_id: "held", viewport: { width: 800, height: 600 } } as BrowserClientMessage);
  await until(() => h.pages.get("held")?.listeners.size === 1, "the first page to be attached");
  sendTo(ws, { type: "attach", project_id: "late", viewport: { width: 800, height: 600 } } as BrowserClientMessage);
  await h.checked("late");
  await closeAndWait(h, ws);
  assert.deepEqual(h.pages.get("held")!.calls, ["attach", "detach"], "the listener held when the panel closed is released");
  h.checks.get("late")!.resolve(true);
  await settle(); await settle();
  assert.equal(h.pages.get("late"), undefined, "the late attach never reaches the page");
  assert.equal(h.host.existingPage("late"), undefined);
  assert.equal(h.pages.get("held")!.listeners.size, 0);
});

test("BL-browser-socket-close-pending-bind: an open panel still binds after the check, in order, receives messages, and releases on close", async t => {
  const h = await harness(t);
  const { ws, messages } = await h.connect();
  sendTo(ws, { type: "watch", project_id: "p1" });
  sendTo(ws, { type: "visible", visible: true });
  await h.checked("p1");
  h.checks.get("p1")!.resolve(true);
  await until(() => h.pages.get("p1")?.calls.length === 2, "the binding and the queued message");
  const page = h.pages.get("p1")!;
  assert.deepEqual(page.calls, ["watch", "visible:true"], "the message sent behind the binding waits for it");
  const [listener] = page.listeners;
  listener!.state(h.host.page("p1").snapshot());
  await until(() => messages.some(message => message.type === "state"), "the page's state to reach the live panel");
  await closeAndWait(h, ws);
  assert.deepEqual(page.calls, ["watch", "visible:true", "detach"]);
  assert.equal(page.listeners.size, 0);
});

test("BL-browser-socket-close-pending-bind: a refused project check still answers with an error and binds nothing", async t => {
  const h = await harness(t, { missing: false });
  const { ws, messages } = await h.connect();
  sendTo(ws, { type: "watch", project_id: "missing" });
  sendTo(ws, { type: "visible", visible: true });
  await until(() => messages.some(message => message.type === "error"), "the refusal");
  assert.deepEqual(messages.filter(message => message.type === "error"), [{ type: "error", code: "browser.project_missing", text_key: "common.error.not-found", message: readErrorWord("common.error.not-found", "zh") }]);
  await settle();
  assert.equal(h.pages.get("missing"), undefined, "a refused binding drops what follows (S-04)");
  assert.equal(h.host.existingPage("missing"), undefined);
});

test("P1-F1: closing while a queued attach(late) and navigate/takeover are pending clears page and never touches the old held page", async t => {
  const h = await harness(t, { held: true });
  const { ws } = await h.connect();
  sendTo(ws, { type: "attach", project_id: "held", viewport: { width: 800, height: 600 } } as BrowserClientMessage);
  await until(() => h.pages.get("held")?.listeners.size === 1, "the first page to be attached");

  const heldPage = h.host.existingPage("held")!;
  t.mock.method(heldPage, "navigate", async (input: string) => {
    h.pages.get("held")!.calls.push(`navigate:${input}`);
  });
  t.mock.method(heldPage, "setControl", (control: { mode: string }) => {
    h.pages.get("held")!.calls.push(`control:${control.mode}`);
  });

  sendTo(ws, { type: "attach", project_id: "late", viewport: { width: 800, height: 600 } } as BrowserClientMessage);
  sendTo(ws, { type: "navigate", input: "https://example.com" });
  sendTo(ws, { type: "takeover" });
  await h.checked("late");
  await closeAndWait(h, ws);
  h.checks.get("late")!.resolve(true);
  await settle();
  await settle();
  assert.deepEqual(h.pages.get("held")!.calls, ["attach", "detach"], "old held page is never navigated or taken over after close");
  assert.equal(h.pages.get("late"), undefined);
  assert.equal(h.host.existingPage("late"), undefined);
});

test("the person taking the page over makes the AI yield at once, and handing it back leaves it free for the AI that waits for it", async t => {
  const h = await harness(t, { held: true });
  const { ws } = await h.connect();
  sendTo(ws, { type: "attach", project_id: "held", viewport: { width: 800, height: 600 } } as BrowserClientMessage);
  await until(() => h.pages.get("held")?.listeners.size === 1, "the page to attach");
  const page = h.host.existingPage("held")!, modes: string[] = [];
  t.mock.method(page, "navigate", async () => { modes.push(page.controlMode); });
  page.setControl({ mode: "assistant", work_id: "session-1", activity: null });
  sendTo(ws, { type: "handback" });
  sendTo(ws, { type: "navigate", input: "https://example.com" });
  await until(() => modes.length === 1, "the person's own navigation");
  assert.deepEqual(modes, ["taken-over"], "the AI yielded before the person's step ran, and there was nothing to hand back before");
  sendTo(ws, { type: "handback" });
  await until(() => page.controlMode === "person", "the page to be handed back");
  assert.equal(page.personAt, 0, "what the person did before handing it back is no reason to wait any longer");
});

test("Decision 138: the click or key that takes the page from the AI is not the page's to hear; the one after it is, and scrolling takes nothing", async t => {
  const h = await harness(t, { held: true });
  const { ws } = await h.connect();
  sendTo(ws, { type: "attach", project_id: "held", viewport: { width: 800, height: 600 } } as BrowserClientMessage);
  await until(() => h.pages.get("held")?.listeners.size === 1, "the page to attach");
  const page = h.host.existingPage("held")!, heard: string[] = [];
  t.mock.method(page, "input", async (message: BrowserClientMessage) => { heard.push("event" in message ? `${message.type}:${message.event}` : message.type); });
  const mouse = (event: "down" | "up" | "move" | "wheel") => sendTo(ws, { type: "mouse", event, x: 5, y: 5, button: "left", buttons: 0, click_count: 1, modifiers: 0 });
  const key = (event: "down" | "up") => sendTo(ws, { type: "key", event, key: "a", code: "KeyA", key_code: 65, text: "a", modifiers: 0 });
  const using = () => page.setControl({ mode: "assistant", work_id: "session-1", activity: null });
  using();
  mouse("move"); mouse("wheel");
  await until(() => heard.length === 1, "the scrolling");
  assert.deepEqual([heard.splice(0), page.controlMode], [["mouse:wheel"], "assistant"]);
  mouse("down"); mouse("up"); mouse("down"); mouse("up");
  await until(() => heard.length === 2, "the second click");
  assert.deepEqual([heard.splice(0), page.controlMode], [["mouse:down", "mouse:up"], "taken-over"]);
  using();
  key("down"); key("up"); key("down"); key("up");
  await until(() => heard.length === 2, "the second key");
  assert.deepEqual(heard.splice(0), ["key:down", "key:up"]);
  // An input method sends no key: its first word of what it holds takes the page, and all that follows is written.
  using();
  for (const message of [{ type: "compose", text: "n" }, { type: "compose", text: "ni" }, { type: "compose", text: "" }, { type: "text", text: "你" }] as const) sendTo(ws, message);
  await until(() => heard.length === 3, "what was written");
  assert.deepEqual([heard.splice(0), page.controlMode], [["compose", "compose", "text"], "taken-over"]);
  // What a key pastes is still that key's.
  using();
  key("down"); sendTo(ws, { type: "text", text: "pasted" }); key("up"); sendTo(ws, { type: "text", text: "after" });
  await until(() => heard.length === 1, "what came after the key");
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(heard, ["text"]);
});

// BL-side-browser-socket-drops-last-frame: frames that come while two are still being written are not lost wholesale.
// The newest is held and sent once the channel frees, so the panel ends on the page's last picture. Three frames handed
// over in one turn always find two in flight: the socket's write callbacks run only after this turn.
test("BL-side-browser-socket-drops-last-frame: the last frame still arrives when the channel is backed up", async t => {
  const h = await harness(t, { p1: true });
  const { ws } = await h.connect();
  const frames: string[] = [];
  ws.on("message", (raw, binary) => { if (binary) frames.push(String(raw)); });
  sendTo(ws, { type: "watch", project_id: "p1" });
  await until(() => h.pages.get("p1")?.listeners.size === 1, "the page to be watched");
  const [listener] = h.pages.get("p1")!.listeners;
  for (const name of ["first", "second", "dropped", "last"]) listener!.frame(Buffer.from(name));
  await until(() => frames.at(-1) === "last", "the last frame to reach the panel");
  assert.deepEqual(frames, ["first", "second", "last"], "only the newest held frame is sent; older held frames are replaced");
});

test("Decision 138: the panel binds the page of the conversation it names, or the person's own, and a name that is no conversation's binds nothing", async t => {
  const h = await harness(t, { p1: true });
  // The harness records by project; which page of the project was asked for is seen on the host.
  const asked: Array<string | null> = [], page = h.host.page.bind(h.host);
  t.mock.method(h.host, "page", (projectId: string, conversation: string | null = null) => { asked.push(conversation); return page(projectId, conversation); });
  const viewport = { width: 800, height: 600, dpr: 1 };
  const { ws, messages } = await h.connect();
  sendTo(ws, { type: "watch", project_id: "p1" });
  sendTo(ws, { type: "attach", project_id: "p1", conversation_id: "session_1", viewport });
  await until(() => asked.length === 2, "both bindings");
  sendTo(ws, { type: "attach", project_id: "p1", conversation_id: "../other project", viewport });
  await until(() => messages.some(message => message.type === "error"), "the refusal");
  assert.deepEqual(asked, [null, "session_1"]);
});

test("turning to another page says from where on it is that page's, and the project's pages are told by the names of their conversations", async t => {
  const home = await mkdtemp(join(tmpdir(), "browser-socket-pages-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const host = new BrowserHost({ homeDirectory: home, locate: () => null });
  const server: Server = createServer((_request, response) => { response.writeHead(404); response.end(); });
  const names = new Map([["first", { session_id: "later", title: "报名页", plugin_id: "coding" }]]);
  attachMolisWorkBrowserSocket(listenerAttachments(server), TOKEN, () => host, { projectExists: () => true, conversations: async (project, conversation) => {
    assert.equal(project, "p1");
    if (conversation === "broken") throw new Error("the record cannot be read");
    return names.get(conversation) ?? null;
  } });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`, ws = new WebSocket(origin.replace(/^http/u, "ws") + BROWSER_SOCKET_PATH, { headers: { Origin: origin } });
  t.after(() => new Promise<void>(resolve => { ws.terminate(); server.closeAllConnections(); server.close(() => resolve()); }));
  const messages: BrowserServerMessage[] = [];
  ws.on("message", raw => { messages.push(JSON.parse(String(raw)) as BrowserServerMessage); });
  await new Promise<void>((resolve, reject) => { ws.once("open", () => resolve()); ws.once("error", reject); });
  sendTo(ws, { type: "auth", token: TOKEN });
  sendTo(ws, { type: "watch", project_id: "p1", view: 1 });
  sendTo(ws, { type: "watch", project_id: "p1", conversation_id: "first", view: 2 });
  const listed = () => messages.findLast(message => message.type === "pages")?.pages;
  await until(() => messages.filter(message => message.type === "state").length === 2 && listed() !== undefined, "both pages and the list");
  assert.deepEqual(messages.flatMap((message): Array<number | string | null> => message.type === "shown" ? [message.view] : message.type === "state" ? [message.state.conversation_id] : []), [1, null, 2, "first"],
    "nothing of a page comes before the word that it is on");
  assert.deepEqual(listed(), [], "a page nobody has been anywhere on is not one to choose");
  const held = ["first", "broken", "unknown"].map(conversation => host.page("p1", conversation).hold());
  host.page("p2", "elsewhere").hold();
  host.pagesChanged("p1");
  await until(() => listed()?.length === 3, "the pages in use");
  const told = Object.fromEntries(listed()!.map(({ conversation_id, session_id, conversation_title, plugin_id, control }) => [conversation_id, { session_id, conversation_title, plugin_id, control }]));
  assert.deepEqual(told, {
    first: { session_id: "later", conversation_title: "报名页", plugin_id: "coding", control: "person" },
    broken: { session_id: undefined, conversation_title: "", plugin_id: undefined, control: "person" },
    unknown: { session_id: undefined, conversation_title: "", plugin_id: undefined, control: "person" },
  });
  for (const leave of held) leave();
  host.pagesChanged("p1");
  await until(() => listed()?.length === 0, "the list without them");
});
