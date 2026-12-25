import { CONVERSATION_HOST_TOOLS, SUBAGENT_HOST_TOOLS, type AgentManifest } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { SkillRef } from "@molis-ai/molis-work-contracts/services/agent-definitions";

// Who works on a draft (114-1): the creation assistant, whom the person talks to, and the members it hands parts to. The platform's own
// hand-outs carry them (agent-host `dispatch/`); this file says only who there is, what each may use and which development Skills each
// works by. How a part is written is in those Skills, never repeated in a role's prompt.

export const PLUGIN_STUDIO_STANDARDS_PROMPT_ID = "plugin-studio-standards";
/** What everyone who works on a draft is told; the creation assistant's own prompt is not among it. */
export const PLUGIN_STUDIO_BASE_PROMPT_ID = "plugin-studio-base";

/** The one role the person talks to. */
export const PLUGIN_STUDIO_ROLE_ID = "plugin-builder";
export const PLUGIN_STUDIO_QA_ROLE_ID = "qa";

/** The development handbook as Skills, shipped with the platform (`plugins/content/plugin-development`). */
const DEVELOPMENT_SKILLS = "cc7c9cdf-4bc1-46a9-a563-db3afa45314f";
const chapters = (...ids: string[]): SkillRef[] => ids.map(skill_id => ({ source: { kind: "plugin", plugin_id: DEVELOPMENT_SKILLS }, skill_id }));

const READ_FILES = ["read-file", "list", "search"], WRITE_FILES = [...READ_FILES, "write", "edit-file"];
const SANDBOX = ["plugin_builder.sandbox.test", "plugin_builder.sandbox.invoke", "plugin_builder.sandbox.preview", "plugin_builder.sandbox.reset"];
const READS = ["plugin_builder.requirements.get"];

export interface StudioMember {
  readonly role_id: string;
  readonly prompt_id: string;
  readonly name: string;
  /** What the creation assistant reads to choose it, in the model's language. */
  readonly purpose: string;
  readonly execution: "operate";
  readonly host_tools: readonly string[];
  /** The Studio's own actions it may use, each on this draft alone. */
  readonly actions: readonly string[];
  readonly skills: readonly SkillRef[];
}

/** What a member who writes in the draft holds. */
const WRITES = { host_tools: [...CONVERSATION_HOST_TOOLS, ...WRITE_FILES, ...SUBAGENT_HOST_TOOLS], actions: [...READS, "plugin_builder.build", ...SANDBOX] } as const;

export const STUDIO_MEMBERS: readonly StudioMember[] = [
  { role_id: "designer", name: "Designer", execution: "operate", prompt_id: "plugin-studio-designer", ...WRITES,
    purpose: "Decides how the plugin's pages are laid out and behave, and writes their structure and styles. Not needed for a plugin without pages.",
    skills: chapters("plugin-views", "plugin-text-and-appearance") },
  { role_id: "frontend", name: "Front end", execution: "operate", prompt_id: "plugin-studio-frontend", ...WRITES,
    purpose: "Writes the plugin's pages, their page data and the words on them.",
    skills: chapters("plugin-views", "plugin-text-and-appearance", "plugin-authoring") },
  { role_id: "backend", name: "Back end", execution: "operate", prompt_id: "plugin-studio-backend", ...WRITES,
    purpose: "Writes the plugin's actions, data, permissions and declarations, and tests for its actions.",
    skills: chapters("plugin-manifest", "plugin-authoring", "plugin-integrations") },
  { role_id: "migration", name: "Migration", execution: "operate", prompt_id: "plugin-studio-migration", ...WRITES,
    purpose: "Writes how the data of a plugin that is already installed moves when the plugin changes. Only for a change to an installed plugin that keeps data.",
    skills: chapters("plugin-manifest", "plugin-authoring") },
  // It verifies what others wrote: no tool of its changes the draft, and only what it records counts (`qa.ts`).
  { role_id: PLUGIN_STUDIO_QA_ROLE_ID, name: "QA", execution: "operate", prompt_id: "plugin-studio-qa",
    purpose: "Verifies the saved requirements on the latest build and records what it found. Changes no files.",
    host_tools: [...CONVERSATION_HOST_TOOLS, ...READ_FILES, ...SUBAGENT_HOST_TOOLS],
    actions: [...READS, ...SANDBOX, "plugin_builder.qa.record", "plugin_builder.qa.browser.look", "plugin_builder.qa.browser.act"],
    skills: chapters("plugin-overview") },
];

export const studioMember = (role_id: string): StudioMember | undefined => STUDIO_MEMBERS.find(one => one.role_id === role_id);

/** What the creation assistant itself may use: a part it hands out never holds a tool it does not. */
export const STUDIO_LEAD: Pick<StudioMember, "host_tools" | "actions" | "skills"> = {
  host_tools: WRITES.host_tools,
  actions: [...READS, "plugin_builder.requirements.save", "plugin_builder.build", ...SANDBOX],
  skills: chapters("plugin-overview", "plugin-manifest", "plugin-authoring", "plugin-views", "plugin-text-and-appearance"),
};

const PROMPTS = [PLUGIN_STUDIO_STANDARDS_PROMPT_ID, PLUGIN_STUDIO_BASE_PROMPT_ID];

/**
 * The Studio's Agent: one conversation for a draft, led by the creation assistant. It writes in the draft's folder with the same file tools
 * and Host permission checks as Coding; no role has shell access.
 */
export const PLUGIN_STUDIO_AGENT: AgentManifest = {
  conversation: { role_id: PLUGIN_STUDIO_ROLE_ID, full: { prompt_id: "plugin-studio-compaction" },
    done: { done_action: "plugin_builder.qa.check" }, materials_action: "plugin_builder.session.materials" },
  roles: [{ role_id: PLUGIN_STUDIO_ROLE_ID, name: "Plugin Builder", execution: "operate", prompts: [...PROMPTS, PLUGIN_STUDIO_ROLE_ID], host_tools: [...STUDIO_LEAD.host_tools], skills: [...STUDIO_LEAD.skills] },
    ...STUDIO_MEMBERS.map(({ role_id, name, execution, prompt_id, host_tools, skills }) => ({ role_id, name, execution, prompts: [...PROMPTS, prompt_id], host_tools: [...host_tools], skills: [...skills] }))],
};

/**
 * The same as a member's round reads it. A part runs in the role that handed it out, as the member that was named: it is given what the
 * whole team shares, and the member's own prompt and Skills instead of the creation assistant's.
 */
export const PLUGIN_STUDIO_MEMBER_AGENT: AgentManifest = { ...PLUGIN_STUDIO_AGENT, roles: PLUGIN_STUDIO_AGENT.roles.map(one =>
  one.role_id === PLUGIN_STUDIO_ROLE_ID ? { ...one, prompts: PROMPTS, skills: [] } : one) };
