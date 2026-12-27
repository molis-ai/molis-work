import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withMolisWorkProjectCatalog as withCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { goalApplicationOf } from "./fixtures/goal-application.js";
import { goalsActions } from "@molis-ai/molis-work-plugin-goals";
import type { GoalEventDecisionResult } from "@molis-ai/molis-work-plugin-goals/contract";
import type { ReviewRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import type { ProjectTrustedDecision } from "@molis-ai/molis-work-contracts/services/project-approvals";
import { prepareGoalReview } from "./fixtures/project-review-entry.js";

test("Web Goals use shared actions and store a result exactly once across async policy and replay", { timeout: 60_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "goals-web-actions-"));
  const project = await withCatalog({ homeDirectory: home }, async c => { const created = await c.createProject({ display_name: "Web Goals", actor_id: "user" }); c.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "user" }); return created; });
  const reference = molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
  const seen: string[] = [];
  const deniedQueries = new Set<string>();
  let gate: Promise<void> | undefined, enter: (() => void) | undefined, release: (() => void) | undefined;
  let gateAction = "goals.note";
  let denied = false, pending: Promise<Response> | undefined;
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, actionAvailability: async (_caller, action) => {
    if (action.capability_id.startsWith("goals.")) seen.push(action.capability_id);
    if (action.capability_id === gateAction && gate) { enter!(); await gate; }
    if (deniedQueries.has(action.capability_id)) return { available: false, code: "actions.plugin_disabled", reason: "动作已停用" };
    if (action.capability_id === "goals.note") {
      if (denied) return { available: false, code: "actions.plugin_disabled", reason: "便笺已停用" };
    }
    return { available: true };
  } });
  // What the business side has stored so far: a call that is still waiting at the policy checkpoint has stored nothing.
  const storedCount = (matches: (payload: Record<string, unknown>) => boolean) => host.withProject(reference, async runtime =>
    (await goalApplicationOf(runtime).goalEvents.listEvents(project.project_id, "WEB-ACTION-GOAL")).events.filter(event => matches({ ...event.payload })).length);
  const token = "goals-web-actions-control-token-0123456789";
  const server = createMolisWorkWebServer({ homeDirectory: home, localHost: host, controlToken: token });
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); assert.ok(address && typeof address === "object");
    const origin = `http://127.0.0.1:${address.port}`, base = `${origin}/projects/${project.project_id}`;
    const request = (path: string, body?: unknown, authorized = true) => fetch(base + path, body === undefined ? {} : {
      method: "POST", headers: { origin, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID(),
        ...(authorized ? { "x-molis-work-control-token": token } : {}) }, body: JSON.stringify(body),
    });
    const input = { title: "网页真实目标", goal_id: "WEB-ACTION-GOAL", idempotency_key: "web-create" };
    assert.equal((await request("/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals", input, false)).status, 403);
    let response = await request("/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals", input);
    assert.equal(response.status, 201, await response.clone().text());
    const created = await response.json() as { goal: { goal_id: string }; goal_path: string; replayed: boolean };
    assert.equal(created.goal.goal_id, input.goal_id);
    assert.equal(created.goal_path, `/goals/${input.goal_id}`, "the page prefixes the reply with the project route prefix");
    const notePath = `/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${input.goal_id}/event-note`;
    const noteInput = { note: "便笺原文不能丢", idempotency_key: "web-note" };
    const entered = new Promise<void>(resolve => { enter = resolve; });
    gate = new Promise<void>(resolve => { release = resolve; });
    pending = request(notePath, noteInput);
    await Promise.race([entered, pending.then(() => { throw new Error("HTTP returned before the action policy checkpoint"); })]);
    assert.equal(await storedCount(payload => payload.operation === "observation_note"), 0, "a call waiting at the policy checkpoint has stored nothing");
    release!(); response = await pending; pending = undefined; gate = undefined;
    assert.equal(response.status, 200, await response.clone().text());
    const recorded = await response.json() as { event_id: string; recorded: boolean; replayed: boolean };
    assert.equal(recorded.recorded, true); assert.equal(recorded.replayed, false); assert.ok(recorded.event_id);
    assert.equal(await storedCount(payload => payload.operation === "observation_note"), 1);
    const stored = await host.withProject(reference, runtime => goalApplicationOf(runtime).goalEvents.readEvent(project.project_id, input.goal_id, recorded.event_id));
    assert.equal((stored.payload as { body: string }).body, noteInput.note);
    assert.equal(stored.actor_id, "web-user"); assert.equal(stored.actor_kind, "user");
    response = await request(notePath, noteInput);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ...recorded, replayed: true });
    assert.equal(await storedCount(payload => payload.operation === "observation_note"), 1, "a replay stores nothing again");
    // The capsule's read of goals.list went with the capsule (batch 44, PEQ-13).
    assert.ok(seen.includes("goals.create") && seen.includes("goals.note"), "both Web consumers must reach the shared action policy");
    const queries = [
      ["goals.state.read", `/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${input.goal_id}/event-state`],
      ["goals.events.read", `/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${input.goal_id}/events/${recorded.event_id}`],
      ["goals.history.list", `/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${input.goal_id}/event-timeline?limit=999`],
      ["goals.history.read", `/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${input.goal_id}/history/${recorded.event_id}`],
    ] as const;
    for (const [capability, path] of queries) {
      const result = await request(path);
      assert.equal(result.status, 200, await result.clone().text());
      if (capability === "goals.state.read") {
        // F-goals-10: /event-state returns review_version so 409 conflict retry can refresh observed_version.
        const body = await result.json() as { review_version?: unknown };
        assert.equal(typeof body.review_version, "string");
        assert.match(body.review_version as string, /^[0-9a-f]{64}$/u);
      }
      assert.ok(seen.includes(capability), `${capability} must use shared action policy`);
      deniedQueries.add(capability);
      const deniedRead = await request(path);
      assert.equal(deniedRead.status, 403);
      assert.equal((await deniedRead.json() as { code: string }).code, "actions.plugin_disabled");
      deniedQueries.delete(capability);
    }
    assert.equal((await request(`/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${input.goal_id}/history/MISSING`)).status, 404);
    for (const invalidLimit of ["0", "-1", "abc"]) {
      assert.equal((await request(`/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${input.goal_id}/event-timeline?limit=${invalidLimit}`)).status, 200,
        "legacy Web pagination keeps its default for invalid limits");
    }
    const configured = await request(`/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${input.goal_id}/event-configure`, { idempotency_key: "web-config",
      types: [{ type_id: "work", version: 1, name: "交付", purpose: "记录实际工作", fields: [{ field_id: "body", name: "正文", purpose: "原文", format: "text", required: true }] }] });
    assert.equal(configured.status, 200, await configured.clone().text());
    gateAction = "goals.events.report";
    const reportEntered = new Promise<void>(resolve => { enter = resolve; });
    gate = new Promise<void>(resolve => { release = resolve; });
    pending = request(`/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${input.goal_id}/event-report`, { idempotency_key: "web-report", events: [{ type_id: "work", type_version: 1,
      title: "网页报告", fields: { body: "实际报告原文" } }] });
    await Promise.race([reportEntered, pending.then(() => { throw new Error("Report returned before policy checkpoint"); })]);
    assert.equal(await storedCount(payload => payload.body === "实际报告原文"), 0, "a report waiting at the policy checkpoint has stored nothing");
    release!(); response = await pending; pending = undefined; gate = undefined; gateAction = "goals.note";
    assert.equal(response.status, 200, await response.clone().text());
    const reported = await response.json() as { events: Array<{ actor_id: string; payload: { body: string } }> };
    assert.equal(reported.events[0]?.actor_id, "web-user"); assert.equal(reported.events[0]?.payload.body, "实际报告原文");
    assert.equal(await storedCount(payload => payload.body === "实际报告原文"), 1);
    const decisionPath = "/api/project-approvals/decide";
    const prepare = async (idempotency_key: string) => {
      const answer = await request("/api/project-approvals/request", prepareGoalReview(goalsActions.decide, { goal_id: input.goal_id, idempotency_key,
        conclusion: "用户明确允许发布", effects: [{ kind: "authorize_action", action: "publish" }], scope: { action: "publish" } }));
      assert.equal(answer.status, 200, await answer.clone().text());
      return { reference: (await answer.json() as ReviewRequest).reference, choice_id: "apply", request_key: idempotency_key };
    };
    const decisionInput = await prepare("web-decision");
    assert.equal((await request(`/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${input.goal_id}/event-decision`, decisionInput)).status, 404);
    assert.equal((await request(decisionPath, decisionInput, false)).status, 403);
    gateAction = "goals.decisions.record";
    const decisionEntered = new Promise<void>(resolve => { enter = resolve; });
    gate = new Promise<void>(resolve => { release = resolve; });
    pending = request(decisionPath, decisionInput);
    await Promise.race([decisionEntered, pending.then(() => { throw new Error("Decision bypassed shared policy"); })]);
    assert.equal(await storedCount(payload => payload.operation === "user_decision"), 0, "a decision waiting at the policy checkpoint has stored nothing");
    release!(); response = await pending; pending = undefined; gate = undefined;
    assert.equal(response.status, 200, await response.clone().text());
    const decision = await response.json() as { record: ProjectTrustedDecision; replayed: boolean; result: GoalEventDecisionResult };
    assert.equal(decision.result.decision.actor_id, "web-user"); assert.equal(decision.result.decision.authority_source, "web");
    assert.equal(decision.replayed, false);
    assert.equal(await storedCount(payload => payload.operation === "user_decision"), 1);
    // W1-b: an authority beside the approved command is dropped, so it is the plain retry and replays the person's own decision.
    response = await request(decisionPath, { ...decisionInput, authority: { actor_id: "forged" } });
    assert.equal(response.status, 200, await response.clone().text());
    assert.deepEqual(await response.json(), { record: decision.record, replayed: true });
    response = await request(decisionPath, decisionInput);
    assert.equal(response.status, 200, await response.clone().text());
    assert.deepEqual(await response.json(), { record: decision.record, replayed: true });
    assert.equal(await storedCount(payload => payload.operation === "user_decision"), 1, "a replay stores nothing again");
    const disabled = await prepare("disabled-decision");
    const decisionDeniedEntered = new Promise<void>(resolve => { enter = resolve; });
    gate = new Promise<void>(resolve => { release = resolve; });
    pending = request(decisionPath, disabled);
    await Promise.race([decisionDeniedEntered, pending.then(() => { throw new Error("Decision bypassed policy wait"); })]);
    deniedQueries.add(gateAction); release!(); response = await pending; pending = undefined; gate = undefined; gateAction = "goals.note";
    assert.equal(response.status, 403);
    const deniedEntered = new Promise<void>(resolve => { enter = resolve; });
    gate = new Promise<void>(resolve => { release = resolve; });
    pending = request(notePath, { note: "等待中停用，不应保存", idempotency_key: "denied-note" });
    await Promise.race([deniedEntered, pending.then(() => { throw new Error("HTTP returned before the action policy checkpoint"); })]);
    denied = true; release!(); response = await pending; pending = undefined; gate = undefined;
    assert.equal(response.status, 403);
    assert.equal((await response.json() as { code: string }).code, "actions.plugin_disabled");
    const events = await host.withProject(reference, runtime => goalApplicationOf(runtime).goalEvents.listEvents(project.project_id, input.goal_id));
    assert.equal(events.events.filter(event => event.kind === "system" && event.payload.operation === "observation_note").length, 1);
    assert.equal(events.events.filter(event => event.kind === "system" && event.payload.operation === "user_decision").length, 1);
  } finally {
    release?.(); await pending?.catch(() => undefined);
    await new Promise<void>(resolve => server.close(() => resolve())); await host.close();
    await rm(home, { recursive: true, force: true });
  }
});
