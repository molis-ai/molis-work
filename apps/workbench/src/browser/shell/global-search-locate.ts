import type { SearchOpenTarget } from "@molis-ai/molis-work-contracts/platform/actions";
import type { SearchHit, SearchQueryResponse } from "@molis-ai/molis-work-contracts/services/search";
import { searchHitCaption } from "@molis-ai/molis-work-design-system/browser";
import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { SearchHost } from "./ports.js";

export type SearchDestination = SearchOpenTarget & { owner: string };
export type SearchLocateReport = (stage: "visible" | "degraded" | "failed" | "highlighted") => void;

export type PaletteItem = { id: string; title: string; plugin: string } & (
  | { kind: "hit"; hit: SearchHit }
  | { kind: "action"; selector: string }
  | { kind: "work_item" }
  | { kind: "plugin" }
  | { kind: "memory" }
);
export type PaletteGroup = { label: string; items: PaletteItem[] };
export interface SearchResults extends Pick<SearchQueryResponse, "hits" | "sources"> {
  /** The person's memories with these words in them, asked of their owner each time: the search index keeps no copy of a memory. */
  memories: readonly PaletteItem[] | "loading" | "failed";
  projects: NonNullable<SearchQueryResponse["projects"]>;
  next: string | null;
  query: string;
  status: string;
  error: unknown;
  failedAppend?: boolean;
}

export const emptyResults = (query = ""): SearchResults => ({
  query,
  status: query ? "loading" : "idle",
  hits: [],
  memories: [],
  sources: [],
  projects: [],
  next: null,
  error: "",
});

export function buildRemoteGroups(remote: SearchResults): PaletteGroup[] {
  const byPlugin = new Map<string, PaletteItem[]>();
  for (const hit of remote.hits) {
    const label = searchHitCaption(hit, globalThis.t.text);
    if (!byPlugin.has(label)) byPlugin.set(label, []);
    byPlugin.get(label)!.push({ kind: "hit", id: hit.subject.id, title: hit.title, plugin: label, hit });
  }
  const groups = [...byPlugin.entries()].map(([label, items]) => ({ label, items }));
  return typeof remote.memories !== "string" && remote.memories.length
    ? [...groups, { label: globalThis.t.text("workbench.memory-page.title"), items: [...remote.memories] }]
    : groups;
}

export function formatSearchStatus(
  query: string,
  notice: unknown,
  remote: SearchResults,
  scope: string,
  home: boolean,
): [string, unknown] {
  if (notice) return ["", notice];
  if (remote.status === "error")
    return [
      "failed",
      remote.error || globalThis.t.text("workbench.global-search.search-unavailable-right-now-try-again-shortly"),
    ];
  if (!query)
    return [
      "",
      globalThis.t.text(
        scope === "everywhere"
          ? home
            ? "workbench.global-search.search-all-projects-personal"
            : "workbench.global-search.search-all-projects-personal-jump-tool-name"
          : scope === "project"
            ? "workbench.global-search.search-project-jump-tool-name"
            : home
              ? "workbench.global-search.search-personal"
              : "workbench.global-search.search-personal-content-jump-tool-name",
      ),
    ];
  if (remote.status === "loading" && !remote.hits.length && !remote.memories.length)
    return ["running", globalThis.t.text("workbench.global-search.searching")];
  const indexing = remote.sources.filter((source) => source.state === "indexing").map((source) => source.title);
  if (indexing.length)
    return [
      "indexing",
      globalThis.t.text("workbench.global-search.building-search-index-list", { list: globalThis.listArg(indexing) }),
    ];
  const failing = remote.sources.filter((source) => ["failed", "stale", "unavailable"].includes(source.state));
  const unread = remote.memories === "failed" ? [globalThis.t.text("workbench.memory-page.title")] : [];
  if (failing.length || unread.length)
    return [
      "partial",
      globalThis.t.text("workbench.global-search.some-content-can-t-be-searched-right-now-list", {
        list: globalThis.listArg(
          failing
            .map((source) =>
              source.reason
                ? globalThis.t.text("workbench.global-search.unsearchable-source", {
                    title: source.title,
                    reason: source.reason,
                  })
                : source.title,
            )
            .concat(unread),
        ),
      }),
    ];
  if (remote.memories === "loading") return ["running", globalThis.t.text("workbench.global-search.searching")];
  // A project that is not open is not woken for a keystroke: say which ones were left out, so opening one is the person's choice.
  const closed = (remote.projects || []).filter((project) => !project.searched).map((project) => project.title);
  if (closed.length)
    return [
      "",
      globalThis.t.text("workbench.global-search.closed-projects-not-searched-list", {
        list: globalThis.listArg(closed),
      }),
    ];
  return ["", ""];
}

function buildSnippetHtml(hit: SearchHit) {
  const text = String(hit.snippet || "");
  if (!text) return "";
  let html = "",
    at = 0;
  for (const [start, end] of (hit.highlights || [])
    .filter(([start, end]) => start >= 0 && end > start && end <= text.length)
    .sort((a, b) => a[0] - b[0])) {
    if (start < at) continue;
    html += escapeHtml(text.slice(at, start)) + "<mark>" + escapeHtml(text.slice(start, end)) + "</mark>";
    at = end;
  }
  return '<span class="global-search-hit-snippet">' + html + escapeHtml(text.slice(at)) + "</span>";
}

export function renderPaletteResultsHtml(
  ordered: PaletteGroup[],
  selected: number,
  retryButton: string,
  next: string | null,
  emptyActions: string,
  create: string,
) {
  let index = 0;
  return (
    ordered
      .map((group) => {
        const rows = group.items
          .map((item) => {
            const shortcut = index < 9 ? "<kbd>⌘" + (index + 1) + "</kbd>" : "";
            const body =
              item.kind === "hit"
                ? '<span class="global-search-hit-main"><span class="global-search-hit-title" title="' +
                  escapeHtml(item.title) +
                  '">' +
                  escapeHtml(item.title) +
                  "</span>" +
                  buildSnippetHtml(item.hit) +
                  "</span>"
                : '<span class="global-search-hit-title" title="' +
                  escapeHtml(item.title) +
                  '">' +
                  escapeHtml(item.title) +
                  "</span>";
            const kind = item.kind === "hit" ? item.hit.subject.kind : item.kind;
            const html =
              '<button class="global-search-hit' +
              (item.kind === "hit" ? " is-content" : "") +
              '" type="button" role="option" tabindex="-1" id="global-search-hit-' +
              index +
              '" data-global-search-hit="' +
              index +
              '" data-global-search-id="' +
              escapeHtml(item.id) +
              '" data-global-search-kind="' +
              escapeHtml(kind) +
              '" aria-selected="' +
              String(index === selected) +
              '">' +
              body +
              '<span class="global-search-hit-plugin">' +
              escapeHtml(item.plugin) +
              "</span>" +
              shortcut +
              "</button>";
            index += 1;
            return html;
          })
          .join("");
        return '<section class="global-search-group"><h3>' + escapeHtml(group.label) + "</h3>" + rows + "</section>";
      })
      .join("") +
    retryButton +
    (next
      ? '<button class="mw-btn mw-btn--ghost global-search-more" type="button" data-global-search-more>' +
        escapeHtml(globalThis.t.text("workbench.global-search.show-more-results")) +
        "</button>"
      : "") +
    // Tools matched but content did not: say so about content only, not as if nothing matched.
    (emptyActions
      ? '<p class="global-search-empty">' +
        escapeHtml(globalThis.t.text("workbench.global-search.no-content-matches")) +
        "</p>" +
        emptyActions
      : "") +
    create
  );
}

// A hit opened in another space is handed to that space's page through this tab's session: the record and its matched words never
// ride in the address.
const LANDING_KEY = "molis-work:search-landing";

type RecordedSubject = ReturnType<NonNullable<SearchHost["records"]>["subject"]>;

interface LocatorState {
  seq: number;
  owner: number;
  stop: (() => void) | null;
  host: SearchHost;
}

const cancelLocate = (state: LocatorState) => {
  state.seq += 1;
  const stop = state.stop;
  state.stop = null;
  stop?.();
};

// Search stays on the root opened by the workspace, even when two visible copies share a surface.
const locateDestination = (state: LocatorState, surface: string) => {
  const root = state.host.recordRoot?.();
  if (root?.dataset.workSurface !== surface) return null;
  const place = root.dataset.paneTab;
  return () =>
    root.isConnected &&
    !root.closest<HTMLElement>("[hidden]") &&
    root.dataset.paneTab === place &&
    state.host.recordRoot!() === root
      ? root
      : null;
};

const claimHighlight = (state: LocatorState, owner: number) => {
  state.owner = owner;
  return () => state.owner === owner;
};

// A DOM Range counts UTF-16 units in the original node. Lowercasing can expand a letter, for example İ.
function matchInOriginal(text: string, needle: string): [number, number] | undefined {
  const lower = text.toLowerCase();
  const at = lower.indexOf(needle);
  if (at < 0) return;
  const end = at + needle.length;
  if (lower.length === text.length) return [at, end];
  let start = 0, original = 0, folded = 0;
  for (const letter of text) {
    if (folded <= at) start = original;
    original += letter.length;
    folded += letter.toLowerCase().length;
    if (folded >= end) return [start, original];
  }
}

function highlightMatchInRoot(state: LocatorState, root: HTMLElement, needle: string, mine: number): boolean {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const match = matchInOriginal(node.nodeValue || "", needle);
    const parent = node.parentElement;
    if (
      !match ||
      !parent ||
      !parent.getClientRects().length ||
      parent.closest<HTMLDialogElement>("[data-global-search-dialog], script, style, [hidden]")
    )
      continue;
    const range = document.createRange();
    range.setStart(node, match[0]);
    range.setEnd(node, match[1]);
    parent.scrollIntoView({ block: "center", behavior: "instant" });
    const view = document.defaultView;
    if (view?.CSS?.highlights && view.Highlight) {
      if (!document.querySelector<HTMLElement>("style[data-search-hit-style]")) {
        const style = document.createElement("style");
        style.dataset.searchHitStyle = "";
        style.textContent =
          "::highlight(molis-search-hit){background:color-mix(in srgb, var(--hue-yellow-fill) 55%, transparent);color:inherit}";
        document.head.append(style);
      }
      const stillOwned = claimHighlight(state, mine);
      view.CSS.highlights.set("molis-search-hit", new view.Highlight(range));
      document.documentElement.dataset.searchHit = needle;
      setTimeout(() => {
        if (!stillOwned()) return;
        view.CSS.highlights.delete("molis-search-hit");
        delete document.documentElement.dataset.searchHit;
      }, 6000);
    } else {
      const selection = view?.getSelection?.();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
    return true;
  }
  return false;
}

// After the owner opened the object in a surface the workbench draws, bring the matched words into view in whichever pane shows it.
// For opaque `srcdoc` plugin frames, ask the frame over its MessagePort (`molis-work:locate-text`, BLIND-21) instead of probing its DOM.
// `report(stage)`: the surface came into view, the words were brought into view, or, after five seconds, only the surface or nothing.
function locateTextOnSurface(state: LocatorState, surface: string, text: string, report: SearchLocateReport) {
  cancelLocate(state);
  const mine = state.seq;
  const current = locateDestination(state, surface);
  const needle = String(text || "")
    .trim()
    .toLowerCase();
  const started = Date.now();
  let seen = false,
    inFlight = false;
  let tickTimer: ReturnType<typeof setTimeout> | undefined;
  let replyTimer: ReturnType<typeof setTimeout> | undefined;
  state.stop = () => {
    clearTimeout(tickTimer);
    clearTimeout(replyTimer);
  };
  const scheduleNext = () => {
    if (mine !== state.seq) return;
    if (Date.now() - started > 5000) {
      report(seen ? "degraded" : "failed");
      return;
    }
    tickTimer = setTimeout(tick, 150);
  };
  const attempt = () => {
    if (mine !== state.seq) return "done";
    const root = current?.();
    if (!root) return "done";
    if (root.getClientRects().length) {
      if (!seen) {
        seen = true;
        report("visible");
      }
      if (!needle) return "done";
      if (highlightMatchInRoot(state, root, needle, mine)) {
        report("highlighted");
        return "done";
      }
    }
    if (needle && !inFlight) {
      let replied = false;
      const reply = (found: boolean) => {
        if (replied || mine !== state.seq) return;
        replied = true;
        clearTimeout(replyTimer);
        inFlight = false;
        if (!seen) {
          seen = true;
          report("visible");
        }
        if (found) {
          report("highlighted");
          return;
        }
        scheduleNext();
      };
      const claimed = !document.dispatchEvent(
        new CustomEvent("molis-work:locate-text", {
          cancelable: true,
          detail: { surface, text: String(text || "").trim(), reply },
        }),
      );
      if (claimed) {
        if (!replied) {
          inFlight = true;
          replyTimer = setTimeout(() => reply(false), Math.max(150, 5000 - (Date.now() - started)));
        }
        return "pending";
      }
    }
    return "retry";
  };
  const tick = () => {
    if (mine !== state.seq) return;
    const outcome = attempt();
    if (outcome === "done" || outcome === "pending") return;
    scheduleNext();
  };
  tickTimer = setTimeout(tick, 120);
}

// A plugin view listing the kind in `record_kinds` was opened on that view; hand it the record and the matched words (`open-record`,
// which its frame claims once it is drawn) and let the page show and mark them itself. A record the page did not show gets one quiet line.
function askSurfaceRecord(
  state: LocatorState,
  showToast: SearchHost["showToast"],
  surface: string,
  view: string,
  request: { kind: string; id: string; text?: string; reason: string },
  report: SearchLocateReport,
) {
  cancelLocate(state);
  const seq = state.seq;
  const current = locateDestination(state, surface);
  const controller = new AbortController();
  const started = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined,
    frame = 0,
    settled = false;
  const cleanup = () => {
    clearTimeout(timer);
    timer = undefined;
    if (frame) {
      if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(frame);
      frame = 0;
    }
    document.removeEventListener("molis-work:place-changed", onPlaceChanged);
    if (state.stop === abort) state.stop = null;
  };
  const abort = () => {
    settled = true;
    cleanup();
    controller.abort();
  };
  const onPlaceChanged = () => {
    if (!current?.()) abort();
  };
  state.stop = abort;
  document.addEventListener("molis-work:place-changed", onPlaceChanged);
  const active = () => !settled && seq === state.seq && !controller.signal.aborted && Boolean(current?.());
  // Closing a tab settles its pending requests before the workspace finishes switching panes.
  const reply = (shown: boolean) =>
    queueMicrotask(() => {
      if (!active()) return;
      settled = true;
      cleanup();
      if (!shown) {
        report("failed");
        showToast?.(globalThis.t.text("workbench.global-search.record-not-shown"));
        return;
      }
      report("visible");
      if (request.text) report("highlighted");
    });
  const tick = () => {
    frame = 0;
    timer = undefined;
    const root = current?.();
    if (settled || seq !== state.seq || controller.signal.aborted || !root) {
      cleanup();
      return;
    }
    const claimed = !document.dispatchEvent(
      new CustomEvent("molis-work:open-record", {
        cancelable: true,
        detail: { surface, view, request, signal: controller.signal, reply },
      }),
    );
    if (claimed) return;
    if (Date.now() - started > 5000) {
      reply(false);
      return;
    }
    timer = setTimeout(tick, 150);
  };
  frame = requestAnimationFrame(tick);
}

export function createSearchLocator(
  host: SearchHost,
  home: boolean,
  mobileDocument: () => void,
  getDir: () => { rows: string[]; views: Record<string, Readonly<Record<string, string>>> },
) {
  const { openTabItem, openPlugin, openPluginRecord, expandDirectory, showToast, route, projectId, itemTabs, records } =
    host;
  const state: LocatorState = { seq: 0, owner: 0, stop: null, host };
  const openTarget = (target: SearchOpenTarget, _kind: string, title?: string) => {
    const surface = target.surface,
      id = target.id;
    expandDirectory?.(surface);
    if (surface === "artifacts") openTabItem?.("artifacts", id.startsWith("/projects/") ? id : route(id), title);
    else if (itemTabs.includes(surface)) openTabItem?.(surface, id, title);
    else if (getDir().rows.includes(surface)) openPluginRecord?.(surface, id);
    else openPlugin?.(surface);
    mobileDocument();
  };
  const openHere = (
    target: SearchDestination,
    kind: string,
    title: string,
    text: string,
    report: SearchLocateReport,
  ) => {
    cancelLocate(state);
    // A reader may name a surface local to its contribution. The record handler belongs to the plugin that declared the kind.
    const { owner, id } = target;
    const recordViews = getDir().views;
    const view =
      Object.hasOwn(recordViews, owner) && Object.hasOwn(recordViews[owner], kind) ? recordViews[owner][kind] : "";
    if (!view) {
      openTarget(target, kind, title);
      locateTextOnSurface(state, target.surface, text, report);
      return;
    }
    expandDirectory?.(owner);
    if (itemTabs.includes(owner)) openTabItem?.(owner, id, title);
    else openPlugin?.(owner, view);
    mobileDocument();
    askSurfaceRecord(state, showToast, owner, view, { kind, id, ...(text ? { text } : {}), reason: "search" }, report);
  };
  // The object's own space opens it the same way, on arrival: the page is addressed by project only, and the record and its words
  // wait in this tab's session for that page to take them.
  const openElsewhere = (
    project: string,
    target: SearchDestination,
    kind: string,
    title: string,
    text: string,
    record?: { ref: string; subject: RecordedSubject | null },
  ) => {
    try {
      sessionStorage.setItem(
        LANDING_KEY,
        JSON.stringify({ project, target, kind, title, text, at: Date.now(), ...(record ? { record } : {}) }),
      );
    } catch {
      /* Without the session the space opens at its start. */
    }
    location.assign("/projects/" + encodeURIComponent(project) + "/");
  };
  // Only the top page of the space it names takes it.
  const resumeLanding = () => {
    if (home || !projectId || window !== window.top) return;
    let landing: {
      project?: string;
      at?: unknown;
      target?: SearchDestination;
      kind?: string;
      title?: string;
      text?: string;
      record?: { ref?: string; subject?: RecordedSubject };
    } | null = null;
    try {
      const parsed = JSON.parse(sessionStorage.getItem(LANDING_KEY) || "null");
      if (!parsed || parsed.project !== projectId) return;
      sessionStorage.removeItem(LANDING_KEY);
      // A hand-off is for the navigation it started; one left behind by a page that never arrived opens nothing later.
      if (
        Math.abs(Date.now() - Number(parsed.at)) < 60000 &&
        typeof parsed.target?.owner === "string" &&
        typeof parsed.target.surface === "string" &&
        typeof parsed.target?.id === "string"
      )
        landing = parsed;
    } catch {
      return;
    }
    if (!landing?.target) return;
    const target = landing.target;
    // The search that chose it was in the space it came from: its finding stages go on here under the same interaction.
    const carried =
      landing.record && typeof landing.record.ref === "string" && records
        ? records.interaction("search", landing.record.ref)
        : null;
    const subject = carried && landing.record?.subject ? landing.record.subject : null;
    setTimeout(
      () =>
        requestAnimationFrame(() =>
          openHere(
            target,
            String(landing.kind || ""),
            String(landing.title || ""),
            String(landing.text || ""),
            (stage) =>
              subject &&
              carried?.locate(stage, subject, stage === "failed" ? "failed" : undefined, { surface: target.surface }),
          ),
        ),
      0,
    );
  };
  return { cancel: () => cancelLocate(state), here: openHere, away: openElsewhere, resume: resumeLanding };
}
