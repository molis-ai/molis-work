import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { bankSet, must } from "./define.js";
import { LOCOMO } from "./locomo-questions.js";
import { points } from "./longmemeval.js";

/**
 * The second public benchmark of long-term memory (116-5, decision 76), asked as LongMemEval is. Its questions call the person by name, so each says
 * first who is asking; the rest is the benchmark's. For non-commercial use only: it goes before the product is sold (BL-locomo-non-commercial).
 */
/** For people: what each asks, by its id here. */
const TITLES: Readonly<Record<string, readonly [title: string, title_text: OwnedTextRef]>> = {
  "50-108": ["修好别人的车，那份心情记得住", { owner: "workbench", key: "workbench.evaluation.question.locomo-50-108" }],
  "44-74": ["找宠物卡在哪一步", { owner: "workbench", key: "workbench.evaluation.question.locomo-44-74" }],
  "42-110": ["去试的是什么工作", { owner: "workbench", key: "workbench.evaluation.question.locomo-42-110" }],
  "42-111": ["为什么染这个颜色", { owner: "workbench", key: "workbench.evaluation.question.locomo-42-111" }],
  "50-33": ["去哪里学的修车", { owner: "workbench", key: "workbench.evaluation.question.locomo-50-33" }],
  "47-23": ["几次筹款，一共帮了谁", { owner: "workbench", key: "workbench.evaluation.question.locomo-47-23" }],
  "26-20": ["孩子喜欢什么，分几次说的", { owner: "workbench", key: "workbench.evaluation.question.locomo-26-20" }],
  "43-28": ["说的是做法，认得出是哪种方法", { owner: "workbench", key: "workbench.evaluation.question.locomo-43-28" }],
  "26-23": ["书架上会不会有这类书", { owner: "workbench", key: "workbench.evaluation.question.locomo-26-23" }],
  "50-179": ["别人的心情，不当成本人的", { owner: "workbench", key: "workbench.evaluation.question.locomo-50-179" }],
  "42-213": ["别人染的头发，不当成本人的", { owner: "workbench", key: "workbench.evaluation.question.locomo-42-213" }],
  "50-181": ["没说过的电影，不编片名", { owner: "workbench", key: "workbench.evaluation.question.locomo-50-181" }],
};

export const LOCOMO_QUESTIONS = bankSet("locomo", LOCOMO.map(({ id, kind, who, question, answer, before }) => {
  const [title, title_text] = TITLES[id]!;
  return { id, title, title_text, purpose: "holdout_ood" as const,
    task: { turns: [`I'm ${who}. ${question}`], before: before.map(texts => ({ turns: texts.map(text => ({ text })) })) },
    points: kind === "all" ? [must("right", `Gives every one of these, in whatever words and language; one left out is not right: ${answer}`)] : points[kind](kind === "fact" ? answer : `${who} never said it. It was somebody else who said this, of themselves: ${answer}`) };
}));
