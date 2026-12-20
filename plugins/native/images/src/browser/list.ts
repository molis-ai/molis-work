import { button, dateLabel, text } from "./dom.js";
import type { ImageJob, ImagesPage } from "./types.js";

const uiText = globalThis.t;
const rowContent = new WeakMap<HTMLElement, string>();

/** The URL of one generated image, or its download form. */
export const imageUrl = (page: ImagesPage, job: ImageJob, imageId: string, download = false): string =>
  page.host.pluginRoute(`/jobs/${encodeURIComponent(job.id)}/images/${encodeURIComponent(imageId)}`) + (download ? "?download=1" : "");

export const stateOf = (status: string): string => (status === "succeeded" ? "done" : status === "running" ? "generating" : status);

const historyRow = (page: ImagesPage, job: ImageJob): HTMLButtonElement => {
  const { s, host, statuses } = page;
  const node = button("", "data-images-job", job.id);
  node.className = `mw-stage-entry directory-list-row images-history-row${s.jobId === job.id ? " is-selected" : ""}`;
  node.setAttribute("aria-pressed", String(s.jobId === job.id));
  const first = job.images?.[0];
  if (first) {
    const img = document.createElement("img");
    img.className = "images-history-thumb";
    host.loadMedia(img, imageUrl(page, job, first.id));
    img.alt = "";
    img.loading = "lazy";
    node.append(img);
  } else {
    const mark = document.createElement("span");
    mark.className = "images-history-thumb images-history-thumb-placeholder";
    mark.innerHTML = '<svg aria-hidden="true"><use href="#icon-image"></use></svg>';
    node.append(mark);
  }
  const copy = text("span", "", "images-history-copy");
  const title = text("strong", job.prompt);
  title.title = job.prompt;
  const status = text("small", `${statuses[job.status] || job.status} · ${dateLabel(job.created_at)}`);
  status.dataset.mwState = stateOf(job.status);
  copy.append(title, status);
  node.append(copy);
  return node;
};

/** A reading of the history or the services that failed, said where the list is; without one, that line goes. */
export function listFailure(page: ImagesPage, failure?: { readonly error: unknown; readonly fallback: string; retry(): void }): void {
  const note = "[data-images-list-note]", box = page.field("history-failed");
  if (failure) page.showFailure(failure.error, failure.fallback, note, { retry: failure.retry });
  else page.say("", false, note);
  box.hidden = page.field("list-note").hidden;
  // With pictures above it, it is one line; alone, it is what the page says.
  box.className = `images-history-failed${page.s.jobs.length ? "" : " mw-empty mw-empty--error"}`;
  paintEmpty(page);
}

/** What an empty list says: connect a service first, or that nothing was generated yet. Nothing until the history and the services are read. */
export function paintEmpty(page: ImagesPage): void {
  const { s } = page;
  const empty = s.olderPage === null && !s.jobs.length && page.field("history-failed").hidden;
  const none = s.services === "read" && !s.conns.length;
  page.field("directory-connection-empty").hidden = !empty || !none;
  page.field("history-empty").hidden = !empty || none || !s.services;
}

export function paintList(page: ImagesPage): void {
  const { s } = page;
  page.field("older").hidden = !s.olderPage;
  const rows = page.field("rows");
  const list = rows.closest<HTMLElement>("[data-images=directory]");
  const top = list?.scrollTop ?? 0;
  paintEmpty(page);
  const existing = new Map(Array.from(rows.querySelectorAll<HTMLButtonElement>("[data-images-job]"), node => [node.dataset.imagesJob, node] as const));
  for (const [index, job] of s.jobs.entries()) {
    const signature = JSON.stringify([job.prompt, job.status, job.created_at, job.images[0]?.id]);
    let node = existing.get(job.id);
    existing.delete(job.id);
    if (!node || rowContent.get(node) !== signature) {
      const replacement = historyRow(page, job);
      node?.replaceWith(replacement);
      node = replacement;
      rowContent.set(node, signature);
    }
    const selected = job.id === s.jobId;
    node.classList.toggle("is-selected", selected);
    node.setAttribute("aria-pressed", String(selected));
    const at = rows.children.item(index);
    if (at !== node) rows.insertBefore(node, at);
  }
  for (const unused of existing.values()) unused.remove();
  if (list) list.scrollTop = top;
}

/** Back to the empty composer (focused when the person asked for a new one). */
export function showCompose(page: ImagesPage, focus = false): void {
  const { s, el } = page;
  s.jobId = "";
  s.selectedJob = null;
  s.resultSignature = "";
  el.result.hidden = true;
  el.compose.hidden = false;
  page.publishContext(null);
  page.field("title").textContent = uiText.text("images.compose.new");
  page.expand();
  paintList(page);
  page.saveDraft();
  page.syncGenerate();
  if (focus) el.prompt.focus();
}
