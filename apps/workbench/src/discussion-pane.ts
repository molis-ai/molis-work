import { renderButton, t as uiText, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";

/** The project's discussion: one conversation, in one place on the right. Behaviour is in `browser/side-tools/discussion/`. */

type Glyph = (name: PluginIconName) => string;

/** What the side block's own title bar does for the discussion: which conversation is open, who is in it, and looking for something. */
export function renderDiscussionTools(glyph: Glyph): string {
  return `<button type="button" class="mw-btn mw-btn--ghost mw-btn--sm mw-disc-now" data-discussion-topics-toggle aria-expanded="false" aria-controls="discussion-drawer"><span data-discussion-title>${uiText("workbench.discussion.main-title")}</span>${glyph("chevron-down")}</button>
    <span id="discussion-unread-elsewhere" hidden>${uiText("workbench.discussion.unread-elsewhere")}</span>
    <button type="button" class="mw-btn mw-btn--ghost mw-btn--sm mw-disc-people-key" data-discussion-people-toggle aria-expanded="false" aria-controls="discussion-people" hidden></button>
    ${renderButton({ variant: "ghost", size: "sm", icon: "search", iconOnly: true, label: uiText.text("workbench.discussion.search-placeholder"), attrs: { "data-discussion-find": "", "aria-expanded": "false", "aria-controls": "discussion-drawer" } })}`;
}

export function renderDiscussionPane(glyph: Glyph): string {
  return `<div class="mw-disc" data-discussion-pane aria-label="${uiText("workbench.side-panel-tab.discussion")}">
    <div class="mw-disc-drawer" id="discussion-drawer" data-discussion-drawer hidden>
      <div class="mw-disc-finding" data-discussion-finding>
        <input class="mw-input" type="search" data-discussion-search placeholder="${uiText("workbench.discussion.search-placeholder")}" aria-label="${uiText("workbench.discussion.search-placeholder")}">
        <div class="mw-disc-search-results" data-discussion-search-results hidden></div>
      </div>
      <div class="mw-disc-choosing" data-discussion-choosing>
        <div class="mw-disc-topic-list" data-discussion-topics role="group" aria-label="${uiText("workbench.discussion.topics-heading")}"></div>
        ${renderButton({ variant: "ghost", size: "sm", icon: "plus", label: uiText.text("workbench.discussion.new-topic"), attrs: { "data-discussion-new-topic": "" } })}
      </div>
    </div>
    <ul class="mw-disc-members" id="discussion-people" data-discussion-members aria-label="${uiText("workbench.discussion.members-heading")}" hidden></ul>
    <section class="mw-disc-decisions" data-discussion-conclusions aria-label="${uiText("workbench.discussion.decisions")}" hidden>
      <ul data-discussion-conclusion-list></ul>
    </section>
    <div class="mw-disc-name-gate" data-discussion-name-gate hidden>
      <p>${uiText("workbench.discussion.name-prompt")}</p>
      <form class="mw-disc-name-form" data-discussion-name-form>
        <input class="mw-input" type="text" placeholder="${uiText("workbench.discussion.name-placeholder")}" aria-label="${uiText("workbench.discussion.name-placeholder")}" required>
        <button type="submit" class="mw-btn mw-btn--secondary mw-btn--sm">${uiText("workbench.discussion.name-save")}</button>
      </form>
    </div>
    ${renderButton({ variant: "ghost", size: "sm", icon: "back", label: uiText.text("workbench.discussion.back-place"), className: "mw-disc-back", attrs: { "data-discussion-back": "", hidden: "" } })}
    <div class="mw-disc-source-bar" data-discussion-source hidden>
      <span class="mw-disc-source-copy" data-discussion-source-copy></span>
      <button type="button" class="mw-btn mw-btn--ghost mw-btn--sm" data-discussion-jump-source data-discussion-act="source">${uiText("workbench.discussion.jump-source")}</button>
    </div>
    <div class="mw-disc-scroll" data-discussion-messages tabindex="-1" aria-busy="true" data-reading="${uiText("workbench.discussion.reading")}" data-scroll="group" data-follow="following" role="log" aria-live="polite" aria-relevant="additions">
      <div class="mw-disc-empty" data-discussion-empty hidden></div>
    </div>
    <div class="mw-disc-step" data-discussion-step hidden></div>
    <button type="button" class="mw-btn mw-btn--secondary mw-btn--sm mw-disc-latest" data-discussion-latest hidden>${uiText("workbench.discussion.back-latest")}</button>
    <div class="mw-disc-note-host" data-discussion-note></div>
    <form class="mw-disc-composer" data-discussion-form>
      <div class="mw-disc-notices" data-discussion-notices role="status" hidden></div>
      <p class="mw-disc-status" data-discussion-status role="status" aria-live="polite"></p>
      <div class="mw-disc-quote-bar" data-discussion-quote hidden>
        <button type="button" class="mw-disc-quote-copy" data-discussion-quote-copy data-discussion-act="draft-quote" title="${uiText("workbench.discussion.view-original")}"></button>
        <button type="button" class="mw-btn mw-btn--ghost mw-btn--sm" data-discussion-quote-clear aria-label="${uiText("workbench.discussion.remove-quote")}">${glyph("x")}</button>
      </div>
      <div class="mw-disc-excerpts" data-discussion-excerpts hidden></div>
      <div class="mw-disc-subjects-bar" data-im-draft-objects hidden></div>
      <div class="mw-disc-write">
        <textarea class="mw-textarea mw-disc-input" rows="1" data-fit data-discussion-input></textarea>
        ${renderButton({ variant: "ghost", size: "sm", icon: "plus", iconOnly: true, label: uiText.text("workbench.discussion.add-object"), attrs: { "data-im-add-object": "" } })}
        ${renderButton({ variant: "primary", size: "sm", icon: "send", iconOnly: true, label: uiText.text("workbench.discussion.send"), type: "submit", attrs: { "data-discussion-send": "" } })}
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

export const DISCUSSION_STYLES = String.raw`
.mw-disc{display:flex;flex-direction:column;height:100%;min-height:0;color:var(--ink)}
.mw-side-block[data-side-block=discussion]>header>.mw-side-block__title{flex:0 1 auto;max-width:55%}
.mw-side-block[data-side-block=discussion]>header>.mw-side-block__tools{flex:1 1 auto;min-width:0;margin-inline-start:0}
.mw-side-block .mw-btn.mw-disc-now{min-width:0;font-size:var(--type-note-size,12px);font-weight:var(--weight-body);gap:4px;margin-inline-end:auto;border-color:transparent;background:none;box-shadow:none;color:var(--ink-soft)}
.mw-side-block .mw-btn.mw-disc-now:is(:hover,[aria-expanded=true]){background:var(--nav-hover)}
.mw-disc-now>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mw-disc-now>svg{flex:none;width:14px;height:14px;transition:rotate var(--dur-hover) var(--ease-out)}
.mw-disc-now[aria-expanded=true]>svg{rotate:180deg}
.mw-disc-people-key{padding-inline:4px}
.mw-disc-people-key>.mw-avatar+.mw-avatar{margin-inline-start:-6px}
.mw-disc-people-key>.mw-avatar{width:22px;height:22px;font-size:11px;box-shadow:0 0 0 2px var(--paper)}
.mw-side-block[data-side-block=discussion]{container:discussion/inline-size}
@container discussion (width < 420px){
  .mw-side-block[data-side-block=discussion]>header{display:grid;grid-template-columns:minmax(0,1fr) auto;grid-template-rows:minmax(42px,auto);gap:0 4px;height:auto;padding:2px 10px 4px}
  .mw-side-block[data-side-block=discussion]>header>.mw-side-block__title{max-width:100%;justify-self:start}
  .mw-side-block[data-side-block=discussion]>header>.mw-side-block__tools{grid-area:2/1/3/-1;margin:0;padding-bottom:2px}
  .mw-side-block .mw-btn.mw-disc-now{flex:0 1 auto;justify-content:flex-start;min-width:0;padding-inline:6px}
}
.mw-disc-drawer{display:flex;flex:none;max-height:50%;overflow:auto;flex-direction:column;gap:8px;margin:2px 12px 8px;padding:8px;border-radius:var(--r-card,12px);background:var(--control-fill);animation:mw-disc-late var(--dur-move) var(--ease-quint)}
.mw-disc-finding,.mw-disc-choosing{display:flex;flex-direction:column;gap:6px}
.mw-disc-choosing>.mw-btn{align-self:flex-start}
.mw-disc-drawer:not([data-for=find])>.mw-disc-finding,.mw-disc-drawer[data-for=find]>.mw-disc-choosing{display:none}
.mw-disc-drawer[hidden]{display:none}
.mw-disc-drawer>*{flex:none}
/* On a phone there is no room beside them: until something is chosen the lists take the place of the messages and the box. */
@media(max-width:760px){.mw-disc-drawer:not([hidden]){flex:1 1 auto;min-height:0;max-height:none}.mw-disc-drawer:not([hidden])~:not(dialog){display:none}}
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
.mw-disc-scroll{overflow-anchor:none;flex:1 1 auto;min-height:0;overflow:auto;padding:0 0 12px;display:flex;flex-direction:column}
.mw-disc-empty{margin:auto 0;padding:24px;text-align:center;color:var(--muted);font-size:var(--type-control-size,13px)}
.mw-disc-empty>strong{display:block;margin-bottom:6px;color:var(--ink);font-size:var(--type-title-size,17px);font-weight:600}
.mw-disc-empty[hidden]{display:none}
/* Said only when it takes a while: what comes at once is not announced by a flicker. */
.mw-disc-waiting,.mw-disc-scroll[aria-busy=true]::before{margin:auto 0;text-align:center;color:var(--muted);font-size:var(--type-note-size,12px);animation:mw-disc-late var(--dur-move) var(--ease-quint) var(--dur-arrive) both}
.mw-disc-scroll[aria-busy=true]::before{content:attr(data-reading)}
@keyframes mw-disc-late{from{opacity:0}}
.mw-disc-msg{flex:none;position:relative;overflow-wrap:anywhere;display:flex;flex-direction:column;gap:4px;margin:0 8px;padding:8px 10px;border-radius:var(--r-row,8px);transition:background-color var(--dur-hover) var(--ease-out)}
.mw-disc-msg+.mw-disc-msg:not([data-same]){margin-top:4px}
.mw-disc-msg:is(:hover,:focus-within){background:var(--nav-hover)}
.mw-disc-msg[data-highlight="true"]{background:var(--accent-soft)}
.mw-disc-msg-head{display:flex;flex-wrap:wrap;align-items:center;gap:2px 6px;min-width:0;min-height:26px}
.mw-disc-msg-head>.mw-avatar{flex:none;width:22px;height:22px;font-size:11px}
.mw-disc-msg:is([data-solo],[data-same])>.mw-disc-msg-head>:is(.mw-avatar,.mw-disc-msg-author){display:none}
.mw-disc-msg-author{flex:1 1 48px;min-width:0;font-size:var(--type-control-size,13px);font-weight:600;color:var(--ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mw-disc-msg-time,.mw-disc-edited,.mw-disc-context{font-size:var(--type-note-size,12px);color:var(--muted);font-variant-numeric:tabular-nums}
.mw-disc-msg-time{white-space:nowrap}
.mw-disc-msg-acts{display:inline-flex;flex:none;margin-inline-start:auto}
.mw-disc-msg-acts>.mw-btn{color:var(--muted)}
.mw-disc-msg-acts>.mw-btn:is(:hover,:focus-visible,[aria-expanded=true]){color:var(--ink)}
.mw-disc-msg-acts>.mw-btn{width:var(--compact-h);height:var(--compact-h);min-height:var(--compact-h)}
@media(hover:hover) and (pointer:fine){
  .mw-disc-msg:not(:hover,:focus-within,:has(.notice-menu)) .mw-disc-msg-acts{opacity:0}
}
.mw-disc-msg[data-minute]:is([data-same],[data-pinned]+.mw-disc-msg):not([data-highlight=true]){
  padding:4px calc(14px + var(--compact-h)) 4px 10px;min-height:calc(8px + var(--compact-h));
  >.mw-disc-msg-head{position:absolute;right:10px;top:4px}
  >.mw-disc-msg-head>:not(.mw-disc-msg-acts),.mw-disc-msg-acts>.mw-btn:not([data-discussion-act=more]){display:none}
}
[data-featured] .mw-disc-msg-acts>.mw-btn:not([data-discussion-act=more]){display:none}
@media(pointer:coarse){.mw-disc-msg-acts>.mw-btn:not([data-discussion-act=more]){display:none}}
@container discussion (width < 268px){.mw-disc-msg{margin-inline:4px;padding-inline:8px}}
.mw-disc-edit{display:flex;flex-direction:column;gap:6px}
.mw-disc-edit>textarea{min-height:52px;max-height:220px;resize:none}
.mw-disc-gone{color:var(--muted);font-size:var(--type-note-size,12px)}
.mw-disc-msg-quote{padding:4px 8px;border-left:2px solid var(--line-strong);color:var(--muted);font-size:var(--type-note-size,12px);background:var(--surface);border-radius:var(--r-tag,6px)}
.mw-disc-reference{display:block;width:100%;border-width:1px;font:inherit;font-size:var(--type-note-size,12px);text-align:left;white-space:pre-wrap;overflow-wrap:anywhere;cursor:pointer;user-select:text;max-height:12em;overflow:auto}
.mw-disc-msg-quote.mw-disc-reference{border-width:0 0 0 2px}
.mw-disc-reference:hover,.mw-disc-quote-copy:not(:disabled):hover{color:var(--accent-strong)}
.mw-disc-quote-copy:disabled{cursor:default}
.mw-disc-back{align-self:flex-start;flex:none;margin:6px 8px 0}
.mw-disc-back[hidden]{display:none}
.mw-disc-msg-body{margin:0;font-size:var(--type-body-size,14px);line-height:1.55;color:var(--ink);white-space:pre-wrap;overflow-wrap:anywhere}
.mw-disc-msg-body--empty{display:none}
.mw-disc-msg-share{font-size:var(--type-note-size,12px);color:var(--ink-soft);padding:6px 8px;border:1px solid var(--line);border-radius:var(--r-tag,6px);background:var(--surface)}
/* A message coming into view gets its place for objects. Without any, that place takes no room and the lines below stay put. */
.mw-disc-msg>[data-im-object-part]:empty{margin-top:-4px}
.mw-disc-unread-line{display:flex;align-items:center;gap:8px;margin:8px 12px 2px;color:var(--accent-strong);font-size:var(--type-note-size,12px);font-weight:550}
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
.mw-disc-excerpt-from>button:hover{color:var(--accent-strong)}
.mw-disc-excerpts{display:flex;max-height:30vh;flex-direction:column;gap:6px;overflow:auto;padding:4px 10px}
.mw-disc-excerpts[hidden]{display:none}
.mw-disc-excerpts>.mw-disc-excerpt{flex:none;padding-right:32px}
.mw-disc-excerpts>.mw-disc-excerpt>p{max-height:4.5em}
.mw-disc-excerpts>.mw-disc-excerpt>button{position:absolute;top:2px;right:2px}
.mw-disc-subjects-bar{display:flex;flex-wrap:wrap;gap:6px;padding:4px 10px;max-height:min(22dvh,136px);overflow:auto}
.mw-disc-subjects-bar[hidden]{display:none}
.mw-disc-chip>span{min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.mw-disc-chip{display:inline-flex;max-width:100%;align-items:center;gap:4px;padding:2px 8px;border-radius:var(--r-tag,6px);background:var(--surface);border:1px solid var(--line);font-size:var(--type-note-size,12px);color:var(--ink-soft)}
/* On a phone what goes along stands in one line, and what was settled makes room while something does. */
@media(max-width:760px){.mw-disc-subjects-bar{flex-wrap:nowrap;overflow:auto hidden}.mw-disc-chip{flex:none;max-width:72%}.mw-disc:has(:is([data-discussion-quote],[data-im-draft-objects],[data-discussion-excerpts]):not([hidden]))>.mw-disc-decisions{display:none}}
.mw-disc-composer{display:flex;flex-direction:column;gap:6px;padding:8px 12px 12px;flex:none}
.mw-disc-write{display:flex;align-items:center;gap:2px;padding:4px 5px 4px 6px;border-radius:16px;background:var(--control-fill);box-shadow:inset 0 0 0 1px var(--line)}
.mw-disc-write:focus-within{outline:var(--focus-stroke);outline-offset:-1px}
.mw-disc-write>.mw-btn{--control-h:var(--compact-h);width:var(--compact-h);height:var(--compact-h);border-radius:50%}
.mw-disc-write>.mw-disc-input{flex:1 1 auto;min-width:0;min-height:34px;max-height:120px;padding:7px 8px;border:0;background:none;box-shadow:none;outline:0;resize:none;font-size:var(--type-body-size,14px);line-height:20px}
@container discussion (width < 200px){
  .mw-disc-people-key>.mw-avatar:not(:first-child){display:none}
  .mw-disc-write{flex-wrap:wrap;justify-content:flex-end;border-radius:14px}
  .mw-disc-write>.mw-disc-input{flex-basis:100%}
}
.mw-disc:has(.mw-disc-input:placeholder-shown):has([data-im-draft-objects][hidden]):has([data-discussion-excerpts][hidden]) [data-discussion-send]{border-color:transparent;background:var(--control-fill);box-shadow:none;color:var(--muted)}
.mw-disc-status,.mw-disc-step-status{margin:0;font-size:var(--type-note-size,12px);color:var(--muted);overflow-wrap:anywhere}
.mw-disc-status:empty,.mw-disc-step-status:empty{display:none}
.mw-disc-status.is-error,.mw-disc-step-status.is-error{color:var(--red)}
.mw-disc-status>.mw-btn{margin-inline-end:8px}
.mw-disc-status[hidden]{display:none}
p.mw-disc-status[data-im-object-error],div.mw-disc-status[data-im-object-error]{padding:6px 12px;display:flex;flex-wrap:wrap;align-items:center;gap:2px 8px}
.mw-disc-search-results{display:flex;flex-direction:column;gap:4px}
.mw-disc-search-results[hidden]{display:none}
.mw-disc-search-results>*{flex-shrink:0}
.mw-disc-topic-item.mw-disc-result{flex-direction:column;align-items:stretch;gap:2px}
.mw-disc-result-text{overflow:hidden;overflow-wrap:anywhere;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3}
.mw-disc-topic-list{display:flex;flex-direction:column;gap:4px}
.mw-disc-topic-item{display:flex;align-items:center;gap:8px;width:100%;padding:7px 9px;border:1px solid transparent;border-radius:var(--r-row,8px);background:none;color:var(--ink);font:inherit;font-size:var(--type-control-size,13px);text-align:left;cursor:pointer;transition:background-color var(--dur-hover) var(--ease-out),border-color var(--dur-hover) var(--ease-out)}
.mw-disc-topic-item:hover{background:var(--nav-hover)}
.mw-disc-topic-item[aria-current="true"]{background:var(--paper);box-shadow:var(--lift-1,var(--shadow));font-weight:500}
.mw-disc-topic-item[data-unread]{font-weight:600}
.mw-disc-topic-name{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mw-disc-unread-dot{flex:none;width:6px;height:6px;border-radius:50%;background:var(--accent);forced-color-adjust:none}
[data-discussion-elsewhere]:not([aria-expanded=true]){position:relative}
[data-discussion-elsewhere]:not([aria-expanded=true])::after{content:"";position:absolute;top:4px;right:4px;width:6px;height:6px;border-radius:50%;background:var(--accent);forced-color-adjust:none;pointer-events:none}
/* A step (a topic's name, a reply about to be shared) takes the place of the messages and of the box. */
[data-stepping]>:is(.mw-disc-back,.mw-disc-source-bar,[data-im-object-error],.mw-disc-scroll,.mw-disc-latest,.mw-disc-composer,.discussion-display-defaults){display:none}
/* A conclusion is written under the messages, which stay and are ticked where they stand. It takes the place of the box. */
.mw-disc-note-host:empty{display:none}
.mw-disc-note-host{flex:none;max-height:64%;overflow:auto;padding:10px 12px;border-top:1px solid var(--line);background:var(--paper)}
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
[data-recording]>.mw-disc-composer{border-top:0}
/* What is said beside the messages stays: what is not settled, and why they could not be read with the way to try again. */
[data-recording]>.mw-disc-composer>:not([data-discussion-notices],[data-discussion-status]){display:none}
[data-recording]>.mw-disc-composer:has(>[data-discussion-notices][hidden]):has([data-discussion-status]:empty){display:none}
[data-recording] .mw-disc-msg:has(.mw-disc-tick :checked){background:var(--accent-soft)}
.mw-disc-conclusion-kind{display:flex;align-items:center;gap:5px;margin:0;font-size:var(--type-note-size,12px);color:var(--ink-soft)}
.mw-disc-conclusion-kind>svg{flex:none;width:14px;height:14px;color:var(--green,var(--muted))}
.mw-disc-conclusion-kind[data-open]{color:var(--amber,var(--accent))}
.mw-disc-conclusion-kind[data-open]>svg{color:inherit}
.mw-disc-conclusion-sources{font-size:var(--type-note-size,12px);color:var(--ink-soft)}
.mw-disc-conclusion-sources>summary{width:fit-content;padding:2px 0;cursor:pointer}
.mw-disc-conclusion-sources>.mw-disc-source-line{margin-top:4px;line-height:1.6}
.mw-disc-conclusion-next{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.mw-disc-conclusion-next[hidden]{display:none}
.mw-disc-conclusion-lead{padding:2px 0;border:0;background:none;color:var(--accent-strong);font:inherit;font-size:var(--type-note-size,12px);text-align:left;cursor:pointer;flex-basis:100%}
.mw-disc-conclusion-lead:hover{text-decoration:underline}
.mw-disc-step{display:flex;flex:1 1 auto;min-height:0;padding:12px}
.mw-disc-step[hidden]{display:none}
.mw-disc-step-form{display:flex;flex:1 1 auto;flex-direction:column;gap:12px;min-width:0;min-height:0}
/* In a low panel these scroll, and what finishes the step stays in reach below them. */
.mw-disc-step-fields{display:flex;flex:0 1 auto;flex-direction:column;gap:12px;min-height:0;overflow:auto;margin:-4px;padding:4px}
.mw-disc-step-fields>*{flex:none}
/* Lower still (a phone turned sideways, or its keyboard up), the whole step scrolls to the field being written in. */
@media(max-height:560px){
  .mw-disc-step{overflow:auto}.mw-disc-step-form,.mw-disc-step-fields{flex:none;width:100%}.mw-disc-step-fields{width:auto;overflow:visible}
  /* Leave room for the source's checkbox, author and first line. Let the form scroll to its footer. */
  [data-recording]{--mw-disc-context: min(92px, 24vh);overflow:auto}
  [data-recording]>.mw-disc-scroll{min-height:var(--mw-disc-context)}
  [data-recording]>.mw-disc-latest{display:none}
  [data-recording]>.mw-disc-note-host{max-height:calc(100% - var(--mw-disc-context));padding-block:4px}
  .mw-disc-note{gap:4px}
  .mw-disc-excerpts{max-height:20dvh}
  .mw-disc-subjects-bar{flex-wrap:nowrap;overflow:auto hidden}
  .mw-disc:has(:is([data-discussion-quote],[data-im-draft-objects],[data-discussion-excerpts]):not([hidden]))>.mw-disc-decisions{display:none}
}
@media(max-height:450px){
  .mw-disc-drawer:not([hidden]){flex:1 1 auto;min-height:0;max-height:none}
  .mw-disc-drawer:not([hidden])~:not(dialog){display:none}
}
/* A notice passes over the foot of the page. One with a button takes the clicks under it: over the box it stands above instead. */
body.immersive-workbench[data-side-open=true]>.app:has([data-side-block=discussion]:not([hidden]))~:is(.toast,.mw-toast--host):has(button){top:calc(var(--desktop-titlebar-height,48px) + 8px);bottom:auto}
.mw-disc-step-head{display:flex;align-items:center;gap:6px;font-size:var(--type-control-size,13px)}
.mw-disc-step-field{display:flex;flex-direction:column;gap:4px;font-size:var(--type-note-size,12px);color:var(--ink-soft)}
.mw-disc-step-field textarea{resize:vertical;min-height:88px}
.mw-disc-step-field>:is(input,textarea){scroll-margin:30px 12px 12px}
.mw-disc-step-preview{max-height:12em;overflow:auto;overflow-wrap:anywhere}
.mw-disc-step-preview>p{margin:2px 0 0;white-space:pre-wrap;color:var(--ink)}
.mw-disc-step-acts{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:6px}
.mw-disc-step-acts>.mw-disc-step-status{flex:1 0 100%}
.mw-disc-members{list-style:none;margin:2px 12px 8px;padding:8px;display:flex;flex-direction:column;gap:2px;max-height:40%;overflow:auto;flex:none;border-radius:var(--r-card,12px);background:var(--control-fill);animation:mw-disc-late var(--dur-move) var(--ease-quint)}
.mw-disc-members[hidden]{display:none}
.mw-disc-members>li{display:flex;align-items:center;gap:8px;min-width:0;padding:5px 6px;font-size:var(--type-control-size,13px);color:var(--ink)}
.mw-disc-members>li>.mw-avatar{width:24px;height:24px;font-size:11px}
/* What is not settled yet, then what is, above the talk it came from. */
.mw-disc-decisions{
  flex:none;max-height:40%;overflow:auto;margin:2px 12px 6px;border-radius:12px;background:var(--control-fill);overflow-wrap:anywhere;
  &:has([data-featured]){background:color-mix(in srgb,var(--green) 8%,var(--paper))}
  &:has([data-featured][data-open]){background:var(--amber-soft)}
  >ul{list-style:none;margin:0;padding:4px}
}
.mw-disc-decisions[hidden],:is([data-recording],[data-stepping])>.mw-disc-decisions,.mw-disc:has(>:is(.mw-disc-drawer,.mw-disc-back):not([hidden]),[data-pinned] details[open])>.mw-disc-decisions{display:none}
/* Keep a measurable anchor in chronological order. Reveal the original for a jump or when the pin gives way. */
.mw-disc:not([data-recording]):not(:has(:is(.mw-disc-drawer,.mw-disc-back,.mw-disc-quote-bar,.mw-disc-subjects-bar,.mw-disc-excerpts):not([hidden]))) .mw-disc-msg[data-pinned]:not([data-highlight=true],:focus-within,:has(details[open])){height:0;min-height:0;padding:0;margin:0;overflow:hidden;visibility:hidden}
.mw-disc-decision{
  &[data-open]>button>svg,.mw-disc-decision-open{color:var(--amber)}
  &:has(>[aria-expanded=true]){border-radius:9px;background:var(--paper)}
  >button[aria-expanded]{
    display:flex;align-items:center;gap:8px;width:100%;min-height:34px;padding:6px 8px;border:0;border-radius:8px;background:none;color:inherit;font:inherit;text-align:start;cursor:pointer;
    &:hover{background:var(--nav-hover)}
    >svg{flex:none;width:15px;height:15px;color:var(--green)}
    >span:first-of-type{flex:1;min-width:0;white-space:pre-wrap}
  }
  &:not([data-featured])>button[aria-expanded=false]>span:first-of-type{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  &[data-featured]{
    padding:4px 8px;
    &:not([data-open]) .mw-disc-conclusion-kind{color:var(--green);font-weight:600}
    >button[aria-expanded]{padding:5px 0;align-items:flex-start;font:var(--weight-control) 16px/1.6 var(--font);text-wrap:balance}
    [data-decisions-more]{margin-inline-start:auto;background:none;box-shadow:none;border-color:transparent;font-size:12px;color:var(--muted)}
    [data-decisions-more]+.mw-disc-msg-acts{margin-inline-start:0}
    >.mw-btn{margin-inline-start:-8px;font-size:12px;color:var(--ink-soft);border-color:transparent;background:none;box-shadow:none;&:hover{background:var(--nav-hover)}}
    >.mw-disc-decision-more{padding:4px 0}
  }
}
.mw-disc-decision-more{display:flex;flex-direction:column;gap:6px;padding:2px 8px 8px 31px;>.mw-disc-step-acts{justify-content:flex-start}}
@media(pointer:coarse){
  :is(.mw-disc,.mw-disc-object-dialog) :is(.mw-btn,.mw-disc-quote-copy,.mw-disc-reference,.mw-disc-topic-item,.mw-disc-input,.mw-disc-step-field>input,.mw-disc-tick,.mw-disc-conclusion-lead,.mw-disc-conclusion-sources>summary,.mw-disc-note-foot>.mw-check-row,.mw-disc-excerpt-from>button){min-height:44px;min-width:44px}
  .mw-disc-excerpt-from[data-discussion-excerpt]{min-height:44px}
  .mw-disc-excerpts>.mw-disc-excerpt{padding-right:48px}
  .mw-disc-write{align-items:center}
  .mw-disc-write>.mw-btn{width:44px;height:44px}
}
.mw-dialog.mw-disc-object-dialog{width:min(420px,calc(100vw - 32px));padding:12px;border:0;border-radius:var(--r-card,12px);background:var(--paper);color:var(--ink);box-shadow:var(--lift-3)}
.mw-disc-object-dialog-head{display:flex;gap:8px;align-items:center;margin-bottom:8px}
.mw-disc-object-dialog-head>input{flex:1 1 auto;min-width:0}
.mw-disc-object-choices{display:flex;flex-direction:column;gap:4px;max-height:260px;overflow:auto}
.mw-disc-search-error{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 8px;border-radius:var(--r-row,8px);background:var(--surface);color:var(--red);font-size:var(--type-note-size,12px)}
`;
