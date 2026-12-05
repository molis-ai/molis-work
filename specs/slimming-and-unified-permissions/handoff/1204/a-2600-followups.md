# #2600 入队后 A 线后续（统筹第三次复看建议，12-04）

#2600 停在 b19df53da6，不再推。以下随「删项目留子会话」小 PR 或改名 PR 一起带。

1. 试跑与样例增删改走项目 api（`client-events.ts:255,265,282` 的 `req` → `write`）。
   核对结论：
   - **结果等价**：都写同一份 Home 规则库；`service.preview` 不看调用方空间；样例增删的 `mayEdit` 对本人在 home 与 partition 两种作用域都放行。
   - **不同点**：
     - 走 Home 时调用方没有 `project_id`，用的是 Home 绑定（`["functions:invoke","functions:manage"]`）；走项目时带项目引用，用的是 `HOME_ACTION_PERMISSIONS` 加 `functions:manage`。
     - 权限检查的作用域是 home 而不是这个项目的 partition。
     - 按调用方空间记账的东西（工作记录与计费归属）可能归 Home 而不是项目。这一条只是推断，没有逐行核实。
   - 保存、删除、目录、用途已走项目，三处试跑与样例对齐即可，并去掉这处不一致。
   - **统筹 12-04 认可，附条件**（放在 #2600 合入后的后续 PR 里，#2600 本身不动）：
     - PR 正文写明权限作用域由 home 改为项目分区；
     - 补一条从项目页试跑的用例：断言请求走 `/projects/<id>/api/functions`，并且该项目里的插件没有这项许可时被拒；
     - 「工作记录与计费归属落在哪」这条推断要逐行核实，再写进正文。
2. 切到第 3 步「用」时重绘一次用途面板（`paintUses(sel)`）：别处停用后，现在保存时不再随之刷新。
3. C-09 用例补「不碰盘」断言：拒绝后库文件与修订不变。这样把提交回退成读库时用例会变红，不能再保持绿。
4. `tests/fixtures/runtime-grants.ts` 的 `setInstallGrant` 绕过监督器，之后 `grantsOf` 读到的是旧值。改成经监督器重启，或至少写注释说明，免得以后用它测 `holdsPermission` 出现假绿。
5. runScene 与 usages 对「缺失」报的码不一致，归 C 线，已登记在 113，A 线不做。

## 12-04 落地

1–4 已做，在 PR #2615（`a-line/113-batch-after-d16`，头 b2c7639961，叠在 #2600 上），一起带的还有：删项目清子会话（463b2090e4）、改名 `functions.rule.<key>`。

- 第 1 条：
  - 归属逐行核过。工作记录现在记在项目上；计费不变，仍用 Home 的同一个 TypeSafe 密钥，不按项目记账。
  - 「插件没有许可被拒」在规则页上测不了（规则页是本人在调用），已由 RAC-2910 覆盖（`tests/feed-capture.e2e.test.ts`）。正文写明了这处偏差。
  - W2-18-FUNCTION-LATE-01 的期望路径改为项目路径（预期变化）。
- ⑧ 没做，方向写在 `a-line-08-key-origin-direction-1204.md`，等 P 审、统筹定。
