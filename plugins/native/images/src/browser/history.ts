import { svgIcon } from "@molis-ai/molis-work-plugin-sdk/browser";
import { numberArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { button, dateLabel, imageUrl, text, type ImageJob, type ImagesPage } from "./page.js";

const uiText = globalThis.t;
const rowContent = new WeakMap<HTMLElement, string>();

const historyRow = (page: ImagesPage, job: ImageJob): HTMLButtonElement => {
  const first = job.images[0];
  const node = button("", "data-images-job", job.id);
  node.className = first ? "images-history-photo" : "images-history-task";
  const frame = text("span", "", "images-history-thumb");
  frame.innerHTML = svgIcon("image");
  if (first) {
    const img = document.createElement("img");
    img.alt = "";
    img.loading = "lazy";
    img.addEventListener("error", () => {
      rowContent.delete(node);
      img.replaceWith(text("span", uiText.text("images.error.image-read"), "images-thumb-error"));
    }, { once: true });
    page.host.loadMedia(img, imageUrl(page, job, first));
    frame.append(img);
    if (job.images.length > 1) {
      const badge = text("span", "", "images-batch");
      badge.innerHTML = svgIcon("image");
      badge.append(text("span", job.images.length));
      badge.setAttribute("aria-label", uiText.text("images.background.done", { count: job.images.length }));
      frame.append(badge);
    }
  }
  const copy = text("span", "", "images-history-copy");
  const title = text("strong", job.prompt || uiText.text("images.publication.picture"));
  title.title = title.textContent;
  const model = job.status === "saved" ? page.statuses.saved : job.model;
  const detail = text("small", [dateLabel(job.created_at, "time"), model].filter(Boolean).join(" · "));
  detail.title = detail.textContent;
  copy.append(title, detail);
  node.append(frame, copy);
  if (!first) {
    const label = job.error === "timeout" ? uiText.text("images.status.timeout") : page.statuses[job.status];
    const status = text("span", label, "images-history-status");
    status.dataset.mwState = job.status === "running" ? "generating" : job.status;
    node.append(status);
  }
  return node;
};

/** A reading of the history or the image models that failed, said where the list is; without one, that line goes. */
export function listFailure(page: ImagesPage, failure?: { readonly error: unknown; readonly fallback: string; retry(): void }): void {
  const note = "[data-images-list-note]", box = page.field("history-failed");
  if (failure) page.showFailure(failure.error, failure.fallback, note, { retry: failure.retry });
  else page.say("", false, note);
  box.hidden = page.field("list-note").hidden;
  // With pictures above it, it is one line; alone, it is what the page says.
  box.className = `images-history-failed${page.s.jobs.length ? "" : " mw-empty mw-empty--error"}`;
  paintEmpty(page);
}

/** What an empty list says: set up an image model first, or that nothing was generated yet. Nothing until the history and the models are read. */
export function paintEmpty(page: ImagesPage): void {
  const { s } = page;
  const empty = s.olderPage === null && !s.jobs.length && page.field("history-failed").hidden;
  const none = s.modelsRead === "read" && !s.models.length;
  const create = page.field("new");
  create.classList.toggle("mw-btn--primary", !none);
  create.classList.toggle("mw-btn--secondary", none);
  const label = create.querySelector('[data-slot="button-label"]');
  if (label) label.textContent = page.el.prompt.value.trim() ? uiText.text("images.compose.continue")
    : uiText.text(none ? "images.compose.describe" : "images.compose.new");
  page.field("directory-model-empty").hidden = !empty || !none;
  page.field("history-empty").hidden = !empty || none || !s.modelsRead;
}

/** Keep the original media elements on refresh. The host releases a loaded picture when its element leaves the page. */
export function paintList(page: ImagesPage): void {
  const { s } = page;
  page.field("older").hidden = !s.olderPage;
  const count = uiText.text("common.generated.formatted", { value: numberArg(s.jobs.length) });
  page.field("count").textContent = s.olderPage === undefined ? "" : s.olderPage ? count + "+" : count;
  const rows = page.field("rows");
  const list = rows.closest<HTMLElement>("[data-images=directory]");
  const top = list?.scrollTop ?? 0;
  paintEmpty(page);
  const existing = new Map(Array.from(rows.querySelectorAll<HTMLElement>("[data-images-job], [data-images-day]"), node =>
    [node.dataset.imagesJob ?? node.dataset.imagesDay, node] as const));
  const today = new Date(), yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  let day = "", index = 0;
  const place = (node: HTMLElement) => {
    const at = rows.children.item(index++);
    if (at !== node) rows.insertBefore(node, at);
  };
  for (const job of s.jobs) {
    const date = new Date(job.created_at).toDateString();
    if (date !== day) {
      day = date;
      const title = date === today.toDateString() ? uiText.text("images.history.today")
        : date === yesterday.toDateString() ? uiText.text("images.history.yesterday") : dateLabel(job.created_at, "date");
      const heading = existing.get(day) ?? text("h2", "", "images-day");
      heading.dataset.imagesDay = day;
      heading.textContent = title;
      existing.delete(day);
      place(heading);
    }
    const signature = JSON.stringify([job.prompt, job.status, job.error, job.model, job.created_at, job.images[0]?.id, job.images.length]);
    let node = existing.get(job.id);
    existing.delete(job.id);
    if (!node || rowContent.get(node) !== signature) {
      const replacement = historyRow(page, job);
      node?.replaceWith(replacement);
      node = replacement;
      rowContent.set(node, signature);
    }
    place(node);
  }
  for (const unused of existing.values()) unused.remove();
  if (list && page.field("workspace").hidden) list.scrollTop = top;
}

/** End the active output before leaving or replacing it, including the independent caption draft. */
export function clearOutput(page: ImagesPage, next: ImageJob | null = null): void {
  const { s } = page;
  s.copyDraft?.form.stop();
  s.copyDraft = undefined;
  s.selectedJob = next;
  s.resultSignature = "";
  s.imageId = undefined;
  page.field("output").replaceChildren();
  page.field("actions").replaceChildren();
  page.field("delete-job").hidden = true;
  page.publishContext(next);
}

export function setBack(page: ImagesPage, job?: ImageJob): void {
  page.s.returnTo = job ? { jobId: job.id, imageId: page.s.imageId } : undefined;
  const label = job ? (job.images.length ? uiText.text("images.history.to-image") : uiText.text("images.history.to-record")) : uiText.text("images.history.back");
  const back = page.field("back");
  back.title = label;
  back.setAttribute("aria-label", label);
  page.field("back-label").textContent = job ? label : uiText.text("images.history.name");
}

/** A fresh or resumed composition never sends a request by itself. */
export function showCompose(page: ImagesPage, focus = false, origin?: ImageJob): void {
  const { s, el } = page;
  s.jobId = "";
  setBack(page, origin);
  clearOutput(page);
  el.result.hidden = true;
  el.compose.hidden = false;
  page.field("create-menu").hidden = true;
  page.field("submit-row").hidden = !s.models.length;
  page.expand();
  page.field("body").scrollTop = 0;
  page.saveDraft();
  page.syncGenerate();
  window.molisFit?.(el.prompt);
  if (focus) el.prompt.focus();
}
