import { renderRadioGroup, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { HOST_FRAMED_SURFACES } from "./host-surfaces.js";
import { readFileSync } from "node:fs";
import type { MolisWorkOnboardingRenderOptions, OnboardingRenderPrimitives, SceneSettingOwner } from "./onboarding-renderer.js";
import { CONTROL_CLIENT_SCRIPT } from "./scripts/control.js";

/**
 * The preview may switch settings without navigating. Only load the labels each settings owner declares: a platform part's from its own
 * files, every plugin's from its installed package's language files (`options.settingOwners`), so every owner's setting is named alike.
 */
function sceneSettingText(owners: readonly SceneSettingOwner[]) {
  return owners.flatMap(({ manifest, packs: all }) => {
    const entries = manifest.settings_entries?.entries;
    if (!entries?.length) return [];
    const keys = new Set(entries.flatMap(entry => [entry.title, entry.summary].flatMap(ref => ref && "key" in ref ? [ref.key] : [])));
    const packs = all.map(pack => ({ ...pack, messages: Object.fromEntries(
      Object.entries(pack.messages).filter(([key]) => keys.has(key)),
    ) })).filter(pack => Object.keys(pack.messages).length);
    return packs.length ? [{ slot: "scene:" + manifest.plugin_uuid, producer: manifest.plugin_uuid, packs }] : [];
  });
}

export const SCENE_ONBOARDING_CLIENT = CONTROL_CLIENT_SCRIPT +
  readFileSync(new URL("../dist/scene-onboarding.js", import.meta.url), "utf8");

export function renderSceneOnboardingContent(options: MolisWorkOnboardingRenderOptions, p: OnboardingRenderPrimitives) {
  const title = t.text("workbench.scene.title");
  const project = options.projectId, exit = project ? "/projects/" + encodeURIComponent(project) + "/settings" : "/onboarding";
  const stage = `<main class="arrival-stage" data-scene-workspace data-project="${p.escapeHtml(project ?? "")}">
    <div class="stage-single"><div class="stage-sheet scene-sheet" data-scroll><div class="scene-columns">
    <header><p data-scene-context hidden></p><h1>${p.escapeHtml(title)}</h1><p data-scene-purpose hidden></p></header>
    <template data-scene-options>${renderRadioGroup({ name: "scene-option", legend: "", items: [{ value: "", label: "" }] })}</template>
    <section class="scene-review"><div data-scene-main></div>
    <p class="cx-error ob-error" data-scene-error role="alert" hidden></p>
    <aside data-scene-aside aria-label="${t("workbench.scene.all")}"></aside></section></div></div></div></main>`;
  const start = `<a class="mw-btn mw-btn--ghost arrival-back" href="${p.escapeHtml(exit)}">${p.icon("back")}${t("common.control.back")}</a>`;
  const shipped = HOST_FRAMED_SURFACES.flatMap(({ manifest }) =>
    manifest.settings_entries?.entries.length ? [{ manifest, packs: p.catalogTextPacks(manifest) }] : []);
  return { ownerText: sceneSettingText([...shipped, ...(options.settingOwners ?? [])]), title: title + " · Molis Work", stage, start,
    scripts: SCENE_ONBOARDING_CLIENT };
}
