/** What the Assistant says by itself (decision 141; docs/design/whole-product, 117-5): one opened in the circle's list, and the line that speaks up above the input. */
export const SUGGESTION_STYLES = `
.work-stack-object.suggestion-slot{display:grid;grid-template-columns:minmax(0,1fr);gap:8px}
.suggestion-slot[aria-busy]:focus{outline:none}
.suggestion-sources{display:grid;grid-template-columns:minmax(0,1fr);margin:0 -10px}
.suggestion-source{display:flex;align-items:center;gap:10px;box-sizing:border-box;width:100%;min-height:34px;margin:0;padding:4px 10px;border:0;border-radius:9px;background:none;color:var(--ink);font:inherit;font-size:13px;text-align:start}
p.suggestion-source{align-items:baseline}
p.suggestion-source>svg{align-self:flex-start;margin-top:3px}
p.suggestion-source>span{white-space:normal;line-height:1.6}
button.suggestion-source{cursor:pointer;transition:background-color var(--dur-hover) var(--ease-quint)}
button.suggestion-source:hover{background:var(--nav-hover)}
button.suggestion-source:focus-visible{outline:var(--focus-stroke);outline-offset:-2px}
.suggestion-source>svg{flex:none;width:15px;height:15px;color:var(--muted)}
.suggestion-source>b{flex:0 1 auto;max-width:45%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:530}
.suggestion-source>span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--muted)}
.suggestion-things{display:grid;gap:4px;margin:0;padding-inline-start:18px;color:var(--ink);font-size:13px;line-height:1.55}
.suggestion-note{margin:0;color:var(--ink-soft);font-size:12.5px;line-height:1.6;overflow-wrap:anywhere}
.suggestion-note>i{margin-inline-end:8px;padding:1px 7px;border-radius:6px;background:var(--surface-soft);color:var(--muted);font-size:11.5px;font-style:normal}
.suggestion-slot>footer{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:2px}
.suggestion-slot>footer>:last-child{margin-inline-start:auto}
body.immersive-workbench .suggestion-up{position:absolute;z-index:54;left:0;bottom:calc(100% + 10px + var(--suggestion-above,0px));display:flex;align-items:center;box-sizing:border-box;max-width:100%;min-height:42px;border-radius:21px;background:var(--popover);box-shadow:var(--lift-3);overflow:hidden;pointer-events:auto}
.suggestion-up-line{display:flex;flex:1;align-items:center;gap:10px;min-width:0;min-height:42px;padding:0 4px 0 14px;border:0;background:none;color:var(--ink);font:inherit;font-size:13.5px;text-align:start;cursor:pointer}
.suggestion-up-line>svg{flex:none;width:15px;height:15px;color:var(--accent)}
.suggestion-up-line>span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:530}
.suggestion-up-line small{flex:none;color:var(--muted);font-size:12.5px;font-weight:400}
.suggestion-up-line>span>small{margin-inline-end:8px}
.suggestion-up-away{display:grid;flex:none;place-items:center;width:30px;height:30px;margin-inline-end:6px;border:0;border-radius:50%;background:none;color:var(--muted);cursor:pointer}
.suggestion-up-away:hover{background:var(--nav-hover);color:var(--ink)}
.suggestion-up-away>svg{width:13px;height:13px}
.suggestion-up :is(.suggestion-up-line,.suggestion-up-away):focus-visible{outline:var(--focus-stroke);outline-offset:-3px;border-radius:21px}
@media (max-width:760px){
  .suggestion-up-line{padding-block:8px}
  .suggestion-up-line>span{white-space:normal;line-height:1.45}
  .suggestion-up-line>span>small{display:block}
  .suggestion-source{min-height:44px}
  .suggestion-up-away{width:44px;height:44px;margin-inline-end:0}
}
`;
