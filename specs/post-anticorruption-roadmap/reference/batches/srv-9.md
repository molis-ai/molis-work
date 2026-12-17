# SRV-9 · 项目模型、外网边界与局域网服务

[执行目录](../../spec.md#server-batch) · [服务端批总则](../server-batch.md#server-batch) · [上一批 SRV-8](srv-8.md) · [执行规则](../execution-rules.md)

<a id="srv-9"></a>

> 2026-12-17 [决定 106](../decisions.md#decision-106)：原 `62-2`（[第 62 批](62.md#batch-62-item-2a)）整项后置到这里，和服务端批一起做。它不需要服务端，排在这一批只因为时间在 `1.0.0` 之后。

**交付进度**　交付 PR 正文写一次回执，规则见[收尾规则](../batch-runbook.md#delivery-status)，结果汇入[交付状态表](../delivery-status.json)。

## 给人讲清楚

这一批让你管住「一个项目能用谁、能连哪」，也让你用上自己局域网里的服务：

1. **按项目限定模型和网站。** 公司项目要保密时，可以设定这个项目只准用哪几个模型、只准连哪些网站。AI 用别的会被挡住，界面说清为什么、去哪里改。
2. **放行你自己的局域网服务。** 家里或公司另一台机器上的 Ollama、内网 MCP 工具服务，现在填了地址也连不上。做完后，你亲手填写并明确放行的「主机 + 端口」可以连，其他内网地址照样拦着。
3. **少误拦，多一层防外泄。** AI 读过外部内容之后，只收紧发出去就收不回的动作，不拦本地草稿。
4. **模型设置多两个选项。** 可以选 OpenAI Responses 协议；可以按模型标明「支持原生结构化输出」。

需要你做的：发令开工；开工前看一次轻量样稿（模型和网站怎么限定、被挡住时怎么提示和恢复、局域网地址怎么放行和撤回）并定下。

## 交付与前置

- **阶段／类型**：服务端批（时间在 `1.0.0` 之后，本项不需要服务端、云账号或部署）；横向能力（权限与出站）、底层与架构
- **需求来源**：[统一权限总规范][SLIM]（`D-19`/`D-22`/`SLIM-17`、§5.9 第 20 条）、[Tool][TOOL]、[MCP][MCP]、[决定 84](../decisions.md#decision-84)（`R-13`）、[决定 98](../decisions.md#decision-98) ⑤、[决定 99](../decisions.md#decision-99) ⑤
- **前置／待决**：由用户发令开工；等 [`REL-5`](rel-5.md)（M1 `1.0.0`）
- **可并行项**：不等 `SRV-1`～`SRV-8`，它们也不等本项。会碰模型设置、项目设置和设置同步的文件，开工前按当时的开放 PR 错开
- **UI 要求**：先定样，覆盖项目模型与网站限定、受限提示与恢复、局域网地址放行与撤回；新增界面按需懒加载，全程 `zh`/`en`/`ja` 三语
- **粒度**：1 个交付项，按[决定 86](../decisions.md#decision-86) 可拆成 3 个独立小 PR：项目限定与沾染边界、局域网放行、模型设置两项
- **合同**：`1.0.0` 之后不能再原地改设置的形状。新设置只增不改、旧客户端忽略不认识的字段，按[合同变更流程](../../../../docs/system/CONTRACT-CHANGES.md)与 `REL-4-A` 的 `U5` 规则走

| 交付项 | 做什么、产出什么 | 该项前置 |
| --- | --- | --- |
| <a id="srv-9-item-1"></a>`SRV-9-1` · 项目模型限制、出站外网边界、局域网服务放行与模型设置两项（原 `62-2`） | ① **项目限定**：在平台与分区设置层经 `UnifiedPermissionService` 落实「项目允许调用的模型集合」与「允许访问的外网」及清晰的恢复提示。叠在 [`115-2`](115.md#command-policy) 的联网开关之上：开关管开和关，本项管能连哪些，不另造第二个开关。安全拒绝测试与不变量表同提交。② **局域网放行**（[总规范 §5.9 第 20 条][SLIM]）：用户亲手配置并明确放行的局域网 Ollama 模型服务、局域网 MCP 与 OAuth 端点可以连，按确切的 `主机+端口` 放行，消费 `62-0` 已换入的 `allowedPrivateHosts` 透传；不放宽云元数据（`169.254.169.254`）和没点名的内网地址，AI 与插件仍守 `C-04`。③ **沾染边界**（`D-22`）：只约束不可逆的外部发送，不误拦本地与私域草稿，按轮收敛。④ **模型设置**：开放 OpenAI Responses 协议（`openai-responses`），与现有两条协议同样可选、同样受出站边界约束；按模型标明「支持原生结构化输出」，默认关，官方 OpenAI／Anthropic 模板可默认开，开了的模型拿固定格式回答才发原生格式参数，其余照旧走交卷工具或提示内格式。尊重系统代理与标准 `gzip`/3xx 重定向。 | [`REL-5`](rel-5.md) |

<a id="scope"></a>

## 边界

- **不重做已落地的**：本人在工作台粘贴的公司内网或本机链接可以读（`D-19` ①，`113-6`）、`dns.google` 硬连已删（`#2642`）、本机回环上的模型服务免钥匙可用。本项只核对它们没有退步。
- **命令沙箱不归这里**：OS 沙箱子进程的本地 CONNECT 隧道与 `198.18.0.0/15` Fake-IP 代理归 [`65-0`](65.md#batch-65-item-0) `C2`（[决定 84](../decisions.md#decision-84) `R-13`）。
- **局域网名单跟不跟账号走，定样时由用户定**：建议只留在本机，换一台电脑所在的网络不同，同一个地址可能是另一台机器。

<a id="goal-prompt"></a>

## Goal Prompt

```text
你在 Molis Work 仓库里推进路线书第 SRV-9 批「项目模型、外网边界与局域网服务」（原 62-2，决定 106；post-REL-5，用户发令后开工，不等 SRV-1～8）。照 specs/post-anticorruption-roadmap/reference/batch-runbook.md 推进，开工前先过决定 86 Step-0 批前拆解与模式评估，可拆 3 个独立小 PR。交付、前置和边界以 specs/post-anticorruption-roadmap/reference/batches/srv-9.md 的 #srv-9-item-1 与 #scope 为准；它和这段对不上时以它为准，并顺手改正这段。

原需求：specs/slimming-and-unified-permissions/spec.md（D-19、D-22、§5.9 第 20 条）；specs/prologue-strategies/{mcp,tool}.md

本批交付：
1. `SRV-9-1`（#srv-9-item-1）：先出轻量样稿（项目模型与网站限定、受限提示与恢复、局域网地址放行与撤回，zh/en/ja 三语）给我定下。经 UnifiedPermissionService 落地项目可用模型与可连外网，叠在 115-2 的联网开关之上，不造第二个开关；放行用户亲手配置的局域网 Ollama/MCP/OAuth 的确切主机+端口（消费 62-0 的 allowedPrivateHosts 透传），云元数据与没点名的内网地址照拦；沾染只约束不可逆外部发送；模型设置开放 openai-responses 与按模型的原生结构化输出标记。安全拒绝测试与不变量表同提交。设置形状只增不改，按 docs/system/CONTRACT-CHANGES.md 走。

交付进度只登记一次。交付 PR 正文写一次回执，规则见 batch-runbook.md#delivery-status，合入后自动汇入 specs/post-anticorruption-roadmap/reference/delivery-status.json 对应的状态，不手改该文件。只读或已移交的项不填。
```

[MCP]: ../../../prologue-strategies/mcp.md
[SLIM]: ../../../slimming-and-unified-permissions/spec.md
[TOOL]: ../../../prologue-strategies/tool.md
