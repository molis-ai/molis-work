/* 选插件、日历，和 91-0c 列表、多选与 @。空间、发布与引用在 b-publish.js */

/* ---- 插件：一处名单。左下角的圆、「＋」、插件页都用它；要一起打开的写在同一屏 ---- */
const PK = () => ({
  Pages: ["doc", L("文稿", "Documents"), "pages", L("写文章和说明", "write articles and guides")], PPT: ["slides", L("演示", "Slides"), "ppt:intro", L("做幻灯片", "make decks")], Feed: ["mail", L("资料", "Sources"), "feed", L("订阅和来信", "subscriptions and letters")],
  Dataset: ["table", L("表格", "Tables"), "tables", L("存数据，自动填", "keep and fill data")], Form: ["todo", L("问卷", "Forms"), "", L("收回答，直接进表", "answers go into a table")],
  Todo: ["check", L("待办", "To-dos"), "todos", L("要做的和等别人的", "yours, and waiting on others")], Jelly: ["cal", L("日历", "Calendar"), "cal", L("排好时间的事", "what has a time")],
  Issues: ["tag", L("问题", "Issues"), "", L("记下哪里不对，跟到修好", "note what is wrong, follow it to fixed")], "Work Brief": ["note", L("简报", "Briefs"), "", L("把这几天的事理成一页", "recent work on one page")],
  Coding: ["code", L("开发", "Coding"), "coding", L("写代码、跑测试", "write code, run tests")], Git: ["branch", "Git", "", L("提交和评审", "commits and reviews")], Diff: ["split", L("对比", "Compare"), "", L("看改了哪几行", "see which lines changed")],
  Goals: ["flag", L("目标", "Goals"), "", L("拆开并一路推进", "break down and follow through")], Risk: ["shield", L("风险", "Risks"), "", L("提前列出可能出的事", "list what could go wrong")],
  Cognia: ["search", L("研究", "Research"), "", L("结论带着出处", "claims with their sources")], Ideas: ["bulb", L("灵光", "Ideas"), "", L("先记下，回头再整理", "catch it now, sort it later")], Inbox: ["inbox", L("收件", "Inbox"), "", L("先收下，再分拣", "collect now, sort later")],
  Images: ["img", L("图片", "Images"), "", L("生成和改图", "make and edit images")], Workflows: ["spark", L("工作流", "Workflows"), "flows", L("几步连起来，有变化就跑", "steps in a row, run on change")], Schedule: ["clock", L("定时", "Schedule"), "", L("到点提醒或开工", "remind or start on time")]
});
/* 八类照合同 market.category 的顺序，没写类别的归「其他」 */
const PACKS = () => [[L("写作", "Writing", "執筆"), ["Pages", "PPT"]], [L("计划", "Planning", "計画"), ["Todo", "Jelly", "Goals", "Risk", "Issues"]], [L("数据", "Data", "データ"), ["Dataset", "Form"]], [L("图片", "Images", "画像"), ["Images"]], [L("知识", "Knowledge", "知識"), ["Cognia", "Ideas"]], [L("开发", "Development", "開発"), ["Coding", "Git", "Diff"]], [L("资讯", "News", "情報"), ["Feed", "Inbox", "Work Brief"]], [L("自动化", "Automation", "自動化"), ["Workflows", "Schedule"]]];
const USED = () => ["Pages", "Dataset", "PPT", "Feed", "Todo", "Jelly", "Coding", "Workflows", ...Object.keys(PK()).filter(k => F()["pl" + k])];
const tile = (k, i) => { const [ic, n] = PK()[k]; return `<button class="tile" data-a="plug" data-v="${i}|${k}" title="${n}"><span>${I(ic)}</span><b class="el">${n}</b></button>`; };
const TILES = (i = S.fp) => `<div class="tiles">${USED().map(k => tile(k, i)).join("")}</div>`;
/* 没在找东西时只有在用的；一打字，在用的和没加的排在一起，没加的能当场加上 */
function PLUGRES() {
  const q = (F().plq || "").trim().toLowerCase(), all = PK(); if (!q) return `<div class="gh fx">${L("在用的", "In use")}<span class="sp"></span><span class="hidn3">${L("按住 ⌥ 点，在旁边打开", "⌥ click opens beside")}</span></div>${TILES()}<hr>${rw({ i: "pack", n: L("全部插件", "All plugins"), v: "plugins", r: L(`还有 ${Object.keys(all).length - USED().length} 个没加`, `${Object.keys(all).length - USED().length} more to add`) })}${rw({ i: "brush", n: L("自己做一个", "Make your own"), v: "studio" })}`;
  const hit = Object.entries(all).filter(([k, x]) => (k + x[1] + x[3]).toLowerCase().includes(q)).sort(([a], [b]) => USED().includes(b) - USED().includes(a));
  return `<div style="height:6px"></div>${hit.map(([k, x]) => { const on = USED().includes(k); return `<button class="rw" data-a="${on ? "plug" : "packadd"}" data-v="${on ? S.fp + "|" + k : k}">${I(x[0])}<span class="nm el">${x[1]}<span class="low" style="font-weight:400;margin-left:9px">${x[3]}</span></span><span class="r">${on ? "" : L("添加", "Add")}</span></button>`; }).join("") || `<p class="low" style="padding:10px 12px 4px">${L("没有叫这个的。", "Nothing by that name.")}</p>`}<hr>${rw({ i: "brush", n: L("照这个做一个", "Make one like this"), v: "studio" })}`;
}
/* 打开插件：落在它的列表整页；只有一份东西的直接打开那份 */
A.plug = (v, el, e) => {
  const [i, k] = spl(v), to = PK()[k][2]; S.pop = null; F().plq = ""; if (!to) { all(); return toast(L("加好了，这里先不画它的页面", "Added. Its page is not drawn here")); }
  const l = LIST[to], id = l ? l().g.flatMap(g => g[1]).find(r => r.v && reg(r.v)).v : to, was = l && S.p[i]?.tabs.find(x => meta(x).list === to), go1 = was || id; if (e && e.altKey && kind() !== "phone") beside(go1); else open(go1, { pane: i });
  const p = S.p[S.fp]; p.was = 0; p.full = !!(l && l().full); draw();
};
document.addEventListener("input", e => { if (e.target.id !== "plq") return; F().plq = e.target.value; $("#plr").innerHTML = PLUGRES(); });
document.addEventListener("keydown", e => {
  const pop = e.target.closest?.(".plg"); if (!pop || e.isComposing || e.metaKey || e.ctrlKey) return; const go = [...pop.querySelectorAll(".tile,.rw")], i = go.indexOf(e.target), n = pop.querySelectorAll(".tile").length, k = e.key;
  if (e.target.id === "plq" && k === "Enter") { e.preventDefault(); return go[0]?.click(); } if (!/^Arrow/.test(k) || (e.target.id === "plq" && k !== "ArrowDown")) return; e.preventDefault(); if (i < 0) return go[0]?.focus();
  const to = i < n ? { ArrowRight: i + 1, ArrowLeft: i - 1, ArrowDown: i + 4 < n ? i + 4 : n, ArrowUp: i - 4 }[k] : { ArrowDown: i + 1, ArrowUp: i - 1 }[k]; if (to < 0) $("#plq").focus(); else go[to]?.focus();
});
A.packadd = v => { F().adding = v; F().plq = ""; S.pop = null; A.dlg("pack"); };
DLG.pack = () => { const k = F().adding || "Risk", n = PK()[k][1], need = k === "Risk" && !USED().includes("Goals") ? PK().Goals[1] : ""; return `<div class="org">${I(PK()[k][0])}${L("应用自带", "Comes with the app")}</div><h2 style="margin:6px 0 14px">${L(`把「${n}」加进河岸放映会？`, `Add ${n} to Riverside screening?`)}</h2><div class="set">${line(L("会读写", "Reads and writes"), `<span class="low">${L("它自己的内容", "its own content")}</span>`)}${line(L("联网", "Network"), `<span class="low">${L("不用", "none")}</span>`)}${need ? line(L("要一起打开", "Also turns on"), `<span class="b">${need}</span>`) : ""}${line(L("能接上", "Works with"), `<span class="low">${L("文稿、待办", "Documents, To-dos")}</span>`)}</div><div class="fx" style="margin-top:20px">${bt(need ? L("都加上", "Add both") : L("加上", "Add"), "packok", "", "p")}${bt(L("先不加", "Not now"), "dlg", "", "q")}<span class="sp"></span><span class="low sm">${L("随时能去掉", "Remove any time")}</span></div>`; };
A.packok = () => { const k = F().adding; F()["pl" + k] = true; if (k === "Risk") F().plGoals = true; S.dlg = null; S.pop = "plug"; all(); toast(L(`「${PK()[k][1]}」加好了`, `${PK()[k][1]} is ready`)); };
/* 日历：排好时间的事，同一张列表，按天分组 */
LIST.cal = () => ({ t: L("日历", "Calendar"), add: L("加一件", "Add"), full: 1, g: [
  [L("周四 12 月 17 日", "Thursday, December 17"), [{ n: L("和场地方对电源位置", "Check power outlets with the venue"), w: 2, x: L("露台", "Terrace"), t: "15:00" }]],
  [L("周五 12 月 18 日", "Friday, December 18"), [{ v: "todos", n: L("核对放映设备", "Check the projector"), w: 2, x: L("每场前一天", "the day before each show"), t: "16:00" }, { v: "doc:vol", n: L("给志愿者发提醒", "Send the volunteer reminder"), w: 1, x: L("发之前给你看", "you see it first"), t: "18:00" }]],
  [L("周六 12 月 19 日", "Saturday, December 19"), [{ n: L("志愿者集合", "Volunteers gather"), w: null, x: L("露台", "Terrace"), t: "17:30" }, { v: "doc:guide", n: L("入场", "Doors open"), w: null, x: L("东门", "East gate"), t: "18:30" }, { v: "ppt:intro", n: L("放映", "The film"), w: null, x: L("先放 5 页介绍", "five slides first"), t: "19:00" }]]
] });
REG.cal = { meta: () => ({ t: L("日历", "Calendar"), i: "cal", wide: 874, plain: 1 }), render: id => LISTPAGE(LIST.cal(), id, 0) };
batch("91-0c", () => ({ n: L("列表、多选和 @", "Lists, selection and @"), s: [
  ["mention", L("@ 交给谁、带上什么", "@ who and what"), L("上面是角色，下面是这件事里的东西，接着打字就筛", "Roles above, material below. Keep typing to filter"), () => { one("doc:guide"); type("@"); }],
  ["tagged", L("选好了角色", "Role chosen"), L("一个圆在左上，只管这一条；空着按退格取消", "One circle, this message only. Backspace clears it"), () => { one("doc:guide"); S.tag = 1; foot(); type(L("把第一段改短，先发给我看看。\n雨天那段也核对一下。", "Shorten the first paragraph and show me.\nCheck the rain plan too.")); }],
  ["long", L("长稿和附件", "Long draft"), L("往上长，过了六行可以展开", "Grows upward, expands past six lines"), () => { one("doc:guide"); S.tag = 2; S.att = [{ n: L("场地通知.pdf", "venue-notice.pdf"), i: "doc" }]; foot(); type(LONG()); }],
  ["slash", L("/ 命令", "/ commands"), L("三个，都能直接说人话代替", "Three, each also works in plain words"), () => { one("code:signup", { m: "m:signup" }); type("/"); }],
  ["pages", L("列表和详情", "List and detail"), L("左边目录，右边内容；来信的摘要在整页列表里看", "Directory left, content right"), () => one("art:1")],
  ["many", L("选几份一起办", "Act on several"), L("勾上的收进输入框，说一句或点一下就一起办", "Ticked items sit in the input. Say it or tap it"), () => { one("doc:notes", { m: "p:me" }); S.sel = ["doc:notes", "doc:films", "doc:sound"]; draw(); }]
] }));
