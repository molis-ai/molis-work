/* 117-1 个人助理：从 12-14 的初版接着细化（改了什么、为什么写在 README「117-1 怎么做」）。
   助理团、每步先问我、一直办到完、在别处继续、认识你、定时简报、主动帮手、安静准备、终端。全部是模拟数据。 */

/* ---- 每步先问我：和别处的待确认是同一种卡；框里的状态圆也算它，任务板上那一件是橙点 ---- */
DEC.push({
  id: "step", i: "spark", when: () => !!F().ask, open: "doc:guide",
  from: () => L("下一步 · 周六入场指引", "Next step · Saturday entry guide", "次のステップ · 土曜の入場案内"),
  q: () => L("下一步写志愿者提醒，现在写吗？", "Next is the volunteer reminder. Write it now?", "次はボランティアへのリマインダーです。今書きますか？"),
  body: () => `<p class="low" style="margin-top:4px">${L("编辑起一条给 18 位志愿者的短信草稿，只起稿，不发出。", "The editor drafts a text to the 18 volunteers. A draft only, nothing is sent.", "編集担当が 18 人のボランティア宛てのメッセージを下書きします。下書きだけで、送信はしません。")}</p>`,
  opts: [
    { t: () => L("写吧", "Go on", "書いて"), then: () => L("编辑在写了", "The editor is writing", "編集担当が書いています") },
    { t: () => L("先不写", "Hold it", "今はやめる"), then: () => L("先放着，在任务板上等你", "On hold, waiting on the task board", "保留しました。タスクボードで待っています") },
    { t: () => L("后面不用问了", "Stop asking", "もう聞かなくていい"), s: () => L("这件事接着办到底；要发出去的照样先问", "It runs to the end. Anything sent out still asks first", "最後まで進めます。外に送るものは引き続き先に確認します") }
  ]
});
/* 「后面不用问了」是把开关关掉，撤销就是开回来 */
{ const d0 = decide; decide = (id, i) => { if (id !== "step" || i !== 2) return d0(id, i); F().ask = false; if (S.pop === "card") { S.wq = S.wq.filter(x => x !== "step"); S.wi = Math.min(S.wi, S.wq.length); } all(); toast(L("这条对话不再每步问你", "No more step-by-step questions here", "この会話では毎回の確認をやめました"), () => { F().ask = true; all(); }); }; }
const STEP = () => {
  if (S.done.step === 1) return `<div class="stop">${I("clock")}<span>${L("志愿者提醒先放着，在任务板上等你", "The volunteer reminder is on hold, waiting on the task board", "リマインダーは保留中で、タスクボードで待っています")}</span>${bt(L("现在写", "Write it now", "今書く"), "undec", "step", "s q")}</div>`;
  if (isDone("step")) return "";
  const d = DEC.find(x => x.id === "step");
  return `<div class="card" data-ask="g3" style="margin:4px 0 20px"><div class="org">${I("spark")}${L("每步先问我", "Ask at each step", "ステップごとに確認")}</div><div class="q" style="margin-top:6px">${d.q()}</div>${d.body()}<div class="fx wrap" style="margin-top:14px">${d.opts.map((o, i) => bt(`${o.t()}<kbd>${i + 1}</kbd>`, "decide", "step|" + i, ["p", "", "q"][i])).join("")}</div></div>`;
};

/* 对话里露着这张卡、没在打字时，按 1、2、3 直接答 */
document.addEventListener("keydown", e => { if (S.pop || e.target.closest?.("input,textarea,[contenteditable=true]") || e.metaKey || e.ctrlKey || e.altKey || !/^[1-3]$/.test(e.key) || !F().ask || isDone("step") || !$('#cv:not([hidden]) [data-ask="g3"]')) return; e.preventDefault(); decide("step", +e.key - 1); });

/* ---- 一直办到完：先写清什么算完，再自己往前走；在等别人不算卡住；办到了问收不收 ---- */
const GOAL = () => F().gt || L("指引发出，18 位志愿者都回了", "The guide is out and all 18 volunteers replied", "案内を送り、ボランティア 18 人全員から返事が来ている");
/* 进度条在对话顶上；写条件和收货这两张卡长在对话最后，就在眼前 */
const GOALBOX = () => (["set", "done"].includes(F().gs) ? "" : GOALCARD());
const GOALEND = () => (F().ag && ["set", "done"].includes(F().gs) ? GOALCARD() : "");
const GOALCARD = () => {
  const g = F().gs || "", org = `<div class="org">${I("flag")}${L("一直办到完", "Run until done", "最後まで進める")}</div>`;
  if (g === "set") return `<div class="card" data-ask="goal" style="margin:10px 0 4px">${org}<div class="q" style="margin:6px 0 10px">${L("办到这样才算完：", "Done means:", "完了の条件：")}</div><input class="tx" id="glx" value="${esc(GOAL())}" aria-label="${L("办到这样才算完", "Done means", "完了の条件")}"><p class="low sm" style="margin-top:10px">${L("按这条对话的任务板来算。要你定的、要发出去的，照样先问你。", "Checked against this conversation's task board. Anything that needs you, or goes out, still asks first.", "この会話のタスクボードで確かめます。あなたの判断が要るものや外に送るものは、引き続き先に確認します。")}</p><div class="fx" style="margin-top:14px">${bt(L("就这样开始", "Start", "この条件で始める"), "goalgo", "", "p")}${bt(L("先不用", "Not now", "今はいい"), "goalno", "", "q")}</div></div>`;
  if (g === "done") return `<div class="card" data-ask="goal" style="margin:10px 0 4px">${org}<div class="q" style="margin-top:6px">${L("办到了，收下吗？", "Done. Accept it?", "完了しました。受け取りますか？")}</div><div class="bd" style="margin:10px 0 14px">${cell("ok", L("指引发出了", "The guide went out", "案内を送った"), null)}${cell("ok", L("18 位志愿者都回了", "All 18 volunteers replied", "18 人全員から返事が来た"), null)}</div><div class="fx wrap">${bt(L("收下", "Accept", "受け取る"), "goalok", "", "p")}${bt(L("还差一点", "Not quite", "まだ足りない"), "goalmore", "", "")}</div></div>`;
  const w = g === "wait", n = w ? 3 : 2;
  return `<div class="box" style="margin-bottom:18px"><div class="fx"><span class="b">${L("办到这样才算完", "Done means", "完了の条件")}</span><span class="el">${esc(GOAL())}</span><span class="sp"></span><span class="num b">${n}/4</span>${bt(L("停下", "Stop", "止める"), "goalstop", "", "s q")}</div><div class="bar" style="margin:8px 0 0"><i style="width:${n * 25}%"></i></div><div class="low sm" style="margin-top:9px;display:flex;gap:8px;align-items:center">${w ? I("clock") + L("在等 2 位志愿者回复。回了就接着办，不用盯着。", "Waiting on 2 volunteers. It carries on when they reply, no need to watch.", "ボランティア 2 人の返事待ちです。返事が来たら続けるので、見張らなくて大丈夫です。") : L("自己接着办；要你定的先问你。", "Carrying on by itself, and asking when it needs you.", "自分で進めます。あなたの判断が要るときは先に聞きます。")}</div></div>`;
};
Object.assign(A, {
  goalgo: () => { const v = $("#glx")?.value.trim(); if (v) F().gt = v; F().gs = ""; draw(); toast(L("开始了，办到了会问你收不收", "Started. It will ask you to accept when done", "始めました。完了したら受け取るか確認します")); },
  goalno: () => { F().ag = false; F().gs = ""; draw(); },
  goalstop: () => { F().ag = false; draw(); toast(L("停下了，办到一半的都留着", "Stopped. What is done stays", "止めました。途中までの分は残っています"), () => { F().ag = true; draw(); }); },
  goalok: () => { F().ag = false; F().gs = ""; draw(); toast(L("收下了，这件事办完了", "Accepted. This one is done", "受け取りました。この件は完了です")); },
  goalmore: () => { type(L("还差：", "Still missing: ", "まだ足りないのは：")); }
});
/* 右边「信息」里打开「一直办到完」，先写清什么算完；打开「每步先问我」，从眼前这一步问起 */
{ const s0 = A.set; A.set = v => { if (v === "ag=!" && !F().ag) F().gs = "set"; if (v === "ask=!" && !F().ask) delete S.done.step; s0(v); }; }

/* ---- 在别处打开或继续：插件自己声明能接什么，每个能接的一个按钮，字是插件给的 ---- */
POPS.cont = () => ({ at: "#contb", w: 340, right: 1, h: `${gh(L("打开", "Open", "開く"))}${rw({ i: "doc", n: L("在 Pages 里打开", "Open in Pages", "Pages で開く"), r: L("志愿者提醒", "Volunteer reminder", "ボランティアへのリマインダー"), a: "cont", v: "open" })}${gh(L("请它办一部分", "Have it do a part", "一部を任せる"))}${rw({ i: "code", n: L("让 Coding 改报名页", "Have Coding change the signup page", "申込ページの修正を Coding に任せる"), r: L("这里接着跟", "followed from here", "ここで追う"), a: "cont", v: "part" })}${gh(L("整件交给它", "Hand it all over", "まるごと任せる"))}${rw({ i: "code", n: L("在 Coding 里继续", "Continue in Coding", "Coding で続ける"), r: L("整件交过去", "the whole thing", "まるごと"), a: "cont", v: "whole" })}<p class="low xs" style="margin:8px 10px 6px;line-height:1.6">${L("整件交过去时，带上目标、最新的纠正和 2 份资料。Coding 接下了才算交出去。", "Handing it all over carries the goal, the latest corrections and 2 materials. It only counts once Coding accepts.", "まるごと任せるときは、目標、最新の修正、資料 2 件を渡します。Coding が受け取った時点で引き継ぎ完了です。")}</p>` });
A.cont = v => {
  S.pop = null; if (v === "open") return open("doc:vol");
  if (v === "part") { F().cont = "part"; draw(); return; }
  F().cont = "go"; draw(); setTimeout(() => { if (F().cont === "go") { F().cont = "ok"; draw(); } }, still() ? 0 : 900);
};
const CONT = () => GOALEND() + (({
  part: () => `<div class="stop" style="margin-top:6px">${I("code")}<span>${L("报名页交给 Coding 改了，这里接着跟，进展看任务板。", "Coding is changing the signup page. It is still followed here, on the task board.", "申込ページの修正を Coding に任せました。ここで引き続き追い、進み具合はタスクボードで見られます。")}</span></div>`,
  go: () => `<div class="stop" style="margin-top:6px">${st("run")}<span>${L("Coding 在接…", "Coding is taking it…", "Coding が受け取っています…")}</span></div>`,
  ok: () => `<div class="box fx wrap" style="margin-top:8px;gap:10px">${I("code")}<span style="flex:1;min-width:200px">${L("交给 Coding 继续了。这条对话留着，回来还能接着说。", "Handed to Coding. This conversation stays, so you can come back to it.", "Coding に引き継ぎました。この会話は残るので、戻って続けられます。")}</span>${bt(L("打开 Coding", "Open Coding", "Coding を開く"), "open", "code:signup", "s")}</div>`,
  fail: () => `<div class="card" style="margin-top:8px"><div class="q">${L("Coding 没接成", "Coding couldn't take it", "Coding が受け取れませんでした")}</div><p class="low" style="margin-top:4px">${L("这个项目还没给 Coding 文件夹。事情还在这里，照常办。", "This project hasn't given Coding a folder. The work stays here and carries on.", "このプロジェクトはまだ Coding にフォルダを渡していません。作業はここで続きます。")}</p><div class="fx wrap" style="margin-top:14px">${bt(L("给它一个文件夹", "Give it a folder", "フォルダを渡す"), "contdir", "", "p")}${bt(L("留在这里", "Keep it here", "ここで続ける"), "set", "cont=", "q")}</div></div>`
})[F().cont || ""]?.() || "");
A.contdir = () => { F().cont = "go"; draw(); toast(L("给了 ~/riverside/web，再交一次", "Gave it ~/riverside/web, handing over again", "~/riverside/web を渡して、もう一度引き継ぎます")); setTimeout(() => { if (F().cont === "go") { F().cont = "ok"; draw(); } }, still() ? 0 : 900); };

/* ---- 认识你：三问，随时跳过，答完是三条记忆；每周问一句近况是另开的 ---- */
const KQ = () => [
  [L("平时主要忙什么？", "What keeps you busy?", "ふだん主に何をしていますか？"), [L("办活动", "Events", "イベント運営"), L("写东西", "Writing", "執筆"), L("写代码", "Code", "開発"), L("带团队", "Leading a team", "チームのまとめ役")]],
  [L("帮你写东西时，什么口气？", "What tone when writing for you?", "代わりに書くときの口調は？"), [L("短、直接", "Short and direct", "短く率直に"), L("客气一点", "A little warmer", "少していねいに"), L("看场合", "Depends", "場面に合わせて")]],
  [L("什么时候别打扰？", "When should we stay quiet?", "邪魔しないでほしいのは？"), [L("晚上十点以后", "After 10 pm", "夜 10 時以降"), L("上午", "Mornings", "午前中"), L("都行", "Any time is fine", "いつでもいい")]]
];
SET.know = () => {
  const n = +(F().kn || 0), Q = KQ();
  if (n >= 3) {
    const got = Q.map((q, i) => F()["ka" + i]).filter(Boolean);
    return `<div class="box"><div class="b">${got.length ? L(`记成了 ${got.length} 条`, `Saved as ${got.length} ${got.length > 1 ? "memories" : "memory"}`, `${got.length} 件の記憶にしました`) : L("什么也没记", "Nothing saved", "何も記録していません")}</div><div style="margin:6px 0 12px">${got.map(x => `<div class="rw">${st("ok")}<span class="nm">${x}</span></div>`).join("") || `<p class="low">${L("想好了随时再来。", "Come back any time.", "いつでもどうぞ。")}</p>`}</div>${got.length ? bt(L("去看看", "See them", "見る"), "open", "memory", "s") : ""} ${bt(L("重新回答", "Start over", "答え直す"), "set", "kn=0", "s q")}</div><div class="set" style="margin-top:18px">${line(`${L("每周一问一句近况", "Ask about my week every Monday", "毎週月曜に近況をひとこと聞く")}<br><span class="low sm">${L("答了就更新这几条，不答就不变。", "An answer updates these. No answer, no change.", "答えればこの内容を更新し、答えなければそのままです。")}</span>`, SW("kw", L("每周一问一句近况", "Ask about my week every Monday", "毎週月曜に近況をひとこと聞く")))}</div>`;
  }
  const [q, o] = Q[n];
  return `<div class="card" style="padding:26px 28px"><div class="low sm num">${n + 1} / 3</div><div class="b" style="font-size:20px;margin:6px 0 16px">${q}</div><div class="fx wrap">${o.map((x, i) => bt(`${x}<kbd>${i + 1}</kbd>`, "know", x, F()["ka" + n] === x ? "p" : "")).join("")}</div><div class="fx" style="margin-top:22px">${n ? bt(L("上一问", "Back", "前へ"), "set", "kn=" + (n - 1), "s q") : ""}<span class="sp"></span>${bt(L("跳过这问", "Skip this one", "この質問は飛ばす"), "know", "", "s q")}${bt(L("以后再说", "Later", "あとで"), "set", "kn=3", "s q")}</div></div><p class="low sm" style="margin-top:12px">${L("答的会记进「记忆」，随时能改、能忘。不答也照样能用。", "Answers go to Memory, where you can change or forget them. Everything works without them.", "答えは「記憶」に入り、いつでも直したり消したりできます。答えなくても使えます。")}</p>`;
};
A.know = v => { F()["ka" + (F().kn || 0)] = v || ""; F().kn = +(F().kn || 0) + 1; draw(); };
/* 在「认识你」那一页，按 1～4 直接选 */
document.addEventListener("keydown", e => { if (e.target.closest?.("input,textarea,[contenteditable=true]") || e.metaKey || e.ctrlKey || e.altKey) return; const p = S.p[S.fp]?.cur, n = +(F().kn || 0); if (p !== "set:know" || n >= 3) return; const o = KQ()[n][1][+e.key - 1]; if (o) { e.preventDefault(); A.know(o); } });

/* ---- 定时简报：默认没有，一句话定节奏；范围、从哪里看、到点提醒；错过不补 ---- */
SET.brief = () => {
  const me = F().bs === "me", off = F().brief ? "" : "opacity:.45;pointer-events:none", src = me
    ? [[L("灵光", "Ideas", "ひらめき"), st("ok")], ["Pages", st("ok")], [L("待办", "To-dos", "ToDo"), st("ok")]]
    : [[L("日历", "Calendar", "カレンダー"), st("ok")], [L("待办", "To-dos", "ToDo"), st("ok")], [L("云端资料", "Cloud files", "クラウドの資料"), F().cloud ? st("ok") : `<span style="color:var(--bad)" class="sm">${L("授权过期", "expired", "期限切れ")}</span>${bt(L("重新连接", "Reconnect", "再接続"), "cloud", "", "s")}`], ["Goals", `<span class="low sm">${L("没装，不读", "not installed", "未導入")}</span>`]];
  return `<div class="set">${line(L("你开了才有，平时不会出现", "It only exists if you turn it on", "オンにしたときだけ届きます"), SW("brief", L("定时简报", "Scheduled brief", "定時ブリーフ")))}</div><div style="${off}"><p class="say" style="margin:24px 0">${L(`每个${tok("b1", ["工作日", "星期一", "月初"])} ${tok("b2", ["08:30", "18:00", "21:00"])}，把${tok("b3", ["我选的几件事", "待确认的", "所有的变化"])}写成${tok("b4", ["三句话", "一页", "一段语音稿"])}，放在${tok("b5", ["简报页", "置物架", "项目首页"])}。`, `Every ${tok("b1", ["weekday", "Monday", "month"])} at ${tok("b2", ["08:30", "18:00", "21:00"])}, put ${tok("b3", ["the matters I chose", "what needs confirming", "everything that changed"])} into ${tok("b4", ["three sentences", "one page", "a voice script"])} on ${tok("b5", ["the brief page", "the Shelf", "the project home"])}.`, `${tok("b1", ["平日", "毎週月曜", "毎月初め"])}の ${tok("b2", ["08:30", "18:00", "21:00"])} に、${tok("b3", ["選んだ件", "確認待ちのもの", "変わったこと全部"])}を${tok("b4", ["3 文", "1 ページ", "読み上げ原稿"])}にまとめて、${tok("b5", ["ブリーフページ", "シェルフ", "プロジェクトホーム"])}に置く。`)}</p>
    <div class="h2">${L("范围", "Scope", "範囲")}<span class="sp"></span>${seg(me ? "me" : "", [["", L("这个项目", "This project", "このプロジェクト")], ["me", L("个人空间", "Personal space", "個人スペース")]], "bs")}</div>${me ? `<div class="set">${line(L("纸船工作室的概况", "Paper Boat Studio overview", "紙舟スタジオの概要"), SW("bp1", L("纸船工作室", "Paper Boat Studio", "紙舟スタジオ")))}${line(L("河岸放映会的概况", "Riverside screening overview", "川辺の上映会の概要"), SW("bp2", L("河岸放映会", "Riverside screening", "川辺の上映会")))}</div><p class="low sm" style="margin-top:10px">${L("只看概况，不读正文。在个人空间的设置里也能改。", "Overviews only, never the contents. Also in the personal space's settings.", "概要だけで、本文は読みません。個人スペースの設定でも変えられます。")}</p>` : ""}
    <div class="h2">${L("从哪里看", "Reads from", "読む場所")}</div><div class="set">${src.map(([a, b]) => line(a, b)).join("")}</div>
    <div class="h2">${L("写好以后", "When it's ready", "できたら")}</div><div class="set">${line(L("在通知里说一声", "Tell me in notifications", "通知で知らせる"), SW("bn", L("在通知里说一声", "Tell me in notifications", "通知で知らせる")))}</div>
    <p class="low sm" style="margin-top:12px">${L("断开的那段空着。电脑没开就跳过，不补写，下一次照常。", "A disconnected part stays empty. If the computer is off, that one is skipped, not made up later, and the next one comes as usual.", "つながらない部分は空けます。パソコンが切れていた回は飛ばし、あとから作りません。次回はいつもどおりです。")}</p></div>`;
};
A.bs = v => { F().bs = v; draw(); };
REG["doc:brief"] = {
  meta: () => ({ t: L("工作日简报", "Weekday brief", "平日のブリーフ"), i: "doc", sub: L("周五 08:30 · 在简报页", "Friday 08:30 · on the brief page", "金曜 08:30 · ブリーフページ") }),
  render: id => `${hd(id, bt(I("gear") + L("改节奏", "Change it", "頻度を変える"), "open", "set:brief", "s q"))}<div class="sc"><article class="doc"><h1>${L("工作日简报", "Weekday brief", "平日のブリーフ")}</h1>${F().bq
    ? `<p>${L("周四 08:30 以来，你选的几件事都没有变化。", "Nothing changed in the matters you chose since Thursday 08:30.", "木曜 08:30 以降、選んだ件に変化はありません。")}</p></article>${rw({ i: "doc", n: L("上一份：周四的简报", "Previous: Thursday's brief", "前回：木曜のブリーフ"), a: "toast", v: none() })}`
    : `<p>${L("场地把开门提前到 18:30，从东门进。", "The venue moved doors to 18:30, by the east gate.", "会場は開場を 18:30 に早め、東門からの入場になりました。")}${src(1, "src:venue")}</p><p>${L("报名到了 206 人，黄昏场只剩 12 个位子。", "Signups reached 206, and the dusk show has 12 seats left.", "申込は 206 人に達し、夕暮れの回は残り 12 席です。")}</p><p>${L("露台借用还没回信，第 3 天了。", "No reply yet on the terrace booking, day 3.", "テラスの借用はまだ返事がなく、3 日目です。")}</p><p class="low" style="font-size:14px"><span style="color:var(--bad)">${L("云端资料没读到，", "Cloud files couldn't be read, ", "クラウドの資料が読めなかったので、")}</span>${L("这一段空着。", "so that part is empty.", "この段は空けています。")} <button class="tok" style="font-weight:500;color:var(--ink)" data-a="open" data-v="set:links">${L("重新连接", "Reconnect", "再接続")}</button></p></article><div class="h2">${L("能接着办的", "You could pick up", "続きから進められること")}</div>${[[L("催一下场地方", "Nudge the venue", "会場に催促する"), "todos"], [L("确认入场指引", "Confirm the entry guide", "入場案内を確認する"), "doc:guide"]].map(([n, v]) => rw({ i: meta(v).i, n, v })).join("")}`}</div>`
};

/* ---- 主动帮手：默认关；五样各自能关；每天几件、自己接着办几次、模型用多少都有上限；能先停一天 ---- */
const HK = () => [
  [L("提前准备", "Get ready ahead", "先回りの準備"), L("开会、出发之前，先把要用的找齐", "Before a meeting or a trip, gather what you will need", "会議や出発の前に、使うものをそろえておく")],
  [L("等人的事", "Waiting on someone", "返事待ち"), L("等了几天没回的，起一句催问", "When a reply is days late, draft a nudge", "何日も返事がないとき、催促の下書きを作る")],
  [L("两边对不上", "Out of step", "食い違い"), L("一处改了、另一处还是旧的，说一声", "When one place changed and another still has the old version, say so", "片方が変わり、もう片方が古いままなら知らせる")],
  [L("做完核一遍", "Check the result", "終わったら確認"), L("说做完的，回头看结果是不是真的到了", "After something is done, look again that it really landed", "完了したものが本当に届いたか見直す")],
  [L("可能用得上", "Might help", "役に立ちそう"), L("看到跟在办的事有关的，放一句", "When something relates to work under way, leave a line", "進行中の件に関係するものを見つけたら、ひとこと置く")]
];
SET.helper = () => {
  const on = !!F().help, off = on ? "" : "opacity:.45;pointer-events:none";
  return `<div class="set">${line(L("允许助理提前备一些", "Let the assistant prepare ahead", "先回りの準備を許可する"), SW("help", L("主动帮手", "Proactive help", "先回りの手伝い")))}</div>${on && F().hp ? `<div class="box fx" style="margin-top:14px;gap:10px">${I("clock")}<span style="flex:1">${L("停到今天结束，明天照常。", "Paused until the end of today. Tomorrow as usual.", "今日の終わりまで止めています。明日からいつもどおりです。")}</span>${bt(L("现在就接着", "Resume now", "今すぐ再開"), "set", "hp=", "s")}</div>` : on && F().hf ? `<div class="box fx" style="margin-top:14px;gap:10px">${I("clock")}<span style="flex:1">${L("今天的模型额度用完了，停到明天，不补做。", "Today's model allowance is used up. It stops until tomorrow and makes nothing up.", "今日のモデルの上限に達しました。明日まで止め、あとから補いません。")}</span>${bt(L("调高上限", "Raise the limit", "上限を上げる"), "set", "hf=", "s")}</div>` : ""}<div style="${off}"><p class="say" style="margin:24px 0">${L(`每天最多 ${tok("h1", ["3 件", "1 件", "5 件"])}，放在首页「接下来」的最后。我没点，就不算数。`, `At most ${tok("h1", ["3", "1", "5"])} a day, at the end of Next on the home page. Nothing counts until I say so.`, `1 日 ${tok("h1", ["3 件", "1 件", "5 件"])}まで、ホームの「次に」の最後に置く。わたしが押すまでは何も実行しない。`)}</p>
    <div class="h2">${L("备哪些", "What to prepare", "準備するもの")}</div><div class="set">${HK().map(([n, d], i) => line(`<span class="b" style="font-weight:530">${n}</span><br><span class="low sm">${d}</span>`, sw(!F()["hn" + i], "set", "hn" + i + "=!", n))).join("")}</div>
    <div class="h2">${L("有上限", "Limits", "上限")}</div><div class="set">${line(L("没人回应时，自己接着办", "Carrying on without a reply", "返事がないまま自分で続ける"), tok("hx", [L("最多 3 次", "3 times at most", "最大 3 回"), L("最多 1 次", "once at most", "最大 1 回"), L("最多 5 次", "5 times at most", "最大 5 回")]))}${line(L("每天用在这上面的模型", "Model use for this each day", "1 日にこれに使うモデル"), F().hf ? `<span class="low sm">${L("今天用完了，停到明天，不补做", "Used up today. It stops until tomorrow and makes nothing up", "今日の分は使い切りました。明日まで止め、あとから補いません")}</span>` : `<span class="low sm num">${L("今天 1.2 万 /", "Today 12k /", "今日 1.2 万 /")}</span>${tok("hb", [L("5 万", "50k", "5 万"), L("2 万", "20k", "2 万"), L("10 万", "100k", "10 万")])}`)}</div>
    <div class="h2">${L("别打扰", "Quiet times", "静かにする時間")}</div><div class="set">${line(L("晚上十点以后不备", "Nothing after 10 pm", "夜 10 時以降は準備しない"), SW("hq", L("晚上十点以后不备", "Nothing after 10 pm", "夜 10 時以降は準備しない")))}${line(L("今天先不要", "Not today", "今日はやめておく"), F().hp ? `<span class="low sm">${L("停着", "paused", "停止中")}</span>` : bt(L("先停到今天结束", "Pause until tonight", "今日の終わりまで止める"), "set", "hp=1", "s"))}</div><p class="low sm" style="margin-top:12px">${L("备好的只放在「接下来」那一行，不弹通知、不加角标。点「开始办」前先核对一遍现在的情况。", "Prepared items only sit in that one row under Next, with no pop-ups or badges. Before Start runs, it checks the current facts again.", "準備したものは「次に」の 1 行に置くだけで、通知もバッジも出しません。「始める」を押す前に、今の状況をもう一度確かめます。")}</p></div>`;
};

/* ---- 终端：开在你允许的文件夹里；带上什么写在上面，发第一句之前都能去掉；只有你能打字 ---- */
const TERM_TOOLS = () => [["claude", "Claude Code"], ["codex", "Codex"], ["sh", L("只开终端", "Plain terminal", "ターミナルだけ")]];
REG.term = {
  meta: () => ({ t: L("终端", "Terminal", "ターミナル"), i: "term", }),
  render: id => {
    if (F().tn === "nodir") return `${hd(id)}<div class="sc"><div class="card" style="margin-top:12px;max-width:460px"><div class="q">${L("这个项目还没有文件夹", "This project has no folder yet", "このプロジェクトにはまだフォルダがありません")}</div><p class="low" style="margin-top:4px">${L("终端开在你允许的文件夹里。选一个，以后在这个项目里都用它。", "The terminal opens in a folder you allow. Choose one and this project keeps using it.", "ターミナルは許可したフォルダで開きます。選んだフォルダをこのプロジェクトで使い続けます。")}</p><div class="fx wrap" style="margin-top:14px">${bt(L("选一个文件夹", "Choose a folder", "フォルダを選ぶ"), "termdir", "", "p")}${bt(L("先不开", "Not now", "今は開かない"), "untab", CX.p + "|" + id, "q")}</div></div></div>`;
    const c = [["folder", L("河岸放映会", "Riverside screening", "川辺の上映会")], ["doc", L("周六入场指引", "Saturday entry guide", "土曜の入場案内")], ["note", L("2 条记忆", "2 memories", "記憶 2 件")], ...(F().tsh ? [["img", L("场地平面图.png · 置物架", "site-plan.png · Shelf", "会場図.png · シェルフ")]] : [])].map((x, i) => [...x, i]).filter(x => !F()["tc" + x[2]]);
    const t = F().tt || "claude";
    return `${hd(id)}<div class="sc"><div class="fx wrap" style="margin:8px 0 10px;min-height:27px;gap:6px"><span class="low sm">${c.length ? L("会带上", "Carries", "持っていく") : L("什么也不带", "Carries nothing", "何も持っていかない")}</span>${c.map(([i, n, k]) => `<span class="chip">${I(i)}<span class="el">${n}</span><button data-a="set" data-v="tc${k}=1" aria-label="${L("去掉", "Remove", "外す")} ${esc(n)}">${I("x")}</button></span>`).join("")}</div>
      <div class="fx wrap" style="margin-bottom:12px;gap:8px"><span class="chip">${I("folder")}~/riverside/web<span class="low">${L("可读写", "can edit", "読み書き可")}</span></span><span class="sp"></span>${seg(t, TERM_TOOLS(), "tt")}</div>
      <div class="df" style="min-height:240px"><div class="o">~/riverside/web  main</div><div>$ ${t === "sh" ? "" : t}</div>${t === "sh" ? "" : `<div class="o">${c.length ? L("知道你在办什么了。想先看哪里？", "Knows what you are working on. Where to start?", "取り組んでいる内容はわかりました。どこから見ますか？") : ""}</div><div>&gt; ▏</div>`}</div>
      <p class="low xs" style="margin-top:10px">${L("只有你能在这里输入，助理不会往终端里打字。", "Only you type here. The assistant never types into this terminal.", "ここに入力できるのはあなただけです。アシスタントがこのターミナルに入力することはありません。")}</p></div>`;
  }
};
A.tt = v => { F().tt = v; draw(); };
A.termdir = () => { F().tn = ""; draw(); toast(L("用 ~/riverside/web，可读写", "Using ~/riverside/web, can edit", "~/riverside/web を使います（読み書き可）")); };
/* 对话页头的终端键：在旁边开，带着这件事 */
A.term = () => { [0, 1, 2, 3].forEach(i => { F()["tc" + i] = ""; }); S.conv = false; beside("term"); };

/* ---- 日文：初版和共用部件里，这几屏会出现的英文 ---- */
Object.assign(JA, {
  "Write the new entry time into the guide, and let the volunteers know.": "新しい入場時間を案内に反映して、ボランティアにも知らせて。",
  "used in paragraph 2": "第 2 段で使用", "photo unused": "写真は未使用", "photo on the cover": "写真を表紙に使用", "It shows last year's venue": "去年の会場の写真です", "Use it anyway": "それでも使う",
  "Entry moves to the east gate, half an hour earlier. The guide is updated, ": "入場は東門に変わり、30 分早まります。案内は更新しました。",
  "Entry moves to the east gate, half an hour earlier. The guide is ready to confirm, ": "入場は東門に変わり、30 分早まります。案内は確認待ちです。",
  "and the volunteer reminder is next. I will ask first.": "次はボランティアへのリマインダーで、先に確認します。", "and the editor is on the reminder.": "リマインダーは編集担当が書いています。",
  "Editor": "編集", "Producer": "制作", "Developer": "開発", "Conversation · ": "会話 · ", "Saturday entry guide": "土曜の入場案内", "Signups": "申込表", "Venue notice, new version": "会場のお知らせ · 新版", "Session picker": "回の選択",
  "Tasks": "タスク", "Info": "情報", "With": "対象", "In": "場所", "Memory used": "使った記憶", "2 items": "2 件", "Ask at each step": "ステップごとに確認", "Run until done": "最後まで進める", "Incognito": "記録しない",
  "Fork from here": "ここから分岐", "Move to a split": "分割画面に移す", "Enlarge": "拡大", "Restore": "元のサイズ", "Book Saturday's projector": "土曜のプロジェクターを予約", "See who has not replied": "未返信の人を見る",
  "Tidy the signup table": "申込表を整理", "Look over the venue photos": "会場の写真を確認", "Check the venue notice": "会場のお知らせを照合", "Change the guide": "案内を修正", "Write the volunteer reminder": "ボランティアへのリマインダーを書く", "Check 18 phone numbers": "電話番号 18 件を確認", "Show the new gate": "新しい入口を表示", "Find the old gate": "古い入口を探す", "Change page and text": "ページとメッセージを修正", "Look at it on a phone": "スマホで確認", "Send to the 18 volunteers": "ボランティア 18 人に送る",
  "Done": "完了", "Waiting for you": "あなた待ち", " is on it": "が担当中", "Not started": "未着手", "Paused": "停止中", "you": "あなた", "paused": "停止中", "2 min": "2 分", "1 min": "1 分", "just started": "始めたところ",
  "About you": "あなたについて", "Scheduled brief": "定時ブリーフ", "Proactive help": "先回りの手伝い", "Notifications": "通知", "Permissions": "許可のルール", "Connections": "資料と接続", "Appearance": "外観と言語", "Sync": "同期", "Backup": "バックアップ", "Usage and cost": "使用量と費用", "Version": "バージョン", "on": "オン", "off": "オフ", "1 down": "1 件切断",
  "Saturday, December 19, 19:00": "12 月 19 日（土）19:00", "A river under the moon": "月明かりの川", "Conversations and work under way": "進行中の会話と依頼", "Sort for me": "おまかせ整理", "Confirm the entry guide": "入場案内を確認", "The venue moved the time and gate · document": "会場から時間と入口の変更連絡 · 文書", "Confirm the terrace booking": "テラスの借用時間を確認", "Waiting on the venue, 3 days · to-do": "会場の返事待ち 3 日 · ToDo", "Add sessions to the signup page": "申込ページに回の選択を追加", "Needs 2 packages approved · Coding": "依存パッケージ 2 件の許可待ち · Coding", "Next": "次に", "Organize": "整理", "Remind the volunteers": "ボランティアに連絡", "you set Friday at 15:00": "金曜 15:00 に予定", "Me": "自分",
  "A volunteer reminder, drafted ahead": "ボランティアへの連絡を先に下書きしました", "Start": "始める", "Skip": "いらない", "Volunteer reminder": "ボランティアへのリマインダー",
  "Saved": "保存済み", "v3": "第 3 版", "Conversation": "会話", "Where this came from": "この段落の出どころ", "This Saturday's screening is on the riverside terrace. The river path is closed for now, so allow ten extra minutes.": "今週土曜の上映は川辺のテラスで行います。川沿いの遊歩道が一時閉鎖中のため、10 分ほど余裕を見てお越しください。",
  "Venue notice, updated Friday": "会場のお知らせ（金曜更新）", "Use the change": "修正を採用", "Keep the original": "元のままにする", "You left off here": "前回ここまで", "If it rains": "雨天の場合", "If it rains by evening we move to the hall beside the east gate, same start time. Please keep your signup confirmation.": "夕方に雨なら東門横のホールに移ります。開始時間は変わりません。申込の確認メールをお手元にご用意ください。",
  "Meet on the terrace at 17:30 for badges and torches. At 18:00 two of you go to the east gate and one stays at the west gate to guide people.": "17:30 にテラスに集合し、名札と懐中電灯を受け取ってください。18:00 に 2 人は東門へ、1 人は西門で案内をお願いします。", "Next from the editor: the step-free route.": "編集担当は次に、段差のない経路を書きます。", "The editor is writing": "編集担当が書いています",
  "Terminal": "ターミナル", "Terminal, with this context": "この件を持ってターミナルを開く", "Change it": "頻度を変える", "Not expanded in this prototype": "このプロトタイプでは省略"
});

/* ---- 屏 ---- */
/* 换一屏时，这一组的开关不带到别的批次去 */
{ const t0 = A.topic; A.topic = i => { Object.assign(F(), { ask: false, cont: "", gs: "", gt: "" }); t0(i); }; }
const as7 = (o = {}, k, p) => { delete S.done.step; delete S.done.guide; chatAt({ gs: "", gt: "", cont: "", tick: 0, sent: 0, ...o }, k, p); };
batch("117-1", () => ({ n: L("个人助理", "The assistant", "アシスタント"), s: [
  ["team", L("助理团", "The team", "アシスタントチーム"), L("自己拆活派人，每一件是谁在办看得到", "It splits the work and you see who holds each part", "自分で分担し、だれが何をしているか見える"), () => as7()],
  ["team-at", L("也能直接 @", "Or @ someone", "@ で直接頼む"), L("这一条交给谁，你自己挑", "Pick who gets this message", "このメッセージをだれに渡すか自分で選ぶ"), () => { as7(); setTimeout(() => type("@"), 30); }],
  ["ask-step", L("每步先问我", "Ask at each step", "ステップごとに確認"), L("和别的待确认是同一张卡，按 1、2、3 回答", "The same card as other confirmations. Answer with 1, 2 or 3", "ほかの確認と同じカード。1・2・3 で答える"), () => as7({ ask: true })],
  ["ask-held", L("先放着", "On hold", "保留"), L("那一步在板上等你，想好了再写", "That step waits on the board until you are ready", "そのステップはボードで待つ"), () => { as7({ ask: true }); S.done.step = 1; draw(); }],
  ["goal-set", L("写清什么算完", "Say what done means", "完了の条件を書く"), L("打开「一直办到完」，先写一句，能改", "Turning it on starts with one editable sentence", "オンにすると、まず編集できる 1 文から"), () => as7({ ag: true, gs: "set" })],
  ["as-goal", L("一直办到完", "Run until done", "最後まで進める"), L("自己往前走，按任务板算进度", "It keeps going, counted on the task board", "自分で進み、進み具合はタスクボードで数える"), () => as7({ ag: true })],
  ["goal-wait", L("在等别人", "Waiting on others", "ほかの人待ち"), L("等回复不算卡住，不报警", "Waiting for replies is not stuck, so no alarm", "返事待ちは止まっているとみなさず、警告しない"), () => as7({ ag: true, gs: "wait", tick: 3 })],
  ["goal-done", L("办到了", "Done", "完了"), L("说清做到了什么，再问收不收", "Says what was reached, then asks to accept", "達成したことを示してから受け取るか聞く"), () => { as7({ ag: true, gs: "done", tick: 4, sent: 1 }); S.done.guide = 0; draw(); }],
  ["cont", L("在别处打开或继续", "Open or continue elsewhere", "ほかの場所で開く・続ける"), L("打开、请它办一部分、整件交给它，分开写", "Open, have it do a part, or hand it all over", "開く、一部を任せる、まるごと任せる"), () => { as7(); setTimeout(() => A.pop("at|cont"), 30); }],
  ["cont-ok", L("交过去了", "Handed over", "引き継ぎ完了"), L("接下了才换人，原对话留着", "It changes hands only once accepted. The conversation stays", "受け取られてから担当が変わる。会話は残る"), () => as7({ cont: "ok" })],
  ["cont-fail", L("没接成", "Not taken", "受け取れなかった"), L("说清为什么，原来的照常办", "Says why. The work carries on here", "理由を示し、作業はここで続く"), () => as7({ cont: "fail" })],
  ["dock", L("放进分屏", "In a split", "分割画面に置く"), L("要长聊就放旁边", "Beside the page for longer talks", "長く話すときは横に置く"), () => { as7(); S.conv = false; at([[["home", "doc:guide", "data:signup"], "doc:guide"], [["chat"], "chat"]], { ratio: .58, f: wide() ? 0 : 1 }); }],
  ["intro", L("认识你", "About you", "あなたについて"), L("三问，按数字就选，随时跳过", "Three questions. Press a number, skip any time", "3 つの質問。数字キーで選べ、いつでも飛ばせる"), () => { F().kn = 0; [0, 1, 2].forEach(i => { F()["ka" + i] = ""; }); one("set:know"); }],
  ["intro-done", L("答完了", "Answered", "回答済み"), L("变成三条记忆；每周问一句近况另开", "Three memories. A weekly check-in is a separate switch", "3 件の記憶に。毎週の近況確認は別スイッチ"), () => { F().kn = 3; ["ka0", "ka1", "ka2"].forEach((k, i) => { F()[k] = KQ()[i][1][0]; }); one("set:know"); }],
  ["briefing", L("定时简报", "Scheduled brief", "定時ブリーフ"), L("默认没有，一句话定节奏；没装的写清楚", "Off by default. One sentence sets it", "初期はオフ。1 文で頻度を決める"), () => { Object.assign(F(), { brief: true, bs: "", cloud: false }); one("set:brief"); }],
  ["brief-me", L("个人空间的简报", "A personal brief", "個人スペースのブリーフ"), L("勾了的项目只看概况", "Only overviews of the projects you tick", "選んだプロジェクトは概要だけ"), () => { Object.assign(F(), { brief: true, bs: "me", bp1: true }); one("set:brief", { m: "p:me" }); }],
  ["brief-page", L("简报的样子", "A brief", "ブリーフの見た目"), L("三句话，断了的那段空着，最多三个能接着办的", "Three sentences, gaps left empty, three next steps at most", "3 文、欠けた段は空けたまま、続きは最大 3 件"), () => { F().bq = ""; one("doc:brief"); }],
  ["brief-quiet", L("没什么变化", "Nothing changed", "変化なし"), L("一句话说没变，不硬凑", "One line says so, nothing padded", "変化がないと 1 行で伝え、水増ししない"), () => { F().bq = 1; one("doc:brief"); }],
  ["helper", L("主动帮手", "Proactive help", "先回りの手伝い"), L("默认关；五样各自能关，都有上限", "Off by default. Five kinds, each with limits", "初期はオフ。5 種類それぞれに上限"), () => { Object.assign(F(), { help: true, hp: "", hf: "" }); one("set:helper"); }],
  ["helper-pause", L("先停一天", "Paused for today", "今日は停止"), L("一下就停，明天照常", "One tap, back tomorrow", "ワンタップで止まり、明日から再開"), () => { Object.assign(F(), { help: true, hp: 1, hf: "" }); one("set:helper"); }],
  ["helper-full", L("今天用完了", "Used up today", "今日の分は終了"), L("停到明天，不补做", "Stops until tomorrow, nothing made up", "明日まで止め、あとから補わない"), () => { Object.assign(F(), { help: true, hp: "", hf: 1 }); one("set:helper"); }],
  ["offers", L("安静准备", "Quiet drafts", "静かな下準備"), L("虚线的一行，不点就不算数", "One dashed row. Nothing counts until you tap", "点線の 1 行。押すまで何も起きない"), () => { F().help = true; F().ready = ""; one("home"); $(".offer")?.scrollIntoView({ block: "center" }); }],
  ["offer-start", L("点了开始办", "After Start", "「始める」のあと"), L("先核对现在的情况，变了的先改再给你", "It checks the facts first and updates what changed", "今の状況を確かめ、変わった点を直してから渡す"), () => { F().help = true; F().ready = ""; one("home"); A.offer(); }],
  ["terminal", L("终端", "Terminal", "ターミナル"), L("带上什么写在上面，能去掉；用什么开自己挑", "What it carries is listed and removable. Pick the tool", "持っていくものは一覧で外せる。使うツールも選べる"), () => { Object.assign(F(), { tn: "", tsh: "", tt: "" }); [0, 1, 2, 3].forEach(i => { F()["tc" + i] = ""; }); at([[["home", "doc:guide"], "doc:guide"], [["term", "chat"], "term"]], { ratio: .52, f: wide() ? 0 : 1 }); }],
  ["term-shelf", L("带上置物架的资料", "With something from the Shelf", "シェルフの資料を持って"), L("置物架上的一份也能带进去聊", "Bring a Shelf item into the chat", "シェルフの 1 件を持ち込んで話す"), () => { Object.assign(F(), { tn: "", tsh: 1, tt: "" }); [0, 1, 2, 3].forEach(i => { F()["tc" + i] = ""; }); at([[["home", "doc:guide"], "doc:guide"], [["term"], "term"]], { ratio: .52, f: wide() ? 0 : 1, side: "shelf" }); }],
  ["term-nodir", L("还没有文件夹", "No folder yet", "フォルダ未設定"), L("先选一个，以后都用它", "Choose one first, then it stays", "先に 1 つ選び、以後それを使う"), () => { Object.assign(F(), { tn: "nodir", tsh: "" }); at([[["home", "doc:guide"], "doc:guide"], [["term"], "term"]], { ratio: .52, f: wide() ? 0 : 1 }); }]
] }));
