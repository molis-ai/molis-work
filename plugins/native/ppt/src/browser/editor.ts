import type { Page, RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import { afterPress, fixedVersionCell, isAbort, svgIcon } from "@molis-ai/molis-work-plugin-sdk/browser";
import { itemsAfterSave, itemsForSave } from "@molis-ai/molis-work-plugin-sdk/merge";
import { saveOnDraftFlush } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { createSaveWatcher, fieldAfterSave } from "@molis-ai/molis-work-plugin-sdk/page-work";
import { formatDirectoryDate } from "@molis-ai/molis-work-plugin-sdk/ui";
import { DEFAULT_PAGE_SIZE } from "../outline-helpers.js";
import { deckTitle, deckUrl, firstLine, pagePath, textCell, type DirectoryEntry, type Ppt, type PptPage, type Slide } from "./page.js";

const uiText = globalThis.t;
const DECK_FIELDS = ["title", "description", "color_primary", "color_background", "color_text"] as const;
/** The Host keeps a title without its outer spaces, so the one kept while the next word is on its way is no change. */
const content = (slide: Slide) => JSON.stringify([slide.title.trim(), slide.bullets, slide.notes, slide.image ?? null, slide.chart ?? null, slide.copy_of ?? null]);
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const sameSlide = (a: Slide, b: Slide) => content(a) === content(b);

function fixedCell(record: DirectoryEntry): HTMLSpanElement {
  return fixedVersionCell(record.fixed_ordinal, record.fixed_ordinal ? uiText.text("ppt.fixed.label", { version: record.fixed_ordinal }) : "");
}

function paintDirectoryRows(page: PptPage): void {
  const { el, s } = page;
  el.empty.hidden = s.directory.records.length > 0;
  el.bench.querySelector<HTMLButtonElement>("[data-ppt-more]")!.hidden = s.directory.next === null;
  if (s.directory.records.some(record => record.fixed_ordinal)) el.rowsEl.dataset.hasFixed = "";
  else delete el.rowsEl.dataset.hasFixed;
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
    title.title = deckTitle(record.title);
    title.textContent = deckTitle(record.title);
    leading.append(title);
    row.append(
      leading,
      textCell("plugin-stage-meta", firstLine(record.description)),
      textCell("plugin-stage-fact", uiText.text("ppt.slides.count", { count: (record.slides || []).length })),
      textCell("plugin-stage-meta", formatDirectoryDate(record.updated_at, uiText)),
      fixedCell(record),
    );
    item.append(row);
    el.rowsEl.append(item);
  });
}

async function readListPage(page: PptPage, more: boolean, signal: AbortSignal): Promise<void> {
  const { directory } = page.s;
  if (signal.aborted || (more && directory.next === null)) return;
  const path = pagePath(page.api, more ? DEFAULT_PAGE_SIZE : directory.depth, more ? directory.next : null);
  const payload = await page.request<Page<DirectoryEntry> & { ai_available: boolean; ai_unavailable_reason: string | null }>("GET", path, undefined, signal);
  if (signal.aborted) return;
  directory.applyPage(payload, more);
  page.s.aiAvailable = payload.ai_available;
  page.s.aiUnavailableReason = payload.ai_unavailable_reason || "";
  page.paintOutlineModes();
  page.renderList();
}

async function readRecord(page: PptPage, id: string, signal: AbortSignal): Promise<DirectoryEntry | null> {
  try {
    const { presentation, fixed_ordinal } = await page.request<{ presentation: Ppt; fixed_ordinal: number }>("GET", deckUrl(page, id), undefined, signal);
    return { ...presentation, fixed_ordinal };
  } catch (error) {
    if ((error as { code?: string }).code === "ppt.not_found") return null;
    throw error;
  }
}

async function refreshDirectory(page: PptPage, { signal, target }: RefreshEvent): Promise<void> {
  const { el, s } = page;
  if (signal.aborted) return;
  const opened = s.read, editor = s.editorSeq;
  let fresh: Ppt | null | undefined;
  if (target?.subjects) {
    const changes = new Map<string, DirectoryEntry | null>();
    for (const { kind, id } of target.subjects) {
      if (kind !== "presentation" || changes.has(id)) continue;
      const row = await readRecord(page, id, signal);
      if (signal.aborted) return;
      changes.set(id, row);
    }
    if (!changes.size) return;
    s.directory.applyChanges(changes);
    if (opened) fresh = changes.get(opened.id);
    page.renderList();
  } else {
    await readListPage(page, false, signal);
    if (signal.aborted) return;
    await page.refreshOutlineSource(signal);
    if (signal.aborted || !opened) return;
    fresh = s.directory.records.find(row => row.id === opened.id) ?? await readRecord(page, opened.id, signal);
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
    if (s.editorSeq === editor && !page.unsaved()) page.closeEditor();
  } else if (s.read === opened && !page.unsaved() && !s.saveRun && !s.outline && fresh.version !== opened.version) {
    const scroll = el.workspace.scrollTop;
    const slideScroll = el.slideList.scrollTop, previewScroll = el.previewEl.scrollTop;
    page.fillEditor(fresh);
    el.workspace.scrollTop = scroll;
    el.slideList.scrollTop = slideScroll;
    el.previewEl.scrollTop = previewScroll;
  }
}

/** The deck list on the left: drawing it, marking the open row, and reading it from the Host. */
export function installList(page: PptPage): void {
  const { el, s } = page;

  // A row drawn again under a press takes the click with it: the rows wait for the press to end.
  const settled = afterPress(target => el.rowsEl.contains(target), page.host.scope.signal);
  const drawRows = () => {
    const top = el.list.scrollTop || 0;
    paintDirectoryRows(page);
    el.list.scrollTop = top;
  };
  page.renderList = () => settled(drawRows);

  page.markSelected = (id) => {
    el.list.querySelectorAll<HTMLElement>("[data-ppt-id]").forEach((row) => {
      const on = row.dataset.pptId === id;
      row.classList.toggle("is-selected", on);
      row.setAttribute("aria-selected", String(on));
    });
  };

  page.remember = (record) => {
    s.selected = record;
    if (!record.slides.some((slide) => slide.id === s.slideKey)) s.slideKey = record.slides[0]?.id || "";
    s.directory.applyChanges(new Map([[record.id, record]]));
    page.renderList();
    el.titleEl.textContent = deckTitle(record.title);
    page.paintStatus(record);
    page.markSelected(record.id);
    page.paintView(page.liveRecord());
    page.publishContext();
  };

  page.loadList = (more = false) => s.directory.read(() => readListPage(page, more, page.host.scope.signal));
  page.refresh = event => s.directory.read(() => refreshDirectory(page, event)).then(page.checkCharts);

  // A list that cannot be read says so where the list is, with a way to try again (the note lives in the editor).
  page.listFailed = (error) => {
    if (isAbort(error)) return;
    el.empty.hidden = true;
    const box = document.createElement("div");
    box.className = "mw-empty mw-empty--error";
    box.setAttribute("role", "alert");
    box.innerHTML = `<span class="mw-empty__mark">${svgIcon("circle-alert")}</span><strong></strong><p></p>`;
    const hint = box.querySelector("p")!;
    box.querySelector("strong")!.textContent = uiText.text("ppt.list.failed-title");
    const show = (failure: unknown) => molisWorkRequest.show(hint, failure, uiText.text("ppt.list.failed-hint"), { retry });
    const retry = () => {
      if (!box.isConnected) return;
      const button = hint.querySelector<HTMLButtonElement>("[data-molis-failure-step]");
      if (button) button.disabled = true;
      void page.loadList().then(() => box.remove(), next => { if (box.isConnected && !isAbort(next)) show(next); });
    };
    show(error);
    el.rowsEl.replaceChildren(box);
  };
}

/** The slides on the page that differ from the ones in `before`: the person's edits since then (new ones included). */
const editedSlides = (before: readonly Slide[], after: readonly Slide[]) => {
  const was = new Map(before.map(slide => [slide.id, content(slide)]));
  return after.filter(slide => was.get(slide.id) !== content(slide)).map(slide => slide.id);
};

/**
 * The deck a save leaves on the page: the Host's, with what the person typed while it was in flight drawn over it. A slide or field
 * the person changed after sending stays theirs; one they removed meanwhile stays removed; the rest is the Host's.
 */
const afterSave = (read: Ppt, sent: Ppt, now: Ppt, saved: Ppt): Ppt => {
  const mine = new Map(sent.slides.map(slide => [slide.id, slide]));
  const kept = saved.slides.map(slide => {
    const was = mine.get(slide.id);
    return was ? { ...slide, title: fieldAfterSave(was.title, was.title, slide.title) } : slide;
  });
  const slides = itemsAfterSave(sent.slides, {
    server: kept, body: now.slides, readVersion: read.version,
    edited: new Set(editedSlides(sent.slides, now.slides)), same: sameSlide, bothChanged: "mine",
  }).map((slide, index) => {
    // Words typed meanwhile do not undo the picture or chart this answer brought.
    const was = mine.get(slide.id), theirs = saved.slides.find(({ id }) => id === slide.id);
    if (!was || !theirs) return { ...slide, order: index + 1 };
    const { image: _image, chart: _chart, ...words } = slide;
    const image = same(slide.image, was.image) ? theirs.image : slide.image, chart = same(slide.chart, was.chart) ? theirs.chart : slide.chart;
    return { ...words, ...(image ? { image } : {}), ...(chart ? { chart } : {}), order: index + 1 };
  });
  const fields = Object.fromEntries(DECK_FIELDS.map(field => [field, fieldAfterSave(now[field], sent[field], saved[field])]));
  return { ...saved, ...fields, slides };
};

function resetEditorState(page: PptPage): void {
  const { s } = page;
  clearTimeout(s.saveTimer);
  s.editRev = s.savedRev = 0;
  s.saveError = null;
  s.saveRun = null;
  s.removedId = null;
  s.chartStates = new Map();
  s.editorSeq += 1;
  page.showNote("", false);
}

function applyColors(page: PptPage, record: Ppt): void {
  page.setColor(page.el.colorPrimary, record.color_primary);
  page.setColor(page.el.colorBackground, record.color_background);
  page.setColor(page.el.colorText, record.color_text);
}

/** Puts the Host's answer on the page, with what the person typed since `sent` drawn over it. */
function adopt(page: PptPage, read: Ppt, sent: Ppt, saved: Ppt): void {
  const { el, s } = page;
  const before = page.liveRecord(), next = afterSave(read, sent, before, saved);
  // What the save kept from elsewhere reaches the fields the person is not typing in.
  if (next.title !== before.title) { el.titleInput.value = next.title; window.molisFit?.(el.titleInput); }
  if (next.description !== before.description) { el.descriptionInput.value = next.description; window.molisFit?.(el.descriptionInput); }
  applyColors(page, next);
  // The slide in the fields is redrawn when the save brought another writer's version of it, or it is gone.
  const shown = next.slides.find(slide => slide.id === s.slideKey), typed = before.slides.find(slide => slide.id === s.slideKey);
  s.selected = next;
  if (!shown || !typed || !sameSlide(shown, typed)) page.fillSlideFields(shown ?? next.slides[0]);
  page.remember(next);
  const listed = (deck: Ppt) => JSON.stringify(deck.slides.map(slide => [slide.id, slide.title, slide.copy_of ?? null]));
  if (listed(next) !== listed(before)) page.renderSlideList(next);
  if (s.saveNote) page.showNote("", false);
  // Taken off elsewhere while the person was writing on that slide: the words stay, and what is gone is said.
  const lost = sent.slides.find(slide => {
    const was = read.slides.find(({ id }) => id === slide.id), theirs = saved.slides.find(({ id }) => id === slide.id);
    return was && theirs && !sameSlide(was, slide) && (slide.image && !theirs.image || slide.chart && !theirs.chart);
  });
  if (lost) page.showNote(uiText.text("ppt.slide.visual-gone", { title: lost.title || uiText.text("ppt.slide.untitled") }));
}

/**
 * What a save says of a slide's picture and chart: nothing when the person left them alone, so one that changed elsewhere meanwhile stays;
 * null when they took it off. A slide sent by its id alone is unchanged.
 */
function sentVisuals(read: readonly Slide[], slides: readonly (Slide | { id: string })[] | undefined) {
  const was = new Map(read.map(slide => [slide.id, slide]));
  return slides?.map(slide => {
    if (!("title" in slide)) return slide;
    const { image, chart, ...words } = slide, before = was.get(slide.id);
    return { ...words, ...(same(image, before?.image) ? {} : { image: image ?? null }), ...(same(chart, before?.chart) ? {} : { chart: chart ?? null }) };
  });
}

// Preserve edits made while the previous request was in flight.
async function drainSaves(page: PptPage): Promise<Ppt | null> {
  const { s } = page;
  if (s.saveError) throw s.saveError;
  const seq = s.editorSeq;
  while (s.selected && s.savedRev < s.editRev) {
    if (seq !== s.editorSeq) return null;
    const savingId = s.selected.id;
    const revision = s.editRev;
    const draft = page.liveRecord(), read = s.read ?? s.selected;
    try {
      // Sent with the version this page read and the slides changed since: what another writer added or changed meanwhile stays.
      // A deck field goes only when the person changed it, so a page that read earlier does not put back what another writer changed.
      const changed = Object.fromEntries(DECK_FIELDS.filter(field => (field === "title" ? draft.title.trim() : draft[field]) !== read[field]).map(field => [field, draft[field]]));
      const edited = editedSlides(read.slides, draft.slides);
      const slides = itemsForSave(read.slides, draft.slides, new Set(edited));
      const payload = await page.request<{ presentation: Ppt }>("POST", deckUrl(page, savingId),
        { ...changed, slides: sentVisuals(read.slides, slides), read_version: read.version, edited });
      if (seq !== s.editorSeq || s.selected?.id !== savingId) return null;
      s.savedRev = revision;
      s.read = payload.presentation;
      if (s.removedId === savingId) {
        if (s.savedRev === s.editRev) return null;
        continue;
      }
      adopt(page, read, draft, payload.presentation);
    } catch (error) {
      if (!isAbort(error) && seq === s.editorSeq && s.selected?.id === savingId) s.saveError = error;
      throw error;
    }
  }
  return seq === s.editorSeq ? s.selected : null;
}

/** The open deck: opening and closing the editor, and saving what has been typed. */
export function installEditor(page: PptPage): void {
  const { el, s } = page;
  const saveWatcher = createSaveWatcher({
    line: el.statusEl,
    words: { unsaved: uiText.text("ppt.save.unsaved"), saving: uiText.text("ppt.save.saving"), saved: uiText.text("ppt.save.saved"),
      failed: uiText.text("ppt.save.failed"), retry: uiText.text("ppt.save.retry") },
    save: store,
    retry: () => {
      s.saveError = null;
      void page.save().catch(page.showSaveFailure);
    },
  });
  page.host.scope.own(() => { clearTimeout(s.saveTimer); saveWatcher.dispose(); s.autosave = null; });

  page.unsaved = () => Boolean(s.saveError || s.editRev > s.savedRev);

  /** One save at a time: a press that needs the deck stored waits for the one already going out. */
  function store() {
    clearTimeout(s.saveTimer);
    if (s.saveRun) return s.saveRun;
    const run = drainSaves(page).finally(() => {
      if (s.saveRun === run) s.saveRun = null;
      if (s.selected) page.paintStatus(s.selected);
    });
    s.saveRun = run;
    return run;
  }

  page.change = async (run, signal) => {
    const seq = s.editorSeq;
    await page.save();
    const read = s.read;
    if (!s.selected || !read || seq !== s.editorSeq || page.host.scope.signal.aborted || signal?.aborted) return;
    const sent = page.liveRecord();
    const answered = run(deckUrl(page, sent.id)).then(({ presentation }) => {
      if (seq !== s.editorSeq || s.selected?.id !== sent.id || s.removedId === sent.id || page.host.scope.signal.aborted) return;
      s.read = presentation;
      adopt(page, read, sent, presentation);
    });
    // What is typed meanwhile waits for this one, as it waits for a save already going out, and is stored whether this succeeds or not.
    const saving = answered.catch(() => {}).then(() => drainSaves(page)).finally(() => {
      if (s.saveRun === saving) s.saveRun = null;
      if (s.selected) page.paintStatus(s.selected);
    });
    s.saveRun = saving;
    saving.catch(() => { /* The save line says why, and offers it again. */ });
    await answered;
    await saving.catch(() => {});
  };

  /** The save line of the deck now open. 「重试」 on it sends the same edits again. */
  const watchSave = () => {
    s.autosave = saveWatcher.watch();
  };

  page.fillEditor = (record) => {
    if (s.selected && s.selected.id !== record.id) { s.closePicker?.(); page.closeOutline(); }
    resetEditorState(page);
    s.selected = s.read = record;
    if (!record.slides.some((slide) => slide.id === s.slideKey)) s.slideKey = record.slides[0]?.id || "";
    el.bench.setAttribute("data-expanded", "true");
    el.workspace.hidden = false;
    watchSave();
    el.titleEl.textContent = deckTitle(record.title);
    page.paintStatus(record);
    el.titleInput.value = record.title;
    window.molisFit?.(el.titleInput);
    el.descriptionInput.value = record.description || "";
    window.molisFit?.(el.descriptionInput);
    applyColors(page, record);
    page.fillSlideFields(page.currentSlide());
    page.renderSlideList(record);
    page.paintView(record);
    page.showCurrentCard();
    page.markSelected(record.id);
    page.publishContext();
    void page.checkCharts();
  };

  page.closeEditor = () => {
    s.closePicker?.();
    page.closeOutline();
    resetEditorState(page);
    s.selected = s.read = null;
    saveWatcher.dispose();
    s.autosave = null;
    s.slideKey = "";
    el.workspace.querySelector("[data-ppt-kept]")?.toggleAttribute("data-draft-kept", true);
    el.bench.setAttribute("data-expanded", "false");
    el.workspace.hidden = true;
    page.markSelected("");
    page.publishContext();
  };

  page.save = () => {
    const waiting = page.unsaved();
    const run = store();
    // The save line follows this same save; with nothing to store it stays silent.
    if (waiting) void saveWatcher.flush();
    return run;
  };

  page.queueSave = () => {
    const seq = s.editorSeq;
    // Any fresh edit clears a previous save failure (413, transient network error, conflict) so the editor never deadlocks.
    if (s.saveError) s.saveError = null;
    s.editRev += 1;
    saveWatcher.markDirty();
    if (s.selected) page.paintStatus(s.selected);
    clearTimeout(s.saveTimer);
    s.saveTimer = setTimeout(() => {
      if (seq !== s.editorSeq) return;
      void page.save().catch((error: unknown) => {
        if (seq === s.editorSeq) page.showSaveFailure(error);
      });
    }, 400);
  };
  // The deck's fields save after a pause: a reload (a language switch) saves them now, and waits for it.
  saveOnDraftFlush(document, () => s.selected ? page.save() : null, page.host.scope.signal);
}
