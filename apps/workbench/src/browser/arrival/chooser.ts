import { compositionTail } from "@molis-ai/molis-work-design-system/browser";
import type { Host } from "../assistant/types.js";
import { createAssistant } from "../assistant/island.js";
import { createBrief } from "./brief.js";
import { $, $$, PERSONAL, storage } from "./directory.js";

import type { ShellUi } from "../shell/ports.js";
import { mountAttention } from "../shell/attention.js";
import { bindSearch } from "./search-loader.js";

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

/**
 * The project chooser, in the browser. The page arrives with the list and the bar; this program does what looking
 * through projects asks of it: preview one (its brief comes from the Host), search, move by keyboard, keep a draft for
 * the Assistant per project, and go in. It never decides what a project is — the brief is the Host's — and it never
 * blocks: every key and click works before anything has arrived.
 */
function mountChooser(host: Host) {
  const arrival = window.molisArrival;
  const root = document.querySelector<HTMLElement>('.arrival[data-screen="chooser"]');
  const dataNode = document.getElementById("arrival-data");
  if (!root || !dataNode || !arrival) return;
  const data: ChooserData = JSON.parse(dataNode.textContent || "{}");
  const detail = $("#chooser-detail"),
    list = $("#chooser-dir"),
    search = $<HTMLInputElement>("#chooser-q"),
    bar = $(".arrival-bar"),
    none = $("[data-chooser-none]");
  const state: Selection = { selected: data.selected, query: "" };
  const rowOf = (id: string) => $$(".mw-dir-row", list).find((row) => row.dataset.id === id) || null;
  const nameOf = (id: string) => (id === PERSONAL ? data.personalTitle : rowOf(id)?.dataset.name) || "";
  const visibleRows = () => $$(".mw-dir-row", list).filter((row) => !row.hidden);

  const { loadBrief, showEmpty, showNone, refreshTimes, restoreRows } = createBrief({
    list,
    detail,
    arrival,
    rowOf,
    nameOf,
    selected: () => state.selected,
  });
  /* ───────── Titlebar: the wordmark types once per launch; the caption cycles ───────── */
  const cold = (() => {
    if (storage.session.get("molis-work:arrived")) return false;
    storage.session.set("molis-work:arrived", "1");
    return true;
  })();
  const wordmark = $(".arrival-titlebar .mw-wordmark");
  arrival.mountCaption($(".arrival-titlebar [data-caption]"));
  if (cold) arrival.typeWordmark(wordmark, { pace: "quick", delay: 250 });
  else arrival.settleWordmark(wordmark);

  /* ───────── The Assistant in the bar speaks for the project being looked at ───────── */
  const selectedProject = () => {
    const id = state.selected && state.selected !== PERSONAL ? state.selected : "";
    document.body.dataset.routePrefix = id ? "/projects/" + encodeURIComponent(id) : "";
    document.body.dataset.projectId = id;
    return id ? { id, title: nameOf(id) } : null;
  };
  // Resolve the initial partition before reading its drafts, material kinds and executors.
  const assistant = createAssistant({ ...host, project: selectedProject() });
  const aboutSelection = () => assistant?.setProject(selectedProject());

  /* ───────── The bar's left block and the way in ───────── */
  const paintBar = () => {
    const id = state.selected,
      row = id ? rowOf(id) : null;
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
    arrival.arrive(
      context.firstElementChild,
      [
        { opacity: 0, transform: "translateY(6px)" },
        { opacity: 1, transform: "none" },
      ],
      { duration: 250 },
    );
  };

  /* ───────── Selecting, searching, going in ───────── */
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
    if (id === state.selected) {
      if (focus) rowOf(id)?.focus({ preventScroll: true });
      return;
    }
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
    storage.session.set("molis-work:arrived", "1");
    location.assign(row.dataset.href!);
  };
  const applySearch = () => {
    const query = state.query.trim().toLowerCase();
    let any = false;
    $$(".mw-dir-row", list).forEach((row) => {
      const hit =
        !query ||
        (row.dataset.name || "").toLowerCase().includes(query) ||
        (row.dataset.id === PERSONAL && data.personalTitle.toLowerCase().includes(query));
      row.hidden = !hit;
      if (hit) any = true;
    });
    // A heading with nothing under it goes quiet too.
    $$('[data-slot="directory-heading"]', list).forEach((heading) => {
      let next = heading.nextElementSibling as HTMLElement | null,
        shown = false;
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
      paintSelection();
      aboutSelection();
      paintBar();
      showNone(state.query);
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

  /* ───────── The project list could not be read: try again, in place ───────── */
  // The list is read again from the page the Host draws now; only the list changes (the brief, the search and the bar follow it).
  const readListAgain = async (button: HTMLButtonElement) => {
    button.disabled = true;
    try {
      const html = await molisWorkRequest<string>(location.pathname + location.search, { as: "text", headers: { Accept: "text/html" } });
      const fresh = new DOMParser().parseFromString(html, "text/html").getElementById("chooser-dir");
      if (!fresh) {
        button.disabled = false;
        return;
      }
      list.replaceChildren(...[...fresh.childNodes].map((node) => document.importNode(node, true)));
      applySearch();
      refreshTimes();
    } catch (error) {
      const failed = button.closest(".chooser-error");
      if (failed?.isConnected) molisWorkRequest.show($("p", failed), error);
      button.disabled = false;
    }
  };

  /* ───────── Events ───────── */
  root.addEventListener("click", (event) => {
    const row = (event.target as Element).closest<HTMLElement>("#chooser-dir .mw-dir-row");
    if (row) {
      pick(row.dataset.id!);
      return;
    }
    const target = (event.target as Element).closest<HTMLButtonElement>("[data-act]");
    if (!target) return;
    const act = target.dataset.act;
    if (act === "enter") {
      event.preventDefault();
      if (target.getAttribute("aria-disabled") !== "true") enterSelected();
    } else if (act === "enter-item" || act === "new") storage.session.set("molis-work:arrived", "1");
    else if (act === "clear-search") {
      search.value = "";
      state.query = "";
      applySearch();
      search.focus();
    } else if (act === "new-named") {
      event.preventDefault();
      location.assign("/onboarding?mode=new-project&name=" + encodeURIComponent(state.query.trim()));
    } else if (act === "retry-brief") {
      if (state.selected) void loadBrief(state.selected, { force: true });
    } else if (act === "reload-list") void readListAgain(target);
    else if (act === "prefill") assistant?.fill(target.dataset.text || "");
  });
  root.addEventListener("dblclick", (event) => {
    const row = (event.target as Element).closest<HTMLElement>("#chooser-dir .mw-dir-row");
    if (row) {
      pick(row.dataset.id!);
      enterSelected(row.dataset.id);
    }
  });
  search.addEventListener("input", () => {
    state.query = search.value;
    applySearch();
  });
  const searchImeTail = compositionTail();
  searchImeTail.bind(search);
  search.addEventListener("keydown", (event) => {
    if (searchImeTail.isComposing(event)) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const row = state.selected ? rowOf(state.selected) : visibleRows()[0];
      row?.focus();
    } else if (event.key === "Enter") {
      event.preventDefault();
      enterSelected();
    } else if (event.key === "Escape" && search.value) {
      event.preventDefault();
      search.value = "";
      state.query = "";
      applySearch();
    }
  });
  list.addEventListener("keydown", (event) => {
    if (searchImeTail.isComposing(event)) return;
    const row = (event.target as Element).closest<HTMLElement>(".mw-dir-row");
    if (!row) return;
    const rows = visibleRows(),
      at = rows.indexOf(row);
    let next = -1;
    if (event.key === "ArrowDown") next = Math.min(rows.length - 1, at + 1);
    else if (event.key === "ArrowUp") next = Math.max(0, at - 1);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = rows.length - 1;
    else if (event.key === "Enter") {
      event.preventDefault();
      enterSelected(row.dataset.id);
      return;
    }
    if (next >= 0) {
      event.preventDefault();
      pick(rows[next].dataset.id!, { focus: true });
    }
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
    if (personalSearch?.isOpen()) {
      personalSearch.handleKeyboard(event);
      return;
    }
    const typing =
      ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName ?? "") ||
      (document.activeElement as HTMLElement | null)?.isContentEditable;
    if (
      event.key === "Enter" &&
      !typing &&
      !event.defaultPrevented &&
      !searchImeTail.isComposing(event) &&
      !document.querySelector("dialog[open], [popover]:popover-open") &&
      !document.activeElement?.closest?.('button, a, [role="option"], summary')
    ) {
      event.preventDefault();
      enterSelected();
    }
  });
  window.addEventListener("focus", refreshTimes);
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) {
      refreshTimes();
      if (state.selected) void loadBrief(state.selected);
    }
  });

  /* ───────── Arrival ───────── */
  const first = data.selected;
  restoreRows();
  refreshTimes();
  const base = cold ? 120 : 40;
  arrival.cascade($$(".mw-dir-row", list), { delay: base, step: 28 });
  arrival.arrive(
    $(".chooser-head"),
    [
      { opacity: 0, transform: "translateY(4px)" },
      { opacity: 1, transform: "none" },
    ],
    { duration: 420, delay: base - 40 },
  );
  arrival.arrive($(".chooser-search"), [{ opacity: 0 }, { opacity: 1 }], { duration: 420, delay: base });
  arrival.arrive(
    bar,
    [
      { opacity: 0, transform: "translateY(14px)" },
      { opacity: 1, transform: "none" },
    ],
    { duration: 640, delay: cold ? 60 : 0 },
  );
  // With no project yet, the sheet says where to begin; when the list could not be read that is not known, and the personal space is what is there to look at.
  if (!data.projects.length && first === PERSONAL && !data.loadError) showEmpty();
  else void loadBrief(first, { immediate: true });
}
