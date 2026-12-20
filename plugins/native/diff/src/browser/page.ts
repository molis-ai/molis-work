import { bindDiffFolds, isAbort, requiredQuery, revealDiffFold } from "@molis-ai/molis-work-plugin-sdk/browser";
import { createPageWork } from "@molis-ai/molis-work-plugin-sdk/page-work";
import type {} from "@molis-ai/molis-work-plugin-sdk";
import type { DiffMode } from "@molis-ai/molis-work-plugin-sdk/diff-view";
import type { DiffInputGroup } from "../comparison.js";
import { drawComparison, patchOf } from "./comparison.js";
import { renderDiffStage, renderOpenMaterials, renderSources, renderTools } from "./workbench.js";
import type { Host, StateAnswer } from "./types.js";

const uiText = globalThis.t;

const required = requiredQuery(selector => `Diff page: ${selector} is missing`);

const LAYOUT_KEY = "molis-diff-layout";
/** Side by side needs two readable columns of code. */
const SPLIT_FROM = 680;

/**
 * Diff's page: the comparison of the change being looked at, drawn from its saved data. It is read when the page is shown, when
 * Refresh is chosen, when the Host says it changed (`host.onRefresh`) and when another file of the change is chosen.
 * Open materials brings the file reader alongside the comparison.
 *
 * Two pinned files, a Coding round and a Git change can each have something to compare at once. Until the person chooses, the page
 * shows the one fixed last, since that is what they have just come from; a choice holds while the page is open.
 */
export function diffPage(host: Host): void {
  const root = host.root;
  const lifetime = host.mountPluginClient(root);
  if (!lifetime) return;
  renderDiffStage(host);
  const work = createPageWork(root);
  const reload = required<HTMLButtonElement>(root, "[data-companion-refresh]"), body = required(root, "[data-companion-content]"), note = required(root, "[data-companion-status]");
  const sources = required(root, "[data-diff-sources]");
  let read = 0, view: AbortSignal | undefined, index = 0, chosen: DiffInputGroup | undefined;
  let layout: DiffMode = "unified", shown: StateAnswer | undefined, drawn = "", tools: HTMLElement | undefined;
  const opened = new Set<string>();
  try { if (localStorage.getItem(LAYOUT_KEY) === "split") layout = "split"; } catch { /* storage refused: start unified */ }

  const narrow = () => window.innerWidth < SPLIT_FROM;
  const paintTools = () => {
    if (!tools || !shown) return;
    tools.querySelectorAll<HTMLElement>("[data-diff-layout]").forEach(button => button.setAttribute("aria-pressed", String(button.dataset.diffLayout === layout)));
    const layouts = tools.querySelector<HTMLElement>("[data-diff-layouts]"), copy = tools.querySelector<HTMLElement>("[data-diff-copy]");
    if (layouts) layouts.hidden = narrow() || !shown.view.rows.length;
    if (copy) copy.hidden = !patchOf(shown.view);
  };
  /** Draws what was read. The same comparison in the same layout is left as it is, with the reader's place and the folds they opened. */
  const draw = () => {
    if (!shown) return;
    const ready = (shown.sources ?? []).filter(source => source.ready).map(source => source.group), current = shown.view.group;
    const switcher = renderSources(ready, current);
    if (sources.innerHTML !== switcher) sources.innerHTML = switcher;
    sources.hidden = !switcher;
    const html = drawComparison(shown.view, narrow() ? "unified" : layout, shown.sources);
    if (html === drawn) { paintTools(); return; }
    drawn = html;
    body.innerHTML = html;
    body.querySelectorAll<HTMLElement>("[data-change-index]").forEach(button => {
      if (Number(button.dataset.changeIndex) === index) button.setAttribute("aria-current", "true");
    });
    opened.forEach(fold => revealDiffFold(body.querySelector(".mw-diff-rows"), fold));
    const bar = body.querySelector(".mw-diff-sides"), empty = shown.view.phase === "waiting" && current !== "change-set" && current !== "git-change-set" ? body.querySelector(".mw-empty") : null;
    empty?.insertAdjacentHTML("beforeend", renderOpenMaterials());
    if (!bar || shown.view.phase !== "ready") return;
    if (!tools) {
      tools = document.createElement("div");
      tools.className = "mw-diff-tools";
      tools.innerHTML = renderTools();
    }
    paintTools();
    bar.append(tools);
  };

  const load = (refreshSignal?: AbortSignal): Promise<void> => work.track(async () => {
    if (!view || !lifetime.visible || view.aborted || refreshSignal?.aborted) return;
    const signal = refreshSignal ? AbortSignal.any([view, refreshSignal]) : view, id = ++read;
    const ask = async (group: DiffInputGroup | undefined, at: number): Promise<StateAnswer | null> => {
      const answer = await molisWorkRequest<StateAnswer>(host.pluginRoute(`/state?change_index=${at}${group ? `&group=${group}` : ""}`), { signal, fallback: uiText.text("diff.error.unreadable") });
      lifetime.assertCurrent(signal);
      return id === read ? answer : null;
    };
    // Said only when it takes long enough to wonder, and never over a comparison already on show.
    const slow = shown ? 0 : setTimeout(() => { if (id === read) note.textContent = uiText.text("diff.stage.reading"); }, 250);
    try {
      let group = chosen, at = index;
      let state = await ask(group, at);
      if (!state) return;
      if (chosen && !state.sources?.some(source => source.group === chosen && source.ready)) {
        chosen = undefined;
        at = 0;
      }
      const latest = [...state.sources ?? []].filter(source => source.ready).sort((a, b) => (b.pinned_at ?? "").localeCompare(a.pinned_at ?? ""))[0]?.group;
      if (!chosen && latest && latest !== state.view.group) {
        group = latest;
        state = await ask(group, at);
        if (!state) return;
      }
      // When a new turn has fewer changed files than the index last selected (especially 1 file where the switcher is hidden), fall back to the first file.
      if (at > 0 && state.view?.phase === "unavailable" && state.view.group === "change-set"
        && Array.isArray(state.view.files) && state.view.files.length > 0 && at >= state.view.files.length) {
        at = 0;
        state = await ask(group, at);
        if (!state) return;
      }
      const same = (answer: StateAnswer | undefined) => JSON.stringify([answer?.view.group, answer?.view.before, answer?.view.after]);
      if (at !== index || same(shown) !== same(state)) { opened.clear(); drawn = ""; tools = undefined; }
      index = at;
      shown = state;
      draw();
      note.textContent = "";
    } catch (error) {
      if (!signal.aborted && !isAbort(error) && lifetime.visible && id === read) {
        body.replaceChildren();
        shown = undefined; drawn = "";
        molisWorkRequest.show(note, error, uiText.text("diff.error.unreadable"), { retry: () => void load() });
      }
    } finally { clearTimeout(slow); }
  });

  const setLayout = (next: DiffMode) => {
    if (next === layout) return;
    layout = next;
    try { localStorage.setItem(LAYOUT_KEY, layout); } catch { /* storage refused: the choice lasts for this page */ }
    draw();
    tools?.querySelector<HTMLElement>(`[data-diff-layout="${layout}"]`)?.focus({ preventScroll: true });
  };
  bindDiffFolds(body, { signal: lifetime.signal, onReveal: fold => opened.add(fold) });
  lifetime.listen(root, "click", event => {
    const at = (selector: string) => (event.target as Element).closest<HTMLElement>(selector);
    const file = at('[data-action="code.show-file"]'), source = at("[data-diff-source]"), mode = at("[data-diff-layout]"), copy = at("[data-diff-copy]");
    if (at("[data-companion-open]")) host.messages.send({ type: "molis:side-open", tab: "files", focus: true });
    else if (file) { index = Number(file.dataset.changeIndex); opened.clear(); void load(); }
    else if (source) { chosen = source.dataset.diffSource as DiffInputGroup; index = 0; opened.clear(); void load(); }
    else if (mode) setLayout(mode.dataset.diffLayout === "split" ? "split" : "unified");
    else if (copy && shown) void window.molisCopy?.(copy, patchOf(shown.view), { done: uiText.text("diff.copy.done"), failed: uiText.text("diff.copy.failed") });
    else if (at("[data-companion-refresh]")) void work.press(reload, () => load());
  });
  // A pane made narrower or wider takes the layout that fits it.
  lifetime.listen(window, "resize", draw);
  // The first showing reads here; later ones come as the Host's `visible` refresh (Manifest `revalidate_on_visible`).
  let first = true, stale = false;
  lifetime.whenVisible(signal => {
    view = signal;
    if (first || stale) { first = stale = false; void load(); }
    return () => { read++; };
  });
  const stop = host.onRefresh?.(({ signal }) => {
    if (!lifetime.visible) { stale = true; return; }
    return load(signal);
  });
  if (stop) lifetime.own(stop);
}
