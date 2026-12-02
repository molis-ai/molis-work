/**
 * The studio's stage while it is rebuilt (batch 113-5 ⑤): one quiet status line in the workbench's own colours. The old studio's sheet
 * and its class prefixes went with the old studio; the new page brings its own sheet with its client (K2-c).
 */
export const AGENT_STUDIO_STYLES = String.raw`
.pb-surface:has(> .as-shell){padding:0!important;min-height:0;overflow:auto}
.as-shell{height:100%;background:var(--rail);color:var(--ink);font:13px/1.65 var(--font)}
.as-empty{max-width:560px;margin:8vh auto 0;padding:0 16px;text-align:center;color:var(--muted)}
`;
