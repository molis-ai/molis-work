# A 线后续（12-04，统筹记，下一个碰这些文件的 PR 补）

- #2571 接线用例 ①：经 createPrologueNodeAdapter 的整条接线用例，守住 prologue-node.ts:185 不被改成手拼 `{ runtimeHost: 裸 host, storageGuard }`。
- #2571 接线用例 ②：经 run 的用例，守住 prologue-run.ts:521-522 传给 begin 的现时核对不被改成空函数。
- #2573：coverage-plan.ts:41 `fact: "action.call",entries` 逗号后补空格。
- #2573：`common.error.images-over-runtime-total` 文案里「shared room」一类说法改白话。
- 合入顺序：#2571 与 #2573 有 7 个共同文件，谁先绿谁先入队；后一个等前一个合入后 merge main 推一次（统筹按 merge-only + 定向入队）。
