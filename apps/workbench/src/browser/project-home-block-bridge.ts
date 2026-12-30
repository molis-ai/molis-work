import type { ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { CustomPageBlockRefreshDetail } from "./project-home-custom-block.js";

// The opaque document runs this function in its own realm via Function.prototype.toString(). Only the configuration is passed in.
function installBlockBridge(cfg: { challenge: string; assetId: string; origin: string; tokens: Record<string, string> }) {
  // What opens the line to the page is not left in the document for the block's own script to read.
  document.currentScript?.remove();
  // Only a press inside this document counts here: one on the page around it does not reach a frame of another origin.
  const activation = navigator.userActivation as UserActivation | undefined;
  let lastTrustedAt = 0;
  if (!activation) {
    const noteTrusted = (event: Event) => { if (event.isTrusted) lastTrustedAt = Date.now(); };
    window.addEventListener("pointerdown", noteTrusted, true);
    window.addEventListener("keydown", noteTrusted, true);
  }
  let port: MessagePort | null = null;
  const root = document.documentElement;
  let previous: string[] = [];
  function paint(tokens: Record<string, string>) {
    for (const name of previous) if (!Object.hasOwn(tokens, name)) root.style.removeProperty(name);
    previous = Object.keys(tokens);
    for (const [name, value] of Object.entries(tokens)) root.style.setProperty(name, value);
  }
  paint(cfg.tokens);
  // What a script here throws is told to the page around it, which says that this block did not run.
  let failed: string | null = null;
  const tellFailed = () => { if (port && failed !== null) port.postMessage({ type: "failed", message: failed }); };
  window.addEventListener("error", event => { failed ??= String(event.message || "Script error"); tellFailed(); });
  let seq = 0;
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  const readyQueue: object[] = [];
  const refreshListeners = new Set<(detail: CustomPageBlockRefreshDetail) => void>();
  function rpc(type: string, payload: object) {
    const id = ++seq;
    const msg = { id, type, ...payload };
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      if (port) port.postMessage(msg);
      else readyQueue.push(msg);
    });
  }
  const hello = new MessageChannel();
  hello.port1.onmessage = (event) => {
    const data = event.data;
    if (!data || data.type !== "molis-custom-block-connect" || !event.ports || !event.ports[0]) return;
    hello.port1.onmessage = null;
    hello.port1.close();
    const channel = (port = event.ports[0]);
    channel.onmessage = (msgEvent) => {
      const msg = msgEvent.data;
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "reply" && pending.has(msg.id)) {
        const waiter = pending.get(msg.id)!;
        pending.delete(msg.id);
        if (msg.ok) waiter.resolve(msg.result);
        else {
          const err = new Error(msg.message || "Action failed");
          Object.assign(err, {
            code: msg.code || "actions.execution_failed",
            ...(typeof msg.status === "number" ? { status: msg.status } : {}),
            ...(typeof msg.callId === "string" ? { callId: msg.callId } : {}),
            ...(msg.recovery !== undefined ? { recovery: msg.recovery } : {}),
            ...(typeof msg.text_key === "string" ? { text_key: msg.text_key } : {}),
            ...(msg.text_args && typeof msg.text_args === "object" ? { text_args: msg.text_args } : {}),
            ...(typeof msg.text_owner === "string" ? { text_owner: msg.text_owner } : {}),
          });
          waiter.reject(err);
        }
      } else if (msg.type === "refresh") {
        for (const fn of [...refreshListeners]) {
          try { fn(msg.detail || { trigger: "manual" }); } catch { /* isolate block error */ }
        }
      } else if (msg.type === "theme" && msg.dataset) {
        for (const key of ["theme", "resolvedTheme", "uiSkin"]) {
          if (msg.dataset[key]) root.dataset[key] = msg.dataset[key];
          else delete root.dataset[key];
        }
        if (msg.tokens) paint(msg.tokens);
      }
    };
    channel.start();
    while (readyQueue.length) channel.postMessage(readyQueue.shift());
    const reportSize = () => {
      // The document's own scroll height is never less than the frame's, so a block that got shorter would keep the room it had.
      const h = Math.max(120, Math.ceil(document.documentElement.getBoundingClientRect().height), document.body.scrollHeight);
      channel.postMessage({ type: "resize", height: h });
    };
    if (typeof ResizeObserver === "function") new ResizeObserver(reportSize).observe(document.documentElement);
    reportSize();
    channel.postMessage({ type: "ready" });
    tellFailed();
  };
  hello.port1.start();
  window.parent.postMessage({ type: "molis-custom-block-hello", challenge: cfg.challenge }, cfg.origin, [hello.port2]);
  Object.defineProperty(window, "molisCustomBlock", {
    configurable: false,
    writable: false,
    value: Object.freeze({
      assetId: cfg.assetId,
      readData: (query: unknown) => rpc("readData", { query: query ?? {} }),
      invokeAction: (reference: ActionReference, input: unknown) => rpc("invokeAction", { reference, input, pressed: activation ? activation.isActive : lastTrustedAt > 0 && Date.now() - lastTrustedAt <= 5_000 }),
      onRefresh: (listener: (detail: CustomPageBlockRefreshDetail) => void) => {
        if (typeof listener !== "function") return () => {};
        refreshListeners.add(listener);
        return () => { refreshListeners.delete(listener); };
      },
    }),
  });
}

export default installBlockBridge.toString();
