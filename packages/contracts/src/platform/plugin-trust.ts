export const PLUGIN_INSTALL_WRITE = "plugin-install:write";

/** The declarations of a Manifest that change what the plugin does elsewhere; each is agreed to, or not, on its own. */
export type PluginConsentKind = "default_wiring" | "default_group" | "local_directory";

/** Who recorded a consent: a person, or the Host on a `host` install's behalf from the Manifest it ships. */
export type PluginConsentGranter = "user" | "host_build";

/** One declaration of a Manifest that asks for consent, as an install preview lists it. */
export interface PluginDeclarationNeedingConsent {
  readonly kind: PluginConsentKind;
  /** The declaration, written the one way (`consentSubject`); a changed declaration is a different subject. */
  readonly subject: string;
  /** What agreeing means, in the words the preview shows. */
  readonly summary: string;
}

/** A consent given with an install: which declaration, nothing more. The plugin, publisher and Manifest digest come from the install. */
export interface PluginConsentGrant {
  readonly kind: PluginConsentKind;
  readonly subject: string;
}

/** One row of the consent ledger. Revoking writes `revoked_at`; the row is never rewritten or deleted. */
interface PluginConsentRecordFields {
  readonly consent_id: string;
  readonly plugin_id: string;
  readonly subject: string;
  readonly manifest_digest: string;
  readonly granted_at: string;
  readonly revoked_at: string | null;
}

export type PluginConsentRecord = PluginConsentRecordFields & { readonly kind: PluginConsentKind; readonly granted_by: PluginConsentGranter };

/** The exact type/schema declarations that permit reading another producer's fixed body (BL-566). */
export interface PluginArtifactReadView { kind: "artifact" | "process_item"; artifact_type_id: string; schema_version: number }

/** A declared plugin or capability in the selected partition. Only an installed provider has a switch. */
export interface PluginInstallDependency {
  readonly plugin_id?: string;
  readonly name?: string;
  readonly reason: string;
  readonly optional: boolean;
  readonly status: "ready" | "included" | "off" | "missing";
}

/** The same facts for Settings and the trusted sheet over a plugin page. */
export interface PluginInstallDetails {
  readonly dependencies?: readonly PluginInstallDependency[];
  readonly state_machines?: readonly import("./plugin-role-state-specs.js").StateMachineDeclaration[];
}

/** What a person sees before an install is confirmed. */
export interface PluginInstallPreview extends PluginInstallDetails {
  readonly plugin_id: string;
  readonly permissions: readonly PluginPermissionView[];
  readonly artifact_reads?: readonly PluginArtifactReadView[];
  readonly declarations: readonly PluginDeclarationNeedingConsent[];
  /** The background jobs the Manifest declares: what the plugin keeps doing without being opened, and on which permissions. */
  readonly jobs: readonly PluginJobView[];
}

/**
 * One permission a plugin asks for, with the plugin's own reason. How the platform names it and what it says the permission lets a plugin do
 * are the screen's words, in the person's language (apps/workbench `permission-words.ts`), never part of this view. Install means grant (user
 * decision 2026-11-28): an enabled installation holds every permission it lists.
 */
export interface PluginPermissionView {
  readonly permission: string;
  readonly reason: string;
}

/** One input port whose declared default reads one of the platform's producers, with no current agreement of the person's. */
export interface PluginPendingDefaultSource {
  readonly port: string;
  readonly source_plugin_id: string;
  /** The producer's name as the platform shows it (the materials service's is「资料」). */
  readonly source_name: string;
  readonly source_port: string;
}

/**
 * Somebody who is in the middle of something with an installed plugin. `background`: work of the plugin's own that nobody waits for. `session_id`: the
 * conversation or round it is for, where one is.
 */
export interface PluginInUseBy {
  readonly by: "person" | "assistant" | "workflow" | "outside_tool" | "plugin" | "background";
  readonly project_id: string | null;
  readonly plugin_id?: string;
  readonly session_id?: string;
  /** The Assistant's conversation that is, where it is one of this space: it can be opened beside. */
  readonly work_id?: string;
}

/** What of an installed plugin's data came along in one space, by the steps its version declares (`databases.partition.moved`). */
export interface PluginEarlierSpace {
  readonly project_id: string;
  readonly name: string;
  readonly recycled?: true;
  /** `left`: not all did. `waiting`: the version has not run here yet, and copies what there is when it does. */
  readonly state: "moved" | "left" | "waiting" | "unreadable";
  /** The old tables with anything in them: how many rows, how many of them did not come along, and the first of those by their places from 1. */
  readonly tables: readonly { readonly table: string; readonly to: string; readonly rows: number; readonly left: number; readonly at?: readonly number[] }[];
}

/** What is kept of the version that ran before the installed one (S-plugin-earlier-version). */
export interface PluginEarlierKept {
  /** The person can go back to it. */
  readonly previous?: { readonly replaced_at: string };
  /** The installed version is one they went back to. */
  readonly went_back?: true;
  readonly spaces: readonly PluginEarlierSpace[];
  /** So many more that the person may not open now: nothing is told of them but that. */
  readonly unopened?: number;
  /** There is something to clear, and nothing keeps it. */
  readonly clears: boolean;
  /**
   * What keeps it. `referred_to`: a table that stays refers to an old one, or a trigger stands on one. `numbered`: its rows have numbers SQLite gives, and the
   * person has gone back since. `not_open`: one of those they may not open now, which is not named.
   */
  readonly held: readonly { readonly reason: "went_back" | "not_all_moved" | "unreadable" | "referred_to" | "numbered" | "not_open"; readonly project_id?: string; readonly table?: string }[];
}

/** What a package changes by taking the installed one's place, as far as the two declare and the person's own places tell. */
export interface PluginReplaceEffects {
  /** What the installed version has and this one has not, by the names the person sees. A field is of an action. */
  readonly removed: readonly { readonly kind: "action" | "page" | "object" | "block" | "button" | "role" | "skill" | "input" | "output"; readonly name: string; readonly of?: string }[];
  /** Places that use something of it that is gone, or that takes or answers something else now. */
  readonly affected: readonly { readonly title: string; readonly detail?: string; readonly href?: string; readonly space?: string; readonly how: "gone" | "changed"; /** What becomes of it there, in its owner's words. */ readonly when_gone?: string }[];
  /** The spaces that have it, which all get this version. */
  readonly spaces: readonly string[];
  /** Those of them that are closed, so that nobody there could be asked; and who else could not be, in the reader's words. */
  readonly not_open: readonly string[];
  readonly unknown: readonly string[];
  /** Of going back: what is added from then on does not come along once this version is put in again, as its entries go by counted numbers. */
  readonly numbered?: true;
  /** They had gone back from a later version, and a later one goes in again: what was changed or deleted meanwhile is as that one has it. */
  readonly again?: true;
  /** What it uses that the installed one did not, besides its permissions: this computer's files and network, memories its AI reads and cards its prompts go by, files of other plugins it reads (each by its place in the list the sheet has), and background jobs by their ids. */
  readonly more: { readonly files?: true; readonly network?: true; /** Their AI's allowance, which one agreement gives it in every space. */ readonly ai?: true; readonly reads: readonly number[]; readonly goes_by: readonly number[]; readonly artifact_reads: readonly number[]; readonly jobs: readonly string[] };
  /** The installed one is kept, for the person to go back to. */
  readonly kept?: true;
}

/** The first rows of each old table that did not come along in one space, by their own columns. */
export interface PluginEarlierRows { readonly tables: readonly { readonly table: string; readonly left: number; readonly rows: readonly Readonly<Record<string, string | number | null>>[] }[] }

/**
 * A permission a plugin declares that the person has turned off for it here (an explicit deny, C-09): it stays off through an uninstall, a
 * restore and an enable, until the person turns it on again. `expected` names the very refusals the person was shown, so turning it on
 * never lifts one made since. `scopes`: where it is off, this project or every project of this Home.
 */
export interface ClosedPluginPermission {
  readonly permission: string;
  readonly scopes: readonly ("project" | "home")[];
  readonly expected: string;
}

/** A package that cannot be read. `application`: it is part of the application, and comes back with it. `studio`: only the Studio has it still. `package`: the same one is put in again. */
export type PluginUnreadable = "application" | "studio" | "package";

export interface PluginInstalledView {
  readonly install_id: string;
  readonly plugin_id: string;
  readonly name: string;
  readonly state: string;
  readonly manifest_available: boolean;
  readonly has_views: boolean;
  readonly mark_uri?: string;
  readonly service_id?: string;
  readonly ui_kind?: string;
  readonly permissions: readonly PluginPermissionView[];
  /** Why its own code uses this computer's files or network, in its own words; absent where it does not. */
  readonly local_reason?: string;
  /** Which of what it declares the person has turned off for it here; absent when none is. */
  readonly closed_permissions?: readonly ClosedPluginPermission[];
  /**
   * What the installed version asks for and nobody has decided about here yet: it took another version's place while the person was in another space, or
   * did not start. It is refused until they agree to it here (`plugins.installed.permissions`, `agree`).
   */
  readonly unagreed_permissions?: readonly string[];
  /** The version before is kept, and the person can go back to it (S-plugin-earlier-version). */
  readonly previous?: { readonly replaced_at: string };
  readonly artifact_reads?: readonly PluginArtifactReadView[];
  readonly jobs: readonly PluginJobView[];
  readonly consents: readonly PluginConsentRecord[];
  /**
   * The platform default sources this installed plugin's Manifest declares that the person has not agreed to now (BSH-06): the Host never
   * agrees to these on an upgrade, so the settings page offers the person's own agreement for each.
   */
  readonly pending_defaults: readonly PluginPendingDefaultSource[];
  /** Why the Host's plugin host could not start this installation when it last tried (its kept package missing, its start failing); null when nothing is wrong with it. The `state` is the record's own. */
  readonly recovery_error: string | null;
  /** Its package cannot be read, and whose it is to bring back; absent where it can. */
  readonly unreadable?: PluginUnreadable;
  /** The name of the plugin that holds a service or integration ID this one also declares; only while that is why it could not start. */
  readonly recovery_holder?: string;
  /** An installation that runs a package, preinstalled or installed by the person, which the person can take off in the settings (BL-915), even when its
   * package is gone, altered or withdrawn: the exact installation an uninstall made from this row names, so it reaches this generation and content and
   * nothing installed after it. Absent on a platform part's row. */
  readonly uninstall_target?: PluginUninstallTarget;
  /** Present while an uninstall of this installation has not finished its cleanup (`plugin.uninstall_cleanup_pending`): the data choice it was
   * made with, which a retry keeps. The row stays listed, stopped, until the cleanup finishes. */
  readonly pending_keep_data?: boolean;
  /** The person made it on this computer: where they have it changed. */
  readonly made_here?: { readonly href: string };
  /** A package of the kind they make, by nobody it names, and not made on this computer: it is changed where it was made. */
  readonly made_elsewhere?: true;
  /** Its package cannot be read, and one press puts the same one back (`plugins.installed.repair`) without a file to choose: what is kept of it, or the Studio's build of the person's own. */
  readonly puts_back?: { readonly name: string };
  /** The person is still trying it (batch 114-2); absent once they keep it. */
  readonly trial?: { readonly since: string };
}

/** A completed uninstall and the current application package the person can restore in settings. */
export interface RestorablePlugin {
  readonly plugin_id: string;
  readonly target: PluginUninstallTarget;
  readonly package_digest: string;
  readonly name: string;
  readonly runtime_scope: "project" | "home";
  readonly data_kept: boolean;
  readonly damaged: boolean;
}

/** An uninstalled plugin of which the person kept the data, and which did not ship with the application: what is there can still be taken out (S-plugin-data). */
export interface KeptPlugin { readonly plugin_id: string; readonly name: string }

/** The installation an uninstall from the settings names (BL-915); the Host checks every field against the trusted row, under the installation's lock. */
export interface PluginUninstallTarget {
  readonly install_id: string;
  readonly installation_generation: string;
  readonly manifest_digest: string;
}

/**
 * What an uninstall kept that it would otherwise have taken off (BL-915): the plugin's owner files, network credentials or
 * declared rules.
 */
export const PLUGIN_RETAINED_KINDS = ["owner_files", "network_credential", "declared_rule"] as const;
export type PluginRetainedKind = (typeof PLUGIN_RETAINED_KINDS)[number];
/** Why it was kept: what owns it could not be proven, or something else still holds it. */
export const PLUGIN_RETAINED_REASONS = ["ownership_unverified", "other_holder"] as const;
export type PluginRetainedReason = (typeof PLUGIN_RETAINED_REASONS)[number];

/** One kind of thing an uninstall kept, and why; `label` only where its owner has a name that is safe to show. No path, reference or secret. */
export interface PluginRetainedItem {
  readonly kind: PluginRetainedKind;
  readonly reason: PluginRetainedReason;
  readonly label?: string;
}

/** What an uninstall answers: the installation is off; `retained` only when something stayed behind (absent when nothing did). */
export interface PluginUninstallResult {
  readonly plugin_id: string;
  readonly state: string;
  readonly retained?: readonly PluginRetainedItem[];
}

/** The project settings row also carries the release the person can enable. */
export interface ProjectPluginInstalledView extends PluginInstalledView {
  readonly installation_generation: string;
  readonly manifest_digest: string;
}

/** A background job a Manifest declares (`background.jobs`). */
export interface PluginJobView {
  readonly job_id: string;
  readonly reason: string;
  readonly permissions: readonly string[];
}
