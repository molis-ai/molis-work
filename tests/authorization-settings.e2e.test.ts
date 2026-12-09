import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ensureSystemAgentService, readMcpToolPreference } from "@molis-ai/molis-work-app-local-host";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability as permissionCapability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { PAGES_PLUGIN_ID, pagesActions } from "@molis-ai/molis-work-plugin-pages";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { openWork, putInput, seedWork, waitWork } from "./fixtures/assistant-send-journey.js";
import { assistantTextModel } from "./fixtures/assistant-text-model.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { createPackageProject, openTestHome } from "./fixtures/test-home.js";
import { signedPackage, PACKAGE_PLUGIN_ID } from "./fixtures/code-package.js";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { openPagesStore } from "./fixtures/plugin-home-stores.js";

test("H1/APR-12: the authorization manager shows the original source, revokes the original grant, and fits at all agreed sizes", { timeout: 110_000 }, async t => {
  const f = await openTestHome(t), project = await f.createProject("Permission browser project", ["todo"]);
  const capability = await f.web.get<{ capabilities: Array<{ capability_id: string; version: number; provider_id: string; expected: string }> }>(
    `/projects/${project.project_id}/api/assistant/capabilities`);
  const { capability_id, version, provider_id } = capability.capabilities.find(row => row.capability_id === "todo.items.create")!;
  // Todo runs in each space it is enabled in (batch 108), so its action is granted for that project, not across the Home.
  await f.web.post("/api/settings/mcp/actions", { capability_id, version, provider_id, client_id: "runtime:browser-authorization",
    project_id: project.project_id, enabled: true, expected: { expected_absent: true } });
  const { agentHost } = ensureSystemAgentService(f.host, f.home);
  await ensureSystemAgentService(f.host, f.home).mcpLibrary();
  const queue = agentHost.reviews, reviewId = "authorization-manager-browser-review";
  const review = queue.request({ reference: { owner: { kind: "agent-review", project_id: project.project_id, plugin_id: "c2496e96-71f5-4d5b-b44f-60deaf0a7557",
    install_id: "original-install" }, id: reviewId, version: "one" }, review_id: reviewId, project_id: project.project_id,
    plugin_id: "c2496e96-71f5-4d5b-b44f-60deaf0a7557", run: { session_id: "original-session", run_id: "original-run" },
    kind: "tool-operation", document: { kind: "tool-operation", tool: "fixture.note", summary: "Review a note title", fields: [] },
    requested_at: new Date().toISOString() });
  queue.registerDecisionHandler(reviewId, async (_input, commit) => commit(), async () => () => true);
  await queue.respond({ review_id: reviewId, version: review.reference.version, decision: "approve", actor_id: LOCAL_PERSON_ACTOR_ID });

  const profile = join(f.home, "authorization-browser"); await mkdir(profile);
  const browser = await ChromeHarness.start(profile, { executable: requiredHeadlessTestBrowser() });
  t.after(() => browser.close());
  const page = await browser.page(), pagePath = "/settings/authorizations";
  const list = "[data-authorization-list]", detail = "[data-authorization-detail]", rows = list + " .authorization-row";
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
  await mkdir(shots, { recursive: true });
  const capture = async (name: string) => {
    assert.equal(await page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1"), true, name);
    const shot = await page.command<{ data: string }>("Page.captureScreenshot", { format: "png" });
    await writeFile(join(shots, name + ".png"), Buffer.from(shot.data, "base64"));
  };
  for (const locale of ["zh", "en"]) {
    await go(`/locale?lang=${locale}&next=${encodeURIComponent(pagePath)}`);
    await page.wait(`!!document.querySelector(${JSON.stringify(rows)})`);
    for (const width of [1440, 1024, 390]) for (const theme of ["light", "dark"]) {
      await page.command("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false });
      await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
      await page.wait(`getComputedStyle(document.body).colorScheme.includes(${JSON.stringify(theme)})`);
      await page.click(rows);
      await page.wait(`!!document.querySelector(${JSON.stringify(detail + " h2")})`);
      assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(rows)})?.getAttribute("aria-current")`), "true");
      assert.equal(await page.evaluate("document.querySelectorAll('.authorization-tools [data-mw-select-picker]').length"), 3);
      assert.doesNotMatch(await page.evaluate<string>(`document.querySelector(${JSON.stringify(rows + " strong")})?.textContent ?? ""`), /^todo\.items\.create$/);
      if (width === 1440) {
        const spread = await page.evaluate<number>(`(() => {
          const visible = [...document.querySelector('.authorization-tools').children].filter(el => el.getClientRects().length > 0);
          const mids = visible.map(el => { const r = el.getBoundingClientRect(); return r.top + r.height / 2; });
          return Math.max(...mids) - Math.min(...mids);
        })()`);
        assert.ok(spread < 8, `toolbar controls sit on one row at 1440px (got delta ${spread})`);
      }
      if (width === 390) assert.equal(await page.evaluate(`document.activeElement.matches(${JSON.stringify(detail)})`), true);
      await capture(`grants-${locale}-${width}-${theme}`);
      await page.click('[data-authorization-view="reviews"]');
      assert.equal(await page.evaluate("document.querySelector('.authorization-owner-select')?.getClientRects().length ?? 0"), 0);
      await page.wait(`!document.querySelector('[data-authorization-list][aria-busy]') && document.querySelector(${JSON.stringify(list)})?.textContent.includes('Review a note title')`);
      await selectProject();
      await page.wait(`!document.querySelector('[data-authorization-list][aria-busy]') && document.querySelector(${JSON.stringify(list)})?.textContent.includes('Review a note title')`);
      await page.click(rows);
      const reviewDetailText = await page.evaluate<string>(`document.querySelector(${JSON.stringify(detail)})?.innerText ?? ""`);
      assert.match(reviewDetailText, locale === "en" ? /person|human/i : /本人|人工/);
      assert.doesNotMatch(reviewDetailText, /local:person|[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/);
      await capture(`source-${locale}-${width}-${theme}`);
      await page.evaluate("(() => { const select = document.querySelector('[data-authorization-project]'); select.value = ''; })()");
      await page.click('[data-authorization-view="grants"]');
      await page.wait(`!document.querySelector('[data-authorization-list][aria-busy]') && !!document.querySelector(${JSON.stringify(rows)})`);
    }
  }

  await page.click(rows);
  await page.wait(`!!document.querySelector(${JSON.stringify(detail + " button.mw-btn--danger-outline")})`);
  await page.click(detail + " button.mw-btn--danger-outline");
  await page.wait(`[...document.querySelectorAll(${JSON.stringify(detail + " button.mw-btn--danger-outline")})].some(button => !button.hidden)`);
  await page.click(detail + " button.mw-btn--danger-outline:not([hidden])");
  await page.wait(`/revoked|withdrawn/i.test(document.querySelector(${JSON.stringify(detail)})?.textContent ?? "")`);
  assert.equal((await readMcpToolPreference(f.home)).action_grants.find(row => row.client_id === "runtime:browser-authorization")?.enabled, false);
});

test("H1/APR-11: choose Pages permissions, narrow them in the manager, and revoke the remaining scope", { timeout: 240_000 }, async t => {
  let model!: Awaited<ReturnType<typeof assistantTextModel>>;
  const browser = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, {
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
  const action = { capability_id: pagesActions.update.capability_id, version: pagesActions.update.version, provider_id: PAGES_PLUGIN_ID };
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
    await click(row);
  };
  await openManager("en");
  await waitFor(`document.querySelectorAll('${operationCheckboxes}').length === 2`);
  assert.deepEqual(await labels(), ["Edit documents", "Move documents"]);
  assert.match(await evaluate<string>(`document.querySelector('${detail}')?.innerText ?? ""`), /Assistant/);
  assert.doesNotMatch(await evaluate<string>(`document.querySelector('${detail}')?.innerText ?? ""`), /助理|local:person|[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/);
  await openManager("zh");
  await waitFor(`document.querySelectorAll('${operationCheckboxes}').length === 2`);
  assert.deepEqual(await labels(), ["编辑文档", "移动文档"]);
  assert.match(await evaluate<string>(`document.querySelector('${detail}')?.innerText ?? ""`), /助理/);
  const narrow = detail + " .authorization-actions > button:first-of-type";
  assert.equal(await evaluate(`document.querySelector('${narrow}').disabled`), true);
  await click(detail + " .authorization-operation:nth-of-type(2) > label > input");
  assert.equal(await evaluate(`document.querySelector('${narrow}').disabled`), false);
  assert.equal(await evaluate(`document.querySelector('${narrow}').textContent`), "保存收窄");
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
  await click(detail + " .authorization-actions > button.mw-btn--danger-outline");
  await click(detail + " .authorization-confirm button.mw-btn--danger-outline");
  await waitFor(`document.querySelector(${JSON.stringify(row)})?.textContent.includes('已撤销')`);
  await go(projectPath);
  await openWork(browser, workId);
  await send("再次编辑正文", { markdown: "撤销后必须先审批" });
  await waitFor("!!document.querySelector('[data-review] [data-assistant-decision=approve]')", 15_000);
  assert.deepEqual(current(), edited, "the revoked edit cannot write before a new decision");
  await reject();
  assert.deepEqual(current(), edited);
});

test("X-05 RISK-01..03: space settings persist on the Home and revoke independently of command trust", { timeout: 65_000 }, async t => {
  const f = await openTestHome(t), a = await f.createProject("Shared A"), b = await f.createProject("Private B");
  const service = f.host.permissions!.service;
  const taskGrant = await service.recordActionGrant({ principal: { kind: "human", entry: "workbench" }, project_id: a.project_id }, {
    scope: { kind: "partition", partitionId: a.project_id }, subjectKey: "workflow:review-flow", capability: "task:run:" + PAGES_PLUGIN_ID,
    source: "task_created", subjectLabel: { literal: "Read monthly report" },
  });
  const profile = join(f.home, "space-browser");
  await mkdir(profile);
  const browser = await ChromeHarness.start(profile, { executable: requiredHeadlessTestBrowser() });
  t.after(() => browser.close());
  const page = await browser.page();
  const choose = async (id: string) => {
    await page.command("Page.navigate", { url: f.origin + "/settings/authorizations?project=" + encodeURIComponent(id) });
    await page.wait("document.querySelector('[data-authorization-project]')?.value === " + JSON.stringify(id === "personal" ? "home" : id)
      + " && !!document.querySelector('[data-space-kind=trust]')");
  };
  const selector = (kind: string, id?: string) => '[data-space-kind="' + kind + '"]' + (id ? '[data-space-id="' + id + '"]' : "");
  const flip = async (kind: string, checked: boolean, id?: string) => {
    const query = JSON.stringify(selector(kind, id));
    await page.evaluate("document.querySelector(" + query + ").click()");
    await page.wait("document.querySelector(" + query + ")?.disabled === false && document.querySelector(" + query + ").checked === " + checked);
    assert.equal(await page.evaluate("document.querySelector('[data-authorization-space-error]').hidden"), true);
  };
  await choose("personal");
  assert.deepEqual(service.sharedPartitions(), []);
  await flip("cross", true);
  await flip("target", true, a.project_id);
  assert.deepEqual(service.sharedPartitions(), [a.project_id]);
  await flip("cross", false);
  assert.deepEqual(service.sharedPartitions(), []);
  await flip("cross", true);
  assert.deepEqual(service.sharedPartitions(), [a.project_id]);
  await flip("target", false, a.project_id);
  assert.deepEqual(service.sharedPartitions(), []);
  await choose(a.project_id);
  const folder = await page.evaluate<string>("document.querySelector('[data-space-kind=folder]').dataset.spaceId");
  const taskSignal = service.revocationSignal({ grantId: taskGrant.grantId });
  await flip("task", false);
  assert.equal(taskSignal.aborted, true);
  const task = async () => (await service.listGrants({ subjectKey: "workflow:review-flow" })).items;
  assert.deepEqual((await task()).map(item => item.effect), ["deny"]);
  await assert.rejects(f.web.post("/api/settings/authorizations/space?project=" + b.project_id, { kind: "task", id: (await task())[0]!.grantId, enabled: true }));
  await flip("task", true);
  assert.deepEqual((await task()).map(item => item.effect), ["allow"]);
  // RISK-02: check the live Host after each UI decision, including an automatic tier with a read-only folder.
  const directory = f.host.readAuthorizationOutput(a.project_id)?.directories.find(row => row.workspace_id === folder);
  assert.ok(directory);
  const actor = { kind: "assistant" } as const;
  const requestContext = { caller: { principal: actor, project_id: a.project_id }, subject: actor,
    scope: { kind: "partition" as const, partitionId: a.project_id }, resourcePath: directory.canonical_path };
  const command = () => service.check({ ...requestContext, capability: permissionCapability.exec("ls"), effect: "exec" });
  const write = () => service.check({ ...requestContext, capability: permissionCapability.dirWrite(folder), effect: "local_write" });
  assert.equal(command().verdict, "prompt");
  await flip("folder", false, folder);
  await flip("trust", true);
  assert.deepEqual(write(), { verdict: "deny", floorId: "directory_read_only", reasonKey: "permissions.deny.read_only" });
  assert.equal(service.spaceGrant(a.project_id, "dir:write:" + folder), "deny");
  assert.equal(service.spaceGrant(a.project_id, "trust:workspace-auto"), "allow");
  assert.equal(service.spaceGrant(b.project_id, "trust:workspace-auto"), undefined);
  await choose(b.project_id);
  await choose(a.project_id);
  assert.equal(await page.evaluate("document.querySelector('[data-space-kind=folder]').checked"), false);
  await flip("folder", true, folder);
  assert.equal(write().verdict, "allow");
  assert.deepEqual(command(), { verdict: "allow", via: "tier_default" });
  await flip("trust", false);
  assert.equal(command().verdict, "prompt");
  assert.equal(write().verdict, "allow");
  assert.equal(service.spaceGrant(a.project_id, "dir:write:" + folder), "allow");
  assert.equal(service.spaceGrant(a.project_id, "trust:workspace-auto"), undefined);
  assert.doesNotMatch(await page.evaluate<string>("document.querySelector('[data-authorization-space]').innerText"), /workbench\.authorization\./u);
  const request = (project: string, change: object) => f.web.post("/api/settings/authorizations/space?project=" + project, change);
  await assert.rejects(request(b.project_id, { kind: "folder", id: folder, enabled: true }));
  await assert.rejects(request(b.project_id, { kind: "cross", enabled: true }));
  await assert.rejects(request("personal", { kind: "target", id: "all", enabled: true }));
  await assert.rejects(request("personal", { kind: "trust", enabled: true, subjectKey: "space:forged" }));
  assert.equal(service.spaceGrant(b.project_id, "dir:write:" + folder), undefined);
});

test("X-05 a removed plugin's retained file and network grants are visible and revocable in the browser", { timeout: 65000 }, async t => {
  const f = await openTestHome(t), project = await createPackageProject(f, "Removed plugin");
  const bundle = signedPackage(undefined, (_files, manifest) => ({ ...manifest,
    local_access: { files: true, network: true, reason_text: { literal: "Read files and check links" } } }));
  await project.install(bundle);
  await project.uninstall(PACKAGE_PLUGIN_ID);
  const grants = async () => (await f.host.permissions!.service.listGrants({
    scopeKey: "home", subjectKey: "plugin:" + PACKAGE_PLUGIN_ID, capabilityPrefix: "local:",
  })).items;
  assert.equal((await grants()).filter(g => g.effect === "allow").length, 2);
  const profile = join(f.home, "removed-plugin-browser");
  await mkdir(profile);
  const browser = await ChromeHarness.start(profile, { executable: requiredHeadlessTestBrowser() });
  t.after(() => browser.close());
  const page = await browser.page(), detail = "[data-authorization-detail]";
  await page.command("Page.navigate", { url: f.origin + "/settings/authorizations" });
  await page.wait("!!document.querySelector('[data-authorization-owner] option[value=uninstalled-plugin]')");
  await page.evaluate(`(() => {
    document.querySelector('[data-authorization-project]').value = '';
    const select = document.querySelector('[data-authorization-owner]');
    select.value = 'uninstalled-plugin';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  const row = "[data-authorization-list] .authorization-row";
  await page.wait(`!document.querySelector('[data-authorization-list][aria-busy]') && document.querySelectorAll('${row}').length === 1`);
  await page.click(row);
  await page.wait(`['local:files', 'local:network'].every(name => document.querySelector('${detail}')?.textContent.includes(name))`);
  const revoke = detail + " button.mw-btn--danger-outline";
  await page.click(revoke);
  await page.wait(`[...document.querySelectorAll('${revoke}')].some(button => !button.hidden)`);
  await page.click(revoke + ":not([hidden])");
  // The manager retains the just-revoked receipt until reload. Verify both the receipt and the next list query.
  await page.wait(`!document.querySelector('${revoke}') && !!document.querySelector('${detail}')?.textContent.trim()`);
  assert.deepEqual((await grants()).filter(g => g.effect === "allow"), []);
  await page.click("[data-authorization-reload]");
  await page.wait(`!document.querySelector('[data-authorization-list][aria-busy]') && !document.querySelector('${row}')`);
  assert.deepEqual((await grants()).filter(g => g.effect === "allow"), []);
  await project.install(bundle);
  assert.deepEqual((await grants()).filter(g => g.effect === "deny").map(g => g.capability).sort(), ["local:files", "local:network"]);
});
