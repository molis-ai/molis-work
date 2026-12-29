# 减少插件页面和项目选择页加载的脚本

## 切换皮肤时沿用共用样式（2026-12-29）

在合入 #4548 和默认配色更新后的隔离包 `004c3940f6` 上，工作台和登录入口分别超出上限 12,814 和 1,006 字节。两处都加载可选皮肤的样式表。四套皮肤的浅色规则有 135 条声明相同，深色有 74 条相同。

由设计系统按浅色、深色分别比较已解析的样式值，完全相同的声明共用选择器，差异值仍跟随各自的皮肤。保留原选择器优先级，深色规则排在浅色之后。默认皮肤、局部预览、终端独立配色和资源预算保持原样。用 `pnpm page-assets:check` 和 `tests/appearance-settings.e2e.test.ts` 检查实际加载量、切换与保存，并比较合并前后每套皮肤在页面和局部预览中的浏览器计算值。

## 工作台与新版项目首页联验（2026-12-28）

加入工作记录、首页和代码对比修复后，隔离包 `1ce99792f07` 的工作台首屏共 2,828,626 字节，超出 1,484 字节。继续由同一个工作台入口为常用的内建类型提供局部名称，保留事件、计时器和可替换的时钟在使用时读取。用 `pnpm page-assets:check` 按原限额复测，并重走隔离包的登录、选择项目、修改首页和设置往返。

合并前复查还要求原生插件工厂保留可直接核对的完整字典键，共用控件继续在原顺序、独立的全局作用域中安装。用 `tests/plugin-global-settings.test.ts`、`tests/shelf-plugin.test.ts` 及 `tests/ui-request-client-pages.test.ts` 检查构建产物。连接目录按 [#4538 的分工](../assistant-service-connections/spec.md)核对，模型密钥仅归模型设置。

合入新版首页后，隔离构建 `c09baac4723` 的工作台入口为 1,611,285 字节，总计 2,893,781 字节，分别超过原上限 36,285 和 66,639 字节。沿用构建期的字符串合并，让同一程序里共用的点分前缀只写一次，把工作台在当前文档中用到的浏览器对象作为参数传入。保留每个属性和完整字典键的运行值、启动顺序、公开名称、严格模式与各入口独立作用域。只处理正常编译得到的字面量，不在浏览器里解释代码。预算、计量脚本、页面路由和授权流程保持原样。

除下文的构建和资源检查外，用 `tests/goals-workbench-registration.test.ts` 检查发出的工作台程序，用 `tests/workbench-ux-regressions.test.ts` 核对压缩前后的运行值，用隔离浏览器和桌面 App 复测项目、首页、登录和设置。

在主线 `121fc41be4` 与第八轮验收修复一起打包时，插件页面资源为 976,541 字节，超出 975,000 字节上限。终端脚本占 295,855 字节，多次写入相同的属性名。

仅在 `scripts/build-pty-client.mjs` 为终端入口启用工作台已有的属性名复用。输出仍为 `dist/web/pty-client.js`。保留外部属性的拼写、方法调用对象、事件内容和 xterm 授权声明。终端接口、插件权限、依赖与资源限额均保持原样。

用 `pnpm build` 和 `pnpm page-assets:check` 核对产物与限额。对比构建前后的授权声明，并用 `node scripts/run-tests.mjs --fail-on-all-skipped tests/page-terminal.test.ts tests/assistant-terminal.e2e.test.ts tests/security-invariants-plugin-terminals.e2e.test.ts` 验证键盘输入、输出、重连、尺寸调整和插件页面的终端交互。

单独基于 `47c68e4c1a` 验证时，登录和项目选择页合计 755,797 字节，超过 750,000 字节。沿用第八轮验收 PR #4548 中的两处构建调整，让账号脚本采用工作台的默认压缩配置，让按需加载的搜索脚本也复用现有压缩步骤。两份 PR 在 `apps/workbench/tooling/build-client.mjs` 上使用相同的改动，合在一起只压缩一次。

用 `tests/project-arrival.e2e.test.ts` 和隔离版检查登录入口、项目列表、搜索与进入项目。收件箱和订阅的动态来源名称使用各自已有的词典项，用 `tests/home-event-actions.test.ts` 对照中英文返回值。
