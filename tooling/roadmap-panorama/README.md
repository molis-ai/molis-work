# 路线书全景图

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
