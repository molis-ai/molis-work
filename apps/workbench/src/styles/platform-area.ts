import { CHART_STYLES, ITEM_ROW_STYLES, PRESENTATION_FORM_STYLES } from "@molis-ai/molis-work-design-system";
import { FIRST_PAGE_STYLES } from "@molis-ai/molis-work-plugin-sdk/ui";
import { PAGE_COLUMN } from "./page-column.js";
export { PACKAGE_INSTALL_AREA_STYLES } from "./package-install-area.js";

/**
 * The platform's area on a plugin page (src/browser/plugin-frame/framed-area.ts): a quiet card on its own ground with the platform's header, so it reads apart from the page's own content. Its height is the
 * shell's (two steps by width, no taller than the room the frame and the page show), so the parts are fixed: header and foot hold their place and only the middle scrolls. The narrow
 * step (under 480px, a container query on the area itself) lets the lead and the change line take two lines. The area's own parts
 * are generic (`mw-platform-area__*`). Controls not ready yet (carrying `aria-disabled` from the shell) are faded. The change line stays put (D2): a persistent status line, not a passing toast, so it is
 * the design system's `mw-alert` (`mw-alert--danger` for a failure) with a ghost button for its act, and the foot sets only its
 * layout: one line cut short, two lines on the narrow step. A line that has just changed (`is-fresh`) fades in with the shared
 * `craft-fade-in`; a redraw that says the same does not. The area arrives with the shared `craft-rise` (DESIGN「Motion」:
 * a surface's first reveal), not a rise of its own; shown again after its page was hidden (`data-shown`), it fades in with the
 * shared `craft-fade-in` on the short clock. Lower than its floor (`FRAMED_AREA_BODY_LEAST`) the shell draws, in its place, one
 * quiet line on the same ground (`data-framed-area-cramped`) saying the window is too small.
 */
export const PLATFORM_AREA_STYLES = /* @__PURE__ */ (() => {
  return `${ITEM_ROW_STYLES}
.mw-platform-area{container-type:inline-size;display:grid;grid-template-rows:auto minmax(0,1fr) auto;gap:10px;padding:12px 14px 12px;border-radius:var(--r-card);background:var(--surface-soft);box-shadow:inset 0 0 0 1px var(--line),var(--lift-1);color:var(--ink);font-size:13px;overflow:hidden;animation:craft-rise var(--dur-move) var(--ease-quint) both}
.mw-platform-area[data-shown]{animation:craft-fade-in var(--dur-hover) var(--ease-quint) both}
[data-framed-area-cramped]{position:absolute;inset:0;box-sizing:border-box;display:grid;place-items:center;margin:0;padding:12px 14px;border-radius:var(--r-card);background:var(--surface-soft);box-shadow:inset 0 0 0 1px var(--line);color:var(--muted);font-size:12px;line-height:18px;text-align:center;overflow:hidden}
[data-framed-area-cramped][hidden]{display:none}
.mw-platform-area__head{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;min-width:0}
.mw-platform-area__kicker{display:inline-flex;align-items:center;gap:6px;flex:none;height:22px;padding:0 8px 0 6px;border-radius:var(--r-tag);background:var(--accent-soft);color:var(--accent-strong);font-size:11px;font-weight:var(--weight-control,560);white-space:nowrap}
.mw-platform-area__kicker svg{width:13px;height:13px;flex:none}
.mw-platform-area__owner{flex:1 1 0;min-width:0;overflow:hidden;color:var(--muted);font-size:12px;text-overflow:ellipsis;white-space:nowrap}
.mw-platform-area__lead{flex:1 0 100%;margin:0;overflow:hidden;color:var(--muted);font-size:12px;line-height:18px;text-overflow:ellipsis;white-space:nowrap}
.mw-platform-area__body{min-height:0;overflow:auto;overscroll-behavior:contain;border-radius:var(--r-card,12px)}
.mw-platform-area__body[aria-busy]{cursor:progress}
.mw-platform-area__body[aria-busy] :is(.mw-switch,.mw-btn){opacity:.6;transition:opacity var(--dur-hover,130ms) var(--ease-quint)}
.mw-platform-area__foot{display:flex;height:48px;min-width:0}
.mw-platform-area__foot .mw-alert{display:flex;align-items:center;gap:4px 8px;width:100%;min-width:0;padding-block:0;padding-inline-end:6px}
.mw-platform-area__foot .is-fresh{animation:craft-fade-in var(--dur-hover) var(--ease-quint) both}
.mw-platform-area__foot .mw-alert>span{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mw-platform-area__foot .mw-btn{flex:none}
@container (max-width:479.98px){.mw-platform-area__lead{white-space:normal;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2}.mw-platform-area__foot{height:76px}.mw-platform-area__foot .mw-alert{flex-wrap:wrap;align-content:center}.mw-platform-area__foot .mw-alert>span{flex-basis:100%;white-space:normal;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2}}
.mw-platform-area [data-framed-control]{transition:opacity var(--dur-hover,130ms) var(--ease-quint)}
.mw-platform-area .mw-btn[aria-disabled="true"],.mw-platform-area .mw-switch:has(>[aria-disabled="true"]){opacity:.45}
@media (prefers-reduced-motion:reduce){.mw-platform-area,.mw-platform-area[data-shown],.mw-platform-area__foot .is-fresh{animation:none}}
`;
})();

/**
 * The connection card on a plugin page (src/browser/plugin-frame/connection-need.ts; specs/assistant-service-connections/spec.md
 * §13.5): a platform area (`mw-platform-area`, styles/platform-area.ts) whose height is the shell's, two steps by width and one line
 * once folded. The header (with, while a key is entered or an account picked, where the key goes or who may use it) and the buttons hold their place;
 * what the card says in between scrolls. The foot holds at most two
 * buttons (cancel and the step's own) with 44px touch targets, side by side where both labels fit and stacked
 * (the step's own on top) where they do not, so the header's fixed line still leaves the middle its floor at the smallest window (ASC-71). Another way
 * (换一个) is a quiet button in the body, beside the key field where there is one; what the card answers sits right under that field.
 * The accounts to choose from are the component board's choices, one a line.
 */
/** The shell's layer over an embedded view (src/browser/plugin-frame/mark-layer.ts): what is under the pointer is outlined and named, what is drawn is red on either ground, and one bar says who gets it. */
export const MARK_LAYER_STYLES = `
.mw-pointing{position:absolute;inset:0;z-index:2;outline:none;cursor:crosshair;box-shadow:inset 0 0 0 2px var(--accent);animation:craft-fade-in var(--dur-hover) var(--ease-quint) both}
.mw-pointing>svg{position:absolute;inset:0;width:100%;height:100%;touch-action:none}.mw-pointing[data-way=part]>svg{display:none}
.mw-pointing path{fill:none;stroke:#e5484d;stroke-width:4;stroke-linecap:round;stroke-linejoin:round;vector-effect:non-scaling-stroke}
.mw-pointing__part{position:absolute;box-sizing:border-box;border-radius:6px;box-shadow:0 0 0 2px var(--accent);background:color-mix(in srgb,var(--accent) 10%,transparent);pointer-events:none}
.mw-pointing__part[hidden]{display:none}
.mw-pointing__part>b{position:absolute;left:0;bottom:calc(100% + 4px);max-width:240px;overflow:hidden;padding:2px 8px;border-radius:6px;background:var(--accent);color:var(--paper);font-size:12px;font-weight:500;line-height:18px;text-overflow:ellipsis;white-space:nowrap}.mw-pointing__part[data-top]>b{bottom:auto;top:4px;left:4px}
.mw-pointing__bar{position:absolute;inset-inline:12px;bottom:16px;display:flex;align-items:center;gap:4px;box-sizing:border-box;width:fit-content;max-width:calc(100% - 24px);margin-inline:auto;padding:6px 6px 6px 14px;border-radius:12px;background:var(--popover,var(--paper));color:var(--ink);box-shadow:var(--lift-2);font-size:13px;line-height:18px;cursor:default}
.mw-pointing__bar>svg{flex:none;width:15px;height:15px;color:var(--muted)}.mw-pointing__bar>span{min-width:0;margin:0 8px 0 4px}.mw-pointing__bar .mw-btn{flex:none}
@media (prefers-reduced-motion:reduce){.mw-pointing{animation:none}}
`;

/** The send card (src/browser/plugin-frame/send-card.ts, S-plugin-send-card): what goes out, field by field, then the account it leaves from and what can be pressed. */
export const SEND_AREA_STYLES = `
.send-area{gap:12px;padding:16px 20px 14px;background:var(--paper)}
.send-area__head{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 10px;min-width:0}.send-area__head>strong{font-size:15px;font-weight:var(--weight-title,600)}.send-area__head>span{min-width:0;color:var(--muted);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.send-area__body{display:grid;align-content:start;gap:10px;min-height:0;overflow:auto;overscroll-behavior:contain;padding:2px}
.send-area__row{display:grid;grid-template-columns:5em minmax(0,1fr);align-items:center;gap:10px;min-width:0;font-size:13px}.send-area__row>:first-child{color:var(--muted);font-size:13px;overflow-wrap:anywhere}
.send-area__row.is-long{align-items:start}.send-area__row.is-long>:first-child{padding-top:8px}
.send-area__row.is-one-of{grid-template-columns:minmax(0,1fr);gap:4px}.send-area__row.is-one-of>:first-child{padding-top:0}
body .send-area .send-area__row :is(input,textarea){box-sizing:border-box;width:100%;min-width:0;margin:0}
body .send-area .send-area__row textarea{min-height:40px;padding-block:7px;line-height:1.7;resize:none;overflow:hidden}
.send-area__row.is-list{align-items:start;grid-template-columns:6em minmax(0,1fr);line-height:1.6}.send-area__row.is-list>ul{display:grid;gap:4px;margin:0;padding:0;list-style:none;overflow-wrap:anywhere}.send-area__row.is-list em{margin-left:6px;padding:2px 6px;border-radius:6px;background:var(--accent-soft);color:var(--accent-strong);font-size:12px;font-style:normal;font-weight:600;white-space:nowrap}.send-area__row.is-list small{display:block;color:var(--muted);font-size:12px;line-height:18px}
.send-area__row>output{white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.7}
.send-area__facts{display:flex;flex-wrap:wrap;gap:2px 16px;margin:0;color:var(--muted);font-size:12px;line-height:18px;overflow-wrap:anywhere}.send-area__facts output{color:var(--ink-soft)}
.send-area__foot{display:grid;gap:10px;min-width:0}
.send-area__from{display:flex;align-items:center;gap:8px;min-width:0;margin:0;color:var(--ink-soft);font-size:12px;line-height:18px;overflow-wrap:anywhere}.send-area__from>.mw-select{flex:0 1 auto;min-width:0;max-width:100%}
.send-area__acts{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.send-area__note{flex:1 1 160px;margin:0;color:var(--muted);font-size:12px;line-height:18px;overflow-wrap:anywhere}.send-area__note.is-error{color:color-mix(in srgb,var(--red) 78%,var(--ink))}
@container (max-width:479.98px){.send-area__row{grid-template-columns:minmax(0,1fr);gap:4px}.send-area__row.is-long>:first-child{padding-top:0}}
@media (pointer:coarse){.send-area__acts .mw-btn{min-height:44px}body .send-area .send-area__row :is(input,textarea){font-size:16px}}
`;

export const CONNECTION_NEED_AREA_STYLES = `
.connection-need-area__title{flex:1 0 100%;margin:0;overflow:hidden;font-size:15px;font-weight:var(--weight-title,600);line-height:20px;text-overflow:ellipsis;white-space:nowrap}
.connection-need-area .mw-platform-area__body{display:grid;align-content:start;gap:10px}
.connection-need-area__quote{margin:0;padding:2px 0 2px 10px;border-left:2px solid var(--line);color:var(--muted);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.connection-need-area__text,.connection-need-area__wait{margin:0;font-size:13px;line-height:20px;overflow-wrap:anywhere}
.connection-need-area__wait:focus{outline:none}
.connection-need-area .mw-field{display:grid;gap:4px;margin:0}
.connection-need-area__key{display:flex;align-items:end;gap:8px}.connection-need-area__key>.mw-field{flex:1;min-width:0}
.connection-need-area__accounts{display:grid;gap:4px}.connection-need-area__accounts .mw-choice{min-width:0;min-height:40px;text-align:left}.connection-need-area__accounts .mw-choice__label{white-space:normal;overflow-wrap:anywhere}
.connection-need-area__scope{margin:0;color:var(--muted);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.mw-platform-area__head>.connection-need-area__scope{flex:1 0 100%;min-width:0}
.connection-need-area__more{display:flex;justify-content:flex-start;min-width:0}
.connection-need-area__note{margin:0;color:var(--muted);font-size:12px;line-height:18px}.connection-need-area__note:empty{display:none}
.connection-need-area__note.is-error{color:color-mix(in srgb,var(--red) 78%,var(--ink))}
.connection-need-area__foot{display:flex;align-items:center;justify-content:flex-end;gap:8px;min-width:0;height:44px}
.connection-need-area__foot .mw-btn{flex:none;max-width:100%}
@container (max-width:479.98px){.connection-need-area__foot{flex-flow:row-reverse wrap-reverse;align-items:stretch;height:auto}.connection-need-area__foot .mw-btn{flex:1 1 auto;min-height:var(--compact-h)}}
.connection-need-area[data-stage=line]{grid-template-rows:1fr;padding:0 6px 0 14px;animation:none}
.connection-need-area__line{display:flex;align-items:center;gap:8px;min-width:0}
.connection-need-area__line>p{flex:1 1 auto;min-width:0;margin:0;overflow:hidden;font-size:13px;text-overflow:ellipsis;white-space:nowrap}.connection-need-area__line>p:focus{outline:none}
.connection-need-area__line>p:focus-visible{outline:var(--focus-stroke);outline-offset:1px;border-radius:var(--r-tag)}
.assistant-connection-need{margin-top:10px}.assistant-connection-need[data-stage=line]{min-height:48px}
`;

/**
 * The letter card (src/browser/plugin-frame/letter.ts, S-plugin-letter-card): whom it goes to, then one soft well with the subject and the words,
 * then where it goes out from and what can be pressed. The words scroll inside the well; the head and the foot stay in view.
 */
export const LETTER_AREA_STYLES = `
.letter-area{gap:8px;padding:12px 14px}
body .letter-area.mw-platform-area .letter-area__field:is(input,textarea){box-sizing:border-box;display:block;width:100%;min-width:0;margin:0;padding:0;border:0;outline:0;border-radius:0;background:transparent;box-shadow:none;color:var(--ink);font:inherit;font-size:15px;line-height:24px}
.letter-area .letter-area__field::placeholder{color:var(--muted);font-weight:400}
.letter-area__head{display:flex;align-items:flex-start;gap:8px;min-width:0;min-height:28px;line-height:24px;color:var(--muted);font-size:13px}.letter-area__head>label{flex:none}
.letter-area__head:focus-within{box-shadow:0 1px 0 var(--control-ring)}
.letter-area__body{display:grid;grid-template-rows:auto minmax(72px,1fr);gap:2px;min-height:0;overflow:auto;overscroll-behavior:contain;padding:8px 12px;border-radius:var(--r-card);background:var(--paper);box-shadow:inset 0 0 0 1px var(--line)}
.letter-area__body:focus-within{box-shadow:inset 0 0 0 1px var(--control-ring)}
.letter-area .letter-area__subject{font-weight:500}
body .letter-area.mw-platform-area .letter-area__text:is(textarea){height:100%;min-height:72px;resize:none;line-height:1.75}
.letter-area__foot{display:grid;gap:6px;min-width:0}
body .letter-area.mw-platform-area .letter-area__to:is(textarea){min-height:24px;max-height:72px;overflow-wrap:anywhere}
.letter-area__from{display:flex;align-items:center;gap:8px;min-width:0;overflow:hidden;color:var(--ink-soft);font-size:12px;text-overflow:ellipsis;white-space:nowrap}.letter-area__from>.mw-select{flex:1;min-width:0}
.letter-area__note{margin:0;color:var(--muted);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.letter-area__note.is-error{color:color-mix(in srgb,var(--red) 78%,var(--ink))}
.letter-area__acts{display:flex;flex-wrap:wrap;gap:8px}
.letter-area__line{display:flex;align-items:center;margin:0;overflow:hidden;font-size:13px;text-overflow:ellipsis;white-space:nowrap}
@media (pointer:coarse){.letter-area__acts .mw-btn{min-height:44px}body .letter-area.mw-platform-area .letter-area__field:is(input,textarea){font-size:16px}}
`;

/** A name a plugin gives arrives whole (决定 91): a row shows at most three lines of it; the tooltip or the opened item shows the rest. */
const CLAMP = "display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden;";

/** Placement slot and target label styles rendered inside framed plugin documents (102-1). */
export const PLACEMENT_SLOT_STYLES = /* @__PURE__ */ (() => `
  /* The bar gives way in a crowded header: the location ellipsizes rather than pushing the plugin's own buttons out. */
  [data-placement-slot], .plugin-stage-detail-bar > span[data-placement-slot] { display: inline-flex; flex: 0 1 auto; max-width: 100%; overflow: hidden; }
  :is([data-placement-slot], .placement-bar > span):empty { display: none; }
  .placement-bar, .placement-target { display: inline-flex; min-width: 0; max-width: 100%; font-size: 12px; color: var(--muted); }
  .placement-bar > .placement-bar-where, .placement-target b { overflow: hidden; text-overflow: ellipsis; font-weight: 500; }
  .placement-bar {
    align-items: center; height: 26px; padding: 0 4px; font: inherit; font-size: 12px;
    background: transparent; border: 1px solid var(--line); border-radius: 13px; cursor: pointer;
    &:is(:hover, :focus-visible) { background: var(--nav-hover); border-color: var(--line-strong); color: var(--ink); }
    > span { display: inline-flex; align-items: center; padding: 0 6px; white-space: nowrap; & + span:not([hidden]) { border-left: 1px solid var(--line); } }
    @media (pointer: coarse) { min-width: 44px; min-height: 44px; border-radius: var(--r-control); }
    > .placement-bar-where { display: block; color: var(--ink); }
    @media (max-width: 760px) {
      > :is(.placement-bar-access, .placement-bar-links) { display: none; }
      > .placement-bar-where { max-width: 8em; }
    }
    /* Beside a title in a narrow share of an editor's bar, the place's name is what stays; who can see it is in the panel it opens. */
    @container stage-about (max-width: 420px) { > :is(.placement-bar-access, .placement-bar-links) { display: none; } }
  }
  .placement-bar-saved { gap: 4px; }
  .placement-mark {
    display: inline-flex; flex: none; align-items: center; gap: 5px; height: 26px; margin-inline-start: 4px; padding: 0 8px; border: 0; border-radius: 8px; background: none; color: var(--ink-soft); font: inherit; font-size: 12px; font-weight: 500; white-space: nowrap; cursor: pointer;
    svg { width: 13px; height: 13px; }
    &:hover { background: var(--nav-hover); color: var(--ink); }
    &:focus-visible { outline: var(--focus-stroke); outline-offset: -1px; }
    &[aria-pressed="true"] { color: var(--accent-strong); }
    /* Where a header is short of room the glyph stays; its name is still read out. */
    &:not(.placement-related-row > *) {
      @media (max-width: 760px) { order: -1; padding: 0 9px; > span { display: none; } }
      @container stage-about (max-width: 420px) { > span { display: none; } }
    }
  }
  /* On a phone the place's name gives way before what can be done with the object does. */
  @media (max-width: 760px) { [data-placement-slot]:has(> .placement-mark) { min-width: 36px; } [data-placement-slot]:has(> [data-placement-part="sent"]) { min-width: 72px; } }
  /* A long name ellipsizes; the tooltip shows it whole. */
  .placement-target {
    align-items: baseline; gap: 4px; white-space: nowrap;
    > span { flex: none; }
    b { color: var(--ink-soft); }
  }
`)();

/** Linked materials / input-binding rows rendered inside container documents (`artifact-embed` feature). */
export const PLACEMENT_LINKED_STYLES = /* @__PURE__ */ (() => `
  .placement-linked-materials { margin-top: 18px; }
  .placement-linked-create { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 4px 0 10px; font-size: 12px; color: var(--muted); }
  .placement-linked-material { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 8px; }
  .placement-linked-material :is(strong, small) { overflow-wrap: anywhere; ${CLAMP} }
  .placement-linked-material small { color: var(--muted); }
  .placement-linked-material.is-gone strong { color: var(--muted); }
  .placement-linked-material-actions { display: inline-flex; gap: 4px; }
  .placement-linked-hint { margin: 8px 0 0; color: var(--muted); font-size: 12px; }
`)();

/** Placement bar, panel, dialogs and completion cards (specs/archive/work-placement §4). Shared tokens only; no new visual system. */
export const PLACEMENT_STYLES = /* @__PURE__ */ (() => `${PLACEMENT_SLOT_STYLES}${PLACEMENT_LINKED_STYLES}
  .placement-panel { position: fixed; z-index: 60; width: min(380px, calc(100vw - 16px)); max-height: calc(100vh - 80px); overflow: auto; padding: 14px;
    background: var(--paper); color: var(--ink); border: 1px solid var(--line-strong); border-radius: 12px; box-shadow: var(--shadow); }
  .placement-panel-title { margin: 0 0 10px; font-size: 13px; font-weight: 600; overflow-wrap: anywhere; }
  .placement-panel h3 { margin: 12px 0 6px; font-size: 12px; font-weight: 500; color: var(--muted); }
  .placement-panel-facts { display: grid; grid-template-columns: 64px minmax(0, 1fr); gap: 6px 10px; margin: 0; font-size: 12px; }
  .placement-panel-facts dt { color: var(--muted); }
  .placement-panel-facts dd { margin: 0; overflow-wrap: anywhere; ${CLAMP} }
  .placement-panel-warning { margin: 0 0 8px; padding: 8px 10px; border-radius: 8px; background: var(--amber-soft); color: var(--amber); font-size: 12px; }
  .placement-panel-links { display: grid; gap: 4px; }
  .placement-panel-link { display: flex; align-items: center; gap: 6px; padding: 4px 4px 4px 8px; border-radius: 8px; background: var(--nav-hover); font-size: 12px; }
  .placement-panel-link > span { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  .placement-panel-empty { margin: 0; color: var(--muted); font-size: 12px; }
  .placement-panel-actions { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; margin-top: 12px; }
  .placement-dialog { width: min(520px, calc(100vw - 32px)); padding: 0; }
  .placement-dialog-form { display: grid; gap: 12px; padding: 18px 20px 16px; }
  .placement-dialog-head { display: grid; gap: 4px; }
  .placement-dialog-head h2 { margin: 0; font-size: 15px; font-weight: 600; overflow-wrap: anywhere; }
  .placement-dialog-head p { margin: 0; color: var(--muted); font-size: 12px; }
  .placement-dialog-foot { display: flex; justify-content: flex-end; gap: 8px; }
  .placement-dialog-body { display: grid; gap: 8px; max-height: min(52vh, 440px); overflow: auto; padding: 2px 0; }
  .placement-choice { display: grid; grid-template-columns: 18px minmax(0, 1fr); gap: 10px; padding: 10px 12px; border: 1px solid var(--line); border-radius: 10px; cursor: pointer; }
  .placement-choice:has(input:checked) { border-color: var(--blue); background: var(--blue-soft); }
  .placement-choice strong { font-weight: 500; overflow-wrap: anywhere; ${CLAMP} }
  .placement-choice small { color: var(--muted); overflow-wrap: anywhere; ${CLAMP} }
  .placement-choice small:empty { display: none; }
  .placement-dialog-note { margin: 4px 0 0; color: var(--muted); font-size: 12px; }
  .placement-dialog-error { margin: 6px 0 0; color: var(--red); font-size: 12px; }
  .placement-dialog-error:empty { display: none; }
  .placement-toasts { position: fixed; inset-inline: 0; margin-inline: auto; bottom: 76px; z-index: 70; display: grid; grid-template-columns: minmax(0, 1fr); justify-items: center; gap: 8px; width: min(560px, calc(100vw - 24px)); pointer-events: none; }
  .placement-toasts.is-top { top: 56px; bottom: auto; }
  /* A completion card is the one toast (.mw-toast) with a title, a line and its follow-ups. Only its buttons take clicks; a
     click on its text reaches the stage underneath (composers live at the bottom). */
  .placement-toast { flex-wrap: nowrap; min-width: 0; max-width: 100%; pointer-events: none; }
  .placement-toast button { pointer-events: auto; }
  .placement-toast-text { flex: 1; min-width: 0; }
  .placement-toast-text strong { display: block; font-weight: 500; overflow-wrap: anywhere; }
  .placement-toast-text small { display: block; color: color-mix(in srgb, currentColor 70%, transparent); overflow-wrap: anywhere; }
  .placement-related { margin: 18px 0 0; }
  .placement-related h3 { margin: 0 0 6px; font-size: 12px; font-weight: 500; color: var(--muted); }
  .placement-related-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 10px; padding: 8px 6px; border-top: 1px solid var(--line); }
  .placement-related-row strong { font-weight: 500; overflow-wrap: anywhere; ${CLAMP} }
  .placement-related-row small { color: var(--muted); overflow-wrap: anywhere; ${CLAMP} }
  .home-published__name { min-width: 0; padding: 0; overflow: hidden; border: 0; border-radius: 5px; background: none; color: var(--ink); font: inherit; font-weight: 500; text-align: start; text-overflow: ellipsis; white-space: nowrap; cursor: pointer; &:hover { text-decoration: underline; text-underline-offset: 3px; } &:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; } }
  .placement-related-row.is-gone strong { color: var(--muted); }
  .placement-related-row .mw-status { white-space: nowrap; }
  .placement-related-actions { display: inline-flex; align-items: center; gap: 4px; }
  .placement-linked-mode { display: grid; gap: 4px; margin: 12px 0 0; padding: 0; border: 0; }
  .placement-linked-mode legend { margin-bottom: 4px; font-size: 12px; font-weight: 600; color: var(--muted); }
  @media (max-width: 760px) {
    .placement-toasts { bottom: 84px; }
    .placement-toast { flex-wrap: wrap; }
    .placement-panel-actions { grid-template-columns: 1fr; }
  }
`)();

export const PROJECT_HOME_STYLES = /* @__PURE__ */ (() => {
  return PRESENTATION_FORM_STYLES + CHART_STYLES + FIRST_PAGE_STYLES + `
.surface-slot-body{height:100%;display:grid;grid-template-rows:auto minmax(0,1fr) auto;background:var(--paper);color:var(--ink)}
.surface-slot-body>[data-framed-scroll]{overflow:auto;display:grid;align-content:start;gap:6px;padding-inline:4px}
.surface-slot-edge{display:flex;align-items:center;gap:6px;min-height:8px;padding-inline:4px}
.surface-slot-edge:not(:empty){padding-block:4px}
.assistant-attention-objects{display:grid;gap:6px;min-width:0}
.assistant-attention-objects:empty{display:none}
  .immersive-plugin-stage > .immersive-home, .tab-pane-body > .immersive-home { padding: 0; min-block-size: 0; block-size: 100%; overflow: hidden; display: flex; flex-direction: column; position: relative; }
  /* The first page: one column to read and its sources in a line at the foot (the parts and their styles are the SDK's, FIRST_PAGE_STYLES). */
  .immersive-home .home-scroll { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; padding: 34px 24px 48px; }
  /* A page of things side by side: wider than the column that is only read, on the same axis. */
  .tab-pane-body .immersive-home .home-scroll {
    --mw-page-width: min(880px, 100vw - var(--work-line-sides, 432px)); --mw-page-gap: 30px; --home-column: var(--mw-page-width);
    ${PAGE_COLUMN}
    padding-inline: var(--mw-page-start) var(--mw-page-gap);
    /* What is carried past the side of the page does not make it wider. */
    overflow-x: hidden;
    & > .mw-first-page__grid { grid-template-columns: 0 minmax(0, var(--home-column)); }
    @media (max-width: 760px) {
      --mw-page-width: 100%; --home-column: 100%;
      padding-inline: max(0px, var(--phone-input-inset) - (100vw - 100%) / 2);
      /* Wide enough for two side by side, it needs the margin their grips stand in. */
      @media (min-width: 560px) { padding-inline: 30px; }
    }
  }
  /* The margin's holder is not a box of its own: what the view writes into it stands on the page's grid. */
  .immersive-home .home-margin { display: contents; }
  .home-read-state { margin: 0; color: var(--muted); font-size: var(--type-note-size, 12px); line-height: var(--type-note-line-height, 1.6); min-block-size: 0; }
  .home-read-state:not(:empty) { margin-block-start: 12px; display: flex; align-items: center; flex-wrap: wrap; gap: 8px 12px; }
  .home-read-state p { margin: 0; }
  .home-read-state[data-waiting] > p { animation: home-read-wait 1ms var(--ease-quint) var(--dur-arrive, 420ms) both; }
  @keyframes home-read-wait { from { opacity: 0; } to { opacity: 1; } }
  /* A home that had things on it shows where they will stand; that it is being read is then only read out. */
  .home-waiting { display: none; margin-block-start: 44px; }
  .opening .home-waiting, .home-read-state[data-waiting] + .home-waiting { display: block; }
  .home-read-state[data-waiting]:has(+ .home-waiting) { position: absolute; inline-size: 1px; block-size: 1px; margin: 0; overflow: hidden; clip-path: inset(50%); }
  .home-waiting > .home-waiting__lead { block-size: 58px; border-radius: 12px; }
  .home-waiting > .home-waiting__title { inline-size: 72px; block-size: 14px; margin-block: 43px 26px; }
  .home-waiting__row { display: grid; grid-template-columns: 52px minmax(0, 1fr); gap: 12px; block-size: 65px; }
  .home-waiting__name { inline-size: min(210px, 80%); }
  .home-waiting__row .home-waiting__note { inline-size: min(150px, 60%); block-size: 10px; margin-block-start: 13px; }
  .home-waiting__row:nth-child(even) .home-waiting__name { inline-size: min(180px, 70%); }
  /* The frame of a project that is opening (opening-page.ts): over the page until its scripts take over. */
  .opening { position: fixed; inset: 0; z-index: 80; background: var(--paper); pointer-events: none; }
  .opening .tab-pane-body.opening-home { --mw-page-center: 50%; position: absolute; inset: 52px 0 0; }
  /* Moved in the document, it would be seen arriving a second time. */
  .opening[data-opening="behind"] * { animation: none !important; }
  .home-groups { min-inline-size: 0; }
  /* What was published to the project is something in it, though none of its own. */
  [data-has-references] .home-groups [data-home-group="start"] > .mw-first-page__facts { display: none; }
  .home-rows { display: grid; min-inline-size: 0; }
  /* An empty page's ways to begin: a soft block each, apart by space. The name leads and what it does follows on the same line. */
  .home-start__rows { display: grid; gap: 8px; margin-block-start: 18px; }
  .home-start__row { appearance: none; display: grid; grid-template-columns: 16px auto minmax(0, 1fr); align-items: center; column-gap: 12px; box-sizing: border-box; inline-size: 100%; min-block-size: 44px; padding: 0 14px; border: 0; border-radius: var(--r-row); background: var(--surface-soft); color: var(--ink); font: inherit; text-align: start; text-decoration: none; cursor: pointer; transition: background-color var(--dur-hover) var(--ease-quint);
    > svg { inline-size: 16px; block-size: 16px; color: var(--muted); }
    > b { font-size: 15px; font-weight: var(--weight-control, 500); white-space: nowrap; }
    > span { min-inline-size: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--muted); font-size: 13px; }
    &:hover { background: var(--wash); }
    &:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); }
    @container (max-width: 560px) { grid-template-columns: 16px minmax(0, 1fr); padding-block: 9px; > span { grid-column: 2; white-space: normal; overflow-wrap: anywhere; } }
  }
  @media (prefers-reduced-motion: reduce) { .home-start__row { transition: none; } }
  .home-recent-row { display: grid; grid-template-columns: 52px minmax(0, 1fr); gap: 12px; padding-block: 9px; font-size: 15px; line-height: 22px; }
  .home-recent-row time, .home-recent-row small { color: var(--muted); font-size: 13px; }
  .home-recent-row time { white-space: nowrap; }
  .home-recent-row small { display: block; margin-block-start: 3px; }
  .home-recent-row button { max-inline-size: 100%; text-align: start; overflow-wrap: anywhere; }
  @media (max-width: 480px) { .home-recent-row { grid-template-columns: 68px minmax(0, 1fr); gap: 8px; } }
  .home-going { display: grid; grid-template-columns: 16px minmax(0, 1fr) auto; gap: 12px; align-items: baseline; padding-block: 9px; font-size: 15px; line-height: 22px; > svg { align-self: center; } time, small { color: var(--muted); font-size: 13px; line-height: 20px; } time { white-space: nowrap; }
    &.is-waiting .home-going__name { font-weight: var(--weight-title, 600); } }
  .home-going__end { display: flex; align-items: baseline; gap: 16px; white-space: nowrap; font-size: 13px; b { color: var(--accent); font-weight: var(--weight-title, 600); font-variant-numeric: tabular-nums; } time, small { min-inline-size: 44px; text-align: end; } small { display: inline-flex; align-items: center; justify-content: end; gap: 6px; } }
  .home-going__said { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0 12px; min-inline-size: 0; button { max-inline-size: 100%; text-align: start; overflow-wrap: anywhere; } small { min-inline-size: 0; overflow-wrap: anywhere; } }
  .home-row { min-inline-size: 0; }
  .home-row.mw-first-page__row > .mw-badge { margin-inline-start: 28px; }
  /* Why the page is arranged this way is one small line, its scope beside it, not a paragraph of its own. */
  .home-groups > .surface-correction-reason { margin-block-start: 10px; font-size: var(--type-note-size, 12px); line-height: var(--type-note-line-height, 1.6); }
  .home-groups > .surface-correction-reason > div { display: flex; flex-wrap: wrap; align-items: baseline; gap: .1rem .7rem; min-inline-size: 0; }
  .home-rows:empty { display: none; }
  /* The person's own arrangement (decision 132): six columns, a cell as wide as they set it, and one column where the page is narrow. */
  .immersive-home .mw-first-page__column { container: home-column / inline-size; }
  .immersive-home .mw-first-page__meta { flex-wrap: wrap; }
  .home-page-actions { display: flex; align-items: center; gap: 4px; margin-inline-start: auto; }
  .immersive-home .mw-first-page__version { max-inline-size: 100%; white-space: normal; margin-inline-end: 0; }
  .home-groups { position: relative; display: grid; grid-template-columns: minmax(0, 1fr); gap: 34px 32px; align-content: start; align-items: start; margin-block-start: 30px; }
  .home-groups > * { grid-column: 1 / -1; min-inline-size: 0; }
  @container home-column (min-width: 560px) {
    .home-groups { grid-template-columns: repeat(6, minmax(0, 1fr)); }
    .home-groups > [data-home-width="2"] { grid-column: span 2; } .home-groups > [data-home-width="3"] { grid-column: span 3; } .home-groups > [data-home-width="4"] { grid-column: span 4; }
  }
  .home-cell { position: relative; }
  /* While the page is customized the input says so in a line over it and suggests in its first line: that much more of the foot is under it.
     What is scrolled to stops between that and the line that stays at the top, which takes two rows in a narrow window. */
  .home-scroll.home-scroll:has(.home-groups.is-editing) { padding-block-end: 136px; scroll-padding-block: 72px 84px; }
  .home-groups.is-editing > :is(.home-cell, .home-add), .home-groups.is-editing :is(button, input, select, textarea) { scroll-margin-block-end: 24px; }
  .home-cell > .home-cell__body { container-type: inline-size; min-inline-size: 0; }
  .home-cell .mw-first-page__section, .home-cell .mw-first-page__facts, .home-cell .mw-first-page__lede, .home-cell .mw-first-page__section > h2 { margin-block-start: 0; }
  .home-cell .mw-first-page__section > h2 { box-sizing: border-box; min-block-size: 32px; padding-block: 4px; line-height: 24px; overflow-wrap: anywhere; }
  /* The tint is under what the block holds. Its name stands over it, where the names of the others are. */
  .home-cell.is-tinted > .home-cell__body { padding: 16px 18px; border-radius: 14px; background: var(--surface-soft); }
  .home-cell.is-tinted:not(.is-untitled, .is-editing) > .home-cell__body:has(> .mw-first-page__section) { padding: 0; border-radius: 0; background: none; > .mw-first-page__section { display: grid; grid-template-columns: minmax(0, 1fr);
    &::before { content: ""; grid-area: 2 / 1 / span 5; border-radius: 14px; background: var(--surface-soft); }
    > :not(h2) { grid-column: 1; margin-inline: 18px; } > h2 { grid-area: 1 / 1; } > :nth-child(2) { grid-row: 2; margin-block-start: 16px; } > :nth-child(3) { grid-row: 3; } > :nth-child(4) { grid-row: 4; } > :nth-child(5) { grid-row: 5; } > :last-child { margin-block-end: 16px; } } }
  .home-cell:is(.is-untitled, .is-editing) .mw-first-page__section > h2 { position: absolute; inline-size: 1px; block-size: 1px; overflow: hidden; clip-path: inset(50%); }
  .home-bar { flex: 1; min-inline-size: 0; &[hidden] { display: none; } }
  /* The page's own line becomes the one that says it is being customized, and stays in sight: nothing under it moves. */
  .immersive-home .mw-first-page__meta:has(> .home-bar:not([hidden])) { position: sticky; inset-block-start: -34px; z-index: 8; min-block-size: 28px; padding-block: 10px 5px; margin-block: -10px -5px; margin-inline: -16px; padding-inline: 16px; background: var(--paper); > :not(.home-bar) { display: none; } }
  .home-edit { display: flex; align-items: center; gap: 8px 14px; > .mw-btn--primary { margin-inline-start: auto; } > :not(.home-edit__said) { flex: none; } &:is(.is-proposal, :has([role="alert"])) { flex-wrap: wrap; } }
  .home-edit.is-proposal { padding: 14px 16px 14px 20px; border-radius: 16px; background: var(--surface-soft); } .home-edit__why { flex: 1 1 260px; margin: 0; font-size: 13px; line-height: 22px; text-wrap: pretty; }
  .home-ask { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; > input { flex: 1 1 220px; } > [role="status"] { display: inline-flex; align-items: center; gap: 6px; color: var(--muted); font-size: 13px; } }
  .home-ask__returned { flex: 1 0 100%; min-inline-size: 0; font-size: 13px; line-height: 20px; summary { cursor: pointer; } p { white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; } }
  .home-ask__trouble { flex: 1 0 100%; margin: 0; font-size: 13px; line-height: 20px; color: var(--ink); }
  .home-ask__changes { flex: 1 0 100%; order: 3; display: flex; flex-wrap: wrap; gap: 6px; }
  .home-ask__change { display: inline-flex; align-items: center; gap: 2px; padding: 2px 2px 2px 10px; border-radius: 999px; background: color-mix(in srgb, var(--ink) 6%, var(--paper)); font-size: 13px; line-height: 20px; overflow-wrap: anywhere;
    button { display: grid; place-items: center; inline-size: 24px; block-size: 24px; padding: 0; border: 0; border-radius: 50%; background: none; color: var(--muted); cursor: pointer; &:hover { color: var(--ink); background: var(--nav-hover); } svg { inline-size: 12px; block-size: 12px; } } }
  .home-draw { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; > [role="status"] { display: inline-flex; align-items: center; gap: 6px; color: var(--muted); font-size: 13px; } }
  .home-draw__broke { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; margin-block-start: 8px; color: var(--muted); font-size: 13px; line-height: 20px; }
  .home-draw__card { margin-block-start: 12px; }
  /* A card of several things: one line each, what can be done about it at the end of its line. */
  .work-card { container-type: inline-size; min-inline-size: 0; font-size: 13px; line-height: 21px; }
  .assistant-work-card { margin-block: 4px 8px; padding: 10px 16px 12px; border-radius: 16px; background: var(--paper); box-shadow: var(--shadow-card, 0 0 0 1px var(--line)); }
  .work-card__head { > div { display: flex; align-items: baseline; gap: 10px; h3 { margin: 0; min-inline-size: 0; font-size: 15px; line-height: 24px; font-weight: var(--weight-title, 600); overflow-wrap: anywhere; } small { flex: none; margin-inline-start: auto; color: var(--muted); font-size: var(--type-note-size, 12px); } }
    > p { margin: 0 0 4px; color: var(--muted); font-size: 13px; line-height: 20px; text-wrap: pretty; } }
  .work-card__item { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 0 10px; min-block-size: 44px; padding-block: 5px; }
  .work-card__acts { display: flex; gap: 2px; &:empty { display: none; } }
  .work-card__thing:has(+ .work-card__acts:empty) { grid-column: 1 / -1; }
  .work-card__do { grid-column: 1 / -1; margin-block: 6px 8px; &[hidden] { display: none; } }
  .work-card__do .mw-ix-card { padding: 4px 0 0; border: 0; background: none; box-shadow: none; }
  .work-card__quiet { margin: 0; color: var(--muted); font-size: 13px; line-height: 20px; }
  .work-card__item[data-kind="action"] > .work-card__thing { display: flex; align-items: center; gap: 11px; svg { flex: none; inline-size: 16px; block-size: 16px; color: var(--muted); }
    > div { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0 12px; min-inline-size: 0; overflow-wrap: anywhere; b { font-weight: 560; } span { color: var(--muted); font-size: 13px; line-height: 20px; } } }
  .work-card .mw-presentation--row .mw-item { grid-template-columns: auto minmax(0, auto) minmax(0, 1fr) auto; grid-template-areas: "owner title fields end"; align-items: center; gap: 0 12px; padding: 0; border: 0; background: none; }
  .work-card .mw-presentation__row-title { cursor: pointer; border-radius: 4px; overflow-wrap: anywhere; &:hover { text-decoration: underline; text-decoration-color: var(--line-strong); text-underline-offset: 3px; } strong { font-size: inherit; line-height: inherit; font-weight: 560; letter-spacing: normal; } }
  .work-card__text { padding-block: 4px 6px; &[hidden] { display: none; } p { margin: 0; line-height: 26px; overflow-wrap: anywhere; user-select: text; } }
  .work-card__foot { margin-block-start: 6px; > div:last-child { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; > span { color: var(--muted); font-size: 13px; } > i { flex: 1; } } }
  .work-card__off { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; margin-block-end: 6px; > span { color: var(--muted); font-size: 13px; } }
  @container (max-width: 460px) { .work-card .mw-presentation--row .mw-item { grid-template-columns: auto minmax(0, 1fr) auto; grid-template-areas: "owner title end" ". fields fields"; } }
  .home-edit__said { flex: 0 1 auto; min-inline-size: 0; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; font-size: 13px; line-height: 20px; }
  .home-edit__how { min-inline-size: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; color: var(--muted); }
  @container home-column (max-width: 559px) { .home-edit__said:has(> .home-edit__how) { display: none; } }
  .home-edit__acts, .home-cell__fields { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; }
  .home-edit__acts { gap: 6px; }
  .home-cell__head { display: flex; align-items: center; gap: 8px; block-size: 32px; margin-block-end: 4px; }
  .home-cell__title { flex: 0 1 auto; min-inline-size: 0; margin-inline-end: auto; display: flex; align-items: center; gap: 5px; block-size: 32px; padding: 0 8px; margin-inline-start: -8px; border: 0; border-radius: 8px; background: none; color: var(--ink); font: inherit; font-size: 17px; line-height: 32px; font-weight: var(--weight-title, 600); letter-spacing: -.01em; text-align: start; cursor: pointer; > span { min-inline-size: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; } &:hover { background: var(--nav-hover); } }
  .home-cell__title svg { flex: none; inline-size: 13px; block-size: 13px; color: var(--muted); transition: rotate var(--dur-hover) var(--ease-quint); }
  .home-cell__title[aria-expanded="true"] svg { rotate: 180deg; }
  /* One that stands without a name keeps its words where they are: its name is in the space over it. */
  .home-cell.is-bare > .home-cell__head { position: absolute; z-index: 2; inset-inline: 0; inset-block-end: 100%; margin: 0; }
  .home-cell.is-bare > .home-cell__head > .home-cell__title { color: var(--muted); font-size: 13px; font-weight: var(--weight-control, 500); letter-spacing: 0; }
  .home-cell.is-bare.is-editing > .home-cell__grip { inset-block-start: -28px; }
  .home-cell__away { flex: none; margin-inline-end: -8px; color: var(--muted); }
  /* The grip stands in the margin beside the name, and the edge between two blocks in the space between them. Both come with the pointer and are
     never in the way of the words; while the page is customized they stay. */
  .home-cell__grip { position: absolute; z-index: 2; inset-block-start: 4px; inset-inline-start: -28px; display: grid; place-items: center; inline-size: 24px; block-size: 24px; padding: 0; border: 0; border-radius: 6px; background: none; color: var(--muted); cursor: grab; touch-action: none; opacity: 0; transition: opacity var(--dur-hover) var(--ease-quint), background-color var(--dur-hover) var(--ease-quint); &:hover { color: var(--ink); background: var(--nav-hover); } svg { inline-size: 16px; block-size: 16px; } @media (pointer: coarse) { inline-size: 44px; block-size: 44px; min-inline-size: 44px; min-block-size: 44px; inset-block-start: 0; } }
  .home-cell__resize { position: absolute; z-index: 1; inset-block: 40px 0; inset-inline-end: -22px; inline-size: 22px; min-block-size: 24px; padding: 0; border: 0; border-radius: 6px; background: none; cursor: ew-resize; touch-action: none; opacity: 0; transition: opacity var(--dur-hover) var(--ease-quint);
    &::after { content: ""; position: absolute; inset-inline-end: 4px; inset-block: max(0px, 50% - 28px); inline-size: 4px; border-radius: 2px; background: var(--line-strong); transition: background-color var(--dur-hover) var(--ease-quint); }
    &:is(:hover, :focus-visible, .is-held)::after { background: var(--accent); } }
  .home-cell:hover > :is(.home-cell__grip, .home-cell__resize), .home-cell.is-editing > .home-cell__grip, :is(.home-cell__grip, .home-cell__resize):is(:focus-visible, .is-held) { opacity: 1; }
  /* What puts a block away comes with the pointer too: one at a time, not one on every block. */
  @media (hover: hover) and (pointer: fine) { .home-cell__away { opacity: 0; transition: opacity var(--dur-hover) var(--ease-quint); } .home-cell:is(:hover, .is-open) .home-cell__away, .home-cell__away:focus-visible { opacity: 1; } }
  /* What would be taken along, shown under the pointer before it is. */
  .home-cell::before { content: ""; position: absolute; z-index: -1; inset: -10px -14px; border-radius: 16px; background: var(--surface-soft); opacity: 0; pointer-events: none; transition: opacity var(--dur-hover) var(--ease-quint); }
  .home-cell:has(> .home-cell__grip:is(:hover, :focus-visible))::before { opacity: 1; }
  .home-groups { isolation: isolate; }
  @media (hover: hover) and (pointer: fine) { .home-cell.is-editing { cursor: grab; &:hover::before { opacity: 1; } } }
  html.is-home-dragging, html.is-home-dragging * { user-select: none; cursor: inherit !important; }
  html.is-home-dragging .home-cell:not(.is-carried) > :is(.home-cell__grip, .home-cell__resize:not(.is-held)), html.is-home-dragging .home-cell:not(.is-carried)::before { opacity: 0; }
  html.is-home-dragging :is(.home-groups, .home-margin, .placement-related) { pointer-events: none; }
  /* In hand: on its own paper over the others, held by the point it was taken at. */
  .home-cell.is-carried { position: absolute; z-index: 6; inset-block-start: 0; inset-inline-start: 0; margin: 0; pointer-events: none; transition: scale var(--dur-move) var(--ease-quint); will-change: translate; &::before { opacity: 1; background: var(--paper); box-shadow: var(--lift-3); transition: none; } > :is(.home-cell__grip, .home-cell__resize), .home-cell__away { opacity: 0; } }
  /* The place kept for it. */
  .home-slot { min-block-size: 48px; border-radius: 14px; background: color-mix(in srgb, var(--ink-soft) 7%, transparent); outline: 1px dashed color-mix(in srgb, var(--ink-soft) 32%, transparent); outline-offset: -1px; }
  .home-stretch { position: absolute; z-index: 5; pointer-events: none; &::before { content: ""; position: absolute; inset: -10px -14px; border-radius: 16px; box-shadow: inset 0 0 0 1.5px var(--accent); } &::after { content: attr(data-said); position: absolute; inset-block-start: 0; inset-inline-end: -4px; min-inline-size: 28px; box-sizing: border-box; padding: 2px 8px; border-radius: 999px; text-align: center; background: var(--accent); color: var(--on-accent); font-size: 12px; line-height: 18px; font-variant-numeric: tabular-nums; } }
  /* A narrow page has no room beside its column: the grip stands before the name, and there is no edge to draw. */
  @container home-column (max-width: 559px) {
    .home-cell__resize { display: none; }
    .home-groups:not(.is-editing) .home-cell__grip { display: none; }
    .home-cell::before { inset-inline: -3px; }
    .home-cell__away { margin-inline-end: 0; }
    .home-cell.is-editing { > .home-cell__head { position: static; margin-block-end: 4px; padding-inline-start: 26px; } > .home-cell__grip { inset-block-start: 4px; inset-inline-start: 0; place-items: center start; } }
    .immersive-home .mw-first-page__meta:has(> .home-bar:not([hidden])) { margin-inline: 0; padding-inline: 0; }
  }
  @media (hover: none) { .home-groups:not(.is-editing) :is(.home-cell__grip, .home-cell__resize) { display: none; } }
  .home-cell__options { display: grid; gap: 10px; margin-block: 2px 14px; padding-block-end: 14px; border-block-end: 1px solid var(--line); cursor: default; }
  .home-cell.is-open::before { opacity: 1; }
  .home-cell__field { display: grid; grid-template-columns: 5em minmax(0, 1fr); align-items: center; justify-items: start; gap: 4px 10px; min-inline-size: 0; font-size: 13px; > span:first-child { color: var(--muted); } > .mw-toggle-group { max-inline-size: 100%; overflow-x: auto; scrollbar-width: none; > .mw-toggle { flex: none; white-space: nowrap; } } }
  .home-cell[data-home-width="2"] > .home-cell__options .home-cell__field { grid-template-columns: minmax(0, 1fr); }
  .home-cell__text { inline-size: 100%; resize: vertical; }
  .home-add { margin-block-start: 18px; > h2 { margin: 0; font-size: 17px; line-height: 24px; font-weight: var(--weight-title, 600); } }
  .home-add__groups { display: flex; flex-wrap: wrap; gap: 14px 34px; }
  .home-add__group { margin-block-start: 14px; min-inline-size: 0; h3 { margin: 0 0 7px; color: var(--muted); font-size: var(--type-note-size, 12px); line-height: 18px; font-weight: var(--weight-body, 400); } }
  .home-add__tiles, .home-add__away, .home-add__pick { display: flex; flex-wrap: wrap; gap: 12px; }
  .home-add__pick { margin-block-start: 12px; gap: 8px; align-items: center; p { flex: 1 0 100%; margin: 0; font-size: 13px; } }
  .home-add__waiting { margin: 18px 0 0; color: var(--muted); font-size: var(--type-note-size, 12px); line-height: 18px; text-wrap: pretty; }
  .home-add__tile { display: grid; gap: 6px; inline-size: 116px; padding: 0; border: 0; background: none; color: var(--ink); font: inherit; font-size: var(--type-note-size, 12px); line-height: 18px; text-align: start; overflow-wrap: anywhere; align-content: start; cursor: pointer; }
  .home-add__mini { display: flex; align-items: center; justify-content: center; gap: 4px; block-size: 64px; padding: 10px 14px; border-radius: 11px; overflow: hidden; background: color-mix(in srgb, var(--ink) 4%, var(--paper));
    b { font-size: 20px; font-weight: var(--weight-title, 600); letter-spacing: -.03em; } :is(s, q, u, em, i) { display: block; text-decoration: none; background: color-mix(in srgb, var(--ink) 34%, var(--paper)); }
    q { inline-size: 14px; block-size: var(--h, 50%); border-radius: 3px 3px 0 0; quotes: none; } u { flex: var(--g, 1); block-size: 10px; &:first-child { background: color-mix(in srgb, var(--ink) 80%, var(--paper)); } &:last-child { background: color-mix(in srgb, var(--ink) 16%, var(--paper)); } }
    s { inline-size: var(--w, 100%); block-size: 4px; border-radius: 2px; } em { flex: 1; block-size: 34px; border-radius: 5px; background: color-mix(in srgb, var(--ink) 18%, var(--paper)); } i { inline-size: 60%; block-size: 4px; border-radius: 2px; background: linear-gradient(90deg, var(--ink) var(--w, 50%), var(--line) var(--w, 50%)); }
    svg { inline-size: 100%; block-size: 100%; path { fill: none; stroke: var(--ink); stroke-width: 2; vector-effect: non-scaling-stroke; } } }
  .home-add__mini:is([data-look="list"], [data-look="text"], [data-look="progress"]) { flex-direction: column; align-items: flex-start; gap: 7px; }
  .home-add__mini:is([data-look="page"], [data-look="view"]) svg { inline-size: 22px; block-size: 22px; color: var(--muted); }
  .home-add__mini[data-look="columns"] { align-items: flex-end; }
  .home-add__tile:is(:hover, :focus-visible) .home-add__mini { background: color-mix(in srgb, var(--ink) 8%, var(--paper)); }
  .home-groups button:focus-visible { outline: var(--focus-stroke, 2px solid var(--accent)); outline-offset: 2px; }
  /* What a plugin draws itself, in its own frame and at the height it asked for. */
  .home-view { display: block; inline-size: 100%; block-size: 240px; border: 0; border-radius: 14px; background: none; &[data-height="short"] { block-size: 140px; } &[data-height="tall"] { block-size: 400px; } }
  .home-text-block { font-size: 15px; line-height: 1.8; p { margin: 0 0 .5em; white-space: pre-wrap; overflow-wrap: anywhere; &:last-child { margin-block-end: 0; } } }
  .home-cell__body h2 { white-space: pre-wrap; overflow-wrap: anywhere; }
  /* What the person puts here themself. A tall picture keeps its shape and stops at the height of the window. */
  .home-picture { margin: 0; img { display: block; inline-size: auto; block-size: auto; max-inline-size: 100%; max-block-size: min(70vh, 640px); border-radius: 14px; background: color-mix(in srgb, var(--ink) 4%, var(--paper)); }
    &[data-height] img { inline-size: 100%; block-size: 220px; max-block-size: none; object-fit: cover; } &[data-height="short"] img { block-size: 140px; } &[data-height="tall"] img { block-size: 360px; } &[data-whole] img { object-fit: contain; }
    figcaption { margin-block-start: 8px; color: var(--muted); font-size: var(--type-note-size, 12px); line-height: 18px; overflow-wrap: anywhere; } }
  .home-ink { display: block; inline-size: 100%; block-size: auto; border-radius: 14px; background: color-mix(in srgb, var(--ink) 4%, var(--paper));
    path { fill: none; stroke: var(--ink); stroke-linecap: round; stroke-linejoin: round; } path[data-tone="accent"] { stroke: var(--accent); } path[data-tone="amber"] { stroke: var(--amber); } path[data-tone="red"] { stroke: var(--red); }
    &.is-live { touch-action: none; cursor: crosshair; box-shadow: inset 0 0 0 1px var(--line); } }
  .home-pens { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; }
  .home-pens__tone { display: grid; place-items: center; inline-size: 30px; block-size: 30px; padding: 0; border: 0; border-radius: 50%; background: none; cursor: pointer; --tone: var(--ink);
    &::before { content: ""; inline-size: 16px; block-size: 16px; border-radius: 50%; background: var(--tone); } &[aria-pressed="true"] { box-shadow: inset 0 0 0 2px var(--ink); }
    &[data-tone="accent"] { --tone: var(--accent); } &[data-tone="amber"] { --tone: var(--amber); } &[data-tone="red"] { --tone: var(--red); } }
  .home-cell__caption { flex: 1 1 180px; }
  /* Under a finger each of these is as large as any other control (DESIGN, touch). */
  @media (max-width: 760px), (pointer: coarse) {
    .home-cell__grip, .home-ask__change button, .home-pens__tone { min-inline-size: 44px; min-block-size: 44px; }
    .home-cell__head, .home-cell__title { block-size: 44px; line-height: 44px; }
    .home-cell:not(.is-bare).is-editing > .home-cell__grip { inset-block-start: 0; }
    .home-cell.is-bare.is-editing > .home-cell__grip { inset-block-start: -44px; }
    @container home-column (max-width: 559px) {
      .home-cell.is-editing > .home-cell__head { padding-inline-start: 44px; }
      .home-cell.is-bare.is-editing > .home-cell__grip { inset-block-start: 0; }
    }
  }
  .home-add__said { margin: 10px 0 0; font-size: var(--type-note-size, 12px); line-height: 18px; color: var(--muted); overflow-wrap: anywhere; }
  .home-custom-block__slot { min-inline-size: 0; }
  .home-custom-block__frame { display: block; inline-size: 100%; min-block-size: 120px; border: 0; background: transparent; }
  .desk-panel { margin-block: .75rem; min-width: 0; overflow-wrap: anywhere; }
  .desk-panel summary { cursor: pointer; padding-block: .55rem; }
  .desk-panel > div, .desk-panel > div > div:not(.desk-actions) { display: grid; gap: .65rem; min-width: 0; }
  .desk-panel :is(input, textarea) { width: 100%; min-width: 0; }
  .desk-panel .mw-btn { white-space: normal; height: auto; justify-self: start; text-align: start; max-width: 100%; }
  .desk-panel .desk-actions { display: flex; flex-wrap: wrap; gap: .5rem; align-items: center; }
  .desk-panel img { max-width: 100%; height: auto; }
  .desk-panel .desk-body { white-space: pre-wrap; user-select: text; }
  .desk-panel .desk-entry { padding-block: .25rem; }
  .desk-panel .mw-muted { margin-block: .35rem; font-size: var(--type-note-size, 12px); line-height: 1.6; }
  [data-personal-tasks-body] > section > h3 { margin: .6rem 0 .2rem; color: var(--muted); font-size: var(--type-note-size, 12px); line-height: var(--type-note-line-height, 1.6); font-weight: 600; }
  /* One question and its ways on (decision 110 ⑦): no frame, one full button, and the other two as words beside it, for this is the only
     thing on the page to answer. Narrow, the ways take a line each. */
  .home-first-run { margin-block-start: 26px; }
  .home-first-run h2 { margin: 0; font-size: 17px; font-weight: 600; line-height: 1.5; overflow-wrap: anywhere; text-wrap: balance; }
  .home-first-run > p { margin: 4px 0 0; color: var(--muted); font-size: 13px; line-height: 1.6; }
  .home-first-run__ways { display: flex; flex-wrap: wrap; gap: 4px; margin-block-start: 14px; }
  .home-first-run__ways > .mw-btn:not(.mw-btn--primary, :first-child) { border-color: transparent; background: none; box-shadow: none; color: var(--ink-soft); font-weight: var(--weight-control, 500); }
  .home-first-run__ways > .mw-btn:not(.mw-btn--primary, :first-child):hover { background: var(--nav-hover); color: var(--ink); }
  .home-first-run > .home-first-run__error { margin-block-start: 10px; color: var(--red); }
  @container (max-width: 400px) {
    .home-first-run__ways { flex-direction: column; align-items: flex-start; }
  }
  /* 「记一句」: one soft field, its place and its files inside it; the edge comes with the caret. The line grows with the words. */
  .jot { margin: 0; }
  .jot--line { margin-block: 18px 0; }
  .jot__row { display: flex; align-items: flex-end; gap: 4px; padding: 6px 8px 6px 16px; border-radius: var(--r-card); background: var(--control-fill); transition: background-color var(--dur-hover) var(--ease-quint), box-shadow var(--dur-hover) var(--ease-quint); }
  .jot__row:has(.jot__text:focus) { background: var(--paper); box-shadow: inset 0 0 0 1px var(--control-ring); }
  .jot .jot__text { display: block; box-sizing: border-box; flex: 1; inline-size: 100%; min-inline-size: 0; min-block-size: 38px; margin: 0; padding: 8px 0; border: 0; outline: 0; background: none; color: var(--ink); font: inherit; font-size: 15px; line-height: 22px; }
  /* The whole field says where the caret is. */
  body.immersive-workbench .jot .jot__text:focus-visible { outline: 0; }
  html[data-resolved-theme="dark"] .jot .jot__text { background: none; }
  .jot .jot__text::placeholder { color: var(--muted); }
  .jot[aria-busy="true"] .jot__text { color: var(--muted); }
  .jot .mw-select-picker { flex: none; inline-size: auto; max-inline-size: 45%; }
  .jot .mw-select-picker__trigger { min-block-size: 30px; margin-block: 4px; padding-inline: 8px 22px; border: 0; border-radius: var(--r-control); background-color: transparent; box-shadow: none; color: var(--ink-soft); font: inherit; font-size: 13px; font-weight: var(--weight-control, 500); white-space: nowrap; }
  .jot .mw-select-picker__trigger > span { overflow: hidden; text-overflow: ellipsis; }
  @media (hover: hover) and (pointer: fine) { .jot .mw-select-picker__trigger:hover { background-color: var(--nav-hover); color: var(--ink); } }
  .jot__row > .mw-btn { flex: none; margin-block: 4px; }
  @media (max-width: 760px), (pointer: coarse) {
    .jot .jot__text { min-block-size: 44px; padding-block: 11px; }
    .jot .mw-select-picker__trigger, .jot__row > .mw-btn { margin-block: 0; }
  }
  .jot__note { margin: 6px 0 0; color: var(--muted); font-size: var(--type-note-size, 12px); line-height: var(--type-note-line-height, 1.6); overflow-wrap: anywhere; }
  /* The line under the home's field is kept open, so what is said there moves nothing below it. */
  .jot--line .jot__note { min-block-size: 1.6em; padding-inline: 16px; }
  .jot__note[data-tone="error"] { color: var(--red); }
  .home-row .mw-presentation__row-title:is([aria-haspopup], [role="button"]) { cursor: pointer; }
  @media (max-width: 760px), (pointer: coarse) {
    [data-personal-tasks] > summary { min-block-size: 44px; align-content: center; }
    .home-row .mw-presentation__row-title:is([aria-haspopup], [role="button"]) { display: inline-flex; align-items: center; min-block-size: 44px; }
  }
  .home-row .mw-presentation__more { z-index: 1; }
  .home-row .mw-presentation__more[open] { z-index: 2; }
  .home-row:has(>.surface-correction-menu) { position: relative; }
  .surface-correction-menu { position: absolute; inset-block-start: .3rem; inset-inline-end: .35rem; }
  .home-row:has(>.surface-correction-menu) .mw-presentation__band,
  .home-row:has(>.surface-correction-menu) .mw-presentation--chip { padding-inline-end: 2.75rem; }
  .surface-correction-reason { display: flex; flex-wrap: wrap; gap: .35rem .65rem; align-items: center; justify-content: space-between; color: var(--muted); min-inline-size: 0; }
  /* The reason's words take the line's free space and wrap inside it, so the scope's menu stays on the line at the end:
     with its max-content width the reason pushed the menu to a second line at the left edge, where a right-aligned menu
     opened 120px off screen at 390px (overlay-placement VUX-29). */
  .surface-correction-reason > div:not(.surface-correction-recovery) { flex: 1 1 0; min-inline-size: 0; }
  .surface-correction-reason p { margin: 0; overflow-wrap: anywhere; }
  /* The scope is a note in the type scale, not the browser's small step (which lands on 10px). */
  .surface-correction-reason small { font-size: var(--type-note-size, 12px); line-height: var(--type-note-line-height, 1.6); }
  .surface-correction-recovery { display: flex; flex-wrap: wrap; align-items: center; gap: .4rem; }
  .discussion-display-defaults { display: flex; justify-content: flex-end; padding-inline: .5rem; }
  dialog.mw-dialog.home-peek { inline-size: min(100% - 2rem, 30rem); max-block-size: min(85dvh, 32rem); padding: 1rem; }
  .home-offers-controls { display: flex; flex-wrap: wrap; gap: .45em; }
  .home-offers-note { color: var(--muted); }
  .home-offers-result pre { overflow-wrap: anywhere; white-space: pre-wrap; }
  .home-peek__bar { display: flex; justify-content: end; margin-block-end: .4rem; }
  @media (max-width: 600px), (pointer: coarse) {
    dialog.mw-dialog.home-peek { inset: auto 0 0; margin: 0; inline-size: 100%; max-inline-size: none; max-block-size: 90dvh; border-radius: var(--r-sheet) var(--r-sheet) 0 0; }
  }
`;
})();
