/** The platform's network menu beside an AI conversation (`browser/agent-network.ts`, 115-2): shared controls, only the arrangement is here. */
export const AGENT_NETWORK_STYLES = `
.agent-network { display:inline-flex; }
.agent-network [data-offline] { color:var(--ink); font-weight:600; }
.agent-network__menu[popover] { position:fixed; inset:auto; margin:0; overflow-y:auto; width:min(344px, calc(100vw - 32px)); padding:14px 16px; }
.agent-network__body { display:grid; gap:12px; justify-items:start; }
.agent-network__body > .mw-check-row { width:100%; justify-content:space-between; flex-direction:row-reverse; }
.agent-network__body p { margin:0; color:var(--muted); font-size:12px; line-height:1.6; }
.agent-network__rules { display:grid; gap:16px; width:100%; margin:0; padding:0; list-style:none; }
.agent-network__rule { display:grid; gap:6px; justify-items:start; min-width:0; }
.agent-network__rule code { justify-self:stretch; padding:8px 12px; border-radius:10px; box-shadow:inset 0 0 0 1px var(--line); font:12px/1.6 var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); white-space:pre-wrap; overflow-wrap:anywhere; }
.agent-network__rule p { overflow-wrap:anywhere; }
@media (pointer:coarse) { .agent-network__body :is(button, .mw-check-row) { min-height:44px; } }
`;
