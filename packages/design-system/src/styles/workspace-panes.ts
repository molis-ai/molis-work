/** Shared workspace layout, terminal pane, and dark-theme chrome rules. */
export const WORKSPACE_PANES_STYLES = `
  .tree-resizer { background: var(--page); }
  .tree-resizer::after { background: var(--line); }
  .document-pane { background: var(--paper); }
  .document-section { padding: 16px 0; border-bottom-color: var(--line); }
  .document-section h2, .document-subsection h3 { letter-spacing: -.015em; }

  html[data-resolved-theme="dark"] .tree-chrome,
  html[data-resolved-theme="dark"] .settings-navigation { background: var(--rail); }
  html[data-resolved-theme="dark"] .document-pane,
  html[data-resolved-theme="dark"] .settings-document,
  html[data-resolved-theme="dark"] .dialog-shell { background: var(--paper); color: var(--ink); }
  html[data-resolved-theme="dark"] .locale-switch { background: var(--paper); }
  html[data-resolved-theme="dark"] input:not([type="range"]):not([type="checkbox"]):not([type="radio"]):not(.mw-slider, .mw-input):not(.global-search-query):not([data-mw-plain-input]):not([data-inline-title]),
  html[data-resolved-theme="dark"] textarea:not(.mw-textarea),
  html[data-resolved-theme="dark"] select{
    border-color: var(--line-strong);
    background: color-mix(in srgb, var(--paper) 86%, var(--rail));
    color: var(--ink);
  }
  html[data-resolved-theme="dark"] .runtime-plan-shell > footer .runtime-plan-apply {
    color: var(--action-ink) !important;
  }
  html[data-resolved-theme="dark"] .tree-node:hover{ background: color-mix(in srgb, var(--blue-soft) 64%, transparent); }

  @media (max-width: 760px) {
    .workbench-header { display: none; }
  }
`;
