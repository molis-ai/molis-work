import { renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { DiscussionObjectBridge } from "../../project-position-discussion.js";
import type { Drafts } from "./drafts.js";
import { el, type DiscussionState } from "./model.js";
import { sortDiscussionTopics as sortTopics } from "./topics.js";
import { paintStream } from "./stream.js";

export type DiscussionObjects = (container: HTMLElement) => DiscussionObjectBridge | undefined;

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
  const paintStatus = () => {
    const msg = state.error || "";
    const isErr = Boolean(msg);
    for (const status of document.querySelectorAll<HTMLElement>("[data-discussion-dock-status], [data-discussion-status]")) {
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
  };

  const setError = (message: DiscussionState["error"], retryRefresh: DiscussionState["retryRefresh"] = null) => {
    state.error = message || "";
    state.retryRefresh = retryRefresh;
    paintStatus();
  };

  const totalUnreadCount = () =>
    Object.values(state.unread || {}).reduce<number>((sum, val) => sum + (typeof val === "number" ? val : val ? 1 : 0), 0);

  // An open column may have put this discussion away to make room for another block.
  const visibleInSide = () => Boolean(state.dockedRight && document.querySelector<HTMLElement>("[data-discussion-dock]")?.checkVisibility({ visibilityProperty: true }));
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

  // Amber pending approval card ("轮到你") ALWAYS keeps the page's sole mw-btn--primary over discussion Send.
  const hasAmberPrimary = () =>
    Boolean(document.querySelector<HTMLElement>("[data-work-stack] .work-stack-card .mw-btn--primary")?.checkVisibility());
  const syncPrimaryYield = () => {
    const yieldPrimary = hasAmberPrimary();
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
  };
  const stackRoot = document.querySelector<HTMLElement>("[data-work-pop]");
  if (stackRoot) new MutationObserver(syncPrimaryYield).observe(stackRoot, { childList: true, subtree: true, attributes: true });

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

  const paintTopicsInto = (listEl: HTMLElement) => {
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
      btn.addEventListener("click", () => {
        void selectTarget(id);
      });
      return btn;
    };
    listEl.append(makeRow("", globalThis.t.text("workbench.discussion.main-title"), Boolean(state.unread?.[""]), !state.target.threadId));
    for (const thread of sortTopics(state.threads, state.unread)) {
      listEl.append(makeRow(thread.id, thread.title, Boolean(state.unread?.[thread.id]), state.target.threadId === thread.id));
    }
  };

  const paintTopics = () => {
    for (const list of document.querySelectorAll<HTMLElement>("[data-discussion-topics], [data-discussion-dock-topics]"))
      paintTopicsInto(list);
  };

  const activeTitle = () => {
    if (state.target.threadId) {
      return state.threads.find((t) => t.id === state.target.threadId)?.title || globalThis.t.text("workbench.discussion.topic-untitled");
    }
    return globalThis.t.text("workbench.discussion.main-title");
  };

  const paintAll = () => {
    const needsName = Boolean(state.booted && !state.member);
    for (const gate of document.querySelectorAll<HTMLElement>("[data-discussion-name-gate], [data-discussion-dock-name-gate]"))
      gate.hidden = !needsName;

    // Bottom stream & side rail
    paintStream(
      state,
      { paintAll, setError, refreshRoom, selectTarget },
      document.querySelector<HTMLElement>("[data-discussion-messages]"),
      document.querySelector<HTMLElement>("[data-discussion-empty]"),
      document.querySelector<HTMLElement>("[data-discussion-latest]"),
    );
    paintTopics();

    const membersEl = document.querySelector<HTMLElement>("[data-discussion-members]");
    if (membersEl) {
      membersEl.replaceChildren(...state.members.map((m) => el("li", "", m.display_name)));
    }
    const sourceBar = document.querySelector<HTMLElement>("[data-discussion-source]"),
      sourceCopy = document.querySelector<HTMLElement>("[data-discussion-source-copy]");
    if (sourceBar && sourceCopy) {
      sourceBar.hidden = !state.sourceMessage;
      if (state.sourceMessage)
        sourceCopy.textContent = globalThis.t.text("workbench.discussion.from-source", { text: state.sourceMessage.body || "" });
    }
    const quoteBar = document.querySelector<HTMLElement>("[data-discussion-quote]"),
      quoteCopy = document.querySelector<HTMLElement>("[data-discussion-quote-copy]");
    if (quoteBar && quoteCopy) {
      quoteBar.hidden = !state.quote;
      if (state.quote)
        quoteCopy.textContent = globalThis.t.text("workbench.discussion.quoting", { author: state.quote.author, text: state.quote.body });
    }

    // Right-rail dock (View E)
    const dockTitle = document.querySelector<HTMLElement>("[data-discussion-dock-title]"),
      dockMeta = document.querySelector<HTMLElement>("[data-discussion-dock-meta]");
    if (dockTitle) dockTitle.textContent = activeTitle();
    if (dockMeta)
      dockMeta.textContent = state.members.length
        ? globalThis.t.text("workbench.discussion.member-count", { count: state.members.length })
        : "";
    paintStream(
      state,
      { paintAll, setError, refreshRoom, selectTarget },
      document.querySelector<HTMLElement>("[data-discussion-dock-messages]"),
      document.querySelector<HTMLElement>("[data-discussion-dock-empty]"),
      document.querySelector<HTMLElement>("[data-discussion-dock-latest]"),
    );
    const dockSource = document.querySelector<HTMLElement>("[data-discussion-dock-source]"),
      dockSourceCopy = document.querySelector<HTMLElement>("[data-discussion-dock-source-copy]");
    if (dockSource && dockSourceCopy) {
      dockSource.hidden = !state.sourceMessage;
      if (state.sourceMessage)
        dockSourceCopy.textContent = globalThis.t.text("workbench.discussion.from-source", { text: state.sourceMessage.body || "" });
    }
    const dockQuote = document.querySelector<HTMLElement>("[data-discussion-dock-quote]"),
      dockQuoteCopy = document.querySelector<HTMLElement>("[data-discussion-dock-quote-copy]");
    if (dockQuote && dockQuoteCopy) {
      dockQuote.hidden = !state.quote;
      if (state.quote)
        dockQuoteCopy.textContent = globalThis.t.text("workbench.discussion.quoting", {
          author: state.quote.author,
          text: state.quote.body,
        });
    }
    const dockInput = document.querySelector<HTMLTextAreaElement>("[data-discussion-dock-input]");
    if (dockInput && dockInput.dataset.draftFor !== draftKey()) {
      dockInput.value = readDraft().text;
      dockInput.dataset.draftFor = draftKey();
      dockInput.toggleAttribute("data-draft-kept", true);
    }
    paintStatus();
    for (const bar of document.querySelectorAll<HTMLElement>("[data-discussion-subjects], [data-im-draft-objects]")) {
      bar.replaceChildren(
        ...state.subjects.map((subject, index) => {
          const chip = el("span", "mw-disc-chip");
          chip.innerHTML = renderButton({
            label: globalThis.t.text("workbench.discussion.remove-object", { name: subject.label }),
            variant: "ghost", iconOnly: true, icon: "x",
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
    const bottomContainer = document.querySelector<HTMLElement>("[data-discussion-bottom]"),
      bottomScroll = document.querySelector<HTMLElement>("[data-discussion-messages]");
    if (bottomContainer && bottomScroll) {
      bridgeFor(bottomContainer)?.update(state.room?.id || "", bottomScroll, Boolean(state.room && !bottomContainer.closest("[hidden]")));
    }
    const dockContainer = document.querySelector<HTMLElement>("[data-discussion-dock]"),
      dockScroll = document.querySelector<HTMLElement>("[data-discussion-dock-messages]");
    if (dockContainer && dockScroll) {
      bridgeFor(dockContainer)?.update(
        state.room?.id || "",
        dockScroll,
        Boolean(state.room && visibleInSide()),
      );
    }
    syncPrimaryYield();
    emitState();
  };

  return { paintAll, paintTopics, visibleInSide, emitState, setError, syncPrimaryYield, activeTitle, totalUnreadCount, anyBridge };
}

export type DiscussionView = ReturnType<typeof createView>;
