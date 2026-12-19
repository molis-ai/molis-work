# @molis-ai/molis-work-plugin-probe

这个笔记插件供 [生命周期对照测试](../../tests/probe-plugin.test.ts) 使用。它不随应用发布，也不加入日常开发的工作区。

测试在仓库副本里把本目录放到 `plugins/native/probe`。工作区打包器直接读取 `src/registration.ts`。打包时，`prepare-package.mjs` 把同一份声明、方法和 Agent 提示词写成打包器读取的文件，`molis-work-plugin pack` 编译 `src/index.ts` 和 `src/client.ts`。原应用通过 `molis-work plugin install` 安装这个包。两边分别使用独立的临时 Home。

## 探针覆盖什么

- 在两种分发方式下，由隔离框执行同一份 `src/client.ts`。[浏览器实测](../../tests/probe-plugin.e2e.test.ts)覆盖首次读取、打开侧栏、分别刷新两框和停用后撤回。客户端保留笔记原有的连续空格和换行，刷新后焦点留在操作按钮。两种安装都加载公共样式表，也都从包里加载自己的 `client.css`（`src/styles.ts`，打包时由 `prepare-package.mjs` 写出）。默认笔记本可在个人和项目两层设置，项目取消覆盖后继承个人值。
- 新建、撤销、搜索和分享笔记，检查动作、路由、文件、事件、端口、成果预览、通知和到期登记。插件声明后台作业、方法、Agent 提示词、市场分类和中英日三种语言。项目关闭后仍能发现笔记同步集合。
- 无需账号的笔记来源在同一个表单提供手填地址和预设，按 ETag 续取。
- 通过插件自己的服务绑定笔记来源，拉取一次并做网页搜索。探针用固定数据回答，检查来源只知道有没有账号，拿不到连接 ID 或凭据引用。
- 仅在测试副本里用 `src/personal.ts` 构建没有页面的个人范围插件。打开项目前就能绑定来源。项目和个人空间都能调用同一个动作，在项目里停用后，个人空间仍能调用并同步。
- 更换版本并重启宿主，停用、启用、撤销权限、恢复、保留数据卸载、重装和尝试导出。两种来源各走一遍 [同一个脚本](../../tests/fixtures/probe-lifecycle.mjs)。

## 修改后验证

`node scripts/machine-slot.mjs run browser --label "probe" -- node scripts/run-tests.mjs --jobs 1 tests/probe-plugin.test.ts tests/probe-plugin.e2e.test.ts`

测试逐步比较两边的结果。`KNOWN_DIFFERENCES` 记录当前差异和负责消除它的阶段。新增差异、已有差异的值变化、差异消失都会让测试失败。两边行为统一后，在同一改动里删掉对应条目。
