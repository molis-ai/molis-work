import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { CHART_STYLES, COMPOSITION_STYLES, CRAFT_FINISH_CLIENT_SCRIPT, CRAFT_FINISH_STYLES } from "@molis-ai/molis-work-design-system";
import { COMPOSITION_BUDGET, PRIMITIVE_CATALOG_IDS, renderPrimitiveCatalog, resolveCatalogSay } from "@molis-ai/molis-work-design-board";
import { presentationOwnerHue, renderColumnChart, renderRails, renderShareBar, renderSparkline } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderMolisWorkWorkbenchStylesheet } from "../apps/workbench/dist/page-assets.js";
import { withPageText } from "./fixtures/page-text.js";
// The board's words (`resources/locales/catalog/`) are registered by the board's own entry, as when the Host loads it in developer mode.
import "@molis-ai/molis-work-app-workbench/board";

// The design language the board opens with (specs/archive/workbench-experience-upgrade/spec.md「第一轮：全局设计语言」; DESIGN「Colors → Pairing」,
// 「Layout → Zones」,「Motion」): what each colour means, which change gets which motion, and a board whose index is read by chapter.
// What the page does with the specimens (the find field, the measured contrast, the three motions) is in board-design-language.e2e.test.ts.

const board = withPageText("zh", [], renderPrimitiveCatalog);
const source = (path: string) => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), "utf8");
const sectionOf = (id: string) => {
  const start = board.indexOf(`<section class="mw-catalog__section" id="${id}"`);
  assert.ok(start >= 0, `section ${id}`);
  return board.slice(start, board.indexOf("</section>", start));
};
const index = board.slice(board.indexOf('<nav class="mw-catalog__index"'), board.indexOf("</nav>"));

test("UXUP-02 an owner's identity hue is a cool one, the same for the same plugin", () => {
  const cool = new Set(["blue", "indigo", "purple", "slate", "steel"]);
  const ids = ["04e96c4f-993a-405f-8b01-d65d1b47ef51", "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891", "41df8c2c-f1c7-4cd6-8f20-e59848760bc1", "e09bb1cc-e709-492a-a1f8-b27ed89514c8", "94020ba8-1177-4976-a21a-f2ee58b702e2", "4195638c-0ef3-4d89-9f95-e97baad5e8c8",
    "system.shelf", "1af96624-4c5a-46a1-a53e-e5e5c6fdb973", "19151cca-9532-4d27-b1b0-07594baf56de", "5d77a123-8e1d-487c-b150-a75c064704c8", ...Array.from({ length: 200 }, (_, n) => `dev.author.plugin-${n}`)];
  const seen = new Set<string>();
  for (const id of ids) {
    const hue = presentationOwnerHue(id);
    assert.ok(cool.has(hue), `${id} takes ${hue}: a warm, red, green, cyan or grey hue would read as a state`);
    assert.equal(presentationOwnerHue(id), hue, "the same id keeps its hue");
    seen.add(hue);
  }
  assert.deepEqual([...seen].sort(), [...cool].sort(), "every cool hue is used");
});

test("UXUP-05 the board opens with the design language and its index is grouped by chapter, with a find field", () => {
  const chapters = [...index.matchAll(/data-catalog-group="[^"]*"[^>]*><span>([^<]+)</gu)].map(([, name]) => name);
  assert.deepEqual(chapters.slice(0, 9), ["设计语言", "组装", "图标与状态", "控件", "反馈与浮层", "列表与条目", "动效与机制", "展示逻辑", "模式"]);
  assert.match(index, /<input class="mw-input" type="search" data-catalog-find [^>]*aria-label="[^"]+"/u, "the index has a named find field");
  assert.match(index, /data-catalog-none hidden/u, "the line for a name nobody has starts hidden");
  const order = [...board.matchAll(/<section class="mw-catalog__section" id="([^"]+)"/gu)].map(([, id]) => id);
  assert.equal(order[0], "language", "the first section is the design language");
  for (const [id, chapter] of [["language", "language"], ["palette", "language"], ["pairing", "language"], ["zones", "language"], ["motion", "motion"], ["content-states", "display"]] as const) {
    assert.ok(order.includes(id), `section ${id}`);
    assert.ok(index.includes(`<a href="#${id}" data-catalog-section="${id}" data-catalog-in="${chapter}"`), `${id} is in the index, in the ${chapter} chapter`);
  }
});

test("CBC-01 CBC-02 the board is an overview and a page a chapter: a chapter's page draws its own specimens only, and a section names its chapter's page", () => {
  const sections = (page: string) => [...page.matchAll(/<section class="mw-catalog__section" id="([^"]+)"/gu)].map(([, id]) => id);
  const overview = withPageText("zh", [], () => renderPrimitiveCatalog({ page: "overview" }));
  assert.deepEqual(sections(overview), [], "the overview draws no specimen");
  for (const chapter of ["language", "composition", "icons", "controls", "feedback", "lists", "motion", "display", "patterns"]) {
    assert.ok(overview.includes(`data-catalog-card="${chapter}"`), `the overview has a card for ${chapter}`);
  }
  const motion = withPageText("zh", [], () => renderPrimitiveCatalog({ page: "motion" }));
  assert.deepEqual(sections(motion), ["motion", "transfer", "reflow", "field-wash"], "the motion chapter's page");
  assert.match(motion, /data-catalog-group="motion"[^>]*aria-current="page"/u, "the index marks the chapter in view");
  const named = withPageText("zh", [], () => renderPrimitiveCatalog({ section: "dimmed-rows" }));
  assert.ok(sections(named).includes("dimmed-rows") && sections(named).includes("rows") && !sections(named).includes("motion"), "a section opens the page of the chapter it is in");
  assert.deepEqual(sections(withPageText("zh", [], () => renderPrimitiveCatalog({ section: "no-such-part" }))), [], "a name nobody has opens the overview");
});

test("CBC-03 a specimen says what its parts are called and, where the rules say so, when to use it and when not to", () => {
  const button = sectionOf("button"), stage = sectionOf("list-stage");
  assert.match(button, /data-catalog-use/u, "the usage strip is under the heading");
  assert.match(button, /data-catalog-name="\.mw-btn"/u, "a class the specimen writes is offered for copying");
  for (const name of [".mw-stage-list-detail", "[data-detail-mode]"]) assert.ok(stage.includes(`data-catalog-name="${name}"`), `${name} is named on the list–detail stage`);
  assert.ok(sectionOf("dimmed-rows").includes('data-catalog-name="[data-dimmed]"'));
  assert.doesNotMatch(board, /<h2>[^<]* \/ [A-Z][^<]*<\/h2>/u, "a title is written once, in the page's language");
});

test("CBC-04 the composition chapter draws one page the way the language asks: one filled button, one lead, rows on rails, nothing in a frame", () => {
  const page = withPageText("zh", [], () => renderPrimitiveCatalog({ page: "composition" }));
  assert.deepEqual([...page.matchAll(/<section class="mw-catalog__section" id="([^"]+)"/gu)].map(([, id]) => id), ["composition", "composition-levels", "composition-settings", "composition-budget"]);
  // A group of rows is a section of its own, so this chapter's specimens are cut at the next specimen's heading.
  const part = (id: string) => { const from = page.indexOf(`<section class="mw-catalog__section" id="${id}"`); const next = page.indexOf('<section class="mw-catalog__section"', from + 1); return page.slice(from, next < 0 ? undefined : next); };
  const stages = part("composition").split("data-budget-stage>").slice(1);
  const [good, was] = [stages[0]!, stages[1]!];
  const times = (text: string, part: string) => text.split(part).length - 1;
  assert.equal(times(good, "mw-btn--primary"), 1, "the page has one filled button");
  assert.equal(times(good, 'class="mw-lead-row"'), 1, "and one lead: the row that waits on the person");
  assert.equal(times(good, 'class="mw-item"'), 5, "the other five rows are the same part");
  assert.equal(times(good, 'data-tone="waiting"'), 1, "amber is used once");
  for (const framed of ["mw-card", "mw-badge", "mw-alert"]) assert.ok(!good.includes(framed), `no ${framed} on the sheet`);
  const railNames = [...good.matchAll(/<strong>([^<]+)<\/strong>/gu)].map(match => match[1]);
  const cardNames = [...was.matchAll(/mw-comp-was__card"><div><strong>([^<]+)<\/strong>/gu)].map(match => match[1]);
  assert.deepEqual(cardNames, railNames, "both versions present the same tasks in order");
  assert.ok(was.includes("mw-card") && was.includes("mw-badge") && was.includes("mw-alert"), "the contrast is drawn from the same parts pages used to be made of");
  assert.equal(times(part("composition").split('class="mw-comp-rules"')[1]!, "<li><strong>"), 8, "eight rules");
  assert.equal(times(part("composition-settings"), 'class="mw-well__row"'), 5, "a settings page is rows of a name and its value");
});

test("CBC-05 a stage carries the budget it is read against, and the budget is the one the table shows", () => {
  const page = withPageText("zh", [], () => renderPrimitiveCatalog({ page: "composition" }));
  const composition = page.slice(page.indexOf('id="composition"'), page.indexOf('id="composition-levels"')), budget = sectionOf("composition-budget");
  const limits = [...composition.matchAll(/data-budget-limits="([^"]+)"/gu)].map(([, json]) => JSON.parse(json!.replaceAll("&quot;", '"')) as Record<string, number>);
  assert.equal(limits.length, 2, "both stages are read");
  for (const read of limits) assert.deepEqual(read, COMPOSITION_BUDGET);
  assert.deepEqual(COMPOSITION_BUDGET, { boxes: 4, shadows: 10, buttons: 12, chars: 420, colors: 5, sizes: 4 }, "DESIGN「Composition → Budget」");
  for (const limit of Object.values(COMPOSITION_BUDGET)) assert.ok(budget.includes(`<td>≤ ${limit}</td>`), `the table shows ${limit}`);
  assert.match(source("tooling/design-board/src/browser/catalog-workspace.ts"), /data-over/u, "a count over its limit is marked");
});

test("CBC-06 charts and composed parts are flat and in one ink: no gradient, no glow, no colour of their own", () => {
  for (const [name, styles] of [["charts", CHART_STYLES], ["composition", COMPOSITION_STYLES]] as const) {
    assert.doesNotMatch(styles, /gradient\(|drop-shadow|blur\(|#[0-9a-f]{3,8}\b|rgba?\(/iu, `${name}: only tokens, nothing lit`);
    for (const [shadow] of styles.matchAll(/box-shadow:[^;]+;/gu)) assert.match(shadow, /inset 0 -?1px 0 |0 0 0 2px var\(--paper\)/u, `${name}: a shadow is a hairline or a ring of paper, never a lift: ${shadow}`);
  }
  const charts = sectionOf("charts");
  assert.equal(charts.split('class="mw-figure"').length - 1, 1, "one large figure");
  assert.equal(charts.split('data-current="true"').length - 1, 1, "one column is today");
  const emptyTrend = renderSparkline({ values: [], label: "No observations" });
  assert.doesNotMatch(emptyTrend, /<circle|NaN|Infinity/u, "an empty trend has no last observation to mark");
  const shares = renderShareBar({ caption: "By type", total: "10", parts: [
    { name: "None", value: "0", share: 0, shareLabel: "0%" },
    { name: "All", value: "10", share: 1, shareLabel: "100%" },
  ] });
  assert.ok(shares.includes("0%") && shares.includes("100%"), "both categories remain readable in the legend");
  assert.deepEqual([...shares.matchAll(/<i class="mw-share__seg mw-share__seg--(\d+)"/gu)].map(match => match[1]), ["2"], "only a positive share takes space, in its own colour");
  const columns = renderColumnChart({ caption: "c", series: "s", columns: [{ label: "<a>", value: 2, valueLabel: "2" }, { label: "b", value: 8, valueLabel: "8", compare: 16, compareLabel: "16", current: true }] });
  assert.ok(columns.includes("&lt;a&gt;") && !columns.includes("<a>"), "a label is text");
  assert.deepEqual([...columns.matchAll(/block-size:([\d.]+)%/gu)].map(([, size]) => Number(size)), [12.5, 50], "columns share one scale, the earlier period's included");
  assert.match(columns, /aria-label="b, 8, 16" data-current="true"/u, "a column says its figures without the hover");
  assert.doesNotMatch(renderSparkline({ values: [5], label: "one" }), /NaN/u, "one observation still draws");
  const rails = renderRails({ label: "l", groups: [{ label: "g", rows: [{ state: "running", name: "<b>", fact: "f", agent: "working", progress: 2, end: "e" }] }] });
  assert.ok(rails.includes("&lt;b&gt;") && rails.includes("--at:100%") && rails.includes('data-agent="working"'), "a row's name is text and its progress stays within the meter");
});

test("UXUP-01 the principles name the three questions; UXUP-02 each colour has one meaning and the contrast is measured on the board", () => {
  const language = sectionOf("language");
  for (const question of ["我在哪里", "当前状态", "下一步"]) assert.ok(language.includes(`<strong>${question}</strong>`), question);
  assert.equal(language.split("<li>").length - 1, 5, "five pairing rules");

  const pairing = sectionOf("pairing");
  for (const token of ["--action", "--accent", "--tone-progress", "--tone-attention", "--tone-hold", "--tone-blocked", "--tone-done", "--tone-idle"]) {
    assert.ok(pairing.includes(`<code>${token}</code>`), `${token} has a row in the colour-temperature table`);
  }
  const stage = pairing.slice(pairing.indexOf('class="mw-lang-stage"'), pairing.indexOf("</aside>"));
  assert.equal(stage.split("mw-btn--primary").length - 1, 1, "the roles specimen has exactly one primary button");
  assert.equal(stage.split("mw-status--attention").length - 1, 1, "and exactly one warm mark");
  // Ten inks on four surfaces; the page writes the measured ratio into each cell.
  assert.equal(pairing.split("data-lang-contrast").length - 1, 40);
  for (const surface of ["--page", "--paper", "--surface-soft", "--rail"]) assert.ok(pairing.includes(`background:var(${surface})`), surface);
  assert.equal(pairing.split('class="mw-lang-tile"').length - 1, 5, "five identity hues");
  assert.doesNotMatch(pairing, /#[0-9a-f]{6}\b/iu, "the specimens take their colours from tokens");

  const zones = sectionOf("zones");
  for (const zone of ["标题栏", "工作面", "右侧", "底栏", "浮层"]) assert.ok(zones.includes(`<strong>${zone}</strong>`), zone);
});

test("UXUP-03 one change, one motion: turn, ask and carry are written once, on the shared clocks, and stand still under reduced motion", () => {
  const grammar = sectionOf("motion");
  for (const name of ["craft-rise", "craft-fade-in", "molisCraft.carry", "molisCraft.transfer", "molisCraft.turn", "molisCraft.land", "molisCraft.ask", "molisCraft.celebrate", "craft-drop"]) {
    assert.ok(grammar.includes(`<code>${name}</code>`), `${name} is in the grammar table`);
  }
  for (const hook of ["data-lang-carry", 'data-lang-demo="forward"', 'data-lang-demo="back"', 'data-lang-demo="ask"']) assert.ok(grammar.includes(hook), hook);

  const styles = CRAFT_FINISH_STYLES;
  assert.match(styles, /\[data-craft-turn\] \{ animation: craft-turn var\(--dur-arrive, 420ms\) var\(--ease-quint\); \}/u);
  assert.match(styles, /\[data-craft-turn="back"\] \{ --craft-turn-from: -16px; \}/u);
  assert.match(styles, /\[data-craft-ask\] \{ animation: craft-ask var\(--dur-moment, 640ms\) var\(--ease-quint\); \}/u);
  const ask = /@keyframes craft-ask \{([^@]+?)\n  \}/u.exec(styles)?.[1] ?? "";
  assert.match(ask, /var\(--tone-attention/u, "the ring is the your-turn colour");
  assert.doesNotMatch(ask, /\b(?:width|height|inline-size|block-size|margin|padding|border|box-shadow)\s*:/u, "the ring is an outline: nothing reflows");
  assert.match(styles, /::view-transition-group\(craft-carried\) \{ animation-duration: var\(--dur-arrive, 420ms\); animation-timing-function: var\(--ease-quint\); \}/u);
  assert.match(styles, /prefers-reduced-motion: reduce\) \{ \[data-craft-turn\], \[data-craft-ask\] \{ animation: none; \} \}/u);
  for (const name of ["craft-turn", "craft-ask"]) assert.equal(styles.split(`@keyframes ${name} {`).length - 1, 1, `${name} is written once`);

  const script = source("packages/design-system/src/browser/craft-finish.ts");
  assert.match(script, /const craft: MolisCraft = \{ celebrate, land, turn, ask, carry, transfer \};\s*window\.molisCraft = Object\.freeze\(craft\);/u);
  const writes: unknown[] = [], timers: [() => void, number][] = [];
  const node = {
    setAttribute: (name: string, value: string) => writes.push([name, value]),
    removeAttribute: (name: string) => writes.push(name),
  };
  const window = {} as { molisCraft: Record<"land" | "turn" | "ask", (target: typeof node | null) => void> };
  let reduced = true;
  runInNewContext(CRAFT_FINISH_CLIENT_SCRIPT, {
    window, navigator: {}, matchMedia: () => ({ matches: reduced }),
    document: { addEventListener() {}, documentElement: { hasAttribute: () => false }, body: { classList: { contains: () => false } } },
    setTimeout: (remove: () => void, delay: number) => timers.push([remove, delay]),
  });
  const marks = [window.molisCraft.land, window.molisCraft.turn, window.molisCraft.ask];
  for (const mark of marks) mark(node);
  assert.equal(writes.length + timers.length, 0);
  reduced = false;
  for (const mark of marks) { mark(null); mark(node); }
  assert.deepEqual(writes, [["data-craft-new", ""], ["data-craft-turn", "forward"], ["data-craft-ask", ""]]);
  assert.deepEqual(timers.map(([, delay]) => delay), [1700, 600, 900]);
  for (const [remove] of timers) remove();
  assert.deepEqual(writes.slice(3), ["data-craft-new", "data-craft-turn", "data-craft-ask"]);
  assert.match(script, /if \(!\(from instanceof HTMLElement\) \|\| reduced\(\) \|\| typeof document\.startViewTransition !== "function"\) return change\(\);/u,
    "without view transitions, or with reduced motion, the change simply happens");
  assert.ok(CRAFT_FINISH_CLIENT_SCRIPT.includes("molisCraft"), "the bundled program publishes window.molisCraft");
});

test("RAC-370 the component board lists every primitive's section once and carries the bundled demo script", () => {
  const sections = [...board.matchAll(/<section class="mw-catalog__section" id="([^"]+)"/g)].map((match) => match[1]!);
  assert.equal(new Set(sections).size, sections.length, "a section id appears twice");
  for (const id of PRIMITIVE_CATALOG_IDS) assert.match(board, new RegExp(`data-primitive="${id}"`), `the board lost the ${id} specimen`);
  for (const id of ["language", "palette", "typeface", "icons", "icon-inventory", "craft", "motion", "arrival", "choice", "compose", "button", "field", "form", "feedback", "overlay", "menu", "tabs", "directory", "layout"]) {
    assert.ok(sections.includes(id), `the board lost the ${id} section`);
  }
  for (const [before, after] of [["language", "icons"], ["icons", "button"], ["button", "feedback"], ["feedback", "directory"], ["directory", "arrival"]]) {
    const from = sections.indexOf(before!), to = sections.indexOf(after!);
    assert.ok(from >= 0 && to >= 0 && from < to, `the ${before} chapter comes after ${after}`);
  }
  const scripts = [...board.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]!);
  assert.ok(scripts.some((script) => script.includes("data-compose-menu") && script.includes("data-catalog-open")), "the demo script is not on the board");
});

test("DESIGN Motion: every shared entrance keyframe is written once in the workbench stylesheet and craft-landed respects reduced motion", () => {
  const sheet = renderMolisWorkWorkbenchStylesheet();
  for (const name of ["craft-rise", "craft-fade-in", "craft-drop", "craft-rise-from-bar", "craft-landed"]) {
    assert.equal(sheet.split(`@keyframes ${name} {`).length - 1, 1, `${name} is in the Workbench sheet once`);
  }
  assert.match(sheet, /\[data-craft-new\]::after \{[^}]*animation: craft-landed/);
  assert.match(sheet, /prefers-reduced-motion: reduce\) \{ \[data-craft-new\]::after \{ animation: none; \} \}/);
});

test("project examples display their actual initial in Chinese and Japanese", () => {
  for (const [locale, name, initial] of [["zh", "增长实验", "增"], ["ja", "ブランドガイド", "ブ"]] as const) {
    const page = withPageText(locale, [], () => renderPrimitiveCatalog({ page: "language" }));
    const sample = page.split('<span class="mw-craft-mono">').find(part => part.split("</span></span>")[0]!.includes(name));
    assert.ok(sample, name);
    assert.ok(sample.includes(`>${initial}</span><span>${name}</span>`));
  }
});

test("the directory lists all sections but an unrelated chapter never builds their bodies", () => withPageText("en", [], () => {
  const host: string[] = [];
  const keys: string[] = [];
  const read = resolveCatalogSay();
  const render = (selection: Parameters<typeof renderPrimitiveCatalog>[0]) => {
    keys.length = 0; host.length = 0;
    return renderPrimitiveCatalog({
      ...selection,
      say(key, args) { keys.push(key); return read(key, args); },
      hostSections: [{ chapter: "display", id: "test-extra", title: read("workbench.env.title"), render() {
        host.push("display");
        return '<section class="mw-catalog__section" id="test-extra"><h2>Example</h2>Extra specimen</section>';
      } }],
    });
  };
  for (const page of ["overview", "icons"] as const) {
    const html = render({ page });
    assert.ok(html.includes('data-catalog-section="test-extra"'));
    assert.ok(!html.includes("Extra specimen"));
    assert.deepEqual(host, []);
    assert.ok(!keys.includes("workbench.catalog-board.dp.empty-body"), "a display-only specimen was not built");
  }
  for (const selection of [{ page: "display" }, { section: "test-extra" }, { page: "all" }] as const) {
    assert.ok(render(selection).includes("Extra specimen"));
    assert.deepEqual(host, ["display"]);
    assert.ok(keys.includes("workbench.catalog-board.dp.empty-body"));
  }
}));
