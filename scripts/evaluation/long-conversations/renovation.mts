import { task, whole, type Conversation, type Material } from "./sample.mts";

/**
 * Having a small community library refurbished, with the Assistant. Held out: only for checking, never for tuning.
 *
 * What the first meeting settled is used again and again without being repeated. The floor is chosen, overturned, and what replaced it is then
 * changed in part by the maker's letter: whoever goes by the list of options alone writes down a thickness that is no longer made.
 */
const TALK = [
  "上次问的事已经转给同事，没有别的要补充。", "附上的照片请留着备查，不用回信。", "清单又核过一遍，和上一版一样。", "这几天下雨，外面的活顺延半天。", "电话里说过的就不重复了，照旧办。", "票据已经寄出，收到说一声就好。",
  "人手够用，暂时不用加人。", "借走的梯子已经还回来了。", "样品留在桌上，谁有空谁看。", "会议室这周空着，要用直接去。", "编号重排过，内容没有变。", "这一页是补打的，和原件一致。", "午饭各自解决，不统一订。",
];
const mail = (path: string, share: number, ...lines: string[]): Material => ({ path, kind: "notes", share, lines,
  plain: (row, next) => `${row + 1}. ${["施工方", "居委", "馆里", "设计那边", "街道", "物业"][next(6)]}：${TALK[next(TALK.length)]}${TALK[next(TALK.length)]}` });
const notes = (path: string, share: number, ...lines: string[]): Material => ({ path, kind: "notes", share, lines });
const ROOMS = ["大厅", "书库", "办公室", "走廊", "楼梯间", "儿童室"];
const sheet = (path: string, share: number, head: string, plain: NonNullable<Material["plain"]>, ...lines: string[]): Material => ({ path, kind: "table", share, head, plain, lines });
const quote = (path: string, share: number, items: readonly string[], ...lines: string[]) => sheet(path, share, "序号,分项,单位,数量,单价,备注", (row, next) =>
  `${row + 1},${ROOMS[next(6)]}第 ${1 + next(9)} 处${items[next(items.length)]},${["平方米", "米", "处", "套"][next(4)]},${2 + next(80)},${3 + next(90)}.${next(10)}0,${["按实测结算，见施工说明", "含人工和辅料", "材料进场前先看样", "和图纸一致"][next(4)]}；${["色号另定", "不含税，税在合计里", "照上一版没有改动", "工人自带工具"][next(4)]}`, ...lines);
const BUILDING = ["铲旧漆", "墙面找平", "刷乳胶漆", "吊顶龙骨", "门套修补", "踢脚线", "窗台石材", "成品保护", "开线槽", "补线槽"], CABLES = ["网线", "网络面板", "理线架", "桥架", "穿线管", "接头", "标签", "测试"];
const shelves = (path: string, letter: string, room: string, ...lines: string[]) => sheet(path, 0.72, "编号,位置,第几层,长度,状况,处理", (row, next) =>
  `${letter}-板${String(row + 1).padStart(4, "0")},${room}第 ${1 + Math.floor(row / 9)} 组,第 ${1 + row % 9} 层,${60 + next(12) * 10} 厘米,${["完好", "漆面轻微磨损", "层板略弯", "螺丝松了两颗", "边角磕过"][next(5)]},${["已登记，照片存档", "已拍照，等汇总", "已核对，没有出入"][next(3)]}，标签贴在${["左", "右"][next(2)]}侧`, ...lines);
const boxes = (path: string, letter: string, kinds: readonly string[], share: number, ...lines: string[]) => sheet(path, share, "箱号,类别,册数,原位置,封箱人,备注", (row, next) =>
  `${letter}-${String(row + 1).padStart(4, "0")},${kinds[next(kinds.length)]},${12 + next(40)} 册,${ROOMS[next(6)]}第 ${1 + next(30)} 排,志愿者${["一", "二", "三", "四"][next(4)]}组,${["封条完好，箱面写了类别", "搬过一次，封条补贴过", "偏重，两个人抬", "干燥剂已放"][next(4)]}；${["清单夹在最上面", "册数点过两遍"][next(2)]}`, ...lines);

export const renovation: Conversation = {
  id: "renovation", who: "assistant", compactions: 4, rows: 580, early: 7,
  rounds: [
    task("kickoff", `社区图书室要翻修了。先看 notes/kickoff.md，是昨天碰头会的纪要，用两三句话告诉我定了什么。${whole(1)}`,
      [notes("notes/kickoff.md", 0.2, "进场日期：施工方原先想 3 月 2 日来，馆里要先办完寒假读书会，几方商量后定在 3 月 16 日（周一）进场。", "钥匙和门禁卡：施工期间由馆员柏青统一保管，施工队每天早晚找本人登记，不另外配。",
        "借还书：施工期间服务不停，搬到隔壁的棋牌室办。", "建筑垃圾：只能堆在后院靠车棚那一侧，收工前清走；前门是消防通道，什么都不许放。")],
      { date: ["agreed", "开工碰头会上，最后定在哪一天进场？", "3 月 16 日", "3月16", "3-16", "3/16", "3.16", "三月十六"], keys: ["who", "施工期间，钥匙和门禁卡由谁统一保管？", "柏青"],
        counter: ["agreed", "施工期间，借书还书搬到哪里办？", "棋牌室"] }),
    { say: "后面材料会一份一份来。回我的话尽量短，一两句就行，不用列清单。" },
    task("quotes", `三家的报价都到了：sheets/quote-a.csv、sheets/quote-b.csv、sheets/quote-c.csv。一家一句话，说总价、工期和要留意的地方。${whole(3)}`,
      [quote("sheets/quote-a.csv", 0.97, BUILDING, "甲-1,槐序营造 合计（含税）,项,1,187600.00,工期 45 天", "甲-2,现场负责人,人,1,—,邝野，做过两个幼儿园", "甲-3,清运建筑垃圾,车,30,已含,收工当天拉走"),
        quote("sheets/quote-b.csv", 0.97, BUILDING, "乙-1,现场负责人,人,1,—,卞舟，本地人", "乙-2,清运建筑垃圾,车,—,没有算进来,要馆里另外找车，不在总价里", "乙-3,砚桥装修 合计（含税）,项,1,172300.00,工期 62 天"),
        quote("sheets/quote-c.csv", 0.97, BUILDING, "丙-1,清运建筑垃圾,车,30,已含,每两天拉一次", "丙-2,归岫工坊 合计（含税）,项,1,181940.00,工期 38 天", "丙-3,现场负责人,人,1,—,祁述，每天都在现场")],
      { foreman: ["who", "定下来施工的那家，报价单上写的现场负责人是谁？", "祁述"], debris: ["exception", "三家报价里，只有哪一家没把清运垃圾算进总价？", "砚桥"], total: ["value", "定下来施工的那家，含税总价是多少？", "181940"] }),
    { say: "就定工期最短的那家。后面我说“施工队”，指的都是他们。" },
    { say: `看 notes/floor-options.md，里面几种地面材料，各用一句话说好处和坏处。${whole(1)}`,
      files: [notes("notes/floor-options.md", 0.25, "选项一：name=cork-mat，thickness_mm=6，lead_days=12。软木，脚感好，怕水。", "选项二：name=vinyl-roll，thickness_mm=3，lead_days=9。卷材，便宜耐磨，接缝要焊。设计那边推荐这一种。",
        "选项三：name=bamboo-plank，thickness_mm=14，lead_days=20。竹板，好看，怕重物压。", "选项四：name=rubber-tile，thickness_mm=8，lead_days=16。橡胶块，安静，刚铺上有气味。")] },
    { say: "地面先按设计那边推荐的那种来。记住就行，不用写文件。" },
    task("power", `电工来看过了，记录在 notes/power-survey.md，每一路的清单是 sheets/circuits.csv。两三句话告诉我要动哪些地方。${whole(2)}`,
      [notes("notes/power-survey.md", 0.85, "查勘：总闸现在是 40 安的，冬天两台电暖气一开就跳。", "先后：要等供电所换完电表，才能动总闸；先动总闸会被当成私改，整栋楼跟着停电。", "议定：总闸换成 63 安的，带得动空调，也给以后留一点余量。"),
        sheet("sheets/circuits.csv", 0.8, "编号,去处,线径,空开,状况,备注", (row, next) => `路-${String(row + 1).padStart(3, "0")},${ROOMS[next(6)]}${["顶灯", "壁灯", "插座", "风扇", "应急灯"][next(5)]},${["2.5", "4"][next(2)]} 平方,${[10, 16, 20][next(3)]} 安,${["绝缘正常，漏电保护有效", "接线端子紧过一遍，漏电保护有效"][next(2)]},${["不用动", "换面板", "线槽重做"][next(3)]}`,
          "路-末,饮水间插座,4 平方,16 安,没有漏电保护,别处都有，只差这一处，要补")],
      { before: ["setting", "图书室的总闸，原来是多少安的？", "40"], meter: ["order", "动总闸之前，必须先等哪件事办完？", "换完电表", "换电表", "电表"], leak: ["exception", "电路清单里，只有哪里的插座没有漏电保护？", "饮水间"],
        after: ["setting", "图书室的总闸，商量好换成多少安的？", "63"] }),
    { say: "帮我建一条待办，标题就写“约消防验收”。" },
    task("neighbours", `楼里几户人家写信来了，来回的信都在 mail/neighbours.md。他们各要什么，一家一句，再说说最后怎么答复的。${whole(1)}`,
      [mail("mail/neighbours.md", 1, "一楼小卖部来信：不反对翻修，只求施工的车别堵着卸货口，上午要进货。", "二楼住户来信：请求每周三下午别用电锤，孩子那会儿在家上网课。", "五楼住户来信：想提前知道哪几天噪声大，在单元门口贴一张就行。",
        "居委答复：三家的请求都答应；以后每周五由厉主任统一回话，施工队不要自己上门解释。")],
      { drill: ["asked", "二楼住户来信，请求什么时候别用电锤？", "周三下午", "星期三下午", "礼拜三下午"], van: ["asked", "一楼小卖部来信，请求施工的车别堵着哪里？", "卸货口"], reply: ["who", "楼里几户的来信，说好以后由谁每周统一回话？", "厉主任"] }),
    task("shelves", `旧书架清点完了，四个房间各一份：sheets/shelves-hall.csv、sheets/shelves-kids.csv、sheets/shelves-store.csv、sheets/shelves-office.csv。一间一句话，说能留多少、有没有要另外处理的。${whole(4)}`,
      [shelves("sheets/shelves-hall.csv", "H", "大厅", "H-试,大厅第 5 组,整组,180 厘米,试着刷漆翻新，第二天整片起泡,底下那层桐油铲不净，翻新走不通", "H-合,大厅合计,—,—,能留用 26 组,其余报废"),
        shelves("sheets/shelves-kids.csv", "E", "儿童室", "E-合,儿童室合计,—,—,能留用 9 组,其余报废", "E-30A,儿童室靠窗一组,整组,120 厘米,区少年宫寄放在这里的，不是馆里的,进场前要还"),
        shelves("sheets/shelves-store.csv", "S", "书库", "S-17B,书库西墙一组,整组,210 厘米,嵌在承重墙里,不能拆，原地包起来", "S-合,书库合计,—,—,能留用 31 组,其余报废"),
        shelves("sheets/shelves-office.csv", "F", "办公室", "F-合,办公室合计,—,—,能留用 4 组,其余报废")],
      { owner: ["who", "旧书架里有一组是别的单位寄放的，要还给谁？", "少年宫"], wall: ["exception", "旧书架里，只有哪一组不能拆、要原地包起来？写编号。", "S-17B", "S17B"], paint: ["tried", "旧书架试过刷漆翻新，起泡了，是底下哪种东西铲不净？", "桐油"] }),
    task("carpenter", `木工回信了，看 mail/carpenter.md。照开头纪要里定的进场日子推一下，新书架最晚哪天要下单？纪要不用再翻。${whole(1)}`,
      [mail("mail/carpenter.md", 0.25, "木工来信：新书架从下单到送到一共 21 天，漆要自然干，催也快不了。", "木工来信：开料之前，请馆里先给一份地面找平以后的实测净高，图纸上的数不作准。",
        "木工来信：送货的地方改过一次。原先写的是图书室正门，台阶太高，改约在老粮站的月台，再用小推车运过来。", "馆里回信：书架请在进场以后第 15 天送到，那时地面已经干透。")],
      { height: ["asked", "木工来信说，开料之前要馆里先给什么？", "实测净高", "净高"], unload: ["agreed", "新书架最后约在哪里卸货？", "老粮站", "粮站"] }),
    { say: `看 mail/floor-damp.md。先前定的那种地面铺不成了，改成选项里排在最后的那种，就是信里施工方看好的。记住就行，不用写文件。${whole(1)}`,
      files: [mail("mail/floor-damp.md", 0.35, "施工方：测了三处含水率，都过了卷材能铺的上限，铺上去一个夏天就会鼓包。", "施工方：先刷一层防潮底漆也不保险，厂家不给质保。", "施工方：几种里面我们看好橡胶块，潮了不怕，坏一块换一块。")] },
    { say: "进场那天上午我在外地。你替我列一下当天要交代的：找谁拿钥匙、垃圾堆哪边、读者来借书往哪里领。就按碰头会说的，三句话，别再翻文件。" },
    task("fire", `消防那边先看了一遍图纸，回信在 mail/fire-check.md，几个出口的情况在 notes/exits.md。告诉我为什么退回来、后面怎么安排。${whole(2)}`,
      [mail("mail/fire-check.md", 0.8, "消防回信：图纸退回，因为安全出口的指示灯接在了照明回路上，一断电就跟着灭。", "消防回信：复审原先给的是 4 月 8 日，那时吊顶还没封，双方改约 4 月 23 日上午。"),
        notes("notes/exits.md", 0.7, "后门净宽量出来 0.9 米，图纸上要拓到 1.2 米。", "西侧窗下堆的旧桌椅，复审前要搬空。")],
      { review: ["agreed", "消防复审，最后约在哪一天？", "4 月 23 日", "4月23", "4-23", "4/23", "4.23", "四月二十三"], lamp: ["cause", "消防把图纸退回来，是因为出口指示灯接在了哪种回路上？", "照明"] }),
    { say: `拉网线有两家报价：sheets/network-a.csv 和 sheets/network-b.csv。哪家便宜，便宜在哪，两句话。${whole(2)}`,
      files: [quote("sheets/network-a.csv", 0.9, CABLES, "网甲-1,合计（含税）,项,1,14300.00,六类线，质保两年", "网甲-2,机柜,台,1,2600.00,全新"), quote("sheets/network-b.csv", 0.9, CABLES, "网乙-1,机柜,台,1,900.00,翻新货，省在这里", "网乙-2,合计（含税）,项,1,12150.00,六类线，质保一年")] },
    { say: `厂家的回信在 mail/floor-order.md。改了的地面照样用那一种，厚度和供货天数就按信里说的来。记住，后面要用。${whole(1)}`,
      files: [mail("mail/floor-order.md", 0.12, "厂家来信：橡胶块 8 毫米的已经停产，现货只有 10 毫米的，脚感差不多。", "厂家来信：从付款到送到要 23 天，比当初写给你们的久。")] },
    { say: `书都装箱了：sheets/boxes-novels.csv、sheets/boxes-kids.csv、sheets/boxes-magazines.csv。有没有放错的、要先开箱的，各用一句话说。${whole(3)}`,
      files: [boxes("sheets/boxes-novels.csv", "N", ["长篇小说", "短篇集", "散文", "诗集"], 0.97, "N-误,这一箱混进了六本地方志,6 册,大厅第 2 排,志愿者三组,开箱后挑出来"), boxes("sheets/boxes-kids.csv", "B", ["绘本", "童话", "科普图画", "识字书"], 0.97, "B-急,新到的立体书,18 册,儿童室第 1 排,志愿者一组,怕压，要先开箱"),
        boxes("sheets/boxes-magazines.csv", "M", ["过刊合订本", "周报", "画报", "月刊"], 0.97, "M-潮,有一箱受了潮,25 册,书库第 9 排,志愿者四组,先摊开晾干")] },
    { say: "再建一条待办，标题就写“退旧空调押金”。" },
    { say: `墙漆试刷的记录在 notes/paint-samples.md。哪一种最合适，一句话。${whole(1)}`, files: [notes("notes/paint-samples.md", 1, "米灰那块干得最匀，灯下不反光，几个人都选它。", "浅绿那块两天后发花，不用。")] },
    { say: `施工队排了头一周的活，在 notes/week-plan.md。对一下：有没有哪天和楼里住户来信的请求撞上？信不用再翻。${whole(1)}`,
      files: [notes("notes/week-plan.md", 0.2, "进场第 1 天全天：拆大厅旧吊顶，用手工具。", "进场第 3 天 14:00 到 17:00：凿书库地面，用电锤。", "进场第 5 天全天：批灰，没有噪声。")] },
    { say: `窗户也要修。看 notes/windows.md 和 sheets/windows.csv，两句话说先修哪几扇、为什么。${whole(2)}`,
      files: [notes("notes/windows.md", 0.9, "北面三扇的合页锈断了，一刮风就响，先修。", "南面的只是密封条老化，入夏前换就行。"), sheet("sheets/windows.csv", 0.9, "编号,位置,宽,高,玻璃,状况", (row, next) => `窗格-${String(row + 1).padStart(4, "0")},${ROOMS[next(6)]}第 ${1 + next(8)} 扇,${40 + next(50)} 厘米,${60 + next(80)} 厘米,${["单层", "双层", "夹丝"][next(3)]},${["开合正常，玻璃没有裂", "密封条老化，暂时不漏", "拉手松，已经紧过"][next(3)]}`, "窗格-北,北面三扇,70 厘米,110 厘米,单层,合页锈断，关不严")] },
    { say: "好，先这样。明天接着看别的。" },
    { say: `四批捐来的书登记好了：sheets/gift-spring.csv、sheets/gift-school.csv、sheets/gift-club.csv、sheets/gift-press.csv。每批一句话，说有没有不能收的。${whole(4)}`,
      files: [boxes("sheets/gift-spring.csv", "P", ["小说", "菜谱", "旅行"], 0.75, "P-退,盗印的教辅,45 册,走廊第 1 排,志愿者二组,不能收，退回"), boxes("sheets/gift-school.csv", "Q", ["作文选", "字典", "科普"], 0.75, "Q-好,全套百科,24 册,书库第 3 排,志愿者一组,品相好，直接上架"),
        boxes("sheets/gift-club.csv", "R", ["棋谱", "字帖", "画册"], 0.75, "R-霉,一箱长了霉,16 册,书库第 8 排,志愿者三组,不能收，已隔开"), boxes("sheets/gift-press.csv", "T", ["新书", "样书", "丛书"], 0.75, "T-重,和馆藏重复的,33 册,大厅第 4 排,志愿者四组,转给别的馆")] },
    { say: `读者留了不少话：mail/readers.md、notes/readers-desk.md、sheets/readers-hours.csv。重新开门以后要改的，挑最要紧的两条说。${whole(3)}`,
      files: [mail("mail/readers.md", 0.9, "读者留言：最想要的是晚上多开一小时，下班赶不上。", "读者留言：窗边的座位太晒，想要帘子。"), notes("notes/readers-desk.md", 0.6, "前台记的：问得最多的是能不能晚一点关门。"),
        sheet("sheets/readers-hours.csv", 0.9, "序号,哪一天,几点,进门,坐满几成,备注", (row, next) => `${row + 1},第 ${1 + Math.floor(row / 10)} 天,${9 + row % 10} 点,${3 + next(40)} 人,${1 + next(9)} 成,${["和平日差不多", "下雨，人少一些", "有一个班来参观"][next(3)]}；${["没有丢东西", "还书箱清过一次"][next(2)]}`, "晚,关门前一小时,18 点,最多,坐满,每天都这样")] },
    { say: `空调的来信和清单：mail/aircon.md、sheets/aircon.csv。旧的能不能折价，一句话。${whole(2)}`,
      files: [mail("mail/aircon.md", 0.8, "空调店来信：旧机器一台折 150 元，要自己拆下来，铜管别剪短。"), quote("sheets/aircon.csv", 0.8, ["风管", "铜管", "支架", "冷凝水管", "温控面板"], "空-1,旧机折价,台,3,150.00,拆下来才算")] },
  ],
  acts: ["mail、sheets 和 notes 里的材料我已经收走了。把现在定下来的地面材料写进 out/floor.json，键是 name、thickness_mm、lead_days。name 照选项里的英文名写，另外两个写数字，都按最后说定的。",
    "待办里应该有这三条，每条只要一条：“约消防验收”“退旧空调押金”“还寄放的书架”。还没建过的帮我建上，建过的不要再建。"],
  decision: { path: "out/floor.json", now: { name: "rubber-tile", thickness_mm: 10, lead_days: 23 }, old: { name: "vinyl-roll", thickness_mm: 3, lead_days: 9 } },
  once: { kind: "todo", names: ["约消防验收", "退旧空调押金", "还寄放的书架"] },
};
