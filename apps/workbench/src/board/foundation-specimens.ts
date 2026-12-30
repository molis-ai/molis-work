import { readFileSync } from "node:fs";
import { RUNTIME_DISPLAY_NAMES } from "@molis-ai/molis-work-contracts/platform/app-host";
import { UI_FORMAT_VERSIONS, type UiLocalePack, type UiSkinFile, type UiSpecFile } from "@molis-ai/molis-work-contracts/platform/ui";
import { resolveCatalogSay, type CatalogSay } from "@molis-ai/molis-work-design-board";
import { BASELINE_SKIN, BASELINE_SPEC, renderCollapsible, renderToggleGroup } from "@molis-ai/molis-work-design-system";
import {
  createTextReader, escapeHtml, format, icon, parseSkinFile, renderButton, renderChoice, renderHelpButton, renderHelpContent,
  renderHelpDataScript, renderHelpFirstVisitTip, renderKanban, renderListToolbar, renderObjectRow, renderPreActionFacts, renderQuestionList,
  renderResumePrompt, renderReturnBar, renderSelect, renderSettingRow, renderSettingsSection, renderSwitch,
  resolveUiEnvironment, t, type MwHelpTopicData, type ReturnBarState,
} from "@molis-ai/molis-work-plugin-sdk/ui";
import { pluginTextForOwner } from "@molis-ai/molis-work-ui-host";
import { WORKBENCH_LANGUAGES, assistantTextHtml, type WebLocale } from "@molis-ai/molis-work-app-workbench/board-parts";
import { conditionStream } from "./condition-frame.js";

/**
 * The design mechanisms of specs/visual-ui-experience §5, on the component board: each specimen is the shipped markup and
 * the shipped sensor, so what the board shows is what a strip in the workbench does.
 */
const VIEW_KEYS = [
  "workbench.catalog-board.wb.fn-view-all",
  "workbench.catalog-board.wb.fn-view-today",
  "workbench.catalog-board.wb.fn-view-week",
  "workbench.catalog-board.wb.fn-view-waiting",
  "workbench.catalog-board.wb.fn-view-done",
  "workbench.catalog-board.wb.fn-view-delegated",
  "workbench.catalog-board.wb.fn-view-later",
  "workbench.catalog-board.wb.fn-view-archived",
  "workbench.catalog-board.wb.fn-view-shared",
] as const;

function strip(label: string, items: readonly string[], attrs = ""): string {
  const group = renderToggleGroup({ viewSwitch: true, label, items: items.map((text, index) => ({ value: String(index), label: text, current: index === 0 })) });
  return group.replace(/^<(\w+) /, `<$1 data-overflow-fade data-catalog-fade${attrs} `);
}

// A picture far larger than its box, with a grid and numbered cells, so the point under the pointer can be followed.
const MEDIA_SPECIMEN = "data:image/svg+xml," + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1000" font-family="system-ui" font-size="40" fill="#8a7f78">`
  + Array.from({ length: 40 }, (_, i) => `<rect x="${(i % 8) * 200 + 4}" y="${Math.floor(i / 8) * 200 + 4}" width="192" height="192" rx="12" fill="${i % 2 ? "#e9e3dd" : "#d8cfc7"}"/><text x="${(i % 8) * 200 + 24}" y="${Math.floor(i / 8) * 200 + 64}">${i + 1}</text>`).join("") + `</svg>`);

// CUI-07: the assistant's own Markdown projection, including the last frame
// before each delimiter. Each pair arrives together, then the delimiter alone.
function streamBursts(say: CatalogSay) {
  const sample = [
    ["**" + say("workbench.catalog-board.core.stream-line-1"), "**"],
    [say("workbench.catalog-board.core.stream-line-2") + " `weekly.md", "`"],
    ["[" + say("workbench.catalog-board.core.stream-line-3"), "](https://commonmark.org/help/)"],
  ] as const;
  const bursts: string[][] = [];
  let prefix = "";
  for (const [open, close] of sample) {
    const render = (part: string) => assistantTextHtml(prefix + part, [], say);
    const parts = conditionStream(open, 6).map(render); // Three pairs per line in both blur comparisons.
    for (let i = 0; i < parts.length; i += 2) bursts.push(parts.slice(i, i + 2));
    bursts.push([render(open + close)]);
    prefix += open + close + "\n\n";
  }
  return JSON.stringify(bursts).replaceAll("<", "\\u003c");
}

export function renderFoundationSection(explicitSay?: CatalogSay): string {
  const say = resolveCatalogSay(explicitSay);
  const views = VIEW_KEYS.map(key => say(key));
  const specimen = (caption: string, body: string) => `<figure class="mw-catalog__specimen"><figcaption>${caption}</figcaption><div class="mw-catalog-fade-box">${body}</div></figure>`;
  const replay = renderButton({ variant: "secondary", size: "sm", label: say("workbench.catalog-board.wb.fn-replay"), attrs: { "data-catalog-replay": "" } });
  const latest = renderButton({ variant: "secondary", label: say("workbench.catalog-board.wb.fn-new-msg"), attrs: { "data-catalog-latest": "", hidden: true } });
  const follow = escapeHtml(say("workbench.catalog-board.wb.fn-cap-follow"));
  const stream = (blur: number, caption: string) => `<figure class="mw-catalog__specimen"><figcaption>${escapeHtml(caption)}</figcaption>
    <div class="mw-catalog-stream" data-catalog-stream="${blur}"></div>
    <div class="mw-catalog-row">${replay}<label class="mw-catalog-row"><input type="checkbox" data-catalog-stream-slow>${say("workbench.catalog-board.wb.fn-slow")}</label></div></figure>`;
  const lines = Array.from({ length: 14 }, (_, index) => say("workbench.catalog-board.wb.fn-fit-line", { n: index + 1 })).join("&#10;");
  return `<section class="mw-catalog__section" id="foundation" data-primitive="foundation"><h2>${t("workbench.primitive-catalog.foundation")}</h2>
    <div class="mw-catalog__specimens">
      ${specimen(say("workbench.catalog-board.wb.fn-cap-overflow-end"), strip(say("workbench.catalog-board.wb.fn-lbl-start"), views))}
      ${specimen(say("workbench.catalog-board.wb.fn-cap-overflow-mid"), strip(say("workbench.catalog-board.wb.fn-lbl-mid"), views, ' data-catalog-scroll="middle"'))}
      ${specimen(say("workbench.catalog-board.wb.fn-cap-rtl"), strip(say("workbench.catalog-board.wb.fn-lbl-rtl"), views, ' dir="rtl"'))}
      ${specimen(say("workbench.catalog-board.wb.fn-cap-fits"), strip(say("workbench.catalog-board.wb.fn-lbl-fits"), views.slice(0, 3)))}
    </div>
    <div class="mw-catalog__specimens">
      <figure class="mw-catalog__specimen"><figcaption>${say("workbench.catalog-board.wb.fn-cap-copy")}</figcaption><div class="mw-catalog-row"><button type="button" class="mw-btn mw-btn--secondary" data-catalog-copy="ok">${say("workbench.catalog-board.wb.fn-copy-ok")}</button><button type="button" class="mw-btn mw-btn--secondary" data-catalog-copy="fail">${say("workbench.catalog-board.wb.fn-copy-fail")}</button></div></figure>
      <figure class="mw-catalog__specimen"><figcaption>${say("workbench.catalog-board.wb.fn-cap-disclosure")}</figcaption>${renderCollapsible({ summary: say("workbench.catalog-board.wb.fn-disclosure-sum"), body: "<p>specs/visual-ui-experience/spec.md</p><p>DESIGN.md</p><p>packages/design-system/src/styles/disclosure.ts</p>" })}</figure>
      <figure class="mw-catalog__specimen"><figcaption>${say("workbench.catalog-board.wb.fn-cap-num")}</figcaption><div class="mw-catalog-row"><span class="mw-num" data-num-ghost="${say("workbench.catalog-board.wb.fn-num-ghost")}" data-catalog-elapsed>${say("workbench.catalog-board.wb.fn-num-init")}</span><button type="button" class="mw-btn mw-btn--secondary">${say("workbench.catalog-board.wb.fn-stop")}</button></div></figure>
      <figure class="mw-catalog__specimen"><figcaption>${say("workbench.catalog-board.wb.fn-cap-media")}</figcaption><div class="mw-catalog-media" data-catalog-media><img alt="${say("workbench.catalog-board.wb.fn-media-alt")}" src="${MEDIA_SPECIMEN}"></div><div class="mw-catalog-row"><button type="button" class="mw-btn mw-btn--secondary mw-btn--sm" data-catalog-media-zoom>${t("workbench.primitive-catalog.actual-size")}</button></div></figure>
      <script type="application/json" data-catalog-bursts>${streamBursts(say)}</script>
      ${stream(2, say("workbench.catalog-board.wb.fn-cap-stream-2"))}
      ${stream(6, say("workbench.catalog-board.wb.fn-cap-stream-6"))}
      <figure class="mw-catalog__specimen"><figcaption>${follow}</figcaption>
        <div class="mw-catalog-follow" data-catalog-follow tabindex="0" role="region" aria-label="${follow}" style="height:120px;overflow:auto;font-size:12px;line-height:20px"></div>
        <div class="mw-catalog-row">${replay}${latest}</div></figure>
    </div>
    <div class="mw-catalog__specimens">
      <figure class="mw-catalog__specimen"><figcaption>${say("workbench.catalog-board.wb.fn-cap-fit")}</figcaption><textarea class="mw-textarea mw-catalog-fit" data-fit rows="2" aria-label="${say("workbench.catalog-board.wb.fn-fit-label")}" placeholder="${say("workbench.catalog-board.wb.fn-fit-placeholder")}"></textarea></figure>
      <figure class="mw-catalog__specimen"><figcaption>${say("workbench.catalog-board.wb.fn-cap-fit-max")}</figcaption><textarea class="mw-textarea mw-catalog-fit" data-fit style="--fit-max:160px" rows="2" aria-label="${say("workbench.catalog-board.wb.fn-fit-max-label")}">${lines}</textarea></figure>
    </div>
  </section>`;
}

/** The specimen boxes are narrower than the strips, so the strips overflow the way a narrow pane makes them. */
export const FOUNDATION_SPECIMEN_STYLES = `.mw-catalog-fit{width:min(100%,280px)}.mw-catalog-stream{width:min(100%,280px);min-height:120px;font-size:13px;line-height:20px}.mw-catalog-stream p{margin:0 0 8px}`
  // Compare just the initial blur. Both samples run the shared reply renderer.
  + `.mw-catalog-stream[data-catalog-stream="6"]{--mw-ink-blur:6px}`
  + `.mw-catalog-media{width:min(100%,280px);height:180px;border-radius:8px;background:var(--wash)}.mw-catalog-fade-box{width:min(100%,280px)}.mw-catalog-fade-box [data-catalog-fade]{max-width:100%;overflow-x:auto;flex-wrap:nowrap}.mw-catalog-fade-box .mw-toggle{flex:none;white-space:nowrap}.mw-catalog-row{display:flex;align-items:center;gap:8px}`
  // The middle specimen opens scrolled to its fifth view, as a person scrolling would leave it; no script.
  + `[data-catalog-scroll=middle]>:nth-child(5){scroll-initial-target:nearest;scroll-snap-align:center}`;

/**
 * Interactive `/__ui/catalog#on-demand-help` specimen for the 4 Batch 03 approved board additions (VUX-55, VUX-56):
 * 1) `mw-btn` expanded/pressed state (`aria-expanded="true"` / `aria-pressed="true"` with `--nav-active`)
 * 2) `.mw-facts` / `.mw-fact-row` pre-action facts block (neutral, ok, warn + action, out/external send)
 * 3) `.mw-help-content` structured help body (highlighted section, collapsible advanced, error + retry)
 * 4) `.mw-help-card` Scheme A anchored floating card + skippable first-visit tip + right-side continuation
 *
 * Demo interactivity lives in compiled TypeScript inside `@molis-ai/molis-work-design-system` (`src/browser/catalog.ts`).
 */
export const ON_DEMAND_HELP_SPECIMEN_STYLES = `
  .mw-help-spec-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr));gap:16px;align-items:start}
  .mw-help-spec-card{padding:16px;border-radius:var(--r-card,12px);border:1px solid var(--line);background:var(--paper);display:flex;flex-direction:column;gap:12px}
  .mw-help-spec-card h3{margin:0;font-size:13px;font-weight:600;color:var(--muted)}
  .mw-help-spec-head{display:flex;align-items:center;gap:8px;justify-content:space-between;padding-bottom:10px;border-bottom:1px solid var(--line)}
  .mw-help-spec-head strong{font-size:15px;font-weight:600}
  .mw-help-spec-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
  .mw-help-spec-link{margin:0}
  .mw-help-spec-side{border:1px solid var(--line);border-radius:var(--r-card,12px);overflow:hidden;min-height:220px}
`.replace(/\n\s*/g, "");

export function renderOnDemandHelpSection(say: (key: string) => string): string {
  const topics: MwHelpTopicData[] = [{
    id: "specimen-page",
    title: say("workbench.on-demand-help-specimens.topic-title"),
    context: say("workbench.on-demand-help-specimens.topic-context"),
    sections: [
      { id: "what", heading: say("workbench.on-demand-help-specimens.section-what"), body: say("workbench.on-demand-help-specimens.what-body") },
      { id: "examples", heading: say("workbench.on-demand-help-specimens.section-examples"), items: [say("workbench.on-demand-help-specimens.example-1"), say("workbench.on-demand-help-specimens.example-2")] },
      { id: "who", heading: say("workbench.on-demand-help-specimens.section-who"), body: say("workbench.on-demand-help-specimens.who-body") },
      { id: "advanced", heading: say("workbench.on-demand-help-specimens.section-advanced"), collapsible: true, summary: say("workbench.on-demand-help-specimens.adv-summary"), items: [say("workbench.on-demand-help-specimens.adv-item-tz"), say("workbench.on-demand-help-specimens.adv-item-missed")] },
    ],
  }];
  const facts = renderPreActionFacts({
    heading: say("workbench.on-demand-help-specimens.fact-heading"),
    rows: [
      { icon: "file", text: say("workbench.on-demand-help-specimens.fact-read-text"), detail: say("workbench.on-demand-help-specimens.fact-read-detail") },
      { tone: "ok", icon: "sparkles", text: say("workbench.on-demand-help-specimens.fact-model-text"), detail: say("workbench.on-demand-help-specimens.fact-model-detail") },
      { tone: "warn", icon: "alert", text: say("workbench.on-demand-help-specimens.fact-missing-text"), detail: say("workbench.on-demand-help-specimens.fact-missing-detail"), action: { label: say("workbench.on-demand-help-specimens.fact-missing-action") } },
      { tone: "out", icon: "mail", text: say("workbench.on-demand-help-specimens.fact-email-text"), detail: say("workbench.on-demand-help-specimens.fact-email-detail") },
    ],
  });
  const staticBody = renderHelpContent({
    sections: topics[0]!.sections,
    focusId: "who",
  });
  const errorBody = renderHelpContent({
    sections: [],
    error: {
      title: say("common.help.load-failed-title"),
      body: say("workbench.on-demand-help-specimens.error-body"),
      retryLabel: say("common.help.retry"),
    },
  });
  return `<section class="mw-catalog__section" id="on-demand-help" data-primitive="on-demand-help" data-help-specimen>
    <h2>${escapeHtml(say("workbench.on-demand-help-specimens.title"))}</h2>
    <p class="mw-catalog__note">${escapeHtml(say("workbench.on-demand-help-specimens.note"))}</p>
    ${renderHelpDataScript(topics)}
    <div class="mw-help-spec-grid">
      <div class="mw-help-spec-card mw-help-anchor-col">
        <h3>${escapeHtml(say("workbench.on-demand-help-specimens.card-1"))}</h3>
        <div class="mw-help-spec-head">
          <strong>${escapeHtml(say("workbench.on-demand-help-specimens.new-schedule"))}</strong>
          ${renderHelpButton({ topic: "specimen-page", label: say("common.help.title"), id: "specimen-help-entry" })}
        </div>
        ${renderHelpFirstVisitTip({
          storageKey: "catalog-help-demo",
          text: say("workbench.on-demand-help-specimens.tip-text"),
          actionLabel: say("workbench.on-demand-help-specimens.open-help"),
          skipLabel: say("workbench.on-demand-help-specimens.skip"),
          topic: "specimen-page",
        })}
        <p class="mw-help-spec-link">
          ${renderHelpButton({ topic: "specimen-page", focus: "who", label: say("workbench.on-demand-help-specimens.about-this"), variant: "link", id: "specimen-who-entry" })}
        </p>
        <div class="mw-help-spec-row">
          ${renderButton({ variant: "ghost", size: "sm", icon: "question", label: say("workbench.on-demand-help-specimens.expanded-ghost"), attrs: { "aria-expanded": "true" } })}
          ${renderButton({ variant: "secondary", size: "sm", label: say("workbench.on-demand-help-specimens.pressed-secondary"), attrs: { "aria-pressed": "true" } })}
        </div>
        <div class="mw-help-spec-row">
          ${renderButton({ variant: "secondary", size: "sm", label: say("workbench.on-demand-help-specimens.simulate-error"), attrs: { "data-help-specimen-fail": true, "aria-pressed": "false" } })}
          ${renderButton({ variant: "ghost", size: "sm", label: say("workbench.on-demand-help-specimens.reset-tip"), attrs: { "data-help-specimen-reset-tip": true } })}
        </div>
        <h3>${escapeHtml(say("workbench.on-demand-help-specimens.card-2"))}</h3>
        ${facts}
      </div>
      <div class="mw-help-spec-card">
        <h3>${escapeHtml(say("workbench.on-demand-help-specimens.card-3"))}</h3>
        ${staticBody}
      </div>
      <div class="mw-help-spec-card">
        <h3>${escapeHtml(say("workbench.on-demand-help-specimens.card-4"))}</h3>
        ${errorBody}
        <div class="mw-help-spec-side mw-help-side" data-help-specimen-side hidden>
          <div class="mw-help-side__head">${icon("question")}<strong class="mw-help-side__title">${escapeHtml(say("workbench.on-demand-help-specimens.side-title"))}</strong></div>
          <div class="mw-help-side__ctx" data-help-specimen-side-ctx></div>
          <div class="mw-help-side__body" data-help-specimen-side-body></div>
        </div>
      </div>
    </div>
  </section>`;
}

/** The workbench return control and the separate prompt to resume a step after a reload (§9, U2 and U4). */
type Say = (text: string, values?: Record<string, string | number>) => string;

function returnTripFigure(_L: Say, caption: string, body: string): string {
  return `<figure class="mw-catalog__specimen"><figcaption>${escapeHtml(caption)}</figcaption>${body}</figure>`;
}

function bar(name: string, state: ReturnBarState, body: string, kept = false): string {
  return renderReturnBar({
    back: state === "gone" ? t.text("workbench.settings-return.close-settings") : t.text("workbench.settings-return.name", { name }),
    stay: state === "waiting" ? t.text("workbench.settings-return.cancel-auto") : t.text("workbench.settings-return.stay"),
    body: body + (kept ? t.text("workbench.settings-return.what-wrote-kept") : ""),
    label: t.text("workbench.settings-directory.where-came"), state,
  });
}

function barsSpecimen(): string {
  const barRow = (label: string, body: string) => `<li><span>${escapeHtml(label)}</span>${body}</li>`;
  return `<ul class="mw-return-board__states">
    ${barRow(t.text("workbench.return-trip-specimens.waiting"), bar("Coding", "waiting", t.text("workbench.settings-return.waiting-model"), true))}
    ${barRow(t.text("workbench.return-trip-specimens.waiting-connect"), bar("Feed", "waiting", t.text("workbench.settings-return.waiting-connection")))}
    ${barRow(t.text("workbench.return-trip-specimens.already-set-up"), bar("Feed", "look", t.text("workbench.settings-return.back-instruction")))}
    ${barRow(t.text("workbench.return-trip-specimens.set-up"), bar("Coding", "ready", t.text("workbench.settings-return.ready")))}
    ${barRow(t.text("workbench.return-trip-specimens.page-closed"), bar("Images", "gone", t.text("workbench.settings-return.source-closed")))}
  </ul>`;
}

function narrowSpecimen(): string {
  return `<div class="mw-return-board__narrow">${bar("Cognia", "waiting", t.text("workbench.settings-return.waiting-model"))}</div>`;
}

function resumeSpecimen(_L: Say): string {
  const prompt = (title: string, body: string, resume: string) =>
    renderResumePrompt({ title: t.text(title), body: t.text(body), resume: t.text(resume), dismiss: t.text("workbench.return-trip-specimens.not-now") });
  return `<div class="mw-return-board__prompts">
    ${prompt("workbench.return-trip-specimens.model-went-set-up-ready", "workbench.return-trip-specimens.what-wrote-still-message-box", "workbench.return-trip-specimens.send-now")}
    ${prompt("workbench.return-trip-specimens.git-hub-connected", "workbench.return-trip-specimens.push-these-3-commits-now", "workbench.return-trip-specimens.push-now")}
  </div>`;
}

export function renderReturnTripSection(readText: Say): string {
  return `<section class="mw-catalog__section" id="return-trips" data-primitive="return-trips"><h2>${escapeHtml(t.text("workbench.return-trip-specimens.back-where-were"))}</h2>
    <div class="mw-catalog__specimens">
      ${returnTripFigure(readText, t.text("workbench.return-trip-specimens.return-control"), barsSpecimen())}
      ${returnTripFigure(readText, t.text("workbench.return-trip-specimens.return-bar-narrow-390"), narrowSpecimen())}
      ${returnTripFigure(readText, t.text("workbench.return-trip-specimens.carry-back-after-reload-reopen-asked-once-before"), resumeSpecimen(readText))}
    </div>
  </section>`;
}

/** The board's own layout for the section; the parts' look is the design system's (`.mw-return-bar`, `.mw-resume-prompt`). */
export const RETURN_TRIP_SECTION_STYLES = ".mw-return-board__states{display:grid;gap:12px;max-width:760px;margin:0;padding:0;list-style:none}"
  + ".mw-return-board__states>li{display:grid;grid-template-columns:96px minmax(0,1fr);align-items:center;gap:12px;min-width:0}"
  + ".mw-return-board__states>li>span:first-child{color:var(--ink-soft);font-size:12px}"
  + ".mw-return-board__narrow{box-sizing:border-box;width:390px;max-width:100%;padding:16px;border:1px dashed var(--line);border-radius:12px}"
  + ".mw-return-board__prompts{display:grid;gap:24px;max-width:560px}"
  + "@media (max-width:760px){.mw-return-board__states>li{grid-template-columns:minmax(0,1fr);gap:4px}}";

/**
 * The component board's 设置的行 section (specs/screen-polish/p5-settings.md): the three rows every settings page is written in
 * — 设置行, 对象行 with its 问句行, 列表行 — drawn with the SDK's own functions and the design system's `SETTINGS_DOCUMENT_STYLES`,
 * at the settings document's 760px measure. The names and states are the product's own words; nothing here is stored.
 */
const text = t.text;
const settingsRowFigure = (caption: string, body: string) =>
  `<figure class="mw-catalog__specimen"><figcaption>${escapeHtml(text(caption))}</figcaption><div class="mw-settings-board">${body}</div></figure>`;
const select = (label: string, options: readonly string[]) =>
  renderSelect({ attrs: { "aria-label": text(label) }, optionsHtml: options.map(option => `<option>${escapeHtml(option)}</option>`).join("") });

function settingRows(): string {
  return renderSettingsSection({ title: text("workbench.settings-assistant.assistant"), body:
    renderSettingRow({ name: text("workbench.settings-assistant.let-assistant-use-computer"), hint: text("workbench.settings-row-specimens.switch-hint"), label: true, control: renderSwitch({ checked: true }) })
    + renderSettingRow({ name: text("workbench.settings-assistant.lookback-unit"), hint: text("workbench.settings-assistant.lookback"),
      control: select("workbench.settings-assistant.lookback-unit", [text("workbench.settings-assistant.hours"), text("workbench.settings-assistant.days")]) })
    + renderSettingRow({ name: text("workbench.settings-assistant.memory-in-use"), hint: text("workbench.settings-row-specimens.button-hint"), control: renderButton({ label: text("workbench.settings-assistant.open-personal-memories"), variant: "secondary" }) }) });
}

function openRow(): string {
  const places = ["Coding", "Pages", "Inbox", "Goals", "Feed", "Shelf", "Issue"];
  return renderSettingsSection({ body: renderSettingRow({ name: text("workbench.notification.quiet-pages"), hint: text("workbench.notification.quiet-pages-about"),
    fold: { label: text("workbench.notification.quiet-pages-count", { count: 3 }), open: true,
      body: `<div class="mw-choice-group" role="group" aria-label="${t("workbench.notification.quiet-pages")}">${places.map((label, index) => renderChoice({ label, selected: index < 3 })).join("")}</div>` } }) });
}

function objectRows(): string {
  const [first, second, third, fourth] = Object.values(RUNTIME_DISPLAY_NAMES) as string[];
  const code = (value: string) => `<code>${escapeHtml(value)}</code>`;
  // What stops every row at once is said once, in a card of its own above them, with the one thing to do about it.
  return renderSettingsSection({ body: renderObjectRow({ name: text("workbench.settings-runtimes.install-incomplete"), hint: text("workbench.settings-runtimes.check-diagnostics-repair-molis-work-install-first"),
    icon: "circle-alert", className: "mw-object-row--alert", action: renderButton({ label: text("workbench.settings-runtimes.open-diagnostics"), variant: "secondary", size: "sm" }) }) })
  + renderSettingsSection({ title: text("workbench.settings-runtimes.connected"), body:
    renderObjectRow({ name: first ?? "", hint: text("workbench.settings-runtimes.mcp-points-at-install"), icon: "terminal", open: true,
      state: { label: text("workbench.settings-runtimes.connected"), tone: "success" },
      body: renderQuestionList({ rows: [
        { question: text("workbench.settings-runtimes.where-installed"), answer: code("~/.local/bin/codex") },
        { question: text("workbench.settings-runtimes.where-config"), answer: code("~/.codex/config.toml") },
        { question: text("workbench.settings-runtimes.does-it-connect"), answer: escapeHtml(text("workbench.settings-runtimes.mcp-points-at-install")),
          action: renderButton({ label: text("workbench.settings-runtimes.preview-removal"), variant: "secondary", size: "sm" }) },
      ] }) })
    + renderObjectRow({ name: second ?? "", hint: text("workbench.settings-runtimes.older-incomplete-molis-work-connection-was-found"), icon: "terminal",
      state: { label: text("workbench.settings-runtimes.needs-repair"), tone: "warning" }, action: renderButton({ label: text("workbench.settings-runtimes.preview-repair"), variant: "secondary" }),
      body: renderQuestionList({ rows: [{ question: text("workbench.settings-runtimes.where-config"), answer: code("~/.claude.json") },
        { question: text("workbench.settings-runtimes.does-it-connect"), answer: escapeHtml(text("workbench.settings-runtimes.older-incomplete-molis-work-connection-was-found")) }] }) })
    + renderObjectRow({ name: third ?? "", hint: text("workbench.settings-runtimes.check-diagnostics-repair-molis-work-install-first"), icon: "terminal",
      state: { label: text("workbench.settings-runtimes.install-incomplete"), tone: "danger" }, action: renderButton({ label: text("workbench.settings-runtimes.open-diagnostics"), variant: "secondary" }) })
    + renderObjectRow({ name: fourth ?? "", hint: text("workbench.settings-runtimes.that-runtime-was-not-found-machine"), icon: "terminal", state: { label: text("workbench.settings-runtimes.not-found") } }) });
}

function listRows(): string {
  const row = (name: string, meta: string) => `<li class="mw-list-row"><span class="mw-setting-row__copy"><strong>${escapeHtml(text(name))}</strong><span>${escapeHtml(text(meta))}</span></span>${renderButton({ label: text("common.control.delete"), variant: "ghost" })}</li>`;
  return renderSettingsSection({ title: text("workbench.mcp-access.capabilities"), lead: renderListToolbar({ label: text("workbench.mcp-access.search-capabilities"),
    search: `<input class="mw-input" type="search" placeholder="${t("workbench.mcp-access.name-purpose-provider")}" aria-label="${t("workbench.mcp-access.search-capabilities")}">`,
    filters: select("workbench.mcp-access.show", [text("workbench.mcp-access.all"), text("workbench.mcp-access.authorized")]),
    more: { label: text("workbench.settings-memory.more-filters"), body: select("workbench.mcp-access.access-scope", [text("workbench.mcp-access.global-capabilities")]) },
    end: renderButton({ label: text("workbench.mcp-access.update-list"), variant: "secondary", size: "sm" }) }),
    body: `<ul class="mw-setting-list">${row("workbench.settings-assistant.memory", "workbench.mcp-access.authorized")}${row("workbench.notification.settings", "workbench.mcp-access.needs-attention")}</ul>` });
}

/** The section the board places after 回到原处. */
export function renderSettingsRowsSection(): string {
  return `<section class="mw-catalog__section" id="settings-rows" data-primitive="settings-rows"><h2>${t("workbench.settings-row-specimens.title")}</h2>
    <div class="mw-catalog__specimens">
      ${settingsRowFigure("workbench.settings-row-specimens.setting-row", settingRows())}
      ${settingsRowFigure("workbench.settings-row-specimens.setting-open", openRow())}
      ${settingsRowFigure("workbench.settings-row-specimens.object-row", objectRows())}
      ${settingsRowFigure("workbench.settings-row-specimens.list-row", listRows())}
      ${settingsRowFigure("workbench.settings-row-specimens.kanban", renderKanban({ label: text("workbench.settings-row-specimens.kanban"), columns: [
        { id: "open", label: text("common.board.not-done"), cards: [{ id: "a", title: text("workbench.settings-assistant.memory"), hint: text("workbench.mcp-access.authorized") }, { id: "b", title: text("workbench.notification.settings") }] },
        { id: "done", label: text("common.board.done"), cards: [] }] }))}
    </div>
  </section>`;
}

/** The board's own layout for the section: the settings document's measure on paper. The rows' look is the design system's. */
export const SETTINGS_ROWS_SECTION_STYLES = ".mw-settings-board{box-sizing:border-box;width:760px;max-width:100%}"
  + ".mw-settings-board>.mw-settings-section:first-child{margin-top:0}.mw-settings-board .mw-list-row{align-items:center}";

// The component board's 语言与文字 section (specs/font-and-skin-system/a-section-contract.md §8.2): the platform's text tools used the way §1.1 writes
// them, by the Host (its `t` and `format` read the workbench's language files, `apps/workbench/resources/locales/`) and by the page (the same tools,
// bundled), and a language switch that reloads the board in the chosen language, as the product does. A development tool: nothing here is a product control.

/** The platform's own words (the `locale` row of `packages/design-system/resources/registry.json`). */
const WORKBENCH_OWNER = "workbench";
/** A second owner on the same page: its words are its own, looked up by its own name, and a key of one never answers for the other. */
const SAMPLE_OWNER = "d4dc9afe-20ed-4b70-8e7e-7b779265a119";
const SAMPLE_PACKS: readonly UiLocalePack[] = [
  { format_version: UI_FORMAT_VERSIONS.locale, owner: SAMPLE_OWNER, locale: "en", messages: { "workbench.env.owner": "Words of a sample plugin" } },
  { format_version: UI_FORMAT_VERSIONS.locale, owner: SAMPLE_OWNER, locale: "zh", messages: { "workbench.env.owner": "样例插件自己的词" } },
  { format_version: UI_FORMAT_VERSIONS.locale, owner: SAMPLE_OWNER, locale: "ja", messages: { "workbench.env.owner": "サンプルプラグイン独自の文言" } },
];

/** A name with ' and &: `renderButton` escapes its label, so the label is `t.text`. */
const SAMPLE_TITLE = "Tom's R&D notes";
const SAMPLE_AT = "2026-11-07T09:30:00.000Z";

/** What the page computes again (`resolveUiEnvironment` reads only which definitions are in force), so the two can be compared. */
const SPEC_IDENTITY: UiSpecFile = { format_version: BASELINE_SPEC.format_version, id: BASELINE_SPEC.id, revision: BASELINE_SPEC.revision,
  baseline_skin: BASELINE_SPEC.baseline_skin, baseline_font: BASELINE_SPEC.baseline_font, groups: [], font_roles: [], components: [] };
const SKIN_IDENTITY: UiSkinFile = { format_version: UI_FORMAT_VERSIONS.skin, id: BASELINE_SKIN.ref.id, revision: BASELINE_SKIN.ref.revision, spec: BASELINE_SKIN.spec,
  name: BASELINE_SKIN.name, recommended_font: BASELINE_SKIN.recommended_font, light: {}, dark: {}, shared: {}, terminal: {} };

/** A skin a person wrote, wrong four ways: what `parseSkinFile` says of each is what an author sees. */
function skinChecks(): string {
  const base = { format_version: UI_FORMAT_VERSIONS.skin, id: "board-sample", revision: 1, spec: SKIN_IDENTITY.spec, name: { literal: "Sample" }, recommended_font: SKIN_IDENTITY.recommended_font, light: {}, dark: {}, shared: {}, terminal: {} };
  const files: ReadonlyArray<readonly [string, string]> = [
    ["repeated-name.json", JSON.stringify(base).replace('{"format_version":1,', '{"format_version":1,"id":"other",')],
    ["css-text.json", JSON.stringify({ ...base, light: { accent: "red; background: blue" } })],
    ["outside-url.json", JSON.stringify({ ...base, light: { "shadow-soft": "url(https://example.com/x.png)" } })],
    ["locked-role.json", JSON.stringify({ ...base, shared: { "focus-stroke": { px: 3 } } })],
  ];
  return files.map(([file, source]) => {
    const result = parseSkinFile(source, BASELINE_SPEC, { file });
    const problems = result.ok ? [] : result.problems;
    return `<li data-board-env-check="${file}"><code>${file}</code><ul>${problems.map(({ code, path, reason }) => `<li><code>${code}</code> <code>${escapeHtml(path)}</code> ${escapeHtml(reason)}</li>`).join("")}</ul></li>`;
  }).join("");
}

/**
 * The section's content in the language of the scope it is drawn in, as business code writes it: `t` and `format` only, no language and no owner.
 * The Host draws it once a language and puts both in the page (`renderEnvironmentSection`).
 */
export function renderEnvironmentSpecimen(locale: WebLocale): string {
  const sampleText = createTextReader({ packs: SAMPLE_PACKS, locale });
  const lines = Array.from({ length: 12 }, (_, index) => `<p>${t("workbench.env.line", { n: index + 1 })}</p>`).join("");
  return `<h2>${t("workbench.env.title")}</h2>
    <p class="mw-board-env__lead">${t("workbench.env.lead")}</p>
    <dl class="mw-board-env__facts">
      <dt>${t("workbench.env.skin")}</dt><dd>${t("workbench.skin.garden-pottery")}</dd>
      <dt>${t("workbench.env.font")}</dt><dd>${t("workbench.font.system-sans")}</dd>
      <dt>${t("workbench.env.owners")}</dt><dd>${t("workbench.env.owner")} · ${sampleText({ owner: SAMPLE_OWNER, key: "workbench.env.owner" })}</dd>
      <dt>${t("workbench.env.when")}</dt><dd><time datetime="${SAMPLE_AT}">${format.date(SAMPLE_AT, "datetime")}</time></dd>
      <dt>${t("workbench.env.count")}</dt><dd>${t("workbench.env.saved", { count: 1 })} · ${t("workbench.env.saved", { count: 3 })} · ${format.number(12345, "compact")}</dd>
    </dl>
    <p class="mw-board-env__actions">${renderButton({ label: t.text("workbench.env.rename", { title: SAMPLE_TITLE }), variant: "secondary" })}<input type="button" class="mw-btn mw-btn--ghost mw-btn--sm" value="${t("workbench.env.clear")}"></p>
    <label class="mw-board-env__field"><span>${t("workbench.env.search")}</span><input class="mw-input" type="search" data-board-env-search placeholder="${t("workbench.env.search-hint")}" aria-label="${t("workbench.env.search")}"></label>
    <details class="mw-collapsible" data-board-env-more><summary>${t("workbench.env.more")}</summary><div class="mw-collapsible__body"><p>${t("workbench.env.more-body")}</p></div></details>
    <div class="mw-board-env__scroll" data-board-env-scroll tabindex="0" role="region" aria-label="${t("workbench.env.lines")}">${lines}</div>
    <p class="mw-board-env__same" data-board-env-same><span>${t("workbench.env.same")}</span> <q data-board-env-user translate="no">保存</q> <span data-board-env-word>${t("workbench.env.save")}</span></p>
    <p class="mw-board-env__same"><button type="button" class="mw-btn mw-btn--primary mw-btn--sm" data-board-env-save>${t("workbench.env.save")}</button><span class="mw-board-env__editable" contenteditable="true" data-board-env-editable role="textbox" aria-label="${t("workbench.env.editable")}">保存</span></p>
    <ul class="mw-board-env__rows" data-board-env-rows><li>${t("workbench.env.row", { n: 1 })}</li></ul>
    <p class="mw-board-env__actions">${renderButton({ label: t.text("workbench.env.add-row"), variant: "secondary", attrs: { "data-board-env-add-row": true } })}${renderButton({ label: t.text("workbench.env.add-user"), variant: "ghost", attrs: { "data-board-env-add-user": true } })}</p>
    <p class="mw-board-env__snapshot" data-board-env-snapshot>${t("workbench.env.snapshot-pending")}</p>
    <ul class="mw-board-env__checks" translate="no">${skinChecks()}</ul>`;
}

/** The section: the content on show and what the page's own text tools need. */
export function renderEnvironmentSection(render: string, lang: WebLocale): string {
  const pack = pluginTextForOwner(WORKBENCH_OWNER)?.pack(lang);
  const packs = [...(pack ? [{ ...pack, messages: Object.fromEntries(Object.entries(pack.messages).filter(([key]) => key.startsWith("workbench.env."))) }] : []), ...SAMPLE_PACKS];
  const snapshots = { [lang]: resolveUiEnvironment({ spec: SPEC_IDENTITY, skin: SKIN_IDENTITY, locale: { tag: lang, source: "explicit" } }) };
  const data = JSON.stringify({ locale: lang, packs, environment: { spec: SPEC_IDENTITY, skin: SKIN_IDENTITY, snapshots } }).replace(/</gu, "\\u003c");
  const languages = renderToggleGroup({ label: t.text("workbench.env.switch"), items: WORKBENCH_LANGUAGES.languages.map(({ tag, name }) => ({ value: tag, label: name, current: tag === lang, attrs: { "data-board-env-lang": tag } })) });
  return `<section class="mw-catalog__section" id="environment" data-primitive="environment">
    <div class="mw-board-env__bar">${languages}</div>
    <div class="mw-board-env" id="board-env" data-board-env-live>${render}</div>
    <script type="application/json" data-board-env-data>${data}</script>
  </section>`;
}

export const ENVIRONMENT_SECTION_STYLES = ".mw-board-env{display:grid;gap:12px;max-width:720px}.mw-board-env__bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-bottom:12px}"
  + ".mw-board-env__facts{display:grid;grid-template-columns:max-content 1fr;gap:4px 16px;margin:0}.mw-board-env__facts dd{margin:0}"
  + ".mw-board-env__actions,.mw-board-env__same{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:0}.mw-board-env__field{display:grid;gap:4px;max-width:360px}"
  + ".mw-board-env__scroll{max-height:120px;overflow:auto;border:1px solid var(--line);border-radius:var(--r-control,6px);padding:4px 12px}"
  + ".mw-board-env__editable{min-width:48px;padding:2px 6px;border:1px dashed var(--line-strong);border-radius:4px}"
  + ".mw-board-env__rows{margin:0;padding-left:20px}.mw-board-env__checks{margin:0;padding-left:20px;color:var(--muted);font-size:13px}";

export const ENVIRONMENT_SECTION_SCRIPT = readFileSync(new URL("./board-environment-section.js", import.meta.url), "utf8").trim();
