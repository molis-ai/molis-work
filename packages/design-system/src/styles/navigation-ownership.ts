/** AP3 visual layer: navigation-ownership. */
export const NAVIGATION_OWNERSHIP_STYLES = `  /* Runtime pane: owner and tab bars, stage, parent guard, child choices, chrome buttons, menu; settings navigation. */
  .tree-resizer::after { inset-inline: 1px; background: transparent; }
  .settings-navigation { margin: 0; padding: 32px 12px; border: 0; border-right: 1px solid var(--line); border-radius: 0; background: var(--rail); }
  .settings-navigation a { border-radius: 6px; }
  .settings-navigation a:hover { background: var(--nav-hover); }
  .settings-navigation a[aria-current="page"] { color: var(--ink); background: var(--nav-active); box-shadow: none; }
  @media (max-width: 760px) {
    .settings-navigation { margin: 0; padding: 8px 8px; border-right: 0; border-bottom: 1px solid var(--line); }
    .settings-navigation a { min-height: 44px; }
  }
  /* A read-only Runtime pane shows only its parent guard: no tabs, chrome, terminal or menu. */

  /* Navigation ownership correction: directory controls its own rail, while
     Focus and Runtime stay with the selected Goal. */

  @media (min-width: 761px) {

    /* Light location states stay embedded in their rail. Paper and elevation
       remain reserved for content surfaces and overlays. */
    html[data-resolved-theme="light"] body[data-desktop-shell="true"] .desktop-tree-directory .tree-entry.is-selected {
      background: color-mix(in srgb, var(--blue) 8%, transparent) !important;
      box-shadow: none;
    }

  }

  @media (max-width: 760px) {

    html:not([data-native-desktop="true"]) body[data-desktop-shell="true"] .workspace { grid-row: 3; }
  }

`;

