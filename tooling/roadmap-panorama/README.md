# 路线书全景图

[首页](https://molis-ai.github.io/molis-work/#order)按交付项展示近期安排。正在推进的工作带有指向 main 的开放 PR。只有未完成的硬前置都在做且没有其他等待时，才列入「紧接着做」。默认等整项合入，原表明确只需部分分片的交付按下文核对。定样与实现分开，部分能做的交付保留剩余条件。未关联的 PR 单独列在近期安排下方。

后续按 57 个人工作、76 主动协助、90 本机验收、M1 发行和服务端阅读。先取 57、76 的硬前置及关口点名的部分交付，再按各自前置排序。跨目标共用项只列一次，分组不增加串行条件。数字是该组的交付行数。搜索覆盖原编号、名称、切片编号和 PR。历史交付仍可打开。

打开交付项可查看上下游、核对原文，未完成的项可展开并复制「本项 Goal Prompt」。原批次提示可能覆盖多项，单项提示将范围限定在选中的锚点，并要求执行前重新核实当前进展。原有[依赖图](https://molis-ai.github.io/molis-work/#deps)、[轨道表](https://molis-ai.github.io/molis-work/#tracks)和批次链接保留。

[批次目标](batch-goals.json)写明每批要解决的问题。[短标题表](delivery-titles.json)按交付锚点给出编号、标题、范围和本项验收与交接要求（`verify`）。提示保留原表的整段产出、前置及原需求去向，放入已合入和在途的证据。交付行或分工变化时一起复核目标与验收。新项未配置时沿用原表标题、批次简介和交付原文。

[负责人事项](owner-actions.json)按批号记录现行状态、范围和原文锚点。只有标为 `pending` 的事项显示为待负责人处理。已批准和已豁免均只限注明的范围，豁免不代表已实测。批次开头的原始请求折叠保留，未登记时请核对原文。变更状态需有对应决定或本人记录。页面不授予执行权限。

[工作类别](work-kinds.json)说明交付内容，是否占轨由[轨道表](../../specs/post-anticorruption-roadmap/reference/tracks.md)的逐项记录优先确定。例如 56-3 要改动作输入类型和编译检查，属于实现，轨道表仍指定不占轨。统一工作分区专题按 106 至 111 的批号归组，修改标题不会改变阅读目录。

上游的 `aliases` 只登记明确归属此行的分片。以后独立成行时，独立编号优先。下游的 `requires` 只列原表明确指定的分片。比如 127-3 等 127-2a 和 127-2c。两片都在 127-2 同一行的 `parts` 数组列出、且该行 PR 均核实已合入 main 后，127-3 可接续。等整个 127-2 的其他项仍等待。普通「部分合入」、开放 PR 或备注不能解除该条件。详见[收尾登记](../../specs/post-anticorruption-roadmap/reference/batch-runbook.md#delivery-status)和[依赖读取与复核](DEPENDENCIES.md)。

桌面依赖图沿用 12 月 9 日的排法。每个阶段按同阶段的整批前置从左到右分列，同一列的卡片从上往下排，相连的卡片尽量靠近。已完成和无需处理的批次排在本列末尾。选中卡片可查看上下游。手机按同样的列内顺序铺成适合屏宽的卡片网格。[12 月 9 日的发布版](https://github.com/molis-ai/molis-work/blob/e0b56011022f0699bbaf903de9d55a6f06ebb498/index.html)

页头提交号指向生成页面的 main 版本，展开交付项可看开工条件和进展出处。[打开需求全景图](https://molis-ai.github.io/molis-work/)

## 发布

任意提交合入 main（`push`），或指向 main 的 PR 发生开关、转 Ready、编辑回执等事件并完成 [Roadmap PR check](https://github.com/molis-ai/molis-work/actions/workflows/roadmap-pr-check.yml)（经 `workflow_run` 通知，无需放宽公开仓 `pull_request_target` 限制）时，GitHub Actions 均从受信任的 main 分支读取最新路线书，拉取开放 PR 与切分点（`receipt-cutoff.json`）后的已合 PR 回执，生成并测试 `index.html` 与 `status.json`，有实质变化时更新 `gh-pages` 并请求 Pages 构建。每小时定时刷新留作兜底。需要重试时，在 [Roadmap panorama](https://github.com/molis-ai/molis-work/actions/workflows/roadmap-board-sync.yml) 的 main 分支选择 Run workflow。生成失败会保留上次成功发布的页面。

历史基线与手工状态（`暂停`、`无需处理`）保留在[交付状态表](../../specs/post-anticorruption-roadmap/reference/delivery-status.json)；日常交付 PR 不再手改该文件，改为在 PR 正文末尾填写 `<!-- delivery ... -->` 结构化回执，由 PR 门禁（`pr_gate.py`）校验、合入 main 后自动结算，合后纠偏直接 `gh pr edit` 即可。本地实时查询请运行 `pnpm roadmap:status [交付号]`（或读 `gh-pages` 的 `status.json`）。批次正文不作进度输入。[历史认领板](https://github.com/molis-ai/molis-work/issues/1743)已关闭。

批次文件与逐项表中的明确前置随源码更新。展开交付项可查看外部前置已经具备的部分、还要等的条件和对应证据。[外部前置逐项核对](../../specs/post-anticorruption-roadmap/reference/external-prerequisites.md) · [依赖读取与复核](./DEPENDENCIES.md)

## 本地复核

在目标提交的仓库根目录运行。命令读取 GitHub 数据，输出放在临时目录。

```sh
out=$(mktemp -d)
python3 -IB tooling/roadmap-panorama/fetch_prs.py \
  --open "$out/open-prs.jsonl" \
  --merged-numbers "$out/merged-prs.jsonl" \
  --merged-receipts "$out/merged-receipts.jsonl"
sh tooling/roadmap-panorama/render.sh "$out/open-prs.jsonl" "$out/site" "$out/merged-prs.jsonl" "$out/merged-receipts.jsonl"
python3 -B -m unittest discover -s tooling/roadmap-panorama -p 'test_*.py'
PANORAMA_HTML="$out/site/index.html" PANORAMA_STATUS_JSON="$out/site/status.json" node --test tooling/roadmap-panorama/status.test.cjs
```
