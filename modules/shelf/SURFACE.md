# Shelf 置物架入口

文件入库与提取任务沿原 Action 传递 signal/beforeEffect；PDF 预览、文字层和 OCR 由 Host 注入公共材料口。所有选中材料逐项提取并保留不完整提示，取消/撤权/副本变化不保存迟到结果或失败成果。右栏按材料、结果、剪贴板分组，单击在当前行下方展开，重复单击收起。放大阅读、编辑副本、确认和对照在原面板内完成。

置物架将材料、结果和剪贴板接入 Molis 的目录与工作面。交互关系和通用视觉见[设计指南](../../docs/design/DESIGN.md#product-surfaces)。

内置 Manifest 跟随产品 0.1.0，`copies` 集合同步明确选中的材料、结果和终态任务。`shelfSyncDocument` 复用 Module 的当前 v1 目录与原子文件端口，不自行联网或另建业务库；设置和剪贴板仍只在设备。实际 Home 动作与共同 Host 目录接线、临时 Rust/D1/R2 往返见 `tests/security-invariants-shelf-sync.test.ts` 与 `apps/sync-worker/shelf.test.mjs`。这些是隔离验证，不代表公网部署或真实双设备验收。

包名：`@molis-ai/molis-work-module-shelf/surface`。工作区内部包，通过仓库构建和 Host 装配使用。

## 一次典型调用

页面经插件自己的路由（Manifest 声明，[src/routes.ts](src/surface/routes.ts)；Home 页 `/api/platform/shelf/…`，项目页 `/projects/<id>/api/platform/shelf/…`）读快照、放入材料、跑任务、取文件，每条路由绑一个动作；Host 不再有 `/api/shelf`。快照带上本机 Agent 状态和整张 Recipe 表，动作栏按选中材料挑该用的动作。插件不写项目 Goal。在项目内可预览并确认「存到项目资料」：Shelf 经成果库公开的文件导入动作（`ARTIFACT_FILE_IMPORT_ACTION`，`src/home-plugin.ts`）把当前完整文字存成项目成果库里的一份导入文档，项目里的 Agent 都能经项目资料（`knowledge.*`）找到，人也能在输入框的项目资料选择器里选它。重复保存未变正文复用版本，编辑产生新版本；个人架子的编辑、隐藏或移除不改项目里存下的那一份。PDF/图片先使用已有提取动作转成文字。

## 从哪里读代码

公开入口是 [src/index.ts](src/surface/index.ts)。

| 文件 | 用途 |
| --- | --- |
| [src/ui.ts](src/surface/ui.ts) | 目录与工作面 HTML |
| [src/styles.ts](src/surface/styles.ts) | DropAgent 表面样式 |
| [src/browser/](src/surface/browser) | 页面的客户端（TypeScript，`tsconfig.browser.json` 检查，esbuild 从 `factory.ts` 打成 `dist/shelf-client.js`）：选择、多选、动作栏（`bar.ts`）、确认（`confirm.ts`）、运行（`run.ts`）、与打开的项目交换（`result.ts`）；页面状态在一个 `ShelfPage` 对象里（`types.ts`），请求只经 `molisWorkRequest`（`request.ts`） |
| [src/browser/settings/](src/surface/browser/settings) | 设置页的客户端，随 `src/surface/browser/factory.ts` 一并打入 `dist/surface/shelf-client.js`，由 [src/surface/surface.ts](src/surface/surface.ts) 读出后交给设置页 |
| [src/surface/surface.ts](src/surface/surface.ts) | 读 `dist/surface/shelf-client.js`，交给工作台的工厂 `SHELF_CLIENT_FACTORY_SCRIPT` |
| [locales/zh.json](locales/zh.json)、[locales/en.json](locales/en.json)、[locales/ja.json](locales/ja.json) | 页面文字的稳定键（中/英/日三语），`tests/plugin-client-bundles.test.ts` 钉住 |
| [src/routes.ts](src/surface/routes.ts) | HTTP 路由表 |
| [src/settings-ui.ts](src/surface/settings-ui.ts) | 六段用途堆叠的设置页 |

可对照 [apps/workbench/src/shell-page-renderer.ts](../../apps/workbench/src/shell-page-renderer.ts) 与 [src/route-handlers.ts](src/surface/route-handlers.ts)。

## 接入与边界

不依赖 Goals / Artifacts 实现。存进项目的文字是项目里的导入文档，由 Host 以调用者身份写入；全局 Shelf 未绑定项目时不能保存；个人副本由 Home 实例管，项目一半（存到项目资料、接收 Coding 成果）由 `createShelfPlugin` 在正式 Runtime 中启动，使用原 grants 与持久连线服务。样式不吃 Coss `interaction-texture`，新确认入口使用共享控件。

项目内通过「更多 → 接收项目成果」接收项目里的固定成果或过程项：只列产出方在 Manifest 标了 `copy_out` 的类型（例如 Coding 的固定报告与固定变更），宿主每次调用给出，Shelf 不点名任何插件的类型；用户查看完整正文并明确接收后才创建个人副本。Host 校验生产者与固定身份，提交时重读原对象并核对预览指纹，浏览器不能提交替代正文。副本保存原项目、精确版本与内容指纹，提供「查看原固定成果」；再次接收同一版本复用已有副本并保留编辑。归档或不可用来源拒绝新接收，已有副本独立保留。之后保存项目材料仍携带原来源，不自动执行或验收 Goal。

工作区依赖：`@molis-ai/molis-work-contracts`。

## 本地开发

```bash
pnpm --filter @molis-ai/molis-work-module-shelf/surface typecheck
pnpm --filter @molis-ai/molis-work-module-shelf/surface build
pnpm test:run tests/shelf-plugin.test.ts tests/shelf-project-knowledge-http.test.ts tests/shelf-project-results-http.test.ts tests/shelf-client-boundaries.e2e.test.ts
```

## 开发要求

- 负责：Shelf 目录、预览与副本任务界面。
- 不负责：Goal 与 Artifact 的事实和 Store、桌面轮盘与热键。
- 公开入口：`@molis-ai/molis-work-module-shelf/surface`（`src/index.ts`，经 `dist` 导出，不深入 `src/` 导入）；合同 `@molis-ai/molis-work-contracts/platform/plugin`。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-module-shelf`、`@molis-ai/molis-work-plugin-sdk`（动作声明与路由绑定、页面部件和共用失败视图）；第三方依赖见 `package.json`。方向：只依赖合同、SDK 与声明过的 Module/Service/UI 包；不导入另一个插件的实现（[包边界规则](../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 不变量：
  - 架子的文件声明是 `SHELF_OWNER_FILES`（`catalog.json`、`files/`，以及启动时只清空、不再写入的旧 `jobs/`，插件包导出）。Home 动作和项目里的动作（存到项目资料、接收项目成果）都由 Shelf 的 Runtime 实例提供（`src/registration.ts` 的 `runtime`，文件声明在 `src/manifest.ts` 的 `owner_files`，`src/home-plugin.ts`），文件走平台的 `services.ownerFiles`；Host 不再按这份声明装配自己的文件客户端（Shelf S4 删了 `shelf-actions.ts`，PG-026-S1），演示数据的示例由常驻宿主调 Shelf 的 `shelf.sample.seed` 放回（`apps/local-host/src/demo-plugin-seed.ts` 的 `seedDemoHomeSamples`，Shelf 没装上、没在跑或没授权就不动，演示照常做好）；动作端口里改架子的方法返回 `T | Promise<T>`，处理器都 `await`。
  - 文件夹放入整个不超过 32 MB（各文件之和；Store、桌面壳 `shelf_http.rs` 与面板三处同一个数，超了整个拒绝并说「拆成几个小一点的文件夹」，Shelf S3 起由 64 MB 改小；文件夹路由的请求体上限 45 MB，留给 base64 的膨胀）。
  - `shelf.items.admit` 和 `shelf.items.admit-folder` 接收文件字节。仅本机界面可经 `shelf.items.original` 和 `materials:original` 登记原件，平台的 `materials.claimOriginal` 保管路径，Shelf 只记哈希并提示原件变动（D3）。`shelf.items.capture` 与 `shelf.clipboard.material` 都声明 `materials:fetch` 和 `materials:fetch_local`。`shelf.items.admit` 使用 `shelf:write` 与 `materials:read`（D8）。
  - `shelf.subject.read` 是 `shelf_item` 的默认读取动作。只授予 `shelf:read` 的 MCP 客户端也能分页读取文字副本，遇到文档时会收到使用 `shelf.documents.read` 的提示。后者需要 `shelf:read` 和 `materials:read`，把文档副本的文件句柄交给 `services.materials.extract` 读取。两者都在 Home 并发执行，向用户、工作流、Agent 和 MCP 返回相同格式的正文页，无模型费用。
  - 预览：PDF 与 PNG、JPEG、WebP、GIF 由工作台的 `host.loadMedia` 取插件路由 `shelf.file` 的字节显示（PDF 先核对文件头）；PPTX 由本人在页面通过 `shelf.documents.read` 的 `slide` 参数按页查看，按演示顺序返回文字，即使无字也保留页码。第一页可带文件内已有的 PNG 或 JPEG 封面，限 512 KiB。只取当前页，不访问外链，不向模型发送封面。常规整份提取、比较和模型读取仍用原本的全文路径。
  - 不依赖 Goals 或 Artifacts 实现；交给项目的文字材料是过程项，由 Host 注入的公开端口写入，未绑项目时不能发布。
  - 个人架子的编辑、隐藏或移除不改项目里的旧版本。
  - 首次打开时架子里放着一份「试用示例.pdf」，是有意的首次使用引导，不是演示数据：只在架子从未放过任何材料时，由平台部件实例在自己的 `start` 里（`createShelfPart`，`files.write(initializeShelfFiles)`，动作之外凭固定平台身份）放一次，读快照不写（`seeded_sample`；删掉以后重启实例、重新授权也不放回；放入任何材料或示例本身之后，用户删除、隐藏都不会自动放回，设置里的「使用指南」可由用户主动再放一份），写在用户 Home 的个人架子里，不进任何项目库，不读不写用户的内容。它让「提取文字、拖走结果」在没有 Agent、没有授权、没有网络时也能走完一遍（[Shelf 插件需求](../../specs/archive/shelf-plugin/spec.md)「动作与引导」）。保留是 W2-18 决定 12（2026-10-09）：不改成空状态按钮，不删除。
  - 提交时 Shelf 重读原对象并核对预览指纹，浏览器不能提交替代正文。
  - 项目成果：Shelf 自己列（`services.artifacts.listConsumable()`）、自己读（`services.artifacts.read`），读的是调用方项目里产出方标了 `copy_out` 的类型，且只是标记方自己产出的那几份（宿主 `copyOutTypes()`，每次调用重读，产出方停用后就不再给）。正文向产出方要：经 `services.actions.dependencies` 发现它声明的成果文档角色或预览角色（Audit #10，Shelf 不钉任何插件的动作 id；Coding 的定义在 `@molis-ai/molis-work-plugin-coding/contract`，Shelf 不导入 Coding），一次列表只发现一次。Shelf 核对答复的四个字段（`result-document.ts` 的 `checkedDocument`），副本正文就是产出方给的原文，Shelf 不另加标题与免责说明（第 113 批，BM-59..67）；来源记在条目的 `artifact_source` 里、在副本旁显示，指纹由 Shelf 算（`shelfCopyOf`），宿主不拼。产出方没有正文角色就是 `shelf.unavailable`。
  - 旧确认不能覆盖后来的选择；跨项目、已归档或非自身的材料不能设为输出。
  - URL 入库和剪贴板转材料必须将 Action signal / beforeEffect 传到 Module；抓取后复查再保存，源剪贴板已删除时不能生成迟到材料。
  - 本人直接抓取网页时，HTTP 回环页面经 `materials.readLocalPage` 读取（S-44），其他地址交给 `materials.readSource`。局域网地址、HTTPS 回环地址和宿主自己的端口只保留链接（PG-026-S2-2）。工作台粘贴入口经 `materials.readSource` 核对本次提交的确切 URL，可读取内网或本机文档并返回网站的 HTTP 状态（D-19）。代理配置导致无法读取时，界面显示修改代理的方法。
  - 用 AI 处理经 `services.model`（`src/ai.ts`），材料经 `services.materials` 提取；任务的冻结副本经 owner files 读，不把真实路径交给模型或外部工具。
  - 置物架自己的拒绝用 [`shelfErrors`](src/errors.ts) 声明，词条写在自己的词典里（`shelf.*`；写成 `workbench.*` 会在出口换成通用句子），路由由 SDK 按 `kind` 确定 HTTP 状态。任务失败时，响应体顶层的 `snapshot` 随 `error` 和 `code` 一起返回，面板据此重画失败记录。
  - 列表里的删除、隐藏、复制和粘贴失败，都用 `showHintFailure` 写进提示行：打开着材料时在工具条上，折叠时在列表上方。不打开页面，也不改正在看或正在写的内容。
  - 生成动作沿用模型服务给出的可用性、错误码、词条和参数。没有可用文字模型时，动作目录和任务执行都用 `actions.model_required`（503），由平台提供打开模型设置的入口。
- 改动后必跑：`node scripts/run-tests.mjs tests/shelf-plugin.test.ts tests/shelf-actions.test.ts tests/shelf-owner-files.test.ts tests/shelf-project-knowledge-http.test.ts tests/shelf-project-results-http.test.ts tests/shelf-jelly-cognia-images-error-model.test.ts tests/plugin-host-services.test.ts tests/shelf-coding-results.test.ts tests/shelf-coding-results-platform.test.ts tests/shelf-ai-host.test.ts`
- 界面改动加跑（使用隔离测试浏览器）：`node scripts/run-tests.mjs tests/shelf-client-boundaries.e2e.test.ts`
- 相关手册：[docs/modules/shelf.md](../../docs/modules/shelf.md)、[skills/molis-plugin-dev/SKILL.md](../../skills/molis-plugin-dev/SKILL.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。

## 进一步阅读

- [架构与当前实现索引](../../docs/SSOT-MATRIX.md)
- [Shelf 插件需求](../../specs/archive/shelf-plugin/spec.md)


自动动作通过独立 AI 模型选择和共享 Prologue。确认页说明材料会发给所选模型、可能计费、原件不变以及模型不带终端或文件写入工具。本机提取单独声明无模型成本与权限。[按钮表](src/buttons.ts) 指定每个动作的选项和指令。[指令登记](src/surface/prompts.ts) 让六个模型动作和 Agent 共用 Shelf 自己的[材料处理方法](methods/)（`shelfMethods` 声明在同一文件 [src/surface/prompts.ts](src/surface/prompts.ts)），宿主把它们作为自带内容列进技能目录。界面、MCP 与 Workflow 使用同一 Action 定义。

Shelf 和结果面板使用 Host 注入的 UI 生命周期。卸载释放全局事件、请求、观察器及计时器；隐藏停止运行进度查询，返回时保留编辑/确认/运行中的交互，其余状态读取最新快照。迟到的旧快照不能覆盖较新的读取或命令结果。

搜索打开材料或剪贴板 ID 时选择对应正文；剪贴板仍只对本人提供。权威快照刷新会让完整正文缓存失效，较早的文件回包不能覆盖新正文，比较视图采用同样规则。跨插件文件入库事件也随挂载释放，卸载后不再发请求或发布过期成功/失败通知。

这些客户端边界的回归在 `tests/shelf-client-boundaries.e2e.test.ts`，正式搜索与剪贴板隐私断言在 `tests/system-search-host.test.ts`；依次用 `node scripts/run-tests.mjs` 运行相应文件，浏览器批次需排时段。

文字编辑为 `shelf.items.edit`，对应 MCP 名为 `molis_work_v1_action_shelf.items.edit`（无版本后缀）。`expected_content_hash` 为可选观察信息，单人本机编辑按最新状态直接保存并保留旧版本不可变文件；存储/云同步多端真并发仍受 `S-139` / `C-12` 原子 `compareAndSet` 保护。文件读取和项目材料预览的现有合同不变。
