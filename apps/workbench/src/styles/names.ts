import { ASSISTANT_FACE_STYLES } from "./assistant-face.js";

/** The rows the Assistant's look and manner are chosen in: in the first meeting and in Settings › Names (docs/design/whole-product, 117-6). */
export const LOOK_PICKER_STYLES = `${ASSISTANT_FACE_STYLES}
  .mw-look-shapes, .mw-look-colors { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
  .mw-look-colors { gap: 2px; margin-block-start: 12px; }
  .mw-look-shapes > :is(button, label) {
    position: relative; display: grid; place-items: center; inline-size: 40px; block-size: 40px; padding: 0; border: 0; border-radius: 11px;
    background: none; color: var(--look-quiet, var(--muted)); cursor: pointer; transition: color var(--dur-hover);
    & > svg { inline-size: 23px; block-size: 23px; transition: transform var(--dur-move) var(--ease-quint); }
    & > svg > path { fill: currentColor; opacity: .5; transition: opacity var(--dur-hover); }
    &:hover > svg > path { opacity: .8; }
    &:is([aria-checked=true], [data-chosen]) { color: var(--look-ink, var(--ink)); & > svg { transform: scale(1.18); } & > svg > path { opacity: 1; } }
    &:is(:focus-visible, :has(:focus-visible)) { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); }
  }
  .mw-look-picture > svg { inline-size: 19px; block-size: 19px; }
  .mw-look-shapes > .mw-look-picture > svg > path { fill: none; opacity: 1; }
  .mw-look-picture > input { position: absolute; inset: 0; opacity: 0; cursor: pointer; }
  .mw-look-colors > button {
    display: grid; place-items: center; inline-size: 30px; block-size: 30px; padding: 0; border: 0; border-radius: 50%; background: none; cursor: pointer;
    &::before { content: ""; inline-size: 15px; block-size: 15px; border-radius: 50%; background: var(--look); transition: transform var(--dur-hover) var(--ease-spring); }
    &:hover::before { transform: scale(1.2); }
    &[aria-checked=true]::before { transform: scale(1.3); box-shadow: 0 0 0 2px var(--look-paper, var(--paper)), 0 0 0 3.5px var(--look-ink, var(--ink)); }
    &:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); }
  }
  @media (pointer: coarse) {
    .mw-look-shapes { gap: 2px; & > :is(button, label) { inline-size: 44px; block-size: 44px; } }
    .mw-look-colors > button { inline-size: 44px; block-size: 44px; }
  }
`;

export const NAMES_SETTINGS_STYLES = `${LOOK_PICKER_STYLES}
  .names-head {
    display: flex; align-items: center; gap: 24px; margin-block: 6px 30px;
    & > div { flex: 1; min-inline-size: 0; }
  }
  .names-face { display: grid; place-items: center; flex: none; inline-size: 84px; block-size: 84px; & > .mw-assistant-face { inline-size: 100%; block-size: 100%; } }
  .names-meet { padding: 0; border: 0; background: none; color: inherit; font: inherit; text-decoration: underline; text-underline-offset: 4px; cursor: pointer; &:hover { color: var(--ink); } }
  .names-caret { inline-size: 30px; block-size: 7px; background: var(--ink); animation: names-blink 1.1s steps(1) infinite; }
  @keyframes names-blink { 50% { opacity: 0; } }
  .names-note { margin: 6px 0 0; color: var(--muted); font-size: 13px; line-height: 1.5; }
  /* Words the person changes where they stand: a line under them appears, no box. */
  .names-settings.names-settings input.names-field {
    inline-size: 100%; min-block-size: 0; block-size: 32px; box-shadow: none; padding: 0; border: 0; border-block-end: 1.5px solid transparent; border-radius: 0; background: none; outline: none;
    color: inherit; font: inherit; transition: border-color var(--dur-hover);
    &:hover { border-block-end-color: var(--line); }
    &:is(:focus, :focus-visible) { border-block-end-color: var(--ink); outline: none; box-shadow: none; }
    &::placeholder { color: var(--muted); opacity: 1; }
  }
  .names-settings.names-settings input.names-field--name { block-size: auto; padding-block: 2px 4px; font-size: 34px; font-weight: 680; letter-spacing: -.03em; }
  .names-settings .mw-look-shapes, .names-settings .mw-look-colors { margin-inline-start: -8px; }
  .names-settings .mw-manners { display: grid; grid-template-columns: minmax(76px, max-content) minmax(0, 1fr) 28px; column-gap: 10px; margin-inline: -12px; }
  .names-settings .mw-manners > button {
    display: grid; grid-column: 1 / -1; grid-template-columns: subgrid; align-items: center; min-block-size: 42px; padding: 6px 12px; border: 0; border-radius: 10px;
    background: none; color: inherit; font: inherit; font-size: 14px; text-align: start; cursor: pointer;
    & > small { font-size: inherit; font-weight: 530; }
    & > span { color: var(--muted); }
    &:hover { background: var(--nav-hover); }
    &[aria-checked=true] > span { color: var(--ink); }
    &[aria-checked=true]::after { content: ""; inline-size: 10px; block-size: 5px; border-inline-start: 2px solid; border-block-end: 2px solid; transform: translateY(-2px) rotate(-45deg); }
    &:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); }
  }
  .names-you {
    display: grid; gap: 10px; margin: 0; font-size: 14px;
    & > div { display: grid; grid-template-columns: 52px minmax(0, 1fr); column-gap: 14px; }
    & dt { padding-block-start: 6px; color: var(--muted); font-size: 13px; }
    & dd { margin: 0; }
    & p { margin: 0; padding-block: 6px; line-height: 1.5; overflow-wrap: anywhere; }
  }
  @media (max-width: 760px) {
    .names-head { gap: 16px; }
    .names-face { inline-size: 64px; block-size: 64px; }
    .names-settings.names-settings input.names-field--name { font-size: 27px; }
    .names-settings.names-settings input.names-field { min-block-size: 44px; }
    .names-settings .mw-manners > button { min-block-size: 48px; }
  }
  @media (prefers-reduced-motion: reduce) { .names-caret { animation: none; } }
`;
