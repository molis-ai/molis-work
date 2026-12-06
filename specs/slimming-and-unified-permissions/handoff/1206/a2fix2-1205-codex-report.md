# 第 113 批 A2 · 两项 S- 断言（负责人 Codex）

PR #2645 的本地交付提交为 `3fe5701139c5a330efe03c556ba026ac13898b0d`，父提交为 `1c9ab21ca6b035e139b05f99a1814c41d40f2b71`。改动限于两个指定测试和 `docs/system/security-invariants/S-15.md`。提交末行已核对为 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。[可直接粘贴的 PR 正文小节](./a2fix2-1205-pr-body.md)

## 接收提交

原工作树写 `index.lock` 和 `FETCH_HEAD` 均被沙箱拒绝，目前干净停在父提交。原仓库已验证 [Git bundle](./a2fix2-1205.bundle)。同一父提交的独立干净检出已实际快进到交付提交，收到的三个文件与实测文件逐字节一致。统筹在指定工作树执行以下命令即可接收。

```sh
cd /Users/yijun/code/molis-work/.claude/worktrees/113-a2-1205
git pull --no-rebase --ff-only '/Users/yijun/Library/Application Support/Claude/side-session-notes/local_cda38eb8-f465-4782-b1f0-2e096bb6802f/a2fix2-1205.bundle' a/113-a2-roles-memory
```

## 验证与待跑

- Node 24.15.0、pnpm 11.9.0。构建通过，打包时有两条既有的 xterm 默认导出告警。健康门禁、S- 文档引用检查和测试类型基线均通过。全仓类型基线仍为 3393 条已知诊断，两份改动文件的定向类型诊断与父提交相比没有新增。
- 在独立临时 Home 和文件密钥后端下，33 个离线用例全部通过。工作流委托 1 个、本地 Web 动作 2 个、MCP 授权 11 个、角色作用域 5 个、角色服务 12 个、Coding 角色访问 2 个。
- 真实 Host 与临时数据库中，工作流目录和调用给出原码与原删除原因，未授权 MCP 经网关使用的授权服务调用返回 `mcp.action_revoked`。两次拒绝后均严格比对了完整角色目录和正文。资料路由的精确动作可发现、在允许清单内且授权复查通过，另一提供方的两次拒绝均为 `actions.forbidden`，处理器调用 0 次。
- 已逐行比对父提交的工作流、MCP 拒绝断言和 Todo 撤权段，以及另一提供方的拒绝断言和处理器计数。S-15 文档同步改为现行的角色正文读取动作。S-irreversible-callers 文档已描述现行的角色删除动作。

两个仓库标准测试命令均在创建回环监听时得到 `listen EPERM 127.0.0.1`，未进入用例。完整 HTTP 和 MCP 跨进程传输交给统筹在可监听端口的环境复跑。

```sh
node scripts/run-tests.mjs tests/workflows-delegation.test.ts
node scripts/run-tests.mjs tests/local-web-actions.test.ts
```
