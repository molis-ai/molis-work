# BL-988 · R-01 的历史对照

2026-12-26 复核了[原始清单第 3 节](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/RISKS-AND-DEFERRED.md#L208)的 28 行。主线提交均已核对为本次工作树的祖先。表中列的是和本机验收有关的文件，保留当时失败、排除和后续修复的区别。第二轮只查了历史记录。第六轮重新构建并实测 #1051 和 #1080，逐版本结果见文末。

- 28 行里有 25 项直接合入主线，#1107 先合到 #1098，二者随 [#1225](https://github.com/molis-ai/molis-work/pull/1225) 采用。#1112 随 [#1236](https://github.com/molis-ai/molis-work/pull/1236) 采用。原先尚无 PR 的 SC-3 后来是 [#1113](https://github.com/molis-ai/molis-work/pull/1113)，已计入直接合入的项。
- 按 PR 和文件计 88 组。69 组有可对照的历史提交，其中 67 组和采用时的文件完全相同。两处变化分别是 #1074 的插件清单增加 artifacts，#1107 的测试装配从 codingRouteHooks 换为 filesOutputsRefresh。19 组缺单独实测提交。文件未变只证明文件内容一致，不能推出相应候选已运行或结果通过。
- 原清单的 [Linux 第 10 批](https://github.com/molis-ai/molis-work/actions/runs/39972250383) 和 [W6-05 最终集成](https://github.com/molis-ai/molis-work/actions/runs/41710265080) 各有 17 个成功的作业。仍保留 BL-988，主要缺口为 #1076 两批手选文件的逐项交集、#1080 未点名的其他测试以及部分路由、网关用例的历史本机记录。已通过的组合与排除的候选分开记。

## Shelf 的三个文件

依据[第 02 批 R-08](../../../specs/post-anticorruption-roadmap/reference/batch-02-legacy-sources.md)，同时核对原始排除记录和 Git 树。#1051 早期候选 3e7d4e6b3 没有进入当批。3cea145b10 有独立重测，后来还合并了 c815a6bd0a，PR 末次提交为 7dea592f55。三份测试文件在 3cea145b10、7dea592f55 和 cdb47255dd 相同，不能把 3cea145b10 写成末次提交。

| 文件 | 主线基线 1ded3c218d | 复测版本 3cea145b10 |
| --- | --- | --- |
| shelf-ai-host | 7/8，模型请求失败或超时 | 8/8 |
| shelf-jelly-cognia-images-error-model | 12/12 | 12/12 |
| shelf-material-extraction | 10/10 | 10/10 |

## 逐项去向

文件名省略 tests/ 和 .test.ts 后缀，保留浏览器标记。对照列写当时验证过的提交或修复提交，不代表这一行的每份文件都执行过。点行号可回到原清单。点“记录”可看对应时间的补充说明，末次信息还需结合 PR 正文。

| 原行 | PR | 对照提交 | PR 末次 | 主线采用或补修 | 文件与结论 |
| --- | --- | --- | --- | --- | --- |
| [214](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/RISKS-AND-DEFERRED.md#L214) | [#1063](https://github.com/molis-ai/molis-work/pull/1063) | 093f70581a | 093f70581a | 24156e6b81 | workspace-read-one-id。组合含此提交，Goals 打开补齐、拒绝错误库及关联用例通过。 [记录](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/VERIFY-2026-10-23.md#L148) |
| [215](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/RISKS-AND-DEFERRED.md#L215) | [#1066](https://github.com/molis-ai/molis-work/pull/1066) | cf884362ec | cf884362ec | e2dec09a64 | git-operations、git-worktrees、security-invariants-workspace-git。组合含此提交，Git 工作区与工作树用例通过。 [记录](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/VERIFY-2026-10-23.md#L149) |
| [216](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/RISKS-AND-DEFERRED.md#L216) | [#1068](https://github.com/molis-ai/molis-work/pull/1068) | 571b4e8076 | 656b3d619d | 01fe85340b | workspace-read-one-id。组合含旧提交，事件和权限通过，workspace-read-one-id 4/4。末次提交不同。 [记录](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/VERIFY-2026-10-23.md#L150) |
| [217](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/RISKS-AND-DEFERRED.md#L217) | [#1067](https://github.com/molis-ai/molis-work/pull/1067) | bd5f2fb78e | dfd917c3a9 | 62f76db721 | coding-report-persistence、coding-rich-html。初版 coding-rich-html 失败，#1089 补修后该文件和 coding-report-persistence 各 2/2。原合入 f9321d2578。 [记录](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/VERIFY-2026-10-23.md#L171) |
| [218](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/RISKS-AND-DEFERRED.md#L218) | [#1071](https://github.com/molis-ai/molis-work/pull/1071) | bcc9f76fe2 | 26c0757a8e | 2fa107baef | coding-change-html、coding-changeset-http、coding-subagents-http。原 21faaf1ef 被排除。只记后续 #1091 在新基线上三份文件的 2/2、1/1、1/1。 [记录](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/VERIFY-2026-10-23.md#L172) |
| [219](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/RISKS-AND-DEFERRED.md#L219) | [#1051](https://github.com/molis-ai/molis-work/pull/1051) | 3cea145b10 | 7dea592f55 | cdb47255dd | shelf-ai-host、shelf-jelly-cognia-images-error-model、shelf-material-extraction。原 3e7d4e6b3 被排除。独立复测在 3cea145b10，三份测试与主线一致。末次又并入 c815a6bd0a，生产树有变化。 [记录](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/VERIFY-2026-10-23.md#L153) |
| [220](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/RISKS-AND-DEFERRED.md#L220) | [#1074](https://github.com/molis-ai/molis-work/pull/1074) | 0d32cff507 | 6b68e9dc41 | ef553a7b3f | dual-instance-services、plugin-project-database、plugin-stopped-services。停止、撤权和双实例通过。plugin-project-database 在基线也失败，主线后来补入 artifacts 清单。 [记录](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/VERIFY-2026-10-23.md#L154) |
| [221](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/RISKS-AND-DEFERRED.md#L221) | [#1096](https://github.com/molis-ai/molis-work/pull/1096) | 0bd3e6d50f | 5cf8033ce7 | 01a875af0e | dual-instance-services、health-gates-api-snapshot、issue-home-runtime、plugin-action-route、plugin-route-calls、plugin-route-stream-lifecycle、plugin-stopped-services。#1104 修复后 health-gates-api-snapshot 38/38。另列六项路由/停用场景，未找到同一头逐个运行的明细。 [记录](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/VERIFY-2026-10-23.md#L406) |
| [222](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/RISKS-AND-DEFERRED.md#L222) | [#1097](https://github.com/molis-ai/molis-work/pull/1097) | 0b6bf39baf | 0b6bf39baf | dd9ac5b6fe | connector-local-setup.e2e、security-invariants-cli-install、security-invariants-connector-intent、security-invariants-connector-scope。三份文件 17/17，connector-local-setup.e2e 2/2。失败诊断不代表偶发原因已消失。 [记录](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/VERIFY-2026-10-23.md#L275) |
| [223](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/RISKS-AND-DEFERRED.md#L223) | [#1103](https://github.com/molis-ai/molis-work/pull/1103) | 1bf0fdc9e1 | 1bf0fdc9e1 | 50c8ae30ad | project-settings-navigation.e2e。project-settings-navigation.e2e 在此头 4/4，另保留 Linux 条件。 [记录](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/VERIFY-2026-10-23.md#L375) |
| [224](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/RISKS-AND-DEFERRED.md#L224) | [#1099](https://github.com/molis-ai/molis-work/pull/1099) | — | 1420bd8ba1 | 5248af758c | project-settings-navigation.e2e、write-checkers-settings.e2e。原单要求 Linux 对照。batch-1023-10 通过，旧本机二分结果不能证明这个提交。 [记录](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/VERIFY-2026-10-23.md#L450) |
| [225](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/RISKS-AND-DEFERRED.md#L225) | [#1100](https://github.com/molis-ai/molis-work/pull/1100) | — | 6150cd77eb | 07a3093172 | project-settings-navigation.e2e、write-checkers-settings.e2e。同批 Esc 组合通过，作者明确未在本机单跑这份候选。 [记录](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/VERIFY-2026-10-23.md#L468) |
| [226](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/RISKS-AND-DEFERRED.md#L226) | [#1075](https://github.com/molis-ai/molis-work/pull/1075) | 9098504dd0 | 7a9d9e9cd9 | c815a6bd0a | goals-mcp-actions、session-workspace.e2e。旧头两项断言失败。#1088 修复后的 goals-mcp-actions 1/1 和 session-workspace.e2e 2/2 通过。 [记录](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/VERIFY-2026-10-23.md#L161) |
| [227](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/RISKS-AND-DEFERRED.md#L227) | [#1076](https://github.com/molis-ai/molis-work/pull/1076) | f19d4d28b2 | 98b415579a | 38111ce61c | action-cross-entry、coding-material-consumption、coding-product-http、images-concurrency、images-mcp、security-invariants-plugin-pages、shelf-ai-host、shelf-jelly-cognia-images-error-model、shelf-material-extraction、shelf-owner-files、shelf-project-results-http。原 84 文件只跑完 68，11 份失败。后在 f19d4d28b 的 38 文件中 388/389，修正一处旧预期后相关 17 项通过。两批清单不足以逐项等同。 [记录](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/VERIFY-2026-10-23.md#L529) |
| [228](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/RISKS-AND-DEFERRED.md#L228) | [#1080](https://github.com/molis-ai/molis-work/pull/1080) | — | 8b81c9b7bd | 15a46ad56f | action-contract-snapshot、characters-actions、characters-maintenance-v2、characters-native-execution、characters-schema、home-store-baselines、security-invariants-plugin-terminals.e2e。首批冻结以后才加入。七个点名文件与主线去向已列，未找到该候选本机 149 文件的逐项回执。 [记录](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/VERIFY-2026-10-23.md#L92) |
| [229](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/RISKS-AND-DEFERRED.md#L229) | [#1079](https://github.com/molis-ai/molis-work/pull/1079) | 17b6f8f924 | 9acec8db29 | 6d0f46b39b | security-invariants-plugin-interaction。#1094 补修后的 S-56 用例 4/4。未把它算作 300 文件全部通过。 [记录](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/VERIFY-2026-10-23.md#L214) |
| [230](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/RISKS-AND-DEFERRED.md#L230) | [#1081](https://github.com/molis-ai/molis-work/pull/1081) | 851eaab5dc | bfd386479a | e0fe390272 | action-availability-kind、action-gateway、agent-built-plugins-network、platform-action-errors、security-invariants-plugin-connections。两份连接用例各 7/7。其余三份网关用例及完整选择集没有同提交的本机结果。 [记录](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/VERIFY-2026-10-23.md#L202) |
| [231](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/RISKS-AND-DEFERRED.md#L231) | [#1077](https://github.com/molis-ai/molis-work/pull/1077) | — | 3df2a8aa37 | 9ad4b12db5 | 文档变更，原单只要求 PR 检查。 |
| [232](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/RISKS-AND-DEFERRED.md#L232) | [#1082](https://github.com/molis-ai/molis-work/pull/1082) | 1ded3c218d | 83ae7ebead | 1ded3c218d | fill-message、host-pages-error-model、personal-plugins-review-fixes、plugin-project-database。合入 1ded3c218d 后在主线上复验，四份原失败分别为 17/17、16/16、11/11、2/2。 [记录](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/VERIFY-2026-10-23.md#L182) |
| [233](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/RISKS-AND-DEFERRED.md#L233) | [#1083](https://github.com/molis-ai/molis-work/pull/1083) | ea7fca73c2 | ea7fca73c2 | b30325bd52 | builtin-plugin-assembly-gate、project-catalog-preservation。project-catalog-preservation 由补修前 5/6 变为 6/6。没有将组合验证记作单候选全量。 [记录](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/VERIFY-2026-10-23.md#L827) |
| [234](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/RISKS-AND-DEFERRED.md#L234) | [#1084](https://github.com/molis-ai/molis-work/pull/1084) | 7509c85020 | 0e5fc899ac | 3f715261f7 | coding-interaction-html、coding-next-steps、security-invariants-plugin-interaction。#1106 修复后 HTML 2/2、next-steps 6/6、交互用例 4/4。完整 522 文件另计。 [记录](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/VERIFY-2026-10-23.md#L430) |
| [235](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/RISKS-AND-DEFERRED.md#L235) | [#1085](https://github.com/molis-ai/molis-work/pull/1085) | — | d21a082c57 | 288eb424cc | affected-tests、one-toast、shell-page-gate、workbench-registration-boundaries、workbench-ui-platform。5115b27a2 仅排除当时报错归因。没有以它证明本 PR 末次提交的五份文件都在本机跑过。 [记录](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/VERIFY-2026-10-23.md#L317) |
| [236](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/RISKS-AND-DEFERRED.md#L236) | [#1087](https://github.com/molis-ai/molis-work/pull/1087) | — | 386e5153f4 | 327c7c201c | cognia-workbench、declared-stages、lingguang-plugin。冲突后重新合主线。保留组合结果，未找到该头本机三文件的独立结论。 [记录](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/VERIFY-2026-10-23.md#L317) |
| [237](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/RISKS-AND-DEFERRED.md#L237) | [#1098](https://github.com/molis-ai/molis-work/pull/1098) | 91e096524c | d09c73e546 | 2dd5359127 | declared-stages、view-placement-declarations。首轮 98/99，修后单文件 26/26。校验在早期树，最后由 #1225 组合采用。 [记录](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/VERIFY-2026-10-23.md#L619) |
| [238](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/RISKS-AND-DEFERRED.md#L238) | [#1107](https://github.com/molis-ai/molis-work/pull/1107) | f25e08cc1b | f25e08cc1b | 2dd5359127 | runtime-plugin-http-discovery、workbench-deferred-clients.e2e。末次交付记录为 12 文件 385 项。先合到 #1098 再由 #1225 采用，runtime-plugin-http-discovery 的调用参数已变。 [记录](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/VERIFY-2026-10-23.md#L643) |
| [239](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/RISKS-AND-DEFERRED.md#L239) | [#1112](https://github.com/molis-ai/molis-work/pull/1112) | 08b91a4844 | 08b91a4844 | bde02c59eb | workbench-browser-targets.e2e、workbench-tab-workspace.e2e。PR 记录单元 89/89，两个浏览器文件 4/4，额外的组件板改用多项目环境后通过。随 #1236 采用。 |
| [240](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/RISKS-AND-DEFERRED.md#L240) | [#1113](https://github.com/molis-ai/molis-work/pull/1113) | b3b2c71aef | bb3ee063ef | 587a5ea587 | health-gates-browser-fetch、session-workspace.e2e、work-session-actions、workspace-directory-picker。原 SC-3 后开 #1113。b3b2c71ae 四文件 65/65，含文件名为 e2e 的真实 HTTP 测试，未启动浏览器。 |
| [241](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/RISKS-AND-DEFERRED.md#L241) | [#1093](https://github.com/molis-ai/molis-work/pull/1093) | cb5b9dd91d | d343b5cf58 | 8b8ee3131d | goal-event-http、goal-events-state、security-invariants-local-entry。补修前 13/14。#1105 补测试请求后原文件 14/14，配套文件 15/15。未回填目标项目全量。 [记录](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/VERIFY-2026-10-23.md#L418) |

## 第六轮补查 #1076

[原 PR 正文](https://github.com/molis-ai/molis-work/pull/1076)列出了 84 份文件里的 11 份失败、16 份未完成。下表逐份核对这 27 份。最初是 `a6be8a449` 加当时的 S2，第一列只取 Git 中的 `a6be8a449`，不能还原未提交的组合。表中为各版本的 Git 文件对象前十位。15 份从这个起点到采用时内容相同。最后候选的 27 份与采用版本逐一相同。

[后续补测](https://github.com/molis-ai/molis-work/pull/1076#issuecomment-6370968104)在更早的基线上跑过 38 份，389 个用例里有一处提示语预期待改，改后重跑错误模型 12 项与 Runtime 路由 5 项通过。记录没有列出全部 38 份，无法将这次结果摊到每份文件，也不把文件相同当作本机运行证明。另查 [#1051 当时被明确排除](https://github.com/molis-ai/molis-work/pull/1051#issuecomment-6362356068)，不能用同批其他项目的通过结果补齐三份独立对照。

2026-12-27 在独立工作树分别检出[最终候选](https://github.com/molis-ai/molis-work/commit/98b415579a)和[合入版](https://github.com/molis-ai/molis-work/commit/38111ce61c)，每版重建后逐个执行有文件名的 27 份测试。每版 168 项均通过，包含安装移除和本机材料提取。只核对有名称的部分，未推定其余文件的结果。

| 测试文件（省去 `tests/` 与 `.test.ts`） | 当时结果 | a6be8a449 | f19d4d28b2 | 98b415579a | 38111ce61c | 候选复测 | 合入复测 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| shelf-project-results-http | 失败，首轮修后未重跑 | `299a17a92a` | `293fae36a4` | `293fae36a4` | `293fae36a4` | 1/1 | 1/1 |
| action-cross-entry | 失败，首轮修后未重跑 | `7e3c619b18` | `6f6a2cf173` | `6f6a2cf173` | `6f6a2cf173` | 8/8 | 8/8 |
| shelf-owner-files | 失败，首轮修后未重跑 | `db647efdf1` | `b23cee6eb0` | `b23cee6eb0` | `b23cee6eb0` | 11/11 | 11/11 |
| shelf-jelly-cognia-images-error-model | 失败，首轮修后未重跑 | `b261fe87fa` | `34edd53a27` | `34edd53a27` | `34edd53a27` | 12/12 | 12/12 |
| shelf-ai-host | 失败，首轮原因未定 | `d00484cf28` | `5867d6aea6` | `5867d6aea6` | `5867d6aea6` | 8/8 | 8/8 |
| images-concurrency | 失败，首轮原因未定 | `3c75709c1c` | `3c75709c1c` | `3c75709c1c` | `3c75709c1c` | 1/1 | 1/1 |
| images-mcp | 失败，首轮原因未定 | `1307761220` | `1307761220` | `1307761220` | `1307761220` | 1/1 | 1/1 |
| coding-product-http | 失败，首轮原因未定 | `630dc72376` | `a847b84b7c` | `a847b84b7c` | `a847b84b7c` | 1/1 | 1/1 |
| coding-material-consumption | 失败，首轮原因未定 | `0c653c3df9` | `973ee5209f` | `973ee5209f` | `973ee5209f` | 1/1 | 1/1 |
| security-invariants-plugin-pages | 失败，首轮原因未定 | `ef6ec85eef` | `04a35efd86` | `04a35efd86` | `04a35efd86` | 18/18 | 18/18 |
| shelf-material-extraction | 本机 Swift 编译失败 | `1f16936c91` | `035c966760` | `035c966760` | `035c966760` | 10/10 | 10/10 |
| builtin-manifests-contract | 未跑完 | `0e18f6ebeb` | `0e18f6ebeb` | `0e18f6ebeb` | `0e18f6ebeb` | 2/2 | 2/2 |
| computer-use-gaps | 未跑完 | `2c413900e4` | `0110203852` | `0110203852` | `0110203852` | 11/11 | 11/11 |
| desktop-shell-bootstrap | 未跑完 | `57e4ba1d6d` | `57e4ba1d6d` | `57e4ba1d6d` | `57e4ba1d6d` | 3/3 | 3/3 |
| home-plugin-locale | 未跑完 | `ff2be34076` | `ff2be34076` | `ff2be34076` | `ff2be34076` | 2/2 | 2/2 |
| home-plugin-project-cleanup | 未跑完 | `2e3a2e8005` | `2e3a2e8005` | `2e3a2e8005` | `2e3a2e8005` | 5/5 | 5/5 |
| home-store-baselines | 未跑完 | `38ea1701bc` | `50815a4658` | `50815a4658` | `50815a4658` | 23/23 | 23/23 |
| images-providers | 未跑完 | `266fe700e5` | `266fe700e5` | `266fe700e5` | `266fe700e5` | 6/6 | 6/6 |
| plugin-action-route | 未跑完 | `18814bd38e` | `e9858d7bf1` | `e9858d7bf1` | `e9858d7bf1` | 5/5 | 5/5 |
| plugin-client-served | 未跑完 | `70060f98a6` | `70060f98a6` | `70060f98a6` | `70060f98a6` | 3/3 | 3/3 |
| plugin-declarative-mounting | 未跑完 | `0c0112fc1d` | `0c0112fc1d` | `0c0112fc1d` | `0c0112fc1d` | 11/11 | 11/11 |
| served-script-text | 未跑完 | `bcdc4b9ba1` | `bcdc4b9ba1` | `bcdc4b9ba1` | `bcdc4b9ba1` | 3/3 | 3/3 |
| uninstall | 未跑完 | `e94e8394a9` | `e94e8394a9` | `e94e8394a9` | `e94e8394a9` | 4/4 | 4/4 |
| dual-instance-contribution | 未跑完 | `79ba57eb41` | `79ba57eb41` | `79ba57eb41` | `79ba57eb41` | 5/5 | 5/5 |
| shelf-cli-probe | 未跑完 | `44e6f50e0c` | `44e6f50e0c` | `44e6f50e0c` | `44e6f50e0c` | 1/1 | 1/1 |
| shelf-coding-results | 未跑完 | `9547bd1c12` | `9547bd1c12` | `9547bd1c12` | `9547bd1c12` | 6/6 | 6/6 |
| shelf-terminal-recovery | 未跑完 | `b1d1bf00a4` | `b1d1bf00a4` | `b1d1bf00a4` | `b1d1bf00a4` | 6/6 | 6/6 |

## 第六轮补查 #1051

在独立工作树和临时数据目录中，分别检出合并进候选的主线版本 `c815a6bd0a`、[最终候选](https://github.com/molis-ai/molis-work/commit/7dea592f55)和[合入版本](https://github.com/molis-ai/molis-work/commit/cdb47255dd)。每版重新构建后执行以下三份测试。表内为 Git 文件对象的前十位和通过数。

| 测试文件 | 主线 c815a6bd0a | 候选 7dea592f55 | 合入 cdb47255dd |
| --- | --- | --- | --- |
| shelf-ai-host | `d00484cf28` 8/8 | `6eeb72a561` 8/8 | `6eeb72a561` 8/8 |
| shelf-jelly-cognia-images-error-model | `b261fe87fa` 12/12 | `b261fe87fa` 12/12 | `b261fe87fa` 12/12 |
| shelf-material-extraction | `1f16936c91` 10/10 | `035c966760` 10/10 | `035c966760` 10/10 |

```sh
pnpm build
node scripts/run-tests.mjs --jobs 2 tests/shelf-ai-host.test.ts tests/shelf-jelly-cognia-images-error-model.test.ts tests/shelf-material-extraction.test.ts
```

三次本机复测各通过 30 项，其中两份文件在主线和候选之间有变化。候选与合入版的三份测试内容相同。复测覆盖这三处历史疑点，不能据此补签当年的整批测试。#1076 与 #1080 等仍缺的文件范围继续由 BL-988 跟踪。

## 第六轮补查 #1080

[当时的任务记录](https://github.com/molis-ai/molis-work/blob/22fe801a021ffac1b16d4000aef9b3584f9cf882/coordination/2026-10-14/RISKS-AND-DEFERRED.md#L228)点名七份本机未跑的文件，并提到自动选中的 149 份。在下列七个 Git 快照中，用各自的 `node scripts/affected-tests.mjs --base <基线> --json` 重新生成清单。取测试文件路径逐个比较，结果如下。

| 版本 | 基线 | 选中文件数 | 新增文件（省去 tests/ 与 .test.ts） |
| --- | --- | ---: | --- |
| `0d73f5f8dc` | `a259350acd` | 149 | 首次实现，含 24 份浏览器测试 |
| `fd17bc3929` | `a259350acd` | 149 | 无 |
| `ed732fd12c` | `a259350acd` | 151 | health-gates-lint、page-assets-budget |
| `d6ace318b5` | `a259350acd` | 152 | vendor-provenance |
| `01135528a9` | `c815a6bd0a` | 153 | coding-rich-html |
| `8b81c9b7bd` | `d281cd2076` | 153 | 无 |
| `15a46ad56f` | `e0fe390272` | 153 | 无 |

所有版本都选中原单中的六份。原单还点名了 `action-contract-snapshot`，它在这七次自动选择之外，另行补跑。最终候选和合入版选中的 153 个文件名相同，逐个比较 Git 对象后发现 `affected-tests`、`builtin-plugin-assembly-gate`、`shelf-project-results-http`、`workbench-ui-platform` 四份内容有变。下表七份内容一致。

在 `8b81c9b7bd` 与 `15a46ad56f` 分别执行 `pnpm build`，使用临时 Home 和专用浏览器运行 `node scripts/run-tests.mjs --jobs 2 --browser-jobs 1` 加以下七条路径。每版 66 个用例全部通过。没有对另外 147 份自动选中的测试补签。

| 文件 | 两版的 Git 对象 | 最终候选 | 合入版 |
| --- | --- | --- | --- |
| characters-native-execution | `5856efce43` | 9/9 | 9/9 |
| characters-maintenance-v2 | `4ce8f17a8b` | 2/2 | 2/2 |
| characters-schema | `7979f7d733` | 4/4 | 4/4 |
| home-store-baselines | `50815a4658` | 23/23 | 23/23 |
| characters-actions | `36b88e076d` | 1/1 | 1/1 |
| action-contract-snapshot | `bb9cba7f9a` | 25/25 | 25/25 |
| security-invariants-plugin-terminals.e2e | `3c49526b6e` | 2/2 | 2/2 |
