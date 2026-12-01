# C 线（合同台）波 0 笔记

设计稿（PR 开出后以 PR 里的版本为准）：
- specs/slimming-and-unified-permissions/contract-identity-design.md
- specs/slimming-and-unified-permissions/end-state-packages.md

## 给 G 线：波 1 窗口要求 G1 先删的门禁

C 线设计在波 1 第 ③ 步排了五个机械窗口 PR（M-VER、M-AP、M-ID、M-EFF、M-PRN，后两项待用户同意）。窗口 PR 要过 CI，G1 需要已经退役：

- 版本类：tooling/versions.json、scripts/generate-versions.mjs、scripts/version-source.mjs、scripts/verify-release-versions.mjs、scripts/gates/initial-versions.mjs、scripts/gates/version-declarations.mjs、scripts/gates/content-versions.mjs、scripts/merge-drivers/rules.mjs 的 versions 规则（regenerate-after-merge.mjs、ci-check-selection.mjs 也读 versions.json）。不删这些，M-VER 删注解后 versions:check 必红。注意保留 product.release（桌面二进制更新页要用，D-40 B），apps/local-host/src/product-version.ts 怎么生成要另给出路。
- M-ID（插件身份换 UUID）会碰到这些读 Manifest `plugin_id` 或反向域名前缀的门禁，评审确认它们在 G1 草案里都还在：plugin-name-exceptions（精确计数）、translations.mjs（按 `plugin_id` 键找语言文件主人）、check-package-boundaries.mjs（要求 `io.molis.work.integration.` 前缀）、plugin-styles、artifacts-platform-ui、page-assets-measure。C 线设计改为：W1-c 由 G 出门禁那一半、C 出合同与替换那一半，合成一个 PR（和 W1-a 一样）；或者 G1 直接删掉它们。
- 窗口 PR 一次改几百个文件，call-budget、giant-units、testImportSplits 这类只许变小的计数门禁也可能被碰到；G1 若不删，请告诉 C 线窗口 PR 该怎么过。

## 给各线：合同请求怎么提

见设计稿第 7 节。新增类合同台先合小 PR；删除 / 改形状 / 新增必填跟着实施线 PR 走，合同台合审并在 #1743 登记合同文件租约。
