import { actionReferenceOf } from "@molis-ai/molis-work-plugin-sdk";
import { isDeepStrictEqual } from "node:util";
import { ActionError, type ActionCallContext, type ActionClient, type ActionDefinition, type ActionSchema, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { CHARACTER_PLUGIN_ID } from "@molis-ai/molis-work-contracts/modules/characters";
import {
  KIT_REPORT_INPUT_TYPE, KIT_REPORT_OUTPUT_SCHEMA, KIT_REPORT_OUTPUT_TYPE,
  type KitEntry, type KitKind, type KitPackId, type KitReport, type KitReportedEntry, type KitReportedPack, type KitRoleRef, type KitSource,
} from "@molis-ai/molis-work-contracts/platform/kit-report";
import { KIT_AGENT_DEFINITIONS_PROVIDER_ID, KIT_AGENT_MCP_PROVIDER_ID, KIT_AGENT_TOOLS_PROVIDER_ID, KIT_MCP_ACCESS_PROVIDER_ID, kitErrors,
  type KitCatalog, type KitPack, type KitPackState } from "@molis-ai/molis-work-contracts/services/kit";
import { SKILLS_PROVIDER_ID, type SkillSceneChoice } from "@molis-ai/molis-work-contracts/services/skills";
import { CONNECTOR_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/connector-host";
import { PLUGIN_INSTALL_PROVIDER_ID } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isAbortError } from "@molis-ai/molis-work-plugin-sdk/execution";

// The AI kit's gatherer (specs/archive/capability-pack/contract-design.md §4.6, §4.7): it finds the owners' reports in the caller's own
// directory, calls each once, stamps where each entry comes from and which pack it is in, and reads every pack's state from what it
// holds. Nothing is stored: every call gathers again.

type PackRule = "plugin" | "system:builtin" | "system:characters";

/** A named system provider may speak for others: the kinds it reports, the sources it may give and the packs it may put entries in. */
export interface KitSystemReporter {
  readonly kinds: readonly KitKind[];
  readonly sources: readonly KitSource["kind"][];
  readonly packs: readonly PackRule[];
  /** Only the plugin install service gives pack headers. */
  readonly headers?: true;
  /** Only the skills catalog service reports active plugin scenes for Skill settings. */
  readonly scenes?: true;
}

/**
 * Who may say where an entry comes from and which pack it is in (§4.6). A trust boundary, not a list of reporters: reporters are found
 * by their contract types; a provider named here is believed only when the Host registered it (no plugin installation behind it).
 */
export const KIT_SYSTEM_REPORTERS: Readonly<Record<string, KitSystemReporter>> = {
  // Skills come from packages, and the platform modules' own methods from Molis Work itself.
  [SKILLS_PROVIDER_ID]: { kinds: ["skill"], sources: ["plugin", "system"], packs: ["plugin", "system:builtin"], scenes: true },
  [KIT_AGENT_DEFINITIONS_PROVIDER_ID]: { kinds: ["prompt", "role"], sources: ["plugin", "system"], packs: ["plugin", "system:builtin"] },
  [KIT_AGENT_TOOLS_PROVIDER_ID]: { kinds: ["tool"], sources: ["runtime", "system"], packs: ["system:builtin"] },
  [CHARACTER_PLUGIN_ID]: { kinds: ["role"], sources: ["character"], packs: ["system:characters"] },
  [KIT_AGENT_MCP_PROVIDER_ID]: { kinds: ["mcp"], sources: ["mcp_server"], packs: ["plugin"] },
  [CONNECTOR_PROVIDER_ID]: { kinds: ["mcp"], sources: ["mcp_server"], packs: ["plugin", "system:builtin"] },
  [KIT_MCP_ACCESS_PROVIDER_ID]: { kinds: ["mcp"], sources: ["outbound"], packs: ["system:builtin"] },
  [PLUGIN_INSTALL_PROVIDER_ID]: { kinds: [], sources: [], packs: [], headers: true },
};

/** What a plugin's own reporter may report: never a Skill, a tool or a pack header (§4.6). */
const PLUGIN_KINDS: readonly KitKind[] = ["prompt", "role", "mcp"];
const BUILTIN = "system:builtin", CHARACTERS = "system:characters";
type SystemPackWords = Readonly<Record<"system:builtin" | "system:characters", { readonly name: string; readonly description: string }>>;
const ASSISTANT: KitRoleRef = { kind: "assistant" };

type Issue = KitCatalog["issues"][number];
interface Reporter { view: ActionView; system?: KitSystemReporter; install?: { id: string; plugin_id: string } }
interface Answer { reporter: Reporter; report?: KitReport; issue?: number }

/**
 * A client that can list only the rows a selection keeps, each with its availability read now (the Host's own clients can): the kit
 * then projects its reporters, never the whole directory.
 */
export type KitClient = ActionClient & {
  discoverMatching?(context: ActionCallContext, select: (definition: ActionDefinition) => boolean): readonly ActionView[] | Promise<readonly ActionView[]>;
};

const reports = (action: Pick<ActionView["action"], "input_type" | "output_type">) => action.input_type === KIT_REPORT_INPUT_TYPE && action.output_type === KIT_REPORT_OUTPUT_TYPE;

/** Gather the kit in the caller's scope through the caller's own client: one lookup of the reporters, one call per reporter, in parallel. */
export async function gatherKit(caller: ActionCallContext, client: KitClient, systemWords: SystemPackWords,
  providerTitle?: (view: ActionView) => string): Promise<KitCatalog> {
  caller.signal?.throwIfAborted();
  const issues: Issue[] = [];
  const titleOf = (view: ActionView) => providerTitle?.(view) ?? view.provider.title;
  const issue = (view: ActionView, message: string) => issues.push({ provider_id: view.provider.provider_id, title: titleOf(view), message }) - 1;
  // Which reporters there are and whether each may answer is read at every call: a plugin turned off or a grant taken back shows at once.
  const listed = client.discoverMatching ? await client.discoverMatching(caller, definition => reports(definition.action)) : await client.discover(caller);
  const reporters = listed.filter(view => reports(view.action))
    .flatMap(view => { const reporter = reporterOf(view); return reporter ? [reporter] : []; });
  caller.signal?.throwIfAborted();
  const answers = await Promise.all(reporters.map(async (reporter): Promise<Answer> => {
    const { view } = reporter;
    if (!view.availability.available) return { reporter, issue: issue(view, view.availability.code) };
    // Decision 88 / D8: no platform wall-clock timeout; waits until the reporter answers, fails, or the caller's signal cancels the gather.
    caller.signal?.throwIfAborted();
    const controller = new AbortController();
    const onAbort = () => controller.abort(caller.signal!.reason);
    caller.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const report = await new Promise<KitReport>((resolve, reject) => {
        const stop = () => reject(caller.signal!.reason);
        if (caller.signal?.aborted) {
          reject(caller.signal.reason);
          return;
        }
        controller.signal.addEventListener("abort", stop, { once: true });
        client.invoke({ ...caller, signal: controller.signal }, actionReferenceOf(view), {})
          .then(answer => resolve(answer as KitReport), reject);
      });
      caller.signal?.throwIfAborted();
      if (!matchesKitReportSchema(report, KIT_REPORT_OUTPUT_SCHEMA)) {
        throw kitErrors.report_invalid("Invalid kit report or undeclared fields", { key: "common.error.invalid" });
      }
      const ids = new Set<string>();
      for (const entry of report.entries) {
        if (ids.has(entry.entry_id)) throw kitErrors.report_invalid("Duplicate kit entry ID", { key: "common.error.invalid" });
        ids.add(entry.entry_id);
      }
      return { reporter, report };
    } catch (error) {
      caller.signal?.throwIfAborted();
      if (isAbortError(error)) throw error;
      return { reporter, issue: issue(view, error instanceof ActionError ? error.code : "actions.unavailable") };
    } finally {
      caller.signal?.removeEventListener("abort", onAbort);
    }
  }));
  const headers = new Map<string, KitReportedPack>();
  const scenes = new Map<string, SkillSceneChoice>();
  let reportedScenes = false;
  let bindings: KitReport["bindings"];
  for (const { reporter, report } of answers) {
    if (report?.packs?.length) {
      if (!reporter.system?.headers) issue(reporter.view, "Only the installer can report pack headers");
      else for (const pack of report.packs) headers.set(pack.source.install_id, pack);
    }
    if (report?.scenes !== undefined) {
      if (!reporter.system?.scenes) issue(reporter.view, "Only the skill service can report scenes");
      else {
        reportedScenes = true;
        bindings = report.bindings;
        for (const scene of report.scenes) if (!scenes.has(scene.scene)) scenes.set(scene.scene, scene);
      }
    }
  }
  const entries = answers.flatMap(({ reporter, report }) => (report?.entries ?? []).flatMap(entry => {
    const stamped = stamp(reporter, entry, headers, titleOf);
    if (typeof stamped === "string") { issue(reporter.view, stamped); return []; }
    return [stamped];
  }));
  const catalog = assemble(systemWords, headers, entries, answers, issues, reportedScenes ? [...scenes.values()] : undefined);
  return bindings?.length ? { ...catalog, bindings } : catalog;
}

/** A reporter's standing: a named provider the Host registered, a plugin installation's own, or nobody that may report. */
function reporterOf(view: ActionView): Reporter | undefined {
  const provider = view.provider, system = KIT_SYSTEM_REPORTERS[provider.provider_id];
  if (provider.plugin_install_id === undefined) return system ? { view, system } : undefined;
  return provider.kind === "plugin" && provider.plugin_id ? { view, install: { id: provider.plugin_install_id, plugin_id: provider.plugin_id } } : undefined;
}

/** Stamp one entry with its source and pack, or say why it is dropped (§4.6). */
function stamp({ view, system, install }: Reporter, entry: KitReportedEntry, headers: ReadonlyMap<string, KitReportedPack>,
  titleOf: (view: ActionView) => string): KitEntry | string {
  const reporter = { provider_id: view.provider.provider_id, title: titleOf(view) };
  const { source: claimed, pack: claimedPack, ...reported } = entry;
  const key = `${reporter.provider_id}/${entry.entry_id}`;
  if (install) {
    if (!PLUGIN_KINDS.includes(entry.kind)) return "Unsupported plugin entry kind";
    const header = headers.get(install.id);
    if (!header) return "Missing header for the installation";
    if (!ownedByPlugin(entry, install.plugin_id)) return "Role or prompt belongs to another provider";
    const manage = entry.manage && pluginSurface(entry.manage.href, install.plugin_id) ? { manage: entry.manage } : {};
    const { manage: _manage, ...rest } = reported as KitReportedEntry;
    return { ...rest, ...manage, key, reporter, source: header.source, pack: `plugin:${install.id}` } as KitEntry;
  }
  if (!system!.kinds.includes(entry.kind)) return "Entry kind outside reporter scope";
  if (!claimed || !system!.sources.includes(claimed.kind)) return "Source outside reporter scope";
  if (!claimedPack) return "Missing pack reference";
  if (claimedPack.startsWith("plugin:")) {
    const header = headers.get(claimedPack.slice("plugin:".length));
    if (!system!.packs.includes("plugin") || !header) return "Pack outside reporter scope";
    if (claimed.kind === "plugin" && (claimed.plugin_id !== header.source.plugin_id || claimed.install_id !== header.source.install_id)) return "Source does not match the pack installation";
  } else if (!system!.packs.includes(claimedPack as PackRule)) return "Pack outside reporter scope";
  const manage = entry.manage && hostSettings(entry.manage.href) ? { manage: entry.manage } : {};
  const { manage: _manage, ...rest } = reported as KitReportedEntry;
  return { ...rest, ...manage, key, reporter, source: claimed, pack: claimedPack } as KitEntry;
}

/** A plugin's role is its own; its prompt is its own and hangs only under its own roles or the personal assistant. */
function ownedByPlugin(entry: KitReportedEntry, pluginId: string): boolean {
  const own = (role: KitRoleRef) => role.kind === "assistant" || (role.kind === "plugin" && role.owner_id === pluginId);
  if (entry.kind === "role") return entry.ref.kind === "plugin" && entry.ref.owner_id === pluginId;
  if (entry.kind === "prompt") return entry.ref.owner_id === pluginId && entry.prompt.roles.every(own);
  return true;
}

/** Normalize a local workbench manage link, rejecting backslashes, control characters, dot/encoded-dot traversal, and non-local origins. */
function safeLocalPathname(href: string): string | null {
  if (!href.startsWith("/") || href.startsWith("//") || /[\\\u0000-\u001f\u007f]/u.test(href)) return null;
  const rawPath = href.split(/[?#]/u, 1)[0] ?? "";
  if (/%(?:2e|2f|5c)/iu.test(rawPath)) return null;
  if (rawPath.split("/").some(segment => segment === "." || segment === "..")) return null;
  try {
    const parsed = new URL(href, "http://kit.local");
    if (parsed.origin !== "http://kit.local") return null;
    if (parsed.pathname.split("/").some(segment => segment === "." || segment === "..")) return null;
    return parsed.pathname;
  } catch {
    return null;
  }
}

/** A plugin's own page in the workbench (`/plugins/<plugin_id>`), never the Host's settings or another plugin's. */
function pluginSurface(href: string, pluginId: string): boolean {
  const pathname = safeLocalPathname(href);
  if (!pathname || !pluginId || /[/\\]/u.test(pluginId) || pluginId === "." || pluginId === "..") return false;
  const base = `/plugins/${pluginId}`;
  return pathname === base || pathname.startsWith(`${base}/`);
}

/** The Host's own settings (`/settings/…`, a project's `/projects/<id>/settings/…`). */
function hostSettings(href: string): boolean {
  const pathname = safeLocalPathname(href);
  if (!pathname) return false;
  return /^\/settings(?:\/|$)/u.test(pathname) || /^\/projects\/[^/]+\/settings(?:\/|$)/u.test(pathname);
}

/** Packs from the headers and the two system packs; entries into their packs; each pack's tools and state (§4.4, §4.6). */
function assemble(systemWords: SystemPackWords, headers: ReadonlyMap<string, KitReportedPack>, entries: KitEntry[], answers: readonly Answer[], issues: Issue[], scenes?: SkillSceneChoice[]): KitCatalog {
  const packs = new Map<KitPackId, KitPack>();
  for (const id of [BUILTIN, CHARACTERS] as const) {
    const { name, description } = systemWords[id];
    packs.set(id, { pack_id: id, kind: id === BUILTIN ? "builtin" : "characters", name, description, state: { kind: "active" }, roles: [], skills: [], mcp: [], tools: [],
      export: { package: false, prompt_overrides: false, references: false } });
  }
  for (const header of headers.values()) {
    const id = `plugin:${header.source.install_id}`;
    packs.set(id, { pack_id: id, kind: "plugin", name: header.source.title, description: header.description, source: header.source,
      state: { kind: header.status === "enabled" ? "active" : header.status }, roles: [], skills: [], mcp: [], tools: [],
      export: { package: false, prompt_overrides: false, references: false } });
  }
  // An uninstalled pack is its header only: no entries are listed for what is gone (§4.4, §4.10).
  const kept = entries.filter(entry => packs.has(entry.pack) && packs.get(entry.pack)!.state.kind !== "uninstalled");
  const assistant = kept.find(entry => entry.kind === "role" && entry.ref.kind === "assistant");
  const tools = kept.filter(entry => entry.kind === "tool");
  const byPack = new Map<KitPackId, KitEntry[]>();
  for (const entry of kept) {
    const group = byPack.get(entry.pack);
    if (group) group.push(entry);
    else byPack.set(entry.pack, [entry]);
  }
  const byTool = new Map(tools.map(tool => [tool.key, tool]));
  for (const tool of tools) tool.in_packs = [];
  for (const pack of packs.values()) {
    const own = byPack.get(pack.pack_id) ?? [];
    fill(pack, own, { assistant, tools }, headers, issues);
    for (const key of pack.tools) byTool.get(key)?.in_packs?.push(pack.pack_id);
    pack.state = stateOf(pack, own, answers);
  }
  return { packs: [...packs.values()].sort(byAttention), entries: kept, ...(scenes !== undefined ? { scenes } : {}), issues };
}

/** One pack's roles with their prompts, its Skills, MCP and tools (§4.2, §4.3, §4.6 steps 3–6). */
function fill(pack: KitPack, own: readonly KitEntry[], shared: { assistant?: KitEntry; tools: readonly KitEntry[] }, headers: ReadonlyMap<string, KitReportedPack>, issues: Issue[]): void {
  const { assistant } = shared;
  const roles = own.filter(entry => entry.kind === "role"), prompts = own.filter(entry => entry.kind === "prompt");
  const promptsOf = (role: KitRoleRef) => prompts.filter(prompt => prompt.kind === "prompt" && (prompt.prompt.roles.length ? prompt.prompt.roles.some(ref => isDeepStrictEqual(ref, role)) : role.kind === "assistant")).map(prompt => prompt.key);
  pack.roles = roles.map(role => ({ role: role.key, prompts: role.kind === "role" ? promptsOf(role.ref) : [] }));
  // A plugin pack's prompts for the personal assistant hang under one row that refers to the built-in pack's assistant (§4.2).
  const forAssistant = pack.kind === "plugin" ? promptsOf(ASSISTANT) : [];
  if (forAssistant.length) {
    if (assistant) pack.roles.push({ role: assistant.key, prompts: forAssistant });
    else issues.push({ provider_id: "system.kit", title: pack.name, message: "Assistant unavailable for prompt assignment" });
  }
  const hung = new Set(pack.roles.flatMap(row => row.prompts));
  for (const prompt of prompts) if (!hung.has(prompt.key)) issues.push({ provider_id: prompt.reporter.provider_id, title: prompt.reporter.title, message: "Prompt role missing from pack" });
  pack.skills = own.filter(entry => entry.kind === "skill").map(entry => entry.key);
  pack.mcp = own.filter(entry => entry.kind === "mcp").map(entry => entry.key);
  // Tools are the system's: the built-in pack has them all; another pack has those its roles name (§4.3).
  const named = new Set(roles.flatMap(role => role.kind === "role" ? role.role.host_tools : []));
  pack.tools = shared.tools.filter(tool => tool.kind === "tool" && (pack.pack_id === BUILTIN || named.has(tool.ref.tool))).map(tool => tool.key);
  const header = pack.source && headers.get(pack.source.install_id);
  pack.export = { package: Boolean(header?.exportable), prompt_overrides: prompts.some(prompt => prompt.kind === "prompt" && prompt.prompt.edited), references: own.length > 0 };
}

function stateOf(pack: KitPack, entries: readonly KitEntry[], answers: readonly Answer[]): KitPackState {
  if (pack.state.kind === "uninstalled" || pack.state.kind === "disabled") return pack.state;
  // A failed reporter whose entries could be here: nothing can be said about what is unusable, so never 「在用」 (§4.4).
  const failed = answers.filter(answer => answer.issue !== undefined && couldHold(answer.reporter, pack)).map(answer => answer.issue!);
  if (failed.length) return { kind: "unknown", issues: failed };
  const held = new Set([...pack.roles.flatMap(row => [row.role, ...row.prompts]), ...pack.skills, ...pack.mcp]);
  const items = entries.filter(entry => entry.pack === pack.pack_id && held.has(entry.key) && entry.kind !== "tool" && !entry.availability.available)
    .map(entry => ({ entry: entry.key, reason: entry.availability.available ? "" : entry.availability.reason }));
  return items.length ? { kind: "attention", items } : { kind: "active" };
}

/** A plugin reporter's entries are only in its own pack; a system reporter's in every pack its rule allows. */
function couldHold(reporter: Reporter, pack: KitPack): boolean {
  if (reporter.install) return pack.pack_id === `plugin:${reporter.install.id}`;
  const rules = reporter.system!.packs;
  return pack.kind === "plugin" ? rules.includes("plugin") : rules.includes(pack.pack_id as PackRule);
}

const NEEDS_ATTENTION = new Set<KitPackState["kind"]>(["attention", "unknown"]);
function byAttention(a: KitPack, b: KitPack): number {
  return Number(NEEDS_ATTENTION.has(b.state.kind)) - Number(NEEDS_ATTENTION.has(a.state.kind)) || a.name.localeCompare(b.name);
}

/**
 * Enforces the closed `KIT_REPORT_OUTPUT_SCHEMA` directly at the gatherer boundary (`S-kit-catalog`, `C-02`):
 * any undeclared field (such as a prompt/skill `body`, secret, or raw local path) voids the reporter's whole answer.
 * `manage.href` pattern validation is left to `safeLocalPathname`, which strips unsafe links per entry.
 */
function matchesKitReportSchema(value: unknown, rawSchema: ActionSchema, propertyKey?: string): boolean {
  const schema = rawSchema as Record<string, unknown>;
  if ("const" in schema && !isDeepStrictEqual(value, schema.const)) return false;
  if (Array.isArray(schema.enum) && !schema.enum.some(option => isDeepStrictEqual(value, option))) return false;
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    const ok = types.some(kind => {
      if (kind === "null") return value === null;
      if (kind === "array") return Array.isArray(value);
      if (kind === "object") return value !== null && typeof value === "object" && !Array.isArray(value);
      if (kind === "integer") return typeof value === "number" && Number.isInteger(value);
      return typeof value === kind;
    });
    if (!ok) return false;
  }
  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength) return false;
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) return false;
    if (typeof schema.pattern === "string" && propertyKey !== "href" && !new RegExp(schema.pattern, "u").test(value)) return false;
  }
  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) return false;
  }
  if (Array.isArray(value) && schema.items && typeof schema.items === "object") {
    if (!value.every(item => matchesKitReportSchema(item, schema.items as ActionSchema))) return false;
  }
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    const properties = (schema.properties && typeof schema.properties === "object" ? schema.properties : {}) as Record<string, ActionSchema>;
    if (Array.isArray(schema.required)) {
      for (const req of schema.required) {
        if (!Object.hasOwn(record, req) || record[req] === undefined) return false;
      }
    }
    for (const key of Object.keys(record)) {
      if (schema.propertyNames && typeof schema.propertyNames === "object"
        && !matchesKitReportSchema(key, schema.propertyNames as ActionSchema)) return false;
      const child = record[key];
      if (Object.hasOwn(properties, key)) {
        if (child !== undefined && !matchesKitReportSchema(child, properties[key]!, key)) return false;
      } else if (schema.additionalProperties === false) {
        return false;
      } else if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
        if (child !== undefined && !matchesKitReportSchema(child, schema.additionalProperties as ActionSchema, key)) return false;
      }
    }
  }
  if (schema.not && typeof schema.not === "object" && matchesKitReportSchema(value, schema.not as ActionSchema, propertyKey)) return false;
  if (Array.isArray(schema.anyOf) && !schema.anyOf.some(branch => matchesKitReportSchema(value, branch as ActionSchema, propertyKey))) return false;
  if (Array.isArray(schema.oneOf)) {
    let matches = 0;
    for (const branch of schema.oneOf) {
      if (matchesKitReportSchema(value, branch as ActionSchema, propertyKey)) matches += 1;
    }
    if (matches !== 1) return false;
  }
  return true;
}
