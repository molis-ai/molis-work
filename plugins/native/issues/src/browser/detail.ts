import type { UiReturnOutcome } from "@molis-ai/molis-work-plugin-sdk";
import { codeOf, isAbort, readStoredJson, statusOf, stepOf, writeStoredJson } from "@molis-ai/molis-work-plugin-sdk/browser";
import { dateArg, renderResumePrompt } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { UiRequestFailure } from "@molis-ai/molis-work-contracts/platform/ui";
import { kindLabel } from "./list.js";
import { invalidNamingNote, issueNote, type IssueNote } from "./note.js";
import type {
  CaptureWait, CreatedIssue, Current, EditorData, Issue, IssueImage, IssuesHost, IssuesPage,
  NamedResult, PageReport, Pending, QuestionResult, ReviewJob, SavedResult, TitledResult,
} from "./types.js";

const t = globalThis.t;
const VIA_KEYS: Record<string, string> = { assistant: "issues.via.assistant", manual: "issues.via.manual", mcp: "issues.via.mcp" };
/** The step each kind of held thing was stopped at: a capture waits to be named, a record being edited to be sorted again. */
const RETURN_STEP = { capture: "organize", issue: "review" } as const;
const UNSENT = "molis:issue-unsent";

export const isPending = (current: Current | null): current is Pending => current !== null && !("version" in current);
const isUnreadable = (error: unknown) => { const status = statusOf(error); return status === 404 || status === 403; };

// Keep the last submission in this frame only. The stored draft carries field names, never a second copy of the words or images.
const submitted = new WeakMap<Pending, EditorData>();
const fields = ["title", "type", "description", "images"] as const;
const differs = (left: EditorData, right: EditorData, key: keyof EditorData) =>
  left[key] !== right[key] && (key !== "images" || JSON.stringify(left.images) !== JSON.stringify(right.images));

const draftValues = (item: Pending): EditorData => ({
  title: item.card?.title ?? "", type: item.card?.type ?? "", description: item.text, images: item.images,
});

export function retainDraft(page: IssuesPage): void {
  const { current } = page.state;
  if (!isPending(current)) return;
  const data = page.values(), initial = submitted.get(current);
  const previous = initial ?? draftValues(current);
  current.edited = fields.filter(key => (!initial && current.edited?.includes(key)) || differs(data, previous, key));
  const { title, type, description, images } = data;
  current.text = description;
  current.images = images;
  current.card = { title, type };
  page.remember();
}

export function reportUnreadable(page: IssuesPage, id: string, error: unknown, quiet = false): void {
  const status = statusOf(error);
  if (!isUnreadable(error)) throw error;
  if (!quiet || status === 403) {
    molisWorkRequest.show(page.el.gone, error, status === 404 ? t.text("issues.detail.missing") : t.text("issues.error.failed"));
    page.el.gone.hidden = false;
  }
  page.el.root.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: id } }));
}

/** The saved record may have changed while the editor kept the person's original version. */
export async function returnToSavedIssue(page: IssuesPage, issue: Issue): Promise<void> {
  page.show(issue);
  await page.refreshDetail(page.scope.signal);
}

/** One record, or one capture that needs the person: reading it, editing it, saving it, and going back to the list. */
export function installDetail(page: IssuesPage): void {
  const { el, state, $ } = page;

  page.fill = (data) => {
    el.titleInput.value = data.title || "";
    page.pick(data.type);
    el.detailInput.value = data.text ?? data.description ?? "";
    state.edits = data.images || [];
    page.paint();
  };
  page.mode = () => {
    $("view").hidden = state.editing;
    el.editor.hidden = !state.editing;
    $("edit").hidden = $("delete").hidden = state.editing;
    $("cancel").textContent = page.draft() ? t.text("issues.editor.discard") : t.text("issues.editor.cancel");
    if (!page.draft()) { page.primary("save"); page.primary("redo", false); }
    if (state.editing) page.scope.frame(() => { page.fit(el.titleInput); page.fit(el.detailInput); });
  };
  const draw = (issue: Issue) => {
    $("type").textContent = kindLabel(issue.type);
    $("when").textContent = t.text("issues.detail.date", { time: dateArg(issue.created_at, "datetime") });
    $("title").textContent = issue.title;
    $("text").textContent = issue.description;
    $("view-shots").innerHTML = page.shots(issue.images, false);
    const recordedOn = issue.context?.page?.title;
    $("source").textContent = [recordedOn && t.text("issues.detail.recorded-on", { page: recordedOn }), VIA_KEYS[issue.entered_via] ? t.text(VIA_KEYS[issue.entered_via]!) : issue.entered_via,
      issue.version > 1 && t.text("issues.detail.edited-on", { time: dateArg(issue.updated_at, "datetime") })].filter(Boolean).join(" · ");
  };
  page.show = (issue) => {
    void page.stopReview();
    state.current = issue;
    state.editing = false;
    page.flag();
    el.root.dataset.expanded = "true";
    el.home.hidden = true;
    el.detail.hidden = false;
    el.gone.hidden = true;
    draw(issue);
    page.mode();
    $("page").scrollTop = 0;
    $("back").focus();
  };
  page.refreshDetail = async signal => {
    const current = state.current, epoch = state.readEpoch;
    if (!current || isPending(current) || state.editing || state.saving) return;
    const stillReading = () => !signal.aborted && page.scope.alive && state.current === current && state.readEpoch === epoch && !state.editing && !state.saving;
    try {
      const latest = await page.read(current.id, signal);
      if (stillReading() && latest.version !== current.version) { state.current = latest; draw(latest); }
    } catch (error) {
      if (!stillReading()) return;
      if (!isUnreadable(error)) throw error;
      state.rows = state.rows.filter(row => row.id !== current.id);
      await page.back(signal);
      if (!signal.aborted && page.scope.alive && !state.current) reportUnreadable(page, current.id, error);
    }
  };
  const leave = async () => {
    if (isPending(state.current)) retainDraft(page);
    else if (state.editing && Object.keys(page.changed()).length) return page.confirm(t.text("issues.editor.leave-title"), t.text("issues.editor.leave-text"), t.text("issues.editor.leave-ok"));
    return true;
  };
  page.open = async (id) => {
    if (state.saving) return;
    const epoch = ++state.readEpoch;
    if (state.editing && state.current?.id === id) return;
    const active = () => page.scope.alive && epoch === state.readEpoch && !state.saving;
    const item = state.pending.find((entry) => entry.id === id);
    if (item) {
      if (item.state === "organizing") { page.toast(t.text("issues.detail.still-organizing")); return; }
      if (!await leave() || !active() || !state.pending.includes(item)) return;
      void page.stopReview();
      state.current = item;
      state.editing = true;
      page.fill(item.card ? { ...item, ...item.card } : item);
      page.flag(item.note, item.missingShots, item.failure, item.kind === "question" || item.kind === "pick");
      el.root.dataset.expanded = "true";
      el.home.hidden = true;
      el.detail.hidden = false;
      page.mode();
      // Asked for a fact: the words come first and Issue tries again. Failed: name it by hand.
      const asked = item.kind === "question";
      page.primary("redo", asked);
      page.primary("save", !asked);
      if (asked) { el.detailInput.focus(); el.detailInput.setSelectionRange(el.detailInput.value.length, el.detailInput.value.length); } else el.titleInput.focus();
      return;
    }
    try {
      const issue = await page.read(id);
      if (active() && await leave() && active()) page.show(issue);
    } catch (error) { if (active()) throw error; }
  };
  page.back = async (signal = page.scope.signal) => {
    const current = state.current;
    if (!await leave() || current !== state.current) return;
    void page.stopReview();
    const id = current?.id;
    ++state.readEpoch;
    state.current = null;
    state.editing = false;
    el.detail.hidden = true;
    el.root.dataset.expanded = "false";
    el.home.hidden = false;
    page.render();
    page.listSettled(() => (el.list.querySelector<HTMLElement>('[data-issue-id="' + CSS.escape(id || "") + '"]') ?? el.desc).focus());
    if (state.dirtyRows.size) {
      const ids = state.dirtyRows;
      state.dirtyRows = new Set();
      await page.refreshList(signal, ids);
    }
  };
  page.save = async () => {
    if (state.saving || state.importing || !state.editing) return;
    await page.stopReview();
    const data = page.values(), focus = document.activeElement as HTMLElement | null;
    const hasTitle = Boolean(data.title.trim());
    if (!hasTitle || !data.type) {
      page.flag(t.text(hasTitle ? "issues.editor.need-type" : data.type ? "issues.editor.need-title" : "issues.editor.need-title-type"));
      (hasTitle ? el.editor.querySelector<HTMLElement>("[data-type]") : el.titleInput)?.focus();
      return;
    }
    const target = state.current;
    if (!target) return;
    const patch = isPending(target) ? {} : page.changed();
    if (!isPending(target) && !Object.keys(patch).length) { await returnToSavedIssue(page, target); return; }
    const saveButton = $<HTMLButtonElement>("save");
    state.saving = el.editor.inert = saveButton.disabled = true;
    try {
      if (isPending(target)) { await page.keep(target, data); return; }
      const issue = await page.api<Issue>("update", { id: target.id, ...patch });
      state.rows = state.rows.map((row) => (row.id === issue.id ? issue : row));
      page.show(issue);
      page.toast(t.text("issues.editor.saved"));
    } finally {
      state.saving = el.editor.inert = saveButton.disabled = false;
      if (state.editing) focus?.focus();
    }
  };
}

/**
 * Saved records: Issue suggests a title and type for what is in the editor (`issues.suggest_name`, ISSUE-51) and fills
 * them in; nothing is written until the person saves, through the editor's versioned Save. A late answer is dropped (ISSUE-49).
 */
export function installReview(page: IssuesPage): void {
  const { state, scope, $ } = page;
  page.stopReview = async () => {
    const job = state.review;
    state.review = null;
    job?.controller.abort();
    $<HTMLButtonElement>("redo").disabled = false;
  };
  page.reviewIssue = async () => {
    if (state.review || state.importing) return;
    const data = page.values();
    if (!data.description.trim() && !data.images.length) { page.flag(t.text("issues.composer.need-words")); return; }
    const record = state.current;
    const controller = new AbortController();
    const job: ReviewJob = { target: record, data, controller };
    const reported = record && "context" in record ? record.context.page : null;
    state.review = job;
    $<HTMLButtonElement>("redo").disabled = true;
    page.flag(t.text("issues.review.working"));
    const active = () => state.review === job && state.current === job.target && state.editing && scope.alive;
    let result: NamedResult | QuestionResult;
    try {
      const signal = typeof AbortSignal.any === "function" ? AbortSignal.any([scope.signal, controller.signal]) : controller.signal;
      result = await page.api<NamedResult | QuestionResult>("suggest-name", { description: data.description, images: data.images, ...(reported ? { page: { url: reported.url, title: reported.title } } : {}) }, signal);
    } catch (error) {
      if (isAbort(error) || !active()) return;
      await page.stopReview();
      const code = codeOf(error);
      if (code === "issues.model_reply_invalid") page.flag(invalidNamingNote(error), false, error);
      else if (stepOf(error) === "open_model_settings") page.flag(issueNote("issues.review.model-down"), false, error);
      else page.flag(t.text("issues.review.failed"), false, error);
      return;
    }
    if (!active()) return;
    await page.stopReview();
    if (JSON.stringify(page.values()) !== JSON.stringify(data) || state.importing) { page.flag(t.text("issues.review.changed")); return; }
    if (result.status === "named") { page.fill({ ...data, title: result.title, type: result.type ?? data.type }); page.fit(page.el.titleInput); page.flag(t.text("issues.review.done")); }
    else page.flag(t.text("issues.review.need-more", { question: result.question }), false, undefined, true);
  };
}

/**
 * The model settings, and back (specs/draft-and-return §4). A capture Issue could not name, or a record it could not sort again,
 * hands its trip through `host.returns.go` and offers the platform's resume prompt once when back with a model.
 */
export function installReturns(page: IssuesPage): void {
  const { el, scope } = page;
  scope.listen(el.root, "click", (event) => {
    const link = (event.target as Element).closest<HTMLElement>('a[data-molis-failure-step="open_model_settings"]');
    const target = link && heldBy(page, link);
    if (!target) return;
    event.preventDefault();
    page.run(() => goForModel(page, target));
  });
  page.run(async () => {
    const outcome = await page.host.returns.arrived();
    if (outcome) await onReturn(page, outcome);
  });
}

function heldBy(page: IssuesPage, link: HTMLElement): Current | null {
  const { el, state } = page;
  if (link.closest("[data-issue-flag]")) return state.current;
  const id = link.closest("li")?.querySelector<HTMLElement>("[data-issue-id]")?.dataset.issueId;
  return el.list.contains(link) && id ? state.pending.find((item) => item.id === id) ?? null : null;
}

async function goForModel(page: IssuesPage, target: Current): Promise<void> {
  const kind = isPending(target) ? "capture" : "issue";
  if (isPending(target)) { if (page.state.current === target) retainDraft(page); else page.remember(); }
  let outcome: UiReturnOutcome;
  try {
    outcome = await page.host.returns.go({ kind: "model" }, { object: { kind, id: target.id }, step: RETURN_STEP[kind] });
  } catch (error) {
    if (isAbort(error)) return;
    throw new Error(t.text("issues.error.failed"));
  }
  await onReturn(page, outcome);
}

async function onReturn(page: IssuesPage, outcome: UiReturnOutcome): Promise<void> {
  const { state } = page;
  const object = outcome.carry.object;
  if (outcome.status !== "ready" || !object) return;
  const current = state.current, here = current?.id === object.id;
  if (!here && state.editing) return;
  if (object.kind === "capture" && outcome.carry.step === RETURN_STEP.capture) {
    const item = state.pending.find((entry) => entry.id === object.id);
    if (!item || item.state !== "attention") return;
    if (current !== item) await page.open(item.id);
    if (state.current === item) offerResume(page, () => page.redo(item));
  } else if (object.kind === "issue" && outcome.carry.step === RETURN_STEP.issue) {
    if (!current || isPending(current) || !here || !state.editing) {
      await page.open(object.id);
      const opened = state.current;
      if (!opened || isPending(opened) || opened.id !== object.id) return;
      state.editing = true;
      page.fill(opened);
      page.mode();
    }
    offerResume(page, () => page.reviewIssue());
  }
}

function offerResume(page: IssuesPage, step: () => Promise<void>): void {
  page.flag();
  const holder = document.createElement("div");
  holder.dataset.issueResume = "";
  holder.innerHTML = renderResumePrompt({ title: t.text("issues.resume.model-ready"), resume: t.text("issues.resume.organize"), dismiss: t.text("issues.resume.dismiss") });
  page.$("flag").before(holder);
  holder.querySelector<HTMLElement>("[data-resume-prompt=resume]")?.focus({ preventScroll: true });
  holder.addEventListener("click", (event) => {
    const choice = (event.target as Element | null)?.closest<HTMLElement>("[data-resume-prompt]")?.dataset.resumePrompt;
    if (!choice) return;
    holder.remove();
    if (choice === "resume") page.run(step);
    else page.el.detailInput.focus();
  });
}

type StoredPending = Omit<Pending, "images">;

// Only a reported page's two fields belong in a draft; never save private module or stylesheet URLs.
function whereReported(host: IssuesHost): PageReport | null {
  try {
    const page = host.page?.();
    if (!page || typeof page !== "object" || !("url" in page) || !("title" in page)) return null;
    const { url, title } = page;
    if (url !== null && typeof url !== "string" || title !== null && typeof title !== "string") return null;
    return { url, title };
  } catch { return null; }
}

function storedPending(): StoredPending[] {
  const stored = readStoredJson<unknown>(UNSENT, []);
  return Array.isArray(stored) ? stored as StoredPending[] : [];
}

function failureNote(error: unknown): IssueNote {
  const code = codeOf(error);
  if (stepOf(error) === "check_result") return issueNote("issues.capture.unconfirmed");
  if (stepOf(error) === "open_model_settings") return issueNote("issues.capture.model-down");
  if (code === "actions.timeout") return issueNote("issues.capture.timed-out");
  if (code === "issues.model_reply_invalid") return invalidNamingNote(error);
  return issueNote("issues.capture.failed");
}

function splitToken(created: CreatedIssue): { record: Issue; token?: string } {
  const { creation_token: token, ...record } = created;
  return token ? { record, token } : { record };
}

function dropPending(page: IssuesPage, item: Pending): void {
  page.state.pending = page.state.pending.filter((entry) => entry !== item);
}

function prependSaved(page: IssuesPage, issue: Issue): void {
  page.state.rows = [issue, ...page.state.rows.filter((row) => row.id !== issue.id)];
  page.state.fresh = issue.id;
}

function markAttention(page: IssuesPage, item: Pending, note: IssueNote, kind: CaptureWait = "failed"): void {
  item.state = "attention";
  item.note = note;
  item.kind = kind;
  page.render();
}

function prepareDraft(page: IssuesPage, draftId: string, description: string, images: IssueImage[], reported: PageReport | null) {
  return page.api("prepare", { draft_id: draftId, description, images, ...(reported ? { page: reported } : {}) });
}

async function releaseDraft(page: IssuesPage, item: Pending): Promise<Issue | null> {
  await page.api("cancel-capture", { draft_id: item.id });
  try { return await page.read(item.id); } catch (error) {
    if (statusOf(error) !== 404) throw error;
    return null;
  }
}

/** Refresh can replace the record object while a deletion is awaiting confirmation. */
export async function leaveRemovedIssue(page: IssuesPage, id: string): Promise<void> {
  const { state } = page;
  state.rows = state.rows.filter(row => row.id !== id);
  if (state.current?.id === id && !state.editing && !state.saving) await page.back();
  else page.render();
}

function withoutSubmitted(items: IssueImage[], submittedImages: IssueImage[]): IssueImage[] {
  const left = items.slice();
  for (const sent of submittedImages) {
    const index = left.findIndex(image => image.name === sent.name && image.data_url === sent.data_url);
    if (index >= 0) left.splice(index, 1);
  }
  return left;
}

async function undoCapture(page: IssuesPage, issue: Issue, item: Pending, creationToken: string): Promise<void> {
  const { el, state } = page;
  await page.api("discard", { id: issue.id, creation_token: creationToken });
  await leaveRemovedIssue(page, issue.id);
  const empty = () => !el.desc.value && !state.importing;
  if (!empty() || state.images.length || state.restoring) { page.toast(t.text("issues.capture.undone")); return; }
  // The other view may have started another report since this page last read the composer.
  // Keep the only remaining copy of the pictures in this frame if local storage fails.
  let restore = false, failed = false;
  state.restoring = true;
  page.ready();
  try {
    await page.pictures(items => {
      restore = !items.length && empty();
      return restore ? item.images : items;
    }, { undoOnFailure: false });
    if (restore && !empty()) {
      restore = false;
      if (item.images.length) await page.pictures(items => withoutSubmitted(items, item.images));
    }
  } catch (error) {
    if (isAbort(error)) return;
    failed = true;
  } finally { state.restoring = false; page.paint(); }
  if (restore && empty()) {
    el.desc.value = item.text;
    page.composerDraft.save();
    page.paint();
    page.fit(el.desc);
    if (!state.current) el.desc.focus();
  }
  page.toast(failed ? t.text("issues.capture.undone-unsaved") : restore ? t.text("issues.capture.undone-restored") : t.text("issues.capture.undone"));
}

async function closeEditor(page: IssuesPage): Promise<void> {
  page.state.current = null;
  page.state.editing = false;
  await page.back();
}

// The shell rejects a longer notice together with its Undo. Never shorten the person's title.
function recordedMessage(title: string): string {
  const message = t.text("issues.capture.recorded", { title });
  return message.length <= 4_000 ? message : t.text("issues.editor.saved");
}

function showSavedCapture(page: IssuesPage, item: Pending, created: CreatedIssue): void {
  const { record, token } = splitToken(created);
  dropPending(page, item);
  prependSaved(page, record);
  page.render();
  page.toast(recordedMessage(record.title), token ? () => undoCapture(page, record, item, token) : undefined);
}

async function settleCapture(page: IssuesPage, item: Pending, created: CreatedIssue, original?: Pending): Promise<void> {
  const { record, token } = splitToken(created);
  dropPending(page, item);
  prependSaved(page, record);
  await closeEditor(page);
  page.toast(recordedMessage(record.title), original && token ? () => undoCapture(page, record, original, token) : undefined);
}

/** A lost reply confirms only the original submission. Review later edits on the saved record before writing any of them. */
async function recoverCapture(page: IssuesPage, item: Pending, saved: Issue, data: EditorData, inspect = false): Promise<void> {
  const missing = item.edited?.includes("images") && item.missingShots && !data.images.length;
  const edits = fields.filter(key => item.edited?.includes(key) && !(key === "images" && missing) && differs(data, saved, key));
  const changed = edits.length || missing;
  if (!changed && !inspect) return settleCapture(page, item, saved);
  dropPending(page, item);
  // The record may be older than the first page. Re-read its position when returning to the list.
  page.state.dirtyRows.add(saved.id);
  page.render();
  page.show(saved);
  if (!changed) return;
  page.state.editing = true;
  page.fill({ ...saved, ...Object.fromEntries(edits.map(key => [key, data[key]])) });
  page.mode();
  page.flag(t.text("issues.capture.review-edits"), missing);
}

async function organizeCapture(page: IssuesPage, item: Pending, handOver?: () => Promise<void>): Promise<void> {
  const { state, scope } = page;
  submitted.set(item, { title: "", type: "", description: item.text, images: item.images });
  item.state = "organizing";
  delete item.note;
  delete item.failure;
  page.render();
  const live = () => scope.alive && item.state === "organizing" && state.pending.includes(item);
  // Start the next composer draft before another paste can append to the pictures already sent.
  if (handOver) {
    try { await handOver(); }
    catch (error) {
      if (!isAbort(error) && live()) markAttention(page, item, issueNote("issues.shots.draft-unsaved"));
      return;
    }
    if (!live()) return;
  }
  try {
    await prepareDraft(page, item.id, item.text, item.images, item.page);
    const result = await page.api<SavedResult | QuestionResult | TitledResult>("name-draft", { draft_id: item.id });
    if (!live()) return;
    if (result.status === "saved") showSavedCapture(page, item, result.issue);
    else if (result.status === "needs_type") { item.card = { title: result.title, type: "" }; markAttention(page, item, issueNote("issues.capture.pick-type"), "pick"); }
    else markAttention(page, item, issueNote("issues.review.need-more", { question: result.question }), "question");
  } catch (error) {
    if (isAbort(error) || !live()) return;
    // The answer was lost on the way back: the record may be there already.
    if (stepOf(error) === "check_result") {
      const already = await page.read(item.id).catch(() => null);
      if (already) { showSavedCapture(page, item, already); return; }
    }
    item.failure = error;
    markAttention(page, item, failureNote(error));
  }
}

/**
 * A capture in the background. Sending hands the words and screenshots to a draft the Issue plugin keeps, then asks
 * Issue to name and save it (`issues.name_draft`, ISSUE-50); the save can be undone, so nobody confirms it first.
 */
export function installCapture(page: IssuesPage): void {
  const { el, state, host } = page;
  page.remember = () => {
    const others = storedPending().filter((entry) => !state.held.has(entry.id));
    state.held = new Set(state.pending.map((item) => item.id));
    writeStoredJson(UNSENT, [...others, ...state.pending.map(({ images, state: _state, failure, ...entry }) => {
      const failed = failure as UiRequestFailure | undefined;
      return { ...entry, shots: images.length, failure: failed && { callId: failed.callId, recovery: failed.recovery } };
    })]);
  };
  page.submit = async () => {
    if (state.importing || state.restoring || (!el.desc.value.trim() && !state.images.length)) return;
    const item: Pending = { id: crypto.randomUUID(), text: el.desc.value, images: state.images, page: whereReported(host) };
    state.pending.unshift(item);
    state.fresh = item.id;
    page.remember();
    el.desc.value = "";
    state.images = [];
    void page.composerDraft.clear();
    page.paint();
    page.fit(el.desc);
    el.desc.focus();
    const handOver = () => page.pictures(items => withoutSubmitted(items, item.images));
    await organizeCapture(page, item, item.images.length ? handOver : undefined);
  };
  // A list refresh can miss this record on a later page, and the held row hides its saved counterpart.
  page.checkCapture = async item => {
    const id = item.id, epoch = ++state.readEpoch;
    const active = () => page.scope.alive && epoch === state.readEpoch && !state.saving && !state.importing
      && (!state.current || state.current === item) && item.id === id && state.pending.includes(item);
    let saved: Issue;
    try { saved = await page.read(id); }
    catch (error) { if (active()) throw error; return; }
    if (active()) await recoverCapture(page, item, saved, state.current ? page.values() : draftValues(item), true);
  };
  page.keep = async (item, data) => {
    const already = await releaseDraft(page, item);
    if (already) return recoverCapture(page, item, already, data);
    // Retain the request identity before dispatch: a lost receipt is checked before another write.
    if (!item.manual) item.id = crypto.randomUUID();
    submitted.set(item, data);
    Object.assign(item, { manual: true, restored: false, edited: [], text: data.description, images: data.images, card: { title: data.title, type: data.type } });
    page.remember();
    await prepareDraft(page, item.id, data.description, data.images, item.page);
    const issue = await page.api<CreatedIssue>("capture", { draft_id: item.id, title: data.title, type: data.type });
    await settleCapture(page, item, issue, item);
  };
  // Going back and reopening the same object starts a new edit, even with identical fields.
  const watchDraft = (item: Pending, data: EditorData) => {
    const id = item.id, epoch = ++state.readEpoch;
    return () => {
      if (!page.scope.alive || state.current !== item || state.saving || state.readEpoch !== epoch || item.id !== id || !state.pending.includes(item)) return false;
      const now = page.values();
      if (!state.importing && !fields.some(key => differs(data, now, key))) return true;
      page.flag(t.text("issues.review.changed"));
      return false;
    };
  };
  page.redo = async (item) => {
    if (state.current !== item || state.importing || state.saving) return;
    const data = page.values(), { description: text, images: shot } = data;
    if (!text.trim() && !shot.length) { page.flag(t.text("issues.composer.need-words")); return; }
    const current = watchDraft(item, data);
    const already = await releaseDraft(page, item);
    if (!current()) return;
    if (already) return recoverCapture(page, item, already, data);
    const next: Pending = { id: crypto.randomUUID(), text, images: shot, page: item.page };
    state.pending[state.pending.indexOf(item)] = next;
    await closeEditor(page);
    await organizeCapture(page, next);
  };
  page.abandon = async (item) => {
    if (state.current !== item || state.saving) return;
    const current = watchDraft(item, page.values());
    if (!await page.confirm(t.text("issues.capture.abandon-title"), t.text("issues.capture.abandon-text"), t.text("issues.editor.discard")) || !current()) return;
    const already = await releaseDraft(page, item);
    if (!current()) return;
    if (already) return settleCapture(page, item, already);
    dropPending(page, item);
    await closeEditor(page);
    page.toast(t.text("issues.capture.abandoned"));
  };
  for (const entry of storedPending()) {
    state.held.add(entry.id);
    state.pending.push({ ...entry, images: [], restored: true, state: "attention", kind: entry.kind || "failed",
      note: entry.note || issueNote("issues.capture.unfinished"), missingShots: entry.missingShots || Boolean(entry.shots) });
  }
}
