# BL 产品收尾验证

验证日期：2026-12-09（协作客户端日期）。目标为功能可用；本人验收与发布验收尚未进行。基础提交 `a6f78f6c01186d0abce08214569b00a9106ea409`，下列结果针对本 PR 的实现工作树；同步 main 后的最终检查另记。

## 已完成的行为验证

| 范围 | 结果与证据 |
| --- | --- |
| Goals 通用引用 | 真实页面经 `search.references` 搜索风险，选择、取消、再次搜索、保存后核对持久化 kind/id；显示所有者提供的名称。切换查询后取消旧选择不恢复旧结果。`tests/bl-product-followups.e2e.test.ts` 通过。 |
| Coding 工作树 | 浏览器实际创建、审批、写入未提交文件、显示含路径及丢弃说明的正常审核、批准后确认目录不存在并刷新列表。移除审查位于正常结果区，避免模态框遮住 Host 审核。相同浏览器文件通过。 |
| 工作树恢复与失败 | 真实 Host/HTTP 保存选择与分工：待审保留；清洁提案之后变脏导致失败仍保留；关页后批准移除，重启 Host 后成功回执仍存在，重新读取草稿排除被删绑定；回执读取失败保留原配置。`tests/coding-writer-directories-http.test.ts` 2/2 通过。 |
| 删除权限 | 正常创建/删除审核、拒绝、状态变化失败、运行中拒绝；普通写审查不能删除、同安装其他目标不能删除、未确认丢弃不得 force、精确批准目标允许。`security-invariants-review-kinds.test.ts` 20/20、`security-invariants-git-plugin-command-scope.test.ts` 21/21 通过。 |
| 技能导入 | 真实设置页面、单次目录授权、预览、确认安装及目录可查；预览后改动源文件仍安装原快照。仅操作系统选择窗口替换为指定测试目录。相同浏览器文件通过。 |
| 技能读取边界 | 人/项目绑定、过期、重复使用、目录替换、越界资源、预览快照；根目录直接带 SKILL.md 的独立仓库正常排除 .git/.DS_Store 后可导入。`security-invariants-skill-import.test.ts` 15/15 通过。 |

原有定向回归：`git-worktrees` 13、`goal-event-create-flow` 5、`goals-document-ui` 9、`goal-events-state` 46、`goals-document-routes` 5 项通过。构建通过；health、boundary、lint 通过。失败的中间浏览器运行用于修正名称呈现高度、窄屏换行与测试等待审核完成；最终浏览器运行 3/3 通过。

## 界面证据

三条界面路径均覆盖 zh/en、light/dark、390/1024/1440 宽度，使用隔离 Home、测试 Chrome 及独立资料目录；未访问真实 Home、未使用个人 Chrome。代表截图文件已从工作树清理，完整原图保留在 Git 历史（`a45ddf09fc`）中：

- 引用对象名称（原 `evidence/goals-citation-name.png`，见 Git 历史 `a45ddf09fc`）
- 窄屏引用选择器（原 `evidence/goals-picker-en-dark-390.png`，见 Git 历史 `a45ddf09fc`）
- 窄屏工作树弹窗（原 `evidence/coding-worktree-en-dark-390.png`，见 Git 历史 `a45ddf09fc`）
- 脏工作树移除确认（原 `evidence/coding-dirty-removal-review.png`，见 Git 历史 `a45ddf09fc`）
- 目录技能预览（原 `evidence/skills-preview-en-light-1440.png`，见 Git 历史 `a45ddf09fc`）

## 工程边界与未验证项

操作系统原生目录选择窗口尚未完成可控的端到端实操；浏览器用例只替换该窗口，后续读取、授权、预览和安装是真实执行。本人验收、真实模型运行及发布验收不在这些测试结果内。

旧底座的 T1 选中 939（后续 946）个非浏览器文件；未把中断的批次记为通过。主会话要求保存改动、同步最新 main，按新 main 的 30 分钟门槛完成最终 T1；不运行本地 T2。另一次 `coding-writer-assignments-http` 尝试在测试夹具注册阶段遇到假 Git 与真实 Git 动作冲突，未达到业务断言；未修改该测试，亦未称其为已证实的基线失败。该能力以本 PR 的真实 Host 恢复回归验证。

## 同步 main 后最终复核

已合并 main `c670b6bf19`（含 #2950、#2948、#2952），仅四条 backlog 的修改/删除冲突，已保留裁定出处并按本线完成结果删除。主线其他记录、墓碑与新测试门槛保留。

- 构建通过。最终反馈修正后再次构建通过；health、boundary、lint 通过。
- 五个定向文件全部通过（63 项）：review-kinds 20、git-plugin-command-scope 21、skill-import 15、coding-writer-directories-http 2、workspace-directory-picker 5。HTTP 审查确认实际包含将丢弃的 `dirty.txt`。
- Goals 和 Skills 在同步后的浏览器中通过；Coding 最终定向浏览器通过，覆盖上述视口/语言/主题，以及 A 已删除、B 待审和执行失败时重开弹窗不显示 A 的成功消息。测试等待真实会话/工作目录加载、操作结束及弹窗打开，不以隐藏 DOM 作为重开的证明。
- `pnpm t1`：构建通过；946 个受影响文件预计 280 分钟，新 main 的 30 分钟限制返回退出码 2，未绕过，未运行本地 T2。后续静态检查单独运行通过，T1 全批不能记为通过。
- 页面资源检查未通过：pluginFrame 总计 962,811 B，预算 950,000 B。对该路径本 PR 修改的 child/parent 使用 main 原文、相同 bundler/compactor 重打包；当前重打包与已测产物逐字节相等，frame 为 309,163 B，main 对照 309,109 B（本 PR 增加 54 B），其余未改资源相同时 main 总计 962,757 B。没有抬高预算；这不是独立完整基线工作树的全站重建。

CI 结果以 PR 最终提交的检查为准；本记录不把创建 PR 或 CI 排队视为通过。原生选择窗口与本人验收的缺口保持上节所述。

## 远端 CI 失败后的修正（2026-12-10）

原提交 `efbde9c88f` 的 [Security invariants 1/5](https://github.com/molis-ai/molis-work/actions/runs/48509022010/job/149023835148) 有两项失败。回执查询改用私有存储权限，并验证其他安装读不到删除记录。移除预览忽略子模块内部变脏，已批准的强制丢弃在 Host 再检查子模块。真实 Git 回归分别执行普通移除和已批准的强制移除，均拒绝并保留子模块文件，子模块配置的过滤器没有运行。

本次构建通过。两个原失败文件、Coding HTTP、审查类型与 Git 命令作用域共 5 个文件 51 项通过。增加跨安装回执断言后再次运行审查类型文件，20 项全部通过。旧提交的远端 T1 单独运行，第 4 组在 memory-owner-routing 的两项断言失败后停止，未执行完该组。

旧提交的远端 T1 另发现 Coding 动作目录的测试身份缺少工作树移除所需的两项权限。使用真实 Host 验证：获授 workspace:read 和 vcs:run 的本人能看到移除动作，分别缺任一项时均看不到。运行项目测试入口，coding-actions 与早先出现夹具错误的 coding-writer-assignments-http 两个文件共 3 项全部通过。

memory-owner-routing 的两项失败与较早的 [main 夜测](https://github.com/molis-ai/molis-work/actions/runs/48488131411/job/148953164892) 在相同断言得到相同错误值。UPP-34 固定提醒时间到期对应 [#2960](https://github.com/molis-ai/molis-work/pull/2960)，本线复用该修正。远端 950 个 T1 文件的 8 个分组测试产品提交 `b14d61f3ec`。

## 远端 T1 八组结果与候选复验

`b14d61f3eca3f591169ff6f34da2f3618d7513a9` 的 950 个受影响文件在远端全部执行，944 个通过。第 1、2、4、5 组各 119/119；[第 3 组](https://github.com/molis-ai/molis-work/actions/runs/48512471069) 117/119，[第 6 组](https://github.com/molis-ai/molis-work/actions/runs/48512492834) 118/119，[第 7 组](https://github.com/molis-ai/molis-work/actions/runs/48512499772) 116/118，[第 8 组](https://github.com/molis-ai/molis-work/actions/runs/48512506045) 117/118。该头 CI 中，最初失败的回执契约 5/5 和子模块保护 3/3 已通过，只剩 UPP-34 的到期用例失败。

| 文件 | 候选处置与验证 |
| --- | --- |
| coding-actions | 本人持两项必需权限可见移除动作，分别去掉任一项时不可见；声明只允许 user，MCP 目录也没有移除动作。真实 Host 测试通过。 |
| skill-catalog-actions | 动作清单补入目录选择器。带技能管理权限的本人可打开，Agent、插件、MCP、工作流和只有读取权限的本人均被拒绝。14/14 通过。 |
| plugin-client-bundles | Goals 直接引用完整翻译键，扫描器能逐项核对。6/6 通过，实际 Goals 页面重新运行通过，覆盖两种语言、浅深色及三档宽度。 |
| security-invariants-partition-isolation | 复用 #2960 的提醒时间修正，完整文件 36/36 通过。 |
| memory-owner-routing | [较早主线夜测](https://github.com/molis-ai/molis-work/actions/runs/48488131411/job/148953164892) 有相同的两个失败断言与输出值。 |
| shelf-coding-results | W5-01-CODING-08 的内容哈希和指纹实际值、期望值均与[较早主线夜测](https://github.com/molis-ai/molis-work/actions/runs/48488131411/job/148953164726) 相同。 |

候选构建、health、boundary、lint 通过。本地三个相关文件共 21 项通过，加上分区隔离 36 项。Coding 分工 HTTP 在项目运行器和远端第 4 组均 2/2 通过。远端 T1 原批、修正后的定向回归及 PR CI 独立记录。

## 同步 #2954、#2955 后的验收

同步前的 `acab395d726f23cedc75e0c79c78b05bf263b564` 通过 [CI / Verify](https://github.com/molis-ai/molis-work/actions/runs/48516271015) 与[四文件定向复验](https://github.com/molis-ai/molis-work/actions/runs/48516294478)（57/57）。本次合并 main `4a49b29cfca4d69fff9be82a83d6b04d04955613`，其中已含 #2960、#2954 与 #2955。

- 对照共同祖先、产品头和 main，对六份词表逐键核对值、删除与新增，同时拒绝重复键。每种语言的工作台词表含产品新增 8 键、main 新增 6 键，均为 9,053 键；Coding 含产品新增 5 键、main 新增 1 键，均为 2,187 键。墓碑保留 main 全文，另含本线四行，各出现一次。141 个仅由 main 改动的路径与 main 一致。
- 实际构建、health、boundary、lint 通过。两个原基线失败文件在合并结果中通过，memory-owner-routing 2/2、shelf-coding-results 8/8。词表与契约用例 plugin-client-bundles 6/6、coding-actions 1/1、skill-catalog-actions 14/14。五个文件合计 31/31。
- 隔离 Home 和测试浏览器的 Goals、Skills、Coding 三条产品路径通过。另复核 #2954 涉及的首页最近会话与安装权限确认页，各一项通过。
- 同步后产物的 pluginFrame 为 963,123 B，现有预算 950,000 B，超出 13,123 B；其余路由在预算内。950 文件的远端全批记录仍对应上文的 b14d61f3ec；本次同步采用定向检查。

## 同步 #2962 后的 Goals 验收

合并 main `84667ab1f8c4a0d1a776ad0770804b45e2be0943`，含 #2962、#2961、#2937。前一产品头 `5395cb9580` 的 [CI / Verify 已通过](https://github.com/molis-ai/molis-work/actions/runs/48521677140)。

- 三份 Goals 词表各保留 main 的全部 1,241 个键值，再加本线 10 个键，共 1,251 个，逐键相等且无重复。九个引用词条放在记录新问题的表单文案旁，搜索权限说明放在读取权限旁。
- 核对两个方向的代码差异：event-document 既保留引用选择器的装载、刷新和清理，也保留按读者语言呈现收尾原因的逻辑；event-history-body 同时保留事件标题、重开原因的本地化与引用对象名称展示。
- 全仓构建、health、lint 通过。五个定向文件 81/81 通过：事件状态 47、事件确认 18、文档界面 9、历史 1、插件词表与浏览器包 6。
- 隔离 Home、独立测试浏览器实际搜索风险、改查无结果的词、取消旧选择、重新选择并保存；后端读回一致的 kind/id。重新打开目标，从事件历史看到对象「供应商交付延期」。中英、浅深色和 390/1024/1440 宽度的选择器实操通过。
