# X 线安全检查点 · 12-06

**已推公共分支：** batch/113-final@bd73e8f791（只用 merge，整仓 build 通过，secrets:check 通过）。

## 本线做完的
- ① 删插件版本字段：源码、合同、界面和三语收尾（早先已推 60785c9499）。
- ② plugin-cli 收成四条零仪式命令（BLIND-13），提交 5559e158d6。
  - `create <目录> [--name]`：自动生成 UUID，允许空目录。
  - `dev <目录> [--state] [--locale]`：默认用临时状态目录，授予声明的全部权限。
  - `pack <目录> [输出]`：边查边打包，技能目录也用它；输出里带 state_machines。
  - `install <目录或包> [项目]`：一步装好，不再有 --confirm，默认装进个人空间。
  - 删掉 `validate`、`pack-content`、`pack-bundled` 三条命令。
  - 同步了：手册、Skill、S-84、S-skill-import、CONTRACT-CHANGES 113-5-⑤。
  - 测试只改了 plugin-package（通过）和 plugin-sample.e2e（只在本机跑，没跑）。

## 半成品分支
x/113-wip-1206@d864c2ed7b（基于 5559e158d6，已推送）。内容是三个子代理清理测试里插件版本字段的结果，约 250 个测试文件，**typecheck:tests 没有重跑，未编译通过**。

## 还没做完的（按优先级）
1. S-skill-authoring 记录里两条已删的测试标题（b595f58cdf）：逐条判断拒绝是否还在，在就补测试，不在就写依据删行。还没开始。
2. plugin-studio-sandbox SLIM-17 的 `scopeOf`；摸底全量里 X 线的红（plugin-semver、plugin-global-settings、route-operations、probe-plugin、registry-host-imports 等）；Goals 三个测试报存储基线不符。都还没开始。
3. 合 wip 分支收尾测试类型错误。下面这些 S- 用例要裁定：
   - S-84：RAC-382 的 kept_data_incompatible 拒绝。
   - S-147：partition-isolation 的 badUpgrade（`upgrades` 字段已删，用例已删）。
   - B47-K1/K2：install-sheet 的放弃留存数据（用例已删，S-package-install-sheet.md 没改）。
   - RAC-25：plugin-materials 的 preflight。
   - S-75：in-process 的停用替换，`'upgraded'` 写入没有发生。
   - S-18：plugin-model-service 的 `next.preflight`。
   - S-84：plugin-install-cli 的 preview/--confirm 用例要按一步安装改写。
   - plugin-upgrades 的 SKC-10 有一处断言被放宽，要复核。
4. ③ Goals 进 srcdoc，删 pageClient 和其余平台钩子：只摸了用到它们的地方，没动。
5. ④ supersedes（方案已批，见 x-supersedes-plan-1206.md）、⑤ draftWords 加 installation_generation、⑥ S 线半成品、⑦ r/113-sync-namespace：都没开始。

## 已知的红
- 公共分支上 security-invariants-plugin-install-cli、probe-plugin-installed 等仍按 --confirm 和预览两步写，② 推上去后会红；修复在 wip 分支里，部分完成。
- typecheck:tests 大量报错（版本字段，加上与本线无关的老错误）。
- health:check 的 S-skill-authoring 两条。

## 需要用户定的
- 第 3 项列出的 S- 用例：功能已按决定 70 删除。是删用例并写依据（推荐），还是改写？
