import { bindWebSocketAuthority } from "../socket-authority.js";
import type { IncomingMessage } from "node:http";
import type { WebCoreAttachments } from "../web-types.js";
import type { Duplex } from "node:stream";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import { ACTION_ERROR_TEXT_KEYS, ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionErrorKind, actionErrorResponse } from "@molis-ai/molis-work-plugin-sdk";
import { loopbackHost } from "@molis-ai/molis-work-contracts/platform/loopback";
import { BROWSER_SOCKET_PATH, type BrowserClientMessage, type BrowserServerMessage } from "@molis-ai/molis-work-contracts/services/browser";
import { localizeWebErrorMessage } from "../ui-error-words.js";
import { resolveWebLocale } from "../web-locale.js";
import type { BrowserHost, BrowserListener, BrowserPage } from "./browser-host.js";
import { browserErrors } from "./errors.js";

/**
 * The side panel's browser channel: screencast frames down, the person's input up. Authenticated like the terminal
 * channel — same-host origin, then the control token as the first message — and bound to one project's page.
 */
interface BrowserSocketOptions {
  readonly projectExists: (projectId: string) => boolean | Promise<boolean>;
  /** The person started using the page while the assistant drove it (spec D09): the assistant pauses first. */
  readonly onTakeover?: (page: BrowserPage) => void | Promise<void>;
}

const send = (ws: WebSocket, message: BrowserServerMessage) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message)); };

export function attachMolisWorkBrowserSocket(core: WebCoreAttachments, controlToken: string, browsers: () => BrowserHost, options: BrowserSocketOptions): void {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  core.onUpgrade((request: IncomingMessage, socket: Duplex, head: Buffer) => {
    let pathname = "";
    try { pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname; } catch { return; }
    if (pathname !== BROWSER_SOCKET_PATH) return;
    const httpHost = loopbackHost(request.headers.host);
    const origin = request.headers.origin;
    let sameHost = !!httpHost;
    if (sameHost && typeof origin === "string") {
      try { const parsed = new URL(origin); sameHost = parsed.protocol === "http:" && parsed.host === httpHost; } catch { sameHost = false; }
    }
    if (!sameHost) { socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n"); socket.destroy(); return; }
    wss.handleUpgrade(request, socket, head, ws => wss.emit("connection", ws, request));
  });

  wss.on("connection", (ws: WebSocket, request: IncomingMessage) => {
    const socketLocale = resolveWebLocale(request.headers.cookie, request.headers["accept-language"]);
    const fail = (error: unknown) => {
      const { body } = actionErrorResponse(error);
      send(ws, { type: "error", code: body.code, text_key: body.text_key ?? ACTION_ERROR_TEXT_KEYS[actionErrorKind(error)],
        message: localizeWebErrorMessage(error, "common.error.internal", socketLocale) });
    };
    let authed = false;
    let authority: ReturnType<typeof bindWebSocketAuthority>;
    const bindAuthority = (proof: unknown) => {
      authority = bindWebSocketAuthority(request, controlToken, proof, ws);
      return authority !== null && authority.valid();
    };
    let page: BrowserPage | null = null;
    let detach: (() => void) | null = null;
    // A slow link must not queue frames without end: at most two are in flight. A frame that comes while two are is held,
    // replacing any held before it, and goes out as soon as one is written. Chrome sends a frame only when the picture
    // changes, so dropping the newest would leave the panel on an older picture until the page moves again.
    let inFlight = 0;
    let held: Buffer | null = null;
    const sendFrame = (jpeg: Buffer) => {
      inFlight++;
      ws.send(jpeg, { binary: true }, () => {
        inFlight--;
        const next = held;
        held = null;
        if (next && ws.readyState === ws.OPEN) sendFrame(next);
      });
    };
    const listener: BrowserListener = {
      state: state => send(ws, { type: "state", state }),
      frame: jpeg => {
        if (ws.readyState !== ws.OPEN) return;
        if (inFlight > 1) { held = jpeg; return; }
        sendFrame(jpeg);
      },
      copied: text => send(ws, { type: "copied", text }),
    };
    let closed = false;
    ws.on("close", () => {
      closed = true;
      page = null;
      detach?.();
      detach = null;
    });
    // Binding the page (watch, attach) waits on the project check, and the panel sends what follows (visible, a queued
    // navigate) right behind it: each message waits for the bindings sent before it, so none finds no page and is dropped.
    let bound: Promise<void> = Promise.resolve();
    let inputTail: Promise<void> = Promise.resolve();
    const bind = async (message: Extract<BrowserClientMessage, { type: "watch" | "attach" }>) => {
      if (typeof message.project_id !== "string" || !await options.projectExists(message.project_id)) {
        fail(browserErrors.project_missing("Browser project not found", { key: "common.error.not-found" }));
        return;
      }
      // The panel closed while the project was being checked: its close already released what it held, and a binding that
      // finishes now must not hang a listener on the page that nothing will ever release.
      if (closed) return;
      if (!authority?.valid()) { ws.close(); return; }
      if (message.type === "watch") {
        if (page) return;
        page = browsers().page(message.project_id);
        detach = page.watch(listener);
        return;
      }
      detach?.();
      page = browsers().page(message.project_id);
      detach = page.attach(listener, message.viewport);
    };
    ws.on("message", async (raw: RawData, binary: boolean) => {
      if (authority && !authority.valid()) { ws.close(); return; }
      if (binary) return;
      let message: BrowserClientMessage;
      try { message = JSON.parse(String(raw)) as BrowserClientMessage; } catch { return; }
      try {
        if (!authed) {
          if (message.type !== "auth" || !bindAuthority(message.token)) {
            fail(new ActionError("actions.unauthenticated", "Browser socket authentication failed", { text_key: "common.error.browser-auth-failed" }));
            ws.close();
            return;
          }
          authed = true; send(ws, { type: "ready" }); return;
        }
        if (message.type === "watch" || message.type === "attach") {
          const binding = bound.then(() => bind(message));
          bound = binding.catch(() => undefined);
          await binding;
          return;
        }
        await bound;
        if (closed) return;
        if (!authority?.valid()) {
          ws.close();
          return;
        }
        const activePage = page;
        if (!activePage) return;
        switch (message.type) {
          case "visible":
            activePage.setVisible(listener, !!message.visible);
            return;
          case "resize":
            await activePage.resize(message.viewport);
            return;
          case "navigate": {
            await takeoverFirst(activePage);
            if (closed) return;
            if (!authority?.valid()) {
              ws.close();
              return;
            }
            if (message.search_engine !== undefined) browsers().search.select(message.search_engine);
            const result = await activePage.navigate(message.input);
            if (result?.query !== undefined) send(ws, { type: "choose-search-engine", input: message.input, engines: browsers().search.choices });
            return;
          }
          case "history":
            await takeoverFirst(activePage);
            if (closed) return;
            if (!authority?.valid()) {
              ws.close();
              return;
            }
            await activePage.history(message.delta === 1 ? 1 : -1);
            return;
          case "reload":
            await takeoverFirst(activePage);
            if (closed) return;
            if (!authority?.valid()) {
              ws.close();
              return;
            }
            await activePage.reload();
            return;
          case "stop":
            await activePage.stop();
            return;
          case "restart":
            await browsers().restart();
            return;
          case "popup-close":
            await activePage.closePopup();
            return;
          case "takeover":
            activePage.setControl({ mode: "taken-over", work_id: activePage.snapshot().control.work_id, activity: null });
            await options.onTakeover?.(activePage);
            return;
          case "handback":
            if (activePage.controlMode === "taken-over") activePage.setControl({ mode: "person", work_id: null, activity: null });
            return;
          case "mouse":
          case "key":
          case "text":
          case "compose":
          case "copy": {
            // An immediate copy follows the input that created its selection, even across async page calls.
            const next = inputTail.then(async () => {
              if (closed || page !== activePage || !authority?.valid()) return;
              if (message.type === "copy") {
                const text = await activePage.selectedText();
                if (!closed && page === activePage && authority?.valid()) send(ws, { type: "copied", text, request_id: message.request_id });
                return;
              }
              if (message.type === "mouse" && message.event === "move" && activePage.controlMode === "assistant") return;
              await takeoverFirst(activePage);
              if (closed || page !== activePage) return;
              if (!authority?.valid()) { ws.close(); return; }
              await activePage.input(message);
            });
            inputTail = next.catch(() => undefined);
            await next;
            return;
          }
          case "dialog":
            await activePage.answerDialog(String(message.id), !!message.accept, message.prompt_text);
            return;
          case "file-chooser-cancel":
            activePage.cancelFileChooser(String(message.id));
            return;
          default:
            return;
        }
      } catch (error) {
        fail(error);
      }
    });
  });

  // The person reaching into a page the Assistant is using takes it over first: from then on the driver refuses.
  const takeoverFirst = async (page: BrowserPage) => {
    if (page.controlMode !== "assistant") return;
    page.setControl({ mode: "taken-over", work_id: page.snapshot().control.work_id, activity: null });
    await options.onTakeover?.(page);
  };
}
