import { readFileSync } from "node:fs";
import { LOOK_FADE_CLIENT_SCRIPT, renderLookCanvas, renderLookGroup } from "@molis-ai/molis-work-design-system";
import type { UiDefinitionRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { WorkbenchAppearance, WorkbenchAppearanceChoices, WorkbenchAppearancePorts } from "@molis-ai/molis-work-ui-host";
import { t as uiText, escapeHtml, icon, renderButton, renderSettingRow, renderSettingsSection } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { WebLocalePreference } from "./i18n.js";
import { WORKBENCH_LANGUAGES } from "./language-resource.js";

export type { WorkbenchAppearance, WorkbenchAppearanceChoices, WorkbenchAppearancePorts };

export const appearanceJson = (value: unknown): string => JSON.stringify(value).replaceAll("<", "\\u003c");

const applyScopes = readFileSync(new URL("../dist/appearance-head-client.js", import.meta.url), "utf8").trim();

/** The stylesheet follows the base sheet in the head and participates in the first paint. */
export function appearanceHead(current: WorkbenchAppearance | undefined): string {
  if (!current) return "";
  const ref = ({ id, revision }: UiDefinitionRef) => `${id}@${revision}`;
  const { skin, font } = current.snapshot;
  const scopes = { uiSkin: ref(skin), uiFont: ref(font.scheme), uiMono: ref(font.mono) };
  return `<script type="application/json" id="ui-environment" data-selection="${escapeHtml(appearanceJson(current.selection))}" data-stylesheet="${escapeHtml(current.stylesheet ?? "")}">${appearanceJson(current.snapshot)}</script>`
    + `<script>${applyScopes}(${appearanceJson(scopes)})</script>`
    + (current.stylesheet ? `<link rel="stylesheet" data-ui-appearance-sheet href="${escapeHtml(current.stylesheet)}">` : "");
}

const APPEARANCE_CLIENT_SCRIPT = LOOK_FADE_CLIENT_SCRIPT + readFileSync(new URL("../dist/appearance-client.js", import.meta.url), "utf8");

export function appearanceClientSource(): string {
  return APPEARANCE_CLIENT_SCRIPT;
}

export const appearanceClientTag = (current: WorkbenchAppearance | undefined): string => current ? `<script>${APPEARANCE_CLIENT_SCRIPT}</script>` : "";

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

function segmentedOptions(title: string, attribute: string, values: [string, string][], selected?: string): string {
  const buttons = values.map(([value, label]) =>
    `<button class="mw-toggle" type="button" ${attribute}="${escapeHtml(value)}" aria-pressed="${value === selected}">${escapeHtml(label)}</button>`);
  return `<span class="mw-toggle-group settings-segmented" data-slot="toggle-group" role="group" aria-label="${escapeHtml(title)}">${buttons.join("")}</span>`;
}

/** One whole button, with a miniature of the workbench in the skin's own colours. The current page supplies the type
 * so comparing skins never loads an unselected font. */
function renderSkinChoice(skin: WorkbenchAppearanceChoices["skins"][number], selected: boolean, description: string): string {
  return `<div class="mw-look-card" data-look-card="${escapeHtml(skin.ref.id)}">
    <button class="mw-look-card__pick" type="button" aria-pressed="${selected}" title="${escapeHtml(description)}">
      <span class="appearance-swatch" data-ui-skin="${escapeHtml(scope(skin.ref))}" aria-hidden="true">
        <span class="appearance-swatch__window">
          <span class="appearance-swatch__nav"><i></i><i></i><i></i><i></i></span>
          <span class="appearance-swatch__page">Aa<i></i><i></i><i></i></span>
        </span>
      </span>
      <span class="mw-look-card__name">${escapeHtml(skin.name)}</span>
      ${icon("check")}
    </button>
  </div>`;
}

function renderAppearanceChoices(readText: AppearanceSettingsPrimitives["readText"], { current, choices }: AppearanceSettingsModel): string {
  const { snapshot, selection } = current, { baseline } = choices;
  const active = choices.skins.find(skin => scope(skin.ref) === scope(snapshot.skin));
  const fontName = (ref: UiDefinitionRef) => choices.fonts.find(font => scope(font.ref) === scope(ref))?.name;
  const builtIn = readText("workbench.immersive-shell.built");
  const cards = choices.skins.map(skin => {
    const font = fontName(skin.recommended_font);
    return renderSkinChoice(skin, skin === active, font ? readText("workbench.appearance-picker.by-suggests-font", { by: builtIn, font }) : builtIn);
  }).join("");
  const recommended = active && fontName(active.recommended_font);
  const interfaceFont = uiText.text("workbench.settings-appearance.interface-font");
  const monospace = uiText.text("workbench.settings-appearance.monospace-font");
  const fontOptions = (mono: boolean): [string, string][] =>
    choices.fonts.filter(font => (font.ref.id === "system-menlo") === mono).map(font => [font.ref.id, font.name]);

  const skinName = active?.name ?? snapshot.skin.id;
  const sample = renderLookCanvas(readText, { id: snapshot.skin.id, name: skinName, by: builtIn }, skinName, undefined, {
    skin: scope(snapshot.skin), font: scope(snapshot.font.scheme), mono: scope(snapshot.font.mono),
  });
  return renderSettingsSection({
    className: "settings-section appearance-choices",
    attrs: { "data-appearance-settings": true },
    title: uiText.text("workbench.settings-appearance.skin"),
    action: `<p>${uiText("workbench.settings-appearance.home-scope")}</p>`,
    lead: `<script type="application/json" data-appearance-choices>${appearanceJson(choices)}</script>${renderLookGroup(readText, cards)}`,
    body: [
      renderSettingRow({
        name: interfaceFont,
        hint: recommended ? uiText.text("workbench.settings-appearance.recommended-font", { font: recommended }) : "",
        hintAttrs: { "data-appearance-recommendation": true },
        control: segmentedOptions(interfaceFont, "data-appearance-font", [
          ["follow", uiText.text("workbench.settings-appearance.use-skins-recommendation")], ...fontOptions(false),
        ], selection.font.policy === "follow-skin" ? "follow" : selection.font.scheme.id),
      }),
      renderSettingRow({
        name: monospace,
        detail: '<span aria-hidden="true"><samp>Aa Bb 0123 { } =&gt;</samp></span>',
        control: segmentedOptions(monospace, "data-appearance-mono", [
          ["", uiText.text("workbench.settings-appearance.system-mono")], ...fontOptions(true),
        ], selection.mono?.id ?? ""),
      }),
      renderSettingRow({
        className: "mw-look-proof",
        name: uiText.text("workbench.appearance-picker.use-name", { name: skinName }),
        nameAttrs: { class: "mw-card__description" },
        fold: { label: uiText.text("workbench.settings-appearance.view-sample"), body: sample },
      }),
      renderSettingRow({
        name: uiText.text("workbench.settings-appearance.restore-default-appearance"),
        hint: uiText.text("workbench.settings-appearance.restore-default-hint", { skin: choices.skins.find(skin => scope(skin.ref) === scope(baseline.skin))?.name ?? baseline.skin.id }),
        control: renderButton({ label: uiText.text("workbench.settings-appearance.restore-default"), variant: "secondary", size: "sm", attrs: { "data-appearance-restore": true } }),
      }),
    ].join(""),
  });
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
  const languageLabel = uiText.text("workbench.settings-appearance.language");
  const followSystem = uiText.text("workbench.language.follow-system");
  const light = uiText.text("workbench.primitive-catalog.light"), dark = uiText.text("workbench.primitive-catalog.dark");
  const row = (name: string, hint: string, attribute: string, values: [string, string][]) =>
    renderSettingRow({ name, hint, control: segmentedOptions(name, attribute, values) });
  const preferences = renderSettingsSection({
    className: "settings-section",
    title: uiText.text("workbench.settings-appearance.preferences"),
    action: `<p>${uiText("workbench.settings-appearance.theme-density-terminal-colors-saved-device")}</p>`,
    body: [
      `<p class="mw-settings-section__note" role="status" data-appearance-session-only hidden>${uiText("workbench.settings-appearance.session-only")}</p>`,
      row(uiText.text("workbench.settings-appearance.theme"), uiText.text("workbench.settings-appearance.choose-theme-follow-system-appearance"),
        "data-theme-option", [["light", light], ["dark", dark], ["system", followSystem]]),
      renderSettingRow({
        name: languageLabel,
        hint: uiText.text("workbench.settings-appearance.change-interface-text-while-keeping-project-content-its"),
        control: `<div class="mw-toggle-group settings-segmented" data-slot="toggle-group" role="group" aria-label="${escapeHtml(languageLabel)}" data-ui-language-options>${language("system", followSystem)}${WORKBENCH_LANGUAGES.languages.map(value => language(value.tag, value.name, value.html_lang)).join("")}</div>`,
      }),
      row(uiText.text("workbench.settings-appearance.interface-density"), uiText.text("workbench.settings-appearance.adjust-spacing-goal-navigation-content"),
        "data-density-option", [["standard", uiText.text("workbench.settings-appearance.density-standard")], ["compact", uiText.text("workbench.settings-appearance.density-compact")]]),
      row(uiText.text("workbench.settings-appearance.terminal-appearance"), uiText.text("workbench.settings-appearance.choose-separate-color-scheme-terminal-content"),
        "data-terminal-theme-option", [["auto", uiText.text("workbench.settings-appearance.follow-interface")], ["light", light], ["dark", dark]]),
    ].join(""),
  });
  return `<section class="settings-document appearance-document" aria-labelledby="settings-title">
    <header class="settings-heading"><div class="settings-heading-title"><h1 id="settings-title">${uiText("workbench.settings-appearance.interface-language")}</h1></div></header>
    ${model ? renderAppearanceChoices(readText, model) : ""}
    ${preferences}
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
