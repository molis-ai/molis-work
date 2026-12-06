import { installActions, installAskReturns } from "./actions.js";
import { fold, openMaterial } from "./reading.js";
import { closeDialog, showDraft, showDrafts } from "./dialog.js";
import { messageOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { reload } from "./list.js";
import { cogniaPage, fail, notice, q } from "./page.js";
import { installSubmit } from "./submit.js";
import type { CogniaClientHost, Draft } from "./types.js";

const SEARCH_DELAY_MS = 220;

/**
 * Cognia's page in the workbench: the library list with its filters and selection, the reader for one material, and the dialog
 * that imports a folder, adds or edits a material, and asks the model. The Host answers every request through the plugin's
 * library routes; the page keeps only what it shows. Built with esbuild into the plugin's client pack (src/client.ts reads
 * the bundle); type-checked by tsconfig.browser.json.
 */
export function cogniaClient(host: CogniaClientHost): void {
  const root = document.querySelector<HTMLElement>("[data-cognia=workbench]");
  if (!root) return;
  const page = cogniaPage(host, root);
  installSubmit(page);
  installActions(page);
  const selectMaterial = (event: Event) => {
    const detail = (event as CustomEvent<{ itemId?: string | null; quiet?: boolean }>).detail;
    if (detail?.itemId === null) { if (page.reading) fold(page); return; }
    const id = detail?.itemId;
    if (!id) return;
    event.preventDefault();
    if (page.reading?.id === id && !page.reading.revision) return;
    void openMaterial(page, id).catch((error: unknown) => {
      if (!host.scope.alive) return;
      if ([403, 404].includes((error as { status?: number }).status ?? 0)) {
        root.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: id } }));
        if (detail.quiet) return;
      }
      notice(page, messageOf(error));
    });
  };
  root.addEventListener("molis-work:select-item", selectMaterial);
  host.scope.own(() => root.removeEventListener("molis-work:select-item", selectMaterial));

  const off = host.onRefresh?.(async ({ target, signal }) => {
    if (signal.aborted || (target?.topics && !target.topics.some(t => t === "self" || t === "view:cognia"))) return;
    const subjects = target?.subjects;
    const has = (kind: string) => !subjects || subjects.some(s => s.kind === kind);
    const matches = (kind: string, id: string | null | undefined) => !subjects || subjects.some(s => s.kind === kind && s.id === id);
    const materialChange = has("cognia_material"), catalogChange = has("cognia_domain") || has("cognia_source");
    const previousRows = page.state.items;
    if (materialChange || catalogChange) await reload(page, signal);
    if (signal.aborted) return;
    // A different material can add or remove a backlink to this reader, including a reader pinned to a fixed revision.
    const reader = page.reading, material = page.cur;
    if (reader && material?.id === reader.id && !(page.flow === "edit" && page.dialog.open)) {
      const sourceById = new Map(previousRows.map(row => [row.id, row.source_id]));
      for (const row of page.state.items) sourceById.set(row.id, row.source_id);
      const linksMayChange = !subjects || subjects.some(subject => subject.kind === "cognia_material" &&
        (subject.id === reader.id || !sourceById.has(subject.id) || sourceById.get(subject.id) === material.source_id));
      if (linksMayChange || matches("cognia_source", material.source_id) || matches("cognia_domain", material.domain_id)) {
        await openMaterial(page, reader.id, reader.revision, signal);
      }
    }
    if (signal.aborted || !page.dialog.open || page.busy) return;
    if (page.flow === "drafts" && (has("cognia_draft") || page.draftRows.some(draft => matches("cognia_material", draft.saved_id) || matches("cognia_domain", draft.domain_id)))) await showDrafts(page, false, signal);
    else if (page.flow === "review" && page.draft && (matches("cognia_draft", page.draft.id) || matches("cognia_material", page.draft.saved_id) || matches("cognia_domain", page.draft.domain_id))) {
      const id = page.draft.id;
      const stillOpen = () => !signal.aborted && page.dialog.open && !page.busy && page.flow === "review" && page.draft?.id === id;
      try {
        const { draft } = await page.api<{ draft: Draft }>(`/drafts/${encodeURIComponent(id)}`, undefined, signal);
        if (stillOpen()) showDraft(page, draft);
      } catch (error) {
        if (!stillOpen()) return;
        if ((error as { status?: number }).status === 404) page.dialog.close();
        throw error;
      }
    }
  });
  if (off) host.scope.own(off);
  const modelReady = () => void reload(page);
  document.addEventListener("molis-work:model-ready", modelReady);
  host.scope.own(() => {
    document.removeEventListener("molis-work:model-ready", modelReady);
    clearTimeout(page.timer);
  });

  q<HTMLInputElement>(page, "[data-cognia-search]").addEventListener("input", () => {
    clearTimeout(page.timer);
    page.timer = window.setTimeout(() => void reload(page), SEARCH_DELAY_MS);
  });
  page.dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    void closeDialog(page).catch((error: unknown) => fail(page, messageOf(error)));
  });
  void reload(page);
  installAskReturns(page);
}
