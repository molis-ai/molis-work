# 置物架入口

置物架在侧栏展示材料、处理结果和剪贴板记录。材料和结果是个人副本。编辑、隐藏或删除副本，原件和已存入项目的文档都保持不变。单击一行在下方展开，再次单击收起。放大阅读、编辑副本、确认和对照都在原面板内完成。

平台把 `system.shelf` 作为常驻部件启动一次。[createShelfPart](src/surface/part.ts) 注册动作、路由、侧栏和设置页。包名是 `@molis-ai/molis-work-module-shelf`，界面和动作从 `@molis-ai/molis-work-module-shelf/surface` 导出。存储与同步见 [README](README.md)，布局与交互见[设计指南](../../docs/design/DESIGN.md#product-surfaces)。

## 从放入文件到取回结果

1. 页面通过 [HTTP 路由](src/surface/routes.ts) 读取快照、添加材料、启动任务和取文件。个人入口是 `/api/platform/shelf/…`，项目入口是 `/projects/<id>/api/platform/shelf/…`。两者使用同一份个人副本。
2. [快照](src/service.ts) 按当前设备和可用的模型列出处理方式。仅本人可以查看剪贴板记录和设备设置。粘贴的文字即使以网址开头，只要还包含其他文字，就按完整文本保存。
3. 本机提取通过 `services.materials` 读取 PDF、Office 文档或图片，无模型费用。模型任务通过 `services.model` 运行，确认时说明所用模型、发送的材料和可能产生的费用。模型不接收本机路径，也不能调用终端或写文件。
4. 任务使用启动时的副本版本。正在处理时另存的修改不替换这一版。文件夹只处理导入清单列出的文件，按清单核对内容摘要。后加的文件不发给模型，已列入的文件缺失或内容改变时停止。
5. 任务保留每份材料的使用情况。取消或撤权后，迟到的结果和失败记录都不写入。页面不再跟踪进度时，已启动的后台任务仍可继续。试用做法不创建任务或结果，离开设置页会取消试用。

## 界面和动作

| 入口 | 作用 |
| --- | --- |
| [index.ts](src/surface/index.ts)、[manifest.ts](src/surface/manifest.ts) | 公开导出、权限、路由和文件声明 |
| [ui.ts](src/surface/ui.ts)、[styles.ts](src/surface/styles.ts) | 侧栏、预览和确认面板 |
| [browser/](src/surface/browser/) | `model.ts` 保存页面状态，`directory.ts` 和 `rows.ts` 管理选择，`bench.ts` 绘制操作栏，`controls.ts` 处理项目内的保存与接收，`confirm.ts` 和 `run.ts` 处理确认与执行，`dom.ts` 通过 `molisWorkRequest` 发出请求 |
| [settings-ui.ts](src/surface/settings-ui.ts)、[browser/settings/](src/surface/browser/settings/) | 全局快捷键、操作栏、做法编辑与试用、模型和使用指南 |
| [surface.ts](src/surface/surface.ts) | 读取由 `browser/factory.ts` 构建的 `dist/surface/shelf-client.js`，提供 `SHELF_CLIENT_FACTORY_SCRIPT` |
| [actions.ts](src/surface/actions.ts)、[route-handlers.ts](src/surface/route-handlers.ts) | 绑定动作，传递请求身份和取消信号，维护后台作业状态 |
| [buttons.ts](src/buttons.ts)、[prompts.ts](src/surface/prompts.ts)、[methods/](methods/) | 定义选项、指令及六种内置模型做法。修改方法时一并维护设置页三语说明 |
| [中文](locales/zh.json)、[English](locales/en.json)、[日本語](locales/ja.json) | 用户可见的词条与参数 |

侧栏和设置页共用宿主的界面生命周期。卸载时释放事件、请求、观察器和计时器。隐藏侧栏时停止查询进度，重新显示时保留编辑、确认或运行状态，其余内容按最新快照刷新。搜索打开材料或本人剪贴板记录时，按条目标识选择正文。刷新会使旧正文缓存失效，较早发出的读取不能覆盖后来的选择或编辑。

## 与项目交换材料

**存到项目资料。** 在项目内预览完整文字并确认后，置物架通过 `ARTIFACT_FILE_IMPORT_ACTION` 将其存为成果库中的导入文档。项目里的助理可通过 `knowledge.*` 找到它，用户也可从项目资料选择器中选取它。正文相同就沿用版本，修改后再次保存会生成新版本。图片和文档先提取文字。没有关联项目时无法保存。

**接收项目成果。** [runtime-actions.ts](src/surface/runtime-actions.ts) 从当前项目读取产出方允许复制的版本（`copy_out`）。列表查询不读取正文。预览时通过 `services.actions.dependencies` 找到产出方声明的文档或预览动作，核对返回的版本和字段。用户确认后重新读取并校验预览指纹，浏览器传入的替代正文无效。

个人副本保留产出方的原文。来源、版本和内容指纹保存在 `artifact_source`，与正文分开。再次接收同一版本会复用已有副本并保留个人编辑。来源归档或不可用时不能重新接收，删除项目也不会删除已有的个人副本。接收和保存都不自动执行或验收目标。

## 数据与权限

- 文件由 `services.ownerFiles` 管理。[SHELF_OWNER_FILES](src/surface/owner-files.ts) 声明 `catalog.json`、`files/` 和启动时只清理的 `jobs/`。异步写入必须等待完成。
- 首次启动在从未放入过材料的空架上创建「试用示例.pdf」。读取快照不写入示例，隐藏或删除后不会自动恢复。在「设置 › 置物架 › 使用指南」中可通过 `shelf.sample.seed` 重新添加。
- 文件夹中所有文件合计最多 32 MiB，最多 10,000 个文件。上传请求连同文件名和 Base64 数据不能超过 45,000,000 字节。无法完整导入时拒绝整份文件夹。
- 文件字节经 `shelf.items.admit` 与 `shelf.items.admit-folder` 传入。仅本机界面可经 `shelf.items.original` 和 `materials:original` 登记原件。路径由平台保管，任务启动前按摘要检查原件（D3）。
- `POST /items` 只在请求仅含 `text` 且内容是单个 HTTP(S) 网址时尝试读取网页。带有文件信息、敏感标志或 `capture: false` 的文字只保存原内容，不自动读取网页。助理输入框不可用时暂存的网址不触发读取。
- `shelf.items.capture` 与 `shelf.clipboard.material` 声明 `materials:fetch` 和 `materials:fetch_local`。本人从本机直接操作时，HTTP 回环地址由 `materials.readLocalPage` 处理（S-44）。工作台粘贴入口通过 `materials.readSource` 核对本次提交的确切网址（D-19）。代理配置错误会显示处理建议。保存前复查权限，已删除的剪贴板记录不会生成新材料。
- `shelf.subject.read` 需要 `shelf:read`，支持分页读取文字副本。读取文档用 `shelf.documents.read`，还需 `materials:read`。页面通过 `host.loadMedia` 预览 PDF 和支持的图片，其他文档可查看抽取出的文字。查看 PPTX 时，页面通过 `shelf.documents.read` 的 `slide` 参数按演示顺序读取当前页文字。无字的页面也保留页码。第一页可显示文件内已有、不超过 512 KiB 的 PNG 或 JPEG 封面。预览不访问外链，封面不发给模型。提取、比较和模型读取仍使用全文。
- 编辑通过 `shelf.items.edit` 写入。单人本机保存时，`expected_content_hash` 仅供核对。多端并发仍由 `compareAndSet` 保护（S-139、C-12）。个人空间只同步可同步的材料、结果和终态任务。设置、剪贴板、原件路径和运行回执留在本机。
- 置物架用 [shelfErrors](src/errors.ts) 声明错误，SDK 根据 `kind` 返回 HTTP 状态。界面在显示时解析词典键和参数。模型不可用时沿用模型服务的错误与恢复操作。后台任务按独立的 `job_id` 查询或取消。
- 列表里的删除、隐藏、复制和粘贴失败，都用 `showHintFailure` 写进提示行：打开着材料时在工具条上，折叠时在列表上方。不打开页面，也不改正在看或正在写的内容。

## 本地开发

依赖和公开入口见 [README 的开发要求](README.md#development-requirements)。在仓库根目录执行。

```bash
pnpm build
pnpm --filter @molis-ai/molis-work-module-shelf run typecheck
pnpm --filter @molis-ai/molis-work-module-shelf run build
node scripts/run-tests.mjs tests/shelf-plugin.test.ts tests/shelf-actions.test.ts tests/shelf-owner-files.test.ts tests/shelf-project-knowledge-http.test.ts tests/shelf-project-results-http.test.ts tests/shelf-jelly-cognia-images-error-model.test.ts tests/plugin-host-services.test.ts tests/shelf-coding-results.test.ts tests/shelf-coding-results-platform.test.ts tests/shelf-ai-host.test.ts
```

界面改动另用隔离浏览器运行 `tests/shelf-client-boundaries.e2e.test.ts`。搜索和剪贴板隐私见 `tests/system-search-host.test.ts`，同步见 `tests/security-invariants-shelf-sync.test.ts` 和 `apps/sync-worker/shelf.test.mjs`。隔离测试尚不能验证真实双设备同步。

进一步阅读可参见[置物架职责](../../docs/modules/shelf.md)、[架构索引](../../docs/SSOT-MATRIX.md)、[包边界](../../docs/system/PACKAGE-BOUNDARIES.md)和[早期需求](../../specs/archive/shelf-plugin/spec.md)。
