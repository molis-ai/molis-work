import { SCHEDULE_NATIVE_PLUGIN_ROUTES } from "./schedule-direct-actions.js";
import { inboxManifest } from "@molis-ai/molis-work-plugin-inbox";
import assert from "node:assert/strict";
import test from "node:test";

import { FUNCTIONS_CLIENT_FACTORY_SCRIPT } from "../apps/workbench/dist/judgment-rules/client.js";
import {
  SCHEDULE_CLIENT_FACTORY_SCRIPT,
} from "@molis-ai/molis-work-plugin-schedule";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { workbench as feedWorkbench } from "@molis-ai/molis-work-plugin-feed/registration";
import { workbench as inboxWorkbench } from "@molis-ai/molis-work-plugin-inbox/registration";
import { renderMolisWorkWorkbenchClientScript } from "./workbench-renderer-fixture.js";

const csrClients = {
  functions: FUNCTIONS_CLIENT_FACTORY_SCRIPT,
} as const;

function sliceFn(script: string, startToken: string, endToken: string): string {
  const start = script.indexOf(startToken);
  const end = script.indexOf(endToken, start + startToken.length);
  assert.ok(start >= 0 && end > start, `找不到 ${startToken}`);
  return script.slice(start, end);
}

test("个人插件列表在创建、删除、返回后重新 GET，并保住滚动位置", () => {
  for (const [name, script] of Object.entries(csrClients)) {
    assert.match(script, /keepListScroll/, `${name} 要保住列表滚动`);
    assert.match(script, /list\.scrollTop = top/, `${name} 画完要写回 scrollTop`);
    assert.match(script, /await loadList\(\)/, `${name} 变更后要重新拉列表`);
    // Functions reloads with { preserveForm: true } so a draft still open elsewhere keeps its form.
    assert.match(script, /\/delete[\s\S]{0,500}loadList\((\{ preserveForm: true \})?\)/, `${name} 删除后要重新拉列表`);
  }
  assert.match(FUNCTIONS_CLIENT_FACTORY_SCRIPT, /data-functions-back[\s\S]{0,400}await loadList\(\)/);
});

test("Functions 静默刷新当前草稿时不重挂编辑器，保存失败保留表单", () => {
  const loadList = sliceFn(FUNCTIONS_CLIENT_FACTORY_SCRIPT, "const loadList = async (opts = {}) => {", "const draftBody");
  const saveDraft = sliceFn(FUNCTIONS_CLIENT_FACTORY_SCRIPT, "const saveDraft = async () => {", "const queueSave");
  assert.match(loadList, /if \(opts\.preserveForm\)/);
  assert.match(loadList, /if \(!opts\.preserveForm\) \{ sel = next; titleEl\.textContent = ruleTitle\(next\)/);
  assert.equal([...loadList.matchAll(/fillEditor\(/g)].length, 1);
  assert.match(saveDraft, /preserveForm: true/);
  // The save that comes back for a draft the person has since left must not write into the open one (the selection is `sel`).
  assert.match(saveDraft, /sel\?\.id !== savingId/);
  assert.doesNotMatch(saveDraft, /remount:\s*true/);
  assert.doesNotMatch(saveDraft, /fillEditor/);
});

test("Feed / Inbox 成功路径由当前 owner 刷新，宿主只投递失效通知", async () => {
  const script = renderMolisWorkWorkbenchClientScript();
  // T403 moved the two shell refresh helpers and mutation callers into the registered owners.
  assert.doesNotMatch(script, /refreshFeedStage|refreshInboxStage/);
  assert.doesNotThrow(() => new Function(script));
  let click!: (event: { target: unknown }) => Promise<void>;
  let opened = "", reloads = 0;
  const { bindEvents } = browserModule("shell/events", {
    window: {}, document: { addEventListener(type: string, handler: typeof click) { if (type === "click") click = handler; } },
    location: { reload() { reloads++; } },
  });
  bindEvents({ projectMenus: [], navigation: { openSurfaceEntry(id: string) { opened = id; } } });
  const target = { nodeType: 1, closest: (selector: string) => selector === "[data-work-surface-open]" ? { dataset: { workSurfaceOpen: "feed" } } : null };
  await click({ target });
  assert.equal(opened, "feed");
  assert.equal(reloads, 0);
  // A failed stage refresh keeps the page and says so; it never falls back to a full reload.
  for (const factory of [feedWorkbench.clientFactory!, inboxWorkbench.clientFactory!]) {
    assert.doesNotMatch(factory, /location\.reload\(/);
    assert.match(factory, /readDocument/);
    // The toast is the shared request helper's error (with its 诊断编号 when the call left a row, W3-10), marked as a failure
    // (it carries the failure glyph, DESIGN.md → Toasts); the request names what could not be refreshed.
    assert.match(factory, /showToast/);
  }
});

test("Inbox fragment and Schedule isolated view refresh retain their presentation boundaries", () => {
  // The owner now reads its declared HTML through the Host view port; action routes still answer JSON.
  assert.ok(!(inboxManifest.routes ?? []).some((route) => route.route_id === "inbox.workbench"));
  assert.ok((inboxManifest.routes ?? []).every((route) => route.path.startsWith("/")));
  assert.equal(inboxWorkbench.clientMounts, "surfaces");
  assert.ok(!SCHEDULE_NATIVE_PLUGIN_ROUTES.some((route) => route.route_id === "schedule.workbench"));
  assert.ok(SCHEDULE_NATIVE_PLUGIN_ROUTES.some((route) => route.route_id === "schedule.task.delete"));
  assert.ok(SCHEDULE_CLIENT_FACTORY_SCRIPT.includes("readDocument"), "Schedule refreshes through the Host view port");
});
