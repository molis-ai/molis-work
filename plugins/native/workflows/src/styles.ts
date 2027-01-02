/** The approved specimen's page (docs/design/whole-product, 124-3): one sentence a step, what it did right under it, nothing on a second page. */
const W = '[data-workflows="workbench"]';
export const WORKFLOWS_STYLES = `
  ${W} {
    --wf-turn: var(--dur-hover, 130ms) var(--ease-quint); --wf-come: var(--dur-move, 250ms) var(--ease-quint);
    & .wf-low { color: var(--muted); }
    & .wf-warn { margin: 6px 0 0; color: var(--red); font-size: 13px; line-height: 1.6; }

    /* The list */
    & .wf-rows { display: grid; gap: 2px; }
    & .wf-row { display: flex; align-items: center; gap: 12px; width: 100%; min-height: 36px; padding: 4px 12px; border: 0; border-radius: var(--radius-item, 8px); background: transparent; color: var(--ink); font: inherit; font-size: 13px; text-align: left; cursor: pointer; transition: background-color var(--wf-turn); }
    & .wf-row:hover { background: var(--nav-hover); }
    & .wf-row.is-selected { background: var(--nav-active); }
    & .wf-row__title { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    & .wf-row__note { flex: none; max-width: 55%; overflow: hidden; text-overflow: ellipsis; color: var(--muted); font-size: 12px; white-space: nowrap; font-variant-numeric: tabular-nums; }
    & .wf-row__note[data-you] { color: var(--tone-attention, var(--amber)); }
    &[data-expanded="true"] .wf-list .wf-row { flex-wrap: wrap; gap: 0 12px; }

    /* The page: the column of the list and of the message box */
    & .wf-space { overflow: auto; container-type: inline-size; }
    & .wf-yes { flex: none; margin-inline: var(--mw-page-insets, max(24px, 50% - 340px)); }
    & .wf-list .wf-yes { margin-inline: 0; }
    & .wf-page { --wf-axis: 24px; --wf-gap: 14px; --wf-title-line: 32px; --wf-offset: calc((var(--compact-h) - var(--wf-axis)) / 2); box-sizing: border-box; padding-block: 32px 96px; padding-inline: var(--mw-page-insets, max(24px, 50% - 340px)); }
    & .wf-head { display: grid; grid-template-columns: var(--wf-axis) minmax(0, 1fr) auto; align-items: start; column-gap: var(--wf-gap); }
    & .wf-head > [data-wf="list"] { justify-self: center; }
    & .wf-head > :is([data-wf="list"], .wf-head__go) { margin-top: max(0px, (var(--wf-title-line) - var(--compact-h)) / 2); }
    & .wf-title { min-width: 0; margin: 0; padding-block: max(0px, (var(--compact-h) - var(--wf-title-line)) / 2); outline: none; color: var(--ink); font-size: 24px; font-weight: var(--weight-title, 600); line-height: var(--wf-title-line); overflow-wrap: anywhere; }
    & .wf-title[contenteditable] { padding-bottom: max(3px, (var(--compact-h) - var(--wf-title-line)) / 2); border-bottom: 1px solid var(--line); }
    & .wf-title[contenteditable]:focus { border-color: var(--control-ring); }
    & .wf-providers { display: none; }
    & .wf-title:empty::before { content: attr(data-placeholder); color: var(--faint); }
    & .wf-head__go { display: flex; }
    & .wf-lead { margin: 6px 0 0; font-size: 15px; line-height: 1.7; }
    & .wf-past { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 10px; margin-top: 12px; padding: 8px 8px 8px 14px; border-radius: var(--r-card, 11px); background: var(--control-fill); font-size: 13px; }
    & .wf-past > :last-child { margin-left: auto; }

    /* Steps */
    & .wf-steps { list-style: none; margin: 20px 0 0; padding: 0; }
    & .wf-step { position: relative; display: grid; grid-template-columns: var(--wf-axis) minmax(0, 1fr); column-gap: var(--wf-gap); padding-bottom: 23px; }
    & .wf-step > .wf-node { margin-top: var(--wf-offset); }
    & .wf-step:not(:last-child)::before { content: ""; position: absolute; left: calc((var(--wf-axis) - 1px) / 2); top: calc(var(--wf-offset) + var(--wf-axis) + 3px); bottom: calc(3px - var(--wf-offset)); width: 1px; background: var(--line); }
    & .wf-node { display: grid; place-items: center; width: var(--wf-axis); height: var(--wf-axis); border-radius: 50%; background: var(--control-fill); color: var(--ink-soft); font-size: 12px; font-weight: 600; font-variant-numeric: tabular-nums; transition: background-color var(--wf-turn), color var(--wf-turn); }
    & .wf-node svg { width: 16px; height: 16px; }
    & .wf-node[data-mark="done"] { background: none; color: var(--green); }
    & .wf-node[data-mark="you"] { background: none; }
    & .wf-node[data-mark="you"]::before { content: ""; width: 9px; height: 9px; border-radius: 50%; background: var(--tone-attention, var(--amber)); }
    & .wf-node[data-mark="running"] { position: relative; background: none; color: var(--accent-strong); }
    & .wf-node[data-mark="running"]::after { content: ""; position: absolute; inset: 0; border: 1.6px solid color-mix(in srgb, var(--accent) 20%, transparent); border-top-color: var(--accent); border-radius: 50%; animation: wf-turning 0.9s linear infinite; }
    & .wf-step[data-lit] > .wf-node { background: var(--accent-soft); color: var(--accent-strong); }
    & .wf-step[data-skipped] :is(.wf-node, .wf-say, .wf-ask) { opacity: 0.7; }
    & .wf-body { min-width: 0; }
    & .wf-say { color: var(--ink); font-size: 15.5px; line-height: 28px; line-break: strict; overflow-wrap: anywhere; }
    & :is(.wf-word, .wf-title, .wf-ask):focus-visible { outline: var(--focus-stroke, 1px solid var(--ink)); outline-offset: 2px; border-radius: 3px; }
    & .wf-word { display: inline-block; max-width: calc(100% - 4px); overflow-wrap: anywhere; white-space: normal; margin: 0 2px; padding: 0; border: 0; text-decoration: underline 1px var(--line-strong); text-underline-offset: 5px; text-decoration-skip-ink: none; background: none; color: inherit; font: inherit; font-weight: 600; line-height: 1.35; text-align: left; cursor: pointer; transition: color var(--wf-turn); }
    & .wf-word:hover, & .wf-word[data-open] { color: var(--accent-strong); text-decoration-color: currentColor; }
    & .wf-word:focus-visible { outline: var(--focus-stroke, 1px solid var(--ink)); outline-offset: 2px; border-radius: 3px; }
    & .wf-word[data-empty] { text-decoration-style: dashed; color: var(--muted); }
    & .wf-word > svg { display: inline-block; width: 14px; height: 14px; margin-right: 4px; vertical-align: -2px; color: var(--muted); }
    & .wf-more { opacity: 0; }
    & .wf-more > svg { margin: 0; }
    /* Of a step inside another, only the inner one shows what can be done with it. */
    & .wf-step:is(:hover, :focus-within):not(:has(.wf-step:is(:hover, :focus-within))) .wf-more { opacity: 1; }
    & .wf-num { display: inline-grid; place-items: center; min-width: 16px; height: 16px; margin-right: 4px; padding: 0 3px; border-radius: 8px; background: var(--control-fill); font-size: 11px; font-weight: 650; vertical-align: 1.5px; font-variant-numeric: tabular-nums; white-space: nowrap; }
    & .wf-steps[data-locked] .wf-word { text-decoration: none; pointer-events: none; }
    & .wf-steps[data-locked] .wf-more { display: none; }
    & .wf-ask { margin-top: 8px; padding: 9px 13px; border-radius: var(--radius-item, 8px); outline: none; background: var(--control-fill); color: var(--ink); font-size: 14.5px; line-height: 1.75; white-space: pre-wrap; overflow-wrap: anywhere; }
    & .wf-ask:focus { box-shadow: inset 0 0 0 1px var(--control-ring); }
    & .wf-ask:empty::before { content: attr(data-placeholder); color: var(--faint); }
    & .wf-steps[data-locked] .wf-ask { margin-top: 5px; padding: 0; background: none; color: var(--muted); font-size: 13px; }

    /* The ways on from a judge step, each with its own steps inside the step */
    & .wf-paths { margin-top: 10px; padding-left: 16px; border-left: 1px solid var(--line); }
    & .wf-path { padding: 9px 0; }
    & .wf-path + .wf-path { border-top: 1px solid var(--line); }
    & .wf-path > .wf-steps { margin-top: 8px; }
    & .wf-path > .wf-steps > .wf-step { padding-bottom: 16px; }
    & .wf-path > .wf-steps > .wf-step:last-child { padding-bottom: 4px; }
    & .wf-path .wf-step { grid-template-columns: minmax(var(--wf-axis), max-content) minmax(0, 1fr); }
    & .wf-path .wf-node { width: auto; min-width: var(--wf-axis); padding: 0 3px; border-radius: 12px; font-size: 11px; }
    & .wf-path[data-aside] { opacity: 0.7; }
    & .wf-path[data-aside] .wf-step[data-skipped] :is(.wf-node, .wf-say, .wf-ask) { opacity: 1; }
    & .wf-split { display: inline-flex; align-items: center; gap: 6px; min-height: 28px; margin-top: 4px; padding: 0; border: 0; background: none; color: var(--muted); font: inherit; font-size: 13px; cursor: pointer; transition: color var(--wf-turn); }
    & .wf-split:hover, & .wf-split[data-open] { color: var(--ink); }
    & .wf-split:focus-visible { outline: var(--focus-stroke, 1px solid var(--ink)); outline-offset: 2px; border-radius: 4px; }
    & .wf-split > svg { flex: none; width: 13px; height: 13px; }

    /* What is done for each thing: a line for each, opened to see its own steps */
    & .wf-items { list-style: none; margin: 8px 0 0; padding: 0; }
    & .wf-item + .wf-item { border-top: 1px solid var(--line); }
    & .wf-item__row { display: grid; grid-template-columns: 24px minmax(0, 1fr) auto; align-items: center; column-gap: 10px; width: 100%; min-height: 40px; padding: 4px 0; border: 0; background: none; color: var(--ink); font: inherit; font-size: 14px; text-align: left; cursor: pointer; }
    & .wf-item__row:hover .wf-item__title { text-decoration: underline; text-decoration-color: var(--line-strong); text-underline-offset: 4px; }
    & .wf-item__row:focus-visible { outline: var(--focus-stroke, 1px solid var(--ink)); outline-offset: 2px; border-radius: 4px; }
    & .wf-item__title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    & .wf-item__title > small { margin-left: 10px; color: var(--muted); font-size: 12px; }
    /* Opened, the same words stand whole under it. */
    & .wf-item__row[aria-expanded="true"] .wf-item__title > small { display: none; }
    & .wf-item__state { color: var(--muted); font-size: 12px; white-space: nowrap; }
    & .wf-item__state[data-you] { color: var(--tone-attention-ink, var(--ink)); font-weight: 600; }
    & .wf-steps .wf-item__row > .wf-node { opacity: 1; }
    & .wf-item__row > .wf-node:not([data-mark]) { background: none; }
    & .wf-item__row > .wf-node:not([data-mark])::before { content: ""; width: 7px; height: 7px; border: 1.5px solid var(--line-strong); border-radius: 50%; }
    & .wf-item__inside { padding: 0 0 14px 34px; }
    & .wf-item__inside > .wf-steps { margin-top: 6px; }
    & .wf-item__inside .wf-step { padding-bottom: 14px; }

    /* When it starts: the first line, and what is under it */
    & .wf-step--start .wf-say > .wf-word:first-child { margin-left: 0; }
    & .wf-step--start > .wf-node { background: none; color: var(--muted); }
    & .wf-auto { display: flex; align-items: center; flex-wrap: wrap; gap: 2px 13px; min-height: var(--compact-h); margin-top: 6px; font-size: 13px; line-height: 1.6; }
    & .wf-auto .mw-check-row { color: var(--ink); font-size: 13px; }
    & .wf-choice { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 12px; min-height: 40px; font-size: 14px; }
    & .wf-choice > .wf-low { font-size: 13px; }
    & .wf-choice > .mw-toggle-group { margin-left: auto; }
    & .wf-asking { margin-top: 10px; }
    & .wf-diff { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 3px 12px; margin: 8px 0 0; font-size: 13px; line-height: 1.7; }
    & .wf-diff > dt { color: var(--muted); }
    & .wf-diff > dd { margin: 0; overflow-wrap: anywhere; }
    & .wf-diff del { color: var(--muted); }
    & .wf-card > .wf-quiet { margin: 10px 0 0; font-size: 12px; }

    /* What a step did */
    & :is(.wf-note, .wf-box, .wf-card, .wf-problem, .wf-fold) { animation: wf-come var(--wf-come); }
    & .wf-note { display: flex; align-items: center; flex-wrap: wrap; gap: 2px 8px; margin-top: 4px; color: var(--muted); font-size: 13px; line-height: 1.7; }
    & .wf-note > svg { flex: none; width: 14px; height: 14px; color: var(--green); }
    & .wf-link { color: var(--ink-soft); text-decoration-color: var(--line-strong); text-underline-offset: 3px; }
    & .wf-problem { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 10px; margin-top: 8px; font-size: 13px; line-height: 1.6; }
    & .wf-problem > span { flex: 1 1 220px; color: var(--ink); }
    & .wf-box { margin-top: 8px; padding: 4px 16px; border-radius: 12px; background: var(--control-fill); font-size: 15px; }
    & .wf-line { display: flex; align-items: center; gap: 12px; min-height: 36px; }
    & .wf-line + .wf-line { border-top: 1px solid var(--line); }
    & .wf-line > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-variant-numeric: tabular-nums; }
    & .wf-line > span:last-child:not(:first-child) { margin-left: auto; }
    & :is(.wf-text, .wf-unsure) { padding: 12px 16px 14px; line-height: 1.75; }
    & .wf-text p { margin: 3px 0 0; white-space: pre-wrap; overflow-wrap: anywhere; }
    & .wf-unsure p { margin: 4px 0 0; color: var(--muted); font-size: 13px; line-height: 1.7; }
    & .wf-writing > span { display: inline-block; width: 2px; height: 1.1em; background: var(--accent); vertical-align: -2px; animation: wf-blink 1s steps(2) infinite; }
    & .wf-fold { display: flex; min-height: var(--compact-h); align-items: center; gap: 6px; max-width: 100%; margin-top: 6px; padding: 0; border: 0; background: none; color: var(--muted); font: inherit; font-size: 13px; text-align: left; cursor: pointer; }
    & .wf-fold:hover { color: var(--ink); }
    & .wf-fold > svg { flex: none; width: 13px; height: 13px; }
    & .wf-fold > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

    /* What waits for the person */
    & .wf-card { margin-top: 10px; padding: 18px 20px 16px; border: 1px solid var(--line); border-radius: var(--r-card, 14px); background: var(--paper); box-shadow: var(--lift-1); }
    & .wf-card > strong { font-size: 15px; font-weight: 600; }
    & .wf-review { margin-top: 10px; }
    /* One writing surface. Leave time and batch decisions in their own cards. */
    & .wf-review > textarea { display: block; width: 100%; box-sizing: border-box; min-height: 86px; max-height: 60vh; padding: 11px 14px; border-color: transparent; background-color: var(--control-fill); box-shadow: none; font-size: 16px; line-height: 1.78; }
    & .wf-review > textarea:focus { border-color: var(--control-ring); }
    & .wf-review .wf-go { margin-top: 10px; }
    & .wf-review .mw-btn--link { min-height: var(--compact-h); padding-inline: 8px; color: var(--ink-soft); }
    & .wf-nomodel { display: grid; justify-items: start; gap: 12px; margin-top: 10px; font-size: 15px; line-height: 1.6; }
    & .wf-send { min-height: 176px; margin-top: 10px; scroll-margin: 72px 0 120px; }
    & .wf-go { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-top: 16px; }
    & .wf-unsure .wf-go { margin-top: 10px; }
    & .wf-go > .wf-low { flex: 1 1 160px; font-size: 12px; line-height: 1.5; }

    /* Adding, moving, taking away */
    & .wf-step:has(> .wf-dots) > .wf-body > .wf-say { padding-right: var(--compact-h); }
    & .wf-dots { position: absolute; right: 0; top: 0; display: grid; place-items: center; width: var(--compact-h); height: var(--compact-h); border: 0; border-radius: 8px; background: none; color: var(--muted); opacity: 0; cursor: pointer; transition: opacity var(--wf-turn), background-color var(--wf-turn); }
    & .wf-dots:hover { background: var(--nav-hover); color: var(--ink); }
    & .wf-step:is(:hover, :focus-within):not(:has(.wf-step:is(:hover, :focus-within))) > .wf-dots, & .wf-dots[data-open] { opacity: 1; }
    & .wf-between { position: absolute; left: calc((var(--wf-axis) - 22px) / 2); bottom: 0; z-index: 1; display: grid; place-items: center; width: 22px; height: 22px; border: 0; border-radius: 50%; background: var(--paper); box-shadow: 0 0 0 1px var(--line); color: var(--muted); opacity: 0; transform: scale(0.8); cursor: pointer; transition: opacity var(--wf-turn), transform var(--wf-turn); }
    & .wf-between svg { width: 12px; height: 12px; }
    & .wf-step:hover:not(:has(.wf-step:hover)) > .wf-between, & .wf-between:is(:focus-visible, [data-open]) { opacity: 1; transform: none; }
    & .wf-between:hover { box-shadow: 0 0 0 1px var(--ink); color: var(--ink); }
    & .wf-add { display: flex; align-items: center; gap: var(--wf-gap); min-height: var(--compact-h); margin: 0; padding: 0; border: 0; background: none; color: var(--ink-soft); font: inherit; font-size: 15px; cursor: pointer; }
    & .wf-add:hover { color: var(--ink); }
    & .wf-add > span { display: grid; place-items: center; width: var(--wf-axis); height: var(--wf-axis); border-radius: 50%; box-shadow: inset 0 0 0 1px var(--line); }
    & .wf-add svg { width: 13px; height: 13px; }
    & .wf-runs { margin-top: 25px; padding-top: 17px; border-top: 1px solid var(--line); }
    & .wf-runs > h2 { margin: 0 0 6px; color: var(--ink); font-size: 15px; font-weight: 600; }
    & .wf-runs .wf-row { margin-inline: -8px; padding-inline: 8px; width: calc(100% + 16px); }
    & .wf-runs .wf-row__title { font-variant-numeric: tabular-nums; text-wrap: balance; }
    & .wf-runs :is(.wf-row__title, .wf-row__note) { white-space: normal; overflow-wrap: anywhere; }
    & .wf-runs .wf-row__note { max-width: 48%; text-align: right; }

    /* Menus: the same rows laid out on an empty workflow and under a word */
    & .wf-pop { position: fixed; inset: auto; box-sizing: border-box; width: 320px; max-width: calc(100vw - 16px); max-height: 420px; margin: 0; padding: 6px; border: 0; border-radius: var(--radius-surface, 14px); background: var(--paper); box-shadow: var(--lift-3); color: var(--ink); overflow: auto; }
    & .wf-picker[data-inline] { margin-top: 18px; }
    & .wf-picker > input { width: 100%; box-sizing: border-box; margin-bottom: 6px; }
    & .wf-pop .wf-picker > input { position: sticky; top: 0; z-index: 1; box-shadow: 0 0 0 6px var(--paper); }
    & .wf-pop > .wf-type { position: sticky; bottom: 0; background: var(--paper); box-shadow: 0 0 0 6px var(--paper); }
    & .wf-pick { display: flex; align-items: center; gap: 9px; width: 100%; min-height: 36px; padding: 5px 10px; border: 0; border-radius: 9px; background: none; color: var(--ink); font: inherit; font-size: 13px; text-align: left; cursor: pointer; transition: background-color var(--wf-turn); }
    & .wf-pick:hover, & .wf-pick:focus-visible { outline: none; background: var(--nav-hover); }
    & .wf-pick > svg { flex: none; width: 15px; height: 15px; color: var(--muted); }
    & .wf-pick > span { flex: 1 1 40%; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    & .wf-pick > small { flex: 0 1 auto; max-width: 70%; overflow: hidden; color: var(--muted); font-size: 12px; text-overflow: ellipsis; white-space: nowrap; }
    & .wf-pick > small svg { display: block; width: 14px; height: 14px; color: var(--ink); }
    & .wf-pick[aria-disabled] { color: var(--muted); cursor: default; }
    & .wf-pick--back { font-weight: 600; }
    & .wf-rest > summary { padding: 8px 10px; border-radius: 9px; color: var(--muted); font-size: 12px; cursor: pointer; }
    & .wf-rest > summary:focus-visible { outline: var(--focus-stroke, 1px solid var(--ink)); outline-offset: -2px; }
    & .wf-group { padding: 10px 10px 4px; color: var(--muted); font-size: 12px; }
    & .wf-quiet { margin: 8px 10px; font-size: 13px; line-height: 1.6; }
    & .wf-type { display: flex; align-items: center; gap: 6px; padding: 6px; }
    /* The platform puts a select in a box of its own. */
    & .wf-type > :is(input, select, .mw-select-picker) { flex: 1 1 0; min-width: 0; }
    & .wf-type > button { flex: none; }
    & .wf-picker[data-inline] .wf-columns { display: grid; grid-template-columns: 1fr 1fr; gap: 0 34px; }
    & .wf-columns--flow { display: grid; grid-template-columns: 1fr 1fr; gap: 0 34px; }
    & .wf-pop .wf-columns--flow { grid-template-columns: minmax(0, 1fr); }
    & .wf-say-it { display: flex; align-items: center; gap: 8px; min-height: var(--compact-h); margin: 6px 0 2px; padding: 0 10px; border: 0; border-radius: var(--radius-item, 8px); background: none; color: var(--ink-soft); font: inherit; font-size: 13px; cursor: pointer; }
    & .wf-say-it > svg { width: 15px; height: 15px; }
    & .wf-say-it:hover { background: var(--nav-hover); color: var(--ink); }
    & .wf-away { display: flex; flex-wrap: wrap; gap: 4px 14px; margin: 0; padding: 0 10px 8px; color: var(--muted); font-size: 13px; line-height: 1.7; }

    @container (min-width: 641px) {
      & .wf-ask[contenteditable] { margin-right: var(--compact-h); }
    }

  }
  @keyframes wf-come { from { opacity: 0; transform: translateY(4px); } }
  @keyframes wf-turning { to { transform: rotate(1turn); } }
  @keyframes wf-blink { 50% { opacity: 0; } }
  ${W} {
    @container (max-width: 640px) {
      & .wf-page { --wf-axis: 22px; --wf-gap: 11px; padding: 22px 18px 96px; }
      & .wf-title { font-size: 22px; }
      & .wf-picker[data-inline] .wf-providers { display: inline-flex; min-height: 44px; margin-top: 4px; }
      & .wf-say { font-size: 15px; }
      & .wf-card { padding: 16px 16px 14px; }
      & .wf-paths { margin-left: -23px; padding-left: 11px; }
      & .wf-items { margin-left: -23px; }
      & .wf-item__inside { padding-left: 23px; }
      & .wf-picker[data-inline] .wf-columns, & .wf-columns--flow { grid-template-columns: minmax(0, 1fr); }
    }
    @container (max-width: 460px) {
      & .wf-page { --wf-axis: 21px; --wf-gap: 9px; --wf-title-line: 28px; padding: 17px 14px 72px; }
      & .wf-title { font-size: 20px; }
      & .wf-steps { margin-top: 15px; }
      & .wf-step { padding-bottom: 18px; }
      & .wf-auto { gap: 2px 10px; font-size: 12.5px; }
      & .wf-review > textarea { padding: 9px 11px; }
      & .wf-runs { margin-top: 18px; padding-top: 14px; }
      & .wf-runs .wf-row { gap: 4px; }
    }
    @media (hover: none), (pointer: coarse) {
      & :is(.wf-dots, .wf-more) { opacity: 1; }
      & .wf-between { display: none; }
    }
    @media (pointer: coarse) {
      & .wf-page { --wf-gap: max(12px, (var(--compact-h) - var(--wf-axis)) / 2); }
      & .wf-step { padding-bottom: 12px; }
      & .wf-step > .wf-body > .wf-say { min-height: 44px; }
      & .wf-steps[data-locked] .wf-step > .wf-body > .wf-say { padding-block: 8px; }
      & .wf-steps:not([data-locked]) .wf-word { min-width: 44px; min-height: 44px; text-align: center; margin-inline: 1px; }
      & .wf-review { margin-top: 4px; }
      & .wf-ask[contenteditable] { font-size: 16px; }
      & :is(.wf-split, .wf-item__row, .wf-pick, .wf-say-it, .wf-row, .wf-note .mw-btn--link) { min-height: 44px; }
    }
    @media (prefers-reduced-motion: reduce) { & :is(.wf-note, .wf-box, .wf-card, .wf-problem, .wf-fold, .wf-writing > span), & .wf-node[data-mark="running"]::after { animation: none; } }
  }
`;
