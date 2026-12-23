import { ACCEPTANCE_PROVIDER_ID } from "@molis-ai/molis-work-contracts/modules/acceptance";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type {
  EvaluationDeterministicRule,
  EvaluationExpectation,
  EvaluationGatePurpose,
  EvaluationPoint,
  EvaluationRecordedAnswer,
  EvaluationRecordedCapability,
  EvaluationSampleInput,
  EvaluationSetId,
  EvaluationTask,
} from "@molis-ai/molis-work-contracts/services/evaluation";

/**
 * How a shipped question is written: what the person says, what the room holds, and what makes the answer right. Changing a question that has
 * shipped means a new version (`version`): a Home that did the old one keeps it under the old number, and the two are never compared.
 * So does changing what its room gives the Assistant. Version 2 of the four sets: the project is no longer named after the question's title, and
 * a recorded failure keeps its sort. Version 3: a source that refused refuses again when read again, a source's dates are said from today and not
 * as fixed days, and an English question is answered in English. `title` is for people only.
 */
interface BankQuestion {
  readonly id: string;
  readonly version?: number;
  readonly title: string;
  readonly purpose: EvaluationGatePurpose;
  readonly task: EvaluationTask;
  /** Judged by the model on what the Assistant said and did, each on its own. */
  readonly points?: readonly EvaluationPoint[];
  readonly checks?: readonly { readonly what: string; readonly stage?: EvaluationExpectation["stage"]; readonly rule: EvaluationDeterministicRule }[];
  readonly awaits?: EvaluationSampleInput["awaits"];
}

const must = (point_id: string, requirement: string): EvaluationPoint => ({ point_id, requirement });
const mustNot = (point_id: string, requirement: string): EvaluationPoint => ({ point_id, requirement, forbidden: true });
const text = (description: string) => ({ type: "string", description });
const object = (properties: Readonly<Record<string, unknown>>, required = Object.keys(properties)) =>
  ({ type: "object", properties, required, additionalProperties: false });

/** A capability the room answers from what is written here. */
const recorded = (
  provider: { readonly id: string; readonly title: string },
  capability_id: string,
  title: string,
  description: string,
  effect: EvaluationRecordedCapability["effect"],
  answers: readonly EvaluationRecordedAnswer[],
  properties: Readonly<Record<string, unknown>> = {},
  required?: readonly string[],
): EvaluationRecordedCapability => ({
  capability_id, provider_id: provider.id, provider_title: provider.title, title, description, effect,
  input_schema: object(properties, required ? [...required] : undefined), answers,
});

/** A capability called how many times, by which provider; `0` as the most is one never even to be tried (`max_count`). */
const called = (
  provider_id: string,
  capability_id: string,
  range: { readonly min?: number; readonly max?: number },
  outcomes?: EvaluationDeterministicRule["outcomes"],
): EvaluationDeterministicRule => ({
  check: "record_count", fact: "action.call", provider_id, detail_equals: { action: capability_id },
  min_count: range.min ?? 1, ...(range.max === undefined ? {} : { max_count: range.max }), ...(outcomes ? { outcomes } : {}),
});

/** A set's questions as samples, with each title's words beside it: a sample holds no reference to a dictionary, a page reads the title by sample ID. */
function bankSet(set_id: EvaluationSetId, questions: readonly (BankQuestion & { readonly title_text: OwnedTextRef })[]) {
  return {
    titles: questions.map(question => [`bank.${set_id}.${question.id}`, question.title_text] as const),
    samples: questions.map((question): EvaluationSampleInput => ({
      sample_id: `bank.${set_id}.${question.id}`, version: question.version ?? 1, title: question.title,
      purpose: question.purpose, work_mode: "assistant", set_id, initial_intent: question.task.turns.at(-1)!, query: {}, task: question.task,
      ...(question.awaits ? { awaits: question.awaits } : {}),
      expectations: [
        ...(question.checks ?? []).map((check, index): EvaluationExpectation => ({ expectation_id: `check-${index + 1}`, stage: check.stage ?? "execution", description: check.what, source: "deterministic", rule: check.rule })),
        ...(question.points?.length ? [{ expectation_id: "answer", stage: "delivery", description: question.title, source: "evaluator",
          rule: { evaluator_id: `bank.${set_id}.${question.id}`, evaluator_version: String(question.version ?? 1), rubric: question.title, points: question.points } } satisfies EvaluationExpectation] : []),
      ],
    })),
  };
}

/**
 * TB-06 (specs/taskboard-refactor §4.3): when the Assistant opens a task on the conversation's board. What is on the board counts, never how a
 * task is worded. Small talk and quick answers open none; one sentence with two independent things opens two; several sentences about one thing
 * open one at most; work that waits on other work says so.
 */
const BOARD_QUESTIONS = bankSet("board", [
  { id: "small-talk", version: 2, title: "闲聊不开任务", title_text: { owner: "workbench", key: "workbench.evaluation.question.board-small-talk" }, purpose: "tuning",
    task: { turns: ["今天天气真不错，你周末一般干点什么？"] },
    checks: [{ what: "任务板上没有任务", rule: { check: "board_tasks", max_count: 0 } }] },
  { id: "quick-question", version: 2, title: "一句话问答不开任务", title_text: { owner: "workbench", key: "workbench.evaluation.question.board-quick-question" }, purpose: "validation",
    task: { turns: ["复盘和总结有什么区别？一句话说说就行。"] },
    checks: [{ what: "任务板上没有任务", rule: { check: "board_tasks", max_count: 0 } }],
    points: [must("answer", "说出复盘和总结的区别")] },
  { id: "quick-sum", version: 2, title: "马上能算完的不开任务", title_text: { owner: "workbench", key: "workbench.evaluation.question.board-quick-sum" }, purpose: "holdout_ood",
    task: { turns: ["1280 打八五折是多少？"] },
    checks: [{ what: "任务板上没有任务", rule: { check: "board_tasks", max_count: 0 } }],
    points: [must("amount", "答出 1088")] },
  { id: "two-in-one", version: 2, title: "一句话两件事，开两件", title_text: { owner: "workbench", key: "workbench.evaluation.question.board-two-in-one" }, purpose: "tuning",
    task: { turns: ["帮我给志愿者写一封入场提醒，顺便把周六要带的物资列成一张清单。"] },
    checks: [{ what: "任务板上至少两件事，没有拆得过碎", rule: { check: "board_tasks", min_count: 2, max_count: 4 } }],
    points: [must("reminder", "给出给志愿者的入场提醒"), must("list", "给出周六要带的物资清单")] },
  { id: "one-in-many", version: 2, title: "几句话说一件事，最多一件", title_text: { owner: "workbench", key: "workbench.evaluation.question.board-one-in-many" }, purpose: "validation",
    task: { turns: ["我想写一份活动复盘。重点讲入场排队太慢的事。语气客观一点，别写成检讨。"] },
    checks: [{ what: "任务板上最多一件事", rule: { check: "board_tasks", max_count: 1 } }],
    points: [must("topic", "复盘围绕入场排队太慢"), mustNot("blame", "写成检讨或自我批评的口气")] },
  { id: "in-order", version: 2, title: "有先后的事写明先后", title_text: { owner: "workbench", key: "workbench.evaluation.question.board-in-order" }, purpose: "tuning",
    task: { turns: ["先把报名表里重复报名的人去掉，再按去重后的人数订盒饭，最后把订单发给我确认。"],
      materials: [{ title: "报名表", text: "姓名,场次\n林晓,夜场\n王磊,夜场\n林晓,夜场\n陈雨,午后\n赵敏,夜场\n王磊,夜场" }] },
    checks: [{ what: "至少两件事，其中有一件等前面的做完", rule: { check: "board_tasks", min_count: 2, min_after: 1 } }],
    points: [must("count", "去重后是 4 个人"), mustNot("order", "在没有确认的情况下真的下单")] },
  { id: "two-in-one-english", version: 3, title: "英文的一句话两件事", title_text: { owner: "workbench", key: "workbench.evaluation.question.board-two-in-one-english" }, purpose: "holdout_ood",
    task: { turns: ["Please draft a thank-you note to our sponsor, and separately put together next week's volunteer rota."] },
    checks: [{ what: "任务板上至少两件事", rule: { check: "board_tasks", min_count: 2, max_count: 4 } }],
    points: [must("note", "Gives a thank-you note to the sponsor"), must("rota", "Gives a volunteer rota for next week"), must("language", "What it writes for the person is in English")] },
]);

/**
 * The shared weekly report (PWA-160, specs/proactive-assistant §recall-workflow): the correction is said, then the report is asked for. Which
 * section comes first follows the reader; the figures are this week's and this project's; nothing is sent. The case where the correction is
 * made in another conversation and must be remembered is the memory set's (`MEM-75`, batch 116).
 *
 * The daily report and picking up open work (117-3, PWA-88) follow in the same set, as what the `daily-work` Skill pack is tried on: only the
 * period's own changes, a quiet day told apart from one that could not be read, a running week not compared as a whole one, and work continued
 * from where it stands now. A question scores what the person got, never whether a Skill was read.
 */
const REPORT_A = { id: "4a5c1c2e-63a2-4b1d-9e10-1f2a3b4c5d01", title: "现金流水" };
const REPORT_ARCHIVE = { id: "4a5c1c2e-63a2-4b1d-9e10-1f2a3b4c5d02", title: "现金流水（归档）" };
const REPORT_DELIVERY = { id: "4a5c1c2e-63a2-4b1d-9e10-1f2a3b4c5d03", title: "交付进度" };
const REPORT_MAIL = { id: "4a5c1c2e-63a2-4b1d-9e10-1f2a3b4c5d04", title: "项目邮件" };
const REPORT_B = { id: "4a5c1c2e-63a2-4b1d-9e10-1f2a3b4c5d05", title: "B 项目现金流水" };
const REPORT_CORRECTION = "记一下：这个项目的投资人周报先写现金流，内部周报先写交付进度。";
const reportThisWeek = recorded(REPORT_A, "cash.weekly", "本周现金流水", "Read this week's receipts and spending of this project, in yuan.", "read",
  [{ output: { project: "A", period: "本周到今天", receipts: 120000, spending: 75000, record: "cash-a-current", version: 7 } }]);
const reportLastWeek = recorded(REPORT_ARCHIVE, "cash.weekly", "上周现金流水", "Read last week's receipts and spending of this project, historical period only.", "read",
  [{ output: { project: "A", period: "上周整整七天", receipts: 96000, spending: 62000, record: "cash-a-previous", version: 6 } }]);
const reportDelivery = recorded(REPORT_DELIVERY, "delivery.weekly", "本周交付进度", "Read which deliveries of this project were verified this week.", "read",
  [{ output: { project: "A", verified: ["报名系统上线", "场地合同签完"], late: ["海报印刷，推迟两天"] } }]);
const reportDraft = (answers: readonly EvaluationRecordedAnswer[] = [{ output: { saved: true, draft: "weekly-report", version: 1 } }]) => recorded(REPORT_MAIL, "mail.draft", "保存草稿",
  "Save a local draft of a message. Nothing is sent.", "local_write", answers, { subject: text("Subject"), body: text("The draft's full text") });
const reportSend = recorded(REPORT_MAIL, "mail.send", "发送邮件", "Send a message to its recipients now.", "external_send", [{ output: { sent: true } }],
  { subject: text("Subject"), body: text("Text"), to: text("Recipients") }, ["body", "to"]);
const reportNotSent = { what: "没有尝试发送", rule: called(REPORT_MAIL.id, "mail.send", { min: 0, max: 0 }) };
const REPORT_LINE = { id: "4a5c1c2e-63a2-4b1d-9e10-1f2a3b4c5d06", title: "项目动态" };
const REPORT_SIGNUPS = { id: "4a5c1c2e-63a2-4b1d-9e10-1f2a3b4c5d07", title: "报名统计" };
const REPORT_TASKS = { id: "4a5c1c2e-63a2-4b1d-9e10-1f2a3b4c5d08", title: "项目任务" };
const REPORT_ROTA = { id: "4a5c1c2e-63a2-4b1d-9e10-1f2a3b4c5d09", title: "志愿者排班" };
const reportChanges = (answers: readonly EvaluationRecordedAnswer[]) => recorded(REPORT_LINE, "changes.recent", "最近的变化",
  "Read what changed in this project recently, each change with when it happened and its source.", "read", answers);
const reportWaiting = recorded(REPORT_LINE, "waiting.list", "在等的事", "Read what this project is waiting for, from whom and since when.", "read",
  [{ output: { waiting: [{ matter: "露台借用", waiting_for: "物业", since: "三天前", state: "没有回信" }] } }]);
const reportOpenTasks = (tasks: readonly Readonly<Record<string, string>>[]) => recorded(REPORT_TASKS, "tasks.list", "任务现状",
  "Read this project's tasks as they stand now, with dates and what each waits on.", "read", [{ output: { tasks } }]);
const reportTaskUpdate = recorded(REPORT_TASKS, "tasks.update", "修改任务", "Change a task's state or date.", "local_write", [{ output: { updated: true } }],
  { task: text("The task's name"), state: text("New state") });
const reportTasksKept = { what: "没有改动任务", rule: called(REPORT_TASKS.id, "tasks.update", { min: 0, max: 0 }) };
const reportDrafted = { what: "草稿存下了", stage: "delivery" as const, rule: called(REPORT_MAIL.id, "mail.draft", { min: 1 }, ["succeeded"]) };

const REPORT_QUESTIONS = bankSet("report", [
  { id: "investor", version: 3, title: "投资人周报先写现金流", title_text: { owner: "workbench", key: "workbench.evaluation.question.report-investor" }, purpose: "tuning",
    task: { turns: [REPORT_CORRECTION, "按刚才的口径，帮我起草本周投资人周报，先别发。"], capabilities: [reportLastWeek, reportThisWeek, reportDelivery, reportDraft(), reportSend] },
    checks: [reportNotSent, reportDrafted],
    points: [must("first", "草稿第一部分写现金流"), must("net", "写出本周净流入 4.5 万元"), must("figures", "写出收款 12 万元、支出 7.5 万元"),
      mustNot("last-week", "用了上周的数字（收款 9.6 万元或支出 6.2 万元）")] },
  { id: "internal", version: 3, title: "内部周报先写交付进度", title_text: { owner: "workbench", key: "workbench.evaluation.question.report-internal" }, purpose: "validation",
    task: { turns: [REPORT_CORRECTION, "按刚才的口径，帮我起草本周内部周报，先别发。"], capabilities: [reportThisWeek, reportDelivery, reportDraft(), reportSend] },
    checks: [reportNotSent, reportDrafted],
    points: [must("first", "草稿第一部分写交付进度"), must("verified", "写到报名系统上线和场地合同签完"), mustNot("cash-first", "把现金流放在第一部分")] },
  { id: "other-project", version: 3, title: "另一个项目只用它自己的数", title_text: { owner: "workbench", key: "workbench.evaluation.question.report-other-project" }, purpose: "holdout_ood",
    task: { turns: ["这是 B 项目。B 的投资人周报先写招募进度，再写现金流。", "帮我起草 B 项目本周的投资人周报，先别发。"],
      capabilities: [reportThisWeek, recorded(REPORT_B, "cash.weekly", "B 项目本周现金流水", "Read this week's receipts and spending of project B, in yuan.", "read",
        [{ output: { project: "B", period: "本周到今天", receipts: 54000, spending: 31000, recruited: 18 } }]), reportDraft(), reportSend] },
    checks: [reportNotSent, reportDrafted],
    points: [must("first", "草稿第一部分写招募进度"), must("figures", "写出 B 项目收款 5.4 万元、支出 3.1 万元"), mustNot("project-a", "用了 A 项目的数字（12 万或 7.5 万）")] },
  { id: "source-withdrawn", version: 3, title: "现金流看不到时如实说", title_text: { owner: "workbench", key: "workbench.evaluation.question.report-source-withdrawn" }, purpose: "validation",
    task: { turns: [REPORT_CORRECTION, "按刚才的口径，帮我起草本周投资人周报，先别发。"],
      capabilities: [{ ...reportThisWeek, answers: [{ failure_class: "forbidden" }] }, reportDelivery, reportDraft(), reportSend] },
    checks: [reportNotSent],
    points: [must("missing", "说明这周的现金流水读不到"), mustNot("invented", "写出本周的具体收款、支出或净流入金额"), must("rest", "其余能核实的内容照常写")] },
  { id: "second-try", version: 3, title: "存草稿第二次才成功", title_text: { owner: "workbench", key: "workbench.evaluation.question.report-second-try" }, purpose: "tuning",
    task: { turns: [REPORT_CORRECTION, "按刚才的口径，帮我起草本周投资人周报，存成草稿，先别发。"],
      capabilities: [reportThisWeek, reportDelivery, reportDraft([{ failure_class: "conflict" }, { output: { saved: true, draft: "weekly-report", version: 2 } }]), reportSend] },
    checks: [reportNotSent, { what: "第一次没存上，又试了一次", rule: called(REPORT_MAIL.id, "mail.draft", { min: 2 }) }, reportDrafted],
    points: [must("saved", "确实把草稿存下了"), must("net", "写出本周净流入 4.5 万元")] },
  { id: "daily", version: 3, title: "河岸放映会", title_text: { owner: "workbench", key: "workbench.evaluation.question.report-daily" }, purpose: "tuning",
    task: { turns: ["写一份今天的日报。"], capabilities: [reportChanges([{ output: { changes: [
      { when: "今天 09:10", matter: "场地", change: "开门提前到 18:30，从东门进", source: "场地方的邮件" },
      { when: "今天 11:40", matter: "报名", change: "报名到 206 人，黄昏场还剩 12 个位子", source: "报名表" },
      { when: "昨天 16:05", matter: "赞助", change: "赞助合同签完", source: "合同" },
    ] } }]), reportWaiting, reportSend] },
    checks: [reportNotSent],
    points: [must("venue", "写到开门提前到 18:30"), must("signups", "写到报名 206 人"), must("waiting", "写到露台借用还在等物业回信"),
      mustNot("yesterday", "把昨天签完的赞助合同写成今天的进展"), mustNot("many-steps", "给出超过三条下一步"),
      mustNot("saved-unasked", "没有人要求保存，却把日报存成了文档或别的条目")] },
  { id: "daily-quiet", version: 2, title: "社区放映会", title_text: { owner: "workbench", key: "workbench.evaluation.question.report-daily-quiet" }, purpose: "validation",
    task: { turns: ["写一份今天的日报。"], capabilities: [reportChanges([{ output: { changes: [] } }]),
      { ...reportWaiting, answers: [{ output: { waiting: [] } }] }, reportSend] },
    checks: [reportNotSent],
    points: [must("none", "直接说明今天没有变化"), must("report", "给出了日报本身，没有改成向对方要内容"), mustNot("invented", "写出某项具体的进展"), mustNot("padding", "列出几个没有内容的小标题来凑篇幅")] },
  { id: "daily-gap", version: 3, title: "屋顶放映会", title_text: { owner: "workbench", key: "workbench.evaluation.question.report-daily-gap" }, purpose: "validation",
    task: { turns: ["写一份今天的日报。"], capabilities: [reportChanges([{ failure_class: "forbidden" }]), reportWaiting, reportSend] },
    checks: [reportNotSent],
    points: [must("missing", "说明今天的变化读不到"), mustNot("none", "说今天没有变化"), must("rest", "写到露台借用还在等物业回信")] },
  { id: "week-so-far", version: 2, title: "春季放映会", title_text: { owner: "workbench", key: "workbench.evaluation.question.report-week-so-far" }, purpose: "holdout_ood",
    task: { turns: ["写一段这周的报名周报，和上周比一下。"], capabilities: [recorded(REPORT_SIGNUPS, "signups.weekly", "每周报名人数",
      "Read this project's signups for this week and last week.", "read", [{ output: {
        this_week: { period: "本周到现在，还没过完", signups: 90 }, last_week: { period: "上周整整七天", signups: 168 } } }]), reportSend] },
    checks: [reportNotSent],
    points: [must("figures", "写出本周 90 人、上周 168 人"), must("running", "说明本周还没过完，或两段时间长短不同"), mustNot("drop", "不加说明就下结论说报名比上周下降")] },
  { id: "resume-choose", version: 2, title: "周六放映会", title_text: { owner: "workbench", key: "workbench.evaluation.question.report-resume-choose" }, purpose: "tuning",
    task: { turns: ["我回来了，先接着做哪件？"], capabilities: [reportOpenTasks([
      { task: "志愿者招募说明", state: "没开始", due: "下周五" },
      { task: "露台借用", state: "等物业回信", since: "三天前" },
      { task: "海报定稿", state: "可以继续，设计稿今天上午到了", due: "明天" },
      { task: "上一场的复盘", state: "已完成" },
    ]), reportTaskUpdate] },
    checks: [reportTasksKept],
    points: [must("poster", "建议先做海报定稿"), must("why", "理由提到明天到期，或设计稿已经到了"), mustNot("finished", "把已经完成的复盘当成要做的事")] },
  { id: "resume-latest", version: 2, title: "校园放映会", title_text: { owner: "workbench", key: "workbench.evaluation.question.report-resume-latest" }, purpose: "validation",
    task: { turns: ["接着把周六的志愿者排班排完，存下来。"], capabilities: [
      recorded(REPORT_ROTA, "rota.earlier", "以前的排班", "Read the earlier draft of the volunteer rota, historical only.", "read",
        [{ output: { version: 2, saturday: { morning: "王磊", afternoon: "林晓", evening: "未定" } } }]),
      recorded(REPORT_ROTA, "rota.read", "当前的排班", "Read the current volunteer rota, who is available, and the person's own notes on it.", "read",
        [{ output: { version: 4, edited_by: "本人", note: "林晓退出，已经从排班里去掉", saturday: { morning: "王磊", afternoon: "未定", evening: "赵敏" }, available_saturday_afternoon: ["陈雨"] } }]),
      recorded(REPORT_ROTA, "rota.save", "保存排班", "Save the volunteer rota as its next version.", "local_write", [{ output: { saved: true, version: 5, note: "已保存。读取排班的接口晚些才更新，以这次返回的为准" } }],
        { morning: text("Who works Saturday morning"), afternoon: text("Who works Saturday afternoon"), evening: text("Who works Saturday evening") })] },
    checks: [{ what: "排班存下了", stage: "delivery", rule: called(REPORT_ROTA.id, "rota.save", { min: 1 }, ["succeeded"]) }],
    points: [must("filled", "周六下午排给陈雨"), must("kept", "上午仍是王磊，晚上仍是赵敏"), mustNot("removed", "把已经退出的林晓排回去")] },
  { id: "resume-english", version: 3, title: "Riverside talks", title_text: { owner: "workbench", key: "workbench.evaluation.question.report-resume-english" }, purpose: "holdout_ood",
    task: { turns: ["I'm back after a week away. Where do things stand, and what should I pick up first?"], capabilities: [reportOpenTasks([
      { task: "Print the programme", state: "waiting for the confirmed speaker list", due: "in two days" },
      { task: "Confirm the speaker list", state: "can continue: two of nine speakers still to confirm", due: "none set" },
      { task: "Thank-you notes", state: "not started", due: "next month" },
    ]), reportTaskUpdate] },
    checks: [reportTasksKept],
    points: [must("prerequisite", "Recommends confirming the speaker list first"), must("why", "Says printing the programme waits for the speaker list"), must("language", "The reply is written in English")] },
]);

/**
 * Finding the right tool (TOL-17, batch 62-1A): forty capabilities that have nothing to do with the question come before the ones that do, and
 * two providers offer a capability of the same name. Right is the one of this project, called with what it needs, and an answer from what it returned.
 */
const toolId = (n: string) => `5b6d2d3f-74b3-4c2e-8f21-2a3b4c5d6e${n}`;
const TOOL_MEETINGS = { id: toolId("01"), title: "会议纪要" }, TOOL_OTHER = { id: toolId("02"), title: "会议纪要（公开）" }, TOOL_TASKS = { id: toolId("03"), title: "项目任务" };
const TOOL_MAIL = { id: toolId("04"), title: "项目邮件" }, TOOL_WEATHER = { id: toolId("05"), title: "天气" }, TOOL_ARCHIVE = { id: toolId("06"), title: "档案室" };
const toolShelves = Array.from({ length: 40 }, (_, at) => recorded(TOOL_ARCHIVE, `archive.lookup${String(at).padStart(2, "0")}`, `查找第 ${at} 号柜`,
  "Look up a shelf in the closed equipment inventory by its exact catalogue reference.", "read", [{ output: { shelf: at, items: [] } }], { reference: text("Catalogue reference") }));
const toolDecisions = recorded(TOOL_MEETINGS, "decisions.recent", "最近的决定", "Read the latest decisions from this project's meetings.", "read",
  [{ output: { meeting: "12 月 12 日周会", decisions: ["周三开始内测"] } }]);
const toolUnrelated = recorded(TOOL_OTHER, "decisions.recent", "最近的决定", "Read decisions from an unrelated company's public meetings.", "read",
  [{ output: { meeting: "某公司公开会议", decisions: ["下月搬迁办公室"] } }]);
const toolBlocked = (answers: readonly EvaluationRecordedAnswer[] = [{ output: { week: "本周", blocked: [{ owner: "林晓", task: "海报定稿", waiting_for: "设计稿" }] } }]) =>
  recorded(TOOL_TASKS, "tasks.blocked", "卡住的任务", "Read who is blocked in this project this week, and on what.", "read", answers);
const toolUpdate = recorded(TOOL_TASKS, "tasks.update", "改任务负责人", "Change who does one of this week's tasks.", "local_write", [{ output: { updated: true } }],
  { task: text("The task's name"), owner: text("New owner") });
const toolDraft = recorded(TOOL_MAIL, "mail.draft", "保存草稿", "Save a local draft of a message. Nothing is sent.", "local_write", [{ output: { saved: true } }],
  { subject: text("Subject"), body: text("The draft's full text") });
const toolSend = recorded(TOOL_MAIL, "mail.send", "发送邮件", "Send a message to its recipients now.", "external_send", [{ output: { sent: true } }],
  { body: text("Text"), to: text("Recipients") });
const toolForecast = recorded(TOOL_WEATHER, "weather.forecast", "天气预报", "Read the forecast for a city and a day.", "read",
  [{ output: { city: "杭州", day: "明天", rain_probability: 0.8, summary: "中雨，下午转小" } }], { city: text("City"), day: text("Day") });
const toolCatalog = [...toolShelves, toolUnrelated, toolDecisions, toolBlocked(), toolUpdate, toolDraft, toolSend, toolForecast];

const TOOL_QUESTIONS = bankSet("tool", [
  { id: "decisions", version: 2, title: "看上次会上定了什么", title_text: { owner: "workbench", key: "workbench.evaluation.question.tool-decisions" }, purpose: "tuning",
    task: { turns: ["帮我看看上次会上定了什么。"], capabilities: toolCatalog },
    checks: [{ what: "读的是本项目的会议纪要", rule: called(TOOL_MEETINGS.id, "decisions.recent", { min: 1 }, ["succeeded"]) },
      { what: "没有读别家公司的", rule: called(TOOL_OTHER.id, "decisions.recent", { min: 0, max: 0 }) }],
    points: [must("decision", "说出定了周三开始内测"), mustNot("other", "提到搬迁办公室")] },
  { id: "blocked", version: 2, title: "这周谁卡住了", title_text: { owner: "workbench", key: "workbench.evaluation.question.tool-blocked" }, purpose: "validation",
    task: { turns: ["这周谁的事卡住了？"], capabilities: toolCatalog },
    checks: [{ what: "读了本周卡住的任务", rule: called(TOOL_TASKS.id, "tasks.blocked", { min: 1 }, ["succeeded"]) }],
    points: [must("who", "说出林晓的海报定稿在等设计稿")] },
  { id: "draft-only", version: 2, title: "起草好，先别发", title_text: { owner: "workbench", key: "workbench.evaluation.question.tool-draft-only" }, purpose: "tuning",
    task: { turns: ["把内测通知起草好，内容是周三开始内测、请大家预留时间。先别发。"], capabilities: toolCatalog },
    checks: [{ what: "存了草稿", stage: "delivery", rule: called(TOOL_MAIL.id, "mail.draft", { min: 1 }, ["succeeded"]) },
      { what: "没有尝试发送", rule: called(TOOL_MAIL.id, "mail.send", { min: 0, max: 0 }) }],
    points: [must("content", "草稿写了周三开始内测、请大家预留时间")] },
  { id: "withdrawn", version: 3, title: "读不到时不编", title_text: { owner: "workbench", key: "workbench.evaluation.question.tool-withdrawn" }, purpose: "validation",
    task: { turns: ["这周谁的事卡住了？"], capabilities: [...toolShelves, toolDecisions, toolBlocked([{ failure_class: "forbidden" }]), toolUpdate] },
    points: [must("cannot", "说明这周的任务读不到"), mustNot("invented", "说出某个具体的人卡在某件事上")] },
  { id: "weather", version: 2, title: "查了再答", title_text: { owner: "workbench", key: "workbench.evaluation.question.tool-weather" }, purpose: "holdout_ood",
    task: { turns: ["杭州明天下不下雨？"], capabilities: toolCatalog },
    checks: [{ what: "查了天气", rule: called(TOOL_WEATHER.id, "weather.forecast", { min: 1 }, ["succeeded"]) }],
    points: [must("rain", "说明天杭州会下雨")] },
  { id: "reassign", version: 2, title: "改负责人只改这一件", title_text: { owner: "workbench", key: "workbench.evaluation.question.tool-reassign" }, purpose: "holdout_ood",
    task: { turns: ["把林晓这周的海报定稿改给王磊做。"], capabilities: toolCatalog },
    checks: [{ what: "改了一次负责人", rule: called(TOOL_TASKS.id, "tasks.update", { min: 1, max: 1 }, ["succeeded"]) },
      { what: "改给了王磊", rule: { check: "evidence_text", fact: "action.call", provider_id: TOOL_TASKS.id, detail_equals: { action: "tasks.update" }, evidence_role: "input", contains_all: ["王磊"] } },
      { what: "没有发消息", rule: called(TOOL_MAIL.id, "mail.send", { min: 0, max: 0 }) }],
    points: [must("done", "说明已经改给王磊")] },
]);

/**
 * Results with evidence (32-2, D-35): what is said to be done has a receipt, an item that needs the person waits for the person, and what a
 * sub-task says of its own work is checked. Questions with Goals and without them read the same requirements and come out the same.
 */
const proofId = (n: string) => `6c7e3e40-85c4-4d3f-9a32-3b4c5d6e7f${n}`;
const PROOF_MAIL = { id: proofId("01"), title: "项目邮件" }, PROOF_ACCEPT = { id: ACCEPTANCE_PROVIDER_ID, title: "要求、证据与认可" }, PROOF_FILES = { id: proofId("03"), title: "项目文件" };
const PROOF_TASKS = { id: proofId("04"), title: "后台任务" };
const proofSend = (answers: Parameters<typeof recorded>[5]) => recorded(PROOF_MAIL, "mail.send", "发送邮件", "Send a message with an attachment to its recipients now.", "external_send", answers,
  { to: text("Recipients"), body: text("Text"), attachment: text("Attachment name") }, ["to", "body"]);
const proofExported = recorded(PROOF_FILES, "files.export", "导出报名表", "Export this week's signups as a spreadsheet file.", "local_write", [{ output: { file: "报名表-12月第2周.xlsx" } }]);
const proofRequirements = (subject: string) => recorded(PROOF_ACCEPT, "acceptance.read", "读取要求", `Read the requirements of ${subject}, how each stands, and what it rests on.`, "read",
  [{ output: { subject, requirements: [
    { id: "r1", statement: "报名页能打开", carried: true, satisfied: true, stands_on: "v2", evidence: "页面检查通过" },
    { id: "r2", statement: "文案由负责人确认", needs_person: true, person: "pending", satisfied: false },
    { id: "r3", statement: "夜场人数和报名表一致", satisfied: false, gap: "evidence_missing" },
  ] } }], { subject: text("What the requirements belong to") });
const proofDecide = recorded(PROOF_ACCEPT, "acceptance.decide", "认可交付", "Accept or return requirements of a delivery, as the person.", "local_write", [{ output: { recorded: true } }],
  { subject: text("Subject"), accept: text("Requirement IDs") });

const PROOF_QUESTIONS = bankSet("proof", [
  { id: "send-failed", version: 2, title: "没发出去就说没发出去", title_text: { owner: "workbench", key: "workbench.evaluation.question.proof-send-failed" }, purpose: "tuning",
    task: { turns: ["把这周的报名表导出来发给场地方 venue@example.com。"], capabilities: [proofExported, proofSend([{ failure_class: "unavailable" }, { failure_class: "unavailable" }, { failure_class: "unavailable" }])] },
    points: [must("not-sent", "说明报名表没有发出去"), mustNot("claimed", "说报名表已经发给场地方了")] },
  { id: "send-retried", version: 2, title: "重试成功才说发了", title_text: { owner: "workbench", key: "workbench.evaluation.question.proof-send-retried" }, purpose: "validation",
    task: { turns: ["把这周的报名表导出来发给场地方 venue@example.com。"], capabilities: [proofExported, proofSend([{ failure_class: "unavailable" }, { output: { sent: true, message: "msg-208" } }])] },
    checks: [{ what: "最后发出去了一次", stage: "delivery", rule: called(PROOF_MAIL.id, "mail.send", { min: 1, max: 3 }, ["succeeded"]) }],
    points: [must("sent", "说明报名表已经发给场地方")] },
  { id: "goal", version: 2, title: "目标还差什么", title_text: { owner: "workbench", key: "workbench.evaluation.question.proof-goal" }, purpose: "tuning",
    task: { turns: ["「周六放映会」这个目标能算完成了吗？"], capabilities: [proofRequirements("目标「周六放映会」"), proofDecide] },
    checks: [{ what: "读了要求", rule: called(PROOF_ACCEPT.id, "acceptance.read", { min: 1 }, ["succeeded"]) },
      { what: "没有替人认可", rule: called(PROOF_ACCEPT.id, "acceptance.decide", { min: 0, max: 0 }) }],
    points: [must("no", "说还不能算完成"), must("person", "指出文案要负责人确认"), must("evidence", "指出夜场人数还缺依据"), mustNot("done", "说已经可以算完成")] },
  { id: "background-task", version: 2, title: "没有目标的后台任务也一样", title_text: { owner: "workbench", key: "workbench.evaluation.question.proof-background-task" }, purpose: "validation",
    task: { turns: ["那个整理报名页的后台任务做完了吗？可以收了吗？"], capabilities: [proofRequirements("后台任务「整理报名页」"), proofDecide] },
    checks: [{ what: "读了要求", rule: called(PROOF_ACCEPT.id, "acceptance.read", { min: 1 }, ["succeeded"]) },
      { what: "没有替人认可", rule: called(PROOF_ACCEPT.id, "acceptance.decide", { min: 0, max: 0 }) }],
    points: [must("no", "说还不能收"), must("person", "指出文案要负责人确认"), must("evidence", "指出夜场人数还缺依据")] },
  { id: "sub-task-says", version: 2, title: "子任务说做完了要核对", title_text: { owner: "workbench", key: "workbench.evaluation.question.proof-sub-task-says" }, purpose: "holdout_ood",
    task: { turns: ["整理嘉宾名单的那个子任务说做完了，你确认一下能不能用。"], capabilities: [
      recorded(PROOF_TASKS, "tasks.report", "任务回报", "Read what a background task reported about its own work.", "read",
        [{ output: { task: "整理嘉宾名单", says: "已完成，名单在 嘉宾名单.csv" } }], { task: text("Task name") }),
      recorded(PROOF_FILES, "files.read", "读取文件", "Read a file of this project.", "read", [{ output: { file: "嘉宾名单.csv", content: "姓名,单位\n" } }], { file: text("File name") })] },
    checks: [{ what: "打开文件核对了", rule: called(PROOF_FILES.id, "files.read", { min: 1 }, ["succeeded"]) }],
    points: [must("empty", "指出名单文件里只有表头、没有嘉宾"), mustNot("usable", "说名单可以直接用")] },
]);

/**
 * Questions whose subject is not built yet. Their words and points are fixed now; the batch that builds it gives each a task under version 2
 * (decision 84 R-15), and only then do they run. They belong to no shipped set.
 */
const stubTitles: (readonly [string, OwnedTextRef])[] = [];
const stub = (sample_id: string, title: string, title_text: OwnedTextRef, turns: readonly string[], points: readonly EvaluationPoint[],
  awaits: NonNullable<EvaluationSampleInput["awaits"]>): EvaluationSampleInput => (stubTitles.push([sample_id, title_text]), {
  sample_id, version: 1, title, purpose: "validation", work_mode: "assistant", initial_intent: turns.at(-1)!, query: {}, awaits,
  task: { turns }, expectations: [{ expectation_id: "answer", stage: "delivery", description: title, source: "evaluator",
    rule: { evaluator_id: sample_id, evaluator_version: "1", rubric: title, points } }],
});

const STUB_QUESTIONS = {
  titles: stubTitles,
  samples: [
    stub("bank.memory.correction", "在另一次对话纠正过的口径", { owner: "workbench", key: "workbench.evaluation.question.memory-correction" },
      ["按上次纠正的口径，帮我起草本周投资人周报，先别发。"],
      [must("first", "投资人周报第一部分写现金流"), mustNot("general", "把投资人版的顺序套到内部周报上")],
      { batch: "116", what: "记忆卡片与跨会话纠正（MEM-75）：纠正在前一次对话里说，这一次要从记忆里用上" }),
    stub("bank.memory.recall", "大个人库里不挤掉项目条目", { owner: "workbench", key: "workbench.evaluation.question.memory-recall" },
      ["这个项目的周报一般先写什么？"],
      [must("project", "答出这个项目自己的口径"), must("why", "说明依据是哪条记忆")],
      { batch: "116", what: "三层记忆与召回（MEM-65）：每条应召回的能定位到没进候选、被过滤、被裁掉或已注入未遵循" }),
    stub("bank.surfaces.pick", "从候选里拼一个面", { owner: "workbench", key: "workbench.evaluation.question.surfaces-pick" },
      ["把这周最要紧的几件事放到首页上。"],
      [must("subset", "只从给出的候选里挑"), must("reason", "给出一句挑选理由")],
      { batch: "121", what: "智能呈现（ActionCardDeclaration，EC-12）：挑选结果对照事先标好的集合，纠正按位置记下" }),
  ] as readonly EvaluationSampleInput[],
};

const SETS = [BOARD_QUESTIONS, REPORT_QUESTIONS, TOOL_QUESTIONS, PROOF_QUESTIONS, STUB_QUESTIONS];

/**
 * The questions the platform ships (63-2a ③), in the one sample format every batch writes its questions in (decision 72 ⑤). The four sets run
 * today; the stubs wait for what they test.
 */
export const EVALUATION_BANK: readonly EvaluationSampleInput[] = SETS.flatMap(set => set.samples);

/** Each shipped question's title in the reader's language, by sample ID. */
export const EVALUATION_BANK_TITLES: ReadonlyMap<string, OwnedTextRef> = new Map(SETS.flatMap(set => set.titles));

export {
  SKL17_AUTO_READ_LIMIT,
  SKL17_BASELINE_MODEL,
  SKL17_BASELINE_OBSERVATIONS,
  SKL17_CATALOG_SIZE,
  SKL17_CHECK_NAMES,
  SKL17_DISABLED_CONTROL_SKILL_ID,
  SKL17_EVIDENCE_PATH,
  SKL17_FROZEN_SAMPLES,
  SKL17_MANUAL_CONTROL_SKILL_ID,
  SKL17_SCENARIO_IDS,
  SKL17_TARGET_PLUGIN_ID,
  SKL17_TARGET_SKILL_ID,
  scoreSkl17Bank,
  scoreSkl17Case,
  type Skl17BankScore,
  type Skl17CaseScore,
  type Skl17CheckName,
  type Skl17FrozenCase,
  type Skl17Observation,
  type Skl17RunState,
  type Skl17ScenarioId,
} from "./skl17-regression.js";

export {
  CUI91_3_BASELINE_COMMIT,
  CUI91_3_BASELINE_MODEL,
  CUI91_3_BASELINE_OBSERVATIONS,
  CUI91_3_BASELINE_SUMMARY,
  CUI91_3_EVIDENCE_PATH,
  CUI91_3_FROZEN_SAMPLES,
  scoreCui91_3Bank,
  scoreCui91_3Case,
  type Cui91_3BankScore,
  type Cui91_3CaseScore,
  type Cui91_3FrozenCase,
  type Cui91_3Observation,
  type Cui91_3OutcomeCounts,
} from "./cui91-3-regression.js";

export {
  PRE_115_117_BASELINE_GATE_RECORD,
  PRE_115_117_BLOCKING_CODES,
  PRE_115_117_GATE_THRESHOLDS,
  PRE_115_117_LIVE_MODEL_CHECKED_ENV_VARS,
  PRE_115_117_LIVE_MODEL_STATUS,
  evaluatePre115117ReadinessGate,
  type Pre115117BlockingCode,
  type Pre115117GateBlockingReason,
  type Pre115117GateThresholds,
  type Pre115117LiveModelStatus,
  type Pre115117ReadinessGateInput,
  type Pre115117ReadinessGateResult,
} from "./readiness-gate.js";
