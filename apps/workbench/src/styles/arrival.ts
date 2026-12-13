
/**
 * Arrival: the three screens a person passes through on the way in — the project chooser, the opening and Welcome
 * questions, and the new-project journey — drawn in one frame (specs/archive/project-arrival-flow). The titlebar, the stage and
 * the bottom bar never move; a screen changes what is inside them. Controls and parts are the `mw-*` components; this
 * sheet only lays them out. Tokens only: gradients are the new person's opening and the Welcome questions (the
 * onboarding's ambient light) and the goal card's warm light.
 */
export const ARRIVAL_STYLES = String.raw`
  :root { --arrival-titlebar-h: 44px; }
  html:has(> body.arrival-page), body.arrival-page { height: 100dvh; max-height: 100dvh; overflow: hidden; overscroll-behavior: none; background: var(--desk); }
  body.arrival-page { margin: 0; caret-color: var(--ink); color: var(--ink); }
  body.arrival-page ::selection { background: color-mix(in srgb, var(--accent) 22%, transparent); color: var(--ink); }
  .icon-sprite { position: absolute; width: 0; height: 0; overflow: hidden; pointer-events: none; }
  .arrival { position: relative; height: 100dvh; display: grid; grid-template-rows: var(--arrival-titlebar-h) minmax(0, 1fr) minmax(var(--dock-min, 76px), auto); background: var(--desk); color: var(--ink); }
  :where(.arrival) :is(h1, h2, p) { margin: 0; }
  :where(.arrival) :is(ol, ul) { margin: 0; padding: 0; list-style: none; }
  .arrival :focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset, 1px); }
  /* A heading focused by the program (a new screen) is not a control; it shows no ring. */
  .arrival [tabindex="-1"]:focus-visible { outline: none; }
  .arrival-titlebar { grid-row: 1; position: relative; display: flex; align-items: center; gap: 14px; min-width: 0; padding: 0 12px 0 20px; }
  html[data-native-desktop="true"] .arrival-titlebar { padding-left: var(--desktop-window-safe-inline-start, 88px); }
  .arrival-stage { grid-row: 2; position: relative; min-width: 0; min-height: 0; overflow: hidden; }
  .arrival .arrival-bar { grid-row: 3; }
  /* Side surfaces use the stage's grid area, so a wrapping bar never covers their controls. */
  body.arrival-page .arrival :is(.side-panel, .side-panel-divider) { position: absolute; grid-row: 2 / 3; top: 0; bottom: 0; }
  @media (max-width: 760px) {
    body.arrival-page .arrival .side-panel { top: auto; bottom: 8px; max-height: calc(100% - 8px); }
  }
  .stage-split { height: 100%; display: grid; grid-template-columns: var(--side-w, 320px) minmax(0, 1fr); padding-right: var(--sheet-inset, 14px); }
  .stage-single { height: 100%; padding: 0 var(--sheet-inset, 14px); }
  .stage-single > .stage-sheet { height: 100%; }
  .stage-side { min-width: 0; min-height: 0; overflow: hidden; }
  .stage-sheet { position: relative; min-width: 0; min-height: 0; overflow: auto; border-radius: var(--r-sheet, 14px); background: var(--paper); box-shadow: var(--sheet-shadow); }
  /* A sheet or pane that scrolls takes the keyboard's focus when it has nothing to focus inside; its ring sits inside, where the stage's edge cannot cut it. */
  body.arrival-page :is(.stage-sheet, .stage-side)[tabindex="0"]:focus-visible { outline-offset: -2px; }

  /* Titlebar */
  .arrival-brand { display: inline-flex; align-items: center; gap: 8px; color: var(--ink); }
  .arrival-brand > svg { width: 20px; height: 20px; stroke-width: 1.6; }
  .arrival-spacer { flex: 1; min-width: 0; }
  /* Only the chooser shows the caption. */
  .arrival:not([data-screen="chooser"]) .arrival-titlebar .mw-caption { opacity: 0; visibility: hidden; pointer-events: none; }
  .arrival[data-screen="chooser"] .arrival-titlebar .mw-caption { transition-delay: 0s; }
  .arrival-tools { display: flex; align-items: center; gap: 2px; min-width: 0; }
  /* One row with the right side's tabs at its end (07-S1): the strip is a flex row of its own. The tools have words, so they
     keep a compact group's 4px (DESIGN「Peers are one height, one line, one gap」); 2px is only for icon buttons. */
  .arrival-global { display: inline-flex; align-items: center; gap: 4px; min-width: 0; }
  .arrival-tools .mw-btn { color: var(--ink-soft); }
  .arrival-tools .mw-btn:hover:not(:disabled) { color: var(--ink); }
  .arrival[data-screen="opening"] .arrival-tools { visibility: hidden; }
  /* The way on arrives a moment after the name has been typed (any key or click ends the typing at once, and a still page has it already). */
  .arrival[data-screen="opening"] .arrival-bar .bar-end { opacity: 0; visibility: hidden; transform: translateY(8px); }
  .arrival[data-screen="opening"]:has(.opening.is-ready) .arrival-bar .bar-end { opacity: 1; visibility: visible; transform: none; transition: opacity var(--dur-arrive, 420ms) var(--ease-quint), transform var(--dur-arrive, 420ms) var(--ease-quint); }
  .arrival[data-screen="welcome"] .arrival-global { display: none; }
  .arrival-theme { display: none; }
  .arrival[data-screen="welcome"] .arrival-theme { display: inline-flex; }

  /* ───────── The bar: the same .workbench-bar, three blocks whose contents change ───────── */
  .arrival-bar .bar-start { grid-column: 1; gap: 8px; }
  .arrival-bar .bar-center { grid-column: 2; }
  .arrival-bar .bar-end { grid-column: 3; gap: 8px; }
  .arrival-bar :is(.bar-start, .bar-center, .bar-end):empty { visibility: hidden; }
  /* Only the chooser's bar has the Assistant to keep room for. The journey's centre is a status: it gives way to the way back and the buttons (a longer language, a narrower window), and the steps go first. */
  @media (min-width: 601px) {
    html body.immersive-workbench.arrival-page .arrival-bar:not([data-bar="chooser"]) { grid-template-columns: auto minmax(0, 1fr) auto; }
  }
  .arrival-bar .mw-btn--lg { min-height: 38px; padding-inline: 16px; border-radius: var(--r-control, 8px); }
  .arrival-bar .mw-btn--ghost.arrival-back { padding-inline: 12px 14px; color: var(--ink-soft); }
  .arrival-bar .mw-btn--ghost.arrival-back:hover:not(:disabled) { color: var(--ink); }
  .arrival-bar .bar-end .mw-btn--lg[hidden] { display: none; }
  /* A link that cannot go (nothing matches the search) looks and acts like a disabled button. */
  .arrival-bar .mw-btn[aria-disabled="true"] { opacity: .42; cursor: not-allowed; pointer-events: none; }
  /* The chooser's left block: the workspace switcher. Its kind, storage words and icon are the account client's. */
  .mw-workspace-switcher { display: flex; align-items: center; gap: 10px; min-width: 0; max-width: 264px; min-height: 40px; padding: 4px 10px 4px 6px; border: 1px solid transparent; border-radius: var(--r-row, 10px); background: transparent; color: var(--ink); font: inherit; text-align: start; cursor: pointer; }
  .mw-workspace-switcher:hover { background: var(--control-fill); border-color: var(--control-border); }
  .mw-workspace-switcher:focus-visible { outline: var(--focus-stroke); outline-offset: 1px; }
  .mw-workspace-switcher__icon { display: grid; place-items: center; flex: none; width: 28px; height: 28px; border-radius: 8px; background: var(--rail); color: var(--ink-soft); box-shadow: 0 0 0 1px var(--line); }
  .mw-workspace-switcher__icon svg { width: 16px; height: 16px; stroke-width: 1.7; }
  .mw-workspace-switcher__copy { display: flex; flex-direction: column; min-width: 0; line-height: 1.25; }
  .mw-workspace-switcher__copy strong { font-size: 12.5px; font-weight: var(--weight-title, 600); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .mw-workspace-switcher__copy small { font-size: 11.5px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .mw-workspace-switcher__caret { display: inline-flex; flex: none; color: var(--muted); }
  .mw-workspace-switcher__caret svg { width: 14px; height: 14px; }
  /* Narrow windows keep the name and the way in; the storage line and the caret step aside before the Assistant is squeezed. */
  @media (max-width: 760px) {
    .mw-workspace-switcher { max-width: 196px; }
    .mw-workspace-switcher__copy small { display: none; }
  }
  @media (max-width: 560px) { .mw-workspace-switcher__caret { display: none; } }
  /* The chooser's bar shares the stage's left column: switcher edges on the directory's search box, the Assistant's left edge on the sheet's. */
  @media (min-width: 901px) {
    html body.immersive-workbench.arrival-page .arrival[data-screen="chooser"] .arrival-bar[data-bar="chooser"] {
      padding: 0 var(--sheet-inset, 14px) 0 14px;
      column-gap: 8px;
      grid-template-columns: calc(var(--side-w) - 14px - 8px) minmax(0, 1fr) auto;
    }
    /* One surface, not the Dock's tray around another box: the switcher is the bar's own control here. */
    html body.immersive-workbench.arrival-page .arrival[data-screen="chooser"] .arrival-bar[data-bar="chooser"] .bar-start {
      justify-self: stretch; width: 100%; min-width: 0; padding: 0; border-radius: 0; background: transparent; box-shadow: none;
    }
    html body.immersive-workbench.arrival-page .arrival[data-screen="chooser"] .arrival-bar[data-bar="chooser"] .mw-workspace-switcher {
      width: 100%; max-width: none; justify-content: space-between; padding: 6px 10px; background: var(--paper); border: 1px solid var(--control-border);
    }
    html body.immersive-workbench.arrival-page .arrival[data-screen="chooser"] .arrival-bar[data-bar="chooser"] .mw-workspace-switcher:hover { background: var(--control-fill); }
  }

  /* ───────── Chooser: the directory on the desk, the brief on the sheet ───────── */
  .arrival[data-screen="chooser"] { --side-w: clamp(296px, 24vw, 344px); }
  .chooser-list { display: flex; flex-direction: column; gap: 12px; padding: 4px 8px 6px 14px; }
  .chooser-head { padding: 2px 8px 0; }
  /* What was missed while Molis Work was not running (resident-runtime-design §4): above the directory, each with 现在做 and 跳过. */
  .chooser-list > .runtime-panel[hidden] { display: none; }
  .runtime-rows { display: grid; gap: 2px; margin-top: 8px; }
  .runtime-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; column-gap: 8px; padding-inline: 0; }
  .runtime-row .mw-dir-row__copy small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .runtime-row__actions { display: flex; gap: 6px; }
  .runtime-row .runtime-failed { grid-column: 1 / -1; color: var(--red); font-size: 11px; }
  .chooser-greeting { display: grid; gap: 2px; }
  .chooser-greeting strong { font-size: 15px; font-weight: var(--weight-title, 600); letter-spacing: -.02em; color: var(--ink); }
  .chooser-greeting span { font-size: 12px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .chooser-search { min-height: 36px; background: var(--paper); box-shadow: 0 0 0 1px var(--control-border); }
  .chooser-search:hover { background: var(--paper); box-shadow: 0 0 0 1px var(--control-input); }
  .chooser-search:focus-within { box-shadow: none; }
  /* The group carries the focus ring; the field inside it adds none of its own (a second halo around the text). */
  body.arrival-page .chooser-search .mw-input:focus-visible { box-shadow: none; border-color: transparent; outline: none; }
  .chooser-search svg { width: 16px; height: 16px; }
  .chooser-search__key { flex: none; display: inline-flex; }
  .chooser-search__key .mw-kbd { min-height: 18px; padding: 0 6px; font-size: 11px; line-height: 18px; border-radius: 4px; border: 0; background: var(--control-fill); }
  .chooser-personal-search { width: 100%; justify-content: flex-start; margin-top: -4px; }
  /* Projects scroll in their own section; the daily workspace stays pinned below the list. */
  .chooser-dir { flex: 1; min-height: 0; overflow: hidden; display: flex; flex-direction: column; margin: 0 -8px; padding: 0 8px; }
  .chooser-dir__projects { flex: 1; min-height: 0; overflow: auto; display: flex; flex-direction: column; gap: 1px; padding-bottom: 8px; }
  .chooser-dir__daily { flex: none; padding: 8px 0 4px; border-top: 1px solid var(--line); }
  .chooser-dir__daily:has(> .mw-dir-row[hidden]) { display: none; }
  .chooser-dir__projects > [data-slot="directory-heading"] { padding: 10px 8px 4px; }
  /* A project section with nothing in it still names itself and offers the way to start one. */
  .chooser-dir__projects > .chooser-section { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .chooser-section .mw-dir__heading { padding: 0; }
  .chooser-section__new { display: inline-flex; align-items: center; gap: 3px; color: var(--muted); font-size: 12px; line-height: 16px; text-decoration: none; }
  .chooser-section__new:hover { color: var(--ink); }
  .chooser-section__new svg { width: 14px; height: 14px; }
  .chooser-empty-slot { margin: 2px 0 0; padding: 18px 12px; border: 1px dashed var(--control-border); border-radius: var(--r-row, 10px); color: var(--muted); font-size: 12px; text-align: center; }
  .chooser-empty-slot[hidden] { display: none; }
  .chooser-dir .mw-dir-row--meta { height: auto; min-height: 40px; padding-block: 6px; border-radius: var(--r-row, 10px); }
  .chooser-none { padding: 20px 8px; color: var(--muted); font-size: 13px; }
  .chooser-none[hidden] { display: none; }
  .chooser-detail { padding: 0; }
  .chooser-error { padding: 24px 8px 8px; justify-items: start; text-align: left; }
  .chooser-error > p { margin: 0 0 14px; }
  .brief-none { align-self: center; min-height: 100%; justify-content: center; }
  .brief-none .mw-empty { max-width: 30em; margin: 0 auto; text-align: left; justify-items: start; }
  .brief-none__actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 16px; }
  /* A button named for what the person typed gives way with an ellipsis rather than run past the sheet. */
  .brief-none__actions .mw-btn { min-width: 0; max-width: 100%; }
  .brief-none__actions .mw-btn [data-slot="button-label"] { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .mw-brief--loading .mw-brief__focus { margin-top: 36px; }
  .mw-brief--error .mw-empty { margin: 36px 0 0; justify-items: start; text-align: left; }

  /* ───────── Opening: the first screen a new person sees ───────── */
  .opening,.welcome{--ob-warm:color-mix(in srgb,var(--accent) 26%,transparent);--ob-cool:color-mix(in srgb,var(--ink) 9%,transparent);--ob-glow:radial-gradient(ellipse 65% 74% at 0% 4%,var(--ob-warm),transparent 100%),radial-gradient(ellipse 65% 78% at 100% 100%,var(--ob-cool),transparent 100%)}
  .opening{isolation:isolate;overflow:hidden;display:grid;align-items:end;padding:clamp(32px,5vw,72px)}
  .opening-glow,.welcome::before{position:absolute;inset:0;z-index:-1;pointer-events:none;background:var(--ob-glow)}
  .welcome::before{content:""}
  html[data-resolved-theme="dark"] .opening-glow{opacity:.5}
  html[data-resolved-theme="dark"] .welcome::before{opacity:.5}
  .opening-copy { display: grid; gap: clamp(20px, 3vh, 36px); }
  .opening-caption .mw-caption { font-size: 30px; letter-spacing: -.03em; margin: 0; padding: 0; }
  .ob-greeting-wordmark { font-size: 0; line-height: 0; }
  .ob-greeting-wordmark .mw-wordmark { font-size: 200px; font-weight: var(--weight-control, 500); letter-spacing: -.05em; line-height: .86; }
  @media (max-width: 1280px) { .ob-greeting-wordmark .mw-wordmark { font-size: 160px; } }
  @media (max-width: 1024px) { .ob-greeting-wordmark .mw-wordmark { font-size: 128px; } }
  @media (max-width: 760px) { .ob-greeting-wordmark .mw-wordmark { font-size: 96px; } .opening-caption .mw-caption { display: inline-grid; font-size: 20px; } }
  @media (max-width: 480px) { .ob-greeting-wordmark .mw-wordmark { font-size: 68px; } }
  /* The name is about 4.8 times as wide as its size; these steps keep it inside the opening's side room down to the narrowest phone. */
  @media (max-width: 400px) { .ob-greeting-wordmark .mw-wordmark { font-size: 56px; } }
  @media (max-width: 340px) { .ob-greeting-wordmark .mw-wordmark { font-size: 48px; } }
  .ob-greeting-wordmark .mw-wordmark__caret { height: .035em; width: .2em; bottom: .06em; left: calc(100% + .04em); background: currentColor; }

  /* ───────── Welcome: one question at a time ───────── */
  .welcome{isolation:isolate;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);align-items:stretch}
  .welcome-q { align-self: center; padding: 0 clamp(32px, 7vw, 120px); }
  .welcome-q h1 { font-size: 30px; font-weight: var(--weight-title, 600); letter-spacing: -.035em; line-height: 1.25; outline: none; }
  .welcome-q > p, .ob-q > p { margin-top: 12px; max-width: 40ch; color: var(--muted); font-size: 13px; line-height: 1.8; }
  .welcome-options { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 24px; }
  .welcome-label { margin-top: 28px; color: var(--muted); font-size: 12px; font-weight: var(--weight-control, 500); }
  .welcome-label + .welcome-options { margin-top: 12px; }
  .welcome-scene { display: grid; place-items: center; min-width: 0; }
  .ob-greeting { text-align: center; }
  .ob-greeting strong { display: block; font-size: 72px; font-weight: var(--weight-control, 500); letter-spacing: -.035em; line-height: 1.3; }
  .ob-greeting strong:lang(zh) { font-size: 66px; }
  .ob-greeting span { display: block; margin-top: 16px; color: var(--muted); font-size: 12px; letter-spacing: .03em; }
  .ob-mini { width: min(340px, 100%); padding: 12px 12px 0; border-radius: 14px; background: var(--desk); box-shadow: var(--lift-1); }
  .ob-mini-surface { padding: 16px 16px 4px; border-radius: 10px; background: var(--paper); box-shadow: var(--sheet-shadow); }
  .ob-mini-title { display: block; width: 74px; height: 7px; margin-bottom: 12px; border-radius: 4px; background: var(--ink); opacity: .72; }
  .ob-mini-row { display: flex; align-items: center; gap: 12px; padding: 12px 0; border-bottom: 1px solid var(--line); }
  html[data-density="compact"] .ob-mini-row { padding: 8px 0; }
  .ob-mini-row:last-child { border-bottom: 0; }
  .ob-mini-row i { display: grid; place-items: center; width: 24px; height: 24px; border-radius: 6px; background: var(--rail); color: var(--ink-soft); }
  .ob-mini-row i svg { width: 12px; height: 12px; }
  .ob-mini-row span { flex: 1; display: grid; gap: 4px; }
  .ob-mini-row b { display: block; height: 6px; border-radius: 3px; background: var(--ink); opacity: .5; }
  .ob-mini-row s { display: block; height: 4px; border-radius: 2px; background: var(--line-strong); }
  .ob-mini-bar { display: flex; align-items: center; gap: 8px; height: 44px; }
  .ob-mini-dock { display: flex; gap: 4px; }
  .ob-mini-dock i { width: 14px; height: 14px; border-radius: 4px; background: var(--line-strong); }
  .ob-mini-dock i.is-on { background: var(--paper); box-shadow: var(--lift-1); }
  .ob-mini-composer { flex: 1; display: flex; align-items: center; gap: 6px; height: 22px; padding: 0 8px; border-radius: 8px; background: var(--paper); box-shadow: var(--lift-1); }
  .ob-mini-composer i { width: 6px; height: 6px; border-radius: 50%; background: var(--line-strong); }
  .ob-mini-composer em { flex: 1; height: 4px; border-radius: 2px; background: var(--line); }
  .ob-mini-avatar { width: 16px; height: 16px; border-radius: 50%; background: var(--accent); }

  /* ───────── New project: every step is a Welcome step ───────── */
  .welcome.onboard { grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr); }
  .ob-left { align-self: stretch; min-height: 0; overflow: auto; display: flex; flex-direction: column; justify-content: safe center; gap: 16px; padding-block: 48px; }
  .ob-left > .ob-q + * { margin-top: 8px; }
  .onboard .welcome-scene { min-height: 0; padding: 48px clamp(24px, 5vw, 72px) 48px 0; }
  .ob-right { width: min(600px, 100%); max-height: 100%; overflow: auto; padding: 20px 24px 24px; border-radius: var(--r-card, 12px); background: var(--paper); box-shadow: var(--lift-1); }
  .ob-right.is-empty { display: grid; justify-items: center; gap: 16px; background: none; box-shadow: none; }
  .scene-sheet { display: grid; padding: clamp(28px, 6vh, 80px) clamp(22px, 5vw, 80px); }
  .scene-columns { width: min(100%, 1080px); margin: auto; display: grid; grid-template-columns: minmax(0, .75fr) minmax(0, 1.35fr); gap: clamp(28px, 5vw, 80px); align-items: start; }
  .scene-columns h1 { font-size: 30px; font-weight: var(--weight-title); line-height: 1.18; letter-spacing: -.03em; }
  .scene-columns header p { color: var(--muted); line-height: 1.6; margin-block: 10px; overflow-wrap: anywhere; }
  .scene-review { min-width: 0; overflow-wrap: anywhere; }
  .scene-review h2 { font-size: 20px; margin: 0 0 12px; }
  .scene-review dl { margin: 12px 0; display: grid; grid-template-columns: minmax(85px, .6fr) minmax(0, 1.4fr); gap: 8px 18px; padding-block: 14px; border-block: 1px solid var(--line); }
  .scene-review dt { color: var(--muted); }
  .scene-review dd { margin: 0; white-space: pre-wrap; }
  .scene-review :is(summary, label) { cursor: pointer; padding-block: 7px; }
  .scene-review label { display: flex; align-items: center; gap: 8px; font-size: inherit; }
  .scene-review :is(textarea, select, input.mw-input) { width: 100%; max-width: 100%; }
  .scene-review [data-scene-aside] { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 16px; }
  .scene-review [data-scene-aside] :is(p, h2, details) { flex-basis: 100%; margin: 0; }
  .scene-review ul { list-style: none; padding: 0; }
  @media (max-width: 720px) {
    .scene-columns { grid-template-columns: minmax(0, 1fr); gap: 22px; }
    .scene-sheet { display: block; }
  }
  .ob-scene-note { color: var(--muted); font-size: 12px; text-align: center; }
  .ob-stage-head { display: flex; align-items: baseline; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin-bottom: 8px; }
  .ob-stage-head h2 { font-size: 15px; font-weight: var(--weight-title, 600); letter-spacing: -.02em; }
  .ob-stage-head span { color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
  .ob-stage-head b { color: var(--ink); font-weight: var(--weight-title, 600); font-size: 15px; }
  .ob-label { color: var(--muted); font-size: 12px; font-weight: var(--weight-control, 500); }
  .ob-error { display: flex; align-items: center; gap: 8px; color: var(--red); font-size: 12px; }
  .ob-error[hidden] { display: none; }
  .ob-error svg { width: 14px; height: 14px; flex: none; }
  .ob-quiet { color: var(--muted); font-size: 13px; }
  .ob-sources { display: flex; flex-direction: column; max-width: 480px; padding: 4px; border-radius: var(--r-card, 12px); background: var(--paper); box-shadow: var(--lift-1); }
  /* Files dragged over the sources (BLIND-16): the list says it takes them. */
  .ob-sources[data-dropping] { outline: 2px dashed var(--accent); outline-offset: 2px; }
  .ob-source + .ob-source { border-top: 1px solid var(--line); }
  .ob-source .mw-dir-row--meta { grid-template-columns: 32px minmax(0, 1fr) auto; align-items: center; column-gap: 12px; height: auto; min-height: 56px; padding: 8px 10px; border-radius: var(--r-row, 10px); }
  .ob-source .mw-dir-row__icon { width: 32px; height: 32px; margin: 0; border-radius: var(--r-control, 8px); background: var(--rail); color: var(--ink-soft); }
  /* A source is a choice with its explanation, like an option card: its words stay under its name. */
  .ob-source .mw-dir-row--meta .mw-dir-row__copy { grid-template-columns: minmax(0, 1fr); grid-template-rows: 18px 16px; grid-auto-flow: row; align-items: center; row-gap: 1px; }
  .ob-source .mw-dir-row--meta .mw-dir-row__headline { display: grid; }
  .ob-source__act { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; pointer-events: none; }
  .ob-source__act svg { width: 14px; height: 14px; }
  .ob-source .mw-dir-row:hover .ob-source__act.mw-btn { background: var(--nav-press); }
  .ob-source__act.is-added { min-height: 28px; padding: 0 10px; border-radius: 999px; background: var(--green-soft); color: var(--green); font-size: 12px; font-weight: var(--weight-control, 500); }
  .ob-source__act.is-quiet { color: var(--faint); font-size: 12px; }
  .ob-source .is-unavailable { cursor: default; }
  .ob-source .is-unavailable :is(.mw-dir-row__icon, .mw-dir-row__copy) { opacity: .55; }
  .ob-source__cfg { display: grid; grid-template-columns: minmax(0, 1fr); gap: 14px; padding: 6px 12px 18px 32px; }
  .ob-notes { display: grid; gap: 4px; max-width: 480px; }
  .ob-cfg-block { display: grid; gap: 8px; }
  .ob-cfg-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .ob-source__cfg .ob-cfg-actions > .mw-btn { white-space: normal; text-align: start; overflow-wrap: anywhere; }
  .ob-picks{display:grid;grid-template-columns:1fr;gap:8px}
  .ob-place{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px;align-items:center}
  .ob-place__actions{display:flex;gap:4px}
  .ob-place .mw-choice__label{display:grid;min-width:0;white-space:normal}
  .ob-place .mw-choice__label small{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--muted);font-size:12px;font-weight:400}
  .ob-place .mw-choice[aria-pressed="true"] small{color:inherit}
  .ob-source__cfg .mw-choice { width: 100%; justify-content: space-between; }
  .ob-model { display: grid; grid-template-columns: 16px minmax(0, 1fr) auto; align-items: center; gap: 12px; padding: 12px 12px 12px 16px; border-radius: var(--r-card, 12px); background: var(--paper); box-shadow: 0 0 0 1px var(--line); }
  .ob-model__text { min-width: 0; display: grid; }
  .ob-model__text strong { font-size: 13px; font-weight: var(--weight-control, 500); line-height: 18px; }
  .ob-model__text small { font-size: 12px; line-height: 16px; color: var(--muted); }
  .ob-left .mw-collapsible { font-size: 13px; }
  .ob-left .mw-collapsible p { color: var(--muted); font-size: 12px; line-height: 1.7; }
  .ob-phases { display: flex; flex-direction: column; gap: 4px; }
  .ob-phase { display: grid; grid-template-columns: 28px minmax(0, 1fr); align-items: center; gap: 12px; padding: 8px 10px; border-radius: var(--r-row, 10px); }
  .ob-phase.is-progress { background: var(--nav-active); }
  .ob-phase__mark { display: grid; place-items: center; width: 28px; height: 28px; color: var(--faint); }
  .ob-phase__mark svg { width: 18px; height: 18px; }
  .ob-phase.is-done .ob-phase__mark { color: var(--green); }
  .ob-phase.is-progress .ob-phase__mark { color: var(--accent); }
  .ob-phase__text { display: grid; }
  .ob-phase__text strong { font-size: 13px; font-weight: var(--weight-control, 500); line-height: 18px; }
  .ob-phase.is-idle .ob-phase__text strong { color: var(--muted); font-weight: var(--weight-body, 400); }
  :is(.ob-phase__text, .ob-upload) small { font-size: 12px; line-height: 16px; color: var(--muted); }
  .ob-phase__text .mw-progress { margin-top: 6px; }
  :is(.ob-right, .ob-phase, .ob-upload) .mw-progress > span { background: var(--accent); }
  .ob-name, .ob-upload { display: grid; gap: 6px; }
  .ob-name__input.mw-input { min-height: 44px; padding: 0 2px; border: 0; border-radius: 0; border-bottom: 1.5px solid var(--line-strong); background: transparent; font-size: 20px; font-weight: var(--weight-title, 600); letter-spacing: -.02em; box-shadow: none; }
  .ob-name__input.mw-input:focus, .ob-name__input.mw-input:focus-visible { border-color: var(--accent); box-shadow: none; outline: none; background: transparent; }
  .ob-name__input::placeholder { color: var(--faint); font-weight: var(--weight-body, 400); }
  .ob-preview { margin: -20px -24px 8px; }
  .ob-preview .mw-brief { width: min(100%, 860px); padding-top: 32px; padding-bottom: 8px; }
  .ob-preview .mw-brief__cols { grid-template-columns: minmax(0, 1fr); margin-top: 24px; }
  .ob-resume { display: flex; align-items: center; gap: 8px; margin: -4px 0 0; padding: 8px 12px; border-radius: var(--r-row, 10px); background: var(--accent-soft); color: var(--ink-soft); font-size: 12px; }
  .ob-resume svg { width: 14px; height: 14px; color: var(--accent); flex: none; }
  .ob-resume span { flex: 1; }
  .ob-notice { display: flex; align-items: center; gap: 8px; padding: 8px 12px; border-radius: var(--r-row, 10px); background: var(--surface-soft); color: var(--ink-soft); font-size: 12px; }
  .ob-notice svg { width: 14px; height: 14px; flex: none; }
  .ob-notice span { flex: 1; }
  .ob-update-list { display: grid; gap: 12px; margin-top: 8px; }
  .ob-update-list li { display: grid; gap: 2px; }
  .ob-update-list strong { font-size: 13px; font-weight: var(--weight-control, 500); }
  .ob-update-list span { color: var(--muted); font-size: 12px; line-height: 1.7; }
  .cx-citation { display: inline; padding: 0 2px; border: 0; background: none; color: var(--accent); font: inherit; cursor: pointer; }
  .ob-error-page { padding: 48px clamp(24px, 6vw, 96px); max-width: 640px; }
  .ob-error-page h1 { font-size: 24px; font-weight: var(--weight-title, 600); line-height: 1.3; letter-spacing: -.02em; outline: none; }
  .ob-error-page > p { margin-top: 8px; color: var(--muted); font-size: 13px; line-height: 1.7; }
  .ob-error-page .mw-empty { margin: 0; padding: 0; justify-items: start; text-align: left; }
  .cx-error { margin: 0; color: var(--red); font-size: 12px; line-height: 1.6; }
  .cx-error:empty { display: none; }
  .cx-actions { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
  .cx-summary { font-size: 13px; line-height: 1.9; overflow-wrap: anywhere; }
  .cx-summary p { margin: 0 0 12px; white-space: pre-wrap; }
  .cx-summary h3 { margin: 18px 0 6px; font-size: 15px; font-weight: var(--weight-title, 600); }
  .cx-summary-editor { min-height: 200px; resize: vertical; line-height: 1.85; }
  .cx-sources { display: grid; gap: 2px; }
  .cx-reference { display: block; width: 100%; padding: 8px 0; border: 0; border-bottom: 1px solid var(--line); background: transparent; color: var(--ink); font: inherit; font-size: 12px; text-align: left; overflow-wrap: anywhere; cursor: pointer; transition: color var(--dur-hover, 130ms) var(--ease-quint); }
  .cx-reference:hover { color: var(--accent); }
  .cx-reference span { display: block; color: var(--accent); font-size: 11px; font-weight: var(--weight-control, 500); }
  .cx-source-meta { color: var(--muted); font-size: 12px; }
  .cx-issues { margin-top: 8px; }
  .cx-draft { align-items: start; grid-template-columns: minmax(0, 1fr) auto; padding-block: 8px; }
  .cx-draft .mw-file-row__label { align-items: flex-start; }
  .cx-draft .mw-check { margin-top: 2px; }
  .cx-draft-copy { display: grid; gap: 2px; min-width: 0; }
  .cx-draft .mw-file-row__name { white-space: normal; overflow: visible; }
  .cx-draft-meta, .cx-draft-evidence { color: var(--muted); font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }
  .cx-draft-evidence { color: var(--faint); }
  .ob-name > .ob-label + .mw-input { margin: 0; }
  .cx-dialog { width: min(560px, calc(100vw - 48px)); max-height: min(calc(100dvh - 96px), 720px); padding: 20px 24px; border: 0; border-radius: var(--r-dialog, 16px); background: var(--paper); color: var(--ink); box-shadow: var(--lift-3); }
  .cx-dialog::backdrop { background: var(--scrim); }
  .cx-source-body { max-height: 320px; overflow: auto; white-space: pre-wrap; font-size: 13px; line-height: 1.7; }
  /* Materials verification (33-2 B) & scope/model delta card (33-2 A): shared .mw-mr-* primitives come from MATERIALS_RECOVERY_PARTS_STYLES. */
  .ob-mr { display: grid; gap: 10px; margin-top: 12px; min-width: 0; }
  .ob-mr-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; min-width: 0; }
  .ob-mr-bar .mw-toggle-group { flex-wrap: wrap; max-width: 100%; }
  .ob-mr-box { display: grid; min-width: 0; min-height: 0; }
  .ob-mr-list { min-width: 0; min-height: 0; max-height: min(360px, 48vh); overflow: auto; overscroll-behavior: contain; border-radius: var(--r-card, 12px); background: var(--paper); box-shadow: inset 0 0 0 1px var(--line); padding: 4px 10px 6px; }
  .ob-mr-list .mw-file-row { grid-template-columns: minmax(0, 1fr) auto auto; min-height: 34px; box-sizing: border-box; }
  .ob-mr-list .mw-file-row__size { max-width: 11em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ob-mr-list .mw-file-row.is-issue { background: color-mix(in srgb, var(--amber) 8%, transparent); border-bottom-left-radius: 0; border-bottom-right-radius: 0; }
  .ob-stale { display: grid; gap: 6px; margin-top: 12px; padding: 12px 14px; border-radius: var(--r-card, 12px); background: var(--surface-soft); box-shadow: inset 0 0 0 1px var(--line); opacity: .68; }
  .ob-stale__head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; font-size: 12px; color: var(--muted); }
  .ob-stale__head > strong { color: var(--ink-soft); font-weight: var(--weight-control, 500); }
  .ob-stale > p { font-size: 12px; line-height: 1.6; color: var(--muted); overflow-wrap: anywhere; }
  .ob-more-row { list-style: none; padding: 6px 0 2px; display: flex; justify-content: center; }

  /* ───────── The hand-off between screens: a quiet stage while the next one is made ───────── */
  @media (max-width: 980px) {
    .welcome { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto auto; align-content: center; }
    .welcome-scene { display: none; }
    /* The step's card goes under the question; the sheet scrolls as one. */
    .welcome.onboard { display: block; overflow: auto; }
    .welcome.onboard .ob-left { overflow: visible; padding-block: 32px 20px; }
    .onboard .welcome-scene { display: block; justify-items: stretch; padding: 0 clamp(32px, 7vw, 120px) 32px; }
    .ob-right { width: auto; max-height: none; }
    .arrival-tools .mw-btn [data-slot="button-label"] { display: none; }
    /* Without their words the tools are icon buttons, which pack at 2px (and a 320 phone needs the room). */
    .arrival-global { gap: 2px; }
  }
  @media (max-width: 760px) {
    .stage-split { padding-right: 0; }
    .stage-sheet { border-radius: var(--r-sheet, 14px) var(--r-sheet, 14px) 0 0; }
    .stage-single { padding: 0; }
    .mw-caption { display: none; }
  }
  @media (max-width: 560px) {
    .ob-mr-list .mw-file-kind, .ob-mr-list .mw-file-row__size { display: none; }
    .ob-mr-list .mw-file-row { grid-template-columns: minmax(0, 1fr) auto; column-gap: 6px; }
  }
  /* Narrow and tall (a phone upright): the directory stacks over the sheet and is capped, so the sheet keeps most of the stage; the directory keeps room for two rows and its footnote steps aside.
     Narrow and short (a phone on its side): the two columns stay, each scrolling on its own. */
  @media (max-width: 560px), (max-width: 760px) and (min-height: 521px) {
    .stage-split { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr); }
    .stage-split > .stage-side { max-height: 36vh; overflow: auto; }
    .chooser-dir { min-height: 104px; }
    .chooser-personal-search { min-height: 44px; }
  }
  @media (max-width: 900px) {
    /* Narrow windows, including landscape phones: keep the assistant above the actions instead of squeezing three columns. */
    html body.immersive-workbench.arrival-page .arrival { grid-template-rows: var(--arrival-titlebar-h) minmax(0, 1fr) auto; }
    html body.immersive-workbench.arrival-page .arrival > .arrival-bar { grid-row: 3; }
    .mw-bar-context__text, .mw-btn__key { display: none; }
    /* The three blocks never share a cell: the status on its own row, the way back and the actions below it (the actions wrap rather than run under it). */
    html body.immersive-workbench.arrival-page .arrival-bar { grid-template-columns: auto minmax(0, 1fr); grid-template-rows: auto auto; gap: 4px 8px; padding-block: 8px max(8px, env(safe-area-inset-bottom)); }
    html body.immersive-workbench.arrival-page .arrival-bar .bar-center { grid-column: 1 / -1; grid-row: 1; }
    html body.immersive-workbench.arrival-page .arrival-bar .bar-start { grid-column: 1; grid-row: 2; }
    html body.immersive-workbench.arrival-page .arrival-bar .bar-end { grid-column: 2; grid-row: 2; justify-self: stretch; flex-wrap: wrap; justify-content: flex-end; }
    /* The switcher gives way first: its name truncates rather than run under the primary action. */
    .arrival-bar .bar-start, .arrival-bar .bar-end { min-width: 0; }
    .mw-workspace-switcher { max-width: 100%; }
    .arrival-bar .bar-end .mw-btn { min-width: 0; }
    .arrival-bar .bar-end .mw-btn [data-slot="button-label"] { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .arrival-bar .mw-steps { display: none; }
    .arrival-bar .bar-end .mw-btn--secondary:has(svg) [data-slot="button-label"] { display: none; }
    .arrival-bar .bar-end .mw-btn--secondary:has(svg) { min-width: 38px; padding-inline: 0; }
    .arrival-bar .arrival-back [data-slot="button-label"] { display: none; }
    .arrival-bar .arrival-back:not(:has(svg)) [data-slot="button-label"] { display: inline; }
    .mw-bar-status__text small { display: none; }
  }
  /* A short window wider than a phone (one on its side): the chooser's composer grows to rows, so it shares one row with the
     project and the actions, level with its foot, instead of taking a row of its own that leaves the directory no room. */
  @media (min-width: 601px) and (max-width: 900px) and (max-height: 560px) {
    html body.immersive-workbench.arrival-page .arrival-bar[data-bar="chooser"] { grid-template-columns: auto minmax(0, 1fr) auto; grid-template-rows: auto; align-items: end; }
    html body.immersive-workbench.arrival-page .arrival-bar[data-bar="chooser"] .bar-start { grid-column: 1; grid-row: 1; }
    html body.immersive-workbench.arrival-page .arrival-bar[data-bar="chooser"] .bar-center { grid-column: 2; grid-row: 1; }
    html body.immersive-workbench.arrival-page .arrival-bar[data-bar="chooser"] .bar-end { grid-column: 3; grid-row: 1; flex-wrap: nowrap; }
  }
  @media (max-width: 600px) {
    .arrival-titlebar { padding-left: 14px; }
    /* The right side's 44px glyphs share the row with the brand (07-S1): the brand keeps its mark, the name gives way. */
    .arrival:not([data-screen="welcome"]) .arrival-brand > .mw-wordmark { display: none; }
    .welcome-q, .onboard .welcome-scene { padding-inline: 28px; }
    .ob-model { grid-template-columns: 16px minmax(0, 1fr); } .ob-model > .mw-btn { grid-column: 2; justify-self: start; }
    .welcome-q h1 { font-size: 24px; }
  }
  @media (prefers-reduced-motion: reduce) {
    .arrival *, .arrival *::before, .arrival *::after { animation-duration: .01ms; animation-iteration-count: 1; transition-duration: .01ms; }
  }
  .ob-model-form { display: grid; gap: 14px; margin-top: 16px; }
  .ob-model-form .mw-input { width: 100%; }
  /* Keep the brand glyph and give phone-width controls the wordmark’s room. */
  @media(max-width:420px){.arrival-brand .mw-wordmark{display:none}}
`;
