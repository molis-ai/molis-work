import { svgIcon } from "@molis-ai/molis-work-plugin-sdk/browser";
import { DraftStore, formDraft } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { button, dateLabel, firstCharacters, jobTitle, parseDimensions, text, type GeneratedImage, type ImageJob, type ImagesPage } from "./page.js";

const uiText = globalThis.t;
const rowContent = new WeakMap<HTMLElement, string>();

/** The URL of one generated image, or its download form. */
const imageUrl = (page: ImagesPage, job: ImageJob, imageId: string, download = false): string =>
  page.host.pluginRoute(`/jobs/${encodeURIComponent(job.id)}/images/${encodeURIComponent(imageId)}`) + (download ? "?download=1" : "");

const stateOf = (status: string): string => (status === "succeeded" ? "done" : status === "running" ? "generating" : status);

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
    mark.innerHTML = svgIcon("image");
    node.append(mark);
  }
  const copy = text("span", "", "images-history-copy");
  const label = jobTitle(job);
  const title = text("strong", label);
  title.title = label;
  const status = text("small", `${statuses[job.status] || job.status} · ${dateLabel(job.created_at)}`);
  status.dataset.mwState = stateOf(job.status);
  copy.append(title, status);
  node.append(copy);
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
  if (label) label.textContent = uiText.text(none ? "images.compose.describe" : "images.compose.new");
  page.field("directory-model-empty").hidden = !empty || !none;
  page.field("history-empty").hidden = !empty || none || s.modelsRead !== "read";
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
  s.draftVersion++;
  s.copyDraft?.form.stop();
  s.copyDraft = undefined;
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
  window.molisFit?.(el.prompt);
  if (focus) el.prompt.focus();
}

// Files are named after what was asked for, not the stored image id; several images from one prompt are numbered.
const fileNameOf = (job: ImageJob, item: GeneratedImage): string => {
  const ext = (/\.[a-z0-9]{2,5}$/i.exec(item.filename || "") || [".png"])[0];
  const base = firstCharacters(jobTitle(job).replace(/[\\/:*?"<>|\s]+/g, " ").trim(), 40) || uiText.text("images.publication.picture");
  const index = (job.images || []).findIndex((entry) => entry.id === item.id);
  return base + ((job.images || []).length > 1 && index >= 0 ? ` ${index + 1}` : "") + ext;
};

const heading = (page: ImagesPage, job: ImageJob): HTMLElement => {
  const { statuses } = page;
  const row = text("div", "", "images-result-heading");
  const status = text("h2", statuses[job.status] || job.status);
  status.dataset.mwState = stateOf(job.status);
  row.append(status);
  if (job.status !== "saved" || !job.images.length) row.append(button(uiText.text("images.result.reuse"), "data-images-reuse", job.id, "secondary"));
  if (job.status !== "running") row.append(button(uiText.text("images.result.delete"), "data-images-delete-job", job.id));
  return row;
};

// Each reason names its key in full so the page's words can be checked; a reason this page does not know reads as the general failure.
const failureText = (reason: string): string => {
  switch (reason) {
    case "interrupted": return uiText.text("images.failure.interrupted");
    case "timeout": return uiText.text("images.failure.timeout");
    case "no_image": return uiText.text("images.failure.no_image");
    case "invalid_image": return uiText.text("images.failure.invalid_image");
    case "connection_changed": return uiText.text("images.failure.connection_changed");
    case "provider_failed": return uiText.text("images.failure.provider_failed");
    case "runtime_unavailable": return uiText.text("images.failure.runtime_unavailable");
    default: return uiText.text("images.failure.failed");
  }
};

const statusPanel = (page: ImagesPage, job: ImageJob): HTMLElement => {
  const { s } = page;
  const panel = text("div", "", "images-status-panel");
  panel.dataset.status = job.status;
  // The wait has the shape of the picture asked for, when it is known.
  const dimensions = parseDimensions(job.aspect_ratio || job.size);
  if (job.status === "running" && dimensions) panel.style.setProperty("--shape", `${dimensions[0]} / ${dimensions[1]}`);
  const message = job.status === "running" ? uiText.text("images.status.waiting")
    : job.status === "cancelled" ? uiText.text("images.status.cancelled-help")
    : job.status === "interrupted" ? uiText.text("images.status.interrupted-help")
    : failureText(job.error);
  panel.append(text("p", message));
  if (job.status === "running") {
    panel.append(text("small", uiText.text("images.status.cancel-warning")));
    const cancel = button(s.cancelling ? uiText.text("images.status.cancelling") : uiText.text("images.status.cancel"), "data-images-cancel", job.id, "secondary");
    cancel.disabled = s.cancelling;
    panel.append(cancel);
  } else panel.append(text("small", uiText.text("images.status.retry-help")));
  return panel;
};

// Keep a generated image as a personal material: from Shelf it can be used in a project or handed to other work.
const shelfButton = (page: ImagesPage, job: ImageJob, item: GeneratedImage): HTMLButtonElement => {
  const keep = text("button", uiText.text("images.result.shelf"), "mw-btn mw-btn--ghost");
  keep.type = "button";
  keep.title = uiText.text("images.result.shelf-help");
  keep.addEventListener("click", () => void page.work.press(keep, () => page.work.track(async () => {
    const context = page.projectId();
    const current = () => page.life.alive && page.projectId() === context;
    try {
      const saved = await page.request<{ item: { item_id: string; name: string }; surface?: string; subject_kind?: string }>("POST",
        `/jobs/${encodeURIComponent(job.id)}/images/${encodeURIComponent(item.id)}/shelf`, { filename: fileNameOf(job, item) });
      if (!current()) return;
      const { item: kept, surface } = saved;
      // The card says where the copy went; its 打开 opens it at the receive provider's declared surface. A Shelf entry is Home-level
      // content, not an object placed in a partition, so the card names no placed object.
      window.dispatchEvent(new CustomEvent("molis:placement-result", {
        detail: {
          verb: "received", title: kept.name,
          ...(surface ? { open: { surface, id: kept.item_id, project_id: page.projectId() } } : {}),
          note: `${uiText.text("images.result.from-source", { source: [uiText.text("images.page.title"), firstCharacters(job.prompt, 40)].filter(Boolean).join(" · ") })} · ${uiText.text("images.result.you-can-use-it-in-a-project")}`,
        },
      }));
    } catch (error) { if (current() && page.s.jobId === job.id) page.showFailure(error, uiText.text("images.error.shelf")); }
  })));
  return keep;
};

const figureFor = (page: ImagesPage, job: ImageJob, item: GeneratedImage, signature: string): HTMLElement => {
  const { s } = page;
  const figure = document.createElement("figure");
  const img = document.createElement("img");
  img.className = "images-result-image";
  const enlarge = button("", "data-images-enlarge", item.id);
  enlarge.className = "images-enlarge";
  enlarge.setAttribute("aria-label", uiText.text("images.result.enlarge"));
  enlarge.title = uiText.text("images.result.enlarge");
  enlarge.append(img);
  page.host.loadMedia(img, imageUrl(page, job, item.id));
  img.alt = jobTitle(job);
  img.addEventListener("error", () => {
    if (s.resultSignature === signature) s.resultSignature = "";
    enlarge.replaceWith(text("p", uiText.text("images.error.image-read"), "images-note is-error"));
  }, { once: true });
  const caption = document.createElement("figcaption");
  const name = fileNameOf(job, item);
  const download = text("a", uiText.text("images.result.download"), "mw-btn mw-btn--secondary");
  download.href = `${imageUrl(page, job, item.id, true)}&name=${encodeURIComponent(name)}`;
  download.download = name;
  caption.append(text("span", `${Math.max(1, Math.round(item.byte_length / 1024))} KB`), download, shelfButton(page, job, item));
  figure.append(enlarge, caption);
  return figure;
};

export function paintResult(page: ImagesPage, job: ImageJob | undefined): void {
  const { s, el } = page;
  if (!job || s.jobId !== job.id) return;
  // The picture that was being waited for here takes the place of the wait, and washes once.
  const arrived = s.selectedJob?.id === job.id && s.selectedJob.status === "running" && job.images.length > 0;
  s.selectedJob = job;
  el.compose.hidden = true;
  el.result.hidden = false;
  page.field("title").textContent = job.status === "saved"
    ? job.images.length ? uiText.text("images.publication.picture") : uiText.text("images.publication.recipe")
    : uiText.text("images.result.title");
  page.publishContext(job);
  const signature = JSON.stringify([job, s.cancelling]);
  if (s.resultSignature === signature) return;
  s.resultSignature = signature;
  s.copyDraft?.form.stop();
  s.copyDraft = undefined;
  el.result.replaceChildren();
  el.result.append(heading(page, job), text("p", [job.connection_name, job.model, dateLabel(job.created_at)].filter(Boolean).join(" · "), "images-result-meta"));
  if (job.status !== "succeeded" && job.status !== "saved") el.result.append(statusPanel(page, job));
  for (const item of job.images || []) el.result.append(figureFor(page, job, item, signature));
  const picture = arrived ? el.result.querySelector("figure") : null;
  if (picture) window.molisCraft?.land(picture);
  if (job.status === "saved") {
    const caption = document.createElement("textarea");
    caption.className = "mw-textarea images-prompt";
    caption.dataset.fit = "";
    caption.setAttribute("aria-label", job.images.length ? uiText.text("images.result.caption") : uiText.text("images.compose.prompt"));
    if (job.images.length) caption.placeholder = uiText.text("images.result.caption");
    caption.dataset.imagesCopyText = "";
    caption.name = "prompt";
    caption.value = job.prompt;
    const saved = text("p", "", "images-result-prompt images-current-text");
    saved.hidden = true;
    const status = text("p", "", "images-result-meta");
    status.hidden = true;
    el.result.append(saved, caption, button(uiText.text("images.result.save"), "data-images-save-copy", job.id, "secondary"), status);
    const key = `copy:${s.context}:${job.id}`;
    const form = formDraft(new DraftStore(page.host.drafts), key, el.result, { status });
    const restored = form.restore().then(loaded => {
      // A restored draft can cover a newer edit. Keep the current saved words in view before another save.
      if (loaded && job.prompt) {
        saved.textContent = uiText.text("images.result.current-text") + "\n" + job.prompt;
        saved.hidden = false;
      }
      return loaded;
    });
    s.copyDraft = { key, original: job.prompt, field: caption, form, restored };
  } else el.result.append(text("p", job.prompt, "images-result-prompt"));
  if (job.size || job.aspect_ratio) {
    el.result.append(text("p", `${job.aspect_ratio ? uiText.text("images.result.ratio") : uiText.text("images.result.size")} · ${job.aspect_ratio || job.size}`, "images-result-meta"));
  }
}
