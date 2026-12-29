# 差异页的文件选择与阅读位置

沿用 [Diff 已有约定](../../plugins/native/diff/README.md)、[VUX-33、VUX-36](../visual-ui-experience/spec.md) 与 [UXP-25](../product-experience-polish/spec.md)。范围限差异页、对应测试与本规格。比较只读，既不改项目输入组和绑定，也不改固定版本、原文、权限、共享组件或生产方。

## DFR-01 选中的文件属于眼前的来源

同一路径的两次编辑可能一次被拒，另一次已应用。在 `21c069a02d`，选中后一项后固定新的文件版本，刷新会跳到文件版本。再点同一来源会退到第一项。先切换来源，回执未到时再点仍可见的文件，读取还会带上在途的来源。

在 `plugins/native/diff/src/browser/page.ts` 用现有 `diff.state` 的来源和原始文件序号一起记录本人选择。刷新、重新显示、从目录或页头再次打开同一来源都保留选择。新的点击以当时看到的列表为准，先发的回执不能改写后一次选择。切换到别的来源仍从第一项开始。没有明确选择时仍显示最后固定的可用来源，原来源撤下或新一轮文件变少时仍走已有恢复规则。

验收用 `pnpm --filter @molis-ai/molis-work-plugin-diff run build` 和 `node scripts/run-tests.mjs --fail-on-all-skipped tests/diff-plugin.test.ts tests/diff-patch.test.ts tests/diff-git-english-sentences.test.ts`。用同路径两次改动的正文、执行结果和复制内容核对交错回执。真实目录和多来源页面交由 CI 运行 `tests/diff-comparison.e2e.test.ts`。
