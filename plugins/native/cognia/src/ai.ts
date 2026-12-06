import { fencedMaterials, instructed, type InstructedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { COGNIA_ANSWER } from "./prompts.js";
import { randomUUID } from "node:crypto";
import { cutCharacters } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { COGNIA_LIMITS, cogniaErrors, requireCognia, stringField, type Draft, type Reference } from "./types.js";
import type { CogniaStores } from "./store.js";
export interface CogniaAiPorts { runtimeLabel?: string; unavailableReason?: string; completeText?: (prompt: InstructedPrompt, options?: { signal?: AbortSignal; beforeDispatch?: () => Promise<void> }) => Promise<string>; signal?: AbortSignal; beforeEffect?: () => Promise<void> }
export async function generateCogniaDraft(stores: CogniaStores, input: Record<string, unknown>, ports: CogniaAiPorts): Promise<Draft> {
  requireCognia(ports.completeText, ports.unavailableReason ?? "尚未配置文字模型。请在宿主配置文字模型后重试；导入、搜索和阅读仍可使用。", cogniaErrors.model_unavailable);
  requireCognia(input.mode === "synthesize" || input.mode === "query", "整理方式无效");
  const mode = input.mode;
  const question = input.mode === "query" ? stringField(input.question, "请输入问题", 2000) : typeof input.question === "string" && input.question.trim() ? stringField(input.question, "问题过长，请缩短到 2000 字符以内", 2000) : "整理共同主题、差异、结论与证据不足的部分";
  ports.signal?.throwIfAborted();
  const materials = stores.read(store => {
    let materials;
    if (input.mode === "synthesize") {
      if (input.material_refs !== undefined) {
        requireCognia(input.material_ids === undefined && Array.isArray(input.material_refs) && input.material_refs.length >= 1 && input.material_refs.length <= 5, "请选择 1–5 个资料版本，不要同时提交资料 ID 和版本引用");
        const refs = input.material_refs as Array<{ id: string; revision: number }>;
        requireCognia(refs.every(ref => ref && typeof ref.id === "string" && Number.isSafeInteger(ref.revision) && ref.revision > 0) && new Set(refs.map(ref => JSON.stringify([ref.id, ref.revision]))).size === refs.length, "资料版本引用无效或重复");
        materials = refs.map(ref => store.read(ref.id, ref.revision));
      } else {
        requireCognia(Array.isArray(input.material_ids) && input.material_ids.length >= 1 && input.material_ids.length <= 5 && new Set(input.material_ids).size === input.material_ids.length && input.material_ids.every(id => typeof id === "string"), "请选择 1–5 份不同材料");
        materials = (input.material_ids as string[]).map(id => store.read(id));
      }
    } else {
      const domain = typeof input.domain_id === "string" ? input.domain_id : "";
      const stop = new Set(["the", "a", "an", "is", "are", "what", "how", "does", "do", "of", "to", "and", "有什么", "如何", "什么", "的", "了", "是", "有", "吗", "呢"]);
      const terms = [...new Set([...new Intl.Segmenter(undefined, { granularity: "word" }).segment(question.toLocaleLowerCase())].filter(s => s.isWordLike && !stop.has(s.segment)).map(s => s.segment))];
      materials = store.materials("", domain).filter(m => m.role !== "attachment").map(m => ({ m, score: terms.reduce((n, term) => n + (m.title.toLocaleLowerCase().includes(term) ? 3 : m.body.toLocaleLowerCase().includes(term) || m.tags.some(t => t.toLocaleLowerCase().includes(term)) ? 1 : 0), 0) })).filter(r => r.score > 0).sort((a, b) => b.score - a.score).slice(0, 5).map(r => r.m);
      requireCognia(materials.length, "没有找到相关资料。请用资料中的关键词重新提问，或先导入材料。");
    }
    return materials;
  });
  requireCognia(materials.every(m => m.role !== "attachment"), "附件未做文字提取，请选择 Markdown 或文本材料");
  const references: Reference[] = materials.map((m, i) => ({ label: "S" + (i + 1), material_id: m.id, revision: m.revision, title: m.title, path: m.path, body: m.body }));
  requireCognia(references.reduce((n, r) => n + r.body.length, 0) <= COGNIA_LIMITS.ai_characters, "选中材料超过 100,000 字符，请缩小选择；内容未被截断。", cogniaErrors.too_large);
  const prompt = instructed(COGNIA_ANSWER, `用户任务：${JSON.stringify(question)}\n${fencedMaterials(references, "MATERIALS_" + randomUUID())}`);
  const raw = await ports.completeText(prompt, { signal: ports.signal, beforeDispatch: ports.beforeEffect });
  requireCognia(!ports.signal?.aborted, "生成已取消，未保存草稿", cogniaErrors.cancelled);
  // A paid answer is kept as a draft for the person to review: without a `# title` the question names it, and a citation of a source that
  // was not given is dropped; an answer citing none of its sources is kept and says so (`uncited`).
  const heading = /^#[ \t]+([^\r\n]*)(?:\r?\n([\s\S]*))?$/u.exec(raw.trim());
  const asked = typeof input.question === "string" && input.question.trim() ? question.trim().split(/\r?\n|\r/u)[0]!.trim() : materials.map(m => m.title).join(" / ");
  const title = cutCharacters(heading?.[1]?.trim() || asked, 500).trim();
  const cited = (heading ? heading[2] ?? "" : raw).replace(/\[S(\d+)\]/gu, marker => references.some(r => "[" + r.label + "]" === marker) ? marker : "");
  requireCognia(cited.trim(), "模型没有返回正文，未保存草稿；请重试。", cogniaErrors.model_invalid);
  const body = stringField(cited, "草稿正文超过 100,000 字符，未保存；请缩小范围后重试。", 100_000);
  const uncited = !/\[S\d+\]/u.test(body);
  const domain_id = materials.every(m => m.domain_id === materials[0]!.domain_id) ? materials[0]!.domain_id : null;
  return stores.write({ beforeEffect: async () => { await ports.beforeEffect?.(); } }, store => store.addDraft({ id: randomUUID(), title, body, references, mode, domain_id, saved_id: null, created_at: new Date().toISOString(), ...(uncited ? { uncited: true as const } : {}) }));
}
