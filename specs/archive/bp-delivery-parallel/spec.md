# Molis Work：BP 缺口并行交付

> 归档（2026-10-01，合入后梳理）：判定为**已作废**。2026-09-26 派发协调文档，子任务各有 spec（connector/cognia/onboarding 等）。没有剩余事项。

2026-09-26。用户已授权「派发多个 session 并行开始」，并明确所有 AI 能力使用 Prologue。本轮授权从审计转为实施；此文件管理跨任务边界，子任务自行完善各自唯一需求书后持续实现，不停在计划阶段。

## 目标与证据

定位与承诺见 `outputs/molis-work-positioning-2026-09-25/bp.zh-CN.md`。当前已有 Connector、首页建议/动作、Artifact 固定版本、Character、Prologue、Alchemist 局部方法沉淀及首次资料导入；Builder、动作架构、Connector、Onboarding、Shelf 和整体体验均有其他活跃任务。新增工作补齐启发式个人助理、跨任务复利、跨端团队，不重建现有能力。

各新增任务目标为所声明范围的「内部完整」：真实存储、真实业务调用、首次使用及异常恢复可实操。工程、真实模型/产品实操和用户本人验收分开记录；不可把固定响应、窄屏截图或本机模拟双用户当作真实模型、真机手机或外部团队验证。首条路径用于尽早验证方案，不替代最终约定范围。

## 全局约束

- 所有模型推理、总结、建议、排序、学习和 Agent 执行均走项目已有 Prologue/Agent Host。Connector 负责取数及业务工具，不作为绕过 Prologue 的模型入口。不得增加模型供应商直连、另一套 Agent Runtime 或独立隐性记忆。
- Character 沿用现有系统；用户偏好属于用户可查看、纠正、停用的数据，不把一次忽略自动升级为永久规则。
- 建立在授权材料、现有项目/成果身份和共享动作体系上；不自动读取所有账号、外发消息、发布或购买服务。
- 新任务使用独立工作树，延续当前工作代码；启动时核对基础是否含当前动作迁移、Prologue 及既有插件。原 checkout 仅作只读对照，不能覆盖其他任务修改、清理工作区或全量提交现有变动。
- 每个实施任务最多一个 writer。共用入口、Agent Host、动作核心、全局存储迁移、workbench 导航和依赖锁文件按原 owner 串行接入；新任务先形成专属模块和精确接入需求。依赖不足时继续独立部分，不造第二套共用机制。
- 新界面先做真实或逼真内容的高保真可交互切片，覆盖加载、失败、低质量、空态、继续和用户介入，再完成已授权实现。

## 新增并行任务

| 工作项 | 主责 | 边界与依赖 |
| --- | --- | --- |
| [个人助理](https://github.com/molis-ai/molis-work/blob/a45ddf09fc5b826d17470e7ace38be54c9bc9469/specs/archive/bp-delivery-parallel/work-items/personal-assistant/spec.md) | 工作上下文关联、触发、建议、打扰策略、反馈与用户偏好 | 使用 Connector 数据和既有动作；消费复用服务返回的历史成果，不负责成果存储或再造方法库 |
| [成果与方法复用](https://github.com/molis-ai/molis-work/blob/a45ddf09fc5b826d17470e7ace38be54c9bc9469/specs/archive/bp-delivery-parallel/work-items/work-reuse/spec.md) | 合适成果发现、时效与适用性、方法确认/维护、下一次任务使用与收益验证 | 沿用 Artifact 与 Alchemist 已有模式；不实现全局建议队列、提醒或个人画像；向助理提供候选与证据 |
| [跨端与团队](https://github.com/molis-ai/molis-work/blob/a45ddf09fc5b826d17470e7ace38be54c9bc9469/specs/archive/bp-delivery-parallel/work-items/cross-device-team/spec.md) | Server、设备配对、成员权限、共享进度、断线接续和可迁移工作资产 | 以已有项目/Artifact/动作语义为边界；不复制模型运行时或共享私人 Connector 凭据 |
| [现有 AI 统一至 Prologue](https://github.com/molis-ai/molis-work/blob/a45ddf09fc5b826d17470e7ace38be54c9bc9469/specs/archive/bp-delivery-parallel/work-items/prologue-convergence/spec.md) | 迁移旧推理入口，实施共享推理端口与SDK必要扩展，保持现有业务行为 | 已明确移交inference适配/resolver及既有Runtime装配；原动作owner保留Action权限/Character/Workflow和project-host生命周期，不另建Runtime |

原动作任务继续唯一负责动作定义/发现/权限/执行、Agent 和 Character 工具统一，以及工作流映射/中断恢复。原 Connector 任务负责连接、授权、取数与真实调用。原 Builder 任务负责插件生成、沙箱和 Cognia 2。原体验与 Onboarding 任务负责共同工作台入口和渐进委托的用户旅程。

## 必须交接的接口与顺序

1. 助理与复用任务先约定最小交接：项目/任务上下文及用户授权范围进入；固定版本候选、来源、适用条件、时效疑点和用户确认的方法引用返回。字段服从现有身份体系，避免双份事实。
2. 助理输出建议，用户确认后调用现有 Action；方法服务输出可用方法及采用记录，均不自行拥有业务副作用。
3. 跨端任务先用现有项目进度与成果实现两客户端路径；助理与方法能力可在接口稳定后追加同步，不让云端决定本机私有数据事实。
4. Cognia 2 将替代旧知识库，而当前 Onboarding 依赖旧 Cognia 保存原文与版本。Builder 与 Onboarding 原 owner 明确新的资料持有方和引用/继续路径；不恢复用户已否定的旧数据兼容，不让知识库改版切断新用户导入。
5. 三次同类真实工作作为联合验收：第一次交付；第二次沿用确认成果/方法；第三次因相关变化得到可执行建议。统计解释、准备、修正投入和错误，不只统计自动化数量。

## 非本轮自动授权范围

不代用户招募/联系客户，不发送邮件或群消息，不开通付费基础设施，不部署公网服务，不对外发布，不宣称商业验证已完成。真实客户与付费验证仍需在用户提供对象和授权后开展；内部试用路径、测量方案和本地可运行服务属于已授权范围。

## 状态

公共 Server core 已按冻结清单接入原 checkout，IM 领域保留原 owner 文件。本次依赖窗口由 Builder 明确交给统筹：仅登记 root workspace/filter/inventory、local-host 的 server/im-ui 依赖，并基于当前 manifest 更新锁和链接；保留 Builder 的 TypeScript 运行依赖等在途修改，不覆盖整份工作树锁文件。验证 package inventory、workspace 解析和依赖无环，不触碰 dist；随后将依赖窗口交回 Builder、产物构建交原动作 owner，IM adapter 由聊天 owner 在依赖产物就绪后接入。`apps/server` 与资产迁移随后按专属冻结清单接入：统筹新增该app源码/测试和inventory，在Builder二次交来的窗口登记7个既有workspace依赖，主树noEmit通过后返还依赖窗口。其正式构建及当前主树CLI复验仍由动作owner安排，不宣称主入口或真机跨端路径完整。

已写入总边界和四个子任务；第四项来自已核实的文字/图片模型直连实现，是用户「所有 AI 使用 Prologue」的必要迁移。任务标识与启动情况由本任务维护在 `dispatch.md`。各子任务维护自己的实现、验证与未完成项，共享入口变更由原 owner 串行处理。
