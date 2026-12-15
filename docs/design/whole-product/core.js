/* 骨架。中间 c 固定不动，左 l 用来找，右 r 用来看和说。内容在 scenes.js。全部是模拟数据。 */
const root = document.documentElement;
const S = {
  lang: "zh", mode: root.dataset.theme || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"), w: "full",
  c: "doc:ann", l: null, r: null, act: "c", hist: [], done: {}, wq: [], wi: 0, f: {}, msgs: {}, shelf: 3,
  menu: false, topics: false, tour: -1, when: "now", to: 0, rec: false, dsk: false, tone: 0, ah: 258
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
  branch: "M7 4v11M7 15a2.5 2.5 0 100 5 2.5 2.5 0 000-5zM17 4a2.5 2.5 0 100 5 2.5 2.5 0 000-5zM17 9c0 4-5 4-8 6.5", globe: "M12 4a8 8 0 100 16 8 8 0 000-16zM4 12h16M12 4c5 5 5 11 0 16-5-5-5-11 0-16z", play: "M8 5l11 7-11 7z", back: "M15 5l-7 7 7 7", chev: "M9 5l7 7-7 7",
  redo: "M19 6v5h-5M19 11a7.5 7.5 0 10-1.5 6", note: "M5 4h14v11l-5 5H5zM14 20v-5h5M8.5 9h7M8.5 12.5h4", look: "M12 4a8 8 0 100 16zM12 4a8 8 0 010 16", plug: "M9 3v5M15 3v5M6 8h12v3a6 6 0 01-12 0zM12 17v4", disk: "M4 7c0-4 16-4 16 0v10c0 4-16 4-16 0zM4 7c0 4 16 4 16 0M4 12c0 4 16 4 16 0",
  mail: "M4 6h16v12H4zM4 7l8 6 8-6", folder: "M4 6h6l2 2h8v11H4z", flag: "M6 21V4h11l-2.5 4L17 12H6", shield: "M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6z", img: "M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15 9h.01", brush: "M4 20c3 0 5-1 5-4l9-11 2 2L9 17",
  send: "M5 12h14M13 6l6 6-6 6", edit: "M5 19l1-4L16 5l3 3L9 18z", term: "M4 5h16v14H4zM8 10l3 2.5L8 15M13 15h3", grid: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z", side: "M4 5h16v14H4zM9 5v14", spark: "M12 4l1.8 5.2L19 11l-5.2 1.8L12 18l-1.8-5.2L5 11l5.2-1.8z", wide: "M4 12h16M8 8l-4 4 4 4M16 8l4 4-4 4"
};
const I = n => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="${P[n] || P.doc}"/></svg>`;
const st = s => `<span class="st ${s}" role="img" aria-label="${{ you: L("等你", "Waiting for you"), run: L("在办", "Running"), ok: L("办完", "Done") }[s] || ""}">${s === "ok" ? I("check") : ""}</span>`;
const bt = (t, a, v, c = "", x = "") => `<button class="bt ${c}" data-a="${a}" data-v="${esc(v ?? "")}" ${x}>${t}</button>`;
const ib = (i, t, a, v = "", c = "") => `<button class="ib ${c}" data-a="${a}" data-v="${esc(v)}" aria-label="${t}" title="${t}">${I(i)}</button>`;
const sw = (on, a, v, t) => `<button class="sw" role="switch" aria-checked="${!!on}" aria-label="${esc(t)}" data-a="${a}" data-v="${esc(v)}"></button>`;
const seg = (cur, list) => `<span class="seg">${list.map(([v, t]) => `<button data-a="set" data-v="${v}" aria-pressed="${v === cur}">${t}</button>`).join("")}</span>`;
const src = (n, v) => `<sup class="src"><button data-a="open" data-v="${v}" class="${S.r === v ? "cur" : ""}" aria-label="${L("看依据", "Source")} ${n}">${n}</button></sup>`;
const gh = t => `<div class="gh">${t}</div>`;
const rw = o => `<button class="rw ${[S.c, S.l, S.r].includes(o.v) && !o.a ? "cur" : ""}" data-a="${o.a || "open"}" data-v="${o.v || ""}" ${o.drag ? 'draggable="true"' : ""}>${o.i ? I(o.i) : ""}<span class="nm el">${o.n}</span>${o.f ? `<span class="dim el">${o.f}</span>` : ""}<span class="r">${o.r || ""}</span></button>`;
const say = t => `<div class="ans">${t}</div>`;

const base = id => id.split(":")[0], reg = id => REG[id] || REG[base(id)];
const meta = id => { const m = reg(id).meta; return { place: "c", i: "doc", ...(typeof m === "function" ? m(id) : m) }; };
/* 页头：中间只写在哪儿，旁边写它叫什么 */
const hd = (id, extra = "") => {
  const m = meta(id), side = S.l === id ? "l" : S.r === id ? "r" : "";
  if (side) return `<header class="hd"><span class="tt el">${m.t}</span><span class="sp"></span>${extra}${m.place === "c" ? ib("wide", L("放到中间", "Move to the middle"), "mid", id) : ""}${ib("x", L("收起", "Close"), "shut", side)}</header>`;
  return `<header class="hd">${ib("side", L("目录", "Directory"), "open", "dir", "phb")}${S.hist.length ? ib("back", L("回到刚才那页", "Back"), "back") : ""}${m.m ? `<button class="cr el" data-a="open" data-v="${m.m}">${meta(m.m).t}</button><span class="dim cr">/</span>` : ""}<span class="tt el">${m.t}</span><span class="sp"></span>${extra}${left().length ? `<button class="ib pho" data-a="open" data-v="wait" aria-label="${L("等你", "Waiting for you")} ${left().length}">${st("you")}</button>` : ""}</header>`;
};

/* ---- 位置 ---- */
const W = () => $(".app").clientWidth, kind = () => (W() < 640 ? "phone" : W() < 1240 ? "mid" : "full");
function layout(move) {
  const app = $(".app"), w = W(), k = kind(), m = meta(S.c), c = $("#c"), l = $("#l"), r = $("#r");
  app.classList.toggle("phone", k === "phone"); app.classList.toggle("mid", k === "mid"); app.classList.toggle("mv", !!move && !still()); app.classList.toggle("bare", !!m.bare);
  const put = (el, x, ww) => { el.style.left = Math.round(x) + "px"; el.style.width = Math.round(ww) + "px"; };
  let x, p, side;
  if (k === "phone") { x = 8; p = side = w - 16; put(l, 8, p); put(r, 8, p); c.style.visibility = S.l || S.r ? "hidden" : ""; }
  else {
    c.style.visibility = ""; side = k === "full" ? Math.min(344, (w - 24 - 760 - 24) / 2) : Math.min(320, w - 24 - 12 - 520); p = k === "full" ? 760 : Math.min(700, w - 24 - 12 - side);
    if (m.wide) p = Math.min(1120, w - 24 - 2 * 130);
    x = (w - p) / 2;
    if (k === "mid" || m.wide) { const lo = S.l ? 12 + side + 12 : 12, hi = S.r ? w - 12 - side - 12 : w - 12; if (p > hi - lo) p = hi - lo; x = Math.min(Math.max(x, lo), hi - p); }
    put(l, k === "full" && !m.wide ? x - 12 - side : 12, side); put(r, k === "full" && !m.wide ? x + p + 12 : w - 12 - side, side);
  }
  put(c, x, p); app.classList.toggle("tight", k === "phone" || (x < 118 && !S.l)); $("#opn").hidden = !!S.l;
  const cw = k === "phone" ? w - 16 : (k === "full" ? 760 : Math.min(700, w - 36 - Math.min(320, w - 556))); put($("#cmp"), (w - cw) / 2, cw); put($("#drop"), (w - cw) / 2, cw);
}
function paint(side, fresh) {
  const el = $("#" + side), id = S[side]; el.hidden = !id; if (!id) { el.dataset.id = ""; return; }
  const same = el.dataset.id === id, top = same ? $(".sc", el)?.scrollTop || 0 : 0; el.innerHTML = reg(id).render(id); el.dataset.id = id; el.setAttribute("aria-label", meta(id).t);
  const sc = $(".sc", el); if (sc && top) sc.scrollTop = top; el.classList.toggle("act", S.act === side); el.classList.remove("new"); if (!same && side !== "c" && fresh !== false) { el.offsetWidth; el.classList.add("new"); }
}
const draw = () => { ["l", "c", "r"].forEach(s => paint(s)); foot(); over(); };
const all = move => { proto(); draw(); layout(move); };
function open(id, where) {
  if (!reg(id)) return; S.menu = S.topics = false; $(".sel")?.remove(); $("#find")?.remove(); const m = meta(id), p = where || m.place, was = S.c;
  if (p === "c") {
    if (S.c !== id) { S.hist.push([S.c, S.l, S.r]); S.c = id; }
    if (m.pair) S.r = m.pair; else if (S.r && !["chat", "wait", "shelf"].includes(S.r)) S.r = null;
    if (S.r === "chat" && m.self) S.r = null; if (m.left) S.l = m.left; if (S.r === id) S.r = null; if (S.l === id) S.l = null; S.act = "c";
    if (kind() === "phone") { S.l = S.r = null; } else if (kind() === "mid" && S.l && S.r) S.l = null;
  } else { S[p] = id; S.act = p; if (id === "wait") ask(); if (kind() !== "full") S[p === "l" ? "r" : "l"] = null; }
  all(was === S.c);
}
function at(c, o = {}) { S.menu = S.topics = S.dsk = S.rec = false; S.hist = []; S.c = c; S.l = o.l || null; S.r = o.r || null; S.act = o.act || "c"; if (kind() === "phone") { if (S.act !== "l") S.l = null; if (S.act !== "r") S.r = null; } if (S.r === "wait") ask(); if (kind() !== "full" && S.l && S.r) S.l = null; $(".sel")?.remove(); all(); $("#c .sc")?.scrollTo(0, 0); }
const shut = s => { S[s] = null; S.act = "c"; $(".app").classList.remove("quiet"); all(true); };

/* ---- 底部 ---- */
const left = () => DEC.filter(d => !isDone(d.id)), ask = () => { const here = d => (d.open === S.c ? 1 : 0); S.wq = left().sort((a, b) => here(a) - here(b)).map(d => d.id); S.wi = 0; };
function foot() {
  const n = left().length, ta = $("#say"), m = meta(S.c), on = document.activeElement === ta || ta.value || S.rec;
  $("#opn").innerHTML = I("side") + `<span>${L("目录", "Directory")}</span>`;
  $("#fl").innerHTML = `<button data-a="menu" aria-expanded="${S.menu}" aria-label="${L("你和约定", "You and agreements")}"><span class="av">${L("林", "L")}</span><span class="el">${L("林间", "Linjian")}</span></button><button data-a="open" data-v="shelf" aria-label="${L("置物架", "Shelf")}">${I("tray")}<span class="el">${L("置物架", "Shelf")}</span><span class="dim num">${S.shelf}</span></button>`;
  $("#yu").innerHTML = n ? `<button data-a="open" data-v="wait">${st("you")}<span class="num">${L(`${n} 件等你`, `${n} waiting`)}</span></button>` : "";
  ta.placeholder = S.rec ? L("在听……", "Listening…") : m.plain ? L("说一句，或找东西", "Say something, or find it") : L(`对「${m.t}」说，或找东西`, `About ${m.t}: say something, or find it`); ta.setAttribute("aria-label", ta.placeholder);
  $("#mic").innerHTML = I("mic"); $("#mic").setAttribute("aria-label", L("说话", "Speak")); $("#sd").innerHTML = I("up"); $("#sd").setAttribute("aria-label", L("发送", "Send")); $("#sd").disabled = !ta.value.trim();
  $("#l2").innerHTML = S.rec ? `<span class="sm mut">${L("转成文字后就删掉录音", "The recording is deleted once transcribed")}</span><span class="sp"></span>${bt(L("说完了", "Done"), "rec", "", "s p")}` : `${ib("plus", L("带上材料", "Attach"), "open", "shelf")}${bt(L("给 ", "To: ") + [L("助理", "Assistant"), L("文案", "Writer"), L("工程", "Engineer")][S.to], "to", "", "s")}${m.busy ? `<span class="seg">${[["now", L("马上说", "Now")], ["next", L("排后面", "Queue")], ["btw", L("只问不改", "Just ask")]].map(([v, t]) => `<button data-a="when" data-v="${v}" aria-pressed="${S.when === v}">${t}</button>`).join("")}</span>` : ""}`;
  $("#cmp").classList.toggle("open", !!on);
  $("#drop").innerHTML = [["chat", "say", L("说给助理", "Assistant")], ["tray", "shelf", L("置物架", "Shelf")], ["todo", "todo", L("建待办", "To-do")], ["flag", "matter", L("放进别的事", "Another matter")]].map(([i, v, t]) => `<div data-drop="${v}">${I(i)}<span class="el">${t}</span></div>`).join("");
  $("#menu")?.remove(); if (S.menu) $(".app").insertAdjacentHTML("beforeend", `<div class="menu" id="menu">${MENU().map(rw).join("")}</div>`);
}
function found() {
  const v = $("#say").value.trim().toLowerCase(); $("#find")?.remove(); if (!v) return;
  const hit = v[0] === "/" ? CMDS().filter(c => c.n.startsWith(v)) : FIND().filter(o => o.n.toLowerCase().includes(v)).slice(0, 4); if (!hit.length) return;
  $("#cmp").insertAdjacentHTML("afterbegin", `<div class="find" id="find">${hit.map(rw).join("")}${v[0] === "/" ? "" : `<button class="rw" data-a="send">${I("chat")}<span class="nm el">${L("说给助理：", "Tell the assistant: ")}${esc($("#say").value)}</span><span class="r"><kbd>↵</kbd></span></button>`}</div>`);
}
function toast(t, undo) { $(".toast")?.remove(); const d = document.createElement("div"); d.className = "toast"; d.setAttribute("role", "status"); d.innerHTML = `<span>${t}</span>`; if (undo) { const b = document.createElement("button"); b.className = "bt s"; b.textContent = L("撤销", "Undo"); b.onclick = () => { undo(); d.remove(); }; d.append(b); } $(".app").append(d); clearTimeout(toast.t); toast.t = setTimeout(() => d.remove(), undo ? 6500 : 2800); }
function over() { $(".dsk")?.remove(); if (S.dsk) $(".app").insertAdjacentHTML("beforeend", EDGE()); }
/* 只有你亲手送走的东西才动一下，交代它去了哪 */
function chip(text, from, to) { if (still() || !from || !to) return; const g = document.createElement("div"); g.className = "chip"; g.textContent = text; document.body.append(g); g.animate([{ left: from.left + "px", top: from.top + "px", opacity: 1 }, { left: to.left + "px", top: to.top + "px", opacity: .3, transform: "scale(.7)" }], { duration: 260, easing: "cubic-bezier(.3,0,.2,1)" }).onfinish = () => g.remove(); }

function decide(id, i) {
  const d = DEC.find(x => x.id === id), o = d.opts[i]; S.done[id] = i; o.run?.();
  if (S.r === "wait") { while (S.wq[S.wi] && isDone(S.wq[S.wi])) S.wi++; S.act = "r"; all(); } else { all(); toast(o.then(), d.undo === false ? null : () => { delete S.done[id]; all(); }); }
}
function send(text) {
  const t = (text ?? $("#say").value).trim(); if (!t) return; const self = meta(S.c).self, key = S.c, btw = S.when === "btw", q = S.when === "next", one = { me: t, btw, q }; (S.msgs[key] ||= []).push(one);
  $("#say").value = ""; $("#say").style.height = ""; $("#find")?.remove(); S.when = "now"; const opened = self ? false : S.r !== "chat"; if (!self) { S.r = "chat"; S.act = "r"; if (kind() !== "full") S.l = null; }
  const re = () => { const s = self ? "c" : "r"; if (S.c !== key || (!self && S.r !== "chat")) return; paint(s); $(".app").classList.contains("quiet") && $("#r").classList.add("keep"); const b = $(`#${s} .sc`); b?.scrollTo({ top: b.scrollHeight }); }; foot(); if (opened) { paint("l"); layout(true); } re();
  setTimeout(() => { one.ack = btw ? L("只回答，不动手上的活：下一步是配图，画完先给你看。", "Answering only. The diagram is next, and you will see it first.") : q ? L("排在现在这步后面。", "Queued behind the current step.") : L("收到，现在办。", "On it."); if (!btw) one.cell = t.length > 16 ? t.slice(0, 16) + "…" : t; re(); if (!btw) setTimeout(() => { one.ok = true; re(); }, q ? 5200 : 3400); }, 650);
}

const A = {
  open: (v, el) => open(v), mid: v => open(v, "c"), shut, back: () => { const h = S.hist.pop(); if (h) { [S.c, S.l, S.r] = h; S.act = "c"; all(); } }, menu: () => { S.menu = !S.menu; foot(); }, decide: v => { const [a, b] = v.split("|"); decide(a, +b); },
  lateron: () => { S.wi++; paint("r"); }, jump: v => { S.wi = S.wq.indexOf(v); paint("r"); }, undec: v => { delete S.done[v]; S.wi = S.wq.indexOf(v); all(); }, send: () => send(), say: v => send(v), when: v => { S.when = v; foot(); $("#say").focus(); }, to: () => { S.to = (S.to + 1) % 3; foot(); $("#say").focus(); },
  rec: () => { S.rec = !S.rec; if (!S.rec) $("#say").value = L("标题再短一点", "Make the title shorter"); foot(); $("#say").focus(); }, set: v => { const i = v.indexOf("="), key = v.slice(0, i), val = v.slice(i + 1); S.f[key] = val === "!" ? !S.f[key] : val; draw(); }, toast: v => toast(v), edge: () => { S.dsk = true; over(); }, x: () => { S.dsk = false; over(); },
  cmd: v => { $("#find")?.remove(); $("#say").value = ""; if (v === "btw") { S.when = "btw"; foot(); $("#say").focus(); } else if (v === "goal") { S.f.long = "1"; open("code:login"); } else open(v); },
  lang: v => { S.lang = root.lang = v; all(); }, mode: v => { S.mode = v; root.classList.toggle("dark", v === "dark"); proto(); draw(); }, w: v => { S.w = v; $(".stage").className = "stage " + (v === "full" ? "" : "w" + v); if (kind() !== "full" && S.l && S.r) S.l = null; if (kind() === "phone" && S.act === "c") S.l = S.r = null; all(); },
  topics: () => { S.topics = !S.topics; proto(); }, topic: i => { S.topics = false; S.tour = -1; TOPICS()[i].run(); }, tour: v => { S.tour = v === "x" ? -1 : +v; proto(); if (S.tour >= 0) TOUR()[S.tour].run(); layout(); }, reset: () => { Object.assign(S, { done: {}, msgs: {}, f: {}, shelf: 3, tone: 0, ah: 258, tour: -1 }); skin(); at("doc:ann"); }
};
function skin() { const [h, t] = [[258, 1], [258, 0], [70, 1.5]][S.tone]; root.style.setProperty("--h", h); root.style.setProperty("--tint", t); root.style.setProperty("--ah", S.ah); }

document.addEventListener("click", e => {
  const el = e.target.closest("[data-a]"); if (!e.target.closest(".sel")) $(".sel")?.remove(); const p = e.target.closest(".pane"); if (p && p.id !== S.act) { S.act = p.id; $$(".pane").forEach(x => x.classList.toggle("act", x.id === p.id)); }
  if (!el) { if (S.menu && !e.target.closest(".menu")) { S.menu = false; foot(); } if (S.topics && !e.target.closest(".topics")) { S.topics = false; proto(); } if (!e.target.closest("#cmp")) $("#find")?.remove(); return; }
  if (S.menu && el.dataset.a !== "menu") { S.menu = false; $("#menu")?.remove(); } (A[el.dataset.a] || (() => {}))(el.dataset.v, el, e);
});
document.addEventListener("keydown", e => {
  const typing = /TEXTAREA|INPUT/.test(e.target.tagName) || e.target.isContentEditable;
  if (S.r === "wait" && !typing && !e.metaKey && !e.ctrlKey) { const d = DEC.find(x => x.id === S.wq[S.wi]); if (d && /^[1-3]$/.test(e.key) && d.opts[+e.key - 1]) return e.preventDefault(), decide(d.id, +e.key - 1); if (d && /^l$/i.test(e.key)) return A.lateron(); }
  if (e.key === "Escape") { if (S.dsk) return A.x(); if (S.menu || S.topics || $("#find") || $(".sel")) { S.menu = S.topics = false; $("#find")?.remove(); $(".sel")?.remove(); proto(); return foot(); } if (typing) return e.target.blur(); if (S.r) return shut("r"); if (S.l) return shut("l"); }
  if ((e.metaKey || e.ctrlKey) && e.key === "k") { e.preventDefault(); $("#say").focus(); }
});
document.addEventListener("focusin", e => { const c = e.target.id === "say", d = e.target.isContentEditable && e.target.closest("#c"); $(".app").classList.toggle("quiet", !!(c || d)); $("#r").classList.toggle("keep", !!c && S.r === "chat"); if (c) foot(); });
document.addEventListener("focusout", e => { $(".app").classList.remove("quiet"); if (e.target.id === "say") setTimeout(foot, 130); });
document.addEventListener("input", e => { const p = e.target.closest?.(".doc .ai"); if (p) p.classList.remove("ai"); });
/* 划一段字 */
document.addEventListener("mouseup", () => setTimeout(() => { const s = getSelection(); if (!s.rangeCount || s.isCollapsed || !s.toString().trim()) return; if (!s.anchorNode.parentElement?.closest(".doc,.me,.ans")) return; $(".sel")?.remove(); bar(s.getRangeAt(0).getBoundingClientRect()); }, 10));
function bar(r) {
  const a = $(".app").getBoundingClientRect(), d = document.createElement("div"); d.className = "sel"; d.innerHTML = [["btw", L("问一句", "Ask")], ["todo", L("建待办", "To-do")], ["mem", L("让 AI 记住", "Remember")], ["shelf", L("置物架", "Shelf")]].slice(0, kind() === "phone" ? 2 : 4).map(([v, t]) => `<button data-a="picked" data-v="${v}">${t}</button>`).join("") + `<button class="sug" data-a="picked" data-v="short"><span class="dim">…</span></button>`;
  $(".app").append(d); d.style.left = Math.max(8, Math.min(r.left - a.left, a.width - d.offsetWidth - 30)) + "px"; d.style.top = Math.max(8, r.top - a.top - 44) + "px"; setTimeout(() => { const x = $(".sug", d); if (x) x.textContent = L("改短一些", "Shorten"); }, 500);
}
A.picked = (v, el) => {
  const t = getSelection().toString().trim(), from = el.getBoundingClientRect(); $(".sel")?.remove(); getSelection().removeAllRanges();
  if (v === "short") { S.f.short = true; draw(); toast(L("改短了一句", "Shortened one sentence"), () => { S.f.short = false; draw(); }); } if (v === "btw") { S.when = "btw"; send(L("「", "“") + t.slice(0, 22) + L("」这句有依据吗？", "” — what backs this?")); }
  if (v === "todo") toast(L("已建待办", "To-do added"), () => {}); if (v === "mem") toast(L("记住了，在「它知道你什么」里能改", "Remembered. Edit it under What it knows"), () => {}); if (v === "shelf") { S.shelf++; chip(t.slice(0, 12), from, $(".fl button:last-child").getBoundingClientRect()); foot(); }
};
let drag = null;
document.addEventListener("dragstart", e => { const el = e.target.closest?.("[draggable]"); if (!el) return; drag = el; e.dataTransfer.setData("text/plain", el.textContent.trim()); setTimeout(() => $(".app").classList.add("dragging")); });
document.addEventListener("dragend", () => { $(".app").classList.remove("dragging"); drag = null; });
document.addEventListener("dragover", e => { const d = e.target.closest?.("[data-drop]"); $$("[data-drop]").forEach(x => x.classList.toggle("on", x === d)); if (d) e.preventDefault(); });
document.addEventListener("drop", e => {
  const d = e.target.closest?.("[data-drop]"); if (!d || !drag) return; e.preventDefault(); const v = d.dataset.drop, n = $(".nm", drag)?.textContent || "", id = drag.dataset.v; $(".app").classList.remove("dragging");
  if (v === "shelf") { S.shelf++; foot(); toast(n + L(" 放上置物架了", " is on the Shelf"), () => { S.shelf--; foot(); }); } else if (v === "todo") toast(L("已建待办：", "To-do: ") + n, () => {}); else if (v === "matter") toast(n + L(" 也放进了「登录重构」", " is now also in Login rework"), () => {}); else { if (id && reg(id)) open(id); $("#say").focus(); }
});

/* ---- 原型外 ---- */
function proto() {
  const on = (c, t, a, v = "") => `<button class="pb" data-a="${a}" data-v="${v}" aria-pressed="${!!c}">${t}</button>`;
  $("#proto").innerHTML = `<b>${L("Molis Work 整体设计", "Molis Work, whole product")}</b><span class="dim sm">${L("第二版", "Second version")}</span><button class="pb on" data-a="tour" data-v="0">${L("走一遍", "Walk through")}</button><button class="pb" data-a="topics" aria-expanded="${S.topics}">${L("全部定样", "All screens")} <span class="num">${TOPICS().length}</span></button><span class="sp"></span><span class="pseg">${[["full", L("全宽", "Full")], ["1024", "1024"], ["390", "390"]].map(([v, t]) => on(S.w === v, t, "w", v)).join("")}</span><span class="pseg">${on(S.mode === "light", L("浅", "Light"), "mode", "light")}${on(S.mode === "dark", L("深", "Dark"), "mode", "dark")}</span><span class="pseg">${on(S.lang === "zh", "中文", "lang", "zh")}${on(S.lang === "en", "EN", "lang", "en")}</span><button class="pb" data-a="reset">${L("重置", "Reset")}</button>${S.topics ? `<div class="topics">${TOPICS().map((t, i) => `<button data-a="topic" data-v="${i}"><span class="n">${t.n}</span><span class="b">${t.t}</span><span class="d">${t.d}</span></button>`).join("")}</div>` : ""}`;
  const T = $("#tour"), s = TOUR()[S.tour]; T.hidden = !s; T.style.display = s ? "" : "none"; if (s) T.innerHTML = `<span class="num b">${S.tour + 1}/${TOUR().length}</span><p>${s.say}</p>${S.tour ? `<button class="pb" data-a="tour" data-v="${S.tour - 1}">${L("上一步", "Back")}</button>` : ""}${TOUR()[S.tour + 1] ? `<button class="pb on" data-a="tour" data-v="${S.tour + 1}">${L("下一步", "Next")}</button>` : ""}<button class="pb" data-a="tour" data-v="x">${L("自己点", "Explore")}</button>`;
}
function start() {
  const q = new URLSearchParams(location.search), ta = $("#say"); if (q.get("lang")) S.lang = q.get("lang"); if (q.get("mode")) S.mode = q.get("mode"); if (q.has("still")) root.classList.add("still"); if (q.get("w")) { S.w = q.get("w"); $(".stage").className = "stage w" + S.w; }
  root.lang = S.lang; root.classList.toggle("dark", S.mode === "dark"); skin();
  ta.addEventListener("input", () => { ta.style.height = "22px"; ta.style.height = Math.min(ta.scrollHeight, 132) + "px"; $("#sd").disabled = !ta.value.trim(); found(); });
  ta.addEventListener("keydown", e => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); if (ta.value[0] === "/") $("#find .rw")?.click(); else send(); } });
  $("#l2").addEventListener("mousedown", e => e.preventDefault()); all(); const i = TOPICS().findIndex(t => t.id === location.hash.slice(1)); if (i >= 0) TOPICS()[i].run(); else if (q.get("tour")) A.tour(q.get("tour"));
  let k = kind(); new ResizeObserver(() => { if (kind() !== k) { k = kind(); if (k !== "full" && S.l && S.r) S.l = null; } layout(); }).observe($(".app"));
}
