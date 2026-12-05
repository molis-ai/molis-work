import type { PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * How the platform names a permission a plugin asks for, in plain words, and what it says the permission lets a plugin do. The install
 * sheet (package-install-card.ts) and the 插件 settings page (settings-plugins.ts: its install preview and each installed plugin's details)
 * read this one table, so a person sees one name for one permission wherever it is shown, in their language; the raw permission id never
 * reaches the screen. Both are text keys here, read with the page's own `t`.
 *
 * A permission the platform has no entry for is the plugin's own (`meetings:write`): it reads 「插件自己的权限」 and has no platform meaning,
 * so what the plugin says it is for is shown as the plugin's words (`own`), never as the platform's.
 */
export interface PermissionWords {
  readonly icon: PluginIconName;
  readonly tint: "blue" | "amber" | "green" | "plain" | "accent";
  /** The text key of the platform's name for this permission. */
  readonly name: string;
  /** The text key of what the platform says it lets a plugin do; `{target}` is what follows the permission's first colon. */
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
export const PERMISSION_WORDS: { readonly exact: Readonly<Record<string, PermissionWords>>; readonly kinds: Readonly<Record<string, PermissionWords>>; readonly own: PermissionWords } = {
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
  },
  kinds: {
    storage: entry("database", "blue", "keep-its-own-data"),
    network: entry("globe", "amber", "reach-websites", { online: true, meaning: "meaning-network" }),
    // The key itself is typed only in the connection card (S-57); the plugin uses it there, never reads it.
    secret: entry("key", "amber", "use-keys-you-save", { meaning: "meaning-secret" }),
    capabilities: entry("target", "green", "use-other-plugins"),
    background: entry("clock", "plain", "work-in-background"),
    // The platform's scheduling service: reading what is scheduled and scheduling read as the one name of the stronger, so agreeing never
    // reads as less than it allows.
    schedule: entry("clock", "plain", "schedule-things"),
    connections: entry("link", "blue", "use-connected-accounts"),
    model: entry("sparkles", "accent", "use-your-model"),
  },
  own: entry("shield", "plain", "plugins-own-permission", { own: true }),
};

/** One permission's words: its exact entry, else its kind's, else the plugin's own. Self-contained, so the settings page's program inlines it. */
export function permissionWords(table: typeof PERMISSION_WORDS, permission: string): PermissionWords {
  const at = permission.indexOf(":"), kind = at >= 0 ? permission.slice(0, at) : permission;
  return Object.hasOwn(table.exact, permission) ? table.exact[permission]! : Object.hasOwn(table.kinds, kind) ? table.kinds[kind]! : table.own;
}

/** What follows a permission's first colon (`network:api.example.com` → the site): the `{target}` its meaning names. */
export const permissionTarget = (permission: string): string => { const at = permission.indexOf(":"); return at >= 0 ? permission.slice(at + 1) : ""; };

/** The table and its lookups as the settings page's program declares them (`PERMISSION_WORDS`, `permissionWords`, `permissionTarget`). */
export const PERMISSION_WORDS_SOURCE = `const PERMISSION_WORDS = ${JSON.stringify(PERMISSION_WORDS)};\nconst permissionWords = ${permissionWords.toString()};\nconst permissionTarget = ${permissionTarget.toString()};`;
