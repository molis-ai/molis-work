/** Approved project/plugin chrome. Scoped to the workbench, so settings retain their own layout. */
export const IMMERSIVE_NAVIGATION_STYLES = `
.mw-dialog.account-dialog{width:min(420px,calc(100vw - 32px));padding:24px;max-height:calc(100dvh - 32px);overflow:auto}.account-dialog>button{position:absolute;right:16px;top:16px}.account-form,.account-form .mw-field{display:grid;gap:8px}.account-form{gap:16px;margin-top:20px}.account-form:has(>button[type=submit]){display:flex;flex-direction:column;min-height:244px}.account-form>button[type=submit]{margin-top:auto}.account-modes{display:flex;flex-wrap:wrap;gap:4px;margin-top:20px}.account-message{line-height:1.6;margin:12px 0;overflow-wrap:anywhere}.account-message:empty{display:none}.account-dialog [hidden]{display:none!important}
.account-dialog .account-label{display:flex;align-items:baseline;justify-content:space-between;gap:12px}.account-dialog .account-input{position:relative}.account-dialog .account-input:has(>.account-reveal) .mw-input{padding-inline-end:46px}.account-dialog .account-input:has(>.account-prefix) .mw-input{padding-inline-start:50px}.account-dialog .account-prefix{position:absolute;inset-block:0;inset-inline-start:15px;display:flex;align-items:center;color:var(--muted);font-size:13px;pointer-events:none}.account-dialog .account-input>.account-reveal{position:absolute;inset-block:0;inset-inline-end:4px;margin-block:auto;width:36px;height:36px;max-height:calc(100% - 4px);min-height:0;padding:0;display:flex;align-items:center;justify-content:center;color:var(--muted);background:transparent;border-color:transparent;box-shadow:none}.account-dialog .account-input>.account-reveal:hover:not(:disabled){color:var(--ink);background:var(--surface-soft)}.account-dialog .account-message[data-error]{color:var(--red)}.account-dialog .account-message .account-icon{margin-inline-end:6px;vertical-align:-2px}@media (pointer:coarse){.account-dialog .account-input>.account-reveal{width:44px;height:44px;max-height:none;inset-inline-end:0}}
/* Keep the primary action in place as the person moves between sign-in methods. */
.mw-dialog.account-dialog .account-form[data-account-login-method] { min-block-size: 18rem; }
.account-form > .mw-form__footer { flex-wrap: wrap; }
.account-social{display:grid;gap:8px;margin-top:20px;padding-top:16px;border-top:1px solid var(--line)}.account-social:empty{display:none}.account-back{justify-self:center}.account-form p{margin:0}.account-dialog h2{padding-right:56px}

  body.immersive-workbench {
    --desktop-titlebar-height: 32px; --tab-strip-h: 32px;
    background: var(--desk, var(--page)); color: var(--ink); height: 100dvh; overflow: hidden; overscroll-behavior: none;
    font: 13px/1.5 var(--font);
  }
  body.immersive-workbench [hidden] { display: none !important; }
  /* Project pages and the space chooser share one glass layer. Keep it mounted so a second
     press reverses the fade from where it is, even when the page underneath just changed. */
  html body.immersive-workbench :is(.immersive-workspace,.arrival[data-assistant-directory])[data-workspace] {
    & > :is([data-directory-dismiss],.assistant-directory-dismiss) {
      position:fixed; inset:0; z-index:51; display:block; width:100%; height:100%; padding:0;
      border:0; border-radius:0; box-shadow:none; cursor:default;
      background:color-mix(in srgb,var(--paper) 42%,transparent);
      -webkit-backdrop-filter:blur(16px) saturate(130%); backdrop-filter:blur(16px) saturate(130%);
      opacity:0; visibility:hidden; pointer-events:none;
      @media (prefers-reduced-motion:no-preference) {
        transition:opacity var(--dur-move) var(--ease-quint),visibility var(--dur-move);
      }
    }
    /* The maximized transcript lives inside the bar. Fade out just its foot under the glass. */
    &[data-assistant-directory] > :is([data-directory-dismiss],.assistant-directory-dismiss) {
      background-image:linear-gradient(transparent calc(100% - var(--dock-h) - 20px),var(--paper) calc(100% - var(--dock-h)));
    }
    /* Keep the same bounds through the exit. The list now has the space the input occupied. */
    &:not([data-directory=open],[data-assistant-directory=open]) > :is(.workbench-directory,.assistant-directory) {
      position:fixed; inset:var(--conversation-top,var(--desktop-titlebar-height)) auto env(safe-area-inset-bottom,0px) var(--frame-gap);
      z-index:52; width:min(280px,calc(100% - 24px)); margin:0;
      @media (prefers-reduced-motion:no-preference) {
        transition:opacity var(--dur-move) var(--ease-quint) var(--dur-stagger),translate var(--dur-move) var(--ease-quint) var(--dur-stagger);
        @starting-style { opacity:0; translate:0 6px }
      }
    }
    &:is([data-directory=closed],[data-assistant-directory=closed]) > :is(.workbench-directory,.assistant-directory) {
      opacity:0; pointer-events:none;
      @media (prefers-reduced-motion:no-preference) {
        translate:0 -4px;
        transition:opacity var(--dur-hover),translate var(--dur-hover),display var(--dur-hover);
        transition-behavior:allow-discrete;
      }
    }
    @media (prefers-reduced-motion:no-preference) {
      & > :is(.immersive-titlebar,.arrival-titlebar) > :not(.titlebar-start,[aria-controls=assistant-directory]),
      & .workspace-history, & .tab-pane>.tab-strip, &:not([data-assistant-directory]) > .workbench-bar {
        transition:opacity var(--dur-move) var(--ease-quint),visibility var(--dur-move);
      }
    }
    body:not(.is-tab-dragging) &:is([data-directory=over],[data-assistant-directory=over]) {
      & > :is([data-directory-dismiss],.assistant-directory-dismiss) {
        opacity:1; visibility:visible; pointer-events:auto;
      }
      & > :is(.immersive-titlebar,.arrival-titlebar) {
        z-index:53; pointer-events:none;
        & :is([data-directory-toggle],[aria-controls=assistant-directory]).mw-btn {
          pointer-events:auto; color:var(--ink);
          &:not(:hover) { background:none }
        }
      }
      /* A tap below a short list belongs to the glass. Long lists keep their scroll area. */
      & > .workbench-directory, & .assistant-directory { pointer-events:none }
      & > .workbench-directory > :not(.assistant-directory), & .assistant-directory > * { pointer-events:auto }
      & > .workbench-directory > :not(.assistant-directory), & .conversation-list { flex:0 1 auto }
      & .assistant-directory > [data-archive-undo], & .assistant-directory > [data-archive-undo][hidden] + [data-archives] {
        margin-top:auto;
      }
      & > :is(.immersive-titlebar,.arrival-titlebar) > :not(.titlebar-start,[aria-controls=assistant-directory]),
      & .workspace-history, & .tab-pane>.tab-strip, &:not([data-assistant-directory]) > .workbench-bar {
        opacity:0; visibility:hidden; pointer-events:none;
        @media (prefers-reduced-motion:no-preference) { transition-duration:var(--dur-hover) }
      }
    }
  }
  @media (pointer:coarse) {
    html body.immersive-workbench [data-workspace]:is([data-directory=over],[data-assistant-directory=over]) {
      & :is(.settings-directory .mw-dir-row,.assistant-directory button,.assistant-directory a) { min-height:44px }
    }
  }
  html body.immersive-workbench.is-tab-dragging [data-workspace][data-directory=over] > :is(.workbench-directory,.immersive-sidebar-scrim) {
    opacity:0; pointer-events:none; transition:none;
  }
  body.immersive-workbench .immersive-workspace .tree-chrome{
    position: static; padding: 0; background: transparent; border: 0; display: flex; justify-content: flex-start; flex-wrap: wrap; min-height: 0;
  }
  body.immersive-workbench .tree-tools{ gap: 4px; padding: 0; margin: 0; border: 0; display: flex; flex-wrap: nowrap; align-items: center; justify-content: flex-start; width: 100%; min-width: 0; }
  body.immersive-workbench .tree-create { flex: 1; min-width: 0; height: var(--control-h, 28px); min-height: var(--control-h, 28px); padding: 0 var(--control-pad-x, 12px); border: 1px solid var(--line); border-radius: var(--radius-control, 8px); background: var(--paper); color: var(--ink); display: inline-flex; align-items: center; justify-content: center; gap: 8px; font: inherit; font-size: 13px; font-weight: var(--weight-control, 500); cursor: pointer; }
  body.immersive-workbench .tree-create span { display: inline; font: inherit; color: inherit; }
  body.immersive-workbench .tree-create svg { width: 14px; height: 14px; flex: none; color: inherit; }
  body.immersive-workbench .tree-create:hover { background: var(--nav-hover); color: var(--ink); }
  body.immersive-workbench [data-tree-filter-trigger] { width: var(--control-h, 28px); min-width: var(--control-h, 28px); height: var(--control-h, 28px); min-height: var(--control-h, 28px); padding: 0; display: inline-grid; place-items: center; flex: none; border: 1px solid var(--line); border-radius: var(--radius-control, 8px); background: var(--paper); color: var(--ink); cursor: pointer; }
  body.immersive-workbench [data-tree-filter-trigger] > span { display: none; }
  body.immersive-workbench [data-tree-filter-trigger] svg { width: 14px; height: 14px; color: inherit; }
  body.immersive-workbench [data-tree-filter-trigger]:is(:hover, .is-active, [aria-expanded="true"]) { background: var(--nav-hover); color: var(--ink); }
  body.immersive-workbench .tree-filter-control { margin: 0; flex: none; }
  body.immersive-workbench .immersive-workspace .tree-scroll { flex: none; height: auto; min-height: 0; overflow: visible; padding: 0; background: transparent; }
  body.immersive-workbench .tree-item { margin: 0; padding: 0; border: 0; }
  body.immersive-workbench .tree-row { display: flex; align-items: flex-start; gap: 4px; padding: 4px 0; margin: 0; }
  body.immersive-workbench .tree-node { flex: 1; min-width: 0; min-height: 31px; padding: 8px 8px; border: 0; border-radius: 5px; background: transparent; color: var(--ink); }
  body.immersive-workbench .tree-node.is-selected { background: transparent; }
  body.immersive-workbench .tree-title-line strong { font-size: 13px; font-weight: var(--weight-control, 500); line-height: 20px; white-space: nowrap; display: block; overflow: hidden; text-overflow: ellipsis; }
  body.immersive-workbench .tree-copy > small, body.immersive-workbench .tree-created-meta{ display: none !important; }
  body.immersive-workbench .tree-toggle, body.immersive-workbench .tree-guide { flex: none; width: 17px; height: 31px; min-height: 31px; padding: 0; display: grid; place-items: center; border: 0; background: transparent; color: var(--muted); }
  body.immersive-workbench .tree-toggle svg { width: 12px; height: 12px; }
  body.immersive-workbench .tree-children { padding-left: 8px; margin: 0 0 0 8px; border-left: 1px solid var(--line); }
  body.immersive-workbench .container-tabs { min-width: 0; flex: 1; height: 44px; padding-block: 8px; display: flex; align-items: stretch; overflow: auto; gap: 4px; }
  body.immersive-workbench .container-tab { max-width: 168px; min-width: 72px; flex: 0 1 auto; display: flex; align-items: center; gap: 8px; padding: 0 8px; font: inherit; font-size: 12px; font-weight: 400; color: var(--muted); background: transparent; border: 0; border-radius: 8px; cursor: pointer; box-shadow: none; }
  body.immersive-workbench .container-tab:hover { color: var(--ink); }
  body.immersive-workbench .container-tab[aria-current] { color: var(--ink); font-weight: 400; background: var(--nav-raised); box-shadow: var(--surface-shadow); }
  body.immersive-workbench .container-tab.is-pinned { letter-spacing: -.01em; }
  body.immersive-workbench .container-tab span { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  body.immersive-workbench .container-tab-close { width: 18px; height: 18px; border-radius: 4px; margin-left: 4px; color: var(--muted); display: grid; place-items: center; opacity: .7; padding: 0; border: 0; background: transparent; }
  body.immersive-workbench .container-tab-close:hover { background: var(--nav-active); color: var(--ink); }
  body.immersive-workbench .container-tab-close svg { width: 12px; height: 12px; }
  body.immersive-workbench .immersive-plugin-stage { container: plugin-stage / inline-size; }
  body.immersive-workbench .immersive-plugin-stage > * { position: absolute; inset: 0; min-width: 0; min-height: 0; overflow: auto; overscroll-behavior: contain; }
  body.immersive-workbench .desktop-work-surface { min-height: 0; }
  body.immersive-workbench .immersive-plugin-stage > .desktop-work-surface:not(.plugin-stage-shell, .immersive-home) { min-height: 0; background: var(--paper); padding: 32px clamp(18px, 4%, 56px); }
  body.immersive-workbench .immersive-plugin-stage > .plugin-stage-shell { padding: 0; overflow: hidden; }
  body.immersive-workbench .immersive-plugin-stage > .document-pane { padding: 0; }
  body.immersive-workbench :is(.immersive-plugin-stage > .immersive-market, .tab-workspace-exclusive > .immersive-market, .tab-pane-body > .immersive-market) { overflow: hidden; display: flex; flex-direction: column; padding: 0; background: var(--paper); }
  body.immersive-workbench .plugin-market-body { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; container: market / inline-size; width: 100%; padding: 32px clamp(20px, 4%, 48px) 48px; }
  body.immersive-workbench .plugin-market-body > * { width: 100%; max-width: 960px; margin-left: auto; margin-right: auto; }
  body.immersive-workbench .plugin-market-heading { display: flex; align-items: flex-end; justify-content: space-between; gap: 16px; }
  body.immersive-workbench .plugin-market-heading h1 { margin: 0; font-size: 30px; font-weight: var(--weight-title, 600); letter-spacing: -.03em; line-height: 1.15; }
  body.immersive-workbench .plugin-market-heading p { margin: 8px 0 0; color: var(--muted); font-size: 13px; line-height: 1.5; }
  body.immersive-workbench .plugin-market-destination { display: flex; align-items: center; gap: 8px; color: var(--muted); font-size: 12px; flex: none; }
  body.immersive-workbench .plugin-market-destination label { flex: none; white-space: nowrap; }
  body.immersive-workbench .plugin-market-project-trigger {
    appearance: none; display: inline-flex; align-items: center; gap: 8px; flex: none;
    max-width: 220px; min-width: 140px; min-height: 32px; padding: 0 12px 0 12px;
    border: 1px solid var(--line); border-radius: 8px; background: var(--rail); color: var(--ink);
    font: inherit; font-size: 13px; cursor: pointer;
  }
  body.immersive-workbench .plugin-market-project-trigger strong { min-width: 0; overflow: hidden; font-weight: var(--weight-control, 500); text-overflow: ellipsis; white-space: nowrap; }
  body.immersive-workbench .plugin-market-project-trigger svg { width: 12px; height: 12px; flex: none; color: var(--muted); transform: var(--market-trigger-turn, none); transition: transform 130ms var(--ease-quint); }
  body.immersive-workbench .plugin-market-project-trigger[aria-expanded="true"],
  body.immersive-workbench .plugin-market-destination:has([data-market-project-popover]:popover-open) .plugin-market-project-trigger { --market-trigger-turn: rotate(180deg); background: var(--nav-hover); border-color: var(--line-strong); }
  body.immersive-workbench .plugin-market-project-trigger:hover:not(:disabled) { background: var(--nav-hover); }
  body.immersive-workbench .plugin-market-project-trigger:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); box-shadow: none; }
  body.immersive-workbench .plugin-market-project-popover {
    position: fixed; inset: unset; margin: 0; padding: 8px; overflow: auto;
    max-height: min(280px, 50vh); border: 0; border-radius: 12px; background: var(--paper); color: var(--ink);
    box-shadow: var(--lift-3);
  }
  body.immersive-workbench .plugin-market-project-popover:popover-open { display: block; }
  body.immersive-workbench .plugin-market-project-popover nav { display: grid; gap: 1px; }
  body.immersive-workbench .plugin-market-project-option {
    appearance: none; display: flex; align-items: center; justify-content: space-between; gap: 8px;
    width: 100%; min-height: 34px; padding: 0 12px; border: 0; border-radius: 8px;
    background: transparent; color: var(--ink); font: inherit; font-size: 13px; text-align: left; cursor: pointer;
  }
  body.immersive-workbench .plugin-market-project-option:hover,
  body.immersive-workbench .plugin-market-project-option.is-current { background: var(--nav-hover); }
  body.immersive-workbench .plugin-market-project-option:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); box-shadow: none; }
  body.immersive-workbench .plugin-market-project-option strong { min-width: 0; overflow: hidden; font-weight: var(--weight-control, 500); text-overflow: ellipsis; white-space: nowrap; }
  body.immersive-workbench .plugin-market-project-option svg { width: 14px; height: 14px; flex: none; color: var(--muted); }
  body.immersive-workbench .plugin-market-search { margin-top: 24px; min-height: 40px; width: 100%; box-sizing: border-box; }
  body.immersive-workbench .plugin-market-search svg { width: 16px; height: 16px; color: var(--muted); }
  body.immersive-workbench .plugin-market-search input {
    width: 100%; border: 0; outline: 0; background: transparent; box-shadow: none;
    font: inherit; font-size: 13px;
  }
  body.immersive-workbench .plugin-market-search input::placeholder { color: var(--muted); opacity: 1; }
  body.immersive-workbench .plugin-market-status-row { display: flex; align-items: center; gap: 12px; min-height: 20px; margin-top: 12px; }
  body.immersive-workbench .plugin-market-status-row:not(:has([data-market-status]:not([hidden]):not(:empty), [data-market-retry]:not([hidden]))) { min-height: 0; margin-top: 0; }
  body.immersive-workbench .plugin-market-status { margin: 0; font-size: 12px; color: var(--muted); }
  body.immersive-workbench .plugin-market-installed { margin-top: 32px; }
  body.immersive-workbench .plugin-market-section-head { display: flex; align-items: baseline; justify-content: space-between; margin: 0 0 12px; }
  body.immersive-workbench .plugin-market-section-head h2 { margin: 0; font-size: 13px; font-weight: var(--weight-title, 600); }
  body.immersive-workbench .plugin-market-installed-row { display: flex; flex-wrap: wrap; gap: 12px; }
  body.immersive-workbench .plugin-market-installed-item { appearance: none; width: 44px; height: 44px; padding: 0; border: 1px solid var(--line); border-radius: 12px; background: var(--rail); color: var(--ink); display: grid; place-items: center; cursor: pointer; transition: background 130ms var(--ease-quint); }
  body.immersive-workbench .plugin-market-installed-item:hover { background: var(--nav-active); }
  body.immersive-workbench .plugin-market-installed-item .plugin-market-icon { width: 100%; height: 100%; background: transparent; }
  body.immersive-workbench .plugin-market-body > .plugin-market-scope { width: fit-content; margin-top: 32px; margin-inline: max(0px, calc((100% - 960px) / 2)); }
  body.immersive-workbench .plugin-market-catalog { margin-top: 24px; }
  body.immersive-workbench .plugin-market-catalog:not([hidden]) { display: flex; flex-direction: column; gap: 32px; }
  body.immersive-workbench .plugin-market-group:not(:has([data-market-plugin]:not([hidden]))) { display: none; }
  body.immersive-workbench .plugin-market-list { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); grid-auto-rows: 1fr; gap: 8px 24px; }
  body.immersive-workbench .plugin-market-list article:not([hidden]) { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 8px; min-width: 0; min-height: 84px; padding: 12px; }
  body.immersive-workbench .plugin-market-list article[hidden] { display: none; }
  body.immersive-workbench .plugin-market-list article:hover { background: var(--nav-hover); }
  body.immersive-workbench .plugin-market-icon { width: 40px; height: 40px; flex: none; display: grid; place-items: center; border-radius: 10px; background: var(--rail); color: var(--plugin-tint, var(--ink)); }
  body.immersive-workbench .plugin-market-icon svg { width: 20px; height: 20px; stroke-width: 1.6; }
  body.immersive-workbench .plugin-market-copy { min-width: 0; flex: 1 1 158px; overflow-wrap: anywhere; }
  body.immersive-workbench .plugin-market-list h3 { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  body.immersive-workbench .plugin-market-list h3 { margin: 0; font-size: 15px; font-weight: var(--weight-title, 600); }
  body.immersive-workbench .plugin-market-list p { margin: 4px 0 0; font-size: 12px; line-height: 1.6; color: var(--muted); }
  body.immersive-workbench .plugin-market-list .plugin-market-version:not([hidden]) { display: block; margin-top: 4px; color: var(--ink); font-size: 11px; line-height: 1.3; }
  body.immersive-workbench .plugin-market-list .plugin-market-sites { display: block; margin-top: 4px; color: var(--muted); font-size: 11px; line-height: 1.3; overflow-wrap: anywhere; }
  [data-plugin-events] { margin-block: 24px; color: var(--ink); }
  .plugin-event-row { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding-block: 12px; border-bottom: 1px solid var(--line); }
  .plugin-event-row > div { min-width: 0; overflow-wrap: anywhere; }
  .plugin-event-row strong { font-weight: 400; }
  .plugin-event-row p, .plugin-event-row small { color: var(--muted); font-size: 12px; margin-block: 4px; }
  [data-plugin-events-history] { margin-block: 16px; font-size: 12px; overflow-wrap: anywhere; }
  [data-plugin-event-form] .mw-form__footer { flex-wrap: wrap; }
  @media (max-width: 600px) { .plugin-event-row { align-items: flex-start; flex-direction: column; } [data-plugin-events] .mw-btn { min-height: 44px; } }
  body.immersive-workbench .plugin-market-list .mw-btn:not([hidden]) { flex: none; max-width: 100%; white-space: normal; overflow-wrap: anywhere; }
  body.immersive-workbench .plugin-market-empty, body.immersive-workbench .plugin-market-note { margin-top: 24px; font-size: 12px; color: var(--muted); }
  body.immersive-workbench .plugin-market-note { margin-top: 32px; }
  body.immersive-workbench [data-artifact-directory] { flex: none; height: auto; min-height: 0; overflow: visible; }
  body.immersive-workbench .artifact-version-list .mw-dir-row,
  body.immersive-workbench .artifact-version-list .mw-stage-entry { width: 100%; }
  body.immersive-workbench .immersive-artifact-surface .plugin-stage-list .artifact-empty { max-width: 32ch; margin: 0; padding: 8px; color: var(--muted); text-align: left; }
  body.immersive-workbench .immersive-artifact-surface .plugin-stage-workspace .artifact-detail,
  body.immersive-workbench .immersive-artifact-surface .plugin-stage-workspace .artifact-empty { max-width: none; margin: 0; }
  body.immersive-workbench .artifact-reference-label input { width: 100%; padding: 12px; font: inherit; color: var(--ink); background: var(--rail); border: 1px solid var(--line); border-radius: 6px; }
  body.immersive-workbench .artifact-export { color: var(--ink); }
  body.immersive-workbench .global-search-dialog {
    width: min(520px, calc(100vw - 24px)); max-height: min(640px, calc(100dvh - 48px)); margin: auto;
    padding: 0; border: 0; border-radius: 16px; background: var(--paper); color: var(--ink);
    box-shadow: var(--lift-3); overflow: hidden;
  }
  body.immersive-workbench .global-search-dialog::backdrop { background: var(--scrim); }
  body.immersive-workbench .global-search-shell { display: flex; flex-direction: column; max-height: min(640px, calc(100dvh - 48px)); }
  body.immersive-workbench .global-search-field {
    display: flex; align-items: center; gap: 12px; min-height: 48px; padding: 8px 16px 8px 16px;
    border-bottom: 1px solid var(--line); background: transparent;
  }
  body.immersive-workbench .global-search-field svg { width: 16px; height: 16px; color: var(--muted); flex: none; }
  body.immersive-workbench .global-search-field input {
    flex: 1; min-width: 0; height: 32px; margin: 0; padding: 0; border: 0; outline: none;
    appearance: none; -webkit-appearance: none;
    background: transparent; color: var(--ink); font: inherit; font-size: 15px; box-shadow: none;
  }
  body.immersive-workbench .global-search-field input::-webkit-search-decoration,
  body.immersive-workbench .global-search-field input::-webkit-search-cancel-button {
    appearance: none; -webkit-appearance: none;
  }
  body.immersive-workbench .global-search-field input::placeholder { color: var(--faint); opacity: 1; }
  body.immersive-workbench .global-search-field input:is(:focus, :focus-visible) {
    outline: none; border: 0; box-shadow: none; background: transparent;
  }
  body.immersive-workbench .global-search-field kbd {
    flex: none; font: inherit; font-size: 11px; line-height: 1.4; color: var(--faint); background: transparent; border: 0; padding: 0;
  }
  body.immersive-workbench .global-search-body { flex: 1; min-height: 0; overflow: auto; padding: 8px 8px 12px; }
  body.immersive-workbench .global-search-group { margin: 0; padding: 8px 0 8px; }
  body.immersive-workbench .global-search-group + .global-search-group { border-top: 1px solid var(--line); }
  body.immersive-workbench .global-search-group h3 {
    margin: 0; padding: 8px 12px 4px; font: inherit; font-size: 11px; font-weight: var(--weight-title, 600); color: var(--muted);
  }
  body.immersive-workbench .global-search-hit {
    display: flex; align-items: center; gap: 12px; width: 100%; min-height: 36px; padding: 8px 12px;
    border: 0; border-radius: 8px; background: transparent; color: var(--ink); font: inherit; text-align: left; cursor: pointer;
  }
  body.immersive-workbench .global-search-hit[aria-selected="true"],
  body.immersive-workbench .global-search-hit:hover { background: var(--nav-hover); }
  body.immersive-workbench .global-search-hit-title {
    flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; font-weight: var(--weight-control, 500);
  }
  body.immersive-workbench .global-search-hit-plugin { flex: none; font-size: 11px; color: var(--faint); }
  body.immersive-workbench .global-search-hit kbd { flex: none; font: inherit; font-size: 11px; line-height: 1.4; color: var(--faint); border: 0; background: transparent; padding: 0; }
  body.immersive-workbench .global-search-empty { margin: 16px 12px; font-size: 13px; color: var(--muted); }
  html[data-resolved-theme="dark"] body.immersive-workbench .global-search-dialog { box-shadow: var(--lift-3); }
  html[data-resolved-theme="dark"] body.immersive-workbench .global-search-dialog::backdrop { background: var(--scrim); }
  body.immersive-workbench :focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); }
  body.immersive-workbench :is(.immersive-titlebar button):focus-visible { outline-offset: var(--focus-stroke-inset); }
  body.immersive-workbench ::selection { color: var(--ink); background: var(--blue-soft); }
  body.immersive-workbench :is(input, textarea) { caret-color: var(--blue); }
  body.immersive-workbench button:disabled { cursor: default; opacity: .45; }
  @media (max-width: 600px) {
    body.immersive-workbench .plugin-market-search input,
    body.immersive-workbench .global-search-field input { font-size: 16px; }
    body.immersive-workbench .plugin-market-heading { flex-direction: column; align-items: stretch; }
    body.immersive-workbench .plugin-market-destination { width: 100%; }
    body.immersive-workbench .plugin-market-project-trigger { max-width: none; width: auto; flex: 1; min-width: 0; min-height: 40px; }
    body.immersive-workbench .plugin-market-list { grid-template-columns: 1fr; }
    body.immersive-workbench .global-search-field kbd,
    body.immersive-workbench .global-search-hit kbd { display: none; }
    body.immersive-workbench .tree-node { min-height: 38px; }
    body.immersive-workbench .global-search-dialog { width: calc(100vw - 16px); max-height: calc(100dvh - 24px); border-radius: 14px; }
    body.immersive-workbench .global-search-hit { min-height: 44px; }
  }
  @container market (max-width: 720px) {
    body.immersive-workbench .plugin-market-heading { flex-direction: column; align-items: stretch; }
    body.immersive-workbench .plugin-market-destination { width: 100%; }
    body.immersive-workbench .plugin-market-project-trigger { max-width: none; width: auto; flex: 1; min-width: 0; }
    body.immersive-workbench .plugin-market-list { grid-template-columns: 1fr; grid-auto-rows: auto; }
  }
  .global-search-scope { margin: 0; padding: 4px 16px 12px; color: var(--muted); font-size: 12px; line-height: 1.5; }
  @media (min-width: 761px) {
    body.immersive-workbench { --plugin-rail-width: 160px; }

  }

  @media (pointer: coarse) {
    body.immersive-workbench .plugin-market-body :is(.mw-btn, .mw-toggle, .plugin-market-project-trigger, .plugin-market-project-option, .plugin-market-search input) { min-height: 44px; }
  }
`;

/** Directory density belongs to the immersive shell; plugin detail surfaces keep their own layout. */
export const IMMERSIVE_DIRECTORY_STYLES = `
  body.immersive-workbench .tree-resizer {
    display: block;
    grid-column: 2; grid-row: 2; justify-self: end; align-self: stretch;
    width: 8px; margin-right: -4px; z-index: 25; background: transparent;
  }
  body.immersive-workbench .tree-resizer::before { inset: 0; }
  body.immersive-workbench .tree-resizer::after { inset: 0 auto 0 3px; background: transparent; }
  body.immersive-workbench .tree-resizer:is(:hover, :focus-visible, .is-dragging)::after { width: 2px; background: var(--blue); }
  body.immersive-workbench .immersive-workspace.is-tree-resizing { cursor: col-resize; user-select: none; }
  body.immersive-workbench .plugin-stage-list .artifact-version-list .mw-stage-entry { width: 100%; }

  body.immersive-workbench .mw-stage-tree { display: flex; flex-direction: column; gap: 4px; width: 100%; min-width: 0; flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; scrollbar-gutter: stable; padding: 8px clamp(16px, 3vw, 40px) 24px; }
  body.immersive-workbench .mw-stage-list { width: 100%; min-width: 0; max-width: 1104px; margin-inline: auto; padding-top: 8px; }
  body.immersive-workbench .plugin-stage-shell > .mw-stage-list { max-width: none; margin-inline: 0; }
  body.immersive-workbench .mw-stage-list .mw-collection-fold { margin: 0 0 12px; border: 0; }
  body.immersive-workbench .mw-stage-list .mw-collection-fold > summary {
    display: flex; align-items: center; gap: 8px; height: 32px; min-height: 32px; padding: 0 8px;
    border-radius: 6px; color: var(--muted); list-style: none; cursor: pointer;
    @media (pointer: coarse) { min-height: 44px; }
  }
  body.immersive-workbench .mw-stage-list .mw-collection-fold > summary:hover { color: var(--ink); background: var(--nav-hover); }
  body.immersive-workbench .mw-stage-list .mw-collection-fold > summary strong {
    flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    font-size: 12px; font-weight: var(--weight-control, 500);
  }
  body.immersive-workbench .mw-stage-list .mw-collection-fold > summary small { font-size: 11px; font-variant-numeric: tabular-nums; color: var(--faint); }
  body.immersive-workbench .mw-stage-list .mw-collection-empty { margin: 0; padding: 8px 8px 12px 24px; font-size: 12px; color: var(--muted); }
  body.immersive-workbench .mw-stage-item { width: 100%; min-width: 0; border: 0; border-radius: 0; }
  body.immersive-workbench .mw-stage-item.is-open { margin-block: 0; border: 0; background: transparent; }
  body.immersive-workbench .mw-stage-entry {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(7rem, 12rem) max-content max-content;
    grid-template-rows: 28px;
    column-gap: 12px;
    align-items: center;
    width: 100%; min-width: 0; height: 28px; min-height: 28px; padding: 0 8px; box-sizing: border-box;
    border: 0; border-radius: 6px; background: transparent; box-shadow: none; color: var(--ink); text-align: left; cursor: pointer; overflow: visible;
  }
  body.immersive-workbench .mw-stage-entry:hover { background: var(--nav-hover); }
  body.immersive-workbench .mw-stage-entry:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); }
  body.immersive-workbench .mw-stage-entry:is(.is-selected, .is-open, [aria-expanded="true"]) { background: var(--nav-active); }
  body.immersive-workbench .mw-stage-item.is-open .mw-stage-entry { height: 28px; min-height: 28px; padding: 0 8px; }
  body.immersive-workbench .mw-stage-leading { display: flex; align-items: center; gap: 8px; min-width: 0; grid-column: 1; overflow: hidden; }
  body.immersive-workbench .mw-stage-leading strong { flex: 1; min-width: 0; font-size: 13px; font-weight: var(--weight-control, 500); line-height: 18px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  body.immersive-workbench .mw-entry-source,
  body.immersive-workbench .mw-stage-entry > time { min-width: 0; color: var(--muted); font-size: 11px; line-height: 18px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  body.immersive-workbench .mw-stage-entry > time { font-variant-numeric: tabular-nums; }
  body.immersive-workbench .mw-stage-entry .mw-entry-status { flex: none; min-width: 0; justify-self: end; overflow: visible; }
  body.immersive-workbench .mw-stage-entry .mw-entry-status > span { overflow: visible; text-overflow: clip; }
  @media (max-width: 600px) {
    body.immersive-workbench .tree-resizer { display: none; }
  }
  @media (max-width: 760px) {
    body.immersive-workbench .mw-stage-entry {
      height: auto; min-height: 44px; padding: 8px 12px;
      grid-template-columns: minmax(0, 1fr) max-content;
      grid-template-rows: auto;
    }
    body.immersive-workbench .mw-entry-source,
    body.immersive-workbench .mw-stage-entry > time { display: none; }
  }

  body.immersive-workbench .runtime-plan-dialog { width: min(680px, calc(100vw - 28px)); max-height: min(760px, calc(100dvh - 28px)); padding: 0; border: 0; border-radius: 12px; color: var(--ink); background: var(--paper); box-shadow: var(--lift-3); }
  body.immersive-workbench .runtime-plan-dialog::backdrop { background: var(--scrim); }
  body.immersive-workbench .runtime-plan-shell { max-height: min(760px, calc(100dvh - 28px)); display: grid; grid-template-rows: auto minmax(0, 1fr) auto; }
  body.immersive-workbench .runtime-plan-shell > header { padding: 16px 16px 16px; border-bottom: 1px solid var(--line); display: flex; justify-content: space-between; gap: 12px; }
  body.immersive-workbench .runtime-plan-shell h2 { margin: 0; font-size: 15px; }
  body.immersive-workbench .runtime-plan-shell header p { margin: 4px 0 0; color: var(--muted); }
  body.immersive-workbench .runtime-plan-body { min-height: 0; overflow: auto; padding: 16px 16px; }
  body.immersive-workbench .runtime-change-list { list-style: none; margin: 0; padding: 0; }
  body.immersive-workbench .runtime-change-list li { padding: 12px 0; border-bottom: 1px solid var(--line); display: grid; gap: 4px; }
  body.immersive-workbench .runtime-plan-shell > footer { padding: 12px 16px; border-top: 1px solid var(--line); display: flex; justify-content: flex-end; gap: 8px; }
  body.immersive-workbench .runtime-plan-shell > footer .runtime-plan-apply:disabled { opacity: .55; cursor: not-allowed; }
  body.immersive-workbench .runtime-plan-confirm { margin-top: 12px; padding: 12px; display: flex; gap: 8px; cursor: pointer; }
`;

/** Desktop default matches Linear tool density. Touch/narrow keep 44px. */
export const LINEAR_DENSITY_STYLES = `
  body.immersive-workbench {
    --desktop-titlebar-height: 32px;
    --dir-row-h: 32px;
    --dir-row-2h: 40px;
    --control-h: 32px;
    --tab-strip-h: 32px;
    font: 13px/1.5 var(--font);
  }
  /* Compact keeps the Mira metrics: 28px controls and rows; phones and coarse pointers still get 44px below. */
  html[data-density="compact"] body.immersive-workbench { --dir-row-h: 28px; --dir-row-2h: 36px; --control-h: 28px; }
  body.immersive-workbench .tab-strip { height: var(--tab-strip-h); min-height: var(--tab-strip-h); padding-block: 4px; }
  body.immersive-workbench .tab-group { height: 28px; }
  body.immersive-workbench .tab-item,
  body.immersive-workbench [data-tab-reorder-slot] { height: 26px; border-radius: 6px; }
  body.immersive-workbench .tab-item[data-pinned] { width: 28px; min-width: 28px; max-width: 28px; }
  body.immersive-workbench .tab-add-button { width: 26px; height: 26px; }
  body.immersive-workbench .immersive-plugin-stage > .desktop-work-surface:not(.plugin-stage-shell, .immersive-home) { padding: 16px clamp(14px, 3%, 28px); }
  body.immersive-workbench .immersive-plugin-stage > .plugin-stage-shell { padding: 0; overflow: hidden; }
  body.immersive-workbench .plugin-market-body { padding: 16px clamp(16px, 3%, 28px) 32px; }
  body.immersive-workbench .plugin-market-heading h1 { font-size: 24px; }
  body.immersive-workbench .mw-stage-tree { padding: 4px 12px 16px; gap: 4px; }
  body.immersive-workbench .plugin-stage-shell > .plugin-stage-list.mw-stage-tree {
    padding: 52px 24px 32px;
  }
  @media (max-width: 760px) {
    body.immersive-workbench .plugin-stage-shell > .plugin-stage-list.mw-stage-tree,
    body.immersive-workbench .plugin-stage-shell[data-expanded="true"] > .plugin-stage-list.mw-stage-tree {
      padding-top: 72px;
    }
  }
  body.immersive-workbench .plugin-stage-shell[data-expanded="true"] > .plugin-stage-list.mw-stage-tree {
    padding: 52px 8px 24px;
  }
  body.immersive-workbench .tab-pane-body > .plugin-stage-shell,
  body.immersive-workbench .tab-pane-body > .immersive-artifact-surface.plugin-stage-shell {
    overflow: hidden;
    padding: 0;
  }
  body.immersive-workbench .immersive-artifact-surface[data-expanded="true"] > .plugin-stage-workspace {
    overflow: hidden;
    height: 100%;
    min-height: 0;
  }
  body.immersive-workbench .plugin-stage-workspace > [data-artifact-detail],
  body.immersive-workbench .plugin-stage-workspace > [data-artifact-detail] .artifact-detail {
    flex: 1;
    min-height: 0;
    height: 100%;
    overflow: hidden;
  }
  body.immersive-workbench .mw-stage-item { min-height: 28px; }
  body.immersive-workbench .mw-stage-item:not(.is-open) { height: auto; overflow: visible; }
  body.immersive-workbench .mw-stage-item.is-open { margin-block: 0; height: auto; }
  body.immersive-workbench .mw-stage-entry {
    height: 28px; min-height: 28px; padding: 0 8px; overflow: visible;
    grid-template-columns: minmax(0, 1fr) minmax(7rem, 12rem) max-content max-content;
    grid-template-rows: 28px; column-gap: 12px; align-items: center; border-radius: 6px;
  }
  /* A narrow pane: the name comes first, what follows it takes only its own width. */
  @container plugin-stage (max-width: 560px) { body.immersive-workbench .mw-stage-entry { grid-template-columns: minmax(0, 1fr) max-content max-content max-content; } }
  body.immersive-workbench .mw-stage-leading { display: flex; align-items: center; gap: 8px; min-width: 0; overflow: hidden; }
  body.immersive-workbench .mw-stage-leading strong { flex: 1; min-width: 0; font-size: 13px; font-weight: var(--weight-control, 500); line-height: 18px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  body.immersive-workbench .mw-stage-item.is-open .mw-stage-entry { height: 28px; min-height: 28px; overflow: visible; }
  body.immersive-workbench .plugin-stage-detail-bar { min-height: 32px; padding: 4px 12px; gap: 8px; }
  body.immersive-workbench .plugin-stage-back { height: 26px; width: 26px; }
  body.immersive-workbench .plugin-stage-detail-bar > h1 { font-size: 13px; line-height: 1.3; }
  body.immersive-workbench .mw-reference-detail > .plugin-stage-detail-bar { min-height: 32px; }
  body.immersive-workbench .plugin-stage-detail-bar[data-stage-back-only] { min-height: 32px; height: 32px; padding: 4px 12px; }
  body.immersive-workbench .immersive-artifact-surface .artifact-detail > header:not(.plugin-stage-detail-bar) { padding: 8px 16px; }
  body.immersive-workbench :is(.form-actions, .event-form-actions) { --control-h: 32px; }
  body.immersive-workbench .form-actions > button { min-height: 32px; }
  body.immersive-workbench dialog:is([data-create-dialog], [data-frame-picker]) h2 { font-size: 15px; }
  body.immersive-workbench dialog:is([data-create-dialog], [data-frame-picker]) header button[data-dialog-close] { width: 28px; height: 28px; }
  body.immersive-workbench dialog:is([data-create-dialog], [data-frame-picker]) .dialog-body { padding: 12px 16px; }
  :is(body.project-preferences-page, .settings-stage), body.settings-page { --control-h: 32px; }
  @media (max-width: 760px), (pointer: coarse) {
    body.immersive-workbench {
      --control-h: 44px; --tab-strip-h: 44px; --desktop-titlebar-height: 44px;
      --dir-row-h: 44px; --dir-row-2h: 44px;
    }
    :is(body.project-preferences-page, .settings-stage), body.settings-page { --control-h: 44px; }
    body.immersive-workbench .tab-strip,
    body.immersive-workbench .tab-group,
    body.immersive-workbench .tab-item,
    body.immersive-workbench [data-tab-reorder-slot] { height: 44px; min-height: 44px; }
    body.immersive-workbench .tab-item[data-pinned] { width: 44px; min-width: 44px; max-width: 44px; }
    body.immersive-workbench :is(.tab-item-close, .tab-add-button) { width: 44px; height: 44px; }
    body.immersive-workbench .plugin-stage-back { width: 44px; height: 44px; min-height: 44px; }
    body.immersive-workbench .mw-stage-entry {
      height: auto; min-height: 44px;
      grid-template-columns: minmax(0, 1fr) max-content;
      grid-template-rows: auto;
    }
    body.immersive-workbench .mw-entry-source,
    body.immersive-workbench .mw-stage-entry > time { display: none; }
    body.immersive-workbench .form-actions > button { min-height: 44px; }
    body.immersive-workbench :is(.form-actions, .event-form-actions) { --control-h: 44px; }
    body.immersive-workbench dialog:is([data-create-dialog], [data-frame-picker]) header button[data-dialog-close] { width: 44px; height: 44px; }
  }
  body.immersive-workbench .tab-pane-body > .immersive-artifact-surface.plugin-stage-shell,
  body.immersive-workbench .tab-pane-body > .plugin-stage-shell {
    overflow: hidden !important;
    padding: 0 !important;
  }
  body.immersive-workbench .immersive-artifact-surface[data-expanded="true"] > .plugin-stage-workspace,
  body.immersive-workbench .immersive-artifact-surface[data-expanded="true"] > .plugin-stage-workspace > [data-artifact-detail],
  body.immersive-workbench .immersive-artifact-surface[data-expanded="true"] > .plugin-stage-workspace .artifact-detail {
    overflow: hidden !important;
    min-height: 0 !important;
    height: 100% !important;
    max-height: 100%;
    display: flex;
    flex-direction: column;
  }
`;
