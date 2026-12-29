/** Layout only: colours, sizes, shadows and durations are the platform's. */
export const GIT_STYLES = `
.plugin-stage-shell { container: plugin-stage / inline-size; }
.plugin-stage-shell [hidden] { display: none !important; }
.git-list { display: flex; flex-direction: column; height: 100%; overflow: hidden auto; }
/* The space above and below belongs to the head and the foot, so what sticks to an edge touches it. */
body.immersive-workbench .plugin-stage-shell[data-expanded="false"] > .plugin-stage-list.git-list { padding-block: 0; }
body.immersive-workbench .plugin-stage-shell[data-expanded="false"] > .plugin-stage-list.git-list > .git-chrome { margin-block: 32px 16px; }
.git-chrome .mw-btn--icon-only { border-color: transparent; background: transparent; box-shadow: none; color: var(--muted); }
.git-chrome .mw-btn--icon-only:hover { background: var(--nav-hover); color: var(--ink); }
.git-chrome [data-loading] > svg { display: none; }

/* Which branch, and how it stands against its remote. */
.git-where { flex: none; display: flex; align-items: center; gap: 8px; min-height: 36px; margin: 0; font-size: 13px; line-height: 20px; color: var(--muted); font-variant-numeric: tabular-nums; }
.git-where > span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.git-branch { display: flex; align-items: center; gap: 8px; flex: 0 1 auto; min-width: 0; min-height: 32px; margin: 0 0 0 -8px; padding: 0 8px; border: 0; border-radius: 8px; background: transparent; color: var(--ink); font: inherit; cursor: pointer; }
.git-branch:is(:hover:not(:disabled), [aria-expanded=true]) { background: var(--nav-hover); }
.git-branch:disabled { cursor: default; }
.git-branch:disabled > svg:last-child { display: none; }
.git-branch:focus-visible { outline: var(--focus-stroke); outline-offset: 1px; }
.git-branch > svg { flex: none; width: 14px; height: 14px; color: var(--muted); }
.git-branch > svg:last-child { width: 11px; height: 11px; }
.git-branch strong { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; line-height: 20px; font-weight: var(--weight-title, 600); }

.git-files { flex: 1 0 auto; padding-bottom: 16px; }
.git-group > h2 { display: flex; align-items: center; gap: 6px; min-height: 32px; margin: 16px 0 0; padding: 0; font-size: 12px; line-height: 20px; font-weight: var(--weight-control, 500); color: var(--muted); }
.git-group > h2 > span { font-weight: 400; color: var(--faint); font-variant-numeric: tabular-nums; }
.git-group > h2 > .mw-btn { margin: 0 -8px 0 auto; border-color: transparent; background: transparent; box-shadow: none; color: var(--muted); font-weight: 400; }
.git-group > h2 > .mw-btn > span { color: inherit; font-weight: inherit; }
.git-group > h2 > .mw-btn:hover:not(:disabled) { background: var(--nav-hover); color: var(--ink); }
.git-group > h2 > .mw-btn.is-picked { background: var(--nav-active); color: var(--ink); font-weight: var(--weight-control, 500); }
body.immersive-workbench .git-list .git-row { display: grid; grid: auto / 16px minmax(0, 1fr); align-items: center; gap: 0 12px; width: auto; height: auto; min-height: 40px; margin-inline: -8px; padding: 0 8px; border-radius: 8px; cursor: pointer; }
.git-lead { position: relative; display: grid; place-items: center; width: 16px; height: 20px; }
.git-lead > * { grid-area: 1 / 1; }
.git-lead > b { font: 500 13px/1 var(--font-mono, ui-monospace, monospace); color: var(--faint); }
.git-lead > b[data-change="A"] { color: var(--green); }
.git-lead > b[data-change="D"] { color: var(--red); }
.git-lead > b[data-change="!"] { display: grid; place-items: center; width: 14px; height: 14px; border-radius: 50%; background: var(--amber-soft); color: var(--amber); font-size: 11px; }
.git-lead > .mw-check { margin: 0; opacity: 0; }
.git-row:is(:hover, :focus-visible):has(.mw-check) .git-lead > [data-change], [data-picking] .git-row:has(.mw-check) .git-lead > [data-change] { opacity: 0; }
.git-row:is(:hover, :focus-visible) .git-lead > .mw-check, [data-picking] .git-lead > .mw-check { opacity: 1; }
@media (pointer: coarse) {
  body.immersive-workbench .git-list .git-row:has(.mw-check) { grid-template-columns: 60px minmax(0, 1fr); min-height: 44px; }
  .git-lead:has(.mw-check) { width: 60px; height: 44px; grid-template-columns: 44px 16px; }
  .git-foot textarea.mw-textarea { min-height: 44px; }
  .git-list .git-row .git-lead:has(.mw-check) > [data-change] { grid-column: 2; opacity: 1; }
  .git-lead > .mw-check { position: relative; opacity: 1; }
  .git-lead > .mw-check::before { content: ""; position: absolute; inset: -15px; }
}
.git-name { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.git-name strong { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; line-height: 20px; font-weight: var(--weight-control, 500); }
.git-name small { flex: 1 1 0; min-width: 24px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; color: var(--muted); }
.git-row.is-fresh { animation: git-land 1.6s var(--ease-quint) both; }
@keyframes git-land { 0%, 40% { background: var(--nav-active); } }

/* Pull requests open in their place in the list: one line, and pressed, a card with everything to deal with in it. */
.pr-group { flex: none; }
:is(.pr-row, .pr-line, .pr-file > button, .pr-at, .pr-hid button, .pr-rest):focus-visible { outline: var(--focus-stroke); outline-offset: -2px; }
:is(.pr-row, .pr-line, .pr-rest, .pr-file > button) { border: 0; border-radius: 8px; background: none; color: var(--ink); font: inherit; text-align: left; box-sizing: border-box; }
:is(.pr-row, button.pr-line, .pr-rest, .pr-file > button) { cursor: pointer; }
:is(.pr-row, button.pr-line, .pr-rest, .pr-file > button):hover { background: var(--nav-hover); }
:is(.pr-row, .pr-line, .pr-rest, .pr-file > button) > svg:last-child { flex: none; width: 12px; height: 12px; color: var(--muted); transition: transform var(--dur-hover) var(--ease-quint); }
.pr-group [aria-expanded="true"] > svg:last-child { transform: rotate(180deg); }
.pr-row { display: grid; grid-template-columns: 16px minmax(0, 1fr) auto 12px; align-items: center; gap: 0 12px; width: calc(100% + 16px); min-height: 40px; margin-inline: -8px; padding: 0 8px; }
.pr-row[data-dimmed] :is(strong, .pr-say) { color: var(--muted); }
.pr-name { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.pr-name > * { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pr-name > small { flex: 1 1 0; min-width: 3em; font-size: 12px; line-height: 18px; color: var(--muted); font-variant-numeric: tabular-nums; }
.pr-name > strong { font-size: 13px; line-height: 20px; font-weight: var(--weight-control, 500); }
.pr-say { font-size: 12px; color: var(--ink-soft); text-align: right; font-variant-numeric: tabular-nums; }
.pr-rest { display: flex; align-items: center; gap: 8px; min-height: 36px; margin-left: -8px; padding: 0 8px 0 36px; color: var(--muted); font-size: 12px; }
.pr-rest:hover { color: var(--ink); }
.pr-none { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; padding: 8px 8px 8px 16px; border-radius: 10px; background: var(--surface-soft); font-size: 13px; line-height: 20px; }
.pr-none > svg { flex: none; width: 14px; height: 14px; color: var(--muted); }
.pr-none > span { flex: 1 1 14rem; padding-block: 6px; }
.pr-group > .git-note { margin-bottom: 4px; }
.pr-open { margin: 4px -16px 12px; border-radius: var(--r-card, 12px); background: var(--paper); box-shadow: var(--lift-2, var(--lift-1)); }
.pr-open > header { position: sticky; top: 0; z-index: 4; display: flex; align-items: center; min-height: 44px; padding: 2px 8px; border-radius: var(--r-card, 12px) var(--r-card, 12px) 0 0; background: var(--paper); }
.pr-open > header > .pr-row { flex: 1; width: auto; min-width: 0; margin: 0; }
.pr-open > header strong { font-size: 15px; line-height: 22px; font-weight: var(--weight-title, 600); }
.pr-open > header > .mw-btn { flex: none; border-color: transparent; background: transparent; box-shadow: none; color: var(--muted); }
.pr-body-in { padding: 0 16px 16px 44px; }
.pr-ok { margin: 0 0 8px; font-size: 12px; line-height: 18px; color: var(--muted); }
.pr-item { border-top: 1px solid var(--line); }
.pr-line { display: flex; align-items: center; gap: 12px; width: calc(100% + 16px); min-height: 44px; margin-inline: -8px; padding: 0 8px; font-size: 13px; }
.pr-line > svg { flex: none; }
.pr-line > svg:not(.mw-state-ring, :last-child) { box-sizing: border-box; width: 16px; height: 16px; padding: 1px; color: var(--muted); }
.pr-line > strong { font-weight: var(--weight-control, 500); white-space: nowrap; }
.pr-item[data-quiet] > .pr-line > strong { font-weight: 400; color: var(--ink-soft); }
.pr-line > small { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; }
.pr-line[data-wrap] { display: grid; grid-template-columns: 16px minmax(0, 1fr); gap: 4px 12px; padding-block: 6px; }
.pr-line[data-wrap] > :is(strong, small) { grid-column: 2; white-space: normal; overflow-wrap: anywhere; }
.pr-in { padding: 0 0 16px 28px; }
.pr-flat { padding: 0 0 8px; }
.pr-hint { margin: 0 0 8px; font-size: 12px; line-height: 18px; color: var(--muted); }
.pr-acts { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; margin: 8px 0 0 -12px; }
:is(.pr-acts, .pr-deploy) > .mw-btn:not(.mw-btn--primary) { border-color: transparent; background: transparent; box-shadow: none; color: var(--muted); }
:is(.pr-acts, .pr-deploy) > .mw-btn:not(.mw-btn--primary):hover { background: var(--nav-hover); color: var(--ink); }
.pr-acts > .mw-btn--primary:first-child { margin-left: 12px; }
.pr-work > .pr-acts:has(> .mw-btn--primary) { margin-top: 8px; }
/* Someone else's Markdown, at the size of the page it is quoted in. */
.pr-rich { font-size: 13px; line-height: 1.7; overflow-wrap: anywhere; }
.pr-rich > :first-child { margin-top: 0; }
.pr-rich > :last-child { margin-bottom: 0; }
.pr-rich :is(h1, h2, h3, h4, h5, h6) { margin: 16px 0 4px; font-size: 13px; line-height: 20px; font-weight: var(--weight-title, 600); }
.pr-rich :is(p, ul, ol, blockquote, pre, table) { margin: 0 0 8px; }
.pr-rich :is(ul, ol) { padding-inline-start: 20px; }
.pr-rich blockquote { padding-inline-start: 12px; border-inline-start: 2px solid var(--line-strong); color: var(--muted); }
.pr-rich :is(code, pre) { font: 12px/20px var(--font-mono, ui-monospace, monospace); }
.pr-rich :not(pre) > code { padding: 1px 4px; border-radius: 4px; background: var(--surface-soft); }
.pr-rich pre { padding: 8px 12px; border-radius: 8px; background: var(--surface-soft); overflow-x: auto; }
.pr-rich table { display: block; width: fit-content; max-width: 100%; overflow-x: auto; border-collapse: collapse; }
.pr-rich :is(th, td) { padding: 4px 8px; border: 1px solid var(--line); text-align: start; vertical-align: top; }
.pr-rich a { color: var(--accent-strong); }
.pr-body { margin: 0 0 12px; color: var(--ink-soft); }
.pr-check + .pr-check { margin-top: 12px; }
.pr-check > header { display: flex; align-items: center; gap: 12px; min-height: 28px; font-size: 13px; }
.pr-check strong { font-weight: var(--weight-control, 500); }
:is(.pr-check > header, .pr-quiet, .pr-talk > header) time { margin-left: auto; font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
.pr-log { margin: 4px 0 0; padding: 12px 16px; border-radius: 10px; background: var(--surface-soft); color: var(--ink-soft); font: 12px/20px var(--font-mono, ui-monospace, monospace); white-space: pre-wrap; overflow-wrap: anywhere; }
.pr-log > [data-bad] { color: var(--ink); }
.pr-log b { font-weight: var(--weight-control, 500); }
.pr-check > .pr-rich { margin-top: 8px; color: var(--ink-soft); }
.pr-quiet { margin: 0; padding: 0; list-style: none; font-size: 13px; }
.pr-quiet > li { display: flex; align-items: center; gap: 12px; min-height: 32px; color: var(--ink-soft); }
.pr-quiet > li > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pr-quiet small { font-size: 12px; color: var(--muted); }
.pr-deploy { display: flex; align-items: center; gap: 12px; min-height: 36px; margin: 4px 0 0; font-size: 13px; color: var(--ink-soft); }
.pr-deploy > svg { flex: none; box-sizing: border-box; width: 16px; height: 16px; padding: 1px; color: var(--muted); }
.pr-deploy > small { flex: 1; min-width: 0; font-size: 12px; color: var(--muted); }
.pr-talk { padding: 16px 0; border-top: 1px solid var(--line); }
.pr-hint + .pr-talk { padding-top: 0; border-top: 0; }
.pr-in > .pr-talk:last-child { padding-bottom: 0; }
.pr-talk > .pr-hint { margin-block: 8px 0; }
[data-pull-diff] [data-line-side] { display: block; width: 100%; min-width: 0; min-height: 0; height: 100%; padding: 0; border: 0; border-radius: 4px; background: none; box-shadow: none; color: inherit; font: inherit; text-align: inherit; }
[data-pull-diff] [data-line-side]:is(:hover, :focus-visible) { background: var(--accent-soft); color: var(--accent-strong); }
/* The platform draws its card over this place and gives it its height. */
.pr-card { margin: 12px 0 4px; border-radius: var(--r-card, 12px); }
.pr-hang > .pr-card { max-width: 640px; }
.pr-next { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; min-height: 44px; border-top: 1px solid var(--line); }
.pr-next > .pr-ok { flex: 1 1 12rem; margin: 0; }
.pr-next :is(.mw-select-picker, select, .mw-select-picker__trigger) { width: auto; }
.pr-next > small { font-size: 12px; color: var(--muted); }
.pr-find { display: flex; align-items: flex-start; gap: 4px; padding: 10px 0; font-size: 13px; line-height: 20px; }
.pr-find > span { flex: 1; min-width: 0; overflow-wrap: anywhere; white-space: pre-wrap; }
.pr-find b { margin-right: 8px; font-size: 12px; font-weight: 400; color: var(--muted); }
.pr-find[data-moved] { flex-wrap: wrap; justify-content: flex-start; margin-top: 0; }
.pr-find[data-moved] > span { flex-basis: 100%; }
.pr-find[data-moved] > .mw-btn:first-of-type { margin-left: -12px; }
.pr-find > .mw-btn { border-color: transparent; background: transparent; box-shadow: none; color: var(--muted); }
.pr-jot { padding: 8px 0 12px; }
:is(.pr-jot, .pr-post) > textarea { display: block; width: 100%; font-size: 13px; line-height: 20px; }
.pr-post { padding: 12px 0; border-top: 1px solid var(--line); }
.pr-post > div { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; margin-top: 8px; }
.pr-talk[data-done] { color: var(--muted); }
.pr-talk > header { display: flex; align-items: center; gap: 8px; min-width: 0; font-size: 13px; line-height: 20px; }
.pr-talk > header > strong { font-weight: var(--weight-control, 500); white-space: nowrap; }
.pr-talk > header > small { font-size: 12px; color: var(--muted); white-space: nowrap; }
.pr-talk > :not(header) { margin-left: 32px; }
.pr-face { display: grid; place-items: center; flex: none; width: 24px; height: 24px; border-radius: 50%; background: var(--control-fill, var(--surface-soft)); color: var(--ink-soft); font-size: 11px; font-weight: var(--weight-control, 500); }
.pr-face[data-me] { background: var(--accent-soft); color: var(--accent-strong); }
.pr-at { min-width: 0; padding: 0 4px; border: 0; border-radius: 5px; background: none; color: var(--muted); font: 12px/20px var(--font-mono, ui-monospace, monospace); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; cursor: pointer; }
.pr-at:hover { background: var(--nav-hover); color: var(--ink); }
.pr-words { margin-top: 4px; }
.pr-code { margin-top: 8px; padding: 4px 0; border-radius: 8px; background: var(--surface-soft); overflow: hidden; }
.pr-code > div { display: grid; grid-template-columns: 40px minmax(0, 1fr); font: 12px/20px var(--font-mono, ui-monospace, monospace); }
.pr-code > div > span { padding-right: 12px; text-align: right; color: var(--faint); }
.pr-code code { font: inherit; overflow: hidden; text-overflow: ellipsis; white-space: pre; }
.pr-code > [data-kind="insert"] { background: color-mix(in srgb, var(--green) 9%, transparent); }
.pr-code > [data-kind="delete"] { background: color-mix(in srgb, var(--red) 8%, transparent); }
.pr-work { margin: 8px 0; padding: 8px 12px; border-radius: 8px; background: var(--surface-soft); }
.pr-work > p { display: flex; align-items: center; gap: 8px; margin: 0; font-size: 13px; line-height: 20px; }
.pr-work > p > span { min-width: 0; overflow-wrap: anywhere; }
.pr-work > .pr-quiet { margin: 4px 0 0; }
.pr-work > .pr-acts { margin-top: 4px; }
.pr-work > textarea { display: block; width: 100%; min-height: 0; margin-top: 8px; font-size: 13px; line-height: 20px; }
.pr-work > .pr-card { margin-top: 8px; }
.pr-hid { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; margin: 8px 0; font-size: 12px; line-height: 18px; color: var(--muted); }
.pr-hid > svg { width: 14px; height: 14px; }
.pr-hid > button { padding: 0 2px; border: 0; background: none; color: var(--ink-soft); font: inherit; text-decoration: underline; text-decoration-color: var(--line-strong); text-underline-offset: 3px; cursor: pointer; }
.pr-hid > pre { flex: 1 0 100%; margin: 4px 0 0; padding: 8px 12px; border-radius: 8px; background: var(--surface-soft); color: var(--ink-soft); font: 12px/18px var(--font-mono, ui-monospace, monospace); white-space: pre-wrap; overflow-wrap: anywhere; }
.pr-re { display: flex; gap: 8px; margin-top: 12px; font-size: 13px; line-height: 20px; }
.pr-re > div { min-width: 0; padding-top: 2px; }
.pr-re strong { font-weight: var(--weight-control, 500); }
.pr-file > button { display: flex; align-items: center; gap: 12px; width: calc(100% + 16px); min-height: 36px; margin-inline: -8px; padding: 0 8px; font-size: 13px; }
.pr-file b[data-change] { flex: none; width: 16px; text-align: center; font: 500 13px/1 var(--font-mono, ui-monospace, monospace); color: var(--faint); }
.pr-file b[data-change="A"] { color: var(--green); }
.pr-file b[data-change="D"] { color: var(--red); }
.pr-file strong { font-weight: var(--weight-control, 500); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pr-file > button > small { flex: 1; min-width: 24px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; color: var(--muted); }
.pr-file .mw-diff-counts { display: inline-flex; gap: 4px; flex: none; font: 11px/18px var(--font-mono, ui-monospace, monospace); }
.pr-file .mw-diff-counts > span { padding: 0 6px; border-radius: 6px; }
.pr-file .mw-diff-counts > [data-sign="insert"] { background: var(--hue-green-soft); color: var(--green); }
.pr-file .mw-diff-counts > [data-sign="delete"] { background: var(--red-soft); color: var(--red); }
.pr-file > [data-pull-diff] { container-type: inline-size; margin: 4px 0 12px; }
.pr-c { display: inline-flex; align-items: center; gap: 4px; flex: none; font-size: 12px; color: var(--muted); }
.pr-c > svg { width: 13px; height: 13px; }
/* A thread hangs under its line and does not scroll sideways with the code. */
.pr-file .mw-diff-rows > li.pr-hang { position: sticky; left: 0; display: block; box-sizing: border-box; width: calc(100cqi - 2px); padding: 0 16px 0 56px; background: var(--paper); font-family: var(--font); white-space: normal; }
.pr-hang > .pr-talk { padding: 12px 0; border: 0; }
.pr-commits > li > span { flex: 1; }
.pr-commits code { font: 12px/18px var(--font-mono, ui-monospace, monospace); color: var(--muted); }
.pr-commits small { display: inline-flex; align-items: center; gap: 4px; }
.pr-commits small > svg { width: 13px; height: 13px; color: var(--green); }
.pr-commits small[data-no] > svg { color: var(--amber); }
.pr-commits time { min-width: 3.5rem; margin-left: 0; text-align: right; }
/* While a pull request is open the message and the commit go back to the end of the page. */
.git-list[data-pull-open] > .git-foot { position: static; }
.git-list[data-pull-open] > .git-foot::before { content: none; }

/* The message and the commit stay at hand however many files there are. */
.git-foot { position: sticky; bottom: 0; z-index: 3; flex: none; margin-top: auto; padding: 8px 0 36px; background: var(--paper); }
.git-foot::before { content: ""; position: absolute; inset: auto 0 100%; height: 20px; background: linear-gradient(transparent, var(--paper)); pointer-events: none; }
/* In a low window it would stand over the list it belongs to: there it comes after it. */
@media (max-height: 480px) { .git-foot { position: static; } .git-foot::before { content: none; } }
.git-foot textarea { display: block; width: 100%; min-height: 40px; max-height: 180px; font-size: 13px; line-height: 20px; }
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
.git-bad { display: grid; grid-template-columns: 14px minmax(0, 1fr) auto; gap: 0 8px; margin-bottom: 12px; padding: 12px 8px 12px 12px; border-radius: 10px; background: var(--red-soft); }
.git-bad > .mw-state-ring { margin-top: 3px; }
.git-bad p { margin: 0; font-size: 12px; line-height: 18px; color: var(--ink); overflow-wrap: anywhere; }
.git-bad strong { display: block; font-size: 13px; line-height: 20px; font-weight: var(--weight-control, 500); color: var(--red); }
.git-bad > .mw-btn--icon-only { width: 24px; min-height: 24px; border: 0; background: transparent; box-shadow: none; color: var(--muted); }
/* One thing done, and what usually follows it: it never stands in the way of going on. */
.git-good { display: flex; align-items: center; gap: 12px; min-height: 56px; margin-bottom: 12px; padding: 8px 8px 8px 12px; border-radius: var(--r-card, 12px); background: var(--paper); box-shadow: var(--lift-2, var(--lift-1)); animation: craft-rise var(--dur-move) var(--ease-quint) both; }
.git-good > p { flex: 1; display: grid; min-width: 0; margin: 0; font-size: 12px; line-height: 18px; color: var(--muted); }
.git-good strong { font-size: 13px; line-height: 20px; font-weight: var(--weight-control, 500); color: var(--ink); }
.git-good > p > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.git-good a { color: var(--accent-strong); }
[data-git-good-next]:empty { display: none; }
.git-good > .mw-btn--icon-only { width: 28px; min-height: 28px; border: 0; background: transparent; box-shadow: none; color: var(--muted); }
.git-set-read-write { margin-inline-start: 6px; vertical-align: baseline; }

/* The open item has the whole page: one line, then its body. */
.git-path { display: flex; align-items: center; gap: 12px; flex: 1 1 12rem; min-width: 0; }
.plugin-stage-detail-bar .git-path > h1 { flex: 0 1 auto; min-width: 4em; }
.git-path > h1 > span { font-weight: 400; color: var(--muted); }
.git-path > .mw-diff-counts { display: flex; gap: 4px; flex: none; font: 11px/18px var(--font-mono, ui-monospace, monospace); }
.git-path > .mw-diff-counts > span { padding: 0 6px; border-radius: 6px; }
.git-path [data-sign="insert"] { background: var(--hue-green-soft); color: var(--green); }
.git-path [data-sign="delete"] { background: var(--red-soft); color: var(--red); }
.plugin-stage-detail-bar > .git-tools { display: flex; align-items: center; gap: 4px; flex: none; margin-left: auto; }
.git-tools > .mw-btn--icon-only { border-color: transparent; background: transparent; box-shadow: none; color: var(--muted); }
.git-tools > .mw-btn--icon-only:hover { background: var(--nav-hover); color: var(--ink); }
.git-tools > :is(.mw-btn--secondary, .mw-btn--primary) { margin-left: 4px; }
.git-pager { display: flex; align-items: center; flex: none; color: var(--muted); }
.git-pager .mw-btn--icon-only { width: 26px; min-height: 26px; border-color: transparent; background: transparent; box-shadow: none; color: var(--muted); }
.git-pager > [data-git-position] { min-height: 26px; padding: 0 6px; border: 0; border-radius: 6px; background: none; color: var(--ink-soft); font: inherit; font-size: 12px; font-variant-numeric: tabular-nums; cursor: pointer; }
.git-pager > button:hover { background: var(--nav-hover) !important; color: var(--ink); }
.git-hop h2 { margin: 8px 0 2px; padding: 0 8px; font-size: 12px; line-height: 20px; font-weight: var(--weight-control, 500); color: var(--muted); }
.git-hop h2:first-child { margin-top: 0; }
.git-hop > button { display: grid; grid-template-columns: 16px auto minmax(0, 1fr); align-items: baseline; gap: 8px; width: 100%; min-height: 32px; padding: 6px 8px; border: 0; border-radius: 8px; background: none; color: var(--ink); font: inherit; font-size: 13px; text-align: left; cursor: pointer; }
.git-hop > [data-git-hop-more] { display: block; padding-left: 32px; color: var(--muted); }
.git-hop > button:is(:hover, [aria-current]) { background: var(--nav-hover); }
.git-hop b { font: 500 13px/1 var(--font-mono, ui-monospace, monospace); text-align: center; color: var(--faint); }
.git-hop strong { font-weight: var(--weight-control, 500); }
.git-hop small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; color: var(--muted); }
.git-left { flex: none; font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; }
.git-body { position: relative; flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; padding: 8px 24px 48px; }
.git-body .mw-diff-rows { margin: 0; }
.git-item[aria-busy=true] [data-git-diff] { animation: mw-busy-dim var(--dur-move) var(--ease-quint) var(--dur-move) both; }
.git-measure { width: min(100%, 760px); margin-inline: clamp(0px, var(--mw-page-center, 50% + 24px) - 24px - 380px, 100% - 760px) auto; }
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
.git-own textarea, .git-raw { display: block; width: 100%; font: 12px/21px var(--font-mono, ui-monospace, monospace); max-height: none; overflow: hidden; white-space: pre-wrap; }
.git-raw:is(textarea, :focus, :hover) { border-color: transparent; background: transparent; box-shadow: none; outline: 0; }

/* A pull request is written on the page it will be read as. */
.git-into { display: flex; align-items: center; gap: 8px; margin: 16px 0 12px; font-size: 13px; color: var(--ink-soft); }
.git-into > span { min-width: 0; overflow-wrap: anywhere; }
.git-into > svg { flex: none; width: 14px; height: 14px; color: var(--muted); }
.git-into .mw-select-picker, .git-into > select { width: auto; }
.git-into .mw-select-picker__trigger { width: auto; min-height: 32px; }
.git-pr textarea { display: block; width: calc(100% + 24px); margin-inline: -12px; padding: 8px 12px; max-height: none; overflow: hidden; }
.git-pr textarea:is(textarea, :focus, :hover) { border-color: transparent; background: transparent; box-shadow: none; outline: 0; }
.git-pr .git-title { min-height: 0; font-size: 24px; line-height: 1.35; font-weight: var(--weight-title, 600); letter-spacing: -.02em; }
.git-pr .git-text { min-height: 160px; margin-bottom: 16px; font-size: 15px; line-height: 1.8; }

.git-log a { color: var(--accent-strong); overflow-wrap: anywhere; }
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
.git-list[data-empty] [data-git-composer] { display: none; }
.git-list:not([data-empty]) .git-clean :is(.git-recent, .git-log) { display: none; }
.git-clean > .mw-empty { width: auto; max-width: none; padding: 10vh 8px 8vh; text-align: center; justify-items: center; }
.git-recent { flex: none; margin: 0; padding: 0 0 4px; font-size: 12px; line-height: 20px; font-weight: var(--weight-control, 500); color: var(--muted); }
.git-clean .git-log { margin-inline: -8px; }
.git-clean .git-log > li { padding-inline: 8px; }
.git-quiet { display: grid; place-items: center; height: 100%; padding-block: 24px; padding-inline: var(--mw-page-insets, 24px); }
.git-quiet > .mw-empty { max-width: 34em; padding-bottom: 12vh; text-align: center; justify-items: center; }
.git-quiet p:empty { display: none; }

/* Branches: one box to find one, or make one. */
.git-pop { --git-pop-top: 52px; position: absolute; z-index: 40; top: var(--git-pop-top); width: min(360px, calc(100% - 24px)); max-height: min(420px, calc(100% - var(--git-pop-top) - 8px)); overflow: auto; padding: 8px; background: var(--popover, var(--paper)); animation: craft-drop var(--dur-move) var(--ease-quint) both; }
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

/* How this project's commits are signed, over the page it is changed from. */
.git-signing { width: min(460px, calc(100% - 16px)); max-height: min(680px, calc(100% - var(--git-pop-top) - 8px)); padding: 12px 16px 8px; }
.git-signing > header { display: flex; align-items: center; gap: 8px; }
.git-signing > header > h2 { margin: 0; font-size: 13px; line-height: 20px; font-weight: var(--weight-title, 600); }
.git-signing > header > small { flex: 1; font-size: 12px; color: var(--muted); }
.git-signing > header > .mw-btn { width: 28px; min-height: 28px; margin-right: -6px; border-color: transparent; background: transparent; box-shadow: none; color: var(--muted); }
.git-signing .mw-setting-row:last-of-type { border-bottom: 0; }
.git-signing .mw-setting-row__copy { flex-basis: 160px; }
.git-signing .mw-select-picker { max-width: 200px; }
.git-signing .mw-setting-row__control > .mw-select-picker > .mw-select-picker__trigger { width: 100%; }
.git-signing .mw-select-picker__trigger > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.git-seal { display: flex; align-items: center; gap: 6px; margin-top: 4px; font-size: 12px; color: var(--ink-soft); }
.git-seal > svg { flex: none; width: 14px; height: 14px; color: var(--green); }
.git-seal[data-no] > svg { color: var(--amber); }
.git-identity { display: grid; gap: 4px; width: 200px; }
.git-identity > .mw-btn { justify-self: end; }
.git-signing[data-inline] { position: static; width: auto; margin: 0 0 12px; padding: 12px 16px 0; border: 1px solid var(--line); box-shadow: none; animation: none; }
[data-git-signing-place] > .mw-btn { margin: 0 0 8px; }

/* Narrow. */
@container plugin-stage (max-width: 639px) {
  /* The page's own edge is a few pixels here: nothing reaches past it, or bringing a field into view would shift the page sideways. */
  body.immersive-workbench .git-list .git-row { min-height: 44px; margin-inline: 0; padding-inline: 4px; }
  .git-clean .git-log { margin-inline: 0; }
  .git-branch { min-height: 44px; margin-inline-start: 0; padding-inline-start: 0; }
  .git-chrome .mw-btn--icon-only { width: var(--compact-h); min-height: var(--compact-h); }
  .git-group > h2 > .mw-btn { min-height: var(--compact-h); margin-right: 0; padding-inline: 4px; }
  .pr-row { grid-template-columns: 16px minmax(0, 1fr) 12px; width: 100%; min-height: 44px; margin-inline: 0; padding: 8px 4px; }
  .pr-row > .pr-say { grid-column: 2; grid-row: 2; text-align: left; }
  .pr-row > svg:last-child { grid-column: 3; grid-row: 1; }
  .pr-open { margin-inline: 0; }
  .pr-body-in { padding-inline: 12px; }
  .pr-in { padding-left: 0; }
  :is(.pr-line, .pr-file > button) { width: 100%; min-height: 44px; margin-inline: 0; padding-inline: 0; }
  .pr-rest { min-height: 44px; margin-left: 0; padding-left: 32px; }
  .pr-talk > :not(header) { margin-left: 0; }
  .pr-talk > header { flex-wrap: wrap; }
  :is(.pr-acts, .pr-deploy, .pr-hid, .pr-none) > :is(.mw-btn, button) { min-height: var(--compact-h); }
  .pr-file .mw-diff-rows > li.pr-hang { padding-inline: 8px; }
  .pr-commits small > span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .pr-at { min-height: 44px; }
  .git-foot textarea { font-size: 16px; }
  .git-foot-actions > .mw-btn { min-height: var(--compact-h); }
  .git-body { padding: 4px 12px 32px; }
  .git-cf > div { grid-template-columns: minmax(0, 1fr); }
  .git-code > li:not([class]), .git-code > .git-kept { grid-template-columns: 32px minmax(0, 1fr); }
  .git-code > li > span:first-child { padding-right: 8px; }
  .git-got { padding-left: 32px; }
  .git-path > h1 > span { display: none; }
  .git-path { flex-basis: 8rem; gap: 8px; }
  .git-tools > :is(.git-mode, [data-git-conflict-step], [data-git-copy]) { display: none; }
  .git-pager .mw-btn--icon-only { width: var(--compact-h); min-height: var(--compact-h); }
  .git-pager > [data-git-position] { min-height: var(--compact-h); }
  .git-log .git-keep { display: none; }
  .git-log > li { padding-inline: 8px; }
  .git-b, .git-b > button:first-child, .git-hop > button { min-height: var(--compact-h); }
  .git-b > .mw-btn { opacity: 1; }
}
@container plugin-stage (max-width: 479px) {
  .git-path > .mw-diff-counts { display: none; }
  .git-item[data-kind="conflict"] > .plugin-stage-detail-bar { flex-wrap: wrap; row-gap: 4px; }
  .git-item[data-kind="conflict"] .git-tools { flex: 1 0 100%; justify-content: flex-end; }
}
`;
