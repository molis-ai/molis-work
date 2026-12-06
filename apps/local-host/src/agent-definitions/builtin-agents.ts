import { shippedOwnerManifest } from "../host-surfaces.js";
import type { AgentDefinitionRegistration, AgentDefinitionSource } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { ASSISTANT_AGENT, ASSISTANT_PROMPTS } from "../assistant/assistant-agent.js";
import { PLUGIN_STUDIO_AGENT, PLUGIN_STUDIO_AGENT_OWNER, PLUGIN_STUDIO_PROMPTS } from "@molis-ai/molis-work-plugin-studio";
import { agentRegistration, assertInstructionRoles, withInstructions, type BuiltinAgent } from "./agent-definitions.js";
import { BUILTIN_INLINE_AGENT_PROMPTS, BUILTIN_INSTRUCTIONS, SYSTEM_INSTRUCTION_SOURCES } from "./builtin-instructions.js";
import { registeredBuiltinText, workbenchPlatformText } from "../ui-text-provider.js";
import { bindAgentDisplayWords } from "./display-words.js";

/**
 * The system's own Agents, as the Host starts them. A plugin's Agent block is registered by its running definition, with the Home's
 * remembered declaration standing in while it does not run (PG-051).
 */
export function builtinAgents(): BuiltinAgent[] {
  return [{ owner_id: ASSISTANT_PLUGIN_ID, source: { kind: "system", module: "assistant", title: "个人工作助理" }, manifest: ASSISTANT_AGENT, prompts: ASSISTANT_PROMPTS },
    // The Studio's builder (spec §5.5 pillar one): its prompts are edited in Settings › Prompts like the Assistant's; its standards in the Studio's Advanced Settings.
    { owner_id: PLUGIN_STUDIO_AGENT_OWNER, source: { kind: "system", module: "plugin-studio", title: "插件创作台" }, manifest: PLUGIN_STUDIO_AGENT, prompts: [...PLUGIN_STUDIO_PROMPTS] }];
}

/** Where an owner the Host registers comes from: the platform itself, or the shipped plugin whose id it keeps. */
function sourceOf(ownerId: string): AgentDefinitionSource {
  const system = SYSTEM_INSTRUCTION_SOURCES[ownerId];
  if (system) return { kind: "system", ...system };
  // A platform owner shown as a plugin named by its id is an internal word in the settings (F-01): every one has a title here.
  if (ownerId.startsWith("system:")) throw new Error(`${ownerId} has no entry in SYSTEM_INSTRUCTION_SOURCES`);
  const manifest = shippedOwnerManifest(ownerId);
  return { kind: "plugin", plugin_id: ownerId, plugin_version: manifest?.version ?? "", title: manifest?.name ?? ownerId };
}

/** Everything the Host registers when it starts: the system's Agents, and every instruction and Agent the Host itself calls. */
export function builtinRegistrations(): AgentDefinitionRegistration[] {
  const registrations = withInstructions(builtinAgents().map(agent => agentRegistration(agent.owner_id, agent.source, agent.manifest, agent.prompts)), BUILTIN_INSTRUCTIONS, sourceOf);
  for (const inline of BUILTIN_INLINE_AGENT_PROMPTS) {
    const owner = registrations.find(row => row.owner_id === inline.owner_id);
    if (owner) owner.prompts.push(structuredClone(inline.prompt));
    else registrations.push({ owner_id: inline.owner_id, source: sourceOf(inline.owner_id), prompts: [structuredClone(inline.prompt)], roles: [] });
  }
  registrations.forEach(assertInstructionRoles);
  return registrations.map(registration => {
    const manifest = shippedOwnerManifest(registration.owner_id);
    const reader = manifest && registeredBuiltinText(manifest);
    if (reader) return bindAgentDisplayWords(registration, reader);
    // These are the Host's explicit instruction registrations even when their existing source descriptor says plugin.
    return bindAgentDisplayWords(registration, workbenchPlatformText,
      registration.source.kind === "system" ? registration.source.module : registration.owner_id.replace(/^system:/u, ""));
  });
}
