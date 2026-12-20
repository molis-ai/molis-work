import { escapeHtml as esc, renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import type {
  ActionSubject,
  FileContent,
  FileEntry,
  FileEntriesPage,
  SearchOpenTarget,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { KnowledgeSearchResponse } from "@molis-ai/molis-work-contracts/services/knowledge";
import type { FileHandlerTarget } from "../../../file-handlers.js";
import type { SideShown } from "../events.js";
import { readSideFileSources, type FileSource, type FilePage } from "./sources.js";
import type { CardStatus, FilesHost, FilesTarget, Selection, Entry, Preview } from "./types.js";
import { paintFileList, sizeText, type SearchResult } from "./list.js";
import { bindCard } from "./card.js";
import { fileTargetOf, paintFileHandlers } from "./handlers.js";
import { renderPreview, type PreviewContent } from "./preview.js";

export function mountFiles(host: FilesHost) {
  const root = document.querySelector<HTMLElement>("[data-side-files-root]");
  if (!root) return;
  const $ = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const list = $("[data-side-files-list]"),
    filter = $<HTMLInputElement>("[data-side-files-filter]"),
    browse = $("[data-side-files-browse]"),
    preview = $("[data-side-files-preview]");
  const body = $("[data-side-files-body]"),
    title = $("[data-side-files-title]"),
    meta = $("[data-side-files-meta]"),
    openButton = $('[data-side-files-action="open"]'),
    handlersBox = root.querySelector<HTMLElement>("[data-side-files-handlers]");
  const fileIcon = root.querySelector("[data-side-files-icon]")?.innerHTML || "";
  const cardBox = $("[data-side-files-card]");
  let sources: FileSource[] = [],
    entries = new Map<string, FilePage>(),
    loading: Promise<void> | null = null;
  let current: Selection | null = null,
    currentFileTarget: FileHandlerTarget | null = null,
    wide = false;
  let states = new Map<string, CardStatus>(),
    modelReady = true;
  let found: SearchResult | null = null,
    searchError: unknown = null,
    searchTimer: ReturnType<typeof setTimeout> | undefined,
    searchId = 0;
  const get = <T>(path: string) =>
    molisWorkRequest<T>(host.route(path), { fallback: globalThis.t.text("workbench.side-panel-files.file-could-not-be-read") });
  const post = <T>(path: string, body: unknown) =>
    molisWorkRequest<T>(host.route(path), { body, fallback: globalThis.t.text("workbench.side-panel-files.that-did-not-finish") });
  // How far each piece's card is organized (project knowledge): only what needs the person's eye is shown on a row.
  const cardStatus = (item?: CardStatus) => {
    if (!item) return null;
    if (item.excluded) return { tone: "muted", text: globalThis.t.text("workbench.side-panel-files.kept-agents") } as const;
    if (item.state === "pending")
      return {
        tone: "muted",
        text: modelReady ? globalThis.t.text("workbench.side-panel-files.sorting") : globalThis.t.text("workbench.side-panel-files.waiting"),
      } as const;
    if (item.state === "failed") return { tone: "problem", text: globalThis.t.text("workbench.side-panel-files.failed") } as const;
    if (item.state === "over_quota") return { tone: "problem", text: globalThis.t.text("workbench.side-panel-files.over-allowance") } as const;
    if (item.changed) return { tone: "attention", text: globalThis.t.text("workbench.side-panel-files.new-suggestion") } as const;
    return null;
  };
  const stateOf = (kind: string, id: string) => states.get(kind + "\u0000" + id);
  // Where the listed pieces stand, asked of project knowledge by their keys (materials-ui-contract §6): not every card of the project.
  const loadStates = async (items: FileEntry[], into: Map<string, CardStatus>) => {
    const subjects = items.map((item) => item.subject).filter(Boolean);
    for (let at = 0; at < subjects.length; at += 500) {
      const result = await post<{ states: (CardStatus & ActionSubject)[]; model_ready: boolean }>("/api/knowledge/states", {
        subjects: subjects.slice(at, at + 500),
      }).catch(() => null);
      if (result) modelReady = result.model_ready !== false;
      for (const item of result?.states || []) into.set(item.kind + "\u0000" + item.id, item);
    }
    return into;
  };
  const readFailure = (target: HTMLElement, error: unknown, retry: () => void) => {
    target.innerHTML = '<p class="side-files-problem" role="alert"></p>' + renderButton({ label: globalThis.t.text("common.control.retry"), size: "sm", variant: "secondary" });
    molisWorkRequest.show(target.querySelector("p")!, error, globalThis.t.text("workbench.side-panel-files.file-could-not-be-read"));
    target.querySelector("button")!.addEventListener("click", retry);
  };
  const load = async () => {
    if (loading) return loading;
    loading = (async () => {
      list.setAttribute("aria-busy", "true");
      try {
        // Every source and its first page in one request (N52), then the states of what it listed.
        const read = await readSideFileSources(get);
        states = await loadStates(
          [...read.pages.values()].flatMap((held) => held.items),
          new Map(),
        );
        sources = read.sources;
        entries = read.pages;
      } catch (error) {
        sources = [];
        readFailure(list, error, load);
        return;
      } finally {
        list.setAttribute("aria-busy", "false");
        loading = null;
      }
      paint();
    })();
    return loading;
  };
  const more = async (sourceId: string) => {
    const held = entries.get(sourceId);
    if (!held?.next) return;
    try {
      const page = (
        await get<{ page: FileEntriesPage }>(
          "/api/side/files/entries?source=" + encodeURIComponent(sourceId) + "&cursor=" + encodeURIComponent(held.next),
        )
      ).page;
      if (entries.get(sourceId) !== held) return;
      await loadStates(page.entries, states);
      if (entries.get(sourceId) !== held) return;
      entries.set(sourceId, { items: [...held.items, ...page.entries], next: page.next_cursor, error: null });
      paint();
    } catch (error) {
      if (entries.get(sourceId) !== held) return;
      entries.set(sourceId, {
        ...held,
        error: { cause: error },
      });
      paint();
    }
  };
  const paint = () => {
    const query = filter.value.trim();
    paintFileList(list, query, {
      sources,
      entries,
      current,
      found,
      fileIcon,
      status: (kind, id) => cardStatus(stateOf(kind, id)),
    });
    if (query && found && found.query === query && found.error) {
      const alert = list.querySelector?.<HTMLElement>('p[role="alert"]');
      const retryButton = alert?.querySelector<HTMLElement>('[data-side-files-action="retry-search"]');
      if (alert && retryButton) {
        const message = document.createElement("span");
        molisWorkRequest.show(message, searchError, globalThis.t.text("workbench.side-panel-files.search-error"));
        alert.replaceChildren(message, " ", retryButton);
      }
    }
  };
  const find = (source: string, kind: string, id: string) =>
    (entries.get(source)?.items || []).find((item) => item.subject.kind === kind && item.subject.id === id);
  const show = (on: boolean) => {
    preview.hidden = !on;
    browse.hidden = on && !wide;
  };
  const openLabel = openButton.querySelector("span");
  // A file of the project's folders opens in the main area's reader; another plugin's object in that plugin.
  const setOpen = (target: SearchOpenTarget | null) => {
    openButton.hidden = !target;
    openButton.dataset.surface = target?.surface || "";
    openButton.dataset.id = target?.id || "";
    if (openLabel)
      openLabel.textContent =
        target?.surface === "materials"
          ? globalThis.t.text("workbench.side-panel-files.open-main")
          : globalThis.t.text("workbench.side-panel-files.open-its-plugin");
  };

  const paintHandlers = (target: FileHandlerTarget | null) => {
    currentFileTarget = target;
    paintFileHandlers(handlersBox, target);
  };
  let rendered: ReturnType<typeof renderPreview>;
  const disposePreview = () => {
    rendered?.dispose();
    rendered = undefined;
  };
  const paintPreview = (file: PreviewContent, note?: string) => {
    disposePreview();
    rendered = renderPreview(body, host, file, note);
  };
  const { materialsReader } = host.kit;
  // A file of the project's folders opens in the platform's reader: quote, pin, read on, add to the task (materials-ui-contract §4).
  const reader = materialsReader({
    name: "side-materials",
    ports: true,
    esc,
    body,
    tools: $("[data-side-materials-tools]"),
    held: $("[data-side-materials-held]"),
    problem: $("[data-side-materials-problem]"),
    post,
    renderFile: paintPreview,
  });

  const closePreview = () => {
    disposePreview();
    reader.close();
  };
  const showCard = bindCard(cardBox, { get, post, current: () => current, stateOf, stateText: (item) => cardStatus(item)?.text ?? "", paint });
  const wordsAt = (at: string) =>
    globalThis.t.text("common.generated.formatted", { value: { kind: "date", at, style: "datetime-with-seconds" } });
  let origin: (NonNullable<Preview["origin"]> & { restore?: () => void }) | undefined;
  const back = $<HTMLButtonElement>('[data-side-files-action="back"]');
  const stopReading = (restore = false) => {
    const from = origin;
    if (!from) return;
    origin = undefined;
    from.signal.removeEventListener("abort", drop);
    delete preview.dataset.returnable;
    delete document.body.dataset.sideReading;
    back.title = globalThis.t.text("workbench.side-panel-files.back-files");
    back.setAttribute("aria-label", back.title);
    current = null;
    closePreview();
    body.replaceChildren();
    title.textContent = title.title = meta.textContent = "";
    paintHandlers(null);
    setOpen(null);
    show(false);
    if (restore || from.signal.aborted) from.restore?.();
    if (restore && !from.signal.aborted) from.back();
  };
  const drop = () => stopReading();
  const startReading = (from?: Preview["origin"], restore?: () => void) => {
    drop();
    if (!from || !(from.signal instanceof AbortSignal) || typeof from.back !== "function") return true;
    if (from.signal.aborted) return false;
    origin = { ...from, restore };
    origin.signal.addEventListener("abort", drop, { once: true });
    preview.dataset.returnable = "";
    document.body.dataset.sideReading = "";
    back.title = globalThis.t.text("workbench.side-panel-files.back-reading");
    back.setAttribute("aria-label", back.title);
    return true;
  };
  const openFile = async (sourceId: string, kind: string, id: string, fallback?: Entry | null, from?: Preview["origin"], restore?: () => void) => {
    const source = sources.find((item) => item.id === sourceId),
      item = find(sourceId, kind, id) || fallback || null;
    if (!startReading(from, restore)) return;
    const request = (current = { source: sourceId, kind, id });
    paint();
    show(true);
    closePreview();
    // The file shown is the object a selection in it is about: what is in hand on the right (context-landing.ts); one it could not read is not.
    if (source?.plugin_id)
      body.dataset.assistantContext = JSON.stringify({ plugin_id: source.plugin_id, object: { kind, id, title: item?.title || "" } });
    else delete body.dataset.assistantContext;
    title.textContent = item?.title || globalThis.t.text("workbench.side-panel-files.files");
    title.title = title.textContent;
    const stamp = item?.updated_at ? document.createElement("time") : null;
    if (stamp) {
      stamp.dateTime = item!.updated_at!;
      stamp.textContent = wordsAt(stamp.dateTime);
    }
    const details = [source?.title, stamp, sizeText(item?.size)].filter((detail): detail is string | HTMLTimeElement => Boolean(detail));
    meta.replaceChildren(...details.flatMap((detail, index) => (index ? [" · ", detail] : [detail])));
    setOpen(item?.open || null);
    body.innerHTML = '<p class="side-files-note">' + esc(globalThis.t.text("workbench.side-panel-files.reading")) + "</p>";
    body.scrollTop = 0;
    const initialTarget = fileTargetOf(item, null);
    paintHandlers(initialTarget);
    void showCard(kind, id, request);
    try {
      const result = await get<{ content: FileContent | null }>(
        "/api/side/files/content?source=" +
          encodeURIComponent(sourceId) +
          "&kind=" +
          encodeURIComponent(kind) +
          "&id=" +
          encodeURIComponent(id) +
          "&media_type=" +
          encodeURIComponent(item?.media_type || ""),
      );
      if (current !== request) return;
      if (!result.content) {
        body.innerHTML =
          '<p class="side-files-note">' +
          esc(globalThis.t.text("workbench.side-panel-files.plugin-offers-no-preview-can-open-its-plugin")) +
          "</p>";
        return;
      }
      const fullTarget = fileTargetOf(item, result.content);
      paintHandlers(fullTarget);
      if (
        source?.plugin_id === "system.materials" &&
        (await reader.open({ item, file: result.content, isCurrent: () => current === request }))
      )
        return;
      if (current !== request) return;
      const raw =
        result.content.encoding === "base64"
          ? host.route(
              "/api/side/files/raw?source=" +
                encodeURIComponent(sourceId) +
                "&kind=" +
                encodeURIComponent(kind) +
                "&id=" +
                encodeURIComponent(id),
            )
          : "";
      paintPreview({ ...result.content, url: "", raw });
    } catch (error) {
      if (current === request) {
        delete body.dataset.assistantContext;
        readFailure(body, error, () => openFile(sourceId, kind, id, fallback, from, restore));
      }
    }
  };
  // A preview another surface hands over (the Assistant's attachment, a result it made): shown as given.
  const openGiven = (given: Preview, restore?: () => void) => {
    if (!startReading(given.origin, restore)) return;
    current = { source: "", kind: "", id: given.id || given.title || "" };
    paint();
    show(true);
    closePreview();
    delete body.dataset.assistantContext;
    cardBox.hidden = true;
    title.textContent = given.title || globalThis.t.text("workbench.side-panel-files.files");
    title.title = title.textContent;
    meta.textContent = given.meta || "";
    setOpen(given.open || null);
    body.scrollTop = 0;
    paintHandlers(fileTargetOf({ title: given.title, media_type: given.media_type }, null));
    paintPreview(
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
    // A marked line is located for any opener; only one in this document can take focus back (a plugin page keeps its own).
    const from = origin, shown = current;
    if (given.mark || from) requestAnimationFrame(() => {
      if (origin !== from || current !== shown) return;
      body.querySelector("mark[data-mw-highlight]")?.scrollIntoView({ block: "center", behavior: "instant" });
      if (from) back.focus({ preventScroll: true });
    });
  };
  root.addEventListener("click", (event) => {
    const target = event.target as Element | null;
    if (target?.nodeType !== 1) return;
    const row = target.closest<HTMLElement>("[data-side-file]");
    if (row) {
      void openFile(row.dataset.source!, row.dataset.kind!, row.dataset.id!);
      return;
    }
    const hit = target.closest<HTMLElement>("[data-knowledge-hit]");
    if (hit) {
      const source = sources.find((item) => item.kinds.some((kind) => kind.kind === hit.dataset.kind))?.id;
      const name = hit.querySelector("strong")?.textContent || "";
      if (source)
        void openFile(source, hit.dataset.kind!, hit.dataset.id!, {
          title: name,
          subject: { kind: hit.dataset.kind!, id: hit.dataset.id! },
          open: hit.dataset.surface ? { surface: hit.dataset.surface, id: hit.dataset.open! } : null,
        });
      else if (hit.dataset.surface) host.openRecord?.(hit.dataset.surface, hit.dataset.open!, name);
      return;
    }
    const handlerButton = target.closest<HTMLElement>("[data-side-files-handler]");
    if (handlerButton && currentFileTarget) {
      document.dispatchEvent(
        new CustomEvent("molis-work:open-file", {
          detail: {
            file: currentFileTarget,
            mode: handlerButton.dataset.handlerMode || "any",
            surfaceId: handlerButton.dataset.handlerSurface || undefined,
          },
        }),
      );
      return;
    }
    const moreButton = target.closest<HTMLElement>("[data-side-files-more]");
    if (moreButton) {
      void more(moreButton.dataset.sideFilesMore!);
      return;
    }
    const action = target.closest<HTMLElement>("[data-side-files-action]")?.dataset.sideFilesAction;
    if (action === "retry-search") {
      search();
      return;
    }
    if (action === "refresh") {
      void load();
      return;
    }
    if (action === "back") {
      if (origin) { stopReading(true); return; }
      show(false);
      current = null;
      paintHandlers(null);
      closePreview();
      paint();
      list.querySelector?.<HTMLElement>("[data-side-file]")?.focus();
      return;
    }
    if (action === "open" && openButton.dataset.surface) {
      const surface = openButton.dataset.surface,
        id = openButton.dataset.id!,
        name = title.textContent || "";
      // The person's explicit open of a project-folder file (materials-ui-contract §5): where they read is kept, then the main area shows it.
      if (surface === "materials") {
        const at = id.indexOf(":");
        void post("/api/materials/open", { workspace_id: id.slice(0, at), path: id.slice(at + 1).split("/") }).then(
          () => host.openRecord?.(surface, id, name),
          reader.say,
        );
        return;
      }
      host.openRecord?.(surface, id, name);
      return;
    }
    if (action === "source") {
      const url = target.closest<HTMLElement>("[data-url]")?.dataset.url;
      if (url) document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab: "browser", target: { url }, focus: true } }));
      return;
    }
  });
  root.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !preview.hidden && (!wide || origin) && !(event.target as Element).closest?.("dialog")) {
      event.preventDefault();
      if (origin) { event.stopPropagation(); stopReading(true); return; }
      show(false);
      current = null;
      closePreview();
      paint();
    }
  });
  const search = () => {
    const id = ++searchId,
      query = filter.value.trim();
    clearTimeout(searchTimer);
    found = null;
    searchError = null;
    paint();
    if (!query) return;
    searchTimer = setTimeout(async () => {
      try {
        const result = await molisWorkRequest<KnowledgeSearchResponse>(
          host.route("/api/knowledge/search?q=" + encodeURIComponent(query)),
          { fallback: globalThis.t.text("workbench.side-panel-files.search-error") },
        );
        if (searchId === id && filter.value.trim() === query) {
          searchError = null;
          found = { query, cards: result.cards || [] };
          paint();
        }
      } catch (error) {
        if (searchId === id && filter.value.trim() === query) {
          if ((error as { name?: string } | null)?.name === "AbortError") return;
          searchError = error;
          found = { query, cards: [], error: true };
          paint();
        }
      }
    }, 300);
  };
  filter.addEventListener("input", search);
  new ResizeObserver(() => {
    wide = root.clientWidth >= 720;
    if (!preview.hidden) browse.hidden = !wide;
  }).observe(root);
  document.addEventListener("molis-work:plugins-changed", () => {
    if (currentFileTarget) paintHandlers(currentFileTarget);
  });
  document.addEventListener("molis:side-shown", async (event) => {
    const { detail } = event as SideShown<FilesTarget>;
    if (detail?.tab !== "files") return;
    if (detail.open === false) {
      stopReading(true);
      return;
    }
    const target = detail.target;
    if (target?.preview) {
      openGiven(target.preview, detail.restore);
      void load();
      return;
    }
    if (target?.subject) {
      const request = (current = { source: target.source || "", kind: target.subject.kind, id: target.subject.id });
      await load();
      if (current !== request) return;
      if (target.origin?.signal.aborted) { detail.restore?.(); return; }
      const source = target.source || sources.find((item) => item.kinds.some((kind) => kind.kind === request.kind))?.id;
      if (source)
        void openFile(
          source,
          target.subject.kind,
          target.subject.id,
          target.entry || (target.title ? { title: target.title, open: target.open || null } : null),
          target.origin, detail.restore,
        );
      else
        openGiven({
          title: target.title || globalThis.t.text("workbench.side-panel-files.content"),
          problem: globalThis.t.text("workbench.side-panel-files.cannot-preview-here"),
          open: target.open,
          origin: target.origin,
        }, detail.restore);
    } else await load();
  });
}
