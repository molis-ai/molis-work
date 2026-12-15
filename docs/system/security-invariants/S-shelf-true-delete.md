# S-shelf-true-delete

| ID | 不变量（拒绝什么） | 代码位置 | 测试（CI 里跑） | 测试（只在本机跑） |
| --- | --- | --- | --- | --- |
| S-shelf-true-delete | Shelf 真删（C-08）：删除副本必须整目录删除 `files/<item_id>`（含原件与全部历史 `versions/*`）并同步清理所有引用该材料或结果的 `jobs/<job_id>`（含只读冻结 `input/`）；显式取消或取消态失败立即解冻并删除 `jobs/<job_id>`；本地模式与同步模式均运行有界回收器对照 `catalog.json` 清理孤儿 `files/` 与 `jobs/`，不跟随符号链接（C-03）、不触碰未知目录、不越过撤权边界（C-09） | `modules/shelf/src/copies.ts`、`modules/shelf/src/jobs.ts`、`modules/shelf/src/file-gc.ts`、`modules/shelf/src/service.ts`、`modules/shelf/src/copy-tree.ts` | `tests/security-invariants-shelf-sync.test.ts`「S-shelf-true-delete C-08」 | `tests/shelf-plugin.test.ts`「C-08 deleting an edited copy」「C-08 deleting a material removes associated frozen」「C-08 cancelling a running job removes」「C-08 local-mode bounded garbage collector」 |
