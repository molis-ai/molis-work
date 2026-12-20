import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { itemsAfterSave, itemsForSave } from "@molis-ai/molis-work-plugin-sdk/merge";
import { saveOnDraftFlush } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { followSave } from "@molis-ai/molis-work-plugin-sdk/page-work";
import type { Draft, Ppt, PptPage, Slide } from "./types.js";

const uiText = globalThis.t;
const DECK_FIELDS = ["title", "description", "color_primary", "color_background", "color_text"] as const;
const content = (slide: Slide) => JSON.stringify([slide.title, slide.bullets, slide.notes, slide.copy_of ?? null]);
const sameSlide = (a: Slide, b: Slide) => content(a) === content(b);

/** The slides on the page that differ from the ones in `before`: the person's edits since then (new ones included). */
const editedSlides = (before: readonly Slide[], after: readonly Slide[]) => {
  const was = new Map(before.map(slide => [slide.id, content(slide)]));
  return after.filter(slide => was.get(slide.id) !== content(slide)).map(slide => slide.id);
};

/**
 * The deck a save leaves on the page: the Host's, with what the person typed while it was in flight drawn over it. A slide or field
 * the person changed after sending stays theirs; one they removed meanwhile stays removed; the rest is the Host's.
 */
const afterSave = (read: Ppt, sent: Draft, now: Ppt, saved: Ppt): Ppt => {
  // The Host keeps titles without their outer spaces; the space just typed before the next word stays in the field.
  const mine = new Map(sent.slides.map(slide => [slide.id, slide]));
  const kept = saved.slides.map(slide => {
    const was = mine.get(slide.id);
    return was && sameSlide(slide, { ...was, title: was.title.trim() }) ? { ...slide, title: was.title } : slide;
  });
  const slides = itemsAfterSave(sent.slides, {
    server: kept, body: now.slides, readVersion: read.version,
    edited: new Set(editedSlides(sent.slides, now.slides)), same: sameSlide, bothChanged: "mine",
  }).map((slide, index) => ({ ...slide, order: index + 1 }));
  const fields = Object.fromEntries(DECK_FIELDS.map(field => [field, now[field] !== sent[field] ? now[field] : saved[field]]));
  return { ...saved, ...fields, ...(saved.title === sent.title.trim() ? { title: now.title } : {}), slides };
};

/** The open deck: opening and closing the editor, and saving what has been typed. */
export function installEditor(page: PptPage): void {
  const { el, s } = page;
  page.host.scope.own(() => { clearTimeout(s.saveTimer); s.autosave?.dispose(); });

  page.unsaved = () => Boolean(s.saveError || s.editRev > s.savedRev);

  /** The save line of the deck now open. 「重试」 on it sends the same edits again. */
  const watchSave = () => {
    s.autosave?.dispose();
    s.autosave = followSave(el.statusEl, {
      words: { unsaved: uiText.text("ppt.save.unsaved"), saving: uiText.text("ppt.save.saving"), saved: uiText.text("ppt.save.saved"),
        failed: uiText.text("ppt.save.failed"), retry: uiText.text("ppt.save.retry") },
      save: () => store(),
      retry: () => {
        s.saveError = null;
        void page.save().catch(page.showSaveFailure);
      },
    });
  };

  page.fillEditor = (record) => {
    clearTimeout(s.saveTimer);
    s.editRev = s.savedRev = 0;
    s.saveError = null;
    s.saveRun = null;
    s.removedId = null;
    s.editorSeq += 1;
    page.showNote("", false);
    s.selected = s.read = record;
    if (!record.slides.some((slide) => slide.id === s.slideKey)) s.slideKey = record.slides[0]?.id || "";
    el.bench.setAttribute("data-expanded", "true");
    el.workspace.hidden = false;
    watchSave();
    el.titleEl.textContent = record.title || uiText.text("ppt.deck.untitled");
    page.paintStatus(record);
    el.titleInput.value = record.title;
    el.descriptionInput.value = record.description || "";
    window.molisFit?.(el.descriptionInput);
    page.setColor(el.colorPrimary, record.color_primary);
    page.setColor(el.colorBackground, record.color_background);
    page.setColor(el.colorText, record.color_text);
    page.fillSlideFields(page.currentSlide());
    page.renderSlideList(record);
    page.paintView(record);
    page.showCurrentCard();
    page.markSelected(record.id);
    page.publishContext();
  };

  page.closeEditor = () => {
    clearTimeout(s.saveTimer);
    s.editRev = s.savedRev = 0;
    s.saveError = null;
    s.saveRun = null;
    s.removedId = null;
    s.editorSeq += 1;
    page.showNote("", false);
    s.selected = s.read = null;
    s.autosave?.dispose();
    s.autosave = null;
    s.slideKey = "";
    el.workspace.querySelector("[data-ppt-kept]")?.toggleAttribute("data-draft-kept", true);
    el.bench.setAttribute("data-expanded", "false");
    el.workspace.hidden = true;
    page.markSelected("");
    page.publishContext();
  };

  // Preserve edits made while the previous request was in flight.
  const drain = async (): Promise<Ppt | null> => {
    if (s.saveError) throw s.saveError;
    const seq = s.editorSeq;
    while (s.selected && s.savedRev < s.editRev) {
      if (seq !== s.editorSeq) return null;
      const savingId = s.selected.id;
      const revision = s.editRev;
      const draft = page.draftFromDom(), read = s.read ?? s.selected;
      try {
        // Sent with the version this page read and the slides changed since: what another writer added or changed meanwhile stays.
        // A deck field goes only when the person changed it, so a page that read earlier does not put back what another writer changed.
        const changed = Object.fromEntries(DECK_FIELDS.filter(field => draft[field] !== read[field]).map(field => [field, draft[field]]));
        const edited = editedSlides(read.slides, draft.slides);
        const slides = itemsForSave(read.slides, draft.slides, new Set(edited));
        const payload = await page.request<{ presentation: Ppt }>("POST", `${page.api}/${encodeURIComponent(savingId)}`,
          { ...changed, slides, read_version: read.version, edited });
        if (seq !== s.editorSeq || s.selected?.id !== savingId) return null;
        s.savedRev = revision;
        s.read = payload.presentation;
        if (s.removedId === savingId) {
          if (s.savedRev === s.editRev) return null;
          continue;
        }
        const before = page.liveRecord(), next = afterSave(read, draft, before, payload.presentation);
        // What the save kept from elsewhere reaches the fields the person is not typing in.
        if (next.title !== before.title) el.titleInput.value = next.title;
        if (next.description !== before.description) { el.descriptionInput.value = next.description; window.molisFit?.(el.descriptionInput); }
        page.setColor(el.colorPrimary, next.color_primary);
        page.setColor(el.colorBackground, next.color_background);
        page.setColor(el.colorText, next.color_text);
        // The slide in the fields is redrawn when the save brought another writer's version of it, or it is gone.
        const shown = next.slides.find(slide => slide.id === s.slideKey), typed = before.slides.find(slide => slide.id === s.slideKey);
        s.selected = next;
        if (!shown || !typed || !sameSlide(shown, typed)) page.fillSlideFields(shown ?? next.slides[0]);
        page.remember(next, false);
        const listed = (deck: Ppt) => JSON.stringify(deck.slides.map(slide => [slide.id, slide.title, slide.copy_of ?? null]));
        if (listed(next) !== listed(before)) page.renderSlideList(next);
        if (s.saveNote) page.showNote("", false);
      } catch (error) {
        if (!isAbort(error) && seq === s.editorSeq && s.selected?.id === savingId) s.saveError = error;
        throw error;
      }
    }
    return seq === s.editorSeq ? s.selected : null;
  };

  /** One save at a time: a press that needs the deck stored waits for the one already going out. */
  const store = () => {
    clearTimeout(s.saveTimer);
    if (s.saveRun) return s.saveRun;
    const run = drain().finally(() => {
      if (s.saveRun === run) s.saveRun = null;
      if (s.selected) page.paintStatus(s.selected);
    });
    s.saveRun = run;
    return run;
  };

  page.save = () => {
    const waiting = page.unsaved();
    const run = store();
    // The save line follows this same save; with nothing to store it stays silent.
    if (waiting) void s.autosave?.flush();
    return run;
  };

  page.queueSave = () => {
    const seq = s.editorSeq;
    // Any fresh edit clears a previous save failure (413, transient network error, conflict) so the editor never deadlocks.
    if (s.saveError) s.saveError = null;
    s.editRev += 1;
    s.autosave?.markDirty();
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
