# B2 · 插件自己的报错词（统筹 12-04 选 A）接口约定 —— 给 C 线读

> 状态：写在 `claude/b2-run-undo`（工作树 b2-undo），未推；与流程运行页撤销同一个 PR。C 改 `ui-error-words.ts` 时按下面的约定合并即可，不用来回发消息。

## 新增的两个函数（`apps/local-host/src/ui-error-words.ts`）

- `pluginRefusalWords(body, reader, localeOverride?) → string | null`
  - `body`：`{ text_key?, text_args? }`（SDK `actionErrorBody` 留下的字段）。
  - `reader`：`PluginTextReader`（`@molis-ai/molis-work-ui-host`），**由调用方按调用上下文给**：宿主自己调的是哪个插件的路由，就给那个插件正在运行的激活的 reader（`runningPluginText(platform, { plugin_id, install_id })?.reader`）。不从 body / details 里读任何身份。
  - 只认：`text_key.trim()` 以 `reader.textOwner.prefix + "."` 开头（Manifest `ui.locales.text_prefix`），且该插件**当前语言**那份语言文件里有这个键（按 tag → 小写 → 基础语言依次找，**不回落到插件默认语言**）。
  - 参数：沿用 `actionErrorTextArgs`（只留字符串与数字）+ `createTextReader(...).text()`，按文字填入，不拼 HTML、不存译文。
  - 其余一律 `null`：别的主人的键、`workbench.*`、`common.*`（仍走原来的 `sharedRefusalWords`）、没声明的前缀、自由文本。
- `withPluginRefusalWords(status, body, reader, localeOverride?) → body`
  - status ≥ 400 且 `pluginRefusalWords` 有词时，把 `error` 换成该词；否则原样返回。之后照旧进 `localizeWebErrorBody`（回落按 kind 的通用句、技术泄漏清洗、错语言替换都不变）。

## 接入点（只这两处）

- `plugin-route-operations.ts` `dispatchRuntimePluginRoute`：JSON 路由的拒绝在 `sendLocalWebJson` 之前过 `withPluginRefusalWords`。
- `plugin-route-stream.ts` `answerPluginRouteStream(response, dispatch, stop, words?)`：新增可选第 4 参 `words: () => PluginTextReader | null | undefined`，只对插件返回的拒绝行生效；Host 自己抛的错（`errorLine`）不变。`artifact-library-http.ts` 两处不传（宿主自己的路由）。

## 没动的

- `PLUGIN_BODY_TEXT_PREFIXES`、`sharedRefusalWords`、`resolveActionErrorText`、`localizeActionErrorResponse`、`native-plugin-http.ts` 都没改；C 收窄 `common.error.*` 只影响 `sharedRefusalWords` 那条，与本函数互不相交。
- 动作服务出口（助理 / MCP 调插件动作失败）本批没接：那里仍按现在回落。要接时同一个函数，reader 取被调动作所属插件的激活。

## 安全登记

`docs/system/SECURITY-INVARIANTS.md` 没有断言「出口只认 common.*」的行，故不是 S- 改动。拒绝用例在 `tests/action-error-model.test.ts`「a Runtime route refuses in its plugin's own words …」：别的主人、`workbench.*`、没声明的前缀、报错里伪造身份（`details.owner/plugin_uuid` 指向另一插件）都不认；`common.error.*` 照旧可读。
