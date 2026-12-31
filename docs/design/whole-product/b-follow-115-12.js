/* 115-12 外部会话持续跟进：打开一次，之后 Molis 自己去看有没有新内容；同一份新进展用在首页、简报、任务板和 Coding；
   AI 能把活交给 Codex 和 Claude Code；哪些工具能用列成一张表。为什么这样画写在 README「115-12 怎么做」。
   原型里的现在是 14:32。会话、版本和结果全是样例，不启动任何真实工具。
   x()：on 跟着没有；ai 项目 AI 能不能用；fo 设置展开没有；seen 看过哪几段；skip 哪几段不跟；gap 有没有读不了的；
   co Coding 走到哪；ho 交出去的那件走到哪；tl 能力表里展开的是哪一行 */
{
  const x = () => F().x12 || null, still0 = () => (still() ? 0 : 1), CC = 6, CX6 = 7;
  const later = (ms, f) => { const me = x(); setTimeout(() => { if (x() === me) f(); }, still0() * ms); };
  const TOOLN = () => ({ cc: "Claude Code", cx: "Codex", oc: "OpenCode", gm: "Gemini CLI", cp: L("Copilot 云端", "Copilot cloud", "Copilot クラウド") });
  const tmark = (k, n = 18) => ["cc", "cx", "gm", "cp", "cu"].includes(k) ? sesMark(k, n) : `<span class="fwm" style="width:${n}px;height:${n}px" aria-hidden="true">${({ oc: "O" })[k] || k}</span>`;
  const lk = (t, a, v = "") => `<button class="b4lk" data-a="${a}" data-v="${esc(v)}">${t}</button>`;
  const REPO = "riverside/web";

  /* ==== 会话：n 是上次看过以后新增几条 ==== */
  const SES = () => [
    { id: "cc", k: "cc", t: L("复现报名表导出的乱码", "Reproduce the garbled signup export", "申込表の書き出しの文字化けを再現"), at: "14:31", n: 4, run: 1 },
    { id: "cx", k: "cx", t: L("检查报名接口会不会被刷", "Check whether the signup API can be spammed", "申込 API が連打されないか確認"), at: "14:08", n: 2 },
    { id: "oc", k: "oc", t: L("把海报压到 2 MB 以下", "Get the poster under 2 MB", "ポスターを 2 MB 以下に圧縮"), at: "11:52", n: 0 },
    { id: "cp", k: "cp", t: L("报名页补英文说明", "English copy for the signup page", "申込ページに英語の説明を追加"), day: 1, at: "18:20", n: 0 },
    { id: "gm", k: "gm", t: L("报名成功后的三句提示", "Three lines after signing up", "申込完了後の案内文 3 案"), day: 1, at: "11:40", n: 0 }
  ];
  const HX = () => ({ id: "hx", k: "cx", t: JOBN(), at: "14:32", n: 0 });
  const ses = id => (id === "hx" ? HX() : SES().find(s => s.id === id));
  const news = s => (x().on && !x().skip[s.id] && !x().seen[s.id] ? s.n : 0), followed = () => SES().filter(s => !x().skip[s.id]).length;

  /* ==== 列表页 ==== */
  const row12 = s => {
    const off = x().skip[s.id], bad = x().gap && s.id === "gm", n = news(s);
    const r = off ? L("不跟", "Not followed", "追跡しない") : bad ? L("停在昨天 11:40", "Stopped at yesterday 11:40", "昨日 11:40 で停止") : s.run && x().on ? `${st("run")}${L("在跑", "Running", "実行中")}` : `<span class="num">${s.at}</span>`;
    return `<button class="fwr ${n ? "fresh" : ""}" data-a="fw" data-v="open:${s.id}"><span class="fwi">${tmark(s.k)}</span><span class="nm">${s.t}</span>${n ? `<span class="fwn num">${L(`新增 ${n} 条`, `${n} new`, `新着 ${n}件`)}</span>` : ""}<span class="fwa">${r}</span></button>`;
  };
  const knob = (k, t, d) => `<div class="fwk"><div><span class="b">${t}</span><span class="low sm">${d}</span></div>${sw(x()[k], "fw", k, t)}</div>`;
  const AIROW = () => knob("ai", L("让这个项目的 AI 也能用", "Let this project's AI use them", "このプロジェクトの AI にも使わせる"), L("写简报、做 Coding 任务时能引用。用到的内容会发给你选的模型服务。", "For briefs and Coding tasks. What it uses goes to the model service you chose.", "ブリーフや Coding の作業で参照します。使った内容は、選んだモデルのサービスに送られます。"));
  const OFFER = () => `<section class="fwo"><p class="fwq">${L("有新内容时，Molis 自己去看。", "Let Molis check for new activity.", "新しい動きを Molis が自分で確認します。")}</p>
    <p class="low">${L("只看，不回话，也不启动它们。以后在这个项目里新开的也算。", "It only looks. It never replies or starts anything. New sessions in this project count too.", "見るだけです。返信も起動もしません。このプロジェクトで今後始めるセッションも対象です。")}</p>
    ${AIROW()}<div class="fx wrap">${bt(L("打开持续跟进", "Turn on following", "継続追跡をオンにする"), "fw", "on", "p")}</div></section>`;
  const LINE = () => {
    if (!x().on) return `<div class="b4l"><span class="fwst low">${L("持续跟进已关，停在 14:32", "Following is off. Last checked 14:32", "継続追跡はオフ。最終確認 14:32")}</span><span class="sp"></span>${bt(L("打开", "Turn on", "オンにする"), "fw", "on", "s")}</div>`;
    return `<div class="b4l"><button class="b4c" data-a="fw" data-v="fo" aria-expanded="${!!x().fo}">${L("持续跟进", "Following", "継続追跡")}<span>${L(`${followed()} 段`, `${followed()} sessions`, `${followed()}件`)}${x().ai ? "" : L(" · 只你自己看", " · just for you", " · 自分だけ")}</span>${I("down")}</button><span class="sp"></span><span class="low sm">${L("14:32 看过", "Checked 14:32", "14:32 に確認")}</span></div>
      <div class="b4f ${x().fo ? "on" : ""}"><div><div class="fwp">${knob("on", L("持续跟进", "Following", "継続追跡"), L("这个项目的外部会话，以后新开的也算。", "Outside sessions in this project, new ones included.", "このプロジェクトの外部セッション。今後の分も含みます。"))}${AIROW()}<p class="low sm">${L("还有 3 段没归到项目，不跟。", "3 more aren't filed under a project, so they're not followed.", "プロジェクト未設定の 3 件は追跡しません。")} ${lk(L("去归类", "File them", "整理する"), "toast", L("打开「待归类」", "Opens To file", "「未整理」を開きます"))}</p></div></div></div>`;
  };
  const GAP = () => x().gap && x().on ? `<p class="b4gp fwg"><span><b>${L("Gemini CLI 更新以后读不了了。", "Gemini CLI can't be read since its update.", "Gemini CLI は更新後、読み取れません。")}</b>${L("它停在昨天 11:40，别的照常。", " It stops at yesterday 11:40. The rest carries on.", "昨日 11:40 で止まっています。ほかは通常どおりです。")}</span>${bt(L("再读一次", "Try again", "もう一度読む"), "fw", "retry", "s")}</p>` : "";
  REG.outs = {
    meta: () => ({ t: L("外部会话", "Outside sessions", "外部セッション"), i: "term", plain: 1 }),
    render() {
      if (!x()) return "";
      const l = SES(), sec = (t, rows) => `<div class="h2" role="heading" aria-level="2">${t}</div><div class="fwls">${rows.map(row12).join("")}</div>`;
      return `<div class="sc b4 fw"><div class="lh"><h1 class="pg">${L("外部会话", "Outside sessions", "外部セッション")}</h1><span class="sp"></span>${bt(L("能用的工具", "Supported tools", "対応ツール"), "open", "outtools", "s")}</div>${x().first ? OFFER() : LINE()}${GAP()}
        ${sec(L("今天", "Today", "今日"), l.filter(s => !s.day))}${sec(L("昨天", "Yesterday", "昨日"), l.filter(s => s.day))}</div>`;
    }
  };

  /* ==== 打开一段：从上次看到的地方接着看 ==== */
  const said12 = t => `<div class="me">${t}</div>`;
  const rep = (k, at, step, t) => `<div class="s6t">${tmark(k)}<span><span class="b">${TOOLN()[k]}</span> <span class="low sm num">${at}</span></span>${step ? `<span class="stpn">${I("check")}${step}</span>` : ""}<div>${t}</div></div>`;
  const STOPL = t => `<div class="stop fwstop" id="fwstop" style="margin:0">${t}</div>`;
  const TALK12 = {
    cc: () => said12(L("有人说导出的报名表中文全是乱码，帮我复现一下。", "Someone says the exported signups come out garbled. Can you reproduce it?", "書き出した申込表が文字化けするそうです。再現してください。")) +
      rep("cc", "13:58", L("看了 4 个文件", "Read 4 files", "4 ファイルを確認"), L("普通名字导出来是好的。我接着试特殊一点的名字。", "Plain names export fine. I'll try some unusual ones next.", "普通の名前は問題ありません。次は特殊な名前を試します。")) +
      STOPL(L("上次看到这里", "You left off here", "前回はここまで")) +
      rep("cc", "14:11", L("试了 12 种名字", "Tried 12 kinds of names", "12 種類の名前を試行"), L("名字里带表情或生僻字就会错，后面几列也跟着错位。", "Emoji or rare characters in a name break it, and the columns after it shift.", "名前に絵文字や珍しい漢字があると崩れ、後ろの列もずれます。")) +
      said12(L("给一份能看到问题的样例。", "Give me a sample that shows it.", "問題が分かるサンプルをください。")) +
      rep("cc", "14:30", L("新建 samples/failing.csv", "Created samples/failing.csv", "samples/failing.csv を作成"), L("样例只有 3 行，一导出就能看到。原因我还在查。", "It's 3 rows, and one export shows the problem. I'm still looking for the cause.", "3 行だけのサンプルです。書き出すとすぐ分かります。原因は調査中です。")) +
      `<div class="s6t">${tmark("cc")}<span class="low">${L("正在看 export.ts", "Reading export.ts", "export.ts を確認中")}</span></div>`,
    cx: () => said12(L("看看报名接口会不会被人刷。只看，别改。", "Check whether the signup API can be spammed. Look only.", "申込 API が連打されないか確認して。変更はしないで。")) + STOPL(L("上次看到这里", "You left off here", "前回はここまで")) +
      rep("cx", "14:05", L("看了 2 个文件", "Read 2 files", "2 ファイルを確認"), L("会。同一个地址一分钟能提交几百次，没有任何限制。", "Yes. One address can submit hundreds of times a minute, with no limit.", "はい。同じ送信元から 1 分に何百回も送信でき、制限がありません。")) +
      rep("cx", "14:08", "", L("加一个每分钟 30 次的上限就够，正常报名碰不到。", "A cap of 30 a minute is enough. Normal signups never reach it.", "1 分 30 回の上限で十分です。通常の申込では届きません。")),
    oc: () => said12(L("海报太大，压到 2 MB 以下。", "The poster is too big. Get it under 2 MB.", "ポスターが重いので 2 MB 以下にして。")) + rep("oc", "11:52", L("改了 poster.webp", "Changed poster.webp", "poster.webp を変更"), L("压到 1.6 MB，打印尺寸没变。", "Down to 1.6 MB at the same print size.", "1.6 MB にしました。印刷サイズは同じです。")),
    gm: () => said12(L("报名成功后给三句提示，别太热情。", "Three lines for after signup. Not too cheery.", "申込完了後の案内を 3 案。控えめな調子で。")) + rep("gm", L("昨天 11:40", "Yesterday 11:40", "昨日 11:40"), "", L("名额留好了，周六见。", "Your seat is saved. See you Saturday.", "お席を確保しました。土曜にお待ちしています。")),
    cp: () => said12(L("给报名页补上英文说明。", "Add English copy to the signup page.", "申込ページに英語の説明を追加して。")) + rep("cp", L("昨天 18:20", "Yesterday 18:20", "昨日 18:20"), L("开了 PR #45", "Opened PR #45", "PR #45 を作成"), L("补了 6 处英文，等人来看。", "Added 6 English strings. Ready for review.", "英語の文言を 6 か所追加しました。レビュー待ちです。")),
    hx: () => `<div class="mh">${L("助理交给 Codex", "Assistant to Codex", "アシスタント → Codex")}${tmark("cx", 16)}</div><div class="me">${JOB()}<br><span class="low sm" style="display:inline-block;margin-top:8px">${L("算做完", "Done means", "完了の条件")}</span><br>${JOBOK()}</div>` + hoSteps()
  };
  REG.fws = {
    meta(id) { const s = x() && ses(id.slice(4)); if (!s) return { t: "", i: "term" }; const h = s.id === "hx", run = h ? ["run", "perm", "run2"].includes(x().ho) : s.run && x().on; return { t: s.t, i: "term", sub: `<span class="s6st" role="status">${st(h && x().ho === "perm" ? "you" : run ? "run" : h && x().ho !== "stop" ? "ok" : "")}<span class="el">${h && x().ho === "perm" ? L("等你点头", "Needs approval", "許可待ち") : h && ["chk", "back"].includes(x().ho) ? L("做完了", "Finished", "完了") : run ? L("在跑", "Running", "実行中") : L("停着", "Idle", "停止中")}${h ? "" : ` · ${x().on && !x().skip[s.id] ? L("14:32 看过", "checked 14:32", "14:32 に確認") : L("没在跟", "not followed", "追跡なし")}`}</span></span>` }; },
    render(id) {
      if (!x()) return ""; const s = ses(id.slice(4)), h = s.id === "hx", n = SES().findIndex(y => y.id === s.id);
      const acts = h ? (["run", "run2", "perm"].includes(x().ho) ? bt(L("停止", "Stop", "停止"), "fw", "hostop", "s") : "") : `${bt(L("交接", "Hand over", "引き継ぐ"), "toast", L("和 115-6 的交接一样", "Same as the 115-6 handover", "115-6 の引き継ぎと同じ"), "s hidn")}<button class="ib" id="fwmore" data-a="pop" data-v="at|fwmore" aria-haspopup="menu" aria-label="${L("更多", "More", "その他")}" title="${L("更多", "More", "その他")}"><svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 12h.01M12 12h.01M18 12h.01" style="stroke-width:2.600"/></svg></button>`;
      return `${hd(id, `<span class="fx s6act" style="gap:7px">${acts}</span>`)}<div class="sc"><h1 class="pg">${s.t}</h1><div class="s6by">${tmark(s.k, 15)}<span>${TOOLN()[s.k]}</span><span>·</span><span>${REPO}</span>${h ? `<span>·</span><span>${L("助理派的", "sent by the Assistant", "アシスタントから")}</span>` : n > 2 ? `<span>·</span><span>${L("昨天", "Yesterday", "昨日")}</span>` : ""}</div><div class="th">${TALK12[s.id]()}</div></div>`;
    }
  };
  POPS.fwmore = () => { const id = cur().slice(4), off = x().skip[id]; return { at: "#fwmore", right: 1, w: 226, h: (x().on ? rw({ i: off ? "look" : "x", n: off ? L("继续跟这一段", "Follow this one again", "この件を再び追跡") : L("不跟这一段", "Don't follow this one", "この件は追跡しない"), a: "fw", v: "skip:" + id }) : "") + rw({ i: "rows", n: L("放到任务板", "Put on the task board", "タスクに置く"), a: "toast", v: L("放到「修好报名表导出」的任务板了", "On the board of “Fix the signup export”", "「申込表の書き出しを修正」に置きました") }) + rw({ i: "clipb", n: L("复制恢复命令", "Copy resume command", "再開コマンドをコピー"), a: "toast", v: L("恢复命令复制好了", "Resume command copied", "再開コマンドをコピーしました") }) }; };

  /* ==== 用在哪：首页、简报、「自动」 ==== */
  {
    const h0 = REG.home.render; REG.home.render = id => {
      const h = h0(id); if (!x()?.home) return h; const l = SES().filter(news);
      const b = `<section class="h3b w6 fw" data-b="outs"><div class="h3h"><h2>${L("外部会话", "Outside sessions", "外部セッション")}</h2><span class="sp"></span>${bt(L("全部 5 段", "All 5", "全 5 件"), "open", "outs", "s q")}</div><div class="h3v"><div class="fwls">${l.map(row12).join("")}</div></div></section>`;
      const d = document.createElement("div"); d.innerHTML = h; const g = $(".h3grid", d); if (!g) return h; (g.children[1] || g.lastElementChild)?.insertAdjacentHTML("afterend", b); return d.innerHTML;
    };
    const b0 = REG.briefs.render; REG.briefs.render = id => {
      const h = b0(id); if (!x()?.brief) return h; const d = document.createElement("div"); d.innerHTML = h; const p = $$(".b4a>p[data-b4p]", d);
      p.at(-1)?.insertAdjacentHTML("afterend", `<p data-b4p><span data-b4e="x12" contenteditable="plaintext-only" spellcheck="false">${L("Claude Code 说复现了导出乱码：名字带表情或生僻字就会错。样例在 samples/failing.csv。", "Claude Code says it reproduced the garbled export: emoji or rare characters in a name break it. The sample is samples/failing.csv.", "Claude Code によると、書き出しの文字化けを再現できました。名前に絵文字や珍しい漢字があると崩れます。サンプルは samples/failing.csv。")}</span>${src(p.length + 1, "fws:cc")}</p>`);
      return d.innerHTML;
    };
    const a0 = REG.autos.render; REG.autos.render = id => {
      const h = a0(id); if (!x()?.auto) return h; const on = x().auto === "open", off = !x().on;
      return h.replace('<span class="num">3</span>', '<span class="num">4</span>').replace(/<\/div>\s*$/, `<div class="h2" role="heading" aria-level="2">${L("一直开着", "Always on", "常に実行")}</div><div class="b4is"><button class="b4i au ${off ? "low" : ""}" data-a="fw" data-v="auto" aria-expanded="${on}"><span class="b4id">${off ? L("已停用", "Off", "停止中") : L("随时", "Any time", "随時")}</span><span class="nm b4an">${L("看外部会话有没有新内容", "Check outside sessions for new activity", "外部セッションの新着を確認")}</span><span class="low sm hidn">${L("14:32 看过", "Checked 14:32", "14:32 に確認")}</span><span class="b4wh low sm hidn">${I("term")}${L("外部会话", "Sessions", "外部")}</span></button>${on ? `<div class="b4ao"><p class="low">${L(`跟着这个项目的 ${followed()} 段会话。只看，不用模型。`, `Follows ${followed()} sessions in this project. It only looks and uses no model.`, `このプロジェクトの ${followed()} 件を追跡。見るだけで、モデルは使いません。`)}</p><div class="fx wrap">${bt(L("在外部会话里改", "Change it in Outside sessions", "外部セッションで変更"), "fw", "goset", "s")}${off ? "" : bt(L("停用", "Turn off", "停止"), "fw", "autooff", "s q")}</div></div>` : ""}</div></div>`);
    };
  }

  /* ==== 等外部的结果：Coding 这一步停着，不花钱；有了新内容自己接着做 ==== */
  const EXP = () => L("修好报名表导出", "Fix the signup export", "申込表の書き出しを修正");
  TB["code:export"] = () => {
    const w = x()?.co === "wait", done = x()?.co === "done";
    return { items: [
      T("x1", "ok", 4, L("看导出的代码", "Read the export code", "書き出しのコードを確認"), { q: L("看看导出是怎么写的。", "See how the export is written.", "書き出しの処理を確認する。"), a: L("两个地方都可能出错，要有样例才能定。", "Two places could be at fault. A sample will settle it.", "原因の候補は 2 か所。サンプルがあれば特定できます。") }),
      T("x2", w ? "run" : "ok", CC, L("给一份样例", "Give a sample", "サンプルを用意"), { by: "Claude Code", ext: "fws:cc", tail: w ? L("新增 2 条", "2 new", "新着 2件") : "" }),
      T("x3", w ? "" : done ? "ok" : "run", 4, L("照样例修导出", "Fix the export with it", "サンプルに合わせて修正"), { r: L("1 分钟", "1 min", "1 分") }),
      T("x4", done ? "ok" : "", 4, L("跑一遍全部用例", "Run every test", "全テストを実行"), {})
    ] };
  };
  REG["code:export"] = {
    meta: () => ({ t: EXP(), i: "code", list: "coding", sub: `${REPO} · main`, self: 1, busy: 1 }),
    render(id) {
      const c = x()?.co || "wait", w = c === "wait", stp = (s, t, d = "", r = "") => `<div class="stp">${st(s)}<div class="fx wrap"><span>${t}</span><span class="low">${d}</span>${r ? `<span class="sp"></span>${r}` : ""}</div></div>`;
      return SUB(id, `${hd(id, `${TBB()}`)}<div class="sc"><div class="th"><div class="me">${L("报名表导出来中文是乱码，修好它。能复现的样例等 Claude Code 给，它在我终端里查。", "The signup export comes out garbled. Fix it. Claude Code is working on a failing sample in my terminal, so wait for that.", "申込表を書き出すと文字化けします。直してください。再現サンプルは、ターミナルの Claude Code が用意中です。")}</div><div>
        ${stp("ok", L("看了导出的代码", "Read the export code", "書き出しのコードを確認"), L("两个地方都可能出错，要有样例才能定", "two places could be at fault, a sample will settle it", "原因の候補は 2 か所。サンプルで特定します"))}
        ${w ? `<div class="stp">${st("")}<div><div class="fx wrap"><span>${L("等 Claude Code 给样例", "Waiting for Claude Code's sample", "Claude Code のサンプル待ち")}</span><span class="sp"></span>${bt(L("看那段会话", "Open its session", "セッションを見る"), "open", "fws:cc", "s")}</div><p class="low fwwt">${L("14:32 看过，还没有样例。有了我自己接着做，等的时候不用模型。", "Checked 14:32, no sample yet. I'll go on by myself when it lands. Waiting uses no model.", "14:32 に確認。サンプルはまだです。届いたら自動で続けます。待機中はモデルを使いません。")}</p></div></div>`
          : stp("ok", L("等到了 Claude Code 的样例", "Got Claude Code's sample", "Claude Code のサンプルを受領"), "samples/failing.csv · 14:30", bt(L("看那段会话", "Open its session", "セッションを見る"), "open", "fws:cc", "s"))
            + stp("ok", L("用它跑出了同样的错", "Reproduced the same error with it", "同じエラーを再現"), L("第 2 行的名字带表情", "the name in row 2 has an emoji", "2 行目の名前に絵文字"))
            + (c === "done" ? stp("ok", L("改了 export.ts", "Changed export.ts", "export.ts を変更"), "+6 −2") + stp("ok", L("样例和 24 个用例都过了", "The sample and all 24 tests pass", "サンプルと 24 件のテストがすべて成功")) : stp("run", L("在改 export.ts", "Changing export.ts", "export.ts を変更中")))}
        </div>${w ? `<div>${bt(L("模拟：样例到了", "Simulate: the sample lands", "模擬：サンプルが届く"), "fw", "land", "s q", "data-demo")}</div>` : ""}${msgs(id)}</div></div>`);
    }
  };

  /* ==== 交给外部工具：助理先问你，再交；它要批准，也在这段对话里问 ==== */
  const JOB = () => L("给报名接口加上限流，别影响正在报名的人。", "Rate-limit the signup API without affecting people signing up.", "申込 API に回数制限を付けて。申込中の人には影響しないように。");
  const JOBN = () => L("给报名接口加限流", "Rate-limit signups", "申込 API に回数制限");
  const JOBOK = () => L("一分钟超过 30 次就拦下；原有用例都过。", "More than 30 a minute is blocked, and the existing tests pass.", "1 分 30 回を超えたら止める。既存のテストがすべて通る。");
  const HO = () => x()?.ho, KEY = "data:signup";
  const hoSteps = () => { const h = HO(), n = ["run", "perm", "run2", "chk", "back", "stop"].indexOf(h), s = [["ok", L("看了报名接口", "Read the signup API", "申込 API を確認")]];
    if (h === "perm") s.push(["you", L("想装 1 个依赖", "Wants to install 1 package", "パッケージを 1 件追加したい")]); else if (n >= 2) s.push(["ok", x().nodep ? L("不装依赖，自己写了一个", "No package, wrote its own", "追加せず自前で実装") : L("装了 1 个依赖", "Installed 1 package", "パッケージを 1 件追加")]);
    s.push(...(h === "run" ? [["run", L("在改接口", "Changing the API", "API を変更中")]] : h === "run2" ? [["run", L("在补用例", "Adding tests", "テストを追加中")]] : ["chk", "back"].includes(h) ? [["ok", L("改了 2 个文件，补了 3 个用例", "Changed 2 files, added 3 tests", "2 ファイルを変更、テストを 3 件追加")]] : []));
    return `<div class="s6t">${tmark("cx")}<span class="b">Codex</span><div>${s.map(([a, t]) => `<div class="tp ${a}">${st(a)}<span>${t}</span></div>`).join("")}${["chk", "back"].includes(h) ? `<div style="margin-top:8px">${L("加好了。一分钟最多 30 次，超过的会看到“稍后再试”。", "Done. 30 a minute at most, and anything over that sees “try again later”.", "追加しました。1 分 30 回まで。超えると「しばらくしてから」と表示します。")}</div>` : ""}</div></div>`; };
  const kv12 = (a, b) => `<div class="fwkv"><span class="low">${a}</span><span>${b}</span></div>`;
  const opt3 = (id, l) => l.map((o, i) => ({ t: () => o[0](), then: () => o[1](), run: () => o[2]() }));
  DEC.push({ id: "x12ask", i: "xcx", undo: false, open: KEY, when: () => HO() === "ask", from: () => L("报名表 · 助理", "Signups · Assistant", "申込表・アシスタント"),
    q: () => L("把这件事交给 Codex？", "Hand this to Codex?", "この作業を Codex に任せますか？"),
    body: () => `<div class="fwkvs">${kv12(L("要做的", "Task", "作業"), JOB())}${kv12(L("算做完", "Done means", "完了の条件"), JOBOK())}${kv12(L("在哪做", "Where", "場所"), REPO)}</div><p class="low sm fwfoot">${L("Codex 用你自己的账号和额度，按它自己的设置运行，Molis 的命令限制管不到它。", "Codex runs on your own account and quota, under its own settings. Molis's command limits don't apply to it.", "Codex はあなたのアカウントと利用枠を使い、自身の設定で動きます。Molis のコマンド制限は及びません。")}</p>`,
    opts: opt3("x12ask", [[() => L("交这一次", "Hand it over", "今回だけ任せる"), () => L("交给 Codex 了", "Handed to Codex", "Codex に任せました"), () => go12("run", 1)], [() => L("这个项目以后都可以", "Always in this project", "このプロジェクトでは常に許可"), () => L("交给 Codex 了。在「权限」里随时能收回", "Handed to Codex. Take it back any time in Permissions", "Codex に任せました。「権限」でいつでも取り消せます"), () => go12("run", 1)], [() => L("不交", "Don't", "任せない"), () => L("没有交出去", "Not handed over", "任せていません"), () => go12("no0")]]) });
  DEC.push({ id: "x12perm", i: "xcx", undo: false, open: KEY, when: () => HO() === "perm", from: () => "Codex · " + JOBN(),
    q: () => L("Codex 想运行一条命令", "Codex wants to run a command", "Codex がコマンドの実行を求めています"),
    body: () => `<code class="s6cmd">npm install express-rate-limit</code><p class="low sm fwfoot">${L(`在 ${REPO} 里运行。只答这一次，不改它自己的设置。`, `Runs in ${REPO}. This answers once and leaves its settings alone.`, `${REPO} で実行します。今回だけの回答で、ツール側の設定は変わりません。`)}</p>`,
    opts: opt3("x12perm", [[() => L("允许这一次", "Allow once", "今回だけ許可"), () => L("它接着做了", "It's going on", "作業を続けています"), () => go12("run2", 1)], [() => L("不允许", "Don't allow", "許可しない"), () => L("没有运行那条命令", "That command didn't run", "コマンドは実行していません"), () => { x().nodep = 1; go12("run2", 1); }]]) });
  function go12(s, play) {
    x().ho = s; if (s === "ask") delete S.done.x12ask; if (s === "perm") delete S.done.x12perm; re12(); if (!play) return;
    if (s === "run") later(2600, () => HO() === "run" && go12("perm")); if (s === "run2") later(2400, () => HO() === "run2" && go12("chk", 1)); if (s === "chk") later(1500, () => HO() === "chk" && go12("back"));
  }
  const re12 = () => { draw(); const b = $("#cv .ct .sc") || $('.paper[data-id="chat"] .ct .sc'); if (b) b.scrollTop = b.scrollHeight; };
  const CARD12 = id => { const d = DEC.find(y => y.id === id); return `<div class="card" data-ask="hx"><div class="q">${d.q()}</div>${d.body()}<div class="fx wrap" style="margin-top:14px">${d.opts.map((o, i) => bt(`${o.t()}<kbd>${i + 1}</kbd>`, "decide", id + "|" + i, i ? (i > 1 ? "q" : "") : "p")).join("")}</div></div>`; };
  document.addEventListener("keydown", e => { if (!x() || S.pop || e.target.closest?.("input,textarea,[contenteditable]") || e.metaKey || e.ctrlKey || e.altKey || !/^[1-3]$/.test(e.key)) return; const b = $$('.cv:not([hidden]) .card[data-ask=hx] [data-a=decide]')[+e.key - 1]; if (b) { e.preventDefault(); b.click(); } });
  const THREAD = () => {
    const h = HO(), at = t => `<div class="me"><b>@Codex</b> ${t}</div>`, rc = t => `<div class="rc">${t}</div>`; let o = at(JOB());
    if (h === "queue") return o + says(0, L("Coding 正在改同一个文件夹。等它停手，我就交给 Codex。", "Coding is changing the same folder. I'll hand this to Codex when it's done.", "Coding が同じフォルダーを変更中です。終わり次第、Codex に任せます。"), `<div class="fx wrap" style="margin-top:10px">${bt(L("看 Coding 在改什么", "See what Coding is changing", "Coding の変更を見る"), "open", "code:signup", "s")}${bt(L("不交了", "Cancel", "やめる"), "fw", "hono", "s q")}</div>`);
    if (h === "net") return o + says(0, L("这个项目的联网关着，没有交给 Codex。它自己会联网，Molis 拦不住。", "This project is offline, so I didn't hand it to Codex. It goes online by itself, and Molis can't stop that.", "このプロジェクトはオフラインのため、Codex には任せていません。Codex は自分で通信し、Molis では止められません。"), `<div class="fx wrap" style="margin-top:10px">${bt(L("让 Coding 做", "Let Coding do it", "Coding に任せる"), "fw", "tocoding", "s p")}${bt(L("打开联网", "Go online", "オンラインにする"), "fw", "goask", "s")}</div>`);
    if (h === "ask") return o + says(0, L("交出去之前，先跟你确认。", "Checking with you before I hand it over.", "任せる前に確認させてください。"), CARD12("x12ask"));
    if (h === "no0") return o + rc(L("你没有同意交给 Codex", "You didn't hand it to Codex", "Codex には任せませんでした")) + says(0, L("好，没交出去。要我让 Coding 做吗？", "OK, it stays here. Shall I ask Coding instead?", "わかりました。代わりに Coding に頼みますか？"));
    if (h === "coding") return o + says(0, L("交给 Coding 了。办完我核对一遍，再告诉你。", "Handed to Coding. I'll check the result and tell you.", "Coding に任せました。終わったら確認して報告します。"));
    o += rc(L("你同意了交给 Codex", "You approved handing it to Codex", "Codex に任せることを許可しました")) + says(0, L("交给 Codex 了。办完我核对一遍，再告诉你。", "Handed to Codex. I'll check the result and tell you.", "Codex に任せました。終わったら確認して報告します。"));
    if (h === "stop") return o + rc(L("你停下了 Codex", "You stopped Codex", "Codex を停止しました")) + says(0, L("停下了。改到一半的文件还在，没有撤销。", "Stopped. Half-finished files are still there. Nothing was undone.", "停止しました。途中まで変更したファイルはそのまま残っています。"));
    if (h === "perm") return o + `<div class="an">${who(CX6)}<span class="b">Codex</span><div class="ans">${L("有件事要你定。", "I need a decision from you.", "確認してほしいことがあります。")}${CARD12("x12perm")}</div></div>`;
    if (["run2", "chk", "back"].includes(h)) o += rc(x().nodep ? L("你没让它装依赖", "You didn't allow the package", "パッケージの追加を許可しませんでした") : L("你允许了那条命令", "You allowed that command", "コマンドを許可しました"));
    if (h === "chk") return o + says(0, `<span class="low">${L("Codex 说做完了，我在核对", "Codex says it's done. Checking it now", "Codex が完了を報告。確認しています")}<span class="crt"></span></span>`);
    if (h === "back") return o + says(0, L("限流加好了。我核对过：27 个用例都过，连点 40 次，后 10 次被拦下。", "The limit is in. I checked: all 27 tests pass, and of 40 rapid tries the last 10 were blocked.", "回数制限を追加しました。確認結果：テスト 27 件がすべて成功、40 回連打すると後の 10 回が止まりました。"), `<div class="bd"><button class="cl" data-a="beside" data-v="diff:signup">${I("branch")}<span class="el">${L("看改动", "Review the changes", "変更を見る")}</span><span class="x num">+38 −3${I("chev")}</span></button><button class="cl" data-a="open" data-v="fws:hx"><span class="fwi">${tmark("cx", 15)}</span><span class="el">${L("Codex 的过程", "How Codex did it", "Codex の作業過程")}</span><span class="x num">${L("4 分钟", "4 min", "4 分")}${I("chev")}</span></button></div>`);
    return o;
  };
  Object.defineProperty(TB, KEY, { configurable: true, enumerable: true, get: () => !HO() || ["net", "no0", "at"].includes(HO()) ? undefined : () => {
    const h = HO(), q = h === "queue", cd = h === "coding", s = { ask: "you", perm: "you", run: "run", run2: "run", chk: "chk", back: "ok", stop: "hold" }[h] || "";
    return { items: [...(q ? [T("h0", "run", 4, L("报名页加场次选择", "Add a session picker", "回の選択を追加"), { by: "Coding" })] : []), T("hx", cd ? "run" : s, cd ? 4 : CX6, JOBN(), { by: cd ? "Coding" : "Codex", ...(["run", "run2", "chk", "back", "stop"].includes(h) ? { ext: "fws:hx" } : {}), tail: q ? L("排着", "queued", "順番待ち") : "" }), T("h2", h === "back" ? "ok" : h === "chk" ? "run" : "", 0, L("核对限流和原有用例", "Check the limit and tests", "制限と既存テストを確認"), {})] };
  } });
  {
    const c0 = REG.chat.render; REG.chat.render = id => {
      if (!HO() || S.last !== KEY) return c0(id);
      const h = hd(id, `${ib("term", L("终端", "Terminal", "ターミナル"), "term", "")}`), free = CX.place === "conv" ? !S.tbw : !isUp("board");
      return SUB(KEY, `${h}<div class="sc"><div class="th">${HO() === "at" ? "" : THREAD()}${free && tbOf(KEY) ? NOW(KEY) : ""}</div></div>`);
    };
    /* @ 的名单里多出外部工具，写明是外面的，不写用量和版本 */
    const m0 = mention; mention = function (t) {
      if (HO() !== "at" || !t || t.k !== "@") return m0(t);
      $("#mn")?.remove(); const has = s => s.toLowerCase().includes(t.q), out = L("外部工具", "outside tool", "外部ツール");
      const o = [[4, L("在代码仓库里改", "works in the repository", "リポジトリで作業"), 1], ...[1, 2, 3].map(i => [i, ROLES()[i][1], 1]), [CX6, out, 2], [CC, out, 2]].map(([w, r, g]) => ({ n: WHOS()[w][0], r, who: w, at: 1, g })).filter(y => has(y.n)); if (!o.length) { S.mn = null; return; }
      S.mn = { t, o, i: S.mn?.t.k === "@" ? Math.min(S.mn.i, o.length - 1) : Math.max(0, o.findIndex(y => y.who === CX6)) }; const b = box(); let g = 0;
      $(".app").insertAdjacentHTML("beforeend", `<div class="menu" id="mn" role="listbox" aria-label="${L("交给谁", "Hand to", "任せる相手")}" style="left:${b.l}px;bottom:${b.b + 9}px;width:${Math.min(320, b.w)}px">${o.map((y, i) => { const h = y.g !== g ? gh(y.g === 1 ? L("让助理交给", "The Assistant hands it to", "アシスタントから任せる") : L("在这台电脑上的外部工具", "Outside tools on this computer", "このパソコンの外部ツール")) : ""; g = y.g; return h + rw({ ...y, a: "pick", v: i, r: y.g === 2 ? "" : y.r, x: `role="option" aria-selected="${i === S.mn.i}" id="mn${i}"` }); }).join("")}</div>`);
      $("#say").setAttribute("aria-activedescendant", "mn" + S.mn.i);
    };
    const p0 = pick; pick = function (i) { const y = S.mn?.o[i]; if (HO() !== "at" || !y?.at) return p0(i); const { t } = S.mn, ta = $("#say"), rest = ta.value.slice(t.e), put = "@" + y.n + (/^\s/.test(rest) ? "" : " "); $("#mn")?.remove(); S.mn = null; ta.value = ta.value.slice(0, t.s) + put + rest; foot(); ta.focus(); };
    const s0 = send; send = function (v) { if (HO() !== "at") return s0(v); if (!$("#say").value.trim()) return; $("#say").value = ""; $("#mn")?.remove(); S.mn = null; go12("ask"); };
  }

  /* ==== 哪些工具能用 ==== */
  const LET = () => [["cu", "Cursor", L("会话存在它自己的库里，没有公开的读法。", "Sessions sit in its own store, with no public way to read them.", "独自の保存形式で、公開された読み取り方法がありません。")],
    ["G", "Grok Build", L("只能一段一段导出，列表没有给程序用的格式。", "Sessions export one at a time, and the list has no machine-readable form.", "1 件ずつの書き出しのみで、一覧に機械可読の形式がありません。")],
    ["K", "Kiro CLI", L("能列出会话，内容在它自己的数据库里。", "It lists sessions, but the content stays in its own database.", "一覧は出せますが、内容は独自のデータベースにあります。")],
    ["A", "Amp", L("有列表和导出命令，还没在电脑上试过。", "It has list and export commands, not tried on a computer yet.", "一覧と書き出しのコマンドはありますが、未検証です。")]];
  const CANR = () => [["gm", "Gemini CLI", 1], ["cp", L("Copilot 云端", "Copilot cloud", "Copilot クラウド"), 1], ["oc", "OpenCode", 1], ["Q", "Qwen Code"], ["C", "Copilot CLI"], ["B", "CodeBuddy Code"], ["K", "Kimi Code"], ["M", "MiniMax Code"], ["P", "Pi"], ["Q", "Qoder CLI"], ["Q", L("Qoder CLI 国内版", "Qoder CLI (China)", "Qoder CLI（中国版）")]];
  const trow = (k, n, r, c = "") => `<div class="fwt ${c}"><span class="fwi">${tmark(k)}</span><span class="nm">${n}</span><span class="r">${r}</span></div>`;
  REG.outtools = {
    meta: () => ({ t: L("能用的工具", "Supported tools", "対応ツール"), i: "plug", plain: 1 }),
    render() {
      if (!x()) return ""; const allow = (id, n) => sw(x().tools[id] !== 0, "fw", "tool:" + id, L("允许读 ", "Allow reading ", "読み取りを許可：") + n), here = CANR().filter(c => c[2]), gone = CANR().filter(c => !c[2]), sec = (t, d, h) => `<div class="h2" role="heading" aria-level="2">${t}<span class="low sm">${d}</span></div><div class="fwts">${h}</div>`;
      const ver = v => `<span class="low sm num hidn">${L("测过 ", "Tested ", "検証済み ")}${v}</span>`;
      return `<div class="sc b4 fw"><div class="lh"><h1 class="pg">${L("能用的工具", "Supported tools", "対応ツール")}</h1><span class="sp"></span>${bt(L("外部会话", "Outside sessions", "外部セッション"), "open", "outs", "s")}</div>
        ${sec(L("能看，也能接活", "Can be read, can take work", "閲覧と作業の依頼が可能"), "", trow("cc", "Claude Code", ver("2.1.295") + allow("cc", "Claude Code")) + trow("cx", "Codex", ver("0.177.3") + allow("cx", "Codex")))}
        ${sec(L("能看", "Can be read", "閲覧のみ"), "", here.map(([k, n]) => trow(k, n, ver({ gm: "0.61.0", cp: L("12 月 30 日", "Dec 30", "12月30日"), oc: "1.18.4" }[k]) + allow(k, n))).join("") + `<button class="fwt fwx" data-a="fw" data-v="tl:gone" aria-expanded="${x().tl === "gone"}"><span class="nm low">${L(`另外 ${gone.length} 个没装在这台电脑上`, `${gone.length} more aren't on this computer`, `ほか ${gone.length} 件はこのパソコンに未導入`)}</span>${I("down")}</button>${x().tl === "gone" ? `<div class="fwgone">${gone.map(([k, n]) => `<span>${tmark(k, 16)}${n}</span>`).join("")}</div>` : ""}`)}
        ${sec(L("还看不了", "Can't be read yet", "未対応"), "", LET().map(([k, n, why]) => { const on = x().tl === n; return `<button class="fwt fwx" data-a="fw" data-v="tl:${n}" aria-expanded="${on}"><span class="fwi">${tmark(k)}</span><span class="nm">${n}</span>${I("down")}</button>${on ? `<div class="fwwhy"><p>${why}</p><p class="low">${L(`现在可以在 ${n} 里复制对话，贴给助理或 Coding 接着做。`, `For now, copy the conversation in ${n} and paste it to the Assistant or Coding.`, `今は ${n} で会話をコピーし、アシスタントか Coding に貼り付けて続けられます。`)}</p></div>` : ""}`; }).join("") + `<p class="low sm fwmore2">${L("另外 33 个桌面、编辑器和云端入口也还看不了，多数没有公开的读法。", "Another 33 desktop, editor and cloud entries can't be read either. Most have no public way in.", "ほかに 33 のデスクトップ、エディター、クラウドの入口も未対応です。多くは公開された読み取り方法がありません。")}</p>`)}</div>`;
    }
  };

  /* ==== 动作 ==== */
  const keep = q => { draw(); $(q)?.focus({ preventScroll: true }); };
  A.fw = v => {
    if (!x()) return; const [c, a = ""] = v.split(/:(.*)/), s = x(), back = `[data-a=fw][data-v="${v}"]`; if (!["skip"].includes(c)) S.pop = null;
    switch (c) {
      case "open": s.from = a; return openAt(a);
      case "fo": s.fo = !s.fo; return keep(back);
      case "on": if (s.first || !s.on) { Object.assign(s, { on: 1, first: 0, fo: 0 }); keep("[data-v=fo]"); return toast(L("在跟着了", "Following", "追跡を始めました")); } s.on = 0; s.fo = 0; keep('[data-a=fw][data-v=on]'); return toast(L("持续跟进关了", "Following is off", "継続追跡をオフにしました"), () => { s.on = 1; draw(); });
      case "ai": s.ai = s.ai ? 0 : 1; keep(back); return s.first ? 0 : toast(s.ai ? L("简报和 Coding 能用了", "Briefs and Coding can use them", "ブリーフと Coding で使えます") : L("只你自己看，AI 用不了", "Just for you. AI can't use them", "自分だけが見られます。AI は使えません"), () => { s.ai = s.ai ? 0 : 1; draw(); });
      case "retry": s.gap = 0; draw(); return toast(L("读到了，没有新内容", "Read it. Nothing new", "読み取れました。新着はありません"));
      case "skip": { const was = s.skip[a]; s.skip[a] = !was; S.pop = null; all(); return toast(was ? L("继续跟这一段", "Following this one again", "この件の追跡を再開") : L("不跟这一段了", "No longer following this one", "この件の追跡をやめました"), () => { s.skip[a] = was; all(); }); }
      case "auto": s.auto = s.auto === "open" ? 1 : "open"; return keep(back);
      case "autooff": s.on = 0; keep("[data-v=auto]"); return toast(L("停用了", "Turned off", "停止しました"), () => { s.on = 1; draw(); });
      case "goset": s.fo = s.on; return open("outs");
      case "land": s.co = "fix"; draw(); return later(2600, () => { if (s.co === "fix") { s.co = "done"; draw(); } });
      case "hostop": go12("stop"); return toast(L("Codex 停下了", "Codex stopped", "Codex を停止しました"));
      case "hono": s.ho = "no0"; return re12();
      case "goask": toast(L("这个项目能联网了", "This project is online", "このプロジェクトをオンラインにしました")); return go12("ask");
      case "tocoding": return go12("coding");
      case "tool": s.tools[a] = s.tools[a] === 0 ? 1 : 0; keep(back); return toast(s.tools[a] ? L("能读了", "Reading is on", "読み取りをオンにしました") : L("不再读，也不再跟", "No longer read or followed", "読み取りと追跡をやめました"), () => { s.tools[a] = s.tools[a] ? 0 : 1; draw(); });
      case "tl": s.tl = s.tl === a ? "" : a; return keep(back);
    }
  };
  /* 打开一段：停在上次看到的那条线，新的在它下面；看过就不再算新的 */
  function openAt(id) { open("fws:" + id); const l = $("#fwstop"), b = l?.closest(".sc"); if (b) b.scrollTop = Math.max(0, l.offsetTop - b.offsetTop - 90); if (x()) x().seen[id] = 1; }

  /* ==== 屏 ==== */
  { const t0 = A.topic; A.topic = i => { if (F().x12) { F().x12 = null; ["x12ask", "x12perm"].forEach(k => delete S.done[k]); if (F().b4) F().b4 = null; F().b4n = false; } t0(i); }; }
  const base12 = o => { ["x12ask", "x12perm"].forEach(k => delete S.done[k]); F().x12 = { on: 1, ai: 1, fo: 0, first: 0, seen: {}, skip: {}, tools: {}, gap: 0, tl: "", co: "", ho: "", ...o }; };
  const list = (o = {}) => () => { base12(o); at([[["home", "outs"], "outs"]]); };
  const ho = s => () => { base12({}); tb0(); chatAt({ gs: "", gt: "", cont: "" }, KEY); Object.assign(S.done, { cap: 0, guide: 0, send: 1 }); x().ho = s; re12(); };
  const coding12 = (co, side) => () => { base12({ co }); tb0(); at([[["home", "code:export"], "code:export"]], { m: "p:river", side }); };
  batch("115-12", () => ({ n: L("外部会话持续跟进 · 样例", "Following outside sessions · demo", "外部セッションの継続追跡 · デモ"), s: [
    ["fw-off", L("还没开", "Not on yet", "オンにする前"), L("一次说清：看什么、不做什么、AI 能不能用", "Says once what it looks at, what it never does, and whether AI may use it", "何を見て、何をせず、AI が使えるかを一度で説明"), list({ on: 0, first: 1 })],
    ["fw-on", L("跟着", "Following", "追跡中"), L("有新的才加深，点开从新的地方看起。点一段试试", "Only new ones stand out. Open one to start where it's new", "新着だけが目立つ。開くと新しいところから"), list()],
    ["fw-open", L("点开一段", "Open one", "1 件を開く"), L("停在上次看到的那条线", "Stops at the line you left off", "前回見た位置で止まる"), () => { list()(); openAt("cc"); }],
    ["fw-set", L("改设置", "Settings", "設定"), L("就在原处展开；看不看和 AI 用不用是两个开关", "Opens in place. Looking and AI use are two switches", "その場で展開。確認と AI の利用は別々のスイッチ"), list({ fo: 1 })],
    ["fw-own", L("只你自己看", "Just for you", "自分だけ"), L("AI 用不了，列表和首页照常", "AI can't use them. The list and home still work", "AI は使えない。一覧とホームは通常どおり"), list({ ai: 0 })],
    ["fw-skip", L("有一段不跟", "Skip one", "1 件を除外"), L("在那段会话的「更多」里点一下", "One tap under More in that session", "そのセッションの「その他」から"), () => { list()(); openAt("oc"); S.pop = "at|fwmore"; pops(); }],
    ["fw-gap", L("有一个读不了", "One can't be read", "読み取れないツール"), L("说清停在哪，不当成没有新内容", "Says where it stopped, never passes for nothing new", "どこで止まったかを示し、新着なしとは扱わない"), list({ gap: 1, seen: { cx: 1 } })],
    ["fw-stop", L("关掉以后", "After turning it off", "オフにした後"), L("写明停在几点，旧内容不当现状", "Shows when it stopped. Old content isn't passed off as current", "停止した時刻を表示。古い内容を現状として扱わない"), list({ on: 0 })],
    ["fw-home", L("项目首页", "Project home", "プロジェクトホーム"), L("只列有新内容的", "Lists only what's new", "新着があるものだけ"), () => { const i = TOPICS().findIndex(t => t.id === "hm"); TOPICS()[i].run(); base12({ home: 1 }); draw(); }],
    ["fw-brief", L("简报里", "In the brief", "ブリーフの中"), L("写成「Claude Code 说」，点角标回到原话", "Written as “Claude Code says”. The number opens the source", "「Claude Code によると」と書き、番号から元の発言へ"), () => { const i = TOPICS().findIndex(t => t.id === "b4-now"); TOPICS()[i].run(); base12({ brief: 1 }); draw(); }],
    ["fw-auto", L("在「自动」里", "In Schedule", "Schedule での表示"), L("和别的自动任务排在一起，能停", "Listed with everything that runs by itself. It can be stopped", "ほかの自動実行と並び、停止できる"), () => { const i = TOPICS().findIndex(t => t.id === "b4-auto"); TOPICS()[i].run(); base12({ auto: "open" }); F().b4ao = ""; F().b4n = false; draw(); }],
    ["fw-wait", L("Coding 在等", "Coding waits", "Coding が待機"), L("等的时候不用模型。点「模拟」看它接着做", "Waiting uses no model. Press Simulate to see it go on", "待機中はモデルを使わない。「模擬」で続きを確認"), coding12("wait")],
    ["fw-board", L("任务板上那一格", "On the task board", "タスクボード"), L("写明由谁做、新增几条；点开是那段会话", "Says who has it and how much is new. Opens that session", "担当と新着数を表示。開くとそのセッション"), coding12("wait", "board")],
    ["fw-woke", L("接着做了", "It goes on", "作業を再開"), L("外部的结果到了，它自己往下走", "The result arrives and it carries on", "結果が届くと自分で続ける"), coding12("fix", "board")],
    ["ho-at", L("@ 外部工具", "@ an outside tool", "外部ツールを @"), L("Codex 和 Claude Code 也在名单里。选好按发送", "Codex and Claude Code are on the list. Pick one and send", "Codex と Claude Code も一覧に。選んで送信"), () => { ho("at")(); setTimeout(() => type("@ " + JOB(), 1), 40); }],
    ["ho-ask", L("交之前问你", "Asks first", "任せる前の確認"), L("写清做什么、怎么算完、在哪、用谁的额度", "Task, what counts as done, where, and whose quota", "作業、完了条件、場所、誰の利用枠かを明示"), ho("ask")],
    ["ho-run", L("在办", "Running", "進行中"), L("任务板写明由 Codex 负责，点开看过程、能停", "The board names Codex. Open it to follow along or stop it", "ボードに担当 Codex と表示。開くと過程と停止"), ho("run")],
    ["ho-perm", L("它要批准", "It needs approval", "許可が必要"), L("在这段对话里答，只管这一次", "Answer here. It counts once", "この会話で回答。今回だけ有効"), ho("perm")],
    ["ho-back", L("交回，助理核对", "Back and checked", "完了と確認"), L("Codex 说做完了不算，核对过才告诉你", "Codex saying so isn't enough. You hear once it's checked", "Codex の申告だけでは終わらず、確認後に報告"), ho("back")],
    ["ho-queue", L("同一个文件夹", "Same folder", "同じフォルダー"), L("有人在改就排着，不同时写", "It queues while someone else is writing", "変更中は順番待ち。同時に書かない"), ho("queue")],
    ["ho-net", L("交不出去", "Can't hand over", "任せられないとき"), L("说原因，当场给办法", "Says why and offers a way on", "理由とその場での対処を示す"), ho("net")],
    ["tl", L("能用的工具", "Supported tools", "対応ツール"), L("分三档；测过的写版本", "Three groups, with the version that was tested", "3 段階。検証済みは版を表示"), () => { base12({}); at([[["home", "outs", "outtools"], "outtools"]]); }],
    ["tl-why", L("还看不了的", "Can't be read yet", "未対応のツール"), L("点开看原因，和现在能怎么办", "Open one for the reason and what you can do now", "開くと理由と今できること"), () => { base12({ tl: "Cursor" }); at([[["home", "outs", "outtools"], "outtools"]]); const b = $("#main .ct .sc"); if (b) b.scrollTop = b.scrollHeight; }]
  ] }));
}
