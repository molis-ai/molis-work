# 113 P1 AI 运行时第五轮 · 测试改走公开入口

**五个文件的内部导入数全部达到要求。** 在 Node 24.15.0 下依次执行 `pnpm -s build` 和 `pnpm -s health:check`，两项均通过。网关测试比基线少一处内部导入。全仓 2,276 个测试进程入口中，混用同一包源码和构建产物的数量为 0。[构建日志](p1ah5-build.log) · [健康门禁](p1ah5-health.log) · [双加载检查](p1ah5-import-splits.log)

对五个文件逐个执行了 `node scripts/run-tests.mjs <file>`。五次都在标准运行器申请回环端口时收到 `listen EPERM 127.0.0.1`，退出码为 1，尚未加载测试文件。使用隔离 Home 补跑的 **39 个用例全部通过**，其中 Git 文件完整运行，其余四个文件验证了本轮涉及的用例。

| 测试文件 | 基线 | 第四轮 | 本轮 | 标准命令 | 隔离补跑 |
| --- | ---: | ---: | ---: | --- | --- |
| `action-error-model.test.ts` | 0 | 1 | 0 | [端口受限](p1ah5-std-action-error-model.log) | [1/1，三类错误各验三种语言](p1ah5-offline-action-error-model.log) |
| `assistant-business-gateway.test.ts` | 5 | 7 | 4 | [端口受限](p1ah5-std-assistant-business-gateway.log) | [9/9，工具时限、取消和迟到的失败](p1ah5-offline-assistant-business-gateway.log) |
| `assistant-delegation.test.ts` | 0 | 1 | 0 | [端口受限](p1ah5-std-assistant-delegation.log) | [1/1，取消后未创建或派发子任务](p1ah5-offline-assistant-delegation.log) |
| `assistant-methods.test.ts` | 1 | 3 | 1 | [端口受限](p1ah5-std-assistant-methods.log) | [1/1，方法与三语提示](p1ah5-offline-assistant-methods.log) · [1/1，材料暂存拒绝与重试，模型经内存应答](p1ah5-methods-materials-memory.log) |
| `prologue-git.test.ts` | 1 | 2 | 1 | [端口受限](p1ah5-std-prologue-git.log) | [26/26，含插件停用和单项授权撤销](p1ah5-offline-prologue-git.log) |

**保留的行为断言**

- 材料错误通过 Host 的公开 HTTP 出口读取状态码、错误码和用户看到的文字。过大的片段、过大的整批材料和暂存空间已满分别核对中、英、日三语。空角色正文也核对对应的提示。
- 网关和委托使用 Agent Host 的公开导出。工具注册测试从 SDK 收到的真实注册项读取时限，分别断言网关使用运行时的 180,000 毫秒、固定动作使用自身的 120,000 毫秒。撤销轮次时，已派发的写入保留结果未知提示，读取返回取消，原调用收到取消且没有重发。
- 将容量不足的故障放在 SDK 的材料暂存接口。由真实适配器识别拒绝，检查草稿保留、轮次和材料关联均为空，再用同一请求号发出并验证只生成一个轮次和一条来源关联。补跑时用进程内传输交付原用例的模型应答，存储、适配器和助理派发流程均实际执行。
- Git 用例由公开的 `PluginRuntime` 安装并启动插件，通过当前激活上下文取得授权信号。停用插件或撤销该项授权后，旧审批无法执行。停用场景中重新启动同一安装，再用新的授权信号验证同一文件夹可以接受新审批。

本轮改动限于五个测试文件和两个测试夹具，沿用了现有公开 API。两个新夹具的包内部导入数均为 0。`git diff --check` 通过。已比对统筹在 `tests/security-invariants-review-kinds.test.ts` 的差异，操作前后相同。第四轮改动仍在工作树，未提交、未推送。
