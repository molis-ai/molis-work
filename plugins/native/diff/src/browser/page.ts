import { isAbort, requiredQuery } from "@molis-ai/molis-work-plugin-sdk/browser";
import type {} from "@molis-ai/molis-work-plugin-sdk";
import { drawComparison } from "./comparison.js";
import { renderDiffStage } from "./workbench.js";
import type { Host, StateAnswer } from "./types.js";

const uiText = globalThis.t;

const required = requiredQuery(selector => `Diff page: ${selector} is missing`);

/**
 * Diff's page: the comparison of the change being looked at, drawn from its saved data. It is read when the page is shown, when
 * Refresh is chosen, when the Host says it changed (`host.onRefresh`) and when another file of the change is chosen.
 * Open materials brings the file reader alongside the comparison.
 */
export function diffPage(host: Host): void {
  const root = host.root;
  const lifetime = host.mountPluginClient(root);
  if (!lifetime) return;
  renderDiffStage(host);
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
      body.innerHTML = drawComparison(state.view);
      body.querySelectorAll<HTMLElement>("[data-change-index]").forEach(button => button.setAttribute("aria-pressed", String(Number(button.dataset.changeIndex) === selected)));
      note.textContent = "";
    } catch (error) {
      if (!signal.aborted && !isAbort(error) && lifetime.visible && id === read) {
        body.replaceChildren();
        molisWorkRequest.show(note, error, uiText.text("diff.error.unreadable"), { retry: () => void load() });
      }
    } finally {
      if (lifetime.alive && id === read) busy(false);
    }
  };
  lifetime.listen(root, "click", event => {
    const target = event.target as Element, file = target.closest<HTMLElement>('[data-action="code.show-file"]'), open = target.closest<HTMLElement>("[data-companion-open]");
    if (open) host.messages.send({ type: "molis:side-open", tab: "files", focus: true });
    else if (file) { index = Number(file.dataset.changeIndex); void load(); }
    else if (target.closest("[data-companion-refresh]")) void load();
  });
  // The first showing reads here; later ones come as the Host's `visible` refresh (Manifest `revalidate_on_visible`).
  let first = true, stale = false;
  lifetime.whenVisible(signal => {
    view = signal;
    if (first || stale) { first = stale = false; void load(); }
    return () => { read++; busy(false); };
  });
  const stop = host.onRefresh?.(({ signal }) => {
    if (!lifetime.visible) { stale = true; return; }
    return load(signal);
  });
  if (stop) lifetime.own(stop);
}
