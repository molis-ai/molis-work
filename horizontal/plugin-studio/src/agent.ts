import { readFileSync } from "node:fs";
import type { PromptDefinition } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { AgentCollaborationSessionView } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import type { AgentRunControl, AgentRunView, AgentSessionView } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentAnswerControl } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import type { StudioRoundFile } from "./attachments.js";
import { type EffectiveStudioSettings, renderStudioStandardsPrompt } from "./settings.js";
import { PLUGIN_STUDIO_BASE_PROMPT_ID, PLUGIN_STUDIO_ROLE_ID, PLUGIN_STUDIO_STANDARDS_PROMPT_ID, STUDIO_MEMBERS } from "./team.js";

/** The Studio's owner id for its Agent declarations, prompts and sessions: its own UUID (the Studio manifest's `plugin_uuid`). */
export { BUILDER_PLUGIN_ID as PLUGIN_STUDIO_AGENT_OWNER } from "./manifest.js";

// Pillar one (spec §5.5): the Studio is a Coding Agent on the Home's one Agent Host (horizontal/agent-host), in the draft's own folder.
// `team.ts` declares who it is; this file holds their prompts and what the Studio asks of the Host for a draft's conversation. The
// development standards are `internal` because they are rendered per round from Advanced Settings instead of edited in Settings › Prompts.

/** The install id the Studio's page calls under: the Studio is a platform entry, not an installation. */
export const PLUGIN_STUDIO_INSTALL_ID = "plugin-studio";
/** The one a draft's conversations are owned under, so that what one draft's team hands out, waits for or may do is never another's. */
export const studioDraftInstallId = (buildUuid: string): string => `${PLUGIN_STUDIO_INSTALL_ID}:${buildUuid}`;
export const isStudioDraftInstallId = (installId: string): boolean => installId.startsWith(`${PLUGIN_STUDIO_INSTALL_ID}:`);

const PROMPT_TITLES: Readonly<Record<string, string>> = {
  "plugin-studio-standards": "plugin-builder.agent-prompt.plugin-studio-standards.title",
  "plugin-studio-base": "plugin-builder.agent-prompt.plugin-studio-base.title",
  "plugin-builder": "plugin-builder.agent-prompt.plugin-builder.title",
  "plugin-studio-designer": "plugin-builder.agent-prompt.plugin-studio-designer.title",
  "plugin-studio-frontend": "plugin-builder.agent-prompt.plugin-studio-frontend.title",
  "plugin-studio-backend": "plugin-builder.agent-prompt.plugin-studio-backend.title",
  "plugin-studio-migration": "plugin-builder.agent-prompt.plugin-studio-migration.title",
  "plugin-studio-qa": "plugin-builder.agent-prompt.plugin-studio-qa.title",
  "plugin-studio-compaction": "plugin-builder.agent-prompt.plugin-studio-compaction.title",
};

const prompt = (prompt_id: string, extra: Partial<PromptDefinition> = {}): PromptDefinition => ({
  prompt_id, kind: "agent", class: "editable", reply_language: "follow", title: { key: PROMPT_TITLES[prompt_id]! },
  body: extra.body ?? readFileSync(new URL(`../prompts/${prompt_id}.md`, import.meta.url), "utf8").trimEnd(), ...extra });

/** The Home always registers this default. A round freezes the standards chosen in Advanced Settings separately. */
export const PLUGIN_STUDIO_STANDARDS = prompt(PLUGIN_STUDIO_STANDARDS_PROMPT_ID, { class: "internal", layer: "base", body: renderStudioStandardsPrompt() });
export const PLUGIN_STUDIO_PROMPTS: readonly PromptDefinition[] = [
  PLUGIN_STUDIO_STANDARDS,
  prompt(PLUGIN_STUDIO_BASE_PROMPT_ID, { layer: "base" }),
  prompt(PLUGIN_STUDIO_ROLE_ID),
  ...STUDIO_MEMBERS.map(member => prompt(member.prompt_id)),
  prompt("plugin-studio-compaction", { reply_language: "none", purpose: { key: "plugin-builder.agent-prompt.plugin-studio-compaction.purpose" } }),
];

/** One draft as the Host's Agent service works on it, until `end` says it is over. Its settings are read as they are now each time. */
export interface StudioDraftWork {
  readonly build_uuid: string;
  readonly title: string;
  /** The draft's real folder: the only one its rounds work in. */
  readonly directory: string;
  /** The Advanced Settings one role works with. */
  settings(role_id: string): EffectiveStudioSettings;
}

/** What the Studio asks of the Host's Agent service for one draft. The Host implements it on its Agent Host; nothing here runs a model. */
export interface StudioAgentPort {
  send(round: StudioRound): Promise<StudioStarted>;
  /**
   * Takes a draft's work up again after the Home was closed: what its team had waiting goes on, and a round that was cut off starts from
   * where it stopped. Until this or a message, nothing of a draft runs by itself. `run_id`: the round that was started, if one was.
   */
  resume(draft: StudioDraftWork, session_id: string, call: StudioCall): Promise<{ session_id: string; run_id: string | null }>;
  read(sessionId: string): Promise<AgentSessionView>;
  /** One round of the conversation, whole. */
  round(run: StudioStarted): Promise<AgentRunView>;
  /** What the conversation waits for between its rounds, and what its members ask that is the person's to answer; null when nothing. */
  waits(buildUuid: string, sessionId: string): Promise<AgentCollaborationSessionView | null>;
  /** Whether what the draft's team has waiting goes on by itself: not after a restart, until the person comes back to it. */
  carries(buildUuid: string): boolean;
  /** Whether the person stopped the conversation after its latest round, while it waited for its members. */
  stoppedBetween(sessionId: string): Promise<boolean>;
  /** Stops the work between rounds: whoever of the team is at it stops, and the conversation goes on by itself no more. `runId`: so does the round that is on, this one or one begun since. */
  stopWork(buildUuid: string, sessionId: string, call: Pick<StudioCall, "beforeEffect" | "signal">, runId?: string): Promise<void>;
  /** The person's answer to a member, brought by the round that handed the part out; false when the question is closed. */
  answerMember(draft: StudioDraftWork, sessionId: string, subagentId: string, answer: AgentAnswerControl, call: StudioCall): Promise<boolean>;
  /** Goes on with an answer that was kept over a restart: the round that asked has ended, so the next one takes it. */
  takeUp(draft: StudioDraftWork, run: StudioStarted, pendingId: string, call: StudioCall): Promise<void>;
  control(run: { session_id: string; run_id: string }, control: AgentRunControl, call?: Pick<StudioCall, "beforeEffect" | "signal">): Promise<void>;
  /** Which round the action that runs now was called in: the Host's own record of the call, never a session the caller names. */
  speaker(): StudioSpeaker | undefined;
  /** What the person said last to this draft's team, which what the team makes now is for; null when nothing they said is under way. */
  lastSaid(buildUuid: string): string | null;
  /**
   * Stops every round of the draft's team, waits until each is over, and lets none begin until `work` is done: for as long as it runs nobody of
   * the team writes in the draft's folder. The conversation stays; the person's next message goes on with it.
   */
  whileStill<T>(buildUuid: string, sessionId: string | null, work: () => Promise<T>): Promise<T>;
  /** What the draft's conversation works towards, until the check of `team.ts` says it is reached. */
  setGoal(sessionId: string, description: string): Promise<void>;
  /** Ends a draft's work for good: what it may do goes first, then its rounds and its members' stop and their conversations are put away. */
  end(buildUuid: string, sessionId: string | null): Promise<void>;
}

export interface StudioStarted { readonly session_id: string; readonly run_id: string }

/** The call that starts something, whose cancellation and revocation hold right up to the start. */
export interface StudioCall {
  readonly locale: string | null;
  readonly call_id?: string;
  readonly beforeEffect?: () => Promise<void>;
  readonly signal?: AbortSignal;
  /** Called each time the work this is for has come to its own end: not while it goes on by itself, nor when the person stopped it or it broke off. */
  readonly finished?: (() => void) | undefined;
}

export interface StudioRound extends StudioCall {
  readonly draft: StudioDraftWork;
  readonly session_id: string | null;
  readonly task: string;
  /** The page's own name for this message: how it finds out whether one whose answer was lost arrived. */
  readonly request_id?: string;
  /** The message is the person's own, not one a workflow or an outside tool sends for them. */
  readonly person: boolean;
  /** What the person handed over with it. */
  readonly files: readonly StudioRoundFile[];
}

/** A round of a draft, as the Host started it. */
export interface StudioSpeaker {
  readonly build_uuid: string;
  /** The draft's conversation: the creation assistant's. */
  readonly session_id: string;
  /** The member's conversation this belongs to, its helpers' included; null for the creation assistant's own. */
  readonly member: { readonly role_id: string; readonly session_id: string } | null;
  /** The message that opened this round; null for a round the team went on with by itself. */
  readonly words: string | null;
  /** That message is the person's own, and not a workflow's or an outside tool's. */
  readonly theirs: boolean;
}
