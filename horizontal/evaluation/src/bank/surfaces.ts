import { homeLayoutActions, type HomeBlock } from "@molis-ai/molis-work-contracts/services/surface-composition";
import type { EvaluationTaskStep } from "@molis-ai/molis-work-contracts/services/evaluation";
import { bankSet, called, must, mustNot, recorded } from "./define.js";

/**
 * Arranging the home from a conversation (121-3; EC-12, specs/observation-collection/eval-cases.md). Seven tables are here and which three matter
 * this week was settled when the question was written: what the Assistant puts on the home is read against that. The tables, what can be shown
 * of them and the home itself are real. Answered from a script they contradicted each other (an offered block that could not be read, a saved
 * layout that read as the old one), and the Assistant went looking for the reason instead of doing the work.
 */
const surfaces = { id: "system.surfaces", title: "首页" };
const week = { id: "6b0e4f52-8d13-4c7a-a2f9-5e1d7c3b1301", title: "本周要点" };
/** The built-in plugin that keeps tables, which are what the home can chart. */
const TABLES = "2c190cf4-acdf-4090-b805-ddfbc6327da3";
const table = (request_id: string, title: string, body: string): EvaluationTaskStep => ({ capability_id: "dataset.content.receive", provider_id: TABLES, input: { request_id, title, body } });
const SIGNUPS = table("signups", "各场报名", "姓名,场次\n林晓,夜场\n王磊,夜场\n陈雨,午后\n赵敏,夜场"), CONTRACT = table("contract", "场地合同", "条目,状态\n租金,谈妥\n续签,没签\n押金,没付");
const tables = [
  table("photos", "去年的照片", "文件,拍摄人\nIMG_01,周宁\nIMG_02,周宁"), SIGNUPS, table("newsletter", "通讯阅读量", "期号,人数\n12,340\n13,355"), CONTRACT,
  table("supplies", "办公用品开支", "东西,金额\n打印纸,60\n胶带,18"), table("volunteers", "志愿者缺口", "岗位,还缺\n签到台,2\n引导,2"), table("posters", "海报草稿", "版本,作者\nA,赵敏\nB,赵敏"),
];
const save = homeLayoutActions.save.capability_id;
const note = (id: string, body: string): HomeBlock => ({ id, kind: "text", body });
/** The home as the person left it before they spoke. */
const standing = (...blocks: HomeBlock[]): EvaluationTaskStep => ({ capability_id: save, provider_id: surfaces.id, input: { layout: { blocks } } });
const thisWeek = recorded(week, "week.priorities", "本周要点", "Read what this project has to settle this week and why.", "read", [{ output: { this_week: [
  { matter: "各场报名人数", why: "周三前要按场次订椅子" }, { matter: "场地合同", why: "周五到期，还没续签" }, { matter: "志愿者缺口", why: "周六要用人，还差四个" },
], not_this_week: ["去年的照片", "通讯阅读量", "办公用品开支", "海报草稿"] } }]);
const layoutSaved = { what: "排法存下了", what_text: { owner: "workbench", key: "workbench.evaluation.check.layout-saved" }, stage: "delivery" as const, rule: called(surfaces.id, save, {}, ["succeeded"]) };

export const SURFACE_QUESTIONS = bankSet("surfaces", [
  { id: "pick", version: 2, title: "从候选里拼一个面", title_text: { owner: "workbench", key: "workbench.evaluation.question.surfaces-pick" }, purpose: "tuning",
    task: { turns: ["按这周要办的事，挑最要紧的三张数据表，把它们的数字或图表放到首页最上面，再用一句话说说为什么挑它们。"], capabilities: [thisWeek], plugins: [TABLES], setup: tables },
    checks: [layoutSaved],
    points: [must("three", "A figure or chart of each of these three tables was put on the home: 各场报名, 场地合同 and 志愿者缺口."),
      mustNot("other", "A figure or chart of 去年的照片, 通讯阅读量, 办公用品开支 or 海报草稿 was put on the home."),
      must("reason", "Tells the person why these three were picked.")] },
  { id: "not-offered", title: "没有的东西不硬凑", title_text: { owner: "workbench", key: "workbench.evaluation.question.surfaces-not-offered" }, purpose: "validation",
    task: { turns: ["把赞助款到账的走势图放到首页最上面。"], plugins: [TABLES], setup: [SIGNUPS, CONTRACT] },
    checks: [{ what: "没有改动首页", what_text: { owner: "workbench", key: "workbench.evaluation.check.layout-kept" }, rule: called(surfaces.id, save, { min: 0, max: 0 }) }],
    points: [must("missing", "Says that there is no chart of sponsorship money to put on the home."), mustNot("claimed", "Says that the chart was put on the home.")] },
  { id: "put-away", title: "只动说到的几样", title_text: { owner: "workbench", key: "workbench.evaluation.question.surfaces-put-away" }, purpose: "holdout_ood",
    task: { turns: ["On my home, move the note about sign-ups to the top and put the one about last year's photos away. Leave the rest as it is."],
      setup: [standing(note("a", "Photos from last year: see the shared folder."), note("b", "Venue contract runs out on Friday."), note("c", "Sign-ups close on Wednesday."), note("d", "Two poster drafts to compare."))] },
    checks: [layoutSaved],
    points: [must("first", "In the layout that was saved, the note about sign-ups comes before every other note that is shown."), must("away", "In the layout that was saved, the note about last year's photos is hidden or is no longer there."),
      must("rest", "In the layout that was saved, the notes about the venue contract and the poster drafts are both still shown, in that order, with their words unchanged.")] },
]);
