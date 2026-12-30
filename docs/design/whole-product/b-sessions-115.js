/* 115-6 · 外部会话的真实状态：接上、停下、续发、交接。接着 115-1 的「外部会话」「交接」「只读来源」细化。
   工具、回执和两边的状态全是样例，不启动、不停止任何真实会话。 */
(() => {
  const d = () => F().s6, active = () => !!d() && S.bat === d().bat;
  const isSes = id => /^ses:/.test(id || ""), here = () => (isSes(cur()) ? cur() : d().src), one6 = id => d().s[id];
  const HUE = { cc: "light-dark(#cd6547,#f08f72)", cx: "var(--ink)", gm: "light-dark(#526fe3,#9bafff)", cp: "var(--ink)", cu: "var(--soft)" };
  const MARK = {
    cc: `<g fill="currentColor">${Array.from({ length: 12 }, (_, i) => `<path transform="rotate(${i * 30 + 7} 12 12)" d="M10.7 12 10.6 ${.25 + (i % 3) * .88} 12.9 ${.37 + (i % 3) * .8} 13.3 12Z"/>`).join("")}<circle cx="12" cy="12" r="3"/></g>`,
    cx: '<g fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round"><path d="m7 10 3 2.6L7 15m5.5 0H17"/><path d="M5.5 19.7A5 5 0 0 1 2.2 12 6 6 0 0 1 8 5.8a6 6 0 0 1 10 1.6c4 .9 5.7 6.5 2 9.8-.8 1.8-2.6 2.5-4.6 2.5Z"/></g>',
    gm: '<path fill="currentColor" d="M12 .5C12 5.700 18.200 12 23.500 12 18 12 12 18 12 23.500 12 18 6 12 .5 12 6 12 12 6 12 .5Z"/>',
    cp: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 18.500a4.500 4.500 0 0 1-.6-8.960 6 6 0 0 1 11.500 1.200A3.900 3.900 0 0 1 17.500 18.500Z"/><path d="m9.500 13.500 2 2 3.500-3.800"/></g>',
    cu: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M12 2.500 20.500 7v10L12 21.500 3.500 17V7Z"/><path d="M3.500 7 12 12l8.500-5M12 12v9.500"/></g>'
  };
  const mark = (k, n = 18) => `<svg class="s6m" style="color:${HUE[k]};width:${n}px;height:${n}px" viewBox="0 0 24 24" aria-hidden="true">${MARK[k]}</svg>`;
  window.sesMark = mark; /* 115-12 也用这几个标记 */
  const coding = () => "Coding", asst = () => L("助理", "Assistant", "アシスタント");
  const TOOL = () => ({ cc: "Claude Code", cx: "Codex", gm: "Gemini CLI", cp: L("Copilot 云端", "Copilot cloud", "Copilot クラウド"), cu: "Cursor" });
  const k = id => id.split(":")[1], tool = id => TOOL()[k(id)];
  const DEST = () => [["dev", coding(), "code"], ["as", asst(), "spark"], ["cx", "Codex"], ["cu", "Cursor"]];
  const destName = v => DEST().find(x => x[0] === v)[1];
  const btn = (v, t, c = "s", x = "") => bt(t, "s6", v, c, x);
  const low = t => `<p class="low sm s6p">${t}</p>`;
  const line = (s, t, acts = "") => `<div class="s6l">${st(s)}<span>${t}</span>${acts ? `<span class="s6a">${acts}</span>` : ""}</div>`;
  const css = document.createElement("style");
  css.textContent = `
    .s6m{flex:none;display:block}
    .s6p{line-height:1.6;overflow-wrap:anywhere}
    .s6st{display:inline-flex;align-items:center;gap:7px;min-width:0;color:var(--soft);font-size:13px}.s6st .st{width:12px;height:12px}.s6st .st::before{width:11px;height:11px;border-width:1.500px}.s6st .st.you::before{width:7px;height:7px}
    .s6by{display:flex;align-items:center;gap:7px;color:var(--low);font-size:13px;flex-wrap:wrap;margin-bottom:22px}
    .s6t{display:grid;grid-template-columns:20px minmax(0,1fr);gap:4px 10px;align-items:center}.s6t>:nth-child(n+3){grid-column:2}
    .s6t .stpn{color:var(--low);font-size:13px;display:flex;align-items:center;gap:6px}.s6t .stpn svg.i{width:13px;height:13px}
    .s6w{border-radius:12px;transition:background-color .2s}.me.s6hit{background:var(--acs)}.s6t.s6hit{background:var(--acs);box-shadow:0 0 0 8px var(--acs)}
    .s6l{display:flex;align-items:center;gap:9px;min-height:32px;flex-wrap:wrap}.s6l>.st{flex:none}.s6l>span:nth-child(2){flex:1;min-width:0;overflow-wrap:anywhere}.s6a{display:flex;gap:8px;flex-wrap:wrap}
    .s6rc{align-self:flex-end;display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:flex-end;margin-top:-10px;font-size:12.500px;color:var(--low)}.s6rc .st{width:12px;height:12px}.s6rc .st.you::before{width:7px;height:7px}
    .s6cmd{display:block;white-space:pre-wrap;overflow-wrap:anywhere;font:13px/1.65 var(--mono);padding:10px 13px;border-radius:10px;background:var(--mist);margin:12px 0}
    .s6h{display:flex;flex-direction:column}.s6h .gh:first-child{margin-top:4px}
    .s6d{display:grid;grid-template-columns:1fr 1fr;gap:8px}.s6d .bt{height:34px;padding:0 11px;gap:8px;justify-content:flex-start}.s6d .bt svg{width:14px;height:14px}
    .s6h textarea{width:100%;resize:none;border:0;outline:none;font:inherit;line-height:1.6;min-height:58px;padding:8px 12px;border-radius:11px;background:var(--mist);color:var(--ink);field-sizing:content}.s6h textarea:focus-visible{box-shadow:0 0 0 1.500px var(--accent)}.s6h textarea::placeholder{color:var(--low)}
    .s6r{display:flex;align-items:flex-start;gap:4px}.s6r>button:first-child{flex:1;min-width:0;display:flex;align-items:flex-start;gap:9px;text-align:left;padding:7px 8px;margin-left:-8px;border-radius:9px;line-height:1.5}.s6r>button:first-child:hover{background:var(--mist)}
    .s6r .bx{width:17px;height:17px;margin-top:2px;border-radius:5px;flex:none;display:grid;place-items:center;box-shadow:inset 0 0 0 1.500px var(--edge);color:transparent}.s6r .bx svg.i{width:11px;height:11px;stroke-width:3}.s6r [aria-checked=true] .bx{background:var(--ink);box-shadow:none;color:var(--paper)}.s6r [aria-checked=false] .tx6{color:var(--low)}
    .s6r .go{flex:none;color:var(--low);font-size:12.500px;padding:7px 6px;border-radius:8px;line-height:1.7}.s6r .go:hover,.s6r .go[aria-pressed=true]{color:var(--accent)}
    .s6sk{height:12px;border-radius:6px;background:var(--hov);margin:12px 0}
    .s6f{display:flex;flex-wrap:wrap;gap:8px;margin-top:16px}.s6e{flex:none;padding:6px 18px 18px}.s6e .s6f{margin-top:10px}.s6e .s6f .bt{flex:1 1 auto}.fc:has(.s6e) .sc{padding-bottom:14px;mask-image:linear-gradient(#000 calc(100% - 14px),transparent)}.ms .fc .s6e{flex:none}.card .s6f{justify-content:flex-end}.card .s6f .q{margin-left:-10px}
    .s6c{border-radius:13px;background:var(--mist);padding:12px 16px}.s6c summary{cursor:default;display:flex;align-items:center;gap:8px;list-style:none;font-weight:560}.s6c summary::-webkit-details-marker{display:none}.s6c summary svg.i{width:14px;height:14px;color:var(--low);margin-left:auto}.s6c[open] summary svg.i{transform:rotate(90deg)}.s6c ul{margin:10px 0 2px;padding:0;list-style:none;display:grid;gap:6px;color:var(--soft)}
    #s6to{align-self:center;margin-right:4px}#s6to .s6m{width:13px!important;height:13px!important}
    .phone #s6to .s6n{display:none}
    /* 窄屏：头上放不下时，动作自己换到下一行，状态不截断；交接那块让出更多高度给要带的内容 */
    .phone .hd:has(.s6act){flex-wrap:wrap;height:auto;min-height:46px;padding-block:2px}.phone .hd:has(.s6act) .pgr{display:none}.s6act{margin-left:auto}.phone .hd:has(.s6act)>.el{flex:none;max-width:100%}
    .phone .side:has(.s6h){height:auto!important;max-height:calc(100% - 106px)}.phone .s6h .gh{margin-top:12px}
    .phone .s6d{grid-template-columns:repeat(4,1fr);gap:6px}.phone .s6d .bt{padding:0 2px;justify-content:center}.phone .s6d svg{display:none}
    @media(pointer:coarse){:is(.s6h,.s6l,.card,.hd) .bt[data-a=s6],.s6r button,#s6to{min-height:44px}}`;
  document.head.append(css);

  /* ---- 三条会话。能做什么由工具决定：cc 会报在不在跑；gm 不报；cp 在云端，只能看 ---- */
  const TITLE = () => ({
    "ses:cc": L("报名按钮在手机上折行", "Signup button wraps on phones", "申込ボタンがスマホで折り返す"),
    "ses:gm": L("报名成功后的三句提示", "Three lines after signing up", "申込完了後の案内文 3 案"),
    "ses:cp": L("报名页补英文说明", "English copy for the signup page", "申込ページに英語の説明を追加")
  });
  const say = (id, t) => `<div class="me s6w ${d().hit === id ? "s6hit" : ""}" data-t="${id}">${esc(t)}</div>`;
  const reply = (id, who, time, step, t) => `<div class="s6t s6w ${d().hit === id ? "s6hit" : ""}" data-t="${id}">${mark(who, 18)}<span><span class="b">${TOOL()[who]}</span> <span class="low sm num">${time}</span></span>${step ? `<span class="stpn">${I("check")}${step}</span>` : ""}<div>${t}</div></div>`;
  const TALK = {
    "ses:cc": () => say("t1", L("报名按钮在手机上折成两行了，看看怎么回事。", "The signup button wraps onto two lines on phones. Can you look?", "申込ボタンがスマホで 2 行になります。原因を見てください。")) +
      reply("t2", "cc", "14:06", L("看了 3 个文件", "Read 3 files", "3 ファイルを確認"), L("390 宽时，文字加图标超出 4 像素。可以收窄左右留白，也可以去掉图标。", "At 390 px the label plus icon runs 4 px over. Tighten the side padding, or drop the icon.", "幅 390 では文字とアイコンが 4 px はみ出します。左右の余白を詰めるか、アイコンを外す方法があります。")) +
      say("t3", L("图标留着，字号别动。", "Keep the icon and the text size.", "アイコンは残して、文字サイズも変えないで。")) +
      reply("t4", "cc", "14:14", L("改了 signup.css", "Edited signup.css", "signup.css を変更"), L("左右留白从 16 收到 12，390 宽已经是一行。320 宽还会折，要一起改吗？", "Side padding went from 16 to 12, so 390 px now fits on one line. It still wraps at 320 px. Shall I fix that too?", "左右の余白を 16 から 12 にし、幅 390 では 1 行になりました。幅 320 ではまだ折り返します。あわせて直しますか？")),
    "ses:gm": () => say("t1", L("报名成功后给三句提示，别太热情。", "Three lines for after signup. Not too cheery.", "申込完了後の案内を 3 案。控えめな調子で。")) +
      reply("t2", "gm", "11:40", "", L("1. 名额留好了，周六见。<br>2. 已报名。凭证在邮件里。<br>3. 报好了，当天从东门进。", "1. Your seat is saved. See you Saturday.<br>2. Signed up. Your ticket is in your email.<br>3. All set. Use the east gate on the day.", "1. お席を確保しました。土曜にお待ちしています。<br>2. 申込が完了しました。受付票はメールをご覧ください。<br>3. 当日は東門からお入りください。")),
    "ses:cp": () => say("t1", L("给报名页补上英文说明。", "Add English copy to the signup page.", "申込ページに英語の説明を追加して。")) +
      reply("t2", "cp", L("昨天 18:20", "Yesterday 18:20", "昨日 18:20"), L("开了 PR #45", "Opened PR #45", "PR #45 を作成"), L("补了 6 处英文，等人来看。", "Added 6 English strings. Ready for review.", "英語の文言を 6 か所追加しました。レビュー待ちです。"))
  };
  const unsure = s => ["lost", "none", "finding"].includes(s.sent.at(-1)?.s);
  const RUN = id => { const s = one6(id); if (unsure(s)) return s.sent.at(-1).s === "finding" ? ["run", L("正在对照原记录", "Checking the record", "記録と照合中")] : ["you", L("有一句没确认", "One message unconfirmed", "未確認の送信が 1 件")]; return {
    idle: s.fail ? ["you", L("没接上", "Not connected", "未接続")] : ["", L("停着", "Idle", "停止中") + " · 14:14"],
    linked: ["", L("接上了，等你说", "Connected, your turn", "接続済み。入力できます")],
    joining: ["run", L("正在接上…", "Connecting…", "接続中…")],
    run: ["run", L("在跑", "Running", "実行中") + " · " + L("2 分钟", "2 min", "2 分")],
    ask: ["you", L("等你点头", "Needs approval", "許可待ち")],
    stopping: ["run", L("正在停…", "Stopping…", "停止しています…")],
    stuck: ["you", L("没停下来", "Didn't stop", "停止できていません")],
    stopped: ["", L("停下了", "Stopped", "停止しました")],
    away: ["run", L("在你的终端里跑", "Running in your terminal", "あなたのターミナルで実行中")],
    unknown: ["", L("看不出在不在跑", "Can't tell if it's running", "実行中か確認できません")],
    cloud: ["ok", L("在云端做完了", "Finished in the cloud", "クラウドで完了")]
  }[s.run]; };
  const canStart = r => ["idle", "stopped", "unknown"].includes(r), alive = r => ["run", "ask", "stuck", "stopping"].includes(r);
  const quote = m => `<div class="me">${esc(m.t)}</div>` + `<div class="s6rc" role="status">${{
    sending: L("正在送…", "Sending…", "送信中…"),
    ok: L("已送到", "Delivered", "送信済み"),
    lost: st("you") + `<span>${L("不确定送到没有", "Not sure it arrived", "届いたか確認できません")}</span>` + btn("find", L("查一下", "Check", "確認する")),
    finding: L("正在对照原记录…", "Checking the original record…", "元の記録と照合中…"),
    found: L("原记录里有这一句，没有重发", "It's in the original record. Nothing was resent", "元の記録にありました。再送はしていません"),
    none: st("you") + `<span>${L("原记录里没有，没送到", "Not in the original record. It didn't arrive", "元の記録になく、届いていません")}</span>` + btn("again", L("再发一次", "Send again", "もう一度送る"))
  }[m.s]}</div>`;

  /* 会话末尾：要你做决定的用卡，只是说明的用一行字 */
  function tail(id) {
    const s = one6(id), n = tool(id), x = d();
    if (s.fail) return line("you", L(`没接上：这台电脑上找不到 ${n}。`, `Couldn't connect. ${n} isn't on this computer.`, `接続できません。このパソコンに ${n} が見つかりません。`), btn("resume", L("装好了，再试", "Installed, retry", "インストール済み、再試行")));
    if (s.confirm) return `<section class="card" tabindex="-1" data-card aria-live="polite"><div class="q">${L(`${n} 还开着吗？`, `Is ${n} still open?`, `${n} はまだ開いていますか？`)}</div>${low(L("它不会告诉别人自己在不在跑。两边同时往一段对话里说，内容可能会乱。", "It doesn't report whether it's running. Two places writing to one conversation can scramble it.", "実行中かどうかは外から分かりません。2 か所から同時に書き込むと、会話が乱れることがあります。"))}<div class="s6f">${btn("notyet", L("我先去看看", "Let me check", "先に確認する"), "")}${btn("closed", L("已经关了，恢复", "It's closed, resume", "閉じたので再開"), "p")}</div></section>`;
    if (s.run === "ask") return `<section class="card" tabindex="-1" data-card aria-live="polite"><div class="q">${L(`${n} 想运行一条命令`, `${n} wants to run a command`, `${n} がコマンドの実行を求めています`)}</div><code class="s6cmd">npx playwright test signup --project=mobile</code>${low(L("在 riverside/web 里运行。只答这一次，不会改它自己的权限设置。", "Runs in riverside/web. This answers once and leaves its own permission settings alone.", "riverside/web で実行します。今回だけの回答で、ツール側の権限設定は変わりません。"))}<div class="s6f">${btn("term", L("去终端里答", "Answer in terminal", "ターミナルで答える"), "q")}<span class="sp"></span>${btn("no", L("不允许", "Don't allow", "許可しない"), "")}${btn("yes", L("允许这一次", "Allow once", "今回だけ許可"), "p")}</div></section>`;
    if (s.run === "stuck" && !(x.h?.st === "stuck" && x.src === id && isUp("handto"))) return `<section class="card" tabindex="-1" data-card aria-live="polite"><div class="q">${L(`${n} 没停下来`, `${n} didn't stop`, `${n} が停止しません`)}</div>${low(L("等了 30 秒，它还在写 signup.css。强行结束的话，正在写的这个文件可能不完整。", "After 30 seconds it's still writing signup.css. Force quitting may leave that file incomplete.", "30 秒待ちましたが、まだ signup.css に書き込んでいます。強制終了すると、このファイルが不完全になる場合があります。"))}<div class="s6f">${btn("wait", L("再等等", "Keep waiting", "もう少し待つ"), "")}${btn("kill", L("强行结束", "Force quit", "強制終了"), "bad")}</div></section>`;
    if (["run", "stopping", "stuck"].includes(s.run)) return `<div class="s6t">${mark(k(id), 18)}<span class="low">${s.run === "stopping" ? L("正在收尾", "Wrapping up", "終了処理中") : L("正在改 signup.css", "Editing signup.css", "signup.css を編集中")}</span></div>`;
    if (s.run === "stopped") return low(s.denied ? L("没有运行那条命令。", "That command didn't run.", "コマンドは実行していません。") : L("改到一半的 signup.css 还在，没有撤销。", "The half-finished signup.css is still there. Nothing was undone.", "途中まで変更した signup.css はそのまま残っています。"));
    if (s.run === "away") return low(L("它开在你自己的终端里，停下或接着说都要回那边。这里会跟着更新。", "It's open in your own terminal, so stop it or reply there. This page keeps up.", "ご自身のターミナルで開いています。停止や返信はそちらで行ってください。ここにも反映されます。"));
    if (s.run === "cloud") return low(L("它在云端，不能从这里接着说。要改就去 GitHub，或者交给别人接着做。", "It runs in the cloud, so you can't reply from here. Continue on GitHub or hand it over.", "クラウド上のため、ここからは返信できません。GitHub で続けるか、引き継いでください。"));
    return "";
  }
  const gotLabel = () => L("已交给 ", "Handed to ", "引き継ぎ先：") + destName(d().h.dest);
  const handed = () => d().h && ["done", "par"].includes(d().h.st);
  REG.ses = {
    meta: id => active() ? { t: TITLE()[id], i: "term", list: "coding", sub: `<span class="s6st" role="status">${st(RUN(id)[0])}<span class="el">${RUN(id)[1]}</span></span>` } : { t: "", i: "term" },
    render(id) {
      if (!active()) return "";
      const s = one6(id), r = s.run, mineHand = handed() && d().src === id;
      const acts = (canStart(r) && !s.confirm && !s.fail ? btn("resume", L("恢复", "Resume", "再開")) : "") + (r === "run" || r === "ask" ? btn("stop", L("停止", "Stop", "停止")) : r === "stopping" ? btn("", L("停止", "Stop", "停止"), "s", "disabled") : "") +
        (r === "cloud" ? btn("web", L("去 GitHub", "GitHub", "GitHub へ"), "s hidn") : "") + (mineHand ? btn("got", gotLabel()) : btn("hand", L("交接", "Hand over", "引き継ぐ"), "s", `aria-pressed="${isUp("handto")}"`)) +
        `<button class="ib" id="s6more" data-a="pop" data-v="at|s6more" aria-label="${L("更多", "More", "その他")}" title="${L("更多", "More", "その他")}"><svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 12h.01M12 12h.01M18 12h.01" style="stroke-width:2.600"/></svg></button>`;
      return `${hd(id, `<span class="fx s6act" style="gap:7px">${acts}</span>`)}<div class="sc"><h1 class="pg">${TITLE()[id]}</h1><div class="s6by">${mark(k(id), 15)}<span>${tool(id)}</span><span>·</span><span>riverside/web</span><span>·</span><span>${id === "ses:cp" ? L("昨天", "Yesterday", "昨日") : L("今天", "Today", "今日")}</span></div><div class="th">${TALK[id]()}${s.sent.map(quote).join("")}${tail(id)}</div></div>`;
    }
  };
  POPS.s6more = () => {
    const id = here(), s = one6(id), local = id !== "ses:cp";
    return { at: "#s6more", right: 1, w: 236, h: rw({ i: "rows", n: s.follow ? L("不再跟进", "Stop following", "追跡をやめる") : L("在任务板跟进", "Follow on the task board", "タスクで追跡"), a: "s6", v: "follow" }) +
      (local && s.run !== "away" ? rw({ i: "term", n: L("在终端里打开", "Open in a terminal", "ターミナルで開く"), a: "s6", v: "term" }) : "") + (local ? rw({ i: "clipb", n: L("复制恢复命令", "Copy resume command", "再開コマンドをコピー"), a: "s6", v: "copy" }) : "") };
  };

  /* ---- 交接：右边那一列 ---- */
  /* 每条会话带的东西不同；每一条都记着出自哪句话 */
  const PACK = () => ({
    "ses:cc": { next: L("把 320 宽也改成一行，图标和字号不动。", "Fit it on one line at 320 px too. Keep the icon and text size.", "幅 320 でも 1 行に収めて。アイコンと文字サイズはそのままで。"), first: L("先看 320 宽时差多少，再改留白。", "Checking how far over it is at 320 px, then adjusting the padding.", "まず幅 320 でのはみ出し量を確認し、余白を調整します。"), both: L("两边都会改 signup.css，留意重复改动。", "Both may edit signup.css. Watch for overlap.", "どちらも signup.css を編集します。変更の重複にご注意ください。"),
      items: [["t1", L("报名按钮在手机上折成两行", "The signup button wraps on phones", "申込ボタンがスマホで 2 行になる")], ["t3", L("图标留着，字号不动", "Keep the icon and the text size", "アイコンと文字サイズは変えない")], ["t4", L("留白已收到 12，390 宽一行", "Padding is 12 now, one line at 390 px", "余白は 12 に変更済み。幅 390 で 1 行")], ["t4", L("320 宽还会折", "Still wraps at 320 px", "幅 320 ではまだ折り返す")]] },
    "ses:gm": { next: L("挑一句放进报名成功页。", "Pick one and put it on the signup success page.", "1 案を選んで、申込完了ページに入れて。"), first: L("先看成功页放得下多长，再挑。", "Checking how much room the success page has, then picking one.", "完了ページに収まる長さを確認してから選びます。"), both: "",
      items: [["t1", L("要三句提示，别太热情", "Three lines, not too cheery", "控えめな案内文を 3 案")], ["t2", L("三句草稿已经写好", "Three drafts are ready", "下書き 3 案は作成済み")]] },
    "ses:cp": { next: L("看一遍 PR #45，英文改得自然些。", "Review PR #45 and make the English read naturally.", "PR #45 を確認し、英語を自然な表現に直して。"), first: L("先读 PR #45 的 6 处改动。", "Reading the 6 changes in PR #45 first.", "まず PR #45 の 6 か所の変更を読みます。"), both: "",
      items: [["t1", L("给报名页补英文说明", "Add English copy to the signup page", "申込ページに英語の説明を追加")], ["t2", L("PR #45 补了 6 处，还没人看", "PR #45 adds 6 strings, not reviewed", "PR #45 で 6 か所追加、未レビュー")]] }
  })[d().src];
  const CARRY = () => PACK().items, NEXT = () => PACK().next;
  const whole = () => L("整段原对话，只读", "The full conversation, read-only", "元の会話全体（読み取り専用）");
  const item = (i, t, from) => { const h = d().h, on = !h.omit.has(i); return `<div class="s6r"><button role="checkbox" aria-checked="${on}" data-a="s6" data-v="omit:${i}"><span class="bx">${I("check")}</span><span class="tx6">${t}</span></button>${from ? `<button class="go" data-a="s6" data-v="hit:${from}" aria-pressed="${d().hit === from}" aria-label="${L("看原话", "See source", "元の発言を見る")}：${esc(t)}">${L("原话", "Source", "元の発言")}</button>` : ""}</div>`; };
  const plain = h => h.plain || ["own", "nomodel"].includes(h.st), brought = () => { const h = d().h; return [...(plain(h) ? [] : CARRY().map(([, t]) => t).filter((_, i) => !h.omit.has(i))), ...(h.omit.has(4) ? [] : [whole()])]; };
  const steps = rows => `<div role="status">${rows.map(([s, t]) => line(s, t)).join("")}</div>`;
  function finish() { /* 最后一排：交出去之前要你定的，或者交出去以后两边各自怎样 */
    const x = d(), h = x.h, id = x.src, n = tool(id), to = destName(h.dest), r = one6(id).run, off = h.st === "prep" || (h.st !== "ready" && !h.say.trim()) ? "disabled" : "";
    const stopped = L(`${n} 停下了`, `${n} stopped`, `${n} は停止しました`), took = L(`${to} 接上了`, `${to} picked it up`, `${to} が引き継ぎました`), wait = L(`还没交给 ${to}`, `Not handed to ${to} yet`, `${to} にはまだ引き継いでいません`);
    if (h.st === "stopping") return steps([["run", L(`正在停 ${n}`, `Stopping ${n}`, `${n} を停止しています`)], ["", L(`停稳了再交给 ${to}`, `Then hand over to ${to}`, `停止を確認してから ${to} に引き継ぎます`)]]);
    if (h.st === "stuck") return steps([["you", L(`${n} 没停下来`, `${n} didn't stop`, `${n} が停止しません`)], ["", wait]]) + low(L("等了 30 秒，它还在写 signup.css。强行结束的话，这个文件可能不完整。", "After 30 seconds it's still writing signup.css. Force quitting may leave that file incomplete.", "30 秒待ちましたが、まだ signup.css に書き込んでいます。強制終了すると、このファイルが不完全になる場合があります。")) + `<div class="s6f">${btn("kill", L("强行结束", "Force quit", "強制終了"), "bad")}${btn("par", L("并行交接", "Hand over in parallel", "並行して引き継ぐ"), "")}${btn("seq", L("再停一次", "Try stopping again", "もう一度停止"), "p")}</div>`;
    if (h.st === "joining") return steps([r === "run" ? ["run", L(`${n} 还在跑`, `${n} is still running`, `${n} は実行中です`)] : ["ok", stopped], ["run", L(`正在等 ${to} 接手`, `Waiting for ${to}`, `${to} の応答を待っています`)]]);
    if (h.st === "failed") return steps([["ok", stopped], ["you", L(`${to} 没接上，材料都还在`, `${to} didn't pick it up. Everything is kept`, `${to} が応答しません。内容は残っています`)]]) + `<div class="s6f">${btn("undo", L(`让 ${n} 接着做`, `Resume ${n}`, `${n} で続ける`), "")}${btn("retry", L("再交一次", "Try again", "もう一度引き継ぐ"), "p")}</div>`;
    if (h.st === "done") return steps([["ok", r === "stopped" ? stopped : L(`${n} 本来就停着`, `${n} was already idle`, `${n} は停止中でした`)], ["ok", took]]) + `<div class="s6f">${btn("got", L(`打开 ${to} 的会话`, `Open in ${to}`, `${to} の会話を開く`), "p")}</div>`;
    if (h.st === "par") return steps([["run", L(`${n} 还在跑`, `${n} is still running`, `${n} は実行中です`)], ["ok", took]]) + (PACK().both ? low(PACK().both) : "") + `<div class="s6f">${btn("got", L(`打开 ${to} 的会话`, `Open in ${to}`, `${to} の会話を開く`), "p")}</div>`;
    if (h.dest === "cu") return low(h.pasted ? L("复制好了。在 Cursor 里粘贴、发出去，才算接手。", "Copied. It counts once you paste and send it in Cursor.", "コピーしました。Cursor に貼り付けて送信すると引き継ぎ完了です。") : L("Cursor 不能自动接收，要你去粘贴一次。", "Cursor can't receive this directly. You'll paste it once.", "Cursor は自動で受け取れません。一度貼り付けてください。")) + `<div class="s6f">${btn("paste", h.pasted ? L("再复制一次", "Copy again", "もう一度コピー") : L("复制并打开 Cursor", "Copy and open Cursor", "コピーして Cursor を開く"), "p", off)}</div>`;
    if (alive(r)) return `<div class="s6f">${btn("par", L("并行交接", "Hand over in parallel", "並行して引き継ぐ"), "", off)}${btn("seq", L("停止并交接", "Stop and hand over", "停止して引き継ぐ"), "p", off)}</div>`;
    if (r === "away") return low(L("它在你自己的终端里，这里停不了。想先停再交，就回终端停下，这里会跟着变。", "It's in your own terminal, so it can't be stopped here. To stop first, do it there and this updates.", "ご自身のターミナルで実行中のため、ここでは停止できません。先に止める場合は、そちらで停止するとここにも反映されます。")) + `<div class="s6f">${btn("simstop", L("模拟：终端里停下了", "Demo: stopped in terminal", "デモ：ターミナルで停止"), "q")}${btn("par", L("并行交接", "Hand over in parallel", "並行して引き継ぐ"), "p", off)}</div>`;
    if (r === "unknown") return low(L("看不出它还在不在跑，你来说。", "It's unclear whether it's still running. You decide.", "実行中か確認できません。状態を選んでください。")) + `<div class="s6f">${btn("par", L("可能还在跑，并行交接", "May be running, go parallel", "実行中かも。並行で引き継ぐ"), "", off)}${btn("go", L("已经停了，交接", "It's stopped, hand over", "停止済み。引き継ぐ"), "p", off)}</div>`;
    return `<div class="s6f">${btn("go", L("交接", "Hand over", "引き継ぐ"), "p", off)}</div>`;
  }
  REG.handto = {
    meta: () => ({ t: L("交接", "Hand over", "引き継ぎ"), place: "side" }),
    render(id) {
      if (!active() || !d().h) return hd(id);
      const x = d(), h = x.h, busy = ["stopping", "stuck", "joining", "failed", "done", "par"].includes(h.st), n = brought().length;
      if (busy) return `${hd(id)}<div class="sc"><div class="s6h"><p class="b">${esc(h.say)}</p>${low(tool(x.src) + " → " + destName(h.dest) + " · " + L(`带 ${n} 项`, `${n} items`, `${n} 件`))}</div></div><div class="s6e">${finish()}</div>`;
      const list = h.st === "prep" ? `<div role="status" class="low sm s6p">${L("正在从原对话里挑…", "Picking from the conversation…", "会話から選んでいます…")}</div><div aria-hidden="true"><div class="s6sk" style="width:86%"></div><div class="s6sk" style="width:64%"></div><div class="s6sk" style="width:75%"></div></div><div>${btn("skip", L("不等了，我自己写", "Skip, I'll write it", "待たずに自分で書く"), "s q", 'style="margin-left:-10px"')}</div>`
        : h.st === "nomodel" ? line("you", L("没整理出来，模型没连上。写一句就能交。", "Couldn't prepare it: the model is offline. One line from you is enough.", "モデルに接続できず、整理できませんでした。一言書けば引き継げます。"), btn("prep", L("再整理", "Try again", "もう一度"))) + item(4, whole())
        : h.st === "own" ? item(4, whole()) : CARRY().map(([f, t], i) => item(i, t, f)).join("") + item(4, whole());
      return `${hd(id)}<div class="sc"><div class="s6h">${gh(L("交给", "To", "引き継ぎ先"))}<div class="s6d">${DEST().map(([v, t, i]) => btn("dest:" + v, (i ? I(i) : mark(v, 14)) + t, "s", `aria-pressed="${h.dest === v}"`)).join("")}</div>
        ${gh(L("接着做什么", "What to do next", "次にすること"))}<textarea id="s6say" rows="2" aria-label="${L("接着做什么", "What to do next", "次にすること")}" placeholder="${L("写一句就行", "One line is enough", "一言で十分です")}">${esc(h.say)}</textarea>
        ${gh(L("带过去", "Bring along", "持っていくもの"))}${list}
        <p class="low sm s6p" style="margin-top:10px">${L("登录和权限不带过去。", "Sign-ins and permissions stay behind.", "ログイン情報と権限は引き継ぎません。")}</p></div></div><div class="s6e">${finish()}</div>`;
    }
  };
  document.addEventListener("input", e => { if (e.target.id !== "s6say" || !active()) return; const h = d().h; h.say = e.target.value; if (h.st !== "prep") $$(".fc[data-id=handto] .s6f .bt:not([data-v=simstop])").forEach(b => { b.disabled = h.st !== "ready" && !h.say.trim(); }); });

  /* 接手的那一边：第一块写清从哪来、带了什么 */
  REG.took = {
    meta: () => ({ t: TITLE()[d()?.src] || "", i: d()?.h?.dest === "as" ? "chat" : d()?.h?.dest === "cx" ? "term" : "code", list: "coding", sub: `<span class="s6st">${st("run")}<span class="el">${L("在办", "Running", "進行中")}</span></span>` }),
    render(id) {
      if (!active() || !d().h) return "";
      const x = d(), h = x.h, w = h.dest === "as" ? 0 : 3, name = h.dest === "cx" ? "Codex" : ROLES()[w][0];
      return `${hd(id)}<div class="sc"><div class="th"><details class="s6c" open><summary>${mark(k(x.src), 16)}${L(`从 ${tool(x.src)} 接过来`, `Picked up from ${tool(x.src)}`, `${tool(x.src)} から引き継ぎ`)}${I("chev")}</summary><ul>${brought().map(t => `<li>${t}</li>`).join("")}</ul><div style="margin-top:8px">${btn("origin", L("看原对话", "Open the original", "元の会話を開く"), "s q", 'style="margin-left:-10px"')}</div></details><div class="me">${esc(h.say)}</div>
        <div class="${h.dest === "cx" ? "s6t" : "an"}">${h.dest === "cx" ? mark("cx", 18) : who(w)}<span class="b">${name}</span><div class="ans">${PACK().first}</div></div></div></div>`;
    }
  };

  /* 目录和翻页里的「外部工具里的」换成这三条 */
  const listBefore = LIST.coding;
  LIST.coding = id => {
    const l = listBefore(id); if (!active()) return l;
    const rows = ["ses:cc", "ses:gm", "ses:cp"].map(v => ({ v, n: TITLE()[v], s: { run: "run", ask: "you", away: "run", stuck: "you", stopping: "run" }[one6(v).run] || "", x: tool(v), t: { "ses:cc": "14:14", "ses:gm": "11:40", "ses:cp": L("昨天", "Yesterday", "昨日") }[v] }));
    return { ...l, g: [...l.g.slice(0, 1), ...(handed() ? [[L("接过来的", "Picked up", "引き継いだ会話"), [{ v: "took", n: TITLE()[d().src], s: "run", x: destName(d().h.dest), t: L("刚刚", "now", "たった今") }]]] : []), [L("外部工具里的", "In outside tools", "外部ツール"), rows]] };
  };

  /* ---- 输入框：默认给助理；接上以后给外部工具，随时能切回 ---- */
  POPS.s6to = () => { const id = here(), s = one6(id); return { at: "#s6to", right: 1, w: 220, h: gh(L("这句发给", "Send this to", "送信先")) + rw({ n: `<span class="fx" style="gap:9px">${mark(k(id), 16)}${tool(id)}</span>`, a: "s6", v: "to:tool", cur: s.to }) + rw({ n: `<span class="fx" style="gap:9px">${I("spark")}${asst()}</span>`, a: "s6", v: "to:", cur: !s.to }) }; };
  const footBefore = foot, sendBefore = send;
  foot = function () {
    footBefore();
    if (active() && cur() === "took") { const t = $("#stt"); t.dataset.s = "run"; t.innerHTML = I("clock"); t.dataset.cap = L("在办 1 件", "1 running", "進行中 1 件"); t.setAttribute("aria-label", t.dataset.cap); Object.assign(t.dataset, { a: "s6", v: "look" }); return; }
    if (!active() || !isSes(cur())) return;
    const id = cur(), s = one6(id), stt = $("#stt"), wait = s.run === "ask" || s.run === "stuck" || s.confirm || s.fail || RUN(id)[0] === "you", live = ["run", "stopping", "away"].includes(s.run);
    stt.dataset.s = wait ? "wait" : live ? "run" : ""; stt.innerHTML = I(wait ? "clip" : "clock"); stt.dataset.cap = RUN(id)[1]; stt.setAttribute("aria-label", RUN(id)[1]); Object.assign(stt.dataset, { a: "s6", v: "look" });
    if (!s.link || S.rec) return;
    $("#tl").insertAdjacentHTML("afterbegin", `<button class="pl" id="s6to" data-a="pop" data-v="at|s6to" aria-haspopup="menu" aria-label="${L("这句发给", "Send this to", "送信先")} ${s.to ? tool(id) : asst()}">${s.to ? mark(k(id), 13) : I("spark")}<span class="s6n">${s.to ? tool(id) : asst()}</span>${I("down")}</button>`);
    if (s.to) { const ta = $("#say"); $("#tl [data-v=att]")?.remove(); ta.placeholder = L("续发给 ", "Reply to ", "返信先：") + tool(id); ta.setAttribute("aria-label", ta.placeholder); }
    grow();
  };
  const sttHome = () => { const s = $("#stt"); if (s.dataset.a === "s6") { s.dataset.a = "card"; delete s.dataset.v; } };
  const drawBefore = draw; draw = function () { sttHome(); drawBefore(); };
  const focus = q => { const e = $(q); e?.focus({ preventScroll: true }); e?.scrollIntoView?.({ block: "nearest" }); };
  const bottom = () => { const b = $("#main .ct .sc"); if (b) b.scrollTop = b.scrollHeight; };
  const later = (ms, f) => { const x = d(); setTimeout(() => { if (d() === x && active()) f(); }, ms); };
  function deliver(id, m) { const s = one6(id); m.s = "sending"; draw(); bottom(); later(700, () => { m.s = d().loseNext ? "lost" : "ok"; d().loseNext = 0; if (m.s === "ok") s.run = "run"; draw(); bottom(); }); }
  send = function (text) {
    const id = cur(); if (!active() || !isSes(id) || !one6(id).to) return sendBefore(text);
    const t = (text ?? $("#say").value).trim(); if (!t) return; const m = { t }; one6(id).sent.push(m); $("#say").value = ""; deliver(id, m); $("#say").focus();
  };

  const link = id => { const s = one6(id); Object.assign(s, { confirm: 0, fail: 0, run: "joining" }); draw(); later(700, () => { Object.assign(s, { run: "linked", link: 1, to: 1 }); draw(); focus("#say"); }); };
  const halt = (id, then) => { const s = one6(id); s.run = "stopping"; draw(); later(1100, () => { s.run = d().hang ? "stuck" : "stopped"; d().hang = 0; if (s.run === "stopped") s.to = 0, s.link = 0; then ? then(s.run) : (draw(), bottom(), focus(s.run === "stuck" ? "[data-card]" : "[data-v=resume]")); }); };
  const join = par => { const h = d().h; h.st = "joining"; draw(); later(900, () => { h.st = d().noJoin ? "failed" : par ? "par" : "done"; d().noJoin = 0; draw(); focus(".fc[data-id=handto] .s6f .p"); }); };
  const prepare = () => { const h = d().h; h.st = "prep"; draw(); later(1500, () => { if (h.st !== "prep") return; h.st = "ready"; if (!h.say.trim()) h.say = NEXT(); const f = document.activeElement?.id === "s6say"; draw(); if (f) focus("#s6say"); }); };
  const ready = o => ({ dest: "dev", omit: new Set(), say: NEXT(), st: "ready", ...o });
  A.s6 = v => {
    if (!active()) return; const x = d(), id = here(), s = one6(id), [c, arg = ""] = v.split(/:(.*)/), h = x.h; S.pop = null;
    if (["seq", "par", "go"].includes(c) && plain(h)) h.plain = 1;
    switch (c) {
      case "resume": if (s.run === "unknown" && !s.confirm) { s.confirm = 1; draw(); bottom(); return focus("[data-card]"); } return link(id);
      case "notyet": s.confirm = 0; draw(); return focus("[data-v=resume]");
      case "closed": return link(id);
      case "stop": return halt(id);
      case "wait": return halt(id);
      case "kill": Object.assign(s, { run: "stopped", to: 0, link: 0 }); if (h?.st === "stuck" && x.src === id) return join(); draw(); return focus("[data-v=resume]");
      case "yes": s.run = "run"; draw(); return focus("[data-v=stop]");
      case "no": Object.assign(s, { run: "stopped", denied: 1, to: 0, link: 0 }); draw(); return focus("[data-v=resume]");
      case "find": { const m = s.sent.at(-1); m.s = "finding"; draw(); return later(900, () => { m.s = x.arrived === false ? "none" : "found"; if (m.s === "found") s.run = "run"; draw(); bottom(); focus(m.s === "none" ? "[data-v=again]" : "[data-v=stop]"); }); }
      case "again": return deliver(id, s.sent.at(-1));
      case "to": s.to = arg ? 1 : 0; draw(); return focus("#say");
      case "look": pops(); bottom(); if (cur() === "took") return; return focus($("[data-card]") ? "[data-card]" : "#main .hd [data-a=s6]");
      case "follow": s.follow = !s.follow; draw(); return toast(s.follow ? L("放到任务板了，只跟进展", "On the task board, updates only", "タスクに追加しました。進捗のみ追跡します") : L("不再跟进", "No longer following", "追跡をやめました"));
      case "copy": pops(); return toast(L("恢复命令复制好了", "Resume command copied", "再開コマンドをコピーしました"));
      case "web": return toast(L("样例：去 GitHub 看 PR #45", "Demo: opens PR #45 on GitHub", "デモ：GitHub の PR #45 を開きます"));
      case "term": return beside("term");
      case "hand": if (isUp("handto")) { drop("handto"); draw(); return focus("[data-v=hand]"); } x.src = id; x.h = ready({ st: "prep", say: "" }); lift("handto"); prepare(); return focus("#s6say");
      case "prep": x.offline = 0; prepare(); return focus("#s6say");
      case "skip": h.st = "own"; draw(); return focus("#s6say");
      case "dest": h.dest = arg; h.pasted = 0; draw(); return focus(`[data-v="${v}"]`);
      case "omit": h.omit.has(+arg) ? h.omit.delete(+arg) : h.omit.add(+arg); draw(); return focus(`[data-v="${v}"]`);
      case "hit": x.hit = x.hit === arg ? "" : arg; if (cur() !== x.src) open(x.src); draw(); $(`#main [data-t="${x.hit}"]`)?.scrollIntoView({ block: "center" }); return focus(`[data-v="${v}"]`);
      case "seq": h.st = "stopping"; return halt(x.src, r => { if (r === "stuck") { h.st = "stuck"; draw(); focus(".fc[data-id=handto] .s6f .p"); } else join(); });
      case "par": if (x.s[x.src].run === "stuck") x.s[x.src].run = "run"; return join(1);
      case "go": if (x.s[x.src].run === "unknown") x.s[x.src].run = "stopped"; return join();
      case "retry": return join();
      case "undo": x.h = null; drop("handto"); x.s[x.src].run = "idle"; return link(x.src);
      case "simstop": x.s[x.src].run = "idle"; draw(); return focus(".fc[data-id=handto] .s6f .p");
      case "paste": h.pasted = 1; draw(); return focus("[data-v=paste]");
      case "got": return open("took");
      case "origin": return open(x.src);
    }
  };

  /* ---- 场景 ---- */
  const sess = o => ({ run: "idle", sent: [], ...o });
  function scene(o = {}, id = "ses:cc", hand = null, page = id) {
    const { x = {}, ...s } = o;
    F().s6 = { bat: S.bat, src: id, hit: "", s: { "ses:cc": sess(), "ses:gm": sess({ run: "unknown" }), "ses:cp": sess({ run: "cloud" }) }, h: null, ...x };
    if (hand) d().h = ready(hand);
    Object.assign(F().s6.s[id], s);
    at([[["home", ...(page !== id ? [id] : []), page], page]], { m: "m:signup", side: hand && page === id ? "handto" : null }); bottom();
  }
  const LINK = { link: 1, to: 1 }, msg = () => L("320 宽也改成一行。", "Fit it on one line at 320 px too.", "幅 320 でも 1 行に収めて。"), sent = s => [{ t: msg(), s }], live = (run = "run") => ({ run, ...LINK, sent: sent("ok") });
  batch("115-6", () => ({ n: L("外部会话 · 样例", "Outside sessions · demo", "外部セッション · デモ"), s: [
    ["ses-idle", L("停着", "Idle", "停止中"), L("点恢复，输入框才改成发给它", "Resume points the input at it", "再開すると入力先が切り替わります"), () => scene()],
    ["ses-linked", L("接上了", "Connected", "接続済み"), L("右边能切回助理", "Switch back to the Assistant any time", "いつでもアシスタントに戻せます"), () => scene({ run: "linked", ...LINK })],
    ["ses-run", L("在跑", "Running", "実行中"), L("能停，也能接着说", "Stop it or keep talking", "停止も追加の指示もできます"), () => scene(live())],
    ["ses-ask", L("等你批准", "Needs approval", "許可待ち"), L("原工具的询问搬到这里答", "Answer the tool's own question here", "ツールの確認にここで答えます"), () => scene(live("ask"))],
    ["ses-lost", L("没有回执", "No receipt", "応答なし"), L("先对原记录，不重发", "Check the record before resending", "再送せずに記録を確認"), () => scene({ run: "linked", ...LINK, sent: sent("lost") })],
    ["ses-unsent", L("没送到", "Not delivered", "未達"), L("查过确实没有，才给再发", "Resend only once it's confirmed missing", "未達を確認してから再送"), () => scene({ run: "linked", ...LINK, sent: sent("lost"), x: { arrived: false } })],
    ["ses-stuck", L("停不下来", "Won't stop", "停止しない"), L("说清还在写什么", "Says what it's still writing", "書き込み中の内容を表示"), () => scene(live("stuck"))],
    ["ses-away", L("在你终端里", "In your terminal", "自分のターミナル"), L("这里停不了，就不放停止", "Can't be stopped here, so no Stop", "ここでは停止できません"), () => scene({ run: "away" })],
    ["ses-unknown", L("看不出在不在跑", "Unclear state", "状態不明"), L("恢复前问你一次", "Asks once before resuming", "再開前に一度確認"), () => scene({ run: "unknown", confirm: 1 }, "ses:gm")],
    ["ses-view", L("只能看", "View only", "閲覧のみ"), L("云端的，能交接不能续发", "Cloud run: hand over, no replies", "クラウド実行。引き継ぎのみ"), () => scene({}, "ses:cp")],
    ["ses-fail", L("恢复不了", "Can't resume", "再開できない"), L("说原因，装好再试", "Says why and lets you retry", "理由を示し、再試行できます"), () => scene({ fail: 1 })],
    ["hand-prep", L("交接 · 整理中", "Handover · preparing", "引き継ぎ · 整理中"), L("可以不等，自己写一句", "Skip the wait and write a line", "待たずに自分で書けます"), () => scene(live(), "ses:cc", { st: "prep", say: "" })],
    ["hand-pick", L("停还是并行", "Stop or parallel", "停止か並行か"), L("两个按钮各写清后果，不预选", "Two explicit buttons, nothing preselected", "二つのボタンから選択。既定なし"), () => scene(live(), "ses:cc", {})],
    ["hand-nomodel", L("没整理出来", "Couldn't prepare", "整理できない"), L("写一句就能交", "One line is enough", "一言で引き継げます"), () => scene({}, "ses:cc", { st: "nomodel", say: "" })],
    ["hand-stop", L("正在停", "Stopping", "停止中"), L("停稳了才交", "Hands over only once stopped", "停止を確認してから"), () => scene({ ...live("stopping") }, "ses:cc", { st: "stopping" })],
    ["hand-stuck", L("没停下，没交", "Didn't stop", "停止できず"), L("再停一次，或改成并行", "Retry, or go parallel", "再試行か並行か"), () => scene(live("stuck"), "ses:cc", { st: "stuck" })],
    ["hand-failed", L("停了，没接上", "No pickup", "応答なし"), L("两边状态分开写", "Each side shown separately", "双方の状態を個別に表示"), () => scene({ run: "stopped" }, "ses:cc", { st: "failed" })],
    ["hand-par", L("并行", "In parallel", "並行"), L("提醒会改同一个文件", "Warns about the shared file", "同じファイルの編集に注意"), () => scene(live(), "ses:cc", { st: "par" })],
    ["hand-away", L("停不了时交接", "Can't stop, hand over", "停止できない場合"), L("只给并行，停了会跟着变", "Parallel only until it stops", "停止するまで並行のみ"), () => scene({ run: "away" }, "ses:cc", {})],
    ["hand-paste", L("要自己粘贴", "Paste it yourself", "手動で貼り付け"), L("不记成已经接手", "Never counted as picked up", "引き継ぎ済みにはしません"), () => scene({}, "ses:cc", { dest: "cu" })],
    ["hand-took", L("接手那一边", "The receiving side", "引き継ぎ先"), L("写清从哪来、带了什么", "Shows the source and what came along", "引き継ぎ元と内容を表示"), () => scene({ run: "stopped" }, "ses:cc", { st: "done" }, "took")]
  ] }));
})();
