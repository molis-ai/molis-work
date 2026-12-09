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
  assert.throws(() => at("GET", "/goals/%E0%A4%A/event-state"), URIError);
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
  // Extra unknown fields on goals.create and goals.event-note are ignored (stripped before invoking action).
  const createdWithExtra = await binding("goals.create", ports).handle(request("POST", {}, { title: "目标", owner: "someone" }));
  assert.equal(createdWithExtra.status, 201);

  const missing = await binding("goals.history-read", ports).handle(request("GET", { goalId: "goal-1", itemId: "h-1" }));
  assert.deepEqual(missing, { status: 404, body: { error: "历史记录不存在", code: "goals.event.not_found" } });

  const noteWithExtra = await binding("goals.event-note", ports).handle(request("POST", { goalId: "goal-1" }, { body: "便笺", extra: 1 }));
  assert.equal(noteWithExtra.status, 200);
  const closing = await binding("goals.event-close", ports).handle(request("POST", { goalId: "goal-1" }, { kind: "pause" }));
  assert.equal((closing.body as { code?: string }).code, "goals.event_closure.invalid_kind");
  assert.deepEqual(invocations.map((call) => call.capability_id), ["goals.create", "goals.history.read", "goals.note"]);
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

// T-233 / RAC-2210 to RAC-2212: a new Goal's title is at most 120 characters and its outcome, why and business_logic at most
// 4000. A character may take two UTF-16 units (an emoji does), so these bounds are counted in characters, not in units. The route
// is the only place that bounds them: the `goals.create` action's schema sets no length on the title or on the three texts.
const PAIR = "\u{1F600}"; // one character, two UTF-16 units (U+D83D U+DE00)
type CreateField = "title" | "outcome" | "why" | "business_logic";
const CREATE_BOUND: Record<CreateField, number> = { title: 120, outcome: 4000, why: 4000, business_logic: 4000 };

/** What `goals.create` answers once a request gets through the route's bound. */
const createdGoal = { goal: { goal_id: "goal-1", project_id: "project-1", title: "目标", outcome: "" }, replayed: false, observed_event_cursor: 1 };

/** Sends one create request through the route, with `field` set to `text`, and gives the answer and what reached `goals.create`. */
async function createRequest(field: CreateField, text: string) {
  const { ports, invocations } = stubPorts({ "goals.create": createdGoal });
  const response = await binding("goals.create", ports).handle(request("POST", {}, { title: "目标", [field]: text, idempotency_key: "create-1" }));
  return { response, invocations };
}

test("RAC-2210: a title of 120 characters and an outcome, why or business_logic of 4000 are kept whole, however many units they take", async () => {
  for (const { field, text } of [
    { field: "title" as const, text: PAIR.repeat(120) }, // 240 units, 120 characters
    { field: "title" as const, text: `${"a".repeat(119)}${PAIR}` }, // 121 units, 120 characters
    { field: "outcome" as const, text: PAIR.repeat(4000) }, // 8000 units, 4000 characters
    { field: "outcome" as const, text: `${"a".repeat(3999)}${PAIR}` }, // 4001 units, 4000 characters
    { field: "why" as const, text: PAIR.repeat(4000) },
    { field: "business_logic" as const, text: PAIR.repeat(4000) },
  ]) {
    const { response, invocations } = await createRequest(field, text);
    assert.equal(response.status, 201, `${field} of ${[...text].length} characters is accepted`);
    assert.equal(invocations.length, 1, "the goals.create action is dispatched once");
    const dispatched = invocations[0];
    assert.ok(dispatched, "the dispatch is there");
    assert.equal((dispatched.input as Record<string, unknown>)[field], text, "the whole text reaches goals.create");
  }
  for (const { field, text } of [
    { field: "title" as const, text: "a".repeat(120) },
    { field: "outcome" as const, text: "a".repeat(4000) },
  ]) {
    const { response } = await createRequest(field, text);
    assert.equal(response.status, 201, `${field} of ${text.length} one-unit characters is still accepted`);
  }
});

test("RAC-2211: one character over the bound is still refused, with the same 「内容过长」 message", async () => {
  for (const { field, text } of [
    { field: "title" as const, text: PAIR.repeat(121) }, // 242 units, 121 characters
    { field: "title" as const, text: `${"a".repeat(120)}${PAIR}` }, // 122 units, 121 characters
    { field: "outcome" as const, text: PAIR.repeat(4001) }, // 8002 units, 4001 characters
    { field: "outcome" as const, text: `${"a".repeat(4000)}${PAIR}` }, // 4002 units, 4001 characters
  ]) {
    const { response, invocations } = await createRequest(field, text);
    assert.equal(response.status, 400, `${field} of ${[...text].length} characters is refused`);
    assert.deepEqual(response.body, { error: `${field} 内容过长`, code: "actions.input_invalid" }, "the message still names the field");
    assert.equal(invocations.length, 0, "nothing reaches goals.create");
  }
});

/** `createRequest` with the string iterator wrapped: counts the strings longer than `over` units that anything spreads. */
async function createSpreading(field: CreateField, text: string, over: number) {
  const original = String.prototype[Symbol.iterator];
  let spread = 0;
  String.prototype[Symbol.iterator] = function (this: string) {
    if (String(this).length > over) spread += 1;
    return original.call(this);
  };
  try {
    return { ...(await createRequest(field, text)), spread };
  } finally {
    String.prototype[Symbol.iterator] = original;
  }
}

test("RAC-2212: a text of more than twice the bound in units is refused without being spread", async () => {
  // Anything over twice the bound in units is over it in characters whatever it holds, so a shorter one is all that gets counted.
  for (const { field, text } of [
    { field: "title" as const, text: "a".repeat(241) },
    { field: "outcome" as const, text: "a".repeat(8001) },
    { field: "outcome" as const, text: PAIR.repeat(4001) }, // 8002 units
  ]) {
    const { response, invocations, spread } = await createSpreading(field, text, CREATE_BOUND[field] * 2);
    assert.equal(response.status, 400, `${field} of ${text.length} units is refused`);
    assert.equal(spread, 0, "the long text is not spread or iterated");
    assert.equal(invocations.length, 0, "nothing reaches goals.create");
  }
});
