/** The Issue page's style sheet; the client bundle carries it minified (tooling/build-client.mjs). */
export const ISSUES_STYLES = `
[data-issues=workbench] [hidden]{display:none!important}
.issues{position:absolute;inset:0;display:flex;flex-direction:column;color:var(--ink)}
.issues-home,.issues-page{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;padding-block:32px 72px;padding-inline:var(--mw-page-insets,12px)}
.issues-home>*,.issues-page>*{max-width:720px;margin-inline:auto}
.issues-composer{border:1px solid var(--line-strong);border-radius:12px;padding:10px 10px 8px 12px;background:var(--paper);transition:border-color var(--dur-hover) var(--ease-quint),box-shadow var(--dur-hover) var(--ease-quint)}
.issues-composer:focus-within{border-color:var(--control-ring)}
.issues-composer.is-drop{border-color:var(--accent);box-shadow:0 0 0 3px color-mix(in srgb,var(--accent) 16%,transparent)}
.issues textarea{display:block;width:100%;resize:none;overflow:hidden;max-height:none;font:inherit;font-size:15px;line-height:1.65;color:var(--ink);background:transparent}
.issues-composer textarea{border:0!important;outline:0!important;box-shadow:none!important;border-radius:0;padding:0;min-height:69px}
.issues-bar{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:6px}
.issues-tip{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--muted);font-size:12px}
.issues-tip.is-error{order:-1;flex-basis:100%;overflow:visible;white-space:normal;overflow-wrap:anywhere;color:var(--red)}
.issues-tip.is-error+button{margin-inline-start:auto}
.issues-shots{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}.issues-shots:empty,.issues-shots:empty+[data-issue-model-use] span{display:none}
[data-issue-model-use]{overflow-wrap:anywhere}
.issues-shots figure{position:relative;margin:0}
.issues-shots figure>button:first-child{display:block;padding:0;border:1px solid var(--line);border-radius:8px;overflow:hidden;background:var(--surface-soft);cursor:zoom-in}
.issues-shots img{display:block;width:64px;height:64px;object-fit:cover}
[data-issue-view-shots] img{width:auto;height:auto;max-width:100%;max-height:220px;object-fit:contain}
.issues-shots [data-remove]{position:absolute;top:-6px;right:-6px;width:22px;min-width:22px;height:22px;min-height:0;border-radius:var(--r-control);background:var(--paper);color:var(--ink-soft);box-shadow:var(--lift-1)}
.issues-shots [data-remove]:hover:not(:disabled){background:var(--paper);color:var(--ink)}
.issues-shots [data-remove] svg{width:12px;height:12px}
.issues-home>.mw-page-head{margin-bottom:16px}
@media(max-width:760px){.issues-home,.issues-page{padding-top:16px}}
.issues-list{list-style:none;padding:0;margin-block:16px 0}
.issues-row{display:flex;gap:10px;align-items:flex-start;width:100%;padding:8px 10px;border:0;border-radius:10px;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
.issues-row:hover{background:var(--nav-hover)}.issues-row:focus-visible{outline:var(--focus-stroke);outline-offset:-2px}
.issues-row>span{flex:1;min-width:0}
.issues-row strong{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;font-weight:var(--weight-control);overflow-wrap:anywhere}
.issues-row small,.issues-meta{display:block;color:var(--muted);font-size:12px;line-height:1.6;margin:2px 0 0}
.issues-row[data-state] strong{font-weight:var(--weight-body);color:var(--ink-soft)}
.issues-row[data-state=ask] small{color:var(--amber)}
.issues-list>li>.issues-meta{padding-inline:10px}
.issues-row>[data-mw-state]{flex:none;margin-top:4px}
.issues-empty{padding:28px 10px;color:var(--muted);font-size:13px;line-height:1.7;text-align:center}
.issues-more{display:flex;margin:8px auto}
.issues-detail{flex:1;min-height:0;display:flex;flex-direction:column}
.issues-detail-bar{display:flex;align-items:center;gap:4px;padding:8px 8px 0}.issues-detail-bar>span{flex:1}
.issues-detail-bar svg{width:16px;height:16px}
.issues-page h1{font-size:17px;line-height:1.45;font-weight:var(--weight-title);letter-spacing:-.01em;margin:6px auto 12px;white-space:pre-wrap;overflow-wrap:anywhere}
.issues-prose{font-size:15px;line-height:1.75;white-space:pre-wrap;overflow-wrap:anywhere}
[data-issue-source]{margin-top:20px;padding-top:12px;border-top:1px solid var(--line)}
.issues-editor{display:grid;grid-template-columns:minmax(0,1fr);gap:12px}
.issues-editor .mw-toggle-group{justify-self:start;max-width:100%;flex-wrap:wrap}
.issues-editor textarea[name=description]{min-height:120px}
.issues-editor .issues-bar{flex-wrap:wrap;padding-block:8px}
[data-issue-side] .issues-home{padding:8px 12px 24px}
[data-issue-side] .issues-composer{background:var(--control-fill);border-color:var(--line);border-radius:16px}
[data-issue-side] .issues-composer:focus-within{border-color:var(--control-ring)}
[data-issue-side] .issues-composer textarea{min-height:3.2em;font-size:14px;line-height:1.6}
[data-issue-side] .issues :is(.issues-bar,.issues-detail-bar)>.mw-btn{height:auto;min-height:var(--compact-h);padding-block:4px}
[data-issue-side] .issues :is(.issues-bar,.issues-detail-bar)>.mw-btn--icon-only{width:var(--compact-h);height:var(--compact-h);padding-block:0}
.issues-recent:not([hidden]){display:flex;align-items:center;flex-wrap:wrap;gap:6px;padding:12px 4px 0;color:var(--muted);font-size:12px}
.issues-recent strong{flex:1;font-weight:var(--weight-control)}
.issues-recent input{width:100%;min-height:var(--compact-h);font:inherit}
.issues-recent [role=status]{flex-basis:100%}
[data-issue-side] .issues-list{margin:0 4px}
[data-issue-side] .issues-row{padding:12px 0;border-bottom:1px solid var(--line);border-radius:0}
[data-issue-side] .issues-row strong{line-height:1.6;font-size:14px;font-weight:var(--weight-body)}
[data-issue-side] .issues-empty{padding:20px 0;text-align:start}
/* Wrap commands below the editable title in narrow views. */
@media(max-width:360px){
  .issues-home,.issues-page{padding-inline:8px}
  .issues-detail-bar,.issues-bar{flex-wrap:wrap}
  .issues-editor .mw-toggle-group>button,.issues-bar>.mw-btn,.issues-detail-bar>.mw-btn{flex:none;max-width:100%;height:auto;white-space:normal;overflow-wrap:anywhere;padding-inline:6px}
  .issues-editor .issues-bar{padding-bottom:0}
  .issues-bar .issues-tip:not(:empty){order:1;flex-basis:100%;white-space:normal;overflow-wrap:anywhere}
}
.issues-flag{margin:0;padding:8px 10px;border-radius:var(--r-control);background:var(--control-fill);color:var(--ink);font-size:13px;line-height:1.6;white-space:pre-wrap;overflow-wrap:anywhere}
.issues-flag[data-tone=ask]{background:var(--amber-soft)}
.issues-reply{display:block;max-height:30vh;overflow:auto;user-select:text}
dialog.issues-preview{width:calc(100vw - 32px);max-width:1440px;height:calc(100dvh - 32px);padding:0;overflow:hidden}
.issues-preview form{height:100%;display:grid;grid-template-rows:auto minmax(0,1fr)}
.issues-preview header{display:flex;justify-content:flex-end;gap:8px;padding:10px}
.issues-preview-body{display:grid;grid-template:minmax(0,1fr)/minmax(0,1fr);min-height:0;padding:16px}
.issues-preview-view:not(.mw-media-zoom){overflow:auto;display:grid;place-items:safe center}
.issues-preview-view:not(.mw-media-zoom) img{max-width:100%;max-height:100%;object-fit:contain}.issues-preview[data-zoom] .issues-preview-view img{max-width:none;max-height:none}
@media (pointer:coarse){.issues-editor .mw-toggle-group>button{min-width:44px;min-height:44px}.issues textarea{font-size:16px}.issues-shots [data-remove]::after{content:"";position:absolute;inset:-11px}}
`;
