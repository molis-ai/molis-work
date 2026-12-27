import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ImMessage, ImThread } from "@molis-ai/molis-work-contracts/services/im";
import { DRAFTS, createStore, isExcerpt, isNote, type Draft, type Drafts, type NoteDraft, type TopicDraft } from "./drafts.js";
import type { Reading } from "./reading.js";
import { statusOf, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { Room } from "./room.js";
import { accessEnded, errorText, imApi, projectId, titleOf, writeHint, type DiscussionState } from "./room-state.js";
import { askName, focusBox, inView, showMessages } from "./steps.js";
import type { DiscussionView } from "./view.js";

/** What is asked of the service. A message of someone else is kept by identity only; words quoted from outside, and where from, are what is sent. */
export type Ask =
  | { kind: "message"; draft: Pick<Draft, "text" | "quote" | "subjects" | "excerpts"> }
  | { kind: "topic"; topic: Pick<TopicDraft, "title" | "text"> & { source: string } }
  | { kind: "share"; reply: string }
  | { kind: "conclusion"; note: Omit<NoteDraft, "sent"> };
type Kind = Ask["kind"];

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
type Answer = { message?: ImMessage; thread?: ImThread };

/** `feedback: "page"`: the discussion says why itself, so the box need not. */
type SendResult = { state: "sent" } | { state: "failed"; message: string; feedback?: "page" };

/**
 * The service answered that it did not take the message. The request says itself when that is not known (`check_result`: no
 * answer, or one that proves nothing) and when it was not done and can be asked again (`retry`). Anything else leaves it open.
 */
const isRefusal = (error: unknown) => {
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

/** An answer that went missing is asked for again by itself this long after, under the same receipt; then it waits for the person. */
const ASK_AGAIN_MS = [1_500, 6_000, 20_000];
const SLOW_MS = 400,
  /** While a window waits for an answer it says every so often that it still does; silent for longer than this, it was closed. */
  STILL_MS = 1_000,
  ELSEWHERE_MS = 3_000,
  CONFIRMED_MS = 4_000;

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
type OutgoingStore = ReturnType<typeof createOutgoing>;

/** What the one who asked does with the answer. True means the person sees it themselves, or is being taken to it. */
interface Asker {
  watched?(): boolean;
  refused?(error: unknown): boolean;
  landed?(answer: Answer, made: Outgoing["made"]): boolean;
}

export function createSender(
  state: DiscussionState,
  drafts: Drafts,
  outgoing: OutgoingStore,
  view: DiscussionView,
  reading: Reading,
  room: Room,
) {
  const failed = (message: string) => ({ state: "failed" as const, message });
  const settled = new Map<string, Outgoing>(),
    /** Why a message came back to the box, by the receipt its draft still carries. */
    reasons = new Map<string, unknown>();
  let waitedFor = { key: "", state: "" }; // the one that the next one was told to wait for, as it was then
  /** A topic belongs to the project's discussion, the others to the conversation they were written in. */
  const homeOf = (kind: Kind) => (kind === "topic" ? drafts.draftKey("") : drafts.draftKey());
  const keyOf = (kind: Kind) => outgoing.keyOf(homeOf(kind), kind);
  /** The next one no longer waits for this one; the row above the box says what became of it. */
  const stopWaiting = () => {
    if (state.waiting && state.error === state.waiting) view.setError("");
    state.waiting = "";
  };
  /** Says it arrived. A message is there to be seen, so that line leaves by itself; the others lead to what they made. */
  const say = (key: string, entry: Outgoing) => {
    entry.state = "confirmed";
    settled.set(key, entry);
    if (entry.ask.kind !== "message") return;
    setTimeout(() => {
      if (settled.get(key) === entry) settled.delete(key);
      view.paintNotices();
    }, CONFIRMED_MS);
  };

  /** The discussion is closed: it is said over the page, with the way back. */
  const sayAway = (threadId: string) => {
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
  };

  const asked = new WeakMap<Outgoing, number>();
  /** Nobody knows whether it arrived: it is asked again by itself a few times. False once it is the person's to decide. */
  const askLater = (key: string, entry: Outgoing): boolean => {
    const times = asked.get(entry) ?? 0;
    if (entry.state !== "unsure" || entry.soon || times >= ASK_AGAIN_MS.length) return entry.soon === true;
    entry.soon = true;
    setTimeout(() => {
      entry.soon = false;
      asked.set(entry, times + 1);
      if (outgoing.get(key) === entry && !entry.asking && key === keyOf(entry.ask.kind)) void settle.again(entry);
      view.paintNotices();
    }, ASK_AGAIN_MS[times]);
    return true;
  };
  /** Asks the service to take it under its receipt; what it has already taken is not written again. */
  const deliver = async (key: string, entry: Outgoing, asker: Asker = {}): Promise<SendResult> => {
    // Once an answer went missing, a later refusal says nothing about that first attempt.
    const open = entry.state === "unsure",
      member = state.member?.id,
      { kind } = entry.ask,
      { threadId } = state.target,
      project = projectId(),
      home = homeOf(kind);
    const shown = () => home === homeOf(kind) && member === state.member?.id;
    entry.asking = true;
    entry.cause = undefined;
    const slow = setTimeout(() => {
      entry.slow = true;
      view.paintNotices();
    }, SLOW_MS);
    const still = setInterval(() => outgoing.still(key, entry), STILL_MS);
    view.paintNotices();
    let answer: Answer;
    try {
      answer = await imApi<Answer>(entry.path, { ...requestOf(entry.ask), client_id: entry.id });
    } catch (error) {
      entry.cause = error;
      entry.state = isRefusal(error) && !open ? "refused" : "unsure";
      if (entry.state === "refused" && asker.refused?.(error)) outgoing.drop(key, entry);
      else outgoing.keep(key, entry);
      const again = askLater(key, entry);
      if (shown()) {
        stopWaiting();
        if (!again) showMessages();
      }
      // Another project's page says nothing of it: the words and the reason wait where they were written.
      if (!again && member === state.member?.id && project === projectId() && state.projectId === project && !inView()) sayAway(threadId);
      // The refusal may be about this message alone. Reading the room says whether access itself has ended.
      if (shown() && accessEnded(error)) void room.reread();
      return failed(errorText(error));
    } finally {
      clearTimeout(slow);
      clearInterval(still);
      entry.asking = entry.slow = false;
      view.paintNotices();
    }
    outgoing.drop(key, entry);
    if (shown()) stopWaiting();
    const { thread, message } = answer;
    if (shown() && thread && !state.threads.some(({ id }) => id === thread.id)) state.threads = [...state.threads, thread];
    if (kind === "topic" && thread) entry.made = { threadId: thread.id, messageId: "" };
    if (kind === "share" && message) entry.made = { threadId: "", messageId: message.id };
    if (kind === "conclusion" && message) entry.made = { threadId: message.thread_id ?? "", messageId: message.id };
    // Said where it can be seen, should that not be read: a shared reply is in the main discussion.
    const there = kind === "share" ? outgoing.keyOf(drafts.draftKey(""), kind) : key;
    if (!asker.landed?.(answer, entry.made)) {
      say(key, entry);
      view.paintNotices();
      if (shown() && kind !== "message") void room.reread();
    } else if (entry.made) {
      entry.led = "going";
      say(there, entry);
    }
    return { state: "sent" };
  };
  /** The last one of its kind is not settled yet: it is shown, and that the next one waits is said until it is. */
  const waitFor = (key: string, last: Outgoing): SendResult => {
    last.slow = true;
    waitedFor = { key, state: last.state };
    view.paintNotices();
    showMessages();
    state.waiting = last.asking || last.soon || last.state === "sending"
      ? globalThis.t.text("workbench.discussion.wait-last")
      : globalThis.t.text("workbench.discussion.refused-first");
    view.setError(state.waiting);
    return { state: "failed", message: state.waiting, feedback: "page" };
  };

  /** What the open conversation does once its message has an answer. */
  const messageAsker = (draftKey: string, entry: Outgoing, draft: Extract<Ask, { kind: "message" }>["draft"]): Asker => {
    const open = entry.state === "unsure",
      member = state.member?.id,
      { target } = state,
      staying = reading.staying();
    const shown = () => draftKey === drafts.draftKey() && member === state.member?.id;
    return {
      refused: (error) => {
        if (!drafts.giveBack(draftKey, { ...draft, range: null, sent: entry.id })) return false;
        reasons.set(entry.id, error);
        if (shown()) {
          // What it brings along may be why: each is asked about again, so the one that can no longer be seen says so.
          state.checked = new Map();
          state.origins = new Map();
          view.paintAll();
          view.checkAttached();
        }
        return true;
      },
      landed: () => {
        if (shown()) {
          view.setError("");
          // Their message is in: take them to it, unless they have gone on reading somewhere else meanwhile, or are only checking on it.
          if (!open && target === state.target && staying()) {
            state.locate = "";
            reading.end();
            state.stale ||= state.back.length > 0;
            state.back = [];
          }
          view.paintAll();
          if (!state.locate) room.reloadAfterSend();
        }
        return !open || shown();
      },
    };
  };
  /** Sends the open conversation's draft. `taken` says it has left the box and is kept until the service has answered. */
  const sendMessage = async (messageText: string, taken?: () => void): Promise<SendResult> => {
    const text = String(messageText || ""),
      { target } = state,
      project = projectId();
    // What they answer is of the project whose messages are here. The page may have turned to another one under it.
    if (state.projectId && state.projectId !== project) return failed(globalThis.t.text("workbench.discussion.request-failed"));
    // Opening the room takes up what was saved with the draft; from there on this message is what it is now.
    const opening = room.ensureReady(),
      { quote } = state,
      { excerpts } = state,
      subjects = state.subjects.slice();
    if (!text.trim() && !subjects.length && !excerpts.length) return failed(writeHint(state));
    if (!(await opening) || !state.room) {
      if (await askName(state, view.setError)) return { ...failed(globalThis.t.text("workbench.discussion.name-first")), feedback: "page" };
      return failed(
        typeof state.error === "object"
          ? errorText(state.error.cause)
          : state.error || globalThis.t.text("workbench.discussion.request-failed"),
      );
    }
    if (project !== projectId() || target.threadId !== state.target.threadId)
      return failed(globalThis.t.text("workbench.discussion.request-failed"));
    const draftKey = drafts.draftKey(),
      key = keyOf("message"),
      last = outgoing.get(key);
    if (last) return waitFor(key, last);
    const before = drafts.readDraft(draftKey),
      draft = { text, quote: quote && { id: quote.id, sequence: quote.sequence }, subjects, excerpts };
    const entry: Outgoing = {
      id: (before.text === text && before.sent) || crypto.randomUUID(),
      path: room.roomPath() + "/messages",
      ask: { kind: "message", draft },
      state: "sending",
      asking: true,
    };
    outgoing.put(key, entry);
    drafts.clear(draftKey, text);
    taken?.();
    view.setError("");
    view.paintAll();
    return deliver(key, entry, messageAsker(draftKey, entry, draft));
  };
  /** Starts a topic, shares a reply of the open one or saves a conclusion in it, under the same rules as a message. `taken` says it is kept from here on. */
  const submit = async (
    ask: Exclude<Ask, { kind: "message" }>,
    id: string,
    asker: Asker & { taken(): void },
  ): Promise<SendResult> => {
    if (!state.room || state.projectId !== projectId())
      return failed(globalThis.t.text("workbench.discussion.request-failed"));
    const key = keyOf(ask.kind),
      last = outgoing.get(key);
    if (last) return waitFor(key, last);
    settled.delete(key);
    const path = ask.kind === "topic" ? room.roomPath("") + "/threads" : room.roomPath() + (ask.kind === "share" ? "/share" : "/conclusions"),
      entry: Outgoing = { id: id || crypto.randomUUID(), path, ask, state: "sending", asking: true, watched: asker.watched };
    outgoing.put(key, entry);
    asker.taken();
    return deliver(key, entry, asker);
  };

  /** A topic that was refused after its form was left goes back into that form. */
  const takeBack = (source: string) => {
    const key = keyOf("topic"),
      entry = outgoing.get(key);
    if (entry?.state !== "refused" || entry.asking || entry.ask.kind !== "topic" || entry.ask.topic.source !== source)
      return null;
    outgoing.drop(key, entry);
    stopWaiting();
    view.paintNotices();
    return { id: entry.id, topic: entry.ask.topic, cause: entry.cause };
  };

  /** Says its copy is gone from here, with the way back: these may be the only words they have of it. */
  const offerBack = (key: string, entry: Outgoing, said: string, duration: "long" | number = "long") =>
    window.molisToast?.(said, {
      duration,
      undo: () => {
        // The next one has its place meanwhile. Neither is given up for the other, and there is time to see to that one first.
        if (outgoing.taken(key)) return offerBack(key, entry, globalThis.t.text("workbench.discussion.undo-later"), 30_000);
        outgoing.put(key, entry);
        view.paintNotices();
        if (key === keyOf(entry.ask.kind) && inView()) focusBox();
      },
    });

  const kinds = (): Kind[] => ["message", "topic", "share", "conclusion"];
  /** One that is in, while there is something to say about it: not of one they are on their way to, nor once they see that one. */
  const landed = (key: string): Outgoing | undefined => {
    const entry = settled.get(key),
      { made } = entry ?? {};
    if (!entry?.led || !made) return entry;
    const here = made.threadId === state.target.threadId;
    if (here && (made.messageId ? state.messages.some(({ id }) => id === made.messageId) : state.loaded)) {
      settled.delete(key);
      return undefined;
    }
    if (state.error || !here) entry.led = "missed";
    return entry.led === "missed" ? entry : undefined;
  };
  /** What the page offers for what is not settled in the open conversation. */
  const settle = {
    entries: (): Outgoing[] =>
      kinds().flatMap((kind) => {
        const key = keyOf(kind);
        return outgoing.get(key) ?? (state.member && landed(key)) ?? [];
      }),
    /** Other conversations with something that did not go out, or may not have: nothing else says so to someone who is here. */
    elsewhere: (): string[] =>
      ["", ...state.threads.map(({ id }) => id)]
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
        }),
    goTo: (threadId: string) => void room.selectTarget(threadId),
    again: async (entry: Outgoing) => {
      const { ask } = entry,
        key = keyOf(ask.kind),
        draftKey = drafts.draftKey();
      if (!(await room.ensureReady())) return;
      if (outgoing.get(key) !== entry || entry.asking || key !== keyOf(ask.kind)) return view.paintNotices();
      if (entry.state === "refused") {
        // On its way again: closing the window now leaves it open whether this attempt arrived.
        entry.state = "sending";
        outgoing.put(key, entry);
      }
      entry.slow = true;
      await deliver(key, entry, ask.kind === "message" ? messageAsker(draftKey, entry, ask.draft) : {});
    },
    /** Goes to what a topic, a shared reply or a conclusion became. */
    visit: (entry: Outgoing) => {
      const { made } = entry;
      settle.dismiss(entry);
      if (made) void room.selectTarget(made.threadId, made.messageId);
    },
    /** The open draft is a message that was refused and has not been changed since. */
    returned: (): { cause?: unknown } | null => {
      const { sent } = drafts.readDraft();
      // The words are in the box it came back to. Another window has them nowhere to be seen, and says nothing of it.
      return sent && drafts.inBox() ? { cause: reasons.get(sent) } : null;
    },
    /** Neither what is on its way nor its receipt will outlive this window. */
    onlyHere: () => kinds().some((kind) => outgoing.onlyHere(keyOf(kind))),
    saveAgain: () => {
      for (const kind of kinds()) {
        const key = keyOf(kind),
          entry = outgoing.get(key);
        if (entry) outgoing.keep(key, entry);
      }
      drafts.saveAgain();
    },
    /** The person lets go of it here. It says nothing about whether an unsure one arrived. */
    dismiss: (entry: Outgoing) => {
      const key = keyOf(entry.ask.kind);
      if (settled.get(key) === entry) settled.delete(key);
      if (!entry.asking) outgoing.drop(key, entry);
      stopWaiting();
      view.paintNotices();
      if (entry.asking || entry.soon || entry.state === "confirmed") return;
      const { t } = globalThis;
      offerBack(key, entry, entry.state === "refused" ? t.text("workbench.discussion.discarded") : t.text("workbench.discussion.discarded-unsure"));
    },
  };
  /** Something may have become of one that another window sent, or that nobody has answered for. */
  const recheck = () => {
    if (state.waiting && outgoing.get(waitedFor.key)?.state !== waitedFor.state) stopWaiting();
    view.paintNotices();
  };
  const askOnce = (leftAlone = false) => {
    for (const kind of kinds()) {
      const entry = outgoing.get(keyOf(kind));
      if (entry?.state !== "unsure" || entry.asking || entry.soon || (leftAlone && !entry.left)) continue;
      asked.delete(entry);
      void settle.again(entry);
    }
  };
  /** What the window closed on, or the connection went away under, is asked for once more as soon as there is somebody to answer. */
  const takeUp = () => askOnce();
  window.addEventListener("online", takeUp);
  /** Another window was sending it. One that has not said how that went closed first, so it is asked for from here; one that has sees to it itself. */
  const unanswered = () => {
    recheck();
    askOnce(true);
  };
  let heard: ReturnType<typeof setTimeout> | undefined;
  // Another window writes the same drafts and sends from them: what is said here about either follows.
  window.addEventListener("storage", ({ key }) => {
    if (key && !key.startsWith(DRAFTS)) return;
    heard ??= setTimeout(() => {
      heard = undefined;
      recheck();
    }, 50);
  });
  return { sendMessage, submit, takeBack, settle, unanswered, takeUp };
}
export type Sender = ReturnType<typeof createSender>;
