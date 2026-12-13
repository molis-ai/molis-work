import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { UiLocalePack } from "@molis-ai/molis-work-contracts/platform/ui";
import { ARRIVAL_MOTION_CLIENT_SCRIPT, THEME_BOOTSTRAP_SCRIPT, VISUAL_FOUNDATION_CLIENT_SCRIPT } from "@molis-ai/molis-work-design-system";
import { ONBOARDING_DISMISS_CLIENT_SCRIPT } from "./browser-assets.js";
import { CONTROL_CLIENT_SCRIPT as UI_REQUEST_CLIENT_SCRIPT } from "./scripts/control.js";
import { renderContextOnboarding } from "./context-onboarding-renderer.js";
import { renderSceneOnboardingContent } from "./scene-onboarding-renderer.js";
import { createArrivalShell } from "./arrival/shell.js";
import type { WorkbenchAppearancePorts } from "./appearance-document.js";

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

/** The workbench in miniature: the surface with three rows over the resident bar. Decorative only. */
function miniWorkbench(icon: (name: OnboardingIcon) => string): string {
  const row = (glyph: OnboardingIcon, width: number, sub: number) => `<div class="ob-mini-row"><i>${icon(glyph)}</i><span><b style="width:${width}%"></b><s style="width:${sub}%"></s></span></div>`;
  return `<div class="ob-mini"><div class="ob-mini-surface"><b class="ob-mini-title"></b>${row("target", 62, 40)}${row("rss", 48, 58)}${row("note", 70, 36)}</div><div class="ob-mini-bar"><span class="ob-mini-dock"><i></i><i class="is-on"></i><i></i></span><span class="ob-mini-composer"><i></i><em></em></span><span class="ob-mini-avatar"></span></div></div>`;
}

export function createWorkbenchOnboardingRenderer(primitives: OnboardingRenderPrimitives) {
  const { escapeHtml } = primitives;
  const shell = createArrivalShell({ ...primitives, themeBootstrapScript: `${primitives.nativeDesktopBootstrapScript}${THEME_BOOTSTRAP_SCRIPT}`, visualFoundationClientScript: VISUAL_FOUNDATION_CLIENT_SCRIPT });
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
      scripts: `${UI_REQUEST_CLIENT_SCRIPT}${VISUAL_FOUNDATION_CLIENT_SCRIPT}${ARRIVAL_MOTION_CLIENT_SCRIPT}${ONBOARDING_DISMISS_CLIENT_SCRIPT}
(() => { const mark = document.querySelector('.arrival-titlebar [data-wordmark]'); window.molisArrival?.settleWordmark(mark); })();`,
    });
  }

  return renderContextOnboarding(options, primitives);
  };
}
