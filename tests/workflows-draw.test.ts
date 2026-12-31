import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { buildSync } from "esbuild";
import type { Workflow, WorkflowRun } from "@molis-ai/molis-work-plugin-workflows";
import { pageTextScript } from "./fixtures/page-text.js";

function loadDrawFlow() {
  const bundle = buildSync({
    stdin: {
      contents: `export { drawFlow } from "./plugins/native/workflows/src/browser/draw.ts";`,
      resolveDir: process.cwd(),
      loader: "ts",
    },
    bundle: true,
    format: "iife",
    globalName: "workflowsDrawMod",
    platform: "browser",
    write: false,
  });
  let rendered = "";
  const context = vm.createContext({
    URL,
    CSS: { escape: (value: string) => value.replace(/["\\]/g, "\\$&") },
    Element: class {},
    HTMLElement: class {},
    HTMLInputElement: class {},
    HTMLTextAreaElement: class {},
    document: {
      activeElement: null,
      documentElement: {},
      createElement: () => ({
        set innerHTML(html: string) { rendered = html; },
        content: { querySelectorAll: () => [], childNodes: [] },
      }),
    },
    queueMicrotask,
  });
  vm.runInContext(pageTextScript("zh", "workflows") + bundle.outputFiles[0]!.text, context);
  const { drawFlow } = context.workflowsDrawMod as { drawFlow(page: unknown): void };
  return (href: string, label: string, imported = true, past = false): string => {
    rendered = "";
    const step = {
      step_id: "step-1",
      type: "ability" as const,
      title: "记一行",
      group: "账本",
      action: { capability_id: "ledger.rows.put", provider_id: "ledger" },
      input: {},
    };
    const flow: Workflow = {
      workflow_id: "wf-1",
      title: "测试流程",
      steps: [step],
      revision: 1,
      created_at: "2026-12-22T00:00:00.000Z",
      updated_at: "2026-12-22T00:00:00.000Z",
    };
    const run: WorkflowRun = {
      run_id: "run-1",
      workflow_id: "wf-1",
      title: "测试流程",
      state: "done",
      definition: [step],
      steps: [{
        step_id: "step-1",
        state: "done",
        ended_at: "2026-12-22T00:00:01.000Z",
        presentation: { summary: "已记入", link: { label, href } },
        undo: { reference: { capability_id: "ledger.rows.undo", provider_id: "ledger" }, input: { id: "row-1" } },
      }],
      created_at: "2026-12-22T00:00:00.000Z",
      updated_at: "2026-12-22T00:00:01.000Z",
    };
    drawFlow({
      held: new Map(),
      view: { contains: () => false, querySelector: () => null, childNodes: [], appendChild() {} },
      ui: {
        loaded: true, list: [], listCursor: null, flow, gaps: {}, auto: null, asking: null, timing: false, ai: true,
        past, asked: false, busy: false, undo: null,
        run: { run, steps: [{ id: "step-1", title: "账本 · 记一行", state: "done" }], imported, items: {} },
        runs: [], runsCursor: null, folds: {}, opened: null,
        abilities: [], objects: null, sources: [], rest: [], roles: null, rules: null, menu: null, within: null, query: "",
      },
    });
    return rendered;
  };
}

test("only a local run offers undo, and history does not promise the current start conditions", () => {
  const render = loadDrawFlow();
  const imported = render("/entries/1", "条目", true, true);
  const local = render("/entries/1", "条目", false, true);
  assert.ok(local.includes('data-wf="undo-step"'));
  assert.ok(!imported.includes('data-wf="undo-step"'));
  assert.ok(!local.includes('data-about="start"') && !imported.includes('data-about="start"'));
  assert.ok(render("/entries/1", "条目", false, false).includes('data-about="start"'));
});

test("P2-5 C-05: drawFlow renders presentation.link as <a href> only for internal paths and falls back to plain text for unsafe URLs", () => {
  const renderLink = loadDrawFlow();

  const internalHtml = renderLink("/projects/p1/pages/doc-1", "打开文档");
  assert.match(internalHtml, /<a class="wf-link" href="\/projects\/p1\/pages\/doc-1">打开文档<\/a>/u);

  for (const unsafe of [
    "https://evil.example",
    "javascript:alert(1)",
    "//evil.example/path",
    "/\\evil.example",
    "/projects/p1/has space",
    "/projects/p1/has\nnewline",
    "data:text/html,<script>alert(1)</script>",
  ]) {
    const html = renderLink(unsafe, "<b>点这里</b>");
    assert.doesNotMatch(html, /<a\b/iu, `unsafe href ${unsafe} must never render an <a> tag`);
    assert.doesNotMatch(html, /wf-link/u, `unsafe href ${unsafe} must not render wf-link anchor`);
    assert.equal(html.includes(unsafe), false, `unsafe href ${unsafe} must never appear in rendered markup`);
    assert.match(html, /<span class="wf-low">&lt;b&gt;点这里&lt;\/b&gt;<\/span>/u, `unsafe href ${unsafe} renders escaped plain span`);
  }
});
