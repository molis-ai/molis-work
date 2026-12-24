import { SETUP_PART_STYLES } from "./setup-parts.js";

/**
 * Saving a project as a setup (118-4): the workbench steps back and lets go of what is in it, so what is left standing is what will be saved.
 * The sheet comes with its program, the first time the person opens it.
 */
export const SETUP_SAVE_STYLES = `${SETUP_PART_STYLES}
  body.immersive-workbench .app[data-setup-save] { position: relative; overflow: hidden; }
  .app[data-setup-save] > .immersive-workspace { transform-origin: 0 50%; transition: transform var(--dur-arrive) var(--ease-quint), border-radius var(--dur-arrive) var(--ease-quint), box-shadow var(--dur-arrive) var(--ease-quint); }
  /* The form is gone before the workbench is back over its place. */
  .app[data-setup-save="closing"] > .immersive-workspace { transition-delay: var(--dur-press); }
  .app[data-setup-save="open"] { background: color-mix(in srgb, var(--ink) 5%, var(--paper)); }
  .app[data-setup-save="open"] > .immersive-workspace { transform: translate(5%, -5%) scale(.47); border-radius: 38px; background: var(--paper); box-shadow: 0 0 0 2px var(--line), var(--lift-3); overflow: hidden; }
  .app[data-setup-save] :is(.workbench-bar, .workbench-directory, [data-side-panel], .tree-resizer, .titlebar-start, .titlebar-layout) { transition: opacity var(--dur-move) var(--ease-quint); }
  .app[data-setup-save="open"] :is(.workbench-bar, .workbench-directory, [data-side-panel], .tree-resizer, .titlebar-start, .titlebar-layout) { opacity: 0; }
  .app[data-setup-save] .tab-pane > * { transition: opacity var(--dur-move) var(--ease-quint); }
  .app[data-setup-save="open"] .tab-pane > :not(.tab-strip) { opacity: 0; }
  /* The tabs stay as the places they are; what they are called goes with the content. The size of a pane's name is for a workbench drawn at half its size and less. */
  .app[data-setup-save="open"] .tab-item { background: none !important; box-shadow: none !important; }
  .app[data-setup-save="open"] :is(.tab-item svg, .tab-item button:not(.tab-item-trigger), [data-tab-add]) { opacity: 0; }
  .app[data-setup-save="open"] .tab-item-name { border-radius: 7px; background: var(--rail); color: transparent !important; }
  .app[data-setup-save] .tab-pane::after { content: attr(data-setup-shown); position: absolute; inset: 0; display: grid; place-items: center; padding: 24px; color: var(--ink); font-size: 44px; font-weight: var(--weight-title, 650); letter-spacing: -.02em; text-align: center; opacity: 0; pointer-events: none; transition: opacity var(--dur-move) var(--ease-quint); }
  .app[data-setup-save="open"] .tab-pane::after { opacity: 1; }
  .app[data-setup-save="open"].is-bare .tab-pane::after { opacity: .16; }
  .app[data-setup-save="open"].is-one :is(.tab-pane:not(:first-of-type), .tab-split) { opacity: .16; }
  .su-save { position: absolute; inset: 0; z-index: 60; pointer-events: none; animation: su-in var(--dur-arrive) var(--dur-press) var(--ease-quint) both; }
  .su-save.is-leaving { animation: su-out var(--dur-press) var(--ease-quint) both; }
  @keyframes su-in { from { opacity: 0; transform: translateX(26px); } }
  @keyframes su-out { to { opacity: 0; transform: translateX(16px); } }
  .su-save__held { position: absolute; left: 5%; top: calc(68.5% + 20px); width: 47%; max-height: 24%; overflow: hidden; display: flex; flex-wrap: wrap; gap: 6px 18px; margin: 0; padding: 0; list-style: none; color: var(--ink-soft); font-size: 13px; }
  .su-save__held li { display: inline-flex; align-items: center; gap: 7px; transition: opacity var(--dur-move) var(--ease-quint); }
  .su-save__held li.is-out { opacity: .16; }
  .su-save__held svg { width: 14px; height: 14px; color: var(--muted); }
  .su-save__form { position: absolute; right: 6%; top: 26%; width: min(340px, 36%); max-height: calc(74% - 20px); display: flex; flex-direction: column; padding: 4px; pointer-events: auto; }
  /* What is read in full scrolls here, its edges fading where more is; the name above it and the buttons below stay in sight. */
  .su-save__form > [data-setup-body] { flex: 0 1 auto; min-height: 0; margin: 0 -4px; padding: 0 4px; overflow: hidden auto; }
  .su-save__form > [data-setup-body][data-overflow-fade][data-more] { --mw-fd: to bottom; }
  .su-save__form > label { color: var(--muted); font-size: 13px; }
  body .su-save__form > input { display: block; width: 100%; height: auto; margin: 0 0 16px; padding: 4px 0 6px; border: 0; border-radius: 0; background: none; color: var(--ink); font-family: inherit; font-size: 30px; font-weight: var(--weight-title, 650); letter-spacing: -.025em; box-shadow: inset 0 -1.5px 0 var(--line); outline: 0; }
  .su-save__form > p { margin: 16px 0 20px; color: var(--muted); font-size: 13px; line-height: 1.6; }
  .su-save__form > .su-save__error { margin: 0 0 14px; color: var(--red); }
  .su-save__form > footer { display: flex; gap: 6px; }
  .su-save__wait { display: flex; align-items: center; gap: 10px; min-height: 42px; color: var(--muted); }
  @media (max-width: 900px) {
    .app[data-setup-save] > .immersive-workspace { transform-origin: 50% 0; }
    .app[data-setup-save="open"] > .immersive-workspace { transform: translate(0, 18px) scale(.3); }
    .app[data-setup-save] .tab-pane::after { font-size: 58px; }
    .su-save__held { display: none; }
    .su-save__form { inset: auto 22px 14px; width: auto; max-height: calc(100% - 34% - 24px); }
    body .su-save__form > input { font-size: 24px; margin-bottom: 6px; }
    .su-save__form > p { margin: 10px 0 12px; }
  }
  @media (prefers-reduced-motion: reduce) {
    :is(.su-save, .su-save.is-leaving) { animation: none; }
    .app[data-setup-save] :is(.immersive-workspace, .workbench-bar, .workbench-directory, [data-side-panel], .tab-pane > *, .tab-pane::after) { transition: none; }
  }
`;
