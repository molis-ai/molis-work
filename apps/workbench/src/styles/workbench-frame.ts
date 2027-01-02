import { PAGE_COLUMN } from "./page-column.js";

/**
 * The workbench's frame in the page (decisions 101, 104 and 110; docs/design/whole-product): where the parts of the design system's
 * frame (packages/design-system/src/styles/chrome-layout.ts) stand, and the page between them.
 *
 * The window is one ground without an edge, in both themes: the page, the directory, the tabs and the bar stand on it, and none of
 * them has a line, a shadow or a tone of its own. What reaches the bar goes out over the same short stretch everywhere, so a split
 * and the directory read as one fade across the window, and nothing a plugin draws has to know. Two pages side by side or one under
 * the other are parted by space and one short line, the handle between them. Only the right column's blocks have a hairline round
 * them and a shadow: they float over the ground and the work gives way.
 *
 * These rules come after every other sheet of the shell (page-assets.ts) and are the last word on where its parts stand.
 */
const PAGE = "html body.immersive-workbench:not(.arrival-page)";
const NATIVE_PAGE = 'html[data-native-desktop="true"] body.immersive-workbench:not(.arrival-page)';
const TOP = /* @__PURE__ */ (() => `${PAGE} .workbench-header.immersive-titlebar`)();
const BAR = "html body.immersive-workbench .workbench-bar[data-work-bar]";
const STAGE = /* @__PURE__ */ (() => `${PAGE} .immersive-workspace[data-workspace]>.immersive-plugin-stage`)();
const SETTINGS = /* @__PURE__ */ (() => `${STAGE} .settings-stage>.settings-content`)();
const READING = /* @__PURE__ */ (() => `${STAGE} :is(.sessions-axis,.plugin-market-body,.materials-stage-head,.materials-stage>.side-materials-tools,.materials-stage-body,.immersive-artifact-surface[data-expanded="false"]>.plugin-stage-list)`)();
const PANE = /* @__PURE__ */ (() => `${STAGE} .tab-workspace[data-split] .tab-workspace-panes>.tab-pane`)();
// When a split collapses, the one visible pane touches all three titlebar edges, whatever its saved position.
const EXPANDED = ".tab-workspace-panes[data-focused-only]>.is-focused";
/** What carries a page: a pane's body, or the cover over the panes. */
const SHEET_BODY = ":is(.tab-pane-body,.tab-workspace-exclusive)";
const FOOT = ":is(.tab-pane[data-at-foot]>.tab-pane-body,.tab-workspace-exclusive)";
/** What meets the bar goes out over its last stretch, the same everywhere: a page's words and the directory's. A phone, short of height, keeps it to 12px. */
const FADE = "linear-gradient(#000 calc(100% - var(--out)),rgb(0 0 0/.95) calc(100% - var(--out)*.8),rgb(0 0 0/.8) calc(100% - var(--out)*.6),rgb(0 0 0/.5) calc(100% - var(--out)*.4),rgb(0 0 0/.18) calc(100% - var(--out)*.2),transparent)";
const HOVER = "var(--dur-hover) var(--ease-quint)";
const ELLIPSIS = "overflow:hidden;text-overflow:ellipsis;white-space:nowrap";
const PHONE = "(max-width:760px)";

const SHEET_0 = /* @__PURE__ */ (() => `
${PAGE}{--frame-gap:8px;--desktop-titlebar-height:var(--window-titlebar-height);--strip-tab-h:33px;--bar-h:88px;--foot:var(--bar-h);--dock-h:var(--bar-h);--side-top:calc((var(--desktop-titlebar-height) - var(--strip-tab-h))/2);--strip-safe:14px;--strip-keys:105px;--stage-start:0px;--stage-end:0px;--side-bottom:var(--bar-h);--tab-strip-h:0px;--out:40px;--page:var(--paper);background:var(--page)}
@media ${PHONE}{${PAGE}{--out:12px;--bar-h:124px;--foot:var(--dock-h);--side-sheet-h:min(52dvh,max(calc((100dvh - 172px)*.5),calc(100dvh - 332px)));--side-top:auto}}

${NATIVE_PAGE}{--strip-safe:var(--desktop-window-safe-inline-start,88px)}
html body[data-side-open=true].immersive-workbench:not(.arrival-page){--stage-end:calc(var(--side-panel-width,320px) + var(--frame-gap)*2)}
${PAGE} [data-directory="open"]{--stage-start:var(--tree-width,228px)}
${PAGE} .immersive-workspace[data-workspace]{position:relative;display:grid;grid-template-columns:auto minmax(0,1fr);grid-template-rows:var(--desktop-titlebar-height) minmax(0,1fr);width:100%;height:100dvh;overflow:hidden;background:var(--page)}
${TOP}{grid-column:1/-1;grid-row:1;position:relative;z-index:30;display:flex;align-items:center;gap:0;width:auto;height:auto;min-width:0;padding:0 14px 0 var(--strip-safe);border:0;background:none;box-shadow:none}
${STAGE}{grid-column:2;grid-row:2;position:relative;min-width:0;min-height:0;margin:0 var(--stage-end) 0 0;border:0;border-radius:0;background:none;box-shadow:none;overflow:visible}

/* The top strip: the directory's switch and the way back, the tabs, ＋, and the split at the far end. */
${TOP}{
  & .titlebar-start,& .workspace-history{display:flex;align-items:center;gap:0;flex:none;padding:0}
  & .workspace-history{margin:0 8px 0 4px}
  & :is(.titlebar-start,.titlebar-layout) .mw-btn{width:31px;min-width:31px;border-radius:9px;color:var(--muted)}
  & :is(.titlebar-start,.titlebar-layout) .mw-btn:is(:hover,[aria-expanded="true"]):not(:disabled){background:var(--nav-hover);color:var(--ink)}
  & :is(.titlebar-start,.titlebar-layout) .mw-btn:disabled{opacity:.8}
  & .titlebar-start .mw-btn>svg,& .titlebar-layout .mw-btn>svg{width:16px;height:16px}
  &>.desktop-titlebar-drag{flex:1 1 0;align-self:stretch;width:auto;min-width:8px}
  &:has(>.tab-strip:not([hidden]))>.desktop-titlebar-drag{flex:0 0 8px}
  &>.titlebar-layout{flex:none;display:flex}
  &>.tab-strip{flex:1 1 0;align-self:stretch}
}
/* A tab is quiet words; the current one, in the pane that has the focus, is a small soft pill. */
${PAGE} .tab-strip{
  box-sizing:border-box;min-width:0;height:auto;min-height:0;padding:0;gap:2px;overflow:visible;background:none;border:0;
  &>.tab-scroll{flex:0 1 auto;align-self:stretch;align-items:center;box-sizing:border-box;width:auto;height:auto;min-width:0;gap:3px;padding:0 2px}
  & :is(.tab-group,.tab-group>.tab-group-pages){align-self:stretch;align-items:center;height:auto;min-height:0;padding:0;gap:3px;border-radius:0;background:none;box-shadow:none}
  & .tab-item{height:var(--strip-tab-h);padding:0 11px;border-radius:9px;background:none;box-shadow:none;color:var(--muted);font-size:13px}
  & .tab-item:hover{background:none;color:var(--ink)}
  & .tab-item .tab-item-icon{width:15px;height:15px;color:currentColor}
  & .tab-item .tab-item-trigger{gap:7px}
  & .tab-home{flex:none}
  & .tab-item[data-ear]{background:var(--nav-active);box-shadow:none;color:var(--ink);font-weight:560}
  & .tab-item[data-ear]::after{display:none}
  &[data-unfocused] .tab-item[data-ear]{background:none;box-shadow:none;font-weight:500}
  & .tab-item .tab-item-close{width:17px;height:17px;margin-right:-5px;border-radius:5px}
  & .tab-add-button{flex:none;width:31px;height:31px;border-radius:9px;color:var(--muted)}
  & .tab-add-button:is(:hover,[aria-expanded="true"]){background:var(--nav-hover);color:var(--ink)}
  /* A cover (settings, the market) is a tab after the others, with its whole name and its close (POLISH-06). */
  &>.tab-view-chip.is-exclusive{flex:none;display:inline-flex;align-items:center;gap:7px;height:33px;padding:0 6px 0 11px;border-radius:9px;background:var(--nav-active);color:var(--ink);font-size:13px;font-weight:560;cursor:default}
  &>.tab-view-chip.is-exclusive>svg{width:15px;height:15px}
  &>.tab-view-chip .tab-view-chip-close{display:grid;place-items:center;width:20px;height:20px;padding:0;border:0;border-radius:6px;background:none;color:var(--muted);cursor:pointer}
  &>.tab-view-chip .tab-view-chip-close:hover{background:var(--nav-active);color:var(--ink)}
  &>.tab-view-chip .tab-view-chip-close svg{width:12px;height:12px}
  &>.tab-strip-spacer{flex:1 1 0;align-self:stretch;min-width:0}
}

/* The window is one ground without an edge: a page, the directory and the bar stand on it and nothing is drawn round them. Only a
   block of the right column floats over it. */
${STAGE} {
  & :is(.tab-workspace,.tab-workspace-panes,.tab-pane){background:none;box-shadow:none;border:0;border-radius:0;overflow:visible}
  & ${SHEET_BODY}{position:relative;isolation:isolate;overflow:visible;border-radius:0;background:var(--paper)}
  & .tab-workspace[data-exclusive]>.tab-workspace-exclusive{position:absolute;inset:0}
  /* The return control can wrap a kept question onto another line. Keep the settings' scroll edge
     above the measured dock so the last action is reachable without clearing the question. */
  & .tab-workspace:is([data-exclusive="settings"],[data-exclusive="project-settings"])>.tab-workspace-exclusive{--foot:var(--dock-h)}
}
${STAGE} ${SHEET_BODY}>*{border-radius:0;background:none;mask-image:${FADE}}
${SETTINGS}{background:none}
${STAGE} ${FOOT}>*{bottom:var(--foot);block-size:auto}
${STAGE} ${SHEET_BODY}${SHEET_BODY}>[data-page-dialog]{mask-image:none}
/* Split: space parts two pages, and one short line half way along it, which is also what one takes hold of. The strips at the top stand
   in the top strip itself, each over its own page and clear of the keys at the two ends; what they leave empty still drags the window. */
${STAGE} {
  &[data-split]{z-index:31;pointer-events:none}
  & .tab-workspace[data-split]:not([data-exclusive]) .tab-workspace-panes{margin-top:calc(var(--desktop-titlebar-height)*-1)}
  & .tab-workspace[data-split] :is(.tab-pane-body,.tab-sash,.tab-strip>*,.tab-scroll>*){pointer-events:auto}
  & .tab-workspace[data-split] :is(.tab-strip,.tab-scroll,.tab-group,.tab-group-pages){pointer-events:none}
  & .tab-workspace[data-split] .tab-item{pointer-events:auto}
}
${PANE}>.tab-strip{flex:none;height:46px;margin:0;padding:0 10px}
${PANE}:is([data-at-top],${EXPANDED})>.tab-strip{height:var(--desktop-titlebar-height);padding:0}
/* A tab's icon stands over the first words of its own page: 12px in, its own padding, and the scroller's 2px. */
${PANE}[data-at-top]:not([data-at-start],${EXPANDED})>.tab-strip{padding-inline-start:10px}
${PANE}:is([data-at-top][data-at-start],${EXPANDED})>.tab-strip{padding-inline-start:max(10px,calc(var(--strip-safe) + var(--strip-keys) - var(--stage-start)))}
${PANE}:is([data-at-top][data-at-end],${EXPANDED})>.tab-strip{padding-inline-end:var(--strip-layout,53px)}
${STAGE} {
  & .tab-workspace[data-split] .tab-sash::before{content:"";position:absolute;inset:calc(50% - 28px) calc(50% - .5px);width:auto;height:auto;border:0;border-radius:0;background:var(--line);opacity:1;transform:none}
  & .tab-workspace[data-split] .tab-split[data-direction="column"]>.tab-sash::before{inset:calc(50% - .5px) calc(50% - 28px)}
  & .tab-workspace[data-split] .tab-workspace-panes>.tab-split[data-direction="row"][data-at-foot]>.tab-sash{height:calc(100% - var(--foot))}
  & .tab-workspace[data-split] .tab-sash-handle{width:3px;height:56px;border-radius:2px;background:var(--line-strong);box-shadow:none;opacity:0}
  & .tab-workspace[data-split] .tab-split[data-direction="column"]>.tab-sash>.tab-sash-handle{width:56px;height:3px}
  & .tab-workspace[data-split] .tab-sash-handle>svg{display:none}
  & .tab-workspace[data-split] .tab-sash:is(:hover,:focus-visible,.is-dragging)>.tab-sash-handle{opacity:1}
  & .tab-workspace[data-split] .tab-sash.is-dragging>.tab-sash-handle{background:var(--accent)}
}
.tab-menu-hint{margin:0;padding:6px 12px 8px;color:var(--muted);font-size:12px}

/* The directory: words on the same ground as the page beside it, with nothing between the two; it goes out at the bar as the page does. */
${PAGE} .workbench-directory{grid-column:1;grid-row:2;z-index:5;display:none;flex-direction:column;box-sizing:border-box;width:var(--tree-width,228px);min-width:0;min-height:0;margin-bottom:var(--foot);background:none}
${PAGE} .workbench-directory>*{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;mask-image:${FADE}}
${PAGE} .workbench-directory>.assistant-directory{padding-bottom:var(--out)}
@media not (forced-colors:active){${PAGE} .workbench-directory>*{scrollbar-width:none}}
${PAGE} .workbench-directory>[hidden]{display:none}
${PAGE} [data-directory="open"]>.workbench-directory{display:flex}
${PAGE} .tree-resizer{grid-column:1;grid-row:2;justify-self:end;display:none;width:10px;margin:0 -5px var(--foot) 0;z-index:6;background:none;cursor:col-resize}
${PAGE} [data-directory="open"]>.tree-resizer{display:block}
${PAGE} .tree-resizer::after{content:"";position:absolute;top:calc(50% - 14px);left:4px;width:3px;height:28px;border-radius:4px;background:var(--line-strong);opacity:0;transition:opacity ${HOVER}}
${PAGE} .tree-resizer:is(:hover,:focus-visible,.is-dragging)::after{opacity:1}
/* A single page and the input share the window axis. Real splits own their column. */
${PAGE}{--work-line-width:min(680px,100vw - var(--work-line-sides,432px))}
${STAGE} ${SHEET_BODY}{
  --mw-page-center:calc(50vw - var(--stage-start));--mw-page-width:var(--work-line-width);--mw-page-gap:12px;
  ${PAGE_COLUMN}
  @media ${PHONE}{--mw-page-center:50%;--mw-page-width:100%;--mw-page-gap:calc(var(--phone-input-inset) - var(--phone-sheet-inset))}
}
${STAGE}:is(body[data-assistant-paired] *) ${SHEET_BODY},
${STAGE} .tab-workspace[data-split] .tab-workspace-panes:not([data-focused-only]) .tab-pane-body{
  --mw-page-center:50%;--mw-page-width:680px;
}
${SETTINGS},${READING}{
  padding-inline:var(--mw-page-insets);
  /* Leave the market's second column room on the right. */
  @media (min-width:761px){
    &.plugin-market-body{padding-inline-end:max(var(--frame-gap),var(--mw-page-end) + var(--mw-page-width) - 960px)}
  }
}
${SETTINGS}:has(>:is(.kit-settings,.prompt-settings,.capabilities-system-editor,.capability-library):not([hidden])){--mw-page-width:1100px;${PAGE_COLUMN}}
${SETTINGS}>.capabilities-system-editor[data-expanded="false"]{max-width:var(--mw-page-width);min-height:100%}
${STAGE} .materials-stage-body{max-width:none}
/* Settings have their own list in the same place, in the same quiet words. */
${PAGE} .settings-directory{display:flex;flex-direction:column;box-sizing:border-box;padding:8px 12px 24px 26px;font-size:13px}
/* The list is as long as its rows and the column scrolls it: the panel's own clip would cut the last rows off a short window. */
${PAGE} .settings-directory>.desktop-directory-panel{flex:none;overflow:visible}
`)();
const SHEET_1 = /* @__PURE__ */ (() => `${PAGE} .settings-directory .settings-scope-switch{margin:0 0 8px -8px;width:calc(100% + 8px)}
${PAGE} .settings-directory .settings-nav-filter{margin-left:-8px;padding:0 0 6px}
${PAGE} .settings-directory .settings-directory-nav{display:flex;flex-direction:column;align-items:flex-start;gap:0;padding:0;margin:0;overflow:visible}
${PAGE} .settings-directory .settings-directory-group{margin:0;padding:14px 0 0;color:var(--ink);font-size:13px;font-weight:var(--weight-title,600);line-height:28px;letter-spacing:0;text-transform:none}
${PAGE} .settings-directory .mw-dir-row{position:relative;overflow:visible;display:inline-flex;align-items:center;width:auto;max-width:100%;height:auto;min-height:26px;margin:0;padding:3px 0;border:0;border-radius:5px;background:none;box-shadow:none;color:var(--muted);transition:color ${HOVER}}
${PAGE} .settings-directory .mw-dir-row__copy strong{white-space:normal;line-height:1.35}
${PAGE} .settings-directory .settings-directory-group~.mw-dir-row{margin-inline-start:12px;max-width:calc(100% - 12px)}
${PAGE} .settings-directory .mw-dir-row[hidden]{display:none}
${PAGE} .settings-directory .mw-dir-row *{color:inherit;font-weight:inherit}
${PAGE} .settings-directory .mw-dir-row:is(:hover,:focus-visible,[aria-current],.is-selected){background:none;color:var(--ink)}
${PAGE} .settings-directory .mw-dir-row:is([aria-current],.is-selected){font-weight:var(--weight-control,500)}
${PAGE} .settings-directory .mw-dir-row:is([aria-current],.is-selected)::before{content:"";position:absolute;inset-inline-start:-12px;top:50%;width:5px;height:5px;margin-top:-2.5px;border-radius:50%;background:var(--accent)}
/* Only the first draw of the project list cascades. Later arrivals keep their place. */
${PAGE} [data-directory="over"]>.workbench-directory{display:flex}
@media (prefers-reduced-motion:no-preference){
  ${PAGE} [data-directory="over"]>[data-directory-pane] [data-directory-list]:not([data-redrawn]) :is(button,p,a){
    animation:directory-line var(--dur-move) var(--ease-quint) backwards;
    animation-delay:calc(var(--dur-stagger) * (1 + min(var(--n,0),12) / 4))
  }
  @keyframes directory-line{from{opacity:0;filter:blur(4px);transform:translateY(4px)}}
}

/* The right column is the one thing that floats: one view from the top of the tabs to the bar, a tone up in the dark. What scrolls
   in a card goes out over the padding at its foot; a writing field or a plugin's own view keeps its foot whole. */
@media (min-width:761px){
  /* Keep the skin's first shadow (the hairline) inside the edge shared with the tabs. */
  ${PAGE}:not([data-assistant-max]) .mw-side-column>.mw-side-block{
    box-shadow:inset var(--sheet-shadow);
    /* Full-bleed views can paint their own background over the inset edge. */
    &[data-flush]>.mw-side-block__body{margin:0 1px 1px;border-end-start-radius:inherit;border-end-end-radius:inherit}
    @media (pointer:fine){
      &>header{height:auto;min-height:var(--strip-tab-h);margin-bottom:var(--frame-gap)}
    }
  }
  /* The maximized assistant keeps its own keys at the end of the strip, so a card opened over it starts under them. */
  html body.immersive-workbench[data-assistant-max]:not(.arrival-page){--side-top:var(--desktop-titlebar-height)}
  html body[data-side-open=true].immersive-workbench:not(.arrival-page,[data-assistant-max]) .workbench-header.immersive-titlebar{margin-right:calc(var(--stage-end) - var(--frame-gap))}
  ${PAGE} .mw-side-column>.mw-side-block>.mw-side-block__body:not(:has(textarea,[contenteditable],iframe)){mask-image:linear-gradient(#000 calc(100% - 20px),transparent)}
}
/* The soft fills go up with the card, or they would be lost on it in the dark. */
${PAGE} .mw-side-column>.mw-side-block{--paper:var(--popover);--rail:color-mix(in srgb,var(--ink) 5%,var(--popover));--wash:var(--rail)}
/* The bottom bar stands on the same ground as the sheet's foot; only its parts take a press. */
${BAR}{position:fixed;z-index:40;inset:auto 0 0;display:block;width:auto;height:auto;min-height:0;margin:0;padding:0;border:0;background:none;box-shadow:none;pointer-events:none}
${BAR} :is(.mw-bar-circles,.mw-bar-tools,.work-line-slot,.bar-panel){pointer-events:auto}
${BAR} .work-line-row{display:grid;grid-template-columns:minmax(0,1fr) var(--work-line-width) minmax(0,1fr);align-items:end;gap:0;min-height:0;padding:12px 0 20px}
${BAR} .mw-bar-circles{grid-column:1;grid-row:1;justify-self:end;margin:0 13px var(--capsule-pad) 10px}
/* What waits to be published stands before the others, so none of them moves when it comes or goes. */
${BAR} [data-bar-menu="publish"]{order:-1;animation:publish-circle var(--dur-move) var(--ease-quint)}
@keyframes publish-circle{from{opacity:0;transform:scale(.6)}}
@media (prefers-reduced-motion:reduce){${BAR} [data-bar-menu="publish"]{animation:none}}
/* A newer version of something published here waits to be looked at, behind the closed directory. */
${PAGE} .immersive-workspace[data-directory="closed"] [data-directory-toggle][data-news]::after{content:"";position:absolute;top:3px;right:3px;width:7px;height:7px;border-radius:50%;background:var(--accent);box-shadow:0 0 0 2px var(--page)}
${PAGE} [data-directory-toggle]{position:relative}
${BAR} .mw-bar-tools{grid-column:3;grid-row:1;box-sizing:border-box;justify-content:flex-end;width:100%;min-width:0;padding:0 var(--frame-gap) var(--capsule-pad) 10px}
.side-tools-menu{position:fixed;inset:auto;margin:0}
.side-tools-menu [aria-checked="true"]{background:var(--nav-active)}
/* The one input: the circle that says how things stand at its start, the words, what to bring, send. */
${BAR} .work-line-slot{grid-column:2;grid-row:1;position:relative;min-width:0;display:flex;align-items:end;container:work-input / inline-size}
${BAR} .work-line-input{position:relative;flex:1;min-width:0}
${BAR} .work-line-paper{position:absolute;inset:0;z-index:-1;border-radius:inherit;transform-origin:right center;pointer-events:none}
/* Both controls share the original grid track. The send key stays put as the left edge of the input moves. */
${BAR} .mw-return-bar{
  flex:none;margin:0 10px 8px 0;
  & .mw-return-bar__actions{transition:opacity ${HOVER},translate var(--dur-move) var(--ease-quint),clip-path var(--dur-move) var(--ease-quint);clip-path:inset(0 round 24px)}
  & [data-return-bar-back] svg{transition:translate ${HOVER}}
  & [data-return-bar-back]:hover svg{translate:-2px}
  &[inert]{position:absolute;left:0;bottom:0;visibility:hidden;pointer-events:none}
  &[inert] .mw-return-bar__paper{transform:scaleX(0)}
  &[inert] .mw-return-bar__actions{opacity:0;translate:-8px;clip-path:inset(0 100% 0 0 round 24px)}
}
@container work-input (max-width:520px){
  ${BAR} .mw-return-bar [data-return-bar-back]{padding-inline:10px 8px;gap:4px}
  ${BAR} .mw-return-bar [data-slot=button-label]{display:none}
}
@container work-input (366px <= width <= 520px){
  ${BAR} .mw-return-bar [data-return-bar-back]::after{content:attr(data-return-short)}
}
@container work-input (max-width:420px){
  ${BAR} .mw-return-bar{margin-right:6px}
}
@container work-input (width < 366px){
  ${BAR} .mw-return-bar [data-return-bar-back]{width:44px;padding:0}
}
/* Keep the full row of touch targets even when the split send leaves no room for the words. */
@container work-input (width < 345px){
  ${BAR} .mw-return-bar{margin-bottom:6px}
  ${BAR} .mw-return-bar__actions{flex-direction:column}
  ${BAR} .mw-return-bar__actions > .mw-btn{border-radius:22px}
  ${BAR} .mw-return-bar [data-return-bar-stay]{padding:0}
  ${BAR} .mw-return-bar [data-return-bar-stay]::before{left:15px;top:0;width:14px;height:1px}
}
@container mw-composer (width < 298px){
  ${BAR} .mw-return-bar:not([inert]) + .work-line-input .assistant-composer .mw-composer__box:not(:has(.mw-composer__to)){
    > .mw-composer__text{grid-area:5 / 1 / 6 / -1;padding:0 8px}
    &:has(.mw-composer__more) > .mw-composer__text{grid-column-end:-2}
    .mw-composer__more{grid-area:5 / -2;justify-self:end}
  }
}
@media (max-width:600px),(pointer:coarse){${BAR} .mw-return-bar{margin-bottom:6px}}
@media (prefers-reduced-motion:reduce){${BAR} .mw-return-bar [data-return-bar-back]:hover svg{translate:none}}
/* With no anchor positioning, keep the conversation key beside the state circle. A fixed offset
   from the right would put it on top of Stop when the delivery menu appears. */
${BAR} [data-assistant-island]{--capsule-state:calc(2 * var(--capsule-h) + var(--capsule-gap));--capsule-key:var(--capsule-h)}
${BAR} .work-keys{position:absolute;z-index:2;left:calc(var(--capsule-pad) + var(--capsule-h) + var(--capsule-gap));bottom:var(--capsule-pad);height:var(--capsule-h)}
@supports (anchor-name:--x){
  ${BAR} [data-assistant-island]{--capsule-state:var(--capsule-h);--capsule-before-add:calc(var(--capsule-key) + 2 * var(--capsule-gap))}
  ${BAR} .work-keys{position-anchor:--composer-add;left:auto;right:calc(anchor(left) + var(--capsule-gap))}
  ${BAR} [data-assistant-island]:has([data-composer-tools-in-add]){--capsule-before-add:calc(var(--capsule-key) + 1px)}
  ${BAR} .work-line-slot:has([data-composer-tools-in-add]) .work-keys{right:calc(anchor(left) + 1px)}
}
${BAR} .work-expand>svg{transition:rotate var(--dur-move) var(--ease-quint)}
${BAR} .work-expand[aria-expanded="true"]>svg{rotate:180deg}
/* Keep the last state legible during a refresh. Its name and list say when it was checked. */
${BAR} [data-checking] .mw-capsule__state>svg{opacity:.85}
/* What the circle is about: one flat list, with one thing in it open (docs/design/whole-product, 121-2). */
/* Over the open conversation too: the circle is in reach there as well. */
${BAR} .work-pop{position:absolute;z-index:55;left:0;bottom:calc(100% + 10px);display:flex;flex-direction:column;gap:2px;box-sizing:border-box;width:min(480px,100%);max-height:min(560px,calc(100dvh - var(--bar-h) - 72px));padding:8px;overscroll-behavior:contain;overflow:auto;border-radius:16px;background:var(--popover);box-shadow:var(--lift-3);pointer-events:auto;transform-origin:bottom left}
${BAR} .work-pop[hidden]{display:none}
${BAR} .work-pop .work-stack[hidden]{display:none}
.work-pop-all{display:flex;align-items:center;gap:6px;min-height:30px;margin-top:6px;padding:0 10px;border:0;border-radius:8px;background:none;color:var(--muted);font:inherit;font-size:12px;cursor:pointer}
.work-pop-all[aria-expanded=true]>svg{rotate:90deg}
.work-pop-all:hover{background:var(--nav-hover);color:var(--ink)}
.work-pop-all>svg{width:12px;height:12px}
.work-pop :is(.work-own,.work-stack,.work-pop-group)>h3{display:flex;align-items:baseline;gap:6px;margin:10px 10px 2px;color:var(--muted);font-size:12px;font-weight:500}
.work-pop h3>small,.work-pop-all>small{font-size:11px;font-variant-numeric:tabular-nums}
/* In a conversation its own line comes first, and what is elsewhere stands under one heading. */
.work-pop .work-own[hidden],.work-pop .work-own-rest,[data-thread-scope] .work-pop :is(.work-stack,.work-pop-group)>h3{display:none}
.work-own:has(~ .work-stack:not([hidden]))>.work-own-rest,.work-own:has(~ .work-pop-lists .work-pop-group)>.work-own-rest{display:flex}
/* While the conversation is open it is the input's: the circles and the tools step back. */
${BAR} :is(.mw-bar-circles,.mw-bar-tools){transition:opacity ${HOVER},visibility ${HOVER}}
/* Writing in a page, the frame recedes: the top strip, the directory, the blocks on the right, the circles and the tools, until
   the pointer or the focus comes to one (docs/design/whole-product, contextual/bus.ts). The input stays as it is, and so does the step
   the person is on while the line of matters stands in the directory's place (styles/matters.ts dims its other steps). */
:is(${TOP},${PAGE} [data-directory=open]>.workbench-directory,${PAGE} .mw-side-column .mw-side-block){transition:opacity var(--dur-move) var(--ease-quint)}
/* The directory comes the way it goes: 4px down from its key as it shows, and back up as it leaves. */
@media (prefers-reduced-motion:no-preference){${PAGE} [data-directory=open]>.workbench-directory{transition:opacity var(--dur-move) var(--ease-quint),translate var(--dur-move) var(--ease-quint);@starting-style{opacity:0;translate:0 -4px}}}
`)();
const SHEET_2 = /* @__PURE__ */ (() => `html body.immersive-workbench[data-writing]:not(.arrival-page) [data-directory]:not([data-directory=over]) :is(.workbench-header.immersive-titlebar,.workbench-directory:not([data-lent-to-line]),.mw-side-column .mw-side-block,.workbench-bar .mw-bar-circles,.workbench-bar .mw-bar-tools):not(:hover,:focus-within){opacity:.4}
${BAR} .work-line[data-dialog-open] :is(.mw-bar-circles,.mw-bar-tools){opacity:0;visibility:hidden}
/* The circles' panels. */
.bar-panel{position:absolute;z-index:50;box-sizing:border-box;width:310px;max-width:calc(100vw - 20px);max-height:calc(100dvh - var(--bar-h) - 24px);padding:6px;overflow:auto;overscroll-behavior:contain;border-radius:16px;background:var(--popover);color:var(--ink);box-shadow:var(--lift-3);transform-origin:bottom left}
.bar-panel[hidden]{display:none}
/* What rises from the bar goes back the way it came, on the short clock, and takes no press while it goes (DESIGN「Motion」).
   Both ways are one transition (the keyframes craft-rise-from-bar, as a starting style), so closing a panel that is still rising turns it round where it is. */
:is(.bar-panel,${BAR} .work-pop){transition:opacity var(--dur-move) var(--ease-quint),transform var(--dur-move) var(--ease-quint),display var(--dur-hover) allow-discrete;@starting-style{opacity:0;transform:translateY(4px) scale(.97)}}
:is(.bar-panel,${BAR} .work-pop)[hidden]{opacity:0;transform:translateY(4px) scale(.97);pointer-events:none;transition-duration:var(--dur-hover)}
/* A panel's parts stand apart by room, not by a line. */
.bar-panel hr{height:0;margin:5px 0;border:0}
.bar-panel__label{margin:5px 10px 3px;color:var(--muted);font-size:12px}
.bar-panel .mw-menu__item{display:flex;align-items:center;gap:10px;box-sizing:border-box;width:100%;min-height:38px;padding:6px 10px;border:0;border-radius:10px;background:none;color:var(--ink);font:inherit;font-size:13px;font-weight:500;text-align:start;text-decoration:none;cursor:pointer}
.bar-panel .mw-menu__item>svg{flex:none;width:16px;height:16px;color:var(--muted)}
.bar-panel .mw-menu__item>span{flex:1;min-width:0;${ELLIPSIS}}
.bar-panel .mw-menu__item:is(:hover,:focus-visible,[aria-current]){background:var(--nav-hover)}
.bar-panel .mw-menu__item>small{flex:none;color:var(--muted);font-size:12px;font-weight:400}
/* Seen from a project, the personal space's row also takes a sentence; its panel stands where this one stood. */
.project-panel-personal{position:relative;display:flex;align-items:center}
.project-panel-jot{flex:none;display:inline-flex;align-items:center;gap:5px;min-height:30px;margin-inline-end:4px;padding:0 9px;border:0;border-radius:8px;background:none;color:var(--muted);font:inherit;font-size:12px;cursor:pointer}
.project-panel-jot>svg{width:13px;height:13px}
.project-panel-jot:is(:hover,:focus-visible){background:var(--nav-hover);color:var(--ink)}
.bar-panel--jot{width:330px;padding:12px 14px 13px;overflow:visible}
.jot__head{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:13px}
.jot--panel .mw-select-picker{margin-inline-end:-8px}
.jot--panel .jot__text{min-height:74px;margin-top:4px}
.jot--panel .jot__note:empty{display:none}
.jot__hint:not([hidden]){display:block;margin-top:6px;color:var(--muted);font-size:12px;line-height:1.6}
.project-panel-waiting{color:var(--amber)!important}
.project-panel-waiting[hidden]{display:none}
.bar-panel[data-project-panel=matters]{width:584px;height:382px;max-height:calc(100dvh - var(--bar-h) - 24px);display:flex;flex-direction:column;overflow:hidden;container:project/inline-size;padding:10px 10px 0}
.bar-panel[data-project-panel=matters][hidden],.bar-panel--projects [hidden]{display:none!important}
.bar-panel[data-project-panel=matters] .project-panel-list,.project-picker{display:flex;flex:1;flex-direction:column;min-height:0}
.project-strip{display:grid;flex:none;grid-template-columns:minmax(0,1fr) fit-content(58%) minmax(0,1fr);align-items:stretch;min-height:46px;padding:5px;box-sizing:border-box;border-radius:12px;background:var(--surface-soft);touch-action:pan-y;user-select:none;-webkit-user-select:none}
.project-strip :is(button,a){display:flex;justify-content:center;align-items:center;min-width:0;padding:4px 9px;gap:7px;border:0;border-radius:10px;text-decoration:none;background:transparent;font:inherit;font-size:13px;line-height:1.4;font-weight:500;color:var(--muted);cursor:pointer;-webkit-user-drag:none}
.project-strip [data-project-choose]{grid-column:2;grid-row:1;padding-inline:15px 11px;font-size:15px;font-weight:600;color:var(--ink);background:var(--popover);box-shadow:var(--lift-1)}
.project-strip [data-project-choose]:only-child{grid-column:1/-1;max-width:90%;justify-self:center}
.project-strip[data-pair]{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}
.project-strip[data-pair] [data-project-choose]{grid-column:1}
.project-strip[data-pair] .project-neighbor[data-project-step]{grid-column:2}
.project-strip svg{width:15px;height:15px;flex:none;color:var(--muted)}
.project-strip span{min-width:0;${ELLIPSIS}}
.project-strip [data-project-choose] span{display:-webkit-box;white-space:normal;overflow-wrap:anywhere;-webkit-box-orient:vertical;-webkit-line-clamp:2;text-wrap:balance}
.project-strip [aria-expanded=true] svg{transform:rotate(180deg)}
.project-strip .project-neighbor{grid-row:1;grid-column:1}
.project-strip .project-neighbor[data-project-step="1"]{grid-column:3;flex-direction:row-reverse}
.project-strip .project-neighbor span{flex:1;text-align:center}
.project-strip .project-neighbor:is(:hover,:focus-visible){color:var(--ink);background:var(--nav-hover)}
.project-strip :is(button,a):focus-visible{outline:var(--focus-stroke);outline-offset:-2px}
.project-picker{padding:12px 2px 9px;gap:6px}
.project-picker-find{display:flex;align-items:center;gap:6px}
.project-picker-find label{display:flex;align-items:center;position:relative;min-width:0;flex:1}
.project-picker-find label>svg{position:absolute;left:12px;width:15px;height:15px;color:var(--muted)}
.project-picker-find .mw-input{width:100%;padding-inline-start:34px}
.project-picker-find a.mw-menu__item{width:auto}
.project-picker-items{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain}
.project-picker-items p{margin:16px;text-align:center;color:var(--muted);font-size:13px}
.project-picker-items .mw-menu__item>span{white-space:normal;overflow-wrap:anywhere;text-wrap:pretty}
.project-actions.mw-menu{position:absolute;box-sizing:border-box;z-index:5;inset:auto 12px 50px auto;max-width:calc(100% - 24px);width:228px;max-height:calc(100% - 61px);overflow:auto;overscroll-behavior:contain;padding:5px;border-radius:13px;background:var(--popover);box-shadow:var(--lift-3)}
.project-actions-space{display:flex;align-items:center;gap:4px}
.project-actions-space [data-project-home]{min-width:0}
.project-actions-space [data-project-home] span{min-width:0;${ELLIPSIS}}
.project-actions-space .mw-btn{flex:none}
.project-actions.mw-menu .mw-menu__item,.project-actions .project-panel-jot{min-height:34px}
.project-actions .project-panel-jot{width:100%;margin:0;padding:6px 10px;gap:10px;border-radius:10px;color:var(--ink);font-size:13px;font-weight:500}
.project-actions .project-panel-jot svg{width:16px;height:16px;color:var(--muted)}
.project-actions.mw-menu hr{width:auto;margin:4px 5px}
@container project (max-width:440px){
  .project-strip :is(button,a){gap:3px;padding-inline:4px}
  .project-strip [data-project-choose]{padding-inline:9px 6px}
  .project-strip .project-neighbor svg{display:none}
}
@media ${PHONE},(pointer:coarse){
  .bar-panel[data-project-panel=matters]{height:434px;padding:8px 8px 0}
  .project-strip :is(a,button),.project-actions.mw-menu :is(.mw-menu__item,.project-panel-jot),.project-picker :is(.mw-input,.mw-menu__item){min-height:44px}
  .project-actions.mw-menu{bottom:57px;max-height:calc(100% - 66px)}
  .project-picker-find .mw-input{font-size:16px}
}
.project-panel-matters{display:flex;flex:1;flex-direction:column;min-height:0;min-width:0}
.mw-account-count{flex:none;min-width:18px;height:18px;padding:0 5px;box-sizing:border-box;border-radius:9px;background:var(--amber-soft);color:var(--amber);font-size:11px;font-weight:600;line-height:18px;text-align:center}
.mw-account-count[hidden]{display:none}
.mw-menu__item[data-dot]::after{content:"";flex:none;width:7px;height:7px;margin-inline-start:auto;border-radius:50%;background:var(--accent)}
/* Plugins: tiles four across; a word turns them into rows, the ones not added yet among them. */
.bar-panel--plugins{width:364px;padding:8px}
.plugin-panel-find{position:relative;display:flex;align-items:center}
.plugin-panel-find>svg{position:absolute;left:11px;width:15px;height:15px;color:var(--muted);pointer-events:none}
.plugin-panel-find>.mw-input{width:100%;height:38px;padding-inline-start:34px;border-radius:10px}
.plugin-panel-head{display:flex;align-items:baseline;justify-content:space-between;gap:12px;margin:13px 8px 5px;color:var(--muted);font-size:12px}
.plugin-panel-head[hidden]{display:none}
@media ${PHONE},(pointer:coarse){.plugin-panel-head small{display:none}}
.plugin-panel-none{margin:16px 10px;color:var(--muted);font-size:13px}
.bar-panel--plugins .plugin-rail{display:block;position:static;width:auto;height:auto;overflow:visible;background:none}
.bar-panel--plugins .plugin-rail-items{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:2px;padding:0;overflow:visible}
.bar-panel--plugins .plugin-rail-items::before{content:none}
.bar-panel--plugins .plugin-rail-tile{position:relative;min-width:0}
.bar-panel--plugins .plugin-rail-tile[hidden]{display:none}
.bar-panel--plugins .plugin-rail-item{position:relative;display:flex;flex-direction:column;align-items:center;gap:7px;width:100%;height:auto;min-width:0;padding:11px 4px 9px;border:0;border-radius:12px;background:none;color:var(--ink-soft);font:inherit;cursor:pointer}
.bar-panel--plugins .plugin-rail-item>:is(svg,img){box-sizing:border-box;flex:none;width:40px;height:40px;padding:10.5px;border-radius:11px;background:var(--control-fill);color:var(--ink);box-shadow:inset 0 0 0 1px var(--line)}
.bar-panel--plugins .plugin-rail-item>img{padding:0;object-fit:cover}
.bar-panel--plugins .plugin-rail-item>span:not(.nav-warn-dot){max-width:100%;${ELLIPSIS};font-size:12px;font-weight:500}
.bar-panel--plugins .plugin-rail-item:is(:hover,:focus-visible){background:var(--nav-hover);color:var(--ink)}
.bar-panel--plugins .plugin-rail-item .nav-warn-dot{position:absolute;top:9px;right:calc(50% - 22px)}
.bar-panel--plugins .plugin-rail-item[data-news]:not(:has(.nav-warn-dot))::after{content:"";position:absolute;top:9px;right:calc(50% - 22px);width:7px;height:7px;border-radius:50%;background:var(--accent);box-shadow:0 0 0 2px var(--popover)}
.bar-panel--plugins :is(.plugin-rail-ops,.plugin-rail-hint,.plugin-rail-confirm){display:none}
.bar-panel--plugins[data-finding] .plugin-rail-items{grid-template-columns:minmax(0,1fr);margin-top:8px}
.bar-panel--plugins[data-finding] .plugin-rail-tile{display:flex;align-items:center;gap:6px;padding-inline-end:6px;border-radius:10px}
.bar-panel--plugins[data-finding] .plugin-rail-tile[hidden]{display:none}
.bar-panel--plugins[data-finding] .plugin-rail-tile:is(:hover,:focus-within){background:var(--nav-hover)}
.bar-panel--plugins[data-finding] .plugin-rail-item{flex:1 1 auto;display:grid;grid-template-columns:34px minmax(0,1fr);grid-template-rows:auto auto;justify-items:start;column-gap:10px;row-gap:1px;padding:7px 8px;background:none;text-align:start}
.bar-panel--plugins[data-finding] .plugin-rail-item>:is(svg,img){grid-row:1/-1;align-self:center;width:34px;height:34px;padding:9px;border-radius:10px}
.bar-panel--plugins[data-finding] .plugin-rail-item>img{padding:0}
.bar-panel--plugins[data-finding] .plugin-rail-item[data-news]::after{top:6px;right:auto;left:37px}
.bar-panel--plugins[data-finding] .plugin-rail-hint{display:block;max-width:100%;${ELLIPSIS};color:var(--muted);font-size:12px}
.bar-panel--plugins[data-finding] .plugin-rail-tile.is-confirming .plugin-rail-hint{display:none}
.bar-panel--plugins[data-finding] .plugin-rail-tile.is-confirming .plugin-rail-confirm{display:block;grid-column:2;max-width:100%;${ELLIPSIS};color:var(--red);font-size:12px}
.bar-panel--plugins[data-finding] .plugin-rail-ops{display:flex;flex:none;gap:4px}
.bar-panel--plugins .plugin-rail-ops>.mw-btn{width:30px;min-width:30px}
.bar-panel--plugins .plugin-rail-tile.is-available .rail-beside,.bar-panel--plugins .plugin-rail-tile.is-available .plugin-toggle-remove,.bar-panel--plugins .plugin-rail-tile:not(.is-available) .plugin-toggle-add{display:none}
.bar-panel--plugins .plugin-rail-tile:not(.is-available) .plugin-toggle{color:var(--red)}
.bar-panel--plugins .plugin-rail-tile.is-busy{opacity:.6;pointer-events:none}
.plugin-panel-extend{display:flex;flex-direction:column;margin-top:10px}
.plugin-rail-update-count{flex:none;min-width:18px;height:18px;padding:0 5px;box-sizing:border-box;border-radius:9px;background:var(--accent-soft);color:var(--accent-strong);font-size:11px;line-height:18px;text-align:center}
.plugin-rail-update-count[hidden]{display:none}

/* Narrower: the circles and the tools give the input their room; under 900 the tools take two lines. A finger's 44px circles
   keep the wider sides. */
@media (min-width:761px) and (max-width:899px) and (pointer:fine){
  ${PAGE}{--work-line-sides:316px}
}
/* A phone: the circles and one tool over the input, the block beneath the sheet, one page in front. */
@media ${PHONE}{
  ${TOP}{padding:0 8px 0 var(--desktop-window-safe-inline-start,8px)}
  ${TOP} :is(.workspace-history,.titlebar-layout){display:none}
  ${PAGE} .tab-workspace[data-split]{--stage-start:8px;--strip-safe:var(--desktop-window-safe-inline-start,8px);--strip-keys:31px;--strip-layout:0px}
  ${TOP}>.tab-strip{flex:1 1 0}
  ${TOP} .tab-scroll>:not([data-ear],:has([data-ear])),${TOP} .tab-group .tab-item:not([data-ear]){display:none}
  ${PAGE}{--phone-sheet-inset:8px;--phone-input-inset:11px}
  ${STAGE}{margin:0 var(--phone-sheet-inset)}
  ${READING}.sessions-axis{padding-inline:16px}
  html body[data-side-open=true].immersive-workbench:not(.arrival-page) .immersive-workspace[data-workspace]>.immersive-plugin-stage{
    margin-bottom:calc(var(--bar-h) + var(--side-sheet-h) + 8px);
    & ${FOOT}>*{bottom:0;mask-image:none}
  }
  ${BAR} .work-line-row{grid-template-columns:auto minmax(0,1fr);padding:6px var(--phone-input-inset) 12px}
  ${BAR} .mw-bar-circles{justify-self:start;margin:0 0 8px 4px}
  ${BAR} [data-bar-menu="publish"]{order:0}
  ${BAR} .mw-bar-tools{grid-column:2;padding:0 4px 8px}
  ${BAR} .work-line-slot{grid-column:1/-1;grid-row:2}
  ${BAR} .mw-bar-tool[data-side-more]{width:44px;height:44px;border-radius:50%;background:var(--paper);color:var(--ink-soft);box-shadow:var(--bar-circle-shadow)}
  .bar-panel{width:calc(100vw - 22px)}
  /* :where keeps this no stronger than a panel's own sizes: the compact keys of the new-matter form stay compact with a mouse. */
  .bar-panel :is(.mw-menu__item,button:where(:not(.mw-btn)),input){min-height:44px}
}
@media (pointer:coarse){
  ${TOP} .mw-btn,${PANE}>.tab-strip,${PAGE} .tab-strip .tab-item,${PAGE} .tab-strip .tab-add-button{min-height:44px}
  ${TOP} .mw-btn,${PAGE} .tab-strip .tab-add-button{min-width:44px}
  ${TOP} :is(.titlebar-start,.titlebar-layout) .mw-btn{width:44px;height:44px}
  .bar-panel :is(.mw-menu__item,button,input){min-height:44px}
  ${PAGE} .tab-strip :is(.tab-item .tab-item-close,.tab-view-chip .tab-view-chip-close){width:44px;height:44px;flex:none;margin-right:0}
  ${PAGE}{--strip-keys:144px;--strip-tab-h:44px}
}
@media ${PHONE} and (pointer:coarse){${PAGE} .tab-workspace[data-split]{--strip-keys:44px}}
/* The open page keeps its own editors, popovers and scroll position. Only the space it gets changes. */
html body.immersive-workbench[data-assistant-paired] {
  --pair-span:min(round(51vw,1px),764px);
  --pair-space:clamp(18px,2.3vw,38px);
  & .immersive-workspace[data-workspace] > .immersive-plugin-stage {
    --foot:12px; --out:12px; margin:6px 18px 20px var(--pair-span); border-radius:16px;
    box-shadow:0 0 0 1px var(--line),var(--lift-1);
  }
  & .immersive-plugin-stage .tab-pane-body { border-radius:16px; overflow:clip }
  & .workbench-bar[data-work-bar] .work-line-row { grid-template-columns:var(--pair-space) calc(var(--pair-span) - 2 * var(--pair-space)) minmax(0,1fr) }
  & .workbench-bar[data-work-bar] .work-line-row .mw-bar-circles { min-width:0 }
  & .workbench-bar [data-assistant-island] { --capsule-corner:20px }
  & [data-assistant-island] .assistant-panel[data-paired] {
    height:var(--assistant-room-y); max-height:var(--assistant-room-y); min-height:0; width:100%;
    & .assistant-main { border-radius:0; background:none; box-shadow:none; overflow:visible }
    & .assistant-head { height:48px; padding:0 }
    & .assistant-head-title { font-size:17px }
    & .assistant-head button[data-assistant-expand]:not([hidden]) { display:inline-grid }
    & .assistant-thread { font-size:15px; line-height:1.75; gap:16px; margin-inline:-6px; padding:10px 6px 16px }
    & .mw-turn-index { --index-left:calc(-1 * var(--pair-space) + 2px); --index-width:min(28px, var(--pair-space) - 4px) }
    & .assistant-thread::before { margin:0 0 -16px }
    & .assistant-round { gap:8px }
    & .assistant-round-time { margin-block:0 2px }
    & .assistant-msg--assistant { max-width:100% }
    & .assistant-main > :is(.assistant-strip,.assistant-board,.assistant-placed) { margin-inline:0 }
  }
}
@media (prefers-reduced-motion:reduce){
  ${PAGE} .workbench-directory *{animation:none!important}
  :is(.bar-panel,${BAR} .work-pop){transition:none}
  :is(${TOP},${PAGE} .workbench-directory,${PAGE} .mw-side-column .mw-side-block){transition:none}
}`)();
const SHEET = /* @__PURE__ */ (() => SHEET_0 + SHEET_1 + SHEET_2 + "\n")();
/** The sheet as the page gets it: comments and source indentation stay in source. */
export const WORKBENCH_FRAME_PAGE_STYLES = /* @__PURE__ */ (() => SHEET.replace(/\/\*[\s\S]*?\*\/\s*/g, "").replace(/\n\s*/g, ""))();

/**
 * The workbench's navigation parts as the 07-1 layout settled them (docs/design/workbench-navigation, scheme A with zoning 1,
 * user 2026-11-04), drawn on the component board first (`/__ui/catalog/navigation`) so the slices that move the product onto
 * them use these rules as they are. Each part is a small step on the tab strip and titlebar the product already draws
 * (tab-workspace.ts, tab-groups.ts): the group's head and its tabs a weight apart with a hairline between; the current tab of a
 * pane without the focus keeping only its place; the strip's text buttons (all tabs, one pane only); the menus that open from
 * the titlebar (＋, all tabs, layout); a tab whose record is gone, whose plugin did not start or was removed; a pinned tab that
 * widens in place; and the layout button at the titlebar's end. The top strip itself (方案 C) is styles/top-strip.ts; the way in's
 * glyph row and its count are glyph-tabs.ts. Appended after TAB_GROUP_STYLES.
 *
 * Only rules that must win over an existing `body.immersive-workbench` rule (the tab and group rules, the toggle group) carry
 * that prefix; the new class names have no rule to compete with and are written bare. Written without spaces after `:` and
 * `;`, since the host only strips comments and indentation from a served sheet.
 */
export const WORKBENCH_NAVIGATION_STYLES = /* @__PURE__ */ (() => {
  const W = "body.immersive-workbench";
const STRIP_BUTTON = ".tab-strip-button";
const PINNED_GROWN = /* @__PURE__ */ (() => `${W} .tab-strip .tab-item[data-pinned].is-grown`)();
const EASE = "var(--dur-hover) var(--ease-quint)";
  return `
/* The strip's own text buttons (.tab-strip-button): every tab, once the strip cannot hold them; the way back from one pane only. */
${STRIP_BUTTON}{flex:none;display:inline-flex;align-items:center;gap:5px;height:24px;padding:0 8px;border:0;border-radius:var(--r-control,8px);background:none;color:var(--ink-soft);font:inherit;font-size:12px;font-weight:var(--weight-control,500);white-space:nowrap;cursor:pointer;transition:background-color ${EASE},color ${EASE}}
${STRIP_BUTTON} svg{width:14px;height:14px;flex:none}
${STRIP_BUTTON}:hover{background:var(--nav-hover);color:var(--ink)}
${STRIP_BUTTON}:active{background:var(--nav-press,var(--nav-active))}
${STRIP_BUTTON}:focus-visible{outline:var(--focus-stroke);outline-offset:1px}
.tab-all-button[aria-expanded="true"]{background:var(--nav-active);color:var(--ink)}
.tab-all-button>span:not(.tab-all-count){display:none}
.tab-all-count{color:var(--muted);font-variant-numeric:tabular-nums}
.tab-solo-chip{background:var(--accent-soft);color:var(--accent-strong,var(--accent))}
.tab-solo-chip:hover{background:color-mix(in srgb,var(--accent) 18%,var(--paper));color:var(--accent-strong,var(--accent))}
/* 全部标签 shows only once the strip cannot hold its tabs (tab-workspace-strip.ts); the right side's 独看 chip sits before its glyphs. */
${STRIP_BUTTON}[hidden]{display:none}
/* Menus that open from the titlebar: a search field on top, sections, a row's place and its "open beside", the keys at the foot. */
.mw-menu.tab-menu[hidden]{display:none}
.mw-menu.tab-menu{--ops-btn:var(--control-h,32px);width:320px;max-width:calc(100vw - 16px);max-height:min(70dvh,560px);overflow:auto;overscroll-behavior:contain}
.tab-menu-foot{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
/* The search field is the grouped field (mw-input-group); in a menu it sits at the top, over the rows. */
.tab-menu-find{margin:0 0 6px}
.tab-menu-find .mw-input{flex:1}
.tab-menu .mw-menu__item[aria-current]{background:var(--nav-active)}
.tab-menu .mw-menu__label{display:flex;align-items:center;gap:6px}
.tab-menu-dot{flex:none;width:8px;height:8px;border-radius:50%;background:var(--category-mark)}
.tab-menu .mw-menu__item>svg:first-child{color:var(--group-color,var(--ink-soft))}
.tab-menu-row{position:relative;display:flex;align-items:center}
/* A row's place keeps the column of the shortcuts below it, at their size; "open beside" covers it on hover or keyboard focus
   instead of pushing it. The button is the switcher row's (.plugin-rail-ops > .mw-btn): the floor's size, arriving the same way. */
.tab-menu-where{flex:none;margin-left:auto;padding-left:8px;color:var(--muted);font-size:12px;white-space:nowrap;transition:opacity ${EASE}}
.tab-menu-row>.tab-menu-beside{position:absolute;right:4px;top:50%;width:var(--ops-btn);min-width:var(--ops-btn);height:var(--ops-btn);min-height:var(--ops-btn);margin-top:calc(var(--ops-btn) / -2);padding:0;opacity:0;transform:translateX(8px) scale(.92);transition:opacity ${EASE},transform var(--dur-move) var(--ease-quint),background-color ${EASE},color ${EASE}}
.tab-menu-row:is(:hover,:has(:focus-visible))>.tab-menu-beside{opacity:1;transform:none}
.tab-menu-row:is(:hover,:has(:focus-visible)) .tab-menu-where{opacity:0}
.tab-menu-foot{margin-top:4px;padding:8px 12px 4px;box-shadow:inset 0 1px 0 var(--line);color:var(--muted);font-size:12px}
/* A tab whose record is gone is struck through and still opens, so it keeps a readable ink; a plugin that did not start carries the amber point. */
${W} .tab-item[data-tab-state="gone"] .tab-item-name{color:var(--muted);text-decoration:line-through;text-decoration-color:var(--ink-soft)}
.tab-item-trigger>.nav-warn-dot{margin-left:-2px}
.tab-menu .mw-menu__item[data-tab-state="gone"] [data-slot]{color:var(--muted);text-decoration:line-through;text-decoration-color:var(--ink-soft)}
.tab-group-tag{flex:none;padding:0 6px 0 2px;color:var(--muted);font-size:11px;font-weight:var(--weight-control,500);white-space:nowrap}
/* A pinned tab widens in place like the right side's glyphs (glyph-tabs.ts). */
${PINNED_GROWN}{width:max-content;max-width:208px;padding:0 10px 0 8px;background:var(--nav-hover);color:var(--ink)}
${PINNED_GROWN} .tab-item-name{display:block;animation:craft-fade-in ${EASE} both}
/* Touch targets on a phone and under a coarse pointer at any width, as the tabs beside them. With no hover to look with,
   "open beside" stays shown, as the row's own target after the item rather than over its end, so two targets never share a point. */
@media (max-width:760px),(pointer:coarse){
${STRIP_BUTTON}{height:44px;min-width:44px}
.tab-menu .mw-menu__item{min-height:44px}
.tab-menu-row>.tab-menu-beside{position:static;flex:none;margin:0 4px 0 2px;opacity:1;transform:none}
.tab-menu-row>.mw-menu__item{flex:1;min-width:0}
.tab-menu-row:is(:hover,:has(:focus-visible)) .tab-menu-where{opacity:1}
}
@media (max-width:760px){
/* The menus take the phone's width, less the gutters, so the search prompt reads whole. */
.mw-menu.tab-menu{width:calc(100vw - 32px)}
}
@media (prefers-reduced-motion:reduce){
${PINNED_GROWN} .tab-item-name{animation:none}
${STRIP_BUTTON},.tab-menu-row>.tab-menu-beside,.tab-menu-where{transition:none}
}
`;
})();

/**
 * Ways out and ways back (specs/archive/page-interaction-flow). Appended right after the Soft Workbench final layer on the
 * workbench and settings pages, so it speaks the same tokens and wins over nothing but its own selectors.
 */
export const NAVIGATION_FLOW_STYLES = /* @__PURE__ */ (() => {
  const WORKBENCH = "body.immersive-workbench";
  return `
  /* A cover names itself where the tabs are and carries its own close. */
  ${WORKBENCH} .tab-view-chip.is-exclusive { gap: 6px; padding-right: 3px; cursor: default; }
  ${WORKBENCH} .tab-view-chip-close {
    display: inline-grid; place-items: center; flex: none; width: 20px; height: 20px; margin: 0; padding: 0;
    border: 0; border-radius: 5px; background: transparent; color: var(--muted); cursor: pointer;
    transition: background-color var(--dur-hover) var(--ease-quint), color var(--dur-hover) var(--ease-quint);
  }
  ${WORKBENCH} .tab-view-chip-close svg { width: 12px; height: 12px; color: currentColor; }
  ${WORKBENCH} .tab-view-chip-close:hover { background: var(--nav-active); color: var(--ink); }
  ${WORKBENCH} .tab-view-chip-close:focus-visible { outline: var(--focus-stroke); outline-offset: 1px; }
  @media (max-width: 760px), (pointer: coarse) {
    ${WORKBENCH} .tab-view-chip-close { width: 44px; height: 44px; }
  }
`;
})();

/** The search palette's content results: scope switch, status line, snippets and "more" (specs/archive/system-search §9). */
export const GLOBAL_SEARCH_CONTENT_STYLES = `
  .global-search-scopes { padding: 8px 12px 0; }
  .global-search-scopes[hidden] { display: none; }
  .global-search-scope[hidden] { display: none; }
  .global-search-hit.is-content { align-items: flex-start; }
  .global-search-hit-main { display: flex; flex-direction: column; gap: 4px; min-width: 0; flex: 1; }
  .global-search-hit-main .global-search-hit-title { flex: none; }
  .global-search-hit-snippet { font-size: 12px; line-height: 1.45; color: var(--muted); overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow-wrap: anywhere; }
  .global-search-hit-snippet mark { background: color-mix(in srgb, var(--accent) 22%, transparent); color: inherit; border-radius: 2px; padding: 0 1px; }
  .global-search-more { display: block; margin: 4px auto 8px; font-size: 12px; }
  .global-search-ask { display: block; margin: -8px 12px 12px; font-size: 13px; }
`;

/** The background tasks running or waiting, listed in their tab of the right side (side-panel.ts `.side-tasks`). */
export const BACKGROUND_TASKS_STYLES = `
.mw-bar-tool__count{position:absolute;top:0;right:0;min-width:16px;height:16px;padding:0 4px;box-sizing:border-box;border-radius:8px;background:var(--accent);color:var(--on-accent);font-size:11px;font-weight:600;line-height:16px;text-align:center}
.mw-bar-tool__count[hidden]{display:none}
.side-tasks-list{display:flex;flex-direction:column;gap:4px;min-height:100%}
.side-tasks-list h3{margin:6px 0 2px;color:var(--ink);font-size:15px;line-height:1.6}
.side-tasks-list h3~h3{margin-top:16px;color:var(--muted);font-size:12px}
.background-task{display:grid;grid-template-columns:16px minmax(0,1fr);gap:4px 10px;padding:12px 0;line-height:1.6;border-top:1px solid var(--line);text-decoration:none;color:var(--ink)}
.side-tasks-list h3+.background-task{border:0}
.background-task::before{content:"";box-sizing:border-box;width:12px;height:12px;margin:5px 2px;border:1.5px solid var(--line-strong);border-top-color:var(--accent-strong);border-radius:50%}
.background-task[data-tone]{--task-tone:var(--amber)}
.background-task[data-tone=failed]{--task-tone:var(--red)}
.background-task[data-tone]::before{content:"!";text-align:center;font:600 10px/12px var(--font);border:1px solid var(--task-tone);color:var(--task-tone);height:14px;width:14px;margin:4px 1px}
.background-task[data-tone] .background-task-detail{color:var(--task-tone)}
.background-task-head,.background-task>.background-task-detail{grid-column:2;overflow-wrap:anywhere}
.background-task-head{flex-wrap:wrap}
.background-task-open{grid-column:2;display:inline-flex;align-items:center;gap:4px;font-size:12px;min-height:var(--compact-h);color:var(--muted)}
.background-task-open svg{flex:none;width:14px;height:14px}
.background-task:hover .background-task-open{color:var(--ink)}
.background-task:hover{background:var(--nav-hover)}
.background-task-head,.background-task-command{display:flex;align-items:baseline;gap:8px}
.background-task-title,.background-task-command code{flex:1 1 9em;min-width:0;font-weight:500;overflow-wrap:anywhere}
.background-task time,.background-task-detail,.background-task-command{font-size:12px;color:var(--muted)}
.background-task time{white-space:nowrap}
.background-task-detail{display:grid;gap:2px}
.background-task-command{padding:0 0 8px 26px;flex-wrap:wrap}
.background-task-detail[role=alert]:not(:empty){padding:0 8px;color:var(--red)}
`;
