import { processFold } from "@molis-ai/molis-work-plugin-sdk/ui";

/** The resident Assistant lives in the workbench bar (as in craft-finish.ts). */
const A = "body.immersive-workbench";

/**
 * What a round did between two messages (VUX-13, the page's `assistant-process.ts`): one quiet line per run of steps that
 * opens to each step; a step with something technical behind it (the capability it called, what came back) opens from its
 * own line, its chevron after the words and its detail under the words. The folds are the shared process grammar (`processFold`,
 * disclosure.ts), which the Coding timeline draws with too.
 */
export const ASSISTANT_PROCESS_STYLES = `
${processFold(A, { group: ".assistant-steps", groupBody: ".assistant-steps-body", step: ".assistant-activity-fold", stepBody: ".assistant-activity-detail" })}
${A} .assistant-steps[data-state]>.assistant-steps-summary{display:flex;align-items:center;gap:6px;width:100%;min-height:24px}
${A} .assistant-steps[data-plain=true]>.assistant-steps-summary{pointer-events:none;cursor:default}
${A} .assistant-steps[data-plain=true]>.assistant-steps-summary::before{visibility:hidden}
${A} .assistant-step-slot{height:0;flex:1;min-width:0;display:flex;align-items:center}
${A} .assistant-step-slot>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
${A} .assistant-steps-summary .assistant-state-ring{--ring-size:20px;align-items:center}
${A} .assistant-step-failed{color:var(--danger)}
${A} .assistant-step-unknown{color:var(--tone-attention)}
${A} .assistant-steps-summary>span:empty:not(.assistant-state-ring){display:none}
${A} .assistant-step-time{font-variant-numeric:tabular-nums}
${A} .assistant-activity-fold:not(:where([data-mw-step] *))>summary:is(:hover,:focus-visible){background:var(--nav-hover)}
${A} .assistant-activity-fold[data-step-focus]>summary:not(:focus-visible){outline:none}
${A} .assistant-activity-detail>[data-check-step]{justify-self:start}
${A} .assistant-steps[data-answered][open]>.assistant-steps-summary{align-items:flex-start}
${A} .assistant-steps[data-answered][open] .assistant-step-slot{height:auto}
${A} .assistant-steps[data-answered][open] .assistant-step-slot>span,${A} .assistant-activity>span:last-child{white-space:pre-wrap;overflow-wrap:anywhere}
${A} .assistant-activity-detail{display:grid;gap:2px;margin:2px 0 4px 19px;font-size:12px;color:var(--muted);overflow-wrap:anywhere}
${A} .assistant-activity-detail>p{margin:0}
${A} .assistant-activity-label{margin-right:6px;color:var(--ink-soft)}
${A} .assistant-activity-raw>summary{width:fit-content;cursor:pointer;color:var(--ink-soft)}
${A} .assistant-activity-raw>p{margin:2px 0 0}
`;
