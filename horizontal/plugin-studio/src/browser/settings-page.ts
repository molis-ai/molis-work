import { renderSwitch, renderTextarea } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { StudioSettingsView } from "../actions.js";
import { STUDIO_STANDARD_NAMES } from "./standard-names.js";
import { esc, key, press, type StudioCalls, t } from "./page.js";

const GROUPS = { code: "plugin-builder.settings.group.code", interface: "plugin-builder.settings.group.interface", language: "plugin-builder.settings.group.language", sandbox: "plugin-builder.settings.group.sandbox", platform: "plugin-builder.settings.group.platform" } as const;

/** What the team works by: advice the person can turn off, and rules of their own. None of it holds up a build or an installation. */
export function settingsPage(root: HTMLElement, call: StudioCalls, signal: AbortSignal, failed: (error: unknown, fallback?: string) => void, sure: () => Promise<boolean>, done: () => void) {
  let view: StudioSettingsView | null = null;
  const draw = () => {
    if (!view) return;
    const { effective, settings } = view;
    root.innerHTML = `<div class="as-settings"><header>${press("settings-done", t("plugin-builder.settings.done"), { icon: "chevron-left" })}<h1>${esc(t("plugin-builder.page.settings"))}</h1></header><p class="as-note">${esc(t("plugin-builder.settings.note"))}</p>`
      + (Object.keys(GROUPS) as (keyof typeof GROUPS)[]).map(group => `<section ${key(group)}><h2>${esc(t(GROUPS[group]))}</h2>${effective.standards.filter(one => one.group === group && Object.hasOwn(STUDIO_STANDARD_NAMES, one.id)).map(one =>
        renderSwitch({ label: t(STUDIO_STANDARD_NAMES[one.id as keyof typeof STUDIO_STANDARD_NAMES]), checked: one.enabled, attrs: { "data-standard": one.id } })).join("")}</section>`).join("")
      + `<section><h2>${esc(t("plugin-builder.settings.own"))}</h2><p class="as-note">${esc(t("plugin-builder.settings.own-note"))}</p>${renderTextarea({ value: (settings.custom_instructions ?? []).join("\n"), rows: 4, attrs: { "data-own-rules": true, "aria-label": t("plugin-builder.settings.own") } })}</section>`
      + `<div class="as-foot">${press("settings-reset", t("plugin-builder.settings.reset"))}</div></div>`;
  };
  const save = async (settings: StudioSettingsView["settings"], back: () => void) => {
    try { view = await call<StudioSettingsView>("settings.save", { settings }); }
    catch (error) { failed(error, t("plugin-builder.page.failed.act")); back(); }
  };
  root.addEventListener("change", event => {
    const field = event.target as HTMLElement, { standard } = field.dataset;
    if (!view) return;
    if (standard) { const box = field as HTMLInputElement, on = box.checked; void save({ ...view.settings, standards: { ...view.settings.standards, [standard]: { ...view.settings.standards?.[standard], enabled: on } } }, () => { box.checked = !on; }); }
    else if ("ownRules" in field.dataset) void save({ ...view.settings, custom_instructions: (field as HTMLTextAreaElement).value.split("\n").filter(line => line.trim()) }, () => { /* What the person wrote stays in the field, to be saved with their next change of it. */ });
  }, { signal });
  root.addEventListener("click", event => {
    const act = (event.target as Element).closest<HTMLElement>("[data-act]")?.dataset.act;
    if (act === "settings-done") done();
    if (act === "settings-reset") void sure().then(async yes => { if (yes) { view = await call<StudioSettingsView>("settings.reset", {}); draw(); } }).catch(error => { failed(error, t("plugin-builder.page.failed.act")); });
  }, { signal });
  return { async open() {
    try { view = await call<StudioSettingsView>("settings.get", {}); if (!signal.aborted) draw(); }
    catch (error) { failed(error, t("plugin-builder.page.failed.read")); done(); }
  } };
}
