/** Layout only: colours, sizes, shadows and durations are the platform's. */
export const GIT_STYLES = `
.git-page { container: plugin-stage / inline-size; position: relative; height: 100%; min-height: 0; background: var(--paper); }
.git-page [hidden] { display: none !important; }
.git-stage { height: 100%; }
.git-stage > .mw-stage-list-detail__list { padding: 0 8px; }
.git-detail { display: flex; flex-direction: column; height: 100%; min-height: 0; }

/* Which branch, and how it stands against its remote: the way it has to go is the button after that phrase. */
.git-head { flex: none; padding: 8px 4px 8px 8px; }
.git-head > div { display: flex; align-items: center; min-height: 32px; }
.git-branch { display: flex; align-items: center; gap: 8px; flex: 0 1 auto; min-width: 0; min-height: 32px; margin: 0 auto 0 -8px; padding: 0 8px; border: 0; border-radius: 8px; background: transparent; color: var(--ink); font: inherit; cursor: pointer; }
.git-branch:is(:hover:not(:disabled), [aria-expanded=true]) { background: var(--nav-hover); }
.git-branch:disabled { cursor: default; }
.git-branch:disabled > svg:last-child { display: none; }
.git-branch:focus-visible { outline: var(--focus-stroke); outline-offset: 1px; }
.git-branch > svg { flex: none; width: 14px; height: 14px; color: var(--muted); }
.git-branch > svg:last-child { width: 11px; height: 11px; }
.git-branch strong { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 15px; line-height: 20px; font-weight: var(--weight-title, 600); }
.git-head .mw-btn--icon-only { flex: none; border-color: transparent; background: transparent; box-shadow: none; color: var(--muted); }
.git-head .mw-btn--icon-only:hover { background: var(--nav-hover); color: var(--ink); }
.git-head [data-loading] > svg { display: none; }
.git-head > p { display: flex; align-items: center; gap: 8px; min-height: 28px; margin: 0; padding-right: 4px; font-size: 12px; line-height: 18px; color: var(--muted); font-variant-numeric: tabular-nums; }
.git-head > p > span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.git-head > p > .mw-btn { flex: none; }

.git-files { flex: 1 0 auto; padding-bottom: 16px; }
.git-group > h2 { display: flex; align-items: center; gap: 6px; min-height: 32px; margin: 12px 0 0; padding: 0 4px 0 8px; font-size: 12px; line-height: 20px; font-weight: var(--weight-control, 500); color: var(--muted); }
.git-group > h2 > span { font-weight: 400; color: var(--faint); font-variant-numeric: tabular-nums; }
.git-group > h2 > .mw-btn { margin-left: auto; border-color: transparent; background: transparent; box-shadow: none; color: var(--muted); font-weight: 400; }
.git-group > h2 > .mw-btn > span { color: inherit; font-weight: inherit; }
.git-group > h2 > .mw-btn:hover:not(:disabled) { background: var(--nav-hover); color: var(--ink); }
.git-group > h2 > .mw-btn.is-picked { background: var(--nav-active); color: var(--ink); font-weight: var(--weight-control, 500); }
.mw-stage-list-detail .git-row { display: grid; grid: auto / 16px minmax(0, 1fr); align-items: center; gap: 0 8px; height: auto; min-height: 32px; padding: 0 8px; border-radius: 8px; cursor: pointer; }
.git-row.is-open { background: var(--nav-active); }
.git-lead { position: relative; display: grid; place-items: center; width: 16px; height: 20px; }
.git-lead > * { grid-area: 1 / 1; }
.git-lead > b { font: 500 13px/1 var(--font-mono, ui-monospace, monospace); color: var(--faint); }
.git-lead > b[data-change="A"] { color: var(--green); }
.git-lead > b[data-change="D"] { color: var(--red); }
.git-lead > b[data-change="!"] { display: grid; place-items: center; width: 14px; height: 14px; border-radius: 50%; background: var(--amber-soft); color: var(--amber); font-size: 11px; }
.git-lead > .mw-check { margin: 0; opacity: 0; }
.git-row:is(:hover, :focus-visible):has(.mw-check) .git-lead > b, [data-picking] .git-row:has(.mw-check) .git-lead > b { opacity: 0; }
.git-row:is(:hover, :focus-visible) .git-lead > .mw-check, [data-picking] .git-lead > .mw-check { opacity: 1; }
.git-name { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.git-name strong { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; line-height: 20px; font-weight: var(--weight-control, 500); }
.git-name small { flex: 1 1 0; min-width: 24px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; color: var(--muted); }
.git-row.is-fresh { animation: git-land 1.6s var(--ease-quint) both; }
@keyframes git-land { 0%, 40% { background: var(--nav-active); } }

/* The message and the commit stay at hand however many files there are. */
.git-foot { position: sticky; bottom: 0; z-index: 3; flex: none; margin-top: auto; padding: 8px 8px 16px; background: var(--page); }
.git-foot::before { content: ""; position: absolute; inset: auto 0 100%; height: 20px; background: linear-gradient(transparent, var(--page)); pointer-events: none; }
.git-foot textarea { display: block; width: 100%; min-height: 60px; max-height: 180px; resize: none; font-size: 13px; line-height: 20px; overflow: auto; }
.git-foot-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; margin-top: 8px; }
.git-foot-actions > [data-git-commit] { margin-left: auto; flex: none; }
.git-foot small { font-size: 12px; line-height: 18px; color: var(--muted); }
.git-foot :is([data-git-commit-draft], [data-git-merge-abort]) { border-color: transparent; background: transparent; box-shadow: none; color: var(--muted); }
.git-foot :is([data-git-commit-draft], [data-git-conflicts] > [data-git-merge-abort]) { margin-left: -12px; }
.git-foot :is([data-git-commit-draft], [data-git-merge-abort]):hover:not(:disabled) { background: var(--nav-hover); color: var(--ink); }
.git-say { margin: 0 0 4px; font-size: 13px; line-height: 20px; color: var(--ink-soft); overflow-wrap: anywhere; }
.git-say:empty { display: none; }
.git-wait { display: flex; align-items: center; gap: 12px; width: 100%; min-height: 56px; padding: 8px 12px; border: 0; border-radius: var(--r-card, 12px); background: var(--paper); box-shadow: var(--lift-2, var(--lift-1)); color: var(--ink); font: inherit; text-align: left; cursor: pointer; }
.git-wait:hover { background: color-mix(in srgb, var(--ink) 2%, var(--paper)); }
.git-wait:focus-visible { outline: var(--focus-stroke); outline-offset: 1px; }
.git-wait > span { flex: 1; min-width: 0; display: grid; }
.git-wait strong { font-size: 13px; line-height: 20px; font-weight: var(--weight-control, 500); }
.git-wait small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.git-wait > svg:last-child { flex: none; width: 12px; height: 12px; color: var(--muted); }
.git-bad { display: grid; grid-template-columns: 14px minmax(0, 1fr) auto; gap: 0 8px; margin-bottom: 12px; padding: 12px 8px 12px 12px; border-radius: 10px; background: color-mix(in srgb, var(--red) 7%, transparent); }
.git-bad > .mw-state-ring { margin-top: 3px; }
.git-bad p { margin: 0; font-size: 12px; line-height: 18px; color: var(--ink-soft); overflow-wrap: anywhere; }
.git-bad strong { display: block; font-size: 13px; line-height: 20px; font-weight: var(--weight-control, 500); color: var(--red); }
.git-bad > .mw-btn--icon-only { width: 24px; min-height: 24px; border: 0; background: transparent; box-shadow: none; color: var(--muted); }
.git-set-read-write { margin-inline-start: 6px; vertical-align: baseline; }

/* The open item: one line, then its body. */
.git-path { display: flex; align-items: center; gap: 12px; flex: 1 1 12rem; min-width: 0; }
.plugin-stage-detail-bar .git-path > h1 { flex: 0 1 auto; min-width: 4em; }
.git-path > h1 > span { font-weight: 400; color: var(--muted); }
.git-path > .mw-diff-counts { display: flex; gap: 4px; flex: none; font: 11px/18px var(--font-mono, ui-monospace, monospace); }
.git-path > .mw-diff-counts > span { padding: 0 6px; border-radius: 6px; }
.git-path [data-sign="insert"] { background: color-mix(in srgb, var(--green) 12%, transparent); color: var(--green); }
.git-path [data-sign="delete"] { background: color-mix(in srgb, var(--red) 10%, transparent); color: var(--red); }
.plugin-stage-detail-bar > .git-tools { display: flex; align-items: center; gap: 4px; flex: none; margin-left: auto; }
.git-tools > .mw-btn--icon-only { border-color: transparent; background: transparent; box-shadow: none; color: var(--muted); }
.git-tools > .mw-btn--icon-only:hover { background: var(--nav-hover); color: var(--ink); }
.git-tools > :is(.mw-btn--secondary, .mw-btn--primary) { margin-left: 4px; }
.git-left { flex: none; font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; }
.git-detail[data-kind="done"] > .plugin-stage-detail-bar { min-height: 0; padding-block: 0; }
.git-body { position: relative; flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; padding: 8px 24px 48px; }
.git-body .mw-diff-rows { margin: 0; }
.git-detail[aria-busy=true] [data-git-diff] { animation: mw-busy-dim var(--dur-move) var(--ease-quint) var(--dur-move) both; }
.git-measure { width: min(100%, 760px); margin-inline: auto; }
.git-note { display: flex; align-items: center; gap: 4px 8px; flex-wrap: wrap; margin: 0 0 16px; padding: 8px 8px 8px 16px; border-radius: 10px; background: var(--amber-soft); font-size: 13px; line-height: 20px; color: var(--ink); }
.git-note > svg { flex: none; width: 14px; height: 14px; color: var(--amber); }
.git-note > span { flex: 1 1 14rem; padding-block: 4px; overflow-wrap: anywhere; }
.git-note > .mw-btn > span { flex: none; }
.git-blank { padding-top: 14vh; margin-inline: auto; max-width: 34em; text-align: center; justify-items: center; }

/* A conflict reads on as the file does; the places to settle stand up from it. */
.git-code { margin: 0; padding: 8px 0; list-style: none; font-size: 12px; line-height: 21px; }
.git-code > li:not([class]), .git-code > .git-kept { display: grid; grid-template-columns: 44px minmax(0, 1fr); }
.git-code > li > span:first-child { font-family: var(--font-mono, ui-monospace, monospace); font-variant-numeric: tabular-nums; padding-right: 12px; text-align: right; color: var(--faint); user-select: none; }
.git-code code { font: 12px/21px var(--font-mono, ui-monospace, monospace); white-space: pre-wrap; overflow-wrap: anywhere; }
.git-kept { background: color-mix(in srgb, var(--accent) 7%, transparent); }
.git-got { display: flex; align-items: center; gap: 8px; min-height: 28px; margin-top: 4px; padding-left: 44px; background: color-mix(in srgb, var(--accent) 7%, transparent); line-height: 20px; color: var(--ink-soft); }
.git-got em { font-style: normal; }
.git-got button { padding: 0 4px; border: 0; background: none; color: var(--muted); font: inherit; text-decoration: underline; text-decoration-color: var(--line-strong); text-underline-offset: 3px; cursor: pointer; }
.git-got button:hover { color: var(--ink); }
.git-fold button { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 28px; margin: 4px 0; padding: 0 12px 0 18px; border: 0; border-radius: 8px; background: var(--control-fill, var(--surface-soft)); color: var(--muted); font: inherit; line-height: 20px; cursor: pointer; }
.git-fold button:hover { background: var(--nav-hover); color: var(--ink); }
.git-fold svg { width: 12px; height: 12px; margin-right: 6px; }
.git-cf { margin: 12px 0; padding: 4px; border-radius: var(--r-card, 12px); background: var(--paper); box-shadow: var(--lift-2, var(--lift-1)); }
.git-cf.is-at { box-shadow: 0 0 0 1.5px var(--accent), var(--lift-2, var(--lift-1)); }
.git-cf > div { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px; }
.git-cf section { display: flex; flex-direction: column; min-width: 0; padding: 8px 8px 12px 12px; border-radius: 9px; background: var(--surface-soft); transition: opacity var(--dur-hover) var(--ease-quint); }
.git-cf > div:has(section > h3 > button:is(:hover, :focus-visible)) section:not(:has(> h3 > button:is(:hover, :focus-visible))) { opacity: .45; }
.git-cf h3 { display: flex; align-items: center; gap: 4px 8px; flex-wrap: wrap; margin: 0 0 8px; font-size: 12px; line-height: 20px; font-weight: var(--weight-control, 500); color: var(--ink); }
.git-cf h3 > span { min-width: 0; overflow-wrap: anywhere; }
.git-cf h3 > small { color: var(--muted); font-size: 12px; font-weight: 400; }
.git-cf h3 > .mw-btn { margin-left: auto; }
.git-cf pre { margin: 0; font: 12px/21px var(--font-mono, ui-monospace, monospace); color: var(--ink); white-space: pre-wrap; overflow-wrap: anywhere; }
.git-cf .git-none { justify-content: flex-start; margin: 0; color: var(--muted); }
.git-cf p { display: flex; justify-content: flex-end; gap: 4px; margin: 4px 4px 0; }
.git-cf p > .mw-btn--ghost { border-color: transparent; background: transparent; box-shadow: none; color: var(--ink-soft); }
.git-cf p > .mw-btn--ghost:hover { background: var(--nav-hover); color: var(--ink); }
.git-cf > .git-own { display: block; }
.git-own textarea, .git-raw { display: block; width: 100%; font: 12px/21px var(--font-mono, ui-monospace, monospace); resize: none; overflow: hidden; white-space: pre-wrap; }
.git-raw:is(textarea, :focus, :hover) { border-color: transparent; background: transparent; box-shadow: none; outline: 0; }

/* One thing done, and what usually follows it. */
.git-center { display: grid; place-items: center; min-height: 100%; }
.git-done { display: grid; justify-items: center; gap: 4px; padding-bottom: 12vh; text-align: center; animation: craft-rise var(--dur-move) var(--ease-quint) both; }
.git-done h2 { margin: 12px 0 0; font-size: 17px; line-height: 24px; font-weight: var(--weight-title, 600); }
.git-done p { margin: 0; max-width: 60ch; font-size: 13px; line-height: 20px; color: var(--muted); overflow-wrap: anywhere; }
.git-done a, .git-log a { color: var(--accent); overflow-wrap: anywhere; }
.git-done > div { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; margin-top: 16px; }

/* A pull request is written on the page it will be read as. */
.git-into { display: flex; align-items: center; gap: 8px; margin: 16px 0 12px; font-size: 13px; color: var(--ink-soft); }
.git-into > span { min-width: 0; overflow-wrap: anywhere; }
.git-into > svg { flex: none; width: 14px; height: 14px; color: var(--muted); }
.git-into .mw-select-picker, .git-into > select { width: auto; }
.git-into .mw-select-picker__trigger { width: auto; min-height: 32px; }
.git-pr textarea { display: block; width: calc(100% + 24px); margin-inline: -12px; padding: 8px 12px; resize: none; overflow: hidden; }
.git-pr textarea:is(textarea, :focus, :hover) { border-color: transparent; background: transparent; box-shadow: none; outline: 0; }
.git-pr .git-title { min-height: 0; font-size: 24px; line-height: 1.35; font-weight: var(--weight-title, 600); letter-spacing: -.02em; }
.git-pr .git-text { min-height: 160px; margin-bottom: 16px; font-size: 15px; line-height: 1.8; }

.git-log { display: grid; gap: 2px; margin-block: 0; padding: 0; list-style: none; font-size: 13px; line-height: 20px; }
.git-log > li { display: grid; grid-template-columns: 16px minmax(0, 1fr) auto auto; gap: 12px; align-items: center; min-height: 40px; padding: 6px 12px; border-radius: 8px; }
.git-log > li:hover { background: var(--nav-hover); }
.git-log strong { font-weight: var(--weight-control, 500); overflow-wrap: anywhere; }
.git-log small { display: block; font-size: 12px; line-height: 18px; color: var(--muted); overflow-wrap: anywhere; }
.git-log [data-outcome="failed"] small { color: var(--red); }
.git-log time { grid-column: 4; justify-self: end; font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
.git-log .git-keep { opacity: 0; margin-block: -4px; }
.git-log li:is(:hover, :focus-within) .git-keep { opacity: 1; }
.git-kept-as { display: flex; align-items: center; gap: 4px; font-size: 12px; color: var(--muted); white-space: nowrap; }
.git-kept-as > svg { width: 12px; height: 12px; }
[data-git-operations-more] { margin-top: 12px; }

/* Nothing changed, or no repository: one thing in the middle of the page. */
.git-stage[data-empty] > .mw-stage-list-detail__list { padding: 12px 0 32px; }
.git-stage[data-empty] :is(.git-files, .git-foot) { display: none; }
.git-stage[data-empty] > .mw-stage-list-detail__list > * { inline-size: min(100% - 32px, 680px); margin-inline: auto; }
.git-clean > .mw-empty { padding: 12vh 8px 10vh; text-align: center; justify-items: center; }
.git-stage:not([data-empty]) .git-clean :is(.git-recent, .git-log) { display: none; }
.git-stage:not([data-empty]) .git-clean > .mw-empty { padding: 32px 8px; }
.git-recent { flex: none; margin: 0; padding: 0 12px 4px; font-size: 12px; line-height: 20px; font-weight: var(--weight-control, 500); color: var(--muted); }
.git-quiet { display: grid; place-items: center; height: 100%; padding: 24px; }
.git-quiet > .mw-empty { max-width: 34em; padding-bottom: 12vh; text-align: center; justify-items: center; }
.git-quiet p:empty { display: none; }

/* Branches: one box to find one, or make one. */
.git-pop { position: absolute; z-index: 40; width: min(360px, calc(100% - 24px)); max-height: min(420px, calc(100% - 60px)); overflow: auto; padding: 8px; background: var(--popover, var(--paper)); animation: craft-drop var(--dur-move) var(--ease-quint) both; }
.git-pop > input { width: 100%; margin-bottom: 4px; }
.git-b { display: flex; align-items: center; gap: 4px; min-height: 36px; padding-right: 4px; border-radius: 8px; }
.git-b:has(button:not(:disabled)):is(:hover, :focus-within) { background: var(--nav-hover); }
.git-b > button:first-child { display: flex; align-items: center; gap: 8px; flex: 1; min-width: 0; min-height: 36px; padding: 0 8px; border: 0; background: none; color: var(--ink); font: inherit; font-size: 13px; text-align: left; cursor: pointer; }
.git-b > button:first-child:disabled { cursor: default; }
.git-b > button:first-child:focus-visible { outline: var(--focus-stroke); outline-offset: -2px; border-radius: 8px; }
.git-b i { flex: none; display: grid; place-items: center; width: 14px; }
.git-b i svg { width: 14px; height: 14px; color: var(--muted); }
.git-b > button > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.git-b > small { padding-right: 8px; font-size: 12px; color: var(--muted); }
.git-b > .mw-btn { flex: none; opacity: 0; }
.git-b:is(:hover, :focus-within, .is-new) > .mw-btn { opacity: 1; }
.git-b.is-new { margin-top: 4px; }

/* Narrow: the list is one page, the open file another. */
@container list-stage (max-width: 959px) {
  .git-stage > .mw-stage-list-detail__list { padding-inline: 8px; }
  .git-stage[data-stage-view="list"] > .mw-stage-list-detail__list { flex: 1; inline-size: auto; }
  .git-stage:not([data-empty])[data-stage-view="list"] > .mw-stage-list-detail__list > * { inline-size: min(100%, 680px); margin-inline: auto; }
  .git-stage[data-stage-view="list"] .git-row.is-open:not(:hover) { background: transparent; }
}
@container list-stage (max-width: 639px) {
  .mw-stage-list-detail .git-row { min-height: 44px; }
  .git-branch { min-height: 44px; }
  .git-head .mw-btn--icon-only { width: 44px; min-height: 44px; }
  .git-head > p { padding-bottom: 4px; }
  .git-head > p > .mw-btn, .git-group > h2 > .mw-btn { min-height: 36px; }
  .git-foot-actions > .mw-btn { min-height: 44px; }
  .git-body { padding: 4px 12px 32px; }
  .git-cf > div { grid-template-columns: minmax(0, 1fr); }
  .git-code > li:not([class]), .git-code > .git-kept { grid-template-columns: 32px minmax(0, 1fr); }
  .git-code > li > span:first-child { padding-right: 8px; }
  .git-got { padding-left: 32px; }
  .git-path > h1 > span { display: none; }
  .git-path { flex-basis: 8rem; gap: 8px; }
  .git-tools > :is([data-git-conflict-step], [data-git-copy]) { display: none; }
  .git-log .git-keep { display: none; }
  .git-log > li { padding-inline: 8px; }
}
@container plugin-stage (max-width: 639px) {
  .git-b, .git-b > button:first-child { min-height: 44px; }
  .git-b > .mw-btn { opacity: 1; }
}
`;
