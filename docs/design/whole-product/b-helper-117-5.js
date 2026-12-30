/* 117-5 主动帮手。取代 117-1 一组里的「主动帮手」「安静准备」五屏。
   首页最后一块虚线：助理看到的，每件一句话；点句子在原处看依据，点「开始办」才动手，点「不用」就不再提。
   没有要说的，首页和平时一样。设置里一页：开关、五类、用量上限、停一天。全部是模拟数据。
   p()：on 打开过；it 首页上有哪几件；why 展开依据的那件；off 关掉的类；n 每天几件；cap 每天的用量上限（0 是不设限，单位千 token）；
   ce 正在改上限；st 今天为什么停着；no 不看的项目；gone 依据已经不在的那件。F().p5c 是点了开始办以后的那段对话 */
{
  const p = () => (F().p5 ||= { on: 1, it: [], why: "", off: [], n: 1, cap: 0, ce: 0, st: "", no: [], gone: "" }), mine5 = () => S.m === "p:me";
  const re = q => { const say = $("#say").value; draw(); if (say) { $("#say").value = say; foot(); } if (q) $(q)?.focus({ preventScroll: true }); };

  /* ---- 五类：开关就是这五份技能自己的状态，关了以后点名还能用 ---- */
  const KIND = () => [
    [L("提前准备", "Get ready ahead", "先回りの準備"), L("快到日子了，要用的东西还缺", "A date is close and something it needs is missing", "期日が近いのに、必要なものがまだない")],
    [L("等人的事", "Waiting on someone", "返事待ち"), L("等得太久，或者会拖住别的事", "It has waited too long, or holds other work back", "待ちすぎているか、ほかの作業が止まる")],
    [L("两边对不上", "Out of step", "食い違い"), L("同一件事，两处写得不一样", "Two places say different things about the same matter", "同じことが 2 か所で違っている")],
    [L("做完核一遍", "Check the result", "終わったら確認"), L("标了完成，结果却找不到", "Marked done, but the result is nowhere to be found", "完了なのに、結果が見つからない")],
    [L("可能用得上", "Might help", "役に立ちそう"), L("新来的东西，正好用在手上的事里", "Something new fits work under way", "新しく届いたものが、進行中の作業に使える")]
  ];
  /* 每件：哪一类、一句话、依据（图标、名字、原话、打开哪里）、点开始办会做什么 */
  const ITEM5 = () => ({
    gate: { k: 2, t: L("志愿者提醒里还写着南门，场地今天已改到东门", "The volunteer reminder still says south gate, but the venue moved it to the east gate today", "ボランティアへの連絡は南門のまま。会場は今日、東門に変更した"), b: [["doc", L("志愿者提醒", "Volunteer reminder", "ボランティアへの連絡"), L("「17:30 在南门集合」", "“Meet at the south gate at 17:30”", "「17:30 に南門に集合」"), "doc:vol"], ["mail", L("场地来信 11:06", "Venue letter, 11:06", "会場からの連絡 11:06"), L("「入口改到东门」", "“Entry moves to the east gate”", "「入口は東門に変わります」"), "src:venue"]], a: L("把提醒改成东门，改完给你看", "change the reminder to the east gate and show you", "連絡を東門に直して見せる") },
    sheet: { k: 0, t: L("明天 14:00 走位，签到表还没有", "The walk-through is tomorrow at 14:00 and there is no sign-in sheet yet", "明日 14:00 に会場リハ。受付表がまだない"), b: [["cal", L("场地走位", "Walk-through", "会場リハ"), L("明天 14:00，要签到", "Tomorrow at 14:00, with sign-in", "明日 14:00、受付あり"), "cal"], ["doc", L("志愿者名单", "Volunteer list", "ボランティア名簿"), L("18 人，没有签到表", "18 people, no sign-in sheet", "18 人、受付表なし"), "doc:vol"]], a: L("照名单起一份签到表", "draft a sign-in sheet from the list", "名簿から受付表の案を作る") },
    photo: { k: 4, t: L("场地新发来的照片，能换掉指引里去年的那张", "The venue's new photo can replace last year's in the entry guide", "会場から届いた写真を、案内の去年の写真と差し替えられる"), b: [["img", L("场地照片", "Venue photo", "会場の写真"), L("昨天收到", "Received yesterday", "昨日受信"), "art:1"], ["doc", L("入场指引", "Entry guide", "入場案内"), L("配图是去年的场地", "Shows last year's venue", "写真が去年の会場"), "doc:guide"]], a: L("换上新照片，旧的留着", "put in the new photo and keep the old one", "新しい写真に替え、古いものは残す") },
    wait: { k: 1, t: L("纸船工作室在等放映会的报名人数，现在已经有了", "Paper Boat Studio is waiting for the screening's signup count, and it is in now", "紙舟スタジオが待っていた上映会の申込数が、もう出ている"), b: [["folder", L("纸船工作室", "Paper Boat Studio", "紙舟スタジオ"), L("「等报名人数，再定印量」，等了 4 天", "“Wait for signups, then set the print run”, 4 days", "「申込数を待って印刷部数を決める」4 日経過"), "home"], ["folder", L("河岸放映会", "Riverside screening", "川辺の上映会"), L("主简报：已报 206 人", "Main brief: 206 signed up", "メインのブリーフ：申込 206 人"), "home"]], a: L("把人数补进那条待办，印多少由你定", "add the count to that to-do and leave the print run to you", "ToDo に人数を書き足す。部数はあなたが決める") }
  });

  /* ---- 首页最后一块：一件一行。没有就不画 ---- */
  const ROW5 = id => {
    const x = ITEM5()[id], on = p().why === id;
    if (p().gone === id) return `<div class="p5i" data-k="${id}"><span class="p5t low" role="status" tabindex="-1">${L("依据的那份提醒已经不在了，这件撤下。", "The reminder this rests on is gone, so this is withdrawn.", "もとになった連絡がなくなったため、取り下げました。")}</span><span class="p5a">${bt(L("知道了", "OK", "了解"), "p5out", id, "s")}</span></div>`;
    return `<div class="p5i" data-k="${id}">${I("spark")}<button class="p5t" data-a="p5why" data-v="${id}" aria-expanded="${on}">${x.t}${I("down")}</button><span class="p5a">${bt(L("开始办", "Start", "始める"), "p5go", id, "s")}${bt(L("不用", "Skip", "いらない"), "p5no", id, "s q")}</span></div>
      <div class="p5w ${on ? "on" : ""}" ${on ? "" : "inert"}><div>${x.b.map(([i, n, q, v]) => `<button class="p5b" data-a="open" data-v="${v}">${I(i)}<span class="b">${n}</span><span class="low el">${q}</span></button>`).join("")}
        <div class="p5f"><span class="low sm">${L(`点开始办，助理会${x.a}。`, `Start has the assistant ${x.a}.`, `「始める」を押すと、アシスタントが${x.a}。`)}</span><span class="sp"></span>${bt(L(`「${KIND()[x.k][0]}」别再提`, `Turn off “${KIND()[x.k][0]}”`, `「${KIND()[x.k][0]}」を止める`), "p5mute", id, "s q")}</div></div></div>`;
  };
  const HOME5 = () => p().on && p().it.length ? `<section class="p5h" data-b="p5" aria-label="${L("助理看到的", "Seen by the assistant", "アシスタントが気づいたこと")}">${p().it.map(ROW5).join("")}</section>` : "";
  { const h0 = REG.home.render; REG.home.render = id => { const h = h0(id); if (!F().p5h) return h; const at = h.lastIndexOf('<section class="h3src"'), cut = at < 0 ? h.lastIndexOf("</div>") : at; return h.slice(0, cut) + HOME5() + h.slice(cut); }; }
  /* 拿掉一件：先淡出，再收；最后一件走了，整块也不在 */
  const leave = (id, then) => { const x = $(`.p5i[data-k="${id}"]`), end = () => { p().it = p().it.filter(k => k !== id); p().why = p().gone = ""; then?.(); }; if (!x || still()) return end(); x.animate([{ opacity: 1 }, { opacity: 0, transform: "translateX(8px)" }], { duration: 160, easing: "ease-out", fill: "forwards" }).onfinish = end; };
  const next5 = () => `.p5t, #h3e`;
  Object.assign(A, {
    p5why: id => { p().why = p().why === id ? "" : id; const x = $(`.p5i[data-k="${id}"]`); $$(".p5t[aria-expanded]").forEach(b => { const on = b.dataset.v === p().why, w = b.closest(".p5i").nextElementSibling; b.setAttribute("aria-expanded", on); w.classList.toggle("on", on); w.inert = !on; }); if (p().why) setTimeout(() => x.nextElementSibling.scrollIntoView({ block: "nearest", behavior: still() ? "auto" : "smooth" }), still() ? 0 : 280); },
    p5no: id => { const was = p().it.slice(); leave(id, () => { re(next5()); toast(L("这件不再提，除非它又变了", "This won't come up again unless it changes", "変化がない限り、もう出しません"), () => { p().it = was; re(`.p5t[data-v="${id}"]`); }); }); },
    p5mute: id => { const k = ITEM5()[id].k, was = { it: p().it.slice(), off: p().off.slice() }; leave(id, () => { p().off.push(k); p().it = p().it.filter(x => ITEM5()[x].k !== k); re(next5()); toast(L(`「${KIND()[k][0]}」关了，设置里能再打开`, `“${KIND()[k][0]}” is off. Turn it on again in Settings`, `「${KIND()[k][0]}」を止めました。設定で再開できます`), () => { Object.assign(p(), was); re(`.p5t[data-v="${id}"]`); }); }); },
    p5out: id => leave(id, () => re(next5())),
    p5go: id => {
      const from = $(`.p5i[data-k="${id}"]`); if (p().lost) { p().lost = 0; p().gone = id; p().why = ""; return re(".p5t[role=status]"); }
      F().p5c = { id, st: "chk", ch: p().ch }; p().ch = 0; transfer(from, "cap", { n: ITEM5()[id].t, i: "spark" }); p().it = p().it.filter(k => k !== id); p().why = ""; S.conv = true; re(); step5();
    },
    p5undo: () => { F().p5c.st = "un"; talk(); toast(L("改回原来的了", "Put back as it was", "元に戻しました"), () => { F().p5c.st = "ok"; talk(); }); }
  });
  const step5 = () => { const c = F().p5c; setTimeout(() => { if (F().p5c === c && c.st === "chk") { c.st = "ok"; if (showing("chat")) draw(); else { foot(); talk(); } } }, still() ? 0 : 1500); };

  /* ---- 点了开始办：一段普通的助理对话。开头写明是从首页哪一句来的，不冒充本人说的话 ---- */
  const DONE5 = c => c.id === "sheet" ? [L("名单和走位的时间都没变，签到表起好了：18 人，留了到场时间和签名两栏。", "The list and the time haven't changed. The sign-in sheet is drafted: 18 people, with arrival time and signature.", "名簿と時刻に変更はありません。受付表の案を作りました：18 人、到着時刻と署名の欄つきです。"), `<button class="p5b" data-a="toast" data-v="${none()}">${I("table")}<span class="b">${L("走位签到表", "Walk-through sign-in", "会場リハの受付表")}</span><span class="low el">${L("新建的表格", "New table", "新しい表")}</span></button>`]
    : c.id === "photo" ? [L("照片还是最新的那张。指引的配图换好了，旧图留在图片里。", "The photo is still the latest. The guide now uses it, and the old one stays in Images.", "写真は最新のままです。案内の写真を差し替え、古いものは画像に残しました。"), `<button class="p5b" data-a="open" data-v="doc:guide">${I("doc")}<span class="b">${L("入场指引", "Entry guide", "入場案内")}</span><span class="low el">${L("换了配图", "New photo", "写真を差し替え")}</span></button>`]
    : c.id === "wait" ? [L("那条待办还开着，报名现在是 206 人。人数补进去了，印多少等你定。", "That to-do is still open, and signups stand at 206. The count is in. The print run is yours to set.", "その ToDo はまだ残っていて、申込は現在 206 人です。人数を書き足しました。部数はお任せします。"), `<button class="p5b" data-a="toast" data-v="${none()}">${I("todo")}<span class="b">${L("定印量", "Set the print run", "印刷部数を決める")}</span><span class="low el">${L("纸船工作室 · 已报 206 人", "Paper Boat Studio · 206 signed up", "紙舟スタジオ · 申込 206 人")}</span></button>`]
    : [L("场地的信还是东门，提醒第 2 段还是南门。改好了：", "The venue's letter still says east, and the reminder's second paragraph still said south. Now fixed:", "会場の連絡は東門のまま、第 2 段落は南門のままでした。直しました："), `<div class="p5d"><p>${L("17:30 在<del>南门</del> <ins>东门</ins>集合，领胸牌和手电。", "Meet at the <del>south gate</del> <ins>east gate</ins> at 17:30 for badges and torches.", "17:30 に<del>南門</del> <ins>東門</ins>に集合し、名札と懐中電灯を受け取ってください。")}</p><div class="fx wrap">${bt(L("打开提醒", "Open it", "開く"), "open", "doc:vol", "s")}${bt(L("撤销", "Undo", "元に戻す"), "p5undo", "", "s q")}</div></div><p class="low sm" style="margin:10px 0 0">${L("这份还没发。要发给 18 位志愿者，跟我说一声，发之前会再问你。", "It hasn't been sent. Say so if it should go to the 18 volunteers, and I'll check with you first.", "まだ送っていません。18 人に送るなら声をかけてください。送る前に確認します。")}</p>`];
  const TALK5 = () => {
    const c = F().p5c, x = ITEM5()[c.id];
    const body = c.st === "chk" ? says(0, `<span class="low" role="status">${L("先核对现在的情况…", "Checking how things stand now…", "今の状況を確認中…")}</span>`)
      : c.ch ? says(0, L("不用改了。你 10 分钟前已经把提醒改成东门，和场地的信一致。", "No change needed. You changed the reminder to the east gate 10 minutes ago, and it matches the venue's letter.", "直す必要はありません。10 分前にあなたが東門に直していて、会場の連絡と一致しています。"), `<button class="p5b" data-a="open" data-v="doc:vol">${I("doc")}<span class="b">${L("志愿者提醒", "Volunteer reminder", "ボランティアへの連絡")}</span><span class="low el">${L("「17:30 在东门集合」", "“Meet at the east gate at 17:30”", "「17:30 に東門に集合」")}</span></button>`)
      : c.st === "un" ? says(0, L("改回南门了。要怎么改，跟我说。", "Back to the south gate. Tell me how you'd like it.", "南門に戻しました。どう直すか教えてください。"))
      : says(0, ...DONE5(c));
    return `<div class="p5fr">${I("spark")}<span><span class="low sm">${L("从首页开始", "Started from Home", "ホームから開始")}</span><br>${x.t}</span></div>${body}`;
  };
  { const c0 = REG.chat.render; REG.chat.render = id => { const x = c0(id); if (!F().p5c) return x; const at = x.indexOf('<div class="th">'); return at < 0 ? x : `${x.slice(0, at)}<div class="th">${TALK5()}${msgs(S.last)}</div></div>`; }; }

  /* ---- 设置：没打开时只有一屏，看得到它会怎么说、会看什么 ---- */
  const num5 = k => L(`${k / 10} 万`, k >= 1000 ? `${k / 1000}M` : `${k}k`, `${k / 10} 万`), CAPS = [0, 100, 300, 1000], capt = k => k ? num5(k) : L("不设限", "No limit", "上限なし");
  const PER = 32, USED = 64, NS = () => [L("1 件", "1", "1 件"), L("3 件", "3", "3 件"), L("5 件", "5", "5 件")];
  const OFF5 = () => `<div class="p5s"><p class="p5big">${L("助理每天替你看一两遍手上的事，有值得说的，就在首页最后放一句。", "Once or twice a day the assistant looks over your work. If something is worth saying, it leaves a line at the end of Home.", "アシスタントが 1 日に 1、2 回、手元の作業に目を通します。伝えることがあれば、ホームの最後に 1 行置きます。")}</p>
    <div class="p5h ex" aria-label="${L("例子", "Example", "例")}" inert><div class="p5i">${I("spark")}<span class="p5t">${ITEM5().gate.t}</span><span class="p5a">${bt(L("开始办", "Start", "始める"), "", "", "s")}${bt(L("不用", "Skip", "いらない"), "", "", "s q")}</span></div></div>
    <ul class="p5l"><li>${L("只看你当天打开过的项目，读得到的和助理平时一样", "Only projects you opened that day, and only what the assistant can already read", "その日に開いたプロジェクトだけ。読めるのはふだんのアシスタントと同じ範囲")}</li><li>${L("只读，也不上网查。你点了「开始办」，它才动手", "Read-only, with no web searches. It acts only after you press Start", "読むだけで、ウェブ検索もしない。「始める」を押すまで何もしない")}</li><li>${L("不弹通知，不加角标；没有要说的，就什么都不出现", "No pop-ups, no badges. With nothing to say, nothing appears", "通知もバッジもなし。伝えることがなければ何も出ない")}</li><li>${L("会用你的模型。默认不设上限，打开后能设", "It uses your model, with no limit unless you set one", "お使いのモデルを使用。上限は初期設定ではなし、あとで設定できる")}</li></ul>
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
  SET.helper = () => {
    if (!p().on) return OFF5();
    const s = p().st, dim = s === "nomodel";
    return `<div class="p5s">${STOP5()}<div class="set"><div class="p5hd"><span style="flex:1">${dim ? L("今天还没看过", "It hasn't looked today", "今日はまだ見ていません") : p().quiet ? L("今天还没看过。下次打开项目时开始", "It hasn't looked today. It starts the next time you open a project", "今日はまだ見ていません。次にプロジェクトを開いたときから始めます") : L("今天看过 2 个项目，说了 1 件", "Looked at 2 projects today and left 1 line", "今日は 2 件のプロジェクトを確認し、1 件伝えました")}</span>${sw(1, "p5off", "", L("主动帮手", "Proactive help", "先回りの手伝い"))}</div></div>
      <div class="h2">${L("说哪些", "What to bring up", "伝えること")}<span class="low sm" style="font-weight:400;letter-spacing:0">${L("关掉的，你点名时还能用", "Ones you turn off still work when you ask by name", "オフにしても、名前を挙げて頼めば使えます")}</span></div><div class="set">${KIND().map(([n, d], i) => line(`<span class="b">${n}</span><br><span class="low sm">${d}</span>`, sw(!p().off.includes(i), "p5k", i, n))).join("")}</div>
      <div class="h2">${L("说多少、用多少", "How much", "量と使用量")}</div><div class="set">${line(L("每天最多说几件", "Most lines a day", "1 日に伝える件数"), `<button class="tok" data-a="p5n" aria-label="${L("每天最多", "At most", "最大")} ${NS()[p().n]}">${NS()[p().n]}</button>`)}<div class="p5cl"><span style="flex:1">${L("每天最多用多少模型", "Most model use a day", "1 日に使うモデルの量")}<br><span class="low sm num">${dim ? L("看一遍大约 3 万 token", "One look takes about 30k tokens", "1 回でおよそ 3 万トークン") : L(`今天用了 ${USED / 10} 万 token，看一遍约 ${PER / 10} 万`, `${USED}k tokens today, about ${PER}k per look`, `今日は ${USED / 10} 万トークン、1 回あたり約 ${PER / 10} 万`)}</span></span><button class="tok" id="p5cb" data-a="p5cap" aria-expanded="${!!p().ce}">${capt(p().cap)}</button></div>${p().ce ? CAP5() : ""}</div>
      <div class="h2">${L("什么时候不看", "When not to look", "見ないとき")}</div><div class="set">${line(`${L("安静时段", "Quiet hours", "静かにする時間")}<br><span class="low sm num">${L("22:00 到 08:00，和通知用同一个设置", "22:00 to 08:00, the same setting as notifications", "22:00〜08:00。通知と同じ設定")}</span>`, `<button class="b4lk" data-a="open" data-v="set:notify">${L("去改", "Change", "変更")}</button>`)}${line(L("今天先不看", "Not today", "今日はやめておく"), s === "pause" ? `<span class="low sm">${L("停着", "Paused", "停止中")}</span>` : bt(L("停到今天结束", "Pause for today", "今日は止める"), "p5st", "pause", "s"))}${p().no.map(n => line(`${n}<br><span class="low sm">${L("这个项目不看", "Not looked at", "このプロジェクトは見ない")}</span>`, bt(L("恢复", "Resume", "再開"), "p5pj", n, "s"))).join("")}</div></div>`;
  };
  Object.assign(A, {
    p5on: () => { p().on = 1; p().quiet = 1; re(".sw");  },
    p5off: () => { p().on = 0; re("[data-a=p5on]"); toast(L("关了，首页那几句也撤下了", "Off. Its lines on Home are gone too", "オフにしました。ホームの行も消えます"), () => { p().on = 1; re(".sw"); }); },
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
    const r = `<div class="h2">${L("打开项目后", "After you open the project", "プロジェクトを開いたあと")}</div><div class="b4is"><button class="b4i au ${off ? "low" : ""}" data-a="set" data-v="p5ao=!" aria-expanded="${!!on}"><span class="b4id num">${off ? L("已停用", "Off", "停止中") : s === "run" ? L("现在", "Now", "実行中") : L("每天两遍内", "Up to twice", "1 日 2 回まで")}</span><span class="nm b4an">${L("看一遍手上的事", "Look over the work here", "手元の作業を確認")}</span><span class="low sm hidn">${off ? "" : s === "run" ? L("正在看", "Looking", "確認中") : L("14:05 没有要说的", "14:05, nothing to say", "14:05 伝えることなし")}</span><span class="b4wh low sm hidn">${I("spark")}${L("助理", "Assistant", "アシスタント")}</span></button>${on ? `<div class="b4ao"><p class="low">${L("当天第一次打开这个项目后看一遍；隔 4 小时以上又有变化，再看一遍。只读。", "Looks once after you first open this project each day, and again if things changed more than 4 hours later. Read-only.", "その日に初めて開いたあとに 1 回、4 時間以上たって変化があればもう 1 回。読むだけです。")}</p><div class="fx wrap">${bt(L("主动帮手的设置", "Proactive help settings", "先回りの手伝いの設定"), "open", "set:helper", "s")}${off ? bt(L("恢复", "Resume", "再開"), "p5ax", "", "s q") : s === "run" ? bt(L("停下这一遍", "Stop this one", "今回を止める"), "p5ax", "halt", "s q") : bt(L("这个项目不看", "Not this project", "このプロジェクトは見ない"), "p5ax", "off", "s q")}</div></div>` : ""}</div>`;
    A.p5ax = v => { F().p5a = v === "off" ? "off" : "ok"; p().no = v === "off" ? [here] : []; re(".b4i.au"); if (v === "off") toast(L("这个项目不看了，别的项目照常", "This project is left out. Others go on", "このプロジェクトは対象外にしました。ほかはそのままです"), () => A.p5ax("")); if (v === "halt") toast(L("停下了，今天还会再看一遍", "Stopped. It may look once more today", "止めました。今日はあと 1 回見ることがあります")); };
    const at = h.search(/<h2|<div class="h2"/); return (h.slice(0, at) + r + h.slice(at)).replace('<span class="num">3</span>', '<span class="num">4</span>');
  }; }

  /* ---- 屏 ---- */
  { const t0 = A.topic; A.topic = i => { Object.assign(F(), { p5: null, p5h: 0, p5c: null, p5a: "", p5ao: "" }); t0(i); }; }
  const set5 = (o = {}) => () => { F().p5 = null; Object.assign(p(), o); one("set:helper"); };
  const home5 = (it, o = {}, then) => () => { const m = o.m || "p:river"; F().p5 = null; TOPICS().find(t => t.id === (m === "p:me" ? "hm-me" : "hm")).run(); if (F().h3) F().h3.edit = 0; Object.assign(p(), { it, ...o }); F().p5h = 1; if (o.split) at([[["home"], "home"], [["doc:guide"], "doc:guide"]], { ratio: Math.min(.58, 600 / Math.max(1, W() - 10)) }); else draw(); $(it.length ? ".p5h" : ".h3src")?.scrollIntoView({ block: "center" }); then?.(); };
  const go5 = (id, o = {}) => home5([id], o, () => { F().p5c = { id, st: "ok", ch: o.ch }; p().it = []; S.conv = true; draw(); });
  batch("117-5", () => ({ n: L("主动帮手", "Proactive help", "先回りの手伝い"), s: [
    ["p5-off", L("第一次打开", "Before it is on", "はじめて開く"), L("默认关。看得到它会怎么说、会看什么，一屏说完", "Off by default. How it speaks and what it reads, on one screen", "初期はオフ。どう伝え、何を見るかを 1 画面で"), set5({ on: 0 })],
    ["p5-one", L("首页有一件", "One line on Home", "ホームに 1 件"), L("虚线的一行，在首页最后。点句子看依据，点「开始办」才动手", "One dashed row at the end of Home. Press the line for the reason, Start to act", "ホームの最後に点線の 1 行。文を押すと理由、「始める」で実行"), home5(["gate"])],
    ["p5-why", L("为什么说这个", "Why it says so", "理由"), L("在原处展开：两边的原话都能点开，写明点了会做什么；嫌烦就关掉这一类", "Opens in place: both sources, what Start does, and a way to turn this kind off", "その場で開く。両方の原文、「始める」の内容、この種類を止めるボタン"), home5(["gate"], { why: "gate" })],
    ["p5-three", L("一天最多三件", "Three at most", "最大 3 件"), L("同一块里排着，不多出框；点「不用」就走，能撤销", "In the same block with no extra boxes. Skip removes one, with undo", "同じ枠の中に並ぶ。「いらない」で消え、元に戻せる"), home5(["gate", "sheet", "photo"])],
    ["p5-none", L("没有要说的", "Nothing to say", "伝えることなし"), L("首页和平时一样，不写「一切正常」", "Home looks as it always does, with no all-clear message", "ホームはいつもどおり。「問題なし」とも書かない"), home5([])],
    ["p5-start", L("点了开始办", "After Start", "「始める」のあと"), L("开一段普通对话，先核对再改，改完能撤销；要往外发的另外问", "An ordinary conversation: checks first, then changes, with undo. Sending is asked separately", "ふつうの会話で、確認してから変更。元に戻せる。送信は別に確認"), go5("gate")],
    ["p5-changed", L("已经不用办了", "No longer needed", "もう不要"), L("看完以后你自己改过，它核对出来就不动", "You fixed it yourself meanwhile, so it leaves things alone", "その間に自分で直していれば、何も変えない"), go5("gate", { ch: 1 })],
    ["p5-gone", L("依据不在了", "Its source is gone", "もとがなくなった"), L("那份东西删了，点开始办就在原处说一句，撤下", "The thing it rests on was deleted. It says so in place and withdraws", "もとの文書が削除されていれば、その場で伝えて取り下げる"), home5(["gate"], { gone: "gate" })],
    ["p5-me", L("个人空间", "Personal space", "個人スペース"), L("只看勾选的项目的概况，说项目之间的事", "Only overviews of the projects you ticked, for things between them", "選んだプロジェクトの概要だけ。プロジェクト間のことを伝える"), home5(["wait"], { m: "p:me", why: "wait" })],
    ["p5-set", L("设置", "Settings", "設定"), L("最上面写今天看过没有；五类各自能关；用量默认不设限", "Says whether it looked today. Five kinds, each with a switch. No use limit by default", "今日見たかを最初に表示。5 種類は個別に切り替え。使用量は上限なし"), set5({})],
    ["p5-cap", L("设个用量上限", "Set a limit", "上限を決める"), L("写明今天用了多少、看一遍要多少，方便估；能自己填", "Shows today's use and what one look costs. Type your own", "今日の使用量と 1 回分の目安を表示。自分で入力もできる"), () => { set5({ ce: 1 })(); $(".p5cp")?.scrollIntoView({ block: "center" }); }],
    ["p5-pause", L("停一天", "Paused for today", "今日は停止"), L("点一下就停，明天照常", "One press, back tomorrow", "押すだけで止まり、明日から再開"), set5({ st: "pause" })],
    ["p5-full", L("到了上限", "Limit reached", "上限に到達"), L("只有自己设过上限才会出现；明天接着，不补", "Only if you set a limit. Goes on tomorrow, nothing made up", "上限を決めた場合だけ。明日再開し、補わない"), set5({ st: "full", cap: 60 })],
    ["p5-nous", L("算不出用量", "Use unknown", "使用量が不明"), L("设了上限、模型却不报用量：停下说明，给两条路", "A limit is set but the model reports no use: it stops, says so and offers two ways on", "上限があるのに使用量が報告されない場合。止めて理由と 2 つの選択肢を示す"), set5({ st: "nous", cap: 300 })],
    ["p5-nomodel", L("没有模型", "No model", "モデルなし"), L("说清没在看，当场去选", "Says it isn't looking, and where to choose one", "見ていないことを伝え、その場で選べる"), set5({ st: "nomodel" })],
    ["p5-auto", L("在「自动」里", "In Schedule", "Schedule での表示"), L("和别的自动任务排在一起；没有要说的也写明看过", "Listed with everything else that runs by itself, and says it looked even with nothing to say", "ほかの自動実行と並ぶ。伝えることがなくても、見たことを示す"), () => { F().p5a = "ok"; F().p5ao = 1; one("autos"); }],
    ["p5-run", L("正在看", "Looking now", "確認中"), L("首页不显示进度，这里看得到、能停", "Home shows no progress. Here you can see it and stop it", "ホームには出さず、ここで確認・停止できる"), () => { F().p5a = "run"; F().p5ao = 1; one("autos"); }],
    ["p5-skip", L("这个项目不看", "Leave a project out", "対象外のプロジェクト"), L("在「自动」里停的只是这个项目，设置里能恢复", "Stopping it in Schedule leaves out this project only. Resume in Settings", "Schedule で止めるとこのプロジェクトだけ対象外。設定で再開"), () => { set5({ no: [L("纸船工作室", "Paper Boat Studio", "紙舟スタジオ")] })(); $("[data-a=p5pj]")?.scrollIntoView({ block: "center" }); }],
    ["p5-split", L("分屏", "Split", "分割"), L("窄的时候，按钮落到句子下面，句子不截断", "When narrow, buttons move under the line and nothing is cut", "狭いときはボタンが文の下に。文は省略しない"), home5(["gate", "sheet"], { split: 1 })]
  ] }));
}
