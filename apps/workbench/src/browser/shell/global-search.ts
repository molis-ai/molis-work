import { composing } from "@molis-ai/molis-work-plugin-sdk/browser";
import { MEMORY_EVERYWHERE, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { EXTERNAL_SESSION_SURFACE } from "@molis-ai/molis-work-contracts/services/sessions";
import type {
  SearchHit,
  SearchOpenResponse,
  SearchQueryResponse,
} from "@molis-ai/molis-work-contracts/services/search";
import { escapeHtml, icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import { platformSearchRows, readClientPluginDirectory } from "../../client-directory.js";
import {
  buildRemoteGroups,
  createSearchLocator,
  emptyResults,
  formatSearchStatus,
  renderPaletteResultsHtml,
  type PaletteGroup,
  type PaletteItem,
  type SearchResults,
} from "./global-search-locate.js";
import type { SearchHost } from "./ports.js";
import type { MemoryPageResponse } from "@molis-ai/molis-work-contracts/services/memory";
import { openSide as openMemory } from "../memory/open.js";

/** Drop repeated plugin records before the result cap, so a second copy cannot crowd out a different record. */
export function takeSearchHits<T extends { plugin?: string; kind?: string; id?: string; search?: string }>(
  items: readonly T[],
  query: string,
  limit: number,
) {
  const q = String(query || "")
    .trim()
    .toLowerCase();
  const seen = new Set<string>();
  const matched = [];
  for (const item of items) {
    if (q && !String(item.search || "").includes(q)) continue;
    const id = item.id == null ? "" : String(item.id);
    const key = String(item.plugin || item.kind || "") + "\0" + id;
    if (id && seen.has(key)) continue;
    if (id) seen.add(key);
    matched.push(item);
  }
  return matched.slice(0, limit);
}

/** The project list's own names, in the order it has them. Opening one opens it as pressing the name does. */
function buildSpaceGroup(query: string): PaletteGroup[] {
  const q = query.toLowerCase();
  const items = [...document.querySelectorAll<HTMLElement>("#chooser-dir [data-name]")]
    .filter((row) => row.dataset.id !== "new" && row.dataset.name!.toLowerCase().includes(q))
    .slice(0, q ? 12 : 8)
    .map((row) => ({
      kind: "action" as const,
      id: row.dataset.id!,
      title: row.dataset.name!,
      plugin: row.querySelector(".credit-when")?.textContent ?? "",
      selector: "#" + CSS.escape(row.id),
    }));
  return items.length ? [{ label: globalThis.t.text("workbench.bar.project"), items }] : [];
}

function buildLocalGroups(query: string, omitProject = false): PaletteGroup[] {
  const q = query.toLowerCase();
  const groups: PaletteGroup[] = [];
  if (!omitProject) {
    const items = [...document.querySelectorAll<HTMLElement>("[data-plugin-strip] [data-plugin-id]")]
      .filter((el) => !["home", "market", "settings"].includes(el.dataset.workSurfaceOpen!))
      .map((el) => ({
        kind: "plugin" as const,
        id: el.dataset.workSurfaceOpen!,
        title: el.querySelector("span")?.textContent?.trim() || el.title,
        plugin: globalThis.t.text("workbench.global-search.plugin"),
        search: (el.textContent + " " + el.dataset.workSurfaceOpen).toLowerCase(),
      }));
    const tools = takeSearchHits(items, q, q ? 12 : 8);
    if (tools.length) groups.push({ label: globalThis.t.text("workbench.global-search.plugin"), items: tools });
  }
  const actions = [
    ...(omitProject
      ? []
      : [
          [
            "home",
            globalThis.t.text("workbench.global-search.project-home"),
            "home",
            "[data-tab-home] .tab-item-trigger",
          ],
        ]),
    [
      "settings",
      globalThis.t.text("workbench.global-search.settings"),
      "settings",
      '[data-directory-open="settings"]',
    ],
    [
      "market",
      globalThis.t.text("workbench.global-search.plugin-market"),
      "market",
      '[data-plugin-id="market"]',
    ],
    ...(omitProject
      ? []
      : [
          [
            "artifacts",
            globalThis.t.text("workbench.artifacts.navigation-name"),
            "artifacts " + globalThis.t.text("workbench.artifacts.navigation-hint"),
            "[data-project-panel] [data-work-surface-open=artifacts]",
          ],
        ]),
    [
      EXTERNAL_SESSION_SURFACE,
      globalThis.t.text("workbench.sessions.navigation-name"),
      EXTERNAL_SESSION_SURFACE + " " + globalThis.t.text("workbench.sessions.navigation-hint"),
      `#mw-account-menu [data-work-surface-open=${EXTERNAL_SESSION_SURFACE}]`,
    ],
  ]
    .filter(
      ([, title, keyword, selector]) =>
        (title + " " + keyword).toLowerCase().includes(q) && document.querySelector<HTMLElement>(selector),
    )
    .map(([id, title, , selector]) => ({
      kind: "action" as const,
      id,
      title,
      plugin: globalThis.t.text("workbench.global-search.quick-actions"),
      selector,
    }));
  if (actions.length) {
    const group = { label: globalThis.t.text("workbench.global-search.quick-actions"), items: actions };
    if (q) groups.push(group);
    else groups.unshift(group);
  }
  return groups;
}

interface SearchState {
  host: SearchHost;
  home: boolean;
  dlg: HTMLDialogElement;
  form: HTMLFormElement;
  input: HTMLInputElement;
  list: HTMLElement;
  bar: HTMLElement | null;
  stat: HTMLElement | null;
  scopes: string[];
  scope: string;
  hits: PaletteItem[];
  items: { state: string; completed: boolean; item_id: string; name: string }[];
  sel: number;
  ix: ReturnType<NonNullable<SearchHost["records"]>["interaction"]> | null;
  seen: Set<string>;
  more: { more: boolean } | null;
  chose: boolean;
  exact: boolean;
  hover: boolean;
  defer: boolean;
  ime: boolean;
  from: HTMLElement | null;
  res: SearchResults;
  memoryRead?: Promise<SearchResults["memories"]>;
  appending?: boolean;
  seq: number;
  openSeq: number;
  tDeb: ReturnType<typeof setTimeout> | undefined;
  tRet: ReturnType<typeof setTimeout> | undefined;
  tries: number;
  note: unknown;
  loc: ReturnType<typeof createSearchLocator>;
}

const searchSubject = (s: SearchState, item: PaletteItem) =>
  item.kind === "hit"
    ? s.host.records!.subject(item.hit.subject.kind, item.hit.subject.id, item.hit.revision)
    : s.host.records!.subject(item.kind, item.id);

const searchRequest = <T>(s: SearchState, path: string, body: unknown) =>
  molisWorkRequest<T>(s.host.route(path), {
    body,
    readOnly: true,
    fallback: globalThis.t.text("workbench.global-search.search-unavailable-right-now-try-again-shortly"),
  });

const MEMORIES = 5;
/** Found where they are kept, and opened beside the page; a page without that place lists none. */
async function findMemories(s: SearchState, query: string): Promise<SearchResults["memories"]> {
  const spaces = s.scope === "personal" ? [MEMORY_EVERYWHERE, PERSONAL_SPACE_PROJECT_ID]
    : s.scope === "project" && s.host.projectId ? [s.host.projectId] : undefined;
  const input = { query, limit: MEMORIES, spaces };
  try {
    const { items } = await molisWorkRequest<MemoryPageResponse>(
      s.host.route("/api/memory/page?input=" + encodeURIComponent(JSON.stringify(input))),
    );
    const plugin = globalThis.t.text("workbench.memory-page.title");
    return items.map(({ memory_id, text }) => ({ kind: "memory", id: memory_id, title: text, plugin }));
  } catch {
    return "failed";
  }
}

/** Memories belong to the query and scope, independently of which page of hits is arriving. */
function readMemories(s: SearchState) {
  if (!document.querySelector("[data-side-memory]")) {
    s.res = { ...s.res, memories: [] };
    return;
  }
  const read = findMemories(s, s.res.query);
  s.memoryRead = read;
  s.res = { ...s.res, memories: "loading" };
  void read.then((memories) => {
    if (read !== s.memoryRead || !s.dlg.open) return;
    s.memoryRead = undefined;
    s.res = { ...s.res, memories };
    renderPalette(s);
  });
}

const needsRetry = (res: SearchResults) =>
  res.status === "error" || res.sources.some((source) => ["failed", "stale", "unavailable", "indexing"].includes(source.state));

const openMobileDoc = (host: SearchHost) => {
  if (matchMedia("(max-width: 600px)").matches) host.setMobileView("document");
};

function paintSelection(s: SearchState) {
  s.list.querySelectorAll<HTMLElement>("[data-global-search-hit]").forEach((button, index) => {
    button.setAttribute("aria-selected", String(index === s.sel));
  });
  const active = s.list.querySelector<HTMLElement>('[aria-selected="true"]');
  if (active) s.input.setAttribute("aria-activedescendant", active.id);
  else s.input.removeAttribute("aria-activedescendant");
  if (!s.hover) active?.scrollIntoView({ block: "nearest" });
}

function presentDrawn(s: SearchState) {
  if (!s.ix || !s.more) return;
  const key = (sub: { kind: string; id: string; version?: string }) =>
    sub.kind + "\u0000" + sub.id + "\u0000" + (sub.version ?? "");
  const fresh = s.hits.map((item) => searchSubject(s, item)).filter((sub) => !s.seen.has(key(sub)));
  const more = s.more.more;
  s.more = null;
  if (!fresh.length) return;
  for (const sub of fresh) s.seen.add(key(sub));
  s.ix.presented(fresh, { scope: s.scope, more });
}

function releasePointer(s: SearchState, keep = false) {
  s.hover = false;
  if (!s.defer) return;
  if (!keep) {
    s.sel = 0;
    s.exact = false;
  }
  renderPalette(s);
}

function closePalette(s: SearchState) {
  if (!s.dlg.open) return;
  s.dlg.close();
  giveFocusBack(s);
}

/** Once, as it closes: the dialog's `close` event comes a moment later, when the person may already be somewhere else. */
function giveFocusBack(s: SearchState) {
  const { from } = s;
  s.from = null;
  if (from?.nodeType === 1) from.focus();
}

function resetQuery(s: SearchState) {
  clearTimeout(s.tDeb);
  clearTimeout(s.tRet);
  s.seq += 1;
  s.openSeq += 1;
  s.sel = 0;
  s.exact = false;
  s.hover = false;
  s.tries = 0;
  s.note = "";
  s.memoryRead = undefined;
  s.appending = false;
  s.res = emptyResults(s.input.value.trim());
  renderPalette(s);
  if (s.res.query) s.tDeb = setTimeout(() => void runQuery(s), 140);
}

function openPalette(s: SearchState, trigger: HTMLElement, query?: string) {
  s.from = trigger?.nodeType === 1 ? trigger : (document.activeElement as HTMLElement | null);
  if (!s.dlg.open) {
    s.ix = s.host.records?.interaction("search") || null;
    s.seen = new Set();
    s.more = null;
    s.chose = false;
  }
  s.input.value = "";
  resetQuery(s);
  if (!s.dlg.open) s.dlg.showModal();
  s.input.setAttribute("aria-expanded", "true");
  s.input.focus();
  s.input.select();
  if (typeof query === "string" && query.trim()) {
    s.input.value = query.trim();
    s.input.dispatchEvent(new Event("input"));
  }
}

function renderPalette(s: SearchState) {
  if (s.hover) {
    s.defer = true;
    return;
  }
  s.defer = false;
  const previous = s.exact && s.hits[s.sel];
  const query = s.res.query,
    q = query.toLowerCase();
  const personalElsewhere = s.scope === "personal" && s.host.projectId !== PERSONAL_SPACE_PROJECT_ID;
  const matchedItems = s.home || personalElsewhere
    ? []
    : takeSearchHits(
        s.items
          .filter((item) => item.state === "ok" && (!item.completed || Boolean(q)))
          .map((item) => ({
            kind: "work_item" as const,
            id: item.item_id,
            title: item.name,
            plugin: globalThis.t.text("workbench.global-search.work-items"),
            search: item.name.toLowerCase(),
          })),
        q,
        6,
      );
  const content = buildRemoteGroups(s.res);
  const ordered: PaletteGroup[] = [
    ...(s.home && s.scope === "everywhere" ? buildSpaceGroup(query) : []),
    ...(matchedItems.length
      ? [{ label: globalThis.t.text("workbench.global-search.work-items"), items: matchedItems }]
      : []),
    ...content,
    ...(s.home ? [] : buildLocalGroups(query, personalElsewhere)),
  ];
  const incomplete = needsRetry(s.res) || s.res.memories === "failed";
  const waiting = s.res.status === "loading" || s.res.memories === "loading";
  const retryButton =
    incomplete && s.res.status !== "loading"
      ? '<button type="button" class="mw-btn mw-btn--ghost" data-global-search-retry>' +
        escapeHtml(globalThis.t.text("common.control.retry")) +
        "</button>"
      : "";
  const noContent = Boolean(query && !content.length && !waiting && !incomplete);
  const widen =
    noContent && s.scope !== "everywhere" && s.scopes.includes("everywhere")
      ? '<button class="mw-btn mw-btn--ghost global-search-ask" type="button" data-global-search-widen>' +
        escapeHtml(globalThis.t.text("workbench.global-search.look-everywhere")) +
        "</button>"
      : "";
  const ask =
    noContent && typeof s.host.askAssistant === "function"
      ? '<button class="mw-btn mw-btn--ghost global-search-ask" type="button" data-global-search-ask>' +
        escapeHtml(globalThis.t.text("workbench.global-search.ask-assistant-about", { query: query.trim() })) +
        "</button>"
      : "";
  // Not among the hits: what was said is looked through where it is kept, and that takes a moment.
  const past = query.trim() && s.host.lookInPast
    ? '<button class="mw-btn mw-btn--ghost global-search-ask" type="button" data-global-search-past>' + escapeHtml(globalThis.t.text("workbench.past.look-for", { query: query.trim() })) + "</button>"
    : "";
  // Whatever else carries the words, a letter or a note, a project of that name can still be made; only a project already called that stands in the way.
  const named = query.trim().toLowerCase();
  const taken = [...document.querySelectorAll<HTMLElement>("#chooser-dir [data-name]")].some((row) => row.dataset.id !== "new" && row.dataset.name!.trim().toLowerCase() === named);
  const create =
    named && !taken && s.res.status === "done" && s.scope === "everywhere" && s.host.createProject
      ? '<button class="mw-btn mw-btn--secondary global-search-ask" type="button" data-global-search-create>' +
        icon("plus") +
        '<span data-slot="button-label">' +
        escapeHtml(globalThis.t.text("workbench.chooser.new-q", { q: query.trim() })) +
        "</span></button>"
      : "";
  s.hits = ordered.flatMap((group) => group.items);
  if (previous)
    s.sel = s.hits.findIndex(
      (item) =>
        item.kind === previous.kind &&
        (item.kind === "hit"
          ? item.hit.hit_id === (previous as Extract<PaletteItem, { kind: "hit" }>).hit.hit_id
          : item.id === previous.id),
    );
  if (s.hits.length && (s.sel < 0 || s.sel >= s.hits.length)) s.sel = s.exact ? s.hits.length - 1 : 0;
  if (s.stat) {
    const [state, text] = formatSearchStatus(query, s.note, s.res, s.scope, s.home);
    if (typeof text === "string") s.stat.textContent = text;
    else molisWorkRequest.show(s.stat, text);
    s.stat.hidden = !text;
    if (state) s.stat.dataset.mwState = state;
    else delete s.stat.dataset.mwState;
  }
  if (s.bar) {
    s.bar.hidden = s.scopes.length < 2;
    s.bar.querySelectorAll<HTMLElement>("[data-global-search-scope-option]").forEach((button) => {
      button.hidden = !s.scopes.includes(button.dataset.globalSearchScopeOption!);
      const on = button.dataset.globalSearchScopeOption === s.scope;
      button.setAttribute("aria-pressed", String(on));
      button.classList.toggle("is-current", on);
    });
  }
  if (!ordered.length) {
    s.list.innerHTML =
      waiting || incomplete
        ? retryButton
        : '<p class="global-search-empty">' +
          escapeHtml(globalThis.t.text("workbench.global-search.no-matching-items")) +
          "</p>" +
          create +
          widen +
          past +
          ask;
    s.input.removeAttribute("aria-activedescendant");
    return;
  }
  s.list.innerHTML = renderPaletteResultsHtml(ordered, s.sel, retryButton, s.res.next, widen + ask, create + past);
  paintSelection(s);
  presentDrawn(s);
}

async function runQuery(s: SearchState, append = false) {
  const { query } = s.res;
  if (!query || !s.dlg.open) return;
  if (append && (!s.res.next || s.appending || s.res.status === "loading")) return;
  clearTimeout(s.tRet);
  const seq = ++s.seq;
  s.appending = append;
  if (!append && !s.memoryRead) readMemories(s);
  if (!append && s.res.status !== "loading") {
    s.res = { ...s.res, status: "loading", error: "" };
    renderPalette(s);
  }
  try {
    const result = await searchRequest<SearchQueryResponse>(s, "/api/search/query", {
      query,
      scope: s.scope,
      limit: 20,
      ...(append && s.res.next ? { cursor: s.res.next } : {}),
    });
    if (seq !== s.seq || !s.dlg.open) return;
    s.res = {
      query,
      status: "done",
      hits: append
        ? [...s.res.hits, ...result.hits.filter((hit) => !s.res.hits.some((known) => known.hit_id === hit.hit_id))]
        : result.hits,
      memories: s.res.memories,
      sources: result.sources || [],
      projects: result.projects || [],
      next: result.next_cursor,
      error: "",
    };
    if (s.ix) s.more = { more: append };
    renderPalette(s);
    if (result.sources?.some((source) => source.state === "indexing") && s.tries < 12) {
      s.tries += 1;
      s.tRet = setTimeout(() => {
        if (s.dlg.open && s.input.value.trim() === query) void runQuery(s);
      }, 900);
    }
  } catch (error) {
    if (seq !== s.seq || !s.dlg.open) return;
    s.res = { ...s.res, status: "error", error, failedAppend: append };
    renderPalette(s);
  } finally {
    if (seq === s.seq) s.appending = false;
  }
}

async function activateItem(s: SearchState, item: PaletteItem) {
  if (!item) return;
  const { host, home, loc } = s;
  const attempt = ++s.openSeq;
  const current = () => attempt === s.openSeq && s.dlg.open;
  const chosen = s.ix,
    subject = chosen ? searchSubject(s, item) : null;
  s.chose = true;
  chosen?.chosen(subject!, s.hits.indexOf(item));
  if (item.kind !== "hit") {
    loc.cancel();
    closePalette(s);
    requestAnimationFrame(() => {
      if (item.kind === "work_item")
        document.dispatchEvent(new CustomEvent("molis-work:work-item-switch", { detail: { item_id: item.id } }));
      else if (item.kind === "memory") openMemory({ view: "one", id: item.id });
      else if (item.kind === "plugin") {
        host.openPlugin?.(item.id);
        openMobileDoc(host);
      } else document.querySelector<HTMLElement>(item.selector)?.click();
    });
    return;
  }
  const hit = item.hit;
  const away = (row: SearchHit) =>
    home || (Boolean(row.project_id) && Boolean(host.projectId) && row.project_id !== host.projectId);
  const spaceOf = (row: SearchHit) => row.project_id ?? (host.projectId || PERSONAL_SPACE_PROJECT_ID);
  s.note = "";
  try {
    const opened = await searchRequest<SearchOpenResponse>(s, "/api/search/open", { hit_id: hit.hit_id });
    if (!current()) return;
    if (opened.state !== "ok") {
      chosen?.locate("refused", subject!, "failed", { state: opened.state });
      s.note =
        opened.state === "missing"
          ? globalThis.t.text("workbench.global-search.item-was-deleted-archived-has-been-removed-results")
          : globalThis.t.text("workbench.global-search.can-t-open-reason", { reason: opened.reason });
      if (opened.state === "missing")
        s.res = { ...s.res, hits: s.res.hits.filter((known) => known.hit_id !== hit.hit_id) };
      renderPalette(s);
      return;
    }
    closePalette(s);
    const address = opened.open || hit.open;
    if (!address) return;
    const target = { owner: hit.plugin_id, surface: address.surface, id: address.id };
    chosen?.locate("requested", subject!, undefined, { away: away(hit) });
    chosen?.locate("loading", subject!, undefined, { away: away(hit) });
    const text = hit.locator?.field !== "title" ? String(hit.locator?.text || "") : "";
    if (away(hit)) {
      loc.away(
        spaceOf(hit),
        target,
        hit.subject.kind,
        opened.title || hit.title,
        text,
        chosen ? { ref: chosen.ref, subject } : undefined,
      );
      return;
    }
    requestAnimationFrame(() =>
      loc.here(target, hit.subject.kind, opened.title || hit.title, text, (stage) =>
        chosen?.locate(stage, subject!, stage === "failed" ? "failed" : undefined, { surface: target.surface }),
      ),
    );
  } catch (error) {
    if (!current()) return;
    s.note = error;
    renderPalette(s);
  }
}

function bindSearchPaletteEvents(s: SearchState) {
  const { dlg, form, input, list, bar, scopes, host } = s;
  const chooseScope = (next: string) => {
    s.scope = next;
    try {
      sessionStorage.setItem("molis-work:search-scope", s.scope);
    } catch {
      /* Ignore sessionStorage write failure for search scope. */
    }
    resetQuery(s);
    input.focus();
  };
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (s.hits.length) void activateItem(s, s.hits[s.sel]);
    else list.querySelector<HTMLElement>("[data-global-search-create]")?.click();
  });
  input.addEventListener("input", () => {
    if (s.ime) return;
    resetQuery(s);
  });
  input.addEventListener("compositionstart", () => {
    s.ime = true;
  });
  input.addEventListener("compositionend", () => {
    s.ime = false;
    resetQuery(s);
  });
  bar?.addEventListener("click", (event) => {
    const button = (event.target as HTMLElement).closest<HTMLElement>("[data-global-search-scope-option]");
    if (button && scopes.includes(button.dataset.globalSearchScopeOption!))
      chooseScope(button.dataset.globalSearchScopeOption!);
  });
  const aim = (event: MouseEvent) => {
    const hit = (event.target as HTMLElement).closest<HTMLElement>("[data-global-search-hit]");
    if (!hit) {
      releasePointer(s);
      return;
    }
    s.hover = true;
    s.exact = true;
    const index = Number(hit.dataset.globalSearchHit);
    if (index !== s.sel) {
      s.sel = index;
      paintSelection(s);
    }
  };
  list.addEventListener("mousemove", aim);
  list.addEventListener("mousedown", aim);
  list.addEventListener("mouseleave", () => releasePointer(s));
  list.addEventListener("click", (event) => {
    const target = event.target as HTMLElement;
    if (target.closest<HTMLButtonElement>("[data-global-search-retry]")) {
      event.preventDefault();
      input.focus();
      if (s.res.memories === "failed") {
        readMemories(s);
        renderPalette(s);
        if (!needsRetry(s.res)) return;
      }
      void runQuery(s, s.res.failedAppend === true);
      return;
    }
    if (target.closest<HTMLElement>("[data-global-search-more]")) {
      event.preventDefault();
      void runQuery(s, true);
      return;
    }
    if (target.closest<HTMLElement>("[data-global-search-widen]")) {
      event.preventDefault();
      chooseScope("everywhere");
      return;
    }
    if (target.closest<HTMLElement>("[data-global-search-create]")) {
      event.preventDefault();
      host.createProject?.(input.value.trim());
      return;
    }
    if (target.closest<HTMLElement>("[data-global-search-past]")) {
      event.preventDefault();
      const words = input.value.trim();
      closePalette(s);
      host.lookInPast?.(words);
      return;
    }
    if (target.closest<HTMLElement>("[data-global-search-ask]")) {
      event.preventDefault();
      const words = input.value.trim();
      closePalette(s);
      host.askAssistant?.(words);
      return;
    }
    const hit = target.closest<HTMLElement>("[data-global-search-hit]");
    if (!hit) return;
    event.preventDefault();
    s.hover = false;
    void activateItem(s, s.hits[Number(hit.dataset.globalSearchHit)]);
  });
  dlg.addEventListener("close", () => {
    if (dlg.open) return;
    if (s.seen.size && !s.chose) s.ix?.dismissed();
    s.ix = null;
    clearTimeout(s.tRet);
    clearTimeout(s.tDeb);
    s.seq += 1;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
    giveFocusBack(s);
  });
  dlg.querySelector<HTMLElement>("[data-global-search-close]")?.addEventListener("click", () => closePalette(s));
  document.addEventListener("click", (event) => {
    const trigger = (event.target as HTMLElement).closest<HTMLElement>("[data-global-search-open]");
    if (!trigger) return;
    event.preventDefault();
    openPalette(s, trigger);
  });
}

function handleSearchPaletteKeyboard(s: SearchState, event: KeyboardEvent) {
  // While an input method is composing, the arrows, Enter and Esc are its own.
  if (composing(event)) return false;
  const meta = event.metaKey || event.ctrlKey;
  const shortcut = meta && !event.shiftKey && !event.altKey && event.key.toLowerCase();
  if (
    (shortcut === "k" || shortcut === "f") &&
    !Boolean((event.target as HTMLElement)?.closest?.<HTMLElement>(".xterm"))
  ) {
    event.preventDefault();
    if (!s.dlg.open) openPalette(s, document.activeElement as HTMLElement);
    else if (shortcut === "k") closePalette(s);
    else {
      releasePointer(s, true);
      s.input.focus();
    }
    return true;
  }
  if (!s.dlg.open) return false;
  releasePointer(s, true);
  if (meta && /^[1-9]$/.test(event.key)) {
    event.preventDefault();
    void activateItem(s, s.hits[Number(event.key) - 1]);
    return true;
  }
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    if (!s.hits.length) return true;
    s.sel = event.key === "ArrowDown" ? (s.sel + 1) % s.hits.length : s.sel <= 0 ? s.hits.length - 1 : s.sel - 1;
    s.exact = true;
    paintSelection(s);
    return true;
  }
  if (event.key === "Escape") {
    event.preventDefault();
    closePalette(s);
    return true;
  }
  return false;
}

function readSearchDirectory(platformRows: string[], doc: Document = document) {
  const entries = readClientPluginDirectory(doc);
  return {
    rows: [...new Set([...platformRows, ...entries.filter((entry) => entry.search_row).map((entry) => entry.id)])],
    views: Object.fromEntries(
      entries.filter((entry) => entry.record_views).map((entry) => [entry.id, entry.record_views!]),
    ) as Record<string, Readonly<Record<string, string>>>,
  };
}

function readInitialSearchScope(scopes: string[]) {
  try {
    const saved = sessionStorage.getItem("molis-work:search-scope");
    return scopes.includes(saved!) ? saved! : scopes[0];
  } catch {
    return scopes[0];
  }
}

/**
 * Workbench-owned search palette. Content comes from the system search (`search.query` through `/api/search/*`), so it
 * covers plugins and objects that were never opened; each plugin still owns how its object opens. Tools and quick actions
 * are local shortcuts filtered here.
 */
export const createGlobalSearch = (host: SearchHost) => {
  const home = Boolean(host.home);
  const dlg = document.querySelector<HTMLDialogElement>("[data-global-search-dialog]");
  const form = document.querySelector<HTMLFormElement>("[data-global-search-form]");
  const input = document.querySelector<HTMLInputElement>("[data-global-search]");
  const list = document.querySelector<HTMLElement>("[data-global-search-results]");
  const bar = document.querySelector<HTMLElement>("[data-global-search-scopes]");
  const stat = document.querySelector<HTMLElement>("[data-global-search-status]");
  if (!dlg || !form || !input || !list) return null;

  const platformRows = platformSearchRows().map(([plugin]) => plugin);
  let dir = readSearchDirectory(platformRows);
  document.addEventListener("molis-work:plugins-changed", (event) => {
    dir = readSearchDirectory(platformRows, (event as CustomEvent).detail?.next || document);
  });

  const hasProject = Boolean(host.projectId) || document.body.hasAttribute("data-board-view");
  const scopes =
    hasProject && host.projectId !== PERSONAL_SPACE_PROJECT_ID
      ? ["everywhere", "project", "personal"]
      : ["everywhere", "personal"];
  const loc = createSearchLocator(
    host,
    home,
    () => openMobileDoc(host),
    () => dir,
  );
  loc.resume();

  const state: SearchState = {
    host,
    home,
    dlg,
    form,
    input,
    list,
    bar,
    stat,
    scopes,
    scope: readInitialSearchScope(scopes),
    hits: [],
    items: [],
    sel: 0,
    ix: null,
    seen: new Set(),
    more: null,
    chose: false,
    exact: false,
    hover: false,
    defer: false,
    ime: false,
    from: null,
    res: emptyResults(),
    seq: 0,
    openSeq: 0,
    tDeb: undefined,
    tRet: undefined,
    tries: 0,
    note: "",
    loc,
  };
  document.addEventListener("molis-work:work-item-changed", (event) => {
    const items = (event as CustomEvent)?.detail?.items;
    if (Array.isArray(items)) state.items = items;
  });
  bindSearchPaletteEvents(state);
  return {
    open: (trigger: HTMLElement, query?: string) => openPalette(state, trigger, query),
    handleKeyboard: (event: KeyboardEvent) => handleSearchPaletteKeyboard(state, event),
    isOpen: () => dlg.open,
  };
};
