import { copyTabBeside, moveTabToSide, openSideTool } from "./fixtures/workbench-bar.js";
import { openPluginTestDatabase } from "./fixtures/plugin-test-database.js";
import { connectorControl } from "./fixtures/connector-control.js";
import { ISOLATED_OWNERS } from "./fixtures/isolated-host.js";
import { pluginActions } from "./fixtures/plugin-actions.js";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { type SqliteDatabase } from "@molis-ai/molis-work-test-kit/sqlite";
import { packPluginProject, runPluginCli } from "@molis-ai/molis-work-plugin-cli";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { projectInstallation, sandboxTimeout } from "./fixtures/installed-package-host.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { writeSavedResultsPlugin } from "./fixtures/saved-results.js";
import { createPackageProject, openTestHome, testProjectReference } from "./fixtures/test-home.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { recordingTextModel } from "./fixtures/recording-text-model.js";
import { cardStands } from "./fixtures/review-card.js";
import { finishSteps } from "./fixtures/board-report.js";
import { reviewEvidenceUrl, shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { ensureSystemAgentService, PluginHostExecutor, standalonePartitionPluginScope } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale, runWithPluginText } from "@molis-ai/molis-work-host-base";
import { registerPluginText } from "@molis-ai/molis-work-ui-host";
import { createTextReader, escapeHtml, formatMessage, installTextForTest, listArg, pluginTextOwner, t as hostT, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { build } from "esbuild";
import { MemoryPluginRuntimeRepository, PluginRuntime, SqlitePluginPrivateStorage, loadDevelopmentPlugin, pluginLocaleReader } from "@molis-ai/molis-work-plugin-runtime";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { ArtifactsModule, ProcessItemsModule, ownerLineId } from "@molis-ai/molis-work-module-artifacts";
import { openAssetBlobStore } from "@molis-ai/molis-work-storage";
import { pluginHomeFor } from "../apps/local-host/dist/home-side.js";
import { createActionMcpPorts, handleMcpMessage, actionMcpToolName } from "@molis-ai/molis-work-app-mcp";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { seedDemoBoard, DEMO_PROJECT_ID } from "@molis-ai/molis-work-app-local-host/testing";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host/testing";

function sampleWords(directory: string, locale: string) {
  const pack = JSON.parse(readFileSync(join(directory, "locales", locale + ".json"), "utf8"));
  const read = createTextReader({ locale, packs: [pack] });
  return (key: string, args: Parameters<typeof textArgs>[0] = {}) => read({ owner: pack.owner, key, args: textArgs(args) });
}

test("91B-0a the sample ignores late replies after returning to the same note", async t => {
  const sample = new URL("../examples/plugin-sample/", import.meta.url);
  const { default: mount } = await import(new URL("client.mjs", sample).href);
  const pack = JSON.parse(readFileSync(new URL("locales/en.json", sample), "utf8"));
  const owner = pluginTextOwner(JSON.parse(readFileSync(new URL("manifest.json", sample), "utf8")));
  t.after(installTextForTest({ locale: "en", packs: [pack], owners: [owner] }));
  const reads = ["A", "B", "A"].map(() => Promise.withResolvers<unknown>());
  const signal = new AbortController().signal;
  const page = {
    ownerDocument: { createElement: () => ({}) }, style: {}, textContent: "",
    replaceChildren(title: { textContent: string }) { this.textContent = title.textContent; },
  };
  let context!: (message: unknown) => void;
  const asked: string[] = [];
  mount({
    pluginId: pack.owner, root: page, mount: { surface: "detail" },
    scope: { alive: true, own() {}, assertCurrent() {}, whenVisible: (start: (signal: AbortSignal) => void) => start(signal) },
    messages: { listen(listener: typeof context) { context = listener; }, send() {} }, onRefresh() {},
    invokeAction(_reference: unknown, input: { subject_id: string }) {
      asked.push(input.subject_id);
      return reads[asked.length - 1]!.promise;
    },
  });
  const focus = (id: string, context_epoch: number) => context({ type: "molis:side-context", context_epoch,
    context: { plugin_id: pack.owner, object_ref: { kind: "sample_note", id } } });
  focus("A", 1);
  focus("B", 2);
  focus("A", 3);
  focus("B", 2);
  assert.deepEqual(asked, ["A", "B", "A"]);
  for (const [index, title] of [[2, "Current A"], [1, "Old B"], [0, "Old A"]] as const) {
    const read = reads[index]!;
    read.resolve({ subject: { kind: "sample_note", id: asked[index] }, title });
    await read.promise;
    // `raceWithSignal` forwards resolution through one extra promise hop.
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(page.textContent, "Current A");
  }
});

test("129-2 the installed sample keeps all notes across the first cursor, creation and a sidebar read", sandboxTimeout, async t => {
  const h = await openTestHome(t);
  const project = await createPackageProject(h, "Paged notes");
  const sample = fileURLToPath(new URL("../examples/plugin-sample/", import.meta.url));
  const bundle = await packPluginProject(sample, join(h.home, "sample.bundle.json"));
  const pluginId = bundle.payload.manifest.plugin_uuid;
  await project.install(bundle);
  const reference = await testProjectReference(h.host, h.home)(project.project_id);
  const caller = await h.host.localPersonContext(reference);
  const client = h.host.actionClient(reference);
  const created: string[] = [];
  for (let i = 0; i < 51; i++) {
    const result = await runWithLocale("zh", () => client.invoke(caller,
      { capability_id: "com.example.notes.notes.create" }, {})) as { note: { id: string } };
    created.push(result.note.id);
  }
  const browser = await ChromeHarness.start(h.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    await page.viewport(1680, 960);
    const driver = { sessionId: page.sessionId, command: browser.command.bind(browser),
      on: browser.on.bind(browser), evaluate: <T = unknown>(expression: string) => page.evaluate<T>(expression) };
    await page.command("Page.navigate", { url: h.origin + "/projects/" + project.project_id + "/?openPlugin=" + pluginId });
    const stage = await pluginFrameBrowser(t, driver, pluginId);
    const ids = "[...document.querySelectorAll('li input')].map(input => input.value)";
    const reachLast = async (view: typeof stage, key: "ArrowDown" | "Tab") => {
      await view.clientReady();
      // Follow the native radio group or the checklist across the first page boundary.
      await view.evaluate("document.querySelector('li:nth-child(50) input').focus()", undefined, "person");
      await view.waitFor("document.hasFocus() && document.activeElement.matches('li:nth-child(50) input')");
      const event = { key, code: key, windowsVirtualKeyCode: key === "Tab" ? 9 : 40 };
      for (const index of [51, 52]) {
        await page.command("Input.dispatchKeyEvent", { type: "rawKeyDown", ...event });
        await page.command("Input.dispatchKeyEvent", { type: "keyUp", ...event });
        await view.waitFor(`document.hasFocus() && document.activeElement.matches('li:nth-child(${index}) input')`);
      }
      const reached = await view.evaluate<{ focused: boolean; top: number; bottom: number; height: number; scrollTop: number; overflow: string }>(`(() => {
        const page = document.querySelector('[data-ui-client-root]');
        const last = document.querySelector('li:last-child input');
        if (last.type === "radio" && !last.checked) throw new Error("The selected note did not follow the arrow key");
        const bounds = last.getBoundingClientRect();
        return { focused: document.activeElement === last, top: bounds.top, bottom: bounds.bottom, height: innerHeight,
          scrollTop: page.scrollTop, overflow: getComputedStyle(page).overflowY };
      })()`, undefined, "person");
      assert.ok(reached.focused && reached.top >= 0 && reached.bottom <= reached.height && reached.scrollTop > 0
        && ["scroll", "auto"].includes(reached.overflow), JSON.stringify(reached));
    };
    await stage.waitFor("document.querySelectorAll('li input').length === 51");
    assert.deepEqual((await stage.evaluate<string[]>(ids)).sort(), created.sort());
    await stage.click("[data-create]");
    await stage.waitFor("document.querySelectorAll('li input').length === 52");
    const refreshed = await stage.evaluate<string[]>(ids);
    assert.equal(new Set(refreshed).size, 52);
    assert.ok(created.every(id => refreshed.includes(id)));
    await reachLast(stage, "ArrowDown");
    await stage.evaluate("document.querySelector('[data-open]').focus()");
    await stage.click("[data-open]");
    const tool = await pluginFrameBrowser(t, driver, pluginId, '[data-side-body="plugin:' + pluginId + '/checklist"] iframe');
    await tool.waitFor("document.querySelectorAll('li input').length === 52");
    assert.deepEqual(await tool.evaluate(ids), refreshed);
    await reachLast(tool, "Tab");
  } finally {
    await browser.close();
  }
});

test("91B-0a the packed sample opens both side tools, follows its own notes and withdraws the tools when disabled", sandboxTimeout, async t => {
  const h = await openTestHome(t);
  const project = await createPackageProject(h, "Side views");
  const sample = fileURLToPath(new URL("../examples/plugin-sample/", import.meta.url));
  const bundle = await packPluginProject(sample, join(h.home, "sample.bundle.json"));
  const plugin_id = bundle.payload.manifest.plugin_uuid;
  await project.install(bundle);
  const browser = await ChromeHarness.start(h.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    await page.viewport(1680, 960);
    const driver = { sessionId: page.sessionId, command: browser.command.bind(browser),
      on: browser.on.bind(browser), evaluate: <T = unknown>(expression: string) => page.evaluate<T>(expression) };
    const url = h.origin + "/projects/" + project.project_id + "/?openPlugin=" + plugin_id;
    const tab = (view: string) => `[data-side-tool][data-side-plugin="${plugin_id}/${view}"]`;
    const side = (view: string) => pluginFrameBrowser(t, driver, plugin_id, `[data-side-body="plugin:${plugin_id}/${view}"] iframe`);
    const tabs = `[...document.querySelectorAll('${tab("checklist")},${tab("detail")}')].map(tab => tab.dataset.sidePlugin)`;
    const gone = `${tabs}.length === 0 && !document.querySelector('[data-side-body^="plugin:${plugin_id}/"] iframe')`;
    const expected = [plugin_id + "/checklist", plugin_id + "/detail"];
    await page.command("Page.navigate", { url });
    const stage = await pluginFrameBrowser(t, driver, plugin_id);
    await stage.waitFor("document.querySelector('[data-create]')");
    assert.deepEqual(await page.evaluate(tabs), expected);
    assert.equal(await page.evaluate(`document.querySelector('${tab("detail")}').hidden`), true);
    await stage.click("[data-open]");
    const tool = await side("checklist");
    await tool.waitFor("document.querySelector('[data-pending]')");
    await stage.click("[data-create]");
    await tool.waitFor("document.querySelector('li input')");
    const normal = await tool.evaluate<string>("getComputedStyle(document.querySelector('li')).color");
    await tool.click("li input");
    await tool.waitFor("document.querySelector('li[data-dimmed]')");
    await tool.waitFor(`getComputedStyle(document.querySelector('li')).color !== ${JSON.stringify(normal)}`);
    await tool.click("[data-pending]");
    await tool.waitFor("document.querySelector('li[hidden]')");
    await stage.click("[data-create]");
    await tool.waitFor("document.querySelectorAll('li').length === 2 && document.querySelectorAll('li:not([hidden])').length === 1");
    await stage.waitFor("document.querySelectorAll('li input').length === 2");
    const ids = await stage.evaluate<string[]>("[...document.querySelectorAll('li input')].map(input => input.value)");
    assert.notEqual(ids[0], ids[1]);
    await openSideTool(page, `plugin:${plugin_id}/detail`);
    const detail = await side("detail");
    for (const id of [ids[0], ids[1], ids[0]]) {
      await stage.click(`input[value="${id}"]`);
      await detail.waitFor(`document.querySelector('p')?.textContent.includes('${id}')`);
    }
    const row = `[data-directory-list] [data-directory-plugin="${plugin_id}"][data-directory-row="${ids[1]}"]`;
    await page.click("[data-directory-toggle]");
    await page.wait(`document.querySelector('${row}')?.checkVisibility()`);
    await page.click(row);
    await stage.waitFor(`document.querySelector('li input:checked')?.value === '${ids[1]}'`);
    await detail.waitFor(`document.querySelector('p')?.textContent.includes('${ids[1]}')`);
    await page.click("[data-directory-toggle]");
    await page.wait("document.querySelector('[data-workspace]').dataset.directory === 'closed'");
    await stage.evaluate("window.beforeReload = true");
    await page.command("Page.reload");
    await stage.waitFor("!window.beforeReload && document.querySelectorAll('li input').length === 2");
    await stage.click("[data-open]");
    await tool.waitFor("document.querySelector('[data-pending]:checked') && document.querySelector('li[hidden][data-dimmed]')");
    assert.equal(await tool.evaluate(`localStorage.getItem("pending:side:${plugin_id}/checklist")`), "1");
    await copyTabBeside(page);
    const right = await pluginFrameBrowser(t, driver, plugin_id, undefined,
      `[data-tab-pane]:nth-of-type(2) [data-work-surface]:not([hidden]) > iframe[data-plugin-frame="${plugin_id}"]`);
    await right.waitFor("document.querySelectorAll('li input').length === 2");
    await moveTabToSide(page);
    const moved = await pluginFrameBrowser(t, driver, plugin_id, undefined,
      `#side-panel [data-side-pane-tab] > [data-pane-tab] > iframe[data-plugin-frame="${plugin_id}"]`);
    await moved.waitFor("document.querySelectorAll('li input').length === 2");
    await project.disable(plugin_id);
    // The shell can keep a removed-tab marker. Neither actual view nor its frame may survive.
    await page.wait(gone, { describe: `JSON.stringify(${tabs})` });
    const disabled = (await project.overview()).find(item => item.plugin_id === plugin_id);
    assert.ok(disabled);
    await h.web.post(`/projects/${project.project_id}/api/plugin-trust/installed/enable`,
      { plugin_id, expected_installation: projectInstallation(disabled) });
    await page.wait(tabs + ".length === 2");
    assert.deepEqual(await page.evaluate(tabs), expected);
    await openSideTool(page, `plugin:${plugin_id}/checklist`);
    await tool.waitFor("document.querySelectorAll('li').length === 2");
    await project.uninstall(plugin_id);
    await page.wait(gone);
  } finally { await browser.close(); }
});

test("115-2A the packed sample's page has its helper work, answers what it asks there, shows the conversation and opens it again by its id", sandboxTimeout, async t => {
  const h = await openTestHome(t, { host: { completeText: undefined } });
  const bundle = await packPluginProject(fileURLToPath(new URL("../examples/plugin-sample/", import.meta.url)), join(h.home, "sample.bundle.json")), plugin_id = bundle.payload.manifest.plugin_uuid;
  await recordingTextModel(t, h.home, body => {
    if (!(body.tools as unknown[] | undefined)?.length) return "Title";
    const said = JSON.stringify(body.messages);
    if (!said.includes("ask-user\",\"type\":\"tool_use\"")) return cogniaScriptedResponse({ name: "ask-user", input: { purpose: "person", why: "To write the right day", questions: [{ id: "day", prompt: "Which day is it due?", options: [{ label: "Thursday" }, { label: "Friday" }] }] } });
    if (!said.includes("change-capability\",\"type\":\"tool_use\"")) return cogniaScriptedResponse({ name: "change-capability", input: { capability_id: "com.example.notes.notes.write", provider_id: plugin_id, input: { title: said.includes("Friday") ? "The form is due on Friday" : "The form is due" } } });
    return cogniaModelResponse("Due on Friday, then.");
  }, h.withCatalog);
  await ensureSystemAgentService(h.host, h.home).ready;
  const project = await createPackageProject(h, "Helper's page");
  await project.install(bundle);
  const browser = await ChromeHarness.start(h.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    await page.viewport(1680, 960);
    const driver = { sessionId: page.sessionId, command: browser.command.bind(browser), on: browser.on.bind(browser), evaluate: <T = unknown>(expression: string) => page.evaluate<T>(expression) };
    const url = h.origin + "/projects/" + project.project_id + "/?openPlugin=" + plugin_id;
    const shots = async (what: string) => {
      if (!shouldSaveReviewScreenshots()) return;
      mkdirSync(reviewEvidenceUrl("plugin-sample/"), { recursive: true });
      for (const [name, theme, width, height] of [["light", "light", 1680, 960], ["dark", "dark", 1680, 960], ["phone", "light", 375, 812]] as const) {
        await page.viewport(width, height);
        await page.evaluate(`localStorage.setItem("molis-work:theme", "${theme}"); molisWorkPreferences.sync()`);
        await page.evaluate("new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))");
        const { data } = await page.command("Page.captureScreenshot", { format: "png" }) as { data: string };
        writeFileSync(reviewEvidenceUrl(`plugin-sample/${what}-${name}.png`), Buffer.from(data, "base64"));
      }
      await page.viewport(1680, 960);
      await page.evaluate(`localStorage.setItem("molis-work:theme", "light"); molisWorkPreferences.sync()`);
    };
    await page.command("Page.navigate", { url });
    const stage = await pluginFrameBrowser(t, driver, plugin_id), open = "[data-conversation]:not([hidden])";
    await stage.waitFor("document.querySelector('[data-said]')?.textContent.trim()");
    assert.equal(await stage.evaluate("document.querySelectorAll('[data-conversation-id]').length"), 0);
    const draft = "Next  note · あとで確認";
    await stage.evaluate(`(() => {
      const form = document.querySelector('[data-ask]'), input = form.elements.request;
      input.value = "Note when the form is due";
      form.requestSubmit();
      input.value = ${JSON.stringify(draft)};
      input.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await stage.waitFor(`document.querySelector('${open} [data-ix-option="1"]')`);
    assert.equal(await stage.evaluate("document.querySelector('[data-ask] input').value"), draft);
    await shots("question");
    await stage.click(`${open} [data-ix-option="1"]`);
    await stage.click(`${open} [data-ix-action=answer]`);
    // What it wants to write is approved on the platform's card, over the place the page keeps for it.
    const approve = "[data-host-review-slot] [data-agent-review-approve]";
    await page.wait(`document.querySelector('${approve}')?.checkVisibility({ visibilityProperty: true }) && !document.querySelector('${approve}').disabled`);
    assert.equal(await stage.evaluate("document.querySelector('[data-agent-review-approve]')"), null, "the card is not the page's");
    // A card is pressed where the person has it whole before them.
    await stage.evaluate("document.querySelector('[data-subtask-detail=approvals]').scrollIntoView({ block: 'center' })");
    await shots("approval");
    await stage.evaluate("document.querySelector('[data-subtask-detail=approvals]').scrollIntoView({ block: 'center' })");
    await cardStands(page, approve);
    await page.click(approve);
    await stage.waitFor(`document.querySelector('${open}')?.textContent.includes('Due on Friday, then.')`);
    await stage.waitFor("document.querySelectorAll('[data-conversation-id]').length === 1");
    await stage.waitFor("[...document.querySelectorAll('li label')].some(row => row.textContent.includes('The form is due on Friday'))");
    await shots("done");
    const session = await stage.evaluate<string>("document.querySelector('[data-conversation-id]').dataset.conversationId");
    // From what the platform told the person: the page is opened with the conversation's id as the item.
    await page.command("Page.navigate", { url: url + "&openItem=" + encodeURIComponent(session) });
    await stage.waitFor(`document.querySelector('${open}')?.textContent.includes('Due on Friday, then.')`);
    // Its tab is called what the conversation is called.
    const row = await stage.evaluate<string>("document.querySelector('[data-conversation-id]').textContent");
    await page.wait(`(name => name && ${JSON.stringify(row)}.startsWith(name))(document.querySelector('.tab-item-trigger[aria-selected=true]')?.textContent.trim())`);
  } finally { await browser.close(); }
});

test("115-2A on the packed sample's page a part that a role of its does asks the person in the conversation they know, and they type into one of their own", sandboxTimeout, async t => {
  const h = await openTestHome(t, { host: { completeText: undefined } });
  const bundle = await packPluginProject(fileURLToPath(new URL("../examples/plugin-sample/", import.meta.url)), join(h.home, "sample.bundle.json")), plugin_id = bundle.payload.manifest.plugin_uuid;
  await recordingTextModel(t, h.home, body => {
    if (!(body.tools as unknown[] | undefined)?.length) return "Title";
    const said = JSON.stringify(body.messages), did = (name: string) => said.includes(`"name":"${name}","type":"tool_use"`);
    if (said.includes("How do I hand it in?")) return cogniaModelResponse("By mail.");
    // The part, by what it was given to do, and the helper that hands it out.
    if (said.includes("Find out which form it is.") && !said.includes("Note the right form.")) return did("ask-user") ? cogniaModelResponse(said.includes("The tax form.") ? "The form is noted." : "No answer came.") : cogniaScriptedResponse({ name: "ask-user", input: { purpose: "person", why: "Which form is it?" } });
    if (!said.includes("Note what is due.") && !said.includes("Note the right form.")) return did("change-capability") ? cogniaModelResponse("The form is noted.") : cogniaScriptedResponse({ name: "change-capability", input: { capability_id: "com.example.notes.notes.write", provider_id: plugin_id, input: { title: "The form is due on Friday" } } });
    if (!did("board-open")) return cogniaScriptedResponse({ name: "board-open", input: { id: "form", title: "Find out about the form", onFailure: "block-for-human" } });
    if (!did("delegate-work")) return cogniaScriptedResponse({ name: "delegate-work", input: { title: "The form", brief: said.includes("Note the right form.") ? "Find out which form it is." : "Note when the form is due.", acceptance: "One note says it.", role: `plugin:${plugin_id}/helper` } });
    const step = said.includes("The form is noted.") ? finishSteps(body.messages as never) : undefined;
    return step ? cogniaScriptedResponse(step) : cogniaModelResponse(said.includes("The form is noted.") ? "All noted." : "Handed over.");
  }, h.withCatalog);
  await ensureSystemAgentService(h.host, h.home).ready;
  const project = await createPackageProject(h, "A part of it");
  await project.install(bundle);
  const browser = await ChromeHarness.start(h.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page(), url = h.origin + "/projects/" + project.project_id + "/";
    await page.viewport(1440, 900);
    const driver = { sessionId: page.sessionId, command: browser.command.bind(browser), on: browser.on.bind(browser), evaluate: <T = unknown>(expression: string) => page.evaluate<T>(expression) };
    await page.command("Page.navigate", { url: url + "?openPlugin=" + plugin_id });
    const stage = await pluginFrameBrowser(t, driver, plugin_id), open = "[data-conversation]:not([hidden])", ring = (state: string) => `document.querySelector('${open} .mw-subtask__state [data-mw-state="${state}"]')`, approve = "[data-host-review-slot] [data-agent-review-approve]";
    await stage.waitFor("document.querySelector('[data-said]')?.textContent.trim()");
    await stage.evaluate("document.querySelector('[data-ask] input').value = 'Note what is due.'");
    await stage.click("[data-ask] button");
    // The conversation is open as the part begins to wait: the page is told, and has a place for the card.
    await page.wait(`document.querySelector('${approve}')?.checkVisibility({ visibilityProperty: true }) && !document.querySelector('${approve}').disabled`);
    await stage.waitFor(ring("approval"));
    // Come back to from elsewhere, by what the person was told.
    await page.command("Page.navigate", { url });
    await page.wait("document.querySelector('[data-bar-notices-count]')?.textContent === '1'");
    await page.click("[data-bar-you]"); await page.click("[data-bar-notices]");
    await page.wait("document.querySelector('[data-notifications] [data-notice-open]')?.checkVisibility()");
    await page.click("[data-notifications] [data-notice-open]");
    await stage.waitFor(`document.querySelector('${open} [data-subtask-detail=approvals]')`);
    await stage.evaluate("document.querySelector('[data-subtask-detail=approvals]').scrollIntoView({ block: 'center' })");
    await page.wait(`document.querySelector('${approve}')?.checkVisibility({ visibilityProperty: true }) && !document.querySelector('${approve}').disabled`);
    await stage.evaluate("document.querySelector('[data-subtask-detail=approvals]').scrollIntoView({ block: 'center' })");
    await cardStands(page, approve);
    await page.click(approve);
    // It goes on by itself, before the person's eyes.
    await stage.waitFor(`document.querySelector('${open}')?.textContent.includes('All noted.')`);
    await stage.waitFor(`!document.querySelector('${open} [data-subtask-detail=approvals]')`);
    // What a part asks is asked and answered in the same conversation.
    await stage.evaluate("document.querySelector('[data-ask] input').value = 'Note the right form.'");
    await stage.click("[data-ask] button");
    const entry = `document.querySelector('${open} [data-subtask-detail] [data-ix-value]')`;
    await stage.waitFor(`${entry} && ${ring("answer")}`);
    assert.ok(await stage.evaluate(`${entry}.closest('[data-subtask-detail]').textContent.includes('Which form is it?')`));
    await stage.evaluate(`${entry}.scrollIntoView({ block: 'center' }); ${entry}.focus()`);
    await page.command("Input.insertText", { text: "The tax form." });
    await stage.click(`${open} [data-subtask-detail] [data-ix-action=answer]`);
    await stage.waitFor(`document.querySelector('${open}')?.textContent.includes('All noted.') && !document.querySelector('${open} [data-ix-value]')`);
    // A conversation of the person's own, in their words.
    await stage.click("[data-talk]");
    await stage.waitFor(`document.querySelector('${open} [data-subtask-composer] textarea') && ${ring("idle")}`);
    await stage.evaluate(`document.querySelector('${open} [data-subtask-composer] textarea').focus()`);
    await page.command("Input.insertText", { text: "How do I hand it in?" });
    for (const type of ["keyDown", "keyUp"]) await page.command("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, ...(type === "keyDown" ? { text: "\r" } : {}) });
    await stage.waitFor(`document.querySelector('${open}')?.textContent.includes('By mail.')`);
    assert.equal(await stage.evaluate(`document.querySelector('${open} [data-role=user] .mw-subtask__words').textContent.trim()`), "How do I hand it in?", "said by the person, and not a notice");
  } finally { await browser.close(); }
});

/** The page `plugin create` writes: what a person sees and does there, in each language, with a write that is refused and one that cannot be made. */
test("R-58 the generated plugin shows an empty list, adds a note, says why one was refused and keeps what was written, in every declared language", sandboxTimeout, async t => {
  const home = await openTestHome(t);
  const directory = join(home.home, "notes");
  const cli = fileURLToPath(new URL("../tooling/plugin-cli/bin/molis-work-plugin.mjs", import.meta.url));
  execFileSync(process.execPath, [cli, "create", directory]);
  const bundle = await packPluginProject(directory, join(home.home, "generated.bundle.json"));
  const { plugin_uuid: id, ui } = bundle.payload.manifest, prefix = ui.locales!.text_prefix;
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    await page.viewport(1280, 800);
    const frame = await pluginFrameBrowser(t, { sessionId: page.sessionId, command: browser.command.bind(browser),
      on: browser.on.bind(browser), evaluate: <T = unknown>(expression: string) => page.evaluate<T>(expression) }, id);
    const notes = "[...document.querySelectorAll('[data-list] li')].map(item => item.textContent)";
    const failure = "document.querySelector('[role=alert]').textContent", field = "document.querySelector('[name=text]')";
    for (const locale of ["en", "zh", "ja"]) {
      // A project for each language, so each begins with an empty list.
      const project = await createPackageProject(home, "Notes " + locale);
      await project.install(bundle);
      const reference = await testProjectReference(home.host, home.home)(project.project_id);
      const words = sampleWords(directory, locale);
      await page.command("Page.navigate", { url: home.origin + "/locale?lang=" + locale + "&next=" + encodeURIComponent("/projects/" + project.project_id + "/?openPlugin=" + id) });
      await frame.waitFor(`document.querySelector("h1")?.textContent === ${JSON.stringify(words(prefix + ".name"))}`);
      assert.equal(await frame.evaluate("document.querySelector('[data-list] h2').textContent"), words(prefix + ".page.empty"));
      assert.equal(await frame.evaluate("document.querySelector('form button').textContent"), words(prefix + ".page.add"));
      assert.equal(await frame.evaluate(`${field}.getAttribute('aria-label')`), words(prefix + ".page.new"));

      await frame.click("form button");
      await frame.waitFor(`${failure}.includes(${JSON.stringify(words(prefix + ".error.blank"))})`);

      const written = `<b>${locale}</b>  "two  spaces" & 你好`;
      await frame.evaluate(`(() => { const field = ${field}; field.value = ${JSON.stringify(written)}; field.dispatchEvent(new Event("input", { bubbles: true })); })()`);
      await frame.click("form button");
      await frame.waitFor(`${notes}.length === 1`);
      assert.deepEqual(await frame.evaluate(notes), [written], "a note is shown as it was written, never read as markup");
      assert.equal(await frame.evaluate(`${field}.value`), "", "an added note leaves the field");
      assert.equal(await frame.evaluate(failure), "", "and the last refusal goes with it");

      // Added outside this page: it reads the list again by itself, the newest first.
      await home.host.actionClient(reference).invoke(await home.host.localPersonContext(reference), { capability_id: prefix + ".add" }, { text: "from elsewhere" });
      await frame.waitFor(`${notes}[0] === "from elsewhere"`);
      assert.deepEqual(await frame.evaluate(notes), ["from elsewhere", written]);
    }
  } finally { await browser.close(); }
});

test("129-2 FSS-60 an installed package renders private results in its own browser frame in every declared language", sandboxTimeout, async t => {
  const home = await openTestHome(t);
  const project = await createPackageProject(home, "Results page");
  const directory = join(home.home, "sample");
  writeSavedResultsPlugin(directory);
  const bundle = await packPluginProject(directory, join(home.home, "results.bundle.json"));
  await project.install(bundle);
  const { plugin_uuid: id, ui } = bundle.payload.manifest;
  const reference = await testProjectReference(home.host, home.home)(project.project_id);
  const caller = await home.host.localPersonContext(reference);
  const client = home.host.actionClient(reference);
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    const frame = await pluginFrameBrowser(t, { sessionId: page.sessionId, command: browser.command.bind(browser),
      on: browser.on.bind(browser), evaluate: <T = unknown>(expression: string) => page.evaluate<T>(expression) }, id);
    const next = "/projects/" + project.project_id + "/?openPlugin=" + id;
    for (const [index, locale] of ["en", "en", "zh", "ja"].entries()) {
      await client.invoke(caller, { capability_id: id + ".results.publish" }, {});
      const count = index + 1;
      await page.command("Page.navigate", { url: home.origin + "/locale?lang=" + locale + "&next=" + encodeURIComponent(next) });
      const words = sampleWords(directory, locale);
      const saved = words(id + ".main.saved", { count });
      await frame.waitFor(`document.querySelector("[data-ui-client-root] p")?.textContent === ${JSON.stringify(saved)}`);
      const paragraphs = await frame.evaluate<string[]>("[...document.querySelectorAll('[data-ui-client-root] p')].map(item => item.textContent)");
      assert.equal(await frame.evaluate("document.querySelector('[data-ui-client-root] h2').textContent"), words(id + ".main.title"));
      assert.equal(await frame.evaluate("document.querySelector('[data-ui-client-root] p').closest('[data-work-surface]').dataset.workSurface"), id);
      assert.deepEqual(paragraphs.slice(0, 2), [saved, words(id + ".main.saved-count", { count })]);
      const names = listArg(["Tom's R&D notes", "Team digest"]);
      assert.equal(escapeHtml(paragraphs[2]), words(id + ".main.source", { names }));
      const languages = listArg(ui.locales!.available);
      assert.equal(paragraphs[3], formatMessage("{languages}", textArgs({ languages }), locale));
      assert.equal(await page.evaluate("document.body.textContent.includes(" + JSON.stringify(saved) + ")"), false);
    }
  } finally { await browser.close(); }
});

test("clean developer projects use the packed public SDK from the CLI scaffold through installation and a real private Artifact/UI result", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-plugin-sample-"));
  const root = dirname(dirname(fileURLToPath(import.meta.url)));
  // `project` is what `create` writes. `results` is an author's own plugin with a source, saved versions and actions for others, which the
  // scaffold leaves out.
  const project = join(directory, "sample"), results = join(directory, "results");
  const cli = join(root, "tooling/plugin-cli/bin/molis-work-plugin.mjs");
  let store: LocalProjectDatabase | undefined;
  let privateDb: SqliteDatabase | undefined;
  let resultHost: MolisWorkLocalHost | undefined;
  try {
    // BLIND-13: `create` takes only the directory and declared options; an unknown option is a usage error that writes nothing.
    const invalid = spawnSync(process.execPath, [cli, "create", project, "--plugin-id", "x"], { encoding: "utf8" });
    assert.equal(invalid.status, 2);
    assert.equal(existsSync(project), false);
    const created = JSON.parse(execFileSync(process.execPath, [cli, "create", project], { encoding: "utf8" })) as { created: boolean; plugin_id: string };
    const generatedId = created.plugin_id;
    assert.match(generatedId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    const original = readFileSync(join(project, "index.mjs"), "utf8");
    const repeat = spawnSync(process.execPath, [cli, "create", project], { encoding: "utf8" });
    assert.equal(repeat.status, 1);
    assert.equal(readFileSync(join(project, "index.mjs"), "utf8"), original);
    // BLIND-13: `pack` is the check (there is no separate `validate`): it reports the identity and the declared state machines.
    const pack = (source: string, file: string) => JSON.parse(execFileSync(process.execPath, [cli, "pack", source, join(directory, file)], { encoding: "utf8" }));
    const generated = pack(project, "generated.json");
    assert.deepEqual([generated.packed, generated.plugin_id, generated.locale_notes, generated.advisories], [true, generatedId, undefined, undefined],
      "the generated project packs as it is, with nothing to note");
    const pluginId = writeSavedResultsPlugin(results, randomUUID());
    const validated = pack(results, "checked.json");
    assert.equal(validated.packed, true);
    assert.equal(validated.plugin_id, pluginId);
    const createdManifest = JSON.parse(readFileSync(join(project, "manifest.json"), "utf8")) as { ui: { locales: { text_prefix: string; available: string[] } }; permissions: Array<{ reason_text?: { key?: string } }> };
    const prefix = createdManifest.ui.locales.text_prefix;
    assert.equal(createdManifest.permissions.every(permission => permission.reason_text?.key?.startsWith(`${prefix}.permission.`)), true,
      "CLI scaffold generates localized permissions[].reason_text keys");
    // SMP-04: the CLI validates the same declaration the isolated sample uses.
    const sampleManifest = JSON.parse(readFileSync(join(root, "examples/plugin-sample/manifest.json"), "utf8"));
    assert.equal(sampleManifest.artifacts.produces[0].artifact_type_id, "com.example.note");
    assert.deepEqual(
      validated.state_machines,
      sampleManifest.state_machines.map((machine: Record<string, unknown>) => ({ ...machine, machine_id: `${pluginId}.result` })),
    );
    assert.equal(validated.state_machines[0].machine_id, `${pluginId}.result`);
    // FSS-62: the language files are checked too; a placeholder broken in one language fails the check, and fixing it passes again.
    const countedPath = join(results, "locales/zh.json"), countedSource = readFileSync(countedPath, "utf8");
    writeFileSync(countedPath, countedSource.replace("{count}", "{count"));
    const brokenOutput = join(directory, "broken-placeholder.json");
    const brokenPlaceholder = spawnSync(process.execPath, [cli, "pack", results, brokenOutput], { encoding: "utf8" });
    assert.equal(brokenPlaceholder.status, 1, brokenPlaceholder.stdout);
    assert.equal(JSON.parse(brokenPlaceholder.stderr).packed, false);
    assert.equal(existsSync(brokenOutput), false, "a failed check writes no package");
    writeFileSync(countedPath, countedSource);
    // FSS-62: business code has no branch on a language or a skin: the scaffold's and the repository sample's source alike.
    for (const source of [original, readFileSync(join(root, "examples/plugin-sample/index.mjs"), "utf8")]) {
      for (const word of ["currentLocale", "navigator.language", "data-resolved-theme", "data-skin"]) assert.equal(source.includes(word), false, word);
    }
    for (const name of ["contracts", "plugin-sdk"]) {
      execFileSync("pnpm", ["--dir", join(root, "packages", name), "pack", "--pack-destination", directory, "--json"], { encoding: "utf8" });
    }
    // FSS-62: both the generated project and the repository sample carry their own language files in the author archive.
    for (const authorDirectory of [project, join(root, "examples/plugin-sample")]) {
      const packed = JSON.parse(execFileSync("pnpm", ["--dir", authorDirectory, "pack", "--pack-destination", directory, "--json"], { encoding: "utf8" })) as { filename: string };
      const files = execFileSync("tar", ["-tf", resolve(directory, packed.filename)], { encoding: "utf8" }).split("\n");
      for (const lang of ["zh", "en", "ja"]) assert.ok(files.includes("package/locales/" + lang + ".json"), files.join(", "));
      assert.ok(files.includes("package/client.mjs"));
    }
    const installPublicPackages = (author: string) => execFileSync("npm", ["install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund", "--cache", join(directory, "npm-cache"),
      join(directory, "molis-ai-molis-work-contracts-0.0.0.tgz"), join(directory, "molis-ai-molis-work-plugin-sdk-0.0.0.tgz")], { cwd: author, encoding: "utf8" });
    installPublicPackages(project);
    installPublicPackages(results);
    // SDK-1: the author has installed only contracts + SDK, and the SDK reads the project's own Manifest as the Host does. A code package
    // runs in the partition it is installed in and writes no `runtime` (batch 109-3).
    const author = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import { readFileSync } from "node:fs";
      import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
      const manifest=parsePluginManifest(JSON.parse(readFileSync("manifest.json","utf8")));
      console.log(JSON.stringify({plugin:manifest.plugin_uuid,runtime:"runtime" in manifest}));
    `], { cwd: project, encoding: "utf8" });
    assert.equal(author.status, 0, author.stderr);
    assert.deepEqual(JSON.parse(author.stdout), { plugin: generatedId, runtime: false });
    // B27SRC-03: /highlight and /rich-text load from the same offline install (a CR ends a line comment).
    const subpaths = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import { codeTokens } from "@molis-ai/molis-work-plugin-sdk/highlight";
      import { renderRichText } from "@molis-ai/molis-work-plugin-sdk/rich-text";
      console.log(JSON.stringify({ comment: codeTokens("// a\\rb", "ts")[0], richText: renderRichText("**a**") }));
    `], { cwd: project, encoding: "utf8" });
    assert.equal(subpaths.status, 0, subpaths.stderr);
    assert.deepEqual(JSON.parse(subpaths.stdout), { comment: ["comment", "// a"], richText: "<p><strong>a</strong></p>" });
    // B58-01: the public plain-text child view and browser controller load with only the two packed public packages.
    const childView = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import { renderSubtaskConversation } from "@molis-ai/molis-work-plugin-sdk/ui";
      import { createSubtaskConversation } from "@molis-ai/molis-work-plugin-sdk/subtask-conversation";
      const labels={back:"Back",close:"Close",loading:"Loading",readFailed:"Read failed",retry:"Retry",latest:"Latest",messages:"Messages",children:"Children",unread:"Unread",working:"Working",actionFailed:"Failed",unknown:"Unknown",check:"Check"};
      const html=renderSubtaskConversation({labels,view:{target:"child",binding:"original:1",title:"Child",parent:{target:"parent",title:"Parent"},running:false,status:{state:"round-ended",label:"Ended"},messages:[{id:"original-message",role:"assistant",content:{text:"<button data-subtask-action='stop'>unsafe</button>"}}]}});
      console.log(JSON.stringify({controller:typeof createSubtaskConversation,escaped:html.includes("&lt;button"),raw:html.includes("<button data-subtask-action='stop'>")}));
    `], { cwd: project, encoding: "utf8" });
    assert.equal(childView.status, 0, childView.stderr);
    assert.deepEqual(JSON.parse(childView.stdout), { controller: "function", escaped: true, raw: false });
    // SAI-04/06/10/15: the actual packed source retains original requests and CAS drafts across a clean consumer remount.
    const childSource = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import assert from "node:assert/strict";
      import { createAgentSubtaskSource } from "@molis-ai/molis-work-plugin-sdk/subtask-conversation";
      import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
      // How it stands is the platform's own word, which a page has from the Host.
      installTextForTest({ locale: "en", packs: [{ format_version: 1, owner: "workbench", locale: "en", messages: { "common.run-state.ended": "Ended" } }] });
      const storage=new Map(), signal=new AbortController().signal;
      const original={session_id:"child-session",run_id:"child-run"};
      let sent=0, accepted=false, last;
      const ports={labels:{},text:key=>key,drafts:{
        read:async key=>storage.get(key)??null,write:async(key,value)=>value===null?storage.delete(key):storage.set(key,value),
        compareAndSwap:async(key,expected,value)=>{if((storage.get(key)??null)!==expected)return false;if(value===null)storage.delete(key);else storage.set(key,value);return true;}
      },read:async target=>({parent:{target:"parent",title:"Parent"},conversation:{child:{subagent_id:target,parent_run:{session_id:"parent",run_id:"parent-run"},child_run:original,role_id:"reader",execution:"read-only",task:"Read",state:"completed",result:"Original result",workspace_path:null},phase:"completed",messages:[],questions:[],approvals:[]}}),
      command:async(target,input)=>{sent++;last=input;throw new Error("transport lost");},
      check:async(target,id)=>accepted&&id===last.request_id?{state:"applied",run:original}:{state:"unknown"}};
      const view=async source=>{const result=await source.read("child",signal);assert.equal(result.state,"available");return result.view;};
      const source=createAgentSubtaskSource(ports), first=await view(source), composer=source.composer(first);
      await composer.draft.adapter.write("original personal words");
      await composer.submit({text:"original personal words",materials:[],controls:{},request_id:"request-one"},signal);
      assert.deepEqual(last.child_run,original);assert.equal(last.text,"original personal words");
      const restored=createAgentSubtaskSource(ports), pending=await view(restored);
      assert.equal(pending.pending.requestId,"request-one");
      await restored.composer(pending).draft.adapter.write("new draft in another page");
      accepted=true;assert.equal((await restored.check("child","request-one",signal)).state,"applied");
      const after=await view(createAgentSubtaskSource(ports));assert.equal(after.pending,undefined);
      assert.equal(await restored.composer(after).draft.adapter.read(signal),"new draft in another page");
      assert.equal(sent,1);
      const answer=await restored.act(after,{id:"answer",label:"Answer",ref:JSON.stringify({pending_id:"original-question",pending_revision:3,answers:[{question:0,value:45}]})},"answer-one",signal);
      assert.equal(answer.state,"applied");assert.equal(last.pending_id,"original-question");assert.equal(last.pending_revision,3);
      assert.deepEqual(last.child_run,original);assert.equal(sent,2);
      console.log("packed child source recovered original requests and kept the newer draft");
    `], { cwd: project, encoding: "utf8" });
    assert.equal(childSource.status, 0, childSource.stdout + childSource.stderr);
    // B58-01: a typed author's import must resolve the packed declaration, not workspace source or an untyped JS fallback.
    const authorTypes = join(project, "author-types.mts");
    writeFileSync(authorTypes, `
      import { createAgentSubtaskSource, createSubtaskConversation, type AgentSubtaskSourcePorts, type SubtaskConversationSource, type SubtaskConversationHandle } from "@molis-ai/molis-work-plugin-sdk/subtask-conversation";
      import type { MwSubtaskConversationLabels } from "@molis-ai/molis-work-plugin-sdk/ui";
      declare const root: HTMLElement, source: SubtaskConversationSource, labels: MwSubtaskConversationLabels;
      const conversation: SubtaskConversationHandle = createSubtaskConversation(root, { source, labels, onBack() {}, onClose() {} });
      void conversation.open("child");
      declare const ports: AgentSubtaskSourcePorts;
      const original: SubtaskConversationSource = createAgentSubtaskSource(ports);
      void original.read("child", new AbortController().signal);
    `);
    const typedAuthor = spawnSync(process.execPath, [fileURLToPath(import.meta.resolve("typescript/lib/tsc.js")), "--noEmit", "--strict", "--skipLibCheck", "--module", "NodeNext", "--target", "ES2022", authorTypes], { cwd: project, encoding: "utf8" });
    assert.equal(typedAuthor.status, 0, typedAuthor.stdout + typedAuthor.stderr);
    rmSync(authorTypes);
    const definition = await loadDevelopmentPlugin(results);
    assert.equal(definition.manifest.plugin_uuid, validated.plugin_id);
    const action = (suffix: string) => definition.manifest.actions!.find(value => value.capability_id === definition.manifest.plugin_uuid + "." + suffix)!;
    const publicHealth = action("health"), readResult = action("results.read"), publishResult = action("results.publish");
    assert.ok(publicHealth && readResult && publishResult);

    // Exercise the shipped application command, not just the in-process test assembly below.
    const appCli = join(root, "dist/cli/main.js");
    const state = join(directory, "development-state");
    // Node prints an ExperimentalWarning for node:sqlite on stderr; silence it so the
    // assertions read the CLI's own JSON contract rather than the runtime's chatter.
    // BLIND-13: `dev` holds every permission the Manifest declares; `--state` names a state directory to keep between runs.
    const dev = (target: string, source = project) =>
      spawnSync(
        process.execPath,
        ["--disable-warning=ExperimentalWarning", appCli, "plugin", "dev", source, "--state", target],
        { encoding: "utf8" },
      );
    // 48-1 BL-plugin-cli-dev-uncoded-errors: each refusal that is not the Manifest names its own code, not plugin.manifest_invalid.
    const refusal = (run: ReturnType<typeof dev>) => JSON.parse(run.stderr) as { developed: boolean; code: string; message: string; text_key?: string; details?: Record<string, unknown> };
    const ordinary = join(directory, "ordinary-project");
    mkdirSync(ordinary);
    writeFileSync(join(ordinary, "user-data.txt"), "keep me");
    const refusedDirectory = dev(ordinary);
    assert.equal(refusedDirectory.status, 1, refusedDirectory.stderr);
    assert.equal(refusedDirectory.stdout, "");
    assert.equal(refusal(refusedDirectory).code, "host.plugin_development_directory_occupied");
    assert.equal(refusal(refusedDirectory).details?.state_directory, ordinary, "details.state_directory is serialized to stderr JSON");
    assert.equal(refusal(refusedDirectory).text_key, "workbench.local.error.development-occupied");
    assert.deepEqual(readdirSync(ordinary), ["user-data.txt"]);
    assert.equal(readFileSync(join(ordinary, "user-data.txt"), "utf8"), "keep me");
    for (const [label, rawMarker] of [["corrupt-json", "{corrupt"], ["null-marker", "null"], ["array-marker", "[]"]] as const) {
      const badMarkerDir = join(directory, `bad-marker-${label}`);
      mkdirSync(badMarkerDir);
      writeFileSync(join(badMarkerDir, ".molis-work-plugin-development.json"), rawMarker);
      const badMarker = dev(badMarkerDir);
      assert.equal(badMarker.status, 1, badMarker.stderr);
      assert.equal(refusal(badMarker).code, "host.plugin_development_directory_unsupported", label);
      assert.equal(refusal(badMarker).text_key, "workbench.local.error.development-unsupported", label);
      assert.equal(refusal(badMarker).details?.state_directory, badMarkerDir, label);
    }
    const devUncodedStderr: string[] = [];
    const devUncodedStatus = await runPluginCli(
      ["dev", project, "--state", state],
      { stdout() {}, stderr(line) { devUncodedStderr.push(line); } },
      {
        async runDevelopment() { throw new Error("boom in plugin code"); },
        async install() { return {}; },
      },
    );
    assert.equal(devUncodedStatus, 1);
    assert.deepEqual(JSON.parse(devUncodedStderr.join("")), { developed: false, code: "plugin.development_failed", message: "boom in plugin code", text_key: "common.error.internal" });
    // Unserializable error.details (circular reference or BigInt) degrades cleanly to valid JSON without details.
    const circularDetails: Record<string, unknown> = { reason: "loop" };
    circularDetails.self = circularDetails;
    for (const [code, message, details] of [
      ["plugin.circular_test", "circular details", circularDetails],
      ["plugin.bigint_test", "bigint details", { count: 42n }],
    ] as const) {
      const stderrLines: string[] = [];
      const status = await runPluginCli(
        ["dev", project, "--state", state],
        { stdout() {}, stderr(line) { stderrLines.push(line); } },
        {
          async runDevelopment() { throw Object.assign(new Error(message), { code, details }); },
          async install() { return {}; },
        },
      );
      assert.equal(status, 1, code);
      assert.deepEqual(JSON.parse(stderrLines.join("")), { developed: false, code, message }, code);
    }
    const packUncodedStderr: string[] = [];
    const packUncodedStatus = await runPluginCli(
      ["pack", join(directory, "does-not-exist"), join(directory, "out.json")],
      { stdout() {}, stderr(line) { packUncodedStderr.push(line); } },
    );
    assert.equal(packUncodedStatus, 1);
    const packErr = JSON.parse(packUncodedStderr.join("")) as { packed?: boolean; code: string };
    assert.equal(packErr.packed, false);
    assert.notEqual(packErr.code, "plugin.manifest_invalid");
    // A Manifest that really is wrong still says so, and the empty state directory it was given stays empty.
    const brokenSource = join(directory, "broken-manifest");
    cpSync(project, brokenSource, { recursive: true });
    writeFileSync(join(brokenSource, "manifest.json"), JSON.stringify({ ...JSON.parse(readFileSync(join(project, "manifest.json"), "utf8")), kind: "not-a-kind" }));
    const brokenState = join(directory, "broken-state");
    mkdirSync(brokenState);
    const broken = dev(brokenState, brokenSource);
    assert.equal(broken.status, 1, broken.stderr);
    assert.equal(broken.stdout, "");
    assert.equal(refusal(broken).code, "plugin.manifest_invalid", broken.stderr);
    assert.deepEqual(readdirSync(brokenState), [], "a Manifest refusal comes before the state directory is written");
    const generatedRun = dev(join(directory, "generated-state"));
    assert.equal(generatedRun.status, 0, generatedRun.stderr);
    const generatedResult = JSON.parse(generatedRun.stdout);
    assert.deepEqual([generatedResult.installation.state, generatedResult.health.ok, generatedResult.poll.ok, generatedResult.artifacts, generatedResult.locale, generatedResult.locale_notes, generatedResult.advisories],
      ["uninstalled", true, true, [], "en", undefined, undefined]);
    for (const sequence of [1, 2]) {
      const execution = dev(state, results);
      assert.equal(execution.status, 0, execution.stderr);
      const result = JSON.parse(execution.stdout);
      assert.equal(result.installation.state, "uninstalled");
      assert.equal(result.health.ok, true);
      assert.equal(result.poll.ok, true);
      assert.equal(result.artifacts.length, sequence, "previous Artifact versions must remain available");
      for (let version = 1; version <= sequence; version += 1) {
        const artifact = result.artifacts.find((value: { version: number }) => value.version === version);
        assert.equal(artifact.scope, "personal");
        // The sample keeps each result itself (`services.fixedVersions`): the 成果库 lists a reference to it, its body is the plugin's asset.
        assert.deepEqual([artifact.content_kind, artifact.content_ref, artifact.payload], ["reference", artifact.version_uuid, null]);
        assert.deepEqual(keptJson(join(state, "home"), artifact.version_uuid), { title: "Local sample result", sequence: version });
      }
      assert.deepEqual(result.pages, [{ contribution_id: pluginId + ".main", surface: "workbench" }]);
      assert.equal(result.locale, "en");
    }
    // FSS-60 FSS-62: the CLI verifies the requested language. The frame test below renders each actual pack.
    const devIn = (locale: string, target: string) => spawnSync(process.execPath,
      ["--disable-warning=ExperimentalWarning", appCli, "plugin", "dev", project, "--state", join(directory, target), "--locale", locale],
      // The command's own words follow the terminal's language, which is not the machine's to decide here.
      { encoding: "utf8", env: { ...process.env, MOLIS_WORK_LOCALE: "en" } });
    for (const locale of ["en", "zh", "ja"]) {
      const result = devIn(locale, "state-" + locale);
      assert.equal(result.status, 0, result.stderr);
      const checked = JSON.parse(result.stdout);
      assert.equal(checked.locale, locale);
      assert.deepEqual(checked.pages, [{ contribution_id: generatedId + ".main", surface: "workbench" }]);
    }
    const undeclared = devIn("fr", "state-fr");
    assert.equal(undeclared.status, 1, undeclared.stderr);
    const unsupported = JSON.parse(undeclared.stderr);
    assert.equal(unsupported.code, "actions.input_invalid");
    assert.equal(unsupported.text_key, "workbench.plugin-development.error.unsupported-locale");
    assert.deepEqual(unsupported.text_args, { requested: "fr",
      available: formatMessage("{languages}", textArgs({ languages: listArg(["en", "zh", "ja"]) }), "en") }, "the error lists the languages it can draw in");
    // BL-plugin-dev-state-dir-before-locale-check: the language is checked before the state directory is made, so a refusal leaves none behind.
    assert.equal(existsSync(join(directory, "state-fr")), false, "a refused --locale makes no state directory");
    // The CLI checks each declared language, even when drawing in a different language.
    const zhPath = join(project, "locales/zh.json"), zhSource = readFileSync(zhPath, "utf8");
    writeFileSync(zhPath, zhSource.replace("还没有笔记", "还没有笔记 {who}"));
    const differingArgs = devIn("zh", "state-zh-args");
    assert.equal(differingArgs.status, 1, differingArgs.stderr);
    const mismatch = JSON.parse(differingArgs.stderr);
    assert.equal(mismatch.code, "plugin.package_invalid");
    assert.equal(mismatch.text_key, "workbench.plugin-cli.error.translations");
    assert.ok(mismatch.details.locale_problems.some((issue: { code: string; file: string; key: string; reason: string }) =>
      issue.code === "ui.locale_args" && issue.file === "locales/zh.json" && issue.key === `${prefix}.page.empty` && issue.reason.includes("locales/en.json")), differingArgs.stderr);
    assert.equal(existsSync(join(directory, "state-zh-args")), false, "a broken language file makes no state directory");
    const zhWithoutTitle = JSON.parse(zhSource) as { messages: Record<string, unknown> };
    delete zhWithoutTitle.messages[`${prefix}.name`];
    writeFileSync(zhPath, JSON.stringify(zhWithoutTitle, null, 2) + "\n");
    const shortOfOne = devIn("en", "state-zh-short");
    assert.equal(shortOfOne.status, 1, shortOfOne.stdout);
    assert.equal(refusal(shortOfOne).code, "plugin.package_invalid");
    assert.equal(existsSync(join(directory, "state-zh-short")), false);
    writeFileSync(zhPath, zhSource);
    const dynamic = join(project, "status.mts");
    writeFileSync(dynamic, 'import { t } from "@molis-ai/molis-work-plugin-sdk/ui"; export const label = (state: string) => t(`status.${state}`);');
    const noted = devIn("zh", "state-with-notes");
    assert.equal(noted.status, 0, noted.stderr);
    const notes: { code: string; file: string }[] = JSON.parse(noted.stdout).locale_notes;
    assert.ok(notes.some(note => note.code === "ui.locale_dynamic_key" && note.file === "status.mts"));
    rmSync(dynamic);
    const manifestPath = join(project, "manifest.json");
    const originalManifest = readFileSync(manifestPath, "utf8");
    // FSS-60: a plugin that declares no languages has none to pick; asking for one says what to write first.
    const unlocalized = JSON.parse(originalManifest);
    delete unlocalized.ui.locales;
    delete unlocalized.ui.views[0].title_text;
    delete unlocalized.name_text;
    delete unlocalized.summary_text;
    for (const permission of unlocalized.permissions ?? []) delete permission.reason_text;
    for (const { action } of unlocalized.actions) { delete action.title_text; delete action.description_text; }
    writeFileSync(manifestPath, JSON.stringify(unlocalized));
    // Keep this case free of SDK word calls so the Host gets to validate the requested language.
    writeFileSync(join(project, "index.mjs"), "export default {};\n");
    const clientSource = readFileSync(join(project, "client.mjs"), "utf8");
    rmSync(join(project, "client.mjs"));
    const noLanguages = devIn("en", "state-unlocalized");
    assert.equal(noLanguages.status, 1, noLanguages.stderr);
    const missingLanguages = JSON.parse(noLanguages.stderr);
    assert.equal(missingLanguages.code, "actions.input_invalid");
    assert.equal(missingLanguages.text_key, "workbench.plugin-development.error.no-locales");
    assert.deepEqual(missingLanguages.text_args, { requested: "en" });
    assert.equal(existsSync(join(directory, "state-unlocalized")), false);
    writeFileSync(manifestPath, originalManifest);
    writeFileSync(join(project, "client.mjs"), clientSource);
    writeFileSync(join(project, "index.mjs"), original);

    const repositorySample = join(directory, "repository-sample");
    mkdirSync(repositorySample);
    for (const file of ["index.mjs", "client.mjs", "build.mjs", "package.json", "README.md", "locales/en.json", "locales/zh.json", "locales/ja.json", "prompts/notes-helper.md", "conversations.mjs", "skills/short-note/SKILL.md"]) {
      mkdirSync(dirname(join(repositorySample, file)), { recursive: true });
      writeFileSync(join(repositorySample, file), readFileSync(join(root, "examples/plugin-sample", file)));
    }
    installPublicPackages(repositorySample);
    execFileSync(process.execPath, ["build.mjs"], { cwd: repositorySample });
    assert.deepEqual(JSON.parse(readFileSync(join(repositorySample, "manifest.json"), "utf8")), sampleManifest,
      "rebuilding with only the public SDK keeps every action declaration");
    // RAC-553 (PG-055): an author who installed only the contracts and the SDK draws with the SDK's public UI parts.
    const drawing = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import { icon, renderButton, mountPluginStage } from "@molis-ai/molis-work-plugin-sdk/ui";
      import { placeFloating } from "@molis-ai/molis-work-plugin-sdk/browser";
      import "@molis-ai/molis-work-plugin-sdk/page-globals";
      const root = { dataset: {}, setAttribute(name, value) { this[name] = value; } };
      mountPluginStage(root, { label: "Demo", dataset: "demo", body: "<p>x</p>" });
      console.log(JSON.stringify({ icon: icon("folder"), button: renderButton({ label: "Go" }),
        label: root.dataset.workSurfaceLabel, body: root.innerHTML, placed: typeof placeFloating }));`],
    { cwd: repositorySample, encoding: "utf8" });
    assert.equal(drawing.status, 0, drawing.stderr);
    const drawn = JSON.parse(drawing.stdout) as { icon: string; button: string; label: string; body: string; placed: string };
    assert.match(drawn.icon, /<use href="#icon-folder">/u);
    assert.match(drawn.button, /class="mw-btn mw-btn--primary/u);
    assert.equal(drawn.label, "Demo");
    assert.equal(drawn.body, "<p>x</p>");
    assert.equal(drawn.placed, "function");
    // FSS-62 (RAC-553): the same author reads language files, words and appearance files with the two packages alone. The spec is a minimal one
    // written inline: an author has no private design-system.
    const texts = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import { readFileSync } from "node:fs";
      import { installTextForTest, parseLocalePack, parseSkinFile, pluginTextOwner, resolveUiEnvironment, t } from "@molis-ai/molis-work-plugin-sdk/ui";
      const manifest = JSON.parse(readFileSync("manifest.json", "utf8"));
      const owner = pluginTextOwner(manifest);
      const pack = parseLocalePack(readFileSync("locales/zh.json", "utf8"), { owner, file: "locales/zh.json" });
      let before = null; try { t("notes.main.title"); } catch (error) { before = error.code; }
      const spec = { format_version: 1, id: "author-spec", revision: 1, baseline_skin: { id: "author-skin", revision: 1 }, baseline_font: { id: "author-font", revision: 1 }, groups: [], font_roles: [] };
      const skinFile = { format_version: 1, id: "author-skin", revision: 1, spec: { id: "author-spec", revision: 1 }, name: { literal: "Author" }, recommended_font: { id: "author-font", revision: 1 }, light: {}, dark: {}, shared: {}, terminal: {} };
      const skin = parseSkinFile(JSON.stringify(skinFile), spec, { file: "skin.json" });
      const environment = resolveUiEnvironment({ spec, skin: skinFile, locale: { tag: "zh", source: "explicit" } });
      const withLanguage = installTextForTest({ packs: [pack.value], locale: "zh", owners: [owner] });
      const title = t("notes.note.title", { number: 2 });
      withLanguage();
      const withoutLanguage = installTextForTest({ packs: [pack.value], locale: null, owners: [owner] });
      let none = null; try { t("notes.main.title"); } catch (error) { none = { code: error.code, key: error.message.includes("notes.main.title") }; }
      withoutLanguage();
      console.log(JSON.stringify({ pack: pack.ok, owner: pack.value.owner, before, skin: skin.ok ? true : skin.problems, locale: environment.locale.tag, title, none }));`],
    { cwd: repositorySample, encoding: "utf8" });
    assert.equal(texts.status, 0, texts.stderr);
    const exampleZh = sampleWords(repositorySample, "zh"), exampleEn = sampleWords(repositorySample, "en");
    assert.deepEqual(JSON.parse(texts.stdout), { pack: true, owner: sampleManifest.plugin_uuid, before: "ui.text_no_context", skin: true, locale: "zh",
      title: exampleZh("notes.note.title", { number: 2 }), none: { code: "ui.text_no_context", key: true } });
    // The SDK's `/ui` goes into a browser page: bundled for the browser it reaches no Node built-in module.
    const forBrowser = await build({ stdin: { contents: 'export * from "@molis-ai/molis-work-plugin-sdk/ui";', resolveDir: repositorySample, loader: "js" },
      bundle: true, write: false, format: "esm", platform: "browser", metafile: true, logLevel: "silent" });
    assert.deepEqual(Object.keys(forBrowser.metafile.inputs).filter(input => input.startsWith("node:") || !input.includes("node_modules") && input !== "<stdin>"), []);
    // FSS-69: the sample bundled into one module, with a copy of the SDK of its own, loaded from `data:` as a built-in plugin's release is: its `t` reads
    // the context the Host installed in this process (`Symbol.for`), not a variable of its copy.
    installHostUiText();
    const single = await build({ stdin: { contents: 'export { default } from "./index.mjs"; export { t } from "@molis-ai/molis-work-plugin-sdk/ui";', resolveDir: repositorySample, loader: "js" },
      bundle: true, write: false, format: "esm", platform: "node", packages: "bundle", target: "node24", logLevel: "silent" });
    const copy = await import(`data:text/javascript;base64,${Buffer.from(single.outputFiles[0]!.text).toString("base64")}`) as { default: PluginDefinition; t: typeof hostT };
    assert.notEqual(copy.t, hostT, "a copy of its own");
    assert.equal(copy.default.manifest.ui.views?.find(view => view.slot === "home")?.view_id, "glance");
    assert.equal(copy.default.manifest.presentation?.blocks?.find(block => block.id === "daily")?.capability_id, "com.example.notes.presentation.daily");
    const activation = { install_id: "bundled-example", installation_generation: "test" };
    const copyWords = registerPluginText(pluginLocaleReader(copy.default.manifest, path => existsSync(join(repositorySample, path)) ? readFileSync(join(repositorySample, path), "utf8") : null)!, { t: true, activation });
    try {
      assert.equal(runWithLocale("zh", () => runWithPluginText(activation, () => copy.t("notes.main.title"))), exampleZh("notes.main.title"));
      assert.equal(runWithLocale("en", () => runWithPluginText(activation, () => copy.t("notes.detail.reference", { id: "Tom's" }))), exampleEn("notes.detail.reference", { id: "Tom's" }));
    } finally { copyWords(); }
    assert.ok(existsSync(join(repositorySample, "node_modules/@molis-ai/molis-work-plugin-sdk/dist/page-globals.d.ts")));
    const repositoryRun = dev(join(directory, "repository-state"), repositorySample);
    assert.equal(repositoryRun.status, 0, repositoryRun.stderr);
    const repositoryResult = JSON.parse(repositoryRun.stdout);
    assert.equal(repositoryResult.installation.state, "uninstalled");
    assert.equal(repositoryResult.health.ok, true);
    assert.equal(repositoryResult.poll.ok, true);
    assert.deepEqual(repositoryResult.pages, ["workbench", "checklist", "detail", "glance"].map(surface => ({
      contribution_id: sampleManifest.ui.contributions[0], surface,
    })));

    // QRF-08: independent authors keep their plugins installed side by side: two made by `create`, here through the app's own command, and two
    // with the same source under UUIDs of their own.
    const draftsProject = join(directory, "drafts"), secondProject = join(directory, "second-results");
    const draftsId = (JSON.parse(execFileSync(process.execPath, [appCli, "plugin", "create", draftsProject, "--name", "Drafts"], { encoding: "utf8" })) as { plugin_id: string }).plugin_id;
    assert.notEqual(draftsId, generatedId);
    const secondPluginId = writeSavedResultsPlugin(secondProject, randomUUID());
    installPublicPackages(draftsProject);
    installPublicPackages(secondProject);
    const secondDefinition = await loadDevelopmentPlugin(secondProject);
    const projects = new Map([[generatedId, project], [draftsId, draftsProject], [pluginId, results], [secondPluginId, secondProject]]);
    // The plugins keep their results themselves (`services.fixedVersions`) in the Home the board is in, as a Home-less library's development run
    // does (its directory); a Host on that Home answers the reads of those bodies (C-11). It makes the Home before the board goes in.
    const resultHome = join(directory, "results-home");
    resultHost = new MolisWorkLocalHost({ homeDirectory: resultHome, completeText: null, membersWithoutCatalog: "every shipped plugin" });
    const boardPath = join(resultHome, "board.db");
    seedDemoBoard(boardPath);
    store = new LocalProjectDatabase(boardPath);
    privateDb = openPluginTestDatabase(join(directory, "private.db"));
    const privateOwner = new SqlitePluginPrivateStorage(privateDb);
    const artifacts = new ArtifactsModule({ db: store.db, appendEvent: event => store!.appendEvent(event), eventCursor: projectId => store!.eventCursor(projectId) }), processItems = new ProcessItemsModule({ db: store.db, appendEvent: event => store!.appendEvent(event), eventCursor: projectId => store!.eventCursor(projectId) });
    const ui = new UiHost();
    const actions = pluginActions(store, DEMO_PROJECT_ID);
    let registeredPublications = 0;
    const invoke = actions.client.invoke.bind(actions.client);
    actions.client.invoke = async (caller: Parameters<typeof invoke>[0], reference: Parameters<typeof invoke>[1], input: Parameters<typeof invoke>[2]) => {
      const result = await invoke(caller, reference, input);
      if (reference.capability_id === publishResult.capability_id) registeredPublications++;
      return result;
    };
    // The Host's text context and the plugin's own words, as `createPluginPlatform` gives them (§8.3): the page the Host mounts says them.
    // The fixed-version service asks the installation's record whether it still runs, as a Host's executor answers it (`record`).
    const runtimeFor = (id: string) => { const repository = new MemoryPluginRuntimeRepository(); return new PluginRuntime(repository, new PluginHostExecutor({ actions, project_id: DEMO_PROJECT_ID, actor_id: "developer",
      home: pluginHomeFor(resultHome), record: installId => repository.get(installId), partitionScope: standalonePartitionPluginScope(resultHome, DEMO_PROJECT_ID, id, id),
      artifacts, processItems, ui, privateStorageFor: (context, manifest) => privateOwner.forPlugin(context, manifest),
      localePacks: given => {
        const ownerRoot = projects.get(given.manifest.plugin_uuid)!;
        return pluginLocaleReader(given.manifest, path => existsSync(join(ownerRoot, path)) ? readFileSync(join(ownerRoot, path), "utf8") : null);
      } }), { owners: ISOLATED_OWNERS, actions }); };
    const runtime = runtimeFor(pluginId);
    const installed = runtime.install({ definition, deployment: "local" });
    const installId = installed.install.install_id, providerId = installed.install.plugin_id;
    // Installing is the one consent: it grants every permission the Manifest declares (user decision 2026-11-28), and nothing runs before start.
    assert.deepEqual([...installed.install.grants].sort(), definition.manifest.permissions.map(permission => permission.permission).sort());
    assert.equal(artifacts.query.listArtifacts(DEMO_PROJECT_ID).length, 0);
    assert.deepEqual(ui.list(), []);
    await runtime.start(installId);
    const caller: ActionCallContext = { actor_id: "developer", project_id: DEMO_PROJECT_ID, audience: "user", principal: { kind: "human", entry: "workbench" },
      permissions: definition.manifest.permissions.map(permission => permission.permission) };
    const actionDirectory = await actions.client.discover(caller);
    assert.ok([publicHealth, readResult, publishResult].every(definition => actionDirectory.some(row => row.capability_id === definition.capability_id && row.provider.provider_id === providerId && row.availability.available)));
    assert.deepEqual(await actions.client.invoke(caller, readResult, {}), { count: 0, latest: null });
    await assert.rejects(actions.client.invoke({ ...caller, actor_id: "other-user" }, publishResult, {}), { code: "actions.owner_mismatch" });
    await assert.rejects(actions.client.invoke({ ...caller, permissions: [] }, publishResult, {}), { code: "actions.forbidden" });
    // An identity named in the input is dropped before the plugin sees the call: the read is the caller's own, as without it.
    assert.deepEqual(await actions.client.invoke(caller, readResult, { actor_id: "other-user" } as never), { count: 0, latest: null });
    const mcp = createActionMcpPorts({ service: actions.client, context: () => ({ actor_id: "external-client", project_id: DEMO_PROJECT_ID, audience: "mcp", principal: { kind: "mcp_client", client_id: "external-client" }, permissions: [],
      allowed_actions: [{ ...publicHealth, provider_id: providerId }] }), serverInfo: { name: "generated-plugin", version: "1" } });
    const mcpList = await handleMcpMessage({ id: 1, method: "tools/list", params: {} }, mcp);
    assert.deepEqual((mcpList!.result as { tools: { name: string }[] }).tools.map(tool => tool.name), [actionMcpToolName(publicHealth)]);
    const mcpHealth = await handleMcpMessage({ id: 2, method: "tools/call", params: { name: actionMcpToolName(publicHealth), arguments: {} } }, mcp);
    const healthResult = mcpHealth!.result as { isError: boolean; content: { text: string }[] };
    assert.equal(healthResult.isError, false); assert.deepEqual(JSON.parse(healthResult.content[0]!.text), { ok: true, status: "connected", message: "Local sample is ready" });
    const mcpPrivate = await handleMcpMessage({ id: 3, method: "tools/call", params: { name: actionMcpToolName(publishResult), arguments: {} } }, mcp);
    assert.equal((mcpPrivate!.result as { isError: boolean }).isError, true);
    const contribution = runtime.contribution(installId)!;
    assert.ok(contribution.sources?.["local-results"]);
    const binding = { source_id: "sample", connection_id: null, credential_ref: null, has_account: false, config: {} };
    const bound = await contribution.sources["local-results"](binding);
    const first = await bound.connector_driver.poll({ cursor: null }, connectorControl());
    assert.equal(first.ok, true);
    assert.equal(first.events.length, 1);
    const line = ownerLineId(pluginId, "counter", "sample");
    const firstRecord = artifacts.query.latestArtifactVersion(DEMO_PROJECT_ID, line)!;
    assert.equal(firstRecord.version, 1);
    const reference = { version_uuid: firstRecord.version_uuid };
    assert.deepEqual(first.cursor_after, reference);
    assert.equal(artifacts.query.getArtifactVersion(DEMO_PROJECT_ID, reference)!.payload, null, "the 成果库 holds a reference to the plugin's own version");
    assert.deepEqual(keptJson(resultHome, reference.version_uuid), { title: "Local sample result", sequence: 1 });
    // The type the sample pins declares a preview of its own (artifact-positioning A1/A7): the version just published reads as text.
    const previewResult = action("results.preview");
    assert.ok((await actions.client.discover(caller)).some(row => row.capability_id === previewResult.capability_id && row.provider.provider_id === providerId && row.availability.available));
    const previewed = await actions.client.invoke(caller, previewResult, { artifact: artifacts.query.getArtifactVersion(DEMO_PROJECT_ID, reference) }) as { media_type: string; data: string };
    assert.equal(previewed.media_type, "text/markdown");
    assert.equal(previewed.data, "# Local sample result\n\nResult 1\n");
    const secondRuntime = runtimeFor(secondPluginId);
    const secondId = secondRuntime.install({ definition: secondDefinition, deployment: "local" }).install.install_id;
    await secondRuntime.start(secondId);
    const secondAction = (suffix: string) => secondDefinition.manifest.actions!.find(item => item.capability_id === secondPluginId + "." + suffix)!;
    const secondSaved = await actions.client.invoke(caller, secondAction("results.publish"), {}) as { version_uuid: string; version: number };
    const secondArtifact = artifacts.query.getArtifactVersion(DEMO_PROJECT_ID, { version_uuid: secondSaved.version_uuid })!;
    assert.equal(secondArtifact.artifact_type_id, `${secondPluginId}.result`);
    assert.equal(artifacts.query.getArtifactVersion(DEMO_PROJECT_ID, reference)!.artifact_type_id, `${pluginId}.result`);
    assert.notEqual(secondArtifact.artifact_id, line);
    assert.notEqual(secondArtifact.version_uuid, reference.version_uuid);
    assert.equal((await actions.client.invoke(caller, secondAction("results.read"), {}) as { count: number }).count, 1);
    const secondPreview = await actions.client.invoke(caller, secondAction("results.preview"), { artifact: secondArtifact }) as { data: string };
    assert.equal(secondPreview.data, "# Local sample result\n\nResult 1\n");
    await assert.rejects(actions.client.invoke(caller, previewResult, { artifact: secondArtifact }), { code: "actions.input_invalid" });
    await secondRuntime.uninstall(secondId);
    // The two generated ones: each keeps its own notes, and refuses an empty one in words of its own.
    const notesOf: Record<string, (action: "list" | "add", input: object) => Promise<{ notes: { text: string }[] }>> = {};
    for (const [id, source] of [[generatedId, project], [draftsId, draftsProject]] as const) {
      const made = await loadDevelopmentPlugin(source), madeRuntime = runtimeFor(id);
      await madeRuntime.start(madeRuntime.install({ definition: made, deployment: "local" }).install.install_id);
      const prefix = made.manifest.ui.locales!.text_prefix;
      notesOf[id] = (action, input) => actions.client.invoke(caller, { capability_id: `${prefix}.${action}` }, input) as Promise<{ notes: { text: string }[] }>;
      await assert.rejects(notesOf[id]("add", { text: "  " }), { code: "notes.note_blank", text_key: `${prefix}.error.blank` });
    }
    await notesOf[generatedId]!("add", { text: "first" });
    assert.deepEqual((await notesOf[generatedId]!("add", { text: " second  one " })).notes.map(note => note.text), ["second  one", "first"]);
    assert.deepEqual((await notesOf[draftsId]!("list", {})).notes, []);
    assert.deepEqual((await notesOf[generatedId]!("list", {})).notes.map(note => note.text), ["second  one", "first"]);
    const savedCount = async () => (await actions.client.invoke(caller, readResult, {}) as { count: number }).count;
    assert.equal(await savedCount(), 1);
    assert.equal(registeredPublications, 1, "the real connector poll invoked the registered publishing action");
    assert.deepEqual(await actions.client.invoke(caller, readResult, {}), { count: 1, latest: { ...reference, version: 1, payload: { title: "Local sample result", sequence: 1 } } });
    await runtime.reportCrash(installId);
    assert.deepEqual(ui.list(), []);
    await runtime.recover(installId);
    assert.equal(await savedCount(), 1);
    const recovered = runtime.contribution(installId)!; assert.ok(recovered.sources?.["local-results"]);
    const rebound = await recovered.sources["local-results"](binding);
    assert.equal((await rebound.connector_driver.poll({ cursor: first.cursor_after }, connectorControl())).ok, true);
    assert.equal(await savedCount(), 2);
    assert.equal(artifacts.query.listArtifactVersions(DEMO_PROJECT_ID, line).length, 2);
    const third = await actions.client.invoke(caller, publishResult, {});
    assert.deepEqual(third, { version_uuid: artifacts.query.latestArtifactVersion(DEMO_PROJECT_ID, line)!.version_uuid, version: 3, payload: { title: "Local sample result", sequence: 3 } });
    assert.equal(registeredPublications, 3); assert.equal(await savedCount(), 3);
    assert.equal(artifacts.query.listArtifactVersions(DEMO_PROJECT_ID, line).length, 3);
    await runtime.uninstall(installId);
    assert.equal((await actions.client.discover(caller)).some(row => row.provider.provider_id === providerId), false);
    await assert.rejects(actions.client.invoke(caller, publicHealth, {}), { code: "actions.missing" });
    const stopped = await handleMcpMessage({ id: 4, method: "tools/list", params: {} }, mcp);
    assert.deepEqual((stopped!.result as { tools: unknown[] }).tools, []);
    assert.deepEqual(ui.list(), []);
    assert.equal(artifacts.query.getArtifactVersion(DEMO_PROJECT_ID, reference)!.scope, "personal");
  } finally { await resultHost?.close(); privateDb?.close(); store?.close(); rmSync(directory, { recursive: true, force: true }); }
});

/** The JSON body a plugin kept for one of its versions, from the Home's asset store, by the version's UUID. */
function keptJson(home: string, versionUuid: string): unknown {
  return JSON.parse(Buffer.from(openAssetBlobStore(home).bytesSync(versionUuid)).toString("utf8"));
}
