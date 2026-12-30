import type { FileContent } from "@molis-ai/molis-work-contracts/platform/actions";
import { escapeHtml as esc, icon } from "@molis-ai/molis-work-plugin-sdk/ui";

/** Keep the controls in place so keyboard focus survives each page change. */
export function readPages(
  body: HTMLElement,
  first: FileContent,
  { open, stamp }: { open: HTMLElement; stamp: HTMLTimeElement | null },
  load: (position: number) => Promise<FileContent | null>,
  remember: (position: number) => void,
  failure: (target: HTMLElement, error: unknown, retry: () => void) => void,
) {
  const t = globalThis.t;
  const control = (name: string, label: string, glyph: Parameters<typeof icon>[0]) =>
    `<button type="button" class="side-files-tool" data-file-${name} title="${esc(label)}" aria-label="${esc(label)}">${icon(glyph)}</button>`;
  body.innerHTML = `<div class="side-pages">
    <div class="side-page"></div>
    <div class="side-page-tools">
      ${control("prev", t.text("common.pagination.previous"), "chevron-left")}
      <output></output>
      ${control("next", t.text("common.pagination.next"), "chevron-right")}
      <button type="button" class="mw-btn mw-btn--sm mw-btn--ghost" data-file-text aria-pressed="false">${esc(t.text("workbench.side-panel-files.page-text"))}</button>
      ${control("zoom", t.text("workbench.side-panel-files.zoom"), "maximize")}
    </div><div data-page-error></div>
    <footer></footer>
  </div>`;
  const root = body.querySelector<HTMLElement>(".side-pages")!;
  const page = root.querySelector<HTMLElement>(".side-page")!;
  const status = root.querySelector("output")!;
  const head = open.parentElement!;
  const foot = root.querySelector("footer")!;
  if (stamp) foot.append(stamp);
  foot.append(open);
  const error = root.querySelector<HTMLElement>("[data-page-error]")!;
  const prev = root.querySelector<HTMLButtonElement>("[data-file-prev]")!;
  const next = root.querySelector<HTMLButtonElement>("[data-file-next]")!;
  const text = root.querySelector<HTMLButtonElement>("[data-file-text]")!;
  const zoom = root.querySelector<HTMLButtonElement>("[data-file-zoom]")!;
  let current = first, disposed = false, readingText = false;
  function paint(file: FileContent) {
    current = file;
    const { number, total, preview } = file.page!;
    remember(number);
    status.textContent = number + " / " + total;
    prev.disabled = number === 1;
    next.disabled = number === total;
    text.hidden = !preview;
    text.setAttribute("aria-pressed", String(readingText));
    page.replaceChildren();
    if (preview && !readingText) {
      const image = document.createElement("img");
      image.alt = file.data || file.title;
      image.onerror = () => {
        if (image.parentNode === page) {
          readingText = true;
          paint(file);
        }
      };
      image.src = `data:${preview.mime};base64,${preview.base64}`;
      page.append(image);
    } else {
      page.textContent = file.data || t.text("workbench.side-panel-files.no-page-text");
      if (file.truncated) page.append("\n" + t.text("workbench.side-panel-files.partial"));
    }
    page.scrollTop = 0;
  }
  async function turn(position: number) {
    error.replaceChildren();
    root.setAttribute("aria-busy", "true");
    prev.disabled = next.disabled = true;
    try {
      const file = await load(position);
      if (disposed) return;
      if (!file?.page || file.revision !== first.revision) throw new Error(t.text("workbench.side-panel-files.page-unavailable"));
      paint(file);
    } catch (reason) {
      if (disposed) return;
      paint(current);
      failure(error, reason, () => void turn(position));
    } finally {
      root.removeAttribute("aria-busy");
    }
  }
  prev.onclick = () => void turn(current.page!.number - 1);
  next.onclick = () => void turn(current.page!.number + 1);
  text.onclick = () => {
    readingText = !readingText;
    paint(current);
  };
  const dialog = document.createElement("dialog");
  dialog.className = "side-page-zoom";
  dialog.setAttribute("aria-label", first.title);
  dialog.innerHTML = control("close", t.text("common.control.close"), "x");
  dialog.querySelector("button")!.onclick = () => dialog.close();
  body.append(dialog);
  zoom.onclick = () => {
    dialog.querySelector(".side-page")?.remove();
    dialog.append(page.cloneNode(true));
    dialog.showModal();
  };
  paint(first);
  return { dispose() {
    disposed = true;
    head.append(open);
    dialog.remove();
    root.remove();
  } };
}
