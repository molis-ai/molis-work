import { createImeGuard } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { ImThread } from "@molis-ai/molis-work-contracts/services/im";
import { createReading, type Reading } from "./reading.js";
import { createDrafts, type Drafts } from "./drafts.js";
import { createOutgoing, createSender, type Sender } from "./outgoing.js";
import {
  createRoom,
  createState,
  imApi,
  projectId,
  type DiscussionState,
  type Room,
} from "./room.js";
import { sortDiscussionTopics as sortTopics } from "./topics.js";
import {
  bindObjectDialog,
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
  { draftKey, writeText }: Drafts,
  setError: DiscussionView["setError"],
  sendMessage: Sender["sendMessage"],
): void {
  const dockForm = document.querySelector<HTMLFormElement>("[data-discussion-dock-form]");
  const dockInput = document.querySelector<HTMLTextAreaElement>("[data-discussion-dock-input]");
  if (!dockForm || !dockInput || dockForm.dataset.bound) return;
  dockForm.dataset.bound = "1";
  // The same rule as the bottom's box: the Enter that picks a word in an input method sends nothing.
  const ime = createImeGuard();
  ime.bind(dockInput);
  const taking = new Set<string>();
  dockInput.addEventListener("input", () => writeText(dockInput.value));
  dockInput.addEventListener("keydown", (event) => {
    if (ime.isActive(event)) return;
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
    // Pressed again before the room has opened: still the same message.
    if (taking.has(key) || (!text.trim() && !state.subjects.length)) return;
    taking.add(key);
    let taken = false;
    const out = await sendMessage(text, () => {
      taken = true;
      taking.delete(key);
    });
    if (taken) return;
    taking.delete(key);
    if (out.state === "failed" && !state.error && state.target === target && draftKey() === key) setError(out.message);
  });
}

function createBindings(
  state: DiscussionState,
  drafts: Drafts,
  view: DiscussionView,
  room: Room,
  reading: Reading,
  { sendMessage }: Sender,
) {
  const { paintAll, setError, emitState } = view;
  const { ensureReady, reread, selectTarget } = room;

  return function bindDom() {
    for (const prefix of ["", "dock-"])
      reading.watch(
        document.querySelector<HTMLElement>("[data-discussion-" + prefix + "messages]"),
        document.querySelector<HTMLElement>("[data-discussion-" + prefix + "latest]"),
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
        drafts.saveAttached();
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
        const room = state.room.id;
        try {
          setError("");
          const res = await imApi<{ thread: ImThread }>("/rooms/" + encodeURIComponent(room) + "/threads", {
            client_id: crypto.randomUUID(),
            title,
            ...(body ? { body } : {}),
          });
          if (state.room?.id !== room) return;
          newTopicForm.reset();
          newTopicForm.hidden = true;
          await reread();
          if (res.thread?.id && state.room?.id === room) await selectTarget(res.thread.id);
        } catch (error) {
          if (state.room?.id === room) setError({ cause: error });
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
    bindObjectDialog(state, drafts.saveAttached, view, ensureReady);
  };
}

function createDiscussion(discussionObjects?: DiscussionObjects) {
  const state = createState();
  const drafts = createDrafts(state, () => view.paintNotices());
  const reading = createReading(state, {
    changed: () => {
      view.paintTopics();
      view.emitState();
    },
    loadOlder: () => room.loadOlder(),
    openLatest: () => room.openLatest(),
  });
  const view = createView(
    state,
    drafts,
    {
      reread: () => room.reread(),
      selectTarget: (id) => room.selectTarget(id),
      roomPath: () => room.roomPath(),
      settle: () => sender.settle,
    },
    reading,
    discussionObjects,
  );
  const room = createRoom(state, drafts, view, reading);
  const sender = createSender(state, drafts, createOutgoing(state), view, reading, room);
  const bindDom = createBindings(state, drafts, view, room, reading, sender);
  const { draftKey, draftAdapter } = drafts;
  const { ensureReady, selectTarget, refreshMessages, closeEvents } = room;
  const { syncPrimaryYield, emitState, paintAll, activeTitle, totalUnreadCount } = view;
  const show = async () => {
    try {
      if (await ensureReady()) await refreshMessages();
      else paintAll();
    } catch (error) {
      room.readFailed(error);
    }
  };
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
      // One conversation, one place to write in it.
      document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab: "discussion", close: true } }));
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
      await show();
    },
    openInSide: async () => {
      bindDom();
      state.dockedRight = true;
      if (state.bottomActive) {
        // The bottom hears this and goes back to the assistant with its own draft.
        state.bottomActive = false;
        emitState();
      }
      await show();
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
