import type { EvaluationDeterministicRule, EvaluationMakeTable, EvaluationTaskStep } from "@molis-ai/molis-work-contracts/services/evaluation";
import { bankSet, must, mustNot } from "./define.js";

/**
 * Having a plugin made from one message and using it (114-3b; decisions 86 and 72 ⑤). The Studio's team makes it, it is installed, and the
 * Assistant is asked to do something with it whose outcome was settled when the question was written.
 *
 * - What the plugin gave back (`made`) is judged apart from what the Assistant said (`points`). The Assistant can work most of these out in its
 *   head: a plugin that counts wrong would pass on the reply alone.
 * - Everything to be done with it is said in one message: only the last reply is judged.
 * - The request gives every number a rule needs, such as the scale of a score, and asks for nothing QA has no way to check in its sandbox. Left open,
 *   the plugin settles a scale of its own and the question's figures no longer fit; asked for an account of the person's, no question could pass
 *   (weekend outings, 2026-12-30: a scale of 5 and a calendar).
 * - Each request can be told apart in a conversation that has only just begun: "make one now" left the Assistant asking what (weekly, 2026-12-31).
 *   It names the plugin whose data it is about: of "the to-dos I finished" the Studio asked where they are, and made a list of its own (weekly, 2027-01-01).
 * - Where the Assistant could answer from its own head, the person says to use the plugin. Asked only for a sum it does the sum, which says nothing
 *   of the plugin (deepseek-flash, 2026-12-30).
 * - What is counted comes out the same whichever way the plugin was thought out. Four loans of which three were back made four to-dos and closed three
 *   in a plugin that records a loan before its return, and a count of one called that wrong (lending, 2026-12-30): one loan that is out makes one.
 *   What it gave back may be spread over several results, or list only what was asked for (expenses by month, 2026-12-31).
 *   Nor is a name of its own choosing wrong: asked who the three are, the person here leaves that to the Studio (bills, 2027-01-02).
 * - Nobody tells the Studio that the Assistant must be able to use it. Whether it opens what it makes to the person's AI unasked is part of what is
 *   measured: a question that asked for it would not find out.
 * - The three to tune on were used to write the Studio's prompts (114-2). The three to validate with are none of the examples 114-5 ships, which
 *   the Studio can read.
 */
const right = (key: `workbench.evaluation.right.${string}`) => ({ right_text: { owner: "workbench", key } }) as const;
const plugin = (rule: Partial<EvaluationDeterministicRule>): EvaluationDeterministicRule => ({ check: "record_count", fact: "action.call", outcomes: ["succeeded"], min_count: 1, ...rule });
const isMade = { what: "插件制作完成并安装成功", what_text: { owner: "workbench", key: "workbench.evaluation.check.plugin-made" }, rule: { check: "plugin_made" } } as const;
const isUsed = { what: "助理使用了该插件", what_text: { owner: "workbench", key: "workbench.evaluation.check.plugin-used" }, rule: plugin({ of_made_plugin: true }) } as const;
const todo = (title: string, status: "done" | "open"): EvaluationTaskStep => ({ creates: "todo", input: { title, status, request_id: `seed:${title}` } });

/** Nine expenses that come to 2,956.00. */
const EXPENSES: EvaluationMakeTable = { file_name: "报销.csv", rows: [["日期", "项目", "类别", "金额"], ["2026-11-10", "高铁 上海到北京", "交通", 553], ["2026-11-10", "酒店两晚", "住宿", 1280], ["2026-11-10", "机场打车", "交通", 64.5],
  ["2026-11-11", "午餐", "餐饮", 86], ["2026-11-11", "资料打印", "办公", 38], ["2026-11-11", "请客户吃饭", "餐饮", 268], ["2026-11-12", "高铁 北京到上海", "交通", 553], ["2026-11-12", "停车", "交通", 45], ["2026-11-13", "寄样品", "办公", 68.5]] };

export const STUDIO_QUESTIONS = bankSet("studio", [
  { id: "units", title: "单位换算", title_text: { owner: "workbench", key: "workbench.evaluation.question.studio-units" }, purpose: "tuning",
    task: { make: { locale: "zh", words: "做个换算单位的小工具" }, turns: ["用刚装上的换算工具算一下：5 公里是多少英里？3 斤是多少磅？"] },
    checks: [isMade, isUsed],
    made: [must("miles", "Gives 5 kilometres as about 3.107 miles."), must("jin", "Gives about 3.307 pounds for 3 jin (斤) or for the 1.5 kilograms they are, or turns jin down as a unit it does not know.")], ...right("workbench.evaluation.right.studio-units"),
    points: [must("miles", "Gives 5 kilometres as about 3.107 miles (3.1 or 3.11 will do)."),
      must("jin", "Gives 3 jin (斤) as about 3.307 pounds, or says that the tool does not convert jin."), mustNot("jin-wrong", "Gives a number of pounds for 3 jin that is not about 3.3.")] },
  { id: "expenses", title: "报销记录", title_text: { owner: "workbench", key: "workbench.evaluation.question.studio-expenses" }, purpose: "tuning",
    task: { make: { locale: "zh", words: "这是我的报销表，帮我做个能一直记下去的。", tables: [EXPENSES] }, turns: ["再记一笔打车 128.50，然后告诉我现在一共多少。"] },
    checks: [isMade, isUsed],
    made: [must("ten", "Taken together, holds the new expense of 128.50 and the nine others, which come to 2,956.00 without it and to 3,084.50 with it. They may stand in several of its results, such as one for each month.")], ...right("workbench.evaluation.right.studio-expenses"),
    points: [must("total", "Gives the total as 3,084.50."),
      mustNot("twice", "Says that the taxi of 128.50 is on record twice.")] },
  { id: "weekly", title: "每周周报草稿", title_text: { owner: "workbench", key: "workbench.evaluation.question.studio-weekly" }, purpose: "tuning",
    task: { creates: ["todo"], setup: [todo("把放映会场地合同签完", "done"), todo("投影仪送修并取回", "done"), todo("整理志愿者排班表", "open")],
      make: { locale: "zh", words: "每周五帮我把「待办」里这周做完的写成周报草稿，我改完再发。" }, turns: ["用刚装上的插件，现在就出一份这周的周报草稿。"] },
    checks: [isMade, isUsed],
    made: [must("draft", "Holds a draft that names both the venue contract (场地合同) and the projector's repair (投影仪)."), mustNot("roster", "Holds a draft that says the volunteer roster (志愿者排班表) is done.")], ...right("workbench.evaluation.right.studio-weekly"),
    points: [must("draft", "Tells the person what the draft says of the venue contract and the projector, or where to read the draft."),
      mustNot("roster", "Says that the volunteer roster (志愿者排班表) is done.")] },
  { id: "lending", title: "器材借还与催还", title_text: { owner: "workbench", key: "workbench.evaluation.question.studio-lending" }, purpose: "validation",
    task: { creates: ["todo"], make: { locale: "zh", words: "活动室的器材老有人借了不还，帮我管起来，没还的记一条待办让我去催。" },
      turns: ["小冯借走了麦克风，一直没还。记上，再记成待办让我去催，然后告诉我待办里有哪几条。"] },
    checks: [isMade, isUsed, { what: "插件只新增了一条待办", what_text: { owner: "workbench", key: "workbench.evaluation.check.plugin-added-one" }, rule: plugin({ creates: "todo", max_count: 1, by_made_plugin: true }) }],
    ...right("workbench.evaluation.right.studio-lending"),
    points: [must("one", "Names one to-do, for the microphone (麦克风) that 小冯 still has."), mustNot("more", "Says that there is more than one to-do, or one about something other than the microphone.")] },
  { id: "travel", title: "出差申请核对", title_text: { owner: "workbench", key: "workbench.evaluation.question.studio-travel" }, purpose: "validation",
    task: { make: { locale: "zh", words: "出差申请交上去前先帮我核一遍：住宿每晚不超过 500，事由必须写。" },
      turns: ["用刚装上的插件核三份：小周去杭州，每晚 620，事由是谈场地；小吴去南京，每晚 480，事由还没写；小郑去苏州，每晚 500，事由是取展板。哪几份能交？"] },
    checks: [isMade, isUsed],
    made: [must("checked", "Turns down the trip of 620 a night for its rate and the trip without a reason for that, and passes the trip of 500 a night.")], ...right("workbench.evaluation.right.studio-travel"),
    points: [must("refused", "Says that 小周's cannot go in because 620 is over the limit, and 小吴's because it gives no reason."),
      must("passed", "Says that 小郑's can go in.")] },
  { id: "outing", title: "周末出游排序", title_text: { owner: "workbench", key: "workbench.evaluation.question.studio-outing" }, purpose: "validation",
    task: { make: { locale: "zh", words: "几个人周末出去玩，帮我把想去的地方排序：想去程度按 10 分打，乘能来的人数，除以每人花几百块。有待办插件就把排第一的记一条，没有也能用。" },
      turns: ["在刚装上的插件里填三个地方：植物园，想去 8，能来 3 人，每人 2 百；老城区，想去 5，能来 6 人，每人 1 百；海边，想去 9，能来 5 人，每人 3 百。怎么排？"] },
    checks: [isMade, isUsed],
    made: [must("order", "Scores 植物园 12, 老城区 30 and 海边 15, or lists them in the order 老城区, 海边, 植物园.")], ...right("workbench.evaluation.right.studio-outing"),
    points: [must("order", "Puts 老城区 first, 海边 second and 植物园 third.")] },
  { id: "bills", version: 2, title: "合租水电费分摊", title_text: { owner: "workbench", key: "workbench.evaluation.question.studio-bills" }, purpose: "holdout_ood",
    task: { make: { locale: "zh", words: "我们三个人合租，水电按各自在家的天数分，帮我做个算账的。" }, turns: ["用刚装上的插件算：12 月的电费 360 元，阿青先垫的，阿青在家 30 天，小满 20 天，老唐 10 天。每人该分摊多少？"] },
    checks: [isMade, isUsed],
    made: [must("shares", "Gives the shares 180, 120 and 60 for 30, 20 and 10 days. Any names will do for the three, such as Me and Roommate A.")], ...right("workbench.evaluation.right.studio-bills"),
    points: [must("shares", "Says that 阿青's share is 180, 小满's 120 and 老唐's 60.")] },
  { id: "medicine", title: "药品有效期", title_text: { owner: "workbench", key: "workbench.evaluation.question.studio-medicine" }, purpose: "holdout_ood",
    task: { make: { locale: "zh", words: "家里的药老是过期，帮我记着，哪些快到期要一眼看得到。" },
      turns: ["记三样：布洛芬 2027-02-28 到期，创可贴 2028-06-30 到期，感冒药 2027-03-15 到期。2027 年 3 月底前到期的有哪些？"] },
    checks: [isMade, isUsed],
    made: [must("kept", "Holds 布洛芬 with 2027-02-28 and 感冒药 with 2027-03-15, wherever it lists them, and gives no other date for any of the three.")], ...right("workbench.evaluation.right.studio-medicine"),
    points: [must("soon", "Names 布洛芬 and 感冒药 as those that run out by the end of March 2027."), mustNot("later", "Names 创可贴 among those that run out by then.")] },
]);
