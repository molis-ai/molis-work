# 攒着要弹窗问用户的事（统筹）

1. **【用户 12-01 已同意：「门禁那条同意改，继续推进」，已转 C 线，单开 PR】改门禁脚本**：`scripts/gates/source-counts.mjs` 285–302 行 `pluginUuidsOf` 从语言文件的 owner 收集插件 UUID，用来数平台代码里写死的插件名。只有 Manifest、没有语言文件的插件现在漏数。改成从 Manifest 收是更严，但基线可能变大。属「改门禁」，要用户同意；同意后单开 PR。
2. **#2450 发送结果丢失后刷新再发**：若 A 线答复无法凭幂等键接回原对话，会开出第二段对话——要不要接受这个行为变化。（等 A 线答复再决定问不问）
3. （已告知、非用户原话、可改）#2450：Character 对话派出的部分由该 Character 承担；删「助理在等你确认」专卡。#223 board-open 留到 T3b；boards.remove 收窄到「有在跑的就拒」。
4. 换包具名提交（波 3 前）仍需用户确认。
5. 波 2 出口、113 出口弹窗；PR #2422 关闭前先问。

## 统筹待办（不是问用户的）
- 文档 PR：113.md 第 173 行「创作台窄入口 113 先写、114 并」改成「K2 直接按长期形状做（标准起跑 + recordGrant + ActionService 动作 + home.db + invalidate），不落过渡代码；114-1 的动作登记部分提前到 113」；114.md 的 114-1 相应缩小。（12-01 夜裁定，非用户原话，已告知用户）
- W1-c 入队后：删 integration/113-w1c-sweep 分支。
- #224 CI 绿后合入；合入后删本地分支 r5/t5-rr11-restore。
- 【已定 12-01】插件短名：用户选「不留，全用 UUID」。单开窗口（W1-f，C 线），W1-e 之后、波 2 出口前。批次文档要记。
- 上游 #224 已合入（abc260e4ef）；R 线下一步 T3b → T4。总规范 §5.1 步骤表里 T5 的「派子任务合成一次写」要同步成在 T4（方向审阅第三批）。
- 【已定 12-01】SUP-03：MCP 关联目录默认只读，本人开一次才写。文档 PR 要改总规范 SUP-03 行；补一句「授权不跨设备同步」；记 D-23 落法与「开机不预写授权」。P 线旧授权文件表（p-line-old-authority-table.md）与写授权表（p-line-grant-writers-table.md）同步进 113.md。
- 全量队列：#2437（头 ebeb8c44f5，run 46771738648 在跑）→ #2427 → W1-c 新头 →（W1-c 合入后）#2436、#2438、#2432、#2433、#2448、#2446。
- 【12-01 夜】上游 T4 #228 评审已发（挡：nodes[].session 无核对）。换包后 Work 必须给 `createRuntime({ boardAccess })`（一 Home 一 Runtime 多项目，否则跨项目会话经板互通）——排进波 3 换包后的接线（P 线权限口 or A 线，待定），写进换包清单。
- #2450 复查（1d8673e01b）已发三处：部分收窄的 Character、discardUnstarted 留下的会话、开机全量读。#2448 a5544d9f5a 认可。
- 【12-02 00:10】文档 PR #2452 已开（分支 docs/113-rulings-1201，工作树 ../goalboard-wt-113-docs-1202）：上面「文档 PR」各项都已写进去；检查绿后直接入队（与 W1-c 无相撞文件），合入后删工作树。P 线两张表改为随 #2429 入库。
- 已问 P：check 能否同步回答 boardAccess；不能就让 R 线在 T4 合入前改口。
- 等：C 线 W1-c 新头；R 线 T4 修复（#228）；A 线 #2450 三处；#2437 全量 46771738648；方向审阅对 #2448/#2450/#228 的意见。
- 【12-02】K2-a 评审过：本地分支 k/113-5-studio-k2a 头 7b5e9cdcb7（叠 K1 2b5fbeeb9b + S-PR2 fdd2011e0f），未推送，等 W1-c → K1(#2438)、S(#2436→S-PR2) 合入后推；local-host 构建与 health 未跑（K1 跨线改动未补）。推送后统筹审：buildDraft 的逃逸判断（裸说明符 "fs" 放行的边界）。
- 【12-02】用户定：可读写后写文件不再问（§5.9 第 38 条，#2452 头 fd8c8dc398，等检查 → 入队）。P3f 第一刀提前（#2429 + W1-e 之后）。#2450 加挡：汇报对话随第一轮落库（等 A 回选哪种）。#228 等 R 修 nodes[].session。
- 【12-02 00:55】上游 T4 #228 已合（de6af33c3f，头 eb947fa982 CI 绿后合）。已让 R 出：换包具名提交、清单总索引、换包 PR 顺序 → 然后弹窗请用户确认具名提交。
- #2437、#2452 已入队；#2427 全量 46774701576 在跑（waiter bh20ysw7a）。P 在 #2446 加调用方分区（同意），新头后排全量。
- 【12-02】#2448 7696c00645、#2450 899a5b26bf 认可；W1-c 合入后 A merge main → 全量。#2450 欠账：PR-2 c4a 删 REPORT_SURFACE/unstartedFrom（A 往 113.md 补一行）。批内库结构变化清单：assistant_notices.work_id 可空（#2450）、home.db 新表（S-PR2/K2-a）。
- 【12-02】K 本地两条（未推）：K2-a k/113-5-studio-k2a 头 5466818175（merge 到 S-PR2 29151ba7cb）；K2-dir k/113-5-studio-k2-dir 头 138e17efcd（叠 K2-a + S-PR3 0b6d52b07b；build@1、草稿目录、C-03 链接拒绝）。合入顺序：K1、S-PR2 → K2-a；S-PR3 → K2-dir。local-host 构建/health 未跑。P #2429 头 b0fc6e71ee（可读写不再问已实现）。#2450 汇报空对话会显示在列表（已记「没做的」）。
- 【12-02】#2446 头 ad68236075 认可（等 W1-c → merge main → 全量）；#2429 头 f2bd7ef24f（草稿，板规则四条服务测试已加）。
- 【12-02 01:30】用户回「带」→ 换包带 T6，R 线在写。#2437(8d3263a9fe)、#2452(f9a0e31743) 已合 main；#2427 全量绿、已入队。C 线排序裁定 B（显式 order，保持现状）。#2432/#2433/#2438 都与 W1-c 在测试文件相撞 → 等 W1-c。换包 PR：A 主写、一个分支多线提交；索引 r-line-swap-index-1201.md。文档待补（下一个文档 PR）：换包带 T6、换包 PR 写法与顺序、W1-c 排序键 B、#2450 欠账行由 A 补。

## 2026-12-02 续（压缩后）
- W1-c #2444：586488c5af 步骤 19–21 我已审认可；缺 #2427，已让 C 再并 main（tests/scheduler.test.ts 约 635 行旧标识）。等 C 报最终头 → 摘/加 full-suite → 读方向审阅 → 入队 → 通知 P/K/A/S、开 X 线。
- 上游 main bc1ab8622b CI 全绿，已在对话里把提交号报给用户（vendor 未动）。已通知 A（重试打包、分支备着、等我发话才动 vendor）、R（更新换包索引与打包说明）。
- 文档 PR #2453（12-02 裁定，含 §5.9 第 39 条）已开，等检查绿后入队；113.md 第 199 行与 c4a 债已在其中，A 不再动 113.md。
- 旧工作树 goalboard-wt-113-docs-1202 已删；新的在 goalboard-wt-113-docs-1202b（#2453 合后删）。
- 已请方向审阅看 W1-c 步骤 19–21 与 #2453。
- R：换包索引更新到 bc1ab8622b（§1a 打包、§1b T6 影响）；文件名沿用 rc.4（统筹同意）；预期 sha256 f2bdfec1…4855，A 打出来不一致就停下报我。
- P：#2429 头 9dccd903cc 内核增量已读、形状认可；要补两处（带 resourcePath 的 local_write 非 dir:write 旁路；once 缺 call_id 运行时拒）+ 两处确认。合入顺序 #2446 → S-PR2(29151ba7cb) → #2429；#2446 对 main 冲突，等 W1-c。
- A：bc1ab8622b 试打包仍 165 条（P 29 / 等 #2436 14 / A 122），换包分支 a-line/113-prologue-swap 本地已开、无提交；vendor 等我发话。
- #2453 已合；#2429 头 5684a650f9 内核认可（写/删文件只走目录那一段）。W1-c 最终头 aad94f2cbb 全量在跑（waiter bon7r536w）。注意 main 又前进了，W1-c 入队靠合并队列。
- W1-c #2444 aad94f2cbb：全量 + CI 全绿，终审评论已发，已入队（waiter bwlrhoora 等合入）。合入后通知：P（#2446→S-PR2→#2429 merge main）、S（#2436 merge main → 全量第一个）、A（#2448/#2450/#2438 merge main，不动 113.md）、K、N（#2432）、B（#2433）、C（开 W1-c2 PR）、开 X 线。
- W1-c2 分支 c/113-w1c2-text-owner 头 8c8cd2bc73（未开 PR）：预读了 text-owner.ts 与 translations.mjs（门禁改动=用户 12-01 弹窗同意的读前缀那处，另加「没声明 text_prefix 就报」属变严）；旧 withTextPrefix/owner-prefixes 全删；test-typecheck 基线只降 3。PR 开后做完整评审 + 方向审阅 + 全量。
- N 线换包项：Work 无需改代码；MCP 过滤继续拒 elicitation/create（换包时 A 不加、T 补拒绝测试）；Node Host 新透传值归 A。换包开工时转 A、T。
- 全量槽顺序（W1-c 合入后）：#2436 → S-PR2 → #2446 → #2448/#2450 → #2438 → #2432 → #2433；W1-c2 插在哪：窗口关键路径，优先于 #2432/#2433。
- **W1-c #2444 已合入 main fb61b9d2da**。已通知 C（开 W1-c2 PR + 门禁小 PR）、S（#2436 并 main，全量第一个）、P（#2446 并 main）、A（#2448/#2450/#2438）、N（#2432）、B（#2433）、K（K1/K2 并 main）。等各线报最终头 → 逐个评审/全量/入队。
- X 线（去签名 113-5 ①）：我排在 W1-c2 合入后再开（W1-c2 广泛改 plugin-runtime/sdk 的文字归属，先开会相撞）；开会话要在用户发起的一轮里 start_session，或出卡片。
- 12-02 02:10Z：#1743 的 113 各行已更新。T 线派了三条 darwin 专跑失败分诊。改排：C 线 W1-c2 交审后可叠写 W1-d（PR 等 W1-c2 合入再开），再叠 W1-e（统筹改自己的排法，已告知用户）。后台 waiter bhvyfslo5 盯各 PR 新头。
- 入队前逐个对 origin/c/113-w1c2-text-owner 试合并（merge-tree），与 W1-c2 相撞的等 W1-c2 合入。旧评论里 #2438/#2432/#2433 写的是「W1-e 后」，现按压缩摘要里的顺序（W1-c 后，#2436→S-PR2→#2446→#2448/#2450→#2438→#2432→#2433）走。
- W1-c2 评审备忘：`refuseSharedTextPrefix` 属总规范 A-22（波 3 随 srcdoc 统一时清，归 X 线），W1-c2 只搬不扩；要 C 写明同前缀谁被拒/哪步/错误码/测试。
- X 线开工交代（W1-c2 合入后开）：范围 113-5 ① 去签名（16 整文件 + 47 文件剥离、DROP plugin_publishers / plugin_runtime_release_artifacts、10 错误码、5 动作、4 CLI 子命令、99 词条、signed-role-installations.ts、BLIND-24）；删沙箱包排在 T 线底线测试之后（波 3）；接手 K/P/S 动过的 home-stores.ts 等四个文件。未开线：G（其余门禁，等 W1-e）、X、U（波 3）、B 其余、Z（收官）。
- K1（k/113-5-studio 头 118520d3b8）裁定 A：只把已装沙箱包运行时用的旧发行物类型搬到 local-host，行为不变；整块 DSL 沙箱包运行时归 X 线波 3（113-5 ②）删。写进下一个文档 PR 的「债与去向」。K2-a/K2-dir 等 S-PR2/S-PR3 并 main。
- 02:5xZ：#2436 最终头 ddbfd51452 全量在跑（waiter btehb9iq1）→ 绿即入队。全量排队：#2448（a119506994，纯并 main，已认可）→ 之后按报头先后。W1-c2 PR #2454（头 8e14932675）：只读评审子代理 + 方向审阅在看；评审过后排全量（优先于 #2432/#2433）。#2429 头 432c7efafc（草稿）。K1 裁定 A 已发。waiter bmz4xceaj 盯其余 PR 新头。
- 注意：在主检出跑 git merge-tree 会让合并驱动写 .git/molis-merge-regenerate，跑完要删。
- W1-c2 #2454（8e14932675）：子代理评审 + 方向审阅（第九批）都不挡；已发 C：删 TextOwners/ofPrefix 死代码、surface-description 的 storedTextRefOf 出处与测试、"common" 引常量、文档改准、答平台前缀拒绝有无旁路（Runtime 安装/plugin dev/创作台发布）。同前缀整页抛＝旧问题，记给 X 线 A-22（波 3）。等 C 新头 → 全量。
- S-PR2 #2455（6a0fe40e47）：形状认可；问两处（表结构改了旧库怎么办→倾向打开时核、不一致拒；HOME_DATABASE_TABLES 与 openHomeDatabase 两处登记怎么防漂）。S-PR3 #2456（384025fd7c）认可，要写明 plugin-files/<owner> 名字分配。两者基不是 main，CI 等 #2436 合入后起。
- #2433 最终头 84708bff23（已认可，等全量槽）。#2448 a119506994（等全量槽）。
- 全量排队（一次一个，CI 机器拥堵）：#2436 ddbfd51452（标签已打，02:14 起排队）→ #2446 e057c98909 → #2450 5ddb1d4fae（叠在 #2448 a119506994 上，一轮全量覆盖两个，先入 #2448 再入 #2450；统筹定）→ W1-c2 #2454（等 C 新头）→ #2438 30acaddfa6（入队前看 shelf-coding-results 重取 fingerprint）→ #2433 84708bff23 → #2432（N 未报）。
- 方向审阅第十批：#2455/#2456 不挡。已让 S 在 #2455 内把备份/恢复改成与打开同口径（只核登记表，未登记的原样带）。
- 下一个文档 PR 要写：① K1 裁定 A（旧发行物类型暂留 local-host，X 线波 3 删）；② 主人文件目录名随 113-5 删签名改 plugin_uuid（X 线），平台包名不得 UUID 形状；③ 同 text_prefix 整页抛归 X 线 A-22；④ W1-d 可叠 W1-c2 先写；⑤ home.db 无版本：结构不一致即拒、移走 home.db 会清所有主人的表（发版后要另想办法——113 出口要问用户/记给后续）；⑥ Home 级插件文件终态（等 S 结论）；⑦ #2450+#2448 一轮全量。
- T 线分诊：#2458（ASR-02 测试缺陷，头 191e35a19f，认可，转正后常规 CI 绿即入队，不打全量）；generated-plugin-prompt-binding＝main 现存产品缺陷（两空间不同版本 500）→ X 线随去版本/去签名重写（写进 X 开工交代与文档 PR）；agent-built-plugins-workflow 两条随旧 DSL 删、两条底线在新沙箱测试留（K 写 T 审）。T 线下一件：只读对表（哪些拒绝测试现在能先落）。
- #2432 最终头 0f855944c8（N），排在全量队尾。全量队列：#2436(跑中) → #2446 → #2450(+#2448) → W1-c2 → #2438 → #2433 → #2432；#2458 常规 CI 绿即入队。
- #2436 ddbfd51452 全绿，终审评论已发，已入队。#2446 e057c98909 全量跑中（waiter ban5t85lb）。之后：#2450(+#2448) → W1-c2 #2454（等 C 新头）→ #2455（S 并 main 后）→ #2438 → #2433 → #2432。#2458 常规 CI 绿即入队。
- N-g 方案认可（四点照推荐）；T-02/T-03 选 A（先基础设施小 PR）；T-01 索引不另做。S 线 #2455 dae0864027 / #2456 6d2494967a（文档补 Home 级插件落点）。
- W1-c2 #2454 头 e8c8e12e60 认可（评审五处改完；plugin dev 旁路已补）。等 #2436 合入 → 通知 C merge main（基线冲突）→ 最终头 → 全量（#2446 之后、优先于其余）。
- **待问用户（攒批）**：K1 要删 tooling/gates/error-owners.json 里 plugin_builder 名下两条已删路径（门禁登记文件，K 的编辑被权限拦下）；等 K 回精确行与 health 报错后弹窗。
- 记给 X 线：reservedTextPrefixes 改必填（随删信任分级重写 trust-rules.ts）。
- **用户 12-02 弹窗同意**：K1 删 tooling/gates/error-owners.json 的 plugin_builder 两条已删路径（只此；不动计数/基线/阈值/CI）。已转 K。下个文档 PR 记进 §5.9。
- main = d72918e117（#2436 已合）。#2446 e057c98909、#2458 已入队（终审评论已发）。#2448 a119506994 全量跑中（waiter 新）。#2450 5ddb1d4fae 对 main 冲突 → A 并 main。#2454 e8c8e12e60、#2455 dae0864027 对 main 冲突 → C、S 并 main。#2438/#2433/#2432 仍干净，等槽。#2429 头 4c5c904db5（草稿）。
- 全量队列：#2448(跑中) → W1-c2（C 报头即插队）→ #2450 → #2455 → #2438 → #2433 → #2432。

## 12-02 续（#2436 合入后）
- 队列：#2446 第 1、#2458 第 2（AWAITING_CHECKS）。#2448 全量 run 46807292574 跑中（waiter b0e1j6dgx）。
- #2460 N-g（c252601c49）：评审已贴，挡一条＝写请求派出后跳转被拒要标 outcome unknown（缓冲门统一做，补 POST→303 用例，S-57 行补句）。不挡：MCP SDK token 请求同来源 307/308 重发内容（写进描述）、IP 字面量跳的超时错误形状。T 审测试、方向审阅已派。N 改完并 main 报头 → 全量排在 #2432 之后。
- K1：头 68484316b4（含 error-owners 两行，用户同意），已放行推送开 PR。回放退出 CI：G 的 87b348f138 叠在 g1-unbind 上，不能连带；让 K 从 main 单独 cherry-pick 成小 PR 先合（依据 113.md 139 行，用户 11-29 定），K1 后合。四样多搬的东西有条件接受（逐样要有已装包运行时调用方）。→ 要告诉用户：回放 CI 小 PR 是照 11-29 决定执行的 CI 改动。
- installed-plugin-execution 本机 6/7 失败（干净 main）：交 T 分诊。
- P：#2429 头 4c5c904db5（已并 S-PR2 与 main），等 #2446、#2455 合入后再并一次、定改名时点。
- #2455 现头 106659d6b1（S 已并 main），CI 跑中；#2456 仍 6d2494967a。
- 文档 PR 待记项追加：N-g 派出后跳转被拒口径；回放 CI 小 PR 由 K 代 cherry-pick；K1 多搬四样的条件。
- 方向审阅第十一批：#2460 不挡，建议①采纳→我改口径：不许去的跳转交回 3xx 原样（非用户原话，要告知）；只有下一跳开始后失败/超 20 跳才失败，写过则 unknown；核心 follow 一处做、流式门补 dispatched/outcome。T 线 4 缺口+循环计数=21 同推。
- K1 方向审阅：四样不挡；文件头改「除 model.generate 定义外随 installed-* 删；该定义由 X 线搬到平台模型能力提供方、并进动作定义、不另留表」；FRAME_QUERY 读方两处字面量改常量。已转 K（排队中）。
- X 线交接追加：model.generate 定义搬家；specs/unified-partition-plugins/unified-assembly-design.md:104 未做项①「批准键在该分区 studioStorage 里判断装在这里」与终态相反，按统一权限 + plugin_uuid 做（文档 PR 里顺手改这句）。
- 回放 CI 小 PR：cherry-pick 5 文件冲突，裁定 K 以 main 现文为准手工解、只去回放相关行，我逐行核净 diff。
- #2455 头 106659d6b1 树同 dae0864027，认可沿用。#2450 新头 c13cc6960e（等 A 报头）。
- 【待弹窗，等 T 清单】16 个 darwin 专有测试文件任何 CI 作业都不跑（全量 --skip-macos-only；macOS 作业只跑 test:security:macos 写死名单）：agent-studio.e2e、artifact-import-cancellation、generated-plugin-prompt-binding、home-plugin-model-generate、home-plugin-settings、home-plugin-stage-navigation、installed-plugin-execution、installed-plugin-policy、plugin-trust-home-upgrade.e2e、plugin-uninstall-retained.e2e、probe-plugin-installed、sandbox-agent-bodies.e2e、security-invariants-signed-surface-slots.e2e、skill-adoption-commit、skill-adoption-lifecycle、surface-home-signed-workbench.e2e。installed-plugin-execution 已因 W1-b/W1-c 过时 6 条。T 开小 PR 修 6 条 + 本机逐个跑其余 15 个出清单（含耗时）。问用户：加进 CI macOS 作业 / 每波出口本机跑 / G 线重开时定。
- 【用户 12-02 回「加」】16 个 darwin 专有文件加进 CI。做法（我定，非用户原话）：macOS 作业自动跑所有标 @requires-platform darwin 的文件，不靠手写名单；先修好再加；T 线出净 diff 我逐行核；写进 §5.9 与文档 PR。
- #2450 头 c13cc6960e：merge main 唯一冲突 package.json test:security，解法＝assistant-conversations + 去掉 home-snapshot-cli（并集正确）。待 CI → 全量。
- 12-02 续二：#2446、#2458 已合入（main ae5280382a）。#2448 全量绿已入队。全量槽→#2455（run 46810110539，waiter 在跑）。
- #2460 新头 6e9ee923c1：代码复审认可（交回 3xx 原样 + Outcome 类）；等 T 复审测试、方向审阅复核、CI → 全量。
- #2461（T，b38477da47）认可，等 CI 最后一项 → 入队。
- P 线会话被停（state failed，"stopped until the user sends it a message"），我发不进消息。#2429 头 4c5c904db5 与 main 冲突（#2446 合入后，预期）。已请用户去 P 会话发一句唤醒。唤醒后要它：merge main、合同文件以 main 为准、报新头。
- #2450 再次冲突：让 A 等 #2448 合入后一次性并 main。
- C 线之前 needs the user，后来 working；W1-c2 仍 e8c8e12e60 冲突未并 main。
- 12-02 续三：已合入 #2448（cc50219396）、#2461（7c062d206f）。#2455 全量绿已入队。#2460（6e9ee923c1）三方认可，全量 run 46813286754 跑中（waiter 在跑，#2455 合入即返回）。
- P 线：原会话停住，分叉会话 local_6bf0fe76-20f2-48eb-b33a-c2589eee6166 接手（工作树 nifty-khayyam-5cdaa3，推 HEAD:p/113-3-permission-core）。#2429 头 3557c28174；本地 e3df2fbd81 补合同注释未推。改名裁定：包名 @molis-ai/molis-work-service-permissions；合同子路径不改；AGENTS/PRODUCT 只换路径；【待弹窗】改名碰到的门禁登记行（旧→新）P 列出后问用户。#2455 合入后通知 P 分叉：并 main→改名→注释→一次推送→ready。
- A：#2450 已通知并 main（main 7c062d206f）。S：#2456 等 #2455 合入后并 main。
- T：B27-UN-02 疑似产品缺陷（卸载说留绑定实际删了）在本机加日志确认删除点；probe-plugin-installed、signed-surface-slots.e2e 修；plugin-trust-home-upgrade.e2e 查入口后改指或删。
- 全量队列：#2460（跑中）→ W1-c2（C 未报头）→ #2450 → #2456 → #2438 → #2433 → #2432 → K 回放 CI 小 PR/K1 → #2429。
- 12-02 续四：#2455 已合入（98bdcc63b5）。#2460 全量绿已入队。全量槽→#2438（30acaddfa6，run 46816201896，waiter 在跑；入队前 gh pr ready + 核 shelf-coding-results 指纹）。
- #2450 头 e92d8f1a4d：并 main 后 tests/assistant-continuation-control.test.ts 红（Product subset 4/6），退回 A 分诊。
- P 分叉：已通知开始并 main→改名→注释→推送→ready。改名登记两行（workspace-packages.mjs:222/:503）判为包登记、不必弹窗，已向用户报备。spec.md:884 改新路径；取样计数与 #2105 引用不改。
- K：回放 CI 小 PR 选 A（strata.mjs 去 separateGateTests 的 studio-replay 一项），本地 g/113-studio-replay-ci-only；K1 已并 main f4ca88d6a8，待开草稿 PR。
- S：#2456 通知并 main。C：W1-c2 仍 e8c8e12e60 未报头。
- 全量队列：#2438（跑中）→ W1-c2 → #2433 → #2432 → #2450（修后）→ #2456 → 回放 CI 小 PR → K1 → #2429。
- 12-02 续五：#2460 已合入（262b7c01e1）。main 现 29518ec82e（#2462 决定 78 路线文档，用户账号合的，非本批）。#2438 全量绿、转 ready、已入队。全量槽→#2456（80c4b84d86，run 46819234465，改动行与审过的一致）。
- #2450 头 a6bd5d0cf6（A 又推了，冲突中）——等 A 报原因与新头。
- 全量队列：#2456（跑中）→ W1-c2 → #2433 → #2432 → #2450 → 回放 CI 小 PR → K1 → #2429。
- 12-02 续六：#2438 已合入（d1e84fcb35）。#2456 全量绿已入队。全量槽→#2433（84708bff23，run 46821765091）。之后 #2432。
- K 回放小 PR：A2（run-tests-pool.test.ts 名单删 studio-replay 一项），净 diff 10 文件，待推。
- 换包前置：#2429、#2446✓、#2448✓、#2450、#2438✓、#2436✓ → 还差 #2429、#2450。
- 12-02 续七：#2457（C 门禁小 PR，a5d3c91b58）评审认可：新旧两版 UUID 集合相同（67 个），用户 12-01 已同意；等方向审阅后入队，不另跑全量。#2459（T 测试基础设施，4b5c8f21a6）评审认可，入队前跑全量。
- 全量队列：#2433（跑中 46821765091）→ #2432 → #2459 → W1-c2（C 在跑，未报头）→ #2450 → 回放 CI 小 PR → K1 → #2429。
- C 线会话 5782 条消息、仍在运行；若失败像 P 线一样需用户唤醒或分叉接手。
- 12-02 续八：#2429 转 ready，头 c1082a7112（改名 horizontal/permissions + 合同注释），评审认可（相对 4c5c904db5 仅改名与注释）；方向审阅复核已请求（排队中）；CI 跑中。全量队列调整：#2433（跑中）→ #2429（换包前置，优先）→ #2432 → #2459 → W1-c2 → #2450 → 回放 CI 小 PR → K1。
- 方向审阅第十二批：#2457、#2459 不挡。#2457 已入队。后续记给 X 线/113-5：pluginUuidsOf 的 TS 静态跟随在 Manifest 成可序列化数据后收缩成只读数据；sharedGoalChrome 等第二个夹具要用时挪到 test-kit 叫 sharedChrome。
- #2463（K 代做的回放退出 CI 小 PR，cbbffe75b5）：净 diff 10 文件逐行核过认可；入队前跑全量（studio-replay.test.ts 进普通分片）。全量队列：#2433（跑中）→ #2429 → #2463 → #2432 → #2459 → W1-c2 → #2450 → K1。
- 方向审阅第十三批：#2429（c1082a7112）不挡。带进 P3a：onHeldHomeSqliteReleased 不得静默吞错（恢复后按旧授权放行的风险，配拒绝测试）；D-16 本人入口 user_action 签名清单；113-8 终审看包里审批与权限是否分。

## 12-02 下午（压缩后续）
- K1 #2464（头 b8c151f8fc）统筹评审已贴（issuecomment-7336861782）：四处要改——①补回 design-system「已有独立正文 reader」拒绝断言；②FSS-20/38/74 已装包语言切换用例保留或去向 X；③SBXN-04 已装半去向改 X 线波 3；④删根 package.json `studio:replay` 与 STUDIO-SKILL-REPLAY.md、README:18、PROLOGUE-AI:588/654、HOME-DATA:236。已通知 K、C（合审合同删除）、方向审阅、T。
- K1 给统筹的记录项：K4 合入前不发版（波 2 出口）；help 文案与「重建中」不一致归 K2；留给 C：KIT_TOOL_ORIGINS "builder"、agent-host-builder.ts 改名；留给 S/X：home-stores.ts `plugin-builder` 目录声明；死依赖 local-host typescript、SANDBOX_SDK_CONTRACT_DECLARATIONS。
- K2 评审清单：S-118→C-12（T 线写锁拒绝测试）、S-119→C-02/C-03（K2 凭据与工作区路径拒绝测试）逐条对。
- 要告诉用户（非弹窗）：S-118/S-119 随旧创作台代码删除而退役，S-124 去半句；K1 合入到 K4 之间创作台入口只显示「正在重建」。
- #2433 全量 run 46821765091 第 40/60 片 PSD-06（置物架复制按钮被遮）首跑+重试都红，与 diff 无关；已 rerun --failed（attempt 2，waiter b4ei74wuj）；T 线分诊。
- #2456、#2457 在合并队列 AWAITING_CHECKS。#2454 头 49d7b32a77，C 未报。
- X 线简报追加：SBXN-04 已装半、FSS-20/38/74 已装包语言切换（若 K 不保留）。
- #1743 的 113 六行已更新（12-02 进展）。正文离 GitHub 上限（262,144 字节）只剩约 2.4 KB：以后改行用短写 `#N`、顺手把该行的长链接改短，不然会报 Body is too long。
- 方向审阅第十四批：K1 #2464 头 b8c151f8fc 不挡（文件头去向已落、FRAME_PARAM/FRAME_VALUE、index.ts 不再转出无人用类型）。仍待转 X 线简报（均已在清单）：搬 model.generate；unified-assembly-design.md:104「装在这里」按统一权限 + plugin_uuid，不建在 studioStorage 上。K 改完四处后的新头仍要它复核一次。
- W1-c2 #2454 最终头 49d7b32a77 复核通过（仅 481f74b903 两处夹具 + 合 main，基线 3773）；full-suite run 46824337451 已起（waiter 新）。绿后入队 → 通知 C 开 W1-d、开 X 线（需用户回合或提案卡）。
- 方向审阅第十五批：K1 两处文字（PACKAGE-BOUNDARIES:203、BL-installed-release-from-studio）已转 K 并贴 PR；X 线波 3 删除清单要登记 installed-release-shape.ts 与「搬 model.generate」（写进 X 简报与路线文档，不只在代码注释）。
- 全量队列：#2433 重跑片（attempt 2）∥ W1-c2（跑中）→ #2429 → #2463 → #2432 → #2459 → #2450 → K1。
- C 合审 K1 合同删除：可合（issuecomment-7337013272）。K1 b8c151f8fc 的 Gates / contracts 红在 Verify Goal boundaries，已让 K 新头查修。C 合同小 PR 待办：KIT_TOOL_ORIGINS "builder"、agent-host-builder.ts 改名、unified-partition-plugins/spec.md:169。
- W1-c2：已请方向审阅复核 e8c8e12e60 增量（入队前要读到它的回话）。
- 方向审阅第十六批：W1-c2 增量 e8c8e12e60 不挡 → #2454 只等全量与常规检查。交 113-5 ①（X 线简报追加）：PluginRuntime.install 的平台前缀放行与 assertRuleKeysUnreserved 现用 isHostTrust（签名信任档），删信任档时改按「宿主自己登记的表面」判断；签名包预览为复用函数造的 pinned 信任值一并去掉。
- T 分诊：B27-UN-02 = 产品缺陷（卸载清两遍连接：通用路留着、installed-* 路又删；#2371 起一直红、darwin 专用 CI 不跑）。裁定（非用户原话）：只清一轮，留 forgetInstallationRecords，删 installed-* 路里的连接清理；派 N，先出方案，小 PR 排 #2432 后；T 审测试。
- PSD-06 = 夹具问题（withPoint 只悬停一次，侧栏 24px 滑入期间指针落空）；T 修夹具随过时修复 PR 出。#2433 的失败与产品无关。
- 死值：apps/local-host/src/plugin-install-actions.ts:63 runtime_scope "home"（Home 运行时 #2371 已删）→ 113-8 Z 线死代码清零。
- T：15 个 darwin 文件跑完；agent-studio.e2e（K1 删）、generated-plugin-prompt-binding（K2 删）红且进程不退；三个过时文件已修，正开 PR。
- main = 7c68cab8d3：#2456（81a292a376）、#2457（7c68cab8d3）已合入。已通知 K：K2-a/K2-dir 解锁。#1743 113-3/113-4 两行待把这两个改成已合入（下次改行一并）。
- N B27-UN-02 方案认可（非用户原话）：只删 installed-plugin-host.ts `lifecycleContext.forget` 里的连接清理；letGo 失败兜底不另留；准改 S-71（四条→三条），附加：写清失败情形由重装/删项目/下次卸载收口 + 测试列指明断言。分支 n/113-uninstall-connections-once。要告诉用户：S-71 行文字随之更新，没有放宽拒绝。
- K1 #2464 新头 edd1ff32b6（da51c644d9 + 合 main 7c68cab8d3）增量复核通过（issuecomment-7337276888）；已请方向审阅、C 复核增量。等：两方回话、常规 CI、#2463 先合、K `gh pr ready` 报最终头 → 全量。
- 方向审阅：K1 edd1ff32b6 不挡。留给 K2：BL-934 结清/改写；home-stores.ts `plugin-builder/` 登记去留（K2-dir）+ HOME-DATA 行。留给 T/113-8：`goals-host-no-direct-reads` 用字符串扫 apps/ 里的 coordinator 一词（「三不写」③ 类），改成按 import 判断——它在 Gates / contracts 的 Verify Goal boundaries 里，属门禁测试，改前先问用户（攒进下一批弹窗）。
- 方向审阅再回 da51c644d9 不挡。新增：按用例 skip darwin 的测试（如 workbench-language FSS-20/38/74）也要进 darwin CI 单子，已转 T。
- W1-c2 #2454 49d7b32a77 红两处（确定性）：Security invariants 8/8 的 S-kit-catalog 9（pluginTextOwner 缺 plugin_uuid 抛错）；全量 29/60 的 capabilities-page 本地化标题不显示（其余分片被取消）。标签已摘，已退 C 归因修复 + 扩大本机定向。C 线 K1 合审：edd1ff32b6 零差异不变。
- 全量槽空出：#2433 重跑片仍 in_progress；下一个起 #2429（c1082a7112，CLEAN）。
- #2429 c1082a7112 full-suite run 46826787691 已起（常规 CI 全绿；落后 main 三个提交 #2438/#2456/#2457，可合并，队列会再验）。waiter 新。之后：#2463 → #2432 → #2459 → W1-c2（修后）→ #2450 → K1。
- #2433 84708bff23 重跑片绿 → ready、终审评论、已入队。
- N B27-UN-02 扩范围（非用户原话）：一次卸载只读一次安装表、答案必填显式下传（不留「不传就自己读」）；准碰 plugin-executor.ts、home-plugin-executor.ts 等调用方；forgetRetainedInstallationRecords 一并收（前提：读不到=留着）。后续待定：读不到时图片槽/模型选择留下却不告诉用户（诚实告知，产品文案小项，可进下一批弹窗或直接按「如实说」原则补）。
- #2429 c1082a7112 全量红：54/60 mcp-resident-autostart（转发 MCP 进程 import 时开 SQLite）。根因：S-PR2 `registerHomeTables` 登记时用 :memory: 解析；#2429 第一个登记表才暴露。裁定（非用户原话）：登记纯数据、解析挪到首次使用；S 开 `s-line/home-tables-lazy`（不单开 PR），P fork merge 进 #2429 一起落地，S 在 #2429 审。标签已摘。P 同时自查 import 副作用 + 本机跑 affected。
- 全量槽：#2463 cbbffe75b5 跑中（run 46828694620，waiter bh9b4tv2d）。之后 #2432 → #2459 → T 修复 PR → W1-c2（修后）→ #2429（修后）→ #2450 → K1（#2463 合后）。
- T：修复 PR（darwin-outdated 1bcd5aa844）认可→推；CI PR（darwin-ci 61e4f84478）净 diff 认可、暂不推，时机＝K1 合 + T 修复合 + N B27 修复合 + K2-a 删 generated-plugin-prompt-binding；欠按用例 skip 清单与 macOS 作业触发条件说明。
- K：K2-a 删 generated-plugin-prompt-binding，BL-b47 记 X。
- S home-tables-lazy 方案认可 + 两条：baseline/mismatch 遇被拒条目要抛、装配级用例解析真实 HOME_DATABASE_TABLES。
- T 修复 PR = #2465（1bcd5aa844），方向审阅第十七批不挡；常规绿后排全量（#2463 之后，优先于 #2432/#2459）。CI PR 要把 SI 行测试栏从「本机」挪到「CI」。
- 全量顺序：#2463（跑中）→ #2465 → #2432 → #2459 → W1-c2/#2429（谁先修好谁先）→ #2450 → K1。

### 待弹窗（攒批，等 T 给耗时与红绿后一起问）
1. 按用例只在 Mac 跑的测试进 CI：39 文件/约 165 例（含 plugin-sandbox Seatbelt 28、installed-plugin-host 35、skill-drafts 14 等），CI 从不跑。T 建议 macOS 作业整文件跑（`--with-macos-cases`）。超出用户「加」的 16 文件 → 问。需 T 给：扣掉已在手写名单的、增量时间、本机红绿。清单：笔记 t-line-per-test-darwin-cases.md。
2. `goals-host-no-direct-reads` 边界测试从「扫词」改成「按 import 判断」（Gates / contracts 里的门禁测试）→ 问。
3. 卸载时读不到安装记录而留下的图片槽/模型选择，要不要在结果里告诉用户（现在不说）→ 问或按「如实说」直接补。
- macOS 作业触发：PR 阶段跟 security_mode（可能不跑），合并队列非纯文档必跑整份；选择器不动。
- 待弹窗第 1 项补充：T 提议同一 PR 改门禁 `scripts/gates/security-invariants.mjs` 的 extractMacosCiTokens（认 `--with-macos-cases` 自动收的文件为 macOS 覆盖），判定函数放 ci-linux-probe/select.mjs 两边共用；macOS 作业多跑 56 文件（16 整文件 + 40 按用例）；要挪 33 行 SI 测试栏（S-12/15/17/18/39/46/47/56/59/60/66/67/71/84/91/94/95/105 + 具名 14 行；S-119 留 K）。门禁改动 → 必须问用户，与「40 文件进 CI」并成一问。第一步 16 文件 PR 不挪行、不碰门禁（已撤回让 T 挪行的要求）。第三类 5 处不收。
- T 给弹窗事实（部分）：39 文件/约 165 例已扣掉手写名单里的 16 个（都是从没跑过的）；门禁改动净约 40 行四处（select.mjs +8 导出 hasMacOnlyCases；security-invariants.mjs +10/−1；run-tests.mjs 净 0；security-invariants-doc.test.ts +15），自测：三条原反例不动 + 带参数放行两条 + 去参数又报 + 普通 Linux 文件带不带参数都报。security-invariants-doc 自身会被规则误收（约 20 秒）→ 倾向在规则里排除。仍欠：增量时间/45 分钟够不够、本机红绿。齐了就弹窗。
- S `s-line/home-tables-lazy` 8ac8044bc5（5 文件 +142/−30）统筹看过认可：listed 纯数据、resolveListed 首次使用解析并缓存拒绝、resolveWhole 给 baseline/mismatch 抛首个拒绝、open 只因自己条目失败；装配级用例在 home-store-baselines；文档两处同步保留。等 P fork merge 进 #2429 报新头 → 重打全量；S 在 #2429 留审。
- main = 58aca0e786（#2433 已合）。#2463 全量 12/60 红：surface-cross-positions.e2e 首跑红 IUI-07/08/10（Missing click target [data-tested-position-save]），重试红另一例 IUI-02…（DOM condition timeout）——两次红的不是同一例，与 #2463（只删 CI 步骤）无关；已 rerun --failed（attempt 2）。记给 T 分诊（偶发 e2e）。
- #2463 cbbffe75b5 重跑片绿 → 终审评论、已入队（QUEUED）。已通知 K：合入后 merge main、ready、报最终头。
- #2465 全量 run 46830330347 跑中（waiter 新）。P fork：自查无 import 副作用；已告知合 S 分支 + 加跑 home-store-baselines。
- N #2466（72ecba44e6，B27-UN-02）评审已贴：实现认可；要补一条 Linux CI 里跑的回归断言（installation-bindings 主人文件）；记录项：异步 forgetRetainedInstallationRecords 用开头快照。补完新头 → 全量（#2432 后）。
- #2465 1bcd5aa844 全量绿 → 终审评论、已入队（队列：#2463 AWAITING_CHECKS、#2465 QUEUED）。
- #2432 0f855944c8 全量 run 46833226109 跑中（草稿，入队前 gh pr ready）。之后：#2459 → #2466（补测后）→ #2429（P 合 S 分支后）→ W1-c2（C 修后）→ #2450 → K1（#2463 合后 K 报最终头）。
- #2466 新头 8fd828d8bf 增量（CI 回归用例）复核通过。等常规 CI、T 审测试、方向审阅 → 全量（#2432 之后、#2459 之前）。

## 12-02 下午（压缩后续记）
- 用户弹窗三项都选推荐：① 按用例只在 Mac 跑的约 165 例进 CI、改 security-invariants.mjs 一处、Mac 作业拆两片、SI 表 33 行挪列；② goals-host-no-direct-reads 改按 import 判断；③ 卸载结果如实说留下的图片槽与模型选择（N 另开小改动，合同请 C 合审）。已派 T、N，告知 K、C。
- main = d0ae176498（#2465）。已合：#2456 #2457 #2433 #2463 #2465。
- #2432 全量 56/60 红：workbench-browser-targets.e2e W2-18-BROWSER-GRANT-01（'status' !== 'alert'，两帧 rAF 后读 role），与 N 改动无关；已 rerun --failed（run 46833226109），T 分诊。
- 全量队列：#2432 重跑 → #2459（4b5c8f21a6）→ #2466（7ce50bf2a0，等 T 测试评审与方向审阅）→ #2429（等 P 合 main 与 s-line/home-tables-lazy）→ #2454（ccef9bdf54，DIRTY，等 C）→ #2450 → K1 #2464（a2941db9ad，DIRTY，等 K）。
- #2466 头 7ce50bf2a0：8fd828d8bf 之后只改一条断言说明（T 线审后），方向审阅第十八批不挡，常规 25 绿，可排全量。
- 113-8 清死码清单加：`plugin-holders.ts` 的 `pluginHeldElsewhere`（产品无调用方，只给测试转出，仍自读一次）；`forgetOrphanedInstallationBindings` 经 `installedIdentities` 自读一次（另一步，记着）。
- #1743 五行 12-02 已更新（260,178 字节）。
- #2454 头 ccef9bdf54 增量认可（resolveManifestText owner 可 null；pluginNameWords 七处）；对 main 冲突在 test-typecheck-baseline.json，等 C merge main 报最终头。已请方向审阅并行看。
- N 线 model_choice 方案认可（我的裁定，非用户原话，可改）：other_holder 不说；不另加「怎样清掉」句（前提：再装接着用为真）；判断失败按「有」；N 写、C 审合同、workbench 三处我审；#2466 合入后单开小 PR。
- T 线：surface-cross-positions 小 PR 可开（只在 Missing click target 重打标记≤3 次；imClick 按下前再确认或改用公用 click）；install-sheet 一例先查导航/frame 重建，不加可选链盖现象。
- 全量队列：#2432 重跑中 → #2459 → #2466（条件已齐）→ #2454（等 C）→ #2429（等 P）→ #2450 → K1。
- 【待问用户，攒批】删数据卸载时读不到而留下的图片槽绑定（含账号）与模型选择，重装同一安装后会被接着用（按 install_id 存；只有连接绑定有「重装前清残留」）。问：重装前要不要清掉？推荐清，落点波 3 统一权限服务接管卸载清理时一起做（涉及 S-60、S-91 语义）。场景：人选了「删数据」卸载，当时资料读不了所以留着；之后再装回来，插件不再问就继续用原来选的图片模型和账号。
- #2429 头 976f0fbc35 复核认可（树 = c1082a7112 + main 58aca0e786 + lazy 8ac8044bc5），评论 issuecomment-7339060099；常规检查绿后排全量，排 #2432 重跑后第一个（换包前提）。合入后删远端 s-line/home-tables-lazy。
- 方向审阅第十九批：#2454 增量与 N 线 model_choice 方案都不挡。
- X 线交接追加：波 3 把 `model_choice`（PluginRetainedKind）的告知带到新运行时的卸载路径；`.model-settings` 改按 plugin_uuid；`forgetSandboxHomeChoicesOf` 的测试导出随 installed-* 删。
- 113-8 包边界终审追加：ui-host 的 `pluginWordCopier` 与 plugin-runtime 的 `resolveManifestText` 是同一件事两份（两包互不依赖，都只依赖 SDK；合一应放 SDK，`tryOwnedTextRef` 旁）。
- T 分诊 W2-18-BROWSER-GRANT-01＝用例时序缺陷（side-panel-browser.ts:209 「已打开」status 顶掉拒绝 alert）；净 diff +10/−2 认可，与 surface-cross-positions 合成「e2e 等待条件」小 PR。产品缺陷记 BL，修复派 B 线（规则我定、非用户原话：礼貌播报不顶掉在显示的 alert），带确定性用例，T 审。
- #2432 重跑全绿（头 0f855944c8；合并提交只手解了一处 import 冲突，已看），已 ready 并入队。
- #2429 头 976f0fbc35 全量已起：run 46840098799。之后 #2459 → #2466 → #2454 → #2450 → K1。
- B 线播报修复方案认可（held 标志、捕获 pointerdown/keydown 让位、修饰键不算、丢不补播）。
- #2454 最终头 fa02628bdb 复核认可（合并只差基线文件，3775→3772 只降），常规检查在跑；W1-c2 在关键路径上，全量排 #2429 之后第一个，再 #2459 → #2466。#2466 T 线 Mac 实跑绿，条件全齐。
- T #2469（e2e 等待条件，头 5324d85f9c）认可，评论 issuecomment-7339414035；排全量槽在 #2429、#2454、#2459、#2466 之后。BL-side-browser-alert-overwritten 已建（B 线修）。
- T goals-host-no-direct-reads 净 diff：import 半边认可；退回补「不经 import 拿到对象」——五个名字改查代码记号（标识符/属性/解构/恰好等于的字符串），范围至少 apps/**/src。未推，等更新 diff。
- #2429 头 976f0fbc35 全量红 38/60：plugin-registry-generation RAC-572（apps/local-host/package.json 里 service-permissions 改名后没按序重排），真问题，退 P 修；标签已摘。
- #2454 头 fa02628bdb 全量已起：run 46842720307（常规检查同时在跑）。之后 #2459 → #2466 → #2469 → #2429（新头）→ #2450 → K1（头 66d68e1f90，已不冲突，等 K 报）。
- T goals-host-no-direct-reads 更新净 diff（+124/−25）逐行核完认可：import 半边（17 拦）+ 名字半边查代码记号（13 拦，留 /src/）+ 9 不误报；可推、单开 PR；常规绿+方向审阅后入队。向用户说明：比用户同意的「按引用判断」多保留了名字检查（改查代码记号），理由是不经 import 也能拿到对象。
- B #2470（头 74bd371be9，base=t-line/113-browser-grant-wait）产品改动认可；等 T 审用例后我 squash 合进 T 分支，随 #2469 一个 PR 一次全量落（省一次全量）。画布尺寸等待偶发（openSideBrowser，canvas 813 对视图 694）交 T 分诊。
- T #2471（goals-host-no-direct-reads，头 d3f2748d08）与核过的净 diff 逐行相同，评论已发；常规绿+方向审阅后入队，不打全量。
- #2470：T 审出一个口子（确认卡的 alert 先于拒绝，要读 before 并断言 !== before；GRANT-01 同补；held 改名 alertHeld），已转 B。
- 新产品缺陷（T 分诊）：侧栏浏览器视图变矮后 canvas 停旧尺寸，嫌疑 browser-socket.ts inFlight>1 丢帧不补；派 B，先钉死 viewport.height 再出方案。
- #2432 已合入 main。#2429 新头 d16241577f（只挪两行依赖顺序）复核认可，排 #2454 全量之后重跑全量。
- 方向审阅第二十批：#2471、#2470 不挡。后续：① #2471 整条测试在 Goals 迁入 clientFactory（113-5 ②）后删，113-8 核；② T 只读比对通用门禁 platform-plugin-imports.mjs 是否覆盖 17 种写法——有漏则补通用门禁（门禁改动，【待问用户】）；③ BL-platform-live-announcer（U 线/design-system 平台播报原语），B 在 #2470 里记。
- #2454 头 fa02628bdb 全量红 59/60：plugin-sample.e2e 内嵌脚本按旧签名调 parseLocalePack（没传主人 → SDK TypeError）。真问题，退 C：改样例、SDK 缺主人给明确拒绝、全仓扫旧签名（含内嵌脚本与作者文档）。标签已摘。
- #2429 头 d16241577f 全量已起：run 46844260929。之后 #2459 → #2466 → #2469(+#2470) → #2454 新头 → #2450 → K1（头 240c3c5763，草稿）。
- #2470（头 02acf3ad00，T 认可）已 squash 合进 t-line/113-browser-grant-wait；#2469 头 51e1318346，带 B 的 alert 修复 + BL-platform-live-announcer。等 T 改标题描述、常规绿后排全量。画布帧：viewport.height 已是新值＝帧没到前端，B 在本机打点定位。
- B 画布旧尺寸定位：browser-page.ts refreshScreencast 并发两次 start →「already active」清空 screencasting 而 Chrome 仍在录 → resize 不发 stop；非 socket 丢帧。方案（串行队列）认可，补三点：轮次失败不带死/不吞错、目标已没不调 CDP、答 inFlight 丢最后一帧会不会停旧画面。#2469 头 51e1318346 标题描述已改。
- #2471 已入队（常规绿，Verify Goal boundaries 跑过）。
- #2469 头 51e1318346 常规红一项：test-kit 墙钟用例 close() took 1629 ms（与改动无关），后台等工作流跑完自动 rerun --failed；T 改成不靠墙钟。
- #2450 头 a6bd5d0cf6 常规绿但 DIRTY，已请 A merge main 报最终头。K1 头 240c3c5763 常规 28 过 4 在跑，等 K 报。T 的 Mac CI 本地提交 d228c9ee8c（90/91 挪列）等净 diff。
- T Mac 测试进 CI 净 diff（t-line/113-darwin-ci 6ee50aba71，39 文件 +165/−57，未推）逐行核完认可：门禁只多「带 --with-macos-cases 的阻塞 Mac 作业覆盖 hasMacOnlyCases 文件」一条路；SI 32 文件脚本比对＝纯挪列 90 引用。要补：分片+参数不重不漏的断言；PR 后入队前要 CI Mac 机上的执行证据（非跳过）。推送等 K1、K2-a。告诉用户：队列里 Mac 作业 16–18 → 每片 20–25 分钟。113-8 记：矩阵写死 [1,2] 门禁看不出少片。
- K1 #2464 头 240c3c5763（ready，常规 32 绿）复核认可，评论 issuecomment-7340314848；全量排 #2429 之后第一个。改派：`pageRequests` 死路（合同字段 + plugin-page-routes.ts + plugin-page-http.ts:155）在 K2 删，C 合审（K1 删了它唯一的拒绝用例 SYS-15 S-47 registered HTTP pages）。K2-a #2467、K2-dir #2468 等 K1 合入、落到 main 后再审（K2-dir 的 storage 改动请 S 看）。
- 全量顺序：#2429（进行中）→ K1 #2464 → #2466 → #2459 → #2469 → #2454 新头 → #2450 新头。
- #2429 头 d16241577f 全量 60/60 绿，已入队（第 2，前 #2471）；标题已去「草稿」。合入后：删远端 s-line/home-tables-lazy（S 线做）、更新 #1743、换包前提只剩 #2450（新头 7206e822f4，常规在跑）。
- K1 #2464 头 240c3c5763 全量已起：run 46848219997。之后 #2466 → #2459 → #2469（头 fe59997860）→ #2454 新头 → #2450。
- 我的失误：旧头 #2469 的自动 rerun 把新头 CI（46847595865）顶成 cancelled；已取消旧 rerun（46844504421）并整份重跑新头 CI。教训：对会再推的 PR 不挂「跑完自动 rerun」。
- T Mac 进 CI：断言已补（6a24af1ce2）；取证办法认可（pool.mjs:140 pass/tests，跳过不算通过）。
- #2471 已合入 main（43ca5f154c）。#2429 在队列第 1。
- K1 #2464 头 240c3c5763 全量红 36/60：plugin-styles.test.ts RAC-759/760/764（旧创作台样式表与客户端的残留引用）；退 K，要求逐例判断+全仓彻底扫旧名。标签已摘。
- #2466 头 7ce50bf2a0 全量已起：run 46849531251。之后 #2459 → #2469 → #2450（头 7206e822f4，复核认可，评论 issuecomment-7340682750；入队前等方向审阅确认 1d8673e01b 那条挡已解除）→ #2454 新头 → K1 新头。
- 方向审阅第二十一批：#2450 头 7206e822f4 原挡解除、a6bd5d0cf6 不挡，可入队（全量绿后）。文档 PR 待记：113.md:211 那条换包分支 c4a 的债加一项「删 AssistantContinuations.release 按 session_id 的分支」（c4a 后不再有没有会话的对话）；换包接力时提醒 A 线。
- #2466 头 7ce50bf2a0 全量绿，已入队（第 1）。合入后：N 开 model_choice 小 PR；更新 #1743。
- #2429 被队列踢出一次（09:29）：merge_group run 46848238410 Security invariants 2/8，plugin-page-reviews.e2e SYS-15-U10 :128 无就绪条件，重试两次红；PR 常规与全量同头绿 → 判时序，已重新入队（第 2）；T 分诊（并看 #2433 是否带来时序变化）。若队列再红同一条：不再重试，等 T 结论。
- #2469 头 fe59997860 常规红：test-typecheck 3→4（workbench-browser-targets.e2e），退 T 修。
- #2459 头 4b5c8f21a6 全量已起：run 46853143247。之后 #2450 → #2454 新头 → #2469 新头 → K1 新头。

## 12-02 续（压缩后）
- #2459 全量 run 46853143247 失败 = 基础设施（28/60 片 pnpm install 校验 lockfile 时 npm 源超时，其余 59 片被 fail-fast 取消）。头 4b5c8f21a6 未动；#2450 全量后 `gh run rerun 46853143247 --failed`（先确认头没变）。
- #2450 全量 run 46855102674（头 7206e822f4）进行中，后台等待 byaknvow0。
- T：#2469 头 4d607cfb6a 增量认可；要求在 #2469 里修 plugin-page-reviews 第 71 行就绪条件后报最终头；「遮住的页面 Git 结果区保持关闭」若是产品行为由 T 写 BL 草稿给我派 B。
- 待办：#2429 合入后请 P 量一次权限链在动作派发上的额外耗时（T 怀疑它让 commit 请求变慢，触发 SYS-15-U10 的时序口）。
- 全量顺序：#2450 → #2459 重跑 → #2469 最终头 → #2454 新头 → #2464 新头。
- #2466 已合入 main 9d7c468a5b；已通知 N 开 model_choice PR。
- #2450 全量红（7206e822f4，ASC-58：connector-failure-reminders.test.ts:99 期望 work_id ""，实际 undefined，本 PR 把 assistant_notices.work_id 改可空所致）→ 标签已摘、退回 A（改测试期望 + 确认合同与消费方；不许把空缺补回 ""）。
- #2459 全量重跑中（run 46853143247 --failed，waiter byffv9j4g）。队列 waiter bn5xh3kjz 盯 #2429。
- K2-a #2467 预审已发（issuecomment-7341664099）：C-03 五处挡合并 + 三处答清。
- 全量顺序：#2459 重跑 → #2469 最终头 / #2450 新头（谁先报谁先）→ #2454 新头 → #2464 新头。
- #2469 最终头 e23caed469（冻结）增量认可；#2459 重跑完后排全量。
- 裁定（非用户原话）：BL-git-covered-prepare-result 选 (a) 维持现状，类型「体验改进」、低、不派 B；草稿在笔记夹 t-line-BL-draft-git-covered-result.md，下一个文档 PR 入库。
- **#2429 已合入 main 750916cbc7**。已通知 P（清理自己的树、量权限链耗时、等 W1-c2/换包）、S（删 s-line/home-tables-lazy、合审 K2-a/K2-dir 存储部分）、A（#2450 合 main 后报最终头；vendor 不动）。换包前置只差 #2450。
- **待弹窗（攒批）②**：通用门禁 `scripts/gates/platform-plugin-imports.mjs` 漏拦两种写法（`import("…goals/" + part)` 拼接；绝对路径 `"/…/plugins/native/goals"`），且跳过 apps 下 16 个测试文件。要不要补（变严，属改门禁）；推荐：两种写法补上、归 G 线；测试文件不纳入（测试引插件实现是另一回事）。T 的实跑对表：笔记夹 t-line-peq03-vs-goals-imports.md。用户答复前不改脚本。
- **待弹窗（攒批）①**（旧）：删数据卸载时留下的图片槽绑定与模型选择，重装前要不要清（推荐清，波 3）。
- #2459 重跑真红：32/60 片 work-placement-plugins.e2e QEA-184（plugin-stage-list display:none，点击送不到），两次都红 → 标签已摘、退回 T 分诊。
- #2469 e23caed469 全量 run 46858105671 进行中（waiter 新）。T 已给 A 的 ASC-58 改法（期望 undefined）。
- 全量顺序：#2469（跑中）→ #2450 新头 / #2454 新头 / #2464 新头 / #2459 新头（谁先报谁先）。
- P 实量：#2429 对动作派发零新增耗时（运行期无 createPermissionService/openHomeDatabase 调用方；check() 0.17 µs/次）。SYS-15-U10 时序口与 #2429 无关，结论＝用例缺就绪条件（已在 #2469 修）。笔记 p-line-2429-dispatch-overhead.md。P 只清了自己的树；recursing-cori-535182 与 #2446 的树仍待我核。
- S 合审 K2：#2467、#2468 存储部分都可以。K2-a 合 main 时补：HOME_DATABASE_TABLES=[PERMISSIONS_HOME_TABLES, PLUGIN_STUDIO_HOME_TABLES]；HOME-DATA 第 67 行「现在还没有主人」过时（#2429 合入时没改）要列两张表与主人。K2-dir 建议：用真实 installIdentity 算 ID 喂 ensurePlatformOwnerFilesBase 断言被拒。S 远端分支已删。已问 S 剩余清单。
- S 线 113-4 剩余 19 项清单已收（S 消息 12-02）；开工：1（home.db 第一组五主人 + 收敛清单文档）→ 9 原语泛化 → 11 CAS 原语 → 2 方案（先给我看）。13 等 K2-a/K2-dir 合入后通知 S。
- **待弹窗（攒批）③**：SLIM-05「69 入口收敛为 4 块」的例外——server.sqlite（讨论库，服务端同构格式）与 projects/catalog.db（+各分区库）不并进 4 块；S 建议都不并，等 S 补白话理由与代价。sync.db 已定不进。
- N #2472（卸载结果如实说，头 4622dbba06）：评审已发（issuecomment-7342319579），挡一处（补「别处还装着时不说」断言）；合同转 C 合审；工作台文案我已认可。X 线开工清单加：删 local-host index 的仅供测试导出 forgetSandboxHomeChoicesOf。已问 C W1-c2 进度。
- 方向审阅第二十二批：#2472 不挡。建议（已转 C 合审时判断）：PluginRetainedKind 与 plugin-install-actions.ts:127 enum 两处手抄 → contracts 一份取值数组；workbench KEPT 加 satisfies。
- #2469 e23caed469 全量绿（46858105671）→ 终审评论已发、已入队（位置 1）。
- #2450 新头 59c5cc8014（2e6fc6df14 + 合 main，合并核过）：差一处——assistant-reminders.test.ts:42 被删的 settleNotices({work_id:""}) === 0 要加回；已发 A，报最终头即排全量（槽空着留给它）。
- #2459 新头 aafc27789b（T 未报）；#2472 等 N 补断言；#2454 对 main DIRTY（等 C）；#2464 等 K。
- #2459 新头 aafc27789b（588e18805e + 合 main）认可、冻结：QEA-184 是用例缺就绪条件（reopenRecord 重开灵光前点行），非 #2459 所致。排在 #2450 之后跑全量；A 八分钟内不报就先起 #2459。观察项：Shelf「用于这个项目」弹窗 12 s 没开（未复现，再出现加诊断）。
- #2450 最终头 c13447954b（加回 settleNotices 空串断言）全量 run 46862372143 进行中（waiter 新）。之后：#2459 aafc27789b。#2469 在合并队列（waiter bn9m5w4nr）。
- W1-c2 #2454 头 efd0f25cc9：增量认可（assertTextOwner、样例脚本传主人）；对 main CONFLICTING（project-review-commands.ts）→ 已让 C 合 main + merge:regenerate；并请在本 PR 让 installTextForTest 少传 owners 时拒绝而非显示「…」（有合法情形则不做并写明）。最终头后排全量：#2450（跑中）→ #2459 → #2454。
- C 合审 #2472（issuecomment-7342730894，头 dd05b27223）：合同认可；取值数组在本 PR 做（已转 N），工作台 KEPT/WHY 搬 TS 记 BL（N 写草稿）。C 预计 30–40 分钟报 #2454 最终头（合 main 无冲突，构建中）。
- S #2473（home.db 第一组：mainline、home-pages、context-onboarding；头 d414720299）评审已发 issuecomment-7342777614：挡三处（同步事务入口与规矩、旧文件行为、113.md 措辞）。T 合审测试、方向审阅并行。placement/characters 后放。裁定（非用户原话）：context_edges 唯一主人 = modules/context-ledger。
- **待弹窗③材料齐了**：笔记夹 s-line-17-server-catalog.md——server.sqlite（团队服务器单独部署时没有 Home，也用同一份库；并进去要给服务器伪造 Home）；catalog.db（Host 没跑时卸载/管理命令先开它判断「是不是 Molis Work 的目录」再定位各项目库；并进去约 29 源文件 + 257 测试文件、卸载归属判断重写）。S 建议都不并，作为 SLIM-05 的写明例外。
- 弹窗批现有三条（①重装前清留下的图片槽/模型选择 ②通用门禁两处漏拦 ③SLIM-05 两个例外），下一个安静点弹。
- **待弹窗④（换包 PR 合并前必须问）**：上游删了模型对补充要求的自述（acknowledge-inputs / receipt.handling，#154；总规范 D-53/PS-14 已定裁撤，但当时写的是「死枚举」）。Work 侧实际有三处活界面随之消失：①回执上「AI 说」一行与明细 ②助理里「AI 记下的约定」块 ③Coding 报告与助理交付单的「AI 说：处理方式…」；收件箱「读了但没说怎么处理」「AI 说暂不采纳」两组去掉。A 在换包分支按整段删做（单独提交、可回退），白话材料 a-line-model-claim-removal.md 待 A 给。推荐：同意删，不在 Work 另做。
- 方向审阅第二十三批（#2473）：同意三处挡。我据此把第 1 处定细（issuecomment-7342836717，非用户原话）：withHomeDatabase 与事务入口只收同步函数（thenable 即抛），四处手写事务（mainline、home-pages、permissions、purge）改调原语；首页/主线服务改「同步读→借用外 await→同步写核版本」，本 PR 做完。forgetProject 登记放第 9 项 PR（第二组前）。113.md 清单末条拆写。已告 S、P（P 合审 permissions 那处）。
- 弹窗③措辞更正：真例外只有 catalog.db 与 server.sqlite；分区库不算例外。
- T 合审 #2473 测试（issuecomment-7342838530）：无放宽；四条改进全采纳并转 S（reread 读 reader、删中途 releaseHeldHomeSqlite、C-12 共用写连接事务隔离用例、主线删项目清理行为测试）。
- B #2474（草稿，头 6ce2ff3fd4，screencast 起停串行）：评审认可；要答 connection.send 断开时是否必结束；转正后 T 合审用例；全量排 #2450 → #2459 → #2454 → #2472 → #2474。另记 BL-side-browser-socket-drops-last-frame。
- T 合审 #2474（issuecomment-7342897066）：不挡；可选的假 CDP 确定性单元例由 B 决定（不强求）。#2474 待 B 转正 + 报冻结头 → 排全量。
- B：#2474 send 必结束（cdp.ts 超时 30s / 关闭即 reject）认可；常规检查绿后**我来 gh pr ready** 并排全量（B 授意）。B 线波 2 纯删除五组（G1 coding/git/diff、G2 goals/issues/cognia、G3 feed/risk/inbox、G4 pages/ppt/todo/jelly/lingguang、G5 schedule/workflows/work-brief/images/dataset/form）：顺序 G3→G5→G4→G1→G2，先开 G3（函数级方案 b-line-w2-g3-plan.md 先给我）。
- **待弹窗⑤**：B 线波 2 每个 PR 要删 tooling/gates/error-owners.json 里已删错误码的登记行（门禁登记文件）。等 B 给 G3 精确行后弹；一次问清五组同口径（只删不加、不动计数阈值）。推荐同意。
- 波 3 迁库前提（journal/attention/contextLedger 替代口）已问 S。X 线开工清单加：16 个 database.ts 裸 CREATE TABLE→IF NOT EXISTS、去 version、store_name→plugin_uuid（main 上 56 处）。
- S #2473 头 06d542233a：只完成第一条评论（withHomeTransaction、README、旧目录实测、113.md 措辞）；定细要求（同步借用、四处事务改调原语、服务三段式）与 T 四条未做 → 已告 S 继续，冻结取消。
- **告知用户 + 113 出口清单**：#2473 合入后，留有旧 `mainline/`、`home-pages/` 目录的 Home 上 `uninstall --purge-user-data` 会整次拒绝（当成未归属条目）；启动/备份/恢复/普通卸载照常。真实 Home 要 purge 前先移走这两个目录或整个重建（决定 69）。不加兼容代码。
- #2450 c13447954b 全量再红（3/60：workbench-context-whole-characters BL-976 九例 startNew is not defined）→ 标签已摘、退回 A（要求本机跑全受影响测试再推，附清单）。全量槽给 #2459 aafc27789b（run 46865154074，waiter 新）。#2469 仍在合并队列（AWAITING_CHECKS）。
- **#2469 已合入 main d5e8e8a727**（含 B 线 #2470 的告警修复；#2470 PR 本身待关）。
- B W2-G3 方案（b-line-w2-g3-plan.md）risk、inbox 两节认可，开写；feed 节待补。裁定（非用户原话）：risk.closed 保留、不进 G3（记 113 出口「未点名限制候选」）；inbox 生成前材料版本核对删（expected_materials 无消费方则整字段删）；G3 一个 PR；I3 去 20 条上限要说明调用靠什么有界 + 按钮带条数，否则先不删。
- **待弹窗⑤撤销**：error-owners.json 登记的是路径→前缀，不登记错误码；G3 不改它。仅当某组整文件删到登记路径时再问（带精确行）。待问清单回到四条（①②③④）。
- 113 出口「未点名限制候选」清单：risk.closed。
- A 换包本地准备：151→79 个编译错（本地提交 a410b66294，vendor/lockfile 未提交未推）。合同：AgentMcpToolRef.version 删（C/P 合审）。
- **待弹窗⑤（新，换包前必须问，涉安全不变量 S-12 + 用户 12-01 恢复口径）**：上游 #170 删 verifyNodeStorageContents 无替代 → home-backup 的快照一致性检查与恢复前「助理运行记录用本 Home 密钥认证」两处没了。A 建议删、读取时按 damaged 跳过。材料：A（a-line-swap-user-questions.md）、R（r-line-swap-170-188.md）、S 口径，都在收。
- **待弹窗⑥（换包）**：记忆 paused 并入 disabled（#188）；界面「已暂停」→「已停用 · 依据不在」，行为不变（依据回来自动恢复、本人停用不恢复）。先查 SDK 有无原因字段。
- 换包类弹窗 = ④⑤⑥；其余 = ①②③。材料齐后分两次弹。
- B G3 feed 节认可。裁定（非用户原话）：selected_for_context 同批删；security-invariants-feed-sync.test.ts:49 可删（S 行同步、真并发出口要有断言）；F7① 墙钟强杀进 G3（要说明卡住的拉取靠什么结束，N 合审）、② 规则字数两处放开进 G3、③ 不删（同 I3，记模型配额）、④ 忽略的消息不能加入 Inbox/转目标 → 113 出口「未点名限制候选」（现有：risk.closed、feed 已忽略消息的操作限制）；F4 只去保留历史那种确认。I3 不删（平台无花费上限）。
- 转 C：kernel action-service.ts:501,508,571 模型答完后因版本变化丢结果（同类毁果），归谁、何时处理。
- R 核实（r-line-swap-170-188.md）：#170 删后只在 readSecure 时 AES-GCM 认证，失败抛 STORAGE_ENCRYPTION_UNAVAILABLE，不标 damaged、无 drop 出口；钥匙随归档走、无 keyRoot、无整批核对。被改正文的运行记录：会话能开，replay/conversation() 失败，history:"session" 开跑整次失败。→ A 的「按 damaged 跳过」不成立，已让 A 改。#188：disabled.reason 可用，自动恢复归 App → 不另记账。
- **弹窗⑤改成三选项**：接受（恢复信任备份文件）/ Work 自己在备份清单上用 Home 主密钥做整包 MAC（等 S 给代价）/ 回上游补 keyRoot（要改具名提交，与上游 §3.5.1 方向相反）。另有可用层问题（读不出的运行记录让对话续不上、无丢弃出口）由 A 出最小出路方案。
- **W1-c2 #2454 最终头 30192511a7（冻结）已核认可**（合 main 12243f8400 与机器合并一致；refuseUnnamedPack）。#2459 全量（46865154074）一结束就起 #2454 的全量（优先于 #2450）。方向审阅在看增量。已转 C：kernel action-service.ts 三处同类丢结果。
- 全量顺序：#2459（跑中）→ #2454 → #2450 新头 → #2472 → #2474 →（#2473、#2464 新头）。
- #2472 头 12a27f24d5 复核认可、冻结（issuecomment-7343385991）；N 的 BL 草稿 `n-line-BL-draft-retained-key-tables.md` 收文档 PR。
- 方向审阅第二十四批（#2454 增量）：不挡。两条记给 C 在 W1-d 做：① `assertTextOwner` 不导出（SDK 公开面少一个名字，全仓无外部调用方）；② 「键属于主人」规则收成一个函数（locale-pack.ts:63 与 refuseUnnamedPack）。
- #2474、#2464 与 main 冲突，已通知 B、K 合 main。K1 清查笔记 `k-line-k1-stale-sweep-1202.md`：RAC-764 留 3 条占位舞台样式在共用表（K2-c 删）——新头时核对 RAC-764 断言改了什么、PG-070「只许减少」是否被违反。
- #1743 已更新四处（260,097 字节）。
- #2459 全量 46865154074 全绿（头 aafc27789b）。常规检查 Gates/contracts 红：`tests/action-before-effect.test.ts`「form: revoked during model wait…」15 s 超时（文件第一例冷启动 23 s，其余 2–6 s；#2459 只改浏览器夹具，无关）→ 已重跑失败作业（run 46861922548），waiter byjlsmnxl。绿后入队。事后交 T 分诊这条偶发（第一例冷启动）。
- #2454 全量已起：run 46868845077（头 30192511a7），waiter bg4ss9fts。
- 文档工作树 `.claude/worktrees/113-coordinator-rulings`（分支 docs/113-coordinator-rulings-1202，本地提交 a5ac6ff2b1：两条 BL），未推；等 #2472、#2473 合入后补 113.md 再开 PR。
- #2459 已入队（issuecomment-7343761020），等合入。#1743 已更新。
- 新头全部复核认可并冻结：#2450 3fb1d72fbe（BL-976 截取带真 startNew）；#2474 4782cc37ec（合 main + 确定性单元例；检查绿后我转 ready）；#2473 5f0bef1b22（issuecomment-7344062879；请 P 看权限服务换事务入口，入队前要结论）；#2464 06b1b65272（占位舞台 3 条样式，K2-c 删）。
- 全量顺序（改）：#2454（跑中 46868845077）→ #2450 → #2464 → #2473 → #2472 → #2474。
- T 分诊 action-before-effect：同意 test.before 预热，并进 T 下一个 PR。产品侧 Home 级 schema 同步检查 0.7 s 记给 X。
- 弹窗材料齐：A `a-line-swap-user-questions.md`（④#154、⑤#170 两层、⑥#188）、S `s-line-backup-after-verify-removed.md`（推荐 Work 自己给清单盖章，150～200 行）。A 另有「记忆授权并口」四点等我定（见 A 的消息，尚未到）。
- 弹窗待弹：①重装前清留下的模型选择 ②platform-plugin-imports 补两种写法 ③catalog.db/server.sqlite 例外 ④#154 ⑤#170（推荐 S 方案）+ 读不出的对话最小出路 ⑥#188 文案。#2454 入队、起下一个全量后弹。
- #2454 全量 46868845077 绿 → 已入队（issuecomment-7344116644）。队列：#2459、#2454 AWAITING_CHECKS。
- #2450 全量已起：run 46872663948（头 3fb1d72fbe），waiter bh9v14mnc。之后 #2464 → #2473 → #2472 → #2474。
- W1-c2 合入后：C 开 W1-d；开 X 线（简报见摘要 + Home 级 schema 同步检查 0.7 s）。
- #2459 已合入 main。#2454 队列中。
- **我定的（非用户原话，要告诉用户）**：
  - A 记忆授权并口：① 插件 namespace 按 (a) 固定过滤，(b)（extra 写插件 id）不可自行上、要回来问；② 遗忘进行中范围读整次拒（条件：这一轮不能整轮失败）；③ 「允许记住」关了仍能停用 → 可信调用上下文标记。
  - S 第 9 项：一个 PR（块名推广 + forgetProject + observation/evaluation 进 observation.db）；home-backup.ts 只许改 481–486 行；search 现在不进块名集合；表名跨块唯一；引导暂存文件随第 11 项进 blobs。evaluation 照搬，BLIND-26 按需挂载归 A 线（113-6）。
  - T：action-before-effect 加 test.before 预热。
  - K1 #2464 留 3 条占位舞台样式到 K2-c。
  - W1-d 带：assertTextOwner 不导出、键归属规则收一处。
- 113 出口清单补：真实 Home 留有旧 `evaluation/` 目录时 purge 也会拒（同 mainline/home-pages）。
- **main = 1a21344de6**（#2454 W1-c2 合入）← bbf409d438（#2459）。
- #2450 全量第三次红：work-line-layout.e2e 五例（标本底栏条数 ===4 过期）。退回 A，要求完整清查清单 + 合 main 后新头。换包前置仍未合。
- #2472 全量已起：run 46876052363，waiter b0qo07dfz。#2474 已转 ready（CLEAN），下一个全量。
- #2464、#2473 因 W1-c2 合入再次冲突，已通知 K、S 合 main（#2473 解冻只为合 main）。
- 待办：开 X 线（W1-c2 已合）；C 开 W1-d。
- X 线：start_session 被拒（本轮非用户亲启），已提卡片 task_719e1399，等用户点开或亲口说开。
- B #2475（W2-G3，草稿，头 68cdc2add4，99 文件）：已派只读评审子代理（Sonnet high）；我另看文案表，T 看底线测试，N 看墙钟。refs/review/2475 留着给子代理用，审完删。
- **kernel action-service 三处（C 线只读结论，统筹采纳，非用户原话）**：:508 停用路径保留；:571 recheck 里 ①位置被停用 ②改绑别的判断 = C-09 保留，③「仅 revision 变了就丢模型结果」= §5.4-2 毁果，删；:560 registrationToken 不等：停用/卸载拒（留），同一定义仅重新登记 → 改成「定义仍在且兼容就放行」；:501 配置页 CAS 记 113-6 松绑清单（低）。③ 与 :560 归 P 线 113-3 波 2 权限接线时做，各记一条 BM，带用例（判断中途改绑定标题→照常写；停用或改绑→拒）。若有安全不变量行断言这两处的拒绝，P 先回来、我问用户。B #2475 的 feed-capture-scenes 改名那格届时跟着改。
- **#2473**：P 合审无异议（issuecomment-7344093057）；P 指出 home-database.ts:272 COMMIT 在 try 外、失败不回滚 → 我定本 PR 修（与合 main 同一次推）+ 一例。P 侧既有问题（permission-service.ts:143/159 内存索引与撤权通知在提交前生效）P 放 P3a 修。
- **S 第 20 项「撤服务的项目事务加入」**（新增，统筹认领）：attention / contextLedger / artifacts.join / notifications / overview 五样服务经 `joinPluginTransaction` 加入分区主库上插件的事务；插件表迁 libraries/<uuid>.db 后无法同提交。改合同原子性（CONTRACT-CHANGES:126、S-68、S-88）→ S 出方案 → 我审 → **问用户**。B 波 3：risk 现在可迁；inbox 等 attention；其余更后。
- **A 记忆授权改判**：② 遗忘改为先 SDK remove 落墓碑再物理清除（同意，内部顺序）；① 插件 Run 开场召回无过滤口 → **弹窗第 ⑦ 项**：(c) 上游记忆配方加 filter、挪具名提交（推荐，R 在评估 `r-line-memory-recipe-filter.md`）/(d) 插件 Run 不做开场召回 /(e) extra 记插件 id + restrictions。用户定前这一处不接，不许用「整次不放行」顶上。
- #2475 合审已派：T（底线测试、S-133）、N（删墙钟）、子代理（整体）；我给 B 一条文案意见（「关联对象」→「内容」）。
- **113 出口清单·未点名限制候选（B 报）**：risk.closed；被忽略消息拒手动入箱/升格；inbox generatePages 标题 80/说明 4000；inbox evaluate 中途 subject_changed 断整批；账号来源名 bounded(…,80) 静默截断与输入框 maxlength 80。
- C：W1-d 本地 619048e9e9 已含方向审阅两条；待开 PR。T：预热并进 Mac CI 分支 230e864251（未推，等 #2464、#2467）。
- A：#2450 本地已修 work-line-layout（a9c47193bf，合了 main 1a21344de6），250 个文件清查在跑，未推。
- B：#2475 本地两个文案提交（e9b60c7326、8b2af3e68b）未推，等合审意见。**Risk 迁库方案认可**（`b-line-risk-library-plan.md`）：文件名先 `risk.db`（UUID 文件名归 W1-f/X）；可用范围不变。待问用户（低，不急）：Risk 要不要对个人空间开放。113 出口说明补：旧项目库里的 risk_* 表与数据零迁移。
- #2475 T 合审（issuecomment-7344903356）：无 High。必改三条（我采纳，B 改）：M1 feed-capture-scenes「不新增入箱」按条数数永不会红 → 断言入箱记录状态；M2 C-08「连同本地历史删除」界面确认无测试且本 PR 加了 if(local) 分支 → 补用例；M3 delete_local_history 删掉的来源再加回时 revive 保留旧游标与 manual 排程、删掉的消息拉不回来 → 修产品。低：CONTRACT-CHANGES 未登记。等 N 与子代理意见齐后一并发 B。
- **#2475 统筹评审已发**（issuecomment-7344951056；子代理报告 + 我核实前三条）：七处必改——①Risk 关联搜索缺 kinds 被拒（高）②规则保存授权检查对旧版、judgment 被覆盖 ③Inbox 提交前 readMaterial 因条目状态/修订号丢稿 ④方案动作按目标 schema 校验后降级（generatePages 80/4000 不动，花费相关）⑤T 的 M1–M3 ⑥来源加回如实 + 删除→加回→同步一例 ⑦升格孤儿 Goal。等 B 新头；N 合审未回。refs/review/2475 已删。
- **12-02 弹窗结果**：#2472 全量绿（46876052363）→ 已入队；全量槽给 #2474（4782cc37ec，标签已重打）。
  - 八问弹出：用户只定一条——**读不出的对话：「弹窗询问，让用户 Fork 或者新开，把能读出来的上下文带过去」**（用户原话）→ 已转 A 出方案（a-line-unreadable-conversation-plan.md）。
  - 其余七条用户都回「没懂」：插件开场记忆（问「什么叫别的插件记的记忆」）、备份恢复核验（问「本机恢复还是跨机器」）、#154、#188、重装前清理、门禁补漏、并库例外。→ 在回复里用白话重讲，等用户答（可回「都按推荐」或逐条）。教训：弹窗别用「图片槽绑定/门禁/具名提交/Host/Home 库」这类词。
  - R 评估（r-line-memory-recipe-filter.md）：配方加 filter 约 25–35 行 + 测试；续跑处必须同改；pinned 与 filter 同给 → 我定 (a) 开跑校验报错（非用户原话）。
- **12-02 第二次弹窗（白话）用户答复**（原话见 memory batch-113-popup-decisions-1202.md）：
  - ⑦ 插件开场记忆：要「更综合设计…由插件在 manifest 里声明」→ 出方案（Artifact 文档）；上游 filter 多值 namespace 是机制前提，但改上游/挪具名提交未获准，随方案再问。
  - ⑤ #170：**接受少这一道** → 不做 S 盖章；A 的 13f178893d 成立，S-12 与 HOME-DATA 改写（用户已同意放宽）。
  - ④ #154：**要保留，结合 TaskBoard 呈现** → 出方案；换包与它的先后要再问。
  - ⑥ 文案「已停用 · 依据不在」✔。① 重装前清掉 ✔（N，波 3）。② 门禁补两种写法 ✔（测试文件不纳入）。③ 两个例外 ✔。
  - 换包现在卡在：⑦ 方案、④ 方案（或用户同意先换包后补）。
- 现况：#2472 队列 AWAITING_CHECKS；#2474 全量 run 46879692919 queued；#2464、#2473 仍 CONFLICTING（等 K、S 合 main）；#2450 等 A 清单跑完（本机两处红，assistant-head.ts 一处产品修）。
- 用户答复已分发：A（#170 删成立 + S-12/HOME-DATA 改写；#188 文案；#154 → a-line-154-taskboard-plan.md；记忆范围 → a-line-plugin-memory-scope-plan.md；读不出的对话 → a-line-unreadable-conversation-plan.md）、R（r-line-memory-recipe-filter.md 续节、r-line-154-taskboard.md）、S（不做盖章、两例外确认；queued）、N（重装前清，波 3，先给方案）、T（门禁补两种写法小 PR）。
- #2474 全量 46879692919 红 36/60：characters-window-drafts.e2e B36F-04 角色选择器 22 s 没开（首跑+重试都红；与 diff 无关；#2472 同片通过）。已 rerun --failed；T 分诊。该 run 合并基 d5e8e8a727（旧）。
- #1743：#2472 已入队、#2474 全量进行中 已改。
- **待合成两份方案给用户（Artifact 文档）**：① 插件记忆读取范围由 Manifest 声明（含是否改上游 + 挪具名提交）；② AI 对中途补充的处理并进 TaskBoard（含换包先后）。等 A、R 的笔记。
- #2464 新头 bedcfb2b84 增量认可、冻结，全量已起（run 46882916281）。#2473 新头 331d0f7d10 增量认可、冻结（COMMIT 失败回滚 + 关连接重开），常规检查绿后排全量（#2464 之后）。#2474 rerun 进行中。
- A 读不出的对话方案（a-line-unreadable-conversation-plan.md）认可，三项我定（非用户原话）：资料方式带、三按钮、换包后单独 PR；「新开不带」是 A 的理解，要向用户确认。
- **main = 7f845ccfe5**（#2472 合入）。#2474 rerun 绿 → 已入队（B36F-04 偶发交 T 分诊）。#2464 全量 run 46882916281 进行中。#2473 331d0f7d10 常规全绿，排 #2464 之后。
- **12-02 第三轮弹窗（方案文档 https://claude.ai/artifact/GFcPBnRq8x4J8wyizoEYo8 ）**：默认读 自己+共用，且要告诉开发者哪些插件会记记忆及大概内容（A 补方案一节）；点名=安装即同意；补充↔任务板=系统自动记录（R 的 (A)）；去掉「加进计划」；**同意改上游一次、改完再换**（记忆配方过滤多值 + 板修改盖章；(B) 不做）；读不出的对话「新开一段」不带。
  - 已分发：R（做两刀、合入后报新具名提交）、A（改两份方案、vendor 仍不提交）、C（预告合审，queued）。
  - **换包具名提交 bc1ab8622b 作废待换**：R 合入后的新 main；动 vendor 前把新提交号报用户（已获准挪，报即可）。
- 我定的（非用户原话，已/要告诉用户）：N 重装清理三步一个 PR、读不到照 BL-596 拒装；A 读不出的对话三项；pinned+filter 同给报错。
- 113 出口清单补：换包后真实 Home 留有旧 `agent-runtime/records` 目录时快照会被拒（HB-12 改写）。
- N 更正：「重装前清掉」现有代码已做到（109-3 后同 install_id 一行、uninstalled 才清）；原三步作废 → 小 PR 只补测试（走真实重装路径、不加测试导出、加「Q 还装着不清」断言）与 S-60/S-91 各一句。我先前「顺带修缺陷」的裁定作废（要告诉用户）。
- T #2476（PEQ-03 补两种写法，头 3a60ca3ef0）评审认可，全量排最后。
- **C W1-d #2477**（头 af86d209aa，554 文件，已合 main 7f845ccfe5）开审：三个只读评审（核心合同 → scratchpad/2477-review-core.md；分类全表 → 2477-review-classification.md；读取方与测试 → 2477-review-readers.md），P 合审授权链、T 合审测试、方向审阅并行。C 冻结头、备 W1-e 方案。
- R：一个上游 PR 两个提交，约 4–5 小时就绪；R 不合并 → 统筹按 10-17/10-25 口径审后合，或请用户合。
- 全量排队：#2464（run 46882916281 跑中）→ #2473 → #2477 最终头 → #2476。
- #2464 bedcfb2b84 全量绿（46882916281）→ 已入队。#2473 全量已起 run 46886500856。队列：#2474 AWAITING_CHECKS、#2464。
- P 合审 #2477（issuecomment-7346137108）：无阻塞、C-08 没放宽。待并入我的汇总：① memory.change 含 remove 真删却标 local_write → 我倾向本 PR 改（拆动作或取 destructive）；② prologue-action-gateway.ts:65 只判 destructive → 改 isIrreversible；③ 两处显示回退 home-pages-http.ts:147、recommendation-catalog.ts:36（看评审结论）。等三个评审子代理 + T + 方向审阅。
- 方向审阅第二十五批：#2477 条件挡一处——horizontal/evaluation/src/replay.ts:24-50 隔离回放对已声明 external_send 的动作不拦且留按 id 猜的正则表。我定：本 PR 加「effect===external_send 即拦」（纯收紧）；正则表删除留给 T/113-8（先盘点 external 定义，不无审计地放宽）。另：home-pages-http.ts:147 缺视图时不给 effect（顺手改）；BL 给 C：`external` 定义写准/盘点谁该设；#2476 合入后 T 对 goals-host-no-direct-reads 的 import 一半是否可删。三份方案不挡：清单来源改成目录可见的所有 Manifest、与 state-machines 共用投影工具；154 呈现做成平台对话组件；读不出的对话「收集可读轮」放 agent-host 通用口、新对话随第一轮落库。→ 待转 A。
- C W1-e 方案（c-line-w1e-plan-1202.md）裁定：principal 留插件视图只读+拒绝测试；分发入口缺 principal 抛 TypeError；Feed 占位参数本 PR 删；**LocalHost.invoke principal 必填、不缺省 system，五条本人路由本 PR 传 human**（我改的，待 P 确认）；partition-services 开工再定。#2477 最终头排上全量后开 W1-e。
- C 合审记忆方案（c-line-memory-scope-coreview.md）+ 方向审阅第二十五批意见已转 A 出第三版（重点：场景可见范围会让点名读成空）。
- S 第 9 项代码完成（s-line/home-blocks-item9，未推；PR 正文 s-line-item9-pr-body.md），等 #2473 合入。#2473 全量 run 46886500856。
- S 第 20 项方案（s-line-item20-service-transactions-plan.md）：方向认可（插件库写意图、平台幂等应用；overview 改只读投影整删服务）。已要求先答五点：意图行可信度/原调用者/S-88 守不守得住、撤权积压终态、哪几样可用只读投影代替、读自己刚写的、顺序与部分失败；甲/乙我定甲。答完转 P、C、方向审阅，再弹窗问用户（**待弹窗：第 20 项三问**——短暂不一致后补、撤权后不补、删提醒后闹钟可能空响一次）。
- #2477 读取方评审回（scratchpad/2477-review-readers.md）。我已核实的必须改：M1 settings-assistant.ts:191 EFFECT 映射仍是 read/write/irreversible → 徽标显示原始英文；M2 agent-studio-client-board.ts:19 `effect==='write'` → local_write/exec 全标成不可撤销；M3 connector-mcp-actions.ts:75、external-mcp-actions.ts:69 外部 MCP 工具一律 local_write，丢了旧的按 id（delete/remove…）不可撤回保护＝放宽。建议项：S1 gateway:65、S2 exec 当普通写（带 undo 免确认、对插件可达）、S3 内核是否真校验 effect（待核心评审）、S4 assistant_cards.body 旧值、S5 四个 remove 改 local_write 与 account.* 改昵称也 external_send、spec.md:446-450 旧文。
- **待弹窗（#2477 相关）**：外部 MCP 工具（第三方服务提供的工具）的效果怎么定——(a) 非只读一律按「对外发送」每次先问；(b) 按服务自己声明的只读/破坏性标注，没声明的按要先问；(c) 一律普通写（PR 现状，等于放宽）。等其余评审回齐一起问。
- zsh 坑：`"$R:apps/…"` 会把 `:a` 当修饰符，写 `"refs/review/2477:path"`。
- **main = c927f6c0eb**（#2474 合入）。#2464 在队列。#2473 全量 run 46886500856 进行中（34 片过）。
- **12-02 第四轮弹窗（#2477 相关）**：① 外部 MCP 工具「按服务自己的标注」（只读直接用；有破坏性或没标先问）；② 沙箱插件对外发送：「加上，但不用每次，而是一次性授权」；③ 丢弃刚新建没人改过的页面/事项：「不问，直接丢弃」。
- #2477 三份评审全回（scratchpad/2477-review-{core,classification,readers}.md）；汇总评审已发 issuecomment-7346509968（12 处必须改 + 分类要答 + 不进本 PR 的三项）。已通知 C（改头）、P（MCP 没标注取哪类、沙箱 external_send 一次授权方案 p-line-sandbox-external-send-plan.md）。T 合审测试未回。
- P 确认 W1-e：LocalHost.invoke principal 必填等；补四点已转 C（admitPluginCall 核 principal、human 只限受保护入口、plugin-page-actions 调别的插件=plugin{uuid}、partition-services=plugin{uuid}）。
- A 记忆方案第三版就绪（场景可见范围问题确认成立并给了做法）；待 P 看权限节。

## 12-02 晚（压缩后续记）
- 上游 molis-prologue #231 已审并合入：main = ece9bfce4892（记忆范围单 + 任务板盖章）。等 R 报新具名提交、tgz sha256、提交清单 → 报用户（已获准挪，报即可）→ 通知 A 提交 vendor。Work 接线不得把模型/插件给的值传进 madeIn（任务板 PR-2 评审核）。
- #2464 K1 合入 bceee58470；#2473 全量绿已入队；#2476 全量 run 46890750791。
- S 第 20 项方案 v3：已转 P/C/方向审阅；合审无阻塞后向用户弹两问（崩溃后附带内容晚几秒补上〔含删掉的闹钟可能空响一次〕；撤权期间积下的提醒不补发）。overview 统一由 S 在 X 前先做（第 9 项 PR 之后）。
- 我的裁定（非用户原话，可改，待告知用户）：外部 MCP 没标注取 destructive；P3 接线前插件直接调够不到，P3 接线后应为「问本人、可长期允许、可撤」，记 113 出口清单。沙箱外发不放宽 SI，合同加 external_send 归 C（W1-e 后小 PR）。
- 文档分支 docs/113-coordinator-rulings-1202 本地 80fe59367d：四条 BL，未推送未开 PR。
- 具名提交 ece9bfce4892（上游 Quality 绿）已报用户并通知 A 提交 vendor。
- 第 20 项合审：P 有 B1 阻塞（按数据重核的函数，并进第 2 步 PR、排 W1-e 后）；方向审阅四处采纳（通用原语、通知走受理账、每服务零双路、窄化 joinPluginTransaction）。等 S 第四版 → 弹两问。
- 第 20 项两问用户已答（第五轮弹窗）：崩溃后晚几秒补上=可以；撤权期间积压=不补发。已记 memory。第四版方案定稿，等 P 核 §3、C 核合同。
- #2476 全量首跑红在 inbox-evaluate-reads.e2e BFP-01（:135，10 样本都只有 1 次 attention 读），重跑中；T 线在 main 上分诊（疑与 K1 前后时序有关）。
- #2475 头 7d6dc83170 两项检查红（contracts 门禁要记 TS 错误减少、feed.test.ts），退回 B。M2 界面确认用例交 T 在 #2475 合入后补。
- #2478（N，测试+文档）认可，裁定不另排全量，常规检查绿后入队。
- 第六轮弹窗：读限制缺空间维 → 用户选 C（上游补 scopes 维）。R 开上游 PR（约 2h）→ 我审合 → 新具名提交报用户 → A 重打 vendor。ece9bfce48 不是最终。
- #2476 合入 7f596d950c；#2478 在队列；#2480 全量 run 46896891980；#2450 头 595cdce559 认可，待全量（#2480 后）。K2-a #2467 退五处必改。T 本地 t-line/113-goals-names-only 待随下个 PR。
- 上游 #232 合入 b7e3275b9f。第七轮弹窗：MCP 工具标注透传 → 用户选随换包带上；R 开上游 PR（~1.5h，顺带修重新发现漏传 trustReadOnlyHint）。最终具名提交待定。接线：external-mcp-actions.ts 读 tool.annotations（默认并进换包 PR）。
- #2477 最终头 5849809512 认可冻结，待全量（#2450 之后）。#2480 在队列。#2450 全量 run 46901339305（CI 排队）。
- 上游 #233（MCP 标注透传 + 重新发现补 trustReadOnlyHint）合入 e3fcbf504f。最终包暂不打：等 session-send 可达范围定（A 线接任务板发现闲着的对话收不到信；R 评估：不取「同项目互改对方板」；候选=不支持无关对话互发 / 上游 sessionsReach 判断口 ~2.5h）。等 A 给真实使用场景 → 决定是否弹窗。
- #2480 合入 4c399d9014。#2450 全量在跑（33/62 时无红）。

## 12-02 06:50 续
- 上游 #233 已合，上游 main = e3fcbf504f（最终包未打，等 session-send 一事）。
- K2-a #2467 头 5a830ffc66 复核：五处必改认可；新增一处必改（Linux 子目录按逻辑路径重开，钉到草稿外；issuecomment-7349229918）。已退 K。K2-dir #2468 ab9f6d906f 等 K2-a 新头后看。
- C 线第 20 项合同合审不挡路（c-line-item20-coreview.md），五条口径已转 S 并认可（非用户原话，可改）。
- 全量槽顺序：#2450（run 46901339305）→ #2477（头 5849809512）→ K2-a。

## 12-02 07:00 续
- #2450 全量绿（run 46901339305），已入队；#2477 全量 run 46908148535 起（头 5849809512），waiter b1urdq52t。
- R 核过上游 main e3fcbf504f（树 03d6f8f5 = PR 头 5597a100a，Quality 46906714938 绿）。最终包未打。
- S 第 20 项重排（统筹定，非用户原话）：0a = coding 搬自己的分区库（S 做）；feed/schedule 的 overview 随第 2/3 步；第 3 步整删 services.overview 等。0b = 合同身份设计稿 §11.5 ②～⑤：S 出 ②（第 11 项）→ ②A；③ A（换包 PR 之后）；④ B（#2475 合入后；先于 S 改五插件库声明）；⑤ A。第 2 步（feed）依赖 ④ 的 feed 部分。
- 待派：A 接 ③（换包后）；B 接 ④（#2475 后）——到时发消息。

## 12-02 07:10 续
- 更正：coding 搬库归 B（113.md 第 63/114 行），不是 S。第 20 项不再有 0a；overview 随 B 各插件迁库 PR 切换，最后一个主库使用者搬走时整删 services.overview 清单。S 转第 11 项（§11.5 ②），写交接笔记 s-line-coding-db-move-handoff.md。
- A 线 PR-2：定 (b)——Host 唯一 createPermissionService 实例由 P 切成 P3 第一小刀（W1-e 后或更早），换包 PR 排其后；不许占位合入。已问 P 是否依赖 W1-e。
- session-send：已向 A 重述要三样事实（a-line-session-send-facts.md）。
- 待派 B（#2475 合入后）：④（五插件+feed 摘录自存固定版本）、迁库（risk→inbox→coding，夹具改法定一次）；顺序要与 B 排。

## 12-02 07:25 续
- #2477 全量红（run 46908148535 分片 51）：goal-progress-plugin-identity「not offered to plugins stays out of its reach」Missing expected rejection，重试同红。退 C 按产品回归查；W1-e 开 PR 先等。修后请 P 复核受众门再重起全量。
- P 装配一刀（Host 唯一权限服务实例）已让开：不依赖 W1-e；查不到启用状态一律拒；实例不对插件开放。
- S 第 11 项（Home CAS）方案一版裁定（非用户原话）：①按摘要存按 UUID 取认可（与设计稿 §11.3-6 字面不同，要告诉用户）；②收/不收清单认可；③不认可另记可变分区列，先核 locate 能否答；④两种保护认可，但 sealed 不得比今天弱（默认改带钥摘要、两键空间不去重），变弱须问用户。另补 put/collect 竞争、asset 层随 PR-3 落。
- 全量槽现空：K2-a 等 Linux 修、P 装配刀未开 PR。

## 12-02 07:45 续
- #2450 已合入 cae8dcb8d0；#1743 两处已改。
- K2-a #2467 头 bc76efa70b 代码评审通过（issuecomment-7349810832），等常规检查绿后起全量（waiter b38ky4xl4）。
- #2479（S 第 9 项，头 934c6f17bf）：派了只读评审子代理（Sonnet high）；T 合审测试；方向审阅看。
- 文档 PR #2481（四条 BL，分支 docs/113-coordinator-rulings-1202）已开，绿了直接入队。
- B：问了 deadd02046 是否评审头；预告 ④ 与迁库（coding 先）。N：要剩余清单并开下一片。

## 12-02 08:00 续
- #2477 红定位（T，统筹核过）：夹具 fixture.items.delete 标成 local_write（原靠 id 推断不可撤回），非产品回归；C 改 destructive 后推新头，我看增量后重起全量，优先于 K2-a。
- 【待问用户·CI 改动】把 tests/goal-progress-plugin-identity.test.ts 与 tests/action-plugin-audience.test.ts 加进 tests/ci-product-subset.txt（C-08 拒绝本身，只有全量在跑）。T 在列同类清单，攒一次弹窗问。
- 在途只读评审：#2479 实现、#2475 增量（68cdc2add4..deadd02046）、S 第 11 项方案二版（存储、安全各一）。
- B 迁库拆法认可：coding ①只改建库方式+公用夹具 ②真搬库；risk 在 coding ① 之后。

## 12-02 08:25 续
- #2479 汇总评审已发（issuecomment-7350008219）：四处必改（writer.ts:251 hasEvidence 握旧连接；无 Host 删项目清两块的用例；带项目列表必须登记 forgetProject 的守卫用例+id 唯一；observation 步骤次序）。退 S。
- 方向审阅第二十七批：四份都不挡；采纳「无读取方先合」三条口径（读取方在本批且已点名、实例真装配且有拒绝用例、拆开有实在好处）。
- N 线：N-g2（端口放开+有界解压）已开，分支 n/113-public-https-gzip-ports；plugin-sandbox https-proxy 死代码不随 N-g2 删（S-10/S-15 引其测试），先出对照笔记；knowledge 截断待出处；N-e/N-f/D-19/N-h/SLIM-09 等 W1-e 后排窗口。
- 记给 P：permission_grants 删项目时无人清（scope_key 带项目时是否处理）。

## 12-02 08:50 续
- 用户弹窗（第八轮）：A 组 13 个安全拒绝用例加进 ci-product-subset.txt。已转 T 开小 PR；B 组两个待判断。记忆已追加。
- K2-a #2467 头 bc76efa70b 全量已起（08:45 左右加标签）。文档 PR #2481 已入队。
- #2475 增量复核已发（issuecomment-7350196368）：还剩 recheckSource 对已忽略条目不查来源授权一处必改。退 B。
- 第 11 项方案二版：存储、安全两份评审未过；裁定已发 S（授权不放宽：持有只主人可读、sealed 保留 evidence:read、资产读口只在 PR-3；cas_holds 主键带分区与安装；put 拆暂存/发布；启动恢复先隔离；删项目 locate 失败改为抛错重试；PR-5 置物架拿下单独设计；PR-4 先定顺序与引用格式；PR-3 并入 ②A 的同步一小块）。
- 两个评审子代理把报告存盘时被 Sonnet 5.5 安全检查中断（reasoning_extraction），两份笔记文件不完整；按提示未代写，已告知 S 以裁定消息为准。须转告用户。

## 12-02 16:30 UTC 续（用量上限重置后）
- 各线已叫醒。K2-a #2467 全量绿、已入队（头 bc76efa70b）。#2479 全量 run 46923624372 进行中（头 e01b9256c9）。#2477 新头 2ce6189e56（夹具 + 合 main，仅重生成快照），等常规检查与全量槽（排 #2479 之后，优先）。
- 评审：#2475 c88f9195ad 通过（等全量）；#2483 认可但 Gates/Source 红（action-plugin-audience 已有阻塞作业跑，T 去掉一行）；#2484 一处必改（提交后撤权通知逐个送达），等 S 合审 sqlite-baseline；#2485 认可（等 P 审 S-10、T 审测试）。
- 上游 #234（sessionsReach）已合：main = c6a51f748dd3f0471829779ab68aee242546ba71。R 出最终包；提交号要报给用户（报即可）。
- kernel 审计（用户转来）：真问题派 C 线「kernel 补修」PR（叠 #2477）：C-09 尾检缓存、additionalProperties:false 不剥离、anyOf 互斥评估、invoke 先判取消、授权拒绝前剥离输入、consumeScene、roleDependency。UUID 窗口加三处键缺口。query 尾检不对称交 P 接线。version-precondition：弹窗第十轮用户答「按原计划去掉」（D-29 整删），交 C。
- 113 出口清单加：Home 级插件被移出某分区（partition_plugins）权限宿主看不到；permission_grants 删项目不清（P 已出裁定笔记，待读）。
- 待读：A 线 c4a 合同提案（请 P 审）；S 线第 11 项第三版；P 线 permission_grants 裁定笔记；T 线 B 组结论。
- #2482 是别人（zhuanghaozhe）的 PR，不归 113，不动。

## 12-02 16:25 UTC
- 裁定（非用户原话，要告诉用户）：A 线 PR-2 排队缺口选 B（保持「项目板只放有未完成格的对话」，排队挂 App 外部检查，事件触发重核）；c4a 形状认可（session/new_session 二选一，对插件同样开放），待 P 合审；N：secret_in_response 不搬、资料卡片静默截断入批（N-e 窗口）、Gmail fetch 时限随 N-e；P：permission_grants 永久删项目时经 forgetPartition 清，排接线刀；T B 组两个不加，交去签名（113-5 ①）时处理。
- 待核：A 的 sessionsReach 判据多了「同插件、同安装」（用户批的是同项目、同人、非子任务）——已问 A 是否原钩子就有。
- 第 11 项第三版：只读复核子代理在跑（结果回来答复 S；PR-4 两条与 §2.9 初步同意）。
- #2479 不需合 main（未动快照）。CI 排队慢（runner 被占）。

## 12-02 16:50 UTC storage 审计后续（统筹定，非用户原话）
- #2488（S，三处小修 + 原子写随机后缀）认可，待全量。
- Home 块连接收窄成 HomeBlockConnection（S，#2479 与 #2484 合入后单开 PR，排波 3 第一个库并入前）。
- OVERVIEW_ROW_LIMIT=500（平台对插件总览行数硬上限）：113 内删，C 线主、S 配合（游标分页），排 W1-f 之后；尚未派给 C。
- replica 100 MB、"personal-space" 字面量：S 线小 PR，113 内。MAX_CANDIDATES：113 后随搜索分页。
- Home 级插件库无 databases.home 时没有 owner boundary：等 S 回答谁能走到这条路，再定现在补还是随第 20 项删。
- 全量顺序：#2475 → #2477 → #2479(517ede3930) → #2484 → #2485 → #2488 → #2486 → #2487 → #2468。GitHub Actions 16:26 起故障。

## 12-02 16:55 UTC plugin-sdk 审计分派（统筹定，非用户原话）
- B 线：action-cards.ts 卡片停在 running（读时推导 unknown 收进 SDK）、键路径拒绝、删 RELATIVE_DAYS（A-36）。A、C 合审。若新增「收起 unknown 卡」出口要告诉用户。
- N 线：execution-lifetime 夹紧 + unref?.()、routes 数组 body、renderAttrs 属性名。C 合审。
- C 线（W1-f 后）：OVERVIEW_ROW_LIMIT 主办；plugin-sdk 清扫核对项（settings.ts→sandbox-schema 依赖、manifest.ts 各限、PLUGIN_ROUTE_STREAM_LIMITS、refuseSharedTextPrefix、material-upload 25MB/.xlsx/.pptx）。
- S 线：sync-document-state.ts 的 100000000 与 exact() 并进遗留表。
- 113 后 BL（未登记）：redactSecrets 被当「参数含敏感内容」探测器用，page_token 等误判 → 改按 Schema 声明判敏感。
- #2475 全量 run 46928647366 于 16:47 起（Actions 故障期间事件延迟）。

## 12-02 17:05 UTC 宿主审计 LH4A / LH4B 核查与分派（统筹定，非用户原话）
- 子代理只读核查两份，约七成不成立或有意设计。
- S：deleteProject 包 withPassiveProjectChange（真问题，小 PR）+ stopProjectPlugins try/finally；第 20 项方案要回答 pinnedJournal 跨库原子提交、合一后 dispose 逐项隔离、stops 计数/串行启动（B-10）。删 HomePluginHost 时 web-request.ts 7 处 localHost.homePlugins（L120/241/248/249/254/279/285）一并清——**尚未告诉 S**。
- P：四处「任何卸载都清授权」并进接线刀对照表（plugin-executor 151/159、installed-plugin-host 280/353、installed-plugin-lifecycle 403；BL-356 理由要答）；admitPluginCall 同域放行；请核 partitionPluginMembers「无目录即全启用」在关停窗口能否走到。接线刀还要收：6 条 /api/internal/* 合一、authorization-management.ts 6 套来源、mcp-action-grants 默认拒绝墙、mcp-authority 强制 context_resolve（BLIND-14）——**后四项尚未告诉 P**。
- T：space-web-server.ts 三处令牌直比改 controlTokenMatches + readLocalWebBody 非对象 body 4xx（小 PR，P 合审）。
- C（UUID 窗口清单，**尚未告诉 C**）：local-web-actions.ts:211 按 capability@version 匹配、多个同名时歧义即拒；同名插件共存后页面调用须带 provider/UUID；L122 的 consumes 二次白名单随 113-5 删。
- 113-6 BLIND-10（P0，未派线）：精确点位 space-web-server.ts sweep(约 258/558)→retire(entry)；触发条件是服务端拒绝 refresh token（EXPIRED→accept(null)→epoch++），断网不会触发。要求：令牌过期只暂停同步、不 retire 个人空间 Host。
- 删对象工作终端时保留 pty-page-access.ts，只删 withTerminalPageOwner（未派线）。
- 113 后性能 BL（未登记）：pty-socket broadcast 无合帧/背压、每帧 assertPanel；web-assets servePtyClient 每次 readFileSync+SHA-256（D-67/68 已排）。
- **可问用户（不急）**：页面会话 8 小时绝对过期（到点断开页面的终端连接与事件流，终端进程不杀、刷新重连）。是安全不变量 S-web-sessions 的有意设计；改成活跃续期属放宽安全边界，要用户定。
- #2475 全量红：tests/risk-page.e2e.test.ts 三宽度（run 46928647366 分片 4），已交 B 线定位。#2477 全量已打标签（c7d1c5005b）。#2483 队列检查因 Actions 故障未生成，17:03 出队重入。

## 17:25 UTC 追加
- #2490（B，489b14c4ab）评审认可；#2491（S，1da03d08a8）评审认可，S 将并入 sync-document-state.ts:34，推后复看增量。#2487 826aa23497 P 复看通过。
- 全量顺序：#2477 → #2479 → #2484 → #2485 → #2488 → #2491 → #2489 → #2486（#2477 合入后）→ #2487 → #2490 → #2468。Actions 17:07 仍 major_outage。
- P：partitionPluginMembers 无目录=零成员，单开小 PR 排接线刀前（优先目录夹具，不先加 test-only 选项）；卸载不清授权照总规范 D-01/D-04/SLIM-03。
- S：deleteProject 小 PR 排 #2491 后；新立一条「同步配额由一处派生」（约 11 处 100000000 + rows() 100000），S 牵头 C 合审，W1-f 后。
- 4C 审计（LH4C）核实子代理在跑；待分派。
- 待告知用户：unknown 卡新增「忽略」出口（#2490）；8 小时页面会话的问题仍未答。

## 17:35 UTC LH4C 核实结果与分派
- 真问题已派：B 小 PR（assistant-service.ts:303 uncertain 误判未受理、dispatch:282 孤儿 Session、attachments:82 漏 forget + :116 截断标记；A 合审，B 先交方案）；A（memory-host.ts:157-166 追赶键与下一晚键同 UTC 日期 → 每日整理断链；:187 报错不重排）。
- 规范已有、照计划（113-6）：无 Key 本地模型、check_connection 默认 false、runtimeProbeModel 探针（BLIND-16/18）、非 Anthropic thinking（A-59/BM-526）、holdCommandWorkspace inode 指纹与 output/input 角色（113-3，spec:63-70、114）、signed-role-installations 整删（BLIND-24，113-5）。
- 审计要求但**不照做**：放开局域网 HTTP 模型——spec.md:760（用户 12-01 弹窗）定「本批不放开」；113.md:37 的 BM-1084 文字与之矛盾，下次文档 PR 改 113.md（Azure ?api-version= 照做）。
- 未送达清单（113-6/113-5 承接线）：agent-definitions.ts:115 方法正文 >20,000 字拒整个插件登记（业务硬顶，规范没写）；prompt_cache:"required" 保存拦截规范只一句泛指；system-agent-service.ts:34-38 无 catalog 回退路径每次开关 models.db（低，113 后）。
- 不是问题：三次 roundAuthority、stopAndWait 定时器、followups remove、MAX_FOLLOW_UPS=5（产品规定）、assistant-present:138、upkeepSession 单飞、三张全局 Map（实为 1 个 WeakMap）。
- LH4D 核实子代理在跑。

## 17:45 UTC LH4D 核实结果与分派
- 真问题已派 N：PR 甲 侧栏浏览器止血（browser-host 握手失败不杀 Chrome；surface-input 缺标点/Insert、+ 被 split 吃掉、wait 不响应取消；并 BM-1145/1146）；PR 乙 BM-1166 删 task-outcome 改判。P 合审。
- 清单已送 S（HomePluginHost 使用点、material-attachments 开库次数）、P（六网关、authorization-management、mayUseInstallationSlot、pinnedToAnother、oauth 队列取消、A-54 口径）。先前「未送达」里给 S、P 的几条至此已送。仍未送：C（UUID 窗口：local-web-actions.ts:211 按 capability@version、consumes 第二白名单 L122）；113-6 承接线未定（BLIND-10、work-terminal 删除、agent-definitions 20,000 字、后端附件 25MB/5MB、prompt_cache required）。
- 不照做/不是问题：plugin-builder/build-checks.ts 等已被 #2464 整删（审计读旧检出）；定时器泄漏不成立；connector-web-search 冷建 :memory: 本仓没有；docx 截断有标记；桌面操控分档/词表/10 秒过期属保守安全判定不动；沙箱 vcs 禁令（S-git-plugin-command-scope）不动；局域网 HTTP MCP 不放开（用户 12-01）。
- **攒给用户的弹窗**：① 8 小时页面会话（未答）；② OAuth：刷新在途时调用方被撤权 → 新令牌不写回、连接要重新授权（S-95 用户 10-28 定「什么都不写」）；是否改成「写回原连接、不交给被撤权的调用方」。

## 17:35 UTC agent-host 审计（AH）核实与分派
- 换包必做项已送 A：无期限待批（expiresAtMs 字段不存在 → Work 四处 NaN/RangeError/类型错；改 null）、prologue-node.ts:152 两个已删选项 + 5 测试、shapeFingerprint、ROUND_DEFAULT_TURNS（统筹定：沿用上游默认 20，D-50，非用户原话）、saved-history 100MB。
- 换包后 B 开 agent-host 止血小 PR（A 合审）：notify() 监听器隔离、AgentReviewQueue #rows/#consumed 回收、run 终态 Map 清理、lsp-client close 定时器。**尚未派 B**（等换包合入）。
- 规范已有（P 波 3）：delegations 8 文件并入统一权限、ReviewPermissionRules、watchChild 清零父权（S:266）、agentExecutionRules 全 ask、run-start:375 MCP 强绑 workspace-write。
- 未送 C（UUID/去版本窗口）：FIND_LIMIT=8（S12；截断后未登记的能力按 id 调会被 notOffered 拒，且没明说还有更多）、prologue-action-gateway.ts:140 整数 version、characterVersion 冻结；加上先前 local-web-actions.ts:211、consumes 第二白名单 L122。
- 不是问题：Windows 必崩（Work 不承诺 Windows）、action-gateway/taskboard 定时器（已清）、dns.google（只在代理+假地址时走 DoH，用户知情）。
- 本轮全量：#2477 红（issue-naming.test.ts:224 旧词 write），C 扫旧词重推；#2479 17:20 打标签；#2483 17:23 第三次入队。#2492（T，11a570cb48）、#2491（S，13c844e7b8）评审认可待排。

## 17:55 UTC
- 用户弹窗第十一轮：连接凭据撤权不写回=保持现状；浏览器字符键=一起放开；页面登录=自动续期（T 做，方案已同意：web-sessions.ts 内存 expires 顺延、会话 Cookie、页面后台读取也算在用）。已写入 memory。
- #2495（N）阻塞：body 闭合 shadow 绕过密码框；三条必改（敏感判定前置、role=textbox 等沿用拒绝、key-chord 原型键）。等新头复看增量。#2496（N，1355ab56d4）、#2494（S，3418b4fe2a）、#2493（A，c1a3b29e3d）、#2492（T，11a570cb48）、#2491（S，13c844e7b8）认可待排。
- #2475（B，77f2cb0a88）：risk.links.find 受众收窄到 user；等 #2477 合入后同步再起全量。
- 待转 P（波 3）：scope_default 落地后重看「插件页面调 search 只见声明消费的来源」，不在了就删 risk.links.find。
- 全量队列：#2479（17:37 重打标签，未起）→ #2484 → #2485 → #2488 → #2491 → #2489 → #2492 → #2494 → #2493 → #2496 → #2487 → #2490；#2477 新头插最前；之后 #2486、#2468、#2475、#2495。
- 换包（A）：APR-11/13 超时在查；必做项 4（ROUND_DEFAULT_TURNS）、5（saved-history 100MB）待 A 回状态。换包后 B 开 agent-host 止血 PR（未派）。

## 01:30 UTC（12-03）第十二轮弹窗已答
- D5-01：并成一套（方案 A）。已告 N（第 3 刀条件）、A（换包最小改动）、C（合同合审）。文档 https://claude.ai/artifact/U324xe3cs6RDbMvxD5Bvuv
- #2497 Mac 拆两片：获批。但 macOS 2/2 红（signed-surface-slots e2e、package-install-sheet e2e），T 在查。
- GitHub 已恢复；main=66a8234cbd（#2482 合入）。#2483 01:22 重新入队。#2477 新头 1baa438448 全量已起。
- #2479 与 main 冲突，等 S 同步。#2486/2487/2491/2492/2493/2494/2496 故障期没起 CI，已让各线合 main 重跑。#2495 SI 行引号红，N 修。
- 全量顺序：#2477 → #2484 → #2485 → #2488 → #2489 → 其余等新头。

## 01:50 UTC（12-03）裁定（非用户原话，要告诉用户）
- #2498 B LH4C：1、3 认可；2 = 建好会话先记再复核，但只在归属/执行者没变时记。A 合审 agent-host、C 审合同字段。
- A 换包：① 不列出不修补 ② 选 B（类别现读 SDK，不另存）③ 先查撤权是否同步可见 ④ 先验证「回环假模型服务 + allowedPrivateHosts 测试专用入口」，不通再弹窗问改上游。
- #2497：选 ①，10 秒硬时限交 K 线改成晚到仍可就绪（决定 70）；#2497 等它。
- #2501 P：local-plugin-development.ts 可为第二个文件；CI 红先修。
- #2499 T 自动续期：评审子代理在审，P 合审。

## 02:50 UTC（12-03）状态
- main=e65e63a0f1（#2483 合入）。#2477 在队列。全量在跑 #2484（waiter bxbqbuktf）。
- 全量顺序：#2484 → #2485 → #2488 → #2489 → #2479(69cb3abc4c) → #2491(4b8f4b65b1) → #2492(153a2c4031) → #2494(a2d81002ab) → #2495(9e571d9247) → #2496(9a6a9712ec) → #2498(fbe63aea5a) → #2493(7649df4f6c)；#2499/#2500/#2501 等改完与评审。
- #2477 合入后通知：K（#2468 同步）、C（#2486 rebase、W1-e）、B（#2475 同步）。#2485 合入后 N 改 #2487 base。
- 注意：我上下文里的 AGENTS.md 是旧主检出的；origin/main 已改「验收证据不分档」。

## 模块 6 审计（projects/acceptance/context-ledger）结论，待分发
- A 线 113-6 清单加：acceptance 去三档时 replica.ts:96-100 一并删；passes()/verified 去档后靠什么判定——要方案、再问用户；touches 缺省=全部；state.ts:86 compareCodeUnits；rename() expectedDisplayName（连调用链）；guidance no_changes 改幂等。
- P 线 P3f：workspace-repository.ts:79 硬编码中文、listWorkspaceMemberships 全扫随重写解决。
- S 线：context-ledger rebuild() 白跑的 list() 换成纯校验（几行）；其余等并入 placement；D1-01 影响项加 context_edges.scope_kind。
- 不改：停用说明不可编辑、refs() 损坏停读。不属实：SUP-01 4k/32k（#2435 已删）。
- 待问用户（与模块 7 合并问）：同步接收层 exact() 键数（projects portable-project.ts:15,28-33；acceptance replica.ts:113,151）改成「必填照核、未知忽略」，连同 format!==1、plugins>1000、严格预排序。

## 03:10 UTC（12-03）模块 8、9 审计
- 结论：side-session-notes 下 `audit-module-8-shelf-verdicts-1203.md`、`audit-module-9-sync-verdicts-1203.md`。
- 点名：modules/shelf 归 B 线（PR-1 任务止血现在开；PR-2 删对话终端等 #2477 合入、先发方案）；sync-replication + server/src/sync 归 S 线，命名空间两键化随 C 线 UUID 窗口同 PR。
- 文档 PR 待补：BLIND-11 行加 maintenance.rs 三处、客户端 quota.ts:5、lib.rs→mod.rs；BLIND-12/25 行按 main 现状改写；113.md:172 写明置物架归 B 线。
- 可能要问用户：B 线 PR-2 若要删「外部 AI 工具」设置页（settings-runtimes）；endpoint 8788 放宽（现定不做）。

## 03:30 UTC（12-03）模块 10 审计 + 队列
- 结论：side-session-notes 下 `audit-module-10-horizontal-verdicts-1203.md`。
- 点名：BLIND-10（账号过期不锁本机）归 T 线，#2499 后出方案，用户可见变化要弹窗；终端环境净化并进 N 线 D5-01 第 2 刀；调度合一与 person-settings 归 S 线第二组；permissions 包 P 线照计划。
- #2477 已合入（532ef70eba），已通知 K/C/B。#2484 全量绿已入队。#2485 全量在跑（waiter b84sftd17）。
- #2502（A，删 portableStrings，头 fe73d3fd39）已认可，排全量队尾（#2493 之后）。
- 全量队列：#2485 → #2488 → #2489 → #2479 → #2491 → #2492 → #2494 → #2495 → #2496 → #2498 → #2493 → #2502。

## 02:55 UTC（12-03）
- #2479 新头 3aa7cca89c（S 修了全量才跑的 personal-plugins-review-fixes 期望表）；全量队列里按新头起。
- #2484 在合并队列 AWAITING_CHECKS；#2485 全量 run 47022455134 runner 排队中。

- 03:10 文档 PR #2503（分支 docs/113-coordinator-rulings-1203，头 7687468332）已开：BLIND-11/12/14/25 行、113.md:37 BM-1084、:172 置物架归 B。绿了直接入队。模块 9 笔记里「continuity 已不存在」已更正（代码在 modules/local-collab/src/continuity）。

## 03:40 UTC（12-03）用户要求查漏 → 结果（总账：笔记夹 coordinator-sweep-1203.md）
- **压缩后先读这一节**。用户把上下文窗口调大后要求「检查 113 批有没有遗漏和被忽略的细节和事项」。
- 最大漏项：X 线（12-02 11:57 的卡片没人点，后被压缩丢掉）、U 线都没有会话。已在用户回合里补开，都先只读出方案：
  - X 线 `local_4d9b0de6-bf78-40bb-8544-4e6c1da99f11`（x-line-113）；交接 x-line-brief.md + x-line-brief-addendum-1203.md；方案写 x-line-plan-1203.md；机器槽第二条。
  - U 线 `local_8ee5f6fa-ae91-45a7-af91-3440ebf81d6d`（u-line-113）；远端分支 claude/113-u-rehearsal、claude/batch-113-u-design-08a568；方案写 u-line-plan-1203.md；机器槽第三条。
- G 线仍等 W1-e 合入后开（g-line-brief.md）；Z 线波 5；H 线不开会话，16 条 B-xx 由各线剩余清单标注、统筹汇表。
- 已向 C、P、B、A、T、K、N、S 各要一张剩余清单（`<线>-line-remaining-1203.md`），并补送：C 的 UUID 窗口四处、P 的 kernel action-service 两处与 risk.links.find、B 的 #2490（掉出全量队列，草稿+冲突）、A 的后端附件上限归属、N 的两条必并项（AnySearch、node-model-dns）、S 的 owner boundary 悬问。**收到清单后**：汇 H 线表、排波 3、定 B 线要不要第二个会话。
- 文档 PR #2503 追加提交 82b63231a7：总规范 §5.9 第 40～57 条（12-02～03 弹窗决定）、113.md「2026-12-03 查漏后的调整」。检查绿后入队。
- #2485 全量红 35/60：assistant-page-cards.e2e BL-033（焦点落 body），两次都红，疑无关；已 rerun --failed（waiter benmy67yu），T 分诊。
- 全量队列（更正，补上 #2490）：#2485 重跑 → #2488 → #2489 → #2479(3aa7cca89c) → #2491 → #2492 → #2494 → #2495 → #2496 → #2498 → #2493 → #2502；等新头：#2490、#2475、#2468、#2486、#2499、#2500、#2501、#2487、#2497、置物架合并 PR。
- 待弹窗：完整测试排队方式（并组跑 / 维持）。待告知：S 第 11 项「按摘要存、按 UUID 取」与设计稿字面不同。

## 05:30 UTC（12-03）查漏收尾 → 现状（压缩后先读这一节）

**会话**：新增 B2 `local_33e3d30c-0c46-49a5-b811-01622847867b`（十二个插件 G5→G4，方案已认可、开工）。X `local_4d9b0de6…`（X-T、X-1a 开工；X-2a 先交隔离设计）。U `local_8ee5f6fa…`（第一批开工）。

**用户 12-03 两轮弹窗七项答复**：见 memory `batch-113-popup-decisions-1203.md`。还没写进总规范 §5.9（接第 57 条后，下一个文档 PR 做）。

**完整测试**：
- #2485 已入队（run 47022455134 绿）。合入后 N 把 #2487 改 base。
- 第 1 组 #2504 红且已关：#2488 自己让 `storage-atomic-write-durable.test.ts` 失效，退回 S。
- 1b 组 #2505（#2489 #2491 #2492 #2494）run 47027431232；第 2 组 #2506（#2495 #2496 #2498 #2493 #2502）run 47027454401；等待器 bvlzpv583（可能 10 分钟超时，超时就重起）。推 `integration/*` 分支本身就触发完整测试，不用再打标签（否则重复一轮）。绿了：各 PR 评论挂 run、核对头没变、逐个入队、关集成 PR 删分支。
- #2479（f03d51eb75，评审认可到 517ede3930）已重打标签单独测。
- 等新头：#2501、#2500（都与 main 冲突）、#2510（Gates/Source 红）、#2486（Gates/Source、Verify 红）、#2468（改删除草稿放开）、#2490、#2475、#2488。
- 在审（只读子代理，报告在本会话 scratchpad `review-2509.md`、`review-2508.md`、`review-2507-2512.md`）：过了进第 3 组合测（#2509 #2508 #2507 #2512 + #2488 新头）。#2510 界面我自己审（截图在笔记夹 `u-c-shots`）。#2511（BLIND-10，草稿）等 T 按两类失效改完。

**审计**：模块 11、12 结论已写笔记夹并分发；模块 13（sessions / evaluation）只读子代理在核，报告 `audit-module-13-facts.md`，回来后写 `audit-module-13-…-verdicts-1203.md` 并分发（sessions 归 P，evaluation 归 A；`transcriptCache` 脱敏串用是安全项，属实就优先）。

**方向审阅 12-03**（`direction-review-1203-x-u-t.md`）已采纳并转 X、U、T：X-1a 不换成宿主名单；X-2a 默认单进程不带本机权限、经宿主 RPC；`PLUGIN_OFFERS` 归 X；`home-page-authority.ts` 归 P。

**热路径总表**：`h-ledger-hot-paths-1203.md`；B-03③、B-06、B-12②、B-14 四条待派。

**还欠**：C 的 `c-line-remaining-1203.md` 已到未读；P 清单「⑬ 无主」待回；X 的「删终端后进 Goal 工作视图入口没了」待它写场景后问用户；总规范 §5.9 补 58 起 + 113.md 记 automation 两份 json 进 home.db、B2 线、热路径表（文档 PR）；#1743 行更新（X/U/B2 开、合入）；清理工作树 `113-coordinator-rulings`（#2503 已合）、`113-fs-batch`（两组测完后）。


## 07:00 UTC（12-03）现状（压缩后先读这里）
- 用户弹窗第 8 条：Goal 页不留终端入口（已告 X）。
- 模块 13 审计结论已写笔记夹 audit-module-13-sessions-evaluation-verdicts-1203.md，已发 P / A / C。
- 模块 15 审计（mcp/cli/server/sync-worker）只读核实子代理在跑，产出 scratchpad audit-module-15-facts.md；回来后写 verdict 并分发。
- #2513（W1-e）只读评审子代理在跑（review-2513.md），P 线合审也在做。
- 评审已回：#2507 #2512 无必改（在第 3 组）；#2508 必改 M1（slow-surface inert）+ 补页面资源证据，已发 K；#2509 必改已发 N。
- 全量在排队：1b=47027431232（#2489 #2491 #2492 #2494）、2=47027454401（#2495 #2496 #2498 #2493 #2502）、3=47032988029（#2488 #2499 #2507 #2512，分支 integration/113-fs-batch-3 无 PR）、#2479=47032789900、#2513=47032995419、#2475 刚打标签。
- 绿后：各 PR 评论贴 run 链接→核头未变→入队；关 #2505 #2506、删 integration 分支。
- 等新头：#2500 #2501(冲突) #2487(冲突) #2486(检查红) #2508 #2509 #2510 #2468 #2511；#2490 等下一组（与 #2508 #2509）。
- 文档 PR 待写：§5.9 第 58 条起（12-03 八条弹窗 + 原则裁定）、113.md（B2、H 总表、evaluation 表进 observation.db 与懒挂载措辞对齐、automation 两份 JSON 进 home.db、sessions README 旧句标取代归 P）。

## 08:10 UTC（12-03）补
- 模块 15 结论已写笔记夹 audit-module-15-mcp-cli-server-verdicts-1203.md，已发 P / X；Z 线开工卡要带 apps/server 连带清理点与 CLI --json 报错。
- #2513：P 合审 + 只读评审共五处必改，已发 C；我定插件页面调本插件动作 principal=plugin{uuid}（非用户原话）；全量 47032995419 已停（用不上）。
- A：writer-authority 选 A（父亲带写工具、主工作区目录层只读；非用户原话，要告诉用户）。
- #2510 界面评审通过；第 4 组 = integration/113-fs-batch-4（44f8ecc423：#2490 4f3d18e39b、#2510 1800a6da80）。
- 评审在跑：#2514（置物架，review-2514.md）、#2500（MCP 连接池，review-2500.md）。#2501 等新头后要评审。
- 文档 PR #2515（§5.9 第 58～65 条）等检查绿后入队。
- ⑬「多账号终身单选锁」让 N 核 connection_pinned。
- ⑬「多账号终身单选锁」：N 核实 Work 侧没有，销项（出口对账时写「Work 侧无此代码」）。T-134 的钉保留（C-02），主体随 UUID 窗口改 plugin_uuid。
- 模块 16（桌面）审计核实子代理在跑 → audit-module-16-facts.md；大多已在 U 线 U-A/U-D/U-P。

## 09:00 UTC（12-03）现状
- 已入队（1b、2 两组全绿）：#2489 #2491 #2492 #2494 #2495 #2496 #2498 #2493 #2502；#2505 #2506 已关、分支已删。入队后要核对是否合入、被踢出的重排。
- 在跑/排队：第 3 组 47032988029（#2488 #2499 #2507 #2512）、#2479 47032789900、#2475（已打标签）、第 4 组 47034706339（#2490 #2510）、#2486 f20ec76127（已打标签）、第 5 组 integration/113-fs-batch-5 8e087aab2a（#2509 e20d04b6dd、#2516 8fc4fecca6）。
- #2516 评审通过；#2509 复审通过。
- B2 G6 去 CAS 方案认可（条件：等模型期间本人改动不被悄悄盖掉）。
- X 新增 B-14、B-06、B-03③。

## 10:00 UTC（12-03）现状
- 第 3 组红：#2499 去掉 Max-Age 后 tests/desktop-tui.test.ts:880 未同步（已退 T）；run 47032988029 已停。第 3b 组 = integration/113-fs-batch-3b 6927b48cfb（#2488 ab2e34ecf3、#2507 3b25361790、#2512 a6917f374d）。
- #2479 全量 31/60 红 AUT-06 AUT-08（automation-recommendations-assistant.e2e），已让 S 定位。
- 评审已回并退回：#2500（七条必改）、#2501（两条必改）、#2514（M1+E4 等）、#2513（五处）、#2508（M1）。评审在跑：#2517。
- 模块 16 结论已写（audit-module-16-desktop-verdicts-1203.md）并发 U；模块 17A 核实在跑（audit-module-17a-facts.md）。
- 文档 PR 待补：BLIND-08 四处 TcpStream、BLIND-03 存放处、D6-06 后一半「不合并」、demo「已退役」措辞、Z 线开工卡连带清理点（apps/server、升级等待成对删、CLI --json）。
- 入队九个仍在队列里（AWAITING_CHECKS），要回头核对合入。

## 11:00 UTC（12-03）现状
- 入队十个（九个 + 文档 #2515），队列仍 AWAITING_CHECKS，main 仍 c969482e0d。
- 第 5 组现为 integration/113-fs-batch-5 55c8462d16（#2509 e20d04b6dd、#2516 8fc4fecca6、#2487 fe84ea3f31）；旧 run 47035391801 已停。#2479 run 已停（红一例，S 定位中）。
- X-2a 隔离设计：有条件认可开工（同步事务不卷入其他写、令牌不进日志、代码目录无用户数据、登记「外装插件间进程→线程隔离」）；已请方向审阅与 P 合审。要告诉用户这条隔离变化。
- X-1a 选 A（合同字段留给 W1-f）。#2517 界面通过，代码评审在跑。
- #2518（U-R）评审在跑，C 合审 SDK 出口；过后单独排全量（共享核心）。
- A：writer-authority 选 A。

## 05:10 UTC（12-03）现状（压缩后先读这一节）

- 审计：13 / 15 / 16 / 17A 已出结论并分发（笔记夹 audit-module-17a-workbench-shell-verdicts-1203.md）。17B、17C、18A 的只读核实在跑，事实稿落 scratchpad `audit-module-17b-facts.md`、`-17c-facts.md`、`-18a-facts.md`；回来后各写一份 verdicts 分发。
- 评审已发回：#2517（X：四项，subject.read 只给事实 / 非深链读文档 / 删 focus 链 / S-103 写明面板收尾缺口，后续小 PR 是 X-4 前置）；#2518（U：补一条单测，C 合审，单独全量）；#2513（C：新头 b2fe1e1122 只改了两条，还差快照四份、夹具 principal、S-15 登记 + 两条证据）；#2508（K：新头 5efa52dc38 我已复核通过，已打 full-suite，pluginFrame 预算只剩 2,330 B）。
- X-2a：方向审阅认可；我采纳其一处范围 + 三处修改并发 X。**待 X 给清单**：删「沙箱插件不给」服务表后哪些 S 条目由拒变放——逐条对规范，规范没点到的放宽要弹窗问用户。
- #2510：要补 S-47.md「五秒」→「半秒」（U 在做），新头后重组第 4 组（#2490 4f3d18e39b + #2510 新头），旧 run 47034706339 届时取消。
- 全量在跑：3b run 47036761126；4 run 47034706339；5 run 47037028144（55c8462d16）；#2475 run 47033933615；#2486 run 47035002618；#2508 刚打标签。等待脚本 bmiwdwfhy。
- 合并队列：#2489 #2491 #2492 #2494 #2495 #2496 #2498 #2493 #2502 #2515 在队列，main 仍 c969482e0d。
- 已取消（结果确定用不上，已告知用户）：47032988029、47032789900、47035391801、47032995419。
- 下一个文档 PR 要带（新增）：BLIND-22 修法改写（不做子页自签凭证；激活判断定性为防骚扰；后一半先实测）；BM-857「深链卡死」过时；L1 清单把 FRAMED_AREA_LIMIT / KEPT_PANE_FRAMES 分到资源参数（91B-0）；RF-11 编号；`refreshShell` 删除入 X-7a；`recordRow/searchRow` Manifest 去向；U 线补「讨论前端并入聊天底座」一刀；X-2a 裁定（RPC 面 = 完整 PluginHostServices、services.vcs、甲、两个固定根）；#2517 的四项裁定与「面板收尾是 X-4 前置」。
- 要告诉用户的按原则裁定（非用户原话）：#2517 四项；BLIND-22 不照规范修法做；两个「4」上限不解除；X-2a 采纳方向审阅。

### 05:40 UTC 补
- 17B 已出结论并分发（笔记夹 audit-module-17b-workbench-home-assistant-verdicts-1203.md；U / A / X / N 已发）。还在核实：17C、18A。
- 波 2 出口弹窗清单新增：BLIND-20 做不了的一半（xlsx / pptx 读取、一次 16 张图）做不做、谁做。
- 下一个文档 PR 再加：BLIND-20 前提改对（对话附件 5 MiB / 25 MiB，不是 32 MB）；#2450 是去主对话、已合，不是换包；Todo 钩子页面消费方归 U-M；轮询清单四处补名；`locate-text` 先于 X-2d 的顺序约束；N 跨项目搜索与 U 界面同批。
- 第 4 组已重组为 `integration/113-fs-batch-4b` 0c79ef313d（#2490 4f3d18e39b + #2510 bcfdb6eb24，后者只多一处 S-47 文字）；旧 run 47034706339 已取消、旧分支已删。U 线新增 U-J2（讨论前端并入对话底座，删 im-ui 的前置）。

### 06:20 UTC 补
- 17C、18A 已出结论并分发（笔记夹 audit-module-17c-workbench-settings-verdicts-1203.md、audit-module-18a-native-plugins-verdicts-1203.md）。还在核实：18B（事实稿 scratchpad `audit-module-18b-facts.md`；重点看全零签名包能否安装、自建下载器校验链、PowerShell 拼接）。
- **下一批弹窗（攒着，X 的服务表清单到了一起问）**：① 授权管理页合成一页后「改窄」留不留（留 / 只留撤销）；② X-2a 删「沙箱插件不给」服务表后规范没点到的放宽（等 X 清单）；③ 波 2 出口：BLIND-20 的 xlsx / pptx 读取与一次 16 张图做不做。
- 等各线回的方案：C「输出形状声明怎么收场」；A 角色去版本号后「原件变了」怎么判；U BLIND-27 改法（动预算表的先发我）；X 与 U 对齐 `locate-text` 与 X-2d 先后。
- 新定归属（非用户原话）：BLIND-27 → U 波 3；C9 → U（词条）/ K（agent-validation.ts:48）/ A（系统技能）；D-01 新建项目预设卡片 → U，预设先于删 `default_enabled`；20 份 manifest.ts 由删合同字段的人同 PR 改（C 的 W1-f、P 的 P-3）；提示词 20,000 字上限并进 U-B + C 合审。
- 文档 PR 再加：D-31 / D-39 引用更正不需要（规范本身没错，是审计错）；113.md 113-8「4 个退役插件目录」销项（仓库里无对象）；X 8.5 节「新项目不默认装」更正为 D-01；升级等待页三份文件；BLIND-27 归 U；C9 分工；`view_changed` 删除点与 `invalidates`。

### 07:10 UTC 补
- 18B 已出结论并分发（笔记夹 audit-module-18b-integrations-plugin-cli-verdicts-1203.md）。至此模块 13、15、16、17A、17B、17C、18A、18B 全部核对完。
- C 的 `output_schema` 方案（c-line-output-schema-plan-1203.md）与 recordRow 去向已认可，四个条件已发；K 的 C9 项已销（#2464 删了 agent-validation.ts）；#2518 C 合审通过，等 U 补单测后单独全量；#2486 全量红（issue-home-locale），已交 C 定位。
- 新定（非用户原话，要告诉用户）：plugin-cli 四条命令以 BLIND-13 为准（create/dev/pack/install）；D5-07 四包合一归 B2；C7 由 N 牵头 + X 合写方案，放开边界处先过方向审阅再给我；N-f 补 catalog 发行物声明与合同；CLI 改英文 113 不做。
- 弹窗清单再加候选：C7 / N-f 若有规范没覆盖的放宽或保留代装下载；D5-07 若要改三个门禁脚本读法。
- 文档 PR 再加：ESP:43 与 docs/cli-and-development.md:66 的四条命令对齐 BLIND-13；91b.md 91B-2 图标一句（等 Manifest 单份去留）；C7 分工；N-f 范围。

## 05:25 UTC（12-03）补
- CI 跑道占满：全量 3b(47036761126)/4b(47039126924)/5(47037028144)/#2508(47038313676) 自 04:38 起都还在排队；合并队列 10 个未动（#2489、#2494 的队列检查在跑，非卡死）。main 仍 c969482e0d。
- C：`open-record {id?, text?}` + `onOpenRecord(target)=>boolean|Promise<boolean>` 合一（U-J 不再单开 locate-text），顺序 C → B1/B2 → X-7b，在 X-2d 前。我认可，补验收：false/抛错/没注册都出轻提示的用例、文档写「定位不到必须返回 false」。进文档 PR。
- C：#2486 红用例倾向本 PR 引入，本机复现中。
- T：BLIND-10 落 #2511（本地 7bf52fd556 未推）：按本机记录的结束时间区分自然过期（留人）/被结束（退出），分不出按退出；同一个人=个人空间键。我认可，要求：截图我审、浏览器页重载时未发输入去向、「移出团队」不覆盖写进 PR 并登记文档 PR、时钟慢用例；全量单独跑。
- 后台：#2520 评审、#2500 复审子代理未回。
- 05:50 UTC：下一份文档 PR 已起草并本地提交在工作树 113-coordinator-rulings 的分支 `docs/113-coordinator-rulings-1203c`（叠在 #2515 头上，未推）。#2515 合入后：`git fetch origin main && git merge origin/main`、`pnpm secrets:check`、推、开 PR、入队。还没写进去的：91b.md 91B-2 图标一句（等 D5-07 去留）、#1743 行更新。等待脚本换成 b4j9ys7fk（跟 3b/4b/5/#2508 四轮）。
- 06:15 UTC：#1743 的 113-3～113-8 六行已更新到 12-03（X/U/B2 已开、各 PR 现状）。**正文已到 261,423 字节，GitHub 上限约 262,144 字节**——下次更新要先删旧的「此前」历史再加新内容，否则报 Body is too long。
- #2519（docs/post-113-module-audit-filings，05:05 开，把同一轮审计条目落进 113 之后的批次 62/63/91b/110/114/116/117/119/124/rel-1，正文自称「用户拍板」）：不是我开的。已派只读子代理对照 verdicts 与 §5.9 找冲突，结果写 scratchpad `review-2519.md`（本会话 scratchpad）。回来后：与 113 归属冲突的告诉用户并在 PR 评论里列出；不替它合并。

## 06:50 UTC（12-03）补
- 评审已发回：#2520（B2：dataset 保存口对齐 8 MB、list 摘要 + 只渲染可见行（或把去行数上限拿出本 PR）、workflows.get 摘要、M3 四处测试、overflow-wrap + 证据若干；旧全量 47041223883 已停）；#2500（N：三条关闭路径用例、关闭原因如实报 + 撤权收窄、delegated_audience 进主体 + 四条证据；孤儿进程本 PR 写明立 BL、下一刀前补启动清理）。
- #2499 新头 e02857d7bd（只改 desktop-tui 两处断言，已核）已打 full-suite，单独跑。
- **用户 12-03 第三轮弹窗已答**：连接状态「都接着用」（#2500 的 person 共用保留）；授权页「只留撤销」。已入 §5.9 第 66、67 条（1203c 分支第二个提交）与记忆。弹窗清单剩：X-2a 服务表放宽（等 X 清单）、BLIND-20 两项（波 2 出口）、候选 C7/N-f、D5-07 门禁、BLIND-27 预算表。
- 要告诉用户的按原则裁定（非用户原话）：dataset 保存口对齐到 8 MB（改了我之前「表格请求体上限不调高」里保存这一处）；#2500 撤权收窄；孤儿进程排下一刀前。
- 07:20 UTC：#2519 核对完（13 处与 113 冲突、6 处过时、16 处自称「拍板」无出处）。结论已发 PR 评论 issuecomment-7368833674，全文在笔记夹 review-2519-vs-113-rulings-1203.md。不替它合并；作者改完后再看一遍。已告诉用户。待用户确认：这 PR 是哪个会话开的、「拍板」是否真有。
- 更正：上面「05:50 / 06:15 / 06:50 / 07:20 UTC」几条的时间写早了，实际到 #2519 评论发出时是 05:32 UTC。队列排头 #2489、#2494 的检查只剩 Verify 一个作业在等跑道，非卡死；CI 排队 29 轮。
- 用户 12-03 答 #2519：「没定过，按候选」——已发 PR 评论，等作者改。
- ~05:45 UTC：#2514 新头 bd55318c67 复核通过（M1 做法 a；E1/E4/E5/E6 入正文），已打 full-suite（单独）；5 瓣轮盘真机截图不挡合入，记进波 2 出口桌面真机核对清单（同 BLIND-22 实测）——要告诉用户（非用户原话）。
- 待绿后入队的全量（等待脚本 b4j9ys7fk 只跟前四个）：3b(#2488/#2507/#2512)、4b(#2490/#2510)、5(#2509/#2516/#2487)、#2508；另 #2499（e02857d7bd）、#2514（bd55318c67）各自单独一轮，要自己查 run。
- 各线在途：C 在给 #2513 重生快照 + 复现 #2486；S 在定位 #2479 的失败文件；P #2501 修复在排 CI；K 等 #2468 检查；B2 在改 #2520；N 在改 #2500；U 在跑 #2518 测试。
- C 报 #2486：本机 3/3 过、复现不出；失败点在侧栏焦点交接。C 自己重跑分片 15（job 144010092787）被权限拦，请我代点——我拒绝（permission laundering），已报用户。让 C 等 3b/4b/5 对照 + 并排比事件顺序。

## 05:50 UTC（12-03，实际时钟）现状（压缩后先读这一节）
- 第 5 组红：`tests/goals-page-golden.test.ts` RAC-2680（Goals 八页中英，少 1 字符）——来自 #2516 改输入框。已发 U：在 #2516 重录快照并说明；#2516 出组。旧 run 47037028144 已取消、分支已删。
- **在跑/排队的完整测试（等待脚本 bgqkonk4z：任一完成就报）**：3b run 47036761126（#2488 ab2e34ecf3、#2507 3b25361790、#2512 a6917f374d；05:42 时 58/62 无失败）；4b run 47039126924（#2490 4f3d18e39b、#2510 bcfdb6eb24）；**5b** `integration/113-fs-batch-5b` d3992859c1 run 47044662298（#2509 e20d04b6dd、#2487 fe84ea3f31）；#2508 5efa52dc38 run 47038313676；#2499 e02857d7bd run 47042406106；#2514 bd55318c67 run 47044074877。
- 某轮绿后：核对各 PR 头未变、无未解决评审线、常规检查绿 → PR 评论贴 run 链接 → `gh pr merge <n> --squash` 入队 → 删集成分支 → 重启等待脚本（去掉已完成的 run）。
- #2520 旧全量 47041223883 已两次请求取消（等 B2 新头）。
- 合并队列十个仍未合（排头只差 Verify 作业等跑道）；main c969482e0d。
- 用户待答：要不要重跑 #2486 失败的那一片（C 被权限拦、请我代点，我没代做）。
- ~06:00 UTC：#2475 新头 4bb74e7c2d 已核（只改测试，Inbox 后写为准 + 已忽略→已完成被拒有用例），full-suite 重打 run 47044901786（单独）。#2522（C：D-03 收件层 readFields/readRow，头 b2c015252b，改 SDK + storage）评审子代理已派 → scratchpad review-2522.md；过了再打 full-suite（单独，共享核心）。等待脚本 bgqkonk4z 没跟 47044901786，要自己查。
- #2468（K2-dir，头 9044a26475，仍是草稿）：删除放开已照第 64 条做；我要求补「工作流 / 外部工具今天调删除会不会不问就删」的用例，哪类今天会不问就删就先不放开那一类。补完转 ready 后单独全量。
- #2513 新头 59a6a64c34 三处必改 + 两条证据已核，认可；让 C 先合 main（6 个提交，含 #2484/#2485，防新调用点缺 principal）再推，我打 full-suite 单独跑；入队前要 P 线复核点头。
- #2501 新头 64137bd8a7 增量已看：M1/M2 与两条证据到位；问 P 一条——项目进回收站（本机 / 经同步）时在跑的插件实例与定时唤醒由谁停（目录不列＝未知后不再停）。答完再打 full-suite 单独跑。P 已通过 #2513 二轮复核。
- **安全缺口（K 实测，#2468）**：外部 AI 工具经 `mcp-action-grants.ts:53` `openByDefault` 不经授权可跑所有不声明 permission 的系统动作（含删除类）；工作流调删除类直接执行不问。已交 P：a 出清单、b 只收紧的小 PR 方案（openByDefault 不含 destructive/external_send）、c P3 第 5 步验收加一条。#2468 新头 c7b04b1140 保持「只有本人能删」，让 K 转 ready 后我打 full-suite。第 64 条等 P3 第 5 步后由 K 放开——已写进 1203c 分支第三个提交。**要告诉用户**。
- #2468 c7b04b1140 已转 ready、已核、full-suite run 47045920322（单独）。
- #2500 新头 ebdf4d80ed（修复 bbd0f5b24c）源码增量我逐行看过，认可；让 N 再补三处小的（认不出的撤权范围按全关、转办主体与卸载前缀同值的用例、person 共用注明用户 12-03 定）后推新头，再打 full-suite 单独跑。
- #2522 评审已发回 C：六处必须改（SDK 出口快照、S-115 陈旧用例、冲突暂存存了未知字段、sections 丢返回值、删 optional 参数 + 改 skill 文案、journal 精确核对与清单补全）+ 四条证据。暂不排全量。
- #2501 新头 5c7c316d14（回收两条路各有收尾 + 新真实宿主用例；增量只 1 测试 + 3 行注释）已核，full-suite run 47047370939（单独）。P 接着做 K 缺口清单 a。

## 06:15 UTC（12-03）现状（压缩后先读这一节）
- main 到 585d269177：#2489、#2491、#2492、#2494、#2495 已合入。队列：#2496 #2498 #2493 #2502 #2515（AWAITING）+ **#2507 #2512（刚入队，3b 绿 run 47036761126）**。3b 集成分支已删。
- **#2519 被撤出队列**：它 05:16 开了自动合并（在我评论前），06:01 自己进队，内容没改。我 dequeue + 关自动合并 + 评论 issuecomment-7369461469。要告诉用户。
- #2488：3b 全量绿但常规检查红（storage-atomic-write-durable.test.ts 类型错误 0→1），发回 S；新头并进下一组。
- #2508 全量红：分片 44 `S-ui-text-page FSS-08`（等 cognia 帧消失超时）——K 的「慢只提示不移除」改掉了信号；已发 K：先证安全性质仍成立，再改用例断言性质本身。
- 在跑/排队的全量：4b run 47039126924（in_progress；#2490 4f3d18e39b、#2510 bcfdb6eb24）；5b run 47044662298（#2509 e20d04b6dd、#2487 fe84ea3f31）；#2499 run 47042406106；#2514 run 47044074877；#2475 run 47044901786（4bb74e7c2d）；#2468 run 47045920322（c7b04b1140）；#2501 run 47047370939（5c7c316d14）；S 的调试轮 47046167879（s-line/debug-aut06-linux）。
- 等新头：#2500（N：两处）、#2513（C：先合 main）、#2522（C：六处）、#2520（B2）、#2516（U：重录 Goals 快照）、#2518（U：单测）、#2486（C：对照事件顺序；用户待答是否重跑分片 15）、#2479（S）、#2511（T 草稿）、#2488（S 类型）、#2508（K FSS-08）。
- P：做 openByDefault 缺口清单 a。
- 文档分支 docs/113-coordinator-rulings-1203c（三个提交，未推）：#2515 合入后 merge main、secrets:check、推、开 PR、入队。
- #2516 新头 74443d230e（重录 Goals 快照，少的是「⌘」）已核认可；等 #2488 新头并成第 6 组起全量（若 #2488 迟迟不到，#2516 单独或与下一个小 PR 并）。coding / issues 输入框改回车发送（非用户原话）交 B1，小 PR。
- P 的 K 缺口清单（笔记 p-line-k-gap-irreversible-open-1203.md）：只有 `characters.state`（tombstoned）一个系统动作「对 workflow/mcp 开 + 不可逆 + 不声明 permission」；22 个 external_send 全是 account.*、只给本人；另 18 个删除类在工作流里以发起人权限直接执行不问。`agent:` 经网关进来复现不出（网关拒）。我批了只收紧的小 PR：① openByDefault 去掉 destructive/external_send（mcp 与 agent: 一起）；② 工作流到不了不可逆动作（13 个 + 不可逆连接器工具），P3b 接 check() 时拆掉。**要告诉用户的影响**：外部工具与助理的后台运行默认不能删角色；已存流程里的删除步骤会停住并说明原因，流程编辑里暂时选不到删除类操作。
- 第 6 组：integration/113-fs-batch-6 c6da5fc4ed = main 585d269177 + #2488 f025184c55 + #2516 74443d230e，run 47048526848（等待脚本 b78vbosd5 没跟它）。S 的调试轮 47046167879 是 workflow_dispatch + only_files 单片，不是全量，S 自己停。S 结论：AUT-06 在 Linux 上 #2479 2/2 红、别的头 2/2 过 → 指向 #2479，机理未明。
- #2508 新头 87bb61ba7b（FSS-08 改成直接断言「换掉的文档收不到端口」，更严；只改测试）已核，full-suite 重打。
- #2500 新头 dc24059d5a（两处补完）已核，full-suite run 47049907549（单独）。#2508 重打后的 run 47048854789。
- #2513 新头 281dd04572（合 main 585d269177，无新代码）full-suite run 47049988290（单独）。P 已二轮复核通过。绿后入队 → W1-e 合入后：G 线可开、通知各线同步。
- 用户 12-03 第四轮弹窗：工作流里外部工具步骤「先全部停用」→ P 选 A；§5.9 第 68 条（1203c 分支第四个提交）、记忆已记。

## 06:45 UTC（12-03）增量
- 已入队：#2490、#2510（4b 组绿，分支已删）。队列：2496 2498 2493 2502 2515 2507 2512 2490 2510。
- #2511：界面评审已回 T（英文栏字不许截断、过期时「重新登录」改带边界主按钮并与说明同区、去重复的「同步已暂停」、确认换号提示用登录窗口原有错误位）；窄屏账号入口交 U 线新增一刀（#2511 合入后）。等 T 新图 → ready → 单独打 full-suite。
- #2475：B1 回归（IUI-07/08 等待条件），已回「推」，等新头重打 full-suite。
- #2514：全量红，13/60 shelf-origin-project-deleted RAC-1066 两次都红（:74 期望 true 实际 undefined），已交 B1 修。
- #2523（B1 回车发送，SDK API 变更）、#2524（U-S molisAnnounce urgent）：只读评审子代理在审；过后合组（第 7 组）。C 合审。
- #2518 头 8866c1d2cf 已打 full-suite（run 47051987404，单独）。
- ASC-07 在 main 本机红：已请 N 核。
- 等待器（新）跟踪：47044662298(5b) 47042406106(#2499) 47045920322(#2468) 47047370939(#2501) 47048526848(组6) 47048854789(#2508) 47049907549(#2500) 47049988290(#2513) 47051987404(#2518)。
- 文档分支 1203c 仍未推，等 #2515 合入。

## 07:05 UTC（12-03）增量（压缩后先读这一节与 06:45 那节）
- 用户：#2486 那一片「先不重跑」→ 已告 C，C 查原因。
- #2499 全量绿（e02857d7bd）但与 main 冲突 → T 合 main，新头进下一合组再测。
- 5b 组红：truncation-tip-desktop VUX-05（组件板 span.settings-state「需重新授权」无提示），已交 N 定位 #2509 / #2487；5b 分支已删。
- #2526（P 收紧）：评审结论已回 P（workflowIrreversibleRefusal 搬进 kernel、原因句说下一步、external_send e2e、说明写准、拆除清单加 workflows/src/actions.ts:228-229、逐项说明保留的「删除」项）。新头后单独全量。
- #2520 复审已回 B2（导入当场按落库体积拒绝+针对性提示、界面不抄数、溢出换行补全+截图）。新头后单独全量。
- #2522 复审子代理在跑。
- #2523 头 50c0536767：评审+C 合审过，本机 e2e 绿，已打 full-suite（run 47053864881）；#2475 新头 16c8780b59（run 47052425976）。两轮等合组 7 建好后停掉。
- #2514 新头 8bdfa449e2：与 #2475 在 test-typecheck-baseline.json 冲突 → 已让 B1 把 #2514 叠到 #2475 上；#2514 单独那轮（47052736410）已停。B1 推新头后：建 integration/113-fs-batch-7 = #2514（含 #2475）+ #2523，停 47052425976、47053864881，绿后按 #2475 → #2514 → #2523 入队。
- #2524 等 U 改四处；#2518 全量 run 47051987404。
- CI 很紧（06:58 时 39 轮排队，合并队列的检查也在排）。事后要告诉用户：我停了 #2514 的一轮（已告知）。
- 等待器（by…新）跟踪：47045920322(#2468) 47047370939(#2501) 47048526848(组6) 47048854789(#2508) 47049907549(#2500) 47049988290(#2513) 47051987404(#2518)。
- 文档分支 1203c 本地 6 个提交未推（等 #2515 合入）：新增窄屏账号入口归 U、动作不可用原因只有中文归 C。
- 当前 cwd 被切到 113-fs-batch 工作树（detached origin/main）；文档工作树在 .claude/worktrees/113-coordinator-rulings。

## 07:20 UTC 增量
- 第 7 组已推：integration/113-fs-batch-7（8ef662dc13）= #2514 新头 4044209235（含 #2475 的 16c8780b59）+ #2523 的 50c0536767；run 47055290920。绿后按 #2475 → #2514 → #2523 入队并删分支。
- 已请求停（需核实确实停了，没停再请求）：47052425976(#2475 单独)、47053864881(#2523 单独)、47052736410(#2514 旧头)。三个 PR 的 full-suite 标签已摘。事后已告诉用户停了 #2514 那轮；#2475、#2523 两轮下次汇报时补一句。
- #2522 复审结论已回 C（四处小补后打全量）。

## 07:30 UTC（真实时钟，date -u 核过）现状——压缩后先读这一节
- main 已到 516f141834（#2515、#2502、#2493、#2498、#2496 已合）。队列：#2507 #2512 #2490 #2510 等检查。
- 文档 PR #2527（分支 docs/113-coordinator-rulings-1203c，已合 main）已开，纯文档；检查绿后直接入队。
- 重要发现：单 PR 打 full-suite 标签的测试轮 fail-fast=true（一片红取消其余）；integration/* 分支不取消、结果完整。以后尽量用合组分支测。
- 四轮单 PR 全量各红一片，已分给各线：
  - #2468（K）27/60 personal-plugins-review-fixes：Home 存储登记清单少了 'plugin-builder'（像预期变化没改用例）。
  - #2508（K）41/60 code-scale 帧预算 111.5/127.7 vs 112 ms（时间类）；57 片绿 4 片被取消。
  - #2501（P）8/60 images-mcp 三条 actions.missing（像分区未知把夹具项目挡了）。
  - #2500（N）3/60 runtime-host PTY Ctrl-C 'ready^C' 无 interrupted，两次都红。
- N 还欠：5b 组 truncation-tip 定位（#2509/#2487）、ASC-07 main 本机红。
- 在排/在跑：组 6 47048526848（#2488+#2516，43/60 绿在跑）；#2513 47049988290（33 绿在跑）；#2518 47051987404；组 7 47055290920（#2514 含 #2475 + #2523）；#2526 47056003520（头 fdaeaed8b7）；#2522 47057532117（头 f41ff8e7b3）。等待器 = 新的后台任务（同时盯 #2527 检查）。
- 等新头：#2511（T 把它叠到 #2499 上，界面已通过）→ 与 #2524 合组；#2524（U 按 C 意见去掉字数上限、队列上限改内部常量）；#2520（B2 三处小补）；#2486（C 诊断头 979030db12，单文件跑三次）；#2479（S）；#2517（X）。
- 我定的口径（已告诉用户）：feed.rules.delete 保持 local_write；#2524 不设朗读字数上限（收回我上轮要求）；#2486 单文件诊断跑不算「重跑」。
- 事后已告知用户：停了 #2514 旧头、#2475、#2523 三轮单独全量（被组 7 取代）。
- 07:40 追加：组 8 = integration/113-fs-batch-8，#2511 e8775c81fc（含 #2499 11e845d5bf），run 47058155039，绿后 #2499 → #2511 入队。组 9 = integration/113-fs-batch-9，#2468 30615bd79f + #2508 87bb61ba7b，run 47058443696（K 确认 #2468 是预期变化改了用例；#2508 帧时长是负载时序、没碰那条路径）。#2508 旧单独那轮 47048854789 已停（已红，结果用不上）。
- 07:45 追加：组 10 = integration/113-fs-batch-10，#2518 8866c1d2cf + #2524 b7458b6377（C 合审意见已改完：合同净增为零），run 47058627334。#2518 单独那轮 47051987404 已停（被组 10 取代，事后告知用户）。
- 07:55 追加：组 11 = integration/113-fs-batch-11，#2501 f5655bb70e（夹具没绑目录，P 修了 6 个测试/夹具文件，无断言改动）+ #2526 fdaeaed8b7，run 47060500004。#2526 单独那轮 47056003520 已停（被组 11 取代）。U-LIM 选 A（一条规则、合同一份数、不静默丢；Host 四处改读同一份，A 合审）；成果交助理只带预览 → A 线牵头出方案。
- 在排：组 6 47048526848、组 7 47055290920、组 8 47058155039、组 9 47058443696、组 10 47058627334、组 11 47060500004、#2513 47049988290、#2522 47057532117。等待器 bmjcaekmy 只盯 组6/#2513/组7/#2522（外加已停的两个）与 #2527 检查，重启时换成上面这八个。

## 08:10 UTC 增量
- 文档 PR #2527 已入队。
- 等待器教训：后台 Bash 是 zsh，`for r in $runs` 不拆词；现在的等待器 b28ct7vpf 用 bash -c 写，盯八轮（组6/#2513/组7/#2522/组8/组9/组10/组11），任一完成就退出。
- 组 6（#2488+#2516）与 #2513：60 片全绿，只差汇总任务排队；完成即入队（#2513 合入后：G 线可开、通知各线同步）。
- 组 7 已红一片：web-route-table W5-07（#2514 的置物架快照字段 +image_text −runtime），已告 B1 本机先改不推，等整轮结果一次修。
- #2528（X-1a 去 publisher_trust）：安全评审+方向审阅已回 X。要求：自带包 UUID 的保留位（P-13）不能先删，保留到 X-6 接上替代；做不到就来找我弹窗问用户。keptDataRefusal 放宽我认可（已告用户待补）。X 还要答：归档恢复的内置定义起不来、同 UUID 跨项目授权隔离、清两处残留登记。
- 下一批弹窗候选新增：去签名后，同一 UUID 换了一份包，卸载前留下的授权要不要沿用（随 X-6）。
- 待告诉用户（下次汇报）：keptDataRefusal 认可；P-13 要求不开口子。

## 08:40 UTC 增量（压缩后先读这一节与 07:30、08:10 两节）
- main = a55c2b0617（#2507 已合）。队列：#2512 #2490 #2510 #2527 #2488 #2516（组 6 绿后入队，分支已删）。
- #2513：全量绿（281dd04572），自己的 CI Verify（run 47049887784）还在排；完成后入队。合入后：通知 G 线可开、各线同步 main。
- 在跑/在排的合组（都用 bash 等待器 bithgri9x 盯，另盯 #2513 的 CI）：组 7 47055290920（已红 web-route-table，等整轮）；#2522 47057532117（单独标签，fail-fast）；组 8 47058155039（#2511 含 #2499）；组 9 47058443696（#2468+#2508）；组 10 47058627334（#2518+#2524）；组 11 47060500004（#2501+#2526）；组 13 47067623041（#2528 01412c1afc，等待器没盯这个，重启时加上）。
- #2529（U-LIM）：评审五处要改已回 U；组 12 已停并删分支。A 线合审未回。待转 A：后续轮次只留最近 2 张操作卡、每段 4000 字且无标记。
- #2528：P-13 保留位已恢复（我核过）；keptDataRefusal 认可；状态机「自愿申报」按 D-07 认可，问 X 声明了却没交出时有没有诊断。
- 等新头：#2520（B2）、#2486（C 单文件诊断）、#2479（S）、#2517（X）、#2500（N：PTY 用例）、#2509/#2487（N：truncation-tip）、#2529（U）。
- 下一批弹窗候选：去签名后同 UUID 换包时旧授权要不要沿用（随 X-6）；X-2a 服务表放宽；波 2 出口 BLIND-20；C7/N-f 放宽；D5-07 若改门禁；BLIND-27 若动预算路由。
- 待告诉用户：无新增（keptDataRefusal、P-13 已说）。
- 08:55 追加：#2513 已入队（队列 2512 2490 2510 2527 2488 2516 2513）。#2528 新头 90cbf26c36（状态机声明了却没交出 → 留一条不挡启动的工作记录，已登记观测覆盖）；组 13 旧轮 47067623041 已停、旧分支已删，新轮 integration/113-fs-batch-13b run 47068879031。等待器 bst50ht1u 还带着旧的 47067623041（会立刻触发），重启时换成 47068879031。

## 09:15 UTC 增量
- 组 7 跑完：只红 web-route-table W5-07 与 page-terminal RAC-902，都是 #2514；#2475、#2523 无红。已交 B1 一次修完推 #2514 新头 → 重建组 7b（#2514 含 #2475 + #2523 50c0536767）。组 7 分支已删。
- #2522 红：security-invariants-source-sync S-131 PCSYNC-01/22（原有拒绝不再抛）；已交 C 查清是「丢掉不落库」还是回归，修后进合组分支。
- 组 8（#2511 含 #2499）红：touch-targets 浅/深，账号菜单「登录 / 注册」「Molis 账号」248×40；已交 T，修后重建组 8b。
- 组 10（#2518+#2524）红：goals-page-golden RAC-2680（少 91 字符）；已交 U 定位并重录或修，之后重建组 10b。
- 仍在跑：组 9 47058443696（#2468+#2508）、组 11 47060500004（#2501+#2526）、组 13b 47068879031（#2528 90cbf26c36）、组 8 与组 10 余下分片（结果只用于看还有没有别的红）。
- 09:25 追加：组 7b = integration/113-fs-batch-7b，#2514 34c93f85ac（含 #2475 16c8780b59）+ #2523 50c0536767，run 47069372198；绿后按 #2475 → #2514 → #2523 入队。等待器 b66239h42 没盯它，重启时加上。

## 09:40 UTC 增量（date -u 核过约 09:35；压缩后先读这一节）
- main = f7da997428（#2512 #2490 #2510 #2527 已合）。队列：#2488、#2516 等检查；**#2513 在队列里 UNMERGEABLE**（与 main 在 docs/system/CONTRACT-CHANGES.md 冲突），已让 C merge main 推新头；我核对合并提交只动这份文档就不重跑全量，CI Verify 绿后重新入队。合入后：通知各线同步、开 G 线。
- 组 8 红只有 touch-targets（T 已修，#2511 新头 1102b7b036，只改 account-menu.ts 一行样式）→ 组 8b = integration/113-fs-batch-8b run 47070936592；绿后 #2499(11e845d5bf) → #2511 入队。组 8 分支已删。
- 组 10（#2518+#2524）跑完三处红，已全交 U：goals-page-golden RAC-2680；connector-plugin-slots RAC-657（#2524 去掉 role=status，用例要改成断言交给朗读器）；truncation-tip VUX-05 1280（组件板 span.settings-state「需重新授权」无气泡；5b 组 N 线也红过、组 8 绿 → 不是 main）。组 10 分支已删，等 U 新头建 10b。
- 组 11（#2501+#2526）在跑，已红两片：goals-narrow-navigation、graph-home-refinement 都停在到达页（像 #2501 夹具没绑目录的同类），已让 P 本机一次查全；整轮完再发其余红。
- #2520（B2）复审通过（导入按落库体积当场拒 dataset.too_large 413、上限一处在 contract.ts、表单导入超限专门提示、work-brief 长链接换行截图我看过）→ 组 15 = integration/113-fs-batch-15 run 47071168960（#2520 e212965de7）。
- 组 14 = integration/113-fs-batch-14 run 47070185771（#2522 e84c09bd84）。
- 在排/在跑：组 9 47058443696（51 绿 11 在跑）、组 11 47060500004、组 13b 47068879031、组 7b 47069372198、组 14 47070185771、组 8b 47070936592、组 15 47071168960。
- #2529（U-LIM）头已变 2584a2ef0e、与 main 冲突，U 在改；A 合审未回。
- 用户要把本会话压缩阈值调到 600k：我没有这个设置的工具，告诉用户在输入框打 /autocompact 600k。
- 未发：A（后续轮次操作卡只留 2 张×4000 字无标记）、B2（Jelly 撤销回执只在流程步骤输出里）。
- 09:50 追加（重要，落地方式）：七个 PR（#2513 #2514 #2475 #2522 #2509 #2486 #2517）都在 docs/system/CONTRACT-CHANGES.md 第 497 行后追加，谁先合其余全冲突；#2514、#2524 另与 main 在 S-47.md 冲突。GitHub 队列不认本机合并驱动。做法（按用户 10-24 的 §1a「同路径一起落、枢纽文件统筹一次解、作者不为共用文件同步」）：合组绿了以后，从绿的集成分支头开 `batch/113-<n>` 分支（不叫 integration/*，免得再触发全量），merge 最新 main、我解登记文档冲突（两边都留），开批 PR 一次入队；原 PR 关掉并指向批 PR。#2513 例外（C 已在自己 merge main）。组 7b（#2475+#2514+#2523）与组 14（#2522）若前后脚绿就合成一个批 PR。S-47.md 的冲突我先看，拿不准找 B1/U。
- 等待器 b2b4d6we9（bash）：盯 47058443696 47060500004 47068879031 47069372198 47070185771 47070936592 47071168960 与 #2513 头变化。
- 下一批弹窗候选新增：登记文档改成一条一个小文件（根治同一行追加的冲突；要动读这份文档的门禁脚本 check-health-gates / ci-check-selection，所以要问）。
- 待告诉用户：上面这条落地方式（非用户原话，可改）；停的测试轮无新增。

## 09:15 UTC（date -u 核过；上一节标的 09:40/09:50 实际约 08:55–09:05）
- #2513：已出队 → C 推新头 a50a87a940（merge main，只手解 CONTRACT-CHANGES.md；三个自动合并文件，C 本机补跑 computer-use-gaps 14/14、todo.e2e 5/5 绿）。full-suite 标签已摘。等 CI Verify 绿 → 重新入队（不重跑全量）。合入后通知各线同步、开 G 线。
- 组 13b（#2528）红一片：security-invariants-package-install-sheet PBU-47-2 装包后入口 crashed（500）；已交 X 分清夹具/回归。整轮未完。
- 组 16 = integration/113-fs-batch-16 run 47072635550（#2479 f03d51eb75；S 查清 AUT-06 是 main 上偶发，机理转 U 当外壳小缺陷）。#2479 与 #2468 都改 tests/personal-plugins-review-fixes.test.ts 同一清单，后合的要同步。
- #2529：U 说五项改完（头 2584a2ef0e）但与 main 冲突（assistant-attachments.ts），已让 U merge main；之后我复核五项 + 等 A 合审最终头。
- T：过期态「重新登录」触屏 44px 只有推断，实测放 T 下一个碰账号菜单的 PR。
- 等待器 bahbn1ouo（bash）：盯 47058443696 47060500004 47068879031 47069372198 47070185771 47070936592 47071168960 + #2513 的 Verify。没盯组 16（47072635550），重启时加上。

## 09:40 UTC 左右增量
- B2 G6 裁定（非用户原话，已告用户）：dataset/ppt/form 整份保存去版本号后，付费 AI 结果不接受「后存者赢」；让 B2 评估「页面带读到的版本只作信息、页面没见过的新增项保留并进结果、返回合并记录」一条规则，先交函数级方案；替代没合入前这三条保存路由的版本核对不删。做不成再弹窗问用户。
- #2528（X）：13b 目前六处红。X 已修三处（PBU-47-2 拆两条、确认那条 mac 门控；BL-359 夹具；W5-07 快照），新头 9893c97d6d；另三处已派回（RAC-2557 S-103 被更早的 home_scope 拒绝顶替——要求夹具改到仍证明原拒绝；RAC-438 正则；PBU-47-5 安装单阶段少 untrusted，要截图）。等 13b 整轮完 + X 新头再建 13c。条件：mac 门控那条要在 #2497 的 macOS CI 名单里。
- VUX-05 truncation-tip：认定为 CI 并发负载下的偶发（5b、组 10 同分片同位置红；组 8 绿；U 本机绿），与 PR 无关；已派 T 查根因单开小 PR。我的判断（待告用户，可改）：只红这一条且 PR 没碰那条路径的，按「时间类失败可入队」处理。
- 5b（#2509 e20d04b6dd + #2487 fe84ea3f31）全量只红 VUX-05 → 视为通过。但 #2487 自己的 Gates/Source 红（public-https.ts 一行多语句 1→2），已让 N 只改排版推新头，我核对增量后沿用 5b 结果；#2509 只与 main 在 CONTRACT-CHANGES.md 冲突，落地时我统一解（枢纽批 PR）。N 还欠 #2500 PTY、ASC-07 结论。
- #2529 最终头 b874246215：只读复审子代理在跑（报告写 scratchpad/review-2529-r2.md）；A 线 Host 合审已催。两边过 → 进合组。
- #2524：金样 −91 是预期（去侧栏浏览器朗读区）；R55 改断言交给朗读器恰好一次；U 等 #2516 进 main 后 merge+重录+推 → 建 10b（与 #2518 8866c1d2cf）。
- 外壳小缺陷（同值重写 dataset.info 关掉助理详情，AUT-06 偶发的可疑机理）已派 U 下一个前端小修 PR。

## 09:50 UTC（date -u 核过）——压缩后先读这一节
- main = 0e0ed3cae6（#2488 已合）。队列：#2516、#2468、#2508（组 9 全绿后入队，组 9 分支已删）。#2468 与 #2479 都改 tests/personal-plugins-review-fixes.test.ts 同一清单，#2468 合入后 #2479 可能冲突。
- #2513 a50a87a940：等 CI Verify（BLOCKED，4 项在跑）→ 绿了重新入队；合入后通知各线同步、开 G 线。
- 组 11（P：#2501+#2526）23 个文件红，已把完整清单发 P：先分清归属与根因（普通建项目路径是否被 #2501 挡了＝产品回归；否则改测试基座一处，不逐文件补）。分支已删、剩余分片已请求停（结果用不上，事后告知用户）。
- 组 13b（X：#2528）16 个文件红，完整清单已发 X；要求先定三条疑似回归（memory-session-binding 的 provider id、plugin-platform-home「不是自带」、plugin-permission-switch 页面 TypeError），再改夹具；本机 16 个文件逐个跑绿再推。X 中间头 2d8a469c18（已修 6 处）。分支已删、剩余分片已请求停。
- 组 14（C：#2522）红一片：plugin-registry-generation RAC-576，workspace-inventory 报 horizontal/person-settings 依赖边界与登记切片不符；已发 C。run 47070185771 还在跑（留着收集其余红）。
- #2529：复审四过一不过（方法正文没算格数）→ U 已推 d4e6d3894e（改成 Send 时当场拒 assertSentMaterialsFit；采纳先核对 room 再存、删 existing/释放）；A 合审另两处必改（assistant-service-shared.ts:36 MAX_TEXT=20_000、round-materials:286 私有 20_000）已转 U，未见 U 回。全部到位后：A 复看增量 + 我核对 M3 flood 用例从 35 改 29 是否等价 → 进合组。
- 在排/在跑：7b 47069372198（46 绿）、14 47070185771、8b 47070936592、15 47071168960、16 47072635550。
- 待告诉用户：停了组 11、13b 剩余分片（结果用不上）。

## 10:00 UTC（date -u 核过约 09:55）——压缩后先读这一节
- main = a6ec34bc0d（#2516 已合）。队列：#2468、#2508。
- **批 PR #2531**（分支 batch/113-b1-feed-shelf-enter，头 146746b55a）= 7b 那棵树（#2475 16c8780b59 + #2514 34c93f85ac + #2523 50c0536767，62 片全绿，run 47069372198 只剩汇总任务）+ merge main a6ec34bc0d；我手解 CONTRACT-CHANGES.md（两边都留）与 S-47.md（取 main 半秒冷却 + 保留 #2514 删掉的用例名）。另起定向轮 47080750899（composer-rules、composer.e2e、coding-composer-draft.e2e、security-invariants-doc、security-invariants-plugin-terminals、goals-page-golden、assistant-composer.e2e）。CI 绿 + 定向轮绿 → 入队；合入后关 #2475 #2514 #2523 并指向 #2531，删 integration/113-fs-batch-7b 与 batch 分支。已请 B1 看 S-47 行。
- 落地顺序：#2513 先（它卡 G 线；C 的分支），再 #2531（我的分支，#2513 合入后我再 merge 一次 main 解登记文档）。若 #2531 先就绪也可先落，那 #2513 要 C 再 merge 一次。
- #2529 68ad697e11 → 组 17 = integration/113-fs-batch-17 run 47079539318；A 复看增量未回；C 看过合同常量（不合并，三处小改放 U 后续小修 PR）。
- #2522 99d784748c（只加一行 workspace-packages 登记）：组 14（47070185771）其余全绿就沿用结果，落地时我解登记文档（可与别的枢纽 PR 合批）。
- #2520：B2 自己发现 tests/document-plugins-error-model.test.ts 没跟上（8 MB、dataset.too_large），让它修在 #2520 分支；组 15 已停已删，等新头建 15b。
- #2501 eb302aea6e / #2526 110fd98722：P 修了夹具（不动产品）；等 P 确认另三个文件（attention-journey.e2e、automation-recommendations-assistant.e2e、security-invariants-knowledge）本机绿 → 建 11b。
- #2528：X 三条疑似回归都定为非回归（我认可），19 个文件本机逐个跑后推新头 → 建 13c。
- #2524：U 等到 #2516 了，merge main + 重录金样 + R55 → 新头 → 建 10b（与 #2518）。
- 在跑：14 47070185771、8b 47070936592、16 47072635550、17 47079539318、定向 47080750899。等待器 byd7e2bfn 盯这些 + #2513 / #2531 的检查。
- 待告诉用户：停了组 15（已说）；#2522 沿用结果的判断（已说）。
- 10:05 追加：#2486 诊断头 979030db12 单文件三次全过（不复现）→ 组 18 = integration/113-fs-batch-18 run 47081027041（合组里我解了 CONTRACT-CHANGES）。已告诉用户这是新头落地所需的完整测试、不是重跑失败那片（用户之前说「先不重跑」，可叫停）。B1 确认 #2531 的 S-47 行解得对。等待器 byd7e2bfn 没盯组 18，重启时加上。
- 10:10 追加：组 11b = integration/113-fs-batch-11b run 47081131513（#2501 eb302aea6e + #2526 110fd98722；P 确认另三个文件本机绿、真实三条路径实测通过、登记窗口写进 PR 说明）。组 10b = integration/113-fs-batch-10b run 47081203930（#2518 8866c1d2cf + #2524 b74e6b616c；S-47 行与 #2531 会互相冲突，后落的我解）。等待器 = 新后台任务，盯 47069372198 47070185771 47070936592 47072635550 47079539318 47080750899 47081027041 47081131513 47081203930 + #2513/#2531 检查。
- 10:15 追加：组 13c = integration/113-fs-batch-13c（#2528 b792ff4389；X 本机 21 个文件逐个绿，三条疑似回归定为非回归我认可；surface-installation 真改动我看过）。等待器 bdo32vu3u 没盯它，重启时加上。
- 10:20 追加：A 复看 #2529 增量：④ 附件必改（删 existing 后，同字节重附 + 读取被取消会 forget 条上已有附件）；已回 U，组 17（47079539318，未开始）已停已删。U 修后 A 只看这一处 + 重建合组。

## 10:20 UTC（date -u 核过约 10:15）——压缩后先读这一节
- **关键发现**：批 PR #2531 与 #2513（principal）在 tests/inbox-prepared-pages.test.ts 有真冲突；CONTRACT-CHANGES.md 反而不冲突（两处插入点隔了 7 行）。结论：#2513 是大合同改动，必须先落；落后所有在途 PR 都要 merge main、补 principal（类型必填，.mjs 夹具与 as 强转处只会在运行时炸）。
- **落地方案（我定，待告用户）**：① #2513 CI 绿即入队、先落。② 落后通知各线同步 main；同步时 CONTRACT-CHANGES 的登记条目接在「本线上一条登记」后面，不接文件末尾（不同线不同位置就不互相冲突，不用改门禁）。③ 各线同步后的头，凡之前各自全量已绿的，我合成一个集成分支再跑一轮完整测试（验证 main+#2513+全部），绿了一起入队。当前在跑的各组照跑，用来收各 PR 自己的红。
- #2531（7b 三个 PR）等 #2513 落后由 B1 接手 batch 分支 merge main 解 inbox 用例冲突，再进 ③。它现在的 CI 与定向轮 47080750899 只当参考。
- 组 14 跑完：只红 RAC-576 一片（#2522 已用一行登记修好，头 99d784748c）；组 14 分支已删。#2522 进 ③。
- #2509（5b 只红 VUX-05，视为过）、#2487（等 N 改排版）进 ③。
- 组 17 已停（#2529 等 U 修附件回归）。
- X-2a 第二版 + C7 的 X 一半：已请方向审阅看形状；Linux 非发行平台我已确认；「外装插件声明后宿主替它在本机起程序（terminal / localTools / 本机 MCP / CLI）」是放宽安全边界 → 本轮弹窗问用户（唯一一问）。登记文档拆小文件（要改门禁读法）先不问，用「不同位置」办法顶着。
- 在跑：8b 47070936592（43 绿）、16 47072635550、18 47081027041、11b 47081131513、10b 47081203930、13c 47081936495、定向 47080750899。等待器 = 新后台任务（盯这七个 + #2513/#2531 检查）。
- 10:25 用户弹窗答复：外来插件在本机起程序（终端、本机工具、本机 MCP / CLI）「可以，同自带插件一套规则」，确认单单列。已记 memory 第 12 条；待写进规范 §5.9（下一个文档 PR）；已通知 X、N、方向审阅。

## 10:35 UTC（date -u 核过约 10:20）
- **join 终态裁定（我定，非用户原话，已发 X、S；待告用户）**：平台服务加入插件事务一律同一种机制——权威行写在插件自己库的 molis_* 表、随插件事务提交；宿主提交后派生可重建索引；不做两步提交。overview 与 attention 条目向主人读；attention 的本人处理状态与同步流水触发器仍是平台记录；scheduler、contextLedger 用提交后派生的中央索引；artifacts.join 同一种投影。原语归 S 第 20 项；X-2a 不造将来要拆的 join 桥。方向审阅对 X-2a 二版与 C7 X 半页都不挡（笔记 direction-review-x-2a-v2-and-c7-1203.md）。X 改成第三版回我即可开 X-2a 实现；S 回终态是否一致、每项 PR 时间、原语位置、与 X 的先后。
- #2520 新头 89c4beaf27（只多 tests/document-plugins-error-model.test.ts）→ 组 15b = integration/113-fs-batch-15b。B2 的三条保存路由合并方案（G6）随后单独发，版本核对先不删。
- CI 排队很深：16、18、11b、10b、13c 都在排队；8b 56 绿。
- 10:40 文档 PR #2532（分支 docs/113-coordinator-rulings-1203d，工作树 113-coordinator-rulings）：§5.9 第 69 条 + 统筹口径（三）。检查绿即入队（纯文档）。join 终态与方向审阅结果已在 10:40 的回复里告知用户。
- 等待器 = 脚本 scratchpad/waiter.sh "<runs>" "<prs>" "<queued>"（会话 scratchpad 目录），当前任务 bvbqap3pj：八轮（8b 47070936592、16 47072635550、定向 47080750899、18 47081027041、11b 47081131513、10b 47081203930、13c 47081936495、15b 47084534338）+ #2513 检查 + #2468/#2508 出队。下次重启把 #2532 加进 prs。

## 10:50 UTC 左右（压缩后先读这一节）
- **组 17b** = integration/113-fs-batch-17b run 47085506008（#2529 2e5784b8a9）；已请 A 复看附件那一处（不等结论先跑）。U 报的并发问题排进 U 后续小修 PR。
- **B2 保存合并方案**（笔记 b2-merge-on-save-plan-1203.md）认可、改三处：放 SDK（C 合审）；dataset 按格合并、不做副本；题/页「两边都改留副本」待用户弹窗，做成策略参数 keep_both / mine，副本标记存字段不拼标题。另：rollback/整表替换也盖章、update 可带 read_version、盖章字段不进摘要输出。
- **X-2a ①** 已准开工（§8.2 两步：① 沙箱那一路换 ExtensionHost，不等 S；② 内置全搬，排 S1～S3+S1′ 后）。安全评审用 Opus high；确认单文案截图先发我。
- **S 第 20 项 v5** 认可：S1 12-05、S1′ 12-05～06、S2 12-06、S3 12-08；原语 packages/storage/src/library-commit.ts + derived-index.ts；S1 单独跑全量。
- **N**：#2487 d66f288619 沿用 5b 结果进合并轮（入队前核增量只有 public-https.ts 排版）；#2500 自己 Gates/Source 红（connector-mcp-pool.ts:62 Error 子类）等新头，PTY Ctrl-C 判无关；ASC-07 N 单开小 PR。C7 合稿方向审阅五处（笔记 direction-review-c7-merged-1203.md）我定 1～4，等第二版；5 弹窗。
- **本轮弹窗两问**：① 已登录的账号连接能不能由本人指给别的插件用（S-104 字面会变；推荐可以）；② 题/页两边都改时留两版还是以本人为准。
- 11:10 左右：用户弹窗两答——① 已登录账号可给别的插件用、但要本人点一次（规范第 70 条，改 S-104 字面）；② 题/页两边都改留两版（第 71 条）。已记 memory 13、14，写进 #2532（头 54793836e3），已通知 N、X、B2。
- #2531 定向轮 47080750899 绿。组 16（#2479）只红 VUX-05（同一标本，第三次）→ 视为过，进 ③；已催 T 提前定位根因。
- 等待器 bjstzebwd：8b、16、18、11b、10b、13c、15b 47084534338、17b 47085506008 + #2513/#2532 检查 + #2468/#2508 出队。
- 10:55（date -u 核过）：CI 被我的九轮全量占满，合并队列 #2468/#2508 的 CI 自 09:39 排队未开跑。已在收尾框问用户「停掉还没开跑的三轮（13c、15b、17b）让合并先走？」——用户没答前不停。**#2513 落地前不再新开全量轮。**
- #2520 又推新头 e070b4ce54（比 89c4beaf27 只多 tests/editor-control-names.e2e.test.ts、tests/images-service.test.ts）；15b 仍在旧头上，不重建，绿后对这两个文件补一轮定向。
- 新 PR：#2521（B2 G4）、#2533（B2 G6）、#2534（N ASC-07）、#2500 新头 2e73ea1345——都等 #2513 落后再排测试。
- #2530 是用户自己的路线图文档 PR（决定 79 + 后 113 矛盾审计，58 个文档）：与 #2532 不冲突，与 #2519 冲突（十个批次文件）；其中把 D-01 预设改成 Pages + Todo + Jelly（决定 76 ⑪）、废除跨项目复制记忆（决定 76 ③）——U 线预设卡片要跟。CI 完了我审 113 相关部分再入队。
- #2532 新头 54793836e3 的检查还没排上，等待器已改成「检查数 ≥5 且无 pending」才算定。
- A 线复看 #2529 必改④（2e5784b8a9）：过。#2529 评审齐，只等 17b 全量。并发问题交 U 后续小修 PR（修法：letGo 只在没有其它未完成提供或条上引用时才放，或延到本轮 offer 链空了再判）。
- #2534（N ASC-07）只读评审子代理在跑。

## 11:00 UTC（date -u 核过约 10:55）——压缩后先读这一节
- **#2468 已合入**（main ab383eae43）；#2508 在队列 pos 1。**#2513 又冲突**（tests/plugin-studio-build.test.ts），已让 C merge main 并补 #2468 新代码的 principal；新头检查绿即入队，不重跑全量。#2513 落地前不放别的 PR 入队、不新开全量轮（替换同一个 PR 的轮除外）。
- **组 15b 已停（旧头已知会红，属用不上）并删分支**；改建 **组 15c** = integration/113-fs-batch-15c run 47090599338 = #2533 b2e585e6c6（已含 #2520 e070b4ce54 + #2521 c578429c13），三者同一结果。
- 评审：#2534（N ASC-07）过，无必改；#2521（G4，Sonnet high）、#2533 G6 三个提交（Sonnet xhigh）两个只读评审在跑。#2529 A 复看过。
- **X-2a §9 甲照准**：① = 新安装格式（K2 构建输出）+ ExtensionHost、旧沙箱包格式同 PR 删；条件：先出「拒绝对照表」给我看再删、与 K/U 确认、Opus high 安全评审、单独一轮全量。resolveLocalExecutable 倾向放 runtime-host（等 X 无异议）。
- **C7 合稿定稿**（N 牵头，选 A 已写定）；N 下一步 N-f。#2500 新头 2e73ea1345 等 #2513 落后同步再建组。
- U 小修在本地分支 claude/113-u-small-fixes（8cd54fc7f5，基于 #2529），等 #2529 进 main 后开 PR；agent-host 部分 A 审。
- 等待器：8b 47070936592、16 47072635550、18 47081027041、11b 47081131513、10b 47081203930、13c 47081936495、15c 47090599338、17b 47085506008 + #2513/#2532 检查 + #2508 出队。
- 收尾框里问用户「停掉还没开跑的三轮让合并先走？」仍未答（15b 已因用不上自行停掉，13c 已开跑 8 片）。
- #2534 新头 cc58bc5960（只改注释与 PR 描述，评审建议已收）。N 在 #2500 分支上叠做 D5-01 第 2 刀（resolveLocalExecutable 放 runtime-host、并 D5-04），#2500 合入后改 base 开 PR，再接 N-f——我没反对（符合「提前并行、叠在 PR 分支上」）。
- 10:57：**组 8b 全绿**（run 47070936592：#2511 1102b7b036 含 #2499 11e845d5bf）→ 进 ③。**组 16 只红 VUX-05**（run 47072635550：#2479 f03d51eb75）→ 视为过，进 ③。两个分支已删。
- ③ 候选现有：#2531（B1 批）、#2522、#2509、#2487 d66f288619、#2511+#2499、#2479；#2534 cc58bc5960（评审过，未测全量，进 ③ 合轮时一起测）。
- 等待器不再盯 #2513 检查（旧头会误报），等 C 报新头。
- **#2521（G4）评审**：三处必改已退 B2（Pages runAi 第二处 editRev 检查丢候选；灵光 list/search 带全文无兜底；todo organize 存中文 note）。B2 改完一次推齐 → 重建 15d。#2533（G6）评审未回。
- **X-2a 30 秒沉默上限裁定（非用户原话，待告用户、待写规范 L5 表新行——下一个文档 PR，不再推 #2532）**：只对「宿主线程同步阻塞等插件回答」算物理底线（到点停 worker、回滚、零写入、如实提示、懒重启）；异步动作总时长、持事务不设墙钟；多插件不连带。X 本地提交 d3ebade913（ExtensionHost 本体 + 同步库桥），②开工卡 x-2a-step2-start-card-1203.md 待我看。X 会话在跑、消息能送达（有延迟）。
- **N D5-01 第 2 刀裁定（非用户原话，依据规范 C-06 原文；待告用户）**：注入拦截名单选「推荐」（C-06 点名的 + 同类启动钩子精确名，判据「不经程序要求、一启动就执行或加载指定代码」）；resolveLocalExecutable 在第 2 刀落 runtime-host。条件：各使用方基础环境不比今天宽（MCP 不继承登录环境）、每名一条拒绝断言、PR 派 Opus high 评审。笔记 n-line-d501-cut2-endstate-1203.md。
- **#2513 新头 479f8ad10c**（merge main ab383eae43；手工解的只有 tests/plugin-studio-build.test.ts，3+/7−，我核过 remerge-diff）；0 未解决评审线；检查刚开始排。**检查绿 → 评论 + 入队（不重跑全量）**。等待器盯 #2513/#2532 检查（≥5 项且无 pending）+ 六轮 + #2508。
- 11:06：**组 18 全绿**（run 47081027041：#2486 979030db12 诊断头）→ 之前分片 15 的红没复现；已问 C 诊断代码去留；#2486 与 main 冲突，等 #2513 落后同步进 ③。分支已删。10b 62 绿只差汇总。
- #2486：分片 15 的红 = issue-home-locale 焦点交接在 CI 无头 Chrome 偶发落空（非本 PR；11-29 run 46224271915 同样红过）。我让 C 保留失败时的诊断输出（加顶层 hasFocus），不撤；根因归 T 线跟进（和 VUX-05 一起，下次给 T 发消息时带上）。#2513 落后 C 同步 main 再报头号。
- **#2533（G6）评审：必改六处已退 B2**。口径扩大（我定，非用户原话，待告用户、待写规范）：所有「整份写回」的保存路由（Pages 整页、jelly note/category.save、todo notes、ppt replace，加原来的 dataset/ppt/form）在不丢内容的替代办法落地前不删版本核对；B2 列全表、终态并进保存合并方案（块走条目合并、单段文字另提方案）。另：说明文字与行为对齐、schedule recover 带被审阅那次的标识、work-brief fix 事务内重读、jelly 撤销加未改动保护、零死代码清理。B2 连同 #2521 三处一次推齐 → 重建 15d。组 15c 结果只作参考。

## 11:45 UTC（date -u 核过约 11:40）——压缩后先读这一节（取代此前「#2513 先落」的方案）
- **用户 11:20 说「合并队列比较卡，先处理存量 PR 的合并」**。查明：队列 CI 只差 Verify，等不到机器（被我的全量轮占着）。我停了 15c、17b（都已红、用不上），删了 8b/16/18/10b/11b/15c/17b 分支。
- **新顺序（我定，已告各线）：存量先落 → #2513 最后同步一次**（C 统一补 principal、解 inbox-prepared-pages 与 #2531 的冲突，之后 #2513 新头单独跑一轮全量再入队）。各线不用为 principal 各自同步。
- **已合入**：#2468、#2508、#2532（main 59a9d1fd7a）。
- **队列里（按序）**：#2487、#2531（B1 批；落后关 #2475/#2514/#2523 指向它）、#2499、#2518、#2530（用户的文档 PR，自己进的队）。#2511 因 #2499 压缩后 S-web-sessions.md 同行冲突被我出队 → 等 #2499 落、T merge main 推新头 → 直接入队。
- **第二波批量分支** integration/113-fs-wave2（头 1fccad913d）= main + 第一波各 PR 头（本地 merge 模拟）+ #2524 b74e6b616c + #2522 99d784748c + #2509 e20d04b6dd + #2486 979030db12；我解的只有 CONTRACT-CHANGES.md（keepboth.py，核过无丢无重）与 S-47.md（rowmerge.py 按条款三方合并）；security-invariants-doc 11/11。全量 run **47096373595**。绿 + 第一波落地后：merge origin/main（应无冲突）→ 推 batch/113-wave2-hub → 开批量 PR → 检查绿入队 → 关 #2524/#2522/#2509/#2486 指向它。第一波模拟树头记在 scratchpad/wave1-tree.txt。
- **等各线**：S #2479（四处代码冲突，merge main 后我补一轮全量）；P #2501/#2526（11b 全量绿，但 PR 检查红：#2501 Security invariants (macOS)+Verify，#2526 Gates/contracts+Verify）；U #2529（fill-message VUX-40 复数词条真红）；B2 #2521+#2533 评审必改后推齐；N #2534（评审过未测）、#2500（等这批落完同步）；13c（#2528）run 47081936495 还在跑。
- 工具：scratchpad/waiter.sh、keepboth.py、rowmerge.py、build-wave2.sh（bash 跑，别在 zsh 里 for f in $U）。
- 注意：对检查未齐的 PR 执行 gh pr merge 会变成「就绪后自动入队」（#2532 就是这样进的队）——以后只在检查齐了再执行。

## 12:27 UTC（12-03，压缩后先读这一节）
- main = 5039303821。第一波五个（#2487、#2531、#2499、#2518、#2530）全落；#2475/#2514/#2523 已关。
- **第二波批量 PR #2537**（batch/113-wave2-hub，头 ac6dea1763）= main + #2511（99490f49a7）+ #2522 + #2509 + #2486 + 门禁修（merge:regenerate 重生 plugin-sdk 快照；#2522 三处一行多语句拆行）。**#2524 已拿出**（pluginFrame 950270 > 950000，超 270 B；门禁不许 PR 里调上限，交 U 减字节单独落）。完整测试：含 #2524 的旧树 47096373595 全绿；新树 integration/113-fs-wave2b run 47105297880 在跑。等它绿 + #2537 PR 检查绿 → 评论 + 入队 → 落地后关 #2511/#2522/#2509/#2486，删 integration/113-fs-wave2b。
- **#2501 已入队**（e3ee6265a3）。**#2526**（d291ba5902）与 #2486 在 tests/functions-version-contract.test.ts AIC-01 语义相撞（D-29 去掉 version_required vs workflow 删除类先拒）：等 #2537 落 → P merge main → 我补一轮完整测试 → 入队。
- #2537 落地后要通知：C（#2513 一次 merge main → 单独完整测试）、P（#2526）、N（#2534/#2500 各 merge main → 合组测）、X（#2528 解冲突 + Gates/contracts）、U（#2529 96270ebc42 排测试；#2524 减字节）。S #2479 仍 DIRTY 等 S。B2 #2521/#2533（新头 05863983b7）仍 DIRTY。#2497、#2517、#2519 DIRTY。
- 用户第七轮弹窗（12-03）：不设 SQL 强停（承诺记「能中断失控查询」为后续能力）、接受同环境插件代码互读——memory 15、16 已记，已发 X；**还没写进规范**（下一个文档 PR：第 72、73 条 + 口径四，分支从 origin/main 新开 docs/113-coordinator-rulings-1203e）。
- T 在跑 5 轮 probe-truncation-tip 探测（VUX-05），已提醒别超两三轮。
- 等待器：br745rv7t（47105297880 + #2501 出队）。
- 教训：DIRTY 的 PR 头没有任何 PR 检查——合组前要看每个 PR 的 Gates 是否在最终头上跑过；合 main 后必跑 pnpm merge:regenerate；合组后体积预算要按合起来算。
- 12:40 追加：**第三组** integration/113-fs-wave3（c2be6fd526）= #2537 树 ac6dea1763 + #2529 96270ebc42 + #2534 cc58bc5960 + #2500 2e73ea1345 + #2479 6be9945ccb（113.md 两行我按条款合），run 47106033514。绿了以后：各 PR 在 #2537 落地后 merge main（#2479 要解 113.md，S 已通知；其余三个与批量树无冲突），核最终头 PR 检查（含 page-budgets 合起来的数）→ 入队。
- 文档 PR **#2539**（docs/113-coordinator-rulings-1203e，d3204b4ba9）：第 72、73 条 + 口径（四）+ 批次页记「能中断失控查询」。检查绿了入队。
- 下次弹窗候选追加：A 线报上游 Prologue rc.4 缺陷（keepFinished:0 的板上，等待盯着的已完成步骤被清掉，等待看不到成功；Work 换包 PR 已绕过 `goOnAfter`）——要不要让上游修（规范写了「上游到此不再为本批开 PR」，再开要用户同意）。
- T 记的 coding-batch33-reconcile 两次红（frozen_model 多出 drifted-default-model）可能是产品缺陷（子任务重试首轮没用冻结模型），待查；确认是产品缺陷就转 A 线。
- X-2a ② 开工卡已读：前提 = S 的 afterCommit 只在 COMMIT 后跑、molis_* 不进插件自有表且有拒绝用例、S 的 join 全删、#2486 已合。
- 12:50 追加：**用户第八轮弹窗三条**（memory 17～19，规范第 74～76 条，已推 #2539 头 ef37c7d126）：外装带程序插件可装个人空间、装时单独确认（改 S-80）→ 已发 X；单段文字同一行两版都留 → 已发 B2；Prologue 缺陷上游修 → 已发 A、R（上游提交号到了报用户再动 vendor）。「Home 级放行不弹窗」口径已收回。D5 同 UUID 换范围维持拒（我定，已写进第 74 条）。B2 整存路由表认可，Todo 只恢复整字段写回那几条。
- T 误发的 5 轮完整测试 T 自己已取消（only_files 为空的误触发，属用不上的轮）；探测减到 3 轮。事后要告诉用户。
- 12:55 追加：main = 116ffa278c（#2501 已合）。C 复核 #2537 通过。**#2524 新头 18885df777**（U 减字节：播报口只由反馈脚本带，pluginFrame 949214/950000）我审过认可，六处页面两脚本成对已核；定向 run 47107688229（十个文件）+ PR 检查绿 → 入队（旧头 b74e6b616c 完整测试两轮全绿）。让 U 在下个小 PR 补「复制脚本与反馈脚本成对」的断言。等待器：bubctds4l（47105297880、47106033514、#2539 检查）、新的一个（47107688229、#2524 检查）。

## 13:10 UTC（12-03，压缩后先读这一节）
- main = 含 #2501、#2539（文档，第 72～76 条 + 口径四）。**队列**：#2537（第二波批量，ac6dea1763，全量 47105297880 绿）→ #2529 → #2534 → #2500（第三组 47106033514 全绿，c2be6fd526）。
- #2537 落地后要做：关 #2511/#2522/#2509/#2486 并指向它；通知 C（#2513 merge main → 单独全量）、P（#2526 merge main，AIC-01 按「workflow 删除类 unavailable」合 → 我补全量）、X（#2528 解冲突 + Gates/contracts）、S（#2479 解 113.md → PR 检查绿即入队，不补测）、U（#2524 18885df777 解 CONTRACT-CHANGES → PR 检查绿即入队；定向 47107688229 已绿）。S 取完后删 integration/113-fs-wave3。
- **#2540**（T，VUX-05 夹具修，fde14fff15）：diff 已审认可，定向 47109719106 绿，等 PR 检查绿 → 入队。合入后文档 PR 里作废口径（三）「VUX-05 按时间类失败放行」。
- pluginFrame 余量紧：#2537 后 947765，#2524 落后约 949.2k / 950k。已提醒 U。
- B2：等 #2521+#2533 必改推齐（先 merge main）；第 75 条实现并进 claude/b2-merge-save。X：第 74 条已发，删除提交可写 S-80。R/A：第 76 条上游修，提交号到了先报用户再动 vendor。
- 等待器：bec8tshng（#2537 出队 + #2540 检查）、b1qzhh2qu（#2524 检查，旧头，意义不大）。

## 13:50 UTC（12-03，压缩后先读这一节）
- main = 7ab4f8309a（含 #2501、#2539）。**队列**：#2529 → #2534 → #2541（T，BL-182 量法）→ #2540（T，VUX-05 夹具）→ #2537（第二波批量，重新入队）。
- **#2537 第一次被弹出**：队列 CI run 47110290300 的 macOS 作业 Build apps/workbench 卡 42 分钟超时取消（机器卡死，不是测试；叠在它上面的 #2529/#2534 两轮含 macOS 全绿）。13:47 重新入队，头没变 ac6dea1763。
- **#2500 我主动出队**：队列 run 47112118027 Security invariants (5/8) 里 tests/security-invariants-home-storage-host.test.ts 首次+重试都红（homeStorageTree deepStrictEqual）。组 = main(含 #2501)+#2537+#2529+#2534+#2500；#2534 组绿；第三组全量（基点无 #2501、带 #2479）绿 → 嫌疑 #2500×#2501。N 在查（本地合 main 复现），修好后新头要测再入队。
- #2537 落地后的通知清单不变（C #2513、P #2526、X #2528、S #2479、U #2524）；关 #2511/#2522/#2509/#2486。
- 教训：第三组全量的基点是 #2501 落地前的 main——入队前要看「组测基点之后 main 又落了什么」，碰同一区域的要补测。
- T 自己取消了一轮用不上的 run 47110465318（已告用户）。
- 等待器：#2529、#2537 出队。
- 13:58 追加：**第 74 条（外装带程序插件进个人空间）排在 X-2a ② 与 X-2b 之后，单独一个 PR**（我定，已告用户）；X-2a 里 S-80 只改机制描述、拒绝与用例不动。方案笔记 x-decision74-home-scope-plan-1203.md 待看。下一个文档 PR 把这个排期写进批次页，并作废口径（三）VUX-05 那句（等 #2540 合入）。
- 14:05 追加：main = 27f3e25a11（#2529 已合）。队列：#2534 → #2541 → #2540 → #2537 → #2500（重新入队）。#2500 那次红 = 既有竞态（home-storage-host 第一条用例快照撞 Host 启动后 800ms 的搜索刷新），与 #2500 无关；修复派 T 线（排 issue-home-locale 之前）。我主动出队是误判（付出：#2500 排到队尾）——以后队列里红先看重排后的那轮再动。U 现在可以开小修 PR（#2529 已合）。

## 14:30 UTC（12-03，压缩后先读这一节）
- **main = 0e2704eeb2**。今天已合入：#2468 #2508 #2532 #2487 #2531 #2499 #2518 #2530 #2501 #2539 #2529 #2534 #2541 #2540 #2537（= #2511+#2522+#2509+#2486，四个已关）。
- **队列**：#2500（N，重新入队）→ #2543（T，home-storage-host 竞态修，只动测试）。
- **已通知同步、等新头**：C #2513（merge main → 我单独跑全量 → 入队）；P #2526（AIC-01 语义合 → 我补全量）；X #2528（解冲突 + contracts → 视增量）、X-2a 可推；S #2479（解 113.md + 本机重跑 5 个定向文件 → PR 检查绿即入队）；U #2524（解 CONTRACT-CHANGES → PR 检查绿即入队）、小修 PR 可开。
- B2 #2521/#2533 等必改推齐；A 换包等 R 上游第 76 条那一刀（提交号先报用户）；K、#2497、#2517、#2519 待跟。
- 下一个文档 PR：批次页写第 74 条排期（X-2a ② 与 X-2b 之后单独 PR）；作废口径（三）VUX-05 那句（#2540 已合）；合组教训（组测基点之后 main 新落的要看）。
- X 第 74 条方案第 5 点（Home 级插件统一可卸载）未放行，等 X 的表。
- integration/113-fs-wave3 等 S 取完 113.md 再删。等待器：无（下一步等各线回报；可挂 #2500/#2543 出队）。
- 14:45 追加：main = 4c7dc51593（#2500 已合）。队列：#2543（T）→ #2542（K，产物改名 .mjs，定向 47126893247 绿）。**第四组** integration/113-fs-wave4（eb659b00b7 = main 4c7dc51593 + #2526 afce8d300e），run 47129639764；绿 + #2526 PR 检查绿 → 入队，然后删分支。C：#2513 本机先合、等 #2500/#2543 落了再合一次后推。等待器：b6hnwdrzc（#2543/#2542 出队）、新的一个（47129639764 + #2526 检查）。未处理：#2536（A 换包，DIRTY+Gates/Source 红）、#2538（B2 merge-save，叠 G6）。
- 14:55 追加：#2524 新头 7ed13e1b45（只多 merge，pluginFrame 949111）→ PR 检查绿即入队（等待器 bnfr1xpxd）。**#2544**（U 小修，3218cd9db0：附件并发放手 keep/letGo 持有计数、AUT-06 情境栏同值不关详情、AGENT_TEXT_MATERIAL_CHARS 编译期核对、两条守卫）diff 我审过认可，A 合审 agent-host 与附件并发两处。**第五组** integration/113-fs-wave5（0b1d769217 = main 4c7dc51593 + #2524 7ed13e1b45 + #2544 3218cd9db0），run 47130481495；绿 + #2544 PR 检查绿 + A 无异议 → 入队。第四组 47129639764（#2526）在跑。
- 15:05 追加：**用户第九轮弹窗**（memory 20）：文字材料上限——用户原话「去掉Prologue对这个数的约束，只提供配置，Work声明」。→ R：上游把 MAX_UNTRUSTED_CHARS 改成运行时配置（随第 76 条同一刀）；A：换包时由 Work 传入 AGENT_TEXT_MATERIAL_CHARS、删 #2544 加的编译期核对。**待写进规范第 77 条**（下个文档 PR）。A 复看 #2544：附件并发放手没问题（只可能多留孤行，安全方向）；编译期核对现在能编过，#2544 照常落。

## 15:20 UTC（12-03）
- main = 344336fcad，#2543、#2542 已合入。
- 顺序改了：#2513（c97cbaaead）先落——第六组 integration/113-fs-wave6 run 47131763607（排队中）；#2526（第四组 47129639764）与 #2479 等 #2513 落地后各同步一次补 principal，再入队。已通知 C、P、S、N、B2。
- N 线后续小 PR：mcpSessionOwner 改读 principal（#2513 合入后开，P 合审）。
- 第五组 47130481495（#2524+#2544）排队中；#2524 只等 PR 检查。
- #1743 已整理：262,073 → 142,087 字节；脚本 scratchpad/tidy1743.py + patch1743.py + verify1743.py；旧版备份在 side-session-notes/…/1743-body-before-tidy-1203.md；加了「怎么用」第 7 条。
- 上游 #237：盯着的步骤不裁已审过；R 还要把「上限改配置」推进同一 PR，推齐后审增量、合、提交号先报用户。
- B2 §6 两点已按其写法定（单行字段另存 other_*；无读到文字时以共同行作底）——待告诉用户（非用户原话）。
- 待写文档 PR：第 77 条等（见摘要第 3 节），加上 B2 这两点、#2513 先落的顺序。

## 15:50 UTC（12-03）
- 上游 #237 已合：73e69c1e91。用户弹窗确认换包具名提交 = 73e69c1e91（memory 第 21 条）。等上游 main Quality 绿 + R 的「#235 对 Work 的影响」笔记，A 才动 vendor（#2536）。
- #2524 已入队（15:40）。#2479 检查绿，等 #2513。S1 两点已放行（判据代替 molis_* 名单；概览索引当派生索引首个使用者）。
- 文档 PR 待写：第 77 条 + 换包具名提交 73e69c1e91 + B2 两点 + S1 两点 + #2513 先落顺序。

## 17:10 UTC（12-03）
- main = 0e65c34123（#2513 W1-e principal 已合入）。今天其后合入：#2524 ba4371695a、#2547 3930bae5db（第 77、78 条+口径五）、#2544 225679705b、#2513。integration wave3～6 已全删。
- 已通知同步补 principal、等新头：P #2526（PR 检查绿即入队；第四组只红 AUT-06 偶发，单跑 47137239853 绿）、S #2479（PR 检查绿即入队）、X #2528（9 处冲突，新头单独全量）、N #2535（Opus 评审五条必须改 + 同步 → 全量）+ mcpSessionOwner 小 PR（P 合审）、A #2536（换包 73e69c1e91，前提已满足；清单 r-line-235-impact-on-work-swap-1203.md；1.7/1.8/1.9/记忆导出字段若命中要停下报我问用户）、B2 #2521/#2533/#2520。
- C：W1-f 方案（排 #2528 之后）；G 线重开先列门禁处置表，改门禁/CI 的逐项问用户。
- T：在查 AUT-06 偶发（probe runs t-line/probe-aut06-1..3）。
- #1743 的 113 行待更新（#2513、#2524、#2544 已合入）。
- 换包后用户可感知的变化已口头告知（.env 新建被拒、拒答显示失败、对账增多、不能回退）。

## 16:25 UTC（12-03）
- 用户弹窗答 BLIND-20 两项（memory 22、23）：xlsx/pptx 本批不做记后续；图片不限张数只看合计 25 MB。待写规范第 79、80 条（下一个文档 PR，连同 113 批次页「后续能力」一行）。已派 U 线（A 线合审宿主侧）。
- #1743 的 113 行已更新到 #2513 合入后的状态。
- 仍攒着的弹窗：整项目复制回执上限（缺上下文，先查）；同 UUID 换包旧授权沿用（X-6）；自带个人空间插件可否卸载（等 X 表）；登记文档一条一个文件（改门禁读法）；G 线门禁处置表（等 C）。

## 17:40 UTC（12-03）
- main = d0589fefc4：#2526（090c29688e）、#2479（d0589fefc4）已合入。#2548（第 79、80 条 + 口径六）在队列。
- 用户新答四项（记忆 popup-decisions 24～27）：删预算红线；删三道主人文件锁；连带删自测；C-09 第三例外（起步被拒只改状态）。→ **待写规范第 81～84 条**（#2548 落地后从 main 开 docs/113-coordinator-rulings-1203h），并改 #1743 的 113 各行（#2526/#2479 已合入）。
- 已答复：U（BLIND-20：不新增合计上限、Coding 一并去）；C（W1-f 认可 + §10 三问 + 四条要求；G 线三个 PR 放行：PR1=GB、PR2=决定①+历史扫描+通用包完整性+三道文件锁、PR3=数字锁，各自全量、不合组）；T（AUT-06 修复可开 PR，only_files×3 后入队；page.click 加固单开 PR 单独全量）；方向审阅（请审 W1-f 方案与 G 表）。
- #2536（A 换包，头 db54ca0746）Opus 评审：无必须改。已转 A 七点：同步 main（与 #2479 冲突 observation-agent-runs.test.ts）；refusalOnly 收紧到「一步一次」+ AGENTS.md 三例外；跨对话板写入请答复（我的口径：模型只写本对话板和项目常驻板）；MEM-40-I2；queuedCell/release/ended；断言净减清单（T 合审）；小修。新头到 → 我单独全量。
- #2497 新头 3da08cfcef：Security invariants (macOS 2/2) 红，等 T。
- 等新头：X #2528、N #2535、B2 #2521/#2533/#2520/#2538、U BLIND-20、T AUT-06、C G 线三 PR + W1-f。

## 21:55 UTC（12-03）
- main = 64052cec5b（#2548 已合入）。文档 PR #2556（第 81～84 条 + 口径七）已开，检查绿即入队。
- **在跑的完整测试**：x2528 = main+#2528 f0efbc44af → run 47209529682；b2g = main+#2521 953796cc0b+#2520 c7f58efe5b+#2533 fec9ea5a6b → run 47209529899；nu = main+#2535 fedecbe4d3（只这一个；113.md 冲突我两边留）→ run 47209528425。#2552（AUT-06，531a13865f）only_files 顺序跑三次（同分支并发会互相取消），脚本 seq-aut06.sh。
- 绿了以后：#2528 → 核 PR 检查 → 入队 → 通知 X（X-2a 同步开 PR）、C（W1-f 窗口可开）。B2 三个 → 核 PR 描述补的断言说明、线程清零 → 入队（顺序 #2521、#2520、#2533）。#2535 → **先看 Opus 复核（由拒变放清单，JAVA_HOME 要恢复成拒）**，N 改完推新头后这一轮作废重跑；其后 #2551 同步（P 合审）。
- 排队等槽的完整测试：#2550（U，等 ①③ 新头 + C/A/B1 合审 + 我审文案）；#2554（S1，PR 检查红三项，等 S 修）；G 线 #2549 → #2555 → #2553（各自单独、转正式后）；#2536（A，等评审七点 + 同步）；W1-f §3 先行 PR。
- 攒着的弹窗候选：JAVA_HOME 这类「只选运行时位置」的变量要不要放行（等复核清单）；#2536 跨对话板写入若 A 说是有意设计；X-2a 对照表里找不到依据的由拒变放；整项目复制的回执上限；登记文档一条一个文件。
- 已定（非用户原话，口径七已写）：X-2a 角色材料选 A；W1-f 记录修订号 + §3 先行 PR；page.click 加固；#2497 先画像对比再派 P。

## 23:10 UTC（12-03）
- 用户新答（记忆 28～30，规范第 85～87 条已追加进 #2556，标题改「第 81～87 条」）：终端带登录环境；MCP 启动变量保持按族拒；三个行为测试进产品子集。#2556 检查绿即入队。
- **AGENTS.md 预算红线两处**：C 线被自动审批拦，已报用户（用户本人改或到 C 会话放行）；A 线改「两个例外→三个」可能同样被拦。我不代改、不转别线。
- 完整测试：x2528 run 47209529682 在跑；b2g run 47209529899 已两文件确定性红（todo-assistant.e2e SQLite 参数 3；schedule-operations 三条），已转 B2，等它跑完拿全清单；g1（#2549 旧头 9bccf2a07e）run 47210605630 在跑，C 改评审意见后新头重跑。nu 已取消（#2535 由拒变放，N 在按第 85、86 条恢复）。
- #2535：N 要改完（恢复 MCP 按族拒 + 终端登录环境不套 C-06 + 测试恢复 main 断言 + 各入口相对 main 的集合表）→ 新头 → 我重起全量 + 复核只看增量。其后 #2551（P 合审，与 #2535 冲突 security-invariants-local-mcp.test.ts）。
- #2550（U，a7238a9b69）：等三件——128 MiB 是不是 Home 级累计（可能要再问用户）、B1 指出的 Coding 提示映射、C/A 合审。
- G 线：#2549 五点、#2553 五点（其中第 3 点挡入队：三类形状扫描变异要 T 指到行为用例）、#2555 无必须改。落地顺序 #2549 → #2555 → #2553，冲突解法已发 C。
- #2552 AUT-06 顺序三跑中（seq-aut06.sh，后台 bc6cjfx6j）。#2554 S1 等 S 修 PR 检查三项红。#2536 等 A。#2497 等 T 画像对比。

## 00:40 UTC（12-04）
- 已入队：#2528（X，全量 run 47209529682 绿）、#2552（AUT-06）、#2556（第 81～87 条）。落地后：通知 X（X-2a 同步开 PR）、C（W1-f 窗口可开、§3 先行 PR）；改 #1743 各行。
- 用户新答：资源池调到 512 MiB 并修归还（记忆 31）→ **待写规范第 88 条**（下个文档 PR docs/113-coordinator-rulings-1203i），连同更正第 80 条里「上游物理上限 50 张、合计约 128 MiB」的说法。
- #2536（A，206493ec11）：全量 run 47214542375 在跑；增量复核「可以合」；四条补强做成紧跟的小 PR（不再推 #2536）；等 T 合审断言净减五份 → 入队。入队前核 AGENTS.md 只改了 C-09 一句（复核已确认）。
- B2 合组红六个文件（todo-assistant.e2e、schedule-operations、workflows-stop-effects、form-actions.e2e、contextual-create、page-interaction-flow.e2e），已转 B2；分支 integration/113-fs-b2g 待删。
- #2554（S1）评审必须先改三条（删插件到期项、两套调度/文档不符、每次启动全量重建），已转 S；可能收小范围。
- #2550（U）：只改「合计已满」一句 + 描述；与 #2558 合组测；等 C、A 合审。池子归 A 新 PR。
- G 线：#2549 等新头（五点）；#2553 等 T 指行为用例 + 五点；#2555 无必须改。#2535 等 N 新头。#2551 排 #2535 后。#2497 等 T 画像对比。

## 22:50 UTC（12-03，压缩后第一段）
- 队列：#2528、#2552、#2556 AWAITING_CHECKS（22:23 重新入列）。
- 换包 #2536（206493ec11）run 47214542375：5 个文件确定性红（prologue-node-start-order RT-1/2、memory-agent-runs 晚到回执、w5-14 SKILL_TOOLS 多 board-open/plan/revise、input-receipts-client RCPT-348、goals-page-golden 16 个金样少 119 字符）→ 已退 A，run 让它跑完收齐清单；A 要一次推齐，再起单独一轮。
- G：#2549 fed826cb06 → integration/113-fs-g1 run 47218200460（单独）。#2555 让 C 现在叠到 #2549 头上、回新头后起自己一轮。#2553 306e328535 等 T 线 t-line/113-mgmt-door-mutations 合入并填映射表。#2557（f16e742c77，纯文档，用户在 C 会话里答「Yes, remove it」）#2549 落地后改指 main、入队。
- U：#2550 8d90aec499 + #2558 1e0c69a2a1 → integration/113-fs-u run 47218673722；合同/宿主侧我已审认可（替 C、A）。
- 用户弹窗（记忆第 32、33 条，待写第 89、90 条）：外装插件自己挑模型=不保留；联网读网页=不分范围（没选推荐）。已回 X。X 第 3 件（集成包确认单那行）按 X 推荐，统筹定：撤，C7 波 3 出口前带回。
- #2497 IUI-07：既有热点，派 P 做可用性缓存（先出方案）；T 等 P 合入后重跑 Mac 两片。【未告知用户，下次汇报说，非用户原话】
- 待写文档 PR 1203i：第 88（512 MiB+归还）、89、90 条；更正第 80 条；口径（八）：#2497 派 P、X 第 3 件、Artifacts 表名归 S、B2 原则、S1 三条。

## 23:40 UTC（12-03）
- main = e213e83179（#2528 1585f30300、#2552 f2a5d264fe、#2556 e213e83179 合入）。#1743 已更新。已通知 X（同步、开 X-2a PR）、C（W1-f 窗口开，X-2a 先落）。
- 文档 PR #2560（docs/113-coordinator-rulings-1203i）：第 88～90 条 + 口径（八）+ 更正第 80 条与 969 行；检查绿即入队。
- 完整测试在跑：g1 47218200460（#2549 fed826cb06）、g3 47219851568（#2555 c487b8e1f3，落地态）、u 47218673722（#2550 8d90aec499 + #2558 1e0c69a2a1）、s1 47221392418（#2554 3a905e7684，main e213e83179）。换包 47214542375 红 17 片，两条清单已发 A（A 会话消息排队中，未确认读到）。
- #2535 新头 2de2c0a493：与 main 冲突，让 N 合 main；Opus 复核（后台子代理）在跑；齐了起单独一轮。
- B2：form-actions:176 选 A + 补「题目改了答案对不上要拒」用例；等三个头。
- U：侧栏焦点修法批准（只改 navigation.ts 门槛，先红后绿）。T：#2553 映射 PR t-line/113-mgmt-door-mutations 待开。P：可用性缓存方案待交。
- X：PluginEffects 整套同 PR 删（三条件）；若「换包多要权限」没人守 → 弹窗问「换包后旧授权沿不沿用」。
- 未告知用户的统筹裁定：无（都已在回复里说了）。

## 01:20 UTC（12-04）
- main 9803423b18：#2528 #2552 #2556 #2560 #2558 #2550 #2549 已合入。队列：#2535（N）、#2554（S）、#2564（T，凭 T+U 合组 run 47229664384 的 59/60 单独入队）。
- 完整测试在跑两轮：b2g run 47240528483（g4+g5+g6）、b2m run 47240532768（#2538）。手动 workflow_dispatch 触发（push 没自动起）。
- #2561（U）新用例在 CI 上两次都红，已退回 U 定性。
- #2536（A 换包）：安全增量复核「可以入队」；等 A 合 main（冲突来自 #2550）→ 最终头再单独一轮 → T 的 17 行断言合审 → 入队。复核建议并进 A 的紧跟小 PR。
- #2563（C）新头 ceb799d262，增量复核子代理 acb262c9c498c8bda 在跑；过了再单独起一轮。
- #2555（9aa8c87a2f，merge-only）、#2557（d1344adc0b，纯文档）：等 PR 检查出来后入队（合入 main 的检查当时没起，GitHub 不稳）。
- #2562（P）四件必须改，P 在改。#2553 等 #2564 合入。
- 文档 PR #2566（口径（九））已开，检查绿后入队。
- 弹窗候选不变：资源池 D、换包后旧授权、角色版本连带迁移、来自补充入口、脏库行显示、整项目复制回执上限、登记文档一条一文件。

## 03:10 UTC（12-04）
- main 2fd0a5f7db。今天合入：#2535 #2554 #2564 #2555 #2566 #2557 #2567 #2521。队列：#2520；#2533 因叠层 UNMERGEABLE（等 #2520 合入后 B2 合 main，merge-only 入队）。
- 用户决定：91 存盘内容不占上限（R 上游方案已批、A 第二次换包）；92 缺同意标记有安装记录就恢复（X）；93 切语言重新加载页面（U，待写进规范——下一个文档 PR）。
- #2536：完整测试 63/63 绿（run 47242710533，头 8244d79bed）；但 PR 检查 Gates/contracts 红（测试类型错误增长两处）+ 与 main 冲突两文件。A 修后 merge-only + 定向 run 入队。
- #2538：完整测试 10 片红（清单已发 B2）。#2563：完整测试在跑、已 4 片红；S-89 走 (A) 恢复跨提供方拒绝同号场景；(B) 场景同名并存攒着问用户。
- #2553：单独一轮在跑 run 47252021984。#2551：安全评审过，N 补三处后排完整测试。#2561：定向 run 仍红两例，U 继续定性。
- 弹窗候选：场景同名并存 (B)；现有环境变量名单里像「乙组」的名字与 vcsEnvironment 清 GIT_*（N 第 3 刀方案第七节）；角色版本/来自补充/脏库行/整项目复制回执上限/登记文档一条一文件（旧）。
- 下一个文档 PR 要写：第 93 条；口径（十）：#2564 凭合组轮单独入队、#2567 定向即证据、#2533 先于 #2538 入队的窗口、#2551 委托会话 C-09 口子、N 第 3 刀两组名单、U 焦点按事件、X 确认链守、R 方案四条件、#2563 S-89 走 A、FSS-74 不带红入队。

## 约 03:15 UTC（12-04）
- 文档 PR #2569 已开（第 93 条 + 口径（十）），检查绿后直接入队。
- #2563 完整失败清单（13 片、17 条）已写共享笔记 c-line-2563-full-suite-failures-1204.md 并发 C；等 C 一次修齐。
- #2536 头 c527346cac：定向 run 47254265581 与 PR 检查在跑；#2553 run 47252021984 在跑。
- 弹窗候选不变：两个插件场景同名能否并存；现有环境变量名单「乙组」是否不再剥、vcsEnvironment 清 GIT_*。

## 03:38 UTC（12-04）
- 已合入：#2569 6fc3d9af64、#2553 311f3f25dc、#2570 a27ede6560、#2536 843cbf2e6e（换包）。#1743 已更新。
- 用户 12-04 弹窗三条（第 94～96 条，已随 #2570 合入）：场景同名并存（C，#2563 → ①b → (B)）；沿用本人 6 项 npm 设置、版本管理读本人 Git 配置（N 第 3 刀）。
- #2563 头 2d5033f311：完整测试绿（47256896854）、三轮安全评审过；等 C 合 main（换包后 plugin.txt 快照冲突）推新头 → merge-only 入队。①b 必做四条（三条不变量同名用例 + plugin-action-query:75 错误码）。
- #2533 头 23fbbaa42a 与 main 冲突 test-typecheck-baseline.json，已让 B2 再合；#2538 头 feea305d15 完整测试排在 integration/113-fs-b2m。
- #2568（S 草稿，概览派生索引）已派 Opus 评审 a76e84605296a81b4；PR 检查红三项待定性。S 报 scripts/gates/table-owners.mjs:33 头注释过期——改门禁脚本要先问用户（弹窗候选，低优先）。
- #2561 新头 da44cbf570（setTimeout 写法），等 U 报三轮定向绿。
- 计划：#2563、#2533 merge-only 合入后，在 main 上补跑一轮完整测试兜底（换包后组合未整轮测过）。

## 约 04:40 UTC（12-04）
- 入队：#2572、#2563（d2bbfbadd6）、#2533（5ac949dee8）。完整测试在跑：n（#2551 c4cb1bf403，47262324505）、a2（#2573）、x（#2574 提前找红，47264777757）。
- #2571（A 紧跟小 PR）五件必须改 + F 角色版本待评估（a-line-2571-review-1204.md）；#2573 十一条必须改（a-line-2573-review-1204.md），其中 remove@1 语义不在本 PR 改（若对话从板上拿掉后本就打不开 → 弹窗问用户）。
- #2568（S）七件必须改（s-line-2568-review-1204.md）；dad2d46a97 拿掉后 table-owners.mjs:33 注释不再过期 → 该弹窗候选作废。
- #2574（X-2a）两路 Opus 评审在跑（ab18900c5f4ff284a 安全、a6b972460a6e08a25 正确性）；T 合审四件已转 X；用户同意 Mac 安全测试进 test:security:macos（待写第 97 条）。
- #2538：等 #2533 合入 → B2 合 main + 三处（extract 整份比对、输入规则用例、pinned*Content 挪回内部）→ merge-only + 定向。
- U：切语言 PR 1「账号守卫放行 /api/ui/locale」已拦，等 U 回 (a) 先解锁再存偏好是否可行。#2561 等三轮定向绿。
- 待写文档 PR：第 97 条 + 口径（十一）（#2571/#2573/#2568 的评审必须改、remove@1 裁定、#2551 两处、#2538 三处、①b 必做四条、merge-only 后 main 上补跑一轮完整测试）。
- 计划：#2563、#2533 合入后在 main 上补跑一轮完整测试兜底。

## 约 05:35 UTC（12-04）
- 已合入：#2563、#2533、#2551、#2575。队列：#2576、#2572；#2579（口径十二）等检查。
- 评审过、等完整测试：#2571（run 47271650144）、#2573（run 47270805886）。#2577 九条必须改（U）；#2578 四处必须改（N）；#2574 25 红 + 评审项（X）。
- **弹窗候选（等 X 给文件:行事实，一次问完）**：
  1. 图片插件连「本机、不要账号的生图服务」：统一后要么只给装时同意过「自己联网」的插件放行（对外装是由拒变放）、要么都不许（内置少一个能力）、要么只认本人在连接卡里亲手填的本机地址（要加平台能力）。X 待回 a/b/c 三个事实。
  2. 外装插件的递归查询：拒还是放（待 X 事实）。
  3. 角色条目里不认识的项：整包拒还是忽略（待 X 事实）。
- 我按原则定、已告知用户：N-f 本机 MCP 代装随下载器一起删（spec:962）；停用即中止在执行的动作（排 #2574 后）；Images 账号下拉改嵌平台连接卡（钉只来自本人）。
- 待办：main 兜底完整测试（#2563、#2533 merge-only 入队后）——等名额。

## 约 06:15 UTC（12-04）
- 用户弹窗已答：第 98 条（图片去掉本机无钥服务——没选推荐）、第 99 条（分步写入不设上限）。已发 X、写进 #2579（已入队）。
- 已合入：#2576。队列：#2565（他人）、#2572（第四次入队）、#2579。
- **报给用户、不归本批**：合并组「P1 login」偶发红是 Auth 网页的产品竞态（Auth App.vue 的 checkSession 挂在 focus 上，Google 弹窗登录回来时主页面被换到 /login；CI 固定 Auth 版本 4c80d792）。T 定性见 t-line-p1-login-flake-1204.md。要在 Auth 仓库修或更新固定版本——归 Auth 线。
- 波 3 出口条件追加：#2497 合入且 Mac 两片在含 #2574 的 main 上绿（56 条只在 Mac 跑的用例此前哪里都不跑）。
- #2571 完整测试只红 MEM-35（修复 #2576 已在 main）→ 跑完按「其余全绿」入队；#2573 同。
- 等新头：#2578（N，四处）、#2580（C，五处）、#2577（U，九条 + 9 红）、#2574（X）、#2568（S）、#2562（P）。

## 约 06:20 UTC（12-04）
- 用户弹窗已答：第 100 条（待写进下一份文档 PR，口径十三）——官方集成包只留代码里那份说明，改两处门禁读法（B2 D5-07）。
- 队列：#2565、#2572、#2579、#2573、#2538（与 #2573 在 CONTRACT-CHANGES 冲突，会被退；#2573 合入后 B2 合 main 重入队）。
- #2571 完整测试红 MEM-35 + QEA-78（git-edit-review-history.e2e，疑负载时序）；#2573 合入后 A 合 main，我定向带这两个文件。
- 评审已过等完整测试名额：#2580（12c1d1681b）。在跑：main 兜底 47277749742、#2577 47278708074、#2578 47279160032。
- 等新头：#2577（一处代码+四条用例）、#2578（一条断言）→ 都按「整轮绿 + 增量小 + 定向」入队。
- 下一份文档 PR（口径十三）要记：第 100 条；P1 login 偶发归 Auth；#2580/#2578/#2577 增量评审结论；#2538 冲突处理；QEA-78。

## 12-04 晚 待写口径（十六）（统筹按原则定，均已告知用户）
- #2497 P1-10（Mac 专有，四次红一次）：走诊断草稿 #2592，不本机并发；定性前不入队。S-47 终端用例负载超时交 T。
- #2588 只为 Sync Worker 一项起整轮，该项绿后其余停掉。
- #2574：九条红归类认可；最小窗口 460×560 连接卡点不了是 main 旧问题，本 PR 修；条件：下限 80px 正文 + 标头按钮整块、低于下限不可操作并提示拉大窗口、room 只能往下压、读数据区域卡同样一条；文案认可。
- C7 方案认可：account 放 ConnectorCallControl、自带驱动也拿、credential() 留 N9 删；信任锚随安装记录不用问用户（11-29 去签名裁决）；补三条拒绝（同名服务按平台表、重定向不带凭据、表外服务连接属声明它的安装）。
- B2：schedule 7 天硬删走甲（不删、标已跳过、可重新定时）。
- B1：Risk 迁库方案认可（零迁移、批内库结构清单登记）。
- A：判断规则去双轨取 (c)，调用方集合前后一致、试跑改软提醒，不用问用户；动作 id 改名另开机械 PR；撤销带 id 存回的归属校验；示例项目重建确认保留；⑩ 外观归 U。
- 上游 #238：评审「改完再合」，补 purgeMany 两条拒绝用例；Work 换包要改的池满识别是 5 处。

## 用户决定 第 101 条（2026-12-04 晚，弹窗）
问：上游那一刀已合入，Work 第二次换包换到上游 main 的 16d157178c（相对 73e69c1e91 只多 #238 一个提交），可以换吗？答：「可以换（推荐）」。→ 待写进总规范 §5.9 第 101 条与 113 批次页（下一份文档 PR，连同口径十六）。A 线已开工。

## 用户决定 第 102 条（2026-12-04 弹窗，选项原文「先问我一句（推荐）」）
切换账号或退出登录时，某个插件 10 秒还没把字存完 → 提示「有的字还没存好，切换后会丢」，确定就切换、取消留在原账号。被迫离开（别处退出、登录被收回）不问。由 U 线在 #2598 里落（ASR-04 改写）。此前 main 行为：取消切换并提示「草稿保存未完成，请返回原页面重试」。

## 12-04 晚 待写口径（十七）要点
- #2574：安装单高度不由页面给（区域自己声明 whole），放不下沿用原行为停用并说「窗口太小」；连接卡「密钥去向」一行固定标头；不采用「正文全露出才可按」。Mac 三文件先本机证据，进名单随 #2497。
- #2497：P1-10 = 保存返回后角色晚到（365/852ms），先查谁发起 revoke→enable，再定修产品或修用例；修掉前不入队。
- 插件库路径按 UUID、删 store_name：派 S 线；删两条同名拒绝（结构上不可能）+ 新不变量用例；113.md 补行。
- 第 20 项排法：搬库与自存形态同次落地；顺序 #2568 → UUID 刀 → PR-1 → Coding（UUID 刀后即可）→ Inbox（首个消费者）→ 第 2 步 contextLedger → Goals → 第 3 步 scheduler+notifications（S，B2 合审）→ Feed、Schedule；旧 join 按表逐条写删除 PR。
- 安装号去签名：并进 C 线 W1-f ② 窗口一个 PR；plugin_consents X 写 P 合审；安全评审 M1–M8；「我的技能」等平台固定 UUID 外来包直接拒（我定）；一个 UUID 一个 Home 一份内容（倾向，待 X 核）；跨设备「最后认可摘要」随个人空间同步、内容不同先问（倾向，待 X/S 估，做不动问用户）。同步键 collection_id 作为 UUID 下子键保留，去 publisher/signature。
- formDraft 两层（DraftStore + formDraft）；draft-flush 截止只在外壳一处。
- U ⑩ 外观五问按推荐 + 方向审阅三条（共用广播工具、revision 无读者则删、撤销用 U-K 组件）。
- #2593：样张亮灰改按新项目默认启用名单（不再按库位置推断）。
- #2594：reschedule/delete 受众同 recover；状态环用 stale；destructive 清单加 schedule.reminders.delete。
- #2599：R 合审过；BL：删项目后无索引子会话数据留盘（A，倾向波 3 出口前）。
- 偶发：form-actions.e2e FSS-35 Form 用例（U 修）。

## 12-04 夜 进展（压缩后）
- 口径文档（十七）+ 第 102 条 = PR #2602（docs/113-coordinator-rulings-1204i），纯文档，检查绿即入队。
- #2574 最终头 5e8b3f21c4：冲突解法复核过（无必须改）；整轮 47352602691 在跑；三条建议登记后续（S1 桥写入标脏用例、S2 ASC-71 断言、S3 转 S）。
- 安装号方案第二版已裁：§8(1) 选 (b)；§8(3) revision 认可（单调、按分区、提交执行都核 + content_digest；已完成的本人决定绑内容摘要、重装不作废——我的口径，P 可异议）；安全复看 N1–N4/M3–M7 全收；方向审阅三条照收；BL-586 并存语义由用户 11-29 §3.2 第 3 点取代、不另问。
- **待问用户（等 X+S 核）**：跨设备同 UUID 内容不同——(甲) 安装时问「替换已有」；(乙) 同步时只比数据格式摘要、不同才暂停同步并提示。不选「不管」。
- #2599 新头 5312889050 仅文档+注释，PR 检查绿即入队。#2600 三项检查红等 A 修。#2593 等 B1 修 contracts。

## 12-04 夜（续）
- #2594 已合入 main（0527604c62）；#2602 已入队。
- #2601 评审：M1 四处直接显示英文 reason；M2（我升的）宿主对插件 body 的词条只认 common.scene-mismatch.* 与 common.error.*。停了整轮 47354111707（头必改，已告知用户）。
- #2600 评审（a-2600-review-1204.md）我的裁定（非用户原话，待写口径十八）：M0 改删已有规则走修改权 asset:edit:judgment-rule（spec.md:233 默认仅本人），非本人没授予就拒——等 A+P 核 Feed 页保存算谁；M1 已删除按库里确实没有判、不比字符串；M2 发布时核对挪到保存时（场景可见/不歧义/固定版本与提供方），模型固定待 A 回；M3 声明规则保持不可改不可删；M4 绑定中的规则不能被自动保存改成不完整；M5 由拒变放清单补全。judgment_missing（不存在/不可访问）与 judgment_deleted（已删除）两码分开，#2601 先合。
- 可能要问用户：Feed 页里改已有规则若算插件主体；保存时固定不了模型版本；声明规则是否可改（A 若主张）。

## 用户决定 第 103 条（2026-12-04 夜弹窗，选项原文「有管理许可的插件都能改」）
问：判断规则保存即生效、规范定默认只有本人能改；Feed「捕捉规则」里是插件替你保存，照此新建后就没法在 Feed 里接着改。插件里的规则怎么改？三选项：在哪建的就能在哪改（推荐）/ 插件里只能新建 / 有管理许可的插件都能改。用户选第三项：装插件时勾过「管理判断规则」许可的插件能改任何一条规则（含别处建的、正在用的）。→ A 线 #2600 落；其余非本人调用方（MCP、受托 Agent、工作流）仍按 spec.md:233 默认只有本人（我的读法，非用户原话）。插件自带（声明）规则仍不可改不可删（M3，我定）。
## 用户决定 第 104 条（同一弹窗，选项原文「一直用最新的（推荐）」）
问：规则生效后用哪个版本的模型？答：一直用最新的判断模型，不再固定在试跑时的版本。→ A 线 #2600 落，CONTRACT-CHANGES 写明行为变化。
- #2599 已入队；#2602 已合入。P 线接线方案 0a 认可开工（R2A-1 依据 spec.md:228/263/283 不另问）。#2598 增量评审：可入队，hasDrafts 加 !late 我升为必须改。

## 12-04 15:20 UTC 弹窗（跨设备同身份插件）——用户答复
- 第一次弹窗（三问）：前两问用户反问「不是说新版本的是新插件吗？为什么会存在同步？…不应该是自动装上新插件分别同步吗」「同上，之前的决策不是说新版本插件当新插件处理吗？」；第三问选「也问一次（推荐）」。
- 第二次弹窗（先答疑：升级=新插件不变；只问「身份没变、内容变了」三种情况：自带插件随应用更新、创作台改了再装、装了同一身份的另一份包）：用户选 **「照常同步，不暂停（推荐）」**。
- **第 105 条**：同一身份的插件跨设备照常同步，平台不比较存法/内容、不暂停、不提示；规矩是同一身份只许加内容，改得不兼容必须发成新插件；代价（已在选项里写明）：没守规矩时新旧两台间数据可能被弄乱，平台不拦。
- **第 106 条**：跨设备装同一身份、内容不同的包，安装时也问一次「这会替换已有的『X』，并沿用它的数据和授权」；另一台的记录没同步到时问不出来。
- 落实（我的读法，非用户原话）：同步选中项与命名空间只剩 (插件 UUID, 集合)；删 publisher_id / publisher_signature / schema_version，不加格式摘要与内容摘要；X 方案 §2、§3（格式摘要、随应用与外来包分开对待）作废，§4（甲）保留。残留：记录晚到时这份包已接上另一台数据——已告知用户；X 给短方案（不暂停前提下）。
- #2603 已入队（103、104、口径十八）。105、106 进下一个文档 PR（1204k）。

## 12-04 第四次弹窗——第 107 条
- 我在第 103 条弹窗里写「装插件时你勾过这项许可」不准确（A 线核实：安装即授全部声明许可、自带插件恒持有、无单项开关）。如实更正后补问，用户选 **「照做，不加开关」**：声明了「管理判断规则」的插件装上即可改删任何规则；不做单项开关；不想让它改就停用插件。不登记单项开关 BL。已写进 #2607。
- A 线第 103 条落法：我定 A（permission-evaluate 一处，持有许可即 allow），P 合审来源与位置。

## 12-04 第五次弹窗——第 108 条（待写进下一个文档 PR 1204n）
- 问：模型设置里已存的密钥，本人把服务地址改成另一个后，「获取模型列表」「保存」现在被拒、要求新建连接重填密钥；改地址时要不要允许沿用已存密钥。
- 用户选 **「本人改地址时沿用（推荐）」**：只有本人在设置页亲手改地址时放开——可直接用已存密钥试新地址，保存后密钥改为只发往新地址；密钥还被别的模型配置或别的插件用着就不改、仍提示新建连接；AI 和插件不能改；「换成另一个账号的密钥」仍拒。代价已在选项写明：地址填错时已存密钥会发到填错的地址。不加发送前确认。
- 落实：A 线，叠在 #2615 分支；依据笔记 a-line-08-key-origin-direction-1204.md（store.retarget 只给本人入口、assertTarget 不变、connection-switch:93/:235 两条 S 用例不动、新增「非本人、共用连接仍拒」的 S 用例）。
- 同日用户另一条指令（非弹窗，原话）：「为了加速，后续能不能减少提交PR和反复校验，先推进具体开发工作，减少信息交换，减少来回review，推进开发之后统一批次和review」——已通知各线，记忆 batch-113-fewer-prs-batched-review-1204。
