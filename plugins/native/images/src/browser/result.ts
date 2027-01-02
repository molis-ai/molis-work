import { svgIcon } from "@molis-ai/molis-work-plugin-sdk/browser";
import { DraftStore, formDraft } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { button, dateLabel, text, type ImageJob, type ImagesPage } from "./page.js";
import { clearOutput, setBack } from "./history.js";
import { picture } from "./media.js";

const uiText = globalThis.t;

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

function statusPanel(page: ImagesPage, job: ImageJob): HTMLElement {
  const panel = text("section", "", "images-status-panel");
  panel.dataset.status = job.status;
  panel.setAttribute("role", "status");
  const heading = text("h2", job.error === "timeout" ? uiText.text("images.status.timeout") : page.statuses[job.status]);
  if (job.status === "running") {
    const mark = text("span", "", "mw-spinner");
    mark.setAttribute("aria-hidden", "true");
    heading.prepend(mark);
  }
  const message = job.status === "running" ? uiText.text("images.status.waiting")
    : job.status === "cancelled" ? uiText.text("images.status.cancelled-help")
    : job.status === "interrupted" ? uiText.text("images.status.interrupted-help")
    : failureText(job.error);
  panel.append(heading, text("p", message));
  if (job.status === "running") {
    const cancel = button(page.s.cancelling ? uiText.text("images.status.cancelling") : uiText.text("images.status.cancel"), "data-images-cancel", job.id, "secondary");
    cancel.disabled = page.s.cancelling;
    panel.append(cancel);
  }
  return panel;
}

function description(page: ImagesPage, job: ImageJob): HTMLElement {
  const block = text("section", "", "images-description");
  const isCaption = job.status === "saved" && job.images.length > 0;
  const label = isCaption ? uiText.text("images.result.caption") : uiText.text("images.result.description");
  const heading = text("div", "", "images-heading");
  const copy = button("", "data-images-copy", job.id);
  copy.classList.add("mw-btn--icon-only");
  copy.title = isCaption ? uiText.text("images.result.copy-caption") : uiText.text("images.result.copy");
  copy.setAttribute("aria-label", copy.title);
  copy.innerHTML = svgIcon("copy");
  copy.addEventListener("click", () => {
    void window.molisCopy?.(copy, page.s.copyDraft?.field.value ?? job.prompt, {
      done: uiText.text("images.result.copied"), failed: uiText.text("images.result.copy-failed"),
    });
  });
  heading.append(text("h2", label), copy);
  if (!job.images.length && job.status !== "running") heading.append(reuseButton(job));
  block.append(heading);
  if (job.status === "saved") {
    const caption = document.createElement("textarea");
    caption.className = "mw-textarea images-prompt";
    caption.dataset.fit = "";
    caption.setAttribute("aria-label", label);
    caption.dataset.imagesCopyText = "";
    caption.name = "prompt";
    caption.rows = 3;
    caption.value = job.prompt;
    const status = text("p", "", "images-meta");
    status.hidden = true;
    const foot = text("div", "", "images-caption-footer");
    foot.append(status, button(uiText.text("images.result.save"), "data-images-save-copy", job.id, "secondary"));
    block.append(caption, foot);
    const key = `copy:${page.s.context}:${job.id}`;
    const form = formDraft(new DraftStore(page.host.drafts), key, block, { status });
    page.s.copyDraft = { key, field: caption, form, restored: form.restore() };
  } else {
    const prompt = text("p", job.prompt, "images-result-prompt");
    prompt.setAttribute("translate", "no");
    block.append(prompt);
  }
  const meta = text("div", "", "images-meta");
  const model = page.s.models.find(item => item.provider_id === job.connection_id && item.model_id === job.model);
  if (job.model) {
    const name = text("span", model?.model_name || job.model);
    name.title = [job.connection_name, job.model].filter(Boolean).join(" · ");
    meta.append(name);
  }
  if (job.size || job.aspect_ratio) {
    const size = text("span", job.aspect_ratio || (job.size === "auto" ? uiText.text("images.compose.size-auto") : job.size));
    size.title = job.aspect_ratio ? uiText.text("images.result.ratio") : uiText.text("images.result.size");
    meta.append(size);
  }
  meta.append(text("span", dateLabel(job.created_at)));
  block.append(meta);
  return block;
}

function reuseButton(job: ImageJob): HTMLButtonElement {
  const reuse = button("", "data-images-reuse", job.id);
  reuse.innerHTML = svgIcon("undo");
  reuse.title = uiText.text("images.result.reuse");
  reuse.setAttribute("aria-label", reuse.title);
  reuse.append(text("span", reuse.title), text("span", uiText.text("images.result.reuse-short"), "images-reuse-short"));
  return reuse;
}

export function paintResult(page: ImagesPage, job: ImageJob | undefined): void {
  const { s, el } = page;
  if (!job || s.jobId !== job.id) return;
  const signature = JSON.stringify([job, s.cancelling]);
  if (s.resultSignature === signature) return;
  const same = s.selectedJob?.id === job.id;
  const arrived = same && s.selectedJob?.status === "running" && job.images.length > 0;
  const imageId = same ? s.imageId : s.returnTo?.jobId === job.id ? s.returnTo.imageId : undefined;
  clearOutput(page, job);
  s.imageId = imageId;
  s.resultSignature = signature;
  setBack(page);
  el.compose.hidden = true;
  el.result.hidden = false;
  page.field("submit-row").hidden = true;
  const create = page.field("create-menu");
  const next = el.prompt.value.trim() ? uiText.text("images.compose.continue") : uiText.text("images.compose.new");
  create.hidden = !job.images.length;
  const createLabel = create.querySelector('[data-slot="menu-item-label"]');
  if (createLabel) createLabel.textContent = next;
  if (!job.images.length) {
    const start = button("", "data-images-create", "", "secondary");
    start.innerHTML = svgIcon("plus");
    start.append(text("span", next));
    page.field("actions").append(start);
  }
  const remove = page.field("delete-job");
  remove.hidden = job.status === "running";
  remove.dataset.imagesDeleteJob = job.id;
  const deleteLabel = remove.querySelector('[data-slot="menu-item-label"]');
  if (deleteLabel) deleteLabel.textContent = job.images.length ? uiText.text("images.result.delete") : uiText.text("images.result.delete-record");
  page.field("title").textContent = job.status === "saved"
    ? job.images.length ? uiText.text("images.publication.picture") : uiText.text("images.publication.recipe")
    : uiText.text("images.result.title");
  const output = page.field("output");
  if (!same || arrived) page.field("body").scrollTop = 0;
  if (job.images.length) {
    if (job.status !== "saved") page.field("actions").append(reuseButton(job));
    const status = text("h2", page.statuses[job.status], "mw-sr-only");
    status.setAttribute("role", "status");
    const figure = picture(page, job);
    output.append(status, figure);
    if (arrived) window.molisCraft?.land(figure);
  } else if (job.status !== "saved") output.append(statusPanel(page, job));
  output.append(description(page, job));
}
