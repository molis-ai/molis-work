import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ImMessage, ImThread } from "@molis-ai/molis-work-contracts/services/im";
import { statusOf, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { createStore, isExcerpt, isNote, type Draft, type Drafts, type NoteDraft, type TopicDraft } from "./drafts.js";
import { titleOf, type DiscussionState } from "./room-state.js";
import { focusBox, inView } from "./steps.js";
import type { DiscussionView } from "./view.js";

/** What is asked of the service. A message of someone else is kept by identity only; words quoted from outside, and where from, are what is sent. */
export type Ask =
  | { kind: "message"; draft: Pick<Draft, "text" | "quote" | "subjects" | "excerpts"> }
  | { kind: "topic"; topic: Pick<TopicDraft, "title" | "text"> & { source: string } }
  | { kind: "share"; reply: string }
  | { kind: "conclusion"; note: Omit<NoteDraft, "sent"> };
export type Kind = Ask["kind"];

/** One of them on its way: exactly what was sent, where, and the receipt it went under. */
export interface Outgoing {
  id: string;
  path: string;
  ask: Ask;
  /**
   * `unsure`: it may or may not have arrived, and only its own receipt can tell. `refused`: it did not.
   * `confirmed`: a check found it had arrived; shown for a moment.
   */
  state: "sending" | "unsure" | "refused" | "confirmed";
  /** Asked again now. */
  asking?: boolean;
  /** It will be, by itself: until then it is still on its way. */
  soon?: boolean;
  /** Long enough on its way to be worth a line. */
  slow?: boolean;
  /** The window it was sent from said that it was on its way, and nothing after that. */
  left?: boolean;
  cause?: unknown;
  /** The page it was asked from still shows how it goes. */
  watched?(): boolean;
  /** Where the topic, the shared reply or the conclusion it made can be seen. */
  made?: { threadId: string; messageId: string };
  /** The person is being taken there, which says enough. `missed`: it could not be read, so it is said after all. */
  led?: "going" | "missed";
}
/** The service's answer: the message it wrote, or the topic. */
export type Answer = { message?: ImMessage; thread?: ImThread };

/** `feedback: "page"`: the discussion says why itself, so the box need not. */
export type SendResult = { state: "sent" } | { state: "failed"; message: string; feedback?: "page" };

/** What the one who asked does with the answer. True means the person sees it themselves, or is being taken to it. */
export interface Asker {
  watched?(): boolean;
  refused?(error: unknown): boolean;
  landed?(answer: Answer, made: Outgoing["made"]): boolean;
}

/** An answer that went missing is asked for again by itself this long after, under the same receipt; then it waits for the person. */
export const ASK_AGAIN_MS = [1_500, 6_000, 20_000];
export const SLOW_MS = 400,
  /** While a window waits for an answer it says every so often that it still does; silent for longer than this, it was closed. */
  STILL_MS = 1_000,
  ELSEWHERE_MS = 3_000,
  CONFIRMED_MS = 4_000;
export const KINDS: readonly Kind[] = ["message", "topic", "share", "conclusion"];

/**
 * The service answered that it did not take the message. The request says itself when that is not known (`check_result`: no
 * answer, or one that proves nothing) and when it was not done and can be asked again (`retry`). Anything else leaves it open.
 */
export const isRefusal = (error: unknown) => {
  const status = statusOf(error) ?? 0,
    step = stepOf(error);
  return step !== "check_result" && status >= 400 && (status < 500 || step === "retry");
};

const isSubject = (value: unknown): value is ActionSubject & { label: string } =>
  ["kind", "id", "label"].every((key) => typeof (value as Record<string, unknown> | null)?.[key] === "string");

const isAsk = (ask: Ask | undefined) => {
  if (ask?.kind === "message")
    return (
      typeof ask.draft?.text === "string" &&
      Array.isArray(ask.draft.subjects) &&
      ask.draft.subjects.every(isSubject) &&
      Array.isArray(ask.draft.excerpts) &&
      ask.draft.excerpts.every(isExcerpt)
    );
  if (ask?.kind === "topic")
    return [ask.topic?.title, ask.topic?.text, ask.topic?.source].every((part) => typeof part === "string");
  if (ask?.kind === "conclusion") return isNote(ask.note);
  return ask?.kind === "share" && typeof ask.reply === "string";
};

/** The same request every time it is asked, so the service can tell it by its receipt. */
export function requestOf(ask: Ask): Record<string, unknown> {
  if (ask.kind === "share") return { message_id: ask.reply };
  if (ask.kind === "topic") {
    const { title, text, source } = ask.topic;
    return { title: title.trim(), ...(source ? { source_message_id: source } : { body: text.trim() }) };
  }
  if (ask.kind === "conclusion") {
    const { text, open, sources, revises } = ask.note;
    return { body: text.trim(), open, source_ids: sources.map(({ id }) => id), ...(revises ? { revises_id: revises.id } : {}) };
  }
  const { text, quote, subjects, excerpts } = ask.draft;
  return {
    body: text.trim(),
    ...(quote ? { quote_id: quote.id } : {}),
    ...(subjects.length ? { subjects: subjects.map(({ kind, id }) => ({ kind, id })) } : {}),
    ...(excerpts.length ? { excerpts: excerpts.map(({ text, source }) => ({ text, source })) } : {}),
  };
}

function parse(raw: string | null): Outgoing | null {
  try {
    const { id, path, ask, state, at } = (JSON.parse(raw ?? "null") ?? {}) as Partial<Outgoing> & { at?: number };
    if (typeof id !== "string" || typeof path !== "string" || !isAsk(ask)) return null;
    // On its way from another window for as long as that one says so. After that, the window closed before an answer came.
    const going = state === "sending" && Math.abs(Date.now() - (at ?? 0)) < ELSEWHERE_MS;
    return { id, path, ask: ask!, state: state === "refused" ? "refused" : going ? "sending" : "unsure", left: state === "sending" && !going };
  } catch {
    return null;
  }
}

/**
 * A message, a new topic, a shared reply or a conclusion leaves the box at once and is kept here, whole, until the service has said what
 * became of it. Each conversation has one of each at a time: the next one waits until the last is settled, so nothing goes out
 * twice or out of order.
 */
export function createOutgoing(state: DiscussionState, changed: () => void) {
  const store = createStore(),
    here = new Map<string, Outgoing>();
  let later: ReturnType<typeof setTimeout> | undefined;
  const keyOf = (draftKey: string, kind: Kind) => draftKey + ":sent:" + kind + ":" + (state.member?.id ?? "");
  const put = (key: string, entry: Outgoing) => {
    here.set(key, entry);
    const { id, path, ask, state } = entry;
    store.write(key, JSON.stringify({ id, path, ask, state, at: Date.now() }));
  };
  const shared = (key: string) => parse(store.shared(key));
  return {
    keyOf,
    /** The one that is not settled yet. Every window of this device shares it, so what became of it in another is so here. */
    get(key: string): Outgoing | null {
      if (!state.member) return null;
      const known = here.get(key);
      if (known && (known.asking || store.onlyHere(key))) return known;
      const kept = shared(key);
      if (kept?.state === "sending")
        later ??= setTimeout(() => {
          later = undefined;
          changed();
        }, ELSEWHERE_MS);
      if (known && kept?.id === known.id) {
        if (known.state !== kept.state) Object.assign(known, { state: kept.state, cause: undefined });
        known.left = kept.left;
        return known;
      }
      if (kept) here.set(key, kept);
      else here.delete(key);
      return kept;
    },
    put,
    /** It is still on its way from here: said again for the other windows, unless what they share is about another one by now. */
    still(key: string, entry: Outgoing) {
      if (entry.state === "sending" && shared(key)?.id === entry.id) put(key, entry);
    },
    /**
     * Still open after it was asked for. Settled in another window meanwhile, it neither comes back nor takes the place of the
     * next one; one that is only here stays so while another has that place.
     */
    keep(key: string, entry: Outgoing) {
      const other = shared(key);
      if (other ? other.id === entry.id : store.onlyHere(key)) put(key, entry);
      else if (!store.onlyHere(key) && here.get(key) === entry) here.delete(key);
    },
    onlyHere: store.onlyHere,
    /** One is kept there, whoever is known to be here now: while a room opens nobody is, and `get` tells nothing. */
    taken: (key: string) => Boolean(here.get(key)?.asking || parse(store.read(key))),
    drop(key: string, entry: Outgoing) {
      if (here.get(key) === entry) {
        here.delete(key);
        store.forget(key);
      }
      if (shared(key)?.id === entry.id) store.write(key, "");
    },
  };
}
export type OutgoingStore = ReturnType<typeof createOutgoing>;

/** The discussion is closed: it is said over the page, with the way back. */
export function sayAway(state: DiscussionState, threadId: string): void {
  const { t } = globalThis,
    topic = titleOf(state, threadId);
  window.molisToast?.(
    t.text("workbench.discussion.elsewhere-not-sent", { topic }),
    {
      tone: "error",
      duration: "long",
      action: {
        label: t.text("workbench.discussion.elsewhere-open"),
        onClick: () => void globalThis.molisWorkDiscussion?.openThread(threadId),
      },
    },
  );
}

/** Says its copy is gone from here, with the way back: these may be the only words they have of it. */
export function offerBack(
  outgoing: OutgoingStore,
  view: DiscussionView,
  keyOf: (kind: Kind) => string,
  key: string,
  entry: Outgoing,
  said: string,
  duration: "long" | number = "long",
): void {
  window.molisToast?.(said, {
    duration,
    undo: () => {
      // The next one has its place meanwhile. Neither is given up for the other, and there is time to see to that one first.
      if (outgoing.taken(key)) return offerBack(outgoing, view, keyOf, key, entry, globalThis.t.text("workbench.discussion.undo-later"), 30_000);
      outgoing.put(key, entry);
      view.paintNotices();
      if (key === keyOf(entry.ask.kind) && inView()) focusBox();
    },
  });
}

/** Other conversations with something that did not go out, or may not have: nothing else says so to someone who is here. */
export function elsewhereThreads(state: DiscussionState, drafts: Drafts, outgoing: OutgoingStore): string[] {
  return ["", ...state.threads.map(({ id }) => id)]
    .filter((threadId) => threadId !== state.target.threadId)
    .flatMap((threadId) => {
      const home = drafts.draftKey(threadId),
        open = (["message", "share", "conclusion"] as const)
          .map((kind) => outgoing.get(outgoing.keyOf(home, kind)))
          .find((entry) => entry && !entry.asking && !entry.soon && entry.state !== "sending"),
        // What was refused went back to where it is written: to the draft of a message or of a conclusion.
        returned = () =>
          Boolean(drafts.readDraft(home).sent) ||
          Object.values(drafts.readNotes(drafts.notesKey(threadId))).some(({ sent }) => sent);
      return open || returned() ? [threadId] : [];
    });
}
