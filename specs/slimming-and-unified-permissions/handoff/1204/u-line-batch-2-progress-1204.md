# U 线第二段进度（12-04）

分支 `claude/113-u-batch-2`（叠在 #2609 上，已并入 #2609 与 main 合并后的头 `0a513c7e81`），一个 PR 三件事：

1. 离开账号时清缓存不再无限期等（`644da282e1`，WUA-32，S-47.md 补截止后窗口）
2. 账号页确认改页内对话框 `page-dialog.ts`（`e782162d06`）；本页在问时「正在切换，请稍候」先让开（截图里发现两层取消叠着，已改，`personal-menu.e2e` 断言）
3. ⑩ 外观点了就用、提示里撤销（`abf94e6b2f` + api:update），按 §4/§5 裁定

## PR

- #2617 已开；界面评审四条在 `c3652cb0ff`（标题+正文、按钮写动作、菜单先收起、读取失败文案），本机定向与门禁全绿；未加 full-suite
- 界面统筹已认可 `c3652cb0ff`（遮罩不动）
- 代码评审（`u-2617-review-1204.md`）M1/M2/M3/S1/S4 已改，新头 `d626c35e13` 已推并报统筹：
  - M1：`clear()` 先升闸再 try 写墓碑；新 e2e WUA-32「墓碑写不进不挡离开」
  - M2：`state.ts` 新 `readAppearanceRowForWrite`，`replication.ts` 的 seed/read/compareAndSet 宽容读；新用例 FSS-27 个人空间三组坏值
  - M3：CONTRACT-CHANGES「2026-12-04 第 113 批 U 线（#2617）」；正文 error-owners 改正、补四处由拒变放
  - S4：没路由的 Home 级 /api 一律 400「请先选择一个 Molis Work 项目」，断言改为与从没有过的路径同答
  - 定向 8 文件全绿；health/boundary/测试类型检查（3506 持平）/secrets 过
- #2609 已合（05a3dc8323）；merge main 于 4163e08cfa（三处文档冲突取两边/本侧超集，无代码冲突），另 a5f2fde2c0 把 ASR-04「账号缓存 2/2」改 3/3；定向 5 文件与 health/boundary/secrets 过；最终头 a5f2fde2c0 已报统筹起整轮
- 复看「只差文档」三条 + FSS-27 第四组（选择坏日志好）于 `d8b70ae62f`：第四组暴露真 bug（日志同值时不写、坏选择不修），`replication.ts` update 后补一次 writeAppearanceRow（+2 行）；已报统筹，请其只看这两行后起整轮
- 遮罩：确认框用的就是标准 `--scrim`，浅色 0.15 偏淡是皮肤令牌，要加深得改 `packages/design-system/resources/skins/soft-workbench.json` 第 57 行（影响所有对话框），由统筹定
- 广播节流断言在 `appearance-side-windows.e2e` 末段（原 `tests/stale-signal.test.ts` 因门禁不许新增内部引用而并入）

## #2609

- 冲突三份 skills 文档按 #2609 说法；BL-idle-draft-view-still-kept 结清
- 新头 `0a513c7e81` 已推；本机定向 4/4 绿

## 截图

`.impeccable/qa/review/u-batch-2/`（工作树 nice-goldstine-7f9de1，已忽略），72 张（account-confirm 与 appearance-read-failed 两组 24 张已在 `c3652cb0ff` 上重拍）：
appearance-{normal,toast,undone,restored,read-failed} 与 account-confirm × {1440,1024,390} × {zh,en} × {light,dark}。
390 宽账号栏隐藏，账号确认框在 1024 打开后收窄到 390 拍。

## 后续（不在本 PR）

- 账号、界面语言、注意力、模型就绪四条 BroadcastChannel 改用 `staleSignal`
- `language-entry` / `im-ui` 原生 confirm 改 `page-dialog`
- X 线删 `/api/ui/appearance/events` 之外的旧 `/events` 路由（按 §5 记的那条）
- `ui-locale.json` 进 `home.db`
- 窄屏（≤760）账号栏隐藏后，账号入口只剩设置目录的 `personal-account`；值得复查窄屏下账号入口是否够找
- 统筹认可 `d8b70ae62f` 增量；整轮在此头重起（47451211229，旧头那轮已取消）；跑完前不推这条分支，绿了统筹直接入队
- 整轮 47451211229 红在 91-0b：用例迷你 DOM 不认 innerHTML/firstElementChild（页内对话框外壳因插件名门禁 "form" 误报用 innerHTML）；只补测试助手、不改断言。merge main（kit.js 生成文件取 main 后 build.mjs 重生，339b8225e9）；新头 914d86ebdc 已推并报统筹，定向 20 文件与 health/boundary/类型检查/secrets 全过

## 第三段（分支 claude/113-u-batch-3，从 main f066d13227 开）
- #2617 整轮 47457304152 绿、已入队（统筹 12-04）。S3（innerHTML 避插件名门禁 "form" 误报）攒着，改门禁先问用户，统筹下次弹窗一起问。
- 三块定样：U-E 权限与放行（等 P 第 23 项 P6 HTTP，随 P3b）、U-G 跨空间（等 P 第 22 项 P5 `space:*`）都还没落；先做 U-B 设置六组 + 撤 /capabilities + 删 settings-running + 提示词页瘦身（不等人）。权限组先挂现有三页的合一入口占位？——不：权限组先只放现有页，等 U-E 再换。
