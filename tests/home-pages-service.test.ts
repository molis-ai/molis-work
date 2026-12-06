import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { evaluationActions } from "@molis-ai/molis-work-contracts/services/evaluation";
import { projectDirectoryActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { observationActions, type ObservationQueryOutput } from "@molis-ai/molis-work-contracts/services/observation";
import {
  HOME_PAGE_SESSION_HEADER, HomePageSessionRegistry, MolisWorkLocalHost, molisWorkHostProjectReference,
  pluginPagesFor, projectDeletedHooksFor, WebSessions, withWebSessionRequest,
} from "@molis-ai/molis-work-app-local-host";
import {
  ActionError,
  LOCAL_PERSON_ACTOR_ID,
  PERSONAL_SPACE_PROJECT_ID,
  bindActionHandler,
  bindActionClient,
  type ActionCallContext,
  type ActionExecutionContext,
  type ActionDefinition,
  type ExactActionReference,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { ContentAdoptionResult } from "@molis-ai/molis-work-contracts/platform/blueprints";
import {
  HOME_PAGE_RETENTION,
  homePageActions,
  type HomePageApprovalReceipt,
  type HomePageDiffResult,
  type HomePageDraft,
  type HomePageOverview,
  type HomePagePreviewResult,
  type HomePageReadResult,
  type HomePageSelectResult,
  type HomePageVersion,
} from "@molis-ai/molis-work-contracts/services/home";
import { ActionService } from "@molis-ai/molis-work-kernel";
import {
  HOME_PAGES_HOME_TABLES,
  HomePagesStore,
  approveHomePage,
  homePageActionHandlers,
  inspectHomePageDesign,
  type HomePagesPorts,
} from "@molis-ai/molis-work-service-home";
import { openHomeDatabase, registerHomeTables, releaseHeldHomeSqlite, withHomeDatabase } from "@molis-ai/molis-work-storage";

// A bare Home in these tests has no Host to register the tables; the Host lists them in apps/local-host/src/home-stores.ts.
registerHomeTables(HOME_PAGES_HOME_TABLES);
import { deferred, pageIssuer, serveHomeRuntime } from "./fixtures/home-runtime.js";

const QUERY_ACTION: ExactActionReference = {
  capability_id: "projects.directories.get",
  version: 1,
  provider_id: "system.project-workspaces",
};

const COMMAND_ACTION: ExactActionReference = {
  capability_id: "materials.recent.record",
  version: 1,
  provider_id: "system.project-workspaces",
};

const AGENT_ONLY_ACTION: ExactActionReference = {
  capability_id: "acceptance.deliveries.record",
  version: 1,
  provider_id: "system.acceptance",
};

function sampleDraft(title: string, extraCss = "", actions: ExactActionReference[] = [QUERY_ACTION]): HomePageDraft {
  return {
    title,
    entry: "index.html",
    actions,
    files: [
      {
        path: "index.html",
        media_type: "text/html",
        text: `<main class="hp-card"><h2 class="hp-title">${title}</h2><p id="out" class="hp-out"></p><script src="./app.js"></script></main>`,
      },
      {
        path: "styles.css",
        media_type: "text/css",
        text: `.hp-card { padding: var(--s-4); background: var(--surface); border-radius: var(--r-card); }${extraCss}`,
      },
      {
        path: "app.js",
        media_type: "text/javascript",
        text: `document.getElementById("out").textContent = ${JSON.stringify(title)};`,
      },
    ],
  };
}

test("P1FX3-01 generated home pages and previews share slots within each issuer across preview lifetimes", t => {
  const sessions = new WebSessions("home-preview-slots"), pages = new HomePageSessionRegistry();
  t.after(() => sessions.close());
  const version: HomePageVersion = { page_id: "home", version: 1, title: "Home", entry: "index.html", files: [],
    actions: [], author: "person", created_at: new Date().toISOString() };
  const live = () => pages.openLive("project", LOCAL_PERSON_ACTOR_ID, version, []);
  const preview = (signal?: AbortSignal) => pages.openPreview("project", LOCAL_PERSON_ACTOR_ID, version, signal);
  const full = { code: "actions.unavailable", message: /打开的生成首页会话过多/u };
  for (const kind of ["native", "browser"] as const) {
    withWebSessionRequest(pageIssuer(sessions, kind), () => {
      const lifetime = new AbortController();
      preview(lifetime.signal);
      for (let i = 1; i < 128; i++) preview(new AbortController().signal);
      assert.throws(live, full);
      assert.throws(() => preview(new AbortController().signal), full);
      lifetime.abort();
      live();
      assert.throws(preview, full);
    });
  }
  assert.throws(() => withWebSessionRequest(pageIssuer(sessions, "native"), preview), full);
  assert.ok(withWebSessionRequest(pageIssuer(sessions, "browser"), preview).page_session_id);
  assert.ok(withWebSessionRequest(pageIssuer(sessions, "native", "other-control"), preview).page_session_id);
});

test("S-home-page-authority S-web-sessions live and preview actions survive page idle and refuse the next call on logout or WebSession expiry", async t => {
  t.mock.timers.enable({ apis: ["Date"] });
  const lifetime = 2 * 60 * 60_000;
  const sessions = new WebSessions("generated-home-test", () => Date.now(), lifetime);
  const pages = new HomePageSessionRegistry(), projectId = "home-session-project";
  t.after(() => { pages.clearProject(projectId); sessions.close(); });
  const version: HomePageVersion = { page_id: "home", version: 1, title: "Home", entry: "index.html", files: [],
    actions: [QUERY_ACTION], author: "person", created_at: new Date().toISOString() };
  const actions = new ActionService();
  actions.registerProvider({ provider: { provider_id: QUERY_ACTION.provider_id, kind: "system", title: "Directories" },
    definitions: [projectDirectoryActions.get], handlers: [{ ...projectDirectoryActions.get, handle: () => assert.fail("a probe or a withdrawn call reached the handler") }] });
  const body = { mode: "availability", reference: QUERY_ACTION };
  for (const end of ["logout", "expiry"]) {
    const document = new IncomingMessage(new Socket()), response = new ServerResponse(document);
    document.method = "GET"; document.url = "/"; document.headers.host = "127.0.0.1";
    sessions.bind(document, "workbench", response);
    const [live, preview] = withWebSessionRequest(document, () => [
      pages.openLive(projectId, LOCAL_PERSON_ACTOR_ID, version, [QUERY_ACTION]).page_session_id,
      pages.openPreview(projectId, LOCAL_PERSON_ACTOR_ID, version).page_session_id,
    ] as const);
    const url = new URL(`/projects/${projectId}/api/home-pages/actions`, "http://127.0.0.1");
    const request = new IncomingMessage(new Socket());
    request.method = "POST"; request.url = url.pathname;
    request.headers = { host: "127.0.0.1", cookie: String(response.getHeader("set-cookie")).split(";")[0]!,
      "x-molis-work-page-session": sessions.pageToken(document), [HOME_PAGE_SESSION_HEADER]: live };
    sessions.bind(request, "workbench");
    const other = new IncomingMessage(new Socket()), otherResponse = new ServerResponse(other);
    other.method = "GET"; other.url = "/"; other.headers.host = "127.0.0.1";
    sessions.bind(other, "workbench", otherResponse);
    const foreign = new IncomingMessage(new Socket());
    foreign.method = "POST"; foreign.url = url.pathname;
    foreign.headers = { host: "127.0.0.1", cookie: String(otherResponse.getHeader("set-cookie")).split(";")[0]!,
      "x-molis-work-page-session": sessions.pageToken(other) };
    sessions.bind(foreign, "workbench");
    for (const id of [live, preview]) {
      foreign.headers[HOME_PAGE_SESSION_HEADER] = id;
      assert.throws(() => pages.bind(foreign, url), { code: "actions.forbidden" }, "C-11: another live session cannot use the page");
      assert.throws(() => withWebSessionRequest(foreign, () => pages.closeForProject(projectId, id)), { code: "actions.forbidden" });
    }
    const previewCaller = new AbortController();
    const withdrawn = withWebSessionRequest(request, () => pages.openPreview(projectId, LOCAL_PERSON_ACTOR_ID, version, previewCaller.signal));
    previewCaller.abort();
    await assert.rejects(pages.invokeBySessionId({ pageSessionId: withdrawn.page_session_id, projectId, body, client: actions, permissions: [] }),
      { code: "actions.forbidden" }, "C-09: cancelling the preview's caller leaves the other pages of the same WebSession usable");
    t.mock.timers.tick(45 * 60_000);
    const release = pages.bind(request, url);
    assert.deepEqual(await pages.invokeBoundRequest(request, projectId, body, actions, []), { available: true });
    const readPreview = () => pages.invokeBySessionId({ pageSessionId: preview, projectId, body, client: actions, permissions: [] });
    assert.deepEqual(await readPreview(), { available: true });

    // The request has passed its first check and yielded at action discovery. End its WebSession before dispatch.
    const pending = pages.invokeBoundRequest(request, projectId, { reference: QUERY_ACTION, input: {} }, actions, []);
    if (end === "logout") sessions.revoke(document); else t.mock.timers.tick(lifetime);
    await assert.rejects(pending, { code: "actions.forbidden" });
    assert.throws(() => pages.bind(request, url), { code: "actions.forbidden" });
    await assert.rejects(pages.invokeBoundRequest(request, projectId, body, actions, []), { code: "actions.forbidden" });
    await assert.rejects(readPreview(), { code: "actions.forbidden" });
    release?.();
  }

  assert.throws(() => pages.openPreview(projectId, LOCAL_PERSON_ACTOR_ID, version), { code: "actions.forbidden" },
    "S-home-page-authority: a direct preview needs an owner before it can occupy a slot");
  const lifetimeOfPreview = new AbortController();
  const direct = pages.openPreview(projectId, LOCAL_PERSON_ACTOR_ID, version, lifetimeOfPreview.signal);
  const readDirect = () => pages.invokeBySessionId({ pageSessionId: direct.page_session_id, projectId, body, client: actions, permissions: [] });
  assert.deepEqual(await readDirect(), { available: true });
  const inFlight = readDirect();
  lifetimeOfPreview.abort();
  await assert.rejects(inFlight, { code: "actions.forbidden" });
  await assert.rejects(readDirect(), { code: "actions.forbidden" });
  assert.throws(() => pages.openPreview(projectId, LOCAL_PERSON_ACTOR_ID, version, lifetimeOfPreview.signal), { code: "actions.forbidden" });
});

test("S-home-page-authority SPC-11 C-09 person previews through the registered action keep their caller until cancellation", async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "home-page-person-preview-")));
  const projectId = "person-preview";
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  const project = molisWorkHostProjectReference({ projectId, databasePath: join(home, "project.sqlite") });
  const homeActions = host.actionClient(project);
  const pages = pluginPagesFor(home).homePages;
  t.after(async () => {
    pages.clearProject(projectId);
    await host.close();
    releaseHeldHomeSqlite(home);
    rmSync(home, { recursive: true, force: true });
  });
  const actions = new ActionService();
  const lifetime = new AbortController();
  const cache = join(home, "query-cache");
  let cancelDuringRead = false;
  const directories = { project_id: projectId, revision: "current", directories: [], source_links: [], instructions: { off: false, trusted: false } };
  actions.registerProvider({ provider: { provider_id: QUERY_ACTION.provider_id, kind: "system", title: "Directories" },
    definitions: [projectDirectoryActions.get], handlers: [bindActionHandler(projectDirectoryActions.get, async (_input, caller) => {
      if (cancelDuringRead) lifetime.abort();
      await caller.beforeEffect();
      writeFileSync(cache, cancelDuringRead ? "after cancellation" : "while open");
      return directories;
    })] });
  const draft = withHomeDatabase(home, HOME_PAGES_HOME_TABLES, ({ writer }) =>
    new HomePagesStore(writer, projectId).saveDirectDraft({ draft: sampleDraft("Person preview"), author: "person" }));
  const person: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: projectId, audience: "user",
    principal: { kind: "human", entry: "workbench" }, permissions: ["home:write"] };
  const open = (caller: ActionCallContext) => bindActionClient(homeActions, () => caller)
    .invoke(homePageActions.preview, { page_id: draft.page_id, version: draft.version });
  const query = (id: string) => pages.invokeBySessionId({ pageSessionId: id, projectId, body: { reference: QUERY_ACTION, input: {} }, client: actions, permissions: [] });

  // A native caller can omit its own signal because its authenticated credential scope owns the preview.
  const sessions = new WebSessions(home), socket = new Socket();
  t.after(() => { socket.destroy(); sessions.close(); });
  const request = new IncomingMessage(socket);
  request.method = "POST"; request.url = `/projects/${projectId}/api/home-pages/preview`;
  request.headers = { host: "127.0.0.1", "x-molis-work-control-token": "workbench" };
  sessions.bind(request, "workbench");
  const native = await withWebSessionRequest(request, () => open(person));
  assert.deepEqual(await query(native.page_session_id), directories);
  // The preview follows the caller's credential, not the one connection that asked for it (S-47, batch 113 P1).
  socket.destroy();
  assert.deepEqual(await query(native.page_session_id), directories);
  // Ending the credential's scope withdraws the preview (C-09).
  sessions.revokeScope("workbench");
  await assert.rejects(query(native.page_session_id), { code: "actions.forbidden" });

  await assert.rejects(open(person), { code: "actions.forbidden" });
  const preview = await open({ ...person, signal: lifetime.signal });
  const read = () => query(preview.page_session_id);
  assert.deepEqual(await read(), directories);
  cancelDuringRead = true;
  await assert.rejects(read(), { code: "actions.forbidden" });
  await assert.rejects(read(), { code: "actions.forbidden" });
  assert.equal(readFileSync(cache, "utf8"), "while open", "the cancelled in-flight read never committed its cache write");
});

test("SPC-10 ONB-25 ONB-26 ONB-27 WBR-26: home page lifecycle — draft save, blueprint content adoption, diff, adopt, idempotency, restore, basic switch, design check, retention & project cleanup", { timeout: 120_000 }, async t => {
  const f = await serveHomeRuntime(t, { evaluation: true });
  const project = await f.project("Generated Home Lifecycle");
  const other = await f.project("Other Project");
  const post = (projectId: string, path: string, body: unknown, headers: Record<string, string> = {}) =>
    f.request(`/projects/${projectId}${path}`, { method: "POST", body, headers });

  // 1. Fresh project starts on basic homepage.
  const initialRes = await post(project.project_id, "/api/home-pages/read", {});
  assert.equal(initialRes.status, 200, await initialRes.clone().text());
  const initial = (await initialRes.json()) as HomePageOverview;
  assert.deepEqual(initial.selection, { kind: "basic" });
  assert.deepEqual(initial.versions, []);

  // 2. Save v1 direct draft — does NOT change selection.
  const saveV1Res = await post(project.project_id, "/api/home-pages/drafts/save", {
    draft: sampleDraft("研究看板第一版"),
  });
  assert.equal(saveV1Res.status, 200, await saveV1Res.clone().text());
  const { version: v1 } = (await saveV1Res.json()) as { version: HomePageVersion };
  assert.equal(v1.version, 1);
  assert.equal(v1.author, "person");
  assert.equal(v1.files.length, 3);
  assert.ok(v1.files.every(file => /^[0-9a-f]{64}$/u.test(file.sha256)));

  const afterDraft = (await (await post(project.project_id, "/api/home-pages/read", {})).json()) as HomePageOverview;
  assert.deepEqual(afterDraft.selection, { kind: "basic" });
  assert.equal(afterDraft.versions.length, 1);
  assert.equal(afterDraft.versions[0]!.approval, null);

  // 3. Append v2 with CAS expected_version + based_on; stale expected_version conflicts.
  const staleRes = await post(project.project_id, "/api/home-pages/drafts/save", {
    draft: sampleDraft("冲突草稿"),
    page_id: v1.page_id,
    expected_version: 99,
  });
  assert.equal(staleRes.status, 409);

  const saveV2Res = await post(project.project_id, "/api/home-pages/drafts/save", {
    draft: sampleDraft("研究看板第二版", " .hp-out { color: var(--ink-2); }", [QUERY_ACTION, COMMAND_ACTION]),
    page_id: v1.page_id,
    expected_version: 1,
    based_on: 1,
  });
  assert.equal(saveV2Res.status, 200, await saveV2Res.clone().text());
  const { version: v2 } = (await saveV2Res.json()) as { version: HomePageVersion };
  assert.equal(v2.version, 2);
  assert.equal(v2.based_on, 1);

  // 4. Diff between v1 and v2 reflects modified files and added actions.
  const diffRes = await post(project.project_id, "/api/home-pages/diff", {
    page_id: v1.page_id,
    from_version: 1,
    to_version: 2,
  });
  assert.equal(diffRes.status, 200, await diffRes.clone().text());
  const diff = (await diffRes.json()) as HomePageDiffResult;
  assert.ok(diff.files.some(file => file.path === "styles.css" && file.kind === "modified"));
  assert.deepEqual(diff.actions.added, [COMMAND_ACTION]);
  assert.deepEqual(diff.actions.removed, []);

  // 5. Blueprint content adoption (`molis.home-page.v1`) saves draft ONLY, idempotently, and is readable via home.read queries.
  const adoptDraftPayload = {
    request_id: "bp-adopt-home-1",
    blueprint: { source: { kind: "draft", draft_id: "scene-1", revision: 1 }, part_id: "home" },
    selection: { kind: "create" },
    body: sampleDraft("场景带来的首页草稿"),
  };
  const bp1 = (await (await post(project.project_id, "/api/home-pages/drafts/save", adoptDraftPayload)).json()) as ContentAdoptionResult;
  const bp2 = (await (await post(project.project_id, "/api/home-pages/drafts/save", adoptDraftPayload)).json()) as ContentAdoptionResult;
  assert.equal(bp1.outcome, "created");
  assert.equal(bp1.subject.kind, "home-page");
  assert.deepEqual(bp2, bp1, "repeating same blueprint adoption request_id is idempotent");

  // Selection MUST still be basic after blueprint content adoption!
  const afterBp = (await (await post(project.project_id, "/api/home-pages/read", {})).json()) as HomePageOverview;
  assert.deepEqual(afterBp.selection, { kind: "basic" });

  // Query readback finds adoption receipt and proposal candidates.
  const queryRead = (await (await post(project.project_id, "/api/home-pages/read", {
    queries: [
      { by: "request", operation: "adopt", request_id: "bp-adopt-home-1" },
      { by: "approval_request", operation: "adopt", request_id: "never-happened" },
    ],
  })).json()) as Extract<HomePageReadResult, { results: unknown }>;
  assert.equal(queryRead.results[0]!.kind, "receipt");
  assert.equal(queryRead.results[1]!.kind, "missing");

  // 6. Adopt v1 with idempotency, request_conflict, and revision_conflict.
  const adoptReq = {
    page_id: v1.page_id,
    version: 1,
    approved_actions: [QUERY_ACTION],
    request_id: "person-adopt-v1",
    expected_revision: afterBp.revision,
  };
  const adoptRes1 = await post(project.project_id, "/api/home-pages/adopt", adoptReq);
  assert.equal(adoptRes1.status, 200, await adoptRes1.clone().text());
  const receipt1 = (await adoptRes1.json()) as HomePageApprovalReceipt<"adopt">;
  assert.equal(receipt1.operation, "adopt");
  assert.deepEqual(receipt1.selection, { kind: "page", page_id: v1.page_id, version: 1 });
  assert.deepEqual(receipt1.approval.approved_actions, [QUERY_ACTION]);

  // Same request_id + same payload -> idempotent receipt.
  const adoptReplay = (await (await post(project.project_id, "/api/home-pages/adopt", adoptReq)).json()) as HomePageApprovalReceipt<"adopt">;
  assert.deepEqual(adoptReplay, receipt1);

  // Same request_id + different version -> request_conflict (409).
  const conflictReq = await post(project.project_id, "/api/home-pages/adopt", {
    ...adoptReq,
    version: 2,
  });
  assert.equal(conflictReq.status, 409);

  // Stale expected_revision -> revision_conflict (409).
  const staleRev = await post(project.project_id, "/api/home-pages/adopt", {
    page_id: v1.page_id,
    version: 2,
    approved_actions: [QUERY_ACTION],
    request_id: "person-adopt-v2-stale",
    expected_revision: afterBp.revision,
  });
  assert.equal(staleRev.status, 409);

  // Read back approval receipt by approval_request query.
  const approvalRead = (await (await post(project.project_id, "/api/home-pages/read", {
    queries: [{ by: "approval_request", operation: "adopt", request_id: "person-adopt-v1" }],
  })).json()) as Extract<HomePageReadResult, { results: unknown }>;
  assert.equal(approvalRead.results[0]!.kind, "receipt");

  // 7. Switch back to basic homepage (`home.select@1`) — versions stay intact; restore v1 (`home.pages.restore@1`).
  const basicRes = await post(project.project_id, "/api/home-pages/select", {
    kind: "basic",
    request_id: "person-select-basic-1",
    expected_revision: receipt1.revision,
  });
  assert.equal(basicRes.status, 200);
  const basicResult = (await basicRes.json()) as HomePageSelectResult;
  assert.deepEqual(basicResult.selection, { kind: "basic" });
  assert.equal(basicResult.approval, null);

  const restoreRes = await post(project.project_id, "/api/home-pages/restore", {
    page_id: v1.page_id,
    version: 1,
    approved_actions: [QUERY_ACTION],
    request_id: "person-restore-v1",
    expected_revision: basicResult.revision,
  });
  assert.equal(restoreRes.status, 200);
  const restoreReceipt = (await restoreRes.json()) as HomePageApprovalReceipt<"restore">;
  assert.equal(restoreReceipt.operation, "restore");
  assert.deepEqual(restoreReceipt.selection, { kind: "page", page_id: v1.page_id, version: 1 });

  const viewer = await f.host.localPersonContext();
  const observed = await f.host.homeActionClient().invoke(viewer, observationActions.recordsQuery, {
    project_id: project.project_id, use: "evaluation", work_ref: v1.page_id, fact: "home.selection",
  }) as ObservationQueryOutput;
  assert.deepEqual(observed.records.map(row => [row.stage, row.subjects[0]?.version, row.detail.receipt_id]), [
    ["adopted", 1, receipt1.revision], ["undone", 1, basicResult.revision], ["restored", 1, restoreReceipt.revision],
  ], "QRF-04: only committed selection changes count, including the original page on return to basic");

  const evaluator = bindActionClient(f.host.homeActionClient(), () => viewer);
  const sample = { sample_id: "home-selection", version: 1, title: "首页采用及撤回", purpose: "validation", work_mode: "mixed",
    project_id: project.project_id, initial_intent: "核对本人采用首页、撤回及恢复的结果",
    query: { project_id: project.project_id, work_ref: v1.page_id, fact: "home.selection" },
    expectations: [{ expectation_id: "adoption", stage: "delivery", source: "deterministic", description: "首页采用回执",
      rule: { check: "funnel_stage_separation", min_count: 1 } }] } as const;
  await evaluator.invoke(evaluationActions.samplesPut, sample);
  await evaluator.invoke(evaluationActions.runsExecute, { sample_id: sample.sample_id });
  await evaluator.invoke(evaluationActions.runsExecute, { sample_id: sample.sample_id });
  const { denominator, funnel_totals: totals } = await evaluator.invoke(evaluationActions.metricsSummarize, { purpose: "validation", project_id: project.project_id });
  assert.deepEqual([denominator, totals.adopted, totals.undone_or_reworked, totals.unattributed_interactions.adopted,
    totals.unattributed_interactions.undone_or_reworked], [2, 1, 1, 0, 0]);

  // 8. Design-language check catches violations and passes clean token-based files.
  const cleanReport = inspectHomePageDesign(sampleDraft("干净页面").files);
  assert.equal(cleanReport.ok, true);
  // B37R-2: a readable light palette cannot mask an unreadable dark palette.
  const contrast = (css: string, ...palettes: Record<string, string>[]) => inspectHomePageDesign(
    [{ path: "page.css", media_type: "text/css", text: css }], { palettes }).issues.map(issue => issue.code);
  const bodyColors = "p{color:var(--ink);background:var(--paper)}";
  assert.deepEqual(contrast(bodyColors, { ink: "#767676", paper: "#ffffff" }), []);
  assert.ok(contrast(bodyColors, { ink: "#000000", paper: "#ffffff" }, { ink: "#777777", paper: "#ffffff" }).includes("low_contrast"));
  assert.ok(contrast("p{color:var(--ink);background-color:var(--ink)}").includes("low_contrast"));
  assert.ok(contrast(".heading{color:var(--amber)}").includes("amber_usage"));
  assert.deepEqual(contrast(".waiting{color:var(--amber)}"), []);
  const nested = [
    { path: "index.html", media_type: "text/html", text: "<main><p>Visible text</p></main>" },
    { path: "page.css", media_type: "text/css", text: "main{background:var(--ink);color:var(--paper)}p{color:var(--ink)}" },
  ] as const;
  assert.ok(inspectHomePageDesign(nested).issues.some(issue => issue.code === "low_contrast"));
  const onText = (css: string) => inspectHomePageDesign([nested[0], { ...nested[1], text: css }]).issues.map(issue => issue.code);
  assert.ok(onText("body{background:var(--ink)}").includes("low_contrast"));
  assert.deepEqual(onText(".unused{color:var(--ink);background:var(--ink)}"), []);
  assert.deepEqual(onText("p{color:var(--ink);background:var(--ink)}main p{color:var(--paper)}"), []);
  const dirtyReport = inspectHomePageDesign([
    {
      path: "index.html",
      media_type: "text/html",
      text: `<div style="color:red" onclick="alert(1)"><iframe src="https://evil.example"></iframe></div>`,
    },
    {
      path: "styles.css",
      media_type: "text/css",
      text: `.chip { background: #ff0000; border-radius: 999px; }`,
    },
    {
      path: "app.js",
      media_type: "text/javascript",
      text: `eval("1+1"); fetch("https://example.com");`,
    },
  ]);
  assert.equal(dirtyReport.ok, false);
  assert.ok(dirtyReport.issues.some(i => i.code === "inline_style_attr"));
  assert.ok(dirtyReport.issues.some(i => i.code === "inline_event_handler"));
  assert.ok(dirtyReport.issues.some(i => i.code === "external_asset"));
  assert.ok(dirtyReport.issues.some(i => i.code === "nested_embed"));
  assert.ok(dirtyReport.issues.some(i => i.code === "dynamic_eval"));
  assert.ok(dirtyReport.issues.some(i => i.code === "literal_color"));
  assert.ok(dirtyReport.issues.some(i => i.code === "pill_radius"));

  // Hex-like CSS ID selectors (#feed, #cafe, #fade) MUST NOT false-positive as literal_color, while CSS remote url()/@import MUST be caught.
  const idSelectorReport = inspectHomePageDesign([
    { path: "index.html", media_type: "text/html", text: `<main id="feed"><section id="cafe"></section></main>` },
    { path: "styles.css", media_type: "text/css", text: `#feed, #cafe, #fade { background: var(--paper); color: var(--ink); }` },
  ]);
  assert.equal(idSelectorReport.ok, true, "hex-like CSS ID selectors must not fail literal_color check");
  const cssExternalReport = inspectHomePageDesign([
    { path: "index.html", media_type: "text/html", text: `<main></main>` },
    { path: "styles.css", media_type: "text/css", text: `@import "https://evil.example/a.css"; .x { background-image: url(https://evil.example/b.png); }` },
  ]);
  assert.equal(cssExternalReport.ok, false, "CSS external @import/url must fail sandbox_isolation");
  assert.ok(cssExternalReport.issues.some(i => i.code === "external_asset" && i.path === "styles.css"));
  // CSS parser security edge cases: @media/nested rules, EOF unclosed blocks, unquoted backslash escapes, quoted /* */, and spaceless @import.
  for (const [label, css, expectedCode] of [
    ["@media nested literal color", `@media (min-width: 600px) { .card { color: #ff0000; } }`, "literal_color"],
    ["EOF unclosed block", `.a { color: #ff0000`, "literal_color"],
    ["unquoted backslash escape before quote", `.a\\" { color: #ff0000; }`, "literal_color"],
    ["quoted comment tokens hiding literal color", `.a { --a: "/*"; color: #f00; --b: "*/"; }`, "literal_color"],
    ["quoted comment tokens hiding external url", `.a { --a: "/*"; background: url(https://evil.example/x); --b: "*/"; }`, "external_asset"],
    ["spaceless @import quote", `@import"https://evil.example/a.css";`, "external_asset"],
    ["comment-separated @import quote", `@import/**/"https://evil.example/a.css";`, "external_asset"],
    ["CSS named color", `.card { color: tomato; }`, "literal_color"],
    ["modern CSS color-mix()", `.card { background: color-mix(in srgb, var(--paper) 80%, black); }`, "literal_color"],
    ["modern CSS hwb()", `.card { color: hwb(120 10% 20%); }`, "literal_color"],
  ] as const) {
    const rep = inspectHomePageDesign([
      { path: "index.html", media_type: "text/html", text: `<main></main>` },
      { path: "styles.css", media_type: "text/css", text: css },
    ]);
    assert.equal(rep.ok, false, `${label}: must fail design check`);
    assert.ok(rep.issues.some(i => i.code === expectedCode), `${label}: must report ${expectedCode}`);
  }
  const unquotedExternalHtml = inspectHomePageDesign([
    { path: "index.html", media_type: "text/html", text: `<main><img src=https://evil.example/a.png></main>` },
  ]);
  assert.equal(unquotedExternalHtml.ok, false, "unquoted external HTML src must fail design check");
  assert.ok(unquotedExternalHtml.issues.some(i => i.code === "external_asset"));

  // 9. Retention (>20 versions protects active + based_on + last approved & prunes oldest unpinned; >20 pages refuses).
  // Seed other project so we also prove project deletion does not affect it.
  await post(other.project_id, "/api/home-pages/drafts/save", { draft: sampleDraft("另一个项目页面") });
  let latestVersion = 2;
  for (let i = 3; i <= HOME_PAGE_RETENTION.maxVersionsPerPage + 4; i++) {
    const res = await post(project.project_id, "/api/home-pages/drafts/save", {
      draft: sampleDraft(`迭代第 ${i} 版`, ` /* v${i} */`),
      page_id: v1.page_id,
      expected_version: latestVersion,
      // Point the latest draft at based_on: 2 once pruning starts (i >= 21) so v2 stays pinned while v3..v6 prune!
      ...(i >= HOME_PAGE_RETENTION.maxVersionsPerPage ? { based_on: 2 } : {}),
    });
    assert.equal(res.status, 200, await res.clone().text());
    latestVersion = ((await res.json()) as { version: HomePageVersion }).version.version;
  }
  const afterPrune = (await (await post(project.project_id, "/api/home-pages/read", {})).json()) as HomePageOverview;
  const v1PageVersions = afterPrune.versions.filter(v => v.page_id === v1.page_id).map(v => v.version);
  assert.ok(v1PageVersions.length <= HOME_PAGE_RETENTION.maxVersionsPerPage, `kept ${v1PageVersions.length} <= 20`);
  assert.ok(v1PageVersions.includes(1), "active & last-approved v1 is protected from pruning");
  assert.ok(v1PageVersions.includes(2), "based_on v2 is protected from pruning");
  assert.ok(v1PageVersions.includes(latestVersion), "latest version is kept");

  const inspectRes = await post(project.project_id, "/api/home-pages/inspect", { page_id: v1.page_id, version: latestVersion });
  assert.equal(inspectRes.status, 200);
  const inspected = (await inspectRes.json()) as { pruned: Array<{ version: number }> };
  assert.ok(inspected.pruned.length >= 1, "pruned versions are recorded for display");

  // Fill up to 20 pages, then the 21st page is refused with home.page_limit.
  const existingPages = new Set(afterPrune.versions.map(v => v.page_id)).size;
  for (let i = existingPages; i < HOME_PAGE_RETENTION.maxPagesPerProject; i++) {
    const res = await post(project.project_id, "/api/home-pages/drafts/save", { draft: sampleDraft(`页面 ${i + 1}`) });
    assert.equal(res.status, 200);
  }
  const overLimit = await post(project.project_id, "/api/home-pages/drafts/save", { draft: sampleDraft("第 21 个页面") });
  assert.equal(overLimit.status, 400);
  const overLimitBody = (await overLimit.json()) as { code?: string };
  assert.equal(overLimitBody.code, "home.page_limit");

  // 10. Deleting project clears its rows in home.db while preserving other project — and the personal space every Home has
  // (batch 106): it chose a page of its own, both choices read back from a fresh connection to the file, and only the project's go.
  const personalDraft = (await (await post(PERSONAL_SPACE_PROJECT_ID, "/api/home-pages/drafts/save", { draft: sampleDraft("个人空间首页") })).json()) as { version: HomePageVersion };
  const personalBefore = (await (await post(PERSONAL_SPACE_PROJECT_ID, "/api/home-pages/read", {})).json()) as HomePageOverview;
  const personalAdopt = await post(PERSONAL_SPACE_PROJECT_ID, "/api/home-pages/adopt", { page_id: personalDraft.version.page_id, version: 1,
    approved_actions: [QUERY_ACTION], request_id: "personal-adopt-v1", expected_revision: personalBefore.revision });
  assert.equal(personalAdopt.status, 200, await personalAdopt.clone().text());
  const personalChoice = { kind: "page", page_id: personalDraft.version.page_id, version: 1 };
  const projectChoice = ((await (await post(project.project_id, "/api/home-pages/read", {})).json()) as HomePageOverview).selection;
  const reread = (projectId: string) => withHomeDatabase(f.home, HOME_PAGES_HOME_TABLES, ({ reader }) => new HomePagesStore(reader, projectId).readOverview());
  assert.deepEqual(reread(PERSONAL_SPACE_PROJECT_ID).selection, personalChoice, "the personal space's choice is on disk");
  assert.deepEqual(reread(project.project_id).selection, projectChoice, "and the project's, kept apart");
  const hooks = projectDeletedHooksFor(f.home);
  const owner = hooks.owners().find(item => item.id === "home-pages");
  assert.ok(owner, "home-pages is registered in project-deleted-owners");
  await owner.clear(project.project_id);
  const afterClear = (await (await post(project.project_id, "/api/home-pages/read", {})).json()) as HomePageOverview;
  assert.deepEqual(afterClear.versions, []);
  const otherStill = (await (await post(other.project_id, "/api/home-pages/read", {})).json()) as HomePageOverview;
  assert.equal(otherStill.versions.length, 1);
  const personalAfter = reread(PERSONAL_SPACE_PROJECT_ID);
  assert.deepEqual(personalAfter.selection, personalChoice, "deleting a project leaves the personal space's choice");
  assert.deepEqual(personalAfter.versions.map(version => version.approval?.approved_actions), [[QUERY_ACTION]], "and its approval");
});

test("S-home-page-files SPC-11 ONB-28: tampered stored file bytes are refused by readFiles, preview, adopt, restore, and live session open; framed pages cannot read home page files", { timeout: 120_000 }, async t => {
  const f = await serveHomeRuntime(t);
  const project = await f.project("Tamper Detection");
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    f.request(`/projects/${project.project_id}${path}`, { method: "POST", body, headers });

  const { version: v1 } = (await (await post("/api/home-pages/drafts/save", { draft: sampleDraft("待核验页面") })).json()) as { version: HomePageVersion };
  const initial = (await (await post("/api/home-pages/read", {})).json()) as HomePageOverview;
  const adoptRes = await post("/api/home-pages/adopt", {
    page_id: v1.page_id,
    version: 1,
    approved_actions: [QUERY_ACTION],
    request_id: "adopt-before-tamper",
    expected_revision: initial.revision,
  });
  assert.equal(adoptRes.status, 200);
  const adopted = (await adoptRes.json()) as HomePageApprovalReceipt<"adopt">;

  // Live session opens cleanly BEFORE tampering, and refuses calling files/read through both direct route and action gateway.
  const liveSessionRes = await post("/api/home-pages/session", {});
  assert.equal(liveSessionRes.status, 200);
  const { page_session_id: liveSessionId } = (await liveSessionRes.json()) as { page_session_id: string };

  const filesDirectByFrame = await post("/api/home-pages/files/read", { page_id: v1.page_id, version: 1 }, {
    [HOME_PAGE_SESSION_HEADER]: liveSessionId,
  });
  assert.equal(filesDirectByFrame.status, 403);

  const filesViaGateway = await post("/api/home-pages/actions", {
    reference: { capability_id: "home.pages.files.read", version: 1, provider_id: "system.home" },
    input: { page_id: v1.page_id, version: 1 },
  }, { [HOME_PAGE_SESSION_HEADER]: liveSessionId });
  assert.equal(filesViaGateway.status, 403);

  // Tamper stored blob content directly in home.db (same sha256 primary key, altered content!).
  withHomeDatabase(f.home, HOME_PAGES_HOME_TABLES, ({ writer }) => {
    const jsFile = v1.files.find(file => file.path === "app.js")!;
    writer.prepare("UPDATE home_page_blobs SET content = ? WHERE sha256 = ?").run("alert('tampered!');", jsFile.sha256);
  });

  // Every read/preview/adopt/restore/session path MUST reject with home.page_file_mismatch!
  for (const [path, body] of [
    ["/api/home-pages/files/read", { page_id: v1.page_id, version: 1 }],
    ["/api/home-pages/preview", { page_id: v1.page_id, version: 1 }],
    ["/api/home-pages/adopt", { page_id: v1.page_id, version: 1, approved_actions: [QUERY_ACTION], request_id: "adopt-tampered", expected_revision: adopted.revision }],
    ["/api/home-pages/restore", { page_id: v1.page_id, version: 1, approved_actions: [QUERY_ACTION], request_id: "restore-tampered", expected_revision: adopted.revision }],
    ["/api/home-pages/session", {}],
  ] as const) {
    const res = await post(path, body);
    const payload = (await res.json()) as { code?: string };
    assert.equal(res.status, 409, `${path} status=${res.status} body=${JSON.stringify(payload)}`);
    assert.equal(payload.code, "home.page_file_mismatch", `${path} must refuse tampered bytes`);
  }
});

test("S-home-page-authority SPC-11 ONB-25 ONB-26: preview is query-only, live executes only declared+approved explicit-plugin actions, forged bodies/cross-project/wrong routes are refused, call log distinguishes home-page vs home-page-preview, and in-flight commands abort at beforeEffect() on revocation", { timeout: 120_000 }, async t => {
  const f = await serveHomeRuntime(t);
  const project = await f.project("Authority Isolation", ["risk"]);
  const other = await f.project("Foreign Project");
  const post = (projectId: string, path: string, body: unknown, headers: Record<string, string> = {}) =>
    f.request(`/projects/${projectId}${path}`, { method: "POST", body, headers });

  const riskView = (await f.host.inspectActions({
    actor_id: LOCAL_PERSON_ACTOR_ID,
    project_id: project.project_id,
    audience: "user", principal: { kind: "human", entry: "workbench" },
    permissions: ["risk:read", "risk:write"],
  }, project.reference)).find(v => v.capability_id === "risk.create");
  assert.ok(riskView, "risk.create@1 should be registered on project with risk plugin");
  const RISK_CREATE: ExactActionReference = {
    capability_id: riskView.capability_id,
    version: riskView.version,
    provider_id: riskView.provider.provider_id,
  };
  const RISK_INPUT = { title: "生成页记风险", statement: "测试经由获准生成首页动作网关写入", impact: "low", likelihood: "low" };

  // Reject saving a draft that declares an action without explicit `plugin` audience (e.g. agent/workflow-only delivery).
  const badDraftRes = await post(project.project_id, "/api/home-pages/drafts/save", {
    draft: sampleDraft("越权动作草稿", "", [AGENT_ONLY_ACTION]),
  });
  assert.ok(badDraftRes.status >= 400);
  const badBody = (await badDraftRes.json()) as { code?: string };
  assert.equal(badBody.code, "home.action_unavailable");

  // Save a valid draft declaring 1 query action + 1 real business command action (both explicitly `plugin` audience).
  const { version: v1 } = (await (await post(project.project_id, "/api/home-pages/drafts/save", {
    draft: sampleDraft("权限隔离页面", "", [QUERY_ACTION, RISK_CREATE]),
  })).json()) as { version: HomePageVersion };

  // 1. Preview session (`home-page-preview`): query succeeds, command is refused with ZERO side effects!
  const preview = (await (await post(project.project_id, "/api/home-pages/preview", { page_id: v1.page_id, version: 1 })).json()) as HomePagePreviewResult;
  const previewQuery = await post(project.project_id, "/api/home-pages/actions", {
    reference: QUERY_ACTION,
    input: {},
  }, { [HOME_PAGE_SESSION_HEADER]: preview.page_session_id });
  assert.equal(previewQuery.status, 200, await previewQuery.clone().text());

  const previewCommand = await post(project.project_id, "/api/home-pages/actions", {
    reference: RISK_CREATE,
    input: RISK_INPUT,
  }, { [HOME_PAGE_SESSION_HEADER]: preview.page_session_id });
  assert.equal(previewCommand.status, 403);

  // 2. Adopt v1 approving ONLY QUERY_ACTION (NOT RISK_CREATE).
  const overview = (await (await post(project.project_id, "/api/home-pages/read", {})).json()) as HomePageOverview;
  const adopted = (await (await post(project.project_id, "/api/home-pages/adopt", {
    page_id: v1.page_id,
    version: 1,
    approved_actions: [QUERY_ACTION],
    request_id: "adopt-query-only",
    expected_revision: overview.revision,
  })).json()) as HomePageApprovalReceipt<"adopt">;
  const { page_session_id: liveSessionId } = (await (await post(project.project_id, "/api/home-pages/session", {})).json()) as { page_session_id: string };

  // Approved query works; declared-but-unapproved command is refused!
  const liveQuery = await post(project.project_id, "/api/home-pages/actions", {
    reference: QUERY_ACTION,
    input: {},
  }, { [HOME_PAGE_SESSION_HEADER]: liveSessionId });
  assert.equal(liveQuery.status, 200);

  const liveUnapproved = await post(project.project_id, "/api/home-pages/actions", {
    reference: RISK_CREATE,
    input: RISK_INPUT,
  }, { [HOME_PAGE_SESSION_HEADER]: liveSessionId });
  assert.equal(liveUnapproved.status, 403);

  // Forged body fields (subject / project_id / page_id / version / actor_id) are refused.
  for (const extra of [
    { subject: { kind: "home-page", project_id: other.project_id, page_id: "x", version: 1 } },
    { project_id: other.project_id },
    { page_id: "other" },
    { version: 99 },
    { actor_id: "someone-else" },
  ]) {
    const forged = await post(project.project_id, "/api/home-pages/actions", {
      reference: QUERY_ACTION,
      input: {},
      ...extra,
    }, { [HOME_PAGE_SESSION_HEADER]: liveSessionId });
    assert.equal(forged.status, 400, `forged ${Object.keys(extra)[0]} must be rejected`);
  }

  // Cross-project gateway request with liveSessionId is refused.
  const crossProject = await post(other.project_id, "/api/home-pages/actions", {
    reference: QUERY_ACTION,
    input: {},
  }, { [HOME_PAGE_SESSION_HEADER]: liveSessionId });
  assert.equal(crossProject.status, 403);

  // Calling any other route with x-molis-home-page is refused at transport guard (POST and GET SSE streams alike).
  for (const forbiddenPath of ["/api/home-pages/read", "/api/home-pages/adopt", "/api/mainline/line", "/api/acceptance/read"]) {
    const res = await post(project.project_id, forbiddenPath, {}, { [HOME_PAGE_SESSION_HEADER]: liveSessionId });
    assert.equal(res.status, 403, `${forbiddenPath} with x-molis-home-page must be 403`);
  }
  for (const forbiddenGet of ["/api/attention", "/api/events"]) {
    const res = await f.request(`/projects/${project.project_id}${forbiddenGet}`, {
      method: "GET",
      headers: { [HOME_PAGE_SESSION_HEADER]: liveSessionId },
    });
    assert.equal(res.status, 403, `GET ${forbiddenGet} with x-molis-home-page must be 403`);
  }

  // Run a declared query in preview AND a real approved command in live so ActionCallLog records both subjects! The preview's undeclared
  // field is dropped before the handler (W1-b), so the query runs and its row names the dropped field.
  const previewUndeclared = await post(project.project_id, "/api/home-pages/actions", {
    reference: QUERY_ACTION,
    input: { unexpected: true },
  }, { [HOME_PAGE_SESSION_HEADER]: preview.page_session_id });
  assert.equal(previewUndeclared.status, 200, await previewUndeclared.clone().text());

  // Adopt v1 approving BOTH QUERY_ACTION and RISK_CREATE on a fresh request so we can run an approved command and check call log.
  const adoptWithCmd = (await (await post(project.project_id, "/api/home-pages/adopt", {
    page_id: v1.page_id,
    version: 1,
    approved_actions: [QUERY_ACTION, RISK_CREATE],
    request_id: "adopt-with-cmd-for-log",
    expected_revision: adopted.revision,
  })).json()) as HomePageApprovalReceipt<"adopt">;
  const { page_session_id: liveCmdSessionId } = (await (await post(project.project_id, "/api/home-pages/session", {})).json()) as { page_session_id: string };
  const liveCmdRes = await post(project.project_id, "/api/home-pages/actions", {
    reference: RISK_CREATE,
    input: RISK_INPUT,
  }, { [HOME_PAGE_SESSION_HEADER]: liveCmdSessionId });
  assert.equal(liveCmdRes.status, 200, await liveCmdRes.clone().text());
  const createdRisk = (await liveCmdRes.json()) as { risk?: { risk_id: string; title: string } };
  assert.equal(createdRisk.risk?.title, RISK_INPUT.title);

  // ActionCallLog (`logs/action-calls.jsonl`) distinguishes home-page vs home-page-preview subjects!
  const callLogLines = readFileSync(join(f.home, "logs/action-calls.jsonl"), "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map(line => JSON.parse(line) as { home_page?: string; capability_id?: string; undeclared_fields?: string[] });
  assert.ok(
    callLogLines.some(entry => entry.home_page === `home-page-preview:${project.project_id}/${v1.page_id}@1` && entry.undeclared_fields?.includes("unexpected")),
    `log records home-page-preview subject; saw: ${JSON.stringify(callLogLines.map(e => e.home_page))}`,
  );
  assert.ok(
    callLogLines.some(entry => entry.home_page === `home-page:${project.project_id}/${v1.page_id}@1`),
    `log records home-page subject; saw: ${JSON.stringify(callLogLines.map(e => e.home_page))}`,
  );

  // Switching back to basic immediately revokes liveCmdSessionId!
  const basicRes = await post(project.project_id, "/api/home-pages/select", {
    kind: "basic",
    request_id: "select-basic-revoke",
    expected_revision: adoptWithCmd.revision,
  });
  assert.equal(basicRes.status, 200);
  const afterRevoke = await post(project.project_id, "/api/home-pages/actions", {
    reference: QUERY_ACTION,
    input: {},
  }, { [HOME_PAGE_SESSION_HEADER]: liveCmdSessionId });
  assert.equal(afterRevoke.status, 403, "old live session is revoked immediately after selecting basic");

  // 3. In-flight command aborts at beforeEffect() when home selection changes (revocation mid-flight)!
  const dir = mkdtempSync(join(tmpdir(), "home-page-inflight-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lease = openHomeDatabase(dir, HOME_PAGES_HOME_TABLES);
  t.after(() => { lease.release(); releaseHeldHomeSqlite(dir); });
  const db = lease.connection.writer;

  const entered = deferred(), release = deferred();
  let writes = 0;
  const slowWriteDef: ActionDefinition<Record<string, never>, { ok: boolean }> = {
    capability_id: "fixture.home.slow_write",
    version: 1,
    operation: "command",
    action: {
      title: "慢写入",
      description: "在 beforeEffect 前挂起的测试写动作",
      kind: "operation",
      effect: "local_write",
      scope: "project",
      scheduling: "concurrent",
      audiences: ["user", "plugin"],
      permissions: [],
      subject_kinds: [],
      input_schema: { type: "object", properties: {} },
      output_schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] },
    },
  };
  const slowRef: ExactActionReference = { capability_id: slowWriteDef.capability_id, version: 1, provider_id: "4827fbc7-49e1-4763-b1a2-ef33b7036f57" };
  const actions = new ActionService();
  const registry = new HomePageSessionRegistry();
  const ports: HomePagesPorts = {
    withStore: (projectId, work) => work(new HomePagesStore(db, projectId)),
    discover: async caller => actions.discover({ ...caller, audience: "plugin" }),
    openPreviewSession: (caller, version) => ({ page_session_id: registry.openPreview(caller.project_id!, caller.actor_id, version).page_session_id }),
    onSelectionChanged: projectId => registry.revokeLiveProject(projectId),
  };
  actions.registerProvider({
    provider: { provider_id: "4827fbc7-49e1-4763-b1a2-ef33b7036f57", title: "Slow", kind: "system" },
    definitions: [slowWriteDef],
    handlers: [{
      ...slowWriteDef,
      handle: async ctx => {
        entered.resolve();
        await release.promise;
        await ctx.beforeEffect();
        writes += 1;
        return { ok: true };
      },
    }],
  });
  actions.registerProvider({
    provider: { provider_id: "system.home", title: "Home", kind: "system" },
    definitions: Object.values(homePageActions),
    handlers: homePageActionHandlers(ports),
  });

  const userCaller: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "p-inflight", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["home:read", "home:write"] };
  const saved = (await actions.invoke(userCaller, homePageActions.saveDraft, {
    draft: sampleDraft("在途取消页", "", [slowRef]),
  })) as { version: HomePageVersion };
  const ov = (await actions.invoke(userCaller, homePageActions.read, {})) as HomePageOverview;
  const rec = (await actions.invoke(userCaller, homePageActions.adopt, {
    page_id: saved.version.page_id,
    version: 1,
    approved_actions: [slowRef],
    request_id: "adopt-inflight",
    expected_revision: ov.revision,
  })) as HomePageApprovalReceipt<"adopt">;
  const live = registry.openLive("p-inflight", LOCAL_PERSON_ACTOR_ID, saved.version, [slowRef]);

  const inFlight = registry.invokeBySessionId({
    pageSessionId: live.page_session_id,
    projectId: "p-inflight",
    body: { reference: slowRef, input: {} },
    client: actions,
    permissions: [],
  });
  const expectRejected = assert.rejects(inFlight, (err: unknown) => err instanceof ActionError && (err.code === "home.session_invalid" || err.code === "actions.cancelled"));
  await entered.promise;
  // Switch back to basic while command is awaiting pre-beforeEffect!
  await actions.invoke(userCaller, homePageActions.select, {
    kind: "basic",
    request_id: "select-basic-inflight",
    expected_revision: rec.revision,
  });
  release.resolve();
  await expectRejected;
  assert.equal(writes, 0, "revoked in-flight home-page command MUST NOT commit side effects after beforeEffect()");
});

test("S-home-page-approval SPC-11 ONB-27: adopt and restore refuse agents, plugins, MCP, framed pages, and nested calls from another action handler (e.g. blueprints.adoption.apply/revert/remove)", { timeout: 120_000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), "home-page-approval-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lease = openHomeDatabase(dir, HOME_PAGES_HOME_TABLES);
  t.after(() => { lease.release(); releaseHeldHomeSqlite(dir); });
  const db = lease.connection.writer;

  const actions = new ActionService();
  const registry = new HomePageSessionRegistry();
  const ports: HomePagesPorts = {
    withStore: (projectId, work) => work(new HomePagesStore(db, projectId)),
    discover: async caller => actions.discover({ ...caller, audience: "plugin" }),
    openPreviewSession: (caller, version) => ({ page_session_id: registry.openPreview(caller.project_id!, caller.actor_id, version).page_session_id }),
    onSelectionChanged: projectId => registry.revokeLiveProject(projectId),
  };
  actions.registerProvider({
    provider: { provider_id: "system.home", title: "Home", kind: "system" },
    definitions: Object.values(homePageActions),
    handlers: homePageActionHandlers(ports),
  });

  // Register a wrapper action simulating `blueprints.adoption.apply` trying to nested-call `home.pages.adopt` / `restore`.
  const nestedWrapperDef: ActionDefinition<{ op: "adopt" | "restore"; page_id: string; expected_revision: string }, unknown> = {
    capability_id: "fixture.blueprints.nested_apply",
    version: 1,
    operation: "command",
    action: {
      title: "模拟场景嵌套采用",
      description: "在动作处理器内部嵌套调用首页采用或恢复",
      kind: "operation",
      effect: "local_write",
      scope: "project",
      audiences: ["user"],
      permissions: [],
      subject_kinds: [],
      input_schema: {
        type: "object",
        properties: {
          op: { enum: ["adopt", "restore"] },
          page_id: { type: "string" },
          expected_revision: { type: "string" },
        },
        required: ["op", "page_id", "expected_revision"],
      },
    },
  };
  actions.registerProvider({
    provider: { provider_id: "4b03d167-7f42-4830-997b-dc292dea7f9a", title: "Blueprints Fixture", kind: "system" },
    definitions: [nestedWrapperDef],
    handlers: [bindActionHandler(nestedWrapperDef, async (input, ctx) => {
      const target = input.op === "adopt" ? homePageActions.adopt : homePageActions.restore;
      return actions.invoke(
        { actor_id: ctx.actor_id, project_id: ctx.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["home:read", "home:write"] },
        target,
        { page_id: input.page_id, version: 1, approved_actions: [], request_id: `nested-${input.op}`, expected_revision: input.expected_revision },
      );
    })],
  });

  const userCaller: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "p-approval", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["home:read", "home:write"] };
  const saved = (await actions.invoke(userCaller, homePageActions.saveDraft, {
    draft: sampleDraft("需顶层批准页", "", []),
  })) as { version: HomePageVersion };
  const initial = (await actions.invoke(userCaller, homePageActions.read, {})) as HomePageOverview;
  assert.deepEqual(initial.selection, { kind: "basic" });

  // 1. Agent, plugin, MCP, workflow, delegated, host_plugin, and home_page callers MUST all be refused!
  const fakeHostPlugin = {
    plugin_id: "11a3b87e-8371-4d78-be69-f2ac5ceb27a1",
    install_id: "install-fixture",
    actor_id: LOCAL_PERSON_ACTOR_ID,
    project_id: "p-approval",
  } as HostPluginCaller;
  const forbiddenCallers: Array<[string, ActionCallContext]> = [
    ["agent", { ...userCaller, audience: "agent" }],
    ["plugin", { ...userCaller, audience: "plugin" }],
    ["mcp", { ...userCaller, audience: "mcp" }],
    ["workflow", { ...userCaller, audience: "workflow" }],
    ["delegated", { ...userCaller, delegated_by: "agent:assistant" }],
    ["host_plugin", { ...userCaller, host_plugin: fakeHostPlugin }],
    ["home_page", { ...userCaller, home_page: { kind: "home-page", project_id: "p-approval", page_id: saved.version.page_id, version: 1 } }],
    ["home_page_preview", { ...userCaller, home_page: { kind: "home-page-preview", project_id: "p-approval", page_id: saved.version.page_id, version: 1 } }],
  ];
  for (const [label, caller] of forbiddenCallers) {
    for (const def of [homePageActions.adopt, homePageActions.restore]) {
      await assert.rejects(
        actions.invoke(caller, def, {
          page_id: saved.version.page_id,
          version: 1,
          approved_actions: [],
          request_id: `bad-${label}-${def.capability_id}`,
          expected_revision: initial.revision,
        }),
        (err: unknown) => err instanceof ActionError && (err.code === "home.approval_forbidden" || err.code === "actions.forbidden"),
        `${label} calling ${def.capability_id} must be refused`,
      );
    }
  }

  // 2. Nested calls from inside another running action handler (simulating blueprints.adoption.apply/revert/remove) MUST be refused!
  for (const op of ["adopt", "restore"] as const) {
    await assert.rejects(
      actions.invoke(userCaller, nestedWrapperDef, {
        op,
        page_id: saved.version.page_id,
        expected_revision: initial.revision,
      }),
      (err: unknown) => err instanceof ActionError && err.code === "home.approval_forbidden",
      `nested ${op} inside another action must be refused via parent_action`,
    );
  }

  // Selection MUST remain basic after every single refusal!
  const after = (await actions.invoke(userCaller, homePageActions.read, {})) as HomePageOverview;
  assert.deepEqual(after.selection, { kind: "basic" });
  assert.equal(after.versions[0]!.approval, null);

  // 3. Direct HTTP refusal when a plugin page header tries /api/home-pages/adopt or /restore.
  const f = await serveHomeRuntime(t);
  const proj = await f.project("Plugin Refusal");
  const pluginsList = (await (await f.request("/api/settings/project-plugins")).json()) as { projects: Array<{ project_id: string; revision: string }> };
  const rev = pluginsList.projects.find(item => item.project_id === proj.project_id)!.revision;
  assert.equal((await f.request(`/api/settings/projects/${proj.project_id}/plugins`, { method: "POST", body: { plugin_id: "goals", expected_revision: rev } })).status, 200);
  const opened = (await (await f.request(`/projects/${proj.project_id}/api/host/plugin-pages`, { method: "POST", body: { plugin_id: "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891" } })).json()) as { page_id: string };
  const savedHttp = (await (await f.request(`/projects/${proj.project_id}/api/home-pages/drafts/save`, { method: "POST", body: { draft: sampleDraft("插件不能批", "", []) } })).json()) as { version: HomePageVersion };
  const ovHttp = (await (await f.request(`/projects/${proj.project_id}/api/home-pages/read`, { method: "POST", body: {} })).json()) as HomePageOverview;

  for (const header of ["x-molis-plugin-page", "x-molis-context-page"]) {
    for (const path of ["/api/home-pages/adopt", "/api/home-pages/restore", "/api/home-pages/select"]) {
      const refused = await f.request(`/projects/${proj.project_id}${path}`, {
        method: "POST",
        headers: { [header]: opened.page_id },
        body: path.endsWith("select")
          ? { kind: "basic", request_id: "plug-sel", expected_revision: ovHttp.revision }
          : { page_id: savedHttp.version.page_id, version: 1, approved_actions: [], request_id: "plug-app", expected_revision: ovHttp.revision },
      });
      assert.equal(refused.status, 403, `${header} ${path} must be 403`);
    }
  }
  const ovAfter = (await (await f.request(`/projects/${proj.project_id}/api/home-pages/read`, { method: "POST", body: {} })).json()) as HomePageOverview;
  assert.deepEqual(ovAfter.selection, { kind: "basic" });
});

test("UPP-06 #home-pages-owner: real project deletion preserves personal space home page, onboarding does not overwrite it, and cross-partition page_id/receipt access is refused", { timeout: 120_000 }, async t => {
  const f = await serveHomeRuntime(t);
  const projectA = await f.project("Home Pages E2E Delete");
  const post = (partitionId: string, path: string, body: unknown) =>
    f.request(`/projects/${partitionId}${path}`, { method: "POST", body });
  const reread = (partitionId: string) => {
    return withHomeDatabase(f.home, HOME_PAGES_HOME_TABLES, ({ reader }) => new HomePagesStore(reader, partitionId).readOverview());
  };

  // 1. Save + adopt distinct home pages in both `personal` and `projectA`.
  const personalDraft1 = (await (await post(PERSONAL_SPACE_PROJECT_ID, "/api/home-pages/drafts/save", { draft: sampleDraft("个人主页一") })).json()) as { version: HomePageVersion };
  await post(PERSONAL_SPACE_PROJECT_ID, "/api/home-pages/drafts/save", {
    draft: sampleDraft("个人主页二"), page_id: personalDraft1.version.page_id, expected_version: 1, based_on: 1,
  });
  const personalInit = (await (await post(PERSONAL_SPACE_PROJECT_ID, "/api/home-pages/read", {})).json()) as HomePageOverview;
  const personalAdoptReqId = "personal-adopt-isolated-v1";
  const personalAdopted = await post(PERSONAL_SPACE_PROJECT_ID, "/api/home-pages/adopt", {
    page_id: personalDraft1.version.page_id, version: 1, approved_actions: [QUERY_ACTION],
    request_id: personalAdoptReqId, expected_revision: personalInit.revision,
  });
  assert.equal(personalAdopted.status, 200, await personalAdopted.clone().text());

  const projectDraft1 = (await (await post(projectA.project_id, "/api/home-pages/drafts/save", { draft: sampleDraft("项目 A 主页一") })).json()) as { version: HomePageVersion };
  await post(projectA.project_id, "/api/home-pages/drafts/save", {
    draft: sampleDraft("项目 A 主页二"), page_id: projectDraft1.version.page_id, expected_version: 1, based_on: 1,
  });
  const projectInit = (await (await post(projectA.project_id, "/api/home-pages/read", {})).json()) as HomePageOverview;
  const projectAdoptReqId = "project-a-adopt-isolated-v1";
  const projectAdopted = await post(projectA.project_id, "/api/home-pages/adopt", {
    page_id: projectDraft1.version.page_id, version: 1, approved_actions: [QUERY_ACTION],
    request_id: projectAdoptReqId, expected_revision: projectInit.revision,
  });
  assert.equal(projectAdopted.status, 200, await projectAdopted.clone().text());

  const personalChoice = { kind: "page", page_id: personalDraft1.version.page_id, version: 1 };
  const projectChoice = { kind: "page", page_id: projectDraft1.version.page_id, version: 1 };
  assert.deepEqual(reread(PERSONAL_SPACE_PROJECT_ID).selection, personalChoice);
  assert.deepEqual(reread(projectA.project_id).selection, projectChoice);

  // 2. Cross-partition `page_id` & `approval_request` receipt isolation in both directions.
  const personalCurrent = (await (await post(PERSONAL_SPACE_PROJECT_ID, "/api/home-pages/read", {})).json()) as HomePageOverview;
  const projectCurrent = (await (await post(projectA.project_id, "/api/home-pages/read", {})).json()) as HomePageOverview;
  for (const [callerPartition, foreignPageId, callerRevision, foreignReqId] of [
    [projectA.project_id, personalDraft1.version.page_id, projectCurrent.revision, personalAdoptReqId],
    [PERSONAL_SPACE_PROJECT_ID, projectDraft1.version.page_id, personalCurrent.revision, projectAdoptReqId],
  ] as const) {
    assert.equal((await post(callerPartition, "/api/home-pages/files/read", { page_id: foreignPageId, version: 1 })).status, 404);
    assert.equal((await post(callerPartition, "/api/home-pages/preview", { page_id: foreignPageId, version: 1 })).status, 404);
    assert.equal((await post(callerPartition, "/api/home-pages/diff", { page_id: foreignPageId, from_version: 1, to_version: 2 })).status, 404);
    assert.equal((await post(callerPartition, "/api/home-pages/adopt", {
      page_id: foreignPageId, version: 1, approved_actions: [QUERY_ACTION], request_id: foreignReqId, expected_revision: callerRevision,
    })).status, 404);
    assert.equal((await post(callerPartition, "/api/home-pages/restore", {
      page_id: foreignPageId, version: 1, approved_actions: [QUERY_ACTION], request_id: `cross-restore-${callerPartition}`, expected_revision: callerRevision,
    })).status, 404);
    const receiptProbe = (await (await post(callerPartition, "/api/home-pages/read", {
      queries: [{ by: "approval_request", operation: "adopt", request_id: foreignReqId }],
    })).json()) as Extract<HomePageReadResult, { results: unknown }>;
    assert.equal(receiptProbe.results[0]?.kind, "missing", `${callerPartition} cannot read another partition's approval receipt`);
  }

  // 3. U11 first-run blank start (`/api/onboarding/personal`) never overwrites an existing personal home page selection.
  const onboarding = await f.request("/api/onboarding/personal", { method: "POST", body: {} });
  assert.equal(onboarding.status, 200, await onboarding.clone().text());
  const personalAfterOnboarding = reread(PERSONAL_SPACE_PROJECT_ID);
  assert.deepEqual(personalAfterOnboarding.selection, personalChoice, "onboarding leaves personal space home page choice untouched");
  assert.deepEqual(personalAfterOnboarding.versions.find(v => v.version === 1)?.approval?.approved_actions, [QUERY_ACTION]);

  // 4. End-to-end deletion via the real HTTP project deletion service clears projectA's rows while keeping personal intact.
  const deleted = await f.request(`/api/settings/projects/${encodeURIComponent(projectA.project_id)}/delete`, {
    method: "POST",
    body: { delete_confirmed: true, idempotency_key: "home-pages-e2e-delete-project-a", output_files: "keep" },
  });
  assert.equal(deleted.status, 200, await deleted.clone().text());
  const projectAfterDelete = reread(projectA.project_id);
  assert.deepEqual(projectAfterDelete.selection, { kind: "basic" }, "deleted project's home page selection is cleared");
  assert.deepEqual(projectAfterDelete.versions, [], "deleted project's home page versions are cleared");
  const personalAfterDelete = reread(PERSONAL_SPACE_PROJECT_ID);
  assert.deepEqual(personalAfterDelete.selection, personalChoice, "real project deletion leaves personal space home page selection intact");
  assert.deepEqual(personalAfterDelete.versions.find(v => v.version === 1)?.approval?.approved_actions, [QUERY_ACTION],
    "real project deletion leaves personal space approval intact");
});

test("SPC-11 113-4② adopting reads, waits outside the borrow, then writes against what it read: a selection another call changed in between is refused and nothing is written", async t => {
  const dir = mkdtempSync(join(tmpdir(), "home-page-race-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lease = openHomeDatabase(dir, HOME_PAGES_HOME_TABLES);
  t.after(() => { lease.release(); releaseHeldHomeSqlite(dir); });
  const db = lease.connection.writer, projectId = "p-race", store = () => new HomePagesStore(db, projectId);
  const mine = store().saveDirectDraft({ draft: sampleDraft("我要采用的页", "", []), author: "person" });
  const theirs = store().saveDirectDraft({ draft: sampleDraft("别处采用的页", "", []), author: "person" });
  const before = store().selectionState().revision;
  const ports: HomePagesPorts = { withStore: (partition, work) => work(new HomePagesStore(db, partition)), discover: async () => [],
    openPreviewSession: () => { throw new Error("not used"); } };
  // While this adoption waits in beforeEffect() (outside the borrow), another call adopts a different page.
  const caller: ActionExecutionContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["home:read", "home:write"],
    beforeEffect: async () => {
      assert.equal(db.isTransaction, false, "nothing is borrowed in a transaction while the adoption waits");
      store().approveAndSelect({ operation: "adopt", actor_id: LOCAL_PERSON_ACTOR_ID, page_id: theirs.page_id, version: 1, approved_actions: [],
        request_id: "adopted-elsewhere", expected_revision: before });
    } };
  await assert.rejects(approveHomePage("adopt", caller, ports, { page_id: mine.page_id, version: 1, approved_actions: [], request_id: "race-adopt", expected_revision: before }),
    { code: "home.revision_conflict" });
  assert.deepEqual(store().selectionState().selection, { kind: "page", page_id: theirs.page_id, version: 1 }, "the other call's choice stands");
  assert.equal(store().readApprovalReceipt(LOCAL_PERSON_ACTOR_ID, "adopt", "race-adopt"), null, "the refused adoption wrote no receipt");
});
