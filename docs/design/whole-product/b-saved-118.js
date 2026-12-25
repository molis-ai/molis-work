/* 118-4 动手前补问、存成一套、「我存的」。用户 2026-12-24 定：补问卡一题一行，点答案就改；存的是自己的一条记录，点一次就好；
   工作流带步骤、判断和手写的字，不带对象、账号和自动开关。同日看过第一版后要求：不要弹窗，切换自然；挑一套那页太乱。
   所以存的时候是整个工作台退后一步，展开都在原地，管理就在那几个名字上做。全部是模拟数据。 */
/* 原地展开：内容一直在，只滑开和收起，不重画 */
const slide = (c, on, top, body, x = "") => `<div class="${c} s4${on ? " on" : ""}" ${x}>${top.replace("<button ", `<button aria-expanded="${!!on}" `)}<div class="s4x"${on ? "" : " inert"}><div>${body}</div></div></div>`;
function slideTo(sel, v) {
  $$(sel).forEach(r => { const on = v !== "" && r.dataset.i === String(v); r.classList.toggle("on", on); $(".s4x", r).inert = !on; $("[aria-expanded]", r)?.setAttribute("aria-expanded", on); });
  const sc = $(sel)?.closest(".sc"), on = $(sel + ".on"); if (!sc || still()) return on?.scrollIntoView({ block: "nearest" });
  const t0 = performance.now(), end = sc.scrollTop + sc.clientHeight > sc.scrollHeight - 40, step = () => { if (end) sc.scrollTop = sc.scrollHeight; else on?.scrollIntoView({ block: "nearest" }); if (performance.now() - t0 < 340) requestAnimationFrame(step); }; step();
}
/* 换一屏时，同一个名字从原处长到新位置 */
const morph = fn => { if (still() || !document.startViewTransition) return fn(); document.startViewTransition(fn); };

/* ---- 动手前补问 ---- */
/* 每题：问题、可选的答案、为什么问。答案都有建议时一题一行；有一题没有建议，就逐题问 */
const PQ = () => [
  { q: L("要哪种投影仪？", "Which projector?", "どのプロジェクター？"), o: [L("亮一点的", "A brighter one", "明るめのもの"), L("普通的", "A standard one", "標準のもの")], why: L("露台有路灯，亮一点看得清", "The terrace has street lights, so brighter reads better", "テラスは街灯があるので明るめが見やすい") },
  { q: L("几点送到？", "Delivered when?", "いつ届ける？"), o: [L("周六 13:00", "Saturday 13:00", "土曜 13:00"), L("周六 15:00", "Saturday 15:00", "土曜 15:00")] },
  { q: L("送到哪里？", "Delivered where?", "どこへ届ける？"), o: [L("东门", "The east gate", "東門"), L("放映厅", "The hall", "上映ホール")] }
];
const pqAns = i => F()["pw" + i] || PQ()[i].o[+(F()["pa" + i] || 0)];
const pqOwn = i => `<input class="tx pqw" data-pq="${i}" value="${esc(F()["pw" + i] || "")}" placeholder="${L("自己写", "Your own words", "自分で書く")}" aria-label="${esc(PQ()[i].q)} ${L("自己写", "Your own words", "自分で書く")}">`;
const pqPicks = i => `<div class="pqo" role="radiogroup" aria-label="${esc(PQ()[i].q)}">${PQ()[i].o.map((t, j) => { const on = !F()["pw" + i] && j === +(F()["pa" + i] || 0); return `<button class="bt s" role="radio" aria-checked="${on}" data-a="pqpick" data-v="${i}|${j}">${t}</button>`; }).join("")}${pqOwn(i)}</div>${PQ()[i].why ? `<p class="low sm pqy">${PQ()[i].why}</p>` : ""}`;
const pqGo = t => `<div class="fx wrap pqf">${bt(t, "prep", "", "p")}<span class="low sm">${L("只用在这一次，不改你的设置", "For this time only. Your settings stay", "今回だけ。設定は変わりません")}</span></div>`;
function PREPCARD() {
  if (F().pmix) return says(2, L("还差一样要你告诉我。", "One thing I need from you.", "1 つだけ教えてください。"), `<div class="bd card pq mix" style="margin-top:8px">${PQ().map((x, i) => `<section><div class="b">${x.q}</div>${pqPicks(i)}</section>`).join("")}<section><div class="b">${L("预算多少？", "What's the budget?", "予算は？")}</div><input class="tx pqw" id="pqb" value="${esc(F().pbud || "")}" placeholder="${L("例如 300 元以内", "For example, up to 300", "例：300 元以内")}" aria-label="${L("预算多少？", "What's the budget?", "予算は？")}"></section>${pqGo(L("提交回答", "Send answers", "回答を送る"))}</div>`);
  return says(2, L("先跟你对一下这几样。", "A few things to settle first.", "先にいくつか確認させてください。"), `<div class="bd card pq" style="margin-top:8px">${PQ().map((x, i) => slide("pqr", F().pq === String(i), `<button class="pqb" data-a="pqopen" data-v="${i}"><span class="pqq">${x.q}</span><span class="pqa"><span>${esc(pqAns(i))}</span>${I("down")}</span></button>`, pqPicks(i), `data-i="${i}"`)).join("")}${pqGo(L("就这样做", "Go ahead", "これで進める"))}</div>`);
}
A.pqopen = v => { F().pq = F().pq === v ? "" : v; slideTo(".pqr", F().pq); };
/* 选好就收起，答案原地换掉 */
const pqSet = i => { const r = $(`.pqr[data-i="${i}"]`); if (!r) return draw(); const a = $(".pqa", r); $("span", a).textContent = pqAns(i); $$("[role=radio]", r).forEach((b, j) => b.setAttribute("aria-checked", !F()["pw" + i] && j === +(F()["pa" + i] || 0))); F().pq = ""; slideTo(".pqr", ""); if (!still()) a.animate([{ backgroundColor: "var(--acs)" }, { backgroundColor: "transparent" }], { duration: 900, easing: "ease-out" }); };
A.pqpick = v => { const [i, j] = v.split("|"); F()["pa" + i] = j; F()["pw" + i] = ""; F().pmix ? draw() : pqSet(i); };
/* 自己写：回车或离开就算数，一个字不改 */
const pqKeep = el => { const i = +el.dataset.pq, t = el.value.trim(); if (!Number.isInteger(i) || t === (F()["pw" + i] || "")) return; F()["pw" + i] = t; F().pmix ? draw() : pqSet(i); };
document.addEventListener("focusout", e => { if (e.target.matches?.("[data-pq]") && !e.relatedTarget?.closest?.("[data-a=pqpick]")) pqKeep(e.target); });
document.addEventListener("input", e => { if (e.target.id === "pqb") F().pbud = e.target.value; });
A.prep = () => {
  const m = (S.msgs[subKey(S.last)] || []).find(x => x.prep && !x.ack); if (!m) return; const w = $("[data-pq]:focus"); if (w) F()["pw" + w.dataset.pq] = w.value.trim();
  if (F().pmix && !F().pbud?.trim()) return $("#pqb")?.focus();
  m.said = PQ().map((_, i) => pqAns(i)).concat(F().pmix ? [F().pbud.trim()] : []).join(L("，", ", ", "、"));
  m.ack = L("好，问到价先给你看，不会直接下单。", "Right. You will see the price before anything is ordered.", "了解です。見積もりが出たら先に見せます。勝手に注文はしません。"); m.cell = L("问投影仪的价", "Get a projector price", "プロジェクターの見積もり"); draw(); if (!F().phold) setTimeout(() => { m.ok = true; draw(); }, still() ? 0 : 3400);
};
const PQ0 = { phold: "", pq: "", pmix: "", pbud: "", pa0: "", pa1: "", pa2: "", pw0: "", pw1: "", pw2: "" };
const prepAt = (o = {}) => { chatAt(); Object.assign(F(), PQ0, o); send(HINTS("doc:guide")[0]); };

/* ---- 挑一套：只剩名字 ---- */
const SAVED0 = () => [{ id: "mine", n: L("放映活动", "Screening event", "上映イベント"), r: L("5 个插件、2 个角色、2 个工作流", "5 plugins, 2 roles, 2 workflows", "プラグイン 5・役割 2・ワークフロー 2") }, { id: "read", n: L("读书会", "Book club", "読書会"), r: L("3 个插件、1 个角色", "3 plugins, 1 role", "プラグイン 3・役割 1") }];
const SAVED = () => F().svl || SAVED0(), svOne = id => SAVED().find(x => x.id === id), svPut = l => { F().svl = l; draw(); };
const svNow = () => svOne(F().osv || "mine")?.n || SAVED0()[0].n;
/* 平时是几个名字，指到或选中才说里面有什么。点「整理」，自己存的几套就地能改，别的先暗下去 */
function PICKS(k) {
  const own = k ? SAVED() : [], ed = F().sved && own.length, row = (id, n, r, a) => `<button class="s4p" data-a="${a}" data-v="${id}" aria-label="${esc(n)}，${esc(r)}"><b>${esc(n)}</b><small>${r}</small></button>`;
  const head = (t, x = "", c = "") => `<div class="s4h ${c}"><span>${t}</span>${x}</div>`, packs = [...(k === "new" ? [["usual", OB_PACKS().usual.n, "Pages · Todo · Jelly"]] : []), ...["feed", "code", "life"].map(v => [v, OB_PACKS()[v].n, OB_PACKS()[v].r])];
  const edit = x => slide("s4e" + (F().svm === x.id ? " cur" : ""), F().svm === x.id && F().svx4 === x.id, `<div class="s4t"><input class="s4n" data-id="${x.id}" value="${esc(x.n)}" aria-label="${L("名字", "Name", "名前")}"><span class="s4b">${bt(L("去掉几样", "Trim", "減らす"), "svtrim", x.id, "s q")}${bt(L("复制", "Duplicate", "複製"), "svcopy", x.id, "s q")}${bt(L("删除", "Delete", "削除"), "svdel", x.id, "s q")}</span></div>`, SVROWS(true), `data-i="${x.id}"`);
  return `<div class="s4l${ed ? " sorting" : ""}">${own.length ? head(L("我存的", "Saved by me", "自分で保存したもの"), `<button class="s4m" data-a="svsort">${ed ? L("好了", "Done", "完了") : L("整理", "Manage", "整理")}</button>`) + own.map(x => ed ? edit(x) : row(x.id, x.n, x.r, "svuse")).join("") : ""}<div class="s4o"${ed ? " inert" : ""}>${head(own.length ? L("我备好的", "Prepared for you", "用意したもの") : L("或者挑一套我备好的", "Or pick one I've prepared", "または用意したものから"))}${packs.map(p => row(...p, "svpack")).join("")}</div></div>`;
}
const svGo = (el, fn) => { const b = $("b", el); if (b) b.style.viewTransitionName = "obname"; morph(fn); };
A.svpack = (v, el) => svGo(el, () => A.obpack(v)); A.svuse = (v, el) => svGo(el, () => { F().osv = v; A.obpack("mine"); });
A.svsort = () => morph(() => { F().sved = F().sved ? "" : "1"; Object.assign(F(), { svm: F().sved ? SAVED()[0].id : "", svx4: "", svo: "", svx: "" }); draw(); });
A.svtrim = v => { const on = F().svx4 !== v; Object.assign(F(), { svm: v, svx4: on ? v : "", svo: "", svx: on ? svOne(v).x || "" : F().svx }); slideTo(".s4e", F().svx4); };
A.svcopy = v => { const l = SAVED(), i = l.findIndex(x => x.id === v), id = "c" + Date.now(); Object.assign(F(), { svm: id, svx4: "" }); svPut([...l.slice(0, i + 1), { ...l[i], id, n: l[i].n + " 2" }, ...l.slice(i + 1)]); const el = $(`.s4n[data-id="${id}"]`); if (!still()) { const r = el.closest(".s4e"), h = r.offsetHeight; r.animate([{ height: 0, opacity: 0, overflow: "hidden" }, { height: h + "px", opacity: 1, overflow: "hidden" }], { duration: 260, easing: "cubic-bezier(.2,.8,.2,1)" }); } el.focus({ preventScroll: true }); el.select(); };
A.svdel = v => { const l = SAVED(), n = svOne(v).n, r = $(`.s4e[data-i="${v}"]`), go = () => { const left = l.filter(x => x.id !== v); Object.assign(F(), { svm: left[0]?.id || "", svx4: "", sved: left.length ? "1" : "" }); svPut(left); toast(L(`删掉了「${esc(n)}」，用它建的项目不受影响`, `Deleted “${esc(n)}”. Projects made with it stay as they are`, `「${esc(n)}」を削除しました。作成済みのプロジェクトはそのままです`), () => { F().sved = "1"; F().svm = v; svPut(l); }); }; if (!r || still()) return go(); r.animate([{ height: r.offsetHeight + "px", opacity: 1, overflow: "hidden" }, { height: 0, opacity: 0, overflow: "hidden" }], { duration: 220, easing: "cubic-bezier(.2,.8,.2,1)", fill: "forwards" }).onfinish = go; };
function svRename(el, keep) { const x = svOne(el.dataset.id), n = el.value.trim(); if (!x) return; if (!keep || !n) { el.value = x.n; return; } if (n !== x.n) F().svl = SAVED().map(y => y.id === x.id ? { ...y, n } : y); }
document.addEventListener("focusin", e => { const el = e.target; if (!el.matches?.(".s4n") || F().svm === el.dataset.id) return; Object.assign(F(), { svm: el.dataset.id, svx4: "" }); slideTo(".s4e", ""); $$(".s4e").forEach(r => r.classList.toggle("cur", r.dataset.i === el.dataset.id)); });
document.addEventListener("focusout", e => { if (e.target.matches?.(".s4n")) svRename(e.target, true); });

/* ---- 存成一套：工作台退后一步，内容化掉，只剩会存下来的架子；旁边是名字和五样，去掉哪样就从架子上淡掉 ---- */
const SVD0 = { svo: "", svx: "", svp: "", svname: null };
const SVPARTS = () => [["pl", L("5 个插件", "5 plugins", "プラグイン 5")], ["ro", L("2 个角色", "2 roles", "役割 2")], ["sk", L("1 项技能", "1 skill", "スキル 1")], ["wf", L("2 个工作流", "2 workflows", "ワークフロー 2")], ["ly", L("左右两栏", "Two panes", "左右 2 画面")]];
const svOff = k => (F().svx || "").split(",").includes(k), svGone = k => k === "wf" && F().svp;
const svTick = (k, t) => { const on = !svOff(k); return `<button class="ck${on ? " on" : ""}" role="checkbox" aria-checked="${on}" aria-label="${L("带上", "Include", "含める")} ${esc(t)}" data-a="svtick" data-v="${k}">${I("check")}</button>`; };
/* 全文：角色和工作流里可能写着这个项目的事，存之前看得到，也能单独去掉 */
const SVFULL = k => {
  const one = (id, n, body, w) => `<div class="s4q" data-k="${id}"><div class="fx">${w != null ? who(w) : ""}<span class="b">${n}</span><span class="sp"></span>${svTick(id, n)}</div>${body}</div>`;
  return { pl: () => `<p>${["Pages", "Dataset", "Todo", "Images", "Coding"].join(L("、", ", ", "・"))}</p>`,
    ro: () => one("ro1", L("编辑", "Editor", "編集"), `<p>${L("文稿先给我一版短的。对外的通知用您，不用感叹号。", "Give me a short draft first. Public notices stay polite, no exclamation marks.", "まず短い下書きを。対外のお知らせは丁寧に、感嘆符なしで。")}</p>`, 1) + one("ro2", L("制片", "Producer", "制作"), `<p>${L("场地和设备归你。场地方周一不回消息，要紧的事找林澈。", "Venue and gear are yours. The venue doesn't reply on Mondays; go to Lin Che when it's urgent.", "会場と機材を担当。会場は月曜に返信がないので、急ぎは林澈へ。")}</p>`, 2),
    sk: () => `<p>${L("写活动通知，在这个项目里自动用。", "Event notices, used automatically in this project.", "イベントのお知らせ。このプロジェクトでは自動で使用。")}</p>`,
    wf: () => one("wf1", L("快满时写提醒", "Nearly full reminder", "満席前のお知らせ"), `<p>${L("看", "Look at ", "")}<span class="s4k">${L("一张表", "a table", "表")}</span>${L("，剩不到 15 个位子，就请制片写提醒，发给 rin@riverside.example。", "; under 15 seats left, have the Producer write a reminder to rin@riverside.example.", "を見て、残り 15 席を切ったら、制作が rin@riverside.example へのお知らせを書く。")}</p>`) + one("wf2", L("放映前一天核对", "Day-before check", "前日の確認"), `<p>${L("列出没办完的待办，给我看一眼。", "List unfinished to-dos and show me.", "未完了の ToDo を挙げて見せる。")}</p>`) + `<p class="low sm">${L("空框里原来是报名表，用的时候再选；「自己跑」也到时再开。", "The blank was your signup table; pick one later. Running by itself is off until then.", "枠は申込表でした。使うときに選び、自動実行もそのときに。")}</p>`,
    ly: () => `<p>${L("左边 Pages，右边 Dataset。不记打开的是哪一篇。", "Pages left, Dataset right. Not which document was open.", "左に Pages、右に Dataset。開いていた文書は記録しません。")}</p>` }[k]();
};
const SVROWS = small => `<div class="s4s${small ? " small" : ""}">${SVPARTS().map(([k, t]) => svGone(k) ? `<div class="s4r"><div class="s4c"><span class="s4w">${L("工作流", "Workflows", "ワークフロー")}<small>${L("没读到，其余照存", "couldn't be read; the rest still saves", "読み取れず。ほかは保存できます")}</small></span>${bt(L("再读一次", "Try again", "もう一度"), "svagain", "", "s")}</div></div>` : slide("s4r" + (svOff(k) ? " off" : ""), F().svo === k, `<div class="s4c"><button class="s4w" data-a="svopen" data-v="${k}"><span>${t}</span>${I("down")}</button>${svTick(k, t)}</div>`, SVFULL(k), `data-i="${k}"`)).join("")}</div>`;
A.svopen = v => { F().svo = F().svo === v ? "" : v; slideTo(".s4r.s4", F().svo); };
A.svtick = (v, el) => {
  const s = new Set((F().svx || "").split(",").filter(Boolean)); s.has(v) ? s.delete(v) : s.add(v); F().svx = [...s].join(","); const on = !s.has(v);
  el.classList.toggle("on", on); el.setAttribute("aria-checked", on); (el.closest(".s4q") || el.closest(".s4r")).classList.toggle("off", !on);
  if (F().saving) svFrame(); else if (F().svx4) F().svl = SAVED().map(x => x.id === F().svx4 ? { ...x, x: F().svx } : x);
};
A.svagain = () => { F().svp = ""; svPan(); };
/* 架子：每一格写着是哪个插件；没勾的淡掉，去掉分屏就并成一格 */
function svFrame() {
  const app = $(".app"); app.classList.toggle("svone", svOff("ly")); $$(".s4u [data-k]").forEach(x => x.classList.toggle("dim", svOff(x.dataset.k) || svOff(x.dataset.k.slice(0, 2)) || !!svGone(x.dataset.k.slice(0, 2)))); app.classList.toggle("svnop", svOff("pl"));
  const b = $(".s4pan .bt.p"); if (b) b.disabled = SVPARTS().every(([k]) => svOff(k) || svGone(k));
}
const SVNAME = { doc: "Pages", data: "Dataset", home: L("首页", "Home", "ホーム"), code: "Coding", todos: "Todo" };
function svPan() {
  let p = $(".s4pan"); const fresh = !p; if (fresh) { p = document.createElement("div"); p.className = "s4pan"; p.setAttribute("role", "region"); $(".app").append(p); }
  const n = $("#svn")?.value ?? F().svname ?? L("放映活动", "Screening event", "上映イベント"); p.setAttribute("aria-label", L("把这套摆法存下来", "Save this setup", "この配置を保存"));
  p.innerHTML = `<div class="s4u" aria-hidden="true"><span data-k="ro1">${who(1)}${L("编辑", "Editor", "編集")}</span><span data-k="ro2">${who(2)}${L("制片", "Producer", "制作")}</span><span data-k="sk">${L("写活动通知", "Event notices", "イベントのお知らせ")}</span><span data-k="wf1">${L("快满时写提醒", "Nearly full reminder", "満席前のお知らせ")}</span><span data-k="wf2">${L("放映前一天核对", "Day-before check", "前日の確認")}</span></div><div class="s4v"><label class="low" for="svn">${L("把这套摆法存下来，叫它", "Save this setup as", "この配置を保存。名前は")}</label><input id="svn" class="s4big" value="${esc(n)}">${SVROWS()}<p class="low sm">${L("文稿、选好的对象、账号和密钥留在这里。", "Documents, chosen items, accounts and keys stay here.", "文書・選んだ項目・アカウント・キーはここに残ります。")}</p><div class="fx">${bt(L("存下来", "Save", "保存"), "scenesave", "", "p")}${bt(L("先不存", "Not now", "今はしない"), "svleave", "", "q")}</div></div>`;
  svFrame();
}
/* 每次重画之后：该退后就退后，该回来就回来 */
const svDraw0 = draw; draw = function () {
  svDraw0(); const on = !!F().saving, app = $(".app"), was = app.classList.contains("svback"); $$("#main .paper").forEach(x => { x.dataset.gh = SVNAME[base(x.dataset.id)] || meta(x.dataset.id).t; });
  if (on && !$(".s4pan")) svPan(); if (on !== was) { void $(".win").offsetWidth; app.classList.toggle("svback", on); $(".win").inert = $("#ft").inert = on; } if (!on) { app.classList.remove("svone", "svnop"); const p = $(".s4pan"); if (p) { if (still()) p.remove(); else { p.classList.add("out"); setTimeout(() => p.remove(), 150); } } }
};
A.svback = () => { Object.assign(F(), SVD0, { saving: "1" }); S.pop = null; S.conv = false; draw(); setTimeout(() => $("#svn")?.focus({ preventScroll: true }), still() ? 0 : 420); };
A.svleave = () => { F().saving = ""; draw(); };
A.scenesave = () => {
  const el = $("#svn"), n = el?.value.trim(); if (el && !n) return el.focus(); if ($(".s4pan .bt.p")?.disabled) return; const l = SAVED(), from = $(".win").getBoundingClientRect(), x = F().svx; F().saving = "";
  F().svl = [{ id: "s" + Date.now(), n, r: SAVED0()[0].r, x }, ...l.filter(y => y.id !== "mine")]; draw(); transfer({ left: from.left, top: from.top, right: from.right, bottom: from.bottom, width: from.width, height: from.height }, "proj", { n, i: "pack" });
  toast(L(`存好了「${esc(n)}」，新建项目时能挑`, `Saved “${esc(n)}”. Pick it when starting a project`, `「${esc(n)}」を保存しました。新規プロジェクトで選べます`), () => svPut(l));
};
document.addEventListener("keydown", e => {
  if (e.isComposing) return; const el = e.target, stop = () => { e.preventDefault(); e.stopImmediatePropagation(); };
  if (e.key === "Escape" && F().saving) { stop(); return A.svleave(); }
  if (e.key === "Escape" && F().sved && cur() === "first") { stop(); if (el.matches?.(".s4n")) svRename(el, false); return A.svsort(); }
  if (e.key !== "Enter" || !el.matches?.(".s4n,[data-pq],#pqb,#svn")) return; stop(); el.id === "svn" ? A.scenesave() : el.id === "pqb" ? A.prep() : el.matches(".s4n") ? el.blur() : pqKeep(el);
}, true);

/* 进屏 */
const two118 = [[["home", "doc:guide"], "doc:guide"], [["data:signup"], "data:signup"]];
const saveAt = (o = {}) => { at(two118, { m: "p:river", ratio: .5 }); $(".s4pan")?.remove(); Object.assign(F(), SVD0, { saving: "1" }, o); };
const savedAt = (o = {}) => { obAt({ ob: 2, obk: "new" }); Object.assign(F(), { svl: null, sved: "", svm: "", svx4: "", osv: "" }, SVD0, o); };
const sayAt = (me, ack) => { chatAt(); S.msgs["doc:guide"] = [{ me, att: [], to: null, ack, ok: false }]; draw(); talk(); };
const topicWas = A.topic; A.topic = i => { F().saving = ""; $(".s4pan")?.remove(); topicWas(i); };
batch("118-4", () => ({ n: L("动手前补问与存成一套", "Quick check and saved setups", "始める前の確認と保存したセット"), s: [
  ["prep", L("动手前补问", "Before starting", "始める前の確認"), L("一题一行，点答案就改；都对就按一下", "One line each. Tap an answer to change it", "1 問 1 行。答えを押すと変えられる"), () => prepAt()],
  ["prep-open", L("改一个答案", "Changing one", "答えを変える"), L("就地滑开，选一个或自己写", "Slides open in place. Pick one or write your own", "その場で開き、選ぶか自分で書く"), () => prepAt({ pq: "1" })],
  ["prep-mix", L("有一题猜不出", "One it can't guess", "推測できない質問"), L("有一题没有建议答案，就逐题问", "Without a suggestion for every question, each is asked in full", "1 つでも候補がなければ、1 問ずつ聞く"), () => prepAt({ pmix: "1" })],
  ["prep-done", L("答完接着办", "After answering", "回答のあと"), L("回答以你的话留下，助理接着刚才那件事", "Your answers stay as your words and the work goes on", "回答は自分の言葉で残り、作業が続く"), () => { prepAt({ pa1: "1", phold: "1" }); A.prep(); }],
  ["prep-none", L("不用问就不问", "Nothing to ask", "聞く必要がないとき"), L("话里都有了，直接建好", "It was all in your message, so it's done", "必要なことは書いてあるので、そのまま作成"), () => sayAt(L("记个待办：周五前交稿", "Add a to-do: hand in the draft by Friday", "ToDo に追加：金曜までに原稿を提出"), `${L("记好了：<b>交稿</b>，周五截止。", "Added: <b>hand in the draft</b>, due Friday.", "追加しました：<b>原稿を提出</b>（金曜まで）。")} ${bt(L("撤销", "Undo", "元に戻す"), "toast", L("撤销了", "Undone", "元に戻しました"), "s q")}`)],
  ["ob-save", L("存成一套", "Save a setup", "セットとして保存"), L("工作台退后一步，内容化掉，剩下的就是会存的", "The workbench steps back and its content fades. What is left is what's saved", "ワークベンチが一歩下がり、中身が消えて残ったものが保存される"), () => saveAt()],
  ["save-trim", L("去掉几样", "Leave some out", "いくつか外す"), L("去掉哪样，就从架子上淡掉", "What you leave out fades from the frame", "外したものは枠から消える"), () => saveAt({ svx: "sk,ly" })],
  ["save-role", L("看角色全文", "Read a role", "役割の全文"), L("就地展开；写着项目里的事，能单独去掉", "Opens in place. Leave one out if it mentions this project", "その場で開く。プロジェクトの内容があれば外せる"), () => saveAt({ svo: "ro" })],
  ["save-flow", L("看工作流全文", "Read a workflow", "ワークフローの全文"), L("手写的字照带，选好的表空出来", "Your words come along; the chosen table is left blank", "書いた文は含め、選んだ表は空欄にする"), () => saveAt({ svo: "wf" })],
  ["save-part", L("有一样没读到", "One part unread", "一部が読めない"), L("说清是哪一样，其余照存", "Says which. The rest still saves", "どれかを示し、ほかは保存できる"), () => saveAt({ svp: "1" })],
  ["save-ask", L("让助理存", "Ask the assistant", "アシスタントに頼む"), L("助理只给按钮，你看过才存", "It only offers a button. You look, then save", "ボタンを出すだけ。確認してから保存"), () => sayAt(L("这套摆法挺顺手，存下来下次用", "This setup works well. Keep it for next time", "この配置は使いやすいので、次のために残したい"), `${L("能存。文稿和账号不带。", "I can. Documents and accounts stay out.", "保存できます。文書とアカウントは含めません。")}<div style="margin-top:10px">${bt(L("看一眼再存", "Look and save", "確認して保存"), "svback", "")}</div>`)],
  ["saved", L("挑一套", "Pick one", "セットを選ぶ"), L("只剩名字，指到才说里面有什么", "Just names. Point at one to see what's in it", "名前だけ。指すと中身が出る"), () => savedAt()],
  ["saved-edit", L("整理我存的", "Manage mine", "保存したものを整理"), L("就在名字上改，别的先暗下去", "Edit right on the names while the rest dims", "名前の上でそのまま編集。ほかは薄くなる"), () => savedAt({ sved: "1", svm: "mine" })],
  ["saved-trim", L("去掉几样", "Trim one", "中身を減らす"), L("在名字下面滑开，和保存时是同一份", "Slides open under the name, the same list as saving", "名前の下に開く。保存時と同じ一覧"), () => savedAt({ sved: "1", svm: "mine", svx4: "mine" })],
  ["saved-plan", L("用它开新项目", "Start from it", "これで始める"), L("说清哪些要重新选、什么是关着的", "Says what to pick again and what is off", "選び直すものとオフのものを示す"), () => obAt({ ob: 6, obk: "new", o1: "mine", osv: "" })]
] }));
