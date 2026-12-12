import { stageOpeningView, type PluginFileHandlerDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import { sanitizePluginFrameStyleFeatures, sanitizeUiRecordRow, UI_VIEW_GROUPS, UI_VIEW_HUES, UI_VIEW_RAILS, UI_VIEW_SLOTS, type PluginFrameStyleFeature, type UiRecordRowDeclaration } from "@molis-ai/molis-work-contracts/platform/ui";
import { platformSurface, type DirectoryView, type DirectoryViewToolbarAction, type PluginDirectory, type PluginDirectoryEntry } from "@molis-ai/molis-work-ui-host";
import { registeredIconNames } from "@molis-ai/molis-work-design-system";
import { isValidFileHandlerExtension, isValidFileHandlerMimeType } from "@molis-ai/molis-work-plugin-sdk";
import { sanitizeSvgDataUri, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import { PLATFORM_NAVIGATION } from "./platform-surfaces.js";

export type { PluginDirectory, PluginDirectoryEntry } from "@molis-ai/molis-work-ui-host";

const KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const SIDE_KEYS = /^Mod\+(?:Shift\+|Alt\+)*[A-Za-z0-9]+$/u;
const CONTROL = /[\u0000-\u001f\u007f]/gu;
const icons = new Set<string>(registeredIconNames());

function line(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return value.replace(CONTROL, " ").trim() || null;
}

const key = (value: unknown): string | null => typeof value === "string" && KEY.test(value) ? value : null;
const knownIcon = (name: unknown): name is PluginIconName => typeof name === "string" && icons.has(name);

function recordKinds(value: unknown): { record_kinds?: string[] } {
  const kinds = Array.isArray(value) ? [...new Set(value.flatMap(kind => { const clean = key(kind); return clean ? [clean] : []; }))] : [];
  return kinds.length ? { record_kinds: kinds } : {};
}

function deepLinkAliases(value: unknown): { deep_link_aliases?: string[] } {
  const aliases = Array.isArray(value) ? [...new Set(value.flatMap(alias => { const clean = key(alias); return clean ? [clean] : []; }))] : [];
  return aliases.length ? { deep_link_aliases: aliases } : {};
}

function sanitizeToolbarActions(value: unknown): DirectoryViewToolbarAction[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const seen = new Set<string>();
  const actions: DirectoryViewToolbarAction[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const item = raw as Record<string, unknown>;
    const id = key(item.id), label = line(item.label_text);
    if (!id || !label || seen.has(id)) continue;
    const actionId = key(item.action_id);
    const event = key(item.event);
    if (!actionId && !event) continue;
    const spriteIcon = knownIcon(item.icon) ? item.icon : undefined;
    const svgIcon = spriteIcon ? null : sanitizeSvgDataUri(item.icon_svg_data_uri);
    seen.add(id);
    actions.push({
      id,
      label_text: label,
      ...(spriteIcon ? { icon: spriteIcon } : {}),
      ...(svgIcon ? { icon_svg_data_uri: svgIcon } : {}),
      ...(actionId ? { action_id: actionId } : {}),
      ...(event ? { event } : {}),
    });
  }
  return actions.length ? actions : undefined;
}

function sanitizeFileHandlers(value: unknown): PluginFileHandlerDeclaration[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const handlers: PluginFileHandlerDeclaration[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const item = raw as Record<string, unknown>;
    const extensions = Array.isArray(item.extensions) ? [...new Set(item.extensions.filter(isValidFileHandlerExtension))] : undefined;
    const mime_types = Array.isArray(item.mime_types) ? [...new Set(item.mime_types.filter(isValidFileHandlerMimeType))] : undefined;
    const preview_view = key(item.preview_view);
    const import_action = key(item.import_action);
    const export_action = key(item.export_action);
    if ((!extensions?.length && !mime_types?.length) || (!preview_view && !import_action && !export_action)) continue;
    handlers.push({
      ...(extensions?.length ? { extensions } : {}),
      ...(mime_types?.length ? { mime_types } : {}),
      ...(preview_view ? { preview_view } : {}),
      ...(import_action ? { import_action } : {}),
      ...(export_action ? { export_action } : {}),
    });
  }
  return handlers.length ? handlers : undefined;
}

function sanitizeView(view: DirectoryView, chosen: boolean): DirectoryView | null {
  const viewId = key(view.view_id), title = line(view.title);
  if (!viewId || !title || !(UI_VIEW_SLOTS as readonly string[]).includes(view.slot)) return null;
  const station = key(view.creates?.station), createTitle = line(view.creates?.title), createLabel = line(view.creates?.label);
  const spriteIcon = knownIcon(view.icon) ? view.icon : undefined;
  const svgIcon = spriteIcon ? null : sanitizeSvgDataUri(view.icon_svg_data_uri);
  const toolbarActions = sanitizeToolbarActions(view.toolbar_actions);
  return {
    view_id: viewId, slot: view.slot, title,
    ...(spriteIcon ? { icon: spriteIcon } : {}),
    ...(svgIcon ? { icon_svg_data_uri: svgIcon } : {}),
    ...(toolbarActions ? { toolbar_actions: toolbarActions } : {}),
    ...(view.keep_alive === true ? { keep_alive: true } : {}),
    ...(view.accepts_objects === true ? { accepts_objects: true } : {}),
    ...deepLinkAliases(view.deep_link_aliases),
    ...recordKinds(view.record_kinds),
    ...(view.slot === "side" && typeof view.keys === "string" && SIDE_KEYS.test(view.keys) ? { keys: view.keys } : {}),
    ...(view.slot === "side" && view.context_binding === "focused-object" ? { context_binding: view.context_binding } : {}),
    ...(view.slot === "side" && view.opens_items === true ? { opens_items: true } : {}),
    ...(typeof view.order === "number" && Number.isFinite(view.order) ? { order: view.order } : {}),
    ...(view.group && (UI_VIEW_GROUPS as readonly string[]).includes(view.group) ? { group: view.group } : {}),
    ...(view.hue && (UI_VIEW_HUES as readonly string[]).includes(view.hue) ? { hue: view.hue } : {}),
    // The backbone and the extend entries are the Host's to give: a plugin installed at run time is neither. (A view's
    // `pinned_default` is not carried: the top strip keeps no plugins of its own, specs/screen-polish §3 方案 C.)
    ...(chosen && view.slot === "navigator" && view.rail && (UI_VIEW_RAILS as readonly string[]).includes(view.rail) ? { rail: view.rail } : {}),
    ...(station && createTitle ? { creates: { station, title: createTitle, ...(createLabel ? { label: createLabel } : {}) } } : {}),
  };
}

/**
 * The directory as the shell may draw it. What a Manifest declares is text from whoever published the plugin: keys are held to a
 * plain pattern (they sit in attributes and selectors), control characters in text become spaces, an icon the design system does not
 * know is dropped (the shell falls back to its default; a plugin never names a URL or artwork), and a group, slot or view that
 * is not one the Host defines is dropped. Escaping for HTML is the writer's, at each place the text is written.
 */
export function sanitizePluginDirectory(directory: PluginDirectory): PluginDirectory {
  const seen = new Set<string>(), owners = new Set<string>();
  const entries: PluginDirectoryEntry[] = [];
  for (const entry of directory) {
    const id = key(entry.id), pluginId = key(entry.plugin_id), name = line(entry.name), summary = line(entry.summary);
    if (!id || !pluginId || !name || seen.has(id) || owners.has(pluginId)) continue;
    seen.add(id);
    owners.add(pluginId);
    const chosen = entry.chosen === true;
    const views = (entry.ui.views ?? []).flatMap(view => { const clean = sanitizeView(view, chosen); return clean ? [clean] : []; });
    const search_row = sanitizeUiRecordRow(entry.ui.search_row);
    const record_row = sanitizeUiRecordRow(entry.ui.record_row);
    const style_features = sanitizePluginFrameStyleFeatures(entry.ui.style_features);
    const uiIcon = knownIcon(entry.ui.icon) ? entry.ui.icon : undefined;
    const uiSvgIcon = uiIcon ? null : sanitizeSvgDataUri(entry.ui.icon_svg_data_uri);
    const file_handlers = sanitizeFileHandlers(entry.file_handlers);
    const uses = [...new Set((Array.isArray(entry.uses) ? entry.uses : []).flatMap(value => { const clean = key(value); return clean ? [clean] : []; }))];
    entries.push({ id, plugin_id: pluginId, name, ...(summary ? { summary } : {}), ...(uses.length ? { uses } : {}),
      ...(file_handlers ? { file_handlers } : {}), chosen,
      ...(chosen ? trustedMarks(entry) : homeMarks(entry)),
      ui: {
        ...(uiIcon ? { icon: uiIcon } : {}),
        ...(uiSvgIcon ? { icon_svg_data_uri: uiSvgIcon } : {}),
        views,
        ...(entry.ui.page_routes?.length ? { page_routes: entry.ui.page_routes } : {}),
        ...(search_row ? { search_row } : {}),
        ...(record_row ? { record_row } : {}),
        ...(style_features ? { style_features } : {}),
      } });
  }
  return entries;
}

/** The mark a plugin the Home runs carries: only when exactly `true`. */
function homeMarks(entry: PluginDirectoryEntry): Pick<PluginDirectoryEntry, "home"> {
  return entry.home === true ? { home: true as const } : {};
}

/**
 * The Host's marks on a chosen entry: a flag only when exactly `true`, companions as distinct keys, of
 * those the ones it requires (absent: all of them), and its one-line reason for each dependency it worded one for.
 */
function trustedMarks(entry: PluginDirectoryEntry): Pick<PluginDirectoryEntry, "home" | "companions" | "requires" | "dependency_reasons"> {
  const companions = [...new Set((Array.isArray(entry.companions) ? entry.companions : []).flatMap(value => { const clean = key(value); return clean ? [clean] : []; }))];
  const requires = Array.isArray(entry.requires) ? companions.filter(companion => entry.requires!.includes(companion)) : undefined;
  // Why it depends on each plugin, keyed by that plugin's id: what a removal of that plugin says it takes from this one (V10).
  const given = entry.dependency_reasons && typeof entry.dependency_reasons === "object" ? Object.entries(entry.dependency_reasons) : [];
  const reasons = given.flatMap(([id, reason]) => {
    const clean = key(id), text = line(reason);
    return clean && text ? [[clean, text] as const] : [];
  });
  return {
    ...homeMarks(entry),
    ...(companions.length ? { companions, ...requires ? { requires } : {} } : {}),
    ...(reasons.length ? { dependency_reasons: Object.fromEntries(reasons) } : {}),
  };
}

/**
 * JSON that is safe to write inside a `<script>` element: `<`, `>`, `&`, U+2028 and U+2029 are written as `\uXXXX`, so no text
 * in it can end the element, open a comment or break a line for the parser. The one serializer for such JSON in the workbench.
 */
export function scriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/[<>&\u2028\u2029]/gu, character => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/**
 * What the page's scripts read of the directory: each plugin's key, whether its views accept objects, and the colour of its group
 * on the tab strip (the first `hue` its views declare; null when none does, and the strip picks one by the key). A plugin this
 * project offers a place for carries its position on the rail (`order`, 0 first; the rail's keys in the rail's order): the tab
 * workspace's ＋ lists those instead of reading the page's buttons.
 */
export interface ClientDirectoryEntry {
  readonly id: string;
  /**
   * The plugin's UUID (`plugin_uuid`), for a plugin's entry; the platform's own places have none. A link made where the key is not known
   * (a row read across projects) names the plugin by it, and the page opens the entry it belongs to.
   */
  readonly uuid?: string;
  /** The icon for a tab opening this surface. */
  readonly icon: PluginIconName;
  /** Sanitized packaged SVG icon URI rendered ONLY via `<img src="data:image/svg+xml;charset=utf-8,...">` (S11, C-05). */
  readonly icon_svg_data_uri?: string;
  /** The Manifest view shown when the tab has no explicit view. */
  readonly opening_view?: string;
  /** Manifest view IDs that request retention while hidden. */
  readonly keep_alive_views: readonly string[];
  readonly accepts_objects: boolean;
  /** Record kind → the view that opens it in place and answers `open-record` (its `record_kinds`; the first view listing a kind). */
  readonly record_views?: Readonly<Record<string, string>>;
  /** Other deep-link surface aliases declared by this plugin's views (`deep_link_aliases`). */
  readonly deep_link_aliases?: readonly string[];
  /** Projected file open / import / export handlers (`manifest.file_handlers`, S07). */
  readonly file_handlers?: readonly PluginFileHandlerDeclaration[];
  /** View-level toolbar actions keyed by `view_id` (`manifest.ui.views[].toolbar_actions`, S11). */
  readonly view_toolbar_actions?: Readonly<Record<string, readonly DirectoryViewToolbarAction[]>>;
  readonly hue: string | null;
  readonly order?: number;
  /** The side tab (`plugin:<id>/<view>`) opening this plugin lands in, when its only place is a side view. */
  readonly side?: string;
  /** The side tab an open naming one of its items lands in first, when it also has a work-area place (`opens_items`). */
  readonly side_item?: string;
  readonly page_routes?: PluginDirectoryEntry["ui"]["page_routes"];
  /** Row selector & dataset key a search hit or placement jump opens on this surface (`manifest.ui.search_row`). */
  readonly search_row?: UiRecordRowDeclaration;
  /** Row selector & dataset key a record tab opens from (`manifest.ui.record_row`; falls back to `search_row`). */
  readonly record_row?: UiRecordRowDeclaration;
  /** Specialized platform feature stylesheets declared in `manifest.ui.style_features`. */
  readonly style_features?: readonly PluginFrameStyleFeature[];
}

/** Where opening a plugin lands in the side panel, keyed by plugin (`sidePlaces` in the catalog works it out from the same directory). */
export interface ClientSidePlaces {
  readonly side: Readonly<Record<string, string>>;
  readonly items: Readonly<Record<string, string>>;
}

export function clientPluginDirectory(directory: PluginDirectory, offered: readonly string[] = [], places?: ClientSidePlaces): ClientDirectoryEntry[] {
  const place = (id: string) => { const at = offered.indexOf(id); return at < 0 ? {} : { order: at }; };
  const side = (id: string) => {
    const tab = places && Object.hasOwn(places.side, id) ? places.side[id] : undefined, item = places && Object.hasOwn(places.items, id) ? places.items[id] : undefined;
    return { ...(tab ? { side: tab } : {}), ...(item ? { side_item: item } : {}) };
  };
  return [
    { id: "home", icon: "home", keep_alive_views: [], accepts_objects: false, hue: null, ...place("home") },
    { id: "market", icon: "grid", keep_alive_views: [], accepts_objects: false, hue: null, ...place("market") },
    ...PLATFORM_NAVIGATION.map(({ id, glyph, accepts_objects, hue }): ClientDirectoryEntry => {
      const row = platformSurface(id)?.search_row;
      return {
        id, icon: glyph, keep_alive_views: [], accepts_objects, hue,
        ...(row ? { search_row: { selector: row.selector, id_dataset: row.attribute } } : {}),
        ...place(id),
      };
    }),
    ...directory.map((entry): ClientDirectoryEntry => {
      const views = entry.ui.views;
      const openingId = stageOpeningView(entry)?.view_id;
      const opening = openingId ? views.find(view => view.view_id === openingId) : undefined;
      const navigator = views.find(view => view.slot === "navigator");
      const records: Record<string, string> = {};
      for (const view of views) for (const kind of recordKinds(view.record_kinds).record_kinds ?? []) if (!Object.hasOwn(records, kind)) records[kind] = view.view_id;
      const aliases = [...new Set(views.flatMap(view => deepLinkAliases(view.deep_link_aliases).deep_link_aliases ?? []))];
      const toolbarByView: Record<string, readonly DirectoryViewToolbarAction[]> = {};
      for (const view of views) {
        if (view.toolbar_actions?.length) toolbarByView[view.view_id] = view.toolbar_actions;
      }
      const resolvedIcon = (() => {
        for (const candidate of [opening, navigator, entry.ui]) {
          if (!candidate) continue;
          if (knownIcon(candidate.icon)) return { icon: candidate.icon as PluginIconName };
          const svg = sanitizeSvgDataUri(candidate.icon_svg_data_uri);
          if (svg) return { icon: "package" as PluginIconName, icon_svg_data_uri: svg };
        }
        return { icon: "package" as PluginIconName };
      })();
      return {
        id: entry.id,
        uuid: entry.plugin_id,
        ...resolvedIcon,
        ...(opening ? { opening_view: opening.view_id } : {}),
        keep_alive_views: views.filter(view => view.keep_alive === true).map(view => view.view_id),
        accepts_objects: views.some(view => view.accepts_objects === true),
        ...(Object.keys(records).length ? { record_views: records } : {}),
        ...(aliases.length ? { deep_link_aliases: aliases } : {}),
        ...(entry.file_handlers?.length ? { file_handlers: entry.file_handlers } : {}),
        ...(Object.keys(toolbarByView).length ? { view_toolbar_actions: toolbarByView } : {}),
        ...(entry.ui.page_routes?.length ? { page_routes: entry.ui.page_routes } : {}),
        ...(entry.ui.search_row ? { search_row: entry.ui.search_row } : {}),
        ...(entry.ui.record_row ? { record_row: entry.ui.record_row } : {}),
        ...(entry.ui.style_features?.length ? { style_features: entry.ui.style_features } : {}),
        hue: views.find(view => view.hue !== undefined)?.hue ?? null,
        ...place(entry.id),
        ...side(entry.id),
      };
    }),
  ];
}

/** Frame presentation comes from the directory entry for the mounted owner. Serializable for the deferred client. */
export function pluginFrameDeclarations(ui?: Pick<ClientDirectoryEntry, "page_routes" | "search_row" | "record_row" | "style_features">) {
  const routes = ui?.page_routes ?? [];
  const pageRoutes = routes.filter(route => !route.kind || route.kind === "page").map(route => route.path);
  const fragmentRoutes = routes.filter(route => route.kind === "fragment" || route.kind === "refresh_document").map(route => route.path);
  const row = (spec: UiRecordRowDeclaration) => ({ selector: spec.selector, idDataset: spec.id_dataset });
  return {
    ...(ui?.search_row ? { searchRow: row(ui.search_row) } : {}),
    ...(ui?.record_row ? { recordRow: row(ui.record_row) } : {}),
    ...(ui?.style_features?.length ? { styleFeatures: ui.style_features } : {}),
    ...(pageRoutes.length ? { pageRoutes } : {}),
    ...(fragmentRoutes.length ? { fragmentRoutes } : {}),
  };
}

/** Resolve an offered surface from this page. An exact identity takes precedence over an alias. */
export function directorySurface(entries: readonly ClientDirectoryEntry[], surface: string): string {
  const exact = entries.find(entry => entry.id === surface || entry.uuid === surface);
  if (exact) return exact.id;
  // R8, directory data: the shell owns its root and settings panels even without a plugin entry.
  if (surface === "root" || surface === "settings" || surface === "project-settings") return surface;
  const owners = entries.filter(entry => entry.order !== undefined && entry.deep_link_aliases?.includes(surface));
  return owners.length === 1 ? owners[0]!.id : surface;
}

/** Placement facts are separate from the publisher's display words. */
export function renderPluginDirectoryData(directory: PluginDirectory, offered: readonly string[] = [], places?: ClientSidePlaces): string {
  return `<script type="application/json" data-plugin-directory>${scriptJson(clientPluginDirectory(directory, offered, places))}</script>`;
}

/** The shell's selected display words are data, never executable script or a reader selector. */
export function renderPluginTabTitlesData(titles: Readonly<Record<string, string>>): string {
  return `<script type="application/json" id="workbench-plugin-titles" data-ui-language-model>${scriptJson(titles)}</script>`;
}

type ScriptDocument = { querySelector(selector: string): { textContent: string | null } | null };

/** Deliberately serializable with the browser script factories. */
export function readClientPluginDirectory(doc: ScriptDocument | null): ClientDirectoryEntry[] {
  return JSON.parse(doc?.querySelector("script[data-plugin-directory]")?.textContent || "[]");
}

export function readClientPluginTitles(doc: ScriptDocument): Record<string, string> {
  return JSON.parse(doc.querySelector("#workbench-plugin-titles")?.textContent || "{}");
}
