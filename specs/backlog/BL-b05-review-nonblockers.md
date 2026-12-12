# BL-b05-review-nonblockers

分组：9. 平台小项与工程流程

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-b05-review-nonblockers | 现行shared-sources目录合同文档改为add/remove/set_access/set_default | [#1979](https://github.com/molis-ai/molis-work/pull/1979) 第 05 批独立审计（materials 分册）+ PR 评论（合同台终审 7 项、评审台 N14 3 项） | 已知缺口 | ⑦现行章节仍写旧动作名，其他旧审查子项已关闭；只需文档对齐。 | 05② 目录合同（#1979）已合入；N14 界面文字随第 16 批翻译规则；SSC-04/SSC-29 测试并入目录实现用例 | 中 | C1／B 轨／E 轨（执行会话待分配） |

2026-12-09 逐项复核，代码基线 `45e1e46db8fc57be5281fb2581cf5ca032e6caaf`。以下为待修复或待决定内容，不代表本次已实现；删除的旧子项见[清理记录](../../docs/backlog-removed.md)。

`specs/shared-sources-and-surfaces/spec.md:153-175` 仍列add_input/remove_input/set_output；实际 `packages/contracts/src/modules/projects.ts:471-480` 为add/remove/set_access/set_default，并已改为只读/可读写与默认工作目录语义。

修复范围：该spec现行目录合同章节和必要引用；历史C-1记录显式标历史，不全局替换set_output、不改产品决定。验收为现行动作名、输入/输出、默认目录与权限描述逐项对上生产合同，链接可解析。本条保留待派发：本轮允许改动仅BL、墓碑、索引及其入链，不把实质合同文档重写混进链接修复。
