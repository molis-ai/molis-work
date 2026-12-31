// These registrations also ship on pages without the shell. Bundle them with the
// workbench here so they use the same account, event stream and dialog modules.
import "../personal-account.js";
import "./subscribe.js";
import "../settings-update.js";
export { mountShell } from "./initialization.js";
