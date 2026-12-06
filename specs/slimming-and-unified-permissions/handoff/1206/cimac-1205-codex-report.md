# cimac · macOS 分片与 PR 选测验证报告

2026-12-05 · 负责人 Codex

**本机验证通过。** 四个指定测试文件共 36 项通过，另补跑队列与 Verify 回归 7 项，合计 43 项，零失败、零跳过。完整构建、健康、包边界和密钥检查通过。改动保留在 `coord/ci-macos-balance` 工作树，HEAD 为 `676af72998`，无暂存、提交或推送。收尾时本地的 `origin/main` 已前进一笔至 `0faa870b99`，该提交与此次改动没有同名文件。

**两片的预计耗时相差 5 秒。** 实际清单有 64 个文件，24 个来自 `test:security:macos`，另有 40 个由 `--with-macos-cases` 发现，全部有 Mac 耗时。两片各 32 个，逐文件核对覆盖全部清单且没有重复。用同一组 Mac 样本、每片两个 worker 回放执行顺序，旧分法为 650 秒和 844 秒，新分法为 729 秒和 724 秒。数字是测试步骤的本机预测，GitHub Actions 的实际排队、构建、重试与运行耗时尚待云端验证。

## 哪些改动会跑 macOS

| 场景 | 已验证的行为 |
| --- | --- |
| PR 命中部分 Mac 测试 | `some` 只把命中的文件传给运行器，用 Mac 耗时选择一片或两片。 |
| PR 的代码改动没有命中 Mac 测试，或只改普通文档 | `none` 跳过。即使 Mac 测试会读取改动的普通文档，纯文档豁免仍然生效。 |
| PR 修改安全不变量总表、独立记录、测试、门禁脚本、公共运行器或 Mac 权重表 | `whole` 运行完整两片。选择器失败、取消、跳过或返回未知模式时，工作流也回退到完整两片。 |
| 含代码的 `merge_group`，或需要验证的 `push` | 运行 `pnpm test:security:macos --with-macos-cases --retries 1 --shard` 的 `1/2` 和 `2/2`，即使选择器有 `some` 或 `none` 输出。普通文档合并组沿用文档豁免，已经被队列验证的推送复用原结果。 |

测试求值了实际 YAML 中的作业条件、分片矩阵和文件变量，并用 Bash 执行了实际测试步骤，记录两条分支收到的命令参数。`Verify` 的实际脚本也覆盖了 Linux 与 macOS 一方应跑、另一方可跳过的两种情况。

## 改动位置

- `scripts/ci-test-selection.mjs` 和 `.github/workflows/ci.yml` 接通 `macos_mode`、`macos_shards`、`macos_files` 和对应的 Verify 判断。两个安全作业共用同一组安全不变量触发路径。macOS 工作流注释已指向专用权重表。
- `scripts/run-tests/shard.mjs`、`scripts/ci-shard-weights.mjs` 和新增的 `tests/ci-shard-weights-macos.json` 负责双表。刷新按作业平台分别写入稳定样本，Darwin 优先读 Mac 值，缺项用 Linux 值。报告按 Mac 实际可用的两个 worker 计算，单列有 Mac 实测值的文件数。
- 下面五个测试文件覆盖精确输出、文件交集、三种模式、纯文档、安全路径、两个平台独立写入与读取、工作流和队列复用。现有断言和基线均保留。
- `tooling/gates/README.md`、`docs/system/PACKAGE-BOUNDARIES.md`、`docs/system/SECURITY-INVARIANTS.md` 和 `specs/ci-acceleration/spec.md` 已同步选测、分片和验收说明。

## 验证记录

使用 Node 24.15.0 和 pnpm 11.9.0。首次 `pnpm install --frozen-lockfile --offline` 的工作树缓存缺少 `fast-uri@3.1.8`。从已有 pnpm 缓存复制到可写临时目录后，使用相同参数和 `--store-dir` 安装成功，复用 325 个包，下载 0 个。`pnpm build` 首次因 Swift 无权写默认模块缓存而失败。将模块缓存改到临时目录并在本次构建中用 ad-hoc 签名生成本机 helper 后，完整构建通过。

按表中顺序逐个调用 `node scripts/run-tests.mjs tests/<文件>`。仓库入口在测试开始前探测 `127.0.0.1`，当前沙箱拒绝监听，返回 `listen EPERM`。这些用例均可离线执行。保留机器重任务槽、独立临时 Home 和文件密钥后端，直接运行该入口调用的 `node --import tsx --test --test-concurrency=1`，得到以下结果。

| 测试文件 | 结果 |
| --- | --- |
| `tests/ci-test-selection.test.ts` | 13/13 通过 |
| `tests/ci-shard-weights.test.ts` | 3/3 通过 |
| `tests/run-tests-shard.test.ts` | 9/9 通过 |
| `tests/ci-check-selection.test.ts` | 11/11 通过 |
| `tests/ci-queue-verified.test.ts`（补充） | 7/7 通过 |

| 检查 | 结果 |
| --- | --- |
| `pnpm -s health:check` | 通过，比较基点 `676af72998`。 |
| `pnpm -s boundary:check` | 通过，71 个包，0 个边界错误。 |
| `pnpm -s secrets:check` | 通过。默认只查已提交差异，本分支新增提交为 0，扫描 0 行。另用仓库相同的扫描规则和允许名单检查了全部未提交新增行，含新权重表，14 个文件共 374 行，0 项命中。 |
| `node scripts/gates/test-typecheck.mjs --base origin/main` | 通过，诊断数与既有基线同为 3449。 |
| YAML 解析及 `git diff --check` | 均通过。 |
