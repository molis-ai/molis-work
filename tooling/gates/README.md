# 门禁数据（tooling/gates）

状态：现行；门禁脚本是 `scripts/check-health-gates.mjs`（入口）、`scripts/gates/`（各门禁的实现）。本文管现行口径和命令；历史方案与演进证据在 [specs/archive/repository-anti-corruption](../../specs/archive/repository-anti-corruption/spec.md) §5a。

`pnpm health:check` 与 CI 的「Health gates」步骤读这里的文件。比较的规则、`--base`、`--update`、`--report` 的用法见 `AGENTS.md`「构建与测试」和 `scripts/check-health-gates.mjs` 开头的注释，这里只说有哪些文件，以及两类门禁的口径。

| 路径 | 是什么 | 谁改 |
| --- | --- | --- |
| 工作树 Git 元数据中的本地快查 | CI 不读，不入库；没有时默认对照 origin/main | `node scripts/check-health-gates.mjs --update --base origin/main` |
| `page-asset-budgets.json` | 路由与首屏总载荷预算（工作台、到达页、设置页、插件 iframe 运行时与 `/desktop/pty-client.js`、插件包、字体及四个首屏路由冷/热上限），以及单资源/单插件上限；相对 merge-base 只许收紧（替代已退役的逐字节 `page-asset-allowances/*.json`） | 人，过评审 |
| `test-typecheck-baseline.json` | `tests/` 的逐文件 TypeScript 诊断上限（`scripts/gates/test-typecheck.mjs`，`pnpm typecheck:tests:check`）；新测试文件从 0 起，已有文件只许减少 | `node scripts/gates/test-typecheck.mjs --update --base origin/main` |
| `call-budget.json` | 宿主各请求场景的调用次数上限（`tests/call-budget.test.ts` 实测不许超过；门禁 `scripts/gates/call-budget.mjs` 对照 merge-base 只许变小，口径见 `specs/batch-06-call-cost/spec.md`；`personalOverview.ownerResolutions` 是每个分区、每个总览插件的上限，测试按分区数 × 总览插件数放大；干净缓存开库为零，多份真实待办库全脏时前台开库为零，后台逐库重建，见 `specs/unified-partition-plugins/spec.md` G4） | 变小随改动写；变大只经下一行的许可 |
| `call-budget-allowances/*.json` | 每项任务必要增长的独立一次性许可：`reason`、`review`、`userApproval`、`counters`（场景 → 计数 → 允许到的值） | 只认 merge-base 没有的文件；只能点名真变大的计数，预算必须正好等于许可值；已采用的不能改、不能删、不再放行 |
| `giant-exceptions/**/*.json` | 按源码文件分开的巨大单元登记；重复 key 拒绝（第 100 批 `100-2` 放宽至防巨型对象阈值 `2500/1200/60/600` 并接入 `packedStatements` AST 门禁后，当前 0 条例外） | 保留 kind、reason、精确 size，仍须评审 |
| `limits.json` | 巨大单元（`giantPolicy: "anti-god-object"`，`2500/1200/60/600`）与 vendored SDK 的阈值，以及 `docs/` 下一个 `.json` 最多多少字节（`docsJsonBytes`，依据见 `scripts/gates/README.md`「文档里的原始数据」），只许收紧 | 人，过评审 |
| `api/<包>/<subpath>.txt` | contracts 每个 subpath、插件 SDK，以及别的工作区包的 `./contract` 的公开 API 快照 | `pnpm api:update`（见下） |
| `secret-allowlist.txt` | 密钥扫描的已知测试值 | 人，过评审 |
| `table-owners.json` | `shared`：几个包有意共用的表（今天没有；`events`、`idempotency_records` 原先在里面，PG-094 S9-1 后已删）的 owner、用到它的包、理由；`same_name`：两个包各建一张的同名表（今天是 `workspaces`、`jobs`，不同库）的包与理由；`areas`：包里自己当 owner 的目录（今天是 Feed 的 `src/store`，BL-802）与理由；其余的表只许 owner 包读写（`scripts/gates/table-owners.mjs`，说明在 `scripts/gates/README.md`） | 人，过评审；门禁两头核对，登记的包不再用就要删 |
| `error-owners.json` | 错误码的主人表：`platform.prefixes`（平台自己的前缀，今天是 `actions`、`placement`、`search`、`files`）和 `owners.<名字>`（主人名、它名下的目录、glob 或文件、理由）。每个错误码以所在文件的主人名开头，平台码（`ACTION_ERROR_KINDS` 里有行的）除外；`plugins/native/<目录>/` 下的文件不用登记，主人就是目录名（连字符变下划线）。表自己的规则没有基线，表只许变严（`scripts/gates/error-owners.mjs`，口径见下面「错误模型」） | 人，过评审；新增一个包或区域要先加一条 |

## 宿主源码行数报告（A2）

`pnpm health:check` 显示 `apps/local-host/src/` 的总行数。有实际 merge-base 时，同时显示基点行数和净变化。按用户 2026-11-01 的决定，增长只报告。本地快查不保存这项数字。

在 Git 跟踪的文件里统计 `.ts`、`.mts`、`.cts`、`.tsx`、`.js`、`.mjs`、`.cjs` 和 `.jsx`，各级目录中的生成源码、夹具、测试和声明都计入。空行、注释和未以换行结束的末行各算一行。LF 和 CRLF 都只换一次行，尾换行不多算一行，空文件是零行。

`node scripts/check-health-gates.mjs --base origin/main --report` 按行数变化幅度列出变更文件，可以用 `--top N` 收窄。Git 识别到范围内的改名时，同时显示两个路径。省略 `--base` 则列当前文件的行数。再加 `--json` 可从 `hostLines` 读取两份总量与逐文件计数、净变化和变更明细。JSON 的明细完整输出。

## 按文件计数、只许减少的项

每一项是 `{ 文件: 个数 }`；没有记录的文件从 0 开始，所以新文件不许带。CI 用同一份脚本量当前树和 merge-base 再比，改 本地快查 放不过变大的。文件改名后记录跟着走。

`rawFetchInScripts`（W3-10-5）也使用这一份比较，另要求 Workbench 始终为零：即使与 base 相等，或执行 `--update`，仍拒绝写基线。实现分为 [模块与绑定图](../../scripts/gates/browser-graph.mjs)、[浏览器打包入口解析](../../scripts/gates/browser-bundles.mjs)、[浏览器程序展开](../../scripts/gates/browser-programs.mjs)、[fetch 调用检查](../../scripts/gates/browser-fetch.mjs)，接在 `SOURCE_COUNT_RULES` 中。按实际程序 AST 数裸、成员、静态计算属性、局部别名、赋值/解构/bind、call/apply；普通字符串、注释、HTML 文本及 JSON 数据脚本不算。计数仍归原文件，同一片段多次装配不重复计；插件现存计数随 W5-04 只降。打包生成的程序（W4-04、102-1）：常量写成 `readFileSync(new URL("./<名>.js", import.meta.url), "utf8")`，所在包 `package.json` 的 build 里有内联 `esbuild <入口>.ts … --outfile=dist/<名>.js` 或 `node tooling/build-*.mjs` 实际传入已导入 `esbuild` `build`/`buildSync` 的静态 `{ entryPoints: ["…ts"], outfile: "dist/<名>.js" }`（不含被改写/逃逸的配置、getter/accessor、`plugins`/`inject`/`alias`/`outdir`/`stdin`/`absWorkingDir`/`tsconfig`/`nodePaths`、冲突 `outfile`、未解析展开、空数组迭代、语法错误、CLI 非常规 esbuild 选项或逃逸的 `esbuild`/`node:module` 引用）时，入口和它 import 的文件按类型源码数（计数记在各自文件上）；对不上任何构建步骤或脚本存在不透明/冲突构建调用的读取不能展开，直接失败。（已知边界：`banner`/`footer` 字符串内容和 `write: false` 内存打包后的外部 `writeFileSync`/`execFileSync` 后处理与原内联 CLI 口径一致，不在打包脚本解析内展开。）

程序从 SCRIPT/CLIENT 字符串声明、HTML 中执行的 script，以及 Workbench 的 terminal-client/browser-client TypeScript 入口识别。静态字符串/模板、拼接、数组 join 和已声明函数的 toString 按语法展开，相对 import 与 workspace export 跟到源文件；函数由 AST 去掉 TypeScript 类型，没有执行仓库模块。现行端口传递的脚本按字段的声明来源展开为静态候选；候选重复去掉后至多 256 种组合，不能展开或解析的已识别程序报位置，不当零。UiRequest 的 native port、scope/ports 选择以及 lifecycle 的 native transport 各只放现有一个站点；相邻或复制的新调用仍计数，文件和目录没有整段豁免。副作用 import 与执行性 export-from 进入 typed 闭包，纯类型边不进入；静态 String/替换与条件返回保持或明确展开，只有现行缩进/整行注释删除的精确正则可用，其他变换拒绝。删除或替换仍保留未改字符的片段来源，不能把多个输入重记到同一格式化节点。

这是静态检查的边界：动态属性/反射、任意运行期程序生成、新的非 terminal-client/browser-client TypeScript 构建入口不是已证明的识别能力；同名端口字段按声明候选保守展开，别名赋值按可能取值保守检查，不做通用跨过程运行分析。增加新的浏览器装配方式时须同步扩识别与对抗用例。验证 [health-gates-browser-fetch.test.ts](../../tests/health-gates-browser-fetch.test.ts) 通过真实临时 Git 与 CLI 制造增长、新文件、跨片段、toString、精确例外、typed subpath 和基线篡改；不只验证计数函数。

| 项（本地快查的键） | 口径 |
| --- | --- |
| `emptyCatches` | TypeScript 代码里的空 `catch`：块里既没有语句也没有注释，如 `catch {}`、`catch (error) { }`。块里写了注释的不算（那是写明了的取舍），有任何语句的也不算。不算 promise 的 `.catch(() => {})`（那是回调，不是 catch 子句）和 `finally`。**由静态检查数**（Biome 插件 `tooling/gates/lint/no-empty-catch.grit`，见下面「静态检查」），键和逐文件数字与 W1-04 的语法树计数一致 |
| `emptyCatchesInScripts` | 同一个形状（`catch`、可选的 `( … )`、`{`、只有空白、`}`），在**源码**文件的**字符串和模板字符串**文本里找（测试里的字符串是夹具，不数）。宿主把浏览器程序（工作台、插件的 client 脚本）写成模板字符串，TypeScript 和 lint 都不看里面，普查找到的 141 处空 catch 里有 137 处在这里。**这类算在内**，单独一个计数：把脚本从模板字符串搬进真正的 TypeScript 时，数字从这一项挪到上一项 |
| `unknownCasts` | 经 `unknown` 的双重断言：`value as unknown as T`、`(value as unknown) as T`、`<T><unknown>value`。单独的 `as unknown` 和 `as any as T` 不算。**含测试**（规格 §9.3 的 R-12 口径是含测试的）。**由静态检查数**（`tooling/gates/lint/no-double-cast.grit`），口径是 W1-04 的超集（见「静态检查」表里的混合写法），原有文件的逐文件数字相同；扫描范围比 W1-04 的语法树计数多了 `scripts/`（见「静态检查」的扫描范围），所以总数从 199 变成 202（`scripts/contextual-slice/client.ts` 2 处、`scripts/preview-contextual-interaction.mts` 1 处），其余文件的数字没变 |
| `oldNames` | 只数源码及受控跨语言构建/宿主文件，不数测试。旧产品名：单个词 `goalboard`，不分大小写（`GoalBoard`、`goalboard-v1-demo`、`GOALBOARD_HOME`）。旧 id 名：`board_id`、`boardId`、`BoardId`、`BOARD_ID`，含复数，可以是整个名字或长名字的结尾（`conflicting_board_id`、`existingBoardId`），不数别的词里的（`dashboard_id`、`dashboardId`、`DASHBOARD_ID`）。同时守住 PG-097 退役平台名（`MOLIS_JELLY_`、`resolveFeedSecurityDirectory`）、CPK-08 已删能力包符号与 `/skill-selection.ts`、WMD-13 已删 Files 插件标识（`io.molis.work.files`，`apps/local-host/src/host-plugin-ids.ts` 的 S-75 保留位除外）及 `plugins/native/files/` 目录。除 TypeScript 源码外，还扫描 `tests/`、`docs/`、`specs/`、`node_modules/`、`dist/` 之外的 `.rs`、`.swift`、`.sh`、`.yml`/`.yaml`（不含 `pnpm-lock.yaml`）与 `Makefile` 中的 `goalboard` 与 PG-097 退役名。`goal-board`（连字符，目标看板视图样式类）与 `GOALS_BOARDS_SQL` 不数。基线里现在没有例外，计数是 0，和别的计数一样只能减少 |
| `scriptConstants` | 只数源码。名字以 `_SCRIPT` 结尾、值是字符串或模板字符串（含括号、`as const`、用 `+` 连起来的几段）的变量：写成文本、没有类型检查读它的浏览器程序（规格 §3 R-07，路线图 W4-04；普查时 130 个，散在 100 个文件）。把程序改成 TypeScript 再由打包生成（样例是 Forms：`plugins/native/form/src/browser/`，`package.json` 的 build 里 esbuild 带 banner/footer 直接生成 `(host) => {…}` 工厂，常量只是 `readFileSync(new URL("./form-client.js", import.meta.url), "utf8")`），这一项就少一个。**看不到的**：不叫 `*_SCRIPT` 的程序文本（`CLIENT`、`*_CLIENT`、`*_SCRIPT_FACTORY` 一类名字 `rawFetchInScripts` 会展开、这里不数），以及用函数调用拼出来的文本；它们只能在改到时顺手迁 |
| `directEllipsisCuts` | N16。按源码语法树数直接 `.slice(...)` 或 `["slice"](...)` 后拼省略号的写法，含 `+` 和模板插值。拼接字面量的首个非空白字符开始须为 `…` 或 `...`。普通切片、切片后再调用其他方法、注释、字符串里的代码和测试夹具不数。按文件与 merge-base 比较，只许减少。验证 [health-gates-source-counts.test.ts](../../tests/health-gates-source-counts.test.ts) 的 BSH-10。 |
| `curveLiterals` | POLISH-33（`specs/screen-polish/spec.md`，路线书决定 61）。只数源码，不数测试。源码文本里 `cubic-bezier(` 后面直接跟数字的写法，代码、模板字符串里的样式和注释都算。曲线只写在设计系统基线（`packages/design-system/resources/`）里：样式写 `var(--ease-quint)`、`var(--ease-spring)`、`var(--ease-reveal)`，脚本读这个变量算出来的值；把基线里的数字拼成函数的解析器（`cubic-bezier(${…})`）不算。**绝对零**：有一处就失败，不看 merge-base。毫秒数不设门禁。验证 [health-gates-source-counts.test.ts](../../tests/health-gates-source-counts.test.ts) 的 POLISH-33。 |
| `platformPluginNames` | G1「平台不点名插件」（第 44B 批，`specs/plugin-specials-demotion/spec.md` §5.1，用户已批准）。只数平台源码（`apps`、`packages`、`horizontal`、`modules`、`server`；两份生成的插件登记表不数）：`io.molis.work.<id>`、插件包 `@molis-ai/molis-work-plugin-<id>`、整串引号里的短 id、`.<id>-…` 类名、`data-<id>-…` 属性各算一处，以插件命名的文件（`<id>-….ts`、`<id>.ts`）多算一处；官方集成只数包名 `@molis-ai/molis-work-integration-<id>` 与 `io.molis.work.<id>`（短 id 如 `catalog` 也是平台词）。id 从同一快照的插件目录（`plugins/native`、`plugins/content`、`plugins/official-integrations`）现读，不手写。按文件与 merge-base 比较，新文件从 0 起、已有文件只许减少（登记为 `same-word` 同名不同义的文件除外：不和 merge-base 比较，次数由例外行的实测 `count` 管，用户 2026-11-28 第 109 批定）；第 3 节例外留在计数里，只能不增。终点（第 44C 批，用户 2026-11-25 定「计数不变，加具名例外名单」）：计数找到的每个平台文件在 [plugin-name-exceptions.json](plugin-name-exceptions.json) 有一行（`count` 等于实测、`kind` 说名字是什么——同名普通词、第 109 批、106～109 批、升级步骤、随包 Prologue 名、推迟项、QA 脚本——、`reason`、`decided` 用户决定日期），名单与磁盘双向核对，没登记的文件出现插件名就红，登记了却数不到或数目不对也红（[plugin-name-exceptions.mjs](../../scripts/gates/plugin-name-exceptions.mjs)）。验证 [health-gates-source-counts.test.ts](../../tests/health-gates-source-counts.test.ts) 的 44B G1 与 44C PSD-02。 |
| `partitionPathScans` | G3 的路径半「平台循环不直接列 `projects/`、不拿 `listProjects()` 遍历分区」（第 106 批，`specs/plugin-specials-demotion/implementation-plan.md` §8，用户 2026-11-24 定「106 先加路径半」；SQL 半见 `partitionProjectIdSql`）。只数平台源码（同 G1 的五个目录）：对 `projects…` 路径的直接 `readdir`／`readdirSync`，`for … of …listProjects()`，以及 `listProjects()` 上直接接 `forEach`／`map`／`flatMap`／`filter`／`some`／`every`／`reduce`。分区循环改走 `listPartitions()` 并用 `partitionRoot()` 求根；只给本人看的项目列表仍用 `listProjects()`，写法与平台循环分不开，照样计数，所在文件只许不增；分区布局的主人 `modules/projects/src/project-paths.ts`（`partitionRootsOnDisk()` 在读目录库之前列盘上的分区根）不数。按文件与 merge-base 比较，新文件从 0 起、已有文件只许减少。按文本量，有两种写法量不到：先把路径存进变量再 `readdirSync(dir)`，和先 `const ps = listProjects()` 再 `for (… of ps)`；评审时照规则看，不靠这个数。验证 [health-gates-source-counts.test.ts](../../tests/health-gates-source-counts.test.ts) 的 UPP G3。 |
| `partitionProjectIdSql` | G3 的 SQL 半「插件业务 SQL 不按 `project_id` 过滤、业务表不设 `project_id` 列」（第 108 批，`specs/plugin-specials-demotion/implementation-plan.md` §8，第 107～109 批迁分区后归零）。只数插件源码（`plugins/` 下的 TypeScript，不含测试）：`project_id` 与绑定参数比较（`= ?`、`IN (?`、`= :名`／`@名`／`$名`），以及声明为 `TEXT`／`INTEGER` 的 `project_id` 列。插件的库只属于一个分区，项目需要时从调用里取。**绝对零**（第 109-3 批，[统一装配设计](../../specs/unified-partition-plugins/unified-assembly-design.md) G3）：有一处就失败，不看 merge-base。按文本量，把列名存进变量再拼出的 SQL 量不到，评审时照规则看；运行时另由 `validateSyncSections` 拒绝「表里有 `project_id` 列而声明没覆盖」。验证 [health-gates-source-counts.test.ts](../../tests/health-gates-source-counts.test.ts) 的 UPP G3 与 UAD-G3。 |
| `zeroDualTrackRetired`、`zeroDualTrackPending` | G2「零双轨 / 零特权」（第 109-3 批，[统一装配设计](../../specs/unified-partition-plugins/unified-assembly-design.md) G2，[zero-dual-track.mjs](../../scripts/gates/zero-dual-track.mjs)）：一个插件在它被添加到的每个分区各跑一份完整实例，Home 里只跑宿主平台入口。只数源码（`apps`、`horizontal`、`modules`、`packages`、`plugins`、`server`、`tooling`，不数测试与构建产物），名字按原样、在词边界上匹配，代码、字符串与注释都算。`zeroDualTrackRetired` 是本批已删的机制名（`dual_instance`、`dualInstance`、`DualInstance`、`dual-instance`、`isDualPackage`、`installOtherHalf`、`permissionBound`、`redemptionIn`、`outside_project`、`project_rows`、`artifact_join`、`projects:reach`），以及 `plugins/` 下 Manifest 写 `runtime: { scope: "home" }`：**绝对零**，有一处就失败。`zeroDualTrackPending` 是仍在拆的名字（`isPersonalPlugin`、`listHiddenPlugins`、`project_plugin_exclusions`、`project_reach`、`outsideBuild`、`homePluginsOutsideBuild`、`HomeInstalledPlugins`、`assertScopeKept`、`plugin-scope-entries`、`home-package-admission`）：按文件与 merge-base 比较，新文件从 0 起、已有文件只许减少（登记为 `same-word` 同名不同义的文件除外：不和 merge-base 比较，次数由例外行的实测 `count` 管，用户 2026-11-28 第 109 批定）；某个名字在所有文件归零后移进同一文件的绝对名单。验证 [health-gates-source-counts.test.ts](../../tests/health-gates-source-counts.test.ts) 的 UAD-G2。 |
| `packedStatements` | 第 100 批 `100-2`（决定 58，实现于 `scripts/gates/packed-statements.mjs`）。按 TypeScript 源码 AST 数同一代码块（`SourceFile`/`Block`/`CaseClause`/`DefaultClause`/`ModuleBlock`）内被压在同一行的相邻语句对（前一条语句结束行 === 后一条语句起始行，如 `a(); b();`）。单语句块（如 `try { return x; } catch { return null; }`）和 `for (;;)` 循环头不数。按文件与 merge-base 比较，新文件从 0 起、已有文件只许减少。验证 [health-gates-source-counts.test.ts](../../tests/health-gates-source-counts.test.ts)。 |
| `handlerInputCasts` | 处理器输入上的 `as`：N22 迁移期间的过渡（验收编号 AIC-20，路线书决定 29），N22-G 开绝对门禁时删掉，所以和下一行合一个小模块（`scripts/gates/action-input-counts.mjs`，只读语法树，不用类型信息，两边用同一份脚本量）。**数的**：`handle` 的第二个参数（`handle: (ctx, input) => run(input as X)`、方法写法、类字段、各包自己的 `define`／`bind` 里写的 `handle`），以及就地传给 `bindActionHandler`、`bindOwnerPluginAction` 的函数的输入参数（第一个参数）；操作数必须是这个参数本身，括号、`!`、`<X>input` 同算，`input as unknown as X` 算一处。**范围**：静态检查的文件范围（含 `scripts/`、`examples/`），测试不数（`tests/`、`test/` 目录和 `*.test.*`）。处理器转调的函数不是处理器，所以 Jelly 的 `store` 那层不数（`specs/action-input-contracts/spec.md` §5.4）。`handle` 只认名字，不分对象是不是动作：别的对象上叫 `handle` 的方法也算，今天没有这样的 `as`。**看不到的（已知限制，数字量于 2026-11-08）**：操作数是含输入的表达式：`(input ?? {}) as X`（1 处，`plugins/native/goals/src/input-actions.ts:130`）、`read(input) as X`（0）、`(input satisfies T) as X`（0）；输入上的字段：`input.action as "stage"`（2 处，都在 `plugins/native/git/src/actions.ts`）；先赋给别的变量再 `as`（0）；解构或 rest 的参数（0）；默认值 `(c, input = {} as X)`（0）；`arguments[1] as X`（0）；参数上直接写类型注解 `(ctx, input: X)`，那不是 `as`。键或值的形状：计算键 `["handle"]`（0）、`get handle()`（0）、`handle: on ? f : g`（0）、`handle: wrap(…)`（0）、`handle: run` 和 `handle` 简写（19 处，多数不是动作处理器）、`bindActionHandler(def, run)`（0）、后来赋值的 `binding.handle = …`（1 处，`plugins/native/schedule/src/runtime-actions.ts:55` 的 `given as ScheduledOperationInput`）。处理器经包自己的包装传入、写处没有 `handle` 这个名字：`binding(def, (ctx, input) => input as X)`（9 处：`apps/local-host/src/connector-management-actions.ts` 8 处、`modules/artifacts/src/artifact-actions.ts` 1 处）；SDK 的 `defineAction(def, (ctx, input) => …)`（0）。调用的写法：`sdk["bindActionHandler"](…)`（0）、改名导入 `bindActionHandler as bind`（0）。写在字符串里的程序（`tooling/plugin-cli/src/sample-source.ts`）。这些都靠评审，N22-G 开绝对门禁时再核 |
| `handwrittenActionInputs` | 定义处手写的输入类型，同一个过渡、同一个模块（AIC-20，用户 2026-11-08 定）。**数的**：`createActionDefinition` 的第一个类型参数，或转交给它的包装函数的类型参数，不是 `InferActionInput<…>` 的（`define<{ id: string }, O>(…)`、`createActionDefinition<X, O>(…)`）。**包装的判定只有一条**：有名字的函数（函数声明，或值是函数的变量），自己的类型参数原样传给 `createActionDefinition` 的第一个类型参数；或者原样写在声明的返回类型 `ActionDefinition<…>` 的第一位（自己拼定义字面量的 `define`，今天 `modules/judgment-rules` 两个，共 18 处，#1933 把它们改走 `createActionDefinition` 时数字不变）。导出的包装按名字跟具名导入，改名导入也跟。今天不止 `goalAction`：`plugins/native/goals/src/action-contract.ts:38` 的 `usingServices` 这类「拿定义又返回定义」的帮手，类型参数落在返回类型 `ActionDefinition<…>` 的第一位，也会被认成包装；今天靠推导不多数，以后 `withX<X, O>(def)`、`lookup<X, O>(id)` 这种写法会被数上，这是已知代价。同名导入也算，今天没有这种。**不数的**：`InferActionInput<…>`、不带类型参数、`define<O>()(…)`、只是同名而不转交类型参数的函数、外层函数自己的类型参数。`packages/contracts` 不数：公开合同有意留手写接口（`specs/action-input-contracts/spec.md` §4.4）。范围同上一行。**新写定义**：`define<InferActionInput<typeof schema>, O>(…)`，schema 带 `as const`，或者 §5.4 的 `define<O>()(…)`。**看不到的（已知限制，数字量于 2026-11-08）**：命名空间导入的包装（0）、挂在对象上的包装（0）、包装再包一层（0）、经别的包转出或 `export … from` 改了名的包装（0）；把 `InferActionInput` 起个别名再传算手写（0）；一个文件里两个同名函数只有一个是包装时按名字都算（0）；默认导出的包装经默认导入（0）；类方法上的包装（0）；`createActionDefinition<Foo<I>, O>` 这种嵌套调用（包装算 1 处，调用处不数，0）。不经 `createActionDefinition` 也没有返回类型标注的定义：标了 `ActionDefinition<X>` 的变量 14 个（如 `apps/local-host/src/action-usage-actions.ts`、`plugins/native/goals/src/contract/goal-entry-actions.ts`），N22-G 查这一种；把定义 cast 成 `ActionDefinition<X, O>`（`expr as ActionDefinition<X, O>`）也不会被这两项计数，N22-G 按设计稿 §9.2 一并查（第 05 批留下 12 处，归第 56 批 T11/S 片迁） |
| `floatingPromises`、`explicitAny`、`consoleCalls`、`debuggerStatements`、`lintParseErrors`、`lintSuppressions`、`lintPolicy` | 静态检查新增的几项，见下面「静态检查」 |
| `errorSubclasses`、`errorCodeShape`、`errorStatusDecisions`、`errorCodeOwner` | 错误模型的四项，见下面「错误模型」；`errorOwnerTable` 是错误码主人表本身（不进 本地快查） |
| `compatMarkers`、`testImports`、`giant` | 见 `AGENTS.md` 与 `scripts/check-health-gates.mjs` |
| `testImportSplits` | 每个测试文件（一个测试进程），以及每个没有测试读它、由测试起成子进程的 `tests/` 文件（夹具）里，既从源码（`../P/src/…`，tsx 直接跑）又从构建（包名、`../P/dist/…`）加载的包的个数。绝对零规则（W2-10-E），口径与办法见下面「测试进程里的两份包」 |

扫描范围：`apps`、`horizontal`、`modules`、`packages`、`plugins`、`server`、`tooling` 下的 TypeScript 源码（不含测试、夹具、`dist`、`.d.ts`）；`emptyCatchesInScripts`、`oldNames`、`scriptConstants`、`directEllipsisCuts` 与 `curveLiterals` 只数源码。静态检查那几项的扫描范围更宽，见下面。定义的原文在 `scripts/gates/source-counts.mjs`（`emptyCatchesInScripts`、`oldNames`、`scriptConstants`、`directEllipsisCuts`）和 `scripts/gates/lint.mjs`（其余）开头，那里是唯一的出处。

加一项新的按文件计数：在 `scripts/gates/source-counts.mjs` 的 `SOURCE_COUNT_RULES` 里加一条（口径写在文件开头），在 `tests/health-gates-source-counts.test.ts` 里加定义用例和突变用例，然后 `node scripts/check-health-gates.mjs --update --base origin/main`。能用静态检查规则表达的（TypeScript 语法层面的东西）走下面的「静态检查」，不要再加正则；`emptyCatchesInScripts` 留到浏览器脚本都打成包为止。

## 测试进程里的两份包（`scripts/gates/test-import-splits.mjs`，W2-10 绝对零规则）

一个测试进程里同一个包被加载两次——一次从源码（`../P/src/…`，tsx 直接跑），一次从构建（包名、`../P/dist/…`，或别的包的构建里的包名）——就有两份模块实例：`instanceof` 跨两份失败，模块级缓存各一份，`AsyncLocalStorage` 的状态对不上。测试既可能改的是源码那份、被测代码用的是构建那份，也可能反过来。

| 项 | 说明 |
| --- | --- |
| 数什么 | 每个 `tests/*.test.{ts,mts,mjs}` 文件是一个进程（`scripts/run-tests.mjs` 一个文件跑一次）。它读的 `tests/` 帮手算进同一个进程；子进程（`fork`、`spawn`）是另一个进程，不连在一起。键是测试文件，值是它既从源码又从构建加载的包数；所有进程从0起，旧进程也不得保留混用。没有任何测试读到的 `tests/*.{ts,mts,mjs}` 文件（如 `tests/fixtures/*-mcp-server.ts`，测试用 `fork`、`spawn` 把它起成子进程）自己是一个进程，同样计数，键是它自己的路径：新夹具不许一开始就拆成两份，旧夹具也不许再多拆一个包 |
| 怎么走图 | 从测试文件出发，跟它的静态 `import`、`export … from`、`import()`、`require()`（`import type`、`export type`、每个具名元素都带 `type` 的声明不加载任何东西，跳过）。进到某个包的 `src/` 就是「源码」，并跟这个源码自己的静态 import（相对的留在源码，包名的进到那个包的构建）；包名或 `dist/` 路径就是「构建」，按每个包的统一布局（`tsc` 把 `src/x.ts` 写成 `dist/x.js`）把 `dist/x.js` 读成 `src/x.ts` 来跟它的静态 import。`apps/desktop/launchers` 这类包外、tsx 直接跑的代码当源码跟，不属于哪个包。图的写法在 `scripts/test-imports/graph.mjs` 开头，门禁和 `scripts/test-imports.mjs` 共用它 |
| 失败时说什么 | `packages one test process loads from both source (../P/src) and build (package name, ../P/dist) in <测试文件> 0 → 1; read each package from one place …. Now split: <包>: source via <文件:行 说明符>; build via <路径>`，路径写出每一步的文件、行和说明符 |
| 怎么办 | `node scripts/test-imports.mjs --check --chains` 列出每个拆成两份的进程和两条路径；`node scripts/test-imports.mjs --report [<文件>…]` 按规则出重写计划：包的公开名字改走包入口（`@molis-ai/…`），其余的相对路径从 `src/x.ts` 改到 `dist/x.js`（同一个模块，同一份实例）；`--write` 落地，并把必须一起改的文件带上，不让任何进程在改的过程中变成两份。只改说明符与 `type` 关键字，一行进一行出，文档里引用的测试行号不动 |
| 看不到的 | 包代码里的 `import()`（懒加载，不跟）；拼出来的说明符、`createRequire`；`run-tests.mjs` 不跑的包内测试；哪个文件被测试起成了子进程（图不认 `fork`、`spawn` 的参数）：一个夹具如果同时被某个测试 `import`，它按那个测试的进程算，作为子进程的那一份没有单独量到；一个夹具在最后一个读它的测试不再读它之后成为独立进程，若它是拆开的，就按新增失败（先重写或删掉它）；一个只靠 `import` 引用、运行时被擦掉的类型导入（没写 `type` 时门禁按语法算它是加载，`scripts/test-imports.mjs` 在计划里给它补上 `type`，R5） |
| 绝对零 | 任一进程混用都失败，旧基线、相等merge-base或数字下降均不授权。`--update`同样拒绝；本地快查不再写`testImportSplits`及Total。报告仍显示进程数与两边链路，沿用同一图口径 |

验证：`node scripts/run-tests.mjs tests/health-gates-test-imports-tool.test.ts`——在临时仓库里：每种拆成两份的写法（源码加包名、帮手、别的包的构建、动态 import、`dist` 换成 `src`、新测试、没人导入的夹具一开始就拆开或多拆一个包）在 `--base main` 下必须失败，`--update` 藏不住；类型导入、`dist` 孪生、只用源码、没人导入而只有一份的夹具必须不变红；删掉拆分（含夹具里的）会降低、改名保留记录。同一个文件也验证重写工具（公开名字走入口、别名、非公开走 `dist`、动态导入的解构、`apps/*` 的名字规则、没有构建孪生时不动、自检失败时不写）。

## 包清单（`scripts/gates/package-inventory.mjs`，W1-18）

唯一现行表在 [PACKAGE-BOUNDARIES.md「现行包清单」](../../docs/system/PACKAGE-BOUNDARIES.md#7-现行包清单)，包登记仍来自 `scripts/workspace-packages.mjs`。门禁按首个完全匹配的 11 列表头读取，守包的行集合、层、代码判定的状态、人工列词汇及数字写法；缺文档或缺表就失败。不比较数字列的当前实测值，也不根据默认生成值覆盖人工审查。`--table` 供核对机器列；原包的计划深度、审查及证据须保留。`--check` 和健康门禁只读新表，不回读历史 spec。完整负例在 `tests/package-inventory-gate.test.ts`。

## 错误模型（`scripts/gates/error-scan.mjs`、`error-owners.mjs`、`error-metrics.mjs`，W3-02-B）

一个错误是代码、说明，可选的类别（kind）和细节；代码是 `<主人>.<原因>`，主人名在前（用户 2026-10-10 的决定），状态由类别在插件 SDK 的 `packages/plugin-sdk/src/errors.ts` 里一处推出。四项都按文件计数、只许减少，新文件从 0 开始，对照 merge-base 比；失败信息带行号（`line 12: "goal.not_found" in work's file`）。

| 项 | 数什么 | 怎么办 |
| --- | --- | --- |
| `errorSubclasses` | `class X extends …Error`：类声明或类表达式，基类名以 `Error` 结尾（`Error`、`TypeError`、`ActionError`、`errors.PluginError`）。合同里 `ActionError` 自己（`packages/contracts/src/platform/action-errors.ts`）是模型的基类，不数 | 主人的失败是一张代码表：用 SDK 的 `defineErrorCodes` 声明，抛 `ActionError`（带 kind），不另写类 |
| `errorCodeShape` | 代码字面量不是「小写词用点连接」：和合同的 `ACTION_ERROR_CODE` 是同一个表达式（`tests/health-gates-errors.test.ts` 钉住两者相等）。代码从错误类的构造函数里读：参数叫 `code` 的位置（构造函数写成 `(message, code)` 的类，`new SomeError(message, code)` 的代码在第二个，位置以构造函数为准、不靠类名），没有构造函数的类取基类的；另有 `defineErrorCodes("前缀", { 原因: kind })` 拼出的 `前缀.原因`，和错误工厂调用（`error`、`errorFactory`、`createError`、`fail`，第二个参数是说明、第一个是点连接的词；`console.error` 与 `logger` 不算）的第一个参数 | 写成 `<主人>.<原因>`，小写，不含空格和连字符 |
| `errorStatusDecisions` | 由「对错误的判断」选出的 400–599 数字：`error.code === "x" ? 404 : 400`、`if (error instanceof NotFound) return 404`、`switch (error.code) { case …: return 409 }`、`a && 404`，以及经变量取得的判断（`const conflict = /stale/.test(code); … conflict ? 409 : 400`，跟两层）；还有以字符串代码为键的状态表（`{ "todo.not_found": 404 }`）。判断指：`instanceof …Error`、`error instanceof 任何类`、读 `code`/`errorCode`/`error_code`。数字要在放状态的位置：返回值、属性或变量的值、赋值、`sendJson`/`respond`/`writeHead`/`status` 这类应答调用的参数、`new …Error(…)` 的参数；比较里的数字（`response.status === 404`）、数组里的、负数、`slice(0, 500)` 的不数。`packages/plugin-sdk/src/errors.ts`（类别到状态的唯一一处）不数 | 给错误一个 kind，让 SDK 的 `actionHttpStatus` / `actionErrorResponse` 选状态 |
| `errorCodeOwner` | 代码的第一个词不是所在文件的主人名，且不是平台码（`ACTION_ERROR_KINDS` 里有行）。没有主人的文件里除平台码外的任何代码都算。裸词（`timeout`）、全大写、`plugin.grant_denied` 的第一个词都不是主人名，都算 | 代码以主人名开头：`goals.event.not_found`，不是 `event_report.not_found`；新的包或区域先在 `error-owners.json` 加一条 |

**主人表**（`tooling/gates/error-owners.json`）：`owners.<名字>.paths` 是目录（以 `/` 结尾）、一个路径段内的 glob（`apps/local-host/src/jelly-*`，`*` 不跨 `/`）或单个文件；最具体的赢：文件 > glob > 目录，同类里更长的赢。`plugins/native/<目录>/` 下的文件不用登记，主人是目录名（`work-brief` → `work_brief`），表里可以写更长的路径盖过它；`apps/local-host/src/` 兜底归 `host`。`errorCodeOwner` 用工作树里的表量当前树和 merge-base **两边**，所以改表不会让数字变小。表自己的规则没有基线，出现一处就失败：不是合法的 JSON 或形状；主人名不是一个小写词、叫 `actions`、没有至少 20 个字符的理由；一个路径在两个主人名下，或不匹配任何被跟踪的文件；两个主人对同一个文件有同样具体的路径；`ACTION_ERROR_KINDS` 里有行的前缀不在 `platform.prefixes` 里（主人的码用 `defineErrorCodes` 声明，不进平台表），或 `platform.prefixes` 里的前缀没有行。**表只许变严**（对照 merge-base 的表，指标 `errorOwnerTable`，逐个仍在仓库里的源文件比）：一个文件在 merge-base 的表里有主人，现在换了主人失败，**现在没有主人也失败**（删掉一个主人的条目，或把一条路径改窄，使仍在仓库里的文件变成无主的）；新增平台前缀失败。文件改名搬家不算，由它自己的 `errorCodeOwner` 数字说话。没有主人是最松的一种改法，而且数字看不出来：`errorCodeOwner` 用工作树里的表量两边，文件一旦无主，它里面每个不是平台码的代码在两边都算，没有哪个数变大，只有这条比较能拦下；所以拿走主人和换主人一样失败。自由的：给新文件加主人、给原本没人要的文件加路径、条目随它的文件一起离开（文件已删除或搬走；路径不匹配任何被跟踪的文件的条目本来就必须删）。`--report` 在 `errorOwnerTable.assignment` 里列出每个仍在的源文件的主人（`files`）和没有主人的源文件（`unowned`）。更正一个给错的主人，走对门禁本身的评审改动，不在功能 PR 里。

**读不到的（已知限制，不是决定）**：**最大的一类是写成属性的代码**：对象字面量里的 `code: "plugin_revoked"`（结果对象、响应体、`Object.assign(new Error(…), { code })`），和参数是一个选项对象的构造函数（`new SearchError({ code: "provider_unavailable", … })`）。门禁只从错误类构造函数的位置参数、`defineErrorCodes` 和四个工厂里读代码，所以这一类一处也看不到（`plugin_revoked`、`provider_unavailable` 各 0 个站点，源码里分别有 4 处和 3 处属性字面量）。测于本 PR 的头、同样的扫描范围：`code: "…"` 属性字面量 298 处、101 个文件，其中 145 处不是点连接的写法，另有一部分根本不是错误码（键盘码 `KeyA`、`Escape`），所以不能直接数 `code:`，要先分清对象是不是一个错误。**同一类里还有两组**（测于同一个头、同样的扫描范围）：（一）**传给四个工厂、但不带点的代码。** 工厂里的代码要先过「像代码」的检查（至少一个点，用来和说明文字区分），所以工厂里写得不对的码恰好读不到，不进 `errorCodeShape`：当时实测 19 处、1 个文件（旧炼金术士的 `fail("REUSE_…", …)`，第 44B 批随插件删除，现在 0 处）；`plugins/official-integrations/catalog/src/document-import.ts` 的 30 处 `fail("invalid_url" | "needs_auth" | …, …)` 原来是另一处，W3-02-G2 起本地的 `fail` 抛的是 `externalDocumentErrors` 声明的 `catalog_integration.<原因>`，码由那份声明读到，不再是读不到的码；（二）**类字段 `code = "…"`。** 门禁只在构造函数里参数名叫 `code` 的位置读，字段初始化不读：3 处、3 个文件，`apps/local-host/src/project-deleted-deferred.ts`（`project_deleted.deferred`）、`packages/plugin-runtime/src/services.ts`（`plugin.capability_denied`）、`packages/ui-host/src/plugin-client.ts`（`plugin_ui_denied`）。其余读不到的：不是字面量的代码（变量、带替换的模板字符串、`prefix + "." + reason`）；别名下的错误工厂（`requireCognia(…)`）；名字不以 `Error` 结尾的错误类；基类不在仓库里声明的类；两个同名的类构造函数不同（取有 `code` 参数的第一个）；经 `error.kind` 或 `error.status` 选出的状态（`kind`、`status` 作为属性名太常见，不能当作「错误」）；先放进变量的数字（`const notFound = 404`）；模板字符串里的浏览器程序。Goals 的错误工厂注入（`errorFactory(code, …)` 的 `code` 是变量）在 PR-I 换成 `defineErrorCodes` 声明之前看不到。

**第一天的数字**（在 A 片 `feat/action-error-model` 之后；A 合入 `origin/main` 之前，与 `origin/main` 的合并基点上的数字是 110 / 543 / 226 / 1538，因为 A 的 Todo 转换和平台表还没进去）：`errorSubclasses` 108、`errorCodeShape` 543（82 个文件）、`errorStatusDecisions` 222（56 个文件）、`errorCodeOwner` 1162（181 个文件）。改名 PR（W3-02 R1–R6、J1–J7）每改一处就让后两项变小。**这两项归零不等于码都改好了**：它们只数上面读得到的写法，写成 `code:` 属性的那约 300 处和选项对象构造函数、历史工厂里不带点的 49 处（Alchemist 复用码在 J5C 迁为现行点码；官方集成目录 `catalog_integration` 的文档导入此前已收口）、类字段 `code = "…"` 的 4 处，归零与否它们都不知道。所以 W3-02 的收尾要另外清点这三类（在源码里找 `code: "`、工厂调用里不带点的第一个参数、`code = "`，分清错误码和键盘码等别的 `code`），或者先加一项数它们的新数字再说做完；把这两项换成没有基线的规则，要等那之后，由评审决定。

## 界面翻译（`scripts/gates/translations.mjs`）

随 `pnpm health:check` 检查源码与声明的词包，无须先构建（也可单跑 `node scripts/gates/translations.mjs --missing`）。覆盖平台词包（`apps/workbench/resources/locales/`、`packages/im-ui/resources/locales/`）、工作台嵌套子包（`apps/workbench/resources/locales/scene/` 及按需加载的 `apps/workbench/resources/locales/catalog/`）、内置插件（`plugins/native/*`）、平台部件与框内页面（`modules/shelf`、`horizontal/plugin-studio`）、官方集成（`plugins/official-integrations/*` 及 `catalog/providers/*`）与系统技能/内容包（`packages/system-skills/*/pack-content.json`、`plugins/content/*/pack-content.json`）。

- **全声明语言零缺键与参数一致：** 每个主人声明的 `ui.locales.available`（或平台 `languages.json`）中的全部语言（含 `ja`，不再只限 `en`）都必须 0 缺键（`ui.locale_missing_key`）且占位符 `{arg}` 集合与默认语言完全一致（`ui.locale_args`）。只检查各包自己声明的语言，未声明 `ja` 的包不会误报。
- **结构与边界：** 可静态识别的键必须在对应主人的默认语言中存在；主包与嵌套子包之间不允许重键；未声明词包文件（含嵌套子目录里的孤立 `.json`）、主人或语言标记不符、重复键、原始 `<>&"'`（内容包除外）、已撤掉的翻译入口都失败。跨主人只能读平台公开的 `common.*`，平台代画则沿已验证的生产者来源。动态计算的键及未找到字面量的词条报告，不把静态扫描当运行证明。见 [工作台界面文字](../../apps/workbench/README.md#界面文字稳定键和翻译检查)。

## 界面文案与多语言卫生审计（`scripts/audit-ui-copy.mjs`）

只读审计，单跑 `node scripts/audit-ui-copy.mjs --strict`（发现任一违规即以退出码 1 结束）。扫描仓库全部受跟踪的 `*/locales/**/*.json`（含所有 `ja.json` 以及 `apps/workbench/resources/locales/scene/*.json`、`catalog/*.json`，不含 `examples/`、`tests/`、`fixtures/`）与生产源码。

- **中文文案规则：** 除既有架构黑话、退役术语、日常界面（Tier-A）门槛术语、套话/空状态/弯引号/箭头路径规则外，同步拦截 `落盘`、`游标`、`门禁 G1`、`父子 Contract`、`Runtime payload`、`出站动作未兑现`、`能力板`、单数 `Character`、Tier-A 的 `提供方`、`packages/im-ui/` 中文词包中的 `Thread`，以及生硬官腔措辞（`未能完成操作`、`已被拒绝`、`予以`、`该操作`、`尚未`、非空状态 `暂无`）。
- **跨语言泄漏与日语质量规则：**
  - `en.json`（`en.cjk-leak`）：禁止出现中日韩字符（仅狭义豁免真实语言自称如 `日本語` / `简体中文` / `繁體中文` 及排版混排验证样例）。
  - `ja.json`（`ja.simplified-chinese-leak`、`ja.raw-markup`、`ja.bent-quotes`、`ja.chinese-semicolon`、`ja.telegraphic-ending`、`ja.dropped-particle`）：禁止简体中文专有字形及明确中文语境的 `没` / `的` 泄漏、原始 `<>&"'`、弯引号 `“”`、中文全角分号 `；`、电报式压缩结尾（`不可。`、`未保存。`、`未確認。`、`（…保持）。`、`残存）。`、`なし。`）以及省去助词的病句（`この操作する`、`この変更する`、`確認し再試行`、`調整し続行`）。
- **生产源码多语言卫生规则：** 扫描 `apps/`、`horizontal/`、`modules/`、`packages/`、`plugins/`、`server/src/` 下的 `.ts`/`.mts`/`.tsx`/`.js`/`.mjs`/`.rs`/`.swift`/`.html`（剥离注释，排除测试、夹具、`examples/`、`scripts/`、`tooling/`，不误伤 OCR `["zh-Hans","en-US"]` 与 ISO `en-CA` 等算法）：
  - `src.binary-locale-flag`：原生代码中二元英文开关（如 `ENGLISH: AtomicBool`、`isEnglish`）。
  - `src.binary-locale-switch`：未处理三语及以上分支的二元 `zh`/`en` 三元、`if` 条件切换、箭头函数二元断言（含 `!locale...startsWith("zh"|"en")`）与布尔标志（含 `currentLocale() === "en"` / `!== "en"` / `=== "zh"`、`if (... === "en")`、`startsWith("en") ?`、`const en = ...lang === "en"`；仅对少数已证明支持全语种的底层辅助行设精确单行豁免）。
  - `src.hardcoded-intl-zh`：生产源码中写死任意 BCP-47 语言字面量的 `Intl.DateTimeFormat(...)` 等格式器（仅狭义豁免非界面算法如 `en-CA` ISO 日期键与 IANA 时区校验）。
  - `src.hardcoded-html-lang-zh`：生产界面源码与 `.html` 文件（如 `apps/desktop/webview-placeholder/index.html`）中写死任意 BCP-47 字面量的 `<html lang="...">`。
  - `src.bare-to-locale-string`：`apps/workbench/src/`、`horizontal/`、`modules/`、`packages/` 与 `plugins/` 生产界面代码中未传活动语言或写死语言字面量（如 `.toLocaleString("en-US")`）的 `.toLocaleString()` / `.toLocaleDateString()` / `.toLocaleTimeString()`（含传 `[]` 使用系统默认区域的写法）。

## 插件样式预算（`scripts/gates/plugin-styles.mjs`，PG-070、RAC-769）

共用样式表里属于插件的规则按插件计数、只许减少；范围与口径见 `specs/archive/repository-anti-corruption/slices/pg070-plugin-styles.md`。单位是**规则块**，不是字节（字节归 `pnpm page-assets:check`）：对每个注册了 `stylesheet` 的插件，从构建产物 `apps/workbench/dist/plugin-workbench.js` 取包，用 `apps/workbench/dist/plugin-styles.js` 里第 1 片的 splitter 先找出共用表里的那部分（已经按需加载的插件取 `shared`，没有按需样式包的插件整张都在共用表），再**不扣 `stylesheetShared`** 地数这部分里点名该插件（名字空间或 `stylesheetPrefixes`）的规则块；登记的 `settingsStylesheet` 不拆、整张进设置与工作台两张共用表，所以它的规则块全部加进该插件的数（T-115）。声明共用、或页面跑在框架里，都不能把数字变成 0（门禁第一版被评审指出的绕过口）。Goals 与其他内置插件走同一套登记量测（按 `stylesheetPrefixes: ["goal-"]` 拆到按需样式包 `/assets/molis-work-plugins/goals.css`），不再按常量名特判。现行冻结值见 `tooling/gates/plugin-styles.json`。Coding 和 Form 的共用规则来自注册声明，创作台的 `as-preview-page` 和 `pb-surface` 由宿主预览页绘制。

- 文件：`tooling/gates/plugin-styles.json`，`{ note, plugins: { "<project_plugin_id>": <rule blocks> }, prefixes: { "<project_plugin_id>": [<prefix>] } }`，只许下降。搬走规则后用 `node scripts/gates/plugin-styles.mjs --update --base origin/main` 在同一个 PR 里降数。记住的 `prefixes` 只许增加；唯一的例外是构建里已不再登记的插件（整个插件删了，没有会落回共用表的样式），它的前缀随插件一起删（用户 2026-11-22 定，随 Text Stats 退役）。
- 前缀：预算里的每个插件前缀集合须与构建的 `stylesheetPrefixes` 相等，新增声明不能漏记，记过的前缀只许增加。第一次拆分只用当前声明，与生产 `splitOf` 相同；只在共享余量计数时用每个插件的「reference 记的 ∪ 当前预算记的 ∪ 构建声明的」，头部数组不能覆盖历史数组。余量不增长时，`--update` 允许新增并记录前缀，即使插件仍有正计数；删除声明和预算前缀会被拒绝，回到共享表的规则也仍可计数。
- 防止就地改预算：check 和 `--update` 对完整候选使用相同约束；有 `--base` 时 reference 是真实 merge-base 的预算，无 `--base` 时是 HEAD 已提交的预算；reference 没有文件时允许首冻结。调大数字、添加 reference 未预算的正计数插件、丢弃历史前缀均失败；check 还要求当前文件逐项等于实测，删条目只在构建里真的不再计数后允许。被拒绝的 `--update` 不写文件，原字节不变。
- 位置：CI 的 `architecture-boundaries` 任务，在 `pnpm workspace:verify`（构建）与 Page asset budgets 之后；本机 `pnpm plugin-styles:check`。退出码 2 表示构建缺失或 git 读不了，不是通过。
- 看不到的（已知限制，不是决定）：只认注册的 `stylesheet` 与 `settingsStylesheet`；宿主模块里手抄的插件规则、以及类名不以插件 id 开头且未声明 `stylesheetPrefixes` 的插件都按 0（已有非 id 前缀的框架插件如创作台 `as-`/`pb-` 已声明并纳入预算）。计数沿用 splitter 的全部选择器归属规则：`.feed-card,.other{color:red}` 留共享且不计数；只在 `:is(.feed-card){color:red}`、`:where(.feed-card){color:red}` 里出现的插件名会被剥去，也留共享且不计数。本轮不改变 splitter 或 CSS。插件规则只点名宿主元素的部分不计入；字节不在这里。
- 测试：`tests/plugin-styles-gate.test.ts` 保留增长、就地抬预算、`--update` 拒绝、新插件、删条目、缺构建、首冻结前后重复、缩小、声明共用不能藏规则。前缀场景通过最小合成 dist 数据调用生产量测和公开构建的实际 splitter/on-demand 选择，验证集合相等、合法新增、真实提交推进 main 后两步删除拒绝、历史并集，以及有/无 base 的无增长删除不写文件；最后一条跑真实仓库构建并断言实测与文件逐项相等。

## 公开 API 快照

`api/` 下每个 contracts 的 subpath（`packages/contracts/package.json` 的 `exports`）和插件 SDK 各一个文件，如 `api/contracts/platform/plugin.txt`、`api/plugin-sdk/index.txt`。别的工作区包（按根的 `pnpm-workspace.yaml` 找，测试根也一样，不写名单）只收它声明的精确 `./contract` 子路径，记在包目录下，如 `api/plugins/native/feed/contract.txt`、`api/modules/shelf/contract.txt`（BL-901）：插件或 Module 给调用方的合同；根入口、登记、样式等别的子路径不收。这些包都是 private，外部插件作者仍只装 contracts 与 SDK；快照只让工作区调用方依赖的合同变化不再悄悄发生。

- 内容：用编译器对包自己的源码做声明输出（不需要先构建，`paths` 把包名指到 `src/`，旧的 `dist/` 不会被读到），**去掉注释**。每个导出名一段，按名字排序：函数签名、接口的每个字段、常量的类型或字面值都在里面。改注释或函数体不改变快照。
- 一个名字有几条声明就写几段，一条不漏：函数的每个重载（按源码里的先后写，因为重载的顺序决定调用落到哪一个）、同名的类型和常量（`export const X = [...] as const; export type X = …`）、同一个声明以两个名字导出（别名那一段末尾注明 `exported from this entry as`）。重载的实现签名不是 API，不记。
- 辅助声明：导出的声明提到、但没有任何 subpath 导出的名字，列在导出后面（`// Declarations the exports above refer to, which no entry exports itself:`），并顺着它们再提到的名字一直找下去。找的范围是声明所在文件能看见的：本文件的声明（导出的和没导出的）、本文件按名字 `import` 的别的文件的声明、编译器写出的 `import("./x.js").Name`。例（PG-111 把 Goals 的合同搬进插件之前）：`GoalWorkEventBase` 在没有任何 subpath 导出的文件里，被三个导出的记录类型 `extends`，它加一个必填字段就是合同变了，所以列在 `contracts/modules/goals.txt` 里。某个 subpath 已经导出的名字不重复，它在那个 subpath 的快照里。
- 不记哪个文件声明了它，所以把代码在包内搬来搬去（W5-09 的纯搬动）不会改快照，辅助声明在文件里加不加 `export` 也不改；编译器写出的 `import("./actions.js").X` 记成 subpath 名。一个例外（误报，不是漏报）：被编译器这样引用、却不是任何 subpath 的源文件时，快照只能写相对包 `src/` 的路径，搬动那个文件会让快照变，跑一次 `pnpm api:update` 就清掉（diff 里只有路径）。现在入库的 33 处 `import(...)` 引用全部指向 subpath 名，没有这种情况。
- 插件 SDK 从 contracts 再导出的名字只写一行，指向承载声明的 contracts subpath（`export type { X } from "…/platform/plugin";`），所以合同变一次只在一处出现。
- 没覆盖：通过命名空间导入（`import * as ns`）到达的名字，以及这两个包以外的声明（zod、node 类型）。`tests/health-gates-api-snapshot.test.ts` 里有一条独立的核对：快照里出现的、包源码顶层声明过的大写名字，必须在某个快照里有声明。
- 校验：源码生成的内容和入库的文件有任何不同，`pnpm health:check` 就失败（新增、删除、改签名、新 subpath 没快照、已删 subpath 的快照还在、快照被手改）。`--base` 时还会在日志里列出相对 merge-base 的 API 变化，供评审读。
- 有意改 API：先改代码，再 `pnpm api:update`（即 `node scripts/gates/api-snapshot.mjs --update`），把 `tooling/gates/api/` 的变化提交，并在 PR 里写这个变化对插件和调用方意味着什么。`--update`（数字基线）不会改快照。
- 只查不写：`node scripts/gates/api-snapshot.mjs`。
- 目前只覆盖 contracts 与插件 SDK。插件还依赖 design-system 与 storage；要加就在 `scripts/gates/api-snapshot.mjs` 的 `API_PACKAGES` 里加一行。

## 静态检查（Biome）

W1-09。工具是 Biome（根 `biome.jsonc`，锁文件里一个精确版本的 devDependency）；门禁是 `scripts/gates/lint.mjs`，随 `pnpm health:check` 跑，对照 merge-base，口径与上面的「按文件计数」完全一样：每个文件每条规则一个数，新文件从 0 开始，只许减少，PR 里改 本地快查、`--update` 都放不过变大的。只做检查：不开格式化，也不整理 import，所以不会有整仓重排。

**为什么是 Biome，不是 ESLint**：一个二进制，锁文件只多一个包（ESLint 要 eslint、typescript-eslint、解析器一整棵树）；整仓约 2 秒（ESLint 要类型信息的规则得先给七十多个 tsconfig 建程序，还要先 build）；merge-base 没有检出目录可以跑，Biome 能在一个只放被跟踪文件的临时目录里跑，两边用同一份配置量，ESLint 的类型感知规则做不到；仓库自己的两条规则用 GritQL 插件写（`tooling/gates/lint/`），不需要写 JS 插件。代价：没有浮动 promise 的类型检查器级别精度，见「看不到的」。

| 键（本地快查） | 规则 | 口径 | 关掉的地方 |
| --- | --- | --- | --- |
| `emptyCatches` | 插件 `molis/no-empty-catch` | 块里既没有语句也没有注释的 `catch` 子句。Biome 自带的 `noEmptyBlockStatements` 不用：它还报每个空函数（481 处对 4 处），是另一件事 | 无 |
| `unknownCasts` | 插件 `molis/no-double-cast` | `x as unknown as T`、`(x as unknown) as T`（括号层数不限）、`<T><unknown>x`，也包括混合写法 `<T>(x as unknown)`、`(<unknown>x) as T`（W1-04 的语法树计数不数这两种，现有文件里一处也没有，所以那些文件的逐文件数字不变）；单独的 `as unknown`、`as any as T` 不算 | 无 |
| `floatingPromises` | `nursery/noFloatingPromises` | 没有 `await`、没有返回、没有 `.catch`/`.then` 处理、也没写 `void` 的 promise。有意丢掉就写 `void` | 无 |
| `explicitAny` | `suspicious/noExplicitAny` | 显式写出的 `any`（含 `as any`、`Array<any>`）；要用 `unknown` 再收窄 | 无 |
| `consoleCalls` | `suspicious/noConsole` | `console.*` 调用（遗留的调试输出）。宿主里需要日志的地方以后走结构化日志（路线图 W5-13） | `scripts/**`、`apps/cli/**`、`apps/desktop/launchers/**`、`tooling/plugin-cli/**`、`server/tooling/**`：这些程序的工作就是往终端打印 |
| `debuggerStatements` | `suspicious/noDebugger` | `debugger` 语句 | 无 |
| `lintParseErrors` | Biome 的解析错误 | 有语法错误的文件（每个文件记 1，不管报了几处）。Biome 遇到语法错误会恢复并继续检查读得懂的部分，别的规则照样在这个文件上跑（`continuity-demo.mts` 就同时有一处解析错误和一处空 `catch` 记录）；但恢复可能跳过一段：没有结束的模板字符串会把后面整个文件吞成一个词，之后的内容什么规则都看不到。所以记数，不让它当作干净的文件通过。已知的限制：一个已经带着记录的有语法错误的文件，每个文件只记 1，所以它再多一处语法错误（比如没有结束的模板字符串，把后面的内容吞掉）数字不变、后面的内容也没人查；遇到这种文件要把它修好并从基线里去掉，不要在它上面继续写。现在有 `server/tooling/continuity-demo.mts`：`const` 里 `projectId` 声明了两次，是 `board_id` 改名时留下的坏演示脚本 | 无 |
| `lintSuppressions` | `biome-ignore` 注释 | 压制规则的注释本身。每条规则都有不用压制的写法，所以压制也不许增加 | 无 |
| `lintPolicy` | `biome.jsonc` 的形状 | 与 merge-base 的比较：见下面「规则集只许变严」 | |

**扫描范围**：被 Git 跟踪的 `.ts`、`.mts`、`.mjs`，在 `apps`、`horizontal`、`modules`、`packages`、`plugins`、`server`、`tooling`、`tests`、`scripts`、`examples` 之下（不含 `.d.ts`、`dist`、`node_modules`）；`docs/` 里的原型和 `specs/archive/` 不是交付的代码，不查。门禁把这些文件和 `biome.jsonc`、插件文件拷进一个临时目录再跑 Biome，所以结果只取决于被跟踪的文件和锁定的 Biome 版本，在哪台机器、CI 里、merge-base 上都一样，不依赖 `node_modules` 或构建产物。

**规则集只许变严**（`lintPolicy`）：头和 merge-base 都用头的 `biome.jsonc` 去量，所以规则一松，两边的数字一起“降”（有时到 0），数字本身看不出来，像是改善。因此配置要单独比：门禁把 `biome.jsonc` 读成一份摘要（哪条规则在哪里是 error、哪些目录把它关了、排除了哪些文件、检查范围的正向列表、有哪些插件），与 merge-base 的摘要比。去掉一条规则、改成 `warn`、给某个目录新关一条规则、在 `overrides` 里用 `linter.enabled: false` 给某个目录整个关掉检查（那一个设置就让该目录所有规则的数字归零，两边一起）、新加排除、把全局规则改成只对某个包生效、从 `files.includes` 里去掉一个目录的写法、给 `linter.includes` 加上限制或去掉里面的一项（检查到的文件变少）、删掉插件，都失败。换成更宽的写法也算“去掉了旧的”：保留旧的再加新的，或者改门禁。`files.includes` 的正向条目还必须正好是门禁拷进检查的那几个目录（`LINT_ROOTS`，一项不多一项不少；`!` 开头的排除不算），不然 `pnpm lint`（原地跑，查每一个正向条目）和门禁（只数 `LINT_ROOTS`）看到的文件不一样；多出来的条目或少一个都直接失败，不论 merge-base 怎么写。要新增一个代码目录，`LINT_ROOTS` 和 `files.includes` 一起改。

**`overrides` 的先后顺序门禁不建模，所以拒绝顺序会起作用的写法**：Biome 按书写顺序应用 `overrides`，后面的覆盖前面的；而摘要里的集合是排好序的，同样两条 override 换个顺序，对比较来说是同一份配置。于是一个 PR 在已有的例外后面加一条更严的 override（比较认为是变严），下一个 PR 把两条换位，例外就复活了，两边的数字一起降，什么都看不出来。因此两条 override 对同一条规则（或对 `linter.enabled`）设不同的级别、而它们的目录可能重叠时，直接失败，不论 merge-base 怎么写。判断“可能重叠”很保守：只有两个目录的字面路径前缀分叉（`scripts/**` 与 `apps/cli/**`）才算不重叠；第一段带通配符或花括号（`**/x`、`{apps,packages}/**`）、没有 `includes`（整个树）、一个目录在另一个里面（`packages/**` 与 `packages/a/**`）都算重叠。要收紧一个例外，就把目录从那条例外的 `includes` 里去掉，不要在后面再加一条 `error`；同一条规则设两次同样的级别、或两条不同的规则不受影响。

**门禁只认它读得懂的设置**：规则只写级别（`"error"`、`"off"` 或 `{ "level": … }`）。规则选项（`noConsole` 的 `options.allow` 列上所有方法就一个 `console` 也不数）、按语言的开关（`javascript.linter.enabled: false` 让 Biome 一条诊断也不出）、`domains`、`extends`、override 里的规则预设、插件的对象写法，以及其他没列出的设置，一律拒绝，不是忽略；要用其中一项，先改 `scripts/gates/lint.mjs` 的 `policyOf` 让门禁读懂并比较它。嵌套的 `biome.json[c]` 同样拒绝（门禁只读根配置）。`biome.jsonc` 里开了一条没有对应计数的规则也失败：先在 `LINT_RULES` 里加计数。插件文件（`tooling/gates/lint/*.grit`）的内容是计数的口径本身，和 `scripts/gates/*.mjs` 一样：改它就是改门禁，要过评审，`tests/health-gates-lint.test.ts` 的定义用例钉住它的行为。

**工作树**：其他会话的工作树都在 `.claude/worktrees/` 下，每份带一个 `"root": true` 的 `biome.jsonc`。`vcs` 是关的，Biome 不读 `.gitignore`，在主检出里会走进去、发现第二份根配置，报 `Found a nested root configuration` 然后一个文件都不检查（`pnpm lint` 和编辑器扩展都这样）。所以 `files.includes` 里有 `"!!.claude"`（强制忽略，扫描器根本不进这个目录）。写成不带 `**/` 的锚定写法是有意的：`"!!**/.claude"` 也能解决主检出的问题，却会匹配到本身就在 `.claude/worktrees/` 下的检出路径里的 `.claude`，在工作树里跑 `pnpm lint` 就变成检查 0 个文件（Biome 2.5.14 实测）。`tests/health-gates-lint.test.ts` 在两处都真跑一遍 Biome。这个条目是 `biome.jsonc` 入库时带来的，所以不算「新排除」；以后再加排除仍然失败。

**按包开一条新规则**：不要一次开全仓。先在 `LINT_RULES` 里加计数，再在 `biome.jsonc` 的 `overrides` 里只对一个包把它设成 `error`（`"includes": ["packages/storage/**"]`），该包现有的违规按文件冻结进基线（`--update --base origin/main`），之后每个包清理完或确认没有违规就加进来；全部包都开了之后把规则挪到 `linter.rules` 的顶层并删掉 override。反过来，要对某个目录关一条规则，是 `overrides` 里的一项，写明理由，并且是改门禁本身，要过评审。

**看明细**：`pnpm health:check` 失败时会写出文件和行号。`pnpm lint` 直接跑 Biome（`biome lint --max-diagnostics=none`，在工作树里原地跑，列出每一处，含基线已接受的；Biome 默认只打印前 20 条，所以脚本里关掉了这个上限。基线里有已接受的违规，所以它的退出码不是 0；编辑器装 Biome 扩展读同一份 `biome.jsonc`），原地跑能看到临时目录里看不到的（见下）。加一条定义要同时改：`scripts/gates/lint.mjs`（`LINT_RULES`）、`biome.jsonc`、本节的表，并在 `tests/health-gates-lint.test.ts` 里加定义用例和突变用例。

**看不到的**（已知限制，不是决定）：
- `noFloatingPromises` 沿着文件之间的相对 import 找 promise，不会穿过包名：调用另一个 workspace 包导出的 async 函数没有被 await，临时目录里看不到（要先 build 出 `.d.ts`，门禁不依赖构建）。构建之后原地跑 `pnpm lint` 能多看到 1 处（`prologue-node.ts` 里 Prologue SDK 的方法，类型来自 `node_modules`），其余都在树里。Biome 的这条规则还在 nursery，版本固定，升级前先在 `tests/health-gates-lint.test.ts` 里看定义用例。
- `async` 回调传给期望同步返回的位置（`noMisusedPromises`）不查：这个版本的 Biome 把 `if (pending) return pending` 这种“可能为空的 promise 缓存”也报成错误（27 处误报），没法用。
- 浏览器脚本（写成模板字符串的客户端程序）Biome 看不到：那里的空 catch 仍由 `emptyCatchesInScripts` 数，其余规则没有对应物。
- 没有检查未用变量与导入：`tsc` 的 `noUnusedLocals` 已经在每个包里查了；`tests/` 与 `scripts/` 不在任何 tsconfig 里，没有类型检查（路线图 §4.16 记了 798 处）。

## Rust、Swift、shell 与 Python

`scripts/gates/native-checks.mjs`（开头的注释是口径的出处）。这几项不是数字，没有基线：通过，或者失败，每个告警都算错误。CI 里 `native-checks` 任务（macOS）跑 Rust 和 Swift，`shell-checks` 任务（Linux）跑 shell 与 Python，两个都在 `Verify` 的 `needs` 里；本机 `node scripts/gates/native-checks.mjs rust|swift|shell|python`。

**`native-checks` 只在相关改动时跑**（用户 2026-11-04 在弹窗里批准；改 CI 属红线，已问过）。原因：GitHub 的 macOS arm64 托管机器容量不够，任务排了约 40 分钟也领不到机器（「The job was not acquired by Runner of type hosted even after multiple attempts」），随后被取消，`Verify` 跟着红，PR 和合并队列里的条目都被堵。做法照 `security-invariants`、`product-subset` 已有的写法：`test-selection` 作业（`scripts/ci-test-selection.mjs`）多出一个 `native_mode`（`whole` 或 `none`），`native-checks` 的条件和 `Verify` 都读它：

- **只有选择明确说 `none` 才放行**：事件是 `pull_request` 或 `merge_group`，`test-selection` 成功，`native_mode` 是 `none`，`native-checks` 被跳过，`Verify` 才算通过。选择作业失败、取消、被跳过，或 mode 为空、未知，`native-checks` 照旧要跑，跳过也不通过。直推 main、每晚和手动运行不看选择，照旧跑；合并队列已验过的 push main 照旧由 `queue-check` 放行（现行逻辑没动）。
- **合并队列里也按同样的规则跳过**：`test-selection` 因此也在 `merge_group` 上跑（队列里的 `security-invariants`、`product-subset` 不读它，照旧整套）。它对队列条目用 `--base HEAD^1`，比的是这一条自己的改动。
- **照旧要跑的改动**（`scripts/ci-test-selection.mjs` 的 `NATIVE_RUN_WHEN`；名单宁可宽，不可漏；改名按新旧两个路径都看；删除也算）：`apps/desktop/` 和 `apps/local-host/native/` 下任何文件；任何 `.rs`、`.swift`、`.sh`、`.py`；`.github/workflows/`；`scripts/gates/native-checks.mjs`、`tests/native-checks.test.mjs`、`scripts/ci-test-selection.mjs`、`scripts/script-paths.mjs`；`Cargo.toml`、`Cargo.lock`、`rust-toolchain(.toml)`、`clippy.toml`、`rustfmt.toml`（任何目录）和 `.cargo/`；仓库根目录下不是 Markdown 的文件。其余（文档、spec、原型、产品的 TypeScript、测试、技能）跳过。
- **要加新的触发路径**：改 `NATIVE_RUN_WHEN`，并在 `tests/ci-test-selection.test.ts`（RAC-1766）的清单里写出这个文件；工作流这一半钉在 `tests/ci-queue-verified.test.ts`（RAC-1907）。

| 检查 | 命令 | 范围与说明 |
| --- | --- | --- |
| Rust 格式 | `rustfmt --check` | 所有被跟踪的 `.rs`，按各 crate 的 edition 检查。只接受 `RUST_CRATES` 登记的 `apps/desktop`、`apps/sync-worker` 和 `server/src/sync`，其他位置直接失败 |
| Rust 静态检查 | `cargo clippy --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets --locked -- -D warnings` | 要编译 crate，所以在 macOS 上跑。CI 用 `RUSTUP_TOOLCHAIN` 固定 Rust 版本（clippy 每个版本都会新增 lint，`-D warnings` 跟着“stable”走会让每次发布变红）；换版本是单独的改动，同一个 PR 里清掉新告警。本机用已装的版本，新版本可能多报 |
| Rust 同步 Worker 与服务端模块 | `cargo clippy --manifest-path apps/sync-worker/Cargo.toml --target wasm32-unknown-unknown --all-targets --locked -- -D warnings` | 对 `server/Cargo.toml` 运行相同命令。使用实际部署的 WASM 编译目标，不回退为本机目标；CI 为同一固定 Rust 版本安装 WASM 标准库，并缓存三个 crate。缺少目标或编译告警均失败。不部署 Worker、不修改 D1 |
| Swift 类型检查 | `swiftc -typecheck -parse-as-library -target <arch>-apple-macosx14.0 MolisMaterial.swift`；电脑助手的四个源文件一起 `swiftc -typecheck` | 原生素材提取器与电脑助手。每个被跟踪的 `.swift` 都要登记在脚本的 `SWIFT_UNITS`，否则失败 |
| shell | `shellcheck --severity=warning` | 所有被跟踪的 `.sh`，和第一行是 sh/bash 的无后缀文件。告警和错误失败，风格提示不失败 |
| Python | `python3 -I`，`ast.parse` | 被跟踪的 `.py`（现在没有；实验插件的工作进程 2026-10-10 随插件删除）必须能解析；不写 `__pycache__`。只查语法，没有 linter |

工具缺失是退出码 2，不是通过。规则本身在 `tests/native-checks.test.mjs`（纯 `node:test`，不需要装依赖）里各被故意违反一次；本机没有的工具对应的用例会跳过并说明（shell 用例另有一个替身 shellcheck，验证“交了哪些文件、严重度参数、失败的退出码”）。

本机的 Rust 测试 `cargo test` 不在 CI 里：有两个测试用纳秒时间戳给临时目录命名，并行时偶尔撞名（`shelf_http`、`context_directory_files`）。

## 公开状态词汇与声明

公开状态表 `packages/contracts/src/platform/state-vocabulary.ts` 与状态机安全不变量测试（`tests/security-invariants-state-machine-declarations.test.ts`）完整保留；原先挂在 `pnpm health:check` 上全仓扫描导出联合的慢报告脚本 `scripts/gates/state-vocabulary.mjs` 已于第 100 批 `100-2`（决定 58）移除。

## 测试类型检查增量清零（`scripts/gates/test-typecheck.mjs`）

第 100 批 `100-2`（决定 58）新增 `pnpm typecheck:tests:check`（CI `gates` 作业运行 `node scripts/gates/test-typecheck.mjs --base "$base"`）：运行 `tsc --noEmit -p tooling/types/tsconfig.tests.json`，按测试文件统计 TS 错误并与 `tooling/gates/test-typecheck-baseline.json` 对照。新测试文件从 0 起，已有文件只许减少；相对 merge-base 禁止在基线里调高任何文件的错误上限。修完后用 `node scripts/gates/test-typecheck.mjs --update --base origin/main` 收紧基线。验证：`node scripts/run-tests.mjs tests/health-gates-test-typecheck.test.ts`。
