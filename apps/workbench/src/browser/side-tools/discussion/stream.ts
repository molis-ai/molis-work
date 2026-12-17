import type { ImMessage, ImThread } from "@molis-ai/molis-work-contracts/services/im";
import { el, imApi, type DiscussionState } from "./model.js";

type MessageAction = (message: ImMessage) => void;
interface StreamActions {
  paintAll(): void;
  setError(message: DiscussionState["error"]): void;
  refreshRoom(): Promise<void>;
  selectTarget(threadId: string): Promise<void>;
}

// In the person's language and zone; a time that does not read shows as it was written (format.date never throws for one).
const formatTime = (iso: string) => (iso ? globalThis.format.date(String(iso), "time") : "");

const renderMessageRow = (msg: ImMessage, onQuote: MessageAction, onTopic: MessageAction, onShare: MessageAction) => {
  const row = el("article", "mw-disc-msg");
  row.dataset.message = msg.id;
  const head = el("div", "mw-disc-msg-head");
  head.append(el("span", "mw-disc-msg-author", msg.author?.display_name || ""), el("span", "mw-disc-msg-time", formatTime(msg.created_at)));
  const acts = el("span", "mw-disc-msg-acts");
  const quoteBtn = el("button", "mw-btn mw-btn--ghost mw-btn--sm", globalThis.t.text("workbench.discussion.reply-quote"));
  quoteBtn.type = "button";
  quoteBtn.dataset.discussionAct = "quote";
  quoteBtn.dataset.action = "quote";
  quoteBtn.addEventListener("click", () => onQuote(msg));
  acts.append(quoteBtn);
  if (!msg.thread_id) {
    const topicBtn = el("button", "mw-btn mw-btn--ghost mw-btn--sm", globalThis.t.text("workbench.discussion.start-topic"));
    topicBtn.type = "button";
    topicBtn.dataset.discussionAct = "topic";
    topicBtn.addEventListener("click", () => onTopic(msg));
    acts.append(topicBtn);
  } else if (onShare) {
    const shareBtn = el("button", "mw-btn mw-btn--ghost mw-btn--sm", globalThis.t.text("workbench.discussion.share-main"));
    shareBtn.type = "button";
    shareBtn.dataset.discussionAct = "share";
    shareBtn.addEventListener("click", () => onShare(msg));
    acts.append(shareBtn);
  }
  head.append(acts);
  row.append(head);
  if (msg.quoted_message) {
    row.append(
      el(
        "div",
        "mw-disc-msg-quote",
        (msg.quoted_message.author?.display_name || "") + (msg.quoted_message.body ? ": " + msg.quoted_message.body : ""),
      ),
    );
  }
  const bodyEl = el("p", "mw-disc-msg-body", msg.body || "");
  if (!msg.body) bodyEl.classList.add("mw-disc-msg-body--empty");
  row.append(bodyEl);
  if (msg.shared_reply) {
    row.append(
      el(
        "div",
        "mw-disc-msg-share",
        (msg.shared_reply.thread_title || "") +
          " · " +
          (msg.shared_reply.author?.display_name || "") +
          ": " +
          (msg.shared_reply.body || ""),
      ),
    );
  }
  return row;
};

export function paintStream(
  state: DiscussionState,
  { paintAll, setError, refreshRoom, selectTarget }: StreamActions,
  scrollEl: HTMLElement | null,
  emptyEl: HTMLElement | null,
  latestBtn: HTMLElement | null,
) {
  if (!scrollEl) return;
  const wasFollowing = state.before === null && scrollEl.dataset.follow !== "detached";
  const prevTop = scrollEl.scrollTop;
  const existing = new Map(
    [...scrollEl.querySelectorAll<HTMLElement>(":scope > [data-message]")].map((node) => [node.dataset.message!, node]),
  );
  if (emptyEl) emptyEl.hidden = state.messages.length > 0 || Boolean(state.error);
  const onQuote = (msg: ImMessage) => {
    state.quote = { id: msg.id, author: msg.author?.display_name || "", body: msg.body || "" };
    paintAll();
    const input =
      scrollEl.closest("[data-discussion-dock]")?.querySelector<HTMLTextAreaElement>("[data-discussion-dock-input]") ||
      document.querySelector<HTMLElement>("[data-assistant-composer] .mw-composer__input");
    if (input && input.checkVisibility?.()) input.focus();
  };
  const onTopic = async (msg: ImMessage) => {
    if (!state.room) return;
    // The topic's name is a field of its own the person writes; the message it starts from stays whole and linked (决定 91).
    const title = String(
      (await globalThis.molisWorkPagePrompt?.({
        title: globalThis.t.text("workbench.discussion.topic-title-placeholder"),
        confirmLabel: globalThis.t.text("workbench.discussion.create-topic"),
      })) || "",
    ).trim();
    if (!title || !state.room) return;
    try {
      setError("");
      const res = await imApi<{ thread: ImThread }>("/rooms/" + encodeURIComponent(state.room.id) + "/threads", {
        client_id: crypto.randomUUID(),
        title,
        source_message_id: msg.id,
      });
      await refreshRoom();
      if (res.thread?.id) await selectTarget(res.thread.id);
    } catch (error) {
      setError({ cause: error });
    }
  };
  const onShare = async (msg: ImMessage) => {
    if (!state.room || !state.target.threadId) return;
    try {
      setError("");
      await imApi("/rooms/" + encodeURIComponent(state.room.id) + "/threads/" + encodeURIComponent(state.target.threadId) + "/share", {
        client_id: crypto.randomUUID(),
        message_id: msg.id,
      });
      await refreshRoom();
    } catch (error) {
      setError({ cause: error });
    }
  };
  const keep = new Set<string>();
  let prev: HTMLElement | null = null;
  for (const msg of state.messages) {
    keep.add(msg.id);
    const old = existing.get(msg.id);
    const node = old || renderMessageRow(msg, onQuote, onTopic, onShare);
    if (!old) scrollEl.append(node);
    else if (node.previousElementSibling !== prev) {
      if (prev) prev.after(node);
      else scrollEl.prepend(node);
    }
    prev = node;
  }
  for (const [id, node] of existing) if (!keep.has(id)) node.remove();
  if (wasFollowing) {
    scrollEl.scrollTop = scrollEl.scrollHeight;
    if (latestBtn) latestBtn.hidden = true;
  } else {
    scrollEl.scrollTop = prevTop;
    if (latestBtn) latestBtn.hidden = false;
  }
}
