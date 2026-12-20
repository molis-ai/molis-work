import path from "node:path";
import type { PluginContextReader } from "@molis-ai/molis-work-contracts/platform/plugin-context";
import type { ActionSkillRound } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentFrozenCharacter, AgentRuntimeAdapter, AgentSessionView, AgentStartRequest, AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import { CONVERSATION_ATTACHMENT_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/services/materials";
import { pageInOrder } from "@molis-ai/molis-work-plugin-sdk";
import { conversationLines } from "./conversation-text.js";

const CONVERSATION_PAGE = 50, MATERIAL_PAGE = 20;
/**
 * What one round knows of the person's work (`plugin-context.ts`), from what it was started with. `session` is the session as it stood
 * before the round, so the earlier conversation never includes the round itself; it is read from the runtime only when a plugin asks.
 * What only the round's starter knows (the page, a selection) the starter adds.
 */
export function turnContext({ adapter, request, session, character, materials, skillRound, replyLanguage }: {
  adapter: AgentRuntimeAdapter; request: AgentStartRequest; session: AgentSessionView; character: AgentFrozenCharacter | undefined;
  materials: readonly AgentTextMaterial[]; skillRound: ActionSkillRound; replyLanguage: string | undefined;
}): PluginContextReader {
  const { original_input: original, directory, execution_plan: plan, image_materials: images = [] } = request, id = session.session.session_id;
  const attached = (material: AgentTextMaterial) => material.material_ref?.subject.kind === CONVERSATION_ATTACHMENT_SUBJECT_KIND;
  // Only what the person picked has a reference of its own; the rest is the starter's and the Host's own text.
  const picked = materials.filter(material => material.material_ref);
  const textOf = ({ text, total_chars, delivered_chars }: AgentTextMaterial) =>
    ({ text, truncated: total_chars !== undefined && delivered_chars !== undefined && delivered_chars < total_chars });
  return {
    message: () => original?.written_by === "person" ? { text: original.text, occurred_at: original.occurred_at } : null,
    conversation: async (page, reader) => pageInOrder((await conversationLines(adapter, session))
      .flatMap(line => line.from === "person" || line.from === "agent" ? [{ from: line.from === "agent" ? "assistant" as const : "person" as const, text: line.text }] : [])
      .reverse(), page, CONVERSATION_PAGE, reader, ["context.conversation", id]),
    files: (page, reader) => pageInOrder([
      ...picked.filter(attached).map(material => ({ id: material.material_id, title: material.title, media_type: null, ...textOf(material) })),
      ...images.map(image => ({ id: image.material_id, title: image.title, media_type: image.media_type, text: null, truncated: false })),
    ], page, MATERIAL_PAGE, reader, ["context.files", id]),
    materials: (page, reader) => pageInOrder(picked.filter(material => !attached(material)).map(material => ({
      id: material.material_id, title: material.title, subject: { kind: material.material_ref!.subject.kind, id: material.material_ref!.subject.id }, ...textOf(material),
    })), page, MATERIAL_PAGE, reader, ["context.materials", id]),
    skills: () => ({ skills: skillRound.named.map(({ source, skill_id }) => ({ plugin_uuid: source.plugin_id, skill_id })) }),
    work: () => ({ title: session.title, subject: null }),
    role: () => character ? { title: character.title, instructions: character.instructions } : null,
    workspace: () => directory ? { name: path.basename(directory.canonical_path), path: directory.canonical_path } : null,
    plan: () => plan ? { title: plan.title, acceptance: null, steps: plan.steps.map(step => ({ id: step.id, title: step.title, acceptance: step.acceptance })) } : null,
    turn: async () => ({ model_id: (await adapter.readSession(session.session)).latest_run?.frozen.model_id ?? null,
      reply_language: replyLanguage ?? null, time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
  };
}
