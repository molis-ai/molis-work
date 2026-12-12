import { escapeHtml, icon, renderButton, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { CatalogChapterId } from "./catalog.js";
import type { CatalogSay } from "./catalog-parts.js";

export const chapterIcons: Record<CatalogChapterId, PluginIconName> = {
  language: "text", composition: "columns", icons: "star", controls: "tune", feedback: "bell", lists: "rows",
  motion: "activity", display: "presentation", patterns: "board", platform: "message", shell: "panel",
};

// A topic is a reading order for existing sections. The shell and the standalone catalog supply different subsets.
const topics: Record<CatalogChapterId, string[]> = {
  patterns: ["arrival", "compose", "recovery-closures coding-basics", "compare-adopt-bar check-summary edit-conflict", "save-bar ask-row placeholder-list replay-grid", "skill-line skill-why"],
  language: ["palette", "typeface look-card look-proof look-fade", "craft zones", "language pairing", "conditions environment"],
  composition: ["composition", "composition-settings", "composition-levels", "composition-budget"],
  icons: ["icons mic", "status-ring badge severity-grid", "kind-mark icon-counts icon-inventory"],
  controls: ["button button-group", "groups choice tabs separator", "field advanced-field tag-input form", "composer commands", "calendar drop-zone"],
  feedback: ["platform-feedback feedback", "overlay menu menu-desc", "alert-actions notifications on-demand-help", "kept step-dot note source-ladder leave-bar"],
  lists: ["rows directory item-choice item-details", "list-stage list-detail selection-bar detail-bar dimmed-rows", "status-link now-block state-rows", "item-group cell-grid detail-trail sticky-detail category-bar", "data-table layout", "settings-rows plugin-rows"],
  motion: ["reflow field-wash", "motion", "foundation"],
  display: ["charts stat usage-figure", "before-after text-count", "content-states overflow", "widths window-blur", "presentation-forms"],
  platform: ["subtask-conversation assistant", "interaction context-toolbar input-receipts", "service-connections connection-need generated-connection", "install-sheet return-trips", "collab session-sources"],
  shell: ["navigation", "bar", "work-line"],
};

const words = (say: CatalogSay) => (key: string) => escapeHtml(say(`workbench.catalog-board.gallery.${key}`));

export function topicNav(chapter: CatalogChapterId, entries: readonly { id: string; title: string }[], say: CatalogSay): string {
  const text = words(say);
  const remaining = new Set(entries.map(entry => entry.id));
  const tab = (ids: string[], label: string) => `<a href="#${ids[0]}" data-topic="${ids.join(" ")}">${label}</a>`;
  const tabs = topics[chapter].map(group => {
    const ids = group.split(" ");
    const label = text("topic-" + ids[0]);
    const present = ids.filter(id => remaining.delete(id));
    return present.length ? tab(present, label) : "";
  });
  // Host extensions remain reachable even when no group has been curated yet.
  for (const entry of entries) if (remaining.has(entry.id)) tabs.push(tab([entry.id], entry.title));
  return `<button type="button" data-expand-gallery aria-pressed="false">${icon("rows")}<span>${text("expand")}</span></button>
    <nav class="mw-topics" aria-label="${escapeHtml(say(`workbench.catalog-board.ds.chapter-${chapter}`))}">${tabs.join("")}</nav>`;
}

export function welcomeSteps(say: CatalogSay): string {
  const text = words(say);
  const step = (key: string, i: number) => `<button type="button" data-welcome-step="${i}">${text(key)}</button>`;
  return `<div class="mw-walkthrough" data-walkthrough>
    <nav aria-label="${text("topic-arrival")}">${["start", "materials", "brief"].map(step).join("")}</nav>
    <div class="mw-walkthrough__scene"><p>${text("intro")}</p><h3>${text("files")}</h3></div>
    <div class="mw-walkthrough__actions">
      ${renderButton({ label: say("workbench.catalog-board.gallery.back"), variant: "ghost", icon: "chevron-left", attrs: { "data-welcome-back": true } })}
      ${renderButton({ label: say("workbench.catalog-board.ds.arrival-continue"), variant: "primary", icon: "arrow", size: "lg", attrs: { "data-welcome-next": true } })}
      ${renderButton({ label: say("workbench.catalog-board.gallery.reset"), variant: "secondary", icon: "refresh", attrs: { "data-welcome-reset": true } })}
    </div>
  </div>`;
}

// The inspector changes a local sample. Neither the skin nor the mounted workbench is written to.
export function stylePreview(say: CatalogSay, kind: "document" | "button"): string {
  const text = words(say);
  const group = (name: string, values: string[], selected: string, face = text) => `<div class="mw-tuning" role="group" aria-label="${text(name)}" data-tuning="${name}">
    <span>${text(name)}</span><div>${values.map(value => `<button type="button" data-choice="${value}" title="${name === "corner" ? value + " px" : text(value)}" aria-pressed="${value === selected}">${face(value)}</button>`).join("")}</div>
  </div>`;
  const tones = group("emphasis", ["ink", "indigo", "blue", "mint", "purple", "rose"], "ink",
    value => `<i style="--pigment:var(--${value === "ink" ? "ink" : "hue-" + (value === "rose" ? "pink" : value)})" aria-hidden="true"></i><span class="mw-sr-only">${text(value)}</span>`);
  const content = kind === "document"
    ? `<article class="mw-paper-preview"><div><span>${text("design")}</span><span>${text("for-review")}</span></div>
        <h3>${text("memo")}</h3><p>${text("excerpt")}</p>
        <footer>${renderButton({ label: say("workbench.catalog-board.gallery.mark"), icon: "bookmark", attrs: { "data-local-save": true, "aria-pressed": "false" } })}</footer>
      </article>`
    : `<div class="mw-button-preview">
        ${renderButton({ label: say("common.control.save"), icon: "check", attrs: { "data-local-save": true, "aria-pressed": "false" } })}
        ${renderButton({ label: say("workbench.catalog-board.gallery.mark"), variant: "secondary", icon: "bookmark", attrs: { "data-local-toggle": true, "aria-pressed": "false" } })}
        ${renderButton({ label: say("workbench.catalog-board.studio.reset"), variant: "ghost", icon: "refresh", iconOnly: true, attrs: { "data-local-reset": true } })}
      </div>`;
  const options = kind === "document"
    ? group("type", ["sans", "serif", "mono"], "sans", value => `<b aria-hidden="true">Aa</b><small>${text(value)}</small>`)
      + group("density", ["compact", "regular", "roomy"], "regular")
    : group("size", ["small", "medium", "large"], "medium")
      + group("corner", ["4", "8", "12", "24"], "8", value => `<b style="border-top-left-radius:${value}px"></b>${value}`);
  return `<div class="mw-style-preview" data-style-preview="${kind}">
    <div class="mw-style-preview__canvas">${content}</div>
    <div class="mw-style-preview__tools">${options}${tones}</div>
  </div>`;
}
