# 113-2 门禁与 CI 瘦身：逐项清单（G 线，2026-12-05）

工作树：`/Users/yijun/code/molis-work/.claude/worktrees/g-113-gates-ci-c2d9cf`，分支 `claude/g-113-gates-ci-c2d9cf`，本地提交 `27b157feab`（基于 `origin/main` `829aab052a`），未推送。`git show 27b157feab` 就是要拍板的精确 diff（270 个文件，+1018 / −62376）。

口径：决定 70，只留守 `C-01..C-12` 或防真实不可逆损坏的检查；其余前移到开发规范、Skill、评审提示词或按需工具。

## 一、留下的 6 道护栏

| # | 护栏 | 守什么 | 在哪跑 |
| --- | --- | --- | --- |
| 1 | 密钥扫描（`scripts/check-secrets.mjs`，自测 S-19 `tests/secret-scan.test.ts`） | C-02 密钥不进仓库 | CI `checks` 第一步 |
| 2 | 安全不变量登记表：每条 S-xx 都指向存在、且 CI 真在跑的拒绝测试（`scripts/gates/security-invariants.mjs`） | C-01..C-12 的证明不脱节 | `pnpm health:check` |
| 3 | 包边界（`scripts/check-package-boundaries.mjs`，本 diff 未改）：依赖单向无环、不越层 deep import、只用 `node:sqlite`、插件代码碰不到 Node 内建与进程、平台不 import 插件包、安装包自查 | C-06 / C-10 / C-12，AGENTS 包边界铁律 | CI `checks`（构建后） |
| 4 | 表归属（`scripts/gates/table-owners.mjs`） | C-10 / C-12 一张表只由建它的包读写 | `pnpm health:check` |
| 5 | 测试可信：测试双加载绝对零（`test-import-splits`）＋ 拒绝断言必须核对错误（`test-assert-matchers`，F-TEST-03，从被删的 source-counts 里单独留下） | 防安全拒绝测试「假绿」 | `pnpm health:check` |
| 6 | 生成物与来源一致：插件登记生成文件、vendor 包的 `.sha256`/`.provenance.json`、界面文字缺词与错键 | 供应链与生成文件被手改；界面露出原始键 | `pnpm health:check` |

常规编译与测试照旧保留（不算护栏）：构建、产品 `tsc`、`test:contracts`、产品合同测试、安全不变量 Linux 分片、macOS 安全作业、Rust/Swift/shell 原生检查、登录回归、产品子集。

`pnpm health:check` 现在只对工作树做通过/不通过判断：没有「只许变小」、没有对照 merge-base、没有 `--update` 和本地基线。

## 二、逐个门禁

| 原门禁 | 原来做什么 | 守的底线 | 处理 | 删后谁兜底 |
| --- | --- | --- | --- | --- |
| testImports | 测试 import 别包 src/dist 的次数只许变少 | 形式 | 删 | 双加载护栏仍拦真正有害的情况；开发规范 |
| vendoredPrologueSdk 个数 ≤2（limits.json） | 数 vendor 包个数 | 形式 | 删 | provenance 护栏仍要求每个包有校验和与来源；AGENTS 写明只留当前包 |
| compatMarkers | legacy/compat 字样只许变少 | 形式 | 删 | 「零兼容」写在 AGENTS 与开发规范，评审看 |
| curveLiterals | 源码里写死动效曲线次数 | 形式（外观） | 删 | `skills/molis-design-ui` |
| platformPluginNames | 平台代码点名插件次数只许变少 | 架构铁律，非安全 | 删（**风险点，见下**） | AGENTS 硬约束、`skills/molis-plugin-dev`、评审提示词；包边界护栏仍拦平台 import 插件包 |
| partitionPathScans / partitionProjectIdSql | 遍历 projects/、插件 SQL 的 project_id 次数 | 形式 | 删 | 分区写法在开发规范 |
| zeroDualTrackRetired / Pending | 已删双轨机制的名字 | 形式 | 删 | 机制已删，零死代码由 Z 线终检 |
| 装配四项（hostPluginFiles 等） | 宿主手写装配插件的计数 | 形式 | 删出门禁 | `assembly.mjs` 留作测试工具：`tests/plugin-registry-generation.test.ts` 仍证明新插件不在包外被点名 |
| contractsPurity / hostEntryExports / layerExceptions 计数 / moduleRepositoryExports / typedCapabilities / kernelContextual | 结构「只许变小」 | 形式 | 删 | 包边界护栏（依赖方向、deep import、未用的层例外）；开发规范 |
| Biome 8 项计数 + lintPolicy | 空 catch、any、console 等逐文件只许变少 | 质量 | 删出 CI | `pnpm lint` 与编辑器提醒照旧（biome.jsonc 保留） |
| handlerInputCasts / handwrittenActionInputs | 动作输入 `as` 强转次数 | 质量 | 删 | AGENTS「优先 InferActionInput」、Skill |
| impeccable 截图数 | 入库截图只许变少 | 形式 | 删 | REPOSITORY-HYGIENE |
| 文档门禁：断链、docs 原始数据、合同占位、spec 状态行、根目录条目 | 文档形状 | 形式 | 删 | `docs/system/REPOSITORY-HYGIENE.md`、评审 |
| DOM 事件登记 | 页面事件必须登记 | 形式 | 删 | 登记表 `dom-events.ts` 照旧，「新增事件同改登记」写在 AGENTS，评审看 |
| 产品子集文件规则 | 子集清单格式 | 冗余 | 删 | 产品子集作业自己遇坏清单就拒跑 |
| 包清单表 | PACKAGE-BOUNDARIES.md 表与代码一致 | 形式 | 删出门禁 | 工具 `package-inventory.mjs --table` 保留 |
| 公开 API 快照 + `pnpm api:update` | `tooling/gates/api/` 逐字快照 | 形式 | 删 | PR 写明对调用方的影响（CONTRACT-CHANGES）；S-75 安全测试改为直接扫 contracts/SDK 源码（更严） |
| 测试类型错误数基线 | tests/ 逐文件 TS 错误只许变少 | 质量 | 删 | `pnpm typecheck:tests` 按需；产品 `tsc` 仍阻塞 |
| 发版版本核对（PR 里） | 版本号一致 | 发版时才要紧 | 移走 | `release-macos.yml` 已在打包前核对 |
| 验收编号报告（只报告） | spec 编号覆盖 | 形式 | 删出 CI | `node scripts/check-spec-coverage.mjs` 按需 |
| 宿主行数、入口宽度报告 | 只报告 | 形式 | 删 | — |
| 退役记录、limits 只许收紧 | 防旧文件回流 | 形式 | 删 | — |
| `.cursor` 技能链接测试、CI 超时数值测试 | 锁文本与数字 | 形式（三不写①③） | 删 | — |

## 三、逐个 CI 作业

| 作业 | 原来 | 处理 |
| --- | --- | --- |
| `test-selection` | 选测 | 留 |
| `build` | 一次构建 | 留 |
| `gates`（Source） | 健康门禁、发版核对、验收编号、门禁自测 | 合入 `checks` |
| `gates-built`（contracts） | 包边界、tsc、测试类型基线、合同测试、门禁自测 | 合入 `checks`（去测试类型基线） |
| `gate-rules` ×2 | 健康门禁自测 | 删；留下的护栏自测按改动进 `checks` |
| `secret-scan` | 密钥扫描 | 合入 `checks` |
| `shell-checks` | shellcheck、Python | 合入 `checks`（按改动） |
| `native-checks`（macOS） | Rust/Swift | 留（按改动） |
| `account-login` | 登录回归 | 留（按改动） |
| `security-invariants` | 8 片 | **5 片** |
| `security-invariants-macos` | 2 片（按改动） | 留 |
| `product-subset` | 6 片 | **3 片** |
| `verify` | 汇总 | 留，名字不变（分支保护不用动） |
| `visual-audit.yml` | UI 改动跑视觉巡检 | **整删**；那 26 个视觉测试仍在夜间全量里跑，只报告 |
| `full-suite.yml` | 60 片 | **30 片**，最多同时 30 |
| 合并驱动（`.gitattributes`、`scripts/merge-drivers/`、`merge:regenerate`） | 合并时自动处理快照与语言 JSON | **整删**；快照已删，语言 JSON 走 Git 普通合并 |
| `release-macos.yml`、`roadmap-board-sync.yml` | — | 不动 |

## 四、预估效果（未经云端实测）

| | 现在 | 改后 |
| --- | --- | --- |
| 一个合并队列条目 / 全量跑一轮 ci.yml 占的 Ubuntu 作业 | 约 22（另 macOS 2～3） | 约 12（另 macOS 2～3） |
| 普通代码 PR（按改动选测） | 约 9～15 个作业 | 约 6～10 个 |
| 一轮 ci.yml 的 Linux 作业分钟数 | 约 130 | 约 85（少约 35%） |
| PR 墙钟（池子空闲时） | 约 10～17 分钟 | 约 10～13 分钟 |
| `pnpm health:check` | 对照 merge-base 量两遍，本机排队后 1～3 分钟 | 只量工作树，目标 30 秒内 |
| 全量 | 60 片，约 500 作业分钟，要占满组织 60 台 | 30 片，约 55,600 测试秒，每片约 10 分钟，墙钟约 13 分钟，只占一半 |

墙钟主要省在排队：同样 60 台，现在大约同时容 2 个队列条目，改后能容 4～5 个，并且贴了 full-suite 标签的 PR 不再把队列挤空。

## 五、风险

1. **「平台代码不点名插件」改成只靠规范与评审。** 用户 12-05 刚批过修这道检查的一处误报，说明还在用。若要留，可单留这一道（需改成绝对零或带白名单，现主线上计数不为零）。
2. 测试类型错误、Biome 问题不再拦，可能慢慢变多；`pnpm lint`、`pnpm typecheck:tests` 仍可本地跑。
3. 安全分片 8→5、产品 6→3，单片变长（约 8 分钟测试）；合并队列满跑时墙钟可能多 1～2 分钟。
4. 语言 JSON 失去按键合并，两个 PR 同改一个语言文件时冲突会多一些，要手工合并。
5. 被删的门禁自测文件（列在 PR 描述里）按 §5.9 第 83 条连带删除，按记忆规则推送前在本会话再弹窗确认一次。

## 六、本 diff 没做、留给后续

- `check-package-boundaries.mjs` 里点名 Feed 的接线扫描、成果库 UI 检查（§5.9 第 82 条已同意删）：本 diff 不动，随 goals/feed 拉平或单独小 PR。
- 98 条视觉与组件板 E2E：本 diff 只停掉 PR 视觉巡检工作流，测试文件本身未删（§5.9 原定 `113-8` 再定）。
