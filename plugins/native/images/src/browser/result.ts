import { DraftStore, formDraft } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { messageOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { button, dateLabel, firstCharacters, text } from "./dom.js";
import { imageUrl, stateOf } from "./list.js";
import type { GeneratedImage, ImageJob, ImagesPage } from "./types.js";

const uiText = globalThis.t;

// Files are named after what was asked for, not the stored image id; several images from one prompt are numbered.
const fileNameOf = (_page: ImagesPage, job: ImageJob, item: GeneratedImage): string => {
  const ext = (/\.[a-z0-9]{2,5}$/i.exec(item.filename || "") || [".png"])[0];
  const base = firstCharacters(String(job.prompt || "").replace(/[\\/:*?"<>|\s]+/g, " ").trim(), 40) || uiText.text("images.page.title");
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
    case "invalid_url": return uiText.text("images.failure.invalid_url");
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
  keep.addEventListener("click", async () => {
    keep.disabled = true;
    try {
      const saved = await page.request<{ item: { item_id: string; name: string }; surface?: string; subject_kind?: string }>("POST",
        `/jobs/${encodeURIComponent(job.id)}/images/${encodeURIComponent(item.id)}/shelf`, { filename: fileNameOf(page, job, item) });
      const { item: kept, surface } = saved;
      // The card says where the copy went; its 打开 opens it at the receive provider's declared surface. A Shelf entry is Home-level
      // content, not an object placed in a partition, so the card names no placed object.
      window.dispatchEvent(new CustomEvent("molis:placement-result", { detail: { verb: "received", title: kept.name,
        ...(surface ? { open: { surface, id: kept.item_id, project_id: page.projectId() } } : {}),
        note: `${uiText.text("images.result.from-source", { source: `${uiText.text("images.page.title")} · ${firstCharacters(job.prompt, 40)}` })} · ${uiText.text("images.result.you-can-use-it-in-a-project")}` } }));
    } catch (error) { page.say(messageOf(error) || uiText.text("images.error.shelf"), true); }
    finally { keep.disabled = false; }
  });
  return keep;
};

const figureFor = (page: ImagesPage, job: ImageJob, item: GeneratedImage, signature: string): HTMLElement => {
  const { s } = page;
  const figure = document.createElement("figure");
  const img = document.createElement("img");
  img.className = "images-result-image";
  page.host.loadMedia(img, imageUrl(page, job, item.id));
  img.alt = job.prompt;
  img.addEventListener("error", () => {
    if (s.resultSignature === signature) s.resultSignature = "";
    img.replaceWith(text("p", uiText.text("images.error.image-read"), "images-note is-error"));
  }, { once: true });
  const caption = document.createElement("figcaption");
  const name = fileNameOf(page, job, item);
  const download = text("a", uiText.text("images.result.download"), "mw-btn mw-btn--secondary");
  download.href = `${imageUrl(page, job, item.id, true)}&name=${encodeURIComponent(name)}`;
  download.download = name;
  caption.append(text("span", `${Math.max(1, Math.round(item.byte_length / 1024))} KB`), download, shelfButton(page, job, item));
  figure.append(img, caption);
  return figure;
};

export function paintResult(page: ImagesPage, job: ImageJob | undefined): void {
  const { s, el } = page;
  if (!job || s.jobId !== job.id) return;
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
  s.copyDraft?.stop();
  s.copyDraft = undefined;
  el.result.replaceChildren();
  el.result.append(heading(page, job), text("p", [job.connection_name, job.model, dateLabel(job.created_at)].filter(Boolean).join(" · "), "images-result-meta"));
  if (job.status !== "succeeded" && job.status !== "saved") el.result.append(statusPanel(page, job));
  for (const item of job.images || []) el.result.append(figureFor(page, job, item, signature));
  if (job.status === "saved") {
    const caption = document.createElement("textarea");
    caption.className = "mw-textarea images-prompt";
    caption.setAttribute("aria-label", job.images.length ? uiText.text("images.result.caption") : uiText.text("images.compose.prompt"));
    caption.dataset.imagesCopyText = "";
    caption.name = "prompt";
    caption.value = job.prompt;
    const status = text("p", "", "images-result-meta");
    status.hidden = true;
    el.result.append(caption, button(uiText.text("images.result.save"), "data-images-save-copy", job.id, "secondary"), status);
    // Each rendering reads its own draft. A save finishing off screen cannot clear a later edit from another rendering.
    s.copyDraft = formDraft(new DraftStore(page.host.drafts), `copy:${s.context}:${job.id}`, el.result, { status });
    void s.copyDraft.restore();
  } else el.result.append(text("p", job.prompt, "images-result-prompt"));
  if (job.size || job.aspect_ratio) {
    el.result.append(text("p", `${job.aspect_ratio ? uiText.text("images.result.ratio") : uiText.text("images.result.size")} · ${job.aspect_ratio || job.size}`, "images-result-meta"));
  }
}
