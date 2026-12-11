# Feed 源码核查

固定提交 `30d83bb6d8d9f54885dd7d20f3117787511968e1`。下列相对路径省略 `plugins/native/feed/`，除非显式标注 `tests/` 或 `packages/`。均从普通功能入口推导。八项结论附隔离工程复现，另有两项静态对照。没有运行全量套件或真实设备、外部提供方、跨设备同步及模型；对外部实际影响的断言止于已验证边界。

## 1. P1 添加曾经用过的 RSS 地址，会覆盖正在使用的另一个订阅

`src/source-service.ts:30–66,150–171` 的 register 按初始 URL 指纹生成稳定 source ID，update 允许在同一个 ID 把地址从 A 改成 B。再添加 A 时，旧 ID 下是活跃的 B；register 按当前指纹查不到 A，就以旧 ID、默认名称和手动计划 upsert。`src/store/sources.ts:157–185` 按 source_id 更新同一行。浏览器确实提供来源地址编辑与添加两条路径，`src/ui.ts:470,512`。正常单纯重复添加 A 会返回 registered=false，编辑 B 不改 ID；问题只在后续重新添加旧地址时出现。测试断言保存后读取的 SQLite 来源仍是同一 ID，地址退回 A，自定义名称变回 A，原定时计划变为 manual，调用却返回 registered=true。此前采集消息、规则或运行仍绑定该稳定 ID；未实测真实外部订阅。优先保护活跃 ID，再按新的订阅身份创建，保留正常幂等和明确删除后的恢复语义。R4、R5。

## 2. P2 含判断能力的捕捉规则无法通过个人规则同步

`src/out-rules.ts` 的 FeedOutRuleStore 创建带 `{capability_id,provider_id?}` 的合法规则，`src/rule-actions.ts` 和 `src/scenes.ts:28` 使用同一引用。`src/replication.ts:37–43` 的 validateRule 一方面禁止这两个键以外的键，另一方面强制 version 为正整数，任何非空判断引用都无法通过。`src/replication.ts:68,87` 的读与应用均调用该校验。实际 SQLite 中写入关键词规则与判断规则，关键词可以读为同步资产，判断规则抛 feed.sync_invalid。`tests/feed-rule-replication.test.ts` 的 round-trip 用关键词，无法覆盖这个分支。应从现行 ActionReference 契约派生校验，并断言两种合法规则的读/应用。R4、R5。

## 3. P2 研究库采集成功，产物却不满足 Feed 内容副本规范

`src/source-request.ts:29–38` 允许添加研究库；`syncResearchLibrary` 在 `src/research-library-sync.ts:65–78` 对正常条目写入 body、preview 和 `content_ref=research:<entry.id>`，同时设置 content_available=false。Feed 副本 `src/store/items/replication.ts:7,21,38–39` 却收集所有非空引用并只允许 evidence/sha256 内容地址。`packages/storage/src/project-replica.ts:75–86` 在目标侧校验时执行插件定义。使用生产注册和导入，仅替换远端仓库读取，条目与材料落 SQLite 后收据是 completed；从 SQL 选取该来源一条消息及其一条材料送进生产校验，得到 feed.request_invalid，去掉该引用的对照通过。可确定合法导入无法通过校验，共享/恢复受影响的准确范围取决于该批资产怎样组装；没有验证全设备的发送或接收。应在写入引用与复制协议间选定一个明确契约。R4、R5。

## 4. P2 写作读取公开来源时，已经取回的全文被短预览遮住

`src/source-sync.ts:172–194` 写入公开材料时将预览的前 1,600 单位放在 item.body，原文单独保存在 material 的 evidence 引用；`src/plugin.ts:99–106` 可读回原文填入 material.content。`src/inbox-actions.ts:109` 的 feed.items.material 却先取非空 item.body，`src/content-actions.ts:28,57` 和 `src/work-events.ts:41` 同样排序。产品文案承诺 material“读取……最新消息原文”；对照 `src/ui.ts:397–399` 文章详情能另行展开留存原文，`src/scenes.ts:50` 的捕捉上下文也可包含材料内容。用普通 SQLite 文章、4 字预览及返回 2,486 字材料的 hydrate，生产 material handler 返回 4 字且没有末尾标记。`tests/feed-inbox-actions.test.ts:102` 验证正文存在、授权和并发变化，但它的 body 本就是真实正文。此次样例没有调用实物解密、外网拉取或模型。建议仅对来源协议声明为预览的 body 优先用完整材料，保留手写/工作流消息自身的主正文。R2、R4。

## 5. P2 正常工作流入箱被记为网页用户所为

`src/item-actions.ts:17,86` 允许 user、workflow、agent、mcp 调 feed.items.inbox，却把恒定 web_user 交给 admitToInbox。`src/inbox-admission.ts:9` 持久化成 detail.added_by。对照 `src/inbox-actions.ts:77–78,128` 的 feed.items.admit 根据可信 delegated_audience/audience 填写。真实 handler 使用 workflow 调用、用 SQLite 读回第一条 entry 的 added_by 为 web_user，另一条调用 admit 为 workflow。两个入口均能有效入箱，此处影响入箱来源而非入箱权限。应复用同一来源推导并比较不同 audience 的持久化结果。R4、R5。

## 6. P2 带时区的合法时间戳会打乱最新排序和起点筛选

`src/application.ts:199` 转交原始 occurredAt，`src/store/items/ingest.ts:41–44,82–90` 的 source_updated_at 以传入字符串存储。`src/store/items/page.ts:15,24–31` 直接用文本进行 since、时间排序和游标比较。普通入口如 `src/research-library-sync.ts:73` 接受 published_at。以同一天 11:00+08:00（UTC 03:00）和 05:00Z 两条普通消息为例，SQLite newest 先返回前者；since=04:00Z 返回两条，实际只有后者符合。相同规范 UTC 文本和同时间用 item_id 作次级序都不构成此错。未观察数据供应方实际使用非 UTC 的频率。建议把表示同一瞬间的值统一再排序，保留游标/过滤口径一致。R4、R5。

## 7. P2 RSS 名字含 Gmail，就会从 RSS 类型筛选里消失

`src/store/items/page.ts:16–19` 的 provider SQL 和 `src/stage-ui.ts:215–221` 的展示同时在 source_kind、消息 kind 和用户可编辑来源名称的拼接文本中找 github/mail/rss 等。命中先后决定分类。`src/ui.ts:329–336` 提供类型筛选。把自定义 RSS 改名“Gmail 每周读书”后收一条文章，实际 SQLite 读取证明 source.kind=custom_rss，RSS 筛选返回 0、Gmail 返回 1。来源的规范 kind 依然正确；问题在消费端把展示文字提升成身份依据。建议读取规范化来源类型/注册信息并让 Stage 和 SQL 使用同一映射。R4、R5、决定 90。

## 8. P2 到期拉取返回明确失败，时钟仍累加为完成

`src/source-sync.ts:159,242–259` 将 failed、reconciliation_required 等作为可正常返回的 terminal outcome 持久化。`src/source-scheduler.ts:66–72` 只看 dispatch 是否抛错：正常 resolve 后重新校验来源并加 completed。生产 UI 的 `src/browser/sources.ts:28` 按收据区别失败，二者口径不一致。实际 scheduler.tick 对一条已到期的 SQLite 来源执行，替身返回合法的失败形状，统计 due=1、completed=1、failed=0、skipped=0。抛异常路径另有 failed 分支，本验证没有模拟联网。应按 dispatch 产出的 receipt 统计；沿用现有重试、权限复核和下一次调度语义。R4、R5。

## 9. P2 来源规则的“处理已有消息”只会看全部来源的第一页

`src/ui.ts:559` 把按钮置于具体来源规则下，承诺处理该来源最近 20 条。实际 `src/browser/rule-authoring.ts:108` 请求不带过滤器的 /snapshot，只在返回后才按 source_id 筛选和取 20；`src/route-handlers.ts:16–22` 跟随请求页参数，`src/contract/feed-page.ts:4` 初始页大小为 200。若其他订阅有 200 条较新的消息，目标来源有 20 条较早的旧消息，按钮会提示“请先拉取来源内容”；若有部分目标消息落在第一页，按钮会少处理剩余的。Feed owner 已有 source_id 选择，关键词预览规则属于另一入口。本条为源码和契约事实，未启动浏览器。应先把来源交给 owner 过滤，再取该来源的 20 条。R2、R4。

## 10. P3 来源说明承诺错过会补拉一次，调度器会直接跳过

`src/ui.ts:589` 的来源详情时间表读取 `feed.ui.local-service-runs-schedule-after-restart-sleep-catches`，三语都写“重启或休眠错过时只补拉一次”。`src/source-scheduler.ts:44–53` 对已经错过宽限的来源只推进计划并增加 skipped；`src/missed-pulls.ts:33,46` 不提供补拉队列，决定接口返回 gone。UI 新版紧凑设置说明与该旧详情表面不同，不能由此推断所有人都看见这句；同一三语目录的 run 决定能力说明仍承诺允许选择补拉。按已记载的“不补”决定校准公开文案。R4、R6。

## 覆盖与反证

- 权限和作用域。Feed 内容与来源分属项目；production attention 端口限定 owner。跨插件动作保留调用权，采集、删除/持有、来源修改与中途撤销有独立复核。并发与取消的强反证包括 `src/source-sync-guard.ts` 的持久状态检查、`src/research-library-sync.ts:40,59–64` 的 commit 内检查、`src/source-scheduler.ts:86–97` 的写前检查和等待所有 dispatch 收束。该轮没有新证据说明这些检查可跳过。
- R1/R4/R5 在提供方类型、真实写入方、引用持久格式上暴露具体失配。R2 覆盖列表、完整材料和模型/预览样本预算。R3 的 `src/information-plan.ts` 与 `src/scene-runtime.ts` 将模型结构化输出和授权选项分开校验；没有调用真实模型，也未据此评价生成质量。R6 三语检查包含表单、故障、计划、收据、操作主题和插值；R7 只核对本次涉及文件，不对整仓环境变量注入作结论。R8 分别判断纯 UI 预览数量、网络拉取上界与会阻断全部来源内容的截断；未把常数一律当作缺陷。
- 决定 90 在第 7 项有具体反例。决定 91 允许去掉本人输入首尾不可见空白。信息计划 input.prompt.trim() 属于此例外；来源注册单存 feed_url_input 与解析地址，研究库单存 repository_input 与解析地址。本次没有把第三方公开材料的预览问题算成本人输入被改写。未发现本轮范围中需要还原原始外部命令或实际调用模型才能证明的结论。

## 隔离验证

使用固定 worktree 内程序、临时 SQLite 和隔离 Home。研究库 read、正文 hydrate 与失败态 dispatch 是本地替身。所有其他被断言的读写/选择均直接调生产实现，无外部连接。前五条样例和三条新增样例在同一次运行退出 0。用于导入研究库和筛选的示例域名均不访问。脚本中的断言刻意断言已经观察到的故障，不可直接用作修复后的回归期望。

```sh
bash <TMPDIR>/mwa-rootcasesfinish-run.sh --import tsx --input-type=module - <<'JS'
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { feedRuleCollection } from './plugins/native/feed/src/replication.ts';
import { FEED_OUT_RULES_SCHEMA_SQL, FeedOutRuleStore } from './plugins/native/feed/src/out-rules.ts';
import { LocalProjectDatabase, seedDemoBoard } from '@molis-ai/molis-work-app-local-host';
import { createDemoFeedSourceService } from './tests/fixtures/feed-assembly.ts';
import { createFeedItemHandlers } from './plugins/native/feed/src/item-actions.ts';
import { createFeedInboxHandlers } from './plugins/native/feed/src/inbox-actions.ts';
import { feedPageSelection } from './plugins/native/feed/src/store/items/page.ts';
import { join } from 'node:path';

const board = 'test-feed77', path = join(process.env.MOLIS_WORK_HOME,'feed77.db');
seedDemoBoard(path,board); const db = new LocalProjectDatabase(path);
const service = createDemoFeedSourceService(db.db,board), feed = service.feed;
const A = 'https://feed-a.example.org/atom.xml', B = 'https://feed-b.example.org/rss.xml';
const add = () => service.register({kind:'custom_rss', feed_url:A, name:'A'});
const initial=add(); assert.equal(add().registered,false);
const former=service.update(initial.source.source_id,{feed_url:B,name:'B 已命名'});
service.configureSchedule(former.source_id,{mode:'interval',enabled:true,interval_minutes:60});
const reregister=add(), current=feed.sources.get(board,former.source_id);
console.log('重新添加 A',JSON.stringify({same:reregister.source.source_id===former.source_id,registered:reregister.registered,address:current.config.feed_url,name:current.name,schedule:current.schedule}));
assert.equal(current.config.feed_url,A);assert.equal(current.schedule.mode,'manual');

const full='正文段落'.repeat(620)+'结尾依据77', short='预览条目';
const material = {material_id:'material77', canonical_url:A,title:'文章',source_name:'来源',published_at:null,preview:short,content_hash:null,content_ref:null,content_available:true,content_type:'text/plain',character_count:full.length,captured_at:null,provenance:{}};
const item=feed.ingestItem({source:current,externalId:'article-a',title:'文章 A',summary:short,body:short,material,occurredAt:new Date().toISOString(),attention:false}).item;
const caller={audience:'workflow',actor_id:'workflow-test',project_id:board,permissions:[],current_action:{capability_id:'feed.items.inbox',provider_id:'04e96c4f-993a-405f-8b01-d65d1b47ef51'},beforeEffect:async()=>{}};
const bound=createFeedItemHandlers(feed,board,{inboxActive:()=>false});
await bound.find(h=>h.capability_id==='feed.items.inbox').handle(caller,{item_id:item.item_id});
const entry=feed.listInboxEntries(board).find(e=>e.subject_id===item.item_id);
console.log('工作流加入 Inbox',JSON.stringify({actor:caller.audience,added_by:entry.detail.added_by}));assert.equal(entry.detail.added_by,'web_user');
const second=feed.ingestItem({source:current,externalId:'article-b',title:'文章 B',summary:'b',occurredAt:new Date().toISOString(),attention:false}).item;
const hydrate=async item=>({...item,materials:item.materials.map(m=>({...m,content:full}))});
const inbox=createFeedInboxHandlers(feed,board,{hydrate,authorize:async()=>({authorized:true})});
await inbox.find(h=>h.capability_id==='feed.items.admit').handle({...caller,current_action:{...caller.current_action,capability_id:'feed.items.admit'}},{item_id:second.item_id});
assert.equal(feed.listInboxEntries(board).find(e=>e.subject_id===second.item_id).detail.added_by,'workflow');
const mat=await inbox.find(h=>h.capability_id==='feed.items.material').handle(caller,{item_id:item.item_id});
console.log('Inbox 材料',JSON.stringify({decrypted:full.length,returned:mat.body.length,tail:mat.body.endsWith('结尾依据77')}));assert.equal(mat.body,short);

const sq=new DatabaseSync(':memory:');sq.exec(FEED_OUT_RULES_SCHEMA_SQL);const sql={get:(q,...x)=>sq.prepare(q).get(...x),run:(q,...x)=>sq.prepare(q).run(...x),all:(q,...x)=>sq.prepare(q).all(...x)};
const coll=feedRuleCollection(board).create(sq,{spaceId:'iso',project:()=>({title:'one'}),canUploadProject:()=>true,authorize:()=>{}});const rules=new FeedOutRuleStore(sql);
const first=rules.create(board,{name:'关键词',match:{contains:'上线'}}),judged=rules.create(board,{name:'有判断',match:{contains:'上线'},judgment:{capability_id:'customer.classify',provider_id:'fixture'}});
const key=r=>JSON.stringify([board,'feed_rule',r.rule_id]);
assert.ok(coll.read(key(first)));let err;try{coll.read(key(judged));}catch(e){err=e.code}assert.equal(err,'feed.sync_invalid');
console.log('捕捉规则同步',JSON.stringify({plain:true,judged:err}));

const before='2026-12-10T11:00:00+08:00',after='2026-12-10T05:00:00Z';
for(const [idx,stamp] of [before,after].entries()) feed.ingestItem({source:current,externalId:'clock'+idx,title:'clock'+idx,summary:'',occurredAt:stamp,attention:false});
const page=feed.reads.page(board,{source_id:current.source_id,limit:10,offset:0,sort:'newest',search:'clock'}).map(i=>i.title);
const since=feed.reads.page(board,{source_id:current.source_id,limit:10,offset:0,search:'clock',since:'2026-12-10T04:00:00Z'}).map(i=>i.title);
console.log('两个带时区的时间',JSON.stringify({newest:page,expectedNewest:'clock1',since,expectedSince:['clock1']}));assert.deepEqual(page,['clock0','clock1']);assert.ok(since.includes('clock0'));

const renamed=service.update(current.source_id,{name:'Gmail 每周读书'});
const labeled=feed.ingestItem({source:renamed,externalId:'rss-label',title:'仅一篇',summary:'',occurredAt:after,attention:false}).item;
const filterCount=(provider)=>feed.reads.page(board,{item_id:labeled.item_id,provider,limit:5,offset:0}).length;
assert.equal(filterCount('rss'),0);assert.equal(filterCount('gmail'),1);console.log('按提供方筛选',JSON.stringify({source_kind:renamed.kind,rss:filterCount('rss'),gmail:filterCount('gmail')}));
const { syncResearchLibrary }=await import('./plugins/native/feed/src/research-library-sync.ts');const { feedContentReplicationDefinition }=await import('./plugins/native/feed/src/store/items/replication.ts');
const rs=service.register({kind:'research_library',repository:'sample/research',research_source:'science'}).source;
const result=await syncResearchLibrary({feed,commit:async f=>f(),read:async()=>({revision:'fixture',entries:[{id:'p0001',title:'条目',summary:'摘要',body:'研究原文',url:'https://example.org/p',published_at:after,tags:[],provenance:{manifest_sha256:'b'.repeat(64)}}]})},rs,{idempotencyKey:'research77'});
assert.equal(result.run.outcome,'completed');const readSql=new DatabaseSync(path);const rep=feedContentReplicationDefinition();
const rows=Object.fromEntries(rep.tables.map(t=>[t.name,readSql.prepare('select '+t.columns.join(',')+' from '+t.name).all()]));
const researchRows={...rows,feed_items:rows.feed_items.filter(x=>x.source_id===rs.source_id),feed_materials:rows.feed_materials.filter(x=>x.content_ref==='research:p0001'),feed_item_events:[]};assert.equal(researchRows.feed_items.length,1);assert.equal(researchRows.feed_materials.length,1);
let fail;try{rep.validate(researchRows)}catch(e){fail=e.code}
const sample={...researchRows,feed_materials:researchRows.feed_materials.map(x=>({...x,content_ref:null}))};rep.validate(sample);
console.log('拉取研究库后校验',JSON.stringify({outcome:result.run.outcome,refs:rep.contentRefs(researchRows),error:fail}));assert.equal(fail,'feed.request_invalid');readSql.close();
const {FeedSourceScheduler}=await import('./plugins/native/feed/src/source-scheduler.ts');
const planned=service.configureSchedule(renamed.source_id,{mode:'interval',enabled:true,interval_minutes:60});const scheduler=new FeedSourceScheduler(board,()=>service,async(source)=>({source,run:{outcome:'failed',phase:'terminal'},created:0,deduped:0,replayed:false}));const tick=await scheduler.tick(new Date(planned.schedule.next_pull_at));console.log('拉取返回失败时的时钟计数',JSON.stringify(tick));assert.equal(tick.completed,1);assert.equal(tick.failed,0);
db.close();sq.close();
JS
```

