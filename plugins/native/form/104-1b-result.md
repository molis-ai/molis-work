# 104-1b · Form 工作流交接

在 `lane/104-1b-form` 上以 `61fa69c305` 为修前基线。两个调用同时交接同一份内容，首个拿到回答后保存失败，**实际模型请求从 2 次降到 1 次，最终只保存首个回答对应的 1 份问卷或草稿**。首个在拿到回答前取消，仍在等待的调用可以接手。

## 改了什么

- [交接动作](src/content-actions.ts) 以前只记得正在进行的调用。保存失败时回执随事务回滚，等待者查不到问卷就会再次生成。现在同一操作人、项目、交接编号共用一次处理。拿到回答就保留原输入、回答和 `retain_for_retry` 返回的句柄。等待者先查已保存的回执，再核对输入、调用 `retry.recheck()`，用自己的写入资格重试保存。保存成功就释放句柄。旧调用的 `validateResult` 只在原调用内使用。
- [存储](src/store.ts) 和 [建表声明](src/database.ts) 在 Form 自有的 `form_copies` 回执中记录截断状态。结构异常时先提交可编辑草稿，再返回 `form.invalid`。重放仍能取得同一 `draft_id`、`json_invalid` 和适用的 `truncated`，中、英、日提示会说明原文位置和是否截断。沿用 1.0 前原位更新规则，没有迁移或兼容层。
- [起草](src/drafting.ts) 和 [动作返回](src/actions.ts) 保留异常原文及标记。存储层对题目标题只用去空白后的值判断是否为空，非空标题逐字保存，手填题目也保留首尾空白。空白题目的默认命名不变。
- 首次起草沿用现有复核。[运行时](../../../packages/plugin-runtime/src/model-service.ts#L231) 把原模型检查挂到本次动作，[Form](src/plugin.ts#L31) 在宿主事务中写入，[宿主](../../../apps/local-host/src/plugin-database-client.ts#L111) 在等待结束、写入和提交时复核。下方改绑测试验证了这条路径，没有再加一次 `validateResult()`，没有改公共层。

## 修前与修后

[并发测试](../../../tests/form-handoff-retry.test.ts) 通过宿主动作客户端调用内置 Form，使用隔离 Home 和本地 HTTP 模型端点。先阻塞首个请求，让等待者进入，再让 SQLite 唯一索引拒绝写回执。查库确认问卷一起回滚，解除故障后再放行等待者。端点按实际收到的请求计数，并用题目里的序号区分两份回答。前八项基线为 6 失败、2 通过。下表的交接用例省略共同前缀 `Form handoff waiter`。

| 用例 | 修前 | 修后 |
| --- | --- | --- |
| `retries only the rolled-back save` | 请求 2 次，保存第二份回答 | 请求 1 次，只有一份问卷，题目为 `Question 1`，重放指向该问卷 |
| `saves the original malformed reply as a single incomplete draft` | 请求 2 次 | 请求 1 次，原文逐字存入唯一草稿，未标为交接完成 |
| `keeps the truncated draft and its flags on replay` | 请求 2 次 | 请求 1 次，重放保留原文、草稿编号、两个标记和截断提示 |
| `refuses a changed model binding without sending again` | 请求 2 次 | 请求 1 次，连接变更拒绝写入 |
| `cannot reuse the paid answer for changed input` | 请求 2 次 | 请求 1 次，改正文被拒绝且零写入，原输入仍能保存首份回答 |
| `can generate when the initiator was cancelled before delivery` | 通过 | 通过。首个取消后零写入，等待者发起第 2 次请求，只存 `Question 2` |
| `can generate when the provider refused the first request` | 通过 | 通过。首个被拒绝后零写入，等待者发起第 2 次请求，只存 `Question 2` |
| `Form keeps a malformed draft verbatim in the action result and the editable question` | 返回值和入库题目都丢失首尾空白 | 请求 1 次，原文含空白、换行完整保留，返回两个标记 |
| `cannot write after model permission is revoked`、`cannot write after the plugin stops` | 基线未单跑 | 两项分别撤权和停用，均只有原请求，最终零写入 |
| [`Form's first draft cannot commit a stale answer after its last beforeEffect`](../../../tests/form-draft-binding.test.ts) | 基线未单跑，首次起草写入复核逻辑未改 | 在最后一次检查后、提交前改绑，收到 `actions.configuration_changed`，完整问卷未变。主动重开只追加新连接的题目 |
| [`P1-07`](../../../tests/form-draft-questions.test.ts) | 旧断言要求去掉空白，在保留原文后失败 | 同样的带空白输入，逐字核对返回原文、可编辑题目和入库结果，通过 |

## 验证与边界

Node 24.15.0、pnpm 11.9.0。构建与内置包更新成功，三个改动测试文件的严格类型检查通过。以下三批共 **78 通过，0 失败，0 跳过**。

```sh
pnpm --filter @molis-ai/molis-work-plugin-form... run build && node scripts/build-builtin-plugins.mjs
node scripts/run-tests.mjs --jobs 2 --verbose tests/form-handoff-retry.test.ts tests/form-draft-binding.test.ts tests/form-actions.test.ts
node scripts/run-tests.mjs --jobs 2 --verbose tests/form-draft-questions.test.ts tests/form-fixed-versions.test.ts tests/form-mcp.test.ts tests/form-runtime-routes.test.ts tests/form-fillpage-answer-length.test.ts
node scripts/run-tests.mjs --verbose tests/form-draft-retry.test.ts
pnpm exec tsc --noEmit --target ES2024 --lib ES2024,DOM,DOM.Iterable --module NodeNext --moduleResolution NodeNext --strict --skipLibCheck --types node tests/form-handoff-retry.test.ts tests/form-draft-binding.test.ts tests/form-draft-questions.test.ts
```

- 交接 10、绑定 4、动作 26、起草 24、固定版本 4、MCP 1、运行时路由 3、填写页长度 1、补问重试 5。动作测试输出过 `ui-text/text-no-context` 警告，未影响断言。未验证实际浏览器展示。
- 未保存的回答只留在本次插件运行的内存里。若写入一直失败直至插件停止，重启后无法用原句柄恢复。已提交的草稿和回执保存在数据库中。
- 本地端点验证了请求次数，没有调用真实收费供应商或核对账单。按范围未跑全量、浏览器批、远端 CI 或本人验收。未推送、未开 PR。
- 当前基线的 [104 路线书](../../../specs/post-anticorruption-roadmap/reference/batches/104.md#details-104-1) 缺少「104-1b 摸底」段，另从本地提交 `68efbce84c` 只读核对了该段。没有合入其他分支。
