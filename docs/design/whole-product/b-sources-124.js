/* 124-1 资料与连接：从 12-14 的初版接着细化；12-21 用户先后说「好乱，不用右边栏」「还是太乱」「不要有切换页面」，资料与连接改成只有一页（改了什么、为什么写在 README「124-1 怎么做」）。
   全部是模拟数据。 */

/* ---- 资料与连接：只有一页（用户 2026-12-21：不开右边栏、不在列表里展开大块、不切换页面）。
   三段，没有表格、没有框：
   ① 服务：每个两行字，名字一行，它替你做什么一句话（看、找、写、盯着都在这句里，写的说「先问你」）；
      要你做什么的那个，前面一个橙点，这句话换成出了什么事，按钮就在这一行右边；不常用的动作收在「⋯」里。
   ② 判断与搜索：两句话，关键的词能当场点着换。
   ③ 连一个新的：一个输入框，打名字就找，打网址就当场多出登录头和等待时间，先试再用 ---- */
const svState = k => (k === "drive" ? (F().cloud ? "" : "old") : k === "gh" ? F().svst || "" : "");
const SV = () => [
  { k: "drive", n: "Google Drive", a: L("河岸团队盘", "Riverside team drive", "川辺チームのドライブ"), t: "10:20",
    d: L("看、找文件；上传和改名前先问你；新改的文件进信息流", "Reads and searches files; asks before uploading or renaming; changed files go to the feed", "ファイルを読む・探す。アップロードと名前変更は先に確認。変更されたファイルはフィードへ"),
    use: L("每周收集来信、入场指引的附件", "Weekly letters and the entry guide's attachments", "毎週の手紙集めと入場案内の添付"), reach: L("河岸团队盘，读写", "Riverside team drive, read and write", "川辺チームのドライブ、読み書き") },
  { k: "gh", n: "GitHub", a: "riverside", t: L("2 分钟前", "2 min ago", "2 分前"),
    d: L("看、找 issue 和 PR；开 issue、评论前先问你；通知进信息流", "Reads and searches issues and PRs; asks before opening or commenting; notifications go to the feed", "Issue と PR を読む・探す。作成やコメントは先に確認。通知はフィードへ"),
    use: L("信息流的 GitHub 通知、报名页场次选择", "GitHub notifications in the feed and the session picker", "フィードの GitHub 通知、申込ページの回選択"), reach: L("riverside/web 读写，riverside/posters 只读", "riverside/web read and write, riverside/posters read-only", "riverside/web 読み書き、riverside/posters 読み取りのみ") },
  { k: "mail", n: L("邮箱", "Mail", "メール"), a: "Gmail", t: L("刚刚", "Just now", "たった今"),
    d: L("看、找邮件和附件；发信、回复前先问你；新来信进信息流", "Reads and searches mail and attachments; asks before sending or replying; new mail goes to the feed", "メールと添付を読む・探す。送信と返信は先に確認。新着はフィードへ"),
    use: L("信息流的来信", "Mail in the feed", "フィードのメール"), reach: L("收件箱", "Inbox", "受信トレイ") },
  { k: "cal", n: L("日历", "Calendar", "カレンダー"), a: "Google", t: "09:00",
    d: L("看日程；建、改日程前先问你；改过的日程进日历", "Reads events; asks before creating or changing one; changes go to Calendar", "予定を読む。作成と変更は先に確認。変更はカレンダーへ"),
    use: L("日历", "Calendar", "カレンダー"), reach: L("工作日历", "Work calendar", "仕事用カレンダー") },
  { k: "feed", n: L("订阅与视频", "Feeds and video", "フィードと動画"), a: "RSS · YouTube", t: L("1 小时前", "1 hr ago", "1 時間前"),
    d: L("盯着 3 个订阅，新文章、新视频进信息流；视频只用它自带的字幕", "Watches 3 subscriptions; new posts and videos go to the feed, using only a video's own captions", "購読 3 件を見守り、新しい記事と動画をフィードへ。動画は付属の字幕のみ"),
    use: L("信息流", "The feed", "フィード"), reach: L("公开的订阅地址", "Public feed addresses", "公開フィードのアドレス") },
  ...(F().mcp === "ok" ? [{ k: "venue", n: L("场地系统", "Venue system", "会場システム"), a: "MCP", t: L("刚刚", "Just now", "たった今"),
    d: L("看空档和设备；订场地、退订前先问你", "Reads free dates and equipment; asks before booking or cancelling", "空き日と機材を読む。予約と取消は先に確認"), use: L("还没有", "Nothing yet", "まだなし"), reach: "mcp.riverside.example" }] : [])
];
const svOf = k => SV().find(x => x.k === k) || SV()[1];
const WSRC = () => [[L("自带搜索", "the built-in search", "内蔵の検索"), 1], ["Tavily", 1], ["Brave", 0], ["DeepSeek", 0]];
/* 一个服务：两行字。要你做什么时，前面一个橙点，第二行换成出了什么事，按钮在这一行右边 */
const CROW = x => {
  const s = svState(x.k), need = s === "old" || s === "off";
  const d = { old: L(`10:20 授权过期，${x.use}停着；重新授权后接着跑，设置都在。`, `Sign-in expired at 10:20, so ${x.use} paused. Sign in again and they resume; settings are kept.`, `10:20 に認証が切れ、${x.use}が止まっています。再認証すると再開し、設定はそのままです。`), off: L("对方收回了授权。已经读到的都还在，新的读不到。", "Access was withdrawn on their side. What was read stays; nothing new arrives.", "相手側でアクセスが取り消されました。読み込み済みのものは残り、新着は届きません。"), rate: L("对方让慢一点，14:32 自动再查，不用做什么。", "They asked us to slow down. It rechecks by itself at 14:32; nothing to do.", "間隔を空けるよう求められています。14:32 に自動で再確認するので、操作は不要です。") }[s] || x.d;
  const right = need ? bt(L("重新授权", "Sign in again", "再認証"), x.k === "drive" ? "cloud" : "set", x.k === "drive" ? "" : "svst=", "s p") : `<span class="low sm num">${s === "rate" ? "" : x.t}</span>${bt("⋯", "cmo", x.k, "s q cmb", `id="cm-${x.k}" aria-haspopup="menu" aria-label="${L(`${x.n} 的更多操作`, `More for ${x.n}`, `${x.n} のその他の操作`)}"`)}`;
  return `<div class="cn ${need ? "need" : ""}"><span class="xnl">${need ? st("you") : ""}</span><div class="cb"><div class="el"><b>${x.n}</b><span class="low">${x.a}</span></div><div class="cd ${need ? "" : "low"}">${d}</div></div><div class="cr">${right}</div></div>`;
};
/* 「⋯」里：先说谁在用、能碰到哪，再是几个动作；移除前就在这里说清 */
POPS.cm = () => {
  const k = F().cmk || "gh", x = svOf(k), n = x.n;
  if (F().rmc === k) return { at: "#cm-" + k, w: 320, right: 1, h: `<div style="padding:12px 14px"><div class="b">${L(`移除 ${n}？`, `Remove ${n}?`, `${n} を削除しますか？`)}</div><p class="low sm" style="margin:6px 0 12px;line-height:1.7">${L(`${x.use}不再更新，已经收进来的都留着。对方那边的授权还在，要收回请到它的设置里。只想暂停就停用。`, `${x.use} stop updating; everything already brought in stays. Access stays granted on their side, so revoke it in its settings. To pause instead, turn it off.`, `${x.use}は更新されなくなり、取り込み済みのものは残ります。相手側の許可は残るので、その設定で取り消してください。一時停止ならオフに。`)}</p><div class="fx">${bt(L("取消", "Cancel", "キャンセル"), "set", "rmc=", "s q")}<span class="sp"></span>${bt(L("停用", "Turn off", "オフにする"), "toast", L("停用了，随时能启用", "Turned off. Turn it on any time", "オフにしました。いつでも戻せます"), "s")}${bt(L("移除", "Remove", "削除"), "toast", L(`移除了 ${n}`, `Removed ${n}`, `${n} を削除しました`), "s bad")}</div></div>` };
  return { at: "#cm-" + k, w: 300, right: 1, h: `<div class="cmh"><div><span class="low">${L("在用", "Used by", "使用先")}</span>${x.use}</div><div><span class="low">${L("能碰到", "Reaches", "範囲")}</span>${x.reach}</div></div><hr>${rw({ i: "redo", n: L("检查连接", "Check connection", "接続を確認"), a: "toast", v: L("连得上", "Reachable", "接続できます") })}${rw({ i: "me", n: L("换账号", "Switch account", "アカウント切替"), a: "toast", v: none() })}${rw({ i: "x", n: L("停用", "Turn off", "オフにする"), a: "toast", v: L("停用了，随时能启用", "Turned off. Turn it on any time", "オフにしました。いつでも戻せます") })}${rw({ i: "x", n: L("移除…", "Remove…", "削除…"), a: "rmv", v: k })}` };
};
A.cmo = k => { F().rmc = ""; if (S.pop === "at|cm" && F().cmk !== k) { F().cmk = k; return pops(); } F().cmk = k; A.pop("at|cm"); };
A.rmv = k => { F().rmc = k; S.pop = "at|cm"; pops(); $("#pop .bt")?.focus(); };

const JM = () => [["", L("跟着默认模型", "Follow the default model", "既定のモデルに合わせる"), "DeepSeek V4"], ["flash", "DeepSeek V4 Flash", L("快", "quick", "速い")], ["mm", "MiniMax-M3", L("快", "quick", "速い")], ["ts", "TypeSafe", F().judge ? L("能算概率", "gives probabilities", "確率を算出") : L("能算概率，还没连", "gives probabilities, not connected", "確率を算出、未接続")]];
POPS.jm = () => ({ at: "#jmt", w: 300, h: JM().map(([v, n, d]) => { const on = v === (F().judge ? "ts" : F().jm || ""); return rw({ i: "none", n, a: "jmset", v, cur: on, r: `${d}${on ? I("check") : ""}` }).replace(/<svg.*?<\/svg>/, ""); }).join("") + "<hr>" + rw({ i: "plus", n: L("接一个模型", "Connect a model", "モデルを接続"), a: "toast", v: L("去模型设置里接，接好回到这一句", "Connect one in model settings, then come back here", "モデル設定で接続すると、ここに戻ります") }) });
A.jmset = v => { const was = { jm: F().jm, judge: F().judge, jgone: F().jgone }; S.pop = null; if (v === "ts" && !F().judge) return A.jkey(); Object.assign(F(), { jm: v, judge: v === "ts" ? 1 : "", jk: 0, jgone: "" }); draw(); toast(L("换好了，规则不用改", "Switched. Rules stay as they are", "切り替えました。ルールはそのままです"), () => { Object.assign(F(), was); draw(); }); };
/* ② 判断与搜索：两句话。要你做什么时这句前面一个橙点 */
const JUDGE = () => {
  if (F().nomod) return `<div class="cn need"><span class="xnl">${st("you")}</span><div class="cb"><div class="cd">${L("还没有能用的模型。收进来的先放在「未分」，规则停着；选好模型就接着分，不会漏。", "No model to use yet. New items wait in Unsorted and rules pause; choose a model and sorting picks up where it stopped.", "使えるモデルがまだありません。新着は「未分類」に入り、ルールは止まります。モデルを選ぶと続きから振り分けます。")}</div></div><div class="cr">${bt(L("选一个模型", "Choose a model", "モデルを選ぶ"), "set", "nomod=", "s p")}</div></div>`;
  const clash = F().jc === 1 ? `<div class="cn need"><span class="xnl">${st("you")}</span><div class="cb"><div class="cd">${L("「重要来信」有两条同名规则，现在用的是信息流带的那条。用你改过的那条，随时能换回来。", "Two rules are named Important mail and the feed's is in use. Use your edited one instead; you can switch back any time.", "「重要なメール」という同名のルールが 2 つあり、フィードのものが使われています。編集した自分のものに替えられ、いつでも戻せます。")}</div></div><div class="cr">${bt(L("留着", "Keep", "そのまま"), "set", "jc=2", "s q")}${bt(L("用我的", "Use mine", "自分のものを使う"), "jmine", "", "s p")}</div></div>` : "";
  /* 124-3：判断用哪个模型由本人选，接好的文字模型都行，TypeSafe 只是其中一个；点模型名当场换，和搜索来源一个用法 */
  const cur1 = JM().find(m => m[0] === (F().judge ? "ts" : F().jm || "")), tokm = `<button class="tok" id="jmt" data-a="pop" data-v="at|jm" aria-haspopup="menu">${cur1[0] ? cur1[1] : L("默认模型 DeepSeek V4", "the default model, DeepSeek V4", "既定のモデル DeepSeek V4")}</button>`;
  const key = F().jk ? `<span class="ck2"><input class="tx" id="jkey" type="password" aria-label="${L("TypeSafe 的密钥", "TypeSafe key", "TypeSafe のキー")}" placeholder="${L("TypeSafe 的密钥", "TypeSafe key", "TypeSafe のキー")}">${bt(L("连上", "Connect", "接続"), "jcon", "", "s p")}</span>` : "";
  return `${clash}<p class="cs">${F().jgone ? L(`你选的 MiniMax-M3 停用了，分拣、推荐和规则先用${tokm}判断。`, `MiniMax-M3, which you chose, is turned off. Sorting, suggestions and rules are judged by ${tokm} for now.`, `選んだ MiniMax-M3 がオフのため、振り分け・おすすめ・ルールは当面${tokm}で判断します。`) : L(`分拣、推荐和规则用${tokm}判断。`, `Sorting, suggestions and rules are judged by ${tokm}.`, `振り分け・おすすめ・ルールは${tokm}で判断します。`)}${key}</p>`;
};
const SEARCH = () => { const w = +(F().ws || 0), s = WSRC()[w]; return `<p class="cs">${L(`网页搜索用${tok("ws", WSRC().map(x => x[0]))}，助理和信息流都跟着它。`, `Web search uses ${tok("ws", WSRC().map(x => x[0]))}; the assistant and the feed both follow it.`, `Web 検索は${tok("ws", WSRC().map(x => x[0]))}を使い、アシスタントとフィードもそれに従います。`)}${s[1] ? "" : `<span class="ck2"><input class="tx" type="password" aria-label="${L(`${s[0]} 的密钥`, `${s[0]} key`, `${s[0]} のキー`)}" placeholder="${L(`${s[0]} 的密钥`, `${s[0]} key`, `${s[0]} のキー`)}">${bt(L("好", "Save", "保存"), "set", "ws=0", "s p")}</span>`}</p>`; };
A.jkey = () => { F().jk = 1; draw(); $("#jkey")?.focus(); };
A.jcon = () => { F().judge = 1; F().jk = 0; F().jgone = ""; draw(); toast(L("TypeSafe 连上了，规则照旧", "TypeSafe connected, rules unchanged", "TypeSafe に接続しました。ルールはそのままです"), () => { F().judge = 0; draw(); }); };
A.jmine = () => { F().jc = 3; draw(); toast(L("「重要来信」用你的了", "Important mail now uses yours", "「重要なメール」はあなたのものになりました"), () => { F().jc = 1; draw(); }); };

/* ③ 连一个新的：一个输入框。打名字就找；打网址就多出登录头和等待时间；先试再用 */
const NEWC = () => {
  const q = F().mq || "", url = /^https?:|^npx /.test(q), m = F().mcp || "", bad = m === "bad";
  const field = `<input class="tx soft cq" id="cq" value="${esc(q)}" placeholder="${L("连一个新的：打名字找服务，或者填 MCP 地址", "Connect another: type a name, or an MCP address", "新しく接続：サービス名か MCP アドレスを入力")}" aria-label="${L("连一个新的", "Connect another", "新しく接続")}">`;
  let under = "";
  if (!q) under = `<p class="low sm xnu">${L("常用的：", "Common: ", "よく使うもの：")}${["Notion", "Slack", "Linear"].map(n => `<button class="lk2" data-a="toast" data-v="${L("会打开它的登录页", "Opens its sign-in page", "ログインページを開きます")}">${n}</button>`).join("、")}</p>`;
  else if (!url) under = `<p class="xnu cs">${L(`${q}还没有现成的连接。有它的 MCP 地址就直接填在上面；也可以让${q}定时导出到一个文件夹，这里盯着它。`, `There's no ready-made connection for ${q}. If it has an MCP address, type it above; or have ${q} export to a folder and watch that folder here.`, `${q} 用の既製の接続はありません。MCP アドレスがあれば上に入力するか、${q} から定期的にフォルダへ書き出して、そのフォルダを見守ります。`)}<button class="lk2" data-a="toast" data-v="${none()}">${L("选文件夹", "Choose folder", "フォルダを選ぶ")}</button><button class="lk2" data-a="toast" data-v="${L("记下了，有了告诉你", "Noted. You'll hear when there is one", "記録しました。できたらお知らせします")}">${L("都不行，记下来", "Neither, note it", "どちらも無理なら記録")}</button></p>`;
  else under = `<div class="xnu cm2"><div class="fx"><input class="tx" style="flex:1" value="X-Venue-Key" aria-label="${L("登录头的名字", "Header name", "ヘッダー名")}"><input class="tx" style="flex:1.4${bad ? ";box-shadow:0 0 0 1.5px var(--bad)" : ""}" type="password" value="········" aria-label="${L("登录头的值", "Header value", "ヘッダーの値")}"></div><p class="sm ${bad ? "" : "low"}" style="margin:0${bad ? ";color:var(--bad)" : ""}">${bad ? L("对方说没有权限（401）。看看 X-Venue-Key 的值对不对，填的都还在。", "It said access denied (401). Check the X-Venue-Key value; everything you typed is kept.", "アクセスが拒否されました（401）。X-Venue-Key の値を確認してください。入力内容は残っています。") : L(`登录头只存在这台电脑。${tok("mt", ["10 秒", "30 秒", "60 秒"])}连不上算失败，${tok("mi", ["5 分钟", "15 分钟", "1 分钟"])}没动静先断开。`, `The header stays on this computer. Give up after ${tok("mt", ["10 seconds", "30 seconds", "60 seconds"])}; hang up after ${tok("mi", ["5 minutes", "15 minutes", "1 minute"])} idle.`, `ヘッダーはこのパソコンにだけ保存。${tok("mt", ["10 秒", "30 秒", "60 秒"])}つながらなければ失敗、${tok("mi", ["5 分", "15 分", "1 分"])}動きがなければ切断。`)}</p><div class="fx" style="gap:12px">${m === "try" ? `<span class="fx low sm">${st("ok")}${L("连上地址", "Reached", "接続")}<span style="width:6px"></span>${st("run")}${L("在登录", "Signing in", "ログイン中")}<span style="width:6px"></span>${st("")}${L("读它能做的事", "Reading what it can do", "できることを読み込み")}</span>${bt(L("停", "Stop", "中止"), "set", "mcp=", "s q")}` : bt(bad ? L("再试一次", "Try again", "もう一度") : L("连上试试", "Connect and test", "接続して試す"), "mtry", "", "s p")}</div></div>`;
  return `<div class="cnew">${field}${under}</div>`;
};
A.mtry = () => { F().mcp = "try"; draw(); setTimeout(() => { if (F().mcp !== "try") return; Object.assign(F(), { mcp: "ok", mq: "" }); draw(); toast(L("场地系统连上了，能做 4 件事；订场地和退订每次先问你", "Venue system connected: 4 things it can do; booking and cancelling always ask first", "会場システムに接続しました。できることは 4 つ。予約と取消は毎回確認します")); }, 1800); };
document.addEventListener("input", e => { if (e.target.id !== "cq") return; const v = e.target.value; clearTimeout(A._cq); A._cq = setTimeout(() => { F().mq = v.trim(); F().mcp = ""; draw(); const c = $("#cq"); if (c) { c.focus(); c.setSelectionRange(v.length, v.length); } }, 450); });

const LINKS = () => {
  const lk = F().lk || "";
  if (lk === "load") return `<div class="cl0">${[64, 52, 58, 44].map(w => `<div class="cn"><span class="xnl"></span><div class="cb"><div class="sk" style="width:${w * .5}%;margin:4px 0"></div><div class="sk" style="width:${w}%;margin:8px 0 0"></div></div></div>`).join("")}</div>`;
  if (lk === "err") return `<div class="cn need"><span class="xnl">${st("you")}</span><div class="cb"><div class="cd">${L("没读到连接列表。连接本身没受影响，用到它们的地方照常在跑。", "Couldn't read the connection list. The connections themselves are fine and keep running.", "接続の一覧を読み込めませんでした。接続そのものは問題なく動いています。")}</div></div><div class="cr">${bt(L("再读一次", "Try again", "もう一度"), "set", "lk=", "s")}</div></div>`;
  const rows = lk === "empty" ? `<p class="cs" style="margin-top:4px">${L("还没连别的服务。网页搜索用自带的，已经能查。", "Nothing else is connected yet. Web search uses the built-in one and already works.", "ほかのサービスはまだ接続していません。Web 検索は内蔵のもので使えます。")}</p>` : SV().map(CROW).join("");
  return `<div class="cl0">${rows}</div><div class="cgap"></div>${JUDGE()}${SEARCH()}<div class="cgap"></div>${NEWC()}`;
};
SET.links = LINKS;
{ const css = document.createElement("style"); css.textContent = `
.cl0{display:grid}
.cn{display:grid;grid-template-columns:18px minmax(0,1fr) auto;column-gap:10px;align-items:start;padding:13px 0;position:relative;margin-left:-28px}
.cn+.cn::before{content:"";position:absolute;left:28px;right:0;top:0;height:1px;background:color-mix(in srgb,var(--ink) 5%,transparent)}
.cn .xnl{display:grid;place-items:center;height:22px}.cn .cb{min-width:0}.cn .cb .el{display:flex;gap:8px;align-items:baseline;line-height:22px}
.cn .cb b{font-weight:560}.cn .cd{font-size:13.5px;line-height:1.65;margin-top:2px}.cn.need .cd{color:var(--ink)}
.cn .cr{display:flex;align-items:center;gap:6px;min-height:22px}.cmb{width:28px;padding:0;justify-content:center;opacity:0}.cn:hover .cmb,.cmb:focus-visible,.cmb[aria-expanded=true],.phone .cmb,.nar .cmb{opacity:1}
.phone .cn{margin-left:-14px;grid-template-columns:8px minmax(0,1fr) auto}.phone .cn+.cn::before{left:14px}.phone .xnl .st{width:8px;height:8px}
.cgap{height:26px}.cs{font-size:14.5px;line-height:1.9;margin:0 0 6px}.lk2{color:var(--accent);margin-left:10px;font-size:13.5px}.lk2:hover{text-decoration:underline}
.ck2{display:inline-flex;gap:6px;align-items:center;margin-left:10px;vertical-align:middle}.ck2 .tx{width:200px;height:32px}
.cnew{max-width:560px}.cnew .cq{width:100%}.xnu{margin:10px 0 0}.cm2{display:grid;gap:10px}
.cmh{padding:10px 14px 6px;display:grid;gap:6px;font-size:13px;line-height:1.6}.cmh>div{display:grid;grid-template-columns:3.6em minmax(0,1fr);gap:8px}
`; document.head.append(css); }

/* ---- 工作流：对外发的一步结果不明时，不自己再发，先让你核对 ---- */
REG.fsend = {
  meta: () => ({ t: L("周五提醒志愿者", "Friday volunteer reminder", "金曜のボランティアへのリマインダー"), i: "spark", list: "flows", sub: L("今天 10:40 跑的", "Ran today at 10:40", "今日 10:40 に実行") }),
  render: id => {
    const u = F().fu || "", step = (i, c, more = "") => `<div class="stp" style="border-top:1px solid var(--rule);padding:16px 0"><span class="av num">${i}</span><div><div style="font-weight:530;min-height:24px">${c}</div>${more}</div></div>`;
    const last = u === "sent" ? `<div class="fx low sm">${st("ok")}${L("你 10:51 确认发出去了", "You confirmed at 10:51 that it went out", "10:51 に送信済みと確認しました")}</div>`
      : u === "again" ? `<div class="fx low sm">${st("run")}${L("按你说的再发一次…", "Sending again as you asked…", "ご指示どおり再送しています…")}</div>`
      : `<div class="box" style="margin-top:10px"><div class="b">${L("不知道发出去没有", "Not sure whether it went out", "送信できたか不明です")}</div><p class="low sm" style="margin:4px 0 10px;line-height:1.7">${L("10:42 发到一半网断了。不会自己再发，免得志愿者收到两遍。先去已发送里看一眼。", "The connection dropped mid-send at 10:42. It won't resend on its own, so no one gets it twice. Check Sent first.", "10:42 の送信中に接続が切れました。二重に届かないよう自動では再送しません。まず送信済みを確認してください。")}</p><div class="fx wrap">${bt(L("去已发送里看", "Open Sent", "送信済みを開く"), "toast", none(), "s")}${bt(L("确认发了", "It went out", "送信済み"), "set", "fu=sent", "s")}${bt(L("确认没发，再发一次", "It didn't, send again", "未送信なので再送"), "set", "fu=again", "s q")}</div></div>`;
    return `${hd(id)}<div class="sc"><h1 class="pg" style="margin-bottom:16px">${L("周五提醒志愿者", "Friday volunteer reminder", "金曜のボランティアへのリマインダー")}</h1>${step(1, L("每周五 10:40 开始", "Starts every Friday at 10:40", "毎週金曜 10:40 に開始"), `<div class="fx low sm">${st("ok")}${L("今天", "Today", "今日")}</div>`)}${step(2, L("在「报名表」里找本周的志愿者", "Find this week's volunteers in Signups", "「申込表」から今週のボランティアを探す"), `<div class="fx low sm">${st("ok")}${L("18 位", "18 people", "18 人")}</div>`)}${step(3, L("编辑写一段提醒", "The editor writes a reminder", "編集担当がリマインダーを書く"), `<div class="fx low sm">${st("ok")}${L("你 10:41 看过并点了头", "You read and approved it at 10:41", "10:41 に確認して承認しました")}</div>`)}${step(4, L("发邮件给 18 位志愿者", "Email the 18 volunteers", "18 人のボランティアにメール"), last)}</div>`;
  }
};

/* ---- 来信附件：只存原件，问到哪个才读哪个（用户 2026-12-24）。视频字幕：有就读，没有就直说 ---- */
const art0 = ART, ARTS = () => [...art0(), ["art:5", L("布景清单，请查收", "Set list attached", "セットリストを添付します"), L("5 个附件", "5 files", "添付 5 件"), [L("附件里是布景、价格、合同和搭建录像，麻烦周四前确认。", "Attached are the set list, prices, the contract and a build video. Please confirm by Thursday.", "セット、見積、契約書、設営動画を添付しました。木曜までにご確認ください。")]], ["art:6", L("幕布怎么搭", "Putting up the screen", "スクリーンの張り方"), L("没字幕", "no captions", "字幕なし"), []]];
const ATT = () => [
  ["doc", L("布景清单.pdf", "set-list.pdf", "セットリスト.pdf"), "1.2 MB", 1, 1],
  ["table", L("报价.xls", "quote.xls", "見積.xls"), "86 KB", 1, 1],
  ["doc", L("合同扫描.pdf", "contract-scan.pdf", "契約書スキャン.pdf"), L("40 MB，超过 25 MB 上限，没存", "40 MB, over the 25 MB limit, not kept", "40 MB、上限 25 MB 超えで未保存"), 0, 0],
  ["play", L("搭建录像.mov", "build.mov", "設営動画.mov"), L("18 MB，视频不转文字", "18 MB, video, not transcribed", "18 MB、動画は文字にしません"), 1, 0],
  ["term", L("灯光控制.exe", "lights.exe", "照明制御.exe"), L("3 MB，程序，不打开、不运行", "3 MB, a program, never opened or run", "3 MB、プログラム。開かず実行もしません"), 0, 0]
];
/* 问一个附件：放进输入框，发出去才读；放过的不再放一次 */
A.attask = v => { const [i, n] = ATT()[+v]; if (!S.att.some(a => a.n === n)) S.att.push({ n, i }); foot(); $("#say").focus(); };
REG.art = {
  meta: id => ({ t: ARTS().find(a => a[0] === id)[1], i: "mail", list: "feed", sub: { "art:3": L("视频，18 分钟", "Video, 18 min", "動画、18 分"), "art:5": L("陈默 · 昨天", "Chen Mo · yesterday", "陳黙 · 昨日"), "art:6": L("视频，7 分钟", "Video, 7 min", "動画、7 分") }[id] || "" }),
  render(id) {
    const l = ARTS(), i = l.findIndex(a => a[0] === id), a = l[i], vid = id === "art:3" || id === "art:6";
    const extra = id === "art:5" ? `<div class="h2" style="margin-top:6px">${L("附件", "Attachments", "添付ファイル")}</div>${ATT().map(([ic, n, r, op, ask], k) => `<div class="nt">${I(ic)}<div style="flex:1;min-width:0"><div class="el">${n}</div><div class="low sm num">${r}</div></div>${ask ? bt(L("问", "Ask", "質問"), "attask", k, "s q", `aria-label="${L("问", "Ask about ", "質問：")}${n}"`) : ""}${op ? bt(L("打开", "Open", "開く"), "toast", none(), "s q", `aria-label="${L("打开", "Open ", "開く：")}${n}"`) : ""}</div>`).join("")}<p class="low sm" style="margin-top:10px;line-height:1.7">${L("原件存在这台电脑上，不会自己打开。问到哪个，助理才读哪个。", "Originals are kept on this computer and never open by themselves. The assistant reads one only when you ask about it.", "原本はこのパソコンに保存され、自動では開きません。アシスタントが読むのは、質問された添付だけです。")}</p>${bt(L("在邮箱里打开这封", "Open this email in Mail", "メールでこのメッセージを開く"), "toast", none(), "s q")}`
      : id === "art:1" ? RECHECK() : "";
    const cap = id === "art:3" ? `<p class="low" style="font-size:13.5px">${L(`视频自带的字幕 · ${tok("cl", ["中文（作者上传）", "English（自动生成）"])}。点时间跳过去。`, `The video's own captions · ${tok("cl", ["Chinese (uploaded)", "English (auto-generated)"])}. Tap a time to jump there.`, `動画に付いている字幕 · ${tok("cl", ["中国語（投稿者）", "英語（自動生成）"])}。時刻を押すとそこへ移動します。`)}</p>${[["03:20", L("风大时把音箱往前挪，比调大音量管用。", "In wind, moving the speakers forward beats turning them up.", "風が強いときは、音量を上げるよりスピーカーを前に出すほうが効きます。")], ["07:45", L("低音会顺着水面传得很远，朝岸里摆。", "Low notes carry over water, so face them inland.", "低音は水面を遠くまで伝わるので、岸の内側へ向けます。")], ["12:10", L("开场前放一段人声，走到最后一排听一遍。", "Play a voice before opening and listen from the back row.", "開演前に声を流し、最後列で聞いてみます。")]].map(([t, x]) => `<p><button class="tok num" style="font-size:13px;margin-right:12px" data-a="toast" data-v="${none()}">${t}</button>${x}</p>`).join("")}`
      : id === "art:6" ? `<p class="low" style="font-size:13.5px">${L("这个视频没有字幕，只留了标题和简介。", "This video has no captions, so only the title and description are kept.", "この動画には字幕がないため、タイトルと説明だけを残しています。")}</p><p>${L("简介：三个人二十分钟搭好六米幕布，地面要平。", "Description: three people, twenty minutes, a six-metre screen on level ground.", "説明：3 人で 20 分、6 メートルのスクリーンを平らな地面に張ります。")}</p>${bt(L("在 YouTube 看", "Watch on YouTube", "YouTube で見る"), "toast", none(), "s q")}` : "";
    return `${hd(id)}<div class="sc"><article class="doc"><h1>${a[1]}</h1>${vid ? `<div class="fx" style="aspect-ratio:16/6;border-radius:14px;background:var(--mist);justify-content:center;margin-bottom:14px;color:var(--low)">${I("play")}</div>` : ""}${cap}${vid ? "" : a[3].map((p, j) => `<p>${i || j ? p : `<mark>${p}</mark>`}</p>`).join("")}</article>${extra}</div>`;
  }
};

/* ---- 资料变了：列出照旧版写过的地方，按在哪分好，逐条定；看完有一句交代 ---- */
const REROWS = () => [
  ["doc", L("文稿", "Document", "文書"), L("周六入场指引，第二段", "Saturday entry guide, paragraph 2", "土曜の入場案内、第 2 段落"), L("写的还是南门、19:00", "Still says south gate, 19:00", "南門・19:00 のまま"), "doc:guide"],
  ["code", L("报名页", "Signup page", "申込ページ"), L("入场说明", "Entry note", "入場の説明"), L("入口没改", "Gate not updated", "入口が古いまま"), "code:signup"],
  ["note", L("结论", "Conclusion", "結論"), L("露台能坐 120 人", "The terrace seats 120", "テラスは 120 人座れる"), L("新版写的是 100", "The new version says 100", "新しい版では 100"), ""],
  ["clip", L("简报", "Brief", "ブリーフ"), L("周五简报第 2 条", "Friday brief, item 2", "金曜ブリーフの 2 項目め"), L("引用了旧的开门时间", "Quotes the old opening time", "古い開場時刻を引用"), ""]
];
const RECHECK = () => {
  if (F().rn) return `<div class="nt" style="margin-top:26px">${st("ok")}<span class="low">${L("新版没有影响到照它写过的地方。", "Nothing written from this source is affected by the new version.", "新しい版の影響を受ける箇所はありません。")}</span></div>`;
  const R = REROWS(), left = R.filter((_, j) => !F()["re" + j]).length;
  return `<div class="h2" style="margin-top:26px">${L("照旧版写的，要重看", "Written from the old version", "古い版をもとに書いた箇所")}<span class="low sm num">${left ? left : ""}</span></div>${left ? "" : `<div class="nt">${st("ok")}<span class="low">${L("都看过了。", "All checked.", "すべて確認しました。")}</span></div>`}${R.map(([ic, k, t, why], j) => { const d = F()["re" + j]; return `<div class="nt" data-re="${j}">${I(ic)}<div style="flex:1;min-width:0"><div class="el"><span class="low">${k} · </span>${t}</div><div class="low sm">${d ? (d === "fix" ? L("助理改好了，等你看", "Fixed by the assistant, for you to review", "アシスタントが直しました。確認待ち") : L("你说不受影响", "You marked it unaffected", "影響なしにしました")) : why}</div></div>${d ? st("ok") : `${bt(j === 2 ? L("重新核对", "Recheck", "再確認") : L("让助理改", "Have it fixed", "直してもらう"), "re", j + "|fix", "s")}${bt(L("不受影响", "Unaffected", "影響なし"), "re", j + "|no", "s q")}`}</div>`; }).join("")}<p class="low sm" style="margin-top:10px;line-height:1.7">${L("改之前都会先给你看；结论只标出来，不替你改。", "Every change is shown to you first. Conclusions are only flagged, never changed for you.", "変更はすべて先にお見せします。結論は印を付けるだけで、勝手には変えません。")}</p>`;
};
A.re = v => { const [j, d] = v.split("|"); F()["re" + j] = d; draw(); setTimeout(() => $(`[data-re] button`)?.focus({ preventScroll: true })); toast(d === "fix" ? L("助理在改，改好了给你看", "The assistant is on it and will show you", "アシスタントが修正中です。終わったらお見せします") : L("记下了：不受影响", "Noted as unaffected", "影響なしとして記録しました"), () => { delete F()["re" + j]; draw(); }); };

const lkAt = (o = {}, see = "") => { S.pop = null; Object.assign(F(), { cloud: true, svst: "", lk: "", rmc: "", cmk: "", jk: 0, jc: 0, nomod: "", judge: "", jm: "", jgone: "", ws: 0, mcp: "", mq: "" }, o); one("set:links"); if (see) requestAnimationFrame(() => $(see)?.scrollIntoView({ block: "center" })); };
batch("124-1", () => ({ n: L("资料与连接", "Sources and connections", "資料と接続"), s: [
  ["links", L("一页写完", "All on one page", "1 ページで完結"), L("服务两行字，判断与搜索两句话，最下面一个框连新的；断了的那个前面橙点，按钮就在那一行", "Services in two lines each, judgment and search in two sentences, one box to connect more. The broken one gets an orange dot and its button on the same line", "サービスは 2 行、判断と検索は 2 文、新規接続は入力欄ひとつ。切れたものはオレンジの点とその行のボタン"), () => lkAt({ cloud: false })],
  ["links-empty", L("还没连", "Nothing yet", "未接続"), L("网页搜索自带就能用；框下面列着常用的", "Built-in web search already works; common ones under the box", "Web 検索は内蔵で使え、よく使うものは入力欄の下に"), () => lkAt({ lk: "empty" })],
  ["links-load", L("读取中、读不到", "Loading, or failed", "読み込み中・失敗"), L("读的时候行先占着位；读不到时说连接本身没事", "Rows hold their place while loading; a failure says the connections are fine", "読み込み中は行の位置を確保し、失敗時は接続自体は無事と伝える"), () => { lkAt({ lk: "load" }); setTimeout(() => { if (F().lk === "load") { F().lk = "err"; draw(); } }, 1600); }],
  ["service-off", L("对方收回", "Withdrawn", "相手側で取り消し"), L("那一行换成出了什么事，重新授权就在右边", "That row says what happened; Sign in again sits on its right", "その行で何が起きたかを示し、右に再認証"), () => lkAt({ svst: "off" })],
  ["service-rate", L("暂时限流", "Rate limited", "一時制限"), L("那一行说几点自动再查，没有按钮", "That row says when it rechecks; no button", "その行で再確認の時刻を示し、ボタンなし"), () => lkAt({ svst: "rate" })],
  ["service-menu", L("更多", "More", "その他"), L("「⋯」里先说谁在用、能碰到哪，再是检查、换账号、停用、移除", "The ⋯ menu says who uses it and what it reaches, then check, switch, turn off, remove", "「⋯」に使用先と範囲、続けて確認・切替・オフ・削除"), () => { lkAt(); A.cmo("gh"); }],
  ["remove", L("移除前", "Before removing", "削除の前に"), L("就在「⋯」里说清停掉什么、留下什么，只想暂停就停用", "Right in the ⋯ menu: what stops, what stays; turn off to pause instead", "「⋯」の中で止まるもの・残るものを示し、一時停止ならオフ"), () => { lkAt(); A.cmo("gh"); A.rmv("gh"); }],
  ["judge-key", L("连上 TypeSafe", "Connect TypeSafe", "TypeSafe に接続"), L("选 TypeSafe 时，那句话后面当场多一个密钥框，连上后规则不用改，能撤销", "A key box appears right after the sentence; rules unchanged; undoable", "文のすぐ後にキー欄。ルールはそのまま、取り消し可"), () => { lkAt({ jk: 1 }, ".cs"); setTimeout(() => $("#jkey")?.focus({ preventScroll: true })); }],
  ["judge-clash", L("规则同名", "Same-named rules", "同名のルール"), L("一行橙点，一下用自己的，能换回来", "One orange-dot line; use yours in one step and switch back any time", "オレンジの点の一行。ワンステップで自分のものに、いつでも戻せる"), () => lkAt({ jc: 1 }, ".cn.need")],
  ["judge-nomodel", L("没有模型", "No model", "モデルなし"), L("收进来的先放「未分」，选好模型接着分", "New items wait in Unsorted until a model is chosen", "モデルを選ぶまで新着は「未分類」に"), () => lkAt({ nomod: 1 }, ".cn.need")],
  ["search-key", L("换搜索要密钥", "Search needs a key", "検索にキーが必要"), L("点着换到要密钥的，句子后面当场多一个框", "Switch to one that needs a key and a box appears after the sentence", "キーが必要なものに切り替えると文の後に入力欄"), () => lkAt({ ws: 2 }, ".cs + .cs")],
  ["nolink", L("没有现成的", "Nothing ready-made", "既製の接続なし"), L("框里打名字找不到：有 MCP 就填，能导出就盯文件夹，都不行就记下", "A name with no match: MCP if it has one, an export folder if it can, otherwise note it", "名前が見つからないとき：MCP があれば入力、書き出せればフォルダ、無理なら記録"), () => lkAt({ mq: L("飞书", "Lark", "Lark") }, ".cnew")],
  ["mcp", L("填 MCP 地址", "An MCP address", "MCP アドレス"), L("框里打网址，下面当场多出登录头和两个等待时间", "Type a URL and the header and two timeouts appear right below", "URL を入力すると、すぐ下にヘッダーと 2 つの待ち時間"), () => lkAt({ mq: "https://mcp.riverside.example" }, ".cnew")],
  ["mcp-try", L("在试", "Testing", "テスト中"), L("连上地址、登录、读它能做的事，一行走完，能停", "Reach, sign in, read what it can do, in one line; can stop", "接続・ログイン・読み込みを一行で。中止可"), () => { lkAt({ mq: "https://mcp.riverside.example", mcp: "try" }, ".cnew"); }],
  ["mcp-bad", L("连不上", "Failed", "接続失敗"), L("错在哪一格就标在哪一格，填的都留着", "Marks the field at fault and keeps what you typed", "原因の欄に印を付け、入力内容は残す"), () => lkAt({ mq: "https://mcp.riverside.example", mcp: "bad" }, ".cnew")],
  ["mcp-ok", L("连上了", "Connected", "接続完了"), L("框清空，服务里多一行，一句话说它能做什么", "The box clears and a new service line says what it does", "入力欄が空になり、サービスに一行追加"), () => lkAt({ mcp: "ok" })],
  ["flow-unknown", L("结果不明", "Unknown result", "結果不明"), L("对外发的一步断在半路：不自己再发，先让你核对", "A send broke off midway: no automatic resend; you check first", "送信が途中で切れたら自動再送せず、先に確認してもらう"), () => { F().fu = ""; one("fsend"); }],
  ["attach", L("来信附件", "Attachments", "添付ファイル"), L("只存原件，列名字和大小；能打开，也能问", "Originals only, with name and size; open one or ask about it", "原本だけを保存し、名前とサイズを表示。開くことも質問もできる"), () => one("art:5")],
  ["attach-ask", L("问一个附件", "Asking about one", "添付を質問"), L("点「问」放进输入框，发出去才读这一个", "Ask puts it in the message box; it is read only once you send", "「質問」で入力欄に入り、送信して初めて読む"), () => { one("art:5"); A.attask(0); }],
  ["captions", L("有字幕", "With captions", "字幕あり"), L("只用视频自带的，带时间，能换语言", "Only the video's own, with times and languages", "動画に付いている字幕だけ。時刻と言語切替つき"), () => one("art:3")],
  ["no-captions", L("没字幕", "Without", "字幕なし"), L("直说只留了标题和简介，不转录音", "Says only the title and description were kept; no transcription", "タイトルと説明だけ残したと伝え、文字起こしはしない"), () => one("art:6")],
  ["recheck", L("资料变了", "Source changed", "資料が変わった"), L("照旧版写的地方按在哪分好，逐条定，看完有交代", "Places written from the old version, grouped, decided one by one", "古い版をもとに書いた箇所を場所ごとに並べ、1 件ずつ決める"), () => { F().rn = 0; [0, 1, 2, 3].forEach(i => { delete F()["re" + i]; }); one("art:1"); }],
  ["recheck-none", L("没受影响", "Nothing affected", "影響なし"), L("新版没碰到照它写过的地方，也说一声", "Says so when nothing written from it is affected", "影響がないときもひとこと伝える"), () => { F().rn = 1; one("art:1"); }]
] }));
