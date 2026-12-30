export const organizeStyles = `
[data-sessions-notes]:not([hidden]){display:flex;flex-wrap:wrap;align-items:center;gap:4px 14px;padding-block:4px}
.so-open.mw-btn{white-space:normal;min-width:0;text-align:left;padding-inline:2px}
dialog.sessions-organizer{width:min(578px,calc(100vw - 28px));max-height:min(680px,calc(100dvh - 36px));box-shadow:var(--lift-3)}
.sessions-organizer .mw-dialog__shell{display:flex;flex-direction:column;min-height:0;max-height:inherit}
.sessions-organizer .mw-form__header{align-items:center;padding-block:16px 6px}
.sessions-organizer .mw-form__header h2{font-size:20px;overflow-wrap:anywhere;max-height:18dvh;overflow-y:auto;outline:none}
.sessions-organizer .mw-form__body{padding-block:8px 12px;grid-template-columns:minmax(0,1fr);font-size:15px;line-height:1.6;overflow-wrap:anywhere}
.sessions-organizer .mw-form__footer{flex-wrap:wrap;padding-block:12px 20px}
.sessions-organizer .mw-btn:not(.mw-btn--icon-only){white-space:normal;min-width:0}
.sessions-organizer :is(p,h3){margin:0}
.sessions-organizer h3{font-size:15px;line-height:1.65;font-weight:var(--weight-title)}
.sessions-organizer .so-hint{color:var(--muted);font-size:13px;line-height:1.65}
.sessions-organizer :is(.so-error,[data-draft-error]){color:var(--red);font-size:13px}
.sessions-organizer [data-draft-error]:not([hidden]){display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.so-allow,.so-pick,.so-choose,.so-choose label{display:flex;align-items:center;gap:10px;min-width:0}
.so-allow{flex-wrap:wrap;justify-content:space-between;background:var(--surface-soft);padding:12px 14px;border-radius:var(--r-card)}
.so-allow>div{flex:1 1 190px;min-width:0}
.so-allow p{margin-top:3px}
.so-pick{padding:7px 4px;min-height:48px;border-radius:var(--r-row);cursor:pointer;line-height:1.4}
.so-pick:hover{background:var(--wash)}
.so-pick>svg{width:16px;height:16px;flex:none}
.sessions-organizer :is(.mw-check,.mw-radio){margin-top:0}
.so-pick span{flex:1;min-width:0}
.so-pick :is(time,small){display:block;color:var(--muted);font-size:12px}
.so-pick time{text-align:right;max-width:38%}
.so-choose{flex-wrap:wrap;border:0;padding:0;margin:0}
.so-choose legend{padding:0;margin-bottom:4px;font-weight:var(--weight-control)}
.so-choose label{cursor:pointer;min-height:32px}
.so-item{display:flex;align-items:flex-start;gap:6px;margin:8px 1px 12px;min-width:0}
.so-item:last-child{margin-bottom:2px}
.so-keep{display:flex;align-items:flex-start;justify-content:center;min-width:24px;min-height:32px;padding-top:6px;cursor:pointer}
.so-item>div{flex:1;min-width:0}
.so-item:has([data-keep]:not(:checked)) [data-edit]{color:var(--muted)}
.so-item textarea{display:block;resize:none;width:100%;min-height:calc(1lh + 6px);padding:3px 4px;background:transparent;border:0;border-radius:var(--r-control);font:inherit;color:var(--ink);line-height:1.65}
.so-item textarea:is(:hover,:focus){background:var(--wash)}
.so-item textarea:focus-visible{outline:var(--focus-stroke);outline-offset:var(--focus-stroke-inset)}
.so-content{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
.so-cite.mw-btn{font-size:12px;text-align:left;line-height:1.5;max-width:100%;padding:2px 4px;justify-content:flex-start}
.so-cite>span{min-width:0;overflow-wrap:anywhere;white-space:normal}
.so-cite>svg{width:13px;height:13px;flex:none}
.sessions-organizer .mw-step__what{flex-wrap:wrap}
.sessions-organizer .mw-step__what code{white-space:pre-wrap;overflow-wrap:anywhere}
.sessions-organizer .mw-turn__head{flex-wrap:wrap}
@media(max-width:480px),(max-height:480px){
  dialog.sessions-organizer :is(.mw-form__header,.mw-form__body,.mw-form__footer){padding:8px 16px}
  dialog.sessions-organizer .mw-form__footer{padding-bottom:12px}
}
@media(pointer:coarse),(max-width:480px){
  dialog.sessions-organizer :is(.mw-btn,.so-keep,.so-choose label,.mw-dialog__close){min-height:var(--compact-h);min-width:var(--compact-h)}
  dialog.sessions-organizer .mw-form__footer .mw-btn:not(.mw-btn--icon-only){min-height:var(--compact-h)}
  dialog.sessions-organizer .so-item{gap:0}
  dialog.sessions-organizer .so-keep{margin-left:-9px}
}
/* Resume and saved notes sit on the page, outside the top-layer dialog. */
@container plugin-stage (max-width:480px){.so-open.mw-btn{min-height:var(--compact-h);min-width:var(--compact-h)}}
@media(pointer:coarse){
  .so-open.mw-btn{min-height:44px;min-width:44px}
  .so-allow a[href]{display:inline-flex;align-items:center;min-height:44px}
}
`;
