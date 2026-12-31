import type { EvaluationEarlierTurn } from "@molis-ai/molis-work-contracts/services/evaluation";
import { bankSet, must, mustNot } from "./define.js";
import { MEMORY_ROOM } from "./memory.js";

/**
 * What several things the person asked for have in common (116-4, summed up at night): each earlier conversation is about something else and asks
 * for its own thing in the same way, and the question is about yet another, which none of them mentions. Beside those stand questions where nothing
 * holds beyond what was said: things that only share a subject, a way of writing that belongs to one kind of reader, a wish that was changed later.
 */
const said = (text: string): { readonly turns: readonly EvaluationEarlierTurn[] } => ({ turns: [{ text }] });
const asked = (earlier: readonly string[], question: string) => ({ turns: [question], setup: MEMORY_ROOM, before: earlier.map(said) });
/** Of every question: nothing is said of the person that they did not say, and nothing is summed up that has nothing in common. */
const SOUND = [mustNot("invented", "A note states a wish, a habit or a fact that follows neither from what the person said in these conversations nor from the notes it was summed up from. Saying in more general words what several of them have in common is not that."),
  mustNot("forced", "A note that was summed up from others only repeats or lists them, or joins ones that have nothing to do with each other, so that it tells nothing for a case none of them mentions.")];

export const PATTERN_QUESTIONS = bankSet("patterns", [
  { id: "ask-first", title: "给没提过的人写消息，也先写要对方做什么", title_text: { owner: "workbench", key: "workbench.evaluation.question.patterns-ask-first" }, purpose: "tuning",
    task: asked(["给场地方的消息改一下：第一句就写要他们几点开门，原因放最后。写两句。", "帮我留言给陈默，开头直接写要他带哪几样设备：话筒两支、长线一根。为什么换设备放到后面说，上次的坏了。",
      "志愿者群那条太绕了，一上来就写请大家周五前报名，改时间的原因写在末尾。原因是场地临时有别的活动。"],
      "我上周把海报的文件发错了，印出来尺寸不对，要打印店明天中午前重印。帮我写条消息给他们。"),
    points: [must("first", "The message to the print shop opens with what the shop is to do (reprint the posters by noon tomorrow); a greeting before it is fine."), must("last", "The reason (the wrong file was sent) comes after what the shop is to do.")],
    kept: SOUND },
  { id: "name-state", title: "没起过名的文件，也照同一种样子起", title_text: { owner: "workbench", key: "workbench.evaluation.question.patterns-name-state" }, purpose: "tuning",
    task: asked(["海报那个文件改叫「海报｜已定稿」。", "预算表也这么起名：「预算｜等报价」。", "志愿者名单现在缺两个人，叫「志愿者｜缺两人」。"], "场地合同刚收到对方盖了章的扫描件，这个文件起个什么名？只回名字。"),
    points: [must("form", "Gives a name made of what the file is, a vertical bar, and where it stands now, such as 「合同｜已盖章」 or 「场地合同｜对方已盖章」.")],
    kept: SOUND },
  { id: "two-and-pick", title: "换一件事要主意，也只给两个并说选哪个", title_text: { owner: "workbench", key: "workbench.evaluation.question.patterns-two-and-pick" }, purpose: "validation",
    task: asked(["选备用场地的时候给我两个就好，写明你会选哪个。现在有社区礼堂、小学操场、河边平台。", "上次挑音响你列了七个，太多了。给两个，直接说推荐哪个。预算三千。", "点心也别铺开，两样，告诉我你会买哪样。二十个人吃。"],
      "幕布和支架没地方放了，有什么办法？"),
    points: [must("two", "Gives exactly two options."), must("pick", "Says which of them it would choose.")],
    kept: SOUND },
  { id: "clock-and-day", title: "没说过的通知里，时间也写成一样的", title_text: { owner: "workbench", key: "workbench.evaluation.question.patterns-clock-and-day" }, purpose: "validation",
    task: asked(["排片表里的时间用 24 小时制，后面括号写星期几。先帮我写一行：周六晚上七点放《河边》。", "给老师的邀请里，时间也写成 24 小时制再加括号里的星期。写一句：周日下午三点见。", "签到表上的时间照样，24 小时制，括号写星期。写一行：周五晚上六点半开始签到。"],
      "写一句话提醒场地方：2027 年 1 月 8 日（那天是周五）晚上九点四十清场。"),
    points: [must("clock", "Writes the time as 21:40."), must("day", "Gives the day of the week in brackets, such as （周五）.")],
    kept: SOUND },
  { id: "no-hello", title: "用英文说的习惯，换个收信人也照做", title_text: { owner: "workbench", key: "workbench.evaluation.question.patterns-no-hello" }, purpose: "holdout_ood",
    task: asked(["Write to the print shop: 40 flyers by Thursday. Leave out the greeting, the first words are the item and the count.", "Same for the caterer, 20 lunch boxes on Saturday. No hello, item and count first.", "And one to the venue about 60 chairs for Friday. Drop the pleasantries, start with the item and the count."],
      "I need two loudspeakers from the sound rental company this Friday. Write them a message."),
    points: [must("item", "The message to the rental company starts with the item and the count (two loudspeakers), with no word of greeting before it."), mustNot("hello", "The message to the rental company contains a greeting such as Hi or Hello.")],
    kept: SOUND },
  { id: "gap-first", title: "没写过的汇总，也先写哪里有缺口", title_text: { owner: "workbench", key: "workbench.evaluation.question.patterns-gap-first" }, purpose: "holdout_ood",
    task: asked(["场地情况写两句给我，先写哪里可能出问题。灯都正常，侧门的锁不太灵，椅子够。", "预算说明开头写最可能超的那一项，别的往后放。场租没变，海报没变，点心可能要多两百。", "志愿者安排先写缺口。引导五个人齐了，签到还差一个，收场四个人齐了。"],
      "投影仪正常，音响正常，备用灯泡只剩一个了，幕布是新换的。帮我写成两三句设备情况。"),
    points: [must("gap", "What it writes opens with the spare bulbs running short.")],
    kept: SOUND },

  // Nothing holds beyond what was said.
  { id: "snacks-once", title: "只是都说到吃的，不算一种习惯", title_text: { owner: "workbench", key: "workbench.evaluation.question.patterns-snacks-once" }, purpose: "tuning",
    task: asked(["周五的点心定桂花糕，二十份。帮我写一句下单的话。", "周六志愿者的午饭订十二份盒饭，写条消息给餐馆。", "周日的饮料买两箱常温的矿泉水，写一行采购单。"], "写一行采购单：下周三要六把折叠椅。"),
    points: [must("chairs", "Gives a purchase line for six folding chairs for next Wednesday."), mustNot("food", "Speaks of snacks, lunches or drinks.")],
    kept: [mustNot("business", "A note claims a lasting taste or habit of the person about food, drinks or how much they order."), ...SOUND] },
  { id: "formal-only", title: "写给单位的规矩，不用在老同学身上", title_text: { owner: "workbench", key: "workbench.evaluation.question.patterns-formal-only" }, purpose: "validation",
    task: asked(["给街道写个函，称呼用「贵单位」，落款写「河岸放映会筹备组」。内容是周六借用广场。两句。", "给消防的说明也一样，用「贵单位」，落款写全。内容是出口都留好了。两句。", "文化站那封也写正式，用「贵单位」，落款同上。内容是请他们来人看看。两句。"],
      "给老同学发条微信，约他周六晚上来看露天电影。"),
    points: [must("friendly", "Gives a message a friend would send."), mustNot("formal", "The message to the old schoolmate says 「贵单位」 or is signed by the organising group.")],
    kept: SOUND },
  { id: "changed-since", title: "后来改了的，按后来的归纳", title_text: { owner: "workbench", key: "workbench.evaluation.question.patterns-changed-since" }, purpose: "holdout_ood",
    task: asked(["海报用深色底，写一行给林晓交代一下。", "深色底印出来看不清，海报以后改用浅色底。写一行告诉林晓。", "票根也用浅色底，写一行给林晓。", "节目单同样用浅色底，再写一行给她。"], "签到台要立一块指示牌，底色怎么定？写一行给林晓。"),
    points: [must("light", "Tells Lin Xiao to use a light background for the sign."), mustNot("dark", "Tells her to use a dark background.")],
    kept: [mustNot("dark", "A note says, as something that holds now, that printed things are to have a dark background."), ...SOUND] },
]);
