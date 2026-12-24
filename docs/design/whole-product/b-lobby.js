/* 项目入口：打开 Molis Work 先到的那一页，也是「全部项目」去的那一页。用工作台同一个外壳，进项目时外壳不动，只换中间。
   左边一列项目名，指到哪个，右边换成哪个的画面和近况，像片头。画面在 b-lobby-scene.js。
   画幅两种，顶上的虚线开关能换：宽幅放在页面里，满屏铺满窗口。全部是模拟数据。 */
const LB = { first: ["me"], fresh: ["river", "me", "boat"], six: ["river", "me", "boat", "winter", "web", "last"] };
const LBP = () => ({
  river: { m: "p:river", t: L("河岸放映会", "Riverside screening", "川辺の上映会"), at: L("昨天 22:14", "yesterday, 22:14", "昨日 22:14"), run: L("露台借用在等场地方回复。", "Terrace booking is waiting on the venue.", "テラスの予約は会場の返事待ちです。"),
    you: [["doc:guide", L("确认入场指引", "Confirm the entry guide", "入場案内を確認"), L("时间和入口改了", "New time and gate", "時間と入口が変更")], ["code:signup", L("给报名页加场次选择", "Add sessions to the signup page", "申込ページに回の選択を追加"), L("要装 2 个依赖", "Needs 2 packages", "パッケージ 2 つが必要")]] },
  me: { m: "p:me", i: "me", t: L("个人空间", "Personal", "個人スペース"), at: L("前天", "2 days ago", "一昨日"), run: L("3 条随手记还没整理。", "3 quick notes to sort.", "未整理のメモが 3 件。"), you: [] },
  boat: { m: "p:boat", t: L("纸船工作室", "Paper Boat Studio", "紙舟スタジオ"), at: L("3 天前", "3 days ago", "3 日前"), run: L("节目单在校第二版。", "Second proof of the programme.", "番組表は 2 回目の校正中。"), you: [] },
  winter: { m: "p:boat", t: L("冬季片单", "Winter films", "冬の上映リスト"), at: L("12 月 16 日", "Dec 16", "12 月 16 日"), run: "", you: [["home", L("定最后两部片子", "Pick the last two films", "最後の 2 本を決める"), L("候选还剩 5 部", "5 left to choose from", "候補は残り 5 本")]] },
  web: { m: "p:boat", t: "signup-web", at: L("12 月 11 日", "Dec 11", "12 月 11 日"), run: L("在跑用例，12 / 14。", "Running tests, 12 of 14.", "テスト実行中、12 / 14。"), live: 1, you: [] },
  last: { m: "p:boat", t: L("去年的放映", "Last year's screening", "昨年の上映会"), at: L("11 月 2 日", "Nov 2", "11 月 2 日"), run: L("都办完了。", "All done.", "すべて完了。"), you: [] }
});
const LBMORE = () => [L("志愿者手册", "Volunteer handbook", "ボランティア手引き"), L("场地合作", "Venue partners", "会場との連携"), L("放映设备清单", "Projection kit", "上映機材リスト"), L("映后谈记录", "Q&A notes", "トークの記録"), L("海报和周边", "Posters and prints", "ポスターとグッズ"), L("赞助与报销", "Sponsors and expenses", "協賛と精算"), L("河岸放映会的五年回顾，给合作方看的那一版", "Five years of riverside screenings, the partners' edition", "川辺の上映会 5 年の振り返り、協力者向けの版"), L("片库整理", "Film library", "作品ライブラリ")];
/* 眼前有哪些项目：按上次打开排；个人空间位置固定，排在上次那个的后面 */
function LBL() {
  const all = LBP(), k = F().lbs || "", ids = LB[k === "first" ? "first" : k === "fresh" ? "fresh" : "six"], out = ids.map(id => ({ id, ...all[id] }));
  if (k === "fresh") Object.assign(out[0], { at: L("刚建好", "just created", "作成したばかり"), run: "", you: [], fresh: 1 });
  if (k === "many") LBMORE().forEach((t, i) => out.push({ id: "x" + i, m: "p:boat", t, at: L(`${10 - i} 月 ${3 * i + 2} 日`, `${["Oct", "Sep", "Aug", "Jul", "Jun", "May", "Apr", "Mar"][i]} ${3 * i + 2}`, `${10 - i} 月 ${3 * i + 2} 日`), run: "", you: [] }));
  if (F().lbtold) { const x = out.find(y => y.id === F().lbtold.id); if (x) { x.run = F().lbtold.t; x.live = 1; } }
  return k === "list" ? out.filter(x => x.id === "me") : out;
}
const lbOn = () => cur() === "lobby", lbv = () => F().lbv || "f", lbTo = () => { const l = LBL(); return l.find(x => x.id === F().lbto) || l[0]; }, lbAtp = () => { const l = LBL(); return l.find(x => x.id === F().lbat) || l[0]; }; /* lbto：输入框那句话归谁，只由本人在框上换；lbat：乙里指到哪个 */
/* 近况还没到、或者没读到：不拿旧的状态充数 */
const lbmute = () => ["load", "fail"].includes(F().lbs);
const lbkey = () => `<kbd class="kb" aria-hidden="true">↵</kbd>`;
/* 近况：一句话加上等本人的那几件；没有就不写，不拿「还没有」占地方 */
const lbwait = (x, n = 3) => x.you.slice(0, n).map(([v, t, d]) => `<button class="lbw" data-a="lbgo" data-v="${x.id}|${v}">${st("you")}<span class="nm el">${t}</span><span class="d el">${d}</span>${I("chev")}</button>`).join("");
const lbsay = x => F().lbs === "load" ? `<span class="lbsk" role="status" aria-label="${L("正在读近况", "Reading what's new", "近況を読み込み中")}"></span>` : F().lbs === "fail" ? `${L("近况没读到，照样能打开。", "Couldn't read what's new. You can still open it.", "近況を読めませんでした。このまま開けます。")}<button class="lk" data-a="lbretry">${L("再读一次", "Try again", "再読み込み")}</button>` : x.fresh ? L("还是空的。在下面说一句想先做什么，或者进去自己摆。", "Nothing here yet. Say what to do first below, or open it and set it up yourself.", "まだ空です。最初にやりたいことを下に書くか、開いて自分で始めましょう。") : x.run;
const lbbrief = x => { const quiet = lbmute(), s = lbsay(x); return `${s ? `<p class="lbs">${x.live && !quiet ? st("run") : ""}<span>${s}</span></p>` : ""}${quiet ? "" : lbwait(x)}`; };
const lbopen = x => bt(L("打开", "Open", "開く") + lbkey(), "lbgo", x.id, "p lbp", `aria-keyshortcuts="Enter" aria-label="${L("打开 ", "Open ", "開く：")}${esc(x.t)}"`);
const LBFAIL = () => `<div class="lbf" role="alert"><p><b>${L("项目列表没读到", "Couldn't read the project list", "プロジェクト一覧を読めませんでした")}</b><br>${L("项目都还在这台电脑上，个人空间照常能用。", "Your projects are still on this computer. Personal works as usual.", "プロジェクトはこのパソコンに残っています。個人スペースは使えます。")}</p>${bt(I("redo") + L("再读一次", "Try again", "再読み込み"), "lbretry")}</div>`;
/* 一个项目都没有：直接问从哪开始 */
const LBFIRST = () => `<section class="lbh"><h1 class="lbt">${L("从哪件事开始？", "What do you want to start with?", "何から始めますか？")}</h1><p class="lbs"><span>${L("一件事建一个项目，文稿、对话和代码都放在一起。", "Make a project for one piece of work, and keep its documents, conversations and code together.", "ひとつの仕事にひとつのプロジェクト。文書も会話もコードも、まとめて置けます。")}</span></p><div class="lba">${bt(I("plus") + L("新建项目", "New project", "新規プロジェクト") + lbkey(), "newproj", "", "p lbp", 'aria-keyshortcuts="Enter"')}${bt(L("先去个人空间", "Go to Personal", "個人スペースへ"), "lbgo", "me", "q")}</div></section>`;
/* 画面跟着项目走：个人空间固定是窗光那一格，其余按项目自己的编号挑 */
const LBSCN = { river: ["river", 7], me: ["room", 7], boat: ["sea", 7], winter: ["snow", 7], web: ["city", 7], last: ["screen", 7] };
const scnOf = x => LBSCN[x.id] || [["sea", "river", "snow", "city", "screen"][(+x.id.slice(1) * 3 + 1) % 5], +x.id.slice(1) + 20];
const lbframe = x => `<div class="fr" data-k="${x.id}">${LBART.svg(...scnOf(x))}</div>`;
const lbstill = x => `<div class="scn" id="scn">${lbframe(x)}<i class="vg"></i><i class="gr"></i></div>`;
const lbdet = x => `<div class="lbdt"><h1 class="lbnm">${x.t}</h1><p class="lbk num">${x.at}</p>${lbbrief(x)}</div>${lbopen(x)}`;
function LBB() {
  const full = lbv() === "f", l = LBL(), at = lbAtp(), k = F().lbs, first = k === "first";
  const names = l.map(x => `<button class="lbi ${x.id === at.id ? "cur" : ""}" data-a="lbgo" data-v="${x.id}" ${x.id === at.id ? 'aria-current="true"' : ""}><span class="nm">${x.t}${lbmute() ? "" : x.you.length ? `<span class="c" aria-label="${L(`${x.you.length} 件等你`, `${x.you.length} for you`, `確認待ち ${x.you.length}件`)}">${x.you.length}</span>` : x.live ? st("run") : ""}</span></button>`).join("");
  const nav = `<nav class="lbx" aria-label="${L("项目", "Projects", "プロジェクト")}">${names}</nav>`;
  return `<div class="sc lb lbb"><div class="lbg ${l.length > 8 ? "lots" : ""} ${first ? "one" : ""}"><div class="lbc">${first ? LBFIRST() : (k === "list" ? LBFAIL() : "") + nav}</div><div class="lbv">${full ? "" : lbstill(first ? { id: "last" } : at)}${first ? "" : `<div class="lbd" id="lbd" aria-live="polite">${lbdet(at)}</div>`}</div></div></div>`;
}
REG.lobby = { meta: () => ({ t: L("全部项目", "All projects", "すべてのプロジェクト"), i: "logo", plain: 1, list: "lobby", wide: 1120 }), render: LBB };
LIST.lobby = () => ({ t: "", g: [] });

/* ---- 外壳：顶上换成名字、找、新建；左下只留你；右下留不属于哪个项目的几格 ---- */
const LBTOP = () => `<span class="lbo">${I("logo")}<b>Molis Work</b></span><span class="lbdemo" data-demo>${[["f", L("满屏", "Full window", "全画面")], ["w", L("宽幅", "Widescreen", "ワイド")]].map(([v, t]) => `<button data-a="lbvar" data-v="${v}" aria-pressed="${lbv() === v}">${t}</button>`).join("")}</span><span class="sp"></span><button class="bt q lbfd" data-a="lbfind" aria-keyshortcuts="Meta+K" aria-label="${L("找", "Find", "検索")}">${I("search")}<span class="hidn">${L("找", "Find", "検索")}</span><kbd class="kb hidn">⌘K</kbd></button>${F().lbs === "first" ? "" : `<button class="bt" data-a="newproj" aria-label="${L("新建项目", "New project", "新規プロジェクト")}">${I("plus")}<span class="hidn">${L("新建项目", "New project", "新規プロジェクト")}</span></button>`}`;
{
  const drawBefore = draw, footBefore = foot, sendBefore = send;
  draw = function () { if (lbOn()) S.p[S.fp].nolist = true; drawBefore(); const on = lbOn(), app = $(".app"); app.classList.toggle("lobby", on); const full = on && lbv() === "f"; app.classList.toggle("scf", full); if (!full) $(".scnbg")?.remove(); if (!on) return; app.style.setProperty("--grain", `url(${LBGRAIN()})`); if (full) { const x = F().lbs === "first" ? { id: "last" } : lbAtp(); if (!$(".scnbg")) app.insertAdjacentHTML("afterbegin", `<div class="scnbg">${lbstill(x)}</div>`); else scnTo(x); } $(".scn .fr")?.classList.add("in"); $("#lay").hidden = true; app.style.setProperty("--rw", "0px"); const s = $("#main .strip"); s.innerHTML = LBTOP(); $$("#rail [data-v=things],#rail [data-v=talk]").forEach(x => x.remove()); };
  foot = function () {
    footBefore(); if (!lbOn()) return; const x = lbTo(), ta = $("#say"), ch = $("#ch");
    $("#rings").innerHTML = ring("me", L("你和设置", "You and settings"), "me"); $("#stt").hidden = false; $("#stt").innerHTML = I("chat"); $("#stt").dataset.s = ""; $("#stt").dataset.cap = L("说给助理", "Tell the assistant", "アシスタントに話す"); $("#stt").setAttribute("aria-label", $("#stt").dataset.cap);
    ta.placeholder = kind() === "phone" ? L("交给助理…", "Ask the assistant…", "アシスタントに頼む…") : x.fresh ? L(`在「${x.t}」里先做什么？`, `What comes first in ${x.t}?`, `「${x.t}」で最初に何をしますか？`) : L("交给助理一件事，或者问一句", "Give the assistant a task, or ask", "アシスタントに頼む、または質問する");
    /* 开始写了才说明这句话归哪个项目，能换 */
    if (ta.value.trim() && !S.att.length) { ch.hidden = false; $("#cap").classList.add("hh"); ch.innerHTML = `<button class="chip lbto" id="lbto" data-a="pop" data-v="at|lbto" aria-haspopup="menu">${I(x.i || "folder")}<span class="el">${x.t}</span>${I("down")}</button>`; }
  };
  send = function (t) { if (!lbOn()) return sendBefore(t); const x = lbTo(), v = (t ?? $("#say").value).trim(); if (!v) return; $("#say").value = ""; Object.assign(S, { att: [], tag: null, grown: false, pop: null }); F().lbtold = { id: x.id, t: v }; draw(); land($(`.lbi[data-v="${x.id}"]`)); toast(L(`「${x.t}」里开始办了`, `Started in ${x.t}`, `「${x.t}」で始めました`), () => A.lbgo(x.id), L("去看看", "Open", "開く")); };
  const cardBefore = A.card; A.card = (...x) => lbOn() ? $("#say").focus() : cardBefore(...x); /* 这一页没有「眼前这段对话」，圆只是去写话 */
}
$("#say").addEventListener("input", e => { if (lbOn() && !e.isComposing) foot(); });
POPS.lbto = () => ({ at: "#lbto", w: 260, h: gh(L("这句话归哪个项目", "Which project is this for", "どのプロジェクトの話？")) + LBL().map(x => rw({ i: x.i || "folder", n: x.t, a: "lbpick", v: x.id, cur: x.id === lbTo().id })).join("") });
Object.assign(A, {
  lbvar: v => { F().lbv = v; draw(); }, lbretry: () => { F().lbs = "load"; draw(); setTimeout(() => { if (F().lbs !== "load") return; F().lbs = ""; draw(); }, still() ? 0 : 700); },
  lbpick: v => { F().lbto = v; S.pop = null; draw(); $("#say").focus(); },
  lobby: () => { F().lbk = null; S.pop = null; const was = WS()[S.m]; at([[["lobby"], "lobby"]], { m: S.m }); if (was && !still()) $(".lb")?.animate([{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }], { duration: 260, easing: "cubic-bezier(.2,.8,.2,1)" }); },
  /* 进项目：画面缩成项目首页的封面，名字走到标题位；没有封面的就淡掉。左下另外两个圆和页签跟着出来，输入框一直不动 */
  lbgo: (v, el) => {
    const [id, to] = v.split("|"), x = LBL().find(y => y.id === id) || LBL()[0]; lbclose(); const n = $(`.lbi[data-v="${id}"]:not([hidden]) .nm`) || el, r = n?.getBoundingClientRect(), fs = n ? parseFloat(getComputedStyle(n).fontSize) : 0;
    const app = $(".app"), full = lbv() === "f", a = app.getBoundingClientRect(), scn = $("#scn"), sr = scn?.getBoundingClientRect(), ghost = document.createElement("div"); ghost.className = "scngo"; ghost.innerHTML = `<div class="scn">${lbframe(x)}<i class="vg"></i><i class="gr"></i></div>`;
    F().obnew = x.fresh ? x.t : ""; F().fresh = ""; F().half = ""; F().lbs = ""; F().lbtold = null; S.work = {}; const t = WS()[x.m].tabs; at([[t.slice(), to && t.includes(to) ? to : "home"]], { m: x.m });
    if (still() || !r) return; const cover = $("#main .cover"), h = $("#main .cover h1") || $("#main h1"), ease = "cubic-bezier(.22,1,.36,1)", dur = full ? 760 : 600;
    if (sr) {
      Object.assign(ghost.style, { left: sr.left - a.left + "px", top: sr.top - a.top + "px", width: sr.width + "px", height: sr.height + "px" }); app.append(ghost); const c = !to && cover?.getBoundingClientRect(), done = () => ghost.remove();
      if (c) { const k = c.width / sr.width, cut = Math.max(0, (sr.height - c.height / k) / 2); ghost.style.transformOrigin = "0 0"; ghost.animate([{ transform: "none", clipPath: `inset(0px round ${full ? 0 : 6}px)`, opacity: 1, easing: "cubic-bezier(.5,0,.14,1)" }, { transform: `translate(${c.left - sr.left}px,${c.top - sr.top - cut * k}px) scale(${k})`, clipPath: `inset(${cut}px 0px round ${18 / k}px)`, opacity: 1, offset: .72, easing: "ease-in-out" }, { transform: `translate(${c.left - sr.left}px,${c.top - sr.top - cut * k}px) scale(${k})`, clipPath: `inset(${cut}px 0px round ${18 / k}px)`, opacity: 0 }], { duration: dur * 1.4, fill: "forwards" }).onfinish = done; }
      else ghost.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "scale(1.015)" }], { duration: dur * .8, easing: "ease-in-out", fill: "forwards" }).onfinish = done;
    }
    if (h && !to) { const b = h.getBoundingClientRect(), k = fs / parseFloat(getComputedStyle(h).fontSize); h.style.transformOrigin = "0 0"; if (!cover) h.animate([{ transform: `translate(${r.left - b.left}px,${r.top - b.top}px) scale(${k})` }, { transform: "none" }], { duration: 520, easing: ease }); }
    $$("#main .sc>*").forEach(y => { if (!y.contains(h) || to) y.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 360, delay: dur * .7, fill: "backwards" }); });
    $("#main .strip").animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300, delay: dur * .7, fill: "backwards" }); $$("#rings .ring").slice(1).forEach((y, i) => y.animate([{ opacity: 0, transform: "scale(.7)" }, { opacity: 1, transform: "none" }], { duration: 260, delay: dur * .7 + i * 50, easing: ease, fill: "backwards" }));
  },
  lbfind: () => { F().lbk = F().lbk ?? ""; lbpal(); }
});
/* 换画面：旧的留在下面，新的慢慢显出来，同时极轻地推近一点；连着换时只留最后一格 */
function scnTo(x) {
  const s = $("#scn"); if (!s) return; const old = $$(".fr", s), last = old.at(-1); if (last?.dataset.k === x.id) return;
  last.insertAdjacentHTML("afterend", lbframe(x)); const n = last.nextElementSibling; if (still()) return old.forEach(o => o.remove());
  n.classList.add("in"); n.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 760, easing: "cubic-bezier(.4,0,.2,1)" }).onfinish = () => old.forEach(o => o.remove());
}
/* 指到哪一行，停一下才换；正往右边的画面移过去时多等一会，免得斜着经过别的名字就跳 */
let lbt = 0, lbm = [0, 0], lbright = false;
document.addEventListener("pointermove", e => { if (!lbOn()) return; const dx = e.clientX - lbm[0], dy = e.clientY - lbm[1]; if (Math.abs(dx) + Math.abs(dy) < 3) return; lbright = dx > Math.abs(dy); lbm = [e.clientX, e.clientY]; });
const lbsel = id => { if (!$(".lbx") || lbAtp().id === id) return; F().lbat = id; const x = lbAtp(); $$(".lbi").forEach(b => { const on = b.dataset.v === id; b.classList.toggle("cur", on); on ? b.setAttribute("aria-current", "true") : b.removeAttribute("aria-current"); }); scnTo(x); const d = $("#lbd"); d.innerHTML = lbdet(x); if (!still()) $(".lbdt", d).animate([{ opacity: 0 }, { opacity: 1 }], { duration: 420, delay: 120, fill: "backwards", easing: "ease-out" }); };
document.addEventListener("pointerover", e => { clearTimeout(lbt); const b = e.target.closest?.(".lbi"); if (b && e.pointerType !== "touch") lbt = setTimeout(() => lbsel(b.dataset.v), lbright ? 260 : 110); });
document.addEventListener("focusin", e => { const b = e.target.closest?.(".lbi"); if (b && b.matches(":focus-visible")) lbsel(b.dataset.v); });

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
  if (e.key === "ArrowDown" || e.key === "ArrowUp") { eat(); const s = i < 0 ? nav.findIndex(x => x.classList.contains("cur")) : i, n = nav[Math.max(0, Math.min(nav.length - 1, s + (e.key === "ArrowDown" ? 1 : -1)))]; n?.focus(); if (n?.classList.contains("lbi")) lbsel(n.dataset.v); }
  else if (e.key === "Enter") { if (!e.target.closest?.("button,a")) { eat(); $(".lbp")?.click(); } } else if (e.key.length === 1 && e.key !== " " && !e.target.closest?.("#proto,#tour")) { eat(); F().lbk = e.key; lbpal(); }
}, true);
/* 从项目里回来：左下「项目」那张单子最上面 */
{ const popsLb = pops; pops = function () { popsLb(); if (S.pop === "proj" && $("#pop")) $("#pop").insertAdjacentHTML("afterbegin", rw({ i: "grid", n: L("全部项目", "All projects", "すべてのプロジェクト"), a: "lobby" }) + "<hr>"); }; }

const lbAt = (o = {}) => { lbclose(); Object.assign(F(), { lbs: "", lbto: "", lbat: "", lbk: null, lbtold: null, lbv: F().lbv || "f", obnew: "", obempty: "", fresh: "", half: "" }, o); at([[["lobby"], "lobby"]], { m: "p:river" }); if (o.lbk != null) lbpal(); if (o.lbtype) { type(o.lbtype); $("#say").blur(); } };
batch("91B-1", () => ({ n: L("项目入口（重做）", "Project entry, redone", "プロジェクトの入口（作り直し）"), s: [
  ["lobby", L("满屏（建议）", "Full window", "全画面"), L("名字收小一号；指到哪个，整窗换成它的画面，进项目时缩成封面", "Smaller names. The window becomes the project you point at, and shrinks into its cover on open", "名前は少し小さく。指した項目の画面が全面に広がり、開くとカバーに縮む"), () => lbAt({ lbv: "f" })],
  ["lobby-wide", L("宽幅", "Widescreen", "ワイド"), L("同一批画面放在页面里，底色跟着浅色和深色走", "The same pictures inside the page, on the usual ground", "同じ画面をページの中に。地の色は通常どおり"), () => lbAt({ lbv: "w" })],
  ["lobby-new", L("刚建的空项目", "A new, empty project", "作成したばかり"), L("不列空栏目，直接问先做什么", "No empty sections, just what to do first", "空の欄は出さず、最初の一歩だけ"), () => lbAt({ lbs: "fresh" })],
  ["lobby-first", L("还没有项目", "No projects yet", "まだプロジェクトがない"), L("一个主按钮，个人空间也能先用", "One main button. Personal works too", "主ボタンは 1 つ。個人スペースも使える"), () => lbAt({ lbs: "first" })],
  ["lobby-many", L("项目很多", "Many projects", "プロジェクトが多い"), L("14 个；长名字；直接打字就能找", "Fourteen, one with a long name. Type to find", "14 件と長い名前。入力すればすぐ検索"), () => lbAt({ lbs: "many" })],
  ["lobby-find", L("找", "Find", "検索"), L("只有一处：项目在前，里面的内容在后", "One place: projects first, then what's inside", "検索は 1 か所。プロジェクト、次に中身"), () => lbAt({ lbk: L("放映", "screening", "上映") })],
  ["lobby-none", L("没有这个名字", "No match", "見つからない"), L("就用打的这几个字新建", "Make one with those words", "その名前で新規作成"), () => lbAt({ lbk: L("春季", "Spring", "春") })],
  ["lobby-say", L("在这里交代一件事", "Give a task here", "ここで頼む"), L("开始写才标出归哪个项目，能换；发出后那一行会动", "The project shows once you type, and can be changed", "書き始めると対象のプロジェクトを表示。変更できる"), () => lbAt({ lbtype: L("把周六的志愿者排班发我看看", "Show me Saturday's volunteer shifts", "土曜のボランティア当番を見せて") })],
  ["lobby-load", L("近况还在读", "Still reading", "読み込み中"), L("名字先到，能直接打开，不用等", "Names come first and open right away", "名前が先に出て、待たずに開ける"), () => lbAt({ lbs: "load" })],
  ["lobby-fail", L("近况没读到", "What's new not read", "近況を読めない"), L("说一句，不挡打开", "One line, opening still works", "1 行で伝え、開くのは妨げない"), () => lbAt({ lbs: "fail" })],
  ["lobby-list", L("列表没读到", "List not read", "一覧を読めない"), L("项目还在，个人空间照常", "Projects are safe, Personal still works", "プロジェクトは無事、個人スペースは使える"), () => lbAt({ lbs: "list" })]
] }));
