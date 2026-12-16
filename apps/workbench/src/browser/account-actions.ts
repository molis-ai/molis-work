import type { AccountUi } from "./account-management.js";

/** The same keyboard and visual order for account and tenant forms. */
export function accountActions(
  ui: AccountUi,
  label: string,
  cancel: () => void | Promise<void>,
  options: { back?: string; danger?: boolean; run?: () => void | Promise<void> } = {},
) {
  const row = ui.node("footer", "", "mw-form__footer");
  row.style.flexWrap = "wrap";
  ui.button(options.back ?? "common.control.cancel", cancel, row);
  const action = ui.button(label, options.run ?? (() => {}), row);
  action.type = options.run ? "button" : "submit";
  action.className = options.danger ? "mw-btn mw-btn--danger" : "mw-btn mw-btn--primary";
  ui.form.append(row);
  return action;
}
