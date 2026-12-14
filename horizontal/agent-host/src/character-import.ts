import type { AgentFrozenCharacter } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { CharacterRoleContent } from "@molis-ai/molis-work-contracts/modules/characters";
import { isDeepStrictEqual } from "node:util";
import { isAbsolute, relative } from "node:path";
import { agentErrors } from "./errors.js";

/** The run reads its admitted role content and selected files. */
export function importedCharacterInstructions(character: CharacterRoleContent, directory: string | undefined, selectedIds?: string[]): string {
  const snapshot = character.import_snapshot;
  if (!snapshot) return character.instructions;
  if (snapshot.project_root) {
    if (!directory) throw agentErrors.capability_unavailable("此 Character 包含项目范围的导入内容，请使用原项目目录或重新导入全局配置");
    const path = relative(snapshot.project_root, directory);
    if (path === ".." || path.startsWith("../") || isAbsolute(path)) throw agentErrors.capability_unavailable("此 Character 包含项目范围的导入内容，请使用原项目目录或重新导入全局配置");
  }
  if (selectedIds !== undefined && (!Array.isArray(selectedIds) || new Set(selectedIds).size !== selectedIds.length || selectedIds.some(id => !snapshot.skills.some(skill => skill.id === id)))) throw agentErrors.capability_unavailable("本轮选择的 Skill 不在启动时读取的角色中");
  const selected = selectedIds === undefined ? snapshot.skills : snapshot.skills.filter(skill => selectedIds.includes(skill.id));
  const unsupported = selected.filter(skill => skill.compatibility !== "portable" || skill.files.some(file => file.encoding !== "utf8"));
  if (unsupported.length) throw agentErrors.capability_unavailable(`内置 AI 无法完整运行这些技能：${unsupported.map(skill => skill.name).join("、")}。请改用外部 AI 工具启动，或取消勾选这些技能后再试。`);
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
