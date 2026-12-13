import { readFileSync } from "node:fs";
import type { ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentManifest } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { AgentRunControl, AgentSessionView } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { PromptDefinition } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { renderStudioStandardsPrompt, type EffectiveStudioSettings, type PluginStudioAdvancedSettings } from "./settings.js";

// Pillar one (spec §5.5): the Studio is a Coding Agent. It runs on the Home's one Agent Host (horizontal/agent-host), with the same Prologue
// loop and the same file tools as Coding, in the draft's own folder; this file only declares what it is. The Host wires it like the
// Assistant (apps/local-host/src/plugin-studio-agent.ts) and registers its prompts with the Home's Agent definitions, so the person sees and
// edits them in Settings › Prompts like every other. The development standards are the one prompt the person edits in Advanced Settings
// instead: it is rendered for each round from their settings, so it is `internal`: there is no second, competing edit there.

/** The Studio's owner id for its Agent declarations, prompts and sessions: its own UUID (the Studio manifest's `plugin_uuid`). */
export { BUILDER_PLUGIN_ID as PLUGIN_STUDIO_AGENT_OWNER } from "./manifest.js";
/** The install id a Studio session is owned under; the Studio is a platform entry, not an installation. */
export const PLUGIN_STUDIO_INSTALL_ID = "plugin-studio";
/** The one role the person talks to. */
export const PLUGIN_STUDIO_ROLE_ID = "plugin-builder";
/** A read-only member the builder may hand a review to: the first seat of a later Studio team (113 K look-ahead ①). */
export const PLUGIN_STUDIO_REVIEWER_ROLE_ID = "plugin-reviewer";
export const PLUGIN_STUDIO_STANDARDS_PROMPT_ID = "plugin-studio-standards";

const PROMPT_TITLES = {
  "plugin-studio-standards": "plugin-builder.agent-prompt.plugin-studio-standards.title",
  "plugin-builder": "plugin-builder.agent-prompt.plugin-builder.title",
  "plugin-reviewer": "plugin-builder.agent-prompt.plugin-reviewer.title",
  "plugin-studio-compaction": "plugin-builder.agent-prompt.plugin-studio-compaction.title",
} as const;

const prompt = (prompt_id: keyof typeof PROMPT_TITLES, extra: Partial<PromptDefinition> = {}): PromptDefinition => ({
  prompt_id, kind: "agent", class: "editable", reply_language: "follow", title: { key: PROMPT_TITLES[prompt_id] },
  body: extra.body ?? readFileSync(new URL(`../prompts/${prompt_id}.md`, import.meta.url), "utf8").trimEnd(), ...extra });

/** The prompts as the Studio ships them; the standards prompt carries the built-in standards until a round renders the person's. */
export const PLUGIN_STUDIO_PROMPTS: readonly PromptDefinition[] = [
  prompt(PLUGIN_STUDIO_STANDARDS_PROMPT_ID, { class: "internal", layer: "base", body: renderStudioStandardsPrompt() }),
  prompt(PLUGIN_STUDIO_ROLE_ID),
  prompt(PLUGIN_STUDIO_REVIEWER_ROLE_ID),
  prompt("plugin-studio-compaction", { reply_language: "none", purpose: { key: "plugin-builder.agent-prompt.plugin-studio-compaction.purpose" } }),
];

const FILE_TOOLS = ["ask-user", "read-file", "list", "search", "write", "edit-file"];

/**
 * The Studio's Agent block. The builder writes in the draft's folder (`workspace-write`: the same file tools as Coding, every write
 * reviewed as Coding's are); its checks run in the Isolated Test Sandbox through the Studio's own actions, never as shell commands.
 * It may hand a review to a read-only member; members are Characters the person picks (`characters`), so a later Studio team adds
 * members without a new kind of role.
 */
export const PLUGIN_STUDIO_AGENT: AgentManifest = {
  compaction: { prompt_id: "plugin-studio-compaction", above_tokens: 48_000, window_ratio: 0.75 },
  roles: [{
    role_id: PLUGIN_STUDIO_ROLE_ID, name: "插件创作助理", workspace: "required", execution: "workspace-write",
    prompts: [PLUGIN_STUDIO_STANDARDS_PROMPT_ID, PLUGIN_STUDIO_ROLE_ID],
    host_tools: [...FILE_TOOLS, "context-remaining", "dispatch-subagent", "await-subagents", "steer-subagent"],
  }],
  subagents: { parent_role_ids: [PLUGIN_STUDIO_ROLE_ID], roles: [
    { role_id: PLUGIN_STUDIO_REVIEWER_ROLE_ID, name: "插件评审", parent_role_ids: [PLUGIN_STUDIO_ROLE_ID], execution: "read-only",
      host_tools: ["read-file", "list", "search"] },
  ] },
  characters: { selection: "optional-role", scope: "owner", role_ids: [PLUGIN_STUDIO_ROLE_ID] },
};

/** The prompts one round runs with: the shipped ones, the standards rendered from the person's settings for that role. */
export function studioRoundPrompts(settings: PluginStudioAdvancedSettings, roleId = PLUGIN_STUDIO_ROLE_ID): PromptDefinition[] {
  return PLUGIN_STUDIO_PROMPTS.map(prompt => prompt.prompt_id === PLUGIN_STUDIO_STANDARDS_PROMPT_ID
    ? { ...prompt, body: renderStudioStandardsPrompt(settings, roleId) } : structuredClone(prompt));
}

/** What the Studio asks of the Host's Agent service for one draft. The Host implements it on its Agent Host; nothing here runs a model. */
export interface StudioAgentPort {
  /**
   * Starts a round of the draft's conversation in `directory` (the draft's real folder), creating the conversation on its first round.
   * `action_tools` are the Studio's own actions the round may call (build and the sandbox).
   */
  send(round: StudioRound): Promise<{ session_id: string; run_id: string }>;
  /** The conversation as the runtime keeps it. */
  read(sessionId: string): Promise<AgentSessionView>;
  /** Controls one round, under the caller's own checks: `beforeEffect` runs right before the runtime acts (a model switch included). */
  control(run: { session_id: string; run_id: string }, control: AgentRunControl,
    call?: { readonly beforeEffect?: () => Promise<void>; readonly signal?: AbortSignal }): Promise<void>;
  /** Ends the conversation for good (the draft was deleted): its round stops and it is archived. Never waits on a round that does not end. */
  end(sessionId: string): Promise<void>;
}

export interface StudioRound {
  readonly build_uuid: string;
  readonly title: string;
  readonly session_id: string | null;
  readonly directory: string;
  readonly task: string;
  readonly actor_id: string;
  readonly locale: string | null;
  readonly call_id?: string;
  readonly prompts: readonly PromptDefinition[];
  readonly agent: EffectiveStudioSettings["agent"];
  readonly action_tools: readonly ExactActionReference[];
  /** The caller's own check, run again by the Agent Host right before the round is handed to the runtime; and its cancellation. */
  readonly beforeEffect?: () => Promise<void>;
  readonly signal?: AbortSignal;
  /** What the round is told about the draft (its ids), as data. */
  readonly materials: readonly { material_id: string; title: string; text: string }[];
}
