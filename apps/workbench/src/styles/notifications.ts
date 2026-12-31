const FOCUS = "outline:var(--focus-stroke);outline-offset:-2px";
const CLIP = (lines: number) => `display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:${lines};overflow:hidden`;
const CHOICE_ROW = "display:flex;align-items:center;gap:10px";

/** The list behind the 你 circle, its menus and the banner. Loaded with their program the first time one of them is needed. */
export const NOTIFICATION_STYLES = `
.notice-list{position:fixed;z-index:60;display:flex;flex-direction:column;box-sizing:border-box;width:372px;max-width:calc(100vw - 20px);overflow:hidden;border-radius:15px;background:var(--popover);color:var(--ink);box-shadow:var(--lift-3);font-size:13px;line-height:1.5;transform-origin:bottom left;animation:craft-rise-from-bar var(--dur-move) var(--ease-quint)}
.notice-list[hidden],.notice-list [hidden]{display:none}
.notice-head{flex:none;display:flex;align-items:center;gap:4px;padding:10px 8px 4px 16px}
.notice-head h2{flex:1;min-width:0;margin:0;font-size:13px;font-weight:600}
.notice-lost{flex:none;display:flex;align-items:center;gap:8px;margin:2px 8px 4px;padding:6px 4px 6px 10px;border-radius:10px;background:var(--surface-soft);color:var(--muted);font-size:12px}
.notice-lost>span{flex:1;min-width:0}
.notice-body{flex:1 1 auto;min-height:0;padding:0 6px;overflow:auto;overscroll-behavior:contain;overflow-anchor:none}
.notice-body h3{margin:8px 10px 2px;color:var(--muted);font-size:12px;font-weight:500}
.notice-row{position:relative;display:flex;align-items:flex-start;border-radius:10px}
.notice-row:is(:hover,:focus-within){background:var(--nav-hover)}
.notice-row__main{flex:1;min-width:0;display:grid;grid-template-columns:16px minmax(0,1fr) auto;gap:0 10px;align-items:start;padding:9px 0 9px 10px;border:0;border-radius:10px;background:none;color:inherit;font:inherit;text-align:start;cursor:pointer}
.notice-row__main>:is(svg,img){width:16px;height:16px;margin-top:2px;color:var(--muted);object-fit:cover}
.notice-row__words{display:grid;gap:1px;min-width:0;overflow-wrap:anywhere}
.notice-row__text{${CLIP(2)};color:var(--ink)}
.notice-row[data-unseen] .notice-row__text{font-weight:600}
.notice-row[data-unseen]::before{content:"";position:absolute;left:2px;top:16px;width:6px;height:6px;border-radius:50%;background:var(--accent)}
.notice-row__detail{${CLIP(1)};color:var(--ink-soft);font-size:12px}
.notice-row :is(.notice-row__from,time){color:var(--muted);font-size:12px}
.notice-row time{margin-top:1px;white-space:nowrap;font-variant-numeric:tabular-nums}
.notice-row__more{flex:none;display:grid;place-items:center;width:var(--compact-h);height:var(--compact-h);margin:4px 4px 0 2px;border:0;border-radius:8px;background:none;color:var(--muted);cursor:pointer}
.notice-row__more>svg{width:16px;height:16px}
.notice-row__more:is(:hover,[aria-expanded=true]){background:var(--nav-active);color:var(--ink)}
.notice-list :is(.notice-row__main,.notice-row__more,.notice-older):focus-visible{${FOCUS}}
.notice-none{padding:14px 10px 10px}
.notice-none strong{font-weight:600}
.notice-none p{margin:4px 0 0;color:var(--muted);line-height:1.6}
.notice-problem{margin:8px 10px;color:var(--red);font-size:12px}
.notice-older{display:block;width:100%;min-height:var(--compact-h);border:0;border-radius:10px;background:none;color:var(--muted);font:inherit;font-size:12px;cursor:pointer}
.notice-older:hover{background:var(--nav-hover);color:var(--ink)}
.notice-foot{flex:none;display:flex;align-items:center;gap:8px;min-height:38px;padding:2px 8px 4px 16px;color:var(--muted);font-size:12px}
.notice-said:empty{display:none}
.notice-foot .notice-said{flex:1;min-width:0;color:var(--ink)}
.notice-said:not(:empty)~small{display:none}
.notice-foot small{font-size:12px}
.notice-menu{position:fixed;inset:auto;box-sizing:border-box;width:max-content;min-width:230px;max-width:calc(100vw - 20px);margin:0;font-size:13px;text-align:start}
.work-stack-body .notice-menu.mw-menu[data-in-place]{position:static;width:auto;max-width:none;padding:0;border:0;background:none;box-shadow:none;animation:none}
.notice-menu .mw-menu__item{${CHOICE_ROW};min-height:36px}
.notice-menu__mark{display:grid;flex:none;width:16px;height:16px;place-items:center}
.notice-menu__mark>svg{width:14px;height:14px}
.notice-menu__mark[data-empty]>svg{visibility:hidden}
.notice-menu .mw-menu__item>small{flex:none;max-width:190px;color:var(--muted);font-size:12px;font-variant-numeric:tabular-nums}
.notice-menu kbd{flex:none;min-width:18px;padding:0 4px;box-sizing:border-box;border-radius:5px;background:var(--control-fill);color:var(--muted);font:inherit;font-size:11px;line-height:18px;text-align:center}
.notice-pick{display:grid;gap:10px;padding:8px 12px 10px}
.notice-pick label{display:grid;gap:4px;color:var(--muted);font-size:12px}
.notice-pick .mw-btn{justify-self:end}
.notice-banners{position:fixed;z-index:95;top:calc(var(--desktop-titlebar-height,0px) + 12px);right:12px;width:min(340px,calc(100vw - 24px));pointer-events:none}
.notice-banner{position:relative;display:flex;align-items:flex-start;border-radius:15px;background:var(--popover);color:var(--ink);box-shadow:var(--lift-3);font-size:13px;line-height:1.5;pointer-events:auto;animation:notice-arrive var(--dur-arrive) var(--ease-quint)}
.notice-banner__main{flex:1;min-width:0;display:grid;gap:3px;padding:12px 0 13px 14px;border:0;border-radius:15px;background:none;color:inherit;font:inherit;text-align:start;overflow-wrap:anywhere}
button.notice-banner__main{cursor:pointer}
.notice-banner__from{display:flex;align-items:center;gap:7px;min-width:0;color:var(--muted);font-size:12px}
.notice-banner__from>:is(svg,img){flex:none;width:14px;height:14px;object-fit:cover}
.notice-banner__from>span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.notice-banner__from>small{flex:none;font-size:11px}
.notice-banner__text{${CLIP(2)};font-weight:600}
.notice-banner__detail{${CLIP(2)};color:var(--ink-soft)}
.notice-banner__close{flex:none;display:grid;place-items:center;width:var(--compact-h);height:var(--compact-h);margin:6px 6px 0 2px;border:0;border-radius:8px;background:none;color:var(--muted);cursor:pointer}
.notice-banner__close>svg{width:14px;height:14px}
.notice-banner__close:hover{background:var(--nav-hover);color:var(--ink)}
.notice-banner :is(.notice-banner__main,.notice-banner__close):focus-visible{${FOCUS}}
@keyframes notice-arrive{from{opacity:0;transform:translateX(16px)}to{opacity:1;transform:none}}
@media (max-width:760px){.notice-list{width:calc(100vw - 22px)}}
@media (max-width:760px),(pointer:coarse){
.notice-list :is(.mw-btn,.notice-older),.notice-menu .mw-btn{min-height:var(--compact-h)}
.notice-menu :is(.mw-input,.mw-menu__item){min-height:44px}
.notice-list .mw-btn--icon-only{width:var(--compact-h);min-width:var(--compact-h);height:var(--compact-h)}
.notice-row__main{min-height:44px}
.notice-foot small{display:none}
}
@media (prefers-reduced-motion:reduce){.notice-list,.notice-banner,.notice-menu{animation:none}}
`;

/** Settings › Notifications: the kinds by how they reach the person, a line for each. */
export const NOTIFICATION_SETTINGS_STYLES = `
.notice-settings [hidden]{display:none}
.notice-settings [data-system-off]{margin:0 0 20px}
.notice-always{color:var(--muted);font-size:12px}
.notice-kinds{display:grid;gap:26px;margin-top:26px}
.notice-kinds>.mw-btn{justify-self:start;margin-top:-10px}
.notice-tier>h2{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 10px;margin:0 0 6px;font-size:var(--type-title-size,17px);font-weight:600}
.notice-tier>h2>small{color:var(--muted);font-size:12px;font-weight:400}
.notice-tier>p{margin:0;padding:8px 0;color:var(--muted);font-size:13px}
.notice-kind{box-sizing:border-box;display:grid;grid-template-columns:minmax(0,1fr) auto 14px;align-items:center;gap:4px 12px;width:calc(100% + 20px);min-height:52px;margin-inline:-10px;padding:8px 10px;border:0;border-radius:var(--r-control,8px);background:none;color:inherit;font:inherit;text-align:start}
button.notice-kind{cursor:pointer;transition:background-color var(--dur-hover) var(--ease-out)}
button.notice-kind:is(:hover,[aria-expanded=true]){background:var(--control-fill)}
.notice-kind__words{display:grid;gap:1px;min-width:0;overflow-wrap:anywhere}
.notice-kind__words>strong{font-size:13px;font-weight:var(--weight-control,500)}
.notice-kind__words>span{color:var(--muted);font-size:12px;line-height:1.5}
.notice-kind__from{max-width:180px;color:var(--muted);font-size:12px;text-align:end;overflow-wrap:anywhere}
.notice-kind>svg{width:14px;height:14px;color:var(--muted)}
.notice-settings button.notice-kind:focus-visible{${FOCUS}}
.notice-kind[data-off]{opacity:.5}
.notice-tier>.settings-form-error{display:block;margin:0 0 8px}
.notice-quiet-hours{display:flex;flex-wrap:wrap;gap:8px 16px}
.notice-quiet-hours label{display:flex;align-items:center;gap:8px;color:var(--muted);font-size:13px}
.notice-quiet-hours .mw-input{width:auto}
.notice-quiet-kinds{margin:12px 0 6px;color:var(--muted);font-size:12px}
`;
