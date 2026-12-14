import { UI_VIEW_GROUPS, type UiViewGroup } from "@molis-ai/molis-work-contracts/platform/ui";
import { listArg, t as uiText, icon as glyph, renderButton, renderPluginIconImg, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderPluginEventRecovery } from "./plugin-event-recovery.js";
import { builtinPluginDirectory, extendPluginIds, hostSurfaceEntries, islandEntries, pluginMarketCards, railEntries, pluginStageSummaries } from "./plugin-catalog.js";
import { clientPluginDirectory, directorySurface, type PluginDirectory } from "./plugin-directory.js";
import { renderAssistantDock } from "./assistant-dock.js";
import { renderWorkLine } from "./work-line-parts.js";
import { renderAccountBar } from "./account-bar.js";
import { renderSidePanel, renderSideStrip, type SidePanelPluginTab } from "./side-panel.js";
import { PLATFORM_NAVIGATION, platformNavigationHint } from "./platform-surfaces.js";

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
  extraClass = "",
  suffix = "",
): string {
  // A name a Manifest declares is text from its publisher: it is escaped where it is written into the page.
  const plugin = { ...rawPlugin, label: escapeHtml(rawPlugin.label) };
  const aria = plugin.id === "home"
    ? ` aria-label="${plugin.label}"`
    : ` aria-label="${uiText("workbench.immersive-shell.switch-plugin-name", { name: rawPlugin.label })}"`;
  const className = extraClass ? `immersive-plugin-link ${extraClass}` : "immersive-plugin-link";
  // One line under the name says what the person gets there (the switcher shows it; the Dock does not).
  const hint = plugin.hint ? `<small class="plugin-rail-hint">${escapeHtml(plugin.hint)}</small>` : "";
  return `<button class="${className}" type="button" data-plugin-id="${plugin.id}" data-work-surface-open="${plugin.surface}"${aria} title="${plugin.label}">${renderPluginGlyph(icon, plugin)}<span>${plugin.label}</span>${hint}${suffix}</button>`;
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

/** The Host names these navigation groups. A view declares its group independently of the partition where it is enabled. */
const RAIL_GROUP_LABELS: Readonly<Record<UiViewGroup, string>> = { advance: "workbench.immersive-shell.advance", make: "workbench.immersive-shell.write-make", personal: "workbench.immersive-shell.personal", code: "workbench.immersive-shell.coding" };
const RAIL_HOME_HINT = "workbench.immersive-shell.today-s-work-day-s-events-things-hand";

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
 * The person's entries, the backbone and this project's tools (recent first, the rest one click away).
 *
 * Every plugin a project could have is listed once, in its group, as one tile. A tile this project has reads in full
 * colour and opens its plugin; one it does not have is grey and opens nothing. Each tile carries the same two small
 * buttons, shown when the tile is looked at (the row yields to them, as DropAgent's directory rows do): open it beside what
 * shows, and add it to or remove it from this project. The client
 * changes a tile's state in place (specs/archive/plugin-picker-dock), so the markup is the same in both states.
 */

/**
 * Host chrome, not a view slot. The rail answers one question per zone, top to bottom:
 * where the work lives (the project home, then the backbone plugins), and which tools this
 * project uses, in the group each plugin's view names (`group`, W5-06 2b); one that names no group, including one added
 * later, lands in 更多, so adding a Plugin never edits the shell. An island leads the group it is in.
 *
 * Not every tool stays on screen. The tools zone shows the ones used lately and the current one;
 * 全部插件 opens the rest in place, grouped, and the ways to extend them are rendered separately
 * by `renderPickerExtend`. Everything keeps its entry; nothing moves when the list opens. Every
 * entry stays a direct child of the list so the travelling selection chip can reach it.
 */
export function renderPluginRail(
  primitives: ImmersiveShellPrimitives,
  enabled: readonly string[],
  directory: PluginDirectory = builtinPluginDirectory(),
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
  const hints: Record<string, string> = { ...Object.fromEntries(Object.entries(summaries).map(([id, { summary }]) => [id, summary])), ...Object.fromEntries(PLATFORM_NAVIGATION.map(({ id }) => [id, platformNavigationHint(id)])) };
  const names = new Map<string, string>([...entries, ...islands].map(plugin => [plugin.id, plugin.label]));
  const sitesOf = new Map(cards.map(card => [card.id, card.sites]));
  const zoned = (html: string, zone: string) => html.replace("<button ", `<button data-rail-zone="${zone}" `).replace("<a ", `<a data-rail-zone="${zone}" `);
  const link = (plugin: { id: string; surface: string; label: string; glyph: PluginIconName; icon_svg_data_uri?: string; hint?: string; platform?: true }, zone: string, suffix = "") =>
    zoned(pluginLink(primitives, { ...plugin, hint: plugin.hint ?? hints[plugin.surface] }, "plugin-rail-item", suffix), zone);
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
      : `<button class="immersive-plugin-link plugin-rail-item" type="button" data-rail-zone="${zone}" aria-disabled="true" tabindex="-1" aria-label="${uiText("workbench.immersive-shell.name-not-added", { name: plugin.label })}">${renderPluginGlyph(icon, plugin)}<span>${label}</span>${hint}${mark}</button>`;
    // The tile carries the group its view declares.
    return `<div class="plugin-rail-tile${owned ? "" : " is-available"}" data-plugin-tile="${plugin.id}"${plugin.group ? ` data-rail-group="${plugin.group}"` : ""}${along.length ? ` data-along="${escapeHtml(named(along))}"` : ""}${dependents.length ? ` data-dependents="${escapeHtml(namedDependents(plugin.id, dependents))}"` : ""}${affected.length ? ` data-affected="${escapeHtml(namedDependents(plugin.id, affected))}"` : ""}>${main}<span class="plugin-rail-ops" role="group" aria-label="${label}">${besideButton(plugin, owned)}${platform ? "" : toggleButton(plugin, owned, along)}</span></div>`;
  };
  const subgroup = (label: string, buttons: string) => buttons ? `<p class="plugin-rail-subgroup" data-rail-zone="more">${label}</p>${buttons}` : "";
  const home = link({ id: "home", surface: "home", label: uiText.text("workbench.immersive-shell.project-home"), glyph: "home", hint: uiText.text(RAIL_HOME_HINT) }, "core");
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
  const grouped = UI_VIEW_GROUPS.map((group, index) => {
    const links = tools.filter(plugin => plugin.group === group).map(plugin => tile(plugin, "tool")).join("");
    // The pinned entries already sit under the first heading; its helpers follow without a second one.
    return index === 0 ? links : subgroup(uiText.text(RAIL_GROUP_LABELS[group]), links);
  }).join("");
  const other = tools.filter(plugin => plugin.group === null).map(plugin => tile(plugin, "tool")).join("");
  const toggle = `<button class="immersive-plugin-link plugin-rail-item plugin-rail-toggle" type="button" data-rail-tools-toggle aria-expanded="false" aria-label="${uiText("workbench.immersive-shell.all-plugins")}" title="${uiText("workbench.immersive-shell.all-plugins")}">${icon("more")}<span data-rail-toggle-label="${uiText("workbench.immersive-shell.fewer-plugins")}">${uiText("workbench.immersive-shell.all-plugins")}</span></button>`;
  return `<nav class="mw-sidebar mw-sidebar--rail plugin-rail immersive-plugin-strip" data-plugin-strip data-plugin-heading aria-label="${uiText("workbench.immersive-shell.project-entries")}">
    <div class="plugin-rail-items">${home}<p class="plugin-rail-group" data-rail-zone="tools">${uiText(RAIL_GROUP_LABELS[UI_VIEW_GROUPS[0]])}</p>${core}${grouped}${subgroup(uiText.text("workbench.immersive-shell.more"), other)}${toggle}</div>
  </nav>`;
}

/**
 * The market and the plugin studio, the workbench's two ways to get more plugins, as two buttons at the head of the switcher
 * beside search (not rows among the plugins: they are things to do, not places). The group keeps `data-global-menu`, which
 * the client finds them by.
 */
export function renderPickerExtend(_primitives: ImmersiveShellPrimitives, enabled: readonly string[], hostSurfaces = false, directory = builtinPluginDirectory()): string {
  const button = (plugin: { id: string; surface: string; label: string; glyph: PluginIconName }, suffix = "") => {
    const html = renderButton({ variant: "secondary", size: "sm", icon: plugin.glyph, label: plugin.label, className: "plugin-picker-extend-btn",
      attrs: { "data-plugin-id": plugin.id, "data-work-surface-open": plugin.surface, title: plugin.label } });
    return html.replace(/<\/button>$/, `${suffix}</button>`);
  };
  // The platform's own surfaces with an extend place (the plugin studio, 47-1 C) are in every project, beside the market, read from
  // their declarations like a plugin's; nobody turns them on.
  const hosted = hostSurfaces ? hostSurfaceEntries().filter(entry => entry.rail === "extend") : [];
  const builder = [...directoryPlugins(directory, enabled).filter(plugin => plugin.rail === "extend"), ...hosted]
    .map(plugin => button({ ...plugin, glyph: plugin.glyph as PluginIconName })).join("");
  const market = button({ id: "market", surface: "market", label: uiText.text("workbench.immersive-shell.plugin-market"), glyph: "grid" },
    `<b class="plugin-rail-update-count" data-market-update-count hidden aria-live="polite"></b>`);
  return `<div class="plugin-picker-extend" data-global-menu role="group" aria-label="${uiText("workbench.immersive-shell.get-build-plugins")}">${market}${builder}</div>`;
}

/**
 * The foot of the workbench (specs/screen-polish §4「底栏第十三版」; specs/work-line §16, WLN-16): the account bar on the left,
 * the one input in the middle (the resident Assistant, whose dialog opens above it) with 办完, 在办 and 接下来 inside it, and the
 * card stack of what waits for the person on the right. It has no Dock: the way to every plugin and the projects are in the
 * top strip (`renderImmersiveHeader`). The counts, the lists and the cards are drawn by the page (browser/work-bar.ts) from the
 * line read, so the page is served with empty ones. The right side panel is in this element because it stands on the bar.
 */
export function renderWorkbenchBar(primitives: ImmersiveShellPrimitives, parts: { sideTabs?: readonly SidePanelPluginTab[] } = {}): string {
  const line = renderWorkLine({ account: renderAccountBar(primitives), slot: renderAssistantDock(primitives) });
  return `<div class="workbench-bar" data-work-bar aria-label="${uiText("workbench.immersive-shell.bottom-bar")}">${line}${renderSidePanel(primitives, parts.sideTabs ?? [])}</div>`;
}

/** What the top strip carries beyond history, tabs and the right side's glyphs: the plugins' way around and the project. */
export interface TopStripNavigation {
  readonly rail: string; readonly enabled: readonly string[]; readonly projectChrome: string; readonly corner?: string;
  /** The platform's own surfaces (the plugin studio) get their button beside the market (47-1 C); the shell page always gives them. */
  readonly hostSurfaces?: boolean;
  readonly directory?: PluginDirectory;
}

/** A panel may name an alias inside its HTML; only unmarked panels acquire their owner's identity from the wrapper. */
export function directoryPanelIdentity(owner: string, panel: string): { ids: string[]; wrap: boolean } {
  const marked = [...panel.matchAll(/\bdata-directory-panel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)].map(match => match[1] ?? match[2] ?? match[3]!);
  return { ids: panel ? marked.length ? marked : [owner] : [], wrap: !!panel && !marked.length };
}

/** Application chrome only. Plugin owners continue to render and operate their content. */
export function renderDirectoryPluginSections(
  primitives: ImmersiveShellPrimitives,
  enabled: readonly string[],
  panels: Readonly<Record<string, string>>,
  directory: PluginDirectory,
  activeDirectory = "root",
  settingsSection = "",
): string {
  const entries = directoryPlugins(directory, enabled);
  const current = directorySurface(clientPluginDirectory(directory, entries.map(entry => entry.surface)), activeDirectory);
  const plugins = entries.flatMap((plugin) => {
    const panel = panels[plugin.surface] || "";
    if (!panel) return [];
    const identity = directoryPanelIdentity(plugin.surface, panel);
    const visible = plugin.surface === current;
    return [`<section class="plugin-section is-expanded" data-plugin-section="${plugin.surface}"${identity.wrap ? ` data-directory-panel="${plugin.surface}"` : ""} data-plugin-expanded="true"${visible ? "" : " hidden"}>${pluginLink(primitives, plugin)}<div class="plugin-section-body" id="plugin-section-body-${plugin.surface}">${panel}</div></section>`];
  }).join("");
  return `${plugins}${settingsSection}`;
}

/**
 * The top strip (specs/screen-polish §3 方案 C「纸上的页签」; specs/work-line §4.2, WLN-16): the way back; the first place,
 * 「项目 › 项目主页」 with ⌂ in it, whose list changes the project (`nav.corner`, §4「底栏第十三版」第 1 条); the work area's tabs,
 * the current one grown on its sheet; ＋, which opens the start page (search, the market and the studio, then every plugin with
 * the button that adds it to the project or takes it out). Over the
 * side sheet stands the name of the view it shows, which opens the list of the side's views (side-panel.ts). The right end holds
 * three controls and no more (POLISH-05): the side's switch, the one layout button (07-S2, 口径 6) and the project, a round
 * button whose menu holds the project and the person; the sync mark joins them only while it has something to say.
 * `nav` is given by the workbench page; without it the strip is the title bar alone (a frame that draws no navigation).
 */
export function renderImmersiveHeader(primitives: ImmersiveShellPrimitives, sideTabs: readonly SidePanelPluginTab[] = [], nav?: TopStripNavigation): string {
  const { icon } = primitives;
  const pins = nav ? `<div class="dock-pins" data-dock-pins>${nav.corner ?? ""}</div>` : "";
  const picker = nav ? `<div class="plugin-picker" data-plugin-picker>
      <button class="plugin-picker-trigger" type="button" data-plugin-picker-toggle aria-expanded="false" aria-haspopup="true" aria-label="${uiText("workbench.immersive-shell.switch-plugin")}" title="${uiText("workbench.immersive-shell.switch-plugin")} ⌘K">${icon("plus")}<span class="plugin-picker-current" data-plugin-picker-current>${icon("home")}<span>${uiText("workbench.immersive-shell.project-home")}</span></span></button>
      <div class="plugin-picker-popover" data-plugin-picker-popover hidden>
        <div class="plugin-picker-head">
          <button class="plugin-picker-search" type="button" data-global-search-open aria-label="${uiText("workbench.immersive-shell.open-search")}" title="${uiText("workbench.immersive-shell.open-search")}">${icon("search")}<span>${uiText("workbench.immersive-shell.search")}</span><kbd>⌘K</kbd></button>
          ${renderPickerExtend(primitives, nav.enabled, nav.hostSurfaces, nav.directory)}
        </div>
        ${nav.rail}
      </div>
    </div>` : "";
  // The side sheet's own tab: the view it shows, by name. The script fills it (side-panel.ts); it is there only while the side is open.
  const sideEar = `<button class="side-ear" type="button" data-side-ear data-ear aria-expanded="false" aria-controls="side-views" hidden><span class="side-ear-glyph" data-side-ear-glyph aria-hidden="true"></span><span class="side-ear-name" data-side-ear-name></span>${icon("chevron-down")}</button>`;
  const sideToggle = renderButton({ label: uiText.text("workbench.immersive-shell.side-toggle"), icon: "panel", variant: "ghost", size: "sm", iconOnly: true, attrs: { "data-side-toggle": true, "aria-pressed": "false", "aria-controls": "side-panel", "aria-keyshortcuts": "Meta+\\", title: `${uiText.text("workbench.immersive-shell.side-toggle")} ⌘\\` } });
  return `<header class="workbench-header immersive-titlebar"${nav ? " data-dock" : ""} data-tauri-drag-region="deep">
    <div class="mw-group workspace-history">
      <button class="mw-btn mw-btn--ghost mw-btn--icon-only workspace-history-button" type="button" data-workspace-history="back" aria-label="${uiText("workbench.immersive-shell.previous")}" title="${uiText("workbench.immersive-shell.previous")}" disabled>${icon("back")}</button>
      <button class="mw-btn mw-btn--ghost mw-btn--icon-only workspace-history-button" type="button" data-workspace-history="forward" aria-label="${uiText("workbench.immersive-shell.next")}" title="${uiText("workbench.immersive-shell.next")}" disabled>${icon("arrow")}</button>
    </div>
    ${pins}
    <nav class="tab-strip tab-strip--chrome" data-titlebar-tabs aria-label="${uiText("workbench.immersive-shell.workspace-tabs")}"></nav>
    ${picker}
    <nav class="container-tabs" data-container-tabs data-overflow-fade aria-label="${uiText("workbench.immersive-shell.workspace-tabs")}" hidden></nav>
    <div class="desktop-titlebar-drag" data-tauri-drag-region aria-hidden="true"></div>
    ${sideEar}
    ${renderSideStrip(primitives, sideTabs, {}, { menu: true })}
    <span class="titlebar-layout">${sideToggle}${renderButton({ label: uiText.text("workbench.immersive-shell.layout"), icon: "columns", variant: "ghost", size: "sm", iconOnly: true, attrs: { "data-layout-open": true, "aria-haspopup": "menu", "aria-expanded": "false", title: uiText.text("workbench.immersive-shell.layout") } })}</span>
    ${nav ? `<div class="titlebar-end">${nav.projectChrome}</div>` : ""}
  </header>`;
}

export function renderWorkspaceChrome(_primitives: ImmersiveShellPrimitives, chromeHtml: string): string {
  return `<section class="workspace-chrome project-island titlebar-chrome navigator-project" data-workspace-chrome data-titlebar-chrome data-project-island aria-label="${uiText("workbench.immersive-shell.current-project")}">${chromeHtml}</section>`;
}

export { renderProjectHome } from "./project-home.js";

/**
 * The workbench search dialog. `home`: the project list's variant (BL-041), where no project is open, so there is no 「仅本项目」, and
 * ⌘K stays with the project filter, so the field does not offer it. 「全部」 is every open project and the person's own content (BLIND-21).
 */
export function renderGlobalSearchOverlay({ icon }: Pick<ImmersiveShellPrimitives, "icon">, options: { home?: boolean } = {}): string {
  const label = options.home ? uiText("workbench.immersive-shell.search-everywhere") : uiText("workbench.immersive-shell.search-project");
  const scopes = `<div class="global-search-scopes" data-global-search-scopes role="group" aria-label="${uiText("workbench.immersive-shell.search-scope")}">
        <button type="button" class="global-search-scope-option" data-global-search-scope-option="everywhere" aria-pressed="true">${uiText("workbench.immersive-shell.everywhere")}</button>
        <button type="button" class="global-search-scope-option" data-global-search-scope-option="project" aria-pressed="false"${options.home ? " hidden" : ""}>${uiText("workbench.immersive-shell.project")}</button>
        <button type="button" class="global-search-scope-option" data-global-search-scope-option="personal" aria-pressed="false">${uiText("workbench.immersive-shell.personal-2")}</button>
      </div>`;
  return `<dialog class="global-search-dialog" data-global-search-dialog aria-label="${label}">
    <form class="global-search-shell" data-global-search-form>
      <div class="global-search-field">${icon("search")}<input class="global-search-query" type="search" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="global-search-results" data-global-search placeholder="${uiText("workbench.immersive-shell.search")}" aria-label="${label}" autocomplete="off" enterkeyhint="search">${options.home ? "" : "<kbd>⌘K</kbd>"}<button type="button" class="mw-btn mw-btn--ghost mw-btn--icon-only" data-global-search-close aria-label="${uiText("common.control.close")}">${icon("x")}</button></div>
      ${scopes}
      <p class="global-search-scope" data-global-search-status role="status" aria-live="polite">${options.home ? label : uiText("workbench.immersive-shell.search-all-projects-personal-jump-tool-name")}</p>
      <div id="global-search-results" class="global-search-body" data-global-search-results role="listbox" aria-label="${uiText("workbench.immersive-shell.search-results")}"></div>
    </form>
  </dialog>`;
}

export function renderPluginMarket(primitives: ImmersiveShellPrimitives, directory: PluginDirectory = builtinPluginDirectory()): string {
  const { readText, icon, escapeHtml } = primitives;
  // Sites a Plugin says it uses in the side panel browser are read before it is added (specs/archive/side-panel D16).
  const sites = (plugin: { sites: readonly string[] }) => plugin.sites.length
    ? `<small class="plugin-market-sites" data-market-sites>${uiText("workbench.immersive-shell.uses-side-panel-browser-sites-2", { sites: listArg(plugin.sites) })}</small>` : "";
  // What adding one brings, and what removing one takes, in the same words the Projects service applies (W5-02 B1 marks, RAC-1310).
  const cards = pluginMarketCards(directory), cardIds = new Set(cards.map(card => card.id));
  const marks = new Map(directory.map(entry => [entry.plugin_id, entry]));
  const companionsOf = (id: string): readonly string[] => marks.get(id)?.companions ?? [];
  const related = (ids: readonly string[]) => ids.filter(id => cardIds.has(id));
  const rows = cards.map(plugin => {
    const needs = related(companionsOf(plugin.id).filter(id => id !== plugin.id));
    const neededBy = dependentPlugins(plugin.id, cardIds, companionsOf);
    return `<article class="mw-card" data-market-plugin="${plugin.id}"${needs.length ? ` data-market-needs="${needs.join(" ")}"` : ""}${neededBy.length ? ` data-market-needed-by="${neededBy.join(" ")}"` : ""}><div class="plugin-market-icon">${renderPluginGlyph(icon, { glyph: plugin.glyph as PluginIconName, ...(plugin.icon_svg_data_uri ? { icon_svg_data_uri: plugin.icon_svg_data_uri } : {}) })}</div><div class="plugin-market-copy"><h2>${escapeHtml(plugin.label)}</h2><p>${escapeHtml(plugin.copy)}</p>${sites(plugin)}<small class="plugin-market-version" data-market-version hidden></small></div><button class="mw-btn mw-btn--secondary" type="button" data-market-upgrade hidden disabled>${uiText("workbench.immersive-shell.upgrade")}</button><button class="mw-btn mw-btn--secondary" type="button" data-market-open="${plugin.surface}" hidden>${uiText("common.control.open")}</button><button class="mw-btn mw-btn--secondary" type="button" data-market-add="${plugin.id}" disabled>${uiText("workbench.immersive-shell.add")}</button></article>`;
  }).join("");
  return `<div class="plugin-market-body">
    <header class="plugin-market-heading"><div><h1>${uiText("workbench.immersive-shell.plugin")}</h1><p>${uiText("workbench.immersive-shell.add-plugins-project-open-ones-already-use")}</p></div><div class="plugin-market-destination"><label id="plugin-market-destination-label" for="plugin-market-project-trigger">${uiText("workbench.immersive-shell.add-2")}</label><button type="button" class="plugin-market-project-trigger" id="plugin-market-project-trigger" data-market-project-trigger popovertarget="plugin-market-project-menu" aria-labelledby="plugin-market-destination-label plugin-market-project-label" aria-haspopup="listbox" aria-expanded="false" disabled><strong id="plugin-market-project-label" data-market-project-label></strong>${icon("chevron-down")}</button><div id="plugin-market-project-menu" popover="auto" class="plugin-market-project-popover" data-market-project-popover role="listbox" aria-labelledby="plugin-market-destination-label"><nav data-market-project-options></nav></div><select data-market-project hidden tabindex="-1" aria-hidden="true" disabled></select><template data-market-project-check>${icon("check")}</template></div></header>
    <label class="plugin-market-search mw-input-group">${icon("search")}<input class="mw-input" type="search" data-market-search placeholder="${uiText("workbench.immersive-shell.search-plugins")}" aria-label="${uiText("workbench.immersive-shell.search-plugins")}" autocomplete="off"></label>
    <div class="plugin-market-status-row"><p class="plugin-market-status" data-market-status role="status"></p><button class="mw-btn mw-btn--secondary" type="button" data-market-retry hidden>${uiText("common.control.retry")}</button></div>
    ${renderPluginEventRecovery(readText)}
    <section class="plugin-market-installed" data-market-installed hidden><div class="plugin-market-section-head"><h2>${uiText("workbench.immersive-shell.added")}</h2></div><div class="plugin-market-installed-row" data-market-installed-row></div></section>
    <div class="plugin-market-scope mw-toggle-group" role="group" aria-label="${uiText("workbench.immersive-shell.filter-plugins")}"><button class="mw-toggle is-current" type="button" data-market-scope="all" aria-pressed="true">${uiText("workbench.immersive-shell.all")}</button><button class="mw-toggle" type="button" data-market-scope="added" aria-pressed="false">${uiText("workbench.immersive-shell.added")}</button></div>
    <section class="plugin-market-catalog" data-market-catalog><div class="plugin-market-section-head"><h2>${uiText("workbench.immersive-shell.built")}</h2></div><div class="plugin-market-list">${rows}</div></section>
    <p class="plugin-market-empty" data-market-empty hidden>${uiText("workbench.immersive-shell.no-matching-plugins")}</p>
  </div>`;
}
