// 115-2A step 2A-2 (decision 118): Coding's own rounds use the side panel's browser and the computer, while the person lets them: per plugin,
// by the two switches over every AI, and by taking the page over. The real Host, HTTP routes, permissions and SDK; the page and the model are scripted.
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { AGENT_SIDE_PANEL_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { AgentReviewRequest, AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { HostSurfaceAction, HostSurfaceDriver } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host";
import { registerBrowserSurfaces } from "../apps/local-host/dist/browser/browser-http.js";
import { finishSteps } from "./fixtures/board-report.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { codingProductHost, type CodingProviderRequest } from "./fixtures/coding-product-host.js";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { untilPasses } from "./fixtures/until-passes.js";

const CODING = builtinPluginUuid("coding"), base = `/api/plugins/${CODING}`;
const SURFACE = ["surface-list", "surface-observe", "surface-act"];

type Step = { name: string; input: unknown } | undefined;
type Respond = (request: CodingProviderRequest, turn: number) => Step | Promise<Step>;

const heard = (request: CodingProviderRequest) => JSON.stringify(request.messages);
const lastResult = (request: CodingProviderRequest) => JSON.stringify(request.messages.at(-1)?.content ?? "");
const panelTools = (request: CodingProviderRequest) => SURFACE.filter(name => request.tools?.some(tool => tool.name === name));
const list = { name: "surface-list", input: {} };
const look = (request: CodingProviderRequest) => ({ name: "surface-observe", input: { target: /([A-Za-z0-9_-]+) — browser/u.exec(heard(request))?.[1] ?? "", kind: "accessibility-tree" } });
/** Acts on the look whose answer this request brings: the runtime keeps no older one for the model. */
const act = (looked: CodingProviderRequest, input: object) => ({ name: "surface-act", input: { observation: /observation ([A-Za-z0-9_-]+)/u.exec(lastResult(looked))?.[1] ?? "", ...input } });

function page() {
  const done: HostSurfaceAction[] = []; let scope = "about:blank";
  const driver: HostSurfaceDriver = {
    kind: "browser", project_id: null, async identity() { return `${scope}#${done.length}`; }, async scope() { return scope; },
    async observe() { return new TextEncoder().encode(`Page at ${scope}`); },
    async perform(action) { done.push(action); if (action.what === "navigate") scope = new URL(action.url).origin; },
    async release() {}, async close() {}, masked: () => false,
  };
  return { driver, done };
}

async function codingWithPanel(t: TestContext, surface: HostSurfaceDriver | null = page().driver) {
  let respond: Respond = () => undefined, turn = 0;
  const f = await codingProductHost(t, async request => cogniaScriptedResponse(request.tools?.length ? await respond(request, turn++) : undefined, request.tools?.length ? "好的。" : "{}"), { memoryExtractAside: true });
  // Our page in place of a real Chrome; the person's own switch over the browser is tested below with the product's own wiring.
  if (surface) t.after(registerBrowserSurfaces(f.host, { driverFor: async () => surface, siteDecisions: () => [] }));
  const projectId = f.project.project_id;
  const open = async () => `${base}/sessions/${(await f.call<{ session: { session_id: string } }>(projectId, base + "/sessions", {})).body.session.session_id}`;
  const start = async (url: string, given: Respond, intent: string) => {
    respond = given; turn = 0;
    const from = f.requests.length;
    const started = await f.call<{ run: { ref: AgentRunRef } }>(projectId, url + "/runs", { task: "看看页面上的说明，再接着做", intent, workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model" });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    return { ref: started.body.run.ref, requests: () => f.requests.slice(from).filter(request => request.tools?.length) };
  };
  const run = async (given: Respond, url?: string, intent = "execute") => {
    const round = await start(url ?? await open(), given, intent), view = await f.ended(round.ref);
    assert.equal(view.phase, "completed", view.stop_reason);
    return { ...round, view };
  };
  /** The switch in Settings › Permissions. */
  const letCoding = async (enabled: boolean) => {
    const answer = await f.web.post<{ plugins: Array<{ plugin_uuid: string; side_panel?: boolean }> }>("/api/settings/plugin-context", { plugin_uuid: CODING, side_panel: true, enabled });
    assert.equal(answer.plugins.find(plugin => plugin.plugin_uuid === CODING)?.side_panel, enabled);
  };
  const review = async () => {
    for (const until = Date.now() + 60_000; Date.now() < until; await new Promise(resolve => setTimeout(resolve, 50))) {
      const [row] = (await f.call<{ reviews: Array<{ request: AgentReviewRequest }> }>(projectId, "/api/agent/reviews?status=pending")).body.reviews;
      if (row) return row.request;
    }
    return assert.fail("nobody was asked");
  };
  return { f, projectId, open, start, run, letCoding, review };
}

test("2A-2 Coding looks at the side panel's page by itself, and acts there only once the person approved that step", { timeout: 240_000 }, async t => {
  const shown = page(), h = await codingWithPanel(t, shown.driver);
  const running = h.run((request, turn) => [() => list, () => look(request), () => act(request, { do: "navigate", url: "https://example.com/" })][turn]?.());
  const review = await h.review();
  assert.equal(shown.done.length, 0, "nothing happened on the page while the person had not answered");
  assert.equal((await h.f.call(h.projectId, "/api/agent/reviews/decide", { review_id: review.review_id, version: review.reference.version, decision: "approve" })).status, 200);
  const { requests, view } = await running;
  assert.deepEqual(panelTools(requests()[0]!), SURFACE);
  assert.match(lastResult(requests()[2]!), /Page at about:blank/);
  assert.deepEqual(shown.done.map(action => action.what), ["navigate"]);
  assert.deepEqual(view.activity.filter(item => item.name.startsWith("surface-")).map(item => [item.name, item.state]),
    [["surface-list", "completed"], ["surface-observe", "completed"], ["surface-act", "completed"]]);
});

test("S-surface-round the person takes the side panel back from Coding while its round goes on", { timeout: 240_000 }, async t => {
  const shown = page(), h = await codingWithPanel(t, shown.driver);
  let looked: CodingProviderRequest | undefined;
  const { requests, view } = await h.run(async (request, turn) => {
    if (turn === 0) return list;
    if (turn === 1) return look(request);
    if (turn === 2) { looked = request; await h.letCoding(false); return look(request); }
    if (turn === 3) return act(looked!, { do: "key", keys: ["Enter"] });
    return undefined;
  });
  assert.match(lastResult(requests()[2]!), /Page at about:blank/);
  for (const refused of [3, 4]) assert.match(lastResult(requests()[refused]!), /EFFECT_NOT_AUTHORIZED/);
  assert.deepEqual(shown.done, []);
  assert.deepEqual(view.activity.filter(item => item.name.startsWith("surface-")).map(item => item.state), ["completed", "completed", "failed", "failed"], "and the round went on to its end");
  assert.deepEqual(panelTools((await h.run(() => undefined)).requests()[0]!), [], "its next round is not offered it");
  await h.letCoding(true);
  assert.deepEqual(panelTools((await h.run(() => undefined)).requests()[0]!), SURFACE);
  assert.ok(!(await h.f.host.permissions!.service.listGrants({ principal: { kind: "human", entry: "workbench" }, actor_id: "web-user", audience: "user", permissions: [], project_id: null }, { scopeKey: "home", capabilityPrefix: `service:${AGENT_SIDE_PANEL_PERMISSION}` }, { page_size: 10 })).items.length,
    "turned on again leaves nothing behind");
});

test("S-surface-round a sub-task of a Coding round is never offered the side panel", { timeout: 240_000 }, async t => {
  const h = await codingWithPanel(t);
  const child: CodingProviderRequest[] = [];
  const out = ["step", "reviewer", "helper"];
  const { requests } = await h.run(request => {
    if (!request.tools!.some(tool => tool.name === "delegate-work")) { child.push(request); return undefined; }
    const to = out.shift();
    if (!to) return finishSteps(request.messages) as { name: string; input: Record<string, unknown> } | undefined;
    // What waits for them is the step they are sent from.
    if (to === "step") return { name: "board-open", input: { id: "page", title: "Say what the page shows", onFailure: "block-for-human" } };
    const character = to === "helper" ? undefined : /molis-child-[0-9a-f-]{36}/u.exec(JSON.stringify(request.system))?.[0];
    return { name: "delegate-work", input: { subagent: { instruction: "Say what the page shows", tools: ["read", ...SURFACE], ...(character ? { character } : {}), background: true, idempotencyKey: to } } };
  });
  assert.deepEqual(panelTools(requests()[0]!), SURFACE, "the round that hands work out has it");
  await untilPasses(() => assert.ok(child.length >= 2, "both sub-tasks ran"), { timeout: 20_000 });
  for (const request of child) assert.deepEqual(panelTools(request), [], "asked for by name, it is still not given");
});

test("S-16 S-25 the person's own switches cover a plugin's AI", { timeout: 240_000 }, async t => {
  // The product's own wiring: a browser is installed, and none is started, since nothing here looks at a page while it may.
  const before = process.env.MOLIS_WORK_BROWSER_PATH; process.env.MOLIS_WORK_BROWSER_PATH = process.execPath;
  t.after(() => { if (before === undefined) delete process.env.MOLIS_WORK_BROWSER_PATH; else process.env.MOLIS_WORK_BROWSER_PATH = before; });
  const h = await codingWithPanel(t, null), url = await h.open();
  const offered = (request: CodingProviderRequest) => [...lastResult(request).matchAll(/— (browser|desktop)/gu)].map(match => match[1]);
  const first = await h.run(async (request, turn) => {
    if (turn === 0) return list;
    if (turn === 1) { await h.f.web.post("/api/browser/ai", { enabled: false }); return look(request); }
    return undefined;
  }, url);
  assert.deepEqual(offered(first.requests()[1]!), ["browser"], "the browser is on and the computer off until the person says otherwise");
  assert.match(lastResult(first.requests()[2]!), /EFFECT_NOT_AUTHORIZED/, "turned off, a round under way is refused its next look");
  await h.f.web.post("/api/computer/settings", { enabled: true });
  const second = await h.run((_request, turn) => turn === 0 ? list : undefined, url);
  assert.deepEqual(offered(second.requests()[1]!), ["desktop"]);
});

test("2A-2 the page handed back: a Coding round under way is told to look again, and nothing starts after one that ended", { timeout: 240_000 }, async t => {
  const h = await codingWithPanel(t), agents = ensureSystemAgentService(h.f.host, h.f.home), url = await h.open();
  const { session_id: session } = (await h.run(() => undefined, url)).ref;
  const told = /handed the side-panel browser back to you/;
  const { requests, view } = await h.run(async (request, turn) => {
    if (turn === 1) await agents.browserHandedBack(session);
    return turn === 0 ? list : turn === 1 ? look(request) : undefined;
  }, url);
  assert.doesNotMatch(heard(requests()[1]!), told);
  assert.match(heard(requests()[2]!), told);
  assert.deepEqual(view.turns.filter(turn => turn.notice === "browser-returned").map(turn => turn.text), [""], "the conversation says so in the reader's own language");
  const sent = h.f.requests.length;
  await agents.browserHandedBack(session);
  const { runs } = (await h.f.call<{ runs: unknown[] }>(h.projectId, url)).body;
  assert.deepEqual([h.f.requests.length, runs.length], [sent, 2]);
});
