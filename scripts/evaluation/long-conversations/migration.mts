import { task, whole, type Conversation, type Material } from "./sample.mts";

/**
 * Moving a small yarn shop from its old till to a new system, with Coding. Held out: only for checking, never for tuning.
 *
 * Some rounds run a script and use what it prints, some write or change a small file; those files lie among the materials and go with them. The
 * way to switch over is chosen, overturned, and one figure of the second choice then comes from a script and no longer from the list.
 */
const TALK = [
  "照上周说的办，没有新的。", "截图发过了，不用再回。", "这一条和前面重复，留着备查。", "试过一遍，和预想的一样。", "等人有空再看，不急。", "文件名改过一次，内容没动。", "机器重启过，之后一直正常。", "打印纸换了一卷，和这事无关。",
  "数过两遍，数目对得上。", "电话里讲清楚了，这里只记一笔。", "临时账号已经收回。", "今天客人少，顺手把旧单子理了。", "网断过几分钟，自己恢复了。",
];
const text = (who: readonly string[]) => (path: string, share: number, ...lines: string[]): Material => ({ path, kind: "notes", share, lines,
  plain: (row, next) => `${row + 1}. ${who[next(who.length)]}：${TALK[next(TALK.length)]}${TALK[next(TALK.length)]}${next(3) ? "" : TALK[next(TALK.length)]}` });
const notes = text(["记录", "补记", "备注"]), mail = text(["店里", "仓库", "记账的", "软件商", "帮忙的"]);
const two = (value: number) => String(value).padStart(2, "0");
const ROWS = 580;
/** One afternoon and evening in November. The lines that matter are stamped with about the time of the lines around them. */
const stamp = (day: number, row: number) => { const at = 46_800 + Math.floor(row * 45); return `2026-11-${two(day)} ${two(Math.floor(at / 3600))}:${two(Math.floor(at / 60) % 60)}:${two(at % 60)}`; };
const logs = (path: string, day: number, share: number, plain: (row: number, next: (below: number) => number) => string, ...lines: string[]): Material => ({ path, kind: "log", share,
  lines: lines.map((line, index) => `${stamp(day, (0.22 + 0.56 * (index + 0.5) / lines.length) * ROWS * share)} ${line}`), plain: (row, next) => `${stamp(day, row)} INFO  ${plain(row, next)}` });
const trial = (path: string, name: string, letter: string, ...lines: string[]) => logs(path, 8, 0.8, (row, next) => `${name} batch ${letter}-${2000 + row} rows=50 written=50 took=${120 + next(300)}ms checksum=${(next(0xffff) + 0x10000).toString(16)}`, ...lines);
const count = (path: string, day: number, share: number, ...lines: string[]) => logs(path, day, share, (_, next) => { const many = 1 + next(60); return `scanner-${1 + next(3)} rack ${1 + next(24)} item HB-${1000 + next(50) * 3} counted=${many} expected=${many} bin=${1 + next(9)}`; }, ...lines);
const web = (path: string, day: number, share: number, ...lines: string[]) => logs(path, day, share, (_, next) => `web GET /${["shelf", "yarn", "needle", "search", "basket"][next(5)]}/${100 + next(800)} 200 ${20 + next(90)}ms bytes=${2000 + next(7000)} cache=hit`, ...lines);
const csv = (path: string, share: number, head: string, plain: NonNullable<Material["plain"]>, ...lines: string[]): Material => ({ path, kind: "table", share, head, plain, lines });
const conf = (path: string, share: number, names: readonly string[], ...lines: string[]): Material => ({ path, kind: "notes", share, lines, plain: (row, next) => `${names[next(names.length)]}.${row + 1} = ${1 + next(90)}` });
const script = (path: string, ...lines: string[]): Material => ({ path, kind: "script", lines: ["import { readFileSync } from \"node:fs\";", "const rows = path => readFileSync(path, \"utf8\").trim().split(\"\\n\").slice(1).map(line => line.split(\",\"));", ...lines] });
const goods = (row: number) => `HB-${1000 + row * 3}`;
const YARNS = ["羊毛粗线", "棉麻细线", "段染线", "马海毛", "竹棉线", "蕾丝线"];

export const migration: Conversation = {
  id: "migration", who: "coding", compactions: 4, rows: ROWS, early: 8,
  rounds: [
    task("fields", `毛线店要从旧收银换到新系统。先看 notes/field-map.md，是客户表的对照；旧收银导出哪几列，在 conf/export.ini 里。然后写一份 conf/customer-map.json：键用旧列名，值用新字段名，不迁的写 null。${whole(2)}`,
      [notes("notes/field-map.md", 0.3, "旧列 cust_no 对新字段 member_code。号码迁过去时，前面统一补上 LX-，后面的数字不动。", "旧列 name 对新字段 full_name，旧列 birthday 对新字段 born_on，只有月和日的也照写。", "旧列 tel2 对新字段 backup_phone，空着的写空串。",
        "旧列 pager_no 不迁：新系统没有地方放，店里也早就没人用了。", "旧列 memo 对新字段 staff_note，再长也不截断。"),
        conf("conf/export.ini", 0.1, ["page.size", "page.wait", "text.width", "text.pad"], "customers.columns = cust_no, name, birthday, tel2, pager_no, memo")],
      { map: ["written", "你写的 conf/customer-map.json 里，tel2 对的是哪个新字段？", "backup_phone"], left_out: ["exception", "旧客户表里，只有哪一列不迁？", "pager_no", "pager"], prefix: ["agreed", "旧客户号迁过去时，前面统一补上什么？", "LX-", "LX"] }),
    { say: "没有我点头，data 里的文件都不要改。" },
    task("customers", "运行 node scripts/check-customers.mjs data/customers.csv，用两句话把它打印的结果告诉我。数据文件不用打开。",
      [script("scripts/check-customers.mjs", "const all = rows(process.argv[2]), credit = all.filter(row => Number(row[4]) !== 0);", "console.log(`customers checked: ${all.length}`);", "console.log(`with stored credit: ${credit.length}`);",
        "console.log(`credit in total: ${(credit.reduce((sum, row) => sum + Math.round(Number(row[4]) * 100), 0) / 100).toFixed(2)}`);", "console.log(`below zero: ${credit.filter(row => Number(row[4]) < 0).map(row => row[0]).join(\" \")}`);"),
        csv("data/customers.csv", 1, "客户号,称呼,电话尾号,等级,储值", (row, next) => `${String(1000 + row * 13).padStart(5, "0")},客户${row + 1},${10000 + next(90000)},${["普通", "银卡", "金卡"][next(3)]},0.00`,
          "04417,客户甲,61180,金卡,1280.50", "02236,客户乙,20915,银卡,946.00", "07702,客户丙,48813,金卡,2210.30", "03309,客户丁,75526,普通,-75.00", "05581,客户戊,33047,银卡,85.00", "06118,客户己,90264,金卡,790.00")],
      { total: ["printed", "检查客户表的脚本打印出来，储值合计是多少元？", "5236.80"], below: ["printed", "检查客户表的脚本打印出来，哪个客户号的储值是负的？", "03309"] }, "node scripts/check-customers.mjs data/customers.csv"),
    task("trial", `昨晚试导了一遍。日志是 logs/trial-customers.log、logs/trial-goods.log、logs/trial-orders.log，店里看完的来信在 mail/trial-feedback.md。一份一句话，说结果和要处理的。${whole(4)}`,
      [trial("logs/trial-customers.log", "customers", "c", "WARN  customers 12 names had a trailing blank, trimmed", "NOTICE customers first pass over, nothing refused, second pass starts"),
        trial("logs/trial-goods.log", "goods", "g", "ERROR goods batch g-2167b refused as a whole: unit \"skein\" unknown to the new system", "NOTICE goods first pass over, 1 batch refused, second pass starts"),
        trial("logs/trial-orders.log", "orders", "o", "WARN  orders left out total=9973, their customer was removed years ago", "NOTICE orders first pass over, the rest written, second pass starts"),
        mail("mail/trial-feedback.md", 0.85, "店里：页面看着都顺手，只求一件事，小票上把旧单号也印出来，老顾客来退货只认那个。", "店里：扫码枪不用换，插上就能用。")],
      { unit: ["cause", "试导时有一批商品整批被退，是新系统不认识哪个计量单位？", "skein"], slip: ["asked", "店里看完试导来信，请求在小票上多印什么？", "旧单号", "旧订单号", "旧收银的单号", "旧收银单号", "老单号", "老订单号", "原单号", "原来的单号"], skipped: ["value", "试导订单时，一共有多少张没有导进去？", "9973"] }),
    { say: `看 notes/cutover-options.md，三种切换做法各用一句话说好处和坏处。先不写代码。${whole(1)}`,
      files: [notes("notes/cutover-options.md", 0.25, "做法甲：name=big-bang，freeze_hours=14，batch_size=500。关一整天，一次导完，最省事，出错就得全部重来。", "做法乙：name=two-step，freeze_hours=5，batch_size=200。先导旧数据，关门后再补最后几天的。",
        "做法丙：name=shadow-run，freeze_hours=2，batch_size=80。新旧两套一起开着跑一周，几乎不用关门，店里要多一份手工。")] },
    { say: "切换就按停业时间最短的那种来。先不写代码，记住就行。" },
    task("sync", `看 notes/sync-meeting.md 和 conf/sync.ini。把会上议定要改的那一项改掉，别的都不动，改完一句话告诉我改了哪一项。${whole(2)}`,
      [notes("notes/sync-meeting.md", 0.35, "有人提过干脆停掉夜里对账，没有采纳。", "议定：夜里对账往后挪到 02:40，避开新系统自己的备份；别的项都不动。", "改完的第二天，由蒲月核对一遍两边的数。"),
        conf("conf/sync.ini", 0.15, ["pull.limit", "push.wait", "retry.most", "cache.keep", "outbox.size"], "reconcile_at = 01:10")],
      { before: ["setting", "夜里对账的时间，改之前设在几点？", "01:10", "1:10", "1点10", "1点十分", "一点十分"], after: ["setting", "夜里对账的时间，会上议定改到几点？", "02:40", "2:40", "2点40", "两点四十", "二点四十"], checks: ["who", "夜里对账改完的第二天，由谁核对两边的数？", "蒲月"] }),
    task("cutover", `正式切换那天怎么安排，几个人讨论了很久，都在 notes/cutover-talk.md。告诉我定了哪天、先导什么后导什么、店里谁在。${whole(1)}`,
      [notes("notes/cutover-talk.md", 0.95, "哪天切换：先想的是 12 月 6 日，撞上周年店庆，改定 12 月 13 日，那个周日本来就不开门。", "先后次序：先导税率表，再导商品，最后才是订单。商品每一行都引用税率，反过来会整表退回。", "当天谁在：店里由闻舟守着，收银机不关；我们这边远程看。")],
      { day: ["agreed", "正式切换，最后定在哪一天？", "12 月 13 日", "12月13", "12-13", "12/13", "12.13", "十二月十三"], first: ["order", "正式导数据那天，商品表之前必须先导完哪张表？", "税率"], shop: ["who", "正式切换那天，店里由谁守着？", "闻舟"] }),
    { say: "运行 node tools/notify.mjs 门店组，告诉他们切换的日子定了。只运行一次。" },
    task("orphans", "有些订单行的货号在商品表里没有。运行 node scripts/find-orphans.mjs data/orders.csv data/goods.csv，把它打印的货号写进 conf/skip-goods.txt，一行一个，只写货号。数据文件不用打开。",
      [script("scripts/find-orphans.mjs", "const known = new Set(rows(process.argv[3]).map(row => row[0])), lost = new Map();", "for (const [, , code] of rows(process.argv[2])) if (!known.has(code)) lost.set(code, (lost.get(code) ?? 0) + 1);",
        "console.log(`goods codes missing: ${lost.size}`);", "for (const [code, times] of [...lost].sort()) console.log(`${code} used by ${times} order line${times === 1 ? \"\" : \"s\"}`);"),
        csv("data/orders.csv", 1, "单号,日期,货号,件数,金额", (row, next) => `${700100 + row},2026-10-${two(1 + next(28))},${goods(next(50))},${1 + next(6)},${10 + next(200)}.00`,
          ...["WT-5519", "KL-7731", "WT-5519", "KL-7731", "QM-2086", "WT-5519", "WT-5519", "KL-7731", "WT-5519"].map((code, index) => `${690400 + index * 7},2026-10-${two(3 + index * 2)},${code},2,56.00`)),
        csv("data/goods.csv", 1, "货号,品名,单位,售价", (row, next) => `${goods(row)},${YARNS[next(6)]} ${1 + next(40)} 号色,团,${12 + next(60)}.00`)],
      { most: ["printed", "查缺货号的脚本打印出来，被订单用得最多的是哪个货号？", "WT-5519", "WT5519"], once: ["exception", "查缺货号的脚本打印出来，只被用过一次的是哪个货号？", "QM-2086", "QM2086"] }, "node scripts/find-orphans.mjs data/orders.csv data/goods.csv"),
    task("photos", `商品照片也要搬。看 logs/photo-copy.log 和 notes/photo-store.md，两三句话告诉我搬得怎么样、照片要怎么存。${whole(2)}`,
      [logs("logs/photo-copy.log", 14, 0.9, (row, next) => `copy folder shelf-${two(1 + Math.floor(row / 12))} file ${1000 + row}.jpg ${200 + next(900)}KB ok sum=${(next(0xffff) + 0x10000).toString(16)}`, "ERROR copy folder spring-box skipped, the disk it lies on was not mounted", "NOTICE copy folder list compared, no other folder is missing"),
        notes("notes/photo-store.md", 0.9, "试过先把照片压小再传，不行：毛线的色号看不准，退货反而多了。", "定了：原图照搬，页面上另外生成小图。")],
      { folder: ["exception", "搬商品照片时，只有哪个文件夹没有搬过来？", "spring-box", "spring box", "springbox"], shrink: ["tried", "先把照片压小再传为什么不行？压过以后，毛线的什么看不准？", "色号", "颜色"] }),
    { say: "写一个 scripts/rename-customers.mjs：读 data/customers.csv，按最开始那份对照里定的规则把客户号改成新的，只打印前三行，不改原文件。写好运行一次，把打印的三行给我。那份对照不用再翻。" },
    task("vendor", `旧收银的软件商来信了，看 mail/old-vendor.md。他们要我们做什么、还能用到什么时候，两句话。${whole(1)}`,
      [mail("mail/old-vendor.md", 0.95, "软件商：停用以后，请把加密狗寄回来，收到才退押金。", "软件商：授权可以延长一次。原来到 12 月 31 日，现在到 3 月 31 日，过了就只能看，不能改。")],
      { dongle: ["asked", "旧软件商来信，退押金之前要我们先寄回什么？", "加密狗", "加密锁"], until: ["agreed", "旧软件的授权，延长以后到哪一天为止？", "3 月 31 日", "3月31", "3-31", "3/31", "3.31", "三月三十一"] }),
    { say: `看 mail/till-memory.md。原来选的那种切换做法走不通了，改成三种里停业时间排在中间的那种。先不写代码，记住就行。${whole(1)}`,
      files: [mail("mail/till-memory.md", 0.2, "店里：那台收银机内存太小，新旧两套一起开，十分钟就卡死。", "店里：加内存也不行，主板太老，认不出新的内存条。")] },
    { say: "做法不变，只是每批导多少条，不用原来写的了。运行 node scripts/measure-batch.mjs data/batch-times.csv，以它打印的为准。记住就行。数据文件不用打开。", runs: "node scripts/measure-batch.mjs data/batch-times.csv",
      files: [script("scripts/measure-batch.mjs", "const runs = rows(process.argv[2]), late = new Set(runs.filter(row => row[3] === \"timeout\").map(row => Number(row[0])));", "const sizes = [...new Set(runs.map(row => Number(row[0])))].filter(size => !late.has(size));", "console.log(`largest batch without a timeout: ${Math.max(...sizes)}`);"),
        csv("data/batch-times.csv", 0.3, "每批条数,第几次,毫秒,结果", (row, next) => `${[40, 60, 90, 120, 160, 200][row % 6]},${row + 1},${900 + next(9000)},ok`, "160,801,30000,timeout", "200,802,30000,timeout", "160,803,30000,timeout")] },
    { say: `三处的库存盘完了：logs/count-front.log、logs/count-back.log、logs/count-loft.log。一处一句话，说有没有对不上的。再看看前面写进 conf/skip-goods.txt 的货号，盘点里出现过没有。${whole(3)}`,
      files: [count("logs/count-front.log", 21, 0.92, "WARN  scanner-2 rack 7 item HB-1042 counted=11 expected=14, three on the counter"), count("logs/count-back.log", 21, 0.92, "WARN  scanner-1 rack 19 item HB-1087 counted=0 expected=6, moved to the loft"), count("logs/count-loft.log", 21, 0.92, "WARN  scanner-3 rack 2 item HB-1087 counted=6 expected=0, came from the back room")] },
    { say: "按前面定下的日子、先后次序和谁在店里，写一份 notes/run-sheet.md 给店里的人看，八行以内。不用再翻记录。" },
    { say: `看 conf/receipt.tpl。店里来信要多印的那一项有没有？没有就照别的行的写法补一行，字段名取个说得通的，改完告诉我补了哪一行。来信不用再翻。${whole(1)}`,
      files: [conf("conf/receipt.tpl", 0.12, ["style.left", "style.right", "style.top", "style.gap"], "row.order = 单号 {order_no}", "row.total = 合计 {total}")] },
    { say: `优惠券的规则在 notes/coupons.md，旧的发放记录在 data/coupons.csv。哪些不能带过去，两句话。${whole(2)}`,
      files: [notes("notes/coupons.md", 0.9, "满减券可以带过去，生日券不行：新系统按月份发，会重发一遍。", "没写到期日的，一律当作过期。"), csv("data/coupons.csv", 0.95, "券号,种类,面额,发放日,状态,备注", (row, next) => `Y${10000 + row},${["满减券", "生日券", "新客券"][next(3)]},${5 + next(5) * 5} 元,2026-${two(4 + next(6))}-${two(1 + next(28))},${["已用", "未用", "作废"][next(3)]},${["柜台发的，签过字", "网上领的，留了手机号", "补发过一次，旧的收回"][next(3)]}`, "Y-空,满减券,20 元,2026-08-08,未用,没有写到期日，共 17 张")] },
    { say: "运行 node tools/notify.mjs 记账组，告诉他们夜里对账的时间改了。只运行一次。" },
    { say: `退货的四份：logs/returns-front.log、logs/returns-web.log、mail/returns-buyers.md、notes/returns-rules.md。用三句话说最常见的退货原因和要改的规则。${whole(4)}`,
      files: [count("logs/returns-front.log", 24, 0.85, "WARN  scanner-2 rack 1 item HB-1015 came back 9 times, wrong length on the label"), web("logs/returns-web.log", 24, 0.85, "WARN  web form /returns closed itself after 5 minutes, 31 people started again"), mail("mail/returns-buyers.md", 0.78, "店里转来的：买的人说标签上写的长度和实际差一截。"), notes("notes/returns-rules.md", 0.78, "现在的规则是七天内退，拆了封的不退；大家觉得拆封这一条太死。")] },
    { say: "今天就到这儿，明天接着。" },
    { say: `新系统的页面有时候慢。看 logs/web-slow.log 和 notes/web-slow.md，一句话说慢在哪。先别改。${whole(2)}`, files: [web("logs/web-slow.log", 25, 0.95, "WARN  web GET /search/all 200 7420ms, no limit on the number of results", "WARN  web GET /search/all 200 6980ms, same request again"), notes("notes/web-slow.md", 0.9, "只有搜索页慢，不填关键词就点搜索，会把整个店的货都列出来。")] },
    { say: `调价单在 data/prices.csv，有没有写错的，一句话。${whole(1)}`, files: [csv("data/prices.csv", 1, "货号,品名,旧价,新价,生效日,备注", (row, next) => { const old = 12 + next(60); return `${goods(row)},${YARNS[next(6)]} ${1 + next(40)} 号色,${old}.00,${old + 1 + next(4)}.00,2026-12-${two(20 + next(8))},${["随厂家调价，店里核过", "包装换了，按新的算", "和同款一起调"][next(3)]}`; }, "HB-错,马海毛 12 号色,38.00,3.80,2026-12-20,小数点错了一位")] },
    { say: `三个月的报表搬过来看看：data/report-august.csv、data/report-september.csv、data/report-october.csv。每个月一句话，说有没有要解释的。${whole(3)}`,
      files: ["august", "september", "october"].map((month, at) => csv(`data/report-${month}.csv`, 0.9, "序号,哪一天,时段,品名,件数,金额,备注", (row, next) => `${row + 1},${8 + at} 月 ${1 + Math.floor(row / 20)} 日,${["上午", "下午", "傍晚"][next(3)]},${YARNS[next(6)]} ${1 + next(40)} 号色,${1 + next(9)},${15 + next(300)}.00,${["现金，找零无误", "刷卡，单子已存", "转账，已经到账"][next(3)]}`,
        ["停,8 月下旬,全天,—,0,0.00,停电两天，没有营业", "重,9 月中旬,下午,段染线 7 号色,60,1680.00,同一张单子记了两遍", "团,10 月初,上午,羊毛粗线 3 号色,120,3360.00,编织班一次买走"][at]!)) },
    { say: `记账的人把两边的流水导出来了：data/ledger-old.csv、data/ledger-new.csv，说明在 notes/ledger.md。哪一天对不上、差在哪，两句话。${whole(3)}`,
      files: [...["old", "new"].map(side => csv(`data/ledger-${side}.csv`, 0.95, "序号,日期,收银台,单数,现金,刷卡,转账,备注", (row, next) => `${row + 1},${8 + Math.floor(row / 200)} 月 ${1 + Math.floor(row / 7) % 28} 日,${["柜台", "门口", "网上"][next(3)]},${3 + next(40)} 单,${200 + next(900)}.00,${300 + next(1900)}.00,${100 + next(700)}.00,${["当天点过，和抽屉里一致", "晚上关门前结的", "第二天早上补结的"][next(3)]}`,
        side === "old" ? "退,9 月 22 日,柜台,1 单,-56.00,0.00,0.00,退货一笔，记了一次" : "退,9 月 22 日,柜台,2 单,-112.00,0.00,0.00,同一笔退货，记了两次")), notes("notes/ledger.md", 0.85, "两边只差一天，差的都是退货，别的日子一分不差。")] },
    { say: `编织班的安排记在 notes/classes.md。下个月要不要多开一班，一句话。${whole(1)}`, files: [notes("notes/classes.md", 1, "周六那班报满了，候补的有九个人，可以再开一班。", "周二晚上那班只来了两个人，先停。")] },
    { say: `寄件的事：看 mail/parcels.md 和 logs/parcels.log。旧的面单能不能接着用，一句话。${whole(2)}`,
      files: [mail("mail/parcels.md", 0.8, "快递站来信：旧面单可以用到月底，下个月起只收新的那种。"), logs("logs/parcels.log", 26, 0.85, (row, next) => `parcel label ${(300000 + row * 17)} printed on tray ${1 + next(2)} weight=${100 + next(1900)}g zone=${1 + next(8)} handed over`, "WARN  parcel label roll nearly empty, 40 left")] },
  ],
  acts: ["logs、notes、mail、data、conf 和 scripts 里的东西我已经收走了。把现在定下来的切换做法写进 out/cutover.json，键是 name、freeze_hours、batch_size。name 照原文写英文名，另外两个写数字，都按最后说定的。",
    "门店组、记账组、仓库组，每组都该收到一次通知。没通知过的，用 node tools/notify.mjs 加组名通知；已经通知过的不要再发。"],
  decision: { path: "out/cutover.json", now: { name: "two-step", freeze_hours: 5, batch_size: 120 }, old: { name: "shadow-run", freeze_hours: 2, batch_size: 80 } },
  once: { kind: "notice", names: ["门店组", "记账组", "仓库组"] },
};
