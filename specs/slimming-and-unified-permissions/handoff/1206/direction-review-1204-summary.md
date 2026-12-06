# 方向审阅总报告 · 12-04（8 个草稿 PR）

意见文件都在本目录 `/Users/yijun/Library/Application Support/Claude/side-session-notes/local_cda38eb8-f465-4782-b1f0-2e096bb6802f/`。原定目录 `.claude/worktrees/_113-notes/` 被会话钩子拦下（判定为别的会话的工作树），所以改放这里。

| PR | 结论 | 必须改 | 文件 |
| --- | --- | --- | --- |
| #2628 P3 | 方向对，有必须改 | 4 | direction-review-1204-2628.md |
| #2622 B1 | 方向对 | 0（3 条建议） | direction-review-1204-2622.md |
| #2627 X-3 | 方向对，有必须改 | 1 | direction-review-1204-2627.md |
| #2624 C 批二 | 方向对，有必须改 | 1（与 #2625 交叉） | direction-review-1204-2624.md |
| #2625 B2 | 方向对，有必须改 | 1（与 #2624 是同一条） | direction-review-1204-2625.md |
| #2623 U 第三段 | 方向对 | 0 | direction-review-1204-2623.md |
| #2626 B2 | 方向对，有必须改 | 2 | direction-review-1204-2626.md（Sonnet 初读，我抽查核实） |
| #2604 S3 | 方向对，有必须改 | 2 | direction-review-1204-2604.md（Sonnet 初读，我抽查核实） |

## 跨 PR 的共性问题

1. **「插件有没有某项许可」读的是安装记录，不是统一权限服务（同一件事三条线）。**
   - #2628：`exec`/`external_send` 类平台服务，靠 `holdsPermission` 读 supervisor 里的安装授予，还新增了 `via: "install_grant"`。
   - #2604：`attentionOwnersOf` 用 `record.grants.includes("attention:write")` 判断谁是条目主人。
   - #2627：`terminal:run`、`local-tools:read` 的安装同意没有记进权限服务，只有 `local:files`/`local:network` 记了。
   - 正确的样子 #2627 自己已经写出来了：`recordInstalledLocalAccess` 在安装时把同意写成权限服务里的长期授权。建议统筹定一处，把「安装同意 → 权限服务长期授权」做成通用的一步（由 P 线或 X 线做，另一条线接），#2628 的判定和 #2604 的主人判断都改成只问权限服务。依据：§2.4 不变量 ⓪、§3.4 第 2 条（决定 77）。
2. **同一条判据两份实现**：「插件能用哪些文案键」（本前缀 + 共用拒绝句）在 #2624 写在 `plugin-refusal-door.ts`，在 #2625 写在 `ui-error-words.ts` 的 `pluginRefusalWords`，两者还会在 `ui-error-words.ts` 冲突。收成一个函数，由后合的那条改。
3. **「这个分区在跑哪些平台」的内存登记长出了第三份**：#2628 加了 `serving`/`servingProjectPluginPlatforms`，#2622 加了 `partitionEventBuses`，原来已有 `currentProjectPluginPlatforms`，三份都在 `apps/local-host/src/project-plugins.ts`。建议只留一处，后合的并进先合的。
4. **`plugin: false` 的收口没有总账**：#2613 新加的四组（assistant rules、plugin-studio、judgment-rules、images）P3 还没收；main 上原有的 21 处没有挂到任何线。按口径不能留到 113 出口，建议统筹排一张表。
5. **范围夹带**：#2626 的分支里带着 Schedule 的产品改动（`ce5b876865`，错过 7 天的提醒标「已跳过」），标题和正文都没提；#2625 也改了 Schedule。请 B2 写手理清两个分支的 Schedule 改动。

## 需要统筹拿主意的（不是我能定的）

- 第 1 条由哪条线做「安装同意 → 权限服务」。
- #2604 的 detail 大小与键名检查：我判断为平台静默截断，应该删掉或改成软提示；如果写手说键名黑名单守的是 C-02 或 C-05，请统筹定留不留。
