import { codingAgentManifest } from "@molis-ai/molis-work-plugin-coding";
import type { AgentManifest } from "@molis-ai/molis-work-contracts/platform/plugin-agent";

/**
 * Coding's declaration with a child role of its own under the one that builds, which runs commands and writes no file. Coding declares none
 * there: this is for what the platform does with a child any plugin declares. Its instructions are a prompt Coding ships.
 */
export function codingWithChild(): AgentManifest {
  return { ...structuredClone(codingAgentManifest), subagents: { parent_role_ids: ["builder"], roles: [{ role_id: "coding-reviewer", name: "Checks", execution: "operate",
    host_tools: ["ask-user", "read-file", "list", "search", "run-command", "command-output", "await-commands"] }] } };
}
