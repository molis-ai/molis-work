import type { ActionAvailability } from "@molis-ai/molis-work-contracts/platform/actions";
import type { UiTextTool } from "@molis-ai/molis-work-contracts/platform/ui";
import type { PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";

/** An action supplies its own complete text_key, including for a third-party plugin. Resolve that reference with its
 * arguments in the page's language. An unkeyed refusal falls back to common.error.unavailable (Decision 97).
 * Shared with the judgment editor. */
export function actionRefusalText(availability: Extract<ActionAvailability, { available: false }>, translate: UiTextTool["text"]): string {
  return availability.text_key ? translate(availability.text_key, availability.text_args) : translate("common.error.unavailable");
}

/**
 * How the platform names a permission a plugin asks for, in plain words, and what it says the permission lets a plugin do. The install
 * sheet (package-install-card.ts) and the 插件 settings page (browser/settings/plugins/)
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

type Translate = (key: string, args?: Record<string, string>) => string;
interface PermissionEntry extends PermissionWords {
  label(readText: Translate): string;
  describe(readText: Translate, permission: string): string;
}

/** Keep both the keys and their readers together. The install sheet and the plugin page import this table directly. */
function permissionTable(): { readonly exact: Readonly<Record<string, PermissionEntry>>; readonly kinds: Readonly<Record<string, PermissionEntry>>;
  readonly reads: Readonly<Record<string, PermissionEntry>>;
  readonly platformKinds: readonly string[]; readonly platform: PermissionEntry; readonly own: PermissionEntry } {
  const entry = (icon: PermissionWords["icon"], tint: PermissionWords["tint"], name: string, meaning = "", flags: Pick<PermissionWords, "online" | "own"> = {}): PermissionEntry => ({
    icon, tint, name, ...(meaning ? { meaning } : {}), ...flags,
    label: readText => readText(name),
    describe: (readText, permission) => meaning ? readText(meaning, { target: permissionTarget(permission), permission }) : "",
  });
  return {
    exact: {
      "storage:private": entry("database", "blue", "workbench.permission-words.keep-its-own-data", "workbench.permission-words.meaning-storage-private"),
      // Agreeing lets it read any public web page, with no list of sites (user decision 2026-12-03): the name says so plainly.
      "sources:read_repository": entry("globe", "amber", "workbench.permission-words.read-repositories", "workbench.permission-words.meaning-read-repositories", { online: true }),
      "materials:fetch": entry("globe", "amber", "workbench.permission-words.read-public-pages", "workbench.permission-words.meaning-materials-fetch", { online: true }),
      "materials:read": entry("file", "blue", "workbench.permission-words.read-document-text"),
      "materials:fetch_local": entry("globe", "plain", "workbench.permission-words.read-pages-on-this-computer"),
      "materials:original": entry("file", "blue", "workbench.permission-words.read-imported-files-again"),
      "connections:origins": entry("link", "blue", "workbench.permission-words.addresses-reached-with-your-account"),
      "connections:use": entry("link", "blue", "workbench.permission-words.use-connected-accounts", "workbench.permission-words.meaning-connections-use"),
      // Its own line, whoever built the package (总规范 §5.9 item 69): the program runs on this computer, started by the Host (C-06).
      "terminal:run": entry("terminal", "amber", "workbench.permission-words.run-programs-on-your-computer", "workbench.permission-words.meaning-terminal-run"),
      // Any package may use Git (user decision 130): it is its own line, agreed once at install, kept as a lasting allow the person can take back.
      "vcs:run": entry("git-branch", "amber", "workbench.permission-words.use-git", "workbench.permission-words.meaning-vcs-run"),
      // What the plugin's AI does on the person's screen, not what its page shows (`surface:browser`). The person turns it off in 设置 › 权限.
      "agent:side-panel": entry("globe", "amber", "workbench.permission-words.use-side-panel", "workbench.permission-words.meaning-agent-side-panel"),
      // The package's own code, not a platform service, touches this computer (spec §3.4).
      "local:files": entry("folder", "amber", "workbench.permission-words.use-files-on-your-computer"),
      "local:network": entry("globe", "amber", "workbench.permission-words.go-online-on-its-own", "", { online: true }),
      "local-tools:read": entry("search", "plain", "workbench.permission-words.see-installed-tools", "workbench.permission-words.meaning-local-tools-read"),
      "model:read": entry("sparkles", "accent", "workbench.permission-words.see-your-models", "workbench.permission-words.meaning-model-read"),
      "model:invoke": entry("sparkles", "accent", "workbench.permission-words.use-your-model", "workbench.permission-words.meaning-model-invoke"),
      "actions:delegate": entry("user", "amber", "workbench.permission-words.act-as-you", "workbench.permission-words.meaning-actions-delegate"),
      "sessions:history": entry("clock", "amber", "workbench.permission-words.read-ai-conversations", "workbench.permission-words.meaning-sessions-history"),
      "work-records:read": entry("clock", "amber", "workbench.permission-words.read-work-records", "workbench.permission-words.meaning-work-records-read"),
      "surface:browser": entry("globe", "blue", "workbench.permission-words.open-sites-in-side-browser", "workbench.permission-words.meaning-surface-browser"),
      "agent:run": entry("sparkles", "accent", "workbench.permission-words.have-ai-work-for-it"),
      "notifications:write": entry("bell", "plain", "workbench.permission-words.send-you-notifications"),
      "plugins:read": entry("package", "plain", "workbench.permission-words.see-installed-plugins"),
      "directory:read": entry("folder", "blue", "workbench.permission-words.read-folders-you-choose"),
      "artifact:read": entry("file", "blue", "workbench.permission-words.read-artifacts"),
      "artifact:write": entry("file", "blue", "workbench.permission-words.save-artifacts"),
      "ui:register": entry("panel", "plain", "workbench.permission-words.show-pages-and-panels"),
      "workspace:read": entry("folder", "blue", "workbench.permission-words.read-workspace-folders"),
      "workspace:write": entry("folder", "amber", "workbench.permission-words.write-workspace-folders"),
      "attention:write": entry("bell", "plain", "workbench.permission-words.add-attention-items"),
      "context-ledger:write": entry("book", "plain", "workbench.permission-words.record-context-notes"),
      "memory:read": entry("book", "blue", "workbench.permission-words.read-saved-memories"),
      // Categories of the person's memories its AI asks to read (Manifest `memory.reads`), not a Manifest permission: closed again card by card.
      "memory:cards": entry("book", "amber", "workbench.permission-words.read-memory-cards"),
      // One card a prompt of its goes by (Manifest `prompts[].memory_cards`): what is on it goes into that call of its, and may show in the answer.
      "memory:goes-by": entry("book", "blue", "workbench.permission-words.go-by-memory-card"),
      "judgments:use": entry("sparkles", "plain", "workbench.permission-words.use-judgment-rules"),
      "projects:exist": entry("folder", "plain", "workbench.permission-words.see-project-info"),
    },
    kinds: {
      storage: entry("database", "blue", "workbench.permission-words.keep-its-own-data"),
      network: entry("globe", "amber", "workbench.permission-words.reach-websites", "workbench.permission-words.meaning-network", { online: true }),
      // The key itself is typed only in the connection card (S-57); the plugin uses it there, never reads it.
      secret: entry("key", "amber", "workbench.permission-words.use-keys-you-save", "workbench.permission-words.meaning-secret"),
      capabilities: entry("target", "green", "workbench.permission-words.use-other-plugins"),
      background: entry("clock", "plain", "workbench.permission-words.work-in-background"),
      connections: entry("link", "blue", "workbench.permission-words.use-connected-accounts"),
      model: entry("sparkles", "accent", "workbench.permission-words.use-your-model"),
      artifact: entry("file", "blue", "workbench.permission-words.save-artifacts"),
      workspace: entry("folder", "amber", "workbench.permission-words.write-workspace-folders"),
      sources: entry("link", "blue", "workbench.permission-words.manage-sources"),
      evidence: entry("file", "plain", "workbench.permission-words.record-evidence"),
      review: entry("check", "plain", "workbench.permission-words.participate-in-reviews"),
      ui: entry("panel", "plain", "workbench.permission-words.show-pages-and-panels"),
    },
    // The kinds of the platform's own permissions (the permissions its services and modules declare in contracts): one without a name above
    // reads as the platform's, never as the plugin's. A kind with its own entry above reads by that entry; a reserved prefix
    // (`local:`, `sessions:`, `service:`…) is never a Manifest line but for `sessions:history`, which has its own entry above (`isReservedCapability`), so it has no place here.
    platformKinds: ["acceptance", "actions", "agent", "appearance", "artifact", "attention", "background", "capabilities", "commands", "connections",
      "context-ledger", "directory", "evidence", "functions", "home", "journal", "judgments", "kit", "knowledge", "local-tools", "mainline",
      "materials", "mcp", "memory", "model", "network", "notifications", "placement", "plugin-data", "plugins", "projects", "review", "scenes", "search",
      "secret", "skills", "sources", "storage", "surface", "terminal", "ui", "vcs", "workspace"],
    // A kind's read (`<kind>:read`) in its own words, apart from the kind's stronger name, so agreeing to read never reads as agreeing to
    // change.
    reads: {
      artifact: entry("file", "blue", "workbench.permission-words.read-artifacts"),
      workspace: entry("folder", "blue", "workbench.permission-words.read-workspace-folders"),
      sources: entry("link", "blue", "workbench.permission-words.read-sources"),
      evidence: entry("file", "plain", "workbench.permission-words.read-evidence"),
      review: entry("check", "plain", "workbench.permission-words.read-reviews"),
      memory: entry("book", "blue", "workbench.permission-words.read-saved-memories"),
    },
    platform: entry("shield", "plain", "workbench.permission-words.platform-permission", "workbench.permission-words.meaning-platform-permission"),
    own: entry("shield", "plain", "workbench.permission-words.plugins-own-permission", "", { own: true }),
  };
}
export const PERMISSION_WORDS = /* @__PURE__ */ permissionTable();

/**
 * One permission's words: its exact entry, else its kind's read words for a `<kind>:read`, else its kind's, else the platform's for a
 * platform kind, else the plugin's own. Self-contained, so the settings page's program inlines it.
 */
export function permissionWords(table: typeof PERMISSION_WORDS, permission: string): PermissionEntry {
  const at = permission.indexOf(":"), kind = at >= 0 ? permission.slice(0, at) : permission, read = at >= 0 && permission.slice(at + 1) === "read";
  return Object.hasOwn(table.exact, permission) ? table.exact[permission]! : read && Object.hasOwn(table.reads, kind) ? table.reads[kind]!
    : Object.hasOwn(table.kinds, kind) ? table.kinds[kind]! : table.platformKinds.includes(kind) ? table.platform : table.own;
}

/** What every plugin may see of the person's work without asking, as an install preview says it; with going online where the package does that. */
export const seesWorkKey = (permissions: readonly string[]): string => permissions.some(permission => permissionWords(PERMISSION_WORDS, permission).online)
  ? "workbench.package-install-card.sees-work-online" : "workbench.package-install-card.sees-work";

/** What follows a permission's first colon (`network:api.example.com` → the site): the `{target}` its meaning names. */
export const permissionTarget = (permission: string): string => { const at = permission.indexOf(":"); return at >= 0 ? permission.slice(at + 1) : ""; };
