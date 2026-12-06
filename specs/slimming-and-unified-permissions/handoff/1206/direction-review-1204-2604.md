# 方向审阅 · #2604（S3，`s-line/item20-step1-attention` @ `f726db4596`）· 12-04（要点版）

**结论：方向对，但有必须改的（2 条）。** 调用链对：条目事实在主人插件自己的库里（合同 `ATTENTION_TABLE_SQL`，SDK `attentionEntries(tx)` 写），本人的处置在平台的 `attention_dispositions`，读取只有 `apps/local-host/src/attention-reader.ts` 的 `attentionReader` 一个入口，不复制进平台表。这符合 AGENTS.md「平台产品服务不拥有业务事实」和 §5.9 第 20 项。条目同步按 Manifest `sync.collections` 声明接入，是 Opt-In 的通用协议。平台代码里没有硬编码 inbox、feed、goals，`plugin-inbox-declarations.ts` 已删。旧共享库的过渡分支写明了由「Goals 搬家」那一刀删除。

## 必须改的

1. **读取时按平台定的大小和键名静默丢掉插件的条目**
   - 现在：`packages/plugin-sdk/src/attention-entries.ts:11-21` 把原来 `entry-shape.ts` 的检查搬进了 SDK：detail 超过 4096 字节、32 个键、500 字、3 层、128 个节点，或者键名含 `title/summary/body/message/content/credential/cursor`，就算不合格。读取和同步收到的条目都过这道检查，不合格的整行跳过、不报给主人。
   - 为什么偏：§1.1 铁律 2（不干涉，禁止静默截断）、§5.7.2「业务限额主权归插件、严禁平台静默截断」。现在条目在主人自己的库里，平台在读的时候把不合格的行静默丢掉，正好落在这两条上。
   - 长期形状：读的时候只核身份与声明（种类、原因、是否指向本主人的对象、修订和状态的形状）。大小上限要么删掉，要么改成 SDK 写入端的构建期软提示，写进 `skills/molis-plugin-dev`。键名黑名单如果是为了守 C-02 或 C-05（不让条目夹带凭据或正文），请写手指明是哪一条；守不住哪一条就删。不能静默丢行：读不了的至少记一条诊断。
2. **主人能不能被读到，看的是安装记录里的授予**
   - 现在：`attention-reader.ts:54` 的 `attentionOwnersOf` 用 `record.grants.includes(PLUGIN_ATTENTION_WRITE_PERMISSION)` 判断这个插件是不是条目主人（已核实）。
   - 为什么偏：§2.4 不变量 ⓪ 授权事实只存一处。按 P3 方案，`attention:write` 是 `local_write` 类，同空间默认放行；在这里另读一份安装授予，就是权限服务之外的第二道判定。
   - 长期形状：「谁是条目主人」按 Manifest 声明（`attention` 块）来定，「现在能不能读」只问统一权限服务（含停用、撤权，守 C-09）。这一条和 #2628 第 1 条同类。

## 建议改的

- 合同里的 `attention.waiting` / `listWaiting` 能力是通用的，叫法却绑着 Inbox；**待核实** Home 页和概览的「等你处理」是否只靠主人的声明，没有认 Inbox 插件。
- 一个 PR 里混了「条目归主人」和「Inbox 条目改成复合键 `<owner_plugin_uuid>:<entry_id>`」两件事，正文请分开列出各自的改动清单。
- `reportOnce` 用模块级 `Set` 去重，没有上限，进程跑得久了会一直涨。

## 看不清、需要写手说明的

- 「读不出来的主人按 `owner_unreadable` 跳过」「自有库的主人必须有已归档的发行物才读」这两个读取前提对应哪条 C 底线；不对应的话，改成「能读就读，读不到记一条诊断」。
- 沙箱代码包的条目不跨设备同步（归 X-2a），用户在 X-2a 合入前会不会碰到。
- 主人写入后，概览是否自动标脏（走刷新主链），而不是靠调用方手动标。
- 已有安全评审清单（`1204/s-2604-fixlist-1204.md`），这里不重复安全细节。

（本文件由 Sonnet 子代理初读、方向审阅抽查核实了第 1、2 条的代码位置。）
