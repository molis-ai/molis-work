import { createHash } from "node:crypto";
import { pluginErrors, type PluginAgentBodyDeclaration, type PluginDeclarationProblem, type PluginManifest, type PluginAgentPackageManifest, type PluginPackageManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { refuseDeclarations } from "./declaration-problems.js";
import { parsePluginManifest } from "./manifest.js";
import { skillBodyPath } from "./skill-declarations.js";

const invalid = (message: string): never => { throw pluginErrors.declaration_invalid(message); };

/** Role materials (`agent`): text resources under `agent/`, each only a name, a purpose and its body's path. */
function roleDeclarations(value: unknown): PluginAgentBodyDeclaration[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 64) return invalid("agent 必须是至多 64 项的正文声明列表");
  const names = new Set<string>();
  return value.map(item => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return invalid("agent 每项必须是 name、purpose、body 对象");
    const row = item as Record<string, unknown>;
    if (Object.keys(row).some(key => !["name", "purpose", "body"].includes(key))) return invalid("agent 只能声明 name、purpose、body，不能声明权限");
    if (typeof row.name !== "string" || !row.name.trim() || row.name.length > 80
      || typeof row.purpose !== "string" || !row.purpose.trim() || row.purpose.length > 300) return invalid("agent 名称限 1～80 字，用途限 1～300 字");
    if (names.has(row.name)) return invalid("agent 名称重复");
    names.add(row.name);
    const body = row.body;
    if (typeof body !== "string" || !body.startsWith("agent/") || body.includes("\\") || body.includes("\0")
      || body.split("/").some(part => !part || part === "." || part === ".." || /^[a-zA-Z]:/u.test(part))) return invalid("agent 正文必须引用 agent/ 下的包内相对文件");
    return { name: row.name, purpose: row.purpose, body };
  });
}

/**
 * What a code package's methods must be besides Manifest `methods` (which `parsePluginManifest` checks as every plugin's, with
 * `description` and `applies_to` required): each ships its body in the package, and none names a tool, so a method a package
 * carries grants nothing (S-105).
 */
function packageMethodProblems(manifest: PluginManifest): PluginDeclarationProblem[] {
  return (manifest.methods ?? []).flatMap(({ skill_id, body, tools }) => [
    ...(body === undefined ? [{ skill_id, reason: `方法 ${skill_id} 要写 body：正文随包发布，在 ${skillBodyPath(skill_id)}` }] : []),
    ...(tools.length ? [{ skill_id, reason: `方法 ${skill_id} 只能声明空的 tools：插件包的方法不带工具` }] : []),
  ]);
}

/**
 * Validate the package's wire declaration without replacing any signed field with a runtime projection. Its `methods` are complete
 * Skill declarations, as written; a `{ name, purpose, body }` method is not one and is refused (SKP-08, SKC-03).
 */
export function parsePluginPackageManifest(input: unknown): PluginPackageManifest {
  if (!input || typeof input !== "object" || Array.isArray(input)) return parsePluginManifest(input);
  const raw = input as Record<string, unknown>;
  if (raw.kind === "integration" && raw.settings_entries !== undefined) {
    refuseDeclarations([{ path: "settings_entries", reason: "集成插件包不支持设置声明" }]);
  }
  if ((raw.kind === "app" || raw.kind === "integration") && raw.adopts !== undefined) {
    refuseDeclarations([{ path: "adopts", reason: "插件包尚未接入内容采用处理器" }]);
  }
  if (raw.kind !== "app") return parsePluginManifest(input);
  const { agent, ...common } = raw;
  const parsed = parsePluginManifest(common);
  const roles = roleDeclarations(agent);
  const problems = packageMethodProblems(parsed);
  if (problems.length) refuseDeclarations(problems);
  if ((roles?.length ?? 0) + (parsed.methods?.length ?? 0) > 64) invalid("角色和方法正文合计至多 64 项");
  // Preserve the original validated wire object and every signed byte-level field; projection happens only after verification.
  return input as PluginPackageManifest;
}

/** A role material's stable protocol ids keep its complete name; the display name is never used as a path or authorization. */
export function roleIdentity(pluginId: string, name: string): { entry_id: string; prompt_id: string } {
  const digest = createHash("sha256").update(JSON.stringify([pluginId, "role", name]), "utf8").digest("hex");
  return { entry_id: `role-${digest}`, prompt_id: rolePromptId(`role-${digest}`) };
}

/** The id of the prompt a role material carries, derived from the role's entry id (the one place this pairing is written). */
export function rolePromptId(entryId: string): string {
  return `prompt-${entryId.slice("role-".length)}`;
}

/**
 * The sole text-only runtime projection of the role materials; numeric versions do not represent any package version. The
 * methods are the package's own declarations, carried as written.
 */
export function packageAgentDeclarations(manifest: Pick<PluginAgentPackageManifest, "plugin_uuid" | "agent" | "methods">): Pick<PluginManifest, "agent" | "methods"> {
  const seen = new Set<string>();
  const roles = (manifest.agent ?? []).map(row => {
    const ids = roleIdentity(manifest.plugin_uuid, row.name);
    if (seen.has(ids.entry_id)) invalid("正文派生标识重复");
    seen.add(ids.entry_id);
    return { row, ...ids };
  });
  return {
    ...(roles.length ? { agent: {
      roles: roles.map(({ row, entry_id, prompt_id }) => ({ role_id: entry_id, version: 1, name: row.name, workspace: "none" as const, prompts: [prompt_id] })),
      prompts: roles.map(({ prompt_id }) => ({ prompt_id, version: 1, layer: "role" as const })),
    } } : {}),
    ...(manifest.methods?.length ? { methods: structuredClone(manifest.methods) } : {}),
  };
}
