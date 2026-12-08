import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LocalProjectDatabase, MolisWorkLocalHost, installHostUiText, molisWorkHostProjectReference, openPersonSettings, runWithLocale } from "@molis-ai/molis-work-app-local-host";
import { withMolisWorkProjectCatalog as withCatalog } from "@molis-ai/molis-work-app-desktop";
import { ActionError, LOCAL_PERSON_ACTOR_ID, bindActionClient, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { agentCollaborationActions } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import type { AcceptanceView } from "@molis-ai/molis-work-contracts/modules/acceptance";
import type { PluginPersonSettingsDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import { compileActionSchema } from "@molis-ai/molis-work-kernel";
import { createLocaleMemory, UI_LOCALE_FILE, UI_LOCALE_RELATIVE_PATH } from "../horizontal/appearance/dist/locale-memory.js";
import { isSelection } from "../horizontal/appearance/dist/state.js";
import { createSurfaceCorrections } from "@molis-ai/molis-work-service-surfaces";
import type { MemoryCaller } from "@molis-ai/molis-work-service-memory";
import { validateKnowledgeGraph } from "../plugins/native/cognia/dist/sync-validation.js";
import { goalsActions } from "@molis-ai/molis-work-plugin-goals";
import { renderRequirementColumn } from "../apps/workbench/dist/work-acceptance-parts.js";
import { positionCorrection } from "../apps/local-host/dist/surface-position-correction.js";
import { finishPage, pageByKey, pageSize } from "../plugins/native/goals/dist/pagination.js";
import { memoryServiceHome } from "./fixtures/memory-service-home.js";
import { openCogniaStore } from "./fixtures/plugin-home-stores.js";
import { openIssuesSyncStore } from "./fixtures/plugin-sync-stores.js";

test("P1-17 single-user local saves succeed without version or with stale version across Memory, Issues, Workspace/Projects, PersonSettings, Cognia, Surfaces, and Goals", { timeout: 60_000 }, async t => {
  // 1. Memory: update / renew succeed without expected_version; explicit stale expected_version still conflicts (S-assistant-memory-management).
  let memNow = Date.parse("2026-12-08T00:00:00.000Z");
  const memEnv = await memoryServiceHome(t, { projects: ["proj-cas"], now: () => new Date(memNow) });
  const memory = await memEnv.open();
  const personCaller = (op: string): MemoryCaller => ({
    actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "proj-cas", consumer: "ui", purpose: "management", person: true, operation_id: op,
  });
  const written = await memory.write(personCaller("mem-write-1"), { scope: "project", kind: "preference", text: "Prefer pnpm" });
  const memoryId = written.memory!.memory_id;
  const v2 = await memory.change(personCaller("mem-upd-1"), { memory_id: memoryId, action: "update", text: "Prefer pnpm v2" });
  assert.equal(v2.memory?.text, "Prefer pnpm v2");
  await assert.rejects(
    memory.change(personCaller("mem-upd-stale"), { memory_id: memoryId, action: "update", text: "Stale v3", expected_version: 1 }),
    { code: "memory.conflict" },
  );
  const v3 = await memory.change(personCaller("mem-upd-2"), { memory_id: memoryId, action: "update", text: "Prefer pnpm v3", expected_version: v2.memory!.version });
  assert.equal(v3.memory?.text, "Prefer pnpm v3");
  const expWritten = await memory.write(personCaller("mem-write-exp"), {
    scope: "project", kind: "convention", text: "Expiring note", expires_at: new Date(memNow + 1000).toISOString(),
  });
  const expId = expWritten.memory!.memory_id;
  memNow += 2000;
  const firstRenewal = new Date(memNow + 10_000).toISOString();
  const renewed = await memory.change(personCaller("mem-renew-1"), { memory_id: expId, action: "renew", expires_at: firstRenewal });
  assert.equal(renewed.memory?.expires_at, firstRenewal);
  memNow += 20_000;
  const secondRenewal = new Date(memNow + 86_400_000).toISOString();
  await assert.rejects(
    memory.change(personCaller("mem-renew-stale"), { memory_id: expId, action: "renew", expires_at: secondRenewal, expected_version: 1 }),
    { code: "memory.conflict" },
  );
  const renewedCurrent = await memory.change(personCaller("mem-renew-2"), { memory_id: expId, action: "renew", expires_at: secondRenewal });
  assert.equal(renewedCurrent.memory?.expires_at, secondRenewal);

  // 2. Issues: update and delete succeed without expected_version or with stale expected_version.
  const root = mkdtempSync(join(tmpdir(), "b1131-remediation-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const issuesOwner = openIssuesSyncStore(join(root, "issues-home"), "alice");
  t.after(() => issuesOwner.close());
  const issueCaller = {
    actor_id: "alice", project_id: null, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const },
    permissions: ["issues:read", "issues:write"], beforeEffect: async () => {},
  };
  const issue = await issuesOwner.store.create({ title: "Initial", type: "bug", description: "desc" }, issueCaller);
  const issueV2 = await issuesOwner.store.update({ id: issue.id, title: "No version" }, issueCaller);
  assert.equal(issueV2.title, "No version");
  assert.equal(issueV2.version, 2);
  const issueV3 = await issuesOwner.store.update({ id: issue.id, expected_version: 1, title: "Stale version ok" }, issueCaller);
  assert.equal(issueV3.title, "Stale version ok");
  assert.equal(issueV3.version, 3);
  const deleted = await issuesOwner.store.delete({ id: issue.id, expected_version: 1 }, issueCaller);
  assert.equal(deleted.deleted, true);

  // 3. Projects / Workspace: directory change, plugin membership, and project rename succeed without expected_revision / expectedDisplayName.
  const projectsHome = join(root, "projects-home");
  const extraDir = join(root, "extra-dir");
  mkdirSync(extraDir, { recursive: true });
  await withCatalog({ homeDirectory: projectsHome }, async catalog => {
    const project = await catalog.createProject({ display_name: "Alpha", actor_id: LOCAL_PERSON_ACTOR_ID });
    const dirs1 = catalog.changeDirectories({
      project_id: project.project_id, actor_id: LOCAL_PERSON_ACTOR_ID,
      change: { kind: "add", workspace_path: extraDir },
    });
    assert.ok(dirs1.directories.some(d => d.canonical_path.endsWith("extra-dir")));
    const dirs2 = catalog.changeDirectories({
      project_id: project.project_id, actor_id: LOCAL_PERSON_ACTOR_ID,
      expected_revision: "stale-revision",
      change: { kind: "set_instructions", off: true },
    });
    assert.equal(dirs2.instructions.off, true);
    const mem1 = catalog.setProjectPlugin(project.project_id, LOCAL_PERSON_ACTOR_ID, { plugin_id: "todo", enabled: true });
    assert.ok(mem1.plugins.includes("todo"));
    const mem2 = catalog.setPartitionPlugins(project.project_id, LOCAL_PERSON_ACTOR_ID, {
      expected_revision: "stale-revision",
      changes: [{ plugin_id: "pages", enabled: true }],
    });
    assert.ok(mem2.plugins.includes("pages"));
    const renamed1 = catalog.renameProject(project.project_id, "Beta", LOCAL_PERSON_ACTOR_ID);
    assert.equal(renamed1.display_name, "Beta");
    const renamed2 = catalog.renameProject(project.project_id, "Gamma", LOCAL_PERSON_ACTOR_ID, "Alpha");
    assert.equal(renamed2.display_name, "Gamma");
  });

  // 4. PersonSettings: set succeeds without expected_revision and with stale expected_revision.
  const personSettings = openPersonSettings(join(root, "ps-home"));
  t.after(() => personSettings.close());
  const psCaller: ActionCallContext = {
    actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [], project_id: null,
  };
  const psDecl: PluginPersonSettingsDeclaration = { keys: [{ key: "theme", kind: "preference", portable: true }] };
  const psOwner = { install_id: "inst-1", plugin_id: "plugin-1" };
  assert.equal(personSettings.set(psCaller, psOwner, psDecl, "theme", "light").revision, 1);
  assert.equal(personSettings.set(psCaller, psOwner, psDecl, "theme", "dark", { expected_revision: 0 }).revision, 2);

  // 5. Cognia: updateMaterial succeeds without etag while explicit stale etag refuses overwrite (C-12); validateKnowledgeGraph accepts >100K draft body.
  const cogniaHome = join(root, "cognia-home");
  mkdirSync(cogniaHome, { recursive: true });
  const cognia = openCogniaStore(cogniaHome);
  t.after(() => cognia.close());
  const mat = cognia.createMaterial({ title: "Note", body: "v1" });
  const mat2 = cognia.updateMaterial(mat.id, { title: "Note 2", body: "v2" });
  assert.equal(mat2.revision, 2);
  assert.throws(() => cognia.updateMaterial(mat.id, { title: "Note 3", body: "v3" }, "0".repeat(64)), { code: "cognia.conflict" });
  const mat3 = cognia.updateMaterial(mat.id, { title: "Note 3", body: "v3" }, cognia.detail(mat.id).etag);
  assert.equal(mat3.revision, 3);
  const bigDraftGraph = validateKnowledgeGraph({
    domains: [], sources: [], materials: [], versions: [],
    drafts: [{
      archived: 0,
      draft: {
        id: "draft-1", title: "Long draft", body: "x".repeat(120_000), domain_id: null,
        references: [], mode: "synthesize", saved_id: null, created_at: new Date().toISOString(),
      },
    }],
  });
  assert.equal(bigDraftGraph.drafts[0]?.draft.body.length, 120_000);

  // 6. Surfaces: correction succeeds without expected_revision and with stale expected_revision; positionCorrection allows omitting expected_revision.
  const surfDb = new LocalProjectDatabase(join(root, "surfaces.db"));
  t.after(() => surfDb.close());
  const surfStore = createSurfaceCorrections(surfDb.db, { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user" });
  const slot = { kind: "plugin-slot" as const, plugin_id: "p1", slot_id: "s1" };
  const active = { beforeEffect: async () => {}, current: () => {} };
  assert.deepEqual(await surfStore.correct({ slot, correction: "form", form: "row" }, active, () => "2026-12-08T00:00:00.000Z"), { corrections_revision: "1" });
  assert.deepEqual(await surfStore.correct({ slot, expected_revision: "0", correction: "form", form: "card" }, active, () => "2026-12-08T00:00:00.000Z"), { corrections_revision: "2" });
  assert.deepEqual(positionCorrection({ correction: "reset" }), { correction: "reset" });

  // 7. Goals: active without reason + trash without user_confirmed succeed.
  const goalsHome = join(root, "goals-home");
  const goalProj = await withCatalog({ homeDirectory: goalsHome }, async c => {
    const created = await c.createProject({ display_name: "Goals P1-17", actor_id: LOCAL_PERSON_ACTOR_ID });
    c.addProjectPlugin({ project_id: created.project_id, plugin_id: "goals", actor_id: LOCAL_PERSON_ACTOR_ID });
    return created;
  });
  const goalRef = molisWorkHostProjectReference({ projectId: goalProj.project_id, databasePath: goalProj.database_path });
  const host = new MolisWorkLocalHost({ homeDirectory: goalsHome, membersWithoutCatalog: "every shipped plugin", completeText: null });
  t.after(async () => { await host.closeProject(goalRef); await host.close(); });
  const goalCaller: ActionCallContext = {
    actor_id: LOCAL_PERSON_ACTOR_ID, project_id: goalProj.project_id, audience: "user",
    principal: { kind: "human", entry: "workbench" }, permissions: ["goals:read", "goals:write"],
  };
  const goalActions = bindActionClient(host.actionClient(goalRef), () => goalCaller);
  await goalActions.invoke(goalsActions.create, { goal_id: "g1", title: "Goal 1", outcome: "Done", requirements: [], idempotency_key: "c1" });
  const activeRes = await goalActions.invoke(goalsActions.active, { goal_id: "g1", idempotency_key: "a1" });
  assert.equal(activeRes.active_goal_id, "g1");
  const trashRes = await goalActions.invoke(goalsActions.trash, { goal_id: "g1", trashed: true, idempotency_key: "t1" });
  assert.equal(trashRes.status, "trashed");

  // 8. Agent collaboration schema: skip and remove-scope do NOT require reason.
  const validateRevise = compileActionSchema(agentCollaborationActions.revise.action.input_schema);
  assert.equal(validateRevise({ runtime_id: "r1", session_id: "s1", run_id: "run1", expected_version: 1, amendment: { kind: "skip", node: "step-1" } }), true);
  assert.equal(validateRevise({ runtime_id: "r1", session_id: "s1", run_id: "run1", expected_version: 1, amendment: { kind: "remove-scope", node: "step-2" } }), true);
});

test("P0-05 D-35 work-acceptance-parts renders reporter, method, and observed outcome without tier labels or maxlength truncation", () => {
  installHostUiText();
  const view: AcceptanceView = {
    subject: { provider_id: "system.assistant", subject: { kind: "assistant.work", id: "w-1" } },
    version: "v2",
    round: 2,
    changes: null,
    counts: { total: 1, verified: 1, needs_person: 1, accepted: 0, satisfied: 0 },
    complete: false,
    review_reference: { owner: { kind: "trusted-decision", project_id: "proj-1", scope: "project", provider_id: "system.acceptance" }, id: "rev-1", version: "1" },
    requirements: [{
      id: "req-1",
      version: 1,
      statement: "Build passes cleanly",
      expected: null,
      part: null,
      requires_person: true,
      stands_on: "v2",
      verified: true,
      gap: null,
      person: "pending",
      awaiting_voucher: false,
      satisfied: false,
      carried: false,
      recheck: null,
      check: {
        requirement_version: 1,
        kind: "engineering",
        reported_by: "agent:builder-1",
        checked_version: "v2",
        method: "pnpm test",
        observed: "42/42 passing",
        verdict: "supports",
        gap: null,
        evidence: [],
        reported_at: "2026-12-08T00:00:00.000Z",
      },
      hands_on: null,
      decision: null,
      history: [{
        type: "check",
        at: "2026-12-08T00:00:00.000Z",
        requirement_version: 1,
        kind: "engineering",
        reported_by: "agent:builder-1",
        checked_version: "v2",
        method: "pnpm test",
        observed: "42/42 passing",
        verdict: "supports",
        gap: null,
        evidence: [],
        reported_at: "2026-12-08T00:00:00.000Z",
      }],
    }],
  };
  for (const locale of ["zh", "en", "ja"] as const) {
    const html = runWithLocale(locale, () => renderRequirementColumn(view, { returning: "req-1", editing: null, adding: false, busy: false, error: "" }));
    assert.ok(html.includes("agent:builder-1"), `${locale}: displays who reported`);
    assert.ok(html.includes("pnpm test"), `${locale}: displays what ran`);
    assert.ok(html.includes("42/42 passing"), `${locale}: displays observed outcome`);
    assert.doesNotMatch(html, /self_only|machine_checked|peer_reviewed|self_reported/, `${locale}: zero tier jargon`);
    assert.doesNotMatch(html, /maxlength=/, `${locale}: no maxlength truncation on textareas`);
    const addingHtml = runWithLocale(locale, () => renderRequirementColumn(view, { returning: null, editing: null, adding: true, busy: false, error: "" }));
    assert.doesNotMatch(addingHtml, /maxlength=/, `${locale}: no maxlength truncation on add textarea`);
  }
});

test("P2-04/P2-05 HEIC accept, locale-memory schema_version 2 tolerance, appearance state unknown keys, and goals pagination page_size<=0 guard", () => {
  // 1. HEIC/HEIF in assistant-attachments accept string.
  const attachmentsSrc = readFileSync("apps/workbench/src/scripts/client/assistant-attachments.ts", "utf8");
  assert.match(attachmentsSrc, /\.heic,\.heif,image\/heic,image\/heif/);

  // 2. locale-memory tolerates schema_version: 2 and unknown fields (matching Rust BLIND-08).
  const home = mkdtempSync(join(tmpdir(), "b1131-locale-v2-"));
  try {
    const target = join(home, UI_LOCALE_RELATIVE_PATH);
    mkdirSync(join(home, "config"), { recursive: true });
    writeFileSync(target, JSON.stringify({ schema_version: 2, locale: "ja", written_by: "future-version" }));
    assert.deepEqual(UI_LOCALE_FILE.parse({ schema_version: 2, locale: "ja", extra: true }), { locale: "ja" });
    const errors: unknown[] = [];
    const memory = createLocaleMemory(home, {
      defaultLocale: "zh",
      isSupported: (v): v is "zh" | "en" | "ja" => v === "zh" || v === "en" || v === "ja",
      readFailed: (_file, error) => errors.push(error),
      writeFailed: () => {},
      writeSucceeded: () => {},
    });
    assert.equal(memory.read(), "ja");
    assert.equal(memory.lastUsed(), "ja");
    assert.deepEqual(errors, []);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }

  // 3. Appearance state isSelection tolerates unknown extension fields.
  assert.equal(isSelection({
    skin: { id: "paper", revision: 1, future_skin_hint: "x" },
    font: { policy: "follow-skin", future_font_hint: 2 },
    mono: null,
    future_root_field: true,
  }), true);

  // 4. Goals pagination rejects page_size <= 0 / non-integer instead of crashing or returning empty cursor loops.
  for (const bad of [0, -1, -50, 1.5, Number.NaN]) {
    assert.throws(() => pageSize({ page_size: bad }), (err: unknown) => err instanceof ActionError && err.code === "actions.input_invalid", `pageSize(${bad}) must throw invalid`);
    assert.throws(() => finishPage(["a", "b"], bad, (x) => x), (err: unknown) => err instanceof ActionError && err.code === "actions.input_invalid", `finishPage(${bad}) must throw invalid`);
    assert.throws(() => pageByKey(["a", "b"], { page_size: bad }, (x) => x), (err: unknown) => err instanceof ActionError && err.code === "actions.input_invalid", `pageByKey(${bad}) must throw invalid`);
  }
  assert.deepEqual(pageByKey(["a", "b", "c"], { page_size: 2 }, (x) => x), { items: ["a", "b"], next_cursor: "b" });
  assert.deepEqual(pageByKey(["a", "b", "c"], { page_size: 2, cursor: "b" }, (x) => x), { items: ["c"], next_cursor: null });
});
