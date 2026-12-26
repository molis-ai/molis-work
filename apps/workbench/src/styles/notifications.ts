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
.notice-row__more{flex:none;display:grid;place-items:center;width:30px;height:30px;margin:4px 4px 0 2px;border:0;border-radius:8px;background:none;color:var(--muted);cursor:pointer}
.notice-row__more>svg{width:16px;height:16px}
.notice-row__more:is(:hover,[aria-expanded=true]){background:var(--nav-active);color:var(--ink)}
.notice-list :is(.notice-row__main,.notice-row__more,.notice-older):focus-visible{${FOCUS}}
.notice-none{padding:14px 10px 10px}
.notice-none strong{font-weight:600}
.notice-none p{margin:4px 0 0;color:var(--muted);line-height:1.6}
.notice-problem{margin:8px 10px;color:var(--red);font-size:12px}
.notice-older{display:block;width:100%;min-height:34px;border:0;border-radius:10px;background:none;color:var(--muted);font:inherit;font-size:12px;cursor:pointer}
.notice-older:hover{background:var(--nav-hover);color:var(--ink)}
.notice-foot{flex:none;display:flex;align-items:center;gap:8px;min-height:38px;padding:2px 8px 4px 16px;color:var(--muted);font-size:12px}
.notice-said:empty{display:none}
.notice-foot .notice-said{flex:1;min-width:0;color:var(--ink)}
.notice-said:not(:empty)~small{display:none}
.notice-foot small{font-size:12px}
.notice-menu{position:fixed;inset:auto;box-sizing:border-box;width:max-content;min-width:230px;max-width:calc(100vw - 20px);margin:0;font-size:13px;text-align:start}
.work-stack-body .notice-menu.mw-menu[data-in-place]{position:static;width:auto;max-width:none;padding:0;border:0;background:none;box-shadow:none;animation:none}
.notice-menu .mw-menu__item{${CHOICE_ROW};min-height:36px}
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
.notice-banner__close{flex:none;display:grid;place-items:center;width:30px;height:30px;margin:6px 6px 0 2px;border:0;border-radius:8px;background:none;color:var(--muted);cursor:pointer}
.notice-banner__close>svg{width:14px;height:14px}
.notice-banner__close:hover{background:var(--nav-hover);color:var(--ink)}
.notice-banner :is(.notice-banner__main,.notice-banner__close):focus-visible{${FOCUS}}
@keyframes notice-arrive{from{opacity:0;transform:translateX(16px)}to{opacity:1;transform:none}}
@media (max-width:760px){.notice-list{width:calc(100vw - 22px)}}
@media (max-width:760px),(pointer:coarse){
.notice-list :is(.mw-btn,.notice-older),.notice-menu :is(.mw-menu__item,.mw-btn,.mw-input){min-height:44px}
.notice-list .mw-btn--icon-only,.notice-row__more,.notice-banner__close{width:44px;min-width:44px;height:44px}
.notice-row__main{min-height:44px}
.notice-foot small{display:none}
}
@media (prefers-reduced-motion:reduce){.notice-list,.notice-banner,.notice-menu{animation:none}}
`;

/** Settings › Notifications: one line for a kind, and a dot in each of the four columns. */
export const NOTIFICATION_SETTINGS_STYLES = `
.notice-settings{container:notice-settings/inline-size}
.notice-settings [hidden]{display:none}
.notice-settings [data-system-off]{margin:0 0 20px}
.notice-always{color:var(--muted);font-size:12px}
.notice-levels{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px 20px;margin:0 0 18px}
.notice-levels>div{min-width:0}
.notice-levels dt{color:var(--ink);font-size:13px;font-weight:600}
.notice-levels dd{margin:2px 0 0;color:var(--muted);font-size:12px;line-height:1.6}
.notice-kinds{display:grid;grid-template-columns:minmax(0,1fr) repeat(4,78px)}
.notice-kinds>*{grid-column:1/-1;display:grid;grid-template-columns:subgrid}
.notice-kinds__head{color:var(--muted);font-size:12px;text-align:center}
.notice-kinds__head>span:first-child{grid-column:2}
.notice-kinds__group{align-items:center;min-height:40px;padding-top:14px}
.notice-kinds__group>div{grid-column:1/-1;display:flex;align-items:center;gap:8px;min-width:0;font-size:13px}
.notice-kinds__group h3{min-width:0;margin:0;font-size:13px;font-weight:600;overflow-wrap:anywhere}
.notice-kinds__group small{color:var(--muted);font-size:12px}
.notice-kinds__group .mw-btn{margin-inline-start:auto}
.notice-kind{min-height:52px;border-top:1px solid var(--line)}
.notice-kind__words{align-self:center;min-width:0;padding:8px 12px 8px 0;overflow-wrap:anywhere}
.notice-kind__words>div{display:flex;align-items:baseline;gap:8px}
.notice-kind__words strong{min-width:0;font-size:13px;font-weight:var(--weight-control,500)}
.notice-kind__words>p{margin:1px 0 0;color:var(--muted);font-size:12px;line-height:1.5}
.notice-try{flex:none;padding:0 4px;border:0;border-radius:6px;background:none;color:var(--muted);font:inherit;font-size:12px;cursor:pointer}
.notice-try:hover{color:var(--accent)}
@media (hover:hover){.notice-try{opacity:0;transition:opacity var(--dur-hover) var(--ease-quint)}.notice-kind:is(:hover,:focus-within) .notice-try{opacity:1}}
.notice-kind__levels{grid-column:2/-1;display:grid;grid-template-columns:subgrid}
.notice-dot{position:relative;display:grid;place-items:center;min-height:44px;padding:0;border:0;border-radius:10px;background:none;cursor:pointer}
.notice-dot::after{content:"";width:6px;height:6px;border-radius:50%;background:var(--control-border);transition:width var(--dur-hover) var(--ease-quint),height var(--dur-hover) var(--ease-quint)}
.notice-dot:not(:disabled):hover::after{background:var(--muted)}
.notice-dot[aria-checked=true]::after{width:14px;height:14px;background:var(--ink)}
.notice-dot[data-recommended]::before{content:"";position:absolute;width:22px;height:22px;box-sizing:border-box;border:1px solid var(--control-border);border-radius:50%}
.notice-settings :is(.notice-dot,.notice-try):focus-visible{${FOCUS}}
.notice-kind[data-off]{opacity:.5}
.notice-dot:disabled{cursor:default}
.notice-kinds>.settings-form-error{display:block;margin:0 0 8px}
.notice-keys{margin:10px 0 0;color:var(--muted);font-size:12px}
.notice-quiet-hours{display:flex;flex-wrap:wrap;gap:8px 16px}
.notice-quiet-hours label{display:flex;align-items:center;gap:8px;color:var(--muted);font-size:13px}
.notice-quiet-hours .mw-input{width:auto}
.notice-quiet-kinds{margin:12px 0 6px;color:var(--muted);font-size:12px}
@container notice-settings (max-width:540px){
.notice-levels{grid-template-columns:repeat(2,minmax(0,1fr));gap:12px 16px}
.notice-kinds{grid-template-columns:repeat(4,minmax(0,1fr))}
.notice-kinds__head{display:none}
.notice-kind__words{grid-column:1/-1;padding:10px 0 0}
.notice-kind__levels{grid-column:1/-1}
.notice-dot{grid-template-rows:26px auto;min-height:52px;padding-bottom:6px;color:var(--muted);font:inherit;font-size:11px;line-height:1.3}
.notice-dot[data-recommended]::before{top:2px}
.notice-dot::after{grid-row:1}
.notice-dot>span{position:static;grid-row:2;width:auto;height:auto;margin:0;overflow:visible;clip:auto;clip-path:none;white-space:normal}
}
@media (pointer:coarse){.notice-try{min-height:44px;min-width:44px}}
@media (prefers-reduced-motion:reduce){.notice-dot::after,.notice-try{transition:none}}
`;
