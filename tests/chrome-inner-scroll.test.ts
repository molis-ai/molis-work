import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test, { after } from "node:test";
import { FORM_STYLES } from "@molis-ai/molis-work-plugin-form";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { renderFunctionsWorkbench } from "../apps/workbench/dist/judgment-rules/ui.js";
import {
  renderMolisWorkPluginBaseStylesheet,
  renderMolisWorkSettingsStylesheet,
  renderMolisWorkWorkbenchStylesheet,
} from "../apps/workbench/dist/page-assets.js";
import { chinesePagePacks, pageTextForPacks, withPagePacks } from "./fixtures/page-text-packs.js";

const directory = await mkdtemp(join(tmpdir(), "chrome-inner-scroll-"));
const harness = await ChromeHarness.start(directory);
after(async () => {
  await harness?.close();
  await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
});
const skip = harness ? false : "this machine has no Chrome";

const packs = chinesePagePacks();
const primitives = {
  escape: (value: unknown) => String(value ?? ""),
  text: pageTextForPacks("zh", packs),
};

let pageIndex = 0;

async function openHtml(name: string, css: string, bodyClass: string, bodyHtml: string, extraCss = "") {
  const file = join(directory, `scroll-${pageIndex++}-${name}.html`);
  const cleanCss = css.replace(/@font-face\s*\{[^}]*\}/g, "");
  await writeFile(
    file,
    `<!doctype html><html lang="zh" data-theme="light" data-resolved-theme="light" data-ui-skin="garden-pottery@1"><head><meta charset="utf-8"><style>${cleanCss}
${extraCss}
</style></head><body class="${bodyClass}" data-ui-skin="garden-pottery@1">${bodyHtml}</body></html>`,
  );
  const page = await harness!.page();
  await page.viewport(1024, 600);
  await page.command("Page.navigate", { url: pathToFileURL(file).href });
  await page.wait("document.readyState === 'complete'");
  return page;
}

interface ScrollProbe {
  readonly docScrollHeight: number;
  readonly innerHeight: number;
  readonly workspaceHeight: number;
  readonly outerOverflowY: string;
  readonly outerHeight: number;
  readonly scrollerOverflowY: string;
  readonly scrollerOverscrollY: string;
  readonly scrollerClientHeight: number;
  readonly scrollerScrollHeight: number;
  readonly scrolledTo: number;
  readonly topPinBefore: number;
  readonly topPinAfter: number;
  readonly bottomPinBefore: number;
  readonly bottomPinAfter: number;
  readonly bottomPinBottom: number;
}

test("Capabilities keeps the editor pinned and scrolls its columns", { skip }, async () => {
  const settingsCss = renderMolisWorkSettingsStylesheet();
  const rendered = withPagePacks("zh", packs, () => renderFunctionsWorkbench({ primitives }))
    .replace('data-expanded="false"', 'data-expanded="true"')
    .replace('data-functions-stage-workspace hidden>', 'data-functions-stage-workspace>')
    .replace(
      '<div class="capabilities-dest-list">',
      '<div style="height:2400px" data-tall-spacer>Tall rules content</div><div class="capabilities-dest-list">',
    );

  const shells = [
    {
      name: "settings-page",
      bodyClass: "settings-page project-preferences-page global-preferences-page",
      html: `<header class="project-preferences-chrome"><span>Settings</span></header><main class="settings-shell"><div class="settings-content">${rendered}</div></main>`,
      extraCss: "",
    },
    {
      name: "immersive-settings-stage",
      bodyClass: "immersive-workbench",
      html: `<div class="settings-stage"><div class="settings-content">${rendered}</div></div>`,
      extraCss: "html, body { margin: 0; height: 100dvh; overflow: hidden; } .settings-stage { display: flex; flex-direction: column; height: 100dvh; min-height: 0; overflow: hidden; } .settings-stage > .settings-content { flex: 1; min-height: 0; }",
    },
  ];

  for (const shell of shells) {
    const page = await openHtml(shell.name, settingsCss, shell.bodyClass, shell.html, shell.extraCss);
    const probe = await page.evaluate<ScrollProbe>(`(() => {
      const workspace = document.querySelector("[data-functions-stage-workspace]");
      const editor = document.querySelector(".capabilities-editor");
      const steps = document.querySelector(".capabilities-steps");
      const columns = document.querySelector(".capabilities-columns");
      const footer = document.querySelector(".capabilities-editor-footer");
      const topPinBefore = steps.getBoundingClientRect().top;
      const bottomPinBefore = footer.getBoundingClientRect().top;
      columns.scrollTop = 400;
      const footerAfter = footer.getBoundingClientRect();
      return {
        docScrollHeight: document.scrollingElement.scrollHeight,
        innerHeight: window.innerHeight,
        workspaceHeight: workspace.getBoundingClientRect().height,
        outerOverflowY: getComputedStyle(editor).overflowY,
        outerHeight: editor.getBoundingClientRect().height,
        scrollerOverflowY: getComputedStyle(columns).overflowY,
        scrollerOverscrollY: getComputedStyle(columns).overscrollBehaviorY,
        scrollerClientHeight: columns.clientHeight,
        scrollerScrollHeight: columns.scrollHeight,
        scrolledTo: columns.scrollTop,
        topPinBefore,
        topPinAfter: steps.getBoundingClientRect().top,
        bottomPinBefore,
        bottomPinAfter: footerAfter.top,
        bottomPinBottom: footerAfter.bottom,
      };
    })()`);
    assert.ok(probe.docScrollHeight <= probe.innerHeight + 1, `${shell.name}: outer document must not scroll (${probe.docScrollHeight} > ${probe.innerHeight})`);
    assert.equal(probe.outerOverflowY, "hidden", `${shell.name}: .capabilities-editor clips outer overflow`);
    assert.ok(probe.outerHeight <= probe.workspaceHeight + 1, `${shell.name}: .capabilities-editor stays within workspace`);
    assert.equal(probe.scrollerOverflowY, "auto", `${shell.name}: .capabilities-columns scrolls internally`);
    assert.equal(probe.scrollerOverscrollY, "contain", `${shell.name}: .capabilities-columns contains overscroll`);
    assert.ok(probe.scrollerScrollHeight > probe.scrollerClientHeight + 500, `${shell.name}: tall content overflows inside .capabilities-columns`);
    assert.ok(probe.scrolledTo >= 350, `${shell.name}: .capabilities-columns scrollTop advances (${probe.scrolledTo})`);
    assert.ok(Math.abs(probe.topPinAfter - probe.topPinBefore) <= 1, `${shell.name}: steps header stays pinned while scrolling`);
    assert.ok(Math.abs(probe.bottomPinAfter - probe.bottomPinBefore) <= 1, `${shell.name}: editor footer stays pinned while scrolling`);
    assert.ok(probe.bottomPinBottom <= probe.innerHeight + 1, `${shell.name}: editor footer remains inside viewport`);
  }
});

test("Form editors scroll inside their pinned workspace", { skip }, async () => {
  const formBody = `<section class="plugin-stage-shell" data-expanded="true">
    <div class="plugin-stage-workspace" data-form-stage-workspace>
      <div class="plugin-stage-detail-bar"><button type="button" class="plugin-stage-back">Back</button></div>
      <div class="form-workspace" data-form-pane="editor">
        <div class="form-identity"><h1 class="form-title">Tall form</h1></div>
        <div style="height:2400px" data-tall-spacer>Tall questions list</div>
      </div>
    </div>
  </section>`;

  const shells = [
    {
      name: "form-plugin-frame",
      css: renderMolisWorkPluginBaseStylesheet() + FORM_STYLES,
      html: formBody,
      extraCss: "html, body { margin: 0; height: 100dvh; overflow: hidden; }",
    },
    {
      name: "form-workbench-pane",
      css: renderMolisWorkWorkbenchStylesheet() + FORM_STYLES,
      html: `<div class="tab-pane-body">${formBody}</div>`,
      extraCss: "html, body { margin: 0; height: 100dvh; overflow: hidden; } .tab-pane-body { position: relative; height: 100dvh; overflow: hidden; }",
    },
  ];

  for (const shell of shells) {
    const page = await openHtml(shell.name, shell.css, "immersive-workbench", shell.html, shell.extraCss);
    const probe = await page.evaluate<ScrollProbe>(`(() => {
      const stage = document.querySelector("[data-form-stage-workspace]");
      const bar = document.querySelector(".plugin-stage-detail-bar");
      const workspace = document.querySelector(".form-workspace");
      const topPinBefore = bar.getBoundingClientRect().top;
      workspace.scrollTop = 400;
      const stageRect = stage.getBoundingClientRect();
      const workspaceRect = workspace.getBoundingClientRect();
      return {
        docScrollHeight: document.scrollingElement.scrollHeight,
        innerHeight: window.innerHeight,
        workspaceHeight: stageRect.height,
        outerOverflowY: getComputedStyle(stage).overflowY,
        outerHeight: workspaceRect.height,
        scrollerOverflowY: getComputedStyle(workspace).overflowY,
        scrollerOverscrollY: getComputedStyle(workspace).overscrollBehaviorY,
        scrollerClientHeight: workspace.clientHeight,
        scrollerScrollHeight: workspace.scrollHeight,
        scrolledTo: workspace.scrollTop,
        topPinBefore,
        topPinAfter: bar.getBoundingClientRect().top,
        bottomPinBefore: workspaceRect.bottom,
        bottomPinAfter: stageRect.bottom,
        bottomPinBottom: workspaceRect.bottom,
      };
    })()`);
    assert.ok(probe.docScrollHeight <= probe.innerHeight + 1, `${shell.name}: outer document must not scroll (${probe.docScrollHeight} > ${probe.innerHeight})`);
    assert.equal(probe.outerOverflowY, "hidden", `${shell.name}: [data-form-stage-workspace] clips outer overflow`);
    assert.ok(probe.bottomPinBottom <= probe.bottomPinAfter + 1, `${shell.name}: .form-workspace stays bounded by stage workspace`);
    assert.equal(probe.scrollerOverflowY, "auto", `${shell.name}: .form-workspace scrolls internally`);
    assert.equal(probe.scrollerOverscrollY, "contain", `${shell.name}: .form-workspace contains overscroll`);
    assert.ok(probe.scrollerScrollHeight > probe.scrollerClientHeight + 500, `${shell.name}: tall content overflows inside .form-workspace`);
    assert.ok(probe.scrolledTo >= 350, `${shell.name}: .form-workspace scrollTop advances (${probe.scrolledTo})`);
    assert.ok(Math.abs(probe.topPinAfter - probe.topPinBefore) <= 1, `${shell.name}: detail bar stays pinned while scrolling`);
  }
});
