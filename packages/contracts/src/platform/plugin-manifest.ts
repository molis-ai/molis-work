import type { PluginFrameStyleFeature, UiIconDeclaration, UiPageRouteDeclaration, UiRecordRowDeclaration, UiViewDeclaration } from "./ui.js";
import type { UiHelpDeclaration } from "./ui-help.js";
import { PLUGIN_CONTRIBUTION_POINTS, type InvalidateTopic, type PluginContributionPoint, type PluginRefreshPolicy } from "./refresh.js";
import type { PluginEventsDeclaration } from "./plugin-events.js";
import type { PluginPortsDeclaration } from "./plugin-wiring.js";
import type { AgentManifest } from "./plugin-agent.js";
import type { PluginLocalesDeclaration, TextRef } from "./ui-text.js";
export type { PluginLocalesDeclaration } from "./ui-text.js";
import { PLATFORM_ID_PREFIX, type PluginUuid } from "./plugin-identity.js";
/** Moved to the identity contract (batch 113); re-exported so every caller keeps its import. */
export { PLATFORM_ID_PREFIX } from "./plugin-identity.js";

/** The permission a Plugin declares to name the websites it uses in the side panel browser (specs/archive/side-panel D16). */
export const SURFACE_BROWSER_PERMISSION = "surface:browser";

/**
 * Where a provider's own routes are served: `/api/plugins/<id>` for a plugin, `/api/platform/<name>` for a platform part the runtime
 * hosts (`system.shelf` → `/api/platform/shelf`, 第 44B 批).
 */
export function pluginRouteBase(pluginId: string): string {
  return pluginId.startsWith(PLATFORM_ID_PREFIX) ? "/api/platform/" + pluginId.slice(PLATFORM_ID_PREFIX.length) : "/api/plugins/" + pluginId;
}

/** The first stage, or first navigator, in a Manifest or its directory projection. */
export function stageOpeningView(manifest: PluginManifest | { readonly ui: { readonly views: readonly UiViewDeclaration[] } }): UiViewDeclaration | undefined {
  const views = manifest.ui?.views ?? [];
  return views.find(view => view.slot === "stage") ?? views.find(view => view.slot === "navigator");
}

/** Manifest `local_access`: which of the two the plugin's own code does, and why, in the plugin's own words. */
export interface PluginLocalAccessDeclaration {
  readonly files?: boolean;
  readonly network?: boolean;
  readonly reason_text: TextRef;
}

export type PluginDeployment = "local" | "server";
/**
 * `app` is a v2 Plugin that contributes views, commands, routes, ports and
 * events. `native` stays the v1 first-party entry; `integration` stays the
 * Provider shape. `content` is a plugin with only declarations (「只有声明的插件」,
 * specs/skill-packs/contract-design.md §3): no entrypoint, permission, capability,
 * 成果 type or UI contribution, only the keys the SDK's `inspectContentPlugin`
 * allows; it is installed from a content package and never started.
 * The kind selects the contribution, never the trust level.
 */
export type PluginKind = "native" | "integration" | "app" | "content";

/**
 * One permission a Plugin declares. Install means grant (user decision 2026-11-28): the person's one consent when adding the Plugin
 * covers every declared permission, and each is in effect while the installation is enabled; there is no switch per permission.
 */
export interface PluginPermissionDeclaration {
  permission: string;
  reason: string;
  /** Localized display reason (single-line, no arguments/plurals, max 200 chars). Falls back to `reason` when omitted. */
  reason_text?: TextRef;
  /**
   * Only with `surface:browser`: the sites the Plugin's work opens or acts on in the side panel browser, each an exact
   * origin (`https://example.com`, no path, query or fragment). Shown to the person before the Plugin is added.
   */
  origins?: readonly string[];
}

/** The websites a Plugin says it uses in the side panel browser; empty when it declares none. */
export function browserSiteDeclarations(manifest: { readonly permissions: readonly PluginPermissionDeclaration[] }): readonly string[] {
  return manifest.permissions.find(item => item.permission === SURFACE_BROWSER_PERMISSION)?.origins ?? [];
}

export interface PluginEntrypointManifest {
  deployment: PluginDeployment;
  entrypoint: string;
}

/**
 * A contract dependency, never an implementation dependency. Any registered
 * provider of `capability_id` satisfies it.
 */
export interface PluginRequirementDeclaration {
  capability_id: string;
  /** An unsatisfied optional requirement degrades the Plugin; it does not block it. */
  optional?: boolean;
  reason: string;
}

export type PluginRouteMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/**
 * One HTTP route the Host mounts under `/api/plugins/<plugin_id>/`. `path` is a
 * pattern with `:name` segments; the Plugin never owns the prefix or the router.
 */
export interface PluginRouteDeclaration {
  route_id: string;
  method: PluginRouteMethod;
  path: string;
  /** Permission the caller's session must hold. Omitted means the Plugin's own grants suffice. */
  permission?: string;
  /**
   * The largest request body, in bytes, the Host reads for this route (at most 96 MiB, including JSON/base64 overhead). Omitted, the Host's default for every
   * plugin route: 12 MiB (batch 109, user 2026-11-28); a route may declare a smaller or a larger one.
   */
  max_body_bytes?: number;
  /**
   * `"ndjson"` (POST only): the answer is a stream of `PluginRouteStreamLine`s. The handler reports progress through the request's
   * `emit`; the Host writes each as a `progress` line and ends the stream with one `result` or `error` line, which only the Host
   * writes. The stream ends at once when the call is cancelled, the person leaves, or the plugin stops or is replaced.
   */
  stream?: "ndjson";
}

/**
 * The files a plugin can read from an imported 成果: the lower-case extensions with their dot, and whether a file the 成果库 kept as
 * extracted text (an original too big to hold inline) counts when that text is not empty.
 */
export interface ArtifactFileDeclaration {
  extensions: string[];
  stored_text?: boolean;
}

/**
 * One kind of link from a Plugin's objects to a 成果 version in the context ledger (「被谁引用」, 「目标的输入与交付物」). `role` is what the
 * object does with the version: takes it as an input, or hands it in as an output; `proposal` marks the edge written for a person to
 * confirm before the plain kind is.
 */
export interface ArtifactLinkDeclaration {
  kind: string;
  role: "input" | "output";
  proposal?: boolean;
}

/**
 * Where a plugin runs (PG-011). Absent: once in each partition that enables it. `scope: "home"` is for a hosted platform surface and a
 * signed integration package, whose registry is the Home's (BL-530, S-80); no catalog plugin says it (batch 109-3).
 */
export interface PluginRuntimeDeclaration {
  readonly scope: "home";
}
/** A bad list costs one message per entry, and a language is a file in the package: far more than any plugin translates into, so the author's mistake, not a real need. */

/** The pattern of an object kind a plugin may give context text for in the person's page (GAS-01). */
export const UI_SUBJECT_CONTEXT_KIND_PATTERN = "^[a-z][a-z0-9_-]{0,63}$";
export const isUiSubjectContextKind = (value: unknown): value is UiSubjectContextKind =>
  typeof value === "string" && new RegExp(UI_SUBJECT_CONTEXT_KIND_PATTERN, "u").test(value);
export type UiSubjectContextKind = string;
/**
 * Text a plugin keeps about an object another plugin owns (GAS-01), declared so that the person's own page can read it without the
 * owner naming the plugin: Feed's original message of a Goal made from it, for the prompt that advances that Goal. `action` is the
 * `capability_id` of one of the same Manifest's own actions, a query for the person (audience `user`) that only reads, with one
 * version, under the same rule as `stage_data`. The Host calls it as the person in the project, with only that action's own
 * permissions and with exactly `{ <subject_kind>_id }`, and takes `{ source_context: string }` or `null`; no Agent, workflow, MCP
 * client or other plugin reaches it through this declaration. One declaration per kind.
 */
export interface UiSubjectContextDeclaration {
  readonly subject_kind: UiSubjectContextKind;
  readonly action: string;
}

/** Where the person's page reads it: `GET` with exactly `kind` and `id` in the query, under the project's route prefix. */
export const SUBJECT_CONTEXT_PATH = "/api/host/subject-context";

/** What the person's page receives for one object: each answering plugin's text in discovery order. */
export interface SubjectContextAnswer {
  readonly contexts: ReadonlyArray<{ readonly plugin_id: string; readonly source_context: string }>;
}

/**
 * File types this plugin can preview, import, or export (S07).
 * Matching by extension or MIME type is a discovery hint for listing/opening handlers, never a grant (`C-03`/`C-11`).
 */
export interface PluginFileHandlerDeclaration {
  /** Lower-case file extensions with their leading dot (e.g. `.md`, `.csv`). */
  readonly extensions?: readonly string[];
  /** Standard MIME types (e.g. `text/markdown`, `application/json`, or `image/*`). */
  readonly mime_types?: readonly string[];
  /** View ID declared in `ui.views[]` that previews matching files. */
  readonly preview_view?: string;
  /** Action `capability_id` declared in `actions[]` that imports matching files. */
  readonly import_action?: string;
  /** Registered material reader. Discovery carries no authority to pass file bytes to its action. */
  readonly extract_action?: string;
  /** Directory basenames this extractor skips when matching a relative path. */
  readonly skip_directories?: readonly string[];
  /** Action `capability_id` declared in `actions[]` that exports matching files. */
  readonly export_action?: string;
}

export interface PluginManifest {
  /** Portable collections; requires an authorized owner adapter. */
  sync?: import("./plugin-sync.js").PluginSyncDeclaration;
  /** The plugin's one identity (batch 113 W1-c): a UUID minted when it was made; a built-in plugin holds a fixed one. */
  plugin_uuid: PluginUuid;
  /**
   * Optional UUID of a predecessor plugin whose read-only partition library and owner files this plugin may read once the person agrees at
   * install (`services.predecessor`, S14). Upgrading a plugin's schema or identity installs a new UUID; the predecessor stays untouched.
   */
  supersedes?: PluginUuid;
  name: string;
  /** The displayed Manifest name. Each view's own title is independent. Without usable words, show `name`. */
  name_text?: TextRef;
  kind: PluginKind;
  /** Optional display-only author label (SLIM-08 / Decision 70: identity is `plugin_uuid` alone). */
  publisher?: {
    publisher_id: string;
  };
  /** One sentence for the plugin market and the page heading, at most 120 characters once trimmed. Without one the market lists the plugin by its name. */
  summary?: string;
  /** The displayed summary, independent of the Manifest name and view title. */
  summary_text?: TextRef;
  entrypoints: PluginEntrypointManifest[];
  permissions: PluginPermissionDeclaration[];
  capabilities: {
    provides: string[];
  };
  /**
   * Types this Plugin pins into the 成果库 (versions people keep and cite), and the 成果 types it reads. Each produced
   * type names itself (`title`, e.g. 「文档」) and its preview action (A4): one of this Plugin's actions defined with
   * `defineArtifactPreviewAction`. A type whose work objects can be pinned on the spot (a Goal handing one in, A5) also
   * names its pin action, defined with `defineArtifactPinAction`.
   * `title_text` may select a fixed line in this Plugin's language files for display. `title` stays the declaration's original.
   * A type pinned from a work object names its compare action (`defineArtifactCompareAction`): whether the version still
   * matches the object, for 「原文已改」 (A4b).
   * 「从这一版继续」 (A4b) and the files a plugin reads of an imported one (PG-079) are not here: they are an intake that accepts
   * `[{ kind: "artifact", artifact_types, file? }]` on the plugin's `defineArtifactContinueAction` (contract-design §2.3).
   */
  artifacts: {
    produces: Array<{ artifact_type_id: string; schema_version: number; title?: string; title_text?: { key: string }; preview?: { capability_id: string }; pin?: { capability_id: string }; compare?: { capability_id: string };
      /** Payload keys whose text a person reads, beyond the platform's own (title, text, body…): system search indexes them for this type (M12). */
      searchable_fields?: readonly string[];
      /** A person may copy this type's text out of the project (Shelf takes it), read through this Plugin's document or preview role. */
      copy_out?: true }>;
    /** Authorizes reading other producers' versions and document bodies of exactly this type/schema; action permission still applies. */
    consumes: Array<{ artifact_type_id: string; schema_version: number }>;
    /** The kinds of link this Plugin writes between its own objects and exact 成果 versions; one Plugin owns a kind. */
    links?: ArtifactLinkDeclaration[];
  };
  /** Exchange data this Plugin records for others and reads from them; kept out of the 成果库. A type is either a 成果 type or a process item type. */
  process_items?: {
    /** `copy_out`: as on a 成果 type, a person may copy this item's text out of the project (Shelf takes it). */
    produces: Array<{ artifact_type_id: string; schema_version: number; copy_out?: true }>;
    /** The same type/schema authorization for process-item versions and their exported document bodies. */
    consumes: Array<{ artifact_type_id: string; schema_version: number }>;
  };
  ui: {
    contributions: string[];
    /** Optional plugin-level icon: a platform icon name (`PLUGIN_ICON_NAMES`) or a packaged SVG (`{ svg_path }`, C-03/C-05, S11). */
    icon?: UiIconDeclaration;
    /** where each contribution is placed. Absent means the Host places nothing. */
    views?: UiViewDeclaration[];
    /** the GET pages of the project the Plugin answers, as data the Host matches (T-116). A view's `stage_data.input` names parameters declared here. */
    page_routes?: UiPageRouteDeclaration[];
    /** text this Plugin gives about another owner's objects, read by the person's own page (GAS-01). */
    subject_context?: UiSubjectContextDeclaration[];
    /** The Plugin's languages, provided as one file per declared language. */
    locales?: PluginLocalesDeclaration;
    /** On-demand help topics for this Plugin's pages, resolved from its language files (VUX-55). */
    help?: UiHelpDeclaration;
    /** Optional row selector & dataset key a search hit or placement jump opens on this Plugin's page (113-B1). */
    search_row?: UiRecordRowDeclaration;
    /** Optional row selector & dataset key a record tab opens from; falls back to `search_row` when absent (113-B1). */
    record_row?: UiRecordRowDeclaration;
    /** Optional specialized platform feature stylesheets prepended into this framed Plugin's `srcdoc` frame (113-B1). */
    style_features?: readonly PluginFrameStyleFeature[];
  };
  /** named, typed connection points wired by the user inside a project. */
  ports?: PluginPortsDeclaration;
  /** events this Plugin publishes and the exact sources it listens to. */
  events?: PluginEventsDeclaration;
  /** HTTP routes the Host mounts on the Plugin's behalf. */
  routes?: PluginRouteDeclaration[];
  /** Capability contracts required before activation. */
  requires?: PluginRequirementDeclaration[];
  /** roles, prompts, skills and subagents for an Agent-backed Plugin. */
  agent?: AgentManifest;
  /**
   * Methods this Plugin offers to other Agents for business work (the Assistant, a Character): how to do something
   * in its domain with the capability gateway. Bodies ship in the package; the Host registers them with the Plugin and
   * gives them to a round only by id and version. `agent.skills` is the Plugin's own Agent's; this is for others.
   */
  methods?: import("./plugin-agent.js").PluginMethodDeclaration[];
  /** The plugin's own tables, by scope (PG-020, specs/archive/plugin-project-database). */
  databases?: import("./plugin-database.js").PluginManifestDatabases;
  /**
   * The platform's overview tables this plugin keeps in its partition library (specs/unified-partition-plugins §6.1): only the kinds and
   * the name the overview shows; no columns, no SQL. The table is `OVERVIEW_TABLE_SQL`, kept with the SDK's `overviewRows`.
   */
  overview_projection?: import("./plugin-overview.js").PluginOverviewProjectionDeclaration;
  /**
   * Policy blocks of aggregate surfaces (`PLUGIN_CONTRIBUTION_POINTS`). Taking part is declared on an action (its role or type tag), never
   * by a pointer here; these blocks only carry how the plugin's slice refreshes. A search source carries its own policy on the action's
   * `search_source`, because one plugin may list several.
   */
  home?: { readonly refresh?: PluginRefreshPolicy };
  mainline?: { readonly refresh?: PluginRefreshPolicy };
  badges?: { readonly refresh?: PluginRefreshPolicy };
  /** Facts this plugin reports to the observation layer, collected into the coverage plan (specs S22; replaces the registration field). */
  observation?: { readonly coverage?: readonly import("./plugin-registration.js").PluginObservationCoverageDeclaration[] };
  /** Optional file extensions / MIME types this plugin can preview, import, or export (S07). */
  file_handlers?: readonly PluginFileHandlerDeclaration[];
  /** What this plugin can push from the personal space into a project (§7.1); the push itself arrives in batch 111. */
  push?: import("./plugin-partition.js").PluginPushDeclaration;
  /** The one market group the plugin is listed under (user 2026-11-24, eight groups). */
  market?: import("./plugin-partition.js").PluginMarketDeclaration;
  /** Other plugins this one relies on in the same partition; `enable_with` turns one on with it (V9). */
  dependencies?: readonly import("./plugin-partition.js").PluginDependencyDeclaration[];
  /** The programs of the platform's restricted version-control executor this plugin runs (`services.vcs`, with `vcs:run`; batch 109-2). */
  vcs?: import("./plugin-vcs.js").PluginVcsDeclaration;
  /** The person-reviewed operations this plugin starts, each with its permission `review:<kind>` (`services.reviews`; batch 109-2). */
  reviews?: import("./plugin-reviews.js").PluginReviewsDeclaration;
  /** Settings that follow the person, not a partition (`services.personSettings`); only a `preference` may be `portable`. */
  person_settings?: import("./plugin-partition.js").PluginPersonSettingsDeclaration;
  /** Bounded state metadata. Transitions are defined in implementation code. */
  state_machines?: readonly import("./plugin-state-machines.js").StateMachineDeclaration[];
  /** The plugin's own files in the Home (`services.ownerFiles`, PG-102): a root and its top-level entries, like `databases.home` declared here and nowhere else. */
  owner_files?: import("./plugin-owner-files.js").PluginOwnerFilesDeclaration;
  /** The image connections this plugin uses (`services.imageGeneration`, PG-102): the namespace its bindings live in and the permissions that read, bind and generate. */
  image_generation?: import("./plugin-image-generation.js").PluginImageGenerationDeclaration;
  /**
   * Where this plugin runs, written here and nowhere else (PG-011). Left out, it is a project plugin. `home` is the Host's own Home
   * Runtime: only code of the Host's build is started there; an installed code package that writes it is refused at install
   * (`plugin.home_scope_unavailable`).
   */
  runtime?: PluginRuntimeDeclaration;
  /**
   * The plugin's code reads or writes this machine's files, or reaches the network by itself, outside the platform's services
   * (batch 113, contract-identity-design §2.6). The person is asked once at install; agreeing records a lasting `local:files` /
   * `local:network` grant under the plugin's UUID, revocable at any time. Left out, the plugin uses only the platform's services.
   */
  local_access?: PluginLocalAccessDeclaration;
  /** The command-line tools this plugin looks for on this machine (`services.localTools`, PG-112): names and directories declared here, found by the platform, never run by it. */
  local_tools?: import("./plugin-local-tools.js").PluginLocalToolsDeclaration;
  /** the kinds of subject its objects are for Attention, with `attention:write` (`services.attention`, PG-087). */
  attention?: import("./plugin-attention.js").PluginAttentionDeclaration;
  /**
   * places where the plugin may use an account the person binds, with `connections:use` (`services.connections`, S-57). `connections:use`
   * may stand without them: then it is the person's one agreement that what the plugin sets off (a source pull, a call its own page hands
   * on) may reach their connected accounts, and the plugin gets no `services.connections` (batch 113 #2627, decision 70).
   */
  connections?: import("./plugin-connections.js").PluginConnectionsDeclaration;
  /** the services whose accounts this plugin works with and the cards shown for them (PG-046). Declaring one gives no right to any connection. */
  connection_services?: readonly import("./plugin-integrations.js").PluginConnectionServiceDeclaration[];
  /** what this plugin does with those services: pull a Feed source, or import a document (PG-046). */
  integrations?: readonly import("./plugin-integrations.js").PluginIntegrationDeclaration[];
  /** Exclusive ids of pure source presentations supplied by this integration. */
  source_presentations?: readonly string[];
  /** kept jobs for this installation (`services.background.keep`). */
  background?: { jobs: readonly import("./plugin-background.js").PluginJobDeclaration[] };
  /** Stable setting entries and the declaring owner’s read and write actions. */
  settings_entries?: import("./settings.js").SettingsDeclaration;
  /** A content pack's Blueprint files. The default is blueprint.json; this lists the translated editions. */
  blueprint?: { locales: string[] };
  /** Content types this owner can adopt, through its declared actions. */
  adopts?: readonly import("./blueprints.js").AdoptsDeclaration[];
  /** Complete, callable capabilities registered with the system action service. */
  actions?: readonly import("./actions.js").ActionDefinition[];
  /** Actual judgment consumption points, automatically discovered by configuration UIs. */
  action_scenes?: readonly import("./actions.js").ActionSceneDefinition[];
  /** What a background task of another plugin may be allowed to read, one switch per group (`plugin-read-groups.ts`). */
  read_groups?: readonly import("./plugin-read-groups.js").PluginReadGroupDeclaration[];
  /**
   * How its objects are shown in the four basic forms and how the plugin is summed up (`platform/presentation`, specs/shared-sources-and-surfaces §5).
   * `parsePluginManifest` checks it with the SDK's `validatePresentationDeclaration`.
   */
  presentation?: import("./presentation.js").PresentationDeclaration;
  /**
   * The scene this plugin's sessions and runs belong to (PEQ-09): its own short lowercase name (such as `code`), or `common`
   * for none of its own. Memory and Skills use the name; plugins that declare the same one share it (BL-b44-coding-scene-enum).
   */
  memory_scene?: string;
  /**
   * The plugin's own default budgets for the platform services it calls (R2: the caller sets limits). A request's own value wins over
   * these; a value set in neither is no limit of the platform's, only the physical floors (C-01..C-12, L5) remain.
   */
  limits?: PluginLimitsDeclaration;
}

/** Default budgets by service, each value a positive integer; `parsePluginManifest` refuses any other key. */
export interface PluginLimitsDeclaration {
  /** A public-feed pull (`services.sourcePull.pull`, kind `public_feed`). */
  readonly public_feed_pull?: import("./plugin-source-pull.js").PublicFeedPullLimits;
}

/** One surface a Manifest opts into, with the policy written there and the Manifest path an author tool points at. */
export interface PluginContributionPolicy {
  readonly point: PluginContributionPoint["id"];
  readonly topic: InvalidateTopic;
  readonly path: string;
  readonly refresh?: PluginRefreshPolicy;
}

type Loose = Record<string, unknown>;
const loose = (value: unknown): Loose | undefined => typeof value === "object" && value !== null && !Array.isArray(value) ? value as Loose : undefined;
const entries = (value: unknown): readonly unknown[] => Array.isArray(value) ? value : [];
const policy = (point: PluginContributionPoint["id"], topic: InvalidateTopic, path: string, owner: Loose): PluginContributionPolicy => {
  const refresh = loose(owner.refresh) as PluginRefreshPolicy | undefined;
  return { point, topic, path, ...(refresh ? { refresh } : {}) };
};

/**
 * Every surface this Manifest takes part in, in `PLUGIN_CONTRIBUTION_POINTS` order. Reads an authored (unchecked) Manifest as safely as
 * a parsed one: an entry of the wrong shape is skipped, never thrown on.
 */
export function contributionPolicies(manifest: PluginManifest | Readonly<Record<string, unknown>>): PluginContributionPolicy[] {
  const root = manifest as Loose;
  return PLUGIN_CONTRIBUTION_POINTS.flatMap((point): PluginContributionPolicy[] => {
    if (point.id === "views") return entries(loose(root.ui)?.views).flatMap((value, index) => {
      const view = loose(value);
      return view && typeof view.view_id === "string" && view.view_id ? [policy(point.id, `view:${view.view_id}`, `ui.views[${index}]`, view)] : [];
    });
    if (point.id === "search") return entries(root.actions).flatMap((value, index) => {
      const source = loose(loose(loose(value)?.action)?.search_source);
      return source ? [policy(point.id, point.topic, `actions[${index}].action.search_source`, source)] : [];
    });
    const block = loose(root[point.policy]);
    return block ? [policy(point.id, point.topic, point.policy, block)] : [];
  });
}
