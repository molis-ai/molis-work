import { PLUGIN_OFFERS } from "@molis-ai/molis-work-ui-host";
import { UI_VIEW_GROUPS, UI_VIEW_HUES, UI_VIEW_RAILS, UI_VIEW_SLOTS } from "@molis-ai/molis-work-contracts/platform/ui";
import type { DirectoryView, PluginDirectory, PluginDirectoryEntry } from "@molis-ai/molis-work-ui-host";
import { registeredIconNames } from "@molis-ai/molis-work-design-system";
import { PLATFORM_NAVIGATION } from "./platform-surfaces.js";

export type { PluginDirectory, PluginDirectoryEntry } from "@molis-ai/molis-work-ui-host";

const MAX_ENTRIES = 200, MAX_VIEWS = 32, MAX_COMPANIONS = 32;
const KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const CONTROL = /[\u0000-\u001f\u007f]/gu;

/** Names the shell shows are one line; a longer one is cut, not refused. */
function line(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const cut = [...value.replace(CONTROL, " ").trim()].slice(0, max).join("").trim();
  return cut === "" ? null : cut;
}

const key = (value: unknown): string | null => typeof value === "string" && KEY.test(value) ? value : null;

function sanitizeView(view: DirectoryView, icons: ReadonlySet<string>, chosen: boolean): DirectoryView | null {
  const viewId = key(view.view_id), title = line(view.title, 80);
  if (!viewId || !title || !(UI_VIEW_SLOTS as readonly string[]).includes(view.slot)) return null;
  const known = (name: unknown) => typeof name === "string" && icons.has(name) ? name : undefined;
  const station = view.creates ? key(view.creates.station) : null, createTitle = view.creates ? line(view.creates.title, 40) : null;
  const createLabel = line(view.creates?.label, 40);
  const startTitle = view.start ? line(view.start.title, 80) : null, hint = view.start ? line(view.start.hint, 200) : null;
  const icon = known(view.icon), startIcon = known(view.start?.icon);
  return {
    view_id: viewId, slot: view.slot, title,
    ...(icon ? { icon } : {}),
    ...(view.accepts_objects === true ? { accepts_objects: true } : {}),
    ...(view.slot === "side" && view.context_binding === "focused-object" ? { context_binding: view.context_binding } : {}),
    ...(view.slot === "side" && view.opens_items === true ? { opens_items: true } : {}),
    ...(typeof view.order === "number" && Number.isFinite(view.order) ? { order: view.order } : {}),
    ...(view.group && (UI_VIEW_GROUPS as readonly string[]).includes(view.group) ? { group: view.group } : {}),
    ...(view.hue && (UI_VIEW_HUES as readonly string[]).includes(view.hue) ? { hue: view.hue } : {}),
    // The backbone and the extend entries are the Host's to give: a plugin installed at run time is neither. (A view's
    // `pinned_default` is not carried: the top strip keeps no plugins of its own, specs/screen-polish §3 方案 C.)
    ...(chosen && view.slot === "navigator" && view.rail && (UI_VIEW_RAILS as readonly string[]).includes(view.rail) ? { rail: view.rail } : {}),
    ...(station && createTitle ? { creates: { station, title: createTitle, ...(createLabel ? { label: createLabel } : {}) } } : {}),
    ...(startTitle && hint ? { start: { title: startTitle, hint, ...(startIcon ? { icon: startIcon } : {}) } } : {}),
  };
}

/**
 * The directory as the shell may draw it. What a Manifest declares is text from whoever published the plugin: keys are held to a
 * plain pattern (they sit in attributes and selectors), names and titles are cut to a line, an icon the design system does not
 * know is dropped (the shell falls back to its default; a plugin never names a URL or artwork), and a group, slot or view that
 * is not one the Host defines is dropped. Escaping for HTML is the writer's, at each place the text is written.
 */
export function sanitizePluginDirectory(directory: PluginDirectory): PluginDirectory {
  const icons = new Set<string>(registeredIconNames());
  const seen = new Set<string>();
  const entries: PluginDirectoryEntry[] = [];
  for (const entry of directory.slice(0, MAX_ENTRIES)) {
    const id = key(entry.id), pluginId = key(entry.plugin_id), name = line(entry.name, 80), summary = line(entry.summary, 120);
    if (!id || !pluginId || !name || seen.has(id)) continue;
    seen.add(id);
    const chosen = entry.chosen === true;
    const views = (entry.ui.views ?? []).slice(0, MAX_VIEWS).flatMap(view => { const clean = sanitizeView(view, icons, chosen); return clean ? [clean] : []; });
    const offers = PLUGIN_OFFERS.filter(offer => Array.isArray(entry.offers) && entry.offers.includes(offer));
    entries.push({ id, plugin_id: pluginId, name, ...(summary ? { summary } : {}), ...(offers.length ? { offers } : {}), chosen,
      ...(chosen ? trustedMarks(entry) : homeMarks(entry)), ui: { views } });
  }
  return entries;
}

/** The mark a plugin the Home runs carries: only when exactly `true`. */
function homeMarks(entry: PluginDirectoryEntry): Pick<PluginDirectoryEntry, "home"> {
  return entry.home === true ? { home: true as const } : {};
}

/**
 * The Host's marks on a chosen entry: a flag only when exactly `true`, companions as distinct keys (at most {@link MAX_COMPANIONS}), of
 * those the ones it requires (absent: all of them), and its one-line reason for each dependency it worded one for.
 */
function trustedMarks(entry: PluginDirectoryEntry): Pick<PluginDirectoryEntry, "home" | "companions" | "requires" | "dependency_reasons"> {
  const companions = [...new Set((Array.isArray(entry.companions) ? entry.companions : []).flatMap(value => { const clean = key(value); return clean ? [clean] : []; }))].slice(0, MAX_COMPANIONS);
  const requires = Array.isArray(entry.requires) ? companions.filter(companion => entry.requires!.includes(companion)) : undefined;
  // Why it depends on each plugin, keyed by that plugin's id: what a removal of that plugin says it takes from this one (V10).
  const given = entry.dependency_reasons && typeof entry.dependency_reasons === "object" ? Object.entries(entry.dependency_reasons) : [];
  const reasons = given.flatMap(([id, reason]) => {
    const clean = key(id), text = line(reason, 200);
    return clean && text ? [[clean, text] as const] : [];
  }).slice(0, MAX_COMPANIONS);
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
  readonly accepts_objects: boolean;
  readonly hue: string | null;
  readonly order?: number;
  /** The side tab (`plugin:<id>/<view>`) opening this plugin lands in, when its only place is a side view. */
  readonly side?: string;
  /** The side tab an open naming one of its items lands in first, when it also has a work-area place (`opens_items`). */
  readonly side_item?: string;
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
    ...PLATFORM_NAVIGATION.map(({ id, accepts_objects, hue }) => ({ id, accepts_objects, hue, ...place(id) })),
    ...directory.map(entry => ({
    id: entry.id,
    accepts_objects: entry.ui.views.some(view => view.accepts_objects === true),
    hue: entry.ui.views.find(view => view.hue !== undefined)?.hue ?? null,
    ...place(entry.id),
    ...side(entry.id),
  }))];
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
