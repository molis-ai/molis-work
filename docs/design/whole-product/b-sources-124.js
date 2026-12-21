/* 124-1 资料与连接：从 12-14 的初版接着细化，12-21 按用户「太乱」重画成统一列表（改了什么、为什么写在 README「124-1 怎么做」）。
   一张列表、一个服务的几种状态、移除前、网页搜索、判断、连一个新的、自己接一个、工作流结果不明、来信附件、视频字幕、资料变了。全部是模拟数据。 */

/* ---- 资料与连接：重画（用户 2026-12-21：「还是太乱」）。
   用 91-0c 的统一列表：一张安静的表，每行是状态、名字、它替你做什么、最近一次；点一行进它自己的一页，Esc 回来。
   不开右边那一列，也不在列表里展开；看、找、写、盯着放到每个服务自己的那一页，四行字 ---- */
const svState = k => (k === "drive" ? (F().cloud ? "" : "old") : k === "gh" ? F().svst || "" : "");
const SV = () => [
  { k: "drive", n: "Google Drive", a: L("河岸团队盘", "Riverside team drive", "川辺チームのドライブ"), x: L("来信附件和文稿从这里读", "Attachments and documents read from here", "添付と文書をここから読む"), t: "10:20",
    cap: [L("文件", "Files", "ファイル"), L("文件", "Files", "ファイル"), L("上传、改名", "Upload, rename", "アップロード、名前変更"), L("最近改过的文件进信息流", "Recently changed files go to the feed", "最近変わったファイルをフィードへ")],
    reach: [[L("河岸团队盘", "Riverside team drive", "川辺チームのドライブ"), L("读写", "read, write", "読み書き")]],
    u: [[I("spark"), L("每周收集来信", "Weekly letters", "毎週の手紙集め"), "flow"], [I("doc"), L("周六入场指引的附件", "Attachments in the Saturday entry guide", "土曜の入場案内の添付"), "doc:guide"]] },
  { k: "gh", n: "GitHub", a: "riverside", x: L("通知进信息流，报名页在读仓库", "Notifications to the feed; the signup page reads repos", "通知をフィードへ、申込ページがリポジトリを読む"), t: L("2 分钟前", "2 min ago", "2 分前"),
    cap: [L("issue、PR 和文件", "Issues, pull requests, files", "Issue、PR、ファイル"), L("issue 和 PR", "Issues and pull requests", "Issue と PR"), L("开 issue、评论、关闭", "Open, comment on, close issues", "Issue の作成・コメント・クローズ"), L("通知进信息流", "Notifications go to the feed", "通知をフィードへ")],
    reach: [["riverside/web", L("读写", "read, write", "読み書き")], ["riverside/posters", L("只读", "read-only", "読み取りのみ")]],
    u: [[I("inbox"), L("信息流 · GitHub 通知", "Feed · GitHub notifications", "フィード · GitHub 通知"), "feed"], [I("code"), L("开发者 · 报名页场次选择", "Developer · Session picker", "開発者 · 申込ページの回選択"), "code:signup"]] },
  { k: "mail", n: L("邮箱", "Mail", "メール"), a: "Gmail", x: L("来信进信息流", "Mail goes to the feed", "メールをフィードへ"), t: L("刚刚", "Just now", "たった今"),
    cap: [L("来信和附件", "Mail and attachments", "メールと添付"), L("邮件", "Mail", "メール"), L("起草、发送、回复", "Draft, send, reply", "下書き・送信・返信"), L("新来信进信息流", "New mail goes to the feed", "新着メールをフィードへ")], reach: [],
    u: [[I("inbox"), L("信息流 · 来信", "Feed · Mail", "フィード · メール"), "feed"]] },
  { k: "cal", n: L("日历", "Calendar", "カレンダー"), a: "Google", x: L("日程进日历", "Events go to Calendar", "予定をカレンダーへ"), t: "09:00",
    cap: [L("日程", "Events", "予定"), "", L("建、改日程", "Create, change events", "予定の作成・変更"), L("改过的日程进日历", "Changed events go to Calendar", "変わった予定をカレンダーへ")], reach: [],
    u: [[I("cal"), L("日历", "Calendar", "カレンダー"), "cal"]] },
  { k: "feed", n: L("订阅与视频", "Feeds and video", "フィードと動画"), a: "RSS · YouTube", x: L("3 个订阅进信息流", "3 subscriptions to the feed", "購読 3 件をフィードへ"), t: L("1 小时前", "1 hr ago", "1 時間前"),
    cap: [L("文章和视频自带的字幕", "Articles and the video's own captions", "記事と動画の字幕"), "", "", L("新文章、新视频进信息流", "New posts and videos go to the feed", "新しい記事・動画をフィードへ")], reach: [],
    u: [[I("inbox"), L("信息流 · 3 个订阅", "Feed · 3 subscriptions", "フィード · 購読 3 件"), "feed"]] },
  ...(F().mcp === "ok" ? [{ k: "venue", n: L("场地系统", "Venue system", "会場システム"), a: "MCP", x: L("你自己接的", "Added by you", "自分で追加"), t: L("刚刚", "Just now", "たった今"),
    cap: [L("空档和设备", "Free dates, equipment", "空き日と機材"), L("空档", "Free dates", "空き日"), L("订场地、退订", "Book, cancel", "予約・取消"), ""], reach: [], u: [] }] : [])
];
const svOf = k => SV().find(x => x.k === k) || SV()[1];
const CAPS = () => [L("看", "Read", "読む"), L("找", "Search", "探す"), L("写", "Write", "書く"), L("盯着", "Watch", "見守る")];
const WSRC = () => [[L("自带搜索", "Built-in search", "内蔵の検索"), L("不用密钥", "No key needed", "キー不要"), "ok"], ["Tavily", L("连着", "Connected", "接続済み"), "ok"], ["Brave", L("要填密钥", "Needs a key", "キーが必要"), ""], ["DeepSeek", L("要填密钥", "Needs a key", "キーが必要"), ""]];
const svRow = x => { const s = svState(x.k); return { v: "lk:" + x.k, a: "lk", n: x.n, s: s === "old" || s === "off" ? "you" : "", sum: { old: L("授权过期，2 处停着", "Sign-in expired, 2 things paused", "認証切れ、2 か所停止中"), off: L("对方收回了授权", "Access withdrawn", "相手側で取り消し"), rate: L("暂时限流，14:32 再查", "Rate limited, rechecks 14:32", "一時制限中、14:32 に再確認") }[s] || x.x, t: s === "old" ? L("10:20 起", "Since 10:20", "10:20 から") : x.t }; };
const LH = (t, extra = "") => `<div class="lh"><h1 class="pg">${t}</h1><span class="sp"></span>${extra}</div>`;
const LINKS = () => {
  const lk = F().lk || "", add = bt(I("plus") + L("连一个新的", "Connect another", "新しく接続"), "lk", "lk:new", "newb"), title = L("资料与连接", "Connections", "資料と接続");
  if (lk === "load") return LH(title) + `<div class="lrs" style="margin-top:14px">${[62, 48, 56, 40, 52].map(w => `<div class="rw lr"><span class="lead">${st("")}</span><span class="sk" style="width:${w}%;margin:0"></span></div>`).join("")}</div>`;
  if (lk === "err") return LH(title) + `<div class="lg">${L("没读到连接列表", "Couldn't read the connection list", "接続の一覧を読み込めませんでした")}</div><p class="low" style="margin:0 0 14px">${L("连接本身没受影响，用到它们的地方照常在跑。", "The connections themselves are fine, and what uses them keeps running.", "接続そのものは問題なく、使っている処理もそのまま動いています。")}</p>${bt(L("再读一次", "Try again", "もう一度"), "set", "lk=", "s")}`;
  if (lk === "empty") return LH(title, add) + `<p class="low" style="margin:6px 0 0">${L("还没连别的服务。网页搜索用自带的，已经能查。", "Nothing else is connected yet. Web search uses the built-in one and already works.", "ほかのサービスはまだ接続していません。Web 検索は内蔵のものですでに使えます。")}</p><div class="lg">${L("常用的，登录就连上", "Common ones, sign in to connect", "よく使うもの（ログインで接続）")}</div><div class="lrs">${["Google Drive", "GitHub", L("邮箱", "Mail", "メール"), L("日历", "Calendar", "カレンダー"), L("订阅与视频", "Feeds and video", "フィードと動画")].map(n => lrow({ a: "toast", v: L("会打开它的登录页", "Opens its sign-in page", "ログインページを開きます"), n, sum: L("登录就连上", "Sign in to connect", "ログインで接続") }, { full: 1 })).join("")}</div>`;
  const sv = SV(), need = sv.filter(x => ["old", "off"].includes(svState(x.k))).length, w = +(F().ws || 0);
  const jx = F().nomod ? L("没有能用的模型，规则停着", "No model to use, rules paused", "使えるモデルがなく、ルール停止中") : F().judge ? L("用判断服务", "Uses the judgment service", "判断サービスを使用") : L("用默认模型", "Uses the default model", "既定のモデルを使用");
  return LH(title, add) + `<div class="lg">${L("服务", "Services", "サービス")}<span class="num">${sv.length}</span></div><div class="lrs">${sv.map(x => lrow(svRow(x), { full: 1 })).join("")}</div>
  <div class="lg">${L("判断与搜索", "Judgment and search", "判断と検索")}</div><div class="lrs">${[{ v: "lk:model", a: "toast", n: L("默认模型", "Default model", "既定のモデル"), s: F().nomod ? "you" : "", sum: F().nomod ? L("还没选", "Not chosen yet", "未選択") : L("DeepSeek V4，连得上", "DeepSeek V4, reachable", "DeepSeek V4、接続可") }, { v: "lk:judge", a: "lk", n: L("判断", "Judgment", "判断"), s: F().nomod || F().jc === 1 ? "you" : "", sum: F().jc === 1 ? L("两条规则同名，等你定", "Two rules share a name; your call", "同名のルールが 2 つ、確認待ち") : jx }, { v: "lk:srch", a: "lk", n: L("网页搜索", "Web search", "Web 検索"), sum: WSRC()[w][0] }].map(r => lrow(r, { full: 1 })).join("")}</div>${need ? "" : ""}`;
};
{ const set0 = REG.set.render; REG.set.render = id => (id === "set:links" ? `${hd(id)}<div class="sc">${LINKS()}</div>` : set0(id)); }
SET.links = LINKS;

/* ---- 列表里点一行进去的那一页：服务、判断、网页搜索、连一个新的、自己接一个。Esc 或「‹ 资料与连接」回来 ---- */
const LKT = k => ({ judge: L("判断", "Judgment", "判断"), srch: L("网页搜索", "Web search", "Web 検索"), new: L("连一个新的", "Connect another", "新しく接続"), mcp: L("自己接一个", "Add your own", "自分で追加") }[k] || svOf(k).n);
const upOf = k => (k === "mcp" ? "lk:new" : "set:links");
const BACK = k => `<button class="bt q s lkb" data-a="lk" data-v="${upOf(k)}">${I("back")}${k === "mcp" ? L("连一个新的", "Connect another", "新しく接続") : L("资料与连接", "Connections", "資料と接続")}</button>`;
A.lk = v => { F().rmc = false; F().jk = 0; open(v, { place: true }); };
document.addEventListener("keydown", e => { const c = S.p[S.fp]?.cur || ""; if (e.key !== "Escape" || !c.startsWith("lk:") || e.target.closest?.("input,textarea") || S.pop || S.dlg) return; e.stopImmediatePropagation(); if (F().rmc) { F().rmc = false; return draw(); } A.lk(upOf(c.slice(3))); }, true);
const sec = (t, body) => body ? `<div class="lg">${t}</div>${body}` : "";
const kvs = rows => `<div class="lkv">${rows.map(([a, b]) => `<div><span class="low">${a}</span><span>${b}</span></div>`).join("")}</div>`;
const SVP = k => {
  const x = svOf(k), s = svState(k), n = x.n, paused = s === "old" || s === "off";
  const line = {
    "": [st("ok"), L(`连着 · ${x.a} · 2 分钟前查过`, `Connected · ${x.a} · checked 2 min ago`, `接続済み · ${x.a} · 2 分前に確認`), bt(L("检查", "Check", "確認"), "toast", L("连得上", "Reachable", "接続できます"), "s")],
    old: [st("you"), L("10:20 授权过期了。用到它的地方停在原处，重新授权后接着跑，设置都在。", "Sign-in expired at 10:20. What uses it waits where it is and resumes after you sign in; settings are kept.", "10:20 に認証が切れました。使っている処理はその場で止まり、再認証すると続きから動きます。設定はそのままです。"), bt(L("重新授权", "Sign in again", "再認証"), k === "drive" ? "cloud" : "set", k === "drive" ? "" : "svst=", "p")],
    off: [st("you"), L(`${n} 那边收回了授权。已经读到的都还在，新的读不到。`, `${n} withdrew access. What was already read stays; nothing new arrives.`, `${n} 側でアクセスが取り消されました。読み込み済みのものは残り、新着は届きません。`), bt(L("重新授权", "Sign in again", "再認証"), "set", "svst=", "p")],
    rate: [st(""), L(`${n} 让慢一点，14:32 自动再查，不用做什么。`, `${n} asked us to slow down. It rechecks by itself at 14:32; nothing to do.`, `${n} から間隔を空けるよう求められています。14:32 に自動で再確認するので、操作は不要です。`), ""]
  }[s];
  const caps = x.cap.map((c, i) => [CAPS()[i], c ? (i === 2 ? `${c}<span class="low">${L("，每次先问你", ", always asks first", "（毎回確認）")}</span>` : c) : `<span class="low">${L("不做", "No", "なし")}</span>`]);
  const acts = F().rmc ? `<div class="lkc"><div class="b">${L(`移除 ${n}？`, `Remove ${n}?`, `${n} を削除しますか？`)}</div><p class="low">${L("用到它的地方不再更新，已经收进来的都留着。对方那边的授权还在，要收回请到它的设置里。只想暂停就停用，随时能启用。", "What uses it stops updating; everything already brought in stays. Access granted on the service stays there, so revoke it in its settings. To pause instead, turn it off and back on any time.", "使っている処理は更新されなくなり、取り込み済みのものは残ります。相手側の許可は残るので、取り消すにはその設定で行ってください。一時停止ならオフにすればいつでも戻せます。")}</p><div class="fx">${bt(L("取消", "Cancel", "キャンセル"), "set", "rmc=", "s q")}<span class="sp"></span>${bt(L("停用", "Turn off", "オフにする"), "toast", L("停用了，随时能启用", "Turned off. Turn it on any time", "オフにしました。いつでも戻せます"), "s")}${bt(L("移除", "Remove", "削除"), "toast", L(`移除了 ${n}`, `Removed ${n}`, `${n} を削除しました`), "s bad")}</div></div>`
    : `<div class="fx wrap lka">${bt(L("换账号", "Switch account", "アカウント切替"), "toast", none(), "s")}${bt(L("停用", "Turn off", "オフにする"), "toast", L("停用了，随时能启用", "Turned off. Turn it on any time", "オフにしました。いつでも戻せます"), "s")}${bt(L("移除", "Remove", "削除"), "rmv", "", "s")}</div>`;
  return `${LH(n)}<div class="lks">${line[0]}<span>${line[1]}</span>${line[2] ? `<span class="sp"></span>${line[2]}` : ""}</div>${sec(L("能做什么", "What it can do", "できること"), kvs(caps))}${sec(L("能碰到", "Can reach", "範囲"), x.reach.length ? kvs(x.reach.map(([a, b]) => [b, a])) : "")}${sec(L("谁在用", "Used by", "使っているところ"), x.u.length ? `<div class="lrs">${x.u.map(([ic, t, v]) => `<button class="rw lr" data-a="open" data-v="${v}"><span class="lead">${ic}</span><span class="nm el" style="font-weight:450">${t}</span><span class="tm" style="width:auto">${paused ? `<span style="color:var(--wait)">${L("停着", "Paused", "停止中")}</span>` : ""}</span></button>`).join("")}</div>` : "")}${acts}`;
};
A.rmv = () => { F().rmc = 1; draw(); $(".lkc .bt")?.focus({ preventScroll: true }); };

/* 判断：一句话说现在用什么；要换就地填密钥；规则同名时一下用自己的；连模型都没有时说清停在哪 */
const JP = () => {
  const now = F().nomod
    ? `<div class="lks">${st("you")}<span>${L("还没有能用的模型。收进来的先放在「未分」，规则先停着；选好模型就接着分，不会漏。", "No model to use yet. New items wait in Unsorted and rules pause. Choose a model and sorting picks up where it stopped.", "使えるモデルがまだありません。新着は「未分類」に入り、ルールは止まります。モデルを選ぶと続きから振り分けます。")}</span><span class="sp"></span>${bt(L("选一个模型", "Choose a model", "モデルを選ぶ"), "set", "nomod=", "p")}</div>`
    : F().judge ? `<div class="lks">${st("ok")}<span>${L("用判断服务。断开后回到默认模型，规则不用改。", "Uses the judgment service. Disconnect and the default model takes over, rules unchanged.", "判断サービスを使用中。切断すると既定のモデルに戻り、ルールはそのままです。")}</span><span class="sp"></span>${bt(L("断开", "Disconnect", "切断"), "set", "judge=", "s")}</div>`
    : `<div class="lks">${st("ok")}<span>${L("用默认模型 DeepSeek V4。分拣、推荐和规则都照常，功能都在。", "Uses the default model, DeepSeek V4. Sorting, suggestions and rules all work.", "既定のモデル DeepSeek V4 を使用。振り分け・おすすめ・ルールはすべて使えます。")}</span></div>`;
  const key = F().nomod || F().judge ? "" : F().jk ? `<div class="fx" style="max-width:520px"><input class="tx" id="jkey" style="flex:1" type="password" aria-label="${L("判断服务的密钥", "Judgment service key", "判断サービスのキー")}" placeholder="${L("密钥，只存在这台电脑", "Key, kept on this computer only", "キー（このパソコンにのみ保存）")}">${bt(L("连上", "Connect", "接続"), "jcon", "", "p")}</div>` : `<p class="low" style="margin:0 0 10px">${L("有判断服务的话，连上后改用它，规则不用改。", "If you have a judgment service, connect it and it takes over without changing your rules.", "判断サービスがあれば、接続すると切り替わり、ルールの変更は不要です。")}</p>${bt(L("连上判断服务", "Connect a judgment service", "判断サービスに接続"), "jkey", "", "s")}`;
  const clash = F().jc === 1 ? `<div class="lkc"><div class="b">${L("「重要来信」有两条", "Two rules named Important mail", "「重要なメール」が 2 つあります")}</div><p class="low">${L("信息流也带了一条同名的，现在用的是它的。你改过的那条可以盖过它，随时能换回来。", "The feed brings one with the same name and it's the one in use. Yours can replace it, and you can switch back any time.", "フィードにも同名のルールがあり、今はそちらが使われています。あなたのものに置き換えられ、いつでも戻せます。")}</p><div class="fx">${bt(L("留信息流的", "Keep the feed's", "フィードのものを使う"), "set", "jc=2", "s q")}<span class="sp"></span>${bt(L("用我的", "Use mine", "自分のものを使う"), "jmine", "", "p")}</div></div>` : "";
  return `${LH(L("判断", "Judgment", "判断"))}${clash}${now}${key ? `<div class="lg">${L("判断服务", "Judgment service", "判断サービス")}</div>${key}` : ""}<p class="low sm" style="margin-top:28px">${L("规则在「判断规则」里改；这里只管用什么判断。", "Edit rules under Judgment rules. This only sets what does the judging.", "ルールの編集は「判断ルール」で。ここでは判断に何を使うかだけを決めます。")}</p>`;
};
A.jkey = () => { F().jk = 1; draw(); $("#jkey")?.focus(); };
A.jcon = () => { F().judge = 1; F().jk = 0; draw(); toast(L("判断服务连上了，规则照旧", "Judgment service connected, rules unchanged", "判断サービスに接続しました。ルールはそのままです"), () => { F().judge = 0; draw(); }); };
A.jmine = () => { F().jc = 3; draw(); toast(L("「重要来信」用你的了", "Important mail now uses yours", "「重要なメール」はあなたのものになりました"), () => { F().jc = 1; draw(); }); };

/* 网页搜索：选一个，助理查资料和信息流的网页查询都跟着它；要密钥的先填 */
const WP = () => `${LH(L("网页搜索", "Web search", "Web 検索"))}<p class="low" style="margin:6px 0 0">${L("助理查资料、信息流里的网页查询都用这里选的。", "The assistant and the feed's web queries use the one chosen here.", "アシスタントの調べものとフィードの Web 検索は、ここで選んだものを使います。")}</p><div class="lg">${L("用哪个", "Which one", "どれを使うか")}</div><div class="lrs">${WSRC().map(([n, t, s], i) => `<button class="rw lr" data-a="${s ? "set" : "toast"}" data-v="${s ? "ws=" + i : esc(L(`先填 ${n} 的密钥`, `Enter a ${n} key first`, `先に ${n} のキーを入力してください`))}" aria-pressed="${+(F().ws || 0) === i}"><span class="lead">${+(F().ws || 0) === i ? st("ok") : st("")}</span><span class="nm el">${n}</span><span class="tm" style="width:auto">${t}</span></button>`).join("")}</div><p class="low sm" style="margin-top:14px">${L("密钥只存在这台电脑。", "Keys stay on this computer.", "キーはこのパソコンにだけ保存されます。")}</p>`;

/* 连一个新的：先找；常用的登录就连上；没有的自己接，或者照三条路走 */
const NP = () => {
  const q = F().mq || "";
  const found = q ? `<div class="lg">${L(`${q}还没有现成的连接，可以这样接`, `No ready-made connection for ${q}. Other ways in`, `${q} 用の既製の接続はありません。ほかの方法`)}</div><div class="lrs">${[[L("它有 MCP 地址", "It has an MCP address", "MCP アドレスがある"), L("自己接一个", "Add your own", "自分で追加"), "lk", "lk:mcp"], [L(`让${q}定时导出到一个文件夹`, `Have ${q} export to a folder`, `${q} から定期的にフォルダへ書き出す`), L("选文件夹，这里盯着它", "Choose a folder to watch", "見守るフォルダを選ぶ"), "toast", none()], [L("都不行", "Neither works", "どちらも無理"), L("先记下，有了告诉你", "Note it; you'll hear when there is one", "記録して、できたらお知らせ"), "toast", L("记下了", "Noted", "記録しました")]].map(([n, x, a, v]) => lrow({ n, sum: x, a, v }, { full: 1 })).join("")}</div>`
    : `<div class="lg">${L("常用的，登录就连上", "Common ones, sign in to connect", "よく使うもの（ログインで接続）")}</div><div class="lrs">${[["Notion", L("页面和数据库", "Pages and databases", "ページとデータベース")], ["Slack", L("频道消息", "Channel messages", "チャンネルのメッセージ")], ["Linear", L("任务", "Issues", "タスク")], ["Google Drive", L("已连着", "Already connected", "接続済み")]].map(([n, x]) => lrow({ n, sum: x, a: "toast", v: L("会打开它的登录页", "Opens its sign-in page", "ログインページを開きます") }, { full: 1 })).join("")}</div><div class="lg">${L("没有的", "Not listed", "一覧にない")}</div><div class="lrs">${lrow({ n: L("自己接一个", "Add your own", "自分で追加"), sum: L("填 MCP 地址或本机命令", "MCP address or local command", "MCP アドレスかローカルコマンド"), a: "lk", v: "lk:mcp" }, { full: 1 })}</div>`;
  return `${LH(L("连一个新的", "Connect another", "新しく接続"))}<input class="tx" style="max-width:520px;margin-top:10px" aria-label="${L("找一个服务", "Find a service", "サービスを探す")}" placeholder="${L("找一个服务", "Find a service", "サービスを探す")}" value="${esc(q)}">${found}`;
};

/* 自己接一个：只问三样（名字、地址、登录头）；等多久收在一行里；先试再用。在试、连不上、连上了 */
const MP = () => {
  const m = F().mcp || "", bad = m === "bad", cmd = F().mx;
  const field = (lab, inp) => `<label class="lkf"><span class="low sm">${lab}</span>${inp}</label>`;
  const form = `<div class="lkform">${field(L("名字", "Name", "名前"), `<input class="tx" value="${L("场地系统", "Venue system", "会場システム")}">`)}${cmd ? field(L("本机命令", "Local command", "ローカルコマンド"), `<input class="tx" value="npx venue-mcp">`) : field(L("地址", "Address", "アドレス"), `<input class="tx" value="https://mcp.riverside.example">`)}${cmd ? `<p class="low sm" style="margin:0">${L("在沙箱里运行；第一次运行前会问你。", "Runs in the sandbox and asks before its first run.", "サンドボックスで動き、初回の実行前に確認します。")}</p>` : field(L("登录头", "Sign-in header", "ログインヘッダー"), `<div class="fx"><input class="tx" style="flex:1" value="X-Venue-Key" aria-label="${L("登录头的名字", "Header name", "ヘッダー名")}"><input class="tx" style="flex:1.4${bad ? ";box-shadow:0 0 0 1.5px var(--bad)" : ""}" type="password" value="········" aria-label="${L("登录头的值", "Header value", "ヘッダーの値")}" ${bad ? 'aria-invalid="true" aria-describedby="mcpe"' : ""}></div>${bad ? `<span class="sm" id="mcpe" style="color:var(--bad)">${L("对方说没有权限（401）。看看 X-Venue-Key 的值对不对。", "It said access denied (401). Check the value of X-Venue-Key.", "アクセスが拒否されました（401）。X-Venue-Key の値を確認してください。")}</span>` : `<span class="low sm">${L("值只存在这台电脑。", "The value stays on this computer.", "値はこのパソコンにだけ保存されます。")}</span>`}`)}<p class="sm" style="margin:4px 0 0">${L(`${tok("mt", ["10 秒", "30 秒", "60 秒"])}连不上算失败，${tok("mi", ["5 分钟", "15 分钟", "1 分钟"])}没动静先断开`, `Give up after ${tok("mt", ["10 seconds", "30 seconds", "60 seconds"])}, hang up after ${tok("mi", ["5 minutes", "15 minutes", "1 minute"])} idle`, `${tok("mt", ["10 秒", "30 秒", "60 秒"])}つながらなければ失敗、${tok("mi", ["5 分", "15 分", "1 分"])}動きがなければ切断`)}</p><button class="bt q s" data-a="mxs" data-v="${cmd ? "" : "x"}" style="justify-self:start;padding:0">${cmd ? L("改用网址", "Use a URL instead", "URL を使う") : L("改用本机命令", "Use a local command instead", "ローカルコマンドを使う")}</button></div>`;
  const tail = m === "try" ? `<div class="lrs" style="max-width:520px;margin-top:18px">${[[st("ok"), L("连上地址", "Reached the address", "アドレスに接続")], [st("run"), L("登录", "Signing in", "ログイン中")], [st(""), L("读它能做的事", "Reading what it can do", "できることを読み込み")]].map(([a, b]) => `<div class="rw lr"><span class="lead">${a}</span><span class="nm" style="font-weight:450">${b}</span></div>`).join("")}</div><div style="margin-top:12px">${bt(L("停", "Stop", "中止"), "set", "mcp=", "s")}</div>`
    : m === "ok" ? `<div class="lks" style="margin-top:18px">${st("ok")}<span>${L("连上了，能做 4 件事：查空档、看设备是看；订场地、退订是写，每次先问你。", "Connected. Four things: checking free dates and listing equipment read; booking and cancelling write and always ask first.", "接続しました。できるのは 4 つ：空き日と機材の確認は読む、予約と取消は書く（毎回確認）。")}</span><span class="sp"></span>${bt(L("完成", "Done", "完了"), "lk", "set:links", "p")}</div>`
    : `<div style="margin-top:18px">${bt(bad ? L("再试一次", "Try again", "もう一度") : L("连上试试", "Connect and test", "接続して試す"), "set", "mcp=try", "p")}</div>`;
  return `${LH(L("自己接一个", "Add your own", "自分で追加"))}<p class="low" style="margin:6px 0 18px">${L("填一个 MCP 地址，先试再用。", "Enter an MCP address. It's tested before use.", "MCP のアドレスを入力します。使う前に試します。")}</p>${m === "ok" ? "" : form}${tail}`;
};
A.mxs = v => { F().mx = v; draw(); };

REG.lk = {
  meta: id => { const k = id.slice(3); return { t: LKT(k), i: { judge: "spark", srch: "search", new: "plus", mcp: "plug" }[k] || "plug", list: "sets", plain: 1 }; },
  render: id => { const k = id.slice(3); return `${hd(id)}<div class="sc lkp">${BACK(k)}${k === "judge" ? JP() : k === "srch" ? WP() : k === "new" ? NP() : k === "mcp" ? MP() : SVP(k)}</div>`; }
};
{ const css = document.createElement("style"); css.textContent = `
.lkp>*{max-width:var(--mw,680px)}.lkb{margin:0 0 12px -8px;gap:6px;color:var(--low)}.lkb svg.i{width:14px;height:14px}
.lks{display:flex;align-items:center;gap:10px;margin:14px 0 4px;line-height:1.7}.lks>.st{flex:none}
.lkv>div{display:grid;grid-template-columns:4.5em minmax(0,1fr);gap:12px;padding:7px 0;line-height:1.6}
.lka{gap:8px;margin-top:30px}.lkc{margin-top:26px;padding:16px 18px;border-radius:14px;background:var(--mist)}.lkc p{margin:6px 0 12px;line-height:1.7}
.lkform{display:grid;gap:14px;max-width:520px}.lkf{display:grid;gap:6px}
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

/* ---- 来信附件、视频字幕：读了什么、没读什么、为什么，写在旁边 ---- */
const art0 = ART, ARTS = () => [...art0(), ["art:5", L("布景清单，请查收", "Set list attached", "セットリストを添付します"), L("5 个附件", "5 files", "添付 5 件"), [L("附件里是布景、价格、合同和搭建录像，麻烦周四前确认。", "Attached are the set list, prices, the contract and a build video. Please confirm by Thursday.", "セット、見積、契約書、設営動画を添付しました。木曜までにご確認ください。")]], ["art:6", L("幕布怎么搭", "Putting up the screen", "スクリーンの張り方"), L("没字幕", "no captions", "字幕なし"), []]];
const ATT = () => [
  ["doc", L("布景清单.pdf", "set-list.pdf", "セットリスト.pdf"), L("读完了", "Read", "読み込み済み"), "ok"],
  ["table", L("报价.xls", "quote.xls", "見積.xls"), L("老格式，文字和数字读出来了", "Older format; text and numbers read", "古い形式。文字と数値を読み込み"), "ok"],
  ["doc", L("合同扫描.pdf", "contract-scan.pdf", "契約書スキャン.pdf"), L("40 MB，超过 25 MB 上限，没读", "40 MB, over the 25 MB limit, not read", "40 MB、上限 25 MB 超えで未読"), ""],
  ["play", L("搭建录像.mov", "build.mov", "設営動画.mov"), L("视频只存原件，不转文字", "Video: original kept, not transcribed", "動画は原本のみ保存（文字にしません）"), ""],
  ["term", L("灯光控制.exe", "lights.exe", "照明制御.exe"), L("程序：不打开、不运行，只存着", "Program: never opened or run, just kept", "プログラム：開かず実行もせず、保存のみ"), ""]
];
REG.art = {
  meta: id => ({ t: ARTS().find(a => a[0] === id)[1], i: "mail", list: "feed", sub: { "art:3": L("视频，18 分钟", "Video, 18 min", "動画、18 分"), "art:5": L("陈默 · 昨天", "Chen Mo · yesterday", "陳黙 · 昨日"), "art:6": L("视频，7 分钟", "Video, 7 min", "動画、7 分") }[id] || "" }),
  render(id) {
    const l = ARTS(), i = l.findIndex(a => a[0] === id), a = l[i], vid = id === "art:3" || id === "art:6";
    const extra = id === "art:5" ? `<div class="h2" style="margin-top:6px">${L("附件", "Attachments", "添付ファイル")}</div>${ATT().map(([ic, n, r, s]) => `<div class="nt">${I(ic)}<span class="el" style="flex:1">${n}</span><span class="low sm" style="text-align:right">${r}</span>${s ? st("ok") : ""}</div>`).join("")}<p class="low sm" style="margin-top:10px;line-height:1.7">${L("读出来的字能直接问；原件存在这台电脑的附件库里，不会自动打开。", "Ask about anything that was read. Originals are kept in this computer's attachment store and never open by themselves.", "読み込んだ内容はそのまま質問できます。原本はこのパソコンの添付ファイル庫に保存され、自動では開きません。")}</p>${bt(L("在邮箱里打开这封", "Open this email in Mail", "メールでこのメッセージを開く"), "toast", none(), "s q")}`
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

const goLk = (v, o = {}) => { Object.assign(F(), { cloud: true, svst: "", lk: "", rmc: false, jk: 0, jc: 0, nomod: "", judge: "", mcp: "", mq: "", mx: "" }, o); one("set:links"); A.lk(v); };
batch("124-1", () => ({ n: L("资料与连接", "Sources and connections", "資料と接続"), s: [
  ["links", L("一张列表", "One list", "ひとつの一覧"), L("每行：状态、名字、替你做什么、最近一次；断了的那行是橙点", "Each row: status, name, what it does for you, last time. A broken one gets an orange dot", "各行：状態・名前・していること・最終時刻。切れたものはオレンジの点"), () => { Object.assign(F(), { cloud: false, mcp: "", lk: "", svst: "", nomod: "", judge: "", jc: 0 }); one("set:links"); }],
  ["links-empty", L("还没连", "Nothing yet", "未接続"), L("网页搜索自带就能用；常用的登录就连上", "Built-in web search already works; common ones connect by signing in", "Web 検索は内蔵で使え、よく使うものはログインで接続"), () => { Object.assign(F(), { lk: "empty" }); one("set:links"); }],
  ["links-load", L("读取中、读不到", "Loading, or failed", "読み込み中・失敗"), L("读的时候行先占着位；读不到时说连接本身没事", "Rows hold their place while loading; a failure says the connections are fine", "読み込み中は行の位置を確保し、失敗時は接続自体は無事と伝える"), () => { Object.assign(F(), { lk: "load" }); one("set:links"); setTimeout(() => { if (F().lk === "load") { F().lk = "err"; draw(); } }, 1600); }],
  ["service-on", L("一个服务", "One service", "サービスの詳細"), L("点一行进它自己的一页：连着吗、能做什么、能碰到哪、谁在用；Esc 回来", "Tap a row for its own page: status, what it can do, reach, who uses it. Esc goes back", "行を押すと専用ページ：状態・できること・範囲・使用先。Esc で戻る"), () => goLk("lk:gh")],
  ["service-old", L("授权过期", "Sign-in expired", "認証切れ"), L("一句话说清几点起停了哪里，一个「重新授权」接着跑", "One line says what paused since when; one button resumes it", "いつから何が止まったかを一文で示し、ボタンひとつで再開"), () => goLk("lk:gh", { svst: "old" })],
  ["service-off", L("对方收回", "Withdrawn", "相手側で取り消し"), L("读到的还在，新的读不到；重新授权或移除", "What was read stays; sign in again or remove", "既読は残り、新着は届かない。再認証か削除"), () => goLk("lk:gh", { svst: "off" })],
  ["service-rate", L("暂时限流", "Rate limited", "一時制限"), L("几点自动再查，不用做什么", "When it rechecks by itself. Nothing to do", "自動で再確認する時刻を示し、操作は不要"), () => goLk("lk:gh", { svst: "rate" })],
  ["remove", L("移除前", "Before removing", "削除の前に"), L("会停掉什么、留下什么；对方那边的授权要自己去收", "What stops, what stays; revoke on the service's side yourself", "止まるもの・残るもの、相手側の許可は自分で取り消す"), () => { goLk("lk:gh"); A.rmv(); }],
  ["search", L("网页搜索", "Web search", "Web 検索"), L("选一个，助理和信息流的网页查询都跟着它", "Pick one; the assistant and the feed both follow it", "選んだものをアシスタントとフィードが使う"), () => goLk("lk:srch")],
  ["judge", L("判断用什么", "What judges", "判断に使うもの"), L("没连判断服务就用默认模型，功能都在", "Without a judgment service, the default model does it all", "判断サービスがなければ既定のモデルで全機能"), () => goLk("lk:judge")],
  ["judge-key", L("连上判断服务", "Connect one", "判断サービスに接続"), L("就地填密钥，规则不用改，能撤销", "Enter the key here; rules unchanged; undoable", "その場でキーを入力。ルールはそのまま、取り消し可"), () => goLk("lk:judge", { jk: 1 })],
  ["judge-clash", L("规则同名", "Same-named rules", "同名のルール"), L("列表里那行亮橙点；进去一下用自己的，能换回来", "The row gets an orange dot; inside, use yours in one step and switch back any time", "一覧の行にオレンジの点。中でワンステップで自分のものに、いつでも戻せる"), () => goLk("lk:judge", { jc: 1 })],
  ["judge-nomodel", L("没有模型", "No model", "モデルなし"), L("收进来的先放「未分」，选好模型接着分", "New items wait in Unsorted until a model is chosen", "モデルを選ぶまで新着は「未分類」に"), () => goLk("lk:judge", { nomod: 1 })],
  ["new", L("连一个新的", "Connect another", "新しく接続"), L("先找；常用的登录就连上；没有的自己接", "Search first; common ones by signing in; otherwise add your own", "まず検索。よく使うものはログイン、なければ自分で追加"), () => goLk("lk:new")],
  ["nolink", L("没有现成的", "Nothing ready-made", "既製の接続なし"), L("有 MCP 就自己接，能定时导出就盯文件夹，都不行就记下", "MCP if it has one, an export folder if it can, otherwise note it", "MCP があれば追加、書き出せればフォルダを見守り、無理なら記録"), () => goLk("lk:new", { mq: L("飞书", "Lark", "Lark") })],
  ["mcp", L("自己接一个", "Add your own", "自分で追加"), L("名字、地址、登录头；等多久收在一行里；先试再用", "Name, address, header; timeouts in one line; test before use", "名前・アドレス・ヘッダー。待ち時間は一行に。使う前に試す"), () => goLk("lk:mcp")],
  ["mcp-try", L("在试", "Testing", "テスト中"), L("连上地址、登录、读它能做的事，一步步走，能停", "Reach, sign in, read what it can do, step by step; can stop", "接続・ログイン・できることの読み込みを順に。中止可"), () => goLk("lk:mcp", { mcp: "try" })],
  ["mcp-bad", L("连不上", "Failed", "接続失敗"), L("错在哪一格就标在哪一格，填的都留着", "Marks the field at fault and keeps what you typed", "原因の欄に印を付け、入力内容は残す"), () => goLk("lk:mcp", { mcp: "bad" })],
  ["mcp-ok", L("连上了", "Connected", "接続完了"), L("一句话说能做几件事，写的每次先问", "One line on what it can do; writes always ask first", "できることを一文で。書き込みは毎回確認"), () => goLk("lk:mcp", { mcp: "ok" })],
  ["flow-unknown", L("结果不明", "Unknown result", "結果不明"), L("对外发的一步断在半路：不自己再发，先让你核对", "A send broke off midway: no automatic resend; you check first", "送信が途中で切れたら自動再送せず、先に確認してもらう"), () => { F().fu = ""; one("fsend"); }],
  ["attach", L("来信附件", "Attachments", "添付ファイル"), L("读了哪几个、哪个没读、为什么，写在旁边", "Which were read, which weren't, and why", "読んだもの・読まなかったものとその理由"), () => one("art:5")],
  ["captions", L("有字幕", "With captions", "字幕あり"), L("只用视频自带的，带时间，能换语言", "Only the video's own, with times and languages", "動画に付いている字幕だけ。時刻と言語切替つき"), () => one("art:3")],
  ["no-captions", L("没字幕", "Without", "字幕なし"), L("直说只留了标题和简介，不转录音", "Says only the title and description were kept; no transcription", "タイトルと説明だけ残したと伝え、文字起こしはしない"), () => one("art:6")],
  ["recheck", L("资料变了", "Source changed", "資料が変わった"), L("照旧版写的地方按在哪分好，逐条定，看完有交代", "Places written from the old version, grouped, decided one by one", "古い版をもとに書いた箇所を場所ごとに並べ、1 件ずつ決める"), () => { F().rn = 0; [0, 1, 2, 3].forEach(i => { delete F()["re" + i]; }); one("art:1"); }],
  ["recheck-none", L("没受影响", "Nothing affected", "影響なし"), L("新版没碰到照它写过的地方，也说一声", "Says so when nothing written from it is affected", "影響がないときもひとこと伝える"), () => { F().rn = 1; one("art:1"); }]
] }));
