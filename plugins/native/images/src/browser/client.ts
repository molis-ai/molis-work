import type { RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import { codeOf, statusOf, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { icon, mountPluginStage, renderButton, renderPageHead, renderPreActionFacts } from "@molis-ai/molis-work-plugin-sdk/ui";
import { IMAGES_DIRECTORY_TOPIC } from "../constants.js";
import { listFailure, paintList, paintResult, showCompose } from "./history.js";
import { ensureContext, loadJobs, readJob, readSubmission, rememberJob } from "./jobs.js";
import { loadModels, pickModel, pickSize, syncModel } from "./models.js";
import { createPage, firstCharacters, jobTitle, promptText, type ImageJob, type ImagesHost, type ImagesPage } from "./page.js";

const uiText = globalThis.t;

/** One optional parameter: the values the picked model takes as choices (drawn by models.ts), or words of the person's own. */
const parameterField = (name: "size" | "ratio", labelKey: string, placeholderKey: string): string => `
              <div class="images-field" data-images-${name}-field hidden><span id="images-${name}-label">${uiText(labelKey)}</span>
                <div class="mw-choice-group images-choices" role="radiogroup" aria-labelledby="images-${name}-label" data-images-${name}-options hidden></div>
                <input class="mw-input" data-images-${name} autocomplete="off" aria-labelledby="images-${name}-label" placeholder="${uiText(placeholderKey)}"><small data-images-${name}-help>${uiText("images.compose.size-help")}</small></div>`;

/** Where an image service is set up, once for everything that makes pictures. */
const modelSettings = (labelKey: string, variant: "primary" | "secondary"): string => renderButton({ href: "/settings/models", label: uiText.text(labelKey), variant });

function mountImagesWorkbench(root: HTMLElement): void {
  mountPluginStage(root, {
    label: uiText.text("images.page.title"), dataset: "images",
    body: `
      <div class="plugin-stage-list mw-stage-list mw-stage-tree" data-images="directory">
        ${renderPageHead({ directory: true, title: uiText.text("images.directory.name"), more: { id: "images-page-more", help: true },
          actions: renderButton({ label: uiText.text("images.history.refresh"), icon: "refresh", iconOnly: true, variant: "ghost", attrs: { "data-images-refresh": "", title: uiText.text("images.history.refresh") } })
            + renderButton({ label: uiText.text("images.compose.new"), icon: "plus", variant: "primary", attrs: { "data-images-new": "" } }) })}
        <div class="mw-empty" data-images-history-empty hidden><span class="mw-empty__mark">${icon("image")}</span><strong>${uiText("images.history.empty")}</strong><p>${uiText("images.history.empty-help")}</p><p data-placement-target></p></div>
        <div class="mw-empty" data-images-directory-model-empty hidden><span class="mw-empty__mark">${icon("link")}</span><strong>${uiText("images.service.connect-title")}</strong><p>${uiText("images.service.connect-help")}</p><p data-placement-target></p>${modelSettings("images.service.connect", "primary")}</div>
        <div class="images-history-failed" role="alert" data-images-history-failed hidden><span class="mw-empty__mark">${icon("circle-alert")}</span><p class="images-note" data-images-list-note hidden></p></div>
        <div data-images-rows></div>
        <button type="button" class="mw-btn mw-btn--ghost" data-images-older hidden>${uiText("images.history.older")}</button>
      </div>
      <div class="plugin-stage-workspace" data-images-workspace hidden>
        <header class="plugin-stage-detail-bar">
          <button class="plugin-stage-back" type="button" data-images-back aria-label="${uiText("images.history.back")}" title="${uiText("images.history.back")}">${icon("chevron-right")}</button>
          <div class="plugin-stage-about">
            <h1 data-images-title>${uiText("images.compose.new")}</h1>
            <span data-placement-slot data-placement-saved="off"></span>
          </div>
          <span data-images-manage>${modelSettings("images.service.manage", "secondary")}</span>
          <button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-images-refresh aria-label="${uiText("images.history.refresh")}" title="${uiText("images.history.refresh")}">${icon("refresh")}</button>
        </header>
        <p class="images-note images-status-note" role="status" aria-live="polite" data-images-note hidden></p>
        <div class="images-workspace-body">
          <form class="images-compose" data-images-compose>
            <div class="images-model-empty" data-images-model-empty hidden><strong>${uiText("images.service.connect-title")}</strong><p>${uiText("images.service.connect-help")}</p>${modelSettings("images.service.connect", "primary")}</div>
            <label class="images-field" data-images-model-field hidden><span>${uiText("images.service.model")}</span>
              <select class="mw-select" data-images-model></select>
              <small class="images-note" role="status" data-images-model-reselect hidden>${uiText("images.service.choose-another")}</small>
              <small class="images-note is-error" role="status" data-images-model-unavailable hidden>${uiText("images.error.connection-unavailable")}</small></label>
            <label class="images-field"><span>${uiText("images.compose.prompt")}</span><textarea class="mw-textarea images-prompt" data-images-prompt data-fit rows="7" required placeholder="${uiText("images.compose.example")}"></textarea></label>
            <div class="images-parameters">
              ${parameterField("size", "images.compose.size", "images.compose.size-placeholder")}
              ${parameterField("ratio", "images.compose.ratio", "images.compose.ratio-placeholder")}
            </div>
            ${renderPreActionFacts({
              heading: uiText.text("images.compose.before-action"),
              attrs: { "data-images-submit-facts": true, hidden: true },
              rows: [{ tone: "warn", icon: "sparkles", text: uiText.text("images.compose.cost") }],
            })}
            <p class="images-note" role="status" data-images-pending-note hidden>${uiText("images.compose.pending-help")}</p>
            <div class="images-submit-row" data-images-submit-row><button class="mw-btn mw-btn--primary" type="submit" data-images-generate disabled>${uiText("images.compose.generate")}</button></div>
            <p class="images-note" data-images-project-note hidden>${uiText("images.compose.project")}</p>
          </form>
          <section class="images-result" aria-label="${uiText("images.result.title")}" data-images-result hidden></section>
        </div>
      </div>`,
  });
}

async function submit(page: ImagesPage): Promise<void> {
  const { s, el } = page;
  ensureContext(page);
  const model = page.pickedModel();
  if (s.submitting || !s.context || !model?.available || !el.compose.reportValidity()) return;
  const currentContext = s.context;
  const selection = { provider_id: model.provider_id, model_id: model.model_id };
  const body: Record<string, unknown> = { model: selection, prompt: promptText(el.prompt, s.originalPrompt).trim() };
  if (model.api_format === "gemini-images" && el.ratio.value.trim()) body.aspect_ratio = el.ratio.value.trim();
  if (model.api_format === "openai-images" && el.size.value.trim()) body.size = el.size.value.trim();
  const fingerprint = JSON.stringify(body);
  const prior = s.pending?.fingerprint === fingerprint ? s.pending : null;
  const choice = { ...selection, api_format: model.api_format };
  if (s.model) s.model = choice;
  s.pending = prior ?? { request_id: crypto.randomUUID(), fingerprint, model: choice };
  const pending = s.pending, version = s.draftVersion;
  const current = () => page.life.alive && currentContext === page.projectId() && s.submitting === pending;
  const release = () => {
    if (s.pending !== pending) return;
    s.pending = null;
    syncModel(page);
  };
  // Keep the key until the job is known or the person can see why starting another one may cost money.
  const unavailable = () => {
    if (s.pending !== pending || s.jobId || el.compose.hidden || page.field("workspace").hidden || version !== s.draftVersion) return;
    page.say(uiText.text("images.error.generation-unavailable"), true);
    release();
    page.saveDraft();
  };
  body.request_id = pending.request_id;
  page.saveDraft();
  s.submitting = pending;
  page.syncGenerate();
  page.say("");
  try {
    const payload = await page.request<{ job: ImageJob }>("POST", "/jobs", body, undefined, pending.request_id).catch(async error => {
      // A completed write key is refused by the Host before it reaches Images. Reconcile with a read, never a new submission.
      if (!prior || !current() || codeOf(error) !== "actions.conflict" || statusOf(error) !== 409) throw error;
      const job = await readSubmission(page, pending.request_id, current);
      return job ? { job } : null;
    });
    if (!current()) return;
    if (!payload) {
      unavailable();
      return;
    }
    release();
    if (version === s.draftVersion) {
      s.jobId = payload.job.id;
      page.expand();
    }
    rememberJob(page, payload.job);
    page.saveDraft();
    // A fast generation may already have settled during the originating page's command.
    void loadJobs(page).catch(() => undefined);
  } catch (error) {
    if (!current()) return;
    if (codeOf(error) === "images.request_unavailable") {
      unavailable();
      return;
    }
    const check = () => {
      if (currentContext === page.projectId()) void loadJobs(page).catch(() => undefined);
    };
    if (!s.jobId && !el.compose.hidden) page.showFailure(error, stepOf(error) === "check_result" ? uiText.text("images.compose.unconfirmed") : uiText.text("images.error.request"),
      undefined, { check_result: check });
    check();
  } finally {
    if (current()) {
      s.submitting = null;
      page.syncGenerate();
    }
  }
}

function installCompose(page: ImagesPage): void {
  const { life, el } = page;
  life.listen(el.compose, "input", () => { page.s.draftVersion++; page.saveDraft(); page.syncGenerate(); });
  life.listen(el.model, "change", () => pickModel(page));
  life.listen(el.compose, "submit", (event) => { event.preventDefault(); void submit(page); });
}

type Run = (page: ImagesPage, target: HTMLButtonElement, value: string) => void | Promise<void>;

/** The pressed button alone waits; leaving the page ends its request, and with it the wait. */
const whileBusy = (page: ImagesPage, target: HTMLButtonElement, work: () => Promise<void>): Promise<void> =>
  page.work.press(target, () => page.work.track(work));

async function deleteJob(page: ImagesPage, target: HTMLButtonElement, id: string): Promise<void> {
  const { s } = page;
  const currentContext = s.context;
  const job = s.selectedJob;
  if (job?.id !== id) return;
  if (job.status === "saved" && !job.revision) return page.say(uiText.text("images.error.job-changed"), true);
  const title = job.images.length ? uiText.text("images.result.delete-confirm") : uiText.text("images.result.delete-record-confirm");
  if (!await page.host.confirm({ title, confirmLabel: uiText.text("images.result.delete"), tone: "danger" })) return;
  if (!page.life.alive || currentContext !== page.projectId() || s.jobId !== id) return;
  await whileBusy(page, target, async () => {
    const query = job.revision ? `?${new URLSearchParams({ read_revision: job.revision })}` : "";
    await page.request("DELETE", `/jobs/${encodeURIComponent(id)}${query}`);
    if (!page.life.alive || currentContext !== page.projectId()) return;
    s.listSeq++;
    s.jobs = s.jobs.filter((item) => item.id !== id);
    if (s.jobId === id) showCompose(page);
    paintList(page);
    page.saveDraft();
    await loadJobs(page);
  });
}

async function cancelJob(page: ImagesPage, id: string): Promise<void> {
  const { s } = page;
  if (s.cancelling) return;
  const currentContext = s.context;
  const shown = () => paintResult(page, s.selectedJob ?? undefined);
  s.cancelling = true;
  shown();
  try {
    const payload = await page.request<{ job: ImageJob }>("POST", `/jobs/${encodeURIComponent(id)}/cancel`, {});
    if (page.life.alive && currentContext === page.projectId()) {
      rememberJob(page, payload.job);
      await loadJobs(page);
    }
  } finally {
    if (page.life.alive && currentContext === page.projectId()) {
      s.cancelling = false;
      shown();
    }
  }
}

async function editCopy(page: ImagesPage, target: HTMLButtonElement, id: string) {
  const submitted = page.s.copyDraft, selected = page.s.selectedJob;
  if (!submitted || selected?.id !== id) return;
  if (!selected.revision) return page.say(uiText.text("images.error.copy-changed"), true);
  const read_revision = selected.revision;
  const { field } = submitted, prompt = promptText(field, submitted.original);
  const context = page.projectId();
  await whileBusy(page, target, async () => {
    field.readOnly = true;
    try {
      const { job } = await page.request<{ job: ImageJob }>("POST", `/jobs/${encodeURIComponent(id)}/edit`, { prompt, read_revision });
      // A refresh or a return to this copy can replace its editor during restoration.
      // Wait for that editor's existing read so clearing also updates the baseline of the next edit.
      const current = () => page.s.copyDraft?.key === submitted.key ? page.s.copyDraft : submitted;
      let editor;
      do {
        editor = current();
        await editor.restored;
      } while (editor !== current());
      if (promptText(editor.field, editor.original) === prompt) await editor.form.clear();
      if (!page.life.alive || page.projectId() !== context) return;
      rememberJob(page, job);
      if (page.s.jobId === id) page.say(uiText.text("images.status.saved"));
    } finally { field.readOnly = false; }
  });
}

function reuse(page: ImagesPage, id: string): void {
  const { s, el } = page;
  const job = s.selectedJob?.id === id ? s.selectedJob : s.jobs.find((item) => item.id === id);
  if (!job) return;
  s.originalPrompt = job.status === "saved" ? promptText(page.field<HTMLTextAreaElement>("copy-text"), job.prompt) : job.prompt;
  el.prompt.value = s.originalPrompt;
  el.size.value = job.size || "";
  el.ratio.value = job.aspect_ratio || "";
  s.model = job.connection_id && job.api_format ? { provider_id: job.connection_id, model_id: job.model, api_format: job.api_format } : null;
  s.pending = null;
  s.ownSize = false;
  syncModel(page);
  page.say("");
  showCompose(page, true);
}

async function openJob(page: ImagesPage, id: string, quiet = false): Promise<void> {
  const { s } = page;
  const context = page.projectId();
  s.draftVersion++;
  s.jobId = id;
  const current = () => page.life.alive && context === page.projectId() && s.jobId === id;
  let job: ImageJob | null;
  try {
    job = s.jobs.find(item => item.id === id) ?? await readJob(page, id, page.life.signal);
  } catch (error) {
    if (!current()) return;
    if (statusOf(error) !== 403) throw error;
    job = null;
    quiet = false;
  }
  if (!current()) return;
  s.openerJobId = job?.id;
  if (!job) {
    showCompose(page);
    page.root.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: id } }));
    if (!quiet) page.say(uiText.text("images.history.unavailable"), true);
    return;
  }
  page.say("");
  page.expand();
  paintList(page);
  paintResult(page, job);
  page.saveDraft();
}

/** Back to the list, whoever asks: the page's own arrow, or the workbench showing the plugin's list tab. */
function leaveJob(page: ImagesPage): void {
  page.s.draftVersion++;
  page.s.jobId = "";
  page.s.selectedJob = null;
  page.s.copyDraft?.form.stop();
  page.s.copyDraft = undefined;
  page.s.resultSignature = "";
  page.publishContext(null);
  page.root.dataset.expanded = "false";
  page.field("workspace").hidden = true;
  page.saveDraft();
}

function back(page: ImagesPage): void {
  leaveJob(page);
  // A refresh can replace the original button while the editor is open.
  const id = page.s.openerJobId;
  const row = id ? page.field("rows").querySelector<HTMLButtonElement>(`[data-images-job="${CSS.escape(id)}"]`) : null;
  (row ?? page.field("new")).focus({ preventScroll: true });
}

/** The page's buttons by the attribute that names them. */
const COMMANDS: readonly { attr: string; run: Run }[] = [
  { attr: "data-images-pick-size", run: (page, _target, value) => pickSize(page, value) },
  { attr: "data-images-enlarge", run: (page, target) => {
    const image = target.querySelector("img"), job = page.s.selectedJob;
    if (image && job) window.molisPicture?.(target, { src: image.currentSrc || image.src, title: firstCharacters(jobTitle(job), 60) });
  } },
  { attr: "data-images-new", run: (page) => { page.s.openerJobId = undefined; page.say(""); showCompose(page, true); } },
  { attr: "data-images-back", run: (page) => back(page) },
  { attr: "data-images-refresh", run: (page, target) => whileBusy(page, target, async () => {
    page.say("");
    await Promise.all([loadModels(page), loadJobs(page)]);
  }) },
  { attr: "data-images-older", run: (page, target) => whileBusy(page, target, () => loadJobs(page, page.life.signal, { older: true })) },
  { attr: "data-images-job", run: (page, _target, value) => openJob(page, value) },
  { attr: "data-images-save-copy", run: editCopy },
  { attr: "data-images-reuse", run: (page, _target, value) => reuse(page, value) },
  { attr: "data-images-delete-job", run: (page, target, value) => deleteJob(page, target, value) },
  { attr: "data-images-cancel", run: (page, _target, value) => cancelJob(page, value) },
];

async function click(page: ImagesPage, event: Event): Promise<void> {
  const origin = event.target as Element | null;
  const target = origin?.closest("button");
  if (!target || target.disabled) return;
  const command = COMMANDS.find(({ attr }) => target.hasAttribute(attr));
  if (!command) return;
  try { await command.run(page, target, target.getAttribute(command.attr) ?? ""); }
  catch (error) { page.showFailure(error); }
}

function installCommands(page: ImagesPage): void {
  page.life.listen(page.root, "click", (event) => { void click(page, event); });
  page.life.listen(page.host.root, "molis-work:select-item", event => {
    const detail = (event as CustomEvent<{ itemId?: unknown; quiet?: boolean; directory?: unknown }>).detail;
    if (detail?.itemId === null) {
      if (page.s.jobId || (detail.directory && page.root.dataset.expanded === "true")) { leaveJob(page); paintList(page); }
      return;
    }
    if (typeof detail?.itemId !== "string" || !detail.itemId) return;
    event.preventDefault();
    void openJob(page, detail.itemId, detail.quiet).catch(error => page.showFailure(error, uiText.text("images.error.history")));
  });
}

async function refreshPage(page: ImagesPage, { target, signal }: RefreshEvent): Promise<void> {
  if (signal.aborted) return;
  if (target?.topics && !target.topics.some(topic => topic === "self" || topic === IMAGES_DIRECTORY_TOPIC)) return;
  ensureContext(page);
  const subjects = target?.subjects;
  const ids = subjects?.filter(subject => subject.kind === "image_job").map(subject => subject.id);
  // Both are read whatever becomes of the other, so one failure never leaves the other half of the page unread.
  const reads = await Promise.allSettled([
    subjects && page.s.modelsRead ? undefined : loadModels(page, signal),
    !ids || ids.length ? loadJobs(page, signal, { ids }) : undefined,
  ]);
  const failed = reads.find(read => read.status === "rejected");
  if (failed) throw failed.reason;
}

/** The Images page: drafts live in the browser; jobs and credentials belong to the local host. */
export function mountImages(host: ImagesHost): void {
  host.bindDirectoryPage?.({ capability_id: "images.directory.list", title: globalThis.t.text("images.directory.name"), nativeList: true });
  const { root } = host;
  const life = host.mountPluginClient(root);
  if (!life) return;
  mountImagesWorkbench(root);
  const page = createPage(host, life, root);
  installCompose(page);
  installCommands(page);
  // The stage stays as the workbench set it (its list first); the composer opens from 新建图片 or a chosen record. Since the
  // client loads when its surface opens (#150), expanding here would override the workbench's own choice.
  page.restoreDraft();
  page.syncGenerate();
  syncModel(page);
  life.own(host.onRefresh(event => refreshPage(page, event)));
  let firstVisit = true;
  life.whenVisible(signal => {
    if (!firstVisit) return;
    firstVisit = false;
    const retry = () => {
      if (signal.aborted) return;
      page.say("");
      void refreshPage(page, { trigger: "manual", signal }).catch(error => {
        if (signal.aborted) return;
        const fallback = uiText.text("images.error.request");
        if (page.field("workspace").hidden) listFailure(page, { error, fallback, retry }); else page.showFailure(error, fallback, undefined, { retry });
      });
    };
    retry();
  });
}
