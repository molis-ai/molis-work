import { text } from "./run-inputs.js";
import { parseExactActionReferences } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginRouteRequest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { AgentMcpToolRef, AgentMcpSourceRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { skillSelectionKey } from "@molis-ai/molis-work-plugin-sdk/skill-ref";
import { codingErrors } from "./words.js";

/** What Coding's routes read from a request and from the session's saved choices, checked before it reaches the Host. */
export function bodyOf(request: PluginRouteRequest): Record<string, unknown> {
  if (!request.body || typeof request.body !== "object" || Array.isArray(request.body)) return {};
  return request.body as Record<string, unknown>;
}
export function savedActions(context: PluginStartContext, id: string) {
  const value = context.services?.storage?.get(`actions:${id}`);
  return typeof value === "string" ? parseExactActionReferences(JSON.parse(value)) : [];
}
const token = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 256;
/** One exact Skill reference as the shared catalog gives it (`skills.catalog.list@1`); the Host checks that it is current when the round starts. */
function skillRef(item: unknown): SkillSelection {
  const { source, skill_id, install_id } = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
  const { kind, plugin_id } = (source && typeof source === "object" ? source : {}) as Record<string, unknown>;
  if (kind !== "plugin" || !token(plugin_id) || !token(skill_id) || !token(install_id)) throw codingErrors.invalid("Invalid skill reference", { key: "common.error.invalid" });
  return { source: { kind, plugin_id }, skill_id, install_id };
}
/** The Skills a round or a session names: each exact selection once. */
export function skillSelection(value: unknown): SkillSelection[] {
  if (!Array.isArray(value)) throw codingErrors.invalid("Invalid skill selection list", { key: "common.error.invalid" });
  const refs = value.map(skillRef);
  if (new Set(refs.map(skillSelectionKey)).size !== refs.length) throw codingErrors.invalid("Duplicate skill selection", { key: "coding.server.skill-repeat" });
  return refs;
}
/** The session's own choice of Skills (`skills:<session>`), none when it has made none. */
export function savedSkills(context: PluginStartContext, id: string): SkillSelection[] {
  const value = context.services?.storage?.get(`skills:${id}`);
  return typeof value === "string" ? skillSelection(JSON.parse(value)) : [];
}
/**
 * A round's Skills (specs/capability-pack/contract-design.md §2.3): what the delegating round hands over, then the session's own choice,
 * each whole reference once. Neither replaces the other; more than the limit is refused where the round starts (`skillSelection`).
 */
export function mergedSkills(delegated: readonly SkillSelection[], saved: readonly SkillSelection[]): SkillSelection[] {
  const seen = new Set<string>(), merged: SkillSelection[] = [];
  for (const ref of [...delegated, ...saved]) {
    if (seen.has(skillSelectionKey(ref))) continue;
    seen.add(skillSelectionKey(ref));
    merged.push(ref);
  }
  return merged;
}
export function mcpSelection(value: unknown): AgentMcpToolRef[] {
  if (!Array.isArray(value) || value.length > 100) throw codingErrors.invalid("Invalid MCP tool list", { key: "common.error.invalid" });
  const refs = value.map(item => {
    if (!item || typeof item !== "object") throw codingErrors.invalid("Invalid MCP tool reference", { key: "common.error.invalid" });
    const entry = item as Record<string, unknown>;
    if (!Number.isInteger(entry.configuration_version) || Number(entry.configuration_version) < 1) throw codingErrors.invalid("Invalid MCP configuration version", { key: "common.error.invalid" });
    return { configuration_version: entry.configuration_version as number, server: text(entry.server, "coding.field.mcp-server"), tool: text(entry.tool, "coding.field.mcp-tool"), version: text(entry.version, "coding.field.mcp-version") };
  });
  if (new Set(refs.map(ref=>JSON.stringify([ref.server,ref.tool]))).size !== refs.length) throw codingErrors.invalid("Duplicate MCP tool", { key: "coding.server.mcp-tool-repeat" });
  return refs;
}
export function mcpSources(value: unknown): AgentMcpSourceRef[] {
  if(!Array.isArray(value) || value.length>100) throw codingErrors.invalid("Invalid MCP source list", { key: "common.error.invalid" });
  const refs=value.map(item=>{
    if(!item || typeof item!=="object" || !Number.isInteger(item.configuration_version) || item.configuration_version<1) throw codingErrors.invalid("Invalid MCP source version", { key: "common.error.invalid" });
    return {server:text(item.server,"coding.field.mcp-source"),configuration_version:item.configuration_version as number};
  });
  if(new Set(refs.map(ref=>ref.server)).size!==refs.length) throw codingErrors.invalid("Duplicate MCP source", { key: "coding.server.mcp-source-repeat" });
  return refs;
}
/** A capability this host does not offer reads as nothing chosen; any other failure is still a failure. */
export const unlessMissing = <T>(call: Promise<T>, fallback: T): Promise<T> =>
  call.catch((error: unknown) => { if ((error as { code?: unknown })?.code === "actions.dependency_missing") return fallback; throw error; });
