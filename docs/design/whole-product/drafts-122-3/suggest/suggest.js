/* 122-3 ⑥ 样稿：助理读了内容以后提出的关联。数据是模拟的；底子是真实产品的页面。 */
(() => {
  const root = document.querySelector('.system-work-surface[data-system-owner="matters"]'), $ = (s, r = root) => r?.querySelector(s) ?? null, $$ = (s, r = root) => [...(r?.querySelectorAll(s) ?? [])];
  const still = matchMedia("(prefers-reduced-motion:reduce)"), QUINT = "cubic-bezier(.22,1,.36,1)", NS = "http://www.w3.org/2000/svg";
  const icon = n => `<svg aria-hidden="true"><use href="#icon-${n}"></use></svg>`;
  const btn = (label, act, variant = "secondary", glyph = "") => `<button type="button" class="mw-btn mw-btn--${variant} mw-btn--sm" data-slot="button" data-do="${act}">${glyph ? icon(glyph) : ""}<span data-slot="button-label">${label}</span></button>`;
  const choice = (label, act) => `<button class="mt-scene-choice" type="button" data-do="${act}">${label}</button>`;
  const n1 = n => Math.round(n * 10) / 10;

  /** 每条关联：说一句话，再各举一处原文。`mark` 是要对照的那几个字，助理给的；线怎么走由关联的种类定。 */
  const LINKS = {
    differ: { kind: "differ", words: "开放时间不一致", by: "助理对比两处内容后提出：开放时间不一致", note: "修改其中一处后，这条提示自动撤下。",
      a: { id: "guide", name: "更新入场指引", src: "「周六入场指引」第 2 段", open: "打开「周六入场指引」", mark: "18:30 开放", quote: "东门 <b>18:30</b> 开放，请提前准备预约码。" },
      b: { id: "signup", name: "报名页加场次", src: "「报名页」场次说明", open: "打开「报名页」", mark: "18:00 入场", quote: "请于 <b>18:00</b> 从东门入场，迟到不补票。" },
      other: ["标为已核对", "checked"], done: ["已核对", "这两处内容不变，就不再提示。"] },
    order: { kind: "order", words: "到场时间取决于开放时间", by: "助理对比两处内容后提出：到场时间取决于开放时间",
      a: { id: "guide", name: "更新入场指引", src: "对话「把入口改到东门」", mark: "开放时间未确定", quote: "开放时间改到 <b>18:30</b>，还是保持 <b>18:00</b>？" },
      b: { id: "remind", name: "发送到场提醒", src: "待办的备注", mark: "到场时间未填写", quote: "开放前 <b>1 小时</b>到场，具体时间待填。" },
      other: ["不设先后顺序", "checked"], done: ["已设先后顺序", "「更新入场指引」标为完成时，提醒你处理「发送到场提醒」。"], passed: ["不设先后顺序", "这两处内容不变，就不再提示。"] },
    across: { kind: "differ", words: "投影仪的使用时间重叠", by: "助理对比两个项目后提出：投影仪的使用时间重叠", note: "在原项目修改时间后，这条提示自动撤下。",
      a: { id: "screen", name: "布置放映区", src: "河岸开放日 · 事项「布置放映区」", open: "去「河岸开放日」处理", mark: "周六 14:00–18:00", quote: "布置期间使用<b>投影仪</b>和幕布，晚上放映前收好。" },
      b: { id: "review", name: "召开验收会", src: "船库改建 · 日程「召开验收会」", open: "去「船库改建」处理", mark: "周六 15:00–16:00", quote: "在船库二楼开会，需要<b>投影仪</b>和白板。" },
      other: ["不再提示", "checked"], done: ["不再提示", "这两处内容不变，就不再提示。"] },
  };
  /* 一行的写法照产品：回形针、右端的操作、停靠点 */
  const clip = `<span class="mt-clip" aria-hidden="true">${icon("paperclip")}</span>`;
  const stop = (kind, id, body, dot = "") => `<div class="mt-stop" data-stop="${kind}" data-id="${id}"><i aria-hidden="true">${dot}</i><div>${body}</div></div>`;
  const row = (title, { when = "", of = "", action = "", mine = true } = {}) => `<div class="mt-ref-line"><button class="mt-row" type="button">${when ? `<time>${when}</time>` : ""}<span data-mt-text>${title}</span>${of ? `<span class="mt-of">${of}</span>` : ""}${mine ? clip : ""}</button>${action ? `<button type="button" class="mt-step-action">${action}</button>` : ""}</div>`;
  const now = (lead, why, title, source, acts) => stop("now", "guide", `<div class="mt-lead"><b>${lead}</b><span>${why}</span>${btn("稍后处理", "", "ghost", "clock")}</div><div class="mt-heading"><h2 class="mt-title" data-mt-text tabindex="-1"><button type="button" data-mt-refs><span>${title}</span>${clip}</button></h2>${`<button type="button" class="mw-btn mw-btn--ghost mw-btn--sm mw-btn--icon-only" data-slot="button" aria-label="更多">${icon("more")}</button>`}</div><button class="mt-source" type="button">${icon(source[0])}<b>${source[1]}</b><span>${source[2]}</span>${icon("chevron-right")}</button><div class="mt-acts">${acts}</div>`);
  const head = words => stop("head", "", `<small data-mt-text>${words}</small>`), flag = stop("end", "end", `<span data-mt-text>处理完以上事项后，当前没有其他待办</span>`, icon("flag"));
  const PAGES = {
    project: () => [stop("old", "", `<time>今天 09:12</time><span data-mt-text>已完成：确认东门使用许可</span>`), now("等你确认", "属于「更新入场指引」 · 助理在等你的回复。", "把入口改到东门", ["sparkles", "助理", "把入口改到东门"], btn("查看详情", "", "primary") + btn("下一件", "")),
      stop("next", "signup", row("加上两个场次", { of: "报名页加场次", action: "设为优先" })), flag, head("稍后处理的事项和提醒条件"), stop("ahead", "remind", row("发送到场提醒", { when: "星期五" })), head("未开始"), stop("idle", "signs", row("制作引路牌", { action: "开始此事项" }))],
    personal: () => [stop("old", "", `<time>今天 09:12</time><span data-mt-text>已完成：预约体检</span>`), now("今天截止", "个人待办", "整理开放日发言稿", ["list", "待办", "整理开放日发言稿"], btn("标为完成", "", "primary") + btn("下一件", "")).replace('data-id="guide"', 'data-id="mine"'),
      flag, head("稍后处理的事项和提醒条件"), stop("ahead", "screen", row("布置放映区", { when: "周六 14:00", of: "河岸开放日", mine: false })), stop("ahead", "review", row("召开验收会", { when: "周六 15:00", of: "船库改建", mine: false }))],
  };
  const READ = { project: [["guide", "更新入场指引"], ["signup", "报名页加场次"], ["remind", "发送到场提醒"], ["signs", "制作引路牌"]], personal: [["mine", "整理开放日发言稿"], ["screen", "布置放映区"], ["review", "召开验收会"]] };
  const s = { page: "project", link: "differ", open: false, on: "a", foot: "found", reading: -1, ring: "off", ringState: "" };
  const link = () => s.link && LINKS[s.link];

  /* ── 发丝线 ── 平时收到一句话里；点开以后各连各的，不一致就靠近又分开，有先后就从前一件通到后一件；检查时是一束线从上一件读到下一件 */
  const layer = document.createElement("div"); layer.className = "sg-layer";
  const N = 11, bundle = side => `<g data-side="${side}">${Array.from({ length: N }, (_, i) => `<path stroke="url(#sg-${side})" stroke-width="${i % 4 === 1 ? 1 : .6}" opacity="${(.45 + .5 * Math.cos(i * 1.1) ** 2).toFixed(2)}"/>`).join("")}</g>`;
  const grad = side => `<linearGradient id="sg-${side}" gradientUnits="userSpaceOnUse"><stop stop-color="currentColor" stop-opacity="0"/><stop offset=".14" stop-color="currentColor" stop-opacity=".75"/><stop offset=".86" stop-color="currentColor"/><stop offset="1" stop-color="currentColor" stop-opacity=".1"/></linearGradient>`;
  layer.innerHTML = `<svg class="sg-threads" aria-hidden="true"><defs>${["b", "a", "c"].map(grad).join("")}</defs>${["b", "a", "c"].map(bundle).join("")}</svg><section class="mt-scene sg-scene" tabindex="-1" hidden></section>`;
  root?.append(layer);
  const svg = $(".sg-threads", layer), scene = $(".sg-scene", layer);
  const box = el => { const r = el.getBoundingClientRect(), o = root.getBoundingClientRect(); return { x: r.left - o.left, y: r.top - o.top, w: r.width, h: r.height, r: r.right - o.left, b: r.bottom - o.top }; };
  const end = el => { const range = document.createRange(); range.selectNodeContents(el); const rects = [...range.getClientRects()].filter(r => r.width), o = root.getBoundingClientRect(), last = rects.at(-1) ?? el.getBoundingClientRect(); return { x: last.right - o.left, y: last.top + last.height / 2 - o.top }; };
  const nameIn = r => $("[data-mt-refs]>span:first-child", r) ?? $("[data-mt-text]", r);
  const rowOf = id => $(`.mt-face [data-id="${id}"]`);
  const show = (side, weight) => { const g = $(`[data-side="${side}"]`, svg); g.style.opacity = weight; g.style.display = weight > .01 ? "" : "none"; };
  const span = (side, x1, x2, y1 = 0, y2 = 0) => { const g = $(`#sg-${side}`, svg); for (const [k, v] of Object.entries({ x1, x2, y1, y2 })) g.setAttribute(k, n1(v)); };
  function thread(side, from, to, { wide = 8, lean = 0, turn = .6, rest = false } = {}) {
    const far = to.x - from.x, fall = to.y - from.y; span(side, from.x, to.x);
    [...$(`[data-side="${side}"]`, svg).children].forEach((path, i) => {
      const f = i / (N - 1) - .5, wave = Math.sin(i * 1.7 + (side === "b" ? 2 : 0)) * wide * .4, mid = from.y + fall / 2 + lean - f * wide * 1.6 + wave;
      path.style.display = rest && i % 2 ? "none" : "";
      path.setAttribute("d", `M${n1(from.x)} ${n1(from.y + f * 1.6)}C${n1(from.x + far * .22)} ${n1(from.y + f * wide * 2.6 + wave)} ${n1(from.x + far * (turn - .18))} ${n1(rest ? from.y + f * wide * 2 : mid)} ${n1(from.x + far * turn)} ${n1(rest ? from.y + fall * .5 + wave : mid)}S${n1(to.x - far * .2)} ${n1(to.y + f * 2)} ${n1(to.x)} ${n1(to.y + f * 1.2)}`);
    });
  }
  const it = { a: 0, b: 0, c: 0 }, want = { a: 0, b: 0, c: 0 }; let frame = 0, until = 0, reach = { x: 0, y: 0 }, goal = { x: 0, y: 0 };
  function paint() {
    const at = link(), scr = box($(".mt-scroll")); svg.style.clipPath = s.open ? "" : `inset(${scr.y}px 0 0 0)`; const narrow = root.clientWidth < 760;
    for (const k of ["a", "b", "c"]) show(k, narrow && !s.open ? 0 : it[k]);
    if (s.reading >= 0) { // 从第一件的末尾出发，沿内容栏右侧下行，读到哪件就停在哪件
      const first = rowOf(READ[s.page][0][0]), o = end(nameIn(first)), lane = box($(".mt-line")).r - 210; span("c", o.x, o.x, o.y - 20, reach.y + .1);
      [...$('[data-side="c"]', svg).children].forEach((path, i) => { const f = i / (N - 1) - .5, sway = Math.sin(i * 1.9 + reach.y * .012) * 13, x = lane + f * 34 + sway, y = Math.max(reach.y, o.y + 1), run = y - o.y;
        path.setAttribute("d", run < 6 ? `M${n1(o.x + 14)} ${n1(o.y + f * 2)}H${n1(o.x + 60)}` : `M${n1(o.x + 14)} ${n1(o.y + f * 2)}C${n1(lane - 50)} ${n1(o.y + f * 5)} ${n1(x)} ${n1(o.y + Math.min(30, run * .3))} ${n1(x)} ${n1(o.y + run * .5)}S${n1(x - 6)} ${n1(y + f * 2)} ${n1(reach.x + 14)} ${n1(y + f * 2)}`); });
      return;
    }
    if (!at) return;
    if (!s.open) { const words = $(".mt-link"); if (!words) return; const w = box(words), to = { x: w.x - 12, y: w.y + w.h / 2 };
      for (const k of ["a", "b"]) { const r = rowOf(at[k].id), own = $(".mt-link", r), t = own ? $(".mt-ref-line", r) : null, last = $(".mt-row .mt-of", r) ?? nameIn(r), o = t ? { x: box(t).r + 12, y: box(t).y + box(t).h / 2 } : (e => ({ x: Math.min(e.x + 16, to.x - 60), y: e.y }))(end(last)); thread(k, o, to, { wide: 5, turn: k === "a" ? .66 : .5, rest: true }); }
      return; }
    const marks = { a: $('.sg-says[data-k="a"] .sg-mark', scene), b: $('.sg-says[data-k="b"] .sg-mark', scene) }, word = k => $(`.mt-scene-name[data-k="${k}"] .mt-scene-word`, scene); if (!marks.a || !word("a")) return;
    const from = k => { const e = end(word(k)); return narrow ? { x: box(word(k)).x - 8, y: e.y } : box(word(k)).h > 56 ? { x: box(word(k)).r + 4, y: box(word(k)).y + box(word(k)).h / 2 } : { x: e.x + 14, y: e.y }; }, to = k => { const m = box(marks[k]); return { x: m.x - 14, y: m.y + m.h / 2 }; };
    if (narrow) { // 窄屏：线走左边留白，从名字连到它写着的那几个字
      show("c", 0); for (const k of ["a", "b"]) { const w = word(k), m = scene.hasAttribute("data-settled") ? $(".sg-done strong", scene) : marks[k], o = { x: box(w).x - 8, y: box(w).y + 19 }, p = { x: box(m).x - 8, y: box(m).y + 15 }; span(k, o.x, o.x, o.y, p.y + .1);
        [...$(`[data-side="${k}"]`, svg).children].forEach((path, i) => { const f = i / (N - 1) - .5, out = 14 + f * 12 + Math.sin(i * 1.7) * 2; path.style.display = ""; path.setAttribute("d", `M${n1(o.x)} ${n1(o.y + f * 2)}C${n1(o.x - out)} ${n1(o.y + 4)} ${n1(o.x - out)} ${n1(p.y - 4)} ${n1(p.x)} ${n1(p.y + f * 2)}`); }); } return; }
    if (scene.hasAttribute("data-settled")) { const d = box($(".sg-done strong", scene)), p = { x: d.x - 14, y: d.y + d.h / 2 }; thread("a", from("a"), p, { wide: 15, turn: .52 }); thread("b", from("b"), p, { wide: 15, turn: .52 }); show("c", 0); return; }
    if (at.kind === "order") { thread("a", from("a"), to("a"), { wide: 13, turn: .52 }); thread("c", from("a"), to("b"), { wide: 15, turn: .5 }); thread("b", from("b"), to("b"), { wide: 9, turn: .52 }); return; }
    const gap = from("b").y - from("a").y; thread("a", from("a"), to("a"), { wide: 13, lean: gap * .33, turn: .5 }); thread("b", from("b"), to("b"), { wide: 13, lean: -gap * .33, turn: .5 });
  }
  const weigh = () => { const at = link(), aim = root.hasAttribute("data-aim") ? 1.5 : 1; want.a = want.b = want.c = 0;
    if (s.reading >= 0) want.c = .6; else if (!at) return; else if (!s.open) { want.a = want.b = .42 * aim; } else if (scene.hasAttribute("data-settled")) want.a = want.b = .8; else if (at.kind === "order") { want.a = .3; want.c = .95; want.b = s.on === "b" ? .6 : .22; } else { want.a = s.on === "a" ? .95 : .3; want.b = s.on === "b" ? .95 : .3; } };
  function step() { const pull = still.matches ? 1 : .14; let busy = false; for (const k of ["a", "b", "c"]) { it[k] += (want[k] - it[k]) * pull; if (Math.abs(want[k] - it[k]) > .005) busy = true; else it[k] = want[k]; }
    for (const k of ["x", "y"]) { const d = goal[k] - reach[k]; reach[k] += d * (still.matches ? 1 : .09); if (Math.abs(d) > .5) busy = true; }
    paint(); frame = busy || performance.now() < until ? requestAnimationFrame(step) : 0; }
  const draw = (ms = 900) => { weigh(); until = performance.now() + ms; if (document.hidden) { Object.assign(it, want); Object.assign(reach, goal); paint(); } else frame ||= requestAnimationFrame(step); };

  /* ── 页面 ── */
  const FEET = { idle: n => `<button type="button" data-do="check">检查事项关联</button><span>助理将阅读 ${n} 件事项的资料</span>`, found: n => `<span>今天 10:24 检查了 ${n} 件事项，发现 1 条关联</span><button type="button" data-do="check">重新检查</button>`,
    none: n => `<span data-new>今天 10:24 检查了 ${n} 件事项，没有发现新的关联</span><button type="button" data-do="checknone">重新检查</button>`, handled: n => `<span>今天 10:24 检查了 ${n} 件事项</span><button type="button" data-do="check">重新检查</button>`,
    part: () => `<span data-new>今天 10:24 检查了 3 件事项，「制作引路牌」的资料未能读取</span><button type="button" data-do="check">重新检查</button>` };
  const foot = () => { const list = READ[s.page], el = $(".sg-foot"); el.innerHTML = s.reading >= 0 ? `<span role="status">助理正在阅读第 ${s.reading + 1} 件，共 ${list.length} 件：<b>${list[s.reading][1]}</b></span><button type="button" data-do="halt">停止</button>` : FEET[s.foot](list.length); };
  function face() {
    $(".mt-face").innerHTML = `<div class="mt-line">${PAGES[s.page]().join("")}</div><div class="sg-foot"></div>`; foot(); const at = link(); if (!at) return;
    const later = $(":scope>div", rowOf(at.b.id)); later.insertAdjacentHTML("beforeend", `<button type="button" class="mt-link" data-do="open" aria-expanded="false" aria-label="助理提出：${at.words}">${icon("sparkles")}<span>${at.words}</span></button>`);
    for (const k of ["a", "b"]) rowOf(at[k].id).dataset.mtPair = k === "a" ? "first" : "later";
  }
  /* ── 点开 ── */
  const letters = name => [...name].map((c, i) => `<i class="mt-scene-letter" style="--i:${i}">${c}</i>`).join("");
  function fill() {
    const at = link(), name = k => `<button class="mt-scene-name" type="button" data-k="${k}" style="--n:${at[k].name.length}" tabindex="${s.on === k ? 0 : -1}" aria-pressed="${s.on === k}" aria-label="${at[k].name} · ${at[k].src}：${at[k].mark}"><span class="mt-scene-word"><span class="mt-scene-letters">${letters(at[k].name)}</span></span><small>${at[k].src}</small></button>`;
    const says = (k, i) => `<div class="sg-says" data-k="${k}" style="--at:${i}"><strong class="sg-mark">${at[k].mark}</strong><p class="sg-quote">${at[k].quote}</p></div>`;
    scene.innerHTML = name("a") + name("b") + `<div class="sg-side"><p class="sg-by">${at.by}</p>${says("a", 0)}${says("b", 1)}<div class="sg-end"><p></p><div class="mt-scene-acts"></div></div><div class="sg-done" role="status"></div></div>`
      + `<button type="button" class="mw-btn mw-btn--ghost mw-btn--sm mw-btn--icon-only" data-mt-scene="close" data-do="close" aria-label="关闭">${icon("x")}</button>`;
    scene.setAttribute("aria-label", at.by); look(s.on, true);
  }
  function look(k, force = false) {
    if (!force && s.on === k) return; s.on = k; const at = link(), other = at[k === "a" ? "b" : "a"];
    $$(".mt-scene-name", scene).forEach(n => { const on = n.dataset.k === k; n.setAttribute("aria-pressed", on); n.tabIndex = on ? 0 : -1; }); $$(".sg-says", scene).forEach(n => n.toggleAttribute("data-on", n.dataset.k === k));
    $(".sg-end>p", scene).textContent = at.kind === "order" ? `选择后，「${other.name}」移到「稍后处理」；「${at[k].name}」标为完成时，提醒你处理它。` : at.note;
    $(".mt-scene-acts", scene).innerHTML = (at.kind === "order" ? btn(`先完成「${at[k].name}」`, "first", "primary") : btn(at[k].open, "", "primary")) + choice(...at.other); draw(500);
  }
  function layout() {
    root.toggleAttribute("data-mt-room", root.clientWidth >= 1000); const W = root.clientWidth, narrow = W < 760, line = box($(".mt-line")), hd = box($(".mt-head")), x = line.x + (narrow ? 34 : 38), right = line.r, room = right - x, H = root.clientHeight; scene.toggleAttribute("data-wide", !narrow); scene.toggleAttribute("data-narrow", narrow);
    for (const [k, v] of Object.entries({ "--mt-scene-x": x, "--mt-scene-end": W - right, "--mt-scene-names": narrow ? room : Math.round(room * .42), "--mt-scene-side": narrow ? room : Math.round(room * .47), "--mt-scene-head": hd.y + 30 + (hd.h - 38) / 2, "--mt-scene-top": hd.b })) root.style.setProperty(k, v + "px");
    const side = $(".sg-side", scene), by = $(".sg-by", scene), say = $$(".sg-says", scene), name = $$(".mt-scene-name", scene), last = $(".sg-end", scene), done = $(".sg-done", scene), h = say.map(n => n.offsetHeight), nh = name.map(n => n.offsetHeight);
    if (narrow) { let y = hd.b + 26; side.style.top = "0px"; by.style.cssText = `position:absolute;top:${y}px`; y += by.offsetHeight + 18; [0, 1].forEach(i => { name[i].style.top = y + "px"; y += nh[i] + 10; say[i].style.top = y + "px"; y += h[i] + 26; }); last.style.top = y + "px"; done.style.top = hd.b + 60 + "px"; scene.style.setProperty("--mt-scene-foot", y + last.offsetHeight + 24 + "px"); return; }
    by.style.cssText = ""; const gap = 30, tall = by.offsetHeight + 20 + h[0] + gap + h[1] + 24 + last.offsetHeight, top = Math.max(hd.b + 16, hd.b + (H - 116 - hd.b - tall) * .42); side.style.top = top + "px";
    const y0 = by.offsetHeight + 20, y1 = y0 + h[0] + gap; say[0].style.top = y0 + "px"; say[1].style.top = y1 + "px"; last.style.top = y1 + h[1] + 24 + "px"; done.style.top = (y0 + y1) / 2 + 6 + "px";
    // 名字和对面的大字对齐到同一条中线
    name.forEach((n, i) => { n.style.top = top + [y0, y1][i] + 15.4 - 18.9 + "px"; }); scene.style.setProperty("--mt-scene-foot", top + y1 + h[1] + 24 + last.offsetHeight + 24 + "px");
  }
  let leaving = 0, stays = 0;
  function open(quick = false) {
    const at = link(); if (!at || s.open) return; clearTimeout(leaving); const were = Object.fromEntries(["a", "b"].map(k => { const t = nameIn(rowOf(at[k].id)); return [k, { ...box(t), size: parseFloat(getComputedStyle(t).fontSize) }]; }));
    s.open = true; s.on = "a"; scene.hidden = false; scene.removeAttribute("data-leave"); scene.removeAttribute("data-settled"); fill(); layout(); root.toggleAttribute("data-linked-open", true); $$(".mt-face .mt-stop").forEach(r => { r.style.opacity = 0; }); draw(1400);
    if (!quick && !still.matches) { scene.toggleAttribute("data-enter", true); setTimeout(() => scene.removeAttribute("data-enter"), 1500);
      for (const k of ["a", "b"]) { const w = $(`.mt-scene-name[data-k="${k}"] .mt-scene-word`, scene), r = box(w), p = were[k]; w.animate([{ transform: `translate(${p.x - r.x}px,${p.y - r.y}px) scale(${p.size / 28})`, opacity: .5 }, { transform: "none", opacity: 1 }], { duration: 760, easing: QUINT, fill: "backwards" }); } }
    $('.mt-scene-name[data-k="a"]', scene).focus({ preventScroll: true });
  }
  function close(focus = true) { if (!s.open) return; s.open = false; scene.toggleAttribute("data-leave", true); root.toggleAttribute("data-linked-open", false); $$(".mt-face .mt-stop").forEach(r => { r.style.opacity = ""; }); draw(900); leaving = setTimeout(() => { scene.hidden = true; scene.innerHTML = ""; if (focus) ($(".mt-link") ?? $(".sg-foot button"))?.focus({ preventScroll: true }); }, still.matches ? 0 : 320); }
  function settle(how) {
    const at = link(), [title, words] = how === "first" ? [`先完成「${at[s.on].name}」`, `它标为完成时，提醒你处理「${at[s.on === "a" ? "b" : "a"].name}」。`] : at.passed ?? at.done; $(".sg-done", scene).innerHTML = `<strong>${title}</strong><p>${words}</p><div class="mt-scene-acts">${choice("撤销", "unsettle")}</div>`; scene.toggleAttribute("data-settled", true); $(".sg-done button", scene).focus({ preventScroll: true }); draw(1200);
    clearTimeout(stays); stays = setTimeout(() => { if (!scene.hasAttribute("data-settled")) return; s.link = ""; s.foot = "handled"; face(); if (how === "first") { const later = rowOf(at[s.on === "a" ? "b" : "a"].id); later && $(".mt-row", later).insertAdjacentHTML("beforeend", `<small>等待「${at[s.on].name}」完成</small>`); } close(); }, still.matches ? 2200 : 2800);
  }
  /* ── 检查：一件一件读，线跟着走；读完只留下有关联的两件 ── */
  let ticks = 0;
  function check(find) {
    clearTimeout(ticks); close(false); s.link = ""; s.reading = 0; face(); root.toggleAttribute("data-reading", true); const list = READ[s.page], o = end(nameIn(rowOf(list[0][0]))); reach = { ...o }; const go = i => {
      if (i >= list.length) { s.reading = -1; root.toggleAttribute("data-reading", false); s.link = find ? (s.page === "personal" ? "across" : "differ") : ""; s.foot = find ? "found" : "none"; face(); it.a = it.b = 0; draw(1200); const w = $(".mt-link"); w && !still.matches && w.animate([{ opacity: 0, transform: "translateX(-10px)" }, {}], { duration: 700, delay: 360, easing: QUINT, fill: "backwards" }); return; }
      s.reading = i; foot(); $$(".mt-face .mt-stop").forEach(r => r.toggleAttribute("data-read-now", r.dataset.id === list[i][0])); goal = end(nameIn(rowOf(list[i][0]))); draw(1300); ticks = setTimeout(() => go(i + 1), 1350); }; go(0);
  }
  const halt = () => { clearTimeout(ticks); s.reading = -1; root.toggleAttribute("data-reading", false); s.link = ""; s.foot = "idle"; face(); draw(); };

  /* ── 圆钮和对话里的同一条，小一号 ── */
  const mini = (at, w = 84) => { const H = 100, y = [10, 66]; const group = (i, order) => { const lean = order ? 0 : (i ? -14 : 14), to = order === "c" ? y[1] : y[i]; return Array.from({ length: 7 }, (_, n) => { const f = n / 6 - .5, wave = Math.sin(n * 1.7 + i * 2) * 3, mid = (y[i] + to) / 2 + lean - f * 11 + wave; return `<path stroke="currentColor" stroke-width="${n % 3 === 1 ? .9 : .55}" opacity="${((order ? (order === "c" ? .75 : .22) : .7) * (.5 + .5 * Math.cos(n * 1.1) ** 2)).toFixed(2)}" d="M8 ${n1(y[i] + f * 1.4)}C${w * .28} ${n1(y[i] + f * 14 + wave)} ${w * .36} ${n1(mid)} ${w * .5} ${n1(mid)}S${w * .74} ${n1(to + f * 2)} ${w - 10} ${n1(to + f)}"/>`; }).join(""); };
    const lines = at.kind === "order" ? group(0, "a") + group(0, "c") + group(1, "b") : group(0) + group(1);
    return `<div class="sg-mini"><svg viewBox="0 0 ${w} ${H}" preserveAspectRatio="none" aria-hidden="true">${lines}</svg>${["a", "b"].map((k, i) => `<span style="grid-row:${i + 1}">${at[k].name}</span><div style="grid-row:${i + 1}"><b>${at[k].mark}</b><button type="button" class="sg-src" title="${at[k].src}">${at[k].src}</button></div>`).join("")}</div>`; };
  const pop = document.querySelector("[data-work-pop]"), state = document.querySelector("[data-work-state]");
  function ring() {
    if (!pop) return; pop.hidden = s.ring === "off"; state?.setAttribute("aria-expanded", String(s.ring !== "off")); if (s.ring === "off") return;
    const at = LINKS.differ, body = s.ringState ? `<p class="sg-over">已核对。这两处内容不变，就不再提示。<button type="button" data-ring="back">撤销</button></p>` : `${mini(at)}<div class="work-stack-foot"><button type="button" class="work-stack-open" data-ring="page">在事项页查看${icon("chevron-right")}</button><button type="button" class="work-stack-open" data-ring="checked">标为已核对</button></div>`;
    let box_ = pop.querySelector("[data-sg]"); if (!box_) { box_ = document.createElement("section"); box_.className = "work-pop-group"; box_.dataset.sg = ""; pop.querySelector("[data-work-stack]").after(box_); }
    pop.querySelectorAll(".work-stack-card[data-open]").forEach(card => { card.removeAttribute("data-open"); card.querySelector(".work-stack-body")?.remove(); card.querySelector(".work-stack-head").setAttribute("aria-expanded", "false"); });
    const opened = s.ring === "open"; box_.innerHTML = `<h3>事项关联</h3><article class="work-stack-card"${opened ? " data-open" : ""} aria-label="${at.words}"><button type="button" class="work-stack-head" data-ring="fold" aria-expanded="${opened}"><span class="work-event-mark" aria-hidden="true">${icon("sparkles")}</span><strong>${at.words}</strong><small>助理提出</small></button>${opened ? `<div class="work-stack-body">${body}</div>` : ""}</article>`;
  }
  pop?.addEventListener("click", e => { const what = e.target.closest("[data-ring]")?.dataset.ring; e.stopPropagation(); if (!what) return; if (what === "fold") s.ring = s.ring === "open" ? "list" : "open"; if (what === "checked") s.ringState = "done"; if (what === "back") s.ringState = ""; if (what === "page") { s.ring = "off"; ring(); return open(); } ring(); }, true);
  state?.addEventListener("click", e => { e.preventDefault(); e.stopPropagation(); s.ring = s.ring === "off" ? "open" : "off"; ring(); }, true);

  /* ── 对话（单独一份底子）── */
  const thread_ = document.querySelector("[data-assistant-thread]"), TALK = {
    talk: { title: "加上两个场次", user: "报名页加上周六 14:00 和 16:30 两个场次。", reply: "两个场次已加到报名页。更新时发现，报名页和入场指引写的开放时间不一致：", at: () => LINKS.differ, acts: () => btn("打开「周六入场指引」", "") + btn("打开「报名页」", "") + choice("标为已核对", "talkdone"), over: "已核对。这两处内容不变，就不再提示。" },
    before: { title: "补充排队须知", user: "在入场指引第 3 段加上排队须知。", reply: "「周六入场指引」正由另一段对话修改，还没有完成。现在修改，两边的改动可能互相覆盖：",
      at: () => ({ kind: "order", a: { name: "更新入场指引", mark: "正在修改", src: "对话「把入口改到东门」 · 今天 10:02" }, b: { name: "补充排队须知", mark: "准备修改", src: "当前对话" } }), acts: () => btn("先完成「更新入场指引」", "talkdone", "primary") + choice("现在修改", "talknow"), over: "已设为先完成「更新入场指引」。它标为完成时，提醒你继续当前对话。", now: "好的，现在修改第 3 段。" } };
  /** 底子是一段在等回答的对话，这里把它的状态换成样稿要说的 */
  function tidy(t, name, done) {
    const state = name === "before" && !done ? "等你决定" : "已完成"; for (const node of [...document.querySelectorAll("[data-assistant-panel] *,[data-assistant-side] *,.work-bar *,[data-work-bar] *")]) if (!node.children.length) { const w = node.textContent.trim(); if (/^(等待回答|待你处理|已完成|等你决定)$/.test(w) && !node.closest("[data-work-pop]")) node.textContent = state; if (w === "停止") { node.textContent = "发送"; const b = node.closest("button"); if (b) { b.style.color = "var(--muted)"; b.style.borderColor = "transparent"; } } if (/^回答问题/.test(w)) (node.closest("button") ?? node).parentElement.style.display = "none";
      if (name === "talk" && node.closest("[data-assistant-side]")) { if (w === "周六入场指引") node.textContent = "报名页"; if (w === "更新入场指引") node.textContent = "报名页加场次"; } }
  }
  function talk(name, done = "") {
    const t = TALK[name], panel = document.querySelector("[data-assistant-panel]"); if (!thread_ || !t) return; panel.hidden = false; tidy(t, name, done); for (const el of panel.querySelectorAll("*")) if (!el.children.length && el.textContent.trim() === "把入口改到东门" && !thread_.contains(el)) el.textContent = t.title;
    thread_.innerHTML = `<section class="assistant-round"><div class="assistant-msg assistant-msg--user">${t.user}</div><div class="assistant-msg assistant-msg--assistant sg-reply"><p>${t.reply}</p><div class="sg-talk">${mini(t.at())}${done ? `<p class="sg-over" style="margin-top:14px" role="status">${done === "now" ? t.now : t.over}${done === "now" ? "" : `<button type="button" data-do="talkback">撤销</button>`}</p>` : `<div class="mt-scene-acts">${t.acts()}</div>`}</div></div></section>`; TALK.on = name;
  }

  const act = (what, el) => ({ open: () => open(), close: () => close(), checked: () => settle("checked"), unsettle: () => { clearTimeout(stays); scene.removeAttribute("data-settled"); $(".mt-scene-acts button", scene).focus({ preventScroll: true }); draw(900); }, first: () => settle("first"), check: () => check(true), checknone: () => check(false), halt, talkdone: () => talk(TALK.on, "done"), talknow: () => talk(TALK.on, "now"), talkback: () => talk(TALK.on) })[what]?.();
  document.addEventListener("click", e => { const el = e.target.closest("[data-do]"), name = e.target.closest(".mt-scene-name"); if (name) return look(name.dataset.k); if (el) { e.preventDefault(); e.stopPropagation(); return act(el.dataset.do, el); } if (s.open && e.target === scene) close(); }, true);
  let dwell = 0; root?.addEventListener("pointerover", e => { const name = e.target.closest(".mt-scene-name,.sg-says"); clearTimeout(dwell); if (name && s.open && e.pointerType === "mouse") dwell = setTimeout(() => look(name.dataset.k), 90); root.toggleAttribute("data-aim", Boolean(e.target.closest(".mt-link"))); if (!s.open) draw(400); });
  root?.addEventListener("focusin", e => { const name = e.target.closest(".mt-scene-name"); if (name && s.open) look(name.dataset.k); });
  addEventListener("keydown", e => { if (!s.open) return; if (e.key === "Escape") { e.preventDefault(); return close(); } const name = e.target.closest?.(".mt-scene-name"); if (!name) return; if (/^Arrow(Up|Down)$/.test(e.key)) { e.preventDefault(); $(`.mt-scene-name[data-k="${name.dataset.k === "a" ? "b" : "a"}"]`, scene).focus({ preventScroll: true }); } if (e.key === "Enter") { e.preventDefault(); $(".mt-scene-acts button", scene).focus({ preventScroll: true }); } }, true);
  const refit = () => { if (!root?.clientWidth) return; root.toggleAttribute("data-mt-room", root.clientWidth >= 1000); if (s.open) layout(); draw(300); }; if (root) { new ResizeObserver(refit).observe(root); $(".mt-scroll")?.addEventListener("scroll", () => draw(100)); document.fonts?.ready.then(refit); }

  const SCENES = { rest: {}, open: { go: open }, order: { link: "order", go: open }, idle: { link: "", foot: "idle" }, check: { link: "", foot: "idle", go: () => { ticks = setTimeout(() => check(true), 1800); } }, none: { link: "", foot: "none" }, part: { link: "", foot: "part" }, ring: { ring: "open" }, across: { page: "personal", link: "across" }, acrossopen: { page: "personal", link: "across", go: open } };
  function play(name) {
    if (thread_ && TALK[name]) return talk(name); if (!root) return; clearTimeout(ticks); clearTimeout(leaving); clearTimeout(stays); root.removeAttribute("data-reading"); root.removeAttribute("data-linked-open"); scene.hidden = true; scene.innerHTML = "";
    const { go, ...rest } = SCENES[name] ?? {}; Object.assign(s, { page: "project", link: "differ", open: false, on: "a", foot: "found", reading: -1, ring: "off", ringState: "" }, rest); Object.assign(it, { a: 0, b: 0, c: 0 });
    for (const b of document.querySelectorAll('[data-tab-home] [role=tab] span,[data-tab-home] button span')) if (/项目主页|个人空间/.test(b.textContent)) b.textContent = s.page === "personal" ? "个人空间" : "项目主页";
    face(); ring(); draw(); if (go) setTimeout(() => go(new URLSearchParams(location.search).has("still")), 60);
  }
  const theme = name => { document.documentElement.dataset.resolvedTheme = document.documentElement.dataset.theme = name; };
  addEventListener("message", ({ data }) => { if (data?.scene) play(data.scene); if (data?.theme) theme(data.theme); });
  if (new URLSearchParams(location.search).get("theme") === "dark") theme("dark");
  if (root) $(".mt-head h1 span").textContent = "2026年12月29日";
  play(location.hash.slice(1) || (thread_ && document.documentElement.dataset.sample === "chat" ? "talk" : "rest"));
})();
