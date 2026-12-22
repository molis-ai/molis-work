import type { ImThread } from "@molis-ai/molis-work-contracts/services/im";
import {
  createDrafts,
  createRoom,
  createSender,
  createState,
  imApi,
  projectId,
  type DiscussionState,
  type Drafts,
  type Room,
  type Sender,
} from "./room.js";
import { sortDiscussionTopics as sortTopics } from "./topics.js";
import {
  bindObjectDialog,
  bindScroll,
  bindSearch,
  createView,
  type DiscussionObjects,
  type DiscussionView,
} from "./view.js";

declare global {
  var molisWorkDiscussion: ReturnType<typeof createDiscussion>["api"] | undefined;
}

function bindDockComposer(
  state: DiscussionState,
  { draftKey, writeDraft }: Drafts,
  setError: DiscussionView["setError"],
  sendMessage: Sender["sendMessage"],
): void {
  const dockForm = document.querySelector<HTMLFormElement>("[data-discussion-dock-form]");
  const dockInput = document.querySelector<HTMLTextAreaElement>("[data-discussion-dock-input]");
  if (!dockForm || !dockInput || dockForm.dataset.bound) return;
  dockForm.dataset.bound = "1";
  let lastCompositionEnd = 0;
  dockInput.addEventListener("compositionend", () => {
    lastCompositionEnd = Date.now();
  });
  dockInput.addEventListener("input", () => {
    dockInput.toggleAttribute("data-draft-kept", writeDraft(dockInput.value));
  });
  dockInput.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229 || Date.now() - lastCompositionEnd < 500) return;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      dockForm.requestSubmit();
    }
  });
  dockForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const text = dockInput.value,
      target = state.target,
      key = draftKey();
    if (!text.trim() && !state.subjects.length) return;
    const out = await sendMessage(text);
    if (out.state === "failed" && !state.error && state.target === target && draftKey() === key)
      setError(globalThis.t.text("workbench.discussion.request-failed"));
  });
}

function createBindings(
  state: DiscussionState,
  drafts: Drafts,
  view: DiscussionView,
  room: Room,
  { sendMessage }: Sender,
) {
  const { paintAll, setError, emitState } = view;
  const { ensureReady, refreshRoom, selectTarget } = room;

  return function bindDom() {
    bindScroll(
      state,
      selectTarget,
      document.querySelector<HTMLElement>("[data-discussion-messages]"),
      document.querySelector<HTMLElement>("[data-discussion-latest]"),
    );
    bindScroll(
      state,
      selectTarget,
      document.querySelector<HTMLElement>("[data-discussion-dock-messages]"),
      document.querySelector<HTMLElement>("[data-discussion-dock-latest]"),
    );
    for (const form of document.querySelectorAll<HTMLFormElement>(
      "[data-discussion-name-form], [data-discussion-dock-name-form]",
    )) {
      if (form.dataset.bound) continue;
      form.dataset.bound = "1";
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        const name = String(form.querySelector("input")?.value || "").trim();
        if (!name) return;
        try {
          setError("");
          await imApi("/session", { display_name: name, client_id: crypto.randomUUID() });
          state.booted = false;
          await ensureReady();
          paintAll();
        } catch (error) {
          setError({ cause: error });
        }
      });
    }
    for (const btn of document.querySelectorAll<HTMLElement>(
      "[data-discussion-quote-clear], [data-discussion-dock-quote-clear]",
    )) {
      if (btn.dataset.bound) continue;
      btn.dataset.bound = "1";
      btn.addEventListener("click", () => {
        state.quote = null;
        paintAll();
      });
    }
    for (const btn of document.querySelectorAll<HTMLElement>(
      "[data-discussion-jump-source], [data-discussion-dock-jump-source]",
    )) {
      if (btn.dataset.bound) continue;
      btn.dataset.bound = "1";
      btn.addEventListener("click", () => {
        if (state.sourceMessage?.id) void selectTarget("", state.sourceMessage.id);
      });
    }
    const newTopicBtn = document.querySelector<HTMLElement>("[data-discussion-new-topic]");
    const newTopicForm = document.querySelector<HTMLFormElement>("[data-discussion-new-topic-form]");
    if (newTopicBtn && newTopicForm && !newTopicBtn.dataset.bound) {
      newTopicBtn.dataset.bound = "1";
      newTopicBtn.addEventListener("click", () => {
        newTopicForm.hidden = !newTopicForm.hidden;
        if (!newTopicForm.hidden) newTopicForm.querySelector("input")?.focus();
      });
      document.querySelector<HTMLElement>("[data-discussion-topic-cancel]")?.addEventListener("click", () => {
        newTopicForm.hidden = true;
      });
      newTopicForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (!(await ensureReady()) || !state.room) return;
        const title = String(
          newTopicForm.querySelector<HTMLInputElement>("[data-discussion-topic-title]")?.value || "",
        ).trim();
        const body = String(
          newTopicForm.querySelector<HTMLTextAreaElement>("[data-discussion-topic-body]")?.value || "",
        ).trim();
        if (!title) return;
        try {
          setError("");
          const res = await imApi<{ thread: ImThread }>("/rooms/" + encodeURIComponent(state.room.id) + "/threads", {
            client_id: crypto.randomUUID(),
            title,
            ...(body ? { body } : {}),
          });
          newTopicForm.reset();
          newTopicForm.hidden = true;
          await refreshRoom();
          if (res.thread?.id) await selectTarget(res.thread.id);
        } catch (error) {
          setError({ cause: error });
        }
      });
    }
    for (const prefix of ["", "dock-"]) {
      const selector = "[data-discussion-" + prefix + "search";
      bindSearch(
        state,
        selectTarget,
        document.querySelector<HTMLInputElement>(selector + "]"),
        document.querySelector(selector + "-results]"),
      );
    }
    const dockToggle = document.querySelector<HTMLElement>("[data-discussion-dock-topics-toggle]"),
      dockDrawer = document.querySelector<HTMLElement>("[data-discussion-dock-drawer]");
    if (dockToggle && dockDrawer && !dockToggle.dataset.bound) {
      dockToggle.dataset.bound = "1";
      dockToggle.addEventListener("click", () => {
        dockDrawer.hidden = !dockDrawer.hidden;
        dockToggle.setAttribute("aria-expanded", String(!dockDrawer.hidden));
      });
    }
    const returnBtn = document.querySelector<HTMLElement>("[data-discussion-return-bottom]");
    if (returnBtn && !returnBtn.dataset.bound) {
      returnBtn.dataset.bound = "1";
      returnBtn.addEventListener("click", () => {
        state.dockedRight = false;
        document.dispatchEvent(
          new CustomEvent("molis:discussion-return-bottom", { detail: { threadId: state.target.threadId } }),
        );
        emitState();
      });
    }
    bindDockComposer(state, drafts, setError, sendMessage);
    bindObjectDialog(state, drafts.saveSubjects, view, ensureReady);
  };
}

function createDiscussion(discussionObjects?: DiscussionObjects) {
  const state = createState();
  const drafts = createDrafts(state);
  const view = createView(
    state,
    drafts,
    {
      refreshRoom: () => room.refreshRoom(),
      selectTarget: (id) => room.selectTarget(id),
    },
    discussionObjects,
  );
  const room = createRoom(state, drafts, view, () => sender.clearSubmissions());
  const sender = createSender(state, drafts, view, room);
  const bindDom = createBindings(state, drafts, view, room, sender);
  const { draftKey, draftAdapter } = drafts;
  const { ensureReady, selectTarget, refreshMessages, closeEvents } = room;
  const { syncPrimaryYield, emitState, paintAll, setError, activeTitle, totalUnreadCount } = view;
  const api = {
    bind: () => {
      bindDom();
      syncPrimaryYield();
    },
    ensureReady,
    openInBottom: async (threadId = "") => {
      bindDom();
      state.bottomActive = true;
      state.dockedRight = false;
      await selectTarget(threadId);
    },
    leaveBottom: () => {
      state.bottomActive = false;
      emitState();
    },
    dockRight: async () => {
      bindDom();
      state.bottomActive = false;
      state.dockedRight = true;
      document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab: "discussion" } }));
      try {
        if (await ensureReady()) await refreshMessages();
        else paintAll();
      } catch (error) {
        setError({ cause: error }, room.retryRead);
        paintAll();
      }
    },
    openInSide: async () => {
      bindDom();
      state.dockedRight = true;
      try {
        if (await ensureReady()) await refreshMessages();
        else paintAll();
      } catch (error) {
        setError({ cause: error }, room.retryRead);
        paintAll();
      }
    },
    closeEvents,
    send: sender.sendMessage,
    activeTitle,
    memberCount: () => state.members.length,
    topics: () => sortTopics(state.threads, state.unread),
    unread: () => state.unread,
    totalUnread: totalUnreadCount,
    target: () => state.target,
    draftKey,
    draftAdapter,
    syncPrimaryYield,
  };
  return { api, bindDom };
}

export function mountDiscussion(discussionObjects?: DiscussionObjects) {
  if (!globalThis.molisWorkDiscussion) {
    const { api, bindDom } = createDiscussion(discussionObjects);
    globalThis.molisWorkDiscussion = api;
    if (projectId()) {
      bindDom();
    }
  }
}
