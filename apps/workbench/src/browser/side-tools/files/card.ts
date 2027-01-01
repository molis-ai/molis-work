import { escapeHtml as esc, icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { FileContent, FileEntry } from "@molis-ai/molis-work-contracts/platform/actions";
import type { FilePreviewContent } from "@molis-ai/molis-work-design-system";
import type {
  KnowledgeSearchResponse,
  KnowledgeCardFields,
  KnowledgeCardRecord,
  KnowledgeOrganizeResponse,
} from "@molis-ai/molis-work-contracts/services/knowledge";
import { normalizeFileExtension, type FileHandlerMode, type FileHandlerTarget, type MatchedFileHandler } from "../../../file-handlers.js";
import { keywordFields, knowledgeSearchNotice } from "../../knowledge/picker.js";
import type { CardStatus, Entry, FilePage, FilesHost, FileSource, Selection } from "./sources.js";

declare global {
  var molisFileHandlers:
    | {
        match(file: FileHandlerTarget, mode: FileHandlerMode): MatchedFileHandler[];
        open?(file: FileHandlerTarget, options?: { mode?: FileHandlerMode; surfaceId?: string }): Promise<unknown>;
      }
    | undefined;
}

export type SearchResult = { query: string } & (KnowledgeSearchResponse | { error: unknown });

interface FileList {
  sources: FileSource[];
  entries: ReadonlyMap<string, FilePage>;
  current: Selection | null;
  found: SearchResult | null;
  fileIcon: string;
  titles: Record<string, string>;
  status(kind: string, id: string): { text: string; tone: "muted" | "problem" | "attention" } | null;
}

export const sizeText = (bytes?: number | null) =>
  bytes == null
    ? ""
    : bytes < 1024
      ? bytes + " B"
      : bytes < 1048576
        ? (bytes / 1024).toFixed(bytes < 10240 ? 1 : 0) + " KB"
        : (bytes / 1048576).toFixed(1) + " MB";

export function fileMark(name: string) {
  const ext = name.split(".").pop()?.toLowerCase() || "";
  const glyph = ["ppt", "pptx", "odp"].includes(ext) ? "presentation"
    : ["xls", "xlsx", "ods", "csv"].includes(ext) ? "grid"
    : ["txt", "md"].includes(ext) ? "text"
    : ["jpg", "jpeg", "png", "webp"].includes(ext) ? "image" : "file";
  return `<i class="side-file-mark" data-type="${ext === "pdf" ? "pdf" : glyph}">${icon(glyph)}</i>`;
}

/** Show content matches above the source folders without rearranging their pages. */
export function paintFileList(
  list: HTMLElement,
  query: string,
  { sources, entries, current, found, fileIcon, titles, status }: FileList,
) {
  const match = query.toLowerCase();
  const groups = sources
    .map((source) => {
      const held = entries.get(source.id) || { items: [], next: null, error: null };
      const items = held.items.filter(
        (item) => !match || (item.title + " " + item.folder.join("/")).toLowerCase().includes(match),
      );
      if (!items.length && !held.error && !held.next) return "";
      const byFolder = new Map<string, FileEntry[]>();
      for (const item of items) {
        const key = item.folder.join(" / ");
        if (!byFolder.has(key)) byFolder.set(key, []);
        byFolder.get(key)!.push(item);
      }
      const sourceName = esc(titles[source.plugin_id] || source.title);
      const rows = [...byFolder.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(
          ([folder, folderRows]) =>
            '<div class="side-files-location"><h3>' + sourceName + "</h3>" +
            (folder ? icon("chevron-right") + "<span>" + esc(folder) + "</span>" : "") + "</div>" +
            folderRows
              .map((item) => {
                const on =
                  current &&
                  current.source === source.id &&
                  current.kind === item.subject.kind &&
                  current.id === item.subject.id;
                const state = status(item.subject.kind, item.subject.id);
                return (
                  '<button class="side-files-row" type="button" data-side-file data-source="' +
                  esc(source.id) +
                  '" data-kind="' +
                  esc(item.subject.kind) +
                  '" data-id="' +
                  esc(item.subject.id) +
                  '" aria-current="' +
                  (on ? "true" : "false") +
                  '">' +
                  fileMark(item.title) +
                  '<span title="' +
                  esc(item.title) +
                  '">' +
                  esc(item.title) +
                  "</span>" +
                  (state
                    ? '<small class="side-files-state" data-tone="' + state.tone + '">' + esc(state.text) + "</small>"
                    : "") +
                  "<small>" +
                  esc(sizeText(item.size)) +
                  "</small></button>"
                );
              })
              .join(""),
        )
        .join("");
      return (
        '<section class="side-files-group">' +
        (!rows ? "<h3>" + sourceName + "</h3>" : "") +
        (held.error ? '<p class="side-files-note" data-source-error="' + esc(source.id) + '"></p>' : "") +
        rows +
        (held.next
          ? '<button class="mw-btn mw-btn--ghost mw-btn--sm side-files-more" type="button" data-side-files-more="' +
            esc(source.id) +
            '">' +
            esc(query
              ? globalThis.t.text("workbench.side-panel-files.search-next-page")
              : globalThis.t.text("workbench.side-panel-files.load-more")) +
            "</button>"
          : "") +
        "</section>"
      );
    })
    .join("");
  const result = query && found?.query === query ? found : null;
  const failed = result && "error" in result;
  const hits =
    result && !failed
      ? result.cards
          .map(
            (card) =>
              '<button class="side-files-row side-files-hit" type="button" data-knowledge-hit data-kind="' +
              esc(card.subject.kind) +
              '" data-id="' +
              esc(card.subject.id) +
              '" data-surface="' +
              esc(card.open?.surface || "") +
              '" data-open="' +
              esc(card.open?.id || "") +
              '">' +
              fileIcon +
              '<span><strong title="' +
              esc(card.title) +
              '">' +
              esc(card.title) +
              "</strong><em>" +
              esc(card.hint || card.brief || "") +
              "</em></span><small>" +
              esc(card.plugin_title) +
              "</small></button>",
          )
          .join("")
      : "";
  const hitGroup = hits
    ? '<section class="side-files-group"><h3>' +
      esc(globalThis.t.text("workbench.side-panel-files.found-content")) +
      "</h3>" +
      hits +
      "</section>"
    : "";
  const searching = query && !result;
  const note = result && !failed ? knowledgeSearchNotice(result.status) : null;
  const issue = failed || note
    ? (failed ? '<p class="side-files-note" role="alert"><span data-search-error></span>' : '<p class="side-files-note" role="status">' + esc(note!.text)) +
      ' <button type="button" class="mw-btn mw-btn--secondary mw-btn--sm" data-side-files-action="retry-search">' +
      esc(failed ? globalThis.t.text("common.control.retry") : globalThis.t.text("workbench.side-panel-files.refresh-list")) +
      "</button></p>"
    : "";
  list.innerHTML =
    issue + hitGroup + groups ||
    '<p class="side-files-note">' +
      esc(
        searching
          ? globalThis.t.text("workbench.side-panel-files.searching-contents")
          : query
            ? globalThis.t.text("workbench.side-panel-files.nothing-found")
            : sources.length
              ? globalThis.t.text("workbench.side-panel-files.these-plugins-have-no-pieces-yet")
              : globalThis.t.text("workbench.side-panel-files.no-pieces"),
      ) +
      "</p>";
  if (failed) molisWorkRequest.show(list.querySelector<HTMLElement>("[data-search-error]")!, result.error, globalThis.t.text("workbench.side-panel-files.search-error"));
  for (const note of list.querySelectorAll<HTMLElement>("[data-source-error]")) {
    const failure = entries.get(note.dataset.sourceError!)?.error;
    if (failure)
      molisWorkRequest.show(
        note,
        failure.cause,
        globalThis.t.text("workbench.side-panel-files.file-could-not-be-read"),
      );
  }
}

export interface PreviewContent extends FilePreviewContent {
  source_url?: string;
  url?: string;
  raw?: string;
}

// Only same-origin relative paths and raster inline images: a preview never loads another site, a script scheme, control-char scheme-relative bypasses, or a script-bearing data URL (C-05/C-10).
export const safeUrl = (url: unknown) => {
  if (typeof url !== "string" || !url) return "";
  for (let i = 0; i < url.length; i++) {
    const c = url.charCodeAt(i);
    if (c <= 0x1f || c === 0x7f) return "";
  }
  if (/^data:image\/(png|jpeg|gif|webp|avif);base64,[A-Za-z0-9+/= ]+$/.test(url)) return url;
  if (!/^\/(?![\/\\])/.test(url)) return "";
  if (typeof URL === "function") {
    try {
      const base =
        globalThis.location?.origin && globalThis.location.origin !== "null"
          ? globalThis.location.origin
          : "http://127.0.0.1";
      const parsed = new URL(url, base);
      if (parsed.origin !== base || !parsed.pathname.startsWith("/")) return "";
      return parsed.pathname + parsed.search + parsed.hash;
    } catch {
      return "";
    }
  }
  return url;
};

// PDF iframe is un-sandboxed so the built-in PDF viewer can render; restrict strictly to same-origin /api/side/files/raw?... (C-05/C-10).
const safePdfUrl = (url: unknown) => {
  const checked = safeUrl(url);
  if (!checked || checked.startsWith("data:")) return "";
  const q = checked.indexOf("?");
  if (q < 0 || q === checked.length - 1) return "";
  const pathname = checked.slice(0, q),
    search = checked.slice(q).split("#")[0];
  if (/\\|%2f|%5c/i.test(pathname) || pathname.split("/").some((seg) => seg === "." || seg === "..")) return "";
  if (!/^(?:\/projects\/[^\/?#]+)?\/api\/side\/files\/raw$/.test(pathname)) return "";
  if (typeof URL === "function") {
    try {
      const base =
        globalThis.location?.origin && globalThis.location.origin !== "null"
          ? globalThis.location.origin
          : "http://127.0.0.1";
      const parsed = new URL(pathname + search, base);
      if (
        parsed.origin !== base ||
        !/^(?:\/projects\/[^\/]+)?\/api\/side\/files\/raw$/.test(parsed.pathname) ||
        parsed.search.length <= 1
      )
        return "";
      return parsed.pathname + parsed.search;
    } catch {
      return "";
    }
  }
  return pathname + search;
};

export function renderPreview(
  body: HTMLElement,
  { readText, kit: { renderFilePreview } }: FilesHost,
  file: PreviewContent,
  note?: string,
) {
  const source = /^https?:\/\//.test(file.source_url || "")
    ? '<p class="side-files-source">' +
      esc(globalThis.t.text("workbench.side-panel-files.original-page")) +
      esc(globalThis.t.text("common.punctuation.label-separator")) +
      '<button class="side-files-link" type="button" data-side-files-action="source" data-url="' +
      esc(file.source_url) +
      '">' +
      esc(file.source_url) +
      "</button></p>"
    : "";
  const type = file.media_type || "text/plain";
  const safeFileUrl = safeUrl(file.url);
  const pdfUrl = safePdfUrl(file.url) || (file.encoding === "base64" ? safePdfUrl(file.raw) : "");
  const download =
    type === "text/plain" && safeFileUrl.startsWith("/")
      ? '<a class="side-files-link" download href="' +
        esc(safeFileUrl) +
        '">' +
        esc(readText("common.artifact.download-original-file")) +
        "</a>"
      : "";
  const head =
    source +
    download +
    (note ? '<p class="side-files-problem">' + esc(note) + "</p>" : "") +
    (file.truncated
      ? '<p class="side-files-truncated">' +
        esc(globalThis.t.text("workbench.side-panel-files.partial-content")) +
        "</p>"
      : "");
  if (type === "application/pdf" && pdfUrl) {
    body.classList.add("is-frame");
    body.innerHTML = head + '<iframe title="' + esc(file.title) + '" src="' + esc(pdfUrl) + '"></iframe>';
    return { dispose: () => body.classList.remove("is-frame") };
  }
  let image = /^image\//.test(type) ? safeFileUrl : "";
  if (
    !image &&
    file.encoding === "base64" &&
    /^image\/(png|jpeg|gif|webp|avif)$/.test(type) &&
    typeof file.data === "string"
  ) {
    const bytes = file.data.replace(/\s+/g, "");
    if (/^[A-Za-z0-9+/=]+$/.test(bytes)) image = "data:" + type + ";base64," + bytes;
  }
  if (image) {
    body.innerHTML =
      head + '<div class="side-files-image"><img alt="' + esc(file.title) + '" src="' + esc(image) + '"></div>';
    return window.molisMediaZoom?.(
      body.querySelector<HTMLElement>(".side-files-image")!,
      body.querySelector<HTMLImageElement>("img")!,
    );
  }
  if (file.encoding === "base64") {
    // A filename is a display hint only. Rendering still requires the checked media type and source above.
    const extension = normalizeFileExtension({ name: file.title })?.slice(1);
    const message = extension && /^[a-z0-9]{1,10}$/u.test(extension)
      ? globalThis.t.text("workbench.side-panel-files.format-unavailable", { format: extension.toUpperCase() })
      : globalThis.t.text("workbench.side-panel-files.cannot-preview-here");
    body.innerHTML = head + '<p class="side-files-note">' + esc(message) + "</p>";
    return;
  }
  body.innerHTML =
    head +
    (note && !file.data ? "" : renderFilePreview({ ...file, truncated: false }, { escape: esc, text: readText }));
}

export const fileTargetOf = (
  item: Entry | null,
  content: (FileContent & { path?: string }) | null,
): FileHandlerTarget => {
  const name = (content?.title || item?.title || "").trim();
  const folder = Array.isArray(item?.folder) && item.folder.length ? item.folder.join("/") + "/" : "";
  const path = (content?.path || item?.path || (folder && name ? folder + name : name) || "").trim();
  const mime = (content?.media_type || item?.media_type || "").trim();
  const size = typeof item?.size === "number" ? item.size : undefined;
  const base64 = content?.encoding === "base64" && typeof content?.data === "string" ? content.data : undefined;
  return {
    ...(name ? { name } : {}),
    ...(path ? { path } : {}),
    ...(mime ? { mime_type: mime } : {}),
    ...(size !== undefined ? { size_bytes: size } : {}),
    ...(base64 ? { content_base64: base64 } : {}),
  };
};

const handlerLabel = (mode: string, plugin: string) =>
  mode === "import"
    ? globalThis.t.text("workbench.file-handlers.import-with-plugin", { plugin })
    : mode === "export"
      ? globalThis.t.text("workbench.file-handlers.export-with-plugin", { plugin })
      : globalThis.t.text("workbench.file-handlers.open-in-plugin", { plugin });

export const paintFileHandlers = (handlersBox: HTMLElement | null, target: FileHandlerTarget | null) => {
  if (!handlersBox) return;
  const matched = target ? globalThis.molisFileHandlers?.match?.(target, "any") || [] : [];
  const seen = new Set<string>(),
    buttons: string[] = [];
  for (const entry of matched) {
    const plugin = entry.plugin_name || entry.surface_id;
    const modes = [
      ...(entry.handler.preview_view ? ["preview"] : []),
      ...(entry.handler.import_action ? ["import"] : []),
      ...(entry.handler.export_action ? ["export"] : []),
    ];
    for (const mode of modes) {
      const key = entry.surface_id + "\u0000" + mode;
      if (seen.has(key)) continue;
      seen.add(key);
      buttons.push(
        '<button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-side-files-handler data-handler-surface="' +
          esc(entry.surface_id) +
          '" data-handler-mode="' +
          esc(mode) +
          '">' +
          esc(handlerLabel(mode, plugin)) +
          "</button>",
      );
    }
  }
  handlersBox.innerHTML = buttons.join("");
  handlersBox.hidden = !buttons.length;
};

type CardForm = HTMLFormElement & {
  readKeywords(): string[];
  elements: { title: HTMLInputElement; brief: HTMLTextAreaElement };
};
interface CardHost {
  current(): Selection | null;
  get<T>(path: string): Promise<T>;
  post<T>(path: string, body: unknown): Promise<T>;
  stateText(status?: CardStatus): string;
  stateOf(kind: string, id: string): CardStatus | undefined;
  paint(): void;
}

function showCardError(container: HTMLElement, error: unknown): void {
  if (!container) return;
  let status = container.querySelector?.<HTMLElement>("[data-side-card-error]");
  if (!status && typeof document.createElement === "function") {
    status = document.createElement("p");
    status.className = "side-files-card-error";
    status.setAttribute("data-side-card-error", "");
    status.setAttribute("role", "alert");
    const actions = container.querySelector?.(".side-files-card-actions");
    if (actions?.parentNode === container && typeof container.insertBefore === "function")
      container.insertBefore(status, actions);
    else container.append?.(status);
  }
  if (status) {
    status.hidden = false;
    molisWorkRequest.show(status, error);
  }
}

function paintCardBox(
  cardBox: HTMLElement & { cardRecord?: KnowledgeCardRecord },
  card: KnowledgeCardRecord,
  editing: boolean,
  stateText: CardHost["stateText"],
): void {
  const state =
    stateText({ state: card.state, excluded: card.excluded, changed: !!card.suggestion }) ||
    (card.state === "listed"
      ? globalThis.t.text("workbench.side-panel-files.title-only")
      : globalThis.t.text("workbench.side-panel-files.organized"));
  const words = globalThis.format.list.text(card.keywords || []);
  cardBox.innerHTML = editing
    ? '<form class="side-files-card-form" data-side-card-form><label>' +
      esc(globalThis.t.text("workbench.side-panel-files.title")) +
      '<input class="mw-input" name="title" value="' +
      esc(card.title) +
      '" required></label><label>' +
      esc(globalThis.t.text("workbench.side-panel-files.brief")) +
      '<textarea class="mw-textarea" name="brief" rows="3">' +
      esc(card.brief) +
      "</textarea></label><div>" +
      esc(globalThis.t.text("workbench.side-panel-files.keyword")) +
      '<div data-keyword-fields></div></div><p class="side-files-card-error" data-side-card-error role="alert" hidden></p><div class="side-files-card-actions"><button class="mw-btn mw-btn--primary mw-btn--sm" type="submit">' +
      esc(globalThis.t.text("workbench.side-panel-files.save-card")) +
      '</button><button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-side-card="cancel">' +
      esc(globalThis.t.text("common.control.cancel")) +
      "</button></div></form>"
    : '<p class="side-files-card-head"><span class="mw-badge mw-badge--neutral">' +
      esc(state) +
      "</span>" +
      (card.state === "failed" && card.error
        ? '<span class="side-files-card-error">' + esc(card.error) + "</span>"
        : "") +
      '</p><p class="side-files-card-error" data-side-card-error role="alert" hidden></p>' +
      (card.brief ? '<p class="side-files-card-brief">' + esc(card.brief) + "</p>" : "") +
      (words ? '<p class="side-files-card-words">' + esc(words) + "</p>" : "") +
      '<div class="side-files-card-actions"><button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-side-card="edit">' +
      esc(globalThis.t.text("workbench.side-panel-files.edit-card")) +
      '</button><button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-side-card="organize">' +
      esc(globalThis.t.text("workbench.side-panel-files.organize-again")) +
      '</button><label class="side-files-card-keep"><input type="checkbox" data-side-card="exclude"' +
      (card.excluded ? " checked" : "") +
      "> " +
      esc(globalThis.t.text("workbench.side-panel-files.kept-agents")) +
      "</label></div>";
  if (editing) {
    const form = cardBox.querySelector<CardForm>("[data-side-card-form]")!;
    form.readKeywords = keywordFields(
      () => {
        const input = document.createElement("textarea");
        form.querySelector("[data-keyword-fields]")!.append(input);
        return input;
      },
      globalThis.t.text("workbench.side-panel-files.keyword"),
      card.keywords || [],
    );
  }
  cardBox.hidden = false;
  cardBox.dataset.kind = card.subject.kind;
  cardBox.dataset.id = card.subject.id;
  cardBox.cardRecord = card;
}

/** Keep the current form mounted across save failures and edits made while the save is in flight. */
export function bindCard(cardBox: HTMLElement & { cardRecord?: KnowledgeCardRecord }, host: CardHost) {
  const { current, get, post, stateText, stateOf, paint } = host;
  const paintCard = (card: KnowledgeCardRecord, editing: boolean) => paintCardBox(cardBox, card, editing, stateText);
  const showCard = async (kind: string, id: string, request: Selection) => {
    cardBox.hidden = true;
    delete cardBox.cardRecord;
    cardBox.replaceChildren();
    let card = null;
    try {
      card = (
        await get<{ card: KnowledgeCardRecord | null }>(
          "/api/knowledge/card?kind=" + encodeURIComponent(kind) + "&id=" + encodeURIComponent(id),
        )
      ).card;
    } catch (error) {
      if (current() !== request) return;
      cardBox.innerHTML = '<p class="side-files-card-error" data-side-card-error role="alert"></p>';
      cardBox.hidden = false;
      const status = cardBox.querySelector<HTMLElement>("[data-side-card-error]");
      if (status) molisWorkRequest.show(status, error);
      return;
    }
    if (!card || current() !== request) return;
    paintCard(card, false);
  };
  const cardAction = async (action: string | undefined, control: HTMLInputElement) => {
    const card = cardBox.cardRecord, request = current();
    if (!card) return;
    const stillHere = () => current() === request && cardBox.cardRecord === card;
    let updated: KnowledgeCardRecord | null = null;
    const status = cardBox.querySelector?.<HTMLElement>("[data-side-card-error]");
    if (status) {
      status.hidden = true;
      status.replaceChildren?.();
    }
    try {
      if (action === "edit") {
        paintCard(card, true);
        cardBox.querySelector("input")?.focus();
        return;
      }
      if (action === "cancel") {
        paintCard(card, false);
        return;
      }
      if (action === "organize") {
        const { queued } = await post<KnowledgeOrganizeResponse>("/api/knowledge/organize", { subjects: [card.subject] });
        if (!queued) {
          const message = stillHere() && cardBox.querySelector<HTMLElement>("[data-side-card-error]");
          if (message) {
            message.hidden = false;
            message.textContent = globalThis.t.text("workbench.settings-page.nothing-organize");
          }
          return;
        }
        updated = { ...card, state: "pending", error: null };
      }
      if (action === "exclude")
        updated = await post<KnowledgeCardRecord>("/api/knowledge/exclude", {
          subject: card.subject,
          excluded: control.checked,
        });
      if (updated && stillHere()) {
        // The person can start editing before this reply. Keep the live fields and their pending save.
        if (cardBox.querySelector("[data-side-card-form]")) cardBox.cardRecord = updated;
        else paintCard(updated, false);
      }
    } catch (error) {
      if (stillHere()) {
        if (control && action === "exclude") control.checked = !control.checked;
        showCardError(cardBox, error);
      }
      return;
    }
    const held = stateOf(card.subject.kind, card.subject.id);
    if (held && updated) {
      Object.assign(held, { state: updated.state, excluded: updated.excluded, changed: !!updated.suggestion });
      paint();
    }
  };
  cardBox.addEventListener("click", (event) => {
    const control = (event.target as Element | null)?.closest?.<HTMLInputElement>("[data-side-card]");
    if (control && control.type !== "checkbox") void cardAction(control.dataset.sideCard, control);
  });
  cardBox.addEventListener("change", (event) => {
    const control = (event.target as Element | null)?.closest?.<HTMLInputElement>('[data-side-card="exclude"]');
    if (control) void cardAction("exclude", control);
  });
  cardBox.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.target as CardForm,
      card = cardBox.cardRecord, request = current();
    if (!card) return;
    const save = form.querySelector<HTMLButtonElement>("[type=submit]")!;
    if (save.disabled) return;
    const status = form.querySelector?.<HTMLElement>("[data-side-card-error]");
    if (status) {
      status.hidden = true;
      status.replaceChildren?.();
    }
    const snapshot = () => ({
      title: form.elements.title.value.trim(),
      brief: form.elements.brief.value.trim(),
      keywords: form.readKeywords(),
    });
    const sent = snapshot(),
      change: Partial<KnowledgeCardFields> = {};
    if (sent.title !== card.title) change.title = sent.title;
    if (sent.brief !== card.brief) change.brief = sent.brief;
    if (JSON.stringify(sent.keywords) !== JSON.stringify(card.keywords)) change.keywords = sent.keywords;
    if (!Object.keys(change).length) {
      paintCard(card, false);
      return;
    }
    save.disabled = true;
    try {
      const next = await post<KnowledgeCardRecord>("/api/knowledge/edit", { subject: card.subject, ...change });
      if (current() === request && form.isConnected) {
        if (JSON.stringify(snapshot()) === JSON.stringify(sent)) paintCard(next, false);
        else cardBox.cardRecord = next;
      }
    } catch (error) {
      if (current() === request && form.isConnected) showCardError(form, error);
    } finally {
      save.disabled = false;
    }
  });
  return showCard;
}
