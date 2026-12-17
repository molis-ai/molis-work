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

`;

