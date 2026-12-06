# PR #2646 合并 #2652（负责人 Codex）

在独立检出中将 `803ab2a08ea93325295f22b7fcc0874f33c2de0f`（#2652）合入 `x/113-x1-refresh-host`。合并提交是 `d9564e806cb3fc9579cda139bbfb644c99081179`，第一父提交为 `fa8f25f1bbf8bcb7ed596fe82055a8db18d425e1`，第二父提交为上述 `main`。提交说明末行是 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。

指定工作树不能写 Git 的 `FETCH_HEAD`，独立检出直接访问 GitHub 也遇到 DNS 拒绝。通过 GitHub 读取 `main` 后，核对其完整 SHA 与本机的 `refs/remotes/origin/main` 一致，再从该对象建立临时镜像，执行 `git fetch origin main && git merge origin/main`。[GitHub 上的 #2652 提交](https://github.com/molis-ai/molis-work/commit/803ab2a08ea93325295f22b7fcc0874f33c2de0f)

## 接回目标工作树

bundle 已在目标仓库通过 `git bundle verify`，也已从指定起点在干净检出中实际快进到交付提交。[下载合并 bundle](./x1-p1-merge-1205-d9564e806c.bundle)

```sh
cd '/Users/yijun/code/molis-work/.claude/worktrees/113-x1-1205' &&
test "$(git branch --show-current)" = x/113-x1-refresh-host &&
test "$(git rev-parse HEAD)" = fa8f25f1bbf8bcb7ed596fe82055a8db18d425e1 &&
test -z "$(git status --porcelain)" &&
git fetch --no-tags '/Users/yijun/Library/Application Support/Claude/side-session-notes/local_cda38eb8-f465-4782-b1f0-2e096bb6802f/x1-p1-merge-1205-d9564e806c.bundle' refs/heads/x/113-x1-refresh-host &&
git merge --ff-only FETCH_HEAD
```

## 六个文本冲突

| 文件 | 合并结果 |
| --- | --- |
| `apps/local-host/src/permission-host.ts` | 保留 P1 对悬空符号链接的识别。插件撤权通知同时进入 X1 和 P1 两条既有处理路径。X1 让该分区的旧刷新授权失效，P1 将原事件连同作用域及能力交给运行时，撤回相应待审卡。 |
| `apps/local-host/src/plugin-page-authority.ts` | 页面保留 X1 的来源页标识、激活代次、视图和嵌入来源，同时登记在 P1 签发者的授权槽里。读取、异步返回和关闭沿用签发 WebSession 或控制凭据的检查。刷新仍核对原插件激活、分区与来源。删除旧页面闲置计时。 |
| `tests/fixtures/home-runtime.ts` | 合并宿主导入，保留 X1 的真实刷新计数夹具和 P1 创建浏览器或本机签发请求的夹具。 |
| `tests/security-invariants-plugin-pages.test.ts` | 合并两侧测试导入。P1 的签发者隔离、控制凭据、登出和过期用例，以及 X1 的 SSE 准入、安装来源、视图和在途刷新撤权用例均留在原文件。 |
| `docs/system/CONTRACT-CHANGES.md` | C1 条目保留 X1 的单一 `/api/events` 和迟到结果的 `reader_partition_id`。紧随其后保留 P1 关于待审卡撤回、模型工具分页、取消信号和材料错误的合同变更。 |
| `specs/slimming-and-unified-permissions/spec.md` | 保留 X1 关于 SDK 子路径、按帧核实、整主题回退、启动游标、工作栏首读和移除轮询的验收条款。纳入 P1 的 Q6 决定，只挂载可见框区，保活 4 个隐藏窗格帧。 |

## 快照与工程门禁

Node 24.15.0，pnpm 11.9.0。下列检查均在合并检出内运行。

| 检查 | 结果 |
| --- | --- |
| `pnpm install --frozen-lockfile --offline` | 通过。临时目录默认的 pnpm 仓缺少 Biome 包，指定本机仓的可写副本后完成离线安装。 |
| `pnpm build` | 通过。Swift 编译器的模块缓存指向本次临时目录。 |
| `pnpm merge:regenerate`、`pnpm api:update` | 合并驱动列出的 `tooling/gates/api/contracts/platform/actions.txt` 和 `plugin.txt` 已由生成器重写并纳入合并提交。随后再次运行 `api:update`，写入 0 个、删除 0 个。 |
| `pnpm health:check --base origin/main` | 通过，比较基点为 `803ab2a0`。 |
| `pnpm typecheck:tests:check --base origin/main` | 通过。785 个文件的既有诊断共 3438 项，实测与基线相符。 |
| 测试类型基线 | Git 自动合并。独立从两个父版本逐文件取较小值，任一侧缺项按零计，结果与交付文件全等。文件没有 `total`。 |
| 交付差异 | 两个父提交分别通过 `git diff --check`。生产代码和测试中 `/view-revision` 的字面引用为零。SDK `browser` 入口、`./refresh` 子路径和工作台帧客户端与 X1 起点相同。人工解冲突未放宽断言、增加等待或修改隔离名单。 |

## 离线回归

25 个仓库测试文件逐个运行，共 324 项通过，失败、取消、跳过均为 0。每个文件使用自己的临时 Home 和文件密钥后端。另有 1 项临时交叉验证通过，下表只计仓库原有测试。

标准启动器在进入测试前遇到 `listen EPERM 127.0.0.1`。14 个文件使用仓库相同的 Node 测试参数直接运行，合计 165 项。另 11 个文件通过进程内 HTTP 运行，合计 159 项，使用原来的 Node HTTP 编解码、路由、会话、权限及存储。首次将两个包含本机模型端点的文件按纯单测运行时，Node 触发内部异步断言。把 SDK 的 HTTP 连接接入同一进程内传输后，`agent-action-tools-prologue` 的 6 项与 `assistant-delegation` 的 29 项均整文件通过。测试仍使用原文件的模型应答与断言，次数仅计最终结果。真实 TCP 和真实浏览器端到端本轮未验证。

| 直接执行（`tests/*.test.ts`） | 通过 | 进程内 HTTP（`tests/*.test.ts`） | 通过 |
| --- | ---: | --- | ---: |
| `security-invariants-review-kinds` | 19 | `security-invariants-plugin-pages` | 42 |
| `plugin-frame-browser-diagnostics` | 23 | `home-pages-service` | 9 |
| `plugin-refresh-contract` | 9 | `attention-route` | 17 |
| `design-system-floating` | 6 | `plugin-ui-invalidate` | 9 |
| `functions-scene-configuration` | 1 | `security-invariants-surface-home-text` | 3 |
| `plugin-authoring` | 7 | `agent-review-http` | 21 |
| `security-invariants-sandbox-agent-bodies` | 12 | `security-invariants-web-sessions` | 11 |
| `agent-review-lifecycle` | 7 | `workspace-production-events` | 3 |
| `agent-review-decisions` | 13 | `security-invariants-workspace-settings-events` | 9 |
| `agent-review-provenance` | 18 | `agent-action-tools-prologue` | 6 |
| `agent-review-standing` | 5 | `assistant-delegation` | 29 |
| `agent-host` | 19 |  |  |
| `prologue-approval-bridge` | 22 |  |  |
| `list-silent-refresh` | 4 |  |  |


### 对应到本次合并

- `security-invariants-plugin-pages` 与 `home-pages-service` 验证页面、文案与预览沿用各自签发者，覆盖凭据作用域、关闭、登出、会话过期、在途调用，以及运行中和排队中的刷新遇撤权。
- `attention-route` 与 `plugin-ui-invalidate` 验证每帧共用对象可读性核查，证明失败和元数据超限时发整主题通知，实时与重放都复核权限，重启后的旧游标触发 reset。
- `plugin-frame-browser-diagnostics` 验证窗口共用单一刷新流，工作栏首读遇页签恢复时切到正确分区。`design-system-floating` 检查实际构建出的 SDK `browser` 模块没有运行时导入。另将该构建文件单独作为 data URL 加载成功，并通过公开子路径 `./refresh` 成功导入工作台使用的 `createRefreshHandlers`。
- `security-invariants-review-kinds` 验证停用和按分区、能力撤权时撤回对应待审卡。`agent-review-lifecycle` 与 `agent-review-decisions` 验证跨时钟变化仍可处理待审卡。
- `plugin-authoring` 在校验和打包时验证未知 Agent 字段能成功通过且作者收到提醒。`security-invariants-sandbox-agent-bodies` 验证未知字段不会注入提示词或权限。`functions-scene-configuration` 从配置动作和事实主人两端验证了省略修订号时以后写入的值为准，以及显式提供过时修订号时仍有冲突检查。
- 额外交叉验证在同一激活打开两个 WebSession，核对刷新代次相同、来源页不同。第二个会话使用第一个页面的请求被拒。第一个会话在刷新返回时注销会使该请求丢弃结果，第二个会话紧接着刷新成功。

交付前再次核对，GitHub 的 `main` 仍为 `803ab2a08e`，指定工作树仍干净并停留在 `fa8f25f1bb`。
