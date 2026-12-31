import type { ShelfSlide } from "../../contract.js";
import type { ShelfPage } from "./model.js";
import { escText } from "./dom.js";

const uiText = globalThis.t;

export interface DocumentView { text: string; truncated: boolean; slide?: ShelfSlide }

/** Keep the actual page boundary and the file's embedded cover. Never interpret a slide as HTML or Markdown. */
export function showSlide(page: ShelfPage, body: HTMLElement, slide: ShelfSlide, text: string): void {
  const { number, total, preview } = slide;
  const pager = page.bench.querySelector<HTMLElement>("[data-shelf-pager]")!;
  pager.hidden = total < 2;
  pager.querySelector("[data-shelf-page]")!.textContent = number + " / " + total;
  pager.querySelector<HTMLButtonElement>("[data-shelf-prev]")!.disabled = number === 1;
  pager.querySelector<HTMLButtonElement>("[data-shelf-next]")!.disabled = number === total;
  const [heading, ...lines] = text.split("\n");
  body.innerHTML = '<div class="shelf-slide"><strong>' + escText(heading || uiText.text("shelf.ui.no-slide-text")) +
    '</strong><span>' + escText(lines.join("\n")) + '</span></div>';
  if (preview) {
    const image = document.createElement("img");
    image.alt = text || uiText.text("shelf.ui.cover");
    image.className = "shelf-cover";
    image.onerror = () => image.remove();
    image.src = "data:" + preview.mime + ";base64," + preview.base64;
    body.prepend(image);
  }
}
