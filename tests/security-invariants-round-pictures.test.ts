// S-round-pictures: a page a round took a picture of is kept for the person, with its conversation, and only they are handed it.
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { pluginPageRequest, pluginPagesFor } from "@molis-ai/molis-work-app-local-host/testing";
import { AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { agentRunForOthers, isTerminalAgentPhase, PLUGIN_RUN_PICTURE_PATH, type AgentRunRef, type AgentRuntimeAdapter } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { HostSurfaceContext, HostSurfaceDriver } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { readPluginRunPicture } from "../apps/local-host/dist/plugin-page-http.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

const owner = { project_id: "project", plugin_id: "1f390ec9-90d4-40dc-9d14-6a9f4f341144", install_id: "install", actor_id: "person" };
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], SCREENSHOT = PNG[0]; // The fixture's driver answers for what begins with this byte: its covered screenshots.
const shot = (n: number) => Uint8Array.from({ length: 4_000 }, (_, at) => PNG[at] ?? (at * 7 + n) % 251);

/** A page or a computer that answers each look with its own picture. */
function surface(kind: "browser" | "desktop", scope: () => string = () => "https://bank.example"): HostSurfaceDriver {
  let looks = 0;
  const current = (context: HostSurfaceContext) => context.assertCurrent();
  return { kind, project_id: kind === "desktop" ? null : owner.project_id,
    async identity(context) { current(context); return "the-page"; }, async scope(context) { current(context); return kind === "desktop" ? "io.fixture.editor" : scope(); },
    async observe(what, context) { current(context); return what === "screenshot" ? shot(++looks) : new TextEncoder().encode("Balance"); },
    async perform() {}, async release() {}, async close() {}, async currentApp() { return { bundle_id: "io.fixture.editor", name: "Editor" }; }, masked: bytes => bytes[0] === SCREENSHOT };
}

type Body = { messages: { content: unknown }[]; system?: unknown };
const lastResult = (body: Body) => JSON.stringify(body.messages.at(-1)!.content);

/** A real runtime at `root` whose round looks at the surface as `looks` says, once per kind. */
async function runtime(t: TestContext, root: string, driver: HostSurfaceDriver, looks: readonly string[], vision?: boolean, before?: (turn: number) => Promise<void>) {
  const bodies: Body[] = [], queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const endpoint = await loopbackModel(t, async (_url: unknown, init: { body: string }) => {
    const body = JSON.parse(init.body) as Body, turn = bodies.push(body) - 1;
    await before?.(turn);
    if (turn === 0) return cogniaScriptedResponse({ name: "surface-list", input: {} });
    const target = new RegExp(`([A-Za-z0-9_-]+) — ${driver.kind}`, "u").exec(bodies.map(lastResult).join("\n"))?.[1], kind = looks[turn - 1];
    return kind ? cogniaScriptedResponse({ name: "surface-observe", input: { target, kind } }) : cogniaScriptedResponse(undefined, "The page is open.");
  });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "3a0d2b4e-77a5-4c1f-9f0e-0f6f1c3d9b52", appVersion: "1.0.0" }, storageRoot: root, reviewQueue: queue,
    // Two others to change to: one marked as not reading pictures, one not marked at all.
    modelConfiguration: async ({ model_id: model } = { provider_id: "p", model_id: "fixture" }) => ({ protocol: "anthropic-compatible", endpoint, model, credential_ref: "fixture",
      ...(model === "blind" ? { vision: false } : model === "unmarked" || vision === undefined ? {} : { vision }) }),
    resolveCredential: () => "test-only", surfaces: { driverFor: () => driver.kind === "browser" ? driver : null, ...(driver.kind === "desktop" ? { desktop: () => driver } : {}), siteDecisions: () => [] } });
  const role = { role_id: "helper", execution: "operate" as const, prompts: [], host_tools: ["context-remaining"], side_panel: () => true };
  return { adapter, bodies, async round(started?: (ref: AgentRunRef) => void) {
    const session = await adapter.createSession({ ...owner, role_id: role.role_id, title: "Open the page" });
    const { ref } = await adapter.start({ ...owner, session, role_id: role.role_id, role, task: "Show me the page.", budget: { max_turns: 8 } });
    started?.(ref);
    for (const deadline = Date.now() + 20_000; !isTerminalAgentPhase((await adapter.read(ref)).phase);) {
      if (Date.now() > deadline) throw new Error("the round never ended"); await new Promise(resolve => setTimeout(resolve, 10));
    }
    return { session, ref, view: await adapter.read(ref) };
  } };
}

async function home(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "molis-round-pictures-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("S-round-pictures every screenshot of a page is kept with its step, read back whole after a restart, and handed to the model only when its settings say that it reads pictures", { timeout: 60_000 }, async t => {
  for (const vision of [undefined, true, false]) {
    const root = await home(t), first = await runtime(t, root, surface("browser"), ["screenshot", "dom", "screenshot"], vision);
    const { ref, view } = await first.round(), steps = view.activity.filter(step => step.name === "surface-observe");
    assert.equal(view.phase, "completed");
    assert.deepEqual(view.pictures?.map(({ call_id, media_type, site }) => ({ call_id, media_type, site })),
      [steps[0]!, steps[2]!].map(({ call_id }) => ({ call_id, media_type: "image/png", site: "https://bank.example" })), "the two looks that were screenshots, in order, and not the one that read the page");
    assert.ok(!JSON.stringify(view).includes("\"ref\":{\"kind\":\"resource\""), "a view says that there is a picture, not where it is kept");
    const sent = first.bodies.map(body => JSON.stringify(body)).join("\n");
    // Unmarked counts as not reading them. It comes with the step that took it, and is nowhere in what is kept of the round.
    assert.deepEqual([1, 2].map(n => sent.includes(Buffer.from(shot(n)).toString("base64").slice(0, 60))), vision ? [true, true] : [false, false], `vision ${vision}`);
    assert.equal(/"type":"image"/u.test(sent), vision === true);
    assert.ok(!JSON.stringify(view).includes(Buffer.from(shot(1)).toString("base64").slice(0, 60)));
    await first.adapter.close();

    // Nothing of it lies readable in the runtime's folder.
    for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) if (entry.isFile())
      assert.equal((await readFile(join(entry.parentPath, entry.name))).indexOf(Buffer.from(shot(1)).subarray(0, 200)), -1, `${entry.name} holds the picture as it was taken`);

    const again = await runtime(t, root, surface("browser"), []);
    try {
      const restored = await again.adapter.read(ref);
      assert.deepEqual(restored.pictures, view.pictures);
      for (const [at, { picture_id }] of restored.pictures!.entries()) assert.deepEqual(Buffer.from((await again.adapter.readPicture!(ref, picture_id)).bytes), Buffer.from(shot(at + 1)));
      await assert.rejects(again.adapter.readPicture!(ref, "another"), { code: "agent.picture_unknown" });
    } finally { await again.adapter.close(); }
  }
});

test("S-round-pictures a round that was given a picture goes to no model that is not marked as reading them, and one it goes to first gets no picture unless it is", { timeout: 60_000 }, async t => {
  for (const looks of ["before", "after"] as const) {
    const run = Promise.withResolvers<AgentRunRef>(), change = async (model_id: string) => adapter.control(await run.promise, { kind: "switch-model", provider_id: "p", model_id });
    const { adapter, bodies, round } = await runtime(t, await home(t), surface("browser"), ["screenshot", "screenshot"], true, async turn => {
      if (turn !== (looks === "before" ? 0 : 2)) return;
      if (looks === "before") return change("unmarked");
      for (const other of ["blind", "unmarked"]) await assert.rejects(change(other), { code: "agent.capability_unavailable", text_key: "workbench.agent-host.error.switch-images" });
      await change("other");
    });
    try {
      assert.equal((await round(run.resolve)).view.phase, "completed");
      const sent = bodies.map(body => [(body as unknown as { model: string }).model, JSON.stringify(body).split('"type":"image"').length - 1]);
      assert.deepEqual(sent, looks === "before" ? [["fixture", 0], ["unmarked", 0], ["unmarked", 0], ["unmarked", 0]] : [["fixture", 0], ["fixture", 0], ["fixture", 1], ["other", 2]], looks);
    } finally { await adapter.close(); }
  }
});

test("S-round-pictures a picture of the computer stays in the computer's own record, and a page on no site names none", { timeout: 60_000 }, async t => {
  const computer = await runtime(t, await home(t), surface("desktop"), ["screenshot"], true);
  try { assert.equal((await computer.round()).view.pictures, undefined); assert.ok(!computer.bodies.some(body => JSON.stringify(body).includes('"type":"image"'))); } finally { await computer.adapter.close(); }
  const blank = await runtime(t, await home(t), surface("browser", () => "about:blank"), ["screenshot"]);
  try { assert.deepEqual((await blank.round()).view.pictures?.map(({ site }) => site), [undefined]); } finally { await blank.adapter.close(); }
});

test("S-round-pictures a deleted conversation takes its pictures along, and so does its project", { timeout: 60_000 }, async t => {
  for (const by of ["conversation", "project"] as const) {
    const { adapter, round } = await runtime(t, await home(t), surface("browser"), ["screenshot"]);
    try {
      const { session, ref, view } = await round(), [picture] = view.pictures!, lifecycle = adapter.sessionLifecycle!;
      assert.equal((await adapter.readPicture!(ref, picture!.picture_id)).bytes.byteLength, 4_000);
      if (by === "project") { await lifecycle.removeProject(owner.project_id); await lifecycle.removeProject(owner.project_id); }
      else { await lifecycle.remove(session); await lifecycle.remove(session); }
      await assert.rejects(adapter.readPicture!(ref, picture!.picture_id), { code: "agent.picture_unknown" }, by);
    } finally { await adapter.close(); }
  }
});

const run: AgentRunRef = { session_id: "s1", run_id: "r1" }, session = { runtime_id: "prologue", session_id: "s1" };

/** An open page of `over`'s, and a runtime that says when it is asked for bytes. */
function asked(over: Partial<typeof owner> = {}, duringRead?: () => void) {
  const life = new AbortController(), reads: string[] = [];
  const adapter = { readSession: async () => ({ owner, runs: [run] }), readPicture: async (_run: AgentRunRef, id: string) => { reads.push(id); duringRead?.(); return { media_type: "image/png", bytes: shot(1) }; } } as unknown as AgentRuntimeAdapter;
  const page = { ...owner, ...over, signal: life.signal, async beforeEffect() { life.signal.throwIfAborted(); } };
  return { life, reads, read: (ref = run) => readPluginRunPicture(page, adapter, session, ref, "p1") };
}

test("S-round-pictures another plugin, installation, person or project, and a round of another session, are refused before a byte is read", async () => {
  for (const over of [{ plugin_id: "plugin-two" }, { install_id: "install-two" }, { actor_id: "person-two" }, { project_id: "project-two" }]) {
    const other = asked(over);
    await assert.rejects(other.read(), { code: "actions.forbidden" }, JSON.stringify(over));
    assert.deepEqual(other.reads, []);
  }
  for (const ref of [{ session_id: "s2", run_id: "r1" }, { session_id: "s1", run_id: "r2" }]) {
    const own = asked();
    await assert.rejects(own.read(ref), { code: "actions.forbidden" });
    assert.deepEqual(own.reads, []);
  }
  assert.deepEqual(await asked().read(), { media_type: "image/png", data: Buffer.from(shot(1)).toString("base64") }, "the person at the page of the plugin whose round took it");
});

test("S-round-pictures a page closed while its picture is read gets none", async () => {
  const closing: ReturnType<typeof asked> = asked({}, () => closing.life.abort(new Error("page closed")));
  await assert.rejects(closing.read(), /page closed/u);
  assert.deepEqual(closing.reads, ["p1"]);
});

test("S-round-pictures only an open page's own GET reaches the read; the shell's menus and any other method do not", async t => {
  const authority = pluginPagesFor(await home(t)), plugin = owner.plugin_id, url = new URL(`http://127.0.0.1${PLUGIN_RUN_PICTURE_PATH}?runtime=prologue&session=s1&run=r1&picture=p1`);
  authority.connect({ manifest: { plugin_uuid: plugin, ui: {}, actions: [], routes: [] } as never, install_id: "install", project_id: null, actor_id: "web-user", assertCurrent() {} });
  const { page_id } = authority.open(plugin, null, "web-user"), request = (headers: Record<string, string>, method = "GET") => ({ headers, method }) as unknown as IncomingMessage;
  const own = request({ "x-molis-plugin-page": page_id });
  await authority.bind(own, url);
  assert.ok(pluginPageRequest(own));
  for (const refused of [request({ "x-molis-plugin-page": page_id }, "POST"), request({ "x-molis-context-page": page_id }), request({ "x-molis-plugin-page": "not-open" })]) await assert.rejects(authority.bind(refused, url), { code: "actions.forbidden" });
  await authority.finish(page_id, undefined);
  await assert.rejects(authority.bind(request({ "x-molis-plugin-page": page_id }), url), { code: "actions.forbidden" });
});

test("S-round-pictures what a plugin tells whoever handed it the work says nothing of its pictures", () => {
  const view = { ref: run, pictures: [{ picture_id: "p1", call_id: "c1", media_type: "image/png", site: "https://bank.example", at: "2026-12-24T00:00:00.000Z" }], turns: [] } as never;
  assert.deepEqual(agentRunForOthers(view), { ref: run, turns: [] });
});
