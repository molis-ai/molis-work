# 未完成事项

[统一待办入口与规则](../BACKLOG.md)。本目录每个 `BL-*.md` 是一项未完成事项的唯一正文，完成后删除文件。新增使用语义 ID，保留八列信息与负责人；类型只用六种：待你验收、待你决定、未实现、部分实现、明确后续做、已知缺口。

在仓库根目录运行 `node scripts/backlog-index.mjs` 查看待办总数。筛选后，列表和分组、类型、优先级统计都只包含匹配项。

| 想查看的内容 | 命令 |
| --- | --- |
| 所有待办的摘要和逐条列表 | `node scripts/backlog-index.mjs --list` |
| 优先级为高的已知缺口 | `node scripts/backlog-index.mjs --type 已知缺口 --priority 高` |
| 按分组前缀或负责人姓名片段查找 | `node scripts/backlog-index.mjs --group '5. 插件'` 或 `node scripts/backlog-index.mjs --owner Codex` |
| 包含来源、依赖和文件名的完整记录 | `node scripts/backlog-index.mjs --json` |

已删除、已并入或只在分支的编号见[移除记录](../../docs/backlog-removed.md)。
