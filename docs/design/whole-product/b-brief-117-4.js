/* 117-4 定时简报。取代 117-1 一组里的「定时简报」四屏和设置里那一行。
   一页只有三样：最新一期（正文就是页面）、上面一句节奏（点开就地改）、下面往期。没有弹窗，没有另一处设置。
   原型里的今天是 12 月 18 日星期五 08:40。全部是模拟数据。 */
{
  const b = () => (F().b4 ||= { on: 0, st: "", cur: "i18", r: [RD()], past: 1, no: [] });
  const RD = () => ({ k: "d", w: 0, t: "08:30", l: 0, f: "", on: 1 }), RW = () => ({ k: "w", w: 2, t: "17:00", l: 1, f: "", on: 1 });
  const me4 = () => S.m === "p:me";

  /* ---- 节奏：名字由重复规则来，不用人起 ---- */
  const WHEN = () => [
    [L("工作日", "weekday", "平日"), L("日报", "Daily", "日報"), L("周一", "Mon", "月曜")],
    [L("天", "day", "日"), L("日报", "Daily", "日報"), L("明天", "tomorrow", "明日")],
    [L("周五", "Friday", "金曜"), L("周报", "Weekly", "週報"), L("今天", "today", "今日")],
    [L("周一", "Monday", "月曜"), L("周报", "Weekly", "週報"), L("周一", "Mon", "月曜")],
    [L("月 1 日", "month on the 1st", "月 1 日"), L("月报", "Monthly", "月報"), L("1 月 1 日", "Jan 1", "1月1日")]
  ];
  const LONG = () => [L("三句话", "three sentences", "3 文"), L("一页", "one page", "1 ページ")];
  const nameOf = r => WHEN()[r.w][1], nextOf = r => `${WHEN()[r.w][2]} ${r.t}`, short = r => L(`${r.w === 1 ? "每天" : r.w > 1 ? "每" + WHEN()[r.w][0] : WHEN()[r.w][0]} ${r.t}`, `${[`Weekdays`, `Every day`, `Fridays`, `Mondays`, `Monthly`][r.w]} ${r.t}`, `${r.w === 1 ? "毎日" : r.w > 1 ? "毎" + (r.w === 4 ? "月 1 日" : "週" + WHEN()[r.w][0]) : "平日"} ${r.t}`);
  const live = () => b().r.filter(r => r.on), soon = () => live().sort((x, y) => (x.w === 2 ? -1 : y.w === 2 ? 1 : 0))[0];
  const w4 = (r, p, t) => `<button class="tok" id="b4${p}_${r.k}" data-a="pop" data-v="at|b4${p}_${r.k}" aria-haspopup="menu">${t}</button>`;
  const SAY = r => { const w = w4(r, "w", WHEN()[r.w][0]), t = w4(r, "t", r.t), l = w4(r, "l", LONG()[r.l]); return L(`每${r.w === 0 ? "个" : ""}${w} ${t}，<wbr>把上一期以来的变化<wbr>写成${l}。`, `Every ${w} at ${t}, put what changed since the last one into ${l}.`, `毎${r.w === 0 ? "" : r.w === 2 || r.w === 3 ? "週" : ""}${w} ${t} に、<wbr>前回からの変化を<wbr>${l}にまとめる。`).replace("毎" + `<button class="tok" id="b4w_${r.k}" data-a="pop" data-v="at|b4w_${r.k}" aria-haspopup="menu">平日`, `<button class="tok" id="b4w_${r.k}" data-a="pop" data-v="at|b4w_${r.k}" aria-haspopup="menu">平日`); };
  ["d", "w", "n"].forEach(k => {
    const r = () => b().r.find(x => x.k === k) || b().nw;
    POPS["b4w_" + k] = () => ({ at: "#b4w_" + k, w: 210, h: WHEN().map((x, i) => rw({ n: L(`每${i === 0 ? "个" : ""}${x[0]}`, `Every ${x[0]}`, ["平日", "毎日", "毎週金曜", "毎週月曜", "毎月 1 日"][i]), a: "b4set", v: `${k}|w|${i}`, r: r().w === i ? I("check") : "" })).join("") + `<hr>${rw({ i: "redo", n: L("别的重复", "Another pattern", "ほかの繰り返し"), a: "toast", v: L("打开日历里同一个重复编辑器（见 125-1「重复」）", "Opens the same repeat editor as Calendar (see 125-1)", "カレンダーと同じ繰り返しの編集を開く（125-1 参照）") })}` });
    POPS["b4t_" + k] = () => ({ at: "#b4t_" + k, w: 168, h: ["07:00", "08:30", "12:00", "17:00", "21:00"].map(t => rw({ n: `<span class="num">${t}</span>`, a: "b4set", v: `${k}|t|${t}`, r: r().t === t ? I("check") : "" })).join("") + `<hr><label class="b4tm"><span>${L("别的时间", "Another time", "ほかの時刻")}</span><input type="time" class="tx" data-b4t="${k}" value="${r().t}"></label>` });
    POPS["b4l_" + k] = () => ({ at: "#b4l_" + k, w: 200, h: LONG().map((x, i) => rw({ n: x, a: "b4set", v: `${k}|l|${i}`, r: r().l === i ? I("check") : "" })).join("") });
  });
  /* 自己输时间：每按一下就换上面那句，菜单留着；回车或点别处才算完 */
  document.addEventListener("input", e => { const k = e.target.dataset?.b4t, v = e.target.value; if (!k || !v) return; r4(k).t = v; const t = document.createElement("div"); t.innerHTML = REG.briefs.render("briefs"); $("#b4t_" + k).textContent = v; [".b4go>.low", ".b4l"].forEach(q => { const x = $(q), y = $(q, t); if (x && y) x.innerHTML = y.innerHTML; }); });
  document.addEventListener("keydown", e => { const k = e.target.dataset?.b4t; if (k && e.key === "Enter") { e.preventDefault(); S.pop = null; draw(); $("#b4t_" + k)?.focus({ preventScroll: true }); } });
  document.addEventListener("input", e => { const k = e.target.dataset?.b4f; if (k) (b().r.find(x => x.k === k)).f = e.target.value; });

  /* ---- 会读什么：打开前写清楚；收回在权限页 ---- */
  const KINDS4 = () => [["mail", L("订阅和邮件", "Feeds and mail", "購読とメール")], ["code", L("AI 编程对话", "AI coding conversations", "AI コーディングの会話")], ["clock", L("工作记录", "Work records", "作業記録")], ["doc", L("项目文件", "Project files", "プロジェクトのファイル")], ["plug", L("已连接的账号", "Connected accounts", "接続済みのアカウント")]];
  const READS = () => me4()
    ? `<div class="b4rd"><span class="low">${L("会看", "Looks at", "見るもの")}</span><span>${I("folder")}${L("河岸放映会", "Riverside screening", "川辺の上映会")}</span><span>${I("folder")}${L("纸船工作室", "Paper Boat Studio", "紙舟スタジオ")}</span></div><p class="low sm b4rn">${L("只看这两个项目的概况：待办、日程、通知、主简报和后台任务。", "Only the overview of these two: to-dos, events, notifications, main briefs and background tasks.", "この 2 件の概要だけ：ToDo、予定、通知、メインのブリーフ、バックグラウンドの作業。")} <button class="b4lk" data-a="toast" data-v="${L("打开个人空间的设置，在那里改勾选", "Opens Personal settings, where you tick projects", "個人スペースの設定を開いて選択を変更")}">${L("改项目", "Change projects", "プロジェクトを変更")}</button></p>`
    : `<div class="b4rd"><span class="low">${L("会读", "Reads", "読むもの")}</span><span>${I("folder")}${L("这个项目里的内容", "What's in this project", "このプロジェクトの内容")}</span>${KINDS4().map(([i, n]) => b().no.includes(i) ? `<span class="b4no">${I(i)}<s>${n}</s></span>` : `<span>${I(i)}${n}</span>`).join("")}</div><p class="low sm b4rn">${L("只读，不改动，也不往外发。", "Read-only. It changes nothing and sends nothing out.", "読むだけです。変更も外部への送信もしません。")} <button class="b4lk" data-a="open" data-v="set:allow">${L("在权限里管理", "Manage in Permissions", "許可のルールで管理")}</button></p>`;
  const FOCUS = r => `<label class="b4fc"><span class="low sm">${L("特别想看什么", "Anything to watch for", "特に知りたいこと")}</span><textarea class="tx soft" rows="1" data-b4f="${r.k}" placeholder="${L("可以不写。例如：报名和场地的变化先说", "Optional. For example: signups and venue first", "任意。例：申込と会場の変化を先に")}">${esc(r.f)}</textarea></label>`;

  /* ---- 每一期 ---- */
  const D = n => ({ 18: L("12 月 18 日，星期五", "Friday, December 18", "12月18日（金）"), 17: L("12 月 17 日，星期四", "Thursday, December 17", "12月17日（木）"), 16: L("12 月 16 日，星期三", "Wednesday, December 16", "12月16日（水）"), 15: L("12 月 15 日，星期二", "Tuesday, December 15", "12月15日（火）"), 14: L("12 月 14 日，星期一", "Monday, December 14", "12月14日（月）"), 11: L("12 月 11 日，星期五", "Friday, December 11", "12月11日（金）") })[n];
  const d4 = n => ({ 18: L("今天", "Today", "今日"), 17: L("昨天", "Yesterday", "昨日"), 16: L("周三", "Wed", "水曜"), 15: L("周二", "Tue", "火曜"), 14: L("周一", "Mon", "月曜"), 11: L("12 月 11 日", "Dec 11", "12月11日") })[n];
  const ISS = () => ({
    i18: { d: 18, k: 0, p: me4() ? [
      [L("<b>河岸放映会</b>：入口改到东门，18:30 开门，指引等你确认。", "<b>Riverside screening</b>: entry moves to the east gate at 18:30, and the guide waits for you.", "<b>川辺の上映会</b>：入場は東門、18:30 開場に変更。案内は確認待ちです。"), "p:river"],
      [L("<b>纸船工作室</b>：新片的预告剪好了，下周二交。", "<b>Paper Boat Studio</b>: the trailer is cut and due next Tuesday.", "<b>紙舟スタジオ</b>：新作の予告編が完成。提出は来週火曜です。"), "p:boat"],
      [L("两边都约了周六下午，15:00 到 16:00 撞在一起。", "Both have you on Saturday afternoon, and 15:00 to 16:00 overlaps.", "土曜の午後は両方に予定があり、15:00〜16:00 が重なっています。"), "cal"]]
      : [
      [L("场地把开门提前到 18:30，从东门进。", "The venue moved doors to 18:30, by the east gate.", "会場は開場を 18:30 に早め、東門からの入場になりました。"), "src:venue"],
      [L("报名到了 206 人，黄昏场只剩 12 个位子。", "Signups reached 206, and the dusk show has 12 seats left.", "申込は 206 人に達し、夕暮れの回は残り 12 席です。"), "data:signup"],
      [L("露台借用还没回信，今天是第 3 天。", "Still no reply on the terrace booking, now day 3.", "テラスの借用はまだ返事がなく、今日で 3 日目です。"), "todos"]],
      n: me4() ? [["cal", L("挪开周六撞上的一小时", "Move the clash on Saturday", "土曜の重なりをずらす"), "cal"], ["doc", L("确认入场指引", "Confirm the entry guide", "入場案内を確認する"), "doc:guide"]] : [["todo", L("催一下场地方", "Nudge the venue", "会場に催促する"), "todos"], ["doc", L("确认入场指引", "Confirm the entry guide", "入場案内を確認する"), "doc:guide"]],
      from: L("12 月 17 日 08:30", "Dec 17, 08:30", "12月17日 08:30"), to: L("18 日 08:30", "Dec 18, 08:30", "18日 08:30"), at: "08:32" },
    i17: { d: 17, k: 0, p: [[L("夜场加了 20 个位子，现在最多 120 人。", "The night show gained 20 seats and now holds 120.", "夜の回は 20 席増え、定員は 120 人になりました。"), "data:signup"], [L("志愿者 18 位里还有 2 位没回。", "Two of the 18 volunteers have not replied.", "ボランティア 18 人のうち 2 人が未返信です。"), "todos"]], gap: 1, n: [["todo", L("问问没回的 2 位", "Ask the two who have not replied", "未返信の 2 人に確認する"), "todos"]], from: L("12 月 16 日 08:30", "Dec 16, 08:30", "12月16日 08:30"), to: L("17 日 08:30", "Dec 17, 08:30", "17日 08:30"), at: "08:31" },
    i16: { d: 16, k: 0, quiet: 1, p: [], from: L("12 月 15 日 08:30", "Dec 15, 08:30", "12月15日 08:30"), to: L("16 日 08:30", "Dec 16, 08:30", "16日 08:30"), at: "08:31" },
    i15: { d: 15, k: 0, p: [[L("报名过了 150 人，午后场最慢，才 31 人。", "Signups passed 150. The matinee is slowest at 31.", "申込は 150 人を超えました。午後の回は 31 人で最も少ないです。"), "data:signup"]], n: [], from: L("12 月 14 日 08:30", "Dec 14, 08:30", "12月14日 08:30"), to: L("15 日 08:30", "Dec 15, 08:30", "15日 08:30"), at: "08:31" },
    w11: { d: 11, k: 1, page: 1, n: [["table", L("看看午后场怎么补人", "See how to fill the matinee", "午後の回の集客を考える"), "data:signup"]], p: [[L("报名页上线四天，收到 118 份报名。放映介绍定稿，海报印了 200 张。", "The signup page has been up four days with 118 signups. The intro is final and 200 posters are printed.", "申込ページは公開 4 日で 118 件。上映紹介は確定し、ポスターを 200 枚印刷しました。"), "data:signup"]], h: [
      [L("定了什么", "Decided", "決まったこと"), L("放映改成三场：午后、黄昏、夜场。夜场先按 100 人收。", "Three shows: matinee, dusk and night. The night show takes 100 for now.", "上映は午後・夕暮れ・夜の 3 回。夜の回はまず定員 100 人とします。")],
      [L("还没完", "Still open", "残っていること"), L("露台能借到几点，场地方还没答。雨天放在哪里放，两个地方还在比。", "The venue has not said how late the terrace is ours. Two rain venues are still being compared.", "テラスを何時まで使えるか、会場の返事待ちです。雨天時の会場は 2 か所で検討中です。")]],
      from: L("12 月 4 日 17:00", "Dec 4, 17:00", "12月4日 17:00"), to: L("11 日 17:00", "Dec 11, 17:00", "11日 17:00"), at: "17:03" }
  });
  const kindOf = k => k ? L("周报", "Weekly", "週報") : L("日报", "Daily", "日報");
  const open4 = (v, n) => v[0] === "p" ? `<sup class="src"><button data-a="ws" data-v="${v}" aria-label="${L("打开这个项目", "Open the project", "プロジェクトを開く")}">${n}</button></sup>` : src(n, v);
  const NEXT = l => l?.length ? `<div class="h2">${L("能接着办的", "You could pick up", "続きから進められること")}</div>${l.map(([i, n, v]) => rw({ i, n, v })).join("")}` : "";
  const colophon = (x, id) => `<p class="b4co">${b().st === "first" ? L("这是第一期，往前讲一个工作日。", "This is the first one, so it covers one weekday back.", "最初の回なので、1 営業日分さかのぼっています。") : b().st === "miss" ? L("从 12 月 14 日 08:30 讲到 18 日 08:30，中间三期错过了。", "Covers Dec 14, 08:30 to Dec 18, 08:30. Three were missed in between.", "12月14日 08:30 から 18日 08:30 まで。間の 3 回は未実行でした。") : L(`从 ${x.from} 讲到 ${x.to}。`, `Covers ${x.from} to ${x.to}.`, `${x.from} から ${x.to} まで。`)}${L(`材料读到 ${id === "w11" ? "17:01" : x.at.slice(0, 3) + "31"}，${x.at} 写好。`, ` Read until ${id === "w11" ? "17:01" : x.at.slice(0, 3) + "31"}, written ${x.at}.`, `資料は ${id === "w11" ? "17:01" : x.at.slice(0, 3) + "31"} 時点、${x.at} に作成。`)} <button class="b4lk" data-a="toast" data-v="${L("打开写这一期的那段对话", "Opens the conversation that wrote this one", "この回を書いた会話を開く")}">${L("看写的过程", "See how it was written", "作成の過程を見る")}</button></p>`;
  const top4 = (x, extra = "") => `<div class="b4dt"><h2>${D(x.d)}</h2><span class="low">${kindOf(x.k)}</span>${extra}</div>`;
  const P4 = (x, s) => x.p.map(([t, v], i) => `<p data-b4p contenteditable="plaintext-only" spellcheck="false">${s === "make" && i === 1 ? "" : ""}${t}${open4(v, i + 1)}</p>`).join("");

  /* 正文区：最新一期，或正在写、没写成 */
  const STEPS4 = () => [L("待办", "to-dos", "ToDo"), L("日历", "the calendar", "カレンダー"), L("文稿", "documents", "文書"), L("报名表", "signups", "申込表"), L("订阅和邮件", "feeds and mail", "購読とメール"), L("工作记录", "work records", "作業記録")];
  function LEAD() {
    const s = b().st, id = b().cur, x = ISS()[id], isNew = id === "i18";
    if (isNew && s === "write") {
      const n = Math.min(b().n ?? 4, 6), l = STEPS4();
      return `<article class="b4a" aria-live="polite">${top4(x)}<div class="b4w">${st("run")}<span>${n < 6 ? L(`在读${l[n]}`, `Reading ${l[n]}`, `${l[n]}を読んでいます`) : L("在写", "Writing", "書いています")}</span><span class="sp"></span>${bt(L("看过程", "Follow along", "過程を見る"), "toast", L("打开写这一期的那段对话", "Opens the conversation that is writing it", "この回を書いている会話を開く"), "s q")}${bt(L("停下", "Stop", "停止"), "b4stop", "", "s")}</div><div class="b4wl">${l.map((t, i) => `<span class="${i < n ? "ok" : i === n ? "on" : ""}">${i < n ? I("check") : ""}${t}</span>`).join("")}</div>${b().sim ? "" : bt(L("模拟：写好了", "Simulate: finished", "模擬：完成"), "b4done", "", "s q", "data-demo")}</article>`;
    }
    if (isNew && (s === "fail" || s === "nomodel")) return `<article class="b4a">${top4(x)}<p class="b4big">${s === "fail" ? L("这一期没写成，模型没有响应。", "This one was not written. The model did not respond.", "この回は作成できませんでした。モデルが応答しませんでした。") : L("这一期没写成，还没选模型。", "This one was not written. No model is chosen yet.", "この回は作成できませんでした。モデルが未選択です。")}</p><div class="fx wrap" style="margin-top:18px">${s === "fail" ? bt(L("再写一次", "Write it again", "もう一度書く"), "b4now", "", "p") + bt(L("看对话", "See the conversation", "会話を見る"), "toast", L("打开那段对话", "Opens that conversation", "その会話を開く"), "q") : bt(L("去选模型", "Choose a model", "モデルを選ぶ"), "b4model", "", "p")}</div></article>`;
    if (isNew && s === "raw") return `<article class="b4a">${top4(x, `<span class="b4tg">${L("没给依据", "No sources given", "出典なし")}</span>`)}<p class="b4rw">${L("今天的情况：场地那边来信说开门时间提前了，改从东门进。报名人数继续上涨，黄昏场快满。露台借用的事还在等对方回复。建议尽快确认入场指引，并考虑催一下场地方。", "Today: the venue wrote that doors open earlier, by the east gate. Signups keep rising and the dusk show is nearly full. The terrace booking still waits for a reply. Consider confirming the entry guide soon and nudging the venue.", "本日の状況：会場から開場時刻を早め、東門から入場するとの連絡がありました。申込は増え続け、夕暮れの回はまもなく満席です。テラスの借用は返信待ちです。入場案内の確認と、会場への催促をおすすめします。")}</p><p class="b4co">${L("助理写了，但没有逐句给出依据，原文整段留在这里。", "The Assistant wrote this without giving a source for each sentence. The full text is kept here.", "アシスタントは文ごとの出典を示しませんでした。原文をそのまま残しています。")} <button class="b4lk" data-a="b4now">${L("再写一次", "Write it again", "もう一度書く")}</button></p></article>`;
    if (x.quiet) return `<article class="b4a">${top4(x)}<p class="b4big">${L(`${d4(15)} 08:30 以来没有变化。`, "Nothing changed since Tuesday 08:30.", "火曜 08:30 以降、変化はありません。")}</p>${colophon(x, id)}</article>`;
    const bad = (t, a) => `<p class="b4gp"><span>${t}</span>${a}</p>`;
    const gap = (x.gap && !(isNew)) || (isNew && s === "gap") ? bad(L("订阅和邮件没读到，邮箱登录过期了。这一段空着，下一期补讲。", "Feeds and mail could not be read because the mailbox sign-in expired. This part is empty, and the next one catches up.", "メールのログイン期限が切れ、購読とメールを読めませんでした。この部分は空けておき、次回に補います。"), isNew ? bt(L("重新登录", "Sign in again", "再ログイン"), "b4fix", "", "s") : `<button class="b4lk" data-a="b4see">${L("看补讲", "See the catch-up", "補足を見る")}</button>`) : "";
    const make = isNew && s === "make" ? `<p data-b4p><span class="b4tg">${L("补讲周四", "Catch-up for Thursday", "木曜分の補足")}</span>${L("灯光公司来信，发电机周六 15:00 送到东门。", "The lighting company wrote that the generator reaches the east gate on Saturday at 15:00.", "照明会社から、発電機は土曜 15:00 に東門へ届くと連絡がありました。")}${src(4, "art:1")}</p>` : "";
    const no = isNew && s === "off" ? `<p class="b4gp q"><span>${L("AI 编程对话没读，你在权限里收回了。", "AI coding conversations were not read. You withdrew that permission.", "AI コーディングの会話は、許可が取り消されているため読んでいません。")}</span></p>` : "";
    return `<article class="b4a ${x.page ? "pg1" : ""}">${top4(x)}${P4(x, s)}${make}${(x.h || []).map(([h, t]) => `<h3>${h}</h3><p data-b4p contenteditable="plaintext-only" spellcheck="false">${t}</p>`).join("")}${gap}${no}${NEXT(x.n)}${colophon(x, id)}</article>`;
  }

  /* ---- 往期：一行一期。没写成、错过、没变化都占一行 ---- */
  function PAST() {
    const s = b().st, two = b().r.length > 1, L4 = [], add = (id, n, k, t, c = "", ic = "") => L4.push(`<${ISS()[id] ? `button data-a="b4iss" data-v="${id}" aria-current="${b().cur === id}"` : "div"} class="b4i ${c}"><span class="b4id">${d4(n)}</span>${two || k ? `<span class="b4ik">${kindOf(k)}</span>` : ""}<span class="nm">${ic}${t}</span></${ISS()[id] ? "button" : "div"}>`);
    const first = id => ISS()[id].p[0][0].replace(/<[^>]+>/g, "");
    if (!b().past) return "";
    const miss = (id, n) => add(id, n, 0, L("错过了，电脑没开", "Missed, the computer was off", "未実行（電源オフ）"), "low", I("clock"));
    if (b().cur === "i18") ; else if (s === "write") add("i18", 18, 0, L("正在写", "Being written", "作成中"), "", st("run")); else if (s === "fail" || s === "nomodel") add("i18", 18, 0, L("没写成", "Not written", "作成できず"), "bad", I("x")); else if (s === "raw") add("i18", 18, 0, L("场地那边来信说开门时间提前了……", "The venue wrote that doors open earlier…", "会場から開場時刻を早めると連絡…")); else add("i18", 18, 0, first("i18"));
    if (s === "first") return "";
    if (s === "miss") { miss("m17", 17); miss("m16", 16); miss("m15", 15); add("m14", 14, 0, L("报名过了 150 人，午后场最慢，才 31 人。", "Signups passed 150. The matinee is slowest at 31.", "申込は 150 人を超えました。午後の回は 31 人で最も少ないです。")); }
    else { add("i17", 17, 0, first("i17")); add("i16", 16, 0, L("没有变化", "Nothing changed", "変化なし"), "low"); add("i15", 15, 0, first("i15")); miss("m14", 14); }
    if (two) add("w11", 11, 1, first("w11"));
    if (me4()) { L4.length = 0; [[17, L("纸船工作室的合同签回来了。", "Paper Boat Studio got the signed contract back.", "紙舟スタジオの契約書が署名済みで戻りました。")], [16, L("没有变化", "Nothing changed", "変化なし"), "low"]].forEach(([n, t, c = ""]) => L4.push(`<button data-a="toast" data-v="${none()}" class="b4i ${c}"><span class="b4id">${d4(n)}</span><span class="nm">${t}</span></button>`)); }
    return `<div class="h2">${L("往期", "Earlier", "これまで")}</div><div class="b4is">${L4.join("")}</div>${me4() ? "" : `<button class="b4mb" data-a="toast" data-v="${L("打开主简报（原来那一页）", "Opens the main brief, the existing page", "メインのブリーフ（従来のページ）を開く")}">${I("doc")}<span>${L("主简报", "Main brief", "メインのブリーフ")}</span><span class="low">${L("讲项目现在怎样，不随定时变", "How the project stands now. Scheduled briefs leave it alone", "プロジェクトの現状。定時のブリーフでは変わりません")}</span></button>`}`;
  }

  /* ---- 节奏：一行；点开就在下面改，改了就存 ---- */
  const PANEL = r => `<div class="b4p" data-b4k="${r.k}"><div class="fx"><p class="say" style="flex:1;margin:0">${SAY(r)}</p>${sw(r.on, "b4tog", r.k, nameOf(r))}</div>${FOCUS(r)}${READS()}<div class="fx wrap b4pf">${r.on && b().r.length > 1 ? bt(L("现在写一期", "Write one now", "今すぐ書く"), "b4now", r.k, "s") : ""}${bt(L("删掉这条", "Delete this one", "この設定を削除"), "b4del", r.k, "s q")}<span class="sp"></span>${b().r.length > 1 && r.on ? `<span class="low sm">${L(`下一期 ${nextOf(r)}`, `Next ${nextOf(r)}`, `次回 ${nextOf(r)}`)}</span>` : ""}</div></div>`;
  const RLINE = () => { const n = soon(); return `<div class="b4l">${b().r.map(r => `<button class="b4c ${r.on ? "" : "off"}" data-a="b4fo" data-v="${r.k}" aria-expanded="${b().fo === r.k}">${short(r)}<span>${r.on ? nameOf(r) : L("停着", "off", "停止中")}</span>${I("down")}</button>`).join("")}${b().r.length < 3 ? ib("plus", L("再加一条，比如周报", "Add another, such as a weekly", "もう一つ追加（週報など）"), "b4add") : ""}<span class="sp"></span><span class="low sm hidn">${n ? L(`下一期 ${nextOf(n)}`, `Next ${nextOf(n)}`, `次回 ${nextOf(n)}`) : L("都停着", "All off", "すべて停止中")}</span></div>${b().r.map(r => `<div class="b4f ${b().fo === r.k ? "on" : ""}" data-b4o="${r.k}"><div>${PANEL(r)}</div></div>`).join("")}`; };

  const EMPTY = () => { const r = b().r[0]; return `<div class="b4e"><p class="b4h">${SAY(r)}</p>${FOCUS(r)}${READS()}<div class="fx wrap b4go">${bt(L("打开定时写", "Turn it on", "定時作成をオンにする"), "b4on", "", "p")}${bt(L("先写一期看看", "Write one first", "先に 1 回書いてみる"), "b4try", "", "q")}<span class="low sm">${L(`打开后第一期 ${nextOf(r)}`, `First one ${nextOf(r)}`, `最初の回は ${nextOf(r)}`)}</span></div></div>`; };
  const WAIT4 = () => `<article class="b4a b4wait"><p class="b4big">${L(`第一期 ${nextOf(soon() || b().r[0])} 写好。`, `The first one is ready ${nextOf(soon() || b().r[0])}.`, `最初の回は ${nextOf(soon() || b().r[0])} にできます。`)}</p><div class="fx" style="margin-top:18px">${bt(L("现在先写一期", "Write one now", "今すぐ 1 回書く"), "b4now", "", "")}</div></article>`;
  /* 先写了一期、还没打开：看完再问一句 */
  const ASK4 = () => `<div class="b4q"><span>${L(`以后${short(b().r[0]).replace(/^工作日/, "每个工作日")} 都写一期？`, `Write one like this ${["every weekday", "every day", "every Friday", "every Monday", "every month"][b().r[0].w]} at ${b().r[0].t}?`, `今後も${short(b().r[0])} に作成しますか？`)}</span>${bt(L("打开", "Turn it on", "オンにする"), "b4tog", "d", "p s")}</div>`;
  REG.briefs = {
    meta: () => ({ t: L("简报", "Work Brief", "Work Brief"), i: "clip", plain: 1 }),
    render: () => `<div class="sc b4"><div class="lh"><h1 class="pg">${L("简报", "Work Brief", "Work Brief")}</h1><span class="sp"></span>${b().on && b().r.length === 1 && !["write", "wait", "fail", "nomodel"].includes(b().st) ? bt(I("edit") + L("现在写一期", "Write one now", "今すぐ書く"), "b4now", "", "s") : ""}</div>${!b().on ? EMPTY() : `${RLINE()}${b().st === "wait" ? WAIT4() : LEAD()}${b().try && !live().length && b().st !== "write" && b().st !== "wait" ? ASK4() : ""}${b().st === "wait" ? "" : PAST()}`}</div>`
  };

  /* ---- 动作 ---- */
  const r4 = k => b().r.find(x => x.k === k), calm = () => still();
  let tick; const halt = () => { clearInterval(tick); tick = 0; };
  const up = (q = ".b4a", y = 10) => { if (calm()) return; $$(q === ".b4a" ? ".b4a>*" : q).forEach((e, i) => e.animate([{ opacity: 0, transform: `translateY(${y}px)` }, { opacity: 1, transform: "none" }], { duration: 420, delay: i * 55, easing: "cubic-bezier(.2,.8,.2,1)", fill: "backwards" })); };
  const run4 = () => { halt(); Object.assign(b(), { st: "write", cur: "i18", n: 0, sim: 1, on: b().on || 1, past: b().past }); draw(); up(); $(".b4")?.scrollTo({ top: 0, behavior: calm() ? "auto" : "smooth" }); tick = setInterval(() => { if (F().b4?.st !== "write") return halt(); b().n++; if (b().n > 7) return A.b4done(); if (cur() === "briefs") { const a = $(".b4a"), t = document.createElement("div"); t.innerHTML = LEAD(); a.querySelector(".b4w>span:nth-of-type(2)").textContent = t.querySelector(".b4w>span:nth-of-type(2)").textContent; a.querySelector(".b4wl").innerHTML = t.querySelector(".b4wl").innerHTML; } }, calm() ? 120 : 620); };
  A.b4done = () => { halt(); const was = b().keep; Object.assign(b(), { st: was || "ok", n: 0, sim: 0, cur: "i18", keep: "" }); draw(); up(); };
  A.b4now = () => { b().keep = b().st === "wait" || !b().past ? "first" : ""; if (b().st === "wait") b().past = 0; b().fo = ""; run4(); };
  A.b4stop = () => { halt(); const first = !b().past; Object.assign(b(), first ? { st: "wait", sim: 0 } : { st: "ok", cur: "i17", sim: 0, stop: 1 }); draw(); toast(L("停了，写到一半的不存", "Stopped. The unfinished one is not kept", "停止しました。途中の内容は保存しません")); };
  A.b4on = () => { const from = $(".b4h")?.getBoundingClientRect(); Object.assign(b(), { on: 1, st: "wait", past: 0 }); draw(); const to = $(".b4c"); if (from && to && !calm()) { const r = to.getBoundingClientRect(); to.animate([{ transform: `translate(${from.left - r.left}px,${from.top - r.top}px) scale(1.5)`, transformOrigin: "0 0", opacity: 0 }, { transform: "none", transformOrigin: "0 0", opacity: 1 }], { duration: 480, easing: "cubic-bezier(.2,.8,.2,1)" }); } up(); toast(L("打开了", "Turned on", "オンにしました"), () => { b().on = 0; b().st = ""; b().past = 1; draw(); }); };
  A.b4try = () => { Object.assign(b(), { on: 1, past: 0, st: "wait" }); b().r[0].on = 0; b().try = 1; A.b4now(); };
  /* 点开、收起只动这一处，不重画整页 */
  A.b4fo = v => { const was = b().fo; b().fo = was === v ? "" : v; $$(".b4f").forEach(x => x.classList.toggle("on", x.dataset.b4o === b().fo)); $$(".b4c").forEach(x => x.setAttribute("aria-expanded", x.dataset.v === b().fo)); };
  A.b4set = v => { const [k, p, x] = v.split("|"), r = r4(k), was = r[p]; r[p] = p === "t" ? x : +x; S.pop = null; draw(); if (b().on && was !== r[p]) toast(L("改好了，下一期起用", "Changed, from the next one on", "変更しました。次回から反映します"), () => { r[p] = was; draw(); }); $(`#b4${p}_${k}`)?.focus({ preventScroll: true }); };
  A.b4tog = k => { const r = r4(k), mid = b().st === "write"; r.on = r.on ? 0 : 1; if (!r.on && mid) { halt(); Object.assign(b(), { st: "ok", cur: "i17", sim: 0, stop: 1 }); } draw(); toast(r.on ? L("打开了", "Turned on", "オンにしました") : mid ? L("停用了，正在写的这一期不存", "Turned off. The one being written is not kept", "停止しました。作成中の回は保存しません") : L("停用了，写过的都还在", "Turned off. Earlier ones stay", "停止しました。これまでの回は残ります"), () => { r.on = r.on ? 0 : 1; draw(); }); };
  A.b4add = () => { if (!r4("w")) b().r.push(RW()); draw(); requestAnimationFrame(() => { if (b().fo !== "w") A.b4fo("w"); }); toast(L("加了一条周报", "Added a weekly", "週報を追加しました"), () => { b().r = b().r.filter(x => x.k !== "w"); b().fo = ""; draw(); }); };
  A.b4del = k => { const l = b().r, i = l.findIndex(x => x.k === k); if (l.length === 1) { b().on = 0; b().st = ""; b().fo = ""; draw(); return toast(L("删了，写过的都还在", "Deleted. Earlier ones stay", "削除しました。これまでの回は残ります"), () => { b().on = 1; b().st = "ok"; draw(); }); } const r = l.splice(i, 1)[0]; b().fo = ""; draw(); toast(L("删了，写过的都还在", "Deleted. Earlier ones stay", "削除しました。これまでの回は残ります"), () => { b().r.splice(i, 0, r); draw(); }); };
  A.b4iss = v => { b().cur = v; if (cur() !== "briefs") open("briefs"); else draw(); up(".b4a>*", 6); $(".b4")?.scrollTo({ top: 0, behavior: calm() ? "auto" : "smooth" }); };
  A.b4see = () => { b().st = "make"; A.b4iss("i18"); };
  A.b4model = () => { b().st = "ok"; toast(L("选好模型，回到简报", "Model chosen, back to the brief", "モデルを選び、ブリーフに戻りました")); A.b4now(); };
  A.b4fix = () => { b().st = "make"; draw(); toast(L("登录好了。缺的那一段下一期补讲，这里先给你看补讲的样子", "Signed in. The next one catches up. This is how it will look", "再ログインしました。次回に補います。これは補足の見本です")); };
  document.addEventListener("keydown", e => { if (e.key === "Escape" && cur() === "briefs" && F().b4?.fo && !S.pop && !S.conv && !S.dlg) { e.stopImmediatePropagation(); const k = b().fo; A.b4fo(k); $(`.b4c[data-v="${k}"]`)?.focus(); } }, true);

  /* ---- 「自动」页：和产品现在的样子一致，一张表，点开一行就在原处看 ---- */
  const AR = () => [
    [L("今天", "Today", "今日"), [["w", "17:00", L("写周报", "Write the weekly brief", "週報を書く"), "", "clip", L("简报", "Work Brief", "Work Brief")], ["bk", "23:00", L("备份报名表", "Back up signups", "申込表のバックアップ"), L("昨天 已完成", "Yesterday, completed", "昨日 完了"), "spark", L("工作流", "Workflow", "ワークフロー")]]],
    [L("更晚", "Later", "それ以降"), [["d", L("周一 08:30", "Mon 08:30", "月曜 08:30"), L("写日报", "Write the daily brief", "日報を書く"), L("08:32 已完成", "08:32, completed", "08:32 完了"), "clip", L("简报", "Work Brief", "Work Brief")]]]
  ];
  REG.autos = { meta: () => ({ t: L("自动", "Schedule", "Schedule"), i: "clock", wide: 874, plain: 1 }), render: () => `<div class="sc b4"><div class="lh"><h1 class="pg">${L("自动", "Schedule", "Schedule")}<span class="num">3</span></h1><span class="sp"></span>${bt(L("暂停至早上 08:00", "Pause until 08:00", "朝 08:00 まで一時停止"), "toast", L("都停到明早 08:00", "All paused until 08:00", "すべて 08:00 まで停止"), "q hidn")}${bt(I("plus") + L("新建定时任务", "New scheduled task", "スケジュール実行を追加"), "set", "b4n=!", "p")}</div>
    ${F().b4n ? `<div class="b4nw"><textarea class="tx soft" rows="1" placeholder="${L("例如：放映前一晚看天气，下雨就告诉我", "For example: check the weather the night before and tell me if it rains", "例：上映前夜に天気を確認し、雨なら知らせて")}"></textarea></div>` : ""}
    ${AR().map(([g, l]) => `<div class="h2">${g}</div><div class="b4is">${l.map(([k, w, n, last, i, who4]) => `<button class="b4i au" data-a="set" data-v="b4ao=${F().b4ao === k ? "" : k}" aria-expanded="${F().b4ao === k}"><span class="b4id num">${w}</span><span class="nm" style="font-weight:530">${n}</span><span class="low sm hidn">${last}</span><span class="b4wh low sm hidn">${I(i)}${who4}</span></button>${F().b4ao === k ? `<div class="b4ao"><p class="low">${k === "bk" ? L("每天 23:00，跑「导出报名表」。", "Every day at 23:00, runs “Export signups”.", "毎日 23:00 に「申込表の書き出し」を実行。") : k === "w" ? L("每周五 17:00，把上一期以来的变化写成一页。", "Every Friday at 17:00, puts what changed since the last one into one page.", "毎週金曜 17:00 に、前回からの変化を 1 ページにまとめる。") : L("每个工作日 08:30，把上一期以来的变化写成三句话。", "Every weekday at 08:30, puts what changed since the last one into three sentences.", "平日 08:30 に、前回からの変化を 3 文にまとめる。")}</p><div class="fx">${k === "bk" ? bt(L("打开工作流", "Open the workflow", "ワークフローを開く"), "open", "flow", "s") : bt(L("在简报里改", "Change it in Work Brief", "Work Brief で変更"), "b4goto", k, "s")}${bt(L("停下", "Stop", "停止"), "toast", L("停下了，在简报里能再打开", "Stopped. Turn it on again in Work Brief", "停止しました。Work Brief で再開できます"), "s q")}</div></div>` : ""}`).join("")}</div>`).join("")}</div>` };
  A.b4goto = k => { Object.assign(b(), { on: 1, st: "ok", past: 1, cur: "i18", fo: k, r: [RD(), RW()] }); open("briefs"); };

  /* ---- 首页：只露最新一期，一行 ---- */
  { const h0 = REG.home.render; REG.home.render = id => { const h = h0(id); return F().b4h ? h.replace(/(<p class="h3l">[\s\S]*?<\/p>)/, `$1<button class="b4hm" data-a="b4iss" data-v="i18"><span class="low">${L("日报 08:32", "Daily 08:32", "日報 08:32")}</span><span class="nm el">${ISS().i18.p[0][0].replace(/<[^>]+>/g, "")}</span>${I("chev")}</button>`) : h; }; }

  /* ---- 屏 ---- */
  { const t0 = A.topic; A.topic = i => { halt(); Object.assign(F(), { b4: null, b4h: 0, b4n: false, b4ao: "" }); t0(i); }; }
  const go4 = (o = {}, p = {}) => () => { F().b4 = { on: 1, st: "ok", cur: "i18", r: [RD()], past: 1, no: [], fo: "", ...o }; one("briefs", p); };
  const both = () => [RD(), RW()];
  batch("117-4", () => ({ n: L("定时简报", "Scheduled briefs", "定時ブリーフ"), s: [
    ["b4-off", L("第一次打开", "Before it is on", "はじめて開く"), L("一句话定节奏，会读什么写在同一屏；带下划线的能点。点「先写一期看看」会自己往下走", "One sentence sets it, and what it reads is on the same screen. Underlined words open. Try “Write one first”", "1 文で設定。読むものも同じ画面に。下線の語は押せます。「先に 1 回書いてみる」で先へ進みます"), go4({ on: 0, st: "" })],
    ["b4-wait", L("刚打开", "Just turned on", "オンにした直後"), L("说清第一期什么时候好，也能现在先写", "Says when the first one comes, or write one now", "最初の回の時刻を示し、今すぐ書くこともできる"), go4({ st: "wait", past: 0 })],
    ["b4-now", L("最新一期", "The latest one", "最新の回"), L("打开就能读。句子能直接改，数字是依据，往期在下面", "Read it at once. Edit a sentence in place. Numbers open the sources", "開けばすぐ読める。文はその場で直せ、数字が出典"), go4()],
    ["b4-edit", L("改节奏", "Change it", "設定を変える"), L("点上面那一行，就在原处改；改了就存，能撤销", "Press the line above and change it in place. Saved at once, with undo", "上の行を押してその場で変更。すぐ保存され、元に戻せる"), go4({ fo: "d" })],
    ["b4-two", L("日报加周报", "Daily and weekly", "日報と週報"), L("各有时间和长短，各自接上一期", "Each has its own time and length and follows its own last one", "時刻と長さは別々で、それぞれの前回から続く"), go4({ r: both() })],
    ["b4-week", L("一页的周报", "A one-page weekly", "1 ページの週報"), L("点往期里的一行，正文换成那一期", "Press an earlier line and the page shows that one", "これまでの行を押すと、その回を表示"), go4({ r: both(), cur: "w11" })],
    ["b4-write", L("正在写", "Being written", "作成中"), L("读到哪是平台看到的，不是助理自己报的；能停，停了不存", "What was read comes from the platform. Stop it and nothing is kept", "読んだものは実際の記録から表示。停止すると保存しない"), go4({ st: "write", n: 4 })],
    ["b4-gap", L("有来源读不到", "A source is missing", "読めない資料がある"), L("只空那一段，整期照样有", "Only that part is empty. The rest is there", "その部分だけ空け、ほかは通常どおり"), go4({ st: "gap" })],
    ["b4-make", L("下一期补讲", "Catching up", "次回に補う"), L("上次没读到的，从那时起补上", "Picks up from when that source was last read", "前回読めなかった分を、その時点から補う"), go4({ st: "make" })],
    ["b4-quiet", L("没有变化", "Nothing changed", "変化なし"), L("一句话，不凑", "One line, nothing padded", "1 文だけ。水増ししない"), go4({ cur: "i16" })],
    ["b4-miss", L("电脑没开", "The computer was off", "電源オフ"), L("错过的占一行、不补写；这一期把中间的都讲到", "Missed ones keep a line and are not made up. This one covers the gap", "未実行は 1 行残し、後から書かない。今回が間をまとめて伝える"), go4({ st: "miss" })],
    ["b4-fail", L("没写成", "Not written", "作成できず"), L("说清原因，当场能再写；上一期还在下面", "Says why and can be retried here. Earlier ones stay below", "理由を示し、その場で再実行。これまでの回は下に残る"), go4({ st: "fail" })],
    ["b4-model", L("还没选模型", "No model yet", "モデル未選択"), L("选好就接着写这一期", "Choose one and it carries on", "選ぶとこの回の作成に進む"), go4({ st: "nomodel" })],
    ["b4-raw", L("没给依据", "No sources given", "出典なし"), L("写了却没按要求交，原文整段留着", "Written but not handed in as asked. The text is kept whole", "指定の形で提出されなくても、原文を残す"), go4({ st: "raw" })],
    ["b4-perm", L("收回一样", "One permission withdrawn", "許可を 1 つ取り消し"), L("收回的不读，写明没读，不算出错", "It is not read, says so, and is no error", "読まずにその旨を示す。エラーではない"), go4({ st: "off", no: ["code"], fo: "" })],
    ["b4-me", L("个人空间的简报", "In your personal space", "個人スペースのブリーフ"), L("只看你勾的项目的概况；数字打开那个项目", "Only overviews of the projects you ticked. Numbers open the project", "選んだプロジェクトの概要だけ。数字でそのプロジェクトを開く"), go4({ fo: "" }, { m: "p:me" })],
    ["b4-home", L("首页只露一行", "One line on Home", "ホームには 1 行"), L("项目简报下面多一行最新一期，点了就读", "The latest one sits under the project brief", "プロジェクト概要の下に最新の回が 1 行"), () => { go4()(); TOPICS().find(t => t.id === "hm").run(); F().b4h = 1; draw(); }],
    ["b4-auto", L("在「自动」里", "In Schedule", "Schedule での表示"), L("和别的自动任务排在一起，点开能停，要改去简报；新建时的例子也换了", "Listed with everything else that runs by itself. Stop it here, change it in Work Brief", "ほかの自動実行と並ぶ。ここで停止、変更は Work Brief で"), () => { F().b4 = { on: 1, st: "ok", cur: "i18", r: both(), past: 1, no: [] }; F().b4ao = "d"; F().b4n = true; one("autos"); }],
    ["b4-tell", L("通知", "Notifications", "通知"), L("「写好了」默认不提醒；「没写成」进通知列表，不弹横幅", "“Ready” is off by default. “Not written” goes to the list without a banner", "「できました」は初期オフ。「作成できず」は一覧に入り、バナーは出ない"), () => { F().b4tell = 1; one("set:notify"); setTimeout(() => $('[data-ch="c21"]')?.scrollIntoView({ block: "center" }), 30); }]
  ] }));
}
