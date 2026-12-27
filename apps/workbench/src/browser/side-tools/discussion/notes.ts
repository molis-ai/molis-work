import { icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ImConclusionHead, ImMessage } from "@molis-ai/molis-work-contracts/services/im";
import type { Drafts, NoteSource } from "./drafts.js";
import type { Sender } from "./outgoing.js";
import type { Room } from "./room.js";
import { el, formatTime, wordsOf, type DiscussionState } from "./room-state.js";

/** What writing a conclusion needs from the discussion around it. */
export interface NoteActions {
  submit: Sender["submit"];
  selectTarget: Room["selectTarget"];
  roomPath: Room["roomPath"];
  follow(threadId: string, messageId: string, from: { message: string; act: string }): void;
  setError(message: string): void;
  paintNotices(): void;
  /** Keeps a message this far below the top edge of the messages, wherever they were going. */
  hold(message: ImMessage, offset: number): void;
  /** While something waits for this person's approval, the page's one main button is that one. */
  yieldPrimary(): void;
  /** A conclusion was saved here: it is the newest version before the room says so. */
  saved(message: ImMessage): void;
  /** Reads the discussion again, which says whether it can be reached. */
  recheck(): void;
  /** Another page of the discussion makes room for it. */
  leaveStep(): void;
}
export interface Recorder {
  record(message: ImMessage): void;
  /** `settle`: it was open until now, and what is written settles it. */
  revise(message: ImMessage, settle?: boolean): void;
  resume(name: string): void;
  /** Bring the open draft back into view without taking focus. */
  reveal(): void;
  paint(): void;
  leave(): void;
  /** How many steps of the way back lead to the conclusion being written; none while it is itself in view. */
  away(): number;
}
declare global {
  var molisWorkNote: { createRecorder(state: DiscussionState, drafts: Drafts, actions: NoteActions): Recorder } | undefined;
}

/** What was said, not a conclusion about it: only that can be a source. */
export const canCite = (message: ImMessage) => !message.conclusion && !message.shared_reply?.conclusion;
export const sourceOf = ({ id, sequence, thread_id }: ImMessage): NoteSource => ({ id, sequence, threadId: thread_id ?? "" });
export const sourceLine = (message: ImMessage) =>
  (message.author?.display_name || "") + " · " + formatTime(message.created_at) + "  " + wordsOf(message);

/** The first version is just that it was settled; which one it is matters once there are more. */
const kindOf = ({ open, version }: { open: boolean; version: number }) => {
  const { t } = globalThis;
  if (version === 1) return t.text(open ? "workbench.discussion.question-label" : "workbench.discussion.settled");
  return open ? t.text("workbench.discussion.question-version", { version }) : t.text("workbench.discussion.conclusion-version", { version });
};
type Follow = (threadId: string, messageId: string, act: string) => void;
/** A line that leads to another message of the discussion. */
function lead(cls: string, act: string, text: string, go: () => void) {
  const button = el("button", cls, text);
  button.type = "button";
  button.dataset.discussionAct = act;
  button.addEventListener("click", go);
  return button;
}

/** Says that a message holds or shares a conclusion, which version, and whether it is still open. */
export function conclusionKind({ conclusion, shared_reply }: ImMessage): HTMLElement[] {
  const version = conclusion ?? shared_reply?.conclusion;
  if (!version) return [];
  const kind = el("p", "mw-disc-conclusion-kind");
  kind.innerHTML = icon(version.open ? "circle" : "check");
  kind.append(kindOf(version));
  kind.toggleAttribute("data-open", version.open);
  return [kind];
}

/** What a message says of the conclusion it holds or shares: above its words, and below them. What came later is painted apart. */
export function conclusionParts(message: ImMessage, follow: Follow): { above: HTMLElement[]; below: HTMLElement[] } {
  const { conclusion } = message,
    version = conclusion ?? message.shared_reply?.conclusion;
  if (!version) return { above: [], below: [] };
  const next = el("div", "mw-disc-conclusion-next"),
    below: HTMLElement[] = [next];
  next.dataset.conclusionNext = "";
  if (conclusion) {
    const sources = el("details", "mw-disclosure mw-disc-conclusion-sources");
    sources.append(
      el("summary", "", globalThis.t.text("workbench.discussion.conclusion-sources", { count: conclusion.sources.length })),
      ...conclusion.sources.map((source) =>
        lead("mw-disc-msg-quote mw-disc-reference mw-disc-source-line", "source-" + source.id, sourceLine(source), () =>
          follow(source.thread_id || "", source.id, "source-" + source.id),
        ),
      ),
    );
    below.unshift(sources);
  }
  return { above: conclusionKind(message), below };
}

/** Whether this is what the conclusion says now: only that can be revised. */
export const isNewest = ({ conclusion }: ImMessage, state: DiscussionState): boolean =>
  Boolean(conclusion) && (state.conclusions?.get(conclusion!.conclusion_id)?.version ?? 0) <= conclusion!.version;

/** Rows stay as they were drawn; whether a newer version came since is said again when that changes. */
export function paintNext(
  row: HTMLElement,
  message: ImMessage,
  state: DiscussionState,
  follow: Follow,
): void {
  const host = row.querySelector<HTMLElement>(":scope > [data-conclusion-next]"),
    { conclusion } = message,
    version = conclusion ?? message.shared_reply?.conclusion;
  if (!host || !version) return;
  const head = state.conclusions?.get(version.conclusion_id),
    later: ImConclusionHead | null = head && head.version > version.version ? head : null,
    drawn = later ? String(later.version) : head ? "newest" : "";
  if (host.dataset.conclusionNext === drawn && host.childElementCount) return;
  const held = host.contains(document.activeElement);
  host.dataset.conclusionNext = drawn;
  const parts: HTMLElement[] = [];
  if (later) {
    const { version, thread_id, message_id } = later;
    parts.push(
      lead("mw-disc-conclusion-lead", "later", globalThis.t.text("workbench.discussion.conclusion-later", { version }), () =>
        follow(thread_id || "", message_id, "later"),
      ),
    );
  } else {
    const from = conclusion?.revises;
    if (from)
      parts.push(
        lead(
          "mw-disc-conclusion-lead",
          "revised-from",
          globalThis.t.text("workbench.discussion.conclusion-revised-from", { version: from.version }),
          () => follow(message.thread_id || "", from.message_id, "revised-from"),
        ),
      );
  }
  host.replaceChildren(...parts);
  host.hidden = !parts.length;
  if (held) (host.querySelector("button") ?? row.querySelector("button"))?.focus({ preventScroll: true });
}

/** Writing one is fetched by the first time someone does. */
export function createNotes(state: DiscussionState, drafts: Drafts, actions: NoteActions) {
  let recorder: Recorder | null = null,
    loading: Promise<Recorder> | undefined;
  const load = () =>
    (loading ??= new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "/assets/molis-work-note.js";
      script.onload = () => resolve((recorder = globalThis.molisWorkNote!.createRecorder(state, drafts, actions)));
      script.onerror = () => {
        script.remove();
        loading = undefined;
        reject(new Error("Conclusion client did not load"));
      };
      document.head.append(script);
    }));
  const start = async (run: (recorder: Recorder) => void) => {
    const { target } = state;
    try {
      const ready = recorder ?? (await load());
      // Gone to another conversation while it was fetched: nothing opens there.
      if (target !== state.target || !state.booted) return;
      actions.leaveStep();
      run(ready);
    } catch {
      actions.setError(globalThis.t.text("workbench.discussion.request-failed"));
    }
  };
  return {
    record: (message: ImMessage) => void start((it) => it.record(message)),
    revise: (message: ImMessage, settle = false) => void start((it) => it.revise(message, settle)),
    resume: (name: string) => void start((it) => it.resume(name)),
    reveal: () => recorder?.reveal(),
    paint: () => recorder?.paint(),
    leave: () => recorder?.leave(),
    away: () => recorder?.away() ?? 0,
  };
}
export type Notes = ReturnType<typeof createNotes>;
