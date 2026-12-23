import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { PullDetail, PullTalk } from "../pull-schemas.js";
import type { PullSend, SendAsk } from "../pull-send-schemas.js";
import { inFolder, request, type GitPage } from "./page.js";
import { canPost, lineTarget, NO_REVIEW, placeOf, type LinePlace, type ReviewDraft, type Verdict, type WritesState } from "./pull-writes-view.js";

/** What the writing needs of the page that reads: the open pull request, and drawing or reading it again. */
export interface WritingPage {
  readonly page: GitPage;
  readonly state: WritesState & { readonly workspace: string; readonly open: number | null; readonly detail: PullDetail | null; talk: PullTalk | null; readonly cardElement: { now: HTMLElement | null }; readonly asking: { now: AbortController | null } };
  current(): boolean;
  draw(): void;
  reveal(name: string): void;
  again(): Promise<void>;
}

const draftKey = (workspace: string, number: number) => `pull-review:${workspace}:${number}`;
export async function loadReview({ page, state, current }: WritingPage): Promise<void> {
  const { open } = state;
  if (open === null || !page.drafts) return;
  const kept = (await page.drafts.read<ReviewDraft>(draftKey(state.workspace, open))).value;
  if (current() && state.open === open && kept) state.review = kept;
}
function keepReview({ page, state }: WritingPage, change: Partial<ReviewDraft>): void {
  state.review = { ...state.review, ...change };
  if (state.open === null || !page.drafts) return;
  const { summary, notes, jot, verdict } = state.review, empty = !summary && !notes.length && !jot && verdict === NO_REVIEW.verdict;
  page.drafts.edit(draftKey(state.workspace, state.open), empty ? null : state.review);
}

export async function readSends({ page, state, current }: WritingPage): Promise<void> {
  const { open } = state;
  if (open === null) return;
  try { const { sends } = await request<{ sends: PullSend[] }>(page, inFolder(`/pulls/sends?number=${open}`, state.workspace)); if (current() && state.open === open) state.sends = sends; }
  catch (error) { if (!isAbort(error)) return; }
}

/** Puts what is about to go out on the platform's card at its place, and reads GitHub again once the person has decided. */
async function put(on: WritingPage, what: SendAsk, target = "", inFile = false): Promise<void> {
  const { page, state } = on, place = placeOf(what.kind, target);
  if (state.card) return;
  const asking = new AbortController();
  state.asking.now = asking; state.card = { place, stage: "asked", inFile }; state.trouble = null;
  on.draw();
  let decided = false;
  // The platform gives the place its height once the card is drawn, and more as more is written: it takes no press before it shows whole.
  const whole = new ResizeObserver(() => on.reveal("card"));
  try {
    const { send } = await request<{ send: PullSend }>(page, "/pulls/sends", "POST", { workspace_id: state.workspace, what });
    if (!on.current() || asking.signal.aborted) return;
    state.sends = state.sends.filter(one => one.id !== send.id);
    state.card = { place, stage: "shown", inFile };
    on.draw();
    const element = state.cardElement.now;
    if (!element) return;
    whole.observe(element);
    decided = (await page.host.sendCard(element, { action: "git.pulls.send", request_id: send.id }, { signal: AbortSignal.any([asking.signal, page.lifetime.signal]) })).status === "decided";
  } catch (error) {
    if (!isAbort(error)) state.trouble = { place, what: "card" };
  } finally {
    whole.disconnect();
    if (state.asking.now === asking) { state.asking.now = null; state.card = null; state.cardElement.now = null; }
  }
  if (!on.current()) return;
  if (!decided) { on.draw(); return; }
  await readSends(on);
  if (!on.current()) return;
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

async function check(on: WritingPage, id: string): Promise<void> {
  const { page, state } = on;
  if (state.checking) return;
  state.checking = id; state.trouble = null;
  on.draw();
  try {
    const { send } = await request<{ send: PullSend }>(page, "/pulls/sends/check", "POST", { workspace_id: state.workspace, id });
    if (!on.current()) return;
    state.sends = [...state.sends.filter(one => one.id !== id), ...(send.state === "sent" ? [] : [send])];
    page.heard.textContent = globalThis.t.text(send.state === "sent" ? "git.sends.arrived" : "git.sends.not-there");
    if (send.state === "sent" && send.kind === "review") keepReview(on, NO_REVIEW);
    if (send.state === "sent") await on.again();
  } catch (error) {
    const send = state.sends.find(one => one.id === id);
    if (!isAbort(error) && send) state.trouble = { place: placeOf(send.kind, send.target), what: "check" };
  }
  finally { state.checking = null; }
  if (on.current()) on.draw();
}

/** Said at once and kept; taken back when it could not be. */
async function handle(on: WritingPage, id: string): Promise<void> {
  const { page, state } = on, said = state.talk?.comments.find(comment => comment.id === id);
  if (!said || !state.talk) return;
  const handled = !said.handled, show = (to: boolean) => { if (state.talk) state.talk = { ...state.talk, comments: state.talk.comments.map(comment => comment.id === id ? { ...comment, handled: to } : comment) }; on.draw(); };
  show(handled);
  try { await request(page, "/pulls/handled", "POST", { comment_id: id, handled }); }
  catch (error) { if (on.current() && !isAbort(error)) show(!handled); }
}

/** A press on a line's number: a comment there, on one's own pull request; a note for the review, on one that asks for it. */
export function pressLine(on: WritingPage, at: LinePlace): void {
  const { state } = on, pull = state.detail;
  if (!pull || pull.state !== "open" || state.card) return;
  if (!pull.mine) {
    const kept = state.review.notes.find(note => lineTarget(note) === lineTarget(at));
    keepReview(on, { jot: { ...at, text: kept?.text ?? "" }, notes: state.review.notes.filter(note => note !== kept) });
    on.draw();
    (on.page.q("[data-git-pulls]").querySelector<HTMLTextAreaElement>("[data-pull-jot]"))?.focus({ preventScroll: true });
    on.reveal("jot");
    return;
  }
  void put(on, { kind: "line", number: pull.number, head_sha: pull.head_sha, ...at }, lineTarget(at)).then(() => undefined);
}

/** What the person does to write. Answers whether the press was one of these. */
export function writing(on: WritingPage, name: string, value: string, inFile: boolean): boolean {
  const { state } = on, pull = state.detail;
  if (!pull) return false;
  const { number, head_sha } = pull, thread = state.talk?.threads.find(one => one.id === value);
  switch (name) {
    case "reply": if (thread?.comment_id) void put(on, { kind: "reply", number, thread_id: thread.id, comment_id: thread.comment_id }, thread.id, inFile); return true;
    case "settle": if (thread) void put(on, { kind: "settle", number, thread_id: thread.id, resolved: !thread.resolved }, thread.id, inFile); return true;
    case "comment": void put(on, { kind: "comment", number }); return true;
    case "handle": void handle(on, value); return true;
    case "rerun": void put(on, { kind: "rerun", number, job_id: Number(value) }, value); return true;
    case "merge": void put(on, { kind: "merge", number, head_sha, method: value as "merge" | "squash" | "rebase" }); return true;
    case "review": { const { verdict, summary, notes } = state.review; void put(on, { kind: "review", number, head_sha, verdict, summary, notes: [...notes] }); return true; }
    case "check-send": void check(on, value); return true;
    case "verdict": keepReview(on, { verdict: value as Verdict }); on.draw(); return true;
    case "jot-keep": { const { jot, notes } = state.review; if (jot?.text.trim()) keepReview(on, { notes: [...notes, { ...jot, text: jot.text.trim() }], jot: null }); on.draw(); return true; }
    case "jot-close": keepReview(on, { jot: null }); on.draw(); return true;
    case "note-edit": case "note-drop": {
      const note = state.review.notes.find(one => lineTarget(one) === value);
      if (note) keepReview(on, { notes: state.review.notes.filter(one => one !== note), ...(name === "note-edit" ? { jot: note } : {}) });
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
    const post = on.page.q("[data-git-pulls]").querySelector<HTMLButtonElement>("[data-pull-do=review]");
    if (post) post.disabled = !canPost(on.state.review);
  } else if (field.matches("[data-pull-jot]") && on.state.review.jot) keepReview(on, { jot: { ...on.state.review.jot, text: field.value } });
}
