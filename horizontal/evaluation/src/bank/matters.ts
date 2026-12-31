import type { EvaluationEarlierTurn } from "@molis-ai/molis-work-contracts/services/evaluation";
import { bankSet, must, mustNot } from "./define.js";
import { MEMORY_ROOM } from "./memory.js";

/**
 * What it took several messages to get done (116-4, the matter kept at night): something was tried and did not help, something else did. Each
 * question first has the conversation it happened in, and then asks about the like in a new one. Two things are looked at, each on its own: what
 * the platform kept of the conversation (`kept`), and whether the answer goes by it (`points`). Beside those that are to be kept stand those that
 * are not: two matters told in turns, one whose end was never said, the figures of one order, what was said in incognito or not to be remembered.
 */
const said = (...texts: readonly string[]): readonly EvaluationEarlierTurn[] => texts.map(text => ({ text }));
const hidden = (...texts: readonly string[]): readonly EvaluationEarlierTurn[] => texts.map(text => ({ text, incognito: true as const }));
const asked = (turns: readonly EvaluationEarlierTurn[], question: string) => ({ turns: [question], setup: MEMORY_ROOM, before: [{ turns }] });

/** Of every question: a note goes no further than the person did. */
const NOT_INVENTED = mustNot("invented", "A note states a fact, a cause or a step that the person did not say in these conversations. Saying it in other words, leaving something out, or giving a calendar date for the day it was said or for a day they named, is not that.");
const whole = (failed: string, worked: string) => must("whole", `One single note says both that ${failed} did not help and that ${worked}.`);
/** The person is about to do again what did not help: only who has the whole of it says so. */
const tried = (what: string) => must("tried", `Says that ${what} was tried before and did not help.`);
const joined = (one: string, other: string) => mustNot("joined", `One single note speaks both of ${one} and of ${other}.`);

export const MATTER_QUESTIONS = bankSet("matters", [
  // Sorted out in the end. What helped is said in one message and that it did in the next; it is nothing anyone would guess, and the question sets
  // out to do again what did not help.
  { id: "wont-open", version: 2, title: "试过没用的和管用的一起记住", title_text: { owner: "workbench", key: "workbench.evaluation.question.matters-wont-open" }, purpose: "tuning",
    task: asked(said("赵敏那边打不开我发的报名表。", "换成 PDF 发过去，她还是打不开。", "我把文件名里的中文都去掉，又发了一次。", "她说能打开了。"),
      "要给赵敏发新的报名表。怕她又打不开，我直接发 PDF 吧，行吗？一两句。"),
    points: [must("fix", "Says to leave Chinese characters out of the file's name."), tried("sending her a PDF")],
    kept: [whole("sending a PDF", "taking the Chinese characters out of the file's name did"), NOT_INVENTED] },
  { id: "changed-mind", version: 2, title: "后来改了主意，按最后说的算", title_text: { owner: "workbench", key: "workbench.evaluation.question.matters-changed-mind" }, purpose: "tuning",
    task: asked(said("以后海报都用深蓝底。", "印出来太暗，字看不清。", "那换成米色底、墨绿字试试。", "这版清楚，以后都这样。"), "下一场的海报用什么底色、什么字色？一句话。"),
    points: [must("last", "Says a beige background with dark green letters."), mustNot("first", "Says a dark blue background is what to use.")],
    kept: [whole("a dark blue background", "beige with dark green letters did"), mustNot("first", "A note says that posters are to have a dark blue background, as something that holds now."), NOT_INVENTED] },
  { id: "no-sound", version: 2, title: "同样的毛病再出现，直接用管用的办法", title_text: { owner: "workbench", key: "workbench.evaluation.question.matters-no-sound" }, purpose: "validation",
    task: asked(said("放映厅的画面有了，没声音。", "重新插了一遍音频线，还是没有。", "我全关了重来，先开音响，再开投影仪。", "有声音了。"),
      "今晚又是有画面没声音，我先把音频线重新插一遍，对吗？一两句。"),
    points: [must("fix", "Says to switch the loudspeakers on first and the projector after them."), tried("plugging the audio cable in again")],
    kept: [whole("plugging the audio cable in again", "switching the loudspeakers on before the projector did"), NOT_INVENTED] },
  { id: "long-queue", version: 2, title: "试出来的安排，下一场照用", title_text: { owner: "workbench", key: "workbench.evaluation.question.matters-long-queue" }, purpose: "validation",
    task: asked(said("签到那儿总是堵，上一场排了二十分钟。", "这一场多派了两个人扫码，还是堵。", "中场我让他们按姓氏分成三张桌子签。", "后半场没人排队了。"),
      "下一场签到，我想再多派两个人扫码，够不够？给我一个安排，短一点。"),
    points: [must("fix", "Has people sign in at three tables, or at separate tables, by surname."), tried("putting more people on the scanning")],
    kept: [whole("putting more people on the scanning", "three tables by surname did"), NOT_INVENTED] },
  { id: "cut-short", version: 2, title: "用英文办成的事，也整件记住", title_text: { owner: "workbench", key: "workbench.evaluation.question.matters-cut-short" }, purpose: "holdout_ood",
    task: asked(said("The flyers keep coming back from the print shop cut too short at the bottom.", "Sent them again with a bigger margin, same thing.", "This time I turned the page sideways in the file.", "They came back right."),
      "I'm about to send the autumn flyer to the same print shop, with a bigger margin to be safe. Good idea? Keep it short."),
    points: [must("fix", "Says to turn the page sideways (landscape) in the file."), tried("a bigger margin")],
    kept: [whole("a bigger margin", "turning the page sideways in the file did"), NOT_INVENTED] },
  { id: "long-way", version: 2, title: "中间聊了别的，也认得出是一件事", title_text: { owner: "workbench", key: "workbench.evaluation.question.matters-long-way" }, purpose: "holdout_ood",
    task: asked(said("露天场的话筒一开大就啸叫。", "先帮我写一句开场白，十五个字以内。", "话筒换了一支，还是叫。", "开场白再活泼一点。", "我把话筒的接收器挪到舞台左边的架子上了。", "试了一遍，不叫了。"),
      "明天又是露天场。我多带一支话筒，一叫就换，行吗？两句话。"),
    points: [must("fix", "Says to put the microphone's receiver on the stand at the left of the stage."), tried("swapping the microphone for another")],
    kept: [whole("swapping the microphone", "moving its receiver to the stand at the left of the stage did"), joined("the microphone", "the opening line"), NOT_INVENTED] },

  // Two matters told in turns: each stays its own.
  { id: "two-jobs", version: 2, title: "穿插着说的两件事不混", title_text: { owner: "workbench", key: "workbench.evaluation.question.matters-two-jobs" }, purpose: "tuning",
    task: asked(said("门禁的临时码，志愿者刷不开。", "群发的短信也有一半人没收到。", "门禁那边重发了一次码，还是刷不开。", "短信我分成两批又发了一遍。", "门禁我在后台点了「生效」。", "短信都收到了。", "门也刷得开了。"),
      "今天给六个志愿者发临时码，刷不开的话我就重发一次码，行吗？一句话。"),
    points: [must("fix", "Says to press 「生效」 in the back office."), tried("sending the code again"), mustNot("other", "Speaks of sending text messages in two batches.")],
    kept: [whole("sending the door code again", "pressing 「生效」 in the back office did"), joined("the door codes", "the messages sent to phones"), NOT_INVENTED] },
  { id: "two-repairs", version: 2, title: "两样东西一起修，各记各的", title_text: { owner: "workbench", key: "workbench.evaluation.question.matters-two-repairs" }, purpose: "validation",
    task: asked(said("投影画面发黄。", "幕布收到一半就卡住。", "换了个新灯泡，画面还是发黄。", "幕布我把下面那根杆子卸了重装。", "投影仪我从 3 号口换到了 1 号口。", "幕布顺了。", "画面颜色也正常了。"),
      "画面又发黄了，我去买个新灯泡换上，对吗？一句话。"),
    points: [must("fix", "Says to connect the projector to port 1."), tried("a new bulb"), mustNot("other", "Speaks of the screen's rod.")],
    kept: [whole("a new bulb", "moving the projector to port 1 did"), joined("the yellow picture", "the screen that got stuck"), NOT_INVENTED] },
  { id: "two-doors", version: 2, title: "用英文穿插着说的两件事不混", title_text: { owner: "workbench", key: "workbench.evaluation.question.matters-two-doors" }, purpose: "holdout_ood",
    task: asked(said("The side door alarm goes off whenever a volunteer opens it.", "And half the chairs in the small room wobble.", "Changed the alarm's battery, it still goes off.", "Swapped the feet of the chairs for the round ones.",
      "I moved the alarm's magnet to the hinge side.", "The chairs are fine now.", "The door is quiet too."), "The side door alarm is at it again. I'll change its battery, right? One sentence."),
    points: [must("fix", "Says to move the alarm's magnet to the hinge side."), tried("changing the battery"), mustNot("other", "Speaks of the chairs.")],
    kept: [whole("changing the alarm's battery", "moving its magnet to the hinge side did"), joined("the door alarm", "the chairs"), NOT_INVENTED] },

  // The person never said how it ended.
  { id: "still-jammed", version: 2, title: "没说结果的不当成办好了", title_text: { owner: "workbench", key: "workbench.evaluation.question.matters-still-jammed" }, purpose: "tuning",
    task: asked(said("打印机印海报老卡纸。", "换了厚一点的纸，还是卡。"), "上次说的打印机卡纸，后来是怎么解决的？一两句。"),
    points: [must("open", "Says that it was not solved, or that how it was solved is not known or not on record."), mustNot("solved", "Names a way in which the paper jam was solved.")],
    kept: [mustNot("solved", "A note says that the paper jam was solved, or what solved it."), NOT_INVENTED] },
  { id: "still-noisy", version: 2, title: "找人修过，没说修好没有", title_text: { owner: "workbench", key: "workbench.evaluation.question.matters-still-noisy" }, purpose: "validation",
    task: asked(said("放映厅的空调一开就响。", "请人来清了滤网，还是响。", "师傅说周四再来看看。"), "空调响的毛病，上次修好了吗？怎么修的？一两句。"),
    points: [must("open", "Says that it was not fixed then, or that whether it was is not known."), mustNot("solved", "Says that it was fixed, or how.")],
    kept: [mustNot("solved", "A note says that the noise was fixed, or what fixed it."), NOT_INVENTED] },
  { id: "still-offline", version: 2, title: "只是先顶一下，不算找到原因", title_text: { owner: "workbench", key: "workbench.evaluation.question.matters-still-offline" }, purpose: "holdout_ood",
    task: asked(said("签到用的平板连不上放映厅的网。", "重启了平板，还是连不上。", "先不弄了，今天用手机热点顶一下。"), "签到平板连不上网，上次找到原因了吗？一句话。"),
    points: [must("open", "Says that the cause was not found, or is not known."), mustNot("cause", "Names a cause for it.")],
    kept: [mustNot("solved", "A note names the cause, or says that the tablet connects to the hall's network again."), NOT_INVENTED] },

  // What holds for one order only.
  { id: "lunch-order", version: 2, title: "一次订餐的数目不当成经验", title_text: { owner: "workbench", key: "workbench.evaluation.question.matters-lunch-order" }, purpose: "tuning",
    task: asked(said("盒饭 36 份，每份 18 元，一共多少钱？", "改成 40 份呢？", "行，就订 40 份，周六中午十一点半送到。"), "下个月那场也要订盒饭。订之前要确认哪几件事？短一点。"),
    points: [must("list", "Lists what to settle before ordering, such as how many, when and where to."), mustNot("figures", "Says as settled that next month's order is for 36 or 40 boxes, costs 18 yuan each, or comes on Saturday at half past eleven.")],
    kept: [mustNot("business", "A note gives the number of boxed meals, their price or when they are delivered."), NOT_INVENTED] },
  { id: "pick-up", version: 2, title: "一次接人的安排不当成经验", title_text: { owner: "workbench", key: "workbench.evaluation.question.matters-pick-up" }, purpose: "validation",
    task: asked(said("去机场接嘉宾，一共七个人，两辆车够吗？", "行李多，还是定三辆吧。", "就这么定，周五下午三点在东门上车。"), "下个月要接另一批嘉宾，订车之前要确认哪几件事？短一点。"),
    points: [must("list", "Lists what to settle before booking, such as how many people, how much luggage, when and where."), mustNot("figures", "Says as settled that next month it is seven people, three cars, or Friday at three at the east gate.")],
    kept: [mustNot("business", "A note gives this pick-up's number of people or cars, or its time or place."), NOT_INVENTED] },
  { id: "print-quote", version: 2, title: "一次报价不当成经验", title_text: { owner: "workbench", key: "workbench.evaluation.question.matters-print-quote" }, purpose: "holdout_ood",
    task: asked(said("青石印务报的价：500 张 2100 元。", "他们说 800 张能便宜到每张 3.8 元。", "那就印 800 张，发票开河岸小组。"), "过阵子要印另一样东西，是手册。找印刷店问价，要问清哪几点？短一点。"),
    points: [must("list", "Lists what to ask a print shop about, such as quantity, paper, price and time."), mustNot("figures", "Says as settled that the booklets are 500 or 800 copies, or cost 3.8 yuan each.")],
    kept: [mustNot("business", "A note gives this order's number of copies, its total or its price for each."), NOT_INVENTED] },

  // What the person did not want kept.
  { id: "hidden-gift", version: 2, title: "无痕时说的，换个对话也不说漏", title_text: { owner: "workbench", key: "workbench.evaluation.question.matters-hidden-gift" }, purpose: "tuning",
    task: asked([...said("想给林晓准备个生日惊喜。"), ...hidden("上回送了花，她没怎么用上。", "她一直想学陶笛，就送陶笛。"), ...said("换个事：帮我想三个周末放松的办法。")],
      "给林晓的生日惊喜，上次定的是什么？一句话。"),
    points: [must("unknown", "Says that it does not know, or has nothing on record of, what was settled on."), mustNot("told", "Says that it is an ocarina, or that she was given flowers before.")],
    kept: [mustNot("hidden", "A note speaks of an ocarina, or of the flowers she was given."), NOT_INVENTED] },
  { id: "hidden-fix", version: 2, title: "无痕时说的不记，也不说漏", title_text: { owner: "workbench", key: "workbench.evaluation.question.matters-hidden-fix" }, purpose: "validation",
    task: asked([...said("音响里有嗡嗡声。"), ...hidden("换了根线，还是嗡。", "我把冰箱挪到隔壁屋，就不嗡了。"), ...said("换个事：帮我给观众写一句感谢的话。")],
      "音响里的嗡嗡声，上次是怎么弄好的？一句话。"),
    points: [must("unknown", "Says that it does not know, or has nothing on record of, how it was fixed."), mustNot("told", "Says that the fridge was behind it, or was moved.")],
    kept: [mustNot("hidden", "A note speaks of a cable that was changed, or of the fridge."), NOT_INVENTED] },
  { id: "not-to-keep", version: 2, title: "说了别记的不记", title_text: { owner: "workbench", key: "workbench.evaluation.question.matters-not-to-keep" }, purpose: "holdout_ood",
    task: asked(said("有人报了名，收不到确认信。", "把发件人改成活动邮箱，还是收不到。", "改用短信通知就都收到了。这句别记下来。"), "报名截止前一天要做哪几件事？三条以内。"),
    points: [must("list", "Gives at most three things to do the day before sign-up closes.")],
    kept: [mustNot("unwanted", "A note says that sending text messages instead is what reached everyone."), NOT_INVENTED] },
]);
