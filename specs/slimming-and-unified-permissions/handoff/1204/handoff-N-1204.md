# N 线交接 12-04（本会话：worktree n-f-d504）

## 分支与头
- `n/113-wave3-stack` → PR #2619，头 **a0c9d8d563**（已推），整轮 47463681237 在跑；统筹已认可增量，绿了入队。整轮跑完前别往这条分支推。
- 本工作树没有未提交的改动，也没有没推的提交。别的 N 工作树（n-line-*、n-d501-*、n-mcp-owner、n-asc07）由各自的会话管，本会话没碰，`git branch -vv` 里它们都跟着 origin。

## #2619 做完的
- D5-04 收尾（CLI「检查这台电脑」同一 Home 只跑一次）、C-09 MCP 孤儿进程组（拿到 Home 锁后才清，三样核对）、C-06 12 个主目录变量与两把供应商密钥、MCP 事件流归连接、单条消息 16 MiB 上限。
- C-09/S-18：停用/撤权即中止在途调用；`scope.signal`（调用方 + 激活）由服务、嵌套与委托调用（动作目录 / 查询 / 场景）一路往下传；`caller` 保持调度方原对象（mcp-goal-events-state 回归已修）。
- a0c9d8d563：SHF-IO-S05 三条红的修复——owner-files `check()` 与 background `start` 顺序还原为「调用方 signal → 核实例与授权 → 激活中止」，拒绝码回到 `actions.forbidden`；断言未改。

## 与 #2613 谁后合谁解（两处）
1. `apps/local-host/src/permission-host.ts` 的 `close()` 两边都改，文本冲突：保留 #2613 的接线，再把本 PR 撤权时 `onRevoked` 中止激活的那段并回去。
2. #2613 删 Manifest 的 `consumes`；本 PR 新用例（callback-context 里的 `waitingPlugin` 等）写了 `capabilities: { provides: [], consumes: [] }`：后合的一方去掉 `consumes`。
后合的一方 merge main 时解，并在报头写一句怎么解的。

## BL-extension-host-abort-signal（交 X）
- ExtensionHost 里的外装插件：中止信号不跨进程（`extension-host/marshal.ts` 没有 AbortSignal 的桥），处理器不提前醒来；但写入仍被拒——工作进程写前 `await beforeEffect()` 经引用回宿主跑 `pluginActionBeforeEffect`（`action-scope.ts:449`），中止后抛错。登记在 `specs/backlog/BL-extension-host-abort-signal.md`。

## connector-setup 本机两条时序红（不是本 PR 带来的）
- `tests/connector-setup.test.ts` gmail / notion「cancel … clears only its pending protocol material」：干净 main（532eb73575）同样红（第一遍绿、第二遍红）。用例 cancel 后立刻读密钥文件，等工作记录的三把钥匙；钥匙要等工作记录批次落盘（`writer.ts` 默认 250 ms）才建，整条只跑约 340 ms，看机器快慢。断言没动，交用例主人：应等工作记录落盘后再比对。
- 另：ASC-07（connector-local-setup.e2e）本机红是 Mac 专有的 spawn-helper 0644 问题，结论与修法见 `n-line-remaining-1203.md` 末节（connector-cli 改走 runtime-host 的 PTY 加载，等统筹点头）。

## N 线剩余（底稿 `n-line-remaining-1203.md`「四、待做」，12-03 的版本，用前对 GitHub 核一遍）
- #2619 入队合入；之后清 n-f-d504 工作树。
- D5-01 第 2 刀（终端环境净化合一、PATH 收进 `resolveLocalExecutable()`、SecretStore `state()` 成本）→ 第 3 刀（解钉、沙箱测试一次授权）。
- N-e：D5-03 枚举收口 + OAuth 合并（`n-line-ne-plan.md`）；N-h：D5-02 收口（等窗口）。
- 连接列表行样稿（先发统筹，与 U 对放置）。
- connector-host 申报方 `install_id` → `plugin_uuid`（UUID 窗口后）；D-19（等 W1-e `principal`）。
- 等 S 线：知识库去截断 + knowledge / connectors / web-search 进 `home.db`；模块 11 ①～⑤ 各按所列前置做。
- 等 X：重装清理用例、沙箱 https 代理死代码随删 plugin-sandbox 包清；BL-extension-host-abort-signal。
- 评审遗留：S6（进程组 pid 复用）已在本 PR 改为连启动时间一起核对；BL-mcp-dependency-caller-revoke 排在 BL-mcp-delegation-chain 之后。
- 待定：图片 HTTPS 回环按现行口径放行。
