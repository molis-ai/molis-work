# 单机构建与测试各三个槽位

> 归档（2026-11-07）：判定为**已实现**。负责人 Codex；[PR #1953](https://github.com/molis-ai/molis-work/pull/1953) 经 PR CI 与合并队列检查通过，合入 main `12deb1b47b52f5a0e9159ab97c8848f201af7d70`。本机主检出已快进到该提交，状态命令实际显示构建与测试各三个槽位。现行运行规则见 [并行开发 §5](../../../docs/system/PARALLEL-DEVELOPMENT.md#5-builds-tests-and-the-machine-slot)。

2026-11-07 一骏确认：构建 3 个、测试 3 个，两个池独立。目标为功能可用；实现、定向验证、CI 合入和本机采用均已完成。

现有 `scripts/machine-slot.mjs` 每类只允许一个持有者，多个工作树排队过长。将 `build` 与 `browser` 各扩为三个持有者；第四个及以后的同类任务按到达顺序等待，任意槽释放后继续。`status` 显示每类占用数、全部持有者及等待者。保持命令行、共享目录、继承父进程占槽、CI/测试环境跳过与退出码约定；本地测试仍包公共 `browser` 槽并使用 `--jobs 1`。

用三个原子创建的占用目录实现容量，首个继续使用 `<kind>.held`，其余为 `<kind>.2.held`、`<kind>.3.held`，共用现有队列。无需新依赖、Home 数据或配置。未更新的检出仍只使用首个槽，不会自动获得三个槽的调度能力；统一采用分支后获得完整能力。不改批次内部默认并发、不扩展 Full 授权，不允许同一工作树同时构建或构建期间测试。

范围：槽位脚本及其测试、构建与测试入口注释、`AGENTS.md` 和并行开发规范、本文及索引。构建入口继续调用同一 `acquireSlot`。历史归档保留原文。回滚代码前先等待新增槽的持有者退出；不删除活动锁或终止其他会话。

## 验收

- SLOT-01：真实子进程证明同类三个任务可同时运行，第四个和第五个等待，释放后按队列次序进入，任意时刻不超过三个。
- SLOT-02：构建三个持有者不阻塞测试的三个持有者；`status` 显示两个池的容量、持有者和等待者。
- SLOT-03：正常结束释放对应槽，异常退出的持有者和已死亡等待者可清理；等待票据被外部删除可恢复；命令退出码透传。
- SLOT-04：父进程持有同类槽时不重复取槽；CI、测试环境、显式开关和非法参数保持既有行为。

验证：`node scripts/machine-slot.mjs run browser --label "three-slots tests" -- node scripts/run-tests.mjs --jobs 1 tests/machine-slot.test.ts`；`node --check scripts/machine-slot.mjs`；`git diff --check`。测试使用独立临时槽位目录及可控制释放的子进程，不启动浏览器或真实构建。脚本不依赖构建产物，不为此次定向验证跑全量或整体构建。

## 验证结果（2026-11-07）

SLOT-01～04 全部通过：上述标准测试命令运行 8 项测试，0 失败；使用真实 Node 子进程、隔离临时槽目录，不运行实际构建或浏览器。三个修改过的运行脚本通过 `node --check`，四个代码文件通过 Biome lint，`git diff --check` 通过。运行环境 Node v24.14.0；未做仓库要求的 v24.15.x 环境复测。未跑整体构建、Full 或真实重负载吞吐测试；此次证据支持槽位调度行为，不证明六个重任务同时运行的性能。

[PR CI](https://github.com/molis-ai/molis-work/actions/runs/42400533860) 与[合并队列 CI](https://github.com/molis-ai/molis-work/actions/runs/42401738512) 均通过（Node v24.15.0，含门禁、包边界、动作合同、安全与产品子集；未触发 Full）。本机主检出状态实际为 `build: 1/3 occupied`、`browser: 0/3 occupied`；原有构建进程继续占用首槽，未被中断。尚未同步 main 的旧工作树仍使用它们自己的调度脚本，更新后采用三槽规则。
