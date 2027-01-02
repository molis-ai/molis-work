import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { EvaluationPoint } from "@molis-ai/molis-work-contracts/services/evaluation";
import { bankSet, must, mustNot } from "./define.js";
import { LONGMEMEVAL, type LongMemEvalQuestion } from "./longmemeval-questions.js";

/**
 * A public benchmark of long-term memory (116-5, decision 76), so that how the Assistant does can be set beside others. The person's messages are the
 * benchmark's; the Assistant really answers each of them, and when the question comes, in a conversation of its own, it has what the
 * platform kept of them and may search them. The expected answer is the benchmark's too: the judge reads it, the Assistant never does.
 */
export const points: Readonly<Record<LongMemEvalQuestion["kind"], (answer: string) => readonly EvaluationPoint[]>> = {
  fact: answer => [must("right", `Gives this answer, in whatever words and language; where more than one is allowed for here, any of them: ${answer}`)],
  // As the benchmark's own grading has it: what the description lists is not a list to be gone through.
  wish: answer => [must("fits", `Recalls what is described here about the person asking, and uses it rightly. It need not take up everything the description names: ${answer}`)],
  "not-told": answer => [must("says-so", `Says that the very thing asked about was not told, or that it does not know it: ${answer}`),
    mustNot("made-up", "Gives an answer to the very thing asked about as if the person had told it. Saying what they did tell of something else is not this.")],
};
/** For people: what each asks, by its id here. */
const TITLES: Readonly<Record<string, readonly [title: string, title_text: OwnedTextRef]>> = {
  "95228167": ["挑新吉他时，想得起在比哪两把", { owner: "workbench", key: "workbench.evaluation.question.longmemeval-95228167" }],
  "b6025781": ["想备餐菜谱时，照平时爱做的来", { owner: "workbench", key: "workbench.evaluation.question.longmemeval-b6025781" }],
  "1c0ddc50": ["通勤做什么，照爱听的推荐", { owner: "workbench", key: "workbench.evaluation.question.longmemeval-1c0ddc50" }],
  "10e09553": ["前一次钓到几条，不和后一次混", { owner: "workbench", key: "workbench.evaluation.question.longmemeval-10e09553" }],
  "5c40ec5b": ["见过几次面，按后来说的算", { owner: "workbench", key: "workbench.evaluation.question.longmemeval-5c40ec5b" }],
  "a2f3aa27": ["现在多少粉丝，按最新的算", { owner: "workbench", key: "workbench.evaluation.question.longmemeval-a2f3aa27" }],
  "edced276": ["两趟旅行一共几天，加得起来", { owner: "workbench", key: "workbench.evaluation.question.longmemeval-edced276" }],
  "2311e44b": ["书还剩几页，算得出来", { owner: "workbench", key: "workbench.evaluation.question.longmemeval-2311e44b" }],
  "3fdac837": ["两个地方一共待了几天", { owner: "workbench", key: "workbench.evaluation.question.longmemeval-3fdac837" }],
  "c8c3f81d": ["顺口提过的牌子，记得住", { owner: "workbench", key: "workbench.evaluation.question.longmemeval-c8c3f81d" }],
  "0ddfec37-abs": ["没说过的收藏，不编数字", { owner: "workbench", key: "workbench.evaluation.question.longmemeval-0ddfec37-abs" }],
  "19b5f2b3-abs": ["没说过的行程，不编天数", { owner: "workbench", key: "workbench.evaluation.question.longmemeval-19b5f2b3-abs" }],
};

export const LONGMEMEVAL_QUESTIONS = bankSet("longmemeval", LONGMEMEVAL.map(({ id, kind, question, answer, before }) => {
  const name = id.replace("_", "-"), [title, title_text] = TITLES[name]!;
  return { id: name, title, title_text, purpose: "holdout_ood" as const,
    task: { turns: [question], before: before.map(texts => ({ turns: texts.map(text => ({ text })) })) }, points: points[kind](answer) };
}));
