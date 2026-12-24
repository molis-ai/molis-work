/* 117-10 助理里的终端：一条对话一个普通终端，从对话里唤起。助理能读里面的内容接着办，但不往里打字；
   你在对话里说话时它才读，读了哪几行写在回话上面；密钥先遮掉。不带上下文、不挑工具。
   样子极简（用户 2026-12-22）：只有终端本身，没有底色、边框和说明；关闭在页签上，让不让看在「信息」里。全部是模拟数据。 */
const tmNew = (o = {}) => ({ key: "doc:guide", on: false, see: true, log: [], mode: "sh", draft: "", read: 0, th: [], open: {}, ...o });
const TERMS = () => (F().tm ??= tmNew()), tmOn = () => !!F().tm?.on && F().tm.key === S.last, tmPage = () => showing("term");
const tmDir = "~/riverside/web", tmPs = "river@mac web %";
/* 助理拿到的样子：等号后面的密钥遮掉 */
const tmHide = t => t.replace(/\b([A-Z_]*(?:TOKEN|SECRET|KEY|PASSWORD)[A-Z_]*=)\S+/g, "$1••••••");
const tmRow = ([c, t]) => `<div class="${c}">${esc(t) || "&nbsp;"}</div>`;

/* ---- 终端里会发生什么（模拟） ---- */
const TMCMD = {
  ls: () => [["", "README.md  package.json  src  tests"]], pwd: () => [["", "/Users/river/riverside/web"]],
  "git status": () => [["", "On branch main"], ["", "nothing to commit, working tree clean"]],
  "npm login": m => { m.mode = "pw"; return [["", L("用户名：river", "Username: river", "ユーザー名：river")]]; },
  "npm test": () => [["o", L("读取 .env  NPM_TOKEN=demo-1f7c", "Loading .env  NPM_TOKEN=demo-1f7c", ".env を読み込み  NPM_TOKEN=demo-1f7c")], ["", L("✓ 场次选择 (8)", "✓ Session picker (8)", "✓ 回の選択 (8)")], ["bad", L("✕ 入场信息 › 显示入口", "✕ Entry details › shows the gate", "✕ 入場情報 › 入口を表示")], ["", L("  期望 南门，得到 东门", "  expected south gate, got east gate", "  期待 南門、結果 東門")], ["", L("1 项失败，11 项通过", "1 failed, 11 passed", "1 件失敗、11 件成功")]],
  "npm run dev": m => { m.mode = "run"; return [["", L("本地服务开在 http://localhost:3000", "Serving at http://localhost:3000", "http://localhost:3000 で起動中")], ["o", L("按 ⌃C 停下", "Press ⌃C to stop", "⌃C で停止")]]; },
  claude: m => { m.mode = "ai"; return [["", "Claude Code"], ["o", tmDir], ["", L("想先做什么？", "What would you like to do first?", "何から始めますか？")]]; }
};
const tmAsk = { sh: tmPs, pw: "", run: "", ai: ">" };
const tmPw = () => L("密码（输入时不显示）：", "Password (hidden while typing): ", "パスワード（表示されません）：");
const tmHello = () => [];
const tmType = t => { const m = TERMS(); m.log.push(["u", tmPs + " " + t], ...(TMCMD[t]?.(m) || [])); };

/* ---- 终端这一块：对话旁边那一栏、窄的时候的对话区、分屏，三处是同一个 ---- */
const tmBody = m => m.nodir
  ? `<div class="tmc"><div class="tmnd"><p class="b">${L("这个项目还没有文件夹", "This project has no folder yet", "まだフォルダがありません")}</p><p class="low sm">${L("终端开在你允许的文件夹里。选一个，以后都用它。", "The terminal opens in a folder you allow. Choose one and it stays.", "許可したフォルダで開きます。一度選べば次回も同じです。")}</p>${bt(L("选一个文件夹", "Choose a folder", "フォルダを選ぶ"), "tmfolder", "", "p s")}</div></div>`
  : `<div class="tmc"><div class="tmt" data-a="tmfocus"><div class="tmx">${m.log.map(tmRow).join("")}</div><label class="tmi"><span class="tmq">${m.mode === "pw" ? tmPw() : tmAsk[m.mode]}</span><input id="tmin" class="${m.mode === "pw" ? "pw" : ""}" ${m.mode === "pw" ? 'type="password"' : ""} value="${esc(m.mode === "pw" ? "" : m.draft)}" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="${L("在终端里输入", "Type in the terminal", "ターミナルに入力")}"></label></div></div>`;
const tmTabs = (list, on) => `<span class="vts">${list.map(([v, n]) => `<span class="vt pl0 ${on === v ? "on" : ""}"><button data-a="inf" data-v="${v}" aria-pressed="${on === v}">${n}</button>${v === "term" ? `<button class="vx" id="tmx" data-a="tmend" aria-label="${L("结束终端", "End the terminal", "ターミナルを終了")}">${I("x")}</button>` : ""}</span>`).join("")}</span>`;
const tmWord = () => L("终端", "Terminal", "ターミナル");
const tmSplit = () => ib("split", L("放到分屏里", "Move to a split", "分割画面に移す"), "tmsplit");

{ const i0 = INFO; INFO = function () {
  const here = tmOn() && !tmPage(); if (S.inf === "term" && !here) S.inf = "run"; if (!here) return i0();
  const b = tbOf(S.last), list = [...(b ? [["run", L("任务", "Tasks")]] : []), ["info", L("信息", "Info")], ["term", tmWord()]];
  if (S.inf === "term") return `<header class="hd">${tmTabs(list, "term")}<span class="sp"></span>${tmSplit()}</header>${tmBody(TERMS())}`;
  const t = b ? S.inf || "run" : "info", see = L("让助理看终端", "Assistant can see the terminal", "アシスタントに見せる"), h = i0().replace(/<span class="vts">.*?<\/header>/s, `${tmTabs(list, t)}</header>`);
  return t === "info" ? h.replace(/<\/div>$/, `<div class="kv"><span>${see}</span>${sw(TERMS().see, "tmsee", "", see)}</div></div>`) : h;
}; }
/* 没有右边那一栏时，对话和终端在同一块里换着看 */
const tmNarrow = () => CX.place === "conv" && !S.tbw && tmOn() && !tmPage();
{ const c0 = REG.chat.render; REG.chat.render = id => {
  const nar = tmNarrow(), m = F().tm; let h = c0(id);
  if (m && m.key === S.last && m.th.length) { const i = h.lastIndexOf("</div></div>"); if (i > 0) h = h.slice(0, i) + m.th.map(tmSay).join("") + h.slice(i); }
  if (tmOn()) h = h.replace('data-a="term"', `data-a="term" aria-pressed="${tmPage() || S.inf === "term"}"`);
  if (!nar) return h;
  const tabs = tmTabs([["run", L("对话", "Conversation", "会話")], ["term", tmWord()]], S.inf === "term" ? "term" : "run");
  if (S.inf === "term") return `<header class="hd">${tabs}<span class="sp"></span>${kind() === "phone" ? "" : tmSplit()}${ib("x", L("收起", "Close"), "shut", "conv")}</header>${tmBody(m)}`;
  return h.replace(/<span class="tt el">.*?<\/span>/, tabs);
}; }
REG.term = {
  meta: () => ({ t: tmWord(), i: "term" }),
  render: id => { const m = TERMS(); m.on = true; return `${hd(id, ib("chat", L("放回对话旁边", "Back beside the conversation", "会話の横に戻す"), "tmdock"))}<div class="sc tmv">${tmBody(m)}</div>`; }
};

POPS.tmend = () => ({ at: "#tmx", w: 300, h: `<div class="tmask">${L("还有程序没结束，结束终端可能会停掉它们。", "Something here has not finished. Ending the terminal may stop it.", "まだ終わっていないプログラムがあります。ターミナルを終了すると止まることがあります。")}${bt(L("结束", "End", "終了"), "tmkill", "", "s")}</div>` });

/* ---- 对话里：请你来、读了什么、接着办 ---- */
const tmRead = (x, i) => { const n = x.l.filter(([c]) => c === "u").length, k = x.l.filter(([, t]) => tmHide(t) !== t).length, on = TERMS().open[i]; return `<div class="bd"><button class="tmr" data-a="tmlines" data-v="${i}" aria-expanded="${!!on}">${I("term")}<span>${L(`看了终端最近 ${x.l.length} 行`, `Read the last ${x.l.length} lines of the terminal`, `ターミナルの直近 ${x.l.length} 行を確認`)}${k ? L(` · 遮掉 ${k} 处密钥`, ` · ${k} secret hidden`, ` · 秘密情報 ${k} 件を伏せました`) : ""}</span>${I(on ? "down" : "chev")}</button>${on ? `<div class="df tms">${x.l.map(([c, t]) => tmRow([c, tmHide(t)])).join("")}</div>` : ""}</div>`; };
const tmSay = (x, i) => {
  const run = (n, ok) => `<div class="bd">${cell(ok ? "ok" : "run", n, 3)}</div>`, an = (t, more = "", lead = "") => `<div class="an">${who(0)}<span class="b">${ROLES()[0][0]}</span>${lead}<div class="ans">${t}</div>${more}</div>`;
  if (x.me) return `<div class="me">${esc(x.me)}</div>`;
  if (x.k === "ask") return an(L("加场次选择要用你们包仓库里的日期组件，下载前得登录一次。密码只能你来输。", "The session picker needs the date component from your package registry. It wants a login first, and only you can type the password.", "回の選択には社内パッケージの日付部品が必要です。先にログインが必要で、パスワードを入力できるのはあなただけです。"), `<div class="bd" data-ask="g7"><div class="tmcmd"><code>npm login</code>${x.ok ? `<span class="low sm fx" style="gap:5px">${I("check")}${L("登录好了", "Logged in", "ログイン済み")}</span>` : bt(x.put ? L("再贴一次", "Paste again", "もう一度貼る") : L("贴到终端", "Paste into terminal", "ターミナルに貼る"), "tmput", "npm login", x.put ? "s" : "s p")}</div>${x.ok ? "" : `<p class="low xs" style="margin-top:8px">${L("只是贴好，回车由你按", "It is only pasted. You press Enter", "貼るだけです。Enter はあなたが押します")}</p>`}</div>`);
  if (x.k === "go") return an(x.done ? L("日期组件下载好了，场次选择接着在做。", "The date component is in. Work on the session picker continues.", "日付部品を入れました。回の選択を続けています。") : L("登录好了，我接着下载日期组件。", "You are logged in, so I am getting the date component.", "ログインを確認しました。日付部品を取得します。"), run(L("下载日期组件", "Get the date component", "日付部品を取得"), x.done), tmRead(x, i));
  if (x.k === "err") return an(L("页面没错，是测试还在等「南门」。把测试里的入口改成东门就行。", "The page is right. The test still expects the south gate, so the test needs changing to the east gate.", "ページは正しく、テストが「南門」のままです。テストの入口を東門に直せば通ります。"), x.fix ? run(L("改测试，再跑一遍", "Fix the test and run it again", "テストを直して再実行"), x.fix === "ok") : `<div class="bd tmg">${bt(L("改吧，再跑一遍", "Fix it and run again", "直して再実行"), "tmfix", String(i), "s p")}</div>`, tmRead(x, i));
  if (x.k === "dev") return an(L("本地服务开着，在 3000 端口。要我打开看一眼入口那行吗？", "The local server is up on port 3000. Shall I open it and check the gate line?", "ローカルサーバーはポート 3000 で動いています。入口の行を確認しましょうか？"), "", tmRead(x, i));
  if (x.k === "ok") return an(L("看到了，没有报错。接下来想让我做什么？", "I see it, and there are no errors. What should I do next?", "確認しました。エラーはありません。次は何をしましょうか？"), "", tmRead(x, i));
  if (x.k === "off") return an(L("终端现在不给我看。让我看一眼，或者把那段贴给我。", "The terminal is hidden from me. Let me look, or paste that part here.", "ターミナルは見えない設定です。見せていただくか、その部分を貼ってください。"), x.ok ? "" : `<div class="bd tmg">${bt(L("让助理看", "Let it look", "見せる"), "tmlook", String(i), "s p")}</div>`);
  return "";
};
/* 任务板上多出来的两件：等你登录，登录后它自己接着下载 */
{ const g0 = TB["doc:guide"]; TB["doc:guide"] = () => { const b = g0(), m = F().tm, a = m?.th.find(x => x.k === "ask"), g = m?.th.find(x => x.k === "go"); if (a) b.items.splice(5, 0, T("g7", a.ok ? "ok" : "you", 0, L("登录包仓库", "Log in to the registry", "レジストリにログイン"), { q: L("登录包仓库，密码由你输。", "Log in to the registry. You type the password.", "レジストリにログイン。パスワードは本人が入力。"), a: L("登录好了。", "Logged in.", "ログイン済み。") }), T("g8", g ? (g.done ? "ok" : "run") : "", 3, L("下载日期组件", "Get the date component", "日付部品を取得"), { r: L("刚开始", "just started"), q: L("从包仓库下载日期组件。", "Get the date component from the registry.", "レジストリから日付部品を取得。"), a: L("下载好了。", "Done.", "取得しました。") })); return b; }; }
/* 输入框上面的提示跟着终端走 */
const tmHints = k => { const m = F().tm; if (!m || !m.on || !m.see || m.key !== k || m.read >= m.log.length) return null; const l = m.log.slice(m.read); return l.some(([c]) => c === "bad") ? [L("这个报错怎么回事？", "What is this error?", "このエラーは何ですか？")] : l.some(([c]) => c === "in") ? [L("好了，接着办", "Done, carry on", "できました。続けて")] : null; };

const tmLast = () => { const m = TERMS(), l = m.log.slice(m.read).filter(([, t]) => t.trim()); return l.slice(-12); };
const tmAnswer = () => {
  const m = TERMS(), l = tmLast(), k = l.some(([c]) => c === "bad") ? "err" : l.some(([c]) => c === "in") ? "go" : m.mode === "run" ? "dev" : "ok", x = { k, l }; m.th.push(x); m.read = m.log.length;
  if (k === "go") { const a = m.th.find(y => y.k === "ask"); if (a) a.ok = 1; setTimeout(() => { x.done = 1; if (F().tm === m) tmShow(); }, 3600); } tmShow();
};
const tmShow = () => { draw(); const b = $("#cv .ct .sc") || $('.paper[data-id="chat"] .ct .sc'); if (b) b.scrollTop = b.scrollHeight; };
{ const s0 = send; send = function (text) {
  const t = (text ?? $("#say").value).trim(), m = F().tm;
  if (!t || !m?.on || scope() !== m.key || S.tag || S.att.length || m.read >= m.log.length || !m.log.slice(m.read).some(([c]) => c === "u")) return s0(text);
  $("#say").value = ""; m.th.push({ me: t }); if (!showing("chat")) S.conv = true; if (!S.tbw && S.inf === "term") S.inf = "run"; tmShow(); $("#say").focus();
  setTimeout(() => { if (F().tm !== m) return; if (m.see) tmAnswer(); else { m.th.push({ k: "off" }); tmShow(); } }, still() ? 0 : 700);
}; }

/* ---- 打字 ---- */
const tmFocus = () => $("#tmin")?.focus({ preventScroll: true }), tmEnd = () => { const b = $(".tmt"); if (b) b.scrollTop = b.scrollHeight; };
const tmSync = () => { const m = TERMS(), x = $(".tmx"), i = $("#tmin"); if (!x) return; x.innerHTML = m.log.map(tmRow).join(""); $(".tmq").textContent = m.mode === "pw" ? tmPw() : tmAsk[m.mode]; i.type = m.mode === "pw" ? "password" : "text"; i.className = m.mode === "pw" ? "pw" : ""; i.value = m.draft; tmEnd(); foot(); };
const tmEnter = v => {
  const m = TERMS(), t = v.trim(); m.draft = "";
  if (m.mode === "pw") { if (!t) return; m.log.push(["o", tmPw()], ["in", L("登录好了：river", "Logged in as river", "ログインしました：river")]); m.mode = "sh"; return tmSync(); }
  if (m.mode === "run") return tmSync();
  if (m.mode === "ai") { if (!t) return; m.log.push(["u", "> " + t]); if (/^\/?exit$/.test(t)) m.mode = "sh"; else m.log.push(["", L("收到，先看相关的文件。", "Got it, reading the related files first.", "了解。関連ファイルから確認します。")]); return tmSync(); }
  if (!t) { m.log.push(["", tmPs]); return tmSync(); } if (t === "clear") { m.log = tmHello(); m.read = 0; return tmSync(); } if (t === "exit") return A.tmkill();
  m.log.push(["u", tmPs + " " + t], ...(TMCMD[t]?.(m) || [["", `zsh: command not found: ${t.split(/\s/)[0]}`]])); tmSync();
};
document.addEventListener("input", e => { if (e.target.id === "tmin" && TERMS().mode !== "pw") TERMS().draft = e.target.value; });
document.addEventListener("keydown", e => {
  if (e.target.id !== "tmin" || e.isComposing || e.keyCode === 229) return;
  if (e.ctrlKey && e.key === "c" && !getSelection().toString()) { e.preventDefault(); const m = TERMS(); m.log.push(["", "^C"]); m.mode = "sh"; m.draft = ""; tmSync(); return; }
  if (e.key === "Enter") { e.preventDefault(); tmEnter(e.target.value); }
});
/* 对话重画时，正在打的字和光标留着 */
{ const keep = f => function () { const on = document.activeElement?.id === "tmin"; f(); tmEnd(); if (on) tmFocus(); }; talk = keep(talk); draw = keep(draw); }

const tmOpen = () => { const m = TERMS(); m.on = true; m.key = S.last; if (!m.log.length) m.log = tmHello(); if (showing("chat") || kind() === "phone" && !S.conv) { S.conv = false; beside("term"); } else { S.conv = true; S.inf = "term"; draw(); } tmFocus(); };
Object.assign(A, {
  /* 对话右上角的终端键：唤起，再点收起，终端还在 */
  term: () => { if (tmOn() && S.inf === "term" && !tmPage()) { S.inf = "run"; return draw(); } if (tmPage()) return tmFocus(); tmOpen(); },
  tmput: v => { const m = TERMS(), a = m.th.find(x => x.k === "ask"); if (a) a.put = 1; m.draft = v; tmOpen(); }, tmfocus: () => { if (!getSelection().toString()) tmFocus(); },
  tmsee: () => { const m = TERMS(); m.see = !m.see; draw(); }, tmlook: i => { const m = TERMS(); m.see = true; m.th[+i].ok = 1; tmAnswer(); },
  tmlines: i => { const o = TERMS().open; o[i] = !o[i]; draw(); $(`.tmr[data-v="${i}"]`)?.focus(); }, tmfix: i => { const m = TERMS(), x = m.th[+i]; x.fix = "run"; draw(); setTimeout(() => { x.fix = "ok"; if (F().tm === m) draw(); }, 3200); },
  tmend: () => { if (TERMS().mode === "sh") return A.tmkill(); A.pop("at|tmend"); },
  tmkill: () => { S.pop = null; const m = TERMS(); S.p.forEach(p => { p.tabs = p.tabs.filter(x => x !== "term"); if (p.cur === "term") p.cur = p.tabs.at(-1); }); tidy(); Object.assign(m, { on: false, log: [], mode: "sh", draft: "", read: 0 }); S.inf = "run"; draw(); toast(L("终端结束了，对话还在", "The terminal has ended. The conversation stays", "ターミナルを終了しました。会話は残っています")); },
  tmsplit: () => { S.conv = false; S.inf = "run"; beside("term"); tmFocus(); }, tmdock: () => { S.p.forEach(p => { p.tabs = p.tabs.filter(x => x !== "term"); if (p.cur === "term") p.cur = p.tabs.at(-1); }); tidy(); S.last = TERMS().key; S.conv = true; S.inf = "term"; draw(); tmFocus(); },
  tmfolder: () => { TERMS().nodir = false; draw(); tmFocus(); toast(L("用 ~/riverside/web，以后都开在这里", "Using ~/riverside/web from now on", "今後は ~/riverside/web で開きます")); }
});

/* ---- 屏 ---- */
const tmGo = (o = {}, cmds = [], p = {}) => { as7({ tick: 4 }, "doc:guide", { inf: "term", ...p }); F().tm = tmNew({ on: true, ...o }); TERMS().log = tmHello(); cmds.forEach(tmType); S.inf = p.inf ?? "term"; draw(); if (TERMS().th.length) tmShow(); };
const tmTalk = () => { if (!S.tbw && S.inf === "term") S.inf = "run"; tmShow(); };
const tmLogin = () => { const m = TERMS(); tmType("npm login"); m.log.push(["o", tmPw()], ["in", L("登录好了：river", "Logged in as river", "ログインしました：river")]); m.mode = "sh"; };
batch("117-10", () => ({ n: L("助理里的终端", "Terminal in the assistant", "アシスタントのターミナル"), s: [
  ["term-from", L("唤起", "Open it", "呼び出す"), L("点对话右上角的终端；再点一下收起，终端还在", "The terminal key in the conversation. Press again to hide it", "会話右上のキーで開く。もう一度押すと隠れる"), () => { as7({ tick: 4 }); F().tm = tmNew(); draw(); setTimeout(() => $('#cv [data-a="term"]')?.classList.add("tmpt"), 60); }],
  ["terminal", L("一个普通终端", "A plain terminal", "普通のターミナル"), L("能真的打字：试试 npm test、npm run dev、claude", "Type in it: npm test, npm run dev, claude", "入力できます：npm test、npm run dev、claude"), () => { tmGo(); setTimeout(tmFocus, 60); }],
  ["term-ask", L("助理请你来", "It needs you", "あなたの番"), L("只有你能做的一步；点「贴到终端」，回车由你按", "A step only you can do. Paste it, then press Enter", "本人だけができる操作。貼って Enter を押す"), () => { tmGo({ on: false, th: [{ k: "ask" }] }, [], { inf: "" }); }],
  ["term-pw", L("你输密码", "You type the password", "パスワード入力"), L("输入时不显示，也不会给助理", "Hidden while typing and never given to the assistant", "表示されず、アシスタントにも渡らない"), () => { tmGo({ th: [{ k: "ask", put: 1 }] }, ["npm login"]); setTimeout(tmFocus, 60); }],
  ["term-done", L("接着办", "It carries on", "続きを進める"), L("说一声，它读了结果自己往下做；点开能看它读了哪几行", "Say so and it reads the result. Open the note to see the lines", "ひとこと伝えると結果を読んで続ける"), () => { tmGo({ th: [{ k: "ask", ok: 1 }] }); tmLogin(); const m = TERMS(); m.th.push({ me: L("好了，接着办", "Done, carry on", "できました。続けて") }, { k: "go", l: tmLast() }); m.read = m.log.length; tmTalk(); }],
  ["term-err", L("问一个报错", "Ask about an error", "エラーを聞く"), L("不用复制；密钥遮掉以后才给它", "No copying. Secrets are hidden before it reads", "コピー不要。秘密情報は伏せて渡す"), () => { tmGo({}, ["npm test"]); const m = TERMS(); m.th.push({ me: L("这个报错怎么回事？", "What is this error?", "このエラーは何ですか？") }, { k: "err", l: tmLast() }); m.open[1] = 1; m.read = m.log.length; tmTalk(); }],
  ["term-hide", L("不让它看", "Hidden from it", "見せない"), L("开关在「信息」里；关掉以后它读不到，问起来会直说", "The switch is under Info. Once off it cannot read, and it says so", "切り替えは「情報」に。オフなら読めず、そう伝える"), () => { tmGo({ see: false }, ["npm test"]); const m = TERMS(); m.th.push({ me: L("这个报错怎么回事？", "What is this error?", "このエラーは何ですか？") }, { k: "off" }); S.inf = "info"; tmShow(); }],
  ["term-busy", L("还在跑时结束", "End while running", "実行中に終了"), L("先说清会停掉什么", "It says what will stop first", "止まるものを先に伝える"), () => { tmGo({}, ["npm run dev"]); S.pop = "at|tmend"; draw(); }],
  ["term-split", L("放到分屏", "In a split", "分割画面"), L("占满整屏的程序嫌窄，就放大到旁边，是同一个终端", "For full-screen programs. It is the same terminal", "全画面のプログラム向け。同じターミナル"), () => { tmGo({}, ["claude"]); S.conv = false; S.inf = ""; at([[["home", "doc:guide"], "doc:guide"], [["term"], "term"]], { ratio: .5, f: wide() ? 0 : 1 }); S.last = "doc:guide"; draw(); }],
  ["term-narrow", L("旁边放不下", "No room beside", "横に置けない"), L("右边开着别的时，和对话在同一块里换着看", "When the side is taken, it shares the conversation's place", "右側が使用中なら会話と同じ場所で切り替え"), () => { tmGo({}, ["npm test"], { side: "shelf" }); }],
  ["term-nodir", L("还没有文件夹", "No folder yet", "フォルダ未設定"), L("先选一个，以后都用它", "Choose one first, then it stays", "先に 1 つ選び、以後それを使う"), () => { tmGo({ nodir: true }); }]
] }));
