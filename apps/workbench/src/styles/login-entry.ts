/** The login view lives on the same sheet as the first-run opening. */
export const LOGIN_ENTRY_STYLES = `
.arrival.login-page { grid-template-rows: var(--arrival-titlebar-h) minmax(0, 1fr); padding-bottom: var(--sheet-inset, 14px); }
.login-page .login-layout {
  grid-template-columns: minmax(0, 1fr) max(370px, 50%);
  align-items: stretch; padding: 0; overflow: auto;
}
.login-layout .opening-glow { display: none; }
.login-layout .opening-copy {
  position: relative; display: flex; flex-direction: column; align-items: flex-start; justify-content: center;
  container-type: inline-size; min-width: 0; padding: 0 10% 0 21%; gap: clamp(18px, 3.4vh, 36px);
}
.login-rule { display: none; }
.login-layout .login-rule {
  display: block; position: absolute; right: 0; top: 50%; translate: 0 -50%;
  width: 1px; height: min(56%, 376px); background: var(--line);
}
.login-layout .opening-caption .mw-caption {
  color: var(--muted); font-size: clamp(16px, 5.1cqi, 26px); letter-spacing: -.024em;
}
.login-layout .opening-caption .mw-caption__ini { color: var(--ink); font-weight: var(--weight-title); }
.login-layout .ob-greeting-wordmark .mw-wordmark {
  font-size: min(32cqi, 17.8vh, 205px); line-height: .92; letter-spacing: -.058em;
  font-weight: var(--weight-control); color: var(--ink);
}
.login-word { position: relative; display: inline-block; transform-origin: 0 0; }
.login-layout .login-word { display: block; }
.login-layout .login-space { display: none; }
.login-layout .ob-greeting-wordmark .mw-wordmark__caret { width: .29em; height: .055em; bottom: .063em; }
@media (prefers-reduced-motion: no-preference) {
  .login-moving .login-word { animation: login-rise 820ms var(--ease-quint) backwards; }
  .login-moving .login-word ~ .login-word { animation-delay: 95ms; }
  .login-moving .login-rule { animation: login-divide 760ms var(--ease-quint) backwards; }
  @keyframes login-rise {
    from { opacity: 0; transform: translateY(.38em); }
  }
  @keyframes login-divide { from { transform: scaleY(0); } }
  .login-moving .login-field > span, .login-moving .account-form > button[type=submit] svg { transition: transform var(--dur-move) var(--ease-quint); }
  .login-moving .account-form > button[type=submit]:hover svg { transform: translateX(3px); }
}

.login-layout .login-body:not([hidden]) {
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  min-width: 0; padding: 36px clamp(26px, 3.8vw, 72px); background: var(--paper);
}
.opening:not(.login-layout) .login-body { position: absolute; top: 12%; inset-inline: 24px; }
.opening:not(.login-layout) .login-body:has([data-account-entry-retry][hidden]) { display: none; }
.login-body [data-account-entry-status] { text-align: center; color: var(--muted); overflow-wrap: anywhere; }
.login-body [data-account-entry-status]:empty { display: none; }
.login-body > button:not([hidden]) { display: flex; margin: 16px auto 0; }
.login-body dialog.login-sheet {
  --sign-ink: #17191d; --sign-inverse: #fff; --sign-line: #d9dade; --sign-muted: #61656c;
  position: relative; inset: auto; width: min(100%, 310px); max-width: none; max-height: none; margin: 0; padding: 0;
  background: transparent; color: var(--sign-ink); overflow: visible; border: 0; box-shadow: none;
}
html[data-resolved-theme="dark"] .login-body dialog.login-sheet {
  --sign-ink: #f3f4f6; --sign-inverse: #16171a; --sign-line: #404148; --sign-muted: #b5b7bc;
}
.login-sheet > button { position: fixed; inset: 50px 24px auto auto; }
.login-sheet > h2 { margin: 0 0 32px; padding: 0; text-align: center; font-size: 25px; font-weight: var(--weight-title); line-height: 1.35; letter-spacing: -.025em; }
.login-sheet .account-form { gap: 14px; margin: 0; }
.login-sheet .account-form:has(> button[type=submit]) { min-height: 0; }
.login-sheet .mw-field > span { color: var(--ink-soft); font-size: 13px; }
.login-sheet .mw-field .mw-input { height: 44px; width: 100%; font-size: 14px; padding-inline: 14px; }
.login-sheet .account-form > button[type=submit] {
  min-height: 44px; margin-top: 6px; gap: 8px; border-radius: 9px;
  font-size: 14px; font-weight: var(--weight-control); background: var(--sign-ink); color: var(--sign-inverse);
  border-color: transparent; box-shadow: 0 2px 3px rgb(0 0 0 / .05);
}
.login-sheet .account-form > button[type=submit]:hover:not(:disabled) { background: color-mix(in srgb, var(--sign-ink) 90%, var(--sign-inverse)); }
.login-sheet .account-form > button[type=submit] svg { width: 15px; height: 15px; }
.login-sheet .account-form[aria-busy] { cursor: progress; }
.login-sheet button:not([data-loading]) > .mw-spinner { display: none; }
.login-sheet .account-form [data-resend]:disabled { color: var(--muted); opacity: 1; }
.login-sheet .account-form .account-back { align-self: center; font-size: 12px; color: var(--sign-muted); font-weight: 400; }
.login-sheet .account-form .account-back:hover { color: var(--sign-ink); text-decoration: underline; }
.login-sheet .login-field { position: relative; min-width: 0; display: flex; align-items: center; }
.login-password .login-field { flex: 1 1 auto; }
.login-sheet .mw-input-group {
  padding: 0; min-height: 0; background: transparent; border-color: var(--sign-line); border-radius: 9px; box-shadow: none;
}
.login-sheet .mw-input-group:focus-within { border-color: var(--sign-ink); box-shadow: 0 0 0 .5px var(--sign-ink); outline: none; }
.login-sheet .login-field > span {
  position: absolute; left: 15px; color: var(--sign-muted); font-size: 14px; font-weight: inherit;
  line-height: 18px; transform-origin: left center; transform: var(--login-label-transform, none); pointer-events: none;
}
.login-sheet .login-field:has(> .mw-input:not(:placeholder-shown)) {
  --login-label-transform: translateY(-9px) scale(.79);
}
.login-sheet .login-field .mw-input { min-width: 0; padding-inline: 15px 10px; background: transparent; }
.login-sheet .login-field .mw-input:not(:placeholder-shown) { padding-top: 14px; }
.login-sheet .login-password { padding-right: 14px; }
.login-password .account-back { flex: none; }
.login-methods { margin-top: 30px; display: flex; flex-wrap: wrap; justify-content: center; align-items: start; gap: 18px; }
.login-methods[data-social-only="true"] > span { display: none; }
.login-methods .account-modes, .login-methods .account-social { display: contents; }
.login-methods .account-modes .mw-btn[aria-pressed="true"] { display: none; }
.login-methods > span { display: flex; flex: 1 0 100%; margin-bottom: 4px; gap: 14px; align-items: center; color: var(--sign-muted); font-size: 12px; }
.login-methods > span::before, .login-methods > span::after { content: ""; height: 1px; background: var(--sign-line); opacity: .8; flex: 1; }
.login-methods .mw-btn { display: flex; }
.login-methods .mw-btn, .login-methods .mw-btn--secondary:hover:not(:disabled) {
  align-items: center; justify-content: center; width: 46px; height: 46px; min-width: 0; padding: 0; gap: 0;
  font-size: 0; line-height: 0; color: var(--sign-ink); border-radius: 50%; background: transparent; border: 1px solid var(--sign-line); box-shadow: none;
}
.login-methods .mw-btn:is(:hover, :focus-visible):not(:disabled) { background: var(--surface-soft); border-color: var(--sign-muted); }
.login-methods .mw-btn > span, .login-methods svg { display: block; width: 18px; height: 18px; }
.login-methods [data-method] svg { stroke: none; fill: currentColor; }
.login-sheet .account-message { margin: 8px 0 0; line-height: 20px; overflow-wrap: anywhere; color: var(--ink-soft); }
.login-sheet .account-form:empty + .account-message { text-align: center; }
.login-sheet .account-message[data-error] { color: var(--red); }
.login-sheet .account-form p { overflow-wrap: anywhere; }
.login-sheet .account-form input[name="code"] { font-variant-numeric: tabular-nums; letter-spacing: .34em; }
.login-sheet .account-form input[type="checkbox"] { accent-color: var(--action); margin: 0 8px 0 0; vertical-align: middle; }
.login-sheet .account-form a { color: var(--accent); white-space: nowrap; }
@media (max-width: 760px) {
  .arrival.login-page { padding-bottom: 0; }
  .login-page .login-layout { grid-template-columns: minmax(0, 1fr); grid-template-rows: clamp(112px, 23dvh, 185px) minmax(max-content, 1fr); }
  .login-layout .opening-copy { padding: 12px max(24px, (100% - 310px) / 2); gap: 8px; }
  .login-layout .login-rule { display: none; }
  .login-layout .opening-caption .mw-caption { font-size: 15px; }
  .login-layout .ob-greeting-wordmark .mw-wordmark { font-size: min(17cqi, 52px); }
  .login-layout .login-word, .login-layout .login-space { display: inline-block; }
  .login-layout .login-body:not([hidden]) { padding: 25px 24px; }
  .login-sheet > h2 { font-size: 22px; margin-bottom: 22px; }
  .login-methods { margin-top: 21px; gap: 14px; }
}
@media (pointer: coarse) {
  .login-sheet .account-back, .login-layout .opening-caption .mw-caption { min-height: 44px; }
  .login-sheet .login-methods .mw-btn { width: calc(50% - 8px); min-height: 44px; height: auto; display: flex; gap: 8px; font-size: 13px; line-height: 1.3; border-radius: 9px; white-space: normal; }
}
@media (max-height: 610px) {
  .login-sheet > h2 { font-size: 22px; margin-bottom: 16px; }
  .login-methods { margin-top: 17px; gap: 10px; }
  .login-layout .login-body:not([hidden]) { padding-block: 18px; }
}
`;
