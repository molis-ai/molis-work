/** Skill choices in a role drawer and cards in Settings share the same shape and selection states. */
export const SKILL_CARD_STYLES = `
.skill-grid { display: grid; grid-template-columns: repeat(4, minmax(0,1fr)); grid-auto-flow: row dense; gap: 16px 14px; padding: 0; margin: 0; list-style: none; }
.skill-grid > li { min-width: 0; }
.skill-tile { --edge: var(--line-strong); filter: drop-shadow(0 2px 2px color-mix(in srgb, var(--ink) 4%, transparent)); --rim: 1px; --cut: polygon(0 0,calc(100% - 16px) 0,100% 16px,100% 100%,12px 100%,0 calc(100% - 12px));
  display: flex; width: 100%; height: 100%; position: relative; isolation: isolate; padding: 0; border: 0; font: inherit; text-align: start;
  color: var(--ink); background: transparent; cursor: pointer; min-width: 0; transition: transform var(--dur-hover) var(--ease-quint); }
.skill-tile::before, .skill-face::before { content: ""; position: absolute; inset: 0; background: var(--edge); border-radius: 8px; clip-path: var(--cut); z-index: -1; }
.skill-face::before { inset: var(--rim); background: var(--paper); border-radius: 7px; }
.skill-tile:hover { --edge: var(--ink-soft); }
.skill-tile:is([aria-pressed=true],:has(input:checked)) { --rim: 2px; --edge: var(--accent); }
.skill-tile:focus-visible, .skill-tile:has(:focus-visible) { outline: var(--focus-stroke); outline-offset: 3px; border-radius: 8px; }
.skill-tile:is(:disabled,:has(input:disabled)) { cursor: default; opacity: .62; }
.skill-face { display: flex; flex-direction: column; overflow-wrap: anywhere; width: 100%; min-width: 0; box-sizing: border-box; min-height: 220px; padding: 17px 16px; gap: 10px; }
.skill-face__top, .skill-face__foot, .skill-strip { display: flex; gap: 8px; align-items: center; }
.skill-face__top, .skill-face__foot { justify-content: space-between; font-size: 12px; color: var(--ink-soft); line-height: 1.5; }
.skill-face__top { --tag: var(--accent); margin-bottom: 18px; min-height: 22px; }
.skill-face:is([data-tone=project],[data-tone=tool],[data-tone=method]) .skill-face__top { --tag: var(--amber); }
.skill-face:is([data-tone=mine],[data-tone=role],[data-tone=mcp]) .skill-face__top { --tag: var(--green); }
.skill-face__top > span { color: var(--tag); display: block; text-overflow: ellipsis; white-space: nowrap; overflow: hidden; }
.skill-face__top > span::before { content: ""; display: inline-block; margin: 0 9px 1px 3px; width: 8px; height: 8px; background: currentColor; transform: rotate(45deg); outline: 1px solid; outline-offset: 2px; }
.skill-face:is([data-tone=tool],[data-tone=project],[data-tone=method]) .skill-face__top > span::before { outline: none; width: 4px; height: 12px; transform: skew(-24deg); box-shadow: 6px 0 currentColor; margin: 0 14px -1px 2px; }
.skill-face:is([data-tone=role],[data-tone=mine],[data-tone=mcp]) .skill-face__top > span::before { transform: none; outline-offset: 1px; box-shadow: 3px 3px currentColor; }
.skill-grid kbd, .kit-pager kbd { display: inline-grid; place-items: center; min-width: 18px; height: 20px; border-radius: 4px; box-shadow: inset 0 0 0 1px var(--line), 0 1px var(--line); font: 11px var(--font-mono); color: var(--muted); }
.skill-face > strong { color: var(--ink); font-size: 18px; line-height: 1.45; font-weight: var(--weight-title,600); }
.skill-face > small { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; color: var(--muted); font-size: 13px; line-height: 1.7; }
.skill-face__foot { margin-top: auto; padding-top: 10px; }
.skill-face__foot > svg { width: 15px; height: 15px; flex: none; }
.skill-tile:is([aria-pressed=true],:has(input:checked)) .skill-face__foot { color: var(--accent); }
.skill-tile:is([aria-pressed],:has(input)) .skill-face__foot > svg { padding: 6px; box-sizing: content-box; background: var(--surface-soft); border-radius: 50%; }
.skill-tile:is([aria-pressed=true],:has(input:checked)) .skill-face__foot > svg { background: var(--accent); color: var(--paper); }
.skill-strip { flex-wrap: wrap; min-width: 0; }
.skill-strip > button, .skill-strip > button > span { max-width: 100%; overflow-wrap: anywhere; white-space: normal; }
.skill-strip > button > svg { flex: none; }
@media (hover:hover) and (prefers-reduced-motion:no-preference) {
  .skill-tile:not(:disabled):hover { transform: translateY(-2px); }
}
@container kit (max-width: 680px) { .skill-grid { grid-template-columns: repeat(3,minmax(0,1fr)); } }
@container kit (max-width: 520px) { .skill-grid { grid-template-columns: repeat(2,minmax(0,1fr)); gap: 12px; } .skill-face { padding: 14px; min-height: 194px; } .skill-face > strong { font-size: 16px; } .skill-face__top { margin-bottom: 6px; } }
@container kit (max-width: 300px) { .skill-grid { grid-template-columns: minmax(0,1fr); } .skill-face { min-height: 148px; } }
@media (pointer:coarse) { .skill-face__top > kbd, .kit-pager .kit-shortcuts { display: none; } .skill-strip > button { min-height: 44px; } }
`;
