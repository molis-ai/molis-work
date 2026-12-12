import { renderMenu, renderMenuGroup, renderMenuItem, renderToggleGroup } from "@molis-ai/molis-work-design-system";
import { escapeHtml, icon, renderButton, renderCheckbox, renderComposer, renderInput, renderSwitch, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { CatalogHref } from "./catalog.js";
import { composerLabelsIn } from "./catalog-composer.js";
import type { CatalogSay } from "./catalog-parts.js";

const words = (say: CatalogSay) => (key: string) => say(`workbench.catalog-board.studio.${key}`);

export function studioLinks(say: CatalogSay, href: CatalogHref): string {
  const text = words(say);
  const group = (key: string) => `<span>${escapeHtml(text(key))}</span>`;
  const link = (key: string, url: string) => `<a href="${escapeHtml(url)}">${escapeHtml(text(key))}</a>`;
  return `<div class="mw-board-links">
    ${group("basics")}
    ${link("button-link", href("controls", "button"))}
    ${link("input-link", href("controls", "field"))}
    ${link("nav-link", href("controls", "tabs"))}
    ${link("menu-link", href("feedback", "menu"))}
    ${link("feedback-link", href("feedback", "feedback"))}
    ${group("patterns")}
    ${link("task-link", href("composition", "composition"))}
    <a href="${escapeHtml(href("patterns", "arrival"))}">${escapeHtml(say("workbench.catalog-board.gallery.topic-arrival"))}</a>
    ${link("composer-link", href("controls", "composer"))}
    ${link("review-link", href("patterns", "compare-adopt-bar"))}
    ${group("styles")}
    ${link("palette", href("language", "palette"))}
    ${link("type-link", href("language", "typeface"))}
    <a href="${escapeHtml(href("composition", "composition-settings"))}">${escapeHtml(say("workbench.catalog-board.gallery.topic-composition-settings"))}</a>
  </div>`;
}

// The overview is an interactive composition of the same SDK controls as the chapters.
// Its edits, attachments and sends live only in this specimen.
export function studioOverview(say: CatalogSay, href: CatalogHref): string {
  const text = words(say);
  const label = (key: string) => escapeHtml(text(key));
  const sample = (key: string, url: string, body: string, selector: string) => `<div class="mw-board-part" data-part="${key}">
    <h3><a href="${escapeHtml(url)}">${label(key)}${icon("arrow")}</a></h3>
    ${body}
    <output data-measure="${selector}"></output>
  </div>`;
  const buttons = renderButton({ label: text("new"), variant: "primary", size: "md", icon: "plus", attrs: { "data-demo": "new" } })
    + renderButton({ label: text("preview"), variant: "secondary", size: "md", icon: "eye", attrs: { "data-demo": "preview" } })
    + renderButton({ label: say("workbench.context-toolbar.more"), variant: "ghost", size: "md", icon: "chevron-down", attrs: { "data-demo": "more", "aria-controls": "board-actions" } });
  const segment = renderToggleGroup({
    label: text("segment"),
    items: ["list", "board", "calendar"].map(value => ({ value, current: value === "list", label: text(value) })),
  });
  const composer = renderComposer({
    kind: "ai", labels: composerLabelsIn(say, say("workbench.common.assistant"), say("workbench.composer.next-boundary")),
    placeholder: say("workbench.catalog-composer.ask-the-assistant"), text: text("draft"),
    controls: [{ kind: "select", id: "mode", label: text("mode"), value: "auto", options: ["auto", "concise"].map(value => ({ value, label: text(value) })) }],
  });
  const item = (key: string, iconName: PluginIconName, shortcut: string) =>
    renderMenuItem({ label: text(key), iconName, shortcut, attrs: { "data-demo": key } });
  const menu = renderMenu({
    attrs: { id: "board-actions", "aria-label": text("menu") },
    items: renderMenuGroup({ items: item("rename", "edit", "R") + item("duplicate", "copy", "⌘ D") + item("move", "folder", "›") })
      + renderMenuGroup({ items: item("archive", "archive", "E") }),
  });
  const choices = renderCheckbox({ name: "pin", checked: true, label: text("pinned") }) + renderSwitch({ name: "reminder", checked: true, label: text("remind") });
  const row = (key: string, time: string) => `<div class="mw-board-task">
    ${renderCheckbox({ name: key, label: text(key) })}
    <button type="button" data-demo="date" data-day="${key === "refund" ? "tomorrow" : "today"}">${escapeHtml(time)}</button>
    <button type="button" data-demo="edit" aria-label="${label("rename")}">${icon("edit")}</button>
  </div>`;
  const todo = `<div class="mw-board-tasks">${row("review", "14:30")}${row("refund", text("tomorrow"))}</div>
    <p class="mw-board-empty">${label("empty")}</p>`;
  const action = (key: string, name: PluginIconName, iconOnly = false) =>
    renderButton({ label: text(key), icon: name, iconOnly, variant: "ghost", attrs: { "data-demo": key, title: text(key), "aria-label": text(key), ...(iconOnly ? {} : { "aria-pressed": "false" }) } });
  return `<main class="mw-catalog__overview" data-catalog-overview>
    <div class="mw-board-heading"><h2>${label("title")}</h2>${action("annotate", "tune")}${action("reset", "undo", true)}</div>
    <div class="mw-board-samples">
      ${sample("buttons", href("controls", "button"), `<div class="mw-catalog__row">${buttons}</div>`, ".mw-btn")}
      ${sample("segment", href("controls", "tabs"), segment, ".mw-toggle-group")}
      ${sample("compose", href("controls", "composer"), composer, ".mw-composer__box")}
      ${sample("menu", href("feedback", "menu"), menu, ".mw-menu")}
      ${sample("choice", href("controls", "groups"), `<div class="mw-catalog__row">${choices}</div>`, ".mw-check")}
      ${sample("tasks", href("lists", "rows"), todo, ".mw-board-task")}
    </div>
    <a class="mw-board-strip" href="${escapeHtml(href("language", "palette"))}">
      ${label("palette")}${icon("arrow")}<span>${STUDIO_COLORS.flat().map(([, token]) => `<i style="background:var(${token})"></i>`).join("")}</span>
    </a>
    <dialog class="mw-board-dialog" aria-labelledby="board-dialog-title">
      <form method="dialog"><h3 id="board-dialog-title"></h3>
        ${renderInput({ name: "task", placeholder: text("task-title"), attrs: { "aria-label": text("task-title") } })}
        <div data-task-preview></div>
        <div class="mw-catalog__row" data-projects>${["project-a", "project-b"].map(key => renderButton({ label: text(key), icon: "folder", variant: "secondary", attrs: { "data-demo": "project" } })).join("")}</div>
        <div class="mw-catalog__row">${renderButton({ label: say("common.control.cancel"), variant: "ghost", attrs: { "data-demo": "close" } })}${renderButton({ label: say("common.control.save"), type: "submit", size: "md" })}</div>
      </form>
    </dialog>
  </main>`;
}

const STUDIO_COLORS = [
  [["surface", "--paper"], ["soft", "--rail"], ["line", "--line-strong"], ["muted", "--muted"], ["ink", "--ink"]],
  [["selection", "--accent-soft"], ["accent", "--accent"], ["done", "--tone-done"], ["attention", "--tone-attention"], ["blocked", "--tone-blocked"]],
] as const;

export function paletteIntro(say: CatalogSay): string {
  const text = words(say);
  const formats = renderToggleGroup({ label: text("format"), items: ["HEX", "CSS"].map(value => ({ value, label: value, current: value === "HEX" })) });
  const label = (key: string) => escapeHtml(say(`workbench.catalog-board.gallery.${key}`));
  const rows = STUDIO_COLORS.map((colors, index) => `<div class="mw-board-ramp">
    <h3>${escapeHtml(text(index ? "signal" : "neutral"))}</h3>
    <div>${colors.map(([name, token]) => colorSample(token, text(name))).join("")}</div>
  </div>`);
  return `<div class="mw-ink-study">
    <div class="mw-color-paper">
      <div><span data-color-role></span><span data-color-reference></span></div>
      <button type="button" data-color-copy><span></span>${icon("copy")}</button>
    </div>
    <div class="mw-ink-example">
      <div><b>Aa</b><i></i><i></i><i></i></div>
      <div><strong>${label("memo")}</strong><span>${label("for-review")}</span></div>
    </div>
  </div>
  <div class="mw-board-format"><h3>${label("featured")}</h3>${formats}</div>
  <div class="mw-board-ramps">${rows.join("")}</div>
  <div class="mw-board-families">${["by-role", "tones", "marks"].map((key, i) => `<button type="button" data-family="${i}" aria-pressed="${!i}">${label(key)}</button>`).join("")}</div>`;
}

export function colorSample(token: string, name: string, role?: string, fill?: string): string {
  const chip = (color: string) => `<button type="button" data-color="${color}" aria-label="${escapeHtml(name)}" style="background:var(${color})">${icon("copy")}</button>`;
  return `<div class="mw-swatch">
    <div class="mw-board-paint">${chip(token)}${fill ? chip(fill) : ""}</div>
    <strong>${escapeHtml(name)}</strong>
    <code>${token}</code><code data-color-note></code>${role ? `<small>${escapeHtml(role)}</small>` : ""}
  </div>`;
}
