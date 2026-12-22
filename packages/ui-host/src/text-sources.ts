import { ActionError, isDeliveredIntake, takesSelectedText, type PersonIntake } from "@molis-ai/molis-work-contracts/platform/actions";
import { browserSiteDeclarations, type PluginFileHandlerDeclaration, type PluginManifest, type PluginMarketDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginFrameStyleFeature, TextRef, UiIconDeclaration, UiLocalePack, UiRecordRowDeclaration, UiViewDeclaration, UiViewIntakeEntries } from "@molis-ai/molis-work-contracts/platform/ui";
import { pluginTextOwner, resolveManifestText, sanitizeSvgDataUri, type ManifestTextResolver, type TextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";

/** A language reader whose owner came from the resource registry or the redeemed Manifest. */
export interface PluginTextReader {
  readonly owner: string;
  /** The owner with the first segment of its keys: `pluginTextOwner(manifest)`, or `platformTextOwner(name)` for a platform owner. */
  readonly textOwner: TextOwner;
  readonly default: string;
  pack(locale: string): UiLocalePack | null;
}

interface Registration { readonly reader: PluginTextReader; readonly t: boolean }

const platform = /* @__PURE__ */ new Map<string, PluginTextReader>();
const activated = new WeakMap<object, Registration>();
// Prefix index for in-process `t` lookups; platform prefixes stay protected while non-platform plugins may share a prefix (A-22).
const prefixes = /* @__PURE__ */ new Map<string, Map<string, { platform: boolean; count: number }>>();

function reservePrefix(owner: TextOwner, isPlatform: boolean): () => void {
  const { prefix } = owner;
  const owners = prefixes.get(prefix) ?? new Map<string, { platform: boolean; count: number }>();
  for (const [existingOwner, existing] of owners) {
    if (existingOwner !== owner.owner && (existing.platform || isPlatform)) {
      throw new ActionError("ui.text_owner_conflict", `Owners ${existingOwner} and ${owner.owner} both claim platform prefix ${prefix}`, { kind: "conflict", text_key: "common.error.conflict" });
    }
  }
  const entry = owners.get(owner.owner) ?? { platform: isPlatform, count: 0 };
  if (isPlatform) entry.platform = true;
  entry.count += 1;
  owners.set(owner.owner, entry);
  prefixes.set(prefix, owners);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--entry.count === 0 && owners.get(owner.owner) === entry) {
      owners.delete(owner.owner);
      if (owners.size === 0 && prefixes.get(prefix) === owners) prefixes.delete(prefix);
    }
  };
}

/** Platform resource owners are the only readers shared by all activations and Homes. */
export function registerPlatformText(reader: PluginTextReader): void {
  reservePrefix(reader.textOwner, true);
  platform.set(reader.owner, reader);
}

/** Keep one reader per live activation, selected by object identity rather than by a plugin or install id. */
export function registerPluginText(reader: PluginTextReader, options: { readonly activation: object; readonly t: boolean }): () => void {
  if (activated.has(options.activation)) throw new Error("Plugin activation already registered its locale files");
  const release = options.t ? reservePrefix(reader.textOwner, false) : undefined;
  const entry = { reader, t: options.t };
  activated.set(options.activation, entry);
  return () => {
    if (activated.get(options.activation) !== entry) return;
    activated.delete(options.activation);
    release?.();
  };
}

/** The exact reader of the supplied activation, for an already checked page, view or invocation. */
export function pluginTextReader(activation: object): PluginTextReader | null {
  return activated.get(activation)?.reader ?? null;
}

export function pluginTextForOwner(owner: string, activation?: object): PluginTextReader | null {
  const scoped = activation && pluginTextReader(activation);
  return scoped?.owner === owner ? scoped : platform.get(owner) ?? null;
}

export function pluginTextOwnerOfPrefix(prefix: string, activation?: object): string | null {
  const scoped = activation && activated.get(activation);
  if (scoped && scoped.t && scoped.reader.textOwner.prefix === prefix) return scoped.reader.owner;
  const owners = prefixes.get(prefix);
  if (!owners) return null;
  for (const [owner, entry] of owners) {
    if (entry.platform && platform.has(owner)) return owner;
  }
  return null;
}

/**
 * What the shell reads of one plugin that runs in the project (W5-06 余项 2, BL-388, BL-542): the declarations of its Manifest
 * that place it, and nothing else. Built-in and installed-at-run-time plugins have this one shape. The Host takes it from the
 * Manifests its Runtimes run, once per page read; it also satisfies the view registry's Manifest subset, so the rail and the
 * create buttons read it the way they read any Manifest.
 */
export interface PluginDirectoryEntry {
  /** Manifest identity for navigation, membership and ownership. */
  readonly plugin_id: string;
  readonly name: string;
  readonly summary?: string;
  /** The group its Manifest lists it under in the market; absent when it names none. */
  readonly market?: PluginMarketDeclaration;
  /** The kinds of its objects the personal space can publish to projects (`push.kinds`); absent when it publishes none. */
  readonly publishes?: readonly string[];
  /**
   * Host-derived marks computed from each plugin's Manifest and the installed catalog, applied identically to built-in and
   * external plugins: whether the plugin declares the Home scope (`home`), and the plugin UUIDs it is enabled with
   * (`companions`). Absent means not marked. The page uses them to draw and pre-tick, while the Host's own catalog decides
   * what a submitted membership change means. Every other plugin runs per partition (batch 109-3): nothing is "personal".
   */
  readonly home?: true;
  /** Manifest UUIDs enabled together by the catalog. */
  readonly companions?: readonly string[];
  /**
   * The companions it cannot work without: removing one of them removes this one too. A companion it only turns on with it (an optional
   * dependency, V10: Coding's Git) is in `companions` and not here, so removing it leaves this one, affected. All of `companions` when absent.
   */
  readonly requires?: readonly string[];
  /**
   * Why it depends on each plugin its Manifest names with a `reason_text` (`dependencies[]`), keyed by that plugin's id, in the current
   * language: what removing that plugin would take from this one, said where a removal names its dependents.
   */
  readonly dependency_reasons?: Readonly<Record<string, string>>;
  /**
   * The platform services its Manifest declares it uses, for a page that points at "the plugin that does this" without naming one:
   * each service block it carries, by its Manifest key (`image_generation`, `connections`, `local_tools`…), and each permission it
   * asks for (`sources:pull_connector`…). Read from the Manifest as written; the directory keeps no list of plugins or offers.
   */
  readonly uses?: readonly string[];
  /**
   * Its creation entry that keeps a sentence at once: on the main stage it takes text, its owner prepares the input and declared the undo,
   * and it makes one thing without a card. The personal space's 「记一句」 offers the plugins that have one; the first is the plugin's.
   * Its `intake_id`, which is one within the plugin; absent means there is none.
   */
  readonly sentence_intake?: string;
  /** Projected file open / import / export handler declarations (S07). */
  readonly file_handlers?: readonly PluginFileHandlerDeclaration[];
  /** Approved `http:`/`https:` origins declared under `surface:browser` for the market card. */
  readonly browser_sites?: readonly string[];
  readonly ui: {
    readonly icon?: string;
    /** Sanitized packaged SVG icon rendered only via `<img src="data:image/svg+xml;charset=utf-8,...">` (S11, C-05). */
    readonly icon_svg_data_uri?: string;
    readonly views: readonly DirectoryView[];
    readonly page_routes?: PluginManifest["ui"]["page_routes"];
    readonly search_row?: UiRecordRowDeclaration;
    readonly record_row?: UiRecordRowDeclaration;
    readonly style_features?: readonly PluginFrameStyleFeature[];
  };
}

export interface DirectoryViewToolbarAction {
  readonly id: string;
  readonly label_text: string;
  readonly icon?: string;
  readonly icon_svg_data_uri?: string;
  readonly action_id?: string;
  readonly event?: string;
}

export type DirectoryView = Omit<UiViewDeclaration, "title_text" | "icon" | "toolbar_actions"> & {
  readonly icon?: string;
  readonly icon_svg_data_uri?: string;
  readonly toolbar_actions?: readonly DirectoryViewToolbarAction[];
} & UiViewIntakeEntries;
export type PluginDirectory = readonly PluginDirectoryEntry[];

/**
 * The Manifest blocks that ask for one of the platform's services (`services.*`): a plugin that carries one uses that service. These are
 * keys of the Manifest contract, named once here for `uses`; no plugin and no page is named.
 */
const SERVICE_BLOCKS = ["connections", "connection_services", "integrations", "image_generation", "local_tools", "local_access", "owner_files",
  "vcs", "reviews", "attention", "background", "events", "ports", "agent", "overview_projection", "person_settings", "sync"] as const satisfies readonly (keyof PluginManifest)[];

export type DirectoryWordSource = Pick<PluginManifest, "plugin_uuid" | "name" | "name_text" | "summary" | "summary_text" | "market" | "push">
  & { readonly ui: Pick<PluginManifest["ui"], "icon" | "views" | "locales" | "page_routes" | "search_row" | "record_row" | "style_features">; readonly actions?: PluginManifest["actions"];
    readonly permissions?: PluginManifest["permissions"]; readonly dependencies?: PluginManifest["dependencies"];
    readonly file_handlers?: PluginManifest["file_handlers"] }
  & Partial<Pick<PluginManifest, (typeof SERVICE_BLOCKS)[number]>>;

/** What `uses` holds for a Manifest: the service blocks it carries, then the permissions it asks for, each once. */
function declaredUses(manifest: DirectoryWordSource): string[] {
  return [...new Set([...SERVICE_BLOCKS.filter(block => manifest[block] !== undefined), ...(manifest.permissions ?? []).map(({ permission }) => permission)])];
}

/**
 * A person's intakes in Manifest order, with the station whose `create` declares one (contract-design §2.3, §2.4): the blank ones a
 * station makes are 「从目标新建…」's kinds. The project home's starting points are composed by the surfaces service, not read here.
 */
function personIntakes(manifest: DirectoryWordSource): { readonly intake: PersonIntake; readonly station?: string }[] {
  return (manifest.actions ?? []).flatMap(({ action }) => {
    const intake = action.intake;
    if (!intake || isDeliveredIntake(intake)) return [];
    const station = action.workflow_content?.role === "create" ? action.workflow_content.id : undefined;
    return [{ intake, ...(station ? { station } : {}) }];
  });
}

/** The first entry that can keep a sentence without asking anything back: what 「记一句」 names when it saves. */
function sentenceIntake(manifest: DirectoryWordSource): string | undefined {
  for (const { action } of manifest.actions ?? []) {
    const intake = action.intake;
    if (intake && takesSelectedText(intake) && intake.prepare && (!intake.places || intake.places.includes("main"))
      && intake.effect !== "proposes" && !intake.multiple && action.undo) return intake.intake_id;
  }
  return undefined;
}

function projectIcon(icon: UiIconDeclaration | undefined, icons?: Readonly<Record<string, string>>): { readonly icon?: string; readonly icon_svg_data_uri?: string } {
  if (typeof icon === "string") return { icon };
  if (icon && typeof icon === "object" && typeof icon.svg_path === "string") {
    const clean = sanitizeSvgDataUri(icons?.[icon.svg_path]);
    return clean ? { icon_svg_data_uri: clean } : {};
  }
  return {};
}

function projectFileHandlers(handlers: PluginManifest["file_handlers"]): PluginFileHandlerDeclaration[] | undefined {
  if (!Array.isArray(handlers) || handlers.length === 0) return undefined;
  const projected: PluginFileHandlerDeclaration[] = [];
  for (const entry of handlers) {
    if (!entry || typeof entry !== "object") continue;
    const extensions = Array.isArray(entry.extensions) ? entry.extensions.filter((value: unknown): value is string => typeof value === "string") : undefined;
    const mime_types = Array.isArray(entry.mime_types) ? entry.mime_types.filter((value: unknown): value is string => typeof value === "string") : undefined;
    const preview_view = typeof entry.preview_view === "string" && entry.preview_view.trim() ? entry.preview_view : undefined;
    const import_action = typeof entry.import_action === "string" && entry.import_action.trim() ? entry.import_action : undefined;
    const export_action = typeof entry.export_action === "string" && entry.export_action.trim() ? entry.export_action : undefined;
    if ((!extensions?.length && !mime_types?.length) || (!preview_view && !import_action && !export_action)) continue;
    projected.push({
      ...(extensions?.length ? { extensions } : {}),
      ...(mime_types?.length ? { mime_types } : {}),
      ...(preview_view ? { preview_view } : {}),
      ...(import_action ? { import_action } : {}),
      ...(export_action ? { export_action } : {}),
    });
  }
  return projected.length ? projected : undefined;
}

/**
 * Project only plain, selected words; a directory never carries a reference or a second language. A plugin is read the same way whether it is
 * running, stopped or only listed (a bundled package, a preview): its own keys by its Manifest's prefix (`pluginTextOwner`), its words only from
 * `resolve`, built from that plugin's own language files (S-84).
 */
export function projectDirectoryWords(manifest: DirectoryWordSource, resolve?: ManifestTextResolver, icons?: Readonly<Record<string, string>>): Pick<PluginDirectoryEntry, "name" | "summary" | "market" | "publishes" | "uses" | "sentence_intake" | "ui" | "dependency_reasons" | "file_handlers" | "browser_sites"> {
  const owner = pluginTextOwner(manifest), copy: WordCopier = (original, ref) => resolveManifestText(owner, original, ref, resolve);
  // A plugin's blank intake is placed on its first navigator or island view: where 「从目标新建…」 opens it.
  const intakes = personIntakes(manifest), launch = (manifest.ui.views ?? []).find(view => view.slot === "navigator" || view.slot === "island");
  const blank = intakes.find(({ intake, station }) => station && intake.accepts?.length === 0);
  const uses = declaredUses(manifest), sentence = sentenceIntake(manifest);
  const fileHandlers = projectFileHandlers(manifest.file_handlers);
  const browserSites = manifest.permissions ? browserSiteDeclarations({ permissions: manifest.permissions }) : [];
  const uiIcon = projectIcon(manifest.ui.icon, icons);
  const views = (manifest.ui.views ?? []).map(declared => {
    const { title_text, icon, toolbar_actions, ...view } = declared, own = declared === launch;
    const create = own && blank && { station: blank.station!, title: blank.intake.title, label: copy(blank.intake.title, blank.intake.title_text) };
    const viewIcon = projectIcon(icon, icons);
    const toolbarActions: DirectoryViewToolbarAction[] | undefined = toolbar_actions?.length
      ? toolbar_actions.map(action => ({
        id: action.id,
        label_text: typeof action.label_text === "string" ? action.label_text : copy(action.id, action.label_text),
        ...projectIcon(action.icon, icons),
        ...(action.action_id ? { action_id: action.action_id } : {}),
        ...(action.event ? { event: action.event } : {}),
      }))
      : undefined;
    return { ...view, ...viewIcon, title: copy(view.title, title_text), ...(toolbarActions ? { toolbar_actions: toolbarActions } : {}),
      ...(create ? { creates: create } : {}) };
  });
  // Only a reason the plugin worded for every language: its plain `reason` is one language and stays where it was written.
  const reasons = (manifest.dependencies ?? []).filter(dependency => dependency.reason_text).map(dependency => [dependency.plugin_uuid, copy(dependency.reason, dependency.reason_text)] as const);
  const { search_row, record_row, style_features, page_routes } = manifest.ui;
  return { ...nameWords(manifest, copy),
    ...(manifest.market ? { market: { category: manifest.market.category } } : {}),
    ...(manifest.push?.kinds.length ? { publishes: manifest.push.kinds.map(({ kind }) => kind) } : {}),
    ...(uses.length ? { uses } : {}), ...(sentence ? { sentence_intake: sentence } : {}), ...(reasons.length ? { dependency_reasons: Object.fromEntries(reasons) } : {}),
    ...(fileHandlers ? { file_handlers: fileHandlers } : {}),
    ...(browserSites.length ? { browser_sites: browserSites } : {}),
    ui: {
      ...uiIcon,
      views,
      ...(page_routes?.length ? { page_routes } : {}),
      ...(search_row ? { search_row } : {}),
      ...(record_row ? { record_row } : {}),
      ...(style_features?.length ? { style_features } : {}),
    } };
}

/** What `pluginNameWords` reads of a Manifest: its name, summary and declared words (`ui.locales`, whose `text_prefix` keys them). */
export type PluginNameWordSource = Pick<PluginManifest, "plugin_uuid" | "name" | "name_text" | "summary" | "summary_text"> & { readonly ui: Pick<PluginManifest["ui"], "locales"> };

/**
 * A plugin's own name and summary in the current language, for a list that names a plugin without placing it (the AI kit, grants, a scene):
 * read like `projectDirectoryWords`, by the prefix its Manifest declares, so its views are never read.
 */
export function pluginNameWords(manifest: PluginNameWordSource, resolve?: ManifestTextResolver): { name: string; summary?: string } {
  const owner = pluginTextOwner(manifest);
  return nameWords(manifest, (original, ref) => resolveManifestText(owner, original, ref, resolve));
}

type WordCopier = (original: string, ref?: TextRef) => string;

const nameWords = (manifest: PluginNameWordSource, copy: WordCopier): { name: string; summary?: string } =>
  ({ name: copy(manifest.name, manifest.name_text), ...(manifest.summary === undefined ? {} : { summary: copy(manifest.summary, manifest.summary_text) }) });
