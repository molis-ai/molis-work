# UI Copy Five Rulers & Tri-Lingual Hygiene

All user-facing copy lives in `locales/{zh,en,ja}.json` (checked by `pnpm health:check` for key and `{arg}` parity across all declared languages) and is attached to Manifest actions via `localizeManifestActions(ACTIONS, ACTION_TEXT)`. Never branch on binary `zh`/`en`, hardcode locale formats, concatenate Chinese punctuation (`、`), or match translated strings in logic.

Dates follow the person's own calendar: take "today" from the SDK's `localDate()` / `addLocalDays()` (never `toISOString().slice(0, 10)`, which is the UTC day) and the week's first day from `firstDayOfWeek(activeUiIntlLocale())`, never a hardcoded Monday.

## Five Copy Rulers

1. **Plain everyday language (Tier A vs. Tier B)**:
   - On everyday surfaces (Risk, Todo, Schedule, Goals, Pages, Workbench), never expose internal architecture jargon (`宿主`, `权威状态`, `游标`, `落盘`, `Runtime`, `payload`, `caller`, `provider`, `gate`, `context window`, `prompt`) or retired terms (`Functions`, `Board`, `Connectors`, `Characters`, `子代理`, `原子任务`, `回执`).
   - Developer-focused surfaces (`coding`, `git`, `diff`, MCP/connector settings) may keep standard developer nouns (`Git`, `MCP`, `CLI`, `API Key`) while still banning internal/retired jargon.
2. **Warm, direct, non-bureaucratic tone**:
   - Chinese: avoid stiff bureaucratic phrasing (`未能完成操作`, `已被拒绝`, `予以`, `该操作`, `尚未`, `暂无任何`, `请点击`, `正在为您`, `您可以`) and hollow empty states (`暂无数据`). Use natural, calm sentences that tell the person what happened and what they can do next.
   - Use Chinese corner brackets `「…」` (never curly `“”`) and `›` for menu paths (never `->` / `→`).
3. **Clean English**: Natural sentence case, contractions OK (`Couldn’t`, `isn’t`), use `turn` (not `round`) for AI turns, zero CJK characters leaking into `en.json`.
4. **Polite, native Japanese (`です・ます`)**:
   - Zero Simplified-Chinese character leaks (`请`, `这`, `吗`, `给`, `让`, `个`, `无`, `页`, `设`, `击`, `错`, `败`, `的` phrases, Chinese semicolon `；`).
   - Use `「…」` quotes (never `“”`), natural particles, and polite `です・ます` endings (avoid clipped telegraphic endings like `不可。` or `未保存。`).
5. **Actionable errors & concrete danger verbs**:
   - Error copy states plainly what didn't finish, reassures that existing work is safe, and offers a next step.
   - Irreversible confirmation buttons use a concrete verb (`Delete review` / `删除复查` / `レビューを削除`), never generic `OK` / `Submit` / `确定`.

## Checking copy

`node scripts/audit-ui-copy.mjs --strict --owner plugins/<your-plugin>/` lists wording that breaks the rulers above (jargon, stiff tone, quotes and arrows, CJK in `en.json`, Simplified Chinese in `ja.json`, binary locale branches). It is an on-demand reminder for the author and the reviewer, not a CI gate: run it after changing interface words and decide each finding yourself.
