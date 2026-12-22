import { readFileSync } from "node:fs";
import { renderRadioGroup, t as uiText, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { UiLocalePack } from "@molis-ai/molis-work-contracts/platform/ui";
import { ARRIVAL_MOTION_CLIENT_SCRIPT, THEME_BOOTSTRAP_SCRIPT, VISUAL_FOUNDATION_CLIENT_SCRIPT } from "@molis-ai/molis-work-design-system";
import { ONBOARDING_DISMISS_CLIENT_SCRIPT } from "./browser-assets.js";
import { CONTROL_CLIENT_SCRIPT as UI_REQUEST_CLIENT_SCRIPT } from "./scripts/control.js";
import { CONTEXT_ONBOARDING_CLIENT, ONBOARDING_RECOVERY_PRIMITIVES_SCRIPT } from "./scripts/context-onboarding.js";
import { HOST_FRAMED_SURFACES } from "./host-surfaces.js";
import { ARRIVAL_CLIENT_TAGS, createArrivalShell } from "./arrival/shell.js";
import type { WorkbenchAppearancePorts } from "./settings-appearance.js";

type OnboardingIcon = PluginIconName;
export interface OnboardingRenderPrimitives {
  catalogTextPacks: import("./project-settings-pages.js").ProjectSettingsPagePorts["catalogTextPacks"];
  accountRegistration?: boolean;
  environmentName?(): "dev" | "test" | undefined;
  appearance?: WorkbenchAppearancePorts;
  readText(text: string, values?: Record<string, string | number>): string;
  escapeHtml(value: unknown): string;
  htmlLang(): string;
  controlTokenMeta(token: string): string;
  nativeDesktopBootstrapScript: string;
  icon(name: OnboardingIcon): string;
  renderIconSprite(): string;
}

export interface MolisWorkOnboardingRenderOptions {
  mode: "first_run" | "new_project" | "update" | "scene";
  projectId?: string;
  /** There is no project to go back to: the way out of the journey is the personal space. */
  noProject?: boolean;
  currentVersion: string | null;
  controlToken?: string;
  cliAvailability?: Record<string, boolean>;
  /** The scene page's installed setting owners in the project, with their words in the page's language (built-ins come from the catalog). */
  settingOwners?: readonly SceneSettingOwner[];
}

export interface SceneSettingOwner {
  readonly manifest: PluginManifest;
  readonly packs: readonly UiLocalePack[];
}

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

export const SCENE_ONBOARDING_CLIENT = UI_REQUEST_CLIENT_SCRIPT +
  readFileSync(new URL("../dist/scene-onboarding.js", import.meta.url), "utf8");

export function renderSceneOnboardingContent(options: MolisWorkOnboardingRenderOptions, p: OnboardingRenderPrimitives) {
  const title = uiText.text("workbench.scene.title");
  const project = options.projectId, exit = project ? "/projects/" + encodeURIComponent(project) + "/settings" : "/onboarding";
  const stage = `<main class="arrival-stage" data-scene-workspace data-project="${p.escapeHtml(project ?? "")}">
    <div class="stage-single"><div class="stage-sheet scene-sheet" data-scroll><div class="scene-columns">
    <header><p data-scene-context hidden></p><h1>${p.escapeHtml(title)}</h1><p data-scene-purpose hidden></p></header>
    <template data-scene-options>${renderRadioGroup({ name: "scene-option", legend: "", items: [{ value: "", label: "" }] })}</template>
    <section class="scene-review"><div data-scene-main></div>
    <p class="cx-error ob-error" data-scene-error role="alert" hidden></p>
    <aside data-scene-aside aria-label="${uiText("workbench.scene.all")}"></aside></section></div></div></div></main>`;
  const start = `<a class="mw-btn mw-btn--ghost arrival-back" href="${p.escapeHtml(exit)}">${p.icon("back")}${uiText("common.control.back")}</a>`;
  const shipped = HOST_FRAMED_SURFACES.flatMap(({ manifest }) =>
    manifest.settings_entries?.entries.length ? [{ manifest, packs: p.catalogTextPacks(manifest) }] : []);
  return {
    ownerText: sceneSettingText([...shipped, ...(options.settingOwners ?? [])]), title: title + " · Molis Work", stage, start,
    scripts: SCENE_ONBOARDING_CLIENT,
  };
}

/**
 * The real first-run and new-project journey, drawn in the arrival frame (specs/archive/project-arrival-flow): a titlebar,
 * a stage and the resident bar. The shell carries the way out and the quiet first stage; the client script draws
 * every step into `#cx-app` and changes the bar's three blocks.
 */
export function renderContextOnboarding(options: MolisWorkOnboardingRenderOptions, p: OnboardingRenderPrimitives): string {
  const shell = createArrivalShell({ ...p, themeBootstrapScript: `${p.nativeDesktopBootstrapScript}${THEME_BOOTSTRAP_SCRIPT}` });
  // Leaving is not putting the first run off: its card in the personal space stays until the person says later there.
  const back = uiText(options.noProject ? "workbench.first-run.back" : "workbench.context-onboarding-renderer.return-project");
  const exit = `<button class="mw-btn mw-btn--ghost mw-btn--lg arrival-back" data-slot="button" type="button" id="cx-exit" aria-label="${back}">${p.icon("back")}<span data-slot="button-label">${back}</span></button>`;
  const stage = `<main class="arrival-stage" id="cx-app" aria-busy="true"><div class="stage-single"><div class="stage-sheet" data-ob-view="loading"><div class="ob-error-page"><h1 id="ob-title" tabindex="-1">${uiText("workbench.context-onboarding-renderer.start-what-re-working")}</h1><p role="status">${uiText("workbench.context-onboarding-renderer.checking-available-sources")}</p></div></div></div></main>`;
  return shell.document({
    title: `${uiText.text("workbench.context-onboarding-renderer.start-existing-work")} · Molis Work`, screen: "onboard", controlToken: options.controlToken ?? "",
    bodyAttrs: ` data-onboarding-mode="${options.mode}"${options.noProject ? " data-onboarding-no-project" : ""}`,
    titlebar: { theme: true }, stage, bar: shell.bar({ kind: "onboard", start: exit }),
    after: `<template id="cx-caption">${shell.caption()}</template><template id="cx-wordmark">${shell.wordmark()}</template><dialog id="cx-dialog" class="cx-dialog" aria-labelledby="cx-dialog-title"></dialog>${ARRIVAL_CLIENT_TAGS}`,
    scripts: `${ONBOARDING_RECOVERY_PRIMITIVES_SCRIPT}${CONTEXT_ONBOARDING_CLIENT}`,
  });
}

/** The workbench in miniature: the surface with three rows over the resident bar. Decorative only. */
function miniWorkbench(icon: (name: OnboardingIcon) => string): string {
  const row = (glyph: OnboardingIcon, width: number, sub: number) => `<div class="ob-mini-row"><i>${icon(glyph)}</i><span><b style="width:${width}%"></b><s style="width:${sub}%"></s></span></div>`;
  return `<div class="ob-mini"><div class="ob-mini-surface"><b class="ob-mini-title"></b>${row("target", 62, 40)}${row("rss", 48, 58)}${row("note", 70, 36)}</div><div class="ob-mini-bar"><span class="ob-mini-dock"><i></i><i class="is-on"></i><i></i></span><span class="ob-mini-composer"><i></i><em></em></span><span class="ob-mini-avatar"></span></div></div>`;
}

export function createWorkbenchOnboardingRenderer(primitives: OnboardingRenderPrimitives) {
  const { escapeHtml } = primitives;
  const shell = createArrivalShell({ ...primitives, themeBootstrapScript: `${primitives.nativeDesktopBootstrapScript}${THEME_BOOTSTRAP_SCRIPT}` });
  return function renderMolisWorkOnboarding(options: MolisWorkOnboardingRenderOptions): string {
    if (options.mode === "scene") {
      const { start, ...content } = renderSceneOnboardingContent(options, primitives);
      return shell.document({ ...content, screen: "onboard", controlToken: options.controlToken ?? "",
        titlebar: {}, bar: shell.bar({ kind: "onboard", start }) });
    }
    if (options.mode === "update") {
      // After an update: what is new, in the arrival frame, with one way on.
      const version = options.currentVersion ? ` ${escapeHtml(options.currentVersion)}` : "";
      const stage = `<main class="arrival-stage" aria-labelledby="onboarding-update-title"><div class="stage-single"><div class="stage-sheet welcome" data-view="welcome" data-step="update">
        <section class="welcome-q onboarding-update-copy"><h1 id="onboarding-update-title" tabindex="-1">${uiText("workbench.onboarding-renderer.molis-work-has-been-updated")}${version}</h1><p>${uiText("workbench.onboarding-renderer.projects-materials-work-records-still-device")}</p>
          <ul class="ob-update-list"><li><strong>${uiText("workbench.onboarding-renderer.start-project-existing-materials")}</strong><span>${uiText("workbench.onboarding-renderer.choose-files-pages-work-conversations-sort-out-background")}</span></li><li><strong>${uiText("workbench.onboarding-renderer.connect-account-continue")}</strong><span>${uiText("workbench.onboarding-renderer.connect-account-source-list-confirm-suggestion-then-create")}</span></li></ul>
          <p class="cx-error ob-error onboarding-error" data-onboarding-error role="alert" hidden></p></section>
        <aside class="welcome-scene" aria-hidden="true">${miniWorkbench(primitives.icon)}</aside></div></div></main>`;
      const bar = shell.bar({
        kind: "update",
        start: `<a class="mw-btn mw-btn--ghost mw-btn--lg arrival-back" data-slot="button" aria-label="${uiText("workbench.onboarding-renderer.view-project-settings")}" href="/settings/projects">${primitives.icon("settings")}<span data-slot="button-label">${uiText("workbench.onboarding-renderer.view-project-settings")}</span></a>`,
        end: `<button class="mw-btn mw-btn--primary mw-btn--lg" data-slot="button" type="button" data-onboarding-dismiss="update" aria-keyshortcuts="Enter"><span data-slot="button-label">${uiText("workbench.onboarding-renderer.continue-molis-work")}</span><kbd class="mw-btn__key" aria-hidden="true">↵</kbd></button>`,
      });
      return shell.document({
        title: uiText.text("workbench.onboarding-renderer.molis-work-has-been-updated"), screen: "update", controlToken: options.controlToken ?? "",
        bodyAttrs: ` data-onboarding-mode="update"`, titlebar: { tools: false }, stage, bar,
        scripts: `${UI_REQUEST_CLIENT_SCRIPT}${VISUAL_FOUNDATION_CLIENT_SCRIPT}${ARRIVAL_MOTION_CLIENT_SCRIPT}${ONBOARDING_DISMISS_CLIENT_SCRIPT}`,
      });
    }

    return renderContextOnboarding(options, primitives);
  };
}
