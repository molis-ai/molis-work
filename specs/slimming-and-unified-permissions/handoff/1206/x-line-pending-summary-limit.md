# X 线待办：删 Manifest summary 120 字上限（统筹 12-05 派）

时机：#2627 合入之后，且 #2628、#2613、#2604、#2517 都合完再动（5 个 PR 都碰 `packages/plugin-sdk/src/manifest.ts`）。不急。

内容：
- `packages/plugin-sdk/src/manifest.ts:169` 的 `SUMMARY_LIMIT = 120`（超长拒装）连根删：常量、错误码、三语死词条、只锁此上限的测试。
- 保留 summary 非空校验。
- 依据：AGENTS「严禁强加文案字数上限、视觉溢出归 CSS」；U1 已让工作台目录不截断名字与摘要，SDK 是最后一处。
- PR 正文单列「由拒变放」，依据写决定 70。
- 按惯例：从最新 origin/main 开新分支，定向测试、health、boundary、secrets，推送前报统筹新头。

## Also for the X de-signing cut (coordinator, 12-05)
- #2643 (S lane) adds a guard: on no-keep-data uninstall, partition libraries of a UUID are not deleted while another publisher's install of the same UUID still exists (installed or kept data). It uses `publisher_signature`. When de-signing lands (one install per UUID, same-UUID different content → ask to replace), delete this guard, its `publisher_signature` check and its test in the same PR.
