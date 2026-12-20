# 记忆评测旧脚手架（已归档）

按 2026-12-19 决定 107（`3C #8` / `S2-P1-06`），退役并归档 `B0`/`B1`/`B2` 历史记忆评测脚手架及其配套夹具与测试，后续持续评测统一收口至 `horizontal/evaluation`。

本目录仅作历史实验依据保留，不参与 `pnpm build`、类型检查、Lint 或 CI 分片：

- `scripts/memory-evaluation.mts` 与 `scripts/memory-evaluation/`
- `tests/memory-evaluation*.test.ts`（6 份测试；已同步从 `tests/ci-shard-weights.json` 移除）
- `tests/fixtures/memory-evaluation-{corpus,sequences}.ts` 与 `tests/fixtures/memory-attempt-interruption.mts`
