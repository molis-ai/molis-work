/** AP3 visual layer: desktop-titlebar. */
export const DESKTOP_TITLEBAR_STYLES = `  /* The Goal document pane. It comes before the desktop shell's rule for the pane below, which overrides it at the same
     specificity. */
  body[data-board-view] .document-pane,
  .document-pane { padding: var(--focus-canvas-inset); scroll-padding-top: var(--focus-canvas-inset); background: color-mix(in srgb, var(--page) 78%, var(--rail)); }
  @media (max-width: 760px) {
    body[data-board-view] .document-pane,
    .document-pane { --focus-canvas-inset: 8px; }
  }
  @media (max-width: 760px) {
    body[data-desktop-shell="true"] .app,
    .app { grid-template-rows: 48px 44px minmax(0, 1fr); }
  }
  /* Desktop shell frame: safe-area variables, the app grid, project menu, drag regions and work surface. */
  @media (min-width: 761px) {
    body[data-desktop-shell="true"] { --desktop-project-control-center-y: calc(var(--desktop-titlebar-height) / 2); --desktop-native-control-row-height: var(--desktop-titlebar-height); --desktop-project-safe-inline-start: var(--desktop-native-project-safe-inline-start, 2px); --desktop-settings-safe-inline-start: var(--desktop-native-settings-safe-inline-start, 2px); }
    html[data-native-desktop="true"] body[data-desktop-shell="true"] { --desktop-native-project-safe-inline-start: var(--desktop-window-safe-inline-start, 88px); --desktop-native-settings-safe-inline-start: var(--desktop-window-safe-inline-start, 88px); }
    body[data-desktop-shell="true"] .app { gap: 0; grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, 1fr); background: var(--page); }
    body[data-desktop-shell="true"] .desktop-titlebar-drag { -webkit-app-region: drag; user-select: none; }
    body[data-desktop-shell="true"] .document-pane { --focus-canvas-inset: 0px; padding-inline: 4px 12px; padding-bottom: 12px; grid-column: 3; grid-row: 2; background: var(--page); }
  }

  /* One Codex-style desktop titlebar contract. The native controls and work
     tabs live on row one; project selection gets the full second row. */
  @media (min-width: 761px) {
    body[data-desktop-shell="true"] {
      --desktop-project-header-height: calc(var(--desktop-titlebar-height) * 2);
    }
    body[data-desktop-shell="true"] .navigator-native-row {
      min-width: 0;
      height: var(--desktop-titlebar-height);
      padding: 0 8px 0 var(--desktop-project-safe-inline-start);
      display: grid;
      grid-template-columns: auto minmax(0, 1fr);
      align-items: center;
      gap: 4px;
    }
    body[data-desktop-shell="true"] .workspace > .workbench-header,
    body[data-desktop-shell="true"] .workspace[data-workspace-mode="graph"] > .workbench-header {
      height: var(--desktop-titlebar-height);
      min-height: var(--desktop-titlebar-height);
      padding-block: 0;
      display: flex;
      align-items: center;
    }
    body[data-desktop-shell="true"] .desktop-workbench-bar {
      height: var(--desktop-titlebar-height);
      min-height: var(--desktop-titlebar-height);
      align-items: center;
    }
    html[data-native-desktop="true"] body[data-desktop-shell="true"] .navigator-native-row,
    html[data-native-desktop="true"] body[data-desktop-shell="true"] .desktop-workbench-bar {
      transform: translateY(-2px);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    body[data-desktop-shell="true"] .desktop-module-item,
    body[data-desktop-shell="true"] .tree-row { transition: none; transform: none; }
    .theme-picker > summary .theme-caret { transition: none; }
    .focus-section-card,
    .focus-section-card-caret,
    .focus-section-card-reveal,
    .focus-section-card-content { transition: none; }
  }

`;
