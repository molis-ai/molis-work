import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { PullDetail, PullFixes, PullSend, PullTalk, SendAsk } from "../schemas.js";
import { inFolder, request, type GitPage } from "./page.js";
import { canPost, folded, lineTarget, NO_REVIEW, notKnown, placeOf, reviewOut, type LinePlace, type Note, type ReviewDraft, type Verdict, type WritesState } from "./pull-writes-view.js";

/** What the writing needs of the page that reads: the open pull request, and drawing or reading it again. */
export interface WritingPage {
  readonly page: GitPage;
  readonly state: WritesState & { readonly fixes: PullFixes | null; readonly workspace: string; readonly open: number | null; readonly detail: PullDetail | null; talk: PullTalk | null; readonly cardElement: { now: HTMLElement | null }; readonly asking: { now: AbortController | null } };
  current(): boolean;
  /** `atOnce`: also while a pointer is down, for the platform's card to have its place. */
  draw(atOnce?: boolean): void;
  reveal(name: string): void;
  again(): Promise<void>;
}

const draftKey = (workspace: string, number: number) => `pull-review:${workspace}:${number}`;
const reviewNoteKey = (note: LinePlace) => "\0" + JSON.stringify(["note", `git-pull-note:${lineTarget(note)}`]);

/** Carry typed PR review text under `fields`/`original` in team spaces so T7 revocation recovers only trusted typed deltas. */
function withReviewTeamFields(page: GitPage, review: ReviewDraft): ReviewDraft {
  const { fields: _fields, original: _original, ...clean } = review;
  if (!page.drafts?.teamRecovery) return clean;
  const fields: Record<string, string> = { summary: clean.summary };
  const original: Record<string, string> = { summary: "" };
  for (const note of clean.notes) {
    const key = reviewNoteKey(note);
    fields[key] = note.text;
    original[key] = "";
  }
  if (clean.jot) {
    const key = reviewNoteKey(clean.jot);
    fields[key] = clean.jot.text;
    original[key] = "";
  }
  return { ...clean, fields, original };
}

export async function loadReview({ page, state, current }: WritingPage): Promise<void> {
  const { open } = state;
  if (open === null || !page.drafts) return;
  const kept = (await page.drafts.read<ReviewDraft>(draftKey(state.workspace, open))).value;
  if (current() && state.open === open && kept) {
    const { fields: _fields, original: _original, ...clean } = kept;
    state.review = clean;
  }
}
function keepReview({ page, state }: WritingPage, change: Partial<ReviewDraft>): void {
  const { fields: _fields, original: _original, ...rest } = state.review;
  state.review = { ...rest, ...change, at: Date.now() + state.clock };
  if (state.open === null || !page.drafts) return;
  const { summary, notes, jot, verdict } = state.review, empty = !summary && !notes.length && !jot && verdict === NO_REVIEW.verdict;
  page.drafts.edit(draftKey(state.workspace, state.open), empty ? null : withReviewTeamFields(page, state.review));
}

/** Reads what is not known to be there yet. Answers whether it could be read: that it could not is not the same as nothing being left. */
export async function readSends(on: WritingPage): Promise<boolean> {
  const { page, state } = on, { open } = state;
  if (open === null) return false;
  try {
    const { sends, now } = await request<{ sends: PullSend[]; now: string }>(page, inFolder(`/pulls/sends?number=${open}`, state.workspace));
    if (!on.current() || state.open !== open) return false;
    state.clock = Date.parse(now) - Date.now();
    state.sends = sends.filter(one => one.state !== "sent");
    state.posted = sends.find(one => one.kind === "review" && one.state === "sent") ?? null;
    return true;
  } catch { return false; }
}
/**
 * A review that went out while the person was elsewhere is not a draft any more. What they wrote since is, and so is what only this window has:
 * the one that went out may have been written in another.
 */
export function clearPosted(on: WritingPage): void {
  const { posted, review } = on.state;
  if (!posted?.wrote || review.at === undefined || review.at > Date.parse(posted.attempted_at!)) return;
  const gone = posted.wrote, out = (note: Note) => gone.notes.some(one => lineTarget(one) === lineTarget(note) && one.text === note.text.trim());
  const notes = review.notes.filter(note => !out(note)), summary = review.summary.trim() === gone.summary ? "" : review.summary;
  const jot = review.jot && (out(review.jot) || !review.jot.text.trim() && !review.jot.was) ? null : review.jot;
  keepReview(on, notes.length || summary || jot ? { notes, summary, jot } : NO_REVIEW);
}

/** Puts what is about to go out on the platform's card at its place, and reads GitHub again once the person has decided. */
async function put(on: WritingPage, what: SendAsk, target = "", inFile = false): Promise<void> {
  const { page, state } = on, place = placeOf(what.kind, target);
  if (state.card) return;
  const asking = new AbortController();
  state.asking.now = asking; state.card = { place, stage: "asked", inFile }; state.trouble = null;
  on.draw();
  let decided = false, sending: PullSend | null = null;
  // The platform gives the place its height once the card is drawn, and more as more is written: it takes no press before it shows whole.
  const whole = new ResizeObserver(() => on.reveal("card"));
  try {
    const { send } = await request<{ send: PullSend }>(page, "/pulls/sends", "POST", { workspace_id: state.workspace, what });
    if (!on.current() || asking.signal.aborted) return;
    sending = send;
    state.sends = state.sends.filter(one => one.id !== send.id);
    state.card = { place, stage: "shown", inFile };
    on.draw(true);
    const element = state.cardElement.now;
    if (!element) return;
    whole.observe(element);
    decided = (await page.host.sendCard(element, { action: "git.pulls.send", request_id: send.id }, { signal: AbortSignal.any([asking.signal, page.lifetime.signal]) })).status === "decided";
  } catch (error) {
    if (!isAbort(error)) {
      // The last one from here may still be on its way, pressed in another window: then that is what is said, with what to do about it.
      await readSends(on);
      if (!state.sends.some(one => one.kind === what.kind && one.target === target && one.state !== "waiting")) state.trouble = { place, what: "card" };
    }
  } finally {
    whole.disconnect();
    if (state.asking.now === asking) { state.asking.now = null; state.card = null; state.cardElement.now = null; }
  }
  if (!on.current()) return;
  const behind = state.behind;
  state.behind = false;
  if (!decided) { on.draw(); if (behind) await on.again(); return; }
  const { open } = state, read = await readSends(on);
  if (!on.current() || state.open !== open) return;
  // Not knowing what became of it is not having sent it: it is looked for before anything is said or cleared.
  if (!read && sending) state.sends = [...state.sends.filter(one => one.id !== sending!.id), { ...sending, state: "unknown", problem: null }];
  // Not known to be there, it can still have to be sent again: the review stays as it was written.
  const held = state.sends.some(one => one.kind === what.kind && one.target === target);
  if (!held && what.kind === "review") keepReview(on, NO_REVIEW);
  // What went out stands here in a moment, once it is read back; until then the place says so.
  const sent = held || state.card ? null : { place, stage: "sent" as const, inFile };
  if (sent) state.card = sent;
  on.draw();
  await on.again();
  if (sent && state.card === sent) { state.card = null; if (on.current()) on.draw(); }
}

/** The person went on to something else: what they wrote on the card is kept by the platform for the next time it is opened. */
export function putAway(state: WritingPage["state"]): void { state.asking.now?.abort(); state.asking.now = null; state.card = null; state.cardElement.now = null; }

const heardOf = (send: PullSend) => { const said = document.createElement("p"); said.innerHTML = notKnown(send); return said.textContent; };
async function check(on: WritingPage, id: string, absent = false): Promise<void> {
  const { page, state } = on, { open } = state, here = () => on.current() && state.open === open;
  if (state.checking) return;
  state.checking = id; state.trouble = null;
  on.draw();
  try {
    const { send } = await request<{ send: PullSend }>(page, "/pulls/sends/check", "POST", { id, ...(absent ? { absent } : {}) });
    // The person went on to another pull request: what it holds, the review being written there too, is not what this is about.
    if (!here()) return;
    state.sends = [...state.sends.filter(one => one.id !== id), ...(send.state === "sent" ? [] : [send])];
    page.heard.textContent = send.state === "sent" ? globalThis.t.text("git.sends.arrived") : send.state === "waiting" ? send.problem ? globalThis.t.text("git.sends.not-there") : "" : heardOf(send);
    if (send.state === "sent" && send.kind === "review") keepReview(on, NO_REVIEW);
    if (send.state === "sent") await on.again();
  } catch (error) {
    const send = state.sends.find(one => one.id === id);
    if (here() && !isAbort(error) && send) state.trouble = { place: placeOf(send.kind, send.target), what: "check" };
  }
  finally { if (state.open === open) state.checking = null; }
  if (here()) on.draw();
}

/** Said at once and kept; taken back when it could not be. */
async function handle(on: WritingPage, id: string): Promise<void> {
  const { page, state } = on, said = state.talk?.comments.find(comment => comment.id === id);
  const { handling } = state;
  if (!said || !state.talk || handling.get(id) === "pending") return;
  const handled = !said.handled, show = (to: boolean) => { if (state.talk) state.talk = { ...state.talk, comments: state.talk.comments.map(comment => comment.id === id ? { ...comment, handled: to } : comment) }; on.draw(); };
  handling.set(id, "pending");
  show(handled);
  try {
    await request(page, "/pulls/handled", "POST", { comment_id: id, handled });
    handling.delete(id);
    if (on.current() && state.handling === handling) show(handled);
  } catch (error) {
    if (isAbort(error)) handling.delete(id); else handling.set(id, "failed");
    if (on.current() && state.handling === handling) show(!handled);
  }
}

/** A press on a line's number: a comment there, on one's own pull request; a note for the review, on one that asks for it. */
export function pressLine(on: WritingPage, at: LinePlace): void {
  const { state } = on, pull = state.detail;
  if (!pull || pull.state !== "open" || state.card) return;
  if (!pull.mine) {
    // What went out with the last review is not known yet: a note now would be taken for part of it.
    if (reviewOut(state)) return;
    const target = lineTarget(at);
    if (state.review.jot?.commit !== pull.head_sha || lineTarget(state.review.jot) !== target) {
      const { notes } = folded(state.review), kept = notes.find(note => lineTarget(note) === target && note.commit === pull.head_sha);
      keepReview(on, { notes: notes.filter(note => note !== kept), jot: { ...at, text: kept?.text ?? "", commit: pull.head_sha, ...(kept ? { was: kept } : {}) } });
      on.draw();
    }
    (on.page.q("[data-git-pulls]").querySelector<HTMLTextAreaElement>("[data-pull-jot]"))?.focus({ preventScroll: true });
    on.reveal("jot");
    return;
  }
  void put(on, { kind: "line", number: pull.number, head_sha: pull.head_sha, ...at }, lineTarget(at)).then(() => undefined);
}

/** What the person does to write. Answers whether the press was one of these. */
/** What changes the review being written. */
const OF_THE_REVIEW = new Set(["review", "verdict", "jot-keep", "jot-close", "note-edit", "note-drop", "moved-still", "moved-drop", "moved-sum"]);
export function writing(on: WritingPage, name: string, value: string, inFile: boolean): boolean {
  const { state } = on, pull = state.detail;
  if (!pull) return false;
  if (OF_THE_REVIEW.has(name) && reviewOut(state)) return true;
  const { number, head_sha } = pull, thread = state.talk?.threads.find(one => one.id === value);
  switch (name) {
    case "reply": {
      // Fixed and pushed: the reply says so to begin with, and where.
      const done = state.fixes?.fixes.find(fix => fix.kind === "thread" && fix.target === value)?.commit;
      if (thread?.comment_id) void put(on, { kind: "reply", number, thread_id: thread.id, comment_id: thread.comment_id, ...(done?.pushed ? { text: globalThis.t.text("git.fix.reply", { commit: done.id.slice(0, 8) }) } : {}) }, thread.id, inFile);
      return true;
    }
    case "settle": if (thread) void put(on, { kind: "settle", number, thread_id: thread.id, resolved: !thread.resolved }, thread.id, inFile); return true;
    case "comment": void put(on, { kind: "comment", number }); return true;
    case "handle": void handle(on, value); return true;
    case "rerun": void put(on, { kind: "rerun", number, job_id: Number(value) }, value); return true;
    case "merge": void put(on, { kind: "merge", number, head_sha, method: value as "merge" | "squash" | "rebase" }); return true;
    case "review": {
      keepReview(on, folded(state.review));
      const { verdict, summary } = state.review, notes = state.review.notes.map(({ commit: _commit, ...note }) => note);
      if (!canPost(state.review, head_sha)) on.draw(); else void put(on, { kind: "review", number, head_sha, verdict, summary, notes });
      return true;
    }
    case "check-send": case "absent-send": void check(on, value, name === "absent-send"); return true;
    case "verdict": keepReview(on, { verdict: value as Verdict }); on.draw(); return true;
    case "jot-keep": if (state.review.jot?.text.trim()) keepReview(on, folded(state.review)); on.draw(); return true;
    // Left as it was before: a new note goes, one that was kept stands again.
    case "jot-close": { const { jot, notes } = state.review; keepReview(on, { notes: jot?.was ? [...notes, jot.was] : notes, jot: null }); on.draw(); return true; }
    case "note-edit": case "note-drop": {
      const review = name === "note-edit" ? folded(state.review) : state.review, note = review.notes.find(one => lineTarget(one) === value && one.commit === head_sha);
      if (note) keepReview(on, { notes: review.notes.filter(one => one !== note), ...(name === "note-edit" ? { jot: { ...note, was: note } } : {}) });
      on.draw();
      return true;
    }
    case "moved-still": case "moved-drop": case "moved-sum": {
      const review = folded(state.review), note = review.notes.find(one => lineTarget(one) === value && one.commit !== head_sha), rest = review.notes.filter(one => one !== note);
      if (note) keepReview(on, { notes: name === "moved-still" ? [...rest, { ...note, commit: head_sha }] : rest, jot: null, ...(name === "moved-sum" ? { summary: [review.summary.trimEnd(), `\`${note.path}:${note.line}\` ${note.text}`].filter(Boolean).join("\n\n") } : {}) });
      on.draw();
      return true;
    }
  }
  return false;
}
/** What is typed is kept as it is typed, and the page is not drawn again under the person's hands. */
export function written(on: WritingPage, field: HTMLTextAreaElement): void {
  if (field.matches("[data-pull-summary]")) {
    keepReview(on, { summary: field.value });
  } else if (field.matches("[data-pull-jot]") && on.state.review.jot) keepReview(on, { jot: { ...on.state.review.jot, text: field.value } });
  else return;
  const post = on.page.q("[data-git-pulls]").querySelector<HTMLButtonElement>("[data-pull-do=review]"), pull = on.state.detail;
  if (post && pull) post.disabled = !canPost(on.state.review, pull.head_sha);
}
