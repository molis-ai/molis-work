import assert from "node:assert/strict";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID, type ActionDefinition, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginRouteRequest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginRouteMatcher } from "@molis-ai/molis-work-plugin-runtime";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { GOALS_PLUGIN_ID, goalsManifest, goalsRoutes, type GoalsRoutePorts } from "@molis-ai/molis-work-plugin-goals";

// PG094-09: Goals' page operations are declared routes in its Manifest, each answered by one binding in `goalsRoutes`.

interface Invocation { capability_id: string; input: Record<string, unknown> }

function stubPorts(answers: Record<string, unknown> = {}) {
  const invocations: Invocation[] = [];
  const actions: BoundActionClient = {
    discoverOne: async () => undefined, discover: async () => [],
    invoke: async <Input, Output>(definition: ActionDefinition<Input, Output>, input: Input) => {
      invocations.push({ capability_id: definition.capability_id, input: input as Record<string, unknown> });
      const answer = Object.hasOwn(answers, definition.capability_id) ? answers[definition.capability_id] : { ok: true };
      return (typeof answer === "function" ? answer(input) : answer) as Output;
    },
  };
  // The plugin prefix carries no Host page address and no Host cache: the page joins its own prefix and reads its view on its next
  // request, and a retry key travels in the write's body (BL-386).
  const ports: GoalsRoutePorts = { actions: () => actions };
  return { ports, invocations };
}

function request(method: string, params: Record<string, string>, body: unknown = null, query: Record<string, string> = {}): PluginRouteRequest {
  return { method: method as PluginRouteRequest["method"], pathname: "/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals", params, query, body, actor_id: LOCAL_PERSON_ACTOR_ID };
}

function binding(route_id: string, ports: GoalsRoutePorts) {
  const found = goalsRoutes(ports).find((candidate) => candidate.route_id === route_id);
  assert.ok(found, `${route_id} has a binding`);
  return found;
}

test("PG094-09: every declared Goals route has exactly one binding, and the Manifest is accepted as written", () => {
  const declared = (goalsManifest.routes ?? []).map((route) => route.route_id);
  const bound = goalsRoutes(stubPorts().ports).map((route) => route.route_id);
  assert.equal(new Set(declared).size, declared.length);
  assert.equal(new Set(bound).size, bound.length);
  assert.deepEqual([...bound].sort(), [...declared].sort());
  assert.deepEqual(parsePluginManifest(structuredClone(goalsManifest)).routes, goalsManifest.routes);
});

test("PG094-09: each plugin-prefix path reaches the route the Manifest declares for it", () => {
  const match = pluginRouteMatcher(goalsManifest);
  const at = (method: string, rest: string) => match(method, `/api/plugins/${GOALS_PLUGIN_ID}${rest}`);
  const goal = { goalId: "goal 1" };
  const cases: Array<[string, string, string, Record<string, string>]> = [
    ["POST", "/goals", "goals.create", {}],
    ["GET", "/goals/directory", "goals.directory", {}],
    ["POST", "/goals/goal%201/relations", "goals.relation-add", goal],
    ["POST", "/relations/r-1/deactivate", "goals.relation-deactivate", { relationId: "r-1" }],
    ["POST", "/goals/goal%201/active", "goals.active", goal],
    ["POST", "/goals/goal%201/archive", "goals.archive", goal],
    ["POST", "/goals/goal%201/trash", "goals.trash", goal],
    ["GET", "/goals/goal%201/history/h-1", "goals.history-read", { ...goal, itemId: "h-1" }],
    ["GET", "/goals/goal%201/events/e-1", "goals.event-read", { ...goal, eventId: "e-1" }],
    ["GET", "/goals/goal%201/event-state", "goals.event-state", goal],
    ["GET", "/goals/goal%201/event-timeline", "goals.event-timeline", goal],
    ...["event-configure", "event-report", "event-progress", "event-concern", "event-decision-request", "event-agree", "event-close", "event-resume", "event-note"]
      .map((write): [string, string, string, Record<string, string>] => ["POST", `/goals/goal%201/${write}`, `goals.${write}`, goal]),
    ["GET", "/goals/goal%201/deliverables", "goals.deliverables-read", goal],
    ["POST", "/goals/goal%201/deliverables", "goals.deliverables-write", goal],
    ["GET", "/goals/goal%201/artifact-inputs", "goals.artifact-inputs-read", goal],
    ["POST", "/goals/goal%201/artifact-inputs", "goals.artifact-inputs-write", goal],
    ["POST", "/goals/goal%201/inputs", "goals.inputs", goal],
  ];
  assert.equal(cases.length, goalsManifest.routes?.length);
  for (const [method, rest, route_id, params] of cases) {
    const found = at(method, rest);
    assert.equal(found?.route_id, route_id, `${method} ${rest}`);
    assert.deepEqual(found?.params, params, `${method} ${rest}`);
  }
  // Expected change: a read is only a GET now, so a POST to it is no route at all (it used to be refused with 400).
  assert.equal(at("POST", "/goals/goal-1/event-state"), null);
  assert.equal(at("POST", "/goals/goal-1/event-timeline"), null);
  for (const [method, path] of [
    ["GET", "/goals/goal%201/terminals"], ["POST", "/goals/goal%201/terminals"],
    ["DELETE", "/goals/goal%201/terminals/k-1"], ["POST", "/goals/goal%201/advance-prompt"],
  ] as const) {
    assert.equal(at(method, path), null, `${method} ${path} retired: Goals has no terminal of its own (decision 77)`);
  }
  for (const path of ["/policy-bindings", "/goal-tree-proposals/p-1/decision", "/goals/goal%201/event-decision"]) {
    assert.equal(at("POST", path), null, `${path} was retired in APR-17/19`);
  }
  assert.equal(at("GET", "/goals"), null);
  assert.equal(at("DELETE", "/goals/goal-1/trash"), null);
  // P2-13: bad percent-encoding on a declared shape is the caller's structured invalid path (400), never a bare URIError; any other
  // shape with bad encoding is simply no route.
  assert.throws(() => at("GET", "/goals/%E0%A4%A/event-state"), { name: "ActionError", code: "actions.input_invalid", text_key: "common.error.invalid" });
  assert.equal(at("GET", "/not-declared/%E0%A4%A"), null);
});

test("PG094-09: a Goals binding answers refusals with the shared error body and ignores undeclared extra fields (plugins-14)", async () => {
  const { ports, invocations } = stubPorts({
    "goals.history.read": null,
    "goals.create": { goal: { goal_id: "g-1", project_id: "p", title: "目标", outcome: "" }, observed_event_cursor: 1, replayed: false },
    "goals.note": { event_id: "e-1" },
  });
  // Required-field refusal still returns 400.
  const blankTitle = await binding("goals.create", ports).handle(request("POST", {}, { title: "   " }));
  assert.equal(blankTitle.status, 400);
  assert.equal((blankTitle.body as { code?: string }).code, "actions.input_invalid");
  assert.equal((blankTitle.body as { text_key?: string }).text_key, "goals.error.goal.title-required");
  // Extra unknown fields on goals.create and goals.event-note are ignored (stripped before invoking action).
  const createdWithExtra = await binding("goals.create", ports).handle(request("POST", {}, { title: "目标", owner: "someone" }));
  assert.equal(createdWithExtra.status, 201);
  assert.equal(Object.hasOwn(invocations.at(-1)!.input, "owner"), false);

  const missing = await binding("goals.history-read", ports).handle(request("GET", { goalId: "goal-1", itemId: "h-1" }));
  const { error } = missing.body as { error: string };
  assert.match(error, /\S/u);
  assert.deepEqual(missing, { status: 404, body: { error, code: "goals.event.not_found", text_key: "goals.error.event.not-found" } });

  const noteWithExtra = await binding("goals.event-note", ports).handle(request("POST", { goalId: "goal-1" }, { body: "便笺", extra: 1 }));
  assert.equal(noteWithExtra.status, 200);
  assert.equal(Object.hasOwn(invocations.at(-1)!.input, "extra"), false);
  const closing = await binding("goals.event-close", ports).handle(request("POST", { goalId: "goal-1" }, { kind: "pause" }));
  assert.equal((closing.body as { code?: string }).code, "goals.event_closure.invalid_kind");
  assert.deepEqual(invocations.map((call) => call.capability_id), ["goals.create", "goals.history.read", "goals.note"]);
});

test("Goals routes refuse malformed writes before converting objects to text or flags to version numbers", async () => {
  const { ports, invocations } = stubPorts({ "goals.create": createdGoal });
  for (const [route, body, key] of [
    ["goals.active", null], ["goals.active", []],
    ["goals.event-note", { body: { text: "note" } }],
    ["goals.event-note", { body: "hello", idempotency_key: ["key"] }],
    ["goals.create", { title: "Review", priority: true }, "goals.error.priority-invalid"],
    ["goals.create", { title: "Review", dependency_goal_ids: ["goal", {}] }],
    ["goals.event-agree", { expected_config_version: [1] }],
    ["goals.event-agree", { expected_config_version: 2 ** 54 }],
    ["goals.event-progress", { summary: "Draft", based_on_cursor: true }],
    ["goals.event-progress", { summary: {}, based_on_cursor: 1 }],
    ["goals.event-concern", { action: "resolve", supporting_event_ids: [["event"]] }],
    ["goals.deliverables-write", { delivered: true, subject: { kind: "page", id: ["abc"] } }],
  ] as const) {
    const response = await binding(route, ports).handle(request("POST", { goalId: "G" }, body));
    assert.equal(response.status, 400, route);
    assert.equal((response.body as { text_key: string }).text_key, key ?? "common.error.invalid", route);
  }
  assert.equal(invocations.length, 0);
  await binding("goals.event-progress", ports).handle(request("POST", { goalId: "G" }, { based_on_cursor: "1", summary: "Draft" }));
  assert.equal(invocations.at(-1)?.input.based_on_cursor, 1);
});

test("PG094-09: a Goals write reads its path parameter and its retry key from the body", async () => {
  const { ports, invocations } = stubPorts({ "goals.note": { event_id: "e-9" } });
  const answered = await binding("goals.event-note", ports).handle(request("POST", { goalId: "goal 1" }, { body: "便笺", idempotency_key: "body-key" }));
  assert.deepEqual(answered, { status: 200, body: { event_id: "e-9" } });
  assert.deepEqual(invocations, [{ capability_id: "goals.note", input: { goal_id: "goal 1", idempotency_key: "body-key", body: "便笺" } }]);

  // The page always names the act; a write with no key still happens once under a key of its own, never under a request header the
  // Runtime route cannot see (the Host's header key is gone with the old `/api` rewrite).
  const noKey = await binding("goals.event-note", ports).handle(request("POST", { goalId: "goal 1" }, { body: "便笺" }));
  assert.equal(noKey.status, 200);
  assert.match(String((invocations.at(-1)!.input as { idempotency_key: string }).idempotency_key), /^event-note-.+$/u);

  const timeline = await binding("goals.event-timeline", ports).handle(request("GET", { goalId: "goal 1" }, null, { before_cursor: "c-1", limit: "500" }));
  assert.equal(timeline.status, 200);
  assert.deepEqual(invocations.at(-1), { capability_id: "goals.history.list", input: { goal_id: "goal 1", before_cursor: "c-1", limit: 100 } });
});

test("the Goal chooser includes titles beyond the first directory page", async () => {
  const first = Array.from({ length: 100 }, (_, i) => ({ goal_id: "g-" + i, title: "Goal " + i }));
  const last = { goal_id: "after-the-first-page", title: "The previously missing choice" };
  const { ports } = stubPorts({ "goals.list": ({ after_cursor }: { after_cursor?: string }) => {
    if (!after_cursor) return { goals: first, next_cursor: "next" };
    assert.equal(after_cursor, "next");
    return { goals: [last], next_cursor: null };
  } });
  const result = await binding("goals.directory", ports).handle(request("GET", {}));
  assert.deepEqual(result.body, { goals: [...first, last] });
});

test("the closure form can request the remaining candidates independently of the recorded versions", async () => {
  const choice = { subject: { kind: "pages_document", id: "later" }, title: "Later material" };
  const { ports, invocations } = stubPorts({ "goals.deliverables.candidates": { items: [choice], next_cursor: null } });
  const result = await binding("goals.deliverables-read", ports).handle(request("GET", { goalId: "G" }, null, { kind: "candidates", cursor: "next", page_size: "1" }));
  assert.deepEqual(invocations, [{ capability_id: "goals.deliverables.candidates", input: { goal_id: "G", cursor: "next", page_size: 1 } }]);
  assert.deepEqual(result.body, { items: [choice], next_cursor: null });
});

// Decision 91: a new Goal's title, outcome, why and business_logic reach `goals.create` exactly as typed (only the edges are trimmed),
// however long and however many UTF-16 units their characters take; the route bounds none of them.
const PAIR = "\u{1F600}"; // one character, two UTF-16 units (U+D83D U+DE00)
type CreateField = "title" | "outcome" | "why" | "business_logic";

/** What `goals.create` answers once a request gets through the route. */
const createdGoal = { goal: { goal_id: "goal-1", project_id: "project-1", title: "目标", outcome: "" }, replayed: false, observed_event_cursor: 1 };

/** Sends one create request through the route, with `field` set to `text`, and gives the answer and what reached `goals.create`. */
async function createRequest(field: CreateField, text: string) {
  const { ports, invocations } = stubPorts({ "goals.create": createdGoal });
  const response = await binding("goals.create", ports).handle(request("POST", {}, { title: "目标", [field]: text, idempotency_key: "create-1" }));
  return { response, invocations };
}

test("RAC-2210: a create form's title and texts reach goals.create whole, however long", async () => {
  for (const { field, text } of [
    { field: "title" as const, text: "发布 v2 😀" },
    { field: "title" as const, text: `${"长标题".repeat(400)}${PAIR}` }, // far beyond the old 120-character bound
    { field: "outcome" as const, text: `第一行 ${PAIR}\n第二行\n${"b".repeat(20_000)}` }, // multi-line, far beyond the old 4000
    { field: "why" as const, text: PAIR.repeat(9000) },
    { field: "business_logic" as const, text: `${"x".repeat(12_000)}${PAIR}` },
  ]) {
    const { response, invocations } = await createRequest(field, text);
    assert.equal(response.status, 201, `${field} of ${[...text].length} characters is accepted`);
    assert.equal(invocations.length, 1, "the goals.create action is dispatched once");
    assert.equal((invocations[0]!.input as Record<string, unknown>)[field], text, "the whole text reaches goals.create");
  }
});
