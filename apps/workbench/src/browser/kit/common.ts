import type { UiRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import type { KitEntry, KitKind } from "@molis-ai/molis-work-contracts/platform/kit-report";
import type { KitCatalog, KitPack } from "@molis-ai/molis-work-contracts/services/kit";
import type { SkillSceneChoice, SkillScope } from "@molis-ai/molis-work-contracts/services/skills";
import {
  escapeHtml,
  listArg,
  renderBadge,
  renderButton,
  renderStatusMark,
  type AttrValue,
  type MwButtonOptions,
  type MwStatusTone,
  type MwTone,
  type PluginIconName,
  type StateRingState,
} from "@molis-ai/molis-work-plugin-sdk/ui";

/** 08's Skill parts (apps/workbench/src/settings-skills.ts), in the page before this program. */
export interface SkillUi {
  getScenes?(): readonly SkillSceneChoice[];
  setScenes?(scenes: readonly SkillSceneChoice[]): void;
  detail(box: HTMLElement, skill: unknown, project: string, hooks: { notice: HTMLElement; redraw(): void; reload(): void }): HTMLElement;
  importPanel(panel: HTMLElement, project: string, reload: () => Promise<void>): void;
}
const page = globalThis as typeof globalThis & { molisWorkRequest: UiRequest; molisSkillUI?: SkillUi };

export const readText = globalThis.t.text;
export const esc = escapeHtml;
export const skillUi = (): SkillUi | undefined => page.molisSkillUI;
export { listArg };
export const colon = () => readText("workbench.kit.colon");

/** One of the page's actions (apps/local-host/src/kit-settings-http.ts), as the person, in the page's project or personal space. */
export function post<T>(project: string, path: string, body: object = {}): Promise<T> {
  return page.molisWorkRequest((project ? "/projects/" + encodeURIComponent(project) : "") + "/api/kit/" + path, { body }) as Promise<T>;
}

export const KINDS: readonly KitKind[] = ["role", "prompt", "skill", "mcp", "tool"];
export const KIND_GLYPH: Record<KitKind, PluginIconName> = { role: "user", prompt: "text", skill: "book", mcp: "network", tool: "wand" };
const KIND_WORD: Record<KitKind, string> = { role: "workbench.assistant-island.role", prompt: "workbench.settings-agent-diagnostics.prompts", skill: "workbench.settings-skills.skills", mcp: "workbench.kit.mcp", tool: "workbench.context-toolbar.tools" };
export const kindName = (kind: KitKind) => readText(KIND_WORD[kind]);

export const DIFF_WORDS = {
  insert: "workbench.settings-web-service.add", delete: "common.control.delete", same: "workbench.kit.diff-same", reveal: "workbench.kit.diff-reveal",
  identical: "workbench.kit.diff-identical", coarse: "workbench.kit.diff-coarse", partial: "workbench.kit.diff-partial", mismatch: "workbench.kit.diff-mismatch",
  created: "workbench.kit.diff-created", removed: "workbench.kit.diff-removed", comment_before: "workbench.kit.diff-comment-line", comment_after: "workbench.kit.diff-comment-line",
};

export const act = (name: string, value?: string): Record<string, AttrValue> => value === undefined ? { "data-kit-act": name } : { "data-kit-act": name, "data-kit-v": value };
export const button = (label: string, options: { variant?: "primary" | "secondary" | "ghost" | "link"; icon?: PluginIconName; attrs?: Record<string, AttrValue>; size?: "sm" | "md"; disabled?: boolean; type?: MwButtonOptions["type"] } = {}) =>
  renderButton({ label, variant: options.variant ?? "secondary", size: options.size ?? "sm", icon: options.icon, attrs: options.attrs, disabled: options.disabled, type: options.type });
/** A link styled as a button: the way to the page that owns the thing. */
export const goTo = (label: string, href: string, variant: "secondary" | "ghost" | "primary" = "secondary") =>
  `<a class="mw-btn mw-btn--${variant} mw-btn--sm" data-slot="button" href="${esc(href)}"><span data-slot="button-label">${esc(label)}</span></a>`;
export const mark = (label: string, tone: MwStatusTone, state: StateRingState) => renderStatusMark({ label, tone, state });
export const badge = (label: string, tone: MwTone = "neutral") => renderBadge({ label, tone });
export const statusLine = (markHtml: string, text: string) => `<p class="mw-status-line">${markHtml}<span>${esc(text).replaceAll("\n", "<br>")}</span></p>`;
export const section = (title: string, body: string, className = "") => `<section class="kit-sec${className ? " " + className : ""}"><h4>${esc(title)}</h4>${body}</section>`;
export const note = (text: string) => `<p class="kit-note">${esc(text)}</p>`;

/** What the page knows after one `kit.catalog.list`: the answer, each entry by key, and the derived facts every view uses. */
export interface Kit { catalog: KitCatalog; byKey: Map<string, KitEntry> }
export const kitOf = (catalog: KitCatalog): Kit => ({ catalog, byKey: new Map(catalog.entries.map(entry => [entry.key, entry])) });
/** A Skill link names the installation and the Skill as they are now; a role link names the Plugin (its `plugin_uuid`) and the role. */
export function linkedKitEntry(catalog: KitCatalog, link: URLSearchParams, project: string): KitEntry | undefined {
  if (!link.has("skill")) return catalog.entries.find(entry => entry.source.kind === "plugin"
    && entry.kind === "role" && entry.ref.kind === "plugin" && entry.ref.owner_id === link.get("owner") && entry.ref.role_id === link.get("role"));
  const install = link.get("install"), skill = link.get("skill");
  if (!install || !skill || link.getAll("install").length !== 1 || link.getAll("skill").length !== 1 || link.has("owner") || link.has("role")) return;
  const matches = catalog.entries.filter(entry => entry.kind === "skill" && entry.skill.ref.install_id === install && entry.skill.ref.skill_id === skill);
  const entry = matches[0];
  if (matches.length !== 1 || entry?.kind !== "skill" || entry.scope !== entry.skill.pack.scope || (!project && entry.scope === "project")) return;
  const { source } = entry, owner = entry.skill.ref.source.plugin_id;
  if (owner !== entry.skill.pack.plugin_id || !catalog.packs.some(pack => pack.pack_id === entry.pack && pack.skills.includes(entry.key))) return;
  if (source.kind === "plugin" && source.install_id === install && source.plugin_id === owner) return entry;
  if (source.kind === "system" && source.module === owner) return entry;
}

export const entriesOf = (kit: Kit, keys: readonly string[]) => keys.map(key => kit.byKey.get(key)).filter((entry): entry is KitEntry => Boolean(entry));

/** A pack's role row that only refers to Molis Work's own personal assistant (its prompts with no role hang there, §4.2). */
export const isReference = (pack: KitPack, role: KitEntry | undefined) => !role || role.pack !== pack.pack_id;
/** MCP rows: a server, Molis Work's own server, or an action not tied to one; a server's tools are counted inside it. */
export const mcpRows = (kit: Kit, pack: KitPack) => entriesOf(kit, pack.mcp).filter(entry => entry.kind === "mcp" && !("server_id" in entry.ref && entry.ref.part !== "server"));
export const serverParts = (kit: Kit, pack: KitPack, serverId: string) =>
  entriesOf(kit, pack.mcp).filter(entry => entry.kind === "mcp" && entry.ref.part === "tool" && entry.ref.server_id === serverId);

export function countOf(kit: Kit, pack: KitPack, kind: KitKind): number {
  if (kind === "role") return pack.roles.filter(row => !isReference(pack, kit.byKey.get(row.role))).length;
  if (kind === "prompt") return pack.roles.reduce((sum, row) => sum + row.prompts.length, 0);
  if (kind === "mcp") return mcpRows(kit, pack).length;
  return (kind === "skill" ? pack.skills : pack.tools).length;
}
/** Every entry a pack holds, in reading order: each role and its prompts, Skills, MCP, tools. */
export function itemsOf(kit: Kit, pack: KitPack): KitEntry[] {
  return [...pack.roles.flatMap(row => [row.role, ...row.prompts]), ...pack.skills, ...pack.mcp, ...pack.tools].map(key => kit.byKey.get(key)).filter((entry): entry is KitEntry => Boolean(entry));
}

/** Where an entry comes from, in the person's words: never an internal package name (README rule 6). */
export function sourceTitle(entry: KitEntry): string {
  const source = entry.source;
  if (source.kind === "runtime") return readText("workbench.kit.builtin");
  if (source.kind === "mcp_server") return source.label;
  return source.title;
}

/**
 * Single source of truth for the active plugin scenes a Skill can be bound to in the current scope, owned by `molisSkillUI`
 * (`settings/skills/common.ts`) and updated from the Host runtime's `kit.catalog.list` answer.
 */
const scenesList = (): readonly SkillSceneChoice[] => skillUi()?.getScenes?.() ?? [];

export function setSkillScenes(scenes: readonly SkillSceneChoice[]): void {
  skillUi()?.setScenes?.(scenes);
}

export function skillScenes(scope?: SkillScope): ReadonlyArray<SkillSceneChoice> {
  const list = scenesList();
  return scope === "home" ? list.filter(row => row.scope !== "project") : list;
}

/** Who one entry is: the Assistant, plugin work in general, or the plugin that declares the scene. */
export const sceneWord = (consumer: string) => consumer === "assistant" ? readText("workbench.common.assistant")
  : consumer === "agent" ? readText("workbench.settings-skills.agent") : scenesList().find(row => row.scene === consumer)?.name ?? consumer;

/** `both`: the Assistant and every active plugin scene in scope. */
export const bothWord = (scope?: SkillScope) => {
  const names = skillScenes(scope).map(row => row.name);
  return names.length ? readText("workbench.settings-skills.assistant-and-plugins", { list: listArg(names) }) : readText("workbench.common.assistant");
};

// What each entry and each pack says about itself, read from the catalog alone (contract-design §4.4): an entry's own state word at
// the end of its row, and a pack's state from its plugin and what it holds. A pack has no switch of its own.
const SKILL_STATE: Record<string, string> = { off: "workbench.skill-picks.state-off", auto: "workbench.skill-picks.state-auto", manual: "workbench.skill-picks.state-manual" };
/** An owner's own reason codes the page has words for; any other code reads 「暂时用不了」 with the owner's detail beside it. */
const REASON: Record<string, string> = {
  plugin_disabled: "workbench.kit.plugin-off", resource_invalid: "workbench.settings-skills.its-text-or-files-are-missing", requires_unmet: "workbench.kit.missing-capability",
  connection_missing: "workbench.kit.service-disconnected", native_only: "workbench.kit.native-only",
};
export const reasonWord = (entry: KitEntry) => entry.availability.available ? ""
  : readText(REASON[entry.availability.reason] ? REASON[entry.availability.reason]! : "workbench.settings-skills.unavailable-for-now");

/** The word at the end of an entry's row, as a status mark (a tool's is a tag: it has no state, only whether it writes). */
export function entryMark(entry: KitEntry): string {
  if (entry.kind === "tool") return entry.tool.writes ? badge(readText("workbench.kit.writes"), "warning") : badge(readText("workbench.characters.execution-read-only"));
  if (!entry.availability.available) return mark(reasonWord(entry), "hold", "unavailable");
  if (entry.kind === "skill") return entry.skill.state === "off" ? mark(readText("workbench.skill-picks.state-off"), "quiet", "idle") : mark(readText(SKILL_STATE[entry.skill.state]!), "idle", "ready");
  if (entry.kind === "prompt") {
    if (entry.version?.change?.kind === "default_updated") return mark(readText("workbench.settings-prompts.default-updated"), "attention", "ready");
    return entry.prompt.edited ? mark(readText("workbench.settings-agent-diagnostics.version"), "idle", "ready") : mark(readText("workbench.settings-prompts.default"), "quiet", "idle");
  }
  if (entry.kind === "mcp") {
    if (entry.ref.part === "outbound") return entry.mcp.granted_to?.length ? mark(readText("workbench.kit.outbound-open"), "idle", "ready") : mark(readText("workbench.kit.outbound-closed"), "quiet", "idle");
    if (entry.ref.part === "server") {
      if (entry.mcp.server_enabled === false) return mark(readText("workbench.kit.server-off"), "quiet", "paused");
      return entry.mcp.health === "connected" ? mark(readText("workbench.assistant-side-context.connected"), "idle", "ready") : mark(readText("workbench.kit.disconnected"), "hold", "unavailable");
    }
    return entry.mcp.action_available ? mark(readText("workbench.kit.callable"), "idle", "ready") : mark(readText("workbench.settings-skills.unavailable"), "hold", "unavailable");
  }
  return mark(readText("workbench.appearance-picker.use"), "idle", "ready");
}

export type PackGroup = "on" | "na" | "off";
export interface PackState { word: string; mark: string; group: PackGroup; body: string }

/** A pack's state and the details under it (README rule 5): only availability counts, never a newer default. */
export function packState(kit: Kit, pack: KitPack): PackState {
  const state = pack.state;
  const make = (word: string, tone: "idle" | "hold" | "quiet", ring: "ready" | "unavailable" | "paused", group: PackGroup, body: string) =>
    ({ word, mark: mark(word, tone, ring), group, body });
  if (state.kind === "uninstalled") return make(readText("workbench.settings-plugins.uninstalled"), "quiet", "paused", "off", readText("workbench.kit.uninstall-description"));
  if (state.kind === "disabled") return make(readText("workbench.kit.disabled"), "quiet", "paused", "off", readText("workbench.kit.disabled-description"));
  if (state.kind === "unknown") {
    const titles = state.issues.map(index => kit.catalog.issues[index]?.title).filter((title): title is string => Boolean(title));
    return make(readText("workbench.kit.incomplete"), "hold", "unavailable", "na", readText("workbench.kit.unread-reports", { what: listArg(titles.map(title => readText("common.punctuation.quoted", { value: title }))) }));
  }
  if (state.kind === "attention") {
    const items = state.items.map(item => kit.byKey.get(item.entry)).filter((entry): entry is KitEntry => Boolean(entry));
    return make(readText("workbench.assistant-side-context.n-handle", { n: state.items.length }), "hold", "unavailable", "na", items.map(entry => entry.name + colon() + reasonWord(entry)).join("\n"));
  }
  return make(readText("workbench.appearance-picker.use"), "idle", "ready", "on", readText("workbench.kit.all-available"));
}
