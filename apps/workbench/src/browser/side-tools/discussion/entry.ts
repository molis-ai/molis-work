import { createState, errorText, projectId } from "./model.js";
import { createDrafts } from "./drafts.js";
import { createView, type DiscussionObjects } from "./view.js";
import { createRoom } from "./room.js";
import { createSender } from "./send.js";
import { createBindings } from "./bindings.js";
import { sortDiscussionTopics as sortTopics } from "./topics.js";

declare global {
  var molisWorkDiscussion: ReturnType<typeof createDiscussion>["api"] | undefined;
}

function createDiscussion(discussionObjects?: DiscussionObjects) {
  const state = createState();
  const drafts = createDrafts(state);
  const view = createView(state, drafts, {
    refreshRoom: () => room.refreshRoom(),
    reloadAfterSend: () => room.reloadAfterSend(),
    selectTarget: (id) => room.selectTarget(id),
  }, discussionObjects);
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
        setError(errorText(error));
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
        setError(errorText(error));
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
      void api.ensureReady();
    }
  }
}
