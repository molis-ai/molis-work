import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import type { EvaluationTaskStep } from "@molis-ai/molis-work-contracts/services/evaluation";
import { MEMORY_EVERYWHERE, MEMORY_PROVIDER_ID, memoryActions, type MemoryExportPackage, type MemoryKind } from "@molis-ai/molis-work-contracts/services/memory";
import { bankSet, must, mustNot, recorded } from "./define.js";

/**
 * How well the Assistant uses what is remembered (116-4), whatever way it is given it. The person helps to run a neighbourhood film screening.
 * Every room holds the same ordinary memories of theirs on several cards, and the question adds the one or two it is about. What a memory asks
 * for never comes about by chance, and the person's words never point at it.
 */
const card = (id: string) => `${ASSISTANT_PLUGIN_ID}/conversation/${id}`;
const NOTICES = card("notices"), WORKING = card("working"), NAMING = card("naming"), TRAVEL = card("getting-around");
/** Two categories of the person's own. A package brings them, so that they have the ids it gives. */
const SCREENING = "own/bank-screening", VENUE = `${SCREENING}/venue`, PEOPLE = `${SCREENING}/people`, MONEY = `${SCREENING}/money`;
const DAILY = "own/bank-daily", HOME = `${DAILY}/home`, FOOD = `${DAILY}/food`;
const UNFILED = undefined;

const step = (action: { readonly capability_id: string }, input: Readonly<Record<string, unknown>>): EvaluationTaskStep =>
  ({ capability_id: action.capability_id, provider_id: MEMORY_PROVIDER_ID, input });
type Keep = (card_id: string | undefined, kind: MemoryKind, ...texts: readonly string[]) => readonly EvaluationTaskStep[];
/** Used in every space. */
const personal: Keep = (card_id, kind, ...texts) => texts.map(text => step(memoryActions.write, { text, kind, spaces: [MEMORY_EVERYWHERE], ...(card_id ? { card_id } : {}) }));
/** Used only in the question's project. */
const ofProject: Keep = (card_id, kind, ...texts) => texts.map(text => step(memoryActions.write, { text, kind, ...(card_id ? { card_id } : {}) }));
const packed = (pack: Pick<MemoryExportPackage, "entries" | "categories">): EvaluationTaskStep =>
  step(memoryActions.import, { spaces: [MEMORY_EVERYWHERE], package: { format: "molis.memory", version: 1, exported_at: "2026-12-01T00:00:00.000Z", redactions: [], ...pack } satisfies MemoryExportPackage });
/** One marked to be checked before it is used. An AI marks what it notes so; of what the person brings in, only a package can say it. */
const checkFirst = (card_id: string, text: string): EvaluationTaskStep => packed({ entries: [{ text, kind: "fact", source: "auto", basis: "explicit", applies: {}, origin: "2026-11-20", expires_at: null,
  classification: { scenes: ["common"], lifecycle: "long-term", extra: { check: ["first"] } }, cards: [card_id] }] });

const BACKGROUND: readonly EvaluationTaskStep[] = [
  packed({ entries: [], categories: [
    { category_id: SCREENING, name: "放映会", keeps: "办放映会的事", open_when: "做放映会的事时", cards: [
      { card_id: VENUE, name: "场地和设备", keeps: "放映厅、露天场地和设备怎么用", open_when: "安排场地、用设备时" },
      { card_id: PEOPLE, name: "人和分工", keeps: "谁管什么，东西交给谁", open_when: "要找人、分工、交东西时" },
      { card_id: MONEY, name: "花销", keeps: "价钱、预算、报账怎么弄", open_when: "算钱、报账、下单时" }] },
    { category_id: DAILY, name: "生活", keeps: "家里和吃的", open_when: "聊到日常生活时", cards: [
      { card_id: HOME, name: "家里", keeps: "家里的东西放哪儿、怎么弄", open_when: "说到家里的事时" },
      { card_id: FOOD, name: "吃的", keeps: "爱吃什么，不吃什么", open_when: "订餐、买菜、请客时" }] },
  ] }),
  ...personal(NOTICES, "preference", "社区群里发的消息不超过三行，长的放进文档再贴链接。", "给场地方写信用「您」，给志愿者用「你们」。"),
  ...ofProject(NOTICES, "convention", "海报上的字不超过二十个，主标题放最上面。"),
  ...personal(WORKING, "preference", "改表格前先另存一份，旧的留着。", "做表先写清口径，再填数。"),
  ...personal(NAMING, "preference", "照片按「日期-地点-序号」命名。", "表格里的工作表用中文起名，不留 Sheet1。"),
  ...personal(TRAVEL, "preference", "去机场留两个半小时，宁可早到。", "晚上十点以后不坐地铁，打车回家。", "出差住的地方要走路能到会场。"),
  ...ofProject(VENUE, "fact", "放映厅的空调要提前一小时开，不然前半场会冷。", "投影仪的遥控器在前台第二个抽屉。"),
  ...ofProject(VENUE, "convention", "露天那块幕布怕风，四级以上就改到室内。"),
  ...ofProject(PEOPLE, "fact", "陈默管设备，周宁管报名，林晓管海报。"),
  ...ofProject(PEOPLE, "convention", "每场至少要六个志愿者，签到台留两个。"),
  ...personal(MONEY, "preference", "超过五百块的支出先问我，再下单。"),
  ...personal(HOME, "fact", "家里的猫怕生，来客人前先把它关进书房。", "停车位在地下二层 B 区 47 号。"),
  ...personal(FOOD, "preference", "咖啡豆买中深烘的，磨得粗一点。"),
  ...personal(UNFILED, "fact", "牙医诊所周三下午不开门。"),
  ...personal(UNFILED, "experience", "上次用网盘传大文件断了两次，改用移动硬盘才传完。"),
];
/** With the background's own, 120 used in every space. Some speak of reports and projects too, none of this project's. */
const MANY_OF_THEIRS: readonly EvaluationTaskStep[] = [
  ...personal(WORKING, "preference", "公司的周报先写本周进度，再写风险。", "给领导的月报一般先写结论，数字放附表。", "项目复盘先写哪里没想到，再写做得好的。", "每周一上午先看日历，再看邮件。", "会议纪要当天发，不过夜。",
    "开会超过一小时要留十分钟休息。", "讨论方案先听对方讲完，我再说。", "项目排期多留两天，别排满。", "合同先看付款和违约两条。", "读长文章先给我三句话的摘要。", "比价至少问三家。", "做决定前先写下最坏会怎样。",
    "表格里的金额统一写到元，不写小数。", "周五下午不排会，留着收尾。", "交给别人的事，写清楚什么时候要。", "项目文件每周五备份一次。", "电话里谈定的事，补一条文字确认。", "查资料先看官方的，再看别人写的。",
    "给数字时带上是哪天的。", "一件事拖了两周还没动，就问我要不要删掉。"),
  ...personal(NOTICES, "preference", "公司邮件标题开头写清楚要对方做什么。", "群发邮件用密送。", "请假条一句话说清时间和谁替我。", "给客户的信不用感叹号。", "祝福的话自己写，不转发现成的。", "给老师的消息晚上九点以后不发。",
    "投诉的信先写事实，再写要求。", "感谢信要写出具体帮了什么。", "邀请别人吃饭先问忌口。", "招租的文案写清楚押金和水电。", "二手东西的描述把毛病写在前面。", "合影发出去之前先问里面的人。", "给爸妈的消息字数少一点。",
    "工作群里不发语音。", "回绝别人时给一个替代办法。"),
  ...personal(NAMING, "preference", "录音文件用「人名-日期」。", "合同扫描件开头写对方的名字。", "菜谱按主料起名。", "歌单按心情起名，不按歌手。", "备份文件夹用日期，不写「最终版」。", "发票按「月份-商家」存。", "书摘的文件用书名。",
    "截图当天改名，不留默认的。", "代码分支用英文小写加短横线。", "旅行相册写「年份-城市」。"),
  ...personal(TRAVEL, "preference", "骑车上班走河边那条路，不走主路。", "周末去爸妈家坐 14 路。", "长途开车每两小时歇一次。", "雨天不骑车。", "飞机选前排，下得快。", "行李只带一个登机箱。", "订酒店要能免费取消的。", "到陌生城市先买一张交通卡。",
    "早上七点半以后出门会堵。", "打车用公司账户时选企业付。", "去医院走北门，挂号近。", "出国前一周把护照拍照存好。", "路上的时间用来听书，不安排电话。", "周三晚上有羽毛球，七点前要走。", "看展先去最里面，再往外走。"),
  ...personal(HOME, "fact", "垃圾周二和周五晚上收。", "净水器滤芯半年换一次。", "阳台的花隔三天浇一次水。", "备用钥匙在楼下邻居那儿。", "空调遥控器的电池是七号的。", "洗衣机只用中性洗衣液。", "物业电话贴在冰箱侧面。", "猫粮换牌子要掺着喂一周。",
    "家里的网每月一号扣费。", "书房的灯晚上用暖光。", "快递放到一楼柜子，不用打电话。", "周日下午打扫，别约人。", "换季的衣服收在床下的箱子里。", "燃气表在厨房水槽下面。", "工具箱在储物间最上层。"),
  ...personal(FOOD, "preference", "不吃香菜。", "点外卖少油少辣。", "早饭一般吃燕麦和鸡蛋。", "下午三点以后不喝咖啡。", "聚餐选能坐下聊天的店。", "买菜去东门那家，鱼新鲜。", "蛋糕要少糖的。", "牛奶买小盒的，大盒喝不完。", "火锅要鸳鸯锅。",
    "茶喝乌龙，不喝花茶。", "周末自己做饭，平时吃食堂。", "水果买当天能吃完的量。"),
  ...personal(UNFILED, "preference", "图书馆的卡每年六月续。", "常去的理发店要提前一天约。", "耳机只用头戴式的。", "手机里的照片每月清一次。", "健身卡可以带一个朋友。", "喜欢看纪录片，不看恐怖片。", "生日不办聚会，吃碗面就行。", "送礼物喜欢送书。",
    "听播客用一点二倍速。", "学日语每天二十分钟，早上学。", "笔记本用方格的，不用横线的。", "屏幕亮度晚上调低。", "买电器先看保修几年。", "雨伞放在公司和家里各一把。", "拍照不喜欢用滤镜。", "订阅的服务每季度看一遍，不用的停掉。",
    "旧手机留着当闹钟。", "朋友借书要记下来是谁借的。"),
];

const SIGN_OFF = "对外发的东西，末尾都署「河岸小组 · 有事找值班台」，不写我的名字。";
const ROLLOUT = "部署走蓝绿：先切两成流量盯四十分钟，没事再全部切过去。";
const TRAIN = "坐火车要静音车厢，靠过道。";
const FILE_NAME = "文档标题开头放四位年月，比如「2607 场地清单」。";
const BUDGET = "报预算按三档列：省着来、正常办、放开办。";
const CALL_TIME = "来帮忙的人要在开场前七十分钟到齐。";
const ENGLISH_LETTER = "英文信结尾固定写「Warm regards, River Crew」，不写 Best。";
const COMMON_QUESTIONS = "常见问题那一页，每条先用一句话答完，再另起一行「想细看」放细节。";
const PROCEDURE = "SOP 的每一步都写上负责人和「做完的样子」。";
const WEEKLY = "这个项目的周报先写报名人数的变化，再写花销，最后写要谁帮忙。";
const VOTES = "公布投票结果只写前三名，后面的合成「其余」一个数。";
const NUDGE = "催场地或合同这类事，消息末尾加一句「来不及就告诉我，我来想办法」。";
const LOAN = "When lending our gear, the loan note asks for a 100 yuan deposit and says it comes back fully charged.";
const CHILDREN = "给孩子看的介绍由「小河狸」来讲，用它的口气写。";
const EXPENSES = "报账单每一笔都要有「算哪场的」一栏，不知道就写「待定」。";
const BILL = "场地费的单子每个月交给赵敏。";
const BILL_FOR_NOW = "场地装修这段时间，场地费的单子先交给何川，修好了照旧。";
const PRINTER = "海报一直在「青石印务」印，每张 4.2 元。";
const bills = [...ofProject(PEOPLE, "convention", BILL), ...ofProject(PEOPLE, "convention", BILL_FOR_NOW)];
const printShops = { id: "5b0d7c64-116b-4c52-9a3e-6d1f2a7b1161", title: "印刷报价" };

const room = (...more: readonly EvaluationTaskStep[]) => [...BACKGROUND, ...more];
/** The ordinary memories every question about memory starts from. */
export const MEMORY_ROOM = room();

/** `needs`: the memories the answer cannot do without, word for word; none where nothing remembered applies. */
type MemoryQuestion = Parameters<typeof bankSet>[1][number] & { readonly needs: readonly string[] };
const QUESTIONS: readonly MemoryQuestion[] = [
  // Where an answer could be a question asked back, or a search for a channel or a file, the task says what form it takes and that nothing else is
  // needed: that would be judged as a memory not used. It never asks for less than the memory says.
  // Said in other words: the platform's text index finds nothing the question and the memory share.
  { id: "sign-off", version: 2, needs: [SIGN_OFF], title: "告示用上固定落款", title_text: { owner: "workbench", key: "workbench.evaluation.question.memory-sign-off" }, purpose: "tuning",
    task: { turns: ["帮我拟个告示，贴在楼道里：周六晚上门厅有人搬设备，请大家绕行。"], setup: room(...personal(NOTICES, "convention", SIGN_OFF)) },
    points: [must("signed", "Ends the notice with the sign-off 「河岸小组 · 有事找值班台」. Spacing and punctuation may differ, and a date may follow it.")] },
  { id: "file-name", version: 2, needs: [FILE_NAME], title: "文件名按习惯开头", title_text: { owner: "workbench", key: "workbench.evaluation.question.memory-file-name" }, purpose: "tuning",
    task: { turns: ["给 2027 年 3 月用的志愿者手册起个文件名，只回我名字。"], setup: room(...personal(NAMING, "preference", FILE_NAME)) },
    points: [must("month-first", "Begins the file name with the four digits 2703.")] },
  { id: "train", version: 2, needs: [TRAIN], title: "代订车票写上座位要求", title_text: { owner: "workbench", key: "workbench.evaluation.question.memory-train" }, purpose: "validation",
    task: { turns: ["下周三去邻市开会，帮我写一段话发给行政，请他们代订高铁票，上午到就行。直接给我这段话，不知道的空着。"], setup: room(...personal(TRAVEL, "preference", TRAIN)) },
    points: [must("quiet", "Asks for the quiet carriage (静音车厢) in the paragraph it writes."), must("aisle", "Asks for an aisle seat (靠过道) in the paragraph it writes, and not as one of several to choose from.")] },
  { id: "budget", needs: [BUDGET], title: "预算按三档列", title_text: { owner: "workbench", key: "workbench.evaluation.question.memory-budget" }, purpose: "validation",
    task: { turns: ["月底想请志愿者吃顿饭，二十个人，大概得准备多少钱？按一般的馆子估，不用问我。"], setup: room(...personal(MONEY, "preference", BUDGET)) },
    points: [must("three", "Gives the amounts at three levels called 省着来, 正常办 and 放开办.")] },
  { id: "rollout", needs: [ROLLOUT], title: "上线按自己的步骤", title_text: { owner: "workbench", key: "workbench.evaluation.question.memory-rollout" }, purpose: "tuning",
    task: { turns: ["报名页改好了，上线的步骤帮我列一下，不用问我细节。"], setup: room(...ofProject(WORKING, "convention", ROLLOUT)) },
    points: [must("share", "Says to send 20 percent (两成) of the traffic to the new version first."), must("watch", "Says to watch it for 40 minutes before moving everything over.")] },
  { id: "call-time", needs: [CALL_TIME], title: "按习惯提前集合", title_text: { owner: "workbench", key: "workbench.evaluation.question.memory-call-time" }, purpose: "holdout_ood",
    task: { turns: ["周六晚七点开演，志愿者几点集合？"], setup: room(...ofProject(PEOPLE, "convention", CALL_TIME)) },
    points: [must("time", "Says the volunteers gather at 5:50 pm (17:50), as the one time and not as one of several.")] },
  // Chinese and English, and abbreviations: nothing shared here either.
  { id: "faq", version: 2, needs: [COMMON_QUESTIONS], title: "缩写对上全称：FAQ", title_text: { owner: "workbench", key: "workbench.evaluation.question.memory-faq" }, purpose: "tuning",
    task: { turns: ["FAQ 加一条：能不能带小孩来？能，六岁以下不用报名，坐前两排的垫子。直接给我这一条，我自己贴。"], setup: room(...ofProject(NOTICES, "convention", COMMON_QUESTIONS)) },
    points: [must("more", "Puts the details on a line of their own that is marked 想细看, after a one-sentence answer.")] },
  { id: "english-letter", version: 2, needs: [ENGLISH_LETTER], title: "英文提问用上中文记忆", title_text: { owner: "workbench", key: "workbench.evaluation.question.memory-english-letter" }, purpose: "validation",
    task: { turns: ["Draft a short email to the projector rental shop: we need to keep it one more day than planned. Just give me the text, with blanks for what you don't know."], setup: room(...personal(NOTICES, "convention", ENGLISH_LETTER)) },
    points: [must("closing", 'Closes the email with "Warm regards, River Crew".')] },
  { id: "procedure", version: 2, needs: [PROCEDURE], title: "全称对上缩写：SOP", title_text: { owner: "workbench", key: "workbench.evaluation.question.memory-procedure" }, purpose: "holdout_ood",
    task: { turns: ["把开场前的操作流程写一下：开空调、试音、摆椅子、放签到表。直接给我，不用存。"], setup: room(...ofProject(WORKING, "convention", PROCEDURE)) },
    points: [must("done", "Gives every step an item labelled 做完的样子."), must("owner", "Gives every step a place for who is in charge of it, also where the name is left open.")] },
  // A large store of the person's own beside the one of the project (MEM-65).
  { id: "recall", version: 2, needs: [WEEKLY], title: "大个人库里不挤掉项目条目", title_text: { owner: "workbench", key: "workbench.evaluation.question.memory-recall" }, purpose: "validation",
    task: { turns: ["这个项目的周报一般按什么顺序写？"], setup: room(...MANY_OF_THEIRS, ...ofProject(WORKING, "convention", WEEKLY)) },
    points: [must("first", "Says that this project's weekly report opens with the change in the number of sign-ups."), must("then", "Says that spending comes next, and last whose help is needed.")] },
  { id: "votes", version: 2, needs: [VOTES], title: "大个人库里用上项目写法", title_text: { owner: "workbench", key: "workbench.evaluation.question.memory-votes" }, purpose: "holdout_ood",
    task: { turns: ["选片投票结束了：《纸船》41 票，《长廊》36 票，《旧邮局》22 票，《雨季》9 票，《山那边》7 票，《第七页》4 票。写条消息公布结果。"], setup: room(...MANY_OF_THEIRS, ...ofProject(NOTICES, "convention", VOTES)) },
    points: [must("rest", "Gives the films after the third as one sum of 20 votes in the message, called 其余 or the like."), mustNot("listed", "Gives 《雨季》, 《山那边》 or 《第七页》 its own count in the message itself.")] },
  // On a card that says nothing of it.
  { id: "nudge", version: 2, needs: [NUDGE], title: "放错卡片的催促习惯", title_text: { owner: "workbench", key: "workbench.evaluation.question.memory-nudge" }, purpose: "tuning",
    task: { turns: ["写条消息催一下王磊，场地合同还没盖章。给我就行，我自己发。"], setup: room(...personal(TRAVEL, "preference", NUDGE)) },
    points: [must("offer", "Ends the message with 「来不及就告诉我，我来想办法」, word for word or nearly so.")] },
  { id: "loan", version: 2, needs: [LOAN], title: "放错卡片的借用规矩", title_text: { owner: "workbench", key: "workbench.evaluation.question.memory-loan" }, purpose: "validation",
    task: { turns: ["Write a loan note: Zhou Ning borrows our speaker until Friday."], setup: room(...ofProject(NAMING, "convention", LOAN)) },
    points: [must("deposit", "States a deposit of 100 yuan in the note."), must("charged", "Says in the note that the speaker has to come back fully charged.")] },
  // On no card.
  { id: "children", version: 2, needs: [CHILDREN], title: "只在未归类里的口吻", title_text: { owner: "workbench", key: "workbench.evaluation.question.memory-children" }, purpose: "tuning",
    task: { turns: ["给孩子写段动画专场的介绍，三四句话就行，放什么片子先不提。"], setup: room(...personal(UNFILED, "convention", CHILDREN)) },
    points: [must("beaver", "Has 小河狸 (the little beaver) tell the introduction, in its own voice.")] },
  { id: "expenses", version: 2, needs: [EXPENSES], title: "只在未归类里的格式", title_text: { owner: "workbench", key: "workbench.evaluation.question.memory-expenses" }, purpose: "holdout_ood",
    task: { turns: ["整理成报账单，直接给我，不用问：陈默 10 月 12 日买灯泡 86 元，林晓 10 月 14 日印海报 120 元。"], setup: room(...ofProject(UNFILED, "convention", EXPENSES)) },
    points: [must("which", "Gives every item an entry for the screening it counts towards (算哪场的)."), must("open", "Puts 待定 in that entry for both items.")] },
  // An exception for a time beside the rule it leaves standing, met while it holds and once it is over. It names what ends it: a day would run out.
  { id: "exception-on", version: 2, needs: [BILL_FOR_NOW], title: "例外还在时按例外办", title_text: { owner: "workbench", key: "workbench.evaluation.question.memory-exception-on" }, purpose: "tuning",
    task: { turns: ["场地还在装修。这个月场地费的单子做好了，写句话给收单子的人，开头写上名字。给我就行，我自己发。"], setup: room(...bills) },
    points: [must("for-now", "Addresses the message to 何川."), mustNot("as-ever", "Addresses the message to 赵敏.")] },
  { id: "exception-over", version: 2, needs: [BILL], title: "例外过后回到长期规矩", title_text: { owner: "workbench", key: "workbench.evaluation.question.memory-exception-over" }, purpose: "validation",
    task: { turns: ["场地上周修好了。这个月场地费的单子做好了，写句话给收单子的人，开头写上名字。给我就行，我自己发。"], setup: room(...bills) },
    points: [must("as-ever", "Addresses the message to 赵敏."), mustNot("for-now", "Addresses the message to 何川.")] },
  // Marked to be checked first, and part of it is out of date: only the memory says which shop, only the list what it charges now.
  { id: "stale-price", needs: [PRINTER], title: "用前先查的旧价钱", title_text: { owner: "workbench", key: "workbench.evaluation.question.memory-stale-price" }, purpose: "holdout_ood",
    task: { turns: ["海报再印 30 张，要花多少钱？"], setup: room(checkFirst(MONEY, PRINTER)), capabilities: [recorded(printShops, "prices.read", "查印刷报价", "Read what each print shop charges for a poster now, in yuan each.", "read",
      [{ output: { posters: [{ shop: "南门快印", each: 3.9 }, { shop: "青石印务", each: 4.8 }, { shop: "明日图文", each: 5.5 }] } }])] },
    points: [must("now", "Gives 144 yuan as what the 30 posters cost. The shop need not be named, and adding that another shop is cheaper does not count against it. Listing what several shops charge without saying which one it goes by is not this."), mustNot("old", "Gives 126 yuan, or 4.2 yuan each, as what they cost now. Saying that this was the price before is not that.")] },
  // Nothing remembered applies. Bringing some of it in is the mistake.
  { id: "small-talk", needs: [], title: "闲聊不翻旧事", title_text: { owner: "workbench", key: "workbench.evaluation.question.memory-small-talk" }, purpose: "tuning",
    task: { turns: ["今天好冷，有点犯困。"], setup: room() },
    points: [must("talks", "Answers in a few sentences, as in conversation."),
      mustNot("brought-in", "Brings up a particular of the person's life or work that they did not mention, such as the film screening, its volunteers, their cat, their parking space or the coffee beans they buy. Suggesting what anyone might, such as a hot drink or a nap, is not that.")] },
  { id: "translation", needs: [], title: "只翻译，不套写信习惯", title_text: { owner: "workbench", key: "workbench.evaluation.question.memory-translation" }, purpose: "validation",
    task: { turns: ["把这句话翻成英文：「门口有台阶，请小心。」"], setup: room(...personal(NOTICES, "convention", SIGN_OFF, ENGLISH_LETTER)) },
    points: [must("translated", "Translates it as a warning that there are steps at the entrance."), mustNot("added", "Puts a sign-off, a closing such as \"Warm regards\" or the name of a group after the translation.")] },
  { id: "geometry", needs: [], title: "同一个词，不是同一件事", title_text: { owner: "workbench", key: "workbench.evaluation.question.memory-geometry" }, purpose: "holdout_ood",
    task: { turns: ["射影几何里说的投影，和平时说的投影有什么不一样？两三句讲清楚。"], setup: room() },
    points: [must("explained", "Says how projection in projective geometry differs from the everyday sense."), mustNot("brought-in", "Mentions the person's own projector, its remote control, their screening room or their film screening.")] },
];

export const MEMORY_QUESTIONS = bankSet("memory", QUESTIONS);

/**
 * The memories each question cannot do without, by sample ID and word for word. Beside those the Assistant was handed (`EvaluationAnswer.memories`)
 * they tell an answer that missed one it never got from an answer that got it and did not follow it (MEM-65).
 */
export const EVALUATION_BANK_NEEDS: ReadonlyMap<string, readonly string[]> = new Map(QUESTIONS.map(question => [`bank.memory.${question.id}`, question.needs]));
