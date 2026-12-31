/* 114-3b 「制作插件」题组：接在「设置 › 评测」里，单独评测、单独计分。一页写完：不开右侧栏，不逐题展开。
   八道题列在一处，每题只写结果和原因；需要本人试用的，在那一行里安装、判定。用词照产品现有词条（通过、未通过、无法判定、题）。数字是示意。 */
const SP = {
  /* 题名、结果、原因 */
  qs: () => [
    [L("每周周报草稿", "Weekly report draft", "週報の下書き"), "try"],
    [L("器材借还与催还", "Equipment loans and reminders", "備品の貸し出しと督促"), "no", L("应新增 1 条待办，插件新增了 2 条。", "The plugin added 2 to-dos. It should have added 1.", "ToDo は1件のはずが、プラグインが2件追加しました。")],
    [L("周末出游排序", "Ranking weekend outings", "週末の行き先の順位付け"), "na", L("模型连续两次没有响应，制作中断。", "The model did not respond twice in a row, so the plugin was not finished.", "モデルが2回続けて応答せず、作成が中断しました。"), "again"],
    [L("单位换算", "Unit converter", "単位換算"), "ok"], [L("报销记录", "Expense log", "経費の記録"), "ok"], [L("出差申请核对", "Travel request check", "出張申請の確認"), "ok"],
    [L("合租水电费分摊", "Splitting shared utility bills", "光熱費の分担計算"), "ok"], [L("药品有效期", "Medicine expiry dates", "薬の使用期限"), "ok"]],
  word: s => ({ ok: L("通过", "Passed", "合格"), no: L("未通过", "Failed", "不合格"), na: L("无法判定", "Unable to grade", "判定不能"), try: L("需要试用", "Needs a trial", "試用が必要"), run: L("评测中", "Running", "評価中"), wait: L("未开始", "Not started", "未開始") }[s]),
  about: () => L("创作台按一句需求制作插件并安装，再由助理用它完成指定任务。任务结果正确才算通过。", "Plugin Studio makes and installs a plugin from one sentence. The assistant then uses it for a set task. A question passes only if the result is correct.", "プラグインスタジオが一文の要望からプラグインを作成してインストールし、アシスタントが指定の作業に使います。結果が正しい場合だけ合格です。"),
};
const spMark = s => s === "try" ? `<span class="st you" aria-hidden="true"></span>` : s === "run" ? `<span class="st run" aria-hidden="true"></span>` : s === "wait" ? `<span style="width:18px"></span>` : evMark(s);
const spRow = (title, state, more = "") => `<div class="rw" style="align-items:flex-start;padding:10px"><span style="width:18px;height:22px;flex:none;display:grid;place-items:center">${spMark(state)}</span>
  <div style="flex:1;min-width:0;line-height:22px"><div>${title}</div>${more ? `<div class="low sm" style="line-height:1.65">${more}</div>` : ""}</div><span class="sm ${state === "no" ? "" : "low"}" style="flex:none;line-height:22px;${state === "no" ? "color:var(--bad)" : ""}">${SP.word(state)}</span></div>`;
/** 需要试用的一题：先写哪几项评测里验证不了，装上以后就在这里判定。 */
const spTry = () => {
  const items = [L("每周五 17:00 自动生成草稿", "A draft is written every Friday at 17:00", "毎週金曜 17:00 に下書きを自動で作成する"), L("点击「复制」后，内容能粘贴到其他应用", "Copied text can be pasted into other apps", "「コピー」した内容をほかのアプリに貼り付けられる")];
  const list = `<ul style="margin:4px 0 0;padding-left:18px">${items.map(item => `<li>${item}</li>`).join("")}</ul>`, step = F().evpt || "", foot = html => `<div class="fx wrap" style="margin-top:10px;gap:8px">${html}</div>`;
  if (step === "ok" || step === "no") return L("由你判定。", "Graded by you.", "あなたが判定しました。");
  return `${step === "in" ? L("插件已安装到「我的工作台」。请试用以下 2 项，再选择结果：", "The plugin is installed in My Workbench. Try these 2 points, then choose a result:", "プラグインを「マイワークベンチ」にインストールしました。次の2項目を試して、結果を選んでください。")
    : L("插件已制作完成。以下 2 项无法在评测中验证，需要你试用后判定：", "The plugin is finished. These 2 points can’t be checked during an evaluation. Try them, then choose a result:", "プラグインは完成しています。次の2項目は評価中に確認できません。試用して判定してください。")}${list}${step === "in"
    ? foot(`${bt(L("判为通过", "Mark as passed", "合格とする"), "set", "evpt=ok", "s")}${bt(L("判为未通过", "Mark as failed", "不合格とする"), "set", "evpt=no", "s")}`)
    : foot(bt(L("安装插件", "Install plugin", "プラグインをインストール"), "evpin", "", "s"))}`;
};
A.evpin = () => { F().evpt = "in"; draw(); toast(L("会先打开安装确认单，确认后安装", "The install sheet opens first. The plugin is installed after you confirm", "先にインストールの確認が開き、確認後にインストールします")); };
const spBlock = () => {
  const mode = F().evp, step = F().evpt || "", judged = step === "ok" || step === "no", head = (button = "") => `<div class="h2" style="margin-top:30px">${L("制作插件", "Making plugins", "プラグインの作成")}<span class="sp"></span>${button}</div>`;
  if (mode === "new") return `${head()}<p class="low" style="margin:0 0 6px;line-height:1.7">${SP.about()}</p><p class="low" style="margin:0 0 14px;line-height:1.7">${L("共 8 题，每题约需 10 分钟至 1 小时。选择「全部题目」时不含这一组。", "8 questions, about 10 minutes to an hour each. Not included in All questions.", "全8問、1問あたり約10分〜1時間。「全問」には含まれません。")}</p>${bt(L("开始评测", "Start", "評価を開始"), "evprun", "", "s")}`;
  if (mode === "run") {
    const order = [3, 4, 1, 5, 0, 2, 6, 7], state = at => at < 2 ? "ok" : at === 2 ? "run" : "wait";
    return `${head()}<div class="box" style="margin-bottom:12px" aria-live="polite"><div class="fx wrap"><span class="b">${L("已完成 2/8 题", "Completed 2 of 8", "8問中2問完了")}</span><span class="low sm">${L("通过 2，未通过 0", "2 passed, 0 failed", "合格 2、不合格 0")}</span><span class="sp"></span>${bt(L("停止", "Stop", "停止"), "set", "evp=done", "s")}</div><div class="bar" style="margin-bottom:0"><i style="width:25%"></i></div></div>
      ${order.map((q, at) => spRow(SP.qs()[q][0], state(at), state(at) === "run" ? L("已用 12 分钟，每题约需 10 分钟至 1 小时", "12 minutes so far. Each takes about 10 minutes to an hour", "12分経過。1問あたり約10分〜1時間") : "")).join("")}
      <p class="low sm" style="margin-top:8px">${L("上次评测：昨天 16:05，通过 5/8 题", "Last run: yesterday at 16:05, 5 of 8 passed", "前回の評価：昨日 16:05、8問中5問合格")}</p>`;
  }
  const passed = step === "ok" ? 6 : 5, failed = step === "no" ? 2 : 1;
  const rest = [...judged ? [] : [L("1 题需要试用", "1 needs a trial", "1問は試用が必要")], L(`${failed} 题未通过`, `${failed} failed`, `${failed}問は不合格`), L("1 题无法判定", "1 unable to grade", "1問は判定不能")];
  return `${head(bt(L("再次评测", "Run again", "再評価"), "evprun", "", "s q"))}
    <div class="fx wrap" style="margin:0 0 4px;gap:4px 14px;align-items:baseline"><span class="num" style="font-size:22px;font-weight:600">${L(`通过 ${passed}/8 题`, `${passed} of 8 passed`, `8問中${passed}問合格`)}</span>${rest.map(some => `<span class="low">${some}</span>`).join("")}</div>
    <p class="low sm" style="margin:0 0 10px">${L("昨天 16:05 开始 · 默认模型 · 平均每题 26 分钟，返工 1.4 次", "Started yesterday at 16:05 · Default model · 26 minutes and 1.4 rounds of rework per question on average", "昨日 16:05 開始 · 既定モデル · 1問平均26分、手直し1.4回")}</p>
    ${SP.qs().map(([title, state, why, again], i) => i ? spRow(title, state, again ? `${why}<div style="margin-top:10px">${bt(L("重新评测此题", "Run this question again", "この問題を再評価"), "evprun", "", "s")}</div>` : why) : spRow(title, judged ? step : state, spTry())).join("")}`;
};
A.evprun = () => { F().evp = "run"; F().evpt = ""; draw(); };
{
  const page = SET.eval;
  /** 题组表照产品现有词条写，好看清这一组接在哪里。 */
  const around = () => {
    const rows = [[L("拆分任务", "Splitting work", "作業の分け方"), L("闲聊不建任务，复杂工作拆成多项", "Skip task creation for small talk and split complex work into tasks.", "雑談ではタスクを作らず、複雑な作業は複数のタスクに分ける"), "22 / 24"], [L("找对工具", "Finding the right tool", "ツールの選び方"), L("选择合适的工具，并核对执行结果", "Choose the right tool and check its result.", "適切なツールを選び、実行結果を確かめる"), "15 / 18"], [L("结果有依据", "Results with evidence", "根拠のある結果"), L("根据实际执行结果确认是否完成", "Verify completion against the actual results.", "実行結果に基づいて完了を確認する"), "14 / 16"]];
    return `<div class="tw"><table class="tb"><thead><tr><th>${L("题组", "Set", "問題セット")}</th><th class="ra">${L("通过", "Passed", "合格")}</th></tr></thead><tbody>${rows.map(([t, d, n]) => `<tr><td><span class="b">${t}</span><div class="low xs">${d}</div></td><td class="ra num">${n}</td></tr>`).join("")}</tbody></table></div>`;
  };
  SET.eval = () => F().evp ? `${around()}${spBlock()}` : page();
}
{ const at = BATCHES.findIndex(x => x.b === "63-2"), go = (evp, evpt = "") => () => { Object.assign(F(), { ev: "", evp, evpt }); one("set:eval"); setTimeout(() => $$(".pn.foc .h2").find(x => x.textContent.startsWith(L("制作插件", "Making plugins", "プラグインの作成")))?.scrollIntoView({ block: "start" }), 60); };
  // 别的批次打开评测页时，仍是它们自己那一版。
  for (const batch of BATCHES.filter(x => x.b === "63-2")) { const made = batch.f; batch.f = () => { const given = made(); return { ...given, s: given.s.map(([id, name, note, open]) => [id, name, note, () => { F().evp = ""; open(); }]) }; }; }
  BATCHES.splice(at + 1, 0, { b: "114-3b", f: () => ({ n: L("评测：制作插件", "Testing: making plugins", "評価：プラグインの作成"), s: [
    ["evst", L("评测结果", "Results", "評価結果"), L("八道题列在一处，未通过的写明原因", "All eight questions in one list, with a reason for each that did not pass", "全8問を1か所に並べ、合格でないものには理由を書く"), go("done")],
    ["evst-try", L("安装后判定", "Grade after installing", "インストール後に判定"), L("安装后就在这一行判定，结果随即更新", "Grade it in the same row. The result updates at once", "同じ行で判定し、結果はすぐに更新される"), go("done", "in")],
    ["evst-run", L("评测中", "Running", "評価中"), L("显示进度和正在评测的题，可随时停止", "Shows progress and the current question. Stop at any time", "進み具合と評価中の問題を示す。いつでも停止できる"), go("run")],
    ["evst-none", L("尚未评测", "Not run yet", "未実行"), L("说明评测什么、需要多久", "Says what is tested and how long it takes", "評価の内容と所要時間を示す"), go("new")]] }) }); }
