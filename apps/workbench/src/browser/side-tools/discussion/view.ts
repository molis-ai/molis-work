import { renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ImMessage, ImSearchPage, ImThread } from "@molis-ai/molis-work-contracts/services/im";
import type { DiscussionObjectBridge } from "../../project-position.js";
import { createAttachedCheck, type Drafts } from "./drafts.js";
import type { Sender } from "./outgoing.js";
import type { Reading } from "./reading.js";
import { el, errorText, imApi, projectId, type DiscussionState, type Room } from "./room.js";
import { sortDiscussionTopics as sortTopics } from "./topics.js";

export type DiscussionObjects = (container: HTMLElement) => DiscussionObjectBridge | undefined;

type MessageAction = (message: ImMessage) => void;
interface StreamActions {
  paintAll(): void;
  setError(message: DiscussionState["error"]): void;
  saveAttached(): void;
  reread(): Promise<void>;
  selectTarget(threadId: string): Promise<void>;
  hold: Reading["hold"];
}

const formatTime = (iso: string) => (iso ? globalThis.format.date(String(iso), "time") : "");

function renderMessageRow(
  msg: ImMessage,
  onQuote: MessageAction,
  onTopic: MessageAction,
  onShare: MessageAction,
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
  if (msg.quoted_message) {
    row.append(
      el(
        "div",
        "mw-disc-msg-quote",
        (msg.quoted_message.author?.display_name || "") +
          (msg.quoted_message.body ? ": " + msg.quoted_message.body : ""),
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
}

export function paintStream(
  state: DiscussionState,
  { paintAll, setError, saveAttached, reread, selectTarget, hold }: StreamActions,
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
      body: msg.body || "",
    };
    saveAttached();
    paintAll();
    const input =
      scrollEl.closest("[data-discussion-dock]")?.querySelector<HTMLTextAreaElement>("[data-discussion-dock-input]") ||
      document.querySelector<HTMLElement>("[data-assistant-composer] .mw-composer__input");
    if (input && input.checkVisibility?.()) input.focus();
  };
  const onTopic = async (msg: ImMessage) => {
    if (!state.room) return;
    const room = state.room.id;
    // The topic's name is a field of its own the person writes; the message it starts from stays whole and linked (决定 91).
    const title = String(
      (await globalThis.molisWorkPagePrompt?.({
        title: globalThis.t.text("workbench.discussion.topic-title-placeholder"),
        confirmLabel: globalThis.t.text("workbench.discussion.create-topic"),
      })) || "",
    ).trim();
    if (!title || state.room?.id !== room) return;
    try {
      setError("");
      const res = await imApi<{ thread: ImThread }>("/rooms/" + encodeURIComponent(room) + "/threads", {
        client_id: crypto.randomUUID(),
        title,
        source_message_id: msg.id,
      });
      if (state.room?.id !== room) return;
      await reread();
      if (res.thread?.id && state.room?.id === room) await selectTarget(res.thread.id);
    } catch (error) {
      if (state.room?.id === room) setError({ cause: error });
    }
  };
  const onShare = async (msg: ImMessage) => {
    if (!state.room || !state.target.threadId) return;
    const room = state.room.id;
    try {
      setError("");
      await imApi(
        "/rooms/" +
          encodeURIComponent(state.room.id) +
          "/threads/" +
          encodeURIComponent(state.target.threadId) +
          "/share",
        {
          client_id: crypto.randomUUID(),
          message_id: msg.id,
        },
      );
      if (state.room?.id === room) await reread();
    } catch (error) {
      if (state.room?.id === room) setError({ cause: error });
    }
  };
  const keep = new Set(state.messages.map((msg) => msg.id));
  for (const [id, node] of existing) if (!keep.has(id)) node.remove();
  let prev = emptyEl?.parentElement === scrollEl ? emptyEl : null;
  for (const msg of state.messages) {
    const old = existing.get(msg.id);
    const node = old || renderMessageRow(msg, onQuote, onTopic, onShare);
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
  listEl.replaceChildren();
  const makeRow = (id: string, label: string, isUnread: boolean, active: boolean) => {
    const btn = el("button", "mw-disc-topic-item");
    btn.type = "button";
    btn.dataset.discussionTopic = id || "main";
    if (active) btn.setAttribute("aria-current", "true");
    btn.append(el("span", "mw-disc-topic-name", label));
    if (isUnread) {
      const dot = el("i", "mw-disc-unread-dot");
      dot.dataset.discussionUnreadDot = "";
      dot.setAttribute("aria-hidden", "true");
      btn.dataset.unread = "";
      btn.append(dot, el("span", "mw-sr-only", globalThis.t.text("common.presentation.state.unread")));
    }
    btn.addEventListener("click", () => void selectTarget(id));
    return btn;
  };
  listEl.append(
    makeRow(
      "",
      globalThis.t.text("workbench.discussion.main-title"),
      Boolean(state.unread?.[""]),
      !state.target.threadId,
    ),
  );
  for (const thread of sortTopics(state.threads, state.unread)) {
    listEl.append(
      makeRow(thread.id, thread.title, Boolean(state.unread?.[thread.id]), state.target.threadId === thread.id),
    );
  }
}

function paintSourceAndQuote(state: DiscussionState, prefix: "" | "dock-"): void {
  const sourceBar = document.querySelector<HTMLElement>("[data-discussion-" + prefix + "source]");
  const sourceCopy = document.querySelector<HTMLElement>("[data-discussion-" + prefix + "source-copy]");
  if (sourceBar && sourceCopy) {
    sourceBar.hidden = !state.sourceMessage;
    if (state.sourceMessage)
      sourceCopy.textContent = globalThis.t.text("workbench.discussion.from-source", {
        text: state.sourceMessage.body || "",
      });
  }
  const quoteBar = document.querySelector<HTMLElement>("[data-discussion-" + prefix + "quote]");
  const quoteCopy = document.querySelector<HTMLElement>("[data-discussion-" + prefix + "quote-copy]");
  if (quoteBar && quoteCopy) {
    quoteBar.hidden = !state.quote;
    if (state.quote)
      quoteCopy.textContent =
        state.quote.state === "read"
          ? globalThis.t.text("workbench.discussion.quoting", { author: state.quote.author, text: state.quote.body })
          : state.quote.state === "gone"
            ? globalThis.t.text("workbench.discussion.message-unavailable")
            : globalThis.t.text("workbench.discussion.quote-loading");
  }
}

function paintSubjectChips(state: DiscussionState, saveAttached: () => void, paintAll: () => void): void {
  for (const bar of document.querySelectorAll<HTMLElement>("[data-discussion-subjects], [data-im-draft-objects]")) {
    bar.replaceChildren(
      ...state.subjects.map((subject, index) => {
        const chip = el("span", "mw-disc-chip"),
          seen = state.checked.get(subject.kind + ":" + subject.id),
          label =
            seen ||
            (seen === undefined
              ? globalThis.t.text("workbench.discussion.object-checking")
              : globalThis.t.text("workbench.discussion.object-unavailable"));
        chip.innerHTML = renderButton({
          label: globalThis.t.text("workbench.discussion.remove-object", { name: label }),
          variant: "ghost",
          iconOnly: true,
          icon: "x",
        });
        chip.prepend(el("span", "", label));
        chip.querySelector("button")!.addEventListener("click", () => {
          state.subjects.splice(index, 1);
          saveAttached();
          paintAll();
        });
        return chip;
      }),
    );
    bar.hidden = state.subjects.length === 0;
  }
}

/** A line above the box with what can be done about it, and the words it is about. */
function noticeRow(line: string, text: string, actions: [label: string, run: (button: HTMLButtonElement) => void][]) {
  const row = el("div", "mw-disc-notice"),
    acts = el("div", "mw-disc-notice-acts");
  row.append(el("span", "", line));
  if (text) row.append(el("p", "mw-disc-notice-text", text));
  for (const [label, run] of actions) {
    const button = el("button", "mw-btn mw-btn--ghost mw-btn--sm", label);
    button.type = "button";
    button.addEventListener("click", () => run(button));
    acts.append(button);
  }
  if (actions.length) row.append(acts);
  return row;
}
const copyAction = (text: () => string): [string, (button: HTMLButtonElement) => void] => [
  globalThis.t.text("common.control.copy"),
  (button) => {
    const say = (words: string) => {
      button.textContent = words;
    };
    Promise.resolve()
      .then(() => navigator.clipboard.writeText(text()))
      .then(
        () => say(globalThis.t.text("common.request-client.copied")),
        () => say(globalThis.t.text("common.request-client.could-not-copy")),
      );
  },
];

function outgoingRow(settle: Sender["settle"]): HTMLElement | null {
  const entry = settle.current();
  if (!entry) {
    const returned = settle.returned();
    return returned
      ? noticeRow(
          globalThis.t.text("workbench.discussion.not-sent") + (returned.cause ? " " + errorText(returned.cause) : ""),
          "",
          [],
        )
      : null;
  }
  const { text } = entry.draft,
    reason = entry.cause ? " " + errorText(entry.cause) : "";
  if (entry.state === "confirmed") return noticeRow(globalThis.t.text("workbench.discussion.checked-sent"), "", []);
  if (entry.asking || entry.state === "sending") {
    if (!entry.slow && entry.state === "sending") return null;
    return noticeRow(
      entry.state === "unsure"
        ? globalThis.t.text("workbench.discussion.checking")
        : globalThis.t.text("workbench.discussion.sending"),
      text,
      [],
    );
  }
  const refused = entry.state === "refused";
  return noticeRow(
    (refused
      ? globalThis.t.text("workbench.discussion.not-sent")
      : globalThis.t.text("workbench.discussion.unconfirmed")) + reason,
    text,
    [
      [
        refused ? globalThis.t.text("common.control.retry") : globalThis.t.text("workbench.discussion.check-send"),
        () => void settle.again(),
      ],
      copyAction(() => text),
      [
        refused ? globalThis.t.text("workbench.discussion.discard") : globalThis.t.text("workbench.discussion.stop-checking"),
        settle.dismiss,
      ],
    ],
  );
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
  reread(): Promise<void>;
  selectTarget(threadId: string): Promise<void>;
  roomPath(): string;
  settle(): Sender["settle"];
}

/** The bottom and the right side render one conversation. `reading.ts` keeps the one place the person is at in it. */
export function createView(
  state: DiscussionState,
  drafts: Drafts,
  { reread, selectTarget, roomPath, settle }: ViewActions,
  reading: Reading,
  discussionObjects?: DiscussionObjects,
) {
  const setError = (message: DiscussionState["error"], retryRefresh: DiscussionState["retryRefresh"] = null) => {
    state.error = message || "";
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
    ))
      paintTopicsList(state, list, selectTarget);
  };
  const activeTitle = () =>
    state.target.threadId
      ? state.threads.find((t) => t.id === state.target.threadId)?.title ||
        globalThis.t.text("workbench.discussion.topic-untitled")
      : globalThis.t.text("workbench.discussion.main-title");

  const paintNotices = () => {
    for (const place of document.querySelectorAll<HTMLElement>("[data-discussion-notices]")) {
      const rows = [
        outgoingRow(settle()),
        drafts.onlyHere() || settle().onlyHere()
          ? noticeRow(globalThis.t.text("workbench.discussion.draft-only-here"), "", [
              [globalThis.t.text("common.control.retry"), settle().saveAgain],
              copyAction(() => (drafts.onlyHere() ? drafts.text() : settle().current()?.draft.text) || ""),
            ])
          : null,
      ].filter((row) => row !== null);
      place.replaceChildren(...rows);
      place.hidden = !rows.length;
    }
  };
  const paintAttached = () => {
    paintSourceAndQuote(state, "");
    paintSourceAndQuote(state, "dock-");
    paintSubjectChips(state, drafts.saveAttached, paintAttached);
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
      setError,
      saveAttached: drafts.saveAttached,
      reread,
      selectTarget,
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

export function bindSearch(
  state: DiscussionState,
  selectTarget: Room["selectTarget"],
  input: HTMLInputElement | null,
  results: HTMLElement | null,
): void {
  if (!input || !results || input.dataset.bound) return;
  input.dataset.bound = "1";
  let timer: ReturnType<typeof setTimeout> | undefined,
    revision = 0;
  input.addEventListener("input", () => {
    clearTimeout(timer);
    const mine = ++revision;
    results.hidden = true;
    results.replaceChildren();
    const q = input.value.trim(),
      room = state.room?.id,
      project = projectId();
    if (!q || !room) return;
    const current = () => mine === revision && room === state.room?.id && project === projectId();
    const button = (label: string, run: (node: HTMLButtonElement) => void) => {
      const node = el("button", "mw-disc-topic-item", label);
      node.type = "button";
      node.addEventListener("click", () => {
        if (current()) run(node);
      });
      return node;
    };
    const choose = (message: ImMessage) => {
      ++revision;
      results.hidden = true;
      const drawer = results.closest<HTMLElement>("[data-discussion-dock-drawer]");
      if (drawer) {
        drawer.hidden = true;
        document
          .querySelector<HTMLElement>("[data-discussion-dock-topics-toggle]")
          ?.setAttribute("aria-expanded", "false");
      }
      void selectTarget(message.thread_id || "", message.id);
    };
    const searchPage = async (cursor: string | null, control?: HTMLElement) => {
      if (!current()) return;
      if (control?.tagName === "BUTTON") (control as HTMLButtonElement).disabled = true;
      try {
        const res = await imApi<ImSearchPage>(
          "/rooms/" +
            encodeURIComponent(room) +
            "/search?q=" +
            encodeURIComponent(q) +
            "&page_size=12" +
            (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""),
        );
        if (!current()) return;
        control?.remove();
        for (const message of res.items)
          results.append(
            button((message.author?.display_name || "") + ": " + (message.body || ""), () => choose(message)),
          );
        if (res.next_cursor)
          results.append(
            button(globalThis.t.text("workbench.discussion.search-more"), (more) => searchPage(res.next_cursor, more)),
          );
        if (!results.childElementCount)
          results.append(el("p", "mw-disc-empty", globalThis.t.text("workbench.discussion.search-empty")));
      } catch {
        if (!current()) return;
        control?.remove();
        const row = el("div", "mw-disc-search-error", globalThis.t.text("workbench.discussion.search-failed"));
        row.setAttribute("role", "alert");
        row.append(
          button(globalThis.t.text("common.control.retry"), (retry) => {
            retry.disabled = true;
            return searchPage(cursor, row);
          }),
        );
        results.append(row);
      }
      results.hidden = false;
    };
    timer = setTimeout(() => void searchPage(null), 220);
  });
}

export function bindObjectDialog(
  state: DiscussionState,
  saveAttached: () => void,
  view: DiscussionView,
  ensureReady: Room["ensureReady"],
): void {
  const objectDialog = document.querySelector<HTMLDialogElement>("[data-discussion-object-dialog]");
  const objectQuery = document.querySelector<HTMLInputElement>("[data-discussion-object-query]");
  const objectChoices = document.querySelector<HTMLElement>("[data-im-object-choices]");
  if (!objectDialog || !objectQuery || !objectChoices || objectDialog.dataset.bound) return;
  objectDialog.dataset.bound = "1";
  let searchAbort: AbortController | null = null,
    searchTimer: ReturnType<typeof setTimeout> | undefined;
  const runObjectSearch = async () => {
    const q = objectQuery.value.trim();
    searchAbort?.abort();
    if (!q || !state.room) {
      objectChoices.replaceChildren();
      return;
    }
    const bridge = view.anyBridge();
    if (!bridge) return;
    const controller = (searchAbort = new AbortController());
    try {
      const res = await bridge.search(state.room.id, q, controller.signal);
      if (controller.signal.aborted) return;
      const items = res?.items || [];
      objectChoices.replaceChildren(
        ...(items.length
          ? items.map((item) => {
              const btn = el("button", "mw-disc-topic-item", item.label || item.id);
              btn.type = "button";
              btn.addEventListener("click", () => {
                state.checked.set(item.kind + ":" + item.id, item.label || item.id);
                if (!state.subjects.some((s) => s.kind === item.kind && s.id === item.id)) {
                  state.subjects.push({ kind: item.kind, id: item.id, label: item.label || item.id });
                  saveAttached();
                }
                if (objectDialog.open) objectDialog.close();
                view.paintAll();
              });
              return btn;
            })
          : [el("p", "mw-disc-empty", globalThis.t.text("workbench.discussion.object-search-empty"))]),
      );
    } catch {
      if (controller.signal.aborted) return;
      const row = el("div", "mw-disc-search-error");
      row.setAttribute("role", "alert");
      row.dataset.imObjectSearchError = "";
      const retry = el("button", "mw-btn mw-btn--ghost mw-btn--sm", globalThis.t.text("common.control.retry"));
      retry.type = "button";
      retry.dataset.imObjectSearchRetry = "";
      retry.addEventListener("click", () => void runObjectSearch());
      row.append(el("span", "", globalThis.t.text("workbench.discussion.object-search-failed")), retry);
      objectChoices.replaceChildren(row);
    }
  };
  objectQuery.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => void runObjectSearch(), 80);
  });
  for (const addBtn of document.querySelectorAll<HTMLElement>("[data-im-add-object]")) {
    if (addBtn.dataset.bound) continue;
    addBtn.dataset.bound = "1";
    addBtn.addEventListener("click", async () => {
      if (!(await ensureReady()) || !state.room) return;
      objectQuery.value = "";
      objectChoices.replaceChildren();
      if (!objectDialog.open) objectDialog.showModal();
      objectQuery.focus();
    });
  }
}
