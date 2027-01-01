# 组件板实件：docs/design 原型共用

已有原型通过旧组件板导出样式和图标。当前原型用[共享实件](../../kit/README.md)，历史实现和使用说明见[原型存档](https://github.com/molis-ai/molis-work/tree/a45ddf09fc5b826d17470e7ace38be54c9bc9469/docs/design/archive/component-board)。

## 已知的组件板缺陷

当时的 `.mw-items` 会在窄屏被长标题撑宽。原型将列宽设为 `minmax(0, 1fr)`，组件本身的修复记录见 [#1770](https://github.com/molis-ai/molis-work/pull/1770)。
