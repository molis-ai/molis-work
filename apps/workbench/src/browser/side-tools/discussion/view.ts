import { renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ImMessage } from "@molis-ai/molis-work-contracts/services/im";
import type { DiscussionObjectBridge } from "../../project-position.js";
import { createAttachedCheck, type Drafts } from "./drafts.js";
import { paintNotices as drawNotices } from "./notices.js";
import type { Sender } from "./outgoing.js";
import type { Reading } from "./reading.js";
import { el, formatTime, replaceChanged, wordsOf, type DiscussionState } from "./room.js";
import { focusBox, type Steps } from "./steps.js";
import { sortDiscussionTopics as sortTopics } from "./topics.js";
import type { Trail } from "./trail.js";

export type DiscussionObjects = (container: HTMLElement) => DiscussionObjectBridge | undefined;

type MessageAction = (message: ImMessage) => void;
interface StreamActions {
  paintAll(): void;
  saveAttached(): void;
  steps: Steps;
  trail: Trail;
  hold: Reading["hold"];
}

function renderMessageRow(
  msg: ImMessage,
  onQuote: MessageAction,
  onTopic: MessageAction,
  onShare: MessageAction,
  onFollow: (threadId: string, messageId: string, act: string) => void,
): HTMLElement {
  const row = el("article", "mw-disc-msg");
  row.dataset.message = msg.id;
  const head = el("div", "mw-disc-msg-head");
  head.append(
    el("span", "mw-disc-msg-author", msg.author?.display_name || ""),
    el("span", "mw-disc-msg-time", formatTime(msg.created_at)),
  );
  const acts = el("span", "mw-disc-msg-acts");
  const quoteBtn = el(
    "button",
    "mw-btn mw-btn--ghost mw-btn--sm",
    globalThis.t.text("workbench.discussion.reply-quote"),
  );
  quoteBtn.type = "button";
  quoteBtn.dataset.discussionAct = "quote";
  quoteBtn.dataset.action = "quote";
  quoteBtn.addEventListener("click", () => onQuote(msg));
  acts.append(quoteBtn);
  if (!msg.thread_id) {
    const topicBtn = el(
      "button",
      "mw-btn mw-btn--ghost mw-btn--sm",
      globalThis.t.text("workbench.discussion.start-topic"),
    );
    topicBtn.type = "button";
    topicBtn.dataset.discussionAct = "topic";
    topicBtn.addEventListener("click", () => onTopic(msg));
    acts.append(topicBtn);
  } else if (onShare) {
    const shareBtn = el(
      "button",
      "mw-btn mw-btn--ghost mw-btn--sm",
      globalThis.t.text("workbench.discussion.share-main"),
    );
    shareBtn.type = "button";
    shareBtn.dataset.discussionAct = "share";
    shareBtn.addEventListener("click", () => onShare(msg));
    acts.append(shareBtn);
  }
  head.append(acts);
  row.append(head);
  /** Someone's words from elsewhere: pressing them leads to the message itself. */
  const reference = (cls: string, act: string, text: string, threadId: string, messageId: string) => {
    const button = el("button", cls + " mw-disc-reference", text);
    button.type = "button";
    button.dataset.discussionAct = act;
    button.title = globalThis.t.text("workbench.discussion.view-original");
    button.addEventListener("click", () => {
      if (getSelection()?.isCollapsed !== false) onFollow(threadId, messageId, act);
    });
    return button;
  };
  const quoted = msg.quoted_message,
    shared = msg.shared_reply;
  if (quoted) {
    row.append(
      reference(
        "mw-disc-msg-quote",
        "open-quote",
        (quoted.author?.display_name || "") + ": " + (quoted.body || globalThis.t.text("workbench.discussion.view-original")),
        quoted.thread_id || "",
        quoted.id,
      ),
    );
  }
  const bodyEl = el("p", "mw-disc-msg-body", msg.body || "");
  if (!msg.body) bodyEl.classList.add("mw-disc-msg-body--empty");
  row.append(bodyEl);
  if (shared) {
    row.append(
      reference(
        "mw-disc-msg-share",
        "open-share",
        (shared.thread_title || "") + " · " + (shared.author?.display_name || "") + ": " + (shared.body || globalThis.t.text("workbench.discussion.objects-only")),
        shared.thread_id,
        shared.message_id,
      ),
    );
  }
  return row;
}

export function paintStream(
  state: DiscussionState,
  { paintAll, saveAttached, steps, trail, hold }: StreamActions,
  scrollEl: HTMLElement | null,
  emptyEl: HTMLElement | null,
) {
  if (!scrollEl) return;
  const keepPlace = hold(scrollEl);
  scrollEl.setAttribute("aria-busy", String(!state.loaded && !state.error));
  const existing = new Map(
    [...scrollEl.querySelectorAll<HTMLElement>(":scope > [data-message]")].map((node) => [node.dataset.message!, node]),
  );
  // An empty conversation is said to be empty only once it has been read.
  if (emptyEl) emptyEl.hidden = !state.loaded || state.messages.length > 0 || Boolean(state.error);
  const onQuote = (msg: ImMessage) => {
    state.quote = {
      id: msg.id,
      sequence: msg.sequence,
      state: "read",
      author: msg.author?.display_name || "",
      body: wordsOf(msg),
    };
    saveAttached();
    paintAll();
    focusBox(state);
  };
  const keep = new Set(state.messages.map((msg) => msg.id));
  for (const [id, node] of existing) if (!keep.has(id)) node.remove();
  let prev = emptyEl?.parentElement === scrollEl ? emptyEl : null;
  for (const msg of state.messages) {
    const old = existing.get(msg.id);
    const node = old || renderMessageRow(
      msg,
      onQuote,
      (source) => void steps.topic(source),
      steps.share,
      (threadId, messageId, act) => trail.follow(threadId, messageId, { message: msg.id, act }),
    );
    // Earlier messages go in above; the rows already here, and the unread line between them, are not moved.
    const above = node.previousElementSibling;
    if (!old || (above?.matches("[data-discussion-unread]") ? above.previousElementSibling : above) !== prev) {
      if (prev) prev.after(node);
      else scrollEl.prepend(node);
    }
    prev = node;
  }
  keepPlace();
}

function paintStatusBars(state: DiscussionState): void {
  const msg = state.error || "",
    isErr = Boolean(msg);
  for (const status of document.querySelectorAll<HTMLElement>(
    "[data-discussion-dock-status], [data-discussion-status]",
  )) {
    if (typeof msg === "string") status.textContent = msg;
    else molisWorkRequest.show(status, msg.cause, globalThis.t.text("workbench.discussion.request-failed"));
    status.classList.toggle("is-error", isErr);
    if (status.hasAttribute("data-discussion-status")) status.hidden = !isErr;
    if (state.retryRefresh && isErr) {
      const retry = el("button", "mw-btn mw-btn--ghost mw-btn--sm", globalThis.t.text("common.control.retry"));
      retry.type = "button";
      retry.addEventListener("click", () => {
        retry.disabled = true;
        state.retryRefresh?.();
      });
      status.prepend(retry);
    }
  }
}

function paintTopicsList(
  state: DiscussionState,
  listEl: HTMLElement,
  selectTarget: (threadId: string) => Promise<void>,
): void {
  const known = new Map([...listEl.querySelectorAll<HTMLElement>("[data-discussion-topic]")].map((row) => [row.dataset.discussionTopic!, row]));
  const rowFor = (id: string, label: string) => {
    const key = id || "main",
      isUnread = Boolean(state.unread?.[id]);
    let btn = known.get(key);
    if (!btn) {
      const made = (btn = el("button", "mw-disc-topic-item"));
      made.type = "button";
      made.dataset.discussionTopic = key;
      made.addEventListener("click", () => void selectTarget(id));
    }
    btn.toggleAttribute("data-unread", isUnread);
    if (state.target.threadId === id) btn.setAttribute("aria-current", "true");
    else btn.removeAttribute("aria-current");
    const parts: HTMLElement[] = [el("span", "mw-disc-topic-name", label)];
    if (isUnread) {
      const dot = el("i", "mw-disc-unread-dot");
      dot.dataset.discussionUnreadDot = "";
      dot.setAttribute("aria-hidden", "true");
      parts.push(dot, el("span", "mw-sr-only", globalThis.t.text("common.presentation.state.unread")));
    }
    replaceChanged(btn, parts);
    return btn;
  };
  const rows = [
    rowFor("", globalThis.t.text("workbench.discussion.main-title")),
    ...sortTopics(state.threads, state.unread).map((thread) => rowFor(thread.id, thread.title)),
  ];
  // The row under someone's hand stays where it is: a message that comes in now is marked, and the order follows once they leave.
  if (inHand(listEl)) {
    const here = [...listEl.children].filter((row) => rows.includes(row as HTMLElement));
    rows.sort((one, other) => (here.indexOf(one) + 1 || rows.length + 1) - (here.indexOf(other) + 1 || rows.length + 1));
  }
  replaceChanged(listEl, rows);
}

const pointed = new WeakSet<HTMLElement>();
/** Someone is choosing from the list: with the mouse over it, or with the keyboard in it. */
const inHand = (list: HTMLElement) => pointed.has(list) || Boolean(list.querySelector(":focus-visible"));
function watchHand(list: HTMLElement, left: () => void): void {
  if (list.dataset.bound) return;
  list.dataset.bound = "1";
  list.addEventListener("pointerenter", (event) => {
    if (event.pointerType === "mouse") pointed.add(list);
  });
  list.addEventListener("pointerleave", () => {
    if (pointed.delete(list)) left();
  });
  list.addEventListener("focusout", (event) => {
    if (!list.contains(event.relatedTarget as Node | null)) setTimeout(left, 0);
  });
}

function paintSourceAndQuote(state: DiscussionState, prefix: "" | "dock-"): void {
  const sourceBar = document.querySelector<HTMLElement>("[data-discussion-" + prefix + "source]");
  const sourceCopy = document.querySelector<HTMLElement>("[data-discussion-" + prefix + "source-copy]");
  if (sourceBar && sourceCopy) {
    sourceBar.hidden = !state.sourceMessage;
    if (state.sourceMessage)
      sourceCopy.textContent = globalThis.t.text("workbench.discussion.from-source", {
        text: wordsOf(state.sourceMessage),
      });
  }
  const quoteBar = document.querySelector<HTMLElement>("[data-discussion-" + prefix + "quote]");
  const quoteCopy = document.querySelector<HTMLButtonElement>("[data-discussion-" + prefix + "quote-copy]");
  if (quoteBar && quoteCopy) {
    quoteBar.hidden = !state.quote;
    quoteCopy.disabled = state.quote?.state !== "read";
    if (state.quote)
      quoteCopy.textContent =
        state.quote.state === "read"
          ? globalThis.t.text("workbench.discussion.quoting", { author: state.quote.author, text: state.quote.body })
          : state.quote.state === "gone"
            ? globalThis.t.text("workbench.discussion.message-unavailable")
            : globalThis.t.text("workbench.discussion.quote-loading");
  }
}

/** The objects that go with the next message, in the order they are sent. */
function paintSubjectChips(state: DiscussionState, saveAttached: () => void, paintAll: () => void): void {
  const { t } = globalThis;
  for (const bar of document.querySelectorAll<HTMLElement>("[data-discussion-subjects], [data-im-draft-objects]")) {
    const change = (draw: () => void, next: () => string) => {
      draw();
      saveAttached();
      paintAll();
      const button = bar.querySelector<HTMLElement>(next());
      if (button) button.focus();
      else focusBox(state);
    };
    const move = (index: number, by: -1 | 1) =>
      change(
        () => state.subjects.splice(index + by, 0, ...state.subjects.splice(index, 1)),
        // It keeps the button that moved it, or the way back once it can go no further.
        () => {
          const chip = `:scope > :nth-child(${index + by + 1}) `;
          return bar.querySelector(chip + `[data-move="${by}"]`) ? chip + `[data-move="${by}"]` : chip + `[data-move="${-by}"]`;
        },
      );
    replaceChanged(
      bar,
      state.subjects.map((subject, index) => {
        const chip = el("span", "mw-disc-chip"),
          seen = state.checked.get(subject.kind + ":" + subject.id),
          label =
            seen ||
            (seen === undefined
              ? t.text("workbench.discussion.object-checking")
              : t.text("workbench.discussion.object-unavailable")),
          // The button keeps the focus as its object moves, so where that is now is part of what it is called.
          place = { name: label, at: index + 1, count: state.subjects.length };
        const act = (label: string, icon: "x" | "chevron-left" | "chevron-right", attrs: Record<string, string>) =>
          renderButton({ label, variant: "ghost", iconOnly: true, icon, attrs });
        chip.innerHTML =
          (index ? act(t.text("workbench.discussion.move-object-earlier", place), "chevron-left", { "data-move": "-1" }) : "") +
          (index + 1 < state.subjects.length
            ? act(t.text("workbench.discussion.move-object-later", place), "chevron-right", { "data-move": "1" })
            : "") +
          act(t.text("workbench.discussion.remove-object", { name: label }), "x", { "data-remove": "" });
        chip.prepend(el("span", "", label));
        for (const button of chip.querySelectorAll<HTMLElement>("[data-move]"))
          button.addEventListener("click", () => move(index, button.dataset.move === "1" ? 1 : -1));
        chip.querySelector("[data-remove]")!.addEventListener("click", () =>
          change(
            () => state.subjects.splice(index, 1),
            () => `:scope > :nth-child(${Math.min(index + 1, state.subjects.length)}) [data-remove]`,
          ),
        );
        return chip;
      }),
    );
    bar.hidden = state.subjects.length === 0;
  }
}

// Amber pending approval card ("轮到你") ALWAYS keeps the page's sole mw-btn--primary over discussion Send.
function syncPrimaryYield(): void {
  const yieldPrimary = Boolean(
    document.querySelector<HTMLElement>("[data-work-stack] .work-stack-card .mw-btn--primary")?.checkVisibility(),
  );
  const dockSend = document.querySelector<HTMLButtonElement>("[data-discussion-dock-send]");
  if (dockSend) {
    dockSend.dataset.primaryYielded = String(yieldPrimary);
    dockSend.classList.toggle("mw-btn--primary", !yieldPrimary);
    dockSend.classList.toggle("mw-btn--secondary", yieldPrimary);
  }
  const island = document.querySelector<HTMLElement>("[data-assistant-island]");
  const bottomSend = island?.querySelector<HTMLButtonElement>("[data-assistant-composer] [data-composer-send]");
  if (bottomSend && island?.dataset.receiver === "discussion") {
    bottomSend.dataset.primaryYielded = String(yieldPrimary);
    bottomSend.classList.toggle("mw-btn--primary", !yieldPrimary);
    bottomSend.classList.toggle("mw-btn--secondary", yieldPrimary);
  }
}

interface ViewActions {
  selectTarget(threadId: string): Promise<void>;
  roomPath(): string;
  settle(): Sender["settle"];
  steps(): Steps;
  trail(): Trail;
}

/** The bottom and the right side render one conversation. `reading.ts` keeps the one place the person is at in it. */
export function createView(
  state: DiscussionState,
  drafts: Drafts,
  { selectTarget, roomPath, settle, steps, trail }: ViewActions,
  reading: Reading,
  discussionObjects?: DiscussionObjects,
) {
  const setError = (message: DiscussionState["error"], retryRefresh: DiscussionState["retryRefresh"] = null) => {
    state.error = message || "";
    // Something else is said now, or nothing.
    if (state.error !== state.waiting) state.waiting = "";
    state.retryRefresh = retryRefresh;
    paintStatusBars(state);
  };
  const totalUnreadCount = () =>
    Object.values(state.unread || {}).reduce<number>(
      (sum, val) => sum + (typeof val === "number" ? val : val ? 1 : 0),
      0,
    );
  const visibleInSide = () =>
    Boolean(
      state.dockedRight &&
        document.querySelector<HTMLElement>("[data-discussion-dock]")?.checkVisibility({ visibilityProperty: true }),
    );
  const emitState = () => {
    const unreadCount = totalUnreadCount();
    const visibleAnywhere = state.bottomActive || visibleInSide();
    document.dispatchEvent(
      new CustomEvent("molis:discussion-state", {
        detail: {
          room: state.room,
          threads: sortTopics(state.threads, state.unread),
          unread: state.unread,
          unreadCount,
          showUnreadDot: unreadCount > 0 && !visibleAnywhere,
          target: state.target,
          dockedRight: state.dockedRight,
          bottomActive: state.bottomActive,
        },
      }),
    );
  };
  const stackRoot = document.querySelector<HTMLElement>("[data-work-pop]");
  if (stackRoot)
    new MutationObserver(syncPrimaryYield).observe(stackRoot, { childList: true, subtree: true, attributes: true });

  const bridges = new Map<HTMLElement, DiscussionObjectBridge>();
  const bridgeFor = (container: HTMLElement | null) => {
    if (!container || !discussionObjects) return null;
    let bridge = bridges.get(container);
    if (!bridge) {
      bridge = discussionObjects(container);
      if (bridge) bridges.set(container, bridge);
    }
    return bridge;
  };
  const anyBridge = () =>
    bridgeFor(document.querySelector<HTMLElement>("[data-discussion-dock]")) ||
    bridgeFor(document.querySelector<HTMLElement>("[data-discussion-bottom]"));
  const paintTopics = () => {
    for (const list of document.querySelectorAll<HTMLElement>(
      "[data-discussion-topics], [data-discussion-dock-topics]",
    )) {
      watchHand(list, paintTopics);
      paintTopicsList(state, list, async (threadId) => {
        steps().leave();
        await selectTarget(threadId);
      });
    }
  };
  const activeTitle = () =>
    state.target.threadId
      ? state.threads.find((t) => t.id === state.target.threadId)?.title ||
        globalThis.t.text("workbench.discussion.topic-untitled")
      : globalThis.t.text("workbench.discussion.main-title");

  const paintNotices = () => drawNotices(state, drafts, settle());
  const paintAttached = () => {
    paintSourceAndQuote(state, "");
    paintSourceAndQuote(state, "dock-");
    paintSubjectChips(state, drafts.saveAttached, () => {
      paintAttached();
      // The bottom's box can be sent for the objects alone, so it follows what is left of them.
      emitState();
    });
  };
  const checkAttached = createAttachedCheck(
    state,
    roomPath,
    async (query) => (state.room ? anyBridge()?.search(state.room.id, query, new AbortController().signal) : undefined),
    paintAttached,
  );
  const paintDraft = () => {
    drafts.showInDock();
    paintAttached();
    paintNotices();
  };
  const paintAll = () => {
    const needsName = Boolean(state.booted && !state.member);
    for (const gate of document.querySelectorAll<HTMLElement>(
      "[data-discussion-name-gate], [data-discussion-dock-name-gate]",
    ))
      gate.hidden = !needsName;
    const actions: StreamActions = {
      paintAll,
      saveAttached: drafts.saveAttached,
      steps: steps(),
      trail: trail(),
      hold: reading.hold,
    };
    paintStream(
      state,
      actions,
      document.querySelector<HTMLElement>("[data-discussion-messages]"),
      document.querySelector<HTMLElement>("[data-discussion-empty]"),
    );
    paintTopics();
    const membersEl = document.querySelector<HTMLElement>("[data-discussion-members]");
    if (membersEl) membersEl.replaceChildren(...state.members.map((m) => el("li", "", m.display_name)));
    const dockTitle = document.querySelector<HTMLElement>("[data-discussion-dock-title]"),
      dockMeta = document.querySelector<HTMLElement>("[data-discussion-dock-meta]");
    if (dockTitle) dockTitle.textContent = activeTitle();
    if (dockMeta)
      dockMeta.textContent = state.members.length
        ? globalThis.t.text("workbench.discussion.member-count", { count: state.members.length })
        : "";
    paintStream(
      state,
      actions,
      document.querySelector<HTMLElement>("[data-discussion-dock-messages]"),
      document.querySelector<HTMLElement>("[data-discussion-dock-empty]"),
    );
    paintDraft();
    paintStatusBars(state);
    steps().paint();
    trail().paint();
    const bottomContainer = document.querySelector<HTMLElement>("[data-discussion-bottom]"),
      bottomScroll = document.querySelector<HTMLElement>("[data-discussion-messages]");
    if (bottomContainer && bottomScroll)
      bridgeFor(bottomContainer)?.update(
        state.room?.id || "",
        bottomScroll,
        Boolean(state.room && !bottomContainer.closest("[hidden]")),
      );
    const dockContainer = document.querySelector<HTMLElement>("[data-discussion-dock]"),
      dockScroll = document.querySelector<HTMLElement>("[data-discussion-dock-messages]");
    if (dockContainer && dockScroll)
      bridgeFor(dockContainer)?.update(state.room?.id || "", dockScroll, Boolean(state.room && visibleInSide()));
    syncPrimaryYield();
    reading.settle();
    emitState();
  };
  return {
    paintAll,
    paintDraft,
    paintNotices,
    checkAttached,
    paintTopics,
    emitState,
    setError,
    syncPrimaryYield,
    activeTitle,
    totalUnreadCount,
    anyBridge,
  };
}
export type DiscussionView = ReturnType<typeof createView>;
