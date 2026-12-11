# 受控SDK结构化周报 · 阅读底稿

# 受控 Prologue SDK 的结构化结果与 Work 作者合同

受检 Work 固定提交 `30d83bb6d8d9f54885dd7d20f3117787511968e1`。受控归档为 `vendor/prologue-sdk/prologue-sdk-0.1.0-rc.4.tgz`，来源提交 `8c2d29367760b31708682413b6dcdaffba5e6541`。这里的行号从实际发布归档解出读取，不以历史 README 中同名旧包代替。归档内 `package/dist/model/core/structured.js` 全部 204 行已逐段阅读，10,037 字节的 SHA-256 为 `f310340a1aa2d965bca00a3d27648d2724315c7b593d1190c43f4ab7969a4479`。这是外部实现的一项核验，未将整个受控包内文件计作项目自有手写代码通读。

## P2　符合合同的对象枚举在正式 Host 校验端被拒绝

插件请求一份周报排版，允许的选项是一个具有字段 `style` 的对象。提交的 schema 允许 `{"style":"bullets"}`，结果恰好也是这个对象。Host 保留答复原文，给 `json_invalid: true`，没有可采用的 `value`。把同一选择改为标量枚举 `["bullets"]`，答复值顺利读出。回复一个未列入枚举的标量则按预期报不符合。

[packages/contracts/src/platform/plugin-model.ts:25–27,41–47](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/packages/contracts/src/platform/plugin-model.ts#L25) 对模型输出承诺标准 JSON Schema，[packages/plugin-runtime/src/model-service.ts:207–229](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/packages/plugin-runtime/src/model-service.ts#L207) 接纳并复制普通 schema 对象。正式 Host 在 [apps/local-host/src/plugin-model-service.ts:79–93,111](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/apps/local-host/src/plugin-model-service.ts#L79) 走 local 模式，注入文本与配置模型共用 Prologue 校验。归档的 `package/dist/model/core/structured.js:39–45` 用 `schema.enum.includes(value)` 判断成员；结果经 JSON 解码，非标量与 schema 中枚举对象不共享 JS 引用。单次工具交答案的 `checkDeclaredToolCalls` 在同文件 157–166 行也调用 `validateAgainst`，存在相同的值比较；未据此宣称已用真实模型重现该路径。[horizontal/agent-host/src/inference.ts:4](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/horizontal/agent-host/src/inference.ts#L4) 是本仓调用受控版本的导出。

修复位置是上游结构化值的枚举比较，按 JSON 结构值判等并覆盖数组、对象键顺序、标量和真正不匹配的回复，保留原模型答复及结构化错误。Work 接收已批准的新上游版本后，使用同一份正常 schema 复验注入模型及配置模型两条路径，再验工具参数。当前不需要改变发布制度或直接修改 vendor。作者手册的单次结构化调用章节可以附一个嵌套枚举样例，用来验证正式 SDK 对合同的兑现。

用实际 `createPluginModelPort`、已登记的合成插件指令及真实归档校验器复核。替身只提供周报答复，未运行模型、未发起外部请求。仓内“output schema: the model …”对照验证必填 title、不同字段、夹杂额外文案与保留原答复。它能区分这几项，不能发现对象枚举的问题。已有测试位置 [tests/plugin-model-service.test.ts:601–617](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/tests/plugin-model-service.test.ts#L601)。另一个走配置模型与回环服务的仓内测试位于 619–644 行，本次没有以对象枚举输入执行。

材料与工具的其他边界：归档的 `package/dist/agent/core/agent-materials.js:14–32,73–92` 读取、分片和返回原件的字节限额与页序不同于字段 schema；`package/dist/tool/core/args-schema.js:43–88` 依据声明规整普通工具参数。已检索各自接入，未据此给所有外部工具或所有模型协议判定合规。
