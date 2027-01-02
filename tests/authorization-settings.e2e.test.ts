import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability as permissionCapability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { PAGES_PLUGIN_ID, pagesActions } from "@molis-ai/molis-work-plugin-pages";
import { openWork, putInput, seedWork, waitWork } from "./fixtures/assistant-send-journey.js";
import { assistantTextModel } from "./fixtures/assistant-text-model.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { openTestHome } from "./fixtures/test-home.js";
import { clientGrants } from "./fixtures/mcp-client-grants.js";
import { openPagesStore } from "./fixtures/plugin-home-stores.js";
import { shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";

const chrome = sharedGoalChrome();

test("105-1: a space's command tier saves and undoes at the Host, then follows the sandbox report", { timeout: 60_000 }, async t => {
  const f = await openTestHome(t), { project_id } = await f.createProject("Command permissions");
  const agents = ensureSystemAgentService(f.host, f.home);
  await agents.ready;
  let sandbox = true;
  const prologue = agents.agentHost.adapter("prologue");
  const originalSandbox = prologue.commandSandbox;
  prologue.commandSandbox = () => sandbox;
  t.after(() => { if (originalSandbox) prologue.commandSandbox = originalSandbox; else delete prologue.commandSandbox; });
  const allowed = () => f.host.permissions!.service.listGrantsSync({
    scopeKey: `partition:${project_id}`, subjectKey: "space:" + project_id, capabilityPrefix: permissionCapability.workspaceAuto,
  }).some(grant => grant.effect === "allow");
  const harness = await chrome.harness();
  assert.ok(harness);
  const context = await harness.context();
  t.after(() => context.close());
  const page = await context.page();
  await page.command("Page.navigate", { url: f.origin + "/settings/authorizations" });
  await page.wait("!!document.querySelector('[data-authorization-settings][data-bound]')");
  const choose = (id: string) => page.evaluate(`(() => {
    const select = document.querySelector('[data-authorization-project]');
    select.value = ${JSON.stringify(id)};
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  const auto = '[data-authorization-tier-choice="workspace-auto"]';
  const cautious = '[data-authorization-tier-choice="cautious"]';
  await choose(project_id);
  // Never chosen: efficient by default while the sandbox works (115-2), and nothing is stored for it.
  await page.wait(`!!document.querySelector('${auto}[aria-pressed=true]')`);
  assert.equal(allowed(), false);
  await page.click(cautious);
  await page.wait(`!!document.querySelector('${cautious}[aria-pressed=true]') && !document.querySelector('[data-authorization-tier-status]').hidden`);
  assert.equal(allowed(), false);
  await page.click(auto);
  await page.wait(`!!document.querySelector('${auto}[aria-pressed=true]') && !document.querySelector('[data-authorization-tier-status]').hidden`);
  assert.equal(allowed(), true);
  await page.click("[data-authorization-tier-undo]");
  await page.wait(`document.activeElement.matches('${cautious}[aria-pressed=true]')`);
  assert.equal(allowed(), false);
  await choose("");
  assert.equal(await page.evaluate("document.querySelector('[data-authorization-tier]').hidden"), true);
  sandbox = false;
  await choose(project_id);
  await page.wait(`!!document.querySelector('[data-authorization-tier-sandbox="missing"]:not([hidden])')`);
  assert.equal(await page.evaluate(`document.querySelector('${auto}').disabled`), true);
  assert.equal(await page.evaluate(`document.querySelector('${cautious}').disabled`), false);

  // 65-0 (D-28): without a sandbox the consent shows under it. The tick gives it, 「撤销」 puts it back, unticking withdraws it; with
  // the sandbox back it is gone from the page.
  const consented = () => f.host.permissions!.service.listGrantsSync({ scopeKey: "home", subjectKey: "human",
    capabilityPrefix: permissionCapability.commandsWithoutSandbox }).some(grant => grant.effect === "allow");
  const consent = "[data-authorization-tier-consent]", tick = "[data-authorization-tier-consent-check]";
  const outcome = "!document.querySelector('[data-authorization-tier-consent-status]').hidden && !document.querySelector('[data-authorization-tier-consent-mark]').hidden";
  await page.wait(`!document.querySelector('${consent}').hidden && !document.querySelector('${tick}').checked`);
  assert.equal(consented(), false);
  const words = () => page.evaluate<[string, string]>("[document.querySelector('[data-authorization-tier-consent-title]').textContent, document.querySelector('[data-authorization-tier-sandbox-hint]').textContent]");
  const asking = await words();
  await page.click(tick);
  await page.wait(`document.querySelector('${tick}').checked && ${outcome}`);
  assert.equal(consented(), true);
  const given = await words();
  assert.ok(given[0] !== asking[0] && given[1] !== asking[1], "once given, the title and the sandbox line say commands run outside a sandbox");
  // At the agreed widths in both themes the block fits without sideways scrolling (screenshots only on request).
  const shots = join(process.cwd(), ".impeccable", "qa", "review", "command-sandbox-consent");
  const saveShots = shouldSaveReviewScreenshots();
  if (saveShots) await mkdir(shots, { recursive: true });
  for (const width of [1440, 1024, 390]) for (const theme of ["light", "dark"]) {
    await page.command("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false });
    await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
    await page.wait(`getComputedStyle(document.body).colorScheme.includes(${JSON.stringify(theme)})`);
    await page.evaluate(`document.querySelector('${consent}').scrollIntoView({ block: "center" })`);
    assert.equal(await page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1"), true, `${width} ${theme}`);
    if (saveShots) {
      const shot = await page.command<{ data: string }>("Page.captureScreenshot", { format: "png" });
      await writeFile(join(shots, `allowed-${width}-${theme}.png`), Buffer.from(shot.data, "base64"));
    }
  }
  await page.command("Emulation.clearDeviceMetricsOverride", {});
  await page.command("Emulation.setEmulatedMedia", { features: [] });
  await page.click("[data-authorization-tier-consent-undo]");
  await page.wait(`!document.querySelector('${tick}').checked && document.activeElement.matches('${tick}')`);
  assert.equal(consented(), false);
  assert.deepEqual(await words(), asking);
  await page.click(tick);
  await page.wait(`document.querySelector('${tick}').checked && ${outcome}`);
  await page.click(tick);
  await page.wait(`!document.querySelector('${tick}').checked && ${outcome}`);
  assert.equal(consented(), false);
  sandbox = true;
  await choose("");
  await choose(project_id);
  await page.wait(`!!document.querySelector('[data-authorization-tier-sandbox="present"]:not([hidden])')`);
  assert.equal(await page.evaluate(`document.querySelector('${consent}').hidden`), true);
});

test("H1/APR-12: the authorization manager shows the original source, revokes the original grant, and fits at all agreed sizes", { timeout: 110_000 }, async t => {
  const f = await openTestHome(t), project = await f.createProject("Permission browser project", [builtinPluginUuid("todo")]);
  const capability = await f.web.get<{ capabilities: Array<{ capability_id: string; provider_id: string; expected: string }> }>(
    `/projects/${project.project_id}/api/assistant/capabilities`);
  const { capability_id, provider_id } = capability.capabilities.find(row => row.capability_id === "todo.items.create")!;
  // Todo runs in each space it is enabled in (batch 108), so its action is allowed for that project, not across the Home: one grant of the
  // permission service, the one row the manager lists for this client.
  await f.web.post("/api/settings/mcp/actions", { capability_id, provider_id, client_id: "runtime:browser-authorization",
    project_id: project.project_id, enabled: true });
  const { agentHost } = ensureSystemAgentService(f.host, f.home);
  await ensureSystemAgentService(f.host, f.home).mcpLibrary();
  const queue = agentHost.reviews, reviewId = "authorization-manager-browser-review";
  const review = queue.request({ reference: { owner: { kind: "agent-review", project_id: project.project_id, plugin_id: "c2496e96-71f5-4d5b-b44f-60deaf0a7557",
    install_id: "original-install" }, id: reviewId, version: "one" }, review_id: reviewId, project_id: project.project_id,
    plugin_id: "c2496e96-71f5-4d5b-b44f-60deaf0a7557", run: { session_id: "original-session", run_id: "original-run" },
    kind: "tool-operation", document: { kind: "tool-operation", tool: "fixture.note", summary_text: ["Review a note title"], fields: [] },
    requested_at: new Date().toISOString() });
  queue.registerDecisionHandler(reviewId, async (_input, commit) => commit(), { available: async () => () => true });
  await queue.respond({ review_id: reviewId, version: review.reference.version, decision: "approve", actor_id: LOCAL_PERSON_ACTOR_ID });

  for (const id of ["Awaiting response", "Withdrawn proposal", "Declined proposal"]) {
    const current = queue.request({ ...review, reference: { ...review.reference, id }, review_id: id,
      document: { kind: "tool-operation", tool: "fixture.note", summary_text: [id], fields: [] } });
    if (id === "Withdrawn proposal") queue.cancel(id, null);
    if (id === "Declined proposal") {
      queue.registerDecisionHandler(id, async (_input, commit) => commit(), { available: async () => () => true });
      await queue.respond({ review_id: id, version: current.reference.version, decision: "reject", actor_id: LOCAL_PERSON_ACTOR_ID });
    }
  }
  const harness = await chrome.harness();
  assert.ok(harness, "Chrome is required for authorization settings E2E");
  const context = await harness.context();
  t.after(() => context.close());
  const page = await context.page(), pagePath = "/settings/authorizations";
  const list = "[data-authorization-list]", rows = list + " .authorization-row";
  const reviewsDisclosure = "[data-authorization-reviews-disclosure]", reviewsBody = "[data-authorization-reviews-body]";
  const go = async (path: string) => {
    await page.evaluate("globalThis.previousAuthorizationPage = true");
    await page.command("Page.navigate", { url: f.origin + path });
    await page.wait("!globalThis.previousAuthorizationPage && document.readyState === 'complete'");
  };
  const selectProject = async () => {
    await page.evaluate(`(() => { const select = document.querySelector('[data-authorization-project]'); select.value = ${JSON.stringify(project.project_id)};
      select.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  };
  const shots = join(process.cwd(), ".impeccable", "qa", "review", "authorization-manager");
  const saveShots = shouldSaveReviewScreenshots();
  if (saveShots) await mkdir(shots, { recursive: true });
  const capture = async (name: string) => {
    assert.equal(await page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1"), true, name);
    if (!saveShots) return;
    const shot = await page.command<{ data: string }>("Page.captureScreenshot", { format: "png" });
    await writeFile(join(shots, name + ".png"), Buffer.from(shot.data, "base64"));
  };
  for (const locale of ["zh", "en", "ja"]) {
    await go(`/locale?lang=${locale}&next=${encodeURIComponent(pagePath)}`);
    await page.wait(`!!document.querySelector(${JSON.stringify(rows)})`);
    for (const width of [1440, 1024, 390]) for (const theme of ["light", "dark"]) {
      await page.command("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false });
      await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
      await page.wait(`getComputedStyle(document.body).colorScheme.includes(${JSON.stringify(theme)})`);
      assert.doesNotMatch(await page.evaluate<string>(`document.querySelector(${JSON.stringify(rows + " strong")})?.textContent ?? ""`), /^todo\.items\.create$/);
      if (width === 1440) {
        const spread = await page.evaluate<number>(`(() => {
          const visible = [...document.querySelector('.authorization-tools').children].filter(el => el.getClientRects().length > 0);
          const mids = visible.map(el => { const r = el.getBoundingClientRect(); return r.top + r.height / 2; });
          return Math.max(...mids) - Math.min(...mids);
        })()`);
        assert.ok(spread < 8, `toolbar controls sit on one row at 1440px (got delta ${spread})`);
      }
      await capture(`grants-${locale}-${width}-${theme}`);
      // Draft B: bottom expandable read-only "过去的审批" disclosure (no top tabs).
      await page.evaluate(`(() => { const d = document.querySelector(${JSON.stringify(reviewsDisclosure)}); if (!d.open) d.open = true; })()`);
      await page.wait(`!document.querySelector(${JSON.stringify(reviewsBody + "[aria-busy]")}) && document.querySelector(${JSON.stringify(reviewsBody)})?.textContent.includes('Review a note title')`);
      await selectProject();
      await page.wait(`!document.querySelector('[data-authorization-list][aria-busy]') && !document.querySelector(${JSON.stringify(reviewsBody + "[aria-busy]")}) && document.querySelector(${JSON.stringify(reviewsBody)})?.textContent.includes('Review a note title')`);
      const reviewDetailText = await page.evaluate<string>(`document.querySelector(${JSON.stringify(reviewsBody)})?.innerText ?? ""`);
      const hints = await page.evaluate<Record<string, string>>(`Object.fromEntries([...document.querySelectorAll('.up-review-row')].map(row =>
        [row.querySelector("strong").textContent, row.querySelector(".up-grant-hint").textContent]))`);
      for (const [title, key] of [["Review a note title", "workbench.agent-review.approved-pending"], ["Review a note title", "workbench.agent-review.source-person"],
        ["Awaiting response", "workbench.agent-review.pending"], ["Withdrawn proposal", "workbench.agent-review.withdrawn"],
        ["Declined proposal", "workbench.agent-review.rejected"]] as const) {
        const word = await page.evaluate<string>(`t.text(${JSON.stringify(key)})`);
        assert.ok(word && hints[title]?.includes(word), JSON.stringify({ title, locale, word, hints }));
      }
      assert.doesNotMatch(reviewDetailText, /local:person|[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/);
      await capture(`source-${locale}-${width}-${theme}`);
      await page.evaluate("(() => { const select = document.querySelector('[data-authorization-project]'); select.value = ''; select.dispatchEvent(new Event('change', { bubbles: true })); })()");
      await page.wait(`!document.querySelector('[data-authorization-list][aria-busy]') && !!document.querySelector(${JSON.stringify(rows)})`);
    }
  }

  const detach = queue.registerRefresh(async scope => {
    if (scope === project.project_id) throw new Error("Simulated review owner outage");
  });
  try {
    await selectProject();
    await page.wait(`document.querySelector(${JSON.stringify(reviewsBody + ' [role=alert]')})?.textContent === t.text("workbench.authorization.review-incomplete")`);
    assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(reviewsBody)})?.textContent.includes("Review a note title")`), false);
    assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(reviewsBody)})?.textContent.includes(t.text("workbench.authorization.review-empty"))`), false);
  } finally { detach(); }
  await page.click(reviewsBody + " button");
  await page.wait(`document.querySelector(${JSON.stringify(reviewsBody)})?.textContent.includes("Review a note title") && !document.querySelector(${JSON.stringify(reviewsBody + ' [role=alert]')})`);

  // The row's own choice gives it another answer, and the page says what it is now.
  const client = "[data-authorization-row^='[\"mcp-client\",']";
  const choose = (selector: string, value: string) => page.evaluate<string>(`(() => { const select = document.querySelector(${JSON.stringify(selector)}); select.value = ${JSON.stringify(value)};
    const name = select.closest('.up-grant').querySelector('strong').textContent; select.dispatchEvent(new Event('change', { bubbles: true })); return name; })()`);
  const told = (name: string, answer: string) => page.wait(`document.querySelector('.mw-toast.is-visible')?.textContent === t.text('workbench.authorization.answered-toast', { title: ${JSON.stringify(name)}, answer: t.text('workbench.authorization.answer-${answer}') })`);
  await told(await choose(client + " select.up-answer", "deny"), "deny");
  const stored = (await clientGrants(f.host, "runtime:browser-authorization")).filter(row => row.capability === permissionCapability.actionOf(provider_id, capability_id));
  assert.deepEqual(stored.map(row => row.effect), ["deny"], "the answer it had is replaced by this one");
  // Beside it stands what goes for a whole kind of what an AI does: changes may be let through, sending and deleting may not.
  const kinds = await page.evaluate<string[][]>("[...document.querySelectorAll('select[data-authorization-default]')].map(select => [select.dataset.authorizationDefault, ...[...select.options].map(option => option.value)])");
  assert.deepEqual(kinds, [["local_write", "", "allow", "ask", "deny"], ["external_send", "ask", "deny"], ["destructive", "ask", "deny"]]);
  await told(await choose("select[data-authorization-default=external_send]", "deny"), "deny");
  await told(await choose("select[data-authorization-default=external_send]", "ask"), "ask");
  assert.deepEqual(f.host.permissions!.service.listGrantsSync({ scopeKey: "home", subjectKey: "agents" }), [], "back to what it was, nothing is stored");

  // What already went to another plugin goes on there, so taking that permission back promises no stop.
  await f.host.permissions!.service.recordGrant({ principal: { kind: "human", entry: "workbench" }, project_id: project.project_id }, { scope: { kind: "partition", partitionId: project.project_id },
    subjectKey: "assistant", capability: permissionCapability.handWork(builtinPluginUuid("todo")), origin: "explicit_grant", effect: "allow" });
  await go(pagePath);
  const handed = `document.querySelector(${JSON.stringify("[data-authorization-row^='[\"plugin-handover\",']")})`;
  await page.wait(`!!${handed}`);
  const title = await page.evaluate<string>(`(() => { const row = ${handed}; row.querySelector('[data-authorization-revoke]').dataset.testHanded = ''; return row.querySelector('strong').textContent; })()`);
  await page.click("[data-test-handed]");
  await page.wait(`document.querySelector('.mw-toast.is-visible')?.textContent === t.text('workbench.authorization.revoked-toast-handover', { title: ${JSON.stringify(title)} })`);
});

test("decision 143: asked for every change, an AI's edit waits for the person; 「始终允许」 on its card ends the asking, and the list brings it back; several alike are one card", { timeout: 240_000 }, async t => {
  let model!: Awaited<ReturnType<typeof assistantTextModel>>;
  const browser = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, {
    chrome,
    projectPlugins: ["pages"],
    prepareHome: async home => { model = await assistantTextModel(t, home, "准备好了。"); model.finish(); },
  });
  if (!browser) return;
  const { origin, projectId, homeDirectory, click, evaluate, waitFor } = browser;
  assert.ok(projectId);
  const withPages = <T>(read: (store: ReturnType<typeof openPagesStore>) => T): T => {
    const store = openPagesStore(homeDirectory, projectId);
    try { return read(store); } finally { store.close(); }
  };
  const document = withPages(store => store.create({ title: "权限测试文档" })), written = () => JSON.stringify(withPages(store => store.get(document.id)).body);
  const projectPath = `/projects/${projectId}/`, settings = `/settings/authorizations?project=${encodeURIComponent(projectId)}`;
  const go = (path: string) => browser.navigate(() => browser.command("Page.navigate", { url: origin + path }, browser.sessionId));
  const answer = async (selector: string, value: string) => {
    await go(settings);
    await waitFor(`!!document.querySelector(${JSON.stringify(selector)})`);
    await evaluate(`(() => { const select = document.querySelector(${JSON.stringify(selector)}); select.value = ${JSON.stringify(value)}; select.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await waitFor("!!document.querySelector('.mw-toast.is-visible')");
  };
  const action = { capability_id: pagesActions.update.capability_id, provider_id: PAGES_PLUGIN_ID };
  let workId = "";
  const send = async (text: string, markdown: string | string[], tool: "change" | "direct" = "change") => {
    await go(projectPath);
    await openWork(browser, workId);
    const [first, ...more] = [markdown].flat().map(one => ({ id: document.id, markdown: one }));
    if (tool === "direct") model.direct(action, first!); else model.change(action, first!, ...more);
    await putInput(browser, text);
    await click("[data-assistant-composer] [data-composer-send]");
  };
  const settled = () => waitWork(browser, workId, view => view.work.state === "completed" && view.reviews.length === 0);
  const approve = "[data-review] [data-assistant-decision=approve]";

  await browser.setViewport(1440, 960);
  await go(`/locale?lang=zh&next=${encodeURIComponent(projectPath)}`);
  workId = await seedWork(browser, "整理项目文档");
  // An edit that can be taken back runs without a card.
  await send("改一下正文", "不用问就改好", "direct");
  await settled();
  assert.match(written(), /不用问就改好/u);

  await answer("select[data-authorization-default=local_write]", "ask");
  await send("再改一次", "先问再改");
  await waitFor(`!!document.querySelector(${JSON.stringify(approve)})`, 15_000);
  assert.doesNotMatch(written(), /先问再改/u, "nothing is written before the person answers");
  await click(approve + "[data-assistant-remember=permanent]");
  await settled();
  assert.match(written(), /先问再改/u);
  await send("接着改", "以后都行");
  await settled();
  assert.match(written(), /以后都行/u, "what is always allowed is not asked again, though every other change is");

  const row = "[data-authorization-row^='[\"action\",'][data-answer=allow] select.up-answer";
  await answer(row, "ask");
  await send("又改一次", "又要先问");
  await waitFor(`!!document.querySelector(${JSON.stringify(approve)})`, 15_000);
  await click("[data-review] [data-assistant-decision=reject]");
  await settled();
  assert.doesNotMatch(written(), /又要先问/u);

  // The same change asked for three times in one reply is one card with a tick for each, answered once.
  await send("一起改三处", ["合在一起甲", "合在一起乙", "合在一起丙"]);
  const item = "[data-review] .assistant-review-group > li";
  await waitFor(`document.querySelectorAll(${JSON.stringify(item)}).length === 3`, 15_000);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll(${JSON.stringify(item + " .assistant-review-group__name")})].map(name => name.textContent)`), ["合在一起甲", "合在一起乙", "合在一起丙"]);
  await click(item + ":nth-child(3) input");
  await click("[data-review] .assistant-card-actions button");
  await settled();
  assert.match(written(), /合在一起乙/u);
  assert.doesNotMatch(written(), /合在一起丙/u, "what was taken out is not done");
});
