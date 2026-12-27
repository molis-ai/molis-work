import { createElement, svgIcon } from "@molis-ai/molis-work-plugin-sdk/browser";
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
    el.previewEl.replaceChildren();
    (record.slides || []).forEach((slide, index) => {
      const card = document.createElement("article");
      card.className = "ppt-card" + (slide.id === s.slideKey ? " is-current" : "");
      card.style.background = record.color_background;
      card.style.color = record.color_text;
      card.style.borderColor = record.color_primary;
      const kicker = document.createElement("small");
      kicker.textContent = String(index + 1);
      kicker.style.color = record.color_primary;
      const heading = document.createElement("h2");
      heading.textContent = slide.title || uiText.text("ppt.slide.untitled");
      // With something to see, the first slide's description stands beside it here as it does on stage.
      const words = slide.bullets.length ? bulletList(slide.bullets) : index === 0 && record.description && (slide.image || slide.chart) ? createElement("p", "", record.description) : null;
      card.append(kicker, heading, ...(words ? [words] : slide.image || slide.chart ? [] : [createElement("p", "ppt-card-empty", uiText.text("ppt.slide.no-bullets"))]));
      drawVisuals(page, record, slide, card, words);
      const item = document.createElement("div");
      item.className = "ppt-preview-item";
      item.append(card);
      if (slide.notes) item.append(createElement("p", "ppt-card-notes", slide.notes));
      el.previewEl.append(item);
    });
  };

  page.showCurrentCard = () => {
    const { previewEl } = el;
    const card = previewEl.querySelector<HTMLElement>(".ppt-card.is-current")?.parentElement;
    if (card && previewEl.scrollHeight > previewEl.clientHeight) previewEl.scrollTop = card.offsetTop - 4;
  };

  page.renderSlideList = (record: Ppt) => {
    // The rows are drawn again, so the control in use gets its focus back: the same one, on the same slide.
    const held = document.activeElement?.closest<HTMLElement>("[data-ppt-slide-list] button");
    const again = held && `[data-slide-id="${CSS.escape(held.closest<HTMLElement>("[data-slide-id]")?.dataset.slideId ?? "")}"] ${held.dataset.slideMove ? `[data-slide-move="${held.dataset.slideMove}"]` : "[data-slide-select]"}`;
    el.slideList.replaceChildren();
    (record.slides || []).forEach((slide, index) => {
      const row = document.createElement("div");
      row.className = "ppt-slide-row" + (slide.id === s.slideKey ? " is-selected" : "");
      row.dataset.slideId = slide.id;
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.slideSelect = "true";
      button.append(createElement("span", "ppt-slide-index", String(index + 1)), createElement("span", "ppt-slide-title", slide.title || uiText.text("ppt.slide.untitled")));
      // Kept because this slide was changed here and elsewhere at once: the other version, until the person edits or removes it.
      if (slide.copy_of) button.append(createElement("span", "mw-badge mw-badge--warning ppt-slide-copy", uiText.text("ppt.slide.copy-of")));
      if (slide.chart && s.chartStates.get(slide.id) === "changed") button.append(createElement("span", "mw-badge ppt-slide-copy ppt-slide-fresh", uiText.text("ppt.slide.chart-changed")));
      row.append(
        button,
        iconButton(uiText.text("ppt.slide.up"), "chevron-up", { slideMove: "-1" }),
        iconButton(uiText.text("ppt.slide.down"), "chevron-down", { slideMove: "1" }),
        iconButton(uiText.text("ppt.slide.remove"), "x", { slideRemove: "true" }),
      );
      el.slideList.append(row);
    });
    if (again) el.slideList.querySelector<HTMLElement>(again)?.focus({ preventScroll: true });
  };

  page.syncSlideLabel = () => {
    const button = el.slideList.querySelector(`[data-slide-id="${CSS.escape(s.slideKey)}"] [data-slide-select]`);
    if (!button) return;
    const index = (s.selected?.slides || []).findIndex((slide) => slide.id === s.slideKey);
    const indexMark = button.querySelector(".ppt-slide-index");
    const label = button.querySelector(".ppt-slide-title");
    if (indexMark) indexMark.textContent = String(index + 1);
    if (label) label.textContent = el.slideTitle.value.trim() || uiText.text("ppt.slide.untitled");
    if (!page.currentSlide()?.copy_of) button.querySelector(".ppt-slide-copy.mw-badge--warning")?.remove();
  };

  page.fillSlideFields = (slide) => {
    s.slideKey = slide?.id || "";
    el.slideTitle.value = slide?.title || "";
    el.slideBullets.value = (slide?.bullets || []).join("\n");
    el.slideNotes.value = slide?.notes || "";
    [el.slideBullets, el.slideNotes].forEach((field) => window.molisFit?.(field));
    page.paintVisuals(slide);
  };
}

/** One slide drawn at presenting or printing size, in the deck's colors. */
function slideNode(page: PptPage, record: Ppt, slide: Slide, index: number): HTMLElement {
  const card = document.createElement("article");
  card.className = "ppt-present-slide";
  card.style.background = record.color_background;
  card.style.color = record.color_text;
  card.style.setProperty("--ppt-accent", record.color_primary);
  const heading = document.createElement("h2");
  heading.textContent = slide.title || (index === 0 ? record.title : "");
  card.append(heading);
  const words = slide.bullets.length ? bulletList(slide.bullets) : index === 0 && record.description ? createElement("p", "", record.description) : null;
  if (words) card.append(words);
  drawVisuals(page, record, slide, card, words);
  return card;
}

const PRINT_PAGE = "<!doctype html><html><head><meta charset='utf-8'><title></title><style>@page{size:A4 landscape;margin:0}body{margin:0;font-family:-apple-system,BlinkMacSystemFont,'Hiragino Sans','PingFang SC','Yu Gothic UI','Microsoft YaHei',system-ui,sans-serif}:lang(ja) body{font-family:-apple-system,BlinkMacSystemFont,'Hiragino Sans','Hiragino Kaku Gothic ProN','Yu Gothic UI','Meiryo','Noto Sans JP',system-ui,sans-serif}.ppt-present-slide{box-sizing:border-box;position:relative;width:100vw;height:100vh;padding:7vh 8vw;page-break-after:always;border-left:1.2vw solid var(--ppt-accent)}h2{font-size:5vh;margin:0 0 4vh}ul{font-size:3vh;line-height:1.6;margin:0;padding-left:1.2em}p{font-size:3vh}.ppt-placed{position:absolute;margin:0}.ppt-picture{object-fit:contain}.ppt-chart svg{display:block;width:100%;height:100%}</style></head><body></body></html>";

/** Full-screen presenting on this computer, and every slide on its own landscape page for the browser's print dialog. */
export function installPresent(page: PptPage): void {
  const { s } = page;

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
      bar.textContent = (index + 1) + " / " + slides.length + " · " + uiText.text("ppt.present.bar");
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
      }
    };
    function key(event: KeyboardEvent): void {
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
    stage.addEventListener("click", (event) => {
      if ((event.target as Element).closest(".ppt-present-notes")) return;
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
