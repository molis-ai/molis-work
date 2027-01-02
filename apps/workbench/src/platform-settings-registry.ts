import { t, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * The platform's own settings pages, one entry each. The directory, the settings page, the cover in
 * the workbench, the address filter and the Host's route all read this list; a page is drawn by its entry in `settings-renderer.ts`
 * (`PLATFORM_SETTINGS_PAGES`), and what it is drawn from is its entry in the Host's `PLATFORM_SETTINGS_DATA` (`web-catalog-settings.ts`). A plugin's settings page
 * is declared in its Manifest and is in none of them.
 */
export interface PlatformSettingsSection {
  /** The last part of its address, and its row's key in the directory. */
  readonly id: string;
  /** What draws it; the id unless the page answers to another name inside the program. */
  readonly page?: string;
  /** The page title; a listed page without one takes its row's label. */
  readonly title?: string;
  /** Its row in the directory. Without one, the page is reached from links only. */
  readonly row?: { readonly label: string; readonly icon: PluginIconName; readonly group: string; readonly order: number };
  /** The row shown for a page without one of its own. */
  readonly under?: string;
  /** The help topic; its page's name unless it shares another's. */
  readonly help?: string;
  /** The query names it reads beyond the defaults, space-joined (platform-settings-registry.ts). */
  readonly query?: string;
  /** The fragments it reads, space-joined. */
  readonly hash?: string;
}

const PAGE_TITLE = {
  appearance: "workbench.settings-renderer.interface-language",
  update: "workbench.settings-sections.running-and-updates",
  diagnostics: "workbench.settings-renderer.diagnostics",
  history: "workbench.settings-sections.call-history",
  storage: "workbench.settings-storage.title",
  deleted: "workbench.recent-deletions.title",
  notifications: "workbench.account-bar.notices",
  sync: "workbench.settings-renderer.sync",
  memory: "workbench.settings-renderer.memory",
  "work-records": "workbench.settings-renderer.work-records",
  usage: "workbench.settings-usage.title",
  subscription: "workbench.subscription.title",
  models: "workbench.settings-renderer.models",
  assistant: "workbench.settings-renderer.assistant",
  names: "workbench.names.title",
  proactive: "workbench.proactive.title",
  prompts: "workbench.settings-renderer.prompts",
  library: "workbench.kit.all-capabilities",
  "judgment-rules": "workbench.ui.judgment-rule",
  connections: "workbench.settings-sections.service-connections",
  runtimes: "workbench.settings-sections.external-ai-tools",
  authorizations: "workbench.settings-sections.permissions-and-allowances",
  evaluation: "workbench.settings-evaluation.title",
  projects: "workbench.settings-renderer.project-settings",
} as const;
const ROW_LABEL = {
  subscription: "workbench.subscription.title",
  models: "workbench.settings-sections.models",
  notifications: "workbench.account-bar.notices",
  appearance: "workbench.settings-sections.appearance-and-language",
  "work-records": "workbench.settings-sections.work-records",
  assistant: "workbench.settings-sections.assistant",
  names: PAGE_TITLE.names,
  proactive: PAGE_TITLE.proactive,
  characters: "workbench.settings-sections.characters",
  scenes: "workbench.kit.scenes",
  kit: "workbench.kit.title",
  tools: "workbench.context-toolbar.tools",
  mcp: "workbench.kit.mcp",
  memory: "workbench.settings-sections.memory",
  prompts: PAGE_TITLE.prompts,
  library: PAGE_TITLE.library,
  "judgment-rules": "workbench.ui.judgment-rules",
  evaluation: "workbench.settings-help.evaluation.title",
  connections: "workbench.settings-sections.service-connections",
  runtimes: "workbench.settings-sections.external-ai-tools",
  authorizations: "workbench.settings-sections.permissions-and-allowances",
  update: "workbench.settings-sections.updates-sync-storage",
  history: PAGE_TITLE.history,
  deleted: PAGE_TITLE.deleted,
  diagnostics: PAGE_TITLE.diagnostics,
} as const;

const ROW_GROUP = {
  models: "workbench.settings-sections.personal",
  notifications: "workbench.settings-sections.personal",
  subscription: "workbench.settings-sections.personal",
  appearance: "workbench.settings-sections.personal",
  "work-records": "workbench.settings-sections.personal",
  assistant: "workbench.settings-sections.ai",
  names: "workbench.settings-sections.ai",
  proactive: "workbench.settings-sections.ai",
  characters: "workbench.settings-sections.ai",
  scenes: "workbench.settings-sections.ai",
  kit: "workbench.settings-sections.ai",
  tools: "workbench.settings-sections.ai",
  mcp: "workbench.settings-sections.ai",
  memory: "workbench.settings-sections.ai",
  prompts: "workbench.settings-sections.ai",
  library: "workbench.settings-sections.ai",
  "judgment-rules": "workbench.settings-sections.ai",
  evaluation: "workbench.settings-sections.ai",
  connections: "workbench.settings-sections.access",
  runtimes: "workbench.settings-sections.access",
  authorizations: "workbench.settings-sections.access",
  update: "workbench.settings-sections.this-device",
  history: "workbench.settings-sections.this-device",
  deleted: "workbench.settings-sections.this-device",
  diagnostics: "workbench.settings-sections.this-device",
} as const;
export const settingsGroupLabel = (id: keyof typeof ROW_GROUP) => t.text(ROW_GROUP[id]);
export const settingsPageTitle = (id: keyof typeof PAGE_TITLE) => t.text(PAGE_TITLE[id]);
export const settingsRowLabel = (id: keyof typeof ROW_LABEL) => t.text(ROW_LABEL[id]);

const SECTIONS = /* @__PURE__ */ (() => [
  // 个人: what is changed most. models: the Host's page data reads setup/template/provider (modelTemplatePageData reads new with template once the shell opens it).
  { id: "models", title: PAGE_TITLE.models, query: "setup template provider new", row: { label: ROW_LABEL.models, icon: "key", group: ROW_GROUP.models, order: 9 } },
  { id: "subscription", title: PAGE_TITLE.subscription, row: { label: ROW_LABEL.subscription, icon: "calendar", group: ROW_GROUP.subscription, order: 10 } },
  // notifications (125-3a): how each kind reaches the person, and their quiet times. The Host's notifications/http.ts gives its data and takes its changes.
  { id: "notifications", title: PAGE_TITLE.notifications, row: { label: ROW_LABEL.notifications, icon: "bell", group: ROW_GROUP.notifications, order: 11 } },
  { id: "appearance", title: PAGE_TITLE.appearance, row: { label: ROW_LABEL.appearance, icon: "sun", group: ROW_GROUP.appearance, order: 12 } },
  { id: "work-records", title: PAGE_TITLE["work-records"],
    row: { label: ROW_LABEL["work-records"], icon: "database", group: ROW_GROUP["work-records"], order: 13 } },
  { id: "assistant", title: PAGE_TITLE.assistant, hash: "#contributions", row: { label: ROW_LABEL.assistant, icon: "message", group: ROW_GROUP.assistant, order: 30 } },
  // names (117-6): who the Assistant is to the person and what it calls them; the page reads and changes it itself (browser/settings/names/entry.ts).
  { id: "names", title: PAGE_TITLE.names, row: { label: ROW_LABEL.names, icon: "sparkles", group: ROW_GROUP.names, order: 31 } },
  // 主动帮手 (117-5, decision 141): the page reads and changes it itself (browser/settings/proactive/entry.ts).
  { id: "proactive", title: PAGE_TITLE.proactive, row: { label: ROW_LABEL.proactive, icon: "zap", group: ROW_GROUP.proactive, order: 32 } },
  // 用量 has no row: the Assistant's page says what it used today and leads there.
  { id: "usage", title: PAGE_TITLE.usage, under: "assistant" },
  { id: "characters", row: { label: ROW_LABEL.characters, icon: "user", group: ROW_GROUP.characters, order: 35 } },
  { id: "scenes", row: { label: ROW_LABEL.scenes, icon: "list", group: ROW_GROUP.scenes, order: 38 } },
  { id: "kit", row: { label: ROW_LABEL.kit, icon: "sparkles", group: ROW_GROUP.kit, order: 40 } },
  { id: "tools", help: "kit", row: { label: ROW_LABEL.tools, icon: "wand", group: ROW_GROUP.tools, order: 43 } },
  { id: "mcp", help: "kit", row: { label: ROW_LABEL.mcp, icon: "network", group: ROW_GROUP.mcp, order: 44 } },
  { id: "memory", title: PAGE_TITLE.memory,
    row: { label: ROW_LABEL.memory, icon: "bookmark", group: ROW_GROUP.memory, order: 45 } },
  // prompts: settings-capability-tabs.ts reads role (and project/desktop from the defaults).
  { id: "prompts", title: PAGE_TITLE.prompts, query: "role",
    row: { label: ROW_LABEL.prompts, icon: "text", group: ROW_GROUP.prompts, order: 42 } },
  // library (全部能力): web-mcp-action-settings.ts reads project/q/kind/action/version.
  { id: "library", title: PAGE_TITLE.library, help: "capabilities", query: "q kind action version",
    row: { label: ROW_LABEL.library, icon: "library", group: ROW_GROUP.library, order: 47 } },
  // judgment-rules: the rules editor (apps/workbench/src/browser/settings/judgment/entry.ts) reads rule/key.
  { id: "judgment-rules", title: PAGE_TITLE["judgment-rules"], query: "rule key",
    row: { label: ROW_LABEL["judgment-rules"], icon: "filter", group: ROW_GROUP["judgment-rules"], order: 48 } },
  // 评测: how the Assistant does on prepared questions and on the person's own (63-2). It mounts the evaluation the first time it opens (BLIND-26);
  // draft is a reply to make a question of (project:work:run), from the reply's 「…」.
  { id: "evaluation", title: PAGE_TITLE.evaluation, query: "draft",
    row: { label: ROW_LABEL.evaluation, icon: "clipboard", group: ROW_GROUP.evaluation, order: 49 } },
  // connections (with 网页搜索 in it): the Host's web-catalog-settings.ts reads setup; browser/settings/connectors/entry.ts reads connector.
  { id: "connections", page: "connectors", title: PAGE_TITLE.connections, query: "setup connector",
    row: { label: ROW_LABEL.connections, icon: "link", group: ROW_GROUP.connections, order: 50 } },
  // runtimes: the tools on this machine, then what they may use here (web-mcp-action-settings.ts reads client/client_custom, project and q/filter).
  { id: "runtimes", title: PAGE_TITLE.runtimes, query: "client client_custom q filter",
    row: { label: ROW_LABEL.runtimes, icon: "terminal", group: ROW_GROUP.runtimes, order: 55 } },
  // settings-authorizations.ts lists local directory grants in the Folders group.
  { id: "authorizations", title: PAGE_TITLE.authorizations, query: "view plugin",
    row: { label: ROW_LABEL.authorizations, icon: "lock", group: ROW_GROUP.authorizations, order: 60 } },
  // 本机: the program (运行 and 更新 in one page; its two desktop switches show only in the desktop app), with sync and what takes space under it.
  { id: "update", title: PAGE_TITLE.update, row: { label: ROW_LABEL.update, icon: "system", group: ROW_GROUP.update, order: 70 } },
  { id: "sync", title: PAGE_TITLE.sync, under: "update" },
  { id: "storage", title: PAGE_TITLE.storage, under: "update" },
  // 最近删除: what anyone deleted that can still be put back (decision 143).
  { id: "deleted", title: PAGE_TITLE.deleted, row: { label: ROW_LABEL.deleted, icon: "trash", group: ROW_GROUP.deleted, order: 72 } },
  // 调用记录: diagnostics links to it. web-mcp-action-settings.ts reads project/q/kind for it.
  { id: "history", title: PAGE_TITLE.history, help: "call-history", query: "q kind",
    row: { label: ROW_LABEL.history, icon: "history", group: ROW_GROUP.history, order: 75 } },
  // diagnostics: the Host's web-mcp-action-settings.ts reads call.
  { id: "diagnostics", title: PAGE_TITLE.diagnostics, query: "call", hash: "#agent-diagnostics",
    row: { label: ROW_LABEL.diagnostics, icon: "bug", group: ROW_GROUP.diagnostics, order: 80 } },
  // Every project on this machine: reached from its links (onboarding, a page with no project), not listed as a category.
  { id: "projects", title: PAGE_TITLE.projects },
] as const satisfies readonly PlatformSettingsSection[])();

type Declared = (typeof SECTIONS)[number];
/** The page a section is drawn by. */
type SectionPage<S extends Declared> = S extends { readonly page: infer P extends string } ? P : S["id"];
export type PlatformSettingsPage = SectionPage<Declared>;
type SectionHelp<S extends Declared> = S extends { readonly help: infer H extends string } ? H : SectionPage<S>;
export type PlatformSettingsHelpId = SectionHelp<Declared> | ProjectSettingsPage;
/** A section with its own row in the directory. */
export type ListedSettingsSection = Extract<Declared, { readonly row: unknown }>;

export const PLATFORM_SETTINGS_REGISTRY: readonly PlatformSettingsSection[] = SECTIONS;

export const listedSettingsSections = (): readonly ListedSettingsSection[] =>
  SECTIONS.filter(section => "row" in section);

export const settingsSectionPage = (section: PlatformSettingsSection): PlatformSettingsPage => (section.page ?? section.id) as PlatformSettingsPage;

const byPage = /* @__PURE__ */ (() => new Map<string, Declared>(SECTIONS.map(section => [settingsSectionPage(section), section])))();
export const platformSettingsPage = (page: string) => byPage.get(page);

/** The address a settings section is served from: every platform page lives under /settings. */
export const settingsSectionPath = (id: string): string => `/settings/${id}`;

/** The section an address opens, or null: the platform's own pages only, by their exact address. */
export function platformSettingsAt(pathname: string): { readonly section: PlatformSettingsSection; readonly page: PlatformSettingsPage } | null {
  const section = PLATFORM_SETTINGS_REGISTRY.find(entry => settingsSectionPath(entry.id) === pathname);
  return section ? { section, page: settingsSectionPage(section) } : null;
}

/** The page the bar's Skills key opens. While it is up, that key (not 设置) is the cover's opener, and 设置 does not reopen on it. */
export const KIT_SETTINGS_SECTION = "kit";
/** The links shown below the running and update controls. */
export const UPDATE_SETTINGS_PAGES = /* @__PURE__ */ (() => SECTIONS.filter(section => "under" in section && section.under === "update"))();

/** The row the directory shows for a page it has no row for: pages reached from links. */
export const UNLISTED_SETTINGS_ROWS: Readonly<Record<string, string>> = /* @__PURE__ */ (() => Object.fromEntries(PLATFORM_SETTINGS_REGISTRY
  .filter(section => !section.row).map(section => [section.id, section.under ?? section.id])))();

const named = (read: (section: PlatformSettingsSection) => string | undefined): Readonly<Record<string, string>> =>
  Object.fromEntries(PLATFORM_SETTINGS_REGISTRY.flatMap(section => {
    const value = read(section);
    return value ? [[section.id, value] as const] : [];
  }));
export const PLATFORM_SETTINGS_QUERY: Readonly<Record<string, string>> = /* @__PURE__ */ named(section => section.query);
export const PLATFORM_SETTINGS_HASHES: Readonly<Record<string, string>> = /* @__PURE__ */ named(section => section.hash);

/** A platform settings page's help topic. */
export function platformSettingsHelp(page: string): string {
  const section = platformSettingsPage(page);
  return section && "help" in section ? section.help : page;
}

/** Whether a section id or a page is the platform's, so no plugin's settings page may take it. */
const platformNames: ReadonlySet<string> = /* @__PURE__ */ (() => new Set(PLATFORM_SETTINGS_REGISTRY.flatMap(section => [section.id, settingsSectionPage(section)])))();
export const isHostGlobalSettingsSection = (section: string): boolean => platformNames.has(section);

const PROJECT_LABEL = {
  general: "workbench.settings-directory.general",
  workspaces: "workbench.settings-directory.folders",
  guidance: "workbench.settings-directory.project-guidance",
  memory: "workbench.settings-directory.memory",
  knowledge: "workbench.settings-directory.project-knowledge",
  plugins: "workbench.settings-directory.plugins",
  scenes: "workbench.kit.scenes",
  kit: "workbench.kit.title",
  characters: "workbench.settings-sections.characters",
  rules: "workbench.settings-sections.permissions-and-allowances",
} as const;

/** A project's own settings pages, in their directory's order. 批准规则 has no row: it is reached from its links. */
export const PLATFORM_PROJECT_SETTINGS_REGISTRY = /* @__PURE__ */ (() => [
  { id: "general", row: { label: PROJECT_LABEL.general, icon: "tune" } },
  { id: "workspaces", row: { label: PROJECT_LABEL.workspaces, icon: "folder" } },
  { id: "guidance", row: { label: PROJECT_LABEL.guidance, icon: "book" } },
  { id: "memory", row: { label: PROJECT_LABEL.memory, standalone: "workbench.settings-navigation.project-memory", icon: "bookmark" } },
  { id: "knowledge", row: { label: PROJECT_LABEL.knowledge, icon: "file" } },
  { id: "plugins", row: { label: PROJECT_LABEL.plugins, icon: "package" } },
  { id: "scenes", row: { label: PROJECT_LABEL.scenes, icon: "list" } },
  { id: "kit", row: { label: PROJECT_LABEL.kit, icon: "sparkles" } },
  { id: "characters", row: { label: PROJECT_LABEL.characters, icon: "user" } },
  { id: "rules", row: { label: PROJECT_LABEL.rules, icon: "lock" } },
] as const satisfies readonly { readonly id: string; readonly row?: { readonly label: string; readonly icon: PluginIconName;
  /** Its name where the project is not beside it (the page outside the workbench). */ readonly standalone?: string } }[])();
export const projectSettingsLabel = (id: ProjectSettingsPage) => t.text(PROJECT_LABEL[id]);
export type ProjectSettingsPage = (typeof PLATFORM_PROJECT_SETTINGS_REGISTRY)[number]["id"];

/**
 * What each settings page reads from the address the workbench hands it (BL-543, S-47).
 *
 * A plugin page may name a settings address (`molis-work:open-settings-path`); the workbench opens that page in place. Before this table
 * existed it passed the address's whole query string and fragment along, so a page could put any parameter into a settings page. The table
 * says what each settings page actually reads: every page starts from the selectors it is rendered with, and a page that reads more lists
 * the extra variables by name; the workbench keeps those and drops the rest. A plugin's own settings page (from its Manifest) only reads the
 * selectors every settings page is rendered with.
 *
 * The shell (`browser/shell/settings-directory.ts`) and the standalone Home model settings (`browser-assets.ts`) both inject
 * these declarations and their own copy of the filter; `tests/security-invariants-plugin-pages.test.ts` holds both to them.
 */


/** The query selectors every settings page of a kind is rendered with; a page's own entries add what it also reads. */
export const SETTINGS_ADDRESS_DEFAULTS = /* @__PURE__ */ Object.freeze({ global: "project", project: "" } as const);

/** Project settings pages that read more than the defaults, by the section the workbench opens. */
export const PROJECT_SETTINGS_QUERY_EXTRAS: Readonly<Record<string, string>> = /* @__PURE__ */ Object.freeze({
  guidance: "draft_ref",
  // kit: install skill owner role name a linked catalog item; draft_ref what a new skill starts from.
  kit: "install skill owner role draft_ref",
});

/** The projects page reads the picked project's id from the fragment (`#<project_id>`); it is a field, not one more fragment name. */
export const PROJECT_ID_HASH_SECTION = "projects";

/** The standalone Home model settings pages that read more than the defaults, by the address the dialog opens. */
export const HOME_SETTINGS_QUERY_EXTRAS: Readonly<Record<string, string>> = /* @__PURE__ */ (() => Object.freeze({
  "/settings/models": PLATFORM_SETTINGS_QUERY.models!,
  "/settings/connections": PLATFORM_SETTINGS_QUERY.connections!,
}))();

/** The root actually mounted by the Settings cover from its server-rendered response. */
export function settingsContentOf(doc: Document): Element {
  const content = doc.querySelector(".settings-content") || doc.querySelector(".settings-document")
    || doc.querySelector(".project-settings-page") || doc.querySelector(".guidance-document") || doc.body;
  if (!content.classList.contains("settings-content") && content !== doc.body) return content;
  const elements = Array.from(content.children);
  if (elements.length === 1) return elements[0]!;
  const root = doc.createElement("div"); root.replaceChildren(...elements);
  return root;
}
