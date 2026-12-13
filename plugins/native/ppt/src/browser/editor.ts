import { messageOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { itemsForSave, mergeUnseenItems } from "@molis-ai/molis-work-plugin-sdk/merge";
import { saveOnDraftFlush } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import type { Draft, Failure, Ppt, PptPage, Slide } from "./types.js";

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
  const sentIds = new Set(sent.slides.map(slide => slide.id)), nowIds = new Set(now.slides.map(slide => slide.id));
  const slides = mergeUnseenItems({
    server: saved.slides.filter(slide => !sentIds.has(slide.id) || nowIds.has(slide.id)), body: now.slides, readVersion: read.version,
    edited: new Set(editedSlides(sent.slides, now.slides)), same: sameSlide, bothChanged: "mine",
  }).items.map((slide, index) => ({ ...slide, order: index + 1 }));
  const fields = Object.fromEntries(DECK_FIELDS.map(field => [field, now[field] !== sent[field] ? now[field] : saved[field]]));
  return { ...saved, ...fields, slides };
};

/** The open deck: opening and closing the editor, and saving what has been typed. */
export function installEditor(page: PptPage): void {
  const { el, s } = page;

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
    const opening = el.workspace.hidden;
    el.bench.setAttribute("data-expanded", "true");
    el.workspace.hidden = false;
    if (opening) page.arrive(el.workspace);
    el.titleEl.textContent = record.title;
    page.paintStatus(record);
    el.titleInput.value = record.title;
    el.descriptionInput.value = record.description || "";
    page.setColor(el.colorPrimary, record.color_primary);
    page.setColor(el.colorBackground, record.color_background);
    page.setColor(el.colorText, record.color_text);
    page.fillSlideFields(page.currentSlide());
    page.renderSlideList(record);
    page.paintView(record);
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
    s.slideKey = "";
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
        if (next.description !== before.description) el.descriptionInput.value = next.description;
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
        page.showNote("", false);
      } catch (error) {
        if (seq === s.editorSeq && s.selected?.id === savingId) s.saveError = error;
        throw error;
      }
    }
    return seq === s.editorSeq ? s.selected : null;
  };

  page.save = () => {
    clearTimeout(s.saveTimer);
    if (s.saveRun) return s.saveRun;
    const run = drain().finally(() => {
      if (s.saveRun === run) s.saveRun = null;
      if (s.selected) page.paintStatus(s.selected);
    });
    s.saveRun = run;
    if (s.selected) page.paintStatus(s.selected);
    return run;
  };

  page.queueSave = () => {
    const seq = s.editorSeq;
    const code = (s.saveError as Failure | null)?.code;
    if (code === "ppt.invalid" || code === "actions.input_invalid") s.saveError = null;
    s.editRev += 1;
    if (s.selected) page.paintStatus(s.selected);
    clearTimeout(s.saveTimer);
    if (!s.saveError) s.saveTimer = setTimeout(() => {
      if (seq !== s.editorSeq) return;
      void page.save().catch((error: unknown) => {
        if (seq === s.editorSeq) page.showNote(messageOf(error) || uiText.text("ppt.save.failed"), true);
      });
    }, 400);
  };
  // The deck's fields save after a pause: a reload (a language switch) saves them now, and waits for it.
  saveOnDraftFlush(document, () => s.selected ? page.save() : null, page.host.scope.signal);
}
