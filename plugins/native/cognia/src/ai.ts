import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { fencedMaterials, type PromptCall } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginHostServices, PluginModelResult, PluginModelSchemaOutput } from "@molis-ai/molis-work-contracts/platform/plugin";
import { randomUUID } from "node:crypto";
import { cogniaErrors, requireCognia, type Draft, type Material, type Reference } from "./types.js";
import type { DraftInput } from "./action-schema.js";
import type { CogniaStores } from "./store.js";

const text = { type: "string" };
const ANSWER_OUTPUT: PluginModelSchemaOutput = { name: "cognia_answer", schema: {
  type: "object", additionalProperties: false, required: ["title", "body", "cited"],
  properties: { title: text, body: { ...text, pattern: "\\S" }, cited: { type: "array", items: text, description: "Labels of the supplied sources used in the answer, such as S1." } },
} };
const PICK_OUTPUT: PluginModelSchemaOutput = { name: "cognia_pick", schema: {
  type: "object", additionalProperties: false, required: ["labels"], properties: { labels: { type: "array", items: text } },
} };
type Answer = { title: string; body: string; cited: string[] };
export interface CogniaAiPorts {
  retrieval?: PluginHostServices["retrieval"];
  runtimeLabel?: string;
  unavailableReason?: string;
  complete?(prompt: PromptCall, request: { output: PluginModelSchemaOutput; signal?: AbortSignal }): Promise<Pick<PluginModelResult, "text" | "value" | "json_invalid">>;
  signal?: AbortSignal;
  beforeEffect?: () => Promise<void>;
}
export type CogniaDraftResult =
  | { readonly draft: Draft; readonly kept?: "structure_invalid"; readonly raw_text?: string }
  | { readonly kept: "structure_invalid"; readonly raw_text: string };

export async function generateCogniaDraft(stores: CogniaStores, input: DraftInput, ports: CogniaAiPorts): Promise<CogniaDraftResult> {
  requireCognia(ports.complete, ports.unavailableReason ?? "尚未配置文字模型。请在宿主配置文字模型后重试；导入、搜索和阅读仍可使用。", cogniaErrors.model_unavailable);
  requireCognia(input.mode === "synthesize" || input.mode === "query", "整理方式无效");
  const mode = input.mode;
  const question = input.question?.trim() ?? "";
  requireCognia(mode !== "query" || question, "请输入问题");
  ports.signal?.throwIfAborted();
  let materials: Material[];
  if (mode === "query") {
    const picked = await pickForQuestion(stores, question, input.domain_id ?? "", ports.retrieval, ports.complete, ports.signal);
    if ("kept" in picked) return picked;
    materials = picked;
  } else {
    materials = stores.read(store => {
      if (input.material_refs !== undefined) {
        const refs = input.material_refs;
        requireCognia(refs.every(ref => Number.isSafeInteger(ref.revision)), "资料版本引用无效或重复");
        return refs.map(ref => store.read(ref.id, ref.revision));
      }
      requireCognia(input.material_ids, "请选择 1–5 份不同材料");
      return input.material_ids.map(id => store.read(id));
    });
  }
  requireCognia(materials.every(m => m.role !== "attachment"), "附件未做文字提取，请选择 Markdown 或文本材料");
  const sources: Reference[] = materials.map((m, i) => ({ label: "S" + (i + 1), material_id: m.id, revision: m.revision, title: m.title, path: m.path, body: m.body }));
  const task = question || "整理共同主题、差异、结论与证据不足的部分";
  const prompt = { prompt_id: "cognia.answer", data: `用户任务：${JSON.stringify(task)}\n${fencedMaterials(sources, "MATERIALS_" + randomUUID())}` };
  const reply = await ports.complete(prompt, { output: ANSWER_OUTPUT, signal: ports.signal });
  requireCognia(!ports.signal?.aborted, "生成已取消，未保存草稿", cogniaErrors.cancelled);
  // Keep an invalid paid answer verbatim in the review draft AND tag `{ kept: "structure_invalid", raw_text }` structurally
  // so non-zh exits never wipe it and callers see both the saved review draft and the raw model output.
  let answer = reply.json_invalid ? undefined : (reply.value as Answer | undefined);
  let structureInvalid = Boolean(reply.json_invalid);
  if (!answer?.body.trim()) {
    if (!reply.text.trim()) throw cogniaErrors.model_invalid("模型没有返回正文，未保存草稿；请重试。", undefined, { key: "cognia.error.model-empty-reply" });
    structureInvalid = true;
    answer = { title: "", body: reply.text, cited: [] };
  }
  const title = answer.title.trim() || question || materials.map(m => m.title).join(" / ");
  const body = answer.body;
  const cited = new Set(answer.cited);
  const references = sources.filter(source => cited.has(source.label));
  const domain_id = materials.every(m => m.domain_id === materials[0]!.domain_id) ? materials[0]!.domain_id : null;
  const draft = await stores.write({ beforeEffect: async () => { await ports.beforeEffect?.(); } }, store => store.addDraft({ id: randomUUID(), title, body, references, mode, domain_id, saved_id: null, created_at: new Date().toISOString(), ...(!references.length ? { uncited: true as const } : {}) }));
  return structureInvalid ? { draft, kept: "structure_invalid", raw_text: reply.text } : { draft };
}

/**
 * The materials a question needs, as the model chooses them from the catalog of the domain's text materials (decision 90). It answers
 * with catalog labels, in order of relevance. A label outside the catalog cannot select a material.
 */
async function pickForQuestion(stores: CogniaStores, question: string, domain: string, retrieval: PluginHostServices["retrieval"], complete: NonNullable<CogniaAiPorts["complete"]>, signal?: AbortSignal): Promise<Material[] | { readonly kept: "structure_invalid"; readonly raw_text: string }> {
  if (!retrieval) throw new ActionError("actions.unredeemed", "宿主未提供全文检索");
  const materials = stores.read(store => store.materials("", domain).filter(m => m.role !== "attachment"));
  const matches = retrieval.rank(question, materials.map(m => [m.title, m.path, ...m.tags, ...m.aliases, m.body].join("\n")));
  // The model can still select a translation or paraphrase with no shared search terms.
  const ordered = new Set([...matches, ...materials.keys()]);
  const candidates = Array.from(ordered, index => materials[index]!);
  requireCognia(candidates.length, "没有找到相关资料。请换个说法重新提问，或先导入材料。");
  const catalog = candidates.map((m, i) => ({ label: "M" + (i + 1), title: m.title, path: m.path, tags: m.tags, aliases: m.aliases }));
  const reply = await complete({ prompt_id: "cognia.pick", data: `用户问题：${JSON.stringify(question)}\n${fencedMaterials(catalog, "CATALOG_" + randomUUID())}` }, { output: PICK_OUTPUT, signal });
  requireCognia(!signal?.aborted, "生成已取消，未保存草稿", cogniaErrors.cancelled);
  if (reply.json_invalid) {
    if (!reply.text.trim()) throw cogniaErrors.model_invalid("模型未能选出资料，未保存草稿。", undefined, { key: "cognia.error.model-pick-invalid" });
    return { kept: "structure_invalid", raw_text: reply.text };
  }
  const { labels } = reply.value as { labels: string[] };
  const chosen = [...new Set(labels)].flatMap(label => {
    const index = catalog.findIndex(entry => entry.label === label);
    return index < 0 ? [] : [candidates[index]!];
  });
  requireCognia(chosen.length, "没有找到相关资料。请换个说法重新提问，或先导入材料。");
  return chosen;
}
