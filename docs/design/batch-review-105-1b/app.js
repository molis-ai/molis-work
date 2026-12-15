// 105-1b · Several approvals from one turn: choose each, submit once, settle each on its own. And where a project's command tier
// (谨慎 / 高效工作区) is switched. A clickable specimen for the person to decide (development-workflow §5).
// Drawn with the product's own stylesheets (../kit/dist/workbench.css and settings.css) and the catalog's real renderers
// (window.mwKit from ../kit/kit.js). The conversation frame around the list is sketched. Every file, command, time and result is
// sample data; nothing is sent, run, written or deleted. Timers stand in for saving and running.
(() => {
  "use strict";
  const K = window.mwKit;
  const app = document.getElementById("app");
  const KEY = "molis-proto.batch-review-105-1b.v1";
  const LANGS = ["zh", "en", "ja"];
  const HTML_LANG = { zh: "zh-CN", en: "en", ja: "ja" };

  // ---------- Words: [中文, English, 日本語]. Product words reuse the workbench dictionary where it already has them. ----------
  const W = {
    // prototype strip
    "p.title": ["105-1b 定样", "105-1b specimen", "105-1b 試作"],
    "p.region": ["原型控制（不是产品界面）", "Prototype controls (not product UI)", "試作用の操作（製品 UI ではありません）"],
    "p.topic": ["话题", "Topic", "論点"],
    "p.t.batch": ["① 多项待批", "① Batch", "① 複数承認"],
    "p.t.tier": ["② 命令档位", "② Command tier", "② 実行モード"],
    "p.scheme": ["方案", "Option", "案"],
    "p.state": ["状态", "State", "状態"],
    "p.width": ["宽度", "Width", "幅"],
    "p.fit": ["适应", "Fit", "合わせる"],
    "p.lang": ["语言", "Language", "言語"],
    "p.theme": ["外观", "Theme", "外観"],
    "p.light": ["浅色", "Light", "ライト"],
    "p.dark": ["深色", "Dark", "ダーク"],
    "p.marks": ["标出组件板新增", "Mark new catalog parts", "カタログ新規部品を表示"],
    "p.reset": ["从头再来", "Start over", "最初から"],
    "p.rec": ["推荐", "Recommended", "推奨"],
    "s.D": ["D 一次一张卡，选完翻下一张", "D One card at a time", "D 1 枚ずつ答えて次へ"],
    "n.D": ["一次只看一项：标题是操作和目标，下面是范围、选项和「其他」输入行；选一个自动翻到下一张，‹ › 回看改选，「稍后处理」留着待批；都过一遍后在汇总卡一次提交。示例（批 2、跳 1、稍后 1）：4 次选择 + 1 次提交。", "One item at a time: the action and target as the heading, then its scope, the options and an Other line. Choosing moves to the next card; ‹ › go back to change; Decide later leaves it pending. A summary card submits once. Example (approve 2, skip 1, later 1): 4 choices + 1 submit.", "1 件ずつ表示：見出しは操作と対象、その下に範囲・選択肢・「その他」の入力行。選ぶと次のカードへ進み、‹ › で戻って変更、「あとで決める」は保留のまま。最後の集計カードで 1 回だけ送信。例（承認 2・スキップ 1・あとで 1）：選択 4 回 + 送信 1 回。"],
    "s.A": ["A 每行选择，底部一次提交", "A Choose per row, submit once", "A 行ごとに選び、まとめて送信"],
    "s.B": ["B 勾选后「批准 / 跳过所选」", "B Select, then approve or skip", "B 選んでから承認／スキップ"],
    "s.C": ["C 逐行即时按钮 + 安全项快捷", "C Per-row buttons + safe shortcut", "C 行ごとに即時 + 安全な項目の一括"],
    "s.P1": ["甲 空间配置里的分段开关", "1 A switch in space settings", "1 スペース設定のスイッチ"],
    "s.P2": ["乙 审批卡上就地开启", "2 Turn on from the approval card", "2 承認カードからその場でオン"],
    "n.A": ["每行在「批准 / 跳过」里选一个，没选的留着；底部汇总，一次提交。示例（批 3、跳 1）：4 次选择 + 1 次提交。", "Pick Approve or Skip on each row; unchosen rows stay pending. One summary bar, one submit. Example (approve 3, skip 1): 4 choices + 1 submit.", "各行で「承認／スキップ」を選び、選ばない行は保留。下部で集計し 1 回で送信。例（承認 3・スキップ 1）：選択 4 回 + 送信 1 回。"],
    "n.B": ["先勾选，再对整组点「批准所选」或「跳过所选」，每点一次就提交一次。示例：勾 4 次 + 提交 2 次。", "Select rows, then press Approve selected or Skip selected; each press submits. Example: 4 checks + 2 submits.", "行を選んでから「選択を承認」か「選択をスキップ」。押すたびに送信。例：選択 4 回 + 送信 2 回。"],
    "n.C": ["保留今天每行的即时按钮；顶部再给一个只批「沙箱内、不联网、不删除」项的快捷。示例：3 次点击，3 次提交。", "Keep today's per-row buttons, plus one shortcut that approves only sandboxed, offline, non-deleting items. Example: 3 clicks, 3 submits.", "今の行ごとの即時ボタンを残し、「サンドボックス内・通信なし・削除なし」だけを承認する一括を追加。例：3 回クリック、3 回送信。"],
    "n.P1": ["在 空间配置 › 权限与放行 顶部放「命令执行」分段开关；开启、改回、看沙箱是否可用都在这一处。", "A “Running commands” switch at the top of Space settings › Permissions: turn on, switch back and see whether the sandbox works, all in one place.", "スペース設定 › 権限と許可 の先頭に「コマンドの実行」スイッチ。オン・戻す・サンドボックスの状態をここで確認。"],
    "n.P2": ["审批卡上出现一行入口，看过说明后就地开启；改回在自动执行的记录行上，也能在 权限与放行 里撤销。", "A one-line offer on the approval card turns it on in place after an explanation; switch back from the auto-run record or revoke it in Permissions.", "承認カードの 1 行の入口から、説明を読んでその場でオン。戻すのは自動実行の記録行か「権限と許可」から。"],
    // states
    "st.initial": ["初始", "Initial", "初期"],
    "st.first": ["第一张", "First card", "最初のカード"],
    "st.mid": ["翻到中间（已选 2 张）", "Midway (2 chosen)", "途中（2 件選択済み）"],
    "st.summary": ["汇总卡", "Summary card", "集計カード"],
    "st.single": ["只有 1 项", "Only one item", "1 件のみ"],
    "st.partial": ["选了一部分", "Partly chosen", "一部を選択"],
    "st.submitting": ["提交中", "Submitting", "送信中"],
    "st.returned": ["一项被退回（内容变了）", "One returned (changed)", "1 件差し戻し（内容変更）"],
    "st.after": ["提交后", "After submitting", "送信後"],
    "st.cautious": ["谨慎（现在的默认）", "Cautious (today's default)", "慎重（現在の既定）"],
    "st.workspace": ["已改为高效工作区", "Efficient workspace on", "効率ワークスペースに変更済み"],
    "st.nosandbox": ["本机没有可用沙箱", "No sandbox on this computer", "この端末にサンドボックスなし"],
    "st.offer": ["卡上出现入口", "Offer on the card", "カードに入口"],
    "st.confirm": ["打开说明", "Explanation open", "説明を表示"],
    "st.enabled": ["开启后", "After turning on", "オンにした後"],
    "st.next": ["下一轮：自动执行的记录", "Next turn: what ran by itself", "次のターン：自動実行の記録"],
    // frame
    "f.tag": ["原型 · 示例数据，不连任何服务", "Prototype · sample data, nothing is sent", "試作 · サンプルデータ、送信なし"],
    "f.tag.short": ["原型", "Prototype", "試作"],
    "f.project": ["表格解析器", "Sheet parser", "シートパーサー"],
    "f.convo": ["修复日期解析", "Fix date parsing", "日付解析の修正"],
    "f.user": ["带时区的日期那几行解析错了，帮我修一下，再跑一下测试。", "Rows with a time zone are parsed wrong. Please fix it and run the tests.", "タイムゾーン付きの日付の行が正しく解析されません。修正してテストも実行してください。"],
    "f.ai": ["改好了 parseDate：带时区的日期先换算成 UTC。接下来要跑解析器的测试；新代码用到 zod，需要装上；旧的缓存目录已经不用了，可以删掉。下面几项等你决定。", "parseDate now converts dates with a time zone to UTC. Next: run the parser tests, install zod (the new code uses it) and delete the old cache folder, which is no longer used. The items below need your decision.", "parseDate を修正し、タイムゾーン付きの日付は UTC に変換するようにしました。続けてパーサーのテストを実行し、新しいコードで使う zod をインストールし、使われなくなった古いキャッシュフォルダーを削除します。以下の項目を判断してください。"],
    "f.user2": ["把 tokenizer 的测试也跑一下，再看看 lint。", "Run the tokenizer tests too, and check lint.", "tokenizer のテストと lint も確認してください。"],
    "f.ai2": ["tokenizer 的 9 项测试都通过了，lint 也没有问题。这一轮没有要你决定的事。", "All 9 tokenizer tests pass and lint is clean. Nothing from this turn needs you.", "tokenizer のテスト 9 件はすべて成功し、lint も問題ありません。このターンで判断が必要なものはありません。"],
    "f.compose": ["继续说点什么…（原型不发送）", "Reply… (prototype, not sent)", "返信…（試作のため送信されません）"],
    "f.send": ["发送", "Send", "送信"],
    // batch
    "b.title": ["这一轮等你处理 {n} 项", "{n} items from this turn need you", "このターンで {n} 件の判断が必要です"],
    "b.title.one": ["这一轮等你处理 1 项", "1 item from this turn needs you", "このターンで 1 件の判断が必要です"],
    "b.title.done": ["这一轮的 {n} 项", "This turn's {n} items", "このターンの {n} 件"],
    "b.workperm": ["工作权限", "Work permissions", "ワーク権限"],
    "b.list": ["待你决定的操作", "Operations awaiting you", "判断待ちの操作"],
    "op.edit": ["修改", "Edit", "編集"],
    "op.run": ["运行", "Run", "実行"],
    "op.delete": ["删除", "Delete", "削除"],
    "c.inproject": ["项目文件夹内", "In project folder", "プロジェクトフォルダー内"],
    "c.sandbox": ["系统沙箱内", "In system sandbox", "サンドボックス内"],
    "c.nonet": ["不联网", "No network", "通信なし"],
    "c.net": ["要联网", "Needs network", "通信が必要"],
    "c.once": ["只能批这一次", "This time only", "今回のみ"],
    "c.delete": ["214 个文件 · 不能撤销", "214 files · can't undo", "214 ファイル · 元に戻せません"],
    "m.diff": ["查看改动", "View changes", "変更を表示"],
    "m.bounds": ["执行边界", "Execution bounds", "実行境界"],
    "m.files": ["查看要删的文件", "View files", "削除するファイル"],
    "m.gap": ["⋯ {count} 行未变", "⋯ Unchanged lines: {count}", "⋯ 変更なし{count}行"],
    "m.record": ["执行记录", "Record", "実行記録"],
    "ch.approve": ["批准", "Approve", "承認"],
    "ch.skip": ["跳过", "Skip", "スキップ"],
    "ch.group": ["对「{target}」的决定", "Decision on {target}", "「{target}」の判断"],
    "sx.pending": ["等你决定", "Pending", "判断待ち"],
    "sx.chosen": ["已选", "Chosen", "選択済み"],
    "sx.saving": ["正在保存", "Saving", "保存中"],
    "sx.running": ["正在执行", "Running", "実行中"],
    "sx.written": ["已写入", "Written", "書き込み済み"],
    "sx.executed": ["已执行", "Executed", "実行済み"],
    "sx.deleted": ["已删除", "Deleted", "削除済み"],
    "sx.skipped": ["已跳过", "Skipped", "スキップ済み"],
    "sx.verify": ["结果待核对", "Result unconfirmed", "結果未確認"],
    "sx.changed": ["内容变了", "Changed", "内容が変更"],
    "sx.checking": ["正在核对", "Checking", "確認中"],
    "r.remember": ["同样的命令长期允许，以后不再询问", "Always allow this exact command", "同じコマンドを今後ずっと許可"],
    "r.note.label": ["给 AI 的话（可选）", "Note to AI (optional)", "AI へのメモ（任意）"],
    "r.note.ph": ["想让 AI 怎么做？可以不写，会和「跳过」一起交给 AI", "What should AI do instead? Optional; sent with the skip", "代わりにどうしてほしいですか？任意。スキップと一緒に AI に伝わります"],
    "r.danger": ["选了批准：会删除 214 个文件，不能撤销。", "Approve chosen: 214 files will be deleted. This can't be undone.", "承認を選択：214 個のファイルが削除され、元に戻せません。"],
    "r.changed": ["你看的时候 AI 改了这条命令。刚才的选择没有套到新内容上，请重看。", "AI changed this command while you were looking. Your earlier choice wasn't applied to the new version. Please review it again.", "確認中に AI がこのコマンドを変更しました。先ほどの選択は新しい内容には適用されていません。もう一度確認してください。"],
    "r.was": ["原来", "Before", "変更前"],
    "r.now": ["现在", "Now", "現在"],
    "r.verify": ["已派出，但没收到执行结果。不会自动重发。", "Sent, but no result came back. It won't be sent again on its own.", "送信しましたが、実行結果が届いていません。自動では再送しません。"],
    "r.verify.btn": ["核对实际结果", "Check what actually happened", "実際の結果を確認"],
    "r.verified": ["已核对：zod 3.23.8 已装上。", "Checked: zod 3.23.8 is installed.", "確認済み：zod 3.23.8 がインストールされています。"],
    "r.skipped": ["这次没有执行，AI 已经知道。以后再提出时仍会问你。", "Not run this time, and AI knows. You'll be asked again if it comes up later.", "今回は実行していません。AI には伝わっています。今後また提案されたときは改めて確認します。"],
    "r.rec.edit": ["本人决定 · 14:32 · 第 3 版提案 · 写入 1 个文件", "Your decision · 14:32 · proposal v3 · 1 file written", "本人の判断 · 14:32 · 提案 v3 · 1 ファイル書き込み"],
    "r.rec.test": ["本人决定 · 14:36 · 第 2 版提案 · 退出码 0 · 18 项通过", "Your decision · 14:36 · proposal v2 · exit 0 · 18 passed", "本人の判断 · 14:36 · 提案 v2 · 終了コード 0 · 18 件成功"],
    "r.rec.install": ["本人决定 · 14:32 · 只批这一次 · 14:35 核对：已装上", "Your decision · 14:32 · once · checked 14:35: installed", "本人の判断 · 14:32 · 今回のみ · 14:35 確認：インストール済み"],
    "r.rec.delete": ["本人决定 · 14:32 · 删除 214 个文件", "Your decision · 14:32 · 214 files deleted", "本人の判断 · 14:32 · 214 ファイル削除"],
    "r.remembered": ["以后同样的命令不再问；可在 权限与放行 撤销。", "This exact command won't ask again; revoke it in Permissions.", "同じコマンドは今後確認しません。「権限と許可」で取り消せます。"],
    "b.none": ["逐项选「批准」或「跳过」，没选的先留着", "Choose Approve or Skip for each. Unchosen items stay pending.", "項目ごとに「承認」か「スキップ」を選びます。選ばない項目は保留です"],
    "b.sum.a": ["批准 {n}", "Approve {n}", "承認 {n}"],
    "b.sum.s": ["跳过 {n}", "Skip {n}", "スキップ {n}"],
    "b.sum.l": ["留着 {n}", "Later {n}", "保留 {n}"],
    "b.sum.del": ["含删除", "Includes a deletion", "削除を含む"],
    "b.submit": ["提交 {n} 项", "Submit {n}", "{n} 件を送信"],
    "b.submit0": ["提交", "Submit", "送信"],
    "b.saved.one": ["已保存 1 项决定。", "Saved 1 decision.", "1 件の判断を保存しました。"],
    "b.saving.one": ["正在保存 1 项决定…", "Saving 1 decision…", "1 件の判断を保存中…"],
    "b.saving": ["正在保存 {n} 项决定…", "Saving {n} decisions…", "{n} 件の判断を保存中…"],
    "b.clear": ["清除选择", "Clear choices", "選択を解除"],
    "b.saved": ["已保存 {n} 项决定。", "Saved {n} decisions.", "{n} 件の判断を保存しました。"],
    "b.returned": ["{n} 项内容变了，退回给你重看。", "{n} changed and came back to you.", "{n} 件は内容が変わったため差し戻されました。"],
    "b.alldone": ["这一轮的项都处理完了。", "Everything from this turn is handled.", "このターンの項目はすべて処理しました。"],
    "b.skipnote": ["「跳过」只管这一次。要收回已经长期允许的命令，去", "Skip only affects this time. To withdraw a command you always allow, revoke it in", "「スキップ」は今回だけです。常に許可したコマンドは"],
    "b.skipnote.end": ["里撤销。", ".", "で取り消せます。"],
    "b.perm": ["权限与放行", "Permissions", "権限と許可"],
    "k.move": ["换一项", "Move", "移動"],
    "k.approve": ["批准", "Approve", "承認"],
    "k.skip": ["跳过", "Skip", "スキップ"],
    "k.submit": ["提交", "Submit", "送信"],
    "k.select": ["选中", "Select", "選択"],
    "k.label": ["键盘", "Keyboard", "キーボード"],
    "B.hint": ["勾选要处理的项，再一起批准或跳过。", "Select items, then approve or skip them together.", "項目を選んで、まとめて承認またはスキップします。"],
    "B.all": ["全选", "Select all", "すべて選択"],
    "B.row": ["选择「{target}」", "Select {target}", "「{target}」を選択"],
    "B.count": ["已选 {n} 项", "{n} selected", "{n} 件を選択中"],
    "B.net": ["含要联网的", "Includes network", "通信を含む"],
    "B.approve": ["批准所选", "Approve selected", "選択を承認"],
    "B.approve.del": ["批准所选（含删除）", "Approve selected (incl. deletion)", "選択を承認（削除を含む）"],
    "B.skip": ["跳过所选", "Skip selected", "選択をスキップ"],
    "B.clear": ["取消选择", "Clear selection", "選択を解除"],
    "B.bar": ["对所选的操作", "Actions on the selection", "選択した項目の操作"],
    "C.quick": ["批准 {n} 项沙箱内的操作", "Approve {n} sandboxed items", "サンドボックス内の {n} 件を承認"],
    "d.opt.approve": ["批准", "Approve", "承認"],
    "d.opt.approve.del": ["批准删除", "Approve deletion", "削除を承認"],
    "d.opt.always": ["批准，以后同样的命令不再问", "Approve, and don't ask again for this exact command", "承認し、同じコマンドは今後確認しない"],
    "d.opt.skip": ["跳过这次", "Skip this time", "今回は実行しない"],
    "d.desc.edit": ["把这处改动（+3 −2）写进 src/parser.ts", "Write this change (+3 −2) to src/parser.ts", "この変更（+3 −2）を src/parser.ts に書き込みます"],
    "d.desc.test": ["在系统沙箱里运行：只写项目文件夹，不联网", "Runs in the system sandbox: writes only the project folder, no network", "システムサンドボックス内で実行：書き込みはプロジェクトフォルダーのみ、通信なし"],
    "d.desc.always": ["以后完全相同的命令不再问你；可在 权限与放行 里撤销", "This exact command won't ask again; revoke it any time in Permissions", "まったく同じコマンドは今後確認しません。「権限と許可」でいつでも取り消せます"],
    "d.desc.install": ["只批这一次，不会记住。会联网到 registry.npmjs.org，并写 node_modules 和锁文件", "This time only; it won't be remembered. Reaches registry.npmjs.org and writes node_modules and the lockfile", "今回のみ有効で、記憶されません。registry.npmjs.org に接続し、node_modules とロックファイルに書き込みます"],
    "d.desc.delete": ["删除 tmp/old-cache/ 里的 214 个文件（38 MB）。不在 Git 里，删了找不回", "Deletes 214 files (38 MB) in tmp/old-cache/. They aren't in Git and can't be recovered", "tmp/old-cache/ の 214 ファイル（38 MB）を削除します。Git 管理外のため復元できません"],
    "d.desc.skip": ["这次不执行，AI 会知道；以后再提出时仍会问你", "Not run this time, and AI knows. You'll be asked again if it comes up later", "今回は実行しません。AI には伝わり、今後また提案されたときは改めて確認します"],
    "d.other.label": ["其他：写给 AI 的话", "Other: a note to AI", "その他：AI へのメモ"],
    "d.other.ph": ["其他：写给 AI 的话（写了就不执行这一项）", "Other: a note to AI (this item won't run)", "その他：AI へのメモ（この項目は実行しません）"],
    "d.other.send": ["不执行，把这句话交给 AI", "Don't run; send this note to AI", "実行せず、このメモを AI に渡す"],
    "d.later": ["稍后处理", "Decide later", "あとで決める"],
    "d.later.title": ["这一项先不处理，留着待批", "Leave this one pending for now", "この項目は保留のままにします"],
    "d.prev": ["上一项", "Previous item", "前の項目"],
    "d.next": ["下一项", "Next item", "次の項目"],
    "d.page": ["{i} / {n}", "{i} of {n}", "{i} / {n}"],
    "d.pager": ["翻看待批的项", "Browse the items", "項目をめくる"],
    "d.pip": ["第 {i} 项：{state}", "Item {i}: {state}", "{i} 件目：{state}"],
    "d.state.none": ["还没选", "Not chosen", "未選択"],
    "d.state.approve": ["批准", "Approve", "承認"],
    "d.state.always": ["批准并长期允许", "Approve and always allow", "承認・今後も許可"],
    "d.state.skip": ["跳过这次", "Skip this time", "今回は実行しない"],
    "d.state.note": ["跳过并留话", "Skip with a note", "メモ付きで実行しない"],
    "d.state.later": ["稍后", "Later", "あとで"],
    "d.state.changed": ["内容变了，等你重看", "Changed; needs another look", "内容が変更、再確認待ち"],
    "d.current": ["当前选择：{choice}。可以改。", "Current choice: {choice}. You can change it.", "現在の選択：{choice}。変更できます。"],
    "d.collapse": ["收起", "Collapse", "折りたたむ"],
    "d.expand": ["展开", "Expand", "展開"],
    "d.chosen": ["已选 {n}", "{n} chosen", "{n} 件選択済み"],
    "d.sum.title": ["这一轮的项都过了一遍", "You've been through every item", "すべての項目を確認しました"],
    "d.sum.hint": ["点一行可以回去改。「稍后」的项不提交，留着待批。", "Select a row to change it. Items set to Later aren't submitted and stay pending.", "行を選ぶと戻って変更できます。「あとで」の項目は送信されず、保留のままです。"],
    "d.sum.l": ["稍后 {n}", "Later {n}", "あとで {n}"],
    "d.sum.none": ["都留到稍后了，没有要提交的。", "Everything is set to Later; nothing to submit.", "すべて「あとで」のため、送信するものはありません。"],
    "d.back": ["返回", "Back", "戻る"],
    "d.sample.note": ["先别装 zod，用项目里现成的校验写法。", "Don't install zod yet; use the validation code the project already has.", "zod はまだ入れず、プロジェクトにある既存の検証コードを使ってください。"],
    "d.yournote": ["你的话：", "Your note: ", "あなたのメモ："],
    "k.options": ["选项", "Options", "選択肢"],
    "k.confirm": ["确定", "Confirm", "決定"],
    "k.page": ["翻页", "Page", "ページ"],
    "k.collapse": ["收起", "Collapse", "折りたたむ"],
    "new.deck": ["组件板新增 · 逐项提问卡（选项行、其他、翻页）", "New · one-at-a-time card (options, Other, pager)", "新規 · 1 件ずつのカード（選択肢・その他・ページ送り）"],
    "new.sum": ["组件板新增 · 汇总卡", "New · summary card", "新規 · 集計カード"],
    "C.quick.one": ["批准 1 项沙箱内的操作", "Approve 1 sandboxed item", "サンドボックス内の 1 件を承認"],
    "C.cap": ["只含不联网、不出项目文件夹、不删除的：{list}", "Only items with no network, no writes outside the project and no deletion: {list}", "通信なし・プロジェクト外への書き込みなし・削除なしの項目のみ：{list}"],
    "C.none": ["没有可以一起批准的沙箱内操作。", "No sandboxed items to approve together.", "まとめて承認できるサンドボックス内の項目はありません。"],
    "C.approve": ["批准这一次", "Approve once", "今回のみ承認"],
    "C.skip": ["跳过", "Skip", "スキップ"],
    // bounds
    "bd.dir": ["运行目录", "Run directory", "実行フォルダ"],
    "bd.root": ["项目目录根路径", "project folder root", "プロジェクトフォルダのルート"],
    "bd.timeout": ["超时", "Timeout", "タイムアウト"],
    "bd.2min": ["2 分钟", "2 minutes", "2 分"],
    "bd.env": ["继承的环境变量", "Inherited environment variables", "引き継ぐ環境変数"],
    "bd.scope": ["执行范围", "Execution scope", "実行範囲"],
    "bd.within": ["按本轮允许范围运行", "Within this turn’s allowed scope", "このターンの許可範囲内で実行"],
    "bd.once": ["超出本轮默认范围，额外申请访问下面的路径和网络；批准仅对本次操作生效", "Requests the paths and network access below, beyond this turn’s default scope. Approval applies only to this operation.", "既定範囲を超え下記のパスと通信へのアクセスを申請しています（承認は今回限り）。"],
    "bd.asks": ["这条命令还点名要（只批这一次，不会记住）：", "The command also requests the access below. Approval applies only to this run.", "このコマンドは以下のアクセスも求めています（今回のみ有効で記憶されません）："],
    "bd.network": ["联网", "Network", "ネットワーク"],
    "bd.net.text": ["访问 registry.npmjs.org 下载依赖", "Reach registry.npmjs.org to download packages", "registry.npmjs.org からパッケージをダウンロード"],
    "bd.write": ["读写", "Read and write", "読み書き"],
    "bd.more": ["还有 211 个文件", "211 more files", "ほか 211 ファイル"],
    "bd.size": ["共 38 MB，不在 Git 里，删了找不回", "38 MB in all, not in Git, can't be recovered", "合計 38 MB、Git 管理外のため復元できません"],
    "proto.changed": ["原型模拟：提交时 AI 改了这条命令", "Simulated: AI changed this command on submit", "試作の模擬：送信時に AI がコマンドを変更"],
    "proto.lost": ["原型模拟：执行结果没送回来", "Simulated: the result never came back", "試作の模擬：実行結果が届かない"],
    // tier · shared facts
    "tier.cautious": ["谨慎", "Cautious", "慎重"],
    "tier.workspace": ["高效工作区", "Efficient workspace", "効率ワークスペース"],
    "tier.section": ["命令执行", "Running commands", "コマンドの実行"],
    "tier.row": ["AI 在这个空间里运行命令", "When AI runs commands in this space", "このスペースで AI がコマンドを実行するとき"],
    "tier.hint.cautious": ["每条命令都先问你；你长期允许过的那几条除外。", "Asks you before every command, except the ones you always allow.", "コマンドごとに事前に確認します。常に許可したコマンドは除きます。"],
    "tier.hint.workspace": ["命令在系统沙箱里自动执行，不再逐条问。", "Commands run automatically in the system sandbox, without asking each time.", "コマンドはシステムサンドボックス内で自動実行され、毎回は確認しません。"],
    "tier.hint.paused": ["已选高效工作区，但这台电脑现在没有可用的系统沙箱，所以命令仍然逐条问你。", "Efficient workspace is chosen, but there is no usable system sandbox on this computer right now, so commands still ask you each time.", "効率ワークスペースを選択していますが、この端末では現在システムサンドボックスを使えないため、コマンドは引き続き毎回確認します。"],
    "tier.preview": ["换成高效工作区后：", "With Efficient workspace:", "効率ワークスペースにすると："],
    "tier.can": ["自动执行，但只能", "Runs by itself, but only", "自動実行されますが、範囲は次のとおり"],
    "tier.can.1": ["改动或删除这个空间文件夹里的文件", "Changes or deletes files inside this space's folders", "このスペースのフォルダー内のファイルを変更・削除する"],
    "tier.can.2": ["默认不联网", "No network by default", "既定では通信しない"],
    "tier.can.3": ["读不到密钥和 .env 这类文件", "Can't read keys or files like .env", "鍵や .env などのファイルは読めない"],
    "tier.ask": ["仍然逐条问你", "Still asks you each time", "引き続き毎回確認"],
    "tier.ask.1": ["要联网的", "Needs the network", "通信が必要なもの"],
    "tier.ask.2": ["要写空间以外的", "Writes outside the space", "スペース外に書き込むもの"],
    "tier.ask.3": ["要在沙箱外运行的", "Runs outside the sandbox", "サンドボックス外で実行するもの"],
    "tier.ask.4": ["推送、发布、上传这类对外的操作", "Pushing, publishing, uploading and other outward actions", "プッシュ・公開・アップロードなど外向きの操作"],
    "tier.back": ["改回「谨慎」马上生效，正在按这个设置自动执行的那一轮会停下。", "Switching back to Cautious takes effect at once; a turn running commands under this setting stops.", "「慎重」に戻すとすぐに反映され、この設定で自動実行中のターンは停止します。"],
    "tier.stricter": ["某个工作选了「改动前确认」或「只读协助」时，按更严的来。", "If a piece of work is set to Confirm before changes or Read-only help, the stricter choice wins.", "作業ごとに「変更前に確認」や「読み取り専用で支援」を選んだ場合は、より厳しい方に従います。"],
    "tier.set": ["你在 12 月 15 日 14:20 设定", "Set by you on Dec 15 at 14:20", "あなたが 12 月 15 日 14:20 に設定"],
    "tier.on": ["已改为高效工作区。之后提出的沙箱内命令自动执行。", "Switched to Efficient workspace. Sandboxed commands proposed from now on run by themselves.", "効率ワークスペースに切り替えました。今後提案されるサンドボックス内のコマンドは自動実行されます。"],
    "tier.off": ["已改回谨慎。之后每条命令都先问你；正在自动执行的那一轮已停下。", "Switched back to Cautious. Every command asks you first; the turn that was running on its own has stopped.", "慎重に戻しました。今後はコマンドごとに確認します。自動実行中のターンは停止しました。"],
    "tier.undo": ["撤销", "Undo", "元に戻す"],
    "tier.unavailable": ["这台电脑现在没有可用的系统沙箱", "No usable system sandbox on this computer right now", "この端末では現在システムサンドボックスを使えません"],
    "sb.row": ["本机系统沙箱", "System sandbox on this computer", "この端末のシステムサンドボックス"],
    "sb.ok": ["可用", "Available", "利用可能"],
    "sb.no": ["不可用", "Unavailable", "利用不可"],
    "sb.ok.hint": ["命令在里面运行时，写入、联网和密钥都按上面的范围拦住。", "Commands inside it are held to the limits above for writing, network and keys.", "この中で実行されるコマンドは、書き込み・通信・鍵が上記の範囲に制限されます。"],
    "sb.no.hint": ["系统更新后可能需要重新允许。恢复前不会自动执行任何命令。", "It may need permission again after a system update. Nothing runs by itself until it's back.", "システム更新後に再度の許可が必要な場合があります。復旧するまでコマンドは自動実行されません。"],
    // settings frame
    "set.name": ["空间配置", "Space settings", "スペース設定"],
    "set.back": ["返回工作台", "Back to workbench", "ワークベンチに戻る"],
    "set.global": ["全局", "Global", "全体"],
    "set.space": ["本空间", "This space", "このスペース"],
    "nav.general": ["常规", "General", "一般"],
    "nav.folders": ["文件夹", "Folders", "フォルダー"],
    "nav.guidance": ["项目说明", "Project guidance", "プロジェクトガイド"],
    "nav.memory": ["项目记忆", "Project memory", "プロジェクトメモリ"],
    "nav.knowledge": ["项目资料", "Project knowledge", "プロジェクト資料"],
    "nav.plugins": ["插件", "Plugins", "プラグイン"],
    "nav.kit": ["能力包", "AI kits", "AIキット"],
    "nav.characters": ["角色", "Characters", "ロール"],
    "perm.lead": ["这里是你已经长期放行的事，以及它们是怎么来的。撤销后立刻生效，正在进行的也会停下。", "Everything you’ve allowed for the long term, and how it was allowed. Revoking takes effect right away, and anything in progress stops.", "長期的に許可した内容と、その経緯の一覧です。取り消すとすぐに反映され、進行中の処理も止まります。"],
    "perm.scope": ["范围", "Scope", "範囲"],
    "perm.all": ["全部", "All", "すべて"],
    "perm.device": ["这台电脑", "This device", "この端末"],
    "perm.home": ["所有空间", "All spaces", "すべてのスペース"],
    "perm.ask": ["先问我的事", "Ask me first", "先に確認すること"],
    "perm.ask.row": ["AI 往外发或删东西前，先问我", "Ask me before AI sends externally or deletes items", "AI が外部送信や削除を行う前に、先に確認する"],
    "perm.ask.hint": ["作为这个空间的默认要求；单条对象的规则列在下方。", "Default requirement for this space; per-item rules are listed below.", "このスペースの既定ルールです。対象ごとのルールは下に並びます。"],
    "perm.cmds": ["命令长期许可", "Lasting command permissions", "コマンドの長期許可"],
    "perm.cmd.meta": ["你在 12 月 12 日点了「允许」· 只对完全相同的命令", "You chose Allow on Dec 12 · exact command only", "12 月 12 日に「許可」を選択 · 完全に同じコマンドのみ"],
    "perm.revoke": ["撤销", "Revoke", "取り消す"],
    "perm.revoked": ["已撤销「{title}」，正在进行的也会停下。", "Revoked “{title}”. Anything in progress has stopped.", "「{title}」を取り消しました。進行中の処理も止まりました。"],
    // P2
    "o.text": ["像 pnpm test 这样只在沙箱里跑的命令，可以让这个空间以后自动执行。", "Commands like pnpm test that stay in the sandbox can run by themselves in this space from now on.", "pnpm test のようにサンドボックス内で完結するコマンドは、このスペースで今後自動実行できます。"],
    "o.on": ["开启…", "Turn on…", "オンにする…"],
    "o.no": ["不用了", "Not now", "今はしない"],
    "o.title": ["让这个空间在沙箱里自动执行命令？", "Run commands by themselves in this space's sandbox?", "このスペースでコマンドをサンドボックス内で自動実行しますか？"],
    "o.where": ["以后在 空间配置 › 权限与放行 › 命令执行 改回「谨慎」。上面这一轮已经提出的，仍由你决定。", "Switch back to Cautious any time in Space settings › Permissions › Running commands. Items already proposed above still need you.", "あとから スペース設定 › 権限と許可 › コマンドの実行 で「慎重」に戻せます。上で提案済みの項目は引き続きあなたが判断します。"],
    "o.cancel": ["取消", "Cancel", "キャンセル"],
    "o.confirm": ["在这个空间开启", "Turn on for this space", "このスペースでオン"],
    "o.enabled": ["已开启高效工作区：之后提出的沙箱内命令自动执行。上面这一轮的仍由你决定。", "Efficient workspace is on: sandboxed commands proposed from now on run by themselves. The items above still need you.", "効率ワークスペースをオンにしました。今後提案されるサンドボックス内のコマンドは自動実行されます。上の項目は引き続きあなたが判断します。"],
    "o.back": ["改回谨慎", "Switch back to Cautious", "慎重に戻す"],
    "o.dismissed": ["这个空间里不再提示。随时可在 权限与放行 里开启。", "Won't suggest this again in this space. You can turn it on in Permissions any time.", "このスペースでは今後表示しません。「権限と許可」でいつでもオンにできます。"],
    "a.sum": ["在沙箱里自动执行了 {n} 条命令", "{n} commands ran by themselves in the sandbox", "サンドボックス内で {n} 件のコマンドを自動実行しました"],
    "a.view": ["查看", "View", "表示"],
    "a.rule": ["项目设为高效工作区，命令在系统沙箱里自动执行 · 你 设定于 12 月 15 日 14:20", "Ran automatically in the system sandbox: this project is an efficient workspace · Set by you on Dec 15 at 14:20", "効率ワークスペースのため、システムサンドボックス内で自動実行 · あなたが 12 月 15 日 14:20 に設定"],
    "a.test": ["退出码 0 · 9 项通过", "exit 0 · 9 passed", "終了コード 0 · 9 件成功"],
    "a.lint": ["退出码 0 · 没有问题", "exit 0 · no problems", "終了コード 0 · 問題なし"],
    "toast.workperm": ["工作权限（原型不展开）", "Work permissions (not drawn in the prototype)", "ワーク権限（試作では未描画）"],
    "toast.perm": ["去 空间配置 › 权限与放行（选「② 命令执行档位 › 甲」看这一页）", "Goes to Space settings › Permissions (pick ② Command tier › 1 to see it)", "スペース設定 › 権限と許可 へ（② › 1 で表示）"],
    "toast.nav": ["原型只画了「权限与放行」这一页", "Only the Permissions page is drawn", "試作では「権限と許可」のみ描画しています"],
    // 组件板新增 labels
    "new.batch": ["组件板新增 · 批量审批组", "New catalog part · batch approval group", "カタログ新規 · 一括承認グループ"],
    "new.choice": ["组件板新增 · 不预选的两态选择", "New · two-way choice, nothing preselected", "新規 · 未選択から始める二択"],
    "new.bar": ["组件板新增 · 汇总提交条（按选择栏 mw-selection-bar 画）", "New · summary submit bar (after mw-selection-bar)", "新規 · 集計送信バー（mw-selection-bar 準拠）"],
    "new.changed": ["组件板新增 · 内容变了的对照", "New · changed-content comparison", "新規 · 変更内容の比較"],
    "new.quick": ["组件板新增 · 安全项快捷", "New · safe-items shortcut", "新規 · 安全な項目の一括"],
    "new.offer": ["组件板新增 · 就地开启入口", "New · in-place turn-on offer", "新規 · その場でオンにする入口"],
    "new.auto": ["组件板新增 · 自动执行摘要行", "New · auto-run summary line", "新規 · 自動実行の要約行"],
  };

  // ---------- State ----------
  const SCHEMES = { batch: ["D", "A", "B", "C"], tier: ["P1", "P2"] };
  const STATES = {
    D: ["first", "mid", "summary", "submitting", "returned", "after", "single"],
    A: ["initial", "partial", "submitting", "returned", "after"], B: ["initial", "partial", "submitting", "returned", "after"], C: ["initial", "partial", "submitting", "returned", "after"],
    P1: ["cautious", "workspace", "nosandbox"], P2: ["offer", "confirm", "enabled", "next", "nosandbox"],
  };
  const ROWS = ["edit", "test", "install", "delete"];
  const fresh = (keep = {}) => ({ topic: "batch", scheme: "D", state: "first", lang: "zh", theme: "light", width: "fit", marks: true, ...keep });
  let S;
  try { S = { ...fresh(), ...JSON.parse(localStorage.getItem(KEY) || "{}") }; } catch { S = fresh(); }
  if (!LANGS.includes(S.lang)) S.lang = "zh";
  if (!SCHEMES[S.topic]?.includes(S.scheme)) Object.assign(S, { topic: "batch", scheme: "D" });
  if (!STATES[S.scheme].includes(S.state)) S.state = STATES[S.scheme][0];
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch { /* preview without storage */ } };

  let R; // the page's own state for the chosen preset (rows, busy flags, tier)
  let timers = [];
  const later = (ms, fn) => { timers.push(setTimeout(() => { fn(); render(); }, ms)); };
  const clearTimers = () => { timers.forEach(clearTimeout); timers = []; };

  const t = (key, vars = {}) => {
    const entry = (vars.n === 1 && W[`${key}.one`]) || W[key];
    let text = entry ? (entry[LANGS.indexOf(S.lang)] ?? entry[1]) : key;
    for (const [name, value] of Object.entries(vars)) text = text.split(`{${name}}`).join(String(value));
    return text;
  };
  const esc = (value) => K.escapeHtml(String(value));
  const ic = (name) => K.icon(name);
  const attrs = (o = {}) => Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== false).map(([k, v]) => (v === true ? ` ${k}` : ` ${k}="${esc(v)}"`)).join("");
  const btn = (o) => K.renderButton({ size: "sm", ...o });
  const ring = (state) => K.renderStateRing({ state });
  const mark = (state, tone, label, cls = "") => `<span class="mw-status rv-status${cls ? ` ${cls}` : ""}" data-tone="${tone}">${ring(state)}<span>${esc(label)}</span></span>`;
  const badge = (tone, label) => K.renderBadge({ tone, label });
  const kbd = (key) => K.renderKbd(key);
  const newPart = (key) => (S.marks ? ` data-new="${esc(t(key))}"` : "");
  const protoTag = (key) => `<span class="rv-proto-tag">${esc(t(key))}</span>`;
  /** Between two sentences: a space in English, nothing after 。 in Chinese and Japanese. */
  const SP = () => (S.lang === "en" ? " " : "");
  const MOD = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";

  // ---------- Sample items (the same four in every option) ----------
  const TARGET = {
    edit: () => "src/parser.ts",
    test: () => (R.rows.test.version === 2 ? "pnpm test -- parser.test.ts tokenizer.test.ts" : "pnpm test -- parser.test.ts"),
    install: () => "npm install zod",
    delete: () => "tmp/old-cache/",
  };
  const ITEM = {
    edit: { icon: "edit", verb: "op.edit", chips: () => [["neutral", t("c.inproject")]], more: "m.diff", safe: true, decide: true },
    test: { icon: "terminal", verb: "op.run", chips: () => [["neutral", t("c.sandbox")], ["neutral", t("c.nonet")]], more: "m.bounds", safe: true, remember: true },
    install: { icon: "terminal", verb: "op.run", chips: () => [["warning", t("c.net")], ["neutral", t("c.once")]], more: "m.bounds", risk: "net" },
    delete: { icon: "trash", verb: "op.delete", chips: () => [["danger", t("c.delete")]], more: "m.files", risk: "delete" },
  };
  const DONE_WORD = { edit: "sx.written", test: "sx.executed", install: "sx.executed", delete: "sx.deleted" };

  function preset() {
    clearTimers();
    const rows = {};
    for (const id of ROWS) rows[id] = { choice: null, phase: "pending", changed: false, version: 1, remember: false, note: "", noteKey: null, open: false, checked: false, checking: false, verified: false, flash: false, record: false };
    R = { rows, present: ROWS, page: 0, collapsed: false, busy: false, msg: null, tier: "cautious", sandbox: true, offer: "shown", pop: false, tierMsg: null, next: false, autoOpen: false, revoked: {}, quickBusy: false };
    const r = rows, st = S.state;
    const decide = (map) => Object.entries(map).forEach(([id, choice]) => { r[id].choice = choice; });
    const after = () => {
      decide({ edit: "approve", install: "approve", delete: "skip" });
      Object.assign(r.edit, { phase: "done" });
      Object.assign(r.test, { phase: "pending", changed: true, version: 2, choice: null });
      Object.assign(r.install, { phase: "verify" });
      Object.assign(r.delete, { phase: "skipped" });
      R.msg = { saved: 3, returned: 1 };
    };
    if (S.topic === "batch") {
      if (S.scheme === "D") {
        // The story the presets follow: ① approve, ② approve, ③ Other ("don't install zod yet"), ④ decide later.
        const chosen = () => { decide({ edit: "approve", test: "approve", install: "note", delete: "later" }); r.install.noteKey = "d.sample.note"; };
        if (st === "mid") { decide({ edit: "approve", test: "approve" }); R.page = 2; }
        if (st === "summary") { chosen(); R.page = "summary"; }
        if (st === "submitting") { chosen(); ["edit", "test", "install"].forEach((id) => { r[id].phase = "saving"; }); R.busy = true; R.page = "summary"; }
        if (st === "returned" || st === "after") {
          chosen();
          r.edit.phase = st === "returned" ? "running" : "done";
          Object.assign(r.test, { phase: "pending", changed: true, version: 2, choice: null });
          r.install.phase = "skipped";
          R.msg = { saved: 2, returned: 1 }; R.page = 0;
        }
        if (st === "single") R.present = ["install"];
      }
      if (S.scheme === "A") {
        if (st === "partial") decide({ edit: "approve", delete: "skip" });
        if (st === "submitting") { decide({ edit: "approve", test: "approve", install: "approve", delete: "skip" }); ROWS.forEach((id) => { r[id].phase = "saving"; }); R.busy = true; }
        if (st === "returned") { after(); r.edit.phase = "running"; r.install.phase = "running"; }
        if (st === "after") after();
      }
      if (S.scheme === "B") {
        if (st === "partial") ["edit", "test", "install"].forEach((id) => { r[id].checked = true; });
        if (st === "submitting") { ["edit", "test", "install"].forEach((id) => { Object.assign(r[id], { checked: true, choice: "approve", phase: "saving" }); }); R.busy = true; }
        if (st === "returned") { after(); r.edit.phase = "running"; r.install.phase = "running"; Object.assign(r.delete, { phase: "pending", choice: null }); R.msg = { saved: 2, returned: 1 }; }
        if (st === "after") after();
      }
      if (S.scheme === "C") {
        if (st !== "initial") Object.assign(r.delete, { choice: "skip", phase: "skipped" });
        if (st === "submitting") { ["edit", "test"].forEach((id) => { Object.assign(r[id], { choice: "approve", phase: "saving" }); }); R.quickBusy = true; }
        if (st === "returned") { Object.assign(r.edit, { choice: "approve", phase: "running" }); Object.assign(r.test, { changed: true, version: 2 }); R.msg = { saved: 1, returned: 1 }; }
        if (st === "after") after();
      }
    } else if (S.scheme === "P1") {
      R.tier = st === "cautious" ? "cautious" : "workspace";
      R.sandbox = st !== "nosandbox";
    } else {
      R.sandbox = st !== "nosandbox";
      if (st === "confirm") R.pop = true;
      if (st === "enabled") { R.tier = "workspace"; R.offer = "enabled"; }
      if (st === "next") {
        R.tier = "workspace"; R.offer = "enabled"; R.next = true;
        decide({ edit: "approve", test: "approve", install: "approve", delete: "skip" });
        Object.assign(r.edit, { phase: "done" }); Object.assign(r.test, { phase: "done", version: 2 }); Object.assign(r.install, { phase: "done", verified: true }); Object.assign(r.delete, { phase: "skipped" });
      }
    }
  }

  // ---------- Rows ----------
  const pending = (id) => R.rows[id].phase === "pending";
  const LIST = () => R.present;
  const decidedIds = () => LIST().filter((id) => pending(id) && R.rows[id].choice);
  const pendingIds = () => LIST().filter(pending);
  const safeIds = () => LIST().filter((id) => pending(id) && ITEM[id].safe);
  const IDX = { edit: "①", test: "②", install: "③", delete: "④" };

  function statusFor(id) {
    const row = R.rows[id];
    switch (row.phase) {
      case "pending":
        if (row.changed) return mark("approval", "attention", t("sx.changed"));
        if (S.scheme === "A" || S.topic === "tier") return row.choice ? mark("ready", "quiet", t("sx.chosen")) : mark("approval", "attention", t("sx.pending"));
        return mark("approval", "attention", t("sx.pending"));
      case "saving": return mark("saving", "progress", t("sx.saving"));
      case "running": return mark("running", "progress", t("sx.running"));
      case "done": return mark("done", "done", t(DONE_WORD[id]));
      case "skipped": return mark("cancelled", "idle", t("sx.skipped"));
      case "verify": return row.checking ? mark("running", "progress", t("sx.checking")) : mark("verify", "blocked", t("sx.verify"));
      default: return "";
    }
  }

  function diffTable() {
    const rows = [
      ["equal", 41, 41, "export function parseDate(text: string): Date {"],
      ["equal", 42, 42, "  const value = text.trim();"],
      ["delete", 43, "", "  return new Date(value);"],
      ["insert", "", 43, "  const date = new Date(value);"],
      ["insert", "", 44, "  return hasZone(value) ? toUtc(date) : date;"],
      ["equal", 44, 45, "}"],
      ["gap"],
      ["equal", 84, 85, "function hasZone(value: string): boolean {"],
      ["delete", 85, "", "  return value.endsWith(\"Z\");"],
      ["insert", "", 86, "  return /(?:Z|[+-]\\d{2}:?\\d{2})$/.test(value);"],
      ["equal", 86, 87, "}"],
    ];
    const sign = { equal: " ", delete: "−", insert: "+" };
    const body = rows.map(([kind, before, after, text]) => kind === "gap"
      ? `<tr class="agent-review-gap"><td colspan="3">${esc(t("m.gap", { count: 38 }))}</td></tr>`
      : `<tr data-diff="${kind}"><td class="agent-review-ln">${before}</td><td class="agent-review-ln">${after}</td><td class="agent-review-code" translate="no"><span class="agent-review-sign" aria-hidden="true">${sign[kind]}</span>${esc(text)}</td></tr>`).join("");
    return `<div class="agent-review-diff-wrap"><table class="agent-review-diff" aria-label="${esc(t("m.diff"))}"><tbody>${body}</tbody></table></div>`;
  }

  function moreBody(id) {
    if (id === "edit") return diffTable();
    if (id === "delete") return `<ul class="rv-files" translate="no"><li>tmp/old-cache/dates-2025-11.json</li><li>tmp/old-cache/dates-2025-12.json</li><li>tmp/old-cache/zones.idx</li><li class="rv-files__more">${esc(t("bd.more"))}</li></ul><p class="agent-review-meta">${esc(t("bd.size"))}</p>`;
    const install = id === "install";
    const grants = install ? `<div class="agent-review-grants" role="note"><p>${esc(t("bd.asks"))}</p><ul><li><span class="agent-review-tag">${esc(t("bd.network"))}</span> ${esc(t("bd.net.text"))}</li><li><span class="agent-review-tag">${esc(t("bd.write"))}</span> <code>node_modules/</code> <code>package.json</code> <code>package-lock.json</code></li></ul></div>` : "";
    return `${grants}<dl class="rv-bounds"><dt>${esc(t("bd.dir"))}</dt><dd>${esc(t("bd.root"))}</dd><dt>${esc(t("bd.timeout"))}</dt><dd>${esc(t("bd.2min"))}</dd><dt>${esc(t("bd.env"))}</dt><dd translate="no">NODE_ENV, CI</dd><dt>${esc(t("bd.scope"))}</dt><dd>${esc(t(install ? "bd.once" : "bd.within"))}</dd></dl>`;
  }

  function recordText(id) {
    if (id === "test" && R.rows.test.remember) return `${esc(t("r.rec.test"))}<br>${esc(t("r.remembered"))}`;
    return esc(t(`r.rec.${id}`));
  }

  /** What sits under a row's first line: its chips and its one disclosure, then what it has to say in its current phase. */
  function rowBody(id) {
    const row = R.rows[id], item = ITEM[id];
    const settled = ["done", "skipped", "verify"].includes(row.phase);
    const discloseKey = settled ? "m.record" : item.more;
    const open = settled ? row.record : row.open;
    const chips = settled ? "" : item.chips().map(([tone, label]) => badge(tone, label)).join("");
    const disclose = row.phase === "skipped" ? "" : `<button type="button" class="rv-disclose" aria-expanded="${open}" aria-controls="more-${id}" data-act="disclose" data-row="${id}" data-fk="${id}:disclose">${ic("chevron-right")}<span>${esc(t(discloseKey))}</span></button>`;
    let say = "";
    if (row.phase === "skipped") say = `<p class="rv-say">${esc(t("r.skipped"))}${noteOf(id) ? `<span class="rv-say__note">${esc(t("d.yournote"))}${quote(noteOf(id))}</span>` : ""}</p>`;
    if (row.phase === "verify") say = `<p class="rv-say">${row.verified ? esc(t("r.verified")) : `${esc(t("r.verify"))} ${protoTag("proto.lost")}`}</p>`;
    if (row.phase === "done" && id === "install" && row.verified) say = `<p class="rv-say">${esc(t("r.verified"))}</p>`;
    const meta = chips || disclose ? `<div class="rv-row__meta">${chips}${disclose}</div>` : "";
    const detail = open ? `<div class="rv-row__detail" id="more-${id}">${settled ? `<p class="agent-review-meta">${recordText(id)}</p>` : moreBody(id)}</div>` : "";
    const changed = row.changed && pending(id) ? `<div class="rv-changed${row.flash ? " is-arriving" : ""}" role="note"${newPart("new.changed")}><p>${esc(t("r.changed"))} ${protoTag("proto.changed")}</p><dl class="rv-compare" translate="no"><dt>${esc(t("r.was"))}</dt><dd><code>pnpm test -- parser.test.ts</code></dd><dt>${esc(t("r.now"))}</dt><dd><code>pnpm test -- parser.test.ts <ins>tokenizer.test.ts</ins></code></dd></dl></div>` : "";
    const extra = pending(id) && (S.scheme === "A" || S.topic === "tier") ? choiceExtras(id) : "";
    return `${say}${meta}${changed}${detail}${extra}`;
  }

  /** Scheme A: what a choice reveals under its row. Approve on a command that can be remembered offers to remember it (never ticked);
   *  Skip offers a note for AI; Approve on a deletion repeats what will be lost. */
  function choiceExtras(id) {
    const row = R.rows[id];
    if (row.choice === "approve" && ITEM[id].remember && !row.changed) return `<div class="rv-extra">${K.renderCheckbox({ label: t("r.remember"), checked: row.remember, attrs: { "data-remember": id, "data-fk": `${id}:remember` } })}</div>`;
    if (row.choice === "approve" && id === "delete") return `<p class="rv-extra rv-warn" role="note">${ic("circle-alert")}<span>${esc(t("r.danger"))}</span></p>`;
    if (row.choice === "skip") {
      // Skip is not "never": said once, under the first row set to Skip, with the way to the place that does withdraw lasting permission.
      const first = ROWS.find((other) => pending(other) && R.rows[other].choice === "skip") === id;
      const revoke = first ? `<p class="rv-extra rv-skipnote">${ic("info")}<span>${esc(t("b.skipnote"))}${SP()}<button type="button" class="rv-link" data-act="toast" data-arg="toast.perm">${esc(t("b.perm"))}</button>${esc(t("b.skipnote.end"))}</span></p>` : "";
      return `<label class="rv-extra rv-note-field"><span class="rv-note-field__label">${esc(t("r.note.label"))}</span><textarea class="mw-textarea" data-slot="textarea" rows="1" data-note="${id}" data-fk="${id}:note" placeholder="${esc(t("r.note.ph"))}">${esc(row.note)}</textarea></label>${revoke}`;
    }
    return "";
  }

  function rowAct(id) {
    const row = R.rows[id], scheme = S.topic === "tier" ? "A" : S.scheme;
    if (row.phase === "verify" && !row.verified) return btn({ variant: "secondary", label: t("r.verify.btn"), loading: row.checking, attrs: { "data-act": "verify", "data-row": id, "data-fk": `${id}:verify` } });
    if (!pending(id)) return "";
    if (scheme === "A") {
      const group = `<div class="mw-toggle-group rv-choice" data-slot="toggle-group" role="group" aria-label="${esc(t("ch.group", { target: TARGET[id]() }))}"${id === "delete" ? " data-danger" : ""}${id === "edit" ? newPart("new.choice") : ""}>${["approve", "skip"].map((val) => `<button type="button" class="mw-toggle${row.choice === val ? " is-current" : ""}" aria-pressed="${row.choice === val}" data-act="choose" data-row="${id}" data-val="${val}" data-fk="${id}:${val}" aria-keyshortcuts="${val === "approve" ? "A" : "S"}"${R.busy ? " disabled" : ""}>${esc(t(`ch.${val}`))}</button>`).join("")}</div>`;
      return group;
    }
    if (scheme === "C") return `${btn({ variant: "secondary", label: t("C.skip"), disabled: R.busy, attrs: { "data-act": "c-skip", "data-row": id, "data-fk": `${id}:skip` } })}${btn({ variant: id === "delete" ? "danger" : "primary", label: t("C.approve"), disabled: R.busy, attrs: { "data-act": "c-approve", "data-row": id, "data-fk": `${id}:approve` } })}`;
    return "";
  }

  function rowHtml(id) {
    const row = R.rows[id], item = ITEM[id], scheme = S.topic === "tier" ? "A" : S.scheme;
    const target = TARGET[id]();
    const counts = id === "edit" ? `<span class="agent-review-count" data-added>+3</span><span class="agent-review-count" data-removed>−2</span>` : "";
    const check = scheme === "B" ? `<span class="rv-row__check">${pending(id) ? `<input type="checkbox" class="mw-check" data-slot="checkbox" data-check="${id}" data-fk="${id}:check" aria-label="${esc(t("B.row", { target }))}"${row.checked ? " checked" : ""}${R.busy ? " disabled" : ""}>` : ""}</span>` : "";
    const cls = ["rv-row", row.choice === "approve" && id === "delete" && pending(id) ? "is-danger" : "", scheme === "B" && row.checked && pending(id) ? "is-selected" : "", row.flash ? "is-landed" : ""].filter(Boolean).join(" ");
    return `<li class="${cls}" data-row="${id}" data-phase="${row.phase}" data-safe="${item.safe ? "true" : "false"}"${row.choice ? ` data-choice="${row.choice}"` : ""} tabindex="-1" data-fk="row:${id}">
      ${check}<span class="rv-row__icon" aria-hidden="true">${ic(item.icon)}</span>
      <p class="rv-row__line"><span class="rv-row__verb">${esc(t(item.verb))}</span><code class="rv-row__target" translate="no" title="${esc(target)}">${esc(target)}</code>${counts}</p>
      <span class="rv-row__status">${statusFor(id)}</span>
      <div class="rv-row__act">${rowAct(id)}</div>
      <div class="rv-row__body">${rowBody(id)}</div>
    </li>`;
  }

  // ---------- The group card ----------
  function summary() {
    const ids = decidedIds(), a = ids.filter((id) => R.rows[id].choice === "approve").length, s = ids.length - a, l = pendingIds().length - ids.length;
    const parts = [a && t("b.sum.a", { n: a }), s && t("b.sum.s", { n: s }), l && t("b.sum.l", { n: l })].filter(Boolean);
    const del = R.rows.delete.choice === "approve" && pending("delete") ? ` <span class="rv-bar__danger">${ic("circle-alert")}${esc(t("b.sum.del"))}</span>` : "";
    return { ids, text: parts.map(esc).join(" · ") + del };
  }

  function barA() {
    const { ids, text } = summary();
    const open = pendingIds().length;
    let say;
    if (R.busy) say = esc(t("b.saving", { n: ROWS.filter((id) => R.rows[id].phase === "saving").length }));
    else if (ids.length) say = text;
    else if (R.msg) say = esc(t("b.saved", { n: R.msg.saved })) + (R.msg.returned && open ? SP() + esc(t("b.returned", { n: R.msg.returned })) : "");
    else if (!open) say = esc(t("b.alldone"));
    else say = esc(t("b.none"));
    const actions = open ? `<span class="rv-bar__actions">${ids.length ? btn({ variant: "ghost", label: t("b.clear"), attrs: { "data-act": "clear", "data-fk": "bar:clear" } }) : ""}${btn({ variant: "primary", label: R.busy ? t("b.submit0") : ids.length ? t("b.submit", { n: ids.length }) : t("b.submit0"), loading: R.busy, disabled: !ids.length, key: `${MOD}↵`, attrs: { "data-act": "submit", "data-fk": "bar:submit", "aria-keyshortcuts": "Meta+Enter Control+Enter" } })}</span>` : "";
    return `<div class="rv-bar" role="group" aria-label="${esc(t("k.submit"))}"${newPart("new.bar")}><div class="rv-bar__main"><p class="rv-bar__sum" role="status" aria-live="polite">${say}</p>${actions}</div></div>`;
  }

  function barB() {
    const ids = ROWS.filter((id) => pending(id) && R.rows[id].checked);
    if (!ids.length && !R.busy) return "";
    const net = ids.includes("install"), del = ids.includes("delete");
    const flags = [net && t("B.net"), del && t("b.sum.del")].filter(Boolean).map(esc).join(" · ");
    const count = R.busy ? t("b.saving", { n: ROWS.filter((id) => R.rows[id].phase === "saving").length }) : t("B.count", { n: ids.length });
    return `<div class="rv-bar rv-bar--select" role="toolbar" aria-label="${esc(t("B.bar"))}"><div class="rv-bar__main"><p class="rv-bar__sum" aria-live="polite">${esc(count)}${flags ? ` <span class="rv-bar__flag${del ? " is-danger" : ""}">${flags}</span>` : ""}</p>
      <span class="rv-bar__actions">${btn({ variant: "secondary", label: t("B.skip"), disabled: R.busy, attrs: { "data-act": "b-skip", "data-fk": "bar:bskip" } })}${btn({ variant: del ? "danger" : "primary", label: t(del ? "B.approve.del" : "B.approve"), loading: R.busy, attrs: { "data-act": "b-approve", "data-fk": "bar:bapprove" } })}<span class="rv-bar__clear">${btn({ variant: "ghost", iconOnly: true, icon: "x", label: t("B.clear"), disabled: R.busy, attrs: { "data-act": "b-clear", "data-fk": "bar:bclear" } })}</span></span></div></div>`;
  }

  function statusLine() {
    if (!R.msg) return "";
    const open = pendingIds().length;
    return `<p class="rv-batch__status" role="status">${esc(t("b.saved", { n: R.msg.saved }))}${R.msg.returned && R.rows.test.changed && pending("test") ? SP() + esc(t("b.returned", { n: R.msg.returned })) : ""}${!open ? SP() + esc(t("b.alldone")) : ""}</p>`;
  }

  function batch() {
    const scheme = S.topic === "tier" ? "A" : S.scheme;
    if (scheme === "D") return deckBatch();
    const open = pendingIds().length;
    const title = open ? t("b.title", { n: open }) : t("b.title.done", { n: ROWS.length });
    const pendingAll = pendingIds();
    const allChecked = pendingAll.length > 0 && pendingAll.every((id) => R.rows[id].checked);
    const someChecked = pendingAll.some((id) => R.rows[id].checked);
    const selectAll = scheme === "B" && open ? `<input type="checkbox" class="mw-check" data-slot="checkbox" data-check-all data-fk="b:all" aria-label="${esc(t("B.all"))}"${allChecked ? " checked" : ""}${R.busy ? " disabled" : ""}>` : "";
    const safe = safeIds();
    const quick = scheme === "C" && open ? `<div class="rv-quick"${newPart("new.quick")}>${safe.length ? btn({ variant: "secondary", label: t("C.quick", { n: safe.length }), loading: R.quickBusy, icon: R.quickBusy ? undefined : "shield", attrs: { "data-act": "quick", "data-fk": "c:quick" } }) : ""}<p class="rv-quick__cap">${esc(safe.length ? t("C.cap", { list: safe.map((id) => `${IDX[id]} ${TARGET[id]()}`).join(S.lang === "en" ? ", " : "、") }) : t("C.none"))}</p></div>` : "";
    const hint = scheme === "B" && open && !someChecked && !R.msg ? `<p class="rv-batch__hint">${esc(t("B.hint"))}</p>` : "";
    const bar = scheme === "A" ? barA() : scheme === "B" ? barB() : "";
    const keys = scheme === "A" && open ? `<span class="rv-keys" role="note" aria-label="${esc(t("k.label"))}">${kbd("↑↓")}<span>${esc(t("k.move"))}</span>${kbd("A")}<span>${esc(t("k.approve"))}</span>${kbd("S")}<span>${esc(t("k.skip"))}</span>${kbd(`${MOD}↵`)}<span>${esc(t("k.submit"))}</span></span>`
      : scheme === "B" && open ? `<span class="rv-keys" role="note" aria-label="${esc(t("k.label"))}">${kbd("↑↓")}<span>${esc(t("k.move"))}</span>${kbd("Space")}<span>${esc(t("k.select"))}</span></span>` : "";
    return `<section class="rv-batch" data-scheme="${scheme}" aria-labelledby="batch-title"${newPart("new.batch")}>
      <header class="rv-batch__head">${selectAll}<h3 id="batch-title">${esc(title)}</h3><span class="rv-batch__tools">${keys}${btn({ variant: "ghost", label: t("b.workperm"), attrs: { "data-act": "toast", "data-arg": "toast.workperm" } })}</span></header>
      ${quick}${hint}${scheme === "A" ? "" : statusLine()}
      <ol class="rv-list" aria-label="${esc(t("b.list"))}">${ROWS.map(rowHtml).join("")}</ol>
      ${offer()}${bar}
    </section>`;
  }

  // ---------- D: one card at a time (the recommended option) ----------
  // A card is one pending item: its action and target as the heading, its scope and one disclosure, then the options as rows (key,
  // title, what it means, → at the end), an Other line for a note to AI, and the pager with a mark per item. Choosing moves on to the
  // next item nobody has decided; when none is left a summary card submits everything once. With a single item there is no pager
  // and no summary: choosing submits it.
  const noteOf = (id) => R.rows[id].note.trim() || (R.rows[id].noteKey ? t(R.rows[id].noteKey) : "");
  const quote = (text) => (S.lang === "en" ? `“${esc(text)}”` : `「${esc(text)}」`);
  // While a submission is being saved its items stay on the summary card, showing 「正在保存」, until each has its own result.
  const deckIds = () => LIST().filter((id) => pending(id) || R.rows[id].phase === "saving");
  const LETTERS = ["A", "B", "C", "D"];
  const OPTS = (id) => [
    { val: "approve", title: id === "delete" ? "d.opt.approve.del" : "d.opt.approve", desc: `d.desc.${id}`, rec: id !== "delete", danger: id === "delete" },
    ...(ITEM[id].remember ? [{ val: "always", title: "d.opt.always", desc: "d.desc.always" }] : []),
    { val: "skip", title: "d.opt.skip", desc: "d.desc.skip" },
  ];
  /** The option ↵ picks when nothing is chosen yet. A deletion has none: it is chosen on purpose, never by pressing on through. */
  const defaultOpt = (id) => (id === "delete" || R.rows[id].choice ? null : "approve");
  const ringOf = (row) => (row.phase === "saving" ? "saving" : row.changed && !row.choice ? "approval"
    : { approve: "done", always: "done", skip: "cancelled", note: "cancelled", later: "paused" }[row.choice] || "idle");
  const wordOf = (row) => t(row.changed && !row.choice ? "d.state.changed" : `d.state.${row.choice || "none"}`);
  const pageOf = () => { const ids = deckIds(); return R.page === "summary" && ids.length > 1 ? "summary" : Math.max(0, Math.min(Number(R.page) || 0, ids.length - 1)); };
  const verbTarget = (id) => `<span class="rv-row__verb">${esc(t(ITEM[id].verb))}</span> <code class="rv-row__target" translate="no">${esc(TARGET[id]())}</code>`;

  function pagerHtml(id) {
    const ids = deckIds(), i = ids.indexOf(id), last = i === ids.length - 1;
    const allHandled = ids.every((other) => R.rows[other].choice);
    const pips = ids.map((other, k) => `<button type="button" class="rv-pip" data-act="d-page" data-i="${k}" data-fk="pip:${other}"${k === i ? ' aria-current="step"' : ""} aria-label="${esc(t("d.pip", { i: k + 1, state: wordOf(R.rows[other]) }))}" title="${esc(t("d.pip", { i: k + 1, state: wordOf(R.rows[other]) }))}">${ring(ringOf(R.rows[other]))}</button>`).join("");
    return `<nav class="rv-pager" aria-label="${esc(t("d.pager"))}">${btn({ variant: "ghost", iconOnly: true, icon: "chevron-left", label: t("d.prev"), disabled: i === 0, attrs: { "data-act": "d-page", "data-i": i - 1, "data-fk": "pager:prev", "aria-keyshortcuts": "ArrowLeft" } })}<span class="rv-pager__n">${esc(t("d.page", { i: i + 1, n: ids.length }))}</span>${btn({ variant: "ghost", iconOnly: true, icon: "chevron-right", label: t("d.next"), disabled: last && !allHandled, attrs: { "data-act": "d-page", "data-i": last ? "summary" : i + 1, "data-fk": "pager:next", "aria-keyshortcuts": "ArrowRight" } })}<span class="rv-pips">${pips}</span></nav>`;
  }

  /** The keys, said once at the foot of the card (hidden on narrow and touch frames). */
  const deckKeys = (paging) => `<span class="rv-keys" role="note" aria-label="${esc(t("k.label"))}">${kbd("↑↓")}<span>${esc(t("k.options"))}</span>${kbd("↵")}<span>${esc(t("k.confirm"))}</span>${paging ? `${kbd("←→")}<span>${esc(t("k.page"))}</span>` : ""}${kbd("Esc")}<span>${esc(t("k.collapse"))}</span></span>`;

  function cardHtml(id) {
    const row = R.rows[id], item = ITEM[id], single = deckIds().length === 1;
    const counts = id === "edit" ? `<span class="agent-review-count" data-added>+3</span><span class="agent-review-count" data-removed>−2</span>` : "";
    const chips = item.chips().map(([tone, label]) => badge(tone, label)).join("");
    const disclose = `<button type="button" class="rv-disclose" aria-expanded="${row.open}" aria-controls="more-${id}" data-act="disclose" data-row="${id}" data-fk="${id}:disclose">${ic("chevron-right")}<span>${esc(t(item.more))}</span></button>`;
    const detail = row.open ? `<div class="rv-row__detail" id="more-${id}">${moreBody(id)}</div>` : "";
    const changed = row.changed ? `<div class="rv-changed${row.flash ? " is-arriving" : ""}" role="note"${newPart("new.changed")}><p>${esc(t("r.changed"))} ${protoTag("proto.changed")}</p><dl class="rv-compare" translate="no"><dt>${esc(t("r.was"))}</dt><dd><code>pnpm test -- parser.test.ts</code></dd><dt>${esc(t("r.now"))}</dt><dd><code>pnpm test -- parser.test.ts <ins>tokenizer.test.ts</ins></code></dd></dl></div>` : "";
    const current = row.phase === "saving" ? `<p class="rv-deck__current" role="status">${mark("saving", "progress", t("sx.saving"))}</p>`
      : row.choice ? `<p class="rv-deck__current" role="status">${esc(t("d.current", { choice: wordOf(row) }))}</p>` : "";
    const fallback = defaultOpt(id);
    const opts = OPTS(id).map((o, k) => {
      const on = row.choice === o.val;
      const end = on ? ic("check") : fallback === o.val ? kbd("↵") : ic("arrow");
      return `<button type="button" class="rv-opt${on ? " is-on" : ""}${o.danger ? " is-danger" : ""}" aria-pressed="${on}" data-act="d-opt" data-row="${id}" data-val="${o.val}" data-fk="opt:${id}:${o.val}" aria-keyshortcuts="${LETTERS[k]} ${k + 1}"${R.busy ? " disabled" : ""}><kbd class="rv-opt__key" aria-hidden="true">${LETTERS[k]}</kbd><span class="rv-opt__copy"><span class="rv-opt__title">${esc(t(o.title))}${o.rec ? `<span class="rv-opt__rec">${esc(t("p.rec"))}</span>` : ""}</span><span class="rv-opt__desc">${esc(t(o.desc))}</span></span><span class="rv-opt__end" aria-hidden="true">${end}</span></button>`;
    }).join("");
    const note = row.note || (row.noteKey ? t(row.noteKey) : "");
    const other = `<div class="rv-other${row.choice === "note" ? " is-on" : ""}">${ic("edit")}<input class="rv-other__input" type="text" data-other="${id}" data-fk="other:${id}" value="${esc(note)}" placeholder="${esc(t("d.other.ph"))}" aria-label="${esc(t("d.other.label"))}" autocomplete="off"${R.busy ? " disabled" : ""}>${btn({ variant: "secondary", iconOnly: true, icon: row.choice === "note" ? "check" : "send", label: t("d.other.send"), disabled: !note.trim() || R.busy, attrs: { "data-act": "d-other", "data-row": id, "data-fk": `othersend:${id}` } })}</div>`;
    const later = btn({ variant: "ghost", label: t("d.later"), disabled: R.busy, attrs: { "data-act": "d-later", "data-row": id, "data-fk": `later:${id}`, "aria-pressed": String(row.choice === "later"), title: t("d.later.title") } });
    return `<div class="rv-deck${arrive()}" data-deck="${id}" tabindex="-1" aria-labelledby="q-${id}" data-fk="deck:${id}"${newPart("new.deck")}>
      <h4 class="rv-q__title" id="q-${id}"><span class="rv-row__icon" aria-hidden="true">${ic(item.icon)}</span><span class="rv-q__text">${verbTarget(id)}${counts}</span></h4>
      <div class="rv-row__meta">${chips}${disclose}</div>${current}${changed}${detail}
      <div class="rv-opts" role="group" aria-label="${esc(t("ch.group", { target: TARGET[id]() }))}">${opts}${other}</div>
      <footer class="rv-deck__foot">${single ? "" : pagerHtml(id)}${deckKeys(!single)}<span class="rv-later">${later}</span></footer>
    </div>`;
  }

  function summaryHtml() {
    const ids = deckIds();
    const count = (vals) => ids.filter((id) => vals.includes(R.rows[id].choice)).length;
    const a = count(["approve", "always"]), sk = count(["skip", "note"]), l = count(["later"]), n = a + sk;
    const del = ["approve"].includes(R.rows.delete.choice) && ids.includes("delete") ? ` <span class="rv-bar__danger">${ic("circle-alert")}${esc(t("b.sum.del"))}</span>` : "";
    const line = R.busy ? esc(t("b.saving", { n: ids.filter((id) => R.rows[id].phase === "saving").length }))
      : n ? [a && t("b.sum.a", { n: a }), sk && t("b.sum.s", { n: sk }), l && t("d.sum.l", { n: l })].filter(Boolean).map(esc).join(" · ") + del : esc(t("d.sum.none"));
    const rows = ids.map((id) => {
      const row = R.rows[id], note = row.choice === "note" ? noteOf(id) : "";
      return `<li><button type="button" class="rv-sum__row" data-act="d-goto" data-row="${id}" data-fk="sum:${id}"${R.busy ? " disabled" : ""}><span class="rv-sum__ring" aria-hidden="true">${ring(ringOf(row))}</span><span class="rv-sum__what">${verbTarget(id)}${note ? `<span class="rv-sum__note">${quote(note)}</span>` : ""}</span><span class="rv-sum__choice${row.choice === "approve" && id === "delete" ? " is-danger" : ""}">${esc(row.phase === "saving" ? t("sx.saving") : wordOf(row))}</span>${ic("chevron-right")}</button></li>`;
    }).join("");
    return `<div class="rv-deck rv-sum${arrive()}" data-deck="summary" tabindex="-1" aria-labelledby="sum-title" data-fk="deck:summary"${newPart("new.sum")}>
      <h4 class="rv-q__title" id="sum-title"><span class="rv-q__text">${esc(t("d.sum.title"))}</span></h4>
      <p class="rv-sum__hint">${esc(t("d.sum.hint"))}</p>
      <ul class="rv-sum__list">${rows}</ul>
      <p class="rv-sum__line" role="status" aria-live="polite">${line}</p>
      <footer class="rv-deck__foot">${btn({ variant: "ghost", icon: "chevron-left", label: t("d.back"), disabled: R.busy, attrs: { "data-act": "d-page", "data-i": ids.length - 1, "data-fk": "sum:back" } })}<span class="rv-later">${btn({ variant: "primary", label: R.busy ? t("b.submit0") : n ? t("b.submit", { n }) : t("b.submit0"), loading: R.busy, disabled: !n, key: `${MOD}↵`, attrs: { "data-act": "d-submit", "data-fk": "sum:submit", "aria-keyshortcuts": "Meta+Enter Control+Enter" } })}</span></footer>
    </div>`;
  }

  function deckBatch() {
    const ids = deckIds(), settled = LIST().filter((id) => !ids.includes(id));
    const open = pendingIds().length;
    const title = open ? t("b.title", { n: open }) : t("b.title.done", { n: LIST().length });
    const chosen = ids.filter((id) => R.rows[id].choice).length;
    const fold = ids.length ? btn({ variant: "ghost", iconOnly: true, icon: R.collapsed ? "chevron-down" : "chevron-up", label: t(R.collapsed ? "d.expand" : "d.collapse"), attrs: { "data-act": "d-fold", "data-fk": "deck:fold", "aria-expanded": String(!R.collapsed) } }) : "";
    const page = pageOf();
    const body = !ids.length || R.collapsed ? "" : page === "summary" ? summaryHtml() : cardHtml(ids[page]);
    const folded = ids.length && R.collapsed ? `<p class="rv-batch__status">${esc(chosen ? t("d.chosen", { n: chosen }) : t("b.none"))}</p>` : "";
    return `<section class="rv-batch" data-scheme="D" aria-labelledby="batch-title">
      <header class="rv-batch__head"><h3 id="batch-title">${esc(title)}</h3><span class="rv-batch__tools">${btn({ variant: "ghost", label: t("b.workperm"), attrs: { "data-act": "toast", "data-arg": "toast.workperm" } })}${fold}</span></header>
      ${statusLine()}${folded}${body}
      ${settled.length ? `<ol class="rv-list rv-results" aria-label="${esc(t("b.list"))}">${settled.map(rowHtml).join("")}</ol>` : ""}
    </section>`;
  }

  /** The card slides in from the side it came from, once, when the page turns (never on a repaint). */
  const arrive = () => (R.turn ? ` is-turning-${R.turn}` : "");
  const turnTo = (to) => { const from = pageOf(), a = from === "summary" ? Infinity : from, b = to === "summary" ? Infinity : to; R.turn = b > a ? "next" : b < a ? "back" : null; };

  /** After a choice: the next item nobody has decided, after this one and then from the top; with none left, the summary. */
  function advance(fromId) {
    const ids = deckIds(), i = ids.indexOf(fromId);
    const order = [...ids.slice(i + 1), ...ids.slice(0, i + 1)];
    const next = order.find((id) => !R.rows[id].choice);
    turnTo(next ? ids.indexOf(next) : "summary");
    R.page = next ? ids.indexOf(next) : "summary";
    R.focusTo = next ? (defaultOpt(next) ? `opt:${next}:approve` : `deck:${next}`) : "sum:submit";
  }

  function chooseCard(id, val) {
    const row = R.rows[id];
    if (!pending(id) || R.busy) return;
    if (val === "note") { const input = app.querySelector(`[data-other="${id}"]`); const text = input ? input.value : noteOf(id); if (!text.trim()) return; if (text !== noteOf(id) || !row.noteKey) { row.note = text; row.noteKey = null; } }
    row.choice = val;
    row.remember = val === "always";
    if (deckIds().length === 1) { if (val !== "later") submit([id]); return; }
    advance(id);
  }

  // ---------- 乙: the in-place offer ----------
  function factsHtml(lead) {
    const li = (icon, key) => `<li>${ic(icon)}<span>${esc(t(key))}</span></li>`;
    return `${lead ? `<p class="rv-facts__lead">${esc(t(lead))}</p>` : ""}<div class="rv-facts"><div><h4>${esc(t("tier.can"))}</h4><ul>${li("check", "tier.can.1")}${li("check", "tier.can.2")}${li("check", "tier.can.3")}</ul></div><div><h4>${esc(t("tier.ask"))}</h4><ul>${li("question", "tier.ask.1")}${li("question", "tier.ask.2")}${li("question", "tier.ask.3")}${li("question", "tier.ask.4")}</ul></div></div>`;
  }

  function offer() {
    if (!(S.topic === "tier" && S.scheme === "P2") || !R.sandbox || R.next) return "";
    if (R.offer === "dismissed") return `<p class="rv-offer rv-offer--quiet" role="status">${ic("info")}<span>${esc(t("o.dismissed"))}</span></p>`;
    if (R.tierMsg === "off" && R.tier === "cautious") return `<p class="rv-offer rv-offer--quiet" role="status">${ic("check")}<span>${esc(t("tier.off"))}</span>${btn({ variant: "ghost", label: t("tier.undo"), attrs: { "data-act": "tier-undo", "data-fk": "offer:undo" } })}</p>`;
    if (R.offer === "enabled") return `<div class="rv-offer is-on" role="status"${newPart("new.offer")}>${ic("shield")}<p>${esc(t("o.enabled"))}</p>${btn({ variant: "secondary", label: t("o.back"), attrs: { "data-act": "tier-off", "data-fk": "offer:back" } })}</div>`;
    if (R.tier !== "cautious") return "";
    const pop = R.pop ? `<div class="rv-pop${R.popArrive ? " is-arriving" : ""}" role="dialog" aria-modal="false" aria-labelledby="pop-title" data-pop><h4 id="pop-title">${esc(t("o.title"))}</h4>${factsHtml()}<p class="rv-pop__where">${esc(t("o.where"))}</p><div class="rv-pop__actions">${btn({ variant: "secondary", label: t("o.cancel"), attrs: { "data-act": "pop-close", "data-fk": "pop:cancel" } })}${btn({ variant: "primary", label: t("o.confirm"), attrs: { "data-act": "tier-on", "data-fk": "pop:confirm" } })}</div></div>` : "";
    return `<div class="rv-offer"${newPart("new.offer")}>${ic("shield")}<p>${esc(t("o.text"))}</p><span class="rv-offer__actions">${btn({ variant: "ghost", label: t("o.no"), attrs: { "data-act": "offer-no", "data-fk": "offer:no" } })}${btn({ variant: "secondary", label: t("o.on"), attrs: { "data-act": "pop-open", "data-fk": "offer:on", "aria-expanded": String(R.pop), "aria-haspopup": "dialog" } })}</span>${pop}</div>`;
  }

  function autoRun() {
    if (!R.next) return "";
    const off = R.tier === "cautious";
    const list = R.autoOpen ? `<div class="rv-auto__detail" id="auto-detail"><ul translate="no"><li><code>pnpm test -- tokenizer.test.ts</code><span>${esc(t("a.test"))}</span></li><li><code>pnpm lint</code><span>${esc(t("a.lint"))}</span></li></ul><p class="agent-review-rule">${esc(t("a.rule"))}</p></div>` : "";
    return `<div class="rv-auto"${newPart("new.auto")}><div class="rv-auto__line"><span class="rv-auto__sum">${ring("done")}<span>${esc(t("a.sum", { n: 2 }))}</span></span><button type="button" class="rv-disclose" aria-expanded="${R.autoOpen}" aria-controls="auto-detail" data-act="auto-open" data-fk="auto:open">${ic("chevron-right")}<span>${esc(t("a.view"))}</span></button><span class="rv-auto__end">${off ? "" : btn({ variant: "secondary", label: t("o.back"), attrs: { "data-act": "tier-off", "data-fk": "auto:back" } })}</span></div>${list}${off && R.tierMsg === "off" ? `<p class="rv-auto__msg" role="status">${esc(t("tier.off"))} ${btn({ variant: "ghost", label: t("tier.undo"), attrs: { "data-act": "tier-undo", "data-fk": "auto:undo" } })}</p>` : ""}</div>`;
  }

  // ---------- Frames ----------
  function conversation() {
    const next = R.next ? `<div class="rv-msg rv-msg--user"><p>${esc(t("f.user2"))}</p></div>${autoRun()}<div class="rv-msg rv-msg--ai"><p>${esc(t("f.ai2"))}</p></div>` : "";
    return `<div class="rv-frame" data-frame="conversation">
      <header class="rv-top"><span class="rv-top__app">${ic("code")}<span>Coding</span></span><span class="rv-top__sep" aria-hidden="true">›</span><strong class="rv-top__title">${esc(t("f.convo"))}</strong><span class="rv-top__project">${esc(t("f.project"))}</span><span class="rv-top__tag"><span class="rv-proto-tag is-long">${esc(t("f.tag"))}</span><span class="rv-proto-tag is-short" title="${esc(t("f.tag"))}">${esc(t("f.tag.short"))}</span></span></header>
      <div class="rv-scroll" data-scroll>
        <div class="rv-thread">
          <div class="rv-msg rv-msg--user"><p>${esc(t("f.user"))}</p></div>
          <div class="rv-msg rv-msg--ai"><p>${esc(t("f.ai"))}</p></div>
          ${batch()}
          ${next}
        </div>
      </div>
      <footer class="rv-composer"><div class="rv-composer__box"><input class="rv-composer__input" type="text" aria-label="${esc(t("f.compose"))}" placeholder="${esc(t("f.compose"))}" data-fk="composer">${btn({ variant: "ghost", iconOnly: true, icon: "send", label: t("f.send"), disabled: true })}</div></footer>
    </div>`;
  }

  function tierSection() {
    const on = R.tier === "workspace", paused = on && !R.sandbox;
    const seg = `<div class="mw-toggle-group settings-segmented rv-tier" data-slot="toggle-group" role="group" aria-label="${esc(t("tier.row"))}">${["cautious", "workspace"].map((v) => `<button type="button" class="mw-toggle${R.tier === v ? " is-current" : ""}" aria-pressed="${R.tier === v}" data-act="tier-set" data-val="${v}" data-fk="tier:${v}"${v === "workspace" && !R.sandbox && !on ? ` disabled aria-describedby="sb-state"` : ""}>${esc(t(`tier.${v}`))}</button>`).join("")}</div>`;
    const hint = paused ? t("tier.hint.paused") : t(on ? "tier.hint.workspace" : "tier.hint.cautious");
    const msg = R.tierMsg ? `<p class="rv-tier-msg" role="status">${ic("check")}<span>${esc(t(R.tierMsg === "on" ? "tier.on" : "tier.off"))}</span>${btn({ variant: "ghost", label: t("tier.undo"), attrs: { "data-act": "tier-undo", "data-fk": "tier:undo" } })}</p>` : "";
    const row = K.renderSettingRow({ name: t("tier.row"), hint, control: seg, className: paused ? "rv-tier-row is-paused" : "rv-tier-row" });
    const facts = `<div class="mw-settings-section__block rv-facts-block">${factsHtml(on ? null : "tier.preview")}</div>`;
    const sbState = R.sandbox ? `<span class="mw-status rv-status" data-tone="done" id="sb-state">${ring("connected")}<span>${esc(t("sb.ok"))}</span></span>` : `<span class="mw-status rv-status" data-tone="blocked" id="sb-state">${ring("unavailable")}<span>${esc(t("sb.no"))}</span></span>`;
    const sandbox = K.renderSettingRow({ name: t("sb.row"), hint: t(R.sandbox ? "sb.ok.hint" : "sb.no.hint"), control: sbState });
    const foot = `<p class="mw-settings-section__note rv-tier-foot">${on ? `<span>${esc(t("tier.set"))}</span>` : ""}<span>${esc(t("tier.back"))}</span><span>${esc(t("tier.stricter"))}</span></p>`;
    return K.renderSettingsSection({ title: t("tier.section"), id: "tier-title", body: `${row}${msg}${facts}${sandbox}${foot}`, className: "rv-tier-section" });
  }

  function settingsPage() {
    const navItems = [["general", "tune"], ["folders", "folder"], ["guidance", "book"], ["memory", "bookmark"], ["knowledge", "file"], ["plugins", "package"], ["kit", "sparkles"], ["characters", "user"]];
    const nav = `<nav class="settings-navigation settings-navigation--codex project-settings-navigation" aria-label="${esc(t("set.name"))}">
      <a class="settings-nav-back" href="#" data-act="toast" data-arg="toast.nav">${ic("arrow")} ${esc(t("set.back"))}</a>
      <div class="mw-toggle-group settings-scope-switch" role="group"><a class="mw-toggle" href="#" data-act="toast" data-arg="toast.nav">${esc(t("set.global"))}</a><a class="mw-toggle is-current" href="#" aria-current="true" data-act="noop">${esc(t("set.space"))}</a></div>
      <div class="settings-project-identity"><strong>${esc(t("f.project"))}</strong><span>${esc(t("set.name"))}</span></div>
      <div class="settings-nav-body">${navItems.map(([id, icon]) => `<a href="#" data-act="toast" data-arg="toast.nav">${ic(icon)}${esc(t(`nav.${id}`))}</a>`).join("")}<a href="#" aria-current="page" data-act="noop">${ic("lock")}${esc(t("b.perm"))}</a></div>
    </nav>`;
    const scope = `<div class="up-scope-wrap"><div class="mw-toggle-group settings-segmented up-scope" role="group" aria-label="${esc(t("perm.scope"))}"><button class="mw-toggle" type="button" aria-pressed="false" data-act="toast" data-arg="toast.nav">${esc(t("perm.all"))}</button><button class="mw-toggle" type="button" aria-pressed="false" data-act="toast" data-arg="toast.nav">${esc(t("perm.device"))}</button><button class="mw-toggle" type="button" aria-pressed="false" data-act="toast" data-arg="toast.nav">${esc(t("perm.home"))}</button><button class="mw-toggle is-current" type="button" aria-pressed="true" data-act="noop">${esc(t("f.project"))}</button></div><select class="mw-select rv-scope-select" data-mw-select-skip="true" aria-label="${esc(t("perm.scope"))}"><option>${esc(t("perm.all"))}</option><option>${esc(t("perm.device"))}</option><option>${esc(t("perm.home"))}</option><option selected>${esc(t("f.project"))}</option></select></div>`;
    const ask = K.renderSettingsSection({ title: t("perm.ask"), id: "ask-title", body: K.renderSettingRow({ name: t("perm.ask.row"), hint: t("perm.ask.hint"), label: true, control: K.renderSwitch({ checked: true, attrs: { "data-fk": "ask:switch" } }) }) });
    const cmd = (title) => R.revoked[title]
      ? K.renderSettingRow({ name: title, hint: t("perm.revoked", { title }), className: "rv-cmd-row is-revoked", nameAttrs: { translate: "no", class: "rv-code" } })
      : K.renderSettingRow({ name: title, hint: t("perm.cmd.meta"), className: "rv-cmd-row", nameAttrs: { translate: "no", class: "rv-code" }, control: btn({ variant: "secondary", label: t("perm.revoke"), attrs: { "data-act": "revoke", "data-arg": title, "data-fk": `revoke:${title}` } }) });
    const lasting = K.renderSettingsSection({ title: t("perm.cmds"), id: "cmds-title", body: cmd("pnpm lint") + cmd("git status --short") });
    return `<div class="rv-frame rv-frame--settings" data-frame="settings">
      <header class="project-preferences-chrome rv-chrome"><span>${esc(t("set.name"))}</span><span class="rv-top__tag"><span class="rv-proto-tag is-long">${esc(t("f.tag"))}</span><span class="rv-proto-tag is-short" title="${esc(t("f.tag"))}">${esc(t("f.tag.short"))}</span></span><a href="#" aria-label="${esc(t("set.back"))}" title="${esc(t("set.back"))}" data-act="toast" data-arg="toast.nav">${ic("x")}</a></header>
      <main class="settings-shell rv-shell">${nav}
        <div class="settings-content rv-scroll" data-scroll><section class="settings-document up-perm-page" aria-labelledby="settings-title">
          <header class="settings-heading"><h1 id="settings-title" tabindex="-1">${esc(t("b.perm"))}</h1><p>${esc(t("perm.lead"))}</p></header>
          ${scope}${tierSection()}${ask}${lasting}
        </section></div>
      </main>
    </div>`;
  }

  // ---------- Prototype strip and note ----------
  function strip() {
    document.getElementById("proto").setAttribute("aria-label", t("p.region"));
    document.getElementById("p-title").textContent = t("p.title");
    for (const [id, key] of [["p-topic", "p.topic"], ["p-scheme", "p.scheme"], ["p-state", "p.state"], ["p-width", "p.width"], ["p-lang", "p.lang"], ["p-theme", "p.theme"], ["p-marks", "p.marks"]]) document.getElementById(id).textContent = t(key);
    document.querySelector("#reset [data-slot=button-label]").textContent = t("p.reset");
    const group = (id, items, current, label) => {
      const el = document.getElementById(id);
      el.setAttribute("aria-label", label);
      el.innerHTML = items.map(([value, text, title]) => `<button type="button" class="mw-toggle${value === current ? " is-current" : ""}" aria-pressed="${value === current}" data-value="${esc(value)}"${title ? ` title="${esc(title)}"` : ""}>${esc(text)}</button>`).join("");
    };
    group("topic", [["batch", t("p.t.batch")], ["tier", t("p.t.tier")]], S.topic, t("p.topic"));
    group("scheme", SCHEMES[S.topic].map((s) => [s, s === "P1" ? (S.lang === "zh" ? "甲" : "1") : s === "P2" ? (S.lang === "zh" ? "乙" : "2") : s, t(`s.${s}`)]), S.scheme, t("p.scheme"));
    group("width", [["fit", t("p.fit")], ["1440", "1440"], ["1024", "1024"], ["390", "390"]], S.width, t("p.width"));
    group("lang", [["zh", "中"], ["en", "EN"], ["ja", "日"]], S.lang, t("p.lang"));
    group("theme", [["light", t("p.light")], ["dark", t("p.dark")]], S.theme, t("p.theme"));
    const select = document.getElementById("state");
    select.innerHTML = STATES[S.scheme].map((s) => `<option value="${s}"${s === S.state ? " selected" : ""}>${esc(t(`st.${s}`))}</option>`).join("");
    document.getElementById("marks").checked = S.marks;
  }
  function note() {
    const rec = S.scheme === "D" || S.scheme === "P1";
    return `<div class="rv-note" role="note"><b>${esc(t(`s.${S.scheme}`))}</b>${rec ? `<span class="rv-note__rec">${esc(t("p.rec"))}</span>` : ""}<span>${esc(t(`n.${S.scheme}`))}</span></div>`;
  }

  // ---------- Render ----------
  function captureFocus() {
    const active = document.activeElement;
    if (!active || !app.contains(active)) return null;
    const holder = active.closest("[data-fk]");
    return holder ? { key: holder.dataset.fk, row: active.closest("[data-row]")?.dataset.row, start: active.selectionStart, end: active.selectionEnd } : null;
  }
  function restoreFocus(f) {
    if (!f) return;
    let el = app.querySelector(`[data-fk="${CSS.escape(f.key)}"]`);
    if (el && el.disabled) el = null;
    if (!el && f.row) el = app.querySelector(`[data-row="${f.row}"] [data-act="choose"]:not([disabled]), [data-row="${f.row}"] [data-act="verify"], [data-fk="row:${f.row}"]`);
    if (!el) el = app.querySelector('[data-fk="bar:submit"]:not([disabled])') || app.querySelector(".rv-batch h3");
    if (!el) return;
    if (!el.matches("button, a, input, textarea, select, [tabindex]")) el.tabIndex = -1;
    el.focus({ preventScroll: true });
    if (f.start !== undefined && f.start !== null && "setSelectionRange" in el) { try { el.setSelectionRange(f.start, f.end); } catch { /* not a text field */ } }
  }

  let lastPage = null;
  function render() {
    document.documentElement.lang = HTML_LANG[S.lang];
    document.documentElement.dataset.theme = S.theme;
    document.documentElement.dataset.resolvedTheme = S.theme;
    try { localStorage.setItem("molis-work:theme", S.theme); } catch { /* preview without storage */ }
    const settings = S.topic === "tier" && S.scheme === "P1";
    document.getElementById("css-workbench").disabled = settings;
    document.getElementById("css-settings").disabled = !settings;
    document.body.className = `${settings ? "settings-page project-preferences-page" : "immersive-workbench"} proto-on rv-body${S.marks ? " rv-marks" : ""}`;
    strip();
    const focus = captureFocus();
    const scroller = app.querySelector("[data-scroll]"), scrollTop = scroller?.scrollTop ?? 0;
    app.innerHTML = `${note()}<div class="rv-viewport${S.width === "fit" ? "" : " is-sim"}">${settings ? settingsPage() : conversation()}</div>`;
    const page = `${S.topic}|${S.scheme}|${settings}`;
    const nextScroller = app.querySelector("[data-scroll]");
    if (nextScroller && page === lastPage) nextScroller.scrollTop = scrollTop;
    lastPage = page;
    fit();
    restoreFocus(focus);
    for (const id of ROWS) R.rows[id].flash = false;
    R.turn = null;
    // The row that came back takes the keyboard, if the keyboard was in the list: the next thing to do is there.
    if (R.focusTo) { const el = app.querySelector(`[data-fk="${R.focusTo}"]`); if (el && app.querySelector(".rv-batch")?.contains(document.activeElement)) el.focus({ preventScroll: false }); R.focusTo = null; }
    if (R.popArrive) { R.popArrive = false; app.querySelector("[data-pop] .mw-btn--primary")?.focus({ preventScroll: true }); }
    save();
  }

  function fit() {
    const viewport = app.querySelector(".rv-viewport"), frame = app.querySelector(".rv-frame");
    if (!viewport || !frame) return;
    if (S.width === "fit") { frame.style.width = ""; frame.style.height = ""; frame.style.zoom = ""; return; }
    const width = Number(S.width), pad = 24;
    const zoom = Math.min(1, (viewport.clientWidth - pad) / width);
    frame.style.width = `${width}px`;
    frame.style.zoom = String(zoom);
    frame.style.height = `${(viewport.clientHeight - pad) / zoom}px`;
  }
  addEventListener("resize", fit);
  // [原型] The control strip may take two lines; the stage starts under it.
  const stripEl = document.getElementById("proto");
  const placeStage = () => { document.documentElement.style.setProperty("--strip-h", `${stripEl.offsetHeight}px`); fit(); };
  if (typeof ResizeObserver === "function") new ResizeObserver(placeStage).observe(stripEl);

  // ---------- Actions ----------
  function submit(ids) {
    const r = R.rows;
    ids = ids.filter((id) => pending(id) && r[id].choice && r[id].choice !== "later");
    if (!ids.length || R.busy) return;
    R.busy = true; R.msg = null;
    ids.forEach((id) => { r[id].phase = "saving"; r[id].checked = false; });
    render();
    later(700, () => {
      R.busy = false; R.quickBusy = false;
      let returned = 0;
      // [原型] The first time the test command is submitted, it has changed: AI revised it while the person was looking. The Host
      // finds the version it was given is not the current one and hands only this row back; the others are saved as chosen.
      if (r.test.version === 1 && r.test.phase === "saving") {
        Object.assign(r.test, { version: 2, changed: true, flash: true, phase: "pending", choice: null, remember: false });
        returned = 1; R.focusTo = S.topic === "batch" && S.scheme === "B" ? "test:check" : S.topic === "batch" && S.scheme === "D" ? "opt:test:approve" : "test:approve";
      }
      for (const id of ids) {
        if (id === "test" && r.test.changed && pending("test")) continue;
        const row = r[id];
        if (row.choice === "skip" || row.choice === "note") { row.phase = "skipped"; continue; }
        row.phase = "running";
        if (id === "test") row.changed = false;
        later(900, () => { row.phase = id === "install" && !row.verified ? "verify" : "done"; });
      }
      R.msg = { saved: ids.length - returned, returned };
      if (S.topic === "batch" && S.scheme === "D") R.page = 0;
    });
  }

  function choose(id, val, toggle = true) {
    const row = R.rows[id];
    if (!pending(id) || R.busy) return;
    row.choice = toggle && row.choice === val ? null : val;
    if (row.choice !== "approve") row.remember = false;
  }

  function toast(text) {
    document.querySelectorAll(".proto-toast").forEach((el) => el.remove());
    const el = document.createElement("div");
    el.className = "mw-toast proto-toast"; el.dataset.slot = "toast"; el.setAttribute("role", "status");
    el.innerHTML = `<span>${esc(text)}</span>`;
    document.body.append(el);
    clearTimeout(toast.timer); toast.timer = setTimeout(() => el.remove(), 3200);
  }

  function jump(patch) { Object.assign(S, patch); preset(); render(); }

  const ACT = {
    choose(b) { choose(b.dataset.row, b.dataset.val); },
    disclose(b) { const row = R.rows[b.dataset.row]; if (["done", "skipped", "verify"].includes(row.phase)) row.record = !row.record; else row.open = !row.open; },
    submit() { submit(decidedIds()); return true; },
    clear() { pendingIds().forEach((id) => { R.rows[id].choice = null; R.rows[id].remember = false; }); },
    verify(b) { const row = R.rows[b.dataset.row]; if (row.checking) return; row.checking = true; later(700, () => { row.checking = false; row.verified = true; row.phase = "done"; }); },
    "b-approve"() { const ids = ROWS.filter((id) => pending(id) && R.rows[id].checked); ids.forEach((id) => { R.rows[id].choice = "approve"; }); submit(ids); return true; },
    "b-skip"() { const ids = ROWS.filter((id) => pending(id) && R.rows[id].checked); ids.forEach((id) => { R.rows[id].choice = "skip"; }); submit(ids); return true; },
    "b-clear"() { ROWS.forEach((id) => { R.rows[id].checked = false; }); },
    "c-approve"(b) { R.rows[b.dataset.row].choice = "approve"; submit([b.dataset.row]); return true; },
    "c-skip"(b) { R.rows[b.dataset.row].choice = "skip"; submit([b.dataset.row]); return true; },
    quick() { const ids = safeIds(); ids.forEach((id) => { R.rows[id].choice = "approve"; }); R.quickBusy = true; submit(ids); return true; },
    "pop-open"() { R.pop = !R.pop; R.popArrive = R.pop; },
    noop() { return true; },
    "d-opt"(b) { chooseCard(b.dataset.row, b.dataset.val); },
    "d-other"(b) { chooseCard(b.dataset.row, "note"); },
    "d-later"(b) { chooseCard(b.dataset.row, "later"); },
    "d-page"(b) { const to = b.dataset.i; turnTo(to === "summary" ? "summary" : Number(to)); R.page = to === "summary" ? "summary" : Number(to); const id = deckIds()[R.page]; R.focusTo = to === "summary" ? "sum:submit" : id ? `deck:${id}` : null; },
    "d-goto"(b) { const id = b.dataset.row, row = R.rows[id]; turnTo(deckIds().indexOf(id)); R.page = deckIds().indexOf(id); R.focusTo = row.choice && row.choice !== "later" && row.choice !== "note" ? `opt:${id}:${row.choice}` : `deck:${id}`; },
    "d-submit"() { R.page = "summary"; submit(deckIds()); return true; },
    "d-fold"() { R.collapsed = !R.collapsed; R.focusTo = "deck:fold"; },
    "pop-close"() { R.pop = false; },
    "offer-no"() { R.offer = "dismissed"; R.pop = false; },
    "tier-on"() { R.pop = false; R.tier = "workspace"; R.offer = "enabled"; R.tierMsg = "on"; },
    "tier-off"() { R.tier = "cautious"; R.offer = "shown"; R.tierMsg = "off"; },
    "tier-undo"() { if (R.tierMsg === "on") { R.tier = "cautious"; R.offer = "shown"; } else { R.tier = "workspace"; R.offer = "enabled"; } R.tierMsg = null; },
    "tier-set"(b) { if (b.dataset.val === R.tier) return; R.tier = b.dataset.val; R.tierMsg = R.tier === "workspace" ? "on" : "off"; },
    "auto-open"() { R.autoOpen = !R.autoOpen; },
    revoke(b) { R.revoked[b.dataset.arg] = true; },
    toast(b) { toast(t(b.dataset.arg)); return true; },
  };

  app.addEventListener("click", (event) => {
    const b = event.target.closest("[data-act]");
    if (!b || !app.contains(b) || b.disabled) return;
    event.preventDefault();
    const done = ACT[b.dataset.act]?.(b);
    if (done !== true) render();
  });
  app.addEventListener("change", (event) => {
    const el = event.target;
    if (el.matches("[data-remember]")) { R.rows[el.dataset.remember].remember = el.checked; return; }
    if (el.matches("[data-check]")) { R.rows[el.dataset.check].checked = el.checked; render(); return; }
    if (el.matches("[data-check-all]")) { pendingIds().forEach((id) => { R.rows[id].checked = el.checked; }); render(); }
  });
  app.addEventListener("input", (event) => {
    const el = event.target;
    if (el.matches("[data-note]")) R.rows[el.dataset.note].note = el.value;
    if (el.matches("[data-other]")) { const row = R.rows[el.dataset.other]; row.note = el.value; row.noteKey = null; const send = app.querySelector(`[data-fk="othersend:${el.dataset.other}"]`); if (send) send.disabled = !el.value.trim(); }
  });

  // Keyboard: ↑↓ move between rows, ←→ between Approve and Skip, A / S choose, Backspace clears, ⌘/Ctrl+Enter submits (scheme A),
  // Escape closes the offer's explanation. Letters never act inside a text field or while an input method is composing.
  document.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    const scheme = S.topic === "tier" ? (S.scheme === "P2" ? "A" : null) : S.scheme;
    if (event.key === "Escape" && R.pop) { R.pop = false; render(); app.querySelector('[data-fk="offer:on"]')?.focus(); return; }
    if (!scheme || !app.contains(event.target)) return;
    if (scheme === "D") { deckKey(event); return; }
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && scheme === "A") { event.preventDefault(); submit(decidedIds()); return; }
    if (event.target.matches("textarea, input[type=text]") || event.metaKey || event.ctrlKey || event.altKey) return;
    const rowEl = event.target.closest("li[data-row]");
    if (!rowEl) return;
    const id = rowEl.dataset.row;
    const key = event.key.toLowerCase();
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const list = [...app.querySelectorAll(".rv-row")];
      const next = list[list.indexOf(rowEl) + (event.key === "ArrowDown" ? 1 : -1)];
      if (!next) return;
      const same = event.target.dataset.fk?.split(":")[1];
      const target = (same && next.querySelector(`[data-fk="${next.dataset.row}:${same}"]:not([disabled])`)) || next.querySelector("[data-act=choose]:not([disabled]), [data-check], [data-act=c-approve], [data-act=verify], [data-act=disclose]") || next;
      target.focus();
      return;
    }
    if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && event.target.matches("[data-act=choose]")) {
      event.preventDefault();
      const other = event.target.parentElement.querySelector(`[data-val="${event.target.dataset.val === "approve" ? "skip" : "approve"}"]`);
      other?.focus();
      return;
    }
    if (scheme !== "A" || !pending(id)) return;
    if (key === "a" || key === "s") { event.preventDefault(); choose(id, key === "a" ? "approve" : "skip", false); render(); return; }
    if (event.key === "Backspace" || event.key === "Delete") { event.preventDefault(); R.rows[id].choice = null; R.rows[id].remember = false; render(); }
  });

  // D: ↑↓ move between the options (and the Other line), ↵ confirms (on the card itself it picks the default), ← → turn the page,
  // A–D or 1–4 choose directly, Esc collapses the card, ⌘/Ctrl+↵ submits on the summary. In the Other line ↵ sends the note, and
  // letters and arrows type as usual. Nothing reacts while an input method is composing.
  function deckKey(event) {
    const ids = deckIds(), page = pageOf();
    if (event.key === "Escape") { if (!ids.length) return; event.preventDefault(); R.collapsed = !R.collapsed; R.focusTo = "deck:fold"; render(); return; }
    const inOther = event.target.matches("[data-other]");
    if (inOther) {
      if (event.key === "Enter" && !event.shiftKey && !event.metaKey && !event.ctrlKey) { event.preventDefault(); chooseCard(event.target.dataset.other, "note"); render(); }
      else if (event.key === "ArrowUp") { event.preventDefault(); const opts = [...event.target.closest(".rv-opts").querySelectorAll(".rv-opt")]; opts[opts.length - 1]?.focus(); }
      return;
    }
    if (event.target.matches("textarea, input[type=text]")) return;
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") { if (page === "summary") { event.preventDefault(); submit(ids); } return; }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const deck = event.target.closest("[data-deck]");
    if (!deck) return;
    const id = deck.dataset.deck;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      const i = page === "summary" ? ids.length : page, to = i + (event.key === "ArrowRight" ? 1 : -1);
      if (to < 0 || (to >= ids.length && !(to === ids.length && ids.every((other) => R.rows[other].choice) && ids.length > 1))) return;
      turnTo(to >= ids.length ? "summary" : to); R.page = to >= ids.length ? "summary" : to; R.focusTo = R.page === "summary" ? "sum:submit" : `deck:${ids[to]}`; render(); return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const stops = [...deck.querySelectorAll(id === "summary" ? ".rv-sum__row, [data-act=d-submit]:not([disabled])" : ".rv-opt, .rv-other__input")];
      const at = stops.indexOf(event.target);
      const next = at < 0 ? stops[event.key === "ArrowDown" ? 0 : stops.length - 1] : stops[at + (event.key === "ArrowDown" ? 1 : -1)];
      next?.focus(); return;
    }
    if (id === "summary") return;
    const opts = OPTS(id), key = event.key.toUpperCase();
    const k = /^[1-9]$/.test(event.key) ? Number(event.key) - 1 : LETTERS.indexOf(key);
    if (k >= 0 && k < opts.length && event.key.length === 1) { event.preventDefault(); chooseCard(id, opts[k].val); render(); return; }
    // ↵ on the card itself: the default when nothing is chosen; on a card already answered, keep that answer and move on.
    if (event.key === "Enter" && event.target === deck) {
      if (defaultOpt(id)) { event.preventDefault(); chooseCard(id, defaultOpt(id)); render(); }
      else if (R.rows[id].choice) { event.preventDefault(); advance(id); render(); }
    }
  }

  // Strip controls
  const strip$ = (id, fn) => document.getElementById(id).addEventListener("click", (event) => { const b = event.target.closest("button[data-value]"); if (b) fn(b.dataset.value); });
  strip$("topic", (v) => { if (v !== S.topic) jump({ topic: v, scheme: SCHEMES[v][0], state: STATES[SCHEMES[v][0]][0] }); });
  strip$("scheme", (v) => { if (v !== S.scheme) jump({ scheme: v, state: STATES[v][0] }); });
  strip$("width", (v) => { S.width = v; render(); });
  strip$("lang", (v) => { S.lang = v; render(); });
  strip$("theme", (v) => { S.theme = v; render(); });
  document.getElementById("state").addEventListener("change", (event) => jump({ state: event.target.value }));
  document.getElementById("marks").addEventListener("change", (event) => { S.marks = event.target.checked; render(); });
  document.getElementById("reset").addEventListener("click", () => { S = fresh({ lang: S.lang, theme: S.theme, width: S.width, marks: S.marks }); preset(); render(); });

  preset();
  render();
  // [原型] For screenshots only: jump straight to a combination, e.g. protoJump({ scheme: "B", state: "after", lang: "ja" }).
  window.protoJump = (patch) => { const keepRows = !("topic" in patch || "scheme" in patch || "state" in patch); Object.assign(S, patch); if (!keepRows) preset(); render(); };
})();
