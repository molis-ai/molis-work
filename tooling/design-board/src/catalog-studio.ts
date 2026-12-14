import { renderMenu, renderMenuGroup, renderMenuItem, renderToggleGroup } from "@molis-ai/molis-work-design-system";
import { escapeHtml, icon, renderButton, renderCheckbox, renderComposer, renderInput, renderSwitch, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { CatalogHref } from "./catalog.js";
import { composerLabelsIn } from "./catalog-composer.js";
import type { CatalogSay } from "./catalog-parts.js";

export function studioLinks(say: CatalogSay, href: CatalogHref): string {
  const group = (key: string) => `<span>${escapeHtml(say(key))}</span>`;
  const link = (key: string, url: string) => `<a href="${escapeHtml(url)}">${escapeHtml(say(key))}</a>`;
  return `<div class="mw-board-links">
    ${group("workbench.catalog-board.studio.basics")}
    ${link("workbench.catalog-board.studio.button-link", href("controls", "button"))}
    ${link("workbench.catalog-board.studio.input-link", href("controls", "field"))}
    ${link("workbench.catalog-board.studio.nav-link", href("controls", "tabs"))}
    ${link("workbench.catalog-board.studio.menu-link", href("feedback", "menu"))}
    ${link("workbench.catalog-board.studio.feedback-link", href("feedback", "feedback"))}
    ${group("workbench.catalog-board.studio.patterns")}
    ${link("workbench.catalog-board.studio.task-link", href("composition", "composition"))}
    <a href="${escapeHtml(href("patterns", "arrival"))}">${escapeHtml(say("workbench.catalog-board.gallery.topic-arrival"))}</a>
    ${link("workbench.catalog-board.studio.composer-link", href("controls", "composer"))}
    ${link("workbench.catalog-board.studio.review-link", href("patterns", "compare-adopt-bar"))}
    ${group("workbench.catalog-board.studio.styles")}
    ${link("workbench.catalog-board.studio.palette", href("language", "palette"))}
    ${link("workbench.catalog-board.studio.type-link", href("language", "typeface"))}
    <a href="${escapeHtml(href("composition", "composition-settings"))}">${escapeHtml(say("workbench.catalog-board.gallery.topic-composition-settings"))}</a>
  </div>`;
}

// The overview is an interactive composition of the same SDK controls as the chapters.
// Its edits, attachments and sends live only in this specimen.
export function studioOverview(say: CatalogSay, href: CatalogHref): string {
  const labels = {
    buttons: "workbench.catalog-board.studio.buttons",
    segment: "workbench.catalog-board.studio.segment",
    compose: "workbench.catalog-board.studio.compose",
    menu: "workbench.catalog-board.studio.menu",
    choice: "workbench.catalog-board.studio.choice",
    tasks: "workbench.catalog-board.studio.tasks",
    list: "workbench.catalog-board.studio.list",
    board: "workbench.catalog-board.studio.board",
    calendar: "workbench.catalog-board.studio.calendar",
    auto: "workbench.catalog-board.studio.auto",
    concise: "workbench.catalog-board.studio.concise",
    rename: "workbench.catalog-board.studio.rename",
    duplicate: "workbench.catalog-board.studio.duplicate",
    move: "workbench.catalog-board.studio.move",
    archive: "workbench.catalog-board.studio.archive",
    review: "workbench.catalog-board.studio.review",
    refund: "workbench.catalog-board.studio.refund",
    annotate: "workbench.catalog-board.studio.annotate",
    reset: "workbench.catalog-board.studio.reset",
  } as const;
  type LabelId = keyof typeof labels;
  const label = (id: LabelId) => escapeHtml(say(labels[id]));
  const sample = (key: LabelId, url: string, body: string, selector: string) => `<div class="mw-board-part" data-part="${key}">
    <h3><a href="${escapeHtml(url)}">${label(key)}${icon("arrow")}</a></h3>
    ${body}
    <output data-measure="${selector}"></output>
  </div>`;
  const buttons = renderButton({ label: say("workbench.catalog-board.studio.new"), variant: "primary", size: "md", icon: "plus", attrs: { "data-demo": "new" } })
    + renderButton({ label: say("workbench.catalog-board.studio.preview"), variant: "secondary", size: "md", icon: "eye", attrs: { "data-demo": "preview" } })
    + renderButton({ label: say("workbench.context-toolbar.more"), variant: "ghost", size: "md", icon: "chevron-down", attrs: { "data-demo": "more", "aria-controls": "board-actions" } });
  const segment = renderToggleGroup({
    label: say("workbench.catalog-board.studio.segment"),
    items: (["list", "board", "calendar"] as const).map(value => ({ value, current: value === "list", label: say(labels[value]) })),
  });
  const composer = renderComposer({
    kind: "ai", labels: composerLabelsIn(say, say("workbench.common.assistant"), say("workbench.composer.next-boundary")),
    placeholder: say("workbench.catalog-composer.ask-the-assistant"), text: say("workbench.catalog-board.studio.draft"),
    controls: [{ kind: "select", id: "mode", label: say("workbench.catalog-board.studio.mode"), value: "auto", options: (["auto", "concise"] as const).map(value => ({ value, label: say(labels[value]) })) }],
  });
  const item = (key: LabelId, iconName: PluginIconName, shortcut: string) =>
    renderMenuItem({ label: say(labels[key]), iconName, shortcut, attrs: { "data-demo": key } });
  const menu = renderMenu({
    attrs: { id: "board-actions", "aria-label": say("workbench.catalog-board.studio.menu") },
    items: renderMenuGroup({ items: item("rename", "edit", "R") + item("duplicate", "copy", "⌘ D") + item("move", "folder", "›") })
      + renderMenuGroup({ items: item("archive", "archive", "E") }),
  });
  const choices = renderCheckbox({ name: "pin", checked: true, label: say("workbench.catalog-board.studio.pinned") }) + renderSwitch({ name: "reminder", checked: true, label: say("workbench.catalog-board.studio.remind") });
  const row = (key: LabelId, time: string) => `<div class="mw-board-task">
    ${renderCheckbox({ name: key, label: say(labels[key]) })}
    <button type="button" data-demo="date" data-day="${key === "refund" ? "tomorrow" : "today"}">${escapeHtml(time)}</button>
    <button type="button" data-demo="edit" aria-label="${label("rename")}">${icon("edit")}</button>
  </div>`;
  const todo = `<div class="mw-board-tasks">${row("review", "14:30")}${row("refund", say("workbench.catalog-board.studio.tomorrow"))}</div>
    <p class="mw-board-empty">${escapeHtml(say("workbench.catalog-board.studio.empty"))}</p>`;
  const action = (key: LabelId, name: PluginIconName, iconOnly = false) =>
    renderButton({ label: say(labels[key]), icon: name, iconOnly, variant: "ghost", attrs: { "data-demo": key, title: say(labels[key]), "aria-label": say(labels[key]), ...(iconOnly ? {} : { "aria-pressed": "false" }) } });
  return `<main class="mw-catalog__overview" data-catalog-overview>
    <div class="mw-board-heading"><h2>${escapeHtml(say("workbench.catalog-board.studio.title"))}</h2>${action("annotate", "tune")}${action("reset", "undo", true)}</div>
    <div class="mw-board-samples">
      ${sample("buttons", href("controls", "button"), `<div class="mw-catalog__row">${buttons}</div>`, ".mw-btn")}
      ${sample("segment", href("controls", "tabs"), segment, ".mw-toggle-group")}
      ${sample("compose", href("controls", "composer"), composer, ".mw-composer__box")}
      ${sample("menu", href("feedback", "menu"), menu, ".mw-menu")}
      ${sample("choice", href("controls", "groups"), `<div class="mw-catalog__row">${choices}</div>`, ".mw-check")}
      ${sample("tasks", href("lists", "rows"), todo, ".mw-board-task")}
    </div>
    <a class="mw-board-strip" href="${escapeHtml(href("language", "palette"))}">
      ${escapeHtml(say("workbench.catalog-board.studio.palette"))}${icon("arrow")}<span>${STUDIO_COLORS.flat().map(([, token]) => `<i style="background:var(${token})"></i>`).join("")}</span>
    </a>
    <dialog class="mw-board-dialog" aria-labelledby="board-dialog-title">
      <form method="dialog"><h3 id="board-dialog-title"></h3>
        ${renderInput({ name: "task", placeholder: say("workbench.catalog-board.studio.task-title"), attrs: { "aria-label": say("workbench.catalog-board.studio.task-title") } })}
        <div data-task-preview></div>
        <div class="mw-catalog__row" data-projects>${[say("workbench.catalog-board.studio.project-a"), say("workbench.catalog-board.studio.project-b")].map(label => renderButton({ label, icon: "folder", variant: "secondary", attrs: { "data-demo": "project" } })).join("")}</div>
        <div class="mw-catalog__row">${renderButton({ label: say("common.control.cancel"), variant: "ghost", attrs: { "data-demo": "close" } })}${renderButton({ label: say("common.control.save"), type: "submit", size: "md" })}</div>
      </form>
    </dialog>
  </main>`;
}

const COLOR_LABELS = {
  surface: "workbench.catalog-board.studio.surface",
  soft: "workbench.catalog-board.studio.soft",
  line: "workbench.catalog-board.studio.line",
  muted: "workbench.catalog-board.studio.muted",
  ink: "workbench.catalog-board.studio.ink",
  selection: "workbench.catalog-board.studio.selection",
  accent: "workbench.catalog-board.studio.accent",
  done: "workbench.catalog-board.studio.done",
  attention: "workbench.catalog-board.studio.attention",
  blocked: "workbench.catalog-board.studio.blocked",
} as const;
const STUDIO_COLORS = [
  [["surface", "--paper"], ["soft", "--rail"], ["line", "--line-strong"], ["muted", "--muted"], ["ink", "--ink"]],
  [["selection", "--accent-soft"], ["accent", "--accent"], ["done", "--tone-done"], ["attention", "--tone-attention"], ["blocked", "--tone-blocked"]],
] as const;

export function paletteIntro(say: CatalogSay): string {
  const formats = renderToggleGroup({ label: say("workbench.catalog-board.studio.format"), items: ["HEX", "CSS"].map(value => ({ value, label: value, current: value === "HEX" })) });
  const rows = STUDIO_COLORS.map((colors, index) => `<div class="mw-board-ramp">
    <h3>${escapeHtml(say(index ? "workbench.catalog-board.studio.signal" : "workbench.catalog-board.studio.neutral"))}</h3>
    <div>${colors.map(([name, token]) => colorSample(token, say(COLOR_LABELS[name]))).join("")}</div>
  </div>`);
  return `<div class="mw-ink-study">
    <div class="mw-color-paper">
      <div><span data-color-role></span><span data-color-reference></span></div>
      <button type="button" data-color-copy><span></span>${icon("copy")}</button>
    </div>
    <div class="mw-ink-example">
      <div><b>Aa</b><i></i><i></i><i></i></div>
      <div><strong>${escapeHtml(say("workbench.catalog-board.gallery.memo"))}</strong><span>${escapeHtml(say("workbench.catalog-board.gallery.for-review"))}</span></div>
    </div>
  </div>
  <div class="mw-board-format"><h3>${escapeHtml(say("workbench.catalog-board.gallery.featured"))}</h3>${formats}</div>
  <div class="mw-board-ramps">${rows.join("")}</div>
  <div class="mw-board-families">${[say("workbench.catalog-board.gallery.by-role"), say("workbench.catalog-board.gallery.tones"), say("workbench.catalog-board.gallery.marks")].map((name, i) => `<button type="button" data-family="${i}" aria-pressed="${!i}">${escapeHtml(name)}</button>`).join("")}</div>`;
}

export function colorSample(token: string, name: string, role?: string, fill?: string): string {
  const chip = (color: string) => `<button type="button" data-color="${color}" aria-label="${escapeHtml(name)}" style="background:var(${color})">${icon("copy")}</button>`;
  return `<div class="mw-swatch">
    <div class="mw-board-paint">${chip(token)}${fill ? chip(fill) : ""}</div>
    <strong>${escapeHtml(name)}</strong>
    <code>${token}</code><code data-color-note></code>${role ? `<small>${escapeHtml(role)}</small>` : ""}
  </div>`;
}
