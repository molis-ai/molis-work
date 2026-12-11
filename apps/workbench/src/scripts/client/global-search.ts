import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
/**
 * Workbench-owned search palette. Content comes from the system search (`search.query` through `/api/search/*`), so it
 * covers plugins and objects that were never opened; each plugin still owns how its object opens. Tools and quick actions
 * are local shortcuts filtered here.
 */
import { platformSearchRows } from "../../search-rows.js";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";

/** Drop repeated plugin records before the result cap, so a second copy cannot crowd out a different record.
 *  Stringified into the browser factory. Type annotations are erased before that string is sent. */
export function takeSearchHits(
  items: readonly { plugin?: string; kind?: string; id?: string; search?: string }[],
  query: string,
  limit: number,
) {
  const q = String(query || "").trim().toLowerCase();
  const seen = new Set();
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

export const GLOBAL_SEARCH_FACTORY_SCRIPT = `(host) => {
  const { translate: readText, setMobileView, noteSearchActivity, openTabItem, openPlugin, openPluginRecord, expandDirectory, askAssistant, showToast, route, projectId, itemTabs: ITEM_TABS, records } = host;
  // \`home\`: the Home's project list (BL-041). No project is open there: every hit opens in its own space, and there are no tools or
  // quick actions to switch to.
  const home = Boolean(host.home);
  const dialog = document.querySelector("[data-global-search-dialog]");
  const form = document.querySelector("[data-global-search-form]");
  const input = document.querySelector("[data-global-search]");
  const results = document.querySelector("[data-global-search-results]");
  const scopeBar = document.querySelector("[data-global-search-scopes]");
  const statusLine = document.querySelector("[data-global-search-status]");
  if (!dialog || !form || !input || !results) return null;
  const escapeHtml = ${escapeHtml};
  const inTerminal = (target) => Boolean(target?.closest?.(".xterm"));
  const PLATFORM_SEARCH_ROWS = ${JSON.stringify(platformSearchRows().map(([plugin]) => plugin))};
  let RECORD_ROWS = [], RECORD_VIEWS = {};
  // Read search rows and record views dynamically from the runtime plugin directory so built-in, studio, and installed plugins behave identically (113-B1).
  const readDirectoryRows = (doc = document) => {
    const entries = JSON.parse(doc?.querySelector("script[data-plugin-directory]")?.textContent || "[]");
    RECORD_ROWS = [...new Set([...PLATFORM_SEARCH_ROWS, ...entries.filter((entry) => entry.search_row).map((entry) => entry.id)])];
    RECORD_VIEWS = Object.fromEntries(entries.filter((entry) => entry.record_views).map((entry) => [entry.id, entry.record_views]));
  };
  readDirectoryRows();
  document.addEventListener("molis-work:plugins-changed", (event) => readDirectoryRows(event.detail?.next || document));
  const takeSearchHits = ${takeSearchHits.toString()};
  // The palette lives on project pages; a page served from one database without a catalog (the fixture server) is a project page without a catalog id.
  const hasProject = Boolean(projectId) || document.body.hasAttribute("data-board-view");
  // \`everywhere\`: every open project of this Home and the person's own content, the person's reach from ⌘K (BLIND-21). In the personal
  // space and on the project list everything else is personal: “this project” would be the same thing twice, or nothing.
  const scopes = hasProject && projectId !== ${JSON.stringify(PERSONAL_SPACE_PROJECT_ID)} ? ["everywhere", "project", "personal"] : ["everywhere", "personal"];
  // A hit from another partition (the personal space or another project) opens in its own space. A page without a catalog id has no
  // other partitions: its hits are its own, opened in place.
  const away = (hit) => home || (Boolean(hit.project_id) && Boolean(projectId) && hit.project_id !== projectId);
  // The space a hit is shown in: its own partition. A Home-level record (project_id null: Shelf and the other Home modules) is in no
  // partition; it is shown where the person is, or, from the project list, which has no workbench of its own, in the personal space.
  const spaceOf = (hit) => hit.project_id ?? (projectId || ${JSON.stringify(PERSONAL_SPACE_PROJECT_ID)});
  // A hit opened in another space is handed to that space's page through this tab's session: the record and its matched words never
  // ride in the address.
  const LANDING = "molis-work:search-landing";
  let scope = (() => { try { const saved = sessionStorage.getItem("molis-work:search-scope"); return scopes.includes(saved) ? saved : scopes[0]; } catch { return scopes[0]; } })();
  let hits = [];
  let workItems = [];
  document.addEventListener("molis-work:work-item-changed", (event) => {
    const items = event?.detail?.items;
    if (Array.isArray(items)) workItems = items;
  });
  let selected = 0;
  // This opening of the palette as one interaction of the work records: what it showed, what was chosen, how finding it went.
  let interaction = null, presented = false, chose = false;
  const subjectOf = (item) => item.kind === "hit" ? records.subject(item.hit.subject.kind, item.hit.subject.id, item.hit.revision) : records.subject(item.kind, item.id);
  // Whether the person moved the selection themselves (arrows or pointer) since the words last changed.
  let explicit = false;
  let pointerOnHit = false;
  let pendingRender = false;
  let composing = false;
  let lastTrigger = null;
  const emptyResults = (query = "") => ({ query, status: query ? "loading" : "idle", hits: [], sources: [], projects: [], next: null, error: "" });
  let remote = emptyResults();
  let requestSeq = 0, opening = 0;
  let debounce = null;
  let retry = null;
  let retries = 0;
  let notice = "";
  const isOpen = () => dialog.open;
  const isBusy = () => composing || isOpen();
  const mobileDocument = () => { if (matchMedia("(max-width: 600px)").matches) setMobileView("document"); };
  const localGroups = (query) => {
    if (home) return [];
    const q = query.toLowerCase();
    const groups = [];
    const items = [...document.querySelectorAll('[data-plugin-strip] [data-plugin-id], [data-assistant-island] [data-plugin-id], [data-dock] [data-plugin-id]')]
      .filter((el) => !['home', 'market', 'settings'].includes(el.dataset.workSurfaceOpen))
      .map((el) => ({ kind: 'plugin', id: el.dataset.workSurfaceOpen, title: el.querySelector('span')?.textContent?.trim() || el.title, plugin: globalThis.t.text("workbench.global-search.plugin"), search: (el.textContent + ' ' + el.dataset.workSurfaceOpen).toLowerCase() }));
    const limit = q ? 12 : 8;
    const tools = takeSearchHits(items, q, limit);
    if (tools.length) groups.push({ label: globalThis.t.text("workbench.global-search.plugin"), items: tools });
    const actions = [
      ["home", globalThis.t.text("workbench.global-search.project-home"), "项目主页 home", '[data-plugin-id="home"]'],
      ["settings", globalThis.t.text("workbench.global-search.settings"), "设置 settings", '[data-plugin-id="settings"]'],
      ["market", globalThis.t.text("workbench.global-search.plugin-market"), "插件市场 market", '[data-plugin-id="market"]'],
    ].filter(([, title, keyword, selector]) => (title + " " + keyword).toLowerCase().includes(q) && document.querySelector(selector))
      .map(([id, title, , selector]) => ({ kind: "action", id, title, plugin: globalThis.t.text("workbench.global-search.quick-actions"), selector }));
    if (actions.length) {
      const group = { label: globalThis.t.text("workbench.global-search.quick-actions"), items: actions };
      if (q) groups.push(group);
      else groups.unshift(group);
    }
    return groups;
  };
  // Where an away hit lives, named on its group: the personal space (not on the project list, where it is the person's own), or the project.
  const placeOf = (hit) => {
    if (!away(hit) || !hit.project_id) return "";
    if (hit.project_id === ${JSON.stringify(PERSONAL_SPACE_PROJECT_ID)}) return home ? "" : globalThis.t.text("workbench.global-search.personal-space");
    return (remote.projects || []).find((project) => project.project_id === hit.project_id)?.title || globalThis.t.text("workbench.global-search.another-project");
  };
  const remoteGroups = () => {
    const byPlugin = new Map();
    for (const hit of remote.hits) {
      const place = placeOf(hit);
      const label = (hit.plugin_title || hit.plugin_id) + (place ? " · " + place : "");
      if (!byPlugin.has(label)) byPlugin.set(label, []);
      byPlugin.get(label).push({ kind: "hit", id: hit.subject.id, title: hit.title, plugin: label, hit });
    }
    return [...byPlugin.entries()].map(([label, items]) => ({ label, items }));
  };
  const statusMessage = (query) => {
    if (notice) return ["", notice];
    if (remote.status === "error") return ["failed", remote.error || globalThis.t.text("workbench.global-search.search-unavailable-right-now-try-again-shortly")];
    if (!query) return ["", globalThis.t.text(scope === "everywhere" ? (home ? "workbench.global-search.search-all-projects-personal" : "workbench.global-search.search-all-projects-personal-jump-tool-name")
      : scope === "project" ? "workbench.global-search.search-project-jump-tool-name"
      : home ? "workbench.global-search.search-personal" : "workbench.global-search.search-personal-content-jump-tool-name")];
    if (remote.status === "loading" && !remote.hits.length) return ["running", globalThis.t.text("workbench.global-search.searching")];
    const indexing = remote.sources.filter((source) => source.state === "indexing").map((source) => source.title);
    if (indexing.length) return ["indexing", globalThis.t.text("workbench.global-search.building-search-index-list", { list: indexing.join(globalThis.t.text("common.list.separator")) })];
    const failing = remote.sources.filter((source) => ["failed", "stale", "unavailable"].includes(source.state));
    if (failing.length) return ["partial", globalThis.t.text("workbench.global-search.some-content-can-t-be-searched-right-now-list", { list: failing.map((source) => source.reason ? globalThis.t.text("workbench.global-search.unsearchable-source", { title: source.title, reason: source.reason }) : source.title).join(globalThis.t.text("common.list.separator")) })];
    // A project that is not open is not woken for a keystroke: say which ones were left out, so opening one is the person's choice.
    const closed = (remote.projects || []).filter((project) => !project.searched).map((project) => project.title);
    if (closed.length) return ["", globalThis.t.text("workbench.global-search.closed-projects-not-searched-list", { list: closed.join(globalThis.t.text("common.list.separator")) })];
    return ["", ""];
  };
  const paintSelection = () => {
    results.querySelectorAll("[data-global-search-hit]").forEach((button, index) => {
      button.setAttribute("aria-selected", String(index === selected));
    });
    const active = results.querySelector('[aria-selected="true"]');
    if (active) input.setAttribute("aria-activedescendant", active.id);
    else input.removeAttribute("aria-activedescendant");
    if (!pointerOnHit) active?.scrollIntoView({ block: "nearest" });
  };
  const snippetHtml = (hit) => {
    const text = String(hit.snippet || "");
    if (!text) return "";
    let html = "", at = 0;
    for (const [start, end] of (hit.highlights || []).filter(([start, end]) => start >= 0 && end > start && end <= text.length).sort((a, b) => a[0] - b[0])) {
      if (start < at) continue;
      html += escapeHtml(text.slice(at, start)) + "<mark>" + escapeHtml(text.slice(start, end)) + "</mark>";
      at = end;
    }
    return '<span class="global-search-hit-snippet">' + html + escapeHtml(text.slice(at)) + "</span>";
  };
  const paintScopes = () => {
    if (!scopeBar) return;
    scopeBar.hidden = scopes.length < 2;
    scopeBar.querySelectorAll("[data-global-search-scope-option]").forEach((button) => {
      button.hidden = !scopes.includes(button.dataset.globalSearchScopeOption);
      button.setAttribute("aria-pressed", String(button.dataset.globalSearchScopeOption === scope));
    });
  };
  const render = () => {
    // Even changing the status line can move the aimed row. Keep the drawn list and its click targets together.
    if (pointerOnHit) { pendingRender = true; return; }
    pendingRender = false;
    const previous = explicit && hits[selected];
    const query = remote.query;
    const q = query.toLowerCase();
    const matchedItems = home ? [] : takeSearchHits(
      workItems
        .filter((item) => item.state === "ok" && (!item.completed || Boolean(q)))
        .map((item) => ({ kind: "work_item", id: item.item_id, title: item.name, plugin: globalThis.t.text("workbench.global-search.work-items"), search: item.name.toLowerCase() })),
      q,
      6,
    );
    const itemGroup = matchedItems.length ? [{ label: globalThis.t.text("workbench.global-search.work-items"), items: matchedItems }] : [];
    const groups = localGroups(query);
    const content = remoteGroups();
    // Work items first in ⌘K (specs/work-mainline §4.1), then content hits, then tools.
    const ordered = [...itemGroup, ...content, ...groups];
    const incomplete = remote.status === "error" || remote.sources.some(source => ["failed","stale","unavailable","indexing"].includes(source.state));
    const retryButton = incomplete && remote.status !== "loading" ? '<button type="button" class="mw-btn mw-btn--ghost" data-global-search-retry>' + escapeHtml(globalThis.t.text("common.control.retry")) + '</button>' : "";
    const noContent = query && !content.length && remote.status === "done" && !incomplete;
    // Asking the Assistant is a separate, explicit button: it is not a result, and Enter on no results starts nothing.
    const ask = noContent && typeof askAssistant === "function"
      ? '<button class="mw-btn mw-btn--ghost global-search-ask" type="button" data-global-search-ask>' + escapeHtml(globalThis.t.text("workbench.global-search.ask-assistant-about", { query: query.trim() })) + "</button>" : "";
    hits = ordered.flatMap((group) => group.items);
    if (previous) selected = hits.findIndex(item => item.kind === previous.kind && (item.kind === "hit" ? item.hit.hit_id === previous.hit.hit_id : item.id === previous.id));
    if (hits.length && (selected < 0 || selected >= hits.length)) selected = explicit ? hits.length - 1 : 0;
    if (statusLine) {
      const [state, text] = statusMessage(query);
      if (typeof text === "string") statusLine.textContent = text;
      else molisWorkRequest.show(statusLine, text);
      statusLine.hidden = !text;
      if (state) statusLine.dataset.mwState = state;
      else delete statusLine.dataset.mwState;
    }
    paintScopes();
    if (!ordered.length) {
      const waiting = query && remote.status === "loading";
      results.innerHTML = waiting || incomplete ? retryButton : '<p class="global-search-empty">' + escapeHtml(globalThis.t.text("workbench.global-search.no-matching-items")) + "</p>" + ask;
      input.removeAttribute("aria-activedescendant");
      return;
    }
    let index = 0;
    results.innerHTML = ordered.map((group) => {
      const rows = group.items.map((item) => {
        const shortcut = index < 9 ? "<kbd>⌘" + (index + 1) + "</kbd>" : "";
        const body = item.kind === "hit"
          ? '<span class="global-search-hit-main"><span class="global-search-hit-title" title="' + escapeHtml(item.title) + '">' + escapeHtml(item.title) + "</span>" + snippetHtml(item.hit) + "</span>"
          : '<span class="global-search-hit-title" title="' + escapeHtml(item.title) + '">' + escapeHtml(item.title) + "</span>";
        const kind = item.kind === "hit" ? item.hit.subject.kind : item.kind;
        const html = '<button class="global-search-hit' + (item.kind === "hit" ? " is-content" : "") + '" type="button" role="option" tabindex="-1" id="global-search-hit-' + index + '" data-global-search-hit="' + index + '" data-global-search-id="' + escapeHtml(item.id) + '" data-global-search-kind="' + escapeHtml(kind) + '" aria-selected="' + String(index === selected) + '">' + body + '<span class="global-search-hit-plugin">' + escapeHtml(item.plugin) + "</span>" + shortcut + "</button>";
        index += 1;
        return html;
      }).join("");
      return '<section class="global-search-group"><h3>' + escapeHtml(group.label) + "</h3>" + rows + "</section>";
    }).join("") + retryButton + (remote.next ? '<button class="mw-btn mw-btn--ghost global-search-more" type="button" data-global-search-more>' + escapeHtml(globalThis.t.text("workbench.global-search.show-more-results")) + "</button>" : "")
      // Tools matched but content did not: say so about content only, not as if nothing matched.
      + (ask ? '<p class="global-search-empty">' + escapeHtml(globalThis.t.text("workbench.global-search.no-content-matches")) + "</p>" + ask : "");
    paintSelection();
  };
  const releasePointer = (keepSelection = false) => {
    pointerOnHit = false;
    if (!pendingRender) return;
    if (!keepSelection) { selected = 0; explicit = false; }
    render();
  };
  const request=(path,body)=>molisWorkRequest(route(path),{body,readOnly:true,fallback:globalThis.t.text("workbench.global-search.search-unavailable-right-now-try-again-shortly")});
  const search = async (append = false) => {
    const { query } = remote;
    clearTimeout(retry);
    if (!query || !dialog.open) return;
    const seq = ++requestSeq;
    if (!append && remote.status !== "loading") {
      remote = { ...remote, status: "loading", error: "" };
      render();
    }
    try {
      const result = await request("/api/search/query", { query, scope, limit: 20, ...(append && remote.next ? { cursor: remote.next } : {}) });
      if (seq !== requestSeq || !dialog.open) return;
      const merged = append ? [...remote.hits, ...result.hits.filter((hit) => !remote.hits.some((known) => known.hit_id === hit.hit_id))] : result.hits;
      remote = { query, status: "done", hits: merged, sources: result.sources || [], projects: result.projects || [], next: result.next_cursor, error: "" };
      render();
      if (interaction) { presented = true; interaction.presented(hits.map(subjectOf), { scope, more: append }); }
      // The first index is still being built: ask again shortly, while the person is still looking.
      if (result.sources?.some((source) => source.state === "indexing") && retries < 12) {
        retries += 1;
        retry = setTimeout(() => { if (dialog.open && input.value.trim() === query) void search(); }, 900);
      }
    } catch (error) {
      if (seq !== requestSeq || !dialog.open) return;
      remote = { ...remote, status: "error", error, failedAppend: append };
      render();
    }
  };
  const resetQuery = () => {
    clearTimeout(debounce); clearTimeout(retry); requestSeq += 1; opening += 1;
    selected = 0; explicit = false;
    pointerOnHit = false;
    retries = 0; notice = "";
    remote = emptyResults(input.value.trim());
    render();
    if (remote.query) debounce = setTimeout(() => void search(), 140);
  };
  // \`returnTo\`: where focus goes once it has closed, in place of what opened it (the project list's ⌘K keeps its filter).
  const close = (returnTo) => {
    if (returnTo?.nodeType === 1) lastTrigger = returnTo;
    if (dialog.open) dialog.close();
  };
  // The workbench's own documents: this page and the side panel's panes (workbench pages of this origin). A plugin's page is a frame of
  // its own that the shell never reads; it is asked with \`open-record\` instead.
  const documents = () => [document, ...[...document.querySelectorAll('#side-panel iframe[data-pane-owner="side"]')].map((frame) => { try { return frame.contentDocument; } catch { return null; } }).filter(Boolean)];
  // After the owner opened the object in a surface the workbench draws, bring the matched words into view in whichever pane shows it.
  // For opaque \`srcdoc\` plugin frames, ask the frame over its MessagePort (\`molis-work:locate-text\`, BLIND-21) instead of probing its DOM.
  // \`report(stage)\`: the surface came into view, the words were brought into view, or, after five seconds, only the surface or nothing.
  const locate = (surface, text, report) => {
    const needle = String(text || "").trim().toLowerCase();
    const started = Date.now();
    let seen = false;
    let inFlight = false;
    const scheduleNext = () => {
      if (Date.now() - started > 5000) { report(seen ? "degraded" : "failed"); return; }
      setTimeout(tick, 150);
    };
    const attempt = () => {
      for (const doc of documents()) {
        const roots = [...doc.querySelectorAll('[data-work-surface="' + surface + '"]')].filter((el) => !el.closest("[hidden]") && el.getClientRects().length);
        if (!roots.length && doc !== document && doc.body) roots.push(doc.body);
        for (const root of roots) {
          if (!seen) { seen = true; report("visible"); }
          if (!needle) return "done";
          const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const at = String(node.nodeValue || "").toLowerCase().indexOf(needle);
            const parent = node.parentElement;
            if (at < 0 || !parent || !parent.getClientRects().length || parent.closest("[data-global-search-dialog], script, style, [hidden]")) continue;
            const range = doc.createRange();
            range.setStart(node, at); range.setEnd(node, at + needle.length);
            parent.scrollIntoView({ block: "center", behavior: "instant" });
            const view = doc.defaultView;
            if (view?.CSS?.highlights && view.Highlight) {
              if (!doc.querySelector("style[data-search-hit-style]")) {
                const style = doc.createElement("style"); style.dataset.searchHitStyle = "";
                style.textContent = "::highlight(molis-search-hit){background:color-mix(in srgb, var(--hue-yellow-fill) 55%, transparent);color:inherit}";
                doc.head.append(style);
              }
              view.CSS.highlights.set("molis-search-hit", new view.Highlight(range));
              doc.documentElement.dataset.searchHit = needle;
              setTimeout(() => { view.CSS.highlights.delete("molis-search-hit"); delete doc.documentElement.dataset.searchHit; }, 6000);
            } else {
              const selection = view?.getSelection?.(); selection?.removeAllRanges(); selection?.addRange(range);
            }
            report("highlighted");
            return "done";
          }
        }
      }
      if (needle && !inFlight) {
        let replied = false;
        let timeoutId = 0;
        const reply = (found) => {
          if (replied) return;
          replied = true;
          clearTimeout(timeoutId);
          inFlight = false;
          if (!seen) { seen = true; report("visible"); }
          if (found) { report("highlighted"); return; }
          scheduleNext();
        };
        const claimed = documents().some((doc) => !doc.dispatchEvent(new CustomEvent("molis-work:locate-text", {
          cancelable: true,
          detail: { surface, text: String(text || "").trim(), reply },
        })));
        if (claimed) {
          if (!replied) {
            inFlight = true;
            timeoutId = setTimeout(() => reply(false), Math.max(150, 5000 - (Date.now() - started)));
          }
          return "pending";
        }
      }
      return "retry";
    };
    const tick = () => {
      const outcome = attempt();
      if (outcome === "done" || outcome === "pending") return;
      scheduleNext();
    };
    setTimeout(tick, 120);
  };
  const openTarget = (target, _kind, title) => {
    const surface = target.surface, id = target.id;
    expandDirectory?.(surface);
    if (surface === "artifacts") openTabItem?.("artifacts", id.startsWith("/projects/") ? id : route(id), title);
    else if (ITEM_TABS.includes(surface)) openTabItem?.(surface, id, title);
    else if (RECORD_ROWS.includes(surface)) openPluginRecord?.(surface, id);
    else openPlugin?.(surface);
    mobileDocument();
  };
  const activeTabOfFocusedPane = () => {
    const pane = document.querySelector("[data-tab-pane].is-focused") || document.querySelector("[data-tab-pane]");
    if (!pane) return null;
    const chrome = document.querySelector("[data-titlebar-tabs]");
    const strip = chrome?.checkVisibility?.({ visibilityProperty: true }) && chrome.dataset.chromePane === pane.dataset.tabPane
      ? chrome : pane.querySelector("[data-tab-strip]");
    return strip?.querySelector('[data-tab-id][aria-current="page"]') || null;
  };
  // A plugin view listing the kind in \`record_kinds\` was opened on that view; hand it the record and the matched words (\`open-record\`,
  // which its frame claims once it is drawn) and let the page show and mark them itself. A record the page did not show gets one quiet line.
  const askRecord = (surface, view, request, report, itemId = "") => {
    const started = Date.now();
    const reply = (shown) => {
      if (!shown) { report("failed"); showToast?.(globalThis.t.text("workbench.global-search.record-not-shown")); return; }
      report("visible");
      if (request.text) report("highlighted");
    };
    const tick = () => {
      // If the user already left the opened item tab before this delayed ask ran, do not hijack the new tab back to it.
      if (itemId) {
        const tab = activeTabOfFocusedPane();
        if (tab && (tab.dataset.tabKind !== "item" || tab.dataset.plugin !== surface || tab.dataset.itemId !== itemId)) return;
      }
      const claimed = documents().some((doc) => !doc.dispatchEvent(new CustomEvent("molis-work:open-record", { cancelable: true, detail: { surface, view, request, reply } })));
      if (claimed) return;
      if (Date.now() - started > 5000) { reply(false); return; }
      setTimeout(tick, 150);
    };
    requestAnimationFrame(tick);
  };
  const openHere = (target, kind, title, text, report) => {
    const view = Object.hasOwn(RECORD_VIEWS, target.surface) && Object.hasOwn(RECORD_VIEWS[target.surface], kind) ? RECORD_VIEWS[target.surface][kind] : "";
    if (!view) { openTarget(target, kind, title); locate(target.surface, text, report); return; }
    expandDirectory?.(target.surface);
    const asItem = ITEM_TABS.includes(target.surface);
    if (asItem) openTabItem?.(target.surface, target.id, title);
    else openPlugin?.(target.surface, view);
    mobileDocument();
    askRecord(target.surface, view, { kind, id: target.id, ...(text ? { text } : {}), reason: "search" }, report, asItem ? target.id : "");
  };
  // The object's own space opens it the same way, on arrival: the page is addressed by project only, and the record and its words
  // wait in this tab's session for that page to take them.
  const openElsewhere = (project, target, kind, title, text) => {
    try { sessionStorage.setItem(LANDING, JSON.stringify({ project, target: { surface: target.surface, id: target.id }, kind, title, text, at: Date.now() })); }
    catch { /* Without the session the space opens at its start. */ }
    location.assign("/projects/" + encodeURIComponent(project) + "/");
  };
  // Only the top page of the space it names takes it (a side pane shares this tab's session).
  const landed = (() => {
    if (home || !projectId || window !== window.top) return null;
    try {
      const landing = JSON.parse(sessionStorage.getItem(LANDING) || "null");
      if (!landing || landing.project !== projectId) return null;
      sessionStorage.removeItem(LANDING);
      // A hand-off is for the navigation it started; one left behind by a page that never arrived opens nothing later.
      return Math.abs(Date.now() - Number(landing.at)) < 60000 && typeof landing.target?.surface === "string" && typeof landing.target?.id === "string" ? landing : null;
    } catch { return null; }
  })();
  if (landed) setTimeout(() => requestAnimationFrame(() => openHere(landed.target, String(landed.kind || ""), String(landed.title || ""), String(landed.text || ""), () => {})), 0);
  const activate = async (item) => {
    if (!item) return;
    const attempt = ++opening;
    const current = () => attempt === opening && dialog.open;
    const chosen = interaction, subject = chosen ? subjectOf(item) : null;
    chose = true; chosen?.chosen(subject, hits.indexOf(item));
    if (item.kind === "work_item") {
      close();
      requestAnimationFrame(() => document.dispatchEvent(new CustomEvent("molis-work:work-item-switch", { detail: { item_id: item.id } })));
      return;
    }
    if (item.kind === "plugin") {
      close();
      requestAnimationFrame(() => { openPlugin?.(item.id); mobileDocument(); });
      return;
    }
    if (item.kind === "action") { close(); requestAnimationFrame(() => document.querySelector(item.selector)?.click()); return; }
    const hit = item.hit;
    notice = "";
    try {
      // The owner confirms the object still exists and this person may read it before anything opens.
      const opened = await request("/api/search/open", { hit_id: hit.hit_id });
      if (!current()) return;
      if (opened.state !== "ok") {
        chosen?.locate("refused", subject, "failed", { state: opened.state });
        notice = opened.state === "missing" ? globalThis.t.text("workbench.global-search.item-was-deleted-archived-has-been-removed-results") : (globalThis.t.text("workbench.global-search.can-t-open-reason", { reason: opened.reason }));
        if (opened.state === "missing") remote = { ...remote, hits: remote.hits.filter((known) => known.hit_id !== hit.hit_id) };
        render();
        return;
      }
      close();
      const target = opened.open || hit.open;
      if (!target) return;
      chosen?.locate("requested", subject, undefined, { away: away(hit) });
      chosen?.locate("loading", subject, undefined, { away: away(hit) });
      const text = hit.locator?.field !== "title" ? String(hit.locator?.text || "") : "";
      if (away(hit)) { openElsewhere(spaceOf(hit), target, hit.subject.kind, opened.title || hit.title, text); return; }
      requestAnimationFrame(() => openHere(target, hit.subject.kind, opened.title || hit.title, text,
        (stage) => chosen?.locate(stage, subject, stage === "failed" ? "failed" : undefined, { surface: target.surface })));
    } catch (error) {
      if (!current()) return;
      notice=error;
      render();
    }
  };
  // \`query\`: open already searching for it (a word chosen in the context actions); the person can refine it.
  const open = (trigger, query) => {
    lastTrigger = trigger?.nodeType === 1 ? trigger : document.activeElement;
    if (!dialog.open) { interaction = records?.interaction("search") || null; presented = false; chose = false; }
    input.value = "";
    resetQuery();
    if (!dialog.open) dialog.showModal();
    input.setAttribute("aria-expanded", "true");
    input.focus();
    input.select();
    noteSearchActivity(500);
    if (typeof query === "string" && query.trim()) { input.value = query.trim(); input.dispatchEvent(new Event("input")); }
  };
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (selected >= 0) void activate(hits[selected]);
  });
  input.addEventListener("input", () => {
    if (composing) return;
    noteSearchActivity();
    resetQuery();
  });
  input.addEventListener("compositionstart", () => { composing = true; noteSearchActivity(); });
  input.addEventListener("compositionend", () => {
    composing = false;
    noteSearchActivity(500);
    resetQuery();
  });
  scopeBar?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-global-search-scope-option]");
    if (!button || !scopes.includes(button.dataset.globalSearchScopeOption)) return;
    scope = button.dataset.globalSearchScopeOption;
    try { sessionStorage.setItem("molis-work:search-scope", scope); } catch { /* Ignore sessionStorage write failure for search scope. */ }
    resetQuery();
    input.focus();
  });
  const aim = (event) => {
    const hit = event.target.closest("[data-global-search-hit]");
    if (!hit) { releasePointer(); return; }
    pointerOnHit = true;
    explicit = true;
    const index = Number(hit.dataset.globalSearchHit);
    if (index !== selected) { selected = index; paintSelection(); }
  };
  results.addEventListener("mousemove", aim);
  results.addEventListener("mousedown", aim);
  results.addEventListener("mouseleave", () => releasePointer());
  results.addEventListener("click", (event) => {
    if (event.target.closest("[data-global-search-retry]")) { event.preventDefault(); input.focus(); void search(remote.failedAppend === true); return; }
    if (event.target.closest("[data-global-search-more]")) { event.preventDefault(); void search(true); return; }
    if (event.target.closest("[data-global-search-ask]")) { event.preventDefault(); const words = input.value.trim(); close(); askAssistant?.(words); return; }
    const hit = event.target.closest("[data-global-search-hit]");
    if (!hit) return;
    event.preventDefault();
    pointerOnHit = false;
    void activate(hits[Number(hit.dataset.globalSearchHit)]);
  });
  dialog.addEventListener("close", () => {
    // The close event is dispatched later; reopened in between (Esc then ⌘K), it belongs to the previous session.
    if (dialog.open) return;
    if (presented && !chose) interaction?.dismissed();
    interaction = null;
    clearTimeout(retry); clearTimeout(debounce); requestSeq += 1;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
    if (lastTrigger?.nodeType === 1) lastTrigger.focus();
  });
  dialog.querySelector("[data-global-search-close]")?.addEventListener("click", close);
  document.addEventListener("click", (event) => {
    const trigger = event.target.closest("[data-global-search-open]");
    if (!trigger) return;
    event.preventDefault();
    open(trigger);
  });
  const handleKeyboard = (event) => {
    const meta = event.metaKey || event.ctrlKey;
    const shortcut = meta && !event.shiftKey && !event.altKey && event.key.toLowerCase();
    if ((shortcut === "k" || shortcut === "f") && !inTerminal(event.target)) {
      event.preventDefault();
      if (!isOpen()) open(document.activeElement);
      else if (shortcut === "k") close();
      else { releasePointer(true); input.focus(); }
      return true;
    }
    if (!isOpen()) return false;
    releasePointer(true);
    if (meta && /^[1-9]$/.test(event.key)) {
      event.preventDefault();
      void activate(hits[Number(event.key) - 1]);
      return true;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!hits.length) return true;
      if (event.key === "ArrowDown") selected = (selected + 1) % hits.length;
      else selected = selected <= 0 ? hits.length - 1 : selected - 1;
      explicit = true;
      paintSelection();
      return true;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      return true;
    }
    return false;
  };
  return { open, close, handleKeyboard, isBusy, isOpen };
}`;
