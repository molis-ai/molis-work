/* 132-1、132-5 · 原型仅用当前演示里的模拟数据。 */
(() => {

  const T = (zh, en, ja) => () => L(zh, en, ja);
  const read = value => typeof value === "function" ? value() : value;
  const html = value => esc(read(value));
  const title = T("周五发布说明", "Friday release notes", "金曜のリリースノート");
  const test = T("移动端复测记录", "Mobile retest notes", "モバイルの再テスト記録");
  const task = T("确认周五发布范围", "Confirm Friday’s release scope", "金曜の公開範囲を決める");
  const project = T("河岸放映会", "Riverside screening", "川辺の上映会");
  const personal = T("个人空间", "Personal", "個人スペース");
  const main = T("主群", "Main group", "メイングループ");
  const topic = T("移动端是否一起发？", "Should mobile ship too?", "モバイルも同時に公開しますか？");
  const report = T("iOS 在后台停留 15 分钟后，3 次中有 2 次没有恢复报名草稿。修复版尚未复测。",
    "After 15 minutes in the background, iOS failed to restore the sign-up draft in two of three runs. The fix hasn’t been retested.",
    "iOS でバックグラウンドに 15 分間置くと、3 回中 2 回は申込の下書きが復元されませんでした。修正版は未検証です。");
  const verdict = T("桌面周五发，移动端等复测。", "Ship desktop on Friday. Hold mobile for a retest.", "金曜はデスクトップのみ公開。モバイルは再テスト待ちです。");
  const me = T("我", "Me", "自分"), lin = T("林夏", "Lin Xia", "リン"), chen = T("陈默", "Chen Mo", "チェン");
  const demo = T("模拟", "Demo", "デモ"), back = T("返回", "Back", "戻る"), cancel = T("取消", "Cancel", "キャンセル");
  const find = T("查找", "Search", "検索"), record = T("记结论", "Record decision", "結論を記録"), share = T("分享回主群", "Share to main", "メインに共有");
  const reply = T("引用回复", "Quote reply", "引用して返信"), create = T("新建话题", "New topic", "トピックを作成");
  const bottom = T("移到底部", "Move to bottom", "下部に移動"), side = T("放到右栏", "Dock on right", "右側に移動");
  const decision = T("结论", "Decision", "結論"), pending = T("待确认", "Open question", "要確認");
  const nth = n => L(`第 ${n} 版`, `version ${n}`, `第 ${n} 版`);
  const scopeName = () => (d.personal ? personal : project)();
  const active = () => d && S.m === d.space && S.p.some(p => p.tabs.includes("imPaper"));
  const current = () => d.groups[d.id];
  const target = () => read(current().title);
  const draft = () => current().draft;
  const text = id => d.messages[id];
  const label = id => html(d.groups[id].title);
  const control = (t, a, v = "", c = "s", x = "") => bt(read(t), "im" + a, v, c, x);
  const icon = (name, t, a, v = "", x = "") => ib(name, esc(read(t)), "im" + a, v, "", x);
  const group = (title, source) => ({ title, source, rows: [], draft: {}, unread: 0, notes: {} });
  let d;
  function add(to, body, extra = {}) {
    const id = "msg" + ++d.count;
    d.messages[id] = { id, to, author: d.name || me, time: d.alone ? "16:02" : "11:10", body, ...extra };
    d.groups[to].rows.push(id);
    return id;
  }
  /* 结论就是一条消息。哪一版最新只在这里算一次，消息、分享、列表和事项都问它。 */
  const isNew = m => m.version && newest(m).id === m.id;
  const newest = m => Object.values(d.messages).filter(x => x.root === m.root && d.groups[x.to].rows.includes(x.id)).sort((a, b) => b.version - a.version)[0] || m;
  const kindOf = m => read(m.open ? pending : decision);
  const mine = m => m.author === (d.name || me);
  function conclude(to, body, { previous, ...extra }) {
    const base = previous && text(previous), id = add(to, body, { previous, ...extra });
    text(id).root = base?.root || id;
    text(id).version = base ? newest(base).version + 1 : 1;
    return id;
  }
  /* 正在写的结论。每个话题各留各的，修订某一版的另算一份，收起不丢。 */
  const writing = () => d.page === "stream" && current().writing ? current().notes[current().writing] : null;
  const asItIs = x => JSON.stringify([x.note, x.sources, !!x.open]);
  function write(key, start) {
    const g = current();
    if (!g.notes[key]) {
      // 开始新的一份，上一份的「撤销」就收走，免得盖掉它。
      $(".toast")?.remove();
      g.notes[key] = { ...start, first: asItIs(start) };
    }
    g.writing = key;
    g.depth = d.trail.length;
    return g.notes[key];
  }
  /* 离开时只有一条规则：动过字、依据或「还没定」就留着，没动过就不留。 */
  function setAside(g) {
    const note = g.notes[g.writing];
    if (note && (asItIs(note) === note.first || !note.note.trim() && !note.sources.length)) delete g.notes[g.writing];
    g.writing = null;
  }
  const canCite = m => !m.version && !(m.from && text(m.from).version);
  function seed(scene) {
    const solo = scene === "personal";
    d = {
      space: solo ? "p:me" : "p:river", personal: solo, id: "main", name: solo ? "" : me,
      page: "stream", groups: { main: group(main) }, messages: {}, count: 0, trail: [],
      paper: "notes", bottom: false, next: "ok", query: "", limit: 3, selection: ""
    };
    if (solo) { d.page = "name"; return; }
    const old = [
      T("海报上只留一个报名入口吧。", "Let’s keep just one sign-up link on the poster.", "ポスターの申込先は一つにしましょう。"),
      T("移动端扫二维码进来，桌面也得能直接填。", "Mobile goes through the QR code. Desktop needs a form too.", "モバイルは QR コード、デスクトップでも入力できるように。"),
      T("先用周六晚场试一下。", "Let’s try Saturday evening first.", "まず土曜の夜で試しましょう。"),
      T("移动端复测要加一个后台切回的场景。", "Include app switching in the mobile retest.", "モバイルの再テストにアプリ切り替えを入れてください。"),
      T("东门志愿者的名单在报名表里。", "East gate volunteers are in the sign-up sheet.", "東門のスタッフ一覧は申込表にあります。"),
      T("移动端的确认页还缺日文。", "The Japanese confirmation page is still missing on mobile.", "モバイルの確認画面は日本語がまだです。"),
      T("日文补好了，桌面两种浏览器都过了。", "Japanese is in. Both desktop browsers passed.", "日本語を追加しました。デスクトップの両ブラウザーで確認済みです。"),
      T("移动端复测结果放在哪儿？", "Where are the mobile retest notes?", "モバイルの再テスト記録はどこですか？"),
      T("在发布说明下面。三次结果都放进去了。", "Under release notes. All three runs are there.", "リリースノートの下に 3 回分を載せました。")
    ];
    old.forEach((body, i) => add("main", body, { author: [lin, chen, me][i % 3], time: "10:" + (10 + i * 4) }));
    const start = add("main", topic, { author: lin, time: "10:50" });
    add("main", T("海报写了两端同步。能赶上的话，我想一起发。", "The poster promises both versions. I’d ship together if we can.", "ポスターには同時公開と書きました。間に合えば一緒に出したいです。"), { author: chen, time: "10:52" });
    add("main", T("移动端还有人会丢草稿。先别承诺具体时间。", "Some mobile drafts still go missing. Let’s hold off on a date.", "モバイルでは下書きが消えることがあります。日付の確約は待ちましょう。"), { author: lin, time: "10:55" });
    current().unread = 3;
    d.groups.poster = group(T("海报校对与志愿者值班表 · 周六河岸特别场", "Poster proof and volunteer shifts · Saturday riverside special", "ポスターの校正とスタッフのシフト・土曜の川辺特別上映"));
    add("poster", T("先留东门的联系方式。", "Keep the east gate contact for now.", "東門の連絡先を残しましょう。"), {author: chen, time:"10:41"});
    d.groups.poster.unread = 1;
    if (scene === "release") return;
    d.id = "mobile";
    d.groups.mobile = group(topic, start);
    const evidence = add("mobile", T("我建议分开发，见复测记录。", "I’d stagger the releases. See the retest notes.", "別々の公開を提案します。再テスト記録をご覧ください。"), { quote: start, extract: report, time:"11:02" });
    if (scene === "lost") {
      current().pending = current().rows.pop();
      current().draft.body = T("我再核对一下明天的复测时间。", "I’ll check tomorrow’s retest time.", "明日の再テストの時間を確認します。");
    }
    if (scene === "find") {
      d.page = "find";
      d.fixtureQuery = T("移动端", "mobile", "モバイル");
      d.bottom = true;
    }
    if (scene === "record") {
      const note = conclude("mobile", verdict, { sources: [start, evidence] });
      d.paper = "task";
      d.link = note;
    }
    if (!scene.startsWith("note")) return;
    // 132-5 只做讨论里的结论。关联事项归 122-2，这几屏不放那个按钮。
    d.alone = true;
    d.groups.main.unread = 0;
    const first = add("mobile", T("那桌面先走。海报我改成「桌面周五开放」。", "Desktop first, then. I’ll change the poster to “Desktop opens Friday”.", "ではデスクトップを先に。ポスターは「デスクトップは金曜公開」に直します。"), { author: chen, time: "11:06" });
    add("mobile", T("可以。移动端明天下午再测一轮，过了再定时间。", "Agreed. We’ll retest mobile tomorrow afternoon and set a date after that.", "賛成です。モバイルは明日の午後に再テストして、通ったら日程を決めましょう。"), { author: lin, time: "11:09" });
    if (scene === "note") {
      current().anchor = { id: evidence, offset: 12 };
      return void write("new", { sources: [evidence], note: "" });
    }
    const v1 = conclude("mobile", verdict, { sources: [start, evidence, first], time: "11:12" });
    if (scene === "note-twin") {
      d.next = "twin";
      write(v1, { previous: v1, sources: [...text(v1).sources], note: T("桌面周五发。移动端周三复测，过了再定。", "Ship desktop on Friday. Retest mobile on Wednesday, then decide.", "デスクトップは金曜公開。モバイルは水曜に再テストして決めます。")() }).first = "";
      return;
    }
    const shared = add("main", text(v1).body, { from: v1, time: "11:13" });
    add("mobile", T("修复版过了，三次都恢复了草稿。", "The fix passed. All three runs kept the draft.", "修正版は合格です。3 回とも下書きが復元されました。"), { author: lin, time: "15:40" });
    conclude("mobile", T("桌面周五发，移动端下周二跟上。", "Ship desktop on Friday, mobile next Tuesday.", "デスクトップは金曜、モバイルは来週火曜に公開します。"), { previous: v1, sources: [start, current().rows.at(-1)], time: "15:46" });
    const shift = add("poster", T("东门现在只排了一个人。", "Only one person is on the east gate so far.", "東門の担当はまだ一人です。"), { author: lin, time: "10:44" });
    conclude("poster", T("东门要不要再加一个人，周四看报名数再定。", "Do we need a second person on the east gate? Decide on Thursday from the sign-ups.", "東門にもう一人必要か、木曜の申込数を見て決めます。"), { author: chen, open: true, sources: [shift], time: "10:58" });
    d.groups.poster.unread = 0;
    if (scene === "note-later") { d.id = "main"; d.mark = shared; }
    if (scene === "note-list") d.page = "topics";
  }


  const styles = document.createElement("style");
  styles.textContent = `
    .im-paper{font-size:16px;line-height:1.85;overflow-wrap:anywhere}
    .im-paper h1{font-size:clamp(22px,4cqi,30px);line-height:1.4;margin:10px 0}
    .im-paper h2{font-size:17px;margin:28px 0 6px}
    .im-paper p{margin:6px 0 14px;white-space:pre-wrap}
    .im-paper [contenteditable]:focus{outline-offset:6px}
    .im-excerpt{padding:2px 0 2px 16px;border-inline-start:2px solid var(--edge);color:var(--soft)}
    .im-pane{min-height:0;display:flex;flex-flow:column;flex:1;overflow-wrap:anywhere}
    .im-pane button,.im-paper button,.im-editor button{overflow-wrap:anywhere;white-space:normal;min-height:30px;height:auto}
    .im-pane .bt,.im-paper .bt{padding-block:5px}
    .side:not(.ms) .fc:has(.im-pane):not(.fold){flex:1 1 auto}
    .phone .side:has(.im-pane){height:min(calc(100% - 155px),calc(var(--ftb) + 430px))!important}
    .phone .side:has(.fold .im-pane){height:calc(var(--ftb) + 46px)!important}
    .phone .side:has(.im-pane) .fc:not(.fold){min-height:0!important}
    .phone .ft:has(.im-bottom) :is(.rail,.rings){visibility:hidden}
    .phone .im-pane .im-scroll.sc{padding-top:6px}
    .fc:has(.im-pane) .hd{padding-inline:12px 7px}
    .im-pane .im-head{margin:0 12px 4px;gap:4px;flex:none}
    .im-pane .im-target{flex:1;display:flex;align-items:center;gap:5px;font-weight:600;min-width:0}
    .im-pane .im-target span{white-space:nowrap}
    .im-pane .im-head .ib{height:32px}
    .im-pane .im-scroll.sc{flex:1 1 auto;padding:4px 15px 12px;overflow:auto;scroll-padding:6px;overflow-anchor:none}
    .im-pane article{padding:7px 0 12px}
    .im-pane article:focus,.im-pane article.im-mark,.im-pane .im-pick[aria-current=true]{background:var(--acs);box-shadow:0 0 0 5px var(--acs);border-radius:8px}
    .im-pane article p,.im-block,.im-preview{white-space:pre-wrap;line-height:1.65}
    .im-pane .im-tools{gap:1px;margin-left:auto}
    .im-pane .im-tools .ib{width:30px;height:30px}
    @media(hover:hover) and (pointer:fine){
      .im-pane article:not(:hover,:focus-within,.im-mark,.im-first,:has(.im-tick)) .im-tools{opacity:0}
    }
    .im-unread{color:var(--accent);font-weight:550;font-size:12.5px;display:flex;align-items:center;gap:8px;margin:10px 0 3px}
    .im-unread:after{content:"";flex:1;height:1px;background:var(--line)}
    .im-preview{display:block;font-size:13px;color:var(--soft);border-left:2px solid var(--edge);padding:3px 9px;margin:5px 0;min-width:0;max-width:100%;overflow-wrap:anywhere}
    .im-preview:hover,.im-pick:hover{color:var(--accent);background:var(--mist)}
    .im-pick{width:100%;padding:10px 6px;display:block;border-radius:9px;line-height:1.65}
    .im-pick span{display:block}
    .im-pane .im-choice{display:flex;align-items:flex-start;gap:8px;min-height:40px;padding-block:8px}
    .im-choice input{margin-top:5px;flex:none;accent-color:var(--accent)}
    .im-tick{display:grid;place-items:center;width:30px;height:30px;cursor:pointer}
    .im-pane article:has(.im-tick input:checked){background:var(--acs);box-shadow:0 0 0 5px var(--acs);border-radius:8px}
    .im-pane .im-old>p:not(.b){color:var(--soft)}
    .im-pane .im-line,.im-paper .im-line{padding:0;min-height:24px;font-size:13px;color:var(--accent);text-align:start}
    .im-pane .im-one,.im-one,.im-clip{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}
    .im-pane .im-one,.im-one{-webkit-line-clamp:1}
    .im-from{margin-top:2px}
    .im-pane .im-scroll>.fx:first-child>.im-preview{flex:1}
    .im-from summary{cursor:pointer;width:fit-content;min-height:24px;line-height:24px}
    .im-editor.im-record{padding:10px 12px;gap:6px;max-height:64%}
    .im-editor.im-record textarea,.im-bottom.cap .im-record textarea{width:100%;min-height:52px;max-height:120px;padding:2px 0}
    .im-record .im-choice{display:flex;align-items:center;gap:8px;font-size:13px;min-height:30px;cursor:pointer}
    .im-record .im-choice input{margin:0}
    .im-record .im-carry{max-height:92px}
    .im-bottom .im-editor.im-record{max-height:44vh;padding:12px 14px}
    .im-form,.im-stack{display:grid;gap:12px;min-width:0}
    .im-form>*{min-width:0}
    .im-pane .tx{width:100%;font-size:14px;padding:8px 10px;min-height:38px}
    .im-pane textarea.tx{height:104px;resize:vertical}
    .im-carry{max-height:86px;overflow:auto}
    .im-carry .im-preview{margin:0;flex:1}
    .im-editor{min-width:0;flex:none;margin:6px 12px 13px;box-shadow:var(--cap);border-radius:20px;padding:7px;display:grid;gap:4px;max-height:44%;overflow:auto}
    .im-editor textarea{flex:1;resize:none;min-width:0;background:none;border:none;line-height:23px;font-size:14px;padding:5px 6px;field-sizing:content;max-height:92px}
    .im-editor .im-send{border-radius:50%;background:var(--ink);color:var(--paper);height:34px;width:34px}
    .im-editor .im-send:disabled{background:var(--hov);color:var(--low);opacity:1}
    .im-pane .im-banner{background:var(--mist);margin:4px 12px;padding:7px 10px;border-radius:10px;flex:none;max-height:33%;overflow:auto}
    .im-bottom{min-height:52px;position:relative;z-index:2}
    .im-bottom .im-editor{margin:0;max-height:26vh;padding:8px 10px;border-radius:24px}
    .im-bottom .im-pane{position:absolute;bottom:calc(100% + 10px);left:0;right:0;height:clamp(200px,55vh,500px);background:var(--float);box-shadow:var(--pop);border-radius:18px;overflow:hidden}
    .im-bottom .hd{padding:0 12px 0 16px}
    .im-bottom .im-scroll.sc{padding-inline:20px}
    .im-bottom .im-foot{justify-content:space-between;padding:5px 10px}
    .ft:has(.im-bottom) #cap{display:none}
    .im-bottom.cap{display:block;padding:0}
    .im-bottom.cap textarea{grid-area:auto;width:auto;height:auto;min-height:28px;line-height:24px;padding:3px 6px}
    .im-bottom.cap:focus-within{box-shadow:var(--cap)}
    .im-pane .im-head .im-target{font-size:14px}
    .im-pane article .im-tools{flex-shrink:0}
    .im-pane .im-tools .ib:focus-visible{outline-offset:-2px}
    .im-pane .im-jump{margin:0 auto 4px;flex:none}
    .im-pane .im-jump[hidden]{display:none}
    .im-editor:focus-within{outline:2px solid var(--accent);outline-offset:1px}
    .im-editor textarea:focus{outline:none}
    .phone .im-bottom .im-pane{height:min(48vh,460px)}
    .im-pane .im-scroll:focus-visible{outline-offset:-3px}
    .im-small{font-size:12.5px;color:var(--soft)}
    .im-pane .im-action{color:var(--accent);font-size:13px;font-weight:550}
    @media(pointer:coarse){
      .app :is(.im-pane,.im-paper,.im-editor,.im-bottom,.fc:has(.im-pane)) :is(button,input.tx,textarea,.im-choice,.im-tick),.app [data-a=imBottom]{min-height:44px;min-width:44px}
      .app .im-pane .im-head .ib{height:44px}
    }
  `;
  document.head.append(styles);


  const intro = T("这周五，河岸放映会开放周六晚场报名。选好场次后，先保存草稿，回来还能接着填。",
    "On Friday, Riverside opens sign-ups for the Saturday evening screening. Pick a time, save your draft and return to finish it.",
    "金曜に川辺の上映会で土曜夜の申込受付を始めます。回を選んで下書きを保存すると、あとから続きが書けます。");
  const cite = () => d.selection ? L("引用选区", "Quote selection", "選択範囲を引用") : L("引用复测记录", "Quote retest notes", "再テスト記録を引用");
  REG.imPaper = {
    meta: () => ({ t: title(), wide:620 }),
    render() {
      const taskPage = d.paper === "task";
      const tools = `<div class="fx wrap">${control(L("讨论", "Discussion", "ディスカッション"),"Side")}${d.personal ? "" : control(taskPage ? title : task, "Paper",taskPage ? "notes":"task","q s")}</div>`;
      const matter = `<h1>${task()}</h1><p>${L("周五 17:00 前更新海报和报名页。", "Update the poster and sign-up page by 5 PM Friday.", "金曜 17 時までにポスターと申込ページを更新。")}</p>
        ${d.link ? `<h2>${kindOf(text(d.link))} · ${label(text(d.link).to)}</h2><p>${html(text(d.link).body)}</p>${later(text(d.link))}<div class="fx wrap">${control(L("回到讨论", "See discussion", "議論に戻る"),"Locate",d.link)}${control(L("解除关联", "Unlink", "関連を解除"),"Unlink","","s q")}</div>` : `<p class="low">${L("还没有关联讨论。", "No discussion linked.", "関連する議論はありません。")}</p>`}`;
      const notes = `<h1>${title()}</h1><p class="im-small">${scopeName()}　·　${L("草稿", "Draft", "下書き")}　·　${demo()}</p>
        <p id="imText" contenteditable="plaintext-only" role="textbox" aria-label="${title()}">${html(d.edit ?? intro)}</p>
        <h2>${L("哪些设备可以报名？", "Which devices can sign up?", "対応する端末")}</h2>
        <p>${L("桌面浏览器已通过测试。移动端的开放时间还在讨论，等复测后再更新这里。", "Desktop browsers passed. Mobile timing is still open. We’ll update this section after retesting.", "デスクトップ版は確認済みです。モバイル版の公開日は再テスト後に更新します。")}</p>
        <h2>${test()}</h2><p class="im-excerpt" id="imReport" tabindex="-1">${report()}</p>
        ${control(cite(),"Cite")}`;
      return `<header class="hd"><span class="sp"></span>${tools}</header><div class="sc"><div class="im-paper">${taskPage ? matter:notes}</div></div>`;
    }
  };
  const preview = (id, c = "") => `<button class="im-preview ${c}" data-a="imLocate" data-v="${id}">${html(text(id).author)} · ${text(id).time}　${html(text(id).body)}</button>`;
  const extract = value => `<button class="im-preview" data-a="imReport">${test()}　${html(value)}</button>`;
  const branch = T("从这句开话题", "Start topic here", "ここからトピックを作成");
  const line = (t, id) => `<button class="im-line" data-a="imLocate" data-v="${id}">${t}</button>`;
  /* 看的不是最新一版时，给一条去新版的路。原来的字不动。 */
  function later(m) {
    return isNew(m) ? "" : line(L(`后来改过，看${nth(newest(m).version)}`,`Changed since. See ${nth(newest(m).version)}`,`その後改訂あり。${nth(newest(m).version)}を見る`), newest(m).id);
  }
  const tick = (id, note) => `<label class="im-tick" title="${L("作为依据","Use as a source","根拠にする")}"><input type="checkbox" data-im-tick="${id}" ${note.sources.includes(id) ? "checked" : ""}
    aria-label="${L("作为依据","Use as a source","根拠にする")}：${esc(read(text(id).author))}　${esc(read(text(id).body))}"></label>`;
  function row(id, first) {
    const m = text(id), marked = d.mark === id, mainRoom = d.id === "main", note = writing(), from = m.from && text(m.from);
    const tools = note ? (canCite(m) ? tick(id, note) : "") :
      icon("chat",reply,"Reply",id) + (mainRoom ? icon("branch",branch,"Start",id) : m.version ? "" : icon("share",share,"Share",id)) + (canCite(m) ? icon("flag",record,"Record",id) : "");
    const version = m.version ? `<p class="b">${kindOf(m)} · ${nth(m.version)}</p>` : "";
    const links = m.sources ? `<details class="im-from" ${isNew(m) ? "open" : ""}><summary class="im-small">${L(`依据 ${m.sources.length} 条`,`${m.sources.length} source${m.sources.length > 1 ? "s" : ""}`,`根拠 ${m.sources.length} 件`)}</summary>${m.sources.map(x => preview(x, "im-one")).join("")}</details>` : "";
    const revise = !note && isNew(m) ? (mine(m) ? control(L("修订","Revise","改訂"),"Revise",id) : "") +
      (d.personal || d.alone ? "" : d.link === id ? control(task,"Paper","task") : control(L("关联事项","Link work item","項目と関連付ける"),"Link",id)) : "";
    const cross = !m.version ? "" : later(m) || (m.previous ? line(L(`改自${nth(text(m.previous).version)}`,`Revised from ${nth(text(m.previous).version)}`,`${nth(text(m.previous).version)}から改訂`), m.previous) : "");
    return `<article tabindex="-1" data-im-id="${id}" class="${marked ? "im-mark" : first ? "im-first" : ""} ${m.version && !isNew(m) ? "im-old" : ""}">
      <div class="fx wrap"><span class="av im-av" aria-hidden="true">${html(m.author).trim().slice(0,1)}</span><b class="sm">${html(m.author)}</b><time class="im-small">${m.time}</time><div class="im-tools fx">${tools}</div></div>
      ${version}${m.quote ? preview(m.quote) : ""}${m.from ? `<div class="im-small">${label(from.to)}${from.version ? ` · ${kindOf(from)} · ${nth(from.version)}` : ""}</div>${preview(m.from)}${from.version ? later(from) : ""}` : `<p>${html(m.body)}</p>`}
      ${m.extract ? extract(m.extract) : ""}${links}${cross}
      <div class="fx wrap">${first && mainRoom && !note ? `<button class="im-action" data-a="imStart" data-v="${id}">${branch()}</button>` : ""}
      ${!note && !mainRoom && isNew(m) ? control(share,"Share",id) : ""}${revise}</div></article>`;
  }
  const unread = n => L(`${n} 条未读`,`${n} unread`,`未読 ${n} 件`);
  const route = id => `<button class="im-pick" data-a="imRoute" data-v="${id}" aria-current="${id===d.id}">${label(id)}
    <span class="im-small">${[id===d.id ? L("当前","Current","現在"):"", d.groups[id].unread ? unread(d.groups[id].unread):"", d.groups[id].pending ? L("待核对","Check send","送信要確認"):""].filter(Boolean).join(" · ")}</span></button>`;
  /* 每条结论只列最新一版，没定的也在。一条都没有时整段不出现。 */
  const verdicts = () => {
    const all = Object.values(d.messages).filter(m => m.version && isNew(m) && d.groups[m.to].rows.includes(m.id)).reverse();
    return all.length ? gh(decision()) + all.map(m => `<button class="im-pick" data-a="imLocate" data-v="${m.id}"><span class="im-clip">${html(m.body)}</span>
      <span class="im-small">${[m.open ? pending() : "", label(m.to), html(m.author), m.time].filter(Boolean).join(" · ")}</span></button>`).join("") : "";
  };
  const query = () => d.fixtureQuery?.() ?? d.query;
  const results = () => {
    const q = query().toLowerCase().trim();
    if (!q) return "";
    const hits = Object.values(d.messages).reverse().filter(m => d.groups[m.to].rows.includes(m.id) &&
      [read(m.body),read(d.groups[m.to].title)].some(s => s.toLowerCase().includes(q)));
    return hits.length ? hits.slice(0,d.limit).map(m => `<button class="im-pick" data-a="imLocate" data-v="${m.id}" aria-current="${d.hit===m.id}">
      <span class="im-small">${label(m.to)} · ${html(m.author)} · ${m.time}</span>${html(m.body)}</button>`).join("") +
      (hits.length > d.limit ? control(L("更多结果","More results","さらに表示"),"More") : "") :
      `<p role="status">${L("没有找到，试试其他词。","No matches. Try a different word.","見つかりません。別の言葉で検索してください。")}</p>`;
  };
  const form = (contents, button, action, disabled = false) => `<div class="im-form">${contents}
    <div class="fx wrap">${control(cancel,"Back")}${control(button,action,"","s p",disabled?"disabled":"")}</div></div>`;
  const field = (k, name, multi = false) => `<label>${name}${multi ? `<textarea class="tx" data-im-field="${k}">${html(d[k] || "")}</textarea>` : `<input class="tx" data-im-field="${k}" value="${html(d[k] || "")}">`}</label>`;
  function contents() {
    const g = current();
    switch (d.page) {
      case "name": return `<div class="im-form"><p>${L("这里只有你。","Only you can read this.","自分だけが読めます。")}</p>${field("alias",L("显示名称","Display name","表示名"))}${control(L("进入讨论","Join discussion","始める"),"Name","","s p",d.alias?.trim()?"":"disabled")}</div>`;
      case "topics": return `<p class="im-small">${d.personal ? L("仅本人","Only you","自分のみ") : L("项目成员可见 · 模拟","Project members · Demo","プロジェクト内で公開・デモ")}</p>${route("main")}${gh(L("话题","Topics","トピック"))}${Object.keys(d.groups).slice(1).reverse().sort((a,b)=>Number(!!d.groups[b].unread)-Number(!!d.groups[a].unread)).map(route).join("")}${control(create,"Start")}${verdicts()}`;
      case "find": return `<label>${L("查主群和话题","Search group and topics","グループとトピックを検索")}<input class="tx soft" data-im-field="query" value="${esc(query())}"></label><div id="imHits">${results()}</div>`;
      case "new": return form(`${d.origin ? preview(d.origin) : ""}${field("heading",L("话题标题","Topic title","トピック名"))}
        ${d.origin ? "" : field("first",L("第一条消息","First message","最初のメッセージ"),true)}`,create,"Create",!canCreate());
      case "share": return form(`${scopeName()} › ${main()}${preview(d.origin)}`,L("发到主群","Post to main","メインに投稿"),"Post");
      case "link": return form(`${task()}${preview(d.origin)}${d.link ? L("将替换当前关联。","Replaces the current link.","今の関連を置き換えます。"):""}`,L("关联此事项","Link this item","この項目に関連付ける"),"Bind");
      case "options": return `<div class="im-stack">${L("模拟下一次发送","Simulate next send","次の送信をシミュレート")}${[
        ["ok",L("正常发送","Normal","通常")],["offline",L("发送前断线","Offline before send","送信前にオフライン")],["lost",L("写入后丢失回执","Lose reply after write","送信後に応答なし")],
        ["reload",L("发送成功，刷新失败","Sent, refresh fails","送信済み、再読込失敗")],["twin",L("修订时，另一窗口先存了一版","Another window saves a version first","改訂中に別の画面が先に保存")]].map(([id,t])=>control(t,"Outcome",id,"s",`aria-pressed="${d.next===id}"`)).join("")}</div>`;
    }
    const start = g.rows.length - g.unread;
    return `${g.source ? `<div class="fx">${preview(g.source)}${!writing() ? icon("chat",reply,"Reply",g.source) : canCite(text(g.source)) ? tick(g.source, writing()) : ""}</div>`:""}${g.rows.map((id,i) =>
      `${i===start ? `<div class="im-unread">${unread(g.unread)}</div>` : ""}${row(id,i===start)}`).join("") ||
      (g.source ? "" : `<p>${L("写下第一句话。","Write the first message.","最初のメッセージを書きましょう。")}</p>`)}`;
  }


  const canSave = () => writing()?.note.trim() && writing().sources.length && !current().pending && !current().offline;
  const canCreate = () => d.heading?.trim() && (d.origin || d.first?.trim());
  const canSend = () => !current().offline && !current().pending && (read(draft().body || "").trim() || draft().extract);
  const sendName = () => L("发给","To","送信先") + " " + scopeName() + " · " + target();
  function recorder() {
    const note = writing(), old = note.previous && text(note.previous), n = note.sources.length;
    return `<section class="im-editor im-record" aria-label="${record()}">
      <div class="fx"><b class="sm">${old ? L(`修订${nth(old.version)}`,`Revise ${nth(old.version)}`,`${nth(old.version)}を改訂`) : record()}</b><span class="sp"></span>${icon("x",L("收起，字留着","Close and keep the draft","下書きを残して閉じる"),"Leave")}</div>
      <textarea rows="2" data-im-field="note" aria-label="${decision()}" placeholder="${L("写下定了什么","Write what was decided","決まったことを書く")}">${html(note.note)}</textarea>
      <div class="im-small" role="status">${n ? L(`依据 ${n} 条`,`${n} source${n > 1 ? "s" : ""}`,`根拠 ${n} 件`) : L("在上面勾选依据","Tick the messages this rests on","上のメッセージから根拠を選ぶ")}</div>
      ${n ? `<div class="im-carry">${note.sources.map(id => `<div class="fx">${preview(id, "im-one")}${icon("x",L("移除","Remove","取り除く"),"Untick",id)}</div>`).join("")}</div>` : ""}
      <label class="im-choice"><input type="checkbox" data-im-open ${note.open ? "checked" : ""}><span>${L("还没定，标成待确认","Not settled yet. Mark as an open question","まだ決まっていない（要確認にする）")}</span></label>
      <div class="fx wrap"><span class="sp"></span>${control(L("放弃","Discard","破棄"),"Discard","","s q")}${control(L("保存到讨论","Save in discussion","議論に保存"),"Save","","s p",canSave() ? "" : "disabled")}</div></section>`;
  }
  function editor() {
    if (writing()) return recorder();
    const {quote,extract:part,body} = draft();
    const carry = (name, item) => `<div class="fx">${item}${icon("x",L("移除","Remove","取り除く"),"Remove",name)}</div>`;
    return `<div class="im-editor">${quote || part ? `<div class="im-carry">${quote ? carry("quote",preview(quote)) : ""}${part ? carry("extract",extract(part)) : ""}</div>` : ""}
      <div class="fx">${d.bottom ? icon("spark",L("返回助理","Back to assistant","アシスタントに戻る"),"Close") : ""}
      <textarea id="imWrite" rows="1" placeholder="${esc(L("发给","To","送信先")+" "+target())}" aria-label="${esc(sendName())}">${html(body || "")}</textarea>
      ${ib("up",L("发送","Send","送信"),"imSend","","im-send",canSend()?"":"disabled")}</div></div>`;
  }
  function status() {
    const g = current();
    const left = Object.entries(g.notes).filter(([key]) => key !== g.writing).map(([key, x]) => `<div class="im-banner fx"><span class="im-one sp">${x.previous ? L(`没写完的修订：`,`Unfinished revision: `,`書きかけの改訂：`) : L("没写完的结论：","Unfinished decision: ","書きかけの結論：")}${x.note.trim() ? html(x.note) : L(`依据 ${x.sources.length} 条`,`${x.sources.length} source${x.sources.length > 1 ? "s" : ""}`,`根拠 ${x.sources.length} 件`)}</span>${control(L("接着写","Continue","続ける"),"Resume",key)}</div>`).join("");
    return trouble(g) + (writing() ? "" : left);
  }
  function trouble(g) {
    if (g.pending) return `<div class="im-banner sm" role="status">${g.refresh ? (text(g.pending).version ? L("已保存，列表未更新。","Saved. List unavailable.","保存済み。表示を更新できません。") : L("已发出，列表未更新。","Sent. List unavailable.","送信済み。表示を更新できません。")) :
      L("回执中断，先核对这一条。","Reply lost. Check before resending.","応答なし。送信結果を確認してください。")}
      ${control(g.refresh ? L("重新加载","Reload","再読込"):L("核对发送结果","Check send","送信を確認"),"Check")}
      <p class="im-block">${html(text(g.pending).body || test)}</p></div>`;
    return g.offline ? `<div class="im-banner sm" role="status">${writing() ? L("断线了，还没保存。","Offline. Not saved yet.","オフライン。まだ保存されていません。") : read(draft().body || "").trim() || draft().extract || draft().quote ? L("断线了，草稿未发出。","Offline. Draft not sent.","オフライン。下書きは未送信です。") : L("断线了。","Offline.","オフラインです。")}${control(L("恢复连接","Reconnect","再接続"),"Online")}</div>` : "";
  }
  function panel() {
    const stream = d.page==="stream", isBack = d.trail.length || writing() || (!stream && d.page!=="name");
    const buttons = `${d.name ? icon("search",find,"Find") : ""}${d.bottom ? icon("side",side,"Side") : icon("down",bottom,"Bottom")}${icon("x",L("关闭讨论","Close discussion","議論を閉じる"),"Close")}`;
    const head = `<header class="hd">${d.bottom ? `<b class="el">${scopeName()}</b>` : `<button class="tt el" data-a="fold" data-v="talk">${scopeName()}</button>`}
      <span class="sp"></span>${buttons}</header>`;
    const tools = `<div class="fx im-head">${isBack ? icon("back",back,"Back") : ""}
      ${stream ? `<button class="im-target" data-a="imTopics" title="${esc(sendName())}"><span class="el">${label(d.id)}</span>${I("down")}</button>`
        : `<b class="el">${label(d.id)}</b><span class="sp"></span>`}
      ${d.name && stream ? control(d.next==="ok" ? demo : L("模拟已开","Demo on","デモ中"),"Options","","q s","data-demo") + icon("plus",create,"Start") : `<span class="im-small">${demo()}</span>`}</div>`;
    queueMicrotask(restore);
    const inner = `${tools}<div class="im-scroll sc" tabindex="0">${contents()}</div>${stream ? control(L("回到最新","Latest","最新へ"),"Latest","","s im-jump","hidden") + status() : ""}`;
    return d.bottom ? `<div class="im-pane">${head}${inner}</div>${stream ? editor() : `<div class="fx im-foot">${icon("spark",L("返回助理","Back to assistant","アシスタントに戻る"),"Close")}<span class="el">${esc(sendName())}</span>${control(back,"Back")}</div>`}`
      : `${head}<div class="im-pane">${inner}${stream ? editor() : ""}</div>`;
  }

  // 只在这组样稿里替换原来的小示意。底部接管同一份草稿，助理输入框原样留下。
  const talkView = REG.talk.render, baseFoot = foot;
  REG.talk.render = id => active() ? panel() : talkView(id);
  foot = function () {
    $(".im-bottom")?.remove();
    baseFoot();
    if (!active()) return;
    if (d.bottom && isUp("talk")) d.bottom = false;
    if (d.bottom) $("#ft").insertAdjacentHTML("beforeend",`<section class="cap im-bottom">${panel()}</section>`);
    else $("#tl").insertAdjacentHTML("afterbegin",kind()==="phone" ? icon("people",sendName(),"Bottom") :
      `<button class="pl" data-a="imBottom" aria-label="${esc(sendName())}" title="${esc(sendName())}">${L("发给","To","送信先")}${I("down")}</button>`);
  };
  function updateJump(sc) {
    const jump=$(".im-jump");
    if (jump) jump.hidden = sc.scrollHeight - sc.scrollTop - sc.clientHeight < 12;
  }
  function remember() {
    const sc = $(".im-scroll");
    if (!sc || !sc.clientHeight) return;
    updateJump(sc);
    if (d.page==="stream" && !d.mark) {
      const top = sc.getBoundingClientRect().top;
      const row = $$("article",sc).find(el=>el.getBoundingClientRect().bottom>top);
      if (row) current().anchor = { id:row.dataset.imId, offset:row.getBoundingClientRect().top-top };
    }
    if (d.page==="find") d.scroll = sc.scrollTop;
  }
  function restore() {
    const sc = $(".im-scroll");
    if (!active() || !sc?.clientHeight) return;
    if (d.page==="find") sc.scrollTop = d.scroll || 0;
    if (d.page!=="stream") return;
    const g = current();
    const jump = d.mark || g.anchor?.id;
    const node = jump ? $(`[data-im-id="${jump}"]`,sc) : $(".im-unread",sc);
    if (node) sc.scrollTop += node.getBoundingClientRect().top-sc.getBoundingClientRect().top-(d.mark ? 12 : g.anchor?.offset ?? 40);
    else sc.scrollTop = sc.scrollHeight;
    updateJump(sc);
    const area = $("#imWrite");
    if (area && draft().range) area.setSelectionRange(...draft().range);
  }
  function refresh(focus) {
    draw();
    restore();
    // 要去的地方已经不在，就回到正在写的那一格，不让键盘落空。
    const el = [...(focus ? [focus,"[data-im-field=note]","#imWrite"] : []),".im-scroll"].map(x=>$(x)).find(x=>x?.checkVisibility());
    el?.focus({preventScroll:true});
  }
  function screen(page, focus) {
    remember();
    d.page = page;
    d.mark = "";
    refresh(focus);
  }
  function navigate(id) {
    remember();
    setAside(current());
    d.id = id;
    d.page = "stream";
    d.trail = [];
    d.mark = "";
    refresh();
  }
  function show(bottom) {
    remember();
    d.bottom = bottom;
    S.conv = false;
    if (bottom) drop("talk"); else lift("talk");
    refresh(d.page==="stream" && !writing() ? "#imWrite" : "[data-im-field]");
  }
  function close() {
    remember();
    d.bottom = false;
    drop("talk");
    refresh("#say");
  }
  const actions = {
    Bottom:()=>show(true), Side:()=>show(false), Close:close,
    Back:()=>{
      if (d.page==="name") return close();
      if (writing() && d.trail.length <= current().depth) return actions.Leave();
      const previous = d.trail.pop();
      if (previous) {
        Object.assign(d,previous);
        refresh(previous.focus);
      } else if (d.page==="stream") close();
      else screen("stream","[data-a=imTopics]");
    },
    Paper:v=>{d.paper=v;refresh(".im-paper button");},
    Report:()=>{
      d.paper="notes";
      if (d.bottom || kind()==="phone") close(); else draw();
      $("#imReport")?.focus();
    },
    Name:()=>{if(d.alias?.trim()) {d.name=d.alias.trim();screen("stream","#imWrite");}},
    Topics:()=>screen("topics","[data-a=imRoute][aria-current=true]"),
    Route:navigate,
    Find:()=>{
      if (d.page==="find") return actions.Back();
      remember();
      d.trail.push({page:d.page,id:d.id,mark:d.mark,focus:"[data-a=imFind]"});
      d.page="find";refresh("[data-im-field=query]");
    },
    Latest:()=>{
      const sc=$(".im-scroll");
      d.mark="";
      sc.scrollTop=sc.scrollHeight;
      remember();
      const last=$$("article",sc).at(-1);
      if (last && last.getBoundingClientRect().bottom <= sc.getBoundingClientRect().bottom+1) {
        current().unread=0;
        delete current().anchor;
        refresh("#imWrite");
      }
    },
    More:()=>{remember();d.limit+=3;refresh("#imHits button:last-child");},
    Locate:(id,el)=>{
      remember();
      // 正在选依据时，同一段里的原话就在上面，直接滚过去。
      if (writing() && text(id).to===d.id) {d.mark=id;return refresh(`[data-im-id="${id}"]`);}
      if (d.page==="find") d.hit=id;
      d.trail.push({id:d.id,page:d.page,mark:d.mark,focus:["find","topics"].includes(d.page) ? `[data-a=imLocate][data-v="${id}"]` : el?.closest(".im-carry") ? "#imWrite" : ".im-scroll"});
      d.id=text(id).to;
      d.page="stream"; d.mark=id;
      if (!d.bottom) lift("talk");
      refresh(`[data-im-id="${id}"]`);
    },
    Start:id=>{
      d.origin=id;d.heading=d.first="";d.trail=[];
      screen("new","[data-im-field=heading]");
    },
    Create:()=>{
      if(!canCreate()) return;
      const id="topic"+Object.keys(d.groups).length;
      d.groups[id]=group(d.heading.trim(),d.origin);
      if(!d.origin) add(id,d.first.trim());
      navigate(id);
      $("#imWrite")?.focus();
    },
    Reply:id=>{draft().quote=id;remember();refresh("#imWrite");},
    Remove:key=>{delete draft()[key];remember();refresh("#imWrite");},
    Cite:()=>{
      if (!d.name) return show(false);
      draft().extract=d.selection || report;
      d.selection="";
      d.page="stream";
      // 引用进的是消息草稿，正在写的结论先收起，让人看得见。
      if (writing()) setAside(current());
      show(d.bottom);
    },
    Options:()=>screen("options","[data-a=imOutcome][aria-pressed=true]"),
    Outcome:v=>{d.next=v;screen("stream","#imWrite");},
    Online:()=>{current().offline=false;refresh("#imWrite");},
    Send:()=>{
      if(!canSend()) return;
      const g=current(), how=d.next==="twin" ? "ok" : d.next;
      if(how!=="ok") d.next="ok";
      if(how==="offline") {g.offline=true;refresh("#imWrite");return;}
      const {body,quote,extract}=draft();
      add(d.id,read(body || "").trim(),{quote,extract});
      g.draft={};
      if(how==="ok") {delete g.anchor; g.unread=0;}
      else {g.pending=g.rows.pop();g.refresh=how==="reload";}
      d.mark="";
      refresh("#imWrite");
    },
    Check:()=>{
      const g=current();
      if(!g.pending) return;
      const saved=text(g.pending).version;
      g.rows.push(g.pending);
      delete g.pending;delete g.anchor;
      g.unread=0;
      refresh("#imWrite");
      toast(saved ? L("已核对，结论已保存。","Checked. Decision saved.","結論は保存済みと確認しました。") : L("已核对，消息已发出。","Checked. Message sent.","送信済みと確認しました。"));
    },
    Record:id=>{
      d.mark="";
      remember();
      const note=write("new",{sources:[id],note:""});
      if(!note.sources.includes(id)) note.sources.push(id);
      refresh("[data-im-field=note]");
      $(`[data-im-id="${id}"]`)?.scrollIntoView({block:"nearest"});
    },
    Revise:id=>{
      d.mark="";
      remember();
      write(id,{previous:id,sources:[...text(id).sources],note:read(text(id).body),open:text(id).open});
      refresh("[data-im-field=note]");
      $(`[data-im-id="${id}"]`)?.scrollIntoView({block:"nearest"});
    },
    Resume:key=>{d.mark="";remember();write(key);refresh("[data-im-field=note]");},
    Leave:()=>{
      d.mark="";
      remember();
      setAside(current());
      refresh("#imWrite");
    },
    Discard:()=>{
      const g=current(), key=g.writing, note=g.notes[key], from=d;
      d.mark="";
      remember();
      delete g.notes[key];g.writing=null;
      refresh("#imWrite");
      if(asItIs(note)!==note.first) toast(L("已放弃","Discarded","破棄しました"),()=>{
        if(!active() || d!==from) return;
        g.notes[key]=note;if(current()===g && d.page==="stream") {g.writing=key;g.depth=d.trail.length;}
        refresh("[data-im-field=note]");
      });
    },
    Untick:id=>{const note=writing();d.mark="";remember();note.sources=note.sources.filter(x=>x!==id);refresh("[data-im-field=note]");},
    Save:()=>{
      if (!canSave()) return;
      const g=current(), note=writing(), how=d.next;
      d.next="ok";
      if(how==="offline") {remember();g.offline=true;return refresh("[data-im-field=note]");}
      const twin=how==="twin" && note.previous;
      if(twin) conclude(d.id,T("桌面周五发，移动端等周三复测。","Ship desktop on Friday. Mobile waits for Wednesday’s retest.","デスクトップは金曜公開。モバイルは水曜の再テスト待ちです。"),{previous:note.previous,sources:[...text(note.previous).sources]});
      const id=conclude(d.id,note.note.trim(),{previous:note.previous,sources:note.sources,open:note.open});
      delete g.notes[g.writing];g.writing=null;
      delete g.anchor;
      d.trail=[];d.mark=id;
      if(how==="lost" || how==="reload") {g.pending=g.rows.pop();g.refresh=how==="reload";d.mark="";}
      refresh(d.mark ? `[data-im-id="${id}"]` : "#imWrite");
      if(twin) toast(L(`另一个窗口先存了${nth(text(id).version-1)}，两版都在`,`Another window saved ${nth(text(id).version-1)} first. Both are kept.`,`別の画面が先に${nth(text(id).version-1)}を保存しました。両方残っています。`));
    },
    Share:id=>{d.origin=id;screen("share","[data-a=imPost]");},
    Post:()=>{
      const m=text(d.origin);
      const id=add("main",m.body,{from:m.id});
      navigate("main");
      d.mark=id;
      refresh(`[data-im-id="${id}"]`);
    },
    Link:id=>{d.origin=id;screen("link","[data-a=imBind]");},
    Bind:()=>{d.link=d.origin;d.paper="task";screen("stream");},
    Unlink:()=>{
      const source=d, id=d.link;
      d.link=null;
      draw();
      toast(L("已解除关联","Unlinked","関連を解除しました"),()=>{
        if (!active() || d!==source || d.link) return;
        d.link=id;
        draw();
      });
    }
  };
  for (const [name,run] of Object.entries(actions)) A["im"+name]=run;


  document.addEventListener("input", e => {
    if (!active()) return;
    const el=e.target;
    if (el.id==="imText") d.edit=el.innerText;
    if (el.id==="imWrite") {
      draft().body=el.value;
      $(".im-send").disabled=!canSend();
    }
    const note=writing(), ticked=el.dataset.imTick;
    if (note && ticked) {
      d.mark="";
      remember();
      note.sources=el.checked ? [...note.sources,ticked] : note.sources.filter(x=>x!==ticked);
      return refresh(`[data-im-tick="${ticked}"]`);
    }
    if (note && el.matches("[data-im-open]")) note.open=el.checked;
    const field=el.dataset.imField;
    if (field==="note") note.note=el.value;
    else if (field) {
      d[field]=el.value;
      if (field==="query") {
        d.fixtureQuery=null;
        d.hit=null;
        d.limit=3;
        d.scroll=0;
        $("#imHits").innerHTML=results();
      }
    }
    if ($("[data-a=imSave]")) $("[data-a=imSave]").disabled=!canSave();
    if ($("[data-a=imCreate]")) $("[data-a=imCreate]").disabled=!canCreate();
    if ($("[data-a=imName]")) $("[data-a=imName]").disabled=!d.alias?.trim();
  });
  document.addEventListener("selectionchange",()=>{
    if (!active()) return;
    const area=$("#imWrite");
    if (area && document.activeElement===area) draft().range=[area.selectionStart,area.selectionEnd];
    const sel=getSelection();
    if (sel && $("#imReport")?.contains(sel.anchorNode) && $("#imReport").contains(sel.focusNode)) {
      d.selection=sel.toString();
      $("[data-a=imCite]").textContent=cite();
    }
  });
  document.addEventListener("scroll",e=>{
    if (active() && e.target.matches?.(".im-scroll")) remember();
  },true);
  document.addEventListener("keydown",e=>{
    if (!active() || e.isComposing || e.keyCode===229 || S.pop || S.dlg || S.topics) return;
    const el=e.target;
    if (e.key==="Escape" && (d.bottom || el.closest(".im-pane,.fc[data-id=talk]"))) {
      e.preventDefault();e.stopImmediatePropagation();actions.Back();
    }
    if (e.key!=="Enter" || e.shiftKey) return;
    const handler=el.id==="imWrite" ? actions.Send : el.dataset.imField==="alias" ? actions.Name :
      el.dataset.imField==="heading" ? actions.Create : null;
    if (handler) {e.preventDefault();e.stopImmediatePropagation();handler();}
  },true);
  const screenDemo = scene => () => {
    $(".toast")?.remove();
    seed(scene);
    at([[["home","imPaper"],"imPaper"]], {m:d.space,side:d.bottom ? null : "talk"});
  };
  batch("132-1",()=>({n:L("项目讨论","Project discussion","プロジェクトの議論"),s:[
    ["im-release",L("发布讨论","Release","公開の相談"),L("从第一条未读开话题，再引用复测记录。","Start a topic at the first unread message and quote the retest.","最初の未読からトピックを作成し、再テスト記録を引用します。"),screenDemo("release")],
    ["im-personal",personal(),L("取名后在一人群写第一句。","Pick a name and write a private note.","表示名を決め、自分だけのグループに投稿します。"),screenDemo("personal")],
    ["im-lost",L("回执中断","Lost reply","応答なし"),L("先核对上一句，下一句仍在输入框。","Check the last post without losing the next draft.","次の下書きを残して前の送信を確認します。"),screenDemo("lost")],
    ["im-find",find(),L("点结果，返回查找，再回话题。","Open a result, return to search and then to the topic.","検索結果を開き、一覧からトピックに戻ります。"),screenDemo("find")],
    ["im-record",decision(),L("从事项查依据，修订后再分享。","Trace the sources from the work item, revise and share.","項目から根拠を確認し、改訂して共有します。"),screenDemo("record")]
  ]}));
  batch("132-5",()=>({n:L("讨论里的结论","Decisions in discussion","議論の結論"),s:[
    ["im-note",L("记一条","Record one","記録する"),L("在消息上勾依据，在下面写结论。可标成待确认。","Tick sources on the messages and write below. It can stay an open question.","メッセージで根拠を選び、下に結論を書きます。要確認にもできます。"),screenDemo("note")],
    ["im-note-list",L("找回来","Find it later","あとで探す"),L("话题下面列着每条结论的最新一版。点开看原话，再返回。","Each decision’s newest version sits under the topics. Open one, then go back.","トピックの下に各結論の最新版が並びます。開いて、戻れます。"),screenDemo("note-list")],
    ["im-note-later",L("后来改过","Changed since","その後の改訂"),L("主群里发的还是第 1 版，旁边有去第 2 版的路。","The main group still shows version 1, with a way to version 2.","メインの投稿は第 1 版のまま。第 2 版へ移動できます。"),screenDemo("note-later")],
    ["im-note-twin",L("两处同时修订","Two revisions at once","同時に改訂"),L("点保存。另一个窗口先存了一版，两版都留着。","Save. Another window got there first, and both versions stay.","保存すると、別の画面の版と両方残ります。"),screenDemo("note-twin")]
  ]}));

})();
