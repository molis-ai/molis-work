# C 线 C4 待办（12-05，C 线自记）

来源：统筹 12-05，#2662 安全评审的跟进项（非阻断）。

## record_kinds 路由限定本插件

规则：外壳按 `record_kinds` 路由 `open-record` 时，只匹配**提供该记录的插件**（命中的 provider `plugin_uuid`）自己的视图。不能只按 kind 字符串匹配，否则别的插件声明同名 kind 就能抢走打开请求。

C4 要改三处说明（用 #2662 合入后的行号）：
- `packages/contracts/src/platform/ui-views.ts:43-47`（`record_kinds` 注释）
- `packages/contracts/src/platform/ui.ts:557-567`（`OpenRecordRequest` / `onOpenRecord` 注释）
- `specs/slimming-and-unified-permissions/s22-manifest-protocol-design.md:241`（§3.6 外壳规则）

测试：统筹让 U5 在外壳接线时补。

## 其余 C4 内容

见 `s-native-ext-plan.md` 末尾的分工与统筹裁定。
