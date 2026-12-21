/**
 * The workbench's frame in the page (decisions 101 and 104; docs/design/whole-product): where the parts of the design system's
 * frame (packages/design-system/src/styles/workspace-frame.ts) stand, and the sheet between them.
 *
 * The window is one white ground. The top strip says how pages are laid out; the bottom bar holds what is at hand. The work is a
 * sheet lifted off the ground by its shadow alone; the edge it shares with the bar has none — the sheet, its shadow and the words
 * on it fade in one narrow strip just above the bar, and nothing a plugin draws has to know. A split gives each pane a sheet of its
 * own; one that does not reach the bar keeps all its edges. The right column's blocks stand beside the sheet and the work gives way.
 *
 * These rules come after every other sheet of the shell (page-assets.ts) and are the last word on where its parts stand.
 */
const PAGE = "html body.immersive-workbench:not(.arrival-page)";
const NATIVE_PAGE = 'html[data-native-desktop="true"] body.immersive-workbench:not(.arrival-page)';
const TOP = `${PAGE} .workbench-header.immersive-titlebar`;
const BAR = "html body.immersive-workbench .workbench-bar[data-work-bar]";
const STAGE = `${PAGE} .immersive-workspace[data-workspace]>.immersive-plugin-stage`;
const SETTINGS = `${STAGE} .settings-stage>.settings-content`;
const READING = `${STAGE} :is(.sessions-axis,.plugin-market-body,.materials-stage-head,.materials-stage>.side-materials-tools,.materials-stage-body,.immersive-artifact-surface[data-expanded="false"]>.plugin-stage-list):not(.tab-workspace[data-split] .tab-workspace-panes:not([data-focused-only]) *)`;
const PANE = `${STAGE} .tab-workspace[data-split] .tab-workspace-panes>.tab-pane`;
// When a split collapses, the one visible pane touches all three titlebar edges, whatever its saved position.
const EXPANDED = ".tab-workspace-panes[data-focused-only]>.is-focused";
/** What carries a page: a pane's body, or the cover over the panes. */
const SHEET_BODY = ":is(.tab-pane-body,.tab-workspace-exclusive)";
const FOOT = ":is(.tab-pane[data-at-foot]>.tab-pane-body,.tab-workspace-exclusive)";
const HOVER = "var(--dur-hover) var(--ease-quint)";
const ELLIPSIS = "overflow:hidden;text-overflow:ellipsis;white-space:nowrap";
const PHONE = "(max-width:760px)";

const SHEET = `
${PAGE}{--frame-gap:10px;--desktop-titlebar-height:52px;--bar-h:88px;--foot:var(--bar-h);--dock-h:var(--bar-h);--side-top:var(--desktop-titlebar-height);--strip-safe:14px;--strip-keys:105px;--stage-start:var(--frame-gap);--stage-end:var(--frame-gap);--side-bottom:var(--bar-h);--tab-strip-h:0px;--foot-fade:8px;background:var(--page)}
@media ${PHONE}{${PAGE}{--desktop-titlebar-height:48px;--bar-h:124px;--foot:var(--dock-h);--side-sheet-h:min(52dvh,max(calc((100dvh - 172px)*.5),calc(100dvh - 332px)));--side-top:auto}}

${NATIVE_PAGE}{--strip-safe:var(--desktop-window-safe-inline-start,88px)}
html body[data-side-open=true].immersive-workbench:not(.arrival-page){--stage-end:calc(var(--side-panel-width,320px) + var(--frame-gap)*2)}
${PAGE} [data-directory="open"]{--stage-start:var(--tree-width,228px)}
${PAGE} .immersive-workspace[data-workspace]{position:relative;display:grid;grid-template-columns:auto minmax(0,1fr);grid-template-rows:var(--desktop-titlebar-height) minmax(0,1fr);width:100%;height:100dvh;overflow:hidden;background:var(--page)}
${TOP}{grid-column:1/-1;grid-row:1;position:relative;z-index:30;display:flex;align-items:center;gap:0;width:auto;height:auto;min-width:0;padding:0 14px 0 var(--strip-safe);border:0;background:none;box-shadow:none}
${STAGE}{grid-column:2;grid-row:2;position:relative;min-width:0;min-height:0;margin:0 var(--stage-end) 0 var(--frame-gap);border:0;border-radius:0;background:none;box-shadow:none;overflow:visible}

/* The top strip: the directory's switch and the way back, the tabs, ＋, and the split at the far end. */
${TOP}{
  & .titlebar-start,& .workspace-history{display:flex;align-items:center;gap:0;flex:none;padding:0}
  & .workspace-history{margin:0 8px 0 4px}
  & :is(.titlebar-start,.titlebar-layout) .mw-btn{width:31px;min-width:31px;height:31px;min-height:31px;border-radius:9px;color:var(--muted)}
  & :is(.titlebar-start,.titlebar-layout) .mw-btn:is(:hover,[aria-expanded="true"]):not(:disabled){background:var(--nav-hover);color:var(--ink)}
  & :is(.titlebar-start,.titlebar-layout) .mw-btn:disabled{opacity:.35}
  & .titlebar-start .mw-btn>svg,& .titlebar-layout .mw-btn>svg{width:16px;height:16px}
  &>.desktop-titlebar-drag{flex:1 1 0;align-self:stretch;width:auto;min-width:8px}
  &:has(>.tab-strip:not([hidden]))>.desktop-titlebar-drag{flex:0 0 8px}
  &>.titlebar-layout{flex:none;display:flex}
  &>.tab-strip{flex:1 1 0;align-self:stretch}
}
/* A tab is quiet words; the current one, in the pane that has the focus, is a small pill of paper. */
${PAGE} .tab-strip{
  box-sizing:border-box;min-width:0;height:auto;min-height:0;padding:0;gap:2px;overflow:visible;background:none;border:0;
  &>.tab-scroll{flex:0 1 auto;align-self:stretch;align-items:center;box-sizing:border-box;width:auto;height:auto;min-width:0;gap:3px;padding:0 2px}
  & :is(.tab-group,.tab-group>.tab-group-pages){align-self:stretch;align-items:center;height:auto;min-height:0;padding:0;gap:3px;border-radius:0;background:none;box-shadow:none}
  & .tab-item{height:33px;padding:0 11px;border-radius:9px;background:none;box-shadow:none;color:var(--muted);font-size:13px}
  & .tab-item:hover{background:none;color:var(--ink)}
  & .tab-item .tab-item-icon{width:15px;height:15px;color:currentColor}
  & .tab-item .tab-item-trigger{gap:7px}
  & .tab-home{flex:none}
  & .tab-item[data-ear]{background:var(--paper);box-shadow:var(--lift-1);color:var(--ink);font-weight:560}
  & .tab-item[data-ear]::after{display:none}
  &[data-unfocused] .tab-item[data-ear]{background:none;box-shadow:none;font-weight:500}
  & .tab-item .tab-item-close{width:17px;height:17px;margin-right:-5px;border-radius:5px}
  & .tab-add-button{flex:none;width:31px;height:31px;border-radius:9px;color:var(--muted)}
  & .tab-add-button:is(:hover,[aria-expanded="true"]){background:var(--nav-hover);color:var(--ink)}
  /* A cover (settings, the market) is a tab after the others, with its whole name and its close (POLISH-06). */
  &>.tab-view-chip.is-exclusive{flex:none;display:inline-flex;align-items:center;gap:7px;height:33px;padding:0 6px 0 11px;border-radius:9px;background:var(--paper);box-shadow:var(--lift-1);color:var(--ink);font-size:13px;font-weight:560;cursor:default}
  &>.tab-view-chip.is-exclusive>svg{width:15px;height:15px}
  &>.tab-view-chip .tab-view-chip-close{display:grid;place-items:center;width:20px;height:20px;padding:0;border:0;border-radius:6px;background:none;color:var(--muted);cursor:pointer}
  &>.tab-view-chip .tab-view-chip-close:hover{background:var(--nav-active);color:var(--ink)}
  &>.tab-view-chip .tab-view-chip-close svg{width:12px;height:12px}
  &>.tab-strip-spacer{flex:1 1 0;align-self:stretch;min-width:0}
}

/* Every sheet casts the same shadow. WebKit clips outer shadows on a masked box even with mask-clip:no-clip.
   Fade the window colour in over the paper and its shadow, behind the page. The page keeps its own short fade. */
${STAGE} :is(.tab-workspace,.tab-workspace-panes,.tab-pane){background:none;box-shadow:none;border:0;border-radius:0;overflow:visible}
${STAGE} ${SHEET_BODY}{position:relative;isolation:isolate;overflow:visible;border-radius:18px;background:var(--paper);box-shadow:var(--sheet-shadow)}
${STAGE} .tab-workspace[data-exclusive]>.tab-workspace-exclusive{position:absolute;inset:0}
/* The return control can wrap a kept question onto another line. Keep the settings' scroll edge
   above the measured dock so the last action is reachable without clearing the question. */
${STAGE} .tab-workspace:is([data-exclusive="settings"],[data-exclusive="project-settings"])>.tab-workspace-exclusive{--foot:var(--dock-h)}
${STAGE} ${SHEET_BODY}>*{border-radius:18px;background:none}
/* Only spread the fade into the space available for the shadow. Stop at a neighbouring page or the window edge. */
${STAGE}{--foot-left:max(-60px,0px - var(--phone-sheet-inset,var(--stage-start)));--foot-right:max(-60px,0px - var(--phone-sheet-inset,var(--stage-end)))}
${STAGE} .tab-workspace-panes:not([data-focused-only])>.tab-pane:not([data-at-start]){--foot-left:calc(0px - var(--tab-sash-gutter))}
${STAGE} .tab-workspace-panes:not([data-focused-only])>.tab-pane:not([data-at-end]){--foot-right:calc(0px - var(--tab-sash-gutter))}
${STAGE} ${FOOT}{border-radius:18px 18px 0 0;clip-path:inset(-60px var(--foot-right) 0 var(--foot-left))}
${STAGE} ${FOOT}::before{content:"";position:absolute;z-index:-1;pointer-events:none;inset:auto var(--foot-right) 0 var(--foot-left);height:calc(var(--foot) + var(--foot-fade));background:var(--page);mask-image:linear-gradient(transparent,#000 calc(var(--foot-fade) + 8px))}
${STAGE} ${FOOT}>*{bottom:calc(var(--foot) - 4px);block-size:auto;border-radius:18px 18px 0 0;mask-image:linear-gradient(#000 calc(100% - var(--foot-fade)),transparent)}
${STAGE} ${SHEET_BODY}${SHEET_BODY}>[data-page-dialog]{border-radius:0;mask-image:none}
/* Split: each pane has its own strip and its body is the sheet; the space between two is the divider's. The strips at the top stand
   in the top strip itself, each over its own sheet and clear of the keys at the two ends; what they leave empty still drags the window. */
${STAGE}[data-split]{z-index:31;pointer-events:none}
${STAGE} .tab-workspace[data-split]:not([data-exclusive]) .tab-workspace-panes{margin-top:calc(var(--desktop-titlebar-height)*-1)}
${STAGE} .tab-workspace[data-split] :is(.tab-pane-body,.tab-sash,.tab-strip>*,.tab-scroll>*){pointer-events:auto}
${STAGE} .tab-workspace[data-split] :is(.tab-strip,.tab-scroll,.tab-group,.tab-group-pages){pointer-events:none}
${STAGE} .tab-workspace[data-split] .tab-item{pointer-events:auto}
${PANE}>.tab-strip{flex:none;height:33px;margin:2px 0 8px;padding:0}
${PANE}:is([data-at-top],${EXPANDED})>.tab-strip{height:var(--desktop-titlebar-height);margin:0}
${PANE}:is([data-at-top][data-at-start],${EXPANDED})>.tab-strip{padding-inline-start:max(0px,calc(var(--strip-safe) + var(--strip-keys) - var(--stage-start)))}
${PANE}:is([data-at-top][data-at-end],${EXPANDED})>.tab-strip{padding-inline-end:max(0px,calc(var(--strip-layout,53px) - var(--stage-end)))}
${STAGE} .tab-workspace[data-split] .tab-sash::before{content:none}
${STAGE} .tab-workspace[data-split] .tab-workspace-panes>.tab-split[data-direction="row"]>.tab-sash{height:calc(100% - var(--foot) + 4px)}
${STAGE} .tab-workspace[data-split] .tab-sash-handle{width:4px;height:44px;border-radius:2px;background:var(--line-strong);box-shadow:none;opacity:0}
${STAGE} .tab-workspace[data-split] .tab-split[data-direction="column"]>.tab-sash>.tab-sash-handle{width:44px;height:4px}
${STAGE} .tab-workspace[data-split] .tab-sash-handle>svg{display:none}
${STAGE} .tab-workspace[data-split] .tab-sash:is(:hover,:focus-visible,.is-dragging)>.tab-sash-handle{opacity:1}
${STAGE} .tab-workspace[data-split] .tab-sash.is-dragging>.tab-sash-handle{background:var(--accent)}
.tab-menu-hint{margin:0;padding:6px 12px 8px;color:var(--muted);font-size:12px}

/* The directory: words in the margin, no ground and no edge of their own. */
${PAGE} .workbench-directory{grid-column:1;grid-row:2;z-index:5;display:none;flex-direction:column;box-sizing:border-box;width:var(--tree-width,228px);min-width:0;min-height:0;margin-bottom:var(--foot);background:none}
${PAGE} .workbench-directory>*{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain}
@media not (forced-colors:active){${PAGE} .workbench-directory>*{scrollbar-width:none}}
${PAGE} .workbench-directory>[hidden]{display:none}
${PAGE} [data-directory="open"]>.workbench-directory{display:flex}
${PAGE} [data-directory="open"]>.immersive-plugin-stage{margin-left:0}
${PAGE} .tree-resizer{grid-column:1;grid-row:2;justify-self:end;display:none;width:10px;margin:0 -5px var(--foot) 0;z-index:6;background:none;cursor:col-resize}
${PAGE} [data-directory="open"]>.tree-resizer{display:block}
${PAGE} .tree-resizer::after{content:"";position:absolute;top:calc(50% - 14px);left:4px;width:3px;height:28px;border-radius:4px;background:var(--line-strong);opacity:0;transition:opacity ${HOVER}}
${PAGE} .tree-resizer:is(:hover,:focus-visible,.is-dragging)::after{opacity:1}
/* The input is centred in the window. The sheet can give way on either side, so measure the
   right inset from the window edge and move the column only as far as the sheet requires. */
${PAGE}{--work-line-width:min(680px,100vw - var(--work-line-sides,432px))}
${SETTINGS},${READING}{
  --reading-width:var(--work-line-width);
  --reading-end:clamp(var(--frame-gap),(100vw - var(--reading-width))/2 - var(--stage-end),100% - var(--reading-width) - var(--frame-gap));
  padding-inline:max(var(--frame-gap),100% - var(--reading-width) - var(--reading-end)) var(--reading-end);
  /* Leave the market's second column room on the right. */
  @media (min-width:761px){
    &.plugin-market-body{padding-inline-end:max(var(--frame-gap),var(--reading-end) + var(--reading-width) - 960px)}
  }
}
${SETTINGS}:is([data-capabilities],:has(>.kit-settings:not([hidden]))){--reading-width:1100px}
${STAGE} .materials-stage-body{max-width:none}
/* Settings have their own list in the same place, in the same quiet words. */
${PAGE} .settings-directory{display:flex;flex-direction:column;box-sizing:border-box;padding:8px 12px 24px 26px;font-size:13px}
/* The list is as long as its rows and the column scrolls it: the panel's own clip would cut the last rows off a short window. */
${PAGE} .settings-directory>.desktop-directory-panel{flex:none;overflow:visible}
${PAGE} .settings-directory .settings-scope-switch{margin:0 0 8px -8px;width:calc(100% + 8px)}
${PAGE} .settings-directory .settings-nav-filter{margin-left:-8px;padding:0 0 6px}
${PAGE} .settings-directory .settings-directory-nav{display:flex;flex-direction:column;align-items:flex-start;gap:0;padding:0;margin:0;overflow:visible}
${PAGE} .settings-directory .settings-directory-group{margin:0;padding:14px 0 0;color:var(--ink);font-size:13px;font-weight:var(--weight-title,600);line-height:28px;letter-spacing:0;text-transform:none}
${PAGE} .settings-directory .mw-dir-row{position:relative;overflow:visible;display:inline-flex;align-items:center;width:auto;max-width:100%;height:auto;min-height:26px;margin:0;padding:0;border:0;border-radius:5px;background:none;box-shadow:none;color:var(--muted);transition:color ${HOVER}}
${PAGE} .settings-directory .settings-directory-group~.mw-dir-row{margin-inline-start:12px;max-width:calc(100% - 12px)}
${PAGE} .settings-directory .mw-dir-row[hidden]{display:none}
${PAGE} .settings-directory .mw-dir-row *{color:inherit;font-weight:inherit}
${PAGE} .settings-directory .mw-dir-row:is(:hover,:focus-visible,[aria-current],.is-selected){background:none;color:var(--ink)}
${PAGE} .settings-directory .mw-dir-row:is([aria-current],.is-selected){font-weight:var(--weight-control,500)}
${PAGE} .settings-directory .mw-dir-row:is([aria-current],.is-selected)::before{content:"";position:absolute;inset-inline-start:-12px;top:50%;width:5px;height:5px;margin-top:-2.5px;border-radius:50%;background:var(--accent)}
/* Where it does not fit it floats over the page: the page blurs and fades under it and its lines come clear one after another
   (docs/design/whole-product; DESIGN.md names this the one blur besides fresh text). Putting it away clears the page again.
   The cover only takes the press that puts it away. */
${PAGE} [data-directory="over"]>.workbench-directory{display:flex;position:absolute;grid-column:1/-1;z-index:33;top:0;bottom:0;left:var(--frame-gap);width:min(280px,calc(100% - 20px))}
${PAGE} [data-directory="over"]>.workbench-directory :is(button,p,a){animation:directory-line var(--dur-move) var(--ease-quint) backwards;animation-delay:calc(min(var(--n,0),16)*14ms)}
@keyframes directory-line{from{opacity:0;filter:blur(6px);transform:translateY(5px)}}
${PAGE} [data-directory="over"]>.workbench-directory [data-redrawn] :is(button,p,a){animation:none}
${STAGE}{transition:filter var(--dur-move) var(--ease-quint),opacity var(--dur-move) var(--ease-quint)}
${PAGE} .immersive-workspace[data-directory="over"]>.immersive-plugin-stage{filter:blur(14px);opacity:.22}
${PAGE} .immersive-sidebar-scrim{position:absolute;z-index:32;grid-area:2/1/3/-1;inset:0;display:block;width:auto;height:auto;padding:0;border:0;background:none;cursor:default}
${PAGE} .immersive-sidebar-scrim[hidden]{display:none}
${PAGE}.is-tab-dragging [data-directory="over"]>:is(.workbench-directory,.immersive-sidebar-scrim){opacity:0;pointer-events:none}
${PAGE}.is-tab-dragging .immersive-workspace[data-directory="over"]>.immersive-plugin-stage{filter:none;opacity:1}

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
${PAGE} .immersive-workspace:not([data-directory="open"]) [data-directory-toggle][data-news]::after{content:"";position:absolute;top:3px;right:3px;width:7px;height:7px;border-radius:50%;background:var(--accent);box-shadow:0 0 0 2px var(--page)}
${PAGE} [data-directory-toggle]{position:relative}
${BAR} .mw-bar-tools{grid-column:3;grid-row:1;box-sizing:border-box;justify-content:flex-end;width:100%;min-width:0;padding:0 10px 11px 8px}
.mw-bar-tool__count{position:absolute;top:0;right:0;min-width:16px;height:16px;padding:0 4px;box-sizing:border-box;border-radius:8px;background:var(--accent);color:var(--paper);font-size:11px;font-weight:600;line-height:16px;text-align:center}
.mw-bar-tool__count[hidden]{display:none}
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
  ${BAR} .mw-return-bar:not([inert]) + .work-line-input .assistant-composer .mw-composer__box:not(:has(.mw-composer__to,.work-item-pill:not([hidden]))){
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
  ${BAR} [data-thread-scope] [data-assistant-island]:has([data-composer-tools-in-add]):not(:has([data-board-open]:not([hidden]))){--capsule-state:0px}
  ${BAR} .work-line-slot:has([data-composer-tools-in-add]) .work-keys{right:calc(anchor(left) + 1px)}
}
${BAR} .work-expand>svg{transition:rotate var(--dur-move) var(--ease-quint)}
${BAR} .work-expand[aria-expanded="true"]>svg{rotate:180deg}
/* While the line is read again the circle's mark is faint; its name and the list it opens say since when. */
${BAR} [data-checking] .mw-capsule__state>svg{opacity:.45}
/* What the circle is about: the card that waits, and the list. */
${BAR} .work-pop{position:absolute;z-index:45;left:0;bottom:calc(100% + 10px);display:flex;flex-direction:column;gap:2px;box-sizing:border-box;width:min(420px,100%);max-height:min(560px,calc(100dvh - var(--bar-h) - 72px));padding:8px;overflow:auto;border-radius:18px;background:var(--popover);box-shadow:var(--lift-3);pointer-events:auto;animation:craft-rise-from-bar var(--dur-move) var(--ease-quint)}
${BAR} .work-pop[hidden]{display:none}
${BAR} .work-pop .work-stack[hidden]{display:none}
.work-pop-all{display:flex;align-items:center;gap:4px;align-self:flex-start;min-height:30px;padding:0 10px;border:0;border-radius:8px;background:none;color:var(--muted);font:inherit;font-size:12px;cursor:pointer}
.work-pop-all:hover{background:var(--nav-hover);color:var(--ink)}
.work-pop-all>svg{width:12px;height:12px}
.work-pop-group>h3{display:flex;align-items:baseline;gap:6px;margin:8px 10px 2px;color:var(--muted);font-size:12px;font-weight:500}
.work-pop-group>h3>small{font-size:11px;font-variant-numeric:tabular-nums}
/* While the conversation is open it is the input's: the circles and the tools step back. */
${BAR} :is(.mw-bar-circles,.mw-bar-tools){transition:opacity ${HOVER},visibility ${HOVER}}
/* Writing in a page, the frame recedes: the top strip, the directory, the blocks on the right, the circles and the tools, until
   the pointer or the focus comes to one (docs/design/whole-product, contextual/bus.ts). The input stays as it is. */
:is(${TOP},${PAGE} .workbench-directory,${PAGE} .mw-side-column .mw-side-block){transition:opacity var(--dur-move) var(--ease-quint)}
html body.immersive-workbench[data-writing]:not(.arrival-page) :is(.workbench-header.immersive-titlebar,.workbench-directory,.mw-side-column .mw-side-block,.workbench-bar .mw-bar-circles,.workbench-bar .mw-bar-tools):not(:hover,:focus-within){opacity:.4}
${BAR} .work-line[data-dialog-open] :is(.mw-bar-circles,.mw-bar-tools){opacity:0;visibility:hidden}
/* The circles' panels. */
.bar-panel{position:absolute;z-index:50;box-sizing:border-box;width:310px;max-width:calc(100vw - 20px);padding:6px;overflow:auto;overscroll-behavior:contain;border-radius:15px;background:var(--popover);color:var(--ink);box-shadow:var(--lift-3);transform-origin:bottom left;animation:craft-rise-from-bar var(--dur-move) var(--ease-quint)}
.bar-panel[hidden]{display:none}
.bar-panel hr{margin:6px 4px;border:0;border-top:1px solid var(--line)}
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
.jot__hint{display:block;margin-top:6px;color:var(--muted);font-size:12px;line-height:1.6}
.project-panel-waiting{color:var(--amber)!important}
.project-panel-waiting[hidden]{display:none}
.project-panel-matters{display:flex;flex-direction:column;padding-inline-start:18px}
.mw-account-count{flex:none;min-width:18px;height:18px;padding:0 5px;box-sizing:border-box;border-radius:9px;background:var(--amber-soft);color:var(--amber);font-size:11px;font-weight:600;line-height:18px;text-align:center}
.mw-account-count[hidden]{display:none}
/* Plugins: tiles four across; a word turns them into rows, the ones not added yet among them. */
.bar-panel--plugins{width:364px;padding:8px}
.plugin-panel-find{position:relative;display:flex;align-items:center}
.plugin-panel-find>svg{position:absolute;left:11px;width:15px;height:15px;color:var(--muted);pointer-events:none}
.plugin-panel-find>.mw-input{width:100%;height:38px;padding-inline-start:34px;border-radius:10px}
.plugin-panel-head{display:flex;align-items:baseline;justify-content:space-between;gap:12px;margin:13px 8px 5px;color:var(--muted);font-size:12px}
.plugin-panel-head[hidden]{display:none}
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
.bar-panel--plugins :is(.plugin-rail-ops,.plugin-rail-hint,.plugin-rail-confirm){display:none}
.bar-panel--plugins[data-finding] .plugin-rail-items{grid-template-columns:minmax(0,1fr);margin-top:8px}
.bar-panel--plugins[data-finding] .plugin-rail-tile{display:flex;align-items:center;gap:6px;padding-inline-end:6px;border-radius:10px}
.bar-panel--plugins[data-finding] .plugin-rail-tile[hidden]{display:none}
.bar-panel--plugins[data-finding] .plugin-rail-tile:is(:hover,:focus-within){background:var(--nav-hover)}
.bar-panel--plugins[data-finding] .plugin-rail-item{flex:1 1 auto;display:grid;grid-template-columns:34px minmax(0,1fr);grid-template-rows:auto auto;justify-items:start;column-gap:10px;row-gap:1px;padding:7px 8px;background:none;text-align:start}
.bar-panel--plugins[data-finding] .plugin-rail-item>:is(svg,img){grid-row:1/-1;align-self:center;width:34px;height:34px;padding:9px;border-radius:10px}
.bar-panel--plugins[data-finding] .plugin-rail-item>img{padding:0}
.bar-panel--plugins[data-finding] .plugin-rail-hint{display:block;max-width:100%;${ELLIPSIS};color:var(--muted);font-size:12px}
.bar-panel--plugins[data-finding] .plugin-rail-tile.is-confirming .plugin-rail-hint{display:none}
.bar-panel--plugins[data-finding] .plugin-rail-tile.is-confirming .plugin-rail-confirm{display:block;grid-column:2;max-width:100%;${ELLIPSIS};color:var(--red);font-size:12px}
.bar-panel--plugins[data-finding] .plugin-rail-ops{display:flex;flex:none;gap:4px}
.bar-panel--plugins .plugin-rail-ops>.mw-btn{width:30px;min-width:30px;height:30px;min-height:30px}
.bar-panel--plugins .plugin-rail-tile.is-available .rail-beside,.bar-panel--plugins .plugin-rail-tile.is-available .plugin-toggle-remove,.bar-panel--plugins .plugin-rail-tile:not(.is-available) .plugin-toggle-add{display:none}
.bar-panel--plugins .plugin-rail-tile:not(.is-available) .plugin-toggle{color:var(--red)}
.bar-panel--plugins .plugin-rail-tile.is-busy{opacity:.6;pointer-events:none}
.plugin-panel-extend{display:flex;flex-direction:column;margin-top:6px;padding-top:6px;box-shadow:inset 0 1px 0 var(--line)}
.plugin-rail-update-count{flex:none;min-width:18px;height:18px;padding:0 5px;box-sizing:border-box;border-radius:9px;background:var(--accent-soft);color:var(--accent);font-size:11px;line-height:18px;text-align:center}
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
  ${SETTINGS},${READING}{padding-inline:calc(var(--phone-input-inset) - var(--phone-sheet-inset))}
  ${READING}.sessions-axis{padding-inline:16px}
  html body[data-side-open=true].immersive-workbench:not(.arrival-page) .immersive-workspace[data-workspace]>.immersive-plugin-stage{
    margin-bottom:calc(var(--bar-h) + var(--side-sheet-h) + 8px);
    & ${FOOT}{border-radius:18px;clip-path:none}
    & ${FOOT}::before{content:none}
    & ${FOOT}>*{bottom:0;border-radius:18px;mask-image:none}
  }
  ${BAR} .work-line-row{grid-template-columns:auto minmax(0,1fr);padding:6px var(--phone-input-inset) 12px}
  ${BAR} .mw-bar-circles{justify-self:start;margin:0 0 8px 4px}
  ${BAR} [data-bar-menu="publish"]{order:0}
  ${BAR} .mw-bar-tools{grid-column:2;padding:0 4px 8px}
  ${BAR} .work-line-slot{grid-column:1/-1;grid-row:2}
  ${BAR} .mw-bar-tool[data-side-more]{width:44px;height:44px;border-radius:50%;background:var(--paper);color:var(--ink-soft);box-shadow:var(--lift-1)}
  .bar-panel{width:calc(100vw - 22px)}
  .bar-panel :is(.mw-menu__item,button,input){min-height:44px}
}
@media (pointer:coarse){
  ${TOP} .mw-btn,${PAGE} .tab-strip .tab-item,${PAGE} .tab-strip .tab-add-button{min-height:44px}
  ${TOP} .mw-btn,${PAGE} .tab-strip .tab-add-button{min-width:44px}
  ${TOP} :is(.titlebar-start,.titlebar-layout) .mw-btn{width:44px;height:44px}
  .bar-panel--plugins .plugin-rail-ops>.mw-btn{width:44px;min-width:44px;height:44px;min-height:44px}
  .bar-panel :is(.mw-menu__item,button,input){min-height:44px}
  /* A tab's close mark stays small; a finger reaches it through the ring around it. */
  ${PAGE} .tab-strip :is(.tab-item .tab-item-close,.tab-view-chip .tab-view-chip-close){position:relative;width:24px;height:24px}
  ${PAGE} .tab-strip .tab-item .tab-item-close{margin-right:-8px}
  ${PAGE} .tab-strip :is(.tab-item .tab-item-close,.tab-view-chip .tab-view-chip-close)::after{content:"";position:absolute;inset:-10px}
  ${PAGE}{--strip-keys:144px}
}
@media ${PHONE} and (pointer:coarse){${PAGE} .tab-workspace[data-split]{--strip-keys:44px}}
@media (prefers-reduced-motion:reduce){
  :is(.bar-panel,.work-pop),${PAGE} .workbench-directory *{animation:none!important}
  ${STAGE},:is(${TOP},${PAGE} .workbench-directory,${PAGE} .mw-side-column .mw-side-block){transition:none}
}
`;
/** The sheet as the page gets it: comments and source indentation stay in source. */
export const WORKBENCH_FRAME_PAGE_STYLES = SHEET.replace(/\/\*[\s\S]*?\*\/\s*/g, "").replace(/\n\s*/g, "");
