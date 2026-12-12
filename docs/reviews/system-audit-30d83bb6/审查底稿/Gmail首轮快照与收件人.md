# Gmail首轮快照与收件人 · 阅读底稿

# Gmail 进入工作台的两条路径

固定提交 `30d83bb6d8d9f54885dd7d20f3117787511968e1`。下述 Gmail 文件相对 `plugins/official-integrations/catalog/src/services/gmail/`。生产扩展的工厂入口在 [plugins/official-integrations/catalog/src/extension-entry.ts:111–127](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/plugins/official-integrations/catalog/src/extension-entry.ts#L111)。它按来源绑定范围，经宿主账号的 request 取数据，关闭夹具模式。账号健康检查还由 `drivers.ts:10` 连到同一工厂。项目上手的邮件正文经独立的 [plugins/official-integrations/catalog/src/services/gmail/recent-mail.ts:20](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/plugins/official-integrations/catalog/src/services/gmail/recent-mail.ts#L20)，Feed 轮询经 [plugins/official-integrations/catalog/src/services/gmail/provider.ts:199](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/plugins/official-integrations/catalog/src/services/gmail/provider.ts#L199)，两者不能互为端到端验证。本批未连接真实邮件账号。

## P2　首次读取时，稳定信箱里第 26 封符合范围的邮件会被跳过

[plugins/official-integrations/catalog/src/services/gmail/history-cursor.ts:31,36](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/plugins/official-integrations/catalog/src/services/gmail/history-cursor.ts#L31) 分别给列表和详情设定 50 和 25。[plugins/official-integrations/catalog/src/services/gmail/provider-sync.ts:130–145,163](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/plugins/official-integrations/catalog/src/services/gmail/provider-sync.ts#L130) 先记账号当前水位，再从清单只选 25 个详情并把水位作为这轮结果。`fetchMessagesList:267–278` 只保存 id，忽略下一页。随后增量从所存水位向后查。26 封早已处于收件箱和未读范围，期间没有新的标签或邮件事件时，第一次生产 provider 返回前 25 封，第二次返回 0，从未请求第 26 封详情。原邮件在邮箱里仍在。手动重建仍走同一快照，稳定顺序时仍漏同一项。既有合同曾要求“有界快照”，本提交的 [specs/hardcoding-remediation/inventory.md:88](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/specs/hardcoding-remediation/inventory.md#L88) 已明确登记修订为插件自管，状态待做。

最小修复在快照进度。保留单次请求可以有界，尚有页或页内详情待取时，保存可继续读取的进度。当前增量 `consumeHistoryRecords:476–497` 已能按记录内偏移续取，这是核查后保留的设计。沿用 `tests/feed-connectors.test.ts`，两轮后对 26 个外部 id 的并集和次数做断言，再测多页和快照期间新来一封。修复既要保住初次水位之后的新事件，也要完成旧邮件的剩余读取。

## P2　收件人显示名里带一个邮箱时，普通来信的提醒会升错或降错

[plugins/official-integrations/catalog/src/services/gmail/provider-message.ts:53–64,74–90,106–113](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/plugins/official-integrations/catalog/src/services/gmail/provider-message.ts#L53) 将每个逗号或分号片段中第一个类似邮箱的文字当作邮箱地址。普通 `Reader <reader@example.test>` 会产生 `direct_recipient`。显示名换成用引号包围的旧邮箱，括号里的真实收件人保持本人，生产 provider 输出从 high 变为 medium 且无提醒。反过来，显示名是本人地址，括号里收件人是同事，测试得到 high 和同一条提醒原因。两个样本都没有星标、重要标签或自动投递头。应由邮件格式解析器提取邮箱地址，再比较结构化地址，保留星标以及自动邮件降噪规则。此处判定的是邮件协议字段，完全可以确定性处理。[tests/feed-connectors.test.ts:291–339](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/tests/feed-connectors.test.ts#L291) 的普通显示名带有星标，本批两条既有输出断言均通过；新增两个换显示名的独立期望，分别核对 priority 和 matched_by。

## P2　声明有邮件、内容类型错误的清单也会推动首轮水位

[plugins/official-integrations/catalog/src/services/gmail/provider-sync.ts:264–278](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/plugins/official-integrations/catalog/src/services/gmail/provider-sync.ts#L264) 对缺失 messages 和显式非数组 messages 同样回落为空。使用成功 HTTP 响应和正常账号，同一生产入口对合法空对象报空成功，对显式字符串也报空成功并交出水位 100。宿主若采用该成功游标，这次的失败将没有普通重试机会。未观察到真实 Google 接口曾给出这种异常形状。将显式字段类型不对归入现成的 malformed 错误，保留第三方允许省略空集合的情形；用相同 profile 分别断言缺字段、空数组、字段类型错误的结果与游标。

## P3　同一封无主题邮件的两种呈现

[plugins/official-integrations/catalog/src/services/gmail/recent-mail.ts:40](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/plugins/official-integrations/catalog/src/services/gmail/recent-mail.ts#L40) 用 `gmailSays("gmail.mail.no-subject")`，对应三种语言的 `providers/gmail/locales/*.json:23`；Feed 的 [plugins/official-integrations/catalog/src/services/gmail/provider-message.ts:49](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/plugins/official-integrations/catalog/src/services/gmail/provider-message.ts#L49) 将固定英文放进产出项目的标题，无摘要时也作摘要。生产 provider 已复验固定英文，三种翻译及其另一路消费者做了源码交叉核对。本人提供的非空 Subject 应逐字保留。无值时由 Gmail 项目生成文字，复用同一语言键或把缺省展示留给有语言上下文的边界；验收日文无主题与含标点的实际主题。另有 403 分类器先读协议 reason，未知回复落入普通失败，不从供应方文字猜流程，这项设计应保留。

## 验证边界与反证

使用受检树构建件、仓库的 connectorControl 及机器 test 槽运行 `mwa-gmailowner-check.mjs`。仅将远端 HTTP 替换成内存 Response；真实解析、选取、设定优先级、游标的生成与下次消费均未替换。同 SHA 的两个已有用例 `Gmail live adapter advances only`、`Gmail incremental sync enforces` 通过。未运行 UI 或真正将邮件写入项目。长账号可能导致游标超过 512 的怀疑已做反证：一个 254 字符账号、两个 20 位水位和页内断点组成的游标共 473 个字符，能读回为 incremental；不列为缺陷。项目上手宣称取近 20 封在历史材料已有说明，未并入首次 Feed 快照问题。Gmail 本批路径无模型调用；按 protocol reason/系统标签过滤与提示词解析是不同职责。
