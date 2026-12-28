/* 91-2T 任务板：这次对话里，AI 把事情拆成了哪几件、办到哪了。
   一行一件，只有字。办完的变灰，在办的是深的，等你的前面一个橙点，没轮到的灰着没有记号。从上往下读一遍就是进展，不另外写总数。
   记号只有一列：在办的是「谁在办」那个小圆，外面转着一圈；有下级展开时只有最里面那件在转。
   点一件，在这条对话自己的标签里打开它的过程：是对话就是对话，是脚本就是命令和输出。板上没有按钮、没有结果、没有下一步。 */
const T = (id, s, w, n, o = {}) => ({ id, s, w, n, ...o });
const tick = () => F().tick || 0, after = (n, a, b) => (tick() >= n ? a : b);
const TB = {
  "doc:guide": () => {
    const ok = isDone("guide"), off = F().tbs === "bad", odd = F().tbs === "odd";
    return {
      past: [T("g0a", "ok", 0, L("整理报名表", "Tidy the signup table"), { q: L("把报名表里重复的合并掉。", "Merge the duplicates in the signup table."), a: L("合并了 4 行，206 人。", "Merged 4 rows. 206 people.") }), T("g0b", "ok", 2, L("看场地照片", "Look over the venue photos"), { q: L("看看照片里是不是今年的场地。", "Check whether the photos show this year's venue."), a: L("是去年的，今年换了露台。", "Last year's. This year is the terrace.") })],
      items: [
        T("g1", "ok", 2, L("核对场地通知", "Check the venue notice"), { q: L("场地通知里的时间和入口，跟现在的指引对一遍。", "Compare the time and gate in the venue notice with the current guide."), p: [["ok", L("读了场地通知", "Read the venue notice")], ["ok", L("读了周六入场指引", "Read the Saturday entry guide")]], a: L("两处不一样：入口改到东门，开放提前到 18:30。雨天安排没变。", "Two differences: entry moves to the east gate, and doors open at 18:30. The rain plan is unchanged.") }),
        T("g2", ok || odd ? "ok" : "you", 1, L("改入场指引", "Change the guide"), { dec: "guide", q: L("按场地通知改指引，只动时间和入口。", "Update the guide from the venue notice. Only the time and the gate."), a: L("改了第二段，你采用了。", "Paragraph 2 changed, and you accepted it.") }),
        T("g3", F().ask ? ({ 0: "run", 1: "hold" }[S.done.step] ?? "you") : odd ? "ok" : after(1, "ok", "run"), 1, L("写志愿者提醒", "Write the volunteer reminder"), { r: L("2 分钟", "2 min"), dec: "step" }),
        T("g4", odd ? "skip" : off ? "bad" : after(2, "ok", "run"), 0, L("核对 18 个手机号", "Check 18 phone numbers"), { cmd: 1, r: "11/18" }),
        T("g5", after(4, "ok", "run"), 3, L("报名页标出新入口", "Show the new gate"), {
          code: 1, c: [
            T("g5a", "ok", 3, L("找出写着旧入口的地方", "Find the old gate"), { q: L("找出还写着南门的地方。", "Find everything that still says south gate."), a: L("2 处：报名页顶部，确认短信。", "Two places: the top of the signup page, and the confirmation text.") }),
            T("g5b", after(3, "ok", "run"), 3, L("改报名页和确认短信", "Change page and text"), { r: L("1 分钟", "1 min") }),
            T("g5c", after(4, "ok", after(3, "run", "")), 3, L("手机上看一遍", "Look at it on a phone"), { r: L("刚开始", "just started"), q: L("390 宽时看一眼顶部那行。", "Check the top line at 390 wide."), a: L("一行放得下。", "It fits on one line.") })
          ]
        }),
        T("g6", odd ? "chk" : ok && tick() >= 1 ? (F().sent ? "ok" : "run") : "", 2, L("发给 18 位志愿者", "Send to the 18 volunteers"), { r: L("刚开始", "just started"), q: L("把确认过的提醒发给 18 位志愿者。", "Send the confirmed reminder to the 18 volunteers."), a: L("发出去了，18 位都收到。", "Sent. All 18 received it.") })
      ]
    };
  },
  "code:signup": () => {
    const ok = isDone("npm");
    return {
      items: [
        T("c1", "ok", 0, L("核对入场信息", "Check the entry details"), { q: L("照新的指引，核对时间和入口。", "Check the time and gate against the new guide."), a: L("东门 18:30，放映时间不变。", "East gate 18:30, film times unchanged.") }),
        T("c2", "ok", 3, L("场次写在一处", "Keep sessions in one place"), { q: L("把散在 3 个文件里的场次收到一处。", "Bring the sessions from 3 files into one."), a: L("都在 sessions.ts 里了，页面和短信从那里读。", "All in sessions.ts now. The page and the text message read from it.") }),
        T("c3", "ok", 3, L("报名页加场次选择", "Add the session picker"), { q: L("加上场次选择，满员的不能选。", "Add the picker. Full sessions can't be chosen."), a: L("加好了，键盘也能选。", "Added, and it works from the keyboard.") }),
        T("c4", ok ? "ok" : "you", 3, L("下载 2 个依赖", "Download 2 packages"), { dec: "npm", cmd: 1 }),
        T("c5", ok ? after(1, "ok", "run") : "", 3, L("补满员时的用例", "Add tests for a full session"), { r: "12/14" }),
        T("c6", after(2, "ok", "run"), 0, L("找反例", "Look for counterexamples"), { r: L("4 分钟", "4 min"), q: L("别看实现，只按要求找会出错的情况。", "Ignore the code. From the request alone, look for cases that break."), p: [["ok", L("两个人同时抢最后一个位子", "Two people taking the last seat at once")], [after(2, "ok", "run"), L("满员以后有人退订", "Someone cancels after it fills up")]], a: after(2, L("找到 1 种：同时抢最后一位时会多收 1 人。已经交回去改。", "Found one: two people taking the last seat oversells by 1. Handed back to fix."), "") }),
        T("c7", after(1, after(3, "ok", "run"), ""), 3, L("跑整套测试", "Run every test"), { cmd: 1, r: L("40 秒", "40 s") }),
        T("c8", after(3, "run", ""), 3, L("浏览器里走一遍", "Walk it in the browser"), { r: L("刚开始", "just started"), q: L("在浏览器里报一次名，选黄昏场。", "Sign up once in the browser, choosing the dusk show."), a: "" })
      ]
    };
  },
  "code:big": () => {
    const g = (id, s, n, list) => T(id, s, 0, n, { ph: 1, c: list.map((x, i) => T(id + i, s, i % 2 ? 3 : 0, x, { q: x + L("。", "."), a: L("办完了，结果已经交回。", "Done and handed back.") })) });
    return {
      items: [
        g("p1", "ok", L("摸清现状", "Understand what is there"), [L("读现在的报名代码", "Read the signup code"), L("列出谁在用报名表", "List who reads the signup table"), L("量一遍现在的速度", "Measure today's speed"), L("找出没有测试的地方", "Find what has no tests"), L("记下不能停的时间", "Note when it can't go down")]),
        g("p2", "ok", L("定方案", "Settle the approach"), [L("比较两种拆表办法", "Compare two ways to split the table"), L("写下取舍", "Write down the trade-offs"), L("算一遍要停多久", "Work out the downtime"), L("排出先后", "Put the steps in order")]),
        T("p3", "run", 3, L("搭骨架", "Build the skeleton"), {
          ph: 1, c: [
            ...[L("拆开报名和场次两张表", "Split signups and sessions"), L("补旧数据的默认值", "Fill defaults for old rows"), L("写好读写接口", "Write the data access")].map((n, i) => T("s" + i, "ok", 3, n, { q: n + L("。", "."), a: L("办完了，测试是绿的。", "Done, tests are green.") })),
            T("b4", "run", 3, L("报名接口改成按场次", "Make the signup API session-aware"), {
              r: L("3 分钟", "3 min"), q: L("接口按场次收报名，满员返回清楚的原因。", "Take signups per session, and give a clear reason when full."), p: [["ok", L("加上场次字段", "Add the session field")], ["ok", L("满员时的返回", "Response when full")], ["run", L("跑迁移用例", "Run the migration tests")]],
              c: [T("b4a", "ok", 3, L("加上场次字段", "Add the session field"), { q: L("给报名加场次字段，旧数据默认黄昏场。", "Add a session field. Old rows default to dusk."), a: L("加好了，206 行都有场次。", "Added. All 206 rows have a session.") }), T("b4b", "ok", 3, L("满员时的返回", "Response when full"), { q: L("满员时说清楚是哪一场满了。", "Say which session is full."), a: L("返回里带着场次名和剩余数。", "The response names the session and what is left.") }), T("b4c", "run", 3, L("跑迁移用例", "Run the migration tests"), { cmd: 1, r: "12/14" }), T("b4d", "", 3, L("补上退回的办法", "Add a way back"))]
            }),
            T("b5", "run", 1, L("写接口说明", "Write the API notes"), { r: L("1 分钟", "1 min"), q: L("给志愿者组的人看，不讲实现。", "For the volunteer team. No internals."), p: [["ok", L("读了接口", "Read the API")], ["run", L("写到「满员怎么办」", "On “What if it's full”")]] }),
            T("b6", "you", 3, L("退订的名额留多久", "How long to hold a cancelled seat"), { ask: 1 }),
            T("b7", "", 3, L("接上候补提醒", "Connect waitlist alerts")), T("b8", "", 3, L("旧网址跳到新页面", "Redirect the old address"))
          ]
        }),
        g("p4", "", L("联调", "Put it together"), ["1", "2", "3", "4"]), g("p5", "", L("上线前检查", "Checks before release"), ["1", "2", "3", "4", "5"])
      ]
    };
  }
};
/* 停的是点开的那一件，连它的下级一起 */
const tbOf = k => { if (!TB[k] || F().nob) return null; const b = TB[k](), z = F().stop || {}; walk(b.items, (x, up) => { if (x.s === "run" && [x, ...up].some(y => z[y.id])) x.s = "hold"; }); return b; };
A.tbstop = id => { const z = (F().stop ||= {}); z[id] = !z[id]; draw(); };
const lit = x => x.s === "run" || x.s === "hold" || x.s === "chk" || x.s === "you" || x.s === "bad" || (x.c || []).some(lit);
const walk = (l, f, up = []) => l.forEach(x => { f(x, up); walk(x.c || [], f, [...up, x]); });
const tbFind = (k, id) => { let r = null; const b = tbOf(k); b && walk([...(b.past || []), ...b.items], (x, up) => { if (x.id === id) r = { x, up }; }); return r; };
const tbLive = k => { const o = []; tbOf(k) && walk(tbOf(k).items, x => { if (x.s === "run" && !(x.c || []).some(lit)) o.push(x); }); return o; };

const tbDone = k => { const b = tbOf(k); return b ? [...(b.past || []), ...b.items].filter(x => x.s === "ok") : []; };

/* 记号：在办 = 谁在办 + 一圈在转；别的都尽量轻 */
const mk = (x, quiet, plain) => { const s = x.s, lab = { ok: L("办完", "Done"), run: WHOS()[x.w][0] + L("在办", " is on it"), you: L("等你", "Waiting for you"), bad: L("没成", "Failed"), hold: L("停着", "Paused"), skip: L("跳过", "Skipped"), chk: L("在核对", "Checking") }[s] || L("没轮到", "Not started"); return `<span class="mk ${s || "no"} w${x.w} ${quiet ? "qt" : ""} ${plain ? "sg" : ""}" role="img" aria-label="${lab}">${s === "ok" ? I("check") : s === "bad" ? I("x") : s === "run" || s === "hold" ? I(WHOS()[x.w][2]) : ""}</span>`; };
function LN(k, x, d) {
  const kids = x.c || [], on = (x.id in (F().fo || {})) ? F().fo[x.id] : lit(x) && kids.length > 0, cur = tc(k) === x.id, inner = kids.some(lit), canGo = x.ph ? x.s !== "" : x.s !== "";
  const r = { you: L("等你", "you"), bad: L("没成", "failed"), hold: L("停着", "paused"), skip: L("跳过", "skipped"), chk: L("在核对", "checking") }[x.s] || (x.s === "run" && !inner ? x.r : x.ph && x.s === "run" ? `${kids.filter(y => y.s === "ok").length}/${kids.length}` : "") || "";
  const body = `${x.ph && inner ? "" : mk(x, inner)}<span class="n el">${x.n}</span>${x.by ? `<span class="by">${x.by}</span>` : ""}${r && !(x.by && x.s === "run") ? `<span class="r num">${r}</span>` : ""}`;
  const attr = `class="ln ${x.s || "no"} ${x.ph ? "ph" : ""} ${cur ? "cur" : ""}" data-id="${x.id}" style="--d:${d}"`;
  const line = canGo ? `<button ${attr} data-a="${x.ph ? "tbfold" : "tb"}" data-v="${k}|${x.id}" ${x.ph ? `aria-expanded="${on}"` : `aria-current="${cur}"`} title="${esc(x.n)}">${body}</button>` : `<div ${attr} title="${esc(x.n)}">${body}</div>`;
  if (!on || !kids.length) return line;
  /* 一段里先办完的超过两件，收成一行；点开照样看得到 */
  const dd = x.ph && inner ? d : d + 1, head = []; for (const y of kids) { if (y.s !== "ok") break; head.push(y); } const rest = kids.slice(head.length), key = x.id + "+", more = F().fo?.[key] || x.s === "ok";
  return line + (head.length > 2 && !more ? DONE(k, key, head.length, dd) : head.map(y => LN(k, y, dd)).join("")) + rest.map(y => LN(k, y, dd)).join("");
}
const DONE = (k, key, n, d) => `<button class="ln ok" data-id="${key}" style="--d:${d}" data-a="tbfold" data-v="${k}|${key}" aria-expanded="false"><span class="mk ok">${I("check")}</span><span class="n el">${L(`办完 ${n} 件`, `${n} done`)}</span></button>`;
function BOARD(k) {
  const b = tbOf(k), s = F().tbs; if (!b) return "";
  if (s === "err") return `<div class="tbb" data-k="${k}"><p class="low">${L("没读到任务，事情还在照常办。", "Couldn't read the tasks. The work goes on.")}</p><div style="margin-top:8px">${bt(L("再读一次", "Try again"), "set", "tbs=", "s")}</div></div>`;
  const past = b.past || [], open = F().fo?.past;
  return `<div class="tbb ${s === "off" ? "off" : ""}" data-k="${k}">${s === "off" ? `<p class="low xs" style="margin:0 0 8px">${L("断线了，这是 14:32 的样子", "Offline. This is how it stood at 14:32")}</p>` : ""}${past.length ? (open ? past.map(x => LN(k, x, 0)).join("") : `<button class="ln ok" data-id="past" style="--d:0" data-a="tbfold" data-v="${k}|past" aria-expanded="false"><span class="mk ok">${I("check")}</span><span class="n el">${L(`之前办完 ${past.length} 件`, `${past.length} done earlier`, `完了済み ${past.length}件`)}</span></button>`) : ""}${b.items.map(x => LN(k, x, 0)).join("")}</div>`;
}
A.tbfold = v => { const [k, id] = v.split("|"), r = tbFind(k, id); const f = (F().fo ||= {}); f[id] = id in f ? !f[id] : r ? !(lit(r.x) && r.x.c) : true; draw(); };

/* ---- 标签：开在这条对话自己的标题栏里 ---- */
const tk = k => (F().tbt ||= {})[k] || [], tc = k => (F().tbc ||= {})[k] || "", subKey = k => (tc(k) && tc(k) !== "~" ? k + "#" + tc(k) : k);
const goSub = (k, id) => { tk(k); tc(k); if (id && !tk(k).includes(id)) F().tbt[k] = [...tk(k), id].slice(-4); F().tbc[k] = id; draw(); const b = $(`[data-vt="${k}"] .sc`); if (b) b.scrollTop = b.scrollHeight; };
A.vt = v => { const [k, id] = v.split("|"); goSub(k, id); };
A.vtx = v => { const [k, id] = v.split("|"), l = tk(k), i = l.indexOf(id); F().tbt[k] = l.filter(x => x !== id); goSub(k, tc(k) === id ? F().tbt[k][Math.max(0, i - 1)] || "" : tc(k)); };
/* 点一件：等你的去原来那张卡；别的都在这条对话里打开 */
A.tb = v => {
  const [k, id] = v.split("|"), { x } = tbFind(k, id);
  if (x.s === "you") { const c = $(`[data-vt="${k}"] [data-ask="${x.id}"]`) || (showing(k) && $(`.paper[data-id="${k}"] .stp .card`)); if (c) { c.scrollIntoView({ block: "center", behavior: still() ? "auto" : "smooth" }); c.animate([{ boxShadow: "0 0 0 2px var(--dot)" }, { boxShadow: "0 0 0 2px transparent" }], 1300); return; } if (tc(k)) { goSub(k, ""); if (x.ask) return A.tb(v); } if (x.dec) return A.tocard(x.dec); return; }
  if (!showing(k) || !meta(k).self) { if (!showing("chat")) S.conv = true; } goSub(k, id);
};
const VT = (k, main) => `<span class="vts" role="tablist">${[["", main], ...tk(k).map(id => [id, id === "~" ? L("任务", "Tasks") : tbFind(k, id)?.x.n || ""])].map(([id, n]) => `<span class="vt ${tc(k) === id ? "on" : ""}"><button role="tab" class="el" aria-selected="${tc(k) === id}" data-a="vt" data-v="${k}|${id}" title="${esc(n)}">${n}</button>${id ? `<button class="vx" data-a="vtx" data-v="${k}|${id}" aria-label="${L("关掉", "Close")} ${esc(n)}">${I("x")}</button>` : ""}</span>`).join("")}</span>`;
/* 开着一件时，下面说话就是对它说，底栏不变高 */
const subOf = k => (tc(k) && tc(k) !== "~" ? tbFind(k, tc(k))?.x : null);
/* 建议跟着开着的那件换，行数不变，点开时整块不跳 */
const SUBH = k => { const x = subOf(k); return x.s === "ok" ? [L("说说你是怎么办的", "Walk me through it"), L("再办一次", "Do it again")] : x.cmd ? [L("跑完告诉我", "Tell me when it finishes"), L("换个办法", "Try another way")] : [L("办完先给我看", "Show me before you finish"), L("简单一点", "Keep it simpler")]; };
/* 路径：从这条对话一级级走到这件事。能点的是有自己过程的那几级 */
const PTH = (k, f) => { const { x, up } = f, done = { ok: L("办完", "Done"), you: L("等你", "Waiting for you"), bad: L("没成", "Failed"), hold: L("停着", "Paused"), skip: L("跳过", "Skipped"), chk: L("在核对", "Checking") }[x.s], when = done || x.r || L("在办", "Running"); return `<nav class="pth" aria-label="${L("路径", "Path")}"><button class="el" data-a="vt" data-v="${k}|">${meta(k).t}</button>${up.map(u => `<i>/</i>${u.ph ? `<span class="el">${u.n}</span>` : `<button class="el" data-a="vt" data-v="${k}|${u.id}">${u.n}</button>`}`).join("")}<i>/</i><span class="el on" aria-current="page">${x.n}</span><span class="sp"></span><span class="who-t num">${WHOS()[x.w][0]}<span class="hidn"> · ${when}</span></span>${x.s === "run" || x.s === "hold" ? bt(x.s === "hold" ? L("继续", "Resume") : L("停", "Stop"), "tbstop", x.id, "s q") : ""}${x.code ? bt(L("在 Coding 里打开", "Open in Coding"), "tbcode", "", "s") : ""}</nav>`; };
A.tbcode = () => { S.conv = false; beside("code:signup"); };

/* ---- 过程：交给它的话、它做的、它说的 ---- */
let ST = ""; /* 停着时，过程里那一步也停 */
const stps = l => `<div class="tps">${l.map(([s, t]) => [s === "run" && ST === "hold" ? ST : s, t]).map(([s, t]) => `<div class="tp ${s}">${mk({ s, w: 3 }, 0, 1)}<span>${t}</span></div>`).join("")}</div>`;
const handed = (k, x, t) => `<div class="mh">${meta(k).self ? L("开发者交给", "Developer to ") : L("助理交给", "Assistant to ")}${meta(k).self && x.w === 3 ? L("另一个开发者", "another developer") : x.w ? WHOS()[x.w][0] : meta(k).self ? L("助理", "the Assistant") : L("自己", "itself")}</div><div class="me">${t}</div>`;
const said = (x, h, live) => `<div class="an">${who(x.w)}<span class="b">${WHOS()[x.w][0]}</span><div class="ans">${h}${live && x.s === "run" ? `<span class="crt"></span>` : ""}</div></div>`;
const term = (c, o, s, end) => `<div class="tm"><div class="c"><span>$</span>${esc(c)}</div>${o.map(([t, w]) => `<div class="${w || ""}">${t}</div>`).join("")}${s === "run" ? `<div><span class="crt"></span></div>` : ""}</div><div class="fx low sm">${mk({ s, w: 3 }, 0, 1)}${end}</div>`;
const RECS = {
  g6: (k, x) => handed(k, x, x.q) + said(x, x.s === "chk" ? stps([["ok", L("发给了 18 位志愿者", "Sent to the 18 volunteers")], ["run", L("断线了，在核对发出去没有", "The connection dropped. Checking whether it went out")]]) + L("核对完再说结果，不会重发一遍。", "I will report once it is checked. Nothing is sent twice.") : x.s === "ok" ? x.a : L("在发，先发还没回的 2 位。", "Sending, starting with the 2 who have not replied.")),
  g3: (k, x) => handed(k, x, L("照新的入场时间，写一条给志愿者的提醒。短、直接，别超过三句。", "Write the volunteers a reminder with the new entry time. Short and direct, three sentences at most.")) + said(x, stps([["ok", L("读了周六入场指引", "Read the Saturday entry guide")], ["ok", L("看了上次发的提醒", "Looked at the last reminder")]]) + (x.s === "ok" ? L("周六改从东门进，18:00 集合，比原来早半小时。雨天照常。到了找门口穿蓝背心的人签到。", "On Saturday come in by the east gate. Meet at 18:00, half an hour earlier than planned. Rain or shine. Sign in with the person in the blue vest.") : L("周六改从东门进，18:00 集合，比原来早半小时。雨天照常。到了找", "On Saturday come in by the east gate. Meet at 18:00, half an hour earlier than planned. Rain or shine. Sign in with")), 1),
  g4: (k, x) => `<p class="low">${L("发之前先看一遍手机号能不能收到，用脚本跑。", "Before sending, a script checks that the numbers can receive messages.")}</p>` + term("python tools/check_phones.py volunteers.csv", [[L("读到 18 个号码", "18 numbers read")], [L("1–6    正常", "1–6    fine")], [L("7      少一位，按报名表补上了", "7      one digit short, fixed from the signup table")], ...(x.s === "bad" ? [[L("错误：volunteers.csv 第 12 行读不了", "error: can't read line 12 of volunteers.csv"), "e"]] : [[L("8–11   正常", "8–11   fine")], ...(x.s === "ok" ? [[L("12–18  正常", "12–18  fine")], [L("18 个都能收到", "All 18 can receive messages")]] : [[L("12     在查", "12     checking")]])])], x.s, x.s === "ok" ? L("跑完了，用了 12 秒", "Finished in 12 s") : x.s === "bad" ? L("停在第 12 行，跑了 7 秒", "Stopped at line 12 after 7 s") : L("跑了 7 秒", "7 s so far")) + (x.s === "bad" ? said({ ...x, s: "ok" }, L("第 12 行是手写的备注，不是号码。跳过它重跑一次就行。", "Line 12 is a handwritten note, not a number. I'll skip it and run again.")) : ""),
  g5: (k, x) => handed(k, x, L("入口改到东门、18:30 开放。把报名页上写着旧入口的地方都改掉。", "Entry moves to the east gate from 18:30. Change everywhere the signup page shows the old gate.")) + said(x, stps([["ok", L("找到 2 处还写着南门", "Found 2 places that still say south gate")], [after(3, "ok", "run"), L("改报名页和确认短信", "Changing the page and the text message")]]) + `<div class="tm"><div class="d">- ${L("南门入场，19:00 开放", "South gate, from 19:00")}</div><div class="a">+ ${L("东门入场，18:30 开放", "East gate, from 18:30")}</div></div>` + (x.s === "ok" ? L("两处都改好了，手机上一行放得下。", "Both are changed, and it fits on one line on a phone.") : L("报名页改好了，短信里那句还在改。", "The page is done. I'm on the text message now."))),
  g5b: (k, x) => handed(k, x, L("改报名页顶部和确认短信里的入口。", "Change the gate at the top of the page and in the confirmation text.")) + said(x, stps([["ok", "signup/header.tsx"], [x.s === "ok" ? "ok" : "run", "messages/confirm.ts"]]) + (x.s === "ok" ? L("两处都改好了。", "Both are done.") : L("短信有长度限制，我把「开放」删掉，留时间和东门。", "The message has a length limit, so I'm dropping “open” and keeping the time and the gate"))),
  c5: (k, x) => handed(k, x, L("补上满员时的用例，14 种情况。", "Add the tests for a full session, 14 cases.")) + said(x, stps([["ok", L("写了 14 个用例", "Wrote 14 tests")], [x.s === "ok" ? "ok" : "run", x.s === "ok" ? L("14 个都过了", "All 14 pass") : L("过了 12 个，还有 2 个在改", "12 pass, fixing the other 2")]]) + (x.s === "ok" ? L("满员、退订、同时抢最后一位都补上了。", "Full, cancelled, and two people taking the last seat are all covered.") : L("两个没过的都是同一个原因：满员提示比名额先更新。我把顺序换过来", "Both failures share one cause: the full notice updates before the seats do. I'm swapping the order"))),
  c4: (k, x) => term("pnpm add date-fns zod", [[L("只装进这个仓库", "Into this repository only")], ["+ date-fns 4.1.0"], ["+ zod 4.0.5"]], x.s, L("装好了，用了 6 秒", "Installed in 6 s")),
  c7: (k, x) => term("pnpm test", [["signup/picker.test.ts      14"], ["signup/confirm.test.ts      9"], ["sessions.test.ts           22"]], x.s, x.s === "ok" ? L("45 个都过了，用了 52 秒", "All 45 passed in 52 s") : L("跑了 40 秒", "40 s so far")),
  b4c: (k, x) => term("pnpm test migrations", [[L("过了  旧表 → 新表", "pass  old → new table")], [L("过了  没有场次的旧数据", "pass  rows without a session")], [L("过了  同一人报两场", "pass  one person, two shows")], [L("在跑  退订后再报", "run   cancel, then sign up again")]], x.s, L("12/14，跑了 38 秒", "12 of 14, 38 s so far"))
};
const REC = (k, f) => { const { x } = f; ST = x.s; const own = (S.msgs[subKey(k)] || []).length ? msgs(subKey(k)) : ""; return `<div class="th">${RECS[x.id] ? RECS[x.id](k, x) : handed(k, x, x.q || x.n + L("。", ".")) + said(x, (x.p ? stps(x.p) : "") + (x.s === "ok" || !x.p ? x.a || "" : x.a || ""), !x.p)}${own}</div>`; };

/* 对话套上标签。没开过任务时，标题栏和原来一模一样 */
function SUB(k, html) {
  if (!tk(k).length) return html.replace("<header class=\"hd\"", `<header data-vh class="hd"`);
  const cut = html.indexOf("</header>") + 9, id = tc(k), f = id && id !== "~" ? tbFind(k, id) : null;
  let head = html.slice(0, cut); const tabs = VT(k, L("对话", "Conversation"));
  head = /<span class="tt el">/.test(head) ? head.replace(/<span class="tt el">.*?<\/span>/, tabs) : head.replace(/<span class="low sm el">.*?<\/span>/, tabs);
  return head.replace('class="hd"', 'class="hd tabbed"') + (id === "~" ? `<div class="sc"><div class="th" style="gap:0">${BOARD(k)}</div></div>` : f ? PTH(k, f) + `<div class="sc">${REC(k, f)}</div>` : html.slice(cut));
}
/* 板没地方放时，对话末尾留一句在办什么，点它看板 */
const NOW = k => { const l = tbLive(k), n = l.length; return tbOf(k) && n && F().tbs !== "err" ? `<button class="now" data-a="vt" data-v="${k}|~">${mk(l[0])}<span class="el">${l[0].n}</span><span class="low nw">${n > 1 ? L(`还有 ${n - 1} 件在办`, `and ${n - 1} more`) : ""}</span>${I("chev")}</button>` : ""; };
{
  const r0 = REG.chat.render; REG.chat.render = id => { const k = S.last, free = CX.place === "conv" ? !S.tbw : !isUp("board"); return SUB(k, r0(id).replace(/<\/div><\/div>$/, (free ? NOW(k) : "") + "</div></div>")); };
  const r1 = REG["code:signup"].render; REG["code:signup"].render = id => SUB(id, r1(id));
}
REG["code:big"] = {
  meta: () => ({ t: L("报名系统换新", "Rebuild signups"), i: "code", list: "coding", sub: "riverside/web · main", self: 1, busy: 1 }),
  render: id => SUB(id, `${hd(id, TBB())}<div class="sc"><div class="th"><div class="me">${L("把报名系统换成按场次的，旧数据别丢，这周内上线。", "Rebuild signups around sessions. Keep the old data, and ship this week.")}</div>${says(3, L("先摸清现状、定了方案，现在在搭骨架。骨架搭好之前，旧页面照常能报名。", "I've mapped what's there and settled the approach, and now I'm building the skeleton. The old page keeps taking signups until it's ready."))}${F().keep ? `<div class="fx low">${st("ok")}${L("退订的名额留 ", "Cancelled seats are held for ")}${F().keep}</div>` : `<div class="card" data-ask="b6"><div class="q">${L("有人退订后，名额给候补留多久？", "After a cancellation, how long is the seat held for the waiting list?")}</div><p class="low" style="margin-top:4px">${L("别的照常在办，只有候补提醒等这个。", "Everything else carries on. Only the waitlist alerts depend on it.")}</p><div class="fx wrap" style="margin-top:14px">${[L("2 小时", "2 hours"), L("1 天", "1 day")].map((t, i) => bt(t, "set", "keep=" + t, i ? "" : "p")).join("")}</div></div>`}${msgs(id)}</div></div>`)
};
const TBB = () => ib("rows", L("任务", "Tasks"), "rail", "board", isUp("board") ? "on" : "", `aria-pressed="${isUp("board")}"`);
/* Coding：右边那一列里的一块，撑满高度。跟着最近看的那条对话走 */
REG.board = { meta: () => ({ t: L("任务", "Tasks"), place: "side" }), render: id => { const k = TB[scope()] ? scope() : "code:signup"; return `${hd(id)}<div class="sc">${BOARD(k)}</div>`; } };
/* 助理：对话框旁边并排的一块。没有任务时只有信息 */
INFO = function () {
  const b = tbOf(S.last), t = b ? S.inf || "run" : "info", k = (a, x) => `<div class="kv"><span>${a}</span>${x}</div>`, sw3 = [["run", L("任务", "Tasks")], ["info", L("信息", "Info")]].filter(([v]) => b || v === "info");
  return `<header class="hd"><span class="vts">${sw3.map(([v, n]) => `<span class="vt pl0 ${t === v ? "on" : ""}"><button data-a="inf" data-v="${v}" aria-pressed="${t === v}">${n}</button></span>`).join("")}</span></header><div class="sc">${t === "run" ? BOARD(S.last) : k(L("带着", "With"), `<span class="el">${meta(S.last).t}</span>`) + k(L("放在", "In"), `<span class="el">${WS()[S.m].t}</span>`) + k(L("参考的记忆", "Memory used"), `<button class="tok" style="font-weight:500" data-a="open" data-v="memused">${F().inc && F().inold ? L("没用", "none", "なし") : L("2 条", "2 items")}</button>`) + k(L("每步先问我", "Ask at each step"), SW("ask", L("每步先问我", "Ask at each step"))) + k(L("一直办到完", "Run until done"), SW("ag", L("一直办到完", "Run until done"))) + k(L("无痕", "Incognito"), SW("inc", L("无痕", "Incognito"))) + (F().inc ? k(L("这次也别用以前的记忆", "Skip earlier memory too", "以前のメモリも使わない"), SW("inold", L("这次也别用以前的记忆", "Skip earlier memory too", "以前のメモリも使わない"))) : "")}</div>`;
};

/* ---- 动：办完的沉下去，轮到的亮起来；当前那个蓝点自己滑过去 ---- */
const tbWas = new Map(), ease = "cubic-bezier(.2,.8,.2,1)";
function tbMove() {
  $$(".tbb").forEach(b => {
    const k = b.dataset.k, was = tbWas.get(k), now = { cur: null, at: {} }, o = b.getBoundingClientRect().top;
    $$(".ln", b).forEach(l => {
      const id = l.dataset.id, y = l.getBoundingClientRect().top - o, s = [...l.classList].find(c => ["ok", "run", "you", "bad", "hold", "skip", "chk", "no"].includes(c)); now.at[id] = { y, s }; if (l.classList.contains("cur")) now.cur = y; if (!was || still()) return;
      const p = was.at[id]; if (!p) return void l.animate([{ opacity: 0, transform: "translateY(-5px)" }, { opacity: 1, transform: "none" }], { duration: 200, easing: ease });
      if (Math.abs(p.y - y) > 1) l.animate([{ transform: `translateY(${p.y - y}px)` }, { transform: "none" }], { duration: 260, easing: ease });
      if (p.s !== s) { l.animate([{ color: getComputedStyle(b).getPropertyValue(s === "ok" ? "--ink" : "--low") }, { color: getComputedStyle(l).color }], { duration: 620, easing: "ease-out" }); $(".mk", l)?.animate([{ transform: "scale(.5)", opacity: 0 }, { transform: "scale(1)", opacity: 1 }], { duration: 280, easing: ease }); }
    });
    const c = $(".ln.cur", b); if (c && was && was.cur != null && Math.abs(was.cur - now.cur) > 1 && !still()) c.animate([{ transform: `translateY(${was.cur - now.cur}px)` }, { transform: "none" }], { duration: 240, easing: ease, pseudoElement: "::before" });
    /* 长的板先滚到正在办的地方 */
    if (!was) { const sc = b.closest(".sc"), r = $(".ln.run:not(.ph)", b); if (sc && r && sc.scrollHeight > sc.clientHeight + 4) sc.scrollTop = Math.max(0, r.offsetTop - sc.clientHeight * .4); }
    tbWas.set(k, now);
  });
  if (!$(".tbb")) tbWas.clear();
  const g6 = tbOf(S.last)?.items.find(x => x.id === "g6"); if (g6?.s === "run" && !still() && !tbMove.t) tbMove.t = setTimeout(() => { tbMove.t = 0; F().sent = 1; draw(); }, 2600);
}
{ const d0 = draw; draw = function () { d0(); tbMove(); }; const t0 = talk; talk = function () { t0(); tbMove(); }; }

/* ---- 屏 ---- */
const tb0 = (o = {}) => { clearInterval(tb0.t); Object.assign(F(), { tbt: {}, tbc: {}, fo: {}, tick: 0, sent: 0, tbs: "", stop: {}, nob: 0, keep: "", ...o }); };
const tbG = (o, id, p) => { delete S.done.guide; S.done.npm = 0; tb0(o); chatAt({}, "doc:guide", p || {}); if (id) goSub("doc:guide", id); };
const tbC = (o, id, p = {}) => { S.done.npm = 0; tb0(); codeAt(o || {}, { side: "board", ...p }); if (id) goSub(p.c || "code:signup", id); };
const tbPlay = max => { if (still()) return; const b = S.bat; tb0.t = setInterval(() => { if (S.bat !== b || tick() >= max) return clearInterval(tb0.t); F().tick = tick() + 1; draw(); }, 2300); };
batch("91-2T", () => ({ n: L("任务板", "Task board"), s: [
  ["tb", L("助理", "Assistant"), L("板在对话旁边。一行一件，灰的办完，深的在办，橙点等你", "Beside the conversation. Grey is done, dark is under way, an orange dot waits for you"), () => tbG()],
  ["tb-live", L("自己往前走", "Moving along"), L("办完的沉下去，下一件亮起来；不弹、不闪", "Finished lines settle, the next one lights up"), () => { tbG(); tbPlay(4); }],
  ["tb-talk", L("点开：一段对话", "Open: a conversation"), L("交给它的话、它做的、它正在写的；在下面说话就是对它说", "What it was asked, what it did, what it is writing. Type to speak to it"), () => tbG({}, "g3")],
  ["tb-run", L("点开：一段脚本", "Open: a script"), L("命令、输出、跑了多久", "The command, its output, and how long"), () => tbG({}, "g4")],
  ["tb-code", L("点开：交给了 Coding", "Open: handed to Coding"), L("先在这里看；要动手再放到右边分屏", "Look at it here first. Open Coding beside it when you need to"), () => tbG({}, "g5")],
  ["tb-split", L("在 Coding 里打开", "Open in Coding"), L("分屏打开同一段", "The same work, in a split"), () => { tbG({}, "g5"); A.tbcode(); }],
  ["tb-deep", L("下一级", "One level down"), L("左上角是路径，哪一级都能点回去", "The path is at the top left. Any level takes you back"), () => { tbG({}, "g5"); goSub("doc:guide", "g5b"); }],
  ["tb-coding", L("Coding", "Coding"), L("右边那一列，撑满高度", "In the right column, full height"), () => tbC()],
  ["tb-coding-open", L("Coding 里点开一件", "Open one in Coding"), L("一样的标签、一样的路径", "Same tabs, same path"), () => tbC({}, "c5")],
  ["tb-you", L("有一件等你", "One waits for you"), L("点它就到原来那张卡，板上不放按钮", "Takes you to its card. No buttons on the board"), () => { tbC(); delete S.done.npm; draw(); }],
  ["tb-long", L("很长的任务", "A long job"), L("三十件、三层：只展开在办的那段，别的各收成一行", "Thirty tasks, three levels. Only the part under way is open"), () => tbC({}, "", { c: "code:big" })],
  ["tb-long-deep", L("很长，再点进去", "Long, and deeper"), L("四级路径", "A four-level path"), () => tbC({}, "b4c", { c: "code:big" })],
  ["tb-none", L("只是问答", "Just a question"), L("没拆出任务就没有板", "No tasks, no board"), () => { tb0(); chatAt({ cv: "card", txt: 1 }, "data:signup"); }],
  ["tb-narrow", L("旁边放不下", "No room beside"), L("对话末尾留一句在办什么，点它看板", "One line at the end of the conversation leads to it"), () => tbG({}, "", { side: "shelf" })],
  ["tb-tab", L("放不下，点开以后", "No room, opened"), L("板自己占一个标签", "The board takes a tab"), () => tbG({}, "~", { side: "shelf" })],
  ["tb-bad", L("有一件没成", "One failed"), L("说停在哪；它接着怎么办在它自己的过程里", "Says where it stopped. What it does next is in its own record"), () => tbG({ tbs: "bad" }, "g4")],
  ["tb-odd", L("跳过和在核对", "Skipped, and checking"), L("结果不明的写「在核对」，核对完原位更新，不会重做", "An unclear result says checking, then updates in place. Nothing runs twice"), () => { tbG({ tbs: "odd" }); S.done.guide = 0; draw(); }],
  ["tb-off", L("断线", "Offline"), L("留着断线前的样子，不转了", "Keeps the last state and stops spinning"), () => tbG({ tbs: "off" })],
  ["tb-err", L("没读到", "Couldn't read"), L("事情照常办，只是板没读到", "The work goes on. Only the board is missing"), () => tbG({ tbs: "err" })]
] }));
