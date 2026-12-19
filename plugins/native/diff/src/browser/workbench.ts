import { icon, mountPluginStage, renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { DiffInputGroup } from "../comparison.js";
import type { Host } from "./types.js";

const uiText = globalThis.t;
const SOURCE_KEY: Readonly<Record<DiffInputGroup, string>> = { snapshots: "diff.source.snapshots", "change-set": "diff.source.change-set", "git-change-set": "diff.source.git" };

/** One column, with the same way back to the workspace's materials while the comparison loads. */
export function renderDiffStage(host: Host): void {
  const { root, pluginId } = host;
  root.dataset.companion = pluginId;
  mountPluginStage(root, { dataset: "coding-companion", label: uiText.text("diff.directory.name"),
    body: `<div class="plugin-stage-list" data-companion-list data-stage-measure="wide"><header class="plugin-stage-chrome">
      <div class="mw-toggle-group" data-slot="toggle-group" role="group" aria-label="${uiText("diff.source.label")}" data-diff-sources hidden></div>
      ${renderButton({ label: uiText.text("diff.stage.open-materials"), icon: "file", variant: "ghost", size: "md", attrs: { "data-companion-open": "materials" } })}
      ${renderButton({ label: uiText.text("diff.stage.refresh"), icon: "refresh", iconOnly: true, variant: "ghost", size: "md", attrs: { "data-companion-refresh": true, title: uiText.text("diff.stage.refresh") } })}
    </header><p data-companion-status role="status"></p><div data-companion-content></div></div>` });
}

/** The kinds of input that have something to compare, to go between; with one there is nothing to choose. */
export const renderSources = (ready: readonly DiffInputGroup[], current: DiffInputGroup | null): string => ready.length < 2 ? "" : ready.map(group =>
  `<button class="mw-toggle" type="button" aria-pressed="${group === current}" data-diff-source="${group}">${uiText(SOURCE_KEY[group])}</button>`).join("");

/** The page's own controls at the end of the comparison's bar: how it is laid out, and taking it along. */
export const renderTools = (): string => `<div class="mw-toggle-group" data-slot="toggle-group" role="group" aria-label="${uiText("diff.layout.label")}" data-diff-layouts>
  <button class="mw-toggle" type="button" data-diff-layout="unified">${uiText("diff.layout.unified")}</button><button class="mw-toggle" type="button" data-diff-layout="split">${uiText("diff.layout.split")}</button></div>
  ${renderButton({ label: uiText.text("diff.copy.action"), icon: "copy", variant: "ghost", size: "md", attrs: { "data-diff-copy": true, title: uiText.text("diff.copy.hint") } })}`;

export const renderOpenMaterials = (): string => `<button class="mw-btn mw-btn--primary" type="button" data-companion-open="materials">${icon("file")}<span>${uiText("diff.stage.open-materials")}</span></button>`;
