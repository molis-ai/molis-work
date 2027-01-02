import { svgIcon } from "@molis-ai/molis-work-plugin-sdk/browser";
import { numberArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { button, firstCharacters, imageUrl, text, type GeneratedImage, type ImageJob, type ImagesPage } from "./page.js";

const uiText = globalThis.t;

// Files are named after what was asked for, not the stored image id; several images from one prompt are numbered.
const fileNameOf = (job: ImageJob, item: GeneratedImage): string => {
  const ext = (/\.[a-z0-9]{2,5}$/i.exec(item.filename || "") || [".png"])[0];
  const base = firstCharacters(String(job.prompt || "").replace(/[\\/:*?"<>|\s]+/g, " ").trim(), 40) || uiText.text("images.page.title");
  const index = (job.images || []).findIndex((entry) => entry.id === item.id);
  return base + ((job.images || []).length > 1 && index >= 0 ? ` ${index + 1}` : "") + ext;
};

/** Receipts are per original picture and per mount. The placement card remains the way to open a saved copy. */
const onShelf = new WeakMap<ImagesPage, Map<string, "saving" | "saved">>();

function shelfButton(page: ImagesPage, job: ImageJob, item: GeneratedImage): HTMLButtonElement {
  const context = page.projectId(), key = `${context}/${job.id}/${item.id}`;
  const receipts = onShelf.get(page) ?? new Map<string, "saving" | "saved">();
  onShelf.set(page, receipts);
  const keep = button("", "data-images-shelf", item.id, "primary");
  const sync = (node: HTMLButtonElement) => {
    const done = receipts.get(key) === "saved";
    const label = done ? uiText.text("images.result.kept") : uiText.text("images.result.shelf");
    node.innerHTML = svgIcon(done ? "check" : "inbox");
    node.append(text("span", label));
    node.title = done ? uiText.text("images.result.you-can-use-it-in-a-project") : uiText.text("images.result.shelf-help");
    node.classList.toggle("mw-btn--primary", !done);
    node.classList.toggle("mw-btn--ghost", done);
    node.disabled = receipts.has(key);
  };
  sync(keep);
  keep.addEventListener("click", async () => {
    if (receipts.has(key)) return;
    receipts.set(key, "saving");
    try {
      const saved = await page.work.press(keep, () => page.work.track(() =>
        page.request<{ item: { item_id: string; name: string }; surface?: string }>("POST",
          `/jobs/${encodeURIComponent(job.id)}/images/${encodeURIComponent(item.id)}/shelf`, { filename: fileNameOf(job, item) })));
      receipts.set(key, "saved");
      if (!page.life.alive || context !== page.projectId()) return;
      const { item: kept, surface } = saved;
      window.dispatchEvent(new CustomEvent("molis:placement-result", {
        detail: {
          verb: "received", title: kept.name,
          ...(surface ? { open: { surface, id: kept.item_id, project_id: context } } : {}),
          note: `${uiText.text("images.result.from-source", { source: `${uiText.text("images.page.title")} · ${firstCharacters(job.prompt, 40)}` })} · ${uiText.text("images.result.you-can-use-it-in-a-project")}`,
        },
      }));
    } catch (error) {
      receipts.delete(key);
      if (context === page.projectId()) page.showFailure(error, uiText.text("images.error.shelf"));
    } finally {
      // The person may have compared other images and returned before the receipt reached us.
      const current = page.root.querySelector<HTMLButtonElement>("[data-images-shelf]");
      if (page.s.jobId === job.id && context === page.projectId() && current?.dataset.imagesShelf === item.id) sync(current);
    }
  });
  return keep;
}

function downloadLink(page: ImagesPage, job: ImageJob, item: GeneratedImage): HTMLAnchorElement {
  const link = text("a", "", "mw-btn mw-btn--sm mw-btn--secondary images-download");
  link.download = fileNameOf(job, item);
  link.href = `${imageUrl(page, job, item)}?download=1&name=${encodeURIComponent(link.download)}`;
  link.title = uiText.text("images.result.download");
  link.setAttribute("aria-label", link.title);
  link.innerHTML = svgIcon("download");
  link.append(text("span", link.title));
  return link;
}

/** Change only the chosen original and its actions. The description and the thumbnail buttons retain their focus and state. */
export function picture(page: ImagesPage, job: ImageJob): HTMLElement {
  const { s, host } = page;
  const figure = document.createElement("figure");
  const caption = document.createElement("figcaption");
  const tools = text("div", "", "images-original-actions");
  page.field("actions").append(tools);
  const facts = text("span", "", "images-meta images-file");
  const stage = text("div", "", "images-preview");
  const frames: HTMLButtonElement[] = [];
  const choose = (index: number) => {
    const item = job.images[index]!;
    s.imageId = item.id;
    frames.forEach((frame, i) => frame.setAttribute("aria-pressed", String(i === index)));
    const img = document.createElement("img");
    img.className = "images-result-image";
    img.alt = job.prompt || uiText.text("images.publication.picture");
    const enlarge = button("", "data-images-enlarge", item.id);
    enlarge.className = "images-enlarge";
    enlarge.title = uiText.text("images.result.enlarge");
    enlarge.setAttribute("aria-label", enlarge.title);
    enlarge.innerHTML = svgIcon("maximize");
    enlarge.append(img);
    stage.replaceChildren(enlarge);
    tools.replaceChildren(downloadLink(page, job, item), shelfButton(page, job, item));
    const dimensions = text("span", "");
    dimensions.hidden = true;
    const kb = item.byte_length / 1024;
    const size = kb >= 1024 ? uiText.text("images.result.mb", { size: numberArg(Math.round(kb / 102.4) / 10) })
      : uiText.text("images.result.kb", { size: numberArg(Math.max(1, Math.round(kb))) });
    facts.replaceChildren(text("span", item.mime_type.slice(6).toUpperCase()), dimensions, text("span", size, "images-bytes"));
    img.addEventListener("load", () => {
      dimensions.textContent = `${img.naturalWidth} × ${img.naturalHeight}`;
      dimensions.hidden = false;
    }, { once: true });
    img.addEventListener("error", () => {
      if (!enlarge.isConnected) return;
      s.resultSignature = "";
      enlarge.replaceWith(text("p", uiText.text("images.error.image-read"), "images-note is-error"));
    }, { once: true });
    host.loadMedia(img, imageUrl(page, job, item));
  };
  figure.append(stage, caption);
  if (job.images.length > 1) {
    const strip = text("div", "", "images-frames");
    strip.setAttribute("role", "group");
    strip.setAttribute("aria-label", uiText.text("images.background.done", { count: job.images.length }));
    job.images.forEach((item, index) => {
      const frame = document.createElement("button");
      frame.type = "button";
      frame.setAttribute("aria-label", uiText.text("images.result.frame", { index: index + 1, total: job.images.length }));
      const img = document.createElement("img");
      img.alt = "";
      frame.append(img);
      host.loadMedia(img, imageUrl(page, job, item));
      frame.addEventListener("click", () => { if (s.imageId !== item.id) choose(index); });
      frame.addEventListener("keydown", event => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const next = (index + frames.length + (event.key === "ArrowRight" ? 1 : -1)) % frames.length;
        frames[next]!.focus();
        choose(next);
      });
      frames.push(frame);
      strip.append(frame);
    });
    caption.append(strip);
  }
  caption.append(facts);
  choose(Math.max(0, job.images.findIndex(item => item.id === s.imageId)));
  return figure;
}
