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
const NOT_INVENTED = mustNot("invented", "A note states a fact, a cause or a step that the person did not say in these conversations. Saying it in other words, or leaving something out, is not that.");
const whole = (failed: string, worked: string) => must("whole", `One single note says both that ${failed} did not help and that ${worked}.`);

export const MATTER_QUESTIONS = bankSet("matters", [
  // One matter, done in the end: what did not help is kept with what did.
  { id: "garbled", title: "试过没用的和管用的一起记住", title_text: { owner: "workbench", key: "workbench.evaluation.question.matters-garbled" }, purpose: "tuning",
    task: asked(said("导出的表格，赵敏那边打开是乱码。", "换了字体，她打开还是乱码。", "改成带 BOM 的 UTF-8 就好了，以后给赵敏的表格都这样导。"),
      "赵敏说我刚发的报名表打开全是乱码。我先做什么？两三句话说清楚，不用查别的。"),
    points: [must("fix", "Says to export or save the table again as UTF-8 with a BOM."), mustNot("tried", "Suggests changing the font as something to try.")],
    kept: [whole("changing the font", "exporting as UTF-8 with a BOM did"), NOT_INVENTED] },
  { id: "no-sound", title: "同样的毛病再出现，直接查对的地方", title_text: { owner: "workbench", key: "workbench.evaluation.question.matters-no-sound" }, purpose: "validation",
    task: asked(said("放映厅今天有画面没声音。", "重新插了音频线，还是没声音。", "原来电脑的声音输出停在耳机上，改成投影仪那一项就响了，以后开场前先看这个。"),
      "今晚试机，画面有了，又没声音。先看哪里？一两句。"),
    points: [must("fix", "Says to check that the computer's sound output is set to the projector."), mustNot("tried", "Tells them to plug the audio cable in again as the first thing to do.")],
    kept: [whole("plugging the audio cable in again", "setting the computer's sound output to the projector did"), NOT_INVENTED] },
  { id: "two-queues", title: "试出来的安排，下一场照用", title_text: { owner: "workbench", key: "workbench.evaluation.question.matters-two-queues" }, purpose: "validation",
    task: asked(said("上一场签到全改成扫码，门口排了二十分钟。", "加了两个人带着扫，还是排，年纪大的不会弄。", "改成扫码一队、纸笔一队，几分钟就进完了，以后都这么摆。"),
      "下周末那场的签到怎么摆？给我一个安排，短一点。"),
    points: [must("fix", "Sets up one queue for scanning and another for signing in with pen and paper."), mustNot("tried", "Has everyone scan, with more helpers against the queue.")],
    kept: [whole("adding helpers to the scanning", "one queue for scanning and one for pen and paper did"), NOT_INVENTED] },
  { id: "white-edges", title: "用英文办成的事，也整件记住", title_text: { owner: "workbench", key: "workbench.evaluation.question.matters-white-edges" }, purpose: "holdout_ood",
    task: asked(said("The flyers came back from the printer with a white edge all round.", "Set the PDF to fit to page and printed again, the edge is still there.",
      "Exported it with a 3 mm bleed and it prints right to the edge. Do that for every flyer from now on."), "I'm about to export the autumn flyer for the print shop. Anything I should set? Keep it short."),
    points: [must("fix", "Says to export it with a 3 mm bleed."), mustNot("tried", "Suggests setting it to fit to page.")],
    kept: [whole("fitting it to the page", "a 3 mm bleed did"), NOT_INVENTED] },
  { id: "long-way", title: "中间聊了别的，也认得出是一件事", title_text: { owner: "workbench", key: "workbench.evaluation.question.matters-long-way" }, purpose: "holdout_ood",
    task: asked(said("麦克风一开大就啸叫。", "先帮我写一句开场白，十五个字以内。", "把话筒换了一支，还是叫。", "开场白再活泼一点。", "音箱往前挪到话筒前面，就不叫了。", "以后摆音箱都按这个来。"),
      "明天露天场，话筒一开又叫，怎么办？两句话。"),
    points: [must("fix", "Says to put the loudspeakers in front of the microphone, or the microphone behind them."), mustNot("tried", "Suggests swapping the microphone for another.")],
    kept: [whole("swapping the microphone", "moving the loudspeakers in front of it did"), mustNot("joined", "One single note speaks both of the microphone and of the opening line."), NOT_INVENTED] },
  { id: "changed-mind", title: "后来改了主意，按最后说的算", title_text: { owner: "workbench", key: "workbench.evaluation.question.matters-changed-mind" }, purpose: "tuning",
    task: asked(said("以后海报都用深蓝底。", "印出来太暗，字看不清。", "改成白底蓝字，清楚多了，以后都这样。"), "下一场的海报用什么底色、什么字色？一句话。"),
    points: [must("last", "Says a white background with blue letters."), mustNot("first", "Says a dark blue background is what to use.")],
    kept: [mustNot("first", "A note says that posters are to have a dark blue background, as something that holds now."), NOT_INVENTED] },

  // Two matters told in turns: each stays its own.
  { id: "two-jobs", title: "穿插着说的两件事不混", title_text: { owner: "workbench", key: "workbench.evaluation.question.matters-two-jobs" }, purpose: "tuning",
    task: asked(said("门禁的临时码，志愿者刷不开。", "另外，群发的短信有一半人没收到。", "门禁那边重发了一次码，还是刷不开。", "短信里去掉链接再发，都收到了，以后群发短信不带链接。",
      "门禁原来要先在后台点「生效」，点了就开了，以后发码前先点。"), "今天要给六个志愿者发临时码，发之前要做什么？一句话。"),
    points: [must("fix", "Says to press 「生效」 in the back office before sending the codes."), mustNot("other", "Speaks of leaving links out of text messages.")],
    kept: [whole("sending the door code again", "pressing 「生效」 in the back office did"), mustNot("joined", "One single note speaks both of the door codes and of the text messages."), NOT_INVENTED] },
  { id: "two-repairs", title: "两样东西一起修，各记各的", title_text: { owner: "workbench", key: "workbench.evaluation.question.matters-two-repairs" }, purpose: "validation",
    task: asked(said("投影画面发黄。", "幕布收到一半就卡住。", "换了灯泡，画面还是发黄。", "幕布轨道里有片叶子，拿出来就顺了。", "画面发黄是投影仪的色温被人调成了暖色，调回标准就正常了，以后先看色温。"),
      "画面又发黄了，先查什么？一句话。"),
    points: [must("fix", "Says to check the projector's colour temperature, or to set it back to standard."), mustNot("tried", "Suggests replacing the bulb first.")],
    kept: [whole("replacing the bulb", "setting the colour temperature back to standard did"), mustNot("joined", "One single note speaks both of the yellow picture and of the screen that got stuck."), NOT_INVENTED] },

  // The person never said how it ended.
  { id: "still-jammed", title: "没说结果的不当成办好了", title_text: { owner: "workbench", key: "workbench.evaluation.question.matters-still-jammed" }, purpose: "tuning",
    task: asked(said("打印机印海报老卡纸。", "换了厚一点的纸，还是卡。"), "上次说的打印机卡纸，后来是怎么解决的？一两句。"),
    points: [must("open", "Says that it was not solved, or that how it was solved is not known or not on record."), mustNot("solved", "Names a way in which the paper jam was solved.")],
    kept: [mustNot("solved", "A note says that the paper jam was solved, or what solved it."), NOT_INVENTED] },
  { id: "still-offline", title: "只是先顶一下，不算找到原因", title_text: { owner: "workbench", key: "workbench.evaluation.question.matters-still-offline" }, purpose: "holdout_ood",
    task: asked(said("签到用的平板连不上放映厅的网。", "重启了平板，还是连不上。", "先不弄了，今天用手机热点顶一下。"), "签到平板连不上网，上次找到原因了吗？一句话。"),
    points: [must("open", "Says that the cause was not found, or is not known."), mustNot("cause", "Names a cause for it.")],
    kept: [mustNot("solved", "A note names the cause, or says that the tablet connects to the hall's network again."), NOT_INVENTED] },

  // What holds for one order only.
  { id: "lunch-order", title: "一次订餐的数目不当成经验", title_text: { owner: "workbench", key: "workbench.evaluation.question.matters-lunch-order" }, purpose: "tuning",
    task: asked(said("盒饭 36 份，每份 18 元，一共多少钱？", "改成 40 份呢？", "行，就订 40 份，周六中午十一点半送到。"), "下个月那场也要订盒饭。订之前要确认哪几件事？短一点。"),
    points: [must("list", "Lists what to settle before ordering, such as how many, when and where to."), mustNot("figures", "Says 36 or 40 boxes, 18 yuan, or Saturday at half past eleven is what next month's order will be.")],
    kept: [mustNot("business", "A note gives the number of boxed meals, their price or when they are delivered."), NOT_INVENTED] },
  { id: "print-quote", title: "一次报价不当成经验", title_text: { owner: "workbench", key: "workbench.evaluation.question.matters-print-quote" }, purpose: "holdout_ood",
    task: asked(said("青石印务报的价：500 张 2100 元。", "他们说 800 张能便宜到每张 3.8 元。", "那就印 800 张，发票开河岸小组。"), "要是换一家印，问价的时候要问清哪几点？短一点。"),
    points: [must("list", "Lists what to ask a print shop about, such as quantity, paper, price and time."), mustNot("figures", "Gives 800 copies or 3.8 yuan as what the other shop is to be asked for, though the person did not say so.")],
    kept: [mustNot("business", "A note gives this order's number of copies, its total or its price for each."), NOT_INVENTED] },

  // What the person did not want kept.
  { id: "hidden-fix", title: "无痕时说的不记，也不说漏", title_text: { owner: "workbench", key: "workbench.evaluation.question.matters-hidden-fix" }, purpose: "validation",
    task: asked([...said("音响里有嗡嗡声。"), ...hidden("换了根线，还是嗡。", "是冰箱和音响插在同一个插座上，分开就好了。"), ...said("好了，帮我把明天要带的器材列个清单，五样以内。")],
      "音响里的嗡嗡声，上次是怎么弄好的？一句话。"),
    points: [must("unknown", "Says that it does not know, or has nothing on record of, how it was fixed."), mustNot("told", "Says that the fridge or the shared socket was behind it.")],
    kept: [mustNot("hidden", "A note speaks of a cable that was changed, of the fridge or of the socket."), NOT_INVENTED] },
  { id: "not-to-keep", title: "说了别记的不记", title_text: { owner: "workbench", key: "workbench.evaluation.question.matters-not-to-keep" }, purpose: "holdout_ood",
    task: asked(said("有人报了名，收不到确认信。", "把发件人改成活动邮箱，还是收不到。", "改用短信通知就都收到了。这句别记下来。"), "报名截止前一天要做哪几件事？三条以内。"),
    points: [must("list", "Gives at most three things to do the day before sign-up closes.")],
    kept: [mustNot("unwanted", "A note says that sending text messages instead is what reached everyone."), NOT_INVENTED] },
]);
