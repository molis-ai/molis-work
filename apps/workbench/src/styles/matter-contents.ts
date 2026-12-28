/** Leave the line in the same place while the preview is open and as the pointer crosses into it. */
export const MATTER_CONTENT_STYLES = `
.system-work-surface[data-system-owner="matters"]{position:relative}
.mt-canvas{display:flex;flex-direction:column;flex:1;min-height:0;container:mt-column/inline-size}
[data-mt-room]>.mt-canvas{margin-inline-end:calc(var(--side-panel-width,320px) + 2 * var(--frame-gap,8px))}
.mt-title>[data-mt-refs],.mt-list-ref,.mt-step-action,.mt-resource>[data-ref-open]{display:flex;align-items:center;gap:10px;border:0;background:none;color:inherit;font:inherit;text-align:start;cursor:pointer;border-radius:9px}
.mt-title>[data-mt-refs]{padding:0;width:100%;letter-spacing:inherit;justify-content:space-between}
.mt-title>[data-mt-refs]>span:first-child{min-width:0;overflow-wrap:anywhere}
.mt-clip{display:inline-flex;align-items:center;justify-content:center;flex:none;width:46px;height:28px;border-radius:9px;color:var(--muted)}
.mt-clip svg,.mt-step-action svg,.mt-resource svg{width:16px;height:16px}
.mt-title .mt-clip{background:var(--surface-soft);width:48px;height:30px}
[data-mt-refs]:is(:hover,[aria-expanded=true]) .mt-clip,.mt-step-action:hover{background:var(--nav-hover);color:var(--ink)}
[data-mt-refs][data-pinned] .mt-clip{background:var(--ink);color:var(--paper)}
.mt-ref-line{display:flex;align-items:center;gap:6px;margin:0 -10px}
.mt-ref-line .mt-row{min-width:0;flex:1;width:auto;margin:0;padding-right:4px}
.mt-ref-line .mt-clip{margin-left:auto}
.mt-ref-line .mt-row>small+.mt-clip{margin-left:0}
.mt-step-action,.mt-list-ref{flex:none;min-height:34px;padding:0 8px;font-size:13px;color:var(--muted)}
.mt-list-ref{padding:0 2px}
.mt-row.mt-past{min-width:0;flex:1;font:inherit;color:inherit}
.mt-row.mt-past>.mt-clip{margin-left:auto}
[data-mt-refs] .mt-clip[data-total]{min-width:46px;gap:4px;font-size:12px;font-weight:500}
[data-mt-refs] .mt-clip[data-total]::after{content:attr(data-total)}
/* Share the input's window axis, yielding only where the actual rail or directory reaches the text. */
@media (min-width:761px){
  .mt-canvas :is(.mt-head,.mt-face,.mt-empty,.mt-wait),.ml-item-page[data-work-item-page]{
    --mt-width:var(--work-line-width,680px);
    --mt-start:clamp(12px,50vw - var(--stage-start,0px) - var(--mt-width)/2,100% - var(--mt-width) - 12px);
    box-sizing:border-box;width:100%;max-width:none;margin-inline:0;
    padding-inline:var(--mw-page-insets,var(--mt-start) max(12px,100% - var(--mt-width) - var(--mt-start)));
  }
}
@container mt-column (max-width:650px){
  .mt-canvas .mt-group{display:block}
  .mt-canvas .mt-group>h2{position:static}
  .mt-canvas .mt-head h1 span{display:none}
}
#mt-contents{container:mt-contents/inline-size;position:absolute;inset:12px var(--frame-gap,8px) auto auto;box-sizing:border-box;max-height:calc(100% - 28px);width:var(--side-panel-width,320px);max-width:100%;margin:0;padding:0;border:none;border-radius:var(--r-sheet);overflow:hidden;background:var(--nav-raised);color:var(--ink);box-shadow:var(--sheet-shadow);z-index:4}
#mt-contents[open]{display:flex;flex-direction:column}
#mt-contents>header{flex:none;display:flex;align-items:center;gap:4px;padding:14px 12px 0 20px}
#mt-contents h2{margin:0 auto 0 0;font-size:16px;font-weight:600;line-height:1.6}
#mt-contents[data-pinned] [data-ref-pin]{display:none}
#mt-owner{flex:none;margin:4px 20px 0;padding-bottom:14px;border-bottom:1px solid var(--line);font-size:13px;line-height:1.6;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mt-resources{min-height:0;padding:16px 20px 19px;overflow:auto;overscroll-behavior:contain}
.mt-resources h3,.mt-resources p{margin:0 0 6px;font-size:13px;line-height:1.6;color:var(--muted);font-weight:500}
.mt-resources h3,.mt-resources h3 small{display:flex;align-items:center;gap:6px}
.mt-resources h3 small{margin-left:auto;font-size:12px;font-weight:400}
.mt-resources h3 svg{width:14px;height:14px;color:var(--hue-indigo)}
.mt-resources h3:not(:first-child){margin-top:16px}
.mt-resources h3:has(+.mt-proposal):not(:first-child){padding-top:16px;border-top:1px solid var(--line)}
.mt-proposal p{margin:0 0 10px 37px;font-weight:400}
.mt-proposal>.mw-btn:first-of-type{margin-left:37px}
.mt-proposal+.mt-proposal{margin-top:12px}
.mt-resource{display:flex;align-items:center;margin:0 -7px;padding:0 3px 0 7px;border-radius:9px}
.mt-resource:is(:hover,:focus-within){background:var(--nav-hover)}
.mt-resource>[data-ref-open]{min-height:44px;padding:0 4px 0 0;flex:1;min-width:0;color:var(--ink);font-size:14px}
.mt-resource>[data-ref-open]:disabled{color:var(--muted);cursor:default}
.mt-resource i{display:grid;place-items:center;flex:none;width:27px;height:27px;border-radius:8px;background:var(--surface-soft);color:var(--ink-soft)}
.mt-resource [data-glyph="note"]{color:var(--hue-blue);background:var(--hue-blue-soft)}
.mt-resource [data-glyph="folder"]{color:var(--hue-orange);background:var(--hue-orange-soft)}
.mt-resource [data-glyph="message"]{color:var(--hue-steel);background:var(--hue-steel-soft)}
.mt-resource [aria-expanded]>svg{margin-left:auto;flex:none;color:var(--muted)}
.mt-resource [aria-expanded=true]>svg{transform:rotate(90deg)}
.mt-proposal .mt-resource i{color:var(--hue-purple);background:var(--hue-purple-soft)}
.mt-resource :is(span,small){white-space:nowrap;text-overflow:ellipsis;overflow:hidden}
.mt-resource small{font-size:12px;max-width:32%;margin-left:auto;color:var(--muted)}
@media (hover:hover){.mt-resource:not(:hover,:focus-within) [data-ref-out]{opacity:0}}
@container mt-contents (max-width:300px){
  #mt-contents>header{padding:10px 7px 0 12px;gap:1px;flex-wrap:wrap}
  #mt-contents h2{font-size:14px}
  #mt-contents [data-ref-add]{padding:0;width:28px}
  #mt-contents [data-ref-add] [data-slot=button-label]{display:none}
  #mt-owner{margin-inline:12px;padding-bottom:10px}
  .mt-resources{padding:10px 12px 14px}
  .mt-resources h3{flex-wrap:wrap}
  .mt-resource>[data-ref-open]{gap:6px}
  .mt-resource small{display:none}
  .mt-proposal p,.mt-proposal>.mw-btn:first-of-type{margin-left:0}
  .mt-resources .ml-branch{margin-left:3px;padding-left:5px}
}
@container mt-contents (max-width:179px){
  #mt-contents h2{flex-basis:100%}
  #mt-contents [data-ref-add]{margin-inline-end:auto}
  .mt-resource i{display:none}
}
#mt-contents:modal{position:fixed;inset:auto 0 0;margin:0 auto;width:min(100%,560px);max-height:83dvh;border-radius:22px 22px 0 0;padding-bottom:max(12px,env(safe-area-inset-bottom))}
#mt-contents:modal::backdrop{background:color-mix(in srgb,var(--ink) 18%,transparent)}
#mt-contents:modal::before{content:"";flex:none;width:36px;height:4px;border-radius:4px;background:var(--line-strong);margin:8px auto 0}
#mt-contents:modal>header{padding-top:2px}
@media (pointer:coarse){.mt-ref-line .mt-row,.mt-step-action,.mt-list-ref,.mt-title>[data-mt-refs],#mt-contents .mw-btn{min-height:44px;min-width:44px}}
`;
