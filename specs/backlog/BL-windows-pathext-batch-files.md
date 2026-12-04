# BL-windows-pathext-batch-files

分组：7. 平台与架构

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-windows-pathext-batch-files | Windows 上找程序按 `PATHEXT` 试扩展名（`horizontal/runtime-host/src/local-executable.ts`），会找到 `.cmd`、`.bat`，但启动一律 `shell: false`（C-06），Node 起不了批处理文件，找到了也跑不起来（`npx`、`pnpm` 等在 Windows 上多是 `.cmd`）。要定：查找时不收 `.cmd`/`.bat` 并给出明白的「找不到可直接运行的程序」，还是另找不经 shell 的启动办法 | [#2578](https://github.com/molis-ai/molis-work/pull/2578) 安全评审 | 已知缺口 | main 上已有、不是 D5-01 第 3 刀引入；这刀只把查找收到一处 | 无 | 低 | 113 N 线 |
