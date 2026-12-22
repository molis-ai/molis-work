/* 124-3 工作流：任何插件的东西和能力串起来，中间交给 AI、加判断、停下来等我（改了什么、为什么写在 README「124-3 怎么做」）。
   沿用初版的「一步一句话」：带下划线的词都能点着换；结果、要我定的事、出了什么问题，都写在那一步下面，不开第二页。
   第一段只有「我点一次开始」；定时、一变就开始、分路、逐条做归第二段，这里不画。全部是模拟数据。 */
(() => {
  document.head.insertAdjacentHTML("beforeend", `<style id="w124">
.wf{list-style:none;margin:18px 0 0;padding:0}.ws{display:grid;grid-template-columns:24px minmax(0,1fr);column-gap:14px;position:relative;padding:0 0 26px;scroll-margin:24px 0 calc(var(--ftb,96px) + 34px)}
.ws:not(:last-child)::before{content:"";position:absolute;left:11.5px;top:28px;bottom:2px;width:1px;background:var(--line)}.ws.ok:not(:last-child)::before{background:var(--edge)}
.wnode{width:24px;height:24px;border-radius:50%;display:grid;place-items:center;font-size:12px;font-weight:600;background:var(--mist);color:var(--soft);position:relative;font-variant-numeric:tabular-nums}.wnode svg.i{width:14px;height:14px;stroke-width:2.2}
.wnode.ok{background:none;color:var(--ok)}.wnode.ok svg.i{width:17px;height:17px}.wnode.you{background:none}.wnode.you::before{content:"";width:9px;height:9px;border-radius:50%;background:var(--dot)}
.wnode.run{background:none;color:var(--accent)}.wnode.run::after{content:"";position:absolute;inset:0;border-radius:50%;border:1.6px solid color-mix(in srgb,var(--accent) 20%,transparent);border-top-color:var(--accent);animation:wspin .9s linear infinite}@keyframes wspin{to{transform:rotate(1turn)}}.still .wnode.run::after{animation:none}
.ws.dim :is(.wsn,.wnode,.wsay){opacity:.45}.wb{min-width:0;padding-top:0}.wsn{font-size:14.5px;line-height:1.75;overflow-wrap:anywhere}
.wtok{font-weight:600;line-height:1.35;border-bottom:1.5px solid var(--edge);margin:0 3px;text-align:left}.wtok:hover,.wtok[data-on]{border-color:var(--ink)}.wtok svg.i{display:inline-block;width:14px;height:14px;vertical-align:-2px;margin-right:4px;color:var(--low)}.wtok.none{color:var(--low);border-bottom-style:dashed}.ro .wtok{border-color:transparent;pointer-events:none;margin:0 2px}
.wnum{display:inline-grid;place-items:center;width:16px;height:16px;border-radius:50%;background:var(--hov2);font-size:10.5px;font-weight:650;margin-right:4px;vertical-align:1.5px;font-variant-numeric:tabular-nums}.ws.lit .wnode{background:var(--acs);color:var(--accent)}
.wsay{margin-top:8px;padding:10px 14px;border-radius:12px;background:var(--mist);font-size:14px;line-height:1.7;outline:none;overflow-wrap:anywhere}.wsay:focus{box-shadow:inset 0 0 0 1.5px var(--accent)}.wsay:empty::before{content:attr(data-ph);color:var(--low)}.ro .wsay{background:none;padding:0;margin-top:2px;color:var(--low);font-size:13px}
.wnote{display:flex;align-items:center;gap:6px;margin-top:4px;font-size:12.5px;color:var(--low);line-height:1.6}.wnote svg.i{width:14px;height:14px;flex:none}
.wpb{display:flex;align-items:center;flex-wrap:wrap;gap:6px 10px;margin-top:8px;font-size:13.5px;line-height:1.6}.wpb>span{flex:1 1 220px}
.wr{margin-top:8px;animation:win .26s var(--ease)}@keyframes win{from{opacity:0;transform:translateY(4px)}}.still .wr{animation:none}
.wrow{display:flex;gap:10px;min-height:36px;align-items:center;font-size:14px}.wrow+.wrow{border-top:1px solid var(--rule)}.wr.box{padding:4px 16px}.wr.box.wtx{padding:12px 16px 14px;font-size:14px;line-height:1.75}.wtx .b{font-size:14.5px}.wtx p{margin:3px 0 0}
.wfold{display:flex;align-items:center;gap:6px;max-width:100%;margin-top:6px;color:var(--low);font-size:13px;text-align:left}.wfold:hover{color:var(--ink)}.wfold svg.i{width:13px;height:13px;flex:none}
.wm{opacity:0;position:absolute;right:-38px;top:-3px}.ws:hover .wm,.ws:focus-within .wm,.wm[data-on]{opacity:1}.phone .wm,.nar .wm{opacity:1;right:-6px}.phone .wf:not(.ro) .wsn,.nar .wf:not(.ro) .wsn{padding-right:30px}@media (hover:none){.wm{opacity:1}}
.wm svg.i{stroke-width:2.8}.phone .wsn{line-height:2.05}
.wins{position:absolute;left:1px;bottom:0;width:22px;height:22px;border-radius:50%;display:grid;place-items:center;background:var(--paper);color:var(--low);box-shadow:0 0 0 1px var(--line);opacity:0;z-index:1;transform:scale(.8);transition:opacity .12s,transform .16s var(--ease)}.wins svg.i{width:12px;height:12px;stroke-width:2.2}.ws:hover .wins,.wins:focus-visible,.wins[data-on]{opacity:1;transform:none}.wins:hover{color:var(--ink);box-shadow:0 0 0 1px var(--ink)}.phone .wins{display:none}@media (hover:none){.wins{display:none}}
.wend{display:flex;align-items:center;gap:14px;min-height:34px;margin:-2px 0 0;font-size:14px;font-weight:530;color:var(--soft)}.wend:hover{color:var(--ink)}.wend>span{width:24px;height:24px;border-radius:50%;display:grid;place-items:center;box-shadow:inset 0 0 0 1px var(--line)}.wend svg.i{width:13px;height:13px;stroke-width:2}
.wcard{margin-top:10px;padding:18px 20px 16px;animation:win .26s var(--ease)}.wkv{display:grid;grid-template-columns:4.2em minmax(0,1fr);gap:10px;align-items:center;margin-top:10px;font-size:14px}.wkv>span:first-child{color:var(--low);font-size:13px}.wkv .tx{height:38px}.wbody{grid-column:2;border-radius:10px;box-shadow:inset 0 0 0 1px var(--line);padding:10px 14px;line-height:1.75;outline:none;min-height:76px;white-space:pre-wrap;overflow-wrap:anywhere}.wbody:focus{box-shadow:inset 0 0 0 1.5px var(--accent)}.wkv.top{align-items:start}.wkv.top>span:first-child{padding-top:10px}
.wto{display:flex;flex-wrap:wrap;gap:2px 14px;font-size:13px;color:var(--low);line-height:1.7}.wgo{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin-top:16px}.wgo .low{flex:1 1 180px;font-size:12.5px;line-height:1.5}
.wpk .tx{height:38px}.menu .wpk>.tx{position:sticky;top:0;z-index:1;box-shadow:0 0 0 6px var(--float)}.wpk .rw .r{color:var(--low);font-size:12px;font-weight:400}.wpk .rw .nm{flex:0 1 auto}.wpk .rw{font-weight:500}.wbk{display:flex;align-items:center;gap:6px;min-height:36px;padding:0 6px;font-weight:600;font-size:14px;border-radius:9px;width:100%}.wbk:hover{background:var(--hov)}.wbk svg.i{width:15px;height:15px;color:var(--low)}
.wpk.in{margin-top:18px}.wpk.in .tx{height:44px}.menu .wfx{display:flex;gap:6px;align-items:center;padding:6px 6px 4px}.menu .wfx .tx{height:34px;padding:0 10px;font-size:13.5px}.menu .wfx .bt{height:34px}
[data-wttl]:empty::before{content:attr(data-ph);color:color-mix(in srgb,var(--ink) 34%,var(--paper))}.wask{display:flex;align-items:flex-start;gap:9px;margin-top:12px;text-align:left;font-size:13.5px;line-height:1.6;color:var(--soft)}.wask svg.i{width:15px;height:15px;margin-top:3px;flex:none;color:var(--accent)}.wask:hover{color:var(--ink)}.wask u{text-decoration-color:var(--edge);text-underline-offset:4px}.wpk.in .wcols{display:grid;grid-template-columns:1fr 1fr;gap:0 34px}
.wh{margin-top:38px}.wh .rw{min-height:40px}.wpast{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:10px 0 0;padding:8px 8px 8px 14px;border-radius:11px;background:var(--mist);font-size:13.5px}.wpast .sp{flex:1}
.wchips{display:flex;flex-wrap:wrap;gap:6px;padding:4px 6px 6px}.wchips .chip{height:28px}
@container (max-width:600px){.wpk.in .wcols{grid-template-columns:1fr}.ws{column-gap:11px}.wkv{grid-template-columns:1fr;gap:4px}.wbody{grid-column:1}.wkv.top>span:first-child{padding-top:0}.wcard{padding:16px 16px 14px}}
@media (prefers-reduced-motion:reduce){.wnode.run::after,.wr,.wcard{animation:none}}
</style>`);
  P.more ||= "M6 12h.01M12 12h.01M18 12h.01";

  /* ==== 东西和能力：插件声明什么，这里就列什么；自己做的插件和别的一样 ==== */
  const TH = () => ({
    signup: { n: L("报名表", "Signups", "申込表"), i: "table", ab: ["query", "sum", "addrow"] },
    subs: { n: L("订阅名单", "Subscribers", "購読者リスト"), i: "table", ab: ["query", "sum", "addrow"] },
    guide: { n: L("周六入场指引", "Saturday entry guide", "土曜の入場案内"), i: "doc", ab: ["read", "append"] },
    venue: { n: L("场地通知", "Venue notice", "会場からの連絡"), i: "mail", ab: ["read", "inbox"] },
    mail: { n: L("邮箱", "Mail", "メール"), i: "mail", by: "Gmail", g: 1, ab: ["send", "find"] },
    todo: { n: L("待办", "To-dos", "ToDo"), i: "todo", g: 1, ab: ["newtodo", "due"] },
    cal: { n: L("日历", "Calendar", "カレンダー"), i: "cal", g: 1, ab: ["newev"] },
    shelf: { n: L("置物架", "Shelf", "シェルフ"), i: "shelf", g: 1, ab: ["put"] },
    tick: { n: L("票根核对", "Ticket check", "半券チェック"), i: "brush", by: L("你做的", "made by you", "自作"), g: 1, ab: ["check"] }
  });
  /* e：w 会改内容，s 往外发；f：要填的空 */
  const AB = () => ({
    query: { n: L("查出符合条件的行", "Find matching rows", "条件に合う行を探す") }, sum: { n: L("汇总一列", "Add up a column", "列を集計する") },
    addrow: { n: L("加一行", "Add a row", "行を追加する"), e: "w", f: [["row", L("内容", "with", "内容")]] },
    read: { n: L("读全文", "Read it", "全文を読む") }, append: { n: L("在末尾加一段", "Add a paragraph at the end", "末尾に段落を追加する"), e: "w", f: [["text", L("内容", "with", "内容")]] },
    inbox: { n: L("放进收件箱", "Put it in the inbox", "受信箱に入れる"), e: "w" },
    send: { n: L("发一封信", "Send an email", "メールを送る"), e: "s", f: [["to", L("收件人", "To", "宛先")], ["title", L("标题", "Subject", "件名")], ["body", L("正文", "Text", "本文")]] },
    find: { n: L("找来信", "Find emails", "メールを探す"), f: [["q", L("找", "about", "検索語")]] },
    newtodo: { n: L("新建一条", "Add one", "新しく追加する"), e: "w", f: [["title", L("标题", "title", "タイトル")]] }, due: { n: L("列出到期的", "List what is due", "期限のものを一覧する") },
    newev: { n: L("新建一场日程", "Add an event", "予定を追加する"), e: "w", f: [["title", L("标题", "title", "タイトル")]] },
    put: { n: L("放上去", "Put it there", "置く"), e: "w", f: [["what", L("放", "item", "置くもの")]] },
    check: { n: L("核对票根", "Check tickets", "半券を確認する"), f: [["list", L("对照", "against", "照合先")]] }
  });
  const EFF = e => ({ w: L("会改内容", "changes things", "内容を変更"), s: L("发前先给你看", "shown to you first", "送信前に確認") })[e] || "";
  /* 判断规则和它的几个结果 */
  const RULE = () => ({ worth: [L("值不值得提醒", "Worth a reminder", "知らせる価値があるか"), [L("值得", "worth it", "ある"), L("不值得", "not worth it", "ない"), L("拿不准", "not sure", "判断できない")]], tone: [L("口气合不合适", "Is the tone right", "文面の調子は適切か"), [L("合适", "right", "適切"), L("要改", "needs work", "要修正")]] });
  const HOW = () => ({ some: L("至少有一条", "has at least one", "が 1 件以上ある"), none: L("一条都没有", "is empty", "が空である"), many: L("多于 3 条", "has more than 3", "が 3 件より多い") });
  const SHOW = x => ({ a: L("午后场", "Matinee", "昼の回"), b: L("黄昏场", "Dusk show", "夕方の回"), c: L("夜场", "Night show", "夜の回"), d: L("加映", "Late show", "追加上映") })[x];

  /* ==== 状态 ==== */
  const DEF = () => [{ id: "a", k: "act", th: "signup", ab: "query", lim: 15, v: {} }, { id: "b", k: "if", on: { s: "a", f: "rows" }, how: "some" }, { id: "c", k: "ai", w: 1, how: "write", from: { s: "a", f: "rows" }, out: "items", more: [] }, { id: "d", k: "act", th: "mail", ab: "send", v: { to: { x: "subs" }, title: { s: "c", f: "title" }, body: { s: "c", f: "body" } } }];
  const fresh = (o = {}) => ({ title: null, steps: DEF(), n: 0, run: null, ran: 0, at: null, pk: {}, pp: null, fold: {}, ...o });
  const w3 = () => (F().w3 ||= fresh());
  const stepOf = id => w3().steps.find(s => s.id === id), idx = id => w3().steps.findIndex(s => s.id === id);
  const ttl = () => w3().title ?? L("快满时写提醒", "Nearly full reminder", "残席が少ない回の通知");
  const SAY = () => L("写一段提醒，说清哪场快满了、还剩几个位子。口气轻松，别催人。", "Write a short reminder saying which show is nearly full and how many seats are left. Keep it light, no pressure.", "残席が少ない回と残席数を伝える短い案内を書く。気軽な調子で、急かさない。");
  const sayOf = s => s.say ?? (s.id === "c" ? SAY() : "");
  /* 每一步交出什么，后面的步骤就能用什么；动作做完的结果也在内 */
  const outs = s => s.k === "ai" ? (s.out === "items" ? [["title", L("标题", "title", "件名")], ["body", L("正文", "text", "本文")], ...(s.more || []).map(x => ["+" + x, x])] : [["text", L("写好的文字", "the text", "書いた文章")]])
    : s.k !== "act" ? [] : ({ query: s.th === "subs" ? [["mail", L("查到的邮箱", "addresses found", "見つかったアドレス"), "to"], ["name", L("名字", "names", "名前")]] : [["rows", L("查到的场次", "shows found", "見つかった回")], ["left", L("剩几个位子", "seats left", "残席数")], ["time", L("开场时间", "start time", "開始時刻")]], sum: [["num", L("合计", "total", "合計")]], read: [["text", L("全文", "the text", "全文")]], find: [["mails", L("找到的来信", "emails found", "見つかったメール")], ["from", L("发件人", "sender", "差出人"), "to"]], newtodo: [["item", L("新建的待办", "the new to-do", "追加した ToDo")]], newev: [["item", L("新建的日程", "the new event", "追加した予定")]], due: [["list", L("到期的待办", "to-dos due", "期限の ToDo")]], check: [["res", L("核对结果", "the result", "確認結果")]], send: [["sent", L("发出的信", "the email sent", "送ったメール")]], addrow: [["row", L("加的那一行", "the new row", "追加した行")]] })[s.ab] || [];
  const refOk = (r, i) => !r || !r.s || (idx(r.s) >= 0 && idx(r.s) < i && outs(stepOf(r.s)).some(([f]) => f === r.f));
  const refT = r => !r ? "" : r.x ? `${I(TH()[r.x].i)}${TH()[r.x].n}${L(" · 邮箱", " · addresses", " · アドレス")}` : r.t != null ? L(`「${esc(r.t)}」`, `“${esc(r.t)}”`, `「${esc(r.t)}」`) : idx(r.s) < 0 ? L("不在了的一步", "a removed step", "削除した手順") : `<span class="wnum">${idx(r.s) + 1}</span>${(outs(stepOf(r.s)).find(([f]) => f === r.f) || ["", "?"])[1]}`;

  /* ==== 一句话 ==== */
  const tk1 = (type, id, f, label, cls = "") => { const on = S.pop?.startsWith("at|wf") && w3().pp === `${type}|${id}|${f}`; return `<button class="wtok ${label ? cls : "none"}" data-a="wpop" data-v="${type}|${id}|${f}" data-wk="${type}-${id}-${f}" aria-haspopup="menu" ${on ? "data-on" : ""}>${label || L("选一个", "choose", "選ぶ")}</button>`; };
  const rt = (id, f, r) => tk1("src", id, f, refT(r), r?.s ? "ref" : "").replace("<button ", r?.s ? `<button data-from="${r.s}" ` : "<button ");
  const say1 = s => {
    if (s.k === "you") return L(`停下来给我看${rt(s.id, "on", s.on)}，我点了再往下走。`, `Stop and show me ${rt(s.id, "on", s.on)}, and go on when I say so.`, `${rt(s.id, "on", s.on)}を見せて止まり、確認したら進む。`);
    if (s.k === "ai") { const who1 = tk1("who", s.id, "", ROLES()[s.w][0]), how = tk1("aihow", s.id, "", s.how === "write" ? L("直接写", "write it straight away", "そのまま書いて") : L("带着工具去做", "work on it with tools", "ツールを使って進めて")), from = rt(s.id, "from", s.from), out = tk1("out", s.id, "", s.out === "items" ? outs(s).map(x => esc(x[1])).join(L("、", ", ", "・")) : L("一段文字", "a piece of text", "ひとまとまりの文章")); return L(`让${who1}照着${from}${how}，交出${out}。`, `Have the ${who1} take ${from}, ${how}, and hand back ${out}.`, `${who1}が${from}をもとに${how}、${out}を渡す。`); }
    if (s.k === "if") { const on = rt(s.id, "on", s.on), r = RULE()[s.how]; return r ? L(`用${tk1("how", s.id, "", r[0])}看${on}，${tk1("pass", s.id, "", r[1][s.pass || 0])}才往下走，不然就到这里结束。`, `Judge ${on} with ${tk1("how", s.id, "", r[0])}. Go on only if ${tk1("pass", s.id, "", r[1][s.pass || 0])}; otherwise end here.`, `${on}を${tk1("how", s.id, "", r[0])}で判断し、${tk1("pass", s.id, "", r[1][s.pass || 0])}なら進む。それ以外はここで終わる。`) : L(`${on}${tk1("how", s.id, "", HOW()[s.how])}，才往下走，不然就到这里结束。`, `Go on only if ${on} ${tk1("how", s.id, "", HOW()[s.how])}; otherwise end here.`, `${on}${tk1("how", s.id, "", HOW()[s.how])}ときだけ進む。それ以外はここで終わる。`); }
    const t = TH()[s.th], a = AB()[s.ab], th = tk1("th", s.id, "", I(t.i) + t.n);
    if (s.ab === "query" && s.th === "signup") { const n = tk1("lim", s.id, "", String(s.lim ?? 15)); return L(`在${th}里${tk1("ab", s.id, "", L("查", "find", "探す"))}剩不到${n}个位子的场次。`, `In ${th}, ${tk1("ab", s.id, "", "find")} shows with fewer than ${n} seats left.`, `${th}から残席が${n}席未満の回を${tk1("ab", s.id, "", "探す")}。`); }
    if (s.ab === "send") return L(`用${th}${tk1("ab", s.id, "", "发一封信")}给${rt(s.id, "to", s.v.to)}，标题用${rt(s.id, "title", s.v.title)}，正文用${rt(s.id, "body", s.v.body)}。`, `With ${th}, ${tk1("ab", s.id, "", "send an email")} to ${rt(s.id, "to", s.v.to)}, subject ${rt(s.id, "title", s.v.title)}, text ${rt(s.id, "body", s.v.body)}.`, `${th}で${rt(s.id, "to", s.v.to)}に${tk1("ab", s.id, "", "メールを送る")}。件名は${rt(s.id, "title", s.v.title)}、本文は${rt(s.id, "body", s.v.body)}。`);
    const fs = (a.f || []).map(([k, n]) => n + rt(s.id, k, s.v[k])).join(L("，", ", ", "、"));
    return L(`在${th}里${tk1("ab", s.id, "", a.n)}${fs ? "，" + fs : ""}。`, `In ${th}: ${tk1("ab", s.id, "", a.n)}${fs ? ", " + fs : ""}.`, `${th}：${tk1("ab", s.id, "", a.n)}${fs ? "、" + fs : ""}。`);
  };

  /* ==== 哪里不对：排错了先后、没填、东西不在了、插件停了、没有模型 ==== */
  const refsOf = s => s.k === "ai" ? [["from", s.from]] : s.k === "act" ? (AB()[s.ab].f || []).map(([k]) => [k, s.v[k]]) : [["on", s.on]];
  const wrong = (s, i) => {
    const w = w3();
    if (s.k === "act" && w.off === s.th) return [L(`「${TH()[s.th].n}」停用了，这一步跑不了。`, `${TH()[s.th].n} is turned off, so this step can't run.`, `「${TH()[s.th].n}」がオフのため、この手順は実行できません。`), bt(L("启用", "Turn on", "オンにする"), "wfix", "off", "s")];
    if (s.k === "act" && w.gone && Object.values(s.v).some(r => r?.x === w.gone)) return [L(`「${TH()[w.gone].n}」已经删了，不知道发给谁。`, `${TH()[w.gone].n} was deleted, so there is no one to send to.`, `「${TH()[w.gone].n}」は削除済みで、宛先が分かりません。`), bt(L("从回收站拿回来", "Restore it", "ゴミ箱から戻す"), "wfix", "gone", "s") + bt(L("换一份名单", "Use another list", "別のリストにする"), "wpop", `src|${s.id}|to`, "s q")];
    if (s.k === "ai" && w.nomod) return [L("还没有能用的模型。前面查到的都留着，选好就从这一步接着跑。", "There is no model to use yet. What was found is kept; choose one and it goes on from here.", "使えるモデルがまだありません。ここまでの結果は残っています。選ぶとこの手順から続きます。"), bt(L("选一个模型", "Choose a model", "モデルを選ぶ"), "wfix", "nomod", "s")];
    if (!refsOf(s).every(([, r]) => refOk(r, i))) return [refsOf(s).some(([, r]) => r?.s && idx(r.s) < 0) ? L("它要用的那一步已经拿掉了，换一个来源。", "The step it relied on was removed. Choose another source.", "使っていた手順が外されました。別の結果を選んでください。") : L("它要用的结果，现在排到后面去了。", "The result it needs now comes after it.", "必要な結果が、この手順より後になっています。"), w.undo ? bt(L("撤销刚才的改动", "Undo the last change", "直前の変更を取り消す"), "wundo", "", "s") : ""];
    if (w.miss && (refsOf(s).some(([, r]) => !r) || (s.k === "ai" && !sayOf(s).trim()))) return [L("还有没填的，填好才能开始。", "Fill in what is missing to start.", "未入力の項目があります。入力すると開始できます。"), ""];
    return null;
  };

  /* ==== 跑：每一步的结果写在它下面 ==== */
  const hits = () => { const lim = w3().steps.find(s => s.ab === "query")?.lim ?? 15; return Q().filter(r => r[3] - r[2] < lim); };
  const names = () => hits().map(r => SHOW(r[0])).join(L("、", " and ", "と"));
  const txT = () => w3().run?.tt ?? L(`${names()}快满了`, `${names()}: nearly full`, `${names()}は残席わずかです`);
  const txB = () => w3().run?.bd ?? L(`周六河岸放映的${hits().map(r => `${SHOW(r[0])}（${r[1]}）还剩 ${r[3] - r[2]} 个位子`).join("，")}。想来的朋友可以早点报名；来不了也没关系，下次再约。`, `For Saturday's riverside screening, ${hits().map(r => `the ${SHOW(r[0]).toLowerCase()} (${r[1]}) has ${r[3] - r[2]} seats left`).join(", and ")}. Sign up soon if you would like to come. If not, there is always a next time.`, `土曜の川辺の上映会は、${hits().map(r => `${SHOW(r[0])}（${r[1]}）が残り ${r[3] - r[2]} 席`).join("、")}です。よろしければお早めにお申し込みください。ご都合が合わなければ、また次の機会に。`);
  /* 发给谁、几位：换了名单，卡和回执都跟着变 */
  const toOf = s => { const v = s?.v?.to; return !v || v.x === "subs" ? [TH().subs.n, 62] : v.x ? [TH()[v.x].n, 206] : v.t ? [esc(v.t), 1] : [refT(v), 1]; }, sendS = () => w3().steps.find(x => x.ab === "send"), cnt = () => toOf(sendS())[1];
  const ppl = n => L(`${n} 位`, n === 1 ? "1 person" : `${n} people`, `${n} 人`);
  const MAILS = ["amy@…", "chen.mo@…", "hana@…", "j.lin@…", "oliver@…"];
  const res = (s, stt, past) => {
    const w = w3(), r = w.run, lo = t => `<div class="wnote wr">${t}</div>`;
    if (!stt || stt === "dim") return "";
    if (s.k === "if") return stt === "ok" ? lo(L(`有 ${hits().length} 场，往下走`, `${hits().length} found, going on`, `${hits().length} 件あったので次へ`)) : stt === "end" ? lo(L("一场也没有，就在这里结束了。后面的没跑，什么都没发。", "None found, so it ended here. Nothing after this ran and nothing was sent.", "該当がないため、ここで終わりました。以降は実行せず、何も送っていません。")) : "";
    if (s.ab === "query" && s.th !== "signup") return lo(stt === "run" ? L("在查…", "Looking…", "検索中…") : L("查到 62 位", "62 found", "62 件見つかりました"));
    if (s.ab === "query") return stt === "run" ? lo(L("在查…", "Looking…", "検索中…")) : hits().length ? `<div class="wr box">${hits().map(x => `<div class="wrow"><span>${SHOW(x[0])}</span><span class="low num">${x[1]}</span><span class="sp"></span><span class="num">${L(`剩 ${x[3] - x[2]}`, `${x[3] - x[2]} left`, `残り ${x[3] - x[2]}`)}</span></div>`).join("")}</div>` : lo(L("没有剩这么少的场次", "No shows with that few seats", "条件に合う回はありません"));
    if (s.k === "ai") {
      if (stt === "run") return `<div class="wr box wtx" id="wlive" aria-live="off"><span class="crt"></span></div>`;
      if (stt === "bad") return `<div class="wpb">${`<span>${L("模型没有回应，等了一分钟。查到的场次都还在。", "The model did not answer for a minute. The shows found are still here.", "モデルから 1 分間応答がありませんでした。見つかった回は残っています。")}</span>`}${bt(L("再试这一步", "Try this step again", "この手順をやり直す"), "wretry", s.id, "s p")}${bt(L("停下", "Stop", "停止"), "wstop", "", "s q")}</div>`;
      const next = w.steps.slice(idx(s.id) + 1).some(x => ["you", "run", "ok", "unk"].includes(r?.s[x.id])), open = w.fold[s.id] ?? !next;
      return `${next ? `<button class="wfold" data-a="wfold" data-v="${s.id}" aria-expanded="${open}">${I(open ? "down" : "chev")}<span class="el">${L("写好了：", "Written: ", "下書き：")}${esc(txT())}</span></button>` : ""}${open ? `<div class="wr box wtx"><div class="b">${esc(txT())}</div><p>${esc(txB())}</p></div>` : ""}`;
    }
    if (s.k === "you") return stt === "you" ? `<div class="card wcard" role="group">${stepOf(s.on?.s)?.k === "act" ? `<div class="q">${refT(s.on).replace(/<span class="wnum">.*?<\/span>/, "")}</div>${res(stepOf(s.on.s), "ok", 1)}` : `<div class="q">${esc(txT())}</div><p style="margin:6px 0 0;line-height:1.75">${esc(txB())}</p>`}<div class="wgo">${bt(L("往下走", "Go on", "進む"), "wok", s.id, "p")}${bt(L("到这里结束", "End here", "ここで終わる"), "wend", s.id, "q")}</div></div>` : lo(L("你看过了", "You looked it over", "確認済み"));
    if (s.ab === "send") {
      if (stt === "you") return `<div class="card wcard" role="group" aria-label="${L("发出前看一眼", "Check before sending", "送信前の確認")}"><div class="q">${L(`发给 ${ppl(cnt())}？`, `Send to ${ppl(cnt())}?`, `${ppl(cnt())}に送りますか？`)}</div>
        <div class="wkv"><span>${L("收件人", "To", "宛先")}</span><div><button class="wfold" style="margin:0;color:var(--ink);font-size:14px" data-a="wfold" data-v="to" aria-expanded="${!!w.fold.to}">${toOf(s)[0]}<span class="low">${ppl(cnt())}</span>${cnt() > 1 ? I(w.fold.to ? "down" : "chev") : ""}</button>${w.fold.to && cnt() > 1 ? `<div class="wto">${MAILS.map(m => `<span>${m}</span>`).join("")}<span>${L(`还有 ${cnt() - 5} 位`, `and ${cnt() - 5} more`, `ほか ${cnt() - 5} 人`)}</span></div>` : ""}</div></div>
        <label class="wkv"><span>${L("标题", "Subject", "件名")}</span><input class="tx" data-wtt value="${esc(txT())}"></label>
        <div class="wkv top"><span>${L("正文", "Text", "本文")}</span><div class="wbody" data-wbd contenteditable="true" role="textbox" aria-multiline="true" aria-label="${L("正文", "Text", "本文")}">${esc(txB())}</div></div>
        <div class="wgo">${bt(L("发出", "Send", "送信"), "wsend", "", "p")}${bt(L("先不发", "Not yet", "まだ送らない"), "whold", "", "q")}<span class="low">${L("从 hello@riverside.example 发，发出后收不回来", "From hello@riverside.example. It can't be recalled", "hello@riverside.example から送信。取り消せません")}</span></div></div>`;
      if (stt === "run") return lo(L("正在发…", "Sending…", "送信中…"));
      if (stt === "hold") return `<div class="wpb"><span class="low">${L("没有发。写好的都留在这里。", "Not sent. Everything written is kept here.", "送っていません。書いたものはここに残っています。")}</span>${past ? "" : bt(L("再看一眼", "Look again", "もう一度見る"), "wagain", s.id, "s")}</div>`;
      if (stt === "unk") return `<div class="wr box" style="padding:14px 18px 15px"><div class="b">${L("不知道发出去没有", "Not sure whether it went out", "送信できたか不明です")}</div><p class="low sm" style="margin:4px 0 10px;line-height:1.7">${L("10:21 发到一半网断了。不会自己再发，免得有人收到两遍。先去已发送里看一眼。", "The connection dropped mid-send at 10:21. It won't resend on its own, so no one gets it twice. Check Sent first.", "10:21 の送信中に接続が切れました。二重に届かないよう自動では再送しません。まず送信済みを確認してください。")}</p><div class="fx wrap">${bt(L("去已发送里看", "Open Sent", "送信済みを開く"), "toast", none(), "s")}${bt(L("确认发了", "It went out", "送信済み"), "wsent", "1", "s")}${bt(L("确认没发，再发一次", "It didn't, send again", "未送信なので再送"), "wsend", "", "s q")}</div></div>`;
      return `<div class="wnote wr">${r?.sure ? L("你 10:23 确认发出去了", "You confirmed at 10:23 that it went out", "10:23 に送信済みと確認しました") : L(`10:21 发出去了，${past ? 62 : cnt()} 封`, `Sent at 10:21, ${past ? 62 : cnt()} email${cnt() === 1 ? "" : "s"}`, `10:21 に ${past ? 62 : cnt()} 通送信しました`)}<button class="lk2" data-a="toast" data-v="${none()}">${L("去已发送里看", "Open Sent", "送信済みを開く")}</button></div>`;
    }
    if (stt === "run") return lo(L("在做…", "Working…", "実行中…"));
    return `<div class="wnote wr">${s.ab === "check" ? L("41 张都对得上", "All 41 match", "41 枚すべて一致") : EFF(AB()[s.ab].e) ? L("做好了", "Done", "完了") : L("读到了", "Read", "読み込みました")}${AB()[s.ab].e === "w" && !past ? `<button class="lk2" data-a="wundone" data-v="${s.id}">${L("撤销这一步", "Undo this step", "この手順を取り消す")}</button>` : ""}</div>`;
  };

  /* ==== 页面 ==== */
  const PASTS = () => [[L("12 月 15 日 18:30", "December 15, 18:30", "12月15日 18:30"), "ok", L("发给了 62 位", "Sent to 62 people", "62 人に送信"), { a: "ok", b: "ok", c: "ok", d: "ok" }, 15], [L("12 月 12 日 18:30", "December 12, 18:30", "12月12日 18:30"), "end", L("没有快满的，第 2 步就结束了", "Nothing nearly full, ended at step 2", "該当なし。手順 2 で終了"), { a: "ok", b: "end", c: "dim", d: "dim" }, 5], [L("12 月 10 日 18:30", "December 10, 18:30", "12月10日 18:30"), "hold", L("写好了，你没发", "Written, not sent", "下書きのみ、未送信"), { a: "ok", b: "ok", c: "ok", d: "hold" }, 15]];
  const mark = e => (e === "ok" ? st("ok") : `<span style="width:16px;flex:none"></span>`);
  const live = () => { const r = w3().run; return !!r && !r.end; };
  const node = (s, i) => s === "ok" ? `<span class="wnode ok" role="img" aria-label="${i + 1} ${L("办完", "done", "完了")}">${I("check")}</span>` : ["you", "unk", "bad", "wrong"].includes(s) ? `<span class="wnode you" role="img" aria-label="${i + 1} ${L("等你", "waiting for you", "確認待ち")}"></span>` : s === "run" ? `<span class="wnode run" role="img" aria-label="${i + 1} ${L("在办", "running", "実行中")}">${i + 1}</span>` : `<span class="wnode">${i + 1}</span>`;
  function view(id) {
    const w = w3(), r = w.at != null ? { s: PASTS()[w.at][3], end: 1 } : w.run, past = w.at != null, on = live(), n = w.steps.length, ro = on || past;
    const lim0 = stepOf("a")?.lim; if (past && stepOf("a")) stepOf("a").lim = PASTS()[w.at][4];
    const go = past || !n ? "" : on ? bt(L("停下", "Stop", "停止"), "wstop", "", "s") : bt(I("play") + (w.run ? L("再跑一次", "Run again", "もう一度実行") : L("开始", "Start", "開始")), "wgo", "", "s p");
    const li = w.steps.map((s, i) => { const bad = past ? null : wrong(s, i), q = r?.s[s.id], stt = bad && (!r || q === "bad" || q === "you") ? "wrong" : q; return `<li class="ws ${stt === "ok" ? "ok" : ""} ${stt === "dim" ? "dim" : ""}" data-ws="${s.id}">${node(stt, i)}<div class="wb"><div class="wsn">${say1(s)}</div>${s.k === "ai" && !(ro && q !== "bad") ? `<div class="wsay" ${ro ? "" : 'contenteditable="true"'} role="textbox" aria-multiline="true" aria-label="${L("要它做什么", "What it should do", "してほしいこと")}" data-wsay="${s.id}" data-ph="${L("想让它做什么，写在这里", "Say what it should do", "してほしいことを書く")}">${esc(sayOf(s))}</div>` : ""}${s.ab === "send" && !r ? `<div class="wnote">${I("shield")}${L("每次发出前先给你看", "You see it before every send", "送信のたびに先に確認します")}</div>` : ""}${stt === "wrong" ? `<div class="wpb"><span>${bad[0]}</span>${bad[1]}</div>` : res(s, q, past)}</div>${ro ? "" : `${ib("more", L("这一步", "This step", "この手順"), "wmenu", s.id, "wm", `data-wm="${s.id}" aria-haspopup="menu" ${S.pop?.startsWith("at|wf") && w.pp === "menu|" + s.id ? "data-on" : ""}`)}${i < n - 1 ? `<button class="wins" data-a="wadd0" data-v="${s.id}" data-wk="ins-${s.id}" aria-label="${L(`在第 ${i + 1} 步下面加一步`, `Add a step after ${i + 1}`, `手順 ${i + 1} の後に追加`)}" title="${L("在这里加一步", "Add a step here", "ここに手順を追加")}">${I("plus")}</button>` : ""}`}</li>`; }).join("");
    if (past && stepOf("a")) stepOf("a").lim = lim0;
    const none0 = !n && !past;
    return `${hd(id, go)}<div class="sc"><h1 class="pg" ${ro ? "" : 'contenteditable="true"'} style="outline:none" data-wttl data-ph="${L("新的工作流", "New workflow", "新しいワークフロー")}">${esc(ttl())}</h1>
      ${past ? `<div class="wpast"><span>${L(`${PASTS()[w.at][0]} 那次`, `The run on ${PASTS()[w.at][0]}`, `${PASTS()[w.at][0]} の実行`)}</span><span class="low">${PASTS()[w.at][2]}</span><span class="sp"></span>${bt(L("回到工作流", "Back to the workflow", "ワークフローに戻る"), "wpast", "", "s")}</div>` : ""}
      ${none0 ? `<p class="sub" style="margin:6px 0 0">${L("先选一件东西，再选对它做什么。", "Choose a thing, then what to do with it.", "まず対象を選び、次にすることを選びます。")}</p>${PICK(1)}` : `<ol class="wf ${ro ? "ro" : ""}">${li}</ol>${ro ? "" : `<button class="wend" data-a="wadd0" data-v="" data-wk="ins-"><span>${I("plus")}</span>${L("加一步", "Add a step", "手順を追加")}</button>`}`}
      ${n && !past && !on && w.title == null ? `<section class="wh"><div class="h2">${L("跑过的", "Past runs", "実行履歴")}</div>${(w.run?.end ? [[L("今天 10:21", "Today, 10:21", "今日 10:21"), w.run.end, ({ ok: sendS() ? L(`发给了 ${ppl(cnt())}`, `Sent to ${ppl(cnt())}`, `${ppl(cnt())}に送信`) : L("跑完了", "Finished", "完了"), end: L("没有快满的，第 2 步就结束了", "Nothing nearly full, ended at step 2", "該当なし。手順 2 で終了"), hold: L("写好了，你没发", "Written, not sent", "下書きのみ、未送信"), stop: L("你停下了", "You stopped it", "停止しました") })[w.run.end]]] : []).map(([t, e, d]) => `<div class="rw">${mark(e)}<span class="nm">${t}</span><span class="r">${d}</span></div>`).join("")}${PASTS().map(([t, e, d], i) => `<button class="rw" data-a="wpast" data-v="${i}">${mark(e)}<span class="nm">${t}</span><span class="r"><span class="el">${d}</span></span></button>`).join("")}</section>` : ""}</div>`;
  }
  let mb = -1, mn = ""; const inB = () => { if (S.bat !== mb) { mb = S.bat; mn = S.bat == null ? "" : TOPICS()[S.bat]?.n; } return mn; };
  const old = REG.flow, theirs = () => inB() === "123-1";
  REG.flow = {
    meta: v => { if (theirs()) return old.meta(v); const w = w3(); return { t: ttl() || L("新的工作流", "New workflow", "新しいワークフロー"), i: "spark", list: "flows", sub: w.at != null ? "" : live() ? (Object.values(w.run.s).includes("you") || Object.values(w.run.s).includes("unk") || Object.values(w.run.s).includes("bad") ? L("等你", "Waiting for you", "確認待ち") : L("在跑", "Running", "実行中")) : w.run?.end ? L("今天 10:21 跑过", "Ran today at 10:21", "今日 10:21 に実行") : "" }; },
    render: v => (theirs() ? old.render(v) : view(v))
  };

  /* ==== 挑东西、挑能力：同一个框，新建时直接铺在页面上 ==== */
  const EASY = () => [["ai", "spark", L("交给 AI", "Hand to AI", "AI に任せる"), L("写、整理、挑出几项", "write, sort, pick out", "書く・整理・抜き出す")], ["if", "branch", L("判断", "Decide", "判断する"), L("继续还是结束", "go on or end", "進むか終わるか")], ["you", "me", L("等我看", "Wait for me", "確認を待つ"), L("看完再往下走", "go on after I look", "見てから進む")]];
  const thRow = k => { const t = TH()[k], off = w3().off === k; return rw({ i: t.i, n: t.n, a: "wth", v: k, r: `${off ? L("停用了", "off", "オフ") : t.by || ""}${I("chev")}` }); };
  function PRES() {
    const p = w3().pk, q = (p.q || "").trim().toLowerCase(), T = TH(), B = AB(), n = w3().steps.length;
    if (p.th) { const t = T[p.th]; return `<button class="wbk" data-a="wth" data-v="">${I("back")}${I(t.i)}<span class="el">${t.n}</span></button>${t.ab.map(a => rw({ i: "none", n: B[a].n, a: "wadd", v: `act|${p.th}|${a}`, r: EFF(B[a].e) }).replace(/<svg.*?<\/svg>/, "")).join("")}`; }
    if (/删|清空|delete|remove|erase|削除|消去/.test(q)) return `<p class="low sm" style="margin:10px 8px;line-height:1.7">${L("删除不放进工作流。要删的话，到原处删，还能撤销。", "Deleting can't go in a workflow. Delete it where it lives, where you can still undo.", "削除はワークフローに入れられません。元の場所で削除すれば、取り消せます。")}</p>`;
    if (q) { const has = s => s.toLowerCase().includes(q), e = EASY().filter(x => has(x[2]) || has(x[3])), l = Object.entries(T).flatMap(([k, t]) => t.ab.filter(a => has(t.n) || has(t.by || "") || has(B[a].n)).map(a => [k, a])).slice(0, 7); return e.map(([k, i, n, d]) => rw({ i, n, a: "wadd", v: k, r: d })).join("") + l.map(([k, a]) => rw({ i: T[k].i, n: `${T[k].n} · ${B[a].n}`, a: "wadd", v: `act|${k}|${a}`, r: EFF(B[a].e) })).join("") || `<p class="low sm" style="margin:10px 8px;line-height:1.7">${L("没找到。插件把能力开放给工作流，就会出现在这里。", "Nothing found. A plugin's abilities appear here once it opens them to workflows.", "見つかりません。プラグインがワークフローに公開した機能がここに出ます。")}</p>`; }
    const g = i => Object.keys(T).filter(k => !!T[k].g === !!i).map(thRow).join("");
    return `${n ? EASY().map(([k, i, n1, d]) => rw({ i, n: n1, a: "wadd", v: k, r: d })).join("") : ""}<div class="wcols"><div>${gh(L("这个项目里的", "In this project", "このプロジェクトから"))}${g(0)}</div><div>${gh(L("插件", "Plugins", "プラグイン"))}${g(1)}</div></div>`;
  }
  const PICK = inl => `<div class="wpk ${inl ? "in" : ""}"><input class="tx soft" id="wpq" autocomplete="off" placeholder="${L("找一件东西，或者能做的事", "Find a thing, or something to do", "対象やできることを探す")}" aria-label="${L("找一件东西，或者能做的事", "Find a thing, or something to do", "対象やできることを探す")}" value="${esc(w3().pk.q || "")}">${inl ? `<button class="wask" data-a="wbuild">${I("spark")}<span>${L("或者说一句，让助理搭：<u>有场次快满时，写封提醒发给订阅名单</u>", "Or say it and let the assistant build it: <u>when a show is nearly full, email the subscribers a reminder</u>", "ひとことで助手に任せる：<u>残席が少ない回があれば、購読者に知らせのメールを送る</u>")}</span></button>` : ""}<div id="wpr" style="margin-top:4px">${PRES()}</div></div>`;
  const repick = () => { const b = $("#wpr"); if (b) b.innerHTML = PRES(); };

  /* ==== 点一个词，当场换 ==== */
  const pick1 = (cur, list) => list.map(([v, n, r, i]) => rw({ i: i || "none", n, a: "wset", v, cur: v === cur, r: r || (v === cur ? I("check") : "") }).replace(i ? /$^/ : /<svg class="i"[^>]*><path d="[^"]*"\/><\/svg>/, "")).join("");
  const srcs = (id, f) => {
    const i = idx(id), s = stepOf(id), mail = s.ab === "send" && f === "to", c = JSON.stringify(refsOf(s).find(([k]) => k === f)?.[1] || null), row = (r, n) => rw({ i: "none", n, a: "wset", v: JSON.stringify(r), cur: JSON.stringify(r) === c, r: JSON.stringify(r) === c ? I("check") : "" }).replace(/<svg.*?<\/svg>/, "");
    const from = w3().steps.slice(0, i).map((x, j) => { const l = outs(x).filter(o => !mail || o[2] === "to"); return l.length ? gh(L(`第 ${j + 1} 步交出的`, `From step ${j + 1}`, `手順 ${j + 1} の結果`)) + l.map(([k, n]) => row({ s: x.id, f: k }, esc(n))).join("") : ""; }).join("");
    const lists = mail ? gh(L("名单", "Lists", "リスト")) + (w3().gone === "subs" ? row({ x: "signup" }, TH().signup.n) : row({ x: "subs" }, TH().subs.n) + row({ x: "signup" }, TH().signup.n)) : "";
    return `${from}${lists}${!from && !lists ? `<p class="low sm" style="margin:8px 10px;line-height:1.6">${L("前面还没有能用的结果。", "Nothing before this step to use yet.", "前の手順に使える結果がまだありません。")}</p>` : ""}${s.k === "act" ? `<hr><div class="wfx"><input class="tx" id="wfix" placeholder="${mail ? "name@example.com" : L("写一个固定的", "Or type a fixed one", "固定の内容を入力")}" aria-label="${L("写一个固定的", "Type a fixed one", "固定の内容を入力")}">${bt(L("用它", "Use", "使う"), "wtxt", "", "s")}</div>` : ""}`;
  };
  const MENUS = {
    ins: () => PICK(), src: (id, f) => srcs(id, f), below: () => PICK(),
    menu: id => { const i = idx(id), n = w3().steps.length; return `${i ? rw({ i: "up", n: L("往上挪", "Move up", "上へ"), a: "wmv", v: id + "|-1", r: "⌥↑" }) : ""}${i < n - 1 ? rw({ i: "down", n: L("往下挪", "Move down", "下へ"), a: "wmv", v: id + "|1", r: "⌥↓" }) : ""}${rw({ i: "plus", n: L("在下面加一步", "Add a step below", "下に手順を追加"), a: "wadd0", v: id })}${rw({ i: "x", n: L("拿掉这一步", "Remove this step", "この手順を外す"), a: "wrm", v: id })}`; },
    lim: id => pick1(String(stepOf(id).lim), [["10", "10"], ["15", "15"], ["20", "20"], ["30", "30"]]) + `<div class="wfx"><input class="tx" id="wfix" type="number" min="1" inputmode="numeric" aria-label="${L("别的数", "Another number", "別の数")}" placeholder="${L("别的数", "Another number", "別の数")}">${bt(L("用它", "Use", "使う"), "wtxt", "", "s")}</div>`,
    th: id => { const s = stepOf(id); return pick1(s.th, Object.entries(TH()).filter(([, t]) => t.ab.includes(s.ab)).map(([k, t]) => [k, t.n, "", t.i])); },
    ab: id => { const s = stepOf(id); return pick1(s.ab, TH()[s.th].ab.map(a => [a, AB()[a].n, s.ab === a ? "" : EFF(AB()[a].e)])); },
    who: id => pick1(String(stepOf(id).w), ROLES().map(([n, d, i], k) => [String(k), n, d, i])),
    aihow: id => pick1(stepOf(id).how, [["write", L("直接写", "Write it straight away", "そのまま書く"), L("快", "quick", "速い")], ["tools", L("带着工具去做", "Work on it with tools", "ツールを使って進める"), L("能查资料、用插件", "looks things up, uses plugins", "資料やプラグインを使用")]]) + `<p class="low sm" style="margin:4px 10px 8px;line-height:1.6">${L("带着工具时会开一段对话，过程都看得到；往外发还是先问你。", "With tools it opens a conversation you can follow. It still asks before sending anything out.", "ツールを使うときは会話が開き、過程を確認できます。外部への送信は必ず先に確認します。")}</p>`,
    out: id => { const s = stepOf(id); return pick1(s.out, [["text", L("一段文字", "A piece of text", "ひとまとまりの文章")], ["items", L("分成几项", "Separate items", "項目に分ける"), s.out === "items" ? "" : L("后面能分开用", "usable one by one", "個別に使える")]]) + (s.out === "items" ? `<div class="wchips">${outs(s).map(([k, n]) => `<span class="chip"><span class="el">${esc(n)}</span>${k[0] === "+" ? `<button data-a="wset" data-v="-${esc(k.slice(1))}" aria-label="${L("去掉", "Remove", "外す")} ${esc(n)}">${I("x")}</button>` : ""}</span>`).join("")}</div><div class="wfx"><input class="tx" id="wfix" placeholder="${L("再要一项，比如「场次」", "One more, such as “show”", "項目を追加（例：回）")}" aria-label="${L("再要一项", "One more item", "項目を追加")}">${bt(L("加上", "Add", "追加"), "wtxt", "", "s")}</div>` : ""); },
    how: id => { const s = stepOf(id); return gh(L("简单条件", "A simple condition", "かんたんな条件")) + pick1(s.how, Object.entries(HOW()).map(([k, n]) => [k, n])) + gh(L("判断规则", "A judgment rule", "判断ルール")) + pick1(s.how, Object.entries(RULE()).map(([k, [n]]) => [k, n])) + `<p class="low sm" style="margin:4px 10px 8px;line-height:1.6">${L("规则用设置里选的模型判断。", "Rules use the model chosen in settings.", "ルールは設定で選んだモデルが判断します。")}</p>`; },
    pass: id => { const s = stepOf(id); return pick1(String(s.pass || 0), RULE()[s.how][1].map((n, i) => [String(i), n])); }
  };
  POPS.wf = POPS.wf2 = () => { const [t, id, f = ""] = w3().pp.split("|"), wide = ["ins", "below"].includes(t); return { at: t === "menu" || t === "below" ? `[data-wm="${id}"]` : `[data-wk="${t === "ins" ? "ins-" + id : `${t}-${id}-${f}`}"]`, w: wide ? 330 : t === "menu" ? 210 : 282, right: t === "menu" || t === "below", c: "wfm", h: MENUS[t](id, f) }; };
  /* 点的那个词先完整露出来，菜单才不会压在底栏上 */
  let alt = false; const anchor = pp => { const [t, id, f = ""] = pp.split("|"), e = $(t === "menu" || t === "below" ? `[data-wm="${id}"]` : `[data-wk="${t === "ins" ? "ins-" + id : `${t}-${id}-${f}`}"]`), b = e?.closest(".sc"); if (!e || !b) return; const r = e.getBoundingClientRect(), a = b.getBoundingClientRect(); if (r.top < a.top + 10 || r.bottom > a.bottom - 330) b.scrollTop += r.top - a.top - Math.min(150, a.height * .25); };
  const fitPop = () => { const m = $("#pop"), a = $(".app").getBoundingClientRect(); if (!m || m.style.bottom) return; m.style.maxHeight = Math.max(220, a.bottom - m.getBoundingClientRect().top - 14) + "px"; };
  const showPop = pp => { const same = S.pop?.startsWith("at|wf") && w3().pp === pp; w3().pp = pp; S.pop = null; draw(); if (same) return; anchor(pp); S.pop = "at|" + ((alt = !alt) ? "wf" : "wf2"); draw(); fitPop(); if (S.pop) setTimeout(() => ($("#pop #wpq") || $("#pop .rw.cur") || $("#pop .rw"))?.focus({ preventScroll: true })); };
  const shutPop = () => { const pp = w3().pp?.split("|"); S.pop = null; draw(); if (pp) $(`[data-wk="${pp[0] === "ins" ? "ins-" + pp[1] : pp.join("-")}"]`)?.focus({ preventScroll: true }); };
  A.wpop = v => showPop(v);
  A.wmenu = id => showPop("menu|" + id);
  A.wadd0 = v => { const inMenu = w3().pp === "menu|" + v && S.pop; w3().pk = { after: v || w3().steps.at(-1)?.id }; showPop((inMenu ? "below|" : "ins|") + v); };
  A.wth = v => { Object.assign(w3().pk, { th: v || null, q: "" }); const q = $("#wpq"); if (q) q.value = ""; repick(); (v ? $("#wpr .rw") : q)?.focus({ preventScroll: true }); };

  /* 改动都能退一步 */
  const edit = fn => { const w = w3(); w.undo = JSON.stringify(w.steps); fn(w); w.run = null; w.miss = 0; delete S.done.wf; };
  A.wundo = () => { const w = w3(); if (w.undo) { w.steps = JSON.parse(w.undo); w.undo = null; w.run = null; draw(); } };
  const last = i => { for (const s of w3().steps.slice(0, i).reverse()) { const o = outs(s); if (o.length) return { s: s.id, f: o[0][0] }; } return null; };
  A.wadd = v => {
    const [k, th, ab] = v.split("|"), w = w3(), i = w.pk.after ? idx(w.pk.after) + 1 : w.steps.length, id = "s" + ++w.n + Date.now().toString(36).slice(-3); let s;
    if (k === "ai") s = { id, k, w: 1, how: "write", from: last(i), out: "text", more: [], say: "" }; else if (k === "if") s = { id, k, on: last(i), how: "some" }; else if (k === "you") s = { id, k, on: last(i) };
    else { const find = f => { for (const x of w.steps.slice(0, i).reverse()) if (outs(x).some(o => o[0] === f)) return { s: x.id, f }; return null; }; s = { id, k: "act", th, ab, lim: 15, v: {} }; for (const [f] of AB()[ab].f || []) s.v[f] = f === "to" ? null : find(f) || last(i); }
    edit(() => w.steps.splice(i, 0, s)); w.pk = {}; S.pop = null; draw();
    const el = $(`[data-ws="${id}"]`); el?.scrollIntoView({ block: "nearest", behavior: still() ? "auto" : "smooth" }); if (!still()) el?.animate([{ opacity: 0, transform: "translateY(-6px)" }, { opacity: 1, transform: "none" }], { duration: 240, easing: "cubic-bezier(.2,.8,.2,1)" }); (k === "ai" ? $(".wsay", el) : $(".wtok.none", el) || $(".wtok", el))?.focus({ preventScroll: true });
  };
  A.wset = v => {
    const [t, id, f] = w3().pp.split("|"), s = stepOf(id);
    if (t === "out") { edit(() => { if (v[0] === "-") s.more = s.more.filter(x => x !== v.slice(1)); else s.out = v; }); if (v === "items" || v[0] === "-") { draw(); return fitPop(); } return shutPop(); }
    /* 跑到这一步才发现名单没了：换一份就接着跑，前面做完的不重来 */
    if (t === "src" && f === "to" && w3().gone && w3().run) { s.v.to = JSON.parse(v); w3().gone = null; S.pop = null; beat++; return walk1(idx(id)); }
    edit(() => { if (t === "src") { const r = JSON.parse(v); if (s.k === "act") s.v[f] = r; else s[f] = r; if (f === "to") w3().gone = null; } else if (t === "lim") s.lim = +v; else if (t === "th") { s.th = v; } else if (t === "ab") { s.ab = v; for (const [k] of AB()[v].f || []) s.v[k] ??= k === "to" ? null : last(idx(id)); } else if (t === "who") s.w = +v; else if (t === "aihow") s.how = v; else if (t === "how") { s.how = v; s.pass = 0; } else if (t === "pass") s.pass = +v; }); shutPop();
  };
  A.wtxt = () => { const x = $("#wfix")?.value.trim(), [t, id, f] = w3().pp.split("|"), s = stepOf(id); if (!x) return $("#wfix")?.focus(); edit(() => { if (t === "lim") s.lim = Math.max(1, +x || 15); else if (t === "out") s.more = [...(s.more || []), x]; else s.v[f] = { t: x }; }); if (t === "out") { draw(); fitPop(); $("#wfix")?.focus(); } else shutPop(); };
  A.wrm = id => { const w = w3(), i = idx(id), s = w.steps[i]; edit(() => w.steps.splice(i, 1)); S.pop = null; draw(); toast(L(`拿掉了第 ${i + 1} 步`, `Step ${i + 1} removed`, `手順 ${i + 1} を外しました`), () => { w.steps.splice(i, 0, s); w.undo = null; draw(); }); };
  A.wmv = v => { const [id, d] = v.split("|"), w = w3(), i = idx(id), j = i + +d; if (j < 0 || j >= w.steps.length) return; const el = $(`[data-ws="${id}"]`), y = el?.getBoundingClientRect().top; edit(() => { const [s] = w.steps.splice(i, 1); w.steps.splice(j, 0, s); }); S.pop = null; draw(); const e2 = $(`[data-ws="${id}"]`); if (e2 && y != null && !still()) e2.animate([{ transform: `translateY(${y - e2.getBoundingClientRect().top}px)` }, { transform: "none" }], { duration: 240, easing: "cubic-bezier(.2,.8,.2,1)" }); $(".wm", e2)?.focus({ preventScroll: true }); };
  A.wfix = v => { const w = w3(); w[v] = v === "nomod" ? 0 : null; toast({ off: L("启用了，这一步能跑了", "Turned on. This step can run", "オンにしました。実行できます"), gone: L("名单拿回来了", "The list is back", "リストを戻しました"), nomod: L("选好了，从第 3 步接着跑", "Chosen. Going on from step 3", "選択しました。手順 3 から続けます") }[v]); if (w.run) { const s = w.steps.find(x => w.run.s[x.id] === "bad"); if (s) return walk1(idx(s.id)); } draw(); };
  A.wfold = v => { const w = w3(), b = $(`[data-a=wfold][data-v="${v}"]`); w.fold[v] = !(b?.getAttribute("aria-expanded") === "true"); draw(); $(`[data-a=wfold][data-v="${v}"]`)?.focus({ preventScroll: true }); };
  A.wpast = v => { w3().at = v === "" ? null : +v; draw(); const b = $(".paper .ct .sc"); if (b) b.scrollTop = 0; };

  /* ==== 自己往下走，只在轮到我、要往外发、出了问题时停 ==== */
  let beat = 0; const wait = (ms, fn) => { const b = beat; setTimeout(() => { if (b === beat && F().w3?.run && !F().w3.run.end) fn(); }, still() ? Math.min(ms, 60) : ms); };
  const seen = id => $(`[data-ws="${id}"]`)?.scrollIntoView({ block: "nearest", behavior: still() ? "auto" : "smooth" });
  const put = (id, s) => { w3().run.s[id] = s; draw(); };
  const fin = e => { w3().run.end = e; for (const s of w3().steps) w3().run.s[s.id] ??= "dim"; draw(); };
  function walk1(i) {
    const w = w3(), s = w.steps[i]; if (!s) return fin("ok"); const next = () => walk1(i + 1);
    if (wrong(s, i)) { put(s.id, "bad"); return seen(s.id); }
    if (s.k === "you" || s.ab === "send") { put(s.id, "you"); seen(s.id); foot(); return; }
    put(s.id, "run"); seen(s.id);
    if (s.k === "if") return wait(420, () => { const n = hits().length, ok = RULE()[s.how] ? n > 0 : s.how === "none" ? !n : s.how === "many" ? n > 3 : n > 0; put(s.id, ok ? "ok" : "end"); ok ? next() : fin("end"); });
    if (s.k === "ai") { const full = `${txT()}\n${txB()}`; let k = 0; const step = S.lang === "en" ? 5 : 2, type = () => { const el = $("#wlive"); k += step; if (el) { const [a, ...b] = full.slice(0, k).split("\n"); el.innerHTML = `<div class="b">${esc(a)}</div>${b.length ? `<p>${esc(b.join("\n"))}<span class="crt"></span></p>` : `<span class="crt"></span>`}`; } if (k < full.length && !still()) wait(26, type); else wait(260, () => { put(s.id, "ok"); next(); }); }; return wait(650, type); }
    wait(720, () => { put(s.id, "ok"); next(); });
  }
  A.wgo = () => { const w = w3(); w.at = null; w.miss = 1; const bad = w.steps.findIndex((s, i) => !w.nomod && wrong(s, i)); if (bad >= 0) { w.run = null; draw(); const el = $(`[data-ws="${w.steps[bad].id}"]`); el?.scrollIntoView({ block: "nearest" }); ($(".wtok.none", el) || $(".wpb .bt", el) || $(".wsay", el))?.focus({ preventScroll: true }); return; } beat++; w.miss = 0; delete S.done.wf; w.run = { s: {} }; w.fold = {}; walk1(0); };
  A.wstop = () => { const w = w3(); beat++; for (const s of w.steps) if (["run", "you", "bad"].includes(w.run.s[s.id])) w.run.s[s.id] = s.ab === "send" ? "hold" : "dim"; fin("stop"); toast(L("停下了，做完的都留着", "Stopped. What was finished is kept", "停止しました。完了した分は残っています")); };
  A.wsend = () => { const w = w3(), s = w.steps.find(x => x.ab === "send" && ["you", "unk"].includes(w.run?.s[x.id])); if (!s) return; S.done.wf = 0; w.run.end = 0; put(s.id, "run"); wait(1100, () => { put(s.id, "ok"); walk1(idx(s.id) + 1); }); };
  A.whold = () => { const w = w3(), s = w.steps.find(x => w.run?.s[x.id] === "you"); if (!s) return; S.done.wf = 1; w.run.s[s.id] = "hold"; fin("hold"); };
  A.wagain = id => { const w = w3(); delete S.done.wf; w.run.end = 0; put(id, "you"); };
  A.wok = id => { put(id, "ok"); walk1(idx(id) + 1); }; A.wend = id => { w3().run.s[id] = "ok"; fin("stop"); };
  A.wsent = () => { const w = w3(), s = w.steps.find(x => w.run.s[x.id] === "unk"); w.run.sure = 1; w.run.s[s.id] = "ok"; walk1(idx(s.id) + 1); };
  A.wretry = id => { beat++; w3().run.end = 0; walk1(idx(id)); };
  A.wundone = id => { w3().run.s[id] = "dim"; draw(); toast(L("撤销了这一步，后面的不动", "This step is undone. Later ones are untouched", "この手順を取り消しました。以降はそのままです")); };
  /* 让助理搭：一步一步落到页面上，搭完不自己跑 */
  A.wbuild = () => { const w = w3(), all0 = DEF(); w.title = L("快满时提醒订阅的人", "Tell subscribers when nearly full", "満席が近いとき購読者に知らせる"); w.steps = []; all0.forEach((s, i) => setTimeout(() => { if (F().w3 !== w) return; w.steps.push(s); draw(); const el = $(`[data-ws="${s.id}"]`); if (!still()) el?.animate([{ opacity: 0, transform: "translateY(8px)" }, { opacity: 1, transform: "none" }], { duration: 280, easing: "cubic-bezier(.2,.8,.2,1)" }); if (i === all0.length - 1) toast(L("助理搭好了。看一遍，点开始才会跑", "Built. Look it over; it runs only when you start it", "組み立てました。確認して「開始」を押すと実行します"), () => { w.steps = []; w.title = ""; draw(); }); }, still() ? 0 : 260 * i)); };

  /* 输入和键盘 */
  document.addEventListener("input", e => {
    const t = e.target; if (t.id === "wpq") { Object.assign(w3().pk, { q: t.value, th: null }); return repick(); }
    if (t.dataset?.wsay) { const s = stepOf(t.dataset.wsay); s.say = t.textContent; if (w3().run?.end) w3().run = null; } if (t.matches?.("[data-wttl]")) w3().title = t.textContent; if (t.matches?.("[data-wtt]")) w3().run.tt = t.value; if (t.matches?.("[data-wbd]")) w3().run.bd = t.innerText;
  });
  document.addEventListener("keydown", e => {
    if (e.isComposing || e.keyCode === 229) return; const t = e.target;
    if (t.id === "wfix" && e.key === "Enter") { e.preventDefault(); return A.wtxt(); } if (t.matches?.("[data-wttl]") && e.key === "Enter") { e.preventDefault(); return t.blur(); }
    if ((t.closest?.(".wpk,.wfm")) && (e.key === "ArrowDown" || e.key === "ArrowUp")) { const l = $$(".rw,.wbk", t.closest(".wpk,.wfm")), i = l.indexOf(document.activeElement); if (!l.length) return; e.preventDefault(); const j = i + (e.key === "ArrowDown" ? 1 : -1); return j < 0 ? ($("#wpq") || l.at(-1)).focus() : l[j % l.length].focus(); }
    if (t.id === "wpq" && e.key === "Enter") { e.preventDefault(); return $("#wpr .rw")?.click(); } if (t.id === "wpq" && e.key === "Backspace" && !t.value && w3().pk.th) return A.wth("");
    const li = t.closest?.("[data-ws]"); if (li && e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown") && !live() && !t.isContentEditable) { e.preventDefault(); A.wmv(`${li.dataset.ws}|${e.key === "ArrowUp" ? -1 : 1}`); }
  });
  /* 指着一个来源，它那一步的号码亮一下 */
  const lit = e => { const f = e.target.closest?.(".wtok[data-from]")?.dataset.from; $$(".ws.lit").forEach(x => x.dataset.ws !== f && x.classList.remove("lit")); if (f) $(`[data-ws="${f}"]`)?.classList.add("lit"); };
  document.addEventListener("pointerover", lit); document.addEventListener("focusin", lit);

  /* ==== 等我点头：和别的待确认同一种，框里的圆也算它一件 ==== */
  /* 换到别的批次看，就不算在它们的待确认里 */
  const waits = () => { const w = F().w3; return ["", "124-3"].includes(inB()) && !!w?.run && !w.run.end && w.steps.some(s => s.ab === "send" && w.run.s[s.id] === "you"); };
  DEC.push({ id: "wf", undo: false, i: "spark", open: "flow", when: waits, from: () => ttl(), q: () => L(`发给${toOf(sendS())[0]}的 ${ppl(cnt())}？`, `Send to ${ppl(cnt())} on ${toOf(sendS())[0]}?`, `${toOf(sendS())[0]}の ${ppl(cnt())}に送りますか？`), body: () => `<div class="box" style="margin-top:8px;padding:11px 14px;font-size:14px;line-height:1.7"><div class="b">${esc(txT())}</div>${esc(txB())}</div>`, opts: [{ t: () => L("发出", "Send", "送信"), run: () => A.wsend(), then: () => L("在发了", "Sending", "送信中です") }, { t: () => L("先不发", "Not yet", "まだ送らない"), run: () => A.whold(), then: () => L("没有发，写好的留着", "Not sent. What was written is kept", "送信していません。下書きは残っています") }] });

  /* ==== 在对话里让助理跑：工作流本身在任务板上，展开就是它的每一步（用户 2026-12-22 定） ==== */
  const wst = () => { const r = F().w3?.run; return !r ? "run" : r.end ? (r.end === "ok" || r.end === "end" ? "ok" : "hold") : waits() && F().fo?.wf === false ? "you" : "run"; }; /* 展开时等你写在那一步上，收起时写在工作流这一行 */
  const short = s => s.k === "if" ? L("判断要不要往下走", "Decide whether to go on", "進むか判断") : s.k === "you" ? L("等你看", "Wait for you", "確認を待つ") : s.k === "ai" ? L(`${ROLES()[s.w][0]}写${outs(s).map(x => x[1]).join("、")}`, `${ROLES()[s.w][0]} writes the ${outs(s).map(x => x[1]).join(" and ")}`, `${ROLES()[s.w][0]}が${outs(s).map(x => x[1]).join("と")}を書く`) : `${TH()[s.th].n} · ${AB()[s.ab].n}`;
  const got = s => s.k === "if" ? L(`有 ${hits().length} 场，往下走。`, `${hits().length} found, going on.`, `${hits().length} 件あったので次へ。`) : s.k === "ai" ? `<b>${esc(txT())}</b><br>${esc(txB())}` : s.ab === "query" ? hits().map(x => L(`${SHOW(x[0])} ${x[1]}，剩 ${x[3] - x[2]}`, `${SHOW(x[0])} ${x[1]}, ${x[3] - x[2]} left`, `${SHOW(x[0])} ${x[1]}、残り ${x[3] - x[2]}`)).join("<br>") : L("发出去了。", "Sent.", "送信しました。");
  const tb0 = TB["doc:guide"]; TB["doc:guide"] = () => { const b = tb0(), run = F().w3?.run; if (F().wfb && run) b.items = [...b.items.filter(x => x.s === "ok"), T("wf", wst(), 0, ttl(), { ph: 1, c: w3().steps.map(s => { const q = run.s[s.id], st0 = { ok: "ok", run: "run", you: "you", unk: "chk", bad: "bad", hold: "hold" }[q] || ""; return T("wf" + s.id, st0, s.k === "ai" ? s.w : 0, short(s), { dec: "wf", r: L("刚开始", "just started", "開始したばかり"), a: got(s) }); }) })]; return b; };
  for (const s of DEF()) RECS["wf" + s.id] = (k, x) => said(x, x.s === "ok" ? x.a : L("在做…", "Working…", "実行中…")) + `<div>${bt(L("在工作流里看", "See it in the workflow", "ワークフローで見る"), "open", "flow", "s")}</div>`;

  /* ==== 屏 ==== */
  const at3 = (o = {}, run) => () => { beat++; delete S.done.wf; F().wfb = 0; F().w3 = fresh(o); one("flow"); const q = Object.entries(o.run?.s || {}).find(([, v]) => ["you", "bad", "unk", "hold"].includes(v)); if (q) requestAnimationFrame(() => $(`[data-ws="${q[0]}"]`)?.scrollIntoView({ block: "nearest" })); run?.(); };
  const R4 = (a, b, c, d, e) => ({ s: { a, b, c, d }, ...(e ? { end: e } : {}) });
  const pop3 = pp => () => setTimeout(() => { if (w3().pp !== pp || !S.pop) showPop(pp); }, 30);
  const bs = BATCHES.findIndex(x => x.b === "124-1");
  BATCHES.splice(bs + 1, 0, { b: "124-3", f: () => ({ n: L("工作流", "Workflows", "ワークフロー"), s: [
    ["wf", L("搭好的样子", "A finished one", "できあがり"), L("一步一句话，带下划线的词都能点着换；点「开始」真的会跑", "One sentence per step. Tap any underlined word to change it, then press Start to run it", "手順は 1 文ずつ。下線の語は押して変更でき、「開始」で実際に動く"), at3()],
    ["wf-new", L("从空的开始", "From scratch", "新規作成"), L("先选东西再选能力，框直接在页面上；也能说一句让助理搭", "Choose a thing, then what to do. Or say it and let the assistant build it", "対象を選び、することを選ぶ。ひとことで助手に任せてもよい"), at3({ steps: [], title: "" })],
    ["wf-add", L("加一步", "Add a step", "手順を追加"), L("AI、判断、等我看在最上面，下面是这个项目的东西和插件；打字就找", "AI, decide and wait on top, then this project's things and plugins. Type to search", "上に AI・判断・確認、下に対象とプラグイン。入力で検索"), at3({}, () => { w3().pk = { after: "d" }; pop3("ins|")(); })],
    ["wf-ability", L("选能力", "What it can do", "できること"), L("这件东西能做什么就列什么，会改内容、会往外发的写在旁边；自己做的插件也一样", "Lists what the thing can do and marks what changes or sends. Your own plugins work the same", "できることを一覧し、変更・送信は横に明記。自作プラグインも同じ"), at3({}, () => { w3().pk = { after: "d", th: "todo" }; pop3("ins|")(); })],
    ["wf-from", L("从哪取", "Where it comes from", "どこから取るか"), L("前面每一步交出的都能用，指着它，那一步的号码会亮", "Use anything an earlier step handed over; pointing at it lights up that step", "前の手順の結果はどれでも使える。指すとその番号が光る"), at3({}, pop3("src|d|body"))],
    ["wf-ai", L("交给 AI", "Hand to AI", "AI に任せる"), L("谁来做、怎么做、交出几项，都是句子里的词", "Who, how, and what comes back are all words in the sentence", "誰が・どうやって・何を渡すかも文の中の語"), at3({}, pop3("out|c|"))],
    ["wf-if", L("判断", "Decide", "判断"), L("简单条件或判断规则，不合就到这里结束", "A simple condition or a judgment rule; otherwise it ends here", "かんたんな条件か判断ルール。合わなければここで終わる"), at3({}, pop3("how|b|"))],
    ["wf-order", L("挪错了先后", "Wrong order", "順序の誤り"), L("要用的结果跑到后面去了，当场说，一下退回", "Says at once that a result now comes later, and undoes it in one tap", "使う結果が後になったらすぐ知らせ、ワンタップで戻す"), at3({}, () => { edit(w => { const [s] = w.steps.splice(2, 1); w.steps.splice(0, 0, s); }); draw(); })],
    ["wf-run", L("在跑", "Running", "実行中"), L("自己往下走，结果写在那一步下面；到发信才停", "Moves on by itself, results under each step, and stops only to send", "自動で進み、結果は各手順の下に。送信の前だけ止まる"), at3({}, () => setTimeout(A.wgo, 250))],
    ["wf-send", L("发出前", "Before sending", "送信前"), L("列出发给谁、发什么，当场能改；每次都问", "Who it goes to and what it says, editable in place, every time", "宛先と内容を示し、その場で編集可。毎回確認"), at3({ run: R4("ok", "ok", "ok", "you") })],
    ["wf-sent", L("发完了", "Sent", "送信後"), L("写清几点发了几封，能去已发送里看；这一次进「跑过的」", "Says when and how many, with a way to Sent; the run joins Past runs", "時刻と通数を示し、送信済みへ。履歴にも追加"), at3({ run: R4("ok", "ok", "ok", "ok", "ok") })],
    ["wf-end", L("没查到", "Nothing found", "該当なし"), L("在判断那一步结束，后面没跑、什么都没发", "Ends at the decision. Nothing after it ran or was sent", "判断の手順で終了。以降は実行も送信もなし"), at3({ steps: DEF().map(s => (s.id === "a" ? { ...s, lim: 5 } : s)), run: R4("ok", "end", "dim", "dim", "end") })],
    ["wf-unknown", L("不知道发没发", "Not sure it went out", "送信結果が不明"), L("不自己再发，先让你核对（124-1 已定，换成新样子）", "Never resends on its own; you check first", "自動では再送せず、先に確認"), at3({ run: R4("ok", "ok", "ok", "unk") })],
    ["wf-fail", L("模型没回应", "No answer", "応答なし"), L("前面的结果都留着，从这一步接着试", "Earlier results are kept; retry from this step", "前の結果は残り、この手順からやり直せる"), at3({ run: R4("ok", "ok", "bad") })],
    ["wf-nomodel", L("没有模型", "No model", "モデルなし"), L("选好就从这一步接着跑", "Choose one and it goes on from here", "選ぶとこの手順から続く"), at3({ nomod: 1, run: R4("ok", "ok", "bad") })],
    ["wf-gone", L("名单删了", "List deleted", "リスト削除"), L("停在这一步说清楚，不拿旧的发", "Stops here and says why; never sends from an old copy", "この手順で止まり理由を示す。古い写しでは送らない"), at3({ gone: "subs", run: R4("ok", "ok", "ok", "bad") })],
    ["wf-off", L("插件停用", "Plugin off", "プラグイン停止"), L("自己做的插件停了，当场启用", "A plugin you made is off; turn it on right here", "自作プラグインがオフ。その場でオンに"), at3({ steps: [{ id: "a", k: "act", th: "tick", ab: "check", v: { list: { t: L("周六的票", "Saturday's tickets", "土曜のチケット") } } }, { id: "b", k: "you", on: { s: "a", f: "res" } }], title: L("周六核对票根", "Saturday ticket check", "土曜の半券チェック"), off: "tick" })],
    ["wf-past", L("看以前的一次", "A past run", "過去の実行"), L("还在这一页，换成那次的结果", "Same page, showing that run's results", "同じページでその回の結果を表示"), at3({ at: 2 })],
    ["wf-board", L("在任务板上", "On the board", "ボード上"), L("在对话里让助理跑，工作流就在这个对话的板上，展开是每一步；点等你的那步就是那张待确认", "Run it from a conversation and the workflow is on its board; open it to see each step. The one waiting for you opens the confirmation", "会話から実行するとその会話のボードに載り、開くと各手順。確認待ちの手順を押すと確認カード"), () => { beat++; delete S.done.wf; Object.assign(F(), { wfb: 1, w3: fresh({ run: R4("ok", "ok", "ok", "you") }) }); S.msgs["doc:guide"] = [{ me: L("跑一下「快满时写提醒」", "Run “Nearly full reminder”", "「残席が少ない回の通知」を実行して"), att: [], to: null, ack: L("黄昏场只剩 12 个位子，提醒写好了。发出前你看一眼。", "The dusk show has 12 seats left. The reminder is written. Have a look before it goes out.", "夕方の回は残り 12 席。案内を書きました。送信前に確認してください。") }]; one("doc:guide", { conv: true }); }],
    ["judge-model", L("判断用哪个模型", "Which model judges", "判断に使うモデル"), L("点模型名当场换：接好的都能选，快的小模型也行，TypeSafe 是其中一个", "Tap the model name to switch: any connected one, a quick small one, or TypeSafe", "モデル名を押して切替。接続済みならどれでも、速い小型でも、TypeSafe でも"), () => { lkAt({}, ".cs"); setTimeout(() => { S.pop = "at|jm"; pops(); }, 60); }],
    ["judge-off", L("选的模型停了", "Chosen model off", "選んだモデルが停止"), L("先用默认模型，并在这句里写明", "Falls back to the default model and says so in the sentence", "既定のモデルに切り替え、文中で知らせる"), () => lkAt({ jgone: 1 }, ".cs")]
  ] }) });
})();
