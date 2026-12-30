# 平台执行逻辑分叉复查与收敛顺序

[新版 PR 顺序](pr-sequence.tsv) · [第一次增量复查](snapshot/README.md) · [换包后复跑](rerun.json) · [原始总表](../report.md)（`recheck-4161.zip` 与大明细 `.tsv` 已移出工作树，仅保留文字摘要与小表）

## 一、结论与范围

**保留 21 个原候选，优先核对全停后的旧等待。** X05 的旧参数差异已无法用同一组输入重现。X01 与 X03 先核对已有 PR 的实际覆盖。X06 的预览倒退仍能复现，最终回执一致。原报告的 111 个主体组合与 888 条阶段记录按原 SHA 保存。本页和[新版顺序表](pr-sequence.tsv)给出后续建议，未启动实施。

本次为专项复查，核对跨仓等待、模型重试、用量和相邻交接，范围限于归档、相关差异和定向用例。工作树独立且取证时无未提交改动。没有重新逐文件通读两仓或重跑全部主体组合。

|时点|固定版本|证据适用范围|
|---|---|---|
|原始归档|[报告提交 1fb1b43d74](https://github.com/molis-ai/molis-work/commit/1fb1b43d74314ce2ef44e16f2424677ee2eaea1b) · [完整取证版本](../versions.tsv)|保留原报告、原决策、原顺序和压缩包，原 18 个归档文件内容不变|
|第一次增量复查|Work 行为 `be77fb05e664df6655ef34c31f2485e8e3de1e46`，静态至 `8674d9705e48fcce56e09e3038f34dd933db9e4a`|工作区实装 SDK 来自 `654115d8280d1aefe64ec27f1a79730feb25c058`，另跑当时最新上游|
|换包后复跑|Work `9cf9ba958bb1eae208dc9bff301520e92dce2592`，Prologue `a89454233c371a1b5cb8aa7a1e83cabc883c6cdc`|两个仓库固定的 origin/main。验证在对应 Work 主干自带包上完成，报告分支未改 vendor|

## 二、覆盖与证据账本

|范围|覆盖|如何复核|
|---|---|---|
|第一次复查的定位|21 个候选及已撤下的 X07。683 条引用、163 个文件，其中 45 个有改动。676 条原文对齐，7 条重新定位|源码行和符号（`snapshot/locations.tsv`，原始明细表已移出工作树）保留当时版本。文本对齐只支持定位，不能证明行为相同|
|第一次复查的变动|Work 39 个提交、Prologue 7 个提交。开放 PR 快照含 Work 30 个和上游 1 个|[提交](snapshot/commits.tsv) · [PR](snapshot/open-prs.tsv) · [原分支计数](snapshot/branches.tsv) · [运行记录](snapshot/observations.json)|
|第二次复跑前的变动|Work 又合入 15 个提交，上游固定版本不变|[后续提交清单](follow-up-commits.tsv)按同路径标注受影响的原事项，按调用链复核以下关键差异|
|换包后定向运行|6 个测试文件、13 例，另有 3 个脚本。使用真实 Host、真实任务板、本机固定应答和独立临时 Home|[运行与交错记录](rerun.json) · [V8 分支计数](rerun-branches.tsv)。用例跑完和观察到产品异常可以同时成立|

第一份增量包保留 12 个原始条目，含 3 个 JS 文件、1 个 Python 文件、2 份说明、4 张表、运行记录和校验清单。网页副本标明快照时点，表格空尾格用破折号表示。原始字节和校验以下载包为准。

## 三、哪些判断需要调整

### 已复现的现象

**P1 复核优先级 · 两个帮手全停后，旧等待仍在。** 对应[现有待办 ⑫](https://github.com/molis-ai/molis-work/blob/9cf9ba958bb1eae208dc9bff301520e92dce2592/specs/backlog/BL-long-work-small-gaps.md#L7)。直接 Coding 和工作流审批后交给 Coding 各跑两次，第二次读取协作等待。原报告在两轮都完成后重启，这次把重启提前到父轮已完成、两个子任务均在等待本机应答时。

|读取时点|两个子任务|第一轮的协作等待|Coding 列表|工作流步骤|
|---|---|---|---|---|
|正常关闭 Host 前|均 running|waiting，两项 pending|queued|running|
|同一临时 Home 重开并复读|均 cancelled|已标记 background_stopped，仍 waiting，两项 pending|queued|held|
|本人再发一轮，轮已完成，列表退出 running 后复读|均 cancelled|仍属于第一轮，两项仍 pending|queued|只对直接入口执行补话|

[onlyStopped](https://github.com/molis-ai/molis-work/blob/9cf9ba958bb1eae208dc9bff301520e92dce2592/horizontal/agent-host/src/adapters/prologue-work-graphs.ts#L1025-L1033) 与 [waitView](https://github.com/molis-ai/molis-work/blob/9cf9ba958bb1eae208dc9bff301520e92dce2592/horizontal/agent-host/src/adapters/prologue-work-graphs.ts#L1084-L1087) 已暴露全停。[接续取件](https://github.com/molis-ai/molis-work/blob/9cf9ba958bb1eae208dc9bff301520e92dce2592/horizontal/agent-host/src/rounds/goes-on-like.ts#L62) 不再领取子结果，[Coding 列表](https://github.com/molis-ai/molis-work/blob/9cf9ba958bb1eae208dc9bff301520e92dce2592/plugins/native/coding/src/session-observation.ts#L68-L79) 仍读到开放等待。补话可以执行。尚未证明永久卡死、真实桌面缺通知或工作流暂停错误。原待办等级不变，不把这一观察归入 W02 或另计为已确认的分叉根因。

**P2 · X06 用量预览。** 单次模型和 Agent 两个入口均为输入 100 → 0 → 100，最终输入 100、输出 7。[Work 预览合并](https://github.com/molis-ai/molis-work/blob/9cf9ba958bb1eae208dc9bff301520e92dce2592/horizontal/agent-host/src/adapters/prologue-stream-helpers.ts#L106-L137) 接受已知的新值，[SDK 累计规则](https://github.com/molis-ai/molis-prologue/blob/a89454233c371a1b5cb8aa7a1e83cabc883c6cdc/packages/sdk/src/model/core/usage.ts#L137-L154) 保留累计值。预览需要按调用隔离，不能把不同调用取最大值。没有重复计费证据。

### 已合入与仍在推进的工作

- **X05 降为条件项。** [#4142](https://github.com/molis-ai/molis-work/pull/4142) 和 [#4167](https://github.com/molis-ai/molis-work/pull/4167) 后，[heardOf](https://github.com/molis-ai/molis-work/blob/9cf9ba958bb1eae208dc9bff301520e92dce2592/horizontal/agent-host/src/adapters/prologue-work-graphs.ts#L237-L241) 已读取成功和失败等待，[askedIn](https://github.com/molis-ai/molis-work/blob/9cf9ba958bb1eae208dc9bff301520e92dce2592/horizontal/agent-host/src/adapters/prologue-work-graphs.ts#L955-L959) 仍要求该问题观察成功，[nativeBack](https://github.com/molis-ai/molis-work/blob/9cf9ba958bb1eae208dc9bff301520e92dce2592/horizontal/agent-host/src/adapters/prologue-work-graphs.ts#L266-L275) 合并未拒绝、未取消的已接纳记录。[上游](https://github.com/molis-ai/molis-prologue/blob/a89454233c371a1b5cb8aa7a1e83cabc883c6cdc/packages/sdk/src/orchestration/core/wait-observations.ts#L9-L24) 另核代次与节点。按工作流同时就绪、工作流先问、直接同时就绪、直接先问的顺序，[startInput](https://github.com/molis-ai/molis-work/blob/9cf9ba958bb1eae208dc9bff301520e92dce2592/horizontal/agent-host/src/adapters/prologue-run-start.ts#L106) 和 [startBoundRound](https://github.com/molis-ai/molis-work/blob/9cf9ba958bb1eae208dc9bff301520e92dce2592/horizontal/agent-host/src/adapters/prologue-run.ts#L562) 的参数分支计数从原版 V 的 1、0、1、0 变成两次复查均为 0、0、0、0。各例下一父轮都只有一份问题材料，重启后均保留一个未答问题。没有证实漏投或重复。通用帮手和明确选择的 Character 仍须分别验证。
- **#4168 已合入。** [上游来源](https://github.com/molis-ai/molis-work/blob/9cf9ba958bb1eae208dc9bff301520e92dce2592/vendor/prologue-sdk/README.md) 已到 #294。两个包都叫 rc.4，包摘要不同。当前包已用于本次复跑。后续仅在出现获批且实装包缺少的能力时另行安排换包。
- **#4172 已合入，#4135 尚未合入本次基线。** [一次调用](https://github.com/molis-ai/molis-work/blob/9cf9ba958bb1eae208dc9bff301520e92dce2592/horizontal/models/src/host-complete-text.ts#L558-L565) 仍在计费用途下调用 [runManagedWithRetry](https://github.com/molis-ai/molis-work/blob/9cf9ba958bb1eae208dc9bff301520e92dce2592/horizontal/models/src/managed-models.ts#L790)，[Agent](https://github.com/molis-ai/molis-work/blob/9cf9ba958bb1eae208dc9bff301520e92dce2592/horizontal/agent-host/src/adapters/prologue-managed-metadata.ts#L240) 仍有另一套重试。[#4135](https://github.com/molis-ai/molis-work/pull/4135) 的 `21ac95555a6d35a6667b0a2b42cc9f94486181a5` 还涉及[忙碌重问](https://github.com/molis-ai/molis-work/blob/9cf9ba958bb1eae208dc9bff301520e92dce2592/horizontal/agent-host/src/adapters/prologue-collaboration.ts#L81-L105)。该版本普通 CI 通过，但 [Full suite](https://github.com/molis-ai/molis-work/actions/runs/51974522507) 有失败。核对最终差异时要保留已合入的任务编号、附属用途和扣费记录。上游 [#295](https://github.com/molis-ai/molis-prologue/pull/295) 的长结果摘要不在实装包内。
- **#4162 已合入。** 等待期间本人更新目标，接续轮取新目标。仍须独立核对 W02 的补读版本和 W11 的同请求认领。后续其他改名或移包以提交清单为线索，不据此销掉行为项。

### 仍需选择的方向

[原 13 项取舍](../decisions.md)保留供对照。建议乙一、丙先验收 #4135，再决定剩余工作。乙二先保留现有接口与 Work 接纳回执，只有同代、跨代或拒收重领出现可重复失配才讨论 SDK 扩口。己优先复用 SDK 累计规则，备选为 Work 内对齐同一套行为样例，或经产品确认只显示终值。重启问题先定位等待所有者，若 SDK 原生恢复即可复现就修上游，若仅 Work 登记或投影有误就只改 Work。

### 建议保留的约束

[X02 的同批归并](https://github.com/molis-ai/molis-work/blob/9cf9ba958bb1eae208dc9bff301520e92dce2592/specs/work-line/contract-design.md#L228) 保留失败、等待回答或审批、依赖步骤已就绪三类提前条件。单独停止不自动开轮。等待观察与父轮实际接纳各有责任。X07 继续撤下，严禁按时间猜测交付，取消与撤权后的零写、权限单链和未知写入的核对义务不变。

## 四、收敛方案与小 PR 顺序

**以[新版顺序表](pr-sequence.tsv)安排后续核验。** 原表 28 个位置逐一映射，另列重启问题的两个备选归属，共 30 行。表中包含核验、跳过和已完成项，不能把行数当作待开 PR 数。每条主链独立交付。先核版本和归属，再写反例，证据不足则保留现状。

|顺序|对应原序号|处置|
|---|---|---|
|A01–A04|01、02、02a、03|先分清同值副本与行为差异。P02、P03 无现行红例时保留为候选。P04 先比两个 Host，P01 的公开终态需单独决策|
|A05–A11|07、08a、06、新增、04、05、08|只评估上游缺口。A05 先验证已有重试信息。A08、B06 是重启问题的两种归属。A09 以问题观察失配为立项条件|
|B01–B05|09、10、13、14a、14|跳过已完成的包更新。先对照 #4135 的接续和托管重试，再核用量和问卷。已覆盖的路径不再开工|
|B06–B08|新增、11、12|先检验全停等待，再评估问题观察和批次聚合。共享等待实现顺序处理，分别保留同会话其他轮和待核对的写入|
|C01–C11|15–25|Work 各能力独立推进。助理调用、后补核对与材料收件共写时按 C02 → C03 → C04 顺序。其他独立项按表中真实依赖执行|

原顺序和[历史取舍](../decisions.md)仍用于回查。[新版顺序表](pr-sequence.tsv)逐项给出负责模块、前置条件、可删除范围及验收重点。合同、产品语义、Prologue 提交、后续换包与远端操作须按各自授权处理。此处没有授权任何实施或合并动作。

<a id="verification"></a>
## 五、验证与未决项

### 可复核的产物

|下载|SHA-256|
|---|---|
|原始归档 `phase1.zip`（已移出工作树，可经 `git show c84b0a0ae6:docs/reviews/platform-execution-audit-2026-12-26/phase1.zip` 取回，详见[总表](../report.md)）|`9c958171c42f28f0734d2e8a8923b64a61dfddda776483b46f0b47f8a07e1f17`|
|增量复查归档 `recheck-4161.zip`（含脚本与校验清单；已按仓库卫生规范移出工作树，可从 Git 历史取回）|`da26c6efffc1314f1f978ea4fae8fac84ad6af21f1e21d2e5877a474483d3f5d`|
|[第二次复跑所用的主干 SDK](https://github.com/molis-ai/molis-work/blob/9cf9ba958bb1eae208dc9bff301520e92dce2592/vendor/prologue-sdk/prologue-sdk-0.1.0-rc.4.tgz)|`07787d0230716933149b73ffadc8a59266735acb98ea86530296dfe7dbc47b7a`|

两个包分别解压，在原包根目录、原包 baseline 目录和增量包 recheck-4161 目录各运行一次 `shasum -a 256 -c SHA256SUMS`。原包校验 90 个内容文件，增量包校验 11 个。

### 换包后怎样复跑

先按[原探针说明](snapshot/reproduce.md)准备两个解压目录。第二次复跑使用本页 Work 提交和 Node 24.15.0、pnpm 11.9.0。在独立检出下设置临时 Home，离线安装、构建后运行原脚本。下面的命令单独固定这次版本，避免改写旧脚本的版本断言。`ORIGINAL` 为原包解压目录，`BUNDLE` 为增量包内的 recheck-4161 目录，均使用绝对路径。

```sh
set -eu
test "$(git rev-parse HEAD)" = 9cf9ba958bb1eae208dc9bff301520e92dce2592
test -f "$BUNDLE/inspect-reopen.test.mjs"
test -f "$ORIGINAL/interleave.test.mjs"
export U="$PWD" W="$PWD" V="$PWD"
export Z="$(mktemp -d)"
export MOLIS_WORK_HOME="$Z/home" MOLIS_WORK_SECRET_BACKEND=file
mkdir -p "$MOLIS_WORK_HOME" "$Z/trace" "$Z/observed" "$Z/observed-detail" "$Z/installed/packages"
unset SEQUENCE
pnpm install --frozen-lockfile --offline
pnpm build
ln -s "$PWD/horizontal/agent-host/node_modules/@prologue/sdk" "$Z/installed/packages/sdk"
export P="$Z/installed"
for probe in work-probes usage-probe prologue-probe
do
  node "$ORIGINAL/baseline/$probe.mjs" > "$Z/$probe.json"
done
X="$Z/observed" TRACE_DIR="$Z/trace" node scripts/run-tests.mjs \
  --jobs 2 --retries 0 --exclude-live-model --fail-on-all-skipped \
  --import="$BUNDLE/hook.mjs" "$ORIGINAL/interleave.test.mjs" \
  "$ORIGINAL/letters.test.mjs" "$ORIGINAL/queue.test.mjs" \
  "$BUNDLE/reopen.test.mjs" "$ORIGINAL/baseline/dispatch-probe.mjs"
X="$Z/observed-detail" node scripts/run-tests.mjs \
  --jobs 1 --retries 0 --exclude-live-model --fail-on-all-skipped \
  "$BUNDLE/inspect-reopen.test.mjs"
python3 "$BUNDLE/read-branches.py"
```

**结果边界。** 四组提问、两组送信及双帮手重启观察均与第一次复查一致。排队释放后首读从 queued 变为 running，重启后的轮数仍为释放 1、撤回 0。这一次即时读取不能证明发生重复派发。P01、X04、W02、W04、W05 和 X06 的定向输出与首次复查一致。W06 只记原断言通过。未验证真实桌面通知、长期自愈、强杀、真实模型和账号、异机或全量第三方插件，未重跑 P04 双 Host 或本地全量 T2。
