import { readFileSync } from "node:fs";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";

export function renderSyncSettings(_L:(text:string)=>string):string {
  return `<section class="settings-document" data-sync-settings aria-labelledby="settings-title">
    <header class="settings-heading"><h1 id="settings-title">${uiText("workbench.settings-sync.sync")}</h1><p>${uiText("workbench.settings-sync.choose-what-sync-personal-space-turning-sync-off")}</p></header>
    <p data-sync-identity class="settings-muted"></p>
    <p data-sync-status role="status" class="settings-muted mw-loading">${uiText("workbench.settings-sync.loading")}</p>
    <button type="button" class="mw-btn mw-btn--primary" data-sync-login data-unified-account-link hidden>${uiText("workbench.account.sign-in-register")}</button>
    <form data-sync-form hidden><div class="sync-row"><label class="mw-check-row"><input type="checkbox" class="mw-check" data-slot="checkbox" data-sync-automatic><span>${uiText("workbench.settings-sync.automatic-sync-device")}</span></label><span class="settings-muted">${uiText("workbench.settings-sync.only-affects-device-sync-now-remains-available-when")}</span></div><fieldset class="settings-section" data-sync-fields></fieldset>
      <p class="settings-muted" data-sync-quota></p>
      <details class="settings-data-disclosure" data-sync-quota-details><summary>${uiText("workbench.settings-sync.quota-details")}</summary><dl data-sync-quota-rows></dl></details>
      <div class="settings-form-actions"><button type="button" class="mw-btn mw-btn--secondary" data-sync-reload>${uiText("workbench.settings-sync.reload")}</button> <button type="submit" class="mw-btn mw-btn--primary">${uiText("workbench.settings-sync.save-sync-settings")}</button> <button type="button" class="mw-btn mw-btn--secondary" data-sync-run>${uiText("workbench.settings-sync.sync-now")}</button></div>
    </form>
    <div data-sync-conflicts></div><div class="settings-form-actions" data-sync-tools hidden><button type="button" class="mw-btn mw-btn--secondary" data-sync-trash>${uiText("workbench.settings-sync.trash")}</button> <button type="button" class="mw-btn mw-btn--secondary" data-sync-copy-local hidden>${uiText("workbench.settings-sync.copy-local-projects")}</button></div><button type="button" class="mw-btn mw-btn--secondary" data-sync-projects hidden>${uiText("workbench.settings-sync.project-recycle-bin")}</button><div data-sync-history></div>
    <p class="settings-form-error" data-sync-error role="alert" hidden></p>
    <button type="button" class="mw-btn mw-btn--secondary" data-sync-retry hidden>${uiText("common.control.retry")}</button>
  </section>`;
}


export const SYNC_SETTINGS_CLIENT_SCRIPT = readFileSync(new URL("../dist/settings-sync-loader.js", import.meta.url), "utf8").trim();
