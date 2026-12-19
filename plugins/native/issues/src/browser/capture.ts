import type { UiRequestFailure } from "@molis-ai/molis-work-contracts/platform/ui";
import { codeOf, isAbort, statusOf, stepOf } from "./dom.js";
import { invalidNamingNote, issueNote, type IssueNote } from "./note.js";
import type { CaptureWait, CreatedIssue, Issue, IssuesHost, IssuesPage, PageReport, Pending, QuestionResult, SavedResult, TitledResult } from "./types.js";

const t = globalThis.t;

const UNSENT = "molis:issue-unsent";

type Stored = Omit<Pending, "images"> & { shots?: number };

/** A write to this device's storage that cannot be kept still leaves the page working. */
export function remembered(write: () => void): void {
  try { write(); } catch { return; }
}

// A packaged view also receives its loading configuration here. Only a reported page's two fields
// belong in a draft. In particular the package's private module and stylesheet URLs must never be saved.
const where = (host: IssuesHost): PageReport | null => {
  try {
    const page = host.page?.();
    if (!page || typeof page !== "object" || !("url" in page) || !("title" in page)) return null;
    const { url, title } = page;
    if (url !== null && typeof url !== "string" || title !== null && typeof title !== "string") return null;
    return { url, title };
  } catch { return null; }
};
// Unfinished captures are kept on this device as well, so leaving the page loses none of their words (pictures stay
// with the page) nor why one is waiting. Coming back, one that was saved meanwhile drops out once the list shows it.
// Another open Issue view keeps its own entries: each view replaces only the ones it holds.
const stored = (): Stored[] => {
  try { return JSON.parse(localStorage.getItem(UNSENT) || "[]") as Stored[]; } catch { return []; }
};
// Why naming did not work, as the person reads it on the row; the words and pictures are kept either way. A refusal with
// its own reason (a picture over the limit, too many unsaved captures, a model reply Issue cannot use) says it in its own
// words. The editor also shows the model's whole reply when naming failed.
const failureNote = (error: unknown) => {
  const code = codeOf(error);
  // The model settings are the fix the failure names (no model, a key or an account the provider refused).
  if (stepOf(error) === "open_model_settings") return issueNote("issues.capture.model-down");
  if (code === "actions.timeout") return issueNote("issues.capture.timed-out");
  if (code === "issues.model_reply_invalid") return invalidNamingNote(error);
  return issueNote("issues.capture.failed");
};

/**
 * A capture in the background. Sending hands the words and screenshots to a draft the Issue plugin keeps, then asks
 * Issue to name and save it (`issues.name_draft`: one call to the Host's text model inside Issue's own action, ISSUE-50);
 * the save can be undone, so nobody confirms it first. A saved record shows up in the list with Undo; anything else
 * (a question, a failure, no model) stays as a row that opens into the editor with nothing lost.
 */
export function installCapture(page: IssuesPage): void {
  const { el, state, scope, host } = page;
  page.remember = () => remembered(() => {
    const others = stored().filter((entry) => !state.held.has(entry.id));
    state.held = new Set(state.pending.map((item) => item.id));
    localStorage.setItem(UNSENT, JSON.stringify([...others, ...state.pending.map(({ images, state: _state, failure, ...entry }) => {
      // Persist only the controls. The row’s own note supplies the words in the language at restore.
      const failed = failure as UiRequestFailure | undefined;
      return { ...entry, shots: images.length, failure: failed && { callId: failed.callId, recovery: failed.recovery } };
    })]));
  });
  // The row is the one place to continue (more words, a failure): opening it shows the words and pictures as they were.
  const attention = (item: Pending, note: IssueNote, kind: CaptureWait = "failed") => {
    item.state = "attention";
    item.note = note;
    item.kind = kind;
    page.render();
  };
  const drop = (item: Pending) => { state.pending = state.pending.filter((entry) => entry !== item); };
  const add = (issue: Issue) => {
    state.rows = [issue, ...state.rows.filter((row) => row.id !== issue.id)];
    state.fresh = issue.id;
  };
  // Keep the one-time creation_token strictly in the Undo closure, never in list state.
  const splitToken = (created: CreatedIssue): { record: Issue; token?: string } => {
    const { creation_token: token, ...record } = created;
    return token ? { record, token } : { record };
  };
  // Undo takes the record back while nobody has changed it using the one-time creation_token (Decision 88 / Ruling 28 D1), and returns the words to an empty composer.
  const undo = async (issue: Issue, item: Pending, creationToken: string) => {
    await page.api("discard", { id: issue.id, creation_token: creationToken });
    state.rows = state.rows.filter((row) => row.id !== issue.id);
    page.render();
    if (!el.desc.value.trim() && !state.images.length) {
      el.desc.value = item.text;
      const restored = page.pictures(() => item.images);
      page.composerDraft.save();
      page.paint();
      page.fit(el.desc);
      el.desc.focus();
      page.toast(t.text("issues.capture.undone-restored"));
      await restored;
    } else page.toast(t.text("issues.capture.undone"));
  };
  const saved = (item: Pending, created: CreatedIssue) => {
    const { record, token } = splitToken(created);
    drop(item);
    add(record);
    page.render();
    page.toast(t.text("issues.capture.recorded", { title: record.title }), token ? () => undo(record, item, token) : undefined);
  };
  // Retires an unfinished draft. It may have been saved meanwhile: then that record is the result.
  const release = async (item: Pending) => {
    await page.api("cancel-capture", { draft_id: item.id });
    try { return await page.read(item.id); } catch (error) {
      if (statusOf(error) !== 404) throw error;
      return null;
    }
  };
  const organize = async (item: Pending, prepared?: () => Promise<unknown>) => {
    item.state = "organizing";
    delete item.note;
    delete item.failure;
    page.render();
    const live = () => scope.alive && item.state === "organizing" && state.pending.includes(item);
    try {
      await page.api("prepare", { draft_id: item.id, description: item.text, images: item.images, ...(item.page ? { page: item.page } : {}) });
      await prepared?.();
      const result = await page.api<SavedResult | QuestionResult | TitledResult>("name-draft", { draft_id: item.id });
      if (!live()) return;
      if (result.status === "saved") saved(item, result.issue);
      else if (result.status === "needs_type") { item.card = { title: result.title, type: "" }; attention(item, issueNote("issues.capture.pick-type"), "pick"); }
      else attention(item, issueNote("issues.review.need-more", { question: result.question }), "question");
    } catch (error) {
      if (isAbort(error) || !live()) return;
      // The answer was lost on the way back: the record may be there already.
      if (codeOf(error) === "ui_host.outcome_unknown" || codeOf(error) === "ui_host.invalid_response") {
        const already = await page.read(item.id).catch(() => null);
        if (already) { saved(item, already); return; }
      }
      item.failure = error;
      attention(item, failureNote(error));
    }
  };
  page.submit = async () => {
    if (state.importing || state.restoring || (!el.desc.value.trim() && !state.images.length)) return;
    const item: Pending = { id: crypto.randomUUID(), text: el.desc.value, images: state.images, page: where(host) };
    // The words are kept with their row before the box empties, so closing the page now loses nothing.
    state.pending.unshift(item);
    state.fresh = item.id;
    page.remember();
    el.desc.value = "";
    state.images = [];
    void page.composerDraft.clear();
    page.paint();
    page.fit(el.desc);
    el.desc.focus();
    // The pictures leave the shared draft only once Issue holds them with the row's draft. The shared draft may have acquired more
    // images in another window since this view read it: only the ones sent are taken out.
    const handedOver = () => page.pictures(items => {
      const left = items.slice();
      for (const sent of item.images) {
        const index = left.findIndex(image => image.name === sent.name && image.data_url === sent.data_url);
        if (index >= 0) left.splice(index, 1);
      }
      return left;
    });
    try { await organize(item, handedOver); } catch (error) {
      if (isAbort(error)) return;
      item.failure = error;
      attention(item, failureNote(error));
    }
  };
  const settled = async (item: Pending, created: CreatedIssue, original?: Pending) => {
    const { record, token } = splitToken(created);
    drop(item);
    add(record);
    state.current = null;
    state.editing = false;
    await page.back();
    const canUndo = Boolean(original && token);
    page.toast(t.text("issues.capture.recorded", { title: record.title }), canUndo ? () => undo(record, original!, token!) : undefined);
  };
  page.keep = async (item, data) => {
    const already = await release(item);
    if (already) return settled(item, already);
    // Retain the request identity before dispatch: a lost receipt is checked before another write.
    if (!item.manual) item.id = crypto.randomUUID();
    Object.assign(item, { manual: true, text: data.description, images: data.images, card: { title: data.title, type: data.type } });
    page.remember();
    const id = item.id;
    await page.api("prepare", { draft_id: id, description: data.description, images: data.images, ...(item.page ? { page: item.page } : {}) });
    const issue = await page.api<CreatedIssue>("capture", { draft_id: id, title: data.title, type: data.type });
    await settled(item, issue, item);
  };
  page.redo = async (item) => {
    const text = el.detailInput.value, shot = state.edits;
    if (!text.trim() && !shot.length) { page.flag(t.text("issues.composer.need-words")); return; }
    const already = await release(item);
    if (already) return settled(item, already);
    const next: Pending = { id: crypto.randomUUID(), text, images: shot, page: item.page };
    state.pending[state.pending.indexOf(item)] = next;
    state.current = null;
    state.editing = false;
    await page.back();
    await organize(next);
  };
  page.abandon = async (item) => {
    if (!await page.confirm(t.text("issues.capture.abandon-title"), t.text("issues.capture.abandon-text"), t.text("issues.editor.discard"))) return;
    const already = await release(item);
    if (already) return settled(item, already);
    drop(item);
    state.current = null;
    state.editing = false;
    await page.back();
    page.toast(t.text("issues.capture.abandoned"));
  };
  for (const entry of stored()) {
    state.held.add(entry.id);
    state.pending.push({ ...entry, images: [], restored: true, state: "attention", kind: entry.kind || "failed",
      note: entry.note || issueNote("issues.capture.unfinished"), missingShots: entry.missingShots || Boolean(entry.shots) });
  }
}
