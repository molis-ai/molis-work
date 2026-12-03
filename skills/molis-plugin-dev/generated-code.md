# 生成插件：代码怎么写（代码 Agent 的标准）

界面短句按 [文字与外观](text-and-appearance.md) 写稳定键与独立语言包（支持 `zh`/`en`/`ja` 及 N 语种扩展；禁写二元语言分支或按译文做判断）；用户内容保留原文。长内容跟随平台给的本轮语言，操作和提示词不另猜语言。错误统一抛出带合同 `code` 的结构化错误，由平台出口按当前语言转译，不在业务里硬编码多语种或暴露内部字段/栈信息。

一个生成插件与官方插件完全同构，后端跑在统一隔离的扩展宿主进程（ExtensionHost）里，界面跑在按需懒加载 `srcdoc` iframe 中。在 Plugin Studio（特化 Coding Agent）模式下，你在独立工作区编写标准插件代码，并利用隔离测试沙箱（临时分库 + `ExtensionHost` + 实时预览）自主构建与验证；用户可在 **Advanced Settings** 中自由调整开发标准并注入你的系统提示词，平台恪守**不干涉原则**（不以非安全审美/格式锁死构建或安装，插件也不替用户做判断）。若当前运行在旧操作切片模式下，按任务中的合同与可写范围完成当前操作。

## 构建目录里有什么

`contract.json`、`manifest.json`、`package.json`、`src/index.ts`、`src/operations/<序号>.ts`、`tests/operations/<序号>.ts`、`developer/README.md`（写法范本）、`developer/sdk.d.ts`（SDK 类型）、`developer/capabilities.json`（平台能力说明）。没有别的说明文件，不要去找 tsconfig 或 node_modules。

- 可写：`src/**/*.ts`（除 `src/index.ts`）、`tests/**/*.ts`、`package.json`。
- 任务里有 `writable` 时，别的操作正在同时写，你只能写 `writable` 列出的两个文件。共用的逻辑写在自己的文件里，沿用 `shared` 里已有模块和已实现操作的键名约定（只读，不要改）。
- 冻结：`contract.json`、`manifest.json`、`src/index.ts`、`developer/`。
- 任务里已经给了你要的一切：本次操作的合同、要写的两个文件、其他操作（`implemented: true` 的已通过检查）和已有共享模块。只在要沿用约定时读已实现的文件；不要反复读范本和合同，轮次有限。

## 实现

- `src/operations/<序号>.ts` 默认导出 `async function operation(input: SandboxJson, sdk: SandboxSdk): Promise<SandboxJson>`，类型从 `'@molis/plugin-sdk'` 导入。
- 要存取、返回的记录类型写成 `type Entry = { id: string; ... }`，不要用 `interface`：interface 不能直接当 `SandboxJson` 传（类型检查会报缺少索引签名）。
- 存储：`sdk.storage.get(key)` 返回值或 `null`；`set(key, value)`；`delete(key)`；`list(prefix)` 返回 `[{ key, value }]`。每个 SDK 调用都 `await`。
- 同一插件的所有操作共用一份存储，键名约定必须一致（例如每条记录存成 `'note:' + id`）。已有实现就沿用它的约定。第一个写数据的操作总是单独先写，由它定下约定；几个操作都要用的读写逻辑由它放进 `src/store.ts` 这样的共享模块。
- 只用普通 JavaScript（Date、Math、JSON、Map…）；不能用 Node、网络、crypto、eval。需要常见的纯 JS 包时写进 `package.json`，由宿主安装（禁止安装脚本）。
- **返回值严格符合合同的 output**：字段不多不少、类型一致。存储里可以多存字段，返回时只挑合同声明的。
- 合同声明的错误：`throw Object.assign(new Error('中文说明'), { code: '合同里的 code' })`。
- TypeScript 是严格模式：先把 input 断言成具体类型（`const { text } = input as { text: string }`），从存储读出的值先检查再用；旧数据可能缺新字段。
- 需要"今天""本月"时用 `new Date()`（沙箱里是真实时间），不要写死日期。

## 性能、存储与顺畅体验编码指引（防线前移）

平台在运行期不再依赖机械的 CPU 强杀、SQL 强杀或繁琐阻断兜底，请直接在实现代码里守好以下工程习惯：

- **有界读写与合理分页**：列表与筛选查询用清晰键前缀（如 `'item:'`）并按上限切片/分页返回，避免无界全量扫描或把大块正文拼进每次列表查询；使用独立分区库时给筛选列建索引、所有列表查询带 `LIMIT`。
- **非阻塞、避免死循环**：绝不写无退出条件的同步忙等循环或重 CPU 阻塞计算；批量处理保持轻量步长，网络与模型调用做好边界保护与超时/异常降级。
- **优雅容错与清晰错误**：读取已有记录时对缺失的可选字段自然补默认值（绝不因旧数据少字段崩溃）；外部接口非 2xx、返回畸形或网络异常时抛出合同声明的错误 `code`，让界面清晰提示且保留用户草稿。
- **顺畅体验、少打断**：常规写入直接落盘返回最新结果，不做多余校验阻断；只把破坏性删除或外部发送留给明确确认。
- **按需适配 `S01..S22` 平台协议，自控刷新与业务规模**（Studio **Advanced Settings** `platformIntegration` 可选软指引，可在隔离测试沙箱直接验证）：按实际需求在 Manifest 自愿（Opt-In）声明参与的平台协作块（不参与即省略）；需要主动更新时声明自控 `refresh` 策略（`manual`/`event`/`interval`/`push`）、实现统一 `refresh` 动作与前端 `onRefresh`，变更后发精准作用域 `invalidate(target)`（**禁手写固定 `setInterval` 盲轮询与 `location.reload()`**）；列表使用 `{ cursor, page_size }` 游标分页、大文件/媒体/导出走流式或 `BlobHandle` 旁路，绝不在数据层静默截断（视觉溢出交由 CSS 处理，详见 [elements.md](elements.md#manifest-scenarios)）。

## 调用平台能力

- **同域默认放行（`scope_default`）**：通过 `await sdk.capability.call('<能力 id>', 输入)` 直接调用同分区内已启用的其他插件或平台能力（除 `C-01..C-12` 硬安全底线外无需 `effects.capabilities` 二次授权或白名单），参数参考 `developer/capabilities.json`。
- **不替用户做判断**：保存草稿不因字段未填全或含占位符而拒存；常规本地读写一步生效，不叠加多余确认或机械校验锁。
- 检查、例子和测试里，平台能力由替身代答（写入类不会真的写到别处）。测试只断言替身结果的结构或你自己保存下来的内容，不断言别处的真实数据。
- 合同里声明的能力和网站必须真的调用：只返回写死的数字、从不访问网站或不调用能力，检查会直接判为不通过。
- 能力要幂等键（`idempotency_key`）或请求号时，由代码按稳定业务身份生成并保存；同一意图的重试必须复用，用户发起新的意图才换键。例如一份已保存草稿的同一修订发布用 `publish:${draft.id}:${draft.revision}`，修订不同才产生新键。不要在每次尝试里用 `Date.now()` 或随机数重新生成，也不要让用户填写内部键。先持久化请求身份，再调用能力；超时后保留该身份用于重试。
- **联网**：`const response = await sdk.network.request({ url: 'https://…', method?: 'GET', headers?: {…}, body?: '…', secretRefs?: ['名称'] })`，返回 `{ status, headers, body }`（body 是文本，JSON 自己解析）。只能访问 effects 里 `networkDomains` 列出的域名；重定向只跟到同样列出的域名（换了域名不带 `secretRefs` 的密钥），去没列出的域名的重定向不跟、3xx 原样返回（`location` 在头里），响应超过 1MB 会报错（压缩的回答由宿主解压，按解压后算；不用自己写 accept-encoding）。网址可以带端口（自托管服务）：批准按名字，同一名字的任何端口都算已批准，`secretRefs` 的密钥首个请求会带到你写的端口；换端口的重定向算离开原来源，不带密钥、之后也不再加回。安装前读取（GET）会真的访问批准的网站，写入（POST 等）由替身代答 `status 200, body ''`。测试不能伪造网站的回答：只断言结构和你自己保存的内容；解析失败、状态不是 2xx 时给出合同里声明的错误，不要崩。
- **到点提醒 / 定时执行**（`reminders.add`、`schedules.add`）：时间用 `new Date(...).toISOString()`，要能取消就把返回的 id 存下来。定时执行只能运行这个插件自己的功能，`inbox: true` 时那项功能返回的 `text`（没有就用 `summary`）会成为一条收件箱事项，所以被定时运行的功能要返回一句给人看的 `text`。两者在检查和试用里都由替身代答，安装后才真正设置。
- **调用模型**（`model.generate`）：字面量 `export const prompts` 声明、按 id 调用及覆盖/权限边界见同挂载的《生成插件：AI 经 Prologue》。检查替身返回 `'［模型替身］' + input 前 40 字`；去掉首尾空白后再保存，结构化结果容错解析并在失败时保留原文。

## 测试

- `tests/operations/<序号>.ts` 导出 `export const tests: SandboxTest[] = [async (sdk, call, assert) => { … }, …]`，每个元素是一个 async 函数，不是对象。
- `call(input)` 调用本操作；同一操作的测试按顺序运行、共享一个隔离存储，可以用 `sdk.storage.set` 预置数据。
- 断言只有 `assert.same(实际, 期望)`、`assert.includes(实际, 部分)`、`await assert.rejectsCode(() => call(input), 'code')`；每个测试至少一个断言。
- 至少覆盖：正常结果、合同里每个错误 code、后续测试依赖的持久化效果。测试里不断言当前日期的具体值，用输入给出的日期来测。

## 文件与检查

- 两个文件已由宿主生成占位，第一次写之前先 `read`；`write` 整体覆盖；读过之后又被改过的文件要再 `read` 才能 `write`；小改动用 `edit`。
- 两个文件都写好再跑 `plugin-checks`（慢、计入轮次），按返回的原文一次改完再重跑，直到本操作通过。宿主结束后会独立复检：你的文字说明不能让功能接通。

## 不能做的

不能削弱合同、删掉有意义的测试、把例子的输出写死在代码里、改冻结文件来换取通过。检查失败时找真正原因：例子期望与实际结果对不上时，宿主会把期望和实际都给你，逐字段对照。
