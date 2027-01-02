import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { CODING_PLUGIN_ID } from "@molis-ai/molis-work-plugin-coding";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { asideReply } from "./fixtures/background-calls.js";
import { CODING_OPEN } from "./fixtures/coding-composer.js";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { cardBroke, cardStands } from "./fixtures/review-card.js";
import { shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";

// 115-2: the platform's network menu on the place Coding keeps in a conversation's header, and the card's choice for the same command on
// another file. The menu is the shell's: the framed page never holds a switch, a rule or what they answer.
test("115-2: the network menu switches a conversation and its project off, lists the lasting commands and takes one back", { timeout: 240_000 }, async t => {
  // The round writes a file, which needs nobody, and then asks about its command.
  const steps = [{ name: "write", input: { path: "notes.md", text: "Seats are checked.\n" } }, { name: "run-command", input: { executable: "node", argv: ["--test", "tests/signup.test.js"] } }];
  const home = await codingProductHost(t, request => {
    const aside = asideReply(JSON.stringify(request));
    if (aside) return cogniaModelResponse(aside);
    const step = steps.shift();
    return step ? cogniaScriptedResponse(step) : cogniaModelResponse("The seat check passes.");
  }, { memoryExtractAside: true });
  const project = home.project.project_id, api = "/api/plugins/" + CODING_PLUGIN_ID, service = home.host.permissions!.service;
  const person = { principal: { kind: "human" as const, entry: "workbench" as const }, project_id: project };
  await mkdir(join(home.directory, "tests"), { recursive: true });
  await writeFile(join(home.directory, "tests/signup.test.js"), "import test from 'node:test'; test('seats', () => {});\n");
  const { session } = await home.web.post<{ session: { session_id: string } }>("/projects/" + project + api + "/sessions", { title: "Session picker" });
  const started = await home.call<{ run: { ref: AgentRunRef } }>(project, api + "/sessions/" + session.session_id + "/runs", {
    task: "Check the signup page.", intent: "execute", workspace_id: home.workspaceId, provider_id: "fixture", model_id: "fixture-model" });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const run = started.body.run.ref, adapter = ensureSystemAgentService(home.host, home.home).agentHost.adapter("prologue");
  const talk = { runtime_id: "prologue", session_id: run.session_id };

  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    const shot = async (name: string) => {
      if (!shouldSaveReviewScreenshots()) return;
      for (const theme of ["dark", "light"]) {
        await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }, { name: "prefers-color-scheme", value: theme }] });
        await page.wait(`getComputedStyle(document.body).colorScheme.includes(${JSON.stringify(theme)})`);
        await page.screenshot(join(process.env.MOLIS_WORK_SHOTS ?? ".impeccable/qa/review", `115-2-${name}-${theme}.png`));
      }
    };
    await page.viewport(1440, 900);
    await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    const host = { sessionId: page.sessionId, command: browser.command.bind(browser), on: browser.on.bind(browser), evaluate: <T = unknown>(expression: string) => page.evaluate<T>(expression) };
    const frame = await pluginFrameBrowser(t, host, CODING_PLUGIN_ID);
    const lang = process.env.MOLIS_WORK_SHOT_LANG ?? "en";
    await page.command("Page.navigate", { url: home.origin + `/locale?lang=${lang}&next=` + encodeURIComponent("/projects/" + project + "/?openPlugin=" + CODING_PLUGIN_ID) });
    const link = '[data-coding-session="' + session.session_id + '"]';
    await frame.waitFor(`document.querySelector(${JSON.stringify(link)})?.checkVisibility()`, 90_000);
    // The round's clock stands still here: it writes in the conversation each second, which brought a card cut off at its foot into view a moment late.
    await frame.evaluate(`(() => { const words = Object.getOwnPropertyDescriptor(Node.prototype, "textContent");
      Object.defineProperty(Node.prototype, "textContent", { ...words, set(value) { if (!(this instanceof Element && this.hasAttribute("data-coding-elapsed"))) words.set.call(this, value); } }); })()`);
    await frame.click(link);
    await page.wait(CODING_OPEN, { timeoutMs: 30_000 });

    // The command waits for the person. Inside a working sandbox its card offers the same command on another file of the folder.
    const approve = "[data-deck-card] [data-deck-choice=approve]", waiting = `document.querySelector('${approve}')?.closest("[data-agent-review-item]")`;
    await page.wait(`!!${waiting}`, { timeoutMs: 30_000 });
    // The conversation makes room for it and goes along, so its foot is above the bar without anything else being drawn.
    await page.wait(`(() => { const card = ${waiting}, at = card?.getBoundingClientRect();
      return Boolean(card) && card.contains(document.elementFromPoint(at.x + at.width / 2, at.bottom - 6)) && card.contains(document.elementFromPoint(at.x + at.width / 2, at.top + 6)); })()`);
    assert.equal(await page.evaluate(`${waiting}.closest("[data-host-review-slot]").querySelectorAll("[data-agent-review-item]").length`), 1, "what the round has done already does not stand under the card that waits");
    await cardStands(page, approve);
    if (process.platform === "darwin") {
      const choice = "[data-deck-card] [data-deck-choice=files]";
      assert.match(await page.evaluate<string>(`document.querySelector('${choice}').textContent`), /tests\/.*\.test\.js|\.test\.js.*tests\//);
      await shot("card");
      await page.click(choice);
    } else {
      // One press on the whole card is the decision here too, among all that Coding draws around it (S-47).
      await page.click(approve);
      await page.wait(`document.querySelector('[data-page-dialog=confirm][open]') || !document.querySelector('${approve}')?.checkVisibility()`, { timeoutMs: 30_000 });
      if (await page.evaluate("document.querySelector('[data-page-dialog=confirm][open]') !== null")) assert.fail(`one press on the whole card is the decision: ${await cardBroke(page)}`);
      await service.recordGrant(person, { scope: { kind: "partition", partitionId: project }, subjectKey: "plugin:" + CODING_PLUGIN_ID, capability: "exec:cmd:files:fixture", origin: "explicit_grant", source: "approval_card",
      coverage: { kind: "command", command: "node", args: ["--test", "tests/signup.test.js"], cwd: home.directory, file: { argument: 1, directory: "tests", suffix: ".test.js" } } });
    }
    if (process.platform === "darwin") {
      // This answer allows more than the one command its card shows, so the shell asks once more in its own dialog (S-47).
      await page.click("[data-page-dialog=confirm] [type=submit]");
      assert.equal((await home.ended(run)).phase, "completed");
    }

    const button = "[data-agent-network-button] button", menu = ".agent-network__menu", open = `document.querySelector('${menu}').matches(':popover-open')`;
    await page.wait(`document.querySelector('${button}')?.checkVisibility({ visibilityProperty: true })`, { timeoutMs: 30_000 });
    assert.equal(await frame.evaluate("document.querySelector('[data-coding-network]').childElementCount"), 0, "the page holds only the empty place");
    const label = () => page.evaluate<string>(`document.querySelector('${button}').textContent.trim()`);
    await page.wait("!!document.querySelector('[data-agent-network-switch=task]:not(:disabled)')");
    const online = await label();
    await shot("header");
    await page.click(button);
    await page.wait(`${open} && !!document.querySelector('[data-agent-network-switch=task]:not(:disabled)')`);
    await shot("menu");
    const checked = (name: string) => page.evaluate<boolean>(`document.querySelector('[data-agent-network-switch=${name}]').checked`);
    assert.deepEqual([await checked("project"), await checked("task")], [false, false]);

    // Two grant notifications arrive while the task's change is still in flight. The menu should read once, after the write.
    await page.evaluate(`(() => {
      const send = window.fetch;
      window.networkChanges = [];
      window.restoreNetwork = () => { window.fetch = send; };
      window.fetch = async (url, init) => {
        if (!String(url).includes('/api/agent/network')) return send(url, init);
        if (!init?.body) { window.networkChanges.push('read'); return send(url, init); }
        window.networkChanges.push('write');
        window.dispatchEvent(new CustomEvent('molis:authorization-changed'));
        window.dispatchEvent(new CustomEvent('molis:authorization-changed'));
        const response = await send(url, init);
        window.networkChanges.push('saved');
        return response;
      };
      document.querySelector('[data-agent-network-switch=task]').click();
    })()`);
    await page.wait("window.networkChanges.includes('read') && window.networkChanges.includes('saved')");
    assert.deepEqual(await page.evaluate("window.networkChanges"), ["write", "saved", "read"]);
    await page.wait(`document.querySelector('${button}').hasAttribute('data-offline') && document.querySelector('[data-agent-network-body]').getAttribute('aria-busy') === 'false'`);
    await page.evaluate("window.restoreNetwork()");
    assert.equal((await adapter.conversation!.read(talk)).network, "off");
    assert.equal(service.agentNetworkOpen(project), true, "the project's switch is its own");
    const offline = await label();
    assert.notEqual(offline, online);
    await shot("offline");
    await page.evaluate("document.querySelector('[data-agent-network-switch=project]').click()");
    await page.wait("document.querySelector('[data-agent-network-switch=project]').checked && document.querySelector('[data-agent-network-body]').getAttribute('aria-busy') === 'false'");
    assert.equal(service.agentNetworkOpen(project), false);
    for (const name of ["project", "task"]) {
      await page.evaluate(`document.querySelector('[data-agent-network-switch=${name}]').click()`);
      await page.wait(`!document.querySelector('[data-agent-network-switch=${name}]').checked && document.querySelector('[data-agent-network-body]').getAttribute('aria-busy') === 'false'`);
    }
    assert.deepEqual([service.agentNetworkOpen(project), (await adapter.conversation!.read(talk)).network, await label()], [true, "on", online]);

    await page.click("[data-agent-network-rules]");
    await page.wait("!!document.querySelector('.agent-network__rule')");
    assert.equal(await page.evaluate("document.querySelector('.agent-network__rule code').textContent"), "node --test tests/*.test.js");
    await shot("rules");
    await page.click("[data-agent-network-revoke]");
    await page.wait("!document.querySelector('.agent-network__rule') && document.querySelector('[data-agent-network-body]').getAttribute('aria-busy') === 'false'");
    assert.deepEqual(service.listGrantsSync({ capabilityPrefix: "exec:cmd:", effect: "allow" }), []);
    await shot("rules-empty");
    for (const type of ["rawKeyDown", "keyUp"]) await page.command("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await page.wait(`!${open} && document.activeElement === document.querySelector('${button}')`);

    // Narrow: the button keeps its place in the header and the menu stays inside the window.
    await page.viewport(390, 800);
    await page.wait(`(() => { const r = document.querySelector('${button}').getBoundingClientRect(); return r.width > 0 && r.left >= 0 && r.right <= innerWidth && document.querySelector('${button}').checkVisibility({ visibilityProperty: true }); })()`);
    await page.click(button);
    await page.wait(`${open} && !!document.querySelector('[data-agent-network-switch=project]')`);
    assert.equal(await page.evaluate(`(() => { const r = document.querySelector('${menu}').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; })()`), true);
    await shot("narrow");

    // A failed refresh cannot leave the last answer on the button or present switches from that answer.
    await page.command("Network.enable");
    await page.command("Network.setBlockedURLs", { urls: ["*/api/agent/network*"] });
    await page.evaluate("window.dispatchEvent(new CustomEvent('molis:authorization-changed'))");
    await page.wait("!!document.querySelector('[data-agent-network-retry]')");
    assert.notEqual(await label(), online);
    assert.notEqual(await label(), offline);
    assert.equal(await page.evaluate("document.querySelectorAll('[data-agent-network-switch]').length"), 0);
    await shot("unavailable");
    await page.command("Network.setBlockedURLs", { urls: [] });
    await page.click("[data-agent-network-retry]");
    await page.wait("!!document.querySelector('[data-agent-network-switch=task]:not(:disabled)')");
    assert.equal(await label(), online);
    assert.deepEqual([await checked("project"), await checked("task")], [false, false]);

    // Taking the rule back stops the turns that used it, not what the page was reading: a command rule is no grant of the plugin's page.
    assert.deepEqual(await page.evaluate("performance.getEntriesByType('resource').filter(entry => entry.responseStatus === 403).map(entry => entry.name.replace(location.origin, ''))"), []);
  } finally { await browser.close(); }
});
