// A real Host, its HTTP routes, permissions and the SDK, with Coding given a side panel whose page is ours; the model is scripted.
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import type { AgentReviewRequest, AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { HostSurfaceAction, HostSurfaceDriver } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import { registerBrowserSurfaces } from "../../apps/local-host/dist/browser/browser-http.js";
import { builtinPluginUuid } from "./builtin-plugin-uuids.js";
import { codingProductHost, type CodingProviderRequest } from "./coding-product-host.js";
import { cogniaScriptedResponse } from "./cognia-model-response.js";

export const CODING = builtinPluginUuid("coding"), base = `/api/plugins/${CODING}`;
export const SURFACE = ["surface-list", "surface-observe", "surface-act"];

type Step = { name: string; input: unknown } | undefined;
export type Respond = (request: CodingProviderRequest, turn: number) => Step | Promise<Step>;

export const heard = (request: CodingProviderRequest) => JSON.stringify(request.messages);
export const lastResult = (request: CodingProviderRequest) => JSON.stringify(request.messages.at(-1)?.content ?? "");
export const panelTools = (request: CodingProviderRequest) => SURFACE.filter(name => request.tools?.some(tool => tool.name === name));
export const list = { name: "surface-list", input: {} };
export const look = (request: CodingProviderRequest) => ({ name: "surface-observe", input: { target: /([A-Za-z0-9_-]+) — browser/u.exec(heard(request))?.[1] ?? "", kind: "accessibility-tree" } });
/** Acts on the look whose answer this request brings: the runtime keeps no older one for the model. */
export const act = (looked: CodingProviderRequest, input: object) => ({ name: "surface-act", input: { observation: /observation ([A-Za-z0-9_-]+)/u.exec(lastResult(looked))?.[1] ?? "", ...input } });

export function page() {
  const done: HostSurfaceAction[] = []; let scope = "about:blank";
  const driver: HostSurfaceDriver = {
    kind: "browser", project_id: null, async identity() { return `${scope}#${done.length}`; }, async scope() { return scope; },
    async observe() { return new TextEncoder().encode(`Page at ${scope}`); },
    async perform(action) { done.push(action); if (action.what === "navigate") scope = new URL(action.url).origin; },
    async release() {}, async close() {}, masked: () => false,
  };
  return { driver, done };
}

export async function codingWithPanel(t: TestContext, surface: HostSurfaceDriver | null = page().driver) {
  let respond: Respond = () => undefined, turn = 0;
  const f = await codingProductHost(t, async request => cogniaScriptedResponse(request.tools?.length ? await respond(request, turn++) : undefined, request.tools?.length ? "好的。" : "{}"), { memoryExtractAside: true });
  // Our page in place of a real Chrome; the person's own switch over the browser is tested below with the product's own wiring.
  if (surface) t.after(registerBrowserSurfaces(f.host, { driverFor: async () => surface }));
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
  /** The model answers so while `during` goes on, whoever's round it is. */
  const answerWith = async (given: Respond, during: () => Promise<void>) => { respond = given; turn = 0; await during(); respond = () => undefined; };
  return { f, projectId, open, start, run, letCoding, review, answerWith };
}
