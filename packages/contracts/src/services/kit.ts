import { objectSchema as object } from "../platform/shared-helpers.js";
import { defineErrorCodes, type ActionDefinition, type ActionSchema } from "../platform/actions.js";
import { inputSchemaFor } from "../platform/action-types-meta.js";
import { KIT_ENTRY_SCHEMA, KIT_MANAGE_LINK_SCHEMA, KIT_PACK_ID_SCHEMA, KIT_PLUGIN_SOURCE_SCHEMA, type KitEntry, type KitEntryKey, type KitKind, type KitManageLink, type KitPackId, type KitReportedEntry, type KitSource } from "../platform/kit-report.js";
import type { SkillSelection } from "./agent-definitions.js";
import type { PromptOverridesFile } from "./prompts.js";
import { SKILL_SCENE_CHOICE_SCHEMA, SKILL_SCENE_BINDING_SCHEMA, type SkillSceneBinding, type SkillSceneChoice } from "./skills.js";

/** The system provider of `kit.catalog.list`, registered once for the Home: every project sees the same query. */
export const KIT_PROVIDER_ID = "system.kit";
/** Listing the kit: the person's own. */
export const KIT_READ_PERMISSION = "kit:read";
/** The Host's own reporters of prompts and roles, of the Agent tools, of the Agent Host's MCP and of Molis Work's own MCP (§4.6). */
export const KIT_AGENT_DEFINITIONS_PROVIDER_ID = "system.agent-definitions";
export const KIT_AGENT_TOOLS_PROVIDER_ID = "system.agent-tools";
export const KIT_AGENT_MCP_PROVIDER_ID = "system.agent-mcp";
export const KIT_MCP_ACCESS_PROVIDER_ID = "system.mcp-access";

/**
 * A pack's state, the first that holds (§4.4). There is no switch for a whole pack: the way to change it is to change what it holds or
 * its plugin. The two system packs are only `unknown`, `attention` or `active`.
 */
export type KitPackState =
  /** The installation is kept as uninstalled, its data kept for a reinstall: the pack is a header only. */
  | { kind: "uninstalled" }
  /** The plugin is disabled: nothing in the pack is used; the way out is enabling the plugin. */
  | { kind: "disabled" }
  /** A reporter whose entries could be in this pack failed: 0-based indexes into the same `kit.catalog.list` answer's `issues`. */
  | { kind: "unknown"; issues: number[] }
  /** One or more entries cannot be used now. Tools have no availability and never count. */
  | { kind: "attention"; items: Array<{ entry: KitEntryKey; reason: string }> }
  | { kind: "active" };

/** A pack as the page lists it: the header and what it holds, by entry key; entries are listed once, in `entries`. */
export interface KitPack {
  pack_id: KitPackId;
  kind: "plugin" | "builtin" | "characters";
  name: string;
  description: string;
  /** For a plugin pack: its installation (stamped from the install record); absent for the two system packs. */
  source?: Extract<KitSource, { kind: "plugin" }>;
  state: KitPackState;
  /** Roles in order; each with its own prompts. A plugin pack's role-less prompts hang under `{ kind: "assistant" }` (§4.2). */
  roles: Array<{ role: KitEntryKey; prompts: KitEntryKey[] }>;
  skills: KitEntryKey[];
  mcp: KitEntryKey[];
  /** Tool entry keys, computed from the pack's roles' `host_tools` (§4.3). */
  tools: KitEntryKey[];
  manage?: KitManageLink;
  /** What 「导出这个包」 can carry (§4.9). */
  export: { package: boolean; prompt_overrides: boolean; references: boolean };
}

/** Closed and empty: the scope is the call context's; filtering by kind is the page's, so no pack's state is read from part of it. */
export type KitCatalogListRequest = Record<string, never>;
export interface KitCatalog {
  /** Those that need attention first, the rest by name. */
  packs: KitPack[];
  /** Each entry once; packs refer to them by key. */
  entries: KitEntry[];
  /** Active plugin scenes currently registered for Skill binding in this scope (reported only by `system.skills`). */
  scenes?: SkillSceneChoice[];
  bindings?: SkillSceneBinding[];
  /** Reporters that were unavailable, refused, timed out or answered out of contract, and entries dropped while stamping. */
  issues: Array<{ provider_id: string; title: string; message: string }>;
}

/** The answer of the plugin install service's `plugins.package.export@1` (a Host action, the person's own): a content package as kept. */
export interface PluginPackageExport {
  plugin_id: string;
  filename: string;
  media_type: "application/json";
  /** The bundle JSON exactly as the Host keeps it from the install: never re-encoded. */
  content: string;
}

/** What 「导出这个包」 writes: each part goes back its own owner's way (capability-pack §5). Never an installable package by itself. */
export interface KitPackFile {
  format: "molis.kit-pack";
  format_version: 1;
  exported_at: string;
  pack: { name: string; plugin_id?: string };
  /** The content package exactly as kept (`plugins.package.export@1`), when the pack is an exportable content package. */
  package?: PluginPackageExport;
  /** The person's own edits of this pack's prompts (`agent-definitions.prompt-overrides.export@1`). */
  prompt_overrides?: PromptOverridesFile;
  /** References to what the file cannot carry: roles, tools, MCP, and a package that cannot be exported. */
  references: Array<{ kind: KitKind; ref: Extract<KitReportedEntry, { ref: unknown }>["ref"] | SkillSelection; name: string; source_title: string;
    needs?: { connector_categories: string[] } }>;
}

/** The gatherer's refusals (§4.11). */
export const kitErrors = /* @__PURE__ */ defineErrorCodes("kit", {
  /** A reporter's answer repeats an `entry_id`: that reporter's answer is dropped and listed among the issues. */
  report_invalid: "invalid",
});

const id = { type: "string", minLength: 1 } as const;
const text = { type: "string" } as const;
const keys = { type: "array", items: { type: "string", minLength: 1 } } as const;
const PACK_STATE_SCHEMA = { oneOf: [object({ kind: { const: "uninstalled" } }), object({ kind: { const: "disabled" } }),
  object({ kind: { const: "unknown" }, issues: { type: "array", minItems: 1, items: { type: "integer", minimum: 0 } } }),
  object({ kind: { const: "attention" }, items: { type: "array", minItems: 1, items: object({ entry: keys.items, reason: id }) } }),
  object({ kind: { const: "active" } })] };
/** `KitPack`, closed. */
export const KIT_PACK_SCHEMA: ActionSchema = object({
  pack_id: KIT_PACK_ID_SCHEMA, kind: { enum: ["plugin", "builtin", "characters"] }, name: id, description: text,
  source: KIT_PLUGIN_SOURCE_SCHEMA, state: PACK_STATE_SCHEMA,
  roles: { type: "array", items: object({ role: keys.items, prompts: keys }) }, skills: keys, mcp: keys, tools: keys,
  manage: KIT_MANAGE_LINK_SCHEMA, export: object({ package: { type: "boolean" }, prompt_overrides: { type: "boolean" }, references: { type: "boolean" } }),
}, ["pack_id", "kind", "name", "description", "state", "roles", "skills", "mcp", "tools", "export"]);

/**
 * The one query (§4.7), registered once by the Host as `system.kit`: only the person may call it (Agents, plugins and MCP clients are
 * refused). The gatherer discovers reporters through the caller's own client and calls each once, in parallel, so it waits on other
 * providers and is `concurrent`; it commits nothing.
 */
export const kitCatalogActions = {
  list: { capability_id: "kit.catalog.list", operation: "query", action: {
    title: "List AI kits", title_text: { key: "workbench.kit-catalog.list.title" },
    description: "List AI kits in this scope, including installed plugins, Molis Work built-ins, and your roles, with each pack’s roles, prompts, skills, MCP items, tools, and status; read-only, without connecting servers or calling tools.",
    description_text: { key: "workbench.kit-catalog.list.description" },
    kind: "query", scope: "home", effect: "read", scheduling: "concurrent", audiences: ["user"], permissions: [KIT_READ_PERMISSION], subject_kinds: [],
    input_schema: inputSchemaFor<KitCatalogListRequest>()(object({})),
    output_schema: object({ packs: { type: "array", items: KIT_PACK_SCHEMA }, entries: { type: "array", items: KIT_ENTRY_SCHEMA },
      scenes: { type: "array", items: SKILL_SCENE_CHOICE_SCHEMA },
      bindings: { type: "array", items: SKILL_SCENE_BINDING_SCHEMA },
      issues: { type: "array", items: object({ provider_id: id, title: id, message: text }) } }, ["packs", "entries", "issues"]) } } as ActionDefinition<KitCatalogListRequest, KitCatalog>,
};
