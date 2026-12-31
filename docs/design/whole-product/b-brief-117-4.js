/* 117-4 定时简报。取代 117-1 一组里的「定时简报」四屏和设置里那一行。
   一页只有三样：最新一期（正文就是页面）、上面一句节奏（点开就地改）、下面往期。没有弹窗，没有另一处设置。
   新的一期正在写时，正在读的那一期不动，只在上面多一行；写好了也等本人点了才换。
   原型里的今天是 12 月 18 日星期五 08:40。全部是模拟数据。
   b()：on 打开过；r 几条节奏；nw 正在加的一条；st 今天这期怎样；cur 在看哪一期；wr 正在写；rdy 写好了还没换；
   no18 今天这期还没有；man 今天又写过一期；no 收回的读取；ed 本人改过的句子 */
{
  const RD = () => ({ k: "d", w: 0, t: "08:30", l: 0, f: "", on: 1 }), RW = () => ({ k: "w", w: 2, t: "17:00", l: 1, f: "", on: 1 }), RM = () => ({ k: "m", w: 4, t: "09:00", l: 1, f: "", on: 1 });
  const b = () => (F().b4 ||= { on: 0, st: "", cur: "i18", r: [RD()], past: 1, no: [], ed: {} });
  const me4 = () => S.m === "p:me", calm = () => still(), r4 = k => k === "n" ? b().nw : b().r.find(x => x.k === k);

  /* ---- 节奏：名字由重复规则来，不用人起 ---- */
  const DAILY = () => L("日报", "Daily", "日報"), WEEKLY = () => L("周报", "Weekly", "週報"), MONTHLY = () => L("月报", "Monthly", "月報");
  const WHEN = () => [
    [L("工作日", "weekday", "平日"), DAILY(), L("周一", "Mon", "月曜")],
    [L("天", "day", "日"), DAILY(), L("明天", "tomorrow", "明日")],
    [L("周五", "Friday", "金曜"), WEEKLY(), L("今天", "today", "今日")],
    [L("周一", "Monday", "月曜"), WEEKLY(), L("周一", "Mon", "月曜")],
    [L("月 1 日", "month on the 1st", "月 1 日"), MONTHLY(), L("1 月 1 日", "Jan 1", "1月1日")]
  ];
  const LONG = () => [L("三句话", "three sentences", "3 文"), L("一页", "one page", "1 ページ")];
  const nameOf = r => WHEN()[r.w][1], nextOf = r => `${WHEN()[r.w][2]} ${r.t}`;
  const short = r => `${L(["工作日", "每天", "每周五", "每周一", "每月 1 日"][r.w], ["Weekdays", "Every day", "Fridays", "Mondays", "Monthly"][r.w], ["平日", "毎日", "毎週金曜", "毎週月曜", "毎月 1 日"][r.w])} ${r.t}`;
  const live = () => b().r.filter(r => r.on), soon = () => live().sort((x, y) => (x.w === 2 ? -1 : y.w === 2 ? 1 : x.w - y.w))[0];
  const w4 = (r, p, t) => `<button class="tok" id="b4${p}_${r.k}" data-a="pop" data-v="at|b4${p}_${r.k}" aria-haspopup="menu">${t}</button>`;
  const nb = t => `<span class="b4nb">${t}</span>`;
  const SAY = r => { const w = w4(r, "w", WHEN()[r.w][0]), t = w4(r, "t", r.t), l = w4(r, "l", LONG()[r.l]); return L(`每${r.w ? "" : "个"}${w} ${nb(t + "，")}<wbr>把新变化写成${nb(l + "。")}`, `Every ${w} at ${nb(t + ",")} sum up what's new in ${nb(l + ".")}`, `${["", "毎", "毎週", "毎週", "毎"][r.w]}${w} ${t} に、<wbr>新しい変化を${l}にまとめる。`); };
  ["d", "w", "m", "n"].forEach(k => {
    POPS["b4w_" + k] = () => ({ at: "#b4w_" + k, w: 210, h: WHEN().map((x, i) => rw({ n: L(`每${i ? "" : "个"}${x[0]}`, `Every ${x[0]}`, ["平日", "毎日", "毎週金曜", "毎週月曜", "毎月 1 日"][i]), a: "b4set", v: `${k}|w|${i}`, r: r4(k).w === i ? I("check") : "" })).join("") + `<hr>${rw({ i: "redo", n: L("别的重复", "Another pattern", "ほかの繰り返し"), a: "toast", v: L("打开日历里同一个重复编辑器（见 125-1「重复」）", "Opens the same repeat editor as Calendar (see 125-1)", "カレンダーと同じ繰り返しの編集を開く（125-1 参照）") })}` });
    POPS["b4t_" + k] = () => ({ at: "#b4t_" + k, w: 168, h: ["07:00", "08:30", "12:00", "17:00", "21:00"].map(t => rw({ n: `<span class="num">${t}</span>`, a: "b4set", v: `${k}|t|${t}`, r: r4(k).t === t ? I("check") : "" })).join("") + `<hr><label class="b4tm"><span>${L("别的时间", "Another time", "ほかの時刻")}</span><input type="time" class="tx" data-b4t="${k}" value="${r4(k).t}"></label>` });
    POPS["b4l_" + k] = () => ({ at: "#b4l_" + k, w: 200, h: LONG().map((x, i) => rw({ n: x, a: "b4set", v: `${k}|l|${i}`, r: r4(k).l === i ? I("check") : "" })).join("") });
  });
  /* 自己输时间：每按一下就换上面那句，菜单留着；回车或点别处才算完 */
  document.addEventListener("input", e => { const k = e.target.dataset?.b4t, v = e.target.value; if (!k || !v) return; r4(k).t = v; const t = document.createElement("div"); t.innerHTML = REG.briefs.render("briefs"); $("#b4t_" + k).textContent = v; [".b4go>.low", ".b4l"].forEach(q => { const x = $(q), y = $(q, t); if (x && y) x.innerHTML = y.innerHTML; }); });
  document.addEventListener("keydown", e => { const k = e.target.dataset?.b4t; if (k && e.key === "Enter") { e.preventDefault(); S.pop = null; show("#b4t_" + k); } });
  document.addEventListener("input", e => { const k = e.target.dataset?.b4f; if (k) r4(k).f = e.target.value; });

  /* ---- 会读什么：打开前一样一样列出来；打开以后只剩一句，要改去权限 ---- */
  const KINDS4 = () => [["mail", L("订阅和邮件", "Feeds and mail", "購読とメール")], ["code", L("AI 编程对话", "AI coding conversations", "AI コーディングの会話")], ["clock", L("工作记录", "Work records", "作業記録")], ["doc", L("项目文件", "Project files", "プロジェクトのファイル")], ["plug", L("已连接的账号", "Connected accounts", "接続済みのアカウント")]];
  const MANAGE = () => me4()
    ? `<button class="b4lk" data-a="toast" data-v="${L("打开个人空间的设置，在那里改勾选", "Opens Personal settings, where you tick projects", "個人スペースの設定を開いて選択を変更")}">${L("改项目", "Change projects", "プロジェクトを変更")}</button>`
    : `<button class="b4lk" data-a="open" data-v="set:allow">${L("在权限里管理", "Manage in Permissions", "許可のルールで管理")}</button>`;
  const READS = () => `<div class="b4rs"><div class="low sm">${me4() ? L("会看", "Looks at", "見るもの") : L("会读", "Reads", "読むもの")}</div><ul class="b4rd">${(me4()
    ? [["folder", L("河岸放映会", "Riverside screening", "川辺の上映会")], ["folder", L("纸船工作室", "Paper Boat Studio", "紙舟スタジオ")]]
    : [["folder", L("这个项目里的内容", "What's in this project", "このプロジェクトの内容")], ...KINDS4()]).map(([i, n]) => `<li>${I(i)}${n}</li>`).join("")}</ul><p class="low sm b4rn">${me4()
    ? L("只看这两个项目的概况：待办、日程、通知、主简报和后台任务。", "Only the overview of these two: to-dos, events, notifications, main briefs and background tasks.", "この 2 件の概要だけ：ToDo、予定、通知、メインのブリーフ、バックグラウンドの作業。")
    : L("只读，不改动，也不往外发。", "Read-only. It changes nothing and sends nothing out.", "読むだけです。変更も外部への送信もしません。")} ${MANAGE()}</p></div>`;
  const READ1 = () => { const off = KINDS4().filter(([i]) => b().no.includes(i)).map(x => x[1]), n = 5 - off.length; return `<p class="low sm b4rn">${me4()
    ? L("会看你勾的 2 个项目的概况。", "Looks at the overview of the 2 projects you ticked.", "選んだ 2 件のプロジェクトの概要を見ます。")
    : off.length ? L(`会读这个项目和 ${n} 样私人内容。${off[0]}已收回。`, `Reads this project and ${n} kinds of private content. ${off[0]} withdrawn.`, `このプロジェクトと個人の内容 ${n} 種類を読みます。${off[0]}は許可なし。`)
    : L("会读这个项目和 5 样私人内容，只读。", "Reads this project and 5 kinds of private content, read-only.", "このプロジェクトと個人の内容 5 種類を読みます（読むだけ）。")} ${MANAGE()}</p>`; };
  const FOCUS = r => `<label class="b4fc"><span class="low sm">${L("特别想看什么", "Anything to watch for", "特に知りたいこと")}</span><textarea class="tx soft" rows="1" data-b4f="${r.k}" placeholder="${L("可以不写。例如：报名和场地的变化先说", "Optional. For example: signups and venue first", "任意。例：申込と会場の変化を先に")}">${esc(r.f)}</textarea></label>`;

  /* ---- 每一期 ---- */
  const D = n => ({ 18: L("12 月 18 日，星期五", "Friday, December 18", "12月18日（金）"), 17: L("12 月 17 日，星期四", "Thursday, December 17", "12月17日（木）"), 16: L("12 月 16 日，星期三", "Wednesday, December 16", "12月16日（水）"), 15: L("12 月 15 日，星期二", "Tuesday, December 15", "12月15日（火）"), 11: L("12 月 11 日，星期五", "Friday, December 11", "12月11日（金）") })[n];
  const d4 = n => ({ 18: L("今天", "Today", "今日"), 17: L("昨天", "Yesterday", "昨日"), 16: L("周三", "Wed", "水曜"), 15: L("周二", "Tue", "火曜"), 14: L("周一", "Mon", "月曜"), 11: L("12 月 11 日", "Dec 11", "12月11日") })[n];
  const day = (n, t) => L(`12 月 ${n} 日 ${t}`, `Dec ${n}, ${t}`, `12月${n}日 ${t}`), to4 = (n, t) => L(`${n} 日 ${t}`, `Dec ${n}, ${t}`, `${n}日 ${t}`);
  const GUIDE = () => ["doc", L("确认入场指引", "Confirm the entry guide", "入場案内を確認する"), "doc:guide"];
  /* p：一句和它的依据；h：一页的里面几段；n：能接着办的；from、to：讲哪一段；at：什么时候写好 */
  const ISS = () => ({
    m18: { d: 18, k: b().mk || 0, tm: "08:41", quiet: L("今天 08:31 以来没有变化。", "Nothing changed since 08:31 today.", "今日 08:31 以降、変化はありません。"), p: [], from: day(18, "08:31"), to: "08:40", at: "08:41" },
    i18: { d: 18, k: 0, p: me4() ? [
      [L("<b>河岸放映会</b>：入口改到东门，18:30 开门，指引等你确认。", "<b>Riverside screening</b>: entry moves to the east gate at 18:30, and the guide waits for you.", "<b>川辺の上映会</b>：入場は東門、18:30 開場に変更。案内は確認待ちです。"), "p:river"],
      [L("<b>纸船工作室</b>：新片的预告剪好了，下周二交。", "<b>Paper Boat Studio</b>: the trailer is cut and due next Tuesday.", "<b>紙舟スタジオ</b>：新作の予告編が完成。提出は来週火曜です。"), "p:boat"],
      [L("两边都约了周六下午，15:00 到 16:00 撞在一起。", "Both have you on Saturday afternoon, and 15:00 to 16:00 overlaps.", "土曜の午後は両方に予定があり、15:00〜16:00 が重なっています。"), "cal"]] : [
      [L("场地把开门提前到 18:30，从东门进。", "The venue moved doors to 18:30, by the east gate.", "会場は開場を 18:30 に早め、東門からの入場になりました。"), "src:venue"],
      [L("报名到了 206 人，黄昏场只剩 12 个位子。", "Signups reached 206, and the dusk show has 12 seats left.", "申込は 206 人に達し、夕暮れの回は残り 12 席です。"), "data:signup"],
      [L("露台借用还没回信，今天是第 3 天。", "Still no reply on the terrace booking, now day 3.", "テラスの借用はまだ返事がなく、今日で 3 日目です。"), "todos"]],
      n: me4() ? [["cal", L("挪开周六撞上的一小时", "Move the clash on Saturday", "土曜の重なりをずらす"), "cal"], GUIDE()] : [["todo", L("催一下场地方", "Nudge the venue", "会場に催促する"), "todos"], GUIDE()],
      from: day(17, "08:30"), to: to4(18, "08:31"), at: "08:32" },
    i17: { d: 17, k: 0, gap: 1, p: [
      [L("夜场加了 20 个位子，现在最多 120 人。", "The night show gained 20 seats and now holds 120.", "夜の回は 20 席増え、定員は 120 人になりました。"), "data:signup"],
      [L("志愿者 18 位里还有 2 位没回。", "Two of the 18 volunteers have not replied.", "ボランティア 18 人のうち 2 人が未返信です。"), "todos"]],
      n: [["todo", L("问问没回的 2 位", "Ask the two who have not replied", "未返信の 2 人に確認する"), "todos"]], from: day(16, "08:31"), to: to4(17, "08:30"), at: "08:31" },
    i16: { d: 16, k: 0, quiet: L("周二 08:31 以来没有变化。", "Nothing changed since Tuesday 08:31.", "火曜 08:31 以降、変化はありません。"), p: [], from: day(15, "08:31"), to: to4(16, "08:31"), at: "08:31" },
    i15: { d: 15, k: 0, p: [[L("报名过了 150 人，午后场最慢，才 31 人。", "Signups passed 150. The matinee is slowest at 31.", "申込は 150 人を超えました。午後の回は 31 人で最も少ないです。"), "data:signup"]], n: [], from: day(11, "08:31"), to: to4(15, "08:31"), at: "08:32" },
    w11: { d: 11, k: 1, page: 1, p: [[L("报名页上线四天，收到 118 份报名。放映介绍定稿，海报印了 200 张。", "The signup page has been up four days with 118 signups. The intro is final and 200 posters are printed.", "申込ページは公開 4 日で 118 件。上映紹介は確定し、ポスターを 200 枚印刷しました。"), "data:signup"]], h: [
      [L("定了什么", "Decided", "決まったこと"), L("放映改成三场：午后、黄昏、夜场。夜场先按 100 人收。", "Three shows: matinee, dusk and night. The night show takes 100 for now.", "上映は午後・夕暮れ・夜の 3 回。夜の回はまず定員 100 人とします。"), "doc:guide"],
      [L("还没完", "Still open", "残っていること"), L("露台能借到几点，场地方还没答。雨天放在哪里放，两个地方还在比。", "The venue has not said how late the terrace is ours. Two rain venues are still being compared.", "テラスを何時まで使えるか、会場の返事待ちです。雨天時の会場は 2 か所で検討中です。"), "todos"]],
      n: [["table", L("看看午后场怎么补人", "See how to fill the matinee", "午後の回の集客を考える"), "data:signup"]], from: day(4, "17:00"), to: to4(11, "17:01"), at: "17:03" }
  });
  const kindOf = k => k ? WEEKLY() : DAILY(), newest = () => b().man ? "m18" : b().no18 ? "i17" : "i18";
  const open4 = (v, n) => v[0] === "p" ? `<sup class="src"><button data-a="ws" data-v="${v}" aria-label="${L("打开这个项目", "Open the project", "プロジェクトを開く")}">${n}</button></sup>` : src(n, v);
  const H2 = t => `<div class="h2" role="heading" aria-level="2">${t}</div>`;
  const NEXT = l => l?.length ? `${H2(L("能接着办的", "You could pick up", "続きから進められること"))}${l.map(([i, n, v]) => rw({ i, n, v })).join("")}` : "";
  /* 讲到的那一刻就是材料读到的那一刻，不另写一个时间 */
  const colophon = (x, id) => { const s = id === "i18" ? b().st : ""; return `<p class="b4co">${s === "first" ? L("第一期，讲最近一个工作日的变化", "The first one, covering the last weekday", "最初の回。直近の 1 営業日分です")
    : s === "miss" ? L("讲 12 月 14 日 08:31 到 18 日 08:31 的变化，中间错过三期", "Covers Dec 14, 08:31 to Dec 18, 08:31, with three missed in between", "12月14日 08:31〜18日 08:31 の変化。間の 3 回は未実行")
    : L(`讲 ${x.from} 到 ${x.to} 的变化`, `Covers ${x.from} to ${x.to}`, `${x.from}〜${x.to} の変化`)}${L(`，${x.at} 写好。`, `. Written ${x.at}.`, `。${x.at} に作成。`)} <button class="b4lk" data-a="toast" data-v="${L("打开写这一期的那段对话", "Opens the conversation that wrote this one", "この回を書いた会話を開く")}">${L("查看过程", "See how it was written", "作成の過程を見る")}</button></p>`; };
  const top4 = (x, extra = "") => `<div class="b4dt"><h2 tabindex="-1">${D(x.d)}${x.tm ? ` <span class="num">${x.tm}</span>` : ""}</h2><span class="low">${kindOf(x.k)}</span>${extra}${b().cur === newest() || b().wr?.kind === "first" ? "" : `<span class="sp"></span><button class="b4lk" data-a="b4iss" data-v="${newest()}">${L("回到最新一期", "Back to the latest", "最新の回に戻る")}</button>`}</div>`;
  /* 一句一段。句子能直接改，改过的留个记号；依据不在能改的范围里，删不掉 */
  const sent = (t, i, v, n) => { const k = `${b().cur}|${i}`, e = b().ed?.[k]; return `<p data-b4p ${e === undefined ? "" : `data-ed="${EDITED()}"`}><span data-b4e="${k}" contenteditable="plaintext-only" spellcheck="false" role="textbox" aria-label="${L("这一句，可以直接改", "This sentence, editable", "この文（編集できます）")}">${e === undefined ? t : esc(e)}</span>${v ? open4(v, n) : ""}</p>`; };
  const EDITED = () => L("你改过", "Edited by you", "編集済み");

  /* ---- 正在写：头一回没有别的可看，占整块；以后只在正在读的那一期上面多一行 ---- */
  const STEPS4 = () => [L("待办", "to-dos", "ToDo"), L("日历", "the calendar", "カレンダー"), L("文稿", "documents", "文書"), L("报名表", "signups", "申込表"), L("订阅和邮件", "feeds and mail", "購読とメール"), L("工作记录", "work records", "作業記録")];
  const doing = () => { const n = b().wr.n, l = STEPS4(); return n < l.length ? L(`在读${l[n]}`, `Reading ${l[n]}`, `${l[n]}を読んでいます`) : L("在写", "Writing", "書いています"); };
  const steps = () => STEPS4().map((t, i) => `<span class="${i < b().wr.n ? "ok" : i === b().wr.n ? "on" : ""}">${i < b().wr.n ? I("check") : ""}${t}</span>`).join("");
  const follow = () => bt(L("查看过程", "Follow along", "過程を見る"), "toast", L("打开写这一期的那段对话", "Opens the conversation that is writing it", "この回を書いている会話を開く"), "s q");
  const halt4 = () => bt(L("停下", "Stop", "停止"), "b4stop", "", "s"), demo = () => b().wr.sim ? "" : bt(L("模拟：写好了", "Simulate: finished", "模擬：完成"), "b4done", "", "s q", "data-demo");
  function STRIP() {
    if (b().rdy) return `<div class="b4st" role="status">${st("ok")}<span class="b">${L("今天这期写好了", "Today's is ready", "今日の回ができました")}</span><span class="sp"></span>${bt(L("现在看", "Read it", "読む"), "b4swap", "", "s")}</div>`;
    const w = b().wr; if (!w || w.kind === "first") return "";
    return `<div class="b4st">${st("run")}<span role="status"><span class="b">${w.kind === "auto" ? L("正在写今天这期", "Writing today's", "今日の回を作成中") : L("正在写新的一期", "Writing a new one", "新しい回を作成中")}</span> <span class="low b4ds">${doing()}</span></span><span class="sp"></span>${demo()}${follow()}${halt4()}</div>`;
  }
  const FIRST = () => `<article class="b4a">${top4(ISS().i18)}<div class="b4w">${st("run")}<span role="status" class="b4ds">${doing()}</span><span class="sp"></span>${follow()}${halt4()}</div><div class="b4wl">${steps()}</div></article>`;
  const again = () => L("再写一次", "Write it again", "もう一度書く");

  function LEAD() {
    if (b().wr?.kind === "first") return FIRST();
    const id = b().cur, x = ISS()[id], isNew = id === "i18", s = isNew ? b().st : "";
    if (s === "fail" || s === "nomodel") return `<article class="b4a">${top4(x)}<p class="b4big">${L("这一期没写成。", "This one was not written.", "この回は作成できませんでした。")}</p><p class="b4wy">${s === "fail" ? L("模型没有响应。", "The model did not respond.", "モデルが応答しませんでした。") : L("还没有选模型。", "No model is chosen yet.", "モデルが未選択です。")}</p><div class="fx wrap" style="margin-top:18px">${s === "fail" ? bt(again(), "b4again", "", "p") + bt(L("查看对话", "See the conversation", "会話を見る"), "toast", L("打开那段对话", "Opens that conversation", "その会話を開く"), "q") : bt(L("去选模型", "Choose a model", "モデルを選ぶ"), "b4model", "", "p")}</div></article>`;
    if (s === "raw") return `<article class="b4a">${top4(x, `<span class="b4tg">${L("无依据", "No sources", "出典なし")}</span>`)}<p class="b4rw">${L("今天的情况：场地那边来信说开门时间提前了，改从东门进。报名人数继续上涨，黄昏场快满。露台借用的事还在等对方回复。建议尽快确认入场指引，并考虑催一下场地方。", "Today: the venue wrote that doors open earlier, by the east gate. Signups keep rising and the dusk show is nearly full. The terrace booking still waits for a reply. Consider confirming the entry guide soon and nudging the venue.", "本日の状況：会場から開場時刻を早め、東門から入場するとの連絡がありました。申込は増え続け、夕暮れの回はまもなく満席です。テラスの借用は返信待ちです。入場案内の確認と、会場への催促をおすすめします。")}</p><p class="b4co">${L("助理没有逐句写明依据，原文整段留在这里。", "The Assistant gave no source for each sentence, so the full text is kept here.", "文ごとの出典がないため、原文をそのまま残しています。")} <button class="b4lk" data-a="b4again">${again()}</button></p></article>`;
    if (x.quiet) return `<article class="b4a">${top4(x)}<p class="b4big">${x.quiet}</p>${colophon(x, id)}</article>`;
    const gap = (x.gap && !isNew) || s === "gap" ? `<p class="b4gp"><span><b>${L("订阅和邮件没读到。", "Feeds and mail could not be read.", "購読とメールを読めませんでした。")}</b>${L("邮箱登录过期了，这一段空着，下一期补讲。", " The mailbox sign-in expired. This part is empty, and the next one catches up.", "メールのログイン期限が切れています。この部分は空けておき、次回に補います。")}</span>${isNew ? bt(L("重新登录", "Sign in again", "再ログイン"), "b4fix", "", "s") : b().no18 ? "" : `<button class="b4lk" data-a="b4see">${L("看补讲", "See the catch-up", "補足を見る")}</button>`}</p>` : "";
    const make = s === "make" ? `<p data-b4p><span class="b4tg">${L("补讲周四", "Catch-up for Thursday", "木曜分の補足")}</span>${L("灯光公司来信，发电机周六 15:00 送到东门。", "The lighting company wrote that the generator reaches the east gate on Saturday at 15:00.", "照明会社から、発電機は土曜 15:00 に東門へ届くと連絡がありました。")}${src(4, "art:1")}</p>` : "";
    const no = s === "off" ? `<p class="b4gp"><span>${L("AI 编程对话没读，你在权限里收回了。", "AI coding conversations were not read. You withdrew that permission.", "AI コーディングの会話は、許可が取り消されているため読んでいません。")}</span></p>` : "";
    return `<article class="b4a ${x.page ? "pg1" : ""}">${top4(x)}${x.p.map(([t, v], i) => sent(t, i, v, i + 1)).join("")}${make}${(x.h || []).map(([h, t, v], i) => `<h3>${h}</h3>${sent(t, "h" + i, v, x.p.length + i + 1)}`).join("")}${gap}${no}${NEXT(x.n)}${colophon(x, id)}</article>`;
  }

  /* ---- 往期：一行一期，最新一期不列。没写成、错过、没变化都占一行。在看哪一期只移动那个点，行不增不减 ---- */
  function PAST() {
    if (!b().past) return "";
    const s = b().st, two = b().r.length > 1, l = [], quiet = L("没有变化", "Nothing changed", "変化なし"), first = id => ISS()[id].p[0][0].replace(/<[^>]+>/g, "");
    const row = (id, n, k, t, c = "", ic = "", more = "") => l.push(`<${id ? `button data-a="b4iss" data-v="${id}" ${b().cur === id ? 'aria-current="true"' : ""}` : "div"} class="b4i ${c}"><span class="b4id num">${d4(n)}${more}</span>${two ? `<span class="b4ik">${kindOf(k)}</span>` : ""}<span class="nm">${ic}${t}</span></${id ? "button" : "div"}>`);
    const miss = n => row("", n, 0, L("错过了，电脑没开", "Missed, the computer was off", "未実行（電源オフ）"), "low", I("clock"));
    if (me4()) [[17, L("纸船工作室的合同签回来了。", "Paper Boat Studio got the signed contract back.", "紙舟スタジオの契約書が署名済みで戻りました。"), ""], [16, quiet, "low"]].forEach(([n, t, c]) => l.push(`<button data-a="toast" data-v="${none()}" class="b4i ${c}"><span class="b4id">${d4(n)}</span><span class="nm">${t}</span></button>`));
    else {
      if (b().man) row("i18", 18, 0, first("i18"), "", "", " 08:32");
      if (s === "miss") { [17, 16, 15].forEach(miss); row("", 14, 0, first("i15")); }
      else { if (!b().no18) row("i17", 17, 0, first("i17")); row("i16", 16, 0, quiet, "low"); row("i15", 15, 0, first("i15")); miss(14); }
      if (two) row("w11", 11, 1, first("w11"));
    }
    return `${H2(L("往期", "Earlier", "これまで"))}<div class="b4is ${b().man ? "b4t2" : ""}">${l.join("")}</div>${me4() ? "" : `<button class="b4mb" data-a="toast" data-v="${L("打开主简报（现在的简报页）", "Opens the main brief, the existing page", "メインのブリーフ（従来のページ）を開く")}">${I("doc")}<span>${L("主简报", "Main brief", "メインのブリーフ")}</span><span class="low">${L("讲项目现在怎样，不随定时变", "How the project stands now. Scheduled briefs leave it alone", "プロジェクトの現状。定時のブリーフでは変わりません")}</span></button>`}`;
  }

  /* ---- 节奏：一行；点开就在下面改，改了就存。加一条先看好，点「打开」才算有 ---- */
  const PANEL = (r, add) => `<div class="b4p"><div class="fx"><p class="say" style="flex:1;margin:0">${SAY(r)}</p>${add ? "" : sw(r.on, "b4tog", r.k, nameOf(r))}</div>${FOCUS(r)}${READ1()}<div class="fx wrap b4pf">${add
    ? `${bt(L("打开", "Turn it on", "オンにする"), "b4new", "", "p s")}${bt(L("取消", "Cancel", "キャンセル"), "b4add", "", "s q")}<span class="low sm">${L(`第一期在${nextOf(r)}`, `First one ${nextOf(r)}`, `最初の回は${nextOf(r)}`)}</span>`
    : bt(L("删掉这条", "Delete this one", "この設定を削除"), "b4del", r.k, "s q")}</div></div>`;
  const fold = (k, h) => `<div class="b4f ${b().fo === k ? "on" : ""}" data-b4o="${k}"><div>${h}</div></div>`;
  const RLINE = () => { const n = soon(); return `<div class="b4l">${b().r.map(r => `<button class="b4c ${r.on ? "" : "off"}" data-a="b4fo" data-v="${r.k}" aria-expanded="${b().fo === r.k}">${short(r)}<span>${r.on ? nameOf(r) : L("已停用", "off", "停止中")}</span>${I("down")}</button>`).join("")}${b().r.length > 2 ? "" : `<button class="b4c add" data-a="b4add" aria-expanded="${b().fo === "n"}">${I("plus")}<span>${L("再加一条", "Add another", "追加")}</span></button>`}<span class="sp"></span>${b().st === "wait" ? "" : `<span class="low sm hidn">${n ? L(`下一期 ${nextOf(n)}`, `Next ${nextOf(n)}`, `次回 ${nextOf(n)}`) : L("都已停用", "All off", "すべて停止中")}</span>`}</div>${b().r.map(r => fold(r.k, PANEL(r))).join("")}${b().nw ? fold("n", PANEL(b().nw, 1)) : ""}`; };

  const EMPTY = () => { const r = b().r[0]; return `<div class="b4e"><p class="b4h">${SAY(r)}</p>${FOCUS(r)}${READS()}<div class="fx wrap b4go">${bt(L("打开定时简报", "Turn it on", "定時ブリーフをオンにする"), "b4on", "", "p")}${bt(L("先写一期看看", "Write one first", "先に 1 回書いてみる"), "b4try", "", "q")}<span class="low sm">${L(`打开后，第一期在${nextOf(r)}`, `Once on, the first one comes ${nextOf(r)}`, `オンにすると、最初の回は${nextOf(r)}`)}</span></div></div>`; };
  const WAIT4 = () => { const n = nextOf(soon() || b().r[0]); return `<article class="b4a"><p class="b4big">${L(`第一期会在${n} 写好。`, `The first one will be ready ${n}.`, `最初の回は${n} にできます。`)}</p><div class="fx" style="margin-top:18px">${bt(L("现在先写一期", "Write one now", "今すぐ 1 回書く"), "b4now", "", "")}</div></article>`; };
  /* 先写了一期、还没打开：看完再问一句 */
  const ASK4 = () => { const r = b().r[0]; return `<div class="b4q"><span>${L(`以后${r.w ? "" : "每个"}${short(r)} 都写一期？`, `Write one like this ${["every weekday", "every day", "every Friday", "every Monday", "every month"][r.w]} at ${r.t}?`, `今後も${short(r)} に作成しますか？`)}</span>${bt(L("打开", "Turn it on", "オンにする"), "b4tog", r.k, "p s")}</div>`; };
  POPS.b4wr = () => ({ at: "#b4nw", right: 1, w: 180, h: live().map(r => rw({ n: L(`写${nameOf(r)}`, `Write the ${nameOf(r).toLowerCase()}`, `${nameOf(r)}を書く`), a: "b4now", v: r.k })).join("") });
  const HEAD4 = () => { if (!b().on || (b().st === "wait" && !b().wr) || b().wr?.kind === "first") return ""; const many = live().length > 1; return bt(I("edit") + L("现在写一期", "Write one now", "今すぐ書く"), many ? "pop" : "b4now", many ? "at|b4wr" : "", "s", `id="b4nw" ${many ? 'aria-haspopup="menu"' : ""} ${b().wr ? "disabled" : ""}`); };
  REG.briefs = {
    meta: () => ({ t: L("简报", "Work Brief", "Work Brief"), i: "clip", list: "briefs", plain: 1 }),
    render: () => `<div class="sc b4"><div class="lh"><h1 class="pg">${L("简报", "Work Brief", "Work Brief")}</h1><span class="sp"></span>${HEAD4()}</div>${!b().on ? EMPTY() : `${RLINE()}${STRIP()}${b().st === "wait" && !b().wr ? WAIT4() : LEAD()}${b().try && !live().length && !b().wr && b().st !== "wait" ? ASK4() : ""}${b().st === "wait" ? "" : PAST()}`}</div>`
  };

  /* ---- 动作 ---- */
  /* 重画后把焦点放回该在的地方，键盘和读屏不会掉回页面开头 */
  const show = q => { draw(); $(q)?.focus({ preventScroll: true }); }, HEADING = ".b4a h2", toTop = () => $(".b4")?.scrollTo({ top: 0, behavior: calm() ? "auto" : "smooth" });
  const up = (y = 10) => { if (!calm()) $$(".b4a>*").forEach((e, i) => e.animate([{ opacity: 0, transform: `translateY(${y}px)` }, { opacity: 1, transform: "none" }], { duration: 420, delay: i * 55, easing: "cubic-bezier(.2,.8,.2,1)", fill: "backwards" })); };
  let tick; const halt = () => { clearInterval(tick); tick = 0; };
  const run4 = kind => { halt(); Object.assign(b(), { wr: { kind, n: 0, sim: 1 }, fo: "", rdy: 0 }); S.pop = null; show("[data-a=b4stop]"); if (kind === "first") up(); toTop(); tick = setInterval(() => { const w = F().b4?.wr; if (!w) return halt(); w.n++; if (w.n > 7) return A.b4done(); if (cur() !== "briefs") return; $$(".b4ds").forEach(x => { x.textContent = doing(); }); const l = $(".b4wl"); if (l) l.innerHTML = steps(); }, calm() ? 120 : 620); };
  A.b4now = k => { if (b().st === "wait" || !b().past) return run4("first"); b().mk = k === "w" ? 1 : 0; run4("now"); };
  A.b4again = () => { b().back = b().st; run4("first"); };
  /* 自己要写的，写好就换上；到点自动写的，等本人点了才换 */
  A.b4done = () => { const k = b().wr?.kind; halt(); b().wr = null; if (k === "auto") { b().rdy = 1; return draw(); } if (k === "first") Object.assign(b(), { st: b().back ? "ok" : "first", cur: "i18", back: "" }); else Object.assign(b(), { man: 1, cur: "m18" }); show(HEADING); up(); };
  A.b4swap = () => { Object.assign(b(), { rdy: 0, no18: 0, st: "make", cur: "i18" }); show(HEADING); up(); toTop(); };
  A.b4stop = () => { const k = b().wr?.kind; halt(); b().wr = null; if (k === "first") Object.assign(b(), { st: b().back || "wait", back: "" }); show(k === "first" ? ".b4a .bt" : HEADING); toast(L("停下了，写到一半的不保存", "Stopped. The unfinished one is not kept", "停止しました。途中の内容は保存しません")); };
  A.b4on = () => { const from = $(".b4h")?.getBoundingClientRect(); Object.assign(b(), { on: 1, st: "wait", past: 0 }); show(".b4c"); const to = $(".b4c"); if (from && to && !calm()) { const r = to.getBoundingClientRect(); to.animate([{ transform: `translate(${from.left - r.left}px,${from.top - r.top}px) scale(1.5)`, transformOrigin: "0 0", opacity: 0 }, { transform: "none", transformOrigin: "0 0", opacity: 1 }], { duration: 480, easing: "cubic-bezier(.2,.8,.2,1)" }); } up(); toast(L("定时简报打开了", "Scheduled briefs are on", "定時ブリーフをオンにしました"), () => { Object.assign(b(), { on: 0, st: "", past: 1 }); draw(); }); };
  A.b4try = () => { Object.assign(b(), { on: 1, past: 0, st: "wait", try: 1 }); b().r[0].on = 0; run4("first"); };
  /* 点开、收起只动这一处，不重画整页 */
  A.b4fo = v => { b().fo = b().fo === v ? "" : v; $$(".b4f").forEach(x => x.classList.toggle("on", x.dataset.b4o === b().fo)); $$(".b4c").forEach(x => x.setAttribute("aria-expanded", (x.dataset.v || "n") === b().fo)); };
  A.b4set = v => { const [k, p, x] = v.split("|"), r = r4(k), was = r[p]; r[p] = p === "t" ? x : +x; S.pop = null; show(`#b4${p}_${k}`); if (b().on && k !== "n" && was !== r[p]) toast(L("改好了，下一期起用", "Changed, from the next one on", "変更しました。次回から反映します"), () => { r[p] = was; draw(); }); };
  A.b4tog = k => { const r = r4(k), mid = b().wr; r.on = r.on ? 0 : 1; if (!r.on && mid) { halt(); b().wr = null; } show(b().fo === k ? ".b4f.on .sw" : `.b4c[data-v="${k}"]`); toast(r.on ? L("打开了", "Turned on", "オンにしました") : mid ? L("停用了，正在写的这一期不保存", "Turned off. The one being written is not kept", "停止しました。作成中の回は保存しません") : L("停用了，写过的都还在", "Turned off. Earlier ones stay", "停止しました。これまでの回は残ります"), () => { r.on = r.on ? 0 : 1; draw(); }); };
  A.b4add = () => {
    if (b().nw) { A.b4fo("n"); $(".b4c.add")?.focus({ preventScroll: true }); return setTimeout(() => { if (F().b4 && b().fo !== "n") { b().nw = null; $('.b4f[data-b4o="n"]')?.remove(); } }, calm() ? 0 : 300); }
    const has = k => b().r.some(r => nameOf(r) === nameOf(k)); b().nw = { ...[RW(), RM(), RD()].find(x => !has(x)) || RW(), k: "n", on: 0 }; b().fo = ""; draw(); requestAnimationFrame(() => { A.b4fo("n"); $("#b4w_n")?.focus({ preventScroll: true }); });
  };
  A.b4new = () => { const k = ["d", "w", "m"].find(x => !b().r.some(r => r.k === x)), r = { ...b().nw, k, on: 1 }; b().r.push(r); b().nw = null; b().fo = ""; show(`.b4c[data-v="${k}"]`); toast(L(`${nameOf(r)}打开了，第一期在${nextOf(r)}`, `${nameOf(r)} is on. First one ${nextOf(r)}`, `${nameOf(r)}をオンにしました。最初の回は${nextOf(r)}`), () => { b().r = b().r.filter(x => x !== r); draw(); }); };
  A.b4del = k => { const l = b().r, i = l.findIndex(x => x.k === k), said = L("删掉了，写过的都还在", "Deleted. Earlier ones stay", "削除しました。これまでの回は残ります"); if (l.length === 1) { const was = b().st; Object.assign(b(), { on: 0, st: "", fo: "" }); show(".b4go .bt"); return toast(said, () => { Object.assign(b(), { on: 1, st: was }); draw(); }); } const r = l.splice(i, 1)[0]; b().fo = ""; show(".b4c"); toast(said, () => { b().r.splice(i, 0, r); draw(); }); };
  A.b4iss = v => { b().cur = v; if (cur() !== "briefs") open("briefs"); show(HEADING); up(6); toTop(); };
  A.b4model = () => { toast(L("选好模型了，接着写", "Model chosen, writing now", "モデルを選びました。作成します")); A.b4again(); };
  A.b4see = () => { b().st = "make"; A.b4iss("i18"); };
  A.b4fix = () => { b().st = "make"; show(HEADING); toast(L("登录好了。下一期会补讲，这里先给你看补讲的样子", "Signed in. The next one catches up. This is how it will look", "再ログインしました。次回に補います。これは補足の見本です")); };
  /* 改一句：回车写完，Esc 不改 */
  document.addEventListener("focusin", e => { if (e.target.dataset?.b4e) e.target.dataset.was = e.target.textContent; });
  document.addEventListener("input", e => { const k = e.target.dataset?.b4e; if (!k) return; (b().ed ||= {})[k] = e.target.textContent; e.target.parentElement.dataset.ed = EDITED(); });
  document.addEventListener("keydown", e => {
    const t = e.target, k = t.dataset?.b4e; if (!k || e.isComposing) return;
    if (e.key === "Enter") { e.preventDefault(); t.blur(); }
    if (e.key === "Escape") { e.stopImmediatePropagation(); if (t.textContent !== t.dataset.was) { t.textContent = t.dataset.was; delete b().ed?.[k]; delete t.parentElement.dataset.ed; } t.blur(); }
  }, true);
  document.addEventListener("keydown", e => { if (e.key !== "Escape" || cur() !== "briefs" || !F().b4?.fo || S.pop || S.conv || S.dlg) return; e.stopImmediatePropagation(); const k = b().fo; if (k === "n") return A.b4add(); A.b4fo(k); $(`.b4c[data-v="${k}"]`)?.focus(); }, true);

  /* ---- 「自动」页：和产品现在的样子一致，一张表，点开一行就在原处看 ---- */
  const AR = () => [
    [L("今天", "Today", "今日"), [["w", "17:00", L("写周报", "Write the weekly brief", "週報を書く"), "", "clip", L("简报", "Work Brief", "Work Brief")], ["bk", "23:00", L("备份报名表", "Back up signups", "申込表のバックアップ"), L("昨天 已完成", "Yesterday, completed", "昨日 完了"), "spark", L("工作流", "Workflow", "ワークフロー")]]],
    [L("更晚", "Later", "それ以降"), [["d", L("周一 08:30", "Mon 08:30", "月曜 08:30"), L("写日报", "Write the daily brief", "日報を書く"), L("08:32 已完成", "08:32, completed", "08:32 完了"), "clip", L("简报", "Work Brief", "Work Brief")]]]
  ];
  const ASAY = k => k === "bk" ? L("每天 23:00，运行「导出报名表」。", "Every day at 23:00, runs “Export signups”.", "毎日 23:00 に「申込表の書き出し」を実行。") : k === "w" ? L("每周五 17:00，把新变化写成一页。", "Every Friday at 17:00, sums up what's new in one page.", "毎週金曜 17:00 に、新しい変化を 1 ページにまとめる。") : L("每个工作日 08:30，把新变化写成三句话。", "Every weekday at 08:30, sums up what's new in three sentences.", "平日 08:30 に、新しい変化を 3 文にまとめる。");
  REG.autos = { meta: () => ({ t: L("自动", "Schedule", "Schedule"), i: "clock", wide: 874, plain: 1 }), render: () => `<div class="sc b4"><div class="lh"><h1 class="pg">${L("自动", "Schedule", "Schedule")}<span class="num">3</span></h1><span class="sp"></span>${bt(L("暂停至早上 08:00", "Pause until 08:00", "朝 08:00 まで一時停止"), "toast", L("都停到明早 08:00", "All paused until 08:00", "すべて 08:00 まで停止"), "q hidn")}${bt(I("plus") + L("新建定时任务", "New scheduled task", "スケジュール実行を追加"), "set", "b4n=!", "p")}</div>
    ${F().b4n ? `<div class="b4nw"><textarea class="tx soft" rows="1" aria-label="${L("什么时候、做什么", "When and what", "いつ・何をするか")}" placeholder="${L("例如：放映前一晚看天气，下雨就告诉我", "For example: check the weather the night before and tell me if it rains", "例：上映前夜に天気を確認し、雨なら知らせて")}"></textarea></div>` : ""}
    ${AR().map(([g, l]) => `${H2(g)}<div class="b4is">${l.map(([k, w, n, last, i, by]) => { const on = F().b4ao === k, off = F()["b4x" + k]; return `<button class="b4i au ${off ? "low" : ""}" data-a="set" data-v="b4ao=${on ? "" : k}" aria-expanded="${on}"><span class="b4id num">${off ? L("已停用", "Off", "停止中") : w}</span><span class="nm b4an">${n}</span><span class="low sm hidn">${last}</span><span class="b4wh low sm hidn">${I(i)}${by}</span></button>${on ? `<div class="b4ao"><p class="low">${ASAY(k)}</p><div class="fx wrap">${k === "bk" ? bt(L("打开工作流", "Open the workflow", "ワークフローを開く"), "open", "flow", "s") : bt(L("在简报里改", "Change it in Work Brief", "Work Brief で変更"), "b4goto", k, "s")}${off ? `<span class="low sm">${k === "bk" ? L("在工作流里能再打开", "Turn it on again in the workflow", "ワークフローで再開できます") : L("在简报里能再打开", "Turn it on again in Work Brief", "Work Brief で再開できます")}</span>` : bt(L("停用", "Turn off", "停止"), "b4xo", k, "s q")}</div></div>` : ""}`; }).join("")}</div>`).join("")}</div>` };
  A.b4xo = k => { F()["b4x" + k] = 1; show(".b4i.au[aria-expanded=true]"); toast(L("停用了", "Turned off", "停止しました"), () => { F()["b4x" + k] = 0; draw(); }); };
  A.b4goto = k => { Object.assign(b(), { on: 1, st: "ok", past: 1, cur: "i18", fo: k, r: [RD(), RW()].map(r => ({ ...r, on: F()["b4x" + r.k] ? 0 : 1 })) }); open("briefs"); show(`.b4c[data-v="${k}"]`); };

  /* ---- 目录：一种占一行，点开是最新一期；一天一期不会把目录撑满 ---- */
  LIST.briefs = () => { const at = cur() === "briefs" && b().on ? ISS()[b().cur]?.k : -1; return { t: L("简报", "Work Brief", "Work Brief"), g: [["", [...(b().on && !me4() ? b().r.filter(r => r.w < 4).map(r => ({ a: "b4iss", v: r.w > 1 ? "w11" : newest(), n: nameOf(r), r: `<span class="low">${r.w > 1 ? d4(11) : L("今天", "Today", "今日")}</span>`, cur: at === (r.w > 1 ? 1 : 0) })) : [{ v: "briefs", n: L("定时简报", "Scheduled briefs", "定時ブリーフ") }]), ...(me4() ? [] : [{ n: L("主简报", "Main brief", "メインのブリーフ") }])]]] }; };

  /* ---- 首页：只露最新一期，一行 ---- */
  { const h0 = REG.home.render; REG.home.render = id => { const h = h0(id); return F().b4h ? h.replace(/(<p class="h3l">[\s\S]*?<\/p>)/, `$1<button class="b4hm" data-a="b4iss" data-v="i18"><span class="low num">${DAILY()} 08:32</span><span class="nm el">${ISS().i18.p[0][0].replace(/<[^>]+>/g, "")}</span>${I("chev")}</button>`) : h; }; }

  /* ---- 屏 ---- */
  { const t0 = A.topic; A.topic = i => { halt(); Object.assign(F(), { b4: null, b4h: 0, b4n: false, b4ao: "", b4tell: 0, b4xd: 0, b4xw: 0, b4xbk: 0 }); t0(i); }; }
  const go4 = (o = {}, p = {}) => () => { F().b4 = { on: 1, st: "ok", cur: "i18", r: [RD()], past: 1, no: [], ed: {}, fo: "", ...o }; one("briefs", p); }, both = () => [RD(), RW()];
  batch("117-4", () => ({ n: L("定时简报", "Scheduled briefs", "定時ブリーフ"), s: [
    ["b4-off", L("第一次打开", "Before it is on", "はじめて開く"), L("一句话定节奏，会读什么写在同一屏；带下划线的能换。点「先写一期看看」会自己往下走", "One sentence sets it, and what it reads is on the same screen. Underlined words change. Try “Write one first”", "1 文で設定。読むものも同じ画面に。下線の語は変えられます。「先に 1 回書いてみる」で先へ進みます"), go4({ on: 0, st: "" })],
    ["b4-wait", L("刚打开", "Just turned on", "オンにした直後"), L("说清第一期什么时候好，也能现在先写", "Says when the first one comes, or write one now", "最初の回の時刻を示し、今すぐ書くこともできる"), go4({ st: "wait", past: 0 })],
    ["b4-now", L("最新一期", "The latest one", "最新の回"), L("打开就能读。句子能直接改，数字是依据，往期在下面", "Read it at once. Edit a sentence in place. Numbers open the sources", "開けばすぐ読める。文はその場で直せ、数字が出典"), go4()],
    ["b4-edit", L("改节奏", "Change it", "設定を変える"), L("点上面那一行，就在原处改；改了就存，能撤销", "Press the line above and change it in place. Saved at once, with undo", "上の行を押してその場で変更。すぐ保存され、元に戻せる"), go4({ fo: "d" })],
    ["b4-add", L("再加一条", "Add another", "もう一つ追加"), L("先看好，点「打开」才算有", "Look it over first. It exists only once you turn it on", "内容を見てから。オンにして初めて有効"), go4({ nw: { ...RW(), k: "n", on: 0 }, fo: "n" })],
    ["b4-two", L("日报加周报", "Daily and weekly", "日報と週報"), L("各有时间和长短，各自接上一期", "Each has its own time and length and follows its own last one", "時刻と長さは別々で、それぞれの前回から続く"), go4({ r: both() })],
    ["b4-week", L("一页的周报", "A one-page weekly", "1 ページの週報"), L("点往期里的一行，正文换成那一期；往期那几行不动", "Press an earlier line and the page shows that one. The list stays put", "これまでの行を押すと、その回を表示。一覧は動かない"), go4({ r: both(), cur: "w11" })],
    ["b4-write", L("正在写", "Being written", "作成中"), L("上面多一行，正在读的不动；读到哪是平台看到的，能停", "One line on top while your page stays. What it reads comes from the platform, and you can stop it", "上に 1 行だけ。読んでいる回はそのまま。進み具合は実際の記録から表示"), go4({ no18: 1, cur: "i17", wr: { kind: "auto", n: 4 } })],
    ["b4-ready", L("写好了", "Ready", "できました"), L("正在读的那一期不被顶掉，点「现在看」才换", "What you are reading stays until you press Read it", "読んでいる回はそのまま。「読む」を押すと切り替わる"), go4({ no18: 1, cur: "i17", rdy: 1 })],
    ["b4-again", L("同一天再写", "Another one today", "同じ日にもう一度"), L("新的一期写明时间，早上那期进往期", "It carries its time, and this morning's moves to Earlier", "時刻が付き、朝の回は「これまで」に移る"), go4({ man: 1, cur: "m18" })],
    ["b4-gap", L("有来源读不到", "A source is missing", "読めない資料がある"), L("只空那一段，整期照样有", "Only that part is empty. The rest is there", "その部分だけ空け、ほかは通常どおり"), go4({ st: "gap" })],
    ["b4-make", L("下一期补讲", "Catching up", "次回に補う"), L("上次没读到的，从那时起补上", "Picks up from when that source was last read", "前回読めなかった分を、その時点から補う"), go4({ st: "make" })],
    ["b4-quiet", L("没有变化", "Nothing changed", "変化なし"), L("一句话，不凑", "One line, nothing padded", "1 文だけ。水増ししない"), go4({ cur: "i16" })],
    ["b4-miss", L("电脑没开", "The computer was off", "電源オフ"), L("错过的占一行、不补写；这一期把中间的都讲到", "Missed ones keep a line and are not made up. This one covers the gap", "未実行は 1 行残し、後から書かない。今回が間をまとめて伝える"), go4({ st: "miss" })],
    ["b4-fail", L("没写成", "Not written", "作成できず"), L("说清原因，当场能再写；上一期还在下面", "Says why and can be retried here. Earlier ones stay below", "理由を示し、その場で再実行。これまでの回は下に残る"), go4({ st: "fail" })],
    ["b4-model", L("还没选模型", "No model yet", "モデル未選択"), L("选好就接着写这一期", "Choose one and it carries on", "選ぶとこの回の作成に進む"), go4({ st: "nomodel" })],
    ["b4-raw", L("无依据", "No sources", "出典なし"), L("写了却没按要求交，原文整段留着", "Written but not handed in as asked. The text is kept whole", "指定の形で提出されなくても、原文を残す"), go4({ st: "raw" })],
    ["b4-perm", L("收回一样", "One permission withdrawn", "許可を 1 つ取り消し"), L("收回的不读，写明没读，不算出错", "It is not read, says so, and is no error", "読まずにその旨を示す。エラーではない"), go4({ st: "off", no: ["code"], fo: "" })],
    ["b4-me", L("个人空间的简报", "In your personal space", "個人スペースのブリーフ"), L("只看你勾的项目的概况；数字打开那个项目", "Only overviews of the projects you ticked. Numbers open the project", "選んだプロジェクトの概要だけ。数字でそのプロジェクトを開く"), go4({}, { m: "p:me" })],
    ["b4-meoff", L("个人空间第一次", "Personal, before it is on", "個人スペースではじめて"), L("写明会看哪几个项目、只看概况", "Says which projects, and only their overviews", "見るプロジェクトと、概要だけであることを示す"), go4({ on: 0, st: "" }, { m: "p:me" })],
    ["b4-dir", L("目录里", "In the directory", "目録での表示"), L("一种占一行，一天一期不会把目录撑满", "One line per kind, so daily ones never flood it", "種類ごとに 1 行。毎日増えても目録はあふれない"), () => { go4({ r: both() })(); S.dirOn = true; if (kind() === "phone") S.p[0].peek = true; draw(); }],
    ["b4-home", L("首页只露一行", "One line on Home", "ホームには 1 行"), L("项目简报下面多一行最新一期，点了就读", "The latest one sits under the project brief", "プロジェクト概要の下に最新の回が 1 行"), () => { go4()(); TOPICS().find(t => t.id === "hm").run(); F().b4h = 1; draw(); }],
    ["b4-auto", L("在「自动」里", "In Schedule", "Schedule での表示"), L("和别的自动任务排在一起，点开能停用，要改去简报；新建时的例子也换了", "Listed with everything else that runs by itself. Turn it off here, change it in Work Brief", "ほかの自動実行と並ぶ。ここで停止、変更は Work Brief で"), () => { F().b4 = { on: 1, st: "ok", cur: "i18", r: both(), past: 1, no: [], ed: {} }; F().b4ao = "d"; F().b4n = true; one("autos"); }],
    ["b4-tell", L("通知", "Notifications", "通知"), L("「写好了」默认不提醒；「没写成」进通知列表，不弹横幅", "“Ready” is off by default. “Not written” goes to the list without a banner", "「できました」は初期オフ。「作成できず」は一覧に入り、バナーは出ない"), () => { F().b4tell = 1; one("set:notify"); setTimeout(() => $('[data-ch="c21"]')?.scrollIntoView({ block: "center" }), 30); }]
  ] }));
}
