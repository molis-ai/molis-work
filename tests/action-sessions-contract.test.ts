import assert from "node:assert/strict";
import test from "node:test";
import { assertActionInput, compileActionSchema } from "@molis-ai/molis-work-kernel";
import { inspectActionDeclarations } from "@molis-ai/molis-work-plugin-sdk";
import { SEARCH_ENTRY_SCHEMA, actionReachesAudience, isSearchEntriesSource, type ActionDefinition, type ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import { EXTERNAL_TOOLS, externalTool, type ExternalToolEntry } from "@molis-ai/molis-work-contracts/platform/external-tools";
import {
  EXTERNAL_SESSION_DEFAULT_LOCATION,
  EXTERNAL_SESSION_KEY_PATTERN,
  EXTERNAL_SESSION_LOCATION_KEY_PATTERN,
  EXTERNAL_SESSION_SOURCE_REASONS,
  EXTERNAL_SESSION_SOURCE_STATES,
  EXTERNAL_SESSION_SUBJECT_KIND,
  EXTERNAL_SESSION_SUGGEST_MAX_SESSIONS,
  SESSIONS_PERMISSIONS,
  SESSIONS_PROVIDER_ID,
  externalSessionConnectionLocation,
  externalSessionConnectionRoute,
  externalSessionSearchEntry,
  sessionsActions,
  sessionsErrors,
  type ExternalSessionAttribution,
  type ExternalSessionFiledAttribution,
  type ExternalSessionHistoryOutput,
  type ExternalSessionListOutput,
  type ExternalSessionProjectAiRead,
  type ExternalSessionRow,
  type ExternalSessionRowSummary,
  type ExternalSessionScopeView,
  type ExternalSessionSource,
  type ExternalSessionSourceSummary,
} from "@molis-ai/molis-work-contracts/services/sessions";

const definitions: readonly ActionDefinition[] = Object.values(sessionsActions);
const reference = (definition: ActionDefinition) => `${definition.capability_id}`;
const accepts = (schema: ActionSchema | undefined, value: unknown): boolean => compileActionSchema(schema!)(value) as boolean;
const output = (definition: ActionDefinition) => definition.action.output_schema;

const KEY = `xs_${"a".repeat(32)}`;
const PROJECT = { project_id: "p1", display_name: "青禾" };
const summary: ExternalSessionSourceSummary = { entry_id: "codex", display_name: "Codex", state: "complete", reason: null, session_count: 0, completed_at: null, next_step: null };
const source: ExternalSessionSource = { ...summary, location_key: "local:default", skipped_count: 0, progress: null };
/** A source with any state and reason, right or wrong, to hand the schema. */
const sourceWith = (status: { state: string; reason?: string | null }) => ({ ...source, ...status });
const row = (attribution: unknown): ExternalSessionRow => ({
  session_key: KEY, identity: { entry_id: "codex", location_key: EXTERNAL_SESSION_DEFAULT_LOCATION, native_id: "0190-abc" },
  tool: { entry_id: "codex", display_name: "Codex", surface: "cli", region: "global" }, seen_via: ["codex"], title: "改登录页", directory: "/work/app",
  last_activity_at: "2026-11-07T00:00:00Z", activity: "unknown", attribution: attribution as ExternalSessionAttribution, attribution_revision: 0, forked_from: null, return_target: null,
});
const list = (sessions: readonly object[], sources: readonly object[] = [source]) =>
  ({ sessions, sources, unfiled_count: 0, total: sessions.length, next_cursor: null, scope_revision: 1, trust: "untrusted" }) as ExternalSessionListOutput;
const history: ExternalSessionHistoryOutput = { session_key: KEY, session: row({ state: "unfiled", candidates: [], suggestion: null }), entries: [{ position: "p:1", role: "you", at: null, text: "你好", truncated: false }], older_cursor: null, newer_cursor: null,
  matches: [], search: null, read_state: "complete", stopped: null, activity: "idle", trust: "untrusted" };
const permit: ExternalSessionProjectAiRead = { project: PROJECT, directories: ["/work/app"], current: true, allowed: false, revision: 0, decided_at: null, counts: null };
const scope: ExternalSessionScopeView = { project_ai_reads: [permit], scope_revision: 0, sources: [
  { entry_id: "codex", location_key: "local:default", display_name: "Codex", allowed: false, directories: { mode: "linked_projects" }, connection_id: null, revision: 0, decided_at: null, adapter: "none", connections: [], connect_service_id: null },
  { entry_id: "copilot-coding-agent", location_key: null, display_name: "Copilot 编码 Agent", allowed: false, directories: { mode: "all" }, connection_id: null, revision: 0, decided_at: null, adapter: "available",
    connections: [{ connection_id: "external-0a1b", display_name: "GitHub", account_label: "octocat" }], connect_service_id: "github" },
] };

test("SRB-11: Sessions declares these actions, and control is a permission and an audience apart from reading", () => {
  assert.deepEqual(definitions.map(reference), ["sessions.list", "sessions.history.read", "sessions.text.search", "sessions.history.authorize", "sessions.scope.read", "sessions.scope.set", "sessions.project_ai_read.set", "sessions.discovery.run",
    "sessions.attribution.set", "sessions.attribution.suggest", "sessions.search.entries", "sessions.subject.read", "sessions.project_subject.read", "sessions.overview", "sessions.tool.search", "sessions.connector.usages",
    "sessions.control.read", "sessions.control.open", "sessions.control.send", "sessions.control.message.check", "sessions.control.stop",
    "sessions.handoff.read", "sessions.handoff.prepare", "sessions.handoff.begin", "sessions.handoff.settle", "sessions.handoff.retry", "sessions.handoff.cancel", "sessions.follow.read", "sessions.follow.set", "sessions.follow.running", "sessions.follow.stop", "sessions.follow.skip", "sessions.follow.seen",
    "sessions.board.read", "sessions.board.set", "sessions.directory.list"]);
  assert.equal(SESSIONS_PROVIDER_ID, "system.sessions");
  assert.deepEqual([...SESSIONS_PERMISSIONS], ["sessions:read", "sessions:history", "sessions:manage", "sessions:control"]);
  for (const definition of definitions) {
    const control = /^sessions\.(control|handoff)\./u.test(definition.capability_id);
    assert.equal(definition.action.permissions.includes("sessions:control"), control, reference(definition));
    if (control) {
      assert.deepEqual([[...definition.action.permissions], [...definition.action.audiences]], [["sessions:control"], ["user"]], reference(definition));
      // Picking what to carry, recording who took it and dropping it start and stop nothing.
      const records = ["sessions.handoff.prepare", "sessions.handoff.settle", "sessions.handoff.cancel"].includes(definition.capability_id);
      if (definition.operation === "command") assert.equal(definition.action.effect, records ? "local_write" : "destructive", reference(definition));
    }
  }
});

test("the actions pass the platform's declaration rules, every schema compiles, and only what one project is shown by others is a project's", () => {
  assert.deepEqual(inspectActionDeclarations(definitions, undefined), []);
  for (const definition of definitions) {
    compileActionSchema(definition.action.input_schema);
    compileActionSchema(output(definition)!);
  }
  // Following is a project's, and the brief, the Automatic page and a conversation's references ask within one; everything else reads the whole computer's sessions.
  assert.deepEqual(definitions.filter(({ action }) => action.scope !== "home").map(reference), ["sessions.project_subject.read", "sessions.overview", "sessions.follow.read", "sessions.follow.set", "sessions.follow.running", "sessions.follow.stop"]);
});

test("115-12: only the person begins, narrows or widens following; the Automatic page may end it and an Agent learns no more than that it runs", () => {
  for (const definition of [sessionsActions.followRead, sessionsActions.followSet, sessionsActions.followSkip, sessionsActions.followSeen, sessionsActions.boardRead, sessionsActions.boardSet]) {
    assert.deepEqual([...definition.action.audiences], ["user"], reference(definition));
    assert.deepEqual([...definition.action.permissions], [definition.operation === "command" ? "sessions:manage" : "sessions:read"], reference(definition));
  }
  assert.deepEqual([...sessionsActions.followStop.action.audiences], ["user", "workflow"]);
  assert.deepEqual(Object.keys(sessionsActions.followStop.action.input_schema.properties ?? {}), [], "ending it takes no choice, so it cannot be turned into a beginning");
  assert.deepEqual([...sessionsActions.projectSubject.action.audiences], ["agent", "workflow"]);
  assert.equal(sessionsActions.followRunning.action.effect, "read");
});

test("SRB-12: reading is a concurrent read: it neither writes nor waits in the Home's queue", () => {
  for (const definition of [sessionsActions.list, sessionsActions.historyRead, sessionsActions.scopeRead, sessionsActions.searchEntries, sessionsActions.subject, sessionsActions.toolSearch,
    sessionsActions.connectorUsages]) {
    assert.equal(definition.operation, "query");
    assert.equal(definition.action.effect, "read", reference(definition));
    assert.equal(definition.action.scheduling, "concurrent");
  }
  assert.deepEqual([...sessionsActions.list.action.permissions], ["sessions:read"]);
  assert.deepEqual([...sessionsActions.historyRead.action.permissions], ["sessions:history"]);
});

test("SRB-06: only the person changes what may be read; the two reads are one registration for every audience", () => {
  for (const definition of [sessionsActions.scopeRead, sessionsActions.scopeSet, sessionsActions.projectAiReadSet, sessionsActions.discoveryRun, sessionsActions.attributionSet, sessionsActions.attributionSuggest,
    sessionsActions.searchEntries, sessionsActions.subject, sessionsActions.toolSearch, sessionsActions.connectorUsages]) {
    assert.deepEqual([...definition.action.audiences], ["user"], reference(definition));
    for (const audience of ["agent", "workflow", "mcp", "plugin"] as const) assert.equal(actionReachesAudience(definition.action, audience), false, `${reference(definition)} reached ${audience}`);
  }
  for (const definition of [sessionsActions.scopeSet, sessionsActions.projectAiReadSet, sessionsActions.discoveryRun, sessionsActions.attributionSet, sessionsActions.attributionSuggest]) {
    assert.equal(definition.operation, "command");
    assert.equal(definition.action.effect, "local_write");
    assert.equal(definition.action.scheduling, definition === sessionsActions.attributionSuggest ? "concurrent" : undefined, reference(definition));
    assert.deepEqual([...definition.action.permissions], definition === sessionsActions.attributionSuggest
      ? ["sessions:manage", "model:invoke"] // it asks the configured model
      : ["sessions:manage"]);
  }
  for (const definition of [sessionsActions.list, sessionsActions.historyRead]) assert.deepEqual([...definition.action.audiences], ["user", "agent", "workflow", "mcp", "plugin"]);
});

test("SRB-06: no input carries a trusted identity, a native id or a path", () => {
  const smuggled = { actor_id: "a", project_id: "p", audience: "user", principal: { kind: "human", entry: "workbench" }, native_id: "n", path: "/etc", location_key: "local:default" };
  const inputs: Array<[ActionDefinition, Record<string, unknown>]> = [[sessionsActions.list, { view: "project" }], [sessionsActions.historyRead, { session_key: KEY }], [sessionsActions.scopeRead, {}],
    [sessionsActions.scopeSet, { sources: [] }], [sessionsActions.projectAiReadSet, { allowed: true }], [sessionsActions.discoveryRun, {}],
    [sessionsActions.attributionSet, { session_key: KEY, decision: { kind: "clear" } }], [sessionsActions.attributionSuggest, { session_keys: [KEY] }]];
  // W1-b: none of them is refused any more; each is dropped before the handler, so what the handler gets is exactly the valid input.
  for (const [definition, valid] of inputs) {
    assert.deepEqual(assertActionInput(definition.action.input_schema, valid), valid);
    for (const [name, value] of Object.entries(smuggled)) assert.deepEqual(assertActionInput(definition.action.input_schema, { ...valid, [name]: value }), valid, `${reference(definition)} took ${name}`);
  }
  const source = { entry_id: "codex", allowed: true, directories: { mode: "all" } };
  assert.deepEqual(assertActionInput(sessionsActions.scopeSet.action.input_schema, { sources: [{ ...source, location_key: "local:default" }] }),
    { sources: [source] }, "a source carries no location of its own");
});

test("SRB-13: a session key is the fixed form and a read takes nothing else", () => {
  assert.match(KEY, new RegExp(EXTERNAL_SESSION_KEY_PATTERN, "u"));
  for (const session_key of ["xs_short", `xs_${"A".repeat(32)}`, "0190-abc", `--dangerously-${"a".repeat(32)}`]) assert.throws(() => assertActionInput(sessionsActions.historyRead.action.input_schema, { session_key }), { code: "actions.input_invalid" }, session_key);
});

test("SRB-13: a location tells two data roots and two connections apart, and holds no path or account name", () => {
  const location = new RegExp(EXTERNAL_SESSION_LOCATION_KEY_PATTERN, "u");
  for (const key of ["local:default", `local:${"0".repeat(24)}`, externalSessionConnectionLocation("external-0a1b")]) assert.match(key, location);
  for (const key of ["local:/Users/me/.codex", "local:", "connection:", "gh:octocat", `connection:${"a".repeat(101)}`]) assert.doesNotMatch(key, location);
  assert.equal(externalSessionConnectionLocation("external-0a1b"), "connection:external-0a1b");
});

test("SRB-13: seven states, one at a time, and a state that has reasons gives one of its own", () => {
  assert.deepEqual([...EXTERNAL_SESSION_SOURCE_STATES], ["complete", "reading", "needs_login", "version_unreadable", "failed", "unsupported", "not_allowed"]);
  const schema = output(sessionsActions.list);
  for (const state of EXTERNAL_SESSION_SOURCE_STATES) {
    const reasons: readonly string[] = EXTERNAL_SESSION_SOURCE_REASONS[state];
    for (const reason of reasons.length ? reasons : [null]) assert.ok(accepts(schema, list([], [sourceWith({ state, reason })])), `${state} / ${String(reason)}`);
    const foreign = Object.values(EXTERNAL_SESSION_SOURCE_REASONS).flat().filter(reason => !reasons.includes(reason));
    for (const reason of foreign) assert.equal(accepts(schema, list([], [sourceWith({ state, reason })])), false, `${state} took ${reason}`);
    if (reasons.length) assert.equal(accepts(schema, list([], [sourceWith({ state, reason: null })])), false, `${state} gave no reason`);
  }
  assert.equal(accepts(schema, list([], [sourceWith({ state: "empty" })])), false);
});

test("SRB-01: what Molis has not connected and what the tool does not give are two reasons, and connected or not is not the register's to say", () => {
  assert.deepEqual([...EXTERNAL_SESSION_SOURCE_REASONS.unsupported], ["adapter_pending", "tool_gap"]);
  assert.ok(accepts(output(sessionsActions.scopeRead), scope));
  const [first, second] = scope.sources;
  assert.equal(accepts(output(sessionsActions.scopeRead), { ...scope, sources: [{ ...first, adapter: "connected" }, second] }), false);
  for (const tool of EXTERNAL_TOOLS as readonly ExternalToolEntry[]) assert.equal("adapter" in tool, false, tool.id);
});

test("SRB-13: the person's source says how far it read; any other caller's summary leaves that out and still fits", () => {
  const schema = output(sessionsActions.list);
  assert.ok(accepts(schema, list([], [summary])));
  assert.ok(accepts(schema, { ...list([], [summary]), unfiled_count: null }));
  assert.ok(accepts(schema, list([], [{ ...source, state: "reading", reason: null, progress: { read: 40, total: null } }])));
  assert.equal(accepts(schema, list([], [{ ...source, progress: { read: -1, total: null } }])), false);
});

test("SRB-06: any other caller's row fits without `identity` or a way back, so no location or native id has to appear in the response", () => {
  const filed: ExternalSessionFiledAttribution = { state: "auto", project: PROJECT, evidence: { kind: "directory", path: "/work/app" } };
  const { identity: _identity, return_target: _target, attribution: _attribution, attribution_revision: _revision, ...rest } = row(filed);
  const summaryRow: ExternalSessionRowSummary = { ...rest, return_target: null, attribution: filed };
  const response = { ...list([summaryRow], [summary]), unfiled_count: null };
  assert.ok(accepts(output(sessionsActions.list), response));
  assert.doesNotMatch(JSON.stringify(response), /location_key|native_id|tool_reported_other|attribution_revision/u);
  assert.equal(accepts(output(sessionsActions.list), list([{ ...summaryRow, identity: { entry_id: "codex" } }])), false, "an identity is whole or absent");
  assert.ok(accepts(output(sessionsActions.list), list([row({ state: "unfiled", candidates: [], suggestion: null })])), "the person's row keeps it");
});

test("SRB-14, SRB-15: every attribution state fits the list, and a state cannot borrow another's fields", () => {
  const suggestion = { status: "ready", project: PROJECT, alternatives: [], reason: "目录相同", evidence: [{ kind: "directory", text: "/work/app" }], created_at: "2026-11-07T00:00:00Z" };
  const states = [
    { state: "manual", project: PROJECT, decided_at: "2026-11-07T00:00:00Z", later_suggestion: suggestion },
    { state: "auto", project: PROJECT, evidence: { kind: "repository", path: "/work/app" }, tool_reported_other: { project: { project_id: "p2", display_name: "别的" }, runtime_id: "codex" } },
    { state: "unfiled", candidates: [PROJECT, { project_id: "p2", display_name: "别的" }], suggestion: null },
    { state: "unfiled", candidates: [], reported: { project: PROJECT, runtime_id: "codex" }, suggestion: null },
    { state: "unfiled", candidates: [], left: true, suggestion: null },
    { state: "unfiled", candidates: [], suggestion: { ...suggestion, reason: "长".repeat(121) } },
    { state: "unfiled", candidates: [], suggestion: { ...suggestion, status: "failed", project: null, evidence: [] } },
  ];
  const schema = output(sessionsActions.list);
  for (const attribution of states) assert.ok(accepts(schema, list([row(attribution)])), JSON.stringify(attribution));
  const invalid = [
    { state: "reported", project: PROJECT, evidence: { kind: "directory", path: "/work/app" } },
    { state: "auto", project: PROJECT, evidence: { kind: "title", path: "同名" } },
    { state: "unfiled", candidates: [], left: false, suggestion: null },
    { state: "unfiled", candidates: [], reported: { project: PROJECT }, suggestion: null },
    { state: "unfiled", candidates: [], suggestion: { ...suggestion, reason: 121 } },
  ];
  for (const attribution of invalid) assert.equal(accepts(schema, list([row(attribution)])), false, JSON.stringify(attribution));
});

test("SRB-02, SRB-10: a history page keeps its positions and says when it stopped part way", () => {
  const schema = output(sessionsActions.historyRead);
  assert.ok(accepts(schema, history));
  assert.ok(accepts(schema, { ...history, read_state: "partial", stopped: { code: "sessions.read_failed", at: "p:1", retryable: true } }));
  assert.ok(accepts(schema, { ...history, matches: [{ position: "p:1", ranges: [[0, 2]] }], search: { scanned_all: false, next_cursor: "c" } }));
  assert.equal(accepts(schema, { ...history, trust: "trusted" }), false);
  assert.equal(accepts(schema, { ...history, entries: [{ ...history.entries[0], position: "" }] }), false);
  assert.equal(accepts(schema, { ...history, entries: [{ ...history.entries[0], role: "assistant" }] }), false);
  assert.equal(accepts(schema, { ...history, matches: [{ position: "p:1", ranges: [[0]] }] }), false);
});

test("SRB-02: a read asks for one direction at a time, and a search for real words", () => {
  const input = sessionsActions.historyRead.action.input_schema;
  for (const from of [{ before: "p:1" }, { after: "p:1" }, { around: "p:1" }]) assertActionInput(input, { session_key: KEY, from });
  assert.throws(() => assertActionInput(input, { session_key: KEY, from: { before: "p:1", after: "p:2" } }), { code: "actions.input_invalid" });
  assert.throws(() => assertActionInput(input, { session_key: KEY, query: "   " }), { code: "actions.input_invalid" });
  const longSearch = { session_key: KEY, query: "词".repeat(201) + "句尾" };
  assert.deepEqual(assertActionInput(input, longSearch), longSearch);
  assert.throws(() => assertActionInput(input, { session_key: KEY, limit: 201 }), { code: "actions.input_invalid" });
  assert.throws(() => assertActionInput(sessionsActions.list.action.input_schema, { view: "project", limit: 101 }), { code: "actions.input_invalid" });
  assert.throws(() => assertActionInput(sessionsActions.list.action.input_schema, { view: "everything" }), { code: "actions.input_invalid" });
});

test("SRB-16: the permit is off until the person changes it, and the counts stay out unless asked for", () => {
  const schema = output(sessionsActions.projectAiReadSet);
  assert.ok(accepts(schema, permit));
  assert.ok(accepts(schema, { ...permit, allowed: true, revision: 1, decided_at: "2026-11-07T00:00:00Z", counts: { filed: 2, ai_readable: 1, reported: 1, blocked: [{ entry_id: "cursor", display_name: "Cursor", count: 1 }] } }));
  assert.equal(accepts(schema, { ...permit, counts: { filed: 3 } }), false);
  assertActionInput(sessionsActions.scopeRead.action.input_schema, { include_counts: true });
});

test("SRB-06: a cloud entry reached by a command reads through a cli connection of its program, never through whoever is logged in", () => {
  const copilot: ExternalToolEntry = externalTool("copilot-coding-agent");
  assert.deepEqual(externalSessionConnectionRoute(copilot), { via: "cli", program: "gh" });
  const reachedCloud = (EXTERNAL_TOOLS as readonly ExternalToolEntry[]).filter(tool => externalSessionConnectionRoute(tool)).map(tool => tool.id);
  assert.deepEqual(reachedCloud, ["copilot-coding-agent"], "a new cloud way in must be checked against this rule");
  const local: ExternalToolEntry = externalTool("codex");
  assert.equal(externalSessionConnectionRoute(local), null);
  const service = { via: "service", service_id: "devin", trust: "official" } as const;
  assert.deepEqual(externalSessionConnectionRoute({ ...copilot, sessions: { ...copilot.sessions, discover: service, list: service } }), { via: "service", service_id: "devin" });
});

test("SRB-06: a cloud source with no connection chosen has no location, and the scope offers the connections it may take and the service to connect", () => {
  const schema = output(sessionsActions.scopeRead);
  assert.ok(accepts(schema, scope));
  const [first, cloud] = scope.sources;
  assert.equal(cloud.location_key, null);
  assert.ok(accepts(schema, { ...scope, sources: [first, { ...cloud, connections: [] }] }), "not connected yet: no choice, and the service still named");
  const { connect_service_id: _service, ...unnamed } = cloud;
  assert.equal(accepts(schema, { ...scope, sources: [first, unnamed] }), false, "the Host always says, if only with null");
  assert.equal(accepts(schema, { ...scope, sources: [first, { ...cloud, connections: [{ connection_id: "Not An Id", display_name: "x", account_label: null }] }] }), false);
  assertActionInput(sessionsActions.scopeSet.action.input_schema, { sources: [{ entry_id: "copilot-coding-agent", connection_id: "external-0a1b", allowed: true, directories: { mode: "all" } }] });
});

test("SRB-14: a directory the person linked outranks a tool's binding: the session stays where the folder puts it and the other project is only a note", () => {
  const other = { project_id: "p2", display_name: "别的" };
  const schema = output(sessionsActions.list);
  assert.ok(accepts(schema, list([row({ state: "auto", project: PROJECT, evidence: { kind: "directory", path: "/work/app" }, tool_reported_other: { project: other, runtime_id: "codex" } })])));
  assert.equal(accepts(schema, list([row({ state: "manual", project: PROJECT, decided_at: "t", tool_reported_other: { project: other, runtime_id: "codex" } })])), false, "the person's decision has nothing to note");
  assert.equal(accepts(schema, list([row({ state: "unfiled", candidates: [], suggestion: null, tool_reported_other: { project: other, runtime_id: "codex" } })])), false);
  assert.equal(accepts(schema, list([row({ state: "auto", project: PROJECT, evidence: { kind: "runtime_binding", path: "/work/app" } })])), false, "a binding is not grounds for automatic");
});

test("SRB-14, SRB-15: a decision is one session's, made by the person, on a revision the row gives", () => {
  const input = sessionsActions.attributionSet.action.input_schema, base = { session_key: KEY };
  for (const decision of [{ kind: "project", project_id: "p1" }, { kind: "leave_unfiled" }, { kind: "clear" }]) assertActionInput(input, { ...base, decision });
  for (const decision of [{ kind: "project" }, { kind: "clear", project_id: "p1" }, { kind: "directory" }]) assert.throws(() => assertActionInput(input, { ...base, decision }), { code: "actions.input_invalid" }, JSON.stringify(decision));
  assert.deepEqual(assertActionInput(input, { ...base, decision: { kind: "project", project_id: "p1", actor_id: "a" } }), { ...base, decision: { kind: "project", project_id: "p1" } }, "who decides is never the input's");
  assert.deepEqual(assertActionInput(input, { session_key: KEY, decision: { kind: "clear" } }), { session_key: KEY, decision: { kind: "clear" } }, "Decision 70 / P1-05: single-user decision succeeds without expected_revision");
  const decided = row({ state: "manual", project: PROJECT, decided_at: "2026-11-07T00:00:00Z" });
  assert.ok(accepts(output(sessionsActions.attributionSet), { ...decided, attribution_revision: 3 }));
  const { attribution_revision: _revision, ...withoutRevision } = decided;
  assert.equal(accepts(output(sessionsActions.attributionSet), withoutRevision), false, "the person always gets the revision back");
});

test("SRB-15: suggestions are asked for in bounded batches and answer per session, failed ones included", () => {
  const input = sessionsActions.attributionSuggest.action.input_schema, key = (index: number) => `xs_${index.toString(16).padStart(32, "0")}`;
  assertActionInput(input, { session_keys: Array.from({ length: EXTERNAL_SESSION_SUGGEST_MAX_SESSIONS }, (_, index) => key(index)), retry: true });
  assert.throws(() => assertActionInput(input, { session_keys: Array.from({ length: EXTERNAL_SESSION_SUGGEST_MAX_SESSIONS + 1 }, (_, index) => key(index)) }), { code: "actions.input_invalid" });
  assert.throws(() => assertActionInput(input, { session_keys: [] }), { code: "actions.input_invalid" });
  assert.throws(() => assertActionInput(input, { session_keys: [KEY, KEY] }), { code: "actions.input_invalid" });
  const failed = { status: "failed", project: null, alternatives: [], reason: "", evidence: [], created_at: "2026-11-07T00:00:00Z" };
  assert.ok(accepts(output(sessionsActions.attributionSuggest), { suggestions: [{ session_key: KEY, suggestion: failed }] }));
  assert.equal(accepts(output(sessionsActions.attributionSuggest), { suggestions: [{ session_key: KEY, suggestion: { ...failed, status: "filed" } }] }), false);
  assert.ok(accepts(output(sessionsActions.attributionSuggest), { suggestions: [] }), "a key out of scope is left out, not told apart");
});

test("SRB-02, SRB-06: the search source is the person's: a declared source, title, directory and tool name only, found by session_key", () => {
  assert.ok(isSearchEntriesSource(sessionsActions.searchEntries.action));
  assert.equal(sessionsActions.searchEntries.action.scope, "home");
  assert.deepEqual([...sessionsActions.searchEntries.action.subject_kinds], [EXTERNAL_SESSION_SUBJECT_KIND]);
  assert.deepEqual([...sessionsActions.subject.action.subject_kinds], [EXTERNAL_SESSION_SUBJECT_KIND]);
  assert.deepEqual([...sessionsActions.subject.action.permissions], ["sessions:read"], "opening a result reads no text");
  const entry = externalSessionSearchEntry(row({ state: "unfiled", candidates: [], suggestion: null }));
  assert.ok(accepts(SEARCH_ENTRY_SCHEMA, entry));
  assert.deepEqual(entry.subject, { kind: EXTERNAL_SESSION_SUBJECT_KIND, id: KEY });
  assert.equal(entry.content, "summary");
  assert.equal(entry.title, "改登录页");
  assert.equal(entry.summary, "Codex /work/app");
  assert.deepEqual(entry.open, { surface: "sessions", id: KEY });
  assert.doesNotMatch(JSON.stringify(entry), /0190-abc|local:|location_key|native_id/u);
  const untitled = externalSessionSearchEntry({ ...row(null), title: null, directory: null });
  assert.equal(untitled.title, "Codex");
  assert.equal(untitled.summary, "Codex");
  assert.notEqual(untitled.revision, entry.revision, "a change to what is indexed changes the revision");
  // A title of only spaces or control characters is no title either: the tool's name stands in, never an empty title.
  for (const title of ["  ", "\u0001\t\u0007"]) {
    const blank = externalSessionSearchEntry({ ...row(null), title });
    assert.equal(blank.title, "Codex", JSON.stringify(title));
    assert.ok(accepts(SEARCH_ENTRY_SCHEMA, blank), JSON.stringify(title));
  }
});

test("SRB-02, SRB-06: a tool's own search names a source, not a path, and only the person's whole rows come back", () => {
  const input = sessionsActions.toolSearch.action.input_schema, base = { entry_id: "droid", location_key: "local:default" };
  for (const query of ["登录页", "a-b", "  词", "词".repeat(201) + "句尾"]) {
    assert.deepEqual(assertActionInput(input, { ...base, query }), { ...base, query });
  }
  for (const query of ["-rf", "--dangerously-skip", "  -x", "   "]) assert.throws(() => assertActionInput(input, { ...base, query }), { code: "actions.input_invalid" }, query);
  assert.throws(() => assertActionInput(input, { ...base, location_key: "/Users/me/.codex", query: "词" }), { code: "actions.input_invalid" });
  assert.deepEqual(assertActionInput(input, { ...base, native_id: "0190-abc", query: "词" }), { ...base, query: "词" }, "a native id is dropped (W1-b)");
  const schema = output(sessionsActions.toolSearch), found = row({ state: "unfiled", candidates: [], suggestion: null });
  assert.ok(accepts(schema, { sessions: [found], skipped_count: 3, trust: "untrusted" }));
  assert.ok(accepts(schema, { sessions: [], skipped_count: 3, trust: "untrusted" }), "everything out of scope is a count");
  const { identity: _identity, ...summary } = found;
  assert.equal(accepts(schema, { sessions: [summary], skipped_count: 0, trust: "untrusted" }), false);
  assert.equal(accepts(schema, { sessions: [], trust: "untrusted" }), false, "what was left out is always said");
});

test("SRB-13: the refusals are distinct codes of the sessions owner, none of them an empty list", () => {
  const raised = Object.entries(sessionsErrors).map(([reason, raise]) => { const error = raise("x", { key: "" }); return [reason, error.code, error.kind]; });
  assert.deepEqual(raised, [
    ["not_found", "sessions.not_found", "not_found"], ["not_allowed", "sessions.not_allowed", "forbidden"], ["scope_changed", "sessions.scope_changed", "forbidden"],
    ["project_ai_read_off", "sessions.project_ai_read_off", "forbidden"], ["scope_conflict", "sessions.scope_conflict", "conflict"], ["needs_login", "sessions.needs_login", "unavailable"],
    ["version_unreadable", "sessions.version_unreadable", "unavailable"], ["file_too_large", "sessions.file_too_large", "too_large"],
    ["read_failed", "sessions.read_failed", "upstream"], ["source_unsupported", "sessions.source_unsupported", "unavailable"],
    ["project_required", "sessions.project_required", "invalid"], ["project_unavailable", "sessions.project_unavailable", "invalid"],
    ["cursor_invalid", "sessions.cursor_invalid", "invalid"], ["too_many_groups", "sessions.too_many_groups", "too_large"],
    ["material_too_large", "sessions.material_too_large", "too_large"], ["open_elsewhere", "sessions.open_elsewhere", "conflict"],
    ["control_unavailable", "sessions.control_unavailable", "unavailable"], ["control_changed", "sessions.control_changed", "conflict"], ["handoff_unprepared", "sessions.handoff_unprepared", "unavailable"], ["board_unavailable", "sessions.board_unavailable", "unavailable"],
  ]);
  const { details } = sessionsErrors.project_ai_read_off("这个项目的 AI 读取许可关着", { key: "" }, { next_step: "open_project_ai_read" });
  assert.deepEqual(details, { next_step: "open_project_ai_read" });
});
