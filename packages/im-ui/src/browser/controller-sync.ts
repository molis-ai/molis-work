import { cloudDiscussionForeground } from "./cloud.js";
import { imFailureText } from "./error-text.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ImRoomState, ImThreadState, ImMessagePage, ImRoomList, ImReadState } from '@molis-ai/molis-work-contracts/services/im';
import type { StreamKind, ApiError } from './types.js';
import type { ImBaseCtx, ImCtx } from './controller-types.js';
/** Keeping the page in step with the server: the event stream, the refresh cycle and older-history paging. */
export function createImSync(base: ImBaseCtx, context: () => ImCtx): Pick<ImCtx, 'connectEvents' | 'scheduleRefresh' | 'refresh' | 'history'> {
  const { s, v, q, api, subscribe, merge, latest } = base;
  const paused = () => base.cloud.active() && (s.authLost || !cloudDiscussionForeground(s.hostVisible));
  function connectEvents() {
    const c = context();
    s.events?.close();
    s.events = null;
    if (!s.roomId || paused())
      return;
    const captured = s.roomId;
    s.events = subscribe(c.pathFor(s.roomId), {
      update() {
        if (captured !== s.roomId)
          return; c.connection((uiText.text("im-ui.status.connected"))); scheduleRefresh();
      },
      delivered(sent) {
        const kind = sent.thread ? "thread" : "group";
        const target = sent.thread ? sent.room + "/" + sent.thread : sent.room;
        if (base.drafts.clearMessage(target, sent.client) && target === c.target(kind)) {
          c.inputFor(kind).value = "";
          c.syncComposer(kind);
        }
      },
      revoked() {
        if (base.cloud.active()) {
          rootRevoked();
          return;
        }
        s.authLost = true;
        c.connection(uiText.text("im-ui.status.access-expired"), true);
        c.syncError(uiText.text("im-ui.status.reconnect-expired"));
        s.roomState = null;
        c.syncComposer("group");
        c.syncComposer("thread");
        c.refreshObjects?.();
      },
      offline() {
        if (captured === s.roomId) {
          c.connection((uiText.text("im-ui.status.reconnecting")), true);
          scheduleRefresh();
        }
      },
    });
  }
  function rootRevoked(){
    if (s.authLost) return;
    s.authLost = true;
    s.epoch++;
    s.events?.close();
    clearTimeout(s.refreshTimer);
    clearTimeout(s.readTimer);
    // Drop stored quote excerpts and keep the author's draft text.
    if (s.member) base.drafts.scrubRoom(s.roomId);
    s.groupMessages = [];
    s.threadMessages = [];
    s.streamCache.clear();
    s.roomState = null;
    s.threadState = null;
    s.roomId = "";
    s.threadId = "";
    s.rooms = [];
    const ownDrafts = [...base.root.querySelectorAll<HTMLTextAreaElement>("[data-composer] textarea")]
      .map(el => el.value).filter(Boolean);
    const notice = document.createElement("p");
    notice.textContent = uiText.text("im-ui.status.access-expired");
    base.root.replaceChildren(notice, ...ownDrafts.map(value => {
      const draft = document.createElement("textarea");
      draft.value = value;
      return draft;
    }));
  }
  function scheduleRefresh() {
    clearTimeout(s.refreshTimer);
    if (paused()) return;
    s.refreshTimer = setTimeout(() => void refresh(), 100);
  }
  async function refresh() {
    const c = context();
    if (!s.roomId || paused())
      return;
    if (s.refreshing) {
      s.refreshAgain = true;
      return;
    }
    s.refreshing = true;
    const version = s.epoch, r = s.roomId, t = s.threadId;
    try {
      const [listing, state, group, read, thread] = await Promise.all([
        api<ImRoomList>('/rooms'), api<ImRoomState>(c.pathFor(r)), latest(c.pathFor(r), s.groupMessages, s.groupPage, () => s.epoch === version && !paused()), api<ImReadState>(c.pathFor(r) + '/read'),
        t ? Promise.all([api<ImThreadState>(c.pathFor(r, t)), latest(c.pathFor(r, t), s.threadMessages, s.threadPage, () => s.epoch === version && !paused())]) : null,
      ]);
      if (version !== s.epoch)
        return;
      const threadWasUnloaded = !s.threadState;
      s.rooms = listing.rooms;
      s.roomState = state;
      s.seen = read.unread;
      s.positions = read.positions;
      s.groupMessages = merge(s.groupMessages, group.messages);
      s.groupPage = group;
      if (thread) {
        s.threadState = thread[0];
        s.threadMessages = merge(s.threadMessages, thread[1].messages);
        s.threadPage = thread[1];
        v.context(s.threadState);
        if (threadWasUnloaded) {
          c.formFor('thread').hidden = false;
          c.restoreDraft('thread');
        }
      }
      c.updateHeader();
      c.render('group');
      if (t)
        c.render('thread');
      c.syncError('');
    }
    catch (cause) {
      const error = cause as ApiError;
      if (version === s.epoch) {
        if (error.status === 403) {
          if (base.cloud.active()) {
            rootRevoked();
            return;
          }
          s.authLost = true;
          s.events?.close();
          c.syncComposer('group');
          c.syncComposer('thread');
          c.refreshObjects?.();
        }
        c.connection((uiText.text("im-ui.status.sync-interrupted")), true);
        c.syncError(error.status === 403 ? (uiText.text("im-ui.status.room-inaccessible")) : (uiText.text("im-ui.status.sync-keeps-draft")));
      }
    }
    finally {
      s.refreshing = false;
      if (s.refreshAgain) {
        s.refreshAgain = false;
        scheduleRefresh();
      }
    }
  }
  async function history(kind: StreamKind) {
    const c = context();
    const page = kind === 'group' ? s.groupPage : s.threadPage;
    if (!page?.has_more)
      return;
    const version = s.epoch, node = q('[data-stream="' + kind + '"]'), button = node.querySelector<HTMLButtonElement>('[data-action="history"]')!;
    button.disabled = true;
    button.textContent = uiText.text("im-ui.status.loading");
    const loading = button.firstChild;
    try {
      const result = await api<ImMessagePage>(c.pathFor(s.roomId, kind === 'thread' ? s.threadId : '') + '/messages?before=' + page.next_before);
      if (version !== s.epoch)
        return;
      if (kind === 'group') {
        s.groupPage = result;
        s.groupMessages = merge(s.groupMessages, result.messages);
      }
      else {
        s.threadPage = result;
        s.threadMessages = merge(s.threadMessages, result.messages);
      }
      c.render(kind, 'older');
    }
    catch (cause) {
      const error = cause as ApiError;
      c.toast(imFailureText(error));
      button.textContent = (uiText.text("im-ui.history.retry"));
    }
    finally {
      if (button.isConnected) {
        button.disabled = false;
        if (button.firstChild === loading)
          button.textContent = (uiText.text("im-ui.history.load-earlier"));
      }
    }
  }
  return { connectEvents, scheduleRefresh, refresh, history };
}
