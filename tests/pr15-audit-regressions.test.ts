import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import test from "node:test";
import { ActionError, defineBackgroundTasksAction, LOCAL_PERSON_ACTOR_ID, type ActionClient, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { answerablePhase } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { readBackgroundTasks } from "@molis-ai/molis-work-service-mainline";
import { WorkDelegationStore } from "@molis-ai/molis-work-service-agent-host";
import type { WorkDelegationStorage } from "@molis-ai/molis-work-service-agent-host/testing";
import { directoriesIdle } from "../horizontal/agent-host/dist/adapters/prologue-node-port.js";
import { createPrologueCompactor } from "../horizontal/agent-host/dist/adapters/prologue-round-lifecycle.js";
import { bindPluginRecovery } from "../horizontal/agent-host/dist/adapters/prologue-plugin-operations.js";
import { restorePrologueRun } from "../horizontal/agent-host/dist/adapters/prologue-run-store.js";
import { modelReceipts } from "../horizontal/agent-host/dist/adapters/prologue-round-setup.js";
import { conversationPort } from "../horizontal/agent-host/dist/adapters/prologue-recovery.js";
import { originalRunEvents } from "../horizontal/agent-host/dist/adapters/prologue-model-switch.js";
import { guardConnectorMcpFetch, trackMcpDispatch } from "@molis-ai/molis-work-service-connectors/testing";

test("a round whose every change waits for the person holds a folder unless it only waits for their answer: a change asked for, approved or being written still does", async () => {
  const dir = "/tmp/project", session = "talk", run = "run-2", reviewed = { directory: { canonical_path: dir }, directories: { review_each_change: true } };
  const attempts = [{ run_id: "run-1", frozen: { execution: "operate" } }, { run_id: run, frozen: { execution: "operate", ...reviewed } }], effect = { kind: "effect", id: "e", revision: 1 };
  let waits: object[] = [], state = "authorized", items = [{ kind: "run", id: run, origin: { session } }];
  const { assertDirectoriesIdle } = directoriesIdle({ listOpenWork: async () => ({ items, unavailable: [] }), subagents: { list: () => [] },
    effects: { pendings: { readByOrigin: async () => waits }, get: () => ({ state }) } } as never, { read: async () => ({ ref: { id: session }, title: "Talk", attempts }) } as never);
  const busy = () => assert.rejects(assertDirectoriesIdle([dir]), { code: "agent.directory_busy", text_key: "workbench.prologue.error.folder-busy" });
  const question = { kind: "questionnaire", state: "open" }, change = (state: string) => ({ kind: "effect-approval", state, effectRef: effect });
  await busy(); // still thinking: it may ask for a change at any moment
  waits = [question]; await assertDirectoriesIdle([dir]);
  items = [...items, { kind: "pending", id: "q", origin: { session, run } } as never]; await assertDirectoriesIdle([dir]);
  waits = [question, change("open")]; await busy();
  for (state of ["authorized", "dispatching"]) { waits = [question, change("settled")]; await busy(); }
  state = "completed"; await assertDirectoriesIdle([dir]);
  Object.assign(attempts[1]!.frozen, { directories: {} }); await busy(); // a round that writes without asking
});

test("P1-14: assertDirectoriesIdle resolves unindexed read-only subagents via parent session and tracks compaction runs", async () => {
  const dirA = "/tmp/project-a", dirB = "/tmp/project-b";
  const indexRows = new Map<string, { ref: { id: string }; title: string; attempts: Array<{ run_id: string; frozen: { execution: string; directory?: { canonical_path: string } } }> }>([
    ["parent-b", { ref: { id: "parent-b" }, title: "Project B", attempts: [{ run_id: "run-b", frozen: { execution: "operate", directory: { canonical_path: dirB } } }] }],
  ]);
  let openItems: Array<{ kind: string; id: string; origin: { session?: string; run?: string } }> = [
    { kind: "run", id: "child-run-b", origin: { session: "child-b", run: "child-run-b" } },
  ];
  const runtime = {
    listOpenWork: async () => ({ items: openItems, unavailable: [] }),
    subagents: { list: () => [{ session: { id: "child-b" }, parentSession: { id: "parent-b" } }] },
  };
  const { assertDirectoriesIdle, trackTextRun } = directoriesIdle(runtime as never, { read: async (id: string) => indexRows.get(id) } as never);

  // Project B's read-only child must NOT block Project A.
  await assertDirectoriesIdle([dirA]);
  // Project B itself remains conservatively blocked.
  await assert.rejects(assertDirectoriesIdle([dirB]), { code: "agent.directory_busy", text_key: "workbench.prologue.error.folder-busy" });
  // Truly unindexed session with no parent still fails closed.
  openItems = [{ kind: "run", id: "orphan-run", origin: { session: "orphan", run: "orphan-run" } }];
  await assert.rejects(assertDirectoriesIdle([dirA]), { code: "agent.directory_busy", text_key: "workbench.prologue.error.folder-unknown" });

  // Compaction ephemeral session run is tracked while live and released on terminal event.
  const listeners = new Set<(event: { type: string }) => void>();
  const subscribed = Promise.withResolvers<void>();
  const emit = (event: { type: string; text?: string }) => { for (const fn of [...listeners]) fn(event); };
  const compactor = createPrologueCompactor({
    runtime: {
      sessions: {
        create: async () => ({
          ref: { kind: "session", id: "compact-1", revision: 1 },
          startRun: async () => ({
            ref: { kind: "run", id: "compact-run-1", revision: 1 },
            state: "running",
            subscribe: (fn: (event: { type: string }) => void) => {
              listeners.add(fn);
              if (listeners.size >= 2) subscribed.resolve();
              return () => { listeners.delete(fn); };
            },
            cancel: async () => {},
          }),
        }),
      },
    } as never,
    connection: { current: { protocol: "openai-compatible", endpoint: "https://example.invalid", model: "fixture" } },
    prompt: "Summarize",
    trackTextRun,
  });
  openItems = [{ kind: "run", id: "compact-run-1", origin: { session: "compact-1", run: "compact-run-1" } }];
  const summarizing = compactor({
    older: [{ role: "user", text: "hello" }],
    signal: new AbortController().signal,
    maxSummaryBytes: 1024,
    reportUsage: () => {},
  } as never);
  await subscribed.promise;
  // While compaction run is live, assertDirectoriesIdle recognizes it as a tracked text run.
  await assertDirectoriesIdle([dirA]);
  assert.ok(listeners.size >= 2);
  emit({ type: "text-delta", text: "summary" });
  emit({ type: "completed" });
  assert.equal(await summarizing, "summary");
  // After terminal event, the exemption is gone.
  await assert.rejects(assertDirectoriesIdle([dirA]), { code: "agent.directory_busy", text_key: "workbench.prologue.error.folder-unknown" });
});

test("P1-15 AP-P1-04: bindPluginRecovery runs secondary observe and assertCurrent before saving or reconciling", async () => {
  const order: string[] = [];
  let handler!: { inspect: unknown; resolve: (input: Record<string, unknown>, observe: () => Promise<Record<string, unknown>>, control: { beforeEffect(): void; assertCurrent(): void }) => Promise<unknown> };
  const effect = { ref: { kind: "effect", id: "eff-1", revision: 1 }, state: "reconcile-required", proposal: { inputFingerprint: "fp-1" } };
  const receipt = { status: "approved", effect_uncertain: true };
  let observations = 0;
  let revoked = false;
  bindPluginRecovery({
    runtime: {
      effects: {
        get: () => effect,
        inspectDispatch: async () => ({ state: "unknown" }),
        readRecovery: async () => ({ unavailable: [] }),
        reconcile: async () => { order.push("reconcile"); },
      },
    } as never,
    queue: {
      receipt: () => receipt,
      registerRecoveryHandler: (_id: string, value: typeof handler) => { handler = value; },
    } as never,
    saveReconciliation: async () => { order.push("save"); },
    undoReconciliation: async () => {}, saveAcknowledgement: async () => {},
    live: new Set(),
    recovering: new Set(),
    track: p => p,
    closed: () => false,
    settle: async () => { order.push("settle"); },
  }, effect as never, {
    review_id: "r1",
    plugin_id: "p1",
    operation: { kind: "index-write", workspace_id: "ws-1", reconcile_action: { capability_id: "git.observe" } },
  } as never);

  const changedObserve = async () => {
    order.push(`observe-${++observations}`);
    return observations === 2
      ? { revision: "rev-2", observed_at: "2026-01-01T00:00:00Z", files: [], matches_before: false, matches_after: true }
      : { revision: "rev-1", observed_at: "2026-01-01T00:00:00Z", files: [], matches_before: true, matches_after: false };
  };
  await assert.rejects(
    handler.resolve({ action: "not-happened", actor_id: "person", revision: "rev-1" }, changedObserve, { beforeEffect() {}, assertCurrent() {} }),
    { code: "agent.recovery_refused", text_key: "workbench.prologue.error.evidence-unsaved" },
  );
  assert.deepEqual(order, ["observe-1", "observe-2"], "changed secondary observe must abort before saveReconciliation or reconcile");

  order.length = 0;
  observations = 0;
  const stableObserve = async () => {
    order.push(`observe-${++observations}`);
    return { revision: "rev-1", observed_at: "2026-01-01T00:00:00Z", files: [], matches_before: true, matches_after: false };
  };
  const control = {
    beforeEffect() {},
    assertCurrent() {
      order.push("assertCurrent");
      if (revoked) throw new Error("authority revoked");
    },
  };
  await assert.rejects(
    handler.resolve({ action: "not-happened", actor_id: "person", revision: "rev-1" }, async () => {
      const value = await stableObserve();
      if (observations === 2) revoked = true;
      return value;
    }, control),
    /authority revoked/,
  );
  assert.deepEqual(order, ["assertCurrent", "observe-1", "observe-2", "assertCurrent"], "revoked control must block saveReconciliation and reconcile");
});

test("P1-15 S2C-09: parked pure Q&A stays awaiting-input while uncertain writes stay reconcile-required", () => {
  assert.equal(answerablePhase({}), "awaiting-input");
  assert.equal(answerablePhase({ parked: true }), "awaiting-input");
  const base = {
    ref: { session_id: "s1", run_id: "r1" },
    frozen: { role_id: "assistant", execution: "read-only" as const, model_id: "m1", prompts: [], skills: [], mcp_tools: [], host_tools: [], text_materials: [], budget: null },
    started_at: "2026-01-01T00:00:00Z",
    task: "ask",
    events: [{ type: "awaiting-input", pendingRef: { id: "p1", revision: 1 }, kind: "text", why: "Which one?" }] as never[],
  };
  assert.equal(restorePrologueRun({ ...base, parked: true }).phase, "awaiting-input");
  assert.equal(restorePrologueRun({ ...base, parked: true, uncertain_effect: true }).phase, "reconcile-required");
  assert.equal(restorePrologueRun(base).phase, "reconcile-required");
  // Ended for the runtime, its times not saved any more as the app closed: it is over all the same, and only what became of its write is open.
  const { phase, endedAt } = restorePrologueRun({ ...base, terminal: true, uncertain_effect: true });
  assert.deepEqual([phase, endedAt], ["reconcile-required", base.started_at]);
});

test("P1-15 HS-P1-02: pre-send SSRF refusal on MCP POST keeps dispatch unmarked and avoids actions.outcome_unknown", async () => {
  let dispatched = 0;
  const dispatch = trackMcpDispatch(() => { dispatched++; });
  const operation = { dispatch };
  const mcpFetch = guardConnectorMcpFetch(
    { transport: "http", serviceId: "custom-mcp", endpoint: "https://mcp.example.com/rpc", mode: "read-write" } as never,
    { server: { loopback: false } } as never,
    () => {},
    () => operation,
    false,
    (_host, cb) => cb(null, [{ address: "169.254.169.254", family: 4 }]),
  );
  await assert.rejects(
    mcpFetch("https://mcp.example.com/rpc", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "write", arguments: {} } }),
    }),
    { code: "connector.mcp.configuration" },
  );
  assert.equal(dispatched, 0);
  assert.equal(dispatch.dispatched(), false);
});

test("P1-16: readBackgroundTasks reports reviews.read failures in issues and preserves caller abort", async () => {
  const def = defineBackgroundTasksAction("held.tasks", ["job"], "Held tasks", ["job:read"]);
  const source = { provider_id: "plugin:held", capability_id: def.capability_id };
  const view = { ...def, provider: { provider_id: "plugin:held", title: "Held", kind: "plugin" }, availability: { available: true } } as never;
  const client: ActionClient = {
    discover: async () => [view],
    invoke: async () => ({
      source: { surface: "held", title: "Held", icon: "list" },
      tasks: [{
        subject: { kind: "job", id: "j1" }, title: "Job 1", state: "approval", details: [], waiting: true,
        updated_at: "2026-01-01T00:00:00Z", executor: { kind: "plugin", label: "Held" }, serves: [], scope: "project",
        commands: [], decisions: [], open: null,
        held_reviews: { session_id: "s1", ids: ["rev-1"], ask: "approve?" },
      }],
    }),
  } as never;
  const caller: ActionCallContext = {
    actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: "p1", permissions: ["job:read"],
  };
  const failed = await readBackgroundTasks(caller, client, [view], {
    open: async () => new Map(),
    read: async () => { throw new ActionError("agent.review_unreadable", "queue unreadable", { text_key: "" }); },
    decide: async () => { throw new Error("unused"); },
  });
  assert.deepEqual(failed.issues, [{ source, title: def.action.title, code: "agent.review_unreadable" }]);
  assert.deepEqual(failed.tasks[0]?.decisions, []);

  const ac = new AbortController();
  await assert.rejects(
    readBackgroundTasks({ ...caller, signal: ac.signal }, client, [view], {
      open: async () => new Map(),
      read: async () => { ac.abort(new Error("cancelled read")); throw new Error("ignored"); },
      decide: async () => { throw new Error("unused"); },
    }),
    /cancelled read/,
  );
});

test("P2-10 & G-06: conversation continue forwards acknowledgeUnknown, modelReceipts cleans up on abort, delegation requires permissions, originalRunEvents delegates", async () => {
  // 1. conversationPort.continue wires acknowledgeUnknown + saves handoff_effects
  const saved = new Map<string, Record<string, unknown>>([
    ["s-old", { schema: 1, ref: { kind: "session", id: "s-old", revision: 1 }, title: "Chat", owner: { project_id: "p1" }, attempts: [] }],
  ]);
  const received: Array<Record<string, unknown>> = [];
  const port = conversationPort({
    network: { setConversation: async () => {} } as never,
    runtime: {
      sessions: { open: async () => ({ state: "active" }) },
      effects: { inspectDispatch: async () => ({ fingerprint: "raw-fp" }) },
      handoffSession: async (args: Record<string, unknown>) => {
        received.push(args);
        return { sessionSuccessor: { kind: "session", id: "s-new", revision: 1 }, checkFirst: [{ effect: { id: "eff-9" } }] };
      },
    } as never,
    index: {
      read: async (id: string) => saved.get(id),
      save: async (entry: Record<string, unknown>) => { saved.set((entry.ref as { id: string }).id, entry); },
      update: async (id: string, fn: (entry: Record<string, unknown>) => void) => { fn(saved.get(id)!); },
    } as never,
    state: { sessions: new Map() } as never,
    conversationBoards: { open: async () => {}, moved: async () => {} } as never,
    effects: {} as never,
  });
  const { createHash } = await import("node:crypto");
  const revision = createHash("sha256").update("raw-fp").digest("hex");
  const next = await port.continue({ runtime_id: "prologue", session_id: "s-old" }, [{ effect_id: "eff-9", run_id: "r1", call_id: "c1", summary: "write", revision }]);
  assert.equal(next.session_id, "s-new");
  assert.deepEqual(received[0]?.acknowledgeUnknown, [{ run: { kind: "run", id: "r1", revision: 1 }, effect: { kind: "effect", id: "eff-9", revision: 1 }, dispatchFingerprint: "raw-fp" }]);
  assert.deepEqual(saved.get("s-new")?.handoff_effects, ["eff-9"]);

  // 2. modelReceipts removes pending listener when cleanupSignal aborts
  const modelRequests: Parameters<typeof modelReceipts>[0]["modelRequests"] = new Set();
  const cleanup = new AbortController();
  modelReceipts({ modelRequests }, "s-1", () => {}, undefined, undefined, cleanup.signal)("call-never-observed");
  assert.equal(modelRequests.size, 1);
  cleanup.abort();
  assert.equal(modelRequests.size, 0);

  // 3. WorkDelegationStore rejects construction without UnifiedPermissionService
  const storage: WorkDelegationStorage = { read: async () => undefined, compareAndSet: async () => {}, list: async () => [] };
  assert.throws(() => new (WorkDelegationStore as unknown as new (s: WorkDelegationStorage) => WorkDelegationStore)(storage), /requires UnifiedPermissionService/);

  // 4. G-06 originalRunEvents delegates to readSdkRunEvents (terminal replay + non-terminal progress fallback)
  const calls: string[] = [];
  const fakeSession = {
    terminalRuns: async () => [{ kind: "run", id: "r-done", revision: 2 }],
    replay: async (ref: { id: string; revision: number }) => { calls.push(`replay:${ref.id}:${ref.revision}`); return [{ type: "completed" }]; },
    readRunProgress: async (ref: { id: string; revision: number }) => { calls.push(`progress:${ref.id}:${ref.revision}`); throw Object.assign(new Error("sealed"), { code: "RUN_NOT_REPLAYABLE" }); },
  };
  await originalRunEvents(fakeSession as never, { kind: "run", id: "r-done", revision: 1 });
  await originalRunEvents(fakeSession as never, { kind: "run", id: "r-live", revision: 3 });
  assert.deepEqual(calls, ["replay:r-done:2", "progress:r-live:3", "replay:r-live:3"]);
});
