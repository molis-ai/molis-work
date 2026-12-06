# 方向审阅 · #2627（X-3，`x/113-x3-packages` @ `972f55b7c3`）· 12-04

**结论：方向对，但有必须改的（1 条）。** 外装包和自带插件走同一条路：删掉了 `execution === "sandbox"` 的三处分叉（`plugin-terminal-service.ts`、`plugin-local-tools-service.ts`、`plugin-declared-services.ts`）和 `refuseTerminalDeclaration`。外装包的角色说明走与自带插件相同的 `agent_prompts`，创作台构建也复制 `prompts/`。`local_access` 安装同意落在统一权限服务里（`permission-host.ts:124` 的 `recordInstalledLocalAccess`：Home 作用域、`plugin:<uuid>`、`recordActionGrant(source: "install_consent")`，只记还没有记录的那项，本人关掉的保持关闭），这正是 §3.4 第 2 条的形状。由拒变放在正文里逐条列了，依据指到 §5.9 第 69 条和决定 77。新代码里没有新的签名、发布者或信任分级分叉。

## 必须改的

1. **`terminal:run`（以及 `local-tools:read`）的安装同意没有记进统一权限服务**
   - 现在：外装包声明 `terminal:run` 后，安装单单列一行，本人同意就装上；之后能不能用，看的是安装记录里的授予（同意账本），不是权限服务里的长期授权。只有 `local:files` / `local:network` 写进了权限服务（`recordInstalledLocalAccess` 只处理这两项）。
   - 为什么偏：§3.4 第 2 条（决定 77，用户 12-01）原文：申报了 `terminal:run` 的插件，「同一句话里说明『它会在你电脑上运行命令』，同样记一条长期授权、同样可撤」；§2.4 不变量 ⓪ 授权事实只存一处。统筹对 P3 的裁定里，`local-tools:read` 也是「按 `local:` 一类只认已存允许」。照现在的做法，这两项在「权限与放行」页看不到、也撤不了，和 `local:files` 用的不是同一套。
   - 长期形状：安装确认时，`terminal:run`、`local-tools:read`（以及 P3 表里其余 `exec`/`external_send` 类服务许可）和 `local:*` 一样，写成权限服务里的长期授权（`origin: action_as_grant`，`source: install_consent`）；运行期由 #2628 的 `service:*` 判定直接读这条授权。**这一条和 #2628 第 1 条是同一件事的两半**，请统筹定由哪条线做、另一条线怎么接，别两边各写一份。

## 建议改的

- `packages/contracts/src/platform/plugin-trust.ts` 的 `PLATFORM_PERMISSION_MEANINGS_BY_LOCALE` 在合同代码里直接写了 zh/en/ja 三份句子，本 PR 又往里加了两行。按 AGENTS.md「界面文字」一节，界面短句应走 `t()` 和语言包；统筹对 E 的裁定也是「白话权限名表放 `apps/workbench`」。这次加两行可以，但 E 那一刀要把整张表搬出合同、改成词条，别再往里加。
- 签名残留：`code-package.ts` 文件头注释仍写「runs after the package's signature is verified」，代码里还有 `signedLocalePacks`；正文「留到后面」已写明随「安装号去签名」（等 #2614）删 `signature_invalid`、`publisher.key_id`、`signed_here`。建议把这两处也列进那一刀的删除清单，免得漏掉。
- `plugin-install-service.ts:72` 的 `recordLocalAccess?` 是可选端口，注释写「没有它的宿主不记」。生产宿主如果漏接，本人同意后什么都不记，运行期（113-5）就会一直拒，而且不报错。建议改成必填，测试夹具显式传入。

## 看不清、需要写手说明的

- `local_access` 运行期的拦截归 113-5，正文写了。这期间插件代码仍能直接碰文件和网络（与现在一样），属于已知的过渡，不算本 PR 的问题；建议在 113 批次页挂一句，113-5 收口时同时验证「没有授权就拦」。
- 组件板（design-system）改成「真 popover 照产品开合、只平铺没有 `popover` 属性的样本」：这是组件板的展示规则，不涉及方向；`pnpm visual:compare` 没跑，统筹审界面时一并看。
