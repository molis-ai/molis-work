/* 115-1 · 从报名页这段对话走到验证与交付。仅在本组使用，外部效果和回执均为样例。 */
(() => {
  const main = "code:signup", fork = "code:fork", source = "ext:cc";
  const d = () => F().coding115;
  const active = () => !!d() && S.bat === d().bat;
  const offline = () => d().projectOff || d().taskOff;
  const frozen = () => d().issue === "unknown";
  const blocked = () => frozen() || d().pause || d().stopped;
  const tasks = () => L("任务", "Tasks", "タスク");
  const dev = () => L("开发者", "Developer", "開発者");
  const assistant = () => L("助理", "Assistant", "アシスタント");
  const title = () => L("报名页场次选择", "Session picker", "申込ページの回選択");
  const subject = () => L("让观众能在报名时选择场次。东门提前半小时开放，放映时间不变。", "Let people pick a session when signing up. Open the east gate half an hour early. Keep the film times.", "申込時に上映回を選べるようにして。東門の開場を 30 分早めて、上映時間はそのままで。");
  const mock = () => L("模拟", "Demo", "デモ");
  const cancel = () => L("取消", "Cancel", "キャンセル");
  const row = html => `<div class="fx wrap" style="gap:10px">${html}</div>`;
  const hint = t => `<p class="low sm" style="line-height:1.6">${t}</p>`;
  const btn = (id, t, cls = "s", attrs = "") => bt(t, "coding115", id, cls, attrs);
  const choice = (id, t, selected) => btn(id, t, "s", `aria-pressed="${selected}"`);
  const decision = (heading, body, actions) => `<section class="card c115stack" data-ask="c115ask" aria-live="polite" tabindex="-1"><h2 class="q">${heading}</h2>${body}${row(actions)}</section>`;
  const code = t => `<code class="c115cmd">${t}</code>`;
  const status = (s, t) => `<div class="fx" role="status">${st(s)}<span>${t}</span></div>`;
  const name = () => `${dev()} · Riverside · riverside/web`;
  const work = () => d().messages.map(m => `<div class="me">${esc(m)}</div>`).join("");
  const styles = document.createElement("style");
  styles.textContent = `
    .c115,.c115stack{min-width:0;overflow-wrap:anywhere}
    .c115stack{display:flex;flex-direction:column;gap:12px}
    .c115stack>.bt,.c115>.bt{align-self:flex-start}
    .c115stack>.bt[aria-pressed]{width:100%;justify-content:flex-start;text-align:left}
    .ct:has([data-c115-paused="true"]) .pth [data-a="tbstop"]{display:none}
    .c115 .c115board{justify-content:flex-start;color:var(--soft);padding-inline:0}
    .c115 .c115board span{white-space:normal}
    .c115cmd{display:block;white-space:pre-wrap;overflow-wrap:anywhere;font:13px/1.65 var(--mono);padding:10px 13px;border-radius:10px;background:var(--mist)}
    .c115 .df div{white-space:pre-wrap;overflow-wrap:anywhere}
    .c115 .bt,.c115stack .bt,.c115menu .bt{height:auto;min-height:32px;white-space:normal;line-height:1.4;padding-block:6px}
    .c115 .card:focus-visible,.c115stack:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
    .c115top{display:flex;align-items:center;gap:4px;flex:none}
    .c115menu{padding:14px 16px}
    /* The shell measures a phone block's content before adding the growing composer inset. */
    .phone .side:has(.c115stack){box-sizing:content-box;max-height:calc(100% - var(--ftb) - 122px)}
    .phone .side:has(.c115stack) .fc{min-height:0!important}
    .c115menu .rw{gap:8px;white-space:normal;font-size:14px}
    .c115menu .rw span{flex:1;min-width:0}
    .c115 .fx>span{min-width:0}
    .ct:has(.c115top){container-type:inline-size}
    .ct:has(.c115top) .vts{overflow-x:auto;scrollbar-width:none}
    .ct:has(.c115top) .vt{flex-shrink:0}
    @container(max-width:540px){
      .hd:has(.c115top) .pgr,.c115top .c115label{display:none}
      .hd.tabbed:has(.vt:not(:first-child).on) .c115top{display:none}
      .phone .ct>.hd.tabbed:has(.c115top):has(.vt:first-child.on){flex-wrap:wrap;height:auto;gap:2px;padding-bottom:4px}
      .phone .ct>.hd.tabbed:has(.c115top):has(.vt:first-child.on) .vts{flex:1 1 85%;min-height:40px}
      .phone .ct>.hd.tabbed:has(.vt:first-child.on) .c115top{width:100%;justify-content:flex-end}
      .phone .ct>.hd.tabbed .c115top .seg{display:inline-flex}
      .phone .ct>.hd.tabbed .c115top .ib{display:grid}
      .ct:has(.c115top) .hd.tabbed:has(.vt:first-child.on) .vts{min-width:50px}
      .ct:has(.c115top) .hd.tabbed:has(.vt:first-child.on) .vt:first-child{max-width:100%}
      .c115top .seg button{padding-inline:8px}
      .c115 .card{padding:16px}
    }
    @media(pointer:coarse){
      :is(.c115,.c115stack,.c115top,.c115menu) :is(button,.bt){min-height:44px;min-width:44px}
      .c115top .seg{padding:0}
    }`;
  document.head.append(styles);

  // The two independent switches keep their own values. Neither grants a destination or an upload.
  const ruleName = () => L("长期规则", "Saved rules", "継続ルール");
  const netName = () => offline() ? L("已断网", "Offline", "オフライン") : L("联网", "Online", "オンライン");
  const reach = () => L("搜索、网页、浏览器、命令和子进程共用。重启后保留。", "Applies to search, web pages, the browser, commands and child processes across restarts.", "検索、ウェブ閲覧、ブラウザ、コマンド、子プロセスに適用。再起動後も有効です。");
  const restriction = () => L("登录、上传、推送和发布需要另行授权。", "Sign-in, uploads, pushes and publishing require separate permission.", "ログイン、アップロード、プッシュ、公開には別途許可が必要です。");
  const run = "node --test tests/signup.test.js";
  const ruleBody = wide => code(run) + hint(wide
    ? L("固定 node 和 --test。只允许最后一个参数换成 tests/ 下的单个 .test.js 文件。不能换账号、目录或环境，也不能联网。", "Fixed program and flag. Only the last argument may change to one .test.js file under tests/. Same account, folder and environment. No network.", "node と --test は固定。末尾のみ tests/ 内の .test.js 1 件に変更できます。同じアカウント、フォルダ、環境に限り、通信はできません。")
    : L("程序、参数、工作目录和账号必须完全相同。只跑本地测试。", "Exact program, arguments, folder and account. Local tests only.", "実行ファイル、引数、作業フォルダ、アカウントがすべて一致する場合のみ。ローカルテストに限定します。"));
  const toggle = (id, t, checked) => `<button class="rw" data-a="coding115" data-v="${id}" role="switch" aria-checked="${checked}"><span>${t}</span><i class="sw" aria-checked="${checked}" aria-hidden="true"></i></button>`;
  POPS.c115net = () => {
    const x = d();
    const rules = btn("network", I("back") + netName(), "q s") + gh(ruleName()) +
      (x.rule ? hint(name()) + ruleBody(x.rule === "files") + row(hint(L("有效至撤销", "Until revoked", "取り消すまで有効")) + btn("revoke", L("撤销规则", "Revoke rule", "ルールを取り消す"), "bad s"))
        : hint(L("还没有长期规则。下次遇到测试命令时可以逐条选择。", "No saved rules. Choose a scope on the next test command.", "保存済みのルールはありません。次のテストコマンドで範囲を選べます。"))) +
      (x.consent ? btn("withdraw", L("撤回本机无沙箱同意", "Withdraw consent on this computer", "この端末の隔離なしの同意を撤回"), "bad s") : "");
    return { at: "#c115net", right: 1, w: 344, c: "c115menu", h: `<div class="c115stack">${x.showRules ? rules :
      `<strong>${netName()} · Riverside</strong>${toggle("projectOff", L("整个项目断网", "Block network for project", "プロジェクトの通信を遮断"), !!x.projectOff)}
       ${toggle("taskOff", L("本次任务断网", "Block network for task", "このタスクの通信を遮断"), !!x.taskOff)}
       ${hint(reach())}${hint(restriction())}${btn("rules", I("shield") + ruleName() + I("chev"), "s q")}`}</div>` };
  };
  function permission() {
    const x = d(), scope = hint(name()), decline = btn("deny", L("不执行", "Don't run", "実行しない"));
    if (x.issue === "outside") return decision(L("允许这一次写到项目外？", "Write outside the project once?", "今回だけプロジェクト外に書き込みますか？"),
      scope + code("cp dist/poster.png ../shared/poster.png") +
      hint(L("新增写入 riverside/shared/poster.png，会覆盖同名文件。只限本次，不能记住整个目录。", "Adds write access to riverside/shared/poster.png and replaces that file. This run only, no folder grant.", "riverside/shared/poster.png を上書きします。今回限りで、フォルダ全体は許可しません。")),
      decline + btn("grant", L("仅本次覆盖", "Replace once", "今回だけ上書き"), "s bad"));
    if (x.issue === "sandbox" && !x.consent) return decision(L("本机缺少命令沙箱", "No command sandbox on this computer", "この端末ではコマンドを隔離できません"),
      scope + hint(L("命令可能访问项目以外的文件。默认不执行。到「命令执行」了解风险并同意后，每条命令仍要单独批准。", "Commands could reach files outside this project. They stay blocked until you consent in Command execution. Each command still needs approval.", "プロジェクト外のファイルにアクセスする恐れがあります。「コマンド実行」で同意するまで停止し、同意後も毎回確認します。")) +
      (x.settings ? hint(L("本机持续生效，撤回会停下未隔离的命令。高效模式与长期规则均不可用。", "Applies to this computer until revoked. Revoking stops unsandboxed commands. No automatic or saved approvals.", "撤回までこの端末に適用し、撤回すると隔離なしのコマンドを停止します。自動許可と継続ルールは使えません。")) : ""),
      decline + (x.settings ? btn("consent", L("同意本机无沙箱运行", "Consent to unsandboxed mode", "この端末で隔離なしに同意")) : btn("settings", L("查看命令执行设置", "Command execution settings", "コマンド実行の設定"))));
    if (x.issue === "sandbox") return decision(L("仍需逐条确认", "Approve this command separately", "このコマンドは別途確認が必要です"), scope + code(run) + hint(L("无沙箱，仅此一次。本机同意可从联网菜单的长期规则里撤回。", "Unsandboxed. Once only. Withdraw device consent under Saved rules in the network menu.", "隔離なしで今回限り。通信メニューの継続ルールから端末の同意を撤回できます。")), decline + btn("grant", L("仅本次执行", "Run once", "今回のみ実行")));
    if (x.issue === "rule") {
      const remembered = x.scope !== "once";
      return decision(L("允许开发者跑这条测试？", "Allow this local test?", "このローカルテストの実行を許可しますか？"),
        scope + row([["once", L("仅本次", "Once", "今回のみ")], ["exact", L("记住这条", "Exact command", "このコマンド")], ["files", L("同类测试", "Test files", "テストファイル")]].map(([v, t]) => choice(v, t, x.scope === v)).join("")) +
        ruleBody(x.scope === "files") + hint(remembered ? L("仅限本项目沙箱，保存至撤销。可在联网 › 长期规则撤销。", "Sandbox in this project only. Revoke any time under Network › Saved rules.", "このプロジェクトの隔離環境限定。通信 › 継続ルールで取り消すまで有効です。") : L("谨慎模式 · 仅这一次，不保存规则。", "Cautious mode · one run, no saved rule.", "慎重モード · 今回のみ。ルールは保存しません。")),
        decline + btn("grant", remembered ? L("保存并执行", "Save and run", "保存して実行") : L("执行一次", "Run once", "今回のみ実行"), "s p"));
    }
    if (x.issue === "hook") return decision(x.changed ? L("检查脚本改了", "Check script changed", "チェックスクリプトの変更") : L("首次使用仓库检查脚本", "First use of project checks", "初めてのプロジェクトチェック"),
      scope + `<div class="df"><div class="o">.molis/hooks.json</div>${x.changed ? '<div class="d">− after_write: pnpm lint</div>' : ""}<div class="a">+ after_write: pnpm lint:signup</div></div>` +
      hint(L("只在项目沙箱内随写后检查运行，沿用当前联网限制。AI 不能改配置和引用脚本。配置变化后重新确认。", "Runs after writes in this project's sandbox under current network limits. AI can't edit the config or scripts. Review again on change.", "書き込み後に現在の通信制限下で隔離して実行。AI は設定と参照スクリプトを変更できません。設定変更後は再確認します。")),
      btn("skip", L("跳过脚本", "Skip script", "スクリプトを省略")) + btn("enable", L("允许这个版本", "Allow this version", "この版を許可"), "s p"));
    return "";
  }

  const receipts = () => L("查看测试回执", "Test receipt", "テストの実行記録");
  const exit = () => L("返回对话", "Back to conversation", "会話に戻る");
  const ask = () => L("旁问", "Side question", "ちょっと質問");

  const testName = () => L("满员时不再接受报名", "Reject signups when full", "満席になったら申込を締め切る");
  const review = () => L("核对 PR #42 的评论", "Check the comment on PR #42", "PR #42 のコメントを照合");
  const failed = () => L("最后一个名额被两人同时订到。", "Two people could book the last seat.", "最後の 1 席を 2 人が同時に予約できました。");
  const paused = () => L("已暂停，收到的回执仍归原步骤。", "Paused. Late results stay with their original step.", "一時停止中。遅れて届いた結果は元の手順に残ります。");
  const goalCaption = () => L("满员不超卖，验证报名和候补流程。", "No overbooking. Verify signup and waitlist.", "定員超過を防ぎ、申込とキャンセル待ちを確認します。");
  const blockedCopy = () => L("所有分支暂停写入和新委派。可只读查看证据，核对后也不会自动补发。", "Writes and new assignments are frozen across all branches. You can inspect evidence. No automatic resend.", "全分岐で書き込みと新規委任を停止中。証拠は読めます。照合後も自動再送しません。");
  function reconcile() {
    const x = d();
    return decision(review(), hint(L("网络中断时正向 riverside/web 发评论，结果未知。", "The connection dropped while posting to riverside/web. The outcome is unknown.", "riverside/web への投稿中に切断され、結果が分かりません。")) +
      code(L("PR #42 · 14:32 · “请核对最后一个名额。”", "PR #42 · 14:32 · “Please verify the last seat.”", "PR #42 · 14:32 · 「最後の1席を確認してください」")) + hint(blockedCopy()) +
      (x.checked ? status("you", L("已查原请求和缓存，最后记录为 14:31，无法确认送达。请核对目标页面后再选。", "Request log and cached thread checked. The last entry is at 14:31. Verify on the destination before choosing.", "元の記録とキャッシュは 14:31 までで、送信結果は分かりません。投稿先で確認して選んでください。")) : ""),
      btn("check", L("查看原记录", "Inspect record", "元の記録を見る")) +
      (x.checked ? btn("yes", L("已经发生", "It was posted", "投稿済み")) + btn("no", L("没有发生", "It wasn't posted", "未投稿")) : ""));
  }
  function result() {
    const x = d();
    if (x.resolved) return status("ok", x.resolved === "yes" ? L("已记为发过，解除停写。不会再发。", "Marked as posted. Writes unlocked. No resend.", "投稿済みとして記録し、書き込みを再開可能にしました。再送しません。") : L("已记为没发，解除停写。若要补发，需重新发起。", "Marked as not posted. Writes unlocked. A new request is needed to post.", "未投稿として記録し、書き込み制限を解除しました。再投稿には新しい依頼が必要です。"));
    if (x.stopped) return status("", L("已停止。改动和原运行记录都保留。", "Stopped. Changes and original receipts are kept.", "停止しました。変更内容と元の実行記録は残ります。"));
    if (x.denied || x.posterDenied) return status("you", L("已拒绝，没有执行这条命令。", "Declined. This command did not run.", "許可されなかったため、コマンドは実行していません。"));
    if (x.issue) return "";
    if (x.hook) return x.hook === "skip" ? status("", L("脚本未检查。内置检查结果仍可查看。", "Script skipped. Built-in check results are still available.", "スクリプトは未実行です。組み込みチェックの結果は確認できます。"))
      : status("ok", L("3 个文件共用一次检查。修正 1 处后复查通过。", "Checked three files together. Fixed one error and reran the affected check.", "3 ファイルをまとめて確認。1 件修正し、再チェックに合格しました。"));
    if (x.ran) return status("ok", x.ran === "outside" ? L("只覆盖了指定海报，未保存长期规则。", "Replaced only the named poster. No saved rule.", "指定のポスターのみ上書きしました。継続ルールは保存していません。") : L("已执行一次。打开测试回执查看结果。", "Ran once. Open the test receipt for details.", "1 回実行しました。テスト記録で結果を確認できます。"));
    return "";
  }
  function verification() {
    const x = d();
    if (x.test === "pass" && frozen()) return status("ok", L("原测试已通过。评论结果仍需核对。", "Original tests passed. The comment still needs reconciliation.", "元のテストは合格しました。コメントの照合が必要です。"));
    if (x.test === "pass") return status("ok", L("14 项通过，候补用例已复验。", "All 14 passed, including the waitlist retest.", "キャンセル待ちの再テストを含め、14 件が合格しました。")) +
      hint(L("交付版本 web@a31 · 只在本地测试，尚未发布，等待你试用。", "web@a31 · tested locally, not published. Awaiting your review.", "web@a31 · ローカルで確認済み。未公開で、あなたの確認待ちです。"));
    if (x.test === "fail") return status("you", failed()) + (blocked() ? hint(frozen() ? blockedCopy() : x.stopped ? L("已停止，保留原结果。", "Stopped. Original results retained.", "停止済み。元の結果を保持します。") : paused()) : btn("retest", L("返修并复验", "Fix and retest", "修正して再テスト"), "s p"));
    if (x.denied || x.issue === "rule" || x.issue === "sandbox") return hint(L("未执行，测试还没有结果。", "Test not run. No result yet.", "未実行のため、テスト結果はありません。"));
    return btn("receive", L("模拟收到测试结果", "Simulate test reply", "テスト結果の受信を再現"));
  }
  function evidence() {
    const x = d(), test = x.test === "pass" ? "14 passed · exit 0" : x.test === "fail" ? "13 passed · 1 failed · exit 1" : x.issue === "rule" || x.issue === "sandbox" || x.denied ? "—" : "12 / 14";
    return `<div class="c115stack">${hint(name() + " · " + L("计划 v2", "Plan v2", "計画 v2"))}
      ${code(run + "\n" + (x.retested ? "web@a30 · 13 passed · 1 failed · exit 1\n" : "") + (x.retested || x.recover ? "web@a31" : "web@a30") + " · " + test)}
      ${verification()}${hint(L("依赖场次接口 v2。旧负责人的迟到结果留在原记录，不会覆盖本次复验。", "Depends on the sessions API v2. The previous owner's late result stays with the original attempt.", "上映回 API v2 に依存。前任者の遅れた結果は、元の試行のみに残ります。"))}
      ${btn("conversation", exit())}</div>`;
  }
  function aboutChanges() {
    return `<div class="c115stack">${hint(L("计划 v2 · 你改过入场时间，放映时间保持不变。", "Plan v2 · your latest edit keeps showtimes unchanged.", "計画 v2 · ご指定どおり上映時間はそのままです。"))}
      ${code("screenings.ts\nsignup.tsx\nsignup.test.js")}<div class="df"><div class="d">− doors: "19:00", gate: "south"</div><div class="a">+ doors: "18:30", gate: "east"</div><div class="o">  show: "19:00"</div></div>
      ${hint(L("三份文件的磁盘内容和写入回执一致，未重复写入。", "All three files match their write receipts. No repeated writes.", "3 ファイルは書き込み記録と一致し、再書き込みはありません。"))}${btn("conversation", exit())}</div>`;
  }

  // Share the existing 91-2T renderer, task tab and workbench placement. No approval buttons on the board.
  const boardBefore = TB[main];
  const hasData = () => !["loading", "failure", "denied", "empty"].includes(d().load);
  const needsDecision = () => frozen() || (!!d().issue && !d().stopped);
  const currentState = () => {
    const x = d();
    if (x.denied) return "skip";
    if (x.test === "pass") return "ok";
    if (x.test === "fail") return "bad";
    if (x.stopped) return "skip";
    if (x.pause) return "hold";
    return x.issue === "rule" || x.issue === "sandbox" ? "" : "run";
  };
  const changeTitle = () => L("修改场次和入场时间", "Update sessions and door time", "上映回と開場時間を変更");
  const externalTitle = () => L("核对手机布局", "Check the mobile layout", "スマホの表示を確認");
  const decisionName = () => ({
    unknown: review(), outside: L("覆盖项目外的海报", "Replace an external poster", "プロジェクト外のポスターを上書き"),
    hook: L("确认写后脚本", "Review check script", "スクリプトの確認"),
    rule: L("确认测试范围", "Review test scope", "テスト範囲の確認"),
    sandbox: L("确认命令执行", "Review command execution", "コマンドの確認")
  })[d().issue];
  TB[main] = () => {
    if (!active()) return boardBefore();
    const x = d();
    if (!hasData()) return { items: [] };
    return { items: [
      T("c115api", "ok", 0, L("核对入场信息", "Verify entry details", "入場案内の確認")),
      T("c115files", "ok", 3, changeTitle()),
      ...(needsDecision() ? [T("c115ask", "you", 3, decisionName())] : []),
      T("c115test", currentState(), 3, testName()),
      ...(x.follow ? [T("c115external", x.extStopped ? "hold" : "run", 0, externalTitle())] : [])
    ] };
  };
  RECS.c115api = () => hint(L("东门 18:30，放映 19:00。来源为你最后确认的指引。", "East gate 18:30, screening 19:00, from your last approved guide.", "確認済みの案内に基づき、東門開場は 18:30、上映は 19:00 です。")) + btn("conversation", exit());
  RECS.c115test = evidence;
  RECS.c115files = aboutChanges;
  RECS.c115external = () => hint(L("Claude Code · 来源未声明目标，只跟进进展。没有授予控制权。", "Claude Code · no declared goal. Following updates grants no control.", "Claude Code · 目標は未指定です。進捗を追跡しても操作権限は付与されません。")) + btn("external", L("打开原会话", "Open source session", "元のセッションを開く"));
  const boardRender = REG.board.render;
  Object.assign(JA, {
    "Conversation": "会話", "Close": "閉じる", "Path": "経路", "Running": "実行中", "Stop": "停止", "Resume": "再開",
    "Skipped": "スキップ", "skipped": "スキップ", "failed": "失敗", "Failed": "失敗", "checking": "確認中",
    "Checking": "確認中", "Just ask": "質問のみ", "Queue": "順番待ち", "Now": "今すぐ", "Signup page": "申込ページ",
    "Fold or unfold": "折りたたむ、展開する", "Previous": "前へ", "Next": "次へ"
  });
  REG.board.render = id => active() && scope() === main ? hd(id) + `<div class="sc">${BOARD(main)}</div>` : boardRender(id);
  const beforeTB = A.tb;
  A.tb = v => {
    if (!active() || !v.startsWith(main + "|")) return beforeTB(v);
    const id = v.split("|")[1];
    if (id === "c115ask") return conversation(".c115 [data-ask]");
    task(id);
  };
  const focus = selector => $(selector)?.focus({ preventScroll: false });
  function task(id) {
    if (!hasData()) return;
    goSub(main, id);
    const sc = $(".paper[data-id='code:signup'] .ct .sc");
    if (sc) sc.scrollTop = 0;
    focus(`[data-a=vt][data-v="${main}|${id}"]`);
  }
  function conversation(where = "[data-v='receipt']") {
    goSub(main, "");
    focus(where);
  }
  const loadingCopy = () => ({
    loading: L("正在读取原对话的进度…", "Loading this conversation…", "元の会話の進捗を読み込んでいます…"),
    failure: L("任务板读取失败。已有回执保留，尚不能确认最新进度。", "Board unavailable. Receipts are kept. Latest progress unknown.", "タスクを読み込めません。実行記録は残っていますが、最新の進捗は不明です。"),
    denied: L("你已无权查看这段会话。请向项目负责人申请访问。", "Access withdrawn. Ask the project owner for access.", "この会話の閲覧権限がありません。プロジェクト管理者にお問い合わせください。")
  })[d().load];
  const sideQuestion = () => L("名额是写死的吗？", "Is capacity hard-coded?", "定員は固定ですか？");
  const answer = () => L("当前样例的夜场上限是 100，来自 screenings.ts。", "This example limits the evening show to 100 in screenings.ts.", "この例では screenings.ts で夜の回を 100 人に設定しています。");
  function aside() {
    const x = d();
    if (!x.question) return "";
    const question = x.question === true ? sideQuestion() : x.question;
    return `<div class="me ${x.added ? "" : "btw"}">${esc(question)}</div><div class="c115stack">${answer()}
      ${x.added ? hint(L("已带入当前对话。", "Added to this conversation.", "この会話に追加しました。")) : hint(L("只读旁问 · 未记入主对话，原任务继续。", "Read-only question · kept out of the main conversation.", "読み取り専用の質問。元の会話には残らず、作業も中断しません。")) +
        row(btn("dismiss", L("丢弃", "Dismiss", "破棄")) + btn("add", L("带入当前对话", "Add to conversation", "会話に追加")))}</div>`;
  }
  function longRun() {
    const x = d();
    return `<div class="c115stack">${row(`<strong>Goal</strong>${goalCaption()}`)}
      ${x.stopped ? "" : row(hint(x.pause ? paused() : frozen() ? L("正在只读核对", "Read-only checks", "読み取りのみ") : x.test === "pass" ? L("等你试用", "Awaiting review", "確認待ち") : L("交接后沿用原任务和预算", "Same tasks and budget after handoff", "引き継ぎ後も元のタスクと予算を使用")) +
        btn("pause", x.pause ? L("继续", "Resume", "再開") : L("暂停", "Pause", "一時停止")) + btn("stop", L("停止", "Stop", "停止"), "s q"))}</div>`;
  }
  function toolbar() {
    const x = d();
    if (x.load === "denied") return "";
    return `<div class="c115top" data-c115-paused="${d().pause || frozen() || false}">${seg(x.goal ? "goal" : "standard", [["standard", L("标准", "Standard", "標準")], ["goal", "Goal"]], "coding115")}
      ${btn("menu", I("globe") + `<span class="c115label">${netName()}</span>`, "s q", `id="c115net" aria-label="${netName()}" aria-expanded="${S.pop === "at|c115net"}"`)}
      ${ib("chat", ask() + " /btw", "coding115", "ask")}${ib("branch", L("分叉", "Fork", "分岐"), "coding115", "fork")}</div>`;
  }
  const mainBefore = REG[main];
  REG[main] = {
    meta: () => active() ? { t: title(), i: "code", list: "coding", sub: "riverside/web · " + mock(), self: 1, busy: !blocked() } : mainBefore.meta(),
    render(id) {
      if (!active()) return mainBefore.render(id);
      const x = d();
      const head = hd(id, toolbar());
      const view = body => SUB(id, head + `<div class="sc"><div class="th c115">${body}</div></div>`);
      if (x.load === "empty") return view(`<div class="me">${sideQuestion()}</div>${says(3, answer())}${work()}${aside()}${btn("start", L("交办场次选择", "Request a session picker", "上映回の選択を依頼"))}`);
      if (!hasData()) return view(status(x.load === "loading" ? "run" : "you", loadingCopy()) + (x.load === "denied" ? "" : btn("start", x.load === "loading" ? L("模拟读取完成", "Simulate arrival", "読み込み完了を再現") : L("重新读取", "Reload", "再読み込み"), "s", x.load === "loading" ? "data-demo" : "")));
      const summary = x.recover ? L("重启后核对了 3 个文件，内容和写入记录一致。已找回测试回执。", "After restart, all three files match their write receipts. The test result was recovered.", "再起動後に 3 ファイルが書き込み記録と一致することを確認し、テスト結果も復元しました。")
        : L("场次选择已加好，东门改为 18:30 开放。满员时还要核对并发报名。", "The picker is in place. The east gate opens at 18:30. The last seat needs a concurrency check.", "上映回の選択を追加し、東門の開場を 18:30 にしました。残り 1 席への同時申込を確認します。");
      const changes = L("3 个文件", "3 files", "3 ファイル");
      const details = row(btn("changes", I("branch") + changes + "  +53 −7") + btn("receipt", receipts()));
      const preview = x.issue || x.test || x.recover || x.load || x.hook || x.ran || x.denied ? "" :
        `<div class="df"><div class="o">  screenings.ts</div><div class="d">− doors: "19:00", gate: "south"</div><div class="a">+ doors: "18:30", gate: "east"</div><div class="o">  show: "19:00"</div></div>`;
      const nextTask = needsDecision() ? decisionName() : x.stopped || x.test === "pass" || x.denied ? tasks() : testName();
      const compactBoard = btn("board", I("rows") + `<span>${nextTask}</span><span class="sp"></span>` + I("chev"), "s q c115board", `aria-label="${tasks()} · ${nextTask}"`);
      const issue = frozen() ? reconcile() : permission();
      const download = offline() ? status("you", L("断网中，网页和依赖下载已阻止。可用缓存继续本地测试。", "Network blocked. Web access and downloads are off. Local tests can use cached packages.", "通信を遮断中。ウェブ閲覧とダウンロードを停止し、キャッシュでローカルテストを続けられます。"))
        : hint(L("项目沙箱 · 已获准从 npm 下载 date-fns 和 zod，仅供本地使用。", "Project sandbox · permitted to download date-fns and zod from npm for local use.", "隔離環境 · npm から date-fns と zod のダウンロードを許可済み。ローカル利用限定です。"));
      return view(`<div class="me">${subject()}</div>${x.goal ? longRun() : ""}${says(3, x.test === "pass" && !x.recover ? L("已修复最后一个名额可能被占两次的问题。", "Fixed the race for the last seat.", "最後の 1 席が重複予約される問題を修正しました。") : summary)}
        ${preview}
        ${details}${x.noSandbox || x.recover ? "" : download}
        ${needsDecision() ? issue : result()}${x.test && !x.issue && !x.stopped ? verification() : ""}
        ${work()}${aside()}${!isUp("board") ? compactBoard : ""}`);
    }
  };

  const forkBefore = REG[fork];
  REG[fork] = {
    meta: id => active() ? { t: L("另一种做法", "Another approach", "別の方法"), i: "branch", list: "coding", self: 1, sub: L("从报名页第 2 轮分叉", "Fork of signup, turn 2", "申込の第 2 ターンから分岐") } : forkBefore.meta(id),
    render: id => !active() ? forkBefore.render(id) : hd(id) + `<div class="sc"><div class="th c115"><div class="me">${subject()}</div>
      ${says(3, changeTitle())}
      <div class="stop">${I("branch")}${title()} · #2</div>
      ${hint(L("带入历史、记忆和只读计划 v2。未改动文件，Goal 不会自动续跑。", "Includes history, memory and read-only plan v2. Files untouched. Goal won't resume automatically.", "履歴、記憶、読み取り専用の計画 v2 を引き継ぎます。ファイルは変更せず、Goal も自動再開しません。"))}
      ${row(code(run) + (d().projectOff || d().forkOff ? L("断网", "Offline", "オフライン") : netName()))}
      ${d().forkMessages.map(m => `<div class="me">${esc(m)}</div>`).join("")}
      ${btn("return", L("回原对话", "Open original", "元の会話に戻る"))}</div></div>`
  };

  // Use the right-hand blocks already mounted by the workbench, including taps on the preview itself.
  const takeover = () => L("我来用", "Take over", "自分で操作");
  const giveBack = () => L("交还", "Hand back", "操作を戻す");
  const workName = () => L("浏览器", "Browser", "ブラウザ");
  function device(id) {
    const x = d(), desk = id === "pc", q = x[id];
    const body = html => hd(id) + `<div class="sc"><div class="c115 c115stack">${html}</div></div>`;
    if (x.load === "denied") return body(hint(loadingCopy()));
    if (blocked()) return body(hint(frozen() ? blockedCopy() : x.stopped ? L("已停止操作。", "Control stopped.", "操作を停止しました。") : paused()));
    if (desk && !q.granted) return body(q.denied
      ? hint(L("未授予操作权限，电脑没有被操作。", "No control granted. The computer was not used.", "操作は許可されませんでした。パソコンは操作していません。"))
      : decision(L("允许开发者操作「预览」？", "Let the developer use Preview?", "開発者にプレビューの操作を許可しますか？"),
        hint(L("本次只检查报名页截图。切换应用另行确认，随时可接手。", "Inspect this signup screenshot only. Switching apps requires approval. Take over any time.", "申込ページの画像のみ確認します。別のアプリは再確認が必要です。いつでも操作を引き取れます。")),
        btn("pc-deny", L("拒绝", "Decline", "許可しない")) + btn("pc-allow", L("仅本次", "Once", "今回のみ"), "s p")));
    if (!desk && offline()) return body(hint(L("当前已断网，浏览器暂停。恢复联网后再交还。", "Network blocked. Restore network access before handing back.", "通信を遮断中。通信を許可してから操作を戻してください。")));
    const person = q.owner === "you", owner = person ? L("你在操作", "You have control", "あなたが操作中") : (q.owner === "dev" ? dev() : assistant()) + L("正在操作", " has control", "が操作中");
    const nameOf = k => k === "dev" ? dev() : assistant();
    const queue = q.waiting.map(nameOf).join(" → ");
    return body(`<strong>${owner}</strong>${hint(queue ? L("正在等候 · ", "Waiting · ", "待機中 · ") + queue : L("没有人在等", "No one waiting", "待機なし"))}
      ${row((!person ? btn(id + "-take", takeover(), "s p") : q.waiting.length ? btn(id + "-back", giveBack(), "s p") : "") +
        (q.waiting.includes("dev") ? btn(id + "-first", L("开发者优先", "Developer first", "開発者を優先")) + btn(id + "-cancel", L("取消排队", "Leave queue", "待機を解除")) : ""))}
      ${hint(desk ? L("预览 · signup.png", "Preview · signup.png", "プレビュー · signup.png") : "localhost:4310/signup")}
      <button class="box c115stack" data-a="coding115" data-v="${id}-take" aria-label="${takeover()}">
        <strong>${L("河岸放映会", "Riverside screening", "川辺の上映会")}</strong>
        ${hint(L("12 月 19 日 · 东门入场", "Dec 19 · East gate", "12 月 19 日 · 東門から入場"))}
        ${["14:00", "17:00", "19:00"].map((v, i) => `<span class="op">${i === 2 ? I("check") : ""}${v}<span class="sp"></span>${[18, 12, 4][i]}${L(" 个余位", " left", " 席空き")}</span>`).join("")}
        ${hint(person ? L("AI 已暂停", "AI paused", "AI は一時停止中") : L("点画面立即接手", "Tap to take over", "タップして操作を引き取る"))}</button>`);
  }
  for (const id of ["web", "pc"]) {
    const original = REG[id].render;
    REG[id].render = k => active() && scope() === main ? device(k) : original(k);
  }
  const hand = () => L("交接", "Hand over", "引き継ぐ");
  const receiver = key => ({ dev: "Coding", assistant: assistant(), codex: "Codex" })[key];
  const externalBefore = REG.ext, handBefore = REG.handoff;
  const carry = () => [
    L("背景 · 检查报名页", "Context · signup page", "背景 · 申込ページの確認"),
    L("决定 · 保留现有字号", "Decision · keep text size", "決定 · 文字サイズを維持"),
    L("成果 · signup.png", "Output · signup.png", "成果 · signup.png"),
    L("未完 · 390 宽的按钮折行", "Open · wrapped button at 390px", "未完了 · 幅 390 でのボタン折り返し")
  ];
  REG.ext = {
    meta: id => active() ? { t: id === source ? "Claude Code" : "Cursor", i: "term", list: "coding", sub: mock() + " · Riverside", self: 1 } : externalBefore.meta(id),
    render(id) {
      if (!active()) return externalBefore.render(id);
      const x = d(), ctrl = id === source, on = !x.extStopped;
      const stand = x.handed ? L("已由下列接收方接手", "Accepted by", "引き継ぎ先") + " · " + receiver(x.handed) : x.handFailed ? L("接收方未确认。材料保留，尚未交接。", "No acknowledgment. Selection kept. Handoff incomplete.", "引き継ぎ先の応答がありません。選択を保持し、引き継ぎは未完了です。") : "";
      return hd(id) + `<div class="sc"><div class="th c115">
        ${row(`<strong>${ctrl ? "Claude Code" : "Cursor"}</strong><span class="sp"></span>` +
          (ctrl ? btn("extToggle", on ? L("停止", "Stop", "停止") : L("恢复", "Resume", "再開")) : "") +
          (x.handed && ctrl ? "" : btn(ctrl ? "handoff" : "manual", hand())))}
        ${ctrl ? hint(on ? L("外部会话运行中 · 下方输入只发往这个终端。", "Session running · the composer targets this terminal only.", "実行中 · 下の入力はこのターミナルのみに送ります。") : L("已停止，恢复后才能续发。", "Stopped. Resume before sending.", "停止中。再開後に送信できます。")) :
          hint(L("此来源未开放控制。只能预览交接材料并在原工具里继续。", "No control API. Review the handoff and continue in the original tool.", "この提供元は操作に未対応です。引き継ぎ内容を確認し、元のツールで続けてください。"))}
        <div class="me">${externalTitle()}</div>
        ${L("检查了 3 种宽度。390 宽时按钮折成两行。", "Checked three widths. The button wraps at 390px.", "3 種類の幅を確認しました。幅 390 ではボタンが 2 行になります。")}
        ${ctrl ? x.sent.map(m => `<div class="me">${esc(m)}</div>${hint(L("终端已接收", "Terminal acknowledged", "ターミナルが受信しました"))}`).join("") +
          (stand ? status(x.handed ? "ok" : "you", stand) : "") +
          row(btn("follow", x.follow ? L("关闭跟进", "Stop following", "追跡を停止") : L("在任务板跟进", "Follow on task board", "タスクで追跡")) +
          (x.follow ? btn("origin", tasks()) : "") + btn("unsupported", L("查看只读来源", "Read-only source", "読み取り専用の提供元"))) +
          hint(L("跟进只同步进展，不授予控制权限。", "Following shares updates only. It grants no control.", "追跡は進捗の同期のみで、操作権限は付与しません。"))
          : btn("external", L("回到可控制会话", "Back to controllable session", "操作可能なセッションへ"))}
      </div></div>`;
    }
  };
  REG.handoff = {
    meta: () => active() ? { t: hand(), place: "side" } : handBefore.meta(),
    render(id) {
      if (!active()) return handBefore.render(id);
      const x = d(), manual = scope() !== source;
      const ready = x.omit.size < 4;
      return hd(id) + `<div class="sc"><div class="c115 c115stack">
        ${manual ? hint(L("手动交接 · 打开后仍需自己粘贴，不会自动发送。", "Manual handoff. Paste it yourself. Nothing auto-sends.", "手動引き継ぎ。貼り付けは手動で、自動送信しません。")) :
          row(["dev", "assistant", "codex"].map(v => choice(v, receiver(v), x.dest === v)).join("")) +
          (!x.extStopped ? row(choice("sequential", L("先停再接", "Stop first", "停止して引き継ぐ"), !x.parallel) + choice("parallel", L("并行接着做", "In parallel", "並行して進める"), x.parallel)) +
          hint(x.parallel ? L("原会话继续。避免两边同时改同一文件。", "The original keeps running. Avoid overlapping edits.", "元のセッションは実行を継続します。同じファイルの同時編集に注意してください。") : L("等原工具确认停止，再请求接手。", "Wait for the original to stop before requesting handoff.", "元ツールの停止を確認してから引き継ぎます。")) : "")}
        ${carry().map((t, i) => choice("omit" + i, t, !x.omit.has(i))).join("")}
        ${hint(L("只带所选内容，不转交登录或执行权限。", "Selected context only. No sign-in or execution rights transfer.", "選択内容のみ。ログイン情報や実行権限は渡しません。"))}
        ${x.handFailed && !manual ? status("you", L("没有接手回执，原会话状态见左侧。", "No acceptance receipt. Check the source session.", "受け取り記録がありません。元セッションをご確認ください。")) : ""}
        ${row(btn("cancelHand", cancel()) + btn(manual ? "launch" : "transfer", manual ? L("模拟打开原工具", "Simulate opening tool", "元ツールを開くデモ") : hand(), "s p", ready ? "" : "disabled"))}
        ${manual && x.manual ? code(carry().filter((_, i) => !x.omit.has(i)).join("\n")) + hint(L("未连接真实应用或剪贴板。尚未接手。", "No application or clipboard connected. Not accepted.", "実アプリやクリップボードには接続しません。未引き継ぎです。")) : ""}
      </div></div>`;
    }
  };

  const previousFoot = foot, previousSend = send;
  foot = function () {
    previousFoot();
    const s = $("#stt");
    if (s.dataset.a === "coding115") Object.assign(s.dataset, { a: "card", v: "" });
    if (!active() || ![main, source, fork, "ext:cursor"].includes(cur())) return;
    const x = d(), input = $("#say");
    if (cur() === main) {
      const wait = needsDecision();
      const label = !hasData() ? x.load === "empty" ? L("仅问答", "No tasks", "質問のみ") : loadingCopy()
        : wait ? decisionName() : currentState() === "hold" ? paused() : tasks();
      Object.assign(s.dataset, { a: "coding115", v: wait ? "issue" : "board", cap: label, s: wait ? "wait" : currentState() === "run" && hasData() ? "run" : "" });
      s.innerHTML = I(wait ? "clip" : "clock");
      s.setAttribute("aria-label", label);
    }
    input.setAttribute("aria-label", cur() === main && S.when === "btw" ? ask() : meta(cur()).t);
    if (cur() === main && S.when === "btw") input.placeholder = ask() + " /btw";
    if (cur() === source && !x.extStopped) input.placeholder = L("续发给 Claude Code", "Send to Claude Code", "Claude Code に送信");
  };
  send = function (text) {
    if (!active() || ![main, source, fork, "ext:cursor"].includes(cur())) return previousSend(text);
    const x = d(), field = $("#say"), input = (text ?? field.value).trim();
    if (!input) return;
    if (["denied", "loading", "failure"].includes(x.load) || cur() === "ext:cursor" || cur() === source && (x.extStopped || frozen()))
      return toast(L("没有发送，原文留在输入框。", "Not sent. Your draft is still here.", "未送信です。入力内容は残っています。"));
    if (S.att.length || S.sel.length) return toast(L("本演示只发送文字，附件和原文已保留。", "Text-only demo. Attachments and draft kept.", "このデモはテキストのみです。添付と下書きは残ります。"));
    if (cur() === source) x.sent.push(input);
    else if (cur() === fork) x.forkMessages.push(input);
    else if (S.when === "btw" || input === "/btw" || input.startsWith("/btw ")) {
      x.question = input === "/btw" ? true : input.startsWith("/btw ") ? input.slice(5).trim() : input;
      x.added = false;
      if (tc(main)) goSub(main, "");
    } else if (subOf(main)) {
      (S.msgs[subKey(main)] ||= []).push({ me: input, att: [], to: null });
    } else {
      x.messages.push(input);

    }
    field.value = "";
    $("#mn")?.remove();
    Object.assign(S, { when: "now", tag: null, mn: null, pop: null });
    draw();
    const sc = $(".foc .ct .sc");
    if (sc) sc.scrollTop = sc.scrollHeight;
    field.focus();
  };
  const originalCmd = A.cmd;
  A.cmd = v => active() && cur() === main && ["goal", "btw"].includes(v) ? A.coding115(v === "btw" ? "ask" : v) : originalCmd(v);
  document.addEventListener("keydown", e => {
    if (!active() || e.key !== "Escape" || e.isComposing || S.dlg || S.topics) return;
    if (S.pop === "at|c115net") {
      S.pop = null;
      draw();
      focus("#c115net");
    } else if (!S.pop && !S.dsk && !S.mn && !S.conv && !S.p.some(p => p.peek) && !e.target.matches("textarea,input")) {
      if (isUp("handoff")) A.coding115("cancelHand");
      else if (cur() === main && tc(main)) conversation();
      else return;
    } else return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
  function shiftDevice(id, action) {
    const q = d()[id];
    if (id === "pc" && !q.granted) {
      if (action === "allow" && !q.denied) q.granted = true;
      if (action === "deny") q.denied = true;
      return;
    }
    if (action === "take" && q.owner !== "you") { q.waiting.unshift(q.owner); q.owner = "you"; }
    if (action === "first" && q.waiting.includes("dev")) {
      q.waiting = q.waiting.filter(k => k !== "dev");
      if (q.owner !== "you") q.waiting.unshift(q.owner);
      q.owner = "dev";
    }
    if (action === "back") q.owner = q.waiting.shift() || "you";
    if (action === "cancel") q.waiting = q.waiting.filter(k => k !== "dev");
  }
  A.coding115 = (action, el) => {
    if (!active() || el?.isConnected === false) return;
    const x = d(), target = `[data-a="coding115"][data-v="${action}"]`;
    let next = target;
    switch (action) {
      case "start": x.load = ""; if (W() >= 900) lift("board"); next = "[data-v=receipt]"; break;
      case "standard": case "goal": x.goal = action === "goal"; break;
      case "menu": x.showRules = false; S.pop = S.pop ? null : "at|c115net"; next = S.pop ? "#pop button" : "#c115net"; break;
      case "rules": case "network": x.showRules = action === "rules"; next = "#pop button"; break;
      case "projectOff": case "taskOff": x[action] = !x[action]; break;
      case "revoke": x.rule = ""; next = "#pop button"; break;
      case "withdraw":
        x.consent = false; x.settings = false;
        if (x.ran === "sandbox" && !x.test) { x.stopped = true; x.ran = ""; }
        next = "#pop button"; break;
      case "once": case "exact": case "files": x.scope = action; break;
      case "settings": x.settings = true; next = "[data-v=consent]"; break;
      case "consent": x.consent = true; next = "[data-v=deny]"; break;
      case "grant":
        if (!["rule", "outside", "sandbox"].includes(x.issue) || x.issue === "sandbox" && !x.consent || blocked()) return;
        if (x.issue === "rule" && x.scope !== "once") x.rule = x.scope;
        x.ran = x.issue; x.issue = ""; next = "[data-v=receipt]"; break;
      case "deny": x.denied = x.issue !== "outside"; x.posterDenied = x.issue === "outside"; x.issue = ""; next = "[data-v=receipt]"; break;
      case "enable": case "skip": if (blocked()) return; x.hook = action; x.issue = ""; next = "[data-v=receipt]"; break;
      case "check": x.checked = true; next = "[data-v=yes]"; break;
      case "yes": case "no": if (!frozen() || !x.checked) return; x.resolved = action; x.issue = ""; next = "[data-v=receipt]"; break;
      case "pause": x.pause = !x.pause; break;
      case "stop": x.stopped = true; next = "[data-v=receipt]"; break;
      case "issue": return conversation(".c115 [data-ask]");
      case "receipt": return task("c115test");
      case "changes": return task("c115files");
      case "conversation": return conversation();
      case "board":
        if (!hasData()) return;
        if (W() < 900) return task("~");
        lift("board"); next = ".tbb button"; break;
      case "receive": x.test = "fail"; next = "[data-v=retest]"; break;
      case "retest": if (blocked() || x.test !== "fail") return; x.test = "pass"; x.retested = true; next = "[data-v=conversation]"; break;
      case "fork": if (frozen()) return toast(blockedCopy()); x.forkOff = x.taskOff; drop("board"); return open(fork);
      case "ask": S.when = S.when === "btw" ? "now" : "btw"; foot(); return focus("#say");
      case "add": x.added = true; next = "[data-v=ask]"; break;
      case "dismiss": x.question = ""; next = "[data-v=ask]"; break;
      case "return": case "origin": if (W() >= 900) lift("board"); return open(main);
      case "external": drop("board"); return open(source);
      case "unsupported": return open("ext:cursor");
      case "extToggle": x.extStopped = !x.extStopped; break;
      case "follow": x.follow = !x.follow; break;
      case "handoff": case "manual": lift("handoff"); next = ".fc[data-id=handoff] .sc button"; break;
      case "dev": case "assistant": case "codex": x.dest = action; break;
      case "sequential": case "parallel": x.parallel = action === "parallel"; break;
      case "cancelHand": drop("handoff"); next = cur() === source ? "[data-v=handoff]" : "[data-v=manual]"; break;
      case "launch": x.manual = true; break;
      case "transfer":
        if (cur() !== source || x.omit.size >= 4 || x.handed || frozen()) return;
        if (!x.parallel) x.extStopped = true;
        x.handFailed = x.failOnce;
        x.failOnce = false;
        if (x.handFailed) break;
        x.handed = x.dest; drop("handoff"); next = "[data-v=extToggle]"; break;
      default:
        if (action.startsWith("omit")) {
          const i = Number(action.slice(4)); if (x.omit.has(i)) x.omit.delete(i); else x.omit.add(i);
        } else if (action.startsWith("web-") || action.startsWith("pc-")) shiftDevice(...action.split("-"));
    }
    draw();
    focus(next);
  };

  function scene(initial = {}, { id = main, side, menu = false } = {}) {
    tb0();
    const user = { owner: "you", waiting: ["assistant", "dev"] };
    const agent = { owner: "dev", waiting: ["assistant"] };
    F().coding115 = {
      bat: S.bat, messages: [], forkMessages: [], sent: [], omit: new Set(), scope: "once", dest: "dev",
      web: initial.browsing ? agent : user, pc: { owner: "dev", waiting: [], granted: !!initial.desktop }, ...initial
    };
    for (const key of Object.keys(S.msgs)) if (key.startsWith(main + "#c115")) delete S.msgs[key];
    const right = side || (W() >= 900 && hasData() && id === main ? "board" : null);
    const tabs = ["home", main, ...(id !== main ? [id] : [])];
    at([[tabs, id]], { m: "m:signup", side: right, pop: menu ? "at|c115net" : null });
  }
  batch("115-1", () => ({ n: L("Coding 日常 · 模拟", "Everyday Coding · demo", "日常の開発 · デモ"), s: [
    ["coding", L("主路径", "Conversation", "会話"), goalCaption(), () => scene()],
    ["goal", L("Goal 长跑", "Goal run", "Goal 実行"), L("可暂停，已完成的证据留在原处", "Pause and retain evidence", "一時停止しても記録を保持"), () => scene({ goal: true })],
    ["recover", L("重启核对", "Recovery", "再起動"), blockedCopy(), () => scene({ goal: true, issue: "unknown", recover: true, test: "pass" })],
    ["net", L("联网与规则", "Network", "通信"), reach(), () => scene({ rule: "exact" }, { menu: true })],
    ["coding-rule", L("测试范围", "Test scope", "テスト範囲"), ruleName(), () => scene({ issue: "rule" })],
    ["approve-out", L("项目外写入", "Outside write", "範囲外の書き込み"), L("逐条升级", "Once only", "今回のみ"), () => scene({ issue: "outside" })],
    ["approve-box", L("无沙箱", "No sandbox", "隔離なし"), L("知情同意与执行分开", "Consent and execution are separate", "同意と実行は別"), () => scene({ issue: "sandbox", noSandbox: true })],
    ["hooks", L("首次检查", "First check", "初回"), L("首次查看脚本", "Inspect script", "スクリプトを確認"), () => scene({ issue: "hook" })],
    ["coding-hooks-change", L("脚本变更", "Changed script", "変更"), L("先看差异", "Compare revisions", "差分を確認"), () => scene({ issue: "hook", changed: true })],
    ["browser", L("浏览器排队", "Queue", "順番待ち"), workName(), () => scene({}, { side: "web" })],
    ["browser-ai", L("接手浏览器", "Take over", "操作交代"), takeover(), () => scene({ browsing: true }, { side: "web" })],
    ["computer-ask", L("电脑授权", "Computer access", "PC の許可"), L("单次授权", "One-time access", "今回のみ"), () => scene({}, { side: "pc" })],
    ["computer", L("电脑操作", "Computer", "PC の操作"), giveBack(), () => scene({ desktop: true }, { side: "pc" })],
    ["fork", L("分叉", "Fork", "分岐"), L("原对话继续", "Original unaffected", "元の会話を維持"), () => scene({ taskOff: true, forkOff: true }, { id: fork })],
    ["btw", ask(), "/btw", () => scene({ question: true })],
    ["outside", L("外部会话", "External", "外部"), externalTitle(), () => scene({}, { id: source })],
    ["handoff", hand(), L("先停再接或并行", "Stop first or run in parallel", "停止してから、または並行で"), () => scene({}, { id: source, side: "handoff" })],
    ["coding-no-ack", L("交接未应答", "No reply", "応答なし"), hand(), () => scene({ failOnce: true }, { id: source, side: "handoff" })],
    ["coding-readonly", L("只读来源", "Read only", "読み取り専用"), "Cursor", () => scene({}, { id: "ext:cursor" })],
    ["coding-empty", L("仅问答", "No tasks", "質問のみ"), title(), () => scene({ load: "empty" })],
    ["coding-load", L("加载", "Loading", "読み込み"), tasks(), () => scene({ load: "loading" })],
    ["coding-error", L("出错", "Error", "エラー"), tasks(), () => scene({ load: "failure" })],
    ["coding-denied", L("无权限", "No access", "権限なし"), tasks(), () => scene({ load: "denied" })]
  ] }));
})();
