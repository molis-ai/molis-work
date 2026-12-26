/* 114-2 创作台两样共用的东西（为什么写在 README「114-2 怎么做」）：
   一、用到工作台现成的哪几样：挑方案时先列，搭的时候一条条接上，试用前要你同意的就在这张单子里，正式以后在工具自己的页上还看得到。
   二、界面默认用工作台的组件；想要自己的样子，说一句、给张图，或者自己画。
   画的每一笔存成 0～1000 的点，重画页面不会丢。全部是模拟数据。 */
(() => {
Object.assign(P, { pen: "M4 20l1-4.500L16.500 4a2 2 0 013 0l.500.500a2 2 0 010 3L8.500 19zM14.500 6l3.500 3.500", hook: "M9 3.500v5M15 3.500v5M6 8.500h12v3a6 6 0 01-12 0zM12 17.500v3" });
document.head.insertAdjacentHTML("beforeend", `<style id="sxu114">
.sxu .uh{display:flex;align-items:baseline;gap:9px;font-size:13px;color:var(--low);margin:0 0 5px}.sxu .uh .r{margin-left:auto;font-variant-numeric:tabular-nums}
.sxu .uh+ul~.uh{margin-top:18px}.sxu ul{list-style:none;margin:0;padding:0}
.sxu li{display:grid;grid-template-columns:18px minmax(0,1fr) auto;gap:0 10px;align-items:start;padding:5px 0;font-size:14px;line-height:1.65}
.sxu .m0{height:23px;display:grid;place-items:center}.sxu .m0 svg.i{width:14px;height:14px;stroke-width:2.200;color:var(--ok)}.sxu .m0 .ic svg.i{width:16px;height:16px;stroke-width:1.600;color:var(--low)}.sxu .m0>i{width:4px;height:4px;border-radius:50%;background:var(--edge)}
.sxu li.no{color:var(--low)}.sxu .why{display:block;font-size:13px;color:var(--low);line-height:1.6}.sxu .n0{font-size:12.5px;line-height:23px;color:var(--low);white-space:nowrap}.sxu .n0.you{color:var(--wait);font-weight:570}.sxu .n0 .bt,.sxu .n0 .sw{vertical-align:middle}
.sxu.two ul{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 30px}@container (max-width:640px){.sxu.two ul{grid-template-columns:minmax(0,1fr)}}
.sxul{display:flex;align-items:center;gap:9px;margin:0 -10px;padding:5px 10px;border-radius:10px;font-size:14px;text-align:left;width:fit-content;max-width:calc(100% + 20px)}.sxul:hover{background:var(--mist)}.sxul svg.i{width:14px;height:14px;flex:none}.sxul>svg.i:first-child{color:var(--ok);stroke-width:2.200}.sxul>svg.i:last-child{color:var(--low)}
.sxown{display:flex;align-items:center;gap:10px 14px;flex-wrap:wrap}.sxown>span:first-child{flex:1 1 300px;font-size:14px;line-height:1.65}.sxown b{font-weight:600}
.sxpad{position:relative;border-radius:14px;background:var(--mist);overflow:hidden;touch-action:none;cursor:crosshair}.sxpad svg{display:block;width:100%;height:290px}.phone .sxpad svg{height:240px}.sxpad .hint{position:absolute;inset:0;display:grid;place-items:center;pointer-events:none;color:var(--low);font-size:13.5px;text-align:center;padding:0 24px}
.sxink{fill:none;stroke:var(--ink);stroke-width:2.200;stroke-linecap:round;stroke-linejoin:round;vector-effect:non-scaling-stroke}
.sxsk{display:block;border-radius:10px;background:var(--mist);width:150px;height:84px}.sxsk .sxink{stroke-width:1.400}.mh .sxsk{margin-left:auto}
.sxmark{position:absolute;inset:0;width:100%;height:100%;z-index:6;touch-action:none;cursor:crosshair;border-radius:18px;box-shadow:inset 0 0 0 1.500px var(--accent)}.sxmark .sxink{stroke:var(--accent);stroke-width:2.600}
.sxproto{height:30px;padding:0 13px;border-radius:99px;background:var(--ink);color:var(--paper);font-size:12.5px;font-weight:570;white-space:nowrap}
.sxwl{display:flex;flex-wrap:wrap;gap:13px 13px;padding:13px 0 6px;border-top:1.500px solid var(--edge);margin-top:7px}
.sxwt{position:relative;text-align:left;filter:drop-shadow(0 0 .5px rgb(var(--shade)/.5)) drop-shadow(0 2px 5px rgb(var(--shade)/.12));transition:transform .16s var(--ease)}.sxwt:nth-child(3n+1){transform:rotate(-1.300deg)}.sxwt:nth-child(3n){transform:rotate(1.100deg)}button.sxwt:not(:disabled):hover,.sxwt[aria-expanded=true]{transform:translateY(-3px)}.still .sxwt{transition:none}
.sxwt .in{display:block;width:94px;min-height:88px;padding:11px 10px 15px;background:#fdfdfb;color:#24262b;font-size:11.5px;line-height:1.500;--m:conic-gradient(from -45deg at bottom,#0000,#000 1deg 89deg,#0000 90deg) 50%/9px 100%;-webkit-mask:var(--m);mask:var(--m)}.dark .sxwt .in{background:#e9e9e6}.sxwt .in b{display:block;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.sxwt .in i{display:block;font:600 16px/1.500 var(--face);letter-spacing:-.03em}.sxwt .in small{font-size:11px;color:#74777f}.sxwt .in small.y{color:#1c7a45;font-weight:600}
.sxwt.gap{filter:none}.sxwt.gap .in,.dark .sxwt.gap .in{-webkit-mask:none;mask:none;background:none;color:var(--soft);border:1.500px dashed var(--wait);border-radius:9px;padding:9.500px 8.500px}.sxwt.gap .in small{color:var(--wait);font-weight:570}
.sxwm{display:flex;gap:5px;border-top:1.200px solid var(--edge);padding-top:6px;margin-top:7px}.sxwm i{width:30px;height:32px;background:#fdfdfb;box-shadow:0 0 0 1px var(--rule),0 1px 3px rgb(var(--shade)/.12);border-radius:2px;font:600 8.500px/1 var(--face);color:#24262b;display:grid;place-items:center}.sxwm i.gap{background:none;box-shadow:none;border:1.200px dashed var(--wait)}
</style>`);

/* ==== 一、用到工作台现成的 ====
   一条：{ k, i 图标, n 做什么, by 谁提供, why, s: "" 还没 | run 在接 | ok 接上了 | ask 开始前问你 | lack 缺, act 右边放的东西 } */
const M0 = r => (r.s === "ok" ? `<span data-k="uk-${r.k}" data-in="pop">${I("check")}</span>` : r.s === "lack" ? st("you") : r.i ? `<span class="ic">${I(r.i)}</span>` : "<i></i>");
const LI = r => `<li class="${r.s === "" ? "no" : ""}"><span class="m0">${M0(r)}</span><span>${r.n}${r.by ? `<span class="low sm" style="margin-left:9px">${r.by}</span>` : ""}${r.why ? `<span class="why">${r.why}</span>` : ""}</span>${r.act ? `<span class="n0">${r.act}</span>` : r.s === "run" ? `<span class="n0">${L("在接", "connecting", "接続中")}</span>` : r.s === "ask" ? `<span class="n0 you">${L("开始前问你", "asks you first", "始める前に確認")}</span>` : ""}</li>`;
/* g：[[小标题, 右边的字, 条目]…] */
const USES = (g, two) => `<div class="sxu ${two ? "two" : ""}">${g.filter(([, , l]) => l.length).map(([t, r, l]) => `<div class="uh"><span>${t}</span>${r ? `<span class="r">${r}</span>` : ""}</div><ul>${l.map(LI).join("")}</ul>`).join("")}</div>`;
const HAVE = n => L(`用到工作台现成的 ${n} 样`, `Uses ${n} things the workbench already has`, `ワークベンチの既存機能を ${n} つ使用`);
/* 做好以后收成一行，点开看整张单子 */
const ULINE = (n, body, wait) => { const o = F().sxuo; return `<div><button class="sxul" data-a="sxuo" aria-expanded="${!!o}">${I("check")}<span>${wait ? L(`单子上另外 ${n - wait} 样不用问，已经接好`, `The other ${n - wait} on the list need no answer and are connected`, `リストの残り ${n - wait} つは確認不要で、接続済み`) : L(`用到工作台现成的 ${n} 样，都接上了`, `All ${n} workbench features are connected`, `既存機能 ${n} つ、すべて接続済み`)}</span>${I(o ? "down" : "chev")}</button>${o ? `<div data-k="uo" data-in="rise" style="padding:8px 0 2px">${body()}</div>` : ""}</div>`; };
A.sxuo = () => { F().sxuo = !F().sxuo; SX.paint(); };

/* ==== 二、自己的样子 ==== */
const PATH = l => (l.length < 3 ? "M" + l.map(p => p.join(" ")).join("L") + (l.length === 1 ? "h1" : "") : "M" + l[0].join(" ") + l.slice(1, -1).map((p, i) => `Q${p.join(" ")} ${(p[0] + l[i + 2][0]) / 2} ${(p[1] + l[i + 2][1]) / 2}`).join("") + "L" + l.at(-1).join(" "));
const INKS = ink => (ink || []).map(l => `<path class="sxink" d="${PATH(l)}"/>`).join("");
const SK = (ink, s = "") => `<svg class="sxsk" style="${s}" viewBox="0 0 1000 1000" preserveAspectRatio="none" role="img" aria-label="${L("你画的", "Your drawing", "あなたの絵")}">${INKS(ink)}</svg>`;
/* 画布：什么都不用学，画个大概就行 */
const PAD = (ink, { hint, no, yes }) => `<div class="sxin" data-k="pad" data-in="arrive" role="group" aria-label="${L("自己画", "Draw it", "自分で描く")}"><div class="sxpad"><svg data-ink viewBox="0 0 1000 1000" preserveAspectRatio="none" role="img" aria-label="${L("画布", "Canvas", "キャンバス")}">${INKS(ink)}</svg>${ink?.length ? "" : `<div class="hint">${hint}</div>`}</div>
  <div class="fx wrap" style="margin-top:12px">${bt(L("给它看", "Show it", "見せる"), yes, "", "p", ink?.length ? "" : "disabled")}${bt(L("撤一笔", "Undo stroke", "1 画戻す"), "sxinku", "", "q", ink?.length ? "" : "disabled")}${bt(L("不画了", "Never mind", "やめる"), no, "", "q")}<span class="sp"></span>${ink?.length ? "" : `<button class="sxproto" data-a="sxinkd">${L("原型：替我画一张", "Prototype: draw one for me", "原型：代わりに描く")}</button>`}</div></div>`;
/* 手画的方框：四条边各自歪一点 */
const J = (n, k) => Math.sin(n * 12.9898 + k * 78.233) * 6, BOX = (x, y, w, h, n) => [[x + J(n, 1), y + J(n, 2)], [x + w / 2, y + J(n, 3)], [x + w + J(n, 4), y + J(n, 5)], [x + w + J(n, 6), y + h / 2], [x + w + J(n, 7), y + h + J(n, 8)], [x + w / 2, y + h + J(n, 9)], [x + J(n, 10), y + h + J(n, 11)], [x + J(n, 12), y + h / 2], [x + J(n, 1), y - 6]].flatMap((p, i, l) => (i ? [[(l[i - 1][0] + p[0] * 5) / 6, (l[i - 1][1] + p[1] * 5) / 6], p] : [p]));
const RAIL = (y, n) => Array.from({ length: 9 }, (_, i) => [60 + i * 108, y + J(n, i) * .9]);
const DEMO = {
  wall: () => [[[70, 110], [95, 70], [120, 110], [145, 65], [170, 112], [200, 75], [232, 108]], RAIL(210, 3), ...[0, 1, 2, 3, 4].map(i => BOX(85 + i * 142, 235, 100, 235, i + 1)), [[690, 455], [720, 350], [742, 250]], RAIL(590, 5), ...[0, 1, 2].map(i => BOX(85 + i * 142, 615, 100, 235, i + 9)), [[404, 835], [432, 730], [456, 632]]],
  mark: () => [[[50, 512], [300, 492], [620, 488], [930, 500], [965, 526], [920, 552], [560, 562], [220, 558], [40, 540], [52, 508]], [[962, 545], [985, 620], [966, 700]], [[940, 672], [965, 706], [988, 676]]],
  page: () => [BOX(60, 80, 520, 800, 2), ...[0, 1, 2, 3].map(i => BOX(100, 130 + i * 180, 440, 120, i + 4)), BOX(630, 80, 310, 380, 9), [[660, 180], [760, 172], [900, 184]], [[660, 260], [780, 254], [860, 262]], BOX(630, 520, 310, 360, 12), [[660, 830], [720, 700], [790, 760], [900, 590]]]
};
const INK = () => (SX.d().ink ||= []);
A.sxinku = () => { INK().pop(); draw(); };
A.sxinkd = () => { const l = DEMO[SX.d().inkd || "wall"]().map(s => s.map(p => p.map(Math.round))); if (still()) { SX.d().ink = l; return draw(); } const go = i => { INK().push(l[i]); draw(); if (i + 1 < l.length) SX.later(90, () => go(i + 1)); }; go(0); };
document.addEventListener("pointerdown", e => {
  const s = e.target.closest?.("[data-ink]"); if (!s || e.button) return; e.preventDefault(); const b = s.getBoundingClientRect(), at = v => [Math.round((v.clientX - b.left) / b.width * 1000), Math.round((v.clientY - b.top) / b.height * 1000)], l = [at(e)], p = document.createElementNS("http://www.w3.org/2000/svg", "path"); p.setAttribute("class", "sxink"); s.append(p); s.parentElement.querySelector(".hint")?.remove();
  const mv = v => { (v.getCoalescedEvents?.() || [v]).forEach(c => l.push(at(c))); p.setAttribute("d", PATH(l)); };
  const up = () => { document.removeEventListener("pointermove", mv); document.removeEventListener("pointerup", up); document.removeEventListener("pointercancel", up); INK().push(l); draw(); };
  mv(e); document.addEventListener("pointermove", mv); document.addEventListener("pointerup", up); document.addEventListener("pointercancel", up);
});
Object.assign(SX, { uses: USES, have: HAVE, uline: ULINE, sk: SK, pad: PAD, inks: INKS, demo: DEMO });
})();
