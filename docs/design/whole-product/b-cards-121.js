/* 121-4 每个插件的东西在别处是什么样、能在原处办什么。
   一套画法两种样子：收着是一条浅底，点名字在原处展开成画幅，露出它自己的图和数据。靠底色、圆角和间隔分开，不画线。
   有后果的（会发出去、要花钱、停不干净）都在原处先问一句，看清了再点一次。为什么这么定写在 README「121-4 插件的卡怎么做」。
   全部是模拟数据；按钮都对应插件里已有的动作，还没有的写明。 */
{
  const on = () => S.bat !== null && TOPICS()[S.bat]?.n === "121-4";
  const fresh = (o = {}) => ({ s: {}, got: {}, busy: "", ask: "", bad: {}, tab: "fill", at: {}, more: "", talk: "", home: 0, ring: 0, day: "", ...o });
  const h = () => (F().kc ||= fresh());
  P.dots = "M6 12h.01M12 12h.01M18 12h.01";

  /* 一条里最要紧的那句：数用重一点的字，话用平常的字。有图的不写字，图自己说 */
  const fig = (n, u = "") => `<b class="num">${u ? `${n} ${u}` : n}</b>`, say = t => `<span class="q">${t.replace(/[。.]$/, "")}</span>`, pics = () => "";
  /* 示意海报：插件自己的内容，不是界面的装饰 */
  let artn = 0;
  const art = i => { const g = "kcg" + ++artn, [a, b, c, hill, near] = [["#1b2a44", "#40597c", "#c9b08c", "#24344f", "#141d2e"], ["#221f3a", "#55497a", "#d9a48c", "#2e2948", "#17142a"], ["#14312f", "#3e6b66", "#d6c79a", "#1c403d", "#0e2423"], ["#33202a", "#7a4c55", "#e2b48f", "#432a35", "#1f1219"]][i], x = [112, 46, 96, 62][i], y = [26, 23, 30, 25][i], r = x > 80 ? 44 : 84; return `<svg viewBox="0 0 160 90" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><defs><linearGradient id="${g}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${a}"/><stop offset=".62" stop-color="${b}"/><stop offset="1" stop-color="${c}"/></linearGradient><linearGradient id="${g}w" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${b}"/><stop offset="1" stop-color="${a}"/></linearGradient></defs><rect width="160" height="90" fill="url(#${g})"/><circle cx="${x}" cy="${y}" r="6.500" fill="#fbf1dc"/><path d="M0 57c18-9 34-12 52-8s30 3 48-4 40-6 60 3v14H0z" fill="${hill}"/><rect y="60" width="160" height="30" fill="url(#${g}w)"/><g stroke="#fbf1dc" stroke-linecap="round" opacity=".5"><path d="M${x - 9} 65h18" stroke-width="1"/><path d="M${x - 6} 69.500h13" stroke-width=".9"/><path d="M${x - 8} 74h11" stroke-width=".8"/></g><path d="M0 81c30-5 70-6 160-2v11H0z" fill="${near}"/><rect x="${r}" y="57" width="30" height="17" rx=".8" fill="#fdf6e6" opacity=".92"/><path d="M${r + 3} 74v6M${r + 27} 74v6" stroke="${near}" stroke-width="1.200"/></svg>`; };

  /* ---- 每个插件的一样东西。s：状态 → 名称、圈、最要紧的那句、下面那句、能办的事；第一件是主按钮。more：点「⋯」在原处接着排出来 ----
     op：t 按钮字，to 办完变成哪个状态，say 办完说什么，n 后果，u 能撤回，ask 要发出去，need 要填，go 打开哪一页，peek 放到右边看 */
  const op = (t, o = {}) => ({ t, ...o });
  const OBJ = () => ({
    form: { g: "fill", p: L("表单", "Forms", "フォーム"), i: "rows", t: L("放映后的反馈", "After the screening", "上映後アンケート"), at: "open",
      s: {
        draft: [L("还没开始", "Not started", "未開始"), "", () => fig(6, L("道题", "questions", "問")), L("写好了，等你开始", "Written and ready to go", "作成済み、開始待ち"), [op(L("开始收集", "Start collecting", "収集を開始"), { to: "open", say: L("在收集了", "Collecting now", "収集を開始しました"), u: 1 })]],
        open: [L("在收集", "Collecting", "収集中"), "", () => fig(38, L("份答卷", "responses", "件の回答")), L("今天多了 12", "12 of them today", "今日 +12"), [op(L("停止收集", "Stop collecting", "収集を停止"), { to: "closed", say: L("停止收集了，38 份都在", "Stopped. All 38 are kept", "停止しました。38件は保存済み"), u: 1 }), op(L("导出答卷", "Export", "回答を書き出す"), { say: L("导出了 38 份", "Exported 38 responses", "38件を書き出しました") })]],
        closed: [L("已停止", "Stopped", "停止済み"), "", () => fig(38, L("份答卷", "responses", "件の回答")), L("不再收新的", "No longer collecting", "新しい回答は受け付けません"), [op(L("导出答卷", "Export", "回答を書き出す"), { say: L("导出了 38 份", "Exported 38 responses", "38件を書き出しました") }), op(L("重新收集", "Collect again", "収集を再開"), { to: "open", say: L("又在收集了", "Collecting again", "収集を再開しました"), u: 1 })]]
      }, peek: () => rowsk([[L("很清楚", "Clearly", "はっきり"), 21], [L("还行", "Mostly", "まあまあ"), 13], [L("听不清", "Not well", "聞こえにくい"), 4]], 38, L("声音听得清吗？", "Could you hear it well?", "音声は聞き取れましたか？")), more: () => [op(L("另存为数据表", "Save as a table", "表として保存"), { say: L("存成了一张新数据表", "Saved as a new table", "新しい表に保存しました") })] },
    ppt: { g: "fill", p: L("演示文稿", "Slides", "スライド"), i: "slides", t: L("放映介绍", "Screening intro", "上映会の紹介"), at: "old", open: "ppt:intro",
      s: {
        old: [L("图表旧了", "Chart is behind", "グラフが古い"), "", () => say(L("第 4 页写着夜场 78 人", "Slide 4 says 78 for the night show", "4枚目は夜の回78人")), L("报名表里是 96", "The table says 96", "申込一覧では96人"), [op(L("刷新图表", "Refresh the chart", "グラフを更新"), { to: "ok", say: L("夜场改成 96 人", "The night show now says 96", "夜の回を96人に更新しました"), u: 1 })]],
        ok: [L("5 页", "5 slides", "5枚"), "", () => say(L("和报名表一致", "Matches the signup table", "申込一覧と一致")), "", [op(L("导出 PowerPoint", "Export PowerPoint", "PowerPointで書き出す"), { say: L("导出好了，5 页", "Exported, 5 slides", "5枚を書き出しました") })]]
      }, peek: () => "", more: () => [op(L("存为固定版本", "Keep this version", "この版を固定保存"), { say: L("存了一版，以后改动不影响它", "Kept. Later edits won't change it", "保存しました。以後の変更は影響しません") })] },
    img: { g: "fill", p: L("图片", "Images", "画像"), i: "img", t: L("海报第二版", "Poster, second version", "ポスター第2版"), at: "run", open: "art:1",
      s: {
        run: [L("在画", "Drawing", "作成中"), "run", () => pics(2, 4), L("画好 2 张，还有 2 张", "2 ready, 2 to go", "2枚完成、残り2枚"), [op(L("不等了", "Stop waiting", "待つのをやめる"), { to: "half", say: L("不等了，画好的 2 张留着", "Stopped waiting. The 2 finished ones stay", "待機を終了。完成した2枚は残ります"), n: L("服务那边可能还会画完并计费", "The service may still finish and charge", "サービス側で完了し課金される場合があります") })]],
        half: [L("画好 2 张", "2 ready", "2枚完成"), "", () => pics(2), L("后面 2 张没有等", "The other 2 were not waited for", "残り2枚は待機を終了"), [op(L("另存图片", "Save copies", "画像を別名保存"), { say: L("另存了 2 张", "Saved 2 copies", "2枚を保存しました") })]],
        ok: [L("画好了", "Ready", "完成"), "", () => pics(4), L("月光下的河，露台上有人看电影", "A river in moonlight, a film on the terrace", "月夜の川、テラスで映画を観る人々"), [op(L("另存图片", "Save copies", "画像を別名保存"), { say: L("另存了 4 张", "Saved 4 copies", "4枚を保存しました") }), op(L("再画一组", "Draw another set", "もう一度作成"), { to: "run", say: L("又在画了", "Drawing again", "作成を開始しました"), n: L("按张计费", "Charged per picture", "1枚ごとに課金") })]],
        fail: [L("没画成", "Didn't work", "作成できませんでした"), "bad", () => say(L("服务那边太忙，没有出图。", "The service was too busy.", "サービスが混み合っていました。")), L("没有扣费", "Nothing was charged", "課金はありません"), [op(L("再试一次", "Try again", "再試行"), { to: "run", say: L("重新在画", "Drawing again", "再作成しています"), n: L("按张计费", "Charged per picture", "1枚ごとに課金") })]]
      }, peek: () => "", more: () => [] },
    spark: { g: "fill", p: L("灵光", "Ideas", "ひらめき"), i: "bulb", t: L("下雨时屏幕要不要加顶", "Does the screen need a cover?", "雨の日、屋根は必要？"), at: "keep",
      s: { keep: [L("聊过 6 句", "6 messages", "会話6件"), "", () => say(L("加顶要多两个人搭，换到放映厅更省事。", "A cover needs two more people. The hall is easier.", "屋根は2人追加が必要。ホールの方が楽。")), L("周一记的", "Noted on Monday", "月曜に記録"), [op(L("接着聊", "Keep talking", "続きを話す"), { go: "idea" })]], off: [L("移出列表了", "Off the list", "一覧から外しました"), "", () => say(L("内容还留着。", "The text is still kept.", "内容は残っています。")), "", []] },
      peek: () => "", more: () => [op(L("移出列表", "Take off the list", "一覧から外す"), { to: "off", say: L("移出列表了，内容还留着", "Off the list. The text is kept", "一覧から外しました。内容は残ります") })] },
    cog: { g: "fill", p: "Cognia", i: "note", t: L("露台借用规定", "Terrace rules", "テラス利用規定"), at: "re",
      s: {
        re: [L("有新版", "New version", "新しい版あり"), "", () => say(L("人数上限从 120 改成 100", "The limit went from 120 to 100", "上限が120人から100人に")), L("你写的「夜场容量」用的是旧版", "Your note on night seating used the old one", "「夜の回の定員」は旧版をもとにしています"), [op(L("标为不受影响", "Mark as unaffected", "影響なしにする"), { to: "ok", say: L("记下了，这个结论不用改", "Noted. The conclusion stands", "記録しました。結論はそのままです"), u: 1 }), op(L("看差别", "See what changed", "違いを見る"), { peek: 1 })]],
        ok: [L("第 2 版", "Version 2", "第2版"), "", () => say(L("露台同时最多 100 人，22:30 前清场。", "100 people at most. Clear by 22:30.", "同時に100人まで。22:30までに撤収。")), L("来自 场地管理处.pdf", "From venue-office.pdf", "出典：会場管理事務所.pdf"), [op(L("下载原文件", "Download the file", "元のファイルを保存"), { say: L("下载了 场地管理处.pdf", "Downloaded venue-office.pdf", "会場管理事務所.pdfを保存しました") })]]
      }, peek: () => `<p class="kcdf">${L("露台同时最多 <del>120</del> <ins>100</ins> 人，<del>23:00</del> <ins>22:30</ins> 前清场。", "No more than <del>120</del> <ins>100</ins> people at once. Clear by <del>23:00</del> <ins>22:30</ins>.", "テラスは同時に<del>120</del><ins>100</ins>人まで。<del>23:00</del><ins>22:30</ins>までに撤収。")}</p>`, more: () => [] },
    git: { g: "fill", p: "Git", i: "branch", t: L("报名页加场次选择", "Session picker on signup", "申込ページに回の選択を追加"), at: "red", open: "diff:signup",
      s: {
        red: [L("1 项没过", "1 check failed", "1件失敗"), "bad", () => say(L("日期选择被键盘挡住。", "The keyboard covers the date picker.", "日付選択がキーボードに隠れる。")), L("手机布局没过，另外 3 项都过了", "Phone layout failed. The other 3 passed", "スマホ表示が失敗。ほか3件は通過"), [op(L("让 Coding 修", "Have Coding fix it", "Codingに修正を依頼"), { to: "fix", say: L("Coding 在修了", "Coding is on it", "Codingが修正中です") })]],
        fix: [L("在修", "Being fixed", "修正中"), "run", () => say(L("日期选择挪到键盘上面。", "Moving the date picker above the keyboard.", "日付選択をキーボードの上へ移動。")), L("Coding 在改，动了 1 个文件", "Coding is on it, 1 file changed", "Codingが作業中、1ファイル変更"), [op(L("停止修复", "Stop the fix", "修正を停止"), { to: "red", say: L("停下了，改过的留着", "Stopped. Edits so far are kept", "停止しました。変更分は残ります") })]],
        ok: [L("可以合并", "Ready to merge", "マージ可能"), "you", () => say(L("4 项检查都过了。", "All 4 checks passed.", "4件すべて通過。")), L("小满也同意了", "Xiaoman approved it too", "小満さんも承認済み"), [op(L("合并", "Merge", "マージ"), { to: "in", say: L("合并进 main 了", "Merged into main", "mainにマージしました"), ask: 1, n: L("会发到 GitHub", "Goes to GitHub", "GitHubに送信") })]],
        in: [L("已合并", "Merged", "マージ済み"), "ok", () => say(L("进了 main。", "In main.", "mainに反映済み。")), L("刚刚", "Just now", "たった今"), []]
      }, ask: () => [L("把 #42 合并进 main？", "Merge #42 into main?", "#42をmainにマージ？"), L("用 riverside-dev 的 GitHub 账号，改 3 个文件。合并后不能直接撤，要另开一个 PR 改回来。", "As riverside-dev on GitHub, 3 files. It can't be undone directly. It takes another PR.", "GitHubのriverside-devとして3ファイルを変更。直接の取り消しは不可で、別のPRが必要です。"), L("合并", "Merge", "マージ")],
      peek: () => VIS.diff() + `<p class="kcsub" style="margin:8px 0 0">${L("3 个文件，+53 −7", "3 files, +53 −7", "3ファイル、+53 −7")}</p>`, more: () => [] },
    iss: { g: "fill", p: "Issues", i: "flag", t: L("旧手机上点不动「报名」", "Signup button dead on old phones", "古い端末で「申込」が押せない"), at: "bug",
      s: { bug: [L("缺陷", "Bug", "不具合"), "", () => say(L("按钮在屏幕外面，要往下拖才看得到。", "The button sits off screen until you scroll.", "ボタンが画面外。スクロールしないと見えない。")), L("iPhone 8，小满提的", "iPhone 8, from Xiaoman", "iPhone 8、小満さんの報告"), []] },
      note: () => L("插件里还没有「指派」和「关闭」，先只能打开。", "Issues has no assign or close yet, so this only opens.", "担当者設定と完了がまだないため、開くだけです。"), peek: () => "", more: () => [] },
    diff: { g: "fill", p: "Diff", i: "code", t: L("场次选择的改动", "Session picker changes", "回の選択の変更"), at: "one", open: "diff:signup",
      s: { one: [L("3 个文件", "3 files", "3ファイル"), "", () => say(L("场次改成从数据里读", "Sessions now come from the data", "回をデータから読み込み")), "+53 −7", []] }, note: () => L("只用来看，要办的事在 Git 那一条。", "For reading only. What can be done sits under Git.", "閲覧専用。操作はGitで行います。"), peek: () => "", more: () => [] },

    /* 已经写了样子、还没有按钮的 */
    todo: { g: "have", p: L("待办", "To-dos", "ToDo"), i: "todo", t: L("问露台能借到几点", "Ask how late we have the terrace", "テラスの利用終了時刻を確認"), at: "open", open: "todos",
      s: { open: [L("没办", "To do", "未完了"), "", () => fig(h().day || L("周四", "Thursday", "木曜")), L("到期", "Due", "期限"), [op(L("完成", "Done", "完了"), { to: "done", say: L("完成了", "Done", "完了しました"), u: 1 }), op(L("改日期…", "Change date…", "日付を変更…"), { need: 1 })]], done: [L("办完", "Done", "完了"), "ok", () => say(L("办完了。", "All done.", "完了しました。")), "", []] }, peek: () => "", more: () => [] },
    inbox: { g: "have", p: "Inbox", i: "inbox", t: L("场地来信", "A letter from the venue", "会場からの連絡"), at: "open", open: "src:venue",
      s: { open: [L("待处理", "To handle", "未処理"), "", () => say(L("请观众改从东门进场，18:30 开门。", "Please use the east gate, open from 18:30.", "観客は東門から、18:30開場です。")), L("场地管理处，周五 17:42", "Venue office, Fri 17:42", "会場管理事務所、金曜17:42"), [op(L("处理好了", "Handled", "処理済みにする"), { to: "done", say: L("标为已处理", "Marked as handled", "処理済みにしました"), u: 1 }), op(L("不用管", "Dismiss", "対応不要"), { to: "done", say: L("不用管了", "Dismissed", "対応不要にしました"), u: 1 })]], done: [L("已处理", "Handled", "処理済み"), "ok", () => say(L("入口改到东门。", "Entrance moved to the east gate.", "入口は東門に変更。")), "", []] }, peek: () => "", more: () => [op(L("整理成文稿", "Turn into a document", "文書にまとめる"), { say: L("在整理，好了放进文稿", "Working on it. It will be in Documents", "作成中です。文書に入ります") })] },
    feed: { g: "have", p: "Feed", i: "globe", t: L("露天放映怎么防潮", "Keeping an outdoor screening dry", "野外上映の湿気対策"), at: "new",
      s: { new: [L("没读", "Unread", "未読"), "", () => say(L("幕布收起前先晾 20 分钟。", "Air the screen for 20 minutes before folding.", "スクリーンは20分乾かしてから収納。")), L("户外放映周刊，昨天", "Outdoor Screening Weekly, yesterday", "野外上映ウィークリー、昨日"), [op(L("加入收件箱", "Add to Inbox", "Inboxに追加"), { to: "in", say: L("放进收件箱了", "Added to Inbox", "Inboxに追加しました") }), op(L("忽略", "Dismiss", "非表示"), { to: "off", say: L("忽略了", "Dismissed", "非表示にしました"), u: 1 })]], in: [L("在收件箱", "In Inbox", "Inboxにあり"), "ok", () => say(L("幕布收起前先晾 20 分钟。", "Air the screen for 20 minutes before folding.", "スクリーンは20分乾かしてから収納。")), "", []], off: [L("忽略了", "Dismissed", "非表示"), "", () => say(L("不再出现。", "It won't show again.", "今後は表示しません。")), "", [op(L("恢复", "Restore", "戻す"), { to: "new", say: L("恢复了", "Restored", "戻しました") })]] }, peek: () => "", more: () => [op(L("转为目标", "Turn into a goal", "目標にする"), { say: L("建了一个目标", "Goal created", "目標を作成しました") })] },
    risk: { g: "have", p: L("风险", "Risks", "リスク"), i: "shield", t: L("下雨没有备用场地", "No backup venue if it rains", "雨天時の代替会場がない"), at: "open",
      s: { open: [L("没处理", "Open", "未対応"), "", () => fig(36, L("人坐不下", "without a seat", "人分の席が不足")), L("放映厅 60 席，夜场报了 96", "The hall seats 60. The night show has 96", "ホール60席、夜の回は96人"), [op(L("开始应对", "Start on it", "対応を開始"), { to: "do", say: L("改成应对中", "Now being handled", "対応中にしました"), u: 1 })]], do: [L("应对中", "Handling", "対応中"), "", () => fig(36, L("人坐不下", "without a seat", "人分の席が不足")), L("周五 18:00 再看一次", "Next look Friday 18:00", "金曜18:00に再確認"), [op(L("关闭", "Close", "完了にする"), { to: "done", say: L("关闭了", "Closed", "完了にしました"), u: 1 })]], done: [L("已关闭", "Closed", "完了"), "ok", () => say(L("不再跟进。", "No longer tracked.", "対応を終了しました。")), "", []] }, peek: () => "", more: () => [op(L("接受这个风险", "Accept it", "受け入れる"), { to: "done", say: L("记为接受", "Marked as accepted", "受け入れ済みにしました"), u: 1 })] },
    flow: { g: "have", p: L("工作流", "Workflows", "ワークフロー"), i: "play", t: L("快满时写提醒", "Nearly full reminder", "満席間近のリマインダー"), at: "wait", open: "flow",
      s: { wait: [L("等你确认", "Needs your OK", "確認待ち"), "you", () => say(L("夜场只剩 4 个位子，想来的请今晚前报名。", "4 seats left for the night show. Sign up tonight.", "夜の回は残り4席。今夜までにお申し込みを。")), L("第 3 步，共 4 步", "Step 3 of 4", "3 / 4ステップ"), [op(L("发出", "Send", "送信"), { to: "ok", say: L("发给了 58 人", "Sent to 58 people", "58人に送信しました"), ask: 1, n: L("发给 58 人", "To 58 people", "58人に送信") }), op(L("停止运行", "Stop", "実行を停止"), { to: "off", say: L("停下了，没有发出", "Stopped. Nothing was sent", "停止しました。送信していません") })]], ok: [L("跑完了", "Finished", "完了"), "ok", () => fig(58, L("人收到了", "people got it", "人に送信済み")), "", [op(L("再跑一次", "Run again", "もう一度実行"), { to: "wait", say: L("又跑到等你确认", "Waiting for your OK again", "再び確認待ちです") })]], off: [L("停了", "Stopped", "停止"), "", () => say(L("没有发出。", "Nothing was sent.", "送信していません。")), "", [op(L("再跑一次", "Run again", "もう一度実行"), { to: "wait", say: L("又跑到等你确认", "Waiting for your OK again", "再び確認待ちです") })]] },
      ask: () => [L("发给 58 个人？", "Send to 58 people?", "58人に送信？"), L("从 hello@riverside.example 发出，收信的是还没报夜场的人。发出后收不回。", "From hello@riverside.example, to those not signed up for the night. It cannot be recalled.", "hello@riverside.exampleから、夜の回に未申込の人へ。送信後は取り消せません。"), L("发出", "Send", "送信")], peek: () => "", more: () => [] },
    goal: { g: "have", p: L("目标", "Goals", "目標"), i: "flag", t: L("周六放映办好", "A good Saturday screening", "土曜の上映会を成功させる"), at: "chk",
      s: { chk: [L("等你验收", "Needs your review", "確認待ち"), "you", () => say(L("入场指引和报名都做完了。", "The guide and signups are finished.", "入場案内と申込が完了しました。")), L("交回来等你看", "Handed back for you to look at", "確認をお待ちしています"), [op(L("去验收", "Review", "確認する"), { go: "" })]], run: [L("进行中", "Under way", "進行中"), "run", () => say(L("还差志愿者 2 位和备用灯泡。", "Two volunteers and a spare bulb to go.", "残りはスタッフ2人と予備ランプ。")), "", [op(L("接着做", "Continue", "続ける"), { say: L("接着在做", "Continuing", "続けています") })]] }, peek: () => "", more: () => [] },
    page: { g: "have", p: L("文稿", "Documents", "文書"), i: "doc", t: L("周六入场指引", "Saturday entry guide", "土曜の入場案内"), at: "one", open: "doc:guide",
      s: { one: [L("第 3 版", "Version 3", "第3版"), "", () => say(L("从东门入场，18:30 开放。", "Enter by the east gate from 18:30.", "東門から入場、18:30開場。")), L("放映仍在 19:00 开始", "The film still starts at 19:00", "上映は19:00開始"), [op(L("导出 Word", "Export Word", "Wordで書き出す"), { say: L("导出好了", "Exported", "書き出しました") })]] }, peek: () => "", more: () => [op(L("存为固定版本", "Keep this version", "この版を固定保存"), { say: L("存了一版", "Kept", "保存しました") })] },
    cal: { g: "have", p: L("日历", "Calendar", "カレンダー"), i: "cal", t: L("场地走位", "Venue walk-through", "会場リハーサル"), at: "one", open: "cal",
      s: { one: [L("周六", "Saturday", "土曜"), "", () => fig("14:00"), L("河岸露台，1 个半小时", "Riverside terrace, an hour and a half", "川辺のテラス、1時間半"), [op(L("改时间…", "Change time…", "時間を変更…"), { go: "cal" })]], off: [L("删掉了", "Deleted", "削除済み"), "", () => say(L("日历里没有它了。", "No longer in the calendar.", "カレンダーから削除しました。")), "", []] }, peek: () => "", more: () => [op(L("删除", "Delete", "削除"), { to: "off", say: L("删掉了", "Deleted", "削除しました"), u: 1 })] },
    data: { g: "have", p: L("数据表", "Tables", "表"), i: "table", t: L("报名表", "Signups", "申込一覧"), at: "one", open: "data:signup",
      s: { one: [L("206 行", "206 rows", "206行"), "", () => fig(206, L("人报名", "signed up", "人が申込")), L("夜场 96 / 100，只剩 4 个位子", "Night show 96 of 100, 4 seats left", "夜の回 96 / 100、残り4席"), [op(L("导出 CSV", "Export CSV", "CSVで書き出す"), { say: L("导出了 206 行", "Exported 206 rows", "206行を書き出しました") })]] }, peek: () => rowsk([[L("午后", "Matinee", "昼の回"), 42, 60], [L("黄昏", "Dusk", "夕方の回"), 68, 80], [L("夜场", "Night", "夜の回"), 96, 100]]), more: () => [] },
    code: { g: "have", p: "Coding", i: "code", t: L("报名页加场次选择", "Session picker", "回の選択を追加"), at: "run", open: "code:signup",
      s: { run: [L("在写", "Working", "作業中"), "run", () => fig("12", L("/ 14 条用例", "of 14 tests", "/ 14件のテスト")), L("在补用例", "Adding tests", "テストを追加中"), [op(L("停止", "Stop", "停止"), { to: "off", say: L("停下了，写好的留着", "Stopped. The work so far is kept", "停止しました。作業分は残ります") })]], off: [L("停了", "Stopped", "停止"), "", () => fig("12", L("/ 14 条用例", "of 14 tests", "/ 14件のテスト")), L("停在补用例", "Stopped at the tests", "テスト追加で停止"), [op(L("接着做", "Continue", "続ける"), { to: "run", say: L("接着在写", "Continuing", "続けています") })]] }, peek: () => "", more: () => [] },
    brief: { g: "have", p: L("工作简报", "Work Brief", "業務レポート"), i: "mail", t: L("放映周报", "Weekly screening brief", "上映会の週報"), at: "one",
      s: { one: [L("上周五", "Last Friday", "先週金曜"), "", () => say(L("三场报了 206 人，夜场只剩 4 个位子。", "206 signed up, 4 seats left at night.", "申込206人、夜の回は残り4席。")), L("志愿者还差 2 位", "Two volunteers short", "スタッフは2人不足"), [op(L("现在写一期", "Write one now", "今すぐ作成"), { to: "run", say: L("在写了", "Writing it", "作成しています"), n: L("会用到模型", "Uses a model", "モデルを使用") })]], run: [L("在写", "Writing", "作成中"), "run", () => say(L("在看这周的报名和来信。", "Reading this week's signups and mail.", "今週の申込と連絡を確認中。")), "", [op(L("停下", "Stop", "停止"), { to: "one", say: L("停下了，上一期没动", "Stopped. The last one is untouched", "停止しました。前回分はそのままです") })]] }, peek: () => "", more: () => [] }
  });
  const meter = (n, m) => `<i role="img" aria-label="${n} / ${m}"><u style="width:${n / m * 100}%"></u></i>`;
  const rowsk = (l, max, q) => `${q ? `<p class="kcsub">${q}</p>` : ""}<div class="kcfill">${l.map(([t, n, m]) => `<span><em>${t}</em>${meter(n, m || max)}<b class="num">${n}</b></span>`).join("")}</div>`;
  const X = k => OBJ()[k], cur4 = k => h().s[k] || X(k).at, now = k => X(k).s[cur4(k)], KEYS = g => Object.keys(OBJ()).filter(k => X(k).g === g);
  /* 插件自己的小图标：名字前面灰色一个，看得出来自哪个插件。照抄产品图标表里各插件声明的那一个，读屏念插件名 */
  const OWN = {
    form: '<rect width="8" height="4" x="8" y="2" rx="1" ry="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="m9 14 2 2 4-4"/>',
    ppt: '<path d="M2 3h20"/><path d="M21 3v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V3"/><path d="m7 21 5-5 5 5"/>',
    img: '<rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>',
    spark: '<path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6"/><path d="M10 22h4"/>',
    cog: '<path d="M12 5v16"/><path d="M20.001 19A2 2 0 0022 17V5a2 2 0 00-1.999-2L16 3.002A5 5 0 0012 5a5 5 0 00-4-2H4a2 2 0 00-2 2v12a2 2 0 001.999 2H8a5 5 0 014 2 5 5 0 014-2z"/>',
    git: '<path d="M15 6a9 9 0 0 0-9 9V3"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/>',
    iss: '<circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/>',
    diff: '<circle cx="5" cy="6" r="3"/><path d="M12 6h5a2 2 0 0 1 2 2v7"/><path d="m15 9-3-3 3-3"/><circle cx="19" cy="18" r="3"/><path d="M12 18H7a2 2 0 0 1-2-2V9"/><path d="m9 15 3 3-3 3"/>',
    todo: '<path d="M13 5h8"/><path d="M13 12h8"/><path d="M13 19h8"/><path d="m3 17 2 2 4-4"/><path d="m3 7 2 2 4-4"/>',
    inbox: '<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
    feed: '<path d="M4 11a9 9 0 0 1 9 9"/><path d="M4 4a16 16 0 0 1 16 16"/><circle cx="5" cy="19" r="1"/>',
    risk: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/>',
    flow: '<rect width="8" height="8" x="3" y="3" rx="2"/><path d="M7 11v4a2 2 0 0 0 2 2h4"/><rect width="8" height="8" x="13" y="13" rx="2"/>',
    goal: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>',
    page: '<path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
    cal: '<path d="M8 2v3"/><path d="M16 2v3"/><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18"/>',
    data: '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5V19A9 3 0 0 0 21 19V5"/><path d="M3 12A9 3 0 0 0 21 12"/>',
    code: '<path d="M8 3H7a2 2 0 0 0-2 2v5a2 2 0 0 1-2 2 2 2 0 0 1 2 2v5c0 1.1.9 2 2 2h1"/><path d="M16 21h1a2 2 0 0 0 2-2v-5c0-1.1.9-2 2-2a2 2 0 0 1-2-2V5a2 2 0 0 0-2-2h-1"/>',
    brief: '<path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2"/>'
  };
  const own = k => `<span class="kco" role="img" aria-label="${X(k).p}"><svg class="i" viewBox="0 0 24 24" aria-hidden="true">${OWN[k]}</svg></span>`;
  const mark = s => (s === "bad" ? `<span class="kcx">${I("x")}</span>` : s && s !== "ok" ? st(s) : ""), later = (ms, f) => setTimeout(f, still() ? Math.min(ms, 60) : ms);
  const steps = l => `<ul class="kcli">${l.map(([s, t]) => `<li class="${s}">${s === "run" ? st("run") : s === "you" ? st("you") : `<span>${s === "ok" ? I("check") : s === "bad" ? I("x") : ""}</span>`}${t}</li>`).join("")}</ul>`;

  /* ---- 展开以后右边露出来的：它自己的图、数或步骤。没有画面的就不占这块地方 ---- */
  const VIS = {
    form: () => cur4("form") === "draft" ? "" : `<div class="kcbars" role="img" aria-label="${L("七天里每天收到的份数，今天 12 份", "Responses per day for seven days, 12 today", "7日間の1日ごとの回答数、今日は12件")}">${[2, 3, 1, 4, 6, 10, 12].map((n, i) => `<i style="height:${n / 12 * 100}%" ${i === 6 ? 'class="on"' : ""}></i>`).join("")}</div>`,
    ppt: () => `<div class="kcsl"><span>${L("报名进度", "Signups", "申込状況")}</span><div>${[[60, 42], [80, 68], [100, cur4("ppt") === "ok" ? 96 : 78]].map(([m, v]) => `<i style="height:${v * .8}%"><em class="num">${v}</em></i>`).join("")}</div></div>`,
    img: () => cur4("img") === "fail" ? "" : `<div class="kcpics">${(cur4("img") === "ok" ? [0, 1, 2, 3] : [0, 1]).map(i => `<span>${art(i)}</span>`).join("")}</div>`,
    git: () => steps(cur4("git") === "red" || cur4("git") === "fix" ? [["ok", L("构建和测试", "Build and tests", "ビルドとテスト")], ["ok", L("类型", "Types", "型")], ["ok", L("许可", "Licences", "ライセンス")], [cur4("git") === "fix" ? "run" : "bad", L("手机布局", "Phone layout", "スマホ表示")]] : [["ok", L("构建和测试", "Build and tests", "ビルドとテスト")], ["ok", L("类型", "Types", "型")], ["ok", L("许可", "Licences", "ライセンス")], ["ok", L("手机布局", "Phone layout", "スマホ表示")]]),
    diff: () => `<pre class="kccode"><del>times = ["19:00"]</del>\n<ins>times = sessions</ins>\n<ins>  .map(s =&gt; s.start)</ins></pre>`,
    data: () => rowsk([[L("午后", "Matinee", "昼"), 42, 60], [L("黄昏", "Dusk", "夕"), 68, 80], [L("夜场", "Night", "夜"), 96, 100]]),
    flow: () => steps([["ok", L("查余位", "Check seats", "残席を確認")], ["ok", L("写提醒", "Write it", "文面を作成")], cur4("flow") === "ok" ? ["ok", L("你点了头", "You said yes", "確認済み")] : cur4("flow") === "off" ? ["", L("没有发出", "Not sent", "未送信")] : ["you", L("等你点头", "Your OK", "確認待ち")], [cur4("flow") === "ok" ? "ok" : "", L("发出去", "Send", "送信")]]),
    goal: () => steps([["ok", L("入场指引", "Entry guide", "入場案内")], ["ok", L("三场报名", "Three signups", "3回分の申込")], [cur4("goal") === "chk" ? "ok" : "run", L("志愿者到齐", "Volunteers", "スタッフ確保")]]),
    code: () => steps([["ok", L("加场次字段", "Add the field", "項目を追加")], ["ok", L("改报名页", "Update the page", "ページを変更")], [cur4("code") === "run" ? "run" : "", L("补用例", "Add tests", "テストを追加")]])
  };
  const vis = k => VIS[k]?.() || "";

  /* ---- 一样东西拆成几件零件；在哪里出现都用同一份，只有摆法不同 ----
     w：在哪里。v 是只能看的 */
  const RISKY = o => o && (o.ask || o.n);
  function parts(k, w, full) {
    const s = h(), n = now(k), x = X(k), l = n[4], got = s.got[k], bad = s.bad[k], me = k + ":" + w, day = s.ask === "need:" + me;
    if (s.ask.startsWith(me + ":") && RISKY(l[+s.ask.split(":")[2]])) { const o = l[+s.ask.split(":")[2]], [q, line, yes] = o.ask ? x.ask() : [L(`${o.t}？`, `${o.t}?`, `${o.t}？`), o.n + L("。", ".", "。"), o.t]; return { ask: 1, name: x.t, state: "", lead: `<b>${q}</b>`, line, btns: bt(L("先不", "Not yet", "やめておく"), "kcno", k, "s q") + bt(yes, "kcyes", k + "|" + w, "s p") }; }
    if (day) return { ask: 1, name: x.t, state: "", lead: `<b>${L("改到哪天？", "Which day?", "いつにしますか？")}</b>`, line: "", btns: bt(L("先不改", "Leave it", "変更しない"), "kcno", k, "s q") + [L("今天", "Today", "今日"), L("明天", "Tomorrow", "明日"), L("周五", "Friday", "金曜"), L("周六", "Saturday", "土曜")].map(t => bt(t, "kcday", `${k}|${t}`, "s")).join("") };
    if (bad === "unk") return { ask: 1, name: x.t, state: `${mark("you")}<span>${L("要核对", "Check needed", "要確認")}</span>`, lead: `<b>${L("不知道合没合上", "It may or may not have merged", "マージできたか不明です")}</b>`, line: L("刚才断线了。核对只是去看，不改东西。", "The connection dropped. Checking only looks, it changes nothing.", "接続が切れました。確認は読み取りだけです。"), btns: s.busy === k ? `<span class="kcgo" role="status">${st("run")}${L("在核对", "Checking", "確認中")}</span>` : bt(L("先去核对", "Check first", "先に確認"), "kcchk", k, "s p") };
    const wait = n[1] === "you", b = (o, i) => bt(o.t + (o.need && !/…$/.test(o.t) ? "…" : ""), o.go != null ? "kcgo" : o.peek ? "kcsee" : "kcdo", `${k}|${i}|${w}`, `s ${full && i ? "q" : wait && !i ? "p" : ""}`), open = s.more === me;
    const rest = open ? x.more().map((o, i) => bt(o.t, "kcmdo", `${k}|${i}`, "s q")).join("") + (l.length && x.open ? bt(L("打开", "Open", "開く"), "kcopen", k, "s q") : "") + bt(L("放进输入框", "Add to the message", "入力欄に入れる"), "kcatt", k, "s q") + bt(L("交给…", "Hand to…", "引き継ぐ…"), "toast", L("选一个能接它的插件或角色", "Pick a plugin or role that can take it", "引き継ぎ先のプラグインや役割を選びます"), "s q") : "";
    return { name: x.t, state: `${mark(n[1])}<span>${n[0]}</span>`, lead: n[2](), line: bad === "clash" ? L("小满刚在别处停了收集，这里跟着更新了", "Xiaoman just stopped this elsewhere. Updated here too", "小満さんが別の場所で停止。ここも更新済みです") : got ? `<span role="status">${got.t}</span>${got.u ? `<button class="lk" data-a="kcun" data-v="${k}">${L("撤销", "Undo", "元に戻す")}</button>` : ""}` : n[3],
      btns: w === "v" ? `<span class="kcs">${L("改动要阿岩来", "Changes are Ayan's", "変更はアヤンさんが行います")}</span>` : s.busy === k ? `<span class="kcgo" role="status">${st("run")}${L("在办", "Working", "処理中")}</span>` : `${l.slice(0, full ? 2 : 1).map(b).join("") || bt(L("打开", "Open", "開く"), "kcopen", k, "s")}${full ? rest + ib(open ? "x" : "dots", open ? L("收起", "Less", "閉じる") : L("还能做什么", "What else", "その他の操作"), "kcmore", me, "kcmo", `aria-expanded="${open}"`) : ""}` };
  }
  const words = q => `<p class="kcw">${q.lead}${q.line ? `<span>${q.line}</span>` : ""}</p>`;
  const pic2 = k => k === "img" && cur4("img") !== "fail" ? `<span class="kcth">${art(0)}</span><span class="kcth">${art(1)}</span>` : "";

  const DRAW = {
    /* 一条：收着是名字、现状、一个按钮；展开是画幅；要确认、要填时原处换成那句问话 */
    strip: (k, w) => {
      const open = h().at[w] === k, q = parts(k, w, open), at = `data-k="${k}" data-d="strip" data-w="${w}"`;
      if (q.ask) return `<div class="kcr ask" ${at}><header><span class="kcs">${own(k)}${q.name}</span>${q.state ? `<span class="kcs">${q.state}</span>` : ""}</header>${words(q)}<div class="kcb">${q.btns}</div></div>`;
      const nm = `<button class="nm" data-a="kctog" data-v="${k}|${w}" aria-expanded="${open}">${own(k)}<span>${q.name}</span></button>`, v = open ? vis(k) : "";
      return open ? `<div class="kcr open ${v ? "vis" : ""}" ${at}><div class="kct"><header>${nm}<span class="kcs">${q.state}</span></header>${words(q)}<div class="kcb">${q.btns}</div></div>${v ? `<div class="kcv">${v}</div>` : ""}</div>` : `<div class="kcr" ${at}>${nm}<p class="kcw">${pic2(k)}${q.lead}${q.line ? `<span>${q.line}</span>` : ""}</p><div class="kcb">${q.btns}</div></div>`;
    },
    /* 首页的一行：平时没有底，指到才有底和按钮；点名字同样在原处展开成画幅 */
    line: (k, w) => { const open = h().at[w] === k, q = parts(k, w, open); return open || q.ask ? DRAW.strip(k, w).replace('data-d="strip"', 'data-d="line"') : `<div class="kcl" data-k="${k}" data-d="line" data-w="${w}"><button class="nm" data-a="kctog" data-v="${k}|${w}" aria-expanded="false">${own(k)}<span>${q.name}</span></button><p class="kcw">${pic2(k)}${q.lead}${q.line ? `<span>${q.line}</span>` : ""}</p><span class="kcb">${q.btns}</span><span class="kcs">${q.state}</span></div>`; },
    /* 细看：右边一列，图在上，字和按钮在下，更细的另放一块 */
    peek: (k, w) => { const q = parts(k, w, 1), v = q.ask ? "" : vis(k), more = X(k).peek(); return `<div class="kcp" data-k="${k}" data-d="peek" data-w="${w}"><div class="kcr open col ${v ? "vis" : ""}">${v ? `<div class="kcv">${v}</div>` : ""}<div class="kct">${q.state ? `<header><span class="kcs">${q.state}</span><span class="kcs">${own(k)}<span aria-hidden="true">${X(k).p}</span></span></header>` : ""}${words(q)}<div class="kcb">${q.btns}</div></div></div>${more ? `<div class="kcr more">${more}</div>` : ""}</div>`; },
    /* 圆钮里的一件：外壳是 121-2 定的，展开的那件垫一块浅底 */
    ring: (k, w) => { const open = h().at[w] === k, q = parts(k, w, 1); return `<div class="kcq ${open ? "open" : ""}" data-k="${k}" data-d="ring" data-w="${w}"><button class="c2h" data-a="kctog" data-v="${k}|${w}" aria-expanded="${open}">${own(k)}<span class="nm el">${X(k).t}</span><span class="r">${now(k)[0]}</span></button>${open ? `<div class="kcqb">${words(q)}${!q.ask && k === "img" ? `<div class="kcv">${vis(k)}</div>` : ""}<div class="kcb">${q.btns}</div></div>` : ""}</div>`; }
  };
  const group = (ks, w, tail = "") => `<div class="kc">${ks.map(k => DRAW.strip(k, w)).join("")}${tail}</div>`;

  /* 细看放在右边那一列 */
  REG.kcp = { meta: id => ({ t: X(id.slice(4)).t, place: "side", i: X(id.slice(4)).i }), render: id => { const k = id.slice(4); return `${hd(id, X(k).open ? bt(L("打开", "Open", "開く"), "kcopen", k, "s q") : "")}<div class="sc">${DRAW.peek(k, "p")}</div>`; } };

  /* 只换这一样东西：对话、首页、细看、圆钮里的同一份一起变，别的都不动。等这一下点击走完再换，按下的按钮还在原处 */
  const up = (k, focus) => queueMicrotask(() => paint(k, focus));
  function paint(k, focus) {
    $$(`[data-k="${k}"][data-d]`).forEach(x => {
      const had = x.contains(document.activeElement), a = x.offsetHeight, t = document.createElement("div"); t.innerHTML = DRAW[x.dataset.d](k, x.dataset.w); const y = t.firstElementChild; x.replaceWith(y);
      if (had) (focus && $(focus, y) || $(".kcb .bt, .lk", y) || Object.assign(y, { tabIndex: -1 })).focus({ preventScroll: true });
      if (still()) return; const b = y.offsetHeight; if (Math.abs(a - b) > 2) y.animate([{ height: a + "px", overflow: "hidden" }, { height: b + "px", overflow: "hidden" }], { duration: 220, easing: "cubic-bezier(.2,.8,.2,1)" });
      $$(".kcw,.kcv", y).forEach(z => z.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: "ease-out" }));
    });
    foot();
  }
  function run(k, o) { const s = h(), was = s.s[k]; if (s.ask.replace("need:", "").startsWith(k + ":")) s.ask = ""; /* 别的东西上还没答的那句问话不动 */ Object.assign(s, { more: "", busy: k }); delete s.got[k]; delete s.bad[k]; up(k); later(620, () => { if (h() !== s) return; s.busy = ""; if (o.to) s.s[k] = o.to; s.got[k] = { t: o.say, u: o.u, was, ...(o.day && { day: s.day }) }; if (o.day) s.day = o.day; up(k); steps4(); }); }

  /* ---- 圆钮 ---- */
  const RING = () => ["flow", "git", "img", "cog"], grp = k => ({ you: 0, run: 1, ok: 3 })[now(k)[1]] ?? 2;
  POPS.kcring = () => ({ at: "#cap", w: 480, c: "c2p", h: `<div class="c2" role="dialog" aria-label="${L("在办", "Under way", "進行中")}">${[L("等你", "Needs you", "あなた待ち"), L("在办", "Under way", "進行中"), L("接下来", "Next", "このあと"), L("办完", "Done", "完了")].map((t, i) => { const l = RING().filter(k => grp(k) === i); return l.length ? `<div class="c2z">${t}</div>${l.map(k => DRAW.ring(k, "g")).join("")}` : ""; }).join("")}</div>` });
  const foot0 = foot; foot = () => { foot0(); if (!on() || !h().ring) return; const n = RING().filter(k => grp(k) === 0).length, s = $("#stt"), t = n ? L(`${n} 件等你`, `${n} need you`, `あなた待ち ${n}件`) : L("在办", "Under way", "進行中"); s.innerHTML = I(n ? "clip" : "clock"); Object.assign(s.dataset, { a: "kcring", s: n ? "wait" : "run", cap: t }); s.setAttribute("aria-label", t); s.setAttribute("aria-expanded", S.pop === "at|kcring"); };

  /* ---- 放在哪些地方 ---- */
  const me = t => `<div class="me">${t}</div>`;
  const TALKS = {
    mix: () => me(L("放映的几样东西现在怎样了？", "How are the pieces for the screening?", "上映会の準備はどうなっている？")) + says(0, L("问卷在收，海报还差两张，夜场快满了。", "The survey is collecting, two posters to go, the night show is nearly full.", "アンケートは収集中、ポスターは残り2枚、夜の回はほぼ満席です。"), group(["form", "img", "data"], "c")),
    out: () => me(L("场次选择那个 PR 合了吧", "Go ahead and merge the session picker PR", "回の選択のPRをマージして")) + says(0, L("会发到 GitHub，你确认一下。", "This goes to GitHub, so please confirm.", "GitHubに送信されるため、確認をお願いします。"), group(["git"], "c")),
    need: () => me(L("露台那件事周四来不及，往后挪。", "Thursday is too soon for the terrace. Move it.", "テラスの件、木曜は無理なので延ばして。")) + says(0, L("好，选一天。", "Sure, pick a day.", "はい、日付を選んでください。"), group(["todo"], "c")),
    bad: () => me(L("刚才那几件办好了吗？", "Did those go through?", "さっきの件は終わった？")) + says(0, L("合并那件要先核对，另外几件写在后面。", "The merge needs a check first. The others follow.", "マージは先に確認が必要です。ほかは下にあります。"), group(["git", "img", "form"], "c", `<div class="kcr gone"><span class="kcs">${L("有一样你现在看不到了", "One you can no longer see", "閲覧できなくなった項目があります")}</span></div>`))
  };
  const chat0 = REG.chat.render; REG.chat.render = id => { const x = chat0(id); if (!on() || !h().talk) return x; const i = x.indexOf('<div class="th">'); return i < 0 ? x : `${x.slice(0, i)}<div class="th">${TALKS[h().talk]()}${msgs(S.last)}</div></div>`; };
  const home0 = REG.home.render; REG.home.render = id => !on() || !h().home ? home0(id) : `<div class="sc"><h1 class="pg">${WS()[S.m].t}</h1>${[[L("等你和在办", "Waiting and under way", "確認待ちと進行中"), ["flow", "git", "img"]], [L("最近", "Recent", "最近"), ["form", "data", "page"]], [L("待办和风险", "To-dos and risks", "ToDoとリスク"), ["todo", "risk"]]].map(([t, l]) => `<section class="kch"><h2>${t}</h2><div class="kc">${l.map(k => DRAW.line(k, "h")).join("")}</div></section>`).join("")}</div>`;
  const chip = k => `<button class="kci" data-n="${k}" data-a="kcsee" data-v="${k}">${X(k).t}</button>`;
  REG.kcdoc = { meta: () => ({ t: L("周六总览", "Saturday at a glance", "土曜の全体像"), i: "doc", list: "pages", sub: L("已存", "Saved", "保存済み") }), render: id => `${hd(id)}<div class="sc"><article class="doc"><h1>${L("周六总览", "Saturday at a glance", "土曜の全体像")}</h1><p>${L("入场照", "Entry follows ", "入場は")}${chip("page")}${L("走，人数以", ", and numbers come from ", "に従い、人数は")}${chip("data")}${L("为准。", ".", "を基準にします。")}</p><p>${L("散场时请大家填", "On the way out, please fill in ", "終了時に")}${chip("form")}${L("。海报用", ". The poster is ", "への記入をお願いします。ポスターは")}${chip("img")}${L("里的第一张。", ", the first one.", "の1枚目を使います。")}</p><p>${L("下雨怎么办还没定，见", "Rain is still open, see ", "雨天時の対応は未定。")}${chip("risk")}${L("。", ".", "を参照。")}</p></article></div>` };
  REG.kctalk = { meta: () => ({ t: L("讨论 · 露台布置", "Discussion · Terrace", "ディスカッション · テラス"), place: "side", i: "chat" }), render: id => `${hd(id)}<div class="sc c2d"><div><b>${L("小满", "Xiaoman", "小満")}</b><small class="low">10:42</small><br>${L("问卷发出来了，散场后大家填。", "The survey is out, for after the show.", "アンケートを公開しました。終了後にお願いします。")}${group(["form"], "d")}</div><div><b>${L("阿岩", "Ayan", "アヤン")}</b><small class="low">10:50</small><br>${L("屏幕这边有个风险，先放这。", "One risk about the screen, leaving it here.", "スクリーンの件、リスクを共有します。")}${group(["risk"], "v")}</div></div>` };

  /* 一览：每个插件一条，点名字展开；展开以后下面能换状态看按钮怎么变 */
  const states = k => { const l = Object.keys(X(k).s); return `<div class="kcst" data-st="${k}">${l.length > 1 ? `<span>${L("换个状态看", "Try a state", "状態を切り替える")}</span>${l.map(v => `<button data-a="kcset" data-v="${k}|${v}" aria-pressed="${v === cur4(k)}">${X(k).s[v][0]}</button>`).join("")}` : ""}${X(k).note ? `<span>${X(k).note()}</span>` : ""}</div>`; };
  const steps4 = () => $$(".kcst").forEach(x => { const k = x.dataset.st, had = x.contains(document.activeElement); x.outerHTML = states(k); if (had) $(`.kcst[data-st="${k}"] [aria-pressed=true]`)?.focus({ preventScroll: true }); });
  REG.kcall = { meta: () => ({ t: L("插件的卡", "Plugin cards", "プラグインのカード"), i: "grid", wide: 820, plain: 1 }), render: () => {
    const s = h(), tab = (v, t) => `<button data-a="kctab" data-v="${v}" aria-pressed="${s.tab === v}">${t}</button>`;
    return `<div class="sc"><h1 class="pg">${L("插件的卡", "Plugin cards", "プラグインのカード")}</h1><p style="margin:12px 0 22px"><span class="seg">${tab("fill", L("要补的 8 个", "8 to add", "追加する8件"))}${tab("have", L("加按钮的 11 个", "11 to get buttons", "ボタンを付ける11件"))}</span></p><div class="kcall">${KEYS(s.tab).map(k => `<div class="kcrow"><span class="kcs">${X(k).p}</span><div class="kc">${DRAW.strip(k, "a")}${s.at.a === k ? states(k) : ""}</div></div>`).join("")}</div></div>`; } };

  Object.assign(A, {
    kctog: v => { const [k, w] = v.split("|"), s = h(), was = s.at[w]; s.at[w] = was === k ? "" : k; s.more = ""; if (w === "a") return queueMicrotask(() => { const y = $("#main .ct .sc").scrollTop; draw(); $("#main .ct .sc").scrollTop = y; $(`.kcr[data-k="${k}"][data-w=a] .nm`)?.focus({ preventScroll: true }); }); queueMicrotask(() => { if (was && was !== k) paint(was); paint(k, ".nm, .c2h"); }); },
    kcsee: v => { S.pop = null; open("kcp:" + v.split("|")[0]); },
    kcdo: v => { const [k, i, w] = v.split("|"), o = now(k)[4][+i], s = h(); if (o.need && w === "g") return A.kcopen(k); if (o.need || RISKY(o)) { const was = s.ask.replace("need:", "").split(":")[0]; s.ask = (o.need ? "need:" : "") + k + ":" + w + (o.need ? "" : ":" + i); s.more = ""; delete s.got[k]; if (was && was !== k) up(was); return up(k, o.need ? ".kcb .bt:not(.q)" : ".kcb .bt.p"); } run(k, o); },
    kcyes: v => { const [k] = v.split("|"); run(k, now(k)[4][+h().ask.split(":")[2]]); },
    kcno: k => { h().ask = ""; up(k); },
    kcday: v => { const [k, t] = v.split("|"); run(k, { say: L(`改到${t}了`, `Moved to ${t}`, `${t}に変更しました`), u: 1, day: t }); },
    kcun: k => { const s = h(), g = s.got[k]; if ("day" in g) s.day = g.day; s.s[k] = g.was; delete s.got[k]; up(k); queueMicrotask(steps4); },
    kcchk: k => { const s = h(); s.busy = k; up(k); later(900, () => { if (h() !== s) return; s.busy = ""; delete s.bad[k]; s.s[k] = "in"; s.got[k] = { t: L("核对过了，刚才已经合并", "Checked. It did merge", "確認済み。マージされています") }; up(k); }); },
    kcgo: v => { const [k, i] = v.split("|"), g = now(k)[4][+i].go; g ? open(g) : A.kcopen(k); },
    kcopen: k => { S.pop = null; const o = X(k).open; o ? open(o) : (pops(), toast(L(`打开「${X(k).t}」`, `Opens ${X(k).t}`, `「${X(k).t}」を開きます`))); },
    kcmore: v => { h().more = h().more === v ? "" : v; up(v.split(":")[0], ".kcmo"); },
    kcmdo: v => { const [k, i] = v.split("|"); run(k, X(k).more()[+i]); },
    kcatt: k => { const x = X(k), r = $(`[data-k="${k}"][data-d]`)?.getBoundingClientRect(); h().more = ""; up(k); S.att.push({ n: x.t, i: x.i }); foot(); if (r) transfer(r, "cap", { n: x.t, i: x.i }); $("#say").focus(); },
    kcset: v => { const [k, s] = v.split("|"); h().s[k] = s; delete h().got[k]; Object.assign(h(), { ask: "", more: "" }); up(k); queueMicrotask(steps4); },
    kctab: v => { h().tab = v; h().at.a = v === "have" ? "flow" : "img"; draw(); $("#main .ct .sc").scrollTop = 0; $(`[data-a=kctab][data-v="${v}"]`)?.focus({ preventScroll: true }); },
    kcring: () => { const o = S.pop === "at|kcring"; S.pop = o ? null : "at|kcring"; if (!o) h().at.g = RING().find(k => grp(k) === 0) || ""; pops(); foot(); if (!o) $("#pop .kcq.open .c2h")?.focus({ preventScroll: true }); }
  });

  /* 句子里的名字：停一下，右边空白处给一小块现状；没有空白时接在这一段下面 */
  let tip = 0; const hide = () => { clearTimeout(tip); $(".kctip")?.remove(); };
  const show = el => { hide(); if (!on() || S.fl.includes("kcp:" + el.dataset.n)) return; tip = setTimeout(() => { if (!el.isConnected) return; const k = el.dataset.n, q = parts(k, "t"), a = $(".app").getBoundingClientRect(), r = el.getBoundingClientRect(), p = el.closest("p"), b = p.getBoundingClientRect(), d = document.createElement("div"); d.className = "kctip"; d.setAttribute("role", "note"); d.innerHTML = `${k === "img" ? `<div class="kcv">${art(0)}</div>` : ""}<div><header><span class="kcs">${own(k)}<span aria-hidden="true">${X(k).p}</span></span>${q.state ? `<span class="kcs">${q.state}</span>` : ""}</header>${words(q)}</div>`; const room = a.right - b.right - 52; if (room > 190) { $(".app").append(d); Object.assign(d.style, { position: "absolute", left: b.right - a.left + 24 + "px", width: Math.min(260, room) + "px", top: r.top - a.top - 10 + "px" }); } else p.after(d); if (!still()) d.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160 }); }, 260); };
  document.addEventListener("pointerover", e => { const c = e.target.closest?.(".kci"); if (c && e.pointerType !== "touch") show(c); else if ($(".kctip")) hide(); });
  document.addEventListener("focusin", e => { const c = e.target.closest?.(".kci"); if (c && c.matches(":focus-visible")) show(c); });
  document.addEventListener("focusout", hide); document.addEventListener("click", hide, true);
  document.addEventListener("keydown", e => {
    if (!on() || e.isComposing) return; const stop = () => { e.preventDefault(); e.stopImmediatePropagation(); };
    if (e.key === "Escape") { if ($(".kctip")) { hide(); return stop(); } if (h().ask) { const k = h().ask.replace("need:", "").split(":")[0]; stop(); return A.kcno(k); } if (h().more) { const k = h().more.split(":")[0]; stop(); h().more = ""; return up(k, ".kcmo"); } }
    const n = e.target.closest?.(".kc .nm, .c2 .c2h"); if (n && (e.key === "ArrowDown" || e.key === "ArrowUp")) { const l = $$(".nm[data-a=kctog], .c2h[data-a=kctog]", n.closest(".kcall, .kc, .c2")); stop(); l[l.indexOf(n) + (e.key === "ArrowDown" ? 1 : -1)]?.focus({ preventScroll: false }); }
  }, true);

  const set = o => { F().kc = fresh(o); Object.assign(F(), { cv: "", ask: false, ag: false }); S.msgs = {}; };
  const talk = (t, o = {}, big) => () => { set({ talk: t, ...o }); one("doc:guide", { conv: 1 }); if (big) { S.max = true; all(); const b = $("#cv .ct .sc"); if (b) b.scrollTop = 0; } };
  batch("121-4", () => ({ n: L("插件的卡和按钮", "Plugin cards and buttons", "プラグインのカードと操作"), s: [
    ["pk-talk", L("对话里", "In a conversation", "会話の中"), L("一件一条浅底：名字、现状、一个按钮。点名字在原处展开", "One soft strip each: name, how it stands, one button. Press a name to open it in place", "1件ずつ淡い帯に。名前を押すとその場で開く"), talk("mix")],
    ["pk-open", L("展开一条", "One opened", "1件を開く"), L("展开就是画幅，露出它自己的图和数据；别的还在原位", "Opened, it becomes a wide frame with its own picture or figures. The others stay", "開くと横長の画面に。画像やデータを表示"), talk("mix", { at: { c: "img" } }, 1)],
    ["pk-out", L("会发出去的", "What leaves", "外部に送るもの"), L("有后果的都先问一句：用谁的账号、能不能撤，看清了再点", "Anything with a consequence asks first: whose account, whether it can be undone", "影響のある操作は先に確認。アカウントと取り消し可否を表示"), talk("out", { s: { git: "ok" }, ask: "git:c:0" })],
    ["pk-need", L("要填的", "Needs an answer", "入力が必要"), L("几个日子直接摆出来，点哪天就是哪天", "The days themselves. Press one", "日付をそのまま並べ、押すだけ"), talk("need", { ask: "need:todo:c" })],
    ["pk-bad", L("没办成", "When it goes wrong", "うまくいかないとき"), L("不知道成没成的先核对；失败、别处改了、看不到了各说各的", "Unknown is checked first. Failed, changed elsewhere and gone each say so", "不明は先に確認。失敗・変更・閲覧不可もそれぞれ表示"), talk("bad", { s: { form: "closed", git: "ok", img: "fail" }, bad: { form: "clash", git: "unk" } }, 1)],
    ["pk-peek", L("细看", "A closer look", "詳しく見る"), L("右边让出一列，图在上字在下，更细的另放一块；办了两边一起变", "Opens beside, picture above words, details in a block of their own. Both sides change together", "横に表示。画像が上、文字が下。両方が同時に更新"), () => { talk("mix", {}, 1)(); open("kcp:form"); }],
    ["pk-ring", L("圆钮里", "In the circle", "丸の中"), L("外壳照旧，展开的那件垫一块浅底，按钮一样", "The same list. The open one sits on a soft ground with the same buttons", "外枠はそのまま。開いた1件だけ淡い下地に"), () => { set({ ring: 1, s: { git: "ok" }, at: { g: "flow" } }); one("doc:guide"); S.pop = "at|kcring"; pops(); foot(); }],
    ["pk-home", L("首页上", "On the home page", "ホーム"), L("平时没有底，指到哪一行哪一行才有底和按钮；点名字同样在原处展开", "No ground at rest. The row you point at gets one, and its button. Press a name to open it", "普段は下地なし。指した行に下地とボタンが現れる"), () => { set({ home: 1 }); one("home"); }],
    ["pk-doc", L("写进文稿", "Inside a document", "文書の中"), L("名字垫一点浅底，停一下，右边空白处给一小块现状", "Names on a faint ground. Pause, and how it stands appears in the margin", "名前に淡い下地。止まると余白に現状を表示"), () => { set(); one("kcdoc"); }],
    ["pk-disc", L("讨论里", "In a discussion", "ディスカッション"), L("别人贴进来的也是同一条；你能办的才有按钮", "The same strip when someone shares it, with only what you may do", "共有されたものも同じ帯。操作は権限の範囲だけ"), () => { set(); one("doc:guide", { side: "kctalk" }); }],
    ["pk", L("要补的 8 个", "8 to add", "追加する8件"), L("每个插件一条；展开的那条下面能换状态，看按钮跟着变", "One strip per plugin. Under the open one, switch its state and watch the buttons", "プラグインごとに1本。開いた帯の下で状態を切り替え"), () => { set({ at: { a: "img" } }); one("kcall"); }],
    ["pk-have", L("加按钮的 11 个", "11 to get buttons", "ボタンを付ける11件"), L("样子已经有了，这次补上能办的事", "They have a look already. This adds what you can do", "表示は既存。今回は操作を追加"), () => { set({ tab: "have", at: { a: "flow" } }); one("kcall"); }],
    ["pk-split", L("分屏", "Split", "分割"), L("约 600 像素，同一套", "About 600px, the same set", "約600pxでも同じ"), () => { set({ talk: "mix", at: { c: "data" } }); at([[["home", "doc:guide"], "doc:guide"], [["chat"], "chat"]], { f: 1, ratio: Math.max(.42, 1 - 600 / (W() - 10)) }); }]
  ] }));
}
