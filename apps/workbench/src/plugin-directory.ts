import { stageOpeningView } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PLUGIN_FRAME_STYLE_FEATURES, UI_VIEW_GROUPS, UI_VIEW_HUES, UI_VIEW_RAILS, UI_VIEW_SLOTS, type PluginFrameStyleFeature, type UiRecordRowDeclaration } from "@molis-ai/molis-work-contracts/platform/ui";
import { platformSurface, type DirectoryView, type PluginDirectory, type PluginDirectoryEntry } from "@molis-ai/molis-work-ui-host";
import { registeredIconNames } from "@molis-ai/molis-work-design-system";
import type { PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import { PLATFORM_NAVIGATION } from "./platform-surfaces.js";

export type { PluginDirectory, PluginDirectoryEntry } from "@molis-ai/molis-work-ui-host";

const KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const DATASET_KEY = /^[A-Za-z][A-Za-z0-9]*$/u;
const SIDE_KEYS = /^Mod\+(?:Shift\+|Alt\+)*[A-Za-z0-9]+$/u;
const CONTROL = /[\u0000-\u001f\u007f]/gu;
const icons = new Set<string>(registeredIconNames());
const styleFeatureSet = new Set<string>(PLUGIN_FRAME_STYLE_FEATURES);

function sanitizeRecordRow(value: unknown): UiRecordRowDeclaration | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as { selector?: unknown; id_dataset?: unknown };
  const selector = line(row.selector);
  const id_dataset = typeof row.id_dataset === "string" && DATASET_KEY.test(row.id_dataset) ? row.id_dataset : null;
  return selector && id_dataset ? { selector, id_dataset } : undefined;
}

function sanitizeStyleFeatures(value: unknown): readonly PluginFrameStyleFeature[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const features = [...new Set(value.filter((item): item is PluginFrameStyleFeature => typeof item === "string" && styleFeatureSet.has(item)))];
  return features.length ? features : undefined;
}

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

function sanitizeView(view: DirectoryView, chosen: boolean): DirectoryView | null {
  const viewId = key(view.view_id), title = line(view.title);
  if (!viewId || !title || !(UI_VIEW_SLOTS as readonly string[]).includes(view.slot)) return null;
  const station = key(view.creates?.station), createTitle = line(view.creates?.title), createLabel = line(view.creates?.label);
  const startTitle = line(view.start?.title), hint = line(view.start?.hint), startIcon = view.start?.icon;
  return {
    view_id: viewId, slot: view.slot, title,
    ...(knownIcon(view.icon) ? { icon: view.icon } : {}),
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
    ...(startTitle && hint ? { start: { title: startTitle, hint, ...(knownIcon(startIcon) ? { icon: startIcon } : {}) } } : {}),
  };
}

/**
 * The directory as the shell may draw it. What a Manifest declares is text from whoever published the plugin: keys are held to a
 * plain pattern (they sit in attributes and selectors), control characters in text become spaces, an icon the design system does not
 * know is dropped (the shell falls back to its default; a plugin never names a URL or artwork), and a group, slot or view that
 * is not one the Host defines is dropped. Escaping for HTML is the writer's, at each place the text is written.
 */
export function sanitizePluginDirectory(directory: PluginDirectory): PluginDirectory {
  const seen = new Set<string>();
  const entries: PluginDirectoryEntry[] = [];
  for (const entry of directory) {
    const id = key(entry.id), pluginId = key(entry.plugin_id), name = line(entry.name), summary = line(entry.summary);
    if (!id || !pluginId || !name || seen.has(id)) continue;
    seen.add(id);
    const chosen = entry.chosen === true;
    const views = (entry.ui.views ?? []).flatMap(view => { const clean = sanitizeView(view, chosen); return clean ? [clean] : []; });
    const search_row = sanitizeRecordRow(entry.ui.search_row);
    const record_row = sanitizeRecordRow(entry.ui.record_row);
    const style_features = sanitizeStyleFeatures(entry.ui.style_features);
    const uses = [...new Set((Array.isArray(entry.uses) ? entry.uses : []).flatMap(value => { const clean = key(value); return clean ? [clean] : []; }))];
    entries.push({ id, plugin_id: pluginId, name, ...(summary ? { summary } : {}), ...(uses.length ? { uses } : {}), chosen,
      ...(chosen ? trustedMarks(entry) : homeMarks(entry)),
      ui: {
        views,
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
  /** The Manifest view shown when the tab has no explicit view. */
  readonly opening_view?: string;
  /** Manifest view IDs that request retention while hidden. */
  readonly keep_alive_views: readonly string[];
  readonly accepts_objects: boolean;
  /** Record kind → the view that opens it in place and answers `open-record` (its `record_kinds`; the first view listing a kind). */
  readonly record_views?: Readonly<Record<string, string>>;
  /** Other deep-link surface aliases declared by this plugin's views (`deep_link_aliases`). */
  readonly deep_link_aliases?: readonly string[];
  readonly hue: string | null;
  readonly order?: number;
  /** The side tab (`plugin:<id>/<view>`) opening this plugin lands in, when its only place is a side view. */
  readonly side?: string;
  /** The side tab an open naming one of its items lands in first, when it also has a work-area place (`opens_items`). */
  readonly side_item?: string;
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
      const opening = stageOpeningView(entry);
      const navigator = views.find(view => view.slot === "navigator");
      const records: Record<string, string> = {};
      for (const view of views) for (const kind of recordKinds(view.record_kinds).record_kinds ?? []) if (!Object.hasOwn(records, kind)) records[kind] = view.view_id;
      const aliases = [...new Set(views.flatMap(view => deepLinkAliases(view.deep_link_aliases).deep_link_aliases ?? []))];
      return {
        id: entry.id,
        uuid: entry.plugin_id,
        icon: [opening?.icon, navigator?.icon].find(knownIcon) ?? "package",
        ...(opening ? { opening_view: opening.view_id } : {}),
        keep_alive_views: views.filter(view => view.keep_alive === true).map(view => view.view_id),
        accepts_objects: views.some(view => view.accepts_objects === true),
        ...(Object.keys(records).length ? { record_views: records } : {}),
        ...(aliases.length ? { deep_link_aliases: aliases } : {}),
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
