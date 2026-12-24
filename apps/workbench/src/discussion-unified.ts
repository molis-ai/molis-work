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

export { sortDiscussionTopics, type DiscussionTopicSummary } from "./browser/side-tools/discussion/topics.js";

/** Bottom unified conversation's discussion stream (mounted inside `.assistant-main`, shown when receiver is `"discussion"`). */
export function renderDiscussionBottomStream(): string {
  return `<div class="mw-disc-stream-host" data-discussion-bottom hidden>
    <div class="mw-disc-name-gate" data-discussion-name-gate hidden>
      <p>${uiText("workbench.discussion.name-prompt")}</p>
      <form class="mw-disc-name-form" data-discussion-name-form>
        <input class="mw-input" type="text" placeholder="${uiText("workbench.discussion.name-placeholder")}" aria-label="${uiText("workbench.discussion.name-placeholder")}" required>
        ${renderButton({ variant: "secondary", size: "sm", label: uiText.text("workbench.discussion.name-save"), type: "submit" })}
      </form>
    </div>
    ${renderButton({ variant: "ghost", size: "sm", icon: "back", label: uiText.text("workbench.discussion.back-place"), className: "mw-disc-back", attrs: { "data-discussion-back": "", hidden: "" } })}
    <div class="mw-disc-source-bar" data-discussion-source hidden>
      <span class="mw-disc-source-copy" data-discussion-source-copy></span>
      ${renderButton({ variant: "ghost", size: "sm", label: uiText.text("workbench.discussion.jump-source"), attrs: { "data-discussion-jump-source": "", "data-discussion-act": "source" } })}
    </div>
    <p class="mw-disc-status" data-discussion-status role="alert" hidden></p>
    <div class="mw-disc-scroll" data-discussion-messages tabindex="-1" aria-busy="true" data-reading="${uiText("workbench.discussion.reading")}" data-scroll="group" data-follow="following" role="log" aria-live="polite" aria-relevant="additions">
      <p class="mw-disc-empty" data-discussion-empty hidden>${uiText("workbench.discussion.empty")}</p>
    </div>
    <div class="mw-disc-step" data-discussion-step hidden></div>
    <button type="button" class="mw-btn mw-btn--secondary mw-btn--sm mw-disc-latest" data-discussion-latest hidden>${uiText("workbench.discussion.back-latest")}</button>
    <div class="mw-disc-note-host" data-discussion-note></div>
    <div class="mw-disc-notices" data-discussion-notices role="status" hidden></div>
    <span id="discussion-unread-elsewhere" hidden>${uiText("workbench.discussion.unread-elsewhere")}</span>
  </div>`;
}

/** What goes with the discussion's next message. It stands beside the bottom's box, which stays in use while the messages are folded away. */
export function renderDiscussionCarried(): string {
  return `<div class="mw-disc-carried" data-discussion-carried>
        <div class="mw-disc-quote-bar" data-discussion-quote hidden>
          <button type="button" class="mw-disc-quote-copy" data-discussion-quote-copy data-discussion-act="draft-quote" title="${uiText("workbench.discussion.view-original")}"></button>
          ${renderButton({ variant: "ghost", size: "sm", icon: "x", iconOnly: true, label: uiText.text("workbench.discussion.remove-quote"), attrs: { "data-discussion-quote-clear": "" } })}
        </div>
        <div class="mw-disc-excerpts" data-discussion-excerpts hidden></div>
        <div class="mw-disc-subjects-bar" data-discussion-subjects hidden></div>
      </div>`;
}

/** Info-rail topic switcher & tools (mounted inside `assistant-side`, NO top tab row above the conversation). */
export function renderDiscussionSidePane(): string {
  return `<section class="mw-disc-side" data-discussion-side tabindex="-1" aria-label="${uiText("workbench.discussion.topics-heading")}" hidden>
    <div class="mw-disc-side-search">
      <input class="mw-input" type="search" data-discussion-search placeholder="${uiText("workbench.discussion.search-placeholder")}" aria-label="${uiText("workbench.discussion.search-placeholder")}">
      <div class="mw-disc-search-results" data-discussion-search-results hidden></div>
    </div>
    <div class="mw-disc-side-group">
      <div class="mw-disc-side-head">
        <strong>${uiText("workbench.discussion.topics-heading")}</strong>
        ${renderButton({ variant: "ghost", size: "sm", icon: "plus", label: uiText.text("workbench.discussion.new-topic"), attrs: { "data-discussion-new-topic": "" } })}
      </div>
      <div class="mw-disc-topic-list" data-discussion-topics></div>
    </div>
    <div class="mw-disc-side-group" data-discussion-conclusions hidden>
        <div class="mw-disc-side-head"><strong>${uiText("workbench.discussion.conclusion-label")}</strong></div>
        <div class="mw-disc-topic-list" data-discussion-conclusion-list></div>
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
        <button type="button" class="mw-btn mw-btn--ghost mw-btn--sm" data-discussion-dock-topics-toggle aria-expanded="false" aria-label="${uiText("workbench.discussion.lists")}" title="${uiText("workbench.discussion.lists")}">${glyph("list")}</button>
        ${renderButton({ variant: "ghost", size: "sm", icon: "chevron-down", iconOnly: true, label: uiText.text("workbench.discussion.return-bottom"), attrs: { "data-discussion-return-bottom": "", title: uiText.text("workbench.discussion.return-bottom") } })}
      </div>
    </header>
    <div class="mw-disc-dock-drawer" data-discussion-dock-drawer hidden>
      <input class="mw-input" type="search" data-discussion-dock-search placeholder="${uiText("workbench.discussion.search-placeholder")}" aria-label="${uiText("workbench.discussion.search-placeholder")}">
      <div class="mw-disc-search-results" data-discussion-dock-search-results hidden></div>
      <div class="mw-disc-side-head">
        <strong>${uiText("workbench.discussion.topics-heading")}</strong>
        ${renderButton({ variant: "ghost", size: "sm", icon: "plus", label: uiText.text("workbench.discussion.new-topic"), attrs: { "data-discussion-new-topic": "" } })}
      </div>
      <div class="mw-disc-topic-list" data-discussion-dock-topics></div>
      <div class="mw-disc-side-group" data-discussion-conclusions hidden>
        <div class="mw-disc-side-head"><strong>${uiText("workbench.discussion.conclusion-label")}</strong></div>
        <div class="mw-disc-topic-list" data-discussion-conclusion-list></div>
      </div>
    </div>
    <div class="mw-disc-name-gate" data-discussion-dock-name-gate hidden>
      <p>${uiText("workbench.discussion.name-prompt")}</p>
      <form class="mw-disc-name-form" data-discussion-dock-name-form>
        <input class="mw-input" type="text" placeholder="${uiText("workbench.discussion.name-placeholder")}" aria-label="${uiText("workbench.discussion.name-placeholder")}" required>
        <button type="submit" class="mw-btn mw-btn--secondary mw-btn--sm">${uiText("workbench.discussion.name-save")}</button>
      </form>
    </div>
    ${renderButton({ variant: "ghost", size: "sm", icon: "back", label: uiText.text("workbench.discussion.back-place"), className: "mw-disc-back", attrs: { "data-discussion-back": "", hidden: "" } })}
    <div class="mw-disc-source-bar" data-discussion-dock-source hidden>
      <span class="mw-disc-source-copy" data-discussion-dock-source-copy></span>
      <button type="button" class="mw-btn mw-btn--ghost mw-btn--sm" data-discussion-dock-jump-source data-discussion-act="source">${uiText("workbench.discussion.jump-source")}</button>
    </div>
    <div class="mw-disc-scroll" data-discussion-dock-messages tabindex="-1" aria-busy="true" data-reading="${uiText("workbench.discussion.reading")}" data-scroll="group" data-follow="following" role="log" aria-live="polite" aria-relevant="additions">
      <p class="mw-disc-empty" data-discussion-dock-empty hidden>${uiText("workbench.discussion.empty")}</p>
    </div>
    <div class="mw-disc-step" data-discussion-step hidden></div>
    <button type="button" class="mw-btn mw-btn--secondary mw-btn--sm mw-disc-latest" data-discussion-dock-latest hidden>${uiText("workbench.discussion.back-latest")}</button>
    <div class="mw-disc-note-host" data-discussion-note></div>
    <form class="mw-disc-dock-composer" data-discussion-dock-form>
      <div class="mw-disc-notices" data-discussion-notices role="status" hidden></div>
      <div class="mw-disc-quote-bar" data-discussion-dock-quote hidden>
        <button type="button" class="mw-disc-quote-copy" data-discussion-dock-quote-copy data-discussion-act="draft-quote" title="${uiText("workbench.discussion.view-original")}"></button>
        <button type="button" class="mw-btn mw-btn--ghost mw-btn--sm" data-discussion-dock-quote-clear aria-label="${uiText("workbench.discussion.remove-quote")}">${glyph("x")}</button>
      </div>
      <div class="mw-disc-excerpts" data-discussion-excerpts hidden></div>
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
    <dialog class="mw-dialog mw-disc-object-dialog" data-discussion-object-dialog data-dialog aria-label="${uiText("workbench.discussion.add-object")}">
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
/* On a phone there is no room beside them: until something is chosen the lists take the place of the messages and the box. */
@media(max-width:760px){.mw-disc-dock-drawer:not([hidden]){flex:1 1 auto;min-height:0;max-height:none}.mw-disc-dock-drawer:not([hidden])~:not(dialog){display:none}}
.mw-disc-name-gate{display:flex;flex-direction:column;gap:8px;padding:12px;border-bottom:1px solid var(--line);background:var(--surface)}
.mw-disc-name-gate[hidden]{display:none}
.mw-disc-name-gate>p{margin:0;font-size:var(--type-note-size,12px);color:var(--ink-soft)}
.mw-disc-name-form{display:flex;gap:8px;align-items:center}
.mw-disc-name-form>input{flex:1 1 0;min-width:0}
.mw-disc-source-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 12px;border-bottom:1px solid var(--line);background:var(--surface);font-size:var(--type-note-size,12px);color:var(--ink-soft)}
.mw-disc-source-bar[hidden]{display:none}
.mw-disc-source-bar>.mw-btn{flex:none}
.mw-disc-source-copy{min-width:0;overflow:hidden;overflow-wrap:anywhere;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3}
.mw-disc-scroll:focus-visible{outline:var(--focus-stroke);outline-offset:-2px}
.mw-disc-scroll{overflow-anchor:none;flex:1 1 auto;min-height:0;overflow:auto;padding:12px;display:flex;flex-direction:column;gap:10px}
.mw-disc-empty{margin:auto 0;text-align:center;color:var(--muted);font-size:var(--type-note-size,12px)}
.mw-disc-empty[hidden]{display:none}
/* Said only when it takes a while: what comes at once is not announced by a flicker. */
.mw-disc-waiting,.mw-disc-scroll[aria-busy=true]::before{margin:auto 0;text-align:center;color:var(--muted);font-size:var(--type-note-size,12px);animation:mw-disc-late .2s .4s both}
.mw-disc-scroll[aria-busy=true]::before{content:attr(data-reading)}
@keyframes mw-disc-late{from{opacity:0}}
.mw-disc-msg{overflow-wrap:anywhere;display:flex;flex-direction:column;gap:4px;padding:8px 10px;border-radius:var(--r-row,8px);border:1px solid transparent;transition:background-color var(--dur-hover) var(--ease-out),border-color var(--dur-hover) var(--ease-out)}
.mw-disc-msg:hover{background:var(--surface);border-color:var(--line)}
.mw-disc-msg[data-highlight="true"]{background:var(--accent-soft);border-color:var(--accent)}
.mw-disc-msg-head{position:relative;display:flex;flex-wrap:wrap;align-items:center;gap:8px;min-width:0;min-height:28px}
.mw-disc-msg-author{font-size:var(--type-control-size,13px);font-weight:600;color:var(--ink)}
.mw-disc-msg-time{font-size:var(--type-note-size,12px);color:var(--muted)}
/* They come over the end of the line, not in it: what is not in view takes no line of its own from every message. */
.mw-disc-msg-acts{position:absolute;top:0;right:0;padding-left:8px;background:var(--surface);display:inline-flex;max-width:100%;flex-wrap:wrap;justify-content:flex-end;gap:4px;opacity:0;pointer-events:none;transition:opacity var(--dur-hover) var(--ease-out)}
.mw-disc-msg:hover .mw-disc-msg-acts,.mw-disc-msg:focus-within .mw-disc-msg-acts{opacity:1;pointer-events:auto}
.mw-disc-msg[data-highlight="true"] .mw-disc-msg-acts{background:var(--accent-soft)}
@media (hover:none),(pointer:coarse){.mw-disc-msg .mw-disc-msg-acts{position:static;margin-left:auto;padding-left:0;background:none;opacity:1;pointer-events:auto}}
.mw-disc-msg-quote{padding:4px 8px;border-left:2px solid var(--line-strong);color:var(--muted);font-size:var(--type-note-size,12px);background:var(--surface);border-radius:var(--r-tag,6px)}
.mw-disc-reference{display:block;width:100%;border-width:1px;font:inherit;font-size:var(--type-note-size,12px);text-align:left;white-space:pre-wrap;overflow-wrap:anywhere;cursor:pointer;user-select:text;max-height:12em;overflow:auto}
.mw-disc-msg-quote.mw-disc-reference{border-width:0 0 0 2px}
.mw-disc-reference:hover,.mw-disc-quote-copy:not(:disabled):hover{color:var(--accent)}
.mw-disc-quote-copy:disabled{cursor:default}
.mw-disc-back{align-self:flex-start;flex:none;margin:6px 8px 0}
.mw-disc-back[hidden]{display:none}
.mw-disc-msg-body{margin:0;font-size:var(--type-body-size,14px);line-height:1.55;color:var(--ink);white-space:pre-wrap;overflow-wrap:anywhere}
.mw-disc-msg-body--empty{display:none}
.mw-disc-msg-share{font-size:var(--type-note-size,12px);color:var(--ink-soft);padding:6px 8px;border:1px solid var(--line);border-radius:var(--r-tag,6px);background:var(--surface)}
/* A message coming into view gets its place for objects. Without any, that place takes no room and the lines below stay put. */
.mw-disc-msg>[data-im-object-part]:empty{margin-top:-4px}
.mw-disc-unread-line{display:flex;align-items:center;gap:8px;color:var(--accent);font-size:var(--type-note-size,12px);font-weight:550}
.mw-disc-unread-line::after{content:"";flex:1;height:1px;background:var(--line)}
.mw-disc-latest{position:sticky;bottom:8px;align-self:center;z-index:2}
.mw-disc-latest[hidden]{display:none}
.mw-disc-quote-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 10px;border-top:1px solid var(--line);background:var(--surface);font-size:var(--type-note-size,12px);color:var(--ink-soft)}
.mw-disc-quote-bar[hidden]{display:none}
.mw-disc-quote-copy{padding:0;border:0;background:none;color:inherit;font:inherit;text-align:left;cursor:pointer;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mw-disc-notices{display:flex;flex-direction:column;gap:6px}
.mw-disc-notices[hidden]{display:none}
.mw-disc-notice{display:flex;flex-direction:column;gap:4px;padding:6px 10px;border-radius:var(--r-row,8px);background:var(--surface);font-size:var(--type-note-size,12px);color:var(--ink-soft)}
.mw-disc-notice>span{overflow-wrap:anywhere}
.mw-disc-notice-acts{display:flex;flex-wrap:wrap;gap:6px}
.mw-disc-notice-text{margin:0;max-height:6em;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--ink);user-select:text}
/* Words from outside the chat, in a message and in its draft: theirs, not the person's own, so they never look like the body. */
.mw-disc-excerpt{position:relative;margin:0;padding:4px 8px;border-left:2px solid var(--line-strong);border-radius:var(--r-tag,6px);background:var(--surface);font-size:var(--type-control-size,13px);color:var(--ink-soft)}
.mw-disc-excerpt>p{margin:0;max-height:12em;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere}
.mw-disc-excerpt-from{min-height:18px;overflow:hidden;font-size:var(--type-note-size,12px);line-height:18px;color:var(--muted);text-overflow:ellipsis;white-space:nowrap}
.mw-disc-excerpt-from[hidden],.mw-disc-excerpt-from:empty:not([data-discussion-excerpt]){display:none}
.mw-disc-excerpt-from>button{max-width:100%;padding:0;border:0;background:none;color:inherit;font:inherit;overflow:hidden;text-overflow:ellipsis;cursor:pointer}
.mw-disc-excerpt-from>button:hover{color:var(--accent)}
.mw-disc-excerpts{display:flex;max-height:30vh;flex-direction:column;gap:6px;overflow:auto;padding:4px 10px}
.mw-disc-excerpts[hidden]{display:none}
.mw-disc-excerpts>.mw-disc-excerpt{flex:none;padding-right:32px}
.mw-disc-excerpts>.mw-disc-excerpt>p{max-height:4.5em}
.mw-disc-excerpts>.mw-disc-excerpt>button{position:absolute;top:2px;right:2px}
.mw-disc-subjects-bar{display:flex;flex-wrap:wrap;gap:6px;padding:4px 10px;max-height:min(22dvh,136px);overflow:auto}
.mw-disc-subjects-bar[hidden]{display:none}
[data-assistant-island]:not([data-receiver=discussion])>.mw-disc-carried{display:none}
/* However much goes along, the messages it goes to stay in view. */
.mw-disc-carried{min-width:0;max-height:min(36dvh,260px);overflow:auto}
.mw-disc-carried>.mw-disc-quote-bar{border:0;border-radius:var(--r-row,8px)}
.mw-disc-chip>span{min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.mw-disc-chip{display:inline-flex;max-width:100%;align-items:center;gap:4px;padding:2px 8px;border-radius:var(--r-tag,6px);background:var(--surface);border:1px solid var(--line);font-size:var(--type-note-size,12px);color:var(--ink-soft)}
.mw-disc-dock-composer{display:flex;flex-direction:column;gap:6px;padding:8px 10px;border-top:1px solid var(--line);background:var(--paper);flex:none}
.mw-disc-dock-input-row{display:flex}
.mw-disc-dock-input{flex:1 1 auto;min-width:0;min-height:36px;max-height:120px;resize:none;font-size:var(--type-control-size,13px)}
.mw-disc-dock-foot{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;min-height:28px}
.mw-disc-dock-status:not(:empty){order:-1;flex-basis:100%;overflow-wrap:anywhere}
.mw-disc-dock-status{flex:1 1 auto;min-width:0;font-size:var(--type-note-size,12px);color:var(--muted)}
.mw-disc-dock-status.is-error{color:var(--red)}
.mw-disc-dock-status>.mw-btn{margin-inline-end:8px}
.mw-disc-status{margin:0;padding:6px 12px;font-size:var(--type-note-size,12px);color:var(--red);background:var(--surface);border-bottom:1px solid var(--line)}
.mw-disc-status[hidden]{display:none}
.mw-disc-status[data-im-object-error]{display:flex;flex-wrap:wrap;align-items:center;gap:2px 8px}
.mw-disc-side{display:flex;flex-direction:column;gap:14px;padding:10px 12px;overflow:auto;min-height:0;flex:1 1 auto}
.mw-disc-side[hidden]{display:none}
.mw-disc-side-search{display:flex;flex-direction:column;gap:6px}
.mw-disc-search-results{display:flex;flex-direction:column;gap:4px}
.mw-disc-search-results[hidden]{display:none}
.mw-disc-search-results>*{flex-shrink:0}
.mw-disc-topic-item.mw-disc-result{flex-direction:column;align-items:stretch;gap:2px}
.mw-disc-result-text{overflow:hidden;overflow-wrap:anywhere;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3}
.mw-disc-side-group{display:flex;flex-direction:column;gap:6px}
.mw-disc-side-group[hidden]{display:none}
.mw-disc-side-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.mw-disc-side-head>strong{font-size:var(--type-note-size,12px);font-weight:600;color:var(--muted)}
.mw-disc-topic-list{display:flex;flex-direction:column;gap:4px}
.mw-disc-topic-item{display:flex;align-items:center;gap:8px;width:100%;padding:7px 9px;border:1px solid transparent;border-radius:var(--r-row,8px);background:none;color:var(--ink);font:inherit;font-size:var(--type-control-size,13px);text-align:left;cursor:pointer;transition:background-color var(--dur-hover) var(--ease-out),border-color var(--dur-hover) var(--ease-out)}
.mw-disc-topic-item:hover{background:var(--surface)}
.mw-disc-topic-item[aria-current="true"]{background:var(--accent-soft);border-color:color-mix(in srgb,var(--accent) 28%,transparent);font-weight:500}
.mw-disc-topic-item[data-unread]{font-weight:600}
.mw-disc-topic-name{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mw-disc-unread-dot{flex:none;width:6px;height:6px;border-radius:50%;background:var(--accent);forced-color-adjust:none}
[data-discussion-elsewhere]:not([aria-expanded=true]){position:relative}
[data-discussion-elsewhere]:not([aria-expanded=true])::after{content:"";position:absolute;top:4px;right:4px;width:6px;height:6px;border-radius:50%;background:var(--accent);forced-color-adjust:none;pointer-events:none}
/* While the discussion has the panel, that button opens the discussion's lists: the assistant's own mark waits until it is back. */
[data-assistant-island][data-receiver=discussion] .assistant-side-dot{display:none}
html body.immersive-workbench[data-assistant-max]:has([data-assistant-island][data-receiver=discussion]) [data-assistant-info-toggle]:not([data-discussion-elsewhere])::after{content:none}
html body.immersive-workbench[data-assistant-max]:has([data-assistant-island][data-receiver=discussion]) [data-assistant-info-toggle][data-discussion-elsewhere]::after{background:var(--accent)}
.mw-disc-unread-badge{flex:none;display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:18px;padding:0 5px;border-radius:var(--r-tag,6px);background:var(--accent-soft);color:var(--accent);font-size:var(--type-note-size,12px);font-variant-numeric:tabular-nums;font-weight:600}
/* A step (a topic's name, a reply about to be shared) takes the place of the messages and, on the right, of the box. The bottom's
   box stays in use, so what goes with its next message and what became of the last stay in view there. */
[data-stepping]>:is(.mw-disc-back,.mw-disc-source-bar,[data-im-object-error],.mw-disc-scroll,.mw-disc-latest,.mw-disc-dock-composer,.discussion-display-defaults){display:none}
/* A conclusion is written under the messages, which stay and are ticked where they stand. It takes the place of the box. */
.mw-disc-note-host:empty{display:none}
.mw-disc-note-host{flex:none;max-height:64%;overflow:auto;padding:10px 12px;border-top:1px solid var(--line);background:var(--paper)}
[data-discussion-bottom]>.mw-disc-note-host{border:1px solid var(--line);border-radius:var(--r-card,12px)}
.mw-disc-note{display:flex;flex-direction:column;gap:8px;min-width:0}
.mw-disc-note>textarea{min-height:52px;max-height:140px;resize:none}
.mw-disc-note>.mw-disc-step-head{justify-content:space-between}
.mw-disc-note-foot{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px}
.mw-disc-note-foot>.mw-check-row{display:flex;align-items:center;gap:8px;font-size:var(--type-control-size,13px);cursor:pointer}
.mw-disc-note-foot>.mw-disc-step-acts{margin-left:auto}
:is(.mw-disc-tick,.mw-disc-note-foot>.mw-check-row)>.mw-check{margin:0}
.mw-disc-note-sources{display:flex;flex-direction:column;max-height:96px;overflow:auto}
.mw-disc-note-source{display:flex;align-items:center;gap:4px;flex:none;padding-left:8px;border-left:2px solid var(--line-strong);font-size:var(--type-note-size,12px);color:var(--ink-soft)}
.mw-disc-note-source>button:first-child{flex:1 1 auto}
.mw-disc-tick{display:inline-grid;place-items:center;align-self:center;margin:-2px 0 -2px auto;width:28px;height:28px;cursor:pointer;flex:none}
[data-recording] :is(.mw-disc-msg-acts,.mw-disc-source-bar>button,.mw-disc-conclusion-next>.mw-btn){display:none}
[data-recording]>.mw-disc-dock-composer{border-top:0}
/* What is said beside the messages stays: what is not settled, and why they could not be read with the way to try again. */
[data-recording]>.mw-disc-dock-composer>:not([data-discussion-notices],.mw-disc-dock-foot),[data-recording] .mw-disc-dock-foot>:not([data-discussion-dock-status]),[data-recording] .mw-disc-dock-foot:has(>[data-discussion-dock-status]:empty){display:none}
[data-recording]>.mw-disc-dock-composer:has(>[data-discussion-notices][hidden]):has([data-discussion-dock-status]:empty){display:none}
/* The bottom's box is away: the panel comes down over where it was and the messages get that room. The bar keeps its height. Only while
   the discussion is what the bottom shows: turned to the assistant, that room is the assistant's own box. */
[data-assistant-island][data-receiver=discussion]:has([data-assistant-panel]:not([hidden]) [data-recording]){min-height:56px}
body.immersive-workbench .assistant-panel:has([data-discussion-bottom][data-recording]:not([hidden])){--assistant-foot:0px;max-height:min(62dvh + 104px,664px,var(--assistant-room-y))}
[data-recording] .mw-disc-msg:has(.mw-disc-tick :checked){background:var(--accent-soft)}
[data-assistant-island][data-receiver=discussion]:has([data-assistant-panel]:not([hidden]) [data-recording])>:is([data-assistant-composer],[data-discussion-carried]){display:none}
.mw-disc-conclusion-kind{margin:0;font-size:var(--type-control-size,13px);font-weight:600;color:var(--ink)}
.mw-disc-conclusion-sources{font-size:var(--type-note-size,12px);color:var(--ink-soft)}
.mw-disc-conclusion-sources>summary{width:fit-content;padding:2px 0;cursor:pointer}
.mw-disc-conclusion-sources>.mw-disc-source-line{margin-top:4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mw-disc-conclusion-next{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.mw-disc-conclusion-next[hidden]{display:none}
.mw-disc-conclusion-lead{padding:2px 0;border:0;background:none;color:var(--accent);font:inherit;font-size:var(--type-note-size,12px);text-align:left;cursor:pointer;flex-basis:100%}
.mw-disc-conclusion-lead:hover{text-decoration:underline}
.mw-disc-step{display:flex;flex:1 1 auto;min-height:0;padding:12px}
.mw-disc-step[hidden]{display:none}
.mw-disc-step-form{display:flex;flex:1 1 auto;flex-direction:column;gap:12px;min-width:0;min-height:0}
/* In a low panel these scroll, and what finishes the step stays in reach below them. */
.mw-disc-step-fields{display:flex;flex:0 1 auto;flex-direction:column;gap:12px;min-height:0;overflow:auto;margin:-4px;padding:4px}
.mw-disc-step-fields>*{flex:none}
/* Lower still (a phone turned sideways, or its keyboard up), the whole step scrolls to the field being written in, and at the bottom it
   has the room of the box and of what goes along with the next message, as a conclusion has. */
@media(max-height:560px){
  .mw-disc-step{overflow:auto}.mw-disc-step-form,.mw-disc-step-fields{flex:none;width:100%}.mw-disc-step-fields{width:auto;overflow:visible}
  [data-assistant-island][data-receiver=discussion]:has([data-assistant-panel]:not([hidden]) [data-stepping]){min-height:56px}
  body.immersive-workbench .assistant-panel:has([data-discussion-bottom][data-stepping]:not([hidden])){--assistant-foot:0px;max-height:var(--assistant-room-y)}
  [data-assistant-island][data-receiver=discussion]:has([data-assistant-panel]:not([hidden]) [data-stepping])>:is([data-assistant-composer],[data-discussion-carried]){display:none}
  /* A conclusion takes what it needs of that room, and leaves a line of the messages it is about. With more said around it than fits, all of
     it scrolls, to where the words are written. */
  [data-recording]{overflow:auto}
  [data-recording]>.mw-disc-scroll{min-height:32px}
  [data-recording]>.mw-disc-latest{display:none}
  .mw-disc-note-host{max-height:none;padding-block:6px}
}
/* Turned sideways there is width instead: the words with what finishes them beside them. */
@media(max-height:560px) and (min-width:600px){
  [data-discussion-bottom] .mw-disc-note{display:grid;grid-template-columns:fit-content(40%) minmax(0,1fr) auto;gap:6px 12px;align-items:center}
  [data-discussion-bottom] .mw-disc-note>textarea{grid-area:1/1/2/3}
  [data-discussion-bottom] .mw-disc-note>.mw-disc-step-head{grid-area:1/3;align-self:start}
  [data-discussion-bottom] .mw-disc-note>.mw-disc-conclusion-sources[open]{grid-column:1/-1}
  [data-discussion-bottom] .mw-disc-note>.mw-disc-note-foot{display:contents}
  [data-discussion-bottom] .mw-disc-note-foot>.mw-disc-step-acts{grid-column:3}
  [data-discussion-bottom] .mw-disc-note>.mw-disc-step-status{grid-column:1/-1;order:1}
}
/* A notice passes over the foot of the bottom's panel. What is written there, or finishes it, is there too: then it passes above. So
   does one with a button, which takes the clicks under it, over the box and the steps beside the messages, wherever they are open. */
body.immersive-workbench:has([data-assistant-panel]:not([hidden]) [data-discussion-bottom]:is([data-recording],[data-stepping]):not([hidden])) :is(.toast,.mw-toast--host),
body.immersive-workbench:is(:has([data-assistant-panel]:not([hidden]) [data-discussion-bottom]:not([hidden])),[data-side-open=true]:has([data-side-block=discussion]:not([hidden],[data-folded]))) :is(.toast,.mw-toast--host):has(button){top:calc(var(--desktop-titlebar-height,48px) + 8px);bottom:auto}
.mw-disc-step-head{display:flex;align-items:center;gap:6px;font-size:var(--type-control-size,13px)}
.mw-disc-step-field{display:flex;flex-direction:column;gap:4px;font-size:var(--type-note-size,12px);color:var(--ink-soft)}
.mw-disc-step-field textarea{resize:vertical;min-height:88px}
.mw-disc-step-field>:is(input,textarea){scroll-margin:30px 12px 12px}
.mw-disc-step-preview{max-height:12em;overflow:auto;overflow-wrap:anywhere}
.mw-disc-step-preview>p{margin:2px 0 0;white-space:pre-wrap;color:var(--ink)}
.mw-disc-step-status{margin:0;font-size:var(--type-note-size,12px);color:var(--muted);overflow-wrap:anywhere}
.mw-disc-step-status:empty{display:none}
.mw-disc-step-status.is-error{color:var(--red)}
.mw-disc-step-acts{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:6px}
.mw-disc-step-acts>.mw-disc-step-status{flex:1 0 100%}
.mw-disc-members{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:4px}
.mw-disc-members>li{font-size:var(--type-control-size,13px);color:var(--ink-soft);padding:3px 6px;border-radius:var(--r-tag,6px)}
@media(pointer:coarse){
  :is(.mw-disc-dock,.mw-disc-stream-host,.mw-disc-carried,.mw-disc-side,.mw-disc-object-dialog) :is(.mw-btn,.mw-disc-quote-copy,.mw-disc-reference,.mw-disc-topic-item,.mw-disc-dock-input,.mw-disc-step-field>input,.mw-disc-tick,.mw-disc-conclusion-lead,.mw-disc-conclusion-sources>summary,.mw-disc-note-foot>.mw-check-row,.mw-disc-excerpt-from>button){min-height:44px;min-width:44px}
  .mw-disc-excerpt-from[data-discussion-excerpt]{min-height:44px}
  .mw-disc-excerpts>.mw-disc-excerpt{padding-right:48px}
}
.mw-dialog.mw-disc-object-dialog{width:min(420px,calc(100vw - 32px));padding:12px;border:0;border-radius:var(--r-card,12px);background:var(--paper);color:var(--ink);box-shadow:var(--lift-3)}
.mw-disc-object-dialog-head{display:flex;gap:8px;align-items:center;margin-bottom:8px}
.mw-disc-object-dialog-head>input{flex:1 1 auto;min-width:0}
.mw-disc-object-choices{display:flex;flex-direction:column;gap:4px;max-height:260px;overflow:auto}
.mw-disc-search-error{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 8px;border-radius:var(--r-row,8px);background:var(--surface);color:var(--red);font-size:var(--type-note-size,12px)}
`;
