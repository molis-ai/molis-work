import { readFileSync } from "node:fs";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { UiLocalePack } from "@molis-ai/molis-work-contracts/platform/ui";
import { DEV_BOARD_PLUGINS, PLUGIN_ROWS_CLIENT_SCRIPT } from "@molis-ai/molis-work-design-board";
import { THEME_BOOTSTRAP_SCRIPT, VISUAL_FOUNDATION_CLIENT_SCRIPT, renderIconSprite, renderToggleGroup } from "@molis-ai/molis-work-design-system";
import { t as uiText, escapeHtml, renderChoice, renderDirectoryRow, type MwStatusTone as DirectoryStatusTone } from "@molis-ai/molis-work-plugin-sdk/ui";
import {
  DEFAULT_WEB_LOCALE, WEB_LOCALES, WORKBENCH_LANGUAGES, appearanceHead, assistantTextHtml, pluginSurfaceClients,
  renderInlinePageText, renderLanguageHead, type WebLocale, type WorkbenchAppearance,
} from "@molis-ai/molis-work-app-workbench/board-parts";
import { CATALOG_FRAME_SCROLL, studio, catalogInlinePageText } from "./board-text.js";

/**
 * The body samples of the component board's conditions frame (specs/visual-ui-experience VUX-39, §render-lifecycle 同源标本):
 * fixed replies in Chinese, English and the two mixed, one about code and one not, each with an emoji, a long URL, inline code
 * and a table. They are sample content, the words a model would write, so they are not translated: the frame's own labels are.
 */
export type ConditionText = "zh" | "en" | "mixed";
export type ConditionKind = "code" | "prose";

const FENCE = "```";
const LONG_URL = "https://example.com/docs/authentication/session-cookies/old-format-and-rotation-notes?section=rotation&lang=zh-CN#rotation-window";

// Twenty-two lines, so the shipped block folds (more than 18) and offers its 展开全部 button.
const CODE = [
  "import { readCookie, rotate } from \"./cookie.js\";",
  "",
  "export interface Session {",
  "  id: string;",
  "  user: string;",
  "  expiresAt: number;",
  "}",
  "",
  "/** Reads a session written by the old and the new format alike. */",
  "export function readSession(header: string, now = Date.now()): Session | null {",
  "  const raw = readCookie(header, \"sid\") ?? readCookie(header, \"session\");",
  "  if (!raw) return null;",
  "  const [id, user, expires] = raw.split(\".\");",
  "  if (!id || !user) return null;",
  "  const expiresAt = Number(expires ?? 0) || now + 7 * 86_400_000;",
  "  if (expiresAt <= now) return null;",
  "  return { id, user, expiresAt };",
  "}",
  "",
  "export function refresh(session: Session): string {",
  "\treturn rotate(session.id, { days: 7 });",
  "}",
].join("\n");

const DIFF = [
  "--- a/auth/session.ts",
  "+++ b/auth/session.ts",
  "@@ -10,6 +10,9 @@ export function readSession(header: string) {",
  "-  const raw = readCookie(header, \"sid\");",
  "+  const raw = readCookie(header, \"sid\") ?? readCookie(header, \"session\");",
  "   if (!raw) return null;",
  "+  // The old format has no expiry: give it the new window.",
  "+  const expiresAt = Number(expires ?? 0) || now + 7 * 86_400_000;",
].join("\n");

const block = (language: string, body: string) => `${FENCE}${language}\n${body}\n${FENCE}`;

const CODE_SAMPLES: Record<ConditionText, string> = {
  zh: `## 登录兼容旧的会话 Cookie\n\n改好了 \`auth/session.ts\`：旧格式也读得到，过期时间按新的七天补上 👩‍💻。依据见 ${LONG_URL}\n\n${block("ts", CODE)}\n\n这一处改动：\n\n${block("diff", DIFF)}\n\n| 检查 | 结果 |\n| --- | --- |\n| 单元测试 | 42 个通过 |\n| 旧 Cookie | 可读 |\n| 公开接口 | 没动 |`,
  en: `## Sign-in keeps the old session cookie\n\n\`auth/session.ts\` now reads the old format too, and gives it the new seven-day expiry 👩‍💻. Background: ${LONG_URL}\n\n${block("ts", CODE)}\n\nThe change:\n\n${block("diff", DIFF)}\n\n| Check | Result |\n| --- | --- |\n| Unit tests | 42 passed |\n| Old cookie | Readable |\n| Public API | Unchanged |`,
  mixed: `## 登录兼容旧的 session cookie\n\n\`readSession()\` 现在先读 \`sid\`，再读旧的 \`session\`；rotation window 仍是 7 days 👩‍💻。See ${LONG_URL}\n\n${block("ts", CODE)}\n\nDiff 如下：\n\n${block("diff", DIFF)}\n\n| 检查 Check | 结果 Result |\n| --- | --- |\n| Unit tests | 42 个通过 |\n| Old cookie | 可读 readable |`,
};

const PROSE_SAMPLES: Record<ConditionText, string> = {
  zh: `## 试用复盘的安排\n\n周五上午十点一起复盘 45 分钟，只看首次使用 🗓️。材料在 ${LONG_URL}\n\n1. 先过一遍 12 位试用者的首次使用记录\n2. 再看三处卡住最久的地方\n3. 最后定下一步和负责人\n\n> 只交回答案；创建日程前会再请你确认。\n\n| 事项 | 负责人 | 状态 |\n| --- | --- | --- |\n| 整理记录 | 王一骏 | 进行中 |\n| 预订会议室 | 待定 | 等你确认 |`,
  en: `## Planning the trial review\n\nA 45-minute review together on Friday at 10:00, on first use only 🗓️. Materials: ${LONG_URL}\n\n1. Go through the first-use notes of the 12 people in the trial\n2. Look at the three places they were stuck longest\n3. Agree the next step and who owns it\n\n> Only the answers go back; you confirm before the event is created.\n\n| Item | Owner | State |\n| --- | --- | --- |\n| Sort the notes | Yijun Wang | In progress |\n| Book a room | Not decided | Waiting for you |`,
  mixed: `## Trial review 的安排\n\n周五 10:00 review 45 分钟，只看 first-run 🗓️。Materials 在 ${LONG_URL}\n\n1. 先过一遍 12 位 testers 的记录\n2. 再看三处 stuck 最久的地方\n3. 定 next step 和 owner\n\n> Only answers go back；创建日程前会再确认。\n\n| 事项 Item | Owner | 状态 |\n| --- | --- | --- |\n| 整理 notes | 王一骏 | In progress |\n| Book a room | 待定 | 等你确认 |`,
};

const QUESTIONS: Record<ConditionKind, Record<ConditionText, string>> = {
  code: { zh: "登录要兼容旧的 session cookie", en: "Sign-in should keep accepting the old session cookie", mixed: "登录要兼容旧的 session cookie, keep the public API" },
  prose: { zh: "帮我安排一次试用复盘", en: "Help me plan a review of the trial", mixed: "帮我安排一次 trial review" },
};

export function conditionSample(kind: ConditionKind, text: ConditionText): { question: string; reply: string } {
  return { question: QUESTIONS[kind][text], reply: (kind === "code" ? CODE_SAMPLES : PROSE_SAMPLES)[text] };
}

/** The reply as it would stream: whole code points, `steps` growing prefixes ending with the whole reply. */
export function conditionStream(reply: string, steps = 16): string[] {
  const points = [...reply], cuts: string[] = [];
  for (let at = 1; at <= steps; at += 1) cuts.push(points.slice(0, Math.ceil(points.length * at / steps)).join(""));
  return cuts;
}

/**
 * The component board's 条件与状态 section (specs/visual-ui-experience VUX-39): one parameter strip and the conditions frame
 * (`condition-frame.ts`). A choice changes one parameter of the frame's address (or, for the container, the frame's width),
 * so the comparison is the same content under one change, never every state cycling at once. Theme and density are the
 * page's own preference controls (`data-theme-option`, `data-density-option`), which the frame follows as every page does.
 */
type Say = (text: string, values?: Record<string, string | number>) => string;
type Option = readonly [value: string, label: string];
/** One parameter of a board frame: its name in the frame's address (or `width`, the frame's own width), its label and its values. */
export type BoardFrameParam = readonly [name: string, label: string, options: readonly Option[]];

// The language names are written in their own language, as the product's language switch writes them.
const conditionParams = (say: Say): readonly BoardFrameParam[] => [
  ["lang", say("workbench.context-onboarding.language-2"), WORKBENCH_LANGUAGES.languages.map(row => [row.tag, row.name] as const)],
  ["text", say("workbench.condition-specimens.body-language"), [["zh", "中文"], ["en", "English"], ["mixed", say("workbench.condition-specimens.mixed")]]],
  ["kind", say("workbench.settings-sync-comparison.content"), [["code", say("workbench.condition-specimens.programming")], ["prose", say("workbench.condition-specimens.non-programming")]]],
  ["font", say("workbench.env.font"), [["system", say("workbench.client-render.system")], ["fallback", say("workbench.condition-specimens.fallback-only-simulated")]]],
  ["copy", say("workbench.condition-specimens.copy-result"), [["ok", say("workbench.condition-specimens.ok")], ["fail", say("workbench.condition-specimens.fails-simulated")]]],
  ["width", say("workbench.condition-specimens.container"), [["760", say("workbench.condition-specimens.wide-window")], ["420", say("workbench.condition-specimens.one-split-pane")], ["360", say("workbench.account-management.phone")]]],
];

/** A frame's parameter as one toggle group, `current` (else its first value) current; the board's strip program (conditions-section.ts) reads it. */
export function boardFrameParam([name, label, options]: BoardFrameParam, current = options[0]![0]): string {
  return `<div class="mw-cond-param"><span>${escapeHtml(label)}</span>${renderToggleGroup({ label: label, items: options.map(([value, text]) => ({
    value, label: text, current: value === current, attrs: { "data-cond-param": name, "data-cond-value": value },
  })) })}</div>`;
}

function preference(label: string, attribute: string, options: readonly Option[]): string {
  return `<div class="mw-cond-param"><span>${escapeHtml(label)}</span><div class="mw-choice-group" role="group" aria-label="${escapeHtml(label)}">${options.map(([value, text]) => renderChoice({ label: text, attrs: { [attribute]: value } })).join("")}</div></div>`;
}

/** `lang` is the board's own language: the frame starts in it. */
export function renderConditionsSection(say: Say, lang: WebLocale = DEFAULT_WEB_LOCALE): string {
  const preferences = preference(say("workbench.condition-specimens.light-and-dark"), "data-theme-option", [["light", say("workbench.context-onboarding.light")], ["dark", say("workbench.context-onboarding.dark")]])
    + preference(say("workbench.context-onboarding.interface-density"), "data-density-option", [["standard", say("workbench.context-onboarding.standard")], ["compact", say("workbench.context-onboarding.compact")]]);
  return `<section class="mw-catalog__section" id="conditions" data-primitive="conditions"><h2>${escapeHtml(say("workbench.primitive-catalog.conditions-states"))}</h2>
    <div class="mw-cond-params" data-cond-params>${conditionParams(say).map((one) => boardFrameParam(one, one[0] === "lang" ? lang : undefined)).join("")}${preferences}</div>
    <iframe class="mw-cond-frame" data-cond-frame src="/__ui/catalog/conditions?lang=${lang}&amp;text=zh&amp;kind=code&amp;font=system&amp;copy=ok" title="${escapeHtml(say("workbench.condition-frame.conditions-states-specimen"))}" style="width:760px" loading="lazy"></iframe>
  </section>`;
}

export const CONDITIONS_SECTION_STYLES = `.mw-cond-params{display:flex;flex-wrap:wrap;gap:12px 20px;margin:0 0 16px}.mw-cond-param{display:grid;gap:6px;min-width:0;max-width:100%;font-size:12px;color:var(--muted)}`
  + `.mw-cond-param > .mw-toggle-group{flex-wrap:wrap}`
  + `.mw-cond-frame{display:block;max-width:100%;height:1180px;border:0;border-radius:var(--r-sheet);box-shadow:var(--sheet-shadow)}`;

/** The strip's program, written in `src/browser/board/conditions-section.ts` and bundled into `dist/` when the package builds. */
export const CONDITIONS_SECTION_SCRIPT = readFileSync(new URL("./board-conditions-section.js", import.meta.url), "utf8").trim();

/** The board owns the headings. Only the row frame in the browser loads the specimen renderers. */
export function renderBoardPluginRows(): string {
  return `<section data-board-plugin-rows><h2>${escapeHtml(uiText.text("workbench.board-plugin-rows.plugin-rows"))}</h2><p class="mw-cond-note">${escapeHtml(uiText.text("workbench.board-plugin-rows.drawn-each-plugin-s-own-row-renderer-data"))}</p>
    <div class="mw-cond-plugins"></div></section>`;
}

/** The sheets the specimens' plugins bring beside the workbench sheet (and those of the plugins their rows draw), so a specimen is styled as its page is. */
export function boardPluginStyleLinks(): string {
  const manifests = Object.values(DEV_BOARD_PLUGINS).map(row => row.manifest);
  const drawn = new Set(manifests.map(manifest => manifest.plugin_uuid));
  const ids = new Set(pluginSurfaceClients().filter((client) => drawn.has(client.id)).flatMap((client) => client.styles));
  const features = manifests.flatMap(manifest => (manifest.ui.style_features ?? []).map(feature => "feature-" + feature));
  // Trusted specimen styles stay on this developer-only page. No plugin file is exposed at an unkeyed asset URL.
  const own = Object.values(DEV_BOARD_PLUGINS).flatMap(row => "stylesheet" in row ? [row.stylesheet] : []).join("\n");
  return "<style>" + own.replaceAll("<", "\\3c ") + "</style>" + [...new Set([...features, ...ids])].map((id) => `<link rel="stylesheet" href="/assets/molis-work-plugins/${encodeURIComponent(id)}.css">`).join("");
}

/** The board page's own rule for the section's frame: as tall as its rows need, not the conditions frame's height. */
export const PLUGIN_ROWS_SECTION_STYLES = `.mw-cond-frame.mw-rows-frame{height:820px}`;

export const BOARD_PLUGIN_ROW_STYLES = `.mw-cond-plugins{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(300px,100%),1fr));gap:16px;align-items:start}`
  + `.mw-cond-plugin{margin:0;min-width:0;display:grid;gap:8px}.mw-cond-plugin[data-place=page]{grid-column:1/-1}`
  + `.mw-cond-plugin figcaption{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 8px;font-size:12px;color:var(--muted)}.mw-cond-plugin figcaption strong{color:var(--ink);font-weight:var(--weight-control)}`
  + `.mw-cond-tag{margin-inline-start:auto}`
  + `.mw-cond-plugin__body{min-width:0;overflow:hidden;padding:6px;border-radius:var(--r-card);background:var(--paper);box-shadow:var(--lift-1)}.mw-cond-plugin[data-place=page] .mw-cond-plugin__body{padding:12px}`;

const pluginRowParams = (say: Say): readonly BoardFrameParam[] => [
  ["lang", say("workbench.board-plugin-rows.language"), WORKBENCH_LANGUAGES.languages.map(row => [row.tag, row.name] as const)],
  ["text", say("workbench.board-plugin-rows.sample-words"), [["zh", "中文"], ["en", "English"], ["mixed", say("workbench.board-plugin-rows.mixed")]]],
  ["width", say("workbench.board-plugin-rows.container"), [["760", say("workbench.board-plugin-rows.wide-window")], ["420", say("workbench.board-plugin-rows.one-split-pane")], ["360", say("workbench.board-plugin-rows.phone")]]],
];

/** The board's section: one strip (read by the catalog's shared parameter handler) and the conditions frame's rows part. */
export function renderPluginRowsSection(say: Say, lang: WebLocale = DEFAULT_WEB_LOCALE): string {
  return `<section class="mw-catalog__section" id="plugin-rows" data-primitive="plugin-rows"><h2>${escapeHtml(say("workbench.board-plugin-rows.plugin-rows"))}</h2>
    <div class="mw-cond-params" data-rows-params>${pluginRowParams(say).map((one) => boardFrameParam(one, one[0] === "lang" ? lang : undefined)).join("")}</div>
    <iframe class="mw-cond-frame mw-rows-frame" data-rows-frame src="/__ui/catalog/conditions?part=rows&amp;lang=${lang}&amp;text=zh" title="${escapeHtml(say("workbench.board-plugin-rows.plugin-rows-specimen"))}" style="width:760px" loading="lazy"></iframe>
  </section>`;
}

/**
 * The component board's conditions frame (specs/visual-ui-experience VUX-39, §render-lifecycle 同源标本): the page
 * `/__ui/catalog/conditions` that the board's 条件与状态 section loads in an iframe, so a width is a real viewport and the
 * workbench's media queries answer it. Everything in it is a production part in the workbench's own context (stylesheet,
 * `body.immersive-workbench`, the page programs): the Assistant's reply drawn by the Host's renderer with Coding's tokenizer,
 * its code figure's copy and fold, `molisStreamText`, `molisFollow`, `molisCopy` and `molisShowMore` with the Assistant's
 * keep-failures rule. The query picks one value per parameter; theme and density follow the page's preferences.
 */
export interface ConditionFrameOptions {
  lang: WebLocale;
  text: ConditionText;
  kind: ConditionKind;
  /** `fallback` (simulated): the system faces are gone and only the bundled Inter Variable and Noto Sans SC are left. */
  font: "system" | "fallback";
  /** `fail` (simulated): the clipboard refuses, so every copy answers with its failure. */
  copy: "ok" | "fail";
  /** `rows`: the plugins' own rows (board-plugin-rows.ts) instead of the reply, for the board's 插件行视图 section. */
  part: "reply" | "rows";
}
export interface ConditionFramePorts {
  readText(text: string, values?: Record<string, string | number>): string;
  htmlLang(): string;
  catalogTextPacks(manifest: PluginManifest): readonly UiLocalePack[];
}

const pick = <T extends string>(value: string | null, allowed: readonly T[]): T => (allowed as readonly string[]).includes(value ?? "") ? value as T : allowed[0]!;

/** Only known values are read; anything else is the first value, so the page never reflects what the query said. */
export function parseConditionFrame(query: URLSearchParams): ConditionFrameOptions {
  return {
    lang: pick(query.get("lang"), WEB_LOCALES), text: pick(query.get("text"), ["zh", "en", "mixed"] as const),
    kind: pick(query.get("kind"), ["code", "prose"] as const), font: pick(query.get("font"), ["system", "fallback"] as const),
    copy: pick(query.get("copy"), ["ok", "fail"] as const), part: pick(query.get("part"), ["reply", "rows"] as const),
  };
}

// Twelve tool calls of one round: one failed and one whose outcome is unknown stay in sight past the limit (the Assistant's rule).
type ToolVerb = "read" | "search" | "edit" | "run";
const TOOLS: Array<[ToolVerb, string, DirectoryStatusTone]> = [
  ["read", "auth/session.ts", "done"], ["search", "readCookie(", "done"], ["read", "auth/cookie.ts", "done"],
  ["read", "tests/session.test.ts", "done"], ["edit", "auth/session.ts", "done"], ["run", "pnpm --filter ./auth run build", "done"],
  ["run", "pnpm test auth", "blocked"], ["edit", "auth/session.ts", "done"], ["run", "pnpm test auth", "done"],
  ["run", "git push origin feature/session-cookie", "attention"], ["read", "docs/auth.md", "done"], ["edit", "docs/auth.md", "done"],
];

function toolVerb(verb: ToolVerb): string {
  switch (verb) {
    case "read": return uiText.text("workbench.condition-frame.tool-read");
    case "search": return uiText.text("workbench.condition-frame.tool-search");
    case "edit": return uiText.text("workbench.condition-frame.tool-edit");
    case "run": return uiText.text("workbench.condition-frame.tool-run");
  }
}

function toolRows(count: number): string {
  return TOOLS.slice(0, count).map(([verb, target, tone]) => {
    const label = toolVerb(verb);
    return renderDirectoryRow({
      title: target, caption: tone === "attention" ? uiText.text("workbench.condition-frame.tool-disconnected", { action: label }) : label,
      density: "meta", icon: verb === "run" ? "terminal" : verb === "search" ? "search" : "file",
      status: tone === "done" ? uiText.text("workbench.condition-frame.tool-done") : tone === "blocked" ? uiText.text("workbench.condition-frame.tool-failed") : uiText.text("workbench.condition-frame.tool-unknown"),
      statusTone: tone, statusIcon: tone === "done" ? "status-done" : tone === "blocked" ? "status-blocked" : "status-needs-you",
      attrs: tone === "done" ? {} : { "data-cond-kept": "" },
    });
  }).join("");
}

const FRAME_STYLES = `body.mw-cond-page{margin:0;background:var(--desk,var(--wash));color:var(--ink)}.mw-cond{display:grid;grid-template-columns:minmax(0,1fr);gap:20px;padding:16px}.mw-cond>*{min-width:0}`
  + `.mw-cond h2{margin:0 0 4px;font-size:13px}.mw-cond p.mw-cond-note{margin:0 0 8px;color:var(--muted);font-size:12px}`
  + `.mw-cond-env{display:flex;flex-wrap:wrap;gap:4px 12px;margin:0;color:var(--muted);font-size:12px}.mw-cond-env b{color:var(--ink);font-weight:var(--weight-control)}`
  + `.mw-cond .mw-cond-thread{flex:none;height:320px;border-radius:var(--r-card);background:var(--paper);box-shadow:var(--lift-1)}`
  + `.mw-cond-row{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:8px}.mw-cond-list{display:flex;flex-direction:column;gap:2px;padding:6px;border-radius:var(--r-card);background:var(--paper);box-shadow:var(--lift-1)}`;

function frameBody(options: ConditionFrameOptions, sample: { question: string; reply: string }): string {
  return `<main class="mw-cond" data-cond-frame-page data-text="${options.text}" data-kind="${options.kind}" data-font="${options.font}" data-copy="${options.copy}">
    <p class="mw-cond-env" data-cond-env><span>${escapeHtml(uiText.text("workbench.condition-frame.zoom"))} <b data-cond-env-zoom></b></span><span>${escapeHtml(uiText.text("workbench.condition-frame.pointer"))} <b data-cond-env-pointer></b></span><span>${escapeHtml(uiText.text("workbench.condition-frame.motion"))} <b data-cond-env-motion></b></span><span>${escapeHtml(uiText.text("workbench.condition-frame.set-browser-not-simulated-board"))}</span></p>
    <section><h2>${escapeHtml(uiText.text("workbench.condition-frame.reply-streaming-interleaved-scrolling"))}</h2><p class="mw-cond-note">${escapeHtml(uiText.text("workbench.condition-frame.scrolling-up-keeps-place-new-text-waits-behind"))}</p>
      <div class="assistant-thread mw-cond-thread" data-cond-thread role="log" aria-live="polite"><div class="assistant-round"><div class="assistant-msg assistant-msg--user">${escapeHtml(sample.question)}</div><div class="assistant-msg assistant-msg--assistant" data-cond-reply></div><button type="button" class="assistant-copy" data-cond-copy-reply>${escapeHtml(uiText.text("common.control.copy"))}</button></div></div>
      <div class="mw-cond-row"><button type="button" class="mw-btn mw-btn--secondary mw-btn--sm" data-cond-replay>${escapeHtml(uiText.text("workbench.condition-frame.replay"))}</button><button type="button" class="mw-btn mw-btn--secondary mw-btn--sm" data-cond-stop disabled>${escapeHtml(uiText.text("workbench.condition-frame.stop"))}</button><button type="button" class="mw-btn mw-btn--secondary mw-btn--sm" data-cond-latest hidden>${escapeHtml(uiText.text("workbench.condition-frame.back-latest"))}</button><span role="status" data-cond-state></span></div>
    </section>
    <section><h2>${escapeHtml(uiText.text("workbench.condition-frame.several-tools-failures-unknown-outcomes-stay-sight"))}</h2><div class="mw-cond-list" data-cond-tools>${toolRows(TOOLS.length)}</div></section>
    <section><h2>${escapeHtml(uiText.text("workbench.condition-frame.edge-case-one-over-limit-not-tucked-away"))}</h2><div class="mw-cond-list" data-cond-tools-edge>${toolRows(6)}</div></section>
  </main>`;
}

/** The fallback faces are the product's own last entries (design-system typeface.ts), so nothing here names another font. */
const FALLBACK_FONT = `--font:"Inter Variable","Noto Sans SC",sans-serif;--font-mono:monospace`;

// Fixed developer fixtures use only the build's dictionaries. Switching width or sample text does not change them.
const rowPlugins = Object.entries(DEV_BOARD_PLUGINS).map(([key, { manifest }]) => ({ key, id: manifest.plugin_uuid, name: manifest.name }));
const rowText = new Map<WebLocale, string>();
function frameText({ lang, part }: ConditionFrameOptions, ports: ConditionFramePorts): string {
  if (part !== "rows") return renderInlinePageText([catalogInlinePageText(lang)]);
  const cached = rowText.get(lang);
  if (cached) return cached;
  const pages = Object.values(DEV_BOARD_PLUGINS).map(({ manifest, words }) => {
    const id = manifest.plugin_uuid;
    const packs = ports.catalogTextPacks(manifest).map(pack => ({
      ...pack, messages: Object.fromEntries(Object.entries(pack.messages).filter(([name]) => words.some(prefix => name.startsWith(prefix)))),
    }));
    return { slot: "catalog:" + id, producer: id, packs };
  });
  const rendered = renderInlinePageText(pages);
  rowText.set(lang, rendered);
  return rendered;
}

export function renderMolisWorkConditionsSpecimen(options: ConditionFrameOptions, ports: ConditionFramePorts, appearance?: WorkbenchAppearance): string {
  const { readText } = ports;
  const sample = conditionSample(options.kind, options.text);
  const rows = options.part === "rows";
  const steps = rows ? [] : conditionStream(sample.reply).map((text) => assistantTextHtml(text, [], readText));
  const data = JSON.stringify(rows
    ? { sample: options.text, plugins: rowPlugins, sampleLabel: uiText.text("workbench.board-plugin-rows.sample-data-simulated") }
    : { steps, reply: sample.reply, copy: options.copy, pace: 220 })
    .replaceAll("<", "\\u003c");
  return `<!doctype html>
<html lang="${ports.htmlLang()}"${options.font === "fallback" ? ` style='${FALLBACK_FONT}'` : ""}>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(uiText.text("workbench.condition-frame.conditions-states-specimen"))} · Molis Work</title>
  <script>${THEME_BOOTSTRAP_SCRIPT}</script>
  <link rel="stylesheet" href="/assets/molis-work-workbench.css">${rows ? boardPluginStyleLinks() : ""}
  ${appearanceHead(appearance)}
  <style>${FRAME_STYLES}${rows ? BOARD_PLUGIN_ROW_STYLES : ""}${studio.css}${CATALOG_FRAME_SCROLL}</style>
</head>
<body class="immersive-workbench mw-cond-page" data-ui-skin="${studio.scope}">
  <script>${studio.script}</script>
  ${renderIconSprite()}
  ${rows ? `<main class="mw-cond" data-cond-frame-page data-part="rows">${renderBoardPluginRows()}</main>` : frameBody(options, sample)}
  ${frameText(options, ports)}${renderLanguageHead(ports.htmlLang())}
  <script>${VISUAL_FOUNDATION_CLIENT_SCRIPT}</script>
  <script type="application/json" id="mw-cond-data">${data}</script>
  <script>${rows ? PLUGIN_ROWS_CLIENT_SCRIPT : CONDITIONS_FRAME_SCRIPT}</script>
</body>
</html>`;
}

/** The frame's program, written in `src/browser/board/conditions-frame.ts` and bundled into `dist/` when the package builds. */
const CONDITIONS_FRAME_SCRIPT = readFileSync(new URL("./board-conditions-frame.js", import.meta.url), "utf8").trim();
