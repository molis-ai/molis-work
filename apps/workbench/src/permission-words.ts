import type { PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * How the platform names a permission a plugin asks for, in plain words, and what it says the permission lets a plugin do. The install
 * sheet (package-install-card.ts) and the 插件 settings page (settings-plugins.ts: its install preview and each installed plugin's details)
 * read this one table, so a person sees one name for one permission wherever it is shown, in their language; the raw permission id never
 * reaches the screen. Both are text keys here, read with the page's own `t`.
 *
 * A platform permission with no plain name of its own yet (`vcs:run`, `memory:export`) reads as the platform's (`platform`), with its id shown
 * as what it is, never as the plugin's. Only a permission of a kind the platform does not have is the plugin's own (`meetings:write`): it reads
 * 「插件自己的权限」 and has no platform meaning, so what the plugin says it is for is shown as the plugin's words (`own`), never as the platform's.
 */
export interface PermissionWords {
  readonly icon: PluginIconName;
  readonly tint: "blue" | "amber" | "green" | "plain" | "accent";
  /** The text key of the platform's name for this permission. */
  readonly name: string;
  /** The text key of what the platform says it lets a plugin do; `{target}` is what follows the permission's first colon, `{permission}` the whole id. */
  readonly meaning?: string;
  /** It reaches the internet: the sheet tags it 联网. */
  readonly online?: true;
  /** No platform entry: the plugin's own permission, whose reason is the plugin's words. */
  readonly own?: true;
}

const W = "workbench.permission-words.";
const entry = (icon: PermissionWords["icon"], tint: PermissionWords["tint"], name: string, more: Omit<PermissionWords, "icon" | "tint" | "name"> = {}): PermissionWords =>
  ({ icon, tint, name: W + name, ...more, ...(more.meaning ? { meaning: W + more.meaning } : {}) });

/**
 * The table: an exact permission first, then its kind (the part before the first colon). Plain data, so the settings page's program carries
 * it as JSON (`PERMISSION_WORDS_SOURCE`).
 */
export const PERMISSION_WORDS: { readonly exact: Readonly<Record<string, PermissionWords>>; readonly kinds: Readonly<Record<string, PermissionWords>>;
  readonly reads: Readonly<Record<string, PermissionWords>>;
  readonly platformKinds: readonly string[]; readonly platform: PermissionWords; readonly own: PermissionWords } = {
  exact: {
    "storage:private": entry("database", "blue", "keep-its-own-data", { meaning: "meaning-storage-private" }),
    // Agreeing lets it read any public web page, with no list of sites (user decision 2026-12-03): the name says so plainly.
    "materials:fetch": entry("globe", "amber", "read-public-pages", { online: true, meaning: "meaning-materials-fetch" }),
    "materials:read": entry("file", "blue", "read-document-text"),
    "materials:fetch_local": entry("globe", "plain", "read-pages-on-this-computer"),
    "materials:original": entry("file", "blue", "read-imported-files-again"),
    "connections:origins": entry("link", "blue", "addresses-reached-with-your-account"),
    "connections:use": entry("link", "blue", "use-connected-accounts", { meaning: "meaning-connections-use" }),
    // Its own line, whoever built the package (总规范 §5.9 item 69): the program runs on this computer, started by the Host (C-06).
    "terminal:run": entry("terminal", "amber", "run-programs-on-your-computer", { meaning: "meaning-terminal-run" }),
    // Any package may use Git (user decision 130): it is its own line, agreed once at install, kept as a lasting allow the person can take back.
    "vcs:run": entry("git-branch", "amber", "use-git", { meaning: "meaning-vcs-run" }),
    // The package's own code, not a platform service, touches this computer (spec §3.4).
    "local:files": entry("folder", "amber", "use-files-on-your-computer"),
    "local:network": entry("globe", "amber", "go-online-on-its-own", { online: true }),
    "local-tools:read": entry("search", "plain", "see-installed-tools", { meaning: "meaning-local-tools-read" }),
    "model:read": entry("sparkles", "accent", "see-your-models", { meaning: "meaning-model-read" }),
    "model:invoke": entry("sparkles", "accent", "use-your-model", { meaning: "meaning-model-invoke" }),
    "actions:delegate": entry("user", "amber", "act-as-you", { meaning: "meaning-actions-delegate" }),
    "surface:browser": entry("globe", "blue", "open-sites-in-side-browser", { meaning: "meaning-surface-browser" }),
    "agent:run": entry("sparkles", "accent", "have-ai-work-for-it"),
    "notifications:write": entry("bell", "plain", "send-you-notifications"),
    "plugins:read": entry("package", "plain", "see-installed-plugins"),
    "directory:read": entry("folder", "blue", "read-folders-you-choose"),
    "artifact:read": entry("file", "blue", "read-artifacts"),
    "artifact:write": entry("file", "blue", "save-artifacts"),
    "ui:register": entry("panel", "plain", "show-pages-and-panels"),
    "workspace:read": entry("folder", "blue", "read-workspace-folders"),
    "workspace:write": entry("folder", "amber", "write-workspace-folders"),
    "attention:write": entry("bell", "plain", "add-attention-items"),
    "context-ledger:write": entry("book", "plain", "record-context-notes"),
    "memory:read": entry("book", "blue", "read-saved-memories"),
    "scenes:use": entry("sparkles", "plain", "use-judgment-scenes"),
    "projects:exist": entry("folder", "plain", "see-project-info"),
  },
  kinds: {
    storage: entry("database", "blue", "keep-its-own-data"),
    network: entry("globe", "amber", "reach-websites", { online: true, meaning: "meaning-network" }),
    // The key itself is typed only in the connection card (S-57); the plugin uses it there, never reads it.
    secret: entry("key", "amber", "use-keys-you-save", { meaning: "meaning-secret" }),
    capabilities: entry("target", "green", "use-other-plugins"),
    background: entry("clock", "plain", "work-in-background"),
    // The platform's scheduling service: scheduling things; reading what is scheduled has its own words (`reads`).
    schedule: entry("clock", "plain", "schedule-things"),
    connections: entry("link", "blue", "use-connected-accounts"),
    model: entry("sparkles", "accent", "use-your-model"),
    artifact: entry("file", "blue", "save-artifacts"),
    workspace: entry("folder", "amber", "write-workspace-folders"),
    sources: entry("link", "blue", "manage-sources"),
    evidence: entry("file", "plain", "record-evidence"),
    review: entry("check", "plain", "participate-in-reviews"),
    ui: entry("panel", "plain", "show-pages-and-panels"),
  },
  // The kinds of the platform's own permissions (the permissions its services and modules declare in contracts): one without a name above
  // reads as the platform's, never as the plugin's. A kind with its own entry above (the scheduling service's) reads by that entry; a reserved prefix
  // (`local:`, `sessions:`, `service:`…) is never a Manifest line (`isReservedCapability`), so it has no place here.
  platformKinds: ["acceptance", "actions", "agent", "appearance", "artifact", "attention", "background", "capabilities", "commands", "connections",
    "context-ledger", "directory", "evidence", "functions", "home", "journal", "judgments", "kit", "knowledge", "local-tools", "mainline",
    "materials", "mcp", "memory", "model", "network", "notifications", "placement", "plugin-data", "plugins", "projects", "review", "scenes", "search",
    "secret", "skills", "sources", "storage", "surface", "terminal", "ui", "vcs", "workspace"],
  // A kind's read (`<kind>:read`) in its own words, apart from the kind's stronger name, so agreeing to read never reads as agreeing to
  // change (user 12-05: reading what is scheduled is not "schedule things").
  reads: {
    schedule: entry("clock", "plain", "see-scheduled-things"),
    artifact: entry("file", "blue", "read-artifacts"),
    workspace: entry("folder", "blue", "read-workspace-folders"),
    sources: entry("link", "blue", "read-sources"),
    evidence: entry("file", "plain", "read-evidence"),
    review: entry("check", "plain", "read-reviews"),
    memory: entry("book", "blue", "read-saved-memories"),
  },
  platform: entry("shield", "plain", "platform-permission", { meaning: "meaning-platform-permission" }),
  own: entry("shield", "plain", "plugins-own-permission", { own: true }),
};

/**
 * One permission's words: its exact entry, else its kind's read words for a `<kind>:read`, else its kind's, else the platform's for a
 * platform kind, else the plugin's own. Self-contained, so the settings page's program inlines it.
 */
export function permissionWords(table: typeof PERMISSION_WORDS, permission: string): PermissionWords {
  const at = permission.indexOf(":"), kind = at >= 0 ? permission.slice(0, at) : permission, read = at >= 0 && permission.slice(at + 1) === "read";
  return Object.hasOwn(table.exact, permission) ? table.exact[permission]! : read && Object.hasOwn(table.reads, kind) ? table.reads[kind]!
    : Object.hasOwn(table.kinds, kind) ? table.kinds[kind]! : table.platformKinds.includes(kind) ? table.platform : table.own;
}

/** What follows a permission's first colon (`network:api.example.com` → the site): the `{target}` its meaning names. */
export const permissionTarget = (permission: string): string => { const at = permission.indexOf(":"); return at >= 0 ? permission.slice(at + 1) : ""; };

/** The table and its lookups as the settings page's program declares them (`PERMISSION_WORDS`, `permissionWords`, `permissionTarget`). */
export const PERMISSION_WORDS_SOURCE = `const PERMISSION_WORDS = ${JSON.stringify(PERMISSION_WORDS)};\nconst permissionWords = ${permissionWords.toString()};\nconst permissionTarget = ${permissionTarget.toString()};`;
