import type { RefreshEvent, Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { DEFAULT_PAGE_SIZE } from "../pagination.js";
import { pagePath } from "./directory.js";
import { formatDirectoryDate } from "@molis-ai/molis-work-plugin-sdk/ui";
import { messageOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { firstLine, textCell } from "./dom.js";
import type { Ppt, PptPage } from "./types.js";

const uiText = globalThis.t;

/** A row's only label is its state: a fixed version exists, or one is still being saved. Nothing repeats the title or the count. */
function fixedCell(_page: PptPage, record: Ppt): HTMLSpanElement {
  const node = document.createElement("span");
  node.className = "mw-status mw-status--plain mw-entry-status";
  if (record.publication_pending) {
    node.dataset.mwState = "unsaved";
    node.classList.add("mw-status--attention");
    node.textContent = uiText.text("ppt.fixed.unfinished");
  } else if (record.artifact_version > 0) {
    node.dataset.mwState = "saved";
    node.classList.add("mw-status--done");
    node.textContent = uiText.text("ppt.fixed.label") + " v" + record.artifact_version;
  } else node.setAttribute("aria-hidden", "true");
  return node;
}

/** The deck list on the left: drawing it, marking the open row, and reading it from the Host. */
export function installList(page: PptPage): void {
  const { el, s } = page;

  const artifactLabel = (record: Ppt | null) =>
    record?.publication_pending ? uiText.text("ppt.fixed.resume") : record && record.artifact_version > 0 ? uiText.text("ppt.fixed.again") : uiText.text("ppt.fixed.save");

  const paintList = () => {
    el.empty.hidden = s.directory.records.length > 0;
    el.bench.querySelector<HTMLButtonElement>("[data-ppt-more]")!.hidden = s.directory.next === null;
    el.rowsEl.replaceChildren();
    s.directory.records.forEach((record) => {
      const item = document.createElement("article");
      item.className = "mw-stage-item creative-artifact-row";
      const row = document.createElement("button");
      row.type = "button";
      row.className = "mw-stage-entry directory-list-row" + (s.selected?.id === record.id ? " is-selected" : "");
      row.dataset.pptId = record.id;
      row.setAttribute("aria-selected", String(s.selected?.id === record.id));
      const leading = document.createElement("span");
      leading.className = "mw-stage-leading";
      const title = document.createElement("strong");
      title.title = record.title || uiText.text("ppt.deck.untitled");
      title.textContent = record.title || uiText.text("ppt.deck.untitled");
      leading.append(title);
      row.append(
        leading,
        textCell("plugin-stage-fact", uiText.text("ppt.slides.count", { count: (record.slides || []).length })),
        textCell("plugin-stage-meta", firstLine(record.description, formatDirectoryDate(record.updated_at, uiText))),
        fixedCell(page, record),
      );
      item.append(row);
      el.rowsEl.append(item);
    });
    if (el.artifactBar) el.artifactBar.textContent = artifactLabel(s.selected);
  };

  page.renderList = () => {
    const top = el.list.scrollTop || 0;
    paintList();
    el.list.scrollTop = top;
  };

  page.markSelected = (id) => {
    el.list.querySelectorAll<HTMLElement>("[data-ppt-id]").forEach((row) => {
      const on = row.dataset.pptId === id;
      row.classList.toggle("is-selected", on);
      row.setAttribute("aria-selected", String(on));
    });
  };

  page.remember = (record, redraw) => {
    s.selected = record;
    if (!record.slides.some((slide) => slide.id === s.slideKey)) s.slideKey = record.slides[0]?.id || "";
    s.directory.applyChanges(new Map([[record.id, record]]));
    page.renderList();
    el.titleEl.textContent = record.title || uiText.text("ppt.deck.untitled");
    page.paintStatus(record);
    page.markSelected(record.id);
    if (redraw) page.fillEditor(record);
    else page.paintView(page.liveRecord());
    page.publishContext();
  };

  const readList = async (more: boolean, signal: AbortSignal) => {
    const { directory } = s;
    if (signal.aborted || (more && directory.next === null)) return;
    const path = pagePath(page.api, more ? DEFAULT_PAGE_SIZE : directory.depth, more ? directory.next : null);
    const payload = await page.request<Page<Ppt> & { ai_available: boolean; ai_unavailable_reason: string | null }>("GET", path, undefined, signal);
    if (signal.aborted) return;
    directory.applyPage(payload, more);
    s.aiAvailable = payload.ai_available;
    s.aiUnavailableReason = payload.ai_unavailable_reason || "";
    page.paintOutlineModes();
    page.renderList();
  };
  page.loadList = (more = false) => s.directory.read(() => readList(more, page.host.scope.signal));

  const readRecord = async (id: string, signal: AbortSignal) => {
    try { return (await page.request<{ presentation: Ppt }>("GET", page.api + "/" + encodeURIComponent(id), undefined, signal)).presentation; }
    catch (error) { if ((error as { code?: string }).code === "ppt.not_found") return null; throw error; }
  };
  page.refresh = ({ signal, target }: RefreshEvent) => s.directory.read(async () => {
    if (signal.aborted) return;
    const opened = s.read, editor = s.editorSeq;
    let fresh: Ppt | null | undefined;
    if (target?.subjects) {
      const changes = new Map<string, Ppt | null>();
      for (const { kind, id } of target.subjects) {
        if (kind !== "presentation" || changes.has(id)) continue;
        const row = await readRecord(id, signal);
        if (signal.aborted) return;
        changes.set(id, row);
      }
      if (!changes.size) return;
      s.directory.applyChanges(changes);
      if (opened) fresh = changes.get(opened.id);
      page.renderList();
    } else {
      await readList(false, signal);
      if (signal.aborted) return;
      await page.refreshOutlineSource(signal);
      if (signal.aborted || !opened) return;
      fresh = s.directory.records.find(row => row.id === opened.id) ?? await readRecord(opened.id, signal);
      if (signal.aborted) return;
    }
    if (fresh === undefined || !opened || s.editorSeq !== editor) return;
    if (fresh === null) {
      // The save may have committed before the move but its response can still be in flight.
      // Mark the deck removed immediately so the late save response never resurrects it into the directory,
      // and finish closing once the save settles even if a newer refresh event supersedes `signal`.
      s.removedId = opened.id;
      if (s.saveRun) {
        await s.saveRun.catch(() => {});
        if (page.host.scope.signal.aborted) return;
        s.directory.applyChanges(new Map([[opened.id, null]]));
        page.renderList();
      }
      if (s.editorSeq === editor && s.savedRev === s.editRev && !s.saveError) page.closeEditor();
    } else if (s.read === opened && s.editRev === s.savedRev && !s.saveError && !s.saveRun && !s.outline && fresh.version !== opened.version) {
      const scroll = el.workspace.scrollTop;
      const slideScroll = el.slideList.scrollTop;
      page.fillEditor(fresh);
      el.workspace.scrollTop = scroll;
      el.slideList.scrollTop = slideScroll;
    }
  });

  // A list that cannot be read says so where the list is, with a way to try again (the note lives in the editor).
  page.listFailed = (error) => {
    el.empty.hidden = true;
    const box = document.createElement("div");
    box.className = "mw-empty mw-empty--error";
    box.setAttribute("role", "alert");
    box.innerHTML = '<span class="mw-empty__mark"><svg aria-hidden="true"><use href="#icon-circle-alert"></use></svg></span><strong></strong><p></p><button class="mw-btn mw-btn--secondary" type="button"></button>';
    const hint = box.querySelector("p")!;
    box.querySelector("strong")!.textContent = uiText.text("ppt.list.failed-title");
    hint.textContent = messageOf(error) || uiText.text("ppt.list.failed-hint");
    const retry = box.querySelector("button")!;
    retry.textContent = uiText.text("ppt.list.retry");
    retry.addEventListener("click", () => {
      retry.disabled = true;
      void page.loadList().then(() => box.remove(), (next: unknown) => { retry.disabled = false; hint.textContent = messageOf(next) || uiText.text("ppt.list.failed-hint"); });
    });
    el.rowsEl.replaceChildren(box);
  };
}
