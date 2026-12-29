/** A small right-aligned source and a name on the same baseline, like the project list. */
export const SKILL_READING_STYLES = `
:is(body.project-preferences-page,.settings-stage) .settings-content > .settings-document:is(.kit-settings,.prompt-settings),
body.immersive-workbench .settings-stage .settings-document:is(.kit-settings,.prompt-settings),
.settings-document:is(.kit-settings,.prompt-settings) { width: 100%; max-width: 1100px; }
.kit-detail .mw-list-detail__trail { position: sticky; top: 0; z-index: 1; margin: 0; padding: 4px 0; background: var(--paper); border: none; }
.kit-detail .mw-list-detail__trail .mw-list-detail__up { box-shadow: none; border-color: transparent; }
.kit-detail .mw-list-detail__trail .mw-list-detail__up:not(:hover) { background: none; }
.prompt-settings { container: kit / inline-size; }
.prompt-settings .mw-list-detail__trail { display: flex; align-items: center; gap: 8px; }
.prompt-settings .mw-list-detail__path { display: flex; margin: 0; padding: 0; list-style: none; color: var(--muted); font-size: 12px; }
.prompt-settings-body { position: relative; min-width: 0; scroll-margin-block-start: 12px; }
.prompt-settings .prompt-role-focus { flex-wrap: wrap; background: transparent; padding-inline: 0; }
.prompt-settings-body > h2 { font-size: 14px; font-weight: var(--weight-control); margin: 36px 0 0; }
.prompt-settings-body > h2 + .kit-rows.skill-grid { margin-block-start: 12px; }
.prompt-settings.prompt-reading > :is(.settings-heading,.prompt-settings-tools,.prompt-settings-foot), .prompt-settings .prompt-editor [hidden] { display: none; }
.prompt-settings .kit-detail { display: grid; grid-template-columns: minmax(0,1fr); gap: 10px; min-width: 0; align-content: start; overflow-wrap: anywhere; }
.prompt-settings .prompt-editor > .mw-btn { justify-self: start; }
.prompt-settings .kit-detail h3 { margin: 16px 0 0; font-size: clamp(22px,2.5cqi,28px); font-weight: 500; line-height: 1.4; }
.prompt-settings .prompt-editor { min-width: 0; margin-block-start: 16px; grid-template-columns: minmax(0,1fr); }
.kit-rows.skill-grid { margin-block: clamp(20px,3.6cqi,46px) 24px; }
.kit-motion { position: absolute; inset: 0; pointer-events: none; z-index: 1; overflow-x: clip; }
.kit-motion > span { position: absolute; transform-origin: left top; overflow-wrap: anywhere; }
.kit-reader { display: grid; grid-template-columns: minmax(0, 36fr) minmax(0, 64fr); align-items: start; gap: clamp(28px,5cqi,64px); overflow-x: clip; }
.kit-rail { display: flex; flex-direction: column; position: sticky; top: 6px; height: max(184px,calc(var(--settings-view-h, 100dvh) - 200px)); max-height: 100%; overflow: auto; overscroll-behavior: contain; min-width: 0; padding: 4px; scroll-padding-block: 28px; }
.kit-rail[data-overflow-fade][data-more] { --mw-fd: to bottom; }
@media not (forced-colors: active) { .kit-rail { scrollbar-width: none; } }
.kit-rail > :first-child { margin-block-start: auto; }
.kit-rail > :last-child { margin-block-end: auto; }
.kit-rail > button { flex: none; display: grid; grid-template-columns: minmax(0, 29%) minmax(0,1fr); gap: clamp(12px,2.2cqi,28px); align-items: baseline; min-height: 46px;
  text-align: start; border: 0; padding: 9px 0; background: none; cursor: pointer; font: inherit; color: color-mix(in srgb, var(--ink) var(--depth,48%), var(--paper)); }
.kit-rail > :is(:has(+ * + [aria-current]),[aria-current] + * + *) { --depth: 54%; }
.kit-rail > :is(:has(+ [aria-current]),[aria-current] + *) { --depth: 60%; }
.kit-rail small { color: var(--muted); text-align: end; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: clamp(12px,1.22cqi,13px); line-height: 1.5; letter-spacing: .025em; }
.kit-rail strong { font-size: clamp(18px,2.12cqi,24px); font-weight: 460; line-height: 1.35; overflow-wrap: anywhere; }
.kit-rail > button:is([aria-current],:focus-visible) { color: var(--ink); }
.kit-rail > [aria-current] small { color: var(--ink-soft); }
.kit-rail > button:focus-visible { outline: var(--focus-stroke); outline-offset: 1px; border-radius: var(--r-row); }
.kit-word { display: inline-block; max-width: 100%; }
.kit-letter { display: inline-block; font-style: normal; }
.kit-rail > [aria-current] .kit-letter, .kit-row:focus-visible .kit-letter { transform: translateX(calc(var(--i) * .07em)); }
@media (hover:hover) {
  .kit-rail > button:hover:not([aria-current],:focus-visible) { --depth: 77%; }
  .kit-row:hover .kit-letter { transform: translateX(calc(var(--i) * .07em)); }
}
@media (prefers-reduced-motion:no-preference) {
  .kit-rail > button, .kit-rail small { transition: color var(--dur-arrive) var(--ease-quint); }
  .kit-letter { transition: transform var(--dur-arrive) var(--ease-quint); }
}
@media (forced-colors: active) { .kit-rail > [aria-current] strong { text-decoration: underline; } }
@container kit (max-width: 820px) {
  .kit-rail > button { grid-template-columns: minmax(0,1fr); padding-block: 8px; gap: 3px; }
  .kit-rail small { text-align: start; order: 1; }
}
@container kit (max-width: 620px) { .kit-reader { grid-template-columns: minmax(0,1fr); gap: 0; } .kit-rail { display: none; } }
`;
