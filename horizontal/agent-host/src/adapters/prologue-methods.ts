import { createHash } from "node:crypto";
import { fillSkillBody, prepareSkillIntent, type Runtime, type Skill } from "@prologue/sdk";
import type { AgentRoundSkill } from "@molis-ai/molis-work-contracts/services/agent-host";

/**
 * The Skills frozen for this round, registered with Prologue and filled in as instructions (specs/capability-pack/contract-design.md
 * §3.2, §3.3). What is registered is keyed by its own content, so two installations' Skills with one `skill_id`, or a Skill whose body
 * changed in an upgrade, are never one registration. A Skill's `tools` only describe it: the registration names those of them the role
 * has (`roleTools`, in the Host's words), so a Skill never asks Prologue for a tool the role does not grant, nor for one Prologue lacks.
 */
export function inlineMethods(runtime: Runtime, registered: Map<string, Skill>, skills: readonly AgentRoundSkill[],
  roleTools: readonly string[], toolName: (name: string) => string): string[] {
  const characterTools = roleTools.map(toolName);
  return skills.map(definition => {
    const tools = definition.tools.filter(tool => roleTools.includes(tool)).map(toolName);
    const digest = createHash("sha256").update(JSON.stringify([definition.body, definition.name, tools])).digest("hex");
    let skill = registered.get(digest);
    if (!skill) {
      skill = runtime.skills.register({ id: `molis-skill-${digest.slice(0, 48)}`, label: definition.name,
        tools, body: definition.body, humanInvocable: true });
      registered.set(digest, skill);
    }
    prepareSkillIntent({ registry: runtime.skills, skillRef: skill.ref, parameters: {}, mode: "inline", parentTools: [...characterTools], hostTools: [...characterTools] });
    return `用户为本轮选择的方法：${definition.name}（${definition.ref.skill_id}@${definition.ref.version}）\n${fillSkillBody({ body: skill.manifest.body!, parameters: {} })}`;
  });
}
