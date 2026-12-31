/** The whole area is a hit target. Whitespace and the name do the grouping, as on the project chooser. */
export const SKILL_CARD_STYLES = `
.skill-grid { display: grid; grid-template-columns: repeat(4,minmax(0,1fr)); gap: clamp(24px,4cqi,54px) clamp(22px,3.4cqi,46px); padding: 0; margin: 0; list-style: none; }
.skill-grid > li { min-width: 0; }
.skill-tile { display: flex; width: 100%; height: 100%; position: relative; padding: 0; border: 0; background: none; min-width: 0; font: inherit;
  text-align: start; color: var(--ink); cursor: pointer; }
.skill-tile:focus-visible, .skill-tile:has(:focus-visible) { outline: var(--focus-stroke); outline-offset: 3px; border-radius: var(--r-row); }
.skill-tile:is(:disabled,:has(input:disabled)) { cursor: default; opacity: .62; }
.skill-face { display: flex; flex-direction: column; width: 100%; min-width: 0; padding: 14px 0; gap: 10px; overflow-wrap: anywhere; box-sizing: border-box; }
.skill-face__top, .skill-face__foot, .skill-strip { display: flex; gap: 8px; align-items: center; }
.skill-face__top, .skill-face__foot { color: var(--muted); font-size: 12px; line-height: 1.5; }
.skill-face__top { min-width: 0; }
.skill-face__top > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.skill-face__top kbd, .kit-shortcuts kbd { background: transparent; border: 0; padding: 0; box-shadow: none; font: inherit; font-variant-numeric: tabular-nums; letter-spacing: .06em; }
.skill-face__top kbd { margin-inline-end: 3px; }
.skill-face > strong { font-weight: 460; font-size: clamp(19px,2.05cqi,24px); line-height: 1.4; overflow-wrap: anywhere; }
.skill-face > small { display: -webkit-box; overflow: hidden; -webkit-line-clamp: 3; -webkit-box-orient: vertical; font-size: 14px; line-height: 1.75; color: var(--ink-soft); }
.skill-face__foot { margin-block-start: auto; padding-top: 4px; flex-wrap: wrap; }
.skill-face__foot :is(.mw-badge,.mw-status) { padding: 0; background: none; border: 0; box-shadow: none; }
.skill-face__foot > svg { width: 15px; height: 15px; flex: none; }
.skill-tile:is([aria-pressed=true],:has(input:checked)) :is(.skill-face__name,.skill-face__foot) { color: var(--accent-strong); font-weight: var(--weight-title); }
.skill-strip { flex-wrap: wrap; min-width: 0; }
.skill-strip > button, .skill-strip > button > span { max-width: 100%; overflow-wrap: anywhere; white-space: normal; }
.skill-strip > button > svg { flex: none; }
@media (hover:hover) {
  .skill-tile:not(:disabled,:has(input:disabled)):hover :is(.skill-face__top,.skill-face__foot,.skill-face__summary) { color: var(--ink); }
  .kit-rows:has(.kit-row:hover) .kit-row:not(:hover,:focus-visible,[aria-pressed=true]) .skill-face__name { color: var(--ink-soft); }
}
@media (prefers-reduced-motion:no-preference) {
  .skill-face :is(strong,small,.skill-face__top,.skill-face__foot) { transition: color var(--dur-move) var(--ease-quint); }
}
@container kit (max-width: 860px) { .skill-grid { grid-template-columns: repeat(3,minmax(0,1fr)); } }
@container kit (max-width: 620px) {
  .skill-grid { grid-template-columns: repeat(2,minmax(0,1fr)); gap: 18px 22px; }
  .skill-face { padding: 10px 0; gap: 8px; }
  .skill-face > strong { font-size: 18px; }
  .skill-face > small { font-size: 13px; }
}
@container kit (max-width: 360px) { .skill-grid { grid-template-columns: minmax(0,1fr); } }
@media (pointer:coarse) { .skill-face__top kbd, .kit-pager .kit-shortcuts { display: none; } .skill-strip > button { min-height: 44px; } }
`;
