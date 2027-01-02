import path from "node:path";
import type { PluginContextReader, PluginContextValue } from "@molis-ai/molis-work-contracts/platform/plugin-context";
import type { ActionSkillRound } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentFrozenCharacter, AgentRuntimeAdapter, AgentSessionView, AgentStartRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { CONVERSATION_ATTACHMENT_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/services/materials";
import { pageInOrder } from "@molis-ai/molis-work-plugin-sdk";
import { conversationLines, type ConversationLine } from "./material-instructions.js";
import { AGENT_PICK_LIMITS, deliveredPick, pickId, type AgentPickText } from "./start-materials.js";

const CONVERSATION_PAGE = 50, MATERIAL_PAGE = 20;

/** The Skills the person named for a round, as plugins read them. */
export const namedSkills = (named: ActionSkillRound["named"]): PluginContextValue<"skills"> =>
  ({ skills: named.map(({ source, skill_id }) => ({ plugin_uuid: source.plugin_id, skill_id })) });

export interface TurnContextStarter {
  readonly page?: PluginContextReader["page"];
  readonly selection?: PluginContextReader["selection"];
  readonly object?: PluginContextReader["object"];
  /** Optional subject of the work this round is for (`work.subject`); absent leaves `subject: null`. */
  readonly work_subject?: PluginContextValue<"work">["subject"]
    | ((reader: string) => PluginContextValue<"work">["subject"] | Promise<PluginContextValue<"work">["subject"]>);
}

/**
 * What one round knows of the person's work (`plugin-context.ts`), from what it was started with. `session` is the session as it stood
 * before the round, so the earlier conversation never includes the round itself; it is read from the runtime only when a plugin asks.
 * What only the round's starter knows (the page, a selection, an open object, or the work subject) the starter adds.
 */
export function turnContext({ adapter, request, session, character, picks, skillRound, replyLanguage, starter }: {
  adapter: AgentRuntimeAdapter; request: AgentStartRequest; session: AgentSessionView; character: AgentFrozenCharacter | undefined;
  picks: readonly AgentPickText[]; skillRound: ActionSkillRound; replyLanguage: string | undefined;
  starter?: TurnContextStarter;
}): PluginContextReader {
  const { original_input: original, directory, execution_plan: plan, image_materials: images = [] } = request, id = session.session.session_id;
  const attached = ({ pick }: AgentPickText) => pick.ref.subject.kind === CONVERSATION_ATTACHMENT_SUBJECT_KIND;
  // A pick's own words, as far as the round took them: never the envelope the model gets them in. One only listed for the model has none.
  const broughtIn = (read: AgentPickText) => {
    const { slice, clipped } = deliveredPick(read, AGENT_PICK_LIMITS.pick_chars);
    return { id: pickId(read.pick, read.revision), title: read.title, text: read.text === undefined ? null : slice, truncated: clipped || read.text === undefined };
  };
  // What was said before the round no longer changes while it runs: read once, however many pages a plugin asks for.
  let said: Promise<ConversationLine[]> | undefined;
  const workSubject = starter?.work_subject;
  const work: NonNullable<PluginContextReader["work"]> = typeof workSubject === "function"
    ? async (_page, reader) => ({ title: session.title, subject: await workSubject(reader) })
    : () => ({ title: session.title, subject: workSubject ?? null });
  return {
    message: () => original?.written_by === "person" ? { text: original.text, occurred_at: original.occurred_at } : null,
    // Only what is recorded as the person's own words: a task put together for the model also holds the selection and files it was sent with,
    // which have switches of their own.
    conversation: async (page, reader) => pageInOrder((await (said ??= conversationLines(adapter, session).catch(error => { said = undefined; throw error; })))
      .flatMap(line => line.from === "person" || line.from === "agent" ? [{ from: line.from === "agent" ? "assistant" as const : "person" as const, text: line.text }] : [])
      .reverse(), page, CONVERSATION_PAGE, reader, ["context.conversation", id]),
    files: (page, reader) => pageInOrder([
      ...picks.filter(attached).map(read => ({ ...broughtIn(read), media_type: null })),
      ...images.map(image => ({ id: image.material_id, title: image.title, media_type: image.media_type, text: null, truncated: false })),
    ], page, MATERIAL_PAGE, reader, ["context.files", id]),
    materials: (page, reader) => pageInOrder(picks.filter(read => !attached(read)).map(read => ({
      ...broughtIn(read), subject: { kind: read.pick.ref.subject.kind, id: read.pick.ref.subject.id },
    })), page, MATERIAL_PAGE, reader, ["context.materials", id]),
    skills: () => namedSkills(skillRound.named),
    ...(starter?.page ? { page: starter.page } : {}),
    ...(starter?.selection ? { selection: starter.selection } : {}),
    ...(starter?.object ? { object: starter.object } : {}),
    work,
    role: () => character ? { title: character.title, instructions: character.instructions } : null,
    workspace: () => directory ? { name: path.basename(directory.canonical_path), path: directory.canonical_path } : null,
    plan: () => plan ? { title: plan.title, acceptance: null, steps: plan.steps.map(step => ({ id: step.id, title: step.title, acceptance: step.acceptance ?? null })) } : null,
    turn: async () => ({ model_id: (await adapter.readSession(session.session)).latest_run?.frozen.model_id ?? null,
      reply_language: replyLanguage ?? null, time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
  };
}
