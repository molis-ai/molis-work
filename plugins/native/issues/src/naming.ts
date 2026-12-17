import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ActionError, actionErrorFromAvailability, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { planPromptMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginModelClient, PluginModelImage } from "@molis-ai/molis-work-contracts/platform/plugin";
import { AGENT_TEXT_MATERIAL_CHARS } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { IssueImage } from "./images.js";
import { ISSUE_TYPES, type IssueNamingInput, type IssueType } from "./action-schema.js";

export const issueNamingErrors = defineErrorCodes("issues", { model_reply_invalid: "upstream" });

/** `type: null`: the model named no type Issue knows, and the person chooses it. */
export type IssueNaming =
  | { status: "named"; title: string; type: IssueType | null }
  | { status: "needs_input"; question: string };

// Within the page's own wait, so the action answers before the page gives up on it.
const TIMEOUT_MS = 90_000, OUTPUT_TOKENS = 4_000;

const bytes = (image: IssueImage, index: number): PluginModelImage => {
  const binary = atob(image.data_url.slice(image.data_url.indexOf(",") + 1));
  return { bytes: Uint8Array.from(binary, char => char.charCodeAt(0)), label: `Screenshot ${index + 1}` };
};

const nonblank = { type: "string", minLength: 1, pattern: "\\S" };
const ISSUE_NAMING_REPLY_SCHEMA = { type: "object", anyOf: [
  { type: "object", properties: { status: { enum: ["named"] }, title: nonblank, type: { enum: [...ISSUE_TYPES, null] } },
    required: ["status", "title"] },
  { type: "object", properties: { status: { enum: ["needs_input"] }, question: nonblank },
    required: ["status", "question"] },
] };
type NamingReply = { status: "named"; title: string; type?: IssueType | null } | { status: "needs_input"; question: string };

/**
 * One bounded call to the Host's text model for a title and a type (ISSUE-50, ISSUE-51). The words and screenshots go as
 * data after Issue's own instruction; screenshots unless the model this call uses is marked as not reading images (an unmarked
 * one gets them, decision 51 ③), and with screenshots but no words for a model that cannot read them, the one question comes back
 * without asking it.
 * Nothing here writes: a caller that saves runs `validate()` (the model service's own recheck) inside its write.
 */
export async function nameIssue(model: PluginModelClient | undefined, source: "issue-draft" | "issue-edit", input: IssueNamingInput, signal: AbortSignal | undefined): Promise<{ naming: IssueNaming; validate: () => void }> {
  if (!model) throw new ActionError("actions.model_required", "Issue naming needs a text model", { text_key: "common.error.model-required" });
  const state = model.availability();
  if (!state.available) throw actionErrorFromAvailability(state);
  // Screenshots that cannot be handed over and no words to go by: the model is not asked, and the person is told why and what to do.
  if (state.vision === false && input.images?.length && !input.description.trim()) return { naming: { status: "needs_input", question: uiText.text("issues.naming.screenshots-unread") }, validate: () => {} };
  const images = state.vision !== false ? (input.images ?? []).map(bytes) : [];
  const evidence = { source, description: input.description, page: input.page?.title ?? null,
    screenshots: { count: input.images?.length ?? 0, attached: images.length > 0 } };
  const { materials, text_materials } = planPromptMaterials(evidence, "Issue report", AGENT_TEXT_MATERIAL_CHARS);
  const result = await model.complete({ prompt_id: "issues.name", data: "", materials }, {
    output: { schema: ISSUE_NAMING_REPLY_SCHEMA, name: "issue_naming" }, text_materials,
    ...(images.length ? { images } : {}), ...(signal ? { signal } : {}), timeout_ms: TIMEOUT_MS, max_output_tokens: OUTPUT_TOKENS,
  });
  if (!result.json_invalid) {
    const reply = result.value as NamingReply;
    const words = (reply.status === "named" ? reply.title : reply.question).trim();
    if (words) {
      const naming: IssueNaming = reply.status === "named" ? { status: "named", title: words, type: reply.type ?? null }
        : { status: "needs_input", question: words };
      return { naming, validate: () => result.validateResult() };
    }
  }
  // A reply cut short at the output limit says so in the platform's shared words; both pages read the flag for their note (104-1b).
  throw issueNamingErrors.model_reply_invalid(result.truncated ? "The issue naming reply reached the output limit." : "The model returned an invalid issue naming reply.",
    { key: result.truncated ? "common.error.model-output-truncated" : "issues.naming.incomplete-answer" },
    { json_invalid: true, text: result.text, ...(result.truncated ? { truncated: true } : {}) });
}
