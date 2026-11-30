# 暂缓与条件触发事项

[执行目录](../spec.md) · [参考分类](../spec.md#reference)

<a id="section-8"></a>

## 不排进本路径的

这些不是不做，是现在没有足够理由排进来；阶段 4 结束时再看一次。原条件触发项 `BL-925`（「第 3 个 `dual_instance` 插件出现时重评 Manifest 分节」）已随 2026-11-22 [决定 66](decisions.md#decision-66) 废除 `dual_instance` 与 Shelf 纯平台化而正式退役删除（记入 [已删除 BL 墓碑](../../../docs/backlog-removed.md)）。

- 插件市场与审核流水线（BL-058、BL-167）、团队/企业托管策略（BL-168）、MCP 服务端作者工具（BL-170）。
- 状态机申报对第三方的强制：插件市场与第三方安装（BL-058、BL-167）开放时，未申报状态机的第三方插件不能上架／安装（用户 2026-11-08 定；[状态与状态机平台能力](../../state-machine-platform/spec.md) §5、§9）。
- 跨项目移动对象（BL-044）、问卷公网链接与 PPT 富排版（BL-045）、真实图像厂商（BL-046）、LLM Wiki 专有格式（BL-057）、浏览器自动捕获等新来源（BL-061）、群聊公网部署（BL-063）。
- 跨平台桌面与不依赖 `sandbox-exec` 的沙箱继任方案（C 端 M3／C-6；保留 S1 在已授权临时环境中的 R1～R6 隔离能力探针及据此选型的决定条件，不自动启动替换）、手机随手收（产品建议 I5）、本地模型模板（I4，按 Prologue 收敛口径暂缓）、用 ChatGPT 账号额度（I7，先要你确认能不能接）、国内写回飞书钉钉 WPS（I3）。
- 外部 Agent 的上一层（产品建议 B4～B6：生成 `/goal`、spec-kit 导入导出、云端 Agent 远程桥）。
- 记忆与项目资料的向量召回（BL-036、BL-399）：等工具式检索的评测真出现「换个说法就找不到」再开。
- Coding 下一阶段 E 期里的 Vim 与快捷键、状态栏、导入配置及原未排期 ACP 方向。VS Code 扩展、Tab 补全与行内编辑已确定本阶段不做，不列为本期交付。
- 跨工具研究里的 O02（业务核对样例：用真实获授权业务数据做最小报价/核对样例，由界面与两个 AI 连续处理四次，含规则变更与业务数据导出；采用信号为能停用旧副本或界面/MCP/安装维护总负担下降，停止条件为需频繁救火、比表格更难查错、升级丢状态或业务数据带不走）、O03（分析、编码、回看共用一份研发说明：一个实际小功能跑三轮分析→编码→回看并含一次人改与陈旧 AI 写入冲突；采用信号为一份共享说明替掉人工回传正文副本，停止条件为本地 Markdown/Notion 同样顺手或仍逐轮复制正文）：先按上述对照任务试，成立再排（[归档研究](../../../docs/product-operations/archive/research-2026-10-18/2026-10-18-跨工具多轮机会研究.md)）。O01、O04 已作为 D1、D2 排进体验债。
- 可分享产出的公开页（产品建议 I2 的后一半）：导出成文件已排（[需求清单 4](requirements.md#section-3-4)），公开页要先有发布面。

<a id="batch-109-shared-workspace-code"></a>

## 第 109 批留下的 Git、Diff、Coding 共用代码

第 109 批把 Git 的写入、索引与集成搬进了 `plugins/native/git`，但 Git、Diff 与 Coding 三个插件共用的展示与解析代码仍在平台包里：差异视图与统一 diff 解析（`packages/plugin-sdk/src/diff-view.ts`、`unified-diff.ts`、`browser.ts`、`ui/coding-basics.ts`）、设计系统里的差异样式与 `coding-*` 样式特性（`packages/design-system/src/styles/diff-view.ts`、`primitives/coding-basics.ts`）、工作台的 `apps/workbench/src/styles/coding-companions.ts`，以及合同里变更集的两个类型标识 `diff.changeset`、`coding.changeset`（`packages/contracts/src/modules/workspace-artifacts.ts`）。共 8 个文件、26 处点名插件，登记在 `tooling/gates/plugin-name-exceptions.json`（`kind: deferred`），计数只许变小。

交第 113 批：按决定 70「平台不硬编码具体插件」，把这些代码搬回用它的插件，或改成不点名插件的平台原语（差异视图本身是通用能力，样式特性与类型标识按插件声明）；搬时跑 `pnpm visual:compare`，例外随搬随删。由统筹会话 2026-11-29 定，不在第 109 批做。

