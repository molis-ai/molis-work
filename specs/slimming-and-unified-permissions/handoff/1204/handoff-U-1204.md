## 交接（U 线，2026-12-04）

**分支与头**
- 第三段 `claude/113-u-batch-3`，头 `dbc98e8084`（已 merge main c22473db47），本 PR（草稿）。
- 第二段 #2617 `claude/113-u-batch-2`，头 `58913dd468`，已接 #2620（统筹已认可），由统筹起整轮，别再推。

**做完了（第三段）**
- 设置目录重排六组，撤 `/capabilities` 根（无 302），对外接入并进外部 AI 工具，诊断/历史/提示词/库/判断规则用 `under` 挂行。
- 能力包 › 提示词页瘦身：只有全部/我改过的、搜索、整段编辑；删 `prompt-sections.ts`；`POST /prompt` 只收 `body`；受保护提示词不列出、GET 回 not_found，写入各路照旧拒绝（S-protected-prompt-override）。
- 删合同 `AgentPromptRevision`（快照重生）；CONTRACT-CHANGES 已记。
- 能力库标题旁帮助、提示词编辑框从开头展开；评审小项：删没用的 readText、两条帮助文案补搜索来源与读写范围。

**验证过的**
- merge main 前：health、boundary、page-assets、secrets、test-typecheck（基线 3509→3507，只减）全过；只读评审子代理无阻断项。
- 定向用例约 20 个文件全绿（settings/kit/prompts/agent-definitions/blueprint e2e/shell-direct-links e2e/workbench-language e2e 等）；截图 60 张在 `.impeccable/qa/review/u-batch-3/`（本机）。

**没验证的**
- merge main（dbc98e8084）之后的构建与复跑被叫停：没跑 build、health、test-typecheck 与定向用例。
- Rust native-checks 本机缺 wasm32 target 没跑成（改了 apps/desktop runtime.rs 两行地址），交 CI。
- 没跑完整测试（未加 full-suite）。

**下一步**
1. 在新头 build，跑 test-typecheck、health，再跑 settings-direct-access、web-route-table、settings-sync-client、sync-status-selection、shell-direct-links.e2e。
2. 绿了转正式 PR，统筹审后加 full-suite。
3. 之后开下一段（三块定样的实现等），叠新分支；U-E、U-G 等 P 线第 22、23 项。

**要统筹/用户定的**
- S3：门禁把 `"form"` 字面量当 innerHTML 误报，绕开要改门禁脚本，须先问用户（攒到下次弹窗）。
- 跟进（不在本 PR）：`kit-report.ts:58` 的 used_by 是裸中文，应改 TextRef；英文界面里能力标题仍是中文；`prompt_history` 表只剩编修订号用；能力包页有个以 UUID 命名的测试插件包。
