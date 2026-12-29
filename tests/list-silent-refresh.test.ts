import { inboxManifest } from "@molis-ai/molis-work-plugin-inbox";
import assert from "node:assert/strict";
import test from "node:test";

import { scheduleActions, scheduleManifest } from "@molis-ai/molis-work-plugin-schedule";
import { stageDataAction } from "@molis-ai/molis-work-app-workbench";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { workbench as inboxWorkbench } from "@molis-ai/molis-work-plugin-inbox/registration";
import { renderMolisWorkWorkbenchClientScript } from "./workbench-renderer-fixture.js";

test("Feed / Inbox 成功路径由当前 owner 刷新，宿主只投递失效通知", async () => {
  const script = renderMolisWorkWorkbenchClientScript();
  // T403 moved the two shell refresh helpers and mutation callers into the registered owners.
  assert.doesNotMatch(script, /refreshFeedStage|refreshInboxStage/);
  assert.doesNotThrow(() => new Function(script));
  let click!: (event: { target: unknown }) => Promise<void>;
  let opened = "", reloads = 0;
  const { bindEvents } = browserModule("shell/navigation-surfaces", {
    window: {}, document: { addEventListener(type: string, handler: typeof click) { if (type === "click") click = handler; } },
    location: { reload() { reloads++; } },
  });
  bindEvents({ navigation: { openSurfaceEntry(id: string) { opened = id; } } });
  const target = { nodeType: 1, closest: (selector: string) => selector === "[data-work-surface-open]" ? { dataset: { workSurfaceOpen: "feed" } } : null };
  await click({ target });
  assert.equal(opened, "feed");
  assert.equal(reloads, 0);
});

test("Inbox and Schedule isolated view refresh retain their presentation boundaries", () => {
  assert.ok(!(inboxManifest.routes ?? []).some((route) => route.route_id === "inbox.workbench"));
  assert.ok((inboxManifest.routes ?? []).every((route) => route.path.startsWith("/")));
  assert.ok(inboxWorkbench.contributions.some(({ descriptor }) => descriptor.surfaces?.some(item => item.target_slot_id === "workbench.main")));
  assert.equal(scheduleManifest.routes, undefined, "Schedule's page calls its actions; it has no HTTP of its own");
  assert.equal(stageDataAction(scheduleManifest)?.capability_id, scheduleActions.list.capability_id);
});
