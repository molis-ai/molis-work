import type { RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import { statusOf, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { icon, mountPluginStage, renderChoice, renderCollapsible, renderPreActionFacts } from "@molis-ai/molis-work-plugin-sdk/ui";
import { IMAGES_DIRECTORY_TOPIC } from "../constants.js";
import { askAccount, editConnection, installConnections, loadConnections, openConnections, paintConn, paintConnections, pickSize, syncParameters, syncSaving, usePreset } from "./connections.js";
import { listFailure, paintList, paintResult, showCompose } from "./history.js";
import { ensureContext, loadJobs, readJob, rememberJob } from "./jobs.js";
import { createPage, firstCharacters, type ImageApiFormat, type ImageConnection, type ImageJob, type ImagesHost, type ImagesPage } from "./page.js";

const uiText = globalThis.t;

/** One optional parameter: the values the picked model takes as choices (drawn by connections.ts), or words of the person's own. */
const parameterField = (name: "size" | "ratio", labelKey: string, placeholderKey: string): string => `
              <div class="images-field" data-images-${name}-field hidden><span id="images-${name}-label">${uiText(labelKey)}</span>
                <div class="mw-choice-group images-choices" role="radiogroup" aria-labelledby="images-${name}-label" data-images-${name}-options hidden></div>
                <input class="mw-input" data-images-${name} autocomplete="off" aria-labelledby="images-${name}-label" placeholder="${uiText(placeholderKey)}"><small data-images-${name}-help>${uiText("images.compose.size-help")}</small></div>`;

function mountImagesWorkbench(root: HTMLElement): void {
  mountPluginStage(root, {
    label: uiText.text("images.page.title"), dataset: "images",
    body: `
      <div class="plugin-stage-list mw-stage-list mw-stage-tree" data-images="directory">
        <header class="plugin-stage-chrome">
          <button class="mw-btn mw-btn--ghost tree-create" type="button" data-images-new>${icon("plus")}<span>${uiText("images.compose.new")}</span></button>
          <button class="mw-btn mw-btn--ghost" type="button" data-images-refresh>${icon("refresh")}<span>${uiText("images.history.refresh")}</span></button>
        </header>
        <div class="mw-empty" data-images-history-empty hidden><span class="mw-empty__mark">${icon("image")}</span><strong>${uiText("images.history.empty")}</strong><p>${uiText("images.history.empty-help")}</p><p data-placement-target></p></div>
        <div class="mw-empty" data-images-directory-connection-empty hidden><span class="mw-empty__mark">${icon("link")}</span><strong>${uiText("images.service.connect-title")}</strong><p>${uiText("images.service.connect-help")}</p><p data-placement-target></p><button class="mw-btn mw-btn--primary" type="button" data-images-connections>${uiText("images.service.connect")}</button></div>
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
          <button class="mw-btn mw-btn--secondary" type="button" data-images-connections>${uiText("images.service.manage")}</button>
          <button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-images-refresh aria-label="${uiText("images.history.refresh")}" title="${uiText("images.history.refresh")}">${icon("refresh")}</button>
        </header>
        <p class="images-note images-status-note" role="status" aria-live="polite" data-images-note hidden></p>
        <div class="images-workspace-body">
          <form class="images-compose" data-images-compose>
            <div class="images-connection-empty" data-images-connection-empty hidden><strong>${uiText("images.service.connect-title")}</strong><p>${uiText("images.service.connect-help")}</p><button class="mw-btn mw-btn--primary" type="button" data-images-connections>${uiText("images.service.connect")}</button></div>
            <p class="images-note is-error" data-images-service-unavailable role="status" hidden></p>
            <div data-images-connected hidden>
              <label class="images-field-label">${uiText("images.service.model")}</label>
              <details class="images-service-menu" data-images-service-menu>
                <summary class="mw-btn mw-btn--secondary"><span data-images-service-label></span>${icon("chevron-down")}</summary>
                <div class="images-service-options" role="group" aria-label="${uiText("images.service.model")}" data-images-service-options></div>
              </details>
            </div>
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
            <div class="images-submit-row"><button class="mw-btn mw-btn--primary" type="submit" data-images-generate disabled>${uiText("images.compose.generate")}</button></div>
            <div class="images-connection-need" data-images-connection-need hidden></div>
            <p class="images-note" data-images-project-note hidden>${uiText("images.compose.project")}</p>
          </form>
          <section class="images-result" aria-label="${uiText("images.result.title")}" data-images-result hidden></section>
        </div>
      </div>
      <dialog class="mw-dialog images-connections-dialog" data-images-dialog aria-label="${uiText("images.service.title")}">
        <form data-images-connection-form>
          <header class="images-dialog-header"><h2>${uiText("images.service.title")}</h2><button class="mw-btn mw-btn--ghost" type="button" data-images-dialog-close>${uiText("images.service.close")}</button></header>
          <div class="images-dialog-body">
            <p class="images-help">${uiText("images.service.help")}</p>
            <div class="images-saved-connections" role="group" aria-label="${uiText("images.service.saved-list")}" data-images-saved-connections></div>
            <fieldset class="images-connection-fields" data-images-connection-fields>
              <legend data-images-connection-heading>${uiText("images.service.add")}</legend>
              <div class="images-field"><span id="images-preset-label">${uiText("images.service.pick")}</span>
                <div class="mw-choice-group" role="group" aria-labelledby="images-preset-label">${renderChoice({ label: uiText.text("images.service.custom"), attrs: { "data-images-preset": "custom" } })}</div>
                <small class="images-offer" data-images-offer></small></div>
              <div class="images-field"><span>${uiText("images.account.label")}</span><small data-images-key-help>${uiText("images.account.key-help")}</small></div><a href="/settings/connections?connector=model-api">${uiText("images.account.open-connectors")}</a>
              ${renderCollapsible({
                summary: uiText.text("images.service.advanced"), className: "images-advanced", attrs: { "data-images-advanced": true },
                body: `
                <label class="images-field"><span>${uiText("images.service.name")}</span><input class="mw-input" name="connection_name" data-images-connection-name required autocomplete="off"></label>
                <div class="images-field"><span>${uiText("images.service.format")}</span><div class="images-protocols" role="group" aria-label="${uiText("images.service.format")}"><button class="mw-btn mw-btn--secondary" type="button" data-images-format="openai-images" aria-pressed="true">${uiText("images.service.format-openai")}</button><button class="mw-btn mw-btn--secondary" type="button" data-images-format="gemini-images" aria-pressed="false">${uiText("images.service.format-gemini")}</button></div></div>
                <label class="images-field"><span>${uiText("images.service.url")}</span><input class="mw-input" name="base_url" data-images-connection-url type="url" required autocomplete="off"></label>
                <label class="images-field"><span>${uiText("images.service.model-name")}</span><input class="mw-input" name="model" data-images-connection-model required autocomplete="off"></label>
              ` })}
            </fieldset>
          </div>
          <footer class="images-dialog-footer"><p class="images-note" role="status" data-images-connection-note hidden></p><div class="images-actions"><button class="mw-btn mw-btn--ghost" type="button" data-images-add-connection>${uiText("images.service.add-another")}</button><button class="mw-btn mw-btn--primary" type="submit" data-images-save-connection>${uiText("images.service.save")}</button></div></footer>
        </form>
      </dialog>`,
  });
}

/**
 * The picked service has no usable key: the platform's connection card asks for one (`askAccount`). Connected, the same generation is
 * submitted once more (the request id of the same words, so it starts one job); cancelled, the words stay as they were. Generating has
 * no confirmation of its own, so none is added.
 */
async function needKey(page: ImagesPage, connection: ImageConnection): Promise<void> {
  try {
    const connected = await askAccount(page, connection);
    if (connected === null || !page.life.alive) return;
    if (!connected) { page.say(uiText.text("images.compose.key-cancelled")); return; }
    // Still the same service: generated once more (should it still have no key, submit finds this card's place taken and stops).
    if (page.s.cid === connection.id) await submit(page);
  } catch (error) {
    if ((error as Error).name !== "AbortError") page.showFailure(error);
  }
}

async function submit(page: ImagesPage): Promise<void> {
  const { s, el } = page;
  ensureContext(page);
  const connection = page.pickedConn();
  if (s.submitting || !s.context || !connection || !el.compose.reportValidity()) return;
  if (connection.available === false) { await needKey(page, connection); return; }
  const currentContext = s.context;
  const body: Record<string, unknown> = { connection_id: connection.id, prompt: el.prompt.value.trim() };
  if (connection.api_format === "gemini-images" && el.ratio.value.trim()) body.aspect_ratio = el.ratio.value.trim();
  if (connection.api_format === "openai-images" && el.size.value.trim()) body.size = el.size.value.trim();
  const fingerprint = JSON.stringify(body);
  if (!s.pending || s.pending.fingerprint !== fingerprint) s.pending = { request_id: crypto.randomUUID(), fingerprint };
  body.request_id = s.pending.request_id;
  page.saveDraft();
  s.submitting = true;
  page.syncGenerate();
  page.say("");
  try {
    const payload = await page.request<{ job: ImageJob }>("POST", "/jobs", body, undefined, s.pending.request_id);
    if (!page.life.alive || currentContext !== page.projectId()) return;
    s.pending = null;
    s.jobId = payload.job.id;
    page.expand();
    rememberJob(page, payload.job);
    page.saveDraft();
    // A fast generation may already have settled during the originating page's command.
    void loadJobs(page).catch(() => undefined);
  } catch (error) {
    if (currentContext !== page.projectId()) return;
    const check = () => {
      if (currentContext === page.projectId()) void loadJobs(page).catch(() => undefined);
    };
    page.showFailure(error, stepOf(error) === "check_result" ? uiText.text("images.compose.unconfirmed") : uiText.text("images.error.request"),
      undefined, { check_result: check });
    check();
  } finally {
    if (page.life.alive && currentContext === page.projectId()) {
      s.submitting = false;
      page.syncGenerate();
    }
  }
}

function installCompose(page: ImagesPage): void {
  const { life, el } = page;
  life.listen(el.compose, "input", () => { page.saveDraft(); page.syncGenerate(); });
  life.listen(el.compose, "submit", (event) => { event.preventDefault(); void submit(page); });
}

type Run = (page: ImagesPage, target: HTMLButtonElement, value: string) => void | Promise<void>;

/** The pressed button alone waits; leaving the page ends its request, and with it the wait. */
const whileBusy = (page: ImagesPage, target: HTMLButtonElement, work: () => Promise<void>): Promise<void> =>
  page.work.press(target, () => page.work.track(work));

async function deleteConnection(page: ImagesPage, target: HTMLButtonElement, id: string): Promise<void> {
  const { s } = page;
  if (!await page.host.confirm({ title: uiText.text("images.service.delete-confirm"), confirmLabel: uiText.text("images.service.delete-action"), tone: "danger" })) return;
  await whileBusy(page, target, async () => {
    try { await page.request("DELETE", `/connections/${encodeURIComponent(id)}`); }
    catch (error) { await loadConnections(page).catch(() => undefined); throw error; }
    s.loadSeq++;
    s.conns = s.conns.filter((item) => item.id !== id);
    if (s.editingId === id) editConnection(page, "");
    paintConnections(page);
    page.saveDraft();
    page.say(uiText.text("images.service.deleted"), false, "[data-images-connection-note]");
  });
}

async function deleteJob(page: ImagesPage, target: HTMLButtonElement, id: string): Promise<void> {
  const { s } = page;
  const currentContext = s.context;
  if (!await page.host.confirm({ title: uiText.text("images.result.delete-confirm"), confirmLabel: uiText.text("images.result.delete"), tone: "danger" })) return;
  await whileBusy(page, target, async () => {
    await page.request("DELETE", `/jobs/${encodeURIComponent(id)}`);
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
  const submitted = page.s.copyDraft!;
  const { field } = submitted, prompt = field.value;
  const context = page.projectId();
  await whileBusy(page, target, async () => {
    field.readOnly = true;
    try {
      const { job } = await page.request<{ job: ImageJob }>("POST", `/jobs/${encodeURIComponent(id)}/edit`, { prompt });
      // A refresh or a return to this copy can replace its editor during restoration.
      // Wait for that editor's existing read so clearing also updates the baseline of the next edit.
      const current = () => page.s.copyDraft?.key === submitted.key ? page.s.copyDraft : submitted;
      let editor;
      do {
        editor = current();
        await editor.restored;
      } while (editor !== current());
      if (editor.field.value === prompt) await editor.form.clear();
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
  el.prompt.value = job.status === "saved" ? page.field<HTMLTextAreaElement>("copy-text").value : job.prompt;
  el.size.value = job.size || "";
  el.ratio.value = job.aspect_ratio || "";
  s.cid = job.connection_id;
  s.pending = null;
  s.ownSize = false;
  syncParameters(page);
  page.say("");
  showCompose(page, true);
}

async function openJob(page: ImagesPage, id: string, quiet = false): Promise<void> {
  const { s } = page;
  const context = page.projectId();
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
  page.s.jobId = "";
  page.s.selectedJob = null;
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

/** The page's buttons by the attribute that names them; a command that edits the connection dialog waits while a save runs. */
const COMMANDS: readonly { attr: string; run: Run }[] = [
  { attr: "data-images-connections", run: (page) => openConnections(page) },
  { attr: "data-images-dialog-close", run: (page) => { if (!page.s.saving) page.el.dialog.close(); } },
  { attr: "data-images-preset", run: (page, _target, value) => { if (!page.s.saving) usePreset(page, value); } },
  { attr: "data-images-format", run: (page, _target, value) => { if (!page.s.saving) { page.s.editingFormat = value as ImageApiFormat; paintConn(page); } } },
  { attr: "data-images-add-connection", run: (page) => { if (!page.s.saving) editConnection(page, ""); } },
  { attr: "data-images-edit-connection", run: (page, _target, value) => { if (!page.s.saving) editConnection(page, value); } },
  { attr: "data-images-delete-connection", run: (page, target, value) => deleteConnection(page, target, value) },
  { attr: "data-images-use-connection", run: (page, _target, value) => { page.s.cid = value; page.s.ownSize = false; page.el.serviceMenu.open = false; syncParameters(page); page.saveDraft(); } },
  { attr: "data-images-pick-size", run: (page, _target, value) => pickSize(page, value) },
  { attr: "data-images-enlarge", run: (page, target) => {
    const image = target.querySelector("img"), job = page.s.selectedJob;
    if (image && job) window.molisPicture?.(target, { src: image.currentSrc || image.src, title: firstCharacters(job.prompt, 60) });
  } },
  { attr: "data-images-new", run: (page) => { page.s.openerJobId = undefined; page.say(""); showCompose(page, true); } },
  { attr: "data-images-back", run: (page) => back(page) },
  { attr: "data-images-refresh", run: (page, target) => whileBusy(page, target, async () => {
    page.say("");
    await Promise.all([loadConnections(page), loadJobs(page)]);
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
  const link = origin?.closest('a[href^="/settings/"]');
  if (link && page.el.dialog.contains(link)) {
    page.s.resumeConnection = page.s.cid;
    page.el.dialog.close();
    return;
  }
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
    const detail = (event as CustomEvent<{ itemId?: unknown; quiet?: boolean }>).detail;
    if (detail?.itemId === null) { if (page.s.jobId) { leaveJob(page); paintList(page); } return; }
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
  const services = !subjects || subjects.some(subject => subject.kind === "person_setting" || subject.kind === "image_connection");
  // Both are read whatever becomes of the other, so one failure never leaves the other half of the page unread.
  const reads = await Promise.allSettled([
    services ? loadConnections(page, signal) : undefined,
    !ids || ids.length ? loadJobs(page, signal, { ids }) : undefined,
  ]);
  const failed = reads.find(read => read.status === "rejected");
  if (failed) throw failed.reason;
}

/** The Images page: drafts live in the browser; jobs and credentials belong to the local host. */
export function mountImages(host: ImagesHost): void {
  const { root } = host;
  const life = host.mountPluginClient(root);
  if (!life) return;
  mountImagesWorkbench(root);
  const page = createPage(host, life, root);
  installConnections(page);
  installCompose(page);
  installCommands(page);
  // The stage stays as the workbench set it (its list first); the composer opens from 新建图片 or a chosen record. Since the
  // client loads when its surface opens (#150), expanding here would override the workbench's own choice.
  page.restoreDraft();
  page.syncGenerate();
  syncSaving(page);
  life.own(host.onRefresh(event => refreshPage(page, event)));
  let firstVisit = true;
  life.whenVisible(signal => {
    page.s.connectionCardSignal = signal;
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
