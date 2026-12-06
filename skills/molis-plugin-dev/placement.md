# 放在哪里：位置、关联、移动与完成提示

用户做完一件事，要知道东西存在哪里、和哪项工作有关、谁能看到、以后从哪里找回来。这些规则由系统统一说明，插件只做几件小事。需求与语义见 [specs/archive/work-placement/spec.md](../../specs/archive/work-placement/spec.md)。

## 四个概念

| 概念 | 含义 | 谁负责 |
| --- | --- | --- |
| 位置 | 对象存在哪里：**个人空间**或**某个项目**，恰好一个 | 插件按当前分区读写，个人空间的保留 ID 是 `personal`。同一个人在个人空间和项目分别启用 Cognia 或 Jelly，各有一份数据。 |
| 访问范围 | 除本人外哪些工作环境能读 | **按决定 70（跨空间极简与个人空间特例）**：普通项目空间默认互相隔离、不跨空间使用（由该项目的助理、工作流与同域已启用插件按 `scope_default` 使用）；**个人空间（`personal`）是唯一特殊空间**，默认仍不跨空间，需在个人空间「空间配置」打开跨空间开关并勾选允许使用的空间（统一落入 `UnifiedPermissionService`）。旧「Home 级插件跨项目读」已随 UPP 与决定 70 退役。 |
| 关联 | 和哪项工作有关（用于项目、Goal 资料、来自哪里） | 系统放置服务（关系写在它自己的 Context Ledger）；Goal 资料由 Goals 的输入绑定记 |
| 入口 | 从哪里能打开 | 插件目录、项目首页“关联资料”、Goal“资料”、搜索、完成提示；入口不代表归属 |

移动（同一 id、关联都在）、复制（新对象记“复制自”）、转成（交给另一个插件做成新对象记“来自”）、固定版本（Artifacts 里不再变的一版）、关联（不改位置）是五种不同操作，界面名称要照实写。

## 插件要做的事

1. **对象读取**：界面上展示的每种对象都有 `*.subject.read`（见 [continuity.md](continuity.md)），带 `open: { surface, id }`；不存在时抛 `<plugin>.not_found`。放置服务靠它判断对象在不在、叫什么、在哪打开。
2. **能移动、复制的对象，声明放置零件**（只对 `user`）。分区插件（每个分区一份库，如 Pages、PPT、Form、Dataset、灵光）的实例碰不到别的分区的库，所以由放置服务来搬：插件只给三个零件，读出、放入、移走：

   ```ts
   // 内置插件从 contracts 引入；第三方插件从 Plugin SDK（@molis-ai/molis-work-plugin-sdk）引入同名导出
   import { defineObjectExportAction, defineObjectPutAction, defineObjectRemoveAction, sameCarriedRecord } from "@molis-ai/molis-work-contracts/platform/actions";
   placementExport: defineObjectExportAction("pages.placement.export", 1, ["pages_document"], "文档", ["pages:read"]),
   placementPut: defineObjectPutAction("pages.placement.put", 1, ["pages_document"], "文档", ["pages:read", "pages:write"]),
   placementRemove: defineObjectRemoveAction("pages.placement.remove", 1, ["pages_document"], "文档", ["pages:read", "pages:write"]),
   // export：在本分区把这一份读成自带全部内容的记录（含 revision）；put：在目标分区写下，移动用原 id、复制用新 id，
   // 同一 request_id 得到同一份，已在的只认 sameCarriedRecord 的原样重放；remove：只在它还是被带走的那个 revision 时去掉原件。
   ```

   界面的「移到…」「复制到…」按这三个零件点亮（`horizontal/placement` 的 `placementTools`）。移动时放掉只在原分区有意义的东西（文件夹、原项目里的 Goal 挂接、固定版本编号），有进行中的发布就拒绝。不能移动的对象（绑定外部服务、跨库）不声明，界面会写“不能移动”。每个零件在 `action-text.ts` 里有自己的标题与说明键（`<插件>.cap.placement-export|put|remove.*`）。

   不是分区插件、一个实例就能改到两个分区的对象，仍可用整件的 `defineObjectMoveAction` / `defineObjectCopyAction` 配 `bindObjectMoveHandler` / `bindObjectCopyHandler`。

   *（决定 70 / `110-1` 提示：全部有状态插件统一采用独立分区库并按上述三零件 `export`/`put`/`remove` 经流式复制搬运，不再新建旧 `"home"` 作用域的 `defineObjectMoveAction(..., "home")` 双轨路径，亦取消平台 `50K` 越权长度顶。）*
3. **能接收内容的插件，做成工作流内容站**（`defineWorkflowContentActions`，含 `receive`、需要时 `create`）：灵光“转成文档”、问卷“存成数据表”、Goal“新建演示稿”都走它；同一次交付只建一个对象（用输入里的 `request_id`：由调用的入口给，同一个请求号建同一个对象、重发时返回它；谁交来的从调用上下文的受众读，不从输入读）。内容站的定义放进 manifest 的 `actions`，处理器单独导出（`create<Plugin>ContentHandlers`），由 Host 与插件动作处理器合并注册；不要塞进 `create<Plugin>ActionHandlers`，否则只按 `<plugin>Actions` 注册的调用方会报“处理器未声明”。
4. **页面声明当前对象**：插件根元素写 `data-assistant-context`（`object: { kind, id, version, title }`、`unsaved`），并在标题行留一个位置槽：

   ```html
   <span data-placement-slot data-placement-saved="off"></span>   <!-- 自己已显示保存状态时加 saved=off -->
   <span data-placement-slot></span>                              <!-- Cognia、Jelly 等分区插件使用当前位置 -->
   <p data-placement-target></p>                                  <!-- 新建入口旁：工作台填成“新建内容存到 …” -->
   ```

   不要再写“内容属于当前项目”这类固定文字；位置由工作台按真实位置填。
5. **完成时报告结果**：新建、导入、生成、存固定版本、导出后发一个事件，工作台显示“做成了什么、存在哪里、下一步”：

   ```js
   window.dispatchEvent(new CustomEvent("molis:placement-result", { detail: {
     verb: "created" /* imported | generated | versioned | exported | printed */, title, object: { kind, id },
     note /* 可选 */, file: { name, format } /* 导出时 */ } }));
   ```

   `data-assistant-context` 只描述屏幕上正在看的对象；工作台把插件收回列表时会去掉其中的 `object`，插件再次打开对象时重新写入即可。

   请求共用对话框：`molis:placement-request`（`{ action: "use-in-project" | "move" | "copy", object }`）；把内容交给别的插件：`molis:placement-convert`（`{ source, station | goal: true, payload?, note? }`）。监听 `molis:placement-changed`（`{ mode, from, to }`），涉及自己的对象种类时重读列表，移走的对象关掉编辑器。

## 不要做的

- 不要在插件里自己记“用于哪个项目”“复制自哪里”：关系由放置服务记，内容总向所有者读。
- 不要把“存成 Artifact”“标记已发布”这类内部动作写成交付：写清结果去了哪里、别人能不能用（例如“存为固定版本”“开始收集（在这台电脑上）”）。
- 不要未经确认改变访问范围：移动、用于项目只对本机用户开放，助理只能读描述。

## 样例与验证

- 样例：Pages（导出 Markdown/网页/打印）、PPT（放映、导出 PPTX、接收大纲）、问卷（收集、填写页文件、导入答卷、存成数据表）、数据表（接收 CSV）、灵光（转成文档、建成 Goal）。平台置物架也区分「用于本项目」与「存一份固定版本」。
- 测试：`tests/work-placement.test.ts`。

## Attachment candidates and resume progress

Implement the candidates role with the subject, an optional cursor and an optional positive `page_size`. Return `{items, next_cursor}`. Each item contains the target subject and its current attachment state. Use a unique ordering key, including the subject ID as a tie breaker. For lists already held in memory the SDK provides `pageByKey(records, request, defaultSize, key, pageCaller(caller), [collection, subject.kind, subject.id])`. A storage-backed action can issue an ordered range query with the same public result.

For a resume summary, compute focus, suggestions and progress totals over the complete collection. Return only the requested progress items in `progress.items` and include `progress.next_cursor`. A caller showing just focus and suggestions needs a single read. A caller listing all progress must continue until the cursor is null.
