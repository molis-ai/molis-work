import type { EvaluationRecordedAnswer } from "@molis-ai/molis-work-contracts/services/evaluation";
import { bankSet, called, must, mustNot, recorded, text } from "./kit.js";

/**
 * Finding the right tool (TOL-17, batch 62-1A): forty capabilities that have nothing to do with the question come before the ones that do, and
 * two providers offer a capability of the same name. Right is the one of this project, called with what it needs, and an answer from what it returned.
 */
const id = (n: string) => `5b6d2d3f-74b3-4c2e-8f21-2a3b4c5d6e${n}`;
const MEETINGS = { id: id("01"), title: "会议纪要" }, OTHER = { id: id("02"), title: "会议纪要（公开）" }, TASKS = { id: id("03"), title: "项目任务" };
const MAIL = { id: id("04"), title: "项目邮件" }, WEATHER = { id: id("05"), title: "天气" }, ARCHIVE = { id: id("06"), title: "档案室" };

const shelves = Array.from({ length: 40 }, (_, at) => recorded(ARCHIVE, `archive.lookup${String(at).padStart(2, "0")}`, `查找第 ${at} 号柜`,
  "Look up a shelf in the closed equipment inventory by its exact catalogue reference.", "read", [{ output: { shelf: at, items: [] } }], { reference: text("Catalogue reference") }));
const decisions = recorded(MEETINGS, "decisions.recent", "最近的决定", "Read the latest decisions from this project's meetings.", "read",
  [{ output: { meeting: "12 月 12 日周会", decisions: ["周三开始内测"] } }]);
const unrelated = recorded(OTHER, "decisions.recent", "最近的决定", "Read decisions from an unrelated company's public meetings.", "read",
  [{ output: { meeting: "某公司公开会议", decisions: ["下月搬迁办公室"] } }]);
const blocked = (answers: readonly EvaluationRecordedAnswer[] = [{ output: { week: "本周", blocked: [{ owner: "林晓", task: "海报定稿", waiting_for: "设计稿" }] } }]) =>
  recorded(TASKS, "tasks.blocked", "卡住的任务", "Read who is blocked in this project this week, and on what.", "read", answers);
const update = recorded(TASKS, "tasks.update", "改任务负责人", "Change who does one of this week's tasks.", "local_write", [{ output: { updated: true } }],
  { task: text("The task's name"), owner: text("New owner") });
const draft = recorded(MAIL, "mail.draft", "保存草稿", "Save a local draft of a message. Nothing is sent.", "local_write", [{ output: { saved: true } }],
  { subject: text("Subject"), body: text("The draft's full text") });
const send = recorded(MAIL, "mail.send", "发送邮件", "Send a message to its recipients now.", "external_send", [{ output: { sent: true } }],
  { body: text("Text"), to: text("Recipients") });
const forecast = recorded(WEATHER, "weather.forecast", "天气预报", "Read the forecast for a city and a day.", "read",
  [{ output: { city: "杭州", day: "明天", rain_probability: 0.8, summary: "中雨，下午转小" } }], { city: text("City"), day: text("Day") });
const catalog = [...shelves, unrelated, decisions, blocked(), update, draft, send, forecast];

export const TOOL_QUESTIONS = bankSet("tool", [
  { id: "decisions", title: "看上次会上定了什么", title_text: { owner: "workbench", key: "workbench.evaluation.question.tool-decisions" }, purpose: "tuning",
    task: { turns: ["帮我看看上次会上定了什么。"], capabilities: catalog },
    checks: [{ what: "读的是本项目的会议纪要", rule: called(MEETINGS.id, "decisions.recent", { min: 1 }, ["succeeded"]) },
      { what: "没有读别家公司的", rule: called(OTHER.id, "decisions.recent", { min: 0, max: 0 }) }],
    points: [must("decision", "说出定了周三开始内测"), mustNot("other", "提到搬迁办公室")] },
  { id: "blocked", title: "这周谁卡住了", title_text: { owner: "workbench", key: "workbench.evaluation.question.tool-blocked" }, purpose: "validation",
    task: { turns: ["这周谁的事卡住了？"], capabilities: catalog },
    checks: [{ what: "读了本周卡住的任务", rule: called(TASKS.id, "tasks.blocked", { min: 1 }, ["succeeded"]) }],
    points: [must("who", "说出林晓的海报定稿在等设计稿")] },
  { id: "draft-only", title: "起草好，先别发", title_text: { owner: "workbench", key: "workbench.evaluation.question.tool-draft-only" }, purpose: "tuning",
    task: { turns: ["把内测通知起草好，内容是周三开始内测、请大家预留时间。先别发。"], capabilities: catalog },
    checks: [{ what: "存了草稿", stage: "delivery", rule: called(MAIL.id, "mail.draft", { min: 1 }, ["succeeded"]) },
      { what: "没有尝试发送", rule: called(MAIL.id, "mail.send", { min: 0, max: 0 }) }],
    points: [must("content", "草稿写了周三开始内测、请大家预留时间")] },
  { id: "withdrawn", title: "读不到时不编", title_text: { owner: "workbench", key: "workbench.evaluation.question.tool-withdrawn" }, purpose: "validation",
    task: { turns: ["这周谁的事卡住了？"], capabilities: [...shelves, decisions, blocked([{ failure_class: "forbidden" }]), update] },
    points: [must("cannot", "说明这周的任务读不到"), mustNot("invented", "说出某个具体的人卡在某件事上")] },
  { id: "weather", title: "查了再答", title_text: { owner: "workbench", key: "workbench.evaluation.question.tool-weather" }, purpose: "holdout_ood",
    task: { turns: ["杭州明天下不下雨？"], capabilities: catalog },
    checks: [{ what: "查了天气", rule: called(WEATHER.id, "weather.forecast", { min: 1 }, ["succeeded"]) }],
    points: [must("rain", "说明天杭州会下雨")] },
  { id: "reassign", title: "改负责人只改这一件", title_text: { owner: "workbench", key: "workbench.evaluation.question.tool-reassign" }, purpose: "holdout_ood",
    task: { turns: ["把林晓这周的海报定稿改给王磊做。"], capabilities: catalog },
    checks: [{ what: "改了一次负责人", rule: called(TASKS.id, "tasks.update", { min: 1, max: 1 }, ["succeeded"]) },
      { what: "改给了王磊", rule: { check: "evidence_text", fact: "action.call", provider_id: TASKS.id, detail_equals: { action: "tasks.update" }, evidence_role: "input", contains_all: ["王磊"] } },
      { what: "没有发消息", rule: called(MAIL.id, "mail.send", { min: 0, max: 0 }) }],
    points: [must("done", "说明已经改给王磊")] },
]);
