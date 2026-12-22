/* 111-3a 空间、发布与引用。一份状态走完整条路：放进待发布、发布、换版、另存、撤回都真的改这份状态，两边一起变。
   个人空间的目录和页头只管挑：点「＋」放进待发布。挑了东西，输入框那一行才多出一个圆圈，点开的窗口里选项目、发布、看结果
   （用户 2026-12-17 定）。发过的和撤回从原件页头点开。项目里的引用是目录里单独一组，正文只读，换版和另存在正文那一页。
   内容、时间和断线是模拟的。规则照 111-1 的引擎写：点发布时才固定版本，内容没变就还是那一版；撤回是对整版的，
   所有项目一起失效，不能恢复，只能再发新版；换不换新版由项目自己定。 */

(() => {
const PLUGN = p => PK()[p][1];
const ORIG = () => ({
  "doc:notes": { i: "doc", p: "Pages", t: L("观影笔记", "Screening notes", "鑑賞ノート") },
  "doc:films": { i: "doc", p: "Pages", t: L("片单 2027", "Films for 2027", "2027 年の上映作品") },
  "doc:sound": { i: "doc", p: "Pages", t: L("户外放映清单", "Outdoor checklist", "野外上映の準備リスト") },
  "tb:shift": { i: "table", p: "Dataset", t: L("志愿者排班", "Volunteer shifts", "ボランティアの当番表") }
});
/* 每一版的正文，最后一份是现在写到的样子 */
const TEXT = {
  "doc:notes": () => [[L("河边放片子，声音比画面更容易出问题。上回风大，后排几乎听不清对白，这次把音箱往前挪两米。", "By the river, sound goes wrong before the picture does. Last time the back rows could barely hear, so the speakers move two metres forward.", "川辺の上映は、映像より音が難しい。前回は風が強く、後ろの席では台詞がほとんど聞こえなかった。今回はスピーカーを 2 メートル前に移す。"), L("开场前留五分钟讲片子的来历，比映后聊更多人愿意听。", "Keep five minutes before the film for where it came from. More people listen then than after.", "上映前の 5 分で作品の背景を話す。上映後より多くの人が聞いてくれる。")]],
  "doc:films": () => [[L("春天放一部讲修船的，夏天放两部有水的，秋天留给老片。", "One about boat repair in spring, two with water in summer, and autumn for the classics.", "春は船の修理の話、夏は水辺の映画を 2 本、秋は昔の名作に。")]],
  "doc:sound": () => {
    const a = L("开场前两小时把电线盘开，确认插座离水边三米以上。", "Uncoil the cables two hours ahead, and keep sockets at least three metres from the water.", "開場の 2 時間前にケーブルを広げ、コンセントが水辺から 3 メートル以上離れていることを確かめる。");
    const b = L("音箱摆在银幕两侧，风大时把音量调高。", "Put the speakers on either side of the screen, and turn them up when it is windy.", "スピーカーはスクリーンの両側に置き、風が強いときは音量を上げる。");
    const b2 = L("音箱摆在银幕两侧，前排离观众两米，中段再补一对。", "Put the speakers on either side of the screen, two metres from the front row, with a second pair halfway back.", "スピーカーはスクリーンの両側に置き、最前列から 2 メートル離し、中ほどにもう 1 組足す。");
    const c = L("收场时最后关路灯，等所有人走到步道上。", "Turn the path lights off last, once everyone has reached the walkway.", "終わったら、全員が遊歩道に出るのを待って最後に街灯を消す。");
    const d = L("备好雨棚，钥匙在管理处。", "Have the canopy ready. The key is at the site office.", "雨よけを用意する。鍵は管理室にある。");
    return [[a, b], [a, b], [a, b, c], [a, b2, c], [a, b2, c, d]];
  },
  "tb:shift": () => {
    const h = [L("时间", "Time", "時間"), L("地点", "Place", "場所"), L("谁", "Who", "担当")], r = [["16:30", L("北门", "North gate", "北門"), L("林夏", "Lin Xia", "林 夏")], ["17:15", L("露台", "Terrace", "テラス"), L("王凯", "Wang Kai", "王 凱")]];
    return [[h, ...r], [h, ...r, ["18:00", L("放映区", "Screen", "上映エリア"), L("周宁", "Zhou Ning", "周 寧")]]];
  }
};
const D8 = () => L("12 月 8 日", "Dec 8", "12 月 8 日"), D14 = () => L("12 月 14 日", "Dec 14", "12 月 14 日"), NOW = () => L("刚刚", "just now", "たった今");

let PB;
/* to：这一版给过哪些项目。ok 到了；wait 没登记完；left 撤回时没断干净 */
const pbNew = (x = {}) => (PB = {
  v: {
    "doc:notes": [], "doc:films": [{ n: 1, at: D8, to: { boat: "ok" } }], "tb:shift": [{ n: 1, at: D14, to: { river: "ok", hill: "ok" } }],
    "doc:sound": [{ n: 2, at: () => L("12 月 2 日", "Dec 2", "12 月 2 日"), to: { boat: "ok" }, gone: D8 }, { n: 3, at: D8, to: { river: "ok", boat: "ok" } }, { n: 4, at: D14, to: { river: "ok" } }]
  },
  use: { river: { "doc:sound": 3, "tb:shift": 1 }, boat: { "doc:sound": 3, "doc:films": 1 }, hill: { "tb:shift": 1 } },
  dirty: { "doc:sound": 1, "tb:shift": 1 }, /* 最近一版之后又改过 */
  /* src 是待发布里的原件，of 是正在看哪一份发过的 */
  src: [], hand: {}, step: "form", of: "", pick: false, making: false, made: {}, jobs: [], ask: 0, fault: "",
  look: {}, diff: false, copies: [], retry: null, noted: [], jot: "todo", off: { diary: 1 }, ...x
});
pbNew();

const PROJ = () => ({
  river: { t: WS()["p:river"].t, ws: "p:river" }, boat: { t: WS()["p:boat"].t, ws: "p:boat" },
  hill: { t: L("山野电影节", "Hillside festival", "山の映画祭"), no: ["Pages"] }, port: { t: L("港口露台", "Harbour terrace", "港のテラス"), no: ["Pages", "Dataset"] }, ...PB.made
});
const V = n => L(`第 ${n} 版`, `Version ${n}`, `第 ${n} 版`), v = n => L(`第 ${n} 版`, `version ${n}`, `第 ${n} 版`);
const vers = o => PB.v[o].slice().reverse(), ver = (o, n) => PB.v[o].find(x => x.n === n), newest = o => vers(o).find(x => !x.gone), used = (p, o) => PB.use[p]?.[o];
/* 现在发出去会是第几版：没改过就还是那一版 */
const nextN = o => { const l = newest(o); return l && !PB.dirty[o] && l === vers(o)[0] ? l.n : (vers(o)[0]?.n || 0) + 1; }, same = o => newest(o)?.n === nextN(o);
const list = a => new Intl.ListFormat({ zh: "zh", en: "en", ja: "ja" }[S.lang], { type: "conjunction" }).format(a);
const needs = (p, src = PB.src) => [...new Set(src.map(o => ORIG()[o].p))].filter(k => PROJ()[p].no?.includes(k));
const here = () => Object.keys(PROJ()).find(k => PROJ()[k].ws === (WS()[S.m].p || S.m)) || "river";
/* 这个项目不用再发：这几份的这一版它都已经有了 */
const has = p => PB.src.length > 0 && PB.src.every(o => same(o) && newest(o).to[p] === "ok");
/* 默认勾上的：选中的每一份它都还在用。自己动过的照自己的，这次不再替人勾回来 */
const picked = p => !has(p) && (PB.hand[p] ?? (PB.src.length > 0 && PB.src.every(o => used(p, o) && !ver(o, used(p, o)).gone)));
const going = () => Object.keys(PROJ()).filter(picked);
const front = () => { const o = cur(); return ORIG()[o] && S.m === "p:me" ? o : null; };
const reach = o => [...new Set(PB.v[o].filter(x => !x.gone).flatMap(x => Object.keys(x.to)))];
const note1 = t => `<p class="low sm pbn">${t}</p>`;

/* ---- 待发布：目录和页头里挑，底部那个圆圈点开，选项目、一起发 ---- */
const unsent = () => Object.keys(PB.v).flatMap(o => PB.v[o].filter(x => !x.gone).flatMap(x => Object.keys(x.to).filter(p => x.to[p] === "wait").map(p => ({ o, n: x.n, p }))));
const dirOpen = () => { const x = $(`.paper[data-p="${firstPane()}"]`); return !!x && (x.classList.contains("nar") && !x.classList.contains("pin") ? !!S.p[firstPane()].peek : S.dirOn); };
/* 打开目录；窄的时候它浮在正文上 */
function dirup() { S.dirOn = true; draw(); const x = $(`.paper[data-p="${firstPane()}"]`); if (x?.classList.contains("nar") && !x.classList.contains("pin")) { S.p[firstPane()].peek = true; draw(); } }
const what = o => { const l = vers(o)[0]; return !l ? L("没发过", "Never sent", "未公開") : l.gone ? L("撤回过", "Withdrawn", "取り消し済み") : PB.dirty[o] ? L(`${v(l.n)}后改过`, `Edited since ${l.n}`, `${v(l.n)}のあと変更`) : L(`同${v(l.n)}`, `Same as ${l.n}`, `${v(l.n)}と同じ`); };
/* 和你、空间、插件同一排的圆圈，只在有东西等着发、正在发、没送完时出现 */
let up = false;
const RING = () => {
  const n = PB.src.length, w = PB.step === "form" ? unsent().length : PB.jobs.filter(j => j.s === "wait").length, run = PB.step === "run", sent = PB.step === "done" && !w, bad = !run && (w || PB.step === "lost"), was = up;
  up = S.m === "p:me" && !!(n || w || PB.step !== "form"); if (!up) return "";
  const t = run ? L("正在发", "Publishing", "公開しています") : sent ? L("发出去了", "Published", "公開しました") : PB.step === "lost" ? L("不知道到了没有", "No answer yet", "結果がわかりません") : [n && PB.step === "form" ? L(`待发布 ${n} 份`, `${n} to publish`, `公開待ち ${n} 件`) : "", w ? L(`${w} 个没送到`, `${w} not delivered`, `${w} 件が未着`) : ""].filter(Boolean).join(L("，", ", ", "、"));
  return `<button class="ring pub ${was ? "" : "in"}" data-a="pop" data-v="at|pub" data-cap="${t}" aria-label="${t}" aria-haspopup="dialog" aria-expanded="${S.pop === "at|pub"}">${run ? st("run") : I(sent ? "check" : "share")}${run || sent ? "" : `<i class="dtn num ${bad ? "w" : ""}">${bad && PB.step === "lost" ? "?" : n && PB.step === "form" ? n : w}</i>`}</button>`;
};
POPS.pub = () => ({ at: ".ring.pub", w: 340, c: "pbx1", h: PB.step === "lost" ? LOST() : PB.step === "run" || PB.step === "done" ? SENT() : FORM() });
/* 重画时停在原来的位置；结果看过、窗口一关就算完：发出去的移走，没送到的留着，只补那一件 */
let popk = null; const pops0 = pops;
pops = () => { const y = S.pop === popk ? $("#pop")?.scrollTop : 0; pops0(); popk = S.pop; if (y && $("#pop")) $("#pop").scrollTop = y; if (PB.step === "done" && S.pop !== "at|pub") { Object.assign(PB, { step: "form", src: [], hand: {}, jobs: [] }); foot(); } };
/* 目录收起时，左上角的按钮上用一个点说引用有了新版 */
const MARK = () => (anyNew() && !dirOpen() ? `<i class="dtn dot"></i>` : "");
/* 目录里的一行：个人空间里能发布的，指到就有「＋」；放进去了留一个勾 */
const ROW = (r, html) => { if (S.m !== "p:me" || !ORIG()[r.v]) return html; const on = PB.src.includes(r.v), t = on ? L("从待发布里拿掉", "Take out of To publish", "公開待ちから外す") : L("放进待发布", "Add to To publish", "公開待ちに入れる"); return `<div class="pbw0 ${on ? "on" : ""}">${html}<button class="pbadd" data-a="pbsrc" data-v="${r.v}" aria-pressed="${on}" aria-label="${t} ${ORIG()[r.v].t}" title="${t}">${I(on ? "check" : "plus")}</button></div>`; };
function FORM() {
  const P = PROJ(), src = PB.src, all = src.length && src.every(same), left = unsent();
  const state = p => {
    if (has(p)) return src.every(o => used(p, o) === newest(o).n) ? L("在用这一版", "Using this version", "この版を使用中") : L("有了，还没换", "Has it, not switched", "届いている・未切替");
    const u = src.filter(o => used(p, o));
    return src.length === 1 ? (u.length ? L(`在用${v(used(p, u[0]))}`, `Using version ${used(p, u[0])}`, `${v(used(p, u[0]))}を使用中`) : "") : u.length === src.length ? L("都在用", "Uses them all", "すべて使用中") : u.length ? L(`${src.length} 份里在用 ${u.length} 份`, `Uses ${u.length} of ${src.length}`, `${src.length} 件中 ${u.length} 件を使用中`) : "";
  };
  /* 这个项目还没打开要用的插件：写在名字下面，勾上就是同意一起打开 */
  const adds = p => { const w = needs(p); return w.length ? `<small>${L(`会一起打开「${w.map(PLUGN).join("」「")}」`, `Also turns on ${list(w.map(PLUGN))}`, `「${w.map(PLUGN).join("」「")}」も追加`)}</small>` : ""; };
  const others = Object.keys(ORIG()).filter(o => !src.includes(o)), row = o => `<div class="pbo"><span class="nm pbt"><button class="el" data-a="open" data-v="${o}">${ORIG()[o].t}</button><span class="low">${what(o)}</span></span>${ib("x", L(`拿掉「${ORIG()[o].t}」`, `Take out ${ORIG()[o].t}`, `「${ORIG()[o].t}」を外す`), "pbsrc", o)}</div>`;
  return `<p class="pbh">${L("待发布", "To publish", "公開待ち")}</p>
    ${left.length ? gh(L("上次没送完", "Left from last time", "前回の残り")) + left.map(j => `<div class="pbr"><span class="nm" style="line-height:1.35"><span class="el">${ORIG()[j.o].t}</span><small>${v(j.n)} → ${P[j.p].t}</small></span>${fix(j.o, j.n, j.p)}</div>`).join("") + (src.length ? gh(L("这次要发的", "This time", "今回公開するもの")) : "") : ""}
    ${src.map(row).join("")}
    ${PB.pick ? `<div class="pbk"><input class="tx soft" id="pbq" placeholder="${L("找一份", "Find one", "探す")}" aria-label="${L("找一份", "Find one", "探す")}"><div>${others.map(o => `<button class="rw" data-a="pbsrc" data-v="${o}">${I(ORIG()[o].i)}<span class="nm el">${ORIG()[o].t}</span></button>`).join("")}</div></div>` : others.length ? `<button class="pbl" data-a="pbpick">${I("search")}${L("找一份加进来", "Find one to add", "探して追加")}</button>` : ""}
    ${src.length ? `${gh(L("一起发给", "Send them all to", "まとめて公開する先"))}<div class="pbps" role="group" aria-label="${L("项目", "Projects", "プロジェクト")}">${Object.keys(P).map(p => {
      const off = has(p), c = picked(p);
      return `<button class="pbp" role="checkbox" aria-checked="${c}" ${off ? 'aria-disabled="true"' : ""} data-a="pbto" data-v="${p}"><i>${c || has(p) ? I("check") : ""}</i><span class="nm pbt"><span class="el">${P[p].t}</span><span class="low">${state(p)}</span>${adds(p)}</span></button>`;
    }).join("")}</div>
    ${PB.making ? `<form class="pbm"><input class="tx" id="pbnew" placeholder="${L("项目名，回车建好", "Project name, Return to create", "プロジェクト名（Enter で作成）")}" aria-label="${L("项目名", "Project name", "プロジェクト名")}"></form>` : `<button class="pbl" data-a="pbmake">${I("plus")}${L("新建项目", "New project", "新規プロジェクト")}</button>`}
    ${note1(all && Object.keys(P).every(has) ? L("内容没变，这些项目都有这一版了。", "Nothing has changed. These projects already have this version.", "変更はありません。どのプロジェクトにもこの版が届いています。") : L("项目里只读。以后发新版，换不换由项目自己定。", "Read-only there. When you publish again, each project decides whether to switch.", "プロジェクトでは読み取り専用です。新しい版に切り替えるかは、各プロジェクトが決めます。"))}
    <div class="pbf go">${GO()}</div>` : ""}`;
}
/* 发布按钮跟在单子后面，单子长了就贴着窗口的底 */
const GO = () => { const go = going(), n = PB.src.length; return bt(go.some(p => needs(p).length) ? L("打开插件并发布", "Turn on and publish", "追加して公開") : n > 1 ? L(`发布 ${n} 份`, `Publish ${n}`, `${n} 件を公開`) : L("发布", "Publish", "公開"), "pbgo", "", "p", go.length ? "" : "disabled"); };
/* 一件一件送。每一件是「哪一份、哪一版、给谁」，失败的只重来这一件，版本还是当时那一版 */
A.pbgo = () => {
  const go = going(), P = PROJ(); PB.jobs = PB.src.flatMap(o => { const n = nextN(o); if (!ver(o, n)) PB.v[o].push({ n, at: NOW, to: {} }); delete PB.dirty[o]; return go.filter(p => ver(o, n).to[p] !== "ok").map(p => ({ o, n, p, s: "run" })); });
  go.forEach(p => { if (P[p].no) { const w = needs(p); (PB.made[p] = { ...P[p], no: P[p].no.filter(k => !w.includes(k)) }); } });
  PB.step = "run"; draw(); const F0 = PB.fault, run = PB; PB.fault = "";
  if (F0 === "lost") return void setTimeout(() => { if (PB !== run) return; PB.jobs.forEach((j, i) => arrive(j, i < PB.jobs.length - 1)); PB.step = "lost"; told(L("断线了，不知道到了没有", "The connection dropped before the answer came", "接続が切れ、結果がわかりません"), L("看看", "See", "見る")); }, 900);
  PB.jobs.forEach((j, i) => setTimeout(() => { if (PB !== run) return; arrive(j, !(F0 === "part" && i === PB.jobs.length - 1)); if (PB.jobs.some(x => x.s === "run")) return draw(); const w = PB.jobs.filter(x => x.s === "wait").length; PB.step = "done"; told(w ? LEFT(w) : L("发出去了", "Published", "公開しました"), w ? L("去补", "Finish", "再送へ") : ""); }, 520 + i * 330));
};
const LEFT = w => L(`还有 ${w} 个没到`, `${w} did not get there`, `${w} 件が届いていません`);
/* 窗口开着就看窗口，关着就在下面说一声 */
const told = (t, go) => { const shut = S.pop !== "at|pub"; draw(); if (shut) go ? toast(t, () => setTimeout(() => { S.pop = "at|pub"; pops(); }), go) : toast(t); };
function arrive(j, ok) { j.s = ok ? "ok" : "wait"; ver(j.o, j.n).to[j.p] = j.s; if (ok) (PB.use[j.p] ||= {})[j.o] ??= j.n; }
A.pbfix = x => { const [o, n, p] = x.split("|"), j = PB.jobs.find(y => y.o === o && y.n === +n && y.p === p) || { o, n: +n, p }, was = PB; j.s = "run"; ver(o, +n).to[p] = "run"; draw(); setTimeout(() => { if (PB !== was) return; arrive(j, true); const end = PB.step === "form" && !PB.src.length && !unsent().length; if (end) S.pop = null; draw(); if (end) toast(L("补上了", "Delivered", "届きました")); }, 700); };
const landed = j => (used(j.p, j.o) === j.n ? L("能看了", "Can read it", "読めます") : L(`有了，还在用${v(used(j.p, j.o))}`, `Has it, still on version ${used(j.p, j.o)}`, `届きました・${v(used(j.p, j.o))}を使用中`));
const fix = (o, n, p) => bt(L("补上", "Finish", "再送"), "pbfix", `${o}|${n}|${p}`, "s");
function SENT() {
  const P = PROJ(), os = [...new Set(PB.jobs.map(j => j.o))], w = PB.jobs.filter(j => j.s === "wait").length, run = PB.jobs.some(j => j.s === "run");
  return `<p class="pbh">${run ? L("正在发", "Publishing", "公開しています") : w ? LEFT(w) : L("发出去了", "Published", "公開しました")}</p>
    ${os.map(o => `<div class="gh">${ORIG()[o].t}　${V(PB.jobs.find(j => j.o === o).n)}</div>${PB.jobs.filter(j => j.o === o).map(j => `<div class="pbr">${st({ ok: "ok", run: "run", wait: "you" }[j.s])}<span class="nm el">${P[j.p].t}</span><span class="low sm">${j.s === "run" ? "" : j.s === "ok" ? landed(j) : fix(j.o, j.n, j.p)}</span></div>`).join("")}`).join("")}
    ${w ? note1(L("补的还是这里写的那一版，你后来改的不会带出去。", "Finishing sends exactly the version named here. Later edits stay with you.", "再送するのはここに書かれた版だけです。その後の変更は含まれません。")) : ""}
    ${run ? "" : `<div class="pbf">${bt(L("好了", "Done", "完了"), "pbdone", "", "s")}</div>`}`;
}
const LOST = () => `<p class="pbh">${L("断线了，不知道到了没有", "The connection dropped before the answer came", "接続が切れ、結果がわかりません")}</p><p class="low pbn" style="margin-top:0">${L("先查一下。只是看，不会多发一份。", "Check first. It only looks, nothing is sent twice.", "まず確認します。見るだけで、二重に公開されません。")}</p><div class="pbf">${bt(L("查一下", "Check", "確認する"), "pbcheck", "", "p")}</div>`;
A.pbcheck = (x, el) => { const was = PB; el.disabled = true; el.innerHTML = st("run") + el.textContent; setTimeout(() => { if (PB === was) { PB.step = "done"; draw(); } }, 800); };
A.pbdone = () => { S.pop = null; draw(); };

/* 发过的：从原件页头点开，看每一版去了哪、谁在用；撤回在版本上 */
function WENT() {
  const P = PROJ(), o = PB.of;
  return vers(o).map(x => {
    const to = Object.keys(x.to), bad = to.filter(p => x.to[p] === "left");
    const head = `<div class="pbv ${x.gone ? "low" : ""}"><b>${V(x.n)}</b><span class="low sm">${x.gone ? L(`${x.gone()}撤回`, `Withdrawn ${x.gone()}`, `${x.gone()}に取り消し`) : x.at()}</span><span class="sp"></span>${x.gone || PB.ask === x.n ? "" : bt(L("撤回", "Withdraw", "取り消す"), "pbask", x.n, "s q")}</div>`;
    if (PB.ask === x.n) return `${head}<div class="box pbq"><div>${L(`撤回后，${list(to.map(p => P[p].t))}马上打不开这一版。已经另存的不受影响。`, `${list(to.map(p => P[p].t))} will lose this version at once. Copies they saved are not affected.`, `${list(to.map(p => P[p].t))}では、この版がすぐに開けなくなります。保存済みのコピーはそのままです。`)}</div><div class="low sm">${L("撤回不能恢复，要给他们看就再发一版。", "This cannot be undone. Publish again to share it.", "取り消しは元に戻せません。必要なら新しい版を公開してください。")}</div><div class="fx wrap">${bt(L("不撤了", "Keep it", "やめる"), "pbask", 0, "s")}${bt(L(`撤回${v(x.n)}`, `Withdraw version ${x.n}`, `${v(x.n)}を取り消す`), "pbback", x.n, "s bad")}</div></div>`;
    if (x.gone) return head + bad.map(p => `<div class="pbr">${st("you")}<span class="nm" style="line-height:1.4">${P[p].t}<small class="bad">${L("可能还读得到", "May still be able to read it", "まだ読める可能性があります")}</small></span>${bt(L("再撤一次", "Try again", "もう一度"), "pbagain", `${x.n}|${p}`, "s")}</div>`).join("");
    return head + to.map(p => `<div class="pbr">${x.to[p] === "ok" ? "" : st(x.to[p] === "run" ? "run" : "you")}<span class="nm el">${P[p].t}</span><span class="low sm">${x.to[p] === "wait" ? fix(o, x.n, p) : x.to[p] === "run" ? "" : used(p, o) === x.n ? L("在用", "In use", "使用中") : used(p, o) < x.n ? L(`还在用${v(used(p, o))}`, `Still on version ${used(p, o)}`, `${v(used(p, o))}を使用中`) : L("换到新版了", "Switched to newer", "新しい版に切替済み")}</span></div>`).join("");
  }).join("");
}
POPS.went = () => ({ at: `[data-a=pbsee][data-v="${PB.of}"]`, w: 330, right: 1, c: "pbx1 went", h: WENT() });
A.pbask = x => { PB.ask = +x; draw(); if (PB.ask) $(".pbq .bt")?.focus(); };
A.pbback = x => { const r = ver(PB.of, +x), half = PB.fault === "half"; PB.fault = ""; r.gone = NOW; PB.ask = 0; if (half) r.to[Object.keys(r.to).at(-1)] = "left"; PB.dirty[PB.of] = 1; draw(); toast(half ? L("还有一个项目没断开", "One project is not cut off yet", "まだ取り消せていないプロジェクトがあります") : L(`${v(+x)}撤回了`, `${V(+x)} withdrawn`, `${v(+x)}を取り消しました`)); };
A.pbagain = x => { const [n, p] = x.split("|"); ver(PB.of, +n).to[p] = "ok"; draw(); toast(L("断开了，那边打不开了", "Cut off. They can no longer open it", "取り消しました。もう開けません")); };
/* 放进去或拿掉。底部的圆圈跟着出现、变数、消失 */
A.pbsrc = (x, el) => {
  if (PB.step !== "form") return toast(L("等这次发完再放", "Wait until this one is done", "今の公開が終わってから入れてください")); const on = PB.src.includes(x); PB.src = on ? PB.src.filter(y => y !== x) : [...PB.src, x]; PB.pick = false;
  if (S.pop === "at|pub" && !PB.src.length && !unsent().length) S.pop = null; draw(); if (!el?.closest("#pop")) $(el?.closest(".hd") ? `.hd [data-a=pbsrc]` : `.pbadd[data-v="${x}"]`)?.focus();
};
A.pbpick = () => { PB.pick = true; draw(); $("#pbq")?.focus(); };
A.pbto = (x, el) => { if (el.getAttribute("aria-disabled")) return; PB.hand[x] = !picked(x); draw(); $(`.pbp[data-v="${x}"]`)?.focus(); };
A.pbmake = () => { PB.making = true; draw(); $("#pbnew")?.focus(); };
A.pbsel = x => { PB.src = [...new Set([...PB.src, ...x.filter(o => ORIG()[o])])]; S.sel = []; S.pop = "at|pub"; draw(); };
document.addEventListener("submit", e => { if (!e.target.matches(".pbm")) return; e.preventDefault(); const t = $("#pbnew").value.trim(); if (!t) return; const k = "x" + Object.keys(PB.made).length; PB.made[k] = { t: esc(t), no: ["Dataset"] }; PB.hand[k] = true; PB.making = false; draw(); });
document.addEventListener("input", e => { if (e.target.id !== "pbq") return; const q = e.target.value.trim().toLowerCase(); $$(".pbk .rw").forEach(x => { x.style.display = x.textContent.toLowerCase().includes(q) ? "" : "none"; }); });
/* 原件页头：去了几个项目、之后改没改；旁边放进待发布 */
const pbmark = (o, dot = true) => { const n = reach(o).length; return n ? bt(I("share") + L(`在 ${n} 个项目里`, `In ${n} project${n > 1 ? "s" : ""}`, `${n} 件で公開中`) + (dot && PB.dirty[o] ? `<span class="pbdot" title="${L("最近一版之后改过", "Edited since the last version", "最新版のあとに変更あり")}"></span>` : ""), "pbsee", o, "s q") : ""; };
const pbput = o => { const on = PB.src.includes(o); return bt(I(on ? "check" : "plus") + `<span class="hidn">${on ? L("在待发布里", "To publish", "公開待ち") : L("放进待发布", "Add to To publish", "公開待ちに入れる")}</span>`, "pbsrc", o, "s q", `aria-pressed="${on}"`); };
A.pbsee = o => { const off = S.pop === "at|went" && PB.of === o; PB.of = o; PB.ask = 0; S.pop = off ? null : "at|went"; pops(); };

/* ---- 正文：原件、引用、另存的共用 ---- */
const body = (o, t, edit) => (o === "tb:shift" ? `<div class="tw"><table class="tb">${t.map((r, i) => `<tr>${r.map(c => (i ? `<td ${edit ? 'contenteditable="true"' : ""}>${c}</td>` : `<th>${c}</th>`)).join("")}</tr>`).join("")}</table></div>` : t.map(p => `<p ${edit ? 'contenteditable="true"' : ""}>${p}</p>`).join(""));
/* 逐段比：只划出变了的那几个字，拉丁文按词划 */
function changes(o, a, b) {
  const cut = (x, y) => { let i = 0, j = 0; while (i < x.length && i < y.length && x[i] === y[i]) i++; while (j < x.length - i && j < y.length - i && x.at(-1 - j) === y.at(-1 - j)) j++; if (S.lang === "en") { while (i && /\w/.test(x[i - 1])) i--; while (j && /\w/.test(x.at(-j))) j--; } return x.slice(0, i) + (x.length - j > i ? `<del>${x.slice(i, x.length - j)}</del>` : "") + (y.length - j > i ? `<ins>${y.slice(i, y.length - j)}</ins>` : "") + x.slice(x.length - j); };
  if (o === "tb:shift") return `<div class="tw"><table class="tb">${b.map((r, i) => `<tr class="${a[i] ? "" : "pbin"}">${r.map(c => (i ? `<td>${c}</td>` : `<th>${c}</th>`)).join("")}</tr>`).join("")}</table></div>`;
  return b.map((p, i) => (a[i] === undefined ? `<p><ins>${p}</ins></p>` : a[i] === p ? `<p class="low">${p}</p>` : `<p>${cut(a[i], p)}</p>`)).join("");
}
const orig = (o, sub) => ({ meta: () => ({ t: ORIG()[o].t, i: ORIG()[o].i, list: o === "tb:shift" ? "tables" : "pages", sub: sub?.() || L("只有你能看到", "Only you can see this", "自分だけに表示") }), render: id => `${hd(id, pbmark(o) + pbput(o))}<div class="sc"><article class="doc"><h1 contenteditable="true">${ORIG()[o].t}</h1>${body(o, TEXT[o]().at(-1), true)}</article></div>` });
for (const o of ["doc:notes", "doc:films", "doc:sound", "tb:shift"]) REG[o] = orig(o);
document.addEventListener("input", e => { const p = e.target.closest?.(".paper"), o = p && S.p[+p.dataset.p]?.cur; if (!ORIG()[o] || S.m !== "p:me" || PB.dirty[o] || !PB.v[o].length) return; PB.dirty[o] = 1; const b = $(".hd [data-a=pbsee]", p); if (b) b.outerHTML = pbmark(o); });

/* ---- 引用：项目目录里单独一组，不管眼前开着哪个插件都在 ---- */
const newer = (p, o) => { const n = used(p, o), l = vers(o).find(x => !x.gone && x.to[p] === "ok"); return l && l.n > n ? l.n : 0; };
const refsOf = p => { const a = Object.keys(PB.use[p] || {}); return [...a.filter(o => newer(p, o)), ...a.filter(o => !newer(p, o))]; };
const anyNew = () => S.m !== "p:me" && refsOf(here()).some(o => newer(here(), o));
LIST.refs = () => ({ t: L("来自个人空间", "From personal space", "個人スペースから"), g: [["", refsOf(here()).map(o => { const n = used(here(), o); return { v: "rf:" + o, n: ORIG()[o].t, r: ver(o, n).gone ? L("已撤回", "Withdrawn", "取り消し済み") : newer(here(), o) ? `<span class="pbnew">${L("有新版", "New version", "新しい版")}</span>` : "" }; })]] });
const REFG = id => {
  if (S.m === "p:me") return ""; const l = LIST.refs(), rows = l.g[0][1], f = F().rfs, note = f === "load" ? `<div class="sk" style="width:62%"></div><div class="sk" style="width:44%"></div>` : f === "bad" ? `<button class="rw" data-a="set" data-v="rfs="><span class="nm">${L("没读到，再试一次", "Could not read. Try again", "読み込めません。再試行")}</span></button>` : "";
  return rows.length || note ? `<div class="dgh ${rows.some(r => r.v === id) ? "" : ""}" style="--tint:var(--low)"><button data-a="open" data-v="${rows[0]?.v || ""}">${I("home")}<span class="el">${l.t}</span></button></div>${note || rows.map(r => lrow(r, { cur: r.v === id })).join("")}` : "";
};
/* 引用打开是正文区的一页：眼前哪一版、要不要换、另存，都在这一页上 */
REG.rf = {
  meta: id => { const o = id.slice(3), n = PB.look[o] || used(here(), o), g = ver(o, n)?.gone; return { t: ORIG()[o].t, i: ORIG()[o].i, list: "refs", sub: (g ? "" : L("只读 · ", "Read-only · ", "読み取り専用 · ")) + L("来自个人空间", "from personal space", "個人スペースから") }; },
  render(id) {
    const o = id.slice(3), p = here(), n = used(p, o), at = PB.look[o] || n, x = ver(o, at), up = newer(p, o), T = TEXT[o](), txt = k => T[Math.min(k, T.length) - 1], look = at !== n;
    const act = x.gone ? "" : PB.retry === id ? "" : bt(I("edit") + `<span class="hidn3">${L("另存一份来改", "Save a copy to edit", "コピーして編集")}</span>`, "rfcopy", id, "s q", `aria-label="${L("另存一份来改", "Save a copy to edit", "コピーして編集")}"`);
    const strip = PB.retry === id ? `<div class="box pbs">${st("you")}<span class="nm">${L("不知道存好没有。再试不会存出两份。", "Not sure it was saved. Trying again will not make a second copy.", "保存できたかわかりません。再試行しても二重にはなりません。")}</span>${bt(L("再试一次", "Try again", "再試行"), "rfcopy", id, "s")}</div>`
      : look ? `<div class="box pbs wide"><span class="nm">${L(`在看${v(at)}，项目用的还是${v(n)}`, `Looking at version ${at}. The project still uses version ${n}`, `${v(at)}を表示中。プロジェクトは${v(n)}のままです`)}</span>${x.gone ? "" : `<label class="fx sm pbd">${sw(PB.diff, "rfdiff", "", L("标出改动", "Mark changes", "変更箇所を表示"))}${L("标出改动", "Mark changes", "変更箇所")}</label>`}${bt(L("先不换", "Not now", "今はしない"), "rflook", o + "|", "s q")}${x.gone ? "" : bt(L(`换成${v(at)}`, `Switch to version ${at}`, `${v(at)}に切り替える`), "rfuse", o + "|" + at, "s p")}</div>`
      : up ? `<div class="box pbs"><span class="nm">${L(`有${v(up)}`, `Version ${up} is out`, `${v(up)}があります`)}<span class="low"> · ${ver(o, up).at()}</span></span>${bt(L("看看", "Look", "見る"), "rflook", o + "|" + up, "s")}</div>` : "";
    const main = F().rfs === "away" ? `<div class="box pbs"><span class="nm">${L("这一版还没同步到这台电脑。", "This version has not reached this computer yet.", "この版はまだこのパソコンに届いていません。")}</span>${bt(L("再看一次", "Check again", "再確認"), "set", "rfs=", "s")}</div>`
      : x.gone ? `<p class="low">${PLUGN(ORIG()[o].p)}　${x.at()}</p><div class="box pbg"><div class="b">${L("这一版撤回了", "This version was withdrawn", "この版は取り消されました")}</div><div class="low">${L("正文看不到了，引用过它的地方还留着标题。已经另存的不受影响。", "The text is gone. Places that refer to it keep the title, and saved copies are not affected.", "本文は表示できません。参照している場所には題名が残り、保存済みのコピーはそのままです。")}</div>${up ? `<div style="margin-top:14px">${bt(L(`看${v(up)}`, `Look at version ${up}`, `${v(up)}を見る`), "rflook", o + "|" + up, "s p")}</div>` : ""}</div>`
      : look && PB.diff ? changes(o, txt(n), txt(at)) : body(o, txt(at));
    return `${hd(id, bt(V(at) + I("down"), "pop", "at|rfv", "s q", `id="rfv" aria-haspopup="menu"`) + act)}<div class="sc"><article class="doc"><h1>${ORIG()[o].t}</h1>${x.gone && !look ? "" : strip}${main}</article></div>`;
  }
};
POPS.rfv = () => { const o = cur().slice(3), p = here(), n = used(p, o); return { at: "#rfv", w: 250, right: 1, h: vers(o).filter(x => x.to[p]).map(x => rw({ n: V(x.n), a: "rflook", v: o + "|" + (x.n === n ? "" : x.n), cur: x.n === (PB.look[o] || n), r: x.gone ? L("已撤回", "Withdrawn", "取り消し済み") : x.n === n ? L("在用", "In use", "使用中") : x.at() })).join("") }; };
A.rflook = x => { const [o, n] = x.split("|"); PB.look[o] = +n || 0; PB.diff = !!+n; S.pop = null; draw(); };
A.rfdiff = () => { PB.diff = !PB.diff; draw(); };
A.rfuse = x => { const [o, n] = x.split("|"), p = here(), was = used(p, o); PB.use[p][o] = +n; PB.look[o] = 0; draw(); toast(L(`换成${v(+n)}了，引用它的地方不用改`, `Now on version ${n}. Places that refer to it stay as they are`, `${v(+n)}に切り替えました。参照はそのまま使えます`), () => { PB.use[p][o] = was; draw(); }); };
A.rfcopy = (id, el) => { const o = id.slice(3), n = PB.look[o] || used(here(), o), was = PB; if (el) { el.disabled = true; el.innerHTML = st("run") + el.textContent; } setTimeout(() => { if (PB !== was) return; if (PB.fault === "copy") { PB.fault = ""; PB.retry = id; return draw(); } PB.retry = null; const k = PB.copies.push({ o, n }) - 1; open("cp:" + k, { place: 1 }); toast(L("另存好了，这份是项目自己的", "Saved. This one belongs to the project", "保存しました。これはプロジェクトのものです")); }, 620); };
REG.cp = { meta: id => { const c = PB.copies[+id.slice(3)]; return { t: ORIG()[c.o].t, i: ORIG()[c.o].i, list: "pages", sub: L(`从个人空间的${v(c.n)}另存`, `Saved from version ${c.n} in personal space`, `個人スペースの${v(c.n)}から保存`) }; }, render: id => { const c = PB.copies[+id.slice(3)]; return `${hd(id)}<div class="sc"><article class="doc"><h1 contenteditable="true">${ORIG()[c.o].t}</h1>${body(c.o, TEXT[c.o]()[c.n - 1], true)}</article></div>`; } };
/* ---- 随手记：一个地方写，后面选存到哪。项目里从左下角的空间菜单记，不用换过去 ---- */
const JOT = () => ({ todo: ["check", L("待办", "To-dos", "ToDo")], idea: ["bulb", L("灵光", "Ideas", "ひらめき")], page: ["doc", L("文稿", "Documents", "文書")], diary: ["note", L("日历笔记", "Calendar notes", "カレンダーのメモ")] });
const jotTo = () => `<button class="tok" id="jotto" data-a="pop" data-v="at|jotto" aria-label="${L("存到", "Save to", "保存先")} ${JOT()[PB.jot][1]}">${JOT()[PB.jot][1]}${I("down")}</button>`;
const jotline = () => `<div class="jl"><input id="jot" placeholder="${L("记一句，回车就存", "Jot something down, Return to save", "ひとこと（Enter で保存）")}" aria-label="${L("记一句", "Jot it down", "メモ")}">${jotTo()}${ib("folder", L("放文件，先放在置物架", "Add files to the Shelf", "ファイルをシェルフに置く"), "jotfile")}</div>`;
POPS.jotto = () => ({ at: "#jotto", w: 220, right: 1, h: gh(L("存到", "Save to", "保存先")) + Object.entries(JOT()).map(([k, [i, n]]) => rw({ i, n, a: "jotto", v: k, cur: k === PB.jot, r: PB.off[k] ? L("打开并用", "Turn on", "追加して使う") : "" })).join("") });
A.jotto = k => { if (PB.off[k]) { delete PB.off[k]; toast(L(`个人空间打开了「${JOT()[k][1]}」`, `${JOT()[k][1]} is on in your personal space`, `個人スペースに「${JOT()[k][1]}」を追加しました`)); } PB.jot = k; S.pop = null; const t = $("#jot")?.value; if ($("#jotp")) { jotopen(); return; } draw(); const j = $("#jot"); if (j) { j.value = t || ""; j.focus(); } };
A.jotfile = () => { open("shelf"); toast(L("放到置物架，要用时拖过去", "On the Shelf, drag it where you need it", "シェルフに置きました。必要なときにドラッグできます")); };
function jotopen() { const t = $("#jotp")?.value ?? PB.half ?? ""; S.pop = "at|jot"; pops(); const j = $("#jotp"); if (j) { j.value = t; j.focus(); } }
POPS.jot = () => ({ at: '.ring[data-v="proj"]', w: 330, c: "jp", h: `<div class="fx b">${L("记到个人空间", "Save to personal space", "個人スペースにメモ")}<span class="sp"></span>${jotTo()}</div><textarea id="jotp" rows="3" placeholder="${L("写一句，回车就存", "One line, Return to save", "ひとこと（Enter で保存）")}" aria-label="${L("记到个人空间", "Save to personal space", "個人スペースにメモ")}"></textarea><div class="low xs">${L("只有你能看到，不用换过去。", "Only you can see it. You stay where you are.", "自分だけに表示されます。このまま作業を続けられます。")}</div>` });
A.jotpop = () => { S.pop = null; jotopen(); };
const keep = t => { PB.noted.unshift({ t: esc(t), k: PB.jot }); const was = PB.noted[0]; toast(L(`记到「${JOT()[PB.jot][1]}」了`, `Saved to ${JOT()[PB.jot][1]}`, `「${JOT()[PB.jot][1]}」に保存しました`), () => { PB.noted = PB.noted.filter(x => x !== was); draw(); }); };
document.addEventListener("keydown", e => { if (!["jot", "jotp"].includes(e.target.id) || e.key !== "Enter" || e.shiftKey || e.isComposing) return; e.preventDefault(); const t = e.target.value.trim(); if (!t) return; const pop = e.target.id === "jotp"; PB.half = ""; if (pop) { S.pop = null; pops(); } keep(t); if (!pop) { draw(); $("#jot")?.focus(); } });
document.addEventListener("input", e => { if (e.target.id === "jotp") PB.half = e.target.value; });

/* ---- 个人空间 ---- */
function ME_HOME() {
  const top = `<h1 class="pg" style="margin-top:34px">${WS()["p:me"].t}</h1><p class="sub">${L("只有你能看到。写好的，随时发布给项目。", "Only you can see this. Publish to a project when something is ready.", "自分だけに表示されます。できあがったものは、いつでもプロジェクトに公開できます。")}</p>`, half = F().half;
  if (F().fresh) return `<div class="sc">${top}<div class="card pbw"><div class="q">${half ? L("接着上次：", "Pick up: ", "続きから：") + (typeof OBNAME === "function" ? OBNAME() : "") : L("从哪件事开始？", "What do you want to start with?", "何から始めますか？")}</div><p class="low">${half ? L("名字和资料都还在，差最后一步。", "The name and material are still here. One step left.", "名前も資料も残っています。あと一歩です。") : L("说一句，半分钟帮你搭好能用的样子。", "Say it in a sentence and have something usable in half a minute.", "ひとこと伝えれば、30 秒ほどで使える形になります。")}</p><div class="fx wrap">${bt(half ? L("接着弄完", "Finish it", "続ける") : L("开始", "Start", "始める"), "resume", "", "p")}${bt(L("自己建个项目", "Create a project myself", "自分でプロジェクトを作る"), "newproj", "", "")}<span class="sp"></span>${bt(L("以后再说", "Later", "あとで"), "set", "fresh=", "q")}</div></div><div class="pbw">${jotline()}</div></div>`;
  const out = Object.keys(ORIG()).filter(o => reach(o).length);
  const first=homePreview().empty, fixed=`${top}${jotline()}`;
  if(first && !PB.noted.length) return `<div class="sc">${fixed}</div>`;
  const todos=first?"":`<div class="h2">${L("所有项目的待办","To-dos across projects","全プロジェクトのToDo")}</div>${rw({i:"check",n:L("确认露台借用时间","Confirm terrace hours","テラスの利用時間を確認"),v:"todos",r:WS()["p:river"].t})}`;
  return `<div class="sc">${fixed}${todos}${homeArrange({
    recent:[L("最近","Recent","最近"),`${PB.noted.map(x => `<div class="rw">${I(JOT()[x.k][0])}<span class="nm el">${x.t}</span><span class="r">${L("刚才","Just now","たった今")}</span></div>`).join("")}${first ? "" : ["doc:notes", "doc:films", "todos"].map(x => rw({ i: meta(x).i, n: meta(x).t, v: x, drag: 1 })).join("")}`],
    ...(!first && out.length ? {published:[L("发布出去的","Published","公開中"),`${out.map(o => `<div class="rw pbu"><button class="nm" data-a="open" data-v="${o}">${I(ORIG()[o].i)}<span class="el">${ORIG()[o].t}</span></button>${pbmark(o, false)}</div>`).join("")}`]}:{})
  })}</div>`;
}
A.resume = () => { F().ob = F().half ? 2 : 0; open("first"); };

/* ---- 占用：先看空间，再看是哪个插件；也能反过来。一份东西只算一次，引用不另算 ---- */
const MB = n => (n === null ? L("没读到", "Not read", "読めません") : n >= 1024 ? (n / 1024).toFixed(1) + " GB" : n + " MB");
const USEOF = () => [["p:me", "Pages", 46, 68, 0], ["p:me", "Images", 12, 224, 196], ["p:me", "Dataset", 12, 8, 0], ["p:river", "Images", 14, 118, 696], ["p:river", "Coding", 410, 0, 0], ["p:river", "Dataset", 58, 0, 0], ["p:river", "Pages", 43, 0, 0], ["p:boat", "Images", 8, 92, 410], ["p:boat", "Pages", 39, 5, 0], ["p:boat", "Jelly", null, 0, 0]];
SET.disk = () => {
  if (F().dks === "load") return `<div aria-busy="true"><p class="low">${L("正在量…", "Measuring…", "計測中…")}</p>${[100, 62, 40].map(w => `<div class="sk" style="width:${w}%;height:22px;margin:18px 0"></div>`).join("")}</div>`;
  const by = F().dkb || "s", rows = USEOF(), sum = a => a.reduce((n, r) => n + r[2] + r[3] + r[4], 0), key = r => (by === "s" ? r[0] : r[1]), name = k => (by === "s" ? WS()[k].t : PLUGN(k)), G = [...new Set(rows.map(key))].map(k => [k, rows.filter(r => key(r) === k)]).sort((a, b) => sum(b[1]) - sum(a[1])), top = sum(G[0][1]), own = { "p:me": 8, "p:river": 21, "p:boat": 6 };
  const cols = [L("内容", "Content", "内容"), L("固定的版本", "Fixed versions", "固定した版"), L("图片和文件", "Pictures and files", "画像とファイル")];
  return `<div class="fx wrap pbx"><span class="big num">${MB(sum(rows) + 35 + 214)}</span><span class="sp"></span>${seg("dkb=" + by, [["dkb=s", L("按空间", "By space", "スペース別")], ["dkb=p", L("按插件", "By plugin", "プラグイン別")]])}</div>
    ${G.map(([k, l], i) => { const on = (F().dk ?? (i ? "" : k)) === k, miss = l.some(r => r[2] === null); return `<div class="dk"><button data-a="set" data-v="dk=${on ? "-" : k}" aria-expanded="${on}"><span class="b el">${name(k)}</span><span class="bar"><i style="width:${Math.max(1, sum(l) / top * 100)}%"></i></span><span class="num">${miss && !sum(l) ? MB(null) : (miss ? L("至少 ", "At least ", "少なくとも ") : "") + MB(sum(l))}</span></button>${on ? `<table class="tb"><thead><tr><th>${by === "s" ? L("插件", "Plugin", "プラグイン") : L("空间", "Space", "スペース")}</th>${cols.map(c => `<th class="ra">${c}</th>`).join("")}</tr></thead><tbody>${l.map(r => `<tr><td>${by === "s" ? PLUGN(r[1]) : WS()[r[0]].t}</td>${r.slice(2).map(n => `<td class="ra num ${n ? "" : "low"}">${n === 0 ? "—" : MB(n)}</td>`).join("")}</tr>`).join("")}${by === "s" ? `<tr><td class="low">${L("空间自己的", "The space itself", "スペース本体")}</td><td class="ra num low">${MB(own[k])}</td><td class="ra low">—</td><td class="ra low">—</td></tr>` : ""}</tbody></table>${miss ? `<p class="low sm">${L("有一项没读到，别的都量好了。", "One item could not be read. Everything else is counted.", "読み取れない項目が 1 つあります。ほかは計測済みです。")} ${bt(L("再量一次", "Measure again", "再計測"), "toast", L("量好了", "Measured", "計測しました"), "s q")}</p>` : ""}` : ""}</div>`; }).join("")}
    <div class="dk"><button disabled><span class="b el">${L("大家共用的", "Shared", "共用")}</span><span class="low sm el" style="flex:1">${L("搜索、工作记录、已装的插件", "Search, work records, installed plugins", "検索、作業記録、追加したプラグイン")}</span><span class="num">${MB(214)}</span></button></div>
    <p class="low sm" style="margin-top:18px;line-height:1.8">${L("只算这台电脑。发布过的版本算在个人空间，项目里的引用不另算。", "This computer only. Published versions count in your personal space. References in projects add nothing.", "このパソコンの分だけです。公開した版は個人スペースに含み、プロジェクトの参照は数えません。")}<br>${L("想腾地方：", "To free space: ", "空きを増やすには：")}<button class="lk" data-a="open" data-v="plugins">${L("卸载插件", "uninstall a plugin", "プラグインを削除")}</button>${L("或", " or ", "、または")}<button class="lk" data-a="toast" data-v="${L("去项目管理", "Opens project management", "プロジェクト管理を開きます")}">${L("删掉项目", "delete a project", "プロジェクトを削除")}</button></p>`;
};

const me = (o = {}) => ({ m: "p:me", ...o }), PUB = (o, x, pop = "at|pub") => { pbNew(x); F().rfs = ""; one(o, me({ pop })); if (wide()) dirup(); }, REF = (o, x, f = "") => { pbNew(x); F().rfs = f; one("rf:" + o); if (wide()) dirup(); };
batch("111-3a", () => ({ n: L("空间、发布与引用", "Spaces and publishing", "スペースと公開"), s: [
  ["me-first", L("第一次进来", "First time", "初回起動"), L("直接进个人空间，引导是第一张卡；随手记一直在", "Straight into personal space. The guide is the first card"), () => { pbNew(); F().fresh = 1; F().half = ""; one("home", me()); }],
  ["me", L("个人空间", "Personal", "個人スペース"), L("一行随手记，后面选存到哪；发布出去的标着去了几个项目", "One line to jot, and what is published where"), () => { pbNew(); F().fresh = ""; one("home", me()); }],
  ["switch", L("换空间", "Switch spaces", "スペース切替"), L("个人空间在最上面，右边那支笔随手记过去", "Personal first, with a pen to jot into it"), () => { one("doc:guide"); A.pop("proj"); }],
  ["jot", L("在项目里记到个人", "Jot from a project", "プロジェクトからメモ"), L("不用换过去。没打开的当场打开", "No switching. Turn a plugin on in place"), () => { pbNew(); one("doc:guide"); jotopen(); }],
  ["pick-pub", L("在目录里挑", "Pick in the directory", "目次で選ぶ"), L("指到一行就有「＋」。点一下，输入框左边才多出「待发布」圆圈", "Press + on a row, and the circle appears by the message box"), () => { PUB("doc:notes", {}, ""); dirup(); }],
  ["pick-far", L("目录收着也能放", "With it closed", "目次を閉じたまま"), L("页头也有「放进待发布」；圆圈上带着份数，全拿掉就没了", "The page has it too. The circle keeps count and goes when empty"), () => { pbNew({ src: ["doc:sound", "tb:shift"] }); one("doc:notes", me()); }],
  ["publish", L("第一次发布", "First publish", "初めての公開"), L("没发过的，项目一个都不替你勾", "Nothing is ticked for you"), () => PUB("doc:notes", { src: ["doc:notes"] })],
  ["publish-many", L("几份一起发", "Several at once", "まとめて公開"), L("文稿和表格一起，发给同一批项目；几份都在用的先勾上，取消了不会再勾回来", "One set of projects for all. Projects using all are ticked"), () => PUB("doc:sound", { src: ["doc:sound", "tb:shift"] })],
  ["publish-part", L("没送完", "Cut short", "途中で止まったとき"), L("点发布：有一件没到；关掉也还记着，只补那一件、那一版", "Press Publish: one fails. It is remembered, and only that one is sent"), () => PUB("doc:sound", { src: ["doc:sound", "tb:shift"], fault: "part" })],
  ["publish-lost", L("断线不知道结果", "No answer", "結果不明"), L("点发布：先查再说，不会重复发", "Press Publish: check before anything else"), () => PUB("doc:sound", { src: ["doc:sound"], fault: "lost" })],
  ["uses", L("发过的", "Sent", "公開済み"), L("从页头「在几个项目里」点开：每一版去了哪、谁在用", "Open it from the page: where each version went and who uses it"), () => PUB("doc:sound", { of: "doc:sound" }, "at|went")],
  ["withdraw", L("撤回", "Withdraw", "取り消し"), L("说清谁会打不开；没断干净的单独标出来", "Says who loses it, and flags any not cut off"), () => { PUB("doc:sound", { of: "doc:sound", fault: "half" }, "at|went"); A.pbask(3); }],
  ["ref", L("项目里的引用", "A reference", "プロジェクトの参照"), L("目录里单独一组，正文只读；有新版先看再换", "Its own group in the directory, read-only. Look before you switch"), () => REF("doc:sound")],
  ["ref-look", L("看新版改了什么", "Look at the new one", "新しい版を見る"), L("标出改动，换不换自己定；换完能换回来", "Changes marked. Switch or not, and back again"), () => REF("doc:sound", { look: { "doc:sound": 4 }, diff: true })],
  ["ref-copy", L("另存来改", "Own copy", "コピーして編集"), L("变成项目自己的；断线重试不会存出两份", "Becomes the project's own. Retrying never makes two"), () => REF("doc:sound", { fault: "copy" })],
  ["ref-gone", L("被撤回了", "Withdrawn", "取り消された版"), L("只剩标题、类型和时间；有新版就去看新版", "Title, type and date remain"), () => { REF("doc:sound"); ver("doc:sound", 3).gone = NOW; draw(); }],
  ["ref-away", L("看不了", "Cannot open", "開けないとき"), L("还没同步到这台电脑", "Not on this computer yet"), () => REF("doc:sound", {}, "away")],
  ["ref-bad", L("目录没读到", "Could not read", "読み込めないとき"), L("没读到和没有引用是两回事：没有就不出现这一组", "Failing to read is not the same as having none"), () => { pbNew(); F().rfs = "bad"; one("doc:guide"); dirup(); }],
  ["library", L("全部插件", "All plugins", "すべてのプラグイン"), L("按用途分八类", "Eight groups by purpose"), () => one("plugins")],
  ["disk", L("占用", "Storage", "ストレージ"), L("按空间或按插件看，展开是哪一类占的", "By space or plugin, then by kind"), () => { Object.assign(F(), { dk: undefined, dkb: "s", dks: "" }); one("set:disk"); }],
  ["disk-load", L("占用 · 正在量", "Storage, measuring", "計測中"), L("打开这一页才量", "Measured only when the page opens"), () => { F().dks = "load"; one("set:disk"); }],
  ["shell", L("工作台", "Workbench"), L("上面管页面怎么摆，下面放随手要用的", "Pages on top, what you reach for at the bottom"), () => one("doc:guide", { side: "shelf" })],
  ["plug", L("选插件", "Choose a plugin"), L("左下角第三个圆：在用的一眼看全，点一个就落在它的列表", "The third circle: everything in use, one tap to its list"), () => { F().plq = ""; one("doc:guide", { pop: "plug" }); }],
  ["plug-open", L("打开以后", "Once open"), L("落在这个插件的列表整页，点一行再进去", "It opens on the plugin's own list"), () => { one("doc:guide"); A.plug("0|Dataset"); }],
  ["plug-find", L("找一个没加的", "Find one"), L("在用的和没加的一起找，没加的当场加", "Searches both, and adds on the spot"), () => { F().plq = L("风险", "risk"); one("doc:guide", { pop: "plug" }); }],
  ["pack-add", L("加一个", "Add one"), L("一屏说清：会碰什么、要一起打开什么", "One screen: what it touches, what comes with it"), () => { F().adding = "Risk"; one("plugins", { dlg: "pack" }); }],
  ["plus", L("页签旁的「＋」", "The ＋ by the tabs"), L("这件事里的东西，和同一份插件", "What is in this matter, and the same plugins"), () => one("doc:guide", { pop: "add|0" })],
  ["layout", L("右上角：分屏", "Top right: splits"), L("只管页面怎么摆", "Only how pages are arranged"), () => one("doc:guide", wide() ? { pop: "lay" } : {})],
  ["rail", L("右下角六格", "Bottom-right six"), L("一直在那里，停一下写出名字", "Six views stay bottom right, named on hover"), () => one("doc:guide")],
  ["floats", L("右边开几个", "Several at once"), L("各是一块，从上往下排；主屏让开，不遮挡", "Each is its own block, top to bottom. The page makes room"), () => { F().idx = ""; one("doc:guide", { side: ["things", "idea"] }); }],
  ["floats-fold", L("放不下时", "When full"), L("最久没碰的收成一条标题，点标题再展开", "The least used fold to a title. Tap to unfold"), () => one("doc:guide", { side: ["things", "talk", "web", "shelf"] })],
  ["side-files", L("资料", "Materials"), L("这个项目里的，和连着的文件夹", "This project and its linked folder"), () => one("doc:guide", { side: "things" })],
  ["side-idea", L("灵光", "Ideas"), L("先记下，回头再变成文稿或待办", "Catch it now, turn it into something later"), () => { F().idx = "0"; one("doc:guide", { side: "idea" }); }],
  ["side-talk", L("讨论", "Discussion"), L("和人说话在这里，和助理说话在下面", "People here, the assistant below"), () => one("doc:guide", { side: "talk" })],
  ["split", L("左右分屏", "Split"), L("各有各的页签，中间的线可以拉", "Each side has its own tabs"), () => at([[["home", "doc:guide", "doc:vol"], "doc:guide", true], [["data:signup", "art:1"], "data:signup"]])],
  ["stack", L("上下分屏", "Stacked"), L("写在上，表在下", "Write above, data below"), () => at([[["home", "doc:guide"], "doc:guide"], [["data:signup", "ppt:intro"], "data:signup"]], { dir: "v", ratio: .52 })]
] }));
/* 别的几批的列表也读这份状态 */
Object.defineProperty(globalThis, "PB", { get: () => PB });
Object.assign(globalThis, { ORIG, reach, used, ver, newer, here, vn: v, ME_HOME, PBDIR: { RING, MARK, ROW, REFG } });
})();
