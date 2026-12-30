# 数据表行数和列合计能分别选择

> 归档（2026-12-29）：已完成并合入 main（[#4572](https://github.com/molis-ai/molis-work/pull/4572)）。

列的标识允许为 rows，恰好与行数选项相同，导致整个数字块被拒绝。保持默认行数选项为 rows，列合计选项统一使用带 column: 前缀的标识。由 Dataset 生成并解释，调用方按 choices 返回值读取。先核对可选项后再取列。列名、存储、分组按列读取、SDK 重名校验不变。

运行 `node --import tsx --test tests/dataset-rows.test.ts`，用 rows 和带前缀的列核对行数、合计、删除列后的旧选择。
