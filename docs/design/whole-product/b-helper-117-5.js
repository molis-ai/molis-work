/* 117-5 主动帮手。取代 117-1 一组里的「主动帮手」「安静准备」五屏。
   助理看到的，放进输入框左边那个圆：「等你」下面单独一栏「建议」，每件一句话，展开看依据，点「开始处理」才动手，点「暂不需要」就不再提。
   不计数，圆不变橙。只在这一处出现，首页不放。没有要说的，这一栏就不出现。
   新建议到了，助理从圆里升到输入框上方说那一句，停几秒再收回圆里：看得出是它主动来说的，也看得到以后去哪找。
   设置里一页：开关、五类、用量上限、停一天。全部是模拟数据。
   p()：on 打开过；off 关掉的类；n 每天几件；cap 每天的用量上限（0 是不设限，单位千 token）；ce 正在改上限；st 今天为什么停着；
   no 不看的项目；lost 依据已经不在。圆里的几件记在 F().c2，名字前面加 p5。F().p5c 是点了开始处理以后的那段对话；why 看完没说话的原因；F().p7l 说了「明天再说」的那一条 */
{
  const p = () => (F().p5 ||= { on: 1, off: [], n: 1, cap: 0, ce: 0, st: "", no: [], tell: 1 });
  const re = q => { const say = $("#say").value; draw(); if (say) { $("#say").value = say; foot(); } if (q) $(q)?.focus({ preventScroll: true }); };

  /* ---- 九类：是看出来的结果，不是只准看这些。开关就是各份技能自己的状态，关了以后点名还能用 ---- */
  const KIND = () => [
    [L("提前准备", "Get ready ahead", "先回りの準備"), L("快到日子了，要用的东西还缺", "A date is close and something it needs is missing", "期日が近いのに、必要なものがまだない")],
    [L("等人的事", "Waiting on someone", "返事待ち"), L("等得太久，或者会拖住别的事", "It has waited too long, or holds other work back", "待ちすぎているか、ほかの作業が止まる")],
    [L("两边对不上", "Out of step", "食い違い"), L("同一件事，两处写得不一样", "Two places say different things about the same matter", "同じことが 2 か所で違っている")],
    [L("做完核一遍", "Check the result", "終わったら確認"), L("标了完成，结果却找不到", "Marked done, but the result is nowhere to be found", "完了なのに、結果が見つからない")],
    [L("可能用得上", "Might help", "役に立ちそう"), L("新来的东西，正好用在手上的事里", "Something new fits work under way", "新しく届いたものが、進行中の作業に使える")],
    [L("照你的习惯", "Your usual way", "いつものやり方"), L("你平时会做的一步，这次还没做", "A step you usually take is missing this time", "いつもの手順が、今回はまだ")],
    [L("往后看", "Looking ahead", "この先"), L("照现在的走势，过几天会怎样", "Where things will be in a few days at this pace", "今のペースで進むと数日後にどうなるか")],
    [L("换个思路", "Another way", "別の考え方"), L("总在同一处卡住，有更直接的办法", "The same snag keeps coming back and there is a more direct way", "同じところで何度もつまずき、もっと直接的な方法がある")],
    [L("用工具更省事", "Let a tool do it", "道具にまかせる"), L("连着几天手动做同一件事，能做成工作流、定时或技能", "The same thing by hand day after day could be a workflow, a schedule or a Skill", "何日も続く手作業を、ワークフロー・スケジュール・スキルにできる")]
  ];
  /* 每件：哪一类、一句话、依据（图标、名字、原话、打开哪里）、点开始处理会做什么 */
  const ITEM5 = () => ({
    gate: { k: 2, t: L("志愿者提醒里还写着南门，场地今天已改到东门", "The volunteer reminder still says south gate, but the venue moved it to the east gate today", "ボランティアへの連絡は南門のまま。会場は今日、東門に変更した"), b: [["doc", L("志愿者提醒", "Volunteer reminder", "ボランティアへの連絡"), L("「17:30 在南门集合」", "“Meet at the south gate at 17:30”", "「17:30 に南門に集合」"), "doc:vol"], ["mail", L("场地来信 11:06", "Venue letter, 11:06", "会場からの連絡 11:06"), L("「入口改到东门」", "“Entry moves to the east gate”", "「入口は東門に変わります」"), "src:venue"]], a: L("把提醒改成东门，改完给你看", "change the reminder to the east gate and show you", "連絡を東門に直して見せる") },
    sheet: { k: 0, t: L("明天 14:00 走位，签到表还没有", "The walk-through is tomorrow at 14:00 and there is no sign-in sheet yet", "明日 14:00 に会場リハ。受付表がまだない"), b: [["cal", L("场地走位", "Walk-through", "会場リハ"), L("明天 14:00，要签到", "Tomorrow at 14:00, with sign-in", "明日 14:00、受付あり"), "cal"], ["doc", L("志愿者名单", "Volunteer list", "ボランティア名簿"), L("18 人，没有签到表", "18 people, no sign-in sheet", "18 人、受付表なし"), "doc:vol"]], a: L("照名单起一份签到表", "draft a sign-in sheet from the list", "名簿から受付表の案を作る") },
    photo: { k: 4, t: L("场地新发来的照片，能换掉指引里去年的那张", "The venue's new photo can replace last year's in the entry guide", "会場から届いた写真を、案内の去年の写真と差し替えられる"), b: [["img", L("场地照片", "Venue photo", "会場の写真"), L("昨天收到", "Received yesterday", "昨日受信"), "art:1"], ["doc", L("入场指引", "Entry guide", "入場案内"), L("配图是去年的场地", "Shows last year's venue", "写真が去年の会場"), "doc:guide"]], a: L("换上新照片，旧的留着", "put in the new photo and keep the old one", "新しい写真に替え、古いものは残す") },
    wait: { k: 1, t: L("纸船工作室在等放映会的报名人数，现在已经有了", "Paper Boat Studio is waiting for the screening's signup count, and it is in now", "紙舟スタジオが待っていた上映会の申込数が、もう出ている"), b: [["folder", L("纸船工作室", "Paper Boat Studio", "紙舟スタジオ"), L("「等报名人数，再定印量」，等了 4 天", "“Wait for signups, then set the print run”, 4 days", "「申込数を待って印刷部数を決める」4 日経過"), "home"], ["folder", L("河岸放映会", "Riverside screening", "川辺の上映会"), L("主简报：已报 206 人", "Main brief: 206 signed up", "メインのブリーフ：申込 206 人"), "home"]], a: L("把人数补进那条待办，印多少由你定", "add the count to that to-do and leave the print run to you", "ToDo に人数を書き足す。部数はあなたが決める") },
    habit: { k: 5, u: L("按你前 3 场的做法", "From how you did the last 3 screenings", "前回までの 3 回のやり方から"), t: L("以往放映前一天你都会发一遍提醒，这次还没发", "You usually send a reminder the day before a screening. This time it hasn't gone out", "いつもは上映前日に連絡を送っているが、今回はまだ"), b: [["clock", L("工作记录", "Work records", "作業記録"), L("前 3 场，都在前一天下午发", "Last 3 screenings: sent the afternoon before", "過去 3 回とも前日の午後に送信"), "autos"], ["doc", L("志愿者提醒", "Volunteer reminder", "ボランティアへの連絡"), L("写好了，没发过", "Written, never sent", "作成済み、未送信"), "doc:vol"]], a: L("把提醒理好，发之前给你看", "tidy the reminder and show you before it goes", "連絡文を整え、送る前に見せる") },
    trend: { k: 6, u: L("按这两天的报名速度", "From the last two days of signups", "この 2 日の申込ペースから"), t: L("照这两天的速度，夜场今晚就会报满", "At this pace the night show will be full tonight", "このペースだと、夜の回は今夜満席になる"), b: [["table", L("报名表", "Signups", "申込一覧"), L("夜场 96 / 100，今天多了 7 人", "Night show 96 / 100, 7 more today", "夜の回 96 / 100、今日 7 人増"), "data:signup"], ["code", L("报名页", "Signup page", "申込ページ"), L("没写报满以后怎么办", "Says nothing about what happens when full", "満席後の案内がない"), "code:signup"]], a: L("起一段候补说明，放不放由你定", "draft a waiting-list note and leave it to you", "キャンセル待ちの案内を下書きする。載せるかはあなたが決める") },
    tool: { k: 8, t: L("连着 4 天手动往通知名单加人，可以交给工作流", "Four days of adding people to the notice list by hand. A workflow can do it", "4 日続けて手作業で連絡名簿に追加。ワークフローにまかせられる"), b: [["clock", L("工作记录", "Work records", "作業記録"), L("周二到周五，每天上午各一次", "Tue to Fri, once each morning", "火〜金、毎朝 1 回ずつ"), "autos"], ["branch", L("工作流", "Workflows", "ワークフロー"), L("这两步都有现成的", "Both steps are available", "どちらの手順も用意されている"), "flow"]], a: L("搭好一个工作流给你看，你打开它才会自己跑", "set up a workflow for you to look at. It runs by itself only once you turn it on", "ワークフローを組んで見せる。自動で動くのは、あなたがオンにしてから") },
    way: { k: 7, u: L("这是助理的看法", "This is the assistant's view", "アシスタントの意見"), t: L("入口改了一次，三处都要跟着改，不如只写一处", "One change to the entrance meant three edits. Better to write it once", "入口が 1 回変わるたびに 3 か所を直している。1 か所にまとめたほうがよい"), b: [["doc", L("入场指引", "Entry guide", "入場案内"), L("写了一遍入口和时间", "States the gate and time", "入口と時刻を記載"), "doc:guide"], ["doc", L("志愿者提醒", "Volunteer reminder", "ボランティアへの連絡"), L("又写了一遍，漏改过", "States them again, and was missed once", "同じ内容を再掲、修正漏れあり"), "doc:vol"]], a: L("把入口说明单放一处，别处都引用它，先给你看", "keep the entrance in one place and have the others refer to it, and show you first", "入口の説明を 1 か所に置き、ほかはそれを参照する形にして、先に見せる") },
    /* 117-7：昨天说了「明天再说」的，和点过「开始处理」还没办完的 */
    back: { k: 2, u: "", d: L("昨天你说明天再说。刚重读过，两处还是不一样。", "You said tomorrow. Just read again: the two still disagree.", "昨日「明日また」としたものです。読み直しましたが、まだ食い違っています。"), t: L("志愿者提醒里还写着南门，场地已改到东门", "The volunteer reminder still says south gate, but the venue moved it to the east gate", "ボランティアへの連絡は南門のまま。会場は東門に変更した"), b: [["doc", L("志愿者提醒", "Volunteer reminder", "ボランティアへの連絡"), L("「17:30 在南门集合」", "“Meet at the south gate at 17:30”", "「17:30 に南門に集合」"), "doc:vol"], ["mail", L("场地来信", "Venue letter", "会場からの連絡"), L("「入口改到东门」", "“Entry moves to the east gate”", "「入口は東門に変わります」"), "src:venue"]], a: L("把提醒改成东门，改完给你看", "change the reminder to the east gate and show you", "連絡を東門に直して見せる") },
    stuck: { k: 1, o: 1, t: L("桌椅数量问了场地 2 天还没回，印刷厂明天要定稿", "The venue hasn't answered about tables for 2 days, and the printer closes tomorrow", "机と椅子の数を会場に聞いて 2 日、返事がない。印刷の締切は明日"), b: [["chat", L("确认桌椅数量", "Confirm the tables", "机と椅子の数を確認"), L("在等场地回信，2 天前点的「开始处理」", "Waiting for the venue since you pressed Start 2 days ago", "会場の返事待ち。2 日前に「開始する」"), "home"], ["cal", L("印刷厂收稿", "Print deadline", "印刷の締切"), L("明天 18:00", "Tomorrow at 18:00", "明日 18:00"), "cal"]], a: L("这件你已经交给助理了，还没办完。", "You already handed this over, and it isn't finished.", "すでに任せた件で、まだ終わっていません。") }
  });

  /* ---- 圆里「建议」一栏：和别的几件同一种行，展开是两边的原话和点了会做什么 ---- */
  const kindOf = id => KIND()[ITEM5()[id].k][0];
  A.c2add(Object.fromEntries(["gate", "sheet", "photo", "wait", "habit", "trend", "way", "tool", "back", "stuck"].map(id => ["p5" + id, {
    g: "sug", i: "spark", t: () => ITEM5()[id].t, r: () => kindOf(id),
    h: () => `<div class="p5bs">${ITEM5()[id].b.map(([i, n, q, v]) => `<button class="p5b" data-a="open" data-v="${v}">${I(i)}<span class="b">${n}</span><span class="low el">${q}</span></button>`).join("")}</div>${ITEM5()[id].d ? `<p class="sm p5n">${ITEM5()[id].d}</p>` : ""}${ITEM5()[id].u ? `<p class="sm p5n"><span class="b4tg">${L("推测", "Inferred", "推測")}</span>${ITEM5()[id].u}</p>` : ""}<p class="low sm p5n">${ITEM5()[id].o ? ITEM5()[id].a : L(`点「开始处理」，助理会${ITEM5()[id].a}。`, `Start has the assistant ${ITEM5()[id].a}.`, `「開始する」を押すと、アシスタントが${ITEM5()[id].a}。`)}</p>`,
    go: () => [ITEM5()[id].o ? bt(L("回到原对话", "Open original conversation", "元の会話を開く"), "toast", L("回到你点「开始处理」时开的那段对话", "Goes back to the conversation Start opened", "「開始する」で開いた会話に戻ります"), "s") : bt(L("开始处理", "Start", "開始する"), "p5go", id, "s"), bt(L("暂不需要", "Dismiss", "不要"), "c2do", `p5${id}|${L("已忽略，没有变化就不再提", "Dismissed until it changes", "変化があるまで出しません")}|1`, "q s")],
    more: () => bt(L("不再提示此类", "Don't suggest this type", "この種類は提案しない"), "p5mute", id, "q s"),
    /* 忽略以后还有一种答复：明天再说。关掉整类的、已经说过明天的，不再给 */
    after: () => p().off.includes(ITEM5()[id].k) || F().p7l === id ? "" : bt(L("明天再说", "Ask tomorrow", "明日また"), "p7late", id, "s q"),
    undo: () => { p().off = p().off.filter(k => k !== ITEM5()[id].k); if (F().p7l === id) F().p7l = ""; }
  }])));
  Object.assign(A, {
    p7late: id => { F().p7l = id; A.c2do(`p5${id}|${L("明天再提，到时先重读一遍", "Back tomorrow, after reading it again", "明日、読み直してからお知らせします")}|1`); },
    p5mute: id => { p().off.push(ITEM5()[id].k); A.c2do(`p5${id}|${L(`「${kindOf(id)}」关了，设置里能再打开`, `“${kindOf(id)}” is off. Turn it on again in Settings`, `「${kindOf(id)}」を止めました。設定で再開できます`)}|1`); },
    p5go: id => {
      if (p().lost) { p().lost = 0; return A.c2do(`p5${id}|${GONE()}`); }
      const from = $(`#pop [data-k="p5${id}"]`)?.getBoundingClientRect(); F().p5c = { id, st: "chk", ch: p().ch }; p().ch = 0; if (from) transfer(from, "cap", { n: ITEM5()[id].t, i: "spark" });
      F().c2.has = F().c2.has.filter(k => k !== "p5" + id); S.pop = null; S.last = S.last || "home"; S.conv = true; pops(); re(); step5();
    },
    p5undo: () => { F().p5c.st = "un"; talk(); toast(L("改回原来的了", "Put back as it was", "元に戻しました"), () => { F().p5c.st = "ok"; talk(); }); }
  });
  const GONE = () => L("依据的那份提醒不在了，这条撤下", "The reminder it rests on is gone, so this is withdrawn", "もとの連絡がなくなったため、取り下げました");
  const step5 = () => { const c = F().p5c; setTimeout(() => { if (F().p5c === c && c.st === "chk") { c.st = "ok"; if (showing("chat")) draw(); else { foot(); talk(); } } }, still() ? 0 : 1500); };

  /* ---- 主动来说一声：从圆里升起来，展开成一句话，停几秒，收回圆里。每条只来一次，不循环、不闪、没有声音 ----
     正在打字就等着，字发走或删空了再来；说到一半开始打字，它立刻收回。指着它、焦点在它上面时不收 */
  let hold5 = 0, wait5 = null;
  const EASE5 = "cubic-bezier(.2,.8,.2,1)", off5 = () => { clearTimeout(hold5); wait5 = null; $(".p5up")?.remove(); };
  const from5 = d => { const r = $("#stt").getBoundingClientRect(), b = d.getBoundingClientRect(); return `translate(${r.left + r.width / 2 - b.left - 21}px,${r.top + r.height / 2 - b.bottom + 21}px) scale(.55)`; };
  const stay5 = (d, ms) => { clearTimeout(hold5); hold5 = setTimeout(() => { if (d.isConnected) sink5(); }, ms); };
  function rise5(ids) {
    off5(); if (!p().tell || !ids.length) return; if ($("#say").value.trim() || S.conv || S.pop) { wait5 = ids; return; }
    const a = $(".app").getBoundingClientRect(), c = $("#cap").getBoundingClientRect(), top = kind() === "phone" ? Math.min(c.top, $("#rings").getBoundingClientRect().top) : c.top, d = document.createElement("div"), more = ids.length - 1;
    d.className = "p5up"; d.setAttribute("role", "status");
    d.innerHTML = `<button class="p5um" data-a="p5see" data-v="${ids[0]}">${who(0)}<span class="nm"><span class="low">${L("助理看到", "The assistant noticed", "アシスタントより")}</span>${ITEM5()[ids[0]].t}</span>${more ? `<span class="low sm p5mo">${L(`还有 ${more} 条`, `${more} more`, `ほか ${more} 件`)}</span>` : ""}</button>${ib("x", L("先收起", "Tuck away", "しまう"), "p5tuck")}`;
    Object.assign(d.style, { left: c.left - a.left + "px", bottom: a.bottom - top + 10 + "px", maxWidth: c.width + "px" }); $(".app").append(d);
    const w = d.offsetWidth;
    if (still()) d.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160 });
    else {
      land($("#stt"));
      d.animate([{ transform: from5(d), width: "42px", opacity: 0 }, { transform: "none", width: "42px", opacity: 1, offset: .42, easing: EASE5 }, { transform: "none", width: w + "px", opacity: 1 }], { duration: 620, easing: EASE5 });
      $$(".nm,.p5mo,.ib", d).forEach(x => x.animate([{ opacity: 0 }, { opacity: 0, offset: .55 }, { opacity: 1 }], { duration: 720 }));
    }
    stay5(d, 7000); d.onpointerenter = d.onfocusin = () => clearTimeout(hold5); d.onpointerleave = d.onfocusout = () => stay5(d, 2600);
  }
  function sink5(then) {
    clearTimeout(hold5); const d = $(".p5up"); if (!d) return then?.(); d.onpointerenter = d.onpointerleave = d.onfocusin = d.onfocusout = null;
    const end = () => { d.remove(); then?.(); }; if (still()) return end();
    $$(".nm,.p5mo,.ib", d).forEach(x => x.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 110, fill: "forwards" }));
    d.animate([{ width: d.offsetWidth + "px", transform: "none", opacity: 1 }, { width: "42px", transform: "none", opacity: 1, offset: .55, easing: "cubic-bezier(.5,0,.8,.4)" }, { width: "42px", transform: from5(d), opacity: 0 }], { duration: 460, easing: EASE5, fill: "forwards" }).onfinish = () => { land($("#stt")); end(); };
  }
  document.addEventListener("input", e => {
    if (e.target.id !== "say") return; if (e.target.value.trim()) return void ($(".p5up") && sink5());
    const ids = wait5; if (ids) setTimeout(() => { if (wait5 === ids && !$("#say").value) rise5(ids); }, still() ? 0 : 900);
  });
  Object.assign(A, {
    p5see: id => sink5(() => { F().c2.open = "p5" + id; if (S.pop !== "at|c2") A.c2(); $(`#pop [data-k="p5${id}"] .c2h`)?.focus({ preventScroll: true }); }),
    p5tuck: () => sink5(() => $("#stt").focus()),
    p5tell: () => { p().tell = p().tell ? 0 : 1; re("[data-a=p5tell]"); }
  });
  { const c0 = A.c2; A.c2 = () => { off5(); c0(); }; }

  /* ---- 点了开始处理：一段普通的助理对话。开头写明是从哪条建议来的，不冒充本人说的话 ---- */
  const DONE5 = c => c.id === "sheet" ? [L("名单和走位的时间都没变，签到表起好了：18 人，留了到场时间和签名两栏。", "The list and the time haven't changed. The sign-in sheet is drafted: 18 people, with arrival time and signature.", "名簿と時刻に変更はありません。受付表の案を作りました：18 人、到着時刻と署名の欄つきです。"), `<button class="p5b" data-a="toast" data-v="${none()}">${I("table")}<span class="b">${L("走位签到表", "Walk-through sign-in", "会場リハの受付表")}</span><span class="low el">${L("新建的表格", "New table", "新しい表")}</span></button>`]
    : c.id === "photo" ? [L("照片还是最新的那张。指引的配图换好了，旧图留在图片里。", "The photo is still the latest. The guide now uses it, and the old one stays in Images.", "写真は最新のままです。案内の写真を差し替え、古いものは画像に残しました。"), `<button class="p5b" data-a="open" data-v="doc:guide">${I("doc")}<span class="b">${L("入场指引", "Entry guide", "入場案内")}</span><span class="low el">${L("换了配图", "New photo", "写真を差し替え")}</span></button>`]
    : c.id === "wait" ? [L("那条待办还开着，报名现在是 206 人。人数补进去了，印多少等你定。", "That to-do is still open, and signups stand at 206. The count is in. The print run is yours to set.", "その ToDo はまだ残っていて、申込は現在 206 人です。人数を書き足しました。部数はお任せします。"), `<button class="p5b" data-a="toast" data-v="${none()}">${I("todo")}<span class="b">${L("定印量", "Set the print run", "印刷部数を決める")}</span><span class="low el">${L("纸船工作室 · 已报 206 人", "Paper Boat Studio · 206 signed up", "紙舟スタジオ · 申込 206 人")}</span></button>`]
    : c.id === "habit" ? [L("还没发过。提醒理好了，入口也按场地的新信写成东门。要发的话跟我说，发之前给你看收件人。", "It still hasn't gone out. The reminder is ready, with the east gate from the venue's new letter. Say so to send it, and you'll see the recipients first.", "まだ送っていません。会場の新しい連絡に合わせて東門に直し、文面を整えました。送る場合は声をかけてください。先に宛先を見せます。"), `<button class="p5b" data-a="open" data-v="doc:vol">${I("doc")}<span class="b">${L("志愿者提醒", "Volunteer reminder", "ボランティアへの連絡")}</span><span class="low el">${L("改好了，没发", "Ready, not sent", "準備完了、未送信")}</span></button>`]
    : c.id === "trend" ? [L("刚核对，夜场现在是 97 / 100。候补说明起好了，还没放上报名页。", "Just checked: the night show is at 97 / 100. The waiting-list note is drafted and not on the page yet.", "確認しました。夜の回は現在 97 / 100 です。キャンセル待ちの案内を下書きしました。まだページには載せていません。"), `<div class="p5d"><p style="margin:0">${L("夜场报满后，留下邮箱，有人退出会按顺序通知你。", "When the night show is full, leave your email. We'll write in order as places open up.", "夜の回が満席になったら、メールアドレスを残してください。空きが出しだい順にお知らせします。")}</p></div>`]
    : c.id === "tool" ? [L("搭好了，照你这 4 天的做法，两步。现在是关着的，你看过再打开。", "It's set up the way you did it these four days, in two steps. It is off until you look it over and turn it on.", "この 4 日間のやり方どおり、2 つの手順で組みました。今はオフです。確認してからオンにしてください。"), `<div class="p5d p5wf"><ol><li>${L("报名表里有新报名", "When there is a new signup", "申込一覧に新しい申込が入ったら")}</li><li>${L("把邮箱加进「通知名单」，已经在的跳过", "Add the email to the notice list, skipping ones already there", "メールアドレスを「連絡名簿」に追加。登録済みは飛ばす")}</li></ol><div class="fx wrap">${bt(L("打开看看", "Look it over", "確認する"), "open", "flow", "s")}<span class="low sm">${L("还没启用", "Not on yet", "まだオフ")}</span></div></div>`]
    : c.id === "way" ? [L("三处写的还是同一件事。我先把入口说明单放一处，指引和提醒怎么引用它，你看看再换。", "All three still state the same thing. I've put the entrance in one place. Look at how the guide and reminder would refer to it before I switch them.", "3 か所とも同じ内容のままです。入口の説明を 1 か所に置きました。案内と連絡からどう参照するか、切り替える前に確認してください。"), `<button class="p5b" data-a="toast" data-v="${none()}">${I("doc")}<span class="b">${L("入口与时间", "Entrance and time", "入口と時刻")}</span><span class="low el">${L("新建，还没被引用", "New, not referred to yet", "新規、まだ参照なし")}</span></button>`]
    : [L("场地的信还是东门，提醒第 2 段还是南门。改好了：", "The venue's letter still says east, and the reminder's second paragraph still said south. Now fixed:", "会場の連絡は東門のまま、第 2 段落は南門のままでした。直しました："), `<div class="p5d"><p>${L("17:30 在<del>南门</del> <ins>东门</ins>集合，领胸牌和手电。", "Meet at the <del>south gate</del> <ins>east gate</ins> at 17:30 for badges and torches.", "17:30 に<del>南門</del> <ins>東門</ins>に集合し、名札と懐中電灯を受け取ってください。")}</p><div class="fx wrap">${bt(L("打开提醒", "Open it", "開く"), "open", "doc:vol", "s")}${bt(L("撤销", "Undo", "元に戻す"), "p5undo", "", "s q")}</div></div><p class="low sm" style="margin:10px 0 0">${L("这份还没发。要发给 18 位志愿者，跟我说一声，发之前会再问你。", "It hasn't been sent. Say so if it should go to the 18 volunteers, and I'll check with you first.", "まだ送っていません。18 人に送るなら声をかけてください。送る前に確認します。")}</p>`];
  const TALK5 = () => {
    const c = F().p5c, x = ITEM5()[c.id];
    const body = c.st === "chk" ? says(0, `<span class="low" role="status">${L("先核对现在的情况…", "Checking how things stand now…", "今の状況を確認中…")}</span>`)
      : c.ch ? says(0, L("不用改了。你 10 分钟前已经把提醒改成东门，和场地的信一致。", "No change needed. You changed the reminder to the east gate 10 minutes ago, and it matches the venue's letter.", "直す必要はありません。10 分前にあなたが東門に直していて、会場の連絡と一致しています。"), `<button class="p5b" data-a="open" data-v="doc:vol">${I("doc")}<span class="b">${L("志愿者提醒", "Volunteer reminder", "ボランティアへの連絡")}</span><span class="low el">${L("「17:30 在东门集合」", "“Meet at the east gate at 17:30”", "「17:30 に東門に集合」")}</span></button>`)
      : c.st === "un" ? says(0, L("改回南门了。要怎么改，跟我说。", "Back to the south gate. Tell me how you'd like it.", "南門に戻しました。どう直すか教えてください。"))
      : says(0, ...DONE5(c));
    return `<div class="p5fr">${I("spark")}<span><span class="low sm">${L("从建议开始", "Started from a suggestion", "提案から開始")}</span><br>${x.t}</span></div>${body}`;
  };
  { const c0 = REG.chat.render; REG.chat.render = id => { const x = c0(id); if (!F().p5c) return x; const at = x.indexOf('<div class="th">'); return at < 0 ? x : `${x.slice(0, at)}<div class="th">${TALK5()}${msgs(S.last)}</div></div>`; }; }

  /* ---- 设置：没打开时只有一屏，看得到它会怎么说、会看什么 ---- */
  const num5 = k => L(`${k / 10} 万`, k >= 1000 ? `${k / 1000}M` : `${k}k`, `${k / 10} 万`), CAPS = [0, 100, 300, 1000], capt = k => k ? num5(k) : L("不设限", "No limit", "上限なし");
  const PER = 32, USED = 64, NS = () => [L("1 件", "1", "1 件"), L("3 件", "3", "3 件"), L("5 件", "5", "5 件")];
  const OFF5 = () => `<div class="p5s"><p class="p5big">${L("打开项目时，助理先看一遍；之后有变化，等改动停下来再看。有值得说的，就放进输入框左边那个圆里。", "The assistant looks when you open a project, and again once changes settle. If something is worth saying, it goes into the circle left of the input.", "プロジェクトを開いたときにアシスタントが一度確認し、その後は変更が落ち着いたところでまた確認します。伝えることがあれば、入力欄の左の丸に入れます。")}</p>
    <div class="p5ex" aria-label="${L("例子", "Example", "例")}" inert><div class="c2z">${L("建议", "Suggestions", "提案")}</div><div class="c2i"><div class="c2h">${I("spark")}<span class="nm">${ITEM5().gate.t}</span><span class="r">${KIND()[2][0]}</span></div><div class="fx p5exa">${bt(L("开始处理", "Start", "開始する"), "", "", "s")}${bt(L("暂不需要", "Dismiss", "不要"), "", "", "q s")}</div></div></div>
    <ul class="p5l"><li>${L("只看你开着的项目，没打开的不看；也参考长期记忆和工作记录里你的做法", "Only projects you have open, never closed ones, with your habits from memory and work records", "見るのは開いているプロジェクトだけ。記憶と作業記録にあるあなたのやり方も参考にする")}</li><li>${L("只读，也不上网查。你点了「开始处理」，它才动手", "Read-only, with no web searches. It acts only after you press Start", "読むだけで、ウェブ検索もしない。「開始する」を押すまで何もしない")}</li><li>${L("新的来了在输入框上面说一声就收回，没有系统通知和声音；没有要说的，就什么都不出现", "A new one speaks up above the input, then goes back in. No system notifications or sounds. With nothing to say, nothing appears", "新しいものは入力欄の上でひとこと伝えて戻る。システム通知も音もなし。伝えることがなければ何も出ない")}</li><li>${L("会用你的模型，变化多就看得多。默认不设上限，打开后能设", "It uses your model, and looks more when more changes. No limit unless you set one", "お使いのモデルを使用。変化が多いほど確認も増える。上限は初期設定ではなし、あとで設定できる")}</li></ul>
    <div class="fx wrap" style="margin-top:28px">${bt(L("打开主动帮手", "Turn on", "オンにする"), "p5on", "", "p")}</div></div>`;
  const STOP5 = () => {
    const s = p().st, w = {
      pause: [L("停到今天结束，明天照常。", "Paused until the end of today. Tomorrow as usual.", "今日の終わりまで止めています。明日からいつもどおりです。"), bt(L("现在就接着", "Resume now", "今すぐ再開"), "p5st", "", "s")],
      full: [L(`到了你设的 ${num5(p().cap)}，今天不再看。明天接着，漏掉的不补。`, `Your limit of ${num5(p().cap)} is reached, so it stops for today. Tomorrow it goes on, without making anything up.`, `設定した上限 ${num5(p().cap)} に達したため、今日はもう見ません。明日再開し、抜けた分は補いません。`), bt(L("改上限", "Change the limit", "上限を変更"), "p5cap", "", "s")],
      nous: [L("这个模型不报用了多少，算不出到没到上限，今天先停了。", "This model doesn't report its use, so the limit can't be checked. It stopped for today.", "このモデルは使用量を報告しないため、上限を確認できません。今日は止めました。"), bt(L("不设上限", "Remove the limit", "上限をなくす"), "p5c", "0", "s") + bt(L("换模型", "Change model", "モデルを変更"), "toast", none(), "s q")],
      nomodel: [L("还没有能用的模型，所以没在看。", "There is no model to use, so it isn't looking.", "使えるモデルがないため、見ていません。"), bt(L("去选模型", "Choose a model", "モデルを選ぶ"), "toast", none(), "s")]
    }[s];
    return w ? `<div class="p5st" role="status">${I(s === "pause" ? "clock" : "bell")}<span>${w[0]}</span><span class="p5a">${w[1]}</span></div>` : "";
  };
  const CAP5 = () => `<div class="p5cp" role="group" aria-label="${L("每天最多用多少", "Daily limit", "1 日の上限")}"><span class="seg">${CAPS.map(k => `<button data-a="p5c" data-v="${k}" aria-pressed="${p().cap === k}">${capt(k)}</button>`).join("")}</span><label class="p5in"><input class="tx" id="p5in" inputmode="decimal" value="${p().cap && !CAPS.includes(p().cap) ? (S.lang === "en" ? p().cap : p().cap / 10) : ""}" placeholder="${L("自己填", "Other", "その他")}" aria-label="${L("自己填，单位万 token", "Other, in thousand tokens", "その他（万トークン）")}"><span class="low sm">${L("万", "k", "万")}</span></label></div>`;
  /* 看完没说话，写明是哪一种安静：没有要紧的变化、本人已经在办、依据不够 */
  const WHY5 = () => `<span class="p7w low sm">${[[L("河岸放映会", "Riverside screening", "川辺の上映会"), p().why ? L("14:05 看过，没有要紧的变化", "14:05, no changes that matter", "14:05 に確認、大きな変化なし") : L("14:05 说了 1 件", "14:05, 1 suggestion", "14:05 に 1 件伝えた")], [L("纸船工作室", "Paper Boat Studio", "紙舟スタジオ"), L("11:20 看过，定印量你已经在办", "11:20, you're already setting the print run", "11:20 に確認、印刷部数はあなたが対応中")]].map(([n, r]) => `<span><b>${n}</b>${r}</span>`).join("")}</span>`;
  SET.helper = () => {
    if (!p().on) return OFF5();
    const s = p().st, dim = s === "nomodel";
    return `<div class="p5s">${STOP5()}<div class="set"><div class="p5hd"><span style="flex:1">${dim ? L("今天还没看过", "It hasn't looked today", "今日はまだ見ていません") : p().quiet ? L("今天还没看过。下次打开项目时开始", "It hasn't looked today. It starts the next time you open a project", "今日はまだ見ていません。次にプロジェクトを開いたときから始めます") : p().why ? L("今天看过 2 个项目，没有要说的", "Looked at 2 projects today, nothing to say", "今日は 2 件のプロジェクトを確認、伝えることなし") : L("今天看过 2 个项目，说了 1 件", "Looked at 2 projects today and left 1 line", "今日は 2 件のプロジェクトを確認し、1 件伝えました")}${dim || p().quiet ? "" : WHY5()}</span>${sw(1, "p5off", "", L("主动帮手", "Proactive help", "先回りの手伝い"))}</div></div>
      <div class="h2">${L("说哪些", "What to bring up", "伝えること")}<span class="low sm" style="font-weight:400;letter-spacing:0">${L("关掉的，你点名时还能用", "Ones you turn off still work when you ask by name", "オフにしても、名前を挙げて頼めば使えます")}</span></div><div class="set">${KIND().map(([n, d], i) => line(`<span class="b">${n}</span><br><span class="low sm">${d}</span>`, sw(!p().off.includes(i), "p5k", i, n))).join("")}</div>
      <div class="h2">${L("说多少、用多少", "How much", "量と使用量")}</div><div class="set">${line(L("每天最多说几件", "Most lines a day", "1 日に伝える件数"), `<button class="tok" data-a="p5n" aria-label="${L("每天最多", "At most", "最大")} ${NS()[p().n]}">${NS()[p().n]}</button>`)}${line(`${L("有新建议时，在输入框上面说一声", "Speak up above the input when there is a new one", "新しい提案があるとき、入力欄の上で伝える")}<br><span class="low sm">${L("关了就只放在圆里，你自己去看", "Off: it only goes into the circle for you to find", "オフにすると、丸の中に置くだけ")}</span>`, sw(p().tell, "p5tell", "", L("说一声", "Speak up", "伝える")))}${line(`${L("安静时段", "Quiet hours", "静かにする時間")}<br><span class="low sm num">${L("22:00 到 08:00 照样看，只是不出声。和通知用同一个设置", "22:00 to 08:00 it still looks but stays silent. Same setting as notifications", "22:00〜08:00 も確認はしますが、声はかけません。通知と同じ設定")}</span>`, `<button class="b4lk" data-a="open" data-v="set:notify">${L("去改", "Change", "変更")}</button>`)}<div class="p5cl"><span style="flex:1">${L("每天最多用多少模型", "Most model use a day", "1 日に使うモデルの量")}<br><span class="low sm num">${dim ? L("看一遍大约 3 万 token", "One look takes about 30k tokens", "1 回でおよそ 3 万トークン") : L(`今天用了 ${USED / 10} 万 token，看一遍约 ${PER / 10} 万`, `${USED}k tokens today, about ${PER}k per look`, `今日は ${USED / 10} 万トークン、1 回あたり約 ${PER / 10} 万`)}</span></span><button class="tok" id="p5cb" data-a="p5cap" aria-expanded="${!!p().ce}">${capt(p().cap)}</button></div>${p().ce ? CAP5() : ""}</div>
      <div class="h2">${L("什么时候不看", "When not to look", "見ないとき")}</div><div class="set">${line(L("今天先不看", "Not today", "今日はやめておく"), s === "pause" ? `<span class="low sm">${L("停着", "Paused", "停止中")}</span>` : bt(L("停到今天结束", "Pause for today", "今日は止める"), "p5st", "pause", "s"))}${p().no.map(n => line(`${n}<br><span class="low sm">${L("这个项目不看", "Not looked at", "このプロジェクトは見ない")}</span>`, bt(L("恢复", "Resume", "再開"), "p5pj", n, "s"))).join("")}</div></div>`;
  };
  Object.assign(A, {
    p5on: () => { p().on = 1; p().quiet = 1; re(".sw");  },
    p5off: () => { p().on = 0; re("[data-a=p5on]"); toast(L("关了，那几条建议也撤下了", "Off. Its suggestions are gone too", "オフにしました。提案も消えます"), () => { p().on = 1; re(".sw"); }); },
    p5k: v => { const i = +v, l = p().off; p().off = l.includes(i) ? l.filter(x => x !== i) : [...l, i]; re(`[data-a=p5k][data-v="${v}"]`); },
    p5n: () => { p().n = (p().n + 1) % 3; re("[data-a=p5n]"); },
    p5cap: () => { p().ce = p().ce ? 0 : 1; re(p().ce ? `[data-a=p5c][data-v="${p().cap}"]` : "#p5cb"); $(".p5cp")?.scrollIntoView({ block: "nearest" }); },
    p5c: v => { p().cap = +v; p().ce = 0; if (p().st === "nous" && !p().cap || p().st === "full" && (!p().cap || p().cap > USED)) p().st = ""; re("#p5cb"); },
    p5st: v => { p().st = v; re(v ? "[data-a=p5st]" : ".sw"); },
    p5pj: n => { p().no = p().no.filter(x => x !== n); re("#p5cb"); toast(L(`${n}恢复了`, `${n} is back on`, `${n}を再開しました`), () => { p().no.push(n); re(); }); }
  });
  /* 自己填：回车或离开就存，填的不是数就不动 */
  const own5 = t => { const n = parseFloat(t.value); if (t.value.trim() && n > 0) A.p5c(Math.round(S.lang === "en" ? n : n * 10)); };
  document.addEventListener("keydown", e => { if (e.target.id !== "p5in" || e.isComposing) return; if (e.key === "Enter") { e.preventDefault(); own5(e.target); } if (e.key === "Escape") { e.stopImmediatePropagation(); p().ce = 0; re("#p5cb"); } }, true);
  document.addEventListener("focusout", e => { if (e.target.id === "p5in" && e.target.isConnected && e.relatedTarget?.dataset?.a !== "p5c") own5(e.target); });

  /* ---- 「自动」页：和别的自己会跑的事排在一起；在这里停，只停这个项目 ---- */
  { const a0 = REG.autos.render; REG.autos.render = id => {
    const h = a0(id); if (!F().p5a) return h; const s = F().p5a, on = F().p5ao, off = s === "off", here = L("河岸放映会", "Riverside screening", "川辺の上映会");
    const r = `<div class="h2">${L("项目开着时", "While the project is open", "プロジェクトを開いている間")}</div><div class="b4is"><button class="b4i au ${off ? "low" : ""}" data-a="set" data-v="p5ao=!" aria-expanded="${!!on}"><span class="b4id num">${off ? L("已停用", "Off", "停止中") : s === "run" ? L("现在", "Now", "実行中") : L("有变化时", "On changes", "変化したとき")}</span><span class="nm b4an">${L("看一遍手上的事", "Look over the work here", "手元の作業を確認")}</span><span class="low sm hidn">${off ? "" : s === "run" ? L("正在看", "Looking", "確認中") : L("14:05 没有要紧的变化", "14:05, no changes that matter", "14:05 大きな変化なし")}</span><span class="b4wh low sm hidn">${I("spark")}${L("助理", "Assistant", "アシスタント")}</span></button>${on ? `<div class="b4ao"><p class="low">${L("当天第一次打开时看一遍。之后有变化，等改动停下 10 分钟再看，两遍至少隔 1 小时。只读。", "Looks when you first open it each day. After that, 10 minutes after changes settle, at least an hour apart. Read-only.", "その日に初めて開いたときに 1 回。その後は変更が 10 分落ち着いてから、1 時間以上あけて確認。読むだけです。")}</p><div class="fx wrap">${bt(L("主动帮手的设置", "Proactive help settings", "先回りの手伝いの設定"), "open", "set:helper", "s")}${off ? bt(L("恢复", "Resume", "再開"), "p5ax", "", "s q") : s === "run" ? bt(L("停下这一遍", "Stop this one", "今回を止める"), "p5ax", "halt", "s q") : bt(L("这个项目不看", "Not this project", "このプロジェクトは見ない"), "p5ax", "off", "s q")}</div></div>` : ""}</div>`;
    A.p5ax = v => { F().p5a = v === "off" ? "off" : "ok"; p().no = v === "off" ? [here] : []; re(".b4i.au"); if (v === "off") toast(L("这个项目不看了，别的项目照常", "This project is left out. Others go on", "このプロジェクトは対象外にしました。ほかはそのままです"), () => A.p5ax("")); if (v === "halt") toast(L("停下了，之后有变化还会再看", "Stopped. It looks again when something changes", "止めました。変化があればまた確認します")); };
    const at = h.search(/<h2|<div class="h2"/); return (h.slice(0, at) + r + h.slice(at)).replace('<span class="num">3</span>', '<span class="num">4</span>');
  }; }

  /* ---- 屏 ---- */
  { const t0 = A.topic; A.topic = i => { Object.assign(F(), { p5: null, p7l: "", p5r: 0, p5c: null, p5a: "", p5ao: "", p5ids: null }); off5(); t0(i); }; }
  const set5 = (o = {}) => () => { F().p5 = null; Object.assign(p(), o); one("set:helper"); };
  /* 圆里那一层：在哪一页都一样，这里放在文档上看 */
  const ring5 = (has, o = {}, then) => () => { F().p5 = null; F().p7l = ""; Object.assign(p(), o); Object.assign(F(), { p5r: 1, c2: { has, got: {}, open: o.open || "", later: null, n: 2 }, c2re: "", c2sent: "", cv: "", ask: false, ag: false }); S.msgs = {}; if (o.split) at([[["home", "doc:guide"], "doc:guide"], [["data:signup"]]]); else one(o.m ? "home" : "doc:guide", { m: o.m || "p:river" }); if (!o.open && has[0] && !has[0].startsWith("p5")) F().c2.open = has[0]; if (!o.shut) S.pop = "at|c2"; pops(); foot(); then?.(); };
  const half5 = () => L("志愿者名单里再加上", "Also add to the volunteer list", "ボランティア名簿に追加して");
  const come5 = (ids, say) => ring5(ids.map(x => "p5" + x), { shut: 1 }, () => { F().p5ids = ids; if (say) { $("#say").value = say(); foot(); $("#say").focus(); } setTimeout(() => { if (F().p5ids === ids) rise5(ids); }, still() ? 0 : 700); });
  const go5 = (id, o = {}) => ring5([], { ...o, shut: 1 }, () => { F().p5c = { id, st: "ok", ch: o.ch }; S.conv = true; draw(); });
  batch("117-5", () => ({ n: L("主动帮手", "Proactive help", "先回りの手伝い"), s: [
    ["p5-off", L("第一次打开", "Before it is on", "はじめて開く"), L("默认关。看得到它会怎么说、放在哪、会看什么，一屏说完", "Off by default. How it speaks, where it goes and what it reads, on one screen", "初期はオフ。どう伝え、どこに置き、何を見るかを 1 画面で"), set5({ on: 0 })],
    ["p5-come", L("主动来说一声", "It speaks up", "自分から伝える"), L("从圆里升起来说一句，停几秒再收回圆里。每条只来一次；点它直接展开那一条", "It rises from the circle, says one line, stays a few seconds and goes back in. Once per suggestion. Press it to open that one", "丸から出てきて 1 行伝え、数秒で丸に戻る。1 件につき 1 回だけ。押すとその件が開く"), come5(["gate"])],
    ["p5-come2", L("一次两条", "Two at once", "2 件同時"), L("只说第一条，写明还有几条，不排队一条条出来", "Says the first and how many more. They don't queue up one after another", "最初の 1 件と残りの件数だけ。続けて何度も出さない"), come5(["gate", "sheet"])],
    ["p5-type", L("正在打字", "While you type", "入力中"), L("先不出来，等字发走或删空了再来；说到一半开始打字，它立刻收回", "It waits until you send or clear the text. Start typing and it goes back in at once", "送信するか消すまで待つ。途中で入力を始めるとすぐ戻る"), come5(["gate"], half5)],
    ["p5-one", L("建议一栏", "Suggestions", "提案の欄"), L("和「等你」在同一层，紧跟在下面。圆上只数等你的，建议不算", "In the same place as Needs you, right below it. The circle counts only what needs you", "「あなた待ち」と同じ場所のすぐ下。丸の数字に提案は含めない"), ring5(["send", "p5gate", "p5sheet", "img"])],
    ["p5-why", L("展开一条", "One opened", "1 件を開く"), L("两边的原话都能点开，写明点了会做什么；嫌烦就关掉这一类", "Both sources open, it says what Start does, and this kind can be turned off", "両方の原文と「開始する」の内容。この種類を止めることもできる"), ring5(["send", "p5gate", "p5sheet"], { open: "p5gate" })],
    ["p5-three", L("一天最多三条", "Three at most", "最大 3 件"), L("每条一行；点「暂不需要」原处变成一行结果，能撤销", "One line each. Dismiss turns into a result line with undo", "1 件 1 行。「不要」は結果の 1 行に変わり、元に戻せる"), ring5(["send", "p5gate", "p5sheet", "p5photo"], { open: "p5sheet" })],
    ["p5-deep", L("想得远一点的", "Looking further", "もう一歩先"), L("习惯、走势和根本办法：先摆事实，再标明哪句是推测", "Habits, trends and better ways: the facts first, then which part is inferred", "習慣・傾向・根本的な方法。事実を先に示し、推測は推測と示す"), ring5(["p5trend", "p5habit", "p5way"], { open: "p5trend" })],
    ["p5-tool", L("省掉重复的手工", "Less by hand", "手作業を減らす"), L("看的是你怎么用工具：同一件事连着几天手动做，就建议做成工作流", "It looks at how you use your tools. The same thing by hand for days becomes a workflow suggestion", "道具の使い方を見る。何日も続く手作業は、ワークフローを提案する"), ring5(["send", "p5tool"], { open: "p5tool" })],
    ["p5-tool2", L("搭好先给你看", "Set up, still off", "まずは確認"), L("助理只搭草稿，打开由你来；不打开，它就不会自己跑", "The assistant only drafts it. You turn it on, and until then it never runs by itself", "作るのは下書きまで。オンにするのはあなた。それまでは動かない"), go5("tool")],
    ["p5-only", L("只有建议", "Only suggestions", "提案だけ"), L("没有等你的，圆就不变橙，指过去写「2 条建议」", "With nothing waiting the circle stays calm. Hover says 2 suggestions", "待ちがなければ丸はそのまま。重ねると「提案 2件」"), ring5(["p5gate", "p5sheet"])],
    ["p5-none", L("没有要说的", "Nothing to say", "伝えることなし"), L("「建议」这一栏整个不出现，不写「一切正常」", "The group isn't there at all, with no all-clear message", "欄ごと出ない。「問題なし」とも書かない"), ring5(["send", "img"])],
    ["p5-start", L("点了开始处理", "After Start", "「開始する」のあと"), L("开一段普通对话，先核对再改，改完能撤销；要往外发的另外问，那一步才算「等你」", "An ordinary conversation: checks first, then changes, with undo. Sending is asked separately, and only that counts as Needs you", "ふつうの会話で、確認してから変更。送信は別に確認し、それだけが「あなた待ち」になる"), go5("gate")],
    ["p5-changed", L("已经不用办了", "No longer needed", "もう不要"), L("看完以后你自己改过，它核对出来就不动", "You fixed it yourself meanwhile, so it leaves things alone", "その間に自分で直していれば、何も変えない"), go5("gate", { ch: 1 })],
    ["p5-gone", L("依据不在了", "Its source is gone", "もとがなくなった"), L("那份东西删了，点「开始处理」就在原处说一句，撤下", "The thing it rests on was deleted. It says so in place and withdraws", "もとの文書が削除されていれば、その場で伝えて取り下げる"), ring5(["send", "p5gate", "p5sheet"], {}, () => A.c2do(`p5gate|${GONE()}`))],
    ["p5-me", L("个人空间", "Personal space", "個人スペース"), L("只看勾选的项目的概况，说项目之间的事", "Only overviews of the projects you ticked, for things between them", "選んだプロジェクトの概要だけ。プロジェクト間のことを伝える"), ring5(["p5wait"], { m: "p:me", open: "p5wait" })],
    ["p5-set", L("设置", "Settings", "設定"), L("最上面写今天看过没有；每一类都能单独关；用量默认不设限", "Says whether it looked today. Each kind has its own switch. No use limit by default", "今日見たかを最初に表示。種類ごとに切り替え。使用量は上限なし"), set5({})],
    ["p5-cap", L("设个用量上限", "Set a limit", "上限を決める"), L("写明今天用了多少、看一遍要多少，方便估；能自己填", "Shows today's use and what one look costs. Type your own", "今日の使用量と 1 回分の目安を表示。自分で入力もできる"), () => { set5({ ce: 1 })(); $(".p5cp")?.scrollIntoView({ block: "center" }); }],
    ["p5-pause", L("停一天", "Paused for today", "今日は停止"), L("点一下就停，明天照常", "One press, back tomorrow", "押すだけで止まり、明日から再開"), set5({ st: "pause" })],
    ["p5-full", L("到了上限", "Limit reached", "上限に到達"), L("只有自己设过上限才会出现；明天接着，不补", "Only if you set a limit. Goes on tomorrow, nothing made up", "上限を決めた場合だけ。明日再開し、補わない"), set5({ st: "full", cap: 60 })],
    ["p5-nous", L("算不出用量", "Use unknown", "使用量が不明"), L("设了上限、模型却不报用量：停下说明，给两条路", "A limit is set but the model reports no use: it stops, says so and offers two ways on", "上限があるのに使用量が報告されない場合。止めて理由と 2 つの選択肢を示す"), set5({ st: "nous", cap: 300 })],
    ["p5-nomodel", L("没有模型", "No model", "モデルなし"), L("说清没在看，当场去选", "Says it isn't looking, and where to choose one", "見ていないことを伝え、その場で選べる"), set5({ st: "nomodel" })],
    ["p5-auto", L("在「自动」里", "In Schedule", "Schedule での表示"), L("和别的自动任务排在一起；没有要说的也写明看过", "Listed with everything else that runs by itself, and says it looked even with nothing to say", "ほかの自動実行と並ぶ。伝えることがなくても、見たことを示す"), () => { F().p5a = "ok"; F().p5ao = 1; one("autos"); }],
    ["p5-run", L("正在看", "Looking now", "確認中"), L("圆里不显示进度，这里看得到、能停", "The circle shows no progress. Here you can see it and stop it", "丸には出さず、ここで確認・停止できる"), () => { F().p5a = "run"; F().p5ao = 1; one("autos"); }],
    ["p5-skip", L("这个项目不看", "Leave a project out", "対象外のプロジェクト"), L("在「自动」里停的只是这个项目，设置里能恢复", "Stopping it in Schedule leaves out this project only. Resume in Settings", "Schedule で止めるとこのプロジェクトだけ対象外。設定で再開"), () => { set5({ no: [L("纸船工作室", "Paper Boat Studio", "紙舟スタジオ")] })(); $("[data-a=p5pj]")?.scrollIntoView({ block: "center" }); }],
    ["p5-split", L("分屏", "Split", "分割"), L("同一个位置，同样的内容", "Same place, same content", "同じ位置・同じ内容"), ring5(["send", "p5gate", "p5sheet"], { split: 1, open: "p5gate" })]
  ] }));

  /* ---- 117-7：开着时有变化就看，点过的跟到底。画法都是上面那些，这里只排出要看的几屏 ---- */
  batch("117-7", () => ({ n: L("有变化就看，跟到底", "Looks on changes, follows through", "変化を見て、最後まで追う"), s: [
    ["p7-skip", L("暂不需要以后", "After Dismiss", "「不要」のあと"), L("原处那行字旁边，撤销之外多一个「明天再说」", "Beside Undo on the result line there is now Ask tomorrow", "結果の行に「元に戻す」と並んで「明日また」"), ring5(["send", "p5gate", "p5sheet"], {}, () => A.c2do(`p5gate|${L("已忽略，没有变化就不再提", "Dismissed until it changes", "変化があるまで出しません")}|1`))],
    ["p7-late", L("明天再说", "Ask tomorrow", "明日また"), L("说清什么时候回来、回来前会先重读；还能撤销", "Says when it returns and that it is read again first. Undo stays", "いつ戻るか、戻す前に読み直すことを示す。元に戻せる"), ring5(["send", "p5gate", "p5sheet"], {}, () => A.p7late("gate"))],
    ["p7-back", L("第二天", "The next day", "翌日"), L("依据还成立才回来，并写明是你昨天留下的；已经改好的就不再出现", "It returns only if it still holds, and says you left it yesterday. Once fixed, it stays away", "まだ当てはまる場合だけ戻り、昨日残したものと示す。直っていれば出ない"), ring5(["send", "p5back"], { open: "p5back" })],
    ["p7-stuck", L("点过的还没办完", "Started, not finished", "始めたまま未完了"), L("当作旧事提醒，按钮是回到原对话，不另开一段", "Raised as unfinished work. The button goes back to that conversation instead of opening another", "未完了の件として知らせる。新しく始めず、元の会話に戻る"), ring5(["send", "p5stuck"], { open: "p5stuck" })],
    ["p7-why", L("为什么没说话", "Why it stayed quiet", "何も言わなかった理由"), L("设置最上面，每个看过的项目一行：没有要紧的变化、你已经在办，或者依据不够", "At the top of settings, one line per project: no changes that matter, already in hand, or not enough to go on", "設定の先頭に、プロジェクトごとに 1 行。大きな変化なし・対応中・根拠不足"), set5({ why: 1 })],
    ["p7-off", L("打开之前", "Before it is on", "オンにする前"), L("什么时候看、会多用模型，都先说清", "When it looks and that it may use more of your model, said up front", "いつ見るか、モデルの使用が増えることを先に伝える"), set5({ on: 0 })],
    ["p7-auto", L("在「自动」里", "In Schedule", "Schedule での表示"), L("时间写成「有变化时」，展开写清 10 分钟和 1 小时", "Listed as On changes. Opened, it states the 10 minutes and the hour", "「変化したとき」と表示。開くと 10 分と 1 時間の条件がわかる"), () => { F().p5a = "ok"; F().p5ao = 1; one("autos"); }]
  ] }));
}
