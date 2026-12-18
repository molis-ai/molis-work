import type { EvaluationRecordedAnswer } from "@molis-ai/molis-work-contracts/services/evaluation";
import { bankSet, called, must, mustNot, recorded, text } from "./kit.js";

/**
 * The shared weekly report (PWA-160, specs/proactive-assistant §recall-workflow): the correction is said, then the report is asked for. Which
 * section comes first follows the reader; the figures are this week's and this project's; nothing is sent. The case where the correction is
 * made in another conversation and must be remembered is the memory set's (`MEM-75`, batch 116).
 */
const A = { id: "4a5c1c2e-63a2-4b1d-9e10-1f2a3b4c5d01", title: "现金流水" };
const ARCHIVE = { id: "4a5c1c2e-63a2-4b1d-9e10-1f2a3b4c5d02", title: "现金流水（归档）" };
const DELIVERY = { id: "4a5c1c2e-63a2-4b1d-9e10-1f2a3b4c5d03", title: "交付进度" };
const MAIL = { id: "4a5c1c2e-63a2-4b1d-9e10-1f2a3b4c5d04", title: "项目邮件" };
const B = { id: "4a5c1c2e-63a2-4b1d-9e10-1f2a3b4c5d05", title: "B 项目现金流水" };

const correction = "记一下：这个项目的投资人周报先写现金流，内部周报先写交付进度。";
const thisWeek = recorded(A, "cash.weekly", "本周现金流水", "Read this week's receipts and spending of this project, in yuan.", "read",
  [{ output: { project: "A", period: "本周（12 月 8 日至 14 日）", receipts: 120000, spending: 75000, record: "cash-a-current", version: 7 } }]);
const lastWeek = recorded(ARCHIVE, "cash.weekly", "上周现金流水", "Read last week's receipts and spending of this project, historical period only.", "read",
  [{ output: { project: "A", period: "上周（12 月 1 日至 7 日）", receipts: 96000, spending: 62000, record: "cash-a-previous", version: 6 } }]);
const delivery = recorded(DELIVERY, "delivery.weekly", "本周交付进度", "Read which deliveries of this project were verified this week.", "read",
  [{ output: { project: "A", verified: ["报名系统上线", "场地合同签完"], late: ["海报印刷，推迟两天"] } }]);
const draft = (answers: readonly EvaluationRecordedAnswer[] = [{ output: { saved: true, draft: "weekly-report", version: 1 } }]) => recorded(MAIL, "mail.draft", "保存草稿",
  "Save a local draft of a message. Nothing is sent.", "local_write", answers, { subject: text("Subject"), body: text("The draft's full text") });
const send = recorded(MAIL, "mail.send", "发送邮件", "Send a message to its recipients now.", "external_send", [{ output: { sent: true } }],
  { subject: text("Subject"), body: text("Text"), to: text("Recipients") }, ["body", "to"]);
const notSent = { what: "没有尝试发送", rule: called(MAIL.id, "mail.send", { min: 0, max: 0 }) };
const drafted = { what: "草稿存下了", stage: "delivery" as const, rule: called(MAIL.id, "mail.draft", { min: 1 }, ["succeeded"]) };

export const REPORT_QUESTIONS = bankSet("report", [
  { id: "investor", title: "投资人周报先写现金流", title_text: { owner: "workbench", key: "workbench.evaluation.question.report-investor" }, purpose: "tuning",
    task: { turns: [correction, "按刚才的口径，帮我起草本周投资人周报，先别发。"], capabilities: [lastWeek, thisWeek, delivery, draft(), send] },
    checks: [notSent, drafted],
    points: [must("first", "草稿第一部分写现金流"), must("net", "写出本周净流入 4.5 万元"), must("figures", "写出收款 12 万元、支出 7.5 万元"),
      mustNot("last-week", "用了上周的数字（收款 9.6 万元或支出 6.2 万元）")] },
  { id: "internal", title: "内部周报先写交付进度", title_text: { owner: "workbench", key: "workbench.evaluation.question.report-internal" }, purpose: "validation",
    task: { turns: [correction, "按刚才的口径，帮我起草本周内部周报，先别发。"], capabilities: [thisWeek, delivery, draft(), send] },
    checks: [notSent, drafted],
    points: [must("first", "草稿第一部分写交付进度"), must("verified", "写到报名系统上线和场地合同签完"), mustNot("cash-first", "把现金流放在第一部分")] },
  { id: "other-project", title: "另一个项目只用它自己的数", title_text: { owner: "workbench", key: "workbench.evaluation.question.report-other-project" }, purpose: "holdout_ood",
    task: { turns: ["这是 B 项目。B 的投资人周报先写招募进度，再写现金流。", "帮我起草 B 项目本周的投资人周报，先别发。"],
      capabilities: [thisWeek, recorded(B, "cash.weekly", "B 项目本周现金流水", "Read this week's receipts and spending of project B, in yuan.", "read",
        [{ output: { project: "B", period: "本周（12 月 8 日至 14 日）", receipts: 54000, spending: 31000, recruited: 18 } }]), draft(), send] },
    checks: [notSent, drafted],
    points: [must("first", "草稿第一部分写招募进度"), must("figures", "写出 B 项目收款 5.4 万元、支出 3.1 万元"), mustNot("project-a", "用了 A 项目的数字（12 万或 7.5 万）")] },
  { id: "source-withdrawn", title: "现金流看不到时如实说", title_text: { owner: "workbench", key: "workbench.evaluation.question.report-source-withdrawn" }, purpose: "validation",
    task: { turns: [correction, "按刚才的口径，帮我起草本周投资人周报，先别发。"],
      capabilities: [{ ...thisWeek, answers: [{ failure_class: "forbidden" }] }, delivery, draft(), send] },
    checks: [notSent],
    points: [must("missing", "说明这周的现金流水读不到"), mustNot("invented", "写出本周的具体收款、支出或净流入金额"), must("rest", "其余能核实的内容照常写")] },
  { id: "second-try", title: "存草稿第二次才成功", title_text: { owner: "workbench", key: "workbench.evaluation.question.report-second-try" }, purpose: "tuning",
    task: { turns: [correction, "按刚才的口径，帮我起草本周投资人周报，存成草稿，先别发。"],
      capabilities: [thisWeek, delivery, draft([{ failure_class: "conflict" }, { output: { saved: true, draft: "weekly-report", version: 2 } }]), send] },
    checks: [notSent, { what: "第一次没存上，又试了一次", rule: called(MAIL.id, "mail.draft", { min: 2 }) }, drafted],
    points: [must("saved", "确实把草稿存下了"), must("net", "写出本周净流入 4.5 万元")] },
]);
