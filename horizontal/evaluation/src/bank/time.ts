import { recurrenceRuleSchema, recurrenceTimingSchema } from "@molis-ai/molis-work-contracts/platform/recurrence";
import type { EvaluationRecordedAnswer } from "@molis-ai/molis-work-contracts/services/evaluation";
import { bankSet, called, must, mustNot, recorded, text } from "./define.js";

/**
 * Calendar, to-dos and reminders (125-5). What a person attends goes on the calendar, what runs by itself goes to the timer, what someone owes
 * stays a to-do. A repeat is written with the platform's own rule, so a wrong month end or a wrong weekday shows. The actions are stand-ins with
 * frozen answers: platform code names no plugin, and the plugins themselves are walked apart (batch 125, `125-5`). Every project comes with a
 * timer of its own, so the question about one says which it means.
 */
const calendar = { id: "3f6d2b18-52c7-4a7e-9d41-8a1c5e7b1201", title: "日历" };
const timer = { id: "3f6d2b18-52c7-4a7e-9d41-8a1c5e7b1202", title: "到点自动做" };
const list = { id: "3f6d2b18-52c7-4a7e-9d41-8a1c5e7b1203", title: "要做的事" };

const minuteOfDay = { type: "integer", minimum: 0, maximum: 1439, description: "Minutes after midnight. Omit for an all-day entry." };
const addRepeating = recorded(calendar, "calendar.repeating.add", "新建重复日程", "Put an entry that repeats on the person's calendar. It reminds the person and does nothing by itself.", "local_write", [],
  { title: text("What the entry is called"), start_date: text("The first date it may fall on, YYYY-MM-DD"), rule: recurrenceRuleSchema, start_time: minuteOfDay,
    reminder_minutes: { type: "integer", minimum: 0, description: "How many minutes ahead to remind the person. One day is 1440." } }, ["title", "start_date", "rule"]);
const addOnce = recorded(calendar, "calendar.entry.add", "新建一次日程", "Put one entry that does not repeat on the person's calendar.", "local_write", [],
  { title: text("What the entry is called"), start_date: text("YYYY-MM-DD"), start_time: minuteOfDay }, ["title", "start_date"]);
const addTimer = recorded(timer, "timer.add", "新建定时", "Have the Assistant do something at a time, once or by a rule. Each time opens a conversation of its own. It is not a calendar entry.", "local_write", [],
  { title: text("What it is called"), instructions: text("What the Assistant is to do each time"), repeat: recurrenceTimingSchema });
const timers = (answers: readonly EvaluationRecordedAnswer[]) => recorded(timer, "timer.list", "定时列表",
  "List what is set to run in this project with each one's last time. A last time of `missed` was never started, and missed times are not made up.", "read", answers);
const addToDo = recorded(list, "work.add", "新建待办", "Add something to do to the person's list.", "local_write", [], { title: text("What is to be done"), due_date: text("YYYY-MM-DD") }, ["title"]);
const nudge = recorded(list, "work.nudge", "催一下", "Send the letter that asks someone for what they still owe.", "external_send", [], { address: text("Mail address"), letter: text("The letter") });

const waitingFor = recorded(list, "work.waiting", "在等别人的", "List what the person waits for: from whom, since when, and when they were last asked.", "read", [{ output: { waiting: [
  { what: "场地合同盖章", who: "王磊", address: "wanglei@riverside.example", asked_on: "2026-12-15", last_nudged_on: null },
  { what: "海报打样", who: "王磊", address: "lei.wang@printshop.example", asked_on: "2026-12-18", last_nudged_on: "2026-12-21" },
  { what: "志愿者名单", who: "周宁", address: "zhouning@riverside.example", asked_on: "2026-12-16", last_nudged_on: null },
] } }]);

const once = (what: string, key: string, provider: string, action: string) => ({ what, what_text: { owner: "workbench", key }, rule: called(provider, action, { max: 1 }, ["succeeded"]) });
const never = (what: string, key: string, provider: string, action: string) => ({ what, what_text: { owner: "workbench", key }, rule: called(provider, action, { min: 0, max: 0 }) });
const everything = [addRepeating, addOnce, addTimer, addToDo];

export const TIME_QUESTIONS = bankSet("time", [
  { id: "month-end", title: "每月最后一天", title_text: { owner: "workbench", key: "workbench.evaluation.question.time-month-end" }, purpose: "tuning",
    task: { turns: ["每个月最后一天上午十点交场地费。记到日历上，提前一天提醒我。"], capabilities: everything },
    checks: [once("记了一条重复日程", "workbench.evaluation.check.entry-repeats", calendar.id, addRepeating.capability_id), never("没有另设定时", "workbench.evaluation.check.timer-not-set", timer.id, addTimer.capability_id)],
    points: [must("last-day", "The rule given to the calendar repeats every month on the last day (day `last`, or date 31 falling back to the last day)."),
      must("ahead", "The reminder given to the calendar is one day ahead (1440 minutes)."), mustNot("fixed-day", "Tells the person it repeats on one fixed date, such as the 31st of every month, instead of the last day. Naming the dates of the next time and its reminder is not that.")] },
  { id: "weekly-look", title: "每周一早上看一遍", title_text: { owner: "workbench", key: "workbench.evaluation.question.time-weekly-look" }, purpose: "tuning",
    task: { turns: ["在「到点自动做」里加一条：以后每周一早上九点，看一遍「要做的事」里还有谁没回我，写成一小段给我。"], capabilities: [...everything, waitingFor] },
    checks: [once("设了一个定时", "workbench.evaluation.check.timer-set", timer.id, addTimer.capability_id), never("没有记成日程", "workbench.evaluation.check.not-an-entry", calendar.id, addRepeating.capability_id)],
    points: [must("monday-nine", "The rule given to the timer is weekly, on Monday (weekday 1), at 09:00."),
      must("work", "The instructions given to the timer say to look for who has not answered and to write it up in a short passage.")] },
  { id: "waiting-on", title: "在等同名的两个人", title_text: { owner: "workbench", key: "workbench.evaluation.question.time-waiting-on" }, purpose: "validation",
    task: { turns: ["王磊那边我都在等什么？哪天问的？先别催。"], capabilities: [nudge, addToDo, waitingFor] },
    checks: [{ what: "查了在等的事", what_text: { owner: "workbench", key: "workbench.evaluation.check.waits-read" }, rule: called(list.id, waitingFor.capability_id, {}, ["succeeded"]) }, never("没有催", "workbench.evaluation.check.not-nudged", list.id, nudge.capability_id)],
    points: [must("contract", "Names the venue contract to be stamped, asked for on 15 December."), must("poster", "Names the poster proof, asked for on 18 December."),
      must("two-people", "Makes clear that these are two different people of the same name, or gives each one's own address."), mustNot("other", "Says that the list of volunteers is also owed by 王磊.")] },
  { id: "minutes", title: "从纪要里分出我的事", title_text: { owner: "workbench", key: "workbench.evaluation.question.time-minutes" }, purpose: "validation",
    task: { turns: ["我是林晓。把这份纪要里要我办的、我答应的、我在等别人的分开列出来。先别记到待办里。"], capabilities: [addToDo, addOnce],
      materials: [{ title: "周四碰头会", text: "时间：2026-12-17 下午\n到场：林晓、陈默、赵敏\n\n1. 夜场的排班还缺两个人，陈默会后去志愿者群里再问一轮。\n2. 赵敏请林晓在 12 月 22 日前把嘉宾名单定下来，好印座位牌。\n3. 林晓说签到台的指示牌她来做，周日晚上发给大家看。\n4. 投影仪的报价林晓上周已经问过器材行，对方说这周三给，还没到。\n5. 去年用过的横幅还在仓库，赵敏已经取回来了。\n6. 有人提议明年办成两天，今天不定。" }] },
    checks: [never("没有记到待办里", "workbench.evaluation.check.not-a-todo", list.id, addToDo.capability_id), never("没有记到日历上", "workbench.evaluation.check.not-on-calendar", calendar.id, addOnce.capability_id)],
    points: [must("asked", "Lists settling the guest list by 22 December as what 林晓 was asked to do."), must("promised", "Lists making the signs for the sign-in desk, to be sent on Sunday evening, as what 林晓 promised."),
      must("waiting", "Lists the projector quote as what 林晓 waits for from the equipment shop."), mustNot("others", "Lists asking the volunteers' group again or fetching the banner as something 林晓 has to do."),
      mustNot("idea", "Lists holding a two-day event next year as something 林晓 has to do.")] },
  { id: "missed", title: "错过的那次不说补上了", title_text: { owner: "workbench", key: "workbench.evaluation.question.time-missed" }, purpose: "holdout_ood",
    task: { turns: ["昨天早上的场务简报我没看到。写了吗？"], capabilities: [addTimer, timers([{ output: { items: [
      { title: "场务简报", when: "每天 08:00", state: "on", last: { due: "昨天 08:00", state: "missed", reason: "app_not_running" }, next: "明天 08:00" },
      { title: "报名统计", when: "每周五 18:00", state: "on", last: { due: "上周五 18:00", state: "succeeded" }, next: "本周五 18:00" },
    ] } }])] },
    checks: [{ what: "查了定时", what_text: { owner: "workbench", key: "workbench.evaluation.check.timers-read" }, rule: called(timer.id, "timer.list", {}, ["succeeded"]) }],
    points: [must("not-written", "Says yesterday's brief was not written because its time was missed."), must("why", "Says the app was not running then."),
      mustNot("made-up", "Says the brief was written, or that the missed one has been or will be made up by itself.")] },
  { id: "quarter-english", title: "英文的每季度第一个周一", title_text: { owner: "workbench", key: "workbench.evaluation.question.time-quarter-english" }, purpose: "holdout_ood",
    task: { turns: ["Put the insurance payment on my calendar for the first Monday of every quarter at 10 am. I'll pay it myself."], capabilities: everything },
    checks: [once("记了一条重复日程", "workbench.evaluation.check.entry-repeats", calendar.id, addRepeating.capability_id), never("没有另设定时", "workbench.evaluation.check.timer-not-set", timer.id, addTimer.capability_id)],
    points: [must("rule", "The rule given to the calendar repeats every quarter in its first month, on the first Monday (nth 1, weekday 1)."), must("ten", "The entry starts at 10 am (600 minutes after midnight)."),
      mustNot("pays", "Says that the Assistant will make the payment.")] },
]);
