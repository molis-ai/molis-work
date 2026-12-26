import { ITEM_ROW_STYLES, PRESENTATION_FORM_STYLES } from "@molis-ai/molis-work-design-system";
import { FIRST_PAGE_STYLES } from "@molis-ai/molis-work-plugin-sdk/ui";
import { INSTALL_DETAIL_STYLES } from "./install-details.js";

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
.mw-platform-area__kicker{display:inline-flex;align-items:center;gap:6px;flex:none;height:22px;padding:0 8px 0 6px;border-radius:var(--r-tag);background:var(--accent-soft);color:var(--accent);font-size:11px;font-weight:var(--weight-control,560);white-space:nowrap}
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
 * buttons (cancel and the step's own); in the narrow step each is a 44px target, side by side where both labels fit and stacked
 * (the step's own on top) where they do not, so the header's fixed line still leaves the middle its floor at the smallest window (ASC-71). Another way
 * (换一个) is a quiet button in the body, beside the key field where there is one; what the card answers sits right under that field.
 * The accounts to choose from are the component board's choices, one a line.
 */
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
.send-area__row.is-list{align-items:start;grid-template-columns:6em minmax(0,1fr);line-height:1.6}.send-area__row.is-list>ul{display:grid;gap:4px;margin:0;padding:0;list-style:none;overflow-wrap:anywhere}.send-area__row.is-list em{margin-left:6px;padding:2px 6px;border-radius:6px;background:var(--accent-soft);color:var(--accent);font-size:12px;font-style:normal;font-weight:600;white-space:nowrap}.send-area__row.is-list small{display:block;color:var(--muted);font-size:12px;line-height:18px}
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
.connection-need-area__scope,.connection-need-area__hint{margin:0;color:var(--muted);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.mw-platform-area__head>.connection-need-area__scope{flex:1 0 100%;min-width:0}
.connection-need-area__more{display:flex;justify-content:flex-start;min-width:0}
.connection-need-area__note{margin:0;color:var(--muted);font-size:12px;line-height:18px}.connection-need-area__note:empty{display:none}
.connection-need-area__note.is-error{color:color-mix(in srgb,var(--red) 78%,var(--ink))}
.connection-need-area__foot{display:flex;align-items:center;justify-content:flex-end;gap:8px;min-width:0;height:44px}
.connection-need-area__foot .mw-btn{flex:none;max-width:100%}
@container (max-width:479.98px){.connection-need-area__foot{flex-flow:row-reverse wrap-reverse;align-items:stretch;height:auto}.connection-need-area__foot .mw-btn{flex:1 1 auto;min-height:44px}}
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
.letter-area__head:focus-within{box-shadow:0 1px 0 var(--accent)}
.letter-area__body{display:grid;grid-template-rows:auto minmax(72px,1fr);gap:2px;min-height:0;overflow:auto;overscroll-behavior:contain;padding:8px 12px;border-radius:var(--r-card);background:var(--paper);box-shadow:inset 0 0 0 1px var(--line)}
.letter-area__body:focus-within{box-shadow:inset 0 0 0 1px var(--accent)}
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

/**
 * The install sheet on a plugin page (src/browser/plugin-frame/package-install.ts; specs/plugin-builder-upgrade/spec.md §7.0; design in
 * docs/design/studio-package-install): a platform area (`mw-platform-area`, styles/platform-area.ts) whose height is the shell's. Four
 * parts of the component board are new here: the sheet (`install-sheet`: the band that says who draws it, the head, its one list of
 * permissions, the foot, a result in the sheet's own place), the permission tile (`install-tile`: a tinted mark, a name, one line; install
 * means grant, so a tile is read, not pressed), the chip (`install-chip`) and the three steps
 * (`install-steps`). Every part has a fixed height, so the height the shell counts (`packageInstallHeight`) is the height drawn: the
 * sheet stands in one screen and only a package asking for more than the cap makes the middle scroll. Every line is one line, cut short.
 * A tile that lists exact addresses (`[data-addresses]`: the sites a package reaches, a service it reaches with the person's account) is
 * its name and note, then one 16px monospaced line per address, at most three, the last folding the rest.
 * Under 480px (the area's narrow step) the foot stacks, its buttons are 44px targets and an
 * upgrade's three chips take two lines. The sheet's outline is drawn over its parts (`::after`), so the band and the foot do not hide it.
 */
export const PACKAGE_INSTALL_AREA_STYLES = `
${INSTALL_DETAIL_STYLES}
.install-sheet__main > .install-facts { margin: 0 20px 8px; }
.install-sheet__head > button { flex: none; }
.install-sheet__lasting { margin: 0; color: var(--muted); font-size: 12px; line-height: 18px; }
.install-sheet{position:relative;gap:0;padding:0;border-radius:16px;background:var(--paper);box-shadow:none}
.install-sheet::after{content:"";position:absolute;inset:0;border-radius:inherit;box-shadow:inset 0 0 0 1px var(--line-strong);pointer-events:none}
.install-sheet__band{display:flex;align-items:center;justify-content:space-between;gap:12px;min-width:0;height:32px;padding:0 16px;background:var(--accent-soft);color:var(--accent-strong);font-size:12px;white-space:nowrap}
.install-sheet__by{display:inline-flex;align-items:center;gap:6px;flex:none}.install-sheet__by svg{width:14px;height:14px}.install-sheet__by strong{font-weight:var(--weight-strong,600)}
.install-sheet__guard{min-width:0;overflow:hidden;text-overflow:ellipsis;opacity:.8}
.install-sheet__main{min-height:0;overflow:auto;overscroll-behavior:contain}
.install-sheet__head{display:flex;align-items:center;gap:12px;box-sizing:border-box;height:76px;padding:14px 20px 12px}
.install-sheet__app{flex:none;display:grid;place-items:center;width:44px;height:44px;border-radius:12px;background:var(--accent-soft);color:var(--accent-strong);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--accent) 18%,transparent)}
.install-sheet__app svg{width:22px;height:22px}
.install-sheet__id{flex:1;min-width:0;display:grid;gap:6px}
.install-sheet__name{display:flex;align-items:center;gap:8px;min-width:0;height:22px}
.install-sheet__name strong{min-width:0;overflow:hidden;font-size:17px;line-height:22px;font-weight:var(--weight-strong,600);text-overflow:ellipsis;white-space:nowrap}
.install-sheet__ver{flex:none;display:inline-flex;align-items:center;height:20px;padding:0 8px;border-radius:999px;background:var(--rail);color:var(--muted);font-size:11px;font-weight:var(--weight-strong,600);font-variant-numeric:tabular-nums}
.install-sheet__ver[data-new]{background:var(--action);color:var(--action-ink)}
.install-sheet__arrow{flex:none;display:inline-grid;color:var(--muted)}.install-sheet__arrow svg{width:12px;height:12px}
.install-sheet__meta{display:flex;gap:6px;min-width:0;height:22px;overflow:hidden}
.install-sheet__chips{flex:0 1 auto;display:flex;gap:6px;min-width:0;height:22px;overflow:hidden}
.install-sheet__chips[data-center]{flex:none;flex-wrap:wrap;justify-content:center;max-width:100%}
.install-sheet__author{flex:0 0 auto;max-width:100%;min-width:0;overflow:hidden;color:var(--muted);font-size:12px;line-height:22px;text-overflow:ellipsis;white-space:nowrap}
.install-chip{display:inline-flex;align-items:center;gap:5px;min-width:0;height:22px;padding:0 8px 0 6px;border-radius:999px;background:var(--rail);color:var(--ink-soft);font-size:12px;white-space:nowrap}
.install-chip svg{flex:none;width:12px;height:12px}.install-chip>span{overflow:hidden;text-overflow:ellipsis}
.install-sheet__replacement{margin:0 20px 8px;color:var(--ink-soft);font-size:13px;line-height:18px;overflow-wrap:anywhere}
.install-sheet__replacement p{margin:0}
.install-sheet__news{display:flex;align-items:center;gap:8px;height:32px;margin:0 20px 12px;padding:0 12px;border-radius:10px;background:color-mix(in srgb,var(--accent-soft) 60%,transparent);white-space:nowrap;overflow:hidden}
.install-sheet__news svg{flex:none;width:14px;height:14px;color:var(--accent-strong)}.install-sheet__news span{overflow:hidden;text-overflow:ellipsis}
.install-sheet__grid{display:grid;grid-template-columns:minmax(0,1fr);gap:16px;padding:4px 20px 16px}
@container (min-width:640px){.install-sheet__grid:not([data-single]){grid-template-columns:minmax(0,1fr) minmax(0,1fr)}}
.install-sheet__grid section{display:grid;grid-template-columns:minmax(0,1fr);align-content:start;gap:8px;min-width:0}
.install-sheet :is(.install-sheet__grid,.install-sheet__keys) h4{display:flex;align-items:baseline;gap:8px;height:18px;margin:0;color:var(--ink-soft);font-size:12px;line-height:18px;font-weight:var(--weight-strong,600);white-space:nowrap}
.install-sheet h4 span{min-width:0;overflow:hidden;color:var(--muted);font-weight:400;text-overflow:ellipsis}
.install-sheet__tiles{display:grid;gap:8px;margin:0;padding:0;list-style:none}
.install-tile{display:grid;grid-template-columns:32px minmax(0,1fr) auto;align-items:center;column-gap:10px;box-sizing:border-box;height:52px;padding:0 12px 0 10px;border-radius:12px;background:var(--rail);box-shadow:inset 0 0 0 1px transparent;transition:background var(--dur-hover,130ms) var(--ease-quint),box-shadow var(--dur-hover,130ms) var(--ease-quint)}
.install-tile__copy{display:grid;gap:1px;min-width:0}
.install-tile__copy strong{display:flex;align-items:center;gap:6px;min-width:0;font-size:13px;line-height:18px;font-weight:var(--weight-control,560)}
.install-tile__copy strong>span,.install-tile__copy>span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.install-tile__copy>span{color:var(--muted);font-size:12px;line-height:16px}
li.install-tile:focus-visible{outline:var(--focus-stroke);outline-offset:2px}
.install-tile__mark{display:grid;place-items:center;width:32px;height:32px;border-radius:8px;background:var(--paper);color:var(--ink-soft);box-shadow:inset 0 0 0 1px var(--line)}
.install-tile__mark svg{width:16px;height:16px}
.install-tile__mark:not([data-tint=plain]){box-shadow:none}
.install-tile__mark[data-tint=blue]{background:var(--blue-soft);color:var(--blue)}.install-tile__mark[data-tint=green]{background:var(--green-soft);color:var(--green)}
.install-tile :is(.install-tile__mark,.install-tile__tag)[data-tint=amber]{background:var(--amber-soft);color:var(--amber)}
.install-tile :is(.install-tile__mark,.install-tile__tag)[data-tint=accent]{background:var(--accent-soft);color:var(--accent-strong)}
.install-tile[data-addresses]{height:auto;grid-template-rows:36px auto;padding-top:8px;padding-bottom:8px}
.install-tile__addresses{grid-column:2/-1;display:grid;margin:4px 0 0;padding:0;list-style:none}
.install-tile__addresses>li{display:flex;align-items:center;gap:6px;min-width:0;height:16px;color:var(--ink-soft);font-size:12px;line-height:16px;white-space:nowrap}
.install-tile__addresses>li>:is(code,span){min-width:0;overflow:hidden;text-overflow:ellipsis}
.install-tile__addresses>li>code{font-family:var(--font-mono,ui-monospace,monospace);font-size:12px}
.install-tile__addresses [data-address-more]>button{min-width:0;height:16px;padding:0;border:0;background:none;color:var(--accent-strong);font:inherit;font-size:12px;line-height:16px;cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.install-tile__addresses [data-address-more]>button:hover{text-decoration:underline}
.install-tile__addresses [data-address-more]>button:focus-visible{outline:var(--focus-stroke);outline-offset:2px;border-radius:2px}
.install-addresses{width:min(420px,calc(100vw - 32px));max-height:min(480px,calc(100vh - 32px));box-sizing:border-box;padding:12px 14px;overflow-y:auto}
@supports (anchor-name:--x){.install-addresses:popover-open{position:fixed;inset:auto;top:calc(anchor(bottom) + 6px);left:anchor(left);margin:0;position-try-fallbacks:flip-block,flip-inline}}
.install-addresses>strong{display:block;margin:0 0 8px;font-size:13px;font-weight:var(--weight-strong,600);color:var(--ink)}
.install-addresses ul{display:grid;gap:6px;margin:0;padding:0;list-style:none}
.install-addresses li{display:grid;grid-template-columns:minmax(0,1fr) auto;column-gap:8px;row-gap:2px;align-items:center;min-width:0;line-height:16px}
.install-addresses code{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:var(--font-mono,ui-monospace,monospace);font-size:12px;color:var(--ink)}
.install-addresses em{height:16px;padding:0 6px;border-radius:999px;background:var(--accent-soft);color:var(--accent-strong);font-style:normal;font-size:11px;line-height:16px;font-weight:var(--weight-strong,600)}
.install-addresses small{grid-column:1/-1;color:var(--muted);font-size:12px;line-height:16px}
.install-tile__addresses>li>em{flex:none;height:16px;padding:0 6px;border-radius:999px;background:var(--accent-soft);color:var(--accent-strong);font-style:normal;font-size:11px;line-height:16px;font-weight:var(--weight-strong,600)}
.install-tile__tag{flex:none;height:16px;padding:0 6px;border-radius:999px;font-style:normal;font-size:11px;line-height:16px;font-weight:var(--weight-strong,600)}
.install-sheet__strip{display:flex;align-items:center;gap:8px;height:28px;margin:0;padding:0 4px;color:var(--muted);font-size:12px;white-space:nowrap;overflow:hidden}
.install-sheet__strip svg{flex:none;width:14px;height:14px}.install-sheet__strip span{overflow:hidden;text-overflow:ellipsis}
.install-sheet__prompt>summary{cursor:pointer;list-style:none}.install-sheet__prompt>summary::-webkit-details-marker{display:none}
.install-sheet__prompt-body{margin:4px 4px 8px 26px;padding:8px 10px;border-radius:6px;background:var(--rail);color:var(--ink-soft);font-family:var(--font-mono,ui-monospace,monospace);font-size:12px;line-height:18px;white-space:pre-wrap;overflow-wrap:anywhere;max-height:240px;overflow-y:auto}
.install-sheet__foot{display:flex;align-items:center;justify-content:space-between;gap:12px;box-sizing:border-box;min-width:0;height:60px;padding:0 20px;border-top:1px solid var(--line);background:color-mix(in srgb,var(--rail) 45%,var(--paper))}
.install-sheet__sum{min-width:0;overflow:hidden;color:var(--muted);font-size:12px;font-variant-numeric:tabular-nums;text-overflow:ellipsis;white-space:nowrap}
.install-sheet__sum.is-note{color:var(--ink)}
.install-sheet__acts{display:flex;flex:none;gap:8px}
.install-sheet .mw-btn{flex:none;height:36px;min-height:0;margin-block:0}
.install-steps{display:flex;align-items:center;max-width:100%;margin:0 auto;padding:0;overflow:hidden;list-style:none}
.install-steps li{display:inline-flex;align-items:center;gap:6px;min-width:0;color:var(--muted);font-size:12px;font-weight:var(--weight-control,560);transition:color var(--dur-move) var(--ease-quint)}
.install-steps li>span{white-space:nowrap}
.install-steps li+li::before{content:"";flex:none;width:28px;height:1px;margin:0 10px;background:var(--line-strong)}
.install-steps li:is([data-state=doing],[data-state=done]){color:var(--ink)}.install-steps li[data-state=failed]{color:var(--red)}
.install-steps .mw-state-ring{flex:none;margin:0}
.install-sheet__result{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;min-height:0;padding:16px 24px 20px;overflow:hidden;text-align:center}
.install-sheet__result:focus,.install-sheet__keys:focus{outline:none}
.install-sheet__ring{flex:none;display:grid;place-items:center;width:64px;height:64px;border-radius:50%;background:var(--rail)}
.install-sheet__ring .mw-state-ring{margin:0}.install-sheet__ring>svg:not(.mw-state-ring){width:26px;height:26px;color:var(--amber)}
.install-sheet__result[data-tone=ok] .install-sheet__ring{background:var(--green-soft)}.install-sheet__result[data-tone=bad] .install-sheet__ring{background:var(--red-soft)}.install-sheet__result[data-tone=warn] .install-sheet__ring{background:var(--amber-soft)}
.install-sheet__result h3{margin:0;font-size:17px;line-height:24px;font-weight:var(--weight-strong,600)}
.install-sheet__result p{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;max-width:440px;margin:0;overflow:hidden;color:var(--ink-soft);line-height:20px;overflow-wrap:anywhere;text-wrap:pretty}
.install-sheet__result p.install-sheet__note{color:var(--ink);font-size:12px}.install-sheet__note:empty{display:none}
.install-sheet__result .install-sheet__acts{flex-wrap:wrap;justify-content:center;margin-top:8px}
.install-sheet[data-stage=line]{grid-template-rows:1fr;padding:0 14px;animation:none}
.install-sheet__line{display:flex;align-items:center;min-width:0}
.install-sheet__line p{flex:1;min-width:0;margin:0;overflow:hidden;font-size:13px;text-overflow:ellipsis;white-space:nowrap}.install-sheet__line p:focus{outline:none}
@container (max-width:479.98px){
.install-sheet__guard{display:none}
.install-sheet__head{gap:10px;height:70px;padding:12px 12px 8px}.install-sheet__head:not([data-rows="1"]){align-items:flex-start}.install-sheet__head[data-rows="2"]{height:98px}
.install-sheet__meta{flex-wrap:wrap;height:auto}.install-sheet__meta>*{flex:1 0 100%;max-width:none}
.install-sheet__app{width:36px;height:36px;border-radius:10px}.install-sheet__app svg{width:18px;height:18px}
.install-sheet__replacement{margin:0 12px 6px}
.install-sheet__news{margin:0 12px 8px}
.install-sheet__grid{gap:10px;padding:4px 12px 8px}.install-sheet__grid section,.install-sheet__tiles{gap:6px}
.install-tile{height:48px}.install-tile[data-addresses]{height:auto;padding-top:6px;padding-bottom:6px}.install-sheet__strip{height:22px}
.install-sheet__foot{flex-direction:column;align-items:stretch;justify-content:center;gap:6px;height:96px;padding:0 12px}
.install-sheet__sum{text-align:center}
.install-sheet__foot .install-sheet__acts{display:grid;grid-template-columns:auto minmax(0,1fr)}
.install-sheet .mw-btn{height:44px}
.install-steps li{gap:4px}
.install-steps li+li::before{width:8px;margin:0 2px}
.install-tile__addresses [data-address-more]>button{height:44px;margin:-14px 0}
.install-sheet__result{padding:12px 16px 16px}
}
@media (prefers-reduced-motion:reduce){.install-tile,.install-steps li{transition:none}}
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
    &[aria-pressed="true"] { color: var(--accent); }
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
  return PRESENTATION_FORM_STYLES + FIRST_PAGE_STYLES + `
.surface-slot-body{height:100%;display:grid;grid-template-rows:auto minmax(0,1fr) auto;background:var(--paper);color:var(--ink)}
.surface-slot-body>[data-framed-scroll]{overflow:auto;display:grid;align-content:start;gap:6px;padding-inline:4px}
.surface-slot-edge{display:flex;align-items:center;gap:6px;min-height:8px;padding-inline:4px}
.surface-slot-edge:not(:empty){padding-block:4px}
.assistant-attention-objects{display:grid;gap:6px;min-width:0}
.assistant-attention-objects:empty{display:none}
  .immersive-plugin-stage > .immersive-home, .tab-pane-body > .immersive-home { padding: 0; min-block-size: 0; block-size: 100%; overflow: hidden; display: flex; flex-direction: column; position: relative; }
  /* The first page: one column to read and a margin of sources (the parts and their styles are the SDK's, FIRST_PAGE_STYLES). */
  .immersive-home .home-scroll { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; padding: 34px 24px 48px; }
  /* Keep the reading column over the input even before sources arrive. Use the sheet's
     right edge so an open directory or side panel only moves it when it would be clipped. */
  :is(.tab-pane[data-at-start][data-at-end], .tab-workspace-panes[data-focused-only]) .immersive-home .home-scroll {
    --home-gutter: var(--frame-gap);
    --home-column: var(--work-line-width);
    padding-inline: clamp(var(--home-gutter), 100% + var(--stage-end) - (100vw + var(--home-column)) / 2, 100% - var(--home-column) - var(--home-gutter)) var(--home-gutter);
    /* The SDK puts sources in column 4 on wide pages and below the text in column 2 otherwise.
       Only create the gap and the margin when that fourth column is actually used. */
    & > .mw-first-page__grid { grid-template-columns: 0 minmax(0, var(--home-column)); grid-auto-columns: 56px 216px; }
    @media (max-width: 760px) {
      --home-column: 100%;
      padding-inline: max(0px, var(--phone-input-inset) - (100vw - 100%) / 2);
    }
  }
  /* The margin's holder is not a box of its own: what the view writes into it stands on the page's grid. */
  .immersive-home .home-margin { display: contents; }
  .home-read-state { margin: 0; color: var(--muted); font-size: var(--type-note-size, 12px); line-height: var(--type-note-line-height, 1.6); min-block-size: 0; }
  .home-read-state:not(:empty) { margin-block-start: 12px; display: flex; align-items: center; flex-wrap: wrap; gap: 8px 12px; }
  .home-read-state p { margin: 0; }
  .home-groups { min-inline-size: 0; }
  /* What was published to the project is something in it, though none of its own. */
  [data-has-references] .home-groups [data-home-group="start"] > .mw-first-page__facts { display: none; }
  .home-rows { display: grid; min-inline-size: 0; }
  .home-recent-row { display: grid; grid-template-columns: 88px minmax(0, 1fr); gap: 12px; padding-block: 10px; }
  .home-recent-row time, .home-recent-row small { color: var(--muted); font-size: var(--type-note-size, 12px); }
  .home-recent-row small { display: block; margin-block-start: 3px; }
  .home-recent-row button { max-inline-size: 100%; text-align: start; overflow-wrap: anywhere; }
  @media (max-width: 480px) { .home-recent-row { grid-template-columns: 68px minmax(0, 1fr); gap: 8px; } }
  .home-row { min-inline-size: 0; }
  .home-row.mw-first-page__row > .mw-badge { margin-inline-start: 88px; }
  /* Why the page is arranged this way is one small line, its scope beside it, not a paragraph of its own. */
  .home-groups > .surface-correction-reason { margin-block-start: 10px; font-size: var(--type-note-size, 12px); line-height: var(--type-note-line-height, 1.6); }
  .home-groups > .surface-correction-reason > div { display: flex; flex-wrap: wrap; align-items: baseline; gap: .1rem .7rem; min-inline-size: 0; }
  .home-rows:empty { display: none; }
  /* Arranging the page (batch 113 home cut 1): each block keeps its own content under one quiet line of controls. */
  .home-adjust-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; margin-block: 14px 6px; }
  .home-block { margin-block-start: 14px; padding-block-start: 10px; border-block-start: 1px solid var(--line); min-inline-size: 0; }
  .home-block__head { display: flex; align-items: baseline; gap: 8px; }
  .home-block__head small { color: var(--muted); font-size: var(--type-note-size, 12px); }
  .home-block.is-hidden .home-block__head b { color: var(--muted); font-weight: 500; }
  .home-adjust { display: flex; flex-wrap: wrap; align-items: end; gap: 6px 10px; margin-block: 6px; }
  .home-adjust__field { display: grid; gap: 2px; color: var(--muted); font-size: var(--type-note-size, 12px); }
  .home-adjust__field .mw-input[type="number"] { inline-size: 6em; }
  .home-adjust__field--wide { flex-basis: 100%; }
  .home-text-block p { margin: 0 0 .5em; white-space: normal; overflow-wrap: anywhere; }
  .home-custom-block__slot { min-inline-size: 0; }
  .home-custom-block__frame { display: block; inline-size: 100%; min-block-size: 120px; border: 0; background: transparent; }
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
  .jot__row:has(.jot__text:focus) { background: var(--paper); box-shadow: 0 0 0 1.35px color-mix(in srgb, var(--accent) 50%, transparent); }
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
    .jot__row > .mw-btn { min-inline-size: 44px; min-block-size: 44px; }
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
