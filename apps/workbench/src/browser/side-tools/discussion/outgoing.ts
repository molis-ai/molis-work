import { DRAFTS, type Drafts } from "./drafts.js";
import {
  ASK_AGAIN_MS,
  CONFIRMED_MS,
  KINDS,
  SLOW_MS,
  STILL_MS,
  elsewhereThreads,
  isRefusal,
  offerBack,
  requestOf,
  sayAway,
  type Answer,
  type Ask,
  type Asker,
  type Kind,
  type Outgoing,
  type OutgoingStore,
  type SendResult,
} from "./outgoing-store.js";
import type { Reading } from "./reading.js";
import type { Room } from "./room.js";
import { accessEnded, errorText, imApi, projectId, writeHint, type DiscussionState } from "./room-state.js";
import { askName, inView, showMessages } from "./steps.js";
import type { DiscussionView } from "./view.js";

export { createOutgoing, requestOf, type Ask, type Outgoing } from "./outgoing-store.js";

const failed = (message: string) => ({ state: "failed" as const, message });

interface SenderCtx {
  state: DiscussionState;
  drafts: Drafts;
  outgoing: OutgoingStore;
  view: DiscussionView;
  reading: Reading;
  room: Room;
  settled: Map<string, Outgoing>;
  reasons: Map<string, unknown>;
  asked: WeakMap<Outgoing, number>;
  waitedFor: { key: string; state: string };
  homeOf(kind: Kind): string;
  keyOf(kind: Kind): string;
  stopWaiting(): void;
  say(key: string, entry: Outgoing): void;
}

/** What the open conversation does once its message has an answer. */
function createMessageAsker(
  ctx: SenderCtx,
  draftKey: string,
  entry: Outgoing,
  draft: Extract<Ask, { kind: "message" }>["draft"],
): Asker {
  const { state, drafts, view, reading, room, reasons } = ctx,
    open = entry.state === "unsure",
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
}

function createDeliverer(ctx: SenderCtx, retryEntry: (entry: Outgoing) => Promise<void>) {
  const { state, drafts, outgoing, view, room, asked, homeOf, keyOf, stopWaiting, say } = ctx;
  /** Nobody knows whether it arrived: it is asked again by itself a few times. False once it is the person's to decide. */
  const askLater = (key: string, entry: Outgoing): boolean => {
    const times = asked.get(entry) ?? 0;
    if (entry.state !== "unsure" || entry.soon || times >= ASK_AGAIN_MS.length) return entry.soon === true;
    entry.soon = true;
    setTimeout(() => {
      entry.soon = false;
      asked.set(entry, times + 1);
      if (outgoing.get(key) === entry && !entry.asking && key === keyOf(entry.ask.kind)) void retryEntry(entry);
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
      if (!again && member === state.member?.id && project === projectId() && state.projectId === project && !inView()) sayAway(state, threadId);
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
    ctx.waitedFor = { key, state: last.state };
    view.paintNotices();
    showMessages();
    state.waiting = last.asking || last.soon || last.state === "sending"
      ? globalThis.t.text("workbench.discussion.wait-last")
      : globalThis.t.text("workbench.discussion.refused-first");
    view.setError(state.waiting);
    return { state: "failed", message: state.waiting, feedback: "page" };
  };
  return { deliver, waitFor };
}

function createSettle(
  ctx: SenderCtx,
  deliver: (key: string, entry: Outgoing, asker?: Asker) => Promise<SendResult>,
) {
  const { state, drafts, outgoing, view, room, settled, reasons, keyOf, stopWaiting } = ctx;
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
      KINDS.flatMap((kind) => {
        const key = keyOf(kind);
        return outgoing.get(key) ?? (state.member && landed(key)) ?? [];
      }),
    elsewhere: (): string[] => elsewhereThreads(state, drafts, outgoing),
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
      await deliver(key, entry, ask.kind === "message" ? createMessageAsker(ctx, draftKey, entry, ask.draft) : {});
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
    onlyHere: () => KINDS.some((kind) => outgoing.onlyHere(keyOf(kind))),
    saveAgain: () => {
      for (const kind of KINDS) {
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
      offerBack(outgoing, view, keyOf, key, entry, entry.state === "refused" ? t.text("workbench.discussion.discarded") : t.text("workbench.discussion.discarded-unsure"));
    },
  };
  return settle;
}

export function createSender(
  state: DiscussionState,
  drafts: Drafts,
  outgoing: OutgoingStore,
  view: DiscussionView,
  reading: Reading,
  room: Room,
) {
  const settled = new Map<string, Outgoing>(),
    /** Why a message came back to the box, by the receipt its draft still carries. */
    reasons = new Map<string, unknown>(),
    asked = new WeakMap<Outgoing, number>();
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
  const ctx: SenderCtx = {
    state, drafts, outgoing, view, reading, room, settled, reasons, asked,
    waitedFor: { key: "", state: "" }, // the one that the next one was told to wait for, as it was then
    homeOf, keyOf, stopWaiting, say,
  };
  const { deliver, waitFor } = createDeliverer(ctx, (entry) => settle.again(entry));
  const settle = createSettle(ctx, deliver);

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
    return deliver(key, entry, createMessageAsker(ctx, draftKey, entry, draft));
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
  /** Something may have become of one that another window sent, or that nobody has answered for. */
  const recheck = () => {
    if (state.waiting && outgoing.get(ctx.waitedFor.key)?.state !== ctx.waitedFor.state) stopWaiting();
    view.paintNotices();
  };
  const askOnce = (leftAlone = false) => {
    for (const kind of KINDS) {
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
