import type { IncomingMessage } from "node:http";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { PTY_MESSAGE_MAX_BYTES } from "@molis-ai/molis-work-contracts/platform/ui";
import { bindWebSocketAuthority, localizeWebErrorMessage, type CommonErrorKey } from "@molis-ai/molis-work-host-base";
import { assertCapturedPluginActionCurrent, currentPluginInvocation } from "@molis-ai/molis-work-plugin-runtime";
import { MolisWorkPtyHost, type PtySpawnRequest } from "@molis-ai/molis-work-service-runtime-host";
import type { RawData, WebSocket } from "ws";
import { pluginCatalogFor } from "./home-side.js";
import { servePageSocket } from "./page-socket.js";
import { pluginPagesFor } from "./plugin-page-authority.js";
import { resolveConfiguredHome } from "./product-home.js";
import { projectPluginJudge } from "./project-plugin-state.js";
import { resolveWebLocale } from "./web-locale.js";
import type { WebCoreAttachments } from "./web-routing.js";

type TerminalOwner = { install_id: string; project_id: string | null; actor_id: string };
export interface PageTerminalAccess {
  assertPanel(panelId: string): Promise<void>;
}

/** A server-side Runtime invocation establishes ownership; browser messages can only attach to that established panel. */
export function pageTerminalOwnership(home?: string) {
  const owners = new Map<string, TerminalOwner>();
  return {
    record(panelId: string, attachOnly: boolean, alive: boolean) {
      const invocation = currentPluginInvocation();
      if (!invocation) return;
      assertCapturedPluginActionCurrent(invocation, invocation);
      const owner: TerminalOwner = { install_id: invocation.install_id, project_id: invocation.caller.project_id, actor_id: invocation.caller.actor_id };
      const existing = owners.get(panelId);
      if (!existing && (attachOnly || alive)) throw new ActionError("actions.forbidden", "Terminal belongs to a different entry", { text_key: "common.error.forbidden" });
      if (existing && (existing.install_id !== owner.install_id || existing.project_id !== owner.project_id || existing.actor_id !== owner.actor_id)) {
        throw new ActionError("actions.forbidden", "Terminal belongs to another plugin call", { text_key: "common.error.forbidden" });
      }
      owners.set(panelId, owner);
    },
    connect(pageId: string): PageTerminalAccess {
      if (!home) throw new ActionError("actions.unavailable", "Plugin terminal requires a Home", { text_key: "common.error.unavailable" });
      const page = pluginPagesFor(home).terminalAccess(pageId);
      return {
        async assertPanel(panelId) {
          await page.assertCurrent();
          const owner = owners.get(panelId);
          if (!owner || owner.install_id !== page.install_id || owner.actor_id !== page.actor_id) {
            throw new ActionError("actions.forbidden", "Terminal belongs to another plugin page", { text_key: "common.error.forbidden" });
          }
          if (owner.project_id === page.project_id) return;
          // A Home-scoped plugin page (`page.project_id === null`) may attach to a terminal it opened in a project
          // only while that plugin is proven enabled/visible in `owner.project_id`; no catalog or an undecided judge refuses (fails closed).
          if (page.project_id === null && owner.project_id !== null) {
            const catalog = pluginCatalogFor(home);
            const allowed = catalog
              ? await catalog({ homeDirectory: home }, projects => projectPluginJudge(projects, owner.project_id!)(page.plugin_id) === true)
              : false;
            if (allowed) return;
          }
          throw new ActionError("actions.forbidden", "Terminal belongs to another plugin page", { text_key: "common.error.forbidden" });
        },
      };
    },
    ownerOf(panelId: string): TerminalOwner | undefined { return owners.get(panelId); },
    release(panelId: string, expected?: TerminalOwner) {
      if (expected === undefined || owners.get(panelId) === expected) owners.delete(panelId);
    },
    clear() { owners.clear(); },
  };
}

type ClientMessage =
  | { type: "auth"; token: string }
  | { type: "page-auth"; pageId: string }
  /** Attach only (S-103 ⑦): a terminal is started by the Host, never by a message on this channel. */
  | { type: "spawn"; panelId: string; attachOnly: true; cols?: number; rows?: number }
  | { type: "write"; panelId: string; data: string }
  | { type: "resize"; panelId: string; cols: number; rows: number }
  | { type: "kill"; panelId: string };

type PageSocketState = { access: PageTerminalAccess; panels: Set<string>; sending: Promise<void>; /** Characters waiting in `sending`. */ queued: number };

/** How far a page may fall behind what a terminal prints before the program waits for it, and how long before the page is let go instead: it connects again by itself and is given the kept end. */
const PAGE_BEHIND_MAX = 4 * 1024 * 1024;
const PAGE_BEHIND_MS = 5_000;

/** Holds a terminal's program while a page has not taken what it printed, so that neither the page nor the Host piles it up. */
function slowPages(host: () => MolisWorkPtyHost, queued: (socket: WebSocket) => number) {
  const behind = new Map<WebSocket, { readonly panels: Set<string>; readonly giveUp: ReturnType<typeof setTimeout> }>();
  const waiting = (socket: WebSocket) => socket.readyState === socket.OPEN ? socket.bufferedAmount + queued(socket) : 0;
  const caughtUp = (socket: WebSocket) => {
    const held = behind.get(socket);
    if (!held || waiting(socket) > PAGE_BEHIND_MAX / 4) return;
    clearTimeout(held.giveUp);
    behind.delete(socket);
    for (const panelId of held.panels) if (![...behind.values()].some(other => other.panels.has(panelId))) host().resume(panelId);
  };
  return {
    caughtUp,
    /** After something was put on its way to `socket`. */
    sent(socket: WebSocket, panelId: string) {
      if (waiting(socket) <= PAGE_BEHIND_MAX) return;
      let held = behind.get(socket);
      if (!held) {
        const giveUp = setTimeout(() => { socket.terminate(); }, PAGE_BEHIND_MS);
        giveUp.unref();
        behind.set(socket, held = { panels: new Set(), giveUp });
        socket.once("close", () => { caughtUp(socket); });
      }
      if (held.panels.has(panelId)) return;
      held.panels.add(panelId);
      host().pause(panelId);
    },
  };
}

function send(socket: WebSocket, value: unknown, done?: () => void): void {
  if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(value), done);
}

function rawToString(raw: RawData): string {
  if (typeof raw === "string") return raw;
  if (Buffer.isBuffer(raw)) return raw.toString("utf8");
  if (Array.isArray(raw)) return Buffer.concat(raw).toString("utf8");
  return Buffer.from(new Uint8Array(raw)).toString("utf8");
}

function parseMessage(raw: RawData): ClientMessage {
  let value: ClientMessage;
  try {
    value = JSON.parse(rawToString(raw)) as ClientMessage;
  } catch {
    throw new ActionError("actions.input_invalid", "Invalid terminal request", { text_key: "common.error.invalid" });
  }
  if (!value || typeof value !== "object" || typeof value.type !== "string") {
    throw new ActionError("actions.input_invalid", "Invalid terminal request", { text_key: "common.error.invalid" });
  }
  return value;
}

function attachPtyConnection(
  ws: WebSocket,
  request: IncomingMessage,
  deps: {
    host: MolisWorkPtyHost;
    controlToken: string;
    sockets: Set<WebSocket>;
    pageSockets: Map<WebSocket, PageSocketState>;
    ownership: ReturnType<typeof pageTerminalOwnership>;
  },
): void {
  const { host, controlToken, sockets, pageSockets, ownership } = deps;
  const socketLocale = resolveWebLocale(request.headers.cookie, request.headers["accept-language"]);
  const sendError = (error: unknown, fallbackKey: CommonErrorKey = "common.error.internal", panelId?: string) => {
    send(ws, {
      type: "error",
      ...(panelId === undefined ? {} : { panelId }),
      message: localizeWebErrorMessage(error, fallbackKey, socketLocale),
    });
  };
  let authed = false;
  let authority: ReturnType<typeof bindWebSocketAuthority>;
  const bindAuthority = (proof: unknown) => {
    authority = bindWebSocketAuthority(request, controlToken, proof, ws);
    return authority !== null && authority.valid();
  };
  let pageAccess: PageTerminalAccess | undefined;
  let receiving = Promise.resolve();
  ws.on("close", () => { sockets.delete(ws); pageSockets.delete(ws); });
  const receive = async (raw: RawData) => {
    try {
      if (authority && !authority.valid()) { ws.close(); return; }
      const message = parseMessage(raw);
      if (!authed) {
        if (message.type === "page-auth" && typeof message.pageId === "string") {
          pageAccess = ownership.connect(message.pageId);
          pageSockets.set(ws, { access: pageAccess, panels: new Set(), sending: Promise.resolve(), queued: 0 });
          authed = true; send(ws, { type: "ready" }); return;
        }
        if (message.type !== "auth" || !bindAuthority(message.token)) {
          sendError(new ActionError("actions.forbidden", "Terminal channel authentication failed", { text_key: "common.error.forbidden" }), "common.error.forbidden");
          ws.close(1008, "Authentication failed");
          return;
        }
        authed = true;
        sockets.add(ws);
        send(ws, { type: "ready" });
        return;
      }
      // Every connection, the control token's included, only attaches to, writes to, resizes and ends what the Host started.
      if (!("panelId" in message) || typeof message.panelId !== "string" || !message.panelId) {
        throw new ActionError("actions.input_invalid", "Invalid terminal request", { text_key: "common.error.invalid" });
      }
      // A refusal names its panel, so the page can tell which terminal it was about.
      const refuse = (text: string) => Object.assign(new ActionError("actions.input_invalid", text, { text_key: "common.error.invalid" }), { panelId: message.panelId });
      if (message.type === "spawn" && (message.attachOnly !== true || Object.keys(message).some(key => !["type", "panelId", "attachOnly", "cols", "rows"].includes(key)))) {
        throw refuse("Expected an existing terminal");
      }
      if (message.type === "write" && typeof message.data !== "string") throw refuse("Invalid terminal input");
      if (message.type === "spawn" && [message.cols, message.rows].some(value => value !== undefined && (!Number.isInteger(value) || value < 1 || value > 1000))) throw refuse("Invalid terminal dimensions");
      if (message.type === "resize" && [message.cols, message.rows].some(value => !Number.isInteger(value) || value < 1 || value > 1000)) throw refuse("Invalid terminal dimensions");
      if (pageAccess) {
        await pageAccess.assertPanel(message.panelId);
        if (authority && !authority.valid()) { ws.close(); return; }
        pageSockets.get(ws)?.panels.add(message.panelId);
      }
      if (message.type === "spawn") {
        try {
          const result = host.spawn({
            panelId: message.panelId,
            attachOnly: true,
            ...(message.cols === undefined ? {} : { cols: message.cols }),
            ...(message.rows === undefined ? {} : { rows: message.rows }),
          });
          send(ws, {
            type: "spawned",
            panelId: message.panelId,
            attached: result.attached,
            started: result.started,
            replay: result.replay,
          });
        } catch (error) {
          sendError(error, "common.error.internal", message.panelId);
        }
        return;
      }
      if (message.type === "write") {
        try { host.write(message.panelId, message.data); }
        catch (error) { sendError(error, "common.error.internal", message.panelId); }
        return;
      }
      if (message.type === "resize") {
        host.resize(message.panelId, message.cols, message.rows);
        return;
      }
      if (message.type === "kill") host.kill(message.panelId);
    } catch (error) {
      const panelId = typeof (error as { panelId?: unknown })?.panelId === "string"
        ? (error as { panelId: string }).panelId
        : undefined;
      sendError(error, authed ? "common.error.internal" : "common.error.forbidden", panelId);
      if (!authed) ws.close(1008, "Authentication failed");
    }
  };
  ws.on("message", raw => { receiving = receiving.then(() => receive(raw)); });
}

const ptyActiveCounters = new WeakMap<MolisWorkPtyHost, () => number>();

/** O(1) count of live PTY panels owned by this Host, used by `/health` for desktop quit checks. */
export function activePtyCount(host: MolisWorkPtyHost | null | undefined): number {
  return host ? (ptyActiveCounters.get(host)?.() ?? 0) : 0;
}

export function attachMolisWorkPtySocket(
  core: WebCoreAttachments,
  controlToken: string,
  homeDirectory?: string,
): MolisWorkPtyHost {
  const sockets = new Set<WebSocket>();
  const activePanels = new Set<string>();
  const pageSockets = new Map<WebSocket, PageSocketState>();
  const ownership = pageTerminalOwnership(homeDirectory);
  const spawnHome = resolveConfiguredHome(homeDirectory);
  const pace = slowPages(() => host, socket => pageSockets.get(socket)?.queued ?? 0);
  const deliver = (socket: WebSocket, panelId: string, value: unknown) => {
    send(socket, value, () => { pace.caughtUp(socket); });
    pace.sent(socket, panelId);
  };
  const broadcast = (panelId: string, value: unknown, size = 0, exit = false): Promise<void>[] => {
    for (const socket of sockets) deliver(socket, panelId, value);
    const deliveries: Promise<void>[] = [];
    for (const [socket, page] of pageSockets) if (page.panels.has(panelId)) {
      page.queued += size;
      const next = page.sending.then(async () => {
        try { await page.access.assertPanel(panelId); } finally { page.queued -= size; }
        deliver(socket, panelId, value);
        if (exit) page.panels.delete(panelId);
      }).catch(() => { pageSockets.delete(socket); socket.close(); });
      page.sending = next;
      deliveries.push(next);
      pace.sent(socket, panelId);
    }
    return deliveries;
  };
  const releaseExitedOwner = (panelId: string, owner: ReturnType<typeof ownership.ownerOf>, deliveries: readonly Promise<void>[]) => {
    const finish = () => { if (!host.alive(panelId)) ownership.release(panelId, owner); };
    if (deliveries.length === 0) finish();
    else void Promise.allSettled(deliveries).then(finish);
  };
  class RecordedPtyHost extends MolisWorkPtyHost {
    override spawn(request: PtySpawnRequest) {
      ownership.record(request.panelId, request.attachOnly === true, this.alive(request.panelId));
      const result = super.spawn({ ...request, env: { ...request.env, MOLIS_WORK_HOME: spawnHome } });
      if (this.alive(request.panelId)) activePanels.add(request.panelId);
      return result;
    }
    override kill(panelId: string) {
      const wasAlive = this.alive(panelId);
      const ending = ownership.ownerOf(panelId);
      activePanels.delete(panelId);
      super.kill(panelId);
      // Runtime Host suppresses the later process exit after an explicit kill.
      const deliveries = wasAlive ? broadcast(panelId, { type: "exit", panelId, exitCode: -1, signal: 15 }, 0, true) : [];
      releaseExitedOwner(panelId, ending, deliveries);
    }
    override killAll() {
      activePanels.clear();
      ownership.clear();
      super.killAll();
    }
  }
  const host = new RecordedPtyHost({
    onData: (panelId, data) => { void broadcast(panelId, { type: "data", panelId, data }, data.length); },
    onExit: (panelId, exit) => {
      const ending = ownership.ownerOf(panelId);
      activePanels.delete(panelId);
      const deliveries = broadcast(panelId, { type: "exit", panelId, exitCode: exit.exitCode, signal: exit.signal }, 0, true);
      releaseExitedOwner(panelId, ending, deliveries);
    },
  });
  ptyActiveCounters.set(host, () => activePanels.size);
  // The client displays the byte limit when its message is refused for size (1009).
  servePageSocket(core, { path: "/pty", maxPayload: PTY_MESSAGE_MAX_BYTES,
    connected: (ws, request) => attachPtyConnection(ws, request, { host, controlToken, sockets, pageSockets, ownership }) });

  core.closed.addEventListener("abort", () => {
    host.killAll();
    ownership.clear();
    for (const socket of sockets) socket.close();
    sockets.clear();
    for (const socket of pageSockets.keys()) socket.close();
    pageSockets.clear();
  });
  return host;
}
