import { ActionError, actionErrorFromAvailability } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PromptCall } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginHostServices, PluginModelAvailability, PluginModelResult, PluginModelSchemaOutput } from "@molis-ai/molis-work-contracts/platform/plugin";
import { cutWithEllipsis } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { randomUUID } from "node:crypto";
import type { DraftInput } from "./actions.js";
import type { CogniaStores } from "./store.js";
import { answerFlags, cogniaErrors, requireCognia, type AnswerFlags, type Draft, type Material, type Reference } from "./types.js";

const text = { type: "string" };
const ANSWER_OUTPUT: PluginModelSchemaOutput = { name: "cognia_answer", schema: {
  type: "object", additionalProperties: false, required: ["title", "body", "cited"],
  properties: { title: text, body: { ...text, pattern: "\\S" }, cited: { type: "array", items: text } },
} };
const PICK_OUTPUT: PluginModelSchemaOutput = { name: "cognia_pick", schema: {
  type: "object", additionalProperties: false, required: ["labels"], properties: { labels: { type: "array", items: text } },
} };
/** A draft the model left untitled is named after its materials, no longer than a title reads. The person can rename it. */
const TITLE_CHARS = 200;
type Answer = { title: string; body: string; cited: string[] };
export const COGNIA_MODEL_REQUIRED = {
  available: false, code: "actions.model_required", reason: "Cognia needs a text model", text_key: "common.error.model-required",
} as const;
export interface CogniaAiPorts {
  retrieval?: PluginHostServices["retrieval"];
  availability?: PluginModelAvailability;
  complete?(prompt: PromptCall, request: { output: PluginModelSchemaOutput; signal?: AbortSignal }): Promise<Pick<PluginModelResult, "text" | "value" | "json_invalid" | "truncated"> & Partial<Pick<PluginModelResult, "validateResult">>>;
  signal?: AbortSignal;
  /** Which of these materials the person keeps from AI, when this is done for one: asked right before a model is given them. */
  kept?(ids: readonly string[]): ReadonlySet<string>;
}
export type CogniaDraftResult = AnswerFlags & { readonly draft: Draft; readonly raw_text?: string };

export async function generateCogniaDraft(stores: CogniaStores, input: DraftInput, ports: CogniaAiPorts): Promise<CogniaDraftResult> {
  if (!ports.complete) throw actionErrorFromAvailability(ports.availability?.available === false ? ports.availability : COGNIA_MODEL_REQUIRED);
  requireCognia(input.mode === "synthesize" || input.mode === "query", "Invalid draft mode", { key: "common.error.invalid" });
  const again = input.mode === "synthesize" && input.replaces !== undefined ? input.replaces : undefined;
  const basis = again === undefined ? undefined : stores.read(store => store.recheckBasis(again));
  const mode = basis?.mode ?? input.mode;
  const question = basis?.question ?? input.question?.trim() ?? "";
  requireCognia(mode !== "query" || question, "A query needs a question", { key: "cognia.error.question-required" });
  ports.signal?.throwIfAborted();
  const materials = basis ? basis.materials : input.mode === "query"
    ? givenToAi(await pickForQuestion(stores, question, input.domain_id ?? "", ports.retrieval, ports.complete, ports.signal, ports.kept), ports.kept)
    : stores.read(store => {
      if (input.material_refs !== undefined) {
        const refs = input.material_refs;
        requireCognia(refs.every(ref => Number.isSafeInteger(ref.revision)), "Invalid material revision", { key: "common.error.invalid" });
        return refs.map(ref => store.read(ref.id, ref.revision));
      }
      requireCognia(input.material_ids, "No materials selected for synthesis", { key: "cognia.ai.select-between" });
      return input.material_ids.map(id => store.read(id));
    });
  // A conclusion written again takes the materials it cites, whoever asks: one kept from AI is not left out in silence.
  requireCognia(givenToAi(materials, ports.kept).length === materials.length, "A cited material is kept from AI", { key: "cognia.error.source-kept-from-ai" });
  requireCognia(materials.length, "No selected source is left", { key: "cognia.error.no-relevant-materials" });
  requireCognia(materials.every(m => m.role !== "attachment"), "Attachments have no extracted text", { key: "cognia.error.text-materials-required" });
  const sources: Reference[] = materials.map((m, i) => ({ label: "S" + (i + 1), material_id: m.id, revision: m.revision, title: m.title, path: m.path, body: m.body }));
  // A null task leaves the default synthesis to the person's effective answer prompt.
  const prompt = { prompt_id: "cognia.answer", data: JSON.stringify({ mode, task: question || null }), materials: sources, person_words: question ? [question] : [] };
  const reply = await ports.complete(prompt, { output: ANSWER_OUTPUT, signal: ports.signal });
  requireCognia(!ports.signal?.aborted, "Draft generation cancelled", { key: "cognia.error.draft-cancelled" }, cogniaErrors.cancelled);
  // The review draft keeps the same answer and flags the caller receives.
  const flags = answerFlags(reply);
  let answer = reply.json_invalid ? undefined : (reply.value as Answer | undefined);
  if (!answer?.body.trim()) {
    if (!reply.text.trim()) throw cogniaErrors.model_invalid("The model returned an empty answer", { key: "cognia.error.model-empty-reply" });
    flags.json_invalid = true;
    answer = { title: "", body: reply.text, cited: [] };
  }
  const title = answer.title.trim() || question || cutWithEllipsis(materials.map(m => m.title).join(" / "), TITLE_CHARS);
  const cited = new Set(answer.cited);
  const references = sources.filter(source => cited.has(source.label));
  const domain_id = basis ? basis.domain_id : materials.every(m => m.domain_id === materials[0]!.domain_id) ? materials[0]!.domain_id : null;
  const draft = await stores.write(store => {
    reply.validateResult?.();
    return store.addDraft({
      id: randomUUID(), title, body: answer.body, references, mode, domain_id, saved_id: null, created_at: new Date().toISOString(),
      ...flags, ...(!references.length ? { uncited: true as const } : {}), ...(question ? { question } : {}), ...(again === undefined ? {} : { replaces: again, replaces_revision: basis!.revision }),
    });
  });
  return { draft, ...flags, ...(flags.json_invalid && { raw_text: reply.text }) };
}

function givenToAi(materials: readonly Material[], keptOf: CogniaAiPorts["kept"]): readonly Material[] {
  const kept = keptOf?.(materials.map(material => material.id));
  return kept?.size ? materials.filter(material => !kept.has(material.id)) : materials;
}

/**
 * The materials a question needs, as the model chooses them from the catalog of the domain's text materials (decision 90). It answers
 * with catalog labels, in order of relevance. A label outside the catalog cannot select a material.
 */
async function pickForQuestion(stores: CogniaStores, question: string, domain: string, retrieval: PluginHostServices["retrieval"], complete: NonNullable<CogniaAiPorts["complete"]>, signal?: AbortSignal, kept?: CogniaAiPorts["kept"]): Promise<Material[]> {
  if (!retrieval) throw new ActionError("actions.unredeemed", "Cognia needs full-text retrieval", { text_key: "common.error.unavailable" });
  const materials = givenToAi(stores.read(store => store.materials("", domain).filter(m => m.role !== "attachment")), kept);
  const matches = retrieval.rank(question, materials.map(m => [m.title, m.path, ...m.tags, ...m.aliases, m.body].join("\n")));
  // The model can still select a translation or paraphrase with no shared search terms.
  const ordered = new Set([...matches, ...materials.keys()]);
  const candidates = Array.from(ordered, index => materials[index]!);
  requireCognia(candidates.length, "No text materials in the catalog", { key: "cognia.error.no-relevant-materials" });
  const catalog = candidates.map((m, i) => ({ label: "M" + (i + 1), title: m.title, path: m.path, tags: m.tags, aliases: m.aliases }));
  const reply = await complete({ prompt_id: "cognia.pick", data: JSON.stringify({ question }), materials: catalog, person_words: [question] }, { output: PICK_OUTPUT, signal });
  requireCognia(!signal?.aborted, "Source selection cancelled", { key: "cognia.error.draft-cancelled" }, cogniaErrors.cancelled);
  reply.validateResult?.();
  const invalidSelection = (truncated = false) => cogniaErrors.model_invalid(
    truncated ? "The source selection reached the model output limit." : "The model returned an invalid source selection.",
    { key: truncated ? "common.error.model-output-truncated" : "cognia.ai.invalid-selection" },
    { ...answerFlags(reply), text: reply.text },
  );
  // A selection cut short at the output limit says so in the platform's shared words, not as an invalid selection (104-1b).
  if (reply.json_invalid) throw invalidSelection(reply.truncated);
  const picked = reply.value as { labels?: unknown } | null | undefined;
  if (!picked || typeof picked !== "object" || !Array.isArray(picked.labels) || !picked.labels.every(item => typeof item === "string")) {
    throw invalidSelection();
  }
  const chosen = [...new Set(picked.labels)].flatMap(label => {
    const index = catalog.findIndex(entry => entry.label === label);
    return index < 0 ? [] : [candidates[index]!];
  });
  requireCognia(chosen.length, "No selected source matched the catalog", { key: "cognia.error.no-relevant-materials" });
  return chosen;
}
