import type { InstructionPart } from "@molis-ai/molis-work-service-prompts";
import { createHash } from "node:crypto";
import { prepareSkillIntent, type Runtime, type Skill } from "@prologue/sdk";
import type { AgentRoundSkill, AgentFrozenSkill } from "@molis-ai/molis-work-contracts/services/agent-host";

/**
 * The Skills frozen for this round, registered with Prologue and filled in as instructions (specs/capability-pack/contract-design.md
 * §3.2, §3.3). What is registered is keyed by its own content, so two installations' Skills with one `skill_id`, or a Skill whose body
 * changed in an upgrade, are never one registration. A Skill's `tools` only describe it: the registration names those of them the role
 * has (`roleTools`, in the Host's words), so a Skill never asks Prologue for a tool the role does not grant, nor for one Prologue lacks.
 */
export function inlineMethods(runtime: Runtime, registered: Map<string, Skill>, skills: readonly AgentRoundSkill[],
  roleTools: readonly string[], toolName: (name: string) => string, frozen: AgentFrozenSkill[]): InstructionPart[] {
  const characterTools = roleTools.map(toolName);
  return skills.map((definition, index) => {
    const tools = definition.tools.filter(tool => roleTools.includes(tool)).map(toolName);
    const digest = createHash("sha256").update(JSON.stringify([definition.ref, definition.body, definition.name, tools])).digest("hex");
    let skill = registered.get(digest);
    if (!skill) {
      skill = runtime.skills.register({ id: `molis-skill-${digest.slice(0, 48)}`, label: definition.name,
        tools, body: definition.body, humanInvocable: true });
      registered.set(digest, skill);
    }
    // prologue-frozen created these copies in precisely this order. Pin the
    // runtime identity before start, so recovery needs no live registry lookup.
    frozen[index]!.runtime_ref = { id: skill.ref.id, revision: skill.ref.revision };
    prepareSkillIntent({ registry: runtime.skills, skillRef: skill.ref, parameters: {}, mode: "inline", parentTools: [...characterTools], hostTools: [...characterTools] });
    // The body is an author's document. Only an explicit invocation with arguments would interpolate it.
    return { body: `${JSON.stringify({ method: definition.ref, name: definition.name })}\n${skill.manifest.body!}`,
      on_demand_id: `method:${index + 1}` };
  });
}
