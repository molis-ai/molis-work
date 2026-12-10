import { fencedMaterials, instructed, type InstructedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { COGNIA_ANSWER, COGNIA_PICK } from "./prompts.js";
import { randomUUID } from "node:crypto";
import { cogniaErrors, requireCognia, stringField, type Draft, type Material, type Reference } from "./types.js";
import type { CogniaStores } from "./store.js";
export interface CogniaAiPorts { runtimeLabel?: string; unavailableReason?: string; completeText?: (prompt: InstructedPrompt, options?: { signal?: AbortSignal; beforeDispatch?: () => Promise<void> }) => Promise<string>; signal?: AbortSignal; beforeEffect?: () => Promise<void> }
export async function generateCogniaDraft(stores: CogniaStores, input: Record<string, unknown>, ports: CogniaAiPorts): Promise<Draft> {
  requireCognia(ports.completeText, ports.unavailableReason ?? "尚未配置文字模型。请在宿主配置文字模型后重试；导入、搜索和阅读仍可使用。", cogniaErrors.model_unavailable);
  requireCognia(input.mode === "synthesize" || input.mode === "query", "整理方式无效");
  const mode = input.mode;
  const question = input.mode === "query" ? stringField(input.question, "请输入问题") : typeof input.question === "string" && input.question.trim() ? input.question.trim() : "整理共同主题、差异、结论与证据不足的部分";
  ports.signal?.throwIfAborted();
  const materials = mode === "query" ? await pickForQuestion(stores, question, typeof input.domain_id === "string" ? input.domain_id : "", ports.completeText, ports) : stores.read(store => {
    if (input.material_refs !== undefined) {
      requireCognia(input.material_ids === undefined && Array.isArray(input.material_refs) && input.material_refs.length >= 1 && input.material_refs.length <= 5, "请选择 1–5 个资料版本，不要同时提交资料 ID 和版本引用");
      const refs = input.material_refs as Array<{ id: string; revision: number }>;
      requireCognia(refs.every(ref => ref && typeof ref.id === "string" && Number.isSafeInteger(ref.revision) && ref.revision > 0) && new Set(refs.map(ref => JSON.stringify([ref.id, ref.revision]))).size === refs.length, "资料版本引用无效或重复");
      return refs.map(ref => store.read(ref.id, ref.revision));
    }
    requireCognia(Array.isArray(input.material_ids) && input.material_ids.length >= 1 && input.material_ids.length <= 5 && new Set(input.material_ids).size === input.material_ids.length && input.material_ids.every(id => typeof id === "string"), "请选择 1–5 份不同材料");
    return (input.material_ids as string[]).map(id => store.read(id));
  });
  requireCognia(materials.every(m => m.role !== "attachment"), "附件未做文字提取，请选择 Markdown 或文本材料");
  const references: Reference[] = materials.map((m, i) => ({ label: "S" + (i + 1), material_id: m.id, revision: m.revision, title: m.title, path: m.path, body: m.body }));
  const prompt = instructed(COGNIA_ANSWER, `用户任务：${JSON.stringify(question)}\n${fencedMaterials(references, "MATERIALS_" + randomUUID())}`);
  const raw = await ports.completeText(prompt, { signal: ports.signal, beforeDispatch: ports.beforeEffect });
  requireCognia(!ports.signal?.aborted, "生成已取消，未保存草稿", cogniaErrors.cancelled);
  // A paid answer is kept as a draft for the person to review: without a `# title` the question's whole first line names it (shortened
  // only in display), and a citation of a source that was not given is dropped; an answer citing none of its sources is kept and says so (`uncited`).
  const heading = /^#[ \t]+([^\r\n]*)(?:\r?\n([\s\S]*))?$/u.exec(raw.trim());
  const asked = typeof input.question === "string" && input.question.trim() ? question.trim().split(/\r?\n|\r/u)[0]!.trim() : materials.map(m => m.title).join(" / ");
  const title = heading?.[1]?.trim() || asked;
  const cited = (heading ? heading[2] ?? "" : raw).replace(/\[S(\d+)\]/gu, marker => references.some(r => "[" + r.label + "]" === marker) ? marker : "");
  const body = cited.trim();
  requireCognia(body, "模型没有返回正文，未保存草稿；请重试。", cogniaErrors.model_invalid);
  const uncited = !/\[S\d+\]/u.test(body);
  const domain_id = materials.every(m => m.domain_id === materials[0]!.domain_id) ? materials[0]!.domain_id : null;
  return stores.write({ beforeEffect: async () => { await ports.beforeEffect?.(); } }, store => store.addDraft({ id: randomUUID(), title, body, references, mode, domain_id, saved_id: null, created_at: new Date().toISOString(), ...(uncited ? { uncited: true as const } : {}) }));
}

/**
 * The materials a question needs, as the model chooses them from the catalog of the domain's text materials (decision 90). It answers
 * with labels in JSON; one it did not list, or a reply that is not that JSON, chooses nothing. Nothing chosen asks the person to rephrase.
 */
async function pickForQuestion(stores: CogniaStores, question: string, domain: string, complete: NonNullable<CogniaAiPorts["completeText"]>, ports: CogniaAiPorts): Promise<Material[]> {
  const candidates = stores.read(store => store.materials("", domain).filter(m => m.role !== "attachment"));
  requireCognia(candidates.length, "没有找到相关资料。请换个说法重新提问，或先导入材料。");
  const catalog = candidates.map((m, i) => ({ label: "M" + (i + 1), title: m.title, path: m.path, tags: m.tags, aliases: m.aliases }));
  const raw = await complete(instructed(COGNIA_PICK, `用户问题：${JSON.stringify(question)}\n${fencedMaterials(catalog, "CATALOG_" + randomUUID())}`), { signal: ports.signal, beforeDispatch: ports.beforeEffect });
  requireCognia(!ports.signal?.aborted, "生成已取消，未保存草稿", cogniaErrors.cancelled);
  const chosen = [...new Set(pickedLabels(raw))].flatMap(label => {
    const index = catalog.findIndex(entry => entry.label === label);
    return index < 0 ? [] : [candidates[index]!];
  });
  requireCognia(chosen.length, "没有找到相关资料。请换个说法重新提问，或先导入材料。");
  return chosen;
}

/** The `labels` of the model's JSON reply (format parsing only); anything else is no labels. */
function pickedLabels(raw: string): string[] {
  const start = raw.indexOf("{"), end = raw.lastIndexOf("}");
  if (start < 0 || end < start) return [];
  try {
    const value: unknown = JSON.parse(raw.slice(start, end + 1));
    const labels = value && typeof value === "object" ? (value as { labels?: unknown }).labels : undefined;
    return Array.isArray(labels) ? labels.filter((label): label is string => typeof label === "string") : [];
  } catch { return []; }
}
