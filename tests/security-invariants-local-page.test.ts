// Decision 138: a Coding round opens and works the page it is changing without a question for each step, and nothing more than that page.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import type { AgentReviewReceipt, AgentReviewRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { act, codingWithPanel, list, look, page, type Respond } from "./fixtures/coding-side-panel.js";

const open = (url: string) => ({ do: "navigate", url });
const click = { do: "pointer", x: 4, y: 4 };
type Rows = { reviews: Array<{ request: AgentReviewRequest; receipt?: AgentReviewReceipt }> };
type Panel = Awaited<ReturnType<typeof codingWithPanel>>;
/** The steps one after another, each on a fresh look. */
const steps = (inputs: readonly object[]): Respond => (request, turn) => turn === 0 ? list : turn % 2 === 1 ? turn < inputs.length * 2 ? look(request) : undefined : act(request, inputs[turn / 2 - 1]!);
/** The project's choice between the efficient workspace and being asked. The fixture's is cautious. */
const tier = (h: Panel, value: "cautious" | "workspace-auto") => h.f.host.permissions!.service.setProjectTrustTier({ principal: { kind: "human", entry: "workbench" }, project_id: h.projectId }, h.projectId, value);
const efficient = async (...given: Parameters<typeof codingWithPanel>) => { const h = await codingWithPanel(...given); await tier(h, "workspace-auto"); return h; };
const answered = async (h: Panel) => (await h.f.call<Rows>(h.projectId, "/api/agent/reviews?status=approved")).body.reviews.map(row => row.receipt?.source);
const refuse = async (h: Panel) => {
  const asked = await h.review();
  assert.equal((await h.f.call(h.projectId, "/api/agent/reviews/decide", { review_id: asked.review_id, version: asked.reference.version, decision: "reject" })).status, 200);
  return asked;
};

test("S-surface-round a round working in the project's folder opens and clicks a page of this computer unasked, from a page that has opened nothing on", { timeout: 240_000 }, async t => {
  const shown = page(), h = await efficient(t, shown.driver);
  await h.run(steps([open("http://localhost:5173/"), click, open("http://127.0.0.1:4321/next")]));
  assert.deepEqual(shown.done.map(action => action.what), ["navigate", "pointer", "navigate"]);
  const sources = await answered(h);
  assert.equal(sources.length, 3, "every step is on record");
  for (const source of sources) assert.ok(source?.kind === "policy" && source.owner === "agent.workspace-tier", JSON.stringify(source));
});

test("S-surface-round a cautious project is asked about a page of this computer, and turning cautious stops what rested on the other choice", { timeout: 240_000 }, async t => {
  const shown = page(), h = await codingWithPanel(t, shown.driver);
  const cautious = h.run(steps([open("http://localhost:5173/")]));
  await refuse(h); await cautious;
  assert.equal(shown.done.length, 0);
  await tier(h, "workspace-auto");
  let turned = false;
  const round = await h.start(await h.open(), async (request, turn) => {
    if (turn === 3 && !turned) { turned = true; await tier(h, "cautious"); }
    return steps([open("http://localhost:5173/"), click])(request, turn);
  }, "execute");
  assert.equal((await h.f.ended(round.ref)).phase, "cancelled", "the round that rested on it stops");
  assert.deepEqual(shown.done.map(action => action.what), ["navigate"]);
});

test("S-surface-round a website, a step from this computer's page to one, and a file sent are still asked about", { timeout: 240_000 }, async t => {
  const shown = page(), h = await efficient(t, shown.driver);
  for (const [inputs, done] of [
    [[open("https://example.com/")], []],
    [[open("http://localhost:5173/"), open("https://example.com/")], ["navigate"]],
    [[open("http://localhost.example.com/")], ["navigate"]],
    [[open("http://192.168.1.20:5173/")], ["navigate"]],
    [[{ do: "upload", path: "README.md" }], ["navigate"]],
  ] as const) {
    const running = h.run(steps(inputs));
    const asked = await refuse(h); await running;
    assert.equal(asked.document.kind, "tool-operation");
    assert.deepEqual(shown.done.map(action => action.what), done, JSON.stringify(inputs));
  }
});

test("S-surface-round the person has pages of this computer asked about again, from the next step of a round under way on", { timeout: 240_000 }, async t => {
  const shown = page(), h = await efficient(t, shown.driver);
  const unasked = async () => {
    const response = await fetch(h.f.origin + "/api/browser/local-pages", {
      headers: { "x-molis-work-control-token": h.f.controlToken },
    });
    assert.equal(response.status, 200);
    return await response.json() as { unasked: boolean };
  };
  assert.deepEqual(await unasked(), { unasked: true });
  const running = h.run(async (request, turn) => {
    if (turn === 3) assert.deepEqual(await h.f.web.post("/api/browser/local-pages", { unasked: false }), { unasked: false });
    return steps([open("http://localhost:5173/"), click])(request, turn);
  });
  await refuse(h); await running;
  assert.deepEqual(shown.done.map(action => action.what), ["navigate"]);
  await h.f.web.post("/api/browser/local-pages", { unasked: true });
  assert.deepEqual(await unasked(), { unasked: true });
  await h.run(steps([click]));
  assert.deepEqual(shown.done.map(action => action.what), ["navigate", "pointer"]);
});

test("S-surface-round the Assistant is asked about a page of this computer as about any other", { timeout: 240_000 }, async t => {
  const shown = page(), h = await efficient(t, shown.driver);
  await h.answerWith(steps([open("http://localhost:5173/")]), async () => {
    const sent = await h.f.web.post<{ work: { work_id: string } }>(`/projects/${h.projectId}/api/assistant/send`, { text: "打开本机的页面看看", request_id: randomUUID() });
    assert.ok(sent.work.work_id);
    const asked = await refuse(h);
    assert.equal(asked.plugin_id, ASSISTANT_PLUGIN_ID);
  });
  assert.deepEqual(shown.done, []);
});

test("S-surface-round a page of this computer that shows another site inside it is asked about, but not leaving it", { timeout: 240_000 }, async t => {
  const shown = page(), h = await efficient(t, { ...shown.driver, framesOtherSites: async () => true });
  const running = h.run(steps([open("http://localhost:5173/"), click]));
  await refuse(h); await running;
  assert.deepEqual(shown.done.map(action => action.what), ["navigate"]);
  await h.run(steps([open("http://localhost:5173/other")]));
  assert.deepEqual(shown.done.map(action => action.what), ["navigate", "navigate"]);
});
