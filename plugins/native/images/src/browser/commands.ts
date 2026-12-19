import { editConnection, loadConnections, openConnections, paintConn, paintConnections, pickSize, syncParameters, usePreset } from "./connections.js";
import { statusOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { firstCharacters } from "./dom.js";
import { loadJobs, readJob, rememberJob } from "./jobs.js";
import { paintList, showCompose } from "./list.js";
import { paintResult } from "./result.js";
import type { ImageApiFormat, ImageJob, ImagesPage } from "./types.js";

const uiText = globalThis.t;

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

const refresh: Run = (page, target) => whileBusy(page, target, async () => {
  page.say("");
  await Promise.all([loadConnections(page), loadJobs(page)]);
});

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
  { attr: "data-images-refresh", run: refresh },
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

export function installCommands(page: ImagesPage): void {
  page.life.listen(page.root, "click", (event) => { void click(page, event); });
  page.life.listen(page.host.root, "molis-work:select-item", event => {
    const detail = (event as CustomEvent<{ itemId?: unknown; quiet?: boolean }>).detail;
    if (detail?.itemId === null) { if (page.s.jobId) { leaveJob(page); paintList(page); } return; }
    if (typeof detail?.itemId !== "string" || !detail.itemId) return;
    event.preventDefault();
    void openJob(page, detail.itemId, detail.quiet).catch(error => page.showFailure(error, uiText.text("images.error.history")));
  });
}
