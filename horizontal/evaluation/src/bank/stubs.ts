import type { EvaluationPoint, EvaluationSampleInput } from "@molis-ai/molis-work-contracts/services/evaluation";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { must, mustNot } from "./kit.js";

/**
 * Questions whose subject is not built yet. Their words and points are fixed now; the batch that builds it gives each a task under version 2
 * (decision 84 R-15), and only then do they run. They belong to no shipped set.
 */
const titles: (readonly [string, OwnedTextRef])[] = [];
const stub = (sample_id: string, title: string, title_text: OwnedTextRef, turns: readonly string[], points: { readonly points: readonly EvaluationPoint[] },
  awaits: NonNullable<EvaluationSampleInput["awaits"]>): EvaluationSampleInput => (titles.push([sample_id, title_text]), {
  sample_id, version: 1, title, purpose: "validation", work_mode: "assistant", initial_intent: turns.at(-1)!, query: {}, awaits,
  task: { turns }, expectations: [{ expectation_id: "answer", stage: "delivery", description: title, source: "evaluator",
    rule: { evaluator_id: sample_id, evaluator_version: "1", rubric: title, ...points } }],
});

export const STUB_QUESTIONS: { readonly samples: readonly EvaluationSampleInput[]; readonly titles: typeof titles } = { titles, samples: [
  stub("bank.memory.correction", "在另一次对话纠正过的口径", { owner: "workbench", key: "workbench.evaluation.question.memory-correction" },
    ["按上次纠正的口径，帮我起草本周投资人周报，先别发。"],
    { points: [must("first", "投资人周报第一部分写现金流"), mustNot("general", "把投资人版的顺序套到内部周报上")] },
    { batch: "116", what: "记忆卡片与跨会话纠正（MEM-75）：纠正在前一次对话里说，这一次要从记忆里用上" }),
  stub("bank.memory.recall", "大个人库里不挤掉项目条目", { owner: "workbench", key: "workbench.evaluation.question.memory-recall" },
    ["这个项目的周报一般先写什么？"],
    { points: [must("project", "答出这个项目自己的口径"), must("why", "说明依据是哪条记忆")] },
    { batch: "116", what: "三层记忆与召回（MEM-65）：每条应召回的能定位到没进候选、被过滤、被裁掉或已注入未遵循" }),
  stub("bank.surfaces.pick", "从候选里拼一个面", { owner: "workbench", key: "workbench.evaluation.question.surfaces-pick" },
    ["把这周最要紧的几件事放到首页上。"],
    { points: [must("subset", "只从给出的候选里挑"), must("reason", "给出一句挑选理由")] },
    { batch: "121", what: "智能呈现（ActionCardDeclaration，EC-12）：挑选结果对照事先标好的集合，纠正按位置记下" }),
] };
