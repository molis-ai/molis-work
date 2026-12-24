import { createImeGuard } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { ProjectBriefSummary } from "../../arrival/project-brief.js";
import type { Host } from "../assistant/types.js";
import { createAssistant } from "../assistant/island.js";
import { mountAttention } from "../shell/attention.js";
import type { ShellUi } from "../shell/ports.js";

/** The arrival frame loads the design system's motion client before either page. */
export interface ArrivalMotion {
  still(): boolean;
  arrive(element: Element | null, frames: Keyframe[], options: KeyframeAnimationOptions): Animation | null;
  cascade(elements: Element[], options: { delay: number; step: number }): void;
  mountCaption(element: Element | null): void;
  typeWordmark(element: Element | null, options: { pace: "ritual" | "quick"; delay?: number; onDone?: () => void }): { skip(): void } | null;
  settleWordmark(element: Element | null): void;
  flyTo(from: Element, to: Element, options?: { duration: number }): Promise<unknown>;
}

declare global {
  interface Window {
    molisArrival?: ArrivalMotion;
  }
}

const PERSONAL = "personal";
const CHOOSER_SEARCH_ASSET = "/assets/molis-work-chooser-search.js";
const SETTLE_MS = 160;

const $ = <E extends HTMLElement = HTMLElement>(selector: string, scope: ParentNode = document) => scope.querySelector<E>(selector)!;
const $$ = (selector: string, scope: ParentNode = document) => [...scope.querySelectorAll<HTMLElement>(selector)];

function readStorage(kind: "local" | "session", key: string): string | null {
  try {
    return (kind === "local" ? localStorage : sessionStorage).getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(kind: "local" | "session", key: string, value: string): void {
  try {
    (kind === "local" ? localStorage : sessionStorage).setItem(key, value);
  } catch {
    /* per-viewer convenience only */
  }
}

function currentLocale(): string {
  // The document's lang attribute is the page's language; a document without one (never a served workbench page) formats in the system language.
  return document.documentElement.lang || document.documentElement.dataset.uiLanguageTag || Intl.DateTimeFormat().resolvedOptions().locale;
}

const dayKey = (date: Date) => date.getFullYear() + "-" + date.getMonth() + "-" + date.getDate();

/* ───────── Time: “2 小时前”, kept true while the page is open ───────── */
function formatAgo(iso: string | null): string {
  const at = iso ? new Date(iso) : null;
  const now = new Date();
  if (!at || !Number.isFinite(at.getTime())) return "";
  const minutes = Math.max(0, Math.round((now.getTime() - at.getTime()) / 60000));
  if (minutes < 1) return globalThis.t.text("workbench.chooser-client.just-now");
  if (minutes < 60) return globalThis.t.text("workbench.chooser-client.n-min-ago", { n: minutes });
  if (minutes < 1440 && dayKey(at) === dayKey(now))
    return globalThis.t.text("workbench.chooser-client.n-h-ago", { n: Math.round(minutes / 60) });
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (dayKey(at) === dayKey(yesterday)) return globalThis.t.text("workbench.chooser-client.yesterday");
  if (minutes < 10080) return globalThis.t.text("workbench.chooser-client.n-n-ago", { n: Math.round(minutes / 1440) });
  return new Intl.DateTimeFormat(currentLocale(), { month: "numeric", day: "numeric" }).format(at);
}

function refreshRelativeTimes(detail: HTMLElement, list: HTMLElement): void {
  $$("time[data-relative]", detail).forEach((node) => {
    node.textContent = formatAgo(node.getAttribute("datetime"));
  });
  $$(".mw-dir-row", list).forEach((row) => {
    const caption = $("small", row);
    const opened = row.dataset.openedAt;
    if (!caption || !opened || row.dataset.id === PERSONAL) return;
    const goal = row.dataset.current
      ? row.dataset.current + " · "
      : row.dataset.demo !== undefined
        ? globalThis.t.text("workbench.chooser-client.demo-data") + " · "
        : "";
    caption.textContent = goal + formatAgo(opened);
  });
}

function fillBriefTemplate(template: string, values: Record<string, string>): DocumentFragment {
  const node = document.importNode($<HTMLTemplateElement>('template[data-tpl="' + template + '"]').content, true);
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  for (let text = walker.nextNode(); text; text = walker.nextNode())
    for (const key of Object.keys(values)) text.nodeValue = text.nodeValue!.split("{" + key + "}").join(values[key]);
  $$('[data-id="{id}"]', node).forEach((element) => element.setAttribute("data-id", values.id || ""));
  return node;
}

/** The row says what the brief found: how far along, what is current, what waits. */
function paintBriefRow(summary: ProjectBriefSummary, rowOf: (id: string) => HTMLElement | null, onUpdated: () => void): void {
  const row = rowOf(summary.project_id);
  if (!row) return;
  const headline = $(".mw-dir-row__headline", row);
  $(".mw-dir-row__count", headline)?.remove();
  $(".mw-dir-row__status", headline)?.remove();
  if (summary.progress_total) {
    const count = document.createElement("span");
    count.className = "mw-dir-row__count";
    count.textContent = summary.progress_done + "/" + summary.progress_total;
    count.title = globalThis.t.text("workbench.chooser-client.done-total-total-done", {
      done: summary.progress_done!,
      total: summary.progress_total,
    });
    headline.append(count);
  }
  if (summary.waiting) {
    const status = document.createElement("span");
    status.className = "mw-status mw-status--attention mw-status--plain mw-dir-row__status";
    status.dataset.slot = "status";
    status.innerHTML = '<svg aria-hidden="true"><use href="#icon-status-needs-you"></use></svg><span></span>';
    $("span", status).textContent = globalThis.t.text("workbench.chooser-client.n-waiting", { n: summary.waiting });
    headline.append(status);
  }
  row.dataset.current = summary.current && summary.progress_done !== summary.progress_total ? summary.current : "";
  onUpdated();
}

interface Brief {
  html: string;
  summary: ProjectBriefSummary;
}
interface BriefHost {
  detail: HTMLElement;
  list: HTMLElement;
  arrival: ArrivalMotion;
  rowOf(id: string): HTMLElement | null;
  nameOf(id: string): string;
  selected(): string | null;
}

function createBrief({ detail, list, arrival, rowOf, nameOf, selected }: BriefHost) {
  let pending: AbortController | null = null;
  const refreshTimes = () => refreshRelativeTimes(detail, list);
  const cacheKey = (id: string) => "molis-work:brief:v1:" + currentLocale() + ":" + id;
  const readCache = (id: string): (Brief & { at: number }) | null => {
    try {
      return JSON.parse(readStorage("local", cacheKey(id)) || "null");
    } catch {
      return null;
    }
  };
  const show = (node: DocumentFragment, { animate = true } = {}) => {
    detail.replaceChildren(node);
    detail.scrollTop = 0;
    const brief = detail.firstElementChild!;
    if (animate) {
      arrival.arrive(brief, [{ opacity: 0.4, transform: "translateY(7px)" }, { opacity: 1, transform: "none" }], { duration: 420 });
      $$(".mw-progress-track__bar", brief).forEach((bar, index) =>
        arrival.arrive(bar, [{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }], { duration: 420, delay: 120 + index * 45 }),
      );
      arrival.cascade($$(".mw-brief__list .mw-dir-row, .mw-brief__recent li", brief), { delay: 160, step: 40 });
    }
    refreshTimes();
  };
  const setBrief = (html: string, options?: { animate: boolean }) => {
    const holder = document.createElement("template");
    holder.innerHTML = html;
    show(holder.content, options);
  };
  const paintRow = (summary: ProjectBriefSummary) => paintBriefRow(summary, rowOf, refreshTimes);
  const loadBrief = async (id: string, { force = false, immediate = false } = {}) => {
    pending?.abort();
    const controller = new AbortController();
    pending = controller;
    const cached = readCache(id);
    if (cached && cached.html) {
      setBrief(cached.html);
      paintRow(cached.summary);
    } else show(fillBriefTemplate("loading", { name: nameOf(id), id }), { animate: false });
    // Moving down the list asks the Host for nothing until the person stops on a project (it opens the project to read it).
    // What was read before shows at once; the first look and a retry do not wait.
    if (!immediate && !force) {
      await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
      if (controller.signal.aborted || selected() !== id) return;
    }
    try {
      const result = await molisWorkRequest<Brief>("/api/projects/" + encodeURIComponent(id) + "/brief", {
        signal: controller.signal,
        fallback: globalThis.t.text("workbench.chooser-client.request-failed-try-again"),
      });
      if (controller.signal.aborted || selected() !== id) return;
      paintRow(result.summary);
      writeStorage("local", cacheKey(id), JSON.stringify({ html: result.html, summary: result.summary, at: Date.now() }));
      // The brief that was already showing is left alone when nothing changed; a different one arrives.
      if (!cached || cached.html !== result.html) setBrief(result.html, { animate: !cached });
    } catch (error) {
      if (controller.signal.aborted || selected() !== id) return;
      const node = fillBriefTemplate("error", { name: nameOf(id), id });
      molisWorkRequest.show($(".mw-empty p", node), error, globalThis.t.text("workbench.chooser-client.project-didn-t-answer-time-can-still-open"));
      if (cached?.html) {
        const hint = $(".mw-empty", node);
        const note = document.createElement("p");
        note.dataset.briefCachedAt = "";
        note.textContent = globalThis.t.text("workbench.chooser-client.cached-at", { time: new Date(cached.at).toLocaleString(currentLocale()) });
        $("p", hint)?.after(note);
        hint.setAttribute("role", "status");
        detail.prepend(hint);
      } else show(node, { animate: false });
    }
  };
  return {
    showNone: (query: string) => { pending?.abort(); show(fillBriefTemplate("none", { q: query.trim() }), { animate: false }); },
    showEmpty: () => show(fillBriefTemplate("nobody", {}), { animate: false }),
    loadBrief,
    restoreRows() {
      $$(".mw-dir-row", list).forEach((row) => {
        if (row.dataset.id !== PERSONAL) {
          const summary = readCache(row.dataset.id!)?.summary;
          if (summary) paintRow(summary);
        }
      });
    },
    refreshTimes,
  };
}

/**
 * What the project list carries instead: on the first press it fetches the program and opens the dialog from that button; from then on
 * the dialog's own listener answers the button. A fetch that fails says so under the button and leaves the next press to try again.
 */
function bindSearch(): void {
  document.addEventListener("click", (event) => {
    const trigger = (event.target as Element).closest?.<HTMLElement>(".chooser-personal-search[data-global-search-open]");
    if (!trigger || globalThis.__CHOOSER_SEARCH__) return;
    event.preventDefault();
    if (trigger.getAttribute("aria-busy") === "true") return;
    const error = document.querySelector<HTMLElement>("[data-chooser-search-error]");
    if (error) {
      error.hidden = true;
      error.textContent = "";
    }
    trigger.setAttribute("aria-busy", "true");
    const script = document.createElement("script");
    script.src = CHOOSER_SEARCH_ASSET;
    script.onload = () => {
      trigger.removeAttribute("aria-busy");
      globalThis.__CHOOSER_SEARCH__?.open(trigger);
    };
    script.onerror = () => {
      trigger.removeAttribute("aria-busy");
      script.remove();
      if (error) {
        error.textContent = globalThis.t.text("workbench.chooser.search-not-available-right-now-try-again-later");
        error.hidden = false;
      }
    };
    document.head.append(script);
  });
}

export function startChooser(ui: Pick<ShellUi, "interaction" | "receipts">) {
  const route = (path: string) => {
    const id = document.querySelector<HTMLElement>(".chooser")?.dataset.selected;
    return id && id !== "personal" ? "/projects/" + encodeURIComponent(id) + path : path;
  };
  mountAttention({ translate: globalThis.t.text, route, projectId: null, home: true, openItem: () => {} });
  bindSearch();
  mountChooser(chooserAssistantHost(ui, route));
  // The Host sends an address with no page here (its fragment, which no server sees): say so once, and keep the projects' own address.
  if (location.hash === "#page-not-found") {
    history.replaceState(history.state, "", location.pathname + location.search);
    window.molisToast?.(globalThis.t.text("workbench.chooser.page-not-found"), { duration: "long" });
  }
}

export function chooserAssistantHost(ui: Pick<ShellUi, "interaction" | "receipts">, route: Host["route"]): Host {
  return {
    translate: globalThis.t.text, route, headers: () => molisWorkControlHeaders(), project: null,
    interaction: (root, host) => ui.interaction(root, {
      references: (source, query) => molisWorkRequest<import("@molis-ai/molis-work-contracts/services/search").SearchReferencesResponse>(
        route("/api/search/references"), { body: { kinds: source.split(","), query },
          fallback: globalThis.t.text("workbench.chooser.search-not-available-right-now-try-again-later") },
      ).then(found => ({ items: found.candidates.map(item => ({ value: item.kind + " " + item.id, label: item.label, meta: item.plugin_title })) })),
      ...host,
    }),
    receipts: ui.receipts(globalThis.t.text),
    placeholder: project => project?.title ? globalThis.t.text("workbench.chooser.ask-about-name-give-assistant-task", { name: project.title })
      : globalThis.t.text("workbench.chooser.ask-assistant-do-something-personal-space"),
  };
}

interface ChooserData {
  selected: string;
  projects: string[];
  personalTitle: string;
  loadError: boolean;
}
interface Selection {
  selected: string | null;
  query: string;
  previous?: string;
}

function paintBarContext(bar: HTMLElement, arrival: ArrivalMotion, id: string | null, row: HTMLElement | null, nameOf: (id: string) => string): void {
  const context = $(".bar-start", bar);
  const enter = $('[data-act="enter"]', bar);
  enter.classList.toggle("mw-btn--primary", !!row);
  enter.classList.toggle("mw-btn--secondary", !row);
  if (!id || !row) {
    context.innerHTML =
      '<div class="mw-bar-context" data-slot="bar-context"><span class="mw-bar-context__mark"><svg aria-hidden="true"><use href="#icon-search"></use></svg></span><span class="mw-bar-context__text"><strong></strong><small></small></span></div>';
    $("strong", context).textContent = globalThis.t.text("workbench.chooser-client.no-matching-projects");
    $("small", context).textContent = globalThis.t.text("workbench.chooser-client.assistant-works-personal-space");
    enter.setAttribute("aria-disabled", "true");
    enter.removeAttribute("href");
    return;
  }
  context.innerHTML =
    '<div class="mw-bar-context" data-slot="bar-context"><span class="mw-bar-context__mark"></span><span class="mw-bar-context__text"><strong></strong><small></small></span></div>';
  $(".mw-bar-context__mark", context).innerHTML = row.dataset.mark || "";
  $("strong", context).textContent = nameOf(id);
  $("small", context).textContent = globalThis.t.text("workbench.chooser-client.previewing-enter-open");
  enter.removeAttribute("aria-disabled");
  enter.setAttribute("href", row.dataset.href!);
  $('[data-slot="button-label"]', enter).textContent =
    id === PERSONAL
      ? globalThis.t.text("workbench.chooser-client.open-personal-space")
      : globalThis.t.text("workbench.chooser-client.open-project");
  arrival.arrive(context.firstElementChild, [{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }], { duration: 250 });
}

interface ChooserInteraction {
  root: HTMLElement;
  list: HTMLElement;
  search: HTMLInputElement;
  state: Selection;
  rowOf(id: string): HTMLElement | null;
  visibleRows(): HTMLElement[];
  pick(id: string, options?: { focus?: boolean; scroll?: boolean }): void;
  enterSelected(id?: string | null): void;
  applySearch(): void;
  loadBrief(id: string, options?: { force?: boolean; immediate?: boolean }): Promise<void>;
  readListAgain(button: HTMLButtonElement): Promise<void>;
  refreshTimes(): void;
  prefill(text: string): void;
}

function bindChooserEvents(ui: ChooserInteraction): void {
  const { root, list, search, state } = ui;
  root.addEventListener("click", (event) => {
    const row = (event.target as Element).closest<HTMLElement>("#chooser-dir .mw-dir-row");
    if (row) { ui.pick(row.dataset.id!); return; }
    const target = (event.target as Element).closest<HTMLButtonElement>("[data-act]");
    if (!target) return;
    const act = target.dataset.act;
    if (act === "enter") {
      event.preventDefault();
      if (target.getAttribute("aria-disabled") !== "true") ui.enterSelected();
    } else if (act === "enter-item" || act === "new") writeStorage("session", "molis-work:arrived", "1");
    else if (act === "clear-search") {
      search.value = "";
      state.query = "";
      ui.applySearch();
      search.focus();
    } else if (act === "new-named") {
      event.preventDefault();
      location.assign("/onboarding?mode=new-project&name=" + encodeURIComponent(state.query.trim()));
    } else if (act === "retry-brief") {
      if (state.selected) void ui.loadBrief(state.selected, { force: true });
    } else if (act === "reload-list") void ui.readListAgain(target);
    else if (act === "prefill") ui.prefill(target.dataset.text || "");
  });
  root.addEventListener("dblclick", (event) => {
    const row = (event.target as Element).closest<HTMLElement>("#chooser-dir .mw-dir-row");
    if (row) { ui.pick(row.dataset.id!); ui.enterSelected(row.dataset.id); }
  });
  search.addEventListener("input", () => { state.query = search.value; ui.applySearch(); });
  const searchImeTail = createImeGuard();
  searchImeTail.bind(search);
  search.addEventListener("keydown", (event) => {
    if (searchImeTail.isActive(event)) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      (state.selected ? ui.rowOf(state.selected) : ui.visibleRows()[0])?.focus();
    } else if (event.key === "Enter") {
      event.preventDefault();
      ui.enterSelected();
    } else if (event.key === "Escape" && search.value) {
      event.preventDefault();
      search.value = "";
      state.query = "";
      ui.applySearch();
    }
  });
  list.addEventListener("keydown", (event) => {
    if (searchImeTail.isActive(event)) return;
    const row = (event.target as Element).closest<HTMLElement>(".mw-dir-row");
    if (!row) return;
    const rows = ui.visibleRows();
    const at = rows.indexOf(row);
    let next = -1;
    if (event.key === "ArrowDown") next = Math.min(rows.length - 1, at + 1);
    else if (event.key === "ArrowUp") next = Math.max(0, at - 1);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = rows.length - 1;
    else if (event.key === "Enter") { event.preventDefault(); ui.enterSelected(row.dataset.id); return; }
    if (next >= 0) { event.preventDefault(); ui.pick(rows[next].dataset.id!, { focus: true }); }
  });
  // The personal search's program arrives on the first press of its button (chooser-search.ts): read it when a key comes.
  document.addEventListener("keydown", (event) => {
    const personalSearch = globalThis.__CHOOSER_SEARCH__;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      // The filter keeps ⌘K even with the search dialog open: it closes, and focus comes here rather than back to its button.
      if (personalSearch?.isOpen()) personalSearch.close(search);
      search.focus();
      search.select();
      return;
    }
    if (personalSearch?.isOpen()) { personalSearch.handleKeyboard(event); return; }
    const typing =
      ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName ?? "") ||
      (document.activeElement as HTMLElement | null)?.isContentEditable;
    if (
      event.key === "Enter" && !typing && !event.defaultPrevented && !searchImeTail.isActive(event) &&
      !document.querySelector("dialog[open], [popover]:popover-open") &&
      !document.activeElement?.closest?.('button, a, [role="option"], summary')
    ) {
      event.preventDefault();
      ui.enterSelected();
    }
  });
  window.addEventListener("focus", ui.refreshTimes);
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) {
      ui.refreshTimes();
      if (state.selected) void ui.loadBrief(state.selected);
    }
  });
}

/**
 * The project chooser, in the browser. The page arrives with the list and the bar; this program does what looking
 * through projects asks of it: preview one (its brief comes from the Host), search, move by keyboard, keep a draft for
 * the Assistant per project, and go in. It never decides what a project is — the brief is the Host's — and it never
 * blocks: every key and click works before anything has arrived.
 */
function mountChooser(host: Host): void {
  const arrival = window.molisArrival;
  const root = document.querySelector<HTMLElement>('.arrival[data-screen="chooser"]');
  const dataNode = document.getElementById("arrival-data");
  if (!root || !dataNode || !arrival) return;
  const data: ChooserData = JSON.parse(dataNode.textContent || "{}");
  const detail = $("#chooser-detail"), list = $("#chooser-dir"), search = $<HTMLInputElement>("#chooser-q"),
    bar = $(".arrival-bar"), none = $("[data-chooser-none]");
  const state: Selection = { selected: data.selected, query: "" };
  const rowOf = (id: string) => $$(".mw-dir-row", list).find((row) => row.dataset.id === id) || null;
  const nameOf = (id: string) => (id === PERSONAL ? data.personalTitle : rowOf(id)?.dataset.name) || "";
  const visibleRows = () => $$(".mw-dir-row", list).filter((row) => !row.hidden);
  const { loadBrief, showEmpty, showNone, refreshTimes, restoreRows } = createBrief({ list, detail, arrival, rowOf, nameOf, selected: () => state.selected });

  /* ───────── Titlebar: the wordmark types once per launch; the caption cycles ───────── */
  const cold = !readStorage("session", "molis-work:arrived");
  if (cold) writeStorage("session", "molis-work:arrived", "1");
  const wordmark = $(".arrival-titlebar .mw-wordmark");
  arrival.mountCaption($(".arrival-titlebar [data-caption]"));
  if (cold) arrival.typeWordmark(wordmark, { pace: "quick", delay: 250 });
  else arrival.settleWordmark(wordmark);

  /* ───────── The Assistant in the bar speaks for the project being looked at ───────── */
  const selectedProject = () => {
    const id = state.selected && state.selected !== PERSONAL ? state.selected : "";
    document.body.dataset.routePrefix = id ? "/projects/" + encodeURIComponent(id) : "";
    document.body.dataset.projectId = id;
    document.body.dataset.projectTitle = id && nameOf(id);
    return id ? { id, title: nameOf(id) } : null;
  };
  // Resolve the initial partition before reading its drafts, material kinds and executors.
  const assistant = createAssistant({ ...host, project: selectedProject() });
  const aboutSelection = () => assistant?.setProject(selectedProject());
  const paintBar = () => paintBarContext(bar, arrival, state.selected, state.selected ? rowOf(state.selected) : null, nameOf);

  const paintSelection = () => {
    $(".chooser").dataset.selected = state.selected || "";
    $$(".mw-dir-row", list).forEach((row) => {
      const on = row.dataset.id === state.selected;
      row.classList.toggle("is-selected", on);
      row.setAttribute("aria-selected", String(on));
      row.tabIndex = on ? 0 : -1;
    });
  };
  const pick = (id: string, { focus = false, scroll = true } = {}) => {
    if (id === state.selected) { if (focus) rowOf(id)?.focus({ preventScroll: true }); return; }
    state.selected = id;
    paintSelection();
    if (id) {
      const row = rowOf(id);
      if (scroll && row) {
        // The ends of the list go to the ends (the heading above the first row, the room below the last); the rest only as far as they need.
        const rows = visibleRows();
        if (row === rows[0]) list.scrollTop = 0;
        else if (row === rows[rows.length - 1]) list.scrollTop = list.scrollHeight;
        else row.scrollIntoView?.({ block: "nearest" });
      }
      if (focus) row?.focus({ preventScroll: true });
    }
    aboutSelection();
    paintBar();
    if (id) void loadBrief(id);
  };
  const enterSelected = (id = state.selected) => {
    const row = id ? rowOf(id) : null;
    if (!row) return;
    writeStorage("session", "molis-work:arrived", "1");
    location.assign(row.dataset.href!);
  };
  const applySearch = () => {
    const query = state.query.trim().toLowerCase();
    let any = false;
    $$(".mw-dir-row", list).forEach((row) => {
      const hit = !query || (row.dataset.name || "").toLowerCase().includes(query) ||
        (row.dataset.id === PERSONAL && data.personalTitle.toLowerCase().includes(query));
      row.hidden = !hit;
      if (hit) any = true;
    });
    // A heading with nothing under it goes quiet too.
    $$('[data-slot="directory-heading"]', list).forEach((heading) => {
      let next = heading.nextElementSibling as HTMLElement | null;
      let shown = false;
      while (next && next.getAttribute("data-slot") !== "directory-heading") {
        if (!next.hidden) shown = true;
        next = next.nextElementSibling as HTMLElement | null;
      }
      heading.hidden = !shown;
    });
    none.hidden = any || !query;
    const visible = visibleRows();
    if (!visible.length) {
      if (state.selected) state.previous = state.selected;
      state.selected = null;
      paintSelection(); aboutSelection(); paintBar(); showNone(state.query);
      return;
    }
    if (!state.selected || !visible.some((row) => row.dataset.id === state.selected)) {
      const back = visible.find((row) => row.dataset.id === state.previous) || visible[0];
      state.selected = null;
      pick(back.dataset.id!, { scroll: false });
    } else if (detail.querySelector(".brief-none")) {
      const id = state.selected;
      state.selected = null;
      pick(id, { scroll: false });
    }
  };
  const readListAgain = async (button: HTMLButtonElement) => {
    button.disabled = true;
    try {
      const html = await molisWorkRequest<string>(location.pathname + location.search, { as: "text", headers: { Accept: "text/html" } });
      const fresh = new DOMParser().parseFromString(html, "text/html").getElementById("chooser-dir");
      if (!fresh) { button.disabled = false; return; }
      list.replaceChildren(...[...fresh.childNodes].map((node) => document.importNode(node, true)));
      applySearch();
      refreshTimes();
    } catch (error) {
      const failed = button.closest(".chooser-error");
      if (failed?.isConnected) molisWorkRequest.show($("p", failed), error);
      button.disabled = false;
    }
  };

  bindChooserEvents({ root, list, search, state, rowOf, visibleRows, pick, enterSelected, applySearch, loadBrief, readListAgain, refreshTimes, prefill: (text) => assistant?.fill(text) });

  restoreRows();
  refreshTimes();
  const base = cold ? 120 : 40;
  arrival.cascade($$(".mw-dir-row", list), { delay: base, step: 28 });
  arrival.arrive($(".chooser-head"), [{ opacity: 0, transform: "translateY(4px)" }, { opacity: 1, transform: "none" }], { duration: 420, delay: base - 40 });
  arrival.arrive($(".chooser-search"), [{ opacity: 0 }, { opacity: 1 }], { duration: 420, delay: base });
  arrival.arrive(bar, [{ opacity: 0, transform: "translateY(14px)" }, { opacity: 1, transform: "none" }], { duration: 640, delay: cold ? 60 : 0 });
  // With no project yet, the sheet says where to begin; when the list could not be read that is not known, and the personal space is what is there to look at.
  if (!data.projects.length && data.selected === PERSONAL && !data.loadError) showEmpty();
  else void loadBrief(data.selected, { immediate: true });
}
