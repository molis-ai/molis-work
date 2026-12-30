/* 122-1 · 事项。打开先是「顺着做」：一条线，办完的一段变实，眼前只有一件，前面有个终点；其余的到点会来找你。
   「全部」是整理用的清单：左边一列写分组，右边一行一件。来源对象、项目板与空间授权都是模拟。
   今天按 2026 年 12 月 17 日（周四）10:20 算，和 125-1 同一天。 */
{
  Object.assign(JA, {"Matters":"事項","All matters":"すべての事項","Entry guide":"入場案内","Signup page":"申込ページ","Editor":"編集","Producer":"制作","Developer":"開発者","Save this setup":"この配置を保存","The guide is updated":"入場案内を更新しました","Kept the original":"元の原稿を残しました","Installing, then tests":"依存を入れて、テストへ","Installing, one rule saved":"依存を入れ、ルールを一つ保存","Using what is already there":"いまあるもので作成","Night show capped at 100":"夜の回は 100 人まで","Capacity unchanged":"定員はそのまま"});
  const project = () => WS()[S.m].p || S.m;
  const groups = () => [L("现在", "Now", "今"), L("接下来", "Next", "次"), L("等别人", "Waiting", "返事待ち")];
  const kinds = () => [["", L("轻事项", "Note", "メモ")], ["todo", L("待办", "To-do", "ToDo")], ["cal", L("日程", "Event", "予定")], ["tag", "Issue"]];
  const demo = () => ({
    status: "", view: "go", by: 0, draft: "", editing: "", open: "", ask: "", menu: "", done: false, hint: false,
    first: "", just: null, hold: false, calm: 0, extra: false, older: false, fin: {}, off: {}, pad: 0, words: "", words2: "", jot: "", began: {}, run: {}, put: {}, outs: {},
    scope: [], dismissed: [], links: [], r3: 0, rel: [], board: 0, why: "", lately: "", look: "", grant: "", recs: "", asleep: 0, when: "", custom: [], pin: {}, types: { vol: 1, rent: 1 }, due: {}, added: {}, ended: {},
    order: ["guide", "signup", "vol", "feedback", "party", "venue", "boat", "film", "rent"], group: { vol: 1, feedback: 1, party: 1, venue: 2, rent: 1 }
  });
  const state = () => ((F().matters ??= {})[project()] ??= demo());
  const names = () => [...groups(), ...state().custom.map(esc)];
  const visible = p => F().matters?.[p]?.status !== "off";
  const DAYS = () => [L("今天", "Today", "今日"), L("周五", "Fri", "金"), L("周六", "Sat", "土")];

  /* 每样东西是哪个插件的：去哪里处理由它决定，事项只记着东西在哪 */
  const PL = v => ({ doc: "Pages", data: "Dataset", ppt: "PPT", art: "Feed", code: "Coding", diff: "Coding", plan: "Coding", todos: "Todo", cal: "Jelly" })[base(v)], PN = v => (base(v) === "chat" ? L("助理", "Assistant", "アシスタント") : PL(v) ? PK()[PL(v)][1] : meta(v).t);
  /* 先后：你点的，或任务板上本来就排好的。排在后面的那件，前一件没做完就不来找你。
     links 里存你定的：编号就是「让它先 / 排在它后面」，编号加「!」是「让这件先」 */
  const qt = t => L(`「${t}」`, `“${t}”`, `「${t}」`), bk = t => L(`《${t}》`, t, `『${t}』`), WIDE = ["guide", "signup", "vol", "feedback", "party", "venue", "setup", "boat", "try", "cover", "film", "rent"];
  const linked = id => { const all = Object.values(F().matters || {}).flatMap(m => m.links); return all.includes(id) ? "it" : all.includes(id + "!") ? "this" : ""; };
  const FRONT = () => { const out = {}; if (state().board) out.signup = ["guide", ""]; [["clash", "signup", "guide"], ["after", "vol", "venue"], ["money", "party", "setup"]].forEach(([id, k, o]) => { const w = linked(id); if (w === "it") out[k] = [o, id]; if (w === "this") out[o] = [k, id]; }); return out; };
  const tied = k => FRONT()[k]?.[0] || "", waiting = k => { const o = tied(k); return o === "guide" && isDone("guide") ? "" : o; };
  /* s：等你定、在办，空的就是还没动。x：停在哪。w：什么时候。o：里面的东西 */
  const DATA = () => {
    const set = isDone("guide"), dl = isDone("npm"), said = L("东门那边的路灯我问过了，开到十点。", "I checked: the lights by the east gate stay on until ten.", "東門の街灯は 22 時まで点くそうです。");
    const quote = [said, L("林夏 · 讨论", "Lin Xia · Discussion", "リン・シャ · ディスカッション")];
    return {
      guide: { p: "p:river", t: L("更新入场指引", "Update the entry guide", "入場案内を更新"), i: "doc", s: set ? "" : "you", who: 1, x: !set ? "" : S.done.guide ? L("照原稿", "Kept as it was", "元の原稿のまま") : L("改好了", "Updated", "更新済み"), w: L("周五 10:00 发出", "Goes out Fri 10:00", "金 10:00 に送信"), go: ["ws", "m:guide"],
        o: [["doc", L("周六入场指引", "Saturday entry guide", "土曜の入場案内"), "doc:guide", L("第 3 版", "Version 3", "第 3 版")], ["mail", L("场地通知 · 新版", "Venue notice, new version", "会場のお知らせ・新版"), "art:1", ""]], q: quote },
      signup: { p: "p:river", t: L("报名页加场次选择", "Add sessions to signup", "申込時に回を選べるようにする"), i: "chat", s: dl ? "run" : "you", who: 3, x: dl ? L("在补用例，写完来找你", "Writing tests, back when done", "テストを作成中。終わったら知らせます") : L("等你放行 2 个依赖", "2 packages need your OK", "2 件の依存の許可待ち"), w: L("周五", "Fri", "金"), go: ["ws", "m:signup"],
        o: [["code", L("报名页场次选择", "Session picker", "申込ページの回選択"), "code:signup", waiting("signup") ? L("停着", "On hold", "待機中") : L("在办", "Running", "作業中")], ["table", L("报名表", "Signups", "申込表"), "data:signup", ""]] },
      vol: { p: "p:river", t: L("提醒志愿者到场", "Remind the volunteers", "ボランティアへの連絡"), s: "", who: null, x: state().fin.vol ? L("写好了", "Written", "作成済み") : L("还差一段", "One part to go", "あと一段落"), w: L("周五 15:00", "Fri 15:00", "金 15:00"), go: ["open", "doc:vol"], o: [["doc", L("志愿者提醒", "Volunteer reminder", "ボランティアへの連絡文"), "doc:vol", L("草稿", "Draft", "下書き")]] },
      feedback: { p: "p:river", t: L("汇总试映反馈", "Collect preview feedback", "試写の感想をまとめる"), s: "", who: 2, x: "", w: L("周日", "Sun", "日"), o: [] },
      party: { p: "p:river", t: L("订庆功宴的地方", "Book the wrap party", "打ち上げの店を予約"), s: "", who: null, x: "", w: "", o: [], new: 1 },
      venue: { p: "p:river", t: L("确认露台借用时间", "Confirm terrace hours", "テラスの利用時間を確認"), s: "", who: null, x: L("给场地方去过信", "Wrote to the venue", "会場に連絡済み"), w: L("等了 3 天", "3 days", "3 日待ち"), go: ["open", "art:1"],
        o: [["mail", L("给场地方的信", "Letter to the venue", "会場への手紙"), "art:1", L("周一", "Mon", "月")], ["chat", L("和助理商量借到几点", "How late to book it", "何時まで借りるか相談"), "chat", L("周一", "Mon", "月")]], q: quote },
      intro: { p: "p:river", t: L("准备放映介绍", "Prepare the intro slides", "上映前の紹介を準備"), s: "", who: null, x: "", w: L("周六", "Sat", "土"), o: [["slides", L("放映介绍", "Screening intro", "上映の紹介"), "ppt:intro", ""]] },
      setup: { p: "p:river", t: L("布置放映现场", "Set up the screening", "上映会場の設営"), s: "", who: null, x: L("要搬投影仪和银幕", "Needs the projector and screen", "映写機とスクリーンを搬入"), w: F().moved?.setup || L("周六 15:30", "Sat 15:30", "土 15:30"), o: [] },
      cover: { p: "p:boat", t: L("挑节目单封面", "Pick the programme cover", "プログラムの表紙を選ぶ"), s: "you", who: 1, x: L("两张等你挑", "Two to choose from", "2 案から選択待ち"), w: L("周六", "Sat", "土"), o: [] },
      try: { p: "p:boat", t: L("试放新短片", "Test-screen the new short", "新作短編の試写"), s: "", who: null, x: L("要用投影仪", "Needs the projector", "映写機を使用"), w: F().moved?.try || L("周六 14:00 到 16:00", "Sat 14:00 to 16:00", "土 14:00〜16:00"), o: [] },
      boat: { p: "p:boat", t: L("校对节目单", "Proof the programme", "プログラムを校正"), i: "doc", s: "run", who: 1, x: L("在核片尾名单", "Checking the credits", "エンドロールを確認中"), w: L("周六 16:00", "Sat 16:00", "土 16:00"), o: [] },
      film: { p: "p:me", t: L("整理片单 2027", "Films for 2027", "2027年の作品一覧"), s: "", who: null, x: "", w: "", o: [], new: 1 },
      rent: { p: "p:me", t: L("续租投影仪", "Renew the projector rental", "プロジェクターのレンタル延長"), s: "", who: null, x: "", w: L("月底", "Month end", "月末"), o: [] }
    };
  };
  const PAST = () => [["films", L("定下片单", "Settle the films", "上映作品を決める"), L("周二", "Tue", "火")], ["poster", L("印好海报", "Print the posters", "ポスターを印刷"), L("周一", "Mon", "月")]];
  const items = () => {
    const s = state(), here = project(), D = DATA();
    if (["off", "load", "error"].includes(s.status)) return [];
    return s.order.flatMap(k => {
      const d = D[k] || { p: here, t: esc(s.added[k]), s: "", who: null, x: "", w: "", o: [], new: 1 };
      if (s.ended[k] || (s.status === "empty" && !s.added[k])) return [];
      if (d.p !== here && !(here === "p:me" && visible(d.p) && s.scope.includes(d.p))) return [];
      const o = [...d.o, ...(s.put[k] || [])].filter(x => !s.outs[k + "|" + x[2]]);
      const o1 = waiting(k), on = o1 ? { s: "", who: null, x: L(`在等${qt(D[o1].t)}`, `Waiting for ${qt(D[o1].t)}`, `${qt(D[o1].t)}を待っています`) } : here === "p:me" && gives("gear") === k ? { x: L("日子要改", "Needs a new time", "日時の変更が必要") } : {};
      return [{ k, ...d, ...on, ...(s.run[k] ? { s: "run", who: 0, x: L("助理在办", "The assistant is on it", "アシスタントが作業中") } : {}), o, w: s.due[k] ?? d.w, group: s.group[k] || 0, type: s.types[k] || 0 }];
    });
  };
  const far = r => r.p !== project();
  const across = () => project() === "p:me" && state().scope.length > 0;
  const canMove = () => state().view === "all" && !state().by && !across();
  const inGroup = g => items().filter(r => r.group === g).sort((a, b) => !!state().pin[b.k] - !!state().pin[a.k]);

  /* ---- 换位置时，每一行从原处滑过去；新来的淡入 ---- */
  const glide = fn => {
    const was = {}; $$("#main [data-fl]").forEach(x => was[x.dataset.fl] = x.getBoundingClientRect().top);
    fn(); if (still() || !Object.keys(was).length) return;
    const ease = { duration: 260, easing: "cubic-bezier(.2,.8,.2,1)" };
    $$("#main [data-fl]").forEach(x => {
      const a = was[x.dataset.fl], d = a - x.getBoundingClientRect().top;
      if (a === undefined) x.animate([{ opacity: 0, transform: "translateY(5px)" }, { opacity: 1, transform: "none" }], ease);
      else if (Math.abs(d) > 1) x.animate([{ transform: `translateY(${d}px)` }, { transform: "none" }], ease);
    });
  };
  const back = k => $(`#main [data-ml="${k}"] .mlm`)?.focus({ preventScroll: true });
  const redraw = (fn, k) => { glide(() => { fn(); draw(); }); if (k) back(k); };

  /* ---- 事和事的关联（122-3）----
     关联只有五种，按「你接下来能做什么」分，按钮由它决定；为什么有关联是一句话，列不完，由平台照记录写或助理读了再写。
     页面只认「原因＋依据＋按钮」，没见过的原因也不用改页面。真正的判断在平台里，这里只摆结果 */
  const KINDS = () => ({
    order: { n: L("先后", "Order", "順番"), acts: [["lineLink", L("排在它后面", "Put it after", "後ろに並べる"), ""]] },
    clash: { n: L("抢同一样", "Shared", "取り合い"), acts: [["lineLink", L("让它先", "Let it go first", "先に譲る"), ""], ["lineLink", L("让这件先", "This one first", "こちらを先に"), "!"]] },
    affected: { n: L("受影响", "Affected", "影響あり"), acts: [["lineSeen", L("去看看", "Take a look", "見に行く"), ""]] },
    group: { n: L("该放一起", "Belongs together", "まとめる"), acts: [["lineLink", L("放进同一件事", "Keep them together", "同じ事項に入れる"), ""]] },
    related: { n: L("只是有关", "Just related", "関連のみ"), acts: [] }
  });
  const relations = () => {
    const G = DATA(), g = qt(G.guide.t), sg = qt(G.signup.t), v = qt(G.venue.t), su = qt(G.setup.t), doc = bk(L("周六入场指引", "the Saturday entry guide", "土曜の入場案内")), form = bk(L("报名表", "the signup sheet", "申込表")), intro = bk(L("放映介绍", "the screening intro", "上映の紹介")), mail = bk(L("给场地方的信", "the letter to the venue", "会場への手紙"));
    const seen = L("看过了，它再改才会再提。", "Seen. Raised again only if it changes again.", "確認済み。再び変わったときだけ表示します。"), before = L("今天 10:24", "Today 10:24", "今日 10:24");
    /* 排好以后的话只跟谁先谁后有关，和原因无关 */
    const lined = (k, o) => m => m === "it" ? [L(`排在${qt(G[o].t)}后面，它做完就轮到这件。`, `Queued after ${qt(G[o].t)}. This one follows when it is done.`, `${qt(G[o].t)}の後ろに並べました。終わるとこの件になります。`), L(`${qt(G[k].t)}排到${qt(G[o].t)}后面了，它做完就来找你。`, `${qt(G[k].t)} now follows ${qt(G[o].t)} and comes to you when that is done.`, `${qt(G[k].t)}を${qt(G[o].t)}の後ろに並べました。終わるとお知らせします。`)] : [L(`先做这件，${qt(G[o].t)}等它做完再轮到。`, `This one goes first. ${qt(G[o].t)} follows.`, `こちらを先に。${qt(G[o].t)}はその後です。`), L(`先做${qt(G[k].t)}，${qt(G[o].t)}等它做完再轮到。`, `${qt(G[k].t)} goes first. ${qt(G[o].t)} follows.`, `${qt(G[k].t)}を先に。${qt(G[o].t)}はその後です。`)];
    return [
      { id: "after", kind: "order", by: "ai", k: "vol", o: "venue", t: L(`这件要写几点到场，得等${v}定下来。`, `This needs an arrival time, which depends on ${v}.`, `集合時刻は${v}が決まらないと書けません。`), full: L(`${qt(G.vol.t)}要写几点到场，得等${v}定下来。`, `${qt(G.vol.t)} needs an arrival time, which depends on ${v}.`, `${qt(G.vol.t)}の集合時刻は${v}が決まらないと書けません。`), ok: lined("vol", "venue"),
        ev: [[bk(L("志愿者提醒", "Volunteer reminder", "ボランティアへの連絡文")), L("「集合时间」一段还空着", "The arrival time is still blank", "「集合時刻」が空欄")], [mail, L("问露台几点能进，还没回", "Asks when the terrace opens. No reply yet", "テラスに入れる時刻を確認中。返信待ち")]] },
      { id: "clash", kind: "clash", k: "signup", o: "guide", t: L(`和${g}都在改${doc}。`, `This and ${g} are both editing ${doc}.`, `${g}と同じ${doc}を編集しています。`), full: L(`${sg}和${g}都在改${doc}。`, `${sg} and ${g} are both editing ${doc}.`, `${sg}と${g}が同じ${doc}を編集しています。`), ok: lined("signup", "guide"),
        ev: [["10:02", L(`${g}的对话改了它`, `The conversation in ${g} changed it`, `${g}の会話が変更`)], ["10:20", L(`${sg}的对话也改了它`, `The conversation in ${sg} changed it too`, `${sg}の会話も変更`)]] },
      { id: "money", kind: "clash", by: "ai", k: "party", o: "setup", t: L(`和${su}都要从剩下的 3000 元里出。`, `This and ${su} both draw on the ¥3,000 that is left.`, `${su}と同じ残りの 3,000 元から支払います。`), full: L(`${qt(G.party.t)}和${su}都要从剩下的 3000 元里出。`, `${qt(G.party.t)} and ${su} both draw on the ¥3,000 that is left.`, `${qt(G.party.t)}と${su}は同じ残りの 3,000 元から支払います。`), ok: lined("party", "setup"),
        ev: [[bk(L("采购清单", "Shopping list", "購入リスト")), L("布置现场还要 2400 元", "Setting up still needs ¥2,400", "設営にあと 2,400 元")], [L("你在对话里说", "You said in chat", "会話でのあなたの発言"), L("「庆功宴就用剩下的 3000」", "“Use the remaining 3,000 for the party”", "「打ち上げは残りの 3,000 で」")]] },
      { id: "source", kind: "affected", k: "signup", o: "guide", v: "doc:guide", t: L(`照着做的${doc}刚改过。`, `It was made from ${doc}, which just changed.`, `もとにした${doc}が変わりました。`), full: L(`${sg}照着做的${doc}刚改过。`, `${sg} was made from ${doc}, which just changed.`, `${sg}のもとにした${doc}が変わりました。`), ok: () => [seen],
        ev: [[L("昨天 16:05", "Yesterday 16:05", "昨日 16:05"), L(`${sg}的对话拿它当材料，改了报名页`, `The conversation in ${sg} used it to change the signup page`, `${sg}の会話がこれを資料に申込ページを変更`)], [before, L(`${g}又改了它，那边还是照旧的`, `${g} changed it again; the page still follows the old one`, `${g}で再び変更。申込ページは古い内容のまま`)]] },
      { id: "follow", kind: "affected", k: "intro", o: "signup", v: "ppt:intro", t: L(`改完${form}，你往常会接着改${intro}。`, `After changing ${form}, you usually update ${intro} too.`, `${form}を変えた後は、いつも${intro}も直しています。`), ok: () => [seen],
        ev: [[L("今天 10:12", "Today 10:12", "今日 10:12"), L(`你改了${form}`, `You changed ${form}`, `あなたが${form}を変更`)], [L("最近 5 次", "Last 5 times", "直近 5 回"), L(`有 4 次，半小时内接着改了${intro}`, `4 times you updated ${intro} within half an hour`, `4 回は 30 分以内に${intro}も変更`)]] },
      { id: "pair", kind: "group", k: "venue", t: L(`${mail}和${form}你总是一起用。`, `You always use ${mail} and ${form} together.`, `${mail}と${form}をいつも一緒に使っています。`), ok: () => [L(`${form}也放进这件事了。`, `Added ${form} to this matter too.`, `${form}もこの事項に入れました。`)],
        ev: [[L("最近 6 天", "Last 6 days", "直近 6 日"), L("有 4 天，你在半小时内都打开过这两样", "On 4 days you opened both within half an hour", "4 日は 30 分以内に両方を開いています")]] },
      { id: "gear", kind: "clash", by: "ai", k: "try", o: "setup", cross: 1, t: L(`${su}周六 15:30 要投影仪，这件 16:00 才用完。`, `${su} needs the projector at 15:30 on Saturday. This one has it until 16:00.`, `${su}は土曜 15:30 に映写機が必要です。この件は 16:00 まで使います。`),
        ok: m => [m === "it" ? L(`${su}先用投影仪，这件的日子要改。`, `${su} gets the projector first. This one needs a new time.`, `映写機は${su}が先に使います。この件は日時の変更が必要です。`) : L(`这件先用投影仪，${su}的日子要改。`, `This one gets the projector first. ${su} needs a new time.`, `映写機はこの件が先に使います。${su}は日時の変更が必要です。`)], then: m => bt(L("去改时间", "Change the time", "日時を変更"), "lineTime", m === "it" ? "try" : "setup", "s"),
        ev: [[WS()["p:boat"].t, `${G.try.t} · ${G.try.w} · ${G.try.x}`], [WS()["p:river"].t, `${G.setup.t} · ${G.setup.w} · ${G.setup.x}`], ["", L("助理只读了名字、日子和进度", "The assistant read only names, dates and progress", "アシスタントが読んだのは名前・日時・進み具合だけです")]] }
    ];
  };
  /* 抢同一样、又各有日子的：谁让谁就要改日子。改完就不撞了，这条自己消失 */
  const gives = id => (F().moved ? "" : { it: "try", this: "setup" }[linked(id)] || "");
  /* 整页同时只有一条。刚答过的先留在原处能反悔，换个地方再出下一条；日子还没改的一直留着 */
  const telling = () => {
    const s = state(), has = k => items().some(x => x.k === k), l = relations().filter(x => s.rel.includes(x.id) && !!x.cross === (project() === "p:me") && has(x.k) && (!x.o || has(x.o)) && !s.dismissed.includes(x.id) && !(x.id === "gear" && F().moved));
    return ["off", "bad"].includes(s.recs) ? undefined : s.lately ? l.find(x => x.id === s.lately) : l.find(x => !linked(x.id)) || l.find(x => x.then);
  };
  /* full：线上那一行写的是要你定的问题，不是事项的名字，这时把是哪件事也说全 */
  const tell = (k, full) => {
    const s = state(), x = telling(); if (!x || x.k !== k) return ""; const m = linked(x.id);
    if (m) { const [a, b] = x.ok(m); return `<div class="mlf rel" role="status"><span>${(full && b) || a}</span><span class="fx">${x.then ? x.then(m) : ""}${bt(["group", "affected"].includes(x.kind) ? L("撤销", "Undo", "元に戻す") : L("解除", "Unlink", "解除"), "lineCut", x.id, "s q")}</span></div>`; }
    const on = s.why === x.id;
    return `<div class="mlf rel"><button class="mlwy" data-a="lineWhy" data-v="${x.id}" aria-expanded="${on}">${x.by ? `<b>${L("助理", "Assistant", "アシスタント")}</b>` : ""}${(full && x.full) || x.t}&ensp;<small>${L("依据", "Why", "根拠")}${I("down")}</small></button><span class="fx">${KINDS()[x.kind].acts.map(([a, n, w]) => bt(n, a, x.id + w, "s")).join("")}${bt(L("不用", "No", "不要"), "linePass", x.id, "s q")}</span>${on ? `<div class="mlev">${x.ev.map(([t, n]) => `<p><b>${t}</b><span>${n}</span></p>`).join("")}</div>` : ""}</div>`;
  };
  const note = (icon, text, acts) => `<div class="mlf">${I(icon)}<span>${text}</span><span class="fx">${acts}</span></div>`;
  const TIMES = k => (k === "try" ? [L("周六 10:00 到 12:00", "Sat 10:00 to 12:00", "土 10:00〜12:00"), L("周日 14:00", "Sun 14:00", "日 14:00")] : [L("周六 16:30", "Sat 16:30", "土 16:30")]);
  const under = r => {
    const s = state();
    if (s.when === r.k) return note("cal", L("改到什么时候？", "Move it to when?", "いつに変更しますか？"), TIMES(r.k).map((t, i) => bt(t, "lineMoved", r.k + "|" + i, "s")).join("") + bt(L("先不改", "Not now", "変更しない"), "lineMoved", r.k + "|", "s q"));
    if (s.ask === r.k) return note(kinds()[r.type][0], r.type === 2 ? L("放进日程了。哪天？", "On the calendar. Which day?", "予定に入れました。いつですか？") : L("已经是待办了。哪天要？", "Now a to-do. Due when?", "ToDo にしました。いつまでですか？"), DAYS().map((d, i) => bt(d, "lineDue", String(i), "s")).join("") + bt(L("先不定", "Not yet", "あとで決める"), "lineDue", "", "s q"));
    return tell(r.k);
  };
  /* 打开一件，最下面写它和别的事：在等谁、谁在等它、还有谁在用同一样东西。连过的在这里解除 */
  const kin = r => {
    const s = state(), G = DATA(), l = []; if (!s.r3) return "";
    const K = KINDS(), line = (o, n, w, x = "") => l.push(`<div class="mlit">${rw({ i: "flag", n, a: "lineOther", v: o, r: `<span>${w}</span>` })}${x}</div>`), form = bk(L("报名表", "the signup sheet", "申込表"));
    Object.entries(FRONT()).filter(([k]) => waiting(k)).forEach(([k, [o, id]]) => {
      const how = `${K.order.n} · ${id ? L("你排的", "set by you", "自分で設定") : L("任务板上排好的", "from the task board", "タスクボードで設定済み")}`, off = id ? ib("x", L("解除", "Unlink", "解除"), "lineCut", id) : "";
      if (r.k === k) line(o, L(`在等${qt(G[o].t)}`, `Waiting for ${qt(G[o].t)}`, `${qt(G[o].t)}を待っています`), how, off); if (r.k === o) line(k, L(`${qt(G[k].t)}在等这件`, `${qt(G[k].t)} is waiting for this`, `${qt(G[k].t)}がこの件を待っています`), how, off);
    });
    if (s.rel.includes("share") && !["off", "bad"].includes(s.recs) && ["signup", "feedback"].includes(r.k)) { const o = r.k === "signup" ? "feedback" : "signup"; line(o, L(`${qt(G[o].t)}也在用${form}`, `${qt(G[o].t)} uses ${form} too`, `${qt(G[o].t)}も${form}を使用中`), K.related.n); }
    const say = { off: [L("你关了「工作记录」，这里只写任务板上排好的先后。", "Work records are off, so only the task board’s order shows here.", "「作業記録」がオフのため、タスクボードの順序だけを表示しています。"), bt(L("去打开", "Turn on", "オンにする"), "toast", L("打开「设置 › 隐私 › 工作记录」", "Opens Settings › Privacy › Work records", "設定 › プライバシー › 作業記録を開きます"), "s q")], cut: [L("12 月 1 日以前的记录已经清掉，只对照了之后的。", "Records before December 1 are gone. Only later ones were compared.", "12月1日より前の記録は消去済みです。それ以降だけを照合しました。"), ""], bad: [L("和别的事的关联没读到，事项不受影响。", "Couldn’t load links to other matters. The matters are fine.", "ほかの事項との関連を読み込めませんでした。事項に影響はありません。"), bt(L("再试一次", "Try again", "再試行"), "lineRecs", "", "s q")] }[s.recs];
    return l.length || say ? `<small class="mlwh mlkin">${L("和别的事", "With other matters", "ほかの事項と")}</small>${l.join("")}${say ? `<p class="mlsay">${say[0]}${say[1]}</p>` : ""}` : "";
  };
  A.lineWhy = id => { redraw(() => { const s = state(); s.why = s.why === id ? "" : id; }); $(`[data-a=lineWhy][data-v="${id}"]`)?.focus({ preventScroll: true }); };
  const settleLink = (id, v) => { const s = state(); s.why = ""; Object.values(F().matters).forEach(m => { m.links = m.links.filter(x => x.replace("!", "") !== id); }); if (v) s.links.push(v); s.lately = v ? id : ""; if (id === "pair") { if (v) s.put.venue = [["table", L("报名表", "Signups", "申込表"), "data:signup", L("刚放进来", "Just added", "追加したばかり")]]; else delete s.put.venue; } if (v && s.first && waiting(NEED().find(q => q.id === s.first)?.k)) s.first = ""; };
  A.lineLink = v => { const id = v.replace("!", ""); redraw(() => settleLink(id, v)); $(`.mlf.rel [data-v="${id}"]`)?.focus({ preventScroll: true }); };
  A.lineCut = id => { const k = relations().find(x => x.id === id).kind; redraw(() => { settleLink(id, ""); if (["order", "clash"].includes(k)) state().dismissed.push(id); }); toast(k === "group" ? L("拿出来了", "Taken out", "外しました") : k === "affected" ? L("放回来了", "Put back", "元に戻しました") : L("解除了，两件各做各的", "Unlinked. Each goes its own way", "解除しました。それぞれ進めます")); };
  /* 去看看：在旁边打开变了的那样；看过就收起，它再变才再提 */
  A.lineSeen = id => { settleLink(id, id); beside(relations().find(x => x.id === id).v); };
  /* 改日子要回那件事所在的项目去改；改完两边都看得到 */
  A.lineTime = k => { A.lineThere(k); redraw(() => { const s = state(); s.open = ""; s.when = k; }); reveal(k); $(`[data-a=lineMoved][data-v="${k}|0"]`)?.focus({ preventScroll: true }); };
  A.lineMoved = v => { const [k, i] = v.split("|"), t = TIMES(k)[+i]; redraw(() => { state().when = ""; if (i !== "") F().moved = { [k]: t }; }, k); if (i !== "") toast(L(`改到 ${t}，投影仪不撞了`, `Moved to ${t}. The projector is free`, `${t}に変更。映写機は重なりません`), () => A.ws("p:me"), L("回个人空间", "Back to Personal", "個人スペースに戻る")); };
  A.linePass = id => { redraw(() => { const s = state(); s.dismissed.push(id); s.why = ""; }); toast(L("好，情况没变就不再提", "OK. Not raised again unless something changes", "了解。状況が変わらなければ再表示しません"), () => redraw(() => { const s = state(); s.dismissed = s.dismissed.filter(x => x !== id); })); };
  A.lineRecs = () => redraw(() => { state().recs = ""; });
  A.lineOther = k => { redraw(() => { const s = state(); s.view = "all"; s.lately = ""; s.open = k; }); reveal(k); back(k); };
  /* 日子撞不撞、是不是同一样东西，要读了才知道，交给助理；你按了才看，看的时候写明在读什么 */
  let looking = 0;
  A.lineLook = v => {
    clearTimeout(looking); if (v === "stop" || v === "ok") return redraw(() => { state().look = ""; });
    redraw(() => { const s = state(); s.look = "run"; s.grant = ""; s.lately = ""; });
    looking = setTimeout(() => { const s = state(); if (s.look !== "run") return; const me = project() === "p:me", id = me ? "gear" : "after", k = me ? "try" : "vol", hit = !s.rel.includes(id) && !linked(id) && (me ? ["p:river", "p:boat"].every(p => s.scope.includes(p)) && !F().moved : items().some(r => r.k === "venue") && !s.fin.vol); redraw(() => { s.look = hit ? "" : "none"; if (hit) { s.rel = [id, "share"]; s.view = "all"; } }); if (hit) reveal(k); }, 2200);
  };
  /* 要动手的事回那个项目去办，个人空间里只看 */
  A.lineThere = k => {
    const d = DATA()[k], q = { guide: "guide", signup: "npm" }[k], from = S.m; (F().matters ||= {})[d.p] ??= Object.assign(demo(), { r3: 1, order: WIDE.slice() });
    A.ws(d.p); open("lines"); const s = state(), go = q && !isDone(q); Object.assign(s, go ? { view: "go", first: q, open: "" } : { view: "all", open: k }); if (go) { s.first = ""; if (queue()[0]?.id !== q) s.first = q; } draw(); go ? $("#main .jq")?.focus({ preventScroll: true }) : (reveal(k), back(k));
    toast(L(`到「${WS()[d.p].t}」了`, `Now in ${WS()[d.p].t}`, `「${WS()[d.p].t}」に移動しました`), () => A.ws(from), L("回个人空间", "Back to Personal", "個人スペースに戻る"));
  };
  A.lineDue = v => {
    const s = state(), k = s.ask, on = s.view === "go" && s.began[k]; if (on) return finish(k, () => { if (v !== "") s.due[k] = DAYS()[+v]; s.ask = ""; });
    redraw(() => { if (v !== "") s.due[k] = DAYS()[+v]; s.ask = ""; }, k);
  };

  /* ---- 一行 ---- */
  /* 空的事项：选一个去处，建好的东西自动放进来；不想选就交给助理。只列这个项目在用的插件 */
  const startWith = (k, big) => `<div class="fx wrap mls1">${bt(I("spark") + L("让助理看着办", "Let the assistant handle it", "アシスタントに任せる") + (big ? "<kbd>↵</kbd>" : ""), "lineStart", k + "|ai", big ? "p" : "s")}${[["doc", "Pages", L("写一篇文稿", "Write a document", "文書を書く")], ["todo", "Todo", L("建成待办", "Make it a to-do", "ToDo にする")], ["cal", "Jelly", L("放进日历", "Put it on the calendar", "カレンダーに入れる")]].map(([h, p, t]) => bt(I(PK()[p][0]) + t, "lineStart", k + "|" + h, big ? "" : "s")).join("")}</div>`;
  /* 打开一件：里面每样东西写明在哪个插件，点哪样就去哪处理；拿出去只断开，不动原件 */
  const inside = r => {
    const l = r.o, one = l.length === 1 && l[0], mine = project() === r.p;
    return `<div class="mlo">${l.length ? `<small class="mlwh">${L("去哪里处理", "Where to work on it", "どこで進めますか")}</small>` + l.map(([i, n, v, w]) => `<div class="mlit">${rw({ i, n, a: "lineInto", v: r.k + "|" + v, r: `${w ? `<span class="hidn">${w}</span>` : ""}<b>${PN(v)}</b>` })}${mine ? ib("x", L("从这件事里拿出去", "Take it out of this matter", "この事項から外す"), "lineOut", r.k + "|" + v) : ""}</div>`).join("") : `<p>${L("还没连着什么。去哪里处理？建好的东西会自动放进来。", "Nothing linked yet. Where to work on it? What you make goes in here.", "まだ何もつながっていません。どこで進めますか？ 作ったものは自動でここに入ります。")}</p>${startWith(r.k)}`}${r.q ? `<button class="mlq" data-a="open" data-v="talk"><span>${L("「", "“", "「")}${r.q[0]}${L("」", "”", "」")}</span><small>${r.q[1]}</small></button>` : ""}${kin(r)}<div class="fx wrap mlif">${one ? bt(L(`去「${PN(one[2])}」处理`, `Open in ${PN(one[2])}`, `「${PN(one[2])}」で進める`), "lineInto", r.k + "|" + one[2], "s") : ""}${mine ? bt(I("plus") + L("放东西进来", "Add something", "追加する"), "linePut", r.k, "s q", `id="mlput-${r.k}" aria-haspopup="menu"`) : ""}${l.length ? `<small>${L("这里只记着它们在哪，东西还在各自的插件里", "Only links live here; the things stay in their plugins", "ここにあるのは場所の記録だけ。中身は各プラグインにあります")}</small>` : ""}</div></div>`;
  };
  const row = r => {
    const s = state(), local = project() === r.p, away = !local && !!s.r3, there = L(`去「${WS()[r.p]?.t}」办`, `Go to ${WS()[r.p]?.t}`, `「${WS()[r.p]?.t}」で進める`), open = !away && s.open === r.k, asks = queue().filter(q => q.k === r.k && !q.own), icons = away ? [] : [...new Set([...(r.type ? [kinds()[r.type][0]] : []), ...r.o.map(x => x[0])])], kind = [...new Set([...(r.type ? [kinds()[r.type][1]] : []), ...r.o.map(x => PN(x[2]))])].join(L("、", ", ", "、"));
    const tick = L("办完了", "Done", "完了にする") + " · " + r.t, mark = local && !r.s ? `<button class="mls0" data-a="lineTick" data-v="${r.k}" aria-label="${tick}" title="${L("办完了", "Done", "完了にする")}">${st("")}${I("check")}</button>` : `<span class="mls0">${st(r.s)}</span>`;
    const head = `${mark}<button class="mlm ${r.s === "run" ? "run" : ""}" ${away ? `data-a="lineThere" data-v="${r.k}" title="${there}"` : `data-a="lineOpen" data-v="${r.k}" aria-expanded="${open}"`}><span class="mln">${r.t}</span>${s.pin[r.k] ? I("pin") : ""}${icons.length ? `<span class="mli" role="img" title="${kind}" aria-label="${kind}">${icons.slice(0, 3).map(I).join("")}</span>` : ""}<span class="mlx">${r.x}</span><span class="mlw">${r.who === null || (s.by === 1 && !across()) ? "" : who(r.who)}<span>${r.w}</span></span></button>`;
    const more = local ? ib("more", L("更多", "More", "その他") + " · " + r.t, "lineMenu", r.k, "", `id="ml-${r.k}" aria-haspopup="menu" aria-expanded="${s.menu === r.k && S.pop === "at|matter"}"`) : away ? `<span class="ib mlgo" aria-hidden="true">${I("chev")}</span>` : "";
    const say = q => `<div class="mld">${r.k === "guide" ? "" : `<b>${q.q}</b>`}${q.body}${answers(q)}</div>`, ask = asks[0] && open ? say(asks[0]) : "";
    return `<div class="mlr ${open ? "on" : ""}" data-ml="${r.k}" data-fl="${r.k}" role="listitem" ${canMove() && local ? 'draggable="true"' : ""}><div class="mlh">${head}${more}</div>${ask}${open ? inside(r) : ""}${under(r)}</div>`;
  };
  const sect = (key, label, body, c = "") => `<section class="mlg ${c}" data-g="${key}"><h2 class="mlt" data-fl="g:${key}">${label}</h2><div class="mls" role="list">${body}</div></section>`;
  const input = big => { const g = state().editing === "group", t = g ? L("这一组叫什么", "Name the group", "グループ名") : L("记一件事，回车就有", "Name a matter, press Enter", "事項を書いて Enter"); return `<input class="tx soft ${big ? "mlb" : ""}" id="ml-title" aria-label="${t}" placeholder="${t}" value="${esc(state().draft)}">`; };
  const list = () => {
    const s = state(), rows = items(), out = [];
    if (across() || s.by) {
      const m = new Map(), by = r => across() ? [r.p, WS()[r.p].t] : s.by === 1 ? (r.who === null ? ["me", L("我", "Me", "自分")] : ["w" + r.who, ROLES()[r.who][0]]) : { you: ["0", L("等你定", "Needs you", "確認待ち")], run: ["1", L("在办", "Running", "作業中")] }[r.s] || ["2", L("还没动", "Not started", "未着手")];
      rows.forEach(r => { const [k, n] = by(r); m.has(k) || m.set(k, [n, []]); m.get(k)[1].push(r); });
      const at = Object.keys(WS()); [...m].sort(([a], [b]) => across() ? at.indexOf(a) - at.indexOf(b) : s.by === 2 ? a - b : 0).forEach(([k, [n, l]]) => out.push(sect(k, n, l.map(row).join("") + (k === "p:boat" && s.asleep ? `<button class="mla mlzz" data-a="ws" data-v="p:boat">${L("还有 1 件，打开「纸船工作室」后显示", "1 more. Open Paper Boat Studio to see it", "ほか 1 件。「紙舟スタジオ」を開くと表示されます")}${I("chev")}</button>` : ""))));
    } else names().forEach((n, g) => { const l = inGroup(g); if (l.length || g > 2) out.push(sect(g, n, l.map(row).join("") || `<p class="mle0">${L("还空着，拖一件过来", "Empty. Drag one here", "空です。ここへドラッグ")}</p>`)); });
    const add = s.editing === "group" ? input() : "";
    const past = [...s.order.filter(k => s.ended[k]).map(k => [k, DATA()[k]?.t || esc(s.added[k]), L("刚刚", "Just now", "たった今")]), ...(project() === "p:river" && s.status !== "empty" ? PAST() : [])];
    const ended = past.length && !s.by && !across() ? sect("done", L("办完", "Done", "完了"), `<button class="mla" data-a="lineDone" aria-expanded="${s.done}">${L(`${past.length} 件`, `${past.length}`, `${past.length} 件`)}${I(s.done ? "down" : "chev")}</button>` + (s.done ? past.map(([k, n, w]) => `<div class="mlr past" data-fl="${k}" role="listitem"><div class="mlh"><span class="mls0">${st("ok")}</span><span class="mlm"><span class="mln">${n}</span><span class="mlx"></span><span class="mlw">${w}</span></span>${s.ended[k] ? ib("undo", L("放回去", "Put back", "戻す"), "lineBack", k) : ""}</div></div>`).join("") : ""), "end") : "";
    return out.join("") + (add && sect("add", "", add, "add")) + ended;
  };

  /* ---- 要你的事，一次一件。先后只看事实：别的事在等它的、日子近的在前；理由写出来，随时能换一件先做 ---- */
  /* 个人空间里排别的项目的事：只有名字、日子和进度，要定的回那边定 */
  const farNeed = () => items().filter(r => far(r) && r.s === "you").map(r => ({ id: "far:" + r.k, k: r.k, own: 3, far: r.p, q: r.t, why: L(`等你定，${r.w}。`, `Needs your decision. ${r.w}.`, `確認待ち。${r.w}。`) + (r.k === "guide" && tied("signup") === "guide" ? L(`${qt(DATA().signup.t)}在等它。`, ` ${qt(DATA().signup.t)} is waiting for it.`, `${qt(DATA().signup.t)}がこれを待っています。`) : ""), body: "", free: [] }));
  const NEED = () => {
    if (project() === "p:me" && state().r3) return [...farNeed(), ...NEED0().filter(q => DATA()[q.k]?.p === "p:me" || state().added[q.k])];
    return NEED0();
  };
  const NEED0 = () => {
    const s = state(), east = S.done.guide !== 1, D = (id, k, why, free) => { const d = DEC.find(x => x.id === id); return { id, k, why, free, by: { guide: L("编辑改的", "changed by the editor", "編集が変更"), npm: L("开发者在等", "the developer is waiting", "開発者が待機中"), cap: L("场地通知里提到的", "raised by the venue notice", "会場のお知らせより") }[id], open: { guide: "doc:guide", npm: "code:signup", cap: "data:signup" }[id], q: d.q(), body: d.body(), from: d.from(), opts: d.opts.map(o => o.t()) }; };
    const G = DATA(), set = () => isDone("guide");
    return [
      D("guide", "guide", L("志愿者提醒要照它写，周五 10:00 也要发给观众。", "The volunteer reminder follows it, and it goes out Fri 10:00.", "ボランティアへの連絡はこれに合わせます。金 10:00 には観客へ送信。"), [["ok", G.guide.t, L("周五 10:00 自动发给 206 人", "Goes to 206 people on Fri 10:00", "金 10:00 に 206 人へ自動送信")], ["ok", G.vol.t, east ? L("引路的人改去东门", "The guides move to the east gate", "案内係は東門へ変更") : L("引路的人还在南门", "The guides stay at the south gate", "案内係は南門のまま")], ...(tied("signup") === "guide" ? [["you", G.signup.t, L("在等它，接着就轮到", "Waiting for this, so it comes next", "これを待っていて、次に出ます")]] : [])]),
      D("npm", "signup", (tied("signup") === "guide" && set() ? L(`${qt(G.guide.t)}做完了。`, `${qt(G.guide.t)} is done. `, `${qt(G.guide.t)}が終わりました。`) : "") + L("开发者停在这一步等你。", "The developer is stopped here, waiting.", "開発者がここで止まって待っています。"), [["run", G.signup.t, L("开发者接着写，写完来找你", "The developer carries on and comes back when done", "開発者が続け、終わったら知らせます")], ...(tied("guide") === "signup" ? [["you", G.guide.t, L("在等它，写完就轮到", "Waiting for this, so it comes next", "これを待っていて、次に出ます")]] : [])]),
      { id: "vol", k: "vol", own: 1, open: "doc:vol", from: L("志愿者提醒", "Volunteer reminder", "ボランティアへの連絡"), by: L("编辑写了前一半", "the editor wrote the first half", "前半は編集が作成"), why: L("编辑写到这里停了，这段只有你知道。", "The editor stopped here. Only you know this part.", "編集はここで止まっています。この段落を書けるのはあなただけ。"), q: L("把志愿者提醒写完，只差「行动不便的观众怎么走」", "Finish the volunteer reminder: just the step-free route", "ボランティアへの連絡を仕上げる：残りは段差のない経路だけ"),
        body: isDone("guide") ? `<p>${east ? L("引路的人已经照你刚定的改去东门了。", "The guides are already at the east gate, as you just decided.", "案内係は、先ほど決めたとおり東門に変わっています。") : L("引路的人还在南门，照你刚留的原稿。", "The guides stay at the south gate, as you kept it.", "案内係は、残した原稿のとおり南門のままです。")}</p>` : "", free: [["ok", G.vol.t, L("周五 15:00 到点叫你发", "Asks you to send it Fri 15:00", "金 15:00 に送信を知らせます")]] },
      s.extra && { ...D("cap", "signup", L("没人在等，今天定就行。", "Nobody is waiting. Any time today.", "待っている人はいません。今日中で大丈夫。"), [["ok", L("报名表", "Signups", "申込表"), L("夜场按 100 人算", "Night show counts to 100", "夜の回は 100 人で計算")]]), fresh: 1 },
      ...items().filter(r => r.new && (s.began[r.k] || s.first === r.k)).map(({ k, t: n }) => {
        const h = s.began[k], due = s.due[k], at = { todo: "Todo", cal: "Jelly" }[h];
        if (h === "doc") return { id: k, k, own: 1, open: "doc:mlnew", from: n, by: L("刚建好", "just made", "作成したばかり"), why: L("在文稿里建好了，已经放进这件事。", "Made in Documents and linked to this matter.", "文書に作成し、この事項に入れました。"), q: L(`写「${n}」`, `Write “${n}”`, `「${n}」を書く`), body: "", free: [["ok", n, L("写好后留在这件事里", "Stays in this matter once written", "書き終えてもこの事項に残ります")]], done: L(`「${n}」写好了`, `“${n}” is written`, `「${n}」を書き終えました`) };
        if (h === "ai") return { id: k, k, own: 2, q: n, body: "", why: "", free: [["run", L("助理", "Assistant", "アシスタント"), k === "party" ? L("找三处能坐 12 人的，对比写进文稿，好了来找你", "Finds three places for 12, compares them in a document, then comes to you", "12 人入れる店を 3 軒探し、文書で比べてお知らせします") : L("先想好怎么做，要用哪个插件由它挑，好了来找你", "Works out how, picks the plugin, then comes to you", "進め方とプラグインを選び、できたらお知らせします")]], done: L(`「${n}」交给助理了`, `“${n}” is with the assistant`, `「${n}」をアシスタントに任せました`) };
        if (at) return { id: k, k, own: 2, ask: s.ask === k, q: n, why: L("建好了，已经放进这件事。", "Made and linked to this matter.", "作成し、この事項に入れました。"), body: s.fin[k] ? "" : `<p>${L("哪天要？", "When is it due?", "いつまでですか？")}</p>`, free: s.fin[k] ? [["ok", PK()[at][1], due ? L(`${due}到点提醒你`, `Reminds you ${due}`, `${due}にお知らせします`) : L("先不定日子，想定时再定", "No date yet. Set one any time", "日付は未定。いつでも決められます")]] : [], done: h === "todo" ? L(`「${n}」建成待办了`, `“${n}” is a to-do now`, `「${n}」を ToDo にしました`) : L(`「${n}」放进日历了`, `“${n}” is on the calendar`, `「${n}」をカレンダーに入れました`) };
        return { id: k, k, own: 2, q: n, why: L("刚记的，还只有个名字。", "Just a name so far.", "まだ名前だけです。"), body: `<p>${L("去哪里处理？建好的东西会自动放进这件事里。", "Where to work on it? What you make goes into this matter.", "どこで進めますか？ 作ったものは自動でこの事項に入ります。")}</p>`, free: [] };
      })
    ].filter(Boolean);
  };
  const isFresh = r => r.new && !r.o.length && !r.w && !r.type && r.s !== "run" && !state().began[r.k];
  const over = q => (q.own ? state().fin[q.id] : isDone(q.id)), later = () => ({ ...(F().snz || {}), ...state().off });
  function queue() {
    const s = state(), live = new Set(items().map(r => r.k)), away = later(), l = NEED().filter(q => live.has(q.k) && !over(q) && !away[q.id] && (q.own !== 2 || q.ask || s.first === q.id) && (!waiting(q.k) || s.first === q.id)), i = l.findIndex(q => q.id === s.first);
    if (i > 0) l.unshift(...l.splice(i, 1)); return l;
  }
  const answers = q => q.own === 2 ? (q.ask ? `<div class="fx wrap">${DAYS().map((d, i) => bt(d, "lineDue", String(i))).join("")}${bt(L("先不定", "Not yet", "あとで決める"), "lineDue", "", "q")}</div>` : startWith(q.id, true)) : `<div class="fx wrap">${q.own ? bt(L("接着写", "Keep writing", "続きを書く") + "<kbd>↵</kbd>", "lineGo", q.id, "p") + bt(L("写完了", "It’s written", "書き終えた"), "lineDecide", q.id + "|0") : q.opts.map((t, i) => bt(t + (i ? "" : "<kbd>↵</kbd>"), "lineDecide", q.id + "|" + i, i ? (i > 1 ? "q" : "") : "p")).join("")}</div>`;

  /* 到点会来找你的：什么时候、哪件事、那时要你做什么。放一放的也在这里，按点回来 */
  const COMING = () => {
    const s = state(), G = DATA(), live = new Set(items().map(r => r.k)), away = later();
    if (project() === "p:me" && s.r3) {
      const at = (k, t, w = "", m = "") => live.has(k) && [t, k, G[k].t, [far(G[k]) ? WS()[G[k].p].t : "", w].filter(Boolean).join(" · "), m];
      return [
        ...NEED().filter(q => away[q.id]).map(q => { const [v, n, t] = LATER().find(x => x[0] === away[q.id]); return [v === "chg" ? n : t, q.k, q.q, L("你放一放的，点了现在就看", "You set it aside. Press to see it now", "後回しにしたもの。押すと今すぐ表示"), "", q.id]; }),
        waiting("signup") === "guide" && at("signup", L("前一件做完", "After that", "前の件のあと"), L(`在等${qt(G.guide.t)}`, `waiting for ${qt(G.guide.t)}`, `${qt(G.guide.t)}を待機中`)),
        at("vol", L("周五 15:00", "Fri 15:00", "金 15:00"), G.vol.x), at("try", F().moved?.try || L("周六 14:00", "Sat 14:00", "土 14:00"), gives("gear") === "try" ? L("日子要改", "needs a new time", "日時の変更が必要") : ""), at("setup", G.setup.w, gives("gear") === "setup" ? L("日子要改", "needs a new time", "日時の変更が必要") : ""), at("boat", G.boat.w, G.boat.x, "run"), at("feedback", L("周日", "Sun", "日")), at("rent", L("月底", "Month end", "月末"))
      ].filter(Boolean);
    }
    return [
      ...Object.keys(FRONT()).filter(waiting).map(k => { const o = qt(G[waiting(k)].t), q = NEED().find(x => x.k === k && !over(x)); return (!q || s.first !== q.id) && [L("前一件做完", "After that", "前の件のあと"), k, G[k].t, q ? L(`在等${o}，点了现在就做`, `Waiting for ${o}. Press to do it now`, `${o}を待機中。押すと今すぐ始めます`) : L(`在等${o}`, `Waiting for ${o}`, `${o}を待機中`), "", q?.id]; }),
      ...NEED().filter(q => away[q.id] && !over(q)).map(q => { const [v, n, t] = LATER().find(x => x[0] === away[q.id]); return [v === "chg" ? n : t, q.k, q.q, L("你放一放的，点了现在就看", "You set it aside. Press to see it now", "後回しにしたもの。押すと今すぐ表示"), "", q.id]; }),
      isDone("npm") && [L("写完就来", "When done", "完了後"), "signup", G.signup.t, L("开发者在写", "The developer is on it", "開発者が作業中"), "run"],
      isDone("guide") && [L("周五 10:00", "Fri 10:00", "金 10:00"), "guide", L("入场指引发给 206 位观众", "The guide goes to 206 people", "入場案内を 206 人に送信"), L("你定过了，到点就发", "Already decided, it just goes", "決定済み。時間になれば送信")],
      [L("周五 12:00", "Fri 12:00", "金 12:00"), "venue", G.venue.t, L("场地方还没回信，就问你要不要催", "If the venue is still silent, asks whether to nudge", "会場から返信がなければ、催促するか確認")],
      ...items().filter(r => s.run[r.k]).map(r => [L("好了就来", "When ready", "できしだい"), r.k, r.t, L("助理在办", "The assistant is on it", "アシスタントが作業中"), "run"]),
      s.fin.vol && [L("周五 15:00", "Fri 15:00", "金 15:00"), "vol", G.vol.t, L("叫你发出去", "Asks you to send it", "送信を知らせます")],
      ...items().filter(r => r.new && s.due[r.k]).map(r => [s.due[r.k], r.k, r.t, L("到点提醒你", "Reminds you", "時間になればお知らせ")]),
      [L("周日", "Sun", "日"), "feedback", G.feedback.t, L("放映完再说", "After the show", "上映のあとで")],
      [L("月底", "Month end", "月末"), "rent", G.rent.t, ""]
    ].filter(x => x && live.has(x[1]));
  };
  const PASTS = () => [[L("周一 11:30", "Mon 11:30", "月 11:30"), L("给场地方去信，问露台能用到几点", "Asked the venue how late the terrace is free", "テラスを何時まで使えるか会場に問い合わせ")], [L("昨天 16:05", "Yesterday 16:05", "昨日 16:05"), L("开发者排好了两个场次", "The developer laid out two sessions", "開発者が二つの回を用意")], [L("今天 09:12", "Today 09:12", "今日 09:12"), L("编辑照场地通知改好了第二段", "The editor updated paragraph two from the venue notice", "編集が会場の通知に合わせて第 2 段落を更新")]];

  const result = q => (q.done ? q.done : q.own ? L("志愿者提醒写完了", "The volunteer reminder is written", "ボランティアへの連絡を書き終えました") : DEC.find(d => d.id === q.id).opts[S.done[q.id]].then());
  const j = (c, node, body, x = "") => `<div class="j ${c}" ${x}><i>${node}</i><div>${body}</div></div>`;
  const go = () => {
    const s = state(), all = NEED(), just = s.just && all.find(q => q.id === s.just), q = queue(), now = just || q[0], next = just ? q : q.slice(1), river = project() === "p:river";
    const past = river ? (s.older ? PASTS().map(([t, n]) => j("jok old", "", `<time>${t}</time><span>${n}</span>`, "data-fl=\"p" + t + "\"")).join("") : j("jok jmore", "", `<button class="mla" data-a="lineOlder">${L("之前发生的", "Earlier", "これまで")}</button>`)) : "";
    const made = all.filter(x => over(x) && x !== just).map(x => j("jok", I("check"), `<span class="jt">${result(x)}</span>${bt(L("改", "Change", "変更"), "lineRedo", x.id, "q s")}`, `data-fl="${x.id}"`)).join("");
    /* 读的顺序就是做的顺序：为什么是它、问什么、改了什么、怎么选；带动什么是选完才要看的，放在最后。先放一放不是答案，单独在右上角 */
    const free = now && now.free.length && `<div class="jf ${just ? "lit" : ""}"><small>${just ? L("动起来了", "Now moving", "動き出しました") : now.own ? L("写完以后", "Once written", "書き終えたら") : L("定下以后", "After that", "決めると")}</small><div>${now.free.map(([m, n, w], i) => `<p style="--i:${i}">${just ? st(m) : `<i>→</i>`}<b>${n}</b><span>${w}</span></p>`).join("")}</div></div>`;
    /* 来源：在哪个插件、哪一样、谁提的；点了就去那里 */
    const from = now && !just && now.open ? `<button class="org jo" data-a="lineGo" data-v="${now.id}">${I(meta(now.open).i)}<b>${PN(now.open)}</b><span class="el">${now.from}</span><span>· ${now.by}</span>${I("chev")}</button>` : "";
    const stage = now ? j("jnow" + (just ? " just" : ""), just ? I("check") : "", `<div class="jk"><b>${just ? (now.own === 2 ? L("开始了", "Started", "開始") : now.own ? L("写完了", "Written", "完了") : L("定了", "Decided", "決定")) : now.own === 2 ? (now.ask ? L("定个日子", "Pick a day", "日付を決める") : L("从这件开始", "Start this one", "これを始める")) : now.own === 3 && s.first !== now.id ? L("先办这件", "Do this first", "まずこの件") : s.first === now.id && queue().length > 1 ? L("你挑的，先做它", "Your pick", "自分で選んだもの") : now.own ? L("现在写这个", "Now, write this", "いまはこれを書く") : now.id === "npm" && tied("signup") === "guide" && isDone("guide") ? L("轮到它了", "Its turn", "この件の番です") : L("先定这件", "Decide this first", "まずこれを決める")}</b><span>${just ? "" : now.why}</span>${just ? "" : bt(I("clock") + L("先放一放", "Set aside", "あとで"), "lineOff", now.id, "q s", 'id="ml-off" aria-haspopup="menu"')}</div><h2 class="jq jt" tabindex="-1">${just ? result(now) : now.q}</h2><div class="jb">${now.body}${from}</div><div class="ja">${just ? bt(L("撤销", "Undo", "元に戻す"), "lineRedo", now.id) : now.own === 3 ? `<div class="fx wrap">${bt(L(`去「${WS()[now.far].t}」办`, `Go to ${WS()[now.far].t}`, `「${WS()[now.far].t}」で進める`) + "<kbd>↵</kbd>", "lineThere", now.k, "p")}</div>` : answers(now)}</div>${free || ""}${just ? "" : tell(now.k, !now.far)}`, `data-fl="${now.id}"`)
      : (() => { const all = COMING(), run = all.find(x => x[4] === "run"), c = all.find(x => x[4] !== "run" && x[1] !== "guide" && !waiting(x[1])); return j("jnow clear", I("check"), `<h2 class="jq jt" tabindex="-1">${L("现在没你的事了", "Nothing needs you right now", "いま必要な用事はありません")}</h2><p class="jc">${run ? L(`「${run[2]}」写完会来找你。`, `“${run[2]}” comes to you when it’s written. `, `「${run[2]}」は終わりしだいお知らせします。`) : ""}${c ? L(`${run ? "再下一次" : "下次找你"}是${c[0]}，${c[2]}。`, `${run ? "After that" : "Next"}: ${c[0]}, ${c[2]}.`, `${run ? "その次" : "次"}は ${c[0]}、${c[2]}。`) : ""}</p>`, 'data-fl="clear"'); })();
    /* 刚排到后面的那件，原处先留一行说清楚、能反悔；去做别的时才收走 */
    const said = s.lately && telling(), left = said && waiting(said.k) && all.find(q => q.k === said.k && !over(q) && s.first !== q.id), kept = left ? j("jnext", "", tell(said.k, true), `data-fl="${left.id}"`) : "", rank = all.map(q => q.id), spot = kept ? next.filter(q => rank.indexOf(q.id) < rank.indexOf(left.id)).length : -1;
    const queued = next.map((x, i) => (i === spot ? kept : "") + j("jnext" + (i ? " far" : ""), "", `<button class="jx" data-a="lineFirst" data-v="${x.id}"><span class="jt">${x.q}</span>${x.fresh ? `<em>${L("刚来的，排在后面", "Just in, queued", "いま届いた。後ろに追加")}</em>` : ""}${x.far ? `<em>${WS()[x.far].t}</em>` : ""}<small>${L("先做这件", "Do this first", "先にする")}</small></button>${tell(x.k, !x.far)}`, `data-fl="${x.id}"`)).join("") + (spot === next.length ? kept : "");
    const end = now ? j("jend", I("flag"), `<span class="jt">${L("做到这里，就没你的事了", "Get here and you’re free", "ここまで終われば手が空きます")}</span>`, 'data-fl="end"') : "", com = COMING();
    const rest = com.length ? j("jthen head", "", `<small>${L("这些到点会来找你，不用记", "These come to you when it’s time. No need to remember", "時間になればお知らせします。覚えておく必要はありません")}</small>`, 'data-fl="head"') + com.map(([t, k, n, w, m, id]) => j("jthen", m ? st(m) : "", `<button class="jx" data-a="${id ? "lineNow" : s.r3 && far(DATA()[k] || { p: project() }) ? "lineThere" : "lineSee"}" data-v="${id || k}" ${id || (s.r3 && project() === "p:me") ? "" : `aria-expanded="${s.open === k}"`}><time>${t}</time><span>${n}</span><small>${w}</small></button>${!id && s.open === k ? inside(items().find(r => r.k === k)) : ""}${kept || [now, ...next].some(q => q?.k === k) ? "" : tell(k)}`, `data-fl="c${id || k}"`)).join("") : "";
    /* 只有名字、还没动的：不催，也不会丢；点一件就从它开始 */
    const fresh = items().filter(r => isFresh(r) && r.k !== now?.id && !waiting(r.k)), idle = fresh.length ? j("jthen head", "", `<small>${L("还没开始的", "Not started", "まだ始めていないもの")}</small>`, 'data-fl="idle"') + fresh.map(r => j("jthen", "", `<button class="jx jn0" data-a="lineFirst" data-v="${r.k}"><span class="jt">${r.t}</span><small>${L("从这件开始", "Start this one", "これを始める")}</small></button>`, `data-fl="${r.k}"`)).join("") : "";
    return `<div class="mlj" style="padding-bottom:${s.pad}px">${past}${made}${stage}${queued}${end}${rest}${idle}</div>`;
  };

  REG.lines.render = id => {
    const s = state(), byName = [L("按组", "By group", "グループ別"), L("按谁在办", "By person", "担当別"), L("按状态", "By status", "状態別")];
    const st0 = { load: 1, off: 1, error: 1 }[s.status], empty = !st0 && !items().length;
    const tools = st0 || empty ? "" : (s.view === "all" && !across() ? bt(byName[s.by] + I("down"), "lineBy", "", "q s", 'id="ml-by" aria-haspopup="menu"') : "") + seg(s.view, [["go", L("顺着做", "In order", "順番に")], ["all", L("全部", "All", "すべて")]], "lineView");
    const scope = project() === "p:me" && !st0 ? `<div class="mlsc">${L("也看", "Also show", "ほかに表示")}${["p:river", "p:boat"].filter(visible).map(p => bt((s.scope.includes(p) ? I("check") : "") + WS()[p].t, "lineScope", p, "s", `aria-pressed="${s.scope.includes(p)}"`)).join("")}</div>` : "";
    /* 勾一个就是把那个项目的事项给你和个人助理看，勾之前和勾之后都写明，撤销就在旁边 */
    const n = items().length, [gp, gon] = (s.grant || "|").split("|"), P = gp && WS()[gp].t, line = !s.r3 || st0 ? "" : s.look === "run" ? st("run") + `<span>${project() === "p:me" ? L(`助理在看这 ${n} 件事的名字、日子和进度`, `The assistant is reading the names, dates and progress of these ${n}`, `アシスタントが ${n} 件の名前・日時・進み具合を確認中`) : L(`助理在读这 ${n} 件事，看有没有撞在一起的`, `The assistant is reading these ${n} for clashes`, `アシスタントが ${n} 件を読み、重なりがないか確認中`)}</span>` + bt(L("停下", "Stop", "停止"), "lineLook", "stop", "s q")
      : s.look === "none" ? `<span>${L("看过了，没有别的关联。", "Checked. No other links.", "確認しました。ほかに関連はありません。")}</span>` + bt(L("好", "OK", "OK"), "lineLook", "ok", "s q")
      : gp ? (gon ? `<span>${L(`你和个人助理现在能看「${P}」的事项。只能看，要改去那边改。`, `You and your personal assistant can now see the matters in ${P}. View only; changes happen there.`, `あなたと個人アシスタントが「${P}」の事項を見られます。閲覧のみ、変更はそのプロジェクトで。`)}</span>` + bt(L("撤销", "Undo", "元に戻す"), "lineScope", gp, "s q") : `<span>${L(`「${P}」的事项收走了，个人助理也看不到了。连过的先留着，重新勾上就回来。`, `Matters in ${P} are gone from here, for your assistant too. Links are kept and return if you tick it again.`, `「${P}」の事項は表示されず、個人アシスタントからも見えません。関連付けは残り、再度選ぶと戻ります。`)}</span>`)
      : project() === "p:me" && !s.scope.length ? `<span>${L("勾上以后，你和个人助理都能看那个项目的事项。", "Once ticked, you and your personal assistant can see that project’s matters.", "選ぶと、あなたと個人アシスタントがそのプロジェクトの事項を見られます。")}</span>` : "";
    const status = line ? `<p class="mlgr" role="status">${line}</p>` : "";
    /* 日期和切换固定在上面，只有下面这条线滚动；两面共用同一排，切换时也不动 */
    const head = `<div class="mlhead"><div class="lh"><h1 class="jh">${L("今天", "Today", "今日")}<span>${L("12 月 17 日，周四", "Thu, December 17", "12月17日（木）")}</span></h1>${st0 || empty ? "" : bt(I("plus") + `<span>${L("记一件事", "Add a matter", "事項を追加")}</span>`, "lineJot", "head", "q s", `id="ml-new" aria-haspopup="dialog" aria-label="${L("记一件事", "Add a matter", "事項を追加")}"`)}<span class="sp"></span>${s.r3 && s.view === "all" && !st0 && !empty ? bt(I("spark") + `<span>${L("让助理看看", "Check links", "AI に確認")}</span>`, "lineLook", "", "q s", `id="ml-look" title="${L("看看有没有撞在一起的事", "Looks for matters that clash", "重なる事項がないか確認")}" aria-label="${L("让助理看看", "Ask the assistant", "アシスタントに確認")}" ${s.look === "run" ? "disabled" : ""}`) : ""}${tools}</div>${scope}${status}</div><div class="sc ml">`;
    if (s.status === "load") return head + `<div class="mlk" role="status" aria-label="${L("正在读取事项", "Loading matters", "事項を読み込み中")}">${[46, 62, 38, 54].map(w => `<i style="--w:${w}%"></i>`).join("")}</div>${bt(L("模拟读完", "Simulate completion", "読み込みを再現"), "lineRead", "", "", "data-demo")}</div>`;
    if (st0) return head + `<div class="mln1" role="status"><p>${s.status === "off" ? L("这个项目你看不了了。", "You no longer have access to this project.", "このプロジェクトは閲覧できなくなりました。") : L("没读到事项。东西都在，再试一次就行。", "Couldn’t load the matters. Nothing is lost, try again.", "事項を読み込めませんでした。データは残っています。")}</p>${s.status === "off" ? bt(L("回个人空间", "Back to Personal", "個人スペースに戻る"), "ws", "p:me") : bt(L("再试一次", "Try again", "再試行"), "lineRead", "")}</div></div>`;
    if (empty) return head + `<div class="mln1"><p>${L("手头有什么事？", "What are you working on?", "いま何を進めていますか？")}</p>${input(true)}</div></div>`;
    return head + (s.view === "go" ? go() : list()) + "</div>";
  };

  /* ---- 动作 ---- */
  A.lineRead = () => redraw(() => state().status = "");
  A.lineView = v => { redraw(() => { const s = state(); s.view = v; s.open = ""; s.lately = ""; s.grant = ""; }); $(`[data-a=lineView][data-v="${v}"]`)?.focus(); };
  /* 打开的那件要整个看得见：下沿被底栏的渐变挡住时，正文自己往上让 */
  const reveal = (k, q = `#main [data-ml="${k}"]`) => { const x = $(q), sc = x?.closest(".sc"); if (!x) return; const over = x.getBoundingClientRect().bottom + 28 - $("#cap").getBoundingClientRect().top + 24; if (over > 0) sc.scrollBy({ top: Math.min(over, x.getBoundingClientRect().top - sc.getBoundingClientRect().top - 12), behavior: still() ? "auto" : "smooth" }); };
  A.lineOpen = k => { redraw(() => { const s = state(); s.open = s.open === k ? "" : k; s.ask = ""; s.lately = ""; }, k); if (state().open) reveal(k); };
  A.lineDone = () => { redraw(() => state().done = !state().done); $("[data-a=lineDone]")?.focus(); };
  A.lineOlder = () => redraw(() => state().older = true);
  A.lineScope = p => { redraw(() => { const s = state(); s.scope = s.scope.includes(p) ? s.scope.filter(x => x !== p) : s.scope.concat(p); s.open = ""; s.look = ""; s.grant = p + "|" + (s.scope.includes(p) ? 1 : ""); }); $(`[data-a=lineScope][data-v="${p}"]`)?.focus(); };
  /* 定下一件：先看见它带动了什么，再让下一件上来；刚换上来的一小会儿不接受按键，免得连着按回车定错 */
  let beat = 0;
  /* 眼前这件一直停在同一个高度：办完的往上收，下一件顶到原来的位置 */
  const park = () => {
    const s = state(), box = $("#main .mlj"), sc = box?.closest(".sc"), n = box && $(".jnow", box); if (!n) return; box.style.paddingBottom = "0px"; s.pad = 0;
    if (n.classList.contains("clear")) { sc.scrollTop = 0; return; }
    const want = n.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop - 58, room = sc.scrollHeight - sc.clientHeight; if (want > room) { s.pad = Math.ceil(want - room); box.style.paddingBottom = s.pad + "px"; } sc.scrollTop = Math.max(0, want);
  };
  const settle = () => {
    const s = state(); if (!s.just || s.hold) return; const next = () => { s.just = null; s.first = ""; s.lately = ""; s.calm = Date.now() + 500; };
    if (S.ride) { fly("step", () => { next(); const q = queue()[0]; q ? open(q.open) : draw(); }); return settled(); }
    glide(() => { next(); draw(); park(); }); ($("#main .mlj .jnow .ja .p") || $("#main .mlj .jq"))?.focus({ preventScroll: true });
    if (!still()) $("#main .mlj .jnow")?.animate([{ transform: "scaleY(0)", transformOrigin: "top" }, { transform: "scaleY(1)", transformOrigin: "top" }], { duration: 420, easing: "cubic-bezier(.2,.8,.2,1)", pseudoElement: "::before" });
  };
  A.lineDecide = v => {
    const s = state(), [id, i] = v.split("|"), q = NEED().find(x => x.id === id); if (!q || Date.now() < s.calm || s.just) return;
    clearTimeout(beat); if (s.view === "go" || S.ride) s.just = id;
    if (q.own) { s.fin[id] = 1; draw(); } else if (s.view === "go") { decide(id, +i); $(".toast")?.remove(); } else glide(() => decide(id, +i)); /* 「顺着做」里撤销就在原处，之后那一行也一直能改，不另弹提示 */
    if (s.view === "go" || S.ride) beat = setTimeout(settle, 1500); else back(q.k);
  };
  const finish = (k, fn) => { const s = state(); clearTimeout(beat); redraw(() => { fn(); s.fin[k] = 1; s.just = k; }); beat = setTimeout(settle, 1500); };
  A.lineStart = v => {
    const [k, how] = v.split("|"), s = state(); if (Date.now() < s.calm) return;
    if (how === "ai") { const f = () => { s.began[k] = "ai"; s.run[k] = 1; s.open = ""; }; return s.view === "go" && s.first === k ? finish(k, f) : redraw(() => { f(); s.fin[k] = 1; }); }
    if (how === "doc") { s.put[k] = [["doc", items().find(r => r.k === k).t, "doc:mlnew", ""]]; s.began[k] = "doc"; s.open = ""; s.words2 = ""; return A.lineGo(k); }
    redraw(() => { s.began[k] = how; s.types[k] = how === "todo" ? 1 : 2; s.ask = k; s.open = ""; if (s.view === "go") s.first = k; }, k);
  };
  A.lineRedo = id => { clearTimeout(beat); redraw(() => { const s = state(); delete S.done[id]; for (const o of [s.fin, s.began, s.run, s.types, s.due, s.put]) if (o !== s.types || s.began[id] || s.added[id] || id === "party") delete o[id]; s.just = null; s.hold = false; s.first = id; }); $("#main .jq")?.focus({ preventScroll: true }); };
  /* ==== 去插件里做的时候，这条线收到左边目录的位置，陪着一件一件往下 ====
     S.ride："line" 左边是这条线，"dir" 左边先看目录。地方不够时收成正文上面的一条。 */
  const rail = () => {
    const s = state(), all = NEED(), just = s.just && all.find(q => q.id === s.just), q = queue(), now = just || q[0], next = just ? q : q.slice(1), at = now && cur() === now.open;
    const made = all.filter(x => over(x) && x !== just).map(x => j("jok", I("check"), `<span class="jt el" title="${esc(result(x))}">${result(x)}</span>`, `data-fl="${x.id}"`)).join("");
    const stage = now ? j("jnow" + (just ? " just" : ""), just ? I("check") : "", `<button class="jq jt" data-a="lineHere" data-v="${now.id}">${just ? result(now) : now.q}</button>${just ? `<div class="jf lit"><div>${now.free.map(([m, n, w], i) => `<p style="--i:${i}">${st(m)}<span>${w}</span></p>`).join("")}</div></div>${bt(L("撤销", "Undo", "元に戻す"), "lineRedo", now.id, "q s")}` : now.own ? `<p class="jr">${now.why}</p>${bt(L("写完了，下一件", "Done, next", "書き終えた。次へ"), "lineDecide", now.id + "|0", "p s")}` : `<p class="jr">${at ? L("在右边定，定完下一件自己上来。", "Decide on the right. The next one follows.", "右側で決めると、次が上がってきます。") : now.why}</p>${at ? "" : bt(L("回到这件", "Back to this", "この件に戻る"), "lineHere", now.id, "s")}`}`, `data-fl="${now.id}"`)
      : j("jnow clear", I("check"), `<b class="jq jt">${L("现在没你的事了", "Nothing needs you right now", "いま必要な用事はありません")}</b><p class="jr">${L("其余的到点会来找你。", "The rest will come to you.", "あとは時間になればお知らせします。")}</p>${bt(L("收起这条线", "Put the line away", "この線をしまう"), "lineLeave", "", "s")}`, 'data-fl="clear"');
    return `<div class="mlrail">${made}${stage}${next.map((x, i) => j("jnext" + (i ? " far" : ""), "", `<button class="jx" data-a="lineFirst" data-v="${x.id}"><span class="jt">${x.q}</span></button>`, `data-fl="${x.id}"`)).join("")}${now ? j("jend", I("flag"), `<span class="jt">${L("到这里就没你的事了", "Then you’re free", "ここまでで手が空きます")}</span>`, 'data-fl="end"') : ""}</div>`;
  };
  const railHead = () => `<div class="rlh">${[["line", L("今天", "Today", "今日")], ["dir", L("目录", "Directory", "目次")]].map(([v, t]) => `<button data-a="lineSide" data-v="${v}" aria-pressed="${S.ride === v}">${t}</button>`).join("")}<span class="sp"></span>${ib("max", L("展开整条线", "Open the whole line", "線全体を開く"), "lineWide")}</div>`;
  /* 从整页到左边、从左边回整页，都是同一条线在动：圆点走直线，字跟着缩放，线段跟着收拢 */
  const EASE = "cubic-bezier(.45,.05,.15,1)";
  const mark = () => { const o = {}; $$("#main [data-fl]").forEach(x => { const n = $(":scope>i", x), t = $(".jt", x); if (!n || !t || !x.offsetParent) return; const a = x.getBoundingClientRect(), b = n.getBoundingClientRect(), c = t.getBoundingClientRect(); o[x.dataset.fl] = { x: b.left + b.width / 2, y: b.top + b.height / 2, top: a.top, end: a.bottom, tx: c.left, ty: c.top, fs: parseFloat(getComputedStyle(t).fontSize) }; }); return o; };
  let landing = 0;
  function fly(way, fn) {
    const app = $(".app"), a = mark(), ct = $("#main .pn.foc .ct") || $("#main .ct"), box = ct?.getBoundingClientRect(), root0 = app.getBoundingClientRect(), before = cur();
    const ghost = ct && !still() ? ct.cloneNode(true) : null, y = ct && $(".sc", ct)?.scrollTop;
    fn(); $$(".mlghost").forEach(x => x.remove()); if (still()) return;
    const swap = before !== cur();
    if (ghost && swap) {
      ghost.classList.add("mlghost"); $$("[id]", ghost).forEach(x => x.removeAttribute("id")); $$("[data-fl]>i,[data-fl] .jt", ghost).forEach(x => { x.style.visibility = "hidden"; }); $$("[data-a],[contenteditable]", ghost).forEach(x => { x.removeAttribute("data-a"); x.removeAttribute("contenteditable"); });
      const p = $("#main .paper"), css = getComputedStyle(p); Object.assign(ghost.style, { left: box.left - root0.left + "px", top: box.top - root0.top + "px", width: box.width + "px", height: box.height + "px" }); ["--pl", "--pr", "--mw"].forEach(k => ghost.style.setProperty(k, ct.closest(".paper")?.style.getPropertyValue(k) || css.getPropertyValue(k))); ghost.inert = true; ghost.setAttribute("aria-hidden", "true");
      app.append(ghost); const g = $(".sc", ghost); if (g) g.scrollTop = y || 0;
      ghost.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: way === "step" ? "translateY(-14px)" : "none" }], { duration: 180, easing: "ease-out", fill: "forwards" }).onfinish = () => ghost.remove();
      const into = $("#main .pn.foc .ct"); if (into && way !== "out") into.animate([{ opacity: 0, transform: way === "in" ? "translateX(36px)" : "translateY(20px)" }, { opacity: 1, transform: "none" }], { duration: way === "in" ? 480 : 380, delay: way === "in" ? 220 : 120, easing: "cubic-bezier(.2,.8,.2,1)", fill: "backwards" });
    }
    const b = mark(), time = way === "step" ? 460 : 720; app.classList.add("mlflying"); clearTimeout(landing); landing = setTimeout(() => app.classList.remove("mlflying"), time + 120);
    $$("#main .mlrail>.j,#main .mlj>.j,#main .mlstrip").forEach((x, i) => {
      const A = a[x.dataset.fl], B = b[x.dataset.fl], o = { duration: time, easing: EASE, fill: "backwards" };
      if (!A || !B) return x.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 260, delay: way === "step" ? 120 : 280, easing: "ease-out", fill: "backwards" });
      x.animate([{ transform: `translate(${A.x - B.x}px,${A.y - B.y}px)` }, { transform: "none" }], o);
      $(".jt", x).animate([{ transformOrigin: "0 0", transform: `translate(${A.tx - A.x - B.tx + B.x}px,${A.ty - A.y - B.ty + B.y}px) scale(${A.fs / B.fs})` }, { transformOrigin: "0 0", transform: "none" }], o);
      const down = B.end - B.y, up = B.y - B.top; if (down > 1) x.animate([{ transformOrigin: "top", transform: `scaleY(${(A.end - A.y) / down})` }, { transformOrigin: "top", transform: "none" }], { ...o, pseudoElement: "::after" }); if (up > 1) x.animate([{ transformOrigin: "bottom", transform: `scaleY(${(A.y - A.top) / up})` }, { transformOrigin: "bottom", transform: "none" }], { ...o, pseudoElement: "::before" });
      [...x.children].flatMap(d => (d.tagName === "DIV" ? [...d.children] : [])).filter(d => !d.classList.contains("jt") && !d.querySelector(".jt")).forEach(d => d.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240, delay: time * .5, easing: "ease-out", fill: "backwards" }));
    });
    const h = $("#main .rlh"); if (h && way === "in") h.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 260, delay: 300, fill: "backwards" });
  }
  /* 到了要写的地方，光标直接停在那一段 */
  const settled = () => { const w = $("#mlwrite"); if (!w) return; w.focus({ preventScroll: true }); const g = getSelection(); g.selectAllChildren(w); g.collapseToEnd(); };
  const ride = id => { const s = state(), q = NEED().find(x => x.id === id); if (!q) return; clearTimeout(beat); s.just = null; if (queue()[0]?.id !== id) s.first = id; if (!S.ride) S.rideWas = S.dirOn; S.ride = "line"; S.dirOn = true; open(q.open); };
  A.lineGo = id => { fly("in", () => ride(id)); settled(); };
  A.lineHere = id => { if (cur() === NEED().find(x => x.id === id)?.open) return settled(); fly("step", () => ride(id)); settled(); };
  A.lineSide = v => { S.ride = v; draw(); $(`[data-a=lineSide][data-v="${v}"]`)?.focus(); };
  const leave = () => { S.ride = null; S.dirOn = !!S.rideWas; };
  A.lineWide = () => { fly("out", () => { leave(); state().view = "go"; open("lines"); park(); }); };
  A.lineLeave = () => { leave(); draw(); };
  document.addEventListener("input", e => { if (e.target.id === "mlwrite") state()[cur() === "doc:mlnew" ? "words2" : "words"] = e.target.textContent; });
  addEventListener("DOMContentLoaded", () => {
    const dir = DIR; DIR = (id, i, full) => (S.ride && id !== "lines" ? railHead() + (S.ride === "line" ? rail() : dir(id, i, full)) : dir(id, i, full));
    /* 在原处定的，和在线上定的是同一件：线照样往下走 */
    const was = decide; decide = (id, i) => { const s = state(), hit = S.ride && NEED().some(q => q.id === id); if (hit) { clearTimeout(beat); s.just = id; } was(id, i); if (hit) { $(".toast")?.remove(); beat = setTimeout(settle, 1500); } };
    const tab = A.tab; A.tab = v => (S.ride && v.endsWith("|lines") ? A.lineWide() : tab(v));
    const ws = A.ws; A.ws = v => { if (S.ride) leave(); ws(v); };
    const tour = A.tour; A.tour = v => { S.ride = null; tour(v); };
    const d0 = draw; draw = function () {
      d0(); if (!S.ride || cur() === "lines") return; const p = $("#main .pn.foc .paper"); if (!p?.classList.contains("nar") || p.classList.contains("dside")) return;
      const s = state(), just = s.just && NEED().find(q => q.id === s.just), now = just || queue()[0];
      $(".ct", p)?.insertAdjacentHTML("afterbegin", `<div class="mlstrip j ${now ? just ? "jnow just" : "jnow" : "jnow clear"}" data-fl="${now?.id || "clear"}"><i>${just || !now ? I("check") : ""}</i><div><button class="jt el" data-a="${now ? "lineHere" : "lineWide"}" data-v="${now?.id || ""}">${now ? just ? result(now) : now.q : L("现在没你的事了", "Nothing needs you right now", "いま必要な用事はありません")}</button>${!now ? bt(L("收起", "Close", "閉じる"), "lineLeave", "", "s q") : just ? bt(L("撤销", "Undo", "元に戻す"), "lineRedo", now.id, "s q") : now.own ? bt(L("写完了", "Done", "書き終えた"), "lineDecide", now.id + "|0", "s p") : cur() === now.open ? "" : bt(L("回到这件", "Back", "戻る"), "lineHere", now.id, "s")}${ib("max", L("展开整条线", "Open the whole line", "線全体を開く"), "lineWide")}</div></div>`);
    };
    const vm = REG["doc:vol"].meta; REG["doc:vol"].meta = () => { const m = vm(), s = F().matters?.[project()]; return S.mlown && s ? { ...m, busy: 0, sub: s.fin.vol ? L("已存", "Saved", "保存済み") : L("轮到你写", "Your turn to write", "あなたの番です") } : m; };
    const vol = REG["doc:vol"].render; REG["doc:vol"].render = id => {
      const s = F().matters?.[project()], own = s && S.mlown && project() === "p:river"; if (!own) return vol(id);
      const doc = vol(id), page = S.done.guide === 1 ? doc.replace("两位同事去东门", "两位同事去南门").replace("go to the east gate", "go to the south gate") : doc;
      return page.replace(/<p class="low">[^]*?<\/p>/, s.fin.vol ? `<p>${esc(s.words) || L("行动不便的观众从东门坡道进，志愿者陪到座位。", "Guests who need a step-free route use the east gate ramp; a volunteer walks them to their seats.", "段差が難しい方は東門のスロープから。ボランティアが席まで案内します。")}</p>` : `<p id="mlwrite" contenteditable="true" role="textbox" aria-label="${L("行动不便的观众怎么走", "The step-free route", "段差のない経路")}" data-ph="${L("行动不便的观众怎么走？接着写…", "How do guests who need a step-free route get in? Keep writing…", "段差が難しい方はどこから？続きを書く…")}">${esc(s.words)}</p>`);
    };
    /* 对话里说一句也能记。真正认出「这是要记一件事」的是模型，原型只拿这个开头演示 */
    const say = send; send = text => {
      const t = (text ?? $("#say").value).trim(), m = t.match(/^(?:记一件事|add a matter|事項を追加)[：:]\s*(.+)$/i), box = m && (S.msgs[subKey(scope())] ||= []); say(text); if (!m) return;
      const one = box.at(-1), n = esc(m[1]); one.mem = true; setTimeout(() => { const k = make(m[1]); one.ack = L(`记下了「${n}」，在「事项」的「还没开始的」里。要我现在开始吗？`, `Noted “${n}” under Not started in Matters. Shall I start now?`, `「${n}」を「事項」の「まだ始めていないもの」に追加しました。始めますか？`); draw(); if (cur() === "lines") land($(`#main [data-fl="${k}"] .jx`)); }, 700);
    };
    REG["doc:mlnew"] = { meta: () => { const s = state(), k = Object.keys(s.began).find(x => s.began[x] === "doc"), r = k && items().find(x => x.k === k); return { t: r ? r.t : L("新文稿", "New document", "新しい文書"), i: "doc", list: "pages", sub: k && s.fin[k] ? L("已存", "Saved", "保存済み") : L("轮到你写", "Your turn to write", "あなたの番です") }; }, render: id => `${hd(id)}<div class="sc"><article class="doc"><h1 contenteditable="true">${meta(id).t}</h1><p id="mlwrite" contenteditable="true" role="textbox" aria-label="${L("正文", "Body", "本文")}" data-ph="${L("从这里开始写…", "Start writing…", "ここから書く…")}">${esc(state().words2)}</p></article></div>` };
    if (S.ride) draw();
  });
  A.lineFirst = id => { redraw(() => { const s = state(); s.first = id; s.calm = Date.now() + 300; }); $("#main .jq")?.focus({ preventScroll: true }); };
  A.lineSee = k => { const r = items().find(x => x.k === k); if (r.o.length === 1) return A.lineInto(k + "|" + r.o[0][2]); redraw(() => { const s = state(); s.open = s.open === k ? "" : k; }); $(`#main .jthen .jx[data-v="${k}"]`)?.focus({ preventScroll: true }); if (state().open) reveal(k, `#main [data-fl="c${k}"]`); };
  A.lineNow = id => redraw(() => { const s = state(); delete s.off[id]; if (F().snz) delete F().snz[id]; s.first = id; });
  A.lineOff = v => { state().menu = v; A.pop("at|mloff"); $("#pop button")?.focus(); };
  POPS.mloff = () => ({ at: "#ml-off", w: 280, h: gh(L("什么时候再拿出来", "Bring it back", "いつまた出すか")) + LATER().slice(0, 4).map(([v, n, t]) => rw({ n, a: "lineAway", v, r: `<span class="low xs">${t}</span>` })).join("") });
  A.lineAway = v => {
    const id = state().menu, [, n, t] = LATER().find(x => x[0] === v); redraw(() => { const s = state(); S.pop = null; s.first = ""; s.off[id] = v; if (DEC.some(d => d.id === id)) { const d = DEC.find(x => x.id === id); if (!d.w5) { const w = d.when; d.when = () => !(F().snz || {})[d.id] && (!w || w()); d.w5 = 1; } F().snz = { ...(F().snz || {}), [id]: v }; delete s.off[id]; } });
    toast(v === "chg" ? L("有变化时再拿出来", "Back when it changes", "変化があったらまた出します") : L(`${t} 再拿出来`, `Back at ${t}`, `${t} にまた出します`), () => A.lineNow(id));
  };
  A.lineAsk = k => { $("#say").value = ""; $("#say").focus(); toast(L("说一句，它就从这里开始", "Say a word and it starts here", "ひとこと書けば、ここから始めます")); };
  A.lineBack = k => redraw(() => { delete state().ended[k]; }, k);
  A.lineEdit = v => { redraw(() => { const s = state(); s.editing = v; s.draft = ""; S.pop = null; }); (v ? $("#ml-title") : $("[data-a=lineEdit]"))?.focus(); };
  /* ---- 记一件事：页顶、项目菜单、跟助理说一句，三处都是同一个动作，只要名字 ---- */
  const make = t => { const s = state(), k = "new" + s.order.length; s.added[k] = t; s.order.push(k); s.group[k] = 1; s.draft = ""; return k; };
  const seeNew = k => { if (cur() !== "lines") S.ride ? A.lineWide() : open("lines"); state().view = "go"; draw(); const x = $(`#main [data-fl="${k}"]`); x?.scrollIntoView({ block: "center", behavior: still() ? "auto" : "smooth" }); setTimeout(() => land($(`#main [data-fl="${k}"] .jx`)), still() ? 0 : 350); };
  const noted = (k, n) => toast(L(`记下了「${n}」，在「还没开始的」里`, `Noted “${n}” under Not started`, `「${n}」を「まだ始めていないもの」に追加`), () => seeNew(k), L("去看", "See it", "見る"));
  A.lineJot = v => { const s = state(); s.jot = v; s.draft = ""; S.pop = null; A.pop("at|mljot"); $("#ml-jot")?.focus(); };
  POPS.mljot = () => ({ at: state().jot === "head" ? "#ml-new" : "#rings .ring:nth-child(2)", w: 320, c: "mljot", h: `<input class="tx soft" id="ml-jot" autocomplete="off" aria-label="${L("记一件事", "Add a matter", "事項を追加")}" placeholder="${L("比如：订场地", "e.g. Book the venue", "例：会場を予約")}" value="${esc(state().draft)}"><p>${L("打个名字，回车就记下了。日子和材料以后再加。", "Type a name and press Enter. Dates and materials can wait.", "名前を入れて Enter。日付や資料はあとで追加できます。")}</p>` });
  const jot = () => { const t = state().draft.trim(); if (!t) return; let k; redraw(() => { S.pop = null; k = make(t); }); $("#ml-new")?.focus(); noted(k, esc(t)); };

  /* ---- 去处：点里面哪样就去哪样所在的插件；要你处理的那样，线会跟过去陪着 ---- */
  A.lineInto = v => { const i = v.indexOf("|"), k = v.slice(0, i), to = v.slice(i + 1), q = queue().find(x => x.k === k && x.open === to); q ? A.lineGo(q.id) : open(to); };
  A.lineOut = v => { const i = v.indexOf("|"), k = v.slice(0, i), to = v.slice(i + 1); redraw(() => { state().outs[v] = 1; }); toast(L(`拿出去了，原件还在「${PN(to)}」里`, `Taken out. The original is still in ${PN(to)}`, `外しました。元のものは「${PN(to)}」に残っています`), () => redraw(() => { delete state().outs[v]; })); };
  A.linePut = k => { state().menu = k; A.pop("at|mlput"); $("#pop button")?.focus(); };
  POPS.mlput = () => { const r = items().find(x => x.k === state().menu); if (!r) return { at: "#ml-new", h: "" }; const has = r.o.map(x => x[2]), l = THINGS().filter(x => !has.includes(x.v)).slice(0, 5); return { at: "#mlput-" + r.k, w: 300, h: gh(L("这个项目里的", "In this project", "このプロジェクト内")) + l.map(x => rw({ i: x.i, n: x.n, a: "linePutIn", v: x.v, r: PN(x.v) })).join("") + "<hr>" + rw({ i: "chat", n: L("和助理的对话", "Assistant conversation", "アシスタントとの会話"), a: "linePutIn", v: "chat", r: PN("chat") }) }; };
  A.linePutIn = v => { const k = state().menu, m = meta(v); redraw(() => { const s = state(); S.pop = null; s.menu = ""; delete s.outs[k + "|" + v]; if (!DATA()[k]?.o.some(x => x[2] === v)) (s.put[k] ||= []).push([m.i, v === "chat" ? L("和助理的对话", "Assistant conversation", "アシスタントとの会話") : m.t, v, L("刚放进来", "Just added", "追加したばかり")]); }); $("#mlput-" + k)?.focus(); };

  const save = () => {
    const s = state(), t = s.draft.trim(); if (!t) return A.lineEdit("");
    if (s.editing === "group") { redraw(() => { s.custom.push(t); s.editing = ""; s.draft = ""; s.by = 0; }); return; }
    let k; redraw(() => { k = make(t); s.editing = ""; }); land($(`#main [data-fl="${k}"]`));
  };
  document.addEventListener("input", e => { if (["ml-title", "ml-jot"].includes(e.target.id)) state().draft = e.target.value; });

  /* ---- 两个小菜单 ---- */
  const close = k => { S.pop = null; if (k) state().menu = ""; };
  A.lineBy = v => { if (v === "") { A.pop("at|mlby"); return $("#pop button")?.focus(); } redraw(() => { close(); state().by = +v; state().open = ""; }); $("#ml-by")?.focus(); };
  POPS.mlby = () => ({ at: "#ml-by", right: 1, w: 196, h: [L("按组", "By group", "グループ別"), L("按谁在办", "By person", "担当別"), L("按状态", "By status", "状態別")].map((n, i) => rw({ n, a: "lineBy", v: String(i), r: state().by === i ? I("check") : "" })).join("") + `<hr>${rw({ i: "plus", n: L("新的一组", "New group", "新しいグループ"), a: "lineEdit", v: "group" })}` });
  A.lineMenu = k => { state().menu = k; A.pop("at|matter"); $("#pop button")?.focus(); };
  POPS.matter = () => {
    const s = state(), r = items().find(x => x.k === s.menu); if (!r) return { at: "#ml-by", h: "" };
    const turn = `<div class="mlc">${kinds().slice(1).map(([i, n], j) => bt(I(i) + n, "lineType", String(j + 1), "s")).join("")}</div>`;
    return { at: "#ml-" + r.k, right: 1, w: 272, c: "mlp", h:
      (r.i || r.type ? "" : gh(L("变成", "Turn into", "変換")) + turn) +
      (canMove() ? gh(L("放在", "Keep in", "置き場所")) + `<div class="mlc">${seg(String(r.group), names().map((n, i) => [String(i), n]), "lineTo")}</div>` + "<hr>" + rw({ i: "pin", n: s.pin[r.k] ? L("不置顶了", "Unpin", "固定を解除") : L("置顶", "Pin to top", "一番上に固定"), a: "linePin" }) : "") +
      rw({ i: "check", n: L("办完了", "Done", "完了にする"), a: "lineEnd" }) +
      (!r.i && r.type ? rw({ i: "undo", n: L("变回轻事项，待办还在", "Back to a note, the to-do stays", "メモに戻す（ToDo は残る）"), a: "lineType", v: "0" }) : "") };
  };
  const act = fn => (v => { const k = state().menu; redraw(() => { close(k); fn(state(), k, v); }, k); if (state().ask) reveal(k); });
  A.lineType = act((s, k, v) => { s.types[k] = +v; if (v === "0") delete s.due[k]; s.ask = +v === 1 || +v === 2 ? k : ""; s.open = ""; });
  A.lineTo = act((s, k, v) => { s.group[k] = +v; });
  A.linePin = act((s, k) => { s.pin[k] = !s.pin[k]; });
  A.lineEnd = () => A.lineTick(state().menu);
  A.lineTick = k => { redraw(() => { close(k); state().ended[k] = 1; state().ask = ""; }); toast(L("收进「办完」了", "Moved to Done", "「完了」に移しました"), () => A.lineBack(k)); };

  /* ---- 键盘和拖动：都能跨组 ---- */
  const put = (k, g, before) => { const s = state(); s.order = s.order.filter(x => x !== k); s.order.splice(before ? s.order.indexOf(before) : s.order.length, 0, k); s.group[k] = g; };
  const step = (k, d) => {
    const r = items().find(x => x.k === k); if (!r || !canMove()) return; const l = inGroup(r.group), i = l.findIndex(x => x.k === k), g = r.group + d;
    if (l[i + d]) return redraw(() => put(k, r.group, d < 0 ? l[i - 1].k : l[i + 2]?.k), k);
    if (g >= 0 && g < names().length) redraw(() => put(k, g, d > 0 ? inGroup(g)[0]?.k : undefined), k);
  };
  document.addEventListener("keydown", e => {
    if (e.isComposing || e.keyCode === 229) return;
    const stop = () => { e.preventDefault(); e.stopPropagation(); };
    if (e.target.id === "ml-title" && ["Enter", "Escape"].includes(e.key)) { stop(); return e.key === "Enter" ? save() : A.lineEdit(""); }
    if (e.target.id === "ml-jot" && ["Enter", "Escape"].includes(e.key)) { stop(); if (e.key === "Enter") return jot(); S.pop = null; draw(); return $("#ml-new")?.focus(); }
    if (["at|matter", "at|mlby", "at|mloff", "at|mlput"].includes(S.pop) && e.key === "Escape") { stop(); const q = { "at|matter": "#ml-" + state().menu, "at|mlby": "#ml-by", "at|mloff": "#ml-off", "at|mlput": "#mlput-" + state().menu }[S.pop]; S.pop = null; draw(); return $(q)?.focus(); }
    if (e.key === "Enter" && !e.repeat && e.target === document.body && !S.pop) { const b = $("#main .mlj .jnow .ja .p"); if (b) { stop(); return b.click(); } }
    const m = e.target.closest?.(".mlr .mlm[data-a]"); if (!m) return; const k = m.dataset.v;
    if (["ArrowDown", "ArrowUp"].includes(e.key)) { stop(); const d = e.key === "ArrowDown" ? 1 : -1; if (e.altKey) return step(k, d); const all = $$("#main .mlr .mlm[data-a]"); all[all.indexOf(m) + d]?.focus(); }
    if (e.key === "Escape" && state().open) { stop(); A.lineOpen(state().open); }
  }, true);
  let held = "", spot = null; const clear = () => $$(".mlr.up,.mlr.dn,.mlg.to,.mlr.held").forEach(x => x.classList.remove("up", "dn", "to", "held"));
  document.addEventListener("dragstart", e => { const r = e.target.closest?.(".mlr[draggable]"); if (r) { e.stopPropagation(); held = r.dataset.ml; e.dataTransfer.setData("text/plain", held); e.dataTransfer.effectAllowed = "move"; requestAnimationFrame(() => r.classList.add("held")); } }, true);
  document.addEventListener("dragover", e => {
    if (!held) return; const g = e.target.closest?.(".mlg[data-g]"), n = +g?.dataset.g; if (!g || !Number.isInteger(n)) return; e.preventDefault();
    const r = e.target.closest(".mlr"); $$(".mlr.up,.mlr.dn,.mlg.to").forEach(x => x.classList.remove("up", "dn", "to"));
    if (r && r.dataset.ml !== held) { const b = r.getBoundingClientRect(), low = e.clientY > b.top + b.height / 2; r.classList.add(low ? "dn" : "up"); const l = inGroup(n), i = l.findIndex(x => x.k === r.dataset.ml); spot = [n, low ? l[i + 1]?.k : r.dataset.ml]; }
    else if (!r) { g.classList.add("to"); spot = [n]; } else spot = null;
  });
  document.addEventListener("drop", e => { if (!held) return; e.preventDefault(); const k = held, to = spot; held = ""; spot = null; clear(); if (to && to[1] !== k) redraw(() => put(k, ...to), k); });
  document.addEventListener("dragend", () => { held = ""; spot = null; clear(); });

  /* 这一组屏里，别的几件待确认算已经定过；离开时还原，不影响别的批次 */
  const topic = A.topic; A.topic = i => { S.ride = null; if (S.mlown) { S.done = {}; F().snz = {}; S.mlown = 0; } clearTimeout(beat); topic(i); };
  const scene = (patch = {}, m = "p:river", then, done = {}) => () => { S.mlown = 1; S.done = { cap: 0, pr: 0, send: 0, ...done }; F().snz = {}; if (patch.extra) delete S.done.cap; F().matters = { [m]: Object.assign(demo(), structuredClone(patch)) }; one("lines", { m }); then?.(); };
  const list0 = p => ({ view: "all", ...p });
  batch("122-1", () => ({ n: L("事项", "Matters", "事項"), s: [
    ["lines", L("顺着做", "In order", "順番に"), L("眼前只有一件，前面有终点；一路按回车就能走完", "One thing at a time with an end in sight. Press Enter to go", "目の前は一件だけ。Enter で進める"), scene()],
    ["lines-go", L("定下一件", "Decide", "決める"), L("先看见它带动了什么，再换下一件上来", "See what it set moving, then the next comes up", "何が動いたか見えてから次へ"), scene({ just: "guide", hold: true }, "p:river", null, { guide: 0 })],
    ["lines-ride", L("去写的时候", "While writing", "書いている間"), L("线收到左边陪着；写完点一下，下一件接着来", "The line sits on the left; finish and the next one follows", "線は左側に。書き終えると次へ"), () => { scene({}, "p:river", null, { guide: 0 })(); S.ride = "line"; S.rideWas = false; state().first = "vol"; open("doc:vol"); S.dirOn = true; draw(); settled(); }],
    ["lines-in", L("中途来了新的", "Something new", "途中で届いたら"), L("排在后面，不打断眼前这件", "It queues behind and never interrupts", "後ろに並び、いまの作業は中断しない"), scene({ extra: true }, "p:river", null, { guide: 0 })],
    ["lines-clear", L("没你的事了", "All clear", "完了"), L("说清下次什么时候找你", "Says when it will need you next", "次にいつ必要かを伝える"), scene({ fin: { vol: 1 } }, "p:river", null, { guide: 0, npm: 0 })],
    ["lines-new", L("记一件事", "Add one", "追加"), L("页顶、项目菜单、跟助理说一句，三处都行", "From the top, the project menu, or by telling the assistant", "上部、プロジェクトメニュー、アシスタントから"), scene({}, "p:river", () => A.lineJot("head"), { guide: 0, npm: 0 })],
    ["lines-start", L("从空的开始", "Start it", "始める"), L("只有名字的，选去哪里处理，或交给助理", "Only a name: choose where to work on it, or hand it over", "名前だけのものは行き先を選ぶか任せる"), scene({ first: "party", fin: { vol: 1 } }, "p:river", null, { guide: 0, npm: 0 })],
    ["lines-where", L("去哪处理", "Where to", "どこへ"), L("点线上的一件，选去哪个插件处理", "Press a matter on the line and choose where to work", "線の事項を押して行き先を選ぶ"), scene({ fin: { vol: 1 } }, "p:river", () => setTimeout(() => { if (cur() === "lines" && !state().open) A.lineSee("venue"); }, 60), { guide: 0, npm: 0 })],
    ["lines-all0", L("全部", "All", "すべて"), L("要整理时再来：分组、排序、拖动", "For organizing: groups, order, drag", "整理用：グループ・並べ替え"), scene(list0())],
    ["lines-open", L("打开一件", "Open one", "開く"), L("连着哪些插件的东西，点哪样去哪处理", "What it links to; press one to go there", "つながっているもの。押すとその場所へ"), scene(list0({ open: "venue" }), "p:river", () => setTimeout(() => reveal("venue"), 60))],
    ["lines-conv", L("变成待办", "Convert", "ToDoに変換"), L("点「⋯」，变完接着问哪天要", "Press “⋯”; it then asks when it is due", "「⋯」から。続けて期限を選ぶ"), scene(list0(), "p:river", () => A.lineMenu("venue"))],
    ["lines-group", L("按谁在办", "By person", "担当別"), L("临时换个看法，原来的顺序不动", "A passing view, the order stays", "一時的な並べ替え"), scene(list0({ by: 1 }))],
    ["switch-matter", L("从哪里进", "Way in", "入り口"), L("项目菜单里，事项下面就是「全部事项」", "In the project menu, right under its matters", "プロジェクトメニューの事項の下"), () => { delete S.done.guide; one("doc:guide"); A.pop("proj"); }],
    ...[["empty", L("空白", "Empty", "空")], ["load", L("读取中", "Loading", "読み込み中")], ["error", L("读取失败", "Read error", "読込失敗")], ["off", L("没权限", "No access", "権限なし")]].map(([k, t]) => ["lines-" + k, t, L("模拟状态", "Simulated", "デモ"), scene({ status: k }, "p:river", () => k === "empty" && $("#ml-title")?.focus())])
  ] }));

  /* 助理说起关联时，用的是页面上那同一条、同一组按钮；你开口让它排，它排完给撤销 */
  { const c0 = REG.chat.render; REG.chat.render = id => {
    const m = S.mlown && F().relsay; if (!m || (m === "say" ? S.last !== "lines" : S.last !== "code:signup")) return c0(id);
    const G = DATA(), g = qt(G.guide.t), on = linked("clash"), ok = relations().find(x => x.id === "clash").ok(on || "it")[1], B = KINDS().clash.acts;
    const body = m === "say" ? `<div class="me">${L("报名页等入场指引改完再接着。", "Hold the signup page until the entry guide is done.", "申込ページは入場案内が終わってから続けて。")}</div>${says(0, on ? `${L("排好了。", "Done. ", "並べました。")}${ok}` : L("撤销了，两件各做各的。", "Undone. Each goes its own way.", "取り消しました。それぞれ進めます。"), on ? `<div class="fx wrap bd" style="margin-top:8px">${bt(L("撤销", "Undo", "元に戻す"), "relChat", "off", "s")}</div>` : "")}`
      : `<div class="me">${L("开门时间也一起改了吧。", "Change the opening time too.", "開場時刻も直しておいて。")}</div>${says(3, F().reldo ? L("好。", "OK. ", "わかりました。") + ok : L(`${g}从 10:02 起也在改《周六入场指引》，还没做完。我先没动它。`, `${g} has been editing the Saturday entry guide since 10:02 and is not done. I have left it alone.`, `${g}が 10:02 から『土曜の入場案内』を編集中で、まだ終わっていません。こちらではまだ変更していません。`), F().reldo ? `<div class="fx wrap bd" style="margin-top:8px">${bt(L("撤销", "Undo", "元に戻す"), "relChat", "back", "s")}</div>` : `<div class="fx wrap bd" style="margin-top:8px">${B.map(([, n, w]) => bt(n, "relChat", "clash" + w, "s")).join("")}</div>`)}`;
    return `${hd(id)}<div class="sc"><div class="th">${body}</div></div>`;
  };
  A.relChat = v => { const s = state(); s.links = v.startsWith("clash") ? [v] : []; F().reldo = v.startsWith("clash") ? v : ""; draw(); }; }
  /* 圆钮里是同一条：点了哪边，另一边跟着变 */
  A.relRing = v => { const s = state(); if (v) { settleLink("clash", v); A.c2do("rel|" + relations().find(x => x.id === "clash").ok(linked("clash"))[1] + "|1"); } else { s.dismissed.push("clash"); A.c2do("rel|" + L("好，情况没变就不再提", "OK. Not raised again unless something changes", "了解。状況が変わらなければ再表示しません") + "|1"); } draw(); };
  A.relRingBack = () => { const s = state(); s.links = []; s.lately = ""; s.dismissed = []; draw(); };

  const rel = (id, p = {}) => ({ r3: 1, rel: [id, "share"], ...p }), me = (p = {}) => ({ r3: 1, view: "all", scope: ["p:river", "p:boat"], links: ["clash"], order: WIDE.slice(), ...p }), quiet = f => () => { F().relsay = F().relring = F().reldo = F().moved = ""; f(); };
  const INTRO = ["guide", "signup", "vol", "intro", "feedback", "party", "venue"];
  batch("122-3", () => ({ n: L("事和事的关联", "Links between matters", "事項どうしの関連"), s: [
    ["rel-order", L("先后", "Order", "順番"), L("五种之一：一件要等另一件的结果，助理读了内容提的", "Kind 1: one needs the other’s result. Found by the assistant", "一つ目：もう一方の結果待ち。アシスタントが発見"), scene(list0(rel("after")), "p:river", null, { guide: 0, npm: 0 })],
    ["rel-clash", L("抢同一样", "Shared", "取り合い"), L("五种之二：两件事在动同一样东西，定谁先", "Kind 2: both need the same thing. Choose who goes first", "二つ目：同じものを使う。どちらが先かを決める"), scene(rel("clash"))],
    ["rel-source", L("受影响", "Affected", "影響あり"), L("五种之三：照着做的东西变了，去看看；看过就收起", "Kind 3: what it was made from changed. Take a look", "三つ目：もとにしたものが変わった。確認すると消える"), scene(list0(rel("source")), "p:river", null, { guide: 0 })],
    ["rel-pair", L("该放一起", "Together", "まとめる"), L("五种之四：放进同一件事，原来那边也还在", "Kind 4: keep both in one matter; the original stays put", "四つ目：同じ事項に入れる。元の場所にも残る"), scene(list0(rel("pair")), "p:river", null, { guide: 0, npm: 0 })],
    ["rel-share", L("只是有关", "Just related", "関連のみ"), L("五种之五：不提醒，打开那件事才看得到", "Kind 5: no reminder. Seen only when you open the matter", "五つ目：通知なし。開いたときだけ表示"), scene(list0(rel("none", { open: "signup" })), "p:river", () => setTimeout(() => reveal("signup"), 60), { guide: 0, npm: 0 })],
    ["rel-new", L("没见过的原因", "A new reason", "新しい理由"), L("同一笔预算：原因是一句话，按钮还是「抢同一样」那两个", "The same budget: the reason is one sentence, the buttons are those of Shared", "同じ予算。理由は一文、ボタンは「取り合い」と同じ"), scene(list0(rel("money", { why: "money", order: ["guide", "signup", "vol", "setup", "feedback", "party", "venue"] })), "p:river", () => setTimeout(() => reveal("party"), 60), { guide: 0, npm: 0 })],
    ["rel-follow", L("同一种，另一个原因", "Same kind, other reason", "別の理由"), L("也是「受影响」：按你的习惯找到的，按钮还是「去看看」", "Also Affected, found from your habits. The button is the same", "これも「影響あり」。習慣から見つけても、ボタンは同じ"), scene(list0(rel("follow", { order: INTRO })), "p:river", null, { guide: 0, npm: 0 })],
    ["rel-why", L("凭什么这么说", "Why", "根拠"), L("点那句话，依据在原处展开；「全部」里也是这一条", "Press the sentence and the evidence opens in place", "文を押すと根拠がその場で開く"), scene(list0(rel("clash", { why: "clash" })))],
    ["rel-after", L("排好以后", "Once queued", "並べた後"), L("它不再占眼前的位置，前一件做完自己来；回车定下看看", "It leaves your queue and returns by itself. Press Enter", "いったん列から外れ、前の件が終わると戻る"), scene(rel("clash", { links: ["clash"], lately: "clash" }))],
    ["rel-first", L("让这件先", "This one first", "こちらを先に"), L("反过来排：另一件等它做完再来", "The other way round: the other one waits", "逆に並べる。もう一方が後になる"), scene(rel("clash", { links: ["clash!"], lately: "clash" }))],
    ["rel-turn", L("轮到它", "Its turn", "番が来たら"), L("前一件做完，它自己排上来，写明为什么", "The one before is done, so it comes up and says why", "前の件が終わり、理由とともに上がってくる"), scene(rel("clash", { links: ["clash"] }), "p:river", null, { guide: 0 })],
    ["rel-wait", L("本来就在等", "Already waiting", "もともと待機"), L("任务板上排好的，直接写在那一行，不问你", "Set on the task board: stated on the row, not asked", "タスクボードで設定済み。行に表示するだけ"), scene(list0(rel("wait", { board: 1 })))],
    ["rel-in", L("打开一件", "Open one", "開く"), L("最下面写它和别的事；连过的在这里解除", "Its links to other matters are at the end. Unlink here", "末尾にほかの事項との関連。ここで解除"), scene(list0(rel("none", { links: ["clash"], open: "signup", recs: "cut" })), "p:river", () => setTimeout(() => reveal("signup"), 60))],
    ["rel-ring", L("圆钮里", "In the circle", "丸ボタン"), L("「建议」里是同一条，不计数，不弹通知", "The same line under Suggestions. Not counted, no notification", "「提案」に同じ一件。数えず、通知もしない"), () => { scene(rel("clash"))(); F().relring = 1; F().c2 = { has: ["dep", "rel"], got: {}, open: "rel", later: null, n: 2 }; foot(); A.c2(); }],
    ["rel-tell", L("助理先说一声", "Assistant checks", "着手前の確認"), L("要改的东西别的事也在改，它先停下告诉你", "Another matter is editing it, so it stops and says so", "ほかの事項が編集中なら、止まって知らせる"), () => { scene(rel("clash"))(); F().relsay = "tell"; one("code:signup", { conv: true }); }],
    ["rel-say", L("说一句就排好", "Just say it", "ひとことで"), L("开口让助理排，页面同时变，能撤销", "Tell the assistant; the page follows, with undo", "アシスタントに言うと画面も変わる。取り消せる"), () => { scene(list0(rel("clash", { links: ["clash"] })))(); F().relsay = "say"; one("lines", { conv: true }); }],
    ["rel-me", L("个人空间", "Personal", "個人スペース"), L("先只有你自己的；勾一个项目带进来一个", "Only your own at first. Tick a project to bring it in", "最初は自分の分だけ。選んだプロジェクトが加わる"), scene(me({ scope: [], links: ["clash"] }), "p:me")],
    ["lines-all", L("勾上一个", "Tick one", "選ぶ"), L("当场写明谁能看、能做什么，撤销在旁边", "Says who can see it and what they can do, with undo", "誰が何を見られるかをその場で説明"), scene(me({ scope: ["p:river"], grant: "p:river|1" }), "p:me")],
    ["rel-go", L("跨项目顺着做", "In order, all", "横断で順番に"), L("每件写明是哪个项目的，要办就去那边办", "Each names its project. Press to go there and act", "どのプロジェクトの件か明記。作業はそのプロジェクトで"), scene(me({ view: "go" }), "p:me")],
    ["finds", L("助理提的", "Assistant’s find", "アシスタントの提案"), L("项目和项目之间的，只在这里出现，写明读了什么", "Between projects, shown only here, with what it read", "プロジェクト間の関連はここだけ。読んだ内容も明記"), scene(me({ rel: ["gear"], why: "gear" }), "p:me", () => setTimeout(() => reveal("try"), 60))],
    ["rel-give", L("谁让谁改日子", "Who moves", "日時を変える"), L("定了谁先，让的那件要改日子；去那个项目改，改完这条就没了", "Once decided, the other needs a new time. Change it there and the line goes", "譲る側は日時を変更。先のプロジェクトで変えると消える"), scene(me({ rel: ["gear"], links: ["clash", "gear"] }), "p:me", () => setTimeout(() => reveal("try"), 60))],
    ["rel-look", L("让助理看看", "Ask it to look", "確認を頼む"), L("你按了才读，写明在读什么，能停", "Reads only when you ask, says what, and can be stopped", "頼んだときだけ読む。停止できる"), scene(me({ look: "run" }), "p:me")],
    ["rel-none", L("没有别的", "Nothing else", "ほかになし"), L("看过了就说看过了", "Says it checked", "確認済みと伝える"), scene(me({ look: "none", dismissed: ["gear"], rel: ["gear"] }), "p:me")],
    ["rel-off", L("取消勾选", "Untick", "選択を外す"), L("那个项目的事和牵到它的提醒一起收走", "Its matters and any link to them go at once", "事項と関連がまとめて消える"), scene(me({ scope: ["p:boat"], rel: ["gear"], grant: "p:river|", asleep: 1 }), "p:me")],
    ["rel-recs", L("记录关着", "Records off", "記録オフ"), L("只写任务板上排好的，说清为什么少", "Only the task board’s order, and why there is less", "タスクボードの順序だけ。理由も表示"), scene(list0(rel("clash", { board: 1, recs: "off", open: "signup" })), "p:river", () => setTimeout(() => reveal("signup"), 60))],
    ["rel-bad", L("没读到", "Couldn’t load", "読込失敗"), L("事项照常，只有关联这一块写没读到", "Matters still work; only the links say so", "事項はそのまま。関連だけが未読込"), scene(list0(rel("none", { recs: "bad", open: "signup" })), "p:river", () => setTimeout(() => reveal("signup"), 60))]
  ].map(([k, t, d, f]) => [k, t, d, quiet(f)]) }));
}
