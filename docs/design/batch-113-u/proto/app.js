/* 第 113 批 U 线定样（不是产品代码）。三块：①个人空间「跨空间使用」②「权限与放行」及配套时刻 ③设置重组。
   地址参数：?v=<画面>&s=<状态>&w=1440|1024|390&theme=light|dark&lang=zh|en|ja；&bare 只留窗口；&still 关动效（截图用）。 */
(() => {
  const q = new URLSearchParams(location.search);
  const root = document.documentElement;
  if (q.has("bare")) root.dataset.bare = "";
  if (q.has("still")) root.dataset.still = "";
  const $ = (s) => document.querySelector(s);

  /* —— 文案：每条 [中, 英, 日] —— */
  const D = {
    settings: ["设置", "Settings", "設定"],
    projectHome: ["项目主页", "Project home", "プロジェクトホーム"],
    scopeGlobal: ["全局", "Global", "全体"],
    scopeSpace: ["本空间", "This space", "このスペース"],
    filter: ["筛选设置", "Filter settings", "設定を絞り込む"],
    spaceSettings: ["空间配置", "Space settings", "スペース設定"],
    personal: ["个人空间", "Personal space", "個人スペース"],
    // 全局目录（6 组）
    gDevice: ["本机", "This device", "この端末"], gPersonal: ["个人", "Personal", "個人"], gAi: ["AI", "AI", "AI"],
    gTools: ["工具与接入", "Tools and access", "ツールと連携"], gPerm: ["权限", "Permissions", "権限"], gPlugins: ["插件", "Plugins", "プラグイン"],
    nAppearance: ["界面与语言", "Appearance and language", "画面と言語"], nRun: ["运行与更新", "Running and updates", "実行とアップデート"],
    nDiag: ["诊断", "Diagnostics", "診断"], nSync: ["同步", "Sync", "同期"], nMemory: ["记忆", "Memory", "メモリ"],
    nRecords: ["工作记录", "Work records", "作業記録"], nModels: ["模型", "Models", "モデル"], nAssistant: ["助理", "Assistant", "アシスタント"],
    nCharacters: ["角色", "Characters", "ロール"], nKit: ["能力包", "AI kits", "AIキット"], nConn: ["服务连接", "Service connections", "サービス連携"],
    nTools: ["外部 AI 工具", "External AI tools", "外部 AI ツール"], nAccess: ["对外接入", "External access", "外部連携"],
    nLibrary: ["能力库", "Capability library", "機能カタログ"], nPerm: ["权限与放行", "Permissions", "権限と許可"], nPluginsAll: ["插件", "Plugins", "プラグイン"],
    // 空间目录
    sGeneral: ["常规", "General", "一般"], sCross: ["跨空间使用", "Cross-space use", "スペース間の利用"], sFolders: ["文件夹", "Folders", "フォルダー"],
    sGuidance: ["项目说明", "Project guidance", "プロジェクトガイド"], sKnowledge: ["项目资料", "Project knowledge", "プロジェクト資料"],
    // 项目名
    pA: ["客户 A 改版", "Client A redesign", "クライアントA リニューアル"], pB: ["年度预算", "Annual budget", "年間予算"],
    pC: ["招聘", "Hiring", "採用"], pD: ["读书笔记", "Reading notes", "読書メモ"], pE: ["家庭装修", "Home renovation", "自宅リフォーム"],
    pAh: ["3 个文件夹 · 昨天有更新", "3 folders · Updated yesterday", "フォルダー 3 個 · 昨日更新"],
    pBh: ["1 个文件夹 · 今天有更新", "1 folder · Updated today", "フォルダー 1 個 · 今日更新"],
    pCh: ["没有文件夹 · 上周有更新", "No folders · Updated last week", "フォルダーなし · 先週更新"],
    pDh: ["2 个文件夹 · 11-02 有更新", "2 folders · Updated Nov 2", "フォルダー 2 個 · 11/2 更新"],
    pEh: ["没有文件夹 · 10-18 有更新", "No folders · Updated Oct 18", "フォルダーなし · 10/18 更新"],
    allowed: ["已允许", "Allowed", "許可済み"],

    // ① 跨空间使用
    crossLead: ["个人空间默认只看得到自己的东西。打开后，勾选的空间和个人空间互通；取消勾选立刻收回。",
      "Your personal space only sees its own things by default. Turn this on and the spaces you check work together with it. Uncheck one and access ends right away.",
      "個人スペースは、はじめは自分の内容だけを扱います。オンにすると、チェックしたスペースと行き来できるようになり、チェックを外すとすぐに元に戻ります。"],
    crossSwitch: ["允许跨空间使用", "Allow cross-space use", "スペース間の利用を許可"],
    crossOnHint: ["勾选的空间一直有效，不会每次再问你", "Checked spaces stay allowed. You won’t be asked each time.", "チェックしたスペースはずっと有効で、毎回は確認しません"],
    crossOffHint: ["关着时，个人空间不读任何项目，也不把技能和记忆带进项目", "While off, your personal space reads no projects and brings no skills or memory into them", "オフの間、個人スペースはどのプロジェクトも読み取らず、スキルやメモリーも持ち込みません"],
    waysTitle: ["勾选一个空间之后", "After you check a space", "スペースをチェックすると"],
    wayIn: ["个人空间能看到它", "Your personal space can see it", "個人スペースから見える"],
    wayInBody: ["摘要和正文。个人助理、个人总览和个人工作流都能读。", "Summaries and full content. Your assistant, personal overview, and personal workflows can read them.", "概要と本文。個人アシスタント、個人の概要、個人ワークフローが読み取れます。"],
    wayOut: ["它能用个人空间的东西", "It can use your personal things", "個人スペースのものを使える"],
    wayOutBody: ["技能、角色、记忆和已连接的服务。", "Skills, characters, memory, and connected services.", "スキル、ロール、メモリー、接続済みのサービス。"],
    waySafe: ["发送、删除这类做了就收不回的事，仍会先问你。", "Anything that can’t be undone, like sending or deleting, still asks you first.", "送信や削除など取り消せない操作は、これまでどおり先に確認します。"],
    listTitle: ["允许的空间", "Allowed spaces", "許可するスペース"],
    count: ["已勾选 {n} / {t}", "{n} of {t} checked", "{t} 件中 {n} 件をチェック"],
    selectAll: ["全选", "Select all", "すべて選択"],
    searchSpaces: ["搜索空间", "Search spaces", "スペースを検索"],
    autoNew: ["以后新建的项目也自动勾上", "Include projects you create later", "今後作るプロジェクトも含める"],
    autoNewHint: ["默认关：新项目要你自己勾上，个人空间才能使用", "Off by default: new projects stay out until you check them", "既定ではオフ：新しいプロジェクトは自分でチェックするまで含まれません"],
    refsNote: ["你在项目里亲手引用的成果或文件夹不用在这里勾选，它们列在「设置 › 权限与放行」。",
      "Items or folders you reference by hand in a project don’t need to be checked here. You’ll find them in Settings › Permissions.",
      "プロジェクト内で自分で参照した成果物やフォルダーは、ここでチェックする必要はありません。「設定 › 権限と許可」に表示されます。"],
    revokedSpace: ["已收回「年度预算」，正在读它的也已停下。", "Access to “Annual budget” ended. Anything reading it has stopped.", "「年間予算」の利用を取り消しました。読み取り中の処理も止まりました。"],
    restore: ["恢复", "Restore", "元に戻す"],
    emptyTitle: ["还没有别的空间", "No other spaces yet", "ほかのスペースはまだありません"],
    emptyBody: ["新建项目后，回到这里就能勾选。", "After you create a project, you can check it here.", "プロジェクトを作成すると、ここでチェックできます。"],
    newProject: ["新建项目", "New project", "新規プロジェクト"],
    // 助理里问到没勾选的空间
    askMe: ["年度预算现在花了多少？", "How much of the annual budget have we spent?", "年間予算はいまどれくらい使った？"],
    askAi: ["「年度预算」还没允许个人空间使用，所以我看不到它。", "“Annual budget” isn’t allowed for your personal space yet, so I can’t see it.", "「年間予算」はまだ個人スペースでの利用が許可されていないため、見ることができません。"],
    askAllow: ["允许个人空间使用它", "Allow it for personal space", "個人スペースでの利用を許可"],
    askOpen: ["打开空间配置", "Open space settings", "スペース設定を開く"],
    askDone: ["已允许，一直有效。到目前花了 ¥412,800，占全年预算的 63%。", "Allowed, and it stays that way. So far ¥412,800 has been spent, 63% of the year’s budget.", "許可しました（継続して有効）。これまでの支出は ¥412,800 で、年間予算の 63% です。"],
    askReceipt: ["个人空间可以使用「年度预算」", "Personal space can use “Annual budget”", "個人スペースで「年間予算」を利用できます"],
    assistant: ["助理", "Assistant", "アシスタント"],
    composer: ["说点什么…", "Say something…", "メッセージを入力…"],

    // ② 权限与放行
    permLead: ["这里是你已经长期放行的事，以及它们是怎么来的。撤销后立刻生效，正在进行的也会停下。",
      "Everything you’ve allowed for the long term, and how it was allowed. Revoking takes effect right away, and anything in progress stops.",
      "長期的に許可した内容と、その経緯の一覧です。取り消すとすぐに反映され、進行中の処理も止まります。"],
    scAll: ["全部", "All", "すべて"], scDevice: ["这台电脑", "This device", "この端末"], scHome: ["所有空间", "All spaces", "すべてのスペース"],
    sumTotal: ["{n} 项长期放行", "{n} allowed long-term", "長期許可 {n} 件"],
    oHand: ["你亲手设置", "Set by you", "ご自身で設定"], oInstall: ["安装时同意", "Agreed at install", "インストール時に同意"],
    oApprove: ["点了「允许」", "You chose Allow", "「許可」を選択"], oDeny: ["点了「不允许」", "You chose Don’t allow", "「許可しない」を選択"],
    searchPerm: ["搜索放行的内容", "Search permissions", "許可した内容を検索"], filterOrigin: ["来源：全部", "Source: All", "経緯：すべて"],
    grpFolders: ["文件夹", "Folders", "フォルダー"], grpAi: ["项目里的 AI", "AI in projects", "プロジェクト内の AI"], grpPlugins: ["插件", "Plugins", "プラグイン"],
    grpExt: ["外部服务与应用", "External services and apps", "外部サービスとアプリ"], grpTime: ["定时任务与其他空间", "Scheduled tasks and other spaces", "定期タスクと他のスペース"],
    grpDeny: ["不允许的", "Not allowed", "許可しないもの"],
    revoke: ["撤销", "Revoke", "取り消す"], makeRo: ["改为只读", "Make read-only", "読み取り専用にする"], makeCareful: ["改为谨慎", "Switch to Careful", "慎重に切り替える"],
    turnOff: ["关闭", "Turn off", "オフにする"], openSpace: ["去空间配置", "Open space settings", "スペース設定へ"], unblock: ["取消禁止", "Allow again", "禁止を解除"],
    f1: ["「~/Work/客户A」可读写", "“~/Work/ClientA” can be read and changed", "「~/Work/ClientA」を読み書きできる"],
    f1h: ["在「客户 A 改版」· 11-20", "In “Client A redesign” · Nov 20", "「クライアントA リニューアル」· 11/20"],
    f2: ["「~/Work/共享输出」可读写", "“~/Work/SharedOutput” can be read and changed", "「~/Work/SharedOutput」を読み書きできる"],
    f2h: ["在「客户 A 改版」和「年度预算」· 11-21", "In “Client A redesign” and “Annual budget” · Nov 21", "「クライアントA リニューアル」と「年間予算」· 11/21"],
    f3: ["这台电脑上的「~/Downloads」可以读取", "“~/Downloads” on this device can be read", "この端末の「~/Downloads」を読み取れる"],
    f3h: ["你在系统窗口里选的 · 11-18", "Chosen in the system window · Nov 18", "システムの画面で選択 · 11/18"],
    a1: ["AI 可以直接改文件、跑常用命令（高效）", "AI can change files and run common commands (Efficient)", "AI がファイルの変更とよく使うコマンドの実行をできる（効率重視）"],
    a1h: ["在「客户 A 改版」· 11-20", "In “Client A redesign” · Nov 20", "「クライアントA リニューアル」· 11/20"],
    a2: ["Coding 可以推送到远端仓库（git push）", "Coding can push to the remote repository (git push)", "Coding がリモートリポジトリにプッシュできる（git push）"],
    a2h: ["在「客户 A 改版」· 11-28", "In “Client A redesign” · Nov 28", "「クライアントA リニューアル」· 11/28"],
    aNote: ["子任务、工作流和定时任务沿用这里的放行，不会另外再问。", "Sub-tasks, workflows, and scheduled tasks follow these permissions and won’t ask again.", "サブタスク、ワークフロー、定期タスクもここでの許可に従い、改めて確認しません。"],
    p1: ["「会议签到」可以直接读写这台电脑上的文件", "“Meeting check-in” can read and change files on this device", "「会議チェックイン」がこの端末のファイルを直接読み書きできる"],
    p2: ["「会议签到」可以自己联网", "“Meeting check-in” can connect to the internet on its own", "「会議チェックイン」が自分でネットワークに接続できる"],
    p1h: ["所有空间 · 11-25", "All spaces · Nov 25", "すべてのスペース · 11/25"],
    pRevokedRow: ["已收回 · 插件照常开着，只是不再直接读写这台电脑上的文件", "Taken back · The plugin stays on but no longer reads or changes files on this device directly", "取り消しました · プラグインはそのまま使えますが、この端末のファイルを直接読み書きしなくなりました"],
    reallow: ["重新允许", "Allow again", "もう一度許可"], pluginOff: ["停用插件", "Turn off plugin", "プラグインを停止"],
    pRevokedToast: ["已收回「会议签到」直接读写本机文件，它的其他功能照常。", "“Meeting check-in” can no longer change files on this device directly. Everything else it does still works.", "「会議チェックイン」による端末ファイルの直接読み書きを取り消しました。ほかの機能はそのまま使えます。"],
    pNote: ["已启用的插件互相调用不需要放行；只有直接用本机文件或自己联网的才列在这里。", "Enabled plugins can use each other without asking. Only direct access to your files or the internet is listed here.", "有効なプラグイン同士の呼び出しに許可は不要です。ファイルへの直接アクセスや独自のネット接続だけをここに表示します。"],
    e1: ["GitHub（MCP）：读取仓库、创建 issue", "GitHub (MCP): read repositories and create issues", "GitHub（MCP）：リポジトリの読み取り、issue の作成"],
    e1h: ["所有空间 · 你连接时 · 11-10", "All spaces · When you connected it · Nov 10", "すべてのスペース · 接続したとき · 11/10"],
    e2: ["网站 docs.google.com：助理可以点击、滚动和填写", "docs.google.com: the assistant can click, scroll, and fill in", "docs.google.com：アシスタントがクリック、スクロール、入力できる"],
    e2h: ["这台电脑 · 11-26", "This device · Nov 26", "この端末 · 11/26"],
    e3: ["桌面应用「备忘录」：助理可以操作", "Notes app: the assistant can operate it", "「メモ」アプリ：アシスタントが操作できる"],
    e3h: ["这台电脑 · 11-27", "This device · Nov 27", "この端末 · 11/27"],
    e4: ["外部 AI 会话：可以读取 Claude Code 和 Codex 的会话", "External AI sessions: can read Claude Code and Codex sessions", "外部 AI セッション：Claude Code と Codex のセッションを読み取れる"],
    e4h: ["所有空间 · 11-12", "All spaces · Nov 12", "すべてのスペース · 11/12"],
    t1: ["定时任务「每周一简报」可以读取「客户 A 改版」", "Scheduled task “Monday brief” can read “Client A redesign”", "定期タスク「月曜のブリーフ」が「クライアントA リニューアル」を読み取れる"],
    t1h: ["新建任务时自动给的 · 11-21", "Given when you created the task · Nov 21", "タスク作成時に自動で付与 · 11/21"],
    t2: ["个人空间可以使用「客户 A 改版」", "Personal space can use “Client A redesign”", "個人スペースが「クライアントA リニューアル」を利用できる"],
    t2h: ["在「空间配置」里勾选 · 11-29", "Checked in Space settings · Nov 29", "「スペース設定」でチェック · 11/29"],
    t3: ["引用了「年度预算」里的《Q4 预算 v3》", "References “Q4 budget v3” from “Annual budget”", "「年間予算」の「Q4 予算 v3」を参照"],
    t3h: ["在「客户 A 改版」· 11-22", "In “Client A redesign” · Nov 22", "「クライアントA リニューアル」· 11/22"],
    d1: ["网站 ads.example.com：助理不能使用", "ads.example.com: the assistant can’t use it", "ads.example.com：アシスタントは利用できない"],
    d1h: ["这台电脑 · 11-24", "This device · Nov 24", "この端末 · 11/24"],
    floor: ["密码、钥匙串和系统设置这些地方始终受保护，不能也不需要在这里放行。", "Passwords, the keychain, and system settings are always protected and can’t be allowed here.", "パスワード、キーチェーン、システム設定は常に保護されており、ここで許可することはできません。"],
    revokedRow: ["已撤销 · 正在进行的推送已停下", "Revoked · The push in progress stopped", "取り消しました · 進行中のプッシュは止まりました"],
    revokedToast: ["已撤销「Coding 可以推送到远端仓库」。", "Revoked “Coding can push to the remote repository.”", "「Coding のプッシュ」を取り消しました。"],

    // 审批卡
    apMe: ["登录页改完就推上去吧。", "Finish the login page and push it.", "ログインページを仕上げたらプッシュして。"],
    apAi: ["登录页改好了：3 个文件，检查都通过。接下来推送到 GitHub。", "The login page is done: 3 files changed and all checks passed. Next I’ll push to GitHub.", "ログインページを修正しました。3 ファイル、チェックはすべて通過しました。次に GitHub へプッシュします。"],
    yourTurn: ["轮到你", "Your turn", "あなたの番"],
    apTitle: ["Coding 想推送到远端仓库", "Coding wants to push to the remote repository", "Coding がリモートリポジトリへのプッシュを求めています"],
    apBody: ["把 3 个提交发到 GitHub 上的 client-a/web。", "Sends 3 commits to client-a/web on GitHub.", "GitHub の client-a/web に 3 件のコミットを送ります。"],
    apBatchTitle: ["Coding 有 3 件事要你点头", "Coding needs your OK for 3 things", "Coding が 3 件の確認を求めています"],
    apBatchBody: ["都会发到 GitHub 上的 client-a/web。", "All of them go to client-a/web on GitHub.", "いずれも GitHub の client-a/web に送られます。"],
    p3: ["「旧版周报」可以直接读写这台电脑上的文件", "“Old weekly report” can read and change files on this device", "「旧週報」がこの端末のファイルを直接読み書きできる"],
    p3h: ["这个插件已经不在了 · 重新装上后照旧生效", "This plugin isn’t installed anymore · Works again if you reinstall it", "このプラグインは現在ありません · 入れ直すとそのまま有効"],
    goneTag: ["原对象已不在", "No longer here", "元の対象はありません"],
    prTitle: ["提示词", "Prompts", "プロンプト"],
    prCrumb: ["能力包 › 提示词", "AI kits › Prompts", "AIキット › プロンプト"],
    prLead: ["系统和各插件交给 AI 的说明文字。改了保存就生效，随时可以恢复默认。", "The instructions Molis Work and your plugins give the AI. Changes take effect when you save, and you can restore the default anytime.", "Molis Work とプラグインが AI に渡す説明文です。保存するとすぐ反映され、いつでも既定に戻せます。"],
    prAll: ["全部", "All", "すべて"], prEdited: ["我改过的", "Edited by me", "編集済み"],
    prSearch: ["按名字或文字找", "Search by name or text", "名前や本文で検索"],
    prSys: ["系统", "Molis Work", "システム"], prPlug: ["插件", "Plugins", "プラグイン"],
    pr1: ["回复的口吻", "Reply tone", "返信の口調"], pr1h: ["助理、角色 · 默认", "Assistant, characters · Default", "アシスタント・ロール · 既定"],
    pr2: ["写周报", "Weekly report", "週報の作成"], pr2h: ["助理 · 你改过", "Assistant · Edited", "アシスタント · 編集済み"],
    pr3: ["整理会议纪要", "Meeting notes", "議事録の整理"], pr3h: ["会议签到 · 默认", "Meeting check-in · Default", "会議チェックイン · 既定"],
    pr4: ["代码改动说明", "Change summary", "変更内容の説明"], pr4h: ["Coding · 默认", "Coding · Default", "Coding · 既定"],
    prEdit: ["编辑", "Edit", "編集"], prReset: ["恢复默认", "Restore default", "既定に戻す"], prSave: ["保存", "Save", "保存"], prCancel: ["取消", "Cancel", "キャンセル"],
    prBody: ["每周五下午，把这一周各项目的进展整理成一份周报：先写三句话的总述，再按项目列出完成了什么、卡在哪里、下周打算。语气平实，不堆形容词。", "Every Friday afternoon, turn this week’s progress into a weekly report: start with a three-sentence summary, then for each project list what’s done, what’s stuck, and next week’s plan. Keep it plain.", "毎週金曜の午後、今週の各プロジェクトの進捗を週報にまとめる。まず 3 文の要約、次にプロジェクトごとに完了・課題・来週の予定。平易な文体で。"],
    prSaved: ["已保存，下一轮对话起生效。", "Saved. Takes effect from the next conversation turn.", "保存しました。次の会話から反映されます。"],
    prFoot: ["改提示词不会改变任何权限：能读写哪些文件夹、能做哪些事，都以「权限与放行」为准。", "Changing a prompt never changes permissions. What the AI can read, change, or do is set in Settings › Permissions.", "プロンプトを変えても権限は変わりません。読み書きや操作の範囲は「設定 › 権限と許可」で決まります。"],
    deny: ["不允许", "Don’t allow", "許可しない"], once: ["仅允许本次", "Allow once", "今回のみ許可"], always: ["允许（长期有效）", "Always allow", "許可（今後も有効）"],
    apQ2: ["推送标签到 client-a/web", "Push tags to client-a/web", "client-a/web にタグをプッシュ"],
    apQ3: ["在 client-a/web 开一个拉取请求", "Open a pull request on client-a/web", "client-a/web でプルリクエストを作成"],
    apQueue: ["后面还有 2 件。和这件同类的，按你这次的选择处理，不再问；不同类的再逐件问你。", "2 more after this. Anything of the same kind follows your choice here; anything different gets its own card.", "このあと 2 件。同じ種類はここでの選択に従い、別の種類だけ改めて確認します。"],
    apStep: ["第 {n} 件，共 3 件", "{n} of 3", "3 件中 {n} 件目"],
    apWaiting: ["等上一件", "Up next", "次に表示"],
    apCovered: ["同类，按刚才的长期允许直接继续", "Same kind · Continued under the permission you just gave", "同じ種類 · 先ほどの許可でそのまま続行"],
    apQ2Done: ["已推送标签到 client-a/web", "Pushed tags to client-a/web", "client-a/web にタグをプッシュしました"],
    apTitle3: ["Coding 想在 client-a/web 开一个拉取请求", "Coding wants to open a pull request on client-a/web", "Coding が client-a/web でのプルリクエスト作成を求めています"],
    apBody3: ["这是另一类事，刚才的允许不包括它。", "This is a different kind of action, so the permission you just gave doesn’t cover it.", "別の種類の操作なので、先ほどの許可には含まれません。"],
    newDir: ["新加的文件夹", "New folder", "追加したフォルダー"], newDirh: ["刚加进来，默认可读写", "Just added · read and write by default", "追加したばかり · 既定で読み書き"],
    apFoot: ["长期有效的可以随时在「设置 › 权限与放行」撤销。", "You can revoke this anytime in Settings › Permissions.", "「設定 › 権限と許可」でいつでも取り消せます。"],
    apDone: ["已允许（长期有效）· 正在推送", "Always allowed · Pushing now", "許可しました（今後も有効）· プッシュ中"],
    apDoneLink: ["在设置里查看", "View in Settings", "設定で確認"],
    apPushed: ["已推送到 client-a/web。", "Pushed to client-a/web.", "client-a/web にプッシュしました。"],

    // 文件夹
    foldersLead: ["这个项目用到的本机文件夹。新加的默认可读写，哪个只想给 AI 看，就单独改成「只读」。", "Local folders this project uses. New folders can read and write; switch any of them to read-only.", "このプロジェクトで使うローカルフォルダーです。追加したフォルダーは既定で読み書きでき、必要なものだけ「読み取り専用」に変えられます。"],
    addFolder: ["添加文件夹", "Add folder", "フォルダーを追加"],
    ro: ["只读", "Read-only", "読み取り専用"], rw: ["可读写", "Read and write", "読み書き"],
    removeDir: ["移除", "Remove", "外す"],
    dir1: ["客户A", "ClientA", "ClientA"], dir1h: ["AI、终端和 Git 可以在这里新建和修改", "AI, terminal, and Git can create and change files here", "AI・ターミナル・Git がここで作成・変更できます"],
    dir2: ["共享输出", "SharedOutput", "SharedOutput"], dir2h: ["「年度预算」也在用这个文件夹", "“Annual budget” also uses this folder", "「年間予算」もこのフォルダーを使っています"],
    dir3: ["品牌规范", "Brand guide", "ブランドガイド"], dir3h: ["实际位置 /Volumes/Share/brand", "Actual location /Volumes/Share/brand", "実際の場所 /Volumes/Share/brand"],
    roHint: ["AI、终端和 Git 只看不改", "AI, terminal, and Git only read here", "AI・ターミナル・Git は読むだけです"],
    dirToast: ["「品牌规范」改成只读了，AI、终端和 Git 不会再改这里的文件。", "“Brand guide” is now read-only. AI, terminal, and Git won’t change files here.", "「ブランドガイド」を読み取り専用にしました。AI・ターミナル・Git はここのファイルを変更しません。"],
    dirShared: ["同一个文件夹可以被几个项目一起用，各自设读写。", "Several projects can use the same folder, each with its own setting.", "同じフォルダーを複数のプロジェクトで使え、読み書きはそれぞれで設定します。"],
    guideRead: ["项目里的 AGENTS.md 和 CLAUDE.md 会直接读，不用另外打开。", "AGENTS.md and CLAUDE.md in these folders are read automatically.", "これらのフォルダーの AGENTS.md と CLAUDE.md は自動で読み込みます。"],

    // 安装单
    installSource: ["Molis Work 安装确认", "Molis Work install", "Molis Work インストール確認"],
    plName: ["会议签到", "Meeting check-in", "会議チェックイン"],
    plSum: ["扫码签到，自动整理缺席名单", "Scan to check in and get an absence list automatically", "QR でチェックインし、欠席リストを自動で作成"],
    plWhere: ["装进「客户 A 改版」", "Into “Client A redesign”", "「クライアントA リニューアル」に追加"],
    plFrom: ["来自你选的安装包", "From the package you chose", "選択したパッケージから"],
    accessTitle: ["装好后它可以", "Once installed, it can", "インストール後にできること"],
    acFiles: ["直接读写这台电脑上的文件", "Read and change files on this device directly", "この端末のファイルを直接読み書きする"],
    acFilesWhy: ["插件说明：读取你导出的签到表 CSV", "From the plugin: reads the check-in CSV you export", "プラグインの説明：書き出したチェックイン表 CSV を読み取ります"],
    acNet: ["自己连接网络", "Connect to the internet on its own", "自分でネットワークに接続する"],
    acNetWhy: ["插件说明：把签到结果同步到 calendar.example.com", "From the plugin: syncs check-ins to calendar.example.com", "プラグインの説明：チェックイン結果を calendar.example.com に同期します"],
    insFootLocal: ["点「{b}」就是同意。之后可以在「设置 › 权限与放行」单独收回其中一项，也可以随时停用或卸载这个插件。", "Choosing {b} means you agree. Later you can take back either one in Settings › Permissions, or turn off or uninstall the plugin anytime.", "「{b}」を押すと同意したことになります。あとから「設定 › 権限と許可」で個別に取り消せます。プラグインの停止やアンインストールもいつでもできます。"],
    apOrigin: ["来自 {p}", "From {p}", "{p} から"],
    dirOut: ["默认输出文件夹", "Default output folder", "既定の出力フォルダー"], dirOuth: ["还没建，第一次有东西写入时自动建好", "Not created yet · Made the first time something is saved here", "まだありません · 初めて保存するときに作成されます"],
    insFootPlain: ["它只通过 Molis Work 读写文件和联网，不直接碰你的电脑。", "It only uses files and the internet through Molis Work and doesn’t touch your device directly.", "ファイルとネットワークは Molis Work を通してのみ使い、端末に直接は触れません。"],
    notNow: ["先不装", "Not now", "今はしない"], install: ["安装", "Install", "インストール"], replace: ["替换", "Replace", "置き換える"],
    replaceAlert: ["这会替换已有的「会议签到」，并沿用它的数据和授权。", "This replaces your existing “Meeting check-in” and keeps its data and permissions.", "既存の「会議チェックイン」を置き換え、データと許可はそのまま引き継ぎます。"],
    installed: ["装好了，已经放进「客户 A 改版」的工具栏。", "Installed and added to the “Client A redesign” toolbar.", "インストールして「クライアントA リニューアル」のツールバーに追加しました。"],
    openPlugin: ["打开会议签到", "Open Meeting check-in", "会議チェックインを開く"],
    plugins: ["插件", "Plugins", "プラグイン"],

    // ③ 助理（瘦身后）
    asLead: ["个人助理什么时候提醒你、每天用多少。", "When your assistant reminds you, and how much it uses each day.", "アシスタントが知らせるタイミングと、1 日に使う量。"],
    asRemind: ["提醒", "Reminders", "お知らせ"], asQuiet: ["不提醒的地方", "Places to stay quiet", "知らせない場所"],
    asQuietHint: ["选几处专心做事的地方，助理在那里不打扰", "Pick places where you want to focus", "集中したい場所ではアシスタントが知らせません"],
    asPause: ["暂停提醒", "Pause reminders", "お知らせを一時停止"], asPauseHint: ["到点自动恢复", "Resumes automatically", "時間になると自動で再開"],
    asLook: ["回看最近", "Look back over", "振り返る期間"], asLookHint: ["主动回看时看多长时间的动静", "How far back the assistant looks when it checks in", "アシスタントが振り返る期間"],
    asReport: ["个人报告", "Personal report", "個人レポート"], asReportHint: ["每天早上 8:30 准备好", "Ready at 8:30 every morning", "毎朝 8:30 に用意します"],
    asUsage: ["每日用量", "Daily usage", "1 日の使用量"], asUsageHint: ["到上限后助理会停下并告诉你", "The assistant stops and lets you know at the limit", "上限に達するとアシスタントは止まってお知らせします"],
    uNone: ["不限", "No limit", "制限なし"], uLight: ["轻量", "Light", "少なめ"], uDaily: ["日常", "Daily", "ふつう"], uHeavy: ["高频", "Heavy", "多め"],
    asComputer: ["使用电脑", "Use this computer", "コンピューターの操作"], asComputerHint: ["助理可以看屏幕、操作别的应用；每个应用第一次会问你", "The assistant can see the screen and use other apps. It asks the first time for each app", "画面を見てほかのアプリを操作できます。アプリごとに最初の 1 回だけ確認します"],
    asOff: ["不让碰的应用", "Apps to keep off-limits", "触れさせないアプリ"], asOffVal: ["6 个", "6 apps", "6 個"],
    h48: ["48 小时", "48 hours", "48 時間"], choose: ["选择", "Choose", "選択"], pause: ["暂停", "Pause", "一時停止"],
  };
  const LANGS = ["zh", "en", "ja"];
  let lang = LANGS.includes(q.get("lang")) ? q.get("lang") : "zh";
  const t = (k, a = {}) => { const v = D[k]; if (!v) return k; let s = v[LANGS.indexOf(lang)] ?? v[0]; for (const [n, x] of Object.entries(a)) s = s.replaceAll(`{${n}}`, x); return s; };

  /* —— 组件板实件的写法（与 plugin-sdk/ui 的 HTML 一致）—— */
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const ic = (n) => `<svg aria-hidden="true"><use href="#icon-${n}"></use></svg>`;
  const btn = (label, { v = "secondary", icon, attrs = "" } = {}) => icon === "chevron-down" ? `<button type="button" class="mw-btn mw-btn--${v} mw-btn--sm" data-slot="button" ${attrs}><span data-slot="button-label">${esc(label)}</span>${ic(icon)}</button>` : `<button type="button" class="mw-btn mw-btn--${v} mw-btn--sm" data-slot="button" ${attrs}>${icon ? ic(icon) : ""}<span data-slot="button-label">${esc(label)}</span></button>`;
  const sw = (on, attrs = "") => `<span class="mw-switch" data-slot="switch"><input type="checkbox" role="switch"${on ? " checked" : ""} ${attrs}><span class="mw-switch__track" aria-hidden="true"></span></span>`;
  const chk = (on, attrs = "") => `<input class="mw-check" data-slot="checkbox" type="checkbox"${on ? " checked" : ""} ${attrs}>`;
  const seg = (label, items) => `<div class="mw-toggle-group" data-slot="toggle-group" role="group" aria-label="${esc(label)}">${items.map(([v, l, cur]) => `<button type="button" class="mw-toggle${cur ? " is-current" : ""}" aria-pressed="${cur ? "true" : "false"}" value="${v}">${esc(l)}</button>`).join("")}</div>`;
  const section = (title, body, { action = "", lead = "" } = {}) => `<section class="mw-settings-section" data-slot="settings-section">${title ? `<header class="mw-settings-section__head"><h2>${esc(title)}</h2>${action}</header>` : ""}${lead}<div class="mw-settings-section__rows">${body}</div></section>`;
  const row = (name, hint, control, tag = "div") => `<${tag} class="mw-setting-row" data-slot="setting-row"><span class="mw-setting-row__copy"><strong>${esc(name)}</strong>${hint ? `<span>${esc(hint)}</span>` : ""}</span>${control ? `<span class="mw-setting-row__control">${control}</span>` : ""}</${tag}>`;
  const toast = (msg, action) => `<div class="up-toast-dock"><div class="mw-toast" data-slot="toast" role="status" data-mw-state="done"><span>${esc(msg)}</span>${action ? `<button type="button" class="mw-toast__action">${esc(action)}</button>` : ""}</div></div>`;
  const alert = (title, tone = "warning") => `<div class="mw-alert mw-alert--${tone}" data-slot="alert" role="status"><strong class="mw-alert__title">${ic("circle-alert")}<span>${esc(title)}</span></strong></div>`;
  const ORIGIN = { hand: ["user", "oHand"], install: ["package", "oInstall"], approve: ["check", "oApprove"], deny: ["blocked", "oDeny"] };
  const origin = (o) => `<span class="up-origin">${ic(ORIGIN[o][0])}${esc(t(ORIGIN[o][1]))}</span>`;

  /* —— 窗口骨架 —— */
  const frame = (tab, body, home) => `<div class="up-top"><span class="up-top-tab">${ic("home")} ${esc(home ? t("personal") : t("pA"))}</span><span class="up-top-tab">${esc(t("projectHome"))}</span><span class="up-top-ear">${ic(tab[0])} ${esc(tab[1])}</span><span class="up-top-tab">${ic("plus")}</span></div><div class="up-sheet">${body}</div><div></div>`;

  /* —— 设置目录 —— */
  const GLOBAL_NAV = [
    ["gDevice", [["sun", "nAppearance"], ["refresh", "nRun"], ["activity", "nDiag"]]],
    ["gPersonal", [["network", "nSync"], ["bookmark", "nMemory"], ["database", "nRecords"]]],
    ["gAi", [["key", "nModels"], ["message", "nAssistant"], ["user", "nCharacters"], ["sparkles", "nKit"]]],
    ["gTools", [["link", "nConn"], ["terminal", "nTools"]]],
    ["gPerm", [["lock", "nPerm"]]],
    ["gPlugins", [["code", "Coding"], ["archive", "Shelf"]]],
  ];
  const SPACE_NAV = (personal) => [["tune", "sGeneral"], ...(personal ? [["share", "sCross"]] : []), ["folder", "sFolders"], ["book", "sGuidance"],
    ["bookmark", "nMemory"], ["file", "sKnowledge"], ["package", "nPluginsAll"], ["sparkles", "nKit"], ["user", "nCharacters"], ["lock", "nPerm"]];
  const navItem = ([icon, key], cur) => `<a class="up-nav-item" ${cur === key ? 'aria-current="page"' : ""}>${ic(icon)}<span>${esc(D[key] ? t(key) : key)}</span></a>`;
  const nav = (mode, cur, personal = false) => `<nav class="up-nav" aria-label="${esc(t("settings"))}">
      <div class="up-nav-title">${ic("settings")} ${esc(mode === "space" ? t("spaceSettings") : t("settings"))}</div>
      <div class="up-nav-scope">${seg("scope", [["g", t("scopeGlobal"), mode === "global"], ["s", t("scopeSpace"), mode === "space"]])}</div>
      <input class="mw-input" data-slot="input" type="search" placeholder="${esc(t("filter"))}">
      ${mode === "space" ? `<div class="up-nav-identity"><strong>${esc(personal ? t("personal") : t("pA"))}</strong><span>${esc(t("spaceSettings"))}</span></div>` + SPACE_NAV(personal).map((i) => navItem(i, cur)).join("")
        : GLOBAL_NAV.map(([g, items]) => `<div class="up-nav-group">${esc(t(g))}</div>${items.map((i) => navItem(i, cur)).join("")}`).join("")}
    </nav>`;
  const settings = (navHtml, page, extra = "") => `<div class="up-settings">${navHtml}<div class="up-docarea"><div class="up-page">${page}</div></div></div>${extra}`;
  const head = (title, lead) => `<header class="up-page-head"><div><h1>${esc(title)}</h1>${lead ? `<p>${esc(lead)}</p>` : ""}</div></header>`;

  /* —— ① 跨空间使用 —— */
  const SPACES = [["pA", "pAh", true], ["pB", "pBh", true], ["pC", "pCh", false], ["pD", "pDh", true], ["pE", "pEh", false]];
  function crossPage(s) {
    const on = s !== "off";
    const empty = s === "empty";
    const ticks = SPACES.map(([n, h, c]) => [n, h, s === "revoked" && n === "pB" ? false : c]);
    const ways = `<div class="up-ways"${on ? "" : " data-off"}>
        <div class="up-way"><span class="up-way-icon">${ic("eye")}</span><div><strong>${esc(t("wayIn"))}</strong><span>${esc(t("wayInBody"))}</span></div></div>
        <div class="up-ways-mid">${ic("switch")}</div>
        <div class="up-way"><span class="up-way-icon">${ic("sparkles")}</span><div><strong>${esc(t("wayOut"))}</strong><span>${esc(t("wayOutBody"))}</span></div></div>
      </div><div class="up-ways-safe">${ic("shield")}${esc(t("waySafe"))}</div>`;
    const n = ticks.filter((x) => x[2]).length;
    const list = empty
      ? `<div class="mw-empty" data-slot="empty"><strong class="mw-empty__title">${esc(t("emptyTitle"))}</strong><p class="mw-empty__body">${esc(t("emptyBody"))}</p>${btn(t("newProject"), { icon: "plus" })}</div>`
      : `<div class="up-list-head"><input class="mw-input" data-slot="input" type="search" placeholder="${esc(t("searchSpaces"))}"${on ? "" : " disabled"}>${btn(t("selectAll"), { v: "ghost", attrs: on ? "" : "disabled" })}<span class="up-count">${esc(t("count", { n: on ? n : 0, t: ticks.length }))}</span></div>`
        + ticks.map(([name, hint, c]) => `<label class="up-pick"${on ? "" : " data-off"}${s === "revoked" && name === "pB" ? " data-gone" : ""}>${chk(on && c, on ? "" : "disabled")}<span class="up-pick-tile">${ic("folder")}</span><span class="up-pick-copy"><strong>${esc(t(name))}</strong><span>${esc(t(hint))}</span></span>${on && c ? `<span class="up-pick-state">${esc(t("allowed"))}</span>` : ""}</label>`).join("")
        + row(t("autoNew"), t("autoNewHint"), sw(false, on ? "" : "disabled"), "label");
    const page = head(t("sCross"), t("crossLead"))
      + section("", row(t("crossSwitch"), on ? t("crossOnHint") : t("crossOffHint"), sw(on), "label"))
      + section(t("waysTitle"), ways)
      + section(t("listTitle"), list)
      + `<p class="up-foot-note">${ic("link")}<span>${esc(t("refsNote"))}</span></p>`;
    return settings(nav("space", "sCross", true), page, s === "revoked" ? toast(t("revokedSpace"), t("restore")) : "");
  }

  /* —— 助理里问到没勾选的空间 —— */
  function askView(s) {
    const tail = s === "granted"
      ? `<div class="up-receipt">${ic("check")}<span>${esc(t("askReceipt"))}</span><a>${esc(t("askOpen"))}</a></div><div class="up-msg-ai"><small>${esc(t("assistant"))}</small>${esc(t("askDone"))}</div>`
      : `<div class="up-msg-ai"><small>${esc(t("assistant"))}</small><p style="margin:0 0 10px">${esc(t("askAi"))}</p><div style="display:flex;gap:8px;flex-wrap:wrap">${btn(t("askAllow"), { v: "primary", icon: "check" })}${btn(t("askOpen"), { v: "ghost" })}</div></div>`;
    return workbench(t("assistant"), `<div class="up-msg-me">${esc(t("askMe"))}</div>${tail}`, true);
  }
  function workbench(title, chat, personal = false) {
    return `<div class="up-work"><div class="up-work-stage"><h1>${esc(personal ? t("personal") : t("pA"))}</h1>
        <div class="up-ghost" style="height:120px;margin-bottom:16px"></div><div style="display:grid;grid-template-columns:1fr 1fr;gap:16px"><div class="up-ghost" style="height:220px"></div><div class="up-ghost" style="height:220px"></div></div></div>
      <div class="up-chat"><div class="up-chat-head">${ic(personal ? "message" : "code")} ${esc(title)}</div><div class="up-chat-body">${chat}</div>
      <div class="up-chat-foot"><div class="up-composer">${esc(t("composer"))}</div></div></div></div>`;
  }

  /* —— ② 权限与放行 —— */
  const GRANTS = [
    ["grpFolders", [["folder", "f1", "f1h", "hand", "makeRo", "space"], ["folder", "f2", "f2h", "hand", "makeRo", "space"], ["folder-open", "f3", "f3h", "hand", "revoke", "device"]]],
    ["grpAi", [["zap", "a1", "a1h", "hand", "makeCareful", "space"], ["git-branch", "a2", "a2h", "approve", "revoke", "space"]], "aNote"],
    ["grpPlugins", [["file", "p1", "p1h", "install", "revoke", "home"], ["globe", "p2", "p1h", "install", "revoke", "home"], ["package", "p3", "p3h", "install", "revoke", "home"]], "pNote"],
    ["grpExt", [["link", "e1", "e1h", "hand", "revoke", "home"], ["globe", "e2", "e2h", "approve", "revoke", "device"], ["system", "e3", "e3h", "approve", "revoke", "device"], ["terminal", "e4", "e4h", "hand", "turnOff", "home"]]],
    ["grpTime", [["clock", "t1", "t1h", "hand", "revoke", "space"], ["share", "t2", "t2h", "hand", "revoke", "home"], ["link", "t3", "t3h", "hand", "revoke", "space"]]],
    ["grpDeny", [["blocked", "d1", "d1h", "deny", "unblock", "device"]]],
  ];
  function permPage(s, inSpace) {
    const scope = ["device", "home", "space"].includes(s) ? s : "all";
    const revoked = s === "revoked", pRev = s === "pluginRevoked";
    const keep = (sc) => scope === "all" || sc === scope;
    const all = GRANTS.flatMap(([, rows]) => rows).filter((r) => r[3] !== "deny" && keep(r[5]));
    const by = (o) => all.filter((r) => r[3] === o).length;
    const scopeBar = `<div class="up-scope">${seg("scope", [["all", t("scAll"), scope === "all"], ["device", t("scDevice"), scope === "device"], ["home", t("scHome"), scope === "home"], ["space", t("pA"), scope === "space"]])}</div>`;
    const sum = `<div class="up-sum"><span><b>${esc(t("sumTotal", { n: all.length }))}</b></span><span>${ic("user")}${esc(t("oHand"))} <b>${by("hand")}</b></span><span>${ic("package")}${esc(t("oInstall"))} <b>${by("install")}</b></span><span>${ic("check")}${esc(t("oApprove"))} <b>${by("approve")}</b></span></div>`;
    const tools = `<div class="up-tools"><input class="mw-input" data-slot="input" type="search" placeholder="${esc(t("searchPerm"))}">${btn(t("filterOrigin"), { icon: "filter" })}</div>`;
    const body = GRANTS.map(([g, rows, note]) => {
      const shown = rows.filter((r) => keep(r[5]));
      if (!shown.length) return "";
      const lines = shown.map(([icon, name, hint, o, act]) => {
        const gone = (revoked && name === "a2") || (pRev && name === "p1"), plug = name === "p1" || name === "p2";
        const away = name === "p3";
        return `<div class="up-grant"${gone ? " data-revoked" : ""}${away ? " data-away" : ""}><span class="up-grant-tile">${ic(icon)}</span><span class="up-grant-copy"><strong>${esc(t(name))}${away ? `<em class="up-away-tag">${esc(t("goneTag"))}</em>` : ""}</strong><span>${esc(gone ? t(name === "p1" ? "pRevokedRow" : "revokedRow") : t(hint))}${name === "t2" && !gone ? ` · <a class="up-quiet-link">${esc(t("openSpace"))}</a>` : ""}${plug ? ` · <a class="up-quiet-link">${esc(t("pluginOff"))}</a>` : ""}</span></span>${origin(o)}${gone ? btn(t(name === "p1" ? "reallow" : "restore"), { v: "ghost" }) : btn(t(act))}</div>`;
      }).join("") + (note ? `<div class="up-grant-note">${esc(t(note))}</div>` : "");
      return section(t(g), lines);
    }).join("");
    const page = head(t("nPerm"), t("permLead")) + scopeBar + sum + tools + body + `<p class="up-foot-note">${ic("lock")}<span>${esc(t("floor"))}</span></p>`;
    const navHtml = inSpace ? nav("space", "nPerm") : nav("global", "nPerm");
    return settings(navHtml, page, revoked ? toast(t("revokedToast"), t("restore")) : pRev ? toast(t("pRevokedToast"), t("restore")) : "");
  }

  /* —— 审批卡 —— */
  const fromGit = () => `<span class="up-ask-origin">${ic("git-branch")}${esc(t("apOrigin", { p: "Git" }))}</span>`;
  function approveView(s) {
    const foot = () => `<div class="up-ask-foot">${btn(t("deny"), { v: "ghost" })}<span class="up-grow"></span>${btn(t("once"))}${btn(t("always"), { v: "primary" })}</div><div class="up-ask-note">${esc(t("apFoot"))}</div>`;
    let card;
    if (s === "done") card = `<div class="up-receipt">${ic("check")}<span>${esc(t("apDone"))}</span><a>${esc(t("apDoneLink"))}</a></div><div class="up-msg-ai"><small>Coding</small>${esc(t("apPushed"))}</div>`;
    else if (s === "batch") {
      const queued = (k, n) => `<div class="up-ask-queued">${ic("clock")}<span><strong>${esc(t(k))}</strong><small>${esc(t("apStep", { n }))}</small></span><span class="up-grow"></span><span class="up-ask-wait">${esc(t("apWaiting"))}</span></div>`;
      card = `<div class="up-ask" role="group"><div class="up-ask-head">${ic("status-needs-you")}${esc(t("yourTurn"))}<span class="up-grow"></span><small>${esc(t("apStep", { n: 1 }))}</small></div><div class="up-ask-body"><strong>${esc(t("apTitle"))}</strong>${fromGit()}<p>${esc(t("apBody"))}</p><code class="up-ask-cmd">git push origin feature/login</code></div>${foot()}</div>`
        + `<div class="up-ask-queue" aria-label="${esc(t("apQueue"))}"><p>${esc(t("apQueue"))}</p>${queued("apQ2", 2)}${queued("apQ3", 3)}</div>`;
    }
    else if (s === "after") {
      card = `<div class="up-receipt">${ic("check")}<span>${esc(t("apDone"))}</span><a>${esc(t("apDoneLink"))}</a></div>`
        + `<div class="up-receipt up-receipt--quiet">${ic("check")}<span>${esc(t("apQ2Done"))} · ${esc(t("apCovered"))}</span></div>`
        + `<div class="up-ask" role="group"><div class="up-ask-head">${ic("status-needs-you")}${esc(t("yourTurn"))}<span class="up-grow"></span><small>${esc(t("apStep", { n: 3 }))}</small></div><div class="up-ask-body"><strong>${esc(t("apTitle3"))}</strong>${fromGit()}<p>${esc(t("apBody3"))}</p><code class="up-ask-cmd">gh pr create --fill</code></div>${foot()}</div>`;
    }
    else card = `<div class="up-ask" role="group"><div class="up-ask-head">${ic("status-needs-you")}${esc(t("yourTurn"))}</div><div class="up-ask-body"><strong>${esc(t("apTitle"))}</strong>${fromGit()}<p>${esc(t("apBody"))}</p><code class="up-ask-cmd">git push origin feature/login</code></div>${foot()}</div>`;
    return workbench("Coding", `<div class="up-msg-me">${esc(t("apMe"))}</div><div class="up-msg-ai"><small>Coding</small>${esc(t("apAi"))}</div>${card}`);
  }

  /* —— 文件夹（项目设置）—— */
  function foldersView(s) {
    const roNow = s === "switched";
    const dir = (name, path, hint, mode, extraIcon) => `<div class="up-dir"><span class="up-grant-tile">${ic("folder")}</span><span class="up-dir-copy"><strong>${esc(name)}</strong><code>${esc(path)}</code><span>${extraIcon ? ic(extraIcon) : ""}${esc(hint)}</span></span>${seg("mode", [["ro", t("ro"), mode === "ro"], ["rw", t("rw"), mode === "rw"]])}${btn(t("removeDir"), { v: "ghost" })}</div>`;
    const body = dir(t("dir1"), "~/Work/ClientA", t("dir1h"), "rw")
      + dir(t("dir2"), "~/Work/SharedOutput", t("dir2h"), "rw", "share")
      + dir(t("dir3"), "~/Docs/brand", roNow ? t("roHint") : t("dir3h"), roNow ? "ro" : "rw", roNow ? "" : "link")
      + dir(t("dirOut"), "~/Molis Work/ClientA", t("dirOuth"), "rw", "clock")
      + (s === "added" ? dir(t("newDir"), "~/Work/ClientA-assets", t("newDirh"), "rw", "plus") : "");
    const page = head(t("sFolders"), t("foldersLead")) + section("", body, { action: "" })
      + `<div style="margin-top:12px">${btn(t("addFolder"), { icon: "plus" })}</div>`
      + `<p class="up-foot-note">${ic("info")}<span>${esc(t("dirShared"))} ${esc(t("guideRead"))}</span></p>`;
    return settings(nav("space", "sFolders"), page, roNow ? toast(t("dirToast"), t("restore")) : "");
  }

  /* —— 安装单（原处）—— */
  function installView(s) {
    if (s === "done") {
      const card = `<div class="up-install"><div class="up-install-source">${ic("shield")}${esc(t("installSource"))}</div><div class="up-install-head"><span class="up-install-tile">${ic("package")}</span><div><strong>${esc(t("plName"))}</strong><p>${esc(t("installed"))}</p></div></div><div class="up-install-foot"><p></p>${btn(t("openPlugin"), { v: "primary" })}</div></div>`;
      return `<div class="up-plugin">${card}</div>`;
    }
    const local = s === "local" || s === "replace";
    const access = local ? `<div class="up-install-body"><h3>${esc(t("accessTitle"))}</h3>
        <div class="up-access"><span class="up-way-icon">${ic("file")}</span><div><strong>${esc(t("acFiles"))}</strong><span>${esc(t("acFilesWhy"))}</span></div></div>
        <div class="up-access"><span class="up-way-icon">${ic("globe")}</span><div><strong>${esc(t("acNet"))}</strong><span>${esc(t("acNetWhy"))}</span></div></div></div>` : `<div class="up-install-body"></div>`;
    const card = `<div class="up-install"><div class="up-install-source">${ic("shield")}${esc(t("installSource"))}</div>
      <div class="up-install-head"><span class="up-install-tile">${ic("package")}</span><div><strong>${esc(t("plName"))}</strong><p>${esc(t("plSum"))}</p>
        <div class="up-tags"><span class="up-tag">${ic("folder")}${esc(t("plWhere"))}</span><span class="up-tag">${ic("download")}${esc(t("plFrom"))}</span></div></div></div>
      ${s === "replace" ? alert(t("replaceAlert")) : ""}${access}
      <div class="up-install-foot"><p>${esc(local ? t("insFootLocal", { b: s === "replace" ? t("replace") : t("install") }) : t("insFootPlain"))}</p>${btn(t("notNow"))}${btn(s === "replace" ? t("replace") : t("install"), { v: "primary" })}</div></div>`;
    return `<div class="up-plugin">${card}</div>`;
  }

  /* —— ③ 设置重组：新目录 + 瘦身后的「助理」页 —— */
  function navView(s) {
    if (s === "space") return permPage("space", true);
    const page = head(t("nAssistant"), t("asLead"))
      + section(t("asRemind"), row(t("asQuiet"), t("asQuietHint"), btn(t("choose"), { icon: "chevron-down" })) + row(t("asPause"), t("asPauseHint"), btn(t("pause"), { icon: "chevron-down" })) + row(t("asLook"), t("asLookHint"), btn(t("h48"), { icon: "chevron-down" })) + row(t("asReport"), t("asReportHint"), sw(true), "label"))
      + section(t("asUsage"), row(t("asUsage"), t("asUsageHint"), seg("usage", [["0", t("uNone"), true], ["1", t("uLight")], ["2", t("uDaily")], ["3", t("uHeavy")]])))
      + section(t("asComputer"), row(t("asComputer"), t("asComputerHint"), sw(false), "label") + row(t("asOff"), "", btn(t("asOffVal"), { icon: "chevron-down" })));
    return settings(nav("global", "nAssistant"), page);
  }

  function promptsView(s) {
    const editing = s === "edit";
    const item = (k, h, edited, open) => {
      const r = `<div class="up-grant up-pr-row"><span class="up-grant-tile">${ic("text")}</span><span class="up-grant-copy"><strong>${esc(t(k))}</strong><span>${esc(t(h))}</span></span><span class="up-grow"></span>${edited && !open ? btn(t("prReset"), { v: "ghost" }) : ""}${open ? "" : btn(t("prEdit"))}</div>`;
      if (!open) return r;
      return r + `<div class="up-pr-editor"><textarea class="mw-input" data-slot="textarea" rows="5" aria-label="${esc(t(k))}">${esc(t("prBody"))}</textarea><div class="up-pr-actions">${btn(t("prReset"), { v: "ghost" })}<span class="up-grow"></span>${btn(t("prCancel"))}${btn(t("prSave"), { v: "primary" })}</div></div>`;
    };
    const page = `<p class="up-crumb">${esc(t("prCrumb"))}</p>` + head(t("prTitle"), t("prLead"))
      + `<div class="up-tools">${seg("pf", [["all", t("prAll"), true], ["edited", t("prEdited")]])}<input class="mw-input" data-slot="input" type="search" placeholder="${esc(t("prSearch"))}"></div>`
      + section(t("prSys"), item("pr1", "pr1h") + item("pr2", "pr2h", true, editing))
      + section(t("prPlug"), item("pr3", "pr3h") + item("pr4", "pr4h"))
      + `<p class="up-foot-note">${ic("info")}<span>${esc(t("prFoot"))}</span></p>`;
    return settings(nav("global", "nKit"), page, s === "saved" ? toast(t("prSaved"), t("prReset")) : "");
  }

  /* —— 画面登记 —— */
  const VIEWS = {
    cross: { personal: true, block: 1, label: "跨空间使用", tab: ["settings", () => t("spaceSettings")], states: { on: "打开并勾选", off: "默认关闭", revoked: "取消勾选一个", empty: "还没有项目" }, draw: crossPage },
    ask: { personal: true, block: 1, label: "助理遇到没勾选的空间", tab: ["message", () => t("personal")], states: { ask: "没勾选时", granted: "点允许之后" }, draw: askView },
    perm: { block: 2, label: "权限与放行", tab: ["settings", () => t("settings")], states: { all: "全部", device: "这台电脑", home: "所有空间", space: "本项目", revoked: "撤销一项", pluginRevoked: "收回插件的一项" }, draw: (s) => permPage(s, false) },
    approve: { block: 2, label: "审批卡", tab: ["code", () => "Coding"], states: { single: "一项", batch: "连着三件（逐件处理）", after: "第一件长期允许后：同类直接继续", done: "点了长期允许" }, draw: approveView },
    folders: { block: 2, label: "项目文件夹", tab: ["settings", () => t("spaceSettings")], states: { normal: "三个文件夹", added: "新加一个（默认可读写）", switched: "改成只读" }, draw: foldersView },
    install: { block: 2, label: "安装单", tab: ["package", () => t("plugins")], states: { local: "要用文件和网络", replace: "撞上已装插件", done: "装好" }, draw: installView },
    reorg: { block: 3, label: "新设置目录", tab: ["settings", () => t("settings")], states: { assistant: "全局目录 · 瘦身后的助理", space: "本空间目录 · 权限与放行" }, draw: navView },
    prompts: { block: 3, label: "能力包 › 提示词", tab: ["settings", () => t("settings")], states: { list: "列表", edit: "改一条", saved: "保存后" }, draw: promptsView },
  };
  const BLOCKS = { 1: "① 跨空间使用", 2: "② 权限与放行", 3: "③ 设置重组" };
  const NOTES = window.U_NOTES || {};

  let view = VIEWS[q.get("v")] ? q.get("v") : "cross";
  let state = q.get("s") && VIEWS[view].states[q.get("s")] ? q.get("s") : Object.keys(VIEWS[view].states)[0];
  let width = ["1440", "1024", "390"].includes(q.get("w")) ? q.get("w") : "1440";
  let theme = q.get("theme") === "dark" ? "dark" : "light";

  const pressed = (sel, v) => { for (const b of document.querySelectorAll(`${sel} > button`)) { const on = b.value === v; b.setAttribute("aria-pressed", String(on)); b.classList.toggle("is-current", on); } };
  function render() {
    root.dataset.theme = theme; root.dataset.resolvedTheme = theme; root.lang = lang;
    const V = VIEWS[view];
    $("#block").innerHTML = Object.entries(BLOCKS).map(([k, l]) => `<button type="button" class="mw-toggle" value="${k}">${l}</button>`).join("");
    pressed("#block", String(V.block));
    $("#views").innerHTML = Object.entries(VIEWS).filter(([, x]) => x.block === V.block).map(([k, x]) => `<button type="button" class="mw-btn mw-btn--secondary mw-btn--sm" data-view="${k}" aria-pressed="${k === view}">${x.label}</button>`).join("");
    $("#states").innerHTML = Object.entries(V.states).map(([k, l]) => `<button type="button" class="mw-btn mw-btn--ghost mw-btn--sm" data-state="${k}" aria-pressed="${k === state}">${l}</button>`).join("");
    pressed("#width", width); pressed("#theme", theme); pressed("#lang", lang);
    const w = Number(width), h = Number(q.get("h")) || (w === 390 ? 844 : w === 1024 ? 768 : 900);
    const win = $("#win");
    win.style.setProperty("--w", `${w}px`); win.style.setProperty("--h", `${h}px`);
    win.innerHTML = frame([V.tab[0], V.tab[1]()], V.draw(state), V.personal);
    const avail = Math.min(1, (document.documentElement.clientWidth - 40) / w);
    $("#fit").style.setProperty("--z", q.has("bare") ? 1 : avail);
    const n = NOTES[`${view}.${state}`] || NOTES[view] || { title: V.label, lead: "", items: [] };
    $("#doc-title").textContent = `${BLOCKS[V.block]} · ${V.label} · ${V.states[state]}`;
    $("#doc-lead").textContent = n.lead || "";
    $("#notes").innerHTML = (n.items || []).map(([b, body]) => `<div><b>${b}</b>${Array.isArray(body) ? `<ul>${body.map((x) => `<li>${x}</li>`).join("")}</ul>` : `<span>${body}</span>`}</div>`).join("");
    const p = new URLSearchParams(location.search);
    p.set("v", view); p.set("s", state); p.set("w", width); p.set("theme", theme); p.set("lang", lang);
    history.replaceState(null, "", `?${p}`);
  }
  document.addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    if (b.closest("#block")) { view = Object.keys(VIEWS).find((k) => VIEWS[k].block === Number(b.value)); state = Object.keys(VIEWS[view].states)[0]; }
    else if (b.dataset.view) { view = b.dataset.view; state = Object.keys(VIEWS[view].states)[0]; }
    else if (b.dataset.state) state = b.dataset.state;
    else if (b.closest("#width")) width = b.value;
    else if (b.closest("#theme")) theme = b.value;
    else if (b.closest("#lang")) lang = b.value;
    else return;
    render();
  });
  const notes = document.createElement("script");
  notes.src = "notes.js";
  notes.onload = notes.onerror = () => { Object.assign(NOTES, window.U_NOTES || {}); render(); };
  document.body.appendChild(notes);
})();
