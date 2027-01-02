import type { UiClientScope, UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import { accessLost, isAbort, pluginRequest, readStoredText, requiredQuery, writeStoredText } from "@molis-ai/molis-work-plugin-sdk/browser";
import { alignSplitRows, unifiedPatch, type DiffMode } from "@molis-ai/molis-work-plugin-sdk/diff-view";
import { createPageWork } from "@molis-ai/molis-work-plugin-sdk/page-work";
import { mountPluginStage, renderButton, renderMenuItem, renderPageHead } from "@molis-ai/molis-work-plugin-sdk/ui";
import type {} from "@molis-ai/molis-work-plugin-sdk";
import { drawComparison } from "./reader.js";
import { colourRows, readerFolds } from "./rows.js";
import { SOURCE_KEY, type DiffInputGroup, type DiffSource, type DiffView } from "../comparison.js";

/** The mounted root's lifetime (packages/ui-host client-lifecycle): what the page uses of it. */
interface Lifetime extends Pick<UiClientScope, "alive" | "visible" | "signal" | "own" | "whenVisible" | "assertCurrent"> {
  listen(target: EventTarget, name: string, callback: (event: Event) => void): void;
}
/** What the workbench hands Diff's client: the page's root and the shared host fields it uses. */
interface Host extends Pick<UiPluginClientHost<HTMLElement>, "bindDirectoryPage" | "onRefresh" | "pluginId" | "messages"> {
  readonly root: HTMLElement;
  mountPluginClient(root: Element): Lifetime | null;
  /** A path under this plugin's own routes. */
  pluginRoute(path: string): string;
}
interface StateAnswer { readonly view: DiffView; readonly sources?: readonly DiffSource[] }

const uiText = globalThis.t;
const required = requiredQuery(selector => `Diff page: ${selector} is missing`);
const LAYOUT_KEY = "molis-diff-layout";
/** Side by side needs two readable columns of code. */
const SPLIT_FROM = 680;
const ROW = ".mw-diff-rows > li[data-kind]";
/** Remember the line while it is being read. By the resize event the old columns have already wrapped at the new width. */
function readingPlace(scroller: HTMLElement, firstVisible = false) {
  if (!scroller.scrollTop) return;
  const box = scroller.getBoundingClientRect();
  // A resize can also change how many rows fit. Anchor the first line, even under the sticky bar.
  // A deliberate layout change keeps the row in the middle of the reader's attention.
  if (firstVisible) {
    const first = document.elementsFromPoint(box.left + box.width / 2, box.top + 0.5)
      .find(element => element.matches(ROW) && scroller.contains(element));
    if (first) return { row: first, top: first.getBoundingClientRect().top };
  }
  const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  const row = hit?.closest(ROW) ?? hit?.closest(".mw-diff-fold")?.previousElementSibling;
  return row && scroller.contains(row) ? { row, top: row.getBoundingClientRect().top } : undefined;
}

/** Fold buttons have no source row. Folded lines still do. */
function matchingRow(body: HTMLElement, rows: DiffView["rows"], mode: DiffMode, row: Element, fromLeft: boolean): number {
  const at = [...body.querySelectorAll(ROW)].indexOf(row);
  if (at < 0) return -1;
  if (body.querySelector(".mw-diff")?.getAttribute("data-mode") === mode) return at;
  const pairs = alignSplitRows(rows);
  if (mode === "split") return pairs.findIndex(pair => pair.left === rows[at] || pair.right === rows[at]);
  const pair = pairs[at];
  return pair ? rows.findIndex(line => line === (fromLeft ? pair.left : pair.right ?? pair.left)) : -1;
}
const readySources = (state: StateAnswer): readonly DiffSource[] => (state.sources ?? []).filter(source => source.ready);
const comparisonKey = (answer: StateAnswer | undefined): string => JSON.stringify([answer?.view.group, answer?.view.before, answer?.view.after]);

/** The shown change as a patch to paste elsewhere; empty when the two sides are the same. */
const patchOf = (view: DiffView): string => view.after ? unifiedPatch(view.rows, { path: view.after.path, created: view.created, removed: view.removed }) : "";

/** Only the empty state leads with materials. A comparison keeps its own copy action in the same place. */
function renderDiffStage(root: HTMLElement, pluginId: string): void {
  root.dataset.companion = pluginId;
  const refresh = uiText.text("diff.stage.refresh"), materials = uiText.text("diff.stage.open-materials");
  const actions = `<div class="mw-toggle-group" data-slot="toggle-group" data-view-switch role="group" aria-label="${uiText("diff.source.label")}" data-diff-sources hidden></div>
    ${renderButton({ label: refresh, icon: "refresh", iconOnly: true, variant: "ghost", attrs: { "data-companion-refresh": true, title: refresh } })}
    ${renderButton({ label: materials, icon: "file", size: "md", attrs: { "data-companion-open": "materials" } })}
    ${renderButton({ label: uiText.text("diff.copy.action"), icon: "copy", variant: "secondary", size: "md", attrs: { "data-diff-copy": true, title: uiText.text("diff.copy.hint") } })}`;
  const items = renderMenuItem({ label: materials, iconName: "folder", attrs: { "data-diff-materials": true } })
    + renderMenuItem({ label: refresh, iconName: "refresh", attrs: { "data-diff-refresh": true } });
  const title = uiText.text("diff.directory.name");
  mountPluginStage(root, { dataset: "coding-companion", label: title,
    body: `<div class="plugin-stage-list diff-reader" data-companion-list data-stage-measure="wide">
      ${renderPageHead({ directory: true, title, actions, className: "diff-head", more: { id: "diff-page-more", help: true, items } })}
      <p data-companion-status role="status"></p><div data-companion-content></div></div>` });
}

/** The kinds of input that have something to compare, to go between; with one there is nothing to choose. */
const renderSources = (ready: readonly DiffInputGroup[], current: DiffInputGroup | null): string => ready.length < 2 ? "" : ready.map(group =>
  `<button class="mw-toggle" type="button" aria-pressed="${group === current}" data-diff-source="${group}">${uiText(SOURCE_KEY[group])}</button>`).join("");

/**
 * Diff's page: the comparison of the change being looked at, drawn from its saved data. It is read when the page is shown, when
 * Refresh is chosen, when the Host says it changed (`host.onRefresh`) and when another file of the change is chosen.
 * Open materials brings the file reader alongside the comparison.
 *
 * Two pinned files, a Coding round and a Git change can each have something to compare at once. Until the person chooses, the page
 * shows the one fixed last, since that is what they have just come from; a choice holds while the page is open.
 */
export function diffPage(host: Host): void {
  host.bindDirectoryPage?.({ capability_id: "diff.directory.list", title: globalThis.t.text("diff.directory.name") });
  const root = host.root;
  const lifetime = host.mountPluginClient(root);
  if (!lifetime) return;
  renderDiffStage(root, host.pluginId);
  const work = createPageWork(root);
  const request = pluginRequest(host, { fallback: () => uiText.text("diff.error.unreadable") });
  const reload = required<HTMLButtonElement>(root, "[data-companion-refresh]"), body = required(root, "[data-companion-content]"), note = required(root, "[data-companion-status]");
  const sources = required(root, "[data-diff-sources]");
  const menu = root.querySelector<HTMLElement>("#diff-page-more");
  // The shared menu moves focus among enabled commands. A command already in the header must not take a hidden stop.
  if (menu) lifetime.listen(menu, "beforetoggle", () => {
    required<HTMLButtonElement>(menu, "[data-diff-refresh]").disabled = reload.checkVisibility();
    required<HTMLButtonElement>(menu, "[data-diff-materials]").disabled = required(root, "[data-companion-open]").checkVisibility();
  });
  let read = 0, view: AbortSignal | undefined, index = 0, chosen: DiffInputGroup | undefined;
  let layout: DiffMode = readStoredText(LAYOUT_KEY) === "split" ? "split" : "unified", drawn = "", lastFile = 0;
  let shown: (StateAnswer & { index: number; patch: string }) | undefined;
  // The header survives navigation. Copy feedback, including a pending clipboard reply, belongs only to the pressed button.
  let feedback: { button: HTMLElement; idle: HTMLElement } | undefined;
  const clearFeedback = () => {
    if (!feedback) return;
    const { button, idle } = feedback;
    feedback = undefined;
    const focused = button.matches(":focus");
    button.replaceWith(idle);
    if (focused) idle.focus({ preventScroll: true });
  };
  let switching = false;
  const setSwitching = (next: boolean) => {
    if (next === switching) return;
    switching = next;
    if (next) clearFeedback();
    required<HTMLButtonElement>(root, "[data-diff-copy]").disabled = next;
  };
  const folds = readerFolds(body, lifetime.signal);
  const scroller = required<HTMLElement>(root, "[data-companion-list]");
  // A split pair has one screen position but may represent two distant unified lines.
  let reading: ReturnType<typeof readingPlace>, leftRow: Element | undefined, width = window.innerWidth;
  lifetime.listen(scroller, "scroll", () => {
    if (width !== window.innerWidth) return;
    reading = readingPlace(scroller, true);
    if (leftRow && reading?.row !== leftRow && readingPlace(scroller)?.row !== leftRow) leftRow = undefined;
  });
  const restore = (row: Element | undefined, top: number) => {
    if (row) scroller.scrollTop += row.getBoundingClientRect().top - top;
    reading = readingPlace(scroller, true);
  };

  const narrow = () => window.innerWidth < SPLIT_FROM;
  /** Draws what was read. The same comparison in the same layout is left as it is, with the reader's place and the folds they opened. */
  const draw = () => {
    if (!shown) return;
    const switcher = renderSources(readySources(shown).map(source => source.group), shown.view.group);
    if (sources.innerHTML !== switcher) {
      const active = sources.querySelector?.<HTMLElement>("[data-diff-source]:focus")?.dataset.diffSource;
      sources.innerHTML = switcher;
      if (active) sources.querySelector<HTMLElement>(`[data-diff-source="${active}"]`)?.focus({ preventScroll: true });
    }
    sources.hidden = !switcher;
    const mode = narrow() ? "unified" : layout;
    const html = drawComparison(shown.view, shown.index, mode, shown.sources);
    const resized = width !== window.innerWidth;
    width = window.innerWidth;
    if (html === drawn) {
      if (resized && reading) restore(reading.row, reading.top);
      return;
    }
    const place = drawn ? (resized ? reading : readingPlace(scroller)) : undefined;
    const fromLeft = !!place && (place.row === leftRow || place.row.getAttribute("data-kind") === "delete");
    const target = place ? matchingRow(body, shown.view.rows, mode, place.row, fromLeft) : -1;
    leftRow = undefined;
    reading = undefined;
    drawn = html;
    body.innerHTML = html;
    colourRows(body, shown.view, mode);
    folds.restore();
    if (place && target >= 0) {
      const row = body.querySelectorAll(ROW)[target];
      if (mode === "split" && fromLeft) leftRow = row;
      restore(row, place.top);
    }
  };

  const load = (refreshSignal?: AbortSignal): Promise<void> => work.track(async () => {
    if (!view || !lifetime.visible || view.aborted || refreshSignal?.aborted) return;
    const signal = refreshSignal ? AbortSignal.any([view, refreshSignal]) : view, id = ++read;
    const ask = async (group: DiffInputGroup | undefined, at: number): Promise<StateAnswer | null> => {
      const answer = await request<StateAnswer>("GET", `/state?change_index=${at}${group ? `&group=${group}` : ""}`, undefined, signal);
      lifetime.assertCurrent(signal);
      return id === read ? answer : null;
    };
    setSwitching(!!shown && (shown.index !== index || !!chosen && chosen !== shown.view.group));
    if (switching && shown) {
      const name = chosen && chosen !== shown.view.group ? uiText.text(SOURCE_KEY[chosen]) : shown.view.files[index]?.path;
      note.textContent = name ? uiText.text("diff.stage.switching", { name }) : uiText.text("diff.stage.reading");
    } else if (shown) note.textContent = "";
    const slow = shown ? 0 : setTimeout(() => { if (id === read) note.textContent = uiText.text("diff.stage.reading"); }, 250);
    try {
      let group = chosen, at = index;
      let state = await ask(group, at);
      if (!state) return;
      const ready = readySources(state);
      const lostSource = chosen !== undefined && !ready.some(source => source.group === chosen);
      if (lostSource) {
        chosen = undefined;
        index = at = 0;
      }
      const latest = [...ready].sort((a, b) => (b.pinned_at ?? "").localeCompare(a.pinned_at ?? ""))[0]?.group;
      // With nothing else ready, show what the project's default is missing on this same refresh.
      if (!chosen && (latest ? latest !== state.view.group : lostSource)) {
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
      const patch = patchOf(state.view);
      root.dataset.diffContent = !state.view.after ? "empty" : patch ? "patch" : "read";
      if (at !== shown?.index || patch !== shown.patch || comparisonKey(shown) !== comparisonKey(state)) {
        clearFeedback();
        folds.clear();
        drawn = "";
        reading = undefined;
        scroller.scrollTop = 0;
      }
      if (state.view.group === "change-set") lastFile = at;
      index = at;
      shown = { ...state, index: at, patch };
      draw();
      note.textContent = "";
    } catch (error) {
      if (!signal.aborted && !isAbort(error) && lifetime.visible && id === read) {
        // The comparison on screen was read before: it stays, with the reader's place in it.
        if (accessLost(error)) {
          body.replaceChildren();
          shown = undefined; drawn = ""; reading = undefined; root.dataset.diffContent = "empty";
          clearFeedback();
        }
        molisWorkRequest.show(note, error, uiText.text("diff.error.unreadable"), { retry: () => void load() });
      }
    } finally {
      clearTimeout(slow);
      if (id === read && switching) {
        setSwitching(false);
        if (signal.aborted) note.textContent = "";
      }
    }
  });

  const setLayout = (next: DiffMode) => {
    if (next === layout) return;
    layout = next;
    writeStoredText(LAYOUT_KEY, layout);
    draw();
    body.querySelector<HTMLElement>(`[data-diff-layout="${layout}"]`)?.focus({ preventScroll: true });
  };
  let first = true, stale = false;
  const selectSource = (group: DiffInputGroup) => {
    // A click on the visible list belongs to that source even while another source is loading.
    // Reopening the same source from the directory keeps its last file, including a pending choice.
    index = group === chosen ? index : group === shown?.view.group ? shown.index : group === "change-set" ? lastFile : 0;
    chosen = group;
    // Selection can arrive while the directory is handing this page back to its visible lifetime.
    if (!view || view.aborted || !lifetime.visible) { stale = true; return; }
    void load();
  };
  lifetime.listen(root, "molis-work:select-item", event => {
    const group = (event as CustomEvent<{ view?: string }>).detail?.view;
    if (group === "snapshots" || group === "change-set" || group === "git-change-set") {
      event.preventDefault();
      selectSource(group);
    }
  });
  lifetime.listen(root, "click", event => {
    const at = (selector: string) => (event.target as Element).closest<HTMLElement>(selector);
    const file = at('[data-action="code.show-file"]'), source = at("[data-diff-source]"), mode = at("[data-diff-layout]"), copy = at("[data-diff-copy]");
    const step = at("[data-diff-step]");
    if (at("[data-companion-open]") || at("[data-diff-materials]")) host.messages.send({ type: "molis:side-open", tab: "files", focus: true });
    else if ((file || step) && shown) {
      const next = file ? Number(file.dataset.changeIndex) : shown.index + Number(step?.dataset.diffStep);
      if (!shown.view.files[next]) return;
      chosen = shown.view.group ?? undefined;
      index = next;
      const control = step ?? body.querySelector<HTMLElement>("#diff-choose");
      const loading = load(), ticket = read;
      void loading.then(() => {
        if (ticket !== read || !lifetime.visible || !control || control.isConnected || document.activeElement !== document.body) return;
        const repeat = step && body.querySelector<HTMLElement>(`[data-diff-step="${step.dataset.diffStep}"]:not(:disabled)`);
        (repeat ?? body.querySelector<HTMLElement>("#diff-choose"))?.focus({ preventScroll: true });
      });
    }
    else if (source) selectSource(source.dataset.diffSource as DiffInputGroup);
    else if (mode) setLayout(mode.dataset.diffLayout === "split" ? "split" : "unified");
    else if (copy && shown?.patch && !switching) {
      feedback ??= { button: copy, idle: copy.cloneNode(true) as HTMLElement };
      void window.molisCopy?.(copy, shown.patch, { done: uiText.text("diff.copy.done"), failed: uiText.text("diff.copy.failed") });
    }
    else if (at("[data-companion-refresh]") || at("[data-diff-refresh]")) void work.press(reload, () => load());
  });
  // A pane made narrower or wider takes the layout that fits it.
  lifetime.listen(window, "resize", draw);
  // The first showing reads here; later ones come as the Host's `visible` refresh (Manifest `revalidate_on_visible`).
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
