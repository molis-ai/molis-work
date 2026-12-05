# BL-over-frame-room-content-sized

分组：7. 平台与架构

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-over-frame-room-content-sized | 插件页面报给平台区域的可滚入高度（`childPlaces` 随位置报的 `room`，`apps/workbench/src/browser/plugin-frame/over-frame.ts` 的 `room`）取窗口与每个 `overflow` 不是 `visible` 的祖先的 `clientHeight` 里最小的；祖先若是由内容撑高的（例如 `overflow:hidden` 但没有定高的容器），区域压矮后它跟着变矮，再报的 `room` 就一直是压矮后的高度，窗口变大后区域也长不回去。要做的是只把真正裁切、高度不随内容走的祖先算进去（比如看它的高度是否由外层定，而不是只看 `overflow`），并配用例：先压矮再放大，区域回到档位高度。只影响页面报的 `room`（只能往下压、平台自己的量另算），连接卡与能读的数据两种区域会受影响，安装单不收页面的 `room`、不受影响 | #2574 安全增量评审 12-04（统筹 R1），统筹定登记 | 已知缺口 | 判断「高度不随内容走」要看定高来源（显式高度、flex/grid 拉伸、绝对定位），简单按 `scrollHeight > clientHeight` 判会来回抖，不是小改动 | 无 | 中 | X 线（波 3 出口前修掉） |

触发条件：插件页面把连接卡或能读的数据区域占的元素放进一个 `overflow` 不是 `visible`、高度却由内容撑开的容器里，窗口先变小（区域被压矮）再变大——区域停在压矮后的高度，不回到档位高度。
