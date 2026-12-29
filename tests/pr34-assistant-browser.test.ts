import assert from "node:assert/strict";
import { setImmediate as flush } from "node:timers/promises";
import test from "node:test";
import { MiniElement } from "./fixtures/mini-element.js";
import { browserModule } from "./fixtures/workbench-browser-module.js";

test("P1-40 S3-2-P1-03: automation follows the selected project even during first load, hides in personal space and never repeats on the empty canvas", async () => {
  const document = Object.assign(new MiniElement("body"), { createElement: (tag: string) => new MiniElement(tag) });
  const opened: string[] = [], loaded = Promise.withResolvers<void>();
  const realm = {
    document, window: {}, molisWorkLoadCapabilities: () => loaded.promise,
    molisWorkOpenAutomation: undefined as ((id: string) => void) | undefined,
  };
  browserModule("capabilities/open", realm);
  const { createPermissions }: typeof import("../apps/workbench/src/browser/assistant/permissions.js") = browserModule("assistant/permissions", realm);
  const { createHead }: typeof import("../apps/workbench/src/browser/assistant/head.js") = browserModule("assistant/head", realm);
  const island = new MiniElement("div");
  const suggestion = new MiniElement("button");
  suggestion.setAttribute("data-assistant-automation", "");
  suggestion.setAttribute("data-automation-open", "");
  document.append(island);
  island.append(suggestion);

  let partition = "personal";
  const permissions = createPermissions({
    readText: (key) => key,
    reload: async () => {},
    getWork: () => null,
    session: { view: null } as never,
    choices: { selectedPartition: () => partition } as never,
    island: island as unknown as HTMLElement,
  });

  permissions.paintPermissionSummary(null);
  assert.equal(suggestion.hidden, true);
  assert.equal(suggestion.dataset.automationOpen, "");

  partition = "proj-alpha";
  permissions.paintPermissionSummary(null);
  assert.equal(suggestion.hidden, false);
  assert.equal(suggestion.dataset.automationOpen, "proj-alpha");

  suggestion.click();
  assert.equal(suggestion.getAttribute("aria-busy"), "true");

  partition = "";
  permissions.paintPermissionSummary(null);
  assert.equal(suggestion.hidden, true);
  assert.equal(suggestion.dataset.automationOpen, "");

  permissions.paintPermissionSummary({ scope: { project_id: "personal" }, executor: { kind: "assistant" }, archived: false } as never);
  assert.equal(suggestion.hidden, true);
  assert.equal(suggestion.dataset.automationOpen, "");

  permissions.paintPermissionSummary({ scope: { project_id: "proj-beta" }, executor: { kind: "assistant" }, archived: false } as never);
  assert.equal(suggestion.hidden, false);
  assert.equal(suggestion.dataset.automationOpen, "proj-beta");

  realm.molisWorkOpenAutomation = (project: string) => opened.push(project);
  loaded.resolve();
  await flush();
  assert.deepEqual(opened, [], "loading must not open the previous project here");
  suggestion.click();
  assert.deepEqual(opened, ["proj-beta"]);
  for (const id of ["personal", "proj-alpha"]) {
    const headIsland = new MiniElement("div");
    const emptyList = new MiniElement("div");
    emptyList.setAttribute("data-assistant-empty-list", "");
    headIsland.append(emptyList);
    const thread = new MiniElement("div");
    const head = createHead({
      WAITING: new Set(),
      ringState: (s) => s,
      display: {} as never,
      conversation: {} as never,
      startersFor: () => [],
      useStarter: () => false,
      workLabel: (work) => work.pending_control ?? work.state,
      readText: (key) => key,
      askAssistant: () => {},
      setPanel: () => {},
      MAX_EVENTS: 10,
      showWork: async () => {},
      island: headIsland as unknown as HTMLElement,
      targeting: {} as never,
      switchTo: async () => {},
      input: new MiniElement("textarea") as never,
      thread: thread as unknown as HTMLElement,
      host: {} as never,
      render: () => {},
      session: { curId: null, curEvent: null, project: { id: id, title: id }, works: [] } as never,
      WORK_KIND: "assistant-work",
      reload: async () => {},
    });
    head.paintEmpty();
    assert.equal(emptyList.querySelectorAll("[data-automation-open]").length, 0, `${id} empty canvas must not duplicate automation trigger`);
  }
});
