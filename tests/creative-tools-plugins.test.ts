import { runInNewContext } from "node:vm";
import { buildSync } from "esbuild";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { pagePack, pageText } from "./fixtures/page-text.js";
import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";

import {
  pluginMarketCards, railEntries,
} from "@molis-ai/molis-work-app-workbench/testing";
import { BUILTIN_PLUGIN_IDS, installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { pagePluginDirectory } from "@molis-ai/molis-work-app-local-host/testing";

test("Forms / Dataset / PPT 由项目按分区启用，不再是常开的个人插件（第 107 批做法 A）", () => {
  installHostUiText();
  assert.equal(BUILTIN_PLUGIN_IDS.includes("functions" as never), false, "判断已迁入系统服务");
  assert.equal([...BUILTIN_PLUGIN_IDS].includes("characters"), false, "角色是宿主设置的一节，不是插件（CHR-1）");
  for (const id of ["form", "dataset", "ppt"]) {
    assert.equal(BUILTIN_PLUGIN_IDS.includes(builtinPluginUuid(id)), true, `${id} 由项目添加`);
  }
  const creative = ["form", "dataset", "ppt"].map(builtinPluginUuid);
  const rail = railEntries([builtinPluginUuid("goals"), ...creative, "files"], pagePluginDirectory()).map((entry) => entry.surface);
  assert.deepEqual(rail.filter((id) => creative.includes(id)), creative);
  const market = pluginMarketCards(pagePluginDirectory());
  for (const id of ["form", "dataset", "ppt"]) assert.ok(market.some(card => card.id === builtinPluginUuid(id)), `${id} 可从市场添加到本分区`);
  assert.equal(market.find((card) => card.id === builtinPluginUuid("form"))?.copy, pageText("zh", "form")("form.directory.summary"));
});

test("PPT 挂载界面用色块单选组而非原生 type=color，且幻灯片标签同步转义动态选择器", () => {
  const script = buildSync({
    stdin: {
      resolveDir: join(process.cwd(), "plugins/native/ppt/src/browser"),
      contents: 'export { mountPptWorkbench } from "./workbench.ts"; export { installSlides } from "./slides.ts"; export { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";',
    },
    bundle: true, platform: "browser", format: "iife", globalName: "pptBrowser", write: false,
  }).outputFiles[0]!.text;

  const word = pageText("zh", "ppt");
  const cssEscape = (v: string) => v.replace(/[^a-zA-Z0-9_-]/g, (c) => `\\${c}`);
  const pptBrowser = runInNewContext(script + "\npptBrowser", {
    t: Object.assign((key: string, args?: Record<string, string>) => word(key, args), { text: word }),
    CSS: { escape: cssEscape },
  }) as {
    mountPptWorkbench: (root: { innerHTML: string; dataset: Record<string, string>; setAttribute: (k: string, v: string) => void; classList: { add: () => void } }) => void;
    installSlides: (page: Record<string, unknown>) => void;
    installTextForTest: (context: { locale: string; packs: unknown[] }) => void;
  };
  pptBrowser.installTextForTest({ locale: "zh", packs: [pagePack("workbench", "zh"), pagePack("ppt", "zh")] });

  // 1. Behavioral DOM check: mounting PPT renders swatch radiogroups and never renders native <input type="color">.
  const stageRoot = { innerHTML: "", dataset: {} as Record<string, string>, setAttribute() {}, classList: { add() {} } };
  pptBrowser.mountPptWorkbench(stageRoot);
  assert.match(stageRoot.innerHTML, /data-ppt-color-primary[^>]*role="radiogroup"/);
  assert.match(stageRoot.innerHTML, /data-ppt-color-background[^>]*role="radiogroup"/);
  assert.match(stageRoot.innerHTML, /data-ppt-color-text[^>]*role="radiogroup"/);
  assert.match(stageRoot.innerHTML, /data-ppt-swatch="#/);
  assert.doesNotMatch(stageRoot.innerHTML, /<input\b[^>]*\btype=["']?color\b/i, "PPT color controls must be custom swatch buttons, never native type=color inputs");

  // 2. Behavioral CSS.escape check in slides.ts syncSlideLabel.
  const slideId = 'slide"1]';
  const indexMark = { textContent: "" };
  const labelMark = { textContent: "" };
  const button = {
    querySelector: (sel: string) => sel === ".ppt-slide-index" ? indexMark : sel === ".ppt-slide-title" ? labelMark : null,
  };
  const queried: string[] = [];
  const page: Record<string, unknown> = {
    el: {
      slideList: {
        querySelector: (sel: string) => { queried.push(sel); return sel === `[data-slide-id="${cssEscape(slideId)}"] [data-slide-select]` ? button : null; },
      },
      slideTitle: { value: "封面页" },
    },
    s: {
      slideKey: slideId,
      selected: { slides: [{ id: slideId, title: "旧标题", bullets: [], notes: "", order: 1 }] },
    },
  };
  pptBrowser.installSlides(page);
  (page.syncSlideLabel as () => void)();
  assert.equal(queried[0], `[data-slide-id="${cssEscape(slideId)}"] [data-slide-select]`, "syncSlideLabel must escape slideKey with CSS.escape");
  assert.equal(indexMark.textContent, "1");
  assert.equal(labelMark.textContent, "封面页");
});
