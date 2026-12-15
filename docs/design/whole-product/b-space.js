/* 91-0c 列表、多选与 @ · 111-3a 空间、发布与引用 */

/* ---- 文稿列表：项目里只有项目的，加上引用来的；个人空间里是自己的 ---- */
const plain = (t, ps, m = {}) => ({ meta: () => ({ t: t(), i: "doc", list: "pages", ...(typeof m === "function" ? m() : m) }), render: id => `${hd(id, m.x ? m.x() : "")}<div class="sc"><article class="doc"><h1 contenteditable="true">${t()}</h1>${ps().map(p => `<p contenteditable="true">${p}</p>`).join("")}</article></div>` });
REG["doc:films"] = plain(() => L("片单 2027", "Films for 2027"), () => [L("春天放一部讲修船的，夏天放两部有水的，秋天留给老片。", "One about boat repair in spring, two with water in summer, and autumn for the classics.")], { sub: "" });
REG["doc:sound"] = { meta: () => ({ t: L("音箱摆法", "Speaker layout"), i: "doc", list: "pages", sub: L("第 3 版已发布", "Version 3 is published") }), render: id => `${hd(id, bt(I("folder") + L("2 处在用", "Used in 2"), "open", "uses", "s q"))}<div class="sc"><article class="doc"><h1 contenteditable="true">${L("音箱摆法", "Speaker layout")}</h1><p contenteditable="true">${L("露台用四只，前两只离第一排两米，后两只放在中段两侧，朝内偏十五度。", "Four on the terrace: two at the front, two metres from the first row, and two halfway back on either side, turned in fifteen degrees.")}</p></article></div>` };

/* ---- 引用来的一份：只读；有新版自己决定换不换；想改就另存 ---- */
REG["doc:ref"] = {
  meta: () => ({ t: L("户外放映清单", "Outdoor checklist"), i: "doc", list: "pages", sub: { "": L("林夏发布 · 第 3 版 · 只读", "From Lin · version 3 · read-only"), new: L("林夏发布 · 第 4 版 · 只读", "From Lin · version 4 · read-only"), copy: L("从林夏的第 3 版另存", "Copied from Lin's version 3"), gone: L("林夏 · 12 月 8 日", "Lin · December 8") }[F().ref || ""] }),
  render(id) {
    const r = F().ref || "", own = r === "copy", p = (a, e) => `<p ${own ? 'contenteditable="true"' : ""}>${L(a, e)}</p>`;
    return `${hd(id, r === "gone" || own ? "" : bt(I("edit") + L("另存一份来改", "Save a copy to edit"), "pop", "at|copy", "s q", 'id="cpb"'))}<div class="sc"><article class="doc"><h1>${L("户外放映清单", "Outdoor checklist")}</h1>${r === "gone" ? `<div class="box" style="font-size:14px;line-height:1.7"><div class="b">${L("林夏撤回了这份", "Lin withdrew this one")}</div><div class="low">${L("这里只留下标题、类型和时间。引用过它的地方会标出来。", "Only its title, type and date remain. Places that used it are marked.")}</div><div class="fx" style="margin-top:12px">${bt(L("看看哪里用过", "Where it was used"), "open", "reuse", "s")}${bt(L("从项目里拿掉", "Remove it here"), "toast", L("拿掉了", "Removed"), "s q")}</div></div>` : `${r === "" ? `<div class="box fx wrap" style="font-size:14px;line-height:1.6;margin-bottom:22px"><div style="flex:1;min-width:210px"><div class="b">${L("林夏发了第 4 版", "Lin published version 4")}</div><div class="low">${L("改了音箱那一节。不换也行，这版照样能看。", "The speaker section changed. You can keep this one.")}</div></div>${bt(L("换上", "Switch"), "refset", "new", "s p")}${bt(L("看改了什么", "See changes"), "open", "refdiff", "s q")}</div>` : ""}${p("开场前两小时把电线盘开，确认插座离水边三米以上。", "Uncoil the cables two hours ahead, and keep sockets at least three metres from the water.")}${r === "new" ? `<p>${L("音箱前排离观众两米，中段再补一对，风大也听得清。", "Front speakers two metres from the audience, plus a second pair halfway back for windy nights.")}</p>` : p("音箱摆在银幕两侧，风大时把音量调高。", "Speakers on either side of the screen. Turn them up when it is windy.")}${p("收场时最后关路灯，等所有人走到步道上。", "Turn the path lights off last, once everyone has reached the walkway.")}`}</article></div>`;
  }
};
A.refset = v => { const was = F().ref || ""; F().ref = v; draw(); toast(v === "new" ? L("换成第 4 版了，引用它的地方不用改", "Now on version 4. Nothing linking to it changes") : L("存成项目自己的了，和林夏那份互不影响", "Saved as the project's own, separate from Lin's"), () => { F().ref = was; draw(); }); };
POPS.copy = () => ({ at: "#cpb", w: 250, right: 1, h: gh(L("存到", "Save to")) + rw({ i: "folder", n: L("这个项目", "This project"), r: L("大家能改", "everyone can edit"), a: "refset", v: "copy" }) + rw({ i: "home", n: L("个人空间", "Personal"), r: L("自己留着", "keep your own"), a: "toast", v: L("存到个人空间了", "Saved to Personal") }) });
REG.refdiff = { meta: () => ({ t: L("第 3 版到第 4 版", "v3 to v4"), place: "side" }), render: id => `${hd(id)}<div class="sc"><div class="low sm">${L("音箱", "Speakers")}</div><p style="line-height:2">${L("音箱<del>摆在银幕两侧，风大时把音量调高</del><ins>前排离观众两米，中段再补一对，风大也听得清</ins>。", "Speakers <del>on either side of the screen, turned up when windy</del><ins>two metres from the audience, plus a pair halfway back</ins>.")}</p><div style="margin-top:16px">${bt(L("换上第 4 版", "Switch to version 4"), "refset", "new", "p s")}</div></div>` };
REG.reuse = { meta: () => ({ t: L("用过它的地方", "Where it was used"), place: "side" }), render: id => `${hd(id)}<div class="sc">${[[L("周六入场指引，第一段", "Saturday entry guide, paragraph 1"), "doc:guide"], [L("报名页，入场说明", "Signup page, entry note"), "code:signup"]].map(([n, v]) => rw({ i: meta(v).i, n, v })).join("")}</div>` };
/* 发布人这边：谁在用哪一版，能撤回 */
REG.uses = { meta: () => ({ t: L("谁在用", "Who uses it"), place: "side" }), render: id => `${hd(id)}<div class="sc">${[["u1", L("河岸放映会", "Riverside screening"), L("第 3 版", "version 3")], ["u2", L("纸船工作室", "Paper Boat Studio"), L("第 2 版，没换新版", "version 2, hasn't switched")]].map(([k, n, v]) => `<div class="nt"><div style="flex:1"><div>${n}</div><div class="low sm">${F()[k] ? L("撤回了，那边只看得到标题和时间", "Withdrawn. They see only the title and date") : v}</div></div>${bt(F()[k] ? L("恢复", "Restore") : L("撤回", "Withdraw"), "set", k + "=!", "s")}</div>`).join("")}<p class="low sm" style="margin-top:12px">${L("撤回不影响他们已经另存的那份。", "Copies they already saved are not affected.")}</p></div>` };

/* ---- 发布一份、发布几份 ---- */
REG.publish.render = id => {
  const t = F().tg || "", on = x => t.includes(x); if (F().pub) return `${hd(id)}<div class="sc"><div class="rw">${st("ok")}<span class="nm">${L("河岸放映会能看到第 3 版", "Riverside screening can see version 3")}</span></div><p class="low" style="margin:8px 0 14px">${L("你继续改，他们看到的不变。再发新版时，换不换由他们定。", "Keep editing and they still see this one. They choose whether to switch later.")}</p>${bt(L("谁在用", "Who uses it"), "open", "uses", "s")} ${bt(L("撤回", "Withdraw"), "set", "pub=!", "s q")}</div>`;
  return `${hd(id)}<div class="sc"><p class="b" style="font-size:16px">${L("固定第 3 版，给谁看？", "Fix version 3. For whom?")}</p><p class="low">${L("项目里只读。想改的人另存一份。", "Read-only there. To change it, they save a copy.")}</p><div class="ans2">${[["a", L("河岸放映会", "Riverside screening"), L("5 人", "5 people")], ["b", L("纸船工作室", "Paper Boat Studio"), L("3 人", "3 people")]].map(([x, n, p]) => `<button class="op" data-a="set" data-v="tg=${on(x) ? t.replace(x, "") : t + x}" aria-pressed="${on(x)}" style="${on(x) ? "box-shadow:inset 0 0 0 1.5px var(--ink)" : ""}"><span style="flex:1">${n}</span><span class="low sm">${p}</span>${st(on(x) ? "ok" : "")}</button>`).join("")}</div>${gh(L("里面链着「片单 2027」，它没发布", "It links to “Films for 2027”, which isn't published"))}${seg("lk=" + (F().lk || ""), [["lk=", L("去掉链接", "Drop the link")], ["lk=1", L("一起发布", "Publish both")]])}<div style="margin-top:22px">${bt(L("发布", "Publish"), "pub", "", "p", t ? "" : "disabled")}</div></div>`;
};
A.pub = (v, el) => { const r = el.getBoundingClientRect(); F().pub = true; all(); transfer(r, "proj", { n: L("观影笔记 · 第 3 版", "Screening notes, v3") }); };
REG.pubs = {
  meta: () => ({ t: L("发布", "Publish"), place: "side" }),
  render(id) { const p = F().pubs || "", l = [["doc:notes", 3], ["doc:films", 1], ["doc:sound", 4]]; return `${hd(id)}<div class="sc"><p class="b" style="font-size:16px">${p === "ok" ? L("3 份都发布了", "All 3 published") : p ? L("发了 2 份，1 份没发出去", "2 published, 1 didn't go") : L("发布 3 份给河岸放映会", "Publish 3 to Riverside screening")}</p><p class="low" style="margin-bottom:8px">${p === "ok" ? L("那边的列表里已经能看到。", "They are in that project's list now.") : p ? L("断线了。发过的不会再发一遍。", "The connection dropped. Nothing goes twice.") : L("各自固定当前这一版。", "Each is fixed at its current version.")}</p>${l.map(([v, n], i) => `<div class="rw">${p ? st(p === "ok" || i < 2 ? "ok" : "you") : I("doc")}<span class="nm el">${meta(v).t}</span><span class="r">${p === "part" && i === 2 ? bt(L("再发", "Retry"), "set", "pubs=ok", "s") : L(`第 ${n} 版`, "v" + n)}</span></div>`).join("")}${p ? "" : `<div style="margin-top:18px">${bt(L("发布 3 份", "Publish 3"), "set", "pubs=part", "p")}</div>`}</div>`; }
};

/* ---- 个人空间 ---- */
function ME_HOME(id) {
  const n = F().noted || []; if (F().fresh) return `<div class="sc"><h1 class="pg" style="margin-top:34px">${L("个人空间", "Personal")}</h1><p class="sub">${L("只有你能看到。随时能把写好的发布给项目。", "Only you can see this. Publish to a project whenever you like.")}</p><div class="card" style="max-width:680px"><div class="q" style="font-size:18px">${F().half ? L("接着上次：周六的放映会", "Pick up: Saturday's screening") : L("从哪件事开始？", "What do you want to start with?")}</div><p class="low" style="margin:4px 0 16px">${F().half ? L("名字和资料都还在，差最后一步。", "The name and material are still here. One step left.") : L("说一句就行，半分钟能用上。", "One sentence is enough. Ready in half a minute.")}</p><div class="fx">${bt(F().half ? L("接着弄完", "Finish it") : L("开始", "Start"), "resume", "", "p")}${bt(L("以后再说", "Later"), "set", "fresh=", "q")}</div></div><div style="margin-top:22px">${capture()}</div></div>`;
  return `<div class="sc"><div class="fx wrap" style="margin-top:34px"><h1 class="pg" style="margin:0">${L("个人空间", "Personal")}</h1><span class="sp"></span>${capture()}</div><p class="sub">${L("只有你能看到。", "Only you can see this.")}</p>${F().jot ? `<input class="tx" id="jot" style="margin-bottom:14px" placeholder="${L("记一句，回车就存", "One line, Return to save")}">` : ""}<div class="h2" style="margin-top:8px">${L("最近", "Recent")}</div>${n.map(x => `<div class="rw">${I("note")}<span class="nm el">${esc(x)}</span><span class="r">${L("刚刚", "just now")}</span></div>`).join("")}${["doc:notes", "doc:films", "todos"].map(v => rw({ i: meta(v).i, n: meta(v).t, v, drag: 1 })).join("")}<div class="h2">${L("发布出去的", "Published")}</div>${rw({ i: "doc", n: L("音箱摆法", "Speaker layout"), v: "doc:sound", r: L("第 3 版 · 2 个项目在用", "v3 · used in 2 projects") })}</div>`;
}
const capture = () => `<span class="fx">${bt(I("edit") + L("记一句", "Jot it down"), "jot", "", "s")}${bt(I("folder") + L("放文件", "Add files"), "toast", L("也可以直接拖进来", "You can also drag them in"), "s")}</span>`;
A.jot = () => { F().jot = !F().jot; F().fresh = ""; draw(); $("#jot")?.focus(); }; A.resume = () => { F().ob = F().half ? 2 : 0; open("first"); };
document.addEventListener("keydown", e => { if (e.target.id === "jot" && e.key === "Enter" && !e.isComposing && e.target.value.trim()) { (S.f.noted ||= []).unshift(e.target.value.trim()); S.f.jot = false; draw(); } });

/* ---- 插件：一处名单。左下角的圆、「＋」、插件页都用它；要一起打开的写在同一屏 ---- */
const PK = () => ({
  Pages: ["doc", L("文稿", "Documents"), "pages", L("写文章和说明", "write articles and guides")], PPT: ["slides", L("演示", "Slides"), "ppt:intro", L("做幻灯片", "make decks")], Feed: ["mail", L("资料", "Sources"), "feed", L("订阅和来信", "subscriptions and letters")],
  Dataset: ["table", L("表格", "Tables"), "tables", L("存数据，自动填", "keep and fill data")], Form: ["todo", L("问卷", "Forms"), "", L("收回答，直接进表", "answers go into a table")],
  Todo: ["check", L("待办", "To-dos"), "todos", L("要做的和等别人的", "yours, and waiting on others")], Jelly: ["cal", L("日历", "Calendar"), "cal", L("排好时间的事", "what has a time")],
  Coding: ["code", L("开发", "Coding"), "coding", L("写代码、跑测试", "write code, run tests")], Git: ["branch", "Git", "", L("提交和评审", "commits and reviews")],
  Goals: ["flag", L("目标", "Goals"), "", L("拆开并一路推进", "break down and follow through")], Risk: ["shield", L("风险", "Risks"), "", L("提前列出可能出的事", "list what could go wrong")],
  Cognia: ["search", L("研究", "Research"), "", L("结论带着出处", "claims with their sources")], Inbox: ["inbox", L("收件", "Inbox"), "", L("先收下，再分拣", "collect now, sort later")],
  Images: ["img", L("图片", "Images"), "", L("生成和改图", "make and edit images")], Workflows: ["spark", L("工作流", "Workflows"), "flows", L("到点或有变化就跑", "run on time or on change")]
});
const PACKS = () => [[L("写和读", "Write and read"), ["Pages", "PPT", "Feed"]], [L("数据", "Data"), ["Dataset", "Form"]], [L("安排", "Plan"), ["Todo", "Jelly"]], [L("写代码", "Code"), ["Coding", "Git"]], [L("推进", "Move forward"), ["Goals", "Risk"]], [L("收集", "Collect"), ["Cognia", "Inbox"]], [L("画面", "Images"), ["Images"]], [L("自动", "Automate"), ["Workflows"]]];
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
DLG.pack = () => { const k = F().adding || "Risk", n = PK()[k][1], need = k === "Risk" && !USED().includes("Goals") ? PK().Goals[1] : ""; return `<div class="org">${I(PK()[k][0])}${L("Molis 官方", "By Molis")}</div><h2 style="margin:6px 0 14px">${L(`把「${n}」加进河岸放映会？`, `Add ${n} to Riverside screening?`)}</h2><div class="set">${line(L("会读写", "Reads and writes"), `<span class="low">${L("它自己的内容", "its own content")}</span>`)}${line(L("联网", "Network"), `<span class="low">${L("不用", "none")}</span>`)}${need ? line(L("要一起打开", "Also turns on"), `<span class="b">${need}</span>`) : ""}${line(L("能接上", "Works with"), `<span class="low">${L("文稿、待办", "Documents, To-dos")}</span>`)}</div><div class="fx" style="margin-top:20px">${bt(need ? L("都加上", "Add both") : L("加上", "Add"), "packok", "", "p")}${bt(L("先不加", "Not now"), "dlg", "", "q")}<span class="sp"></span><span class="low sm">${L("随时能去掉", "Remove any time")}</span></div>`; };
A.packok = () => { const k = F().adding; F()["pl" + k] = true; if (k === "Risk") F().plGoals = true; S.dlg = null; S.pop = "plug"; all(); toast(L(`「${PK()[k][1]}」加好了`, `${PK()[k][1]} is ready`)); };
/* 日历：排好时间的事，同一张列表，按天分组 */
LIST.cal = () => ({ t: L("日历", "Calendar"), add: L("加一件", "Add"), full: 1, g: [
  [L("周四 12 月 17 日", "Thursday, December 17"), [{ n: L("和场地方对电源位置", "Check power outlets with the venue"), w: 2, x: L("露台", "Terrace"), t: "15:00" }]],
  [L("周五 12 月 18 日", "Friday, December 18"), [{ v: "todos", n: L("核对放映设备", "Check the projector"), w: 2, x: L("每场前一天", "the day before each show"), t: "16:00" }, { v: "doc:vol", n: L("给志愿者发提醒", "Send the volunteer reminder"), w: 1, x: L("发之前给你看", "you see it first"), t: "18:00" }]],
  [L("周六 12 月 19 日", "Saturday, December 19"), [{ n: L("志愿者集合", "Volunteers gather"), w: null, x: L("露台", "Terrace"), t: "17:30" }, { v: "doc:guide", n: L("入场", "Doors open"), w: null, x: L("东门", "East gate"), t: "18:30" }, { v: "ppt:intro", n: L("放映", "The film"), w: null, x: L("先放 5 页介绍", "five slides first"), t: "19:00" }]]
] });
REG.cal = { meta: () => ({ t: L("日历", "Calendar"), i: "cal", wide: 874, plain: 1 }), render: id => LISTPAGE(LIST.cal(), id, 0) };
/* 占用：先看空间，再看是什么占的 */
SET.disk = () => { const R = [["r", L("河岸放映会", "Riverside screening"), 1.4, [[L("图片", "Images"), "820 MB"], [L("代码和依赖", "Code and packages"), "410 MB"], [L("文稿、表格、演示", "Documents, tables, slides"), "170 MB"]]], ["b", L("纸船工作室", "Paper Boat Studio"), .6, [[L("图片", "Images"), "510 MB"], [L("文稿", "Documents"), "90 MB"]]], ["m", L("个人空间", "Personal"), .4, [[L("录音转文字", "Transcripts"), "260 MB"], [L("文稿", "Documents"), "140 MB"]]]]; return `<div>${R.map(([k, n, g, d]) => { const on = (F().dk ?? "r") === k; return `<button class="nt" style="width:100%" data-a="set" data-v="dk=${on ? "-" : k}" aria-expanded="${on}"><span style="width:150px" class="b">${n}</span><span class="bar" style="flex:1;margin:0"><i style="width:${g / 1.4 * 100}%;background:var(--ink)"></i></span><span class="num" style="width:74px;text-align:right">${g} GB</span></button>${on ? `<div style="padding:0 0 14px 150px">${d.map(([a, b]) => `<div class="kv" style="min-height:32px"><span>${a}</span><span class="num low" style="width:74px;text-align:right">${b}</span></div>`).join("")}</div>` : ""}`; }).join("")}</div><div class="fx" style="margin-top:20px">${bt(L("清掉能重建的缓存 310 MB", "Clear 310 MB of rebuildable cache"), "toast", L("清掉了，内容一样没少", "Cleared. No content was removed"))}</div>`; };

batch("91-0c", () => ({ n: L("列表、多选和 @", "Lists, selection and @"), s: [
  ["mention", L("@ 交给谁、带上什么", "@ who and what"), L("上面是角色，下面是这件事里的东西，接着打字就筛", "Roles above, material below. Keep typing to filter"), () => { one("doc:guide"); type("@"); }],
  ["tagged", L("选好了角色", "Role chosen"), L("一个圆在左上，只管这一条；空着按退格取消", "One circle, this message only. Backspace clears it"), () => { one("doc:guide"); S.tag = 1; foot(); type(L("把第一段改短，先发给我看看。\n雨天那段也核对一下。", "Shorten the first paragraph and show me.\nCheck the rain plan too.")); }],
  ["long", L("长稿和附件", "Long draft"), L("往上长，过了六行可以展开", "Grows upward, expands past six lines"), () => { one("doc:guide"); S.tag = 2; S.att = [{ n: L("场地通知.pdf", "venue-notice.pdf"), i: "doc" }]; foot(); type(LONG()); }],
  ["slash", L("/ 命令", "/ commands"), L("三个，都能直接说人话代替", "Three, each also works in plain words"), () => { one("code:signup", { m: "m:signup" }); type("/"); }],
  ["pages", L("列表和详情", "List and detail"), L("左边目录，右边内容；来信的摘要在整页列表里看", "Directory left, content right"), () => one("art:1")],
  ["many", L("选几份一起办", "Act on several"), L("勾上的收进输入框，说一句或点一下就一起办", "Ticked items sit in the input. Say it or tap it"), () => { one("doc:notes", { m: "p:me" }); S.sel = ["doc:notes", "doc:films", "doc:sound"]; draw(); }]
] }));
batch("111-3a", () => ({ n: L("空间、发布与引用", "Spaces and publishing"), s: [
  ["shell", L("工作台", "Workbench"), L("上面管页面怎么摆，下面放随手要用的", "Pages on top, what you reach for at the bottom"), () => one("doc:guide", { side: "shelf" })],
  ["plug", L("选插件", "Choose a plugin"), L("左下角第三个圆：在用的一眼看全，点一个就落在它的列表", "The third circle: everything in use, one tap to its list"), () => { F().plq = ""; one("doc:guide", { pop: "plug" }); }],
  ["plug-open", L("打开以后", "Once open"), L("落在这个插件的列表整页，点一行再进去", "It opens on the plugin's own list"), () => { one("doc:guide"); A.plug("0|Dataset"); }],
  ["plug-find", L("找一个没加的", "Find one"), L("在用的和没加的一起找，没加的当场加", "Searches both, and adds on the spot"), () => { F().plq = L("风险", "risk"); one("doc:guide", { pop: "plug" }); }],
  ["plus", L("页签旁的「＋」", "The ＋ by the tabs"), L("这件事里的东西，和同一份插件", "What is in this matter, and the same plugins"), () => one("doc:guide", { pop: "add|0" })],
  ["layout", L("右上角：分屏", "Top right: splits"), L("只管页面怎么摆", "Only how pages are arranged"), () => one("doc:guide", wide() ? { pop: "lay" } : {})],
  ["rail", L("右下角六格", "Bottom-right six"), L("一直在那里，停一下写出名字", "Six views stay bottom right, named on hover"), () => one("doc:guide")],
  ["floats", L("右边开几个", "Several at once"), L("各是一块，从上往下排；主屏让开，不遮挡", "Each is its own block, top to bottom. The page makes room"), () => { F().idx = ""; one("doc:guide", { side: ["things", "idea"] }); }],
  ["floats-fold", L("放不下时", "When full"), L("最久没碰的收成一条标题，点标题再展开", "The least used fold to a title. Tap to unfold"), () => one("doc:guide", { side: ["things", "talk", "web", "shelf"] })],
  ["side-files", L("资料", "Materials"), L("这个项目里的，和连着的文件夹", "This project and its linked folder"), () => one("doc:guide", { side: "things" })],
  ["side-idea", L("灵光", "Ideas"), L("先记下，回头再变成文稿或待办", "Catch it now, turn it into something later"), () => { F().idx = "0"; one("doc:guide", { side: "idea" }); }],
  ["side-talk", L("讨论", "Discussion"), L("和人说话在这里，和助理说话在下面", "People here, the assistant below"), () => one("doc:guide", { side: "talk" })],
  ["split", L("左右分屏", "Split"), L("各有各的页签，中间的线可以拉", "Each side has its own tabs"), () => at([[["home", "doc:guide", "doc:vol"], "doc:guide", true], [["data:signup", "art:1"], "data:signup"]])],
  ["stack", L("上下分屏", "Stacked"), L("写在上，表在下", "Write above, data below"), () => at([[["home", "doc:guide"], "doc:guide"], [["data:signup", "ppt:intro"], "data:signup"]], { dir: "v", ratio: .52 })],
  ["switch", L("换空间", "Switch spaces"), L("个人空间在最上面，项目下面带着事项", "Personal first, projects with their matters"), () => { one("doc:guide"); A.pop("proj"); }],
  ["me-first", L("第一次进来", "First time"), L("空的个人空间：一张引导卡，两个随手记入口", "An empty space: one card, two quick ways in"), () => { F().fresh = 1; F().half = ""; one("home", { m: "p:me" }); }],
  ["me", L("个人空间", "Personal"), L("最近的、发布出去的", "Recent and published"), () => { F().fresh = ""; one("home", { m: "p:me" }); }],
  ["publish", L("发布一份", "Publish one"), L("固定一版；里面链着没发布的东西，当场说清", "Fix a version, and settle any unpublished links"), () => { F().pub = false; F().tg = "a"; one("doc:notes", { m: "p:me", side: "publish" }); }],
  ["publish-many", L("发布几份", "Publish several"), L("断线了只补没发出去的那份", "After a dropped connection, only the missing one is sent"), () => { F().pubs = "part"; one("doc:notes", { m: "p:me", side: "pubs" }); }],
  ["uses", L("谁在用", "Who uses it"), L("哪个项目用着哪一版，能撤回", "Which project is on which version"), () => one("doc:sound", { m: "p:me", side: "uses" })],
  ["ref", L("项目里的引用", "A reference"), L("只读，有新版自己决定换不换", "Read-only. Switching is your call"), () => { F().ref = ""; one("doc:ref"); }],
  ["ref-copy", L("另存来改", "Own copy"), L("变成项目自己的，和原件互不影响", "Becomes the project's own"), () => { F().ref = "copy"; one("doc:ref"); }],
  ["ref-gone", L("被撤回了", "Withdrawn"), L("只剩标题和时间，告诉你哪里用过", "Title and date remain, with where it was used"), () => { F().ref = "gone"; one("doc:ref"); }],
  ["library", L("全部插件", "All plugins"), L("按用途分八类", "Eight groups by purpose"), () => one("plugins")],
  ["pack-add", L("加一个", "Add one"), L("一屏说清：会碰什么、要一起打开什么", "One screen: what it touches, what comes with it"), () => { F().adding = "Risk"; one("plugins", { dlg: "pack" }); }],
  ["disk", L("占用", "Storage"), L("先看空间，再看是什么占的", "By space, then by what"), () => { F().dk = "r"; one("set:disk"); }]
] }));
