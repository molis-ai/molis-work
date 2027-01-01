/* 120-4 等的东西到了，助理接着办：在等、来了几样都不是、没法判断、收不到、到了、到期、断了接着做，和「自动」里的一组。
   为什么这样画写在 README「120-4 怎么做」。原型里的现在是 14:32，人名、报价和邮件全是样例。
   w()：s 现在停在哪；open 哪一件展开着；two 同时等两件；said 等着时说过别的；not 点过「不等了」 */
{
  const w = () => F().w4 || null, KEY = "doc:budget", W = () => w()?.s || "", later = (ms, f) => { const me = w(); setTimeout(() => { if (w() === me) f(); }, still() ? 0 : ms); };
  const WHAT = () => L("小王的报价", "Wang's quote", "王さんの見積もり"), B = (t, v, c = "s", x = "") => bt(t, "w4", v, c, x);
  const sim = (t, v) => B(t, v, "s q", "data-demo");

  /* ==== 预算表：改前、改后 ==== */
  const done = () => ["here", "sent"].includes(W());
  REG[KEY] = { meta: () => ({ t: L("放映会预算", "Screening budget", "上映会の予算"), i: "table", list: "tables" }), render: id => { const r = (a, b, c = "") => `<tr class="${c}"><td>${a}</td><td class="num">${b}</td></tr>`, q = done(); return `${hd(id)}<div class="sc"><article class="doc"><h1>${meta(id).t}</h1><table class="w4t"><tbody>
    ${r(L("场地", "Venue", "会場"), "5,000")}${r(L("片源授权", "Film licence", "上映権"), "2,550")}${q || W() === "cut" ? r(L("投影机，租一晚", "Projector, one night", "プロジェクター、1 晩"), "1,200", "add") : ""}${q ? r(L("银幕 6 米", "6 m screen", "スクリーン 6 m"), w().both ? `<span class="low">680 · ${L("先不定", "on hold", "保留")}</span>` : "680", "add") : (W() === "cut" ? "" : r(L("投影机", "Projector", "プロジェクター"), `<span class="low">${L("等报价", "awaiting quote", "見積もり待ち")}</span>`)) + r(L("银幕", "Screen", "スクリーン"), `<span class="low">${L("等报价", "awaiting quote", "見積もり待ち")}</span>`)}
    ${r(`<b>${L("合计", "Total", "合計")}</b>`, `<b>${q ? (w().both ? "8,750" : "9,430") : W() === "cut" ? "8,750" : "7,550"}</b>`)}</tbody></table></article></div>`; } };
  REG["mail:quote"] = { meta: () => ({ t: L("小王的报价", "Wang's quote", "王さんの見積もり"), i: "mail", place: "side" }), render: id => `${hd(id)}<div class="sc"><p class="low sm">${L("小王 · 今天 15:06", "Wang · today 15:06", "王さん · 今日 15:06")}</p><div class="doc" style="font-size:15px"><p>${L("投影机租一晚 1,200，银幕 6 米 680，都含送到。周五中午前定，我给你留着。", "Projector for one night 1,200, a 6 m screen 680, delivery included. I'll hold both if you confirm by Friday noon.", "プロジェクター 1 晩 1,200、6 m スクリーン 680、どちらも配送込みです。金曜正午までに決めていただければ確保します。")}</p><p>${L("见附件：报价单.pdf", "Attached: quote.pdf", "添付：見積書.pdf")}</p></div></div>` };

  /* ==== 在等的那一行：一件一行，停在对话末尾；点开在原处看它看过什么 ==== */
  const SEEN = () => [
    { k: "a", i: "mail", n: L("小王：周六几点到？", "Wang: what time on Saturday?", "王さん：土曜は何時に着けばいい？"), at: "14:41", maybe: 0 },
    { k: "b", i: "mail", n: L("露台供电通知", "Terrace power notice", "テラスの電源について"), at: "14:43", maybe: 0 },
    { k: "c", i: "doc", n: L("设备清单（扫描件）", "Equipment list (scan)", "機材リスト（スキャン）"), at: "15:10", maybe: 1 }
  ];
  const row = y => `<div class="w4r">${I(y.i)}<button class="w4n el" data-a="toast" data-v="${esc(L("打开原件", "Opens the original", "元の資料を開く"))}">${y.n}</button>${y.maybe ? `<span class="low sm nw">${L("看不清，说不准", "Hard to read, not sure", "読み取れず判断できません")}</span>` : ""}<span class="low sm num">${y.at}</span>${B(L("就是这个", "This is it", "これです"), "this:" + y.k, "s q")}</div>`;
  const LINE = (id, t, { sub = "", go = "", warn = 0, list = null } = {}) => {
    const on = w().open === id;
    return `<div class="w4 ${warn ? "warn" : ""}"><div class="w4h">${I("clock")}<div class="w4x"><span class="w4s">${t}</span>${sub ? (list ? `<button class="w4m low sm" data-a="w4" data-v="open:${id}" aria-expanded="${on}">${sub}${I("down")}</button>` : `<span class="low sm">${sub}</span>`) : ""}</div><div class="w4b">${go}</div></div>${list ? `<div class="b4f ${on ? "on" : ""}"><div><div class="w4l">${list.map(row).join("")}</div></div></div>` : ""}</div>`;
  };
  const acts = (id = "q") => B(L("现在就办", "Go on now", "今すぐ進める"), "now:" + id) + B(L("不等了", "Stop waiting", "待つのをやめる"), "drop:" + id, "s q");
  const WAITS = () => {
    const s = W(), n = SEEN().slice(0, 2), out = [];
    if (w().not) return "";
    if (s === "wait") out.push(LINE("q", L("在等小王的报价", "Waiting for Wang's quote", "王さんの見積もりを待っています"), { sub: L("14:32 起", "since 14:32", "14:32 から"), go: acts() }));
    if (s === "no") out.push(LINE("q", L("在等小王的报价", "Waiting for Wang's quote", "王さんの見積もりを待っています"), { sub: L("看过 3 样，都不像", "3 things looked at, none fits", "3 件を確認、該当なし"), list: SEEN(), go: acts() }));
    if (s === "cant") out.push(LINE("q", L("来了 2 样，暂时没法判断是不是报价", "2 things came in. Can't tell yet whether one is the quote", "2 件届きましたが、見積もりかどうか今は判断できません"), { warn: 1, sub: L("没有可用的模型", "No model is set up", "使えるモデルがありません"), list: n, go: B(L("设置模型", "Set up a model", "モデルを設定"), "model") + B(L("不等了", "Stop waiting", "待つのをやめる"), "drop:q", "s q") }));
    if (s === "lost") out.push(LINE("q", L("收不到 Gmail 的新邮件", "No new mail is coming in from Gmail", "Gmail の新着を受け取れません"), { warn: 1, sub: L("14:50 起要重新登录。连上后从断开的地方补看", "Signed out since 14:50. Once back, it catches up from there", "14:50 から再ログインが必要。接続後、途切れた所から確認します"), go: B(L("重新登录", "Sign in again", "再ログイン"), "relink") + B(L("不等了", "Stop waiting", "待つのをやめる"), "drop:q", "s q") }));
    if (s === "due") out.push(LINE("q", L("等到了周五 18:00，小王的报价没来", "Friday 18:00 came, and Wang's quote didn't", "金曜 18:00 になりましたが、見積もりは届いていません"), { warn: 1, sub: L("预算表没动", "The budget is untouched", "予算表は変更していません"), go: B(L("接着等", "Keep waiting", "待ち続ける"), "again") + B(L("不等了", "Stop waiting", "待つのをやめる"), "drop:q", "s q") }));
    if (w().two && ["wait", "no"].includes(s)) out.push(LINE("p", L("在等报名页的检查通过", "Waiting for the signup page's checks to pass", "申込ページのチェック通過を待っています"), { sub: L("GitHub · 还在跑，14:40 起", "GitHub · still running, since 14:40", "GitHub · 実行中、14:40 から"), go: acts("p") }));
    return out.length ? `<div class="w4s2" role="group" aria-label="${L("在等的", "Waiting for", "待っているもの")}">${out.join("")}</div>` : "";
  };

  /* ==== 对话 ==== */
  const notice = (i, t, v) => `<button class="stop w4stop" data-a="${v ? "beside" : "toast"}" data-v="${v || ""}">${I(i)}${t}</button>`;
  const MAIL = () => `<div class="card w4card"><div class="q">${L("把这封回信发给小王？", "Send this reply to Wang?", "この返信を王さんに送りますか？")}</div><p class="low" style="margin-top:6px;line-height:1.75">${L("投影机和 6 米银幕都要，按你报的 1,880。周六 16:00 送到露台，麻烦留着，谢谢。", "We'll take the projector and the 6 m screen at your 1,880. Please hold them and deliver to the terrace on Saturday at 16:00. Thanks.", "プロジェクターと 6 m スクリーンを、お見積もりの 1,880 でお願いします。土曜 16:00 にテラスへ届けてください。確保をお願いします。")}</p><div class="fx wrap" style="margin-top:14px">${B(L("发送", "Send", "送信"), "send", "p")}${B(L("改一改", "Edit", "編集"), "edit")}${B(L("先不发", "Not yet", "まだ送らない"), "hold", "q")}</div></div>`;
  const THREAD = () => {
    const s = W(), me = t => `<div class="me">${t}</div>`; let o = me(L("小王的报价到了，就更新预算表，再写封回信给我看。", "When Wang's quote arrives, update the budget and draft a reply for me.", "王さんの見積もりが届いたら、予算表を更新して、返信の下書きを見せて。"));
    o += says(0, L("预算表先核对过了，还缺投影机和银幕两项。剩下的等小王的报价，到了我接着办。", "I've checked the budget. Only the projector and the screen are missing. I'll go on once Wang's quote is here.", "予算表を確認しました。足りないのはプロジェクターとスクリーンの 2 項目です。見積もりが届いたら続けます。"));
    if (w().two) o += me(L("报名页的检查过了，就帮我写发布说明。", "Once the signup page's checks pass, write the release note.", "申込ページのチェックが通ったら、リリースノートを書いて。")) + says(0, L("好，还在跑。过了我就写。", "All right. They're still running. I'll write it once they pass.", "わかりました。まだ実行中です。通ったら書きます。"));
    if (w().said || ["unread", "cut"].includes(s)) o += me(L("场地几点能进？", "When can we get into the venue?", "会場には何時から入れる？")) + says(0, L("周六 16:00。通知里写明要走东门。", "Saturday at 16:00, by the east gate according to the notice.", "土曜 16:00 です。お知らせでは東門からとあります。"));
    if (s === "now") o += `<div class="rc">${L("你让它现在就办", "You told it to go on now", "今すぐ進めるよう指示しました")}</div>` + says(0, L("报价还没到，先按上次租的价格填了，两项都标了「估」。回信改成催一下，写好了给你看。", "The quote isn't here yet, so I used last time's prices and marked both as estimates. The reply now asks Wang for the quote.", "見積もりはまだなので、前回の価格を仮に入れ、2 項目に「概算」と記しました。返信は催促の内容にしました。"));
    if (w().not) o += `<div class="rc">${L("不等小王的报价了", "No longer waiting for Wang's quote", "王さんの見積もりを待つのをやめました")}</div>` + says(0, L("好。预算表停在现在这样，投影机和银幕空着。", "All right. The budget stays as it is, with the projector and the screen left open.", "わかりました。予算表はこのままで、プロジェクターとスクリーンは空欄です。"));
    if (s === "unread") o += me(L("银幕先别定，我再问问老陈。", "Hold off on the screen. I'm asking Chen too.", "スクリーンはまだ決めないで。陳さんにも聞いてみる。")) + `<div class="low sm w4un">${L("你停下了回复，这句它还没读到", "You stopped the reply, so it hasn't read this", "返信を停止したため、まだ読まれていません")}</div>` + notice("mail", L("小王的报价到了，15:06", "Wang's quote arrived, 15:06", "王さんの見積もりが届きました 15:06"), "mail:quote") + says(0, L("你有一句话我还没读到，可能改了主意，所以先停在这里。", "There's something you said that I haven't read. It may change things, so I've stopped here.", "まだ読んでいないメッセージがあります。内容が変わるかもしれないので、ここで止めています。"), `<div class="fx wrap" style="margin-top:10px">${B(L("连同那句一起办", "Go on with that in mind", "その内容も踏まえて進める"), "both", "s p")}${B(L("先不办", "Not now", "今はやめる"), "drop:q", "s")}</div>`);
    if (["here", "sent"].includes(s)) {
      o += notice("mail", w().pick ? L("你选的就是这个：设备清单（扫描件）", "You picked this one: Equipment list (scan)", "選択：機材リスト（スキャン）") : L("小王的报价到了，15:06", "Wang's quote arrived, 15:06", "王さんの見積もりが届きました 15:06"), "mail:quote") +
        says(0, w().both ? L("投影机 1,200 填进去了。银幕按你说的先空着，报价记在旁边。回信只定投影机。", "The projector is in at 1,200. The screen stays open as you said, with the quote noted beside it. The reply confirms only the projector.", "プロジェクター 1,200 を入れました。スクリーンは指示どおり空けて、見積もりを横に記しました。返信ではプロジェクターだけ確定します。") : L("投影机 1,200、银幕 680，填进预算表了，合计 9,430。回信写好了，你看一下。", "Projector 1,200 and screen 680 are in the budget, 9,430 in all. The reply is ready for you to check.", "プロジェクター 1,200、スクリーン 680 を予算表に入れました。合計 9,430 です。返信の下書きをご確認ください。"),
          `<div class="bd"><button class="cl" data-a="beside" data-v="${KEY}">${I("table")}<span class="el">${L("看预算表改了什么", "See what changed in the budget", "予算表の変更を見る")}</span><span class="x num">+2${I("chev")}</span></button></div>${s === "here" ? MAIL() : `<div class="rc">${L("回信发出去了，15:09", "Reply sent, 15:09", "返信を送信しました 15:09")}</div>`}`);
    }
    if (s === "cut") o += notice("mail", L("小王的报价到了，15:06", "Wang's quote arrived, 15:06", "王さんの見積もりが届きました 15:06"), "mail:quote") + `<div class="an">${who(0)}<span class="b">${WHOS()[0][0]}</span><div class="ans"><div class="tp ok">${st("ok")}<span>${L("读了报价", "Read the quote", "見積もりを確認")}</span></div><div class="tp ok">${st("ok")}<span>${L("投影机写进预算表", "Put the projector in the budget", "プロジェクターを予算表に記入")}</span></div><div class="tp">${I("clock")}<span>${L("银幕：写到一半，不知道写进去没有", "Screen: cut off midway, may or may not be saved", "スクリーン：途中で中断、保存されたか不明")}</span></div></div></div>
      <div class="w4 warn"><div class="w4h">${I("clock")}<div class="w4x"><span class="w4s">${L("办到一半，电脑睡着了", "The computer went to sleep midway", "途中でパソコンがスリープしました")}</span><span class="low sm">${L("接着做会先核对银幕那一行，不重写", "It checks the screen line first and won't write it twice", "続ける前にスクリーンの行を確認し、二重には書きません")}</span></div><div class="w4b">${B(L("继续执行", "Continue", "続行"), "resume", "s p")}</div></div></div>`;
    const more = s === "wait" ? `<div class="fx wrap w4demo">${w().said ? "" : sim(L("模拟：说别的", "Simulate: talk about something else", "模擬：別の話をする"), "say")}${sim(L("模拟：来了不相干的", "Simulate: something else arrives", "模擬：関係ないものが届く"), "no")}${sim(L("模拟：报价到了", "Simulate: the quote arrives", "模擬：見積もりが届く"), "here")}</div>` : s === "no" ? `<div class="fx wrap w4demo">${sim(L("模拟：报价到了", "Simulate: the quote arrives", "模擬：見積もりが届く"), "here")}</div>` : "";
    return o + WAITS() + more;
  };

  /* ==== 任务板：在等的那件前面一个小钟，后面写等什么；点它到对话里那一行 ==== */
  Object.defineProperty(TB, KEY, { configurable: true, enumerable: true, get: () => !W() || W() === "auto" ? undefined : () => {
    const s = W(), ok = ["here", "sent", "now"].includes(s), stuck = ["cant", "lost", "due", "unread", "cut"].includes(s), not = w().not, tail = { cant: L("没法判断", "can't tell", "判断できず"), lost: L("收不到", "not receiving", "受信できず"), due: L("到期了", "time's up", "期限切れ"), unread: L("等你", "you", "確認待ち"), cut: L("断了", "cut off", "中断") }[s] || L("等报价", "awaiting quote", "見積もり待ち");
    return { items: [
      T("w1", "ok", 0, L("核对预算表还缺什么", "Check what the budget lacks", "予算表の不足を確認"), { q: L("看看预算表还缺哪几项。", "See what the budget still lacks.", "予算表の足りない項目を確認。"), a: L("缺投影机和银幕。", "The projector and the screen.", "プロジェクターとスクリーンです。") }),
      T("w2", ok ? "ok" : not ? "hold" : stuck ? "you" : "aw", 0, L("更新预算表", "Update the budget", "予算表を更新"), { w4: 1, tail: ok || not ? "" : tail, a: L("填了两项。", "Two lines filled in.", "2 項目を記入しました。") }),
      T("w3", s === "sent" ? "ok" : s === "here" ? "you" : s === "now" ? "run" : "", 0, L("写回信给你看", "Draft a reply for you", "返信の下書き"), { w4: s === "here" ? 1 : 0 }),
      ...(w().two && ["wait", "no"].includes(s) ? [T("w5", "aw", 0, L("写发布说明", "Write the release note", "リリースノートを書く"), { w4: 1, tail: L("等检查通过", "awaiting checks", "チェック待ち") })] : [])
    ] };
  } });
  { const t0 = A.tb; A.tb = v => { const [k, id] = v.split("|"), x = w() && k === KEY && tbFind(k, id)?.x; if (!x?.w4 || x.s === "ok") return t0(v); const e = $(".w4,.w4card"), c = id === "w5" ? $$(".w4").at(-1) : id === "w3" ? $(".w4card") : e; if (!c) return t0(v); c.scrollIntoView({ block: "center", behavior: still() ? "auto" : "smooth" }); c.animate([{ boxShadow: "0 0 0 2px var(--dot)" }, { boxShadow: "0 0 0 2px transparent" }], 1300); }; }
  { const c0 = REG.chat.render; REG.chat.render = id => { if (!W() || W() === "auto" || S.last !== KEY) return c0(id); const free = CX.place === "conv" ? !S.tbw : !isUp("board"); return SUB(KEY, `${hd(id)}<div class="sc"><div class="th">${THREAD()}${msgs(KEY)}${free && tbOf(KEY) ? NOW(KEY) : ""}</div></div>`); }; }

  /* ==== 「自动」里的一组 ==== */
  { const a0 = REG.autos.render; REG.autos.render = id => {
    const h = a0(id); if (W() !== "auto") return h; const on = w().open;
    const r = (k, t, sub, from, i, say) => `<button class="b4i au" data-a="w4" data-v="open:${k}" aria-expanded="${on === k}"><span class="b4id">${from}</span><span class="nm b4an">${t}</span><span class="low sm hidn">${sub}</span><span class="b4wh low sm hidn">${I(i)}${L("助理", "Assistant", "アシスタント")}</span></button>${on === k ? `<div class="b4ao"><p class="low">${say}</p><div class="fx wrap">${B(L("打开那段对话", "Open the conversation", "会話を開く"), "chat", "s")}${B(L("不等了", "Stop waiting", "待つのをやめる"), "autodrop:" + k, "s q")}</div></div>` : ""}`;
    const rows = [!w().gq && r("q", L("等小王的报价", "Wait for Wang's quote", "王さんの見積もりを待つ"), L("看过 3 样", "3 looked at", "3 件を確認"), L("14:32 起", "From 14:32", "14:32 から"), "mail", L("到了就更新预算表，再写封回信给你看。最后看到 15:10。", "Then it updates the budget and drafts a reply for you. Last looked at 15:10.", "届いたら予算表を更新し、返信の下書きを見せます。最終確認 15:10。")), !w().gp && r("p", L("等报名页的检查通过", "Wait for the signup page's checks", "申込ページのチェック通過を待つ"), L("还在跑", "Still running", "実行中"), L("14:40 起", "From 14:40", "14:40 から"), "branch", L("通过了就写发布说明。有失败的，先告诉你。", "Then it writes the release note. If one fails, you hear first.", "通過したらリリースノートを書きます。失敗があれば先に知らせます。"))].filter(Boolean);
    return h.replace('<span class="num">3</span>', `<span class="num">${3 + rows.length}</span>`).replace(/<\/div>\s*$/, `<div class="h2" role="heading" aria-level="2">${L("在等的事", "Waiting for", "待っていること")}</div><div class="b4is">${rows.join("") || `<p class="low sm">${L("没有在等的事", "Nothing is being waited for", "待っていることはありません")}</p>`}</div></div>`);
  }; }

  /* ==== 动作 ==== */
  const go = (s, o = {}) => { Object.assign(w(), { s, ...o }); draw(); const b = $("#cv .ct .sc") || $('.paper[data-id="chat"] .ct .sc'); if (b) b.scrollTop = b.scrollHeight; };
  A.w4 = v => {
    if (!w()) return; const [c, a = ""] = v.split(":"), s = w(), back = W();
    switch (c) {
      case "open": s.open = s.open === a ? "" : a; draw(); return $(`[data-a=w4][data-v="${v}"]`)?.focus({ preventScroll: true });
      case "say": return go(back, { said: 1 });
      case "no": return go("no", { open: "" });
      case "here": return go("here", { pick: 0 });
      case "this": return go("here", { pick: a === "c" ? 1 : 0 });
      case "now": if (a === "p") { go(back, { two: 0 }); return toast(L("不等检查了，先写发布说明", "Going on without the checks", "チェックを待たずに進めます")); } return go("now");
      case "drop": if (a === "p") { go(back, { two: 0 }); return toast(L("不等检查了", "No longer waiting for the checks", "チェックを待つのをやめました"), () => go(back, { two: 1 }), L("接着等", "Keep waiting", "待ち続ける")); } go("off", { not: 1 }); return toast(L("不等了", "Stopped waiting", "待つのをやめました"), () => go(back === "unread" ? "wait" : back, { not: 0 }), L("接着等", "Keep waiting", "待ち続ける"));
      case "model": go("wait"); return toast(L("模型设好了，补看那 2 样，都不是报价", "Model set up. Looked at the 2, neither is the quote", "モデルを設定し、2 件を確認。見積もりではありません"));
      case "relink": go("wait"); return toast(L("登录好了，断开后来的 3 封都看过", "Signed in. The 3 that came meanwhile were looked at", "ログインしました。その間の 3 通も確認済みです"));
      case "again": go("wait"); return toast(L("接着等，到你说停为止", "Waiting on, until you say stop", "待ち続けます。やめるまで続きます"));
      case "both": return go("here", { both: 1 });
      case "resume": return go("here");
      case "send": go("sent"); return;
      case "edit": return toast(L("就地改回信", "Edits the reply in place", "その場で返信を編集"));
      case "hold": return toast(L("先放着，随时能发", "Kept. Send it any time", "保存しました。いつでも送れます"));
      case "chat": return open4("no", { open: "" })();
      case "autodrop": s["g" + a] = 1; draw(); return toast(L("不等了", "Stopped waiting", "待つのをやめました"), () => { s["g" + a] = 0; draw(); }, L("接着等", "Keep waiting", "待ち続ける"));
    }
  };

  /* ==== 屏 ==== */
  { const t0 = A.topic; A.topic = i => { F().w4 = null; t0(i); }; }
  const open4 = (s, o = {}) => () => { tb0(); F().w4 = { s, open: "", two: 0, said: 0, not: 0, ...o }; S.msgs = {}; at([[["home", KEY], KEY]], { m: "p:river", conv: 1 }); S.last = KEY; lift("board"); all(); const b = $("#cv .ct .sc"); if (b) b.scrollTop = b.scrollHeight; };
  batch("120-4", () => ({ n: L("等的东西到了，助理接着办 · 样例", "It goes on once what it waits for is here · demo", "待っていたものが届いたら続ける · デモ"), s: [
    ["wt", L("在等", "Waiting", "待機中"), L("对话末尾一行：等什么、从几点起，旁边能现在就办或不等了。任务板上写「等报价」", "One line at the end: what for, since when, and two ways out. The board says what it awaits", "会話の末尾に 1 行。何をいつから待つか、進めるかやめるか"), open4("wait")],
    ["wt-talk", L("等着时说别的", "Talk meanwhile", "待つ間に別の話"), L("等待不受影响，那一行一直在最后", "The wait stands, and its line stays last", "待機はそのまま。行は常に最後に表示"), open4("wait", { said: 1 })],
    ["wt-two", L("同时等两件", "Two at once", "2 件を同時に"), L("一件一行，各等各的", "A line each", "1 件につき 1 行"), open4("wait", { two: 1 })],
    ["wt-no", L("来了，都不是", "None fits", "該当なし"), L("不打扰你，也不开新的一轮。点「看过 3 样」看清单", "Nothing interrupts you. Open “3 things looked at” for the list", "通知も新しい回もなし。「3 件を確認」で一覧"), open4("no", { open: "q" })],
    ["wt-cant", L("没法判断", "Can't tell", "判断できない"), L("说明原因，来的东西留着，好了再看", "Says why, keeps what came, looks once it can", "理由を示し、届いたものは残して後で確認"), open4("cant")],
    ["wt-lost", L("收不到消息", "Nothing coming in", "受信できない"), L("账号断了如实说，不当成没有新的", "A lost account is said, never passed off as nothing new", "切断を明示し、新着なしとは扱わない"), open4("lost")],
    ["wt-here", L("到了，接着办", "It's here", "届いて続行"), L("写明什么到了，点开是原件；要发出去的停在卡上", "Says what arrived and opens it. What goes out waits on a card", "何が届いたかを示し、送信は確認待ち"), open4("here")],
    ["wt-unread", L("有话它没读到", "Unread words", "未読の言葉"), L("先停下问你，再接着办", "Stops and asks before going on", "続ける前に確認"), open4("unread")],
    ["wt-due", L("到期了", "Time's up", "期限切れ"), L("你说过等到周五，到点就停，能接着等", "You said until Friday. It stops then, and can go on waiting", "金曜までの指定で停止。続けて待つことも可能"), open4("due")],
    ["wt-off", L("不等了", "Stopped waiting", "やめた後"), L("停在现在的样子，提示条上能反悔", "Things stay as they are. The toast takes it back", "現状のまま。通知から元に戻せる"), open4("off", { not: 1 })],
    ["wt-cut", L("办到一半断了", "Cut off midway", "途中で中断"), L("写明做到哪、哪一步说不准；按了才继续", "Says how far it got and what is unclear. Goes on when you press", "どこまで進み何が不明かを示し、押すと続行"), open4("cut")],
    ["wt-auto", L("在「自动」里", "In Schedule", "Schedule での表示"), L("列出每一件在等的，也能在这里停", "Every wait is listed and can be stopped here", "待っているものを一覧。ここでもやめられる"), () => { const i = TOPICS().findIndex(t => t.id === "b4-auto"); TOPICS()[i].run(); F().w4 = { s: "auto", open: "q" }; F().b4ao = ""; F().b4n = false; draw(); const b = $("#main .ct .sc"); if (b) b.scrollTop = b.scrollHeight; }]
  ] }));
}
