import { isAbortError } from "@molis-ai/molis-work-plugin-sdk/browser";
import { escapeHtml as esc, renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import type {
  ActionSubject,
  FileContent,
  FileEntriesPage,
  FileEntry,
  SearchOpenTarget,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { KnowledgeSearchResponse } from "@molis-ai/molis-work-contracts/services/knowledge";
import type { FileHandlerTarget } from "../../../file-handlers.js";
import { readClientPluginTitles } from "../../../client-directory.js";
import { subscribeShellEvents } from "../../shell-event-stream.js";
import type { RestoreSide, SideShown } from "../reviews.js";
import {
  readSideFileSources,
  type CardStatus,
  type Entry,
  type FilePage,
  type FilesHost,
  type FileSource,
  type FilesTarget,
  type Preview,
  type Selection,
} from "./sources.js";
import {
  bindCard,
  fileMark,
  fileTargetOf,
  paintFileHandlers,
  paintFileList,
  renderPreview,
  sizeText,
  type PreviewContent,
  type SearchResult,
} from "./card.js";

import { readPages } from "./pages.js";

function cardStatusLabel(item: CardStatus | undefined, modelReady: boolean) {
  if (!item) return null;
  if (item.excluded)
    return { tone: "muted", text: globalThis.t.text("workbench.side-panel-files.kept-agents") } as const;
  if (item.state === "pending")
    return {
      tone: "muted",
      text: modelReady
        ? globalThis.t.text("workbench.side-panel-files.sorting")
        : globalThis.t.text("workbench.side-panel-files.waiting"),
    } as const;
  if (item.state === "failed")
    return { tone: "problem", text: globalThis.t.text("workbench.side-panel-files.failed") } as const;
  if (item.state === "over_quota")
    return { tone: "problem", text: globalThis.t.text("workbench.side-panel-files.over-allowance") } as const;
  if (item.changed)
    return { tone: "attention", text: globalThis.t.text("workbench.side-panel-files.new-suggestion") } as const;
  return null;
}

function renderReadFailure(target: HTMLElement, error: unknown, retry: () => void): void {
  target.innerHTML =
    '<p class="side-files-problem" role="alert"></p>' +
    renderButton({ label: globalThis.t.text("common.control.retry"), size: "sm", variant: "secondary" });
  molisWorkRequest.show(
    target.querySelector("p")!,
    error,
    globalThis.t.text("workbench.side-panel-files.file-could-not-be-read"),
  );
  target.querySelector("button")!.addEventListener("click", retry);
}

interface ListedFiles extends FilePage {
  extraPages?: number;
  // A refresh must honor a click even if the requested page has not arrived yet.
  pendingDepth?: number;
  // A transient refresh error can leave fewer pages on screen than the person opened.
  retryDepth?: number;
}

interface FilesRuntime {
  root: HTMLElement;
  host: FilesHost;
  list: HTMLElement;
  filter: HTMLInputElement;
  browse: HTMLElement;
  preview: HTMLElement;
  body: HTMLElement;
  title: HTMLElement;
  meta: HTMLElement;
  openButton: HTMLElement;
  openLabel: Element | null;
  handlersBox: HTMLElement | null;
  cardBox: HTMLElement;
  back: HTMLButtonElement;
  fileIcon: string;
  reader: ReturnType<FilesHost["kit"]["materialsReader"]>;
  sources: FileSource[];
  sourcesFailed: boolean;
  entries: Map<string, ListedFiles>;
  loading: Promise<void> | null;
  current: Selection | null;
  positions: Map<string, number>;
  currentFileTarget: FileHandlerTarget | null;
  wide: boolean;
  states: Map<string, CardStatus>;
  modelReady: boolean;
  found: SearchResult | null;
  searchError: unknown;
  origin: (NonNullable<Preview["origin"]> & { restore?: RestoreSide }) | undefined;
  rendered: ReturnType<typeof renderPreview>;
  get<T>(path: string): Promise<T>;
  post<T>(path: string, body: unknown): Promise<T>;
  showCard(kind: string, id: string, request: Selection): Promise<void>;
  paint(): void;
  load(): Promise<void>;
  more(sourceId: string): Promise<void>;
  search(): void;
  show(on: boolean): void;
  setOpen(target: SearchOpenTarget | null): void;
  paintHandlers(target: FileHandlerTarget | null): void;
  closePreview(): void;
  paintPreview(file: PreviewContent, note?: string): void;
  stopReading(restore?: boolean): void;
  startReading(from?: Preview["origin"], restore?: RestoreSide): boolean;
  openFile(
    sourceId: string,
    kind: string,
    id: string,
    fallback?: Entry | null,
    from?: Preview["origin"],
    restore?: RestoreSide,
  ): Promise<void>;
  openGiven(given: Preview, restore?: RestoreSide): void;
}

const wordsAt = (at: string) =>
  globalThis.t.text("common.generated.formatted", { value: { kind: "date", at, style: "datetime-with-seconds" } });

async function openSideFile(
  rt: FilesRuntime,
  sourceId: string,
  kind: string,
  id: string,
  fallback?: Entry | null,
  from?: Preview["origin"],
  restore?: RestoreSide,
): Promise<void> {
  const source = rt.sources.find((item) => item.id === sourceId);
  const item =
    (rt.entries.get(sourceId)?.items || []).find((entry) => entry.subject.kind === kind && entry.subject.id === id) ||
    fallback ||
    null;
  if (!rt.startReading(from, restore)) return;
  const request: Selection = (rt.current = { source: sourceId, kind, id });
  rt.paint();
  rt.show(true);
  rt.closePreview();
  const projectFile = source?.plugin_id === "system.materials";
  const onPreview = (shown: boolean) => {
    if (rt.current !== request) return;
    if (!shown || !source?.plugin_id) delete rt.body.dataset.assistantContext;
    else rt.body.dataset.assistantContext = JSON.stringify({
      plugin_id: source.plugin_id,
      object: { kind, id, title: item?.title || "" },
    });
  };
  onPreview(!projectFile);
  rt.title.textContent = item?.title || globalThis.t.text("workbench.side-panel-files.files");
  rt.title.title = rt.title.textContent;
  const mark = rt.preview.querySelector<HTMLElement>("[data-file-mark]");
  if (mark) mark.innerHTML = fileMark(rt.title.textContent);
  const stamp = item?.updated_at ? document.createElement("time") : null;
  if (stamp) {
    stamp.dateTime = item!.updated_at!;
    stamp.textContent = item?.paged
      ? globalThis.t.text("common.generated.formatted", { value: { kind: "date", at: stamp.dateTime, style: "datetime" } })
      : wordsAt(stamp.dateTime);
  }
  const owner = source && readClientPluginTitles(document)[source.plugin_id];
  const details = [owner || source?.title, item?.folder?.join(" / "), item?.paged && item.title?.split(".").pop()?.toUpperCase(), sizeText(item?.size), !item?.paged && stamp].filter((detail): detail is string | HTMLTimeElement =>
    Boolean(detail),
  );
  rt.meta.replaceChildren(...details.flatMap((detail, index) => (index ? [" · ", detail] : [detail])));
  rt.setOpen(item?.open || null);
  rt.body.innerHTML =
    '<p class="side-files-note">' + esc(globalThis.t.text("workbench.side-panel-files.reading")) + "</p>";
  rt.body.scrollTop = 0;
  rt.paintHandlers(fileTargetOf(item, null));
  void rt.showCard(kind, id, request);
  try {
    const endpoint = "/api/side/files/content?source=" + encodeURIComponent(sourceId) +
      "&kind=" + encodeURIComponent(kind) + "&id=" + encodeURIComponent(id) +
      "&media_type=" + encodeURIComponent(item?.media_type || "");
    const key = JSON.stringify([sourceId, kind, id, item?.revision]);
    const load = async (page?: number) =>
      (await rt.get<{ content: FileContent | null }>(endpoint + (page ? "&page=" + page : ""))).content;
    const file = await load(item?.paged ? rt.positions.get(key) || 1 : undefined);
    if (rt.current !== request) return;
    if (!file) {
      rt.body.innerHTML =
        '<p class="side-files-note">' +
        esc(globalThis.t.text("workbench.side-panel-files.plugin-offers-no-preview-can-open-its-plugin")) +
        "</p>";
      return;
    }
    if (file.page) {
      rt.rendered = readPages(rt.body, file, { open: rt.openButton, stamp }, load, (page) => {
        request.page = page;
        rt.positions.set(key, page);
      }, renderReadFailure);
      // A handler needs the original file, never one slide's text; hydrate it in the background so slide 1 renders immediately and hydration failure never discards it.
      if (rt.handlersBox?.childElementCount) {
        void load().then((original) => {
          if (rt.current !== request) return;
          if (original?.revision === file.revision) rt.paintHandlers(fileTargetOf(item, original));
        }, () => undefined);
      }
      return;
    }
    rt.paintHandlers(fileTargetOf(item, file));
    if (
      projectFile &&
      (await rt.reader.open({ item, file, isCurrent: () => rt.current === request, onPreview }))
    )
      return;
    if (rt.current !== request) return;
    const raw =
      file.encoding === "base64"
        ? rt.host.route(
            "/api/side/files/raw?source=" +
              encodeURIComponent(sourceId) +
              "&kind=" +
              encodeURIComponent(kind) +
              "&id=" +
              encodeURIComponent(id),
          )
        : "";
    rt.paintPreview({ ...file, url: "", raw });
    if (projectFile) onPreview(true);
  } catch (error) {
    if (rt.current === request) {
      delete rt.body.dataset.assistantContext;
      renderReadFailure(rt.body, error, () => rt.openFile(sourceId, kind, id, fallback, from, restore));
    }
  }
}

function openGivenPreview(rt: FilesRuntime, given: Preview, restore?: RestoreSide): void {
  if (!rt.startReading(given.origin, restore)) return;
  rt.current = { source: "", kind: "", id: given.id || given.title || "" };
  rt.paint();
  rt.show(true);
  rt.closePreview();
  delete rt.body.dataset.assistantContext;
  rt.cardBox.hidden = true;
  rt.title.textContent = given.title || globalThis.t.text("workbench.side-panel-files.files");
  rt.title.title = rt.title.textContent;
  const mark = rt.preview.querySelector<HTMLElement>("[data-file-mark]");
  if (mark) mark.innerHTML = fileMark(rt.title.textContent);
  rt.meta.textContent = given.meta || "";
  rt.setOpen(given.open || null);
  rt.body.scrollTop = 0;
  rt.paintHandlers(fileTargetOf({ title: given.title, media_type: given.media_type }, null));
  rt.paintPreview(
    {
      title: given.title || "",
      media_type: given.media_type || "text/plain",
      encoding: "utf8",
      data: given.text || "",
      url: given.url,
      truncated: !!given.truncated,
      source_url: given.source_url || "",
      mark: given.mark,
    },
    given.problem || "",
  );
  if (given.mark) {
    const shown = rt.current;
    requestAnimationFrame(() => {
      if (rt.current !== shown) return;
      rt.body.querySelector("mark[data-mw-highlight]")?.scrollIntoView({ block: "center", behavior: "instant" });
    });
  }
}

function bindFileEvents(rt: FilesRuntime): void {
  rt.root.addEventListener("click", (event) => {
    const target = event.target as Element | null;
    if (target?.nodeType !== 1) return;
    const row = target.closest<HTMLElement>("[data-side-file]");
    if (row) {
      void rt.openFile(row.dataset.source!, row.dataset.kind!, row.dataset.id!);
      return;
    }
    const hit = target.closest<HTMLElement>("[data-knowledge-hit]");
    if (hit) {
      const source = rt.sources.find((item) => item.kinds.some((kind) => kind.kind === hit.dataset.kind))?.id;
      const name = hit.querySelector("strong")?.textContent || "";
      if (source)
        void rt.openFile(source, hit.dataset.kind!, hit.dataset.id!, {
          title: name,
          subject: { kind: hit.dataset.kind!, id: hit.dataset.id! },
          open: hit.dataset.surface ? { surface: hit.dataset.surface, id: hit.dataset.open! } : null,
        });
      else if (hit.dataset.surface) rt.host.openRecord?.(hit.dataset.surface, hit.dataset.open!, name);
      return;
    }
    const handlerButton = target.closest<HTMLElement>("[data-side-files-handler]");
    if (handlerButton && rt.currentFileTarget) {
      document.dispatchEvent(
        new CustomEvent("molis-work:open-file", {
          detail: {
            file: rt.currentFileTarget,
            mode: handlerButton.dataset.handlerMode || "any",
            surfaceId: handlerButton.dataset.handlerSurface || undefined,
          },
        }),
      );
      return;
    }
    const moreButton = target.closest<HTMLElement>("[data-side-files-more]");
    if (moreButton) {
      void rt.more(moreButton.dataset.sideFilesMore!);
      return;
    }
    const action = target.closest<HTMLElement>("[data-side-files-action]")?.dataset.sideFilesAction;
    if (action === "retry-search") {
      rt.search();
      return;
    }
    if (action === "refresh") {
      void rt.load();
      return;
    }
    if (action === "back") {
      if (rt.origin) {
        rt.stopReading(true);
        return;
      }
      rt.show(false);
      rt.current = null;
      rt.paintHandlers(null);
      rt.closePreview();
      rt.paint();
      rt.list.querySelector?.<HTMLElement>("[data-side-file]")?.focus();
      return;
    }
    if (action === "open" && rt.openButton.dataset.surface) {
      const surface = rt.openButton.dataset.surface,
        id = rt.openButton.dataset.id!,
        name = rt.title.textContent || "";
      const open = () => {
        if (!rt.host.openRecord?.(surface, id, name, rt.current?.page) || !rt.origin) return;
        // Restore only the side layout. Back would also focus the conversation we just left.
        const { restore } = rt.origin;
        rt.stopReading();
        restore?.("main");
      };
      if (surface !== "materials") return open();
      const at = id.indexOf(":"), shown = rt.current;
      const current = () => rt.current === shown && rt.openButton.checkVisibility({ visibilityProperty: true });
      void rt
        .post("/api/materials/open", { workspace_id: id.slice(0, at), path: id.slice(at + 1).split("/") })
        .then(() => { if (current()) open(); }, error => { if (current()) rt.reader.say(error); });
      return;
    }
    if (action === "source") {
      const url = target.closest<HTMLElement>("[data-url]")?.dataset.url;
      if (url)
        document.dispatchEvent(
          new CustomEvent("molis:side-open", { detail: { tab: "browser", target: { url }, focus: true } }),
        );
    }
  });
  rt.root.addEventListener("keydown", (event) => {
    if (
      event.key === "Escape" &&
      !rt.preview.hidden &&
      (!rt.wide || rt.origin) &&
      !(event.target as Element).closest?.("dialog")
    ) {
      event.preventDefault();
      if (rt.origin) {
        event.stopPropagation();
        rt.stopReading(true);
        return;
      }
      rt.show(false);
      rt.current = null;
      rt.closePreview();
      rt.paint();
    }
  });
}

// Follow the providers in this project's list. A preview the person already opened stays on its exact version.
function watchFileSources(rt: FilesRuntime): () => void {
  const project = document.body.dataset.projectId ?? null;
  let pending: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  const stream = subscribeShellEvents({
    frame(frame) {
      if (frame.kind === "invalidate") {
        if (frame.partition_id !== null && frame.partition_id !== project) return;
        if (frame.reader_partition_id !== undefined && frame.reader_partition_id !== project) return;
        if (!rt.loading && !rt.sources.some(source => source.plugin_id === frame.plugin_uuid)) return;
      } else if (frame.kind !== "reset") return;

      clearTimeout(pending);
      pending = setTimeout(async () => {
        // A save can race the first read. Joining that read alone would leave the old row in place.
        await rt.loading;
        if (closed) return;
        await rt.load();
      }, 400);
    },
  });
  return () => { closed = true; clearTimeout(pending); stream.close(); };
}

function bindSideShown(rt: FilesRuntime): void {
  let stopWatching: (() => void) | undefined;
  document.addEventListener("molis:side-shown", async (event) => {
    const { detail } = event as SideShown<FilesTarget>;
    if (detail?.tab !== "files") return;
    if (detail.open === false) {
      stopWatching?.();
      stopWatching = undefined;
      rt.stopReading(true);
      return;
    }
    stopWatching ??= watchFileSources(rt);
    const target = detail.target, trigger = document.activeElement;
    if (target?.preview) {
      rt.openGiven(target.preview, detail.restore);
      void rt.load();
    } else if (target?.subject) {
      // Another round can cancel this visit before the sources arrive. Restore its layout before the next visit starts.
      if (target.origin) {
        if (!rt.startReading(target.origin, detail.restore)) {
          detail.restore?.();
          return;
        }
        rt.show(false);
      }
      const request = (rt.current = { source: target.source || "", kind: target.subject.kind, id: target.subject.id });
      await rt.load();
      if (rt.current !== request) return;
      const source =
        target.source || rt.sources.find((item) => item.kinds.some((kind) => kind.kind === request.kind))?.id;
      if (source)
        void rt.openFile(
          source,
          target.subject.kind,
          target.subject.id,
          target.entry || (target.title ? { title: target.title, open: target.open || null } : null),
          target.origin,
          detail.restore,
        );
      else
        rt.openGiven(
          {
            title: target.title || globalThis.t.text("workbench.side-panel-files.content"),
            problem: globalThis.t.text("workbench.side-panel-files.cannot-preview-here"),
            open: target.open,
            origin: target.origin,
          },
          detail.restore,
        );
    } else {
      await rt.load();
      return;
    }
    // The sheet can hide its opener. A late result, including a failed preview, must not take focus from a draft.
    if (rt.origin && (document.activeElement === trigger || document.activeElement === document.body))
      rt.back.focus({ preventScroll: true });
  });
}

async function loadCardStates(
  rt: FilesRuntime,
  items: FileEntry[],
  into: Map<string, CardStatus>,
): Promise<boolean | undefined> {
  let modelReady: boolean | undefined;
  const subjects = items.map((item) => item.subject).filter(Boolean);
  for (let at = 0; at < subjects.length; at += 500) {
    const result = await rt
      .post<{ states: (CardStatus & ActionSubject)[]; model_ready: boolean }>("/api/knowledge/states", {
        subjects: subjects.slice(at, at + 500),
      })
      .catch(() => null);
    if (result) modelReady = result.model_ready !== false;
    for (const item of result?.states || []) into.set(item.kind + "\u0000" + item.id, item);
  }
  return modelReady;
}

function paintFilesList(rt: FilesRuntime): void {
  // A late search or card update must not replace the source error and its retry button.
  if (rt.sourcesFailed) return;
  const query = rt.filter.value.trim();
  paintFileList(rt.list, query, {
    sources: rt.sources,
    entries: rt.entries,
    current: rt.current,
    found: rt.found,
    fileIcon: rt.fileIcon,
    titles: readClientPluginTitles(document),
    status: (k, id) => cardStatusLabel(rt.states.get(k + "\u0000" + id), rt.modelReady),
  });
  if (query && rt.found && rt.found.query === query && rt.found.error) {
    const alert = rt.list.querySelector?.<HTMLElement>('p[role="alert"]');
    const retryButton = alert?.querySelector<HTMLElement>('[data-side-files-action="retry-search"]');
    if (alert && retryButton) {
      const message = document.createElement("span");
      molisWorkRequest.show(message, rt.searchError, globalThis.t.text("workbench.side-panel-files.search-error"));
      alert.replaceChildren(message, " ", retryButton);
    }
  }
}

async function readFilePage(rt: FilesRuntime, sourceId: string, cursor: string): Promise<FileEntriesPage> {
  const result = await rt.get<{ page: FileEntriesPage }>(
    "/api/side/files/entries?source=" + encodeURIComponent(sourceId) + "&cursor=" + encodeURIComponent(cursor),
  );
  return result.page;
}

async function refreshListedFiles(rt: FilesRuntime) {
  const read = await readSideFileSources(rt.get);
  // An import can move every boundary. Replay only the pages the person opened, following the new cursors.
  for (const [id, previous] of rt.entries) {
    const listing: ListedFiles | undefined = read.pages.get(id);
    const depth = Math.max(previous.retryDepth ?? previous.extraPages ?? 0, previous.pendingDepth ?? 0);
    if (!listing || !depth) continue;
    try {
      for (let i = 0; i < depth && listing.next; i++) {
        const page = await readFilePage(rt, id, listing.next);
        listing.items.push(...page.entries);
        listing.next = page.next_cursor;
        listing.extraPages = i + 1;
      }
    } catch (cause) {
      listing.error = { cause };
    }
    if (listing.error) listing.retryDepth = depth;
  }
  return read;
}

function loadFilesSources(rt: FilesRuntime): Promise<void> {
  if (rt.loading) return rt.loading;
  rt.loading = (async () => {
    rt.list.setAttribute("aria-busy", "true");
    try {
      const read = await refreshListedFiles(rt);
      const states = new Map<string, CardStatus>();
      const ready = await loadCardStates(rt, [...read.pages.values()].flatMap((held) => held.items), states);
      rt.states = states;
      if (ready !== undefined) rt.modelReady = ready;
      rt.sources = read.sources;
      rt.entries = read.pages;
      rt.sourcesFailed = false;
    } catch (error) {
      // Keep the last source identities so their next change can also retry this read.
      rt.sourcesFailed = true;
      renderReadFailure(rt.list, error, rt.load);
      return;
    } finally {
      rt.list.setAttribute("aria-busy", "false");
      rt.loading = null;
    }
    if (rt.filter.value.trim()) rt.search();
    else rt.paint();
  })();
  return rt.loading;
}

async function loadMoreFiles(rt: FilesRuntime, sourceId: string): Promise<void> {
  const held = rt.entries.get(sourceId);
  if (!held?.next || held.pendingDepth !== undefined) return;
  const extraPages = (held.extraPages ?? 0) + 1;
  if (rt.loading) {
    // The displayed cursor belongs to the previous list. Wait for the fresh page before asking for its successor.
    await rt.loading;
    const fresh = rt.entries.get(sourceId);
    if (!fresh) return;
    if (rt.sourcesFailed || fresh.error) {
      fresh.retryDepth = Math.max(fresh.retryDepth ?? 0, extraPages);
    } else if (fresh.next && (fresh.extraPages ?? 0) < extraPages) {
      return loadMoreFiles(rt, sourceId);
    }
    return;
  }
  held.pendingDepth = extraPages;
  try {
    const page = await readFilePage(rt, sourceId, held.next);
    if (rt.entries.get(sourceId) !== held) return;
    const ready = await loadCardStates(rt, page.entries, rt.states);
    if (rt.entries.get(sourceId) !== held) return;
    if (ready !== undefined) rt.modelReady = ready;
    rt.entries.set(sourceId, {
      items: [...held.items, ...page.entries], next: page.next_cursor, error: null,
      extraPages,
      retryDepth: page.next_cursor && held.retryDepth && held.retryDepth > extraPages ? held.retryDepth : undefined,
    });
    rt.paint();
  } catch (error) {
    if (rt.entries.get(sourceId) !== held) return;
    delete held.pendingDepth;
    rt.entries.set(sourceId, { ...held, error: { cause: error } });
    rt.paint();
  }
}

function createFilesSearch(rt: FilesRuntime): () => void {
  let searchTimer: ReturnType<typeof setTimeout> | undefined,
    searchId = 0;
  return () => {
    const id = ++searchId,
      query = rt.filter.value.trim();
    clearTimeout(searchTimer);
    rt.found = null;
    rt.searchError = null;
    rt.paint();
    if (!query || rt.sourcesFailed) return;
    searchTimer = setTimeout(async () => {
      try {
        const result = await molisWorkRequest<KnowledgeSearchResponse>(
          rt.host.route("/api/knowledge/search?q=" + encodeURIComponent(query)),
          { fallback: globalThis.t.text("workbench.side-panel-files.search-error") },
        );
        if (searchId === id && rt.filter.value.trim() === query) {
          rt.searchError = null;
          rt.found = { query, cards: result.cards || [] };
          rt.paint();
        }
      } catch (error) {
        if (searchId === id && rt.filter.value.trim() === query && !isAbortError(error)) {
          rt.searchError = error;
          rt.found = { query, cards: [], error: true };
          rt.paint();
        }
      }
    }, 300);
  };
}

function stopFilesReading(rt: FilesRuntime, onAbort: () => void, restore = false): void {
  const from = rt.origin;
  if (!from) return;
  rt.origin = undefined;
  from.signal.removeEventListener("abort", onAbort);
  delete rt.preview.dataset.returnable;
  delete document.body.dataset.sideReading;
  rt.back.title = globalThis.t.text("workbench.side-panel-files.back-files");
  rt.back.setAttribute("aria-label", rt.back.title);
  rt.current = null;
  rt.closePreview();
  rt.body.replaceChildren();
  rt.title.textContent = rt.title.title = rt.meta.textContent = "";
  rt.paintHandlers(null);
  rt.setOpen(null);
  rt.show(false);
  if (restore || from.signal.aborted) from.restore?.();
  if (restore && !from.signal.aborted) from.back();
}

export function mountFiles(host: FilesHost) {
  const root = document.querySelector<HTMLElement>("[data-side-files-root]");
  if (!root) return;
  const $ = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const openButton = $('[data-side-files-action="open"]');
  const get = <T>(path: string) =>
    molisWorkRequest<T>(host.route(path), {
      fallback: globalThis.t.text("workbench.side-panel-files.file-could-not-be-read"),
    });
  const post = <T>(path: string, body: unknown) =>
    molisWorkRequest<T>(host.route(path), {
      body,
      fallback: globalThis.t.text("workbench.side-panel-files.that-did-not-finish"),
    });
  const drop = () => stopFilesReading(rt, drop);

  const rt: FilesRuntime = {
    root,
    host,
    list: $("[data-side-files-list]"),
    filter: $<HTMLInputElement>("[data-side-files-filter]"),
    browse: $("[data-side-files-browse]"),
    preview: $("[data-side-files-preview]"),
    body: $("[data-side-files-body]"),
    title: $("[data-side-files-title]"),
    meta: $("[data-side-files-meta]"),
    openButton,
    openLabel: openButton.querySelector("span"),
    handlersBox: root.querySelector<HTMLElement>("[data-side-files-handlers]"),
    cardBox: $("[data-side-files-card]"),
    back: $<HTMLButtonElement>('[data-side-files-action="back"]'),
    fileIcon: root.querySelector("[data-side-files-icon]")?.innerHTML || "",
    reader: null!,
    sources: [],
    sourcesFailed: false,
    entries: new Map(),
    loading: null,
    current: null,
    positions: new Map(),
    currentFileTarget: null,
    wide: false,
    states: new Map(),
    modelReady: true,
    found: null,
    searchError: null,
    origin: undefined,
    rendered: undefined,
    get,
    post,
    showCard: async () => {},
    paint: () => paintFilesList(rt),
    load: () => loadFilesSources(rt),
    more: (sourceId) => loadMoreFiles(rt, sourceId),
    search: () => {},
    show(on) {
      rt.preview.hidden = !on;
      rt.browse.hidden = on && !rt.wide;
    },
    setOpen(target) {
      openButton.hidden = !target;
      openButton.dataset.surface = target?.surface || "";
      openButton.dataset.id = target?.id || "";
      if (rt.openLabel) {
        const plugin = target && readClientPluginTitles(document)[target.surface];
        rt.openLabel.textContent =
          target?.surface === "materials"
            ? globalThis.t.text("workbench.side-panel-files.open-main")
            : plugin
              ? globalThis.t.text("workbench.file-handlers.open-in-plugin", { plugin })
              : globalThis.t.text("workbench.side-panel-files.open-its-plugin");
      }
    },
    paintHandlers(target) {
      rt.currentFileTarget = target;
      paintFileHandlers(rt.handlersBox, target);
    },
    closePreview() {
      rt.rendered?.dispose();
      rt.rendered = undefined;
      rt.reader.close();
    },
    paintPreview(file, note) {
      rt.rendered?.dispose();
      rt.rendered = renderPreview(rt.body, host, file, note);
    },
    stopReading: (restore = false) => stopFilesReading(rt, drop, restore),
    startReading(from, restore) {
      // A subject keeps the same return path while its source list becomes a preview.
      if (rt.origin && rt.origin.signal === from?.signal && rt.origin.restore === restore) return true;
      drop();
      if (!from || !(from.signal instanceof AbortSignal) || typeof from.back !== "function") return true;
      if (from.signal.aborted) return false;
      rt.origin = { ...from, restore };
      rt.origin.signal.addEventListener("abort", drop, { once: true });
      rt.preview.dataset.returnable = "";
      document.body.dataset.sideReading = "";
      rt.back.title = globalThis.t.text("workbench.side-panel-files.back-reading");
      rt.back.setAttribute("aria-label", rt.back.title);
      return true;
    },
    openFile: (sourceId, kind, id, fallback, from, restore) =>
      openSideFile(rt, sourceId, kind, id, fallback, from, restore),
    openGiven: (given, restore) => openGivenPreview(rt, given, restore),
  };
  rt.search = createFilesSearch(rt);
  rt.reader = host.kit.materialsReader({
    name: "side-materials",
    ports: true,
    esc,
    body: rt.body,
    tools: $("[data-side-materials-tools]"),
    held: $("[data-side-materials-held]"),
    problem: $("[data-side-materials-problem]"),
    post,
    renderFile: rt.paintPreview,
  });
  rt.showCard = bindCard(rt.cardBox, {
    get,
    post,
    current: () => rt.current,
    stateOf: (kind, id) => rt.states.get(kind + "\u0000" + id),
    stateText: (item) => cardStatusLabel(item, rt.modelReady)?.text ?? "",
    paint: rt.paint,
  });
  bindFileEvents(rt);
  rt.filter.addEventListener("input", rt.search);
  new ResizeObserver(() => {
    rt.wide = root.clientWidth >= 720;
    if (!rt.preview.hidden) rt.browse.hidden = !rt.wide;
  }).observe(root);
  document.addEventListener("molis-work:plugins-changed", () => {
    if (rt.currentFileTarget) rt.paintHandlers(rt.currentFileTarget);
  });
  bindSideShown(rt);
}
