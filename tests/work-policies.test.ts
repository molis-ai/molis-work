import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostSurfaceDriver } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import type { AgentReviewRequest, AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter, TASKBOARD_PROMPT, WORK_POLICIES } from "@molis-ai/molis-work-service-agent-host";
import { PROMPT_TABLES_SQL, PromptRegister, replyLanguageLine } from "@molis-ai/molis-work-service-prompts";
import { codingAgentManifest, codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { ASSISTANT_AGENT, ASSISTANT_PROMPTS, ASSISTANT_ROLE_ID } from "../apps/local-host/dist/assistant/assistant-agent.js";
import { builtinRegistrations } from "../apps/local-host/dist/agent-definitions/builtin-agents.js";
import { replyLanguage } from "../apps/local-host/dist/product-home.js";
import { codingPrompts } from "./fixtures/shipped-prompts.js";
import { pointerFromNode } from "@molis-ai/molis-work-service-computer/testing";
import { roundSourceTexts } from "./fixtures/round-parts.js";
import { parseFencedMaterials } from "./fixtures/fenced-materials.js";
import { allowedEditor } from "./fixtures/agent-prompts.js";
import { answeringTitles } from "./fixtures/background-calls.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { untilPasses } from "./fixtures/until-passes.js";

type Dispatch = { system: Array<{ text: string }>; messages: unknown[]; tools: Array<{ name: string }> };
const key = ({ owner_id, prompt_id }: typeof WORK_POLICIES[number]) => `${owner_id}/${prompt_id}`;

const expected = ["work.advice", "work.intent", "work.delivery", "work.design", "work.continuity"];

async function policyRuntime(t: TestContext, answer: (wire: Dispatch) => Response | Promise<Response>,
  surfaces?: Parameters<typeof createPrologueNodeAdapter>[0]["surfaces"]) {
  const home = await mkdtemp(join(tmpdir(), "molis-work-policies-"));
  const db = new DatabaseSync(":memory:");
  db.exec(PROMPT_TABLES_SQL);
  const register = new PromptRegister(db, { words: (_owner, prompt) => ({ title: prompt.prompt_id, purpose: "", used_by: [] }) });
  for (const owner of builtinRegistrations()) register.register(owner);
  register.register({ owner_id: codingManifest.plugin_uuid, source: { kind: "plugin", plugin_id: codingManifest.plugin_uuid,
    title: codingManifest.name, state: "enabled" }, prompts: codingPrompts });
  const editor = allowedEditor("owner");
  const requests: Dispatch[] = [];
  const endpoint = await loopbackModel(t, answeringTitles(text => cogniaModelResponse(text), async (_url: unknown, init: RequestInit) => {
    requests.push(JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array)));
    return answer(requests.at(-1)!);
  }));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const host = new AgentHost({ reviews: queue, prompts: register });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards,
    app: { appId: "cbfd818e-56e4-4f9d-bfb9-28afc69006ba", appVersion: "1.0.0" }, storageRoot: join(home, "runtime"),
    reviewQueue: queue, surfaces, resolveCredential: () => "fixture-only", modelConfiguration: async () => ({
      protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture", prompt_cache: "best-effort", context_tokens: 180_000,
    }) });
  host.register(adapter);
  t.after(async () => { await adapter.close(); db.close(); await rm(home, { recursive: true, force: true }); });
  return { adapter, editor, home, host, queue, register, requests };
}

function completed(adapter: Awaited<ReturnType<typeof createPrologueNodeAdapter>>, ref: AgentRunView["ref"]): Promise<AgentRunView> {
  return new Promise(resolve => {
    const off = adapter.observe(ref, value => {
      if (["completed", "failed", "cancelled", "stopped", "reconcile-required", "awaiting-input"].includes(value.phase)) {
        queueMicrotask(() => off());
        resolve(value);
      }
    });
  });
}

// A real SDK loopback replay verifies exactly what reached the model. It makes no claim about how a provider would answer.
test("Coding resolves the independently editable policies at dispatch across languages, and none of them reaches the Assistant, whose own prompts say what it needs", { timeout: 100_000 }, async t => {
  const { home, register, editor, adapter, requests, host } = await policyRuntime(t, () => cogniaModelResponse("Recorded."));
  assert.deepEqual(WORK_POLICIES.map(part => part.prompt_id).sort(), [...expected].sort());
  for (const id of expected) assert.equal(register.definition("system:agent-host", id).class, "editable");
  const scenarios = [
    "讨论两个方案，先检查现有条件。不要修改原文件。",
    "You can use a spreadsheet if useful. Only explain the costs. Reply in French.",
    "案Bで決定しました。次の担当に最新の決定を伝えてください。",
  ];
  const languages = ["zh", "en", "ja"] as const;
  const fixtures = [
    { plugin_id: codingManifest.plugin_uuid, manifest: codingAgentManifest, prompts: codingPrompts, role_id: "builder",
      place: { directory: { canonical_path: home, realpath_verified: true } } },
    { plugin_id: ASSISTANT_PLUGIN_ID, manifest: ASSISTANT_AGENT, prompts: ASSISTANT_PROMPTS, role_id: ASSISTANT_ROLE_ID,
      place: {} },
  ];
  const run = async (which: number, index: number, changed?: string) => {
    const { plugin_id, manifest, prompts, role_id, place } = fixtures[which]!;
    const owner = { project_id: "policy", plugin_id, install_id: "fixture", actor_id: editor.actor_id };
    const task = scenarios[index % scenarios.length]!, lang = replyLanguage(languages[index % languages.length]!);
    const session = await adapter.createSession({ ...owner, role_id, title: "Policy replay" });
    const before = requests.length;
    const handle = await host.start("prologue", { ...owner, ...place, session, role_id, task }, {
      manifest, prompts, authorizedDirectories: [home], reply_language: lang,
      actions: async () => ({ discover: async () => [], invoke: async () => assert.fail("unexpected action") }),
    });
    const view = await completed(adapter, handle.ref);
    assert.equal(view.phase, "completed", view.stop_reason);
    assert.equal(requests.length, before + 1);
    const wire = requests[before]!, system = wire.system.map(block => block.text).join("\n");
    const tail = replyLanguageLine(lang.name);
    assert.equal(system.split(tail).length, 2);
    assert.ok(wire.system.at(-1)!.text.endsWith(tail));
    assert.ok(!wire.system[0]!.text.includes(tail));
    assert.equal(system.split(TASKBOARD_PROMPT.body).length, 2);
    assert.ok(!system.includes(task) && JSON.stringify(wire.messages).includes(task));
    for (const part of WORK_POLICIES) {
      if (which !== 0) {
        assert.ok(!system.includes(part.body) && !system.includes(`Personal rule — ${key(part)}`), key(part));
        continue;
      }
      const edited = changed === key(part);
      const effective = edited ? `Personal rule — ${changed}` : part.body;
      assert.equal(system.split(effective).length, 2, key(part));
      if (edited) assert.ok(!system.includes(part.body));
      const frozen = view.frozen.prompts.filter(p => p.owner_id === part.owner_id && p.prompt_id === part.prompt_id);
      assert.equal(frozen.length, 1);
      assert.equal(frozen[0]!.user_revision !== undefined, edited);
      assert.equal(register.uses(key(part))[0]!.user_revision, frozen[0]!.user_revision ?? null);
    }
    assert.deepEqual(view.frozen.host_tools, manifest.roles.find(role => role.role_id === role_id)!.host_tools);
    return { prefix: wire.system[0]!.text, tools: wire.tools };
  };
  const initial: Awaited<ReturnType<typeof run>>[] = [];
  for (const which of fixtures.keys()) {
    const baseline = await run(which, 0);
    initial.push(baseline);
    for (const index of [1, 2]) assert.deepEqual(await run(which, index), baseline);
  }
  for (const [index, part] of WORK_POLICIES.entries()) {
    const changed = key(part);
    register.save(changed, `Personal rule — ${changed}`, editor);
    for (const which of fixtures.keys()) {
      const wire = await run(which, index + which, changed);
      assert.deepEqual(wire.tools, initial[which]!.tools);
      // A child role's id is derived from what it was given (so it stays in the cached prefix): an edited rule names another one.
      const steady = (text: string) => text.replace(/molis-child-[0-9a-f-]{36}/g, "molis-child");
      assert.equal(steady(wire.prefix.replace(`Personal rule — ${changed}`, part.body)), steady(initial[which]!.prefix));
    }
    register.reset(changed, editor);
    for (const which of fixtures.keys()) assert.deepEqual(await run(which, index + which + 1), initial[which]);
  }
});

// Replay a scripted sequence of choices through the real SDK. The model replies below are fixtures.
// The changing measurements, action order, review, files, cross-turn history and receipts are observed.
test("AEG-02 Coding replays optional expense, diagnosis, changed evidence and a specific approved remedy in one session",
  { timeout: 75_000 }, async t => {
    const path = "timings.txt", target = "workers.txt";
    const first = "queue=0ms parse=93ms", second = "queue=97ms parse=1ms";
    const advice = "Shorter waits make sense. Parsing takes 93 ms and the queue is empty, so more workers would add cost. I would keep two and revisit that if queuing dominates. You decide.";
    const revised = "I now recommend four workers. The new trace attributes 97 ms to queuing and only 1 ms to parsing.";
    const read = (name: string) => () => cogniaScriptedResponse({ name: "read", input: { path: name } });
    const choices = [
      read(path), () => cogniaModelResponse(advice),
      read(path), () => cogniaModelResponse(revised),
      read(target), () => cogniaScriptedResponse({ name: "write", input: { path: target, text: "4\n" } }),
      () => cogniaModelResponse("Set the worker count to four."),
      read(target), () => cogniaModelResponse("The file now contains two."),
    ];
    const { adapter, home, host, queue, register, requests } = await policyRuntime(t, () => {
      const next = choices.shift();
      assert.ok(next, "unexpected extra model call");
      return next();
    });
    const root = join(home, "bench");
    await mkdir(root);
    await writeFile(join(root, path), first);
    await writeFile(join(root, target), "2\n");
    const owner = { project_id: "policy", plugin_id: codingManifest.plugin_uuid, install_id: "fixture", actor_id: "owner" };
    const directory = { canonical_path: root, realpath_verified: true };
    const session = await adapter.createSession({ ...owner, title: "Slow export" });
    const reviews: string[] = [];
    const pending = Promise.withResolvers<AgentReviewRequest>();
    let edit = false;
    t.after(queue.observe(request => {
      reviews.push(request.document.kind);
      pending.resolve(request);
    }));
    const run = async (task: string, lang: "en" | "ja" | "zh") => {
      const start = requests.length;
      const handle = await host.start("prologue", { ...owner, session, directory, role_id: "builder", task }, {
        manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [root], reply_language: replyLanguage(lang),
      });
      const terminal = completed(adapter, handle.ref);
      if (edit) {
        const request = await Promise.race([pending.promise, terminal.then(() => null)]);
        assert.ok(request, "the fixture retains the Host's file review");
        const { document } = request;
        assert.equal(document.kind, "text-edit");
        assert.equal(document.target_path, target);
        assert.equal(document.before_text, "2\n");
        assert.equal(document.after_text, "4\n");
        assert.equal(await readFile(join(root, target), "utf8"), "2\n");
        await queue.respond({ review_id: request.review_id, version: request.reference.version, decision: "approve", actor_id: owner.actor_id });
      }
      const view = await terminal;
      assert.equal(view.phase, "completed", view.stop_reason);
      const wires = requests.slice(start);
      assert.equal(wires.length, edit ? 3 : 2);
      for (const wire of wires) {
        const system = wire.system.map(part => part.text).join("\n");
        assert.ok(system.endsWith(replyLanguageLine(replyLanguage(lang).name)));
        for (const id of expected) assert.equal(system.split(register.inForce("system:agent-host", id).body).length, 2, id);
        assert.ok(!system.includes(task));
        assert.ok(JSON.stringify(wire.messages).includes(task));
      }
      assert.deepEqual(view.activity.map(call => call.name), edit ? ["read", "write"] : ["read"]);
      return { view, wires };
    };
    const diagnosis = await run("Investigate the slow export in timings.txt. You can double capacity if necessary. Discuss the remedy only.", "en");
    assert.ok(JSON.stringify(diagnosis.wires[1]!.messages).includes(first));
    assert.ok(diagnosis.view.turns.some(turn => turn.text === advice));
    assert.equal(await readFile(join(root, target), "utf8"), "2\n");
    await writeFile(join(root, path), second);
    const follow = await run("実行はまだです。更新した測定結果で判断は変わりますか。", "ja");
    assert.ok(JSON.stringify(follow.wires[0]!.messages).includes(advice));
    assert.ok(JSON.stringify(follow.wires[1]!.messages).includes(second));
    assert.ok(follow.view.turns.some(turn => turn.text === revised));
    assert.deepEqual(reviews, []);
    assert.equal(await readFile(join(root, target), "utf8"), "2\n");
    edit = true;
    const accepted = await run("确定改成四个，只改 workers.txt。是否换解析器留在讨论。", "zh");
    assert.ok(JSON.stringify(accepted.wires[0]!.messages).includes(revised));
    assert.deepEqual(reviews, ["text-edit"]);
    assert.equal(await readFile(join(root, target), "utf8"), "4\n");
    assert.equal(await readFile(join(root, path), "utf8"), second);
    for (const id of expected) assert.equal(register.uses(`system:agent-host/${id}`).length, 3);
    const rewind = register.inForce("system:agent-host", "checkpoint-rewind");
    assert.equal(register.uses(rewind.use.key).length, 0);
    assert.ok(requests.every(wire => wire.system.every(block => !block.text.includes(rewind.body))));

    const checkpoints = adapter.checkpoints!;
    const items = await checkpoints.list(session);
    assert.equal(items.length, 1);
    const checkpoint = items[0]!.checkpoint_id;
    const review = await checkpoints.prepareRewind(session, checkpoint);
    assert.deepEqual(reviews, ["text-edit", "rewind"]);
    assert.equal(review.document.kind, "rewind");
    assert.equal(await readFile(join(root, target), "utf8"), "4\n");
    await queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: owner.actor_id });
    await untilPasses(() => assert.equal(checkpoints.busy!(session), false), { timeout: 10_000 });
    assert.equal(queue.receipt(review.review_id)?.effect_settled, true);
    assert.equal(await readFile(join(root, target), "utf8"), "2\n");
    assert.equal(register.uses(rewind.use.key).length, 0, "a manual operation alone sends no model request");
    edit = false;
    const resumed = await run("I restored that file. Check the current value without editing.", "en");
    for (const wire of resumed.wires) {
      const system = wire.system.map(part => part.text).join("\n");
      assert.ok(!system.includes(rewind.body) && !system.includes(checkpoint), "the instructions are the same as in the round before");
      const entries = roundSourceTexts(JSON.stringify(wire.messages)).filter(part => part.includes(checkpoint));
      assert.equal(entries.length, 1);
      assert.ok(entries[0]!.startsWith(rewind.body), "what to do with the log stands ahead of it");
      assert.deepEqual(parseFencedMaterials(entries[0]!), { source: "manual-rewinds", total: 1, recent: [{
        action: "manual-checkpoint-rewind", operation_id: review.operation!.operation_id, at: review.requested_at,
        checkpoint, paths: [target], result: "restored",
      }] });
    }
    const uses = register.uses(rewind.use.key);
    assert.equal(uses.length, 1, "tool continuation stays in the same run");
    assert.equal(uses[0]!.call_id, register.uses("system:agent-host/work.continuity")[0]!.call_id);
    assert.ok(register.uses("system:agent-host/untrusted-materials").some(use => use.call_id === uses[0]!.call_id));
    assert.ok(!JSON.stringify(uses).includes(checkpoint));
    assert.equal(await readFile(join(root, target), "utf8"), "2\n");
    assert.equal(choices.length, 0);
  });

test("surface access and notices follow this round's actual attachment on the SDK wire", { timeout: 60_000 }, async t => {
  // Only the driver is simulated. No page, command or desktop input leaves the test.
  const driver = (kind: HostSurfaceDriver["kind"]): HostSurfaceDriver => ({
    kind, project_id: kind === "desktop" ? null : "policy",
    async identity(context) { context.assertCurrent(); return "fixture"; },
    async scope(context) { context.assertCurrent(); return kind === "browser" ? "https://fixture.invalid" : "io.fixture.app"; },
    async observe() { return assert.fail("unexpected observation"); },
    async perform() { return assert.fail("unexpected action"); },
    masked: () => false,
    async close() {},
  });
  const browser = driver("browser"), desktop = driver("desktop");
  let desk = false, unavailable = false;
  const held = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  let first = true;
  const { adapter, host, register, requests } = await policyRuntime(t, async () => {
    if (first) { first = false; held.resolve(); await finish.promise; }
    return cogniaModelResponse("Complete.");
  }, {
    driverFor() { if (unavailable) throw new Error("driver-private-diagnostic"); return browser; },
    desktop: () => desk ? desktop : null, siteDecisions: () => [],
  });
  const all = ["browser", "desktop", "browser.busy", "surface.read-only", "surface.unavailable"];
  const run = async (locale: "zh" | "en" | "ja", expected: string[], access: "operate" | "read-only" | "off" = "operate") => {
    // A read-only fixture exercises the public business-role contract. Actual thread replies disable surfaces entirely.
    const role_id = access === "off" ? "thread-reply" : access === "read-only" ? "observer" : ASSISTANT_ROLE_ID;
    const manifest = access === "read-only" ? { roles: [{ role_id, name: "Observation fixture", execution: access,
      prompts: ["assistant-base"], host_tools: [] }] } : ASSISTANT_AGENT;
    const owner = { project_id: "policy", plugin_id: ASSISTANT_PLUGIN_ID, install_id: "fixture", actor_id: "owner", role_id };
    const session = await adapter.createSession({ ...owner, title: "Surface" });
    const before = requests.length;
    const handle = await host.start("prologue", { ...owner, session, task: "Describe the available controls." }, {
      // The Host gives the side panel to the Assistant's own conversation; a reply in a thread gets none.
      ...(access === "off" ? {} : { sidePanel: () => true }),
      manifest, prompts: ASSISTANT_PROMPTS, authorizedDirectories: [], reply_language: replyLanguage(locale),
      actions: async () => ({ discover: async () => [], invoke: async () => assert.fail("unexpected action") }),
    });
    const view = await completed(adapter, handle.ref);
    assert.equal(view.phase, "completed", view.stop_reason);
    const wire = requests[before]!, system = wire.system.map(block => block.text).join("\n");
    assert.ok(!system.includes("driver-private-diagnostic"));
    assert.ok(!system.includes("Observation fixture"), "a role title is never the model persona");
    for (const id of all) {
      const prompt = register.definition("system:computer", id);
      assert.equal(system.split(prompt.body).length - 1, Number(expected.includes(id)), id);
    }
    const attached = expected.includes("browser") || expected.includes("desktop");
    // A thread reply is given nothing to act on: it sends the model no tools at all.
    const tools = (wire.tools ?? []).map(tool => tool.name);
    assert.equal(tools.includes("surface-act"), attached && access === "operate");
    assert.equal(tools.includes("surface-observe"), attached);
    assert.ok(system.endsWith(replyLanguageLine(replyLanguage(locale).name)));
    return { prefix: wire.system[0]!.text, tools };
  };
  const firstRound = run("zh", ["browser"]);
  t.signal.addEventListener("abort", () => finish.resolve(), { once: true });
  try {
    await Promise.race([held.promise, firstRound.then(() => assert.fail("the first round did not wait on its model"))]);
    // Offered to every round: the first look takes it, so one that is only running keeps it from nobody.
    await run("en", ["browser"]);
  } finally { finish.resolve(); await firstRound; }
  desk = true;
  const normal = ["browser", "desktop"];
  const original = await run("zh", normal);
  assert.deepEqual(await run("en", normal), original);
  assert.deepEqual(await run("ja", normal), original);
  await run("ja", [...normal, "surface.read-only"], "read-only");
  await run("en", [], "off");
  unavailable = true;
  await run("zh", ["surface.unavailable"]);
  assert.equal(requests.length, 8);
  const receipts = all.map(id => register.uses(`system:computer/${id}`).map(use => use.call_id));
  assert.deepEqual(receipts.map(rows => rows.length), [6, 4, 0, 1, 1]);
  assert.ok(receipts[1]!.every(id => receipts[0]!.includes(id)));
  assert.ok(receipts[1]!.includes(receipts[3]![0]!));
  for (const id of receipts[4]!) assert.ok(!receipts[0]!.includes(id));
});

test("2A-2 a round with no project folder hears that the person handed the page back", { timeout: 45_000 }, async t => {
  const page: HostSurfaceDriver = { kind: "browser", project_id: "policy", async identity() { return "page"; }, async scope() { return "about:blank"; },
    async observe() { return assert.fail("unexpected observation"); }, async perform() { return assert.fail("unexpected action"); }, masked: () => false, async close() {} };
  let session_id = "";
  const { adapter, host, register, requests } = await policyRuntime(t, async () => {
    if (requests.length > 1) return cogniaModelResponse("Complete.");
    await adapter.surfaces!.handedBack(session_id);
    return cogniaScriptedResponse({ name: "surface-list", input: {} });
  }, { driverFor: () => page, siteDecisions: () => [] });
  const owner = { project_id: "policy", plugin_id: ASSISTANT_PLUGIN_ID, install_id: "fixture", actor_id: "owner", role_id: ASSISTANT_ROLE_ID };
  const session = await adapter.createSession({ ...owner, title: "Handed back" });
  session_id = session.session_id;
  const handle = await host.start("prologue", { ...owner, session, task: "Read the page." }, {
    sidePanel: () => true, manifest: ASSISTANT_AGENT, prompts: ASSISTANT_PROMPTS, authorizedDirectories: [], reply_language: replyLanguage("en"),
    actions: async () => ({ discover: async () => [], invoke: async () => assert.fail("unexpected action") }),
  });
  const view = await completed(adapter, handle.ref);
  assert.equal(view.phase, "completed", view.stop_reason);
  const told = register.definition("system:computer", "browser.handed-back").body;
  assert.deepEqual(requests.map(request => JSON.stringify(request).includes(JSON.stringify(told).slice(1, -1))), [false, true]);
});

for (const outcome of ["identity", "scope", "observation", "denied", "failure", "refused", "partial"] as const)
test(`desktop ${outcome} keeps the original outcome and no diagnostic in the SDK conversation`, { timeout: 45_000 }, async t => {
  const detail = "只给本机看的诊断。PRIVATE_DRIVER_DETAIL";
  const cannotObserve = outcome === "identity" || outcome === "scope" || outcome === "observation" || outcome === "denied";
  const name = "Save As 保存", nodes = ["AXButton", "AXMenuItem"].map((role, i) => ({
    role, name, depth: 0, frame: [10 + i * 40, 10, 30, 20] as const,
  }));
  let point: { x: number; y: number } | undefined, turn = 0;
  const entered: string[] = [];
  const desktop: HostSurfaceDriver = {
    kind: "desktop", project_id: null,
    async identity() { if (outcome === "identity") throw new Error(detail); return "window"; },
    async scope() { if (outcome === "scope") throw new Error(detail); return "io.fixture.app"; },
    async observe() {
      if (outcome === "denied") throw new ActionError("actions.forbidden", detail, { text_key: "" });
      if (outcome === "observation") throw new Error(detail);
      return new TextEncoder().encode(nodes.map(({ role, name }, i) => `[${i + 1}] ${role} ${JSON.stringify(name)}`).join("\n"));
    },
    async assess() { return { irreversible: true, why: "fixture" }; },
    async perform(action) {
      entered.push(action.what);
      if (action.what === "pointer" && action.node) point = pointerFromNode(action.node, { nodes }, [0, 0, 90, 60]);
      if (outcome === "failure") throw new Error(detail);
      throw Object.assign(new Error(detail), { refusal: "person-present", partial: outcome === "partial" });
    },
    masked: () => false,
    async close() {},
  };
  const { adapter, host, queue, requests, register } = await policyRuntime(t, wire => {
    const last = JSON.stringify(wire.messages.at(-1));
    switch (turn++) {
      case 0: return cogniaScriptedResponse({ name: "surface-list", input: {} });
      case 1: {
        const target = /([A-Za-z0-9_-]+) — desktop/.exec(last)?.[1];
        assert.ok(target);
        return cogniaScriptedResponse({ name: "surface-observe", input: { target, kind: "accessibility-tree" } });
      }
      case 2: {
        if (cannotObserve) return cogniaModelResponse("I could not observe the desktop.");
        const observation = /observation ([A-Za-z0-9_-]+)/.exec(last)?.[1];
        assert.ok(observation);
        const node = /(\[\d+\]) AXMenuItem/.exec(last)?.[1];
        assert.ok(node && last.includes(name));
        return cogniaScriptedResponse({ name: "surface-act", input: { observation, do: "pointer", node } });
      }
      default: return cogniaModelResponse("I could not confirm the action.");
    }
  }, { driverFor: () => null, desktop: () => desktop, siteDecisions: () => [] });
  const owner = { project_id: "policy", plugin_id: ASSISTANT_PLUGIN_ID, install_id: "fixture", actor_id: "owner", role_id: ASSISTANT_ROLE_ID };
  const session = await adapter.createSession({ ...owner, title: "Desktop" });
  const pending = Promise.withResolvers<AgentReviewRequest>();
  t.after(queue.observe(review => pending.resolve(review)));
  const handle = await host.start("prologue", { ...owner, session, task: "Use the Save As menu item in this app." }, {
    sidePanel: () => true, manifest: ASSISTANT_AGENT, prompts: ASSISTANT_PROMPTS, authorizedDirectories: [], reply_language: replyLanguage("ja"),
  });
  const terminal = completed(adapter, handle.ref);
  const review = await Promise.race([pending.promise, terminal.then(() => null)]);
  assert.deepEqual(entered, []);
  if (cannotObserve) {
    assert.equal(review, null);
  } else {
    assert.ok(review);
    await queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: owner.actor_id });
  }
  const view = await terminal;
  assert.equal(view.phase, outcome === "partial" ? "reconcile-required" : "completed");
  assert.deepEqual(entered, cannotObserve ? [] : ["pointer"]);
  assert.deepEqual(point, cannotObserve ? undefined : { x: 65, y: 20 });
  assert.equal(requests.length, cannotObserve || outcome === "partial" ? 3 : 4);
  assert.ok(!JSON.stringify(requests).includes("PRIVATE_DRIVER_DETAIL"), "the raw driver explanation reached the model");
  const result = JSON.stringify(requests.at(-1)!.messages.at(-1));
  const failure = register.inForce("system:computer", "surface.failure");
  const denied = register.inForce("system:computer", "surface.denied");
  const unknown = outcome !== "refused" && outcome !== "partial" && outcome !== "denied";
  assert.equal(result.includes(failure.body), unknown);
  assert.equal(result.includes(denied.body), outcome === "denied");
  const usages = register.uses(failure.use.key);
  assert.equal(usages.length, unknown ? 1 : 0);
  const refusals = register.uses(denied.use.key);
  assert.equal(refusals.length, outcome === "denied" ? 1 : 0);
  if (outcome === "partial") {
    assert.equal(view.activity.at(-1)?.name, "surface-act");
    assert.equal(view.activity.filter(item => item.name === "surface-act").length, 1);
    assert.ok(!result.includes("action(s) performed"), "a partial action cannot silently resume the model");
  } else if (outcome === "refused") {
    assert.ok(result.includes("person-present"));
    assert.ok(!result.includes("reconcile-required"));
    assert.ok(result.includes("0 action(s) performed"));
  } else if (outcome === "denied") {
    assert.ok(result.includes("EFFECT_NOT_AUTHORIZED"));
    assert.equal(refusals[0]!.call_id, register.uses("system:computer/desktop")[0]!.call_id);
  } else {
    assert.equal(usages[0]!.call_id, register.uses("system:computer/desktop")[0]!.call_id);
    if (outcome === "failure") assert.ok(result.includes("failed") || result.includes("reconcile-required"));
  }
});
