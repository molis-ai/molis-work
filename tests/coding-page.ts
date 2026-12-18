import assert from "node:assert/strict";
import { createContext, runInContext, runInNewContext } from "node:vm";
import { workbench } from "@molis-ai/molis-work-plugin-coding/registration";
import { CODING_PLUGIN_ID } from "@molis-ai/molis-work-plugin-coding";
import { pageClientScript } from "./fixtures/page-client-script.js";
import { pageTextScript } from "./fixtures/page-text.js";

/** Evaluate the compiled entry in its own browser context. Markdown imports allocate an element on load. */
export async function loadCodingClient() {
  assert.ok(workbench.clientFactory instanceof URL);
  const factory = runInNewContext(pageClientScript("coding"), { document: { createElement: () => ({}) } });
  assert.equal(typeof factory, "function");
  return factory;
}

/** Capture the first write of the browser module before any read of live sessions. Real interactions run in the frame tests. */
export function codingFirstPaint(projectId: string, data: unknown, locale = "zh"): string {
  const painted = Symbol("painted");
  let html = "";
  class Root {
    dataset: Record<string, string> = {};
    classList = { add() {} };
    set innerHTML(value: string) { html = value; throw painted; }
  }
  const root = new Root();
  const context = createContext({ HTMLElement: Root, document: { createElement: () => ({}), documentElement: { lang: locale } }, window: {} });
  runInContext(pageTextScript(locale, "coding"), context);
  const factory = runInContext(pageClientScript("coding"), context);
  try {
    factory({ root, pluginId: CODING_PLUGIN_ID, mount: { target_slot_id: "workbench.main" }, projectId: () => projectId,
      route: (path: string) => "/projects/" + projectId + path,
      view: { initial: JSON.parse(JSON.stringify({ data })) },
      mountPluginClient: (element: Root) => { assert.equal(element, root); return {}; },
    });
  } catch (error) { if (error !== painted) throw error; }
  assert.equal(root.dataset.codingWorkbench, "");
  assert.equal(root.dataset.codingPrefix, "/projects/" + projectId);
  assert.ok(html);
  return html;
}

/** Read the project again after a restart, then mount the recovered stage with its actual data. */
export async function recoveredCodingPage(projectId: string, request: (url: string) => Promise<Response>) {
  const base = `/projects/${projectId}`;
  const shell = await request(base);
  assert.equal(shell.status, 200);
  const html = await shell.text();
  assert.ok(html.includes(`data-work-surface="${CODING_PLUGIN_ID}"`), "the project offers Coding again");
  const response = await request(`${base}/api/stage/${CODING_PLUGIN_ID}`);
  assert.equal(response.status, 200);
  const { page } = await response.json();
  assert.ok(codingFirstPaint(projectId, page.data).includes(`data-coding-rules-settings="${base}/settings/workspaces"`));
  return html;
}
