import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { installTextForTest, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { shippedPagePack } from "./fixtures/page-text-packs.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { declaredPrompts } from "./fixtures/agent-prompts.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter, saysArchived, saysNothing, skillSource, standsInKnowledge, type AgentRoundCalls, type AgentRoundSkillCatalog } from "@molis-ai/molis-work-service-agent-host";
import { emptyCapabilityMatrix, goneSources, skillMaterials } from "@molis-ai/molis-work-service-agent-host/testing";
import { roundSkillCatalog } from "@molis-ai/molis-work-app-local-host/testing";
import type { ActionCallContext, ActionClient, ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentManifest } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { actionSource, type AgentRunView, type AgentRunHandle, type AgentRuntimeAdapter, type AgentStartRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { SKILLS_READ_PERMISSION, type SkillBodyReadResult, type SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";

import { UNNAMED_TEST_PLUGIN } from "./fixtures/principals.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
// specs/archive/capability-pack/contract-design.md §3.2–§3.4 (batch 09, 9-5): a round reads the shared Skill catalog once, whatever it selects;
// a catalog Skill's `tools` only describe it and never widen the role, at the Agent Host and at the Prologue registration alike; and the
// round's record names the language it replies in.

const PLUGIN = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";
const DIRECTORY = "/Users/tester/code/project";
const manifest: AgentManifest = { roles: [{ role_id: "reader", name: "Reader", host_tools: ["read-file"] }] };

const ref = (n: number): SkillSelection => ({ source: { kind: "plugin", plugin_id: "fa7e1fbf-0390-47e5-858a-02820dd16f03" },
  skill_id: `skill-${n}`, install_id: "writing-install" });
const entry = (skill: SkillSelection, tools: string[] = ["read-file"]): SkillCatalogEntry => ({ ref: skill, name: skill.skill_id, description: "", applies_to: "both",
  user_invocable: true, tools, resources: [], connector_categories: [], runs_scripts: false, excerpt: "", state: "manual", settings_revision: 1,
  pack: { plugin_id: skill.source.plugin_id, title: "Writing", publisher_label: "Example", scope: "project" }, availability: { available: true } });
const body = (skill: SkillSelection): SkillBodyReadResult => ({ ok: true, ref: skill, name: skill.skill_id, body: `Body of ${skill.skill_id}` });

/** A catalog that counts what a round asks of it: one `list` and one `readBodies` per round, never one per reference (§3.4). */
function countingCatalog(tools: (skill: SkillSelection) => string[] = () => ["read-file"], read: (skill: SkillSelection) => SkillBodyReadResult = body) {
  const calls = { list: 0, readBodies: 0, refs: [] as number[] };
  const catalog: AgentRoundSkillCatalog = {
    named: [],
    consumer: "agent",
    list: async (_consumer, refs) => { calls.list++; return refs.map(skill => entry(skill, tools(skill))); },
    readBodies: async (_consumer, refs) => { calls.readBodies++; calls.refs.push(refs.length); return refs.map(read); },
  };
  return { catalog, calls };
}

function recordingAdapter() {
  const seen: AgentStartRequest[] = [];
  const capabilities = emptyCapabilityMatrix(); capabilities.skills = "supported";
  const unused = () => { throw new Error("Not used by this fixture"); };
  const adapter: AgentRuntimeAdapter = {
    descriptor: { runtime_id: "probe", display_name: "probe", provider_version: "1.0.0", capabilities },
    async health() { return { ok: true, status: "ready", message: "就绪" }; },
    createSession: unused, read: unused, observe: unused, control: unused, readCommandOutput: unused,
    async readSession(session) {
      return { session, owner: { project_id: "project", plugin_id: PLUGIN, install_id: "install-1", actor_id: "tester" }, title: "读", runs: [], latest_run: null };
    },
    async start(request: AgentStartRequest): Promise<AgentRunHandle> {
      seen.push(request);
      return { ref: { run_id: "run-1", session_id: request.session.session_id }, frozen: { role_id: "reader", execution: "read-only", model_id: "m",
        prompts: [], skills: (request.role?.skills ?? []).map(({ body: _body, ...skill }) => skill), mcp_tools: [], host_tools: [...(request.role?.host_tools ?? [])],
        ...(request.action_tools?.length ? { action_tools: request.action_tools } : {}),
        text_materials: [], budget: null, directory: request.directory, ...(request.role?.reply_locale ? { reply_locale: request.role.reply_locale } : {}) } };
    },
  };
  return { adapter, seen };
}

const startRequest = (skills: SkillSelection[]): AgentStartRequest => ({ session: { session_id: "session-1", runtime_id: "probe" }, project_id: "project", plugin_id: PLUGIN,
  install_id: "install-1", actor_id: "tester", task: "读一下", role_id: "reader", directory: { canonical_path: DIRECTORY, realpath_verified: true }, skills });

test("SKC-07: a round of twenty catalog Skills reads the catalog once and the bodies once; a round of none reads nothing", async () => {
  const { adapter, seen } = recordingAdapter();
  const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() }); host.register(adapter);
  const { catalog, calls } = countingCatalog();
  const twenty = Array.from({ length: 20 }, (_, n) => ref(n));
  const run = await host.start("probe", startRequest(twenty), { manifest, authorizedDirectories: [DIRECTORY], skillCatalog: catalog });
  assert.deepEqual(calls, { list: 1, readBodies: 1, refs: [20] }, "before: 20 catalog reads and 20 body reads; now one of each");
  assert.equal(run.frozen.skills.length, 20);
  assert.deepEqual(seen[0]!.role!.skills!.map(skill => skill.ref.skill_id), twenty.map(skill => skill.skill_id), "the order chosen is the order frozen");

  const none = countingCatalog();
  await host.start("probe", startRequest([]), { manifest, authorizedDirectories: [DIRECTORY], skillCatalog: none.catalog });
  assert.deepEqual(none.calls, { list: 0, readBodies: 0, refs: [] });
});

test("SKC-07: five Skills the Host's delegation named and five the page chose are read in two groups, each once", async () => {
  const seen: Array<{ actor: string; action: string; refs?: number; named: number }> = [];
  const client: ActionClient = {
    discoverOne: async () => undefined, discover: () => [],
    async invoke(caller, action, input) {
      const refs = (input as { refs?: SkillSelection[] }).refs;
      seen.push({ actor: caller.actor_id, action: action.capability_id, ...(refs ? { refs: refs.length } : {}), named: caller.skill_round!.named.length });
      return refs ? { results: refs.map(body) } : { skills: Array.from({ length: 10 }, (_, n) => entry(ref(n))) };
    },
  };
  const plugin: ActionCallContext = { actor_id: `plugin:${builtinPluginUuid("coding")}`, project_id: "project", audience: "plugin", principal: { kind: "plugin", plugin_uuid: UNNAMED_TEST_PLUGIN }, permissions: [SKILLS_READ_PERMISSION] };
  const person: ActionCallContext = { actor_id: "person", project_id: "project", audience: "agent", principal: { kind: "assistant" }, permissions: [] };
  const delegated = Array.from({ length: 5 }, (_, n) => ref(n)), chosen = Array.from({ length: 5 }, (_, n) => ref(n + 5));
  const catalog = roundSkillCatalog({ client, plugin, delegated: { person, refs: delegated }, named: delegated, consumer: "coding" });
  const { adapter } = recordingAdapter();
  const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() }); host.register(adapter);
  const run = await host.start("probe", startRequest([...delegated, ...chosen]), { manifest, authorizedDirectories: [DIRECTORY], skillCatalog: catalog });
  const count = (action: string, actor: string) => seen.filter(call => call.action === action && call.actor === actor);
  assert.equal(count("skills.catalog.list", `plugin:${builtinPluginUuid("coding")}`).length, 1);
  assert.equal(count("skills.catalog.list", "person").length, 1);
  assert.deepEqual(count("skills.body.read", `plugin:${builtinPluginUuid("coding")}`).map(call => call.refs), [5], "the page's choices are read as the plugin");
  assert.deepEqual(count("skills.body.read", "person").map(call => call.refs), [5], "the delegated ones as the person who named them");
  assert.equal(seen.length, 4);
  assert.ok(seen.every(call => call.named === 5), "every read carries the round's named list");
  assert.deepEqual(run.frozen.skills.map(skill => skill.named), [...delegated.map(() => true), ...chosen.map(() => false)]);
});

test("SKP-07, SKC-08: a Skill the catalog no longer serves refuses the round before the Runtime is asked, and no other version is read", async t => {
  t.after(installTextForTest({ locale: "en", packs: [shippedPagePack("workbench", "en")] }));
  const reasons = { not_current: "workbench.agent-host.error.skill-changed", off: "workbench.agent-host.error.skill-off",
    plugin_disabled: "workbench.agent-host.error.skill-plugin-disabled" };
  for (const refused of ["not_current", "off", "plugin_disabled"] as const) {
    const { adapter, seen } = recordingAdapter();
    const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() }); host.register(adapter);
    const { catalog, calls } = countingCatalog(undefined, skill => skill.skill_id === "skill-2" ? { ok: false, ref: skill, reason: refused } : body(skill));
    await assert.rejects(host.start("probe", startRequest([ref(1), ref(2)]), { manifest, authorizedDirectories: [DIRECTORY], skillCatalog: catalog }),
      { code: "agent.capability_unavailable", text_key: "workbench.agent-host.error.skills-refused",
        text_args: { skills: { kind: "list", items: [uiText.text(reasons[refused], { name: "skill-2" })] } } });
    assert.equal(seen.length, 0, `${refused}: the Runtime never starts`);
    assert.deepEqual(calls, { list: 1, readBodies: 1, refs: [2] }, `${refused}: nothing is read again`);
  }
});

test("SKC-13: a catalog Skill that names a tool the role lacks starts the round, and the round still has no such tool", async () => {
  const { adapter, seen } = recordingAdapter();
  const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() }); host.register(adapter);
  const { catalog } = countingCatalog(() => ["read-file", "change-capability"]);
  const run = await host.start("probe", startRequest([ref(1)]), { manifest, authorizedDirectories: [DIRECTORY], skillCatalog: catalog,
    reply_language: { locale: "en", name: "English" } });
  assert.deepEqual(seen[0]!.role!.skills![0]!.tools, ["read-file", "change-capability"], "the Skill is described as declared");
  assert.deepEqual(seen[0]!.role!.host_tools, ["read-file"], "the role is not widened");
  assert.deepEqual(run.frozen.host_tools, ["read-file"]);
  assert.equal(run.frozen.reply_locale, "en", "the record names the language the round replies in");
});

test("SKC-13: a catalog Skill that names a tool the role lacks brings its text to a Prologue round, never that tool", { timeout: 30_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "agent-skill-tools-"));
  const offered: string[][] = [];
  const systems: string[] = [], messages: string[] = [];
  const modelEndpoint = await loopbackModel(t, async (input: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(await new Request(input, init).text()) as { tools?: Array<{ name: string }>; system?: unknown; messages?: unknown };
    offered.push((body.tools ?? []).map(tool => tool.name));
    systems.push(JSON.stringify(body.system ?? "")); messages.push(JSON.stringify(body.messages));
    return cogniaModelResponse("Done.");
  });
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "c4adb8d0-db3a-429c-9385-aa9ffce62491", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"),
    reviewQueue: new AgentReviewQueue({ permissions: testPermissionService() }),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "fixture-only" });
  t.after(async () => { await adapter.close(); await rm(home, { recursive: true, force: true }); });
  const owner = { project_id: "skills", plugin_id: "1f390ec9-90d4-40dc-9d14-6a9f4f341144", install_id: "test", actor_id: "person" };
  const session = await adapter.createSession({ ...owner, role_id: "helper", title: "Skills" });
  const skill = { ref: ref(1), name: "Write a weekly review", tools: ["ask-user", "change-capability"], named: false, body: "Use the review template." };
  const role = { role_id: "helper", execution: "operate" as const, prompts: [], host_tools: ["ask-user"], skills: [skill] };
  const handle = await adapter.start({ ...owner, session, role_id: "helper", role, skills: [skill.ref], task: "写周报" });
  for (const deadline = Date.now() + 20_000; !offered.length;) { assert.ok(Date.now() < deadline, "the model was never called"); await new Promise(resolve => setTimeout(resolve, 20)); }
  assert.ok(offered[0]!.some(name => name.includes("ask-user")), "the role's own tool is offered");
  assert.ok(!offered[0]!.some(name => name.includes("change-capability")), "the Skill's other tool is not");
  assert.match(messages.join(""), /Use the review template\./, "the Skill's body reaches the round");
  assert.doesNotMatch(systems.join(""), /Use the review template\./, "and leaves the system part as in every other round");
  assert.deepEqual(handle.frozen.host_tools, ["ask-user"]);
});

test("a long selected Skill survives the catalog, freeze and scoped SDK read without changing its tools or substituting author text", { timeout: 30_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "agent-skill-long-"));
  const before = "技能方法\n".repeat(23_000), last = "最后一句 $ARGUMENTS {{original}}";
  const requests: Array<{ tools: { name: string }[]; system: unknown; messages: unknown }> = [];
  const endpoint = await loopbackModel(t, async (input, init) => {
    requests.push(await new Request(input, init).json());
    const pointer = JSON.stringify(requests[0]!.messages).match(/method-[0-9a-f]{16}/)?.[0];
    return requests.length === 1 ? cogniaScriptedResponse({ name: "read-round-text", input: { id: pointer, offset: before.length - 50 } }) : cogniaModelResponse("Done.");
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards,
    app: { appId: "c4adb8d0-db3a-429c-9385-aa9ffce62491", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "fixture-only" });
  t.after(async () => { await adapter.close(); await rm(home, { recursive: true, force: true }); });
  const host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  host.register(adapter);
  const owner = { project_id: "skills", plugin_id: PLUGIN, install_id: "test", actor_id: "person" };
  const directory = { canonical_path: home, realpath_verified: true };
  const session = await adapter.createSession({ ...owner, title: "Read last page" });
  const { catalog } = countingCatalog(() => ["ask-user", "read-file"], item => ({ ok: true, ref: item, name: item.skill_id, body: before + last }));
  const handle = await host.start("prologue", { ...owner, directory, session, task: "Read the last sentence", role_id: "reader", skills: [ref(1)] },
    { manifest, authorizedDirectories: [home], skillCatalog: catalog });
  const terminal = await new Promise<AgentRunView>(resolve => {
    const off = adapter.observe(handle.ref, view => {
      if (["completed", "failed", "cancelled", "stopped"].includes(view.phase)) { queueMicrotask(() => off()); resolve(view); }
    });
  });
  assert.equal(terminal.phase, "completed", terminal.stop_reason);
  assert.ok(!JSON.stringify(requests[0]).includes(last));
  assert.ok(requests[0]!.tools.some(tool => tool.name === "read-round-text"));
  assert.ok(!requests[0]!.tools.some(tool => tool.name === "ask-user"));
  assert.ok(requests.slice(1).some(request => JSON.stringify(request.messages).includes(last)));
  assert.deepEqual(handle.frozen.host_tools, ["read-file"]);
});

test("a Skill a conversation was told of is gone once it is off, uninstalled or cannot run, and one nobody can answer for goes too", async () => {
  const { catalog } = countingCatalog();
  const now: SkillCatalogEntry[] = [entry(ref(1)), { ...entry(ref(2)), state: "off" }, { ...entry(ref(3)), availability: { available: false, reason: "plugin_disabled" } }];
  const page = { subject: { kind: "page", id: "1" }, pin: { mode: "current" as const, read_revision: "1" } }, asked: string[] = [];
  const caller = {
    skillCatalog: { ...catalog, list: async () => now }, sourceStands: async (source: typeof page) => { asked.push(source.subject.kind); } };
  const gone = async (skillCatalog = caller.skillCatalog) => (await goneSources({ ...caller, skillCatalog } as never, [ref(1), ref(2), ref(3), ref(4)].map(skillSource).concat(page as never), 1_000, "prologue")).map(({ subject }) => JSON.parse(subject.id)[1]);
  assert.deepEqual(await gone(), ["skill-2", "skill-3", "skill-4"]);
  assert.deepEqual(asked, ["page"], "any other source is asked of its own reader");
  assert.deepEqual(await gone({ ...catalog, list: async () => { throw new Error("The catalog is closed"); } }), ["skill-1", "skill-2", "skill-3", "skill-4"]);
});

test("what an action listed stands while an Agent may call that action, and goes where nobody can say", async () => {
  const list = { capability_id: "pages.list", provider_id: "pages" }, view = (available: boolean) => ({ capability_id: list.capability_id, provider: { provider_id: list.provider_id }, availability: { available } });
  const stands = async (discover?: () => Promise<unknown[]>) => (await goneSources({ sourceStands: async () => {}, ...(discover ? { actions: async (runtime: string) => { assert.equal(runtime, "prologue"); return { discover }; } } : {}) } as never, [actionSource(list)], 1_000, "prologue")).length === 0;
  assert.deepEqual([await stands(async () => [view(true)]), await stands(async () => [view(false)]), await stands(async () => [{ ...view(true), provider: { provider_id: "others" } }]), await stands(async () => { throw new Error("Closed"); }), await stands()], [true, false, false, false, false]);
});

test("a source its owner says changed while it was read is asked for again, and goes if it is refused then or never answers; any other refusal is an answer", async () => {
  const page = { subject: { kind: "page", id: "1" }, pin: { mode: "current" as const, read_revision: "1" } }, refusal = (kind: "conflict" | "forbidden") => new ActionError("page.refused", "No", { kind, text_key: "common.error.unavailable" });
  for (const [answers, stands, looks] of [[["conflict", null], true, 2], [["conflict", "forbidden"], false, 2], [["conflict", "conflict", "conflict", "conflict", null], true, 5], [["conflict", "conflict", "conflict", "conflict", "conflict", null], false, 5], [["forbidden", null], false, 1]] as const) {
    let look = 0;
    const gone = await goneSources({ sourceStands: async () => { const refused = answers[look++]; if (refused) throw refusal(refused); } } as never, [page], 1_000, "prologue");
    assert.deepEqual([gone.length === 0, look], [stands, looks], answers.join());
  }
});

test("sources asked about at once go to the knowledge service in one call for each kind, and each gets its own answer", async () => {
  const calls: ActionSubject[][] = [], slow = Promise.withResolvers<void>();
  const stands = standsInKnowledge(async ({ subjects }) => {
    calls.push(subjects);
    if (subjects[0]!.kind === "slow") await slow.promise;
    if (subjects[0]!.kind === "broken") throw new ActionError("actions.service_unavailable", "No", { kind: "unavailable", text_key: "common.error.unavailable" });
    if (subjects.some(({ id }) => id === "late")) { if (subjects.length === 1) { await slow.promise; return { standing: [{ subject: subjects[0]!, refused: null }], waiting: [] }; } }
    return { waiting: subjects.filter(({ id }) => id === "late"), standing: subjects.filter(({ id }) => id !== "kept" && id !== "late").map(subject => ({ subject, refused: subject.id === "archived" ? { code: "knowledge.unreadable", kind: "unavailable" as const, state: "archived" } : null })) };
  });
  const said = (kind: string, id: string) => stands({ kind, id }).then(() => "stands", (error: unknown) => error as ActionError);
  const other = said("slow", "1"), late = said("page", "late"), [first, again, archived, kept, broken] = await Promise.all([said("page", "1"), said("page", "1"), said("page", "archived"), said("page", "kept"), said("broken", "1")]);
  assert.deepEqual(calls.map(call => call.map(({ kind, id }) => `${kind} ${id}`).join()).sort(), ["broken 1", "page late", "page late,page 1,page archived,page kept", "slow 1"],
    "one that takes long holds up neither another kind nor its own: it is asked about again alone");
  assert.deepEqual([first, again], ["stands", "stands"]);
  assert.ok(saysArchived(archived) && !saysNothing(archived));
  assert.equal((kept as ActionError).code, "knowledge.excluded", "one left out of the answer is kept from AI");
  assert.ok(!saysNothing(kept) && saysNothing(broken));
  slow.resolve();
  assert.deepEqual([await other, await late], ["stands", "stands"]);
  await stands({ kind: "page", id: "2" });
  assert.deepEqual(calls.at(-1), [{ kind: "page", id: "2" }], "what is asked later is asked anew");
});

test("sources that are answered for one at a time are asked about together a few times only, and then each alone", async () => {
  const calls: number[] = [], stands = standsInKnowledge(async ({ subjects }) => {
    calls.push(subjects.length);
    return { standing: [{ subject: subjects[0]!, refused: null }], waiting: subjects.slice(1) };
  });
  await Promise.all(Array.from({ length: 10 }, (_, id) => stands({ kind: "page", id: String(id) })));
  assert.deepEqual(calls, [10, 9, 8, 7, 1, 1, 1, 1, 1, 1]);
});

test("before a request of a round, nothing is sent until each owner has said: a refusal takes its source at once, and one that never says goes too", async () => {
  const page = { subject: { kind: "page", id: "1" }, pin: { mode: "current" as const, read_revision: "1" } };
  const refused = (code: string, kind: "conflict" | "forbidden" | "not_found" | "unavailable" | "upstream" | "cancelled", details?: object) => new ActionError(code, "No", { kind, details: { ...details }, text_key: "common.error.unavailable" });
  const silent = [refused("page.changed", "conflict"), refused("page.failed", "upstream"), refused("actions.service_unavailable", "unavailable"), refused("knowledge.unreadable", "unavailable", { state: "unknown" }), refused("actions.cancelled", "cancelled"),
    new ActionError("actions.provider_changed", "No", { text_key: "common.error.unavailable" }), new Error("Broken")];
  const archived = refused("knowledge.unreadable", "unavailable", { state: "archived" });
  const settled = [refused("knowledge.excluded", "forbidden"), refused("page.missing", "not_found"), refused("knowledge.unreadable", "unavailable", { state: "deleted" })];
  /** Whether the source goes, and how often it was asked for, when its owner says these one after another and then that it stands. */
  const ask = async (during: "any" | "archived", answers: readonly unknown[], ms = 1_000, revocationSignal?: AbortSignal) => {
    let look = 0;
    const gone = await goneSources({ manifest, sourceStands: async () => { const said = answers[look++]; if (said) throw said; }, revocationSignal } as never, [page], ms, "prologue", during);
    return [gone.length === 1, look];
  };
  for (const during of ["any", "archived"] as const) {
    for (const error of silent) assert.deepEqual(await ask(during, [error]), [false, 2], String(error));
    for (const error of settled) assert.deepEqual(await ask(during, [error]), [true, 1], error.code);
    assert.deepEqual(await ask(during, [archived]), [during === "any", 1]);
    assert.equal((await goneSources({ manifest, sourceStands: () => new Promise(() => {}) } as never, [page], 50, "prologue", during)).length, 1);
  }
  for (const during of ["any", undefined] as const) await assert.rejects(goneSources({ manifest, sourceStands: async () => { throw refused("actions.host_closed", "unavailable"); } } as never, [page], 1_000, "prologue", during), { code: "actions.host_closed" }, "the platform closing is no answer: nothing goes for it");
  let looks = 0;
  const never = { manifest, sourceStands: async () => { looks++; throw silent[3]; } };
  assert.equal((await goneSources(never as never, [page], 300, "prologue", "any")).length, 1, "it says nothing for as long as a request waits");
  const then = looks;
  await new Promise(later => setTimeout(later, 500));
  assert.ok(looks <= then + 1, "nobody asks on");
  await assert.rejects(ask("any", Array(100).fill(silent[3]), 5_000, AbortSignal.timeout(100)), { name: "TimeoutError" }, "a round revoked meanwhile waits no longer");
});

test("the Skills chosen for a round are told in full while they fit their share of its window, and else read by range", () => {
  const skills = [1, 2, 3].map(n => ({ ref: ref(n), name: `Skill ${n}`, tools: [], named: false, body: `${n}`.repeat(3_000) }));
  const ways = (room: number, each?: number) => skillMaterials(skills, room, each).map(one => one.read_by_range ?? false);
  assert.deepEqual([ways(100_000), ways(8_000), ways(100_000, 2_000)], [[false, false, false], [false, false, true], [true, true, true]]);
  for (const one of skillMaterials(skills, 100)) assert.ok(one.text.endsWith(one.title.at(-1)!.repeat(3_000)), "nothing of it is lost");
});

// SKL-16 (the basic layer): the round says every Skill it could not read, each with its own reason, that it did not start and that
// nothing was swapped in — not only the first one it met.
test("SKL-16: two Skills that cannot be read are both said, each with its reason, and the round does not start", async t => {
  t.after(installTextForTest({ locale: "en", packs: [shippedPagePack("workbench", "en")] }));
  const { adapter, seen } = recordingAdapter();
  const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() }); host.register(adapter);
  const { catalog } = countingCatalog(undefined, skill => skill.skill_id === "skill-1" ? { ok: false, ref: skill, reason: "off" }
    : skill.skill_id === "skill-2" ? { ok: false, ref: skill, reason: "connection_missing", detail: "Google Calendar" } : body(skill));
  await assert.rejects(host.start("probe", startRequest([ref(1), ref(2), ref(3)]), { manifest, authorizedDirectories: [DIRECTORY], skillCatalog: catalog }),
    { code: "agent.capability_unavailable", text_key: "workbench.agent-host.error.skills-refused",
      text_args: { skills: { kind: "list", items: [
        uiText.text("workbench.agent-host.error.skill-off", { name: "skill-1" }),
        uiText.text("workbench.agent-host.error.skill-service", { name: "skill-2", service: "Google Calendar" }),
      ] } } }, "the list gives both reasons and the service, and leaves out the readable skill");
  assert.equal(seen.length, 0, "the Runtime never starts");
});

// SKP-10 (round-2 review, fixed): who a round's Skill reads are for was decided while freezing and then lost for the round's own
// tool calls — a `coding` round could not read an `auto`, `applies_to: coding` Skill while it ran. The Host's action port now gets the
// round's consumer and named list, so every tool call carries them.
async function skillRoundCarried(folder: boolean) {
  const seen: unknown[][] = [];
  const { adapter } = recordingAdapter();
  adapter.descriptor.supports_action_tools = true;
  const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() }); host.register(adapter);
  const view: never = { capability_id: "demo.read", provider: { provider_id: "demo", title: "示例", kind: "plugin" },
    operation: "query", availability: { available: true },
    action: { title: "读", description: "", kind: "query", audiences: ["agent"], effect: "read", subject_kinds: [], permissions: [],
      input_schema: { type: "object" }, output_schema: { type: "object" } } } as never;
  const selected = { capability_id: "demo.read", provider_id: "demo" };
  const lookups: unknown[] = [];
  const authority = { manifest, authorizedDirectories: [DIRECTORY],
    skillCatalog: { ...countingCatalog().catalog, consumer: "coding" },
    actions: async (...args: unknown[]) => { seen.push(args); return {
      discover: async () => assert.fail("a fixed tool needs no directory"),
      discoverOne: async (ref: unknown) => { lookups.push(ref); return view; }, invoke: async () => ({}),
    }; } };
  const { directory, ...request } = startRequest([]);
  await host.start("probe", { ...request, ...(folder ? { directory } : {}), action_tools: [selected] }, authority);
  assert.deepEqual(lookups, [selected]);
  const round = (seen[0]?.[1] as AgentRoundCalls).skillRound!;
  assert.deepEqual({ consumer: round.consumer, named: round.named }, { consumer: "coding", named: [] }, "the round's tool calls read the catalog as that round");
  // SKL-02: the round's number is what the catalog counts its three automatic Skills against.
  assert.match(round.round ?? "", /^[0-9a-f-]{36}$/, "and carry the round's own number");
}
test("SKP-10: a coding round's tool calls carry its Skill consumer and the named list", () => skillRoundCarried(true));
test("SKP-10: a round given no folder carries its Skill consumer and the named list too", () => skillRoundCarried(false));
