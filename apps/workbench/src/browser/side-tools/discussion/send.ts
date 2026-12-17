import { errorText, imApi, projectId, type DiscussionState } from "./model.js";
import type { Drafts } from "./drafts.js";
import type { DiscussionView } from "./view.js";
import type { Room } from "./room.js";

type SendResult = { state: "sent" } | { state: "failed"; message: string };
interface Submission {
  signature: string;
  id: string;
  pending?: Promise<SendResult> | null;
}

export function createSender(state: DiscussionState, drafts: Drafts, view: DiscussionView, roomSession: Room) {
  const { draftKey, submissionKey, readDraft, writeDraft, syncDockDraft } = drafts;
  const { setError, paintAll } = view;
  const { ensureReady, reloadAfterSend, roomPath } = roomSession;
  // An in-flight POST is shared in memory. Its id must survive reloading an unacknowledged draft.
  const submissions = new Map<string, Submission>();
  const savedSubmission = (key: string): Pick<Submission, "signature" | "id"> | null => {
    try {
      return JSON.parse(localStorage.getItem(key) ?? "null");
    } catch {
      return null;
    }
  };
  const sendMessage = async (messageText: string): Promise<SendResult> => {
    const body = String(messageText || "").trim();
    const target = state.target,
      thread = target.threadId,
      room = state.room?.id,
      project = projectId();
    const quote = state.quote,
      subjects = state.subjects.slice();
    if (!body && !state.subjects.length) return { state: "failed", message: globalThis.t.text("workbench.discussion.write-placeholder") };
    if (!(await ensureReady()) || !state.room)
      return { state: "failed", message: typeof state.error === "object" ? errorText(state.error.cause) : state.error || globalThis.t.text("workbench.discussion.request-failed") };
    if (project !== projectId() || thread !== state.target.threadId || (room && room !== state.room.id))
      return { state: "failed", message: globalThis.t.text("workbench.discussion.request-failed") };
    const key = draftKey();
    const payload = {
      body,
      ...(quote ? { quote_id: quote.id } : {}),
      ...(subjects.length ? { subjects: subjects.map((s) => ({ kind: s.kind, id: s.id })) } : {}),
    };
    const signature = JSON.stringify(payload);
    const receiptKey = submissionKey(key);
    let entry = submissions.get(receiptKey);
    if (entry?.signature !== signature) {
      const saved = savedSubmission(receiptKey);
      const id = saved?.signature === signature && typeof saved.id === "string" && saved.id ? saved.id : crypto.randomUUID();
      entry = { signature, id };
      submissions.set(receiptKey, entry);
    }
    if (entry.pending) return entry.pending;
    // The bottom editor may still be waiting on its debounced write when Send is pressed.
    const kept = writeDraft(messageText, key, subjects);
    syncDockDraft(key, messageText, kept);
    try {
      localStorage.setItem(receiptKey, JSON.stringify({ signature, id: entry.id }));
    } catch {
      /* Storage unavailable: same-page retries still share the in-memory id. */
    }
    entry.pending = (async (): Promise<SendResult> => {
      try {
        await imApi(roomPath() + "/messages", { ...payload, client_id: entry.id });
      } catch (error) {
        const message = errorText(error);
        if (target === state.target && key === draftKey() && submissions.get(receiptKey) === entry) setError({ cause: error });
        return { state: "failed", message };
      }
      if (submissions.get(receiptKey) !== entry) return { state: "sent" };
      submissions.delete(receiptKey);
      const unsent = (items: DiscussionState["subjects"]) =>
        items.filter((item) => !subjects.some((sent) => sent.kind === item.kind && sent.id === item.id));
      const saved = savedSubmission(receiptKey);
      if (saved?.id === entry.id) {
        try {
          localStorage.removeItem(receiptKey);
        } catch {
          /* Storage failure must not turn a confirmed send into a retry. */
        }
      }
      if (!saved || saved.id === entry.id) {
        const draft = readDraft(key);
        const text = draft.text === messageText ? "" : draft.text;
        const kept = writeDraft(text, key, unsent(draft.subjects));
        const dock = document.querySelector<HTMLTextAreaElement>("[data-discussion-dock-input]");
        if (dock?.value === messageText) syncDockDraft(key, "", kept);
      }
      if (key === draftKey()) {
        if (state.quote === quote) state.quote = null;
        state.subjects = unsent(state.subjects);
        // Even a same-topic search selects a new reading window. Keep its cursor and any in-flight lookup.
        if (target === state.target) {
          setError("");
          state.locate = "";
          state.before = null;
        }
        paintAll();
        if (!state.locate) reloadAfterSend();
      }
      return { state: "sent" };
    })().finally(() => {
      entry.pending = null;
    });
    return entry.pending;
  };
  return { sendMessage, clearSubmissions: () => submissions.clear() };
}

export type Sender = ReturnType<typeof createSender>;
