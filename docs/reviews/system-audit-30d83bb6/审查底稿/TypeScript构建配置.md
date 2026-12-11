# TypeScript构建配置 · 阅读底稿

固定提交 30d83bb6d8d9f54885dd7d20f3117787511968e1。逐个读取了 Git 中 99 份 TypeScript 编译配置的全部字段。字节完全相同的配置由 Git 路径分别记账，25 份不同的完整正文均已核读；各文件的 extends、include、exclude、显式根文件与消费它的包脚本单独核对。这里的覆盖只指编译配置，业务实现及打包器有各自的阅读进度。

根 tsconfig.base.json 指定 ES2022、NodeNext、strict、禁止带错输出、声明文件和源码映射。tsconfig.package.json 给包提供 src/dist 模板；在仓库根当作独立项目解析时没有根 src 输入（TS18003），各包按自己的根继承。根 tsconfig.json 只编译桌面启动器。95 份应用、包或测试探针的配置由所在 package.json 的 build 和 typecheck 点名。浏览器专用配置常设 noEmit，真正的 JS 由包构建脚本或 esbuild 产出。Pages 单独编编辑器；Workbench 后端、board 与浏览器分别选择，公开 board 子路径指向 dist-board。测试类型集合另由根 typecheck:tests 选择，两个被排除的负面类型 fixture 分别有直接调用 TS 编译器、核对诊断行的合同测试。时间、时区、模型与用户原话不在这组配置承担的决定内。编译目标和宿主公开的浏览器词条声明属于构建技术事实，未见这些文件用配置值预测用户意图。

有一份“继承父配置不存在”的信号已查到反证。[examples/probe-plugin/tsconfig.json:2](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/examples/probe-plugin/tsconfig.json#L2) 的三个上级目录在原位超出仓库，但 [tests/probe-plugin.test.ts:71](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/tests/probe-plugin.test.ts#L71) 先把包复制到 plugins/native/probe，随后才编译；该探针 README 也明确只在此副本运行。不能据此报告默认构建坏了。实际运行本提交安装的 TypeScript 解析其余 98 份配置，使用其原始继承关系，记录根输入数与输出模式，其中包括单独解析为零输入的继承模板。这不是重跑 98 次构建，不证明每个产物已打进发行包。本批没有执行昂贵的探针重装与生命周期测试。
