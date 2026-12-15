/* 骨架：一排纸的排法、打开与关上、底栏、过一遍、拖放。内容在 scenes.js。全部是模拟数据。 */
const S = {
  lang: "zh", mode: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light", w: "full", slow: 1, xray: false,
  row: ["today"], focus: 0, done: {}, stack: [], ov: null, obs: null, dsk: false, topics: false, tour: -1, menu: false,
  when: "now", to: 0, rec: false, find: false, msgs: {}, f: {}, hue: 250, chroma: 1, skin: "paper", shelf: ["shot", "quote", "xls"]
};
const root = document.documentElement;
{ const t = root.dataset.theme; if (t) S.mode = t; }
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const L = (z, e) => (S.lang === "zh" ? z : e);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const still = () => root.classList.contains("still") || matchMedia("(prefers-reduced-motion: reduce)").matches;
const later = (ms, fn) => setTimeout(fn, ms * S.slow);

const P = {
  home: "M4 11l8-7 8 7v9h-5v-6H9v6H4z", doc: "M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6", code: "M8 8l-4 4 4 4M16 8l4 4-4 4M13.5 5l-3 14", table: "M4 5h16v14H4zM4 10h16M4 14.5h16M10 10v9",
  slides: "M4 4h16v11H4zM12 15v5M8 20h8", feed: "M5 5a14 14 0 0114 14M5 11a8 8 0 018 8M6 18h.01", check: "M5 12.5l4.5 4.5L19 7.5", todo: "M4 6l1.5 1.5L8 5M4 13l1.5 1.5L8 12M11 6.5h9M11 13.5h9M11 19h9", clock: "M12 4a8 8 0 100 16 8 8 0 000-16zM12 8v4l3 2",
  cal: "M4 6h16v14H4zM4 10h16M8 3.5V7M16 3.5V7", chat: "M4 5h16v11H10l-4 4v-4H4z", spark: "M12 4l1.8 5.2L19 11l-5.2 1.8L12 18l-1.8-5.2L5 11l5.2-1.8z", plus: "M12 5v14M5 12h14", x: "M6 6l12 12M18 6L6 18", up: "M12 19V5M6 11l6-6 6 6",
  mic: "M12 4a3 3 0 00-3 3v4a3 3 0 006 0V7a3 3 0 00-3-3zM6 11a6 6 0 0012 0M12 17v3", tray: "M4 13l3-8h10l3 8v6H4zM4 13h5l1 2.5h4l1-2.5h5", search: "M11 5a6 6 0 100 12 6 6 0 000-12zM15.5 15.5L20 20", bell: "M6 16V11a6 6 0 0112 0v5l1.5 2h-15zM10 20.5h4", gear: "M5 7h9M18 7h1M5 12h1M10 12h9M5 17h7M16 17h3M16 5v4M8 10v4M14 15v4",
  branch: "M7 4v11M7 15a2.5 2.5 0 100 5 2.5 2.5 0 000-5zM17 4a2.5 2.5 0 100 5 2.5 2.5 0 000-5zM17 9c0 4-5 4-8 6.5", globe: "M12 4a8 8 0 100 16 8 8 0 000-16zM4 12h16M12 4c5 5 5 11 0 16-5-5-5-11 0-16z", link: "M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1M14 10a4 4 0 00-5.7 0l-3 3A4 4 0 0011 18.700l1-1", play: "M8 5l11 7-11 7z", pause: "M8 5v14M16 5v14",
  back: "M15 5l-7 7 7 7", chev: "M9 5l7 7-7 7", down: "M5 9l7 7 7-7", more: "M6 12h.01M12 12h.01M18 12h.01", redo: "M19 6v5h-5M19 11a7.500 7.500 0 10-1.500 6", snow: "M12 3v18M4.500 7.500l15 9M19.500 7.500l-15 9", note: "M5 4h14v11l-5 5H5zM14 20v-5h5M8.500 9h7M8.500 12.500h4",
  look: "M12 4a8 8 0 100 16c1.500 0 1.500-1.500 1-2.500-.6-1.300.3-2.500 1.700-2.500H17a3 3 0 003-3c0-4.500-3.600-8-8-8zM8 10h.01M12 8h.01M16 10h.01", plug: "M9 3v5M15 3v5M6 8h12v3a6 6 0 01-12 0zM12 17v4", disk: "M4 7c0-4 16-4 16 0v10c0 4-16 4-16 0zM4 7c0 4 16 4 16 0M4 12c0 4 16 4 16 0", mail: "M4 6h16v12H4zM4 7l8 6 8-6",
  folder: "M4 6h6l2 2h8v11H4z", flag: "M6 21V4h11l-2.500 4L17 12H6", shield: "M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6z", img: "M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15 9h.01", brush: "M4 20c3 0 5-1 5-4l9-11 2 2L9 17", send: "M5 12h14M13 6l6 6-6 6", edit: "M5 19l1-4L16 5l3 3L9 18z", term: "M4 5h16v14H4zM8 10l3 2.500L8 15M13 15h3", grid: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z", pin: "M9 4h6l-1 6 3 3H7l3-3zM12 13v7"
};
const I = n => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="${P[n] || P.doc}"/></svg>`;
const K = { object: () => L("对象", "Object"), run: () => L("活", "Run"), decision: () => L("决定", "Decision"), source: () => L("依据", "Source"), say: () => L("一句话", "Say") };
const k = n => `data-k="${K[n]()}"`;
/* 共用小件 */
const ai = (z, e) => `<span class="who ai" title="${L(z, e)}">${L(z[0], e[0])}</span>`;
const hu = (z, e) => `<span class="who" title="${L(z, e)}">${L(z[0], e[0])}</span>`;
const tr = (t, d, w) => `<span class="tr" ${k("run")} role="img" aria-label="${d}/${t}">${Array.from({ length: t }, (_, i) => `<i class="${i < d ? "d" : i === d ? (w ? "w" : "n") : ""}"></i>`).join("")}</span>`;
const st = s => `<span class="st ${s}">${s === "ok" ? I("check") : ""}</span>`;
const src = (n, v) => `<sup class="src" ${k("source")}><button data-a="open" data-v="${v}" aria-label="${L("看依据", "Source")} ${n}">${n}</button></sup>`;
const bt = (label, a, v, c = "") => `<button class="bt ${c}" data-a="${a}" data-v="${esc(v ?? "")}">${label}</button>`;
const ib = (ic, label, a, v = "") => `<button class="ib" data-a="${a}" data-v="${esc(v)}" aria-label="${label}" title="${label}">${I(ic)}</button>`;
const sw = (on, a, v, label) => `<button class="sw" role="switch" aria-checked="${!!on}" aria-label="${esc(label || "")}" data-a="${a}" data-v="${esc(v)}"></button>`;
const seg = (a, cur, list) => `<span class="seg">${list.map(([v, t]) => `<button data-a="${a}" data-v="${v}" aria-pressed="${v === cur}">${t}</button>`).join("")}</span>`;
const gh = (t, n, c = "") => `<div class="gh ${c}">${t}${n != null ? `<span class="num">${n}</span>` : ""}</div>`;
/* 对象 · 一行 */
const rw = o => `<button class="rw ${S.row.includes(o.v) ? "cur" : ""}" ${k("object")} data-a="${o.a || "open"}" data-v="${o.v || ""}" ${o.v && !o.a ? 'draggable="true"' : ""}>${o.s ? st(o.s) : I(o.i)}<span class="nm el">${o.n}</span>${o.f ? `<span class="ft el">${o.f}</span>` : ""}<span class="r">${o.r || ""}</span></button>`;
const hd = (id, extra = "") => { const m = meta(id); return `<header class="hd">${I(m.i)}<span class="tt el">${m.t}</span><span class="sp"></span>${extra}${id === "today" ? "" : ib("x", L("收起这张", "Close"), "close", id)}</header>`; };

/* ---- 一排纸 ---- */
const SPW = 46, GAP = 10, box = () => $("#row");
const base = id => id.split(":")[0];
const meta = id => { const r = REG[id] || REG[base(id)]; const m = typeof r.meta === "function" ? r.meta(id) : r.meta; return { min: 360, pref: 560, h: 250, c: .35, i: "doc", ...m, t: typeof m.t === "function" ? m.t(id) : m.t }; };
const hueOf = m => (m.h === "n" ? { h: S.hue, c: .35 * S.chroma } : { h: m.h, c: m.c === .35 ? 1 : m.c });
const isPhone = () => $(".app").clientWidth < 620;

function widths() {
  const n = S.row.length, W = $(".app").clientWidth - (isPhone() ? 16 : 24), f = S.focus, m = S.row.map(meta);
  if (isPhone()) return S.row.map((_, i) => (i === f ? W : 0));
  const open = new Set([f]);
  const cost = (set, full) => S.row.reduce((a, _, i) => a + (set.has(i) ? Math.min(full && i === f ? m[i].pref : m[i].min, W) : SPW), 0) + GAP * (n - 1);
  const tryAdd = (i, full) => { const s = new Set(open).add(i); if (cost(s, full) <= W) { open.add(i); return true; } return false; };
  /* 先保手上的，再保刚打开的，最后才留来处；所在的那件事比别的来处优先 */
  for (let i = f + 1; i < n; i++) if (!tryAdd(i)) break;
  for (let i = f - 1; i >= 0; i--) if (!tryAdd(i, base(S.row[i]) !== "m")) break;
  let left = W - cost(open);
  const w = S.row.map((_, i) => (open.has(i) ? Math.min(m[i].min, W) : SPW));
  const want = [...open].map(i => [i, Math.max(0, m[i].pref - w[i])]), sum = want.reduce((a, x) => a + x[1], 0);
  const r = sum ? Math.min(1, left / sum) : 0; want.forEach(([i, x]) => { w[i] += x * r; left -= x * r; });
  if (left > 0) { const big = [...open].sort((a, b) => (m[b].grow || 1) - (m[a].grow || 1))[0]; w[big] += left; }
  return w.map(Math.floor);
}
function layout() {
  const r = box(), W = widths(), phone = isPhone(), app = $(".app");
  app.classList.toggle("phone", phone); app.classList.toggle("mid", !phone && app.clientWidth < 1120);
  $$(".sheet", r).forEach(s => { if (!S.row.includes(s.dataset.id)) s.remove(); });
  S.row.forEach((id, i) => {
    const m = meta(id), h = hueOf(m); let el = $(`.sheet[data-id="${id}"]`, r);
    if (!el) { el = document.createElement("section"); el.className = "sheet k-" + base(id); el.dataset.id = id; el.innerHTML = `<button class="spine" data-a="focus" data-v="${id}"></button><div class="body"></div>`; el.dataset.h = ""; el.style.width = "0px"; r.append(el); paint(el); el.offsetWidth; }
    if (r.children[i] !== el) r.insertBefore(el, r.children[i] || null);
    el.style.setProperty("--h", h.h); el.style.setProperty("--c", h.c); el.setAttribute("aria-label", m.t);
    const sp = W[i] <= SPW; el.classList.toggle("sp-on", sp); el.style.width = W[i] + "px"; if (!sp) $(".body", el).style.width = W[i] + "px";
    const cnt = m.you ? m.you() : 0, s = $(".spine", el); s.tabIndex = sp ? 0 : -1; s.setAttribute("aria-label", m.t);
    s.innerHTML = `${I(m.i)}<span class="v">${m.t}</span>${cnt ? `<span class="c">${cnt}</span>` : ""}`;
  });
  const own = S.row.slice(0, S.focus + 1).reverse().find(id => meta(id).h !== "n"), h = hueOf(meta(own || S.row[S.focus])); app.style.setProperty("--h", h.h); app.style.setProperty("--c", h.c);
  foot();
}
function paint(el) {
  const id = el.dataset.id, b = $(".body", el), old = $(".sc", b)?.scrollTop || 0, first = !b.firstChild, was = new Set($$("[data-in]", b).map(x => x.textContent));
  b.innerHTML = (REG[id] || REG[base(id)]).render(id);
  $$(".in", b).forEach(x => { x.dataset.in = ""; if (first || was.has(x.textContent)) x.classList.remove("in"); });
  const sc = $(".sc", b); if (sc) sc.scrollTop = old;
}
function draw(...ids) { $$(".sheet").forEach(el => { if (!ids.length || ids.some(x => el.dataset.id === x || base(el.dataset.id) === x)) paint(el); }); foot(); }
const all = () => { proto(); draw(); layout(); over(); };

function rectOf(id) { const el = $(`.sheet[data-id="${id}"]`); if (!el) return null; const r = box().getBoundingClientRect(), W = widths(), i = S.row.indexOf(id); let x = r.left + 12; for (let j = 0; j < i; j++) x += W[j] + GAP; if (isPhone()) x = r.left + 8; return { x, y: r.top + 12, w: W[i], h: r.height - 12 }; }
/* 从哪来、到哪去：原样抬起，再展开或收拢 */
function fly(from, to, o = {}) {
  if (!from || !to || still()) return; const a = from.getBoundingClientRect ? from.getBoundingClientRect() : from; if (!a.width) return;
  const g = document.createElement("div"); g.className = "ghost"; g.textContent = o.label || ""; document.body.append(g);
  const w0 = Math.min(a.width, 300), h0 = Math.min(Math.max(a.height, 40), 90), x0 = a.left + (a.width - w0) / 2, y0 = a.top;
  const frames = o.shrink
    ? [{ left: x0 + "px", top: y0 + "px", width: w0 + "px", height: h0 + "px", opacity: 1 }, { left: (x0 + to.x) / 2 + "px", top: Math.min(y0, to.y) - 46 + "px", width: "150px", height: "36px", opacity: 1, offset: .55 }, { left: to.x + "px", top: to.y + "px", width: "34px", height: "28px", opacity: .25 }]
    : [{ left: a.left + "px", top: a.top + "px", width: a.width + "px", height: a.height + "px", opacity: 1 }, { left: to.x + "px", top: to.y + "px", width: to.w + "px", height: to.h + "px", opacity: 1, offset: .86 }, { left: to.x + "px", top: to.y + "px", width: to.w + "px", height: to.h + "px", opacity: 0 }];
  g.animate(frames, { duration: (o.shrink ? 620 : 460) * S.slow, easing: "cubic-bezier(.2,.8,.2,1)" }).onfinish = () => g.remove();
}
function open(id, el) {
  if (!REG[id] && !REG[base(id)]) return; closeAll();
  const at = S.row.indexOf(id);
  if (at >= 0) { S.focus = at; layout(); draw(); return; }
  const host = el?.closest?.(".sheet")?.dataset.id, i = host ? S.row.indexOf(host) : S.focus, r = el?.getBoundingClientRect?.();
  S.row = [...S.row.slice(0, i + 1), id]; S.focus = i + 1; layout(); draw();
  if (r) fly({ getBoundingClientRect: () => r }, rectOf(id));
  const n = $(`.sheet[data-id="${id}"]`); if (n) { n.style.transition = "none"; n.style.width = widths()[S.focus] + "px"; n.offsetWidth; n.style.transition = ""; n.animate([{ opacity: 0 }, { opacity: 0, offset: .55 }, { opacity: 1 }], { duration: still() ? 1 : 460 * S.slow }); }
}
function close(id) { const i = S.row.indexOf(id); if (i < 1) return; S.row = S.row.slice(0, i); S.focus = Math.max(0, i - 1); layout(); draw(); }
function go(row, f = row.length - 1) { closeAll(); S.row = row.slice(); S.focus = f; layout(); draw(); }
function closeAll() { S.menu = S.topics = S.find = false; S.ov = null; S.obs = null; S.dsk = false; $(".sel")?.remove(); over(); proto(); }

/* ---- 底栏 ---- */
const left = () => DEC.filter(d => !(d.id in S.done));
const scope = () => { const id = S.row[S.focus]; return id.startsWith("chat:") ? id.slice(5) : id; };
function foot() {
  const m = meta(scope()), n = left(), keep = $("#say"), val = keep?.value || "", act = document.activeElement === keep;
  $("#fl").innerHTML = `<button class="ac" data-a="menu" aria-label="${L("你和设置", "You and settings")}" aria-expanded="${S.menu}"><span class="who">${L("你", "Me")}</span><span class="el b">${L("林间", "Linjian")}</span></button>
    <button class="tray" data-a="open" data-v="shelf" id="tray"><span class="th3"><i></i><i></i><i></i></span><span class="el">${L("置物架", "Shelf")} <span class="dim num">${S.shelf.length}</span></span></button>`;
  const busy = ["doc:ann", "code:login", "m:v23"].includes(scope()), opn = act || val || S.rec;
  $("#sc2").innerHTML = `${I(m.i)}<span class="el">${m.t}</span>`; $("#sc2").title = L("这句话是对它说的", "This goes to");
  keep.placeholder = L("说一句，或找东西", "Say it, or find something"); keep.setAttribute("aria-label", keep.placeholder);
  $("#l2").innerHTML = S.rec ? `<span class="rec">${Array.from({ length: 22 }, (_, i) => `<i style="animation-delay:${-i * 97 % 700}ms"></i>`).join("")}</span><span class="sm mut">${L("转成文字后删掉录音", "Audio is deleted once transcribed")}</span>${bt(L("说完了", "Done"), "rec", "", "s p")}` :
    `${ib("plus", L("带上材料", "Attach"), "open", "shelf")}<button class="pill" data-a="to">${L("给 ", "To ")}${[L("助理", "Assistant"), L("文案", "Writer"), L("工程", "Engineer")][S.to]} ${I("down")}</button>${busy ? seg("when", S.when, [["now", L("马上说", "Now")], ["next", L("排后面", "Queue")], ["btw", L("只问不改", "Just ask")]]) : ""}<span class="sp"></span><span class="sm dim hidn">${L("回车发送", "Return to send")}</span>`;
  $("#cmp").classList.toggle("open", !!opn); $("#mic").title = L("说话", "Speak"); $("#mic").setAttribute("aria-label", $("#mic").title); $("#sd").disabled = !val.trim(); $("#sd").setAttribute("aria-label", L("发送", "Send"));
  const seen = new Set($$(".sheet:not(.sp-on) .dec[data-d]").map(x => x.dataset.d)), nx = n.find(d => !seen.has(d.id)) || n[0];
  $("#yu").innerHTML = n.length ? `<button class="yu" ${k("decision")} data-a="pass"><span class="b num">${L("等你", "You")} ${n.length}</span><span class="el tx2">${nx.q()}</span><span class="go">${L("过一遍", "Go through")}</span></button>` : `<span class="yu z">${I("check")}${L("没有等你的事", "Nothing waiting")}</span>`;
  const pb = $(".back"); if (S.focus > 0) { const p = S.row[S.focus - 1]; pb.innerHTML = `<button class="fx" data-a="focus" data-v="${p}">${I("back")}${meta(p).t}</button>`; } else pb.innerHTML = `<button class="fx" data-a="menu"><span class="who">${L("你", "Me")}</span></button>`;
  if (n.length) pb.innerHTML += `<button class="pill am cnt" data-a="pass">${L("等你", "You")} ${n.length}</button>`;
  $("#drop").innerHTML = [["chat", "say", L("说给助理", "Tell assistant")], ["tray", "shelf", L("存置物架", "Shelf")], ["todo", "todo", L("建待办", "New to-do")], ["flag", "matter", L("放进别的事", "Other matter")]].map(([i, v, t]) => `<div data-drop="${v}">${I(i)}<span class="el">${t}</span></div>`).join("");
  $("#menu")?.remove(); if (S.menu) $(".app").insertAdjacentHTML("beforeend", `<div class="menu" id="menu">${MENU().map(x => rw(x)).join("")}</div>`);
  $("#cmp").dataset.k = K.say();
}
function found() {
  const v = $("#say").value.trim().toLowerCase(); $("#find")?.remove(); if (!v) return;
  const hit = v[0] === "/" ? CMDS().filter(c => c.n.startsWith(v)) : FIND().filter(o => o.n.toLowerCase().includes(v)).slice(0, 4); if (!hit.length) return;
  $("#cmp").insertAdjacentHTML("afterbegin", `<div class="find" id="find">${hit.map(rw).join("")}${v[0] === "/" ? "" : `<button class="rw" data-a="send">${I("chat")}<span class="nm el">${L("说给助理：", "Tell the assistant: ")}${esc($("#say").value)}</span><span class="r"><kbd class="kb">↵</kbd></span></button>`}</div>`);
}
function toast(t, undo) { $(".toast")?.remove(); const d = document.createElement("div"); d.className = "toast"; d.setAttribute("role", "status"); d.innerHTML = `<span>${t}</span>`; if (undo) { const b = document.createElement("button"); b.textContent = L("撤销", "Undo"); b.onclick = () => { undo(); d.remove(); }; d.append(b); } $(".app").append(d); clearTimeout(toast.t); toast.t = setTimeout(() => d.remove(), undo ? 6500 : 2800); }

/* ---- 过一遍 ---- */
function over() {
  $$(".ov,.ob,.dsk").forEach(x => x.remove()); const app = $(".app"); if (!app) return;
  if (S.ov) app.insertAdjacentHTML("beforeend", pass()); if (S.obs != null) app.insertAdjacentHTML("beforeend", ONB()); if (S.dsk) app.insertAdjacentHTML("beforeend", EDGE());
  app.querySelector(".ov .op,.ob input")?.focus({ preventScroll: true });
}
function pass() {
  const d = S.ov.list[S.ov.i], n = S.ov.list.length;
  const top = `<div class="top"><span class="b">${L("等你", "Waiting for you")}</span><span class="pg" role="img" aria-label="${Math.min(S.ov.i + 1, n)}/${n}">${S.ov.list.map((x, i) => `<i class="${x.id in S.done ? "d" : i === S.ov.i ? "n" : ""}"></i>`).join("")}</span>${bt(L("先到这", "Stop here"), "endpass", "", "s")}</div>`;
  if (!d) { const a = S.ov.list.filter(x => S.done[x.id] >= 0); return `<div class="ov" data-h style="--h:${S.hue};--c:.35" role="dialog" aria-modal="true">${top}<div class="mid"><div class="dc"><h1>${a.length === n ? L("都定了。", "All decided.") : L("过完了。", "That's everything.")}</h1><p class="mut" style="margin-bottom:14px">${L("助理接着办这些：", "The assistant is moving on these:")}</p>${a.map(x => `<div class="rw" style="cursor:default">${st("run")}<span class="nm el">${x.opts[S.done[x.id]].then()}</span><span class="r">${x.undo === false ? "" : `<button class="bt s" data-a="undec" data-v="${x.id}">${L("改主意", "Change")}</button>`}</span></div>`).join("")}<div class="fx" style="margin-top:20px">${bt(L("回到刚才", "Back to work"), "endpass", "", "p")}</div></div></div></div>`; }
  return `<div class="ov" data-h style="--h:${d.h};--c:1" role="dialog" aria-modal="true" aria-label="${esc(d.q())}">${top}<div class="mid"><div class="dc" ${k("decision")} data-h style="--h:${d.h};--c:1"><div class="kn">${I(d.i)}<span>${d.from()}</span></div><h1>${d.q()}</h1>${d.body ? d.body() : ""}${d.pick ? picks(d) : ""}<div style="margin-top:16px">${(d.pick ? [] : d.opts).map((o, i) => `<button class="op ${i === 0 ? "p" : ""}" data-a="decide" data-v="${d.id}|${i}"><kbd>${i + 1}</kbd><span><span class="b">${o.t()}</span>${o.s ? ` <span class="mut">${o.s()}</span>` : ""}</span></button>`).join("")}</div><div class="fx" style="margin-top:14px"><button class="bt s" data-a="lateron" data-v="${d.id}">${L("以后再说", "Later")} <kbd class="kb">L</kbd></button><span class="sp"></span>${d.open ? `<button class="bt s" data-a="peek" data-v="${d.open}">${L("先看原件", "Open it")}</button>` : ""}</div></div></div></div>`;
}
function decide(id, i, quiet) {
  const step = () => { S.done[id] = i; const d = DEC.find(x => x.id === id); d.opts[i]?.run?.(); if (S.ov) { S.ov.i++; while (S.ov.list[S.ov.i] && S.ov.list[S.ov.i].id in S.done) S.ov.i++; over(); } draw(); layout(); if (!S.ov && !quiet && i >= 0) toast(d.opts[i].then(), d.undo === false ? null : () => { delete S.done[id]; draw(); layout(); }); };
  const c = $(".ov .dc"); if (c && !still()) { c.classList.add("out"); later(200, step); } else step();
}

/* ---- 说一句 ---- */
function send(text) {
  const t = (text ?? $("#say").value).trim(); if (!t) return; const sc = scope(), btw = S.when === "btw", q = S.when === "next"; $("#say").value = ""; $("#say").style.height = ""; $("#find")?.remove();
  const self = sc === "code:login", key = self ? "code:login" : sc, M = (S.msgs[key] ||= []), one = { me: t, btw, q }; M.push(one);
  const chat = self ? "code:login" : "chat:" + sc; if (!S.row.includes(chat)) open(chat, $("#cmp")); else { S.focus = S.row.indexOf(chat); layout(); }
  const re = () => { draw(chat); const b = $(`.sheet[data-id="${chat}"] .sc`); if (b) b.scrollTo({ top: b.scrollHeight, behavior: still() ? "auto" : "smooth" }); }; re();
  later(650, () => { one.ack = btw ? L("只回答，不动手上的活：下一步是配图，画完会先给你看。", "Answering only, the work goes on: next is the diagram, and you will see it first.") : q ? L("排在现在这步后面。", "Queued behind the current step.") : L("收到，现在就办。", "On it."); if (!btw) one.cell = t.length > 18 ? t.slice(0, 18) + "…" : t; re(); if (!btw) later(q ? 5200 : 3400, () => { one.ok = true; re(); }); });
  S.when = "now";
}

/* ---- 点 ---- */
const A = {
  open: (v, el) => open(v, el), focus: v => { S.focus = Math.max(0, S.row.indexOf(v)); closeAll(); layout(); draw(); }, close, menu: () => { S.menu = !S.menu; foot(); },
  pass: () => { S.menu = false; S.ov = { list: left(), i: 0 }; over(); }, endpass: () => { S.ov = null; over(); draw(); layout(); }, decide: v => { const [id, i] = v.split("|"); decide(id, +i); },
  lateron: () => { const go2 = () => { if (!S.ov) return; S.ov.i++; over(); }; const c = $(".ov .dc"); if (c && !still()) { c.classList.add("out"); later(200, go2); } else go2(); },
  undec: id => { delete S.done[id]; S.ov = { list: [DEC.find(x => x.id === id)], i: 0 }; over(); draw(); }, peek: v => { S.ov = null; over(); open(v); },
  send: () => send(), say: v => { S.when = "now"; send(v); }, when: v => { S.when = v; foot(); $("#say").focus(); }, to: () => { S.to = (S.to + 1) % 3; foot(); $("#say").focus(); },
  rec: () => { S.rec = !S.rec; if (!S.rec) { $("#say").value = L("把发布时间改到周五上午十点", "Move the release to Friday at ten"); } foot(); if (!S.rec) { found(); $("#say").focus(); } },
  set: (v) => { const [key, val] = v.split("="); S.f[key] = val === "!" ? !S.f[key] : val; draw(); }, toast: v => toast(v), go: v => go(v.split(",")), onb: () => { closeAll(); S.obs = 0; over(); }, edge: () => { closeAll(); S.dsk = true; over(); },
  x: () => closeAll(), cmd: v => { $("#find")?.remove(); $("#say").value = ""; if (v === "btw") { S.when = "btw"; foot(); $("#say").focus(); } else if (v === "goal") { S.f.long = true; open("code:login"); draw(); } else open(v); },
  lang: v => { S.lang = v; root.lang = v === "zh" ? "zh-CN" : "en"; root.lang = v; all(); }, mode: v => { S.mode = v; root.classList.toggle("dark", v === "dark"); proto(); draw("set"); }, w: v => { S.w = v; $(".stage").className = "stage " + (v === "full" ? "" : "w" + v); proto(); layout(); draw(); },
  slow: v => { S.slow = v === "off" ? 1 : S.slow === 1 ? 4 : 1; root.style.setProperty("--slow", S.slow); proto(); }, xray: () => { S.xray = !S.xray; $(".app").classList.toggle("xray", S.xray); proto(); }, topics: () => { S.topics = !S.topics; proto(); },
  topic: i => { A.slow("off"); S.topics = false; S.tour = -1; proto(); TOPICS()[i].run(); }, tour: v => { A.slow("off"); S.tour = v === "x" ? -1 : +v; proto(); if (S.tour >= 0) TOUR()[S.tour].run(); layout(); }, reset: () => { A.slow("off"); Object.assign(S, { done: {}, msgs: {}, f: {}, shelf: ["shot", "quote", "xls"], hue: 250, chroma: 1, skin: "paper" }); skin(); go(["today"]); },
};
function skin() { root.style.setProperty("--nh", S.hue); root.style.setProperty("--nc", S.chroma); }
document.addEventListener("click", e => {
  const el = e.target.closest("[data-a]"); if (!e.target.closest(".sel")) $(".sel")?.remove();
  if (!el) { if (S.menu && !e.target.closest(".menu")) { S.menu = false; foot(); } if (S.topics && !e.target.closest(".topics")) { S.topics = false; proto(); } if (!e.target.closest("#cmp")) $("#find")?.remove(); const s = e.target.closest(".sheet:not(.sp-on)"); if (s && S.row[S.focus] !== s.dataset.id && !getSelection().toString()) { S.focus = S.row.indexOf(s.dataset.id); layout(); } return; }
  if (S.menu && el.dataset.a !== "menu") { S.menu = false; $("#menu")?.remove(); }
  (A[el.dataset.a] || (() => {}))(el.dataset.v, el, e);
});
document.addEventListener("keydown", e => {
  const typing = /TEXTAREA|INPUT/.test(e.target.tagName) || e.target.isContentEditable;
  if (S.ov) { const d = S.ov.list[S.ov.i]; if (d && /^[1-3]$/.test(e.key) && d.opts[+e.key - 1]) { e.preventDefault(); return decide(d.id, +e.key - 1); } if (d && /^l$/i.test(e.key)) return A.lateron(d.id); if (e.key === "Escape") return A.endpass(); return; }
  if (e.key === "Escape") { if (S.obs != null || S.dsk || S.menu || S.topics || $("#find") || $(".sel")) { $("#find")?.remove(); return closeAll(), foot(); } if (typing) return e.target.blur(); return close(S.row[S.row.length - 1]); }
  if ((e.metaKey || e.ctrlKey) && e.key === "k") { e.preventDefault(); return $("#say").focus(); }
  if (e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) { e.preventDefault(); S.focus = Math.min(S.row.length - 1, Math.max(0, S.focus + (e.key === "ArrowLeft" ? -1 : 1))); layout(); draw(); }
  if (!typing && S.tour >= 0 && e.key === "ArrowRight" && TOUR()[S.tour + 1]) A.tour(S.tour + 1);
});
/* 划一段字：先给一个最可能的动作 */
document.addEventListener("mouseup", () => setTimeout(() => {
  const s = getSelection(); $(".sel")?.remove(); if (!s.rangeCount || s.isCollapsed || !s.toString().trim()) return; const at = s.anchorNode.parentElement; if (!at?.closest(".doc,.me,.ans")) return; pickBar(s.getRangeAt(0).getBoundingClientRect());
}, 10));
function pickBar(r) {
  const app = $(".app").getBoundingClientRect(), d = document.createElement("div"); d.className = "sel"; const ph = isPhone();
  d.innerHTML = `<button class="sug" data-a="picked" data-v="short">${I("spark")}<span>…</span></button>${[["chat", "btw", L("问一句", "Ask")], ["todo", "todo", L("建待办", "To-do")], ["note", "mem", L("让 AI 记住", "Remember")], ["tray", "shelf", L("存置物架", "Shelf")]].slice(0, ph ? 2 : 4).map(([i, v, t]) => `<button data-a="picked" data-v="${v}">${I(i)}${t}</button>`).join("")}`;
  $(".app").append(d); const w = d.offsetWidth + 60; d.style.left = Math.max(8, Math.min(r.left - app.left + r.width / 2 - w / 2, app.width - w - 8)) + "px"; d.style.top = Math.max(8, r.top - app.top - 46) + "px"; later(500, () => { const x = $(".sug span", d); if (x) x.textContent = L("改短一些", "Make it shorter"); });
}
A.picked = v => {
  const t = getSelection().toString().trim(); $(".sel")?.remove(); getSelection().removeAllRanges();
  if (v === "short") { S.f.short = true; draw("doc"); toast(L("改短了一句", "Shortened one sentence"), () => { S.f.short = false; draw("doc"); }); }
  if (v === "btw") { S.when = "btw"; send(L("「", "“") + t.slice(0, 24) + L("」这句有依据吗？", "” — is there a source for this?")); }
  if (v === "todo") toast(L("已建待办，放在这件事里", "To-do added to this matter"), () => {}); if (v === "mem") toast(L("记住了，在「它知道你什么」里能改", "Remembered. Edit it under What it knows"), () => {});
  if (v === "shelf") { S.shelf.push("sel"); foot(); toast(L("放上置物架了", "On the Shelf"), () => { S.shelf.pop(); foot(); }); }
};
/* 拖放 */
let drag = null;
document.addEventListener("dragstart", e => { const el = e.target.closest?.("[draggable]"); if (!el) return; drag = el; e.dataTransfer.setData("text/plain", el.textContent.trim()); setTimeout(() => $(".app").classList.add("dragging")); });
document.addEventListener("dragend", () => { $(".app").classList.remove("dragging"); drag = null; });
document.addEventListener("dragover", e => { const d = e.target.closest?.("[data-drop]"); $$("[data-drop]").forEach(x => x.classList.toggle("ov2", x === d)); if (d) e.preventDefault(); });
document.addEventListener("drop", e => {
  const d = e.target.closest?.("[data-drop]"); if (!d || !drag) return; e.preventDefault(); const v = d.dataset.drop, n = $(".nm", drag)?.textContent || L("这一件", "Item"), id = drag.dataset.v; $(".app").classList.remove("dragging");
  if (v === "shelf") { S.shelf.push("d"); foot(); toast(n + L(" 放上置物架了", " is on the Shelf"), () => { S.shelf.pop(); foot(); }); } else if (v === "todo") toast(L("已建待办：", "To-do: ") + n, () => {}); else if (v === "matter") toast(n + L(" 也放进了「登录重构」", " is now also in Login rework"), () => {}); else { if (REG[id] || REG[base(id)]) { const i = S.row.indexOf(id); if (i < 0) open(id); } $("#say").focus(); foot(); }
});

/* ---- 原型外 ---- */
function proto() {
  const p = $("#proto"); const on = (c, t, a, v = "") => `<button class="pb" data-a="${a}" data-v="${v}" aria-pressed="${!!c}">${t}</button>`;
  p.innerHTML = `<b>${L("Molis Work 整体设计", "Molis Work, whole product")}</b><button class="pb on" data-a="tour" data-v="0">${I("play")}${L("走一遍", "Walk through")}</button><button class="pb" data-a="topics" aria-expanded="${S.topics}">${L("全部定样", "All screens")} <span class="num">${TOPICS().length}</span></button><span class="sp"></span>
  ${on(S.xray, L("看构成", "Show parts"), "xray")}${on(S.slow > 1, L("慢放动效", "Slow motion"), "slow")}<span class="pseg">${[["full", L("全宽", "Full")], ["1024", "1024"], ["390", "390"]].map(([v, t]) => on(S.w === v, t, "w", v)).join("")}</span><span class="pseg">${on(S.mode === "light", L("浅", "Light"), "mode", "light")}${on(S.mode === "dark", L("深", "Dark"), "mode", "dark")}</span><span class="pseg">${on(S.lang === "zh", "中文", "lang", "zh")}${on(S.lang === "en", "EN", "lang", "en")}</span><button class="pb" data-a="reset">${L("重置", "Reset")}</button>
  ${S.topics ? `<div class="topics">${TOPICS().map((t, i) => `<button data-a="topic" data-v="${i}"><span class="n">${t.n}</span><span class="b">${t.t}</span><span class="d">${t.d}</span></button>`).join("")}</div>` : ""}`;
  const T = $("#tour"), s = TOUR()[S.tour]; T.hidden = !s; T.style.display = s ? "" : "none"; if (s) T.innerHTML = `<span class="num b">${S.tour + 1}/${TOUR().length}</span><p>${s.say}</p>${S.tour ? `<button class="pb" data-a="tour" data-v="${S.tour - 1}">${L("上一步", "Back")}</button>` : ""}${TOUR()[S.tour + 1] ? `<button class="pb" data-a="tour" data-v="${S.tour + 1}">${L("下一步", "Next")}</button>` : ""}<button class="pb" data-a="tour" data-v="x">${L("自己点", "Explore")}</button>`;
}
function start() {
  root.classList.toggle("dark", S.mode === "dark"); root.lang = S.lang; skin();
  const say = $("#say"); say.addEventListener("focus", () => foot()); say.addEventListener("blur", () => setTimeout(foot, 130));
  say.addEventListener("input", () => { say.style.height = "22px"; say.style.height = Math.min(say.scrollHeight, 132) + "px"; $("#sd").disabled = !say.value.trim(); found(); });
  say.addEventListener("keydown", e => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); if (say.value[0] === "/") $("#find .rw")?.click(); else send(); } });
  $("#l2").addEventListener("mousedown", e => { if (!e.target.closest("input")) e.preventDefault(); });
  const q = new URLSearchParams(location.search), h = location.hash.slice(1); if (q.get("lang")) S.lang = root.lang = q.get("lang"); if (q.get("mode")) { S.mode = q.get("mode"); root.classList.toggle("dark", S.mode === "dark"); } if (q.get("w")) { S.w = q.get("w"); $(".stage").className = "stage w" + S.w; } if (q.get("x")) { S.xray = true; $(".app").classList.add("xray"); }
  if (q.has("still")) root.classList.add("still"); box().classList.add("cold"); proto(); layout(); draw(); later(60, () => box().classList.remove("cold")); const i = TOPICS().findIndex(t => t.id === h); if (i >= 0) TOPICS()[i].run(); else if (q.get("tour")) A.tour(q.get("tour"));
  new ResizeObserver(() => layout()).observe($(".app"));
}
