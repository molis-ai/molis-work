/** Shared mw-* control language. Loaded with the visual foundation. */
import { CONTAINED_FOCUS, PRIMITIVE_PLUGIN_DIR } from "./controls.js";
import {
  PRIMITIVE_PLUGIN_CALENDAR,
  PRIMITIVE_PLUGIN_CONTROLS,
  PRIMITIVE_PLUGIN_CORE_HEAD,
  PRIMITIVE_PLUGIN_CORE_MID,
  PRIMITIVE_PLUGIN_DIALOG,
  ON_DEMAND_HELP_SHELL_STYLES,
  PRIMITIVE_PLUGIN_DIALOG_FORM,
  PRIMITIVE_PLUGIN_FIELDS_EXTRA,
  PRIMITIVE_PLUGIN_KBD,
  PRIMITIVE_PLUGIN_LAYOUT,
  PRIMITIVE_PLUGIN_MEDIA,
  PRIMITIVE_PLUGIN_MENU,
  PRIMITIVE_PLUGIN_PREVIEW,
  PRIMITIVE_PLUGIN_SEVERITY,
  PRIMITIVE_PLUGIN_STYLES,
} from "./primitives-plugin.js";

const FIELD_FOCUS = "outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 16%, transparent); background-color: var(--popover, var(--paper))";

export { PRIMITIVE_PLUGIN_STYLES };

const PRIMITIVE_SHELL_EXTRAS = `
  ${ON_DEMAND_HELP_SHELL_STYLES}
  .mw-menu--context { min-width: 220px; }
  .mw-card--tile { border: 0; background: transparent; box-shadow: none; overflow: visible; width: auto; display: block; }
  /* The settings return and the choice to stay are separate targets in one capsule. */
  .mw-return-bar { position: relative; display: inline-flex; width: fit-content; min-width: 0; border-radius: 99px; }
  .mw-return-bar__paper { position: absolute; inset: 0; border-radius: inherit; background: var(--paper); box-shadow: inset 0 0 0 1px var(--control-border), var(--lift-1); transform-origin: left center; pointer-events: none; }
  .mw-return-bar__actions { position: relative; display: flex; flex: none; width: max-content; }
  .mw-return-bar__actions > .mw-btn {
    flex: none; gap: 7px; min-width: 0; max-width: 160px; min-height: 40px; padding: 0 11px 0 14px;
    border: 0; border-radius: 22px 0 0 22px; background: none; box-shadow: none; color: var(--ink); font-size: 13px; font-weight: var(--weight-control);
    > svg { width: 16px; height: 16px; }
    > [data-slot=button-label] { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
    &:hover { background: var(--nav-hover); color: var(--ink); }
    &:focus-visible { outline: var(--focus-stroke); outline-offset: -3px; }
    &[data-return-bar-stay] { width: 36px; padding: 0 2px 0 0; border-radius: 0 22px 22px 0; color: var(--muted); }
    &[data-return-bar-stay]::before { content: ""; position: absolute; left: 0; width: 1px; height: 14px; background: var(--control-border); }
    &[hidden] { display: none; }
  }
  .mw-return-bar[data-return-bar-state=gone] [data-return-bar-back] { border-radius: 22px; padding-inline: 14px; }
  @media (max-width: 600px), (pointer: coarse) {
    .mw-return-bar__actions > .mw-btn { min-width: 44px; min-height: 44px; }
  }
  .mw-resume-prompt__actions { display: flex; flex-wrap: wrap; gap: 8px; }
  .mw-resume-prompt { display: grid; gap: 8px; animation: craft-rise var(--dur-arrive) var(--ease-quint) both; @media (prefers-reduced-motion: reduce) { animation: none; } }
  /* The Skills one round used (specs/prologue-strategies/skill.md §10): a line above the reply, each Skill a bounded button; it wraps, never cuts a name. */
  .mw-skill-line { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; font-size: 12px; color: var(--muted); > span { white-space: nowrap; } .mw-btn { max-width: 100%; } }
  /* Its 「依据」 panel, the shell's: why the Skill was used, then what to do about it — this round, and from now on. */
  .mw-skill-why { position: fixed; margin: 0; inset: auto; width: min(420px, calc(100vw - 16px)); padding: 12px; overflow: auto; color: var(--ink); font-size: 13px; }
  .mw-skill-why__body { display: grid; gap: 10px; }
  .mw-skill-why h4 { margin: 0; font-size: 13px; font-weight: var(--weight-title); overflow-wrap: anywhere; }
  .mw-skill-why__reason, .mw-skill-why__empty { margin: 0; color: var(--ink-soft); }
  .mw-skill-why__facts { margin: 0; display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 4px 10px; font-size: 12px; }
  .mw-skill-why__facts dt { color: var(--muted); white-space: nowrap; }
  .mw-skill-why__facts dd { margin: 0; min-width: 0; color: var(--ink-soft); overflow-wrap: anywhere; }
  .mw-skill-why__group { display: grid; gap: 2px; padding-top: 8px; border-top: 1px solid var(--line); }
  .mw-skill-why__body > .mw-skill-why__group:first-child { padding-top: 0; border-top: 0; }
  .mw-skill-why__label { margin: 0 0 2px; font-size: 11px; color: var(--muted); }
  .mw-skill-why .mw-alert { margin-top: 10px; }

  dialog.mw-command { width: min(560px, calc(100vw - 32px)); }
  .mw-command__shell { display: flex; flex-direction: column; max-height: min(480px, 70dvh); }
  .mw-command__shell header { padding: 12px 12px 8px; }
  .mw-command__list { overflow: auto; padding: 8px; }
  .mw-command__list [role="option"] {
    display: block; width: 100%; text-align: left; padding: 8px 12px; border: 0;
    border-radius: 8px; background: transparent; color: var(--ink); font: inherit;
  }
  .mw-command__list [role="option"]:hover { background: var(--nav-hover); }

  .mw-tooltip {
    padding: 4px 8px; border-radius: 6px; background: var(--action); color: var(--action-ink);
    font-size: 11px; line-height: 1.4;
  }
  .mw-hint { position: relative; display: inline-flex; flex: none; align-items: center; }
  .mw-hint__trigger {
    display: inline-flex; align-items: center; justify-content: center;
    width: 22px; height: 22px; margin: 0; padding: 0; border: 0; border-radius: 999px;
    background: transparent; color: var(--muted); cursor: help;
  }
  @media (pointer: coarse) { .mw-hint__trigger { width: 44px; height: 44px; } }
  .mw-hint__trigger:hover { color: var(--ink); background: var(--nav-hover); }
  .mw-hint__trigger:focus-visible { ${CONTAINED_FOCUS}; color: var(--ink); }
  .mw-hint__trigger svg { width: 14px; height: 14px; }
  .mw-hint__tooltip {
    box-sizing: border-box; width: max-content; max-width: min(36ch, calc(100vw - 32px));
    margin: 0; padding: 8px 12px; overflow: visible; white-space: normal;
    border: 0; border-radius: 10px;
    background: var(--paper); color: var(--ink);
    box-shadow: var(--shadow), inset 0 1px 0 var(--edge-highlight, transparent);
    font-size: 12px; line-height: 1.5; inset: unset;
  }
  .mw-hint__tooltip:not(:popover-open) { display: none; }
  .mw-hint__tooltip:popover-open {
    position: fixed; top: auto; bottom: 24px; left: 16px; right: 16px; width: auto;
    transform: none;
  }
  .mw-hint__tooltip code {
    padding: 0 4px; border-radius: 4px;
    background: color-mix(in srgb, var(--ink) 10%, transparent);
    font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: 11px;
  }
  @supports (anchor-name: --x) {
    .mw-hint__tooltip:popover-open {
      position: fixed;
      top: anchor(top); left: calc(anchor(right) + 10px); right: auto; bottom: auto;
      width: max-content;
      position-try-fallbacks: flip-inline, flip-block;
    }
  }
  @media (max-width: 760px) {
    @supports (anchor-name: --x) {
      .mw-hint__tooltip:popover-open {
        top: calc(anchor(bottom) + 8px);
        left: 16px; right: 16px; width: auto; max-width: none;
      }
    }
  }

  .mw-accordion { display: grid; gap: 4px; }
  .mw-combobox { display: grid; gap: 4px; }
  .mw-combobox__list {
    border: 0; border-radius: 10px; padding: 4px;
    background: var(--paper); box-shadow: var(--shadow); max-height: 230px; overflow: auto;
  }
  .mw-combobox__list [role="option"] {
    display: block; width: 100%; text-align: left; padding: 8px 12px; border: 0; border-radius: 7px;
    background: transparent; color: var(--ink); font: inherit;
  }
  .mw-combobox__list [role="option"]:hover { background: var(--nav-hover); }

  .mw-otp { display: inline-flex; gap: 8px; }
  .mw-otp__cell {
    width: 36px; min-height: var(--control-h, 28px); text-align: center;
    border: 1px solid var(--control-input); border-radius: var(--radius-control, 8px);
    background: var(--paper); color: var(--ink); font: inherit; font-weight: 400;
    font-variant-numeric: tabular-nums;
  }
  .mw-otp__cell:focus-visible { ${FIELD_FOCUS}; }
  .mw-slider-field {
    display: grid; gap: 4px; width: min(280px, 100%);
  }
  .mw-slider-field__meta {
    display: flex; align-items: baseline; justify-content: space-between; gap: 12px;
    min-height: 16px; color: var(--ink); font-size: 13px; font-weight: var(--weight-control, 500); line-height: 16px;
  }
  .mw-slider-field__meta output {
    color: var(--muted); font-size: 12px; font-weight: 400; font-variant-numeric: tabular-nums;
  }
  input.mw-slider {
    appearance: none; -webkit-appearance: none; display: block;
    width: min(280px, 100%); height: var(--control-h, 28px); margin: 0; padding: 0;
    border: 0; border-radius: 0; background: transparent; box-shadow: none;
    accent-color: var(--action); cursor: pointer;
  }
  .mw-slider-field input.mw-slider { width: 100%; }
  input.mw-slider::-webkit-slider-runnable-track {
    height: 4px; border: 0; border-radius: 99px;
    background: linear-gradient(
      to right,
      var(--action) 0,
      var(--action) var(--slider-progress, 40%),
      var(--control-fill) var(--slider-progress, 40%),
      var(--control-fill) 100%
    );
  }
  input.mw-slider::-webkit-slider-thumb {
    appearance: none; -webkit-appearance: none;
    width: 16px; height: 16px; margin-top: -8px; border-radius: 50%;
    border: 1px solid color-mix(in srgb, var(--ink) 14%, transparent);
    background: var(--paper); box-shadow: var(--surface-shadow); cursor: grab;
  }
  input.mw-slider::-moz-range-track {
    height: 4px; border: 0; border-radius: 99px; background: var(--control-fill);
  }
  input.mw-slider::-moz-range-progress {
    height: 4px; border: 0; border-radius: 99px; background: var(--action);
  }
  input.mw-slider::-moz-range-thumb {
    width: 16px; height: 16px; border-radius: 50%;
    border: 1px solid color-mix(in srgb, var(--ink) 14%, transparent);
    background: var(--paper); box-shadow: var(--surface-shadow); cursor: grab;
  }
  input.mw-slider::-moz-focus-outer { border: 0; }
  input.mw-slider:hover:not(:disabled)::-webkit-slider-thumb,
  input.mw-slider:hover:not(:disabled)::-moz-range-thumb {
    border-color: color-mix(in srgb, var(--ink) 28%, transparent);
  }
  input.mw-slider:active:not(:disabled)::-webkit-slider-thumb,
  input.mw-slider:active:not(:disabled)::-moz-range-thumb { cursor: grabbing; }
  input.mw-slider:focus { outline: 0; }
  input.mw-slider:focus-visible::-webkit-slider-thumb,
  input.mw-slider:focus-visible::-moz-range-thumb {
    border-color: var(--accent);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 22%, transparent);
  }
  input.mw-slider:disabled { opacity: .42; cursor: not-allowed; }
  html[data-resolved-theme="dark"] input.mw-slider {
    border: 0; background: transparent; color: inherit; box-shadow: none;
  }
  .mw-meter { width: 180px; height: 8px; border: 0; border-radius: 99px; background: var(--control-fill); }
  .mw-meter::-webkit-meter-bar { background: var(--control-fill); border-radius: 99px; }
  .mw-meter::-webkit-meter-optimum-value { background: var(--action); border-radius: 99px; }
  .mw-autocomplete { display: grid; gap: 4px; }
  .mw-autocomplete__list {
    border: 0; border-radius: 10px; padding: 4px;
    background: var(--paper); box-shadow: var(--shadow); max-height: 180px; overflow: auto;
  }
  .mw-autocomplete__list [role="option"] {
    display: block; width: 100%; text-align: left; padding: 8px 12px; border: 0;
    background: transparent; color: var(--ink); font: inherit;
  }
  .mw-autocomplete__list [role="option"]:hover { background: var(--nav-hover); }

  dialog.mw-drawer { padding: 0; border: 0; background: var(--paper); color: var(--ink); box-shadow: none; }
  dialog.mw-drawer::backdrop { background: var(--scrim); }
  dialog.mw-drawer--left { position: fixed; inset: 0 auto 0 0; margin: 0; width: min(320px, 100vw); height: 100dvh; max-height: 100dvh; border-radius: 0 16px 16px 0; box-shadow: var(--shadow); }
  dialog.mw-drawer--right { position: fixed; inset: 0 0 0 auto; margin: 0; width: min(320px, 100vw); height: 100dvh; max-height: 100dvh; border-radius: 16px 0 0 16px; box-shadow: var(--shadow); }
  dialog.mw-drawer--bottom { position: fixed; inset: auto 0 0; margin: 0; width: 100vw; height: min(70dvh, 480px); border-radius: 18px 18px 0 0; box-shadow: var(--shadow); }
  .mw-drawer__shell { height: 100%; }
  .mw-pagination { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; }
  .mw-pagination__page {
    min-height: 28px; min-width: 28px; padding: 0 8px; border: 1px solid transparent;
    border-radius: 8px; background: transparent; color: var(--ink-soft); font: inherit; cursor: pointer;
  }
  .mw-pagination__page:hover:not(:disabled) { background: var(--nav-hover); color: var(--ink); }
  .mw-pagination__page:disabled { opacity: .42; cursor: not-allowed; }
  .mw-pagination__page.is-current { background: var(--action); color: var(--action-ink); font-weight: var(--weight-control, 500); }
  .mw-pagination__gap { display: inline-flex; align-items: center; justify-content: center; min-width: 24px; height: 28px; color: var(--muted); user-select: none; }
  .mw-breadcrumb ol { display: flex; flex-wrap: wrap; gap: 8px; margin: 0; padding: 0; list-style: none; color: var(--muted); font-size: 12px; }
  .mw-breadcrumb li:not(:last-child)::after { content: "/"; margin-left: 8px; color: var(--faint); }
  .mw-breadcrumb a { color: var(--ink-soft); text-decoration: none; }
  .mw-breadcrumb a:hover { color: var(--ink); }
  .mw-breadcrumb [aria-current="page"] { color: var(--ink); }

  /* Anchored menus shared by composer, appearance look cards, and dialogs. */
  .mw-compose__anchor { position: relative; }
  .mw-compose__anchor--inline { margin-top: 16px; }
  /* A menu opened inside a dialog floats above the dialog's edge instead of being clipped by it. */
  dialog.mw-dialog:has(.mw-compose__menu:not([hidden])) { overflow: visible; }
  dialog.mw-dialog:has(.mw-compose__menu:not([hidden])) :is(.mw-dialog__shell, .mw-form, .mw-form__body) { overflow: visible; }
  .mw-compose__menu { position: absolute; top: calc(100% + 6px); left: 0; z-index: 5; }
  .mw-compose__menu .mw-menu { min-width: 200px; animation: craft-drop 250ms var(--ease-quint); }
`;

export const PRIMITIVE_STYLES =
  PRIMITIVE_PLUGIN_CORE_HEAD
  + PRIMITIVE_PLUGIN_CORE_MID
  + PRIMITIVE_PLUGIN_KBD
  + PRIMITIVE_PLUGIN_DIALOG
  + PRIMITIVE_PLUGIN_DIALOG_FORM
  + PRIMITIVE_PLUGIN_MENU
  + PRIMITIVE_PLUGIN_CONTROLS
  + PRIMITIVE_PLUGIN_FIELDS_EXTRA
  + PRIMITIVE_PLUGIN_SEVERITY
  + PRIMITIVE_PLUGIN_CALENDAR
  + PRIMITIVE_PLUGIN_PREVIEW
  + PRIMITIVE_PLUGIN_LAYOUT
  + PRIMITIVE_PLUGIN_DIR
  + PRIMITIVE_PLUGIN_MEDIA
  + PRIMITIVE_SHELL_EXTRAS;
