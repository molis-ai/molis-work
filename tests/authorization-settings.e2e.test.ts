import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { agentDelegationActions, type AuthorizationDetail } from "@molis-ai/molis-work-contracts/services/agent-host";
import { capability as permissionCapability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { TODO_PLUGIN_ID } from "@molis-ai/molis-work-plugin-todo";
import { PAGES_PLUGIN_ID, pagesActions } from "@molis-ai/molis-work-plugin-pages";
import { openWork, putInput, seedWork, waitWork } from "./fixtures/assistant-send-journey.js";
import { assistantTextModel } from "./fixtures/assistant-text-model.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { largeDelegation } from "./fixtures/large-delegation.js";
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

  const revoked = await page.evaluate<string>(`document.querySelector('${rows} [data-authorization-revoke]').closest('.authorization-row').querySelector('strong').textContent`);
  await page.click(rows + " [data-authorization-revoke]");
  await page.wait(`document.querySelector('.mw-toast.is-visible')?.textContent === t.text('workbench.authorization.revoked-toast', { title: ${JSON.stringify(revoked)} })`);
  const stored = (await clientGrants(f.host, "runtime:browser-authorization")).filter(row => row.capability === permissionCapability.mcpAction(provider_id, capability_id));
  assert.deepEqual(stored.map(row => row.effect), ["deny"], "the original grant is replaced by an off decision");

  // What already went to another plugin goes on there, so taking that permission back promises no stop.
  await f.host.permissions!.service.recordGrant({ principal: { kind: "human", entry: "workbench" }, project_id: project.project_id }, { scope: { kind: "partition", partitionId: project.project_id },
    subjectKey: "assistant", capability: permissionCapability.handWork(builtinPluginUuid("todo")), origin: "explicit_grant", effect: "allow" });
  await go(pagePath);
  const handed = `[...document.querySelectorAll(${JSON.stringify(rows)})].find(row => row.querySelector('[data-authorization-revoke]') && row.querySelector('strong').textContent !== ${JSON.stringify(revoked)})`;
  await page.wait(`!!${handed}`);
  const title = await page.evaluate<string>(`(() => { const row = ${handed}; row.querySelector('[data-authorization-revoke]').dataset.testHanded = ''; return row.querySelector('strong').textContent; })()`);
  await page.click("[data-test-handed]");
  await page.wait(`document.querySelector('.mw-toast.is-visible')?.textContent === t.text('workbench.authorization.revoked-toast-handover', { title: ${JSON.stringify(title)} })`);
});

test("H1/APR-11: choose Pages permissions, narrow them in the manager, and revoke the remaining scope", { timeout: 240_000 }, async t => {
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
  const { document, folder } = withPages(store => ({
    document: store.create({ title: "权限测试文档" }),
    folder: store.createFolder({ title: "原计划移入的目录" }),
  }));
  const current = () => withPages(store => store.get(document.id));
  const projectPath = `/projects/${projectId}/`;
  const go = (path: string) => browser.navigate(() => browser.command("Page.navigate", { url: origin + path }, browser.sessionId));
  await browser.setViewport(1440, 960);
  await go(`/locale?lang=zh&next=${encodeURIComponent(projectPath)}`);
  const workId = await seedWork(browser, "按有限权限整理项目文档");
  await openWork(browser, workId);
  const action = { capability_id: pagesActions.update.capability_id, provider_id: PAGES_PLUGIN_ID };
  const send = async (text: string, fields: Record<string, unknown>) => {
    model.change(action, { id: document.id, ...fields });
    await putInput(browser, text);
    await click("[data-assistant-composer] [data-composer-send]");
  };
  const reject = async () => {
    await waitFor("!!document.querySelector('[data-review] [data-assistant-decision=reject]')");
    await click("[data-review] [data-assistant-decision=reject]");
    await waitWork(browser, workId, view => view.work.state === "completed" && view.reviews.length === 0);
  };

  await send("修改正文并移到目录", { markdown: "原提案保持待审", folder_id: folder.id });
  const choose = "[data-review] [data-assistant-permission-open]";
  await waitFor(`!!document.querySelector(${JSON.stringify(choose)})`, 15_000);
  await click(choose);
  const chooser = "[data-assistant-permission-dialog]";
  await waitFor(`document.querySelector('${chooser}').open && (!document.querySelector('${chooser} [data-permission-status]').textContent || !document.querySelector('${chooser} [data-permission-error]').hidden)`);
  const chosen = await evaluate<{ operations: number; message: string }>(`(() => { const dialog=document.querySelector('${chooser}');
    return { operations:dialog.querySelectorAll('[data-permission-scope] input:checked').length, message:dialog.innerText }; })()`);
  assert.equal(chosen.operations, 2, chosen.message);
  const presented = await evaluate<string>(`document.querySelector('${chooser} [data-permission-scope]').textContent`);
  assert.match(presented, /编辑文档/);
  assert.match(presented, /移动文档/);
  assert.match(presented, /权限测试文档/);
  assert.match(presented, /原计划移入的目录/);
  await click(chooser + " [data-permission-save]");
  await waitFor(`document.querySelector('${chooser} [data-permission-status]').textContent.includes('权限已保存')`);
  await click(chooser + " [data-dialog-close]");
  await waitWork(browser, workId, view => view.reviews.length === 0 && view.work.state !== "waiting-review");
  assert.deepEqual(current(), document, "saving future scope leaves the pending proposal unapplied");

  const detail = "[data-authorization-detail]", row = "[data-authorization-list] [data-authorization-row^='[\"work-delegation\",']";
  const operationCheckboxes = detail + " .authorization-operation > label > input";
  const labels = () => evaluate<string[]>(`[...document.querySelectorAll(${JSON.stringify(operationCheckboxes)})].map(input => input.labels[0].textContent.trim())`);
  const openManager = async (language?: "zh" | "en") => {
    const path = `/settings/authorizations?project=${encodeURIComponent(projectId)}`;
    await go(language ? `/locale?lang=${language}&next=${encodeURIComponent(path)}` : path);
    await waitFor(`!!document.querySelector(${JSON.stringify(row)})`);
    assert.equal(await evaluate("document.querySelector('[data-authorization-project]')?.value"), projectId);
    await click(row + " .up-grant-actions button:first-of-type");
  };
  await openManager("en");
  await waitFor(`document.querySelectorAll('${operationCheckboxes}').length === 2`);
  assert.deepEqual(await labels(), ["Edit documents", "Move documents"]);
  assert.doesNotMatch(await evaluate<string>(`document.querySelector('${detail}')?.innerText ?? ""`), /助理|local:person|[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/);
  await openManager("zh");
  await waitFor(`document.querySelectorAll('${operationCheckboxes}').length === 2`);
  assert.deepEqual(await labels(), ["编辑文档", "移动文档"]);
  const narrow = detail + " .authorization-actions > button:first-of-type";
  assert.equal(await evaluate(`document.querySelector('${narrow}').disabled`), true);
  await click(detail + " .authorization-operation:nth-of-type(2) > label > input");
  assert.equal(await evaluate(`document.querySelector('${narrow}').disabled`), false);
  assert.equal(await evaluate(`document.querySelector('${narrow}').textContent`), "保存缩小后的范围");
  await click(narrow);
  await waitFor(`document.querySelector('${detail} [data-authorization-status]').textContent.includes('权限已更新')`);
  await openManager();
  await waitFor(`document.querySelectorAll('${operationCheckboxes}').length === 1`);
  assert.deepEqual(await labels(), ["编辑文档"]);

  await go(projectPath);
  await openWork(browser, workId);
  await send("只编辑原文稿的正文", { markdown: "收窄后仍可编辑" });
  await waitWork(browser, workId, view => view.work.state === "completed" && current().version === document.version + 1);
  const edited = current();
  assert.match(JSON.stringify(edited.body), /收窄后仍可编辑/);
  assert.equal(edited.folder_id, document.folder_id);
  await send("移到原计划的目录", { folder_id: folder.id });
  await waitFor("!!document.querySelector('[data-review] [data-assistant-decision=approve]')", 15_000);
  assert.deepEqual(current(), edited, "the removed move operation remains pending");
  await reject();
  assert.deepEqual(current(), edited);

  await openManager();
  await waitFor(`document.querySelectorAll('${operationCheckboxes}').length === 1`);
  await click(row + " [data-authorization-revoke]");
  await waitFor(`document.querySelector(${JSON.stringify(row)})?.textContent.includes('已撤销')`);
  await go(projectPath);
  await openWork(browser, workId);
  await send("再次编辑正文", { markdown: "撤销后必须先审批" });
  await waitFor("!!document.querySelector('[data-review] [data-assistant-decision=approve]')", 15_000);
  assert.deepEqual(current(), edited, "the revoked edit cannot write before a new decision");
  await reject();
  assert.deepEqual(current(), edited);
});

test("H4: a large grant pages every scope, operation, target and ID and keeps edits made on different pages", async t => {
  const { f, project, ids, original, client, grant } = await largeDelegation(t);
  await client.invoke(agentDelegationActions.grant, grant);
  const harness = await chrome.harness();
  assert.ok(harness);
  const context = await harness.context();
  t.after(() => context.close());
  const page = await context.page();
  await page.command("Page.navigate", { url: f.origin + "/settings/authorizations?project=" + project.project_id });
  const row = "[data-authorization-row^='[\"work-delegation\",']";
  await page.click(row + " .up-grant-actions button:first-of-type");
  const detail = "[data-authorization-detail]", scopes = detail + " .authorization-scope > .authorization-pages";
  const exact = scopes + " .authorization-candidate:first-child details";
  await page.wait(`!!document.querySelector('${exact} pre')`);
  assert.equal(await page.evaluate(`document.querySelector('${exact}').open`), false);
  await page.click(exact + " summary");
  assert.equal(await page.evaluate(`document.querySelector('${exact} pre').innerText`), JSON.stringify(original));

  async function lastPage(pager: string) {
    const next = pager + " > .authorization-actions > button:last-child";
    assert.equal(await page.evaluate(`document.querySelector('${next}').disabled`), false);
    const status = pager + " > .authorization-actions > [role=status]";
    while (await page.evaluate(`!document.querySelector('${next}').disabled`)) {
      const before = await page.evaluate(`document.querySelector('${status}').textContent`);
      await page.click(next);
      assert.notEqual(await page.evaluate(`document.querySelector('${status}').textContent`), before);
    }
  }
  await lastPage(scopes);
  const ops = scopes + " .authorization-candidate:last-child > .authorization-pages";
  await page.click(ops + " .authorization-operation:first-child > label input");
  await lastPage(ops);
  const targets = ops + " .authorization-operation:last-child > .authorization-targets > .authorization-pages";
  await lastPage(targets);
  const values = targets + " fieldset:last-child > .authorization-pages";
  await lastPage(values);
  await page.click(values + " details summary");
  assert.equal(await page.evaluate(`document.querySelector('${values} code').innerText`), ids.at(-1));
  await page.click(values + " input");
  await page.click(detail + " > .authorization-actions button");
  await page.wait(`Boolean(document.querySelector('${detail} [data-authorization-status]')?.textContent)`);
  const [owner, id] = await page.evaluate<[string, string]>(`JSON.parse(document.querySelector(${JSON.stringify(row)}).dataset.authorizationRow)`);
  const params = new URLSearchParams({ project: project.project_id, owner, id });
  const saved = await page.evaluate<AuthorizationDetail>(`molisWorkRequest(${JSON.stringify("/api/settings/authorizations?" + params)})`);
  assert.ok(saved.candidates);
  assert.equal(saved.candidates.length, 25);
  assert.equal(saved.candidates[0]?.exact_parameters, JSON.stringify(original));
  const kept = saved.candidates.at(-1)?.operations;
  assert.deepEqual(kept?.map(op => op.key), Array.from({ length: 24 }, (_, i) => "edit" + (i + 1)));
  assert.deepEqual(kept?.at(-1)?.targets.at(-1)?.values.map(value => value.id), ids.slice(0, -1));
});

test("H4: the live Assistant card folds and expands the exact long parameters before saving", async t => {
  let model!: Awaited<ReturnType<typeof assistantTextModel>>;
  const browser = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, {
    chrome, projectPlugins: ["todo"],
    prepareHome: async home => { model = await assistantTextModel(t, home, "Ready."); model.finish(); },
  });
  assert.ok(browser);
  await browser.navigate(() => browser.command("Page.navigate", { url: browser.origin + "/projects/" + browser.projectId + "/" }, browser.sessionId));
  const workId = await seedWork(browser, "Prepare the note");
  await openWork(browser, workId);
  const input = { notes: "Read every line <note> 日本語\n".repeat(550) + "END", title: "Meeting notes" };
  model.change({ capability_id: "todo.items.create", provider_id: TODO_PLUGIN_ID }, input);
  await putInput(browser, "Create the long note");
  await browser.click("[data-assistant-composer] [data-composer-send]");
  await browser.waitFor("!!document.querySelector('[data-review] [data-assistant-permission-open]')");
  await browser.click("[data-review] [data-assistant-permission-open]");
  const dialog = "[data-assistant-permission-dialog]", details = dialog + " [data-permission-scope] details";
  await browser.waitFor(`!!document.querySelector('${details} pre')`);
  assert.equal(await browser.evaluate(`document.querySelector('${details}').open`), false);
  await browser.click(details + " summary");
  assert.equal(await browser.evaluate(`document.querySelector('${details} pre').innerText`), JSON.stringify(input));
  await browser.click(dialog + " [data-permission-save]");
  await waitWork(browser, workId, view => view.reviews.length === 0 && view.work.state !== "waiting-review");
});
