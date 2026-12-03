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
    body[data-desktop-shell="true"] .navigator-directory-toggle {
      border: 0;
      color: var(--muted);
      background: transparent;
      cursor: pointer;
    }
    body[data-desktop-shell="true"] .navigator-directory-toggle {
      width: 28px;
      height: 28px;
      padding: 0;
      border-radius: 8px;
      display: grid;
      place-items: center;
      -webkit-app-region: no-drag;
      transition: color 130ms var(--ease-quint), background 130ms var(--ease-quint);
    }
    body[data-desktop-shell="true"] .navigator-directory-toggle:hover {
      color: var(--ink);
      background: var(--nav-hover);
    }
    body[data-desktop-shell="true"] .navigator-directory-toggle:focus-visible {
      outline: var(--focus-stroke);
      outline-offset: var(--focus-stroke-inset);
      box-shadow: none;
    }
    body[data-desktop-shell="true"] .navigator-directory-toggle svg { width: 14px; height: 14px; }

    body[data-desktop-shell="true"] .workspace.is-directory-collapsed,
    body[data-desktop-shell="true"] .workspace.is-directory-collapsed[data-navigator-view="graph"],
    body[data-desktop-shell="true"] .workspace.is-directory-collapsed:has(> .tree-pane[data-navigator-view="graph"]) {
      grid-template-columns: 0 0 minmax(0, 1fr) !important;
      position: relative;
    }
    body[data-desktop-shell="true"] .workspace.is-directory-collapsed > .tree-pane {
      width: max(44px, calc(var(--desktop-project-safe-inline-start) + 44px));
      height: var(--desktop-titlebar-height);
      min-height: var(--desktop-titlebar-height);
      padding-inline: 8px;
      background: transparent;
      overflow: visible;
      position: absolute;
      inset: 0 auto auto 0;
    }
    body[data-desktop-shell="true"] .workspace.is-directory-collapsed > .workbench-header {
      padding-inline-start: max(54px, calc(var(--desktop-project-safe-inline-start) + 50px));
    }
    body[data-desktop-shell="true"] .workspace.is-directory-collapsed > .tree-pane > :not(.navigator-project) {
      display: none !important;
    }
    body[data-desktop-shell="true"] .workspace.is-directory-collapsed > .tree-resizer {
      width: 0;
      display: none;
      pointer-events: none;
    }
    body[data-desktop-shell="true"] .workspace.is-directory-collapsed .navigator-project {
      min-width: 32px;
      padding: 0 0 0 var(--desktop-project-safe-inline-start);
      display: block !important;
    }
    body[data-desktop-shell="true"][data-native-desktop="true"] .workspace.is-directory-collapsed .navigator-project,
    html[data-native-desktop="true"] body[data-desktop-shell="true"] .workspace.is-directory-collapsed .navigator-project {
      padding: 0 0 0 var(--desktop-project-safe-inline-start);
    }
    body[data-desktop-shell="true"] .workspace.is-directory-collapsed .navigator-project-primary {
      grid-template-columns: 32px;
      justify-content: start;
    }
    body[data-desktop-shell="true"] .workspace.is-directory-collapsed .navigator-project-menu,
    body[data-desktop-shell="true"] .workspace.is-directory-collapsed .navigator-project-settings,
    body[data-desktop-shell="true"] .workspace.is-directory-collapsed .desktop-titlebar-drag--left {
      display: none;
    }
    body[data-desktop-shell="true"] .workspace.is-directory-collapsed .navigator-directory-toggle {
      color: var(--ink-soft);
      background: var(--paper);
      box-shadow: var(--lift-1);
    }

    /* Light location states stay embedded in their rail. Paper and elevation
       remain reserved for content surfaces and overlays. */
    html[data-resolved-theme="light"] body[data-desktop-shell="true"] .desktop-tree-directory .tree-entry.is-selected {
      background: color-mix(in srgb, var(--blue) 8%, transparent) !important;
      box-shadow: none;
    }
    html[data-resolved-theme="light"] body[data-desktop-shell="true"] .navigator-project-settings[aria-current="page"],
    html[data-resolved-theme="light"] body[data-desktop-shell="true"] .workspace.is-directory-collapsed .navigator-directory-toggle {
      background: color-mix(in srgb, var(--ink) 7%, transparent);
      box-shadow: none;
    }
    html[data-resolved-theme="light"] body[data-desktop-shell="true"] .personal-account:hover {
      background: var(--nav-hover);
      box-shadow: none;
    }
    html[data-resolved-theme="light"] body[data-desktop-shell="true"] .personal-account:hover .personal-account-settings {
      background: transparent;
    }

  }

  @media (max-width: 760px) {


    body[data-desktop-shell="true"]:not([data-native-desktop="true"]) .workspace { grid-row: 3; }
  }

`;

