import { icon, t } from "@molis-ai/molis-work-plugin-sdk/ui";

/** These controls only disclose parts of the same form. There is no second draft or second save. */
export const creationOptions = () => `
  <div class="roles-choices">
    <button type="button" data-roles-drawer="skills">${icon("book")}<span data-character-skill-summary></span>${icon("plus")}</button>
    <button type="button" data-roles-drawer="tools">${icon("tune")}<span data-character-tool-summary></span>${icon("chevron-down")}</button>
  </div>`;

export const creationDetail = () => `
  <section class="roles-receipt" data-character-receipt translate="no" hidden>
    <h3 data-character-saved-name></h3>
    <p data-character-saved-words></p>
    <div class="roles-credits"><span data-character-saved-skills></span><span data-character-saved-access></span></div>
  </section>
  <div class="roles-detail" data-character-detail hidden>
    <div class="roles-mini" translate="no" data-character-mini-name></div>
    <div class="roles-detail-nav">
      <button type="button" class="mw-btn mw-btn--ghost mw-btn--icon" data-roles-drawer="back" aria-label="${t("common.control.back")}">${icon("chevron-left")}</button>
      <h3 tabindex="-1" data-character-detail-title></h3>
      <button type="button" class="roles-link" data-roles-drawer="back">${t("common.control.done")}</button>
    </div>
  </div>`;

export function scopeChoice(source: "tools" | "actions"): string {
  const tools = source === "tools";
  const title = tools ? t("workbench.roles.internal-tools") : t("workbench.roles.space-actions");
  return `<div class="roles-scope">
    <h4>${title}</h4>
    <div class="mw-toggle-group" data-slot="toggle-group" data-character-${source}-options data-role-source="${source}" role="group" aria-label="${title}">
      <button class="mw-toggle" type="button" data-role-mode="follow">${tools ? t("workbench.roles.follow-function") : t("workbench.roles.follow-space")}</button>
      <button class="mw-toggle" type="button" data-role-mode="choose">${t("workbench.roles.choose-scope")}</button>
      <button class="mw-toggle" type="button" data-role-mode="none">${t("workbench.roles.no-tools")}</button>
    </div>
  </div>`;
}
