import { SAVED_PAGE_CACHE, pageSessionScope } from "../../account-cache-key.js";
import { pageDraftStore } from "../browser-utils.js";

export interface BoardState {
  dirty: boolean;
  saving: boolean;
  saved: string | null;
  ready: boolean;
}
interface BoardView {
  mount(): void;
  paint(state: BoardState, problem?: string): void;
  selection(text: string): boolean;
  failed(message: string, original?: string | null): void;
}

/** Work only checks the envelope it stores. The Kit owns V3 validation and rendering. */
function isBoard(value: unknown): boolean {
  const record = value as Record<string, unknown> | null;
  return record?.format === "molis-link-whiteboard" && record.docVersion === 3
    && typeof record.activePageId === "string" && Array.isArray(record.pages) && record.pages.length > 0;
}

export async function mountBoard(frame: HTMLIFrameElement, projectId: string, signal: AbortSignal, view: BoardView) {
  const t = globalThis.t;
  const current = () => {
    signal.throwIfAborted();
    if (!globalThis.molisWorkAccountTransition || globalThis.molisWorkAccountTransition.preparing) throw new Error("Board closed");
  };
  const meta = document.querySelector<HTMLMetaElement>('meta[name="molis-work-page-session"]');
  if (!projectId || !pageSessionScope(meta?.content)) throw new Error("Missing account scope");
  // Get the current account's local partition from the Host before opening any data.
  const entry = await molisWorkRequest<{ url: string; localBoardOwner?: string }>("/api/link-kit/whiteboard", { body: {}, signal });
  current();
  const name = SAVED_PAGE_CACHE + (entry.localBoardOwner ?? "page") + ":link-board:" + encodeURIComponent(projectId) + ":drafts";
  const saved = await pageDraftStore(name, current).read("whiteboard");
  current();
  let original: unknown = null;
  try { if (saved !== null) original = JSON.parse(saved); }
  catch { return view.failed(t.text("workbench.link.invalid"), saved); }
  if (saved !== null && !isBoard(original)) return view.failed(t.text("workbench.link.invalid"), saved);
  const url = new URL(entry.url, location.href);
  if (url.origin !== location.origin || !url.pathname.startsWith("/link-kit/")) throw new Error("Unknown board origin");
  const state: BoardState = { dirty: false, saving: false, saved, ready: false };
  const channel = new MessageChannel(), port = channel.port1;
  let waiting = true, loaded = false, last = 0;
  const alarm = setTimeout(() => view.failed(t.text("workbench.link.unavailable")), 15000);
  signal.addEventListener("abort", () => { clearTimeout(alarm); port.close(); channel.port2.close(); }, { once: true });
  const save = async (value: unknown) => {
    if (!isBoard(value)) return false;
    state.saving = true;
    view.paint(state);
    let problem = "", expired = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const document = JSON.stringify(value);
      // Allow closing/export before the Kit's 30 s deadline. A queued write must not start after timeout.
      const write = pageDraftStore(name, () => {
        current();
        if (expired) throw new Error("Draft write expired");
      });
      const accepted = await Promise.race([
        write.compareAndSwap("whiteboard", state.saved, document),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => { expired = true; reject(new Error("Draft write expired")); }, 25_000);
        }),
      ]);
      if (!accepted) problem = t.text("workbench.link.conflict");
      else state.saved = document;
      return accepted;
    } catch {
      problem = expired ? t.text("workbench.link.save-unknown") : t.text("workbench.link.not-saved");
      return false;
    } finally {
      clearTimeout(timer);
      state.saving = false;
      if (!signal.aborted) view.paint(state, problem);
    }
  };
  port.onmessage = async ({ data }) => {
    if (signal.aborted || !data || typeof data !== "object") return;
    if (waiting && data.type === "mounted") {
      waiting = false;
      port.postMessage({ type: "restore", document: original });
    } else if (!waiting && !state.ready && data.type === "ready") {
      clearTimeout(alarm);
      state.ready = true;
      view.paint(state);
    } else if (!state.ready && data.type === "error") {
      view.failed(t.text("workbench.link.invalid"), saved);
    } else if (state.ready && data.type === "dirty" && typeof data.dirty === "boolean") {
      state.dirty = data.dirty;
      view.paint(state);
    } else if (state.ready && (data.type === "save" || data.type === "selection")) {
      const id = data.requestId;
      if (typeof id !== "string" || !Number.isSafeInteger(Number(id)) || Number(id) <= last || !Number.isSafeInteger(data.revision) || data.revision < 0) return;
      last = Number(id);
      const ok = !state.saving && !globalThis.molisWorkAccountTransition?.preparing && (data.type === "save"
        ? await save(data.document)
        : typeof data.text === "string" && data.text.length <= 2000 && data.text.trim().length > 0 && view.selection(data.text));
      if (!signal.aborted) port.postMessage({ type: "result", requestId: id, ok });
    }
  };
  frame.addEventListener("load", () => {
    if (loaded) return view.failed(t.text("workbench.link.unavailable"));
    loaded = true;
    const root = document.documentElement;
    // Opaque frame. Only the handshake and a fresh, single-use port go to the window. No draft or account facts.
    frame.contentWindow?.postMessage({
      type: "molis.link.whiteboard.mount", version: 1, locale: root.lang.split("-")[0],
      theme: root.dataset.resolvedTheme === "dark" ? "dark" : "light", capabilities: ["save", "selection"],
    }, "*", [channel.port2]);
  }, { signal });
  frame.src = url.href;
  view.mount();
}
