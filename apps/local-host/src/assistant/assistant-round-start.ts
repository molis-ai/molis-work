import type { MaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { AgentSessionRef, AgentStartRequest, AgentTextMaterial, AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { workPartition } from "./assistant-service-shared.js";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID, type AssistantMaterial } from "@molis-ai/molis-work-contracts/services/assistant";
import type { HostOfferedOriginalInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantSendInput } from "@molis-ai/molis-work-contracts/services/assistant";
import { assistantErrors } from "./assistant-errors.js";
import type { StoredWork } from "./assistant-store.js";

/** The caller holds this exact membership for one send. Recheck before starting and before each runtime dispatch. */
export function holdRoundFolder(read: (project: string, selected: string) => (import("@molis-ai/molis-work-contracts/services/assistant").AssistantFolder & { canonical_path?: string; directories?: import("@molis-ai/molis-work-service-agent-host").AgentStartAuthority["directories"] })[], project: string, id: string) {
  const current = () => {
    const row = typeof id === "string" && id && read(project, id).find(item => item.workspace_id === id);
    if (!row || !row.access || !row.canonical_path) throw assistantErrors.scope("Folder unavailable for this project", { key: "workbench.composer.folder-unavailable" });
    return { ...row, canonical_path: row.canonical_path };
  };
  const { canonical_path, directories, ...folder } = current();
  const readOnly = folder.access === "read";
  return { folder, directory: { canonical_path, realpath_verified: true, ...(readOnly ? { read_only: true as const } : {}) },
    authority: readOnly ? { readFolder: { canonical_path, workspace_id: id } } : { authorizedDirectories: [canonical_path], directories },
    assertCurrent() {
      const latest = current();
      if (latest.canonical_path !== canonical_path || latest.access !== folder.access) throw assistantErrors.stale("Project folder changed", { key: "workbench.composer.folder-unavailable" });
    } };
}

/** Whose a work's rounds are on the Host: its project's, or the person's own when it belongs to none. */
/** A work's sessions are owned by the partition it runs in (spec R15); personal work by the personal space. */
export const ownerOf = (work: StoredWork) => workPartition(work);

/** A trusted send owner may attest only the exact ordinary input, before any derived materials are added. */
export function sentOriginal(input: AssistantSendInput, offered: Omit<HostOfferedOriginalInput, "action"> | undefined, writtenBy?: string) {
  if (!offered || writtenBy || input.written_by || input.reask !== undefined) return undefined;
  if (offered.install_id !== ASSISTANT_INSTALL_ID || offered.input_id !== input.request_id || offered.text !== input.text || offered.written_by !== "person")
    throw assistantErrors.invalid("Original input differs from accepted send", { key: "common.error.invalid" });
  return Object.freeze({ ...offered });
}

/** The project's side panel is the person's work surface: the Assistant's own conversation may use it; a work delegated in the
 * background, a reply in a thread and a report never drive it. The Host attaches it only where this says so (`sidePanel`). */
export function roundGetsSidePanel(work: Pick<StoredWork, "delegated_by" | "reply_target">, reportOnly: boolean | undefined): boolean {
  return !(work.delegated_by || work.reply_target || reportOnly);
}

/**
 * What a round of `work` asks the Host for: whose it is, the session and role it runs as, what it is told and shown,
 * and how far it may go. The Host checks all of it again when it starts the round.
 */
export function roundStartInput(work: StoredWork, round: {
  maxTurns: number; actor_id: string; session: AgentSessionRef; role_id: string; task: MaterialText; text_materials: AgentTextMaterial[];
  materials: readonly AssistantMaterial[]; reask?: true; history?: "session" | "digest";
  original_input?: Omit<HostOfferedOriginalInput, "action">; continued_from?: AgentRunRef;
  resume_answer?: AgentStartRequest["resume_answer"];
  queued?: AgentStartRequest["queued"];
  directory?: AgentStartRequest["directory"];
  /** A round that only reports. */
  report_only?: true;
  /** The person asked for this round to run without automatic Skills. */
  auto_skills?: false;
}): AgentStartRequest {
  const { materials } = round;
  return {
    project_id: ownerOf(work), plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID, actor_id: round.actor_id,
    session: round.session, role_id: round.role_id, task: round.task.text,
    ...(round.task.material_notice_offsets ? { material_notice_offsets: round.task.material_notice_offsets } : {}),
    action_gateway: !work.reply_target,
    ...(round.directory ? { directory: round.directory } : {}),
    text_materials: round.text_materials,
    ...(round.reask ? { reask: true } : {}),
    ...(round.original_input ? { original_input: { input_id: round.original_input.input_id, text: round.original_input.text, written_by: round.original_input.written_by, occurred_at: round.original_input.occurred_at } } : {}),
    ...(round.continued_from ? { continued_from: round.continued_from } : {}),
    ...(round.resume_answer ? { resume_answer: round.resume_answer } : {}),
    // Pictures the person added: the Agent Host reads them from the platform's attachments and the runtime shows them to the model in this round (refused if the model cannot see).
    ...(materials.some(item => item.kind === "image") ? { image_materials: materials.filter(item => item.kind === "image" && item.image)
      .map(item => ({ material_id: item.material_id, title: item.title, attachment: structuredClone(item.image!.attachment), media_type: item.image!.media_type })) } : {}),
    history: round.history ?? "session", queued: round.queued ?? "carry", budget: { max_turns: round.maxTurns }, skills: [], ...(round.auto_skills === false ? { auto_skills: false as const } : {}), session_title: work.title,
    // The chosen role really carries the round: the Host pins its version (the session's earlier one for the same choice) or refuses.
    ...(work.character ? { character: work.character.ref } : {}),
  };
}
