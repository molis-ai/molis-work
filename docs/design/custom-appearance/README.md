# 一句话做一套风格（126-2）

2026-12-23 出稿，随 126-2 [本期暂停](../../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-117)，没有请用户逐屏确认。方案见 [`specs/custom-appearance/spec.md`](../../../specs/custom-appearance/spec.md)。

直接用浏览器打开 [`index.html`](index.html)，点一句话看结果，能切深浅。riso 和方格本两套能点「接着说」看只改一处的效果。地址后面加 `#riso`、`#pencil`、`#pixel`、`#ticket`、`#shuimo`、`#neon` 直接到那一套。

| 文件 | 是什么 |
| --- | --- |
| `looks.js` | `deepseek-flash` 的原样输出。riso 用的是第二版做法说明，其余是第三版 |
| `style.js` | 把输出变成样式，顺便调清楚颜色和纹理；`problems()` 列出要退回给模型的问题 |
| `page.js`、`page.css` | 示意工作台和切换按钮 |

已知不足：水墨的远山接缝没对齐，有的横幅下半截是空的，霓虹那条横幅看不出画的是什么。设置页和编辑器的样子以 [126-1 原型](../whole-product/README.md#look-126)为准，这里没有重画。
