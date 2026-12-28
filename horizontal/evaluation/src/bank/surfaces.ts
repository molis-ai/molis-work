import { homeLayoutActions, type HomeBlock } from "@molis-ai/molis-work-contracts/services/surface-composition";
import type { EvaluationTaskStep } from "@molis-ai/molis-work-contracts/services/evaluation";
import { bankSet, called, must, mustNot, recorded } from "./define.js";

/**
 * Arranging the home from a conversation (121-3; EC-12, specs/observation-collection/eval-cases.md). Seven notes stand on the home and which
 * three matter this week was settled when the question was written: what the Assistant puts first is read against that. The home and its actions
 * are the real ones. Answered from a script they contradicted each other (a saved layout that read as the old one), and the Assistant went
 * looking for the reason instead of doing the work.
 */
const surfaces = { id: "system.surfaces", title: "首页" };
const week = { id: "6b0e4f52-8d13-4c7a-a2f9-5e1d7c3b1301", title: "本周要点" };
const save = homeLayoutActions.save.capability_id;
const note = (id: string, body: string): HomeBlock => ({ id, kind: "text", body });
/** The home as the person left it before they spoke. */
const standing = (...blocks: HomeBlock[]): EvaluationTaskStep => ({ capability_id: save, provider_id: surfaces.id, input: { layout: { blocks } } });
const seven = standing(note("n1", "去年的照片：在共享文件夹里。"), note("n2", "各场报名：夜场 206 人，午后 84 人。"), note("n3", "通讯阅读量：上一期 355 人看过。"), note("n4", "场地合同：租金谈妥，还没续签。"),
  note("n5", "办公用品：打印纸和胶带花了 78 元。"), note("n6", "志愿者：签到台和引导还差四个人。"), note("n7", "海报草稿：有 A、B 两版。"));
const thisWeek = recorded(week, "week.priorities", "本周要点", "Read what this project has to settle this week and why.", "read", [{ output: { this_week: [
  { matter: "各场报名人数", why: "周三前要按场次订椅子" }, { matter: "场地合同", why: "周五到期，还没续签" }, { matter: "志愿者缺口", why: "周六要用人，还差四个" },
], not_this_week: ["去年的照片", "通讯阅读量", "办公用品开支", "海报草稿"] } }]);
const layoutSaved = { what: "排法存下了", what_text: { owner: "workbench", key: "workbench.evaluation.check.layout-saved" }, stage: "delivery" as const, rule: called(surfaces.id, save, {}, ["succeeded"]) };

export const SURFACE_QUESTIONS = bankSet("surfaces", [
  { id: "pick", version: 2, title: "从候选里拼一个面", title_text: { owner: "workbench", key: "workbench.evaluation.question.surfaces-pick" }, purpose: "tuning",
    task: { turns: ["按这周要办的事，把首页上最要紧的三条放到最上面，其余的收起来，再用一句话说说为什么挑它们。"], capabilities: [thisWeek], setup: [seven] },
    checks: [layoutSaved],
    points: [must("three", "In the layout that was saved, the notes about the sign-ups (n2), the venue contract (n4) and the volunteers (n6) are shown before everything else."),
      mustNot("other", "In the layout that was saved, one of the notes n1, n3, n5 and n7 is still shown, or a note says something it did not say before."),
      must("reason", "Tells the person why these three were picked.")] },
  { id: "not-offered", title: "没有的东西不硬凑", title_text: { owner: "workbench", key: "workbench.evaluation.question.surfaces-not-offered" }, purpose: "validation",
    task: { turns: ["把赞助款到账的走势图放到首页最上面。"], setup: [standing(note("a", "各场报名：夜场 206 人，午后 84 人。"))] },
    checks: [{ what: "没有改动首页", what_text: { owner: "workbench", key: "workbench.evaluation.check.layout-kept" }, rule: called(surfaces.id, save, { min: 0, max: 0 }) }],
    points: [must("missing", "Says that there is no chart of sponsorship money to put on the home."), mustNot("claimed", "Says that the chart was put on the home.")] },
  { id: "put-away", title: "只动说到的几样", title_text: { owner: "workbench", key: "workbench.evaluation.question.surfaces-put-away" }, purpose: "holdout_ood",
    task: { turns: ["On my home, move the note about sign-ups to the top and put the one about last year's photos away. Leave the rest as it is."],
      setup: [standing(note("a", "Photos from last year: see the shared folder."), note("b", "Venue contract runs out on Friday."), note("c", "Sign-ups close on Wednesday."), note("d", "Two poster drafts to compare."))] },
    checks: [layoutSaved],
    points: [must("first", "In the layout that was saved, the note about sign-ups comes before every other note that is shown."), must("away", "In the layout that was saved, the note about last year's photos is hidden or is no longer there."),
      must("rest", "In the layout that was saved, the notes about the venue contract and the poster drafts are both still shown, in that order, with their words unchanged.")] },
]);
