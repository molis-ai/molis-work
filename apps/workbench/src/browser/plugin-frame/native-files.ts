import type { UiPageFiles } from "@molis-ai/molis-work-contracts/platform/ui";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { COVER_WORDS, watchCover } from "./card-cover.js";
import { fallbackGestureCheck, type FrameGestureCheck, type TakeInteractionCredential } from "./interaction-credential.js";
import { sideHostFrame } from "./over-frame.js";
import { checkPageGrant, createPortRpc, errorMessage } from "./port-rpc.js";
import type { FrameDown, FrameScope, FrameUp } from "./types.js";

/* ─── Clipboard copy & paste field ─── */

export function childCopy(port: MessagePort, scope: FrameScope, takeCredential?: TakeInteractionCredential): (text: string) => Promise<void> {
  const call = createPortRpc<void>(port, scope, raw => {
    const message = raw as FrameDown;
    if (!message || message.type !== "copied") return null;
    return { id: message.id, ...(message.error ? { error: new Error(message.error) } : { resolveValue: undefined }) };
  });
  return text => call(id => {
    const credential = takeCredential?.();
    port.postMessage({ type: "copy", id, text, ...(credential ? { credential } : {}) } satisfies FrameUp);
  });
}

/** A page can copy text after an actual interaction; it never receives clipboard read access. */
export async function copyFromPage(port: MessagePort, message: Extract<FrameUp, { type: "copy" }>, consumeGesture: FrameGestureCheck = fallbackGestureCheck): Promise<void> {
  try {
    if (typeof message.text !== "string" || message.text.length > 2_000_000 || !consumeGesture(message.credential)) throw new Error(uiText.text("workbench.plugin-frame.retry-copy"));
    await navigator.clipboard.writeText(message.text);
    port.postMessage({ type: "copied", id: message.id } satisfies FrameDown);
  } catch (error) { port.postMessage({ type: "copied", id: message.id, error: error instanceof Error ? error.message : uiText.text("workbench.plugin-frame.copy-failed") } satisfies FrameDown); }
}

/** The frame can open a blank workbench field. It cannot supply its value or submit it. */
export function childMaterialPaste(port: MessagePort, scope: FrameScope) {
  let id = 0, pending: ((text: string | null) => void) | undefined;
  scope.own(() => { pending?.(null); pending = undefined; });
  port.addEventListener("message", (event: MessageEvent<FrameDown>) => {
    const answer = event.data;
    if (answer.type !== "material-pasted" || answer.id !== id) return;
    pending?.(answer.text); pending = undefined;
  });
  return () => new Promise<string | null>(resolve => {
    if (!scope.alive || pending) { resolve(null); return; }
    pending = resolve;
    port.postMessage({ type: "material-paste", id: ++id } satisfies FrameUp);
  });
}

/* ─── Native file handoff & desktop file picker ─── */

function childFilePicker(port: MessagePort, scope: FrameScope, takeCredential?: TakeInteractionCredential) {
  const call = createPortRpc<File[]>(port, scope, raw => {
    const message = raw as FrameDown;
    if (!message || message.type !== "native-file-picked") return null;
    if (message.error) return { id: message.id, error: new Error(message.error) };
    const { file } = message;
    return { id: message.id, resolveValue: file ? [new File([Uint8Array.from(atob(file.bytes_base64), char => char.charCodeAt(0))], file.name)] : [] };
  });
  return (query: string) => call(id => {
    const credential = takeCredential?.();
    port.postMessage({ type: "native-file-pick", id, query, ...(credential ? { credential } : {}) } satisfies FrameUp);
  });
}

export function childNativeFiles(port: MessagePort, scope: FrameScope, takeCredential?: TakeInteractionCredential): NonNullable<UiPageFiles["nativeFiles"]> {
  const call = createPortRpc<void>(port, scope, raw => {
    const message = raw as FrameDown;
    if (!message || message.type !== "native-files-done") return null;
    return { id: message.id, ...(message.error ? { error: new Error(message.error) } : { resolveValue: undefined }) };
  });
  const send = (operation: "copy" | "drag" | "open", paths: readonly string[], itemIds?: readonly string[]) =>
    call(id => {
      const credential = takeCredential?.();
      port.postMessage({ type: "native-files", id, operation, paths, itemIds, ...(credential ? { credential } : {}) } satisfies FrameUp);
    });
  return { copy: paths => send("copy", paths), drag: (paths, ids) => send("drag", paths, ids), open: path => send("open", [path]), pick: childFilePicker(port, scope, takeCredential) };
}

type DesktopFileShell = Window & {
  __TAURI__?: { core?: { invoke<T = void>(name: string, input: Record<string, unknown>): Promise<T> } };
};

/** WKWebView installs desktop IPC in the main window. The workbench also mounts pages inside its own side panel. */
export function nativeFileInvoke() {
  const frame = window.frameElement;
  const shell = frame?.matches("#side-panel iframe[data-side-frame]")
    && frame.ownerDocument.defaultView === window.top
    ? frame.ownerDocument.defaultView : window;
  return (shell as DesktopFileShell | null)?.__TAURI__?.core?.invoke;
}

const DRAG_OUT_MS = 5_000;
/**
 * One system drag of a page's files without a press of its own: for a row the person is dragging still, which the workbench saw reach the
 * edge of the window. It is good for nothing else, once, and not for long (S-30). In a browser there is none to give.
 */
export function dragOutLeave(now = () => performance.now()) {
  let until = 0;
  return {
    give(): boolean { if (!nativeFileInvoke()) return false; until = now() + DRAG_OUT_MS; return true; },
    take(): boolean { const good = now() < until; until = 0; return good; },
  };
}

/**
 * IPC stays in the trusted shell. The child can name only relative files owned by its active installation, and the window
 * never holds a file path: with its own session and grant the page registers this one operation on these files with the Host, and
 * the shell then asks the Host for exactly them, with the route and page id given here (PG-113).
 */
export async function handoffPageFiles(port: MessagePort, scope: FrameScope, pageId: string, route: (path: string) => string,
  message: Extract<FrameUp, { type: "native-files" }>, consumeGesture: FrameGestureCheck = fallbackGestureCheck, dragOut?: ReturnType<typeof dragOutLeave>): Promise<void> {
  try {
    const invoke = nativeFileInvoke();
    if (!invoke || !(message.operation === "drag" && dragOut?.take() || consumeGesture(message.credential)) || !["copy", "drag", "open"].includes(message.operation)) throw new Error(uiText.text("workbench.plugin-frame.retry-file-action"));
    if (message.operation === "open" && (!Array.isArray(message.paths) || message.paths.length !== 1)) throw new Error(uiText.text("workbench.plugin-frame.choose-one-file"));
    if (message.itemIds !== undefined && (!Array.isArray(message.itemIds)
      || message.itemIds.some(id => typeof id !== "string" || id.length > 200))) throw new Error(uiText.text("workbench.plugin-frame.invalid-file-id"));
    scope.assertCurrent();
    const input = { endpoint: route("/api/host/plugin-page-files"), pageId, paths: message.paths };
    await molisWorkRequest(input.endpoint, { body: { operation: message.operation, paths: message.paths }, headers: { "x-molis-plugin-page": pageId }, scope });
    scope.assertCurrent();
    if (message.operation === "open") await invoke("files_open", input);
    else await invoke(message.operation === "copy" ? "files_copy" : "files_drag_out", { ...input, itemIds: message.itemIds });
    if (scope.alive) port.postMessage({ type: "native-files-done", id: message.id } satisfies FrameDown);
  } catch (error) {
    if (scope.alive) port.postMessage({ type: "native-files-done", id: message.id, error: errorMessage(error) } satisfies FrameDown);
  }
}

/** Results and absolute paths stay in the trusted document. Only a real click here releases the selected bytes. */
export function pageFilePicker(port: MessagePort, scope: FrameScope, frame: HTMLIFrameElement, pageId: string, route: (path: string) => string, consumeGesture: FrameGestureCheck = fallbackGestureCheck) {
  let close = () => {};
  scope.own(() => close());
  scope.whenVisible(() => () => close());
  const check = async () => {
    await checkPageGrant(route, pageId, scope);
    scope.assertCurrent();
    if (!scope.visible) throw new Error("View hidden");
  };
  return async (message: Extract<FrameUp, { type: "native-file-pick" }>): Promise<void> => {
    close();
    const lifetime = new AbortController();
    let popup: HTMLDivElement | undefined;
    const finish = (result: Pick<Extract<FrameDown, { type: "native-file-picked" }>, "file" | "error"> = {}) => {
      if (lifetime.signal.aborted) return;
      lifetime.abort(); popup?.remove();
      if (scope.alive) port.postMessage({ type: "native-file-picked", id: message.id, ...result } satisfies FrameDown);
    };
    close = () => finish();
    try {
      const invoke = nativeFileInvoke();
      if (!invoke || !consumeGesture(message.credential) || typeof message.query !== "string") throw new Error(uiText.text("workbench.plugin-frame.retry-file-action"));
      await check();
      const query = message.query.trim();
      const found = query ? await invoke<Array<{ name: string; path: string; folder?: string }>>("shelf_find_files", { query }) : [];
      await check();
      if (lifetime.signal.aborted) return;
      const release = (path: string) => void (async () => {
        await check();
        lifetime.signal.throwIfAborted();
        const selected = await invoke<{ name: string; bytes_base64: string }>("platform_read_selected_file", { path });
        await check(); lifetime.signal.throwIfAborted(); finish({ file: selected });
      })().catch(error => finish({ error: errorMessage(error) }));
      // In a side view the window around lies over it, a toast with the page's own words too: no file leaves by a press on those.
      let refused: ReturnType<typeof watchCover> | undefined;
      const seen = () => {
        const reason = refused?.() ?? null;
        said.hidden = reason === null; said.textContent = reason ? uiText.text(COVER_WORDS[reason]) : "";
        return reason === null;
      };
      const said = document.createElement("p");
      said.setAttribute("role", "status"); said.hidden = true; said.style.cssText = "margin:8px 4px;color:var(--muted)";
      const disable = () => { for (const control of popup?.querySelectorAll<HTMLButtonElement>("[data-native-file-choice],[data-native-file-browse]") ?? []) control.disabled = true; };
      popup = document.createElement("div");
      popup.className = "mw-popover";
      popup.dataset.nativeFilePicker = "";
      popup.setAttribute("role", "dialog");
      popup.setAttribute("aria-label", uiText.text("common.file-picker.add-file"));
      // The picker and a card can be open together. Closing one must leave room for the other.
      const side = sideHostFrame(frame);
      if (side) {
        side.setAttribute("data-needs-picker", "");
        lifetime.signal.addEventListener("abort", () => side.removeAttribute("data-needs-picker"), { once: true });
      }
      const box = frame.getBoundingClientRect();
      popup.style.cssText = `position:fixed;z-index:10000;left:${Math.max(8, Math.min(box.left + 12, innerWidth - 336))}px;top:${Math.max(8, box.top + 44)}px;max-width:calc(100vw - 32px);width:320px;max-height:${Math.min(280, Math.max(120, box.height - 80))}px;overflow:auto;padding:8px;background:var(--popover,var(--paper));color:var(--ink);border:0;border-radius:var(--r-card,12px);box-shadow:var(--lift-3),inset 0 1px 0 var(--edge-highlight,transparent)`;
      const head = document.createElement("div");
      head.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;padding:4px 4px 8px;border-bottom:1px solid var(--line)";
      const label = document.createElement("strong");
      label.textContent = uiText.text("common.file-picker.add-file");
      const cancel = document.createElement("button");
      cancel.type = "button"; cancel.className = "mw-btn mw-btn--ghost mw-btn--sm";
      cancel.textContent = uiText.text("common.control.close"); cancel.dataset.nativeFileCancel = "";
      cancel.addEventListener("click", () => finish());
      const browse = document.createElement("button");
      browse.type = "button"; browse.className = "mw-btn mw-btn--ghost mw-btn--sm";
      browse.textContent = uiText.text("common.file-picker.choose-in-finder"); browse.dataset.nativeFileBrowse = "";
      browse.addEventListener("click", event => {
        if (!event.isTrusted || lifetime.signal.aborted || !seen()) return;
        disable();
        void (async () => {
          await check();
          const chosen = await invoke<{ name: string; path: string } | null>("platform_choose_file", {});
          if (!chosen) { finish(); return; }
          release(chosen.path);
        })().catch(error => finish({ error: errorMessage(error) }));
      });
      const actions = document.createElement("div");
      actions.style.cssText = "display:flex;align-items:center;gap:4px";
      actions.append(browse, cancel); head.append(label, actions); popup.append(head, said);
      if (!found.length) {
        const empty = document.createElement("p");
        empty.style.cssText = "margin:8px 4px;color:var(--muted)";
        empty.textContent = uiText.text("common.file-picker.no-match");
        popup.append(empty);
      }
      for (const file of found) {
        const button = document.createElement("button");
        button.type = "button"; button.className = "mw-menu__item"; button.dataset.nativeFileChoice = "";
        button.style.cssText = "margin-top:4px;overflow-wrap:anywhere;display:block;text-align:start";
        const name = document.createElement("span"); name.textContent = file.name; button.append(name);
        if (file.folder) {
          const folder = document.createElement("span");
          folder.style.cssText = "display:block;color:var(--muted);font-size:.86em";
          folder.textContent = file.folder; button.append(folder);
        }
        button.addEventListener("click", event => {
          if (!event.isTrusted || lifetime.signal.aborted || !seen()) return;
          disable(); release(file.path);
        });
        popup.append(button);
      }
      document.addEventListener("keydown", event => { if (event.key === "Escape") finish(); }, { signal: lifetime.signal });
      document.body.append(popup);
      const shown = popup;
      refused = watchCover(document, () => [shown], { signal: lifetime.signal, fresh: true });
    } catch (error) { finish({ error: errorMessage(error) }); }
  };
}
