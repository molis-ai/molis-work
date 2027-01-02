/* 115-8 交给你之前，先审一遍。AI 做完一件活，另一个 AI 只看不改地审一遍；找到的先由做的人自己改，改完再核对一次。到你眼前只多一个词，还剩的才亮起来。
   接着 115-7 的一行结果画，样式也用那里的。红点只给跑出来的，读代码看出来的是空心圈。全部是模拟数据。 */
(() => {
  document.head.insertAdjacentHTML("beforeend", `<style id="rv115">
/* 读出来的是另一个 AI 的看法，不和「未通过」用同一个红点 */
.dnb .it.read::before{background:none;box-shadow:inset 0 0 0 1.5px var(--low)}
.rve{grid-column:1/-1;margin:2px 0 16px;animation:dnup .22s var(--ease);font-size:13.5px;line-height:1.75;max-width:60ch}.rve p{margin:0 0 8px}.rve p.low{font-size:13px}.rve .df{border-radius:10px;margin:10px 0}.rve pre{margin:10px 0;font:12.5px/1.8 var(--mono);color:var(--soft);white-space:pre-wrap;overflow-wrap:anywhere;padding:2px 0 2px 16px;border-left:1px solid var(--line)}
.dnb .rve{margin:-6px 0 0 20px}
.rvl{display:flex;gap:4px 18px;flex-wrap:wrap;margin-top:4px}.rvl button,.rvf button.t{font-size:13px;color:var(--low);min-height:28px;text-decoration:underline;text-decoration-color:var(--line);text-underline-offset:4px}.rvl button:hover,.rvf button.t:hover{color:var(--ink)}
/* 展开以后的末尾：看了什么、没验证什么，再是两个开关 */
.rvn{font-size:13px;line-height:1.75;color:var(--low);margin:12px 0 0;max-width:60ch}.rvf{display:flex;align-items:center;gap:6px 22px;flex-wrap:wrap;margin-top:8px;font-size:13px;color:var(--low)}.rvf label{display:flex;align-items:center;gap:10px;min-height:28px}
/* 仔细查：一行一个角度，勾几个就是几个子任务 */
.rvd{margin-top:14px;animation:dnup .24s var(--ease)}.rvg{display:grid;grid-template-columns:18px max-content minmax(0,1fr) auto;font-size:13.5px;line-height:22px}.rvg>*{grid-column:1/-1;display:grid;grid-template-columns:subgrid;gap:0 14px;align-items:baseline;text-align:left;padding:5px 0}.rvg small{font-size:13px;color:var(--low)}.rvg .v{font-size:13px;color:var(--low);font-variant-numeric:tabular-nums}.rvg .c{width:16px;height:16px;border-radius:5px;box-shadow:inset 0 0 0 1.5px var(--line);align-self:center;display:grid;place-items:center;color:transparent}.rvg .c svg.i{width:11px;height:11px}.rvg [aria-checked=true] .c{background:var(--ink);box-shadow:none;color:var(--paper,#fff)}.rvg>button:hover .c{box-shadow:inset 0 0 0 1.5px var(--low)}.rvg>button[aria-checked=true]:hover .c{box-shadow:none}.rvg .st{align-self:center;margin:0}.rvg .wait{opacity:.5}
.rvb{display:flex;align-items:center;gap:8px 14px;flex-wrap:wrap;margin-top:14px;font-size:13px;color:var(--low)}
.phone .dnb .rve{margin-left:0}.phone .rvg{grid-template-columns:18px minmax(0,1fr) auto}.phone .rvg>*{min-height:44px;align-content:center}.phone .rvg small{grid-column:2/-1;grid-row:2}.phone .rvg .v{grid-column:3;grid-row:1}.phone :is(.rvl,.rvf) button.t,.phone .rvl button,.phone .rvf label{min-height:44px}
.still :is(.rve,.rvd){animation:none!important}@media(prefers-reduced-motion:reduce){.rve,.rvd{animation:none!important}}
</style>`);

  const ID = "code:rv", AI = "code:rva", D = () => F().rv, on = () => !!F().rv;
  const later = (f, ms) => { const d = D(); setTimeout(() => { if (D() === d && (showing(ID) || showing(AI))) f(d); }, still() ? 0 : ms); };
  const focus = q => requestAnimationFrame(() => $(q)?.focus({ preventScroll: true }));
  const TEST = "pnpm test waitlist";

  /* ---- 内容 ---- */
  const ASKED = () => L("有人退订，就让排队的第一个人自动补上，再发短信告诉他。", "When someone cancels, give the seat to the first person waiting and text them.", "キャンセルが出たら、待っている先頭の人を自動で繰り上げて、SMS で知らせて。");
  const FILES = () => [
    { k: "wait", n: "src/waitlist.ts", v: "+38 −4", d: [["o", "  async function fillSeat(session) {"], ["a", "+   await lock(session.id, async () => {"], ["a", "+     const next = await firstWaiting(session.id);"], ["a", "+     if (next) await giveSeat(next);"], ["a", "+   });"]] },
    { k: "sign", n: "src/signup.ts", v: "+9 −2", d: [["o", "  async function cancel(id) {"], ["a", "+   await fillSeat(await sessionOf(id));"]] },
    { k: "test", n: "tests/waitlist.test.ts", v: "+22", d: [["a", L('+ test("两个人同时退订，只补两个人", async () => {', '+ test("two cancel at once, two are moved up", async () => {', '+ test("同時に 2 人キャンセルなら 2 人だけ繰り上げ", async () => {')], ["a", "+ });"]] }
  ];
  /* 一条发现：出了什么事、会怎样、从哪看出来的。ran：有命令的结果在 */
  const FOUND = () => ({
    twice: { t: L("两个人同时退订，同一个人会被补两次", "Two cancel at once, and the same person is moved up twice", "同時に 2 人キャンセルすると、同じ人が 2 回繰り上がる"), at: [L("waitlist.ts 24 行", "waitlist.ts line 24", "waitlist.ts 24 行目")], ran: 1,
      so: L("他会收到两条短信，还空着一个位子没人补。", "They get two texts, and one seat stays empty.", "SMS が 2 通届き、空席が 1 つ残ります。"), how: L(`把 ${TEST} 连跑 20 次，3 次未通过。`, `Ran ${TEST} 20 times. It failed 3 times.`, `${TEST} を 20 回続けて実行し、3 回不合格。`),
      out: L("补位的人应该有 2 个，只有 1 个\ntests/waitlist.test.ts:19", "expected 2 people moved up, got 1\ntests/waitlist.test.ts:19", "繰り上げは 2 人のはずが 1 人\ntests/waitlist.test.ts:19") },
    sms: { t: L("短信没发出去，名额也已经给了他", "The text fails to send, but the seat is already theirs", "SMS が送れなくても、席はその人のものになる"), at: [L("waitlist.ts 31 行", "waitlist.ts line 31", "waitlist.ts 31 行目")],
      so: L("他不知道自己补上了，位子一直占着，后面的人也进不来。", "They never learn they got in, and nobody behind them can take the seat.", "本人は気づかず、席は埋まったまま。後ろの人も入れません。"), how: L("读代码看出来的：先占名额，再发短信，发失败只记一行日志。", "Found by reading: the seat is taken first, then the text is sent, and a failure only writes a log line.", "コードを読んで判断：先に席を確保し、その後 SMS を送信。失敗してもログに残るだけです。"),
      d: [["o", "  await giveSeat(next);"], ["o", "  await sendText(next).catch(log);"]] },
    own: { t: L("知道编号，就能退掉别人的名额", "Anyone with the number can cancel someone else’s seat", "番号さえ分かれば、他人の席をキャンセルできる"), at: [L("signup.ts 18 行", "signup.ts line 18", "signup.ts 18 行目"), L("安全", "Security", "安全性")], ran: 1,
      so: L("退订时没有核对是不是本人。", "Cancelling does not check who is asking.", "キャンセル時に本人かどうかを確認していません。"), how: L("用另一个账号退订，成功了。", "Cancelled from another account, and it went through.", "別のアカウントからキャンセルでき、成功しました。"), out: "POST /api/cancel/204\n200 OK" }
  });
  const DROPPED = () => [
    [L("人多时，查排队名单会很慢", "Reading the queue is slow with many people", "人数が多いと待ち行列の読み取りが遅い"), L("一场最多 50 人，有索引", "50 people at most, and it is indexed", "1 回につき最大 50 人で、索引もある")],
    [L("场次删掉以后，排队的人没清", "People stay queued after a session is deleted", "回を削除しても待ち行列が残る"), L("删场次时已经一起清了", "Deleting a session clears them too", "回の削除時に一緒に消している")],
    [L("测试没有等短信发完", "The test does not wait for the text", "テストが SMS の送信完了を待っていない"), L("测试里的短信是假的，当场返回", "The text in the test is a stand-in that returns at once", "テスト内の SMS は模擬で、すぐ返る")],
    [L("fillSeat 可以并进 cancel", "fillSeat could be folded into cancel", "fillSeat は cancel にまとめられる"), L("后台补位也要用它", "The background job uses it too", "裏側の繰り上げ処理でも使っている")]
  ];
  const ANGLES = () => [
    ["logic", L("逻辑", "Logic", "ロジック"), L("同时发生、中途取消、没有值", "Races, cancelling midway, missing values", "同時実行、途中の取り消し、値なし"), 1],
    ["rules", L("项目规矩", "Project rules", "プロジェクトの決まり"), L("AGENTS.md 和项目设置里写的", "What AGENTS.md and the project settings say", "AGENTS.md とプロジェクト設定の内容"), 1],
    ["past", L("改动历史", "History", "変更履歴"), L("以前为什么这样写，这次有没有改回去", "Why it was written that way, and whether this undoes it", "以前の理由と、それを戻していないか"), 0],
    ["quiet", L("出错不吭声", "Silent failures", "黙った失敗"), L("吞掉的错误、假的成功", "Swallowed errors, false success", "握りつぶした例外、見せかけの成功"), 1],
    ["tests", L("测试有没有用", "Do the tests test", "テストの有効性"), L("代码写错了，测试会不会变红", "Would they fail if the code were wrong", "コードが誤っていれば落ちるか"), 1],
    ["types", L("类型和注释", "Types and comments", "型とコメント"), L("写的和做的是不是一回事", "Whether they say what the code does", "書いてあることと動作が同じか"), 0],
    ["plain", L("能不能更简单", "Could it be simpler", "もっと簡単に"), L("重复的、多余的，和已经有的", "Repeats, extras and what already exists", "重複、余分、既にあるもの"), 0],
    ["safe", L("安全", "Security", "安全性"), L("越权、泄露、注入", "Access, leaks, injection", "権限、漏えい、注入"), 1]
  ];

  /* ---- 零件 ---- */
  const diff = d => `<div class="df">${d.map(([c, t]) => `<div class="${c}">${esc(t)}</div>`).join("")}</div>`;
  const row = (k, name, small, v, more) => { const open = D().x === k; return `<button data-a="rvx" data-v="${k}" aria-expanded="${open}"><span class="f"><b>${esc(name)}</b>${small ? `<small>${small}</small>` : ""}</span><span class="v">${v}</span></button>${open ? more : ""}`; };
  const ranOr = f => f.ran ? L("跑出来的", "Shown by a run", "実行で確認") : L("读代码看出来的", "Found by reading", "コードを読んで判断");
  const proof = (k, acts) => { const f = FOUND()[k]; return `<div class="rve"><p>${f.so}</p><p class="low">${f.how}</p>${f.out ? `<pre>${f.out}</pre>` : diff(f.d)}${acts ? `<div class="rvl">${acts}</div>` : ""}</div>`; };
  const lk = (t, a, v) => `<button data-a="${a}" data-v="${v}">${t}</button>`;
  const FIXED = () => L("改好了", "Fixed", "修正済み"), LEFT = () => L("还在", "Still there", "未解決"), WAIVED = () => L("你说不用改", "You said leave it", "修正不要とした");
  const PASS = () => L("通过", "Passed", "合格");

  /* 过程 */
  const LIVE = () => { const edit = f => L(`在改 ${f}`, `Changing ${f}`, `${f} を変更中`), run = L(`在跑 ${TEST}`, `Running ${TEST}`, `${TEST} を実行中`), low = t => `<span class="low">${t}</span>`; return [edit("waitlist.ts"), run, `${L("另一个 AI 在看这次改动", "Another AI is reading the changes", "別の AI が変更を確認中")}${low(L("3 个文件", "3 files", "3 ファイル"))}`, `${edit("waitlist.ts")}${low(L("评审找到 2 处", "The review found 2", "レビューで 2 件"))}`, run, L("另一个 AI 在核对改过的地方", "Another AI is checking the fixes", "別の AI が修正を再確認中")]; };
  const going = t => `<div class="dnp live" role="status"><span class="st run"></span><span class="w">${t}</span></div>`;
  const process = () => {
    const d = D(), open = d.p, ran = (c, v) => `${c} <span class="v">${v}</span>`;
    const rv = (t, v) => `<div class="k">${t} <span class="v">${v}</span></div>`;
    const none = d.k === "clean", no = d.k === "fail", list = [`<div>${L("改了 waitlist.ts、signup.ts，补了测试", "Changed waitlist.ts and signup.ts, added tests", "waitlist.ts と signup.ts を変更し、テストを追加")}</div>`, `<div>${ran(TEST, PASS())}</div>`, ...(no ? [rv(L("评审", "Review", "レビュー"), L("没评成，模型服务没有回应", "could not run, the model service did not answer", "実行できず。モデルサービスの応答なし"))] : none ? [rv(L("评审：看了 3 个文件", "Review: read 3 files", "レビュー：3 ファイルを確認"), L("没发现问题 · 50 秒", "nothing found · 50 s", "問題なし · 50 秒"))] : [rv(L("评审：看了 3 个文件", "Review: read 3 files", "レビュー：3 ファイルを確認"), L("2 处 · 50 秒", "2 found · 50 s", "2 件 · 50 秒")), `<div>${L("改了 waitlist.ts", "Changed waitlist.ts", "waitlist.ts を変更")}</div>`, `<div>${ran(TEST, PASS())}</div>`, rv(L("评审：核对改过的地方", "Review: checked the fixes", "レビュー：修正を再確認"), d.k === "left" ? L("还剩 1 处 · 15 秒", "1 left · 15 s", "残り 1 件 · 15 秒") : L("都改好了 · 15 秒", "all fixed · 15 s", "すべて修正済み · 15 秒"))])];
    return `<div class="dnp"><button data-a="rvp" aria-expanded="${!!open}">${I("dnr")}<span class="el">${no ? L("改了 3 个文件，跑了 2 条命令", "Changed 3 files, ran 2 commands", "3 ファイルを変更、コマンド 2 件を実行") : L("改了 3 个文件，跑了 2 条命令，评审过", "Changed 3 files, ran 2 commands, reviewed", "3 ファイルを変更、コマンド 2 件を実行、レビュー済み")}</span><span class="t">${L("5 分钟", "5 min", "5 分")}</span></button>${open ? `<div class="dnl dno">${list.join("")}</div>` : ""}</div>`;
  };
  const words = (t, fresh) => { if (!fresh || still()) return t; let n = 0; return t.replace(/[^\s]{1,2}|\s+/g, x => x.trim() ? `<i style="--n:${n++}">${x}</i>` : x); };
  const answer = (w, t, fresh) => `<div class="an">${who(w)}<span class="b">${WHOS()[w][0]}</span><div class="ans"><div class="dna">${words(t, fresh)}</div>`, END = `</div></div>`;

  /* 结果一行：评审只是多一个词 */
  const line = ({ fresh, files = 1, review }) => {
    const d = D(), w = (k, t, s) => `<button data-a="rvo" data-v="${k}" aria-expanded="${d.o === k}"><span>${t}</span>${s}</button>`;
    return `<div class="dnr ${fresh ? "in" : ""}" style="--w:${fresh ? 900 : 0}ms">${files ? w("f", L("3 个文件", "3 files", "3 ファイル"), "+69 −6") + w("c", L("2 项检查", "2 checks", "チェック 2 件"), L("都通过", "passed", "合格")) : ""}${w("r", L("评审", "Review", "レビュー"), review)}</div>${d.o === "f" ? `<div class="dno"><div class="dng">${FILES().map(f => row(f.k, f.n, "", f.v, `<div class="dnx">${diff(f.d)}</div>`)).join("")}</div></div>` : d.o === "c" ? `<div class="dno"><div class="dng">${row("t", TEST, "", PASS(), `<div class="dnx"><pre>${L("✓ 有人退订，排第一的补上\n✓ 两个人同时退订，只补两个人", "✓ the first in line gets the seat\n✓ two cancel at once, two are moved up", "✓ 先頭の人が繰り上がる\n✓ 同時に 2 人キャンセルなら 2 人だけ繰り上げ")}</pre></div>`)}${row("y", "pnpm typecheck", L("你设的检查", "your check", "設定したチェック"), PASS(), `<div class="dnx"><pre>${L("没有输出", "No output", "出力なし")}</pre></div>`)}</div></div>` : d.o === "r" ? `<div class="dno">${opened()}</div>` : ""}`;
  };
  const SEEN = () => L("看了 3 个文件的改动，和用到它们的 4 处代码。没验证：真的发一条短信，这台电脑上没有短信服务。", "It read the changes in 3 files and the 4 places that use them. Not verified: sending a real text, as this computer has no text service.", "3 ファイルの変更と、それを使う 4 か所を確認。未検証：実際の SMS 送信。このパソコンには送信手段がありません。");
  const tail = (more = 1) => `<div class="rvf">${more ? `<button class="t" data-a="rvd">${L("再仔细查", "Look deeper", "さらに詳しく")}</button>` : ""}<label>${L("每次做完都评审", "Review every time", "毎回レビューする")}${sw(D().auto, "rvauto", "", L("每次做完都评审", "Review every time", "毎回レビューする"))}</label></div>`;
  /* 点开「评审」 */
  const opened = () => {
    const d = D();
    if (d.dp) return deep();
    if (d.k === "clean") return `<p class="rvn" style="margin-top:4px">${SEEN()}</p>${tail()}`;
    if (d.k === "fail") return `<p class="rvn" style="margin-top:4px">${L("模型服务没有回应，试了 3 次。改动和检查结果不受影响。", "The model service did not answer after 3 tries. The changes and checks are not affected.", "モデルサービスが 3 回とも応答しませんでした。変更とチェック結果に影響はありません。")}</p><div class="rvl">${lk(L("再评审一次", "Review again", "もう一度レビュー"), "rvagain", "")}</div>`;
    const rows = d.k === "done" ? ["own", "sms"].map(k => [k, d.no[k] ? WAIVED() : LEFT()]) : [["twice", FIXED()], ["sms", d.k === "left" ? d.no.sms ? WAIVED() : LEFT() : FIXED()]];
    const stale = d.k === "stale" ? `<p class="rvn" style="margin:4px 0 10px;color:var(--ink)">${L("评审以后，signup.ts 又改过。下面说的是改之前的。", "signup.ts changed after the review. What follows is from before that.", "レビュー後に signup.ts が変更されました。以下はその前の内容です。")}</p>` : "";
    return `${stale}<div class="dng">${rows.map(([k, v]) => row(k, FOUND()[k].t, FOUND()[k].at.join(" · "), v, proof(k, d.no[k] ? lk(L("还是要改", "Fix it after all", "やはり直す"), "rvno", k) : ""))).join("")}</div>${d.k === "stale" ? `<div class="rvl" style="margin-top:8px">${lk(L("只看新改的", "Read only what changed", "新しい変更だけ確認"), "rvagain", "")}</div>` : `<p class="rvn">${SEEN()}</p>${tail()}`}`;
  };
  /* 还剩的：一件两行，点开有依据和单独的去处 */
  const items = keys => `<div class="dnb">${keys.map(k => { const f = FOUND()[k]; return `<button class="it ${f.ran ? "" : "read"}" data-a="rvx" data-v="${k}" aria-expanded="${D().x === k}"><b>${f.t}</b><small>${[...f.at, ranOr(f)].join(" · ")}</small></button>${D().x === k ? proof(k, (keys.length > 1 ? lk(L("只修这条", "Fix only this", "これだけ直す"), "rvfix", k) : "") + lk(L("不用改", "Leave it", "修正不要"), "rvno", k)) : ""}`; }).join("")}</div>`;
  const fixbar = (t, more = "") => `<div class="dnf">${bt(t, "rvfix", "", "s")}${more ? `<span class="low">${more}</span>` : ""}</div>`;
  const FIX = () => L("让它接着修", "Have it fix this", "続けて直してもらう");

  /* ---- 仔细查：选角度，一个角度一个子任务，再逐条反驳 ---- */
  const deep = () => {
    const g = D().dp, all = ANGLES(), n = g.pick.length;
    if (g.st === "pick") return `<div class="rvd"><div class="rvg" role="group" aria-label="${L("从哪些角度查", "Which angles", "確認する観点")}">${all.map(([k, t, s]) => `<button role="checkbox" aria-checked="${g.pick.includes(k)}" data-a="rvpick" data-v="${k}"><span class="c">${I("check")}</span><span>${t}</span><small>${s}</small></button>`).join("")}</div><div class="rvb">${bt(L("开始查", "Start", "開始"), "rvgo", "", "s", n ? "" : "disabled")}<span>${n ? L(`开 ${n} 个子任务各看一样，再由 1 个逐条反驳，站不住的去掉。都只看不改。`, `${n} sub-task${n > 1 ? "s" : ""}, one angle each, then 1 more argues against every finding. What does not hold is dropped. None of them change files.`, `${n} 件のサブタスクが 1 つずつ確認し、別の 1 件がすべてに反論します。根拠の弱いものは除きます。ファイルは変更しません。`) : L("至少选一样", "Pick at least one", "1 つ以上選んでください")}</span></div></div>`;
    const got = { logic: 2, rules: 0, past: 1, quiet: 1, tests: 1, types: 0, plain: 1, safe: 1 }, rows = all.filter(([k]) => g.pick.includes(k));
    return `<div class="rvd"><div class="rvg" role="status">${rows.map(([k, t, s], i) => { const s1 = i < g.n ? "ok" : "run"; return `<div><span class="st ${s1}">${s1 === "ok" ? I("check") : ""}</span><span>${t}</span><small>${s}</small><span class="v">${s1 === "ok" ? got[k] ? L(`${got[k]} 处`, `${got[k]}`, `${got[k]} 件`) : L("没有", "none", "なし") : ""}</span></div>`; }).join("")}<div class="${g.n >= n ? "" : "wait"}">${g.n >= n ? `<span class="st run"></span>` : "<span></span>"}<span>${L("逐条反驳", "Argue against each", "1 件ずつ反論")}</span><small>${L("能推翻的就去掉", "Drop what can be refuted", "覆せるものは除く")}</small></div></div><div class="rvb">${lk(L("停下", "Stop", "停止"), "rvstop", "")}</div></div>`;
  };
  const dropped = () => `<div class="dnr" style="margin-top:20px"><button data-a="rvdrop" aria-expanded="${!!D().drop}"><span>${L("4 处没站住", "4 did not hold", "4 件は根拠が不十分")}</span></button></div>${D().drop ? `<div class="dno"><div class="dng">${DROPPED().map(([t, why]) => `<div class="row"><span class="f">${t}<small>${why}</small></span></div>`).join("")}</div></div>` : ""}`;

  /* ---- 对话 ---- */
  const GOOD = () => L("有人退订，排第一的会自动补上，马上收到短信。两个人同时退订，也只各补一个。", "When someone cancels, the first person waiting gets the seat and a text right away. If two cancel at once, each seat goes to one person.", "キャンセルが出ると、先頭の人が自動で繰り上がり、すぐ SMS が届きます。同時に 2 人キャンセルしても、1 席に 1 人だけです。");
  const ASKS = () => L("短信发不出去时，名额先给他留着，没有让给下一位。要不要让，你来定。", "If the text cannot be sent, the seat is kept for them, not passed on. Whether to pass it on is up to you.", "SMS が送れない場合、席はその人のまま残し、次の人には回していません。回すかどうかは決めてください。");
  const TALK = () => {
    const d = D(), me = `<div class="me">${ASKED()}</div>`, fresh = d.k === "play" && d.fresh;
    if (d.k === "play" && d.n < LIVE().length) return me + going(LIVE()[d.n]);
    const gone = d.no.sms, still2 = ["own", "sms"].filter(k => !d.no[k]), left = d.k === "left" && !gone;
    if (d.fix) {
      const said = L("短信发不出去，名额就让给下一位，这个人留在队里的原位。", "If the text cannot be sent, the seat goes to the next person, and this one keeps their place in line.", "SMS が送れないときは次の人に席を回し、この人は列の同じ位置に残ります。"), past = me + process() + answer(3, GOOD() + (d.k === "left" ? ASKS() : "")) + `<div class="dnr"><span>${d.k === "done" && still2.length > 1 ? L("评审剩 2 处", "2 left from the review", "レビュー残り 2 件") : L("评审剩 1 处", "1 left from the review", "レビュー残り 1 件")}</span></div>${END}`;
      const todo = d.k === "done" ? d.fixk ? [d.fixk] : still2 : ["sms"], auth = L("退订前先核对是不是本人，别人的编号用不了了。", "Cancelling now checks who is asking, so another person’s number no longer works.", "キャンセル前に本人確認を行い、他人の番号は使えなくなりました。");
      const ask = `<div class="me">${todo.map(k => FOUND()[k].t).join(L("；", "; ", "。"))}${L("。接着修。", ". Fix this.", "。続けて直して。")}</div>`;
      return past + ask + (d.fix < 4 ? going([LIVE()[0], LIVE()[1], LIVE()[5]][d.fix - 1]) : answer(3, (todo.includes("own") ? auth : "") + (todo.includes("sms") ? said : ""), d.fresh) + `<div class="dnr"><span>${L("2 项检查 都通过", "2 checks passed", "チェック 2 件 合格")}</span><span>${L("评审 核对过，改好了", "Review checked, fixed", "レビュー 再確認済み")}</span></div>${END}`);
    }
    const word = { clean: L("没发现问题", "nothing found", "問題なし"), stale: L("之后又改了 1 个文件", "1 file changed since", "その後 1 ファイル変更"), fail: L("没评成", "could not run", "実行できず"), done: still2.length > 1 ? L("反驳掉 4 处，剩 2 处", "4 dropped, 2 left", "4 件を除き、残り 2 件") : still2.length ? L("剩 1 处，1 处不用改", "1 left, 1 left as is", "残り 1 件、1 件は修正不要") : L("2 处不用改", "2 left as is", "2 件は修正不要") }[d.k] || (d.k === "left" ? gone ? L("改好 1 处，1 处不用改", "1 fixed, 1 left as is", "1 件修正、1 件は修正不要") : L("改好 1 处，剩 1 处", "1 fixed, 1 left", "1 件修正、残り 1 件") : L("找到 2 处，都改好了", "2 found, all fixed", "2 件見つかり、すべて修正"));
    const rest = d.k === "done" ? still2 : left ? ["sms"] : [];
    return me + process() + answer(3, GOOD() + (d.k === "left" ? ASKS() : ""), fresh) + line({ fresh, review: d.dp?.st === "run" ? L("在仔细查", "looking deeper", "詳しく確認中") : word }) + (rest.length && d.o !== "r" ? items(rest) + fixbar(rest.length > 1 ? L("让它都修好", "Have it fix both", "まとめて直してもらう") : FIX()) : "") + (d.k === "done" && d.o !== "r" ? dropped() : "") + END;
  };
  /* 在助理里问一句：同一种结果，写明看的是哪一版 */
  const AWAY = () => {
    const d = D(), me = `<div class="me">${L("riverside/web 现在的改动能提交了吗？", "Are the changes in riverside/web ready to commit?", "riverside/web の今の変更はコミットできる？")}</div>`;
    if (d.fix) return me + `<div class="an">${who(0)}<span class="b">${WHOS()[0][0]}</span><div class="ans"><div class="dna">${L("还差一处。知道编号的人，能退掉别人的名额。", "One thing first: anyone with the number can cancel someone else’s seat.", "あと 1 件あります。番号さえ分かれば、他人の席をキャンセルできます。")}</div><div class="dnf" style="margin-left:0">${who(5)}<span class="low">${L("交给 Coding 修了，修好在这里告诉你。", "Handed to Coding. You will hear about it here.", "Coding に任せました。直ったらここで知らせます。")}</span></div></div></div>`;
    return me + `<div class="dnp"><button data-a="toast" data-v="${L("打开 Coding 里的这次评审", "Opens this review in Coding", "Coding でこのレビューを開く")}">${I("dnr")}<span class="el">${L("请 Coding 评审，只看不改", "Asked Coding to review, read only", "Coding にレビューを依頼、閲覧のみ")}</span><span class="t">${L("1 分钟", "1 min", "1 分")}</span></button></div>` + answer(0, L("还差一处。知道编号的人，能退掉别人的名额，提交前最好先改掉。别的没发现问题，检查也都通过。", "One thing first: anyone with the number can cancel someone else’s seat, so fix that before you commit. Nothing else came up, and the checks passed.", "あと 1 件あります。番号さえ分かれば他人の席をキャンセルできるので、コミット前に直すのがよさそうです。ほかに問題はなく、チェックも合格です。"))
      + items(["own"]) + `<div class="dnf">${bt(L("交给 Coding 修", "Have Coding fix it", "Coding に直してもらう"), "rvfix", "", "s")}<span class="low">${L("看的是 14:20 的改动，3 个文件，还没提交", "Read the changes as of 14:20: 3 files, not committed", "14:20 時点の変更、3 ファイル、未コミット")}</span></div>${END}`;
  };
  TB[ID] = () => ({ items: [] });
  REG[ID] = { meta: () => ({ t: L("退订补位", "Waiting list", "繰り上げ"), i: "code", list: "coding", sub: "riverside/web · main", self: 1 }), render: id => SUB(id, `${hd(id, TBB())}<div class="sc"><div class="th dnt">${on() ? TALK() : ""}${msgs(id)}</div></div>`) };
  REG[AI] = { meta: () => ({ t: L("助理", "Assistant", "アシスタント"), i: "chat", self: 1 }), render: id => `${hd(id)}<div class="sc"><div class="th dnt">${on() ? AWAY() : ""}${msgs(id)}</div></div>` };

  /* ---- 动作 ---- */
  const down = () => { const b = $("#main .paper .ct .sc"); if (b) b.scrollTo({ top: b.scrollHeight, behavior: still() ? "auto" : "smooth" }); };
  /* 展开以后，要按的键得在屏幕里 */
  const reach = () => requestAnimationFrame(() => { const b = $("#main .paper .ct .sc"), x = $(".rvd", b || document) || ($(".dnb .rve", b || document) && $(".dnf", b || document)); if (!b || !x) return; const over = x.getBoundingClientRect().bottom - ($(kind() === "phone" ? "#rings" : "#cap").getBoundingClientRect().top - 52); if (over > 0) b.scrollTo({ top: b.scrollTop + over, behavior: still() ? "auto" : "smooth" }); });
  A.rvp = () => { D().p = !D().p; draw(); focus("[data-a=rvp]"); };
  A.rvo = k => { const d = D(); d.o = d.o === k ? "" : k; d.x = ""; d.dp = d.dp?.st === "run" ? d.dp : null; d.fresh = 0; draw(); focus(`[data-a=rvo][data-v=${k}]`); };
  A.rvx = k => { const d = D(); d.x = d.x === k ? "" : k; d.fresh = 0; draw(); focus(`[data-a=rvx][data-v=${k}]`); reach(); };
  A.rvno = k => { const d = D(); d.no[k] = !d.no[k]; d.x = ""; if (!d.no[k]) d.o = ""; draw(); };
  A.rvauto = () => { const d = D(); d.auto = !d.auto; draw(); focus("[data-a=rvauto]"); };
  A.rvagain = () => { const d = D(); Object.assign(d, { k: "play", n: 5, o: "", x: "" }); draw(); later(() => { d.k = "clean"; draw(); }, 2200); };
  A.rvfix = k => { const d = D(); Object.assign(d, { fix: 1, fixk: k || "", x: "", o: "", fresh: 0 }); draw(); down(); if (showing(AI)) return; [2, 3, 4].forEach((n, i) => later(() => { d.fix = n; d.fresh = n === 4 ? 1 : 0; draw(); down(); }, 1700 * (i + 1))); later(() => { d.fresh = 0; }, 8000); };
  A.rvd = () => { const d = D(); d.x = ""; d.dp = { st: "pick", pick: ANGLES().filter(x => x[3]).map(x => x[0]), n: 0 }; draw(); focus("[data-a=rvpick]"); reach(); };
  A.rvpick = k => { const g = D().dp; g.pick = g.pick.includes(k) ? g.pick.filter(x => x !== k) : [...g.pick, k]; draw(); focus(`[data-a=rvpick][data-v=${k}]`); };
  A.rvstop = () => { const d = D(); d.dp = null; draw(); };
  A.rvdrop = () => { const d = D(); d.drop = !d.drop; draw(); focus("[data-a=rvdrop]"); };
  A.rvgo = () => { const d = D(), g = d.dp; Object.assign(g, { st: "run", n: 0 }); draw(); const go = () => { if (d.dp !== g) return; g.n++; draw(); if (g.n < g.pick.length) return later(go, 1100); later(() => { if (d.dp !== g) return; Object.assign(d, { k: "done", dp: null, o: "", x: "" }); draw(); }, 2400); }; later(go, 1500); };
  A.rvplay = () => { const d = D(); Object.assign(d, { k: "play", n: still() ? 9 : 0, fresh: 0, o: "", p: 0 }); draw(); const go = () => { if (d.k !== "play") return; d.n++; d.fresh = d.n >= LIVE().length ? 1 : 0; draw(); if (!d.fresh) return later(go, [0, 1500, 2400, 1600, 1500, 2000][d.n] || 1500); later(() => { d.fresh = 0; }, 2800); }; if (!still()) later(go, 1500); };

  /* ---- 各屏 ---- */
  const scene = (o = {}, id = ID) => { tb0(); F().rv = { k: "fixed", n: 9, fresh: 0, p: 0, o: "", x: "", fix: 0, fixk: "", no: {}, auto: true, dp: null, drop: 0, ...o }; S.msgs = {}; at([[["home", id], id]], { m: "m:signup" }); };
  const picked = () => ANGLES().filter(x => x[3]).map(x => x[0]);
  batch("115-8", () => ({ n: L("交给你之前先审一遍", "Reviewed before you see it", "渡す前にレビュー"), s: [
    ["rv-play", L("做的时候", "While it works", "作業中"), L("还是那一行字在换；评审找到的，它先自己改，改完再核对一次", "The same one line changes. It fixes what the review finds, and that is checked once more", "同じ 1 行が変わるだけ。レビューの指摘は自分で直し、もう一度確認します"), () => { scene({ k: "play", n: 0 }); A.rvplay(); }],
    ["rv-clean", L("没发现问题", "Nothing found", "問題なし"), L("结果那一行多一个词；点开看它看了什么、没验证什么", "One more word on the result line. Open it for what it read and what it could not verify", "結果の行に言葉が 1 つ増えるだけ。押すと確認範囲と未検証が分かります"), () => scene({ k: "clean", o: "r" })],
    ["rv-fixed", L("找到的都改好了", "All fixed", "すべて修正済み"), L("不打扰你，想看再点开", "It does not bother you. Open it if you want to look", "邪魔をせず、見たいときだけ開けます"), () => scene({ o: "r", x: "twice" })],
    ["rv-left", L("还剩一处", "One left", "残り 1 件"), L("要你定的才亮起来；读代码看出来的是空心圈，跑出来的才是红点", "Only what needs you stands out. A ring means found by reading, a red dot means shown by a run", "判断が必要なものだけが目立ちます。輪はコードを読んだ判断、赤い点は実行で確認したもの"), () => scene({ k: "left" })],
    ["rv-proof", L("看依据", "The evidence", "根拠を見る"), L("会怎样、从哪看出来的；不同意就「不用改」，以后不再提", "What happens, and how it was found. Say “Leave it” and it is not raised again", "何が起きるか、なぜ分かったか。「修正不要」とすれば再び出ません"), () => { scene({ k: "left", x: "sms" }); reach(); }],
    ["rv-stale", L("评审以后又改了", "Changed since", "その後に変更"), L("旧结论不算新版本的；只看新改的那部分", "An old result does not count for the new version. Only the new part is read", "古い結果は新しい版には適用されません。変わった部分だけ確認します"), () => scene({ k: "stale", o: "r" })],
    ["rv-fail", L("没评成", "Could not run", "実行できず"), L("照实写没评成，不算没问题", "It says so, and never counts as nothing found", "できなかったと伝え、問題なしとは扱いません"), () => scene({ k: "fail", o: "r" })],
    ["rv-deep", L("再仔细查", "Look deeper", "さらに詳しく"), L("选几个角度，就开几个子任务；开始前先说清开几个", "Each angle is one sub-task, and the number is shown before it starts", "観点 1 つにサブタスク 1 件。開始前に件数を示します"), () => { scene({ o: "r" }); A.rvd(); }],
    ["rv-deep-run", L("正在仔细查", "Looking deeper", "詳しく確認中"), L("各看一样，再由一个逐条反驳；随时能停", "One angle each, then one argues against them all. Stop any time", "1 つずつ確認し、最後に反論役が検証。いつでも停止できます"), () => { scene({ o: "r", dp: { st: "pick", pick: picked(), n: 0 } }); A.rvgo(); }],
    ["rv-deep-done", L("仔细查完", "Done looking", "確認完了"), L("只留站得住的；去掉的四处也能点开看为什么", "Only what holds is kept. The four that were dropped can be opened too", "根拠のあるものだけ残ります。除いた 4 件も理由を確認できます"), () => scene({ k: "done" })],
    ["rv-away", L("在助理里问一句", "Ask the assistant", "アシスタントに聞く"), L("不用打开 Coding；写明看的是哪一版", "No need to open Coding. It says which version it read", "Coding を開かなくても大丈夫。どの時点の変更かを示します"), () => scene({}, AI)]
  ] }));
})();
