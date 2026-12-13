import { renderRadioGroup, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { SHIPPED_WORKBENCH_PARTS } from "./host-surfaces.js";
import { readEventStream } from "./browser/event-stream.js";
import { SCENE_WORD, sceneReviewPage, renderSceneReview } from "./browser/scene-review-view.js";
import { sceneSettingValues } from "./browser/scene-setting-values.js";
import { sceneOnboarding } from "./browser/scene-onboarding.js";
import type { MolisWorkOnboardingRenderOptions, OnboardingRenderPrimitives, SceneSettingOwner } from "./onboarding-renderer.js";
import { CONTROL_CLIENT_SCRIPT } from "./scripts/control.js";

/**
 * The preview may switch settings without navigating. Only load the labels each settings owner declares: a built-in's from the catalog,
 * an installed package's from its own language files (`options.settingOwners`), so every owner's setting is named alike.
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

/**
 * The scene page's program: its functions are sent as their source, so the table of words they read by state goes with them.
 */
export const SCENE_ONBOARDING_CLIENT = CONTROL_CLIENT_SCRIPT + ";{const SCENE_WORD=" + JSON.stringify(SCENE_WORD) + ";(" + sceneOnboarding.toString()
  + ")(globalThis.molisWorkRequest," + readEventStream.toString() + ",(key,args)=>globalThis.t.text(key,args),ref=>globalThis.say.text(ref),"
  + sceneReviewPage.toString() + "," + renderSceneReview.toString() + "," + sceneSettingValues.toString() + ");}";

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
  const shipped = SHIPPED_WORKBENCH_PARTS.flatMap(({ manifest }) =>
    manifest.settings_entries?.entries.length ? [{ manifest, packs: p.catalogTextPacks(manifest) }] : []);
  return { ownerText: sceneSettingText([...shipped, ...(options.settingOwners ?? [])]), title: title + " · Molis Work", stage, start,
    scripts: SCENE_ONBOARDING_CLIENT };
}
