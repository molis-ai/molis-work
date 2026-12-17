import type { PromptUse } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { verifiedNotices } from "./material-instructions.js";
import { MATERIALS_NOTICE, type OwnedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { fillPrompt } from "@molis-ai/molis-work-service-prompts";
import { hostSupplement, supplementMaterial } from "./supplement-context.js";
import { SUPPLEMENT_FILES, SUPPLEMENT_READER } from "./run-prompts.js";
import type { HostOfferedOriginalInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentInputSendRequest, AgentInputSend } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import { AGENT_TEXT_MATERIAL_CHARS, type AgentOriginalInputDraft, type AgentStartRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { assertMaterialRef } from "@molis-ai/molis-work-plugin-sdk/presentation";
import { agentErrors } from "./errors.js";

/** Provenance is checked independently of permissions; a plugin cannot manufacture personal authorship in its start DTO. */
export function trustedOriginalInput(request: AgentStartRequest, offered: Omit<HostOfferedOriginalInput, "action"> | undefined): AgentOriginalInputDraft | undefined {
  const original = request.original_input;
  if (!original) return undefined;
  if (original.written_by === "person" && (!offered || offered.use !== undefined || offered.install_id !== request.install_id
    || offered.written_by !== "person" || offered.input_id !== original.input_id || offered.text !== original.text
    || offered.occurred_at !== original.occurred_at)) throw agentErrors.capability_unavailable("Missing proof of original input", { key: "common.error.invalid" });
  return structuredClone(original);
}

/** Source selected on the Host side of the exact run.control operation, outside the submitted action arguments. */
export type SupplementAuthority = HostOfferedOriginalInput & {
  readonly delivery?: { readonly text: string; readonly roles: readonly PromptUse[] };
};

/** A supplement's author comes from its protected operation, never the plugin's source field. */
export function trustedSupplementInput(input: Omit<AgentInputSendRequest, "runtime_id" | "session_id" | "run_id">,
  offered: SupplementAuthority | undefined, installId: string, canReadOriginal = false): AgentInputSend {
  const { source: _source, materials, material_notice_offsets, ...send } = input;
  const prompts: OwnedPrompt[] = [];
  const marked = verifiedNotices(input.text, material_notice_offsets).length > 0;
  if (marked) prompts.push(MATERIALS_NOTICE);
  let materialNote = "";
  if (materials?.length) {
    const references = materials.map(({ via, ref, read_revision }) => {
      assertMaterialRef(ref);
      return via === "materials.read" ? { tool: via, input: { ref, mode: "text" } }
        : { tool: via, input: { subject: ref.subject, expected_revision: read_revision } };
    });
    prompts.push(SUPPLEMENT_FILES);
    if (!marked) prompts.push(MATERIALS_NOTICE);
    materialNote = `\n\n${SUPPLEMENT_FILES.body}\n${supplementMaterial({ source: "attachments", references }, input.key).text}`;
  }
  if (offered?.use !== "supplement") return hostSupplement({ ...send, text: input.text + materialNote, source: "host" }, prompts);
  if (offered.install_id !== installId || offered.written_by !== "person" || input.key !== `send.${offered.input_id}`) {
    throw agentErrors.capability_unavailable("Missing proof of original supplement", { key: "common.error.invalid" });
  }
  const roles = offered.delivery?.text === input.text ? offered.delivery.roles : undefined;
  const ownText = input.text === offered.text || input.text === offered.text.trim();
  if (marked && ownText) throw agentErrors.capability_unavailable("Original input cannot be a platform material notice", { key: "common.error.invalid" });
  const useReader = canReadOriginal && ownText && input.text.length > AGENT_TEXT_MATERIAL_CHARS;
  if (useReader) prompts.push(SUPPLEMENT_READER);
  const text = useReader ? fillPrompt(SUPPLEMENT_READER.body, { id: JSON.stringify(input.key) }) : input.text;
  return text + materialNote === offered.text ? { ...send, source: "person" }
    : hostSupplement({ ...send, text: text + materialNote, source: "host", original: { text: offered.text, source: "person" } }, prompts, [], undefined, roles);
}
