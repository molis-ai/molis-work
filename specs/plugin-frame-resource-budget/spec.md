# 减少插件页面和项目选择页加载的脚本

在主线 `121fc41be4` 与第八轮验收修复一起打包时，插件页面资源为 976,541 字节，超出 975,000 字节上限。终端脚本占 295,855 字节，多次写入相同的属性名。

仅在 `scripts/build-pty-client.mjs` 为终端入口启用工作台已有的属性名复用。输出仍为 `dist/web/pty-client.js`。保留外部属性的拼写、方法调用对象、事件内容和 xterm 授权声明。终端接口、插件权限、依赖与资源限额均保持原样。

用 `pnpm build` 和 `pnpm page-assets:check` 核对产物与限额。对比构建前后的授权声明，并用 `node scripts/run-tests.mjs --fail-on-all-skipped tests/page-terminal.test.ts tests/assistant-terminal.e2e.test.ts tests/security-invariants-plugin-terminals.e2e.test.ts` 验证键盘输入、输出、重连、尺寸调整和插件页面的终端交互。

单独基于 `47c68e4c1a` 验证时，登录和项目选择页合计 755,797 字节，超过 750,000 字节。沿用第八轮验收 PR #4548 中的两处构建调整，让账号脚本采用工作台的默认压缩配置，让按需加载的搜索脚本也复用现有压缩步骤。两份 PR 在 `apps/workbench/tooling/build-client.mjs` 上使用相同的改动，合在一起只压缩一次。

用 `tests/project-arrival.e2e.test.ts` 和隔离版检查登录入口、项目列表、搜索与进入项目。收件箱和订阅的动态来源名称使用各自已有的词典项，用 `tests/home-event-actions.test.ts` 对照中英文返回值。
