# 路线书全景图

[首页](https://molis-ai.github.io/molis-work/#order)按交付项展示近期安排。正在推进的工作带有指向 main 的开放 PR。只有未完成的硬前置都在做且没有其他等待时，才列入「紧接着做」。整项合入后才解除对应的等待。定样与实现分开，部分能做的交付保留剩余条件。未关联的 PR 单独列在近期安排下方。

后续按 57 个人工作、76 主动协助、90 本机验收、M1 发行和服务端阅读。先取 57、76 的硬前置及关口点名的部分交付，再按各自前置排序。跨目标共用项只列一次，分组不增加串行条件。数字是该组的交付行数。搜索覆盖原编号、名称、切片编号和 PR。历史交付仍可打开。

打开交付项可查看上下游、核对原文，未完成的项可展开并复制「本项 Goal Prompt」。原批次提示可能覆盖多项，单项提示将范围限定在选中的锚点，并要求执行前重新核实当前进展。原有[依赖图](https://molis-ai.github.io/molis-work/#deps)、[轨道表](https://molis-ai.github.io/molis-work/#tracks)和批次链接保留。

[短标题表](delivery-titles.json)以交付锚点关联展示编号、标题和适用范围。新项未配短标题时直接展示路线书标题。aliases 只登记明确归属此行的 PR 子编号，若以后独立成行，优先按独立编号归属。requires 只说明引用哪一片，不放宽开工条件。状态仍来自下文的三处证据。更新前置判读见[依赖读取与复核](DEPENDENCIES.md)。

桌面依赖图沿用 12 月 9 日的排法。每个阶段按同阶段的整批前置从左到右分列，同一列的卡片从上往下排，相连的卡片尽量靠近。已完成和无需处理的批次排在本列末尾。选中卡片可查看上下游。手机按同样的列内顺序铺成适合屏宽的卡片网格。[12 月 9 日的发布版](https://github.com/molis-ai/molis-work/blob/e0b56011022f0699bbaf903de9d55a6f06ebb498/index.html)

页头提交号指向生成页面的 main 版本，展开交付项可看开工条件和进展出处。[打开需求全景图](https://molis-ai.github.io/molis-work/)

## 发布

路线书、生成器或本工作流的改动合入 main 后，GitHub Actions 读取同一提交的批次与依赖，取得开放 PR，生成并测试 HTML，更新 gh-pages 上的 index.html，再请求并核对 Pages 构建。开放 PR 证据另按小时刷新。需要重试时，在 [Roadmap panorama](https://github.com/molis-ai/molis-work/actions/workflows/roadmap-board-sync.yml) 的 main 分支选择 Run workflow。生成失败会保留上次成功发布的页面。

交付进展只读三处结构化来源：[交付状态表](../../specs/post-anticorruption-roadmap/reference/delivery-status.json)记录每项合入后的结果和 PR，GitHub 的合入记录核实这些 PR 确实进了 main，开放 PR 的分支名或标题开头写明交付号的显示为进行中。表里没有记录的交付显示“待认领”，记录的 PR 没合入 main 的显示“待核实”。生成器不再读批次正文的文字。[历史认领板 #1743](https://github.com/molis-ai/molis-work/issues/1743) 已在 2026-12-09 关闭。[旧页面的 41 处差异核对](./2026-12-10-认领板差异核对.md)

批次文件与逐项表中的明确前置随源码更新。展开交付项可查看外部前置已经具备的部分、还要等的条件和对应证据。[外部前置逐项核对](../../specs/post-anticorruption-roadmap/reference/external-prerequisites.md) · [依赖读取与复核](./DEPENDENCIES.md)

## 本地复核

在目标提交的仓库根目录运行。命令读取 GitHub 数据，输出放在临时目录。

```sh
out=$(mktemp -d)
gh api --paginate 'repos/molis-ai/molis-work/pulls?state=open&base=main&per_page=100' \
  --jq '.[] | {number,title,branch:.head.ref,login:.user.login,isDraft:.draft}' > "$out/open-prs.jsonl"
gh api --paginate 'repos/molis-ai/molis-work/pulls?state=closed&base=main&per_page=100' \
  --jq '.[] | select(.merged_at) | {number}' > "$out/merged-prs.jsonl"
sh tooling/roadmap-panorama/render.sh "$out/open-prs.jsonl" "$out/site" "$out/merged-prs.jsonl"
python3 -B -m unittest discover -s tooling/roadmap-panorama -p 'test_*.py'
PANORAMA_HTML="$out/site/index.html" node --test tooling/roadmap-panorama/status.test.cjs
```
