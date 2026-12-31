/** A small right-aligned source and a name on the same baseline, like the project list. */
export const SKILL_READING_STYLES = `
:is(body.project-preferences-page,.settings-stage) .settings-content > .settings-document:is(.kit-settings,.prompt-settings),
body.immersive-workbench .settings-stage .settings-document:is(.kit-settings,.prompt-settings),
.settings-document:is(.kit-settings,.prompt-settings) { width: 100%; max-width: 1100px; }
.kit-detail .mw-list-detail__trail { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 10px; position: sticky; top: 0; z-index: 1; margin: 0; padding: 4px 0; background: var(--paper); border: none; }
.kit-detail .mw-list-detail__trail .mw-list-detail__up { margin-inline-start: -8px; box-shadow: none; border-color: transparent; }
.kit-detail .mw-list-detail__trail .mw-list-detail__up:not(:hover) { background: none; }
.prompt-settings,.kit-settings { container: kit / inline-size; }
.kit-toolbar, .kit-tools, .kit-io, .kit-toolbar > .settings-page-heading, .kit-reading-controls, .kit-pager, .kit-pager > div, .kit-loadout { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; min-width: 0; }
.kit-toolbar { margin: 0 0 20px; }
.kit-toolbar > .settings-page-heading { margin: 0 auto 0 0; padding: 0; }
.kit-toolbar > .settings-page-heading h1 { margin: 0; }
.kit-toolbar [data-kit-count] { color: var(--muted); font-size: 14px; font-variant-numeric: tabular-nums; }
.kit-search { position: relative; display: inline-flex; align-items: center; flex: 1 1 190px; min-width: 0; max-width: 300px; }
.kit-search > svg { position: absolute; left: 10px; width: 16px; height: 16px; color: var(--muted); pointer-events: none; }
.kit-toolbar .kit-search input.mw-input { width: 100%; padding-left: 34px; }
.kit-tools { margin: 0 0 16px; gap: 4px; }
.kit-states { display: flex; flex-wrap: wrap; align-items: center; gap: 0 clamp(12px,2cqi,24px); min-width: 0; }
.kit-states > button { border: none; color: var(--muted); background: none; padding: 9px 0; cursor: pointer; font: inherit; font-size: 13px; }
.kit-states > button:hover { color: var(--ink); }
.kit-states > button[aria-pressed=true] { color: var(--ink); font-weight: var(--weight-title); }
.kit-states > button:focus-visible { outline: var(--focus-stroke); outline-offset: 3px; }
.kit-toolbar .settings-page-heading .settings-heading-title { display: contents; }
.kit-toolbar [data-kit-count] { order: -1; }
.kit-toolbar .settings-page-heading h1 { order: -2; }
:is(.kit-settings,.prompt-settings) :is(.kit-tools > .mw-btn, .kit-pager .mw-btn) {
  box-shadow: none; border-color: transparent;
  &:not(:hover) { background: transparent; }
}
.kit-spacer { flex: 1 1 auto; }
.kit-pager, .kit-loadout { justify-content: space-between; }
.kit-pager { margin-top: 18px; color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.kit-pager > div { margin-inline-start: auto; }
.kit-pager button > svg { width: 15px; height: 15px; }
@container kit (max-width: 620px) {
  .kit-toolbar { gap: 8px; }
  .kit-toolbar .kit-search { order: 4; max-width: none; flex-basis: 100%; }
  .kit-tools { flex-wrap: wrap; }
  .kit-states { flex-basis: 100%; }
  .kit-pager .kit-shortcuts { display: none; }
}
.prompt-settings .mw-list-detail__path { display: flex; margin: 0; padding: 0; list-style: none; color: var(--muted); font-size: 12px; }
.prompt-settings-body { position: relative; min-width: 0; scroll-margin-block-start: 12px; }
.prompt-settings .prompt-role-focus { flex-wrap: wrap; background: transparent; padding-inline: 0; }
.prompt-settings .prompt-settings-foot { max-width: 72ch; line-height: 1.65; }
@media (pointer:coarse) { .kit-states > button, .prompt-settings .kit-pager button { min-height: 44px; min-width: 44px; } }
.prompt-settings.prompt-reading > :is(.kit-toolbar,.kit-tools,.prompt-settings-foot), .prompt-settings .prompt-editor [hidden] { display: none; }
.kit-reader .kit-detail, .kit-prompt-editor { display: grid; grid-template-columns: minmax(0,1fr); gap: 22px; min-width: 0; align-content: start; overflow-wrap: anywhere; scroll-margin-block-start: 12px; }
.kit-detail :is(.kit-heading, .capability-detail > header), .kit-detail > header { display: grid; gap: 8px; min-width: 0; }
.kit-detail .kit-heading { grid-template-columns: minmax(0,1fr) auto; align-items: center; }
.kit-detail .kit-heading > :is(.kit-source,p) { grid-column: 1 / -1; }
.kit-detail :is(.kit-heading,header) > h3 { width: fit-content; max-width: 100%; min-width: 0; margin: 0; font-size: clamp(23px,2.5cqi,28px); font-weight: 500; line-height: 1.4; text-wrap: pretty; }
@media (pointer: coarse) {
  /* Reserve the same first line whether or not this title has a 44px action beside it. */
  .kit-detail :is(.kit-heading,header) > h3 { min-height: 44px; align-content: center; }
}
.kit-detail header > h3:focus-visible { outline-offset: 3px; border-radius: var(--r-row); }
.kit-detail .kit-source { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 10px; margin: 0; color: var(--muted); font-size: 13px; line-height: 1.6; }
.kit-heading .kit-source > * + span::before, .capability-detail-meta > span + span::before { content: "·"; margin-inline-end: 10px; color: var(--faint); }
.kit-detail header .kit-description { font-size: 14px; line-height: 1.75; color: var(--ink-soft); margin: 0; max-width: 68ch; }
.kit-detail :is(.settings-markdown, .skill-full-text) { font-size: 15px; line-height: 1.8; color: var(--ink); max-width: 69ch; }
.kit-detail .settings-markdown :is(p, li) { font-size: inherit; line-height: inherit; color: inherit; }
.kit-detail .settings-markdown > :last-child { margin-bottom: 0; }
.kit-detail .settings-markdown > :first-child { margin-top: 0; }
.kit-detail .settings-markdown p { text-wrap: pretty; }
.kit-detail .prompt-passage > span::after { content: ""; display: block; height: 1em; }
.kit-detail pre.skill-full-text { font: 13px/1.75 var(--font-mono); max-width: 100%; margin: 0; }
.kit-detail :is(.prompt-editor,.kit-prompt-form) { min-width: 0; grid-template-columns: minmax(0,1fr); }
.kit-detail :is(.prompt-editor,.kit-prompt-form) textarea { width: 100%; min-height: clamp(16em, 42dvh, 32em); font-size: 14px; line-height: 1.8; }
@media (pointer:coarse) { .kit-detail .mw-btn { min-height: 44px; min-width: 44px; } }
.kit-rows.skill-grid { margin-block: clamp(20px,3.6cqi,46px) 24px; }
.kit-motion { position: absolute; inset: 0; pointer-events: none; z-index: 1; overflow-x: clip; }
.kit-motion > span { position: absolute; transform-origin: left top; overflow-wrap: anywhere; }
.kit-reader { display: grid; grid-template-columns: minmax(0, 36fr) minmax(0, 64fr); align-items: start; gap: clamp(28px,5cqi,64px); }
/* Keep the grid action on the names' axis, outside the scrolling and fading list. */
.kit-index, .kit-rail > :is(button,a) { display: grid; grid-template-columns: minmax(0, 29%) minmax(0,1fr); column-gap: clamp(12px,2.2cqi,28px); }
.kit-index { position: sticky; top: 0; min-width: 0; padding-inline: 4px; row-gap: 4px; }
.kit-index .kit-overview { grid-column: -2; justify-self: start; margin-inline-start: calc(7px - var(--compact-h) / 2); color: var(--ink-soft); }
.kit-index .kit-overview svg { width: 18px; height: 18px; }
.kit-index .kit-overview:is(:hover,:focus-visible) { color: var(--ink); }
.kit-rail { grid-column: 1 / -1; margin-inline: -4px; display: flex; flex-direction: column; max-height: max(184px,calc(var(--settings-view-h, 100dvh) - 200px)); overflow: auto; overscroll-behavior: contain; min-width: 0; padding: 4px; scroll-padding-block: 28px; }
@container kit (width > 620px) {
  .kit-reader > .kit-detail:not(:has([data-up-entry])) { padding-block-start: calc(var(--compact-h) + 12px); }
  .kit-reader > .kit-detail > .mw-list-detail__trail:not(:has([data-up-entry])) { display: none; }
}
.kit-rail[data-overflow-fade][data-more] { --mw-fd: to bottom; }
@media not (forced-colors: active) { .kit-rail { scrollbar-width: none; } }
.kit-rail > :is(button,a) { flex: none; align-items: baseline; min-height: 46px;
  text-align: start; text-decoration: none; border: 0; padding: 9px 0; background: none; cursor: pointer; font: inherit; color: color-mix(in srgb, var(--ink) var(--depth,48%), var(--paper)); }
.kit-rail > [data-kit-v]:has(+ * + [aria-current]), .kit-rail > [aria-current] + * + [data-kit-v] { --depth: 54%; }
.kit-rail > [data-kit-v]:has(+ [aria-current]), .kit-rail > [aria-current] + [data-kit-v] { --depth: 60%; }
.kit-rail small { color: var(--muted); text-align: end; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: clamp(12px,1.22cqi,13px); line-height: 1.5; letter-spacing: .025em; }
.kit-rail strong { font-size: clamp(15px,1.62cqi,18px); font-weight: 400; line-height: 1.45; overflow-wrap: anywhere; }
.kit-rail > [aria-current] strong { font-weight: 500; font-size: clamp(17px,1.9cqi,21px); }
.kit-rail > :not([aria-current],:hover,:focus-visible) small:not([data-group-start]) { opacity: 0; }
.kit-rail > :is(button,a):is([aria-current],:focus-visible) { color: var(--ink); }
.kit-rail > [aria-current] small { color: var(--ink-soft); }
.kit-rail > :is(button,a):focus-visible { outline: var(--focus-stroke); outline-offset: 1px; border-radius: var(--r-row); }
.kit-word { display: inline-block; max-width: 100%; }
.kit-letter { display: inline-block; font-style: normal; }
.kit-rail > [aria-current] .kit-letter, .kit-row:focus-visible .kit-letter { transform: translateX(calc(var(--i) * .07em)); }
@media (hover:hover) {
  .kit-rail > :is(button,a):hover:not([aria-current],:focus-visible) { --depth: 77%; }
  .kit-row:hover .kit-letter { transform: translateX(calc(var(--i) * .07em)); }
}
@media (prefers-reduced-motion:no-preference) {
  .kit-rail > :is(button,a), .kit-rail small { transition: color var(--dur-arrive) var(--ease-quint); }
  .kit-letter { transition: transform var(--dur-arrive) var(--ease-quint); }
}
@media (forced-colors: active) { .kit-rail > [aria-current] strong { text-decoration: underline; } }
@container kit (max-width: 820px) {
  .kit-index, .kit-rail > :is(button,a) { grid-template-columns: minmax(0,1fr); }
  .kit-rail > :is(button,a) { padding-block: 8px; gap: 3px; }
  .kit-rail small { text-align: start; order: 1; }
  .kit-rail > :not([aria-current]) small:not([data-group-start]) { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
}
@container kit (max-width: 620px) { .kit-reader { grid-template-columns: minmax(0,1fr); gap: 0; } .kit-index { display: none; } }
`;
