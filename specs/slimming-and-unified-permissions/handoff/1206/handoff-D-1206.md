# D 线交接（2026-12-06，交给 K 线）

D 线收尾。下面三节：已推到公共分支的、还剩的、已经定下的口径。逐条核对记录见同目录 `d-blind-hotpath-audit-1206.md`。

## 一、D 线的分支（都只推到各自分支，**没有**并进 `batch/113-final`，由核心线来并）

| PR | 分支 | 内容 |
| --- | --- | --- |
| #2682 | `claude/d-113-desktop-hotpath` | B-01：`/health` 分块读；控制令牌按文件身份缓存（设备、inode、大小、mtime、ctime；宿主原地写令牌，评审后加了 ctime） |
| #2688 | `claude/d-113-split-visible-mount` | SLIM-06 / B-16 ③：分屏里看不见的格子设 `hidden`，不建 iframe；每格自成 `plugin-stage` 容器。评审修正：760px 媒体查询的监听，在窗格离开页面后的第一次变化时自己解除 |
| #2692 | `claude/d-113-host-hotpath` | B-08：助理回复 HTML 缓存（评审后改成按总字符数 4M 上限，最久没用的先淘汰）、一轮材料并发读、报价清扫并行。B-11：外部会话文件位置缓存。B-13（由拒变放）：本人能改正的拒绝（还没同意、还没选保留数据）不用掉预览；补了 `kept_data_incompatible` 之后预览仍在的用例 |
| #2694 | `claude/d-113-evaluation-opt-in` | BLIND-26：评测默认不装配；只在 `evaluation: true`（评测脚本）或 `MOLIS_WORK_ENABLE_EVALUATION=1` 时挂 |
| #2699 + 跟进 | `claude/d-113-desktop-rust-records`，`claude/d-113-desktop-command-wiring` | 安全记录改指 Rust 用例（`file.rs`「fn」），删正则查源码的 TS 用例（含 #2678 的那条）；门禁自检 S-20 本机栏断言只看自造的行（用户 12-06 在 D 会话里弹窗同意）。跟进：rollback、运行时开关、`files_*`、Shelf 格的「先查再做」各抽成可调的函数，配 Rust 用例 |
| #2700 | `claude/d-113-storage-hotpath` | B-03 ①：SQLite 边界按 `schema_version` 缓存主库 schema。B-03 ②：MCP 授权按文件身份缓存，撤权在下一次检查就生效（C-09）。B-06：调用日志只读文件尾、首次计行不解析。B-07：Git 摘要并发读、push URL 并发读、`core.autocrlf` 只读一次 |


## 二、还剩的事

- **B-02**（桌面冷启动异步化：骨架窗、去掉 `/bin/zsh -l` 与 120ms 轮询）：和 113-8 改同一批文件（`main.rs`、`web_service.rs`、`runtime_env.rs`），等 113-8 的 Rust 阶段做完再做。
- **B-03 ③**（缓存 Manifest 读取）：在 `apps/local-host/src/plugin-package-store.ts`，113-5 零签名（#2656 等）正在重写它，落地后再做。
- **B-04**（`host-complete-text.ts` 一次调用只开一次 `models.db`）：#2677、#2641 也改这个文件。口径：① 设置在调用中途变了就停，算正确行为；③ `decideProjectReview` 的第二次 `loadOffer` 是执行前复核，保留。
- **B-09**（外观独立 SSE 并入外壳唯一 SSE；助理列表 15 秒轮询、同步指示 2/15 秒轮询改走刷新链）：没动。
- **B-10**（插件按依赖层并发启动；`jumpToRecord` 去掉 MutationObserver 加模拟点击重试）：没动。
- **B-12**（OAuth 回调不再 302 回整个设置页、打开方 2 秒轮询；能力包上报结果缓存；权限探针改查单个动作）：没动。
- **B-14**（AJV 字段提示走词条键，三语都翻译；后端中文句子不裸露给 en/ja）：没动，口径见下。
- **BLIND 表里归 D 线的**：BLIND-26 已做（#2694）。BLIND-01..08 已随 #2659 合入；BLIND-10 已做。其余条目统筹已分给别的线（13→X，14→P，15→113-8，16/18/19→L5，21/22/23/25/27→U，28→C）。B-16 ① 的 im-ui `confirm` 归 BLIND-25（U 线）。
- **本机已知失败**：`tests/security-invariants-git-plugin-command-scope.test.ts` 有 4 例（S-53 ⑤、C-02 探针计数），在干净的 `origin/main` 上同样挂，不是 D 线的改动，还没人查。

## 三、已经定下的口径（统筹 12-06 转述，非用户原话处已注明）

- 条目原文明确写了要放开的，按原文做，在 PR 或提交说明里单列「由拒变放」并引用条目原文，不用再问（B-13 就是这样做的）。
- B-03：缓存按版本失效，要有拒绝用例；撤权写入后立刻失效（C-09）；C-10 边界不变。
- B-06：调用编号必须先落盘、再显示，所以追加保持同步；只有不影响这一点的部分能改异步。
- B-07：不开 `untrackedCache`，不往用户仓库的 index 写东西；只做并发和少起进程。
- B-14：长期形状是 AJV 字段提示走词条键、三语都翻译；后端中文句子不裸露给 en/ja 用户。按这个做，不用问。
- 分屏：原件不算进 4 个保活帧（Q6），不改。
- 测试与卫生：桌面 Rust 构建前看 `df -h`，每轮跑完删 `apps/desktop/src-tauri/target`；本机一次只跑一个测试文件；不放宽断言、不加等待；改门禁自检要在当前会话弹窗问用户（D 线在 S-20 这条上问过并获同意）。

## 推送记录（统筹 12-06 要求立刻停：只推自己的分支，不并公共分支）

| 分支 | 最新提交 | 对应 PR |
| --- | --- | --- |
| `claude/d-113-desktop-hotpath` | `86830c00ed` | #2682（ready） |
| `claude/d-113-split-visible-mount` | `22977e5eb7` | #2688（评审修正已推，**还没 ready**） |
| `claude/d-113-host-hotpath` | `45d8f933ab` | #2692（评审修正已推，**还没 ready**） |
| `claude/d-113-evaluation-opt-in` | `fe785e831a` | #2694（ready） |
| `claude/d-113-desktop-rust-records` | `a21e5d09ab` | #2699（ready；已并 main 并接手 #2678 的记录） |
| `claude/d-113-desktop-command-wiring` | `4b483daba5` | 没开 PR；建在 #2699 分支之上，包含 #2699 |
| `claude/d-113-storage-hotpath` | `7525aa7b45` | #2700（ready） |

并分支时：`claude/d-113-desktop-command-wiring` 已包含 `claude/d-113-desktop-rust-records`，并前者即可。本机有个没推的临时合并 `tmp-batch-d`（worktree `.claude/worktrees/d-113-batch-merge`，已并 #2682、#2694、#2700，没有冲突），不用管，可以删。

### 还没跑完或没跑的测试

- `claude/d-113-split-visible-mount` 的评审修正（监听自解除，`22977e5eb7`）：`tests/workbench-frame-container.e2e.test.ts` 3/3 过；`tests/split-divider.e2e.test.ts` 第一次 1 例失败（机器满载、日志没留下），同一提交重跑 1/1 过。疑似时序抖动，集成全量时留意。
- `claude/d-113-host-hotpath` 的评审修正：`tests/security-invariants-plugin-install.test.ts` 37/37 过（含新用例）；`tests/assistant-interaction-html.test.ts` 22/22、`tests/assistant-work-view.test.ts` 1/1 也过了。
- `claude/d-113-desktop-command-wiring`：`native-checks rust`（fmt、clippy、cargo test）过了；`pnpm health:check` 也过了（12-06 停线后跑完）。
- `claude/d-113-evaluation-opt-in`：`tests/automation-recommendations-assistant.e2e.test.ts` 本机没有专用测试浏览器，没跑，交 CI。
- 全量与安全评审：统筹最后一次做。
