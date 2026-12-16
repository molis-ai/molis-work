export const RESPONSIVE_STYLES = `
  @media (max-width: 760px) {
    body { overflow: hidden; }
    .tree-resizer { display: none; }
    .history-list li { grid-template-columns: 1fr; gap: 4px; }
    .decision-receipt { grid-template-columns: 1fr; }
    .field-row--split { grid-template-columns: 1fr; }
    .relation-field-heading, .relation-field > legend { grid-template-columns: 1fr; gap: 8px; }
    .dialog-body input:not([type=checkbox]), .dialog-body textarea, .dialog-body select { font-size: 16px; }
    .create-dialog { width: 100vw; max-width: none; height: 100vh; max-height: none; margin: 0; border-radius: 0; }
    .dialog-shell { max-height: 100vh; height: 100%; }
  }
  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after { animation-duration: .01ms !important; transition-duration: .01ms !important; scroll-behavior: auto !important; }
  }
`;

