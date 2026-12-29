/* 122-3 ⑤ 样稿：个人空间把已互通项目的事项并进同一条线。数据是模拟的；时间线、按钮、图标、字色都是产品现有的，发丝线和「走到前面」沿用已定稿的事项页。 */
(() => {
  const root = document.querySelector('.system-work-surface[data-system-owner="matters"]'), $ = (s, r = root) => r.querySelector(s), $$ = (s, r = root) => [...r.querySelectorAll(s)];
  const calm = matchMedia("(prefers-reduced-motion:reduce)"), QUINT = "cubic-bezier(.22,1,.36,1)", MOVE = 700;
  const icon = n => `<svg aria-hidden="true"><use href="#icon-${n}"></use></svg>`;
  const btn = (label, act, variant = "secondary", glyph = "") => `<button type="button" class="mw-btn mw-btn--${variant} mw-btn--sm" data-slot="button" data-do="${act}">${glyph ? icon(glyph) : ""}<span data-slot="button-label">${label}</span></button>`;
  const text = (label, act) => `<button type="button" class="lk-text" data-do="${act}">${label}</button>`;

  /* 每个项目只有它自己那条线开头的几件：打开着的现读，没打开的用上次存下的 */
  const P = {
    river: { name: "河岸开放日", sum: "3 件事项，1 件等你确认", head: "等你确认 · 今天 10:02", first: "把入口改到东门", rest: "另有「加上两个场次」「发送入场指引」。" },
    boat: { name: "船库改建", sum: "2 件事项，1 件已逾期", head: "已逾期 · 昨天", first: "确认屋顶报价", rest: "另有「预约验收」。", kept: "昨天 18:20" },
    guide: { name: "志愿者手册", sum: "1 件事项", head: "周四", first: "更新排班表", rest: "没有等你处理的事项。" },
  }, ORDER = Object.keys(P);
  const START = { on: [], face: "line", open: false, focus: "river", front: "mine", all: false };
  const s = { ...START }, has = k => s.on.includes(k);

  /* 所有事项按同一套规则排：等你确认的在前，其次逾期和今天到期，再按日子 */
  const NOW = {
    mine: { lead: "今天到期", why: "个人待办", title: "整理开放日发言稿", source: ["list", "待办", "整理开放日发言稿"], acts: () => btn("标为完成", "none", "primary") + btn("下一件", "next") },
    river: { of: "river", lead: "等你确认", why: "属于「更新入场指引」 · 助理在等你的回复。", title: "把入口改到东门", source: ["sparkles", "助理", "把入口改到东门"], acts: () => btn("去「河岸开放日」处理", "none", "primary") + btn("下一件", "next") },
    boat: { of: "boat", lead: "已逾期", why: "原定昨天完成。", title: "确认屋顶报价", source: ["list", "待办", "确认屋顶报价"], acts: () => btn("去「船库改建」处理", "none", "primary") + btn("下一件", "next") },
  };
  const stop = (kind, key, dot, body, of = "") => `<div class="mt-stop" data-stop="${kind}" data-key="${key}"${of ? ` data-of="${of}"` : ""}><i aria-hidden="true">${dot}</i><div>${body}</div></div>`;
  const from = k => k ? `<span class="pp-of">${P[k].name}</span>` : "";
  const row = (title, { of = "", when = "", note = "" } = {}) => `<button class="mt-row" type="button" data-do="none"${of ? ` aria-label="${title}，去「${P[of].name}」处理"` : ""}>${when ? `<time>${when}</time>` : ""}<span data-mt-text>${title}</span>${from(of)}${note ? `<small>${note}</small>` : ""}</button>`;
  const names = () => ORDER.filter(has).map(k => `<b>${P[k].name}</b>`).join("、");
  const foot = () => `<div class="pp-foot">${s.on.length ? `<span>已加入 ${names()}</span>${text("更改", "open")}` : text("加入其他项目的事项", "open")}</div>`;
  const keptWords = () => ORDER.filter(k => has(k) && P[k].kept).map(k => `<p class="pp-kept">「${P[k].name}」的事项截至${P[k].kept}，打开该项目后更新。</p>`).join("");

  function line() {
    const queue = ["river", "boat"].filter(has), front = s.front !== "mine" && has(s.front) ? s.front : "mine", rest = (front === "mine" ? queue : ["mine", ...queue.filter(k => k !== front)]);
    const n = NOW[front], out = [stop("old", "o1", "", "<time>今天 09:12</time><span>已完成：预约体检</span>")];
    out.push(stop("now", front === "mine" ? "mine" : front + "1", "", `<div class="mt-lead"><b>${n.lead}</b><span>${n.of ? `<b class="pp-lead">${P[n.of].name}</b> · ` : ""}${n.why}</span>${n.of ? "" : btn("稍后处理", "none", "ghost", "clock")}</div><h2 class="mt-title" tabindex="-1">${n.title}</h2>`
      + `<button class="mt-source" type="button" data-do="none">${icon(n.source[0])}<b>${n.source[1]}</b><span>${n.source[2]}</span>${icon("chevron-right")}</button><div class="mt-acts">${n.acts()}</div>`, n.of));
    rest.forEach((k, i) => out.push(k === "mine" ? stop(i ? "far" : "next", "mine", "", row(NOW.mine.title, { note: "今天到期" })) : stop(i ? "far" : "next", k + "1", "", row(NOW[k].title, { of: k, note: k === "river" ? "等你确认" : "已逾期" }), k)));
    out.push(stop("end", "end", icon("flag"), "<span data-mt-text>处理完以上事项后，当前没有其他待办</span>"), stop("head", "h", "", "<small>稍后处理的事项和提醒条件</small>"));
    if (has("river")) out.push(stop("ahead", "river2", "", row("加上两个场次", { of: "river", when: "完成后提醒", note: "等待「更新入场指引」" }), "river"));
    if (has("guide")) out.push(stop("ahead", "guide1", "", row("更新排班表", { of: "guide", when: "周四" }), "guide"));
    out.push(stop("ahead", "m2", "", row("续签场地合同", { when: "周五" })));
    if (has("river")) out.push(stop("ahead", "river3", "", row("发送入场指引", { of: "river", when: "周五 10:00" }), "river"));
    if (has("boat")) out.push(stop("ahead", "boat2", "", row("预约验收", { of: "boat", when: "1 月 6 日" }), "boat"));
    return `<div class="mt-line">${out.join("")}</div>${keptWords()}${foot()}`;
  }
  function all() {
    const item = (key, title, { note = "", state = "", tick = true, meta = "" } = {}) => `<div class="mt-item" role="listitem" data-key="${key}"><div class="mt-item-head">${tick ? `<button class="mt-tick" type="button" aria-label="标为完成"><i data-state="${state}"></i></button>` : `<span class="mt-tick"${state ? "" : " data-none"}><i data-state="${state}"></i></span>`}<button class="mt-item-name" type="button" data-do="none"><span>${title}</span><small>${note}</small><em>${meta}</em></button></div></div>`;
    const group = (name, rows) => `<section class="mt-group"><h2><span>${name}</span></h2><div role="list">${rows}</div></section>`;
    const theirs = { river: item("river1", "更新入场指引", { note: "把入口改到东门", state: "you", tick: false, meta: "等你确认" }) + item("river2", "报名页加场次", { note: "等待「更新入场指引」完成", tick: false }) + item("river3", "发送入场指引", { tick: false, meta: "周五 10:00" }),
      boat: item("boat1", "确认屋顶报价", { tick: false, meta: "已逾期" }) + item("boat2", "预约验收", { tick: false, meta: "1 月 6 日" }), guide: item("guide1", "更新排班表", { tick: false, meta: "周四" }) };
    return group("个人", item("mine", "整理开放日发言稿", { meta: "今天到期" }) + item("m2", "续签场地合同", { meta: "周五" }))
      + ORDER.filter(has).map(k => group(P[k].name, theirs[k] + (P[k].kept ? `<p class="pp-kept">截至${P[k].kept}，打开该项目后更新。</p>` : ""))).join("") + foot();
  }

  /* ── 选项目：名字走到前面，已加入的各引一束线，汇进左边同一条线 ── */
  const layer = document.createElement("div"); layer.className = "lk-layer"; root.append(layer);
  const N = 9, NS = "http://www.w3.org/2000/svg", svg = document.createElementNS(NS, "svg"); svg.classList.add("lk-strands"); svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = `<defs><linearGradient id="pp-fade" gradientUnits="userSpaceOnUse"><stop stop-color="currentColor" stop-opacity=".78"/><stop offset=".62" stop-color="currentColor" stop-opacity=".6"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>`
    + ORDER.map(k => `<g data-p="${k}" stroke="url(#pp-fade)">${Array.from({ length: N }, (_, i) => `<path pathLength="1" stroke-width="${i % 4 === 1 ? 1 : .6}" opacity="${(.45 + .5 * Math.cos(i * 1.1) ** 2).toFixed(2)}"/>`).join("")}</g>`).join("");
  const scene = document.createElement("section"); scene.className = "lk-scene"; scene.hidden = true; layer.append(svg, scene);
  const box = el => { const r = el.getBoundingClientRect(), o = root.getBoundingClientRect(); return { x: r.left - o.left, y: r.top - o.top, w: r.width, h: r.height, r: r.right - o.left, b: r.bottom - o.top }; };
  const n1 = n => Math.round(n * 10) / 10, word = k => $(`.lk-name[data-k="${k}"] .lk-word`, scene);
  function draw() {
    const show = !scene.hidden; svg.style.display = show ? "" : "none"; if (!show) return;
    const rail = at.rail, foot = at.foot, grad = $("#pp-fade", svg); grad.setAttribute("x1", 0); grad.setAttribute("x2", 0); grad.setAttribute("y1", at.top); grad.setAttribute("y2", foot);
    for (const k of ORDER) { const g = $(`[data-p="${k}"]`, svg), r = word(k)?.getClientRects()[0] && box(word(k)); if (!r) continue; const x = r.x - 10, y = r.y + 19;
      [...g.children].forEach((path, i) => { const f = i / (N - 1) - .5, sway = Math.sin(i * 1.7 + ORDER.indexOf(k)) * 5, low = Math.min(foot - 40, y + 74 + f * 14);
        path.setAttribute("d", `M${n1(x)} ${n1(y + f * 2)}C${n1(x - 12 - f * 4)} ${n1(y + 1 + f * 5)} ${n1(rail + f * 13 + sway * .5)} ${n1(y + 10)} ${n1(rail + f * 9)} ${n1(low)}S${n1(rail + f * 2.4 - sway * .3)} ${n1((low + foot) / 2)} ${n1(rail + f * 1.4)} ${n1(foot)}`); }); g.toggleAttribute("data-on", has(k)); }
  }
  const letters = name => [...name].map((c, i) => `<i style="--i:${i}">${c}</i>`).join("");
  function fill() {
    const held = document.activeElement;
    for (const k of ORDER) { let el = $(`.lk-name[data-k="${k}"]`, scene); if (!el) { el = document.createElement("button"); el.type = "button"; el.className = "lk-name"; el.dataset.k = k; el.innerHTML = `<span class="lk-word">${letters(P[k].name)}</span><span class="lk-when"></span>`; el.style.setProperty("--n", P[k].name.length); scene.append(el); }
      $(".lk-when", el).innerHTML = has(k) ? `${icon("check")}已加入` : P[k].sum; el.toggleAttribute("data-in", has(k)); el.toggleAttribute("data-on", k === s.focus); el.setAttribute("aria-pressed", String(k === s.focus)); }
    let side = $(".lk-side", scene); if (!side) { side = document.createElement("div"); side.className = "lk-side"; side.innerHTML = `<div class="lk-says"></div><div class="lk-acts"></div>`; scene.append(side); scene.insertAdjacentHTML("beforeend", `<button type="button" class="mw-btn mw-btn--ghost mw-btn--sm lk-close" data-do="close" aria-label="收起">${icon("x")}</button>`); }
    const holder = $(".lk-says", side), of = s.on.join() + s.all;
    if (holder.dataset.of !== of) { holder.dataset.of = of; holder.innerHTML = ORDER.map(k => `<div data-k="${k}"><p class="pp-small">${P[k].head}</p><p class="pp-first">${P[k].first}</p><p>${P[k].rest}${P[k].kept ? `以上内容截至${P[k].kept}。` : ""}</p>`
      + (has(k) ? `<p>已加入个人空间的事项。处理时打开「${P[k].name}」。</p>` : `<p>加入后，个人空间和个人助理可以读取「${P[k].name}」的内容，该项目也可以使用个人空间的技能、角色、记忆和已连接的服务。</p>`) + `</div>`).join(""); void holder.offsetWidth; }
    [...holder.children].forEach(d => d.toggleAttribute("data-on", d.dataset.k === s.focus));
    const acts = $(".lk-acts", side), want = has(s.focus) ? "in" : "out"; if (acts.dataset.of !== want) { acts.dataset.of = want; acts.innerHTML = want === "in" ? text("移出", "leave") + text("跨空间使用设置", "none") : btn("", "join", "primary") + text("跨空间使用设置", "none"); }
    if (want === "out") $(".mw-btn [data-slot=button-label]", acts).textContent = `加入「${P[s.focus].name}」`;
    scene.setAttribute("aria-label", "加入其他项目的事项"); if (held && scene.contains(held) && held !== document.activeElement) held.focus({ preventScroll: true });
  }
  let at = {};
  function layout() {
    const W = root.clientWidth, H = root.clientHeight, narrow = W < 760, face = box($(".mt-face")), head = box($(".mt-head")), order = ORDER.map(k => $(`.lk-name[data-k="${k}"]`, scene)), side = $(".lk-side", scene);
    scene.toggleAttribute("data-narrow", narrow);
    const x = narrow ? 58 : face.x + 78, end = narrow ? W - 24 : face.r - 40, room = end - x, wide = narrow ? room : Math.round(room * .36), sideW = narrow ? room : Math.round(room * .53);
    for (const [k, v] of Object.entries({ "--lk-x": x, "--lk-names": wide, "--lk-side": narrow ? x : end - sideW, "--lk-side-w": sideW, "--lk-end": W - end, "--lk-top": (head.y + 30 + head.b - 8) / 2 })) root.style.setProperty(k, v + "px");
    const hs = order.map(n => n.offsetHeight), GAP = 24, total = hs.reduce((a, b) => a + b, 0) + GAP * (hs.length - 1), tall = Math.max(total, narrow ? 0 : side.offsetHeight), cy = narrow ? head.b + 20 + total / 2 : head.b + 30 + Math.max(tall / 2, (H - 116 - head.b) * .42);
    let y = cy - total / 2; order.forEach((n, i) => { n.style.top = y + "px"; y += hs[i] + GAP; });
    side.style.top = (narrow ? cy + total / 2 + 40 : cy - total / 2 + 8) + "px";
    at = { x, rail: narrow ? 28 : face.x + 50, top: cy - total / 2, foot: narrow ? cy + total / 2 + 26 : H - 116, narrow };
  }
  const freeze = fn => { root.toggleAttribute("data-freeze", true); const v = fn(); void root.offsetWidth; root.toggleAttribute("data-freeze", false); return v; };
  const recede = () => $$(".mt-face :is(.mt-stop,.mt-item,.mt-group>h2,.pp-foot,.pp-kept)").forEach(r => { r.style.opacity = 0; });
  const restore = () => $$(".mt-face :is(.mt-stop,.mt-item,.mt-group>h2,.pp-foot,.pp-kept)").forEach(r => { r.style.opacity = ""; });
  let leaving = 0;
  function open(quick = false) {
    if (s.open) return; clearTimeout(leaving); s.open = true; s.focus = ORDER.find(k => !has(k)) ?? ORDER[0]; scene.innerHTML = ""; scene.hidden = false; delete scene.dataset.leave; root.toggleAttribute("data-open", true);
    // 已经在线上的项目名，从页脚那一行走上来
    const were = Object.fromEntries($$(".pp-foot b").map(b => [b.textContent, box(b)])); fill(); layout(); quick ? freeze(recede) : recede(); draw();
    if (quick || calm.matches) return; scene.toggleAttribute("data-enter", true); setTimeout(() => scene.removeAttribute("data-enter"), 1000);
    ORDER.forEach((k, i) => { const el = word(k), r = box(el), p = were[P[k].name]; el.animate([p ? { transform: `translate(${p.x - r.x}px,${p.y - r.y}px) scale(${13 / 28})` } : { opacity: 0, transform: "translateX(-14px)" }, {}], { duration: MOVE, delay: p ? 0 : 60 + i * 60, easing: QUINT, fill: "backwards" }); });
    $(`.lk-name[data-k="${s.focus}"]`, scene).focus({ preventScroll: true });
  }
  function close() {
    if (!s.open) return; clearTimeout(leaving); s.open = false; scene.toggleAttribute("data-leave", true); svg.toggleAttribute("data-leave", true); face(true); recede(); void root.offsetWidth; root.toggleAttribute("data-open", false); restore();
    leaving = setTimeout(() => { scene.hidden = true; scene.innerHTML = ""; svg.removeAttribute("data-leave"); draw(); $('.pp-foot [data-do="open"]')?.focus({ preventScroll: true }); }, calm.matches ? 0 : 420);
  }
  /** 加入或移出：线先汇进去或退出来，名字留在原处，可以接着选 */
  function choose(k, on) { s.on = on ? ORDER.filter(x => x === k || has(x)) : s.on.filter(x => x !== k); if (!on && s.front === k) s.front = "mine"; fill(); draw(); $(".lk-acts button", scene)?.focus({ preventScroll: true }); }
  let shown = new Set();
  function face(arrive = false) {
    const was = new Map($$(".mt-face [data-key]").map(r => [r.dataset.key, box(r).y])); $(".mt-face").innerHTML = s.face === "all" ? all() : line(); $$("[data-mt-face]").forEach(n => n.setAttribute("aria-pressed", String(n.dataset.mtFace === s.face)));
    if (arrive && !calm.matches) { let late = 0; $$(".mt-face [data-key]").forEach(r => { const y = was.get(r.dataset.key), d = y === undefined ? 0 : y - box(r).y; r.animate([y === undefined ? { opacity: 0, transform: "translateX(-12px)" } : { transform: `translateY(${d}px)` }, {}], { duration: MOVE, delay: y === undefined ? 180 + 70 * late++ : 0, easing: QUINT, fill: "backwards" }); }); }
    shown = new Set($$(".mt-face [data-key]").map(r => r.dataset.key));
  }
  const look = k => { if (!s.open || s.focus === k) return; s.focus = k; fill(); };
  const act = what => ({ open: () => open(), close, join: () => choose(s.focus, true), leave: () => choose(s.focus, false), next: () => { const l = ["mine", "river", "boat"].filter(k => k === "mine" || has(k)); s.front = l[(l.indexOf(s.front) + 1) % l.length]; face(true); } })[what]?.();
  root.addEventListener("click", event => {
    const which = event.target.closest("[data-mt-face]"); if (which) { event.stopPropagation(); s.face = which.dataset.mtFace; return face(); }
    const name = event.target.closest(".lk-name"); if (name) return look(name.dataset.k);
    const el = event.target.closest("[data-do]"); if (el) { event.stopPropagation(); return act(el.dataset.do); }
    if (s.open && event.target === scene) close();
  }, true);
  let dwell = 0;
  root.addEventListener("pointerover", event => { const name = event.target.closest(".lk-name"); clearTimeout(dwell); if (name && event.pointerType === "mouse") dwell = setTimeout(() => look(name.dataset.k), 90); });
  root.addEventListener("focusin", event => { const name = event.target.closest(".lk-name"); if (name) look(name.dataset.k); });
  addEventListener("keydown", event => {
    if (!s.open) return; if (event.key === "Escape") { event.preventDefault(); return close(); }
    const name = event.target.closest?.(".lk-name"); if (!name) return; const d = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (d) { event.preventDefault(); $(`.lk-name[data-k="${ORDER[(ORDER.indexOf(name.dataset.k) + d + ORDER.length) % ORDER.length]}"]`, scene).focus({ preventScroll: true }); }
    if (event.key === "Enter") { event.preventDefault(); $(".lk-acts button", scene)?.focus({ preventScroll: true }); }
  }, true);
  const refit = () => { if (s.open) freeze(() => { layout(); recede(); }); draw(); }; new ResizeObserver(refit).observe(root); document.fonts?.ready.then(refit);

  $(".mw-toggle-group")?.removeAttribute("data-seg-thumb"); for (const b of document.querySelectorAll('[data-tab-home] [role=tab] span,[data-tab-home] button span')) if (b.textContent.trim() === "项目主页") b.textContent = "个人空间";
  $(".mt-head h1 span").textContent = "2026年12月28日";
  const SCENES = { plain: {}, pick: { open: true }, picked: { on: ["river", "boat"], open: true, focus: "river" }, merged: { on: ["river", "boat"] }, theirs: { on: ["river", "boat"], front: "river" }, all: { on: ["river", "boat"], face: "all" }, left: { on: ["river"] } };
  function play(name) { clearTimeout(leaving); root.removeAttribute("data-open"); scene.hidden = true; scene.innerHTML = ""; const { open: opened, focus, ...rest } = SCENES[name] ?? {}; Object.assign(s, START, { on: [] }, rest); face(); restore(); draw(); if (opened) { open(quick); if (focus) look(focus); } }
  const quick = new URLSearchParams(location.search).has("still"), theme = name => { document.documentElement.dataset.resolvedTheme = document.documentElement.dataset.theme = name; };
  addEventListener("message", ({ data }) => { if (data?.scene) play(data.scene); if (data?.theme) theme(data.theme); });
  if (new URLSearchParams(location.search).get("theme") === "dark") theme("dark");
  play(location.hash.slice(1) || "plain");
})();
