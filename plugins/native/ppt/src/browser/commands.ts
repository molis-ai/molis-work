import type { ArtifactPinResult } from "@molis-ai/molis-work-contracts/platform/actions";
import { isAbort, statusOf, toastText } from "@molis-ai/molis-work-plugin-sdk/browser";
import { itemsForSave, withItemBack } from "@molis-ai/molis-work-plugin-sdk/merge";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { PPT_SUBJECT_KIND } from "../contract.js";
import { deckTitle, deckUrl, type Failure, type Ppt, type PptPage, type Slide } from "./page.js";
import { openChartPicker, openFinal, openPicturePicker } from "./pickers.js";

const uiText = globalThis.t;

type Reply = { presentation: Ppt };

/** Reads the deck again, asking first when what is typed would be lost. */
async function reloadDeck(page: PptPage): Promise<void> {
  const { s } = page;
  const seq = s.editorSeq;
  clearTimeout(s.saveTimer);
  try {
    if (s.saveRun) await s.saveRun.catch(() => {});
    if (seq !== s.editorSeq) return;
    if (page.unsaved() && !await page.ask(uiText.text("ppt.dialog.reload-confirm"), uiText.text("ppt.action.reload"))) return;
    if (seq !== s.editorSeq || !s.selected) return;
    const id = s.selected.id, edits = s.editRev;
    const payload = await page.request<Reply>("GET", deckUrl(page, id));
    // Typed on, or moved to another deck, while it was being read: that stays.
    if (seq !== s.editorSeq || s.selected?.id !== id || s.editRev !== edits) return;
    page.fillEditor(payload.presentation);
  } finally {
    if (seq === s.editorSeq && page.unsaved() && !s.saveError) void page.save().catch(page.showSaveFailure);
  }
  await page.loadList().catch(page.listFailed);
}

/** Save before leaving the open deck; if saving failed, ask before discarding rather than trapping the person. */
async function leaveDeck(page: PptPage): Promise<boolean> {
  if (!page.s.selected) return true;
  let saveFailed = Boolean(page.s.saveError);
  if (!saveFailed) {
    try { await page.save(); }
    catch (error) {
      if (isAbort(error)) return false;
      page.showSaveFailure(error);
      saveFailed = true;
    }
  }
  if (!saveFailed) return true;
  return page.ask(uiText.text("ppt.dialog.leave-confirm"), uiText.text("ppt.dialog.discard"));
}

async function createDeck(page: PptPage): Promise<void> {
  if (!await leaveDeck(page)) return;
  const left = page.s.editRev;
  const payload = await page.request<Reply>("POST", page.api, {});
  const list = page.loadList().catch(page.listFailed);
  // Typed on in the deck still open while the new one was made: that is stored before it gives way.
  if (page.s.editRev !== left && !await leaveDeck(page)) return;
  if (page.host.scope.signal.aborted) return;
  const created = payload.presentation;
  page.s.slideKey = created.slides[0]?.id || "";
  page.fillEditor(created, created.version);
  page.placed({ verb: "created", title: deckTitle(created.title), object: { kind: "presentation", id: created.id } });
  await list;
  if (page.host.scope.signal.aborted || page.s.selected !== created) return;
  const fresh = page.s.directory.records.find(row => row.id === created.id);
  if (fresh && fresh.version > created.version) {
    if (!page.unsaved() && !page.s.saveRun && !page.s.outline) page.fillEditor(fresh);
    else page.el.bench.removeAttribute("data-stage-new");
  }
}

async function openDeck(page: PptPage, id: string, signal = page.host.scope.signal): Promise<void> {
  const payload = await page.request<Reply>("GET", deckUrl(page, id), undefined, signal).catch((error: unknown) => {
    if (!signal.aborted && (statusOf(error) === 403 || statusOf(error) === 404))
      page.el.bench.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: id } }));
    throw error;
  });
  // The deck now open stays editable while the other one is read, so it is stored and left only once that one is here.
  if (signal.aborted || !await leaveDeck(page) || signal.aborted) return;
  page.fillEditor(payload.presentation);
}

const chooseDeck = (page: PptPage, id: string) =>
  page.work.choose(signal => openDeck(page, id, AbortSignal.any([page.host.scope.signal, signal])));

/** Keep the rows while a read is retried. A missing creation receipt can only offer to read the list. */
function directoryFailure(page: PptPage, error: unknown, retry?: () => Promise<void>): void {
  const { directoryError: note } = page.el, { signal } = page.host.scope;
  if (signal.aborted || isAbort(error)) return;
  if (page.s.selected) return page.showFailure(error);
  const again = (read: () => Promise<void>) => {
    if (signal.aborted || page.s.selected || note.hidden) return;
    note.hidden = true;
    void read().catch(next => directoryFailure(page, next, read));
  };
  note.hidden = false;
  molisWorkRequest.show(note, error, uiText.text("ppt.error.request"), {
    ...(retry ? { retry: () => again(retry) } : {}),
    check_result: () => again(() => page.loadList()),
  });
  note.scrollIntoView({ block: "nearest" });
}

async function backToList(page: PptPage): Promise<void> {
  const seq = page.s.editorSeq;
  if (!await leaveDeck(page)) return;
  if (seq !== page.s.editorSeq) return;
  page.closeEditor();
  await page.loadList().catch(page.listFailed);
}

/** With charts, the person first sees which figures the version keeps; without any there is nothing to ask. */
async function finalize(page: PptPage): Promise<void> {
  const { id } = page.open();
  const current = () => page.s.selected?.id === id && page.s.removedId !== id && !page.host.scope.signal.aborted;
  if (page.s.noteOwner === "pin") page.showNote("");
  // A save can bring a chart another writer just added. Decide from the deck it kept.
  await page.save();
  if (!current()) return;
  const saved = page.open();
  if (!saved.slides.some(({ chart }) => chart)) {
    try { await pinFixed(page, saved.version); }
    catch (error) {
      if ((error as Failure).code !== "ppt.seen_changed" || !current()) throw error;
      await page.refresh({ trigger: "manual", signal: page.host.scope.signal });
      if (current()) page.showNote(uiText.text("ppt.final.changed"), true, "pin");
    }
    return;
  }
  // Include edits made while checking whether the table has newer figures.
  await page.checkCharts();
  await page.save();
  if (current()) openFinal(page, id, async (seen, signal) => {
    await page.save();
    if (current() && !signal.aborted) await pinFixed(page, seen);
  });
}

/** Takes the picture or the chart off the slide being written, as an edit like any other. */
function takeOff(page: PptPage, part: "image" | "chart", found: HTMLElement): void {
  const { s } = page, at = [...page.el.visualsEl.children].indexOf(found.closest(".ppt-visual")!);
  const slides = page.slidesFromEditor().map(slide => {
    if (slide.id !== s.slideKey) return slide;
    const { [part]: _part, ...rest } = slide;
    return rest;
  });
  paintSlides(page, { ...page.open(), slides }, s.slideKey, false);
  // The button pressed is gone: the one that puts another there is where it was.
  page.el.visualsEl.children[at]?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
  page.queueSave();
}

async function refreshChart(page: PptPage): Promise<void> {
  const slide_id = page.s.slideKey;
  await page.change(url => page.request<Reply>("POST", url + "/charts/refresh", { slide_id }));
  page.land(page.el.previewEl.querySelector(".is-current .ppt-chart"));
  await page.checkCharts();
  // The button pressed has done its work and is gone: the focus stays with the chart.
  if (!document.activeElement || document.activeElement === document.body) page.el.visualsEl.querySelector<HTMLElement>("[data-ppt-chart-title]")?.focus({ preventScroll: true });
}

/** A pin leaves the editor’s read version and any changes made while it ran untouched. */
async function pinFixed(page: PptPage, seen: number): Promise<void> {
  const { id, title } = page.open();
  const payload = await page.request<ArtifactPinResult>("POST", deckUrl(page, id, "/pin"), { read_version: seen });
  if (page.host.scope.signal.aborted) return;
  page.placed({ verb: "versioned", title: deckTitle(title), object: { kind: "presentation", id }, artifact: payload.artifact,
    note: uiText.text("ppt.fixed.done-note", { version: payload.ordinal }) });
  await page.loadList().catch(page.listFailed);
}

async function downloadExport(
  page: PptPage,
  seq: number,
  open: Ppt,
  blob: Blob,
  filename: string,
  format: string,
): Promise<void> {
  if (seq !== page.s.editorSeq || page.s.selected?.id !== open.id) return;
  if (!await page.host.download(blob, filename)) return;
  page.placed({ verb: "exported", title: deckTitle(open.title), file: { name: filename, format } });
}

/** Exports the deck: PowerPoint (the default), the print dialog for PDF, or the JSON data file. */
async function exportDeck(page: PptPage, button: HTMLElement): Promise<void> {
  const { s } = page;
  const seq = s.editorSeq;
  await page.save();
  if (seq !== s.editorSeq || !s.selected) return;
  const format = button.dataset.pptExport || "pptx";
  if (format === "pdf") {
    await page.picturesReady(s.selected);
    if (seq === s.editorSeq) await page.printDeck(page.liveRecord());
    return;
  }
  const open = page.open();
  if (format === "pptx") {
    const exported = await page.request<{ content_base64: string; filename: string; mime_type: string; slide_count: number }>("GET", deckUrl(page, open.id, "/pptx"));
    const bytes = Uint8Array.from(atob(exported.content_base64), (char) => char.charCodeAt(0));
    await downloadExport(page, seq, open, new Blob([bytes], { type: exported.mime_type }), exported.filename, uiText.text("ppt.export.pptx-format", { count: exported.slide_count }));
    return;
  }
  const exported = await page.request<{ content: string; filename: string; mime_type: string }>("GET", deckUrl(page, open.id, "/export"));
  await downloadExport(page, seq, open, new Blob([exported.content], { type: exported.mime_type }), exported.filename, uiText.text("ppt.export.json-format"));
}

async function deleteDeck(page: PptPage, found: HTMLElement): Promise<void> {
  const { s } = page, seq = s.editorSeq, deck = s.selected;
  if (!deck) return;
  const discard = found.hasAttribute("data-stage-discard-new");
  let removed = false;
  const sameEditor = () => seq === s.editorSeq && s.selected?.id === deck.id;
  const same = () => sameEditor() && (!discard || page.el.bench.hasAttribute("data-stage-new"));
  const deleted = await page.ask(uiText.text("ppt.dialog.delete-confirm", { title: deckTitle(page.el.titleInput.value) }), uiText.text("ppt.action.delete"), async () => {
    if (same()) {
      clearTimeout(s.saveTimer);
      if (s.saveRun) await s.saveRun.catch(() => {});
    }
    if (!same()) {
      if (discard) throw new Error(uiText.text("ppt.error.discard-changed"));
      return;
    }
    try {
      await page.request("POST", deckUrl(page, deck.id, "/delete"), discard ? { discard_version: deck.version } : {});
    } catch (error) {
      if (discard && sameEditor() && (statusOf(error) === 409 || (error as Failure).code === "ppt.conflict"))
        page.el.bench.removeAttribute("data-stage-new");
      if (sameEditor() && page.unsaved() && !s.saveError) void page.save().catch(page.showSaveFailure);
      throw error;
    }
    removed = true;
  });
  if (!deleted || !removed) return;
  if (sameEditor()) page.closeEditor();
  await page.loadList().catch(page.listFailed);
}

/** A color chosen from the swatches: the deck is changed, saved later, and shown again. */
function pickColor(page: PptPage, swatch: HTMLElement): void {
  page.setColor(swatch.closest("[role=radiogroup]"), swatch.dataset.pptSwatch || "");
  page.queueSave();
  page.paintView(page.liveRecord());
}

/** Shows the deck with its current slide selection, strip and preview redrawn. */
function paintSlides(page: PptPage, record: Ppt, key: string, withStatus: boolean): void {
  const { s } = page;
  s.selected = record;
  s.slideKey = key;
  page.fillSlideFields(page.currentSlide());
  page.renderSlideList(record);
  page.paintView(record);
  page.showCurrentCard();
  if (withStatus) page.paintStatus(record);
}

function addSlide(page: PptPage): void {
  const { el } = page;
  const slides: Slide[] = [...page.slidesFromEditor(), { id: "s-" + crypto.randomUUID(), title: "", bullets: [], notes: "", order: page.open().slides.length + 1 }];
  paintSlides(page, { ...page.open(), slides }, slides.at(-1)!.id, true);
  page.land(el.slideList.lastElementChild);
  el.slideTitle.focus();
  page.queueSave();
}

/** Another slide chosen in the strip: the typed fields are kept in the deck, then the chosen slide's are filled in. */
function selectSlide(page: PptPage, row: HTMLElement): void {
  const previous = page.open();
  const live = page.liveRecord();
  const changed = JSON.stringify(live.slides) !== JSON.stringify(previous.slides)
    || (["title", "color_primary", "color_background", "color_text"] as const).some(field => live[field] !== previous[field]);
  paintSlides(page, live, row.dataset.slideId || "", false);
  if (changed) page.queueSave();
}

function moveSlide(page: PptPage, button: HTMLElement): void {
  const id = button.closest<HTMLElement>("[data-slide-id]")?.dataset.slideId;
  const slides = page.slidesFromEditor();
  const index = slides.findIndex((slide) => slide.id === id);
  const next = index + Number(button.dataset.slideMove);
  if (!id || index < 0 || next < 0 || next >= slides.length) return;
  const swap = slides[index]!;
  slides[index] = slides[next]!;
  slides[next] = swap;
  paintSlides(page, { ...page.open(), slides }, id, true);
  page.queueSave();
}

/** Undo of a removal: the slide as it was, at its place, also when the person has gone to another deck since. */
async function putSlideBack(page: PptPage, deckId: string, slide: Slide, before: readonly string[], wasShown: boolean): Promise<void> {
  if (page.s.selected?.id === deckId) {
    paintSlides(page, { ...page.open(), slides: withItemBack(page.slidesFromEditor(), slide, before) }, wasShown ? slide.id : page.s.slideKey, true);
    page.land(page.el.slideList.querySelector(`[data-slide-id="${CSS.escape(slide.id)}"]`));
    page.queueSave();
    return;
  }
  const { presentation } = await page.request<Reply>("GET", deckUrl(page, deckId)), edited = [slide.id];
  await page.request<Reply>("POST", deckUrl(page, deckId), { slides: itemsForSave(presentation.slides, withItemBack(presentation.slides, slide, before), new Set(edited)), read_version: presentation.version, edited });
  await page.loadList().catch(page.listFailed);
}

function removeSlide(page: PptPage, button: HTMLElement): void {
  const id = button.closest<HTMLElement>("[data-slide-id]")?.dataset.slideId;
  const all = page.slidesFromEditor(), slides = all.filter((slide) => slide.id !== id);
  if (!slides.length) { page.showNote(uiText.text("ppt.slide.keep-one"), true); return; }
  // The slide being written stays open; when it was that one, the one that took its place is.
  const at = all.findIndex((slide) => slide.id === id), removed = all[at];
  if (!removed) return;
  const deckId = page.open().id, before = all.slice(0, at).map(slide => slide.id), wasShown = id === page.s.slideKey;
  paintSlides(page, { ...page.open(), slides }, wasShown ? slides[Math.min(at, slides.length - 1)]!.id : page.s.slideKey, true);
  // The button pressed went with its slide: the focus goes to the slide being written.
  page.el.slideList.querySelector<HTMLElement>(".is-selected [data-slide-select]")?.focus({ preventScroll: true });
  page.queueSave();
  const message = uiText.text("ppt.slide.removed", { title: removed.title || uiText.text("ppt.slide.untitled") });
  page.host.showToast(toastText(message, () => uiText.text("ppt.slide.removed-short")), {
    undo: () => void putSlideBack(page, deckId, removed, before, wasShown).catch(page.showFailure),
  });
}

async function presentDeck(page: PptPage): Promise<void> {
  const { s } = page;
  await page.save();
  const deck = s.selected;
  if (!deck) return;
  await page.picturesReady(deck);
  if (s.selected?.id !== deck.id) return;
  const index = Math.max(0, page.open().slides.findIndex((slide) => slide.id === s.slideKey));
  page.present(page.liveRecord(), index);
}

/**
 * One thing a click can mean: how to find its control, and what to do. A command that writes or opens something runs in turn
 * (`page.work`); a `here` one only changes what is on the page and runs at once. An `open` one belongs to the deck it was pressed on:
 * when that deck has been left by its turn, it is dropped.
 */
interface Command {
  readonly selector: string;
  readonly when?: "here";
  readonly open: boolean;
  run(page: PptPage, found: HTMLElement): void | Promise<void>;
}

const always = (selector: string, run: Command["run"]): Command => ({ selector, open: false, run });
const withOpen = (selector: string, run: Command["run"]): Command => ({ selector, open: true, run });
const here = (selector: string, run: Command["run"]): Command => ({ selector, open: true, when: "here", run });

/** In the order they are looked for: the first control the click is inside (and that can be used now) is the command. */
const COMMANDS: readonly Command[] = [
  withOpen("[data-ppt-reload]", reloadDeck),
  here("[data-ppt-swatch]", pickColor),
  always("[data-ppt-more]", page => page.loadList(true)),
  always("[data-ppt-new]", createDeck),
  withOpen("[data-ppt-artifact]", finalize),
  always("[data-ppt-back]", backToList),
  here("[data-ppt-outline-open]", page => page.openOutline()),
  here("[data-ppt-image-pick]", openPicturePicker),
  here("[data-ppt-image-remove]", (page, found) => takeOff(page, "image", found)),
  here("[data-ppt-chart-pick]", openChartPicker),
  here("[data-ppt-chart-remove]", (page, found) => takeOff(page, "chart", found)),
  here("[data-ppt-chart-check]", page => page.checkCharts()),
  withOpen("[data-ppt-chart-refresh]", refreshChart),
  here("[data-ppt-add-slide]", addSlide),
  here("[data-slide-select]", (page, found) => selectSlide(page, found.closest<HTMLElement>("[data-slide-id]")!)),
  here("[data-slide-move]", moveSlide),
  here("[data-slide-remove]", removeSlide),
  withOpen("[data-ppt-present]", presentDeck),
  withOpen("[data-ppt-export]", exportDeck),
  withOpen("[data-ppt-delete]", deleteDeck),
];

/** Runs the command a click means: at once, or after the ones pressed before it. */
async function onClick(page: PptPage, event: Event): Promise<void> {
  const { s } = page;
  const target = event.target as Element;
  const button = target.closest("button");
  if (!button || button.closest("dialog") || button.disabled) return;
  const row = button.closest<HTMLElement>("[data-ppt-id]");
  const command = COMMANDS.find(({ selector, open }) => button.closest(selector) && (!open || s.selected));
  if (!row && !command) return;
  if (!s.selected) page.el.directoryError.hidden = true;
  // A pressed menu item has been answered: its menu closes and the focus goes back to the menu's own button.
  const menu = button.closest<HTMLDetailsElement>(".plugin-stage-more");
  if (menu?.open) { menu.open = false; menu.querySelector("summary")?.focus(); }
  try {
    if (row) return await chooseDeck(page, row.dataset.pptId ?? "");
    if (!command) return;
    const found = button.closest<HTMLElement>(command.selector)!, pressedOn = s.selected?.id;
    const run = async () => { if (!command.open || s.selected && s.selected.id === pressedOn) await command.run(page, found); };
    await (command.when === "here" ? run() : page.work.press(button, () => page.work.inTurn(run)));
  } catch (error) {
    if (!s.selected) {
      const id = row?.dataset.pptId;
      return directoryFailure(page, error, id ? () => chooseDeck(page, id) : button.matches("[data-ppt-more]") ? () => page.loadList(true) : undefined);
    }
    if ((error as Failure).code === "ppt.conflict") s.saveError = error;
    if (s.saveError === error) page.showSaveFailure(error);
    else page.showFailure(error, undefined, command?.run === finalize ? "pin" : undefined);
  }
}

/** The page's own controls: clicks, and typing in the deck's fields. */
export function installCommands(page: PptPage): void {
  const { el, s } = page;
  el.bench.addEventListener("click", (event) => void onClick(page, event));
  el.bench.addEventListener("input", (event) => {
    if (!(event.target as Element).closest(".ppt-workspace") || !s.selected) return;
    s.selected = page.liveRecord();
    page.paintView(s.selected);
    if ([el.slideTitle, el.slideBullets, el.slideNotes].includes(event.target as HTMLTextAreaElement)) page.syncSlideLabel();
    page.queueSave();
  });
}

/** Record selection and model controls have their own intent. Stored data changes arrive on the page's refresh port. */
export function installEvents(page: PptPage): void {
  const { host, s } = page;
  const { signal } = host.scope;
  if (host.onRefresh) host.scope.own(host.onRefresh(event => page.refresh(event)));
  page.el.bench.addEventListener("molis-work:select-item", event => {
    const detail = (event as CustomEvent<{ itemId?: string | null; intent?: string; quiet?: boolean }>).detail;
    if (detail?.itemId === undefined) return;
    page.work.unchoose();
    const id = detail.itemId;
    if (id === null) {
      if ("directory" in detail) void page.work.inTurn(() => backToList(page)).catch(error => page.showFailure(error));
      else if (s.selected && !page.unsaved() && !s.saveRun) page.closeEditor();
      return;
    }
    if (typeof id !== "string" || !id || s.selected?.id === id) return;
    // A deck the list shows is the platform's row selection, as a click on it. Once the list has read its page, a deck beyond it
    // is opened here.
    const row = () => page.el.list.querySelector(`[data-ppt-id="${CSS.escape(id)}"]`);
    if (row()) return;
    void page.work.choose(async chosen => {
      const current = AbortSignal.any([signal, chosen]);
      await s.directory.read(async () => {});
      if (!current.aborted && !row() && s.selected?.id !== id) await openDeck(page, id, current);
    }).catch((error: unknown) => {
      if (!signal.aborted && (!(detail.quiet || detail.intent === "restore") || statusOf(error) !== 404)) directoryFailure(page, error, () => chooseDeck(page, id));
    });
  }, { signal });
  // Before the bar moves this deck, store what has been typed. A failed save cancels the move.
  window.addEventListener("molis:placement-flush", event => {
    const detail = (event as CustomEvent<{ mode?: string; object?: { kind?: string; id?: string }; settle?: Promise<unknown>[] }>).detail;
    if (detail?.mode === "move" && detail.object?.kind === PPT_SUBJECT_KIND && s.selected?.id === detail.object.id) detail.settle?.push(page.save());
  }, { signal });
  document.addEventListener("molis-work:model-ready", () => {
    void host.actionAvailability({ capability_id: "ppt.outline_ai" }).then(ai => {
      if (signal.aborted) return;
      s.aiAvailable = ai.available;
      s.aiUnavailableReason = ai.available ? "" : (ai.text_key ? tryUiText(ai.text_key, ai.text_args) : undefined) ?? uiText.text("ppt.outline.no-model");
      page.paintOutlineModes();
    }).catch((error: unknown) => { if (!signal.aborted) page.showFailure(error); });
  }, { signal });
  window.addEventListener("beforeunload", (event) => {
    if (s.selected && page.unsaved()) {
      event.preventDefault();
      event.returnValue = "";
    }
  }, { signal });
}
