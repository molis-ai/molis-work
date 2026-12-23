import { once } from "node:events";
import type { ChildProcess } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { connect, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { HelperConnection } from "@molis-ai/molis-work-service-computer";
import { BrowserHost } from "@molis-ai/molis-work-service-browser";
import { CdpConnection } from "../../horizontal/browser/dist/cdp.js";

const latch = () => { let release!: () => void; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; };

/** Real Unix transport; the peer speaks the native helper protocol but never posts OS input. */
export async function helperTransport(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "surface-helper-fence-"));
  const app = join(home, "fixture.app"); await writeFile(app, "protocol fixture");
  const connected = latch(), frames: Array<{ id: number; op: string; params: Record<string, unknown> }> = [];
  let peer: Socket | undefined, hello: (() => void) | undefined;
  let nextConnected = latch();
  let resultFor: ((op: string, params: Record<string, unknown>) => unknown) | undefined;
  let hold: { op: string; reached: ReturnType<typeof latch>; respond?: (result?: unknown, error?: { code: string; message: string; partial?: boolean }) => void } | undefined;
  const helper = new HelperConnection({ appPath: app, platform: { os: "darwin", darwinMajor: 23 }, requestTimeoutMs: 1_357_911,
    launch: (_app, args) => {
      const socket = connect(args[args.indexOf("--socket") + 1]!); peer = socket;
      let buffer = "";
      socket.on("data", data => {
        buffer += data.toString();
        for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
          const frame = JSON.parse(buffer.slice(0, at)) as (typeof frames)[number]; buffer = buffer.slice(at + 1);
          frames.push(frame);
          const respond = (result?: unknown, error?: { code: string; message: string; partial?: boolean }) => socket.write(JSON.stringify({ id: frame.id,
            ...(error ? { ok: false, error } : { ok: true, result: result ?? resultFor?.(frame.op, frame.params) ?? { accepted: true } }) }) + "\n");
          if (hold?.op === frame.op) { const captured = hold; hold = undefined; captured.respond = respond; captured.reached.release(); } else respond();
        }
      });
      socket.once("connect", () => {
        hello = () => socket.write(JSON.stringify({ event: "hello", token: args[args.indexOf("--token") + 1], status: {
          version: "fixture", pid: process.pid, bundle_id: "fixture", permissions: { accessibility: true, screen_recording: true, input_monitoring: true },
          presence: { locked: false, screensaver: false, displays_asleep: false, on_console: true, idle_seconds: 0 }, watching: false, last_synthetic: 0,
        } }) + "\n");
        connected.release(); nextConnected.release(); nextConnected = latch();
      });
    },
  });
  t.after(async () => { peer?.destroy(); await helper.close(); await rm(home, { recursive: true, force: true }); });
  return { helper, frames, home, connected: connected.promise, hello: () => { if (!hello) throw new Error("peer not connected"); hello(); },
    nextConnection: () => nextConnected.promise,
    async disconnect() {
      const closed = new Promise<void>(resolve => { const off = helper.on(event => { if (event.event === "closed") { off(); resolve(); } }); });
      peer?.destroy(); await closed;
    },
    respondWith(response: (op: string, params: Record<string, unknown>) => unknown) { resultFor = response; },
    event(event: Record<string, unknown>) { if (!peer) throw new Error("helper not connected"); peer.write(JSON.stringify(event) + "\n"); },
    holdNext(op: string) {
      const captured = { op, reached: latch(), respond: undefined as ((result?: unknown, error?: { code: string; message: string; partial?: boolean }) => void) | undefined }; hold = captured;
      return { reached: captured.reached.promise,
        release(result?: unknown) { if (!captured.respond) throw new Error("barrier not reached"); captured.respond(result); },
        reject(code: string, message: string, partial?: boolean) { if (!captured.respond) throw new Error("barrier not reached"); captured.respond(undefined, { code, message, ...(partial === undefined ? {} : { partial }) }); },
      };
    },
  };
}

interface CdpFrame { id?: number; method: string; params: Record<string, unknown>; sessionId?: string }

/** The focus read: a field (default), an ordinary element that takes no typing (`editable: false`), or the page itself (`page`). */
export function focusResponse({ node = 7, label = "Original field", sensitive = false, objectId = "original-field", hidden = false, editable = true, page = false } = {}) {
  const element = page ? { type: "null" }
    : { type: "node", value: { backendNodeId: node, localName: hidden ? "div" : editable ? "input" : "button", shadowRoot: hidden ? { type: "node", value: { mode: "closed" } } : null } };
  return { result: { objectId, deepSerializedValue: { type: "array", value: [
    element, { type: "string", value: label }, { type: "boolean", value: sensitive }, { type: "boolean", value: editable && !page },
  ] } } };
}

/** Real Host child process and its two DevTools pipes, with a protocol peer instead of Chrome or a person's browser: the child only carries the pipes to this process. */
export async function browserTransport(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "surface-browser-fence-"));
  const server = createServer().listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); if (!address || typeof address === "string") throw new Error("missing fixture port");
  const executable = join(home, "protocol-browser");
  await writeFile(executable, `#!${process.execPath}\nconst fs = require("node:fs"), peer = require("node:net").connect(${address.port}, "127.0.0.1");
fs.createReadStream(null, { fd: 3 }).pipe(peer).pipe(fs.createWriteStream(null, { fd: 4 }));\nsetInterval(() => {}, 60000);\n`, { mode: 0o700 });
  const frames: CdpFrame[] = [];
  const say = (message: object) => { if (!peer) throw new Error("CDP not connected"); peer.write(JSON.stringify(message) + "\0"); };
  let peer: Socket | undefined, processChild: ChildProcess | undefined, connection: Awaited<ReturnType<BrowserHost["browser"]>>["cdp"] | undefined, nextTarget = 0, currentSession = "";
  let resultFor: ((frame: CdpFrame) => Record<string, unknown> | undefined) | undefined;
  let hold: { method: string; matches: (frame: CdpFrame) => boolean; reached: ReturnType<typeof latch>; respond?: (result?: Record<string, unknown>) => void } | undefined;
  server.on("connection", socket => {
    peer = socket;
    let buffer = Buffer.alloc(0);
    const hear = (text: string) => {
      const frame = JSON.parse(text) as CdpFrame;
      const respond = (override?: Record<string, unknown>) => {
        let result: Record<string, unknown> = {};
        if (frame.method === "Target.createTarget") result = { targetId: `target-${++nextTarget}` };
        if (frame.method === "Target.attachToTarget") { currentSession = `session-${String(frame.params.targetId)}`; result = { sessionId: currentSession }; }
        if (!socket.destroyed) socket.write(JSON.stringify({ id: frame.id, result: override ?? resultFor?.(frame) ?? result }) + "\0");
        if (frame.method === "Browser.close") processChild?.kill("SIGTERM");
      };
      if (hold?.method === frame.method && hold.matches(frame)) { const captured = hold; hold = undefined; captured.respond = respond; captured.reached.release(); } else respond();
    };
    socket.on("error", () => undefined);
    socket.on("data", bytes => {
      buffer = Buffer.concat([buffer, bytes]);
      for (let at = buffer.indexOf(0); at >= 0; at = buffer.indexOf(0)) { const text = buffer.subarray(0, at).toString(); buffer = buffer.subarray(at + 1); hear(text); }
    });
  });
  // Recorded as the Host writes them, after its own last check: the peer hears them a process later, too late for "nothing was sent".
  const send = CdpConnection.prototype.send;
  t.mock.method(CdpConnection.prototype, "send", function (this: CdpConnection, ...[method, params = {}, sessionId, timeoutMs, beforeSend]: Parameters<typeof send>) {
    return send.call(this, method, params, sessionId, timeoutMs, () => {
      const checked: unknown = beforeSend?.();
      if (checked === undefined) frames.push({ method, params: JSON.parse(JSON.stringify(params)) as Record<string, unknown>, ...(sessionId ? { sessionId } : {}) });
      return checked as void;
    });
  });
  const host = new BrowserHost({ homeDirectory: home, locate: () => ({ path: executable, name: "Protocol fixture" }) });
  const start = host.browser.bind(host);
  t.mock.method(host, "browser", async () => { const running = await start(); processChild = running.child; connection = running.cdp; return running; });
  t.after(async () => { await host.close(); peer?.destroy(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(home, { recursive: true, force: true }); });
  return { host, frames, page: host.page("project"),
    respondWith(response: (frame: CdpFrame) => Record<string, unknown> | undefined) { resultFor = response; },
    /** Settles once the Host has handled the event: it reaches it through another process, so a turn or two of this one's loop is not enough. */
    event(method: string, params: Record<string, unknown>, sessionId = currentSession): Promise<void> {
      const handled = new Promise<void>(resolve => { const off = connection!.on(method, () => { off(); resolve(); }); });
      say({ method, params, sessionId });
      return handled;
    },
    holdNext(method: string, matches: (frame: CdpFrame) => boolean = () => true) {
      const captured = { method, matches, reached: latch(), respond: undefined as ((result?: Record<string, unknown>) => void) | undefined }; hold = captured;
      return { reached: captured.reached.promise, release(result?: Record<string, unknown>) { if (!captured.respond) throw new Error("barrier not reached"); captured.respond(result); } };
    },
    chooser(): Promise<void> { return this.event("Page.fileChooserOpened", { backendNodeId: 9, mode: "selectSingle" }); },
    async until(ready: () => boolean) {
      for (const deadline = Date.now() + 10_000; !ready();) {
        if (Date.now() > deadline) throw new Error("what the test waits for never came");
        await new Promise(resolve => setTimeout(resolve, 5));
      }
    },
  };
}
