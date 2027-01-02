/** The person's checks and hooks (115-3): the list's own arrangement; the rows, switches, buttons and fields are the shared ones. */
export const CHECKS_STYLES = `
.checks [data-checks-list]>:is([role=status],[role=alert]){margin:0;padding:12px 0;color:var(--muted);font-size:13px}
.checks-folder{margin:14px 0 12px;color:var(--muted);font-size:13px}
.checks-folder .mw-select{max-width:100%}
.checks [data-checks-list]>.checks-form{padding-top:16px}
.checks-code{display:block;box-sizing:border-box;width:100%;margin:0;padding:9px 13px;border-radius:10px;background:var(--control-fill);font:13px/1.65 var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);white-space:pre-wrap;overflow-wrap:anywhere}
.checks-code[data-tone=danger]{color:var(--danger)}
.checks-code :is(del,ins){display:block;text-decoration:none}
.checks-changes{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:5px 18px;margin:0;font-size:13px;line-height:1.6}
.checks-changes dt{color:var(--muted)}
.checks-changes dd{margin:0;overflow-wrap:anywhere}
.checks-changes del{color:var(--muted)}
.checks-changes ins{text-decoration:none;font-weight:600}
.checks-loose{margin:0;color:var(--muted);font-size:12px;line-height:1.6;overflow-wrap:anywhere}
.checks-code del{color:var(--muted)}
.checks-code del::before{content:"− "}
.checks-code ins::before{content:"+ "}
.checks-detail,.checks-form{display:grid;gap:12px;padding:4px 0 18px}
.checks-detail dl{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:5px 18px;margin:0;font-size:13px;line-height:1.6}
.checks-detail dt{color:var(--muted)}
.checks-detail dd{margin:0;overflow-wrap:anywhere}
.checks-script{margin:0;display:grid;gap:4px}
.checks-script figcaption{color:var(--muted);font-size:12px;overflow-wrap:anywhere}
.checks-script p{margin:0;color:var(--muted);font-size:12px}
.checks-script pre{box-sizing:border-box;max-height:320px;margin:0;padding:9px 13px;overflow:auto;border-radius:10px;background:var(--control-fill);font:12px/1.65 var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);white-space:pre-wrap;overflow-wrap:anywhere}
.checks-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px;min-width:0}
:is(.checks-actions,.checks-asked) .mw-btn{max-width:100%;white-space:normal}
.checks-gap{flex:1}
.checks-said{color:var(--muted);font-size:13px}
.checks-said[data-tone=danger]{color:var(--danger)}
.checks-field{display:grid;grid-template-columns:88px minmax(0,1fr);gap:4px 16px;align-items:start;font-size:13px}
.checks-field>:first-child{color:var(--muted);line-height:36px}
.checks-field p{margin:6px 0 0;color:var(--muted);line-height:1.6}
.checks-field :is(.mw-input,.mw-textarea){width:100%}
.checks-lines{min-height:36px;resize:vertical}
.checks-mono{font-family:var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace)}
.checks-choices{display:flex;flex-wrap:wrap;gap:6px}
.checks-ask{box-sizing:border-box;min-width:0;max-width:100%;display:grid;gap:12px;margin:0 0 20px;padding:20px;border-radius:16px;background:var(--surface);box-shadow:var(--shadow-card,inset 0 0 0 1px var(--line))}
.checks-ask h3{margin:0;font-size:var(--type-title-size,17px);font-weight:600;line-height:1.45;text-wrap:balance}
.checks-ask header{display:grid;gap:6px;min-width:0}
.checks-ask :is(header,section)>p{margin:0;color:var(--muted);font-size:13px;line-height:1.6;overflow-wrap:anywhere}
.checks-ask ul{display:grid;gap:14px;min-width:0;margin:0;padding:0;list-style:none}
.checks-ask li{display:grid;gap:8px;min-width:0}
.checks-asked{display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;min-width:0;min-height:28px;font-size:13px}
.checks-asked .checks-gap{margin-inline-start:-10px}
.checks-asked>b{font-weight:600;overflow-wrap:anywhere}
.checks-asked>span{color:var(--muted)}
.mw-platform-area.checks-area{display:block;padding:0}
.checks-area .checks-ask{grid-template-rows:auto minmax(0,1fr) auto;height:100%;box-sizing:border-box;margin:0;background:none;box-shadow:none}
.checks-area [data-framed-scroll]{overflow:auto;overscroll-behavior:contain;min-width:0}
@container (max-width:479.98px){.checks-ask{padding:14px}.checks-changes,.checks-detail dl{grid-template-columns:minmax(0,1fr);gap:2px}}
@media (max-width:560px){.checks-field{grid-template-columns:minmax(0,1fr)}.checks-field>:first-child{line-height:24px}.checks-ask{padding:16px}}
@media (pointer:coarse){.checks :is(button,.mw-select,.mw-input){min-height:44px}}
`;
