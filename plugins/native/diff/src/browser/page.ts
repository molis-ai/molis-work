import { requiredQuery } from "@molis-ai/molis-work-plugin-sdk/browser";
import type {} from "@molis-ai/molis-work-plugin-sdk";
import type { Host, StateAnswer } from "./types.js";

const uiText = globalThis.t;

const required = requiredQuery(selector => `Diff page: ${selector} is missing`);

/**
 * Diff's page: the comparison of the change being looked at, drawn by the Host. It is read when the page is shown, when
 * Refresh is chosen and when another file of the change is chosen; a link to another plugin opens that plugin.
 */
export function diffPage(host: Host): void {
  const root = host.root;
  if (!(root instanceof HTMLElement) || !root.matches("[data-companion]")) return;
  const lifetime = host.mountPluginClient(root);
  if (!lifetime) return;
  const reload = required<HTMLButtonElement>(root, "[data-companion-refresh]"), body = required(root, "[data-companion-content]"), note = required(root, "[data-companion-status]");
  const spin = required(reload, ".mw-spinner");
  let read = 0, view: AbortSignal | undefined, index = 0;
  const busy = (value: boolean) => { reload.disabled = value; spin.hidden = !value; body.setAttribute("aria-busy", String(value)); };
  const load = async (refreshSignal?: AbortSignal) => {
    if (!view || !lifetime.visible || view.aborted || refreshSignal?.aborted) return;
    const signal = refreshSignal ? AbortSignal.any([view, refreshSignal]) : view, id = ++read;
    let selected = index;
    busy(true); note.textContent = uiText.text("diff.stage.reading");
    try {
      let state = await molisWorkRequest<StateAnswer>(host.pluginRoute(`/state?change_index=${selected}`), { signal, fallback: uiText.text("diff.error.unreadable") });
      lifetime.assertCurrent(signal);
      if (id !== read) return;
      // When a new turn has fewer changed files than the index last selected (especially 1 file where the switcher is hidden), fall back to the first file.
      if (selected > 0 && state.view?.phase === "unavailable" && state.view.group === "change-set"
        && Array.isArray(state.view.files) && state.view.files.length > 0 && selected >= state.view.files.length) {
        index = 0;
        selected = 0;
        state = await molisWorkRequest<StateAnswer>(host.pluginRoute("/state?change_index=0"), { signal, fallback: uiText.text("diff.error.unreadable") });
        lifetime.assertCurrent(signal);
        if (id !== read) return;
      }
      body.innerHTML = state.html ?? "";
      body.querySelectorAll<HTMLElement>("[data-change-index]").forEach(button => button.setAttribute("aria-pressed", String(Number(button.dataset.changeIndex) === selected)));
      note.textContent = "";
    } catch (error) {
      if (!signal.aborted && lifetime.visible && id === read) {
        body.replaceChildren();
        molisWorkRequest.show(note, error); note.append(document.createTextNode(uiText.text("diff.stage.retry")));
      }
    } finally {
      if (!signal.aborted && lifetime.alive && id === read) busy(false);
    }
  };
  lifetime.listen(root, "click", event => {
    const target = event.target as Element, file = target.closest<HTMLElement>('[data-action="diff.show-file"]'), open = target.closest<HTMLElement>("[data-companion-open]");
    if (open) host.openPlugin?.(open.dataset.companionOpen ?? "");
    else if (file) { index = Number(file.dataset.changeIndex); void load(); }
    else if (target.closest("[data-companion-refresh]")) void load();
  });
  let opened = false, deferred: AbortSignal | undefined;
  lifetime.whenVisible(signal => {
    view = signal;
    if (!opened || deferred && !deferred.aborted) { opened = true; void load(deferred?.aborted ? undefined : deferred); }
    deferred = undefined;
    return () => { read++; busy(false); };
  });
  lifetime.own(host.onRefresh(({ target, signal }) => {
    if (signal.aborted || target?.topics && !target.topics.some(topic => topic === "self" || topic === "view:browse" || topic === "view:comparison")) return;
    if (!view || view.aborted || !lifetime.visible) { deferred = signal; return; }
    return load(signal);
  }));
}
