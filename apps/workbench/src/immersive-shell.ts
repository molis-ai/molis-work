import { PLUGIN_MARKET_CATEGORIES, type PluginMarketCategory } from "@molis-ai/molis-work-contracts/platform/plugin";
import { UI_VIEW_GROUPS } from "@molis-ai/molis-work-contracts/platform/ui";
import { listArg, t as uiText, icon as glyph, renderButton, renderMenuItem, renderPluginIconImg, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import { extendPluginIds, hostSurfaceEntries, islandEntries, pluginMarketCards, railEntries, pluginStageSummaries, type PluginMarketCard } from "./plugin-catalog.js";
import type { PluginDirectory } from "./plugin-directory.js";
import { renderBarCircles, renderToggleGroup } from "@molis-ai/molis-work-design-system";
import { renderAssistantDock } from "./assistant-dock.js";
import { renderJotPanel } from "./project-home.js";
import { renderWorkLine } from "./work-line-parts.js";
import { renderSideTools, type SideTab, type SideViews } from "./side-panel.js";
import { platformPickerHints } from "./platform-surfaces.js";

export interface ImmersiveShellPrimitives {
  readText(value: string): string;
  escapeHtml(value: unknown): string;
  icon(name: PluginIconName): string;
}

/**
 * Navigation comes from the Plugin catalog's Manifests, not from a list kept
 * here. Adding a Plugin must never mean editing the shell. A plugin's work
 * surface is its id, Goals' too (T-114).
 */

function renderPluginGlyph(icon: ImmersiveShellPrimitives["icon"], plugin: { glyph: PluginIconName; icon_svg_data_uri?: string }): string {
  if (plugin.icon_svg_data_uri) {
    const img = renderPluginIconImg(plugin.icon_svg_data_uri, "mw-plugin-svg-icon");
    if (img) return img;
  }
  return icon(plugin.glyph);
}

function directoryPlugins(directory: PluginDirectory, enabled: readonly string[]) {
  return railEntries(enabled, directory).map(entry => ({
    id: entry.id,
    surface: entry.surface,
    label: entry.label,
    glyph: entry.glyph as PluginIconName,
    ...(entry.icon_svg_data_uri ? { icon_svg_data_uri: entry.icon_svg_data_uri } : {}),
    group: entry.group,
    rail: entry.rail,
    ...(entry.platform ? { platform: true as const } : {}),
  }));
}

function pluginLink(
  { icon, escapeHtml }: ImmersiveShellPrimitives,
  rawPlugin: { id: string; surface: string; label: string; glyph: PluginIconName; icon_svg_data_uri?: string; hint?: string; platform?: true },
  suffix = "",
): string {
  // A name a Manifest declares is text from its publisher: it is escaped where it is written into the page.
  const plugin = { ...rawPlugin, label: escapeHtml(rawPlugin.label) };
  const aria = plugin.id === "home"
    ? ` aria-label="${plugin.label}"`
    : ` aria-label="${uiText("workbench.immersive-shell.switch-plugin-name", { name: rawPlugin.label })}"`;
  // One line under the name says what the person gets there (the switcher shows it; the Dock does not).
  const hint = plugin.hint ? `<small class="plugin-rail-hint">${escapeHtml(plugin.hint)}</small>` : "";
  return `<button class="plugin-rail-item" type="button" data-plugin-id="${plugin.id}" data-work-surface-open="${plugin.surface}"${aria} title="${plugin.label}">${renderPluginGlyph(icon, plugin)}<span>${plugin.label}</span>${hint}${suffix}</button>`;
}

function islandPlugins(directory: PluginDirectory, enabled: readonly string[]) {
  return islandEntries(enabled, directory).map(entry => ({
    id: entry.id,
    surface: entry.surface,
    label: entry.label,
    glyph: entry.glyph as PluginIconName,
    ...(entry.icon_svg_data_uri ? { icon_svg_data_uri: entry.icon_svg_data_uri } : {}),
    group: entry.group,
    rail: entry.rail,
    ...(entry.platform ? { platform: true as const } : {}),
  }));
}

/**
 * The plugin keys that go when one goes: `id` plus every member that requires something already going (`requires`, V10). The Projects
 * service applies the same closure on removal, so the Dock and the market both say it from the directory alone.
 */
function dependentPlugins(id: string, members: ReadonlySet<string> | readonly string[], requiresOf: (id: string) => readonly string[]): string[] {
  const going = new Set([id]);
  for (let changed = true; changed;) {
    changed = false;
    for (const other of members) if (!going.has(other) && requiresOf(other).some(companion => going.has(companion))) { going.add(other); changed = true; }
  }
  going.delete(id);
  return [...going];
}

/**
 * Every plugin a space could have, once, as a tile of the 插件 circle's panel (decision 101; docs/design/whole-product `plug`): the
 * ones in use first, the person's pinned ones leading; one not added yet shows once it is looked for, with the button that adds
 * it in place. Each tile carries the same two small buttons, shown on the rows a search leaves: open it beside what shows, and
 * add it to or remove it from this space. The client changes a tile's state in place, so the markup is the same in both states.
 * Entries come from the Manifests; adding a Plugin never edits the shell. The market and the studio are not tiles here
 * (`renderPickerExtend`): they are ways to get one.
 */
export function renderPluginRail(
  primitives: ImmersiveShellPrimitives,
  enabled: readonly string[],
  directory: PluginDirectory = [],
  canManagePlugins = true,
  pinned?: readonly string[],
): string {
  const { icon, escapeHtml } = primitives;
  const have = new Set(enabled);
  const extendIds = extendPluginIds(directory);
  const cards = pluginMarketCards(directory);
  const directoryAddable = directory
    .filter(entry => entry.ui.views.some(view => view.slot === "navigator" || view.slot === "island" || view.slot === "stage"))
    .map(entry => entry.plugin_id);
  const addable = [...new Set([...cards.map(card => card.id), ...directoryAddable])].filter(id => !have.has(id) && !extendIds.has(id));
  const everyone = [...enabled, ...addable];
  const entries = directoryPlugins(directory, everyone);
  const islands = islandPlugins(directory, everyone);
  const summaries = pluginStageSummaries(directory);
  // A summary is the Plugin's own text, so it is English in that Plugin's own words and nobody else's.
  const hints: Record<string, string> = { ...Object.fromEntries(Object.entries(summaries).map(([id, { summary }]) => [id, summary])), ...platformPickerHints() };
  const names = new Map<string, string>([...entries, ...islands].map(plugin => [plugin.id, plugin.label]));
  const sitesOf = new Map(cards.map(card => [card.id, card.sites]));
  const zoned = (html: string, zone: string) => html.replace("<button ", `<button data-rail-zone="${zone}" `).replace("<a ", `<a data-rail-zone="${zone}" `);
  const link = (plugin: { id: string; surface: string; label: string; glyph: PluginIconName; icon_svg_data_uri?: string; hint?: string; platform?: true }, zone: string, suffix = "") =>
    zoned(pluginLink(primitives, { ...plugin, hint: plugin.hint ?? hints[plugin.surface] }, suffix), zone);
  // What adding one adds with it, and what removing one takes with it (the Projects service applies both, so the tile says so). Both
  // read the Host's marks on the directory (W5-02 B1); the Host's own registry decides, whatever the page says.
  const marks = new Map(directory.map(entry => [entry.plugin_id, entry]));
  const companionsOf = (id: string): readonly string[] => marks.get(id)?.companions ?? [];
  const alongWith = (id: string): string[] => companionsOf(id).filter(other => other !== id && !have.has(other));
  const requiresOf = (id: string): readonly string[] => marks.get(id)?.requires ?? companionsOf(id);
  const dependentsOf = (id: string): string[] => dependentPlugins(id, have, requiresOf);
  // Members that only turn on with it (an optional dependency) stay when it goes, without what it gave them: the removal names them as affected.
  const affectedBy = (id: string, going: readonly string[]): string[] => [...have].filter(other => other !== id && !going.includes(other)
    && [id, ...going].some(gone => companionsOf(other).includes(gone)));
  const named = (ids: readonly string[]) => ids.map(id => names.get(id) ?? id).join("|");
  // A removal names what it takes with it, each with the reason that plugin gave for depending on this one, when it worded one for every language.
  const namedDependents = (id: string, ids: readonly string[]) => ids.map(other => {
    const name = names.get(other) ?? other, reason = marks.get(other)?.dependency_reasons?.[marks.get(id)?.plugin_id ?? ""];
    return (reason ? uiText.text("workbench.immersive-shell.dependent-with-reason", { name, reason }) : name).replaceAll("|", " ");
  }).join("|");
  // 「在旁边打开」: the pointer's way to what ⌥↵ on the tile does (PFG-23). Every tile has it, so adding or removing a plugin
  // changes no markup; it answers only for a plugin of the project.
  const besideButton = (plugin: { surface: string; label: string }, owned: boolean) => renderButton({ variant: "secondary", size: "sm", icon: "columns", iconOnly: true, className: "rail-beside", disabled: !owned,
    label: uiText.text("workbench.immersive-shell.open-beside-name", { name: plugin.label }), attrs: { "data-rail-beside": plugin.surface, title: uiText.text("workbench.immersive-shell.open-beside") } });
  // One button, two states: a plus while the plugin is not in the project, a red trash can once it is. Both glyphs are in the
  // button, so a change of state is the tile's class and nothing more; the stylesheet shows the one that fits.
  const toggleButton = (plugin: { id: string; label: string }, owned: boolean, along: readonly string[]) => {
    const sites = sitesOf.get(plugin.id) ?? [];
    const alongNote = along.length ? uiText.text("workbench.immersive-shell.adding-also-adds-list", { list: listArg(along.map(id => names.get(id) ?? id)) }) : "";
    // What adding it will not bring although it depends on it: an addable plugin cannot add them for it (RAC-1315).
    const needed = owned ? [] : addable.filter(id => id !== plugin.id && companionsOf(id).includes(plugin.id));
    const dependNote = needed.length ? uiText.text("workbench.immersive-shell.plugins-that-depend-not-added-list", { list: listArg(needed.map(id => names.get(id) ?? id)) }) : "";
    const button = renderButton({ variant: owned ? "secondary" : "primary", size: "sm", icon: "plus", iconOnly: true, className: "plugin-toggle", disabled: !canManagePlugins,
      label: uiText.text(owned ? "workbench.immersive-shell.remove-name" : "workbench.immersive-shell.add-name", { name: plugin.label }),
      attrs: { "data-plugin-toggle": plugin.id, "data-state": owned ? "added" : "available",
        title: !canManagePlugins ? uiText.text("common.error.team-policy-denied") : owned ? uiText.text("workbench.immersive-shell.turn-off-project-its-data-stays-comes-back") : `${uiText.text("workbench.immersive-shell.add-project")}${alongNote}${dependNote}${sites.length ? uiText.text("workbench.immersive-shell.uses-side-panel-browser-sites", { sites: listArg(sites) }) : ""}` } });
    return button.replace(glyph("plus"), glyph("plus", "plugin-toggle-add") + glyph("trash", "plugin-toggle-remove"));
  };
  // The second line a removal asks in (navigation-presentation.ts).
  const mark = `<small class="plugin-rail-confirm" aria-hidden="true"></small>`;
  const tile = (plugin: { id: string; surface: string; label: string; glyph: PluginIconName; icon_svg_data_uri?: string; platform?: true; group?: string | null }, zone: string) => {
    // Platform surfaces (Artifacts, Sessions) are always openable without a membership toggle; every plugin (built-in or external) shares partition membership equally.
    const platform = plugin.platform === true;
    const owned = platform || have.has(plugin.id);
    const label = escapeHtml(plugin.label);
    const along = owned ? [] : alongWith(plugin.id), dependents = owned ? dependentsOf(plugin.id) : [], affected = owned ? affectedBy(plugin.id, dependents) : [];
    const hint = hints[plugin.surface] ? `<small class="plugin-rail-hint">${escapeHtml(hints[plugin.surface])}</small>` : "";
    const main = owned ? link(plugin, zone, mark)
      : `<button class="plugin-rail-item" type="button" data-rail-zone="${zone}" aria-disabled="true" tabindex="-1" aria-label="${uiText("workbench.immersive-shell.name-not-added", { name: plugin.label })}">${renderPluginGlyph(icon, plugin)}<span>${label}</span>${hint}${mark}</button>`;
    // The tile carries the group its view declares.
    return `<div class="plugin-rail-tile${owned ? "" : " is-available"}" data-plugin-tile="${plugin.id}"${plugin.group ? ` data-rail-group="${plugin.group}"` : ""}${along.length ? ` data-along="${escapeHtml(named(along))}"` : ""}${dependents.length ? ` data-dependents="${escapeHtml(namedDependents(plugin.id, dependents))}"` : ""}${affected.length ? ` data-affected="${escapeHtml(namedDependents(plugin.id, affected))}"` : ""}>${main}<span class="plugin-rail-ops" role="group" aria-label="${label}">${besideButton(plugin, owned)}${platform ? "" : toggleButton(plugin, owned, along)}</span></div>`;
  };
  // When user navigation pins are supplied (including an empty array after unpinning all), they alone decide the pinned
  // `core` zone in the user's chosen order for built-in and external plugins alike; without them, views declaring `rail: "core"` seed it equally.
  const nonExtend = [...islands, ...entries].filter(plugin => plugin.rail !== "extend");
  let coreEntries: typeof nonExtend;
  let tools: typeof nonExtend;
  if (pinned !== undefined) {
    const byId = new Map<string, (typeof nonExtend)[number]>();
    for (const plugin of nonExtend) if (!byId.has(plugin.id)) byId.set(plugin.id, plugin);
    const pinnedSet = new Set<string>();
    coreEntries = [];
    for (const id of pinned) {
      if (pinnedSet.has(id)) continue;
      const found = byId.get(id);
      if (!found) continue;
      pinnedSet.add(id);
      coreEntries.push(found);
    }
    tools = nonExtend.filter(plugin => !pinnedSet.has(plugin.id));
  } else {
    coreEntries = entries.filter(plugin => plugin.rail === "core");
    tools = nonExtend.filter(plugin => plugin.rail === null);
  }
  const core = coreEntries.map(plugin => tile(plugin, "core")).join("");
  const grouped = UI_VIEW_GROUPS.map(group => tools.filter(plugin => plugin.group === group).map(plugin => tile(plugin, "tool")).join("")).join("");
  const other = tools.filter(plugin => plugin.group === null).map(plugin => tile(plugin, "tool")).join("");
  return `<nav class="plugin-rail" data-plugin-strip aria-label="${uiText("workbench.immersive-shell.project-entries")}"><div class="plugin-rail-items">${core}${grouped}${other}</div></nav>`;
}

/**
 * 「全部插件」 and 「自己做一个」, the two ways to get more plugins, at the foot of the plugin panel. The group keeps
 * `data-global-menu`, which the client finds them by.
 */
export function renderPickerExtend(_primitives: ImmersiveShellPrimitives, enabled: readonly string[], hostSurfaces = false, directory: PluginDirectory = []): string {
  const row = (plugin: { id: string; surface: string; label: string; glyph: PluginIconName }, suffix = "") =>
    renderMenuItem({ label: plugin.label, iconName: plugin.glyph, attrs: { "data-plugin-id": plugin.id, "data-work-surface-open": plugin.surface, role: false } })
      .replace(/<\/button>$/, `${suffix}</button>`);
  // The platform's own surfaces with an extend place (the plugin studio, 47-1 C) are in every project, beside the market, read from
  // their declarations like a plugin's; nobody turns them on.
  const hosted = hostSurfaces ? hostSurfaceEntries().filter(entry => entry.rail === "extend") : [];
  const builder = [...directoryPlugins(directory, enabled).filter(plugin => plugin.rail === "extend"), ...hosted]
    .map(plugin => row({ ...plugin, glyph: plugin.glyph as PluginIconName })).join("");
  const market = row({ id: "market", surface: "market", label: uiText.text("workbench.plugin-panel.all"), glyph: "grid" },
    `<small data-plugin-panel-left></small><b class="plugin-rail-update-count" data-market-update-count hidden aria-live="polite"></b>`);
  return `<div class="plugin-panel-extend" data-global-menu role="group" aria-label="${uiText("workbench.immersive-shell.get-build-plugins")}">${market}${builder}</div>`;
}

/** What the bottom bar needs of the page besides the composer: the space and its neighbours, the plugins, the right side's views. */
export interface BottomBarNavigation {
  readonly rail: string; readonly enabled: readonly string[];
  /** The 项目 circle's panel (settings-navigation.ts `renderProjectPanel`). */
  readonly projects: string;
  /** The rows the 你 circle's menu carries besides the account's own (settings-directory.ts `renderPersonalMenuItems`). */
  readonly personal: string;
  /** The platform's own surfaces (the plugin studio) get their row beside the market (47-1 C); the shell page always gives them. */
  readonly hostSurfaces?: boolean;
  readonly directory?: PluginDirectory;
  readonly projectId: string | undefined;
}

/**
 * The foot of the workbench (decision 101; docs/design/whole-product): what is at hand all the time. Left of the input three
 * circles — you, the project, the plugins — each opening its panel from itself; the one input (the resident Assistant, whose
 * conversation opens above it) with the circle that says how things stand; right of it the tools that open a block beside the
 * work (side-panel.ts). A circle's panel is drawn here, closed, and opened by browser/shell/bar-menus.ts.
 */
export function renderWorkbenchBar(primitives: ImmersiveShellPrimitives, parts: { sideTabs?: readonly SideTab[]; sideViews?: SideViews; nav?: BottomBarNavigation } = {}): string {
  const { icon } = primitives, { nav } = parts;
  const personalSpace = nav?.projectId === "personal";
  const projectPanel = nav?.projectId && !personalSpace ? ' data-project-panel="matters"' : " data-project-panel";
  const opens = (panel: string) => ({ "data-bar-menu": panel, "aria-expanded": "false", "aria-controls": `bar-panel-${panel}` });
  const you = uiText.text("workbench.bar.you"), project = uiText.text("workbench.bar.project"), plugins = uiText.text("workbench.bar.plugins"), publish = uiText.text("workbench.publishing.waiting");
  const circles = renderBarCircles({ label: uiText.text("workbench.bar.circles"), items: [
    { icon: "user", label: you, attrs: { "data-account-link": "", "data-bar-you": "", "aria-haspopup": "menu", "aria-expanded": "false" } },
    { icon: personalSpace ? "home" : "folder", label: project, attrs: opens("projects") },
    { icon: "grid", label: plugins, attrs: opens("plugins") },
    // Publishing is from the personal space: the circle comes with the first thing put aside (browser/publishing/personal.ts).
    ...(personalSpace ? [{ icon: "upload" as const, label: publish, attrs: { ...opens("publish"), "aria-haspopup": "dialog", hidden: true } }] : []),
  ] });
  const panel = (id: string, label: string, body: string, attrs = "") =>
    `<div class="bar-panel bar-panel--${id}" id="bar-panel-${id}" data-bar-panel="${id}" role="region" aria-label="${label}"${attrs} hidden>${body}</div>`;
  const find = uiText("workbench.plugin-panel.find");
  const panels = nav ? `<template data-account-menu-rows>${nav.personal}</template>${panel("projects", uiText("workbench.settings-navigation.switch-project"), nav.projects, projectPanel)}${
    personalSpace ? "" : panel("jot", uiText("workbench.jot.panel-title"), renderJotPanel(), ' data-bar-from="projects"')}${
    panel("plugins", uiText("workbench.bar.plugins"), `<label class="plugin-panel-find">${icon("search")}<input class="mw-input" type="search" data-plugin-find placeholder="${find}" aria-label="${find}" autocomplete="off" enterkeyhint="go"></label>
      <p class="plugin-panel-head" data-plugin-panel-head><span>${uiText("workbench.plugin-panel.in-use")}</span><small>${uiText("workbench.plugin-panel.beside-hint")}</small></p>${nav.rail}<p class="plugin-panel-none" data-plugin-panel-none role="status" hidden>${uiText("workbench.immersive-shell.no-matching-plugins")}</p>${
      renderPickerExtend(primitives, nav.enabled, nav.hostSurfaces, nav.directory)}`, " data-plugin-panel")}${personalSpace ? panel("publish", uiText("workbench.publishing.waiting"), "") : ""}` : "";
  return `<div class="workbench-bar" data-work-bar aria-label="${uiText("workbench.immersive-shell.bottom-bar")}">${
    renderWorkLine({ before: circles, slot: renderAssistantDock(primitives), after: renderSideTools(parts.sideTabs ?? [], parts.sideViews) })}${panels}</div>`;
}

/**
 * The top strip (decision 101): how pages are laid out and nothing else. The directory's switch and the way back, the work area's
 * tabs with ＋ after them (the project's home is the first, tab-workspace-strip.ts), and at the right end the one split button.
 */
export function renderImmersiveHeader(): string {
  const key = (label: string, glyph: PluginIconName, attrs: Record<string, string | boolean>) => renderButton({ label, icon: glyph, variant: "ghost", size: "sm", iconOnly: true, attrs: { title: label, ...attrs } });
  return `<header class="workbench-header immersive-titlebar" data-tauri-drag-region="deep">
    <div class="titlebar-start">${key(uiText.text("workbench.directory.name"), "sidebar", { "data-directory-toggle": true, "aria-expanded": "false", "aria-controls": "shell-directory-pane" })}<span class="workspace-history">${
      key(uiText.text("workbench.immersive-shell.previous"), "back", { "data-workspace-history": "back", disabled: true })}${key(uiText.text("workbench.immersive-shell.next"), "arrow", { "data-workspace-history": "forward", disabled: true })}</span></div>
    <nav class="tab-strip tab-strip--chrome" data-titlebar-tabs aria-label="${uiText("workbench.immersive-shell.workspace-tabs")}"></nav>
    <nav class="container-tabs" data-container-tabs data-overflow-fade aria-label="${uiText("workbench.immersive-shell.workspace-tabs")}" hidden></nav>
    <div class="desktop-titlebar-drag" data-tauri-drag-region aria-hidden="true"></div>
    <span class="titlebar-layout">${key(uiText.text("workbench.immersive-shell.layout"), "columns", { "data-layout-open": true, "aria-haspopup": "menu", "aria-expanded": "false" })}</span>
  </header>`;
}

/**
 * The directory (decisions 101, 104): one quiet list of words at the left of the sheet, closed until asked for and remembered per
 * space. The project's home and the person's own plugins first, then the plugins of the pages in front, each with what it lists
 * of itself (browser/shell/directory.ts reads and draws them). In settings it is the settings' own list.
 */
export function renderDirectoryPane(settings: string, references = false): string {
  // Beside the list, the owner of the pages a project's references open on (browser/publishing/references.ts).
  return `${references ? `<span data-system-view-owner="reference" data-system-view-icon="file" hidden></span>` : ""}<aside class="workbench-directory" id="shell-directory-pane" data-desktop-directory="root" data-directory-pane aria-label="${uiText("workbench.directory.name")}">
      <div class="workbench-directory__list" data-directory-list></div>${settings}
    </aside>`;
}

export { renderProjectHome } from "./project-home.js";

/**
 * The workbench search dialog. `home`: the project list's variant (BL-041), where no project is open, so there is no 「仅本项目」 and the
 * projects themselves are found first. 「全部」 is every open project and the person's own content (BLIND-21).
 */
export function renderGlobalSearchOverlay({ icon }: Pick<ImmersiveShellPrimitives, "icon">, options: { home?: boolean } = {}): string {
  const label = options.home ? uiText("workbench.immersive-shell.search-everywhere") : uiText("workbench.immersive-shell.search-project");
  // Where to look, as one segmented choice; the palette's script keeps the pressed one (browser/shell/global-search.ts).
  const scopes = `<div class="global-search-scopes" data-global-search-scopes>${renderToggleGroup({ label: uiText.text("workbench.immersive-shell.search-scope"), items: [
    { value: "everywhere", label: uiText.text("workbench.immersive-shell.everywhere"), current: true, attrs: { "data-global-search-scope-option": "everywhere" } },
    { value: "project", label: uiText.text("workbench.immersive-shell.project"), attrs: { "data-global-search-scope-option": "project", hidden: Boolean(options.home) } },
    { value: "personal", label: uiText.text("workbench.immersive-shell.personal-2"), attrs: { "data-global-search-scope-option": "personal" } },
  ] })}</div>`;
  return `<dialog class="global-search-dialog" data-global-search-dialog aria-label="${label}">
    <form class="global-search-shell" data-global-search-form>
      <div class="global-search-field">${icon("search")}<input class="global-search-query" type="search" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="global-search-results" data-global-search placeholder="${uiText("workbench.immersive-shell.search")}" aria-label="${label}" autocomplete="off" enterkeyhint="search"><kbd>⌘K</kbd><button type="button" class="mw-btn mw-btn--ghost mw-btn--icon-only" data-global-search-close aria-label="${uiText("common.control.close")}">${icon("x")}</button></div>
      ${scopes}
      <p class="global-search-scope" data-global-search-status role="status" aria-live="polite">${options.home ? label : uiText("workbench.immersive-shell.search-all-projects-personal-jump-tool-name")}</p>
      <div id="global-search-results" class="global-search-body" data-global-search-results role="listbox" aria-label="${uiText("workbench.immersive-shell.search-results")}"></div>
    </form>
  </dialog>`;
}

const MARKET_CATEGORY_TITLES = {
  write: "workbench.immersive-shell.category-write",
  plan: "workbench.immersive-shell.category-plan",
  data: "workbench.immersive-shell.category-data",
  media: "workbench.immersive-shell.category-media",
  knowledge: "workbench.immersive-shell.category-knowledge",
  develop: "workbench.immersive-shell.category-develop",
  inform: "workbench.immersive-shell.category-inform",
  automate: "workbench.immersive-shell.category-automate",
} as const satisfies Record<PluginMarketCategory, string>;

/** Runtime management uses the existing Workbench form and dialog components. */
export function renderPluginEventRecovery(_L: (text: string) => string): string {
  return `<section data-plugin-events hidden>
    <div class="plugin-market-section-head"><h2 tabindex="-1" data-plugin-events-heading>${uiText("workbench.plugin-event-recovery.plugin-notifications-review")}</h2><button type="button" class="mw-btn mw-btn--ghost" data-plugin-events-refresh>${uiText("workbench.plugin-event-recovery.reload")}</button></div>
    <p class="plugin-market-status" role="status" data-plugin-events-status></p>
    <div data-plugin-events-list></div>
    <details class="mw-disclosure" data-plugin-events-history hidden><summary>${uiText("workbench.plugin-event-recovery.decision-history")}</summary><div data-plugin-events-history-list></div></details>
    <dialog class="mw-dialog mw-dialog--form" data-plugin-event-dialog aria-labelledby="plugin-event-title">
      <div class="mw-form mw-dialog__shell" data-plugin-event-form>
        <header class="mw-form__header"><h2 id="plugin-event-title">${uiText("workbench.plugin-event-recovery.review-notification")}</h2></header>
        <div class="mw-form__body">
          <p data-plugin-event-description></p>
          <p>${uiText("workbench.plugin-event-recovery.original-handler-may-already-have-produced-result-check")}</p>
          <p class="form-error" role="alert" data-plugin-event-error hidden></p>
        </div>
        <footer class="mw-form__footer">
          <button type="button" class="mw-btn mw-btn--ghost" data-plugin-event-cancel>${uiText("common.control.cancel")}</button>
          <button type="button" class="mw-btn mw-btn--ghost" data-plugin-event-reload>${uiText("workbench.plugin-event-recovery.reload")}</button>
          <button type="button" class="mw-btn mw-btn--secondary" data-plugin-event-decision="skip">${uiText("workbench.plugin-event-recovery.skip-notification")}</button>
          <button type="button" class="mw-btn mw-btn--primary" data-plugin-event-decision="retry">${uiText("workbench.plugin-event-recovery.retry-action")}</button>
        </footer>
      </div>
    </dialog>
  </section>`;
}

export function renderPluginMarket(primitives: ImmersiveShellPrimitives, directory: PluginDirectory = []): string {
  const { readText, icon, escapeHtml } = primitives;
  // Sites a Plugin says it uses in the side panel browser are read before it is added (specs/archive/side-panel D16).
  const sites = (plugin: { sites: readonly string[] }) => plugin.sites.length
    ? `<small class="plugin-market-sites" data-market-sites>${uiText("workbench.immersive-shell.uses-side-panel-browser-sites-2", { sites: listArg(plugin.sites) })}</small>` : "";
  // What adding one brings, and what removing one takes, in the same words the Projects service applies (W5-02 B1 marks, RAC-1310).
  const cards = pluginMarketCards(directory), cardIds = new Set(cards.map(card => card.id));
  const marks = new Map(directory.map(entry => [entry.plugin_id, entry]));
  const companionsOf = (id: string): readonly string[] => marks.get(id)?.companions ?? [];
  const related = (ids: readonly string[]) => ids.filter(id => cardIds.has(id));
  const row = (plugin: PluginMarketCard) => {
    const needs = related(companionsOf(plugin.id).filter(id => id !== plugin.id));
    const neededBy = dependentPlugins(plugin.id, cardIds, companionsOf);
    return `<article class="mw-card" tabindex="-1" data-market-plugin="${plugin.id}"${needs.length ? ` data-market-needs="${needs.join(" ")}"` : ""}${neededBy.length ? ` data-market-needed-by="${neededBy.join(" ")}"` : ""}><div class="plugin-market-icon">${renderPluginGlyph(icon, { glyph: plugin.glyph as PluginIconName, ...(plugin.icon_svg_data_uri ? { icon_svg_data_uri: plugin.icon_svg_data_uri } : {}) })}</div><div class="plugin-market-copy"><h3>${escapeHtml(plugin.label)}</h3><p>${escapeHtml(plugin.copy)}</p>${sites(plugin)}<small class="plugin-market-version" data-market-version hidden></small></div><button class="mw-btn mw-btn--secondary" type="button" data-market-upgrade hidden disabled>${uiText("workbench.immersive-shell.upgrade")}</button><button class="mw-btn mw-btn--secondary" type="button" data-market-open="${plugin.surface}" hidden>${uiText("common.control.open")}</button><button class="mw-btn mw-btn--secondary" type="button" data-market-add="${plugin.id}" disabled>${uiText("workbench.immersive-shell.add")}</button></article>`;
  };
  const group = (title: string, plugins: readonly PluginMarketCard[]) => plugins.length
    ? `<section class="plugin-market-group"><div class="plugin-market-section-head"><h2>${title}</h2></div><div class="plugin-market-list">${plugins.map(row).join("")}</div></section>` : "";
  const groups = PLUGIN_MARKET_CATEGORIES.map(category => group(uiText(MARKET_CATEGORY_TITLES[category]), cards.filter(card => card.category === category))).join("")
    + group(uiText("workbench.immersive-shell.category-other"), cards.filter(card => !card.category));
  return `<div class="plugin-market-body">
    <header class="plugin-market-heading"><div><h1>${uiText("workbench.immersive-shell.plugin")}</h1><p>${uiText("workbench.immersive-shell.add-plugins-project-open-ones-already-use")}</p></div><div class="plugin-market-destination"><label id="plugin-market-destination-label" for="plugin-market-project-trigger">${uiText("workbench.immersive-shell.add-2")}</label><button type="button" class="plugin-market-project-trigger" id="plugin-market-project-trigger" data-market-project-trigger popovertarget="plugin-market-project-menu" aria-labelledby="plugin-market-destination-label plugin-market-project-label" aria-haspopup="listbox" aria-expanded="false" disabled><strong id="plugin-market-project-label" data-market-project-label></strong>${icon("chevron-down")}</button><div id="plugin-market-project-menu" popover="auto" class="plugin-market-project-popover" data-market-project-popover role="listbox" aria-labelledby="plugin-market-destination-label"><nav data-market-project-options></nav></div><select data-market-project hidden tabindex="-1" aria-hidden="true" disabled></select><template data-market-project-check>${icon("check")}</template></div></header>
    <label class="plugin-market-search mw-input-group">${icon("search")}<input class="mw-input" type="search" data-market-search placeholder="${uiText("workbench.immersive-shell.search-plugins")}" aria-label="${uiText("workbench.immersive-shell.search-plugins")}" autocomplete="off"></label>
    <div class="plugin-market-status-row"><p class="plugin-market-status" data-market-status role="status"></p><button class="mw-btn mw-btn--secondary" type="button" data-market-retry hidden>${uiText("common.control.retry")}</button></div>
    ${renderPluginEventRecovery(readText)}
    <details class="plugin-market-installed" data-market-installed hidden><summary>${uiText("workbench.immersive-shell.added")} <span data-market-installed-count></span></summary><div class="plugin-market-installed-row" data-market-installed-row></div></details>
    <div class="plugin-market-scope mw-toggle-group" role="group" aria-label="${uiText("workbench.immersive-shell.filter-plugins")}"><button class="mw-toggle is-current" type="button" data-market-scope="all" aria-pressed="true">${uiText("workbench.immersive-shell.all")}</button><button class="mw-toggle" type="button" data-market-scope="added" aria-pressed="false">${uiText("workbench.immersive-shell.added")}</button></div>
    <div class="plugin-market-catalog" data-market-catalog>${groups}</div>
    <p class="plugin-market-empty" data-market-empty hidden>${uiText("workbench.immersive-shell.no-matching-plugins")}</p>
  </div>`;
}
