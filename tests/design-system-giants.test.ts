import assert from "node:assert/strict";
import { withPageText } from "./fixtures/page-text.js";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { CRAFT_FINISH_STYLES } from "@molis-ai/molis-work-design-system";
import { PRIMITIVE_CATALOG_IDS, renderPrimitiveCatalog } from "@molis-ai/molis-work-design-board";

// W5-10 R4a / BLIND-27: the component board lives in its own dev-only package (`tooling/design-board`), and the Soft
// Workbench finish layer lives in `craft-finish.ts` with exact cascade order preserved.

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const exists = (path: string) => existsSync(new URL(`../${path}`, import.meta.url));

test("RAC-370 the component board lists every primitive's section once and carries the bundled demo script", () => {
  const board = withPageText("zh", [], renderPrimitiveCatalog);
  const sections = [...board.matchAll(/<section class="mw-catalog__section" id="([^"]+)"/g)].map((match) => match[1]!);
  assert.equal(new Set(sections).size, sections.length, "a section id appears twice");
  for (const id of PRIMITIVE_CATALOG_IDS) assert.match(board, new RegExp(`data-primitive="${id}"`), `the board lost the ${id} specimen`);
  for (const id of ["language", "palette", "typeface", "icons", "icon-inventory", "craft", "motion", "arrival", "choice", "compose", "button", "field", "form", "feedback", "overlay", "menu", "tabs", "directory", "layout"]) {
    assert.ok(sections.includes(id), `the board lost the ${id} section`);
  }
  // #2056 grouped the board into chapters read in order: the design language, what it is made of, then what is built from it.
  // One section from each chapter stands for that chapter here; the earlier choice < compose < button order predates the chapters.
  for (const [before, after] of [["language", "icons"], ["icons", "button"], ["button", "feedback"], ["feedback", "directory"], ["directory", "arrival"]]) {
    const from = sections.indexOf(before!), to = sections.indexOf(after!);
    assert.ok(from >= 0 && to >= 0 && from < to, `the ${before} chapter comes after ${after}`);
  }
  const scripts = [...board.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]!);
  assert.ok(scripts.some((script) => script.includes("data-compose-menu") && script.includes("data-catalog-open")), "the demo script is not on the board");
  assert.match(read("tooling/design-board/package.json"), /src\/browser\/catalog\.ts[^&]*--outfile=dist\/catalog-client\.js/, "the demo script is built from TypeScript");
  assert.equal(exists("packages/design-system/src/board"), false, "BLIND-27: design-system production package contains no board source");
  assert.equal(exists("packages/design-system/tsconfig.board.json"), false, "BLIND-27: tsconfig.board.json removed from design-system");
});

test("RAC-371 BLIND-27 the finish layer's rules are merged into craft-finish.ts in exact cascade order", () => {
  for (const retired of ["craft-finish-selectors.ts", "craft-finish-bar.ts", "craft-finish-assistant.ts", "craft-finish-pages.ts"]) {
    assert.equal(exists(`packages/design-system/src/styles/${retired}`), false, `${retired} stays merged into craft-finish.ts`);
  }
  const barZones = read("packages/design-system/src/styles/bar-zones.ts");
  const whole = read("packages/design-system/src/styles/craft-finish.ts");
  for (const [label, source] of [
    ["bar-zones.ts", barZones],
    ["CRAFT_BAR_STYLES", whole.slice(whole.indexOf("const CRAFT_BAR_STYLES = `"), whole.indexOf("const CRAFT_ASSISTANT_STYLES = `"))],
    ["CRAFT_ASSISTANT_STYLES", whole.slice(whole.indexOf("const CRAFT_ASSISTANT_STYLES = `"), whole.indexOf("const CRAFT_PAGES_STYLES = `"))],
    ["CRAFT_PAGES_STYLES", whole.slice(whole.indexOf("const CRAFT_PAGES_STYLES = `"), whole.indexOf("const CRAFT_BASE_STYLES ="))],
  ] as const) {
    const start = source.indexOf("= `");
    assert.notEqual(start, -1, `${label} has no style template`);
    const css = source.slice(start + 3, source.lastIndexOf("`"));
    const open = css.split("{").length - 1, close = css.split("}").length - 1;
    assert.equal(open, close, `${label} ends inside a rule`);
  }
  assert.match(whole, /CRAFT_BAR_STYLES \+ BAR_ZONE_STYLES \+ CRAFT_ASSISTANT_STYLES \+ CRAFT_PAGES_STYLES/, "the parts are not joined in cascade order");
  const zones = CRAFT_FINISH_STYLES.indexOf(".nav-warn-dot{display:inline-block");
  const bar = CRAFT_FINISH_STYLES.indexOf("Bottom bar: the Dock");
  assert.ok(bar >= 0 && zones > bar && zones < CRAFT_FINISH_STYLES.indexOf("概况: the state"), "the bar zones are not between the bar and Assistant rules");
  assert.ok(CRAFT_FINISH_STYLES.indexOf("Bottom bar: the Dock") < CRAFT_FINISH_STYLES.indexOf("Directory: rows on the desk"), "the sections changed order");
});
