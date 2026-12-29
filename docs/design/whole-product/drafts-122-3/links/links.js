/* 122-3 样稿的交互。数据是模拟的；时间线、按钮、图标、字色都是产品现有的。 */
(() => {
  const root = document.querySelector('.system-work-surface[data-system-owner="matters"]'), $ = (s, r = root) => r.querySelector(s), $$ = (s, r = root) => [...r.querySelectorAll(s)];
  const calm = matchMedia("(prefers-reduced-motion:reduce)"), QUINT = "cubic-bezier(.22,1,.36,1)", MOVE = 700;
  const icon = n => `<svg aria-hidden="true"><use href="#icon-${n}"></use></svg>`;
  const btn = (label, act, variant = "secondary", glyph = "") => `<button type="button" class="mw-btn mw-btn--${variant} mw-btn--sm" data-slot="button" data-do="${act}">${glyph ? icon(glyph) : ""}<span data-slot="button-label">${label}</span></button>`;
  const text = (label, act) => `<button type="button" class="lk-text" data-do="${act}">${label}</button>`;
  const CLASH = { thing: "周六入场指引", a: { name: "更新入场指引", talk: "把入口改到东门", when: "今天 10:02" }, b: { name: "报名页加场次", talk: "加上两个场次", when: "今天 10:20" } };
  const AFFECTED = { thing: "活动方案", a: { name: "改活动方案", talk: "改成周日", when: "今天 10:24" }, b: { name: "更新报名页", talk: "照方案改报名页", when: "昨天 16:05" } };
  if (new URLSearchParams(location.search).has("long")) { CLASH.thing = "周六露台放映会入场指引和志愿者分工说明"; Object.assign(CLASH.a, { name: "更新周六露台放映会的入场指引", talk: "把露台放映会的入口从南门改到东门，同时把排队区和检票时间一起改掉，再通知志愿者" }); Object.assign(CLASH.b, { name: "给报名页加场次并核对人数上限", talk: "加上周六下午和晚上两个场次，核对每一场的人数上限和候补规则" }); }
  const START = { kind: "clash", face: "line", open: false, first: "", over: false, done: false, off: false, checked: false, focus: "a" };
  const s = { ...START }, M = () => s.kind === "affected" ? AFFECTED : CLASH, other = k => k === "a" ? "b" : "a", nm = k => `<span data-nm="${k}">${M()[k].name}</span>`;
  const linked = () => s.kind === "affected" ? !s.checked : !s.done;

  /* ── 页面原来的两种看法 ── */
  const stop = (kind, key, dot, body) => `<div class="mt-stop" data-stop="${kind}" data-key="${key}"><i aria-hidden="true">${dot}</i><div>${body}</div></div>`;
  const row = (key, title, { when, note = "", of = "", link = false } = {}) => `<button class="mt-row" type="button" ${link ? "data-lk" : ""}>${when ? `<time>${when}</time>` : ""}<span data-mt-text>${title}</span>${of ? `<span class="lk-of">${of}</span>` : ""}<small>${note}</small></button>`;
  const stage = (k, { lead, why, title, acts }) => stop("now", k, "", `<div class="mt-lead"><b>${lead}</b><span>${why}</span>${btn("稍后处理", "none", "ghost", "clock")}</div><h2 class="mt-title" tabindex="-1">${title}</h2>`
    + `<button class="mt-source" type="button">${icon("sparkles")}<b>助理</b><span>${M()[k].talk}</span>${icon("chevron-right")}</button><div class="mt-acts">${acts}</div>`);
  function line() {
    const m = M(), first = s.first || "a", then = other(first), out = [stop("old", "o1", "", "<time>今天 09:12</time><span>已发送：场地确认邮件</span>")];
    const asks = (k, lead = "等你确认", why = `属于「${nm(k)}」 · 助理在等你的回复。`) => stage(k, { lead, why, title: m[k].talk, acts: btn("查看详情", "none", "primary") + btn("下一件", "none") });
    if (s.done) out.push(stop("done", first, icon("check"), `<span data-mt-text>${m[first].name}</span>`), asks(then, "前置事项已完成", `「${m[first].name}」已于今天 11:05 完成，可以继续处理。`), stop("next", "v", "", row("v", "整理志愿者名单")));
    else {
      out.push(s.over ? stage(first, { lead: "确认是否完成", why: `「${m[then].name}」正在等待「${m[first].name}」完成。`, title: nm(first), acts: btn("标为完成", "finish", "primary") + btn("继续处理", "none") }) : asks(first));
      if (!s.first) out.push(stop("next", then, "", row(then, m[then].talk, { of: nm(then), link: true })));
      out.push(stop(s.first ? "next" : "far", "v", "", row("v", "整理志愿者名单")));
    }
    out.push(stop("end", "end", icon("flag"), "<span data-mt-text>处理完以上事项后，当前没有其他待办</span>"), stop("head", "h", "", "<small>稍后处理的事项和提醒条件</small>"));
    if (s.first && !s.done) out.push(stop("ahead", then, "", row(then, nm(then), { when: "完成后提醒", link: true })));
    out.push(stop("ahead", "f", "", row("f", "发送入场指引", { when: "周五 10:00", note: "日历" })));
    return `<div class="mt-line">${out.join("")}</div>`;
  }
  function all() {
    const m = M(), hit = s.kind === "affected", item = (k, title, note = "", state = "", link = false) => `<div class="mt-item" role="listitem" data-key="${k}"><div class="mt-item-head"><button class="mt-tick" type="button"><i data-state="${state}"></i>${icon("check")}</button><button class="mt-item-name" type="button" ${link ? "data-lk" : ""}><span>${title}</span><small>${note}</small><em></em></button></div></div>`;
    const group = (name, rows) => `<section class="mt-group"><h2><span>${name}</span></h2><div role="list">${rows}</div></section>`, then = s.first && other(s.first);
    const note = k => hit ? "" : then === k ? `等待「${m[s.first].name}」完成` : m[k].talk, you = k => hit || then === k ? "" : "you";
    return group("现在", item("a", nm("a"), note("a"), you("a"), true) + item("list", "整理志愿者名单") + item("b", nm("b"), note("b"), you("b"), true)) + group("接下来", item("dinner", "预订庆功宴场地")) + group("等待他人", item("venue", "确认露台借用时间", "已发送邮件"));
  }

  /* ── 关联这一层：发丝线、页边的一行字、展开的一场 ── */
  const layer = document.createElement("div"); layer.className = "lk-layer"; root.append(layer);
  const N = 11, NS = "http://www.w3.org/2000/svg", svg = document.createElementNS(NS, "svg"); svg.classList.add("lk-strands"); svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = `<defs>${["a", "b"].map(k => `<linearGradient id="lk-${k}" gradientUnits="userSpaceOnUse"><stop stop-color="currentColor" stop-opacity="0"/><stop offset=".16" stop-color="currentColor" stop-opacity=".7"/><stop offset=".84" stop-color="currentColor"/><stop offset="1" stop-color="currentColor" stop-opacity=".1"/></linearGradient>`).join("")}</defs>`
    + ["b", "a"].map(k => `<g data-b="${k}" stroke="url(#lk-${k})">${Array.from({ length: N }, (_, i) => `<path stroke-width="${i % 4 === 1 ? 1 : .6}" opacity="${(.45 + .5 * Math.cos(i * 1.1) ** 2).toFixed(2)}"/>`).join("")}</g>`).join("");
  const note = document.createElement("div"); note.className = "lk-note";
  const scene = document.createElement("section"); scene.className = "lk-scene"; scene.hidden = true;
  layer.append(svg, note, scene);

  const noteWords = () => { const m = M(); return s.kind === "affected" ? `引用的「<b data-nm="t">${m.thing}</b>」已修改` : s.off ? "已选择不设先后顺序" : s.first ? `先完成「<b>${m[s.first].name}</b>」` : `都在修改「<b data-nm="t">${m.thing}</b>」`; };
  const pair = () => ["a", "b"].map(k => $(`.mt-face [data-key="${k}"]`));
  const box = el => { const r = el.getBoundingClientRect(), o = root.getBoundingClientRect(); return { x: r.left - o.left, y: r.top - o.top, w: r.width, h: r.height, r: r.right - o.left, b: r.bottom - o.top }; };
  const ink = el => { const range = document.createRange(); range.selectNodeContents(el); const r = [...range.getClientRects()].at(-1) ?? el.getBoundingClientRect(), o = root.getBoundingClientRect(); return { x: Math.min(r.right, el.getBoundingClientRect().right) - o.left, y: r.top + r.height / 2 - o.top }; };
  /** 一行最后一个看得见的字后面 */
  const tail = at => { const title = $(".mt-title", at); if (title) return ink(title); const words = $$(".mt-row>*,.mt-item-name>*", at).filter(n => n.textContent.trim() && getComputedStyle(n).opacity !== "0"), ends = words.map(ink), base = ends[0]; return { x: Math.max(...ends.map(e => e.x)), y: base.y }; };

  /* 发丝线：离开名字时收紧，中途散开、交叉一次，再收到对面 */
  const V = { a: 0, b: 0, open: 0 }; let T = { ...V }, F = { ...V }, t0 = 0, dur = 1, until = 0, raf = 0;
  const ease = p => 1 - (1 - p) ** 4, n1 = n => Math.round(n * 10) / 10;
  function strands(k, from, to, w, left) {
    const g = $(`[data-b="${k}"]`, svg), grad = $(`#lk-${k}`, svg), L = to.x - from.x, wide = 3 + V.open * 15, sign = k === "a" ? 1 : -1;
    g.setAttribute("opacity", n1(100 * w * (.3 + .62 * V.open)) / 100);
    const set = (x1, y1, x2, y2) => { grad.setAttribute("x1", x1); grad.setAttribute("y1", y1); grad.setAttribute("x2", x2); grad.setAttribute("y2", y2); };
    if (left) set(from.x, from.y, from.x, to.y + .01); else set(from.x, 0, to.x, 0);
    [...g.children].forEach((path, i) => {
      const f = i / (N - 1) - .5, wave = Math.sin(i * 1.7 + (k === "a" ? 0 : 2)) * wide * .35; let d;
      if (left) { const out = 15 + f * 13 + wave * .3, my = (from.y + to.y) / 2; d = `M${n1(from.x)} ${n1(from.y + f * 2)}C${n1(from.x - out)} ${n1(from.y + 2)} ${n1(from.x - out)} ${n1(from.y + 14)} ${n1(from.x - 17 + f * 9)} ${n1(my)}S${n1(to.x - out + f * 6)} ${n1(to.y)} ${n1(to.x)} ${n1(to.y + f * 2)}`; }
      else { const o = V.open, turn = Math.max(.52, 1 - Math.max(74, Math.abs(to.y - from.y) * .5) / Math.max(L, 1)) * (1 - o) + .52 * o, mx = from.x + L * turn, my = from.y + (to.y - from.y) * .5 - f * wide * 1.5 * sign + wave;
        d = `M${n1(from.x)} ${n1(from.y + f * 1.6)}C${n1(from.x + L * .2)} ${n1(from.y + f * wide * 2.4 + wave)} ${n1(from.x + L * turn * (.84 - .15 * o))} ${n1(from.y + (to.y - from.y) * .12 * o + f * wide * 2 * sign + wave)} ${n1(mx)} ${n1(my)}S${n1(from.x + L * (turn + (1 - turn) * .57))} ${n1(to.y - f * wide * .9)} ${n1(to.x)} ${n1(to.y + f * 2.4)}`; }
      path.setAttribute("d", d); path.style.display = V.open < .05 && i % 2 ? "none" : "";
    });
  }
  function paint() {
    const [a, b] = pair(), narrow = root.clientWidth < 760, show = linked() && a && b && !(s.off && !s.open);
    svg.style.display = show ? "" : "none"; if (!show) return;
    let from, to;
    if (!scene.hidden) {
      const thing = $(".lk-thing span", scene), end = k => ink($(`.lk-name[data-k="${k}"] .lk-word i:last-of-type`, scene));
      if (narrow) { const left = el => { const r = box(el); return { x: r.x - 8, y: r.y + r.h / 2 }; }; from = { a: left($('.lk-name[data-k="a"] .lk-word', scene)), b: left($('.lk-name[data-k="b"] .lk-word', scene)) }; to = left(thing); }
      else { from = { a: end("a"), b: end("b") }; for (const k of ["a", "b"]) from[k].x += 12; const r = box(thing); to = { x: r.x - 14, y: r.y + r.h / 2 }; }
    } else { if (narrow) { svg.style.display = "none"; return; } const r = box(note); to = { x: r.x - 12, y: r.y + r.h / 2 }; from = { a: tail(a), b: tail(b) };
      for (const [k, el] of [["a", a], ["b", b]]) { from[k].x += 14; if (el.contains(note)) from[k].x = Math.min(from[k].x, to.x - 18); else if (from[k].x > to.x - 56) from[k] = { x: to.x - 84, y: box($(".mt-title,.mt-item-name", el)).b + 4 }; } }
    svg.style.clipPath = scene.hidden ? `inset(${box($(".mt-scroll")).y}px 0 0 0)` : "";
    strands("a", from.a, to, V.a, narrow); strands("b", from.b, to, V.b, narrow);
  }
  function loop(now) { const p = Math.min(1, (now - t0) / dur), e = ease(p); for (const k in V) V[k] = F[k] + (T[k] - F[k]) * e; paint(); raf = p < 1 || now < until || root.getAnimations({ subtree: true }).some(a => a.playState === "running") ? requestAnimationFrame(loop) : 0; }
  function aim(to, ms = MOVE) { F = { ...V }; T = { ...T, ...to }; t0 = performance.now(); dur = calm.matches ? 1 : ms; until = t0 + dur + 80; if (!raf) raf = requestAnimationFrame(loop); }
  const weights = () => s.open ? s.first ? { a: s.first === "a" ? 1 : .16, b: s.first === "b" ? 1 : .16 } : { a: s.focus === "a" ? 1 : .3, b: s.focus === "b" ? 1 : .3 } : s.first ? { a: s.first === "a" ? .8 : .4, b: s.first === "b" ? .8 : .4 } : { a: .6, b: .6 };

  /* 平时那行字占后一件那一行的右端；窄屏跟在第一件后面 */
  function placeNote() {
    const [a, b] = pair(), narrow = root.clientWidth < 760; note.hidden = !linked() || !a || !b || s.open; if (note.hidden) return;
    note.innerHTML = `${narrow ? `<svg viewBox="0 0 40 20" aria-hidden="true">${[0, 1, 2, 3].map(i => `<path d="M1 ${3 + i * .6}C14 ${2 + i * 3} 20 ${14 - i * 2} 39 ${9.4 + i * .5}M1 ${17 - i * .6}C14 ${18 - i * 3} 20 ${6 + i * 2} 39 ${10.6 - i * .5}" stroke="currentColor" stroke-width=".6" opacity="${.35 + i * .13}"/>`).join("")}</svg>` : ""}<span>${noteWords()}</span>${s.off ? '<button type="button" data-do="undo">撤销</button>' : ""}`;
    note.toggleAttribute("data-inline", narrow);
    if (s.off) { note.removeAttribute("role"); note.removeAttribute("tabindex"); note.style.cursor = "default"; delete note.dataset.do; } else { note.setAttribute("role", "button"); note.tabIndex = 0; note.style.cursor = ""; note.dataset.do = "open"; note.setAttribute("aria-expanded", "false"); }
    if (narrow) { note.style.cssText = ""; const at = a.compareDocumentPosition(b) & 4 ? a : b; (at.matches(".mt-item") ? at : $(":scope>div", at)).append(note); return; }
    note.style.cssText = ""; const lower = a.compareDocumentPosition(b) & 4 ? b : a; (lower.matches(".mt-item") ? $(".mt-item-head", lower) : $(":scope>div", lower)).append(note);
    // 线经过的那几行，右端给线留出位置，字不会被压住
    const rows = $$(".mt-face :is(.mt-stop,.mt-item)"), i = rows.indexOf(a), j = rows.indexOf(b); rows.forEach((r, n) => r.toggleAttribute("data-lane", n >= Math.min(i, j) && n < Math.max(i, j))); $(".mt-face").style.setProperty("--lk-lane", note.offsetWidth + 120 + "px");
  }

  const letters = name => [...name].map((c, i) => `<i style="--i:${i}">${c}</i>`).join("");
  function fill() {
    const held = document.activeElement, m = M(), hit = s.kind === "affected", order = s.first ? [s.first, other(s.first)] : ["a", "b"], when = k => s.first ? k === s.first ? "先完成" : "完成后提醒" : `${m[k].when} ${hit && k === "b" ? "引用" : "修改"}`;
    for (const k of order) { let el = $(`.lk-name[data-k="${k}"]`, scene); if (!el) { el = document.createElement("button"); el.type = "button"; el.className = "lk-name"; el.dataset.k = k; el.innerHTML = `<span class="lk-word">${letters(m[k].name)}</span><span class="lk-when"></span>`; el.style.setProperty("--n", m[k].name.length); } $(".lk-when", el).textContent = when(k); el.toggleAttribute("data-on", k === s.focus); el.setAttribute("aria-pressed", String(k === s.focus)); scene.append(el); }
    let side = $(".lk-side", scene); if (!side) { side = document.createElement("div"); side.className = "lk-side"; side.innerHTML = `<p></p><button type="button" class="lk-thing" data-do="none"><span>${m.thing}</span>${icon("arrow-up-right")}</button><div class="lk-says"></div><div class="lk-acts"></div>`; scene.insertAdjacentHTML("beforeend", `<button type="button" class="mw-btn mw-btn--ghost mw-btn--sm lk-close" data-do="close" aria-label="收起">${icon("x")}</button>`); }
    scene.append(side, $(".lk-close", scene));
    $("p", side).textContent = hit ? "「更新报名页」引用的待办已修改" : "两个事项都在修改同一个待办";
    const says = hit ? { a: `<p>由对话「${m.a.talk}」修改。</p><p>请核对「${m.b.name}」是否需要跟着修改。</p>`, b: `<p>由对话「${m.b.talk}」引用，用的是修改前的版本。</p><p>请核对「${m.b.name}」是否需要跟着修改。</p>` }
      : s.first ? { [s.first]: `<p>「${m[s.first].name}」标为完成后，提醒你处理「${m[other(s.first)].name}」。</p>` }
      : Object.fromEntries(["a", "b"].map(k => [k, `<p>由对话「${m[k].talk}」修改。</p><p>选择后，「${m[other(k)].name}」移到「稍后处理」；「${m[k].name}」标为完成时，提醒你处理「${m[other(k)].name}」。</p>`]));
    const holder = $(".lk-says", side); if (holder.dataset.of !== s.kind + s.first) { holder.dataset.of = s.kind + s.first; holder.innerHTML = Object.entries(says).map(([k, t]) => `<div data-k="${k}">${t}</div>`).join(""); void holder.offsetWidth; }
    [...holder.children].forEach(d => d.toggleAttribute("data-on", s.first ? true : d.dataset.k === s.focus));
    const acts = $(".lk-acts", side), want = hit ? "hit" : s.first ? "set" : "ask";
    if (acts.dataset.of !== want) { acts.dataset.of = want; acts.innerHTML = hit ? btn(`打开「${m.thing}」`, "none", "primary") + text("标为已核对", "checked") : s.first ? text("交换顺序", "swap") + text("取消先后顺序", "unset") : btn("", "choose", "primary") + text("不设先后顺序", "ignore"); }
    if (want === "ask") $(".mw-btn [data-slot=button-label]", acts).textContent = `先完成「${m[s.focus].name}」`;
    scene.setAttribute("aria-label", note.textContent.trim());
    if (held && scene.contains(held) && held !== document.activeElement) held.focus({ preventScroll: true });
  }
  let at = {};
  function layout() {
    const W = root.clientWidth, H = root.clientHeight, narrow = W < 760, face = box($(".mt-face")), head = box($(".mt-head")), order = $$(".lk-name", scene), side = $(".lk-side", scene);
    scene.toggleAttribute("data-narrow", narrow);
    const x = narrow ? 58 : face.x + 78, end = narrow ? W - 24 : face.r - 40, room = end - x, names = narrow ? room : Math.round(room * .42), sideW = narrow ? room : Math.round(room * .47);
    for (const [k, v] of Object.entries({ "--lk-x": x, "--lk-names": names, "--lk-side": narrow ? x : end - sideW, "--lk-side-w": sideW, "--lk-end": W - end, "--lk-top": (head.y + 30 + head.b - 8) / 2 })) root.style.setProperty(k, v + "px");
    for (const n of order) { let line = 0, from = 0; $$(".lk-word i", n).forEach((c, i) => { if (c.offsetTop > line + 4) { line = c.offsetTop; from = i; } c.style.setProperty("--i", i - from); }); }
    const hs = order.map(n => n.offsetHeight), GAP = 26, total = hs[0] + GAP + hs[1], cy = narrow ? head.b + 24 + total / 2 : head.b + (H - 116 - head.b) * .45;
    let y = cy - total / 2; order.forEach((n, i) => { n.style.top = y + "px"; y += hs[i] + GAP; });
    const thing = $(".lk-thing", side); side.style.top = (narrow ? cy + total / 2 + 44 : cy - thing.offsetTop - $("span", thing).offsetHeight / 2) + "px";
    at = { x, top: cy - total / 2, bottom: cy + total / 2, narrow };
  }
  /* 别的行让开并退到远处，越远越淡 */
  function recede() {
    const rows = $$(".mt-face :is(.mt-stop,.mt-item)"), [a, b] = pair(), ia = rows.indexOf(a), ib = rows.indexOf(b), lo = Math.min(ia, ib), hi = Math.max(ia, ib);
    const ys = rows.map(r => box(r)), up = lo > 0 ? at.top - 34 - ys[lo - 1].b : 0, down = hi < rows.length - 1 ? at.bottom + 34 - ys[hi + 1].y : 0;
    const first = $(".mt-face .mt-item-name"), dx = first ? at.x - box(first).x : 0;
    rows.forEach((r, i) => { const d = i < lo ? lo - i : i - hi; r.style.transform = i < lo ? `translate(${dx}px,${up}px)` : i > hi ? `translate(${dx}px,${down}px)` : ""; r.style.opacity = at.narrow || (i >= lo && i <= hi) ? 0 : Math.max(.07, .34 - (d - 1) * .075); });
    $$(".mt-group>h2").forEach(h => { h.style.opacity = 0; });
  }
  const restore = () => $$(".mt-face :is(.mt-stop,.mt-item,.mt-group>h2)").forEach(r => { r.style.transform = ""; r.style.opacity = ""; });
  const freeze = fn => { root.toggleAttribute("data-freeze", true); const v = fn(); void root.offsetWidth; root.toggleAttribute("data-freeze", false); return v; };
  const sources = () => Object.fromEntries(["a", "b", "t"].map(k => { const el = $$(`[data-nm="${k}"]`).filter(n => n.checkVisibility() && !scene.contains(n))[0]; return [k, el && { ...box(el), size: parseFloat(getComputedStyle(el).fontSize), color: getComputedStyle(el).color }]; }));
  const target = k => k === "t" ? $(".lk-thing", scene) : $(`.lk-name[data-k="${k}"] .lk-word`, scene);
  /** 同一个名字从这里走到那里；没有出处的，原地显出来 */
  function travel(src, back = false) {
    if (calm.matches) return; 
    for (const k of ["a", "b", "t"]) { const el = target(k), r = box(el), p = src[k], size = k === "t" ? 22 : 28; let there = { opacity: 0 };
      if (p) { const z = p.size / size; there = { transform: `translate(${p.x - r.x}px,${p.y + p.h / 2 - r.y - (k === "t" ? 15.4 : 18.9) * z}px) scale(${z})`, color: p.color }; }
      el.animate(back ? [{}, there] : [there, {}], { duration: MOVE, easing: QUINT, fill: back ? "forwards" : "backwards" }); }
  }
  function open({ quick = false, focus = true } = {}) {
    if (s.open && !scene.hidden) return; clearTimeout(leaving); const src = sources(); s.open = true; s.focus = s.first || (s.kind === "affected" ? "b" : "a"); root.removeAttribute("data-aim");
    scene.innerHTML = ""; scene.hidden = false; delete scene.dataset.leave; fill(); layout(); note.hidden = true; root.toggleAttribute("data-open", true);
    if (quick) { freeze(recede); aim({ ...weights(), open: 1 }, 1); return; }
    recede(); scene.toggleAttribute("data-enter", true); setTimeout(() => scene.removeAttribute("data-enter"), 900); travel(src); aim({ ...weights(), open: 1 });
    if (focus) target(s.focus).parentNode.focus({ preventScroll: true });
  }
  let leaving = 0, hold = 0;
  function close(focus = true) {
    if (!s.open) return; clearTimeout(hold); s.open = false; delete layer.dataset.near;
    const src = freeze(() => { root.toggleAttribute("data-open", false); restore(); placeNote(); const r = sources(); root.toggleAttribute("data-open", true); recede(); return r; });
    note.style.opacity = 0; const [a, b] = pair(); scene.toggleAttribute("data-leave", true); void root.offsetWidth; root.toggleAttribute("data-open", false); restore(); for (const el of [a, b]) el.style.opacity = 0;
    if (!s.first && s.kind !== "affected" && s.off) delete src.t; travel(src, true); aim({ ...weights(), open: 0 });
    leaving = setTimeout(() => { scene.hidden = true; scene.innerHTML = ""; note.style.opacity = ""; for (const el of [a, b]) el.style.opacity = ""; aim(weights(), 240); if (focus) (note.dataset.do ? note : $(".lk-note button"))?.focus?.({ preventScroll: true }); }, calm.matches ? 0 : MOVE - 180);
  }
  function look(k) { if (!s.open || s.focus === k || (s.first && !scene.matches(":focus-within"))) return; s.focus = k; fill(); aim(weights(), 420); }
  /** 定下来：名字换到先后的位置，看清结果，再一起走回时间线 */
  function settle(first, stay = false) {
    clearTimeout(hold); const was = Object.fromEntries(["a", "b"].map(k => [k, box(target(k)).y])); s.first = first; s.focus = first || s.focus; s.off = false;
    freeze(() => { root.toggleAttribute("data-open", false); drawFace(); root.toggleAttribute("data-open", true); fill(); layout(); recede(); });
    if (!calm.matches) for (const k of ["a", "b"]) { const d = was[k] - box(target(k)).y; if (Math.abs(d) > 1) target(k).animate([{ transform: `translateY(${d}px)` }, {}], { duration: MOVE, easing: QUINT }); }
    aim(weights()); if (!stay) hold = setTimeout(() => close(), 1900); else $(".lk-acts button", scene)?.focus({ preventScroll: true });
  }
  function drawFace() { if (note.parentNode !== layer) layer.insertBefore(note, scene); $(".mt-face").innerHTML = s.face === "all" ? all() : line(); $$("[data-mt-face]").forEach(n => n.setAttribute("aria-pressed", String(n.dataset.mtFace === s.face))); pair().forEach(p => p?.toggleAttribute("data-pair", true)); placeNote(); }
  function redraw() {
    const was = new Map($$(".mt-face [data-key]").map(r => [r.dataset.key, box(r).y])); drawFace();
    if (!calm.matches) $$(".mt-face [data-key]").forEach(r => { const d = was.has(r.dataset.key) ? was.get(r.dataset.key) - box(r).y : 0; r.animate([was.has(r.dataset.key) ? { transform: `translateY(${d}px)` } : { opacity: 0 }, {}], { duration: MOVE, easing: QUINT }); });
    aim({ ...weights(), open: 0 });
  }
  const act = what => ({
    open: () => open(), close: () => close(), choose: () => settle(s.focus), swap: () => settle(other(s.first), true), unset: () => settle("", true),
    ignore: () => { s.off = true; close(); }, undo: () => { s.off = false; placeNote(); aim(weights()); }, checked: () => { close(false); setTimeout(() => { s.checked = true; redraw(); }, MOVE); },
    finish: () => { s.done = true; s.over = false; redraw(); },
  })[what]?.();

  root.addEventListener("click", event => {
    const face = event.target.closest("[data-mt-face]"); if (face) { event.stopPropagation(); s.face = face.dataset.mtFace; return redraw(); }
    const name = event.target.closest(".lk-name"); if (name) { clearTimeout(hold); return look(name.dataset.k); }
    const el = event.target.closest("[data-do]"); if (el) { event.stopPropagation(); return act(el.dataset.do); }
    if (s.open && event.target === scene) close();
  }, true);
  let dwell = 0;
  root.addEventListener("pointerover", event => { const name = event.target.closest(".lk-name"); clearTimeout(dwell); if (name && event.pointerType === "mouse") dwell = setTimeout(() => look(name.dataset.k), 90);
    const near = !s.open && linked() && !s.off && event.target.closest(".lk-note,[data-lk],.mt-stop[data-pair] .mt-title"); if (!!near !== "near" in layer.dataset) { near ? layer.dataset.near = "" : delete layer.dataset.near; root.toggleAttribute("data-aim", !!near); if (!s.open) aim(near ? { a: 1.6, b: 1.6 } : weights(), 420); } });
  root.addEventListener("focusin", event => { const name = event.target.closest(".lk-name"); if (name) look(name.dataset.k); });
  addEventListener("keydown", event => {
    if (event.key === "Enter" && event.target === note) { event.preventDefault(); return open(); }
    if (!s.open) return; clearTimeout(hold);
    if (event.key === "Escape") { event.preventDefault(); return close(); }
    const name = event.target.closest?.(".lk-name"); if (!name) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); $$(".lk-name", scene).find(n => n !== name)?.focus({ preventScroll: true }); }
    if (event.key === "Enter" && !s.first && s.kind !== "affected") { event.preventDefault(); settle(name.dataset.k); }
  }, true);
  const refit = () => { if (s.open && !scene.hidden) { freeze(() => { restore(); layout(); recede(); }); } else placeNote(); paint(); };
  new ResizeObserver(refit).observe(root); $(".mt-scroll").addEventListener("scroll", () => { if (!s.open) paint(); }); document.fonts?.ready.then(refit);

  $(".mw-toggle-group")?.removeAttribute("data-seg-thumb");
  const SCENES = { link: {}, open: { open: true }, set: { first: "a", open: true }, after: { first: "a" }, finish: { first: "a", over: true }, turn: { first: "a", done: true }, all: { face: "all" }, affected: { kind: "affected", face: "all" }, affectedopen: { kind: "affected", face: "all", open: true } };
  function play(name) { clearTimeout(hold); clearTimeout(leaving); root.removeAttribute("data-open"); root.removeAttribute("data-aim"); delete layer.dataset.near; scene.hidden = true; scene.innerHTML = ""; note.style.opacity = "";
    const { open: opened = false, ...rest } = SCENES[name] ?? {}; Object.assign(s, START, rest); drawFace(); Object.assign(V, { a: 0, b: 0, open: 0 }); aim(weights(), 900); if (opened) setTimeout(() => open({ focus: false }), calm.matches ? 0 : 500); }
  const theme = name => { document.documentElement.dataset.resolvedTheme = document.documentElement.dataset.theme = name; };
  addEventListener("message", ({ data }) => { if (data?.scene) play(data.scene); if (data?.theme) theme(data.theme); });
  if (new URLSearchParams(location.search).get("theme") === "dark") theme("dark");
  play(location.hash.slice(1) || "link");
})();
