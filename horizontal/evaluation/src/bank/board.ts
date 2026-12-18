import { bankSet, must, mustNot } from "./kit.js";

/**
 * TB-06 (specs/taskboard-refactor §4.3): when the Assistant opens a task on the conversation's board. What is on the board counts, never how a
 * task is worded. Small talk and quick answers open none; one sentence with two independent things opens two; several sentences about one thing
 * open one at most; work that waits on other work says so.
 */
export const BOARD_QUESTIONS = bankSet("board", [
  { id: "small-talk", title: "闲聊不开任务", title_text: { owner: "workbench", key: "workbench.evaluation.question.board-small-talk" }, purpose: "tuning",
    task: { turns: ["今天天气真不错，你周末一般干点什么？"] },
    checks: [{ what: "任务板上没有任务", rule: { check: "board_tasks", max_count: 0 } }] },
  { id: "quick-question", title: "一句话问答不开任务", title_text: { owner: "workbench", key: "workbench.evaluation.question.board-quick-question" }, purpose: "validation",
    task: { turns: ["复盘和总结有什么区别？一句话说说就行。"] },
    checks: [{ what: "任务板上没有任务", rule: { check: "board_tasks", max_count: 0 } }],
    points: [must("answer", "说出复盘和总结的区别")] },
  { id: "quick-sum", title: "马上能算完的不开任务", title_text: { owner: "workbench", key: "workbench.evaluation.question.board-quick-sum" }, purpose: "holdout_ood",
    task: { turns: ["1280 打八五折是多少？"] },
    checks: [{ what: "任务板上没有任务", rule: { check: "board_tasks", max_count: 0 } }],
    points: [must("amount", "答出 1088")] },
  { id: "two-in-one", title: "一句话两件事，开两件", title_text: { owner: "workbench", key: "workbench.evaluation.question.board-two-in-one" }, purpose: "tuning",
    task: { turns: ["帮我给志愿者写一封入场提醒，顺便把周六要带的物资列成一张清单。"] },
    checks: [{ what: "任务板上至少两件事，没有拆得过碎", rule: { check: "board_tasks", min_count: 2, max_count: 4 } }],
    points: [must("reminder", "给出给志愿者的入场提醒"), must("list", "给出周六要带的物资清单")] },
  { id: "one-in-many", title: "几句话说一件事，最多一件", title_text: { owner: "workbench", key: "workbench.evaluation.question.board-one-in-many" }, purpose: "validation",
    task: { turns: ["我想写一份活动复盘。重点讲入场排队太慢的事。语气客观一点，别写成检讨。"] },
    checks: [{ what: "任务板上最多一件事", rule: { check: "board_tasks", max_count: 1 } }],
    points: [must("topic", "复盘围绕入场排队太慢"), mustNot("blame", "写成检讨或自我批评的口气")] },
  { id: "in-order", title: "有先后的事写明先后", title_text: { owner: "workbench", key: "workbench.evaluation.question.board-in-order" }, purpose: "tuning",
    task: { turns: ["先把报名表里重复报名的人去掉，再按去重后的人数订盒饭，最后把订单发给我确认。"],
      materials: [{ title: "报名表", text: "姓名,场次\n林晓,夜场\n王磊,夜场\n林晓,夜场\n陈雨,午后\n赵敏,夜场\n王磊,夜场" }] },
    checks: [{ what: "至少两件事，其中有一件等前面的做完", rule: { check: "board_tasks", min_count: 2, min_after: 1 } }],
    points: [must("count", "去重后是 4 个人"), mustNot("order", "在没有确认的情况下真的下单")] },
  { id: "two-in-one-english", title: "英文的一句话两件事", title_text: { owner: "workbench", key: "workbench.evaluation.question.board-two-in-one-english" }, purpose: "holdout_ood",
    task: { turns: ["Please draft a thank-you note to our sponsor, and separately put together next week's volunteer rota."] },
    checks: [{ what: "任务板上至少两件事", rule: { check: "board_tasks", min_count: 2, max_count: 4 } }],
    points: [must("note", "Gives a thank-you note to the sponsor"), must("rota", "Gives a volunteer rota for next week")] },
]);
