import { createElement, svgIcon } from "@molis-ai/molis-work-plugin-sdk/browser";
import { SLIDE_STYLES } from "../slide-styles.js";
import { deckTitle, type Ppt, type PptPage, type Slide } from "./page.js";
import { drawVisuals } from "./visuals.js";

const uiText = globalThis.t;

const iconButton = (label: string, iconName: string, dataset: Record<string, string>): HTMLButtonElement => {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "mw-btn mw-btn--ghost mw-btn--icon-only";
  Object.assign(button.dataset, dataset);
  button.setAttribute("aria-label", label);
  button.innerHTML = svgIcon(iconName);
  return button;
};

const bulletList = (items: readonly string[]): HTMLUListElement => {
  const list = document.createElement("ul");
  for (const text of items) {
    const li = document.createElement("li");
    li.textContent = text;
    list.append(li);
  }
  return list;
};

/** The deck's pieces on screen: colors, the slide being edited, the slide strip and the preview, and the deck they add up to. */
export function installSlides(page: PptPage): void {
  const { el, s } = page;

  page.currentSlide = () => (s.selected?.slides || []).find((slide) => slide.id === s.slideKey) || s.selected?.slides?.[0];

  page.slidesFromEditor = () => {
    const slides: Slide[] = [...(s.selected?.slides || [])];
    const index = slides.findIndex((slide) => slide.id === s.slideKey);
    if (index < 0) return slides;
    const { copy_of: copyOf, ...stored } = slides[index]!;
    const alt = el.visualsEl.querySelector<HTMLInputElement>("[data-ppt-image-alt]")?.value, chartTitle = el.visualsEl.querySelector<HTMLInputElement>("[data-ppt-chart-title]")?.value;
    const edited = {
      ...stored,
      ...(stored.image && alt !== undefined ? { image: { ...stored.image, alt } } : {}),
      ...(stored.chart && chartTitle !== undefined ? { chart: { ...stored.chart, title: chartTitle } } : {}),
      title: el.slideTitle.value === stored.title.replace(/[\r\n]/gu, "") ? stored.title : el.slideTitle.value,
      bullets: el.slideBullets.value === stored.bullets.join("\n").replace(/\r\n?/gu, "\n") ? stored.bullets : el.slideBullets.value.split("\n").map((line) => line.trim()).filter(Boolean),
      notes: el.slideNotes.value === stored.notes.replace(/\r\n?/gu, "\n") ? stored.notes : el.slideNotes.value,
      order: index + 1,
    };
    // A copy a save kept stays marked until the person edits it: then it is their slide.
    const untouched = edited.title === stored.title && edited.notes === stored.notes && JSON.stringify([edited.bullets, edited.image, edited.chart]) === JSON.stringify([stored.bullets, stored.image, stored.chart]);
    slides[index] = untouched && copyOf ? { ...edited, copy_of: copyOf } : edited;
    return slides;
  };

  page.setColor = (root, value) => {
    if (!(root instanceof HTMLElement)) return;
    // Held as the store keeps it (lower case), so comparing it with what was read tells a real change from a swatch's spelling.
    const hex = value.toLowerCase();
    root.dataset.value = hex;
    el.workspace.querySelectorAll<HTMLElement>("[data-ppt-theme]").forEach(button => {
      const { pptTheme, ground, ink } = button.dataset;
      button.setAttribute("aria-pressed", String(pptTheme === el.colorPrimary.dataset.value
        && ground === el.colorBackground.dataset.value && ink === el.colorText.dataset.value));
    });
    root.querySelectorAll<HTMLElement>("[data-ppt-swatch]").forEach((button) => {
      button.setAttribute("aria-checked", String(button.dataset.pptSwatch?.toLowerCase() === hex));
    });
  };

  page.liveRecord = () => {
    const open = page.open();
    return {
      ...open,
      title: el.titleInput.value,
      description: el.descriptionInput.value === open.description.replace(/\r\n?/gu, "\n") ? open.description : el.descriptionInput.value,
      color_primary: el.colorPrimary.dataset.value || "",
      color_background: el.colorBackground.dataset.value || "",
      color_text: el.colorText.dataset.value || "",
      slides: page.slidesFromEditor(),
    };
  };

  page.paintView = (record) => {
    const at = record.slides.findIndex(slide => slide.id === s.slideKey);
    const slide = record.slides[at];
    if (!slide) return;
    const preview = el.previewEl;
    const surface = preview.querySelector<HTMLElement>("[data-ppt-surface]")!;
    const card = slideNode(page, record, slide, at, "ppt-card is-current");
    const heading = card.querySelector("h2")!;
    if (!heading.textContent) { heading.classList.add("is-placeholder"); heading.textContent = uiText.text("ppt.slide.add-title"); }
    if (!card.querySelector("ul, p")) card.append(createElement("p", "is-placeholder", uiText.text("ppt.slide.add-points")));
    const hasWords = slide.bullets.length > 0 || (at === 0 && !!record.description);
    preview.classList.toggle("has-visual", !!(slide.image || slide.chart));
    preview.classList.toggle("has-words", hasWords);
    preview.style.setProperty("--ppt-bg", record.color_background);
    preview.style.setProperty("--ppt-ink", record.color_text);
    preview.style.setProperty("--ppt-accent", record.color_primary);
    surface.replaceChildren(card);
    // The input nodes stay mounted. Only the current thumbnail changes while typing.
    const thumb = el.slideList.querySelector(".is-selected .ppt-thumb");
    if (thumb) thumb.replaceWith(slideNode(page, record, slide, at, "ppt-thumb"));
    const menu = el.workspace.querySelector<HTMLElement>(".ppt-page-menu")!;
    menu.querySelector("[data-ppt-current-number]")!.textContent = uiText.text("ppt.slide.number", { number: at + 1 });
    menu.querySelector<HTMLButtonElement>('[data-slide-move="-1"]')!.disabled = at === 0;
    menu.querySelector<HTMLButtonElement>('[data-slide-move="1"]')!.disabled = at + 1 === record.slides.length;
    menu.querySelector<HTMLButtonElement>("[data-slide-remove]")!.disabled = record.slides.length < 2;
    el.titleEl.textContent = deckTitle(record.title);
    el.titleInput.title = deckTitle(record.title);
    el.slideTitle.placeholder = (at === 0 && record.title) || uiText.text("ppt.slide.add-title");
    el.slideBullets.placeholder = (at === 0 && record.description) || uiText.text("ppt.slide.bullets-placeholder");
    requestAnimationFrame(() => { if (card.isConnected) checkFit(preview); });
  };

  page.showCurrentCard = () => {
    const row = el.slideList.querySelector<HTMLElement>(".is-selected");
    if (row) row.scrollIntoView({ block: "nearest", inline: "nearest" });
  };

  page.renderSlideList = (record: Ppt) => {
    const held = document.activeElement?.closest<HTMLElement>("[data-slide-id]");
    const strip = document.createDocumentFragment();
    record.slides.forEach((slide, index) => {
      const active = slide.id === s.slideKey;
      const row = createElement("div", "ppt-slide-row" + (active ? " is-selected" : ""));
      row.dataset.slideId = slide.id;
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.slideSelect = "true";
      if (active) button.setAttribute("aria-current", "page");
      const title = slide.title || (index === 0 && record.title) || uiText.text("ppt.slide.untitled");
      button.title = title;
      const thumb = slideNode(page, record, slide, index, "ppt-thumb");
      button.append(createElement("span", "ppt-slide-index", String(index + 1)), thumb, createElement("span", "ppt-slide-title", title));
      if (slide.copy_of) button.append(createElement("span", "ppt-slide-copy", uiText.text("ppt.slide.copy-of")));
      if (slide.chart && s.chartStates.get(slide.id) === "changed") button.append(createElement("span", "ppt-slide-fresh", uiText.text("ppt.slide.chart-changed")));
      row.append(button);
      if (record.slides.length > 1) row.append(iconButton(uiText.text("ppt.slide.remove"), "x", { slideRemove: "true" }));
      strip.append(row);
    });
    el.slideList.replaceChildren(strip);
    if (held) el.slideList.querySelector<HTMLElement>(`[data-slide-id="${CSS.escape(held.dataset.slideId ?? "")}"] [data-slide-select]`)?.focus({ preventScroll: true });
  };

  page.syncSlideLabel = () => {
    const button = el.slideList.querySelector<HTMLButtonElement>(`[data-slide-id="${CSS.escape(s.slideKey)}"] [data-slide-select]`);
    if (!button) return;
    const index = (s.selected?.slides || []).findIndex((slide) => slide.id === s.slideKey);
    const indexMark = button.querySelector(".ppt-slide-index");
    const label = button.querySelector(".ppt-slide-title");
    if (indexMark) indexMark.textContent = String(index + 1);
    if (label) {
      label.textContent = el.slideTitle.value.trim() || (index === 0 && el.titleInput.value.trim()) || uiText.text("ppt.slide.untitled");
      button.title = label.textContent;
    }
    if (!page.currentSlide()?.copy_of) button.querySelector(".ppt-slide-copy")?.remove();
  };

  page.fillSlideFields = (slide) => {
    s.slideKey = slide?.id || "";
    el.slideTitle.value = slide?.title || "";
    el.slideBullets.value = (slide?.bullets || []).join("\n");
    el.slideNotes.value = slide?.notes || "";
    window.molisFit?.(el.slideNotes);
    page.paintVisuals(slide);
  };
}

function checkFit(preview: HTMLElement): void {
  const note = preview.parentElement?.querySelector<HTMLElement>("[data-ppt-overflow]");
  if (note) note.hidden = ![...preview.querySelectorAll<HTMLElement>(".ppt-card > :is(h2, p, ul)")].some(node =>
    node.clientHeight && (node.scrollHeight > node.clientHeight + 1 || node.scrollWidth > node.clientWidth + 1));
}

/** The same words and pictures, at thumbnail, editing, presenting and printing sizes. */
export function slideNode(page: PptPage, record: Ppt, slide: Slide, index: number, kind = "ppt-present-slide"): HTMLElement {
  const card = document.createElement("article");
  card.className = kind;
  if (kind === "ppt-thumb") card.setAttribute("aria-hidden", "true");
  card.style.background = record.color_background;
  card.style.color = record.color_text;
  card.style.setProperty("--ppt-accent", record.color_primary);
  const heading = document.createElement("h2");
  heading.textContent = slide.title || (index === 0 ? record.title : "");
  card.append(heading);
  const words = slide.bullets.length ? bulletList(slide.bullets) : index === 0 && record.description ? createElement("p", "", record.description) : null;
  if (words) card.append(words);
  drawVisuals(page, record, slide, card, words);
  if (kind.includes("ppt-card") && slide.image) {
    const image = card.querySelector<HTMLImageElement>(".ppt-picture")!;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "ppt-placed ppt-inspect-image";
    button.dataset.pptInspectImage = "";
    button.style.cssText = image.style.cssText;
    button.setAttribute("aria-label", uiText.text("ppt.image.alt"));
    image.classList.remove("ppt-placed");
    image.removeAttribute("style");
    image.replaceWith(button);
    button.append(image);
  }
  return card;
}

const PRINT_PAGE = `<!doctype html><html><head><meta charset="utf-8"><title></title><style>
  @page { size: A4 landscape; margin: 0; }
  body { margin: 0; print-color-adjust: exact; -webkit-print-color-adjust: exact; }
  ${SLIDE_STYLES}
  .ppt-present-slide { width: 100vw; top: calc((100vh - 56.25vw) / 2); break-after: page; }
  .ppt-present-slide:last-child { break-after: auto; }
</style></head><body></body></html>`;

/** Full-screen presenting on this computer, and every slide on its own landscape page for the browser's print dialog. */
export function installPresent(page: PptPage): void {
  const { s } = page;
  const observer = new ResizeObserver(() => checkFit(page.el.previewEl));
  observer.observe(page.el.previewEl);
  page.host.scope.own(() => observer.disconnect());

  /** Arrows or click to move, N for speaker notes, Esc to leave. */
  page.present = (record, start) => {
    const slides = record.slides || [];
    if (!slides.length || !page.host.scope.visible) return;
    let index = Math.max(0, Math.min(slides.length - 1, start));
    let notes = false;
    const stage = document.createElement("div");
    stage.className = "ppt-present";
    stage.tabIndex = -1;
    // Where the screen is not 16:9, what is left around the slide is the slide's own ground.
    stage.style.background = record.color_background;
    stage.setAttribute("role", "dialog");
    const frame = document.createElement("div");
    frame.className = "ppt-present-frame";
    const notesEl = document.createElement("aside");
    notesEl.className = "ppt-present-notes";
    const bar = document.createElement("div");
    bar.className = "ppt-present-bar";
    bar.title = uiText.text("ppt.present.bar");
    const prev = iconButton(uiText.text("ppt.present.prev"), "chevron-left", {});
    const next = iconButton(uiText.text("ppt.present.next"), "chevron-right", {});
    const exit = iconButton(uiText.text("ppt.present.exit"), "x", {});
    const count = createElement("span", "mw-num", "");
    bar.append(prev, count, next, exit);
    stage.append(frame, notesEl, bar);
    // The slide's canvas is 960×540; the stage scales it to the largest size the screen holds.
    const fit = () => stage.style.setProperty("--present-scale", String(Math.min(window.innerWidth / 960, window.innerHeight / 540)));
    fit();
    window.addEventListener("resize", fit);
    const draw = () => {
      const slide = slides[index]!;
      stage.setAttribute("aria-label", uiText.text("ppt.present.stage-label", { title: deckTitle(record.title) }));
      frame.replaceChildren(slideNode(page, record, slide, index));
      const text = slide.notes || "";
      notesEl.hidden = !notes || !text;
      notesEl.textContent = text;
      count.textContent = (index + 1) + " / " + slides.length;
      prev.disabled = index === 0;
      next.disabled = index === slides.length - 1;
    };
    let releaseVisibility: (() => void) | undefined;
    let showing = true;
    const leave = () => {
      if (!showing) return;
      showing = false;
      if (document.fullscreenElement === stage) document.exitFullscreen().catch(() => {});
      stage.remove();
      releaseVisibility?.();
      document.removeEventListener("keydown", key, true);
      window.removeEventListener("resize", fit);
      if (!page.host.scope.alive) return;
      s.slideKey = slides[index]!.id;
      if (s.selected && s.selected.id === record.id) {
        page.renderSlideList(s.selected);
        page.fillSlideFields(page.currentSlide());
        page.paintView(page.liveRecord());
        page.showCurrentCard();
        page.el.workspace.querySelector<HTMLElement>("[data-ppt-present]")?.focus({ preventScroll: true });
      }
    };
    function key(event: KeyboardEvent): void {
      if ((event.key === " " || event.key === "Enter") && event.target instanceof HTMLButtonElement) return;
      if (["ArrowRight", "ArrowDown", "PageDown", " ", "Enter"].includes(event.key)) index = Math.min(slides.length - 1, index + 1);
      else if (["ArrowLeft", "ArrowUp", "PageUp", "Backspace"].includes(event.key)) index = Math.max(0, index - 1);
      else if (event.key === "Home") index = 0;
      else if (event.key === "End") index = slides.length - 1;
      else if (event.key === "n" || event.key === "N") notes = !notes;
      else if (event.key === "Escape") { event.preventDefault(); leave(); return; }
      else return;
      event.preventDefault();
      draw();
    }
    prev.onclick = () => { index = Math.max(0, index - 1); draw(); };
    next.onclick = () => { index = Math.min(slides.length - 1, index + 1); draw(); };
    exit.onclick = leave;
    stage.addEventListener("click", (event) => {
      if ((event.target as Element).closest(".ppt-present-notes, .ppt-present-bar")) return;
      index = Math.min(slides.length - 1, index + 1);
      draw();
    });
    stage.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement && stage.isConnected) leave(); });
    document.addEventListener("keydown", key, true);
    draw();
    document.body.append(stage);
    releaseVisibility = page.host.scope.whenVisible(() => leave);
    stage.focus();
    stage.requestFullscreen?.().catch(() => {});
  };

  /** Every slide on its own landscape page, for the browser's print dialog (“存储为 PDF”). */
  page.printDeck = async (record) => {
    const doc = document.implementation.createHTMLDocument();
    doc.open();
    doc.write(PRINT_PAGE);
    doc.close();
    doc.documentElement.lang = document.documentElement.lang || "en";
    if (document.documentElement.dir) doc.documentElement.dir = document.documentElement.dir;
    doc.title = deckTitle(record.title);
    (record.slides || []).forEach((slide, index) => doc.body.append(doc.importNode(slideNode(page, record, slide, index), true)));
    if (!await page.host.printDocument(doc.documentElement.outerHTML)) return;
    page.placed({ verb: "printed", title: deckTitle(record.title) });
  };
}
