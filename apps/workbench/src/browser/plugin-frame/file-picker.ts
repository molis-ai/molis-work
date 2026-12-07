import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { fallbackGestureCheck, type FrameGestureCheck } from "./interaction-credential.js";
import { nativeFileInvoke } from "./native-files.js";
import type { FrameDown, FrameScope, FrameUp, Translate } from "./types.js";

/** Results and absolute paths stay in the trusted document. Only a real click here releases the selected bytes. */
export function pageFilePicker(port: MessagePort, scope: FrameScope, frame: HTMLIFrameElement, pageId: string, route: (path: string) => string, _translate: Translate, consumeGesture: FrameGestureCheck = fallbackGestureCheck) {
  let close = () => {};
  scope.own(() => close());
  scope.whenVisible(() => () => close());
  const check = async () => {
    await molisWorkRequest(route("/api/host/plugin-page-check"), { body: {}, headers: { "x-molis-plugin-page": pageId }, scope });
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
      if (!invoke || !consumeGesture(message.credential) || typeof message.query !== "string" || message.query.length > 200) throw new Error(uiText.text("workbench.plugin-frame.retry-file-action"));
      if (message.query.trim().length < 2) { finish(); return; }
      await check();
      const found = await invoke<Array<{ name: string; path: string; folder?: string }>>("shelf_find_files", { query: message.query.trim() });
      await check();
      if (lifetime.signal.aborted) return;
      const release = (path: string) => void (async () => {
        await check();
        lifetime.signal.throwIfAborted();
        const selected = await invoke<{ name: string; bytes_base64: string }>("platform_read_selected_file", { path });
        await check(); lifetime.signal.throwIfAborted(); finish({ file: selected });
      })().catch(error => finish({ error: error instanceof Error ? error.message : String(error) }));
      const disable = () => { for (const control of popup?.querySelectorAll<HTMLButtonElement>("[data-native-file-choice],[data-native-file-browse]") ?? []) control.disabled = true; };
      popup = document.createElement("div");
      popup.className = "mw-popover";
      popup.dataset.nativeFilePicker = "";
      popup.setAttribute("role", "dialog");
      popup.setAttribute("aria-label", uiText.text("common.file-picker.add-file"));
      const box = frame.getBoundingClientRect();
      popup.style.cssText = `position:fixed;z-index:10000;left:${Math.max(8, box.left + 12)}px;top:${Math.max(8, box.top + 44)}px;max-width:calc(100vw - 32px);width:320px;max-height:${Math.min(280, Math.max(120, box.height - 80))}px;overflow:auto;padding:8px;background:var(--popover,var(--paper));color:var(--ink);border:1px solid var(--control-border);border-radius:var(--r-card,12px);box-shadow:var(--lift-3),inset 0 1px 0 var(--edge-highlight,transparent)`;
      const head = document.createElement("div");
      head.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;padding:4px 4px 8px;border-bottom:1px solid var(--line)";
      const label = document.createElement("strong");
      label.textContent = uiText.text("common.file-picker.add-file");
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.className = "mw-btn mw-btn--ghost mw-btn--sm";
      cancel.textContent = uiText.text("common.control.close");
      cancel.dataset.nativeFileCancel = "";
      cancel.addEventListener("click", () => finish());
      // The system's own chooser, for a file the search does not find (BLIND-07).
      const browse = document.createElement("button");
      browse.type = "button";
      browse.className = "mw-btn mw-btn--ghost mw-btn--sm";
      browse.textContent = uiText.text("common.file-picker.choose-in-finder");
      browse.dataset.nativeFileBrowse = "";
      browse.addEventListener("click", event => {
        if (!event.isTrusted || lifetime.signal.aborted) return;
        disable();
        void (async () => {
          await check();
          const chosen = await invoke<{ name: string; path: string } | null>("platform_choose_file", {});
          if (!chosen) { finish(); return; }
          release(chosen.path);
        })().catch(error => finish({ error: error instanceof Error ? error.message : String(error) }));
      });
      const actions = document.createElement("div");
      actions.style.cssText = "display:flex;align-items:center;gap:4px";
      actions.append(browse, cancel);
      head.append(label, actions);
      popup.append(head);
      if (!found.length) {
        const empty = document.createElement("p");
        empty.style.cssText = "margin:8px 4px;color:var(--muted)";
        empty.textContent = uiText.text("common.file-picker.no-match");
        popup.append(empty);
      }
      for (const file of found.slice(0, 12)) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "mw-menu__item";
        button.dataset.nativeFileChoice = "";
        button.style.cssText = "margin-top:4px;overflow-wrap:anywhere;display:block;text-align:start";
        const name = document.createElement("span");
        name.textContent = file.name;
        button.append(name);
        // Two files of one name are told apart by the folder they are in (BLIND-07).
        if (file.folder) {
          const folder = document.createElement("span");
          folder.style.cssText = "display:block;color:var(--muted);font-size:.86em";
          folder.textContent = file.folder;
          button.append(folder);
        }
        button.addEventListener("click", event => {
          if (!event.isTrusted || lifetime.signal.aborted) return;
          disable();
          release(file.path);
        });
        popup.append(button);
      }
      document.addEventListener("keydown", event => { if (event.key === "Escape") finish(); }, { signal: lifetime.signal });
      document.body.append(popup);
    } catch (error) { finish({ error: error instanceof Error ? error.message : String(error) }); }
  };
}
