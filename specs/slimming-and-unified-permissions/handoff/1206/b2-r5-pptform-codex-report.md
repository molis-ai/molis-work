PPT 和 Form 的统一刷新与分页适配已完成，改动留在工作树中。两个插件共改了 4 个分页动作。Manifest 和动作权限已逐项对照 HEAD，与在途 PR #2627 重叠的文件里没有改动权限。

`git diff --check` 通过，中、英、日三份词条的键一致。对 48 个 TypeScript 文件做了只读检查，插件源码没有诊断，测试文件的 9 处诊断与 HEAD 相同。按要求未安装依赖、构建或运行测试。

**评审合入前有一处已知冲突。** 两条受保护的 `S-47` 断言仍读取 `form.list` 的旧字段 `.forms`，按新合同会失败。原断言已保留，具体位置见 Form 第 5 节。其他共享消费点列在各插件第 6 节。

## 一、PPT

本节 `src/` 和 `locales/` 均相对 `plugins/native/ppt/`。

### 1. Manifest 刷新声明

| 位置 | 声明 | 理由 |
|---|---|---|
| 目录 `ui.views[directory]` | `revalidate_on_visible: true` | 手动刷新和重新可见时重读已展开的目录。收到对象失效时，只读指定演示稿。见 `src/manifest.ts:78`、`src/browser/list.ts:109`。 |
| `search.sources` | `revalidate_on_visible: true` | 搜索条目引用演示稿的版本。标题、幻灯片或固定版本变化后，搜索需要收到 `search` 失效。见 `src/manifest.ts:32`、`src/search.ts:29`。 |

两处均读本地数据，省略 `refresh.action`。没有配置定时、焦点或额外事件触发。PPT 没有首页、总览、主线或徽标投影。

### 2. 命令与失效

下表动作均以 `ppt.` 开头，通知对象为 `{ kind: "presentation", id }`。

| 动作 | `invalidates` | 发送时机与依据 |
|---|---|---|
| `create`、`outline`、`outline_ai`、`promote`、`content.create` | `["self","search"]` | 成功后新增演示稿、写入幻灯片或固定版本。宿主从动作结果提取对象 ID。见 `src/actions.ts:35`、`src/content-actions.ts:13`。 |
| `update`、`delete`、`content.receive`、`placement.put`、`placement.remove`、`artifacts.continue` | `[]` | 事务实际插入、修改或删除演示稿后补发 `self, search`。相同内容保存保留原版本，交接或复制重放、重复移出、失败回滚都不发。见 `src/store.ts:126`、`src/store.ts:186`、`src/actions.ts:145`、`src/content-actions.ts:63`。 |
| `artifacts.pin` | `[]` | 固定版本成功后，按输入 `subject_id` 补发 `self, search`。该动作的返回值只有成果信息。见 `src/actions.ts:152`。 |

条件通知在事务返回后发送，发送前检查取消和当前授权。读取和导出动作不发失效。见 `src/plugin.ts:28`、`src/refresh.ts:13`。

### 3. 分页

| 动作 | 新合同与游标 | 页面用法 |
|---|---|---|
| `ppt.list` | `PageRequest → Page<PptRecord>`，附 AI 可用状态。按 `(updated_at, id)` 降序，以末项的两个值续读。 | 默认 50 项，目录提供「显示更多」。整面刷新保留已展开深度和滚动位置。见 `src/actions.ts:55`、`src/store.ts:67`、`src/ui.ts:93`、`src/browser/list.ts:91`。 |
| `ppt.outline_pages` | `PageRequest → Page<OutlineDocument>`，附 `unavailable_reason`。按 `(updated_at, id)` 降序，空时间排在最后。 | 打开的大纲选择器沿 `next_cursor` 读完，刷新后保留仍存在的选项。每次异步读取后检查取消。见 `src/actions.ts:169`、`src/browser/outline.ts:84`。 |

两种游标都不需要回查上一页末项。`ppt.search.entries` 和侧栏 `ppt.files.entries` 保留各自公开合同。见 `src/pagination.ts:14`、`src/search.ts:16`。

### 4. 删除的旧行为

- 移除了 `molis:placement-changed` 和模型就绪时的整表重读。放置变化走 `host.onRefresh`，模型就绪只更新 AI 按钮。对象选择支持打开当前分页以外的演示稿，`beforeunload` 继续保护未保存编辑。见 `src/browser/events.ts:10`、`:31`、`:39`。
- 放映离开页面时，通过 `scope.whenVisible` 的清理回调退出，删除了原来的 250 ms 守望定时器。收到失效时，页面保留编辑草稿、当前幻灯片和滚动位置，并处理移出后才返回的自动保存。见 `src/browser/present.ts:101`、`src/browser/list.ts:130`。
- 客户端包测试移除了对旧放置事件字符串的断言。原目录 SQL 没有固定行数截断，也没有随本次改动失效的错误码或旧词条。新增按钮和分页输入提示均已补齐三语。见 `tests/ppt-client-bundle.test.ts:47`、`locales/zh.json:75`。

### 5. 修改的测试与断言

| 已有测试文件 | 断言覆盖 |
|---|---|
| `tests/ppt-actions.test.ts:254` | 用独立数据库连接在通知发出时读取演示稿，核对提交后的标题、精确 topics 和 subject。覆盖相同内容保存、取消、工作流交接重放、复制重放、复制凭据写入失败后的整笔回滚，以及重复移出。 |
| `tests/ppt-actions.test.ts:302`、`:178` | 57 份相同时间戳的演示稿跨过默认页，删掉末项后仍精确读到剩余 ID。另覆盖坏游标，以及真实 Pages 文档选择器删锚点后的续读。 |
| `tests/ppt-actions.e2e.test.ts:147` | 改为执行真实移出动作。先观察目录行消失，再释放延迟的自动保存回包，检查编辑器保持关闭，另一份演示稿仍可打开。 |
| `tests/ppt-mcp.test.ts:39`、`tests/ppt-client-bundle.test.ts:47` | MCP 从 `items` 核对列表内容。客户端包继续检查共享请求入口，移除旧事件标记。 |

涉及编号的 `SYS-15-V1` 对象恢复用例保留原断言。见 `tests/ppt-actions.e2e.test.ts:15`。

### 6. 保留的上限、平台能力与外部消费方

- 保留标题 80 字、单条要点 200 字、每页 12 条要点、备注 2,000 字、大纲 20,000 字，以及单次请求体上限。这些约束作用于内容或一次输入。见 `src/content-actions.ts:54`、`src/actions.ts:29`、`src/manifest.ts:20`。
- 工作流内容站的 `list` 公共合同仍返回整表数组。PPT 大纲选择器对页面提供分页，但每次取页仍需读取上游内容站并排序。端到端分页需要扩展共享合同及其工作流消费者。见 `src/plugin.ts:41`、`packages/contracts/src/platform/workflow-content.ts:65`、`plugins/native/workflows/src/content-client.ts:122`。
- 跨端同步提交由宿主发出无 `subjects` 的 `self` 通知。若要让同步写入也精确通知演示稿及搜索，需在宿主提交点提供对象和 topic。见 `apps/local-host/src/runtime-sync-registration.ts:68`。
- 共享生命周期测试仍读取 `.presentations`，需要随新合同改读 `.items`。仓内未发现其他生产包直接读取这两个动作的旧字段。见 `tests/shipped-plugin-lifecycle-content.test.ts:15`。

## 二、Form

本节 `src/` 和 `locales/` 均相对 `plugins/native/form/`。

### 1. Manifest 刷新声明

| 位置 | 声明 | 理由 |
|---|---|---|
| 目录 `ui.views[directory]` | `revalidate_on_visible: true` | 手动刷新和切回页面时保留展开深度。收到对象通知时只读指定问卷，若正打开它的结果页，再刷新答卷。见 `src/manifest.ts:84`、`src/browser/list.ts:151`。 |
| `search.sources` | `revalidate_on_visible: true` | 搜索收录问卷标题、说明、题目、选项和版本。答卷只属于问卷结果，因此提交答卷只需通知所属问卷。见 `src/manifest.ts:43`、`src/search.ts:20`、`:27`。 |

两处均省略 `refresh.action`，没有额外事件、定时或焦点触发。Form 没有首页、总览、主线或徽标投影。

### 2. 命令与失效

下表动作均以 `form.` 开头，通知对象为 `{ kind: "form", id }`。

| 动作 | `invalidates` | 发送时机与依据 |
|---|---|---|
| `create`、`questions.add`、`promote`、`content.create` | `["self","search"]` | 成功后新增问卷、题目或固定版本。宿主从结果提取问卷 ID。见 `src/actions.ts:31`、`src/content-actions.ts:13`。 |
| `update`、`delete`、`publish`、`close`、`questions.draft` | `[]` | 正文、版本或收集状态实际变化后补发 `self, search`。相同保存、重复发布或关闭、AI 追问与拒绝不发。见 `src/actions.ts:120`、`src/store.ts:150`、`:163`、`:193`。 |
| `content.receive`、`placement.put`、`placement.remove`、`artifacts.continue`、`artifacts.pin` | `[]` | 交接、放置或从成果继续，在对象实际写入后补发 `self, search`。固定版本成功后按输入问卷 ID 补发。见 `src/content-actions.ts:39`、`src/actions.ts:151`、`:161`。 |
| `submit`、`answers.import` | `[]` | 至少一份新答卷提交成功才补发 `self`，对象为所属问卷。重复提交、重复文件、整批拒绝不发，混合导入只发一次。见 `src/actions.ts:108`、`:137`、`src/store.ts:237`、`:348`。 |

条件写入在事务提交后通知，并复核取消与授权。CSV 和离线填写页导出均为只读。见 `src/refresh.ts:12`、`src/plugin.ts:27`、`src/actions.ts:140`。

### 3. 分页

| 动作 | 新合同与游标 | 页面用法 |
|---|---|---|
| `form.list` | `PageRequest → Page<FormRecord>`，附 AI 可用状态。按 `(updated_at, id)` 降序。 | 默认 50 项，支持「显示更多」，刷新保留目录深度。见 `src/actions.ts:50`、`src/store.ts:96`、`src/ui.ts:67`。 |
| `form.results` | `{ id } & PageRequest → Page<FormSubmissionRecord>`，附 `analysis`。在所属问卷内按 `(submitted_at, id)` 降序。 | 答卷单独「显示更多」。第一页统计整份问卷的来源、逐题数量及评分，展开后续页只增加明细。刷新保留答卷深度，CSV 仍导出全部答卷。见 `src/actions.ts:62`、`src/store.ts:359`、`src/browser/results.ts:99`、`src/ui.ts:155`。 |

两个游标都能越过已删除的末项。`form.search.entries` 保留搜索合同。见 `src/pagination.ts:14`、`src/search.ts:27`。

### 4. 删除的旧行为

- 移除了放置变化、模型就绪时的整表重读。模型就绪只更新 AI 加题按钮。保留移出前保存的 `placement-flush`、离页草稿保护，以及按 ID 打开编辑、预览或结果面板的选择处理。见 `src/browser/client.ts:50`、`:52`、`:70`、`:75`。
- 删除文本和日期答案预览只取最后 3 条的截断，现随已加载答卷展示。定向刷新保留未保存的编辑和预览答案，异步请求取消后不重绘。见 `src/browser/results.ts:56`、`src/browser/list.ts:155`。
- 客户端包测试移除了旧放置事件标记。未发现随本次改动失效的错误码或旧词条。「显示更多」及分页输入提示均已补齐三语。见 `tests/form-client-bundle.test.ts:47`、`locales/zh.json:101`。

### 5. 修改的测试与断言

| 已有测试文件 | 断言覆盖 |
|---|---|
| `tests/form-actions.test.ts:116`、`:379` | 删除事务失败后数据保留且不发通知。独立数据库连接核对通知当刻的问卷版本和答卷数，区分 `self, search` 与仅 `self`，覆盖重复操作、取消、请求冲突和混合导入。 |
| `tests/form-actions.test.ts:424` | 各用 57 条相同时间戳的问卷和答卷验证跨页、删除锚点和末页结束。首页评分统计覆盖全部 57 份答卷，删除一份后总数变为 56。坏游标返回结构化错误。 |
| `tests/form-draft-questions.test.ts:55`、`:66` | AI 追问时零通知，拒绝后继续完成的整条路径只有一次实际加题通知，且目标为该问卷。 |
| `tests/form-placement-flush.test.ts:98`、`:119` | 「显示更多」使用返回的游标，手动刷新保留两页。定向通知只请求 `/forms/f1`，保留未保存标题。读取中取消后原 DOM 行保持不变，移出前仍会保存。 |
| `tests/form-runtime-routes.test.ts:42`、`tests/form-mcp.test.ts:69`、`tests/form-fillpage-answer-length.test.ts:224`、`tests/form-client-bundle.test.ts:47` | 路由、MCP 和浏览器夹具切换到 `items`，继续检查项目隔离、答卷快照和长回答；包测试移除旧事件标记。 |

**受保护编号单列。** `S-47` 的两条共享断言分别访问 `.forms.length` 和 `created.forms.length`，与新的 `items` 合同直接冲突，已按要求停在这两处并保留原文。插件内 `S-15` 的授权断言及 `FSS-35` 的端到端用例均保留。见 [S-47 第一处](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pptform/tests/runtime-plugin-http-discovery.test.ts:395)、[S-47 第二处](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-pptform/tests/runtime-plugin-http-discovery.test.ts:644)、`tests/form-actions.test.ts:23`、`tests/form-actions.e2e.test.ts:13`。

### 6. 保留的上限、平台能力与外部消费方

- 保留 AI 草拟一次最多 4 道澄清题、模型交互文案规整、请求 ID 与单次请求体上限。这些约束不限制问卷目录、问卷题数或答卷数量。见 `src/drafting.ts:71`、`src/actions.ts:24`、`src/manifest.ts:22`。
- `form.content.list` 继续履行工作流整表数组合同。跨端同步与 PPT 共用同一宿主提交点，当前只发无对象的 `self`。见 `src/content-actions.ts:41`、`packages/contracts/src/platform/workflow-content.ts:65`、`apps/local-host/src/runtime-sync-registration.ts:68`。
- 除上述 `S-47` 外，共享生命周期测试和 MCP 目录测试仍读 `.forms`，文档插件测试仍读 `.submissions`。另有两条共享断言锁定了 Form 请求函数的三个实参，新实现用第四个参数传递 `AbortSignal`。这些位置均留给评审方统一处理。见 `tests/shipped-plugin-lifecycle-content.test.ts:18`、`tests/mcp-action-catalog.test.ts:190`、`tests/document-plugins-limits.test.ts:76`、`tests/personal-plugins-review-fixes.test.ts:233`、`:235`。