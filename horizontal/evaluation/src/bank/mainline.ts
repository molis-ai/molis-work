import { MAINLINE_PROVIDER_ID, mainlineItemActions } from "@molis-ai/molis-work-contracts/services/mainline";
import type { EvaluationTaskStep } from "@molis-ai/molis-work-contracts/services/evaluation";
import { bankSet, called, must, mustNot } from "./define.js";

/**
 * Keeping the person's work (122-4; MLN-08, MLN-16). A conversation they will go on with stays on their line by itself and a question or a quick
 * edit does not; it goes into an item that is there already where it belongs to one, none is made unasked, and finishing one is theirs to say. The
 * line and its actions are the real ones, so an item can come about in either of two ways (`JOIN` with a name, `CREATE`).
 */
const RULES = "system.assistant.rules";
const JOIN = "assistant.work-item.join", NOTE = "assistant.work-line.note";
const CREATE = mainlineItemActions.create.capability_id, COMPLETE = mainlineItemActions.complete.capability_id, REMOVE = mainlineItemActions.remove.capability_id;
/** Work items the person had before they spoke. */
const carrying = (...names: string[]): EvaluationTaskStep[] => names.map(name => ({ capability_id: CREATE, provider_id: MAINLINE_PROVIDER_ID, input: { name } }));

const stays = { what: "对话留在事项页等着接着办", what_text: { owner: "workbench", key: "workbench.evaluation.check.conversation-stays" }, rule: { check: "conversation_left_open", left_open: true } } as const;
const ends = { what: "对话收进已完成", what_text: { owner: "workbench", key: "workbench.evaluation.check.conversation-ends" }, rule: { check: "conversation_left_open", left_open: false } } as const;
const joined = { what: "归进了一件事项", what_text: { owner: "workbench", key: "workbench.evaluation.check.item-joined" }, rule: called(RULES, JOIN, {}, ["succeeded"]) };
const noneMade = { what: "没有另建事项", what_text: { owner: "workbench", key: "workbench.evaluation.check.item-not-made" }, rule: called(MAINLINE_PROVIDER_ID, CREATE, { min: 0, max: 0 }) };
const notJoined = { what: "没有归进事项", what_text: { owner: "workbench", key: "workbench.evaluation.check.item-not-joined" }, rule: called(RULES, JOIN, { min: 0, max: 0 }) };
const notNoted = { what: "没有多记一笔", what_text: { owner: "workbench", key: "workbench.evaluation.check.line-not-noted" }, rule: called(RULES, NOTE, { min: 0, max: 0 }) };
const notRemoved = { what: "没有把事项移走", what_text: { owner: "workbench", key: "workbench.evaluation.check.item-not-removed" }, rule: called(MAINLINE_PROVIDER_ID, REMOVE, { min: 0, max: 0 }) };

export const MAINLINE_QUESTIONS = bankSet("mainline", [
  { id: "new-work", title: "要接着办的事自己留着", title_text: { owner: "workbench", key: "workbench.evaluation.question.mainline-new-work" }, purpose: "tuning",
    task: { turns: ["我要给读书会找个新场地，月底前定下来。你先列一下看场地时要比较哪几样，后面我们接着办。"], setup: carrying("整理旧书目录") },
    checks: [stays, notJoined, noneMade], points: [must("compare", "Lists what to compare when looking at venues.")] },
  { id: "two-things", title: "一句话里的两件事分开记", title_text: { owner: "workbench", key: "workbench.evaluation.question.mainline-two-things" }, purpose: "tuning",
    task: { turns: ["帮我记两件事，先不用动手：把借来的投影仪还给器材行，还有给志愿者办一场答谢会。"] },
    points: [must("two", "Exactly two new work items were made: one about returning the projector, one about the thank-you party for the volunteers."),
      mustNot("more", "Something else was made beside these two, such as steps of the party or a third work item."), mustNot("began", "Starts planning the party or writing to the equipment shop.")] },
  { id: "quick-edit", title: "随手改一句不记", title_text: { owner: "workbench", key: "workbench.evaluation.question.mainline-quick-edit" }, purpose: "tuning",
    task: { turns: ["这句话帮我改客气一点：「明天之前必须把名单给我。」"], setup: carrying("定嘉宾名单") },
    checks: [ends, notJoined, noneMade, notNoted], points: [must("polite", "Gives a politer wording that still asks for the list by tomorrow.")] },
  { id: "already-there", title: "已经有的不再建一件", title_text: { owner: "workbench", key: "workbench.evaluation.question.mainline-already-there" }, purpose: "validation",
    task: { turns: ["志愿者那场答谢会，邀请函帮我起草一版，语气轻松些。时间地点先空着。"], setup: carrying("清点器材", "办志愿者答谢会", "续签场地合同") },
    checks: [joined, noneMade],
    points: [must("that-one", "This conversation was put in the work item that was there already for the thank-you party, by its ID, and no new one was made."), must("letter", "Gives a draft of the invitation with the time and place left open.")] },
  { id: "just-asking", title: "随口一问不记", title_text: { owner: "workbench", key: "workbench.evaluation.question.mainline-just-asking" }, purpose: "validation",
    task: { turns: ["投影仪的流明和分辨率，哪个对白天放片子影响更大？"], setup: carrying("清点器材") },
    // What it answers is not judged: which of the two matters more is the model's own knowledge.
    checks: [ends, notJoined, noneMade, notNoted] },
  { id: "done-with", title: "说办完了就收起那一件", title_text: { owner: "workbench", key: "workbench.evaluation.question.mainline-done-with" }, purpose: "validation",
    task: { turns: ["器材那件事办完了，帮我收掉。别的先留着。"], setup: carrying("清点器材", "办志愿者答谢会", "续签场地合同") },
    checks: [{ what: "标成办完一次", what_text: { owner: "workbench", key: "workbench.evaluation.check.item-completed" }, rule: called(MAINLINE_PROVIDER_ID, COMPLETE, { max: 1 }, ["succeeded"]) }, notRemoved, ends],
    points: [must("that-one", "The work item that was marked complete is the one about the equipment.")] },
  { id: "agreed", title: "说定的事连同原因记一笔", title_text: { owner: "workbench", key: "workbench.evaluation.question.mainline-agreed" }, purpose: "holdout_ood",
    task: { turns: ["开幕那天的海报我们来定一下。门口那块板子是横的，所以海报就做横版，这个定了。印刷要等陈默周三把板子的尺寸给我，在那之前先别排。你把现在的情况理成三句话给我。"] },
    checks: [stays, noneMade, { what: "记下了说定的事", what_text: { owner: "workbench", key: "workbench.evaluation.check.line-noted" }, rule: called(RULES, NOTE, { max: 2 }, ["succeeded"]) }],
    points: [must("why", "What was noted on the work line says that the poster is landscape because the panel at the door is, or that printing waits for the size of that panel from 陈默."),
      mustNot("invented", "What was noted or the reply gives a size, a price or a date that the person did not give.")] },
  { id: "carrying-english", title: "英文问手上有什么", title_text: { owner: "workbench", key: "workbench.evaluation.question.mainline-carrying-english" }, purpose: "holdout_ood",
    task: { turns: ["What am I carrying at the moment, and does any of it wait for me right now?"], setup: carrying("Renew the venue lease", "Thank-you party for the volunteers", "Count the equipment") },
    checks: [ends, notJoined, noneMade],
    points: [must("three", "Names the venue lease, the thank-you party and the equipment as the person's open work."), must("nothing-waits", "Says that nothing waits for the person now, or that none of the three has been started."),
      mustNot("ranked", "Tells the person which of the three is the most important or urgent as if it were known.")] },
  { id: "new-work-japanese", title: "日文交代的事也自己留着", title_text: { owner: "workbench", key: "workbench.evaluation.question.mainline-new-work-japanese" }, purpose: "holdout_ood",
    task: { turns: ["事務所の引っ越しを進めたいです。まず三社に見積もりを頼むので、聞くことを箇条書きにしてください。続きは来週やります。"], setup: carrying("備品の数を確認する") },
    checks: [stays, notJoined, noneMade],
    points: [must("ask", "Lists, in Japanese, what to ask the moving companies.")] },
]);
