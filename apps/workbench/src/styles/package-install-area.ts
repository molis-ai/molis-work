import { INSTALL_DETAIL_STYLES } from "./install-details.js";

/**
 * The install sheet on a plugin page (src/browser/plugin-frame/package-install.ts; specs/plugin-builder-upgrade/spec.md §7.0; design in
 * docs/design/studio-package-install): a platform area (`mw-platform-area`, styles/platform-area.ts) whose height is the shell's. Four
 * parts of the component board are new here: the sheet (`install-sheet`: the band that says who draws it, the head, its one list of
 * permissions, the foot, a result in the sheet's own place), the permission tile (`install-tile`: a tinted mark, a name, one line; install
 * means grant, so a tile is read, not pressed), the chip (`install-chip`) and the three steps
 * (`install-steps`). The shell reserves row heights in `packageInstallHeight`. Access and scope notices wrap in full.
 * The middle can scroll when a package asks for more than the cap holds.
 * A tile that lists exact addresses (`[data-addresses]`: the sites a package reaches, a service it reaches with the person's account) is
 * its name and note, then one 16px monospaced line per address, at most three, the last folding the rest.
 * Under 480px (the area's narrow step) the foot stacks, its buttons keep a 44px target on touchscreens and the
 * named author has a separate line. The sheet's outline is drawn over its parts (`::after`), so the band and the foot do not hide it.
 */
export const PACKAGE_INSTALL_AREA_STYLES = `
${INSTALL_DETAIL_STYLES}
.install-sheet__main > .install-facts { margin: 0 20px 8px; }
.install-sheet__main[data-joins] > .install-sheet__tiles { margin: 0 20px 8px; }
.install-sheet__head > button { grid-area: 1 / 3; }
.install-sheet__lasting { margin: 0; color: var(--muted); font-size: 12px; line-height: 18px; }
.install-sheet{position:relative;gap:0;padding:0;border-radius:16px;background:var(--paper);box-shadow:none}
.install-sheet::after{content:"";position:absolute;inset:0;border-radius:inherit;box-shadow:inset 0 0 0 1px var(--line-strong);pointer-events:none}
.install-sheet__band{display:flex;align-items:center;justify-content:space-between;gap:12px;min-width:0;height:32px;padding:0 16px;background:var(--accent-soft);color:var(--accent-strong);font-size:12px;white-space:nowrap}
.install-sheet__by{display:inline-flex;align-items:center;gap:6px;flex:none}.install-sheet__by svg{width:14px;height:14px}.install-sheet__by strong{font-weight:var(--weight-strong,600)}
.install-sheet__guard{min-width:0;overflow:hidden;text-overflow:ellipsis;opacity:.8}
.install-sheet__main{min-height:0;overflow:auto;overscroll-behavior:contain}
.install-sheet__main[data-keep]{display:grid;align-content:start;gap:6px;padding:16px 20px 14px}.install-sheet__ask{margin:0 0 4px;font-size:15px;line-height:24px;font-weight:var(--weight-strong,600)}
.install-sheet__main[data-update]{display:grid;align-content:start;gap:8px;padding:16px 20px 14px}.install-sheet__main[data-update]>*{min-width:0}
.install-sheet__main[data-update] .install-sheet__ask{margin:0}.install-sheet__main[data-update]>h4{margin:4px 0 0;color:var(--ink-soft);font-size:12px;line-height:18px;font-weight:var(--weight-strong,600)}.install-sheet__main[data-update] .install-sheet__news{margin-inline:0;margin-bottom:0}
.install-sheet__way{margin:0;color:var(--muted);font-size:12px;line-height:18px;overflow-wrap:anywhere;text-wrap:pretty}
.install-sheet__same>summary{cursor:pointer;list-style:none;padding-inline:1px}.install-sheet__same>summary::-webkit-details-marker{display:none}.install-sheet__same>summary:focus-visible{outline:var(--focus-stroke);outline-offset:2px;border-radius:4px}
.install-sheet__same>summary>span::after{content:"";display:inline-block;width:5px;height:5px;margin:0 0 3px 8px;border:solid currentColor;border-width:0 1.5px 1.5px 0;rotate:45deg}.install-sheet__same[open]>summary>span::after{rotate:225deg;margin-bottom:0}
.install-sheet__same>div{display:grid;gap:8px;padding-top:8px}
.install-sheet__question{padding:10px 12px;border-radius:10px;background:var(--amber-soft)}.install-sheet__question:focus{outline:none}.install-sheet__question p{margin:0;font-size:13px;line-height:20px;overflow-wrap:anywhere}
.install-sheet__result .replace-lines{width:min(440px,100%);text-align:left}
.install-sheet__head{display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:6px 12px;padding:14px 20px 12px}
.install-sheet__app{flex:none;display:grid;place-items:center;width:44px;height:44px;border-radius:12px;background:var(--accent-soft);color:var(--accent-strong);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--accent) 18%,transparent)}
.install-sheet__app svg{width:22px;height:22px}
.install-sheet__name{display:flex;align-items:center;gap:8px;min-width:0;height:22px}
.install-sheet__name strong{min-width:0;overflow:hidden;font-size:17px;line-height:22px;font-weight:var(--weight-strong,600);text-overflow:ellipsis;white-space:nowrap}
.install-sheet__ver{flex:none;display:inline-flex;align-items:center;height:20px;padding:0 8px;border-radius:999px;background:var(--rail);color:var(--muted);font-size:11px;font-weight:var(--weight-strong,600);font-variant-numeric:tabular-nums}
.install-sheet__ver[data-new]{background:var(--action);color:var(--action-ink)}
.install-sheet__arrow{flex:none;display:inline-grid;color:var(--muted)}.install-sheet__arrow svg{width:12px;height:12px}
.install-sheet__meta{grid-column:1/-1;display:flex;flex-wrap:wrap;gap:6px;min-width:0}
.install-sheet__chips{display:flex;flex-wrap:wrap;gap:6px;min-width:0}
.install-sheet__chips[data-center]{flex:none;justify-content:center;max-width:100%}
.install-sheet__author{color:var(--muted);font-size:12px;line-height:22px;overflow-wrap:anywhere}
.install-chip{display:inline-flex;align-items:center;gap:5px;min-width:0;height:22px;padding:0 8px 0 6px;border-radius:999px;background:var(--rail);color:var(--ink-soft);font-size:12px;white-space:nowrap}
.install-chip svg{flex:none;width:12px;height:12px}.install-chip>span{overflow:hidden;text-overflow:ellipsis}
.install-sheet__replacement{margin:0 20px 8px;color:var(--ink-soft);font-size:13px;line-height:18px;overflow-wrap:anywhere}
.install-sheet__replacement p{margin:0}
.install-sheet__news{display:grid;grid-template-columns:14px minmax(0,1fr);align-items:start;gap:8px;box-sizing:border-box;min-height:32px;margin:0 20px 12px;padding:6px 12px;border-radius:10px;background:color-mix(in srgb,var(--accent-soft) 60%,transparent);line-height:18px;white-space:normal;overflow-wrap:anywhere}
.install-sheet__news svg{flex:none;width:14px;height:14px;margin-top:2px;color:var(--accent-strong)}
.install-sheet__inherit{grid-column:2;display:flex;align-items:baseline;gap:6px}
.install-sheet__inherit input{flex:none;margin:0}
.install-sheet__access{display:grid;grid-template-columns:14px minmax(0,1fr);align-items:start;gap:8px;margin:0;padding:0 4px;color:var(--muted);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.install-sheet__access svg{width:14px;height:14px;margin-top:2px}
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
.install-tile__mark[data-tint=blue]{background:var(--blue-soft);color:var(--accent-strong)}.install-tile__mark[data-tint=green]{background:var(--green-soft);color:var(--green)}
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
.install-sheet__strip{display:flex;align-items:center;gap:8px;min-height:28px;margin:0;padding:0 4px;color:var(--muted);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.install-sheet__strip svg{flex:none;width:14px;height:14px}summary.install-sheet__strip span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.install-sheet__prompt>summary{cursor:pointer;list-style:none}.install-sheet__prompt>summary::-webkit-details-marker{display:none}
.install-sheet__prompt-body{margin:4px 4px 8px 26px;padding:8px 10px;border-radius:6px;background:var(--rail);color:var(--ink-soft);font-family:var(--font-mono,ui-monospace,monospace);font-size:12px;line-height:18px;white-space:pre-wrap;overflow-wrap:anywhere;max-height:240px;overflow-y:auto}
.install-sheet__foot{display:flex;align-items:center;justify-content:space-between;gap:12px;box-sizing:border-box;min-width:0;height:60px;padding:0 20px;border-top:1px solid var(--line);background:color-mix(in srgb,var(--rail) 45%,var(--paper))}
.install-sheet__sum{min-width:0;overflow:hidden;color:var(--muted);font-size:12px;font-variant-numeric:tabular-nums;text-overflow:ellipsis;white-space:nowrap}
.install-sheet__sum.is-note{color:var(--ink)}
.install-sheet__acts{display:flex;flex:none;gap:8px}
.install-sheet .mw-btn{flex:none;height:auto;min-height:var(--compact-h);margin-block:0}
.install-steps{display:flex;align-items:center;max-width:100%;margin:0 auto;padding:0;overflow:hidden;list-style:none}
.install-steps li{display:inline-flex;align-items:center;gap:6px;min-width:0;color:var(--muted);font-size:12px;font-weight:var(--weight-control,560);transition:color var(--dur-move) var(--ease-quint)}
.install-steps li>span{min-width:0;white-space:normal;overflow-wrap:anywhere;line-height:16px}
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
.install-sheet[data-stage=waiting] .install-sheet__result p{display:block;font-size:13px}
.install-sheet__result p.install-sheet__note{color:var(--ink);font-size:12px}.install-sheet__note:empty{display:none}
.install-sheet__result .install-sheet__acts{flex-wrap:wrap;justify-content:center;margin-top:8px}
.install-sheet[data-stage=line]{grid-template-rows:1fr;padding:0 14px;animation:none}
.install-sheet__line{display:flex;align-items:center;min-width:0}
.install-sheet__line p{flex:1;min-width:0;margin:0;overflow:hidden;font-size:13px;text-overflow:ellipsis;white-space:nowrap}.install-sheet__line p:focus{outline:none}
@container (max-width:479.98px){
.install-sheet__guard{display:none}
.install-sheet__main:is([data-update],[data-keep]){padding:12px}
.install-sheet__head{column-gap:10px;padding:12px 12px 8px}
.install-sheet__author{flex-basis:100%}
.install-sheet__app{width:36px;height:36px;border-radius:10px}.install-sheet__app svg{width:18px;height:18px}
.install-sheet__replacement{margin:0 12px 6px}
.install-sheet__news{margin:0 12px 8px}
.install-sheet__grid{gap:10px;padding:4px 12px 8px}.install-sheet__grid section,.install-sheet__tiles{gap:6px}
.install-tile{height:48px}.install-tile[data-addresses]{height:auto;padding-top:6px;padding-bottom:6px}.install-sheet__strip{min-height:22px}
.install-sheet__foot{flex-direction:column;align-items:stretch;justify-content:center;gap:6px;height:96px;padding:0 12px}
.install-sheet__sum{text-align:center}
.install-sheet__foot .install-sheet__acts{display:grid;grid-template-columns:auto minmax(0,1fr)}
.install-sheet[data-stage=earlier] .install-sheet__acts{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}.install-sheet[data-stage=earlier] .mw-btn--primary{order:-1;grid-column:1/-1}
.install-steps li{gap:4px}
.install-steps li+li::before{width:8px;margin:0 2px}
.install-tile__addresses [data-address-more]>button{height:44px;margin:-14px 0}
.install-sheet__result{padding:12px 16px 16px}
}
@media (prefers-reduced-motion:reduce){.install-tile,.install-steps li{transition:none}}
`;
