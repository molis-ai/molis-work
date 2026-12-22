import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { createStore, type Draft, type Drafts } from "./drafts.js";
import type { Reading } from "./reading.js";
import { accessEnded, errorText, imApi, projectId, type DiscussionState, type Room } from "./room.js";
import type { DiscussionView } from "./view.js";

/** One message on its way: exactly what was sent, where, and the receipt it went under. */
export interface Outgoing {
  id: string;
  path: string;
  draft: Pick<Draft, "text" | "quote" | "subjects">;
  /**
   * `unsure`: it may or may not have arrived, and only its own receipt can tell. `refused`: it did not.
   * `confirmed`: a check found it had arrived; shown for a moment.
   */
  state: "sending" | "unsure" | "refused" | "confirmed";
  /** Asked again now. */
  asking?: boolean;
  /** Long enough on its way to be worth a line. */
  slow?: boolean;
  cause?: unknown;
}

export type SendResult = { state: "sent" } | { state: "failed"; message: string };

/** The service answered that it did not take the message. Anything else, no answer included, leaves it open. */
const isRefusal = (error: unknown) => {
  const status = (error as { status?: number } | null)?.status ?? 0;
  return status >= 400 && status < 500 && status !== 408 && status !== 429;
};

const isSubject = (value: unknown): value is ActionSubject & { label: string } =>
  ["kind", "id", "label"].every((key) => typeof (value as Record<string, unknown> | null)?.[key] === "string");

function parse(raw: string | null): Outgoing | null {
  try {
    const value = JSON.parse(raw ?? "null") as Outgoing | null;
    if (
      typeof value?.id !== "string" ||
      typeof value.path !== "string" ||
      typeof value.draft?.text !== "string" ||
      !Array.isArray(value.draft.subjects) ||
      !value.draft.subjects.every(isSubject)
    )
      return null;
    // The window closed before an answer came.
    return { ...value, state: value.state === "refused" ? "refused" : "unsure" };
  } catch {
    return null;
  }
}

/**
 * A sent message leaves the box at once and is kept here, whole, until the service has said what became of it. Each conversation
 * has one at a time: the next one waits until the last is settled, so nothing goes out twice or out of order.
 */
export function createOutgoing(state: DiscussionState) {
  const store = createStore(),
    here = new Map<string, Outgoing>();
  const keyOf = (draftKey: string) => draftKey + ":sent:" + (state.member?.id ?? "");
  return {
    keyOf,
    get(key: string): Outgoing | null {
      if (!state.member) return null;
      const known = here.get(key) ?? parse(store.read(key));
      if (known) here.set(key, known);
      return known;
    },
    put(key: string, entry: Outgoing) {
      here.set(key, entry);
      const { id, path, draft, state } = entry;
      store.write(key, JSON.stringify({ id, path, draft, state }));
    },
    onlyHere: store.onlyHere,
    drop(key: string, entry: Outgoing) {
      if (here.get(key) === entry) here.delete(key);
      if (parse(store.read(key))?.id === entry.id) store.write(key, "");
    },
  };
}
export type OutgoingStore = ReturnType<typeof createOutgoing>;

const SLOW_MS = 400,
  CONFIRMED_MS = 4_000;

export function createSender(
  state: DiscussionState,
  drafts: Drafts,
  outgoing: OutgoingStore,
  view: DiscussionView,
  reading: Reading,
  room: Room,
) {
  const failed = (message: string): SendResult => ({ state: "failed", message });
  const underway = new Map<string, Promise<SendResult>>(),
    confirmed = new Map<string, Outgoing>(),
    /** Why a message came back to the box, by the receipt its draft still carries. */
    reasons = new Map<string, unknown>();
  /** The bottom's messages can be folded away while its box is in use: what became of a message brings them back. */
  const bringBack = () => {
    if (!state.dockedRight && !state.bottomActive && drafts.atBottom())
      document.dispatchEvent(
        new CustomEvent("molis:discussion-return-bottom", { detail: { threadId: state.target.threadId } }),
      );
  };

  /** Asks the service to take the message under its receipt; one it has already taken is not written again. */
  const deliver = async (key: string, draftKey: string, entry: Outgoing): Promise<SendResult> => {
    // Once an answer went missing, a later refusal says nothing about that first attempt.
    const open = entry.state === "unsure",
      member = state.member?.id,
      { target } = state,
      staying = reading.staying();
    const shown = () => draftKey === drafts.draftKey() && member === state.member?.id;
    entry.asking = true;
    entry.cause = undefined;
    const slow = setTimeout(() => {
      entry.slow = true;
      view.paintNotices();
    }, SLOW_MS);
    view.paintNotices();
    try {
      const { text, quote, subjects } = entry.draft;
      await imApi(entry.path, {
        body: text.trim(),
        ...(quote ? { quote_id: quote.id } : {}),
        ...(subjects.length ? { subjects: subjects.map(({ kind, id }) => ({ kind, id })) } : {}),
        client_id: entry.id,
      });
    } catch (error) {
      entry.cause = error;
      entry.state = isRefusal(error) && !open ? "refused" : "unsure";
      if (entry.state === "refused" && drafts.giveBack(draftKey, { ...entry.draft, range: null, sent: entry.id })) {
        outgoing.drop(key, entry);
        reasons.set(entry.id, error);
        if (shown()) {
          view.paintAll();
          view.checkAttached();
        }
      } else outgoing.put(key, entry);
      if (shown()) bringBack();
      // The refusal may be about this message alone. Reading the room says whether access itself has ended.
      if (shown() && accessEnded(error)) void room.reread();
      return failed(errorText(error));
    } finally {
      clearTimeout(slow);
      entry.asking = entry.slow = false;
      view.paintNotices();
    }
    outgoing.drop(key, entry);
    if (open) {
      entry.state = "confirmed";
      confirmed.set(key, entry);
      setTimeout(() => {
        if (confirmed.get(key) === entry) confirmed.delete(key);
        view.paintNotices();
      }, CONFIRMED_MS);
    }
    if (shown()) {
      view.setError("");
      // Their message is in: take them to it, unless they have gone on reading somewhere else meanwhile, or are only checking on it.
      if (!open && target === state.target && staying()) {
        state.locate = "";
        reading.end();
        state.stale ||= state.before !== null;
        state.before = null;
      }
      view.paintAll();
      if (!state.locate) room.reloadAfterSend();
    }
    return { state: "sent" };
  };
  const run = (key: string, draftKey: string, entry: Outgoing) => {
    const going = underway.get(key);
    if (going) return going;
    const next = deliver(key, draftKey, entry).finally(() => underway.delete(key));
    underway.set(key, next);
    return next;
  };

  /** Sends the open conversation's draft. `taken` says it has left the box and is kept until the service has answered. */
  const sendMessage = async (messageText: string, taken?: () => void): Promise<SendResult> => {
    const text = String(messageText || ""),
      { target } = state,
      project = projectId();
    // Opening the room takes up what was saved with the draft; from there on this message is what it is now.
    const opening = room.ensureReady(),
      { quote } = state,
      subjects = state.subjects.slice();
    if (!text.trim() && !subjects.length) return failed(globalThis.t.text("workbench.discussion.write-placeholder"));
    if (!(await opening) || !state.room)
      return failed(
        typeof state.error === "object"
          ? errorText(state.error.cause)
          : state.error || globalThis.t.text("workbench.discussion.request-failed"),
      );
    if (project !== projectId() || target.threadId !== state.target.threadId)
      return failed(globalThis.t.text("workbench.discussion.request-failed"));
    const draftKey = drafts.draftKey(),
      key = outgoing.keyOf(draftKey),
      last = outgoing.get(key);
    if (last) {
      last.slow = true;
      view.paintNotices();
      bringBack();
      return failed(
        last.asking
          ? globalThis.t.text("workbench.discussion.wait-last")
          : globalThis.t.text("workbench.discussion.check-first"),
      );
    }
    const before = drafts.readDraft(draftKey);
    const entry: Outgoing = {
      id: (before.text === text && before.sent) || crypto.randomUUID(),
      path: room.roomPath() + "/messages",
      draft: { text, quote: quote && { id: quote.id, sequence: quote.sequence }, subjects },
      state: "sending",
    };
    outgoing.put(key, entry);
    drafts.clear(draftKey, text);
    taken?.();
    view.setError("");
    view.paintAll();
    return run(key, draftKey, entry);
  };

  /** What the page offers for the open conversation's unsettled message. */
  const settle = {
    current: (): Outgoing | null => {
      const key = outgoing.keyOf(drafts.draftKey());
      return outgoing.get(key) ?? (state.member && confirmed.get(key)) ?? null;
    },
    again: async () => {
      const draftKey = drafts.draftKey(),
        key = outgoing.keyOf(draftKey);
      if (!(await room.ensureReady())) return;
      const entry = outgoing.get(key);
      if (!entry || entry.asking || draftKey !== drafts.draftKey()) return;
      if (entry.state === "refused") {
        // On its way again: closing the window now leaves it open whether this attempt arrived.
        entry.state = "sending";
        outgoing.put(key, entry);
      }
      entry.slow = true;
      await run(key, draftKey, entry);
    },
    /** The open draft is a message that was refused and has not been changed since. */
    returned: (): { cause?: unknown } | null => {
      const { sent } = drafts.readDraft();
      return sent ? { cause: reasons.get(sent) } : null;
    },
    /** Neither the message nor its receipt will outlive this window. */
    onlyHere: () => outgoing.onlyHere(outgoing.keyOf(drafts.draftKey())),
    saveAgain: () => {
      const key = outgoing.keyOf(drafts.draftKey()),
        entry = outgoing.get(key);
      if (entry) outgoing.put(key, entry);
      drafts.saveAgain();
    },
    /** The person lets go of the message here. It says nothing about whether an unsure one arrived. */
    dismiss: () => {
      const key = outgoing.keyOf(drafts.draftKey()),
        entry = outgoing.get(key);
      if (entry && !entry.asking) outgoing.drop(key, entry);
      view.paintNotices();
    },
  };
  return { sendMessage, settle };
}
export type Sender = ReturnType<typeof createSender>;
