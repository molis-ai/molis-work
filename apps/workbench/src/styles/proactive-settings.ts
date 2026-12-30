/** Settings › Proactive help (docs/design/whole-product, 117-5): before it is on it is one statement, an example and one button. */
export const PROACTIVE_SETTINGS_STYLES = `
.proactive-settings [data-proactive-body]{display:grid;grid-template-columns:minmax(0,1fr);gap:22px;justify-items:stretch}
.proactive-settings [data-proactive-body]>.mw-btn{justify-self:start}
.proactive-example{margin:0;padding:8px 8px 10px;border-radius:16px;background:var(--popover);box-shadow:var(--lift-1)}
.proactive-example>figcaption{margin:4px 10px 2px;color:var(--muted);font-size:12px;font-weight:500}
.proactive-example>p{display:flex;align-items:center;gap:10px;margin:0;padding:8px 10px;font-size:13.5px}
.proactive-example>p>svg{flex:none;width:15px;height:15px;color:var(--accent)}
.proactive-example>p>strong{flex:1;min-width:0;font-weight:530;line-height:1.5}
.proactive-example>p>small{flex:none;color:var(--muted);font-size:12px}
.proactive-promises{display:grid;gap:10px;margin:0;padding:0;list-style:none;color:var(--ink-soft);font-size:13.5px;line-height:1.65}
.proactive-promises>li{position:relative;padding-inline-start:17px}
.proactive-promises>li::before{content:"";position:absolute;inset-inline-start:2px;top:.7em;width:5px;height:5px;border-radius:50%;background:var(--faint)}
.proactive-limit{display:flex;flex-wrap:wrap;align-items:end;gap:12px 18px}
.proactive-limit>form{display:flex;align-items:end;gap:8px}
.proactive-limit>form>label{display:grid;gap:4px;color:var(--muted);font-size:12px}
.proactive-limit>form .mw-input{width:130px}
`;
