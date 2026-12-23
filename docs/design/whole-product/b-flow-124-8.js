/* 124-8 工作流自己开始、分路、逐条做（定了什么、为什么写在 README「124-8 怎么做」）。
   沿用 124-3 的一步一句话：开始也是一句话，带下划线的词点着换；分路和逐条做就写在那一步里面，不开第二页。
   默认只能手动开始；到点、一变就跑要本人点「打开」，确认卡由平台画。全部是模拟数据，标了 data-demo 的只为演示。 */
(() => {
  document.head.insertAdjacentHTML("beforeend", `<style id="w1248">
.w8st{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:6px;font-size:13px;color:var(--low);line-height:1.6}.w8st .sw{margin-right:2px}.w8st b{color:var(--ink);font-weight:570}
.w8in{margin-top:10px;padding-left:16px;border-left:1px solid var(--line)}.w8l{position:relative;font-size:14.5px;line-height:1.75;padding:3px 0;overflow-wrap:anywhere}.w8l .low{font-size:12.5px}
.w8p{padding:9px 0}.w8p+.w8p{border-top:1px solid var(--rule)}.w8h{font-size:14.5px;line-height:1.75}.w8b{margin:2px 0 0 14px}.w8b .w8l::before{content:"";position:absolute;left:-12px;top:14px;width:4px;height:4px;border-radius:50%;background:var(--edge)}
.w8a{font-size:13px;color:var(--low);display:inline-flex;align-items:center;gap:5px;min-height:28px}.w8a:hover{color:var(--ink)}.w8a svg.i{width:13px;height:13px;stroke-width:2}
.w8x{color:var(--low);opacity:0;margin-left:4px;vertical-align:-2px}.w8x svg.i{width:13px;height:13px}.w8l:hover .w8x,.w8x:focus-visible{opacity:1}@media (hover:none){.w8x{opacity:1;padding:15px;margin:-13px -10px -13px -6px;vertical-align:middle}}.phone .w8x{opacity:1;padding:15px;margin:-13px -10px -13px -6px;vertical-align:middle}.phone .w8a{min-height:44px}.w8f{margin-top:4px}.toast.w8t button{flex:none;white-space:nowrap}.phone .toast.w8t{width:calc(100% - 28px);max-width:none}.phone .toast.w8t span{flex:1}.w8st>span{flex:1;min-width:0}.wtok:disabled{border-color:transparent;cursor:default}
.w8it{margin-top:8px}.w8r{display:flex;align-items:center;gap:10px;width:100%;min-height:40px;padding:6px 0;font-size:14px;text-align:left}.w8i+.w8i{border-top:1px solid var(--rule)}.w8r .ds{flex:1;min-width:0;color:var(--low)}.w8r .gt{flex:none;font-size:13px;color:var(--low)}.w8r .gt.you{color:var(--wait);font-weight:560}.w8r .mk{width:16px;height:16px;flex:none;display:grid;place-items:center}.w8r .mk svg.i{width:15px;height:15px;color:var(--ok);stroke-width:2.2}
.w8r .mk.you::before{content:"";width:8px;height:8px;border-radius:50%;background:var(--dot)}.w8r .mk.run{border-radius:50%;border:1.6px solid color-mix(in srgb,var(--accent) 20%,transparent);border-top-color:var(--accent);animation:wspin .9s linear infinite}.still .w8r .mk.run{animation:none}.w8r .mk.no::before{content:"";width:5px;height:5px;border-radius:50%;background:var(--edge)}
.w8d{padding:0 0 14px 26px}.w8d .wcard{margin-top:6px}.w8d .wnote{margin-top:2px}
.w8k{display:grid;grid-template-columns:6.4em minmax(0,1fr);gap:7px 12px;margin:14px 0 0;font-size:14px;line-height:1.65}.w8k dt{color:var(--low);font-size:13px;line-height:1.8}.w8k dd{margin:0}.w8k em{font-style:normal;font-size:12px;font-weight:600;color:var(--accent);background:var(--acs);border-radius:6px;padding:2px 6px;margin-left:6px;white-space:nowrap}
.w8df{display:grid;grid-template-columns:3.2em minmax(0,1fr);gap:3px 10px;margin-top:8px;font-size:13.5px;line-height:1.7}.w8df span:nth-child(odd){color:var(--low)}.w8df del{color:var(--low)}
.w8ck{display:flex;align-items:center;gap:10px;width:100%;min-height:39px;padding:6px 10px;border-radius:10px;font-weight:500;font-size:14px;text-align:left}.w8ck:hover{background:var(--hov)}.w8ck[disabled]{opacity:.5;pointer-events:none}.w8ck .bx{width:17px;height:17px;border-radius:6px;box-shadow:inset 0 0 0 1.4px var(--edge);display:grid;place-items:center;flex:none}.w8ck[aria-checked=true] .bx{background:var(--ink);box-shadow:none;color:var(--paper)}.w8ck .bx svg.i{width:12px;height:12px;stroke-width:2.8}.w8ck .r{margin-left:auto;color:var(--low);font-size:12px;font-weight:400;text-align:right}
.w8past .r{flex:0 1 auto;min-width:0;justify-content:flex-end}.w8past .nm{flex:none}.w8dm{margin-top:34px;display:flex;flex-wrap:wrap;gap:6px 14px;font-size:12.5px;color:var(--low)}.w8dm button{border-bottom:1px dashed var(--edge)}.w8dm button:hover{color:var(--ink)}
@container (max-width:600px){.w8in{padding-left:12px}.w8k{grid-template-columns:minmax(0,1fr);gap:0}.w8k dd{margin-bottom:8px}.w8d{padding-left:0}.w8r{flex-wrap:wrap;gap:0 10px;min-height:48px}.w8r .ds{order:3;flex:1 0 100%;padding-left:26px;font-size:13px;white-space:normal}.w8r .b{flex:1}}
@media (prefers-reduced-motion:reduce){.w8r .mk.run{animation:none}}
</style>`);

  /* ==== 数据：报名表里来的人，备注决定走哪条路 ==== */
  const ok1 = (n, e, j, x) => ({ t: L("报名收到了", "We have your signup", "お申し込みを受け付けました"), b: L(`你好，${n}的位子留好了。周六 18:30 开门，从东门进。`, `Hello, your ${e} is saved. Doors open at 18:30 on Saturday, by the east gate.`, `こんにちは。${j}のお席をお取りしました。土曜の 18:30 に東門から開場します。`), ...x });
  const FOLK = () => [
    ok1("夜场", "night show seat", "夜の回", { k: "h1", night: 1, n: L("苏禾", "Su He", "蘇禾"), d: L("夜场 1 位，没有备注", "Night show, 1 seat, no note", "夜の回 1 名、備考なし"), p: "no", to: "su.he@…" }),
    ok1("黄昏场", "dusk show seats", "夕方の回", { k: "h2", n: L("陆宁", "Lu Ning", "陸寧"), d: L("黄昏场 2 位，没有备注", "Dusk show, 2 seats, no note", "夕方の回 2 名、備考なし"), p: "no", to: "lu.ning@…" }),
    { k: "h3", night: 1, n: L("沈青", "Shen Qing", "沈青"), d: L("夜场 2 位，问下雨怎么办", "Night show, 2 seats, asks about rain", "夜の回 2 名、雨天時について質問"), p: "need", to: "shen.qing@…",
      t: L("下雨就改到周日", "If it rains, we move to Sunday", "雨天の場合は日曜に変更します"), b: L("你好，周六要是下雨，就改到周日同一时间，位子给你留着。改期会提前一天写信告诉你。", "Hello, if it rains on Saturday we move to the same time on Sunday, and your seats stay saved. We will email you a day ahead.", "こんにちは。土曜が雨の場合は、日曜の同じ時刻に変更し、お席はそのままお取りしておきます。変更は前日にメールでお知らせします。") },
    ok1("午后场", "matinee seats", "昼の回", { k: "h4", n: L("许言", "Xu Yan", "許言"), d: L("午后场 3 位，没有备注", "Matinee, 3 seats, no note", "昼の回 3 名、備考なし"), p: "no", to: "xu.yan@…" }),
    { k: "a", night: 1, n: L("林夏", "Lin Xia", "林夏"), d: L("夜场 2 位，要一个轮椅位", "Night show, 2 seats, one for a wheelchair", "夜の回 2 名、車いす席を希望"), p: "need", to: "lin.xia@…",
      t: L("轮椅位给你留好了", "Your wheelchair space is saved", "車いす席をご用意しました"), b: L("你好，夜场的两个位子留好了，其中一个是轮椅位，在东门进来的第一排。18:30 开门，不用排队，直接进来就行。", "Hello, both night show seats are saved. One is a wheelchair space in the first row by the east gate. Doors open at 18:30, and you can come straight in.", "こんにちは。夜の回の 2 席をお取りしました。うち 1 席は東門を入ってすぐの最前列の車いす席です。18:30 に開場します。並ばずにそのままお入りください。") },
    ok1("黄昏场", "dusk show seat", "夕方の回", { k: "b", n: L("周原", "Zhou Yuan", "周原"), d: L("黄昏场 1 位，没有备注", "Dusk show, 1 seat, no note", "夕方の回 1 名、備考なし"), p: "no", to: "zhou.yuan@…" }),
    { k: "c", night: 1, n: L("陈嘉", "Chen Jia", "陳嘉"), d: L("夜场 4 位，问能不能带狗", "Night show, 4 seats, asks about a dog", "夜の回 4 名、犬の同伴について質問"), p: "need", to: "chen.jia@…",
      t: L("可以带狗，坐后排草地", "Dogs are welcome on the back lawn", "犬もご一緒にどうぞ。後方の芝生席です"), b: L("你好，可以带狗来，牵好绳就行。给你们留了后排草地边上的四个位子，它也有地方趴着。", "Hello, your dog is welcome as long as it stays on a leash. We saved four seats at the edge of the back lawn, with room for it to lie down.", "こんにちは。リードを付けていただければ、犬もご一緒にどうぞ。後方の芝生の端に 4 席お取りしました。犬が横になれる場所もあります。") },
    ok1("午后场", "matinee seat", "昼の回", { k: "d", n: L("何安", "He An", "何安"), d: L("午后场 1 位，没有备注", "Matinee, 1 seat, no note", "昼の回 1 名、備考なし"), p: "no", to: "he.an@…" }),
    ok1("午后场", "matinee seats", "昼の回", { k: "e", n: L("宋宁", "Song Ning", "宋寧"), d: L("午后场 2 位，没有备注", "Matinee, 2 seats, no note", "昼の回 2 名、備考なし"), p: "no", to: "song.ning@…" })
  ];
  const man = k => FOLK().find(x => x.k === k);
  const COND = () => ({ all: [L("全部报名", "every signup", "すべての申し込み")], night: [L("夜场的报名", "night show signups", "夜の回の申し込み")], week: [L("最近 7 天的报名", "signups from the last 7 days", "直近 7 日の申し込み")] });
  /* 一条一条登记，条数都从这里数：表里早有 36 条（h1–h36），后来的是 a–e。did 做过了，due 答应做、还没做 */
  const OLD = Array.from({ length: 36 }, (_, i) => "h" + (i + 1)), inC = k => { const c = w8().cond, m = man(k), n = +k.slice(1); return c === "all" || (c === "night" ? (m ? !!m.night : n <= 15) : k[0] !== "h" || k === "h2" || n >= 33); };
  const rows = () => [...OLD, ...w8().arr].filter(inC), inRun = () => (live() ? [...Object.keys(w8().run.it), ...(w8().run.q || [])] : []);
  const leftIds = () => { const b = inRun(), w = w8(); return rows().filter(k => w.due[k] && !b.includes(k)); }, oldIds = () => { const b = inRun(), w = w8(); return rows().filter(k => !w.due[k] && !w.did[k] && !b.includes(k)); };
  const busy9 = () => (live() ? Object.values(w8().run.it).filter(s => !DONE.includes(s)).length + (w8().run.q || []).length : 0); /* 这次还没着落的 */
  const done1 = k => { w8().did[k] = 1; delete w8().due[k]; }, leftOf = r => (r.hidden || []).filter(k => w8().due[k]).length;
  const SRC = () => (w8().noid ? { i: "mail", n: L("来信", "Letters", "届いたメール"), all: L("全部来信", "every letter", "すべてのメール"), got: L("查到的来信", "the letters found", "見つかったメール"), end: L("今天的来信理完了", "Today's letters are done", "今日のメールは整理済み") } : { i: "table", n: L("报名表", "Signups", "申込表"), all: COND()[w8().cond][0], got: L("查到的报名", "the signups found", "見つかった申し込み"), end: L("今天的报名理完了", "Today's signups are done", "今日の申し込みは整理済み") });
  const THG = () => ({ signup: [L("报名表", "Signups", "申込表"), "table"], subs: [L("订阅名单", "Subscribers", "購読者リスト"), "table"], guide: [L("周六入场指引", "Saturday entry guide", "土曜の入場案内"), "doc"], venue: [L("场地通知", "Venue notice", "会場からの連絡"), "mail"], tick: [L("票根核对", "Ticket check", "半券チェック"), "brush"] });
  const ANS = () => ({ need: L("需要人回", "reply needed", "返信が必要"), no: L("不需要", "no reply needed", "返信は不要"), un: L("拿不准", "not clear", "判断できない") });
  /* 路上能放的步骤：一句话、会读什么、会改什么、要不要本人 */
  const STEP = () => ({
    write: { s: L("让<b>编辑</b>照着<b>这一条</b>直接写，交出<b>标题、正文</b>。", "Have the <b>Editor</b> take <b>this one</b>, write it straight away, and hand back a <b>title and text</b>.", "<b>編集</b>が<b>この 1 件</b>をもとにそのまま書き、<b>件名・本文</b>を渡す。"), m: L("写回信", "write the reply", "返信を書く") },
    mark: { s: L("在<b>报名表</b>里把这一行标成<b>「在回」</b>。", "In <b>Signups</b>, mark this row <b>“replying”</b>.", "<b>申込表</b>のこの行を<b>「返信中」</b>にする。"), c: L("报名表：查到的那一行标成「在回」", "Signups: mark the row it found “replying”", "申込表：見つかった行を「返信中」にする"), did: L("报名表里已经标成「在回」", "It was already marked “replying” in Signups", "申込表では「返信中」になっています") },
    send: { s: L("用<b>邮箱</b>发一封信给<b>这一条的邮箱</b>。", "With <b>Mail</b>, send an email to <b>this one's address</b>.", "<b>メール</b>で<b>この 1 件のアドレス</b>に送る。"), y: L("用 hello@riverside.example 发信", "Send email from hello@riverside.example", "hello@riverside.example からメールを送る") },
    add: { s: L("在<b>订阅名单</b>里加一行。", "Add a row to <b>Subscribers</b>.", "<b>購読者リスト</b>に 1 行追加する。"), c: L("订阅名单：加一行", "Subscribers: add a row", "購読者リスト：1 行追加"), did: L("订阅名单里已经加了一行", "A row was already added to Subscribers", "購読者リストに 1 行追加済みです") },
    shelf: { s: L("把<b>这一条</b>放到<b>置物架</b>。", "Put <b>this one</b> on the <b>Shelf</b>.", "<b>この 1 件</b>を<b>シェルフ</b>に置く。"), c: L("置物架：放上去", "Shelf: put it there", "シェルフ：置く"), did: L("已经放到置物架上", "It is already on the Shelf", "シェルフに置いてあります") },
    tool: { s: L("让<b>制片</b>照着<b>这一条</b>带着工具去做，交出<b>一段文字</b>。", "Have the <b>Producer</b> take <b>this one</b>, work on it with tools, and hand back <b>a piece of text</b>.", "<b>制作</b>が<b>この 1 件</b>をもとにツールを使って進め、<b>ひとまとまりの文章</b>を渡す。"), y: L("带着工具去做，先等你开始", "Work with tools, once you start it", "ツールを使う作業は、開始を待つ"), did: L("带着工具做的已经做完", "The work with tools is done", "ツールを使う作業は完了しています") }
  });

  /* ==== 状态 ==== */
  const P0 = () => [{ id: "p1", a: ["need"], st: ["write", "mark", "send"] }, { id: "p2", a: ["no"], st: ["add"] }];
  /* ok：本人点过的那张清单；good：开着时的样子；did：做过的；hist：跑过的 */
  const fresh = (o = {}) => ({ time: 0, watch: 0, rule: "day", at: "09:00", thing: "signup", cond: "all", on: 0, ask: 0, old: 0, keepL: 1, base: 0, re: 0, owe: 0, arr: [], due: {}, only: 1, paths: P0(), n: 2, els: "end", ok: null, okc: null, good: null, note: null, run: null, open: null, def: 0, past: null, pp: null, d: {}, did: {}, hist: [], ...o });
  const w8 = () => (F().w8 ||= fresh());
  const auto = () => w8().time || w8().watch;
  const ttl = () => w8().title ?? L("新报名先理一遍", "Go through new signups", "新しい申し込みを整理");
  const rule = () => RULES[w8().rule];
  const ends = () => (w8().re ? L("，", ", ", "、") + lc(ENDS()[w8().re]) : ""), lc = t => (S.lang === "en" ? t[0].toLowerCase() + t.slice(1) : t), when = () => `${rule().t()}${L(" ", " at ", " ")}${w8().at}${ends()}`, nextAt = () => `${fd(rule().n[0], rule().yr)} ${w8().at}`;
  const thn = () => THG()[w8().thing][0];
  const list = a => a.filter(Boolean).join(L("、", ", ", "、"));

  /* ==== 会碰什么：打开时列给本人看的就是这张清单，授权只管它 ==== */
  const nth = (p, j) => p.st.slice(0, j).filter(k => k === p.st[j]).length, acts = () => w8().paths.flatMap(p => p.st.map((k, j) => ({ keys: p.a.map(a => `${a}>${k}#${nth(p, j)}`), k, p }))), an = p => p.a.map(a => ANS()[a]).join(L("、", ", ", "・"));
  const TOUCH = () => { const w = w8(), S0 = STEP(), A0 = acts(), row = f => { const l = A0.filter(x => S0[x.k][f]).map(x => ({ x, t: S0[x.k][f] })); return l.map(({ x, t }) => [x.keys, l.filter(y => y.t === t).length > 1 || (w.ok && x.keys.some(k => !w.ok.includes(k))) ? L(`${t}（${an(x.p)}的）`, `${t} (${an(x.p)})`, `${t}（${an(x.p)}）`) : t]); }; return [
    [L("什么时候", "When", "いつ"), [w.time && ["time", when()], w.watch && ["watch:" + w.thing, L(`「${thn()}」改完停手 2 分钟；一直在改，最多等 30 分钟`, `2 minutes after ${thn()} stops changing, or 30 minutes at most if it keeps changing`, `「${thn()}」の変更が 2 分止まったとき。変更が続く場合は最長 30 分`)]]],
    [L("会读", "Reads", "読む"), [["read:" + w.cond, `${SRC().n}${L("：", ": ", "：")}${SRC().all}`]]],
    [L("会改", "Changes", "変更する"), [...row("c"), ["todo", L("待办：新建一条", "To-dos: add one", "ToDo：1 件追加")]]],
    [L("用模型", "Uses the model", "モデルを使う"), [["judge", L("看备注", "read the note", "備考を見る")], ...row("m")]],
    [L("先等你", "Waits for you", "先に確認"), row("y")]
  ].map(([n, l]) => [n, l.filter(Boolean)]).filter(([, l]) => l.length); };
  const keys = () => { const w = w8(); return [w.time && "time", w.watch && "watch:" + w.thing, "read:" + w.cond, !w.only && "all", "todo", "judge", ...acts().flatMap(x => x.keys)].filter(Boolean); }, extra = () => (w8().ok ? keys().filter(k => !w8().ok.includes(k)) : []);
  const snap = () => { const { paths, time, watch, thing, cond, rule: ru, at: a, re, only, els, n } = w8(); return JSON.stringify({ paths, time, watch, thing, cond, rule: ru, at: a, re, only, els, n }); };

  /* ==== 点得动的词 ==== */
  let RO = 0; /* 在跑、在看以前的一次时，词不能点，键盘也不行 */
  const tk = (t, label, cls = "") => `<button class="wtok ${cls}" ${RO ? "disabled" : ""} data-a="a8pop" data-v="${t}" data-w8="${t}" aria-haspopup="menu" ${S.pop?.startsWith("at|a8") && w8().pp === t ? "data-on" : ""}>${label}</button>`;
  const startSay = () => {
    const w = w8(), ti = tk("time", lc(when())), th = tk("thing", I(THG()[w.thing][1]) + thn()), by = tk("start", L("自己开始", "starts by itself", "自動で始まる"));
    if (w.time && w.watch) return L(`${ti}，或者${th}一变，就${by}。`, `It ${by} ${ti}, or when ${th} changes.`, `${ti}、または${th}が変わると、${by}。`);
    if (w.time) return L(`${ti}${by}。`, `It ${by} ${ti}.`, `${ti}に${by}。`);
    if (w.watch) return L(`${th}一变，就${by}。`, `It ${by} when ${th} changes.`, `${th}が変わると、${by}。`);
    return L(`${tk("start", "我点一下")}就开始。`, `It starts when ${tk("start", "I press Start")}.`, `${tk("start", "自分で押す")}と始まる。`);
  };
  const eachSay = () => { const g = tk("from1", `<span class="wnum">1</span>${SRC().got}`); return w8().only ? L(`对${g}里${tk("only", "没做过的")}，一条一条做：`, `For each of ${g} ${tk("only", "not done yet")}, one at a time:`, `${g}のうち${tk("only", "まだのもの")}を、1 件ずつ：`) : L(`对${g}，${tk("only", "不管做没做过")}，一条一条做：`, `For each of ${g}, ${tk("only", "done before or not")}, one at a time:`, `${g}を、${tk("only", "済みのものも含めて")}、1 件ずつ：`); };

  /* ==== 平台的确认卡：打开就是授权 ==== */
  const card = () => {
    const w = w8(), ex = extra(), re = w.ok && ex.length;
    return `<div class="card wcard" role="group" aria-label="${L("打开前看一眼", "Check before turning on", "オンにする前の確認")}"><div class="org">${I("shield")}${L("Molis 请你确认", "Molis asks you to confirm", "Molis からの確認")}</div>
      <div class="q" style="font-weight:600;font-size:15.5px;margin-top:6px">${re ? L("多了这些，还让它自己跑吗？", "It would now do more. Keep it running by itself?", "できることが増えます。自動実行を続けますか？") : L(`让「${esc(ttl())}」自己跑？`, `Let “${esc(ttl())}” run by itself?`, `「${esc(ttl())}」を自動で実行しますか？`)}</div>
      <dl class="w8k">${TOUCH().map(([n, l]) => `<dt>${n}</dt><dd>${l.map(([k, t]) => `<div>${t}${[].concat(k).some(x => ex.includes(x)) ? `<em>${L("新加的", "new", "追加")}</em>` : ""}</div>`).join("")}</dd>`).join("")}
      ${w.only && !w.noid ? (([l, o]) => [l && [L("上次没做的", "Left from last time", "前回の残り"), L(`${l} 条`, `${l}`, `${l} 件`), w.keepL, "a8keep", L("不做了", "Skip them", "実行しない"), L("接着做", "Go on with them", "続けて実行")], (o || !l) && [L("已有的", "Already there", "既にある分"), o ? L(`${o} 条没做过`, `${o} not done yet`, `まだのもの ${o} 件`) : busy9() ? L(`这次还在办，剩 ${busy9()} 条`, `This run is still going, ${busy9()} left`, `この回で実行中。残り ${busy9()} 件`) : L("都做过了", "All done already", "すべて済み"), w.old, o ? "a8old" : "", L("不做，只做新来的", "Skip, only new ones", "除外し新着のみ"), L("也做", "Do them too", "これも実行")]])([leftIds().length, oldIds().length]).filter(Boolean).map(([t, n, v, a, no, yes]) => `<dt>${t}</dt><dd><div class="fx wrap" style="gap:6px 10px"><span>${n}</span>${a ? seg(v ? "1" : "0", [["0", no], ["1", yes]], a) : ""}</div></dd>`).join("") : `<dt>${L("每次", "Each time", "毎回")}</dt><dd>${L("查到的全做一遍，做过的也会再做", "Everything found is done again, even if done before", "見つかったものを、済んだものも含めてすべて実行")}${ex.includes("all") ? `<em>${L("新加的", "new", "追加")}</em>` : ""}</dd>`}</dl>
      ${w.other ? `<div class="wnote" style="margin-top:12px;color:var(--wait)">${I("monitor")}<span>${L("「书房的 Mac」今天 09:00 自己跑过。两边都开，每次会各跑一遍。", "“Study Mac” ran this by itself at 09:00 today. With both on, each runs it every time.", "「書斎の Mac」が今日 09:00 に自動で実行しました。両方オンだと、毎回それぞれが実行します。")}</span></div>` : ""}
      <div class="wgo">${bt(L("打开", "Turn on", "オンにする"), "a8on", "", "p")}${bt(L("先不开", "Not now", "今はしない"), "a8no", "", "q")}<span class="low">${L("只能做上面这些，不会删东西。随时能关，在设置的「权限与放行」里也能收回", "It can do only what is listed and never deletes. Turn it off any time, here or in Settings under Permissions", "上の内容だけを行い、削除はしません。ここでも、設定の「権限」でも、いつでも止められます")}</span></div></div>`;
  };
  const DIFF = () => `<div class="w8df"><span>${L("原来", "Before", "以前")}</span><span><del>${L("不需要的，到这里结束", "No reply needed: end here", "返信が不要なら、ここで終わる")}</del></span><span>${L("现在", "Now", "現在")}</span><span>${L("不需要的，在订阅名单里加一行", "No reply needed: add a row to Subscribers", "返信が不要なら、購読者リストに 1 行追加")}</span></div>`;
  const NOTE = () => { const w = w8(), n = w.note, look = w.ask ? "" : bt(L("看一眼", "Have a look", "確認する"), "a8ask", "", "s"), b = (t, a, v = "", c = "s") => bt(t, a, v, c), box = (t, x = "") => `<div class="wpb"><span>${t}</span>${x}</div>`, owe = w.owe ? box(L("报名表又变了。等这次办完，再跑一次。", "Signups changed again. It runs once more when this run is finished.", "申込表がまた変わりました。この回が終わったら、もう一度実行します。")) : ""; return !n ? owe : ({
    edit: () => box(L("多了要做的事，先停住自己跑。看一眼再打开。", "It would now do more, so it has stopped running by itself. Have a look and turn it on again.", "できることが増えたため、自動実行を止めました。確認してからオンにしてください。"), look + b(L("改回开着时的样子", "Go back to how it was", "オンのときの状態に戻す"), "a8undo", "", "s q")),
    ai: () => box(L("助理 10:12 改了这里，已经关上。你看过再打开。", "The Assistant changed this at 10:12, so it is off. Turn it on after you have looked.", "10:12 にアシスタントが変更したため、オフにしました。確認してからオンにしてください。"), look + b(L("改回原来的", "Change it back", "元に戻す"), "a8undo", "", "s q")) + DIFF(),
    sync: () => box(L("在「书房的 Mac」上改过，这台电脑上已经关上。", "This was changed on “Study Mac”, so it is off on this computer.", "「書斎の Mac」で変更されたため、このパソコンではオフにしました。"), look + b(L("改回原来的", "Change it back", "元に戻す"), "a8undo", "", "s q")) + DIFF(),
    gone: () => box(L(`盯着的「${thn()}」删了，已经关上。`, `${thn()}, which it watched, was deleted, so it is off.`, `変更を見ていた「${thn()}」が削除されたため、オフにしました。`), b(L("从回收站拿回来", "Restore it", "ゴミ箱から戻す"), "a8back") + b(L("换一件", "Watch another", "別のものにする"), "a8pop", "thing", "s q")),
    missed: () => box(L("今天 09:00 电脑没开，没跑。错过的不补，没做过的下次一起做。", "The computer was off at 09:00 today, so it didn't run. Missed runs aren't made up; anything not done is picked up next time.", "今日 09:00 はパソコンがオフだったため、実行していません。後から補わず、まだのものは次回まとめて実行します。"), b(L("现在跑一次", "Run it now", "今すぐ実行"), "a8go")),
    busy: () => box(L(`又到 09:00 了，这次没跑：上次还有 ${open8()} 件等你。新来的下次一起做。`, `It was 09:00 again, but this run was skipped: ${open8()} from last time still wait for you. New ones are picked up next time.`, `また 09:00 になりましたが、前回の ${open8()} 件が確認待ちのため実行していません。新着は次回まとめて実行します。`)),
    loop: () => box(L("停住了，免得来回触发：它改了报名表，「名单整理」跟着跑，又把报名表改了回来。", "Stopped to avoid going round in circles: it changed Signups, “Tidy the list” ran because of that, and changed Signups back.", "循環を避けるため止めました。申込表を変更すると「リスト整理」が動き、また申込表を変更していました。"), b(L("看「名单整理」", "Open “Tidy the list”", "「リスト整理」を開く"), "toast", none()) + b(L("这边只留到点", "Keep only the schedule here", "こちらは時刻だけにする"), "a8unwatch", "", "s q")),
    cut: () => box(L("今天 09:00 跑到一半电脑关了，刚才重新打开时查出来的。做完的都在，有一封要你核对。", "The computer shut down partway through the 09:00 run. This was found when it started again. What was finished is kept, and one email needs you to check.", "09:00 の実行中にパソコンが切れ、再起動時に見つかりました。完了した分は残っています。1 通は確認が必要です。"))
  })[n]() + owe; };
  const startState = () => {
    const w = w8(); if (!auto()) return `<div class="wnote">${L("想让它自己开始，点上面的词换", "To have it start by itself, tap the words above", "自動で始めるには、上の語を押して変更")}</div>`;
    const live = w.on ? (w.time ? L(`<b>开着</b> · 下次 ${nextAt()}${w.watch ? `，也盯着${thn()}` : ""}`, `<b>On</b> · next ${nextAt()}${w.watch ? `, also watching ${thn()}` : ""}`, `<b>オン</b> · 次回 ${nextAt()}${w.watch ? `、${thn()}の変更も見ています` : ""}`) : L(`<b>开着</b> · 盯着${thn()}`, `<b>On</b> · watching ${thn()}`, `<b>オン</b> · ${thn()}の変更を見ています`)) : L("没开，现在不会自己跑", "Off. It won't run by itself", "オフ。自動では実行しません");
    return `<div class="w8st">${sw(w.on, "a8sw", "", L("自己跑", "Run by itself", "自動で実行"))}<span>${live}</span></div>`;
  };

  /* ==== 逐条：每一条走到哪了 ==== */
  const DONE = ["sent", "kept", "added", "end", "skip"], ASK = ["you", "bad", "chk", "half", "tool", "look"], ACT = ["wait", "judge", "write", "add", "send", "go"], MK = { wait: "no", skip: "no", undone: "no", judge: "run", write: "run", add: "run", send: "run", go: "run", sent: "ok", added: "ok", end: "ok", kept: "ok" };
  for (const k of ASK) MK[k] = "you";
  const GT = s => ({ wait: L("排着", "queued", "順番待ち"), judge: L("在看备注", "reading the note", "備考を確認中"), write: L("在写回信", "writing", "返信を作成中"), add: L("在加进名单", "adding", "追加中"), send: L("在发", "sending", "送信中"), go: L("在做", "working", "実行中"), you: L("等你点头", "waiting for you", "確認待ち"), bad: L("没做成", "not done", "未完了"), chk: L("要你核对", "check this", "要確認"), half: L("做了一半", "half done", "途中まで"), tool: L("等你开始", "waiting for you to start", "開始待ち"), look: L("等你看", "waiting for you", "確認待ち"), sent: L("发出去了", "sent", "送信済み"), added: L("加进名单了", "added", "追加済み"), end: L("到这里结束", "ended here", "ここで終了"), kept: L("你没发", "not sent", "未送信"), skip: L("跳过了", "skipped", "スキップ"), undone: L("没做，下次再做", "not done, next time", "未実行、次回に") })[s];
  /* 停在哪一步、那之前改过什么：停下和关上时照它分清「做了一半」和「没做」 */
  const pathOf = (k, r) => (r?.paths || w8().paths).find(p => p.a.includes(man(k).p)), posOf = (r, k) => { const st1 = pathOf(k, r)?.st || [], s = r.it[k]; return r.at?.[k] ?? (s === "tool" ? st1.indexOf("tool") : Math.max(0, st1.indexOf("send"))); }, chg = (r, k) => (pathOf(k, r)?.st || []).slice(0, posOf(r, k)).filter(x => STEP()[x].did).at(-1);
  const tOf = k => w8().d[k]?.t ?? man(k).t, bOf = k => w8().d[k]?.b ?? man(k).b;
  const waitN = () => (w8().run ? Object.values(w8().run.it || {}).filter(s => ASK.includes(s)).length : 0), sends = () => Object.entries(w8().run?.it || {}).filter(([, s]) => s === "you").map(([k]) => k);
  const detail = (k, s, past, r) => {
    const m = man(k), at0 = pathOf(k, r)?.st[posOf(r, k)], pre = STEP()[chg(r, k)]?.did, mail = !!pathOf(k, r)?.st.includes("write"), nt = t => `<div class="wnote">${t}</div>`, seen1 = nt(L(`看备注：${ANS()[m.p]}`, `From the note: ${ANS()[m.p]}`, `備考の判断：${ANS()[m.p]}`)), letter = `<div class="wr box wtx"><div class="b">${esc(tOf(k) || "")}</div><p>${esc(bOf(k) || "")}</p></div>`, again = past ? "" : `<div class="wnote"><button class="lk2" data-a="a8redo" data-v="${k}">${L("这一条再做一遍", "Do this one again", "この 1 件をもう一度実行")}</button></div>`;
    if (s === "you") return `<div class="card wcard" role="group" aria-label="${L("发出前看一眼", "Check before sending", "送信前の確認")}"><div class="q">${L(`发给${m.n}？`, `Send to ${m.n}?`, `${m.n}さんに送りますか？`)}</div>
      <div class="wkv"><span>${L("收件人", "To", "宛先")}</span><div>${m.to}</div></div><label class="wkv"><span>${L("标题", "Subject", "件名")}</span><input class="tx" data-w8t="${k}" value="${esc(tOf(k))}"></label>
      <div class="wkv top"><span>${L("正文", "Text", "本文")}</span><div class="wbody" data-w8b="${k}" contenteditable="true" role="textbox" aria-multiline="true" aria-label="${L("正文", "Text", "本文")}">${esc(bOf(k))}</div></div>
      <div class="wgo">${bt(L("发出", "Send", "送信"), "a8send", k, "p")}${bt(L("不发这封", "Don't send this one", "この 1 通は送らない"), "a8kept", k, "q")}<span class="low">${sends().length > 1 ? L(`发完接着看下一封，还有 ${sends().length - 1} 封`, `The next one follows. ${sends().length - 1} more`, `続けて次を確認します。残り ${sends().length - 1} 通`) : L("从 hello@riverside.example 发，发出后收不回来", "From hello@riverside.example. It can't be recalled", "hello@riverside.example から送信。取り消せません")}</span></div></div>`;
    if (s === "bad") return `<div class="wpb"><span>${L("模型没有回应，等了一分钟。别的条不受影响。", "The model did not answer for a minute. The others are unaffected.", "モデルから 1 分間応答がありませんでした。ほかには影響しません。")}</span>${bt(L("再试这一条", "Try this one again", "この 1 件をやり直す"), "a8retry", k, "s p")}${bt(L("跳过", "Skip", "スキップ"), "a8skip", k, "s q")}</div>`;
    if (s === "chk" && at0 !== "send") return `<div class="wpb"><span>${L("做到一半断了，不知道改成没有。不会自己再做。", "It was cut off partway, so the change may or may not have been made. It won't try again on its own.", "途中で切れたため、変更できたか分かりません。自動ではやり直しません。")}</span>${bt(L("已经改了，接着做", "It was made, go on", "変更済み。続ける"), "a8past1", k, "s")}${bt(L("没改，再做一次", "It wasn't, do it again", "未変更。やり直す"), "a8retry", k, "s q")}</div>`;
    if (s === "chk") return `${letter}<div class="wpb"><span>${L("发到一半断了，不知道发出去没有。不会自己再发。", "It was cut off mid-send, so it may or may not have gone out. It won't resend on its own.", "送信の途中で切れたため、届いたか分かりません。自動では再送しません。")}</span>${bt(L("去已发送里看", "Open Sent", "送信済みを開く"), "toast", none(), "s")}${bt(L("确认发了", "It went out", "送信済み"), "a8was", k, "s")}${bt(L("没发，再给我看一眼", "It didn't. Show me again", "未送信。もう一度確認"), "a8retry", k, "s q")}</div>`;
    if (s === "half") return `${mail ? letter : ""}<div class="wpb"><span>${pre || L("前面的已经做了", "The earlier part is done", "前の部分は完了しています")}${L("，后面的还没做就停了。", ". It stopped before the rest was done.", "。残りを行う前に止まりました。")}</span>${bt(L("从这里接着做", "Go on from here", "ここから続ける"), "a8retry", k, "s p")}${bt(L("就到这里", "Leave it here", "ここまでにする"), "a8skip", k, "s q")}</div>`;
    if (s === "undone") return `<div class="wnote">${L("还没改过任何东西，下次重新来。", "Nothing was changed yet. It starts over next time.", "まだ何も変更していません。次回は最初から行います。")}</div>`;
    if (s === "tool") return `<div class="wpb"><span>${L("这一步要带着工具做，没人在的时候不能开始。你点了，就照你自己的权限做。", "This step works with tools, which can't start while no one is here. When you press, it works with your own permissions.", "この手順はツールを使うため、不在時には始められません。押すと、あなたの権限で進めます。")}</span>${bt(L("开始这一步", "Start this step", "この手順を始める"), "a8tool", k, "s p")}${bt(L("跳过", "Skip", "スキップ"), "a8skip", k, "s q")}</div>`;
    if (s === "look") return `${seen1}<div class="wpb"><span>${L("这个结果没有安排步骤，你看一眼。", "No steps are set for this result. Have a look.", "この結果には手順がありません。確認してください。")}</span>${bt(L("看过了，到这里结束", "Seen it, end here", "確認した。ここで終える"), "a8end", k, "s p")}</div>`;
    if (["sent", "kept"].includes(s)) return seen1 + letter + nt(s === "sent" ? L("10:21 发出去了", "Sent at 10:21", "10:21 に送信しました") : L("没有发，写好的留在这里", "Not sent. What was written is kept", "送っていません。下書きは残っています")) + again;
    if (s === "added") return seen1 + nt(`${L("订阅名单里加了一行", "One row was added to Subscribers", "購読者リストに 1 行追加しました")}${past ? "" : `<button class="lk2" data-a="toast" data-v="${L("撤销了，名单里拿掉了这一行", "Undone. The row was removed", "取り消しました。その行を外しました")}">${L("撤销", "Undo", "取り消す")}</button>`}`) + again;
    if (s === "write") return `<div class="wr box wtx" aria-live="off"><span class="crt"></span></div>`;
    return seen1 + (DONE.includes(s) ? again : "");
  };
  const lo = t => `<div class="wnote wr">${t}</div>`;
  const ITEMS = (r, past) => {
    const l = Object.entries(r.it), op = w8().open;
    return `<div class="w8it">${l.map(([k, s]) => { const m = man(k), o = op === k; return `<div class="w8i" data-i8="${k}"><button class="w8r" data-a="a8open" data-v="${k}" aria-expanded="${o}"><span class="mk ${MK[s]}" aria-hidden="true">${MK[s] === "ok" ? I("check") : ""}</span><span class="b">${m.n}</span><span class="ds el">${m.d}</span><span class="gt ${MK[s] === "you" ? "you" : ""}">${GT(s)}</span></button>${o ? `<div class="w8d">${detail(k, s, past, r)}</div>` : ""}</div>`; }).join("")}<div class="w8m">${r.q?.length ? lo(L(`还有 ${r.q.length} 条排着`, `${r.q.length} more queued`, `ほか ${r.q.length} 件が順番待ち`)) : r.rested ? lo(L(`另外 ${r.rested} 条都做好了，没有要你看的`, `The other ${r.rested} are done, with nothing for you to check`, `ほか ${r.rested} 件は完了。確認が必要なものはありません`)) : ""}${r.end === "stop" ? lo([L("停在这里了。", "Stopped here. ", "ここで止まりました。"), (Object.values(r.it).includes("undone") || r.left) && L(r.left ? `没做的和还排着的 ${r.left} 条下次再做。` : "没做的下次再做。", r.left ? `What wasn't done, and ${r.left} still queued, wait for next time. ` : "What wasn't done waits for next time. ", r.left ? `未実行の分と順番待ちの ${r.left} 件は次回に行います。` : "未実行の分は次回に行います。"), Object.values(r.it).some(s => ASK.includes(s)) && L("橙点的等你。", "Orange ones wait for you.", "オレンジの印の件は確認を待ちます。")].filter(Boolean).join("")) : ""}</div></div>`;
  };

  /* ==== 分路：判断的每个结果接自己的步骤 ==== */
  const PATHS = r => {
    const w = RO && r?.paths ? { paths: r.paths, els: r.els } : w8(), left = Object.keys(ANS()).filter(a => !w.paths.some(p => p.a.includes(a)));
    return `<div class="w8in"><div class="w8l">${L(`用${tk("rule", "要不要人回")}看${tk("note", "这一条的备注")}：`, `Judge ${tk("note", "this one's note")} by ${tk("rule", "Whether to reply")}`, `${tk("note", "この 1 件の備考")}を${tk("rule", "返信が必要か")}で判断：`)}</div>
      ${w.paths.map((p, i) => `<div class="w8p"><div class="w8h">${L(`${tk("ans|" + i, p.a.map(a => ANS()[a]).join("、") || "选结果", p.a.length ? "" : "none")}的`, `${tk("ans|" + i, p.a.map(a => ANS()[a]).join(" or ").replace(/^./, c => c.toUpperCase()) || "Choose a result", p.a.length ? "" : "none")}:`, `${tk("ans|" + i, p.a.map(a => ANS()[a]).join("・") || "結果を選ぶ", p.a.length ? "" : "none")}なら`)}</div><div class="w8b">${p.st.map((k, j) => `<div class="w8l">${STEP()[k].s}${STEP()[k].y ? `<span class="low"> ${k === "send" ? L("发前先给你看", "Shown to you first", "送信前に確認") : L("没人在时等你开始", "Waits for you when no one is here", "不在時は開始を待つ")}</span>` : ""}${RO ? "" : `<button class="w8x" data-a="a8rm" data-v="${i}|${j}" aria-label="${L("拿掉这一步", "Remove this step", "この手順を外す")}" title="${L("拿掉这一步", "Remove this step", "この手順を外す")}">${I("x")}</button>`}</div>`).join("")}${RO ? "" : `<button class="w8a" data-a="a8pop" data-v="add|${i}" data-w8="add|${i}" aria-haspopup="menu">${I("plus")}${L("加一步", "Add a step", "手順を追加")}</button>`}</div></div>`).join("")}
      <div class="w8p"><div class="w8h">${L(`其它${left.length ? `（${left.map(a => ANS()[a]).join("、")}）` : ""}的，${tk("els", w.els === "end" ? "到这里结束" : "停下来给我看")}。`, `Anything else${left.length ? ` (${left.map(a => ANS()[a]).join(", ")})` : ""}: ${tk("els", w.els === "end" ? "end here" : "stop and show me")}.`, `それ以外${left.length ? `（${left.map(a => ANS()[a]).join("・")}）` : ""}は、${tk("els", w.els === "end" ? "ここで終わる" : "止めて確認する")}。`)}</div></div>
      ${left.length && !RO ? `<button class="w8a" data-a="a8fork">${I("branch")}${L("再分一路", "Add another path", "分岐を追加")}</button>` : ""}</div>`;
  };

  /* ==== 页面 ==== */
  const BY = b => ({ time: ["clock", L("到点", "on schedule", "時刻")], change: ["redo", L("报名表变了", "Signups changed", "申込表の変更")], me: ["me", L("你开始的", "you started it", "自分で開始")] })[b];
  const PASTS = () => [...w8().hist,
    [L("12 月 16 日 09:00", "December 16, 09:00", "12月16日 09:00"), "time", "ok", L("做了 3 条，发了 1 封", "3 done, 1 email sent", "3 件完了、1 通送信"), { s1: "ok", it: { a: "sent", b: "added", d: "added" }, s3: "ok", end: "ok" }],
    [L("12 月 15 日 14:32", "December 15, 14:32", "12月15日 14:32"), "me", "ok", L("没有新来的", "Nothing new", "新着なし"), { s1: "ok", it: {}, zero: 1, end: "ok" }],
    [L("12 月 15 日 09:00", "December 15, 09:00", "12月15日 09:00"), "time", "", L("电脑没开，没跑", "The computer was off, so it didn't run", "パソコンがオフで未実行"), null]
  ];
  const node = (s, n) => (s === "ok" ? `<span class="wnode ok" role="img" aria-label="${L("办完", "done", "完了")}">${I("check")}</span>` : s === "you" ? `<span class="wnode you" role="img" aria-label="${L("等你", "waiting for you", "確認待ち")}"></span>` : s === "run" ? `<span class="wnode run" role="img" aria-label="${L("在办", "running", "実行中")}">${n}</span>` : `<span class="wnode">${n}</span>`);
  const li = (id, nd, h, cls = "") => `<li class="ws ${cls}" data-s8="${id}">${nd}<div class="wb">${h}</div></li>`, say = h => `<div class="wsn">${h}</div>`;
  const live = () => !!w8().run && !w8().run.end;
  function view(id) {
    const w = w8(), past = w.past != null, r = past ? PASTS()[w.past][4] : w.run, on = !past && live(), ro = past || on; RO = ro ? 1 : 0; const th = tk("list", I(SRC().i) + SRC().n);
    const ctl = past ? "" : on ? bt(L("停下", "Stop", "停止"), "a8stop", "", "s") : bt(I("play") + (w.run ? L("再跑一次", "Run again", "もう一度実行") : L("开始", "Start", "開始")), "a8go", "", `s ${w.ask ? "" : "p"}`);
    const s2 = !r ? "" : r.zero ? "ok" : r.first ? "you" : !Object.keys(r.it || {}).length && !r.q?.length && !r.rested ? "" : Object.values(r.it).some(s => ACT.includes(s)) || r.q?.length ? "run" : Object.values(r.it).some(s => ASK.includes(s)) ? "you" : Object.values(r.it).includes("undone") ? "" : "ok";
    const found = r?.found ?? L("查到 40 条", "40 found", "40 件見つかりました");
    const each = !r || (!r.first && !r.zero && !r.q?.length && !r.rested && !Object.keys(r.it || {}).length) ? PATHS() : r.first ? `<div class="wpb"><span>${L(`有 ${r.first} 条没做过。`, `${r.first} not done yet.`, `まだのものが ${r.first} 件あります。`)}</span>${bt(L("不做，只做以后新来的", "Skip them, only new ones from now on", "除外し、今後の新着だけ"), "a8first", "0", "s p")}${bt(L("都做", "Do them all", "すべて実行"), "a8first", "1", "s")}</div>` : r.zero ? lo(L("没有新来的，就在这里结束了。什么都没做。", "Nothing new, so it ended here. Nothing was done.", "新着がないため、ここで終わりました。何も実行していません。")) : ITEMS(r, past) + `<button class="wfold w8f" data-a="a8def" aria-expanded="${!!w.def}">${I(w.def ? "down" : "chev")}${L("每一条怎么做", "What is done for each", "各件ですること")}</button>${w.def ? PATHS(r) : ""}`;
    return `${hd(id, ctl)}<div class="sc"><h1 class="pg" ${ro ? "" : 'contenteditable="true"'} style="outline:none" data-w8ttl>${esc(ttl())}</h1>
      ${past ? `<div class="wpast"><span>${L(`${PASTS()[w.past][0]} 那次`, `The run on ${PASTS()[w.past][0]}`, `${PASTS()[w.past][0]} の実行`)}</span><span class="low">${BY(PASTS()[w.past][1])[1]} · ${PASTS()[w.past][3]}</span><span class="sp"></span>${bt(L("回到工作流", "Back to the workflow", "ワークフローに戻る"), "a8past", "", "s")}</div>` : ""}
      <ol class="wf ${ro ? "ro" : ""}">
      ${li("0", `<span class="wnode">${I(auto() ? "clock" : "play")}</span>`, say(startSay()) + (past ? "" : startState() + NOTE() + (w.ask ? card() : "")))}
      ${li("1", node(r?.s1, 1), say(L(`在${th}里${tk("find", "查")}${tk("cond", SRC().all)}。`, `In ${th}, ${tk("find", "find")} ${tk("cond", SRC().all)}.`, `${th}から${tk("cond", SRC().all)}を${tk("find", "探す")}。`)) + (r?.s1 === "run" ? lo(L("在查…", "Looking…", "検索中…")) : r?.s1 === "ok" ? lo(found) : ""), r?.s1 === "ok" ? "ok" : "")}
      ${li("2", node(s2, 2), say(eachSay()) + (w.noid && !r ? `<div class="wnote">${L("「来信」没写清每一条靠什么认，每次都会全做一遍", "Letters doesn't say how to tell items apart, so everything is done each time", "「届いたメール」は各件の見分け方を示していないため、毎回すべて実行します")}</div>` : "") + each, s2 === "ok" ? "ok" : "")}
      ${li("3", node(r?.s3, 3), say(L(`每条都有着落后，在${tk("todo", I("todo") + "待办")}里新建一条，标题用${tk("title3", `「${SRC().end}」`)}。`, `Once every one is settled, add one to ${tk("todo", I("todo") + "To-dos")}, titled ${tk("title3", `“${SRC().end}”`)}.`, `すべて片付いたら、${tk("todo", I("todo") + "ToDo")}に追加する。件名は${tk("title3", `「${SRC().end}」`)}。`)) + (r?.s3 === "ok" ? lo(L("记好了", "Added", "追加しました")) : on && s2 === "you" && !r.first ? lo(L("等上面都有着落", "Waiting until everything above is settled", "上がすべて片付くのを待っています")) : ""), r?.s3 === "ok" ? "ok" : r?.end && !r.s3 ? "dim" : "")}
      </ol>
      ${past || on ? "" : `<section class="wh w8past"><div class="h2">${L("跑过的", "Past runs", "実行履歴")}</div>${PASTS().map(([t, b, e, d, x], i) => `<${x ? `button data-a="a8past" data-v="${i}"` : "div"} class="rw">${e ? st("ok") : `<span style="width:16px;flex:none"></span>`}<span class="nm">${t}</span><span class="r"><span class="el">${BY(b)[1]} · ${d}</span></span></${x ? "button" : "div"}>`).join("")}</section>`}
      ${w.on && !past && !w.ask && !r?.first && !(on && s2 !== "you") ? `<div class="w8dm" data-demo>${w.time ? `<button data-a="a8sim" data-v="time">${L("模拟到了 09:00", "Simulate 09:00", "09:00 になったことにする")}</button>` : ""}${w.watch ? `<button data-a="a8sim" data-v="change">${L("模拟报名表变了", "Simulate a change in Signups", "申込表が変わったことにする")}</button>` : ""}</div>` : ""}</div>`;
  }
  const sum = r => { const v = Object.values(r.it), c = (...x) => v.filter(s => x.includes(s)).length, n = c("sent"), d = c("sent", "added", "end") + (r.rested || 0), k = c("kept", "skip"), u = c("half", "chk", "undone", "bad", "tool", "look", "you"); return [L(`做了 ${d} 条`, `${d} done`, `${d} 件完了`), n && L(`发了 ${n} 封`, `${n} sent`, `${n} 通送信`), k && L(`${k} 条你没让做`, `${k} you passed on`, `${k} 件は見送り`), u && L(`${u} 条没做完`, `${u} not finished`, `${u} 件は未完了`)].filter(Boolean).join(L("，", ", ", "、")); };
  REG.flow8 = { meta: () => { const w = w8(), n = waitN(); return { t: ttl(), i: "spark", list: "flows", sub: w.past != null ? "" : (live() || n) ? (n ? L(`${n} 件等你`, `${n} waiting for you`, `${n} 件が確認待ち`) : w.run.first ? L("等你", "Waiting for you", "確認待ち") : L("在跑", "Running", "実行中")) : w.on && w.time ? L(`下次 ${nextAt()}`, `Next ${nextAt()}`, `次回 ${nextAt()}`) : "" }; }, render: view };
  /* 目录里一行写清会不会自己跑 */
  let mb = -1, mn = ""; const inB = () => { if (S.bat !== mb) { mb = S.bat; mn = S.bat == null ? "" : TOPICS()[S.bat]?.n; } return mn; }, mine8 = () => inB() === "124-8", lf = LIST.flows;
  LIST.flows = () => { if (!mine8()) return lf(); const w = w8(), n = waitN(); return { ...lf(), g: [["", [{ v: "flow8", n: ttl(), x: n ? L(`${n} 件等你`, `${n} waiting`, `確認待ち ${n} 件`) : w.on ? (w.time ? lc(when()) : L("一变就跑", "on change", "変更時")) : L("手动", "by hand", "手動"), w: !!n, t: "" }, { v: "flow", n: L("快满时写提醒", "Nearly full reminder", "残席が少ない回の通知"), x: L("手动", "by hand", "手動"), t: "" }]]] }; };

  /* ==== 点一个词，当场换 ==== */
  const pr = (v, n, r = "", o = {}) => `<button class="rw ${o.cur ? "cur" : ""}" data-a="a8set" data-v="${esc(v)}" ${o.off ? "disabled" : ""}>${o.i ? I(o.i) : ""}<span class="nm el">${n}</span><span class="r">${o.cur ? I("check") : r}</span></button>`;
  const ck = (v, on, n, r = "") => `<button class="w8ck" role="menuitemcheckbox" aria-checked="${!!on}" data-a="a8tog" data-v="${v}"><span class="bx">${on ? I("check") : ""}</span><span>${n}</span><span class="r">${r}</span></button>`, tip = t => `<p class="low sm" style="margin:4px 10px 8px;line-height:1.6">${t}</p>`;
  const MENUS = {
    start: () => { const w = w8(); return `${gh(L("让它自己开始", "Have it start by itself", "自動で始める"))}${ck("time", w.time, L("到点", "On a schedule", "決まった時刻に"), w.time ? "" : L("每天、每周、每月…", "daily, weekly, monthly…", "毎日・毎週・毎月…"))}${ck("watch", w.watch, L("一件东西变了", "When something changes", "何かが変わったとき"), w.watch ? "" : L("一张表、一篇文稿…", "a table, a document…", "表・文書…"))}${tip(L("两样可以一起选，都不选就只有你点才开始。选好还要打开，才会自己跑。", "You can choose both. With neither, it starts only when you press. It runs by itself only after you turn it on.", "両方選べます。どちらも選ばなければ、押したときだけ始まります。オンにするまで自動では実行しません。"))}`; },
    time: () => { const w = w8(); return [...new Set([...KDEF, w.rule])].map(k => pr("rule=" + k, RULES[k].t(), "", { cur: rule() === RULES[k] })).join("") + `<hr><div class="wfx"><input class="tx" id="w8at" type="time" value="${w.at}" aria-label="${L("几点", "Time", "時刻")}">${bt(L("用它", "Use", "使う"), "a8at", "", "s")}</div>${pr("more", L("别的重复，或者说一句", "Another repeat, or say it", "ほかの繰り返し、または一文で"), I("chev"))}${tip(L("电脑要开着，Molis 要在运行。错过的不补。", "The computer must be on with Molis running. Missed runs aren't made up.", "パソコンがオンで、Molis が起動している必要があります。逃した回は補いません。"))}`; },
    cond: () => (w8().noid ? pr("x", SRC().all, "", { cur: 1 }) : Object.entries(COND()).map(([k, [n]]) => pr("cond=" + k, n, "", { cur: w8().cond === k })).join("")) + tip(L("让它跳过做过的，这里就查全部。只查最近几天的，隔久了才处理会漏掉。开着时换了范围，要你再看一眼。", "Let it skip done ones and look through everything here. With only recent days, anything left too long is missed. Changing this while it is on asks you again.", "済みのものは飛ばすので、ここではすべてを探します。直近だけにすると、時間がたった分が漏れます。オンのまま範囲を変えると、もう一度確認します。")),
    thing: () => gh(L("盯哪一件", "Which one to watch", "どの変更を見るか")) + Object.entries(THG()).map(([k, [n, i]]) => pr("thing=" + k, n, k === "tick" ? L("还不能盯", "can't yet", "まだ不可") : "", { i, cur: w8().thing === k && w8().watch, off: k === "tick" })).join("") + tip(L("改完停手 2 分钟后跑；一直在改，最多等 30 分钟。只认在 Molis 里做的改动，它自己改的不算。「票根核对」没写清改的是哪一件，先不能盯。", "Runs 2 minutes after changes stop, or 30 minutes at most if they don't. Only changes made in Molis count, not its own. Ticket check doesn't say which item it changed, so it can't be watched yet.", "変更が 2 分止まると実行し、続く場合は最長 30 分で実行します。対象は Molis 内の変更だけで、自分の変更は数えません。「半券チェック」はどれを変えたか示さないため、まだ選べません。")),
    only: () => { const w = w8(); return w.noid ? pr("only=0", L("每次都全做", "Every one, each time", "毎回すべて"), "", { cur: 1 }) + tip(L("「来信」没写清每一条靠什么认，分不出哪些做过。", "Letters doesn't say how to tell items apart, so done ones can't be recognized.", "「届いたメール」は各件の見分け方を示していないため、済んだものを区別できません。")) : pr("only=1", L("没做过的", "Not done yet", "まだのもの"), "", { cur: w.only }) + pr("only=0", L("全部，做过的也再做", "Every one, even if done", "すべて（済みも再実行）"), "", { cur: !w.only }) + tip(L("做完的、你选了不发或跳过的、改到一半的，都算做过。还没改过东西就停下的不算，下次重新来。想重做某一条，在那一条上点。", "Finished ones, ones you passed on, and half-changed ones count as done. Ones stopped before changing anything don't, and start over next time. To redo one, open it.", "完了したもの、見送ったもの、途中まで変更したものは済みとみなします。何も変更しないうちに止まったものは数えず、次回は最初から行います。やり直すには、その件を開きます。")); },
    ans: i => { const p = w8().paths[+i]; return gh(L("哪些结果走这一路", "Results that go this way", "この分岐に進む結果")) + Object.entries(ANS()).map(([k, n]) => { const o = w8().paths.findIndex(x => x.a.includes(k)); return ck(`ans|${i}|${k}`, p.a.includes(k), n, o >= 0 && o !== +i ? L(`现在在第 ${o + 1} 路`, `in path ${o + 1} now`, `今は分岐 ${o + 1}`) : ""); }).join("") + `<hr>${pr("delpath|" + i, L("拿掉这一路", "Remove this path", "この分岐を外す"))}`; },
    els: () => pr("els=end", L("到这里结束", "End here", "ここで終わる"), "", { cur: w8().els === "end" }) + pr("els=you", L("停下来给我看", "Stop and show me", "止めて確認する"), "", { cur: w8().els === "you" }),
    add: i => [["shelf", "shelf", L("置物架 · 放上去", "Shelf · put it there", "シェルフ · 置く"), L("会改内容", "changes things", "内容を変更")], ["add", "table", L("订阅名单 · 加一行", "Subscribers · add a row", "購読者リスト · 1 行追加"), L("会改内容", "changes things", "内容を変更")], ["write", "spark", L("交给 AI · 直接写", "AI · write it straight away", "AI · そのまま書く"), ""], ["tool", "spark", L("交给 AI · 带着工具去做", "AI · work on it with tools", "AI · ツールを使う"), L("要你在", "needs you here", "在席時のみ")]].map(([k, ic, n, r]) => pr(`add|${i}|${k}`, n, r, { i: ic })).join("") + tip(L("和 124-3 的「加一步」是同一个框，这里只列几样。", "The same picker as in 124-3; only a few are listed here.", "124-3 の「手順を追加」と同じ選択画面です。ここでは一部だけ表示しています。")),
    title3: () => gh(L("第 1 步交出的", "From step 1", "手順 1 の結果")) + pr("x", L("查到几条", "How many were found", "見つかった件数")) + gh(L("第 2 步交出的", "From step 2", "手順 2 の結果")) + pr("x", L("做完几条", "How many were done", "完了した件数")) + pr("x", L("你没发的几条", "How many you didn't send", "送らなかった件数")) + tip(L("每一条里面写的、发的，这里用不了：每条走的路不一样。", "What each one wrote or sent can't be used here, because each may take a different path.", "各件の中で書いた内容や送信結果は、進む分岐が異なるため、ここでは使えません。"))
  };
  let alt = false; POPS.a8 = POPS.a82 = () => { const pp = w8().pp, [t, ...x] = pp.split("|"); return { at: `[data-w8="${pp}"]`, w: ["thing", "add", "start"].includes(t) ? 312 : 290, c: "wfm", h: MENUS[t](x.join("|")) }; };
  const anchor = pp => { const e = $(`[data-w8="${pp}"]`), b = e?.closest(".sc"); if (!e || !b) return; const r = e.getBoundingClientRect(), a = b.getBoundingClientRect(); if (r.top < a.top + 10 || r.bottom > a.bottom - 330) b.scrollTop += r.top - a.top - Math.min(150, a.height * .25); };
  const fit8 = () => { const m = $("#pop"), a = $(".app").getBoundingClientRect(); if (m && !m.style.bottom) m.style.maxHeight = Math.max(220, a.bottom - m.getBoundingClientRect().top - 14) + "px"; };
  const show = pp => { const same = S.pop?.startsWith("at|a8") && w8().pp === pp; w8().pp = pp; S.pop = null; draw(); if (same) return; anchor(pp); S.pop = "at|" + ((alt = !alt) ? "a8" : "a82"); draw(); fit8(); setTimeout(() => ($("#pop .rw.cur") || $("#pop .rw, #pop .w8ck"))?.focus({ preventScroll: true })); };
  const shut8 = () => { const pp = w8().pp; S.pop = null; draw(); $(`[data-w8="${pp}"]`)?.focus({ preventScroll: true }); };
  const keep = () => { S.pop = null; draw(); S.pop = "at|" + ((alt = !alt) ? "a8" : "a82"); draw(); fit8(); };
  A.a8pop = v => (RO ? 0 : MENUS[v.split("|")[0]] ? show(v) : toast(L("这个词和 124-3 一样换", "This word changes the same way as in 124-3", "この語の変え方は 124-3 と同じです")));

  /* 你自己改：没多出要做的事就照旧开着；多了，或者换了查询范围，就先停住，看一眼再开。改回点过的样子，照旧开着 */
  const edit = fn => {
    const w = w8(), was = w.on; w.undo = snap(); fn(w); if (w.run?.end) w.run = null; if (w.note === "gone" && (!w.watch || w.thing !== JSON.parse(w.undo).thing)) w.note = null; if (!auto()) return Object.assign(w, { on: 0, ask: 0, note: null, ok: null });
    if (was && extra().length) Object.assign(w, { on: 0, note: "edit" }); else if (was) w.good = snap(); else if (w.note === "edit" && w.ok && !extra().length) Object.assign(w, { on: 1, note: null, ask: 0, good: snap() });
  };
  A.a8undo = () => { const w = w8(); if (!w.good || busy8()) return; /* 还在跑的那次不动 */ Object.assign(w, JSON.parse(w.good), { on: 1, note: null, ask: 0, run: null }); draw(); toast(L("改回来了，照旧自己跑", "Changed back. It runs by itself as before", "元に戻しました。これまでどおり自動で実行します")); };
  A.a8tog = v => {
    const [k, i, a] = v.split("|");
    if (k === "ans") { edit(w => { const p = w.paths[+i], has = p.a.includes(a); w.paths.forEach(x => { x.a = x.a.filter(y => y !== a); }); if (!has) p.a.push(a); }); return keep(); }
    edit(w => { w[k] = w[k] ? 0 : 1; }); w8().ask = 0; keep();
  };
  A.a8set = v => {
    const [k, x] = v.split("=");
    if (v === "more") { S.pop = null; A.repopen("w8"); Object.assign(F(), { rr: w8().rule, rt: 0, re: w8().re, rz: 0, rs: "", rq: "" }); return draw(); } if (v === "x") return shut8();
    if (v.startsWith("add|")) { const [, i, s] = v.split("|"); edit(w => w.paths[+i].st.push(s)); return shut8(); }
    if (v.startsWith("delpath|")) { edit(w => w.paths.splice(+v.split("|")[1], 1)); S.pop = null; return draw(); }
    edit(w => { if (k === "rule") w.rule = x; else if (k === "only") w.only = +x; else if (k === "thing") { w.thing = x; w.watch = 1; } else w[k] = x; }); shut8();
  };
  A.a8at = () => { const x = $("#w8at")?.value; if (x) edit(w => { w.at = x; }); shut8(); };
  A.a8rm = v => { const [i, j] = v.split("|"); edit(w => w.paths[+i].st.splice(+j, 1)); draw(); toast(L("拿掉了这一步", "Step removed", "手順を外しました"), (u => () => { edit(w => Object.assign(w, JSON.parse(u))); draw(); })(w8().undo)); };
  A.a8fork = () => { const u = Object.keys(ANS()).find(a => !w8().paths.some(p => p.a.includes(a))); edit(w => w.paths.push({ id: "p" + ++w.n, a: [u], st: [] })); draw(); $(`[data-w8="add|${w8().paths.length - 1}"]`)?.focus({ preventScroll: true }); };
  /* 平台的重复编辑器：点「好」才算，收起就当没改 */
  const p4 = A.repok, p5 = A.repno, busy8 = () => live() && (toast(L("正在跑，等这次办完再改", "It is running. Change this when the run is finished", "実行中です。この回が終わってから変更してください")), 1);
  A.repok = v => { if (F().rfor !== "w8") return p4(v); if (busy8()) return; const k = F().rr, t = TIMES()[+(F().rt || 0)], e = +(F().re || 0); drop("rep"); edit(w => { w.rule = k; w.at = t; w.re = e; }); draw(); toast(L("改好了：", "Set: ", "設定しました：") + when()); };
  A.repno = v => { if (F().rfor !== "w8") return p5(v); if (busy8()) return; drop("rep"); edit(w => { w.time = 0; }); draw(); toast(L("不按时间自己跑了", "It no longer runs on a schedule", "時刻による自動実行をやめました")); };

  /* ==== 开和关 ==== */
  const swf = () => $('[data-s8="0"] .sw')?.focus({ preventScroll: true });
  A.a8ask = () => { const w = w8(); if (w.note === "gone") return toast(L("盯的东西已经删了，先拿回来或者换一件", "What it watched is deleted. Restore it or choose another first", "変更を見る対象が削除されています。戻すか、別のものを選んでください")); Object.assign(w, { ask: 1, old: 0, keepL: 1 }); draw(); const c = $(".wcard", $('[data-s8="0"]')); c?.scrollIntoView({ block: "nearest", behavior: still() ? "auto" : "smooth" }); $(".wgo .bt", c)?.focus({ preventScroll: true }); };
  A.a8no = () => { w8().ask = 0; draw(); swf(); };
  A.a8old = v => { w8().old = +v; draw(); $(`[data-a=a8old][data-v="${v}"]`)?.focus({ preventScroll: true }); };
  A.a8keep = v => { w8().keepL = +v; draw(); $(`[data-a=a8keep][data-v="${v}"]`)?.focus({ preventScroll: true }); };
  const turnOn = () => { const w = w8(); Object.assign(w, { on: 1, ask: 0, note: null, base: 1, ok: keys(), okc: w.cond }); w.good = snap(); };
  A.a8on = () => { const w = w8(); if (live() && w.run.first) { beat++; w.run = null; } /* 手动那次问的「做不做」，这里已经答了 */ if (w.only) { if (!w.keepL) leftIds().forEach(done1); oldIds().forEach(k => { if (w.old) w.due[k] = 1; else done1(k); }); } turnOn(); draw(); swf(); toast(w.time ? L(`开了。第一次在 ${nextAt()}`, `On. The first run is ${nextAt()}`, `オンにしました。初回は ${nextAt()}`) : L(`开了，在盯着${thn()}`, `On. Watching ${thn()}`, `オンにしました。${thn()}の変更を見ています`)); };
  A.a8sw = () => { const w = w8(); if (!w.on) return A.a8ask(); const l = live() && w.run.by !== "me"; if (l) halt(); Object.assign(w, { on: 0, ok: null, good: null, note: null, owe: 0 }); draw(); swf(); toast(l ? L("关上了，正在跑的那次也停下了", "Off. The run under way has stopped too", "オフにしました。実行中の回も止めました") : L("关上了，不会再自己跑", "Off. It won't run by itself", "オフにしました。自動では実行しません")); };
  A.a8back = () => { const w = w8(); w.note = null; draw(); swf(); toast(L("拿回来了。要自己跑，再打开一次", "Restored. Turn it on again to have it run by itself", "戻しました。自動で実行するには、もう一度オンにしてください")); };
  A.a8unwatch = () => { const w = w8(); w.watch = 0; w.note = null; if (w.good) w.good = JSON.stringify({ ...JSON.parse(w.good), watch: 0 }); if (extra().length) { w.note = "edit"; return draw(); } turnOn(); draw(); toast(L("只留到点，照旧开着", "Only the schedule is kept, and it stays on", "時刻だけを残し、オンのままにしました")); };

  /* ==== 跑：一条一条来，等你的那条不挡后面的 ==== */
  let beat = 0; const wait = (ms, fn) => { const b = beat; setTimeout(() => { if (b === beat && F().w8?.run && !F().w8.run.end) fn(); }, still() ? Math.min(ms, 40) : ms); };
  /* 正在改信时，别的条往前走只换它们自己那一行，光标不动 */
  const paint = () => {
    const a = document.activeElement, mine = a?.closest?.("[data-i8]"); if (!mine || !(a.dataset.w8t || a.dataset.w8b)) { draw(); return; }
    CX = { place: "c", p: S.fp }; const t = document.createElement("div"); t.innerHTML = view("flow8"); const swap = q => { const x = $(".paper .ct " + q), y = $(q, t); if (x && y && !x.contains(a)) x.replaceWith(y); };
    for (const x of $$("[data-i8]", t)) if (x.dataset.i8 !== mine.dataset.i8) swap(`[data-i8="${x.dataset.i8}"]`); for (const k of ["0", "1", "3"]) swap(`[data-s8="${k}"]`); swap('[data-s8="2"]>.wnode'); swap(".w8m"); swap(".hd"); foot();
  };
  const set = (k, s) => { w8().run.it[k] = s; if (s === "you") delete S.done.w8; paint(); };
  let hn = 0; const log = () => { const w = w8(), r = w.run, e = [(t => L(`今天 ${t}`, `Today, ${t}`, `今日 ${t}`))(r.by === "time" ? w.at : "10:21"), r.by, r.end === "ok" ? "ok" : "", r.zero ? L("没有新来的", "Nothing new", "新着なし") : sum(r), JSON.parse(JSON.stringify(r))]; for (const k in r.it) if (DONE.includes(r.it[k]) || ["half", "chk"].includes(r.it[k])) done1(k); r.hid ||= "h" + ++hn; e[4].hid = e[5] = r.hid; const i = w.hist.findIndex(h => h[5] === r.hid); if (i >= 0) w.hist[i] = e; else w.hist.unshift(e); };
  /* 停下、关上：在发在改的要核对，改过东西的算一半，没改过的下次重新来，本来就等着核对的不动 */
  const halt = () => { const w = w8(), r = w.run; beat++; if (r.s1 === "run") r.s1 = null; for (const k in r.it) { const s = r.it[k]; if (["send", "add", "go"].includes(s)) r.it[k] = "chk"; else if (["you", "tool", "look", "bad", "wait", "judge", "write"].includes(s)) r.it[k] = !["wait", "judge"].includes(s) && chg(r, k) ? "half" : "undone"; } r.left = leftOf(r); Object.assign(r, { first: 0, q: [], halted: 1, end: "stop" }); for (const k in r.prev || {}) if (r.it[k] === "undone") r.it[k] = r.prev[k]; if (["busy", "cut"].includes(w.note)) w.note = null; w.open = null; log(); };
  const tell = () => { const w = w8(), r = w.run; if (r.by === "me" || r.told) return; r.told = 1; toast(L(`「${esc(ttl())}」停下来等你：${waitN()} 件`, `“${esc(ttl())}” is waiting for you: ${waitN()}`, `「${esc(ttl())}」が確認を待っています：${waitN()} 件`), () => { w.open = null; A.a8open(Object.keys(r.it).find(k => ASK.includes(r.it[k]))); }, L("看一眼", "Have a look", "確認する")); $(".toast")?.classList.add("w8t"); };
  /* 等你的都了结了：到点跳过的话收掉；欠着一次的，这时补跑 */
  const owed = () => { const w = w8(); if (open8()) return; if (w.note === "busy") w.note = null; if (w.owe && w.on) { w.owe = 0; w.arr.includes("e") || w.arr.push("e"); const b = beat; setTimeout(() => { if (b === beat && w.on) begin("change"); }, still() ? 60 : 1100); } draw(); };
  const settle = () => {
    const w = w8(), r = w.run, v = Object.values(r.it); if (v.some(s => ACT.includes(s))) return paint(); if (r.q?.length) return paint(); r.left = leftOf(r);
    if (v.some(s => ASK.includes(s))) { if (r.halted && !v.includes("you")) { r.end = "stop"; log(); draw(); return owed(); } if (sends().length && !w.open) w.open = sends()[0]; paint(); foot(); return tell(); }
    if (r.halted && (Object.keys(r.it).some(k => r.it[k] === "undone" && w.due[k]) || r.left)) { r.end = "stop"; log(); draw(); return owed(); } const fin = () => { r.s3 = "ok"; r.end = "ok"; w.open = null; r.halted = 0; if (w.note === "cut") w.note = null; log(); draw(); owed(); }; if (r.s3 === "ok") return fin(); r.s3 = "run"; draw(); wait(600, fin);
  };
  function go1(k, j) {
    const r = w8().run, st1 = pathOf(k, r)?.st || [], x = st1[j]; (r.at ||= {})[k] = j;
    if (!x) { set(k, st1.includes("send") ? "sent" : st1.includes("add") ? "added" : "end"); return walk(); }
    if (x === "send") { set(k, "you"); return walk(); } if (x === "tool" && r.by !== "me" && !r.here?.[k]) { set(k, "tool"); return walk(); }
    set(k, x === "write" ? "write" : x === "add" ? "add" : "go"); wait(x === "write" ? 900 : 420, () => go1(k, j + 1));
  }
  const walk = () => { const r = w8().run, k = Object.keys(r.it).find(x => r.it[x] === "wait"); if (Object.values(r.it).some(s => ["judge", "write", "add", "go"].includes(s))) return; if (!k) return r.q?.length ? rest() : settle(); set(k, "judge"); wait(480, () => { if (pathOf(k, r)) return go1(k, 0); set(k, (r.els || w8().els) === "you" ? "look" : "end"); walk(); }); };
  const rest = () => { const r = w8().run; wait(260, () => { const l = r.q.splice(0, 9); l.forEach(done1); r.rested = (r.rested || 0) + l.length; paint(); r.q.length ? rest() : settle(); }); };
  const take = ks => { const w = w8(), r = w.run; for (const k of ks) if (!w.did[k]) w.due[k] = 1; r.it = Object.fromEntries(ks.filter(man).map(k => [k, "wait"])); r.q = ks.filter(k => !man(k)); r.hidden = r.q.slice(); draw(); walk(); };
  const begin = by => {
    const w = w8(); beat++; S.pop = null; Object.assign(w, { past: null, ask: 0, open: null, d: {}, def: 0, run: { by, s1: "run", it: {}, paths: JSON.parse(JSON.stringify(w.paths)), els: w.els } }); if (w.note === "missed") w.note = null; draw(); const b = $(".paper .ct .sc"); if (b) b.scrollTop = 0;
    wait(620, () => {
      const r = w.run; if (w.base && !w.arr.length) w.arr = ["a", "b", "c", "d"]; /* 到这时，新来了四条 */
      const all = rows(), T = all.length, ks = all.filter(k => !w.only || !w.did[k]), n = ks.length; r.s1 = "ok";
      if (by === "me" && w.only && (!w.base || w.okc !== w.cond) && n) { /* 换了范围也算第一次，再问一遍 */ r.found = L(`查到 ${T} 条`, `${T} found`, `${T} 件見つかりました`); r.first = n; return draw(); }
      if (!n) { if (by === "me") Object.assign(w, { base: 1, okc: w.cond }); Object.assign(r, { zero: 1, end: "ok", found: L(`查到 ${T} 条，都做过`, `${T} found, all done before`, `${T} 件すべて済み`) }); log(); return draw(); }
      r.found = w.only ? L(`查到 ${T} 条，${n} 条没做过`, `${T} found, ${n} not done yet`, `${T} 件中、まだのもの ${n} 件`) : L(`查到 ${T} 条`, `${T} found`, `${T} 件見つかりました`); take(ks);
    });
  };
  A.a8go = () => begin("me");
  /* 上一次还有没了结的（在跑、等你、没做成、要核对、做了一半），到点就跳过，变了就记着欠一次 */
  const open8 = () => waitN() || w8().hist.reduce((n, h) => n + Object.values(h[4]?.it || {}).filter(s => ASK.includes(s)).length, 0);
  A.a8sim = v => { if (live() || open8()) { if (v === "time") w8().note = "busy"; else w8().owe = 1; return draw(); } if (v === "change" && w8().arr.length && !w8().arr.includes("e")) w8().arr.push("e"); begin(v); };
  A.a8first = v => { const w = w8(), r = w.run, ks = rows().filter(k => !w.did[k]), n = ks.length; r.first = 0; w.base = 1; w.okc = w.cond; if (v === "1") return take(ks); ks.forEach(done1); r.zero = 1; r.end = "ok"; log(); draw(); toast(L(`这 ${n} 条记成做过，以后只做新来的`, `These ${n} are marked done. Only new ones from now on`, `この ${n} 件を済みにしました。今後は新着だけ実行します`)); };
  A.a8stop = () => { halt(); draw(); toast(L("停下了，做完的都留着", "Stopped. What was finished is kept", "停止しました。完了した分は残っています")); };
  A.a8def = () => { w8().def = w8().def ? 0 : 1; draw(); $("[data-a=a8def]")?.focus({ preventScroll: true }); };
  A.a8open = k => { const w = w8(); w.open = w.open === k ? null : k; draw(); const e = $(`[data-i8="${k}"]`); e?.scrollIntoView({ block: "nearest", behavior: still() ? "auto" : "smooth" }); $(".w8r", e)?.focus({ preventScroll: true }); };
  const after = k => { const n = sends().find(x => x !== k); w8().open = n || null; draw(); if (n) { const e = $(`[data-i8="${n}"]`); e?.scrollIntoView({ block: "nearest", behavior: still() ? "auto" : "smooth" }); $(".wgo .bt", e)?.focus({ preventScroll: true }); } };
  const wake = k => { const w = w8(); if (w.past != null) { w.run = JSON.parse(JSON.stringify(PASTS()[w.past][4])); w.past = null; } w.run.end = 0; (w.run.here ||= {})[k] = 1; }; /* 从「跑过的」里接着办，就回到那一次 */
  A.a8send = k => { wake(k); w8().run.it[k] = "send"; after(k); wait(900, () => go1(k, posOf(w8().run, k) + 1)); };
  A.a8kept = k => { wake(k); w8().run.it[k] = "kept"; after(k); settle(); };
  A.a8skip = k => { wake(k); w8().open = null; w8().run.it[k] = "skip"; draw(); settle(); };
  A.a8end = k => { wake(k); w8().open = null; w8().run.it[k] = "end"; draw(); settle(); };
  A.a8was = A.a8past1 = k => { wake(k); w8().open = null; go1(k, posOf(w8().run, k) + 1); };
  A.a8retry = k => { const w = w8(); wake(k); const was = w.run.it[k], j = was === "bad" ? 0 : posOf(w.run, k); w.open = pathOf(k, w.run)?.st[j] === "send" ? k : null; go1(k, j); };
  A.a8tool = k => { wake(k); w8().open = null; go1(k, posOf(w8().run, k)); };
  A.a8redo = k => { wake(k); (w8().run.prev ||= {})[k] = w8().run.it[k]; w8().open = null; w8().run.it[k] = "wait"; draw(); walk(); };
  A.a8past = v => { w8().def = 0; w8().past = v === "" ? null : +v; w8().open = null; draw(); const b = $(".paper .ct .sc"); if (b) b.scrollTop = 0; };

  document.addEventListener("input", e => { const t = e.target, k = t.dataset; if (!k) return; if (t.matches?.("[data-w8ttl]")) w8().title = t.textContent; if (k.w8t) (w8().d[k.w8t] ||= {}).t = t.value; if (k.w8b) (w8().d[k.w8b] ||= {}).b = t.innerText; });
  document.addEventListener("keydown", e => {
    if (e.isComposing || e.keyCode === 229) return; const t = e.target;
    if (t.id === "w8at" && e.key === "Enter") { e.preventDefault(); return A.a8at(); } if (t.matches?.("[data-w8ttl]") && e.key === "Enter") { e.preventDefault(); return t.blur(); }
    if (t.closest?.(".wfm") && S.pop?.startsWith("at|a8") && ["ArrowDown", "ArrowUp"].includes(e.key)) { const l = $$(".rw:not([disabled]),.w8ck", t.closest(".wfm")), i = l.indexOf(document.activeElement); if (!l.length) return; e.preventDefault(); l[(i + (e.key === "ArrowDown" ? 1 : -1) + l.length) % l.length].focus(); }
  });
  /* 等你点头的，框里的圆也算它一件 */
  DEC.push({ id: "w8", undo: false, i: "spark", open: "flow8", when: () => mine8() && live() && sends().length > 0, from: () => ttl(), q: () => { const k = sends()[0]; return k ? L(`发给${man(k).n}？还有 ${sends().length - 1} 封`, `Send to ${man(k).n}? ${sends().length - 1} more after this`, `${man(k).n}さんに送りますか？ほか ${sends().length - 1} 通`) : ""; }, body: () => { const k = sends()[0]; return k ? `<div class="box" style="margin-top:8px;padding:11px 14px;font-size:14px;line-height:1.7"><div class="b">${esc(tOf(k))}</div>${esc(bOf(k))}</div>` : ""; }, opts: [{ t: () => L("发出", "Send", "送信"), run: () => { A.a8send(sends()[0]); if (sends().length) delete S.done.w8; }, then: () => L("在发了", "Sending", "送信中です") }, { t: () => L("不发这封", "Don't send this one", "この 1 通は送らない"), run: () => { A.a8kept(sends()[0]); if (sends().length) delete S.done.w8; }, then: () => L("没有发，写好的留着", "Not sent. What was written is kept", "送信していません。下書きは残っています") }] });

  /* ==== 屏 ==== */
  const ON = { time: 1, on: 1, base: 1 }, okd = (o = {}) => { const w = Object.assign(w8(), o); w.ok = keys(); w.okc = w.cond; w.good = snap(); return w; }, others = () => { const w = w8(); w.paths = [P0()[0]]; okd(); w.paths = P0(); w.on = 0; draw(); };
  const at8 = (o = {}, run) => () => { beat++; delete S.done.w8; F().rr = ""; F().rfor = ""; F().w8 = fresh(o); one("flow8"); if (o.on || o.note) { okd(); draw(); } if (w8().run) Object.assign(w8().run, { paths: JSON.parse(JSON.stringify(w8().paths)), els: w8().els }); { const w = w8(), it = o.run?.it || {}; if (o.base) rows().forEach(done1); if (o.run && !o.run.first) w.arr = ["a", "b", "c", "d"]; if (o.run?.zero) w.arr.forEach(done1); for (const k in it) if (DONE.includes(it[k]) || ["half", "chk"].includes(it[k])) done1(k); else w.due[k] = 1; } if (o.run?.end) { log(); draw(); } run?.(); const q = $(".w8d") || (o.note && $('[data-s8="0"]')); if (q && w8().open) requestAnimationFrame(() => q.scrollIntoView({ block: "nearest" })); };
  const pop = pp => () => setTimeout(() => show(pp), 40), R8 = (it, o = {}) => ({ by: "time", s1: "ok", found: L("查到 40 条，4 条没做过", "40 found, 4 not done yet", "40 件中、まだのもの 4 件"), it, ...o });
  const FOUR = { a: "you", b: "added", c: "you", d: "added" };
  const bs = BATCHES.findIndex(x => x.b === "124-3");
  BATCHES.splice(bs + 1, 0, { b: "124-8", f: () => ({ n: L("工作流自己开始", "Workflows that start themselves", "自動で始まるワークフロー"), s: [
    ["w8", L("搭好的样子", "A finished one", "できあがり"), L("开始也是一句话，默认只有你点才跑；分路和逐条做写在那一步里面", "Starting is a sentence too, and by default only you start it. Paths and one-by-one work sit inside the step", "開始も 1 文。既定では押したときだけ。分岐と 1 件ずつの処理は手順の中に"), at8()],
    ["w8-start", L("怎么开始", "How it starts", "始め方"), L("到点、一件东西变了，可以一起选；选了还没开", "On a schedule, when something changes, or both. Choosing doesn't turn it on", "時刻、変更時、または両方。選んだだけではオンにならない"), at8({}, pop("start"))],
    ["w8-time", L("设时间", "Set the time", "時刻を決める"), L("常用的直接点；别的重复用平台同一个编辑器，在右边打开", "Common ones are one tap. Anything else uses the shared repeat editor on the right", "よく使うものはすぐ選べる。ほかは共通の繰り返し設定を右側に開く"), at8({ time: 1 }, pop("time"))],
    ["w8-watch", L("盯哪一件", "What to watch", "どの変更を見るか"), L("插件没写清改了哪一件的，不能盯，直接说", "Plugins that don't say what they changed can't be watched, and it says so", "何を変えたか示さないプラグインは選べず、理由を表示"), at8({ watch: 1 }, pop("thing"))],
    ["w8-on", L("打开前", "Before turning on", "オンにする前"), L("平台列出会读什么、改什么、哪几步等你；已有的默认不做", "Molis lists what it reads, changes and waits for. Existing items are skipped by default", "読むもの・変更するもの・確認待ちになる手順を一覧。既にある分は既定で除外"), at8({ time: 1, ask: 1 })],
    ["w8-ready", L("开着", "On", "オン"), L("写清下次几点；下面能模拟到点", "Shows the next time. Simulate it below", "次回の時刻を表示。下で時刻をシミュレート"), at8({ ...ON })],
    ["w8-both", L("两样一起", "Both", "両方"), L("到点或者一变都会跑，做过的记在一处，不重复", "Runs on schedule and on change, and never repeats what's done", "時刻でも変更時でも実行。済んだものは繰り返さない"), at8({ ...ON, watch: 1 })],
    ["w8-away", L("到点了，你不在", "On time, you're away", "時刻になり不在"), L("一条一条做，不用你的做完，信停着等你", "Goes one by one, finishes what doesn't need you, and holds the emails", "1 件ずつ進め、確認不要の分を終え、メールは止めて待つ"), at8({ ...ON }, () => setTimeout(() => begin("time"), 250))],
    ["w8-back", L("你回来", "You're back", "戻ってきたら"), L("信就在那一条下面，发完接着看下一封", "Each email sits under its own item, and the next follows when you send", "メールは各件の下に。送ると続けて次を表示"), at8({ ...ON, run: R8(FOUR), open: "a" })],
    ["w8-done", L("都办完了", "All done", "すべて完了"), L("点开任何一条看它走了哪条路，也能只重做这一条", "Open any item to see the path it took, or redo just that one", "どの件も開いて経路を確認でき、その 1 件だけやり直せる"), at8({ ...ON, run: R8({ a: "sent", b: "added", c: "kept", d: "added" }, { s3: "ok", end: "ok" }), open: "a" })],
    ["w8-told", L("停下时的通知", "The notice", "停止時の通知"), L("自己跑的停下来等你，每次通知一次；顺利跑完不打扰", "One notice when a run stops for you. A run that finishes stays quiet", "確認待ちで止まると 1 回だけ通知。無事に終わったときは通知しない"), at8({ ...ON, run: R8(FOUR) }, () => { tell(); clearTimeout(toast.t); })],
    ["w8-next", L("第二天，没有新来的", "Next day, nothing new", "翌日、新着なし"), L("做过的不再做，后面的也不跑", "Done ones aren't repeated, and later steps don't run", "済んだものは繰り返さず、以降も実行しない"), at8({ ...ON, run: R8({}, { zero: 1, end: "ok", found: L("查到 40 条，都做过", "40 found, all done before", "40 件すべて済み") }) })],
    ["w8-first", L("自己点，第一次", "By hand, first time", "手動の初回"), L("手动第一次跑，也先问已有的做不做", "The first run by hand also asks about existing items", "手動の初回も、既にある分を実行するか確認"), at8({ run: R8({}, { by: "me", first: 36, found: L("查到 36 条", "36 found", "36 件見つかりました") }) })],
    ["w8-range", L("换了查询范围", "A different range", "範囲の変更"), L("先停住，重新报有几条没做过，再问已有的做不做", "It stops, counts again, and asks about existing items once more", "止めて数え直し、既にある分を実行するか改めて確認"), at8({ ...ON, cond: "week" }, () => { edit(w => { w.cond = "all"; }); w8().ask = 1; draw(); })],
    ["w8-path", L("分路", "Paths", "分岐"), L("每个结果只走一路，没安排的归「其它」", "Each result takes one path. The rest go to “anything else”", "各結果は 1 つの分岐へ。残りは「それ以外」に"), at8({}, pop("ans|1"))],
    ["w8-after", L("分路后面能用什么", "What later steps can use", "分岐の後で使えるもの"), L("里面写的、发的用不了，能用几条做完了", "Not what was written inside, but how many were done", "中で書いた内容は使えず、完了件数などは使える"), at8({}, pop("title3"))],
    ["w8-only", L("只做没做过的", "Only what's not done", "まだのものだけ"), L("怎么算做过写在菜单里；想全做也能换", "The menu says what counts as done. You can switch to all", "何を済みとするかはメニューに。すべてにも変更可"), at8({}, pop("only"))],
    ["w8-noid", L("认不出做过没有", "Can't tell what's done", "済みを見分けられない"), L("插件没写清靠什么认，直说每次会全做", "The plugin gives no way to tell, so it says everything is done each time", "見分け方がないため、毎回すべて実行と明示"), at8({ time: 1, only: 0, noid: 1, ask: 1, paths: [{ id: "p1", a: ["need"], st: ["write", "send"] }] })],
    ["w8-fail", L("有一条没成", "One failed", "1 件だけ失敗"), L("别的照做；这一条再试或跳过", "The rest go on. Retry this one or skip it", "ほかは進む。その 1 件はやり直すかスキップ"), at8({ ...ON, run: R8({ a: "bad", b: "added", c: "you", d: "added" }), open: "a" })],
    ["w8-tool", L("要你在的一步", "A step that needs you", "在席が必要な手順"), L("带着工具做的，没人在时停下等你开始", "Work with tools waits for you to start it", "ツールを使う手順は、開始されるまで待つ"), at8({ ...ON, paths: [{ id: "p1", a: ["need"], st: ["tool"] }, { id: "p2", a: ["no"], st: ["add"] }], run: R8({ a: "tool", b: "added", c: "tool", d: "added" }), open: "a" })],
    ["w8-off", L("跑着关上", "Off mid-run", "実行中にオフ"), L("那次也停；改了一半的说清停在哪，没动过的下次再做", "That run stops too. Half-done items say where they stopped; untouched ones wait for next time", "その回も止まる。途中のものは止まった所を示し、手つかずの分は次回に"), at8({ time: 1, base: 1, okc: "all", run: R8({ a: "half", b: "added", c: "undone", d: "undone" }, { halted: 1, end: "stop" }), open: "a" })],
    ["w8-busy", L("上次还等着你", "Last one still waiting", "前回が確認待ち"), L("到点先跳过，新来的下次一起做", "The scheduled run is skipped, and new ones wait for the next", "時刻の回は飛ばし、新着は次回まとめて"), at8({ ...ON, note: "busy", run: R8(FOUR) })],
    ["w8-owe", L("又变了", "Changed again", "また変わった"), L("记下欠一次，这次办完再跑，攒几次都只补一次", "It owes one more run, however many changes there were", "この回が終わったらもう 1 回だけ実行"), at8({ watch: 1, on: 1, base: 1, owe: 1, run: R8(FOUR, { by: "change" }) })],
    ["w8-edit", L("你加了一步", "You added a step", "手順を追加した"), L("多了要做的事才停住再问；改措辞不影响", "It stops and asks only when there is more to do. Rewording is fine", "することが増えたときだけ止めて確認。文言の変更は影響なし"), at8({ ...ON }, () => { edit(w => w.paths[1].st.push("shelf")); w8().ask = 1; draw(); })],
    ["w8-ai", L("助理改过", "Changed by the assistant", "アシスタントが変更"), L("别人改了任何一处都关上，写清改了什么", "Any change by someone else turns it off and shows what changed", "自分以外の変更はどれもオフにし、内容を表示"), at8({ ...ON, note: "ai" }, others)],
    ["w8-sync", L("另一台电脑", "Another computer", "別のパソコン"), L("那边改过，这边就关上，写清改了什么；那边在跑就先提醒", "Changed there, it turns off here and shows what changed. It warns if that one runs it too", "別の側で変更されるとここではオフにし、内容を表示。もう一方で実行中なら知らせる"), at8({ ...ON, note: "sync", other: 1 }, () => { others(); w8().ask = 1; draw(); })],
    ["w8-gone", L("盯的东西删了", "Watched item deleted", "対象が削除された"), L("关上并说明，拿回来或者换一件", "It turns off and says why. Restore it or choose another", "オフにして理由を表示。戻すか、別のものを選ぶ"), at8({ watch: 1, thing: "venue", note: "gone" })],
    ["w8-missed", L("错过了", "Missed", "逃した回"), L("电脑没开就不补，想补自己点一次", "Not made up if the computer was off. Run it yourself if you like", "パソコンがオフなら補わない。必要なら手動で実行"), at8({ ...ON, note: "missed" })],
    ["w8-cut", L("跑到一半断了", "Cut off midway", "途中で切れた"), L("重启后告诉你；不知道发没发的，先核对", "It tells you after a restart. Check anything that may have been sent", "再起動後に知らせる。送信したか不明なものは先に確認"), at8({ ...ON, note: "cut", run: R8({ a: "chk", b: "added", c: "you", d: "added" }), open: "a" })],
    ["w8-loop", L("来回触发", "Going in circles", "循環した"), L("两个工作流互相带着跑，停住并写明是谁", "Two workflows kept starting each other. It stops and names the other", "2 つのワークフローが互いを起動。止めて相手を示す"), at8({ time: 1, watch: 1, note: "loop" })],
    ["w8-past", L("看以前的一次", "A past run", "過去の実行"), L("写清是到点、变了还是你开始的", "Says whether it was the schedule, a change or you", "時刻・変更・手動のどれで始まったかを表示"), at8({ ...ON, past: 0 })]
  ] }) });
})();
