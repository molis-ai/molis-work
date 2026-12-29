import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { characterRoleActions, type CharacterPluginRoleEntry, type CharacterRoleCatalog, type PluginCharacterRef } from "@molis-ai/molis-work-contracts/modules/characters";
import { ensureSystemAgentService, homeAgentDefinitions, pluginInstallActions, pluginInstallRecords } from "@molis-ai/molis-work-app-local-host/testing";
import type { AgentRoleDeclaration, PluginDefinition, PluginMethodDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isTerminalAgentPhase, type AgentFrozenCharacter } from "@molis-ai/molis-work-contracts/services/agent-host";
import { readCurrentRole, resolveRoleCharacter } from "../apps/local-host/dist/characters-host.js";
import { projectPluginRoles } from "../apps/local-host/dist/plugin-local-tools-service.js";
import { addProjectPlugin } from "@molis-ai/molis-work-test-kit/local-host-http";
import { agentPrompt, bodiesOf, declarationsOf } from "./fixtures/agent-prompts.js";
import { handOut, OWNER, step, world } from "./fixtures/dispatch-world.js";
import { codeBundle, packageAuthor, PACKAGE_PLUGIN_ID } from "./fixtures/code-package.js";
import { until } from "./fixtures/prologue-reviewed-tool.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { person, ref, sandboxTimeout } from "./fixtures/home-sandbox.js";
import { installedPackageHost } from "./fixtures/installed-package-host.js";
import { recordingTextModel, wireText } from "./fixtures/recording-text-model.js";
import { openTestHome } from "./fixtures/test-home.js";

const REVIEWER: PluginCharacterRef = { kind: "plugin", plugin_id: PACKAGE_PLUGIN_ID, role_id: "reviewer" };
const characters = <T extends { capability_id: string }>(action: T) => ({ capability_id: action.capability_id, provider_id: "system.characters" });
const roleBundle = (body: string, version = "1.0.0", name = "审阅角色") => codeBundle(packageAuthor(), (files, manifest) => {
  files["prompts/reviewer.md"] = body;
  return { ...manifest, agent: { roles: [{ role_id: "reviewer", name, prompts: ["reviewer"] }] },
    prompts: declarationsOf([agentPrompt("reviewer", body, { title: { literal: name } })]) };
}, { version });

type Runtime = Awaited<ReturnType<typeof serveHomeRuntime>>;
type Project = Awaited<ReturnType<Runtime["project"]>>;

/** One project as its role page, the pickers and a starting round reach it. */
function space(f: Runtime, project: Project) {
  const client = f.host.actionClient(project.reference), caller = person(project.project_id);
  const http = async (method: string, path: string, body?: unknown) => {
    const answer = await f.request(`/projects/${project.project_id}/api/platform/characters${path}`, { method, ...(body === undefined ? {} : { body }) });
    return { status: answer.status, body: await answer.json() as any };
  };
  const source = () => f.host.withProject(project.reference, runtime =>
    projectPluginRoles(f.home, project.project_id, pluginInstallRecords(runtime.store.db), () => []));
  return { client, caller, http, source,
    async install(bundle: ReturnType<typeof codeBundle>) {
      const { preview_id } = await client.invoke(caller, ref(pluginInstallActions.preview), { bundle }) as { preview_id: string };
      await client.invoke(caller, ref(pluginInstallActions.confirm), { preview_id, consent: true });
    },
    catalog: async () => (await http("GET", "/roles")).body as CharacterRoleCatalog,
    async role() { return (await this.catalog()).plugin_roles.find(entry => entry.ref.plugin_id === PACKAGE_PLUGIN_ID); },
    turn: (state: "active" | "disabled") => http("POST", "/roles/plugins/state", { plugin_id: PACKAGE_PLUGIN_ID, role_id: "reviewer", state }),
    start: async () => resolveRoleCharacter(f.home, "web-user", project.project_id, REVIEWER, await source()),
    recheck: async () => readCurrentRole(f.home, "web-user", project.project_id, REVIEWER, await source()),
    assistant: async () => {
      const answer = await f.request(`/projects/${project.project_id}/api/assistant/characters`);
      return (await answer.json() as { catalog: CharacterRoleCatalog }).catalog.plugin_roles.filter(entry => entry.ref.plugin_id === PACKAGE_PLUGIN_ID);
    },
    /** What a round may follow or hand on: the Assistant's own list of the plugins' role material. */
    material: async () => (await (await f.request(`/projects/${project.project_id}/api/assistant/methods`)).json() as { methods: { kind: string; plugin_id?: string }[] })
      .methods.filter(method => method.kind === "role" && method.plugin_id === PACKAGE_PLUGIN_ID).length,
  };
}
const shown = (entry: CharacterPluginRoleEntry | undefined) => entry && [entry.title, entry.state, entry.availability];

test("S-character-role-scope G-10 a plugin's role is usable once the plugin is on, and turning it off holds in that project alone", sandboxTimeout, async (t: TestContext) => {
  const f = await serveHomeRuntime(t), projectA = await f.project("A"), projectB = await f.project("B"), a = space(f, projectA), b = space(f, projectB);
  assert.equal(await a.role(), undefined, "nothing before the plugin is installed");
  await a.install(roleBundle("先核对证据。"));
  await addProjectPlugin(f.web, projectB.project_id, PACKAGE_PLUGIN_ID);
  const never = space(f, await f.project("Never added it"));
  assert.equal(await never.role(), undefined, "a project that never added the plugin does not hear of its roles");
  await assert.rejects(never.start(), { code: "characters.disabled", text_key: "common.error.character-removed" });
  for (const at of [a, b]) {
    const catalog = await at.catalog(), entry = await at.role();
    assert.deepEqual(shown(entry), ["审阅角色", "active", { available: true }], "listed without adopting");
    assert.notEqual(entry!.plugin_title, PACKAGE_PLUGIN_ID, "named by its plugin");
    assert.deepEqual([catalog.members, catalog.originals], [[], []], "nothing was copied into the person's roles");
    const started = await at.start();
    assert.deepEqual([started.instructions, started.host_tools, started.ref], ["先核对证据。", null, REVIEWER]);
  }
  // A project that sleeps while a round waits keeps the round's role; its own switch and the plugin's still count (`read`).
  const asleep = await b.source();
  assert.equal(await f.host.closeProject(projectB.reference), true);
  assert.equal(asleep.read(REVIEWER)?.instructions, "先核对证据。");
  assert.equal(asleep.list()[0]?.unavailable, "plugin_stopped", "it is no new choice until the project is open again");
  assert.deepEqual(shown(await b.role()), ["审阅角色", "active", { available: true }]);

  // The person's edit of the prompt is what a round gets.
  homeAgentDefinitions(f.home).prompts.save(`${PACKAGE_PLUGIN_ID}/reviewer`, "按我的办法核对。", { actor_id: "web-user", mayEdit: () => true });
  assert.equal((await a.start()).instructions, "按我的办法核对。");

  assert.deepEqual([await a.material(), await b.material()], [1, 1]);
  const running = await a.start();
  const off = await a.turn("disabled");
  assert.equal(off.status, 200, JSON.stringify(off.body));
  assert.deepEqual(shown(await a.role()), ["审阅角色", "disabled", { available: false, reason: "disabled" }]);
  assert.deepEqual((await a.assistant()).map(shown), [["审阅角色", "disabled", { available: false, reason: "disabled" }]]);
  await assert.rejects(a.start(), { code: "characters.disabled", text_key: "common.error.character-disabled" });
  const words = (at: typeof a) => at.http("POST", "/roles/content", { role: REVIEWER });
  assert.deepEqual([(await words(a)).status, (await words(b)).body.instructions], [400, "按我的办法核对。"], "nor may a workflow's step read and work as it");
  assert.deepEqual([await a.material(), await b.material()], [0, 1], "the Assistant is not offered it here either");
  assert.equal((await a.recheck()).instructions, running.instructions, "a round that already runs with it goes on");
  assert.deepEqual(shown(await b.role()), ["审阅角色", "active", { available: true }], "another project is not affected");
  assert.equal((await b.start()).instructions, "按我的办法核对。");
  assert.equal((await a.turn("active")).status, 200);
  assert.equal((await a.start()).instructions, "按我的办法核对。");

  // A project default can be a plugin's role; turned off, new work goes to the Assistant and the page still names it.
  assert.equal((await a.http("POST", "/roles/defaults", { layer: "project", selection: REVIEWER })).status, 200);
  assert.deepEqual((await a.catalog()).effective, { kind: "role", source: "project", role: REVIEWER });
  await a.turn("disabled");
  assert.deepEqual((await a.catalog()).effective, { kind: "assistant", source: "assistant", stopped_project_default: REVIEWER });
  assert.equal((await b.catalog()).defaults.project, null);
  // Deleting the project forgets its switches with everything else (`purgeRoleProjectRows`): see characters-project-deletion.

  // An AI, an MCP client or a plugin cannot turn one back on.
  for (const audience of ["agent", "mcp", "plugin"] as const) {
    await assert.rejects(a.client.invoke({ ...a.caller, audience, principal: audience === "plugin" ? { kind: "plugin", plugin_uuid: PACKAGE_PLUGIN_ID } : a.caller.principal } as never,
      characters(characterRoleActions.pluginRoleState), { plugin_id: PACKAGE_PLUGIN_ID, role_id: "reviewer", state: "active" }), audience);
  }
  assert.equal((await a.role())!.state, "disabled");

  // In the personal space a copy is offered wherever its roles are.
  const personal = space(f, await f.personal([PACKAGE_PLUGIN_ID]) as Project);
  assert.deepEqual(shown(await personal.role()), ["审阅角色", "active", { available: true }]);
  const mine = await personal.http("POST", "/roles/templates/adopt", { plugin_id: PACKAGE_PLUGIN_ID, role_id: "reviewer", request_id: "copy-mine" });
  assert.equal(mine.status, 200, JSON.stringify(mine.body));
  assert.deepEqual([(await personal.catalog()).members.length, (await personal.catalog()).originals.map(item => item.title)], [1, ["审阅角色"]]);

  // Changing its words: a copy of what it says now, the person's own from then on.
  const copied = await a.http("POST", "/roles/templates/adopt", { plugin_id: PACKAGE_PLUGIN_ID, role_id: "reviewer", request_id: "copy-1" });
  assert.equal(copied.status, 200, JSON.stringify(copied.body));
  const [member] = (await a.catalog()).members;
  assert.equal(member!.title, "审阅角色");
  assert.equal((await a.http("POST", "/roles/content", { role: { kind: "project", member_id: member!.role.current.member_id } })).body.instructions, "按我的办法核对。");
});

test("S-character-role-scope G-10 the role follows its plugin: a new version changes its words, stopping it says why, uninstalling takes it out", sandboxTimeout, async t => {
  const h = await installedPackageHost();
  t.after(() => h.close());
  const catalog = async () => await h.client.invoke(h.person, characters(characterRoleActions.list), {}) as CharacterRoleCatalog;
  const role = async () => (await catalog()).plugin_roles.find(entry => entry.ref.plugin_id === PACKAGE_PLUGIN_ID);
  const resolve = () => h.client.invoke(h.person, characters(characterRoleActions.resolve), { selection: REVIEWER });
  const start = async () => resolveRoleCharacter(h.home, "web-user", h.reference.project_id, REVIEWER, await h.host.withProject(h.reference, runtime =>
    projectPluginRoles(h.home, h.reference.project_id, pluginInstallRecords(runtime.store.db), () => [])));
  await h.install(roleBundle("第一版。"));
  assert.equal((await start()).instructions, "第一版。");
  await h.install(roleBundle("第二版。", "1.1.0", "复核角色"));
  assert.deepEqual([(await role())!.title, (await start()).instructions], ["复核角色", "第二版。"]);
  await h.reopen();
  assert.deepEqual(shown(await role()), ["复核角色", "active", { available: true }], "still there after the Host restarts");
  assert.equal((await start()).instructions, "第二版。");

  await h.control("disable", { plugin_id: PACKAGE_PLUGIN_ID });
  assert.deepEqual(shown(await role()), ["复核角色", "active", { available: false, reason: "plugin_stopped" }]);
  await assert.rejects(resolve(), { code: "characters.disabled", text_key: "common.error.character-plugin-stopped" });
  await assert.rejects(start(), { code: "characters.disabled" });
  await h.control("enable", { plugin_id: PACKAGE_PLUGIN_ID });
  assert.equal((await start()).instructions, "第二版。");

  await h.control("uninstall", { plugin_id: PACKAGE_PLUGIN_ID, keep_data: true });
  assert.equal(await role(), undefined);
  await assert.rejects(resolve(), { code: "characters.disabled", text_key: "common.error.character-removed" });
});

test("P2-2b projectPluginRoles ranks running > asleep > stopped deterministically and flags dual asleep installations as duplicate", sandboxTimeout, async (t: TestContext) => {
  const f = await serveHomeRuntime(t), projectA = await f.project("A"), a = space(f, projectA);
  await a.install(roleBundle("主体审阅规则。"));
  const definitions = homeAgentDefinitions(f.home);
  const existing = definitions.offeredRoles(undefined, true).find(entry => entry.owner_id === PACKAGE_PLUGIN_ID && entry.role_id === "reviewer")!;
  assert.ok(existing, "installed plugin role must be registered");
  const baseRegistration = definitions.installation(PACKAGE_PLUGIN_ID, existing.install_id)!;
  assert.ok(baseRegistration, "base registration must exist");

  // Register a second installation offering the exact same (plugin_id, role_id) with distinct prompt words.
  const firstId = "install-rank-a", secondId = "install-rank-b";
  definitions.unregister(PACKAGE_PLUGIN_ID, existing.install_id);
  const makeReg = (body: string) => ({
    ...baseRegistration,
    prompts: baseRegistration.prompts.map(prompt => ({ ...prompt, body })),
  });
  definitions.register(makeReg("第一安装规则。"), firstId);
  definitions.register(makeReg("第二安装规则。"), secondId);

  const rowOf = (install_id: string, state: "running" | "installed" | "disabled"): { install_id: string; plugin_id: string; plugin_version: string; state: "running" | "installed" | "disabled"; installed_at: string; updated_at: string } => ({
    install_id, plugin_id: PACKAGE_PLUGIN_ID, plugin_version: "1.0.0", state,
    installed_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z",
  });
  const sourceWith = (firstState: "running" | "installed" | "disabled", secondState: "running" | "installed" | "disabled") => {
    const records = [rowOf(firstId, firstState), rowOf(secondId, secondState)];
    const repo = { list: () => records, get: (id: string) => records.find(row => row.install_id === id) ?? null } as never;
    return projectPluginRoles(f.home, projectA.project_id, repo, () => []);
  };

  // 1. Dual "asleep" (both installed & reachable): read() must refuse as duplicate conflict instead of silently picking one
  const dualAsleep = sourceWith("installed", "installed");
  assert.throws(() => dualAsleep.read(REVIEWER), { code: "characters.conflict", text_key: "workbench.plugin-role-offers.error.duplicate" });
  assert.equal(dualAsleep.list().find(entry => entry.ref.plugin_id === PACKAGE_PLUGIN_ID)?.unavailable, "plugin_stopped");

  // 2. "asleep" + "stopped" in BOTH iteration orders: "asleep" always wins (never overwritten by "stopped")
  for (const [firstState, secondState, expectedBody] of [
    ["installed", "disabled", "第一安装规则。"],
    ["disabled", "installed", "第二安装规则。"],
  ] as const) {
    const mixed = sourceWith(firstState, secondState);
    assert.equal(mixed.read(REVIEWER)?.instructions, expectedBody, `order [${firstState}, ${secondState}] keeps asleep role`);
  }

  // 3. "running" + "asleep" / "stopped" in BOTH iteration orders: "running" always wins and is available
  for (const [firstState, secondState, expectedBody] of [
    ["running", "installed", "第一安装规则。"],
    ["installed", "running", "第二安装规则。"],
    ["running", "disabled", "第一安装规则。"],
    ["disabled", "running", "第二安装规则。"],
  ] as const) {
    const mixed = sourceWith(firstState, secondState);
    assert.equal(mixed.read(REVIEWER)?.instructions, expectedBody, `order [${firstState}, ${secondState}] keeps running role`);
    assert.equal(mixed.list().find(entry => entry.ref.plugin_id === PACKAGE_PLUGIN_ID)?.unavailable, undefined);
  }

  // 4. Dual "running": read() throws conflict and list() reports plugin_duplicate
  const dualRunning = sourceWith("running", "running");
  assert.throws(() => dualRunning.read(REVIEWER), { code: "characters.conflict", text_key: "workbench.plugin-role-offers.error.duplicate" });
  assert.equal(dualRunning.list().find(entry => entry.ref.plugin_id === PACKAGE_PLUGIN_ID)?.unavailable, "plugin_duplicate");

  // 5. Dual "stopped": read() returns null and list() reports plugin_stopped (not duplicate)
  const dualStopped = sourceWith("disabled", "disabled");
  assert.equal(dualStopped.read(REVIEWER), null);
  assert.equal(dualStopped.list().find(entry => entry.ref.plugin_id === PACKAGE_PLUGIN_ID)?.unavailable, "plugin_stopped");
});

const OFFICE = "7c2f0f0a-52d1-4d7e-9a43-6f1b0c9d2e15";
const NOTE: PluginMethodDefinition = { skill_id: "short-note", name: "Write a short note", summary: "How a short note is written here.", description: "Use to write a short note.", applies_to: "assistant", tools: [], body: "---\nname: short-note\n---\n\nThree lines at most." };

/** A plugin that only brings roles, and the Assistant whose main Agent the person has work as one of them. */
async function assistantAs(t: TestContext, declared: Record<string, Partial<AgentRoleDeclaration>>) {
  const home = await mkdtemp(join(tmpdir(), "molis-plugin-role-tools-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const model = await recordingTextModel(t, home, () => "Done."), prompts = Object.keys(declared).map(id => agentPrompt(id, `You are the ${id}.`));
  const office: PluginDefinition = { manifest: { plugin_uuid: OFFICE, name: "Office", publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
    permissions: [{ permission: "skills:read", reason: "Its roles work with its Skills" }], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, prompts: declarationsOf(prompts),
    methods: [{ ...NOTE, body: "skills/short-note/SKILL.md" }], agent: { roles: Object.entries(declared).map(([role_id, role]) => ({ role_id, name: role_id, prompts: [role_id], ...role })) } },
    prompt_bodies: bodiesOf(prompts), methods: [NOTE], start: async () => ({ actions: [] }) };
  const f = await openTestHome(t, { homeDirectory: home, host: { completeText: undefined, pluginFixtures: { project: [office] } } }), project = await f.createProject("Office");
  const { agentHost } = ensureSystemAgentService(f.host, home);
  return { model, async ask(role_id: string | null) {
    const from = model.requests.length;
    const { work, run_id } = await f.web.post(`/projects/${project.project_id}/api/assistant/send`, { text: "Write it up.", request_id: crypto.randomUUID(),
      character: role_id === null ? null : { kind: "plugin", plugin_id: OFFICE, role_id } }) as { work: { work_id: string }; run_id: string };
    const deadline = Date.now() + 60_000;
    for (;;) {
      const { session_id } = (await f.web.get<{ work: { session_id: string } }>(`/projects/${project.project_id}/api/assistant/works/${work.work_id}`)).work, run = await agentHost.adapter("prologue").read({ session_id, run_id });
      if (isTerminalAgentPhase(run.phase)) return { run, requests: model.requests.slice(from), tools: (model.requests[from]!.tools as { name: string }[]).map(({ name }) => name).sort() };
      if (Date.now() > deadline) throw new Error(`the round did not end: ${run.phase}`);
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  } };
}

test("S-character-role-scope a plugin's role chosen in the Assistant brings the Skills and tools it declares, and none the Assistant has not", { timeout: 180_000 }, async t => {
  const short_note = { source: { kind: "plugin" as const, plugin_id: OFFICE }, skill_id: "short-note" };
  const f = await assistantAs(t, { noter: { execution: "read-only", host_tools: ["context-remaining"], skills: [short_note] }, maker: { execution: "operate", host_tools: ["read-file", "write", "run-command"] }, reader: { execution: "read-only" }, plain: {} });
  const own = await f.ask(null), noter = await f.ask("noter"), maker = await f.ask("maker"), reader = await f.ask("reader"), plain = await f.ask("plain");
  assert.ok(["write", "change-capability", "ask-user"].every(name => own.tools.includes(name)), own.tools.join());
  assert.deepEqual([noter.run.frozen.execution, noter.run.frozen.host_tools], ["read-only", ["context-remaining"]]);
  assert.deepEqual(noter.tools.filter(name => ["write", "edit", "read", "ask-user", "change-capability", "change-reversible", "dispatch-subagent"].includes(name)), [], "a role that only reads changes nothing here either");
  assert.ok(noter.tools.includes("read-capability"), "it still finds and reads what the space has");
  assert.match(wireText(noter.requests[0]!), /short-note/u, "its Skill is listed for it");
  assert.doesNotMatch(wireText(maker.requests[0]!), /short-note/u);
  assert.deepEqual([maker.run.frozen.execution, maker.run.frozen.host_tools], ["operate", ["read-file", "write"]], "run-command is the role's and not the Assistant's");
  assert.ok(maker.tools.includes("change-capability"));
  // Handing work on takes a tool for that. What is handed on here is held to no role, so one that only reads hands on to those of other plugins that only read (S-agent-handover), whatever tools it has. It offers no change to press.
  const passesOn = ({ tools }: typeof own) => ["delegate-work", "follow-up-delegated-work", "suggest-action"].filter(name => tools.includes(name));
  assert.deepEqual({ own: passesOn(own), noter: passesOn(noter), maker: passesOn(maker), reader: passesOn(reader) },
    { own: ["delegate-work", "follow-up-delegated-work", "suggest-action"], noter: ["delegate-work", "follow-up-delegated-work"], maker: ["suggest-action"], reader: ["delegate-work", "follow-up-delegated-work"] });
  // It is told so where it says to whom; its own helpers do no more than it may anyway.
  const takes = ({ requests }: typeof own) => (requests[0]!.tools as { name: string; input_schema: { properties: { role?: { description: string }; subagent?: object } } }[]).find(({ name }) => name === "delegate-work")!.input_schema.properties;
  assert.deepEqual([own, noter, reader].map(asked => [/changes nothing, so a part goes only to one of those/u.test(takes(asked).role!.description), takes(asked).subagent !== undefined]), [[false, true], [true, false], [true, true]]);
  // What a role leaves out it does not narrow: it works as the Assistant does, with its own way of working.
  assert.deepEqual([plain.run.frozen.execution, plain.run.frozen.host_tools, plain.tools], [own.run.frozen.execution, own.run.frozen.host_tools, own.tools]);
});

test("S-character-role-scope C-11 what a round hands out goes no further than the plugin's role it was chosen to work as", { timeout: 60_000 }, async t => {
  const w = await world(t, { parent: [() => step, () => handOut(), () => "Handed out.", () => "Ready."], part: [() => "All right."] });
  const role: AgentFrozenCharacter = { ref: { kind: "plugin", plugin_id: OFFICE, role_id: "lead" }, character_id: "lead", title: "Lead", instructions: "You lead.", host_tools: null, execution: "text-edit", project_id: OWNER.project_id, owner_actor_id: OWNER.actor_id, saved_at: "2026-12-01T00:00:00.000Z" };
  const { resolveCharacter, readCharacter, manifest, prompts } = await w.authority();
  // Whom it hands the part to says nothing of how far they act. A sub-task role of the plugin's that acts further than the round now may is not there this round.
  w.holds({ manifest: { ...manifest, subagents: { parent_role_ids: ["editor"], roles: [{ role_id: "runner", name: "Runner", execution: "operate", host_tools: ["read-file"] }] } }, prompts: [...prompts!, agentPrompt("runner", "You run things.")], resolveCharacter: (choice, actor) => choice.kind === "plugin" ? structuredClone(role) : resolveCharacter!(choice, actor), readCharacter: (ref, actor) => ref.kind === "plugin" ? structuredClone(role) : readCharacter!(ref, actor) });
  w.asks({ character: { kind: "plugin", plugin_id: OFFICE, role_id: "lead" } });
  const parent = await w.ended((await w.start("WRITE_THE_REPORT")).ref);
  assert.deepEqual([parent.frozen.execution, parent.frozen.host_tools.includes("write")], ["text-edit", true]);
  assert.doesNotMatch(JSON.stringify(w.seen.parent[0]), /molis-child-/u);
  await until(() => w.seen.part.length === 1);
  const [part] = await w.parts(), [run] = await w.rounds(part!.part_id);
  assert.equal(run!.frozen.execution, "text-edit");
  for (const body of [w.seen.parent[0]!, w.seen.part[0]!]) assert.deepEqual(body.tools!.map(({ name }) => name).filter(name => name.startsWith("change-")), []);
});
