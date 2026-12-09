# 路线书全景图

打开[需求全景图](https://molis-ai.github.io/molis-work/)，页头的提交号指向生成它的 main 版本。点击批次展开交付项，可查看路线书原文和进展出处。依赖图按阶段内的拓扑顺序逐行排卡，选中卡片查看上下游。

## 发布

路线书、生成器或本工作流的改动合入 main 后，GitHub Actions 读取同一提交的批次与依赖，取得开放 PR，生成并测试 HTML，更新 gh-pages 上的 index.html，再请求并核对 Pages 构建。开放 PR 证据另按小时刷新。需要重试时，在 [Roadmap panorama](https://github.com/molis-ai/molis-work/actions/workflows/roadmap-board-sync.yml) 的 main 分支选择 Run workflow。生成失败会保留上次成功发布的页面。

批次进展依据执行目录、批次详情和能关联到具体交付的 PR。单个切片或局部验证的合入只证明对应切片。页面用“待核实”保留证据空白，提供原文供核对。[历史认领板 #1743](https://github.com/molis-ai/molis-work/issues/1743) 已在 2026-12-09 关闭。[旧页面的 41 处差异核对](./2026-12-10-认领板差异核对.md)

批次文件与逐项表中的明确前置随源码更新。展开交付项可查看外部前置已经具备的部分、还要等的条件和对应证据。依赖图按阶段分区，当前阶段标题随滚动保留在顶部。[外部前置逐项核对](../../specs/post-anticorruption-roadmap/reference/external-prerequisites.md) · [依赖读取与复核](./DEPENDENCIES.md)

## 本地复核

在目标提交的仓库根目录运行。命令读取 GitHub 数据，输出放在临时目录。

```sh
out=$(mktemp -d)
gh api --paginate 'repos/molis-ai/molis-work/pulls?state=open&base=main&per_page=100' \
  --jq '.[] | {number,title,branch:.head.ref,login:.user.login,isDraft:.draft}' > "$out/open-prs.jsonl"
sh tooling/roadmap-panorama/render.sh "$out/open-prs.jsonl" "$out/site"
python3 -B -m unittest discover -s tooling/roadmap-panorama -p 'test_*.py'
PANORAMA_HTML="$out/site/index.html" node --test tooling/roadmap-panorama/status.test.cjs
```
