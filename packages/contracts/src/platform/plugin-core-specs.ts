import { defineErrorCodes } from "./action-errors-and-client.js";
import type { TextArgs, PluginLocalesDeclaration, TextRef } from "./ui-surface-types.js";
import type { PluginLifecycleState } from "./plugin.js";
import type { PluginFrameStyleFeature, UiIconDeclaration, UiPageRouteDeclaration, UiRecordRowDeclaration, UiViewDeclaration } from "./ui.js";
import type { UiHelpDeclaration } from "./ui-core-types.js";
import { PLUGIN_CONTRIBUTION_POINTS, type InvalidateTopic, type PluginContributionPoint, type PluginRefreshPolicy } from "./refresh.js";
import type { PluginEventsDeclaration } from "./plugin-events.js";
import type { PluginPortsDeclaration } from "./plugin-wiring.js";
import type { AgentManifest } from "./plugin-agent.js";
import { PLATFORM_ID_PREFIX, type PluginUuid } from "./plugin-identity.js";
import type { PushLocalRefDeclaration } from "./push-publication.js";

export type { PluginLocalesDeclaration } from "./ui-surface-types.js";
/** Moved to the identity contract (batch 113); re-exported so every caller keeps its import. */
export { PLATFORM_ID_PREFIX } from "./plugin-identity.js";

// ── plugin-errors.ts ──

/** Current Runtime and authoring refusals. Each kind says what the reason names: a denied grant or capability is forbidden (403), two claims on one id or definition conflict (409), an absent package or preview is not found (404), a scope or package that cannot run now is unavailable (503); the rest are the caller's or author's mistake (400). */
export const pluginErrors = /* @__PURE__ */ defineErrorCodes("plugin", {
  capability_denied: "forbidden",
  /** A capability the plugin `requires` is offered by nothing in this partition. */
  capability_missing: "unavailable",
  consent_required: "invalid",
  consent_unknown: "not_found",
  contribution_unredeemed: "invalid",
  declaration_invalid: "invalid",
  definition_conflict: "conflict",
  definition_missing: "invalid",
  entrypoint_missing: "invalid",
  event_type_missing: "invalid",
  event_type_undeclared: "invalid",
  executor_failed: "invalid",
  /** A package that cannot be exported (`details.reason`: `not_content_package`, `package_missing`; capability-pack §4.9). */
  export_unavailable: "not_found",
  grant_denied: "forbidden",
  home_scope_unavailable: "unavailable",
  id_namespace_conflict: "conflict",
  in_process_denied: "forbidden",
  install_replaced: "invalid",
  integration_declaration_conflict: "conflict",
  integration_unavailable: "unavailable",
  manifest_invalid: "invalid",
  /** A plugin said something under a kind its Manifest's `notifications.channels` does not declare. */
  notification_channel_not_declared: "invalid",
  package_invalid: "invalid",
  /** The package an installation names is not in the package store: no bundle, or no entry file (BL-915). Not the same as one there and not valid. */
  package_missing: "not_found",
  /**
   * The release that preinstalled a package no longer ships it and the Home never kept one of that UUID (129-6 ②): the plugin does not
   * run; its installation and data stay until the person uninstalls it, and a later release shipping it again brings it back.
   */
  package_withdrawn: "unavailable",
  permission_invalid: "invalid",
  preview_unknown: "not_found",
  quarantined: "invalid",
  rule_key_reserved: "invalid",
  judgment_use_not_declared: "forbidden",
  state_invalid: "invalid",
  /** An in-process stop hook still pending when the Host stopped waiting (BL-367); a local diagnostic, never a lifecycle failure. */
  stop_timeout: "timeout",
  storage_denied: "forbidden",
  storage_input_invalid: "invalid",
  /** Something only a plugin the person has kept can do (join a project), asked of one they are still trying (batch 114-2). */
  trial_only: "conflict",
  /** The person did not agree, or no longer agrees, to have better versions of what they are trying put in place by themselves. */
  trial_renewal_denied: "forbidden",
  /** An uninstall stopped the installation and wrote its tombstone but did not finish the Host's cleanup (BL-915): kept on the row, listed, retried with the first data choice; nothing installs, enables or upgrades over it. */
  uninstall_cleanup_pending: "unavailable",
  upgrade_required: "invalid",
});

/**
 * One reason a declaration was refused, pointing at the Skill and the package file when there is one, e.g.
 * `{ skill_id: "meeting-notes", path: "skills/meeting-notes/SKILL.md", reason: "Missing in package" }`. A `plugin.declaration_invalid`
 * from the Manifest or package checks carries all of them as `details.problems`, in the order found; `reason` is the English developer
 * message, while optional `code` / `text_key` / `text_args` let author UIs render a localized sentence across all 3 languages.
 */
export interface PluginDeclarationProblem {
  skill_id?: string;
  path?: string;
  code?: string;
  text_key?: string;
  text_args?: TextArgs;
  reason: string;
}

// ── plugin-installations.ts ──

/** Public installation metadata in this activation's scope; no grants, credentials, entrypoint or private paths. */
export interface PluginInstallationView {
  install_id: string;
  installation_generation: string;
  plugin_id: string;
  publisher_id: string;
  name: string;
  state: PluginLifecycleState;
}

/** Requires plugins:read. A project client never reads another project's installations. */
export interface PluginInstallationClient {
  list(): readonly PluginInstallationView[];
  /** Includes a known uninstalled record so owners can clean up; missing or another scope returns null. */
  get(installId: string): PluginInstallationView | null;
}

// ── plugin-manifest.ts ──

/** The permission a Plugin declares to name the websites it uses in the side panel browser (specs/archive/side-panel D16). */
export const SURFACE_BROWSER_PERMISSION = "surface:browser";

/**
 * The permission that lets the AI of a plugin's own conversations use the side panel's browser and, while the person has turned AI's use of
 * the computer on, the computer. Held like running a command: agreed when the plugin is installed or enabled in a project, taken back by the
 * person at any time. Sub-tasks and background Agents never get it.
 */
export const AGENT_SIDE_PANEL_PERMISSION = "agent:side-panel";

/** The permission under which the platform's AI works for a plugin: its own conversations and rounds, and what it asks of the Assistant. */
export const AGENT_RUN_PERMISSION = "agent:run";

/** The permission to read the files of the project's folders, which are the person's own. */
export const WORKSPACE_READ_PERMISSION = "workspace:read";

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
/** Without a code entrypoint the Host reads the package's declarations and never starts an instance. */
export function declaresOnly(manifest: { readonly entrypoints?: readonly unknown[] }): boolean {
  return manifest.entrypoints?.length === 0;
}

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

/** Personal-space packages are available in each enabled partition. Hosted platform surfaces and integration declarations are shared. */
export interface PluginRuntimeDeclaration {
  readonly scope: "home";
}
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
  /** Opt in to host-scoped team collaboration rooms. */
  realtime?: { readonly rooms: true };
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
  /** The ids of this Plugin's actions it promises other Plugins, which name them in `requires`. Leave it out when it promises none. */
  capabilities?: {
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
  /** Capabilities of the platform or another Plugin this one cannot start without, unless `optional`. */
  requires?: PluginRequirementDeclaration[];
  /**
   * Every text this Plugin gives a model: the prompts its Agent's roles are composed from and the instructions of its direct model
   * calls. One declaration per `prompts/<prompt_id>.md` in the package, the same for every plugin (specs/prompt-governance §3.10).
   */
  prompts?: readonly import("./model-prompts.js").PromptDeclaration[];
  /** roles and subagents for an Agent-backed Plugin; its prompts are in `prompts`. */
  agent?: AgentManifest;
  /**
   * This Plugin's Skills, for its own Agent and every other (the Assistant, a Character): how to do something
   * in its domain with the capability gateway. Bodies ship in the package; the Host registers them with the Plugin and
   * gives them to a round only by id and version.
   */
  methods?: import("./plugin-agent.js").PluginMethodDeclaration[];
  /** The plugin's own tables, by scope (PG-020, specs/archive/plugin-project-database). */
  databases?: import("./plugin-data-specs.js").PluginManifestDatabases;
  /**
   * The platform's overview tables this plugin keeps in its partition library (specs/unified-partition-plugins §6.1): only the kinds and
   * the name the overview shows; no columns, no SQL. The table is `OVERVIEW_TABLE_SQL`, kept with the SDK's `overviewRows`.
   */
  overview_projection?: import("./plugin-data-specs.js").PluginOverviewProjectionDeclaration;
  /**
   * Policy blocks of aggregate surfaces (`PLUGIN_CONTRIBUTION_POINTS`). Taking part is declared on an action (its role or type tag), never
   * by a pointer here; these blocks only carry how the plugin's slice refreshes. A search source carries its own policy on the action's
   * `search_source`, because one plugin may list several.
   */
  home?: { readonly refresh?: PluginRefreshPolicy };
  mainline?: { readonly refresh?: PluginRefreshPolicy };
  badges?: { readonly refresh?: PluginRefreshPolicy };
  /**
   * The kinds of notification this plugin sends; the person chooses how each one reaches them (`platform/notifications`). Settings ›
   * Notifications lists them, and `services.notifications` and `onDue` take no other.
   */
  notifications?: import("./notifications.js").PluginNotificationsDeclaration;
  /** Facts this plugin reports to the observation layer, collected into the coverage plan (specs S22; replaces the registration field). */
  observation?: { readonly coverage?: readonly import("./plugin-registration.js").PluginObservationCoverageDeclaration[] };
  /** Optional file extensions / MIME types this plugin can preview, import, or export (S07). */
  file_handlers?: readonly PluginFileHandlerDeclaration[];
  /** Object kinds this plugin publishes as fixed versions for projects to reference (§7.1). */
  push?: import("./plugin-core-specs.js").PluginPushDeclaration;
  /** The one market group the plugin is listed under (user 2026-11-24, eight groups). */
  market?: import("./plugin-core-specs.js").PluginMarketDeclaration;
  /** Other plugins this one relies on in the same partition; `enable_with` turns one on with it (V9). */
  dependencies?: readonly import("./plugin-core-specs.js").PluginDependencyDeclaration[];
  /** The programs of the platform's restricted version-control executor this plugin runs (`services.vcs`, with `vcs:run`; batch 109-2). */
  vcs?: import("./plugin-vcs.js").PluginVcsDeclaration;
  /** The person-reviewed operations this plugin starts, each with its permission `review:<kind>` (`services.reviews`; batch 109-2). */
  reviews?: import("./plugin-reviews.js").PluginReviewsDeclaration;
  /** Settings that follow the person, not a partition (`services.personSettings`); only a `preference` may be `portable`. */
  person_settings?: import("./plugin-core-specs.js").PluginPersonSettingsDeclaration;
  /** Bounded state metadata. Transitions are defined in implementation code. */
  state_machines?: readonly import("./plugin-role-state-specs.js").StateMachineDeclaration[];
  /** The plugin's own files in the Home (`services.ownerFiles`, PG-102): a root and its top-level entries, like `databases.home` declared here and nowhere else. */
  owner_files?: import("./plugin-capability-specs.js").PluginOwnerFilesDeclaration;
  /** The plugin makes pictures with the person's image models (`services.imageGeneration`, PG-102): the permission of its own that starts one. */
  image_generation?: import("./plugin-host-specs.js").PluginImageGenerationDeclaration;
  /** Personal-space membership. Installed code still executes in its partition's sandbox. */
  runtime?: PluginRuntimeDeclaration;
  /**
   * The plugin's code reads or writes this machine's files, or reaches the network by itself, outside the platform's services
   * (batch 113, contract-identity-design §2.6). The person is asked once at install; agreeing records a lasting `local:files` /
   * `local:network` grant under the plugin's UUID, revocable at any time. Left out, the plugin uses only the platform's services.
   */
  local_access?: PluginLocalAccessDeclaration;
  /** The command-line tools this plugin looks for on this machine (`services.localTools`, PG-112): names and directories declared here, found by the platform, never run by it. */
  local_tools?: import("./plugin-capability-specs.js").PluginLocalToolsDeclaration;
  /** the kinds of subject its objects are for Attention, with `attention:write` (`services.attention`, PG-087). */
  attention?: import("./plugin-attention.js").PluginAttentionDeclaration;
  /**
   * Each slot asks for an account of a service by id, whoever declared the service. The person chooses the account.
   * With `connections:use` the plugin can use its slots through `services.connections` (S-57). The permission alone lets it
   * initiate a source pull or hand off a call from its page without receiving `services.connections` (decision 70).
   */
  connections?: import("./plugin-connections.js").PluginConnectionsDeclaration;
  /** Services this plugin brings to the platform. To use an account through a slot, also declare the slot in `connections.slots`. */
  connection_services?: readonly import("./plugin-integrations.js").PluginConnectionServiceDeclaration[];
  /** what this plugin does with those services: pull a Feed source, import a document or search the web. */
  integrations?: readonly import("./plugin-integrations.js").PluginIntegrationDeclaration[];
  /** Exclusive ids of pure source presentations supplied by this plugin. */
  source_presentations?: readonly string[];
  /** kept jobs for this installation (`services.background.keep`). */
  background?: { jobs: readonly import("./plugin-capability-specs.js").PluginJobDeclaration[] };
  /** Stable setting entries and the declaring owner’s read and write actions. */
  settings_entries?: import("./settings.js").SettingsDeclaration;
  /** The content of a scene this plugin takes, each type with its own actions to adopt, read back and undo it. */
  adopts?: readonly import("./blueprints.js").AdoptsDeclaration[];
  /** A content pack's Blueprint files. The default is blueprint.json; this lists the translated editions. */
  blueprint?: { locales: string[] };
  /** Complete, callable capabilities registered with the system action service. */
  actions?: readonly import("./actions.js").ActionDefinition[];
  /** Actual judgment consumption points, automatically discovered by configuration UIs. */
  judgment_uses?: readonly import("./actions.js").JudgmentUse[];
  /** What a background task of another plugin may be allowed to read, one switch per group (`plugin-read-groups.ts`). */
  read_groups?: readonly import("./plugin-capability-specs.js").PluginReadGroupDeclaration[];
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
  /** The categories and cards it brings for the person's memory, and the categories of others its AI asks to read (`plugin-memory.ts`). */
  memory?: import("./plugin-memory.js").PluginMemoryDeclaration;
  /**
   * The plugin's own default budgets for the platform services it calls (R2: the caller sets limits). A request's own value wins over
   * these; a value set in neither is no limit of the platform's, only the physical floors (C-01..C-12, L5) remain.
   */
  limits?: PluginLimitsDeclaration;
}

/** Default budgets by service, each value a positive integer; `parsePluginManifest` refuses any other key. */
export interface PluginLimitsDeclaration {
  /** Defaults for one configured source pull. */
  readonly source_pull?: import("./plugin-source-pull.js").SourcePullLimits;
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

// ── plugin-package.ts ──

export interface PluginPackageFile {
  path: string;
  content_base64: string;
}

/**
 * A method's body as its package ships it (`skills/<skill_id>/SKILL.md`), with the method's own `skill_id` as its id and its `summary`
 * as its purpose. Trust comes from the installation, not this text.
 */
export interface PluginAgentBody {
  entry_id: string;
  name: string;
  purpose: string;
  body: string;
}

/** A content pack being assembled before its manifest file is written. */
export interface ContentPackageDraft {
  readonly manifest: Record<string, unknown>;
  readonly files: readonly PluginPackageFile[];
}

export interface PluginPackagePayload {
  manifest: PluginManifest;
  files: PluginPackageFile[];
}

export type PluginPackageBundle = {
  payload: PluginPackagePayload;
};

/**
 * The code package format: one format for every plugin with code, official or not, and it runs in the ExtensionHost (113 X-2a). A
 * `PluginPackageBundle`'s `payload.files` hold these files, relative to the package root, plus one language file per language the
 * Manifest's `ui.locales.available` declares, at `locales/<language>.json`, and the bodies its Manifest's `methods`, `agent` block and `prompts` declare
 * (`skills/<skill_id>/SKILL.md`; `prompts/<prompt_id>.md`). It is what the plugin build writes (the studio's
 * `builds/<build_uuid>/`); a build's diagnostic report is not part of the package.
 */
export const PLUGIN_PACKAGE_FILES = {
  /** The Manifest, the same object as `payload.manifest`. */
  manifest: "manifest.json",
  /** The plugin's code: one self-contained ES module whose default export is its `PluginDefinition`; it runs only in the ExtensionHost. */
  entry: "index.mjs",
  /** Optional: the script of the plugin's pages, one self-contained ES module loaded into each page's `srcdoc` frame. */
  client: "client.mjs",
  /**
   * Optional: the stylesheet of the plugin's pages, plain CSS in UTF-8, linked into each page's `srcdoc` frame after the platform's own
   * sheets. What it may load (`url()`, `@import`) is what the frame's policy lets in: the Host's own assets and nothing else.
   */
  style: "client.css",
  /** The folder of the language files: `locales/<language>.json`, one per language `ui.locales.available` declares. */
  locales: "locales",
  /**
   * The folder of the prompt bodies: one `prompts/<prompt_id>.md` for each of the Manifest's `prompts`. One body, whatever language the
   * person reads in: the Host tells the model which language to reply in.
   */
  prompts: "prompts",
} as const;

/**
 * The content package format for a plugin without code entrypoints. Files are the manifest, declared method bodies
 * and resources, Blueprint and language files. Paths are relative and never contain '..'.
 */
export const CONTENT_PACKAGE_FILES = {
  /** The Manifest, the same object as `payload.manifest`. */
  manifest: "manifest.json",
  /** The folder of every Skill: `skills/<skill_id>/`. */
  skills: "skills",
  /** A Skill's body inside its folder, so `skills/<skill_id>/SKILL.md`. */
  body: "SKILL.md",
} as const;

// ── plugin-partition.ts ──

/**
 * Manifest fields of the unified partitions (specs/unified-partition-plugins §4–§7, batch 106): where the plugin is listed in the market,
 * which other plugins it relies on, the settings that follow the person rather than a partition, and what it can push from the personal
 * space into a project. They are declarations only: batch 106 adds and validates them; the plugins that use them move in 107–111.
 */

/** The market's groups (user 2026-11-24): every plugin is listed under exactly one. */
export const PLUGIN_MARKET_CATEGORIES = ["write", "plan", "data", "media", "knowledge", "develop", "inform", "automate"] as const;
export type PluginMarketCategory = (typeof PLUGIN_MARKET_CATEGORIES)[number];

/** `market` in the Manifest: the one group the market lists the plugin under (UPP-04). */
export interface PluginMarketDeclaration {
  readonly category: PluginMarketCategory;
}

/**
 * One entry of `dependencies`: another plugin this one relies on in the same partition (V9). `enable_with` turns it on with this one when
 * the person enables this one there, the same rule for every plugin (it replaces the hard-coded companions); `optional` says this plugin
 * still works without it. `reason` is the original words; `reason_text`, a key in the plugin's own language files, is what the person reads
 * when the platform asks to enable it or warns that removing it changes this plugin (batch 109-2).
 */
export interface PluginDependencyDeclaration {
  readonly plugin_uuid: string;
  readonly enable_with?: true;
  readonly optional?: true;
  readonly reason: string;
  readonly reason_text?: { readonly key: string };
}
/** The most dependencies one plugin declares. */

/**
 * The kinds of a person setting (§4.2 第 4 条). Only `preference` may be `portable` and follow the person to their other devices through
 * the personal configuration sync of #2231; a secret reference, a connection reference and a path on this machine stay on this machine.
 */
export const PERSON_SETTING_KINDS = ["preference", "secret_ref", "connection_ref", "local_path"] as const;
export type PersonSettingKind = (typeof PERSON_SETTING_KINDS)[number];

/** One key of `person_settings`: kept in the Home per (installation, key), for the person on this machine and the plugin's own background. */
export interface PersonSettingDeclaration {
  readonly key: string;
  readonly kind: PersonSettingKind;
  readonly portable?: true;
}
/** `person_settings` in the Manifest. */
export interface PluginPersonSettingsDeclaration {
  readonly keys: readonly PersonSettingDeclaration[];
}
export const PERSON_SETTING_KEY_PATTERN = /^[a-z][a-z0-9_.-]*$/u;

/** Object kinds this plugin can publish from the personal space for projects to reference. */
export interface PluginPushDeclaration {
  readonly kinds: readonly PluginPushKindDeclaration[];
}
/** The plugin's own capability IDs for fixing, previewing and continuing from a version. */
export interface PluginPushKindDeclaration {
  readonly kind: string;
  readonly pin_action: string;
  readonly preview_action: string;
  readonly continue_action: string;
  readonly local_refs?: readonly PushLocalRefDeclaration[];
}
/** A local reference path in the published content, without escapes. */
export const PUSH_POINTER_PATTERN = /^(?:\/[a-z][a-z0-9_]*){1,4}$/u;

// ── plugin-projects.ts ──

/** The permission that lets a plugin ask whether projects it already holds the ids of still exist (`services.projects`, BL-680; 用户 2026-10-26 弹窗决定). */
export const PLUGIN_PROJECTS_EXIST_PERMISSION = "projects:exist";

/** The internal query batch size after deduplication. */
export const PLUGIN_PROJECTS_EXIST_LIMITS = /* @__PURE__ */ Object.freeze({ ids: 200 });

export interface PluginProjectsClient {
  /**
   * Whether each project id the plugin passes in is still a project of this Home. The answer holds one `true` or `false` per id passed
   * (duplicates once) and nothing else: no list of projects, no name, no state, and no id the plugin did not ask about. A project being
   * deleted counts as existing until the Host has dropped it. The Host checks each request through UPS (S-96). Same-space reads use its default read policy.
   */
  exist(ids: readonly string[], options?: { readonly signal?: AbortSignal }): Promise<Readonly<Record<string, boolean>>>;
}
