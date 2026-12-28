/* 项目入口：打开 Molis Work 先到的那一页，也是「全部项目」去的那一页。用工作台同一个外壳，进项目时外壳不动，只换中间。
   底只有一片单色。电影感在字上：像片尾字幕，左边小字是上次打开的时候，右边是名字，两列隔着一道空；
   选中的那个对上焦、字距慢慢放开，别的按远近淡下去。右边固定一条事项流：停在哪个项目，就是那个项目里的事，和「事项」页是同一条线，
   只看不办，点了直接到那一处。流是项目开着时存下的，看名单不用打开项目，所以没有「读取中」。全部是模拟数据。 */
const LB = { first: ["me"], fresh: ["river", "me", "boat"], six: ["river", "me", "boat", "winter", "web", "last"] };
/* 一条流：past 刚办完的；now 眼前这件 [去处, 名字, 为什么先做它]；next 排在后面、也等你的 [去处, 名字, 什么时候]；run 别人在办的；later 到点才来找你的 */
const LBP = () => ({
  river: { m: "p:river", t: L("河岸放映会", "Riverside screening", "川辺の上映会"), at: L("昨天 22:14", "yesterday, 22:14", "昨日 22:14"), fl: {
    past: [L("昨天 16:05", "Yesterday 16:05", "昨日 16:05"), L("开发者排好了两个场次", "The developer laid out two sessions", "開発者が二つの回を用意")],
    now: ["doc:guide", L("确认入场指引", "Confirm the entry guide", "入場案内を確認"), L("时间和入口改了，志愿者在等这一版", "New time and gate, and the volunteers are waiting for it", "時間と入口が変わり、ボランティアが待っています")],
    next: [["code:signup", L("给报名页加场次选择", "Add sessions to the signup page", "申込ページに回の選択を追加"), L("等你一天", "Waiting a day", "1 日待ち")]],
    run: [L("场地方在回：露台能用到几点", "The venue is replying about the terrace", "会場がテラスの時間を確認中")],
    later: [["lines", L("放映后收反馈", "Collect feedback after the show", "上映後に感想を集める"), L("周日", "Sun", "日")]] } },
  me: { m: "p:me", i: "me", t: L("个人空间", "Personal", "個人スペース"), at: L("前天", "2 days ago", "一昨日"), fl: { later: [["lines", L("给妈妈回电话", "Call Mum back", "母に折り返し電話"), L("周日", "Sun", "日")], ["lines", L("续借两本书", "Renew two library books", "本を 2 冊延長"), L("下周二", "Next Tue", "来週火曜")]] } },
  boat: { m: "p:boat", t: L("纸船工作室", "Paper Boat Studio", "紙舟スタジオ"), at: L("3 天前", "3 days ago", "3 日前"), fl: {
    past: [L("周一 11:30", "Mon 11:30", "月 11:30"), L("节目单第一版校完", "First proof of the programme done", "番組表の初校が完了")], run: [L("节目单在校第二版", "Second proof of the programme", "番組表は 2 回目の校正中")], later: [["lines", L("送去印厂", "Send to the printer", "印刷所へ入稿"), L("周五", "Fri", "金")]] } },
  winter: { m: "p:boat", t: L("冬季片单", "Winter films", "冬の上映リスト"), at: L("12 月 16 日", "Dec 16", "12 月 16 日"), fl: {
    now: ["lines", L("定最后两部片子", "Pick the last two films", "最後の 2 本を決める"), L("候选还剩 5 部，周五前要报给场地", "Five left to choose from. The venue needs them by Friday", "候補は残り 5 本。金曜までに会場へ")] } },
  web: { m: "p:boat", t: "signup-web", at: L("12 月 11 日", "Dec 11", "12 月 11 日"), fl: { run: [L("在跑用例，12 / 14", "Running tests, 12 of 14", "テスト実行中、12 / 14")] } },
  last: { m: "p:boat", t: L("去年的放映", "Last year's screening", "昨年の上映会"), at: L("11 月 2 日", "Nov 2", "11 月 2 日"), fl: { past: [L("11 月 2 日", "Nov 2", "11 月 2 日"), L("场地尾款付清", "Venue balance paid", "会場の残金を支払い済み")] } }
});
const lbyou = x => x.fl ? (x.fl.now ? 1 : 0) + (x.fl.next || []).length : 0;
const LBMORE = () => [L("志愿者手册", "Volunteer handbook", "ボランティア手引き"), L("场地合作", "Venue partners", "会場との連携"), L("放映设备清单", "Projection kit", "上映機材リスト"), L("映后谈记录", "Q&A notes", "トークの記録"), L("海报和周边", "Posters and prints", "ポスターとグッズ"), L("赞助与报销", "Sponsors and expenses", "協賛と精算"), L("河岸放映会的五年回顾，给合作方看的那一版", "Five years of riverside screenings, the partners' edition", "川辺の上映会 5 年の振り返り、協力者向けの版"), L("片库整理", "Film library", "作品ライブラリ")];
/* 眼前有哪些项目：按上次打开排；个人空间位置固定，排在上次那个的后面 */
function LBL() {
  const all = LBP(), k = F().lbs || "", ids = LB[k === "first" ? "first" : k === "fresh" ? "fresh" : "six"], out = ids.map(id => ({ id, ...all[id] }));
  if (k === "fresh") Object.assign(out[0], { at: L("刚建好", "just created", "作成したばかり"), fl: null, fresh: 1 });
  if (k === "many") LBMORE().forEach((t, i) => out.push({ id: "x" + i, m: "p:boat", t, at: L(`${10 - i} 月 ${3 * i + 2} 日`, `${["Oct", "Sep", "Aug", "Jul", "Jun", "May", "Apr", "Mar"][i]} ${3 * i + 2}`, `${10 - i} 月 ${3 * i + 2} 日`), fl: null }));
  if (F().lbtold) { const x = out.find(y => y.id === F().lbtold.id); if (x) { x.fresh = 0; x.fl = { ...x.fl, run: [esc(F().lbtold.t), ...(x.fl?.run || [])], told: 1 }; } }
  return k === "list" ? out.filter(x => x.id === "me") : out;
}
const lbOn = () => cur() === "lobby", lbTo = () => { const l = LBL(); return l.find(x => x.id === F().lbto) || l[0]; };
/* 一个项目都没有时，「新建项目」就是名单上的第一个名字 */
const LBNEW = () => ({ id: "new", act: "newproj", t: L("新建项目", "New project", "新規プロジェクト"), at: L("从这里开始", "Start here", "ここから"), say: L("一件事建一个项目，文稿、对话和代码都放在一起。", "One project for one piece of work: documents, conversations and code together.", "ひとつの仕事にひとつのプロジェクト。文書も会話もコードもまとめて。") });
const lbShown = () => F().lbs === "first" ? [LBNEW(), { ...LBP().me, at: L("只有你能看到", "Only you", "自分だけ"), fl: null, say: L("不属于哪个项目的，先放这里。", "For anything that belongs to no project yet.", "どのプロジェクトにも属さないものはここへ。") }].map((x, i) => ({ id: i ? "me" : "new", ...x })) : LBL();
/* lbto：输入框那句话归谁，只由本人在框上换；lbat：指到哪个 */
const lbAtp = () => { const l = lbShown(); return l.find(x => x.id === F().lbat) || l[0]; };
/* 右边那条流。位置固定：刚办完的永远在第一行、眼前这件永远从第二行开始，换项目时眼睛不用重新找。空着的一段就不画，不写「还没有」 */
const lbj = (c, node, body) => `<div class="j ${c}"><i>${node}</i><div>${body}</div></div>`;
const lbsay = x => F().lbs === "list" ? `${L("项目列表没读到。项目都还在这台电脑上，个人空间照常能用。", "Couldn't read the project list. Your projects are still on this computer, and Personal works as usual.", "プロジェクト一覧を読めませんでした。プロジェクトは残っています。個人スペースは使えます。")}<button class="lk" data-a="lbretry">${L("再读一次", "Try again", "再読み込み")}</button>` : x.say || (x.fresh ? L("还是空的。在下面说一句想先做什么，或者进去自己摆。", "Nothing here yet. Say what to do first below, or open it and set it up yourself.", "まだ空です。最初にやりたいことを下に書くか、開いて自分で始めましょう。") : L("它的事项还没存过，打开一次就有。", "Its matters aren't saved yet. Open it once and they show here.", "事項はまだ保存されていません。一度開くと表示されます。"));
function lbflow(x) {
  const f = x.fl, to = (v, b, c = "") => `<button class="jx ${c}" data-a="lbgo" data-v="${x.id}|${v}">${b}</button>`;
  if (F().lbs === "list" || !f) return `<p class="lbs">${lbsay(x)}</p>`;
  const { past, now, next = [], run = [], later = [], told } = f, clear = !now && !told;
  return (past ? lbj("jok old", I("check"), `<time>${past[0]}</time><span class="el">${past[1]}</span>`) : `<div class="j lb0" aria-hidden="true"></div>`)
    + (told ? lbj("jnow going", st("run"), `<div class="jk"><b>${L("助理在办", "The assistant is on it", "アシスタントが対応中")}</b></div><p class="jq">${run[0]}</p>`) : "")
    + (now ? lbj(told ? "jnext" : "jnow", "", told ? to(now[0], `<span>${now[1]}</span>`) : `<button class="lbn" data-a="lbgo" data-v="${x.id}|${now[0]}"><span class="jk"><b>${L("先做这件", "Do this first", "まずこれ")}</b></span><span class="jq">${now[1]}</span><span class="jr">${now[2]}</span><span class="org jo">${I(meta(now[0]).i)}<b>${meta(now[0]).t}</b>${I("chev")}</span></button>`) : "")
    + (clear ? lbj("jnow clear", I("check"), `<p class="jq">${run.length || later.length ? L("现在没你的事", "Nothing needs you right now", "いま必要な用事はありません") : L("都办完了", "All done", "すべて完了")}</p>`) : "")
    + next.map(([v, n, w]) => lbj("jnext", "", to(v, `<span>${n}</span><small>${w}</small>`))).join("")
    + run.slice(told ? 1 : 0).map(n => lbj("jthen", st("run"), to("lines", `<span>${n}</span>`))).join("")
    + later.slice(0, 2).map(([v, n, w]) => lbj("jthen", "", to(v, `<span>${n}</span><small>${w}</small>`))).join("");
}
/* 名字一个字一格，选中时字距慢慢放开；太长会折行的不拆 */
const lblong = t => [...t].reduce((n, c) => n + (c.charCodeAt(0) > 0x2e7f ? 2 : 1), 0) > 24;
const lbch = t => { if (lblong(t)) return esc(t); let i = 0; return t.split(" ").map(w => { const s = `<span class="wd">${[...w].map(y => `<i class="ch" style="--i:${i++}">${esc(y)}</i>`).join("")}</span>`; i++; return s; }).join(" "); };
const lbfar = l => { const at = l.findIndex(x => x.id === lbAtp().id); return i => Math.min(3, Math.abs(i - at)); };
function LBB() {
  const l = lbShown(), at = lbAtp(), far = lbfar(l), n = x => L(`${lbyou(x)} 件等你`, `${lbyou(x)} for you`, `確認待ち ${lbyou(x)}件`);
  return `<div class="sc lb"><nav class="lbx ${l.length > 8 ? "lots" : ""}" aria-label="${L("项目", "Projects", "プロジェクト")}">${l.map((x, i) => `<button class="lbi ${x.id === at.id ? "cur" : ""}" style="--d:${far(i)}" data-d="${far(i)}" data-a="${x.act || "lbgo"}" data-v="${x.act ? "" : x.id}" data-id="${x.id}" ${x.id === at.id ? 'aria-current="true"' : ""} aria-label="${esc(x.t)}${L("，", ", ", "、")}${x.at}${lbyou(x) ? L("，", ", ", "、") + n(x) : ""}"><span class="w num">${x.at}</span><span class="nm"><span class="tx0">${lbch(x.t)}</span><span class="tl" style="--i:${lblong(x.t) ? 0 : [...x.t].length}">${lbyou(x) ? `<span class="c">${lbyou(x)}</span>` : x.fl?.run ? st("run") : ""}<kbd class="kb">↵</kbd></span></span></button>`).join("")}</nav><section class="lbf mlrail" id="lbf" aria-label="${L("事项", "Matters", "事項")}" ${F().lbs === "list" ? 'role="alert"' : ""}>${lbflow(at)}</section></div>`;
}
REG.lobby = { meta: () => ({ t: L("全部项目", "All projects", "すべてのプロジェクト"), i: "logo", plain: 1, list: "lobby", wide: 960 }), render: LBB };
LIST.lobby = () => ({ t: "", g: [] });

/* ---- 外壳：顶上换成名字、找、新建；左下只留你；右下留不属于哪个项目的几格 ---- */
const LBTOP = () => `<span class="lbo">${I("logo")}<b>Molis Work</b></span><span class="sp"></span><button class="bt q lbfd" data-a="lbfind" aria-keyshortcuts="Meta+K" aria-label="${L("找", "Find", "検索")}">${I("search")}<span class="hidn">${L("找", "Find", "検索")}</span><kbd class="kb hidn">⌘K</kbd></button>${F().lbs === "first" ? "" : `<button class="bt" data-a="newproj" aria-label="${L("新建项目", "New project", "新規プロジェクト")}">${I("plus")}<span class="hidn">${L("新建项目", "New project", "新規プロジェクト")}</span></button>`}`;
{
  const drawBefore = draw, footBefore = foot, sendBefore = send;
  draw = function () { $$(".lbgone,.lbtitle").forEach(x => x.remove()); if (lbOn()) S.p[S.fp].nolist = true; drawBefore(); const on = lbOn(), app = $(".app"); app.classList.toggle("lobby", on); if (!on) return; $("#lay").hidden = true; app.style.setProperty("--rw", "0px"); $("#main .strip").innerHTML = LBTOP(); $$("#rail [data-v=things],#rail [data-v=talk]").forEach(x => x.remove()); };
  foot = function () {
    footBefore(); if (!lbOn()) return; const x = lbTo(), ta = $("#say"), ch = $("#ch");
    $("#rings").innerHTML = ring("me", L("你和设置", "You and settings"), "me"); $("#stt").hidden = false; $("#stt").innerHTML = I("chat"); $("#stt").dataset.s = ""; $("#stt").dataset.cap = L("说给助理", "Tell the assistant", "アシスタントに話す"); $("#stt").setAttribute("aria-label", $("#stt").dataset.cap);
    ta.placeholder = kind() === "phone" ? L("交给助理…", "Ask the assistant…", "アシスタントに頼む…") : x.fresh ? L(`在「${x.t}」里先做什么？`, `What comes first in ${x.t}?`, `「${x.t}」で最初に何をしますか？`) : L("交给助理一件事，或者问一句", "Give the assistant a task, or ask", "アシスタントに頼む、または質問する");
    /* 开始写了才说明这句话归哪个项目，能换 */
    if (ta.value.trim() && !S.att.length) { ch.hidden = false; $("#cap").classList.add("hh"); ch.innerHTML = `<button class="chip lbto" id="lbto" data-a="pop" data-v="at|lbto" aria-haspopup="menu">${I(x.i || "folder")}<span class="el">${x.t}</span>${I("down")}</button>`; }
  };
  send = function (t) { if (!lbOn()) return sendBefore(t); const x = lbTo(), v = (t ?? $("#say").value).trim(); if (!v) return; $("#say").value = ""; Object.assign(S, { att: [], tag: null, grown: false, pop: null }); F().lbtold = { id: x.id, t: v }; /* 发出后名单对到那个项目，流的最前面就是这句话在办，不再另弹提示 */ F().lbat = x.id; draw(); if (!still()) $("#lbf").animate([{ opacity: 0 }, { opacity: 1 }], { duration: 480, easing: "ease-out" }); };
  const cardBefore = A.card; A.card = (...x) => lbOn() ? $("#say").focus() : cardBefore(...x); /* 这一页没有「眼前这段对话」，圆只是去写话 */
}
$("#say").addEventListener("input", e => { if (lbOn() && !e.isComposing) foot(); });
POPS.lbto = () => ({ at: "#lbto", w: 260, h: gh(L("这句话归哪个项目", "Which project is this for", "どのプロジェクトの話？")) + LBL().map(x => rw({ i: x.i || "folder", n: x.t, a: "lbpick", v: x.id, cur: x.id === lbTo().id })).join("") });
Object.assign(A, {
  lbretry: () => { F().lbs = ""; draw(); },
  lbpick: v => { F().lbto = v; S.pop = null; draw(); $("#say").focus(); },
  lobby: () => { F().lbk = null; F().lbat = ""; S.pop = null; at([[["lobby"], "lobby"]], { m: S.m }); if (!still()) $(".lb")?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 320, easing: "ease-out" }); },
  /* 进项目：别的字先隐去，选中的名字一个人留在底上，走到项目首页的标题位，那一页再慢慢显出来。输入框一直不动 */
  lbgo: v => {
    const [id, to] = v.split("|"), x = LBL().find(y => y.id === id) || LBL()[0]; lbclose(); const app = $(".app"), a = app.getBoundingClientRect(), lb = $(".lb"), n = $(`.lbi[data-id="${id}"] .tx0`), r = n?.getBoundingClientRect(), cs = n && getComputedStyle(n), old = lb && document.createElement("div");
    if (lb && !still()) { const q = lb.getBoundingClientRect(), pad = getComputedStyle(lb).padding; old.className = "lbgone"; old.setAttribute("aria-hidden", "true"); Object.assign(old.style, { left: q.left - a.left + "px", top: q.top - a.top + "px", width: q.width + "px", height: q.height + "px" }); const c = lb.cloneNode(true), y = $(".lbx", lb).scrollTop; c.style.padding = pad; [...c.children].forEach((z, i) => { z.style.width = lb.children[i].offsetWidth + "px"; }); $$("[id]", c).forEach(z => z.removeAttribute("id")); old.append(c); old.y = y; if (!to) $(`.lbi[data-id="${id}"] .nm`, c).style.visibility = "hidden"; }
    const g = n && { left: r.left, top: r.top, fs: parseFloat(cs.fontSize), color: cs.color };
    F().obnew = x.fresh ? x.t : ""; F().fresh = ""; F().half = ""; F().lbs = ""; F().lbtold = null; S.work = {}; const t = WS()[x.m].tabs.slice(); if (to && !t.includes(to)) t.push(to); at([[t, to || "home"]], { m: x.m });
    if (still() || !g) return; app.append(old); $(".lbx", old).scrollTop = old.y; old.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 300, easing: "ease-in", fill: "forwards" }).onfinish = () => old.remove();
    const h = to ? null : $("#main .cover h1") || $("#main h1"), slow = "cubic-bezier(.5,0,.14,1)", wait = h ? 460 : 180;
    if (h) {
      const b = h.getBoundingClientRect(), hs = getComputedStyle(h), k = parseFloat(hs.fontSize) / g.fs, o = document.createElement("div"); o.className = "lbtitle"; o.textContent = x.t; Object.assign(o.style, { left: g.left - a.left + "px", top: g.top - a.top + "px", fontSize: g.fs + "px", color: g.color }); app.append(o); const q = o.getBoundingClientRect(), dy = b.top + b.height / 2 - (q.top + q.height * k / 2);
      const end = `translate(${b.left - q.left}px,${dy}px) scale(${k})`; o.animate([{ transform: "none", letterSpacing: ".07em", color: g.color, opacity: 1 }, { opacity: 1, color: g.color, offset: .5 }, { opacity: 1, color: hs.color, offset: .8 }, { transform: end, letterSpacing: hs.letterSpacing === "normal" ? "0em" : hs.letterSpacing, color: hs.color, opacity: 0 }], { duration: 820, easing: slow, fill: "forwards" }).onfinish = () => o.remove();
      h.animate([{ opacity: 0 }, { opacity: 0, offset: .72 }, { opacity: 1 }], { duration: 820 });
    }
    $$("#main .sc>*").forEach(y => { if (!h || !y.contains(h)) y.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 420, delay: wait, fill: "backwards" }); });
    if (h) $("#main .cover")?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 340, delay: 240, fill: "backwards" });
    $("#main .strip").animate([{ opacity: 0 }, { opacity: 1 }], { duration: 360, delay: wait, fill: "backwards" }); $$("#rings .ring").slice(1).forEach((y, i) => y.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300, delay: wait + i * 60, fill: "backwards" }));
  },
  lbfind: () => { F().lbk = F().lbk ?? ""; lbpal(); }
});
/* 换一个：旧的退回去，新的对上焦，事项流叠化。手还在走的时候不换，慢下来才换，所以能从名单一路移到右边的流 */
const lbsel = id => {
  if (!$(".lbx") || lbAtp().id === id) return; F().lbat = id; const l = lbShown(), far = lbfar(l), x = lbAtp();
  $$(".lbi").forEach((b, i) => { const on = b.dataset.id === id; b.classList.toggle("cur", on); b.style.setProperty("--d", far(i)); b.dataset.d = far(i); on ? b.setAttribute("aria-current", "true") : b.removeAttribute("aria-current"); });
  const s = $("#lbf"); s.innerHTML = lbflow(x); if (still()) return; $(".lbi.cur .tx0").animate([{ filter: "blur(2.5px)", opacity: .7 }, { filter: "blur(0)", opacity: 1 }], { duration: 480, easing: "cubic-bezier(.2,.7,.2,1)" }); [...s.children].forEach((c, i) => c.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 340, delay: 40 + i * 45, fill: "backwards", easing: "ease-out" }));
};
let lbt = 0, lbm = null, lbrow = null;
document.addEventListener("pointermove", e => {
  if (!lbOn() || e.pointerType === "touch") return; const b = e.target.closest?.(".lbi"), now = performance.now(), v = lbm ? Math.hypot(e.clientX - lbm.x, e.clientY - lbm.y) / Math.max(1, now - lbm.t) : 0; lbm = { x: e.clientX, y: e.clientY, t: now };
  if (!b) { clearTimeout(lbt); lbrow = null; return; } if (v < .35 && b === lbrow) return; clearTimeout(lbt); lbrow = b; lbt = setTimeout(() => b.isConnected && lbsel(b.dataset.id), 80);
});
document.addEventListener("focusin", e => { const b = e.target.closest?.(".lbi"); if (b && b.matches(":focus-visible")) lbsel(b.dataset.id); });
/* 出场：上次那个先一个人显出来，字从散到定；别的由近到远跟上，事项流最后。只在打开时放一次，放的时候什么都能点 */
function lbplay() {
  if (still() || !$(".lbx")) return; const soft = "cubic-bezier(.16,.7,.2,1)";
  $$(".lbi").forEach(b => { const d = +b.dataset.d, on = b.classList.contains("cur"), w = $(".w", b); if (on) { $(".nm", b).animate([{ opacity: 0, filter: "blur(7px)" }, { opacity: 1, filter: "blur(0)" }], { duration: 1000, easing: soft, fill: "backwards" }); $$(".ch,.tl", b).forEach(c => { const i = +c.style.getPropertyValue("--i"); c.animate([{ transform: `translateX(${i * .24}em)` }, { transform: `translateX(${i * .07}em)` }], { duration: 1300, easing: soft }); }); w.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 700, delay: 420, fill: "backwards" }); } else b.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 800, delay: 380 + Math.min(6, [...b.parentNode.children].indexOf(b)) * 90, fill: "backwards", easing: "ease-out" }); });
  $("#lbf").animate([{ opacity: 0 }, { opacity: 1 }], { duration: 700, delay: 820, fill: "backwards" });
}

/* ---- 找：只有这一处。项目排前面，里面的内容排后面；没有这个名字就直接用它建 ---- */
const LBIN = () => [["doc", L("周六入场指引", "Saturday entry guide", "土曜の入場案内"), "river", "doc:guide"], ["table", L("报名表", "Signups", "申込表"), "river", "data:signup"], ["todo", L("确认露台借用时间", "Confirm the terrace booking", "テラスの予約を確認"), "river", "home"], ["note", L("放映前五分钟讲什么", "What to say in the first five minutes", "上映前の 5 分で話すこと"), "me", "home"], ["doc", L("节目单第二版", "Programme, second proof", "番組表 第 2 版"), "boat", "home"]];
function LBRES() {
  const q = (F().lbk || "").trim(), hit = s => s.toLowerCase().includes(q.toLowerCase()), l = LBL(), ps = l.filter(x => !q || hit(x.t)).slice(0, 6), cs = q ? LBIN().filter(x => hit(x[1])) : [], row = (i, n, r, v, a = "lbgo") => `<button class="rw" role="option" data-a="${a}" data-v="${esc(v)}">${I(i)}<span class="nm el">${n}</span><span class="r">${r}</span></button>`;
  if (!ps.length && !cs.length) return `<p class="lbno">${L(`没有叫「${esc(q)}」的项目或内容。`, `Nothing is called “${esc(q)}”.`, `「${esc(q)}」は見つかりません。`)}</p>${row("plus", L(`新建项目「${esc(q)}」`, `New project “${esc(q)}”`, `「${esc(q)}」を新規作成`), "", q, "newproj")}`;
  return `${ps.length ? gh(L("项目", "Projects", "プロジェクト")) + ps.map(x => row(x.i || "folder", x.t, x.at, x.id)).join("") : ""}${cs.length ? gh(L("里面的内容", "Inside projects", "プロジェクトの中")) + cs.map(([i, n, p, v]) => row(i, n, LBP()[p].t, p + "|" + v)).join("") : ""}`;
}
const lbmarkrow = i => { const r = $$("#lbr [role=option]"); if (!r.length) return; const n = (i + r.length) % r.length; r.forEach((x, j) => { x.setAttribute("aria-selected", j === n); x.id = "lbo" + j; }); $("#lbq").setAttribute("aria-activedescendant", "lbo" + n); r[n].scrollIntoView({ block: "nearest" }); $("#lbr").dataset.i = n; };
function lbpal() {
  $(".lbscrim")?.remove(); $(".app").insertAdjacentHTML("beforeend", `<div class="lbscrim"><div class="lbpal" role="dialog" aria-modal="true" aria-label="${L("找", "Find", "検索")}"><label class="lbq">${I("search")}<input id="lbq" role="combobox" aria-expanded="true" aria-controls="lbr" autocomplete="off" spellcheck="false" placeholder="${L("找项目，或里面的任何内容", "Find a project, or anything inside one", "プロジェクトや中の内容を検索")}" value="${esc(F().lbk || "")}"></label><div id="lbr" role="listbox">${LBRES()}</div></div></div>`);
  const q = $("#lbq"); q.focus({ preventScroll: true }); q.setSelectionRange(q.value.length, q.value.length); lbmarkrow(0); q.addEventListener("input", () => { F().lbk = q.value; $("#lbr").innerHTML = LBRES(); lbmarkrow(0); });
}
function lbclose() { if (!$(".lbscrim")) return false; $(".lbscrim").remove(); F().lbk = null; return true; }
document.addEventListener("pointerdown", e => { if (e.target.classList?.contains("lbscrim")) lbclose(); });
/* 键盘：回车打开上次那个；上下在项目间走；直接打字就是找 */
document.addEventListener("keydown", e => {
  if (!lbOn() || e.isComposing || e.keyCode === 229) return; const eat = () => { e.preventDefault(); e.stopImmediatePropagation(); };
  if ((e.metaKey || e.ctrlKey) && e.key === "k") { eat(); return $(".lbscrim") ? lbclose() : A.lbfind(); }
  if ($(".lbscrim")) { if (e.key === "Escape") { eat(); lbclose(); $(".lbfd")?.focus(); } else if (e.key === "ArrowDown" || e.key === "ArrowUp") { eat(); lbmarkrow(+$("#lbr").dataset.i + (e.key === "ArrowDown" ? 1 : -1)); } else if (e.key === "Enter") { eat(); $("#lbr [aria-selected=true]")?.click(); } return; }
  if (S.pop || S.dlg || e.metaKey || e.ctrlKey || e.altKey || /TEXTAREA|INPUT/.test(e.target.tagName)) return;
  const nav = $$(".lbi"), i = nav.indexOf(document.activeElement);
  if (e.key === "ArrowDown" || e.key === "ArrowUp") { eat(); const s = i < 0 ? nav.findIndex(x => x.classList.contains("cur")) : i, n = nav[Math.max(0, Math.min(nav.length - 1, s + (e.key === "ArrowDown" ? 1 : -1)))]; n?.focus(); if (n) { lbsel(n.dataset.id); if ($(".lbx.lots")) n.scrollIntoView({ block: "center", behavior: still() ? "auto" : "smooth" }); } }
  else if (e.key === "Enter") { if (!e.target.closest?.("button,a")) { eat(); $(".lbi.cur")?.click(); } } else if (e.key.length === 1 && e.key !== " " && !e.target.closest?.("#proto,#tour")) { eat(); F().lbk = e.key; lbpal(); }
}, true);
/* 从项目里回来：左下「项目」那张单子最上面 */
{ const popsLb = pops; pops = function () { popsLb(); if (S.pop === "proj" && $("#pop")) $("#pop").insertAdjacentHTML("afterbegin", rw({ i: "grid", n: L("全部项目", "All projects", "すべてのプロジェクト"), a: "lobby" }) + "<hr>"); }; }

const lbAt = (o = {}) => { lbclose(); Object.assign(F(), { lbs: "", lbto: "", lbat: "", lbk: null, lbtold: null, obnew: "", obempty: "", fresh: "", half: "" }, o); at([[["lobby"], "lobby"]], { m: "p:river" }); if (o.lbk != null) lbpal(); else if (!o.lbtype && (!o.lbs || o.lbs === "first" || o.lbs === "fresh")) queueMicrotask(lbplay); /* 换屏时还会再画一遍，等它画完再放 */ if (o.lbtype) { type(o.lbtype); $("#say").blur(); } };
batch("91B-1", () => ({ n: L("项目入口（重做）", "Project entry, redone", "プロジェクトの入口（作り直し）"), s: [
  ["lobby", L("名单和事项流", "Projects and matters", "一覧と事項の流れ"), L("停在哪个项目，右边就是它的事项流；点哪一件，直接到那一处", "Stop on a project and its matters show on the right. Press one to go there", "止まったプロジェクトの事項が右に。押すとその場所へ"), () => lbAt()],
  ["lobby-new", L("刚建的空项目", "A new, empty project", "作成したばかり"), L("不列空栏目，直接问先做什么", "No empty sections, just what to do first", "空の欄は出さず、最初の一歩だけ"), () => lbAt({ lbs: "fresh" })],
  ["lobby-first", L("还没有项目", "No projects yet", "まだプロジェクトがない"), L("「新建项目」就是名单上的第一个名字", "New project is the first name on the list", "「新規プロジェクト」が一覧の先頭"), () => lbAt({ lbs: "first" })],
  ["lobby-many", L("项目很多", "Many projects", "プロジェクトが多い"), L("14 个；长名字；直接打字就能找", "Fourteen, one with a long name. Type to find", "14 件と長い名前。入力すればすぐ検索"), () => lbAt({ lbs: "many" })],
  ["lobby-find", L("找", "Find", "検索"), L("只有一处：项目在前，里面的内容在后", "One place: projects first, then what's inside", "検索は 1 か所。プロジェクト、次に中身"), () => lbAt({ lbk: L("放映", "screening", "上映") })],
  ["lobby-none", L("没有这个名字", "No match", "見つからない"), L("就用打的这几个字新建", "Make one with those words", "その名前で新規作成"), () => lbAt({ lbk: L("春季", "Spring", "春") })],
  ["lobby-say", L("在这里交代一件事", "Give a task here", "ここで頼む"), L("开始写才标出归哪个项目，能换；发出后排到流的最前面", "The project shows once you type, and can be changed", "書き始めると対象のプロジェクトを表示。変更できる"), () => lbAt({ lbtype: L("把周六的志愿者排班发我看看", "Show me Saturday's volunteer shifts", "土曜のボランティア当番を見せて") })],
  ["lobby-clear", L("没有等你的", "Nothing waiting", "確認待ちなし"), L("只剩别人在办的和到点才来的", "Only what others are doing, and what comes later", "進行中のものと、時間になれば届くものだけ"), () => lbAt({ lbat: "boat" })],
  ["lobby-done", L("都办完了", "All done", "すべて完了"), L("一行说完，不留空栏目", "One line, no empty sections", "1 行だけ。空の欄は出さない"), () => lbAt({ lbat: "last" })],
  ["lobby-never", L("还没存过的旧项目", "Not saved yet", "まだ保存がない"), L("照实说，不让人等，也不替本人去打开它", "Says so at once. No waiting, and it is not opened for you", "待たせず、そのまま伝える。勝手には開かない"), () => lbAt({ lbs: "many", lbat: "x0" })],
  ["lobby-list", L("列表没读到", "List not read", "一覧を読めない"), L("项目还在，个人空间照常", "Projects are safe, Personal still works", "プロジェクトは無事、個人スペースは使える"), () => lbAt({ lbs: "list" })]
] }));
