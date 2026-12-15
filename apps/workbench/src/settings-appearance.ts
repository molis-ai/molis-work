import { BASELINE_SKIN, renderLookCard, renderLookGroup, renderLookProof } from "@molis-ai/molis-work-design-system";
import type { UiDefinitionRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { t as uiText, escapeHtml, icon, renderButton, renderSettingRow, renderSettingsSection, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { WebLocalePreference } from "./i18n.js";
import { WORKBENCH_LANGUAGES } from "./platform-languages.js";
import { appearanceJson, type WorkbenchAppearance, type WorkbenchAppearanceChoices } from "./appearance-document.js";

interface AppearanceSettingsPrimitives {
  readText(text: string, values?: Record<string, string | number>): string;
  currentLocale(): string;
  localeSwitchHref(locale: WebLocalePreference, nextPath: string): string;
}

export interface AppearanceSettingsModel {
  readonly current: WorkbenchAppearance;
  readonly choices: WorkbenchAppearanceChoices;
}
const scope = ({ id, revision }: UiDefinitionRef) => `${id}@${revision}`;

function renderAppearanceChoices(readText: AppearanceSettingsPrimitives["readText"], { current, choices }: AppearanceSettingsModel): string {
  const { snapshot, selection } = current;
  const active = choices.skins.find(skin => scope(skin.ref) === scope(snapshot.skin));
  const cards = choices.skins.map(skin => renderLookCard(readText, {
    id: skin.ref.id, name: skin.name, by: readText("workbench.immersive-shell.built"), previewSkin: scope(skin.ref),
  }, { inUse: skin === active, pressed: skin === active, fontName: choices.fonts.find(font => scope(font.ref) === scope(skin.recommended_font))?.name })).join("");
  const option = (control: string, id: string, label: string, pressed: boolean) =>
    renderButton({ label, variant: "secondary", size: "sm", attrs: { [control]: id, "aria-pressed": String(pressed) } });
  const fonts = choices.fonts.filter(font => font.ref.id !== "system-menlo");
  const proof = renderLookProof(readText, {
    look: { id: snapshot.skin.id, name: active?.name ?? snapshot.skin.id, by: readText("workbench.immersive-shell.built") },
    scopes: { skin: scope(snapshot.skin), font: scope(snapshot.font.scheme), mono: scope(snapshot.font.mono) },
  });
  return `<div class="appearance-choices" data-appearance-settings>
    <script type="application/json" data-appearance-choices>${appearanceJson(choices)}</script>
    <div class="appearance-controls">
      <section class="settings-section appearance-picker" aria-label="${escapeHtml(uiText.text("workbench.settings-appearance.skin"))}">
        <h2>${escapeHtml(uiText.text("workbench.settings-appearance.skin"))}</h2>${renderLookGroup(readText, cards)}
        <div class="appearance-pick-row"><strong>${escapeHtml(uiText.text("workbench.settings-appearance.interface-font"))}</strong>
          <div class="appearance-options" role="group" aria-label="${escapeHtml(uiText.text("workbench.settings-appearance.interface-font"))}">
            ${option("data-appearance-font", "follow", uiText.text("workbench.settings-appearance.use-skins-recommendation"), selection.font.policy === "follow-skin")}
            ${fonts.map(font => option("data-appearance-font", font.ref.id, font.name, selection.font.policy === "pinned" && scope(selection.font.scheme) === scope(font.ref))).join("")}
          </div>
        </div>
        <div class="appearance-pick-row"><strong>${escapeHtml(uiText.text("workbench.settings-appearance.monospace-font"))}</strong>
          <div class="appearance-options" role="group" aria-label="${escapeHtml(uiText.text("workbench.settings-appearance.monospace-font"))}">
            ${option("data-appearance-mono", "", uiText.text("workbench.settings-appearance.system-mono"), selection.mono === null)}
            ${choices.fonts.filter(font => font.ref.id === "system-menlo").map(font => option("data-appearance-mono", font.ref.id, font.name, selection.mono?.id === font.ref.id)).join("")}
          </div>
        </div>
      </section>
      ${renderSettingRow({ className: "appearance-restore", name: uiText.text("workbench.settings-appearance.restore-default-appearance"),
        hint: uiText.text("workbench.settings-appearance.restore-default-hint", { skin: choices.skins.find(skin => scope(skin.ref) === scope(BASELINE_SKIN.ref))?.name ?? BASELINE_SKIN.ref.id }),
        control: renderButton({ label: uiText.text("workbench.settings-appearance.restore-default"), variant: "secondary", size: "sm", attrs: { "data-appearance-restore": true } }) })}
    </div>
    <div class="appearance-proof">${proof}</div>
  </div>`;
}

/**
 * The appearance notice: a read that failed, a look that could not be drawn in full, or a change that was not saved, with the one next step it
 * has. A change that worked is said by the shared toast instead (window.molisToast, with its undo).
 */
export function renderAppearanceNotice(current: WorkbenchAppearance | undefined): string {
  if (!current) return "";
  return `<div class="mw-toast appearance-notice" data-appearance-notice hidden>
    <span data-appearance-message role="status" aria-live="polite"></span>
    <button class="mw-toast__action" type="button" data-appearance-read hidden>${escapeHtml(uiText.text("workbench.settings-appearance.try-again"))}</button>
    <button class="mw-toast__action" type="button" data-appearance-dismiss aria-label="${escapeHtml(uiText.text("common.control.close"))}">${icon("x")}</button>
  </div>`;
}

export function renderAppearanceSettingsDocument(
  { readText, currentLocale, localeSwitchHref }: AppearanceSettingsPrimitives,
  nextPath: string,
  model?: AppearanceSettingsModel,
): string {
  const source = model?.current.snapshot.locale.source;
  const preference = source === "system" || source === "default" ? "system" : currentLocale();
  const language = (value: WebLocalePreference, label: string, tag?: string) =>
    `<a class="mw-toggle${preference === value ? " is-current" : ""}" href="${localeSwitchHref(value, nextPath)}" data-ui-language="${value}"${tag ? ` lang="${tag}"` : ""} aria-current="${preference === value}">${escapeHtml(label)}</a>`;
  const options = (title: string, attribute: string, values: [string, string][]) => `<div class="mw-toggle-group settings-segmented" data-slot="toggle-group" role="group" aria-label="${escapeHtml(title)}">${values.map(([value, label]) => `<button class="mw-toggle" type="button" ${attribute}="${value}" aria-pressed="false">${label}</button>`).join("")}</div>`;
  const row = (title: string, description: string, control: (title: string) => string) => renderSettingRow({ name: uiText.text(title), hint: uiText.text(description), control: control(uiText.text(title)) });
  const choice = (attribute: string, values: [string, string][]) => (title: string) => options(title, attribute, values);
  return `<section class="settings-document appearance-document" aria-labelledby="settings-title"><header class="settings-heading"><div class="settings-heading-title"><h1 id="settings-title">${uiText("workbench.settings-appearance.interface-language")}</h1></div><p>${uiText("workbench.settings-appearance.theme-density-terminal-colors-saved-device")}</p></header>
    ${model ? renderAppearanceChoices(readText, model) : ""}
    ${renderSettingsSection({ className: "settings-section", attrs: { "aria-label": uiText.text("workbench.settings-appearance.preferences") }, body: [
    `<p class="mw-settings-section__note" role="status" data-appearance-session-only hidden>${uiText("workbench.settings-appearance.session-only")}</p>`,
    row("workbench.settings-appearance.theme", "workbench.settings-appearance.choose-theme-follow-system-appearance", choice("data-theme-option", [["light", uiText("workbench.primitive-catalog.light")], ["dark", uiText("workbench.primitive-catalog.dark")], ["system", uiText("workbench.language.follow-system")]])),
    row("workbench.settings-appearance.language", "workbench.settings-appearance.change-interface-text-while-keeping-project-content-its", (title) => `<div class="mw-toggle-group settings-segmented" data-slot="toggle-group" role="group" aria-label="${escapeHtml(title)}" data-ui-language-options>${language("system", t.text("workbench.language.follow-system"))}${WORKBENCH_LANGUAGES.languages.map(value => language(value.tag, value.name, value.html_lang)).join("")}</div>`),
    row("workbench.settings-appearance.interface-density", "workbench.settings-appearance.adjust-spacing-goal-navigation-content", choice("data-density-option", [["standard", uiText("workbench.settings-appearance.density-standard")], ["compact", uiText("workbench.settings-appearance.density-compact")]])),
    row("workbench.settings-appearance.terminal-appearance", "workbench.settings-appearance.choose-separate-color-scheme-terminal-content", choice("data-terminal-theme-option", [["auto", uiText("workbench.settings-appearance.follow-interface")], ["light", uiText("workbench.primitive-catalog.light")], ["dark", uiText("workbench.primitive-catalog.dark")]])),
    ].join("") })}
  </section>`;
}

export function renderRuntimePlanDialog(ports: {
  readText(text: string): string;
  icon(name: "x", className?: string): string;
}): string {
  const { icon } = ports;
  return `<dialog class="runtime-plan-dialog" data-runtime-plan-dialog aria-labelledby="runtime-plan-title">
    <div class="runtime-plan-shell">
      <header><div><h2 id="runtime-plan-title" data-runtime-plan-title>${uiText("workbench.settings-appearance.runtime-connection-preview")}</h2><p data-runtime-plan-message>${uiText("workbench.settings-appearance.reading-change-plan")}</p></div><button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-runtime-plan-close aria-label="${uiText("workbench.settings-appearance.close-preview")}">${icon("x")}</button></header>
      <div class="runtime-plan-body"><ul class="runtime-change-list" data-runtime-change-list></ul><dl class="runtime-plan-meta"><div><dt>${uiText("workbench.settings-appearance.backup")}</dt><dd data-runtime-plan-backup>${uiText("workbench.settings-appearance.no-backup-needed")}</dd></div><div><dt>${uiText("workbench.settings-appearance.afterward")}</dt><dd data-runtime-plan-restart>${uiText("workbench.settings-appearance.restart-runtime-page-says")}</dd></div></dl><label class="runtime-plan-confirm" data-runtime-confirm-row><input type="checkbox" data-runtime-confirm><span data-runtime-confirm-label>${uiText("workbench.settings-appearance.i-have-reviewed-confirm-change")}</span></label><p class="settings-form-error" data-runtime-plan-error role="alert" hidden></p></div>
      <footer><button class="mw-btn mw-btn--secondary" type="button" data-runtime-plan-close>${uiText("common.control.cancel")}</button><button class="mw-btn mw-btn--primary runtime-plan-apply" type="button" data-runtime-plan-apply disabled>${uiText("workbench.settings-appearance.apply")}</button></footer>
    </div>
  </dialog>`;
}
