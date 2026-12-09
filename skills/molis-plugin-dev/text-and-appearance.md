# UI Text, Locales & Appearance

Plugins declare **what to say**; the platform supplies the active language, skin, and font from context. Feature code uses only `t`, `format` (`@molis-ai/molis-work-plugin-sdk/ui`), and semantic CSS variables — never reading locale, inspecting theme attributes, or threading locale arguments through business functions.

Built-in, dev preview, and installed plugins share one locale-pack contract (`zh`, `en`, `ja`, extensible to N locales). Preview with `molis-work plugin dev --locale <lang>`, and check all declared locales with `molis-work plugin pack`.

## Four Categories of Text

| Category | Examples | How to handle |
| --- | --- | --- |
| UI phrases | Titles, buttons, hints, empty states | `t("<prefix>.<place>.<element>", args)`; dates/numbers via `format` |
| Persisted system text | Sync outcomes, notifications, error records | Store `OwnedTextRef` / `TextRef` (`key` + `args`), never pre-translated text; render via `t` at display time |
| Long-form model text | Skills, prompts, methods | Single-source English Markdown files (`prompts/<id>.md`, `skills/<id>/SKILL.md`), never inside UI locale JSON; Host injects `reply_language` |
| User content | Project names, notes, chats | Never translate; pass verbatim as parameters |

<a id="writing-ui-copy"></a>
## Writing UI Copy

Write for **everyday people with zero AI or programming background**. Every screen must communicate immediately: **what this is, how it affects me, and what I can click next** — completely faithful to real product boundaries while translating system concepts into plain human words (see [`PRODUCT.md`](../../PRODUCT.md), [`DESIGN.md`](../../DESIGN.md), and [`docs/system/GLOSSARY.md`](../../docs/system/GLOSSARY.md)).

### Five Calibration Rulers & Two Audience Tiers

All locales (`zh`, `en`, `ja`, and future locales) follow five rulers — **warm & human, concise, accurate, neutral, and appropriately scoped**:

1. **Warm and human**: Speak directly ("you" / 「你」). Avoid stiff bureaucratic phrasing (`此…`, `该…`, `予以`, `尚未`, `暂无`, `如需`, `已被拒绝`, `未能完成操作`). On errors or pauses, reassure the user that existing work is safe before offering the next step. Use natural US English with contractions (`isn’t`, `hasn’t`, `couldn’t`; US spelling `authorized`, `judgment`, `canceled`) and polite, restrained Japanese `です・ます` (concise verb/noun buttons like `キャンセル`, `保存`, `再試行`, `確認が必要です`).
2. **Concise and quiet**: Cut empty filler ("You can...", "This page lets you...", "Are you sure you want to...", "Please click..."). Never repeat the parent heading, overuse exclamation marks, or stack caveats.
3. **Accurate to real boundaries**: Read-only says read-only; snapshots say they do not update with the source; uncertain outcomes say "not sure yet — check first"; disabling is never called deleting; stopping is never called revoking. For unavoidable third-party terms, write plain words first with the industry term in parentheses (e.g. `Key (API Key)` / `密钥（API Key）`).
4. **Neutral and trustworthy**: Never alarmist, patronizing, or dismissive of irreversible risk — state consequences and preserved data plainly before deletes, overwrites, or external sends.
5. **Right level of detail**: Follow **What happened → Reassurance / impact → Next step**. Never expose raw error codes (`MODEL_HTTP_ERROR`, `SYNC_*`), AJV/JSON field paths (except the single field name named by the platform input-mismatch phrase), internal process IDs (`Gate G1–G6`), architecture jargon (`host`, `cursor`, `provider`, `caller`, `stand-in`, `thread`, `runtime payload`), local file paths, or dev commands. Keep technical details behind the copyable diagnostic ID (`call_id`) and **Settings › Diagnostics**.

Audience tiers:
- **Tier A · Everyday surfaces (default)**: Onboarding, shell, Assistant, Goals, Inbox, Feed, Schedule, Risk, Work Brief, Todo, Lingguang, Pages, Forms, PPT, Dataset, Jelly, Cognia, Shelf, Images, Issues, Plugin Studio, Workflows, and general settings — **zero AI or engineering jargon** (`Runtime`, `Agent`, `Prompt`, `Context`, `Snapshot`, `Receipt`, `Provider`, `Caller`, `Cursor`, `Sandbox`, `Process`, `Shell`).
- **Tier B · Developer surfaces**: `Coding`, `Git`, `Diff`, advanced model protocol settings, external `MCP`/`CLI`, and Diagnostics — keep standard developer terms users actively look for (`Git`, `worktree`, `staging area`, `PR`, `MCP`, `CLI`, `API Key`, `Base URL`), while keeping status explanations, risk notices, and recovery steps in calm plain language.

### Internal Jargon → Plain User Copy Table

| Avoid in everyday UI | Write instead |
| --- | --- |
| Host / host settings / `Runtime payload` | `Molis Work`, the app, or direct path "Settings › …"; "Incomplete installation files" |
| Authoritative state / projection / cursor / generation | Current record, list/preview, shared run record, sync progress, version |
| Provider / caller / stand-in / gates G1–G6 | Installed feature / current page, test simulation (does not touch real data), automatic checks |
| `Runtime` / local `Runtime` | **External AI tool** (or exact app name: `Claude Code`, `Codex`) |
| `Agent` / built-in vs external `Agent` | **AI** (or **Assistant** for bottom-bar assistant); **Built-in AI** vs **External AI tools** |
| Sub-agent / atomic task | **Sub-task** (`子任务` / `sub-task` / `サブタスク`) |
| `Prompt` / `Runtime Prompt` | **AI instructions** (image prompts: **Image description**; dedicated settings: **Instructions (Prompts)**) |
| Context / context window exceeded | **Reference material / conversation**, **Too long for the current AI model to read at once**, **Summarize earlier messages** |
| Bare `tokens` | **AI length limit (tokens)** |
| Snapshot / receipt | **Saved copy** / **Action result** |
| Workspace / input dir / output dir (project folders) | **Folder / linked folder**, **Default working folder**, **Default location** (`outputs/<project_id>`), switches **Read-only / Read-write** (Git keeps worktree/staging) |
| `Functions` / `Connectors` / methods (when meaning Skills) | **Judgment rules**, **Service connections**, **Skills** (`技能` / `Skills` / `スキル`) |

### Trilingual Tone Benchmarks (`zh` / `en` / `ja`)

| Scenario | Simplified Chinese (`zh`) | English (`en` · US natural) | Japanese (`ja` · polite `です・ます`) |
| --- | --- | --- | --- |
| Invalid/expired model key | 模型的密钥无效或已过期，到「设置 › 模型」检查一下就可以继续。 | Your model key isn’t valid or has expired. Check Settings › Models to continue. | モデルのキーが無効か期限切れです。「設定 › モデル」で確認すると続行できます。 |
| Model temporarily unreachable | 模型服务暂时连不上，已有内容都保留着，稍后再试一次即可。 | The model service is temporarily unavailable. Your content is safe — try again in a moment. | モデルサービスに一時的に接続できません。入力内容はそのまま残っていますので、少し待ってからもう一度お試しください。 |
| Session expired | 登录已过期，重新登录后就可以继续。 | Your session expired. Sign in again to continue. | ログインの有効期限が切れました。もう一度ログインすると続行できます。 |
| Generic failure | 这次没能完成，请稍后再试。 | Couldn’t complete that right now. Please try again. | 処理を完了できませんでした。少し待ってからもう一度お試しください。 |
| Quit confirmation title | 退出 Molis Work？ | Quit Molis Work? | Molis Work を終了しますか？ |
| Common controls/states | 取消 / 保存 / 重试 / 需要你确认 | Cancel / Save / Retry / Needs your review | キャンセル / 保存 / 再試行 / 確認が必要です |

### Nine Element Formulas

| Element | Formula | Punctuation & style |
| --- | --- | --- |
| Page & section titles | Object or verb-object phrase; never repeat tab name | No trailing period; English Sentence case |
| Lead & setting descriptions | What it controls + how it affects you | Single short clause without period; multi-sentence normal periods |
| Buttons, menus, action cards | **Concrete verb + object** (verb alone when target is unambiguous) | No period; Sentence case; never generic "Confirm" / "OK" |
| Status labels | Align with [`STATE-VOCABULARY.md`](../../docs/platform/STATE-VOCABULARY.md) 21 families | Concise, no punctuation |
| Empty state (`mw-empty`) | Title "No `<items>` yet" + one plain line + next button | Title without period; avoid "No data" |
| Confirm dialog (`mw-dialog`) | Title `Verb “{name}”?` + ≤ 2 sentences on impact & preserved data + Cancel left / verb right | Never "Are you sure you want to perform this operation?" |
| Errors & blocks | What failed + existing content is safe + clear next step | Zero internal field names or model jargon |
| Permission `reason` | `Read/modify <specific data> to <user-visible purpose>` | Single line, no period |
| Action catalog `title` / `description` | Verb-object title + plain description of effect | Never raw JSON syntax like `pass {}` |

### Punctuation, Typography & Copy Audit

- Quote UI element names with `「…」` in `zh`/`ja` and curly `“…”` + `’` in `en` (naturally avoiding forbidden raw `"` / `'` in locale JSON). Separate navigation paths with ` › ` (spaces on both sides).
- English uses **Sentence case** everywhere (`Goal`, `Inbox`, `Feed`, `Pages`, `Forms`, `Dataset`, `PPT`, `Shelf`, `Jelly`, `Cognia`, `Coding`, `Git`, `Diff`, `Schedule`, `Work Brief`, `AI`, `Skill`, `MCP`, `Molis Work` capitalized); use `turn` (not `round`) and `sub-task` (not `subtask`).
- Japanese plural entries use `{ "plural_arg": "count", "forms": { "other": "…" } }` preserving `{count}`. Platform CSS routes `:lang(ja)` to native Japanese system font stacks with zero extra font bytes.
- **Attachments & unsupported file copy**: Image uploads impose no per-turn count or total-byte business cap; single images over `5 MiB` are proportionally compressed client-side first (if still over a physical/upstream limit, explain plainly whether count, total size, or a single image hit the limit). When the OS provides an empty MIME type, detect by file extension. When a document format is not directly supported by a target (such as `.xlsx` or `.pptx`), explain calmly in plain language and suggest saving as a supported format (spreadsheets → CSV or PDF; slide decks → PDF or plain text) — never surface raw `UNSUPPORTED_MIME`.
- Run `node scripts/gates/translations.mjs --missing` and `node scripts/audit-ui-copy.mjs` after every locale edit (monorepo contributors).

### On-Demand Help & Pre-Action Facts

Declare help topics in `manifest.ui.help` (`default_topic`, `topics[].{ id, title, first_visit_tip?, sections[] }`) using plugin `TextRef` keys; the Host mounts the unified "Help" button automatically (validate via `uiHelpDeclarationProblems(manifest)`). Always render external sends, model/image billing, permission changes, and irreversible consequences directly ahead of the action button via `renderPreActionFacts` (`.mw-facts`) — never hidden inside collapsed help.

## Authoring a Multilingual Plugin

`molis-work plugin create` scaffolds `ui.locales` and `locales/{en,zh,ja}.json` ([examples/plugin-sample/](../../examples/plugin-sample/)).

**1. Declare `ui.locales` in `manifest.json`**:

```json
"ui": {
  "contributions": ["6f1c2a9e-3b7d-4e58-9a21-0c4d8e7f5b36.main"],
  "locales": { "default": "en", "available": ["en", "zh", "ja"], "text_prefix": "greeting" }
}
```

- `ui.locales` accepts only `default`, `available`, and optional `text_prefix` (lowercase letters/digits/hyphens, never `common` or `workbench`; omitting defaults to `plugin_uuid`, as in Studio-authored plugins). Legacy `ui.messages` / `ui.translations` are rejected.
- Partition deletion labels (`databases.partition.deletion.label`) may reference a parameterless single-line plugin locale key (≤ 200 chars, required in default locale).

**2. Provide one `locales/<lang>.json` file per declared locale**:

```json
{
  "format_version": 1,
  "owner": "6f1c2a9e-3b7d-4e58-9a21-0c4d8e7f5b36",
  "locale": "en",
  "messages": {
    "greeting.main.title": "Greeting",
    "greeting.main.hello": "Hello, {name}",
    "greeting.main.unread": { "plural_arg": "count", "forms": { "one": "{count} new note", "other": "{count} new notes" } },
    "greeting.main.level": "Peak level {level} m, {at}"
  }
}
```

- `owner` is the full `plugin_uuid`; `locale` matches the filename; do not put `text_prefix` inside locale JSON files.
- Keys follow `<text_prefix>.<place>.<element>` (2–5 lowercase segments, whole sentences — never concatenate half-sentences).
- Every locale must use the exact same `{param}` names. Plurals use `{ "plural_arg": "count", "forms": { ... } }` with `{count}` in every form.
- **Locale strings forbid `<`, `>`, `&`, `"`, and `'`**: use `’`, `“ ”`, `and`, `›` in templates and pass dynamic user strings via `{param}`.

**3. Use `t` and `format` in code**:

```js
import { t, format, numberArg, dateArg } from "@molis-ai/molis-work-plugin-sdk/ui";

const team = "Tom's R&D team";
render() {
  return `<h2>${t("greeting.main.title")}</h2>`
    + `<p title="${t("greeting.main.hello", { name: team })}">${t("greeting.main.hello", { name: team })}</p>`
    + `<p>${t("greeting.main.unread", { count: 3 })}</p>`
    + `<p>${t("greeting.main.level", { level: numberArg(12345.678, "decimal"), at: dateArg("2026-11-08T21:15:00Z", "datetime") })}</p>`
    + `<time>${format.date("2026-11-08", "date")}</time>`;
}
```

- Use `t(...)` when interpolating into HTML text/attributes (escapes once after parameter substitution).
- Use `t.text(...)` for DOM APIs that escape automatically (`textContent`, `el.title`, `renderButton({ label })`); **never interpolate `t.text(...)` into raw HTML**.
- Pass numbers/dates inside sentences via `numberArg(n, style?)` / `dateArg(at, style, { time_zone? })` (never pass `format.*` HTML output into `t(...)` or it double-escapes). Standalone HTML formatting uses `format.number` / `format.date` (`date`, `time`, `datetime`, `time-with-seconds`, `datetime-with-seconds`, `relative`, `weekday`, `month-day`).
- Missing keys render the platform fallback and log once to stderr (`"area":"ui-text","event":"text-missing"`).

**4. Preview & check**: Run `molis-work plugin dev <dir> --state <dir> --locale <lang>` across `zh`, `en`, and `ja`, and `molis-work plugin pack` to verify all declared locales together (missing non-default keys appear as `locale_notes` and fall back to `default`).

## Background Work, Error Translation & Testing Locales

- Requests/actions receive active request locale; background tasks start with the Home's latest locale. Store `OwnedTextRef` for deferred notifications.
- Throw structured `ActionError(code, kind, details)` (`defineErrorCodes`); Host exits translate to `common.error.*` in the active locale. Custom user-facing refusal copy passes `{ key: "<prefix>.error.<reason>", args }` validated by `pluginMayNameTextKey(key, textPrefix)` (only your prefix or allowed `common.error.<kind>` / `common.scene-mismatch.*` / `common.input-mismatch.*`).
- In unit tests, load packs with `const owner = pluginTextOwner(manifest); parseLocalePack(text, { owner, file })` and install with `installTextForTest({ packs, locale, owners: [owner] })`.

## Never Branch on Translations

- Never write binary `zh`/`en` checks (`navigator.language`, `currentLocale === "en"`), hardcoded `Intl.DateTimeFormat("zh-CN")`, `.toLocaleString("en-US")`, `<html lang="zh-CN">`, or `.join("、")`.
- Never take "today" as `new Date().toISOString().slice(0, 10)` (that is the UTC day, wrong before 08:00 in Shanghai and on American evenings) or start every week on Monday. Use the SDK's `localDate(at?, timeZone?)` and `addLocalDays(date, days)` for calendar days, and `firstDayOfWeek(activeUiIntlLocale())` for the week's first column (`renderCalendar` already follows it).
- Never compare `t(...)` output, cache translated strings in module closures, or persist translated strings into business data.
- Language switching saves drafts (`host.drafts` / `formDraft` / `saveOnDraftFlush`, see [ui.md](ui.md#unsubmitted-text-survives-a-reload)) and reloads the page cleanly.

## Colors & Fonts

Use only semantic tokens (`--ink`, `--muted`, `--paper`, `--line`, `--accent`, `--action`, `--font`, `--font-mono`, `--weight-body`, `--weight-title`, `--r-control`, `--r-card`, `--dur-move`, `--ease-quint`) from [`packages/design-system/resources/`](../../packages/design-system/resources/) — never read `data-skin` or `data-resolved-theme` in business code.

<a id="catalog-and-connection-service-text"></a>
### Catalog, Artifact & Connection Service Text

Manifest display fields (`name_text`, `summary_text`, view `title_text`, `composer_source.title_text`, `intake.*_text`, `artifacts.produces[].title_text` [≤ 80 chars], `permissions[].reason_text`, `read_groups[].{title_text,description_text}`, `actions[].action.{title_text,description_text}`, and integration connection-service titles/hints/labels) all accept parameterless single-line plugin `TextRef` keys required in the default locale. Action providers resolve `title_text` + `title_args` in the reader's locale; model instructions use `PromptPlaceText[]` (`{ key, args?, fallback? }` or `{ literal }`).

## Model-Facing Content Language

Prompts, Skills, and methods are authored as **single-source English Markdown files** (`prompts/<prompt_id>.md`, `skills/<skill_id>/SKILL.md`). Reply language is injected once by the Host (`AgentStartAuthority.reply_language`). Prompts, Skills, methods, and plugin code never maintain per-language Markdown prompt forks, never say "reply in Chinese", and never branch on UI locale ([molis-prologue-ai](../molis-prologue-ai/SKILL.md)).

<a id="minimal-complete-example"></a>
## Minimal Complete Example

A single-page trilingual Integration plugin (`Node 24.15.x`, ES module `.mjs`, offline contracts + SDK tarballs; [installed CLI workflow](authoring.md#installed-cli-workflow)). Place `locales/{en,zh,ja}.json` from Step 2 beside `manifest.json` and `index.mjs`:

`manifest.json`:

```json
{
  "plugin_uuid": "6f1c2a9e-3b7d-4e58-9a21-0c4d8e7f5b36",
  "name": "Greeting",
  "kind": "integration",
  "entrypoints": [{ "deployment": "local", "entrypoint": "./index.mjs" }],
  "permissions": [{ "permission": "ui:register", "reason": "Show the greeting page" }],
  "capabilities": { "provides": [] },
  "artifacts": { "produces": [] },
  "ui": {
    "contributions": ["6f1c2a9e-3b7d-4e58-9a21-0c4d8e7f5b36.main"],
    "locales": { "default": "en", "available": ["en", "zh", "ja"], "text_prefix": "greeting" }
  }
}
```

`index.mjs`:

```js
import { definePlugin, definePollingIntegrationPlugin } from "@molis-ai/molis-work-plugin-sdk";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import manifest from "./manifest.json" with { type: "json" };

const team = "Tom's R&D team";

export default definePlugin({
  manifest,
  async start(context) {
    context.services.ui.register({
      descriptor: {
        contribution_id: manifest.ui.contributions[0], kind: "primary-page", label: "Greeting", slots: [],
        surfaces: [{ surface_id: "main", target_slot_id: "plugin.main", format: "html" }],
      },
      render: () => `<section><h2>${t("greeting.main.title")}</h2><p>${t("greeting.main.hello", { name: team })}</p>`
        + `<p>${t("greeting.main.unread", { count: 3 })}</p></section>`,
    });
    const provider = {
      type: "greeting",
      async health() { return { ok: true, status: "connected", message: "ready" }; },
      async sync() { return { ok: true, mode: "live", cursor: null, items: [] }; },
    };
    return definePollingIntegrationPlugin({ manifest, createProvider: () => provider }).start(context);
  },
});
```

`provider` conforms to `IntegrationProviderPort` (`health()` returns `{ ok, status: "connected" | "disconnected" | "error" | "needs_auth", message }`; `sync({ cursor, mode })` returns `{ ok: true, mode: "live", cursor, items }` or `{ ok: false, mode: "live", failure, message }`; see [integrations.md](integrations.md)). Never call `t` inside `health` or `sync` (no page locale context).
