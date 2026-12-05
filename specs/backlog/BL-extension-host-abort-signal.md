# BL-extension-host-abort-signal

分组：7. 平台与架构 / 插件运行与安装

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-extension-host-abort-signal | 让 ExtensionHost 里跑的插件（装进来的代码包）也听得到中止：插件停用、撤掉一项授权、调用方取消时，宿主那边这次调用的 signal 已经中止（`packages/plugin-runtime/src/action-scope.ts` 的 `pluginCallSignal`，S-18），但 signal 不跨进程（`apps/local-host/src/extension-host/marshal.ts` 只把函数换成引用，没有 AbortSignal 的桥），工作进程里的处理器收不到 abort，只能等到下一次经宿主的写入才被拒。写入已经守住：工作进程的库事务在写之前 `await beforeEffect()`（`apps/local-host/src/extension-host/worker-adapters.ts:31`），这个 beforeEffect 经引用回到宿主、跑的是 `pluginActionBeforeEffect`（`packages/plugin-runtime/src/action-scope.ts:433`），它前后都查合并后的 signal，中止后照样拒（C-09 不受影响）；缺的是插件自己及早停手（停等模型、停轮询、停外部请求）。做法：在 marshal 里给 AbortSignal 一座桥（宿主那边 abort 时把 reason 送到工作进程、工作进程里造一个同步中止的 signal），对进程内插件与 ExtensionHost 插件一样；补「工作进程里的处理器在停用/撤权后收到 abort」的用例，随它改 S-18 | [#2619](https://github.com/molis-ai/molis-work/pull/2619) 安全档评审（2026-12-04） | 已知缺口 | 第 113 批 N 线 #2619 只做宿主这边的中止与写前复查；跨进程桥归 ExtensionHost 的主人 | 无 | 中 | X 线 |
