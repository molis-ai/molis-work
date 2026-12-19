import type { Ppt, PptPage, Slide } from "./types.js";

const uiText = globalThis.t;

const textOf = (tag: string, className: string, text: string): HTMLElement => {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
};

const iconButton = (label: string, svg: string, dataset: Record<string, string>): HTMLButtonElement => {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "mw-btn mw-btn--ghost mw-btn--icon-only";
  Object.assign(button.dataset, dataset);
  button.setAttribute("aria-label", label);
  button.innerHTML = `<svg aria-hidden="true"><use href="#${svg}"></use></svg>`;
  return button;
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
    const edited = {
      ...stored,
      title: el.slideTitle.value === stored.title.replace(/[\r\n]/gu, "") ? stored.title : el.slideTitle.value,
      bullets: el.slideBullets.value === stored.bullets.join("\n").replace(/\r\n?/gu, "\n") ? stored.bullets : el.slideBullets.value.split("\n").map((line) => line.trim()).filter(Boolean),
      notes: el.slideNotes.value === stored.notes.replace(/\r\n?/gu, "\n") ? stored.notes : el.slideNotes.value,
      order: index + 1,
    };
    // A copy a save kept stays marked until the person edits it: then it is their slide.
    const untouched = edited.title === stored.title && edited.notes === stored.notes && JSON.stringify(edited.bullets) === JSON.stringify(stored.bullets);
    slides[index] = untouched && copyOf ? { ...edited, copy_of: copyOf } : edited;
    return slides;
  };

  const colorOf = (root: HTMLElement) => root.dataset.value || "";
  page.setColor = (root, value) => {
    if (!(root instanceof HTMLElement)) return;
    // Held as the store keeps it (lower case), so comparing it with what was read tells a real change from a swatch's spelling.
    const hex = value.toLowerCase();
    root.dataset.value = hex;
    root.querySelectorAll<HTMLElement>("[data-ppt-swatch]").forEach((button) => {
      button.setAttribute("aria-checked", String(button.dataset.pptSwatch?.toLowerCase() === hex));
    });
  };

  page.liveRecord = () => ({
    ...page.open(),
    title: el.titleInput.value,
    description: el.descriptionInput.value === page.open().description.replace(/\r\n?/gu, "\n") ? page.open().description : el.descriptionInput.value,
    color_primary: colorOf(el.colorPrimary),
    color_background: colorOf(el.colorBackground),
    color_text: colorOf(el.colorText),
    slides: page.slidesFromEditor(),
  });

  page.draftFromDom = () => {
    const value = page.liveRecord();
    return { title: value.title, description: value.description, color_primary: value.color_primary,
      color_background: value.color_background, color_text: value.color_text, slides: [...value.slides] };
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
      const bullets = document.createElement("ul");
      (slide.bullets || []).forEach((text) => {
        const li = document.createElement("li");
        li.textContent = text;
        bullets.append(li);
      });
      if (!bullets.childElementCount) card.append(kicker, heading, textOf("p", "ppt-card-empty", uiText.text("ppt.slide.no-bullets")));
      else card.append(kicker, heading, bullets);
      const item = document.createElement("div");
      item.className = "ppt-preview-item";
      item.append(card);
      if (slide.notes) item.append(textOf("p", "ppt-card-notes", slide.notes));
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
      button.append(textOf("span", "ppt-slide-index", String(index + 1)), textOf("span", "ppt-slide-title", slide.title || uiText.text("ppt.slide.untitled")));
      // Kept because this slide was changed here and elsewhere at once: the other version, until the person edits or removes it.
      if (slide.copy_of) button.append(textOf("span", "mw-badge mw-badge--warning ppt-slide-copy", uiText.text("ppt.slide.copy-of")));
      row.append(
        button,
        iconButton(uiText.text("ppt.slide.up"), "icon-chevron-up", { slideMove: "-1" }),
        iconButton(uiText.text("ppt.slide.down"), "icon-chevron-down", { slideMove: "1" }),
        iconButton(uiText.text("ppt.slide.remove"), "icon-x", { slideRemove: "true" }),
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
    if (!page.currentSlide()?.copy_of) button.querySelector(".ppt-slide-copy")?.remove();
  };

  page.fillSlideFields = (slide) => {
    s.slideKey = slide?.id || "";
    el.slideTitle.value = slide?.title || "";
    el.slideBullets.value = (slide?.bullets || []).join("\n");
    el.slideNotes.value = slide?.notes || "";
    [el.slideBullets, el.slideNotes].forEach((field) => window.molisFit?.(field));
  };
}
