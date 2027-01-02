/* 114-6 缺插件时去补一个：现成的拼起来，缺的补一个小的（决定 166 缩小后还没重画）。114-4 改已装的在 b-remake-114-4.js，这里只留插件列表那份菜单 */
P.dots = "M5 12h.01M12 12h.01M19 12h.01";
const askCard = (q, b, more, btns) => `<div class="card" style="margin:10px 0 4px"><div class="q">${q}</div>${b ? `<p class="low" style="margin-top:4px">${b}</p>` : ""}${more || ""}${btns ? `<div class="fx wrap" style="margin-top:16px">${btns}</div>` : ""}</div>`;
const NS1 = () => L("夜场提醒", "Night show alert");

/* 一个插件能做的事 */
A.plm = v => { F().plm = v; A.pop("at|plm"); };
POPS.plm = () => { const k = F().plm || "night", own = k === "night", n = own ? NS1() : PK()[k][1]; return { at: "#plm-" + k, w: 262, right: 1, h: `${gh(n)}${own ? rw({ i: "brush", n: L("改一改", "Change it"), a: "toast", v: L("怎么改看 114-4 那一组", "See 114-4 for how changing works") }) : ""}${rw({ i: "up", n: L("导出它的数据", "Export its data"), a: "plexp", v: n })}<hr>${rw({ i: "x", n: L("去掉，数据留着", "Remove, keep the data"), a: "toast", v: L(`去掉了「${n}」，装回来数据还在`, `${n} removed. Its data is waiting if you add it back`) })}` }; };
A.plexp = v => { S.pop = null; S.shelf++; pops(); toast(L(`「${v}」的数据导出好了，在置物架`, `${v} data exported to the Shelf`)); };

/* ---- 搭场景 ---- */
const SCN = () => [
  ["17:30", "check", L("待办", "To-dos"), L("提醒 5 位志愿者集合", "Remind 5 volunteers to gather"), L("你点头才发", "goes out when you say so")],
  ["18:30", "people", L("入场计数", "Door count"), L("进来一位点一下", "Tap once per person"), F().gap ? L("刚补的", "just added") : L("现成的里没有，正在补一个小的", "Nothing ready-made, adding a small one")],
  ["21:15", "table", L("表格", "Tables"), L("把人数记进报名表", "Write the count into Signups"), L("用第 2 步的人数", "uses the count from step 2")],
  [L("散场后", "After"), "doc", L("文稿", "Documents"), L("写一版复盘草稿", "Draft a review"), L("用第 3 步的表", "uses the table from step 3")]
];
REG.scene = {
  meta: () => ({ t: L("放映当天", "Screening day"), i: "rows", list: "made", self: 1, sub: F().sn === "in" ? L("在用", "In use") : L("草稿", "Draft") }),
  render(id) {
    const sn = F().sn || "ask", s = SCN(), stp = `<div class="set" style="margin-top:14px">${s.map(([t, i, p, n, d], k) => `<div style="min-height:64px"><span class="low sm num" style="width:48px;flex:none">${t}</span><span class="nm" style="flex:1;min-width:0"><span style="font-weight:530">${n}</span><br><span class="sm" style="color:${k === 1 && !F().gap ? "var(--wait)" : "var(--low)"}">${d}</span></span><button class="chip" data-a="toast" data-v="${L("能换成别的插件来做这一步", "Another plugin can do this step")}">${I(i)}${p}</button></div>`).join("")}</div>`;
    if (sn === "in") return `${hd(id, bt(L("改一改", "Change"), "set", "sn=ask", "s q"))}<div class="sc"><h1 class="pg">${L("放映当天", "Screening day")}</h1><p class="sub">${L("12 月 19 日，周六", "Saturday, December 19")}</p>${F().sc1 ? "" : askCard(L("现在提醒 5 位志愿者集合？", "Remind the five volunteers to gather now?"), L("17:30 在露台集合，领工作牌和手电筒。", "Meet on the terrace at 17:30 for badges and torches."), "", bt(L("发吧", "Send it"), "set", "sc1=1", "p") + bt(L("先看看", "Read it first"), "open", "doc:vol"))}<div class="set" style="margin-top:16px">${s.map(([t, i, p, n], k) => `<div>${st(k ? (k === 1 && F().sc1 ? "run" : "") : F().sc1 ? "ok" : "you")}<span class="low sm num" style="width:48px;flex:none">${t}</span><span style="flex:1">${n}</span>${k === 1 && F().sc1 ? `<button class="bt s" data-a="cnt">${I("plus")}<span class="num">${F().cnt || 0}</span></button>` : `<span class="low sm">${p}</span>`}</div>`).join("")}</div></div>`;
    return `${hd(id)}<div class="sc"><div class="th"><div class="me">${L("放映当天我要一套：到点提醒志愿者、数进来多少人、散场后写个复盘", "For the day itself: remind volunteers, count people in, then draft a review")}</div>${says(0, L("用现成的就能拼，只差一个数人的。", "What you have covers it, except for counting people."), `<div style="grid-column:2;margin-top:10px">${seg("sk=" + (F().sk || ""), [["sk=", L("用现成的拼", "Use what I have")], ["sk=1", L("从头做一个", "Build from scratch")]])}${F().sk ? `<p class="low" style="margin-top:12px">${L("那就做成一个插件，四步都在里面。先问你两句。", "Then it becomes one plugin with all four steps. Two questions first.")}</p><div style="margin-top:10px">${bt(L("去问答", "Go on"), "sg", "ask", "s p")}</div>` : stp}</div>`)}
      ${sn === "ask" && !F().sk ? `<div class="fx wrap" style="margin:4px 0 0 32px">${bt(L("用起来", "Start using it"), "dlg", "scuse", "p")}</div>` : ""}${msgs("scene")}</div></div>`;
  }
};
A.cnt = () => { F().cnt = (F().cnt || 0) + 1; draw(); };
DLG.scuse = () => `<div class="org">${I("rows")}${L("你搭的", "Put together by you")}</div><h2 style="margin:6px 0 14px">${L("在河岸放映会用「放映当天」？", "Use Screening day in Riverside screening?")}</h2><div class="set">${line(L("会装上", "Installs"), `<span class="low">${L("入场计数，刚补的", "Door count, just made")}</span>`)}${line(L("会用到", "Uses"), `<span class="low">${L("待办、表格、文稿", "To-dos, Tables, Documents")}</span>`)}${line(L("会写", "Writes"), `<span class="low">${L("报名表里一行", "one row in Signups")}</span>`)}${line(L("会发出去", "Sends"), `<span class="low">${L("志愿者提醒，每次先问你", "volunteer reminders, asking first")}</span>`)}</div><div class="fx" style="margin-top:20px">${bt(L("用起来", "Start"), "scin", "", "p")}${bt(L("先不用", "Not now"), "dlg", "", "q")}<span class="sp"></span><span class="low sm">${L("随时能撤掉", "Undo any time")}</span></div>`;
A.scin = () => { Object.assign(F(), { sn: "in", gap: 1, sc1: "", cnt: 0 }); S.dlg = null; one("scene"); toast(L("用起来了，到点会叫你", "In use. It will call you when it's time"), () => { F().sn = "ask"; one("scene"); }); };
const sceneAt = (sn, o = {}, p = {}) => { Object.assign(F(), { sn, sk: "", gap: 1, sc1: "", cnt: 0, ...o }); one("scene", p); };
const made0 = LIST.made; LIST.made = () => { const l = made0(); l.g[0][1].push({ v: "scene", n: L("放映当天", "Screening day"), r: F().sn === "in" ? L("在用", "in use") : "" }); return l; };

batch("114-6", () => ({ n: L("缺插件时去补一个", "Filling a missing plugin"), s: [
  ["scene", L("拼还是做", "Combine or build"), L("助理先判断，你一点就换；每步用哪个插件写在右边", "The assistant proposes, you switch. Each step names its plugin"), () => sceneAt("ask")],
  ["scene-gap", L("缺的补一个", "Filling a gap"), L("只补缺的那一小块，补好回来接着摆", "Only the missing piece, then back to the setup"), () => sceneAt("ask", { gap: "" })],
  ["scene-use", L("用起来", "Start using it"), L("一张单子：装什么、用什么、写哪里、发什么", "One sheet: installs, uses, writes, sends"), () => sceneAt("ask", {}, { dlg: "scuse" })],
  ["scene-on", L("当天的样子", "On the day"), L("到哪步亮哪步，要发东西先问", "The live step stands out, sending asks first"), () => sceneAt("in")]
] }));
