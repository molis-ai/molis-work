import { escapeHtml, renderButton, t as uiText, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * BLIND-25 Unified Project Discussion (user-approved 2026-12-06 #25):
 * - Merged into the bottom unified conversation via the 「发给」 selector (Assistant vs Project Main Discussion / open topics).
 * - Topics switch inside the info rail (no top tab row above the conversation), sorted unread-first then most recent.
 * - Supports docking to the right rail (View E) while the bottom unified conversation stays on Assistant, and returning back.
 * - Quiet mist-blue (`var(--accent)`) unread dot on expand key + unread count in 「发给」 (zero system notification, zero amber).
 * - Amber pending approval card ("轮到你") always retains the page's sole `mw-btn--primary` over discussion Send.
 * - No standalone discussion window, no multi-group directory UI, and zero legacy IM-UI package imports.
 */

// The 2026-12-10 ruling bounds name and topic entry in the browser. API writes accept the full text.
export interface DiscussionTopicSummary {
  readonly id: string;
  readonly title: string;
  readonly updated_at: string;
  readonly reply_count?: number;
  readonly source_message_id?: string | null;
}

/** Sorts open discussion topics unread-first, then by most recent activity (`updated_at` desc). */
export function sortDiscussionTopics<T extends DiscussionTopicSummary>(
  topics: readonly T[],
  unread: Readonly<Record<string, boolean | number>> = {},
): T[] {
  return [...topics].sort((a, b) => {
    const aUnread = Boolean(unread[a.id]) ? 1 : 0;
    const bUnread = Boolean(unread[b.id]) ? 1 : 0;
    if (aUnread !== bUnread) return bUnread - aUnread;
    return String(b.updated_at || "").localeCompare(String(a.updated_at || ""));
  });
}

/** Bottom unified conversation's discussion stream (mounted inside `.assistant-main`, shown when receiver is `"discussion"`). */
export function renderDiscussionBottomStream(): string {
  return `<div class="mw-disc-stream-host" data-discussion-bottom hidden>
    <div class="mw-disc-name-gate" data-discussion-name-gate hidden>
      <p>${uiText("workbench.discussion.name-prompt")}</p>
      <form class="mw-disc-name-form" data-discussion-name-form>
        <input class="mw-input" type="text" placeholder="${uiText("workbench.discussion.name-placeholder")}" aria-label="${uiText("workbench.discussion.name-placeholder")}" required>
        ${renderButton({ variant: "secondary", size: "sm", label: uiText.text("workbench.discussion.name-save"), attrs: { type: "submit" } })}
      </form>
    </div>
    <div class="mw-disc-source-bar" data-discussion-source hidden>
      <span class="mw-disc-source-copy" data-discussion-source-copy></span>
      ${renderButton({ variant: "ghost", size: "sm", label: uiText.text("workbench.discussion.jump-source"), attrs: { "data-discussion-jump-source": "" } })}
    </div>
    <p class="mw-disc-status" data-discussion-status role="alert" hidden></p>
    <div class="mw-disc-scroll" data-discussion-messages data-scroll="group" data-follow="following" role="log" aria-live="polite" aria-relevant="additions">
      <p class="mw-disc-empty" data-discussion-empty>${uiText("workbench.discussion.empty")}</p>
    </div>
    <button type="button" class="mw-btn mw-btn--secondary mw-btn--sm mw-disc-latest" data-discussion-latest hidden>${uiText("workbench.discussion.back-latest")}</button>
    <div class="mw-disc-quote-bar" data-discussion-quote hidden>
      <span class="mw-disc-quote-copy" data-discussion-quote-copy></span>
      ${renderButton({ variant: "ghost", size: "sm", icon: "x", iconOnly: true, label: uiText.text("common.control.close"), attrs: { "data-discussion-quote-clear": "" } })}
    </div>
    <div class="mw-disc-subjects-bar" data-discussion-subjects hidden></div>
  </div>`;
}

/** Info-rail topic switcher & tools (mounted inside `assistant-side`, NO top tab row above the conversation). */
export function renderDiscussionSidePane(): string {
  return `<section class="mw-disc-side" data-discussion-side aria-label="${uiText("workbench.discussion.topics-heading")}" hidden>
    <div class="mw-disc-side-search">
      <input class="mw-input" type="search" data-discussion-search placeholder="${uiText("workbench.discussion.search-placeholder")}" aria-label="${uiText("workbench.discussion.search-placeholder")}">
      <div class="mw-disc-search-results" data-discussion-search-results hidden></div>
    </div>
    <div class="mw-disc-side-group">
      <div class="mw-disc-side-head">
        <strong>${uiText("workbench.discussion.topics-heading")}</strong>
        ${renderButton({ variant: "ghost", size: "sm", icon: "plus", label: uiText.text("workbench.discussion.new-topic"), attrs: { "data-discussion-new-topic": "" } })}
      </div>
      <div class="mw-disc-topic-list" data-discussion-topics role="list"></div>
      <form class="mw-disc-new-topic-form" data-discussion-new-topic-form hidden>
        <input class="mw-input" type="text" data-discussion-topic-title placeholder="${uiText("workbench.discussion.topic-title-placeholder")}" aria-label="${uiText("workbench.discussion.topic-title-placeholder")}" required>
        <input class="mw-input" type="text" data-discussion-topic-body placeholder="${uiText("workbench.discussion.topic-first-placeholder")}" aria-label="${uiText("workbench.discussion.topic-first-placeholder")}">
        <div class="mw-disc-new-topic-acts">
          ${renderButton({ variant: "ghost", size: "sm", label: uiText.text("common.control.cancel"), attrs: { "data-discussion-topic-cancel": "" } })}
          ${renderButton({ variant: "secondary", size: "sm", label: uiText.text("workbench.discussion.create-topic"), attrs: { type: "submit" } })}
        </div>
      </form>
    </div>
    <div class="mw-disc-side-group">
      <div class="mw-disc-side-head">
        <strong>${uiText("workbench.discussion.members-heading")}</strong>
      </div>
      <ul class="mw-disc-members" data-discussion-members></ul>
    </div>
  </section>`;
}

/** Native right-rail docked discussion pane (View E). Zero `assistant-` classes so side-panel invariants stay isolated. */
export function renderDiscussionDockedPane(glyph: (name: PluginIconName) => string): string {
  const dockTitle = uiText.text("workbench.discussion.main-title");
  return `<div class="mw-disc-dock" data-discussion-dock>
    <header class="mw-disc-dock-head">
      <span class="mw-disc-dock-mark" aria-hidden="true">${glyph("message")}</span>
      <div class="mw-disc-dock-titles">
        <strong data-discussion-dock-title>${escapeHtml(dockTitle)}</strong>
        <span data-discussion-dock-meta></span>
      </div>
      <div class="mw-disc-dock-acts">
        <button type="button" class="mw-btn mw-btn--ghost mw-btn--sm" data-discussion-dock-topics-toggle aria-expanded="false" aria-label="${uiText("workbench.discussion.topics-heading")}" title="${uiText("workbench.discussion.topics-heading")}">${glyph("list")}</button>
        <button type="button" class="mw-btn mw-btn--ghost mw-btn--sm" data-discussion-return-bottom aria-label="${uiText("workbench.discussion.return-bottom")}" title="${uiText("workbench.discussion.return-bottom")}">${uiText("workbench.discussion.return-bottom")}</button>
      </div>
    </header>
    <div class="mw-disc-dock-drawer" data-discussion-dock-drawer hidden>
      <input class="mw-input" type="search" data-discussion-dock-search placeholder="${uiText("workbench.discussion.search-placeholder")}" aria-label="${uiText("workbench.discussion.search-placeholder")}">
      <div class="mw-disc-search-results" data-discussion-dock-search-results hidden></div>
      <div class="mw-disc-topic-list" data-discussion-dock-topics role="list"></div>
    </div>
    <div class="mw-disc-name-gate" data-discussion-dock-name-gate hidden>
      <p>${uiText("workbench.discussion.name-prompt")}</p>
      <form class="mw-disc-name-form" data-discussion-dock-name-form>
        <input class="mw-input" type="text" placeholder="${uiText("workbench.discussion.name-placeholder")}" aria-label="${uiText("workbench.discussion.name-placeholder")}" required>
        <button type="submit" class="mw-btn mw-btn--secondary mw-btn--sm">${uiText("workbench.discussion.name-save")}</button>
      </form>
    </div>
    <div class="mw-disc-source-bar" data-discussion-dock-source hidden>
      <span class="mw-disc-source-copy" data-discussion-dock-source-copy></span>
      <button type="button" class="mw-btn mw-btn--ghost mw-btn--sm" data-discussion-dock-jump-source>${uiText("workbench.discussion.jump-source")}</button>
    </div>
    <div class="mw-disc-scroll" data-discussion-dock-messages data-scroll="group" data-follow="following" role="log" aria-live="polite" aria-relevant="additions">
      <p class="mw-disc-empty" data-discussion-dock-empty>${uiText("workbench.discussion.empty")}</p>
    </div>
    <button type="button" class="mw-btn mw-btn--secondary mw-btn--sm mw-disc-latest" data-discussion-dock-latest hidden>${uiText("workbench.discussion.back-latest")}</button>
    <form class="mw-disc-dock-composer" data-discussion-dock-form>
      <div class="mw-disc-quote-bar" data-discussion-dock-quote hidden>
        <span class="mw-disc-quote-copy" data-discussion-dock-quote-copy></span>
        <button type="button" class="mw-btn mw-btn--ghost mw-btn--sm" data-discussion-dock-quote-clear aria-label="${uiText("common.control.close")}">${glyph("x")}</button>
      </div>
      <div class="mw-disc-subjects-bar" data-im-draft-objects hidden></div>
      <div class="mw-disc-dock-input-row">
        <textarea class="mw-textarea mw-disc-dock-input" rows="1" data-fit data-discussion-dock-input placeholder="${uiText("workbench.discussion.write-placeholder")}" aria-label="${uiText("workbench.discussion.write-placeholder")}"></textarea>
      </div>
      <div class="mw-disc-dock-foot">
        <button type="button" class="mw-btn mw-btn--ghost mw-btn--sm" data-im-add-object>${glyph("plus")}${uiText("workbench.discussion.add-object")}</button>
        <span class="mw-disc-dock-status" data-discussion-dock-status role="status" aria-live="polite"></span>
        <button type="submit" class="mw-btn mw-btn--primary mw-btn--sm" data-discussion-dock-send>${uiText("workbench.discussion.send")}</button>
      </div>
    </form>
    <dialog class="mw-dialog mw-disc-object-dialog" data-discussion-object-dialog data-dialog>
      <form method="dialog" class="mw-disc-object-dialog-head">
        <input class="mw-input" type="search" data-discussion-object-query placeholder="${uiText("workbench.discussion.object-search-placeholder")}" aria-label="${uiText("workbench.discussion.object-search-placeholder")}">
        <button type="submit" class="mw-btn mw-btn--ghost mw-btn--sm" aria-label="${uiText("common.control.close")}">${glyph("x")}</button>
      </form>
      <div class="mw-disc-object-choices" data-im-object-choices></div>
    </dialog>
  </div>`;
}

/** Strict token-only styles for BLIND-25 unified discussion (bottom + info rail + right-rail dock). */
export const DISCUSSION_UNIFIED_STYLES = String.raw`
.mw-disc-stream-host{display:flex;flex-direction:column;flex:1 1 auto;min-height:0;position:relative;gap:8px}
.mw-disc-stream-host[hidden]{display:none}
.mw-disc-dock{display:flex;flex-direction:column;height:100%;min-height:0;background:var(--paper);color:var(--ink)}
.mw-disc-dock-head{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid var(--line);flex:none}
.mw-disc-dock-mark{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:var(--r-tag,6px);background:var(--accent-soft);color:var(--accent);flex:none}
.mw-disc-dock-mark>svg{width:14px;height:14px}
.mw-disc-dock-titles{display:flex;flex-direction:column;min-width:0;flex:1 1 auto}
.mw-disc-dock-titles>strong{font-size:var(--type-control-size,13px);font-weight:600;color:var(--ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mw-disc-dock-titles>span{font-size:var(--type-note-size,12px);color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mw-disc-dock-acts{display:inline-flex;align-items:center;gap:4px;flex:none}
.mw-disc-dock-drawer{display:flex;flex:none;max-height:50%;overflow:auto;flex-direction:column;gap:8px;padding:10px 12px;border-bottom:1px solid var(--line);background:var(--surface)}
.mw-disc-dock-drawer[hidden]{display:none}
.mw-disc-dock-drawer>*{flex:none}
.mw-disc-name-gate{display:flex;flex-direction:column;gap:8px;padding:12px;border-bottom:1px solid var(--line);background:var(--surface)}
.mw-disc-name-gate[hidden]{display:none}
.mw-disc-name-gate>p{margin:0;font-size:var(--type-note-size,12px);color:var(--ink-soft)}
.mw-disc-name-form{display:flex;gap:8px;align-items:center}
.mw-disc-name-form>input{flex:1 1 auto;min-width:0}
.mw-disc-source-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 12px;border-bottom:1px solid var(--line);background:var(--surface);font-size:var(--type-note-size,12px);color:var(--ink-soft)}
.mw-disc-source-bar[hidden]{display:none}
.mw-disc-source-copy{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mw-disc-scroll{flex:1 1 auto;min-height:0;overflow:auto;padding:12px;display:flex;flex-direction:column;gap:10px}
.mw-disc-empty{margin:auto 0;text-align:center;color:var(--muted);font-size:var(--type-note-size,12px)}
.mw-disc-empty[hidden]{display:none}
.mw-disc-msg{display:flex;flex-direction:column;gap:4px;padding:8px 10px;border-radius:var(--r-row,8px);border:1px solid transparent;transition:background-color var(--dur-hover) var(--ease-out),border-color var(--dur-hover) var(--ease-out)}
.mw-disc-msg:hover{background:var(--surface);border-color:var(--line)}
.mw-disc-msg[data-highlight="true"]{background:var(--accent-soft);border-color:var(--accent)}
.mw-disc-msg-head{display:flex;align-items:baseline;gap:8px;min-width:0}
.mw-disc-msg-author{font-size:var(--type-control-size,13px);font-weight:600;color:var(--ink)}
.mw-disc-msg-time{font-size:var(--type-note-size,12px);color:var(--muted)}
.mw-disc-msg-acts{margin-left:auto;display:inline-flex;gap:4px;opacity:0;pointer-events:none;transition:opacity var(--dur-hover) var(--ease-out)}
.mw-disc-msg:hover .mw-disc-msg-acts,.mw-disc-msg:focus-within .mw-disc-msg-acts{opacity:1;pointer-events:auto}
@media (hover:none),(pointer:coarse){.mw-disc-msg-acts{opacity:1;pointer-events:auto}}
.mw-disc-msg-quote{padding:4px 8px;border-left:2px solid var(--line-strong);color:var(--muted);font-size:var(--type-note-size,12px);background:var(--surface);border-radius:var(--r-tag,6px)}
.mw-disc-msg-body{margin:0;font-size:var(--type-body-size,14px);line-height:1.55;color:var(--ink);white-space:pre-wrap;overflow-wrap:anywhere}
.mw-disc-msg-body--empty{display:none}
.mw-disc-msg-share{font-size:var(--type-note-size,12px);color:var(--ink-soft);padding:6px 8px;border:1px solid var(--line);border-radius:var(--r-tag,6px);background:var(--surface)}
.mw-disc-latest{position:sticky;bottom:8px;align-self:center;z-index:2}
.mw-disc-latest[hidden]{display:none}
.mw-disc-quote-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 10px;border-top:1px solid var(--line);background:var(--surface);font-size:var(--type-note-size,12px);color:var(--ink-soft)}
.mw-disc-quote-bar[hidden]{display:none}
.mw-disc-quote-copy{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mw-disc-subjects-bar{display:flex;flex-wrap:wrap;gap:6px;padding:4px 10px}
.mw-disc-subjects-bar[hidden]{display:none}
.mw-disc-chip{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:var(--r-tag,6px);background:var(--surface);border:1px solid var(--line);font-size:var(--type-note-size,12px);color:var(--ink-soft)}
.mw-disc-dock-composer{display:flex;flex-direction:column;gap:6px;padding:8px 10px;border-top:1px solid var(--line);background:var(--paper);flex:none}
.mw-disc-dock-input-row{display:flex}
.mw-disc-dock-input{flex:1 1 auto;min-width:0;min-height:36px;max-height:120px;resize:none;font-size:var(--type-control-size,13px)}
.mw-disc-dock-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:28px}
.mw-disc-dock-status{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:var(--type-note-size,12px);color:var(--muted)}
.mw-disc-dock-status.is-error{color:var(--danger)}
.mw-disc-status{margin:0;padding:6px 12px;font-size:var(--type-note-size,12px);color:var(--danger);background:var(--surface);border-bottom:1px solid var(--line)}
.mw-disc-status[hidden]{display:none}
.mw-disc-side{display:flex;flex-direction:column;gap:14px;padding:10px 12px;overflow:auto;min-height:0;flex:1 1 auto}
.mw-disc-side[hidden]{display:none}
.mw-disc-side-search{display:flex;flex-direction:column;gap:6px}
.mw-disc-search-results{display:flex;flex-direction:column;gap:4px;max-height:180px;overflow:auto}
.mw-disc-search-results[hidden]{display:none}
.mw-disc-search-results .mw-disc-topic-item{overflow-wrap:anywhere;flex-shrink:0}
.mw-disc-side-group{display:flex;flex-direction:column;gap:6px}
.mw-disc-side-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.mw-disc-side-head>strong{font-size:var(--type-note-size,12px);font-weight:600;color:var(--muted)}
.mw-disc-topic-list{display:flex;flex-direction:column;gap:4px}
.mw-disc-topic-item{display:flex;align-items:center;gap:8px;width:100%;padding:7px 9px;border:1px solid transparent;border-radius:var(--r-row,8px);background:none;color:var(--ink);font:inherit;font-size:var(--type-control-size,13px);text-align:left;cursor:pointer;transition:background-color var(--dur-hover) var(--ease-out),border-color var(--dur-hover) var(--ease-out)}
.mw-disc-topic-item:hover{background:var(--surface)}
.mw-disc-topic-item[aria-current="true"]{background:var(--accent-soft);border-color:color-mix(in srgb,var(--accent) 28%,transparent);font-weight:500}
.mw-disc-topic-name{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mw-disc-unread-dot{flex:none;width:6px;height:6px;border-radius:50%;background:var(--accent)}
.mw-disc-unread-badge{flex:none;display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:18px;padding:0 5px;border-radius:var(--r-tag,6px);background:var(--accent-soft);color:var(--accent);font-size:var(--type-note-size,12px);font-variant-numeric:tabular-nums;font-weight:600}
.mw-disc-new-topic-form{display:flex;flex-direction:column;gap:6px;padding:8px;border:1px solid var(--line);border-radius:var(--r-row,8px);background:var(--surface)}
.mw-disc-new-topic-form[hidden]{display:none}
.mw-disc-new-topic-acts{display:flex;justify-content:flex-end;gap:6px}
.mw-disc-members{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:4px}
.mw-disc-members>li{font-size:var(--type-control-size,13px);color:var(--ink-soft);padding:3px 6px;border-radius:var(--r-tag,6px)}
.mw-disc-object-dialog{width:min(420px,calc(100vw - 32px));padding:12px;border:1px solid var(--line);border-radius:var(--r-card,12px);background:var(--paper);color:var(--ink)}
.mw-disc-object-dialog-head{display:flex;gap:8px;align-items:center;margin-bottom:8px}
.mw-disc-object-dialog-head>input{flex:1 1 auto;min-width:0}
.mw-disc-object-choices{display:flex;flex-direction:column;gap:4px;max-height:260px;overflow:auto}
.mw-disc-search-error{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 8px;border-radius:var(--r-row,8px);background:var(--surface);color:var(--danger);font-size:var(--type-note-size,12px)}
`;

/**
 * Shared client controller (`globalThis.molisWorkDiscussion`) driving both the unified bottom conversation
 * discussion view and the docked right-rail View E. Uses same-origin `/im/api/*` + SSE `/events` (zero polling,
 * zero system notifications, zero amber for discussion unread, strict primary-button yield to amber approval cards).
 */
export const DISCUSSION_UNIFIED_CLIENT_SCRIPT = String.raw`(() => {
  if (globalThis.molisWorkDiscussion) return;
  const projectId = () => document.body?.dataset.projectId || "";
  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  };
  const sortTopics = (topics, unreadMap) => [...(topics || [])].sort((a, b) => {
    const au = unreadMap?.[a.id] ? 1 : 0, bu = unreadMap?.[b.id] ? 1 : 0;
    if (au !== bu) return bu - au;
    return String(b.updated_at || "").localeCompare(String(a.updated_at || ""));
  });
  let state = {
    projectId: "",
    booted: false,
    booting: null,
    member: null,
    room: null,
    members: [],
    threads: [],
    unread: {},
    target: { kind: "main", threadId: "" },
    messages: [],
    before: null,
    locate: "",
    sourceMessage: null,
    quote: null,
    subjects: [],
    dockedRight: false,
    bottomActive: false,
    events: null,
    eventsRoomId: "",
    refreshTimer: 0,
    refreshInFlight: false,
    refreshPending: false,
    error: "",
    retryRefresh: false,
    seq: 0,
  };

  const draftKey = (threadId = state.target.threadId) =>
    "molis.discussion.draft:" + (projectId() || "home") + ":" + (state.room?.id || "pending") + ":" + (threadId || "main");
  const readDraft = (key = draftKey()) => { try { return localStorage.getItem(key) || ""; } catch { return ""; } };
  const submissionKey = (key) => key + ":submission:" + state.member?.id;
  const writeDraft = (text, key = draftKey()) => {
    try {
      // Discarding or replacing an uncertain draft also drops its saved payload.
      if (readDraft(key).trim() !== text.trim()) localStorage.removeItem(submissionKey(key));
      if (text) localStorage.setItem(key, text); else localStorage.removeItem(key);
      return true;
    } catch { return false; }
  };
  const syncDockDraft = (key, text, kept) => {
    const input = document.querySelector("[data-discussion-dock-input]");
    if (input?.dataset.draftFor !== key) return;
    if (input.value !== text) input.value = text;
    input.toggleAttribute("data-draft-kept", kept);
  };
  // A composer can flush its last edit during teardown, after the active topic already changed.
  const draftAdapter = (threadId) => {
    const key = draftKey(threadId);
    return {
      read: async () => readDraft(key),
      write: async (text) => {
        const kept = writeDraft(text, key);
        syncDockDraft(key, text, kept);
        if (!kept) throw Error(globalThis.t.text("workbench.discussion.request-failed"));
      },
      sent: async () => { /* sendMessage clears only the acknowledged text. */ },
    };
  };

  const errorText = (error) => {
    if (typeof molisWorkRequest?.text === "function") return molisWorkRequest.text(error) || globalThis.t.text("workbench.discussion.request-failed");
    return (error && typeof error.message === "string" && error.message) || globalThis.t.text("workbench.discussion.request-failed");
  };

  const paintStatus = () => {
    const msg = state.error || "";
    const isErr = Boolean(msg);
    for (const status of document.querySelectorAll("[data-discussion-dock-status], [data-discussion-status]")) {
      status.textContent = msg;
      status.classList.toggle("is-error", isErr);
      if (status.hasAttribute("data-discussion-status")) status.hidden = !isErr;
      if (state.retryRefresh && isErr) {
        const retry = el("button", "mw-btn mw-btn--ghost mw-btn--sm", globalThis.t.text("common.control.retry"));
        retry.type = "button";
        retry.addEventListener("click", () => { retry.disabled = true; reloadAfterSend(); });
        status.prepend(retry);
      }
    }
  };

  const setError = (message, retryRefresh = false) => {
    state.error = message || "";
    state.retryRefresh = retryRefresh;
    paintStatus();
  };

  const closeEvents = () => {
    if (state.refreshTimer) {
      clearTimeout(state.refreshTimer);
      state.refreshTimer = 0;
    }
    if (state.events) {
      try { state.events.close(); } catch { /* already closed */ }
      state.events = null;
      state.eventsRoomId = "";
    }
  };

  // The bottom composer flushes its own bound adapter. Never replay a hidden editor over it.
  document.addEventListener("molis-work:draft-flush", () => {
    const input = document.querySelector("[data-discussion-dock-input]");
    if (state.dockedRight && !state.bottomActive && input?.dataset.draftFor === draftKey()) {
      input.toggleAttribute("data-draft-kept", writeDraft(input.value, input.dataset.draftFor));
    }
  });
  window.addEventListener("pagehide", closeEvents);
  window.addEventListener("beforeunload", closeEvents);

  const imApi = (path, body) =>
    molisWorkRequest("/im/api" + path, {
      ...(body === undefined ? {} : { body }),
      fallback: globalThis.t.text("workbench.discussion.request-failed"),
    });

  const roomPath = (threadId = state.target.threadId) =>
    "/rooms/" + encodeURIComponent(state.room.id) + (threadId ? "/threads/" + encodeURIComponent(threadId) : "");

  const totalUnreadCount = () => Object.values(state.unread || {}).reduce((sum, val) => sum + (typeof val === "number" ? val : val ? 1 : 0), 0);

  const emitState = () => {
    const unreadCount = totalUnreadCount();
    const visibleAnywhere = state.bottomActive || (state.dockedRight && document.body?.dataset.sideOpen === "true");
    document.dispatchEvent(new CustomEvent("molis:discussion-state", {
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
    }));
  };

  // Amber pending approval card ("轮到你") ALWAYS keeps the page's sole mw-btn--primary over discussion Send.
  const hasAmberPrimary = () => Boolean(document.querySelector("[data-work-stack] .work-stack-card .mw-btn--primary"));
  const syncPrimaryYield = () => {
    const yieldPrimary = hasAmberPrimary();
    const dockSend = document.querySelector("[data-discussion-dock-send]");
    if (dockSend) {
      dockSend.dataset.primaryYielded = String(yieldPrimary);
      dockSend.classList.toggle("mw-btn--primary", !yieldPrimary);
      dockSend.classList.toggle("mw-btn--secondary", yieldPrimary);
    }
    const island = document.querySelector("[data-assistant-island]");
    const bottomSend = island?.querySelector("[data-assistant-composer] [data-composer-send]");
    if (bottomSend && island?.dataset.receiver === "discussion") {
      bottomSend.dataset.primaryYielded = String(yieldPrimary);
      bottomSend.classList.toggle("mw-btn--primary", !yieldPrimary);
      bottomSend.classList.toggle("mw-btn--secondary", yieldPrimary);
    }
  };
  const stackRoot = document.querySelector("[data-work-stack]");
  if (stackRoot) new MutationObserver(syncPrimaryYield).observe(stackRoot, { childList: true, subtree: true, attributes: true });

  // In the person's language and zone; a time that does not read shows as it was written (format.date never throws for one).
  const formatTime = (iso) => iso ? globalThis.format.date(String(iso), "time") : "";

  const bridges = new Map();
  const bridgeFor = (container) => {
    if (!container || !globalThis.molisWorkDiscussionObjects) return null;
    let bridge = bridges.get(container);
    if (!bridge) {
      bridge = globalThis.molisWorkDiscussionObjects(container);
      if (bridge) bridges.set(container, bridge);
    }
    return bridge;
  };
  const anyBridge = () => bridgeFor(document.querySelector("[data-discussion-dock]")) || bridgeFor(document.querySelector("[data-discussion-bottom]"));

  const renderMessageRow = (msg, onQuote, onTopic, onShare) => {
    const row = el("article", "mw-disc-msg");
    row.dataset.message = msg.id;
    const head = el("div", "mw-disc-msg-head");
    head.append(el("span", "mw-disc-msg-author", msg.author?.display_name || ""), el("span", "mw-disc-msg-time", formatTime(msg.created_at)));
    const acts = el("span", "mw-disc-msg-acts");
    const quoteBtn = el("button", "mw-btn mw-btn--ghost mw-btn--sm", globalThis.t.text("workbench.discussion.reply-quote"));
    quoteBtn.type = "button"; quoteBtn.dataset.discussionAct = "quote"; quoteBtn.dataset.action = "quote";
    quoteBtn.addEventListener("click", () => onQuote(msg));
    acts.append(quoteBtn);
    if (!msg.thread_id) {
      const topicBtn = el("button", "mw-btn mw-btn--ghost mw-btn--sm", globalThis.t.text("workbench.discussion.start-topic"));
      topicBtn.type = "button"; topicBtn.dataset.discussionAct = "topic";
      topicBtn.addEventListener("click", () => onTopic(msg));
      acts.append(topicBtn);
    } else if (onShare) {
      const shareBtn = el("button", "mw-btn mw-btn--ghost mw-btn--sm", globalThis.t.text("workbench.discussion.share-main"));
      shareBtn.type = "button"; shareBtn.dataset.discussionAct = "share";
      shareBtn.addEventListener("click", () => onShare(msg));
      acts.append(shareBtn);
    }
    head.append(acts);
    row.append(head);
    if (msg.quoted_message) {
      row.append(el("div", "mw-disc-msg-quote", (msg.quoted_message.author?.display_name || "") + (msg.quoted_message.body ? ": " + msg.quoted_message.body : "")));
    }
    const bodyEl = el("p", "mw-disc-msg-body", msg.body || "");
    if (!msg.body) bodyEl.classList.add("mw-disc-msg-body--empty");
    row.append(bodyEl);
    if (msg.shared_reply) {
      row.append(el("div", "mw-disc-msg-share", (msg.shared_reply.thread_title || "") + " · " + (msg.shared_reply.author?.display_name || "") + ": " + (msg.shared_reply.body || "")));
    }
    return row;
  };

  const paintStream = (scrollEl, emptyEl, latestBtn) => {
    if (!scrollEl) return;
    const wasFollowing = state.before === null && scrollEl.dataset.follow !== "detached";
    const prevTop = scrollEl.scrollTop;
    const existing = new Map([...scrollEl.querySelectorAll(":scope > [data-message]")].map((node) => [node.dataset.message, node]));
    if (emptyEl) emptyEl.hidden = state.messages.length > 0 || Boolean(state.error);
    const onQuote = (msg) => {
      state.quote = { id: msg.id, author: msg.author?.display_name || "", body: msg.body || "" };
      paintAll();
      const input = scrollEl.closest("[data-discussion-dock]")?.querySelector("[data-discussion-dock-input]")
        || document.querySelector("[data-assistant-composer] .mw-composer__input");
      if (input && input.checkVisibility?.()) input.focus();
    };
    const onTopic = async (msg) => {
      if (!state.room) return;
      // The topic's name is a field of its own the person writes; the message it starts from stays whole and linked (决定 91).
      const title = String(await globalThis.molisWorkPagePrompt?.({ title: globalThis.t.text("workbench.discussion.topic-title-placeholder"), confirmLabel: globalThis.t.text("workbench.discussion.create-topic") }) || "").trim();
      if (!title || !state.room) return;
      try {
        setError("");
        const res = await imApi("/rooms/" + encodeURIComponent(state.room.id) + "/threads", { client_id: crypto.randomUUID(), title, source_message_id: msg.id });
        await refreshRoom();
        if (res.thread?.id) await selectTarget(res.thread.id);
      } catch (error) { setError(errorText(error)); }
    };
    const onShare = async (msg) => {
      if (!state.room || !state.target.threadId) return;
      try {
        setError("");
        await imApi("/rooms/" + encodeURIComponent(state.room.id) + "/threads/" + encodeURIComponent(state.target.threadId) + "/share", { client_id: crypto.randomUUID(), message_id: msg.id });
        await refreshRoom();
      } catch (error) { setError(errorText(error)); }
    };
    const keep = new Set();
    let prev = null;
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
  };

  const paintTopicsInto = (listEl) => {
    if (!listEl) return;
    listEl.replaceChildren();
    const makeRow = (id, label, isUnread, active) => {
      const btn = el("button", "mw-disc-topic-item");
      btn.type = "button";
      btn.dataset.discussionTopic = id || "main";
      if (active) btn.setAttribute("aria-current", "true");
      btn.append(el("span", "mw-disc-topic-name", label));
      if (isUnread) {
        const dot = el("i", "mw-disc-unread-dot");
        dot.dataset.discussionUnreadDot = "";
        dot.setAttribute("aria-hidden", "true");
        btn.append(dot);
      }
      btn.addEventListener("click", () => { void selectTarget(id); });
      return btn;
    };
    listEl.append(makeRow("", globalThis.t.text("workbench.discussion.main-title"), Boolean(state.unread?.[""]), !state.target.threadId));
    for (const thread of sortTopics(state.threads, state.unread)) {
      listEl.append(makeRow(thread.id, thread.title, Boolean(state.unread?.[thread.id]), state.target.threadId === thread.id));
    }
  };

  const activeTitle = () => {
    if (state.target.threadId) {
      return state.threads.find((t) => t.id === state.target.threadId)?.title || globalThis.t.text("workbench.discussion.topic-untitled");
    }
    return globalThis.t.text("workbench.discussion.main-title");
  };

  const paintAll = () => {
    const needsName = Boolean(state.booted && !state.member);
    for (const gate of document.querySelectorAll("[data-discussion-name-gate], [data-discussion-dock-name-gate]")) gate.hidden = !needsName;

    // Bottom stream & side rail
    paintStream(document.querySelector("[data-discussion-messages]"), document.querySelector("[data-discussion-empty]"), document.querySelector("[data-discussion-latest]"));
    paintTopicsInto(document.querySelector("[data-discussion-topics]"));

    const membersEl = document.querySelector("[data-discussion-members]");
    if (membersEl) {
      membersEl.replaceChildren(...state.members.map((m) => el("li", "", m.display_name)));
    }
    const sourceBar = document.querySelector("[data-discussion-source]"), sourceCopy = document.querySelector("[data-discussion-source-copy]");
    if (sourceBar && sourceCopy) {
      sourceBar.hidden = !state.sourceMessage;
      if (state.sourceMessage) sourceCopy.textContent = globalThis.t.text("workbench.discussion.from-source", { text: (state.sourceMessage.body || "") });
    }
    const quoteBar = document.querySelector("[data-discussion-quote]"), quoteCopy = document.querySelector("[data-discussion-quote-copy]");
    if (quoteBar && quoteCopy) {
      quoteBar.hidden = !state.quote;
      if (state.quote) quoteCopy.textContent = globalThis.t.text("workbench.discussion.quoting", { author: state.quote.author, text: state.quote.body });
    }

    // Right-rail dock (View E)
    const dockTitle = document.querySelector("[data-discussion-dock-title]"), dockMeta = document.querySelector("[data-discussion-dock-meta]");
    if (dockTitle) dockTitle.textContent = activeTitle();
    if (dockMeta) dockMeta.textContent = state.members.length ? globalThis.t.text("workbench.discussion.member-count", { count: state.members.length }) : "";
    paintStream(document.querySelector("[data-discussion-dock-messages]"), document.querySelector("[data-discussion-dock-empty]"), document.querySelector("[data-discussion-dock-latest]"));
    paintTopicsInto(document.querySelector("[data-discussion-dock-topics]"));
    const dockSource = document.querySelector("[data-discussion-dock-source]"), dockSourceCopy = document.querySelector("[data-discussion-dock-source-copy]");
    if (dockSource && dockSourceCopy) {
      dockSource.hidden = !state.sourceMessage;
      if (state.sourceMessage) dockSourceCopy.textContent = globalThis.t.text("workbench.discussion.from-source", { text: (state.sourceMessage.body || "") });
    }
    const dockQuote = document.querySelector("[data-discussion-dock-quote]"), dockQuoteCopy = document.querySelector("[data-discussion-dock-quote-copy]");
    if (dockQuote && dockQuoteCopy) {
      dockQuote.hidden = !state.quote;
      if (state.quote) dockQuoteCopy.textContent = globalThis.t.text("workbench.discussion.quoting", { author: state.quote.author, text: state.quote.body });
    }
    const dockInput = document.querySelector("[data-discussion-dock-input]");
    if (dockInput && dockInput.dataset.draftFor !== draftKey()) {
      dockInput.value = readDraft();
      dockInput.dataset.draftFor = draftKey();
      dockInput.toggleAttribute("data-draft-kept", true);
    }
    paintStatus();
    for (const bar of document.querySelectorAll("[data-discussion-subjects], [data-im-draft-objects]")) {
      bar.replaceChildren(...state.subjects.map((subject, index) => {
        const chip = el("span", "mw-disc-chip", subject.label || subject.id);
        const remove = el("button", "mw-btn mw-btn--ghost mw-btn--sm", "×");
        remove.type = "button";
        remove.addEventListener("click", () => { state.subjects.splice(index, 1); paintAll(); });
        chip.append(remove);
        return chip;
      }));
      bar.hidden = state.subjects.length === 0;
    }
    const bottomContainer = document.querySelector("[data-discussion-bottom]"), bottomScroll = document.querySelector("[data-discussion-messages]");
    if (bottomContainer && bottomScroll) {
      bridgeFor(bottomContainer)?.update(state.room?.id || "", bottomScroll, Boolean(state.room && !bottomContainer.closest("[hidden]")));
    }
    const dockContainer = document.querySelector("[data-discussion-dock]"), dockScroll = document.querySelector("[data-discussion-dock-messages]");
    if (dockContainer && dockScroll) {
      bridgeFor(dockContainer)?.update(state.room?.id || "", dockScroll, Boolean(state.room && !dockContainer.closest("[hidden]") && document.body?.dataset.sideOpen === "true"));
    }
    syncPrimaryYield();
    emitState();
  };

  const lastRead = new Map();
  const markRead = async () => {
    if (!state.room || !state.messages.length) return;
    const last = state.messages.at(-1);
    const room = state.room.id, key = draftKey();
    if (!last || lastRead.get(key) === last.id) return;
    lastRead.set(key, last.id);
    try {
      const readState = await imApi("/rooms/" + encodeURIComponent(room) + "/read", { client_id: crypto.randomUUID(), message_id: last.id });
      if (draftKey() !== key || lastRead.get(key) !== last.id) return;
      if (readState?.unread) state.unread = readState.unread;
      emitState();
    } catch { if (lastRead.get(key) === last.id) lastRead.delete(key); }
  };

  const highlight = (id) => {
    for (const node of document.querySelectorAll('.mw-disc-scroll > [data-message="' + CSS.escape(id) + '"]')) {
      node.dataset.highlight = "true";
      if (node.checkVisibility()) node.scrollIntoView({ block: "center" });
      setTimeout(() => { delete node.dataset.highlight; }, 1800);
    }
  };

  const refreshMessages = async () => {
    if (!state.room) return;
    const mine = ++state.seq, key = draftKey();
    const current = () => mine === state.seq && key === draftKey();
    const threadId = state.target.threadId, locate = state.locate;
    const path = roomPath(threadId) + "/messages?limit=50";
    const read = before => imApi(path + (before === null ? "" : "&before=" + encodeURIComponent(before)));
    let before = state.before;
    try {
      const [initial, readState, threadState] = await Promise.all([
        read(before),
        imApi("/rooms/" + encodeURIComponent(state.room.id) + "/read").catch(() => null),
        threadId ? imApi(roomPath(threadId)).catch(() => null) : Promise.resolve(null),
      ]);
      if (!current()) return;
      // Keep only the matching window. Background refreshes use the same cursor until "Latest".
      let page = initial;
      while (locate && !page.messages.some(m => m.id === locate) && page.has_more) {
        const next = page.next_before;
        if (next == null || (before !== null && next >= before)) break;
        before = next;
        page = await read(before);
        if (!current()) return;
      }
      const missing = locate && !page.messages.some(m => m.id === locate);
      state.locate = "";
      state.before = missing ? null : before;
      state.messages = (missing ? initial : page).messages;
      state.error = missing ? globalThis.t.text("workbench.discussion.message-unavailable") : "";
      state.retryRefresh = false;
      if (readState?.unread) state.unread = readState.unread;
      state.sourceMessage = threadState?.context?.at(-1) || null;
      paintAll();
      if (locate && !missing) highlight(locate);
      const visible = state.bottomActive || (state.dockedRight && document.body?.dataset.sideOpen === "true");
      if (visible && state.before === null && state.messages.length) void markRead();
    } catch (error) {
      if (current()) throw error;
    }
  };

  const refreshRoom = async () => {
    if (!state.room) return;
    const room = state.room.id, project = projectId();
    const info = await imApi("/rooms/" + encodeURIComponent(room));
    if (room !== state.room?.id || project !== projectId()) return;
    state.room = info.room || state.room;
    state.members = info.members || [];
    state.threads = info.threads || [];
    await refreshMessages();
  };

  const runCoalescedRefresh = async () => {
    if (!state.room) return;
    if (state.refreshInFlight) { state.refreshPending = true; return; }
    state.refreshInFlight = true;
    try {
      await refreshRoom();
    } catch (error) {
      setError(errorText(error));
      paintAll();
    } finally {
      state.refreshInFlight = false;
      if (state.refreshPending && state.room) {
        state.refreshPending = false;
        scheduleRefresh();
      }
    }
  };

  const scheduleRefresh = () => {
    if (state.refreshTimer || !state.room) return;
    state.refreshTimer = setTimeout(() => {
      state.refreshTimer = 0;
      void runCoalescedRefresh();
    }, 150);
  };

  const subscribe = () => {
    if (!state.room) { closeEvents(); return; }
    if (state.events) {
      if (state.eventsRoomId === state.room.id) return;
      closeEvents();
    }
    if (typeof globalThis.molisWorkSubscribeShellEvents === "function") {
      let lost = false;
      state.events = globalThis.molisWorkSubscribeShellEvents({
        frame: (frame) => {
          if (frame.kind === "reset" || (frame.kind === "platform" && (frame.topic === "discussion" || frame.topic === "cloud-im"))) {
            scheduleRefresh();
          }
        },
        status: (status) => {
          if (status === "lost") lost = true;
          else if (status === "open" && lost) { lost = false; scheduleRefresh(); }
        },
      });
      state.eventsRoomId = state.room.id;
      return;
    }
    const src = new EventSource("/im/api/rooms/" + encodeURIComponent(state.room.id) + "/events");
    const onChange = () => { scheduleRefresh(); };
    for (const type of ["ready", "reset", "change"]) src.addEventListener(type, onChange);
    src.onmessage = onChange;
    state.events = src;
    state.eventsRoomId = state.room.id;
  };

  const ensureReady = async () => {
    const pid = projectId();
    if (!pid) { closeEvents(); return false; }
    if (state.projectId && state.projectId !== pid) {
      closeEvents();
      state.booted = false;
      state.booting = null;
      state.member = null;
      state.room = null;
      state.members = [];
      state.threads = [];
      state.unread = {};
      state.seq++;
      state.before = null;
      state.locate = "";
      state.messages = [];
      state.sourceMessage = null;
      state.quote = null;
      state.subjects = [];
      state.error = "";
      state.retryRefresh = false;
      submissions.clear();
      for (const input of document.querySelectorAll("[data-discussion-search], [data-discussion-dock-search]")) {
        input.value = "";
        input.dispatchEvent(new Event("input"));
      }
    }
    state.projectId = pid;
    if (state.booted && state.room) return true;
    if (state.booting) return state.booting;
    state.booting = (async () => {
      try {
        await molisWorkRequest("/projects/" + encodeURIComponent(pid) + "/api/im/connect", { body: {} }).catch(() => null);
        const sess = await imApi("/session");
        state.member = sess?.member || null;
        state.booted = true;
        state.error = "";
        if (state.member) {
          const opened = await imApi("/projects/" + encodeURIComponent(pid) + "/room", {});
          state.room = opened?.room || null;
          if (state.room) { await refreshRoom(); subscribe(); }
          else paintAll();
        } else {
          paintAll();
        }
        return Boolean(state.room);
      } catch (error) {
        setError(errorText(error));
        paintAll();
        return false;
      } finally {
        state.booting = null;
      }
    })();
    return state.booting;
  };

  const selectTarget = async (threadId, messageId = "") => {
    const nextId = threadId || "";
    const changed = state.target.threadId !== nextId;
    state.target = { kind: nextId ? "thread" : "main", threadId: nextId };
    const target = state.target;
    state.seq++;
    state.before = null;
    state.locate = messageId;
    for (const stream of document.querySelectorAll("[data-discussion-messages], [data-discussion-dock-messages]")) stream.dataset.follow = "following";
    if (changed) {
      state.quote = null;
      state.messages = [];
      state.sourceMessage = null;
      paintAll();
    }
    try {
      const ready = await ensureReady();
      if (target !== state.target) return;
      if (ready) await refreshMessages();
      else paintAll();
    } catch (error) {
      setError(errorText(error));
      paintAll();
    }
  };

  // Once the server acknowledges a write, recovery only reads the conversation.
  const reloadAfterSend = () => {
    const key = draftKey();
    const loading = refreshMessages();
    const request = state.seq;
    void loading.catch(() => {
      if (key === draftKey() && request === state.seq) setError(globalThis.t.text("workbench.discussion.sent-refresh-failed"), true);
    });
  };

  // An in-flight POST is shared in memory. Its id must survive reloading an unacknowledged draft.
  const submissions = new Map();
  const savedSubmission = (key) => {
    try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
  };
  const sendMessage = async (rawText) => {
    const body = String(rawText || "").trim();
    const target = state.target, thread = target.threadId, room = state.room?.id, project = projectId();
    const quote = state.quote, subjects = state.subjects.slice();
    if (!body && !state.subjects.length) return { state: "failed", message: globalThis.t.text("workbench.discussion.write-placeholder") };
    if (!await ensureReady() || !state.room) return { state: "failed", message: state.error || globalThis.t.text("workbench.discussion.request-failed") };
    if (project !== projectId() || thread !== state.target.threadId || (room && room !== state.room.id)) return { state: "failed", message: globalThis.t.text("workbench.discussion.request-failed") };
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
    const kept = writeDraft(rawText, key);
    syncDockDraft(key, rawText, kept);
    try { localStorage.setItem(receiptKey, JSON.stringify({ signature, id: entry.id })); }
    catch { /* Storage unavailable: same-page retries still share the in-memory id. */ }
    entry.pending = (async () => {
      try {
        await imApi(roomPath() + "/messages", { ...payload, client_id: entry.id });
      } catch (error) {
        const message = errorText(error);
        if (target === state.target && key === draftKey() && submissions.get(receiptKey) === entry) setError(message);
        return { state: "failed", message };
      }
      if (submissions.get(receiptKey) !== entry) return { state: "sent" };
      submissions.delete(receiptKey);
      try {
        const saved = savedSubmission(receiptKey);
        if (saved?.id === entry.id) localStorage.removeItem(receiptKey);
        if ((!saved || saved.id === entry.id) && localStorage.getItem(key) === rawText) localStorage.removeItem(key);
      } catch { /* Draft storage failure must not turn a sent message into a retry. */ }
      const dock = document.querySelector("[data-discussion-dock-input]");
      if (dock?.value === rawText) syncDockDraft(key, "", true);
      if (key === draftKey()) {
        if (state.quote === quote) state.quote = null;
        state.subjects = state.subjects.filter(subject => !subjects.includes(subject));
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
    })().finally(() => { entry.pending = null; });
    return entry.pending;
  };

  const jumpToSource = () => {
    if (state.sourceMessage?.id) return selectTarget("", state.sourceMessage.id);
  };

  const bindScroll = (scrollEl, latestBtn) => {
    if (!scrollEl || scrollEl.dataset.discScrollBound) return;
    scrollEl.dataset.discScrollBound = "1";
    scrollEl.addEventListener("scroll", () => {
      const gap = scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight;
      const following = state.before === null && gap <= 48;
      scrollEl.dataset.follow = following ? "following" : "detached";
      if (latestBtn) latestBtn.hidden = following;
    }, { passive: true });
    latestBtn?.addEventListener("click", () => {
      if (state.before !== null) { void selectTarget(state.target.threadId); return; }
      scrollEl.dataset.follow = "following";
      scrollEl.scrollTop = scrollEl.scrollHeight;
      latestBtn.hidden = true;
    });
  };

  const bindSearch = (input, results) => {
    if (!input || !results || input.dataset.bound) return;
    input.dataset.bound = "1";
    let timer = 0, revision = 0;
    input.addEventListener("input", () => {
      clearTimeout(timer);
      const mine = ++revision;
      results.hidden = true;
      results.replaceChildren();
      const q = input.value.trim(), room = state.room?.id, project = projectId();
      if (!q || !room) return;
      const current = () => mine === revision && room === state.room?.id && project === projectId();
      const button = (label, run) => {
        const node = el("button", "mw-disc-topic-item", label);
        node.type = "button";
        node.addEventListener("click", () => { if (current()) run(node); });
        return node;
      };
      const choose = (message) => {
        ++revision;
        results.hidden = true;
        const drawer = results.closest("[data-discussion-dock-drawer]");
        if (drawer) {
          drawer.hidden = true;
          document.querySelector("[data-discussion-dock-topics-toggle]")?.setAttribute("aria-expanded", "false");
        }
        void selectTarget(message.thread_id || "", message.id);
      };
      const searchPage = async (cursor, control) => {
        if (!current()) return;
        if (control?.tagName === "BUTTON") control.disabled = true;
        try {
          const res = await imApi("/rooms/" + encodeURIComponent(room) + "/search?q=" + encodeURIComponent(q) + "&page_size=12"
            + (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""));
          if (!current()) return;
          control?.remove();
          for (const message of res.items) {
            const label = (message.author?.display_name || "") + ": " + (message.body || "");
            results.append(button(label, () => choose(message)));
          }
          if (res.next_cursor) results.append(button(globalThis.t.text("workbench.discussion.search-more"), more => searchPage(res.next_cursor, more)));
          if (!results.childElementCount) results.append(el("p", "mw-disc-empty", globalThis.t.text("workbench.discussion.search-empty")));
        } catch {
          if (!current()) return;
          control?.remove();
          const row = el("div", "mw-disc-search-error", globalThis.t.text("workbench.discussion.search-failed"));
          row.setAttribute("role", "alert");
          row.append(button(globalThis.t.text("common.control.retry"), retry => {
            retry.disabled = true;
            return searchPage(cursor, row);
          }));
          results.append(row);
        }
        results.hidden = false;
      };
      timer = setTimeout(() => { void searchPage(null); }, 220);
    });
  };

  const bindDom = () => {
    bindScroll(document.querySelector("[data-discussion-messages]"), document.querySelector("[data-discussion-latest]"));
    bindScroll(document.querySelector("[data-discussion-dock-messages]"), document.querySelector("[data-discussion-dock-latest]"));

    for (const form of document.querySelectorAll("[data-discussion-name-form], [data-discussion-dock-name-form]")) {
      if (form.dataset.bound) continue; form.dataset.bound = "1";
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        const input = form.querySelector("input");
        const name = String(input?.value || "").trim();
        if (!name) return;
        try {
          setError("");
          await imApi("/session", { display_name: name, client_id: crypto.randomUUID() });
          state.booted = false;
          await ensureReady();
          paintAll();
        } catch (error) { setError(errorText(error)); }
      });
    }
    for (const btn of document.querySelectorAll("[data-discussion-quote-clear], [data-discussion-dock-quote-clear]")) {
      if (btn.dataset.bound) continue; btn.dataset.bound = "1";
      btn.addEventListener("click", () => { state.quote = null; paintAll(); });
    }
    for (const btn of document.querySelectorAll("[data-discussion-jump-source], [data-discussion-dock-jump-source]")) {
      if (btn.dataset.bound) continue; btn.dataset.bound = "1";
      btn.addEventListener("click", () => { void jumpToSource(); });
    }
    const newTopicBtn = document.querySelector("[data-discussion-new-topic]");
    const newTopicForm = document.querySelector("[data-discussion-new-topic-form]");
    const cancelTopicBtn = document.querySelector("[data-discussion-topic-cancel]");
    if (newTopicBtn && newTopicForm && !newTopicBtn.dataset.bound) {
      newTopicBtn.dataset.bound = "1";
      newTopicBtn.addEventListener("click", () => { newTopicForm.hidden = !newTopicForm.hidden; if (!newTopicForm.hidden) newTopicForm.querySelector("input")?.focus(); });
      cancelTopicBtn?.addEventListener("click", () => { newTopicForm.hidden = true; });
      newTopicForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (!await ensureReady() || !state.room) return;
        const title = String(newTopicForm.querySelector("[data-discussion-topic-title]")?.value || "").trim();
        const body = String(newTopicForm.querySelector("[data-discussion-topic-body]")?.value || "").trim();
        if (!title) return;
        try {
          setError("");
          const res = await imApi("/rooms/" + encodeURIComponent(state.room.id) + "/threads", { client_id: crypto.randomUUID(), title, ...(body ? { body } : {}) });
          newTopicForm.reset(); newTopicForm.hidden = true;
          await refreshRoom();
          if (res.thread?.id) await selectTarget(res.thread.id);
        } catch (error) { setError(errorText(error)); }
      });
    }
    for (const prefix of ["", "dock-"]) {
      const selector = "[data-discussion-" + prefix + "search";
      bindSearch(document.querySelector(selector + "]"), document.querySelector(selector + "-results]"));
    }
    const dockToggle = document.querySelector("[data-discussion-dock-topics-toggle]");
    const dockDrawer = document.querySelector("[data-discussion-dock-drawer]");
    if (dockToggle && dockDrawer && !dockToggle.dataset.bound) {
      dockToggle.dataset.bound = "1";
      dockToggle.addEventListener("click", () => {
        dockDrawer.hidden = !dockDrawer.hidden;
        dockToggle.setAttribute("aria-expanded", String(!dockDrawer.hidden));
      });
    }
    const returnBtn = document.querySelector("[data-discussion-return-bottom]");
    if (returnBtn && !returnBtn.dataset.bound) {
      returnBtn.dataset.bound = "1";
      returnBtn.addEventListener("click", () => {
        state.dockedRight = false;
        document.dispatchEvent(new CustomEvent("molis:discussion-return-bottom", { detail: { threadId: state.target.threadId } }));
        emitState();
      });
    }
    const dockForm = document.querySelector("[data-discussion-dock-form]");
    const dockInput = document.querySelector("[data-discussion-dock-input]");
    if (dockForm && dockInput && !dockForm.dataset.bound) {
      dockForm.dataset.bound = "1";
      let lastCompositionEnd = 0;
      dockInput.addEventListener("compositionend", () => { lastCompositionEnd = Date.now(); });
      dockInput.addEventListener("input", () => {
        const kept = writeDraft(dockInput.value);
        dockInput.toggleAttribute("data-draft-kept", kept);
      });
      dockInput.addEventListener("keydown", (event) => {
        if (event.isComposing || event.keyCode === 229 || Date.now() - lastCompositionEnd < 500) return;
        if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); dockForm.requestSubmit(); }
      });
      dockForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        const text = dockInput.value, target = state.target, key = draftKey();
        if (!text.trim() && !state.subjects.length) return;
        const out = await sendMessage(text);
        if (out.message && state.target === target && draftKey() === key) {
          setError(out.message);
        }
      });
    }
    const objectDialog = document.querySelector("[data-discussion-object-dialog]");
    const objectQuery = document.querySelector("[data-discussion-object-query]");
    const objectChoices = document.querySelector("[data-im-object-choices]");
    if (objectDialog && objectQuery && objectChoices && !objectDialog.dataset.bound) {
      objectDialog.dataset.bound = "1";
      let searchAbort = null, searchTimer = 0;
      const runObjectSearch = async () => {
        const q = objectQuery.value.trim();
        searchAbort?.abort();
        if (!q || !state.room) { objectChoices.replaceChildren(); return; }
        const bridge = anyBridge();
        if (!bridge) return;
        const controller = searchAbort = new AbortController();
        try {
          const res = await bridge.search(state.room.id, q, controller.signal);
          if (controller.signal.aborted) return;
          const items = res?.items || [];
          objectChoices.replaceChildren(...(items.length ? items.map((item) => {
            const btn = el("button", "mw-disc-topic-item", item.label || item.id);
            btn.type = "button";
            btn.addEventListener("click", () => {
              if (!state.subjects.some((s) => s.kind === item.kind && s.id === item.id)) {
                state.subjects.push({ kind: item.kind, id: item.id, label: item.label || item.id });
              }
              if (objectDialog.open) objectDialog.close();
              paintAll();
            });
            return btn;
          }) : [el("p", "mw-disc-empty", globalThis.t.text("workbench.discussion.object-search-empty"))]));
        } catch {
          if (controller.signal.aborted) return;
          const row = el("div", "mw-disc-search-error");
          row.setAttribute("role", "alert");
          row.dataset.imObjectSearchError = "";
          const note = el("span", "", globalThis.t.text("workbench.discussion.object-search-failed"));
          const retry = el("button", "mw-btn mw-btn--ghost mw-btn--sm", globalThis.t.text("common.control.retry"));
          retry.type = "button";
          retry.dataset.imObjectSearchRetry = "";
          retry.addEventListener("click", () => { void runObjectSearch(); });
          row.append(note, retry);
          objectChoices.replaceChildren(row);
        }
      };
      objectQuery.addEventListener("input", () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => { void runObjectSearch(); }, 80);
      });
      for (const addBtn of document.querySelectorAll("[data-im-add-object]")) {
        if (addBtn.dataset.bound) continue;
        addBtn.dataset.bound = "1";
        addBtn.addEventListener("click", async () => {
          if (!await ensureReady() || !state.room) return;
          objectQuery.value = "";
          objectChoices.replaceChildren();
          if (!objectDialog.open) objectDialog.showModal();
          objectQuery.focus();
        });
      }
    }
  };

  globalThis.molisWorkDiscussion = {
    bind: () => { bindDom(); syncPrimaryYield(); },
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
      } catch (error) { setError(errorText(error)); paintAll(); }
    },
    openInSide: async () => {
      bindDom();
      state.dockedRight = true;
      try {
        if (await ensureReady()) await refreshMessages();
        else paintAll();
      } catch (error) { setError(errorText(error)); paintAll(); }
    },
    closeEvents,
    send: sendMessage,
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

  if (projectId()) {
    bindDom();
    void ensureReady();
  }
})();`;
