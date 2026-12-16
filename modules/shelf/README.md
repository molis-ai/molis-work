# 个人置物架

保存材料副本、任务工作区和生成结果，原件 Hash 不变。

包名：`@molis-ai/molis-work-module-shelf`。工作区内部包，通过仓库构建和 Host 装配使用。

## 一次典型调用

Host 把用户 Home 下的 `shelf/`（声明的条目是 `catalog.json`、`files/`、`jobs/`，由本模块表面出口 `@molis-ai/molis-work-module-shelf/surface` 的[文件声明](src/surface/owner-files.ts)列出）以文件客户端（合同 `PluginOwnerFilesClient`）交给 `openShelfService`；`admit` 经它写入材料副本，`runJob("extract_text")` 在 `jobs/<id>/input` 抽字并产出结果文件。读目录是同步的，改目录的方法都是异步的，调用方要 `await`。第 44B 批起 Shelf 已收归纯平台模块（`system.shelf`，路由 `/api/platform/shelf/…`，由运行时作为平台部件托管，不再作为双实例插件）。

## 从哪里读代码

公开入口是 [src/index.ts](src/index.ts)。

| 文件 | 用途 |
| --- | --- |
| [src/service.ts](src/service.ts) | `ShelfService`：设置、运行环境探测、快照，其余转发给下面四个协作者 |
| [src/catalog.ts](src/catalog.ts) | 目录文件的形状与唯一的读写入口（`ShelfCatalogAccess`） |
| [src/admissions.ts](src/admissions.ts) | 进货：文件、文件夹、文字、链接、示例、结果再用作材料 |
| [src/copies.ts](src/copies.ts) | 已在架子上的副本：读取、隐藏、登记原件、编辑、删除 |
| [src/jobs.ts](src/jobs.ts)、[src/job-steps.ts](src/job-steps.ts) | 任务：计划、暂存、生成、提交、记失败，以及取消 |
| [src/clipboard-store.ts](src/clipboard-store.ts) | 剪贴板历史，以及把一条变成材料 |
| [src/copy-checks.ts](src/copy-checks.ts) | 副本的内容 Hash；任务开始前与每次写入前核对原件 |
| [src/extract.ts](src/extract.ts) | 提取结果的产品 Markdown 与文件名 |
| [src/pdf.ts](src/pdf.ts) | 示例 PDF 的生成与已知正文 |

## 接入与边界

不写项目数据库，不发布 Artifact。原件的路径只在平台那里：放入文件的请求经 `claimOriginal` 登记，Module 不存也不读路径；任务开始前和每次写入前经 `materials.readOriginal` 按 item 重新比对 Hash，原件不进入 Prompt 或 API 展示。

目录只读当前版本和当前 item/job/clipboard 形状；错版或旧字段缺失明确拒绝并保留原文件，不在读取或后续保存时补齐历史字段。单项任务的现行 API 输入仍可使用 `item_id`。本地目录要求 `replication:null`，个人目录由 Host 注入 `ShelfSyncOptions` 的原子文件 CAS；业务数据和日志存于同一目录，顶层设置位置不变。两种空间格式不互相冒充。

`replica()` 只在个人空间兑现：每个材料/结果及终态任务是独立键。完整正文、二进制及文件夹显式清单经共同内容 codec/R2 传输，不上传本机目录、原路径、剪贴板、运行器设置、运行回执或在途任务。文件先校验并保存到不可变版本位置，再原子替换目录；条件失败不改原目录和原副本。冻结上传包含完整字节，之后编辑或删除不损失待确认内容。任务历史保留引用，不因关联对象缺失而执行或伪造对象。接收的成果来源保留稳定项目和版本，未解析的本机 `project_path` 为空，不作为授权；重复接收按稳定项目和版本识别。

远端删材料只删业务定位，不在目录提交前删除文件；共用同步历史负责版本恢复。不可达的暂存文件清理仍须在统一回收验收中确认。原件暂不可用保留队列，其他材料继续。正在执行的任务及其材料拒绝替换并等待，恢复不自动生成示例或执行任务。

网页材料通过 Host 注入的 `ShelfMaterialPorts.readWebsite` 读取，Shelf 保存标题、链接和 Markdown。本人直接抓取本机 HTTP 回环页面走 `materials.readLocalPage`（S-44），遇到局域网地址、HTTPS 回环或宿主自己的端口则只保存链接。工作台粘贴走 `materials.readSource`（D-19），宿主核对本人本次提交的确切 URL，成功或 HTTP 错误都保留网站状态码。离线或没有读取端口时只保留链接。代理配置错误会提示如何修正，调用被撤权或粘贴越界时不创建材料。异步入库传递 `ShelfExecutionControl`，取消或撤权时不入库，剪贴板在最终写入前重新核对来源。HTML 通用解析归宿主。

PDF/OCR 使用同一端口的 `extract`，原生可用性由 `imageTextAvailable` 被动提供。`admitFile` 异步准备 PDF 预览、复查执行权后入库；底层 `admit` 保存已授权的副本和已准备预览（异步，一次文件客户端写入），供示例及 Coding 文字成果使用。无提取端口的纯 Module 不自行解析 PDF 或启动进程。文件上限保持 32 MiB；OCR 语言选择、逐行“待确认”和提取不完整说明由本模块组织。

`shelf.subject.read` 只需 `shelf:read`，从副本读取文字、Markdown、链接和网页。遇到 PDF、Office 等文档时会提示改用 `shelf.documents.read`。后者还需 `materials:read`（S-39），按材料目录从副本提取正文，随调用方取消。无法提取时会说明原因。入库时的 PDF 预览只供展示和搜索。

两个动作都接收 `subject_id`，可指定 `page_size`，将返回的 `next_cursor` 作为下一次的 `cursor`。末页仍有 `truncated: true` 表示正文不完整。敏感项仍按 C-03 拒绝 AI 读取，仅引用项不读原件，图片不自动识别文字。

Host 明确接收固定成果时，可随 `admit` 提供 `artifact_source`；该来源保存在原 Shelf 目录记录中。相同项目、成果及版本再次接收返回已有副本，保留用户编辑；隐藏副本恢复显示，内容指纹冲突或副本文件缺失明确报错，不覆盖已有内容。来源本身不授予执行或项目写入权限。项目被删除后，来自它的副本留在架子里（用户 2026-10-26 弹窗决定，BL-680；删项目的路径不动，Shelf 不是它的一步）：读快照时由平台部件 `system.shelf` 的 [Home 实例](src/surface/part.ts)问平台服务 `services.projects.exist`，给每个带来源的副本补 `origin_project_deleted`（只在快照上，不入库；问不到就不标），页面把原成果链接换成“项目已删除”。

工作区依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`（执行生命周期、共同同步文档与内容工具）。文件互斥由可信 Host 通过公开 Storage 端口注入，不新增 Module 到 Storage 的依赖。

## 本地开发

```bash
pnpm --filter @molis-ai/molis-work-module-shelf typecheck
pnpm --filter @molis-ai/molis-work-module-shelf build
node scripts/run-tests.mjs tests/shelf-plugin.test.ts
```

## 开发要求

- 负责：个人置物架：材料副本、副本任务、Hash、提取结果组织与剪贴板历史。
- 不负责：项目 Goal 事实、Artifact 版本、桌面轮盘与热键。
- 公开入口：`@molis-ai/molis-work-module-shelf`（`src/index.ts`，经 `dist` 导出，不深入 `src/` 导入）与平台部件表面出口 `@molis-ai/molis-work-module-shelf/surface`（`src/surface/index.ts`，承接 `system.shelf` 的动作、提示词与 `/api/platform/shelf` 界面，由 Host 与 Workbench 装配）；合同入口 `@molis-ai/molis-work-contracts/platform/plugin`（Shelf 自己的合同是本包的 `@molis-ai/molis-work-module-shelf/contract`，`src/contract.ts`，PG-111 起由本包拥有，contracts 包里没有 Shelf 子路径）。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`。方向：只依赖 contracts/modules、contracts/services 与 plugin-sdk（执行生命周期）；不导入另一个 Module 的实现或 Store（[包边界规则](../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 不变量：
  - 文字编辑通过 `writeCopy` 直接写入新的内容寻址版本文件（旧版本不可变字节保留于 `files/<item_id>/versions/<hash>/`）；`expected_content_hash` 为可选观察信息，单人本机保存不因旧指纹阻塞（决定 88 / P1-06），而存储/云同步原子 `compareAndSet` 争用仍由 `S-139` / `C-12` 守卫。原导入 hash 不因编辑改变。
  - 不写回原件；原路径只用于事后 Hash 校验，不进 Prompt 或 API。
  - 架子上的文件只经注入的文件客户端读写（没有 `node:fs` 的路径）；每个逻辑操作是一次 `files.write(run)`，`run` 同步完成、先读现行目录再改，所以同时开始的两个操作不会互相覆盖目录行。`events.jsonl` 按整文件替换追加一行。仍直接用 `node:fs` 的只有两个不透明 `srcdoc` 帧客户端读自己旁边的打包脚本（`surface/client.ts`、`surface/settings-client.ts`，分别服务侧栏主面与 `workbench.settings` 设置帧，旧壳层 `settingsClient` 已删除）；原件 Hash 的核对经平台读原件（`copy-checks.ts` 的 `assertOriginsUntouched`），不碰路径；另外交给模型的冻结 `input/` 是一条真实目录路径（模型读它），Module 自己不用 fs 去碰它。
  - 不写项目数据库、不自动发布 Artifact；同项目、同成果、同版本再次接收返回已有副本并保留编辑。
  - 平台部件 `system.shelf` 的 [Home 实例](src/surface/part.ts)在启动时、首次查询前调用 [`initializeShelfFiles`](src/shelve.ts)：若 `seeded_sample` 为假且架子为空，放入一份「试用示例.pdf」（真实可抽字的 PDF，由 `src/pdf.ts` 生成，经 `shelveItem` 上架）；读快照不写。这是有意的首次使用引导，不是演示数据：任何材料入库或示例放入后 `seeded_sample` 为真，之后删除、隐藏都不会自动放回；用户可在设置的「使用指南」主动再放一份（动作 `shelf.sample.seed`，经 `seedSample`）；不写项目库。
  - 自动任务只通过注入的 ShelfAiPorts，冻结 input 副本只读；领域模块不启动模型或任何进程。
  - 置物架没有终端或外部 AI 工具入口：不找、不启动本机 CLI，Manifest 不声明 `local_tools`，也不申请终端权限；处理只走上方 AI 模型或本机提取。
  - 任务使用 SDK 的执行生命周期；在途执行按 Home/root/job 隔离。异步等待后复查原 Action、任务和原件/副本 hash，再写输出、成果或失败记录。已取消/撤权的执行不补写失败；终止或重启后的旧 running 记录不自动重跑，也不继续阻塞材料。显式取消可以关闭原记录。
  - 置物架自己的拒绝由 `shelfErrors` 声明，`isShelfFailure` 按 `shelf.<原因>` 识别。HTTP 状态由 `kind` 决定。英文诊断只供开发排查。
  - 失败任务的 `error` 和结果的 `failure_reason` 保存错误码及可用的 `text_key`、`text_args`，读取结果时按当前语言取词。模型运行回执仍保存在任务的 `execution` 中。跨设备只同步失败状态，具体原因和参数留在原设备。
- 运行前构建：`pnpm --filter @molis-ai/molis-work-module-shelf run build`；若改过源码或共享依赖，先在仓库根目录运行 `pnpm build`。
- 改动后必跑：`node scripts/run-tests.mjs tests/shelf-plugin.test.ts tests/shelf-actions.test.ts tests/plugin-local-tools-service.test.ts tests/shelf-settings.test.ts tests/shelf-project-results-http.test.ts tests/shelf-jelly-cognia-images-error-model.test.ts tests/shelf-current-format.test.ts tests/shelf-owner-files.test.ts`
- 材料迁移额外验证：`node scripts/run-tests.mjs tests/shelf-material-extraction.test.ts tests/shelf-recipes.test.ts tests/shelf-settings.test.ts tests/material-extraction.test.ts`
- 相关手册：[docs/modules/shelf.md](../../docs/modules/shelf.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。

## 进一步阅读

- [职责说明](../../docs/modules/shelf.md)
- [架构与当前实现索引](../../docs/SSOT-MATRIX.md)
- [置物架立项需求（历史）](../../specs/archive/shelf-plugin/spec.md)


## 执行

`snapshot()` 只报材料、任务、剪贴板与设备设置，外加 `image_text`（这台机器有没有本机文字识别）；不读环境变量、不启动 CLI。`runJob()` 不探测或启动 CLI。AI 可用性由 Host 的模型目录提供；未注入 AI 端口时明确不可用，本机提取仍可执行。

自动生成合同是 `ShelfAiPorts`，由平台部件 `system.shelf` 经 `services.model` 与 `services.materials` 实现（`modules/shelf/src/surface/ai.ts`），冻结副本经 Shelf 自己的 owner files 读；Module 拥有任务、输入 hash、结果和回执保存。模型端口返回后仍须通过原 Action 的 beforeEffect 并复查来源。AI 改动另跑 `tests/shelf-ai-host.test.ts` 与 `tests/shelf-actions.test.ts`。

项目回收检查：本 owner 的个人 Home 内容跨项目独立保存，不因某项目被回收而删除。同步适配器明确返回无该项目所属的未结算内容；材料或成果来源引用不改变所有权。检查仍执行账号与格式校验。

个人目录的 SDK 技术日志和业务目录都只认现行格式，旧格式原样拒绝，不做转换。本机删除副本前由共同 CAS 保留完整正文、二进制和显式文件夹子文件；CAS/读取失败不能删除唯一原件。尚未上传的删除可在空内容、原版本、无冻结上传/冲突前提下离线撤销。真删（C-08）提交目录后整目录删除 `files/<item_id>`（原件与全部历史 `versions/*`），并解冻清理引用该材料或结果的全部非活动 `jobs/<job_id>`（含只读冻结 `input/`）；取消任务同样解冻删除 `jobs/<job_id>`（C-09 撤权/中止的调用自身零写入，留由有界回收器按 stale running 清理）。本地模式与同步模式均提供有界回收器对照 `catalog.json` 清理 `files/` 与 `jobs/` 孤儿（本地模式经 `initialize()`、删除/取消与 `collectGarbage()` 在写锁内立即回收孤儿文件、过期历史版本及孤儿/取消/失活任务目录；同步模式在选中集合的正常同步末尾经同一文件 CAS 锁有界检查旧暂存文件与过期孤儿任务文件，保留当前路径、未知目录、符号链接与不足 24 小时的暂存文件）。复用旧文件的 CAS 在同锁内再次验证，清理竞争不能提交缺失路径。无锁/checked CAS 的存储不启用同步文件清理；保存的删除历史完整自包含。

清理每批最多检查 5,000 个目录项、删除 20 个文件；保留、未知和链接项也推进游标。同一 owner 跨批次继续，重新打开则安全重扫，不保留目录句柄或按本机时间丢弃删除历史。Host 在当前授权生命周期内复用文档适配器以保留游标，缓存仍逐次复查账号和路径授权；目录列表在单批内复用，避免每处理一个子目录便重读整个父目录。
