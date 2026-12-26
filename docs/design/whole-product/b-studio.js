/* 114-2 创作台（定了什么、为什么写在 README「114-2 怎么做」）。
   一句话贯穿到底：你说的原话留着，助理把它写成几条「要做到的」；问你、挑方案、搭、验、装，都围着这几条走，
   验收的结果直接打在原来那几条上，不另出一张清单。右边是能点的插件，用的是样例数；装上以后同一页换成真的数。
   动效只用产品里留下的七个（as-shimmer、as-arrive、as-wiring、as-wired、as-click、as-pop、as-rise），各对应一件真在发生的事。
   全部是模拟数据，时间是演示用的。 */
(() => {
document.head.insertAdjacentHTML("beforeend", `<style id="sx114">
@keyframes as-shimmer{0%{background-position:100% 0}100%{background-position:-100% 0}}
@keyframes as-arrive{from{opacity:0;transform:translateY(10px) scale(.985)}to{opacity:1;transform:none}}
@keyframes as-wired{0%,70%{opacity:1}100%{opacity:0}}
@keyframes as-click{50%{transform:scale(.78)}}
@keyframes as-pop{from{transform:scale(0)}to{transform:none}}
@keyframes as-rise{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@keyframes as-wiring{50%{outline-color:transparent}}
.sx-arrive{animation:as-arrive .42s var(--ease) both}.sx-rise{animation:as-rise .32s var(--ease) both}.sx-pop{animation:as-pop .28s cubic-bezier(.3,1.5,.5,1) both}
.still .sx-arrive,.still .sx-rise,.still .sx-pop{animation:none}
.sxhome{min-height:100%;display:flex;flex-direction:column;justify-content:flex-end;padding-bottom:6px}.sxhome h1{font-size:34px;font-weight:660;letter-spacing:-.025em;line-height:1.3;margin:0}.sxhome .sxeg{color:var(--low);font-size:15px;margin:8px 0 10px}
.sxl{display:flex;flex-direction:column}.sxi{display:grid;grid-template-columns:18px minmax(0,1fr) auto;gap:0 10px;align-items:start;padding:5px 0;font-size:15.5px;line-height:1.7}
.sxi>.mk0{height:26px;display:grid;place-items:center}.sxi>.mk0>span:empty{width:4px;height:4px;border-radius:50%;background:var(--edge)}.sxi>.mk0 svg.i{width:15px;height:15px;stroke-width:2.2;color:var(--ok)}.sxi>.mk0 .bad svg.i{color:var(--bad)}
.sxi .nt0{font-size:12.5px;color:var(--low);line-height:26px;white-space:nowrap;padding:0 2px}.sxi .nt0.you{color:var(--wait);font-weight:570}.sxi .nt0.bad{color:var(--bad)}button.nt0:hover{color:var(--ink)}.sxi .nt0.how{opacity:0}.sxi:hover .nt0.how,.nt0.how:focus-visible,.nt0.how[aria-expanded=true]{opacity:1}@media (hover:none){.sxi .nt0.how{opacity:1}}.phone .sxi .nt0.how{opacity:1}
.sxi.new0{color:var(--ink)}.sxu{grid-column:2/-1;font-size:13.5px;line-height:1.7;color:var(--soft);padding:2px 0 8px}.sxu .fx{margin-top:8px}
.sxl.big{gap:4px}.sxl.big .sxi{grid-template-columns:minmax(0,1fr);font-size:27px;font-weight:620;letter-spacing:-.018em;line-height:1.62;padding:0;text-wrap:balance}.sxl.big .mk0,.sxl.big .nt0{display:none}.phone .sxl.big .sxi{font-size:22px}
.sxt{display:inline;border-bottom:1.5px solid var(--edge);font-weight:600;line-height:1.3;transition:border-color .15s}.sxt:hover,.sxt[aria-expanded=true]{border-color:var(--ink)}.sxt.no{display:inline-block;min-width:4em;height:1.2em;vertical-align:-.16em;border-bottom:2px solid var(--line);border-radius:0}.sxt.no.here{border-color:var(--accent);background:linear-gradient(to top,var(--acs),transparent 70%)}
.sxo{display:flex;flex-wrap:wrap;gap:8px;align-items:center}.sxi .sxo{grid-column:2/-1;padding:4px 0 10px}.sxo .bt[aria-pressed=true]{background:var(--hov2);font-weight:600}.sxo .k0{font:500 11px/1 var(--face);color:var(--low);margin-right:1px}.phone .sxo .k0{display:none}
.sxq{font-size:15px;margin:22px 0 12px}.sxs{color:var(--low);font-size:13px;line-height:1.7}.sxs button{margin-left:.35em;color:var(--ink);font-weight:560;border-bottom:1.5px solid var(--edge)}
.sx3{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px}.sxc{display:flex;flex-direction:column;border-radius:16px;box-shadow:0 0 0 1px var(--rule);overflow:hidden;transition:box-shadow .16s,transform .16s var(--ease)}.sxc:hover{box-shadow:var(--raised);transform:translateY(-2px)}.sxc[aria-pressed=true]{box-shadow:0 0 0 1.5px var(--ink)}.still .sxc:hover{transform:none}
.sxm{height:148px;background:var(--mist);padding:16px;display:grid;align-items:center;overflow:hidden}.sxc .tx0{padding:12px 15px 14px}.sxc .tx0 b{font-weight:600;font-size:14.5px}.sxc .tx0 p{font-size:12.5px;line-height:1.6;color:var(--low);margin-top:2px}
@container (max-width:640px){.sx3{grid-template-columns:minmax(0,1fr);gap:10px}.sxc{flex-direction:row}.sxm{width:42%;flex:none;height:auto;min-height:104px;padding:12px}}
.sxf{position:relative;border-radius:18px;background:var(--paper);box-shadow:var(--raised);padding:28px 30px 26px;min-height:238px;display:flex;flex-direction:column;justify-content:center;transform-origin:0 0}.dark .sxf{background:var(--float)}
.sxcap{display:flex;align-items:center;gap:8px;min-height:36px;margin:2px 0 8px;font-size:12.5px;color:var(--low)}
.sxbig{font-size:27px;font-weight:650;letter-spacing:-.022em;line-height:1.35;margin-bottom:16px}.sxbr{display:grid;grid-template-columns:4em minmax(0,1fr) 5em;gap:14px;align-items:center;min-height:42px;font-size:14px;color:var(--low)}.sxbr.n{color:var(--ink);font-weight:570}.sxbr .num{text-align:right}
.sxtr{height:10px;border-radius:5px;background:var(--hov);position:relative}.sxtr>i{display:block;height:100%;border-radius:5px;background:color-mix(in srgb,var(--ink) 24%,var(--paper))}.sxbr.n .sxtr>i{background:var(--ink)}.sxbr.near .sxtr>i{background:var(--dot)}.sxtk{position:absolute;top:-6px;bottom:-6px;width:2px;margin-left:-1px;border-radius:1px;background:var(--accent)}.sxtk span{position:absolute;bottom:100%;right:-6px;white-space:nowrap;font-size:11.5px;font-weight:500;color:var(--accent);padding-bottom:1px}
.sxm .sxbig{font-size:15px;margin-bottom:6px}.sxm .sxbr{grid-template-columns:max-content minmax(0,1fr) 1.6em;min-height:24px;font-size:11.5px;gap:8px}.sxm .sxtr{height:6px}
.sxw{height:14px;border-radius:7px;background:linear-gradient(100deg,var(--hov) 40%,var(--mist) 50%,var(--hov) 60%) 100% 0/200% 100%;animation:as-shimmer 1.5s linear infinite}.still .sxw{animation:none}
.sxwire{outline:1.5px dashed var(--accent);outline-offset:9px;border-radius:6px;animation:as-wiring 1s linear infinite}.still .sxwire{animation:none}.sxok{position:absolute;right:26px;top:16px;font-size:12px;font-weight:570;color:var(--ok);animation:as-wired 1.7s ease-out both}.still .sxok{display:none}
.sxtile{width:min(250px,100%);border-radius:14px;background:var(--mist);padding:18px 20px;margin:0 auto}.sxtile b{display:block;font-size:46px;font-weight:660;letter-spacing:-.04em;line-height:1.1}.sxtile.near b{color:var(--dot)}.sxm .sxtile{background:var(--paper);padding:11px 14px;width:130px}.sxm .sxtile b{font-size:28px}
.sxn1{display:flex;gap:11px;align-items:flex-start;width:min(330px,100%);margin:0 auto;padding:13px 15px;border-radius:14px;background:var(--mist);font-size:13.5px;line-height:1.5}.sxm .sxn1{background:var(--paper);font-size:12px;padding:10px 11px;gap:8px}.sxm .none{text-align:center;color:var(--low);font-size:12px}
.sxflow{display:flex;flex-direction:column;gap:2px;font-size:15px}.sxflow>div{display:flex;align-items:center;gap:12px;min-height:40px;color:var(--low)}.sxflow>div.on{color:var(--ink);font-weight:570}
.sxcur{position:absolute;left:0;top:0;width:22px;height:22px;z-index:4;pointer-events:none;color:var(--ink);filter:drop-shadow(0 2px 4px rgb(var(--shade)/.28))}.sxcur svg{width:22px;height:22px;display:block}.sxcur.hit svg{animation:as-click .26s ease-in-out .42s}
.sxop{display:flex;align-items:center;gap:10px;min-height:40px;font-size:14px;border-top:1px solid var(--rule)}.sxop:first-of-type{border-top:0}.sxop svg.i{color:var(--low)}.sxop .r{margin-left:auto;color:var(--low);font-size:12.5px;white-space:nowrap}.sxop.off .t0{color:var(--low)}.sxop.bad .t0,.sxop.bad svg.i{color:var(--bad)}
.sxsub{margin-left:max(0px,calc(var(--pl,48px) - 30px))}.sxstg{display:inline-flex;align-items:center;gap:16px;font-size:12.5px}.sxstg button,.sxstg span{white-space:nowrap;color:color-mix(in srgb,var(--ink) 38%,var(--paper))}.sxstg .past{color:var(--low)}.sxstg button.past:hover{color:var(--ink)}.sxstg .cur{color:var(--ink);font-weight:600}.sxstg .cnt{display:none;margin-left:-10px}@container (max-width:470px){.sxstg .next,.sxstg .past{display:none}.sxstg .cnt{display:inline}}
.sxb{display:flex;flex-direction:column;margin-top:2px}.sxb .ln{cursor:default}.sxback{opacity:.34;transition:opacity .25s;pointer-events:none}
.sxin{border-radius:16px;box-shadow:var(--raised);padding:18px 20px 16px}.dark .sxin{background:var(--float)}.sxin h2{font-size:17px;font-weight:620;line-height:1.5;margin:2px 0 8px}.sxin .r0{display:flex;align-items:center;gap:11px;min-height:36px;font-size:14px}.sxin .r0 svg.i{color:var(--low)}.sxin .r0.miss,.sxin .r0.miss svg.i{color:var(--wait)}
.sxpt [data-r]{cursor:pointer;border-radius:8px;outline:1.5px dashed transparent;outline-offset:7px;transition:outline-color .12s}.sxpt [data-r]:hover,.sxpt [data-r]:focus-visible{outline-color:var(--accent)}
.sxst>div{display:grid;grid-template-columns:7.5em minmax(0,1fr) auto;gap:0 14px;align-items:baseline;padding:9px 0;border-top:1px solid var(--rule);font-size:14.5px}.sxst>div:first-child{border-top:0}.sxst .sxo{grid-column:2/-1;padding:8px 0 4px}.sxst .low{font-size:13.5px}.sxst .sw{align-self:center}@container (max-width:560px){.sxst>div{grid-template-columns:minmax(0,1fr) auto}.sxst>div>.low{grid-column:1/-1;grid-row:2}}
.sxcode{display:grid;grid-template-columns:minmax(120px,170px) minmax(0,1fr);gap:18px;margin-top:6px}.sxcode .rw{min-height:32px;font:12.5px var(--mono)}@container (max-width:560px){.sxcode{grid-template-columns:minmax(0,1fr)}.sxcode nav{display:flex;flex-wrap:wrap;gap:0 14px}.sxcode .rw{width:auto;margin:0}}
@media (prefers-reduced-motion:reduce){.sx-arrive,.sx-rise,.sx-pop,.sxw,.sxwire,.sxcur.hit svg{animation:none}.sxok{display:none}}
</style>`);

/* ==== 状态：一份草稿走到哪了。g：home ask pick make qa done in ==== */
const sxNew = o => ({ g: "home", said: "", q: 0, n: "", ch: "", once: "1", snd: "1", mine: {}, plan: "", look: "calm", step: 0, qi: 0, view: "me", add: 0, extra: 0, ops: [], tok: "", ev: "", swap: 0, inst: 0, sp: "river", heard: "", redo: null, again: 0, real: 0, ...o });
const SXD = () => (F().sx ||= sxNew());
const SXG = ["ask", "pick", "make", "qa", "done", "in"], sxi = () => SXG.indexOf(SXD().g), sxBuilt = () => sxi() >= 2;
const NAME = () => (SXD().kind === "sample" ? L("会后跟进", "Meeting follow-ups", "会議後のフォロー") : L("夜场提醒", "Night show alert", "夜の回のお知らせ"));
const SAID = () => L("夜场快满时提醒我", "Tell me when the night show is nearly full", "夜の回が満席に近づいたら教えて");

/* 句子里能点着换的词。换了哪个词，只重做、重验受影响的那几条 */
const TOKS = () => ({
  n: { q: L("剩多少算快满？", "How few seats counts as nearly full?", "残り何席で「もうすぐ満席」？"), o: [["10", L("10 个位子", "10 seats", "10 席")], ["20", L("20 个位子", "20 seats", "20 席")], ["24", L("两成位子", "a fifth of its seats", "2 割")]], hit: ["a", "b"] },
  ch: { q: L("怎么告诉你？", "How should it reach you?", "どうやって知らせる？"), o: [["pc", L("在这台电脑上", "on this computer", "このパソコン")], ["grp", L("发到报名群", "in the signup group", "申込グループ")]], hit: ["a", "b"] },
  once: { o: [["1", L("只说一次", "once", "一度だけ")], ["0", L("每来一位说一次", "for every new signup", "1 人増えるたびに")]], hit: ["b"] },
  snd: { o: [["1", L("响一声", "a sound", "音を鳴らす")], ["0", L("不出声", "no sound", "音なし")]], hit: ["c"] }
});
const word = (k, v = SXD()[k]) => TOKS()[k].o.find(x => x[0] === v)?.[1];
const sxReal = () => { const x = SXD(); return x.real && !x.redo && !x.again; }; /* 装上以后在改：右边回到样例数，装着的不动 */
const limit = () => +(SXD().n || 10);
const tk = k => { const x = SXD(), w = word(k), ask = x.g === "ask" && k === ["n", "ch"][x.q]; return w ? `<button class="sxt" data-a="sxtok" data-v="${k}" data-tk="${k}" aria-expanded="${x.tok === k}">${w}</button>` : `<span class="sxt no ${ask ? "here" : ""}" data-tk="${k}" role="img" aria-label="${L("还没定", "Not decided yet", "未定")}"></span>`; };

const PLANS = () => ({
  a: { t: L("首页上一小块", "A small block on the home page", "ホームに小さなブロック"), d: L("打开项目就看见，不用点进去。", "There when you open the project, nothing to click.", "プロジェクトを開けば目に入る。クリック不要。"), use: L("用到：报名表、项目首页", "Uses Signups and the project home", "使うもの：申込表、プロジェクトホーム"), line: L("项目首页上有一小块，写着夜场还剩多少。", "A small block on the project home says how many night seats are left.", "プロジェクトホームに、夜の回の残席を小さく出す。") },
  b: { t: L("三场一起看", "All three shows together", "3 回をまとめて見る"), d: L("有自己的一页，能放在旁边开着。", "A page of its own that can stay open beside your work.", "専用のページ。横に開いておける。"), use: L("用到：报名表", "Uses Signups", "使うもの：申込表"), line: L("打开就看见三场各剩多少。", "Open it to see what each show has left.", "開くと 3 回それぞれの残席が見える。") },
  c: { t: L("只说一声", "Just the alert", "知らせるだけ"), d: L("没有页面，平时看不到它。", "No page. You won't notice it until it matters.", "ページなし。普段は見えない。"), use: L("用到：报名表", "Uses Signups", "使うもの：申込表"), line: L("不留页面，想知道就问助理。", "No page. Ask the assistant when you want to know.", "ページは作らない。知りたいときはアシスタントに聞く。") }
});

/* ==== 要做到的：从问清楚到装上都是这几条 ==== */
/* 验收走到第几步，各条就是什么样子；每一步都是真的把插件用一下 */
const QAS = () => [
  { on: "a", add: 0, ops: [], at: "night" },
  { on: "b", add: 20, ops: ["say"], at: "night", ok: "a" },
  { on: "b", add: 21, ops: ["say", "twice"], at: "night", ok: "a", bad: 1 },
  { on: "b", add: 21, ops: ["say", "twice"], at: "", ok: "a", fix: 1 },
  { on: "d", add: 21, ops: ["say", "skip"], at: "night", ok: "ab" },
  { on: "e", add: 21, ops: ["say", "skip"], at: "aft", ok: "abd", aft: 6 },
  { on: "", add: 21, ops: ["say", "skip"], at: "", ok: "abde", aft: 6 }
];
const HOW = () => ({
  a: L(`把夜场加到只剩 ${limit()} 个位子，来了一条提醒，写着场次和剩的数。`, `Filled the night show until ${limit()} seats were left. One alert came, naming the show and the number.`, `夜の回を残り ${limit()} 席まで増やすと、回の名前と残席を書いた通知が 1 件届いた。`),
  b: SXD().bad ? L("改了两种办法：先记下说过的场次，又改成等报名表写完再看。同时来两个人时，还是会说两次。", "Tried two fixes: remembering which shows were announced, then waiting for the table to finish writing. Two people signing up at once still gets two alerts.", "2 通り試した。知らせた回を記録する方法と、表の書き込みを待つ方法。同時に 2 人が申し込むと、まだ二度知らせてしまう。") : L("第一次验时说了两次。改完再加 1 个人，没有再说。", "It spoke twice the first time. After the fix, one more signup brought no second alert.", "最初は二度知らせた。直してから 1 人増やすと、もう知らせなかった。"),
  c: L("试用里不真发通知，弹没弹出来、响没响，只有你能看到。", "Trying it out sends nothing, so only you can tell whether it pops up and makes a sound.", "試用中は実際に通知しないので、表示と音はあなたにしか確かめられない。"),
  d: { a: L("在首页上找到了这一块，数和报名表对得上。", "Found the block on the home page. Its number matches the table.", "ホームにブロックを見つけ、数が表と合っていた。"), b: L("打开看到三场，数和报名表对得上。", "Opened it and saw all three shows. The numbers match the table.", "開くと 3 回とも表示され、数が表と合っていた。"), c: L("问助理「夜场还剩几个」，答的数对得上。", "Asked the assistant how many night seats are left. The number matches.", "アシスタントに残席を聞くと、数が合っていた。") }[SXD().plan || "b"],
  e: L("在表里给午后场加了 6 个人，这边马上跟着变。", "Added 6 people to the matinee in the table. This followed at once.", "表の昼の回に 6 人足すと、こちらもすぐに変わった。")
});
function LINES() {
  const x = SXD(), q = x.g === "qa" && !x.nobr ? QAS()[x.qi] : null, end = ["done", "in"].includes(x.g), first = x.g === "ask";
  const mk = L("我定的", "my call", "おまかせ分"), all = [
    ["a", L(`夜场只剩 ${tk("n")} 时，${x.ch === "grp" ? "先给我看，再" : ""}${tk("ch")}${x.ch === "grp" ? "" : "提醒我"}。`, `When the night show is down to ${tk("n")}, ${x.ch === "grp" ? "show me first, then post" : "tell me"} ${tk("ch")}.`, `夜の回の残りが${tk("n")}になったら、${x.ch === "grp" ? "先に私に見せてから" : ""}${tk("ch")}${x.ch === "grp" ? "に送る" : "で知らせる"}。`)],
    ["b", L(`同一场${tk("once")}。`, `Speak up ${tk("once")} per show.`, `同じ回については${tk("once")}知らせる。`), !x.mine.once && mk],
    ["c", L(`提醒时${tk("snd")}。`, `With ${tk("snd")}.`, `知らせるときは${tk("snd")}。`), !x.mine.snd && mk],
    ...(x.plan ? [["d", PLANS()[x.plan].line]] : []),
    ["e", L("数从「报名表」来，表一变就跟着变。", "Numbers come from Signups and follow every change.", "数は「申込表」から取り、表が変わればすぐ変わる。")],
    ...(x.extra ? [["f", L("提醒里写上几点开场。", "Say when the show starts in the alert.", "通知に開始時刻を入れる。"), L("你刚说的", "you just said", "いまの一言から")]] : [])
  ];
  return (first ? all.slice(0, 1) : all).map(([id, html, note]) => {
    let s = "", n = x.g === "pick" || x.g === "make" ? note || "" : "", c = "";
    if (q) { const okd = q.ok?.includes(id); s = okd ? "ok" : q.on === id ? (q.bad ? "bad" : "run") : ""; if (id === "b" && okd) n = L("修过", "fixed", "修正済み"); if (q.on === id && q.bad) { n = L("说了两次", "it spoke twice", "二度知らせた"); c = "bad"; } if (q.on === id && q.fix) n = L("在改", "fixing", "修正中"); }
    if (end) { s = "ok"; if (id === "b" && !x.redo && !x.again) n = L("修过", "fixed", "修正済み"); if (id === "c" && x.snd === "1") { if (x.heard === "yes") n = L("你试过", "you tried it", "確認済み"); else { s = "you"; n = L("要你试", "yours to try", "あなたが確認"); c = "you"; } } if (id === "b" && x.bad) { s = "bad"; n = L("没做到", "not there yet", "未達成"); c = "bad"; } }
    if (end && x.redo) { if (x.redo.hit.includes(id)) { s = "run"; n = x.redo.t ? L("在验", "checking", "確認中") : L("在改", "changing", "変更中"); c = ""; } else if (s === "ok") n = L("没动", "untouched", "変更なし"); }
    if (end && x.again && !x.redo && s === "ok") n = { 1: L("改好了", "changed", "変更済み"), 2: L("重验过", "checked again", "再確認済み") }[x.again[id]] || L("没动", "untouched", "変更なし");
    return { id, html, s, n, c };
  });
}
const sxMark = s => (s === "ok" ? I("check") : s === "bad" ? `<span class="bad">${I("x")}</span>` : s === "run" ? mk({ s: "run", w: 0 }) : s === "you" ? `<span class="st you" role="img" aria-label="${L("等你", "Waiting for you", "あなたの番")}"></span>` : "");
const OPTS = (k, a = "sxset") => `<div class="sxo" data-k="o-${k}" data-in="rise">${TOKS()[k].o.map(([v, t]) => bt(t, a, k + "|" + v, "s", `aria-pressed="${SXD()[k] === v}"`)).join("")}${k === "ch" ? `<span class="sxs">${L("发给别人的，每次先给你看", "Anything sent to others is shown to you first", "人に送るものは毎回先に確認")}</span>` : ""}</div>`;
function BRIEF() {
  const x = SXD(), checked = ["qa", "done", "in"].includes(x.g), how = HOW();
  return `<div class="sxl ${x.g === "ask" ? "big" : ""}" aria-label="${L("要做到的", "What it must do", "できること")}">${LINES().map(l => {
    const can = checked && how[l.id] && ["ok", "you", "bad"].includes(l.s), open = can && (x.ev === l.id || (l.id === "c" && l.s === "you" && x.g === "done" && !x.ev && !x.inst));
    const note = can ? `<button class="nt0 ${l.c} ${l.n ? "" : "how"}" data-a="sxev" data-v="${l.id}" aria-expanded="${open}">${l.n || L("怎么验的", "how", "確認方法")}</button>` : `<span class="nt0 ${l.c}">${l.n}</span>`;
    return `<div class="sxi" data-fl="l-${l.id}" data-k="l-${l.id}" data-in="arrive"><span class="mk0"><span ${l.s ? `data-k="m-${l.id}-${l.s}" data-in="pop"` : ""}>${sxMark(l.s)}</span></span><span>${l.html}</span>${note}${x.tok && l.html.includes(`data-v="${x.tok}"`) && x.g !== "ask" ? OPTS(x.tok) : ""}${open ? `<div class="sxu" data-k="ev-${l.id}" data-in="rise">${how[l.id]}${l.id === "c" && x.snd === "1" && x.heard !== "yes" ? HEAR() : ""}</div>` : ""}</div>`;
  }).join("")}</div>`;
}
const HEAR = () => { const h = SXD().heard; return h === "no" ? `<div>${L("多半是系统没让 Molis Work 发通知。", "The system is probably blocking notifications from Molis Work.", "システムが Molis Work の通知を止めている可能性があります。")}</div><div class="fx wrap">${bt(L("打开系统设置", "Open System Settings", "システム設定を開く"), "toast", L("原型里不真打开", "Not opened in this prototype", "原型では開きません"), "s")}${bt(L("再发一条", "Send another", "もう一度送る"), "sxhear", "ask", "s q")}</div>` : h === "ask" ? `<div class="fx wrap">${bt(L("看到了，也响了", "Saw it and heard it", "表示も音も確認できた"), "sxhear", "yes", "s")}${bt(L("没有", "Nothing came", "出なかった"), "sxhear", "no", "s q")}</div>` : `<div class="fx wrap">${bt(I("bell") + L("发一条给我看看", "Send me one", "1 件送ってみる"), "sxhear", "ask", "s")}</div>`; };

/* ==== 右边：插件自己 ==== */
/* 样例数和真的数是两套：试用时读不到报名表，装上以后才换成真的 */
const HOUSE = () => { const x = SXD(), q = x.g === "qa" && x.view === "qa" ? QAS()[x.qi] : null, plus = q ? q.add : x.add, aft = q?.aft || 0; return sxReal() ? [[42, 60], [68, 80], [96, 120]] : [[20 + aft, 60], [40, 80], [90 + plus, 120]]; };
const SHOW = () => [L("午后", "Matinee", "昼"), L("黄昏", "Dusk", "夕方"), L("夜场", "Night", "夜")];
const headline = (left, near) => { const n = `<span data-n="night">${left}</span>`; return near ? L(`夜场只剩 ${n} 个位子`, `Only ${n} night seats left`, `夜の回は残り ${n} 席だけ`) : L(`夜场还剩 ${n} 个位子`, `${n} night seats left`, `夜の回は残り ${n} 席`); };
/* st：搭到第几步。mini 是方案卡里的缩小版，同一份画法 */
function PLUG(p, rows, st, { mini, tick = true, wire } = {}) {
  const left = rows[2][1] - rows[2][0], near = left <= limit(), num = st >= 3, sk = w => `<div class="sxw" style="width:${w}"></div>`;
  if (p === "a") return st < 2 ? `<div class="sxtile">${sk("40%")}<div class="sxw" style="width:64%;height:42px;margin:9px 0 6px"></div>${sk("52%")}</div>` : `<div class="sxtile ${near && num ? "near" : ""} ${wire ? "sxwire" : ""}" data-r="rows" data-k="tile" data-in="arrive"><span class="low sm">${near && num ? L("夜场只剩", "Night show, only", "夜の回は残り") : L("夜场还剩", "Night show", "夜の回は残り")}</span><b class="num">${num ? `<span data-n="night">${left}</span>` : "–"}</b><span class="low sm">${L("个位子", "seats left", "席")}</span></div>`;
  if (p === "c") {
    const say = `<div class="sxn1" data-k="ntf-${near}" data-in="rise">${I("bell")}<div><b class="b">${L("夜场", "Night show", "夜の回")}</b><div>${L(`只剩 ${left} 个位子了`, `Only ${left} seats left`, `残り ${left} 席です`)}</div></div></div>`;
    if (mini) return near ? say : `<div class="none">${L("平时什么都没有", "Nothing until then", "普段は何も出ない")}</div>`;
    return `<div class="sxflow" data-r="rows">${[[1, L("报名表有人报名", "Someone signs up", "申込表に申し込みが入る")], [3, L("看夜场还剩几个", "It checks the night seats", "夜の回の残席を見る") + (num ? ` · <span class="num" data-n="night">${left}</span>` : "")], [4, L(`剩 ${limit()} 个时提醒你`, `It tells you at ${limit()}`, `残り ${limit()} 席で知らせる`)]].map(([at, t], i) => (st < at ? `<div>${sk(["52%", "64%", "46%"][i])}</div>` : `<div class="${num && (i < 2 || near) ? "on" : ""} ${wire && i < 2 ? "" : ""}" data-k="fl-${i}" data-in="arrive">${I(["table", "search", "bell"][i])}<span>${t}</span></div>`)).join("")}</div>`;
  }
  if (st < 1) return `${sk("56%").replace("sxw\"", "sxw\" data-x")}<div style="height:22px"></div>${["100%", "100%", "100%"].map(w => `<div style="padding:14px 0">${sk(w)}</div>`).join("")}`;
  return `<div class="sxbig" data-r="head" ${!mini && SXD().bold ? 'style="font-size:36px"' : ""}>${num ? headline(left, near) : `<div class="sxw" style="width:56%;height:24px"></div>`}</div><div class="${wire ? "sxwire" : ""}" data-r="rows">${rows.map(([t, s], i) => `<div class="sxbr ${i === 2 ? "n" : ""} ${i === 2 && near && num ? "near" : ""}" data-s="${["aft", "dusk", "night"][i]}"><span>${SHOW()[i]}</span>${st < 2 ? `<div class="sxw" style="height:10px"></div>` : `<div class="sxtr" ${mini ? "" : `data-k="tr-${i}" data-in="arrive"`}><i data-w="${i}" style="width:${num ? (t / s) * 100 : 0}%"></i>${i === 2 && st >= 4 && tick ? `<u class="sxtk" data-tick style="left:${((s - limit()) / s) * 100}%" title="${L(`剩 ${limit()} 个时提醒`, `Alerts at ${limit()} left`, `残り ${limit()} 席で通知`)}">${mini ? "" : `<span>${L("到这里提醒", "alert here", "ここで通知")}</span>`}</u>` : ""}</div>`}<span class="num">${num ? (mini ? "" : L("剩 ", "", "残り ")) + `<span data-n="s${i}">${s - t}</span>` + (mini ? "" : L("", " left", "")) : "–"}</span></div>`).join("")}</div>`;
}
const opText = k => { const x = SXD(), n = limit(), when = x.extra ? L("，19:00 开场", ", starts at 19:00", "、19:00 開始") : ""; return k === "skip" ? L("又来 1 人：同一场说过了，不再说", "One more signup: already said, so nothing", "さらに 1 人：通知済みなので知らせない") : (x.ch === "grp" ? L("给你看过后，发到报名群：", "After you see it, post in the signup group: ", "確認後、申込グループに送る：") : L("在这台电脑上提醒：", "Alert on this computer: ", "このパソコンに通知：")) + L(`夜场只剩 ${k === "say" || k === "twice" && x.g !== "qa" ? n : n - 1} 个位子${when}`, `${k === "say" ? n : n - 1} night seats left${when}`, `夜の回は残り ${k === "say" ? n : n - 1} 席${when}`); };
const OPLIST = list => (list.length ? `<div class="h2" style="margin:24px 0 4px;font-size:14px">${L("正式用时会做的", "What it does in real use", "本番で行うこと")}</div>${list.map((k, i) => `<div class="sxop ${k === "skip" ? "off" : k === "twice" ? "bad" : ""}" data-k="op-${i}-${k}" data-in="rise">${I(k === "skip" ? "check" : "bell")}<span class="t0">${opText(k)}</span><span class="r">${k === "skip" ? "" : L("这里没真发", "not sent here", "ここでは未送信")}</span></div>`).join("")}` : `<p class="sxs" style="margin-top:14px">${L("点上面试试。正式用时会做什么，都列在这里，试用里不真做。", "Try it above. What it would really do is listed here, and nothing is sent.", "上で試すと、本番で行うことがここに並びます。試用中は実行しません。")}</p>`);

const strip = () => { const i = sxi(), N = [L("说清楚", "Clear", "決める"), L("挑方案", "Pick", "選ぶ"), L("搭起来", "Build", "作る"), L("验一遍", "Check", "確認"), L("装上", "Install", "入れる")]; return `<span class="sxstg sxsub" role="group" aria-label="${L("做到哪了", "Where it is", "進み具合")}">${N.map((t, j) => (j === 1 && i > 1 ? `<button class="past" data-a="sxswap" title="${L("换个方案", "Change the plan", "案を変える")}">${t}</button>` : `<span class="${j < i ? "past" : j === i ? "cur" : "next"}" ${j === i ? 'aria-current="step"' : ""}>${t}</span>`)).join("")}<span class="cnt num">${Math.min(i + 1, 5)}/5</span></span>`; };
const CURSOR = `<svg viewBox="0 0 22 22"><path d="M4 2.500l13 9.200-6 1.100-3.200 5.500z" fill="currentColor" stroke="var(--paper)" stroke-width="1.500" stroke-linejoin="round"/></svg>`;

REG.try = {
  meta: () => { const x = SXD(); const sb = t => `<span class="sxsub">${t}</span>`; return { t: sxReal() ? NAME() : L("试着用", "Try it", "試す"), i: sxReal() ? "brush" : "play", sub: sxReal() ? sb(L("装在河岸放映会，用的是真的报名表", "In Riverside screening, on the real signups", "川辺の上映会で使用中。本物の申込表")) : x.real ? sb(L("新的还没换上，装着的照常用", "Not switched yet. The installed one keeps working", "まだ替えていません。いまのものはそのまま使えます")) : x.kind === "sample" ? sb(L("样例，能直接用", "A sample, ready to use", "サンプル。このまま使えます")) : strip() }; },
  render(id) {
    const x = SXD(), ph = kind() === "phone", code = x.view === "code", tail = (sxi() >= 3 && !sxReal() ? bt(I(code ? "play" : "code") + (code ? L("回到试用", "Back to trying", "試用に戻る") : L("看代码", "Code", "コード")), "sxview", code ? "me" : "code", "s q") : "") + (ph ? bt(L("回到对话", "Conversation", "会話へ"), "sxpane", "0", "s q") : "");
    if (code) return hd(id, tail) + CODE();
    if (x.kind === "sample") return hd(id, tail) + SAMPLE();
    const p = x.plan || "b", st = x.g === "make" ? x.step : 5, watch = x.g === "qa" && x.view === "qa", q = watch ? QAS()[x.qi] : null, rows = HOUSE(), left = rows[2][1] - rows[2][0], more = left > limit() ? left - limit() : 1;
    const cap = sxReal() ? "" : `<div class="sxcap">${st >= 3 ? `<span class="el">${watch ? L("它在当成真的用一遍", "Using it as if it were real", "本番のつもりで使って確認中") : L("现在是样例数，装上后换成你的报名表", "Sample numbers until it's installed", "見本の数です。入れると申込表の数に変わります")}</span>` : ""}<span class="sp"></span>${x.g === "qa" ? seg(x.view, [["qa", L("看它验", "Watch", "見る")], ["me", L("自己试", "Try it", "試す")]], "sxview") : ""}${x.g === "done" && !x.redo && !x.inst ? `<button class="bt s q" data-a="sxpoint" aria-pressed="${!!x.point}">${I("pin")}${x.point ? L("点要改的那一块", "Click what to change", "直す場所をクリック") : L("指着改", "Point to change", "指して直す")}</button>` : ""}</div>`;
    const frame = `<div class="sxf ${x.point ? "sxpt" : ""}" data-fl="frame">${x.g === "make" && st === 3 ? `<span class="sxok">${L("报名表接上了", "Signups connected", "申込表につながりました")}</span>` : ""}${PLUG(p, rows, st, { wire: x.g === "make" && st === 2 && !x.held })}${watch && x.qi < 6 ? `<i class="sxcur" data-cur="${q.at}">${CURSOR}</i>` : ""}</div>`;
    const tryit = sxReal() || st < 4 ? "" : `${watch ? "" : `<div class="fx wrap" style="margin-top:18px">${bt(L(`让夜场再来 ${more} 人`, `Add ${more} to the night show`, `夜の回に ${more} 人追加`), "sxadd", more, "s")}${x.add ? bt(L("从头来", "Start over", "最初から"), "sxadd", "0", "s q") : ""}</div>`}${watch && !q.ops.length ? "" : OPLIST(watch ? q.ops : x.ops)}`;
    return `${hd(id, tail)}<div class="sc">${cap}${frame}${tryit}</div>`;
  }
};
const FILES = () => [["manifest.json", ["{", `  "name_text": "night-alert.name",`, `  "uses": ["signups.read", "notify.local"],`, `  "refresh": ["signups"]`, "}"]], ["src/index.ts", [`<span class="low">// ${L("报名表一变就看一眼", "runs when Signups changes", "申込表が変わるたびに確認")}</span>`, "export async function onSignups(shows) {", "  for (const show of shows) {", `    if (show.seats - show.taken &gt; ${limit()}) continue;`, "    if (await alreadyTold(show.id)) continue;", "    await tell(show);", "  }", "}"]], ["src/client.ts", ["export default function (host) {", "  const shows = host.view.initial;", "  host.root.append(rows(shows));", "  host.onRefresh(redraw);", "}"]], ["locales/zh.json", ["{", `  "night-alert.name": "夜场提醒",`, `  "night-alert.left": "夜场还剩 {count} 个位子"`, "}"]]];
const CODE = () => { const f = +(SXD().file ?? 1), l = FILES(); return `<div class="sc"><p class="sxs" style="margin:6px 0 10px">${L("只能看。要改就在对话里说。", "Read-only. Ask in the conversation to change it.", "閲覧のみ。変更は会話でどうぞ。")}</p><div class="sxcode"><nav aria-label="${L("文件", "Files", "ファイル")}">${l.map(([n], i) => `<button class="rw ${i === f ? "cur" : ""}" data-a="sxfile" data-v="${i}" aria-pressed="${i === f}"><span class="nm el">${n}</span></button>`).join("")}</nav><div class="df">${l[f][1].map(t => `<div>${t}</div>`).join("")}</div></div></div>`; };
const TODOS = () => [[L("把投影仪的报价发给林夏", "Send Lin Xia the projector quote", "プロジェクターの見積もりを林夏に送る"), L("周三前", "by Wednesday", "水曜まで")], [L("确认东门几点能开", "Confirm when the east gate opens", "東門の開門時刻を確認"), L("没说时间", "no date given", "期限なし")], [L("雨天的安排写进指引", "Add the rain plan to the guide", "雨天時の対応を案内に追加"), L("周五", "Friday", "金曜")]];
const SAMPLE = () => `<div class="sc"><div class="sxcap"><span class="el">${L("放了一段样例会议记录，换成你的也行", "A sample meeting is loaded. Paste your own if you like", "見本の議事録入り。自分のものに替えても可")}</span></div><div class="sxf" data-fl="frame"><div class="sxbig">${L("会上说好的 3 件事", "3 things agreed in the meeting", "会議で決まった 3 件")}</div>${TODOS().map(([t, d]) => `<div class="sxop"><span class="st no" style="width:15px;height:15px;border-radius:50%;box-shadow:inset 0 0 0 1.5px var(--edge)"></span><span class="t0">${t}</span><span class="r">${d}</span></div>`).join("")}</div><div class="fx" style="margin-top:18px">${bt(L("都记成待办", "Add them all as to-dos", "すべて ToDo に追加"), "sxsam", "", "s")}</div>${SXD().samop ? `<div class="h2" style="margin:24px 0 4px;font-size:14px">${L("正式用时会做的", "What it does in real use", "本番で行うこと")}</div>${TODOS().map(([t], i) => `<div class="sxop" data-k="s-${i}" data-in="rise">${I("todo")}<span class="t0">${L("建一条待办：", "Add a to-do: ", "ToDo を追加：")}${t}</span><span class="r">${L("这里没真建", "not added here", "ここでは未作成")}</span></div>`).join("")}` : ""}</div>`;

/* ==== 左边：对话 ==== */
const SAMS = () => [["table", L("把来信整理成一张表", "Turn letters into a table", "届いた手紙を表に整理")], ["todo", L("开完会，列出要跟进的事", "List follow-ups after a meeting", "会議のあと、やることを並べる")], ["doc", L("两版稿子并排，看改了哪里", "Compare two drafts side by side", "2 つの原稿を並べて違いを見る")]];
const HOME = () => {
  const x = SXD(), no = x.nomodel;
  return `<div class="sxhome"><h1>${L("想做个什么？", "What would you like to make?", "何を作りましょう？")}</h1>${no ? `<p class="sxeg">${L("先连一个模型，助理才能动手。", "Connect a model first so the assistant can work.", "先にモデルをつなぐと、アシスタントが作業できます。")}</p><div class="fx" style="margin:2px 0 14px">${bt(L("去连模型", "Connect a model", "モデルをつなぐ"), "toast", none(), "p")}</div>` : `<p class="sxeg">${L("在下面说一句就行。比如", "Just say it below. For example, ", "下にひとこと書くだけ。たとえば")}<button class="sxt" style="margin:0 4px" data-a="sxeg">${SAID()}</button></p>`}
    ${x.draft === false ? "" : `${gh(L("没做完的", "Unfinished", "作りかけ"))}${rw({ i: "brush", n: L("片单卡片", "Film cards", "作品カード"), a: "sxdraft", r: L("等你挑方案", "waiting for you to pick", "案の選択待ち") })}`}
    ${gh(L("从样例开始", "Start from a sample", "サンプルから始める"))}${SAMS().map(([i, t]) => rw({ i, n: t, a: "sxsample", r: "" })).join("")}<div class="fx" style="margin:2px -10px">${bt(L("全部样例", "All samples", "すべてのサンプル"), "toast", none(), "s q")}<span class="sp"></span>${bt(L("高级设置", "Advanced settings", "詳細設定"), "open", "sxset", "s q")}</div></div>`;
};
const PICKS = () => { const x = SXD(), P = PLANS(), rows = x.look === "full" ? [[42, 60], [58, 80], [120 - limit(), 120]] : [[20, 60], [40, 80], [90, 120]]; return `<div class="sx3">${Object.keys(P).map(k => `<button class="sxc" data-a="sxpick" data-v="${k}" data-k="p-${k}" data-in="arrive" aria-pressed="${x.plan === k}"><span class="sxm" data-pl="${k}"><span style="display:block">${PLUG(k, rows, 5, { mini: 1 })}</span></span><span class="tx0"><b>${P[k].t}</b><p>${P[k].d}</p><p>${P[k].use}</p></span></button>`).join("")}</div>`; };
const LOOK = () => seg(SXD().look, [["calm", L("平时", "Usually", "普段")], ["full", L("快满时", "Nearly full", "満席間近")]], "sxlook");
const STEPS = () => { const p = SXD().plan; return [L("记下每场还剩多少", "Keep what each show has left", "各回の残席を記録"), { a: L("画出首页那一小块", "Draw the block on the home page", "ホームのブロックを作る"), b: L("画出三场", "Draw the three shows", "3 回分を描く"), c: L("定好什么时候看", "Decide when to check", "確認するタイミングを決める") }[p || "b"], L("接上报名表", "Connect Signups", "申込表につなぐ"), L(`剩 ${limit()} 个时提醒`, `Alert at ${limit()} left`, `残り ${limit()} 席で通知`), L("从头到尾用一遍", "Use it end to end", "最初から最後まで使ってみる")]; };
const BUILD = () => { const x = SXD(), i = x.step; return `<div class="sxb" role="list">${STEPS().map((t, j) => { const s = j < i ? "ok" : j === i ? (x.held ? "hold" : "run") : ""; return `<div class="ln ${s || "no"}" role="listitem" style="--d:0">${mk({ s, w: 0 })}<span class="n el">${t}</span>${s === "hold" ? `<span class="r">${L("停在这里", "stopped here", "ここで停止")}</span>` : ""}</div>`; }).join("")}</div>`; };
const planLine = () => { const x = SXD(); return x.swap ? `<div data-k="swap" data-in="rise"><div class="fx" style="margin-bottom:12px"><span class="sxs">${L("换一个，前面说好的几条都留着。", "Change it. Everything agreed above stays.", "別の案に。上で決めたことはそのまま。")}</span><span class="sp"></span>${bt(L("不换了", "Keep this one", "このまま"), "sxswap", "", "s q")}</div>${PICKS()}</div>` : `<p class="sxs">${L(`照「${PLANS()[x.plan].t}」做。`, `Making “${PLANS()[x.plan].t}”. `, `「${PLANS()[x.plan].t}」で作成。`)}<button data-a="sxswap">${L("换一个", "Change", "変える")}</button></p>`; };
const INST = () => {
  const x = SXD(), own = x.sp === "me", rows = [["table", own ? L("个人空间里没有「报名表」，装不了", "Your personal space has no Signups table", "個人スペースに「申込表」がありません") : L("读「报名表」", "Reads Signups", "「申込表」を読む"), own], x.ch === "grp" ? ["send", L("往报名群发消息，每次先给你看", "Posts in the signup group, shown to you first", "申込グループに送信。毎回先に確認")] : ["bell", L("在这台电脑上发提醒", "Alerts you on this computer", "このパソコンに通知する")], ["clock", L("在后台看着报名表，一变就算", "Watches Signups in the background", "バックグラウンドで申込表を見る")]];
  return `<div class="sxin" data-k="inst" data-in="arrive" role="group" aria-label="${L("安装确认", "Install", "インストールの確認")}"><div class="low sm">${L("你在创作台做的", "Made by you in Studio", "スタジオで自作")}</div><h2>${x.again ? L(`把「${NAME()}」换成新的？`, `Replace ${NAME()} with the new one?`, `「${NAME()}」を新しいものに替えますか？`) : L("装进", "Install in ", "") + `<button class="sxt" style="margin:0 3px" data-a="sxsp" aria-expanded="${!!x.spo}">${own ? L("个人空间", "Personal", "個人スペース") : L("河岸放映会", "Riverside screening", "川辺の上映会")}</button>` + L("？", "?", "に入れますか？")}</h2>${x.spo ? `<div class="sxo" style="margin-bottom:8px">${[["river", L("河岸放映会", "Riverside screening", "川辺の上映会")], ["me", L("个人空间", "Personal", "個人スペース")]].map(([v, t]) => bt(t, "sxsp", v, "s", `aria-pressed="${x.sp === v}"`)).join("")}</div>` : ""}${rows.map(([i, t, miss]) => `<div class="r0 ${miss ? "miss" : ""}">${I(i)}<span>${t}</span></div>`).join("")}<p class="sxs" style="margin:4px 0 14px">${L("不联网，不碰这台电脑上别的文件。装上后随时能关。", "Stays offline and touches no other files. Turn it off any time.", "ネット接続なし。ほかのファイルには触れません。いつでもオフにできます。")}</p><div class="fx">${bt(x.again ? L("换上", "Replace", "替える") : L("装上", "Install", "入れる"), "sxinst", "ok", "p", own ? "disabled" : "")}${bt(L("先放着", "Not now", "あとで"), "sxinst", "no", "q")}</div></div>`;
};
const FOOT = () => {
  const x = SXD(), ok = LINES().filter(l => l.s === "ok").length, you = x.snd === "1" && x.heard !== "yes";
  if (x.redo) return `<p class="sxs">${L("只动改到的这几条。", "Only the lines you changed.", "変えたところだけ直しています。")}${x.g === "in" ? L("换上之前，装着的照常用。", " The installed one keeps working until you switch.", "替えるまで、いまのものはそのまま使えます。") : ""}</p>`;
  if (x.bad) return `<div>${L("有一条没做到，我试了两次。", "One of these isn't there yet. I tried twice.", "1 件が未達成です。2 回試しました。")}<p class="sxs">${L("装上也能用，只是同时来两个人时会多说一次。", "It works if you install it now, but may speak twice when two people sign up at once.", "このまま入れても使えますが、同時に 2 人が申し込むと二度知らせることがあります。")}</p><div class="fx wrap" style="margin-top:12px">${bt(L("换个办法再修", "Try another fix", "別の方法で直す"), "sxrefix", "", "p")}${bt(L("先装着用", "Install it anyway", "このまま入れる"), "sxinst", "ask")}</div></div>`;
  if (x.g === "in" && !x.again) return `<div data-k="in" data-in="rise">${L("装上了。左下角「插件」里有它，想改就回来接着说。", "Installed. It's under Plugins at the bottom left. Come back here to change it.", "入れました。左下の「プラグイン」にあります。直したくなったら、ここで続けてください。")}${x.asked ? "" : `<div class="fx wrap" style="margin-top:12px">${bt(L("问助理：夜场还剩几个？", "Ask the assistant: how many night seats?", "アシスタントに聞く：夜の回の残席は？"), "sxask", "", "s")}</div>`}</div>${x.asked ? `<div class="me" style="margin-top:4px">${L("夜场还剩几个？", "How many night seats are left?", "夜の回はあと何席？")}</div>${says(0, L("24 个。120 位里报了 96 位。", "24. 96 of 120 are taken.", "24 席です。120 席中 96 席が埋まっています。"), `<div class="low sm" style="grid-column:2;margin-top:2px">${L("问的是「夜场提醒」", "from Night show alert", "「夜の回のお知らせ」から")}</div>`)}` : ""}`;
  return `<div data-k="end" data-in="rise">${x.again ? L("改好了，别的没动。", "Changed. Nothing else was touched.", "変更しました。ほかはそのままです。") : you ? L(`${ok} 条做到了，还有一条要你试。`, `${ok} are done. One is yours to try.`, `${ok} 件できました。1 件はあなたの確認待ちです。`) : L("都做到了。", "Everything is there.", "すべてできました。")}<div class="fx wrap" style="margin-top:12px">${bt(x.g === "in" ? L("换上新的", "Switch to the new one", "新しいものに替える") : L("装进河岸放映会", "Install in Riverside", "川辺の上映会に入れる"), "sxinst", "ask", "p")}</div></div>`;
};
const TALK = () => (SXD().pts || []).map(p => `<div class="mh"><span class="chip">${I("pin")}<span class="el">${p.r}</span></span></div><div class="me">${esc(p.t)}</div>${p.s ? says(0, p.s === 2 ? L("只改了这一块，别的几条没动。", "Changed just that part. Nothing else was touched.", "この部分だけ変えました。ほかはそのままです。") : L("只动这一块，在改。", "Changing just that part.", "この部分だけ変えています。"), p.s === 2 ? `<div style="grid-column:2;margin-top:8px">${bt(L("改回去", "Undo", "元に戻す"), "sxunpt", "", "s")}</div>` : "") : ""}`).join("");

REG.studio = {
  meta: () => { const x = SXD(); return { t: x.g === "home" ? L("创作台", "Studio", "スタジオ") : NAME(), i: "brush", list: "made", self: 1, ...(x.g === "pick" ? { wide: 860 } : {}) }; },
  render(id) {
    const x = SXD(), ph = kind() === "phone", ex = ph && (sxBuilt() || x.kind) ? bt(L("试着用", "Try it", "試す"), "sxpane", "1", "s") : "";
    if (x.g === "home" && !x.kind) return `${hd(id)}<div class="sc">${HOME()}</div>`;
    if (x.kind === "sample") return `${hd(id, ex)}<div class="sc"><div class="th"><p class="sxs">${L("样例：", "Sample: ", "サンプル：")}${SAMS()[1][1]}</p>${says(0, L("这个是做好的，能直接用。想改哪里，说一句。", "This one is ready to use. To change something, just say it.", "これは完成品で、そのまま使えます。直したいところがあれば、ひとことどうぞ。"))}<div class="fx">${bt(L("装进河岸放映会", "Install in Riverside", "川辺の上映会に入れる"), "toast", none(), "p")}</div>${msgs("studio")}</div></div>`;
    const me = `<div class="me" data-fl="me">${esc(x.said || SAID())}</div>`, back = x.inst ? "sxback" : "";
    if (x.g === "ask") { const k = ["n", "ch"][x.q], o = TOKS()[k].o; return `${hd(id)}<div class="sc"><div class="th" style="gap:26px;padding-top:4vh">${me}${BRIEF()}<div data-k="q-${k}" data-in="rise"><div class="sxq" style="margin-top:0">${TOKS()[k].q}</div><div class="sxo">${o.filter(([v]) => v !== "20").map(([v, t], i) => bt(`<span class="k0">${i + 1}</span>${t}`, "sxans", k + "|" + v)).join("")}${bt(`<span class="k0">3</span>${L("你定", "You decide", "おまかせ")}`, "sxans", k + "|", "q")}</div></div><p class="sxs">${x.q ? L("这是最后一问。", "Last question.", "これで最後です。") : L("一共两问。", "Two questions in all.", "質問は 2 つです。")}<button data-a="sxgo">${L("不问了，直接做", "Skip and just make it", "質問なしで作る")}</button></p></div></div>`; }
    if (x.g === "pick") return `${hd(id)}<div class="sc"><div class="th">${me}${BRIEF()}<div class="fx wrap" style="margin-top:10px;gap:6px 14px"><span style="flex:1 1 300px">${L("三种做法，点一个就开始。我会选中间这个：三场一起看，才知道把人往哪场引。", "Three ways to do it. Tap one to start. I'd take the middle one: seeing all three tells you where to send people.", "作り方は 3 つ。選ぶとすぐ始めます。おすすめは真ん中。3 回を並べると、どの回に案内すべきか分かります。")}</span>${LOOK()}</div>${PICKS()}<p class="sxs">${L("都不像？在下面说说你想的样子。", "None of these? Describe what you have in mind below.", "どれも違うときは、下に思い描く形を書いてください。")}</p>${msgs("studio")}</div></div>`;
    const busy = x.g === "make" && x.held ? `<div>${L("上次关掉时停在「接上报名表」，前两步都在。", "It stopped at “Connect Signups” when Molis Work closed. The first two steps are kept.", "前回は「申込表につなぐ」の途中で終了しました。最初の 2 つは残っています。")}<div class="fx" style="margin-top:12px">${bt(L("接着做", "Go on", "続ける"), "sxgoon", "", "p")}</div></div>`
      : x.g === "make" ? `<p class="sxs">${L("可以先去忙，能用了叫你。", "Go do something else. I'll tell you when it's ready.", "ほかのことをしていて大丈夫。使えるようになったら知らせます。")}</p>`
      : x.g === "qa" && x.nobr ? `<div class="sxin" data-k="br" data-in="arrive"><h2 style="margin-top:0">${L("要一个浏览器来看页面", "A browser is needed to check the page", "ページ確認用のブラウザが必要です")}</h2><p class="sxs" style="margin-bottom:14px">${L("这台电脑上没有 Chrome 和 Edge。下载一个只用来验页面的，下回不用再下。", "This computer has neither Chrome nor Edge. Download one just for checking pages, once.", "このパソコンには Chrome も Edge もありません。ページ確認専用のものを一度だけダウンロードします。")}</p><div class="fx wrap">${bt(L("下载", "Download", "ダウンロード"), "sxbr", "get", "p")}${bt(L("不下，页面我自己看", "Skip, I'll check the page myself", "使わず自分で確認"), "sxbr", "no", "q")}</div></div>`
      : x.g === "qa" ? "" : FOOT();
    return `${hd(id, ex)}<div class="sc"><div class="th"><div class="${back}" style="display:contents">${`<div class="th ${back}">${me}${BRIEF()}${planLine()}${x.g === "make" ? BUILD() : ""}${x.extra && x.g === "make" ? `<div class="me" data-k="ex" data-in="arrive">${esc(x.extraSaid || L("提醒里写上几点开场", "Say when the show starts", "通知に開始時刻も入れて"))}</div><p class="sxs" style="margin-top:-8px;text-align:right">${L("加成了上面最后一条", "Added as the last line above", "上の最後の行に加えました")}</p>` : ""}${TALK()}</div>`}</div>${x.inst ? INST() : busy}${msgs("studio")}</div></div>`;
  }
};
LIST.made = () => ({ t: L("创作台", "Studio", "スタジオ"), add: L("做个新的", "Make a new one", "新しく作る"), g: [["", [{ v: "studio", n: L("夜场提醒", "Night show alert", "夜の回のお知らせ"), cur: cur() === "studio" && SXD().g !== "home", r: { make: st("run"), qa: st("run"), done: L("能装了", "ready", "準備完了") }[SXD().g] || "" }, { a: "sxdraft", n: L("片单卡片", "Film cards", "作品カード") }]]] });

/* ==== 高级设置：对话里不提成员，谁在做、守什么都在这里 ==== */
const WHO6 = () => [["plugin-builder", L("创作助理", "Creation assistant", "制作アシスタント"), L("和你对话，安排别人，最后交代结果", "Talks with you, hands out work and reports back", "会話し、作業を割り振り、結果を伝える")], ["designer", L("设计", "Designer", "デザイン"), L("定页面怎么摆、怎么用", "Decides how pages look and behave", "画面の構成と動きを決める")], ["frontend", L("前端", "Front end", "フロントエンド"), L("写页面和上面的字", "Writes pages and their words", "画面と文言を作る")], ["backend", L("后端", "Back end", "バックエンド"), L("写动作、数据和权限", "Writes actions, data and permissions", "動作、データ、権限を作る")], ["migration", L("迁移", "Migration", "データ移行"), L("改已装的插件时，搬旧数据", "Moves old data when an installed plugin changes", "使用中のプラグインを変えるとき旧データを移す")], ["qa", "QA", L("当成真的用一遍，不改文件", "Uses it for real and changes no files", "本番のように使って確認し、ファイルは変えない")]];
const MODELS = () => [["", L("和工作台一样", "Same as the workbench", "ワークベンチと同じ")], ["m3", "MiniMax-M4"], ["ds", "DeepSeek"]];
const STDS = () => [["dark", L("深色和浅色都看一遍", "Check both light and dark", "ライトとダークの両方を確認")], ["narrow", L("窄的地方也放得下", "Fit narrow panes", "狭い幅でも収まる")], ["words", L("界面只写你现在用的语言", "Write the interface in your current language only", "画面の言葉は現在の言語だけ")], ["core", L("主要的动作都写测试", "Test the main actions", "主な動作にテストを書く")]];
REG.sxset = {
  meta: () => ({ t: L("创作台高级设置", "Studio advanced settings", "スタジオの詳細設定"), i: "gear", list: "made", self: 1 }),
  render(id) {
    const c = (F().sxc ||= { m: {}, off: {}, o: "" });
    return `${hd(id)}<div class="sc"><h1 class="pg">${L("高级设置", "Advanced settings", "詳細設定")}</h1><p class="sub">${L("都是给助理的参考，不会拦你安装。下一次开口时生效。", "Guidance for the assistant. Nothing here blocks an install. Applies from your next message.", "アシスタントへの指針です。インストールは妨げません。次の発言から有効です。")}</p>
      <div class="h2">${L("谁来做", "Who does the work", "担当")}</div><div class="sxst">${WHO6().map(([k, n, d]) => `<div><span class="b">${n}</span><span class="low">${d}</span><button class="sxt" style="font-size:13.5px" data-a="sxmo" data-v="${k}" aria-expanded="${c.o === k}">${MODELS().find(m => m[0] === (c.m[k] || ""))[1]}</button>${c.o === k ? `<div class="sxo">${MODELS().map(([v, t]) => bt(t, "sxmo", k + "|" + v, "s", `aria-pressed="${(c.m[k] || "") === v}"`)).join("")}</div>` : ""}</div>`).join("")}</div>
      <div class="h2">${L("做的时候守什么", "What they keep to", "作るときの決まり")}</div><div class="set" style="box-shadow:none;padding:0">${STDS().map(([k, t]) => line(t, sw(!c.off[k], "sxstd", k, t))).join("")}</div><div style="margin:4px -10px">${bt(L("全部标准", "All standards", "すべての基準"), "toast", none(), "s q")}</div>
      <div class="h2">${L("你自己的规矩", "Your own rules", "自分の決まり")}</div><textarea class="tx" rows="3" style="height:auto;padding:11px 14px;line-height:1.7;resize:vertical" aria-label="${L("你自己的规矩", "Your own rules", "自分の決まり")}" placeholder="${L("比如：按钮上的字不超过四个。和上面冲突时，听这里的。", "For example: keep button labels to two words. This wins over the standards above.", "例：ボタンの文字は 6 文字まで。上の基準より優先されます。")}"></textarea><div class="fx" style="margin-top:14px">${bt(L("都恢复成默认", "Restore defaults", "すべて初期設定に戻す"), "sxdef", "", "s")}</div></div>`;
  }
};
A.sxmo = v => { const c = F().sxc, [k, m] = v.split("|"); if (m === undefined) c.o = c.o === k ? "" : k; else { c.m[k] = m; c.o = ""; } sxPaint(); };
A.sxstd = k => { const c = F().sxc; c.off[k] = !c.off[k]; draw(); };
A.sxdef = () => { const old = F().sxc; F().sxc = { m: {}, off: {}, o: "" }; draw(); toast(L("恢复成默认了", "Defaults restored", "初期設定に戻しました"), () => { F().sxc = old; draw(); }); };

/* ==== 动 ==== */
/* 重画前记下位置和数，重画后只让变了的动：新来的进场，留下的移过去，数和条接着上次的走 */
let sxT = [];
const sxHalt = () => { sxT.forEach(clearTimeout); sxT = []; }, sxHere = () => S.p.some(p => ["studio", "try", "sxset"].includes(p.cur));
const sxLater = (ms, f) => sxT.push(setTimeout(() => { if (S.bat !== null && TOPICS()[S.bat]?.n !== "114-2") return sxHalt(); f(); }, ms));
function sxPaint(from = {}) {
  if (!sxHere()) return; const M = $("#main"), at = q => new Map($$(q, M).map(e => [e.dataset.fl, e.getBoundingClientRect()])), was = at("[data-fl]"), keys = new Set($$("[data-k]", M).map(e => e.dataset.k)), nums = new Map($$(".sxf [data-n]", M).map(e => [e.dataset.n, +e.textContent])), wid = new Map($$(".sxf [data-w]", M).map(e => [e.dataset.w, e.style.width])), tick = $(".sxf [data-tick]", M)?.style.left, a = document.activeElement, foc = a && M.contains(a) && a.dataset.a ? [a.dataset.a, a.dataset.v] : null, had = $(".sxcur", M)?.style.transform;
  Object.entries(from).forEach(([k, r]) => was.set(k, r)); draw();
  if (foc) $$(`#main [data-a="${foc[0]}"]`).find(e => e.dataset.v === foc[1])?.focus({ preventScroll: true });
  sxAim(had); if (still()) return; const E = "cubic-bezier(.2,.8,.2,1)"; let n = 0;
  $$("[data-k]", M).forEach(e => { if (keys.has(e.dataset.k) || e.closest("[data-k].sx-arrive")) return; e.classList.add("sx-" + (e.dataset.in || "rise")); if (e.dataset.in === "arrive") e.style.animationDelay = Math.min(n++, 5) * 70 + "ms"; });
  $$("[data-fl]", M).forEach(e => { const o = was.get(e.dataset.fl), r = e.getBoundingClientRect(); if (!o || !r.width || e.classList.contains("sx-arrive")) return; const dx = o.left - r.left, dy = o.top - r.top; if (Math.abs(dx) + Math.abs(dy) < 2) return; e.animate([{ transform: e.dataset.fl === "frame" ? `translate(${dx}px,${dy}px) scale(${o.width / r.width},${o.height / r.height})` : `translate(${dx}px,${dy}px)`, opacity: e.dataset.fl === "frame" ? .5 : 1 }, { transform: "none", opacity: 1 }], { duration: e.dataset.fl === "frame" ? 520 : 380, easing: E }); });
  $$(".sxf [data-w]", M).forEach(e => { const o = wid.get(e.dataset.w); if (o !== undefined && o !== e.style.width) e.animate([{ width: o }, { width: e.style.width }], { duration: 620, easing: E }); });
  const t2 = $(".sxf [data-tick]", M); if (t2 && tick && tick !== t2.style.left) t2.animate([{ left: tick }, { left: t2.style.left }], { duration: 520, easing: E });
  $$(".sxf [data-n]", M).forEach(e => { const o = nums.get(e.dataset.n) ?? 0, v = +e.textContent; if (o === v) return; const t0 = performance.now(), go = t => { const p = Math.min(1, (t - t0) / 600); e.textContent = Math.round(o + (v - o) * (1 - (1 - p) ** 3)); if (p < 1 && e.isConnected) requestAnimationFrame(go); }; go(t0); });
}
/* 验收时的指针：指到正在用的那一处，再按一下 */
function sxAim(from) {
  const c = $("#main .sxcur"); if (!c) return; const f = c.closest(".sxf").getBoundingClientRect(), g = c.dataset.cur ? $(`#main .sxf [data-s="${c.dataset.cur}"] .sxtr`) || $("#main .sxf [data-r=rows]") : null, r = g?.getBoundingClientRect(), to = r ? `translate(${r.left - f.left + r.width * .62}px,${r.top - f.top + r.height * .5}px)` : from || `translate(${f.width * .7}px,${f.height * .74}px)`; c.style.transform = to;
  if (from && from !== to && !still()) c.animate([{ transform: from }, { transform: to }], { duration: 420, easing: "cubic-bezier(.4,0,.2,1)" }); if (r && from !== undefined) c.classList.add("hit");
}
{ const d0 = draw; draw = function () { d0(); sxAim(); const c = SXD().inst && $("#main [data-k=inst]"); if (c) { const b = c.closest(".sc"); b.scrollTop = b.scrollHeight; } }; }

/* ==== 走 ==== */
const wideSplit = () => { const x = S.p.findIndex(p => p.tabs.includes("studio")); if (S.p.some(p => p.tabs.includes("try"))) return; S.p = S.p.map(p => ({ ...p })); S.dir = "h"; S.ratio = .46; S.p = [S.p[Math.max(0, x)], { tabs: ["try"], cur: "try" }]; S.p[0].cur = "studio"; S.fp = 0; S.last = "studio"; };
const sxBuild = () => { const x = SXD(); x.held = 0; const step = () => { x.step++; if (x.step >= 4) { sxPaint(); sxLater(1500, sxQa); } else { sxPaint(); sxLater(1900, step); } }; sxLater(1700, step); };
const sxQa = () => { const x = SXD(); Object.assign(x, { g: "qa", qi: 0, view: "qa", step: 5 }); sxPaint(); sxRunQa(); };
const sxRunQa = () => { const x = SXD(); const go = () => { if (x.qi < 6) { x.qi++; sxPaint(); sxLater(x.qi === 2 ? 1700 : x.qi === 3 ? 2100 : 1600, go); } else { Object.assign(x, { g: "done", view: x.view === "code" ? "code" : "me", ev: "" }); sxHere() ? sxPaint() : toast(L("「夜场提醒」能用了", "Night show alert is ready to try", "「夜の回のお知らせ」を試せます"), () => open("studio"), L("去看看", "Open", "開く")); } }; sxLater(1500, go); };
const sxPick = (k, r) => { const x = SXD(); x.plan = k; Object.assign(x, { g: "make", step: 0, tok: "", swap: 0, add: 0, ops: [], ev: "", view: "me", qi: 0, pts: [], bad: 0 }); wideSplit(); sxPaint(r ? { frame: r } : {}); sxHalt(); sxBuild(); };
A.sxeg = () => { type(SAID()); };
A.sxans = (v, el) => { const x = SXD(), [k, o] = v.split("|"), r = el?.getBoundingClientRect(); x[k] = o || TOKS()[k].o[0][0]; x.mine[k] = !!o; if (x.q) x.g = "pick"; else x.q = 1; sxPaint(); const t = $(`#main [data-tk="${k}"]`), b = t?.getBoundingClientRect(); if (r && b && !still()) t.animate([{ display: "inline-block", transform: `translate(${r.left - b.left}px,${r.top - b.top}px)`, opacity: .4 }, { display: "inline-block", transform: "none", opacity: 1 }], { duration: 420, easing: "cubic-bezier(.2,.8,.2,1)" }); };
A.sxgo = () => { Object.assign(SXD(), { n: SXD().n || "10", ch: "pc" }); sxPick("b"); };
A.sxlook = v => { SXD().look = v; sxPaint(); };
A.sxpick = (k, el) => sxPick(k, $("[data-pl]", el)?.getBoundingClientRect());
A.sxswap = () => { const x = SXD(); if (kind() === "phone") S.fp = 0; x.swap = x.swap ? 0 : 1; x.tok = ""; sxPaint(); };
A.sxtok = k => { const x = SXD(); x.tok = x.tok === k ? "" : k; sxPaint(); };
A.sxset = v => {
  const x = SXD(), [k, o] = v.split("|"), old = x[k]; x.tok = ""; x.mine[k] = 1; if (o === old) return sxPaint(); x[k] = o; if (!["done", "in"].includes(x.g)) return sxPaint();
  sxHalt(); x.redo = { hit: TOKS()[k].hit, t: 0 }; Object.assign(x, { add: 0, ops: [], ev: "", inst: 0 }); if (k === "snd") x.heard = ""; sxPaint(); sxLater(1500, () => { x.redo.t = 1; sxPaint(); sxLater(1500, () => { const g = { ...(x.again || {}) }; x.redo.hit.forEach((h, i) => { if (g[h] !== 1) g[h] = i ? 2 : 1; }); x.again = g; x.redo = null; sxPaint(); }); });
};
A.sxev = v => { const x = SXD(); x.ev = x.ev === v || (!x.ev && v === "c" && x.g === "done" && x.heard !== "yes") ? "-" : v; sxPaint(); };
A.sxview = v => { SXD().view = v; sxPaint(); };
A.sxfile = v => { SXD().file = v; draw(); };
A.sxpane = v => { S.fp = +v; S.last = "studio"; draw(); };
A.sxadd = v => { const x = SXD(); if (v === "0") { x.add = 0; x.ops = []; } else { const b = 30 - x.add; x.add = Math.min(30, x.add + +v); const l = 30 - x.add; if (b > limit() && l <= limit()) x.ops = ["say"]; else if (l < limit() && x.ops.length < 4) x.ops = [...x.ops, x.once === "1" ? "skip" : "say"]; } sxPaint(); };
A.sxsam = () => { SXD().samop = 1; sxPaint(); };
A.sxhear = v => { const x = SXD(); x.heard = v; x.ev = ""; sxPaint(); if (v !== "ask") return; $(".ntc.sxntc")?.remove(); $(".app").insertAdjacentHTML("beforeend", `<div class="ntc menu sxntc" role="status" style="z-index:70"><div class="fx" style="align-items:flex-start;gap:11px">${I("bell")}<div><b class="b">${L("夜场提醒", "Night show alert", "夜の回のお知らせ")}</b><div class="sm">${L("试一下：夜场只剩 10 个位子", "Test: 10 night seats left", "テスト：夜の回は残り 10 席")}</div></div></div></div>`); const e = $(".sxntc"); if (!still()) e.animate([{ opacity: 0, transform: "translateX(24px)" }, { opacity: 1, transform: "none" }], { duration: 300, easing: "cubic-bezier(.2,.8,.2,1)" }); setTimeout(() => e.remove(), 5200); };
A.sxsp = v => { const x = SXD(); if (v) { x.sp = v; x.spo = 0; } else x.spo = !x.spo; sxPaint(); };
A.sxinst = v => { const x = SXD(); if (v === "ask") { x.inst = 1; x.ev = "-"; x.tok = ""; x.point = 0; if (kind() === "phone") S.fp = 0; return sxPaint(); } x.inst = 0; x.ev = x.heard === "yes" ? "" : "-"; if (v === "no") return sxPaint(); const n = x.again; Object.assign(x, { g: "in", again: 0, real: 1, view: "me", add: 0, ops: [], pts: [] }); sxPaint(); land($$(".ring")[2]); if (n) toast(L("换上了", "Switched", "替えました")); };
A.sxask = () => { SXD().asked = 1; sxPaint(); };
A.sxrefix = () => { const x = SXD(); Object.assign(x, { bad: 0, redo: { hit: ["b"], t: 0 }, ev: "" }); sxPaint(); sxLater(1800, () => { x.redo.t = 1; sxPaint(); sxLater(1500, () => { x.redo = null; sxPaint(); }); }); };
A.sxgoon = () => { sxPaint(); SXD().held = 0; sxPaint(); sxBuild(); };
A.sxbr = v => { const x = SXD(); x.nobr = 0; if (v === "get") toast(L("在下载，好了接着验", "Downloading. Checking goes on after that", "ダウンロード中。終わりしだい確認を続けます")); sxPaint(); sxRunQa(); };
A.sxdraft = () => { sxHalt(); F().sx = sxNew({ g: "pick", n: "10", ch: "pc" }); toast(L("原型里只演「夜场提醒」这一份", "Only Night show alert is played in this prototype", "原型では「夜の回のお知らせ」だけを再現")); cur() === "studio" ? draw() : open("studio"); };
A.sxsample = () => { sxHalt(); F().sx = sxNew({ kind: "sample" }); wideSplit(); draw(); };
A.sxpoint = () => { const x = SXD(); x.point = x.point ? 0 : 1; draw(); if (x.point) $$("#main .sxf [data-r]").forEach(e => { e.tabIndex = 0; e.setAttribute("role", "button"); }); };
A.sxunpt = () => { SXD().pts = []; SXD().bold = 0; sxPaint(); toast(L("改回去了", "Changed back", "元に戻しました")); };
document.addEventListener("click", e => { const r = e.target.closest?.(".sxpt [data-r]"); if (!r) return; const x = SXD(), n = r.dataset.r === "head" ? L("最上面那句", "the headline", "一番上の見出し") : L("三场这一块", "the three shows", "3 回の部分"); x.point = 0; S.att = [{ n, i: "pin" }]; x.aim = n; draw(); transfer(r.getBoundingClientRect(), "cap", { n, i: "pin" }); $("#say").focus(); }, true);
document.addEventListener("keydown", e => { if (e.isComposing || /TEXTAREA|INPUT/.test(e.target.tagName) || e.metaKey || e.ctrlKey || S.pop || cur() !== "studio") return; const x = SXD(); if (x.g === "ask" && /^[1-3]$/.test(e.key)) { e.preventDefault(); $$("#main .sxo .bt")[+e.key - 1]?.click(); } });
/* 在创作台里说话：第一句就开工，搭的时候补一句会多一条，指着某一块说就只动那一块 */
{ const s0 = send; send = function (text) {
  const x = SXD(), v = (text ?? $("#say").value).trim(); if (!v || cur() !== "studio" && cur() !== "try" || S.tag !== null || S.conv || x.kind || x.real && !x.aim) return s0(text);
  const clear = () => { $("#say").value = ""; Object.assign(S, { att: [], grown: false, pop: null }); }, from = $("#cap").getBoundingClientRect();
  if (x.g === "home") { if (x.nomodel) return toast(L("先连一个模型，你写的还在", "Connect a model first. Your words are kept", "先にモデルをつないでください。入力は残っています")); clear(); F().sx = sxNew({ g: "ask", said: v }); return sxPaint({ me: from }); }
  if (x.g === "make" && !x.extra) { clear(); x.extra = 1; x.extraSaid = v; return sxPaint(); }
  if (x.aim && x.g === "done") { const p = { r: x.aim, t: v, s: 1 }; x.aim = ""; x.pts = [p]; clear(); sxPaint(); sxLater(1900, () => { p.s = 2; if (p.r === L("最上面那句", "the headline", "一番上の見出し")) x.bold = 1; sxPaint(); }); return; }
  return s0(text);
}; }

/* ==== 屏 ==== */
const SXB = { n: "10", ch: "pc", plan: "b" };
const sxAt = (o, more = {}) => { sxHalt(); F().sx = sxNew(o); S.msgs.studio = []; const t = WS()["p:river"].tabs, two = o.kind || SXG.indexOf(o.g) >= 2; two ? at([[[t[0], "studio"], "studio"], [["try"], "try"]], { ratio: .46, f: more.right && kind() === "phone" ? 1 : 0 }) : one("studio"); };
batch("114-2", () => ({ n: L("创作台", "Studio", "スタジオ"), s: [
  ["studio", L("开始", "Start", "はじめ"), L("说一句就开工，也能从样例开始", "One sentence starts it, or a sample", "ひとことで開始。サンプルからも"), () => sxAt({ g: "home" })],
  ["studio-ask", L("问清楚", "Questions", "質問"), L("你的话变成一句能填的话，最多两问，也能不答", "Your words become a sentence with blanks. Two questions at most, or skip", "ひとことが空欄つきの文に。質問は 2 つまで、飛ばしてもよい"), () => sxAt({ g: "ask" })],
  ["studio-pick", L("挑方案", "Pick a plan", "案を選ぶ"), L("三种用法不同的做法，用同一份样例数画出来，点一个就开工", "Three different ways to use it, drawn with the same sample numbers. Tap to start", "使い方の違う 3 案を同じ見本データで表示。選ぶと開始"), () => sxAt({ g: "pick", n: "10", ch: "pc" })],
  ["studio-full", L("快满时", "Nearly full", "満席間近"), L("要紧的那一刻各长什么样，切一下就看见", "See how each looks at the moment that matters", "肝心な瞬間の見え方を切り替えて比較"), () => sxAt({ g: "pick", n: "10", ch: "pc", look: "full" })],
  ["studio-make", L("搭起来", "Build", "作る"), L("挑的那张长成右边这页，一块块落下来；从这里会自己往下走", "The card you picked grows into the page, piece by piece. It plays on from here", "選んだ案が右のページに育つ。ここから自動で進む"), () => { sxAt({ ...SXB, g: "make", step: 2 }); sxBuild(); }],
  ["studio-add", L("补一句", "Add a line", "ひとこと追加"), L("搭的时候补一句，会多一条要做到的", "Say one more thing while it builds and a line is added", "作成中のひとことが、やることに加わる"), () => sxAt({ ...SXB, g: "make", step: 3, extra: 1 })],
  ["studio-watch", L("看它验", "Watch it check", "確認を見る"), L("它当着你的面用一遍，做到一条勾一条；从这里会自己往下走", "It uses the plugin in front of you and ticks each line. It plays on from here", "目の前で使い、できた行に印がつく。ここから自動で進む"), () => { sxAt({ ...SXB, g: "qa", qi: 0, view: "qa" }); sxRunQa(); }],
  ["studio-fix", L("发现不对", "Finds a fault", "不具合を発見"), L("哪条没做到就停在哪条，改完再验", "It stops at the line that fails, fixes it and checks again", "できていない行で止まり、直してまた確認"), () => sxAt({ ...SXB, g: "qa", qi: 2, view: "qa" })],
  ["studio-qa", L("验好了", "Checked", "確認済み"), L("行的、修过的、要你试的，都写在原来那几条上", "What works, what was fixed and what is yours to try, on the same lines", "できたこと、直したこと、あなたの確認待ちを同じ行に表示"), () => sxAt({ ...SXB, g: "done" })],
  ["studio-hear", L("要你试的", "Yours to try", "あなたの確認"), L("它验不了的说清为什么，点一下当场试", "It says why it can't check this, and you try it on the spot", "確認できない理由を示し、その場で試せる"), () => { sxAt({ ...SXB, g: "done" }); }, () => A.sxhear("ask")],
  ["studio-try", L("自己试", "Try it yourself", "自分で試す"), L("点一下就动，正式用时会做的列在下面，不真做", "It responds, and lists what it would really do", "操作でき、本番で行うことが下に並ぶ"), () => sxAt({ ...SXB, g: "done", add: 21, ops: ["say", "skip"] }, { right: 1 })],
  ["studio-point", L("指着改", "Point to change", "指して直す"), L("点中一块再说，只动那一块，别的没动也写明", "Point at a part and say it. Only that part changes, and it says so", "場所を指して伝えると、そこだけが変わる"), () => sxAt({ ...SXB, g: "done", heard: "yes", bold: 1, pts: [{ r: L("最上面那句", "the headline", "一番上の見出し"), t: L("字再大一点", "Make this bigger", "もう少し大きく"), s: 2 }] })],
  ["studio-code", L("看代码", "Code", "コード"), L("默认不露出来，想看就在同一处翻过来", "Hidden by default. Flip to it in the same place", "普段は非表示。同じ場所で切り替え"), () => sxAt({ ...SXB, g: "done", view: "code" }, { right: 1 })],
  ["studio-install", L("装上前", "Before installing", "入れる前"), L("就在原处确认，前面的退后一步", "Confirm in place while the rest steps back", "その場で確認。ほかは一歩下がる"), () => sxAt({ ...SXB, g: "done", heard: "yes", inst: 1, ev: "-" })],
  ["studio-in", L("装上了", "Installed", "導入後"), L("还是那一页，样例数换成你的真数", "The same page, now with your real numbers", "同じページが本物の数に変わる"), () => sxAt({ ...SXB, g: "in", heard: "yes", real: 1, asked: 1 })],
  ["studio-edit", L("装完再改", "Change it later", "あとから変更"), L("点句子里的词就能改，只重做受影响的，装着的照常用", "Tap a word to change it. Only what it affects is redone, and the installed one keeps working", "文中の語を変えると、関係する行だけ作り直す"), () => sxAt({ ...SXB, n: "20", g: "in", heard: "yes", real: 1, again: { a: 1, b: 2 } })],
  ["studio-c", L("没有页面的", "Without a page", "ページなし"), L("不要页面的插件，右边画它什么时候做什么", "For a plugin with no page, the right side shows what it does and when", "ページのないものは、いつ何をするかを表示"), () => sxAt({ ...SXB, plan: "c", g: "done", heard: "yes", add: 20, ops: ["say"] })],
  ["studio-bad", L("有一条没做到", "One line short", "1 件未達成"), L("试过什么、差在哪都说清，照样能装", "Says what was tried and what's missing. You can still install", "試したことと不足を明示。それでも入れられる"), () => sxAt({ ...SXB, g: "done", heard: "yes", bad: 1, ev: "b" })],
  ["studio-resume", L("关掉又打开", "After closing", "再開"), L("回到停下的地方，你点了才接着做", "Back where it stopped. It goes on only when you say so", "止まった場所に戻り、押すと続きから"), () => sxAt({ ...SXB, g: "make", step: 2, held: 1 })],
  ["studio-browser", L("缺浏览器", "No browser", "ブラウザなし"), L("要下载先问一次，不下也能往下走", "Asks once before downloading. You can go on without it", "ダウンロード前に一度確認。なくても進める"), () => sxAt({ ...SXB, g: "qa", qi: 0, nobr: 1, view: "me" })],
  ["studio-sample", L("从样例开始", "From a sample", "サンプルから"), L("样例是做好的，先用再改", "Samples are finished. Use first, change later", "サンプルは完成品。使ってから直す"), () => sxAt({ kind: "sample" })],
  ["studio-nomodel", L("没连模型", "No model yet", "モデル未接続"), L("说清缺什么，样例照样能用", "Says what is missing. Samples still work", "足りないものを示す。サンプルは使える"), () => sxAt({ g: "home", nomodel: 1, draft: false })],
  ["studio-set", L("高级设置", "Advanced", "詳細設定"), L("谁来做、用什么模型、守什么，都在一页里", "Who does it, with which model and to what standards, on one page", "担当、モデル、基準を 1 ページに"), () => { sxAt({ g: "home" }); one("sxset"); }]
].map(([a, b, c, run, after]) => { run.after = after; return [a, b, c, after ? () => { run(); setTimeout(after, 60); } : run]; }) }));
})();
