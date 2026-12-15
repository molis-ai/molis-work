import { escapeHtml, icon, renderButton, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { CatalogChapterId } from "./catalog.js";
import type { CatalogSay } from "./catalog-parts.js";

export const chapterIcons: Record<CatalogChapterId, PluginIconName> = {
  language: "text", composition: "columns", icons: "star", controls: "tune", feedback: "bell", lists: "rows",
  motion: "activity", display: "presentation", patterns: "board", platform: "message", workspace: "frame", shell: "panel",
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
  workspace: ["workspace-frame", "task-board record-tabs", "text-directory side-column", "resident-bar"],
  shell: ["navigation", "bar", "work-line"],
};

const TOPIC_LABELS: Record<string, string> = {
  arrival: "workbench.catalog-board.gallery.topic-arrival",
  compose: "workbench.catalog-board.gallery.topic-compose",
  "recovery-closures": "workbench.catalog-board.gallery.topic-recovery-closures",
  "compare-adopt-bar": "workbench.catalog-board.gallery.topic-compare-adopt-bar",
  "save-bar": "workbench.catalog-board.gallery.topic-save-bar",
  "skill-line": "workbench.catalog-board.gallery.topic-skill-line",
  palette: "workbench.catalog-board.gallery.topic-palette",
  typeface: "workbench.catalog-board.gallery.topic-typeface",
  craft: "workbench.catalog-board.gallery.topic-craft",
  language: "workbench.catalog-board.gallery.topic-language",
  conditions: "workbench.catalog-board.gallery.topic-conditions",
  composition: "workbench.catalog-board.gallery.topic-composition",
  "composition-settings": "workbench.catalog-board.gallery.topic-composition-settings",
  "composition-levels": "workbench.catalog-board.gallery.topic-composition-levels",
  "composition-budget": "workbench.catalog-board.gallery.topic-composition-budget",
  icons: "workbench.catalog-board.gallery.topic-icons",
  "status-ring": "workbench.catalog-board.gallery.topic-status-ring",
  "kind-mark": "workbench.catalog-board.gallery.topic-kind-mark",
  button: "workbench.catalog-board.gallery.topic-button",
  groups: "workbench.catalog-board.gallery.topic-groups",
  field: "workbench.catalog-board.gallery.topic-field",
  composer: "workbench.catalog-board.gallery.topic-composer",
  calendar: "workbench.catalog-board.gallery.topic-calendar",
  "platform-feedback": "workbench.catalog-board.gallery.topic-platform-feedback",
  overlay: "workbench.catalog-board.gallery.topic-overlay",
  "alert-actions": "workbench.catalog-board.gallery.topic-alert-actions",
  kept: "workbench.catalog-board.gallery.topic-kept",
  rows: "workbench.catalog-board.gallery.topic-rows",
  "list-stage": "workbench.catalog-board.gallery.topic-list-stage",
  "status-link": "workbench.catalog-board.gallery.topic-status-link",
  "item-group": "workbench.catalog-board.gallery.topic-item-group",
  "data-table": "workbench.catalog-board.gallery.topic-data-table",
  "settings-rows": "workbench.catalog-board.gallery.topic-settings-rows",
  reflow: "workbench.catalog-board.gallery.topic-reflow",
  motion: "workbench.catalog-board.gallery.topic-motion",
  foundation: "workbench.catalog-board.gallery.topic-foundation",
  charts: "workbench.catalog-board.gallery.topic-charts",
  "before-after": "workbench.catalog-board.gallery.topic-before-after",
  "content-states": "workbench.catalog-board.gallery.topic-content-states",
  widths: "workbench.catalog-board.gallery.topic-widths",
  "presentation-forms": "workbench.catalog-board.gallery.topic-presentation-forms",
  "subtask-conversation": "workbench.catalog-board.gallery.topic-subtask-conversation",
  interaction: "workbench.catalog-board.gallery.topic-interaction",
  "service-connections": "workbench.catalog-board.gallery.topic-service-connections",
  "install-sheet": "workbench.catalog-board.gallery.topic-install-sheet",
  collab: "workbench.catalog-board.gallery.topic-collab",
  "workspace-frame": "workbench.catalog-board.gallery.topic-workspace-frame",
  "task-board": "workbench.catalog-board.gallery.topic-task-board",
  "text-directory": "workbench.catalog-board.gallery.topic-text-directory",
  "resident-bar": "workbench.catalog-board.gallery.topic-resident-bar",
  navigation: "workbench.catalog-board.gallery.topic-navigation",
  bar: "workbench.catalog-board.gallery.topic-bar",
  "work-line": "workbench.catalog-board.gallery.topic-work-line",
};

export function topicNav(chapter: CatalogChapterId, title: string, entries: readonly { id: string; title: string }[], say: CatalogSay): string {
  const remaining = new Set(entries.map(entry => entry.id));
  const tab = (ids: string[], label: string) => `<a href="#${ids[0]}" data-topic="${ids.join(" ")}">${label}</a>`;
  const tabs = topics[chapter].map(group => {
    const ids = group.split(" ");
    const label = escapeHtml(say(TOPIC_LABELS[ids[0]!]!));
    const present = ids.filter(id => remaining.delete(id));
    return present.length ? tab(present, label) : "";
  });
  // Host extensions remain reachable even when no group has been curated yet.
  for (const entry of entries) if (remaining.has(entry.id)) tabs.push(tab([entry.id], entry.title));
  return `<button type="button" data-expand-gallery aria-pressed="false">${icon("rows")}<span>${escapeHtml(say("workbench.catalog-board.gallery.expand"))}</span></button>
    <nav class="mw-topics" aria-label="${escapeHtml(title)}">${tabs.join("")}</nav>`;
}

export function welcomeSteps(say: CatalogSay): string {
  const step = (key: string, i: number) => `<button type="button" data-welcome-step="${i}">${escapeHtml(key)}</button>`;
  return `<div class="mw-walkthrough" data-walkthrough>
    <nav aria-label="${escapeHtml(say("workbench.catalog-board.gallery.topic-arrival"))}">${[say("workbench.catalog-board.gallery.start"), say("workbench.catalog-board.gallery.materials"), say("workbench.catalog-board.gallery.brief")].map(step).join("")}</nav>
    <div class="mw-walkthrough__scene"><p>${escapeHtml(say("workbench.catalog-board.gallery.intro"))}</p><h3>${escapeHtml(say("workbench.catalog-board.gallery.files"))}</h3></div>
    <div class="mw-walkthrough__actions">
      ${renderButton({ label: say("workbench.catalog-board.gallery.back"), variant: "ghost", icon: "chevron-left", attrs: { "data-welcome-back": true } })}
      ${renderButton({ label: say("workbench.catalog-board.ds.arrival-continue"), variant: "primary", icon: "arrow", size: "lg", attrs: { "data-welcome-next": true } })}
      ${renderButton({ label: say("workbench.catalog-board.gallery.reset"), variant: "secondary", icon: "refresh", attrs: { "data-welcome-reset": true } })}
    </div>
  </div>`;
}

// The inspector changes a local sample. Neither the skin nor the mounted workbench is written to.
export function stylePreview(say: CatalogSay, kind: "document" | "button"): string {
  const labels: Record<string, string> = {
    emphasis: "workbench.catalog-board.gallery.emphasis",
    ink: "workbench.catalog-board.gallery.ink",
    indigo: "workbench.catalog-board.gallery.indigo",
    blue: "workbench.catalog-board.gallery.blue",
    mint: "workbench.catalog-board.gallery.mint",
    purple: "workbench.catalog-board.gallery.purple",
    rose: "workbench.catalog-board.gallery.rose",
    type: "workbench.catalog-board.gallery.type",
    sans: "workbench.catalog-board.gallery.sans",
    serif: "workbench.catalog-board.gallery.serif",
    mono: "workbench.catalog-board.gallery.mono",
    density: "workbench.catalog-board.gallery.density",
    compact: "workbench.catalog-board.gallery.compact",
    regular: "workbench.catalog-board.gallery.regular",
    roomy: "workbench.catalog-board.gallery.roomy",
    size: "workbench.catalog-board.gallery.size",
    small: "workbench.catalog-board.gallery.small",
    medium: "workbench.catalog-board.gallery.medium",
    large: "workbench.catalog-board.gallery.large",
    corner: "workbench.catalog-board.gallery.corner",
  };
  const text = (id: string) => escapeHtml(say(labels[id]!));
  const group = (name: string, values: string[], selected: string, face = text) => `<div class="mw-tuning" role="group" aria-label="${text(name)}" data-tuning="${name}">
    <span>${text(name)}</span><div>${values.map(value => `<button type="button" data-choice="${value}" title="${name === "corner" ? value + " px" : text(value)}" aria-pressed="${value === selected}">${face(value)}</button>`).join("")}</div>
  </div>`;
  const tones = group("emphasis", ["ink", "indigo", "blue", "mint", "purple", "rose"], "ink",
    value => `<i style="--pigment:var(--${value === "ink" ? "ink" : "hue-" + (value === "rose" ? "pink" : value)})" aria-hidden="true"></i><span class="mw-sr-only">${text(value)}</span>`);
  const content = kind === "document"
    ? `<article class="mw-paper-preview"><div><span>${escapeHtml(say("workbench.catalog-board.gallery.design"))}</span><span>${escapeHtml(say("workbench.catalog-board.gallery.for-review"))}</span></div>
        <h3>${escapeHtml(say("workbench.catalog-board.gallery.memo"))}</h3><p>${escapeHtml(say("workbench.catalog-board.gallery.excerpt"))}</p>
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
