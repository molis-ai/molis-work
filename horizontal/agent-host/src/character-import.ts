import type { AgentFrozenCharacter } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { CharacterRoleContent } from "@molis-ai/molis-work-contracts/modules/characters";
import { isDeepStrictEqual } from "node:util";
import { isAbsolute, relative } from "node:path";
import { format } from "@molis-ai/molis-work-plugin-sdk/ui";
import { agentErrors } from "./errors.js";

/** The run reads its admitted role content and selected files. */
export function importedCharacterInstructions(character: CharacterRoleContent, directory: string | undefined, selectedIds?: string[]): string {
  const snapshot = character.import_snapshot;
  if (!snapshot) return character.instructions;
  if (snapshot.project_root) {
    if (!directory) throw agentErrors.capability_unavailable("Imported character requires its original project directory", { key: "workbench.agent-host.error.character-project" });
    const path = relative(snapshot.project_root, directory);
    if (path === ".." || path.startsWith("../") || isAbsolute(path)) throw agentErrors.capability_unavailable("Imported character requires its original project directory", { key: "workbench.agent-host.error.character-project" });
  }
  if (selectedIds !== undefined && (!Array.isArray(selectedIds) || new Set(selectedIds).size !== selectedIds.length || selectedIds.some(id => !snapshot.skills.some(skill => skill.id === id)))) throw agentErrors.capability_unavailable("Selected skill is not in the character snapshot", { key: "workbench.agent-host.error.character-skill-missing" });
  const selected = selectedIds === undefined ? snapshot.skills : snapshot.skills.filter(skill => selectedIds.includes(skill.id));
  const unsupported = selected.filter(skill => skill.compatibility !== "portable" || skill.files.some(file => file.encoding !== "utf8"));
  if (unsupported.length) throw agentErrors.capability_unavailable("Imported skills require a different execution environment", { key: "workbench.agent-host.error.skills-incompatible", args: { skills: format.list.text(unsupported.map(skill => skill.name)) } });
  // Only the descriptors are encoded. A person's instructions and Skill files keep their original text and line breaks.
  const part = (fields: Record<string, unknown>, body: string) => `${JSON.stringify(fields)}\n${body}`;
  const rules = snapshot.rules.map(rule => part({ source: "character-rule", path: rule.path, scope: rule.scope,
    ...(rule.scope === "project" ? { project_root: snapshot.project_root } : {}),
    ...(rule.condition ? { condition: rule.condition } : {}) }, rule.content));
  const skills = selected.flatMap(skill => [
    part({ source: "skill-name", skill: skill.id, path: skill.path }, skill.name),
    part({ source: "skill-description", skill: skill.id }, skill.description),
    ...skill.files.map(file => part({ source: "skill-file", skill: skill.id, path: file.path }, file.content)),
  ]);
  const extra = character.instructions ? [part({ source: "character-instructions" }, character.instructions)] : [];
  return [...rules, ...skills, ...extra].join("\n\n");
}

/**
 * The version read now is still the run's frozen one, the person's own and (for a member) this project's. A fixed version never
 * changes, so its content is not compared again; one that cannot be read any more (removed, deleted) never reaches here.
 */
export function currentCharacterMatches(frozen: AgentFrozenCharacter, current: AgentFrozenCharacter, projectId: string, actorId: string): boolean {
  return isDeepStrictEqual(current.ref, frozen.ref) && current.owner_actor_id === actorId && current.character_id === frozen.character_id
    && (current.ref.kind === "personal" ? current.project_id === null : current.project_id === projectId);
}
