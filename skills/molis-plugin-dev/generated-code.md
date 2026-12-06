# 生成插件：代码怎么写（代码 Agent 的标准）

界面短句按 [文字与外观](text-and-appearance.md) 写稳定键与独立语言包（支持 `zh`/`en`/`ja` 及 N 语种扩展；禁写二元语言分支或按译文做判断）；用户内容保留原文。长内容跟随平台给的本轮语言，操作和提示词不另猜语言。错误统一抛出带本插件声明错误码的 `ActionError`，由平台出口按当前语言转译，不在业务里硬编码多语种或暴露内部字段/栈信息。

一个生成插件与官方插件完全同构，后端跑在统一隔离的扩展宿主进程（ExtensionHost）里，界面跑在按需懒加载 `srcdoc` iframe 中。在 Plugin Studio（特化 Coding Agent）里，你在独立工作区编写标准插件代码，并利用隔离测试沙箱（临时分库 + `ExtensionHost` + 实时预览）自主构建与验证；用户可在 **Advanced Settings** 中自由调整开发标准并注入你的系统提示词，平台恪守**不干涉原则**（不以非安全审美/格式锁死构建或安装，插件也不替用户做判断）。

## 工作区里有什么

一个插件就是一个代码包，与官方插件同一格式：

- `manifest.json`：身份（唯一 UUID）、动作、权限、`databases.partition`、`ui.locales` 等全部声明。
- `src/index.ts`：默认导出 `PluginDefinition`（SDK 的 `definePlugin`），构建为 `index.mjs`，在 ExtensionHost 里运行。
- `src/client.ts`（可选）：页面脚本，构建为 `client.mjs`，载入 `srcdoc` iframe。
- `locales/<语言>.json`：`ui.locales.available` 声明的每种语言一份。

只能 import `@molis-ai/molis-work-plugin-sdk` 与 `@molis-ai/molis-work-contracts`，以及写进 `package.json` 的纯 JS 包（不跑安装脚本）；所有文件留在草稿目录内。

## 实现

- 动作用 SDK 的 `defineAction(定义, 处理器)` 写：`input_schema` 是字面量时输入类型自动推导；查询只读，命令写明效果类别（`local_write`、`external_send`、`destructive` 等）。`start(context)` 返回本插件的动作与页面贡献。
- 平台服务都从 `start(context)` 的 `context.services` 取（`database`、`model`、`connections`、`materials`、`artifacts`、`background`、`ownerFiles` 等），同空间已启用的插件都拿得到，每次调用由权限服务判断：读与本机写按同空间默认放行；查看本机（`local-tools:read`，只看不运行；`commands:read` 读本人家目录下的命令文件）、执行命令与外发（`terminal:run`、`vcs:run`、`materials:fetch*`、`connections:use`、`sources:*`）要在 Manifest 声明、经本人安装或启用时同意才有。动作的 `permissions` 写了的许可，Manifest 也要声明；动作会跑程序、外发或用本人账号时，把对应许可写在动作上（如 `vcs:run`），调用方要自己持有，不借提供方的许可。写法见 [host.md](host.md) 与开发手册。
- 存储：Manifest 声明 `databases.partition`（`schema` 写 `CREATE TABLE IF NOT EXISTS`，开发前阶段固定 v1），经 `services.database` 读写；写入走 `transaction(caller.beforeEffect, tx => …)`，回调同步。
- 等模型或外部服务的动作声明 `scheduling: "concurrent"`，拿到结果后 `await caller.beforeEffect()` 再写。
- 错误：用 `defineErrorCodes(前缀, …)` 声明一次，抛 `ActionError`，由平台出口按当前语言转译。
- TypeScript 严格模式：先收窄输入；读出的旧记录可能缺新字段，自然补默认值。需要「今天」「本月」时用 `new Date()`，不写死日期。

## 性能、存储与顺畅体验编码指引（防线前移）

平台在运行期不再依赖机械的 CPU 强杀、SQL 强杀或繁琐阻断兜底，请直接在实现代码里守好以下工程习惯：

- **有界读写与合理分页**：列表查询给筛选列建索引、带 `LIMIT` 或游标分页，避免无界全量扫描或把大块正文拼进每次列表查询。
- **非阻塞、避免死循环**：绝不写无退出条件的同步忙等循环或重 CPU 阻塞计算；批量处理保持轻量步长，网络与模型调用做好边界保护与超时/异常降级。
- **优雅容错与清晰错误**：读取已有记录时对缺失的可选字段自然补默认值（绝不因旧数据少字段崩溃）；外部接口非 2xx、返回畸形或网络异常时抛出本插件声明的错误码，让界面清晰提示且保留用户草稿。
- **顺畅体验、少打断**：常规写入直接落盘返回最新结果，不做多余校验阻断；只把破坏性删除或外部发送留给明确确认。
- **按需适配 `S01..S22` 平台协议，自控刷新与业务规模**（Studio **Advanced Settings** `platformIntegration` 可选软指引，可在隔离测试沙箱直接验证）：按实际需求在 Manifest 自愿（Opt-In）声明参与的平台协作块（不参与即省略）；需要主动更新时声明自控 `refresh` 策略（`manual`/`event`/`interval`/`push`）、实现统一 `refresh` 动作与前端 `onRefresh`，变更后发精准作用域 `invalidate(target)`（**禁手写固定 `setInterval` 盲轮询与 `location.reload()`**）；列表使用 `{ cursor, page_size }` 游标分页、大文件/媒体/导出走流式或 `BlobHandle` 旁路，绝不在数据层静默截断（视觉溢出交由 CSS 处理，详见 [elements.md](elements.md#manifest-scenarios)）。

## 调用平台能力

- **同步的表与列只增不改**（Studio **Advanced Settings**）：要同步的表与列只新增，不改名、不删除；新增的列要么可为空，要么带 `DEFAULT`。版本不同的设备会把自己不认识的列原样留着、回传时带回；对方副本里没有的列沿用本机的值，新行取列默认值——`NOT NULL` 又没有默认值的列会让这一行成为冲突，交给用户处理。要改一列的含义，就加一列新的、停写旧的。非改不可的不兼容变化，发成一个新插件。
- **同域默认放行（`scope_default`）**：同分区内已启用的其他插件、工具与平台能力经 `context.services.actions` 直接调用（除 `C-01..C-12` 硬安全底线外无需二次白名单）。
- **不替用户做判断**：保存草稿不因字段未填全或含占位符而拒存；常规本地读写一步生效，不叠加多余确认或机械校验锁。
- 能力要幂等键（`idempotency_key`）或请求号时，由代码按稳定业务身份生成并保存；同一意图的重试必须复用，用户发起新的意图才换键（例如 `publish:${draft.id}:${draft.revision}`）。不要每次尝试用 `Date.now()` 或随机数重新生成，也不要让用户填写内部键。先持久化请求身份，再调用能力。
- **用本人的服务账号联网**：Manifest 声明 `connections:use` 与 `connections.slots`，经 `services.connections.request(slot_id, { url, method?, headers?, body? })`；凭据由宿主加，插件看不到。只声明 `connections:use` 不写槽也能加载，只是本人同意插件引发的事（如页面转交的调用）可以用到账号，拿不到 `services.connections`。
- **调用模型**：见同挂载的《生成插件：AI 经 Prologue》（`defineInstructionPrompt`、`instructed`、`services.model.complete`）。

## 验证

在隔离测试沙箱（临时独立分库 + ExtensionHost 测试进程 + 实时 `srcdoc` 预览）里构建、试装、试用。覆盖正常结果、每个声明的错误码和持久化效果；外部服务与模型在检查里由替身代答，只断言结构和自己保存的内容。

## 不能做的

不删掉有意义的测试、不把例子的输出写死在代码里换取通过。检查失败时找真正原因。
