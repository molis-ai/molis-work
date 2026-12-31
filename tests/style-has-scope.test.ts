import assert from "node:assert/strict";
import test from "node:test";
import { AGENT_STUDIO_STYLES } from "@molis-ai/molis-work-plugin-studio";
import {
  renderMolisWorkArrivalStylesheet,
  renderMolisWorkPluginBaseStylesheet,
  renderMolisWorkSettingsStylesheet,
  renderMolisWorkWorkbenchStylesheet,
} from "./workbench-renderer-fixture.js";
import { audit, countHas, problems, selectors, sourceSelectors } from "./fixtures/has-selectors.js";

// The sheets the host serves under /assets/ (the workbench, the way in and Settings) and the Plugin Studio's, rendered as the
// browser gets them. The rules written anywhere else in the source are read by `tests/style-source-rules.test.ts`.
test("VUX-36 no style rule makes the page root, the work area or the switcher re-check a :has() over its whole subtree", () => {
  const sheets = { workbench: renderMolisWorkWorkbenchStylesheet(), pluginBase: renderMolisWorkPluginBaseStylesheet(), arrival: renderMolisWorkArrivalStylesheet(), settings: renderMolisWorkSettingsStylesheet(), studio: AGENT_STUDIO_STYLES };
  const found: string[] = [];
  let checked = 0;
  for (const [sheet, css] of Object.entries(sheets)) {
    for (const list of selectors(css)) { checked += countHas(list); found.push(...audit(sheet, list)); }
  }
  assert.ok(checked > 50, "the stylesheets were read");
  assert.deepEqual(found, []);
});

test("VUX-36 the checks recognise each page-wide shape, and only those", () => {
  const bad = [
    "body:has(> .direct, .deep)", "body:has(.deep, > .direct)", "html:has(> :is(.a, .b), .deep)",
    "html:has(.x) .y", "body:has(.x)", ":root:has(.x)", ".immersive-workspace:has(.x) .y", "[data-workspace]:has(.x) > .y", ".tab-workspace:has(.x) .y",
    "[data-plugin-panel]:has(.x) .y", "[data-bar-panel=plugins]:has(.x) .y", "[data-dock]:has(.x) .y", ".workbench-bar:has(.x) > .y",
    ".a:has(input:checked) strong", ".b:has(.c) > :not(.d)", ".b:has(.c) > *", ".e:has(.f) :is(.g, span)",
    "details:not([open]):has(> .mw-menu)::details-content", ".a:has(.b) input::placeholder", ".a:has(.b) .c::first-line", "li:not(:has(.x))::first-letter",
  ];
  for (const selector of bad) assert.notDeepEqual(problems(selector), [], selector);
  const fine = [
    "body:has(> .direct, > .other)", "html:has(> :is(.a, .b), > .other)", ".row:has(> .direct, .deep)",
    ".immersive-workspace:has(.is-editing-record)",
    "html:has(> body.x)", ":root:has(> body.x) .y", ".a:has(.b) > .c", ".a:has(.b) :is(.c, .d)", ".a:has(.b):not(.e) .c::before", ".a:has(.b) [data-x]:not(.d)",
    ".row:has(input:checked)", ".a:has(.b)::before", ".a:has(.b) .c::after", "details:not([open])::details-content", "details:has(> .x) > .s::marker", ".a:not(:has(.b)) .c", ".plugin-picker-popover:has(.x) .y", ".immersive-home .home-layout:has(> .z) .home-tl",
  ];
  for (const selector of fine) assert.deepEqual(problems(selector), [], selector);
  const source = "export const S = `\n  ${A} .x:has(.y) ${B} .z { color: red }\n  .p { margin: 0 }\n  @media (max-width: 1px) { .q:has(> .r), .s { top: 0 } }\n`;";
  assert.deepEqual(sourceSelectors(source), [".interpolated .x:has(.y) .interpolated .z", ".q:has(> .r), .s"]);
});
