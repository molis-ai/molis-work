# 复跑双帮手重启及提问交错

> 此页复现换包前的行为版本。请从 Git 历史取回 `recheck-4161.zip`（SHA-256 见[复查页](../README.md#verification)）解压脚本。换包后的运行方式与结果见[第二次复跑](../README.md#verification)。

本目录的脚本仅用于隔离测试。使用 Work 专用检出，Node 24.15.0、pnpm 11.9.0。复查的 Work 行为版本为 `be77fb05e664df6655ef34c31f2485e8e3de1e46`，保持该版自带 SDK。根据仓库的 `pnpm worktree:new` 流程准备独立检出并在临时 Home 下完成离线安装和构建。

设置 `BUNDLE` 为本附件的绝对目录，`ORIGINAL` 为 [#4161 的 phase1.zip](https://github.com/molis-ai/molis-work/blob/1fb1b43d74314ce2ef44e16f2424677ee2eaea1b/docs/reviews/platform-execution-audit-2026-12-26/phase1.zip) 解压后含 `interleave.test.mjs` 的绝对目录。在该 Work 隔离检出根目录运行下面的命令。每次创建新的结果目录，保持原探针的默认顺序。

```sh
set -eu
test "$(git rev-parse HEAD)" = be77fb05e664df6655ef34c31f2485e8e3de1e46
test -f "$BUNDLE/inspect-reopen.test.mjs"
test -f "$ORIGINAL/interleave.test.mjs"
export U="$PWD" V="$PWD" W="$PWD"
export Z="$(mktemp -d)"
export MOLIS_WORK_HOME="$Z/home" MOLIS_WORK_SECRET_BACKEND=file
mkdir -p "$MOLIS_WORK_HOME" "$Z/trace" "$Z/observed" "$Z/observed-detail"
unset SEQUENCE
X="$Z/observed" TRACE_DIR="$Z/trace" node scripts/run-tests.mjs \
  --jobs 2 --retries 0 --exclude-live-model --fail-on-all-skipped \
  --import="$BUNDLE/hook.mjs" "$ORIGINAL/interleave.test.mjs" \
  "$ORIGINAL/letters.test.mjs" "$ORIGINAL/queue.test.mjs" \
  "$BUNDLE/reopen.test.mjs" "$ORIGINAL/baseline/dispatch-probe.mjs"
python3 "$BUNDLE/read-branches.py"
X="$Z/observed-detail" node scripts/run-tests.mjs \
  --jobs 1 --retries 0 --exclude-live-model --fail-on-all-skipped \
  "$BUNDLE/inspect-reopen.test.mjs"
printf '%s\n' "$Z"
```

- `observed-detail/restart-early.json` 记录直接入口。`before` 读取父轮完成、两个帮手处在模型屏障的时点。`reopened` 和 `reread` 是重启后的两次独立读取。`afterNext` 是补话完成时的首读，`settled` 和 `last` 在列表离开运行中后读取。不靠时间戳判断交付。
- `observed-detail/restart-flow-early.json` 记录从工作流审批进入的情况，未再发送个人消息。`flow` 是该工作流第一步的状态。
- `branches.tsv` 汇总 V8 为原四例返回的分支区间。`—` 表示没有单列区间。读取两处 `delivered_questions` 条件计数，并同时检查 `observed/final-*.json` 中父轮材料和重启后问题。脚本会保留短源码片段，不采集模型消息正文。
- 这里的复跑命令覆盖六个文件的任务、等待和回流样本。附带的其他定向结果见 `observations.json`，原始采集脚本在 #4161 的压缩包内。
