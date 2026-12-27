/* 117-2 助理团（2026-12-27 简化版）：对话始终由助理负责。@ 谁，助理就转交给谁；任务板写明每件由谁负责。
   办完先回到助理，核对过再告诉你。改了什么、为什么写在 README「117-2 怎么做」。全部是模拟数据。 */
const CD = 4, ZM = 5, T2 = () => F().t2 || null, t2p = id => T2()?.ps.find(p => p.id === id), t2nm = w => WHOS()[w][0];
const t2short = v => { const s = v.replace(/^[\s，,。]+/, "").split(/[。！？!?\n]|\.(\s|$)/)[0].replace(/[\s，,、]+$/, ""); return s.length > 18 ? s.slice(0, 17) + "…" : s; };
/* 拉丁字母的名字两边空一格，中文名不空 */
const t2sp = n => /[a-z]$/i.test(n) ? n + " " : n;
/* 只重画对话和底栏，后面那一页不动 */
const t2re = () => { if (showing("chat")) draw(); else { foot(); talk(); } const b = $("#cv .ct .sc") || $('.paper[data-id="chat"] .ct .sc'); if (b) b.scrollTop = b.scrollHeight; };
const t2in = (ms, f) => { const me = T2(); setTimeout(() => { if (T2() === me) { f(); t2re(); } }, still() ? 0 : ms); };

/* ---- @：一张名单，选了就写进这句话里。角色和插件一样用 ---- */
const T2LOOK = () => L("只看不改", "look only", "見るだけ");
const T2WHO = () => [[CD, L("在代码仓库里改", "works in the repository", "リポジトリで作業")], [CD, L("不动文件", "changes nothing", "変更しない"), 1], ...[1, 2, 3].map(i => [i, ROLES()[i][1]]), [ZM, T2()?.zm ? L("配字幕", "subtitles", "字幕") : L("还没有模型", "no model yet", "モデル未設定")]];
{
  const m0 = mention; mention = function (t) {
    if (!T2() || !t || t.k !== "@" || subOf(T2().k)) return m0(t);
    $("#mn")?.remove(); const has = s => s.toLowerCase().includes(t.q);
    const o = [...T2WHO().map(([who, r, look]) => ({ n: t2nm(who) + (look ? " · " + T2LOOK() : ""), r, who, at: 1, g: 1 })), ...THINGS().filter(x => !S.att.some(a => a.n === x.n)).slice(0, t.q ? 4 : 2).map(x => ({ ...x, r: "", att: 1, g: 2 }))].filter(x => has(x.n));
    if (!o.length) { S.mn = null; return; }
    S.mn = { t, o, i: S.mn && S.mn.t.k === "@" ? Math.min(S.mn.i, o.length - 1) : 0 }; const b = box(); let g = 0;
    $(".app").insertAdjacentHTML("beforeend", `<div class="menu" id="mn" role="listbox" aria-label="${L("交给谁", "Hand to", "任せる相手")}" style="left:${b.l}px;bottom:${b.b + 9}px;width:${Math.min(320, b.w)}px">${o.map((x, i) => { const h = x.g !== g ? gh(x.g === 1 ? L("让助理交给", "The Assistant hands it to", "アシスタントから任せる") : L("带上", "Bring along", "添える")) : ""; g = x.g; return h + rw({ ...x, a: "pick", v: i, x: `role="option" aria-selected="${i === S.mn.i}" id="mn${i}"` }); }).join("")}</div>`);
    $("#say").setAttribute("aria-activedescendant", "mn" + S.mn.i);
  };
  const p0 = pick; pick = function (i) {
    const x = S.mn?.o[i]; if (!T2() || !x?.at) return p0(i);
    const { t } = S.mn, ta = $("#say"), rest = ta.value.slice(t.e), put = "@" + x.n + (/^\s/.test(rest) ? "" : " "); $("#mn")?.remove(); S.mn = null;
    ta.value = ta.value.slice(0, t.s) + put + rest; foot(); ta.focus(); const at = t.s + x.n.length + 2; ta.setSelectionRange(at, at);
  };
  const f0 = foot; foot = function () {
    f0(); const t = T2(), k = convOf(scope() || ""); if (!t || k !== t.k || S.rec || subOf(k)) return;
    $("#say").placeholder = kind() === "phone" ? L("跟助理说，@ 交给别人", "Tell the Assistant, @ to hand over", "アシスタントに伝える（@ で任せる）") : L("跟助理说，@ 谁就交给谁，/ 命令", "Tell the Assistant, @ to hand over", "アシスタントに伝える（@ で任せる）"); grow();
  };
}

/* ---- 发出去：助理先读，再转交；任务板多一步 ---- */
const t2add = (w, said, o = {}) => { const t = T2(), id = "p" + (t.ps.length + 1), p = { id, w, said, n: t2short(said), s: "run", g: 0, ...o }; t.ps.push(p); RECS[id] = T2REC; return p; };
const T2N = () => L("报名页加场次选择", "Add a session picker", "回の選択を追加");
const t2go = p => {
  const me = p.go = (p.go || 0) + 1, on = f => () => { if (p.go === me && p.s === "run" && !F().stop?.[p.id]) f(); };
  if (p.kind === "pick" && !p.dep) { t2in(1600, on(() => { p.g = 1; })); return t2in(3200, on(() => { p.s = "you"; })); }
  t2in(1400, on(() => { p.g = 2; })); t2in(3200, on(() => { p.s = "ok"; t2in(1500, () => { p.chk = 1; }); }));
};
/* 停了再继续，从停下的地方往下走 */
{ const s0 = A.tbstop; A.tbstop = id => { s0(id); const p = t2p(id); if (p && !F().stop[id]) t2go(p); }; }
{
  const s0 = send; send = function (text) {
    const t = T2(); if (!t || convOf(scope() || "") !== t.k || subOf(t.k)) return s0(text);
    const v = (text ?? $("#say").value).trim(); if (!v) return;
    /* 一句话里 @ 了几个，就转交几件。步骤名取各自那段；交过去的是整句原话 */
    const hit = [1, 2, 3, CD, ZM].map(w => [w, v.indexOf("@" + t2nm(w))]).filter(x => x[1] >= 0).sort((a, b) => a[1] - b[1]);
    const jobs = hit.map(([w, i], n) => [w, v.slice(i + t2nm(w).length + 1, hit[n + 1]?.[1]).trim() || v.slice(0, i).trim()]), m = { me: v, att: S.att.slice(), st: "read", ids: [] }, last = t.ps.at(-1); t.m.push(m);
    $("#say").value = ""; $("#mn")?.remove(); Object.assign(S, { when: "now", tag: null, att: [], grown: false, mn: null, pop: null }); if (!showing("chat")) S.conv = true; t2re(); $("#say").focus();
    t2in(1100, () => {
      m.st = "sent"; if (!jobs.length && last?.chk) { jobs.push([last.w, v]); m.more = 1; }
      const now = !hit.length && !jobs.length && t.ps.findLast(p => ["run", "you"].includes(p.s) && !p.own); if (now) { m.live = now.id; (now.x ||= []).push(v); return; }
      jobs.forEach(([w, part]) => { if (w === ZM && !t.zm) return void (m.cant = part, m.cantw = { whole: v, others: jobs.filter(j => j[0] !== w).map(j => t2nm(j[0])) }); const look = w === CD && part.startsWith("· " + T2LOOK()), said = look ? part.slice(T2LOOK().length + 2).trim() : part, whole = { whole: v, others: jobs.filter(j => j[0] !== w).map(j => t2nm(j[0])), look }; const p = t2add(w, said, !look && /场次选择|session picker|回の選択/i.test(said) ? { kind: "pick", n: T2N(), ...whole } : { more: m.more, ...whole }); m.ids.push(p.id); t2go(p); });
    });
  };
}

/* 它有事要你定：和别处的待确认是同一件，状态圆也算它 */
DEC.push({
  id: "t2dep", i: "code", undo: false, open: "doc:guide", when: () => !!T2()?.ps.some(p => p.s === "you"),
  from: () => "Coding · " + T2N(),
  q: () => L("让它下载 2 个依赖？", "Let it download 2 packages?", "パッケージを 2 件入れてもよいですか？"),
  body: () => `<p class="low" style="margin-top:4px">${L("date-fns、zod。只装进这个仓库，碰不到别的文件。", "date-fns and zod. This repository only, nothing else is touched.", "date-fns と zod。このリポジトリだけに入れ、ほかのファイルには触れません。")}</p>`,
  opts: [
    { t: () => L("仅本次允许", "Just this time", "今回のみ許可"), then: () => L("在装依赖，接着补用例", "Installing, then tests", "インストール後、テストを追加します"), run: () => t2yes(1) },
    { t: () => L("始终允许", "Always allow", "今後も許可"), then: () => L("在装依赖。在「权限与授权」里能撤销", "Installing. Undo it any time in Permissions", "インストール中。「権限」でいつでも取り消せます"), run: () => t2yes(1) },
    { t: () => L("换个办法", "Find another way", "別の方法で"), then: () => L("不装依赖，用现有的写", "Using what is there", "今あるもので書きます"), run: () => t2yes(2) }
  ]
});
const t2yes = d => { const p = T2()?.ps.find(p => p.s === "you"); if (!p) return; Object.assign(p, { dep: d, g: 2, s: "run" }); t2go(p); };
const T2ASK = p => { const d = DEC.find(x => x.id === "t2dep"); return `<div class="card" data-ask="${p.id}"><div class="q">${d.q()}</div>${d.body()}<div class="fx wrap" style="margin-top:14px">${d.opts.map((o, i) => bt(`${o.t()}<kbd>${i + 1}</kbd>`, "decide", "t2dep|" + i, ["p", "", "q"][i])).join("")}</div></div>`; };
document.addEventListener("keydown", e => {
  if (S.pop || e.target.closest?.("input,textarea,[contenteditable=true]") || e.metaKey || e.ctrlKey || e.altKey || !/^[1-3]$/.test(e.key) || !T2()?.ps.some(p => p.s === "you") || !$('.cv:not([hidden]) .card[data-ask]')) return;
  e.preventDefault(); decide("t2dep", +e.key - 1);
}, true);

/* ---- 对话里只有助理在说；对方有事要问，才露一次面 ---- */
const t2end = p => p.kind === "pick" ? L("报名页能选场次了。我核对过：三场都能选，满员的变灰、选不了，手机上也放得下。", "People can now pick a session. I checked it: all three can be chosen, full ones are greyed out, and it fits on a phone.", "申込ページで回を選べるようになりました。確認済みです。3 回とも選べ、満席の回は選べず、スマホにも収まります。") : p.look ? L("看过了，没有动文件：慢在每次都把整张报名表读一遍，只读当前这一场大约能快一半。", "Looked into it, nothing changed: the whole signup table is read every time. Reading only the current show would roughly halve it.", "確認しました。ファイルは変更していません。毎回申込表全体を読んでいるのが原因で、表示中の回だけ読めば約半分になります。") : p.w === CD ? L("改好了，我核对过。", "Done, and I checked it.", "変更済みで、確認しました。") : p.own ? L("办好了。", "Done.", "完了しました。") : L(t2nm(p.w) + "办好了，我看过一遍。", `${p.w < CD ? "The " + t2nm(p.w).toLowerCase() : t2nm(p.w)} is done, and I've looked it over.`, t2nm(p.w) + "の作業が終わり、確認しました。");
const T2TEXT = () => L("周六从东门进，18:00 集合。找门口穿蓝背心的人签到。", "Come in by the east gate on Saturday and meet at 18:00. Sign in with the person in the blue vest.", "土曜は東門から入り、18:00 に集合。入口の青いベストの人に受付してください。");
const t2made = p => p.look || p.own ? "" : p.w !== CD ? p.w === 1 ? `<div class="box" style="margin-top:10px;padding:12px 14px">${T2TEXT()}</div>` : "" : `<div class="bd"><button class="cl" data-a="beside" data-v="code:signup">${I("code")}<span class="el">${L("报名页", "Signup page", "申込ページ")}</span><span class="x num">${p.kind === "pick" ? "+53 −7" : "+6 −2"}${I("chev")}</span></button></div>`;
const t2list = l => l.map(p => t2nm(p.w)).reduce((a, n) => a ? L(t2sp(a) + "和" + (/^[a-z]/i.test(n) ? " " : "") + n, a + " and " + n, t2sp(a) + "と " + n) : n, "");
const T2MSG = m => {
  const ps = m.ids.map(t2p), a = m.att || [], me = [1, 2, 3, CD, ZM].reduce((h, w) => h.replaceAll("@" + t2nm(w), `<b>@${t2nm(w)}</b>`), esc(m.me)), n = t2list(ps), j = t2sp(n), g = /^[a-z]/i.test(n) ? " " : "", own = ps.some(p => p.own);
  const r = m.st === "read" ? says(0, `<span class="low">${L("在看这句话", "Reading this", "内容を確認中")}<span class="crt"></span></span>`)
    : (ps.length && !own ? says(0, m.more ? L(`好，让${g}${j}接着改，改完我再核对。`, `Sure. I've asked ${n} to change it, and I'll check it again.`, `わかりました。${j}に続きを頼み、終わったら確認します。`) : L(`交给${g}${j}了。办完我核对一遍，再告诉你。`, `Handed to ${n}. I'll check the result and tell you.`, `${j}に任せました。終わったら確認して報告します。`)) : m.cant ? "" : m.live ? says(0, L(`${t2sp(t2nm(t2p(m.live).w))}正在做，这句马上转过去了。`, `${t2nm(t2p(m.live).w)} is working on it. I passed this on right away.`, `${t2sp(t2nm(t2p(m.live).w))}が作業中です。すぐに伝えました。`)) : says(0, L("好，我来办。", "On it.", "対応します。")))
    + (m.cant ? says(0, L("字幕台还没有模型，这件还没交出去。", "Subtitle Desk has no model yet, so this hasn't been handed over.", "字幕デスクにモデルが設定されていないため、まだ任せていません。"), `<div class="fx wrap" style="margin-top:10px">${bt(L("给它选模型", "Choose a model", "モデルを選ぶ"), "t2zm", "", "s p")}${bt(L("你来办", "You do it", "アシスタントに頼む"), "t2me", "", "s")}</div>`) : "");
  return `${a.length ? `<div class="mh">${a.map(x => `<span class="chip">${I(x.i)}<span class="el">${x.n}</span></span>`).join("")}</div>` : ""}<div class="me">${me}</div>${r}${ps.map(p => p.s === "you" ? `<div class="an">${who(p.w)}<span class="b">${t2nm(p.w)}</span><div class="ans">${L("有件事要你定。", "I need a decision from you.", "確認してほしいことがあります。")}${T2ASK(p)}</div></div>` : (p.dep ? `<div class="rc">${p.dep === 1 ? L("你同意了下载依赖", "You allowed the download", "ダウンロードを許可しました") : L("你让它换个办法", "You asked for another way", "別の方法を指定しました")}</div>` : "") + (p.s !== "ok" ? "" : p.chk || p.own ? says(0, t2end(p), t2made(p)) : says(0, `<span class="low">${L(`${t2sp(t2nm(p.w))}办完了，我在核对`, `${t2nm(p.w)} is finished. Checking it now`, `${t2sp(t2nm(p.w))}の作業が終わり、確認しています`)}<span class="crt"></span></span>`))).join("")}`;
};
A.t2zm = () => { const t = T2(), m = t.m.find(m => m.cant); t.zm = 1; const p = t2add(ZM, m.cant, m.cantw); m.ids.push(p.id); m.cant = ""; toast(L("字幕台能用了", "Subtitle Desk is ready", "字幕デスクが使えるようになりました")); t2go(p); t2re(); };
A.t2me = () => { const t = T2(), m = t.m.find(m => m.cant), p = t2add(0, m.cant, { own: 1 }); m.ids.push(p.id); m.cant = ""; t2go(p); t2re(); };

/* 点开那一步：和任务板上别的步骤是同一种页面。先是助理交代的话，里面有你的原话 */
const t2now = p => p.kind === "pick" ? [L("在读报名页和报名表", "Reading the signup page and table", "申込ページと申込表を確認中"), L("在改报名页", "Changing the signup page", "申込ページを変更中"), L("在补满员时的用例，12/14", "Adding tests for a full show, 12 of 14", "満席時のテストを追加中 12/14")][p.g] : [L("在看要做什么", "Looking at what is needed", "内容を確認中"), L("在做", "Working on it", "作業中"), L("在检查", "Checking", "確認中")][p.g];
const T2REC = (k, x) => {
  const p = t2p(x.id), s = p.s, end = s === "ok";
  const step = p.kind === "pick" ? [["ok", L("读了报名页和报名表", "Read the signup page and table", "申込ページと申込表を確認")], ...(p.g ? [[p.g === 1 && s === "run" ? "run" : "ok", p.g === 1 && s === "run" ? t2now(p) : L("改了 3 个文件", "Changed 3 files", "3 ファイルを変更")]] : []), ...(s === "you" ? [["you", L("下载 2 个依赖", "Download 2 packages", "パッケージを 2 件追加")]] : p.g > 1 ? [["ok", p.dep === 2 ? L("不装依赖，用现有的写", "No packages, using what is there", "追加せず、今あるもので実装") : L("下载了 2 个依赖", "Downloaded 2 packages", "パッケージを 2 件追加")], [end ? "ok" : "run", end ? L("补了满员时的用例，14 个都过", "Added tests for a full show, all 14 pass", "満席時のテスト 14 件がすべて成功") : t2now(p)]] : p.g ? [] : [["run", t2now(p)]])]
    : [[end ? "ok" : "run", end ? L("做完并检查了", "Done and checked", "作業と確認が完了") : t2now(p)]];
  const give = p.kind === "pick" ? L("场次和剩余位子在报名表里。做完要满足：三场都能选；满员的选不了；手机上一行放得下。", "Shows and seats left are in the signup table. Done means: all three can be picked, full ones can't, and it fits on a phone.", "回と残席は申込表にあります。条件：3 回とも選べる、満席は選べない、スマホで収まる。") : "";
  return `<div class="mh">${L("助理交给 ", "Assistant to ", "アシスタント → ")}${t2nm(p.w)}${who(p.w)}</div><div class="me"><span class="low sm">${L("你的原话", "Your words", "あなたの言葉")}</span><br>${esc(p.whole || p.said)}${p.others?.length ? `<br><span class="low sm" style="display:inline-block;margin-top:8px">${L("其中归你的", "Your part", "あなたの担当")}</span><br>${esc(p.said)}` : ""}${give ? `<br><span class="low sm" style="display:inline-block;margin-top:8px">${L("助理补充", "Added by the Assistant", "アシスタントの補足")}</span><br>${give}` : ""}</div>${said({ ...x, s: end ? "ok" : "run" }, stps(step) + (p.kind === "pick" && p.g ? `<div class="tm"><div class="d">- ${L("报名", "Sign up", "申し込む")}</div><div class="a">+ ${L("选一场：午后 14:00 · 黄昏 17:00 · 夜场 19:00（满）", "Pick a show: matinee 14:00 · dusk 17:00 · night 19:00 (full)", "回を選択：昼 14:00・夕方 17:00・夜 19:00（満席）")}</div></div>` : "") + (end ? L("做完了，交回给助理核对。", "Done. Back to the Assistant for a check.", "完了しました。アシスタントの確認に回します。") : ""))}${(p.x || []).map(v => `<div class="mh">${L("你的纠正，助理转来", "Your correction, passed on", "あなたの修正（アシスタント経由）")}</div><div class="me">${esc(v)}</div>`).join("")}`;
};

/* ---- 任务板：转交出去的，行尾写明由谁负责；没写的就是助理自己办 ---- */
{
  const g0 = TB["doc:guide"]; TB["doc:guide"] = () => {
    const b = g0(), t = T2(); if (!t || t.k !== "doc:guide") return b;
    const it = b.items.filter(x => x.id !== "g5"); it.splice(-1, 0, ...t.ps.map(p => T(p.id, p.s, p.w, p.n, { code: p.w === CD, r: p.g ? "" : L("刚开始", "just started", "開始直後") })));
    walk(it, x => { if (x.w) x.by = t2nm(x.w) + (t2p(x.id)?.look ? " · " + T2LOOK() : ""); }); return { ...b, items: it };
  };
  const b0 = BOARD; BOARD = function (k) {
    const t = T2(), h = b0(k); if (!t || t.k !== k || !t.goal) return h; const l = []; walk(tbOf(k).items, x => { if (!x.c && !["g1", "g2"].includes(x.id)) l.push(x); }); const ok = l.filter(x => x.s === "ok").length;
    return `<button class="t2gb" data-a="inf" data-v="info" title="${L("改完成条件", "Edit", "編集")}"><span class="low">${L("完成条件", "Completion criteria", "完了の条件")}</span><span class="num low">${ok}/${l.length}</span><span class="w">${esc(t.goal)}</span><span class="bar"><i style="width:${Math.round(ok / l.length * 100)}%"></i></span></button>${h}`;
  };
}

/* ---- 完成条件：信息栏里一行，可以不写 ---- */
document.addEventListener("input", e => { if (e.target.dataset.t2goal !== undefined) T2().goal = e.target.value.trim(); });
{
  const i0 = INFO; INFO = function () {
    const t = T2(), h = i0(); if (!t || S.last !== t.k || S.inf !== "info") return h;
    const kv = (a, x) => `<div class="kv"><span>${a}</span>${x}</div>`, name = L("每步执行前确认", "Confirm before each step", "手順ごとに確認");
    return h.slice(0, h.indexOf("</header>") + 9) + `<div class="sc"><label class="t2gi"><span class="low">${L("完成条件", "Completion criteria", "完了の条件")}</span><textarea class="tx" rows="2" data-t2goal placeholder="${L("办到什么样算完，可以不写", "What counts as done. Optional", "どうなれば完了か（任意）")}">${esc(t.goal || "")}</textarea></label>${kv(name, SW("ask", name))}${kv(L("无痕", "Incognito"), SW("inc", L("无痕", "Incognito")))}${kv(L("带着", "With"), `<span class="el">${meta(t.k).t}</span>`)}${kv(L("参考的记忆", "Memory used"), `<button class="tok" style="font-weight:500" data-a="open" data-v="memused">${L("2 条", "2 items")}</button>`)}</div>`;
  };
  const c0 = REG.chat.render; REG.chat.render = id => {
    const t = T2(); if (!t || S.last !== t.k) return c0(id);
    const top = `<div class="me">${L("把入场时间的变化写进指引，顺便告诉志愿者。", "Write the new entry time into the guide, and let the volunteers know.")}</div>${says(0, L("场地改从东门入场，早半小时。指引更新了，提醒交给编辑在写，我在核对手机号。", "Entry moves to the east gate, half an hour earlier. The guide is updated, the editor is on the reminder, and I'm checking the phone numbers.", "入場は東門に変わり、30 分早まります。案内は更新済みです。リマインダーは編集担当が書いていて、私は電話番号を確認しています。"))}`;
    const h = hd(id, `${ib("term", L("终端", "Terminal", "ターミナル"), "term", "")}${ib("branch", L("从这里分叉", "Fork from here"), "toast", L("分出一条新对话，原来的不动", "Forked. The original is untouched"))}`), free = CX.place === "conv" ? !S.tbw : !isUp("board");
    return SUB(t.k, `${h}<div class="sc"><div class="th">${top}${t.m.map(T2MSG).join("")}${free ? NOW(t.k) : ""}</div></div>`);
  };
}

/* ---- 屏 ---- */
/* 换到别的批次时，这一组的东西都收干净 */
{ const t0 = A.topic; A.topic = i => { if (T2()) { ["t2dep", "send", "guide"].forEach(x => delete S.done[x]); F().t2 = null; } t0(i); }; }
const t2At = (o = {}, p = {}) => { tb0(); delete S.done.t2dep; chatAt({ gs: "", gt: "", cont: "" }, "doc:guide", p); Object.assign(S.done, { guide: 0, send: 1 }); F().t2 = { k: "doc:guide", ps: [], m: [], ...o }; draw(); };
const T2Q = () => L("报名页加上场次选择，满员的不能选。", "Add a session picker to the signup page. Full shows can't be chosen.", "申込ページに回の選択を追加して。満席の回は選べないように。");
const t2job = (o = {}, x = {}) => { t2At(x); const p = t2add(CD, T2Q(), { kind: "pick", n: T2N(), g: 1, ...o }); T2().m.push({ me: "@Coding " + T2Q(), st: "sent", ids: [p.id] }); draw(); return p; };
batch("117-2", () => ({ n: L("助理团：@ 谁就交给谁", "@ someone to hand it over", "@ で任せる"), s: [
  ["t2-at", L("@ 一个人", "@ someone", "@ で選ぶ"), L("选 Coding，按发送，后面会自己往下走", "Choose Coding, press send, and the rest plays out", "Coding を選んで送信すると、この先が進みます"), () => { t2At(); setTimeout(() => type("@ " + T2Q(), 1), 40); }],
  ["t2-to", L("助理转交", "Handed over", "アシスタントが引き渡す"), L("任务板多一步，行尾写明由谁负责；没写的是助理自己办", "The board gains a step naming who has it. No name means the Assistant", "ボードに手順が増え、担当者名が付く。名前なしはアシスタント"), () => { t2job(); }],
  ["t2-ask", L("对方有事要问", "It has a question", "確認が必要"), L("就在这段对话里答，按 1、2、3 也行", "Answer right here, or press 1, 2 or 3", "この会話で回答。1・2・3 キーでも可"), () => { t2job({ s: "you" }); }],
  ["t2-page", L("想看过程", "See how it goes", "過程を見る"), L("点开那一步：交代了什么、做到哪、能停", "Open the step: what was asked, how far it is, and a way to stop it", "手順を開く：依頼内容、進み具合、停止"), () => { const p = t2job({ g: 2, dep: 1 }); goSub(T2().k, p.id); setTimeout(() => { const b = $("#cv .ct .sc"); if (b) b.scrollTop = 0; }, 60); }],
  ["t2-done", L("办完，助理核对", "Finished and checked", "完了とアシスタントの確認"), L("想再改，接着跟助理说。按发送试试", "Want a change? Just tell the Assistant. Try pressing send", "直したいときはアシスタントに伝えるだけ。送信を試せます"), () => { t2job({ g: 2, dep: 1, s: "ok", chk: 1 }); setTimeout(() => type(L("满员时写清还有哪场有位子。", "When a show is full, say which ones still have room.", "満席のときは、空きのある回を表示して。")), 40); }],
  ["t2-cant", L("交不出去", "It can't be handed over", "任せられないとき"), L("助理说清为什么，当场给办法", "The Assistant says why and offers a way on", "理由とその場での対処を示す"), () => { t2At(); T2().m.push({ me: L("@字幕台 给片尾配上中英字幕。", "@Subtitle Desk Add Chinese and English subtitles to the ending.", "@字幕デスク エンディングに中国語と英語の字幕を付けて。"), st: "sent", ids: [], cant: L("给片尾配上中英字幕。", "Add Chinese and English subtitles to the ending.", "エンディングに中国語と英語の字幕を付けて。") }); draw(); }],
  ["t2-goal", L("完成条件", "Completion criteria", "完了の条件"), L("信息栏里一行，可以不写；写了，任务板最上面就有进度", "One optional line in Info. Once written, the board shows progress on top", "情報欄の 1 行。任意。書くとボードの一番上に進み具合が出る"), () => { t2job({ g: 2, dep: 1, s: "ok", chk: 1 }, { goal: L("指引发出，18 位都回了，报名页能选场次", "The guide is out, all 18 replied, sessions can be picked", "案内を送り、18 人全員が返信し、回を選べる") }); S.inf = "info"; draw(); }]
] }));
