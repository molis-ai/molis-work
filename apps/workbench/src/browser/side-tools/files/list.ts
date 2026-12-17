import { escapeHtml as esc } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { FileEntry } from "@molis-ai/molis-work-contracts/platform/actions";
import type { KnowledgeCard } from "@molis-ai/molis-work-contracts/services/knowledge";
import type { FileSource, FilePage } from "./sources.js";
import type { Selection } from "./types.js";

export interface SearchResult {
  query: string;
  cards: KnowledgeCard[];
  error?: boolean;
}

interface FileList {
  sources: FileSource[];
  entries: ReadonlyMap<string, FilePage>;
  current: Selection | null;
  found: SearchResult | null;
  fileIcon: string;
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

/** Show content matches above the source folders without rearranging their pages. */
export function paintFileList(list: HTMLElement, query: string, { sources, entries, current, found, fileIcon, status }: FileList) {
  // The search is sent as typed; only this local name match compares lowercased copies.
  const match = query.toLowerCase();
  const groups = sources
    .map((source) => {
      const held = entries.get(source.id) || { items: [], next: null, error: null };
      const items = held.items.filter((item) => !match || (item.title + " " + item.folder.join("/")).toLowerCase().includes(match));
      if (!items.length && !held.error) return "";
      const byFolder = new Map<string, FileEntry[]>();
      for (const item of items) {
        const key = item.folder.join(" / ");
        if (!byFolder.has(key)) byFolder.set(key, []);
        byFolder.get(key)!.push(item);
      }
      const rows = [...byFolder.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(
          ([folder, rows]) =>
            (folder ? '<p class="side-files-folder">' + esc(folder) + "</p>" : "") +
            rows
              .map((item) => {
                const on = current && current.source === source.id && current.kind === item.subject.kind && current.id === item.subject.id;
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
                  fileIcon +
                  '<span title="' +
                  esc(item.title) +
                  '">' +
                  esc(item.title) +
                  "</span>" +
                  (state ? '<small class="side-files-state" data-tone="' + state.tone + '">' + esc(state.text) + "</small>" : "") +
                  "<small>" +
                  esc(sizeText(item.size)) +
                  "</small></button>"
                );
              })
              .join(""),
        )
        .join("");
      return (
        '<section class="side-files-group"><h3>' +
        esc(source.title) +
        "</h3>" +
        (held.error ? '<p class="side-files-note" data-source-error="' + esc(source.id) + '"></p>' : "") +
        rows +
        (held.next && !query
          ? '<button class="mw-btn mw-btn--ghost mw-btn--sm side-files-more" type="button" data-side-files-more="' +
            esc(source.id) +
            '">' +
            esc(globalThis.t.text("workbench.side-panel-files.load-more")) +
            "</button>"
          : "") +
        "</section>"
      );
    })
    .join("");
  // Pieces found by their content and cards (knowledge.search: what an agent asking the same words finds), above the names that match.
  const hits =
    query && found && found.query === query
      ? found.cards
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
  const searching = query && (!found || found.query !== query);
  const issue =
    query && !searching && found?.error
      ? '<p class="side-files-note" role="alert">' +
        esc(globalThis.t.text("workbench.side-panel-files.search-error")) +
        ' <button type="button" class="mw-btn mw-btn--secondary mw-btn--sm" data-side-files-action="retry-search">' +
        esc(globalThis.t.text("common.control.retry")) +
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
  for (const note of list.querySelectorAll<HTMLElement>("[data-source-error]")) {
    const failure = entries.get(note.dataset.sourceError!)?.error;
    if (failure) molisWorkRequest.show(note, failure.cause, globalThis.t.text("workbench.side-panel-files.file-could-not-be-read"));
  }
}
