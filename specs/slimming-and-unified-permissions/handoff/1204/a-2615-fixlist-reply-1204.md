# #2615 改动清单的答复 · A 线 12-04

新头 **34f85ee20b**（= e0ac68d2f5 清单改动 + merge main，含已合入的 #2600）。整轮 47447675712（a30cea19b6）已跑完，绿。

## 必须改

1. ⑧ 收窄：`assertModelKeyMayFollow`（`apps/local-host/src/model-provider-setup.ts`）先核 `own.credential_ref === connection.credential_ref` 且所选连接原钉点 `=== origin(own.base_url)`，不满足就在读密钥前拒（`connection-bound-pinned-reach-origin-create-new-connection`，三语词条恢复这一条）；再核有没有别处在用。列表、检查、保存三处共用同一个判断。
   - 新 S 用例：「S-model-key-follows a saved connection pinned elsewhere is not this provider's key: picking it for a new address is refused at list, check and save」：p、n 两条配置各在三处被拒，新地址与原钉点零请求，钉点不动。
2. S 行：改成「两条路由、三处入口」；「」里 6 个测试名从文件里逐字取。spec ASC-56 与 S-connector-candidate-key 的例外说明同步。
3. PR 正文：「由拒变放」只留第 108 条的三处，加一句「换选别的连接仍拒」和用例名。

## 同批带上

- paintUses：并进 `tests/function-scene-authoring.e2e.test.ts` PFG-19。在第一步时把用途从插件配置里关掉，回第三步后面板显示「启用」。反证：去掉 `setStep` 里的 `paintUses` 后，这条断言（第 290 行）变红。
- 孙会话不漏：子角色的工具只有 `childRoleTools`（`horizontal/agent-host/src/child-role-tools.ts:11-17`）或 `BUSINESS_HOST_TOOLS`（`packages/contracts/src/platform/plugin-agent.ts:25`），都没有 `dispatch-subagent`（只在 `:27` 的父角色集合里）；`assertChildRoleTools`（`run-start.ts:453`、`adapters/prologue-child-setup.ts:76`）守住这一点。所以子会话开不出孙会话，`purgeConversations` 不会漏。不用改代码。

## merge main

#2600 是 squash 合入的（头 142bc071e8，本分支早已含）。冲突的 22 个文件里，20 个在 142bc071e8 和 main 之间没有差别，取本分支版本；另外 2 个文档以 142bc071e8 为底三方合并，没有冲突。核过：合并带进来的改动和「142bc071e8 → main」的改动逐文件一致，没有多也没有少。

测试：本机定向 4 批，全过；health、api:update、merge:regenerate、secrets 都通过。公开 API 只剩改名（第 3 节）。
