# S-source-repository

| ID | 不变量（拒绝什么） | 代码位置 | 测试（CI 里跑） | 测试（只在本机跑） |
| --- | --- | --- | --- | --- |
| S-source-repository | 本人授权的仓库来源每次拉取只能取得一个快照。拒绝替换仓库、非法路径段、可选程序、分支和额外参数。Host 用本人的 Git 配置和凭据，在独占的临时裸仓库里从服务确认的 HTTPS 源站拉取本人输入的 `owner/name` 的 main 分支。关闭钩子、跳转和子模块递归。按本次提交列出普通文件，拒绝越界、链接、非 blob、超过 16 MiB 的文件和超限命令输出。只交付提交号与文件文本，取消或撤权即停，清理目录。研究来源另由 worker 拒绝未发布、路径不符、哈希不符的包。 | `apps/local-host/src/source-git-snapshot.ts`、`apps/local-host/src/configured-sources.ts`、`apps/local-host/src/plugin-vcs-service.ts`、`plugins/official-integrations/catalog/src/services/github/research-source.ts`、`plugins/official-integrations/catalog/src/services/github/research-library.ts` | `tests/search-effect-authority.test.ts`「a snapshot rejects escapes, links and large files」；`tests/security-invariants-plugin-source-pull.test.ts`「S-97 RAC-1019: the repository source refuses」「C-06 S-97 the GitHub integration imports no child_process」 | `tests/feed-research-authority.test.ts`「research repository」 |
