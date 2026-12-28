import "./fixtures/own-home.js";
import { CONTEXT_ONBOARDING_CLIENT } from "@molis-ai/molis-work-app-workbench/testing";
import { writeWebTestInstallation } from "./fixtures/web-test-installation.js";
import { buildMolisWorkWebView, cachedMolisWorkWebView } from "./fixtures/web-view.js";

import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { withContextJourneys } from "../apps/local-host/dist/context-onboarding-store.js";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Script } from "node:vm";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { DEMO_PROJECT_ID } from "@molis-ai/molis-work-app-local-host/testing";
import { seedDemoGoals } from "./fixtures/demo-seed.js";
import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host/testing";
import { displayedPassedCriterionIds, goalTreeReferenceLabel, goalTreeReferenceLabels, renderMolisWorkWorkbenchStylesheet } from "./workbench-renderer-fixture.js";
import { createSingleHomeTestWebServer as createBaseMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { GoalProjectApplication, boardSnapshot as snapshotOfStore } from "./fixtures/goal-application.js";

const WEB_TEST_CONTROL_TOKEN = "molis-work-web-test-control-token-0123456789abcdef";
const WORKBENCH_STYLES = renderMolisWorkWorkbenchStylesheet();
let webRequestSequence = 0;


function createMolisWorkWebServer(
  options: Parameters<typeof createBaseMolisWorkWebServer>[0] = {},
) {
  return createBaseMolisWorkWebServer({ ...options, controlToken: WEB_TEST_CONTROL_TOKEN });
}

function webFetch(input: string | URL | Request, init: RequestInit = {}): Promise<Response> {
  const method = (init.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  if (method === "GET" || method === "HEAD") return globalThis.fetch(input, init);
  const target = new URL(input instanceof Request ? input.url : String(input));
  const headers = new Headers(init.headers);
  if (!headers.has("origin")) headers.set("origin", target.origin);
  if (!headers.has("x-molis-work-control-token")) {
    headers.set("x-molis-work-control-token", WEB_TEST_CONTROL_TOKEN);
  }
  if (!headers.has("x-molis-work-idempotency-key")) {
    webRequestSequence += 1;
    headers.set("x-molis-work-idempotency-key", `web-test-request-${webRequestSequence}`);
  }
  return globalThis.fetch(input, { ...init, headers });
}

function assertInlineScriptsCompile(html: string): void {
  const scripts = Array.from(html.matchAll(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/g));
  for (const [, source] of scripts) {
    if (!source.trim() || source.trim().startsWith("{")) continue;
    assert.doesNotThrow(() => new Script(source), "rendered inline script must be valid JavaScript");
  }
}

async function webFixture() {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-web-"));
  const databasePath = join(directory, "demo.db");
  await seedDemoGoals(databasePath);
  return { databasePath, homeDirectory: directory };
}

test("MEM-WEB-READY-01 Web health waits for real Catalog preparation after listening", async t => {
  const homeDirectory = mkdtempSync(join(tmpdir(), "molis-work-web-health-pending-"));
  const localHost = new MolisWorkLocalHost({ homeDirectory, completeText: null });
  const opening = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let opens = 0;
  localHost.ensureWebCatalog(homeDirectory, async options => {
    opens++;
    opening.resolve();
    await release.promise;
    return openMolisWorkProjectCatalog(options);
  });
  const server = createMolisWorkWebServer({ homeDirectory, localHost });
  t.after(async () => {
    release.resolve();
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await localHost.close();
    rmSync(homeDirectory, { recursive: true, force: true });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  await opening.promise;
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  const pending = await webFetch(`${origin}/health`);
  const health = await pending.json();
  assert.equal(pending.status, 503);
  assert.equal(health.status, "starting");
  assert.equal(health.process_id, process.pid);
  assert.equal(health.service_process_id, process.pid);

  release.resolve();
  const projects = await webFetch(`${origin}/api/settings/projects`);
  assert.equal(projects.status, 200);
  assert.deepEqual(await projects.json(), { projects: [] });
  const ready = await webFetch(`${origin}/health`);
  assert.equal(ready.status, 200);
  const readyHealth = await ready.json();
  assert.equal(readyHealth.status, "ok");
  assert.equal(readyHealth.process_id, process.pid);
  assert.equal(readyHealth.service_process_id, process.pid);
  assert.equal(opens, 1, "HTTP and startup share the same real Catalog preparation");
});

// TSA-02. One actual listener verifies the serving process and readiness.
test("Web health identifies the process serving the response", async () => {
  const homeDirectory = mkdtempSync(join(tmpdir(), "molis-work-web-health-"));
  const server = createMolisWorkWebServer({ homeDirectory });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    // MEM-WEB-READY-02: listen is not Catalog readiness; this real read waits for preparation.
    const origin = `http://127.0.0.1:${address.port}`;
    const projects = await webFetch(`${origin}/api/settings/projects`);
    assert.equal(projects.status, 200);
    assert.deepEqual(await projects.json(), { projects: [] });
    const response = await webFetch(`${origin}/health`);
    assert.equal(response.status, 200);
    const health = await response.json() as {
      status: string;
      process_id?: number;
      service_process_id?: number;
    };
    assert.equal(health.status, "ok");
    assert.equal(health.process_id, process.pid);
    assert.equal(health.service_process_id, process.pid);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    rmSync(homeDirectory, { recursive: true, force: true });
  }
});

test("Web View cache reuses platform shell views across SQLite reopen and invalidates on option changes", async () => {
  const { databasePath } = await webFixture();
  const cache = new Map() as Parameters<typeof cachedMolisWorkWebView>[0];
  const options = { databasePath, projectId: DEMO_PROJECT_ID, demo: true };

  const firstStore = new LocalProjectDatabase(databasePath);
  const first = cachedMolisWorkWebView(cache, firstStore, new GoalProjectApplication(firstStore), options);
  firstStore.close();

  const reopenedStore = new LocalProjectDatabase(databasePath);
  try {
    const coordinator = new GoalProjectApplication(reopenedStore);
    const unchanged = cachedMolisWorkWebView(cache, reopenedStore, coordinator, options);
    assert.strictEqual(unchanged, first, "reopening SQLite keeps the cached platform WebView");

    const changed = cachedMolisWorkWebView(cache, reopenedStore, coordinator, { ...options, routePrefix: "/projects/demo" });
    assert.notStrictEqual(changed, first, "changing WebView options invalidates the cached view");

    coordinator.goals.commands.createGoal(
      DEMO_PROJECT_ID,
      {
        goal_id: "CACHE-EVENT",
        title: "通过事件使 Web View 失效",
        outcome: "",
        why: "",
        business_logic: "",
        definition_state: "draft",
        decomposition_state: "abstract",
        acceptance_criteria: [],
      },
      { actor_id: "test-user", idempotency_key: "web-cache-event" },
    );
    const withNewGoal = buildMolisWorkWebView(reopenedStore, coordinator, options);
    assert.ok(withNewGoal.goals.some((item) => item.goal.goal_id === "CACHE-EVENT"));
  } finally {
    reopenedStore.close();
  }
});



test("Desktop workbench keeps stable Goal ids visible in the Goal Tree", () => {
  assert.match(WORKBENCH_STYLES, /\.tree-copy > small \{[^}]*display:\s*block/);
  assert.doesNotMatch(
    WORKBENCH_STYLES,
    /body\[data-desktop-shell="true"\] \.tree-copy small \{[^}]*display:\s*none/,
  );
});

test("Goal Tree uses compact Runtime references instead of long internal ids", () => {
  assert.equal(goalTreeReferenceLabel("cgs-g2a-opportunity-intelligence"), "G2A");
  assert.equal(goalTreeReferenceLabel("cgs-g2b-editorial-decision"), "G2B");
  assert.equal(goalTreeReferenceLabel("cgs-g12f-topic-analysis"), "G12F");
  assert.equal(goalTreeReferenceLabel("V1"), "V1");
  assert.equal(goalTreeReferenceLabel("draft-e5f42553-1111-2222-3333-444444444444"), null);
});

test("Goal Tree disambiguates Goals that share the same compact Runtime reference", () => {
  const labels = goalTreeReferenceLabels([
    "cgs-g2a-opportunity-intelligence",
    "cgs-g2g-ai-kol-quality-roster",
    "cgs-g2g-ai-kol-quality-roster-v2",
    "cgs-g2g-roster-schema",
    "cgs-g2g-roster-integration",
    "cgs-g2g-douyin-roster",
    "cgs-g2g-x-roster",
    "cgs-g2g-xiaohongshu-roster",
  ]);

  assert.equal(labels.get("cgs-g2a-opportunity-intelligence"), "G2A");
  assert.equal(labels.get("cgs-g2g-ai-kol-quality-roster"), "G2G");
  assert.equal(labels.get("cgs-g2g-ai-kol-quality-roster-v2"), "G2G/V2");
  assert.equal(labels.get("cgs-g2g-roster-schema"), "G2G/S");
  assert.equal(labels.get("cgs-g2g-roster-integration"), "G2G/I");
  assert.equal(labels.get("cgs-g2g-douyin-roster"), "G2G/D");
  assert.equal(labels.get("cgs-g2g-x-roster"), "G2G/X");
  assert.equal(labels.get("cgs-g2g-xiaohongshu-roster"), "G2G/XI");
  assert.equal(new Set(labels.values()).size, labels.size, "rendered Goal references must be unique");
});

test("Goal presentation closes criteria from the Goal result alone", () => {
  const item = {
    status: "satisfied",
    goal: {
      fulfillment_state: "satisfied",
      acceptance_criteria: [
        { criterion_id: "ROOT-C1" },
        { criterion_id: "ROOT-C2" },
      ],
    },
  } as unknown as Parameters<typeof displayedPassedCriterionIds>[0];

  assert.deepEqual(displayedPassedCriterionIds(item), ["ROOT-C1", "ROOT-C2"]);
  item.status = "execution_pending";
  item.goal.fulfillment_state = "unmet";
  assert.deepEqual(displayedPassedCriterionIds(item), []);
});

test("Web first-run onboarding can be skipped without creating a project or Runtime binding", async () => {
  const homeDirectory = mkdtempSync(join(tmpdir(), "molis-work-web-project-empty-"));
  const server = createMolisWorkWebServer({ homeDirectory });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const origin = `http://127.0.0.1:${address.port}`;
    const root = await webFetch(`${origin}/`, { redirect: "manual" });
    assert.equal(root.status, 302);
    assert.equal(root.headers.get("location"), "/projects/personal/", "a new person lands in their own space, not in the first run");
    const personalPage = async () => (await webFetch(`${origin}/projects/personal/`)).text();
    const fresh = await personalPage();
    const card = fresh.slice(fresh.indexOf("data-first-run"), fresh.indexOf("data-jot-text"));
    assert.match(card, /准备开始一个项目？/);
    assert.match(card, /href="\/onboarding"/);
    assert.match(card, /href="\/onboarding\?mode=new-project"/);
    assert.match(card, /data-first-run-later/);
    // A round left part-way is what the card takes up.
    const journey = withContextJourneys(homeDirectory, store => store.save({ ...store.create(randomUUID()), phase: "review", summary: { title: "周六的放映会", body: "", truncated: false, references: [] } }));
    assert.match(await personalPage(), new RegExp(`「周六的放映会」的设置未完成[\\s\\S]*href="/onboarding\\?journey=${journey.id}"`, "u"));
    // Back from connecting an account it is still the first run.
    assert.match(await (await webFetch(`${origin}/onboarding?journey=${journey.id}&oauth=connected`)).text(), /data-onboarding-mode="first_run"/);
    // 「所有项目」 would only lead back here: it waits for the card to be put away.
    const allProjects = /<a class="mw-menu__item" href="\/"( data-first-run-after hidden)?>/u;
    assert.ok(allProjects.exec(fresh)?.[1]);
    // Asking for a new project outright is not the first run, though it still stands.
    assert.match(await (await webFetch(`${origin}/onboarding?mode=new-project`)).text(), /data-onboarding-mode="new_project"/);

    const onboarding = await (await webFetch(`${origin}/onboarding`)).text();
    assertInlineScriptsCompile(onboarding);
    assert.match(onboarding, /workbench\.arrange\.ask\.first/);
    // The journey browser test presses the secondary Skip button and creates the blank project.
    assert.ok(onboarding.includes(CONTEXT_ONBOARDING_CLIENT), "the first run carries the complete journey script");
    assert.match(onboarding, /api\/onboarding\/context/);
    // The first run is the arrival frame too: the same titlebar and bar as the chooser, and a way out of the journey.
    assert.match(onboarding, /<body class="arrival-page immersive-workbench" data-arrival="onboard" data-onboarding-mode="first_run"/);
    assert.match(onboarding, /id="cx-skip"[^>]*aria-label="跳过，直接进入工作台"/);
    assert.doesNotMatch(onboarding, /data-onboarding-form|name="intent_frame"|data-onboarding-runtime-frame/);

    const dismissed = await webFetch(`${origin}/api/onboarding/dismiss`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "first_run" }),
    });
    assert.equal(dismissed.status, 200);

    const later = await personalPage();
    assert.doesNotMatch(later, /data-first-run/, "put off, the card is gone");
    assert.ok(allProjects.test(later));
    // Having put the first run off, a person is not a new person again: a new project starts at the sources.
    const again = await (await webFetch(`${origin}/onboarding?mode=new-project`)).text();
    assert.match(again, /data-onboarding-mode="new_project"/);
    assert.match(again, /id="cx-skip"[^>]*aria-label="跳过，创建空项目"/, "and can be passed over with an empty one");

    const projectIndex = await webFetch(`${origin}/`, { redirect: "manual" });
    assert.equal(projectIndex.status, 200);
    const page = await projectIndex.text();
    assert.match(page, /<a class="credit" id="row-new" href="\/onboarding\?mode=new-project"/, "making the first project is the first name");
    assert.match(page, /<a class="credit" id="row-personal" href="\/projects\/personal\/"/);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }

  const catalog = await openMolisWorkProjectCatalog({ homeDirectory });
  try {
    assert.deepEqual(catalog.listProjects(), []);
    assert.deepEqual(catalog.listRuntimeContextBindingEvents(), []);
  } finally {
    catalog.close();
  }
});

test("Web update onboarding is shown once per installed version", async () => {
  const homeDirectory = mkdtempSync(join(tmpdir(), "molis-work-web-onboarding-update-"));
  await new MolisWorkLocalHost({ homeDirectory, completeText: null }).close();
  mkdirSync(join(homeDirectory, "config"), { recursive: true });
  writeWebTestInstallation(homeDirectory, "1.0.0");
  const server = createMolisWorkWebServer({ homeDirectory });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const origin = `http://127.0.0.1:${address.port}`;
    const created = await webFetch(`${origin}/api/settings/projects`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ display_name: "已有项目", user_confirmed: true }),
    });
    assert.equal(created.status, 201);

    const firstUpdate = await webFetch(`${origin}/`, { redirect: "manual" });
    assert.equal(firstUpdate.status, 302);
    assert.equal(firstUpdate.headers.get("location"), "/onboarding?mode=update");
    const updatePage = await (await webFetch(`${origin}/onboarding?mode=update`)).text();
    assertInlineScriptsCompile(updatePage);
    assert.match(updatePage, /Molis Work 已更新 1\.0\.0/);

    const acknowledged = await webFetch(`${origin}/api/onboarding/dismiss`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "update" }),
    });
    assert.equal(acknowledged.status, 200);
    assert.equal((await webFetch(`${origin}/`, { redirect: "manual" })).status, 200);

    writeWebTestInstallation(homeDirectory, "1.1.0");
    const nextUpdate = await webFetch(`${origin}/`, { redirect: "manual" });
    assert.equal(nextUpdate.status, 302);
    assert.equal(nextUpdate.headers.get("location"), "/onboarding?mode=update");
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test("Web refuses a missing or repeated Home or invalid port before listening or creating a Home", t => {
  const area = mkdtempSync(join(tmpdir(), "web-launch-options-"));
  t.after(() => rmSync(area, { recursive: true, force: true }));
  const home = join(area, "home");
  const words = pageTextForPacks("zh", [shippedPagePack("workbench", "zh")]);
  for (const [args, key] of [
    [["--port", "0", "--home"], "workbench.web-launcher.invalid-home"],
    [["--home", "--port", "0"], "workbench.web-launcher.invalid-home"],
    [["--home", home, "--home=" + home], "workbench.web-launcher.invalid-home"],
    [["--home", home, "--port"], "workbench.web-launcher.invalid-port"],
    [["--home", home, "--port=65536"], "workbench.web-launcher.invalid-port"],
  ] as const) {
    const result = spawnSync(process.execPath,
      ["--import", "tsx", "apps/desktop/launchers/web/server.ts", ...args],
      { encoding: "utf8", timeout: 30_000, env: { ...process.env, MOLIS_WORK_HOME: home } });
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stderr.trim(), words(key));
    assert.equal(result.stdout, "");
    assert.equal(existsSync(home), false);
  }
});

test("Web command only starts from the project catalog", () => {
  const result = spawnSync(
    process.execPath,
    ["--import", "tsx", "apps/desktop/launchers/web/server.ts", "--db", "/tmp/legacy-molis-work.db"],
    { cwd: process.cwd(), encoding: "utf8" },
  );
  assert.equal(result.status, 1);
  const words = pageTextForPacks("zh", [shippedPagePack("workbench", "zh")]);
  assert.equal(result.stderr.trim(), words("workbench.web-launcher.unsupported-flag", { flag: "--db" }));
});

test("Web command still starts when its entrypoint is reached through a symlink", () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-web-entrypoint-"));
  const entrypoint = join(directory, "molis-work-web.ts");
  symlinkSync(join(process.cwd(), "apps/desktop/launchers/web/server.ts"), entrypoint);
  const result = spawnSync(
    process.execPath,
    ["--import", "tsx", entrypoint, "--db=/tmp/legacy-molis-work.db"],
    { cwd: process.cwd(), encoding: "utf8" },
  );
  assert.equal(result.status, 1);
  const words = pageTextForPacks("zh", [shippedPagePack("workbench", "zh")]);
  assert.equal(result.stderr.trim(), words("workbench.web-launcher.unsupported-flag", { flag: "--db" }));
});

test("Web no longer exposes the old-DB migrate HTTP API", async () => {
  const homeDirectory = mkdtempSync(join(tmpdir(), "molis-work-web-project-migration-removed-"));
  const server = createMolisWorkWebServer({ homeDirectory });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const response = await webFetch(`http://127.0.0.1:${address.port}/api/projects/migrate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        legacy_database_path: join(homeDirectory, "invalid-molis-work.db"),
        user_confirmed: true,
      }),
    });
    const body = await response.text();
    assert.equal(response.status, 400);
    const refusal = JSON.parse(body);
    assert.deepEqual([refusal.code, refusal.text_key], ["actions.project_required", "workbench.project-navigation.choose-molis-work-project-first"]);
    assert.doesNotMatch(body, /迁移|来源 DB|legacy_database/);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }

  const catalog = await openMolisWorkProjectCatalog({ homeDirectory });
  try {
    assert.deepEqual(catalog.listProjects(), []);
    assert.deepEqual(catalog.listRuntimeContextBindingEvents(), []);
  } finally {
    catalog.close();
  }
});

test("Web explains incomplete product decomposition and shows who owns each product path", () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-web-incomplete-decomposition-"));
  const databasePath = join(directory, "molis-work.db");
  const store = new LocalProjectDatabase(databasePath);
  const coordinator = new GoalProjectApplication(store);
  try {
    coordinator.initializeBoard({
      project_id: "web-decomposition-board",
      actor_id: "web-user",
      idempotency_key: "web-decomposition-init",
    });
    assert.throws(
      () => coordinator.goalTreeSubmission.submitGoalTreeProposal({
        project_id: "web-decomposition-board",
        actor_id: "runtime-game-planner",
        root_goal_id: "web-footballnia",
        summary: "旧固定拆分/万能提案已退役，不能再从新结构入口落地。",
        items: [{
          item_id: "web-footballnia-parent",
          kind: "contract" as never,
          operation: "update" as never,
          payload: { goal_id: "web-footballnia", title: "交付完整可玩的 Footballnia" },
          source_refs: ["conversation://web-decomposition"],
          reason: "旧合同拆分",
          confidence: 1,
        }],
        idempotency_key: "web-decomposition-propose",
      }),
      (error: unknown) => error instanceof Error && (
        (error as { code?: string }).code === "goals.goal_tree_proposal.kind_invalid"
        || String(error).includes("只能是 goal")
      ),
    );
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("Web normal Tree excludes trashed Goals while the coordinator retains their facts", async () => {
  const { databasePath } = await webFixture();
  const store = new LocalProjectDatabase(databasePath);
  const coordinator = new GoalProjectApplication(store);
  coordinator.goals.commands.createGoal(
    DEMO_PROJECT_ID,
    {
      goal_id: "TRASHED-WEB",
      title: "不会出现在普通 Tree 的 Goal",
      outcome: "回收站 Goal 不干扰当前工作列表",
      why: "普通导航只应该展示可继续处理的工作",
      business_logic: "移入回收站会保留全部事实，但普通 Web Tree 和 Archive 都不显示它。",
      definition_state: "accepted",
      decomposition_state: "closed_leaf",
      acceptance_criteria: [
        {
          criterion_id: "trashed-web-criterion",
          statement: "普通 Tree 不显示回收站 Goal",
          decision_method: "automated_check",
          pass_condition: "Web view goals 与 archived_goals 都没有该 Goal",
        },
      ],
    },
    { actor_id: "test-user", idempotency_key: "create-trashed-web" },
  );
  coordinator.goals.lifecycle.setTrashed(
    DEMO_PROJECT_ID,
    { goal_id: "TRASHED-WEB", trashed: true, reason: "验证正常 Web 读取过滤" },
    { actor_id: "test-user", idempotency_key: "trash-web-goal" },
  );
  const view = buildMolisWorkWebView(store, coordinator, {
    databasePath,
    projectId: DEMO_PROJECT_ID,
    demo: true,
  });
  assert.equal(view.goals.some((item) => item.goal.goal_id === "TRASHED-WEB"), false);
  assert.equal(view.archived_goals.some((item) => item.goal.goal_id === "TRASHED-WEB"), false);
  assert.equal(view.trashed_goals.some((item) => item.goal.goal_id === "TRASHED-WEB"), true);
  assert.equal(snapshotOfStore(store, DEMO_PROJECT_ID).goals.find((goal) => goal.goal_id === "TRASHED-WEB")?.trashed_at == null, false);
  assert.deepEqual(coordinator.listTrashedGoals(DEMO_PROJECT_ID).map((goal) => goal.goal_id), ["AUTO-CONNECT", "TRASHED-WEB"]);
  store.close();
});
