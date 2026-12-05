# ⑧ 密钥死绑 `base_url.origin`：已做（A 线，12-04，第 108 条）

**状态：已做**，提交 a30cea19b6，叠在 #2615（`a-line/113-batch-after-d16`）上。照第 108 条实现：本人在设置页改地址时，已存密钥可取列表、检查、保存后改钉；别的供应商或插件绑定在用就拒；无控制令牌 403；换账号仍拒（connection-switch :93/:235 不动）；`assertTarget` 不变。新 S 行 `S-model-key-follows`，五条 S 用例在 `tests/security-invariants-model-key-follows.test.ts`。PR 正文第 4 节与「单列」写了由拒变放与依据。

下面是开工前写的方向稿，留作记录。

## 现在的三处拒绝

- `apps/local-host/src/model-provider-list.ts:49`：设置页「获取模型列表」用已存连接，表单地址的 origin 和连接钉住的不同，就拒绝（`connection-bound-pinned-reach-origin-create-new-connection`）。
- `apps/local-host/src/model-provider-setup.ts:111`：保存前检查，情况同上。提交时 `store.assertTarget(...)`（`:175`、`:182`）没钉过的就钉上，钉过别处的就拒绝。
- `apps/local-host/src/model-provider-switch.ts`：换账号时，目标连接钉住的 origin 和模型配置地址不同，就得到 `model_provider.origin_mismatch`。
  - 覆盖它的用例：`tests/security-invariants-connection-switch.test.ts:93`、`:235`，`tests/connector-replacement.test.ts:11-13`。

`assertTarget` 是公共的钉地址原语，还被下面这些用到：

- MCP bearer（`agent-connector-ports.ts`）
- 连接器激活（`connector-activation.ts`）
- 图片生成（`plugin-image-generation-service.ts`）
- 插件连接卡：S-plugin-connection-card ASC-68「卡上存的密钥只发往卡上显示的 origin」

## 建议方向（只对模型配置，本人亲手改地址才放开）

1. 新增一个只供本人入口用的原语 `store.retarget(connection_id, service_id, base_url)`。`assertTarget` 不变，所以 MCP、图片、连接卡的钉死语义都不动。
2. 设置页的三个入口改成这样。它们是本机可信 UI，走的是本人路由，不是 AI、插件或委托调用：
   - **获取模型列表、保存前检查**：本人在表单里改了地址，就可以用已存密钥去试新地址（只读，不改钉）。
   - **保存提交**：本人改了地址并保存，连接改钉到新 origin。如果这个连接还被别的模型配置或插件槽用着（`pluginBindings`、其他 `credential_ref`），就**不改钉**，照旧拒绝，并提示「新建连接」。这样不会把别处的密钥悄悄带到新地址。
   - **换账号**（`models.connection.switch`，动作、home 作用域）：要不要放开待定。它不是「改地址」，是把另一个账号的密钥接到这个地址。建议**保持拒绝**，S 用例不动。
3. 判断「本人」：HTTP 设置路由本来就只给本人用。如果改成走动作，用 `isDirectHuman(caller)`，不从输入读。

## 需要拍板

- **P**：`retarget` 只给本人入口用，「被别处共用就不改钉」这条守卫够不够，C-02 方面有没有问题。
- **统筹 / 用户**：这是「由拒变放」。下面两条 S 编号用例只有在放开换账号时才会改；按上面的建议换账号不放开，这两条用例不动。
  - `security-invariants-connection-switch:93`
  - `security-invariants-connection-switch:235`
  - 另外，「获取模型列表」和「保存」由拒变放，要新增 S 用例，断言「非本人、共用连接仍拒」。
- 定了以后，A 线单开一片做（波 3）。
