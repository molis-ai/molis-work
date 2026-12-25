import { naturalFold } from "@molis-ai/molis-work-design-system/browser";

/** The rows of a saved setup (`setup-parts.ts`): on the page that starts a project and in the workbench's save view. */
export const SETUP_PART_STYLES = `
  .su-rows { display: grid; grid-template-columns: minmax(0, 1fr); }
  .su-head { display: flex; align-items: center; gap: 12px; min-height: 42px; }
  .su-open { flex: 1; min-width: 0; min-height: 42px; display: flex; align-items: center; gap: 7px; padding: 0; border: 0; background: none; color: var(--ink); font: inherit; font-size: 15px; font-weight: var(--weight-control, 500); text-align: start; cursor: pointer; transition: opacity var(--dur-move) var(--ease-quint); }
  .su-open > span { min-width: 0; overflow-wrap: anywhere; }
  .su-open > svg { flex: none; width: 13px; height: 13px; color: var(--faint); opacity: 0; transition: transform var(--dur-move) var(--ease-quint), opacity var(--dur-move) var(--ease-quint); }
  .su-head:hover .su-open > svg, .su-open:is(:focus-visible, [aria-expanded="true"]) > svg { opacity: 1; }
  .su-open[aria-expanded="true"] > svg { transform: rotate(180deg); }
  .su-row.is-out .su-open, .su-item.is-out :is(strong, p) { opacity: .4; }
  .su-tick { position: relative; flex: none; display: grid; place-items: center; width: 20px; height: 20px; padding: 0; border: 0; border-radius: 50%; background: none; color: transparent; box-shadow: inset 0 0 0 1.5px var(--line-strong); cursor: pointer; transition: background-color var(--dur-move) var(--ease-quint); }
  .su-tick::before { content: ""; position: absolute; inset: -11px; }
  .su-tick svg { width: 11px; height: 11px; }
  .su-tick:is([aria-checked="true"], [aria-checked="mixed"]) { background: var(--action); color: var(--action-ink); box-shadow: none; }
  /* Some of the row is left out: a bar where the check was. */
  .su-tick[aria-checked="mixed"] svg { visibility: hidden; }
  .su-tick[aria-checked="mixed"]::after { content: ""; position: absolute; width: 8px; height: 1.5px; border-radius: 1px; background: currentColor; }
  ${naturalFold(".su-fold", ".su-fold[inert]")}
  .su-fold > div { min-height: 0; overflow: hidden; }
  .su-fold p { margin: 0 0 10px; color: var(--ink-soft); font-size: 13px; line-height: 1.65; white-space: pre-line; overflow-wrap: anywhere; }
  .su-item { padding-bottom: 4px; }
  .su-item header { display: flex; align-items: center; gap: 8px; min-height: 32px; }
  .su-item strong { flex: 1; min-width: 0; font-size: 13px; font-weight: var(--weight-title, 600); overflow-wrap: anywhere; }
  .su-item .su-tick { width: 17px; height: 17px; margin-right: 1.5px; }
  .su-rows > .mw-btn { justify-self: start; }
  .su-missed { margin: 0; padding: 8px 0; color: var(--red); font-size: 13px; }
  .su-rows.is-small :is(.su-head, .su-open) { min-height: 36px; font-size: 13px; }
  /* Scenes by their names alone: what one holds shows once it is pointed at, and the rest step back. */
  .su-list { display: grid; grid-template-columns: minmax(0, 1fr); gap: 30px; width: min(430px, 100%); justify-self: end; }
  .su-list > section { display: grid; grid-template-columns: minmax(0, 1fr); transition: opacity var(--dur-move) var(--ease-quint); }
  .su-list__head { display: flex; align-items: center; justify-content: space-between; min-height: 32px; }
  .su-list__head h2 { margin: 0; color: var(--muted); font-size: 13px; font-weight: var(--weight-control, 500); }
  .su-pick { display: flex; align-items: baseline; gap: 14px; width: 100%; min-height: 46px; padding: 9px 0; border: 0; border-radius: 6px; background: none; color: var(--ink); font: inherit; text-align: start; cursor: pointer; transition: opacity var(--dur-move) var(--ease-quint); }
  .su-pick strong, .su-name, .su-carried { font-size: 20px; font-weight: var(--weight-title, 600); letter-spacing: -.015em; line-height: 1.4; }
  .su-pick strong { flex: none; max-width: 100%; overflow-wrap: anywhere; }
  .su-pick small { min-width: 0; overflow: hidden; color: var(--muted); font-size: 13px; text-overflow: ellipsis; white-space: nowrap; opacity: 0; transform: translateX(-5px); transition: opacity var(--dur-move) var(--ease-quint), transform var(--dur-move) var(--ease-quint); }
  .su-pick:is(:hover, :focus-visible) small { opacity: 1; transform: none; }
  .su-list:has(.su-pick:is(:hover, :focus-visible)) .su-pick:not(:hover, :focus-visible) { opacity: .45; }
  .su-carried { position: fixed; z-index: 60; transform-origin: 0 50%; white-space: nowrap; pointer-events: none; color: var(--ink); }
  .su-folder { display: inline-flex; align-items: center; gap: 7px; justify-self: start; min-height: 32px; margin-left: 18px; padding: 0; border: 0; border-radius: 7px; background: none; color: var(--ink-soft); font: inherit; font-size: 13px; cursor: pointer; }
  .su-folder:hover { color: var(--ink); text-decoration: underline; text-underline-offset: 4px; }
  .su-folder svg { width: 15px; height: 15px; color: var(--faint); }
  /* Both sides start from the same line and stay there: what opens grows downward and moves nothing beside it. */
  @media (min-width: 901px) { .onboard:has(.su-list) > .ob-left { justify-content: flex-start; padding-top: clamp(24px, 20vh, 240px); } .onboard:has(.su-list) > .welcome-scene { place-items: start center; padding-top: calc(clamp(24px, 20vh, 240px) - 6px); } }
  /* Putting them in order: a name is changed where it stands, and the actions keep to the one at hand. */
  .stage-sheet > .ob-left { transition: opacity var(--dur-move) var(--ease-quint); }
  .stage-sheet > .ob-left[inert], .su-list__ready[inert] { opacity: .2; }
  .su-edit__row { position: relative; display: flex; align-items: center; gap: 10px; min-height: 46px; }
  .su-name { flex: 1 1 90px; min-width: 0; padding: 2px 0; border: 0; border-radius: 0; background: none; color: var(--ink); font-family: inherit; text-overflow: ellipsis; box-shadow: inset 0 -1.5px 0 transparent; transition: box-shadow var(--dur-move) var(--ease-quint), opacity var(--dur-move) var(--ease-quint); }
  .su-edit:not(.is-current) .su-name { opacity: .5; }
  .su-edit.is-current .su-name { box-shadow: inset 0 -1.5px 0 var(--line-strong); }
  body.immersive-workbench.arrival-page[data-onboarding-mode] .arrival .su-name:is(:focus, :focus-visible) { outline: 0; box-shadow: inset 0 -1.5px 0 var(--ink); }
  .su-acts { display: flex; flex: none; gap: 6px; opacity: 0; transition: opacity var(--dur-move) var(--ease-quint); }
  .su-edit:is(.is-current, :hover, :focus-within) .su-acts { opacity: 1; }
  /* What is not on show takes no room from the name. */
  .su-edit:not(.is-current, :hover, :focus-within) .su-acts { position: absolute; right: 0; pointer-events: none; }
  .su-edit .su-rows { padding-bottom: 14px; }
  @media (hover: none) { .su-pick small { display: none; } }
  @media (max-width: 760px) { .su-list { width: 100%; justify-self: stretch; } .su-edit.is-current .su-edit__row { flex-wrap: wrap; gap: 8px; padding-bottom: 8px; } .su-edit.is-current .su-name { flex-basis: 100%; } }
  @media (prefers-reduced-motion: reduce) { :is(.su-list > section, .su-pick, .su-pick small, .su-name, .su-acts, .stage-sheet > .ob-left) { transition: none; } }
  @media (prefers-reduced-motion: reduce) { :is(.su-open, .su-open > svg, .su-tick) { transition: none; } }
`;
