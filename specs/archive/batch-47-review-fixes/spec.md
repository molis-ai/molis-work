# 第 47 批独立复核修复

> 归档（2026-11-24）：判定为**已实现**。#2264 已合入 main，负责人 Codex。剩余事项已移到统一待办清单：BL-b47-acceptance、BL-b47-review-followups。

基线为 #2239 的合入提交 `1ab4eb5b6b`。目标是让本批已经约定的安装、运行与恢复路径达到内部可用，最终头的工程证据和本人验收分别记录。

依据是[第 47 批](../../post-anticorruption-roadmap/reference/batches/47.md)、[创作台升级 §7.0](../../plugin-builder-upgrade/spec.md#70-2026-11-21-安装确认的定样第-47-批用户定)与[状态机规格](../../state-machine-platform/spec.md)。Home 和项目各装一位同编号发布者，保留旧安装行与草稿，恢复同一版时沿用原批准。第 48、68 批的范围照现行路线书。

| 编号 | 行为与验收 |
| --- | --- |
| B47-F1（BL-586） | 已装包页面的调用端按宿主绑定的安装和运行范围路由。两位发布者各用自己的正文、语言和数据；停用任一份不影响另一份。拒绝过期安装身份。项目已装页面和动作入口共用 V16 的插件 ID 校验。用 `studio.*` 和普通反向域名的签名包实际打开并读写数据。 |
| B47-F2（PBU-47-9） | 只识别旧创作台形状的退役未签名行，退出已装视图、签名包冲突检查和状态机登记。旧行和数据保留，旧草稿可以重新签名安装。同范围内实际存在的其他发布者仍受保护。 |
| B47-F3（损坏恢复） | 包损坏时原位置有平台恢复卡。本人可用留存的原签名包修复，留存包也坏时选择原包。校验当前安装、仍受信的发布者、版本和 Manifest 摘要；有可验证的原包时也核对签名内容。沿用批准与密钥，保留安装和数据。保护入口和卸载沿用宿主设置的本人授权。覆盖坏包、换版、撤信、恢复后读取和损坏包卸载。 |
| B47-F4（B12） | 创作台用页面的草稿服务保存未提交原文，按当前创作草稿隔离。在需要处理的草稿里触发授权过期，刷新后恢复并可重发，只在宿主接受后清除对应原文。 |
| B47-F5（SMP-06） | Runtime 用 SDK 校验启动交出的声明，再与 Manifest 比较。重复终态和其他不一致拒绝，错误指到机器编号，其它插件仍可启动。 |
| B47-F6（PBU-47-5） | 安装单失败原因和失败步骤由宿主错误合同给出，外壳按当前语言呈现。用真实拒绝与启动失败复验两种语言。 |
| B47-F7（收尾） | 调用链与路线书指向实际安装入口、合入状态和剩余验收。视觉审计覆盖拆分后的创作台页面、样式与语言；原有检查照常。 |

涉及 Host 页面授权、已装包、动作合同、Plugin Runtime、创作台客户端和 Workbench 恢复界面。新增公开动作按阶段一登记，已有安装表与签名包格式不变。构建后用公共机器槽跑定向安全、发布和浏览器回归，按改动重生成快照并验证安装资源和边界。真实模型、真实 Home 与本人验收保留独立口径。

## 复验证据

| 编号 | 隔离 Home 与定向回归 |
| --- | --- |
| B47-F1 | [Home 已装插件测试](https://github.com/molis-ai/molis-work/blob/54834827bb0e4d022320716356864e2ffb4ac55f/tests/home-installed-plugins.test.ts) 在真实 Workbench 框内读两家的中英文名与不同数据，互相停用后复读。 |
| B47-F2 | [签名发布测试](https://github.com/molis-ai/molis-work/blob/54834827bb0e4d022320716356864e2ffb4ac55f/tests/studio-signed-publishing.test.ts) 保留旧安装行，登记查询已排除它，同一草稿编号下的现行包签名后可以运行。按 [V16／U13](../../post-anticorruption-roadmap/reference/batches/44b.md#batch-44b-item-0)，现行包使用 `studio.<编号>`，退役记录沿用原编号。此前另从创作台点发布、确认安装并打开便签，完成实际写入。 |
| B47-F3 | [损坏包回归](../../../tests/security-invariants-broken-package-uninstall.test.ts) 从原舞台点装回。项目缺代码时用留存签名包，Home 丢失留存目录时选原包。开回原数据并重启，核对代次和批准；旧目标、错误发布者与撤信拒绝。损坏包卸载由原有 B27-UN 用例复验。 |
| B47-F4 | [创作台浏览器测试](https://github.com/molis-ai/molis-work/blob/54834827bb0e4d022320716356864e2ffb4ac55f/tests/plugin-builder-stage.e2e.test.ts) 等预览读取结束、关闭真实进度流后前移宿主时钟。第一次提交 403，刷新同一草稿保留原文，重发成功后清除。 |
| B47-F5 | [状态机登记测试](../../../tests/security-invariants-state-machine-registry.test.ts) 覆盖名称定位、不一致、重复终态、其他插件可启动及作用域读取。 |
| B47-F6 | [安装单浏览器测试](../../../tests/security-invariants-package-install-sheet.e2e.test.ts) 用真实验签失败与启动失败核对中英文和失败阶段。另核对 375、560、720 三档下中英及深浅色组合的 120 个安装单标本。 |
| B47-F7 | 动作快照新增两个本人恢复动作，公开 API 快照及库结构照现行合同。健康、边界、页面和首屏预算本机核对；视觉审计匹配拆分后的创作台脚本与语言。 |

离线 Studio Replay 的固定答卷判断保持基线，替身模型冒烟 4/4。真实模型的状态申报证据见[第 47 批 MiniMax-M3 冒烟](../../post-anticorruption-roadmap/reference/batches/47.md#batch-47-item-2)。本次工程复验使用隔离 Home，本人体验仍记在 [BL-b47-acceptance](https://github.com/molis-ai/molis-work/blob/379af80682b6511619b0ff4cdf2b5c8ec92c4b02/specs/backlog/BL-b47-acceptance.md)。
