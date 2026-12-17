/* 91-0c 列表：左边是目录，一列文字，按插件分组；点组名，这个插件的列表铺成整页；目录收起后剩「1 / 3」
   每一行的字段：v 打开哪个，n 名字，s 状态，w 谁在办，x 近况，t 时间，sum 摘要（整页时写在名字后面） */
const NS = v => ({ "doc:guide": isDone("guide") ? "" : "you", "doc:vol": "run", "data:signup": isDone("cap") ? "" : "you", "code:signup": isDone("npm") ? "run" : "you", modern: F().md ? "run" : "you", "plan:signup": F().plan ? "run" : "", "ext:cc": F().exs === "stop" ? "" : "run" })[v] || "";
Object.assign(LIST, {
  pages: () => ({
    t: L("文稿", "Documents"), add: L("新建", "New"), menu: 1, many: 1, full: 1,
    g: S.m === "p:me" ? [["", [["doc:notes", L("音箱往前挪两米", "speakers two metres forward"), "16:05"], ["doc:films", "", L("周二", "Tue")], ["doc:sound", "", L("12 月 14 日", "Dec 14")]].map(([v, x, t]) => ({ v, n: ORIG()[v].t, r: reach(v).length ? L(`在 ${reach(v).length} 个项目里`, `in ${reach(v).length} project${reach(v).length > 1 ? "s" : ""}`, `${reach(v).length} 件で公開中`) : "", x, t }))]]
      : [[L("河岸放映会", "Riverside screening"), [{ v: "doc:guide", n: L("周六入场指引", "Saturday entry guide"), s: NS("doc:guide"), w: 1, x: L("场地改了时间和入口", "the venue moved time and gate"), t: "14:20" }, { v: "doc:vol", n: L("志愿者提醒", "Volunteer reminder"), s: "run", w: 1, x: L("写到第二段", "on the second paragraph"), t: L("刚刚", "now") }, ...PB.copies.map((c, i) => ({ v: "cp:" + i, n: ORIG()[c.o].t, x: L(`从个人空间的${vn(c.n)}另存`, `saved from version ${c.n}`, `${vn(c.n)}から保存`), t: L("刚刚", "now") })), { n: L("致谢词", "Thank-you notes"), w: null, x: L("还差赞助方", "sponsors missing"), t: L("周二", "Tue") }]],
        [L("办完", "Done"), [{ n: L("场地借用申请", "Venue request"), s: "ok", w: 2, t: L("12 月 5 日", "Dec 5") }, { n: L("试映反馈", "Preview feedback"), s: "ok", w: 1, t: L("12 月 1 日", "Dec 1") }], 1]]
  }),
  tables: () => ({ t: L("表格", "Tables"), add: L("新建", "New"), many: 1, full: 1, g: [["", S.m === "p:me" ? [{ v: "tb:shift", n: ORIG()["tb:shift"].t, r: L(`在 ${reach("tb:shift").length} 个项目里`, `in ${reach("tb:shift").length} project${reach("tb:shift").length > 1 ? "s" : ""}`, `${reach("tb:shift").length} 件で公開中`), t: L("12 月 14 日", "Dec 14") }] : [{ v: "data:signup", n: L("报名表", "Signups"), s: NS("data:signup"), w: 2, x: L("夜场容量等你定", "night show capacity needs you"), t: "10:12" }, { n: L("设备清单", "Equipment"), w: 2, x: L("12 样，缺一组电池", "12 items, one battery missing"), t: L("周三", "Wed") }, { n: L("开销", "Costs"), w: null, t: L("周一", "Mon") }]]] }),
  feed: () => ({ t: L("资料与来信", "Sources and letters"), many: 1, full: 1, wide: 1, g: [["", ARTS().map((a, i) => ({ v: a[0], n: a[1], sum: (a[3][0] || L("没有字幕，只有标题和简介", "No captions, title and description only")).replace(/<[^>]+>/g, ""), x: a[2], t: [L("周五", "Fri"), L("周五", "Fri"), L("周四", "Thu"), L("周四", "Thu"), L("周三", "Wed"), L("周二", "Tue")][i], s: "" }))]] }),
  coding: () => ({
    t: L("会话", "Sessions"), add: L("新会话", "New session"), full: 1,
    g: [[L("报名页", "Signup page"), [{ v: "code:signup", n: L("场次选择", "Session picker"), s: NS("code:signup"), w: 3, x: isDone("npm") ? L("在补用例，12/14", "adding tests, 12 of 14") : L("等 2 个依赖", "needs 2 packages"), t: "14:31" }, ...(F().fork ? [{ v: "code:fork", n: L("场次选择 · 换个做法", "Session picker, another way"), w: 3, t: L("刚刚", "now") }] : []), { v: "plan:signup", n: L("场次选择的做法", "How to build it"), s: NS("plan:signup"), w: 3, x: L("4 步，1 处要你定", "4 steps, 1 for you"), t: "13:02" }]],
      [L("别的", "Others"), [{ v: "modern", n: L("换掉旧海报页", "Replace the poster page"), s: NS("modern"), w: 3, x: L("摸清了，等你定", "surveyed, waiting on you"), t: L("昨天", "Yesterday") }, { n: L("手机上字太小", "Text too small on phones"), w: 3, t: L("周二", "Tue") }]],
      [L("外部工具里的", "In outside tools"), [{ v: "ext:cc", n: "Claude Code", s: NS("ext:cc"), x: L("报名页检查", "signup page check"), t: "14:28" }, { v: "ext:cursor", n: "Cursor", t: L("昨天", "Yesterday") }]]]
  })
});
const SLAB = s => ({ you: L("等你", "Needs you"), run: L("在办", "Running"), ok: L("办完", "Done"), "": L("放着的", "Resting") })[s || ""];
const ckOf = r => `<span class="ck ${S.sel.includes(r.v) ? "on" : ""}" role="checkbox" aria-checked="${S.sel.includes(r.v)}" aria-label="${L("选上", "Select")}" data-a="sel" data-v="${r.v}">${I("check")}</span>`;
/* 一行：窄的时候只有名字和一个记号；整页时把近况、谁、时间摆开，状态挂在标题线外面 */
const lrow = (r, o = {}) => {
  const ok = r.a || (r.v && reg(r.v)), a = ok ? r.a || "open" : "toast", v = ok ? r.v : none(), at0 = `data-a="${a}" data-v="${esc(v || "")}" ${r.v && !r.a && ok ? 'draggable="true"' : ""}`, ck = o.many && ok && !r.a ? ckOf(r) : "";
  if (o.full) return `<button class="rw lr ${o.cur ? "cur" : ""}" ${at0} ${r.id ? `id="${r.id}"` : ""}><span class="lead">${st(r.s || "")}${ck}</span><span class="nm el">${r.n}${r.sum ? `<span class="low" style="font-weight:400;margin-left:12px">${r.sum}</span>` : ""}</span><span class="x el hidn">${r.x || ""}</span><span class="wh hidn">${r.w === undefined ? "" : r.w === null ? L("我", "Me") : who(r.w) + ROLES()[r.w][0]}</span><span class="tm">${r.t || ""}</span></button>`;
  const side = r.r ?? (r.s ? st(r.s) : ""); return `<button class="rw ${o.cur ? "cur" : ""} ${r.s && r.s !== "ok" ? "live" : ""}" ${at0}><span class="nm el">${r.n}</span><span class="r">${side}${ck}</span></button>`;
};
const doneOn = k => F()["dn" + k];
function LISTPAGE(l, id, i) {
  const lg = +(F().lg || 0), rows = l.g.flatMap(([n, r, d]) => r.map(x => ({ ...x, g: n, d }))), by = lg === 1 ? r => SLAB(r.s) : lg === 2 ? r => (r.w === undefined ? L("没有人", "No one") : r.w === null ? L("我", "Me") : ROLES()[r.w][0]) : null, order = lg === 1 ? ["you", "run", "", "ok"].map(SLAB) : null;
  const gs = by ? [...new Set(rows.map(by))].sort((a, b) => (order ? order.indexOf(a) - order.indexOf(b) : 0)).map(n => [n, rows.filter(r => by(r) === n), n === SLAB("ok")]) : l.g;
  return `<div class="sc"><div class="lh"><h1 class="pg">${l.t}<span class="num">${rows.filter(r => r.s !== "ok").length}</span></h1><span class="sp"></span>${F().lf ? `<input class="tx" id="lq" style="width:200px;height:34px" placeholder="${L("筛", "Filter")}" aria-label="${L("筛", "Filter")}">` : ib("search", L("筛", "Filter"), "lfind")}${l.g.length > 1 || rows.some(r => r.s) ? `<span class="sm nw">${tok("lg", [L("原来的分组", "My groups"), L("按状态", "By status"), L("按谁在办", "By person")])}</span>` : ""}${l.add ? bt(I("plus") + l.add, l.menu ? "pop" : "toast", l.menu ? "new" : L("直接开始写就行", "Just start typing"), "newb", "") : ""}</div>${gs.map(([n, r, d]) => `${n ? (d ? `<button class="lg" data-a="set" data-v="dn${l.t}=!" aria-expanded="${!!doneOn(l.t)}">${I(doneOn(l.t) ? "down" : "chev")}${n}<span class="num">${r.length}</span></button>` : `<div class="lg">${n}<span class="num">${r.length}</span></div>`) : `<div style="height:14px"></div>`}${d && !doneOn(l.t) ? "" : `<div class="lrs">${r.map(x => lrow(x, { full: 1, many: l.many, cur: x.v === id })).join("")}</div>`}`).join("")}</div>`;
}
const PAGER = (id, i) => { const m = meta(id), l = m.list && LIST[m.list](id), f = l ? l.g.flatMap(g => g[1]).filter(r => r.v && !r.a && reg(r.v)) : [], k = f.findIndex(r => r.v === id); return f.length > 1 && k >= 0 ? `<span class="pgr">${ib("back", L("上一条", "Previous"), "flip", i + "|" + (f[k - 1]?.v || ""), "", f[k - 1] ? "" : "disabled")}<button class="bt q s num" style="padding:0 6px" id="pg${i}" data-a="pager" data-v="${i}" aria-label="${L("第几条，点开列表", "Position. Open the list")}">${k + 1} / ${f.length}</button>${ib("chev", L("下一条", "Next"), "flip", i + "|" + (f[k + 1]?.v || ""), "", f[k + 1] ? "" : "disabled")}</span>` : ""; };
A.flip = v => { const [i, id] = spl(v); if (id) open(id, { place: 1, pane: i }); };
A.pager = v => { F().pgp = +v; A.pop("at|pager"); };
POPS.pager = () => { const i = F().pgp || 0, id = S.p[i].cur, l = LIST[meta(id).list](id); return { at: "#pg" + i, w: 280, h: l.g.map(([n, r]) => (n ? gh(n) : "") + r.map(x => { const ok = x.v && reg(x.v); return rw({ n: x.n, cur: x.v === id, r: x.r ?? (x.s ? st(x.s) : ""), a: ok ? "flip" : "toast", v: ok ? i + "|" + x.v : none() }); }).join("")).join("") }; };
/* 点组名，列表铺成整页；点一行进去，Esc 回到整页 */
A.dlist = v => { const [i, k] = spl(v); A.plug(i + "|" + Object.keys(PK()).find(x => PK()[x][2] === (k === "slides" ? "ppt:intro" : k))); };
A.lfind = () => { F().lf = 1; draw(); $("#lq")?.focus(); };
document.addEventListener("input", e => { if (e.target.id !== "lq") return; const q = e.target.value.trim().toLowerCase(); $$(".full .lr").forEach(x => { x.style.display = x.textContent.toLowerCase().includes(q) ? "" : "none"; }); });
/* 键盘：上下走，回车开，X 勾上，Esc 回到整页 */
document.addEventListener("keydown", e => {
  const r = e.target.closest?.(".li .rw, .lrs .rw"); if (!r || e.metaKey || e.ctrlKey || e.isComposing) return; const k = e.key.toLowerCase(), all = [...r.closest(".sc").querySelectorAll(".rw")].filter(x => x.offsetParent), i = all.indexOf(r);
  if (k === "arrowdown" || k === "j") { e.preventDefault(); all[Math.min(all.length - 1, i + 1)].focus(); } if (k === "arrowup" || k === "k") { e.preventDefault(); all[Math.max(0, i - 1)].focus(); } if (k === "x" && $(".ck", r)) { const v = r.dataset.v; A.sel(v); $(`.rw[data-v="${v}"]`)?.focus(); }
});

/* 目录：一个窗口一份，默认收起，点左上角打开。灰字是放着的，深字是有动静的，当前这条前面一个点；每组最多列五条，其余点组名去看。只列眼前开着的插件（决定 104），项目里另有一组引用 */
LIST.dir = () => ({ t: L("目录", "Directory"), g: [] });
const TINT = { pages: "#cf5a3c", tables: "#2c8a68", slides: "#5a5fd0", feed: "#ab4c8c", coding: "#3976c8", flows: "#7d55c7" }, HEAD = { sets: "gear", packs: "pack", made: "brush", memc: "note", slides: "slides", files: "branch" };
const GRP = () => [["pages", "doc"], ["tables", "table"], ["slides", "slides"], ["feed", "mail"], ["coding", "code"], ["flows", "spark"]].filter(([k]) => S.p.some(p => k === (meta(p.cur).list || "") || (k === "slides" && base(p.cur) === "ppt"))).map(([k, i]) => ({ k, i, l: k === "slides" ? { t: L("演示", "Slides"), g: [["", [{ v: "ppt:intro", n: L("放映介绍", "Screening intro") }]]] } : LIST[k]() }));
function DIR(id, i, full) {
  const k = meta(id).list, row = (r, o) => lrow({ ...r, sum: "" }, o); let n = 0;
  if (INNER(k)) { const l = LIST[k](id); return `<div class="dgh">${I(HEAD[k] || meta(id).i)}<span class="el">${l.t}</span>${l.add ? ib("plus", l.add, "toast", L("直接开始写就行", "Just start typing")) : ""}</div>` + l.g.map(([g, rows]) => (g ? gh(g) : n++ ? `<div style="height:14px"></div>` : "") + rows.map(r => row(r, { many: l.many, cur: r.cur ?? r.v === id })).join("")).join(""); }
  const top = S.m === "p:me" || S.m[0] === "p" ? ["home", "todos", "cal"] : ["home", "todos"], link = v => `<button class="rw top ${v === id ? "cur" : ""}" data-a="open" data-v="${v}"><span class="nm el">${meta(v).t}</span></button>`;
  return top.map(link).join("") + PBDIR.REFG(id) + GRP().map(({ k: g, i: ic, l }) => { const rows = l.g.filter(x => !x[2]).flatMap(x => x[1]), here = full && g === k, cap = rows.length > 5 ? 4 : 5; return `<div class="dgh ${here ? "cur" : ""}" style="--tint:${TINT[g]}"><button data-a="dlist" data-v="${i}|${g}" title="${L("看全部", "See all")}">${I(ic)}<span class="el">${l.t}</span></button>${l.add ? (l.menu ? ib("plus", l.add, "pop", "new", "newb") : ib("plus", l.add, "toast", L("直接开始写就行", "Just start typing"))) : ""}</div>${rows.slice(0, cap).map(r => PBDIR.ROW(r, row(r, { many: l.many, cur: !full && r.v === id }))).join("")}${rows.length > cap ? `<button class="rw" data-a="dlist" data-v="${i}|${g}"><span class="nm">${L(`还有 ${rows.length - cap} 条`, `${rows.length - cap} more`)}</span></button>` : ""}`; }).join("");
}

/* 待办也是同一张列表：没有单独的正文，所以一直是整页 */
REG.todos = {
  meta: () => ({ t: L("待办", "To-dos"), i: "todo", wide: 874, plain: 1 }),
  render(id) {
    const rep = REPS()[+(F().rp || 0)][0], T = [["t1", L("核对放映设备", "Check the projector"), L("每场前一天", "The day before each show"), 2], ["t2", L("续租投影仪", "Renew the projector rental"), L("每季度第一个周一", "First Monday of the quarter"), null], ["t3", L("交场地费", "Pay the venue fee"), rep, null]];
    const row = (v, n, r, w, rp) => `<div class="rw lr"><button class="lead" data-a="set" data-v="${v}=!" aria-pressed="${!!F()[v]}" aria-label="${n}">${st(F()[v] ? "ok" : "")}</button><span class="nm el ${F()[v] ? "low" : ""}">${n}</span><button class="bt q s hidn" style="font-weight:450;color:var(--low)" id="r-${v}" data-a="pop" data-v="at|rep">${r}</button><span class="wh hidn">${w === null ? L("我", "Me") : who(w) + ROLES()[w][0]}</span><span class="tm">${rp}</span></div>`;
    const wait = (k, av, n, l) => `<div class="lg"><span class="av">${av}</span>${L("等" + n, "Waiting on " + n)}<span class="num">${l.length}</span><span class="sp"></span>${F()[k] ? `<span class="low sm">${L("催过了，刚刚", "Nudged just now")}</span>` : bt(l.length > 1 ? L("两件一起催", "Nudge about both") : L("催一下", "Nudge"), "nudge", k, "s")}</div><div class="lrs">${l.map(([t, d]) => `<div class="rw lr"><span class="lead">${st("")}</span><span class="nm el">${t}</span><span class="tm">${L(d + " 天了", d === 1 ? "1 day" : d + " days")}</span></div>`).join("")}</div>`;
    return `<div class="sc"><div class="lh"><h1 class="pg">${L("待办", "To-dos")}<span class="num">6</span></h1><span class="sp"></span>${ib("search", L("筛", "Filter"), "toast", none())}${bt(I("plus") + L("加一条", "Add"), "toast", L("在下面说一句也行", "Or say it below"))}</div><div class="lg">${L("要做的", "To do")}<span class="num">3</span></div><div class="lrs">${T.map(([v, n, r, w], i) => row(v, n, r, w, [L("周五", "Fri"), L("1 月 4 日", "Jan 4"), REPS()[+(F().rp || 0)][1][0].replace(/2027 年 /, "")][i])).join("")}</div>${wait("n1", L("场", "V"), L("场地方", "the venue"), [[L("露台借用时间", "Terrace booking"), 3], [L("电源在哪一侧", "Which side has power"), 2]])}${wait("n2", L("陈", "C"), L("陈默", "Chen Mo"), [[L("片尾名单", "End credits"), 1]])}<button class="lg" data-a="set" data-v="dntodo=!" aria-expanded="${!!F().dntodo}">${I(F().dntodo ? "down" : "chev")}${L("办完", "Done")}<span class="num">2</span></button>${F().dntodo ? `<div class="lrs">${[[L("借到二十把椅子", "Borrowed twenty chairs"), L("周三", "Wed")], [L("订好海报纸", "Ordered poster paper"), L("周一", "Mon")]].map(([n, t]) => `<div class="rw lr"><span class="lead">${st("ok")}</span><span class="nm el low">${n}</span><span class="tm">${t}</span></div>`).join("")}</div>` : ""}</div>`;
  }
};
const listAt = (c, o = {}, p = {}) => { Object.assign(F(), { lg: 0, lf: "", ...o }); one(c, p.o); if (p.full) S.p[0].full = true; if (p.dir) S.dirOn = true; draw(); };
const L0 = BATCHES.find(b => b.b === "91-0c"), f0 = L0.f;
L0.f = () => { const x = f0(), keep = x.s.filter(s => s[0] !== "pages"); return { ...x, s: [
  ["dirc-off", L("目录默认收起", "Directory, closed"), L("平时只看正文；点左上角打开，每个空间各记各的", "Just the page. Open it from the top left"), () => listAt("doc:guide")],
  ["dirc", L("点开以后", "Directory, open"), L("一列文字：灰的是放着的，深的是有动静的，当前这条前面一个点", "Plain text: grey is resting, dark is active, a dot marks where you are"), () => { listAt("doc:guide", {}, { dir: 1 }); if (!wide()) { S.p[0].peek = true; draw(); } }],
  ["dir", L("窄的时候", "When narrow"), L("点左上角，目录浮在正文上，正文虚化；点别处就收起", "Tap the top-left. It floats over the blurred page, tap elsewhere to close"), () => { at([[["home", "doc:guide", "doc:vol"], "doc:guide"], [["data:signup", "art:1"], "data:signup"]]); S.p[S.fp = 0].peek = true; draw(); }],
  ["list-full", L("列表：整页", "List: full page"), L("点组名「文稿」，它的列表铺在正文那张纸上：状态、近况、谁、时间对齐", "Tap “Documents” and its list fills the page, all lined up"), () => listAt("doc:guide", {}, { full: 1 })],
  ["list-status", L("换个分法", "Regroup"), L("按状态、按谁在办；原来的分组不动", "By status or person. Your groups are kept"), () => listAt("code:signup", { lg: 1 }, { full: 1, o: { m: "m:signup" } })],
  ["list-fold", L("不开目录也能翻", "Paging without it"), L("页头有「2 / 7」，左右翻；点数字看这一组", "“2 / 7” on the page. Tap the number for the group"), () => { listAt("art:2"); A.pager("0"); }],
  ["list-todo", L("同一套：待办", "Same list: to-dos"), L("没有正文的就一直是整页，行的样子一样", "No body to open, so it stays a full page"), () => { F().rp = 0; F().n1 = F().n2 = false; one("todos", { m: "p:me" }); }],
  ...keep] }; };
