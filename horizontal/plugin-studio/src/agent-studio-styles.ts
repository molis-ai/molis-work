/**
 * Plugin Studio stage stylesheet (3b package install + sandbox preview).
 * Uses only semantic workbench CSS tokens, on-scale type sizes (12/13/15px), and container queries.
 */
export const AGENT_STUDIO_STYLES = String.raw`
.pb-surface:has(> .as-shell){padding:0!important;min-height:0;overflow:hidden}
.as-shell{display:grid;grid-template-columns:260px minmax(0,1fr);height:100%;min-height:0;background:var(--rail);color:var(--ink);font:13px/1.6 var(--font)}
.as-rail{display:flex;flex-direction:column;gap:10px;min-height:0;padding:14px;border-inline-end:1px solid var(--line);background:var(--rail);overflow:auto}
.as-rail-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.as-rail-title{margin:0;font-size:13px;font-weight:600;color:var(--ink)}
.as-new-form{display:flex;gap:6px;align-items:center}
.as-new-input{flex:1 1 auto;min-width:0}
.as-draft-list{display:flex;flex-direction:column;gap:4px;min-height:0}
.as-draft-row{display:flex;flex-direction:column;align-items:flex-start;gap:2px;width:100%;padding:8px 10px;border:1px solid transparent;border-radius:var(--r-card,8px);background:transparent;color:var(--ink);font:inherit;text-align:start;cursor:pointer}
.as-draft-row:hover{background:var(--hover-wash,var(--paper))}
.as-draft-row[aria-current="true"]{background:var(--paper);border-color:var(--line)}
.as-draft-name{font-size:13px;font-weight:500;color:var(--ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}
.as-draft-id{font-size:11px;color:var(--muted)}
.as-main{display:flex;flex-direction:column;min-width:0;min-height:0;padding:18px 20px;background:var(--page,var(--paper));overflow:auto}
.as-empty{max-width:520px;margin:10vh auto 0;padding:0 16px;text-align:center;color:var(--muted);font-size:13px}
.as-detail{display:flex;flex-direction:column;gap:14px;min-width:0}
.as-detail-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;padding-bottom:12px;border-bottom:1px solid var(--line)}
.as-detail-meta{display:flex;flex-direction:column;gap:2px;min-width:0}
.as-detail-title{margin:0;font-size:17px;font-weight:600;color:var(--ink)}
.as-detail-id{font-size:11px;color:var(--muted)}
.as-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.as-feedback{padding:10px 12px;border:1px solid var(--line);border-radius:var(--r-card,8px);background:var(--paper);color:var(--ink);font-size:13px}
.as-feedback[data-tone="warn"]{border-color:var(--amber);background:var(--amber-soft)}
.as-install-slot{min-height:0;width:100%;max-width:720px}
.as-preview-card{display:flex;flex-direction:column;gap:10px;padding:14px;border:1px solid var(--line);border-radius:var(--r-card,8px);background:var(--paper)}
.as-preview-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.as-preview-title{margin:0;font-size:15px;font-weight:600;color:var(--ink)}
.as-preview-body{font-size:13px;color:var(--muted)}
.as-preview-actions{display:flex;flex-wrap:wrap;gap:6px}
.as-preview-output{margin:0;padding:10px;border:1px solid var(--line);border-radius:var(--r-tag,6px);background:var(--rail);color:var(--ink);font-size:12px;overflow:auto;max-height:220px;white-space:pre-wrap;word-break:break-word}
/* Batch 114 Slot #5: preserved Plugin Studio motion keyframes (113.md K-line forward slot #5). */
@keyframes as-shimmer{0%{background-position:100% 0}100%{background-position:-100% 0}}
@keyframes as-arrive{from{opacity:0;transform:translateY(10px) scale(.985)}to{opacity:1;transform:none}}
@keyframes as-wired{0%,70%{opacity:1}100%{opacity:0}}
@keyframes as-click{50%{transform:scale(.78)}}
@keyframes as-pop{from{transform:scale(0)}to{transform:none}}
@keyframes as-rise{from{opacity:0;transform:translate(-50%,8px)}to{opacity:1;transform:translate(-50%,0)}}
@keyframes as-wiring{50%{outline-color:transparent}}
@media (prefers-reduced-motion:reduce){.as-shell *{animation:none!important;transition:none!important}}
@container plugin-stage (max-width: 720px){.as-shell{grid-template-columns:minmax(0,1fr);grid-template-rows:auto minmax(0,1fr)}.as-rail{border-inline-end:none;border-bottom:1px solid var(--line);max-height:220px}}
`;
