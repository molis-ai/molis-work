# 数字块显示精确合计

> 归档（2026-12-29）：已完成并合入 main（[#4571](https://github.com/molis-ai/molis-work/pull/4571)）。

导入 9007199254740993 或 0.0001 时，数据表合计正确，数字块却少一或显示成零。表内、表外应读到同一个合计。

开工前检查已核对 Dataset 的 summary、表格格式化、呈现合同、SDK 校验和绘制。只改独立数字的传递与显示。契约接受带 decimal 字段的十进制值，非数字及与进度或比较混用的值继续报错。普通数值按原语言格式显示，null 仍表示无数据。分组图、导入、存储和数值计算不变。没有新控件。

运行 `node --import tsx --test tests/dataset-rows.test.ts tests/presentation-blocks.test.ts`，核对精确合计、普通数字、空值、错误形状与绘制。
