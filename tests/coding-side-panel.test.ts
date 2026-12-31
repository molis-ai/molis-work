// 115-2A step 2A-2 (decision 118): Coding's own rounds use the side panel's browser and the computer, while the person lets them: per plugin,
// by the two switches over every AI, and by taking the page over. The real Host, HTTP routes, permissions and SDK; the page and the model are scripted.
import assert from "node:assert/strict";
import test from "node:test";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { AGENT_SIDE_PANEL_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin";
import { finishSteps } from "./fixtures/board-report.js";
import type { CodingProviderRequest } from "./fixtures/coding-product-host.js";
import { act, CODING, codingWithPanel, lastResult, list, look, page, panelTools, SURFACE } from "./fixtures/coding-side-panel.js";
import { untilPasses } from "./fixtures/until-passes.js";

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

test("S-surface-round Coding turned off in the project while its round waits for the page ends that round, and nothing is looked at", { timeout: 240_000 }, async t => {
  const side = page(); let waits = false, looks = 0;
  const h = await codingWithPanel(t, { ...side.driver, waitsFor: () => { waits = true; return "person"; }, async observe(...given) { looks++; return side.driver.observe(...given); } });
  const { ref } = await h.start(await h.open(), (request, turn) => turn === 0 ? list : turn === 1 ? look(request) : undefined, "execute");
  await untilPasses(() => assert.ok(waits, "it waits"), { timeout: 20_000 });
  const { projects } = await h.f.web.get<{ projects: Array<{ project_id: string; revision: string }> }>("/api/settings/project-plugins");
  await h.f.web.delete(`/api/settings/projects/${encodeURIComponent(h.projectId)}/plugins`, { plugin_id: CODING, expected_revision: projects.find(one => one.project_id === h.projectId)!.revision });
  const adapter = ensureSystemAgentService(h.f.host, h.f.home).agentHost.adapter("prologue");
  await untilPasses(async () => assert.ok(["stopped", "cancelled", "failed"].includes((await adapter.read(ref)).phase), "it is over"), { timeout: 20_000 });
  assert.equal(looks, 0);
});

test("S-surface-round a sub-task of a Coding round is never offered the side panel", { timeout: 240_000 }, async t => {
  const h = await codingWithPanel(t);
  const child: CodingProviderRequest[] = [];
  const out = ["step", "one", "other"];
  const { requests } = await h.run(request => {
    if (!request.tools!.some(tool => tool.name === "delegate-work")) { child.push(request); return undefined; }
    const to = out.shift();
    if (!to) return finishSteps(request.messages) as { name: string; input: Record<string, unknown> } | undefined;
    // What waits for them is the step they are sent from.
    if (to === "step") return { name: "board-open", input: { id: "page", title: "Say what the page shows", onFailure: "block-for-human" } };
    return { name: "delegate-work", input: { subagent: { instruction: "Say what the page shows", tools: ["read", ...SURFACE], background: true, idempotencyKey: to } } };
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

