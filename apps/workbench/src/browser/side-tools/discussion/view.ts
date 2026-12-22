import { renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ImMessage, ImSearchPage, ImThread } from "@molis-ai/molis-work-contracts/services/im";
import type { DiscussionObjectBridge } from "../../project-position.js";
import { el, imApi, projectId, type DiscussionState, type Drafts, type Room } from "./room.js";
import { sortDiscussionTopics as sortTopics } from "./topics.js";

export type DiscussionObjects = (container: HTMLElement) => DiscussionObjectBridge | undefined;

type MessageAction = (message: ImMessage) => void;
interface StreamActions {
  paintAll(): void;
  setError(message: DiscussionState["error"]): void;
  refreshRoom(): Promise<void>;
  selectTarget(threadId: string): Promise<void>;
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
      quoteCopy.textContent = globalThis.t.text("workbench.discussion.quoting", {
        author: state.quote.author,
        text: state.quote.body,
      });
  }
}

function paintSubjectChips(state: DiscussionState, saveSubjects: () => void, paintAll: () => void): void {
  for (const bar of document.querySelectorAll<HTMLElement>("[data-discussion-subjects], [data-im-draft-objects]")) {
    bar.replaceChildren(
      ...state.subjects.map((subject, index) => {
        const chip = el("span", "mw-disc-chip");
        chip.innerHTML = renderButton({
          label: globalThis.t.text("workbench.discussion.remove-object", { name: subject.label }),
          variant: "ghost",
          iconOnly: true,
          icon: "x",
        });
        chip.prepend(el("span", "", subject.label));
        chip.querySelector("button")!.addEventListener("click", () => {
          state.subjects.splice(index, 1);
          saveSubjects();
          paintAll();
        });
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
  refreshRoom(): Promise<void>;
  selectTarget(threadId: string): Promise<void>;
}

/** The bottom composer and the dock render one conversation, with independent focus and scroll. */
export function createView(
  state: DiscussionState,
  { draftKey, readDraft, saveSubjects }: Drafts,
  { refreshRoom, selectTarget }: ViewActions,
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

  const paintDraft = () => {
    const dockInput = document.querySelector<HTMLTextAreaElement>("[data-discussion-dock-input]");
    if (dockInput && dockInput.dataset.draftFor !== draftKey()) {
      dockInput.value = readDraft().text;
      dockInput.dataset.draftFor = draftKey();
      dockInput.toggleAttribute("data-draft-kept", true);
    }
    paintSubjectChips(state, saveSubjects, paintAll);
  };
  const paintAll = () => {
    const needsName = Boolean(state.booted && !state.member);
    for (const gate of document.querySelectorAll<HTMLElement>(
      "[data-discussion-name-gate], [data-discussion-dock-name-gate]",
    ))
      gate.hidden = !needsName;
    const actions: StreamActions = { paintAll, setError, refreshRoom, selectTarget };
    paintStream(
      state,
      actions,
      document.querySelector<HTMLElement>("[data-discussion-messages]"),
      document.querySelector<HTMLElement>("[data-discussion-empty]"),
      document.querySelector<HTMLElement>("[data-discussion-latest]"),
    );
    paintTopics();
    const membersEl = document.querySelector<HTMLElement>("[data-discussion-members]");
    if (membersEl) membersEl.replaceChildren(...state.members.map((m) => el("li", "", m.display_name)));
    paintSourceAndQuote(state, "");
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
      document.querySelector<HTMLElement>("[data-discussion-dock-latest]"),
    );
    paintSourceAndQuote(state, "dock-");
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
    emitState();
  };
  return {
    paintAll,
    paintDraft,
    paintTopics,
    visibleInSide,
    emitState,
    setError,
    syncPrimaryYield,
    activeTitle,
    totalUnreadCount,
    anyBridge,
  };
}
export type DiscussionView = ReturnType<typeof createView>;

export function bindScroll(
  state: DiscussionState,
  selectTarget: Room["selectTarget"],
  scrollEl: HTMLElement | null,
  latestBtn: HTMLElement | null,
): void {
  if (!scrollEl || scrollEl.dataset.discScrollBound) return;
  scrollEl.dataset.discScrollBound = "1";
  scrollEl.addEventListener(
    "scroll",
    () => {
      const gap = scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight;
      const following = state.before === null && gap <= 48;
      scrollEl.dataset.follow = following ? "following" : "detached";
      if (latestBtn) latestBtn.hidden = following;
    },
    { passive: true },
  );
  latestBtn?.addEventListener("click", () => {
    if (state.before !== null) {
      void selectTarget(state.target.threadId);
      return;
    }
    scrollEl.dataset.follow = "following";
    scrollEl.scrollTop = scrollEl.scrollHeight;
    latestBtn.hidden = true;
  });
}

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
  saveSubjects: () => void,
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
                if (!state.subjects.some((s) => s.kind === item.kind && s.id === item.id)) {
                  state.subjects.push({ kind: item.kind, id: item.id, label: item.label || item.id });
                  saveSubjects();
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
