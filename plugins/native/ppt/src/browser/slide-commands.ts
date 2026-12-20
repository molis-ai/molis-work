import type { PptPage, Slide } from "./types.js";

const uiText = globalThis.t;

/** A color chosen from the swatches: the deck is changed, saved later, and shown again. */
export function pickColor(page: PptPage, swatch: HTMLElement): void {
  page.setColor(swatch.closest("[role=radiogroup]"), swatch.dataset.pptSwatch || "");
  page.queueSave();
  page.paintView(page.liveRecord());
}

/** Shows the deck with its slides replaced, the strip and the preview drawn again. */
function showSlides(page: PptPage, slides: Slide[], key: string): void {
  const { s } = page;
  s.selected = { ...page.open(), slides };
  s.slideKey = key;
  page.fillSlideFields(page.currentSlide());
  page.renderSlideList(s.selected);
  page.paintView(s.selected);
  page.showCurrentCard();
  page.paintStatus(s.selected);
}

export function addSlide(page: PptPage): void {
  const { el } = page;
  const slides: Slide[] = [...page.slidesFromEditor(), { id: "s-" + crypto.randomUUID(), title: "", bullets: [], notes: "", order: page.open().slides.length + 1 }];
  showSlides(page, slides, slides.at(-1)!.id);
  page.land(el.slideList.lastElementChild);
  el.slideTitle.focus();
  page.queueSave();
}

/** Another slide chosen in the strip: the typed fields are kept in the deck, then the chosen slide's are filled in. */
export function selectSlide(page: PptPage, row: HTMLElement): void {
  const { s } = page;
  const previous = page.open();
  const live = page.liveRecord();
  const changed = JSON.stringify(live.slides) !== JSON.stringify(previous.slides)
    || live.title !== previous.title
    || live.color_primary !== previous.color_primary
    || live.color_background !== previous.color_background
    || live.color_text !== previous.color_text;
  s.selected = live;
  s.slideKey = row.dataset.slideId || "";
  page.fillSlideFields(page.currentSlide());
  page.renderSlideList(s.selected);
  page.paintView(s.selected);
  page.showCurrentCard();
  if (changed) page.queueSave();
}

export function moveSlide(page: PptPage, button: HTMLElement): void {
  const id = button.closest<HTMLElement>("[data-slide-id]")?.dataset.slideId;
  const slides = page.slidesFromEditor();
  const index = slides.findIndex((slide) => slide.id === id);
  const next = index + Number(button.dataset.slideMove);
  if (!id || index < 0 || next < 0 || next >= slides.length) return;
  const swap = slides[index]!;
  slides[index] = slides[next]!;
  slides[next] = swap;
  showSlides(page, slides, id);
  page.queueSave();
}

export function removeSlide(page: PptPage, button: HTMLElement): void {
  const id = button.closest<HTMLElement>("[data-slide-id]")?.dataset.slideId;
  const all = page.slidesFromEditor(), slides = all.filter((slide) => slide.id !== id);
  if (!slides.length) { page.showNote(uiText.text("ppt.slide.keep-one"), true); return; }
  // The slide being written stays open; when it was that one, the one that took its place is.
  const at = all.findIndex((slide) => slide.id === id);
  showSlides(page, slides, id === page.s.slideKey ? slides[Math.min(at, slides.length - 1)]!.id : page.s.slideKey);
  // The button pressed went with its slide: the focus goes to the slide being written.
  page.el.slideList.querySelector<HTMLElement>(".is-selected [data-slide-select]")?.focus({ preventScroll: true });
  page.queueSave();
}

export async function presentDeck(page: PptPage): Promise<void> {
  const { s } = page;
  await page.save();
  const index = Math.max(0, (page.open().slides || []).findIndex((slide) => slide.id === s.slideKey));
  page.present(page.liveRecord(), index);
}
