> 归档（2026-12-24）：判定为**已实现**。Wave 0 与 A–H 组经 #3013 等合入 main，G 组随第 127 批做完；防写死的现行写法在 [`CODE-QUALITY-AND-ANTICORRUPTION.md`](../../../docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md)。剩余事项已移到统一待办清单：BL-hardcoding-reaudit-1211。

# 写死与不灵活逻辑整改方案（Hardcoding Remediation）

状态：已完成（2026-12-11）。Wave 0 与 A–H 组经 #3013 等合入 main，G 组划给第 127 批；第 10 节验收全部通过；附录 B 复查结果见文末。
- 盘点基于 main `55c2e7b63e`（2026-12-08），2026-12-09 按 main `9dfc41a4cd` 与在途 PR 对账；
- 行号以盘点提交为准，开工前按 Step 0 以实码复核；
- 逐条清单见 [inventory.md](inventory.md)；收尾复查查出的中、低影响项登记在 [BL-hardcoding-reaudit-1211](../../backlog/BL-hardcoding-reaudit-1211.md)。

验收编号：不适用（本文是整改总方案，验收落在各子 PR 自己的测试与第 10 节复查）。
需求维护：Claude（本会话）。类型：底层与架构（主）、横向能力、多个插件。
前置与关系：是[决定 89](../../post-anticorruption-roadmap/reference/decisions.md)「词表只守安全底线与必要兜底」的扩展——把同一条思路从「词表」推广到所有写死逻辑。

## 白话说明

**这件事做什么。** 系统里有很多「换个场景就得改代码，或者悄悄出错」的写法：只对自带插件生效的路径、平台替插件定死的条数和时长、悄悄截断的数据、只认中文和北京时间的逻辑、插件自己从模型的回复里抠 JSON、同一份清单在十几处各写一份。这份方案把它们按「谁说了算」归位，补上缺的几个平台能力，定下以后的写法，并在改的同一个 PR 里删掉旧代码。

**解决什么问题。** 外装插件拿不到自带插件的待遇（声明的页面打不开、观测登记不生效、同步来的项目永远显示「缺插件」）；助理和用户看到的内容被悄悄截掉而不自知；日文用户拿到中文提示词，美洲用户晚上看到的是「明天」；加一个新模型、新来源、新端口都要改好几处代码。

**做完能看到什么。** 用户：外装插件和自带插件一样好用；长内容不再悄悄少一截，要么给全、要么告诉你还剩多少；不同语言、不同时区都对。开发者：平台只认 Manifest，不认插件出身；要模型判断就传 schema；上限由调用方或用户定；同一份事实只写一处。

**不在本方案里（已有归属）。**

| 已有归属 | 覆盖内容 |
| --- | --- |
| 词表整改 PR #2796、#2797、#2798、#2799、#2800、#2810、#2824 | 记忆触发词、待办日期、自动化推荐关键词、复查关键词、计划步骤前缀、停止原因、编码续轮标记、审查卡按中文标签认目标 |
| 「批次外 4 处」清理会话 | 「能力执行失败」类别、连接器按报错原文重试、「部分资源未读取」、「未命名演示稿」 |
| [第 127 批](../../post-anticorruption-roadmap/reference/batches/127.md)（[提示词治理](../prompt-governance/spec.md)） | 提示词英文单份、删 `body_by_locale`、`reply_language` 单点注入、`model_description`、内联三语提示词、`ui-error-words` 三语转译 |
| BL-post113-platform-plugin-names-and-reload-cleanup（[已结清](../../../docs/backlog-removed.md)） | `platform-plugin-names.json` 剩余点名清零、workbench 非语言切换的 `location.reload()` |

本方案第 7 节 G 组只列 127 批**没有写到**的模型可见文本，建议并入 127 的范围，不另开批。

**113.3 整改中已合或在途、与本方案重叠的（2026-12-09 对账）。** 这些 PR 合入后复核，没改干净的回到本方案对应组：

| PR | 覆盖本方案的 |
| --- | --- |
| #2802（已合） | 插件设置页与观测登记改读运行时 Manifest（原 A1 观测、A4 设置页） |
| #2801 | 分区插件宿主与项目插件判定认外装包（A2 可达性的一部分） |
| #2809 | 产物类型与链接种类按 `(plugin_uuid, id)` 区分（P1 的一部分） |
| #2808（已合） | 删 `refreshShell`（`location.reload()` 例外） |
| #2815（已合） | 平台墙钟强杀：VCS、来源拉取、连接器 CLI、起草、图像、推理（C3 大部分；MCP 传输与连接器动作的 30 秒不在其中） |
| #2793 | 桌面操控不可逆判定改为 AI 风险判断 |
| #2821、#2825 | 复查改看结构化信号；记忆学习去掉关键词门 |

## 1. 现状（盘点摘要）

四个方向的完整清单与逐条出处见[附录 A](#附录-a盘点清单)。这里只给数字。

| 类别 | 规模 | 最典型的一处 |
| --- | --- | --- |
| 自带插件独有的路径 | local-host 约 130 处、workbench 约 47 处引用编译期登记表；`shippedParts()` 19 个文件，其中约一半只读自带插件 | `page-routes.ts:10` 只按自带插件匹配页面路由，外装插件声明的页面 404 |
| 两套插件身份 | 7 处「短 key 或 UUID」双查 | `builtinPluginByProjectKey(k) ?? builtinPluginByManifestId(k)` |
| 悄悄截断 | 约 15 处 `slice(0,N)` / `slice(-N)` / `LIMIT N`，无标记、无游标 | `assistant-inputs.ts:167` 材料截 4000 字、整条截 2 万字 |
| 平台替插件定的上限与强杀 | 约 10 处业务上限、约 12 处固定超时 | `prologue-run-start.ts:34` 合同只要 ≥1，主机拒绝 >100 轮 |
| 插件抠模型的自由文本 | 8 处 | 插件模型合同只有 `"text" \| "json"`，传不了 schema |
| 时间与地区 | 「今天」按 UTC 算 6 处；`+08:00` 示例 5 处；周一开头 2 处 | `work-records/common.ts:64` |
| 一份事实多处写 | 文件类型、跳过目录清单约 13 份；本地域名后缀 5 份；回环判断 5 处；端口 4173 字面量 6 处；服务列表 6 处 | `apps/server/src/main.ts:34` 默认连 4173，宿主端口回退后连错 |
| 手调权重与只认拉丁字母加汉字的分词 | 5 处私有排序 | 记忆召回 `service.ts:173`，日文假名、韩文切不出词 |
| 环境变量悄悄改行为 | 3 处 | `TYPESAFE_API_KEY` 覆盖用户在界面选的连接 |

## 2. 总原则：每件事归位到「谁说了算」

判断标准只有一句：**换一个插件、语言、时区、模型、端口、项目类型或数据量，如果就得改代码或会悄悄出错，就是写死。**

| 这件事 | 由谁说了算 | 平台做什么 | 不准 |
| --- | --- | --- | --- |
| 插件有什么、要什么 | 插件的 Manifest，按 `plugin_uuid` 识别 | 读**所有生效插件**的 Manifest，一条路 | 只读编译期登记表；按出身分支 |
| 多少、多久、几轮 | 调用方的请求、插件的 Manifest，或用户设置 | 只守 `L5` 物理底线；不设上限时不计时 | 平台写死业务上限；悄悄截断 |
| 是不是、像不像、配不配 | 模型，输出结构化 schema | 传 schema、校验、交回结构化值；代码只算数 | 正则抠自由文本；手调权重做业务判断 |
| 系统自己做过什么 | 写入时就存的字段 | 读字段，显示时 `t(key)` | 先写一句话再读回来当状态 |
| 一个事实 | 它唯一的主人（[SSOT 矩阵](../../../docs/SSOT-MATRIX.md)） | 主人提供查询口，其他人只查 | 复制一份清单自己维护 |
| 语言、时区、地区格式 | 运行时：界面语言、`reply_language`、本人或系列的时区 | 统一的本地日期与地区工具 | `zh` 默认、UTC 当本地、`+08:00`、写死 `zh-CN` |

## 3. 后续开发规范（新增手册条文）

已随本方案的文档 PR 写入[防腐规范第 8 节「写死与不灵活逻辑」](../../../docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md#8-hardcoded-and-inflexible-logic-whoever-has-the-say-decides)（词表一节随 #2800 合入）。手册里是精简版，下面是完整说明。每条写法都是「禁止 → 改为 → 例外」，并配错误与正确写法的代码对照。

**R1 平台不分插件出身。**
- 禁止：平台代码直接读 `shippedParts()`、`PLATFORM_PLUGIN_REGISTRATIONS`、`BUILTIN_PLUGIN_*`、`builtinPluginBy*` 来决定行为；用 `manifest.kind === "native"` 当「自带」；在提示词、JSON 预设、正则、合同枚举里写插件名或 UUID。
- 改为：一律经统一插件目录（P1）读生效 Manifest；平台只认 `plugin_uuid`。
- 例外：生成登记表本身；`C-10` 进程隔离；只在界面显示的 `official` 标签。

**R2 量由调用方定，截断必须说出来。**
- 禁止：平台写死业务条数、字数、轮次、并发、保留期上限；超时强杀调用方没要求的工作；`slice` 后不留痕迹。
- 改为：请求字段或 Manifest 字段声明预算；不声明就不计时（参照 `PluginModelRequest.timeout_ms` 的写法：不填就没有自己的时钟）；列表用游标分页；给模型的长文本用 P4 的统一截断标记，附可读回的引用。
- **本人输入一字不改**（用户 2026-12-09 要求）：本人打的字在存储、发给模型、交给别的插件、以「你说的」显示时，不截断、不剥前缀、不改写。超长时按结构处理（改为材料引用、分页），不悄悄截短；只在显示时缩短、全文一键可见的，另行提出，不自行假定。
- 例外：`L5` 物理与 DoS 底线（写明是哪一条）；`C-xx` 安全底线。

**R3 判断交给模型，算数交给代码。**（决定 89 的延伸）
- 禁止：解析模型自由文本（剥代码块、扫大括号、取首行、正则抓「Score: N」）；手调权重和阈值做业务判断；私写只认拉丁字母和汉字的分词。
- 改为：插件用 `output: { schema }`（P2），平台模块用 `structured`；检索候选走存储层全文索引（P10），相关性交给模型挑；代码只负责条数、预算和日期推算。

**R4 自己写的事存字段。**（词表一节已有，这里补两种常见形态）
- 禁止：用显示文案、`label`、默认标题、`error.message` 当身份或状态；把「未命名…」这类显示文字存进数据。
- 改为：存 `key`、`kind`、`code`、`untitled: true` 等字段，显示时 `t(key)`。

**R5 一个事实一个主人。**
- 禁止：在第二处复制文件类型、跳过目录、服务列表、站点列表、浏览器列表、回环判断、端口号、厂商环境变量名。
- 改为：查主人提供的口（P6、P7、P8、P9）。

**R6 语言与地区由运行时决定。**
- 禁止：`lang === "zh"` 二元分支；三语内联表默认 `zh`；`toISOString().slice(0,10)` 当「今天」；写死时区、`+08:00`、周一开头、`zh-CN` 或 `en-US`；按地区写死服务（搜索引擎、字幕语言）。
- 改为：`t()` 与语言包；统一的本地日期与地区工具（P5）；回落用 `DEFAULT_WEB_LOCALE`，不写死 `zh`。
- 模型可见文本按 127 批：英文单份 + `reply_language`。

**R7 环境变量只给开发和测试用。**
- 禁止：环境变量悄悄覆盖用户在界面上的选择；部署配置缺失时回落到 `dev`。
- 例外：`C-02` / `C-06` 的环境净化清单需要点名密钥名，保留。
- 改为：环境变量只在开发与测试档位生效；部署档位缺失时报错（fail closed）。

**R8 保留的写死逐处注明。**
- 每处保留的写死值或清单旁写一行注释，标明属于哪种：`C-xx` / `L5-xx` / 第三方固定格式兜底 / 单向否决 / 目录数据 / 产品预设（附决定编号）。

**评审与测试要求。**
- PR 模板「开工前检查」新增一项：逐处列出本 PR **新增或保留**的写死值（`文件:行 → 属于 R8 哪种`），没有就写「无」。
- 写进批次执行手册第六节的「六类硬阻断」第 ④ 类（不干涉原则）。评审子代理照这张清单检查，可直接用盘点时那段「写死逻辑审查 Prompt」，见附录 B。
- 测试测行为，并加一条「换场景」用例：
  - 装一个外装插件，声明同样的字段；
  - 界面切到 `ja`，`TZ=America/Los_Angeles`；
  - 数据量超过一页；
  - 模型回复多带一段说明文字。
- **不写**锁死具体数值或清单的测试，**不加**扫描源码的正则门禁（违反「三不写」）。现有 `platform-plugin-names` 门禁不改。

**同步入口（已随同一个 PR 落地）。** PR 模板；批次执行手册第六节第 ④ 类；`molis-plugin-dev` Skill 第 7 条（英文）。#2840 精简后的 `AGENTS.md` 只留红线与验证，不再逐条列规范，本节不再往里加。

## 4. 代码边界：谁可以知道什么

| 层 | 可以知道 | 不可以知道 |
| --- | --- | --- |
| `packages/contracts` | 协议词、Manifest 字段、`L5` 数值、回环与地址的唯一来源 | 插件名、厂商名（`C-02` 净化清单除外）、以插件命名的枚举（如 `coding-basics`） |
| `packages/plugin-sdk` | 合同、给插件用的通用工具（本地日期、分页、schema 输出） | 宿主内部实现、具体插件 |
| `apps/local-host` 与 `horizontal/*`、`modules/*`（平台） | 生效 Manifest（经 P1）、安全底线、用户设置 | 插件出身（除 `C-10` 与显示标签）、插件名与 UUID、业务上限 |
| `horizontal/agent-host` | 唯一的 `@prologue/sdk` 消费方；模型请求形状；工具标签 | 具体插件；中文工具标签与中文指引（改英文，归 127） |
| `horizontal/prompts`（127 新建） | 全部模型可见的平台文字，英文单份 | 界面文案 |
| `apps/workbench` | 宿主在运行时下发的插件目录与界面声明 | 编译期的自带插件目录（`BUILTIN_PLUGIN_CATALOG` 只能当首屏占位，不能当事实） |
| `plugins/official-integrations` | 具体站点、服务与厂商的接入（含 B 站、小红书抓取） | ——（宿主不再内置站点抓取） |
| 插件 | 自己的业务、上限、刷新策略、提示词 | 别的插件的来源种类与业务词（如 Inbox 抄 Feed 的组织来源集合，Todo 枚举里写 `lingguang`） |

**仍可保留的「自带」差别，只有两种：**
1. 进程内代码（`C-10` 的信任边界），例如进程内客户端工厂、同步的代码绑定。前提是同一能力对所有插件都有声明式路径。
2. 安装确认环节。自带插件随构建「已经确认过」，外装插件在安装时确认；确认之后，两者待遇相同。这和[瘦身与统一权限规范](../../slimming-and-unified-permissions/spec.md)里用户裁定的第 69、74、133 条方向一致。

## 5. 平台能力：要补的原语

每项都写明主人、合同变化和消费方。标 ★ 的是 Wave 0 薄合同（<200 行），先合，后面的波才能并行。

| 编号 | 能力 | 主人 | 合同 / 接口 | 取代什么 |
| --- | --- | --- | --- | --- |
| **P1** | **统一插件目录**：`effectivePluginManifests(partition)` 返回该分区所有生效插件（自带、外装、创作台）的 Manifest，按 `plugin_uuid` 去重，装、卸、启、停时发 `plugin.changed` 失效事件；workbench 从宿主下发的目录读 | `apps/local-host` 的 `plugin-registry`（与 `installedArtifacts.effective` 合并） | 内部接口；workbench 的目录载荷走现有页面数据通道 | 19 处 `shippedParts()`、`artifact-type-registry.ts:154` 与 `onboarding-takers.ts:37` 里各写一份的「自带 + 外装合并」、`BUILTIN_PLUGIN_REGISTRY` 双查 |
| **P1b** | **单一身份**：平台只认 `plugin_uuid`；`project_plugin_id` 短 key 只留给生成登记表和人看的路径段 | `contracts/modules/projects` | ★ 字段语义收窄，原地改全部消费者（零兼容） | 7 处双查链 |
| **P2** | **插件模型 schema 输出**：`PluginModelRequest.output` 改为 `"text" \| { schema, name }`，宿主原样转成 `structured` | `contracts/platform/plugin-model.ts` → `host-complete-text.ts` | ★ 合同改字段，`"json"` 直接替换（零兼容） | 8 处剥代码块、扫大括号、取首行 |
| **P3** | **预算声明面**：服务请求带 `timeout_ms` / `max_*`（不填则不计时、不设上限）；插件级默认放 Manifest `limits`；助理级放用户设置 | 各服务主人；Manifest 归 `contracts/platform/plugin-manifest` | ★ Manifest 增可选 `limits` | VCS 10 秒 / 120 秒、MCP 30 秒、起草 120 秒、来源拉取 15 秒、写入检查 60 秒上限、100 轮上限 |
| **P4** | **截断即告知**：统一的 `{ items, next_cursor, omitted? }` 分页约定（扩展现有 `action-subjects` 的 `truncated` + `next_cursor`）；给模型的长文本用 agent-host 一个函数加统一标记（英文，含被省略的量和可读回的引用） | `contracts/platform` + `horizontal/agent-host` | ★ 约定与一个工具函数 | 约 15 处静默 `slice` / `LIMIT` |
| **P5** | **本地日期与地区工具**：`localDate(tz?)`、`weekStart(locale)`（`Intl.Locale.getWeekInfo` 加回落）、按 `reply_language` 排序的语言偏好 | `packages/plugin-sdk`（提升 `todo/src/dates.ts:localDate`） | 新导出 | 6 处 UTC「今天」、2 处周一开头 |
| **P6** | **地址唯一来源**：`platform/loopback` 增 `isLocalOnlyHostname`、`loopbackOrigin(port)`；`apps/server` 与 `apps/mcp` 用 `homeHostUrl()` 读宿主地址文件 | `contracts/platform/loopback` + `host-endpoint` | ★ 新导出 | 5 处回环判断、5 份后缀清单、6 处 4173 |
| **P7** | **材料提取能力登记**：一个查询口返回「能读哪些文件类型、跳过哪些目录」 | `contracts/services/materials`（当前这个文件里自己就有两份清单） | 新导出，删掉其余副本 | 约 13 份清单 |
| **P8** | **集成目录补字段**：每个集成声明 `category`（组织 / 个人）、界面种类、`document_import` 能力；B 站、小红书的抓取迁到 `plugins/official-integrations`，作为声明式来源 | 集成目录（`plugin-sdk/integration-declarations`） | ★ 增可选字段 | Feed 的 35 个服务手写列表、Feed 与 Inbox 的组织集合、产物库 3 处外部来源白名单、宿主内置站点抓取 |
| **P9** | **外部工具适配器登记**：`EXTERNAL_TOOLS` 条目带 `session_env`、`argv_template`、`plugin_index`，类型从数据推出 | `contracts/platform/external-tools` | 合同改为数据驱动 | `runtime-context.ts`、`character-native-execution.ts` 等按工具名的 if 链 |
| **P10** | **统一检索**：记忆、Cognia、连接器摘要复用 `packages/storage` 的全文索引，统一分词，覆盖假名、韩文、带音标的拉丁字母 | `packages/storage` | 内部 | 5 处私有分词与排序 |

## 6. 合理调用链

每条链只有一条路。左边是正确写法，右边是要删的绕路。

**a. 平台读插件声明**
```
平台服务 → effectivePluginManifests(partition)            ✗ shippedParts() / BUILTIN_PLUGIN_* / builtinPluginBy*
        → manifest.<字段>（page_routes、observation.coverage、
          subject_offer_choices、runtime.scope、memory_scene、ui.*、sync）
        ← plugin.changed 事件失效缓存                       ✗ 首次读取后缓存到重启
```

**b. 插件要模型判断**
```
插件 → ctx.model.complete({ system: 已登记提示词, output: { schema } })   ✗ output:"json" 后自己剥代码块、扫括号
     → local-host 插件模型服务 → host-complete-text（structured）
     → agent-host / Prologue → 宿主按 schema 校验 → 交回 value
插件代码 → 只做推算（日期、条数、合并）
```

**c. 平台模块要模型判断**
```
模块 → horizontal/prompts.resolve(id)（英文单份）+ reply_language 单点注入（127）
     → host-complete-text（structured）                       ✗ 内联三语、按界面语言挑版本、按汉字猜语言
```

**d. 长数据**
```
给人：生产方 → { items, next_cursor, omitted? } → 界面「加载更多 / 还剩 N 条」   ✗ slice(0,N)、LIMIT N
给模型：生产方 → agent-host 截断函数 → 「…省略 N 字，可用 <ref> 读回」          ✗ 静默截断
大载荷：BlobHandle / 流式（§5.4 (a)）
```

**e. 预算与超时**
```
调用方 signal ──┐
请求 timeout_ms ─┼→ 服务（不填就不计时）→ 只守 L5 底线                       ✗ 服务自带 AbortSignal.timeout(30_000)
Manifest limits ─┘     MCP：用调用方 signal + 进度续期（SDK 的 resetTimeoutOnProgress）
助理级上限 → 用户设置（第 9 节 Q1）
```

**f. 状态与文案**
```
写：动作 → 结构化字段（kind / code / decision / untitled） → 库
读：库 → 字段判断 → 界面 t(key) / ActionError(code, text_key) → 出口转译
                                         ✗ 写一句中文再 startsWith / === 读回
```

**g. 地址**
```
任何进程 → platform/loopback（判断与拼接）+ homeHostUrl()（宿主实际端口）   ✗ "127.0.0.1:4173" 字面量、自写正则
```

**h. 一份事实**
```
消费方 → 主人的查询口（P7 材料、P8 集成目录、P9 外部工具、FTS）           ✗ 复制一份清单
```

## 7. 整改项与分批（Step 0）

**模式定级**：
- 整体是多波次。A 组改共享枢纽 `apps/local-host` 的插件装配，单主人栈式推进（Mode L）。
- 涉及权限与 `C-08` 的项按 Mode C 走（A3、C6、H 组）。
- 其余按「一插件 / 一独立功能 = 一个小 PR」并行（Mode P）。

### Wave 0：薄合同（各 <200 行，先合）

| PR | 内容 | 模式 |
| --- | --- | --- |
| W0-1 | P2 插件模型 `output: { schema }` 合同与宿主透传 | S |
| W0-2 | P4 分页与截断约定 + agent-host 截断函数 | S |
| W0-3 | P6 回环工具补齐 | S |
| W0-4 | P3 Manifest `limits` 可选字段（字段集按第 9 节结论） | C（合同） |
| W0-1b | 结构化输出按协议能力走原生或「提交答案」工具（第 9 节 Q7），在 agent-host | S |
| W0-5 | P8 集成目录 `category` 等可选字段 | S |
| W0-6 | **规范入宪**：防腐规范第 8 节、PR 模板、执行手册第六节、`molis-plugin-dev` Skill 一条。纯文档，**随本方案同一个 PR 提交**，后面的 PR 都按它审 | S |

### Wave 1：并行整改

**A 组 · 插件一条路**（Mode L，local-host 单主人，按序叠）
1. A1：新建 P1，先换只读消费者，并修两个现成 bug：
   - 换掉：判断规则目标、状态机作用域、记忆场景（改成事件失效，删「重启后生效」）；观测登记已由 #2802 改读 Manifest，A1 只把它换到 P1 口上；
   - 修 bug：同步来的项目永远报第三方插件「未安装」（`project-catalog.ts:259`）；伙伴插件只看自带插件（`:172`）。
2. A2：页面路由与可达性：`page-routes.ts`、`web-project-pages.ts`、`web-project-platform-routes.ts`、`project-action-availability.ts`。
3. A3（Mode C）：本人权限与启用同意改为按「已确认安装」一条规则（盘点 A1 表第 4、5 行）。跨项目启用的授权范围与已有拒绝按第 9 节 Q3 执行。
4. A4：workbench 改读运行时目录，涉及导航面板、深链别名、搜索行、记录行、样式特性（设置页已由 #2802 完成）。合同枚举 `coding-basics` / `coding-companions` 改中性名。
5. A5：P1b 单一身份，删双查链。
6. A6：同步集合改为声明式、平台适配器执行（工作量最大，可排在本方案最后）。

顺带清零（并入 A1 或 A4）：
- 提示词里的「Coding」显示名：`prologue-surfaces.ts:286,293`、`system-prompts.ts:34`、`taskboard-prompt.ts:17`、`assistant-review-words.ts:26`，改为按能力描述；
- `knowledge/common.ts:57` 的 `/coding/` 正则；
- 送给模型的 `official` 字段：`prologue-action-gateway.ts:58,467`；
- `default-project-plugins.json` 里写的 Schedule UUID（第 9 节 Q5）。

**B 组 · 模型交结果只走工具**（第 9 节 Q7；2026-12-09 全仓彻查，逐处见盘点表 A2「B 组彻查」）

前置：
- W0-1b（agent-host）：`structured` 按协议能力走原生结构化输出或唯一必调的「提交答案」工具；本地解析只作最后兜底并标 `json_invalid`。同 PR 删 `kept-json.ts` 的扫括号救 JSON 与 `decodePrologueJsonOutput` 导出；#2855 的 `output: { schema }` 改走这条路。
- W0-1c 按 2026-12-10 裁定扩展后台插件使用的 `agent.draft-text`。输入可带 `output: "text" | { schema, name? }`。宿主在首次等待前复制结构，沿 #2855 的 `hostTextGeneration` 路径交给 Prologue 做 `local` 校验。所有回答都保留 `text` 和 `usage`。整份回答符合 schema 时另给 `value`，结构不符或 JSON 前后夹有说明时给 `json_invalid: true`（决定 70）。省略 output 或选纯文本时沿用原返回。验收覆盖以上分支、等待期间改动 schema，以及原调用的取消与撤权。Coding 的切换归 B13。

(a) 插件单次调用改 `output: { schema }`（等 W0-1b，各插件一个 PR）：
- B1 Todo：整理 `{candidates[], reference_only[]}`；读日期 `{dates[]}`。
- B2 表单起草 `{status, why, questions[]}`。
- B4 Cognia `{title, body, cited[]}`（正文里的 `[Sn]` 照原样显示，引用以 `cited` 为准）。
- B5 数据集 `{name}`。
- B8 Issues 命名 `{status, title, type, question}`（同删 `firstLine` 与 `title_language`）。
- B9 Feed 信息计划 `{message, action}`。
- B10 PPT `{title, slides[{title, bullets[], notes}]}`；`slidesFromMarkdown` 只留给本人粘贴导入。
- B11 工作流交接 `{title, body}`（同删「标题：」剥离，与 D4 合并）。
- B12 置物架提取结构 `{type: object}`。
- B13 编码起草（等 W0-1c）：提交说明 `{title, bullets[]}`、会话标题 `{title}`（#2832 新引入的取首行）、摘要不再剥代码块。

(b) 宿主与平台模块改走 W0-1b 的 `structured`，各删兜底解析：
- B6 技能工坊与技能编写（删 `parsedJson`）；
- B14 记忆提炼与整理（删 `salvagedList`）、知识卡片、会话摘要、自动化适配、上下文起草、上手提案 `{title, body, cited[]}`，各一个 PR；
- B15 agent-host 压缩选择 `{selections[]}`、结尾复查 `{last, changed, kept, forgot, button}`（走原生，压缩轮不挂工具）；
- B16 桌面操作风险判定（Mode C，守 `C-07` / `C-08`）：改结构化后保留「判不出按不可逆处理」。

(c) Agent 运行改为主人注册真工具，状态只从工具调用里取：
- B3 编码规划：规划角色声明 `result_schema`，经 Agent Host 的 `submit-result` 提交 `{title, steps[], blockers[], change_reason}`；Coding 从本轮 `submitted_result` 校验和展示提案；
- B17 Schedule 每轮用 `schedule.round.report {important, why?}` 交重要性。2026-12-10 用户决定：插件用 `services.agents.run({ report_action, … })` 启动的只读轮可绑定本安装的一项项目内报告命令。宿主核对声明、实际安装、`local_write` 效果与权限，给本轮一个按动作 schema 收参的工具。读目录、其他角色与子轮的权限照旧；报告处理器只可写本插件的私有存储，转调动作仍限只读。调用仍经过权限服务、原调用的写前检查和撤权边界。成功回执随本轮正文返回，Schedule 把最后一次成功报告与完整正文一起写入该回合，未报告按不重要处理。验收入真实调度回合及 S-task-grant-subjects 测试，覆盖报告、无报告、正文首行像旧标记、跨安装和越权命令的拒绝。
- B18 步骤进度：宿主另加 `step-progress {step_id, percent, basis}` 工具，删 `PROGRESS_UPDATE_RE`（不改 vendor 的 `board-report`）；排在 #2800 之后。

不算 R3、保留：把生成的成品文字渲染成文档块或链接（Pages、写作、助手回复）；外部接口返回的带类型结果（TypeSafe）。B7（`click-commit.ts`）切的是宿主自拼正文，归 #2824。

**C 组 · 截断与上限**（等 W0-2 / W0-4）
- C1 助理输入：草稿不再拒存；选区与附带材料不再截断，按 Q2 改为材料引用（本人输入一字不改）；子任务汇报与交接说明改为引用加统一截断标记。
- C2 列表分页：代码引用 50 条、项目文件 2000 个先截后分页、工作视图 30 轮、40 条关系、IM 搜索、蓝图、通知。
- C3 超时：VCS、起草、来源拉取、连接器 CLI 等由 #2815 按决定 88（D8）处理；#2815 已合入；本方案只做它没覆盖的——MCP 传输与连接器动作的 30 秒、写入检查器的 60 秒上限，以及 #2815 合入后复核仍剩的固定强杀。
- C4 助理预算：删 100 轮上限；委派、追问、自动续做、Prologue 运行配置（`prologue-node-port.ts:92`）按第 9 节 Q1 改。
- C5 用户配置不被挤掉：第 51 条关注规则（`assistant-followups.ts:375`）、剪贴板 10 条、动作日志保留、选择器把插件请求的 `max` 压到 30。
- C6（Mode C）：批准前 diff 只显示 600 行（`agent-review-surface.ts:409`），加「看完整改动」，满足 `C-08` 的知情批准。
- C7：任务结束汇报重试 5 次后静默放弃（`assistant-task-reports.ts:53`），改为退避不放弃，或告诉本人。

**D 组 · 时间与地区**（等 P5，Mode P）
- D1：UTC「今天」→ `localDate`，涉及工作记录、Goals 动量、Jelly、Pages、工作流（各插件一个小 PR）。
- D2：时间示例 `+08:00` 改为占位，偏移量来自本轮时区上下文（Schedule、Todo、助理规则）。
- D3：周首日、PPT 的 `lang`、字幕语言按界面语言排序、内置浏览器搜索引擎改为本人设置。
- D4：工作流模板占位符改 ASCII（`{title}`、`{body}`），界面显示本地化标签；输出不再剥 `标题：` 前缀。
- D5：本地协作续接页的 `zh-CN` 与无 `t()`（`modules/local-collab/public/`）。
- D6：存进数据的「未命名文档 / 文件夹」改为空标题加显示期 `t()`（Pages、工作流、判断规则）。

**E 组 · 一份事实一个主人**
- E1：P7 材料提取登记，删 12 份副本。
- E2：P8 集成目录：Feed 服务列表、Feed 与 Inbox 组织集合、产物库来源白名单、Todo 来源枚举改为开放的 `{ plugin_id, label_ref }`。
- E3：B 站、小红书抓取迁到官方集成（含 `Chrome/126` UA 与字幕质量阈值）。
- E4：P9 外部工具登记。
- E5：P6 地址：4173 字面量、回环判断、后缀清单、同步 `8788` 与协作 `4187` 改读配置。
- E6：桌面货架的浏览器检测从 `BrowserKind` 推出（Rust，走 native-checks）。
- E7：工作台连接器分组改为由目录声明，删 `model-api` / `mcp-bearer` 特判。

**F 组 · 检索与判断**（等相关在途 PR 合入）
- F1：记忆召回（等 #2798）：候选走 P10，权重与 0.85 合并阈值改为模型挑选加用户可调（第 9 节 Q4）。
- F2：项目推荐先按项目登记的目录匹配工作区路径，再交给模型，不再按名字模糊打分。
- F3：自动化推荐的技术栈表（等 #2797）：技能和角色声明 `project_hints`，或由模型匹配。
- F4：编码环境检查与 `@` 提及的符号提取改用 code-intelligence 的语言服务。
- F5：Cognia 与连接器摘要的私有排序改走 P10。

**G 组 · 模型可见文本**（并入 127，不另开）
补进 127 范围、127 现有文档没写到的：
- 工具标签「读取 / 不可撤回 / 修改」（`prologue-action-tools.ts:108`）；
- 桌面操控的观察文本与中文选择器「按钮:保存」（`computer-driver.ts:54`、`computer-act.ts:3`），改为按 AX role 识别；
- 助理每轮材料与委派说明（`assistant-round-materials.ts`、`assistant-dispatch.ts`、`assistant-delegation.ts`）；
- 「问题」插件的 `title_language` 按文字猜语言（`issues/src/naming.ts:26`）；
- Shelf 摘要提示词按「中文字数」计长度；
- 默认判断规则与角色指令里的中文。

**H 组 · 环境变量**（Mode C）
- `TYPESAFE_API_KEY` 与 `MINIMAX_API_KEY` 只在开发与测试档位生效，不再覆盖本人在界面选的连接。合同里的 `HOST_CREDENTIAL_NAMES`（`local-process.ts:163`）是 `C-02` 的子进程环境净化清单，**保留**并补 R8 注释；
- 两个密钥都不再读时，同 PR 删掉对应名字；
- Cloudflare Worker 缺发布档位时报错，不再回落到 `dev`（`worker.ts:56`）。

### 依赖与撞车

- **共享枢纽**：A 组与 C1 / C4 都改 `apps/local-host`，但文件不重叠（A 组在插件装配，C 组在 assistant）。可以并行；若 Step 0 实码发现同一导出，按序先后合入。
- **agent-host**：C4、G 组、A 组顺带项都碰它，排在 #2800 → #2810 → #2824 之后。
- 建议顺序：W0-6（规范）→ 其余 W0 → A1、B、D、E 并行 → C → F → A3 / A6 收尾。

## 8. 无用代码清理（每个 PR 同步删，不留尾巴）

按 Zero Dead Code，每项整改在**同一个 PR** 里删掉：

| 整改 | 同 PR 删除 |
| --- | --- |
| A 组 | 只读自带插件的分支；`builtinMarks`；`sceneAfterRestart` 与「重启后生效」文案；`builtinPluginByProjectKey ?? builtinPluginByManifestId` 双查；编译期 `OWN_DIRECTORY_SURFACES` / `SURFACE_ALIAS_MAP`；过时注释（如「只有本构建的 Home 插件在 Home 运行」）；以插件命名的样式特性枚举 |
| B 组 | 各处的剥代码块、扫括号、取首行、首行标记与进度正则；`kept-json.ts` 救 JSON；`salvagedList`；`parsedJson`；`output: "json"` 取值（由 schema 取代）；锁旧文字格式的测试。不符合 schema 时仍交回付费文本并标 `json_invalid`，这一条保留 |
| C 组 | 被移除的常量（`MAX_TEXT` 的草稿用法、`LIST_MAX_FILES`、`MAX_RESULTS`、`DELEGATION_LIMITS` 等）；锁死这些数值的测试；三语「过长」错误词条 |
| D 组 | 各插件私写的 `todayStr`；`+08:00` 示例；中文模板占位符与 `标题：` 剥离；存进数据的默认中文标题 |
| E 组 | 约 12 份文件类型与跳过目录副本、4 份后缀清单、4 处回环判断、5 处 4173 字面量；`FEED_ACCOUNT_SERVICES`；`EXTERNAL_DOCUMENT_SOURCES` 三处；Inbox 抄的组织集合；宿主里的 B 站、小红书抓取；按工具名的 if 链 |
| F 组 | `KIND_WEIGHT` / `SOURCE_WEIGHT` 等手调权重（若改由模型挑选）；4 个私有分词函数；编码 `mentions.ts` 的符号正则；`dependencySignals` 表 |
| G 组 | 中文工具标签、中文选择器的角色名映射、`title_language` |
| H 组 | 生产路径上的 `MINIMAX_API_KEY` 分支与环境变量覆盖界面选择的分支（`HOST_CREDENTIAL_NAMES` 属 `C-02` 净化清单，宿主还读这些密钥就保留） |

每个 PR 还要检查：
- 死错误码、三语死词条（127-4c 落地后由 CI 报错，之前手查）；
- 文档与包 README 里对旧字段、旧上限的描述；
- 只为旧写法存在的测试（按「三不写」删，PR 里列理由）。

## 9. 要你定的事

以下几条会改变你能感觉到的行为，或者涉及权限，需要你拍板。其余按原则直接做。

**2026-12-08 弹窗已定（Q1–Q4 均选推荐项）**：
- Q1：助理上限改为设置里可调，默认值不变，删掉单次 100 轮上限；
- Q2：长材料发送时改为引用；
- Q3：外装插件安装确认后与自带插件同待遇；
- Q4：记忆召回改为索引找候选、模型挑选，接受每轮多一次模型调用。

**2026-12-09 弹窗已定**：
- Q5：Schedule 默认预设挪到发行配置，新项目仍默认带 Schedule，平台代码里不再出现它的 UUID；
- Q7 结构化输出：插件要求按 schema 回答时，宿主按协议能力取最可靠的一条路。协议支持原生结构化输出的（OpenAI 兼容线 `json_schema`）走原生；不支持的（Anthropic 兼容线）只给模型一个「提交答案」工具、`toolChoice: "required"`，工具参数即答案，按 schema 校验；都不行才退回本地校验，不合仍交回原文并标 `json_invalid`。不从自由文本里抠 JSON。实现在 `horizontal/agent-host`（唯一 Prologue 消费方），不改 vendor。记为 W0-1b。
- Q7 扩展（同日）：**全仓**凡是模型把结果交给代码，一律走工具调用，不让模型按格式写文字再由代码解析。单次调用走上条的「提交答案」工具或原生结构化输出；Agent 运行由主人插件或模块注册真工具（例如提交计划、标记步骤完成、报告阻塞），状态与决定只从工具调用里取，不认回复里的标题、标记词或首行。全仓彻查结果并入 B 组（第 7 节），每个主人一个小 PR，同 PR 删掉旧的解析函数与锁旧格式的测试。

**2026-12-10 用户已定（E2，A4 #8）**：Feed 可使用 Home 当前登记的所有 `kind: "source"` 集成，包括外装集成。Manifest 以一项 `binding: "per_record", service_kind: "source"` 声明账号来源槽，具体槽号取目录服务号。本人在该安装、项目和记录上选账号时，宿主核对服务确有来源；拉取时再核对选中的来源集成及其服务。此声明限于来源拉取和绑定管理。S-71 的作用域、S-97 的双权限、并行动作与非只读要求、拉取前后复核、事件校验和 C-02 错误净化照原约定执行。验收用实际安装的外部来源，覆盖绑定、拉取以及对非来源、跨安装与卸载后调用的拒绝。

**2026-12-10 本人确认**
- F4（A4 #12）：Coding 环境检查使用 code-intelligence 的语言服务就绪信息，`@` 提及使用语言服务给出的符号和定义范围。首轮前可在 `workspace:read` 下启动本机已安装的服务，只读、断网、无命令执行权限，禁止下载或安装。该语言没有已安装服务时，选择器明确提示，不以正则猜测。
- A4 #27（Goals，R3）：同一次只读片段查询提供「记录进展」和「拆成步骤」，展示时不调用模型。仅在本人点击「拆成步骤」后，Goals 才通过 `services.model.complete` 调用一次模型，使用具名输出 schema 接收 `steps: [{ title }]`，将返回的步骤写入待确认的结构提案。仅在本人随后确认时才创建正式目标。若宿主标记 `json_invalid`，向本人展示完整模型原文，不添加步骤（决定 70）。Goals 在 Manifest 声明 `model:invoke`。
- Q6（日文周首日，复核 12 月 9 日决定）：跟随运行时地区数据，日文界面从周日开始，无日文特例。
- Q8（内置浏览器搜索引擎，取代侧栏 D18 的 Bing 预设）：首次地址栏搜索先由本人在浏览器内选择，再向所选引擎发送搜索词。记住本人的选择，设置页可更改。目录提供 Bing、Google、DuckDuckGo 和已有网页搜索引擎 Brave Search。

- **Q1 助理自己能干多久。** 现在写死：最多 5 个子任务、追问 2 次、自动续做 8 轮、单次最多 100 轮。
  - 推荐：改成设置里可调，默认值不变，单次的 100 轮上限删掉。
  - 另一种：全部取消上限，只保留随时手动停和久跑提醒。
- **Q2 很长的输入。** 现在超过 2 万字的草稿存不了，附带材料超过 4000 字会被悄悄截掉。
  - 草稿一律能存：按「不拒存草稿」原则直接改。
  - 推荐：发送时长材料改为引用，助理需要时自己去读全文，并且知道原文有多长。
  - 另一种：照旧截断，但在消息里注明「已截断」。
- **Q3 外装插件的权限待遇（2026-12-10 用户已定，A3）。** 本人在项目 B 明确启用一份已在项目 A 确认安装的插件，即在 B 同意这份安装已确认的权限。启用只在 B 写入缺少的长期授权，B 已有的拒绝继续有效，项目是否打开不影响结果。以 P1 里当前安装的清单与安装授权为准，自带插件的随构建确认适用同一规则。预览不产生安装授权，另一份安装的确认也不能代用。本人调用插件动作和场景时仍须有相符的运行中安装，并复核当前授权。
  - **同日第二次裁定。** 自带插件是项目的已启用成员时，即在该项目持有本机当前构建 Manifest 声明的权限。同步恢复的项目成员也如此，无需在本机再点启用。即使 Home 安装记录仍是旧构建，也取当前构建的声明。项目已有的明确拒绝优先，成员资格只在所属项目生效。外装插件仍需本机安装确认及该项目的启用同意，同步成员资格本身不授予它权限。
- **Q4 记忆召回。** 现在按手调的分数挑出 16 条记忆给助理。
  - 推荐：改成先用全文索引找候选、再让模型挑。代价是每轮多一次模型调用。
  - 另一种：只修分词（支持日文和韩文），分数规则不动。
- **Q5 新项目默认带 Schedule。**
  - 推荐：这条预设从平台模块挪到发行配置。新项目仍然默认带 Schedule，只是平台代码里不再出现它的 UUID。
  - 另一种：保持现状，作为产品预设注明出处。

**不改的**：
- 现有门禁和 CI 不改，不加新的源码扫描门禁；
- `C-01..C-12` 与 `L5` 底线一个不放宽。

## 10. 验收

本次在 `lane/acceptance-10`（集成基线 `51c8de608f`）运行以下五项，使用隔离的测试 Home。

### 1. 外装测试插件的五项声明无需重启即可生效

**验收结果 2026-12-11　PASS**

| 声明 | 运行中观察到的行为 | 测试文件与用例名 |
| --- | --- | --- |
| `ui.page_routes` | 安装前页面返回 404，安装后页面、片段和刷新路由返回插件内容。停用或卸载后路由消失。 | [installed-page-routes.test.ts](../../../tests/installed-page-routes.test.ts) · `a running project serves an external package's declared page, fragment and refresh only while enabled there` |
| `observation.coverage`、`subject_offer_choices`、`memory_scene` | 同一个包安装后，覆盖表出现该包的事实，已有规则能选中它的推荐动作，插件会话获得声明的记忆场景并能写入、读回该场景的记忆。 | [memory-plugin-scene-installed.test.ts](../../../tests/memory-plugin-scene-installed.test.ts) · `an external package supplies a rule target, observation coverage and a memory scene to the running Host` |
| `ports` | 项目先查询动作，再安装外部包。包通过声明的输出端口发布过程项，宿主按端口返回的版本引用读回发布方、类型和原始数据。必选输入与提供方的关系另见第 2 项。 | [installed-plugin-ports.test.ts](../../../tests/installed-plugin-ports.test.ts) · `a running project receives a process item published through a newly installed package's output port` |
| 已打开的工作台 | 安装后原页面出现插件入口，浏览器确认仍是同一份 document。深链打开指定记录，卸载后入口消失。 | [workbench-installed-directory.e2e.test.ts](../../../tests/workbench-installed-directory.e2e.test.ts) · `an open workbench follows a non-bundled plugin's navigation, links, rows and frame styles` |

4 个用例全部通过。浏览器由公共 test-kit 启动，本次 `MOLIS_WORK_TEST_CHROME` 指向独立的 Chrome for Testing headless shell 159.0.8154.59。复跑时将该变量设为本机专用测试浏览器的绝对路径。

```sh
MOLIS_WORK_TEST_CHROME="${MOLIS_WORK_TEST_CHROME:?请指定专用测试浏览器的绝对路径}" \
  node scripts/run-tests.mjs --jobs 2 --verbose --fail-on-all-skipped \
  tests/installed-plugin-ports.test.ts tests/installed-page-routes.test.ts \
  tests/memory-plugin-scene-installed.test.ts tests/workbench-installed-directory.e2e.test.ts
```

### 2. 同步来的项目正确显示本机的第三方插件安装状态

**验收结果 2026-12-11　PASS**

A1 用例 `a synced project's required external port provider is installed independently on each device` 在两个隔离 Home 间传递项目和启用记录。接收端选择的提供方起初为 `installed=false, active=false`，本机安装后两项均变为 `true`。两个外部插件中，接收端设置页的缺失名单只列出尚未安装的读取插件。整个文件 21 个用例通过。[security-invariants-project-metadata-sync.test.ts](../../../tests/security-invariants-project-metadata-sync.test.ts)

```sh
node scripts/run-tests.mjs tests/security-invariants-project-metadata-sync.test.ts
```

### 3. 日文界面在洛杉矶时区使用正确的日期、周首日和时间示例

**验收结果 2026-12-11　PASS**

| 验证点 | 测试文件与用例名 |
| --- | --- |
| 洛杉矶晚间跨过 UTC 零点时，「今天」仍是本地日期。日文日期筛选在秋季夏令时结束当天只命中该本地日的记录，预览与实际删除一致。 | [jelly-local-day.test.ts](../../../tests/jelly-local-day.test.ts) · `America/Los_Angeles: Jelly's "today" is the computer's date, and the series window rolls at its next midnight`；[observation-management.test.ts](../../../tests/observation-management.test.ts) · `Japanese UI date filters preview and delete the same local civil day across the DST change` |
| 日文日历以星期日为一周的第一天，日期与星期列顺序一致。 | [jelly-local-day.test.ts](../../../tests/jelly-local-day.test.ts) · `the calendar week starts on the UI language's first day: Sunday for en-US and ja, Monday for zh-CN` |
| 日文轮次把 `2026-11-23T07:59Z` 表示为 `2026-11-22T23:59:00-08:00`。Schedule 对缺少偏移量的输入给出格式示例 `YYYY-MM-DDTHH:mm:ss±HH:mm`。 | [assistant-methods.test.ts](../../../tests/assistant-methods.test.ts) · `M3: per-round skill handle translation, 37/37 visibility, cold-to-hot ordering, minute timestamp, and pinned situation`；[schedule-one-off-tasks.test.ts](https://github.com/molis-ai/molis-work/blob/88bf1f4edd7b2a8c76663abccfcb23c5cc85f7c1/tests/schedule-one-off-tasks.test.ts) · `RISK-07 a one-off time is checked as a reminder's: with a time zone, not past, within a year; a daily task still needs its clock` |

```sh
TZ=America/Los_Angeles node scripts/run-tests.mjs --verbose --fail-on-all-skipped \
  --test-name-pattern='Japanese UI date filters|the calendar week starts|Jelly.*today|per-round skill handle translation' \
  tests/observation-management.test.ts tests/jelly-local-day.test.ts tests/assistant-methods.test.ts
TZ=America/Los_Angeles node scripts/run-tests.mjs tests/schedule-one-off-tasks.test.ts
```

### 4. 超过一页的数据提供游标或剩余条数，发给模型的长文本标出省略量

**验收结果 2026-12-11　PASS**

| 验证点 | 测试文件与用例名 |
| --- | --- |
| 分页读齐工作及其关联对象。代码查询以游标读齐 73 条引用和符号，末页剩余量为零。 | [assistant-work-view.test.ts](../../../tests/assistant-work-view.test.ts) · `works and their related objects can be followed past the first page, within the requesting person's scope`；[code-intelligence.test.ts](../../../tests/code-intelligence.test.ts) · `a symbol query returns every reference and top-level symbol across pages` |
| 文件列表越过 2,000 项仍能找到末尾文件。IM 搜索和蓝图库的后续页也能读全。 | [system-materials-actions.test.ts](../../../tests/system-materials-actions.test.ts) · `sweep-02 P1-10: side panel file entries paginate past 2,000 files and >8 directory levels without silently dropping tail files`；[im-domain.test.ts](../../../tests/im-domain.test.ts) · `IM search pages through every match at the size the caller asks, newest first, and says when more remain`；[blueprint-adoption-service.test.ts](../../../tests/blueprint-adoption-service.test.ts) · `P1-10: the scene library pages drafts and adoptions by cursor, so every record past the first page stays reachable` |
| `truncateForModel` 按 Unicode 字符计数，预览带省略量和材料引用。模拟提供方收到了该预览，再通过材料读取工具分页取回逐字一致的全文。 | [prologue-inference-native.test.ts](../../../tests/prologue-inference-native.test.ts) · `a model preview counts whole characters and marks only material it leaves out`、`on-demand text inference exposes only the supplied material reader and returns exact pages` |

```sh
node scripts/run-tests.mjs --verbose --fail-on-all-skipped \
  --test-name-pattern='past the first page|every reference and top-level symbol across pages|a model preview counts|on-demand text inference' \
  tests/assistant-work-view.test.ts tests/code-intelligence.test.ts tests/prologue-inference-native.test.ts
node scripts/run-tests.mjs --verbose --fail-on-all-skipped \
  --test-name-pattern='file entries paginate|IM search pages through|the scene library pages' \
  tests/system-materials-actions.test.ts tests/im-domain.test.ts tests/blueprint-adoption-service.test.ts
```

### 5. 结构化回答按 §9 决定 Q7 验收

插件要求 schema 时，支持原生结构化输出的协议使用 `json_schema`，否则只提供一个必调的 `submit_answer`（`toolChoice: "required"`），校验工具参数后交给插件。只能取得文本时，宿主对完整回答做本地校验。**自由文本在 JSON 前后夹带说明时，插件收到 `json_invalid: true` 和完整原文，没有结构化值。** 模型同时提交了合规工具参数时，答案取自该次调用的参数。

**验收结果 2026-12-11　PASS**

- 原生请求及必调工具的请求体分别由 `a protocol with native structured output is asked natively, with no tool` 和 `without native output the model gets exactly one required submit tool, and its checked arguments are the answer, prose aside` 核对。两条协议的带说明文本分别由 `a natively asked answer with prose around it is not salvaged either: the original text is kept, marked invalid` 和 `a provider that ignores the required tool answers in text, which gets only the local check: prose around JSON is never salvaged` 核对。整个文件 7 个用例通过。[prologue-structured-answer.test.ts](../../../tests/prologue-structured-answer.test.ts)
- 插件接口对带说明的原文逐字断言 `{ text, json_invalid: true }`。用例为 `output schema: the model is asked for the plugin's structure the Host's one way (a model the Host was given for a test gets the local check), the plugin gets the decoded value when the answer fits, and an answer that does not fit or is not that JSON alone is still the plugin's, as text marked json_invalid (decision 70)`。[plugin-model-service.test.ts](../../../tests/plugin-model-service.test.ts)
- B2 的 Form 将整段原文保存成可编辑草稿。用例为 `hardcoding-remediation B2 a scene change: the model wraps its answer in prose, the Host hands it back json_invalid, and the whole text is kept`。[form-draft-questions.test.ts](../../../tests/form-draft-questions.test.ts)

```sh
node scripts/run-tests.mjs tests/prologue-structured-answer.test.ts
node scripts/run-tests.mjs --verbose --fail-on-all-skipped \
  --test-name-pattern='native structured output|one required submit tool|ignores the required tool|a natively asked answer|output schema:|hardcoding-remediation B2' \
  tests/prologue-structured-answer.test.ts tests/plugin-model-service.test.ts tests/form-draft-questions.test.ts
```

**工程验证（2026-12-11）**　`pnpm build` 通过。以下三项均以 0 退出，包边界检查报告 0 个错误，健康门禁通过，lint 检查了 4,481 个文件。

```sh
pnpm boundary:check && pnpm health:check && pnpm lint:ci
```

**另行验收**　第 127 批联动项（提示词、工具标签全英文）与附录 B 对 main 的复查（高影响项为零、保留的写死值都有 R8 注释）本次未执行。

## 附录 A：盘点清单

见 [inventory.md](inventory.md)：四类共约 110 条，每条有位置、写死了什么、会坏在哪、归属组和当前状态（待做 / 已合 / 在途 / 127 / 例外）。

## 附录 B：写死逻辑审查 Prompt

可直接贴给新会话或评审子代理。审 PR 时把最后一行换成「审当前分支相对 origin/main 的 diff」。

```text
你是 Molis Work 仓库的「写死与不灵活逻辑」审查员。只读，不改代码。先读 AGENTS.md、docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md（全文，重点第 2–8 节）、决定 89、specs/archive/hardcoding-remediation/spec.md。

判断标准：换一个插件、语言、时区、模型、端口、项目类型或数据量，如果就得改代码或会悄悄出错，就是写死。按 spec 第 3 节 R1–R7 逐类查，每类都要真的去搜：
R1 平台按插件出身分支或点名插件（含提示词显示名、JSON 预设、正则子串、合同枚举）
R2 业务上限、固定超时强杀、静默截断
R3 解析模型自由文本、手调权重、私有分词
R4 显示文案或 error.message 当身份或状态
R5 同一份清单、地址、端口在多处各写一份
R6 语言二元分支、UTC 当本地、写死时区或地区
R7 环境变量悄悄覆盖用户选择

可以保留的例外：C-01..C-12、L5、第三方固定格式兜底、单向否决、目录数据、有决定出处的产品预设、C-10 进程内信任。保留项必须带 R8 注释，没有注释的算问题。

每条都要打开前后文核实；查清仓库里是否已有对应的口（统一插件目录、schema 输出、分页约定、loopback、材料登记、集成目录）却没用。排除 vendor/、node_modules/、dist/、测试、scripts/、tooling/、specs/、docs/；和已开 PR 重复的标「已在处理」。

输出：按影响排序，不超过 25 条的表格：位置(path:line) | 写死了什么(≤2 行原文) | 决定什么 | 换场景会坏在哪 | 静默还是显式 | 例外与否 | 改法。然后列同类模式的出现次数（附搜索命令），最后用白话写 3–5 条「建议先动」，并按 Step 0 说明能否拆成小 PR。不提迁移或兼容方案，不建议新增源码正则门禁。

范围：整个仓库，基于最新 origin/main（先 git fetch，写明提交）。
```

## 附录 C：收尾复查结果（2026-12-11）

#3013 合入后，用附录 B 的 Prompt 对 main `41cbbc1d8f` 复查，分三路：R1/R5、R2/R3、R4/R6/R7。查出 4 项高影响，都已在收尾 PR 修好：

| 项 | 修法 |
| --- | --- |
| Shelf 给 AI 的文字、Markdown、链接和网页正文只取预览的前 2 万字，也不标截断 | 改读存下的全文，按 `subjectContextPage` 分页；预览只给界面用 |
| C-07 禁区应用名单只认简体和英文，日文、繁体写法的银行、券商、密码应用都不命中 | 名单补上日文和繁体写法，加上 PayPay；只会更严 |
| C-05 记忆防注入句式不认日文、繁体 | 补上日文和繁体句式；只会更严 |
| 首页「下一步」的默认规则只收自带插件声明的 `joins`，而且只在启动时算一次 | 从当前装好并启用的插件里收集，装、停、卸都不用重启 |

修好后高影响项为零。中影响 16 项、低影响 24 项都登记在 [BL-hardcoding-reaudit-1211](../../backlog/BL-hardcoding-reaudit-1211.md)，待排批次。

**2026-12-12 复核（main `5eb6232955`）。**

- 第 10 节五项验收在最新 main 上重跑，全部通过：
  - 第 1 项外装插件 4/4；
  - 第 2 项同步项目 21/21；
  - 第 3 项 ja 加洛杉矶时区 1/1、11/11；
  - 第 4 项分页与省略 2/2、1/1；
  - 第 5 项结构化 7/7、2/2。
- 对 `41cbbc1d8f..5eb6232955` 的改动又按附录 B 复查了一次：#3061 的四项修复里，Shelf、C-07、首页 joins 三项已确认到位。C-05 的繁体和日文句式只补了一部分，属高影响，已在本次收尾修好，C-07 也补上了几个漏掉的名字。范围内新改的代码没有新增高影响项。
- 新查出的中影响 4 项、低影响 12 项也登记在同一个 backlog 条目里。

**2026-12-12 全仓终查（main `26cb5d255d`）。**
- 按附录 B 对整个仓库再查了一遍，三路并行：R1/R5、R2/R3、R4/R6/R7。查出 2 项高影响，都已修好：
  - 宿主调用模型时，调用方没给输出上限就按 5,000 token 截断，截断信号也丢了（#3077）。
  - Shelf 里的 docx、xlsx 给 AI 读时正文为空，PDF 只给 2 万字预览（#3079）。按 2026-12-12 用户决定，`shelf.subject.read` 仍只需 `shelf:read`；文档正文改由新动作 `shelf.documents.read` 提取，它还需 `materials:read`（S-39）。
- 两处修好后，高影响项为零。
- 其余中、低影响项 33 条也登记在同一个 backlog 条目里。

**2026-12-12 最终核对（main `f1c6fd9426`）。**
- 第 10 节八条验收命令在最终 main 上重跑，全部通过。
- 上次终查的两项高影响修复确认到位：#3077、#3079。
- 对 `26cb5d255d..f1c6fd9426` 新合入的 20 个提交按附录 B 复查，查出 1 项高影响，已在本 PR 修好：团队成员被移出时抢救未同步改动，在句中改字只救回几个字母（「Tuesday」变成「Tues」），团队副本随后删除。现在本人改过的词整词保留，没有改过的团队词照旧不带走。修好后高影响项为零。
- 其余中、低影响项 14 条也登记在同一个 backlog 条目里。

