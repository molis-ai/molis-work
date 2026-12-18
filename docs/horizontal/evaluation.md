# Evaluation（端到端工作评测）

`horizontal/evaluation`（`@molis-ai/molis-work-service-evaluation`）是平台的端到端工作评测服务，提供方 ID 为 `system.evaluation`。

- **权威设计**：[`specs/observation-collection/evaluation-path-design.md`](../../specs/observation-collection/evaluation-path-design.md)
- **需求条款**：[`specs/proactive-assistant/spec.md`](../../specs/proactive-assistant/spec.md)（`PWA-51`～`56`）、[`specs/observation-collection/spec.md`](../../specs/observation-collection/spec.md)（`OCL-08`、`OCL-12`～`14`、`OCL-17`）
- **合同定义**：[`packages/contracts/src/services/evaluation.ts`](../../packages/contracts/src/services/evaluation.ts)

## 核心职责与边界

1. **只经公开合同消费采集层**：所有工作记录、证据快照、覆盖缺口与样本留存均通过注入的 `ActionClient` 调用 `observation.*`（携带 `use: "evaluation"`），不直连 `observation.db`，也不建立第二套埋点。
2. **样本冻结与用途分离（`PWA-54`）**：样本按 `(sample_id, version)` 计算规范化 SHA-256 摘要冻结，任何预期、窗口或基线条件变动必须升版本号；`purpose: "tuning"` 与 `purpose: "validation"` 在汇总与版本对比中严格分离。
3. **三类判定来源与不可覆盖链（`PWA-52`、`OCL-17`）**：支持确定性规则（`deterministic`）、带版本与等价变体白名单的评估器规则（`evaluator`）以及人工准则参考（`human_reference`）；`evaluation.reviews.record` 只追加 `evaluation_reviews` 并叠加 `effective_verdict`，保留 `automated_verdict`，绝不改写采集层记录或插件业务表。
4. **未知与失败分离（`OCL-08`、`OCL-14`、`PWA-55`、`PWA-56`）**：覆盖缺口（到期清理、暂停、清除、丢失）、证据缺失、窗口未结束、未曝光与待人工复查统一归入 `unknown` 并记录结构化原因，不冒充通过或失败。
5. **隔离回放（`PWA-53`、`OCL-13`、`EC-18`）**：`isolated_replay` 在 `source_class: "replay"` 作用域内运行，拦截外部连接器／发送类副作用，回放记录不混入真实工作统计。
6. **用到才装（`BLIND-26`）**：普通 Home 的宿主开始时不挂 `system.evaluation`、不列 `evaluation.*` 动作，也不建评测的表。本人打开「设置 › 评测」时宿主才装上（`MolisWorkLocalHost.mountEvaluation()`）；`pnpm eval:run` 等评测脚本给宿主传 `evaluation: true`，本机调试设 `MOLIS_WORK_ENABLE_EVALUATION=1`。
7. **做题（63-2a）**：带 `task` 的样本是一道能让助理做的题。每道题在一个一次性的新 Home、它自己的进程里做（`apps/local-host/src/evaluation/bench.ts` 起进程，`room.ts` 在里面搭项目、装题目给的能力、发话、代为同意新 Home 里的改动），用本人此刻的模型，密钥只在内存里。题目里按记录作答的能力（`EvaluationRecordedCapability`）只回写下的结果，不真的执行：插件的按插件注册，两个来源可以同名；平台自己的动作（如 `acceptance.read`）留在原位，声明、参数检查、审批和调用记录照旧，只是返回题目写下的结果（`LocalHostOptions.recordedAnswer`，只有新 Home 用）。助理开的任务按对话任务板算，平台读任务板时已去掉对话自己那一步（`isWorkRoot`）。一轮以「中途出错」结束时，答案带上平台给的停止类别（`answer.stopped`）；模型那边失败或无响应的（`model-failed`、`model-idle`）不算答案，按模型不可用处理。做完把新 Home 的记录整理成一份数据交回，进程结束后整个删掉；评分在本人的宿主里做，用量照平台自查记账。裁判默认用 Home 的文字模型，一轮可以另指定（`judge.model`，开始前先确认它配好了）；交给裁判的步骤有长度上限：每一步的输入和结果只给前 1,200 字并注明余下多少，总量超过 24,000 字时最早那些没改东西的步骤只留名字。裁判调用失败时，结果里记下失败的原话（`judge_failure`，给开发者看）。
8. **一轮（`evaluation.rounds.*`）**：一次挑一批题，在后台一道一道做，能停、能接着做，一次只跑一轮。每道题做完立即存一次运行（带 `round_id` 和 `answer`：回复、做了哪些步骤、任务板），一轮只记哪些题、各题的运行和用量。每题做几遍由 `times` 定，每遍都对才算对。两轮对比时只比同一版本、两边都做完的题，并列出模型、遍数、裁判和题目范围上的不同。
9. **题库（`horizontal/evaluation/src/bank`）**：平台自带四套题，任务板（TB-06）、周报（PWA-160）、找工具（TOL-17）、结果有依据（32-2），每套都分 `tuning`／`validation`／`holdout_ood` 三层；记忆（116）和智能呈现（121）两类先登记题面和要点（`awaits`），等对应批次接上题目的 `task` 再升版本开跑。各批录题都用这一种格式，不另造。改了已发布的题要升 `version`。
10. **自己出题**：本人的题 `purpose: "own"`，单独计分，不进改法准入（`experiments` 里列为 `own_question`）。可以从做过的一轮里起草（`evaluation.samples.draft`：当时的材料和每次调用的结果，按顺序；失败的只带错误类别；读不回的列为缺少），也可以从头写。改题升版本，旧分数不和新版比；删题可连同它的运行一起删（`delete_runs`）。

执行与完成按主人确认的工作身份去重，`excluded_execution_runs` 统计缺少这项依据的运行。其余六个互动阶段分别按保存的身份去重。某阶段只有数量时，汇总按该轮保存的次数累加，并在 `funnel_totals.unattributed_interactions` 单列这部分。各阶段的总数减去这部分，就是有身份依据且已跨运行去重的数量。

## 隔离 Home 可复现评测命令（`BL-328`）

仓库根脚本 `pnpm eval:run`（[`scripts/run-evaluation.mts`](../../scripts/run-evaluation.mts)）提供最小隔离 Home 评测运行入口：

- `pnpm eval:run`：默认 `--mode stand-in`，在全新临时 Home（强制 `MOLIS_WORK_SECRET_BACKEND=file`）启动真实 `MolisWorkLocalHost`、插件运行时、Prologue 推理与 `system.observation`／`system.evaluation`，跑完内置代表性端到端套件后自动删除临时 Home。
- `pnpm eval:run --verify-reproducible`：在两个独立隔离 Home 连续运行并校验规范化判定摘要完全一致。
- `pnpm eval:run --mode live`：默认按 Gemini 系列（`--model gemini-2.5-flash`、`--base-url https://generativelanguage.googleapis.com/v1beta/openai`、`--api-format openai-chat-completions`）内联读取 `GEMINI_API_KEY`（或 `MOLIS_EVAL_API_KEY`），密钥只进临时 Home 文件凭据库并对报告脱敏，严拒读写 `~/.molis-work`。
- `pnpm eval:run --questions all|board|report|tool|proof [--times 3]`：在临时 Home 里像设置页那样做一轮自带的题，打印各套的对错和用量。替身模式只验证链路；要看真实水平用 `--mode live`。加 `--judge-model <id> --judge-base-url <url> [--judge-api-format <format>]` 可另用一个模型判分，它的钥匙放在 `MOLIS_EVAL_JUDGE_API_KEY`。
