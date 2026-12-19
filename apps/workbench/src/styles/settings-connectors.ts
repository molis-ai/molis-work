import { SERVICE_CONNECTION_ITEM_STYLES, SERVICE_CONNECTION_USES_STYLES } from "../service-connection-parts.js";

/**
 * 设置 › 服务连接 (plan A of §13.1): one column of service rows that open in place, the account's four rows in a card, the folded 高级.
 * The rows are the component board's part (`SERVICE_CONNECTION_ITEM_STYLES`, without the card where a connection is missing, which
 * this page does not draw); their step progress comes once, with the model settings' sheet that both settings sheets carry.
 */
const ITEM_ROW = "[data-connectors-settings] .settings-connection-item > .settings-connection-row";

export const CONNECTOR_EXPERIENCE_STYLES = `${SERVICE_CONNECTION_ITEM_STYLES}${SERVICE_CONNECTION_USES_STYLES}
  .mcp-permissions { display: grid; gap: 6px; overflow-wrap: anywhere; }
  .mcp-permissions h4 { margin: 12px 0 0; font: inherit; font-weight: var(--weight-control); }
  .mcp-permissions small { color: var(--muted); }
  .mcp-permissions [data-mcp-saved] > div { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .mcp-permissions .mw-well { padding: 12px; border-radius: var(--r-row); }
  .settings-connector-tools { display: flex; flex-wrap: wrap; align-items: end; justify-content: space-between; gap: 12px 16px; }
  .settings-connector-tools > .settings-connector-search { flex: 1 1 240px; }
  .settings-connector-tools > .settings-connector-view { margin-inline-start: auto; }
  .settings-connector-uses { display: grid; gap: 12px; min-width: 0; }
  .settings-connector-uses__lead { margin: 0; color: var(--muted); font-size: 13px; }
  [data-connectors-settings] [hidden] { display: none !important; }
  [data-connectors-settings] { --connector-width: 760px; }
  [data-connectors-settings] .settings-connector-catalog { display: grid; gap: 32px; padding-top: 0; max-width: var(--connector-width); }
  .settings-connector-search { max-width: 360px; }
  .settings-connector-empty { display: flex; align-items: center; gap: 12px; margin: 0; color: var(--muted); font-size: 13px; }
  [data-connectors-settings] .mw-input { min-width: 0; width: 100%; min-height: 42px; }
  [data-connectors-settings] .mw-btn:not(.mw-settings-help-btn) { min-height: 40px; max-width: 100%; white-space: normal; }
  [data-connectors-settings] a { text-underline-offset: 3px; }
  [data-connectors-settings] :is(button, a, input, select, textarea, summary):focus-visible { outline: var(--focus-stroke); outline-offset: 1px; }
  [data-connectors-settings] .settings-state { line-height: 1.5; }
  [data-connectors-settings] .settings-connector-subgroup h3 { font-size: 12px; font-weight: 600; color: var(--muted); margin: 0 0 4px; }
  /* A service row says its name, what it is for and one state, each on one line: what does not fit ends in an ellipsis. */
  ${ITEM_ROW} { padding-block: 14px; }
  /* The workbench's phone sheet ends just outside the input. Keep the hover wash inside it. */
  @media (max-width: 760px) {
    .settings-stage ${ITEM_ROW}, .settings-stage [data-connectors-settings] .settings-connection-item__clip { margin-inline: 0; padding-inline: 0; }
  }
  ${ITEM_ROW} .settings-connection-row__identity :is(strong, small) { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; overflow-wrap: normal; }
  ${ITEM_ROW} .settings-connection-row__identity small { font-size: 12px; }
  ${ITEM_ROW} > :is(.settings-state, .mw-status) { max-width: 24ch; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  ${ITEM_ROW} > .mw-status > span:last-child { overflow: hidden; text-overflow: ellipsis; }
  .settings-connector-panel { display: grid; gap: 16px; min-width: 0; }
  .settings-connector-source { margin: 0; }
  .settings-connector-source small { color: var(--muted); font-size: 12px; }
  /* One account: its four rows in a card, its actions under them, what an action answered in its own box. */
  .settings-connection-account, .settings-connection-manage { display: grid; gap: 12px; min-width: 0; }
  .mw-card.connection-facts { width: auto; max-width: 100%; container: connection-facts / inline-size; }
  .connection-facts .mw-card__panel { padding: 0 16px; }
  /* Four setting rows (settings-rows.ts) whose control is a fact: each stays on one line, the fact cut short before its name is. */
  .connection-facts .mw-setting-row { flex-wrap: nowrap; padding: 10px 0; gap: 16px; }
  .connection-facts .mw-setting-row:last-child { border-bottom: 0; }
  .connection-facts .mw-setting-row__copy { flex: 1 1 auto; }
  .connection-facts .mw-setting-row__copy > strong { white-space: nowrap; }
  .connection-facts .mw-setting-row__copy > span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .connection-facts .mw-setting-row__control { flex: 0 1 auto; min-width: 0; max-width: 60%; flex-wrap: nowrap; color: var(--ink); }
  .connection-facts .mw-setting-row__control > :is(strong, span) { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .connection-facts .mw-setting-row__control > strong { font-weight: 500; }
  .connection-facts .mw-setting-row__control > [data-connection-state], .connection-facts [data-connection-retry-at] { display: flex; }
  .connection-facts .mw-setting-row__control .mw-status { max-width: 100%; min-width: 0; }
  .connection-facts .mw-status > span:last-child { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .connection-addresses .mw-setting-row { align-items: start; }
  .connection-addresses .mw-setting-row__copy > :is(strong, span) { white-space: normal; }
  .connection-addresses .mw-setting-row__control > div { min-width: 0; overflow-wrap: anywhere; text-align: start; }
  .connection-facts small { color: var(--muted); font-size: 12px; }
  [data-connectors-settings] :is(.settings-connection-account, .settings-connection-manage, .settings-connection-switch) .settings-connection-row__actions { grid-column: auto; border-top: 0; padding-top: 0; }
  .settings-connection-switch { display: grid; gap: 12px; padding: 16px; border: 1px solid var(--line-strong); border-radius: 10px; min-width: 0; }
  .settings-connection-switch label { min-width: 0; overflow-wrap: anywhere; }
  /* Each choice's mark sits on the centre of its words' first line (visual-order mark-offset): a 20px line, the 16px mark 2px down. */
  .settings-connection-switch .mw-check-row { line-height: 20px; }
  .settings-connection-switch .mw-check-row > .mw-radio { margin-top: 2px; }
  .settings-connection-switch .mw-field__hint { margin: 0; color: var(--muted); font-size: 12px; line-height: 1.5; }
  /* 高级: each account's own settings in a box, then the other ways to connect. */
  .settings-connector-advanced { border-top: 1px solid var(--line); }
  .settings-connector-advanced > .mw-collapsible__body { gap: 16px; padding-top: 4px; }
  .settings-connection-manage { padding: 16px; border: 1px solid var(--line); border-radius: 10px; }
  .settings-connection-manage > h4 { margin: 0; font-size: 13px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  [data-connectors-settings] form.settings-connection-inline { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 8px 12px; margin: 0; color: inherit; font-size: 13px; }
  form.settings-connection-inline > .settings-connector-field { flex: 1 1 200px; }
  form.settings-connection-inline > .mw-btn { flex: none; }
  /* A key the check refused says so on its own line under the field and its button. */
  form.settings-connection-inline > .mw-field__error { flex: 1 0 100%; }
  .settings-connection-scopes { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; color: var(--muted); font-size: 12px; }
  .settings-connector-add.mw-collapsible { border-top: 1px solid var(--line); }
  .settings-connector-draft { display: grid; gap: 8px; }
  [data-connectors-settings] .settings-connector-method { padding: 0; border: 0; }
  .settings-connector-flow { display: grid; gap: 16px; min-width: 0; }
  [data-connectors-settings] .settings-connector-flow p, .settings-connector-help p { margin: 0; color: var(--muted); font-size: 13px; line-height: 1.65; max-width: 70ch; }
  .settings-connector-flow > .mw-btn, .settings-connector-auth > .mw-btn { justify-self: start; }
  [data-connectors-settings] .settings-connector-auth { gap: 16px; }
  [data-connectors-settings] .settings-connector-steps { display: grid; gap: 24px; padding: 0; margin: 0; list-style: none; counter-reset: connect-step; }
  [data-connectors-settings] .settings-connector-steps > li { display: grid; gap: 12px; padding-left: 32px; position: relative; counter-increment: connect-step; }
  [data-connectors-settings] .settings-connector-steps > li::before { content: counter(connect-step); position: absolute; top: 0; left: 0; color: var(--muted); font-size: 13px; font-variant-numeric: tabular-nums; line-height: 22px; }
  [data-connectors-settings] .settings-connector-steps > li:only-child { padding-left: 0; }
  [data-connectors-settings] .settings-connector-steps > li:only-child::before { content: none; }
  .settings-connector-steps > li > strong { font-size: 15px; font-weight: 500; line-height: 22px; }
  [data-connectors-settings] .settings-connector-field { font-size: 13px; gap: 8px; }
  .settings-connector-links { display: flex; flex-wrap: wrap; gap: 4px 16px; }
  [data-connectors-settings] .settings-connector-links a { min-height: 36px; width: auto; font-size: 13px; display: inline-flex; align-items: center; gap: 8px; color: var(--blue-dark); overflow-wrap: anywhere; }
  .settings-connector-links svg { width: 14px; height: 14px; flex: none; }
  .settings-connector-copy { display: flex; align-items: center; gap: 12px; padding: 12px 12px; border-radius: 8px; background: var(--rail); }
  .settings-connector-copy code { overflow-wrap: anywhere; font: 12px/1.6 var(--font-mono, monospace); min-width: 0; flex: 1; }
  .settings-connector-copy button { flex: none; }
  /* One command on one line (D5-04 缺模块): it scrolls sideways rather than breaking, so what is copied is what is read. */
  .settings-connector-copy--line { min-width: 0; }
  .settings-connector-copy--line code { white-space: nowrap; overflow-x: auto; overflow-wrap: normal; }
  /* The official client's state on this machine (settings-connector-guide renderCliState): every state is in the markup, one shows. */
  /* One column no wider than the card: a long command scrolls in its own box instead of widening the page. */
  .settings-connector-cli { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; justify-items: start; }
  .settings-connector-cli > * { margin: 0; }
  .settings-connector-cli > [data-cli-when], .settings-connector-cli > [data-cli-checking] { display: none; justify-self: stretch; }
  .settings-connector-cli > [data-cli-when] > p { margin: 0 0 8px; }
  .settings-connector-cli > [data-cli-when] > [data-cli-detect] { margin-top: 4px; }
  .settings-connector-cli[data-cli-state="unchecked"] > [data-cli-when="unchecked"], .settings-connector-cli[data-cli-state="missing_program"] > [data-cli-when="missing_program"],
  .settings-connector-cli[data-cli-state="missing_module"] > [data-cli-when="missing_module"], .settings-connector-cli[data-cli-state="check_failed"] > [data-cli-when="check_failed"],
  .settings-connector-cli[data-cli-state="ready"] > [data-cli-when="ready"] { display: block; }
  /* Only while the person's check runs (its button is off meanwhile). */
  .settings-connector-cli[data-cli-busy] > [data-cli-checking] { display: block; color: var(--muted); }
  .settings-connector-cli__version { color: var(--muted); font-variant-numeric: tabular-nums; }
  .settings-connector-cli__version::before { content: "·"; margin-inline: 8px; }
  .settings-connector-cli__version:empty { display: none; }
  .settings-connector-help { border-top: 1px solid var(--line); padding-top: 12px; }
  .settings-connector-request__footer { margin-top: 20px; border-top: 1px solid var(--line); padding-top: 16px; }
  [data-connectors-settings] summary { cursor: pointer; min-height: 40px; align-content: center; font-size: 13px; color: var(--ink-soft); }
  .settings-connector-help[open] > :not(summary) { margin-top: 12px; }
  .settings-connector-pending { display: grid; gap: 8px; }
  .settings-connector-alternative { border-top: 1px solid var(--line); padding: 8px 0; }
  .settings-connector-alternative > summary { font-weight: 500; }
  .settings-connector-alternative > summary small { margin-left: 12px; color: var(--muted); font-weight: 400; }
  .settings-connector-alternative[open] .settings-connector-method { padding: 12px 0 16px; }
  .settings-connector-next { display: grid; gap: 12px; border-top: 1px solid var(--line); padding-top: 16px; }
  /* With a way back open, 连好以后 gives way to the return bar: once connected the person goes back (specs/draft-and-return §4). */
  body[data-settings-has-return] [data-connector-next] { display: none; }
  .settings-connector-next h3 { font-size: 13px; font-weight: 600; margin: 0; }
  .settings-connector-next__step { display: grid; justify-items: start; gap: 8px; }
  .settings-connector-next p { color: var(--ink-soft); font-size: 13px; line-height: 1.65; margin: 0; max-width: 65ch; }
  /* What an action or a connection answered sits in a box of its own, so it reads apart from the controls around it. */
  .settings-connector-feedback, [data-protocol-result], [data-connectors-settings] .settings-connection-result { padding: 12px 16px; border: 1px solid var(--line-strong); border-radius: 8px; background: var(--rail); overflow-wrap: anywhere; min-width: 0; }
  .settings-connector-feedback:focus { outline: none; }
  [data-connectors-settings] [data-tone=error] { border-color: var(--red); }
  [data-connectors-settings] [data-tone=error] > p { color: var(--red); }
  [data-connectors-settings] :is([data-protocol-result], .settings-connector-feedback, .settings-connection-result) > p { font-size: 13px; line-height: 1.6; margin: 0 0 8px; }
  [data-connectors-settings] :is([data-protocol-result], .settings-connector-feedback, .settings-connection-result) > :last-child { margin-bottom: 0; }
  [data-connectors-settings] .settings-connection-result > ul { display: grid; gap: 8px; padding-left: 16px; font-size: 13px; }
  [data-connectors-settings] .settings-connection-result:focus { outline: none; }
  [data-connectors-settings] .settings-connection-row { background: transparent; padding: 16px 0; border-radius: 0; border-width: 0 0 1px; }
  [data-connectors-settings] .settings-connection-row__identity strong { font-size: 15px; white-space: normal; overflow-wrap: anywhere; }
  [data-connectors-settings] .settings-connection-row__identity small { font-size: 12px; overflow-wrap: anywhere; }
  [data-connectors-settings] .settings-connection-row__actions { border-top: 0; padding-top: 4px; }
  @media (max-width: 760px) {
    [data-connectors-settings] .mw-btn:not(.mw-settings-help-btn), [data-connectors-settings] summary { min-height: 44px; }
    .settings-connector-search { max-width: none; }
    .settings-connector-copy { align-items: start; flex-direction: column; }
    .settings-connector-copy--line { align-items: center; flex-direction: row; }
    .settings-connector-alternative > summary small { display: block; margin: 4px 0 8px 16px; }
    [data-connectors-settings] .settings-connector-steps > li { padding-left: 24px; }
    [data-connectors-settings] .settings-connection-row:not(.settings-connection-item > *) { grid-template-columns: 40px minmax(0, 1fr); }
    [data-connectors-settings] .settings-connection-row:not(.settings-connection-item > *) > .settings-state { grid-column: 2; justify-self: start; }
    ${ITEM_ROW} > :is(.settings-state, .mw-status) { max-width: 100%; }
    .connection-facts .mw-card__panel { padding: 0 12px; }
    .settings-connection-switch, .settings-connection-manage { padding: 12px; }
  }
  /* Narrow content (a phone, or a window whose content area is narrow beside the sidebar): each fact's value goes under its label,
     flush left with it, still one line each. The card's own width decides, not the window's. */
  @container connection-facts (max-width: 600px) {
    [data-connectors-settings] .connection-facts .mw-setting-row { flex-direction: column; align-items: stretch; gap: 4px; }
    .connection-facts .mw-setting-row__copy { flex: none; }
    .connection-facts .mw-setting-row__control { max-width: 100%; justify-content: flex-start; text-align: start; }
  }
`;
