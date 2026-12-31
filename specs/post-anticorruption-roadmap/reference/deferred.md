# 暂缓与条件触发事项

[执行目录](../spec.md) · [参考分类](../spec.md#reference)

<a id="section-8"></a>

<a id="later-industry-planning"></a>

## 已编号、本期暂停

- [130-1 · 行业规划技能与工具、插件协作](batches/130.md#batch-130-item-1)（原 `70-10`，[BL-056](../../backlog/BL-056.md)）。[2026-12-13 调整](decisions.md#policy-industry-planning)后本期暂停，不随技术前置自动开工。现有行业方法继续可用。新增内容随本批做评测和三语验收。
- [123-5 · 生成内容出处追溯与反查](batches/123.md#batch-123-5)（原 `70-7`，仍编在第 123 批）。[2026-12-22 调整](decisions.md#decision-115)后本期暂停，前置齐了也不自动开工，不计入第 90 批。[方案和样稿](../../content-origins/spec.md)已备好；文稿、演示和待办照常使用，只是没有 AI 标记和统一出处。
- [126-2 · 自定义外观与皮肤包](batches/126.md#batch-126-2)（原 `71-1`，仍编在第 126 批）。[2026-12-23 调整](decisions.md#decision-117)后本期暂停，前置齐了也不自动开工，不计入第 90 批。[方案、评审结果和样稿](../../custom-appearance/spec.md)已备好；四套内置外观照常使用。

## 不排进本路径的

这些不是不做，是现在没有足够理由排进来；阶段 4 结束时再看一次。原条件触发项 `BL-925`（「第 3 个 `dual_instance` 插件出现时重评 Manifest 分节」）已随 2026-11-22 [决定 66](decisions.md#decision-66) 废除 `dual_instance` 与 Shelf 纯平台化而正式退役删除（记入 [已删除 BL 墓碑](../../../docs/backlog-removed.md)）。

- 插件市场与审核流水线（BL-058、BL-167）、团队/企业托管策略（BL-168）、MCP 服务端作者工具（BL-170）。（注：原「第三方插件强制申报状态机」条目已按 `AGENTS.md` 与[决定 70](decisions.md#decision-70) `D-07` 正式废除——插件 `state_machines` 为全平台按需自愿申报，不因插件来源强行加门。）
- 跨项目移动对象（BL-044）、问卷公网链接与 PPT 富排版（BL-045）、真实图像厂商（BL-046）、LLM Wiki 专有格式（BL-057）、浏览器自动捕获等新来源（BL-061）、群聊公网部署（BL-063）。
- 跨平台桌面与不依赖 `sandbox-exec` 的沙箱继任方案（C 端 M3／C-6；保留 S1 在已授权临时环境中的 R1～R6 隔离能力探针及据此选型的决定条件，不自动启动替换；Linux `ExtensionHost` 已随 `113-5` 落地 Node `--permission --no-addons` 隔离）、手机随手收（产品建议 I5）、用 ChatGPT 账号额度（I7，先要你确认能不能接）、国内写回飞书钉钉 WPS（I3）。（注：原暂缓的本地模型模板 I4 已随 `113-6` `BLIND-18` 落地 Ollama／LM Studio／Gemini 模板。）
- 外部 Agent 的上一层（产品建议 B4～B6：生成 `/goal`、spec-kit 导入导出、云端 Agent 远程桥）。
- 记忆与项目资料的向量召回（BL-036、BL-399）：等工具式检索的评测真出现「换个说法就找不到」再开。
- Coding 下一阶段 E 期里的 Vim 与快捷键、状态栏、导入配置及原未排期 ACP 方向。VS Code 扩展、Tab 补全与行内编辑已确定本阶段不做，不列为本期交付。
- 跨工具研究里的 O02（业务核对样例：用真实获授权业务数据做最小报价/核对样例，由界面与两个 AI 连续处理四次，含规则变更与业务数据导出；采用信号为能停用旧副本或界面/MCP/安装维护总负担下降，停止条件为需频繁救火、比表格更难查错、升级丢状态或业务数据带不走）、O03（分析、编码、回看共用一份研发说明：一个实际小功能跑三轮分析→编码→回看并含一次人改与陈旧 AI 写入冲突；采用信号为一份共享说明替掉人工回传正文副本，停止条件为本地 Markdown/Notion 同样顺手或仍逐轮复制正文）：先按上述对照任务试，成立再排（原 2026-10-18 归档研究已移入 Git 历史 `a45ddf09fc`，见[运营归档与取回索引](../../../docs/product-operations/archive/版本说明.md)）。O01、O04 已作为 D1、D2 排进体验债。
- 可分享产出的公开页（产品建议 I2 的后一半）：导出成文件已排（[需求清单 4](requirements.md#section-3-4)），公开页要先有发布面。

<a id="far-term-unscheduled"></a>

### 远期（未排批）

2026-12-09 用户定：下面几条从 backlog 移到这里，不排批次；原条目已删，墓碑在 [backlog-removed](../../../docs/backlog-removed.md)。

- 插件目录的审核流水线：自动安全扫描、人工审核记录、官方/第三方分层、上架/下架（原 BL-167，[墓碑](../../../docs/backlog-removed.md)）。
- 结构化观测与指标导出：调用、模型用量、工具失败、队列等待、插件生命周期，不带用户内容（原 BL-169，[墓碑](../../../docs/backlog-removed.md)）。
- 关闭应用后的持续执行与按时提醒：定时、委托与 Todo 提醒在服务进程不在时也能送达（原 BL-030，[墓碑](../../../docs/backlog-removed.md)）。
- Prologue 未接的能力：界面观察与计算机操作、语音、会话分支与受控导出、会话历史检索、SDK Refine、MCP 资源/Prompt/Elicitation、SDK Functions、网页检索与来源摄取，按需另立需求（原 BL-034，[墓碑](../../../docs/backlog-removed.md)）。
- 其余插件补片段级动作（现只有 Pages、Goals、灵光、Todo 提供）（原 BL-039，[墓碑](../../../docs/backlog-removed.md)）。
- P5 协作与关联线集成：同一输入键和节点找到消息、Run 和成果，题目由原 pending 结算（原 BL-307，[墓碑](../../../docs/backlog-removed.md)）；采用线 10-20 已停，余项归第 62／65 批。
- P6 协作旧路径退出与恢复验收（原 BL-308，[墓碑](../../../docs/backlog-removed.md)）；采用线 10-20 已停，余项归第 62／65 批。
- 情境覆盖率门禁：按内置目录算对象声明、创建入口、选区动作的覆盖表（原 BL-334，[墓碑](../../../docs/backlog-removed.md)）。

<a id="batch-109-shared-workspace-code"></a>

## 第 109 批留下的 Git、Diff、Coding 共用代码（已于第 113 批结清）

原 `109` 批暂留的 8 个文件／26 处插件名例外（原记于已随 `113-2` 退役的 `tooling/gates/plugin-name-exceptions.json`）已于第 `113` 批完成解耦收口：`coding-companions.ts` 等样式与硬编码已迁清，`scripts/gates/platform-plugin-names.mjs` 已收敛至仅 5 份显式登记的协议常量文件（`tooling/gates/platform-plugin-names.json`），原后续跟踪条目 `BL-post113-platform-plugin-names-and-reload-cleanup` 经实测满足后已移入[移除记录](../../../docs/backlog-removed.md)。

<a id="wave-4-ecosystem-extensibility"></a>

## 开放生态、架构扩展性与热路径性能预留（113.1 独立审查 Wave 4 记账）

第 `113.1` 批已完成 Wave 0–3 全部整改，对外文档黑话净化与三层拆分已落进 [`127-5`](batches/127.md#batch-127-item-5)，桌面拖拽转盘接第三方插件已落进 [`119-3`](batches/119.md#batch-119-item-3)；`modules/shelf` 单一 CAS 合一不做（用户 2026-12-22 定，[理由](batches/119.md#batch-119-5-plan)）。其余属于开放生态发包前或中远期演进触发的扩展性条目集中记账于此，按触发时机承接、不丢项：

| 类别 / 触发时机 | 具体架构演进与接口预留项 | 现状锚点 / 关联 Backlog |
| --- | --- | --- |
| **对外 npm 发包前**（开放外部插件作者独立安装前必做） | ① **拆分 `packages/contracts` 公开与内部子路径**：当前 98 个 `exports` 混出 12+ 内部模块，正式公开发布 `@molis-ai/molis-work-contracts` 前将内部模块拆出公共导出面；② **独立化 `tooling/plugin-cli`**：将共享包校验函数下沉至 `packages/plugin-sdk`，切断 CLI 对私有 `@molis-ai/molis-work-plugin-runtime` 的依赖，使外部作者可直接独立 `npm install`（当前仍经本体 `molis-work plugin` 命令使用）。 | `packages/contracts/package.json`、`tooling/plugin-cli/package.json`、[`BL-plugin-cli-standalone-install`](../../backlog/BL-plugin-cli-standalone-install.md) |
| **扩展第 23 类场景 / 新模型 / 集成平权时** | ① **解耦 3 处封闭枚举**：将 `ModelApiFormat` + `ModelAuthMode` 改为数据驱动能力描述符（消除 `model-providers.ts` 硬编码）、移除每库 SQLite `CHECK` 中的封闭 `OVERVIEW_KINDS`（`plugin-overview.ts`）、将 `PLUGIN_CONTRIBUTION_POINTS`（`refresh.ts`）改为开放注册；② **融合 `kind: "app"` 与 `kind: "integration"`**：允许单插件兼得自定义界面与 `S21` 集成槽位（消除 `integration-declarations.ts` 硬分裂），插件外部服务读取迁入 `ExtensionHost` 归 [129-1](batches/129.md#batch-129-item-1)。 | `packages/contracts/src/modules/model-providers.ts`、`packages/plugin-sdk/src/{overview-rows,integration-declarations}.ts`、`packages/contracts/src/platform/refresh.ts`、`packages/contracts/src/platform/plugin-readers.ts` |
| **插件市场启动前**（衔接 `BL-058`） | 预留 `PackageVerifierPort` 与可选 `provenance` 透传字段（`package-verification.ts` 已宽容外层信封未知键，继续保持运行期零强制签名）。包体积已统一为 `SKILL_LIMITS.packageBytes` 64 MiB（`L5-02`）。 | `packages/plugin-runtime/src/package-verification.ts` |
| **团队 / 多人空间启动前**（衔接 `BL-168`） | 为 `CallPrincipal` 预留可选 `userId` / `tenantId` / `role`，扩展 `PermissionScope` 与 `ShellEventFrame` 多用户路由，替换单人 `LOCAL_PERSON_ACTOR_ID` 硬编码，并从线性 revision 演进多成员冲突处理。 | `packages/contracts/src/platform/{permissions,actions,shell-events}.ts` |
| **跨平台桌面与移动端**（衔接 C-6 / M3） | 补齐 Windows 沙箱实现（消除 `extension-host/launch.ts` `unsupported_platform` 与 Studio `build.ts` macOS 标志）、抽象桌面 `bundleId` 与跨平台钥匙串接口、为 Mobile 预留远端 Host 代理模式与 `"mobile"` entry。 | `apps/local-host/src/extension-host/launch.ts`、`horizontal/plugin-studio/src/build.ts` |
| **热路径性能优化**（择机性能批或触及对应模块时顺手修） | 消除 113.1 独立审查记账的 5 处热路径瓶颈：`modules/artifacts` O(V) 全扫与 `artifact-actions` O(E)、`server/src/im/reads.ts` 150–240× N+1、`apps/local-host/src/surface-placement.ts` 串行 `await`、macOS `apps/desktop/adapters/tauri/src/shelf_hotkeys_macos.rs` 无超时 `curl` + `runtime_env.rs` 启动阻塞 login shell + 冗余 `reqwest` 依赖。 | 上述 5 处对应源码文件 |
| **113.1 独立审查 P2 尾项收口**（触及对应模块时顺手清理，零行为阻断） | ① **`P2-01` (`S-104` `pinnedToAnother`)**：表外连接器跨插件绑定策略保持现役 `S-104` 安全隔离（`connectors/access.ts`），待开放生态连接器共享再议；② **`P2-04`**：`assistant-attachments.ts` 补 `HEIC` 识别；③ **`P2-07`**：清理 3 处残余业务硬顶/超时（`form/src/drafting.ts` 24h `LIFETIME_MS`、`prologue-node-kit.ts` `MAX_COMPOSED_INSTRUCTION_CHARS = 64_000`、`plugin-vcs-service.ts` `VCS_WRITE_TIMEOUT_MS`）；④ **`P2-08`/`09`/`12`**：清理 `packages/storage/src/versioned-file.ts` 旧版拒读、`installer/fingerprint.ts` 残留 `"src"` 与 `state-vocabulary.ts` 残留 `services/connector-host`；⑤ **`P2-13`**：92 处原生插件动作处理器入参 `as` 强转按 `AGENTS.md` 渐进迁至 `InferActionInput<typeof schema>`。 | 上述对应源码文件 |


