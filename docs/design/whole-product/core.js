/* 骨架：页签、双栏、分屏、侧边栏、底部三块、从输入框长出来的对话。内容在 scenes.js。全部是模拟数据。 */
const root = document.documentElement;
const S = {
  lang: "zh", mode: root.dataset.theme || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"), w: "full",
  m: "m:v23", p: [], fp: 0, dir: "h", ratio: .5, side: null, conv: false, max: false, inf: "info", wait: false, work: {}, last: "doc:ann",
  done: {}, wq: [], wi: 0, f: {}, msgs: {}, shelf: 3, pop: null, topics: false, tour: -1, when: "now", to: 0, rec: false, dsk: false, tone: 0, ah: 258
};
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const L = (z, e) => (S.lang === "zh" ? z : e), F = () => S.f, isDone = id => id in S.done;
const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const still = () => root.classList.contains("still") || matchMedia("(prefers-reduced-motion: reduce)").matches;

const P = {
  doc: "M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6", code: "M8 8l-4 4 4 4M16 8l4 4-4 4M13.5 5l-3 14", table: "M4 5h16v14H4zM4 10h16M4 14.5h16M10 10v9", slides: "M4 4h16v11H4zM12 15v5M8 20h8",
  feed: "M5 5a14 14 0 0114 14M5 11a8 8 0 018 8M6 18h.01", check: "M5 12.5l4.5 4.5L19 7.5", todo: "M4 6l1.5 1.5L8 5M4 13l1.5 1.5L8 12M11 6.5h9M11 13.5h9M11 19h9", cal: "M4 6h16v14H4zM4 10h16M8 3.5V7M16 3.5V7",
  chat: "M4 5h16v11H10l-4 4v-4H4z", plus: "M12 5v14M5 12h14", x: "M6 6l12 12M18 6L6 18", up: "M12 19V5M6 11l6-6 6 6", mic: "M12 4a3 3 0 00-3 3v4a3 3 0 006 0V7a3 3 0 00-3-3zM6 11a6 6 0 0012 0M12 17v3",
  tray: "M4 13l3-8h10l3 8v6H4zM4 13h5l1 2.5h4l1-2.5h5", search: "M11 5a6 6 0 100 12 6 6 0 000-12zM15.5 15.5L20 20", gear: "M5 7h9M18 7h1M5 12h1M10 12h9M5 17h7M16 17h3M16 5v4M8 10v4M14 15v4", bell: "M6 16V11a6 6 0 0112 0v5l1.5 2h-15zM10 20.5h4",
  branch: "M7 4v11M7 15a2.5 2.5 0 100 5 2.5 2.5 0 000-5zM17 4a2.5 2.5 0 100 5 2.5 2.5 0 000-5zM17 9c0 4-5 4-8 6.5", globe: "M12 4a8 8 0 100 16 8 8 0 000-16zM4 12h16M12 4c5 5 5 11 0 16-5-5-5-11 0-16z", play: "M8 5l11 7-11 7z", back: "M15 5l-7 7 7 7", chev: "M9 5l7 7-7 7", down: "M6 9l6 6 6-6",
  redo: "M19 6v5h-5M19 11a7.5 7.5 0 10-1.5 6", note: "M5 4h14v11l-5 5H5zM14 20v-5h5M8.5 9h7M8.5 12.5h4", look: "M12 4a8 8 0 100 16zM12 4a8 8 0 010 16", plug: "M9 3v5M15 3v5M6 8h12v3a6 6 0 01-12 0zM12 17v4", disk: "M4 7c0-4 16-4 16 0v10c0 4-16 4-16 0zM4 7c0 4 16 4 16 0M4 12c0 4 16 4 16 0",
  mail: "M4 6h16v12H4zM4 7l8 6 8-6", folder: "M4 6h6l2 2h8v11H4z", flag: "M6 21V4h11l-2.5 4L17 12H6", shield: "M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6z", img: "M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15 9h.01", brush: "M4 20c3 0 5-1 5-4l9-11 2 2L9 17",
  send: "M5 12h14M13 6l6 6-6 6", edit: "M5 19l1-4L16 5l3 3L9 18z", term: "M4 5h16v14H4zM8 10l3 2.5L8 15M13 15h3", grid: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z", spark: "M12 4l1.8 5.2L19 11l-5.2 1.8L12 18l-1.8-5.2L5 11l5.2-1.8z",
  list: "M4 5h16v14H4zM9.5 5v14", side: "M4 5h16v14H4zM14.5 5v14", split: "M4 5h16v14H4zM12 5v14", vsplit: "M4 5h16v14H4zM4 12h16", one: "M4 5h16v14H4z", max: "M9 4H4v5M15 20h5v-5M4 4l6 6M20 20l-6-6"
};
const I = n => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="${P[n] || P.doc}"/></svg>`;
const st = s => `<span class="st ${s}" role="img" aria-label="${{ you: L("等你", "Waiting for you"), run: L("在办", "Running"), ok: L("办完", "Done") }[s] || ""}">${s === "ok" ? I("check") : ""}</span>`;
const bt = (t, a, v, c = "", x = "") => `<button class="bt ${c}" data-a="${a}" data-v="${esc(v ?? "")}" ${x}>${t}</button>`;
const ib = (i, t, a, v = "", c = "", x = "") => `<button class="ib ${c}" data-a="${a}" data-v="${esc(v)}" aria-label="${t}" title="${t}" ${x}>${I(i)}</button>`;
const sw = (on, a, v, t) => `<button class="sw" role="switch" aria-checked="${!!on}" aria-label="${esc(t)}" data-a="${a}" data-v="${esc(v)}"></button>`;
const seg = (cur, list, a = "set") => `<span class="seg">${list.map(([v, t]) => `<button data-a="${a}" data-v="${v}" aria-pressed="${v === cur}">${t}</button>`).join("")}</span>`;
const src = (n, v) => `<sup class="src"><button data-a="open" data-v="${v}" class="${S.side === v ? "cur" : ""}" aria-label="${L("看依据", "Source")} ${n}">${n}</button></sup>`;
const gh = t => `<div class="gh">${t}</div>`, say = t => `<div class="ans">${t}</div>`;
const rw = o => `<button class="rw ${o.cur ? "cur" : ""}" data-a="${o.a || "open"}" data-v="${o.v || ""}" ${o.drag ? 'draggable="true"' : ""}>${o.i ? I(o.i) : ""}<span class="nm el">${o.n}</span>${o.f ? `<span class="dim el">${o.f}</span>` : ""}<span class="r">${o.r || ""}</span></button>`;

const base = id => id.split(":")[0], reg = id => REG[id] || REG[base(id)];
const meta = id => { const m = reg(id).meta; return { place: "c", i: "doc", ...(typeof m === "function" ? m(id) : m) }; };
const W = () => $(".app").clientWidth, kind = () => (W() < 640 ? "phone" : W() < 1120 ? "mid" : "full");
const cur = (i = S.fp) => S.p[i]?.cur, scope = () => (cur() === "chat" ? S.last : cur()), showing = id => S.p.some(p => p.cur === id);
let CX = { place: "c", p: 0 };
/* 页头：列表开关在左，这一页的动作在右 */
const hd = (id, extra = "") => {
  const m = meta(id), shut = v => ib("x", L("收起", "Close"), "shut", v);
  if (CX.place !== "c") return `<header class="hd"><span class="tt el">${m.t}</span><span class="sp"></span>${extra}${CX.place === "conv" ? ib("split", L("放到分屏里", "Move to a split"), "dock", "", "hidn2") + ib("max", S.max ? L("还原", "Restore") : L("放大", "Enlarge"), "cvmax") : ""}${shut(CX.place)}</header>`;
  return `<header class="hd">${m.list ? ib("list", L("列表", "List"), "list", CX.p) : "<span style='width:6px'></span>"}${m.h ? `<span class="tt el">${m.t}</span>` : `<span class="dim sm el">${m.sub || ""}</span>`}<span class="sp"></span>${extra}${left().length ? `<button class="ib pho" data-a="open" data-v="wait" aria-label="${L("等你", "Waiting for you")} ${left().length}">${st("you")}</button>` : ""}</header>`;
};

/* 一张纸自己看宽度：够宽常驻两栏；分屏里先收起列表，点一下又是两栏；再窄就一次一边 */
const size = x => { const w = x.clientWidth; x.classList.toggle("nar", w < 760); x.classList.toggle("tiny", w < 580); };

/* ---- 画 ---- */
const tabs = i => { const p = S.p[i]; let g = null; return p.tabs.map(id => { const m = meta(id), k = m.g || m.i, d = g !== null && g !== k ? '<span class="vl"></span>' : ""; g = k; return `${d}<div class="tab ${id === p.cur ? "cur" : ""}" role="tab" tabindex="0" aria-selected="${id === p.cur}" draggable="true" data-a="tab" data-v="${i}|${id}" title="${esc(m.t)}">${I(m.i)}<span class="el">${m.t}</span><button class="tx" data-a="untab" data-v="${i}|${id}" aria-label="${L("关掉", "Close")} ${esc(m.t)}">${I("x")}</button></div>`; }).join(""); };
function page(i) {
  const p = S.p[i], id = p.cur, m = meta(id); CX = { place: "c", p: i }; const l = m.list && LIST[m.list](id), ct = reg(id).render(id);
  const li = l ? `<div class="li"><header class="hd"><span class="tt el">${l.t}</span><span class="sp"></span>${l.add ? ib("plus", l.add, "toast", l.addv || L("直接开始写就行", "Just start typing")) : ""}</header><div class="sc">${l.g.map(([n, rows]) => (n ? gh(n) : "") + rows.map(r => rw({ ...r, a: r.v && reg(r.v.split("|")[0]) ? r.a : "toast", v: r.v && (r.a || reg(r.v)) ? r.v : L("原型里这份没展开", "Not expanded in this prototype"), cur: r.cur ?? r.v === id, drag: !!(r.v && reg(r.v) && !r.a) })).join("")).join("")}</div></div>` : "";
  return `<div class="paper ${p.nolist ? "nolist" : ""} ${p.peek ? "peek" : ""}" data-p="${i}">${li}<div class="ct">${ct}</div></div>`;
}
function draw() {
  const app = $(".app"), k = kind(), main = $("#main"), keep = {}; $$(".paper", main).forEach(x => { const b = $(".ct .sc", x), l = $(".li .sc", x); keep[x.dataset.p + x.dataset.id] = [b?.scrollTop, l?.scrollTop]; });
  const bare = meta(cur()).bare, two = S.p.length > 1 && k !== "phone"; app.classList.toggle("phone", k === "phone"); app.classList.toggle("mid", k === "mid"); app.classList.toggle("bare", !!bare); main.className = "main " + (two ? (S.dir === "v" ? "v" : "duo") : "");
  const show = two ? [0, 1] : [S.fp], sideOn = S.side && !bare;
  const sd = $("#side"), was = sd.dataset.id; sd.hidden = !sideOn; sd.style.display = sideOn ? "" : "none";
  main.innerHTML = show.map((i, n) => `${n ? '<div class="dv" id="dv"></div>' : ""}<section class="pn ${i === S.fp ? "foc" : ""}" data-p="${i}" style="flex-grow:${two ? (i ? 1 - S.ratio : S.ratio) * 100 : 1}"><div class="strip ${!sideOn && (S.dir === "h" ? n === show.length - 1 : !n) ? "end" : ""}">${n ? "" : `<span class="nav">${ib("back", L("后退", "Back"), "back")}${ib("chev", L("前进", "Forward"), "fwd")}</span>${ib("list", "", "x", "", "", 'hidden style="display:none"')}<button class="mt" data-a="pop" data-v="sw" id="mt" aria-expanded="${S.pop === "sw"}"><span class="mut sp0">${spaceOf(S.m)}</span><span class="dim sp0">›</span><span class="b el">${MAT[S.m]().t}</span>${I("down")}</button><span class="vl"></span>`}<div class="tabs" role="tablist">${tabs(i)}</div>${ib("plus", L("打开", "Open"), "pop", "add|" + i, "addb")}</div>${page(i)}</section>`).join("");
  $$(".paper", main).forEach(x => { const id = S.p[+x.dataset.p].cur; x.dataset.id = id; size(x); const s = keep[x.dataset.p + id]; if (s) { const b = $(".ct .sc", x), l = $(".li .sc", x); if (b) b.scrollTop = s[0] || 0; if (l) l.scrollTop = s[1] || 0; } });
  if (sideOn) { CX = { place: "side" }; const t = was === S.side ? $(".sc", sd)?.scrollTop : 0; sd.innerHTML = `<div class="paper ${was === S.side ? "" : "new"}">${reg(S.side).render(S.side)}</div>`; if (t) $(".sc", sd).scrollTop = t; } sd.dataset.id = sideOn ? S.side : "";
  $("#tr").innerHTML = `${ib("side", L("侧边栏", "Side panel"), "sidebar", "", "", `aria-pressed="${!!S.side}"`)}${k === "phone" ? "" : ib("split", L("布局与分屏", "Layout and split"), "pop", "lay", "", `aria-pressed="${two}"`)}`;
  talk(); foot(); pops();
}
function talk() {
  const k = kind(), w = W(), cw = compW(), cv = $("#cv"), wt = $("#wt"), on = S.conv && !meta(cur()).bare; $(".app").classList.toggle("has-cv", !!on);
  const was = !cv.hidden, top = $(".ct .sc", cv); const atEnd = !top || top.scrollTop + top.clientHeight > top.scrollHeight - 40; cv.hidden = !on; cv.style.display = on ? "" : "none";
  if (on) { CX = { place: "conv" }; const x = (w - cw) / 2, iw = k === "full" ? Math.max(260, w - 12 - x - cw) : 0; cv.style.left = x + "px"; cv.style.width = cw + iw + "px"; cv.className = "cv " + (S.max ? "max " : "") + (was ? "" : "new"); cv.innerHTML = `<div class="ct" style="flex:none;width:${cw}px">${reg("chat").render("chat")}</div>${iw ? `<div class="inf" style="width:${iw}px">${INFO()}</div>` : ""}`; const b = $(".ct .sc", cv); if (b && atEnd) b.scrollTop = b.scrollHeight; }
  const wo = !wt.hidden, wtop = $(".sc", wt)?.scrollTop; wt.hidden = !S.wait; wt.style.display = S.wait ? "" : "none"; if (S.wait) { CX = { place: "wait" }; wt.className = "wt " + (wo ? "" : "new"); wt.innerHTML = reg("wait").render("wait"); if (wtop) $(".sc", wt).scrollTop = wtop; }
}
const compW = () => (kind() === "phone" ? W() - 16 : Math.min(640, W() - 24 - 2 * (kind() === "mid" ? 132 : 220)));
function foot() {
  const n = left(), ta = $("#say"), m = meta(scope()), on = document.activeElement === ta || ta.value || S.rec, w = W(), cw = compW(), bw = (w - cw) / 2 - 24, put = (el, x, ww) => { el.style.left = x + "px"; el.style.width = ww + "px"; };
  put($("#cmp"), (w - cw) / 2, cw); $("#fl").style.width = bw + "px"; $("#yu").style.width = bw + "px"; $("#drop").style.width = cw + "px";
  $("#fl").innerHTML = `<button class="me0" data-a="pop" data-v="me" aria-label="${L("你", "You")}"><span class="av">${L("林", "L")}</span><span class="el nm0">${L("林间", "Linjian")}</span></button><span class="sp"></span>${ib("tray", L("置物架", "Shelf") + " " + S.shelf, "open", "shelf")}${ib("grid", L("插件", "Plugins"), "open", "plugins")}${ib("gear", L("约定", "Agreements"), "open", "set:notify")}`;
  $("#yu").innerHTML = n.length ? `<button data-a="open" data-v="wait" aria-expanded="${S.wait}">${st("you")}<span class="num nw">${L(`${n.length} 件等你`, `${n.length} waiting`)}</span><span class="sp"></span><span class="dim t2">${I("up")}</span></button>` : `<span class="dim" style="padding:0 16px">${L("没有等你的", "Nothing waiting")}</span>`;
  ta.placeholder = S.rec ? L("在听……", "Listening…") : m.plain ? L("说一句，或找东西", "Say something, or find it") : L(`对「${m.t}」说，或找东西`, `About ${m.t}: say or find`); ta.setAttribute("aria-label", ta.placeholder);
  $("#cnt").innerHTML = `${st("run")}<span class="num">2</span>${I(S.conv ? "down" : "up")}`; $("#cnt").setAttribute("aria-label", L("在办和对话", "Running and conversation")); $("#mic").innerHTML = I("mic"); $("#mic").setAttribute("aria-label", L("说话", "Speak")); $("#sd").innerHTML = I("up"); $("#sd").setAttribute("aria-label", L("发送", "Send")); $("#sd").disabled = !ta.value.trim(); $("#sd").style.display = ta.value.trim() ? "" : "none";
  $("#l2").innerHTML = S.rec ? `<span class="sm mut">${L("转成文字后就删掉录音", "The recording is deleted once transcribed")}</span><span class="sp"></span>${bt(L("说完了", "Done"), "rec", "", "s p")}` : `${ib("plus", L("带上材料", "Attach"), "open", "shelf")}${bt(L("给 ", "To: ") + [L("助理", "Assistant"), L("文案", "Writer"), L("工程", "Engineer")][S.to], "to", "", "s")}${m.busy ? seg(S.when, [["now", L("马上说", "Now")], ["next", L("排后面", "Queue")], ["btw", L("只问不改", "Just ask")]], "when") : ""}`;
  $("#cmp").classList.toggle("open", !!on);
  $("#drop").innerHTML = [["chat", "say", L("说给助理", "Assistant")], ["tray", "shelf", L("置物架", "Shelf")], ["todo", "todo", L("建待办", "To-do")], ["flag", "matter", L("放进别的事", "Another matter")]].map(([i, v, t]) => `<div data-drop="${v}">${I(i)}<span class="el">${t}</span></div>`).join("");
}
function pops() {
  $("#pop")?.remove(); $(".dsk")?.remove(); if (S.dsk) $(".app").insertAdjacentHTML("beforeend", EDGE()); if (!S.pop) return; const [k, v] = S.pop.split("|"), two = S.p.length > 1, app = $(".app").getBoundingClientRect();
  const at = (sel, right) => { const b = $(sel)?.getBoundingClientRect(); return b ? (right ? `right:${app.right - b.right}px;top:${b.bottom - app.top + 6}px` : `left:${Math.min(b.left - app.left, app.width - 250)}px;top:${b.bottom - app.top + 6}px`) : "left:12px;top:50px"; };
  const html = k === "sw" ? `<div class="menu sww" id="pop" style="${at("#mt")}"><div>${[L("个人", "Personal"), L("轻舟", "Skiff")].map(n => rw({ n, a: "pop", v: "sw", cur: n === spaceOf(S.m) })).join("")}${gh("")}${rw({ i: "plus", n: L("新建项目", "New project"), a: "toast", v: L("起个名字就行", "A name is enough") })}</div><div>${SPACE().flatMap(([n, ms]) => [gh(n), ...ms.map(m => rw({ n: MAT[m]().t, a: "matter", v: m, cur: m === S.m, r: youIn(m) ? st("you") : "" }))]).join("")}<div style="border-top:1px solid var(--line);margin:8px 0 4px"></div>${rw({ i: "grid", n: L("整理所有的事", "Organize everything"), v: "home" })}${rw({ i: "plus", n: L("新建一件事", "New matter"), a: "toast", v: L("起个名字就行", "A name is enough") })}</div></div>`
    : k === "lay" ? `<div class="menu" id="pop" style="${at("#tr", 1)};width:232px">${two ? rw({ i: "one", n: L("合成一张", "Back to one"), a: "lay", v: "merge" }) + rw({ i: S.dir === "h" ? "vsplit" : "split", n: S.dir === "h" ? L("改成上下", "Stack them") : L("改成左右", "Side by side"), a: "lay", v: "dir" }) + rw({ i: "split", n: L("两边一样宽", "Even widths"), a: "lay", v: "even" }) + rw({ i: "send", n: L("这页移到另一张", "Move to the other"), a: "lay", v: "move" }) : rw({ i: "split", n: L("左右分屏", "Split right"), a: "lay", v: "h", r: "⌥↵" }) + rw({ i: "vsplit", n: L("上下分屏", "Split down"), a: "lay", v: "v" })}${gh(L("也可以把页签拖到纸的边上", "Or drag a tab to an edge"))}</div>`
      : k === "add" ? `<div class="menu" id="pop" style="${at(`.pn[data-p="${v}"] .addb`)};width:250px">${kind() === "phone" ? gh(L("开着的", "Open")) + S.p.flatMap((p, j) => p.tabs.map(x => rw({ i: meta(x).i, n: meta(x).t, a: "tab", v: j + "|" + x, cur: x === cur() }))).join("") : ""}${gh(L("这件事里的", "In this matter"))}${MAT[S.m]().th.filter(x => reg(x)).map(x => rw({ i: meta(x).i, n: meta(x).t, a: "tabopen", v: v + "|" + x })).join("")}${gh(L("别的", "Others"))}${["todos", "memory", "plugins", "studio"].map(x => rw({ i: meta(x).i, n: meta(x).t, a: "tabopen", v: v + "|" + x })).join("")}</div>`
        : `<div class="menu" id="pop" style="left:12px;bottom:76px;width:240px">${MENU().map(rw).join("")}</div>`;
  $(".app").insertAdjacentHTML("beforeend", html);
}
const all = () => { proto(); draw(); };

/* ---- 打开、分屏 ---- */
const go = (i, id) => { const p = S.p[i]; if (p.cur !== id) { (p.h ||= []).push(p.cur); p.fw = []; } if (p.cur !== "chat" && p.cur) S.last = p.cur; p.cur = id; p.peek = false; S.fp = i; if (id !== "chat") S.last = id; };
function open(id, o = {}) {
  if (id === "wait") { S.wait = !S.wait; if (S.wait) { S.conv = false; ask(); } S.pop = null; return draw(); } if (!reg(id)) return; const m = meta(id); S.pop = null; S.topics = false; $(".sel")?.remove(); $("#find")?.remove();
  if (id === "chat") { const i = S.p.findIndex(p => p.tabs.includes("chat")); if (i >= 0) go(i, "chat"); else { S.conv = true; S.wait = false; } return all(); }
  if (m.place === "side") { S.side = id; return all(); }
  if (o.split && kind() !== "phone") return beside(id); const there = S.p.findIndex(p => p.tabs.includes(id)); S.conv = false;
  if (there >= 0) go(there, id); else { const p = S.p[o.pane ?? S.fp], i = o.pane ?? S.fp, at = p.tabs.indexOf(p.cur); if (o.place && at >= 0) p.tabs[at] = id; else p.tabs.splice(at + 1, 0, id); if (o.behind) return all(); go(i, id); } all();
}
function beside(id) {
  if (kind() === "phone") return open(id); S.pop = null; S.conv = id === "chat" ? false : S.conv; S.p.forEach(p => { if (p.tabs.length > 1 && p.tabs.includes(id)) { p.tabs = p.tabs.filter(x => x !== id); if (p.cur === id) p.cur = p.tabs[0]; } });
  if (S.p.length < 2) { S.p.push({ tabs: [id], cur: id }); S.fp = 1; } else { const o = 1 - S.fp; if (!S.p[o].tabs.includes(id)) S.p[o].tabs.push(id); go(o, id); } if (kind() === "mid") S.side = null; all();
}
const tidy = () => { S.p = S.p.filter(p => p.tabs.length); if (!S.p.length) S.p = [{ tabs: [S.m], cur: S.m }]; S.fp = Math.min(S.fp, S.p.length - 1); };
/* 直接摆好一屏：at([[页签…], 当前], …) */
function at(p, o = {}) {
  Object.assign(S, { pop: null, topics: false, dsk: false, rec: false, conv: !!o.conv, max: false, wait: !!o.wait, side: o.side || null, dir: o.dir || "h", ratio: o.ratio || .5, inf: o.inf || "info", fp: 0 }); if (o.m) S.m = o.m; $(".sel")?.remove();
  S.p = p.map(([t, c, peek]) => ({ tabs: t.slice(), cur: c || t[0], peek: !!peek && kind() === "full" })); S.fp = Math.min(o.f ?? 0, S.p.length - 1); S.last = cur() === "chat" ? S.p[0].cur : cur(); if (S.wait) ask(); $$("#main .paper").forEach(x => { x.dataset.id = ""; }); all();
}
const TABS = { "m:v23": ["doc:ann", "data:price", "ppt:launch", "art:1"], "m:login": ["code:login", "diff:login", "plan:login"], "m:site": ["studio"], "m:budget": ["doc:budget", "todos"] };
const home = (c, o = {}) => at([[TABS[o.m || "m:v23"], c]], { m: "m:v23", ...o });

const left = () => DEC.filter(d => !isDone(d.id)), ask = () => { const here = d => (showing(d.open) ? 1 : 0); S.wq = left().sort((a, b) => here(a) - here(b)).map(d => d.id); S.wi = 0; };
function decide(id, i) { const d = DEC.find(x => x.id === id), o = d.opts[i]; S.done[id] = i; o.run?.(); if (S.wait) { while (S.wq[S.wi] && isDone(S.wq[S.wi])) S.wi++; all(); } else { all(); toast(o.then(), d.undo === false ? null : () => { delete S.done[id]; all(); }); } }
function toast(t, undo) { $(".toast")?.remove(); const d = document.createElement("div"); d.className = "toast"; d.setAttribute("role", "status"); d.innerHTML = `<span>${t}</span>`; if (undo) { const b = document.createElement("button"); b.className = "bt s"; b.textContent = L("撤销", "Undo"); b.onclick = () => { undo(); d.remove(); }; d.append(b); } $(".app").append(d); clearTimeout(toast.t); toast.t = setTimeout(() => d.remove(), undo ? 6500 : 2800); }
function chip(text, from, to) { if (still() || !from || !to) return; const g = document.createElement("div"); g.className = "chip"; g.textContent = text; document.body.append(g); g.animate([{ left: from.left + "px", top: from.top + "px", opacity: 1 }, { left: to.left + "px", top: to.top + "px", opacity: .3, transform: "scale(.7)" }], { duration: 260, easing: "cubic-bezier(.3,0,.2,1)" }).onfinish = () => g.remove(); }
function found() {
  const v = $("#say").value.trim().toLowerCase(); $("#find")?.remove(); if (!v) return; const hit = v[0] === "/" ? CMDS().filter(c => c.n.startsWith(v)) : FIND().filter(o => o.n.toLowerCase().includes(v)).slice(0, 4); if (!hit.length) return;
  $("#cmp").insertAdjacentHTML("afterbegin", `<div class="find" id="find">${hit.map(rw).join("")}${v[0] === "/" ? "" : `<button class="rw" data-a="send">${I("chat")}<span class="nm el">${L("说给助理：", "Tell the assistant: ")}${esc($("#say").value)}</span><span class="r"><kbd>↵</kbd></span></button>`}</div>`);
}
function send(text) {
  const t = (text ?? $("#say").value).trim(); if (!t) return; const key = scope(), self = meta(key).self, btw = S.when === "btw", q = S.when === "next", one = { me: t, btw, q }; (S.msgs[key] ||= []).push(one);
  $("#say").value = ""; $("#say").style.height = ""; $("#find")?.remove(); S.when = "now"; if (!self && !showing("chat")) { S.conv = true; S.wait = false; }
  const re = () => { if (self || showing("chat")) { const act = document.activeElement?.id === "say"; draw(); if (act) $("#say").focus(); $$("#main .paper").forEach(x => { if ([key, "chat"].includes(x.dataset.id) && (self || x.dataset.id === "chat")) { const b = $(".ct .sc", x); b.scrollTop = b.scrollHeight; } }); } else { talk(); foot(); const b = $("#cv .ct .sc"); if (b) b.scrollTop = b.scrollHeight; } }; re();
  setTimeout(() => { one.ack = btw ? L("只回答，不动手上的活：下一步是配图，画完先给你看。", "Answering only. The diagram is next, and you will see it first.") : q ? L("排在现在这步后面。", "Queued behind the current step.") : L("收到，现在办。", "On it."); if (!btw) one.cell = t.length > 16 ? t.slice(0, 16) + "…" : t; re(); if (!btw) setTimeout(() => { one.ok = true; re(); }, q ? 5200 : 3400); }, 650);
}

const spl = v => { const i = v.indexOf("|"); return [+v.slice(0, i), v.slice(i + 1)]; };
const A = {
  open: (v, el, e) => { const li = el?.closest(".li"); e && e.altKey ? open(v, { split: 1 }) : open(v, { place: !!li, behind: !!(li && e && (e.metaKey || e.ctrlKey)), pane: li ? +li.closest(".paper").dataset.p : undefined, ...(li && e && (e.metaKey || e.ctrlKey) ? { place: false } : {}) }); },
  tab: v => { const [i, id] = spl(v); S.conv = false; go(i, id); draw(); }, untab: v => { const [i, id] = spl(v), p = S.p[i], at = p.tabs.indexOf(id); p.tabs.splice(at, 1); if (p.cur === id) p.cur = p.tabs[Math.min(at, p.tabs.length - 1)]; tidy(); draw(); }, tabopen: v => { const [i, id] = spl(v); S.pop = null; open(id, { pane: i }); },
  list: (v, el) => { const p = S.p[+v], x = el.closest(".paper"); if (x.classList.contains("nar")) p.peek = !p.peek; else p.nolist = !p.nolist; draw(); }, beside: v => beside(v), dock: () => { beside("chat"); }, cvmax: () => { S.max = !S.max; draw(); }, runs: () => { S.conv = !S.conv; S.wait = false; S.inf = "run"; draw(); }, inf: v => { S.inf = v; talk(); },
  lay: v => { S.pop = null; if (v === "h" || v === "v") { S.dir = v; const p = S.p[0], o = p.tabs.find(x => x !== p.cur) || S.m; beside(o); } else { if (v === "merge") { const c = cur(); S.p = [{ tabs: [...new Set(S.p.flatMap(p => p.tabs))], cur: c }]; S.fp = 0; } if (v === "dir") S.dir = S.dir === "h" ? "v" : "h"; if (v === "even") S.ratio = .5; if (v === "move") beside(cur()); tidy(); all(); } },
  back: () => { const p = S.p[S.fp], b = p.h?.pop(); if (b && reg(b)) { (p.fw ||= []).push(p.cur); if (!p.tabs.includes(b)) p.tabs[p.tabs.indexOf(p.cur)] = b; p.cur = b; draw(); } }, fwd: () => { const p = S.p[S.fp], b = p.fw?.pop(); if (b) { (p.h ||= []).push(p.cur); if (!p.tabs.includes(b)) p.tabs[p.tabs.indexOf(p.cur)] = b; p.cur = b; draw(); } },
  matter: v => { S.work[S.m] = { p: S.p, fp: S.fp, dir: S.dir, ratio: S.ratio, side: S.side }; S.pop = null; S.conv = S.wait = false; S.m = v; const w = S.work[v]; if (w) Object.assign(S, w); else Object.assign(S, { p: [{ tabs: TABS[v].slice(), cur: TABS[v][0] }], fp: 0, dir: "h", ratio: .5, side: null }); S.last = cur(); all(); },
  sidebar: () => { S.side = S.side ? null : "things"; draw(); }, pop: v => { S.pop = S.pop === v ? null : v; pops(); $("#mt")?.setAttribute("aria-expanded", S.pop === "sw"); }, shut: v => { if (v === "side") S.side = null; if (v === "conv") S.conv = false; if (v === "wait") S.wait = false; draw(); },
  decide: v => { const [a, b] = v.split("|"); decide(a, +b); }, lateron: () => { S.wi++; talk(); }, jump: v => { S.wi = S.wq.indexOf(v); talk(); }, undec: v => { delete S.done[v]; S.wi = S.wq.indexOf(v); all(); }, send: () => send(), say: v => send(v), when: v => { S.when = v; foot(); $("#say").focus(); }, to: () => { S.to = (S.to + 1) % 3; foot(); $("#say").focus(); },
  rec: () => { S.rec = !S.rec; if (!S.rec) $("#say").value = L("标题再短一点", "Make the title shorter"); foot(); $("#say").focus(); }, set: v => { const i = v.indexOf("="), k = v.slice(0, i), val = v.slice(i + 1); S.f[k] = val === "!" ? !S.f[k] : val; draw(); }, toast: v => { S.pop = null; pops(); toast(v); }, edge: () => { S.dsk = true; pops(); }, x: () => { S.dsk = false; pops(); },
  cmd: v => { $("#find")?.remove(); $("#say").value = ""; if (v === "btw") { S.when = "btw"; foot(); $("#say").focus(); } else if (v === "goal") { S.f.long = "1"; open("code:login"); } else open(v); },
  lang: v => { S.lang = root.lang = v; all(); }, mode: v => { S.mode = v; root.classList.toggle("dark", v === "dark"); all(); }, w: v => { S.w = v; $(".stage").className = "stage " + (v === "full" ? "" : "w" + v); all(); },
  topics: () => { S.topics = !S.topics; proto(); }, topic: i => { S.topics = false; S.tour = -1; TOPICS()[i].run(); }, tour: v => { S.tour = v === "x" ? -1 : +v; if (S.tour >= 0) TOUR()[S.tour].run(); all(); }, reset: () => { Object.assign(S, { done: {}, msgs: {}, f: {}, work: {}, shelf: 3, tone: 0, ah: 258, tour: -1 }); skin(); home("doc:ann"); }
};
function skin() { const [h, t] = [[258, 1], [258, 0], [70, 1.5]][S.tone]; root.style.setProperty("--h", h); root.style.setProperty("--tint", t); root.style.setProperty("--ah", S.ah); }

document.addEventListener("click", e => {
  const el = e.target.closest("[data-a]"), pn = e.target.closest(".pn"); if (!e.target.closest(".sel")) $(".sel")?.remove();
  if (pn && +pn.dataset.p !== S.fp) { S.fp = +pn.dataset.p; if (cur() !== "chat") S.last = cur(); $$(".pn").forEach(x => x.classList.toggle("foc", x === pn)); foot(); }
  if (!el) { if (S.pop && !e.target.closest("#pop")) { S.pop = null; pops(); } if (S.topics && !e.target.closest(".topics")) { S.topics = false; proto(); } if (!e.target.closest("#cmp")) $("#find")?.remove(); if (e.target.closest(".paper") && !e.target.closest("#side") && (S.conv || S.wait) && !getSelection().toString()) { S.conv = S.wait = false; talk(); foot(); } return; }
  (A[el.dataset.a] || (() => {}))(el.dataset.v, el, e); if (S.pop && !["pop", "topics"].includes(el.dataset.a)) { S.pop = null; pops(); }
});
document.addEventListener("auxclick", e => { const r = e.target.closest(".li [data-a=open]"); if (r && e.button === 1) { e.preventDefault(); open(r.dataset.v, { behind: 1, pane: +r.closest(".paper").dataset.p }); } });
document.addEventListener("keydown", e => {
  const typing = /TEXTAREA|INPUT/.test(e.target.tagName) || e.target.isContentEditable;
  if (e.target.classList?.contains("tab") && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); return A.tab(e.target.dataset.v); }
  if (S.wait && !typing && !e.metaKey && !e.ctrlKey) { const d = DEC.find(x => x.id === S.wq[S.wi]); if (d && /^[1-3]$/.test(e.key) && d.opts[+e.key - 1]) return e.preventDefault(), decide(d.id, +e.key - 1); if (d && /^l$/i.test(e.key)) return A.lateron(); }
  if (e.key === "Escape") { if (S.dsk) return A.x(); if (S.pop || S.topics || $("#find") || $(".sel")) { S.pop = null; S.topics = false; $("#find")?.remove(); $(".sel")?.remove(); proto(); return pops(); } if (typing) return e.target.blur(); if (S.wait) return A.shut("wait"); if (S.conv) return A.shut("conv"); if (S.side) return A.shut("side"); }
  if ((e.metaKey || e.ctrlKey) && e.key === "k") { e.preventDefault(); $("#say").focus(); } if ((e.metaKey || e.ctrlKey) && e.key === "\\") { e.preventDefault(); A.sidebar(); }
});
document.addEventListener("focusin", e => { const d = e.target.isContentEditable && e.target.closest(".ct"); $(".app").classList.toggle("quiet", !!d); if (e.target.id === "say") foot(); });
document.addEventListener("focusout", e => { $(".app").classList.remove("quiet"); if (e.target.id === "say") setTimeout(foot, 130); });
document.addEventListener("input", e => { const p = e.target.closest?.(".doc .ai"); if (p) p.classList.remove("ai"); });
/* 拉中间那条缝 */
document.addEventListener("pointerdown", e => { const d = e.target.closest("#dv"); if (!d) return; e.preventDefault(); d.setPointerCapture(e.pointerId); d.classList.add("on"); const b = $("#main").getBoundingClientRect(), mv = x => { S.ratio = Math.min(.72, Math.max(.28, S.dir === "h" ? (x.clientX - b.left) / b.width : (x.clientY - b.top) / b.height)); $$("#main .pn").forEach((p, i) => { p.style.flexGrow = (i ? 1 - S.ratio : S.ratio) * 100; size($(".paper", p)); }); }, up = () => { d.classList.remove("on"); d.removeEventListener("pointermove", mv); }; d.addEventListener("pointermove", mv); d.addEventListener("pointerup", up, { once: true }); });
document.addEventListener("dblclick", e => { if (e.target.closest("#dv")) { S.ratio = .5; draw(); } });
/* 划一段字 */
document.addEventListener("mouseup", () => setTimeout(() => { const s = getSelection(); if (!s.rangeCount || s.isCollapsed || !s.toString().trim()) return; if (!s.anchorNode.parentElement?.closest(".doc,.me,.ans")) return; $(".sel")?.remove(); bar(s.getRangeAt(0).getBoundingClientRect()); }, 10));
function bar(r) {
  const a = $(".app").getBoundingClientRect(), d = document.createElement("div"); d.className = "sel"; d.innerHTML = [["btw", L("问一句", "Ask")], ["todo", L("建待办", "To-do")], ["mem", L("让 AI 记住", "Remember")], ["shelf", L("置物架", "Shelf")]].slice(0, kind() === "phone" ? 2 : 4).map(([v, t]) => `<button data-a="picked" data-v="${v}">${t}</button>`).join("") + `<button class="sug" data-a="picked" data-v="short"><span class="dim">…</span></button>`;
  $(".app").append(d); d.style.left = Math.max(8, Math.min(r.left - a.left, a.width - d.offsetWidth - 30)) + "px"; d.style.top = Math.max(8, r.top - a.top - 44) + "px"; setTimeout(() => { const x = $(".sug", d); if (x) x.textContent = L("改短一些", "Shorten"); }, 500);
}
A.picked = (v, el) => {
  const t = getSelection().toString().trim(), from = el.getBoundingClientRect(); $(".sel")?.remove(); getSelection().removeAllRanges();
  if (v === "short") { S.f.short = true; draw(); toast(L("改短了一句", "Shortened one sentence"), () => { S.f.short = false; draw(); }); } if (v === "btw") { S.when = "btw"; send(L("「", "“") + t.slice(0, 22) + L("」这句有依据吗？", "” — what backs this?")); }
  if (v === "todo") toast(L("已建待办", "To-do added"), () => {}); if (v === "mem") toast(L("记住了，在「它知道你什么」里能改", "Remembered. Edit it under What it knows"), () => {}); if (v === "shelf") { S.shelf++; chip(t.slice(0, 12), from, $("#fl .ib").getBoundingClientRect()); foot(); toast(L("放上置物架了", "On the Shelf"), () => { S.shelf--; foot(); }); }
};
/* 拖：页签拖到纸边就分屏；东西拖到底部就送走 */
let drag = null;
const zone = (x, e) => { const r = x.getBoundingClientRect(), dx = (e.clientX - r.left) / r.width, dy = (e.clientY - r.top) / r.height; return S.p.length > 1 ? "mid" : dx > .66 ? "right" : dx < .22 ? "left" : dy > .7 ? "down" : "mid"; };
document.addEventListener("dragstart", e => { const el = e.target.closest?.("[draggable=true]"); if (!el) return; const tab = el.classList.contains("tab"), id = tab ? spl(el.dataset.v)[1] : el.dataset.v; drag = { el, id: id && reg(id) ? id : null, n: ($(".nm", el) || $(".el", el))?.textContent || "" }; e.dataTransfer.setData("text/plain", drag.n); setTimeout(() => drag && $(".app").classList.add("dragging")); });
const undrag = () => { $(".app").classList.remove("dragging"); $(".dz")?.remove(); drag = null; };
document.addEventListener("dragend", undrag);
document.addEventListener("dragover", e => {
  if (!drag) return; const d = e.target.closest?.("[data-drop]"), x = e.target.closest?.("#main .paper"); $$("[data-drop]").forEach(y => y.classList.toggle("on", y === d)); if (d) e.preventDefault(); if (!x || !drag.id) return $(".dz")?.remove();
  e.preventDefault(); const z = zone(x, e); let g = $(".dz", x); if (!g) { $(".dz")?.remove(); g = document.createElement("div"); g.className = "dz"; x.append(g); } g.style.inset = { right: "0 0 0 50%", left: "0 50% 0 0", down: "50% 0 0 0", mid: "0" }[z];
});
document.addEventListener("drop", e => {
  if (!drag) return; const d = e.target.closest?.("[data-drop]"), x = e.target.closest?.("#main .paper"), { id, n } = drag; if (!d && !(x && id)) return; e.preventDefault(); const z = x && zone(x, e); undrag();
  if (d) { const v = d.dataset.drop; if (v === "shelf") { S.shelf++; foot(); toast(n + L(" 放上置物架了", " is on the Shelf"), () => { S.shelf--; foot(); }); } else if (v === "todo") toast(L("已建待办：", "To-do: ") + n, () => {}); else if (v === "matter") toast(n + L(" 也放进了「登录重构」", " is now also in Login rework"), () => {}); else { if (id) open(id); $("#say").focus(); } return; }
  if (z === "mid") { const i = +x.dataset.p; S.p.forEach((p, j) => { if (j !== i && p.tabs.includes(id)) { p.tabs = p.tabs.filter(y => y !== id); if (p.cur === id) p.cur = p.tabs[0]; } }); if (!S.p[i].tabs.includes(id)) S.p[i].tabs.push(id); go(i, id); tidy(); return all(); } S.dir = z === "down" ? "v" : "h"; if (S.p[0].tabs.length < 2 && S.p[0].tabs[0] === id) S.p[0].tabs.push(S.m); beside(id); if (z === "left") { S.p.reverse(); S.fp = 0; all(); }
});

/* ---- 原型外 ---- */
function proto() {
  const on = (c, t, a, v = "") => `<button class="pb" data-a="${a}" data-v="${v}" aria-pressed="${!!c}">${t}</button>`;
  $("#proto").innerHTML = `<b>${L("Molis Work 整体设计", "Molis Work, whole product")}</b><span class="dim sm">${L("第三版", "Third version")}</span><button class="pb on" data-a="tour" data-v="0">${L("走一遍", "Walk through")}</button><button class="pb" data-a="topics" aria-expanded="${S.topics}">${L("全部定样", "All screens")} <span class="num">${TOPICS().length}</span></button><span class="sp"></span><span class="pseg">${[["full", L("全宽", "Full")], ["1024", "1024"], ["390", "390"]].map(([v, t]) => on(S.w === v, t, "w", v)).join("")}</span><span class="pseg">${on(S.mode === "light", L("浅", "Light"), "mode", "light")}${on(S.mode === "dark", L("深", "Dark"), "mode", "dark")}</span><span class="pseg">${on(S.lang === "zh", "中文", "lang", "zh")}${on(S.lang === "en", "EN", "lang", "en")}</span><button class="pb" data-a="reset">${L("重置", "Reset")}</button>${S.topics ? `<div class="topics">${TOPICS().map((t, i) => `<button data-a="topic" data-v="${i}"><span class="n">${t.n}</span><span class="b">${t.t}</span><span class="d">${t.d}</span></button>`).join("")}</div>` : ""}`;
  const T = $("#tour"), s = TOUR()[S.tour]; T.hidden = !s; T.style.display = s ? "" : "none"; if (s) T.innerHTML = `<span class="num b">${S.tour + 1}/${TOUR().length}</span><p>${s.say}</p>${S.tour ? `<button class="pb" data-a="tour" data-v="${S.tour - 1}">${L("上一步", "Back")}</button>` : ""}${TOUR()[S.tour + 1] ? `<button class="pb on" data-a="tour" data-v="${S.tour + 1}">${L("下一步", "Next")}</button>` : ""}<button class="pb" data-a="tour" data-v="x">${L("自己点", "Explore")}</button>`;
}
function start() {
  const q = new URLSearchParams(location.search), ta = $("#say"); if (q.get("lang")) S.lang = q.get("lang"); if (q.get("mode")) S.mode = q.get("mode"); if (q.has("still")) root.classList.add("still"); if (q.get("w")) { S.w = q.get("w"); $(".stage").className = "stage w" + S.w; }
  root.lang = S.lang; root.classList.toggle("dark", S.mode === "dark"); skin();
  ta.addEventListener("input", () => { ta.style.height = "22px"; ta.style.height = Math.min(ta.scrollHeight, 132) + "px"; const s = $("#sd"); s.disabled = !ta.value.trim(); s.style.display = s.disabled ? "none" : ""; found(); });
  ta.addEventListener("keydown", e => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); if (ta.value[0] === "/") $("#find .rw")?.click(); else send(); } });
  $("#l2").addEventListener("mousedown", e => e.preventDefault()); const i = TOPICS().findIndex(t => t.id === location.hash.slice(1)); if (i >= 0) TOPICS()[i].run(); else if (q.get("tour")) A.tour(q.get("tour")); else home("doc:ann");
  let w = W(); new ResizeObserver(() => { if (Math.abs(W() - w) > 1) { w = W(); draw(); } }).observe($(".app"));
}
