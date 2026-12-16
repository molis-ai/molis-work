import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { MEMORY_PERMISSIONS, memoryActions, type MemoryPrefs } from "@molis-ai/molis-work-contracts/services/memory";
import { acquireStorageOwner, openHomeSqliteDatabase, homeSqlitePath } from "@molis-ai/molis-work-storage";
import { MemoryService, isCompletePrefs, type MemoryCaller, initializeMemoryForgetting, openMemoryLedger, MEMORY_LEDGER_STORE } from "@molis-ai/molis-work-service-memory";
import { installHostUiText, runWithLocale, MolisWorkLocalHost, ensureSystemAgentService, prologueMemoryBackend, hostTextGeneration, ASSISTANT_STORE_NAME, AssistantStore } from "@molis-ai/molis-work-app-local-host";
import { createDesktopWebCore, MolisWorkServer, openMolisWorkProjectCatalog, withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { homeBusinessTree, homeStorageTree } from "./fixtures/home-storage-files.js";

import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import type { AgentMemorySourceSnapshot } from "@molis-ai/molis-work-contracts/services/agent-host";
import { connectorAssistantModel, untilSetup } from "./fixtures/connector-assistant-model.js";
import { parseFencedMaterials } from "./fixtures/fenced-materials.js";

const PROJECT_A = "project-onboarding-08c01264-6d29-48fb-a16c-4a27c71fac38";
const person: MemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: PROJECT_A, consumer: "ui", person: true };
const worker: MemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: PROJECT_A, consumer: "agent" };
const automatic = { scope: "project" as const, text: "以后周报把风险放在前面", kind: "convention" as const,
  basis: "repeated" as const, why: "两项独立工作中重复提出", from: "extraction" as const };
const originalPrefs = { enabled: true, task_recall: true, form: true, auto: true, auto_merge: true, learn_from_work: true, learn_from_ui: true,
  consumers: { assistant: true, agent: true, ui: true, plugin: true, mcp: false }, plugins: {}, class_restrictions: [] };

function scratch(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "molis-memory-initialization-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

function initializeFreshForgetting(home: string) {
  const owner = acquireStorageOwner(join(home, "agent-runtime"));
  try { initializeMemoryForgetting({ homeDirectory: home, storageOwner: owner, assertCurrent() {} }); }
  finally { owner.release(); }
}

test("an installer cannot admit existing decisions, ledger files or links as program directories", t => {
  for (const name of ["memory-forgetting.json", "home", "security", "storage-space.json", "run"]) {
    const home = scratch(t);
    const owner = acquireStorageOwner(join(home, "agent-runtime"));
    try {
      if (name === "run") symlinkSync(join(home, "agent-runtime"), join(home, name));
      else if (name === "home" || name === "security") mkdirSync(join(home, name));
      else writeFileSync(join(home, name), "preserve");
      assert.throws(() => initializeMemoryForgetting({ homeDirectory: home, storageOwner: owner, assertCurrent() {} },
        () => true), { code: "memory.forgetting_invalid" });
      if (name !== "memory-forgetting.json") assert.equal(existsSync(join(home, "memory-forgetting.json")), false);
    } finally { owner.release(); }
  }
});

async function open(home: string) {
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  const withCatalog = host.configurePersonalPlanning(home, withMolisWorkProjectCatalog);
  const agents = ensureSystemAgentService(host, home, withCatalog);
  await agents.ready;
  const ledger = openMemoryLedger({ homeDirectory: home });
  const service = new MemoryService({ ledger, backend: prologueMemoryBackend(async () => agents.agentHost.adapter("prologue").memory!) });
  const actions = bindActionClient(host.homeActionClient(), () => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null,
    audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [...MEMORY_PERMISSIONS] }));
  return { host, withCatalog, service, ledger, actions, adapter: agents.agentHost.adapter("prologue"), close: async () => { ledger.close(); await host.close(); } };
}

async function createProject(home: string) {
  await withMolisWorkProjectCatalog({ homeDirectory: home }, catalog => catalog.createProject({
    project_id: PROJECT_A, display_name: "采用后项目", actor_id: LOCAL_PERSON_ACTOR_ID,
  }));
}

/** Two real, completed Node Runs own the originals; the production SourcePort independently verifies them. */
async function learnedAutomatic(home: string, env: Awaited<ReturnType<typeof open>>) {
  const db = openHomeSqliteDatabase(home, ASSISTANT_STORE_NAME), store = new AssistantStore(db);
  const owner = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: PROJECT_A, plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID };
  const project = await env.withCatalog({ homeDirectory: home }, catalog => catalog.getProject(PROJECT_A));
  const sources: AgentMemorySourceSnapshot[] = [];
  try {
    for (let index = 0; index < 2; index++) {
      const session = await env.adapter.createSession({ ...owner, workspace: "none", title: "原始约定", role_id: "assistant" });
      const work = store.create({ actor_id: owner.actor_id, title: "原始约定", scope: owner.project_id,
        project_ref: { project_id: owner.project_id, storage_key: project.database_path }, origin: null });
      store.update(owner.actor_id, work.work_id, null, { session_id: session.session_id });
      const original_input = { input_id: crypto.randomUUID(), text: automatic.text, written_by: "person" as const, occurred_at: new Date().toISOString() };
      const run = await env.adapter.start({ ...owner, session, workspace: "none", task: automatic.text, original_input, role_id: "assistant",
        role: { role_id: "assistant", workspace: "none", execution: "read-only", prompts: [], host_tools: [], memory: (await env.service.forRun({ actor_id: owner.actor_id, project_id: owner.project_id, consumer: "assistant" }, { query: automatic.text })) ?? undefined } });
      const view = await untilSetup(async () => { const value = await env.adapter.read(run.ref); return value.phase === "completed" ? value : undefined; }, "current original completed");
      const original = view.original_input; assert.ok(original); assert.equal(original.written_by, "person");
      sources.push({ event_id: "molis-input:1:" + JSON.stringify([owner.actor_id, original.ref.session_id, "original", original.ref.input_id]), version: "1",
        text: original.text, speaker: { kind: "person", id: owner.actor_id }, derivation: "original", occurred_at_ms: Date.parse(original.occurred_at) });
    }
    const result = await env.service.learnFromWork({ ...worker, consumer: "assistant", current_scene: "common", operation_id: crypto.randomUUID() }, {
      said: sources.map(source => source.text), sources,
    });
    assert.equal(result.formation.outcome, "completed");
    assert.equal(result.formation.extraction.calls, 1);
    assert.equal(result.recording_error, undefined);
    return result.learned[0]!;
  } finally { db.close(); }
}

// MEM-24: the existing write gate, public actions and actual SDK persistence consume the initialized choice.
test("a new Home is reviewed; manual saving and reading work, and a later saved choice survives restart", async t => {
  const home = scratch(t);
  await createProject(home);
  let env = await open(home);
  try {
    const prefs = await env.actions.invoke(memoryActions.prefs, { scope: "personal" });
    assert.equal(prefs.prefs.auto, false);
    assert.equal(prefs.prefs.form, true);
    const foreignHome = join(home, "unrelated-home");
    assert.throws(() => ensureSystemAgentService(env.host, foreignHome), { code: "actions.home_mismatch" });
    assert.equal(existsSync(foreignHome), false, "a rejected Home binding does not initialize its target");
    assert.equal(env.service.prefsFor(LOCAL_PERSON_ACTOR_ID, "project", PROJECT_A).auto, false);
    assert.equal((await env.service.offer(worker, automatic)).outcome, "candidate");
    assert.equal((await env.service.list(person)).items.length, 0);
    const saved = await env.actions.invoke(memoryActions.write, { scope: "personal", text: "周报先写风险", kind: "preference" });
    assert.equal(saved.outcome, "written");
    assert.equal((await env.service.recall(worker, { query: "周报风险" })).items.length, 1);
    await env.actions.invoke(memoryActions.savePrefs, { scope: "personal", prefs: { auto: true, consumers: { agent: false } as unknown as MemoryPrefs["consumers"] } });
    assert.equal((await env.service.recall(worker, { query: "周报风险" })).items.length, 0);
    await env.close(); env = await open(home);
    assert.equal((await env.actions.invoke(memoryActions.prefs, { scope: "personal" })).prefs.auto, true);
    assert.equal((await env.service.recall(worker, { query: "周报风险" })).items.length, 0);
    assert.equal((await env.actions.invoke(memoryActions.list, { scope: "personal" })).items.length, 1);
  } finally { await env.close(); }
});

// RAC-2372 MEM-24: current complete saved choices survive restart; no adoption or missing-field conversion.
test("current complete saved preferences retain automatic writing, project overrides and plugin restrictions after restart", async t => {
  const home = scratch(t); initializeFreshForgetting(home);
  const saved = openMemoryLedger({ homeDirectory: home });
  saved.transaction(() => {
    saved.savePrefs(LOCAL_PERSON_ACTOR_ID, "personal", { ...originalPrefs, auto: false, consumers: { ...originalPrefs.consumers, assistant: false } });
    saved.savePrefs(LOCAL_PERSON_ACTOR_ID, "project-default", { ...originalPrefs, consumers: { ...originalPrefs.consumers, mcp: true, agent: false },
      plugins: { blocked: { allowed: false, kinds: ["convention"] } } });
    saved.savePrefs(LOCAL_PERSON_ACTOR_ID, `project:${PROJECT_A}`, { ...originalPrefs, consumers: { ...originalPrefs.consumers, mcp: true },
      plugins: { blocked: { allowed: false, kinds: ["convention"] }, limited: { allowed: true, kinds: ["preference"] } } });
  });
  saved.close();
  await createProject(home);
  let extractionCalls = 0;
  await connectorAssistantModel(t, home, body => {
    const messages = body.messages as Array<{ content: string | Array<{ type: string; text?: string }> }>;
    const content = messages.at(-1)!.content;
    const prompt = typeof content === "string" ? content : content.filter(block => block.type === "text").map(block => block.text).join("\n");
    if (!prompt.includes('"destinations":')) return "完成。";
    const data = parseFencedMaterials<{
      sources: Array<{ id: string; text: string }>;
      destinations: Array<{ scope: string; replacement?: string; slots: Record<string, string> }>;
    }>(prompt);
    const slot = data.destinations.find(destination => destination.scope === "project" && !destination.replacement)?.slots.convention;
    assert.ok(slot); assert.equal(data.sources.length, 2);
    assert.deepEqual(data.sources.map(source => source.text), [automatic.text, automatic.text]);
    extractionCalls++;
    return JSON.stringify({ drafts: [{ slot_id: slot, text: automatic.text, suggested_basis: "explicit",
      evidence: data.sources.map(source => ({ source_id: source.id, quote: source.text })) }] });
  }, undefined, undefined, { includeMemoryExtract: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    const env = await open(home);
    try {
      const kept = attempt === 0 ? await learnedAutomatic(home, env) : await env.service.offer(worker, automatic);
      assert.equal(kept.outcome, attempt === 0 ? "written" : "duplicate");
      assert.equal(extractionCalls, 1, "the public extractor makes one real HTTP request; restart does not relearn the original");
      assert.equal((await env.service.recall(worker, { query: "周报风险" })).items.length, 1);
      assert.equal((await env.service.recall({ ...worker, project_id: "project-b" }, { query: "周报风险" })).items.length, 0);
      assert.equal((await env.service.recall({ ...worker, consumer: "plugin", plugin_id: "blocked" }, { query: "周报风险" })).items.length, 0);
      assert.equal((await env.service.recall({ ...worker, consumer: "plugin", plugin_id: "limited" }, { query: "周报风险" })).items.length, 0);
      assert.equal(env.service.prefsFor(LOCAL_PERSON_ACTOR_ID, "personal", null).auto, false);
      assert.equal(env.service.assistantPrefs(LOCAL_PERSON_ACTOR_ID).use_personal, false);
    } finally { await env.close(); }
  }
});

/** Keep all business-file bytes, modes and mtimes. Opening/closing a SQLite WAL may change only its containing directory's mtime. */
function files(directory: string) {
  return Object.fromEntries(Object.entries(homeBusinessTree(directory)).filter(([, state]) => "bytes" in state));
}

// T405-FULL-02 T405-FULL-07: product initialization, including late binding, refuses before any owner or root metadata write.
test("a nonempty Home without a ledger is refused before creating its owner directory", async t => {
  const home = scratch(t);
  writeFileSync(join(home, "retained.txt"), "keep these original bytes");
  const before = homeStorageTree(home);
  assert.throws(() => new MolisWorkLocalHost({ homeDirectory: home, completeText: null }), { code: "memory.unavailable" });
  assert.deepEqual(readdirSync(home), ["retained.txt"]);
  assert.deepEqual(homeStorageTree(home), before);
  const unbound = new MolisWorkLocalHost({ completeText: null });
  try {
    for (const [entry, open] of [
      ["Web Catalog", () => unbound.ensureWebCatalog(home, openMolisWorkProjectCatalog)],
      ["personal Catalog", () => unbound.configurePersonalPlanning(home, withMolisWorkProjectCatalog)],
      ["system Agent", () => ensureSystemAgentService(unbound, home)],
    ] as const) {
      assert.throws(open, { code: "memory.unavailable" }, entry);
      assert.deepEqual(homeStorageTree(home), before, entry + " changed the refused Home");
    }
  } finally { await unbound.close(); }
  assert.throws(() => ensureSystemAgentService(unbound, home), { code: "host.closed" });
  assert.deepEqual(homeStorageTree(home), before);
});

// MEM-24/MEM-40: three supported product entrances plus late Home binding refuse before SDK writes or inference binding.
for (const shape of ["missing-ledger", "wrong-version", "missing-prefs", "partial-prefs", "six-field-prefs"] as const) {
  test(`an existing Home with ${shape} is refused without interpreting it as a new user`, async t => {
    const home = scratch(t);
    if (shape !== "missing-ledger") initializeFreshForgetting(home);
    mkdirSync(join(home, "agent-runtime"), { recursive: true }); writeFileSync(join(home, "agent-runtime", "existing"), "keep SDK bytes");
    if (shape !== "missing-ledger") {
      const ledger = openMemoryLedger({ homeDirectory: home });
      if (shape === "partial-prefs") {
        ledger.savePrefs(LOCAL_PERSON_ACTOR_ID, "personal", { auto: true } as unknown as MemoryPrefs);
        ledger.savePrefs(LOCAL_PERSON_ACTOR_ID, "project-default", originalPrefs);
      }
      if (shape === "six-field-prefs") {
        const { enabled: _enabled, task_recall: _task, ...prior } = originalPrefs;
        ledger.savePrefs(LOCAL_PERSON_ACTOR_ID, "personal", prior as unknown as MemoryPrefs);
        ledger.savePrefs(LOCAL_PERSON_ACTOR_ID, "project-default", prior as unknown as MemoryPrefs);
      }
      ledger.close();
      if (shape === "wrong-version") {
        const { personalStorageSpace } = await import("@molis-ai/molis-work-storage");
        const foreign = personalStorageSpace("https://issuer.example", "test", "other-person");
        const db = new DatabaseSync(homeSqlitePath(home, MEMORY_LEDGER_STORE));
        try {
          db.prepare("UPDATE molis_storage_space SET space_id = ?, descriptor = ? WHERE singleton = 1").run(foreign.spaceId, JSON.stringify(foreign));
          db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
        } finally { db.close(); }
      }
    }
    const before = files(home);
    const directories = readdirSync(home).sort();
    const refused = shape === "wrong-version" ? /SPACE_OWNERSHIP_MISMATCH|space_ownership_mismatch/ : { code: "memory.unavailable" };
    assert.throws(() => new MolisWorkLocalHost({ homeDirectory: home, completeText: null }), refused);
    assert.throws(() => createDesktopWebCore({ ptyClientFilePath: () => "unused.js" })({ homeDirectory: home }), refused);
    assert.throws(() => new MolisWorkServer("runtime", null, { homeDirectory: home, runtimeContext: { runtime_id: "codex", stable_work_context_id: "test", host_declares_stable: true } }), refused);
    const unbound = new MolisWorkLocalHost({ completeText: null });
    try {
      assert.throws(() => ensureSystemAgentService(unbound, home), refused);
      assert.equal((await unbound.inspectActions({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...MEMORY_PERMISSIONS] })).some(action => action.capability_id.startsWith("memory.")), false);
      const generate = hostTextGeneration({ homeDirectory: home, env: { MOLIS_WORK_TEXT_API_KEY: "test-only", MOLIS_WORK_TEXT_BASE_URL: "http://127.0.0.1:1/v1", MOLIS_WORK_TEXT_MODEL: "test-only" } });
      assert.ok(generate);
      installHostUiText();
      await runWithLocale("zh", () => assert.rejects(generate("must not dispatch", { timeoutMs: 500 }),
        { code: "actions.service_unavailable", message: uiText.text("workbench.agent-host.error.service-unavailable") + "；材料已保留" }));
    } finally { await unbound.close(); }
    // Zero migration: nothing converts or records the refused store, so every business file keeps its bytes, modes and mtimes.
    const after = files(home);
    assert.deepEqual(after, before, "RAC-105-A-07: rejected entrances preserve all business bytes, modes and mtimes");
    assert.deepEqual(readdirSync(home).sort(), directories, "the refused startup created no Home store");
    if (shape === "missing-ledger") assert.equal(existsSync(homeSqlitePath(home, MEMORY_LEDGER_STORE)), false);
  });
}

test("a refused Web startup leaves no polling task that writes to the Home later", async t => {
  const home = scratch(t);
  mkdirSync(join(home, "agent-runtime")); writeFileSync(join(home, "agent-runtime", "existing"), "keep SDK bytes");
  const before = files(home);
  t.mock.timers.enable({ apis: ["setInterval"] });
  assert.throws(() => createDesktopWebCore({ ptyClientFilePath: () => "unused.js" })({ homeDirectory: home }), { code: "memory.unavailable" });
  t.mock.timers.tick(1999);
  assert.deepEqual(files(home), before);
  t.mock.timers.tick(2);
  await new Promise<void>(resolve => setImmediate(resolve));
  const after = files(home);
  assert.deepEqual(Object.keys(after), Object.keys(before), "the real device-authorization poll must not create a connector store after refusal");
  assert.deepEqual(after, before);
});

test("creating a new catalog first initializes reviewed settings before its first Home write", async t => {
  const home = scratch(t);
  await withMolisWorkProjectCatalog({ homeDirectory: home }, () => undefined);
  const env = await open(home);
  try { assert.equal((await env.actions.invoke(memoryActions.prefs, { scope: "personal" })).prefs.auto, false); }
  finally { await env.close(); }
});

test("current profiles require every switch and consumer, and only current plugin rules", () => {
  assert.equal(isCompletePrefs(originalPrefs), true);
  assert.equal(isCompletePrefs({ ...originalPrefs, consumers: { agent: false } }), false);
  assert.equal(isCompletePrefs({ ...originalPrefs, learn_from_ui: undefined }), false);
  assert.equal(isCompletePrefs({ ...originalPrefs, plugins: { writer: { allowed: true } } }), false);
  assert.equal(isCompletePrefs({ ...originalPrefs, plugins: { writer: { allowed: true, kinds: ["unknown"] } } }), false);
  assert.equal(isCompletePrefs({ ...originalPrefs, plugins: { writer: { allowed: false, kinds: ["convention"] } } }), true);
});

function aliasedHome() {
  const directory = mkdtempSync(join(tmpdir(), "molis-memory-home-alias-")), home = join(realpathSync(directory), "real-home"), alias = join(realpathSync(directory), "home-alias");
  mkdirSync(home); symlinkSync(home, alias, "dir");
  return { directory, home, alias };
}

// The Home root may be an alias; its stores still use the same physical Home and original owner.
test("the public Host constructor accepts a Home alias and preserves one owner and saved memory across restart", async t => {
  const { directory, home, alias } = aliasedHome();
  let host: MolisWorkLocalHost | undefined;
  t.after(async () => { try { await host?.close(); } finally { rmSync(directory, { recursive: true, force: true }); } });
  try { host = new MolisWorkLocalHost({ homeDirectory: alias, completeText: null }); }
  catch (error) { await (error as { close?: () => Promise<void> }).close?.(); throw error; }
  const agents = ensureSystemAgentService(host, home);
  assert.equal(ensureSystemAgentService(host, alias), agents);
  await agents.ready;
  const client = () => bindActionClient(host!.homeActionClient(), () => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null,
    audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [...MEMORY_PERMISSIONS] }));
  const saved = await client().invoke(memoryActions.write, { scope: "personal", text: "Home 别名保持原记忆", kind: "convention" });
  await host.close(); host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  await ensureSystemAgentService(host, alias).ready;
  const items = (await client().invoke(memoryActions.list, { scope: "personal" })).items;
  assert.equal(items.length, 1); assert.equal(items[0]!.memory_id, saved.memory!.memory_id); assert.equal(items[0]!.text, saved.memory!.text);
});

for (const entrance of ["Web Catalog", "personal Catalog", "system Agent"] as const) {
  test(`late ${entrance} binding accepts a Home alias and the same canonical Home`, async t => {
    const { directory, home, alias } = aliasedHome(), host = new MolisWorkLocalHost({ completeText: null });
    t.after(async () => { try { await host.close(); } finally { rmSync(directory, { recursive: true, force: true }); } });
    if (entrance === "Web Catalog") {
      const access = host.ensureWebCatalog(alias, openMolisWorkProjectCatalog);
      assert.equal(host.ensureWebCatalog(home, openMolisWorkProjectCatalog), access);
      await access.withCatalog({ homeDirectory: home }, catalog => assert.deepEqual(catalog.listProjects(), []));
      await access.withCatalog({ homeDirectory: alias }, catalog => assert.deepEqual(catalog.listProjects(), []));
      const foreign = join(realpathSync(directory), "foreign-home"); mkdirSync(foreign);
      await assert.rejects(access.withCatalog({ homeDirectory: foreign }, () => assert.fail("foreign Home cannot borrow this connection")), /Web catalog belongs to another Home/);
      assert.deepEqual(readdirSync(foreign), [], "a rejected foreign Home is not initialized");
      unlinkSync(alias); symlinkSync(foreign, alias, "dir");
      await assert.rejects(access.withCatalog({ homeDirectory: alias }, () => assert.fail("retargeted alias cannot borrow the original connection")), /Web catalog belongs to another Home/);
      assert.throws(() => host.ensureWebCatalog(alias, openMolisWorkProjectCatalog), { code: "actions.home_mismatch" });
      assert.deepEqual(readdirSync(foreign), [], "retargeting the Home alias does not initialize the new target");
    } else if (entrance === "personal Catalog") {
      host.configurePersonalPlanning(alias, withMolisWorkProjectCatalog);
      const catalog = host.configurePersonalPlanning(home, withMolisWorkProjectCatalog);
      await catalog({ homeDirectory: home }, value => assert.deepEqual(value.listProjects(), []));
    } else {
      const service = ensureSystemAgentService(host, alias);
      assert.equal(ensureSystemAgentService(host, home), service); await service.ready;
    }
  });
}

for (const link of ["symbolic", "hard"] as const) {
  test(`a valid Home alias does not admit an internal ${link} link for forgetting facts`, async t => {
    const { directory, home, alias } = aliasedHome();
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const initialized = new MolisWorkLocalHost({ homeDirectory: home, completeText: null }); await initialized.close();
    const original = join(home, "memory-forgetting.json"), outside = join(realpathSync(directory), "outside-forgetting.json");
    copyFileSync(original, outside); unlinkSync(original);
    if (link === "symbolic") symlinkSync(outside, original); else linkSync(outside, original);
    assert.throws(() => new MolisWorkLocalHost({ homeDirectory: alias, completeText: null }), { code: "memory.forgetting_invalid" });
  });
}
