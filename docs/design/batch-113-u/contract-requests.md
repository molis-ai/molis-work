# U 线给 C 线的合同请求（定样 11-29 已过用户评审）

依据：U 线定样 `.impeccable/qa/review/batch-113-u/`（「权限与放行」页、审批卡、跨空间使用），用户 11-29 的回答。格式按 contract-identity-design.md 第 7 节。

## 1. 授权记录带「来源细节」和当时的显示名
线 / 编号：U · 113-6 ①（权限与放行页），P · 113-3
类别：新增（可选字段，现有代码零改动，建议进 113-3A）
合同文件：packages/contracts/src/platform/permissions.ts
草案：
```ts
export type GrantSource =
  | "os_picker"        // 系统选择窗口里选的目录
  | "ui_toggle"        // 本人在设置里开的开关、勾的空间、切的只读/可读写
  | "install_consent"  // 安装时同意 local_access
  | "approval_card"    // 审批卡里点「允许（长期有效）」/「不允许」
  | "task_created";    // 新建定时任务/工作流时随之落的授权
export interface PermissionGrantRecord {
  // …现有字段
  readonly source?: GrantSource;
  /** 落账当时对象的显示名，原对象不在后照常显示（对应 11-29「资产只存引用」裁决） */
  readonly subjectLabel?: TextRef;
}
```
为什么：页面「来源」一栏要分「你亲手设置 / 安装时同意 / 点了『允许』」。现在 `GrantOrigin` 只有 `action_as_grant` 和 `explicit_grant` 两个值，「安装时同意」和「点了允许」都是 explicit_grant，分不出来。插件卸载后授权保留，页面要显示「原对象已不在」，需要当时的名字。
消费者与时间：P 线写入、U 线读取；波 3。

## 2. 列出授权
类别：新增（接口方法）
合同文件：同上，`UnifiedPermissionService`
草案：
```ts
listGrants(query: {
  readonly scopeKey?: PermissionScopeKey;
  readonly subjectKey?: string;
  readonly capabilityPrefix?: string; // 如 "space:use:" 给跨空间清单用
  readonly effect?: "allow" | "deny";
}, page?: PageRequest): Promise<Page<PermissionGrantRecord>>;
```
为什么：「权限与放行」页和「空间配置 › 跨空间使用」都要列出现有授权；现在接口里只有 check / recordGrant / revoke，没有读列表的方法。
消费者与时间：U 线；波 3。

## 3. 删掉 `PermissionDecision.prompt.batchable`
类别：删除（113-3A 还没落，直接不加即可）
为什么：用户 11-29 定：AI 连着要做几件需要同意的事时，一件一张卡、逐件按，不做「全部允许」。`batchable` 没有消费者，按零死代码不该进合同。总规范 §2.4 同步删。

## 4.（给 X 线，波 3）安装预览的身份撞车
插件安装预览结果加 `identity_collision?: { readonly existing_plugin_uuid: PluginUuid; readonly existing_name: TextRef; readonly same_content: boolean }`。`same_content` 为 true 时不问，直接重装；为 false 时安装单顶部写「这会替换已有的『X』，并沿用它的数据和授权」，按钮变「替换」。
