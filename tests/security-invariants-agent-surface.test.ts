// The platform's card about the page or the computer of a round (115-4): what a round went without is on its record, and only the person gives back what they
// took, for the round that waits for it, from the workbench. The real Host, HTTP routes, permissions and SDK; the page and the model are scripted.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ProjectPluginInstalledView } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import type { AgentSurfaceNeed } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantSendResult, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { agentSurfaceActions, ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { registerBrowserSurfaces } from "../apps/local-host/dist/browser/browser-http.js";
import { CODING, codingWithPanel, list, look, page } from "./fixtures/coding-side-panel.js";
import { simulatedPrincipal } from "./fixtures/principals.js";
import { untilPasses } from "./fixtures/until-passes.js";

type Panel = Awaited<ReturnType<typeof codingWithPanel>>;
const path = (ref: AgentRunRef) => `/api/agent/surface?session=${ref.session_id}&run=${ref.run_id}`;
const need = async (h: Panel, ref: AgentRunRef) => (await h.f.call<AgentSurfaceNeed>(h.projectId, path(ref))).body;

test("a round that began without the browser for a switch of the person's says which, also after a restart, and the card names what is still off", { timeout: 240_000 }, async t => {
  const h = await codingWithPanel(t, null), off = { ai: false }, network = (body: object, query = "") => h.f.call(h.projectId, "/api/agent/network" + query, body);
  const serve = () => registerBrowserSurfaces(h.f.host, { driverFor: async () => off.ai ? null : page().driver, off: () => off.ai });
  serve();
  const went = async () => { const { ref, view } = await h.run(() => undefined); return { ref, without: view.no_browser, still: (await need(h, ref)).blocked }; };
  assert.deepEqual(await went().then(({ without, still }) => [without, still]), [undefined, undefined], "a round that had it has nothing to say");
  await h.letCoding(false);
  const plugin = await went();
  // The card names the plugin, says that this holds for every project, and its press lifts the very refusal it showed.
  const list = await h.f.call<{ plugins: ProjectPluginInstalledView[] }>(h.projectId, "/api/plugin-trust/overview"), row = list.body.plugins.find(one => one.plugin_id === CODING)!, item = row.closed_permissions?.find(one => one.permission === "agent:side-panel");
  assert.deepEqual([row.name.length > 0, item?.scopes], [true, ["home"]]);
  const pressed = await h.f.call<{ permissions: unknown[] }>(h.projectId, "/api/plugin-trust/installed/permissions", { plugin_id: CODING, target: row.uninstall_target, open: [{ permission: item!.permission, expected: item!.expected }] });
  assert.deepEqual([pressed.status, pressed.body.permissions.length], [200, 1]);
  assert.deepEqual([plugin.without, plugin.still, (await need(h, plugin.ref)).blocked], ["plugin", ["plugin"], []], "turned on since, nothing is off any more");
  off.ai = true;
  const ai = await went(); off.ai = false;
  assert.deepEqual([ai.without, ai.still], ["ai", ["ai"]]);
  await network({ project_open: false });
  const offline = await went();
  await network({ conversation_open: false }, `?session=${offline.ref.session_id}`);
  assert.deepEqual([offline.without, offline.still, (await need(h, offline.ref)).blocked], ["network", ["project-network"], ["project-network", "conversation-network"]]);
  await h.f.restart(); serve();
  assert.deepEqual((await need(h, offline.ref)).blocked, ["project-network", "conversation-network"], "kept with the round");
});

test("only the person, at the workbench, gives back the page a round waits for; a page's card reaches only its own plugin's conversations", { timeout: 240_000 }, async t => {
  const shown = page(), h = await codingWithPanel(t, null), given: string[][] = []; let taken = true, hear = () => {};
  registerBrowserSurfaces(h.f.host, { driverFor: async () => ({ ...shown.driver, waitsFor: () => taken ? "person" : null, onWaitChanged: listener => { hear = listener; return () => {}; } }),
    handBack: (...of) => { given.push(of); taken = false; hear(); } });
  const url = await h.open(), { ref } = await h.start(url, (request, turn) => turn === 0 ? list : turn === 1 ? look(request) : undefined, "execute");
  await untilPasses(async () => assert.deepEqual(await need(h, ref), { hand_back: "browser" }), { timeout: 30_000 });

  const agents = ensureSystemAgentService(h.f.host, h.f.home), adapter = agents.agentHost.adapter("prologue");
  const { page_id } = await h.f.web.post<{ page_id: string }>(`/projects/${h.projectId}/api/host/plugin-pages`, { plugin_id: CODING });
  const post = (at: string, header?: string, body: object = { hand_back: "browser" }) => fetch(h.f.origin + at, { method: "POST", body: JSON.stringify(body), headers: { origin: h.f.origin, "content-type": "application/json",
    ...(header ? { [header]: page_id } : {}), "x-molis-work-control-token": h.f.controlToken, "x-molis-work-idempotency-key": randomUUID() } });
  const foreign = await adapter.createSession({ project_id: h.projectId, plugin_id: randomUUID(), install_id: "install", actor_id: LOCAL_PERSON_ACTOR_ID, title: "Talk" });
  assert.equal((await post(`/projects/${h.projectId}${path(ref)}`, "x-molis-plugin-page")).status, 403, "the framed page's own request");
  assert.equal((await post(`/projects/${h.projectId}${path({ ...ref, session_id: foreign.session_id })}`, "x-molis-context-page")).status, 404, "another plugin's conversation");
  assert.equal((await post(`/projects/${h.f.other.project_id}${path(ref)}`)).status, 404, "another project");
  for (const audience of ["user", "agent", "mcp", "plugin"] as const) for (const { definition } of Object.values(agentSurfaceActions))
    await assert.rejects(h.f.host.homeActionClient().invoke({ actor_id: LOCAL_PERSON_ACTOR_ID, audience, principal: simulatedPrincipal(audience, "runtime:test"), project_id: null, permissions: [] }, definition as never, { ...ref, surface: "browser" } as never),
      { code: audience === "plugin" ? "host.plugin_caller_invalid" : "actions.forbidden" }, `${audience} ${definition.capability_id}`);
  assert.equal((await post(`/projects/${h.projectId}${path(ref)}`, "x-molis-context-page", { hand_back: "desktop" })).status, 200);
  assert.deepEqual(given, [], "the round waits for its page, not for the computer");

  assert.equal((await post(`/projects/${h.projectId}${path(ref)}`, "x-molis-context-page")).status, 200);
  assert.deepEqual(given, [[h.projectId, ref.session_id]]);
  assert.equal((await h.f.ended(ref)).phase, "completed", "it goes on by itself");
  assert.equal((await post(`/projects/${h.projectId}${path(ref)}`, "x-molis-context-page")).status, 200);
  assert.equal(given.length, 1, "nothing waits any more, and nothing is given back");
});

test("the Assistant's conversation in the personal space gives the page back where that conversation is", { timeout: 240_000 }, async t => {
  const shown = page(), h = await codingWithPanel(t, null), given: string[] = []; let taken = true, hear = () => {};
  registerBrowserSurfaces(h.f.host, { driverFor: async () => ({ ...shown.driver, waitsFor: () => taken ? "person" : null, onWaitChanged: listener => { hear = listener; return () => {}; } }),
    handBack: project => { given.push(project); taken = false; hear(); } });
  await h.answerWith((request, turn) => turn === 0 ? list : turn === 1 ? look(request) : undefined, async () => {
    const { work: { work_id } } = await h.f.web.post<AssistantSendResult>("/api/assistant/send", { text: "看看这个页面", request_id: randomUUID(), scope: PERSONAL_SPACE_PROJECT_ID });
    const read = () => h.f.web.get<AssistantWorkView>(`/api/assistant/works/${work_id}`), waits = async () => (await read()).rounds.at(-1)?.surface_wait?.for;
    await untilPasses(async () => assert.equal(await waits(), "person"), { timeout: 30_000 });
    const { work, rounds } = await read(), at = path({ runtime_id: "prologue", session_id: work.session_id!, run_id: rounds.at(-1)!.run_id });
    assert.deepEqual((await h.f.call(PERSONAL_SPACE_PROJECT_ID, at)).body, { hand_back: "browser" });
    assert.equal((await h.f.call(PERSONAL_SPACE_PROJECT_ID, at, { hand_back: "browser" })).status, 200);
    await untilPasses(async () => assert.equal((await read()).work.state, "completed"), { timeout: 30_000 });
    assert.deepEqual(given, [PERSONAL_SPACE_PROJECT_ID]);
  });
});
