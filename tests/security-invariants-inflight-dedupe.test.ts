// S-inflight-dedupe (C-09 / C-11): concurrent callers sharing an in-flight Promise verify authority and AbortSignal
// per caller, isolate single-caller cancellation/revocation from companions, and abort the underlying operation only
// when every waiting caller has cancelled (ref-counted cancellation).
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PluginRuntime, type PluginOwners } from "@molis-ai/molis-work-plugin-runtime";
import { createMcpResidentStarter } from "@molis-ai/molis-work-app-local-host";
import { runRefreshAction } from "@molis-ai/molis-work-app-local-host/testing";

test("C-09 C-11 S-inflight-dedupe: runRefreshAction isolates revoked and aborted callers and aborts shared invoke only when all waiters abort", async () => {
  const lifetime = new AbortController();
  const firstGate = Promise.withResolvers<string>();
  const followGate = Promise.withResolvers<string>();
  const allCancelLead = Promise.withResolvers<string>();
  const allCancelFollow = Promise.withResolvers<string>();
  const wave2SignalReady = Promise.withResolvers<AbortSignal>();
  let invokes = 0;
  const followStarted = Promise.withResolvers<AbortSignal>();
  const invoke = async (req: { signal: AbortSignal }) => {
    invokes += 1;
    if (invokes === 1) return firstGate.promise;
    if (invokes === 2) {
      followStarted.resolve(req.signal);
      return followGate.promise;
    }
    if (invokes === 3) return allCancelLead.promise;
    wave2SignalReady.resolve(req.signal);
    return allCancelFollow.promise;
  };
  const baseReq = {
    reference: { capability_id: "demo.refresh", provider_id: "demo" },
    project_id: "p1",
    input: { trigger: "manual" as const, topics: ["home"] },
    beforeEffect: async () => undefined,
    assertCurrent: () => undefined,
    beforeBackgroundEffect: async () => undefined,
  };

  // Wave 1: caller A aborts and a revoked caller fails beforeEffect, while caller B still completes the shared refresh.
  const lead = runRefreshAction(lifetime.signal, { ...baseReq, signal: new AbortController().signal }, invoke);
  const abortA = new AbortController();
  const abortB = new AbortController();
  const callA = runRefreshAction(lifetime.signal, { ...baseReq, signal: abortA.signal }, invoke);
  const callB = runRefreshAction(lifetime.signal, { ...baseReq, signal: abortB.signal }, invoke);
  const revokedCall = runRefreshAction(lifetime.signal, {
    ...baseReq,
    signal: new AbortController().signal,
    beforeEffect: async () => { throw new ActionError("actions.forbidden", "revoked", { text_key: "" }); },
  }, invoke);
  firstGate.resolve("lead-data");
  assert.equal(await lead, "lead-data");
  await assert.rejects(revokedCall, { code: "actions.forbidden" });
  const followSignal = await followStarted.promise;
  abortA.abort(new Error("caller A left"));
  await assert.rejects(callA, /caller A left/);
  assert.equal(followSignal.aborted, false, "aborting caller A must not abort shared in-flight call while caller B waits");
  followGate.resolve("fresh-data");
  assert.equal(await callB, "fresh-data");
  assert.equal(invokes, 2, "callers A and B shared one merged follow-up invoke");

  // Wave 2: when EVERY waiting caller in the merged batch aborts, the shared signal aborts (ref-counted cancellation).
  const lead2 = runRefreshAction(lifetime.signal, { ...baseReq, signal: new AbortController().signal }, invoke);
  const abortC = new AbortController();
  const abortD = new AbortController();
  const callC = runRefreshAction(lifetime.signal, { ...baseReq, signal: abortC.signal }, invoke);
  const callD = runRefreshAction(lifetime.signal, { ...baseReq, signal: abortD.signal }, invoke);
  allCancelLead.resolve("lead-2");
  assert.equal(await lead2, "lead-2");
  const wave2Signal = await wave2SignalReady.promise;
  abortC.abort(new Error("caller C left"));
  await assert.rejects(callC, /caller C left/);
  assert.equal(wave2Signal.aborted, false, "shared signal stays alive while caller D still waits");
  abortD.abort(new Error("caller D left"));
  await assert.rejects(callD, /caller D left/);
  assert.equal(wave2Signal.aborted, true, "shared signal aborts once all waiting callers cancel");
  allCancelFollow.resolve("late-ignored");
});

test("C-09 merged refresh dispatches only subjects with live callers", async t => {
  for (const withdrawal of ["before input", "before effect", "before result"] as const) {
    const leadGate = Promise.withResolvers<void>(), dispatch = Promise.withResolvers<void>();
    const merged = Promise.withResolvers<void>();
    const effects: unknown[] = [];
    let withdrawn = false;
    const request = (id: string) => ({
      reference: { capability_id: "demo.refresh", provider_id: "demo" }, project_id: "p1", signal: t.signal,
      input: { trigger: "manual", topics: ["home"], subjects: [{ kind: "row", id }] },
      beforeEffect: async () => {
        if (id === "withdrawn" && withdrawn) throw new ActionError("actions.forbidden", "withdrawn", { text_key: "" });
      }, assertCurrent() {}, async beforeBackgroundEffect() {},
    });
    const lead = runRefreshAction(t.signal, request("lead"), () => leadGate.promise);
    const invoke: Parameters<typeof runRefreshAction>[2] = async req => {
      const captured = withdrawal === "before input" ? undefined : req.input;
      merged.resolve(); await dispatch.promise;
      if (withdrawal === "before result") return captured;
      await req.beforeEffect();
      effects.push(captured ?? req.input);
    };
    const refused = runRefreshAction(t.signal, request("withdrawn"), invoke);
    const kept = runRefreshAction(t.signal, request("kept"), invoke);
    leadGate.resolve(); await lead; await merged.promise;
    withdrawn = true; dispatch.resolve();
    await assert.rejects(refused, { code: "actions.forbidden" });
    if (withdrawal !== "before input") {
      await assert.rejects(kept, { code: "actions.forbidden" });
      assert.deepEqual(effects, []);
    } else {
      await kept;
      assert.deepEqual(effects, [request("kept").input]);
    }
  }
});

test("C-09 C-11 S-inflight-dedupe: PluginRuntime.start isolates a caller whose beforeEffect fails without cancelling a concurrent authorized caller", async () => {
  const manifest: PluginManifest = {
    plugin_uuid: "11111111-1111-4111-8111-111111111111",
    name: "Dedupe Start Sample",
    publisher: { publisher_id: "local" },
    entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
    permissions: [],
    capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [] },
    ui: { contributions: [] },
  };
  const startGate = Promise.withResolvers<void>();
  let starts = 0;
  const def: PluginDefinition = {
    manifest,
    async start() {
      starts += 1;
      await startGate.promise;
      return { actions: [] };
    },
  };
  const noOwners: PluginOwners = {
    ids: new Set(),
    preinstalled: { has: () => false, matches: () => false },
    ruleKeyOwners: () => new Map(),
    textPrefixOwners: () => new Map(),
  };
  const runtime = new PluginRuntime(undefined, undefined, { owners: noOwners });
  const { install } = runtime.install({ definition: def, deployment: "local", grants: [] });
  let aRevoked = false;
  const startA = runtime.start(install.install_id, {
    beforeEffect: async () => { if (aRevoked) throw new ActionError("actions.cancelled", "A cancelled", { text_key: "" }); },
  });
  const startB = runtime.start(install.install_id, { beforeEffect: async () => undefined });
  aRevoked = true;
  startGate.resolve();
  await assert.rejects(startA, { code: "actions.cancelled" });
  await startB;
  assert.equal(runtime.get(install.install_id).state, "running");
  assert.equal(starts, 1, "concurrent callers shared one plugin start");
  await runtime.stop(install.install_id);
});

test("C-09 C-11 S-inflight-dedupe: createMcpResidentStarter deduplicates concurrent probes, survives single-caller abort, aborts shared attempt only when all waiters cancel, and refuses pre-cancelled or closed callers", async t => {
  const home = await mkdtemp(join(tmpdir(), "mcp-inflight-dedupe-"));
  const token = randomBytes(32).toString("base64url");
  await mkdir(join(home, "config"), { recursive: true });
  await writeFile(join(home, "config/web-control-token"), token);

  let probeCount = 0;
  let heldResponses: Array<{ request: IncomingMessage; response: ServerResponse; challenge: string }> = [];
  let abortedObserved = Promise.withResolvers<void>();
  let probeArrived = Promise.withResolvers<void>();
  const respondReady = (entry: { response: ServerResponse; challenge: string }) => {
    const body = JSON.stringify({ status: "ok", desktop_tui: true });
    const proof = createHmac("sha256", token).update(`${entry.challenge}\n${body}`).digest("base64url");
    entry.response.writeHead(200, { "content-length": Buffer.byteLength(body), "x-molis-work-proof": proof });
    entry.response.end(body);
  };

  const server = createServer((request, response) => {
    probeCount += 1;
    const challenge = new URL(request.url ?? "/", "http://127.0.0.1").searchParams.get("challenge") ?? "";
    const entry = { request, response, challenge };
    heldResponses.push(entry);
    request.on("close", () => {
      if (!response.writableEnded) abortedObserved.resolve();
    });
    probeArrived.resolve();
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  const starter = createMcpResidentStarter();
  t.after(async () => {
    starter.close();
    const closed = new Promise<void>(resolve => server.close(() => resolve()));
    server.closeAllConnections();
    await closed;
    await rm(home, { recursive: true, force: true });
  });

  // 1. Pre-cancelled caller refuses immediately without issuing a probe.
  const preCancelled = new AbortController();
  preCancelled.abort(new Error("already gone"));
  await assert.rejects(starter.ensure(home, origin, preCancelled.signal), /already gone/);
  assert.equal(probeCount, 0);

  // 2. Concurrent callers A and B share one in-flight probe; A cancelling does not abort B.
  const abortA = new AbortController();
  const abortB = new AbortController();
  const callA = starter.ensure(home, origin, abortA.signal);
  const callB = starter.ensure(home, origin, abortB.signal);
  await probeArrived.promise;
  assert.equal(probeCount, 1, "concurrent ensure calls deduplicated to one probe");
  abortA.abort(new Error("waiter A cancelled"));
  await assert.rejects(callA, /waiter A cancelled/);
  assert.equal(heldResponses[0]!.request.destroyed, false, "shared probe remains live while waiter B waits");
  respondReady(heldResponses.shift()!);
  await callB;

  // 3. When ALL waiting callers cancel, the shared in-flight attempt aborts and clears so a fresh caller can succeed.
  probeArrived = Promise.withResolvers<void>();
  abortedObserved = Promise.withResolvers<void>();
  const abortC = new AbortController();
  const abortD = new AbortController();
  const callC = starter.ensure(home, origin, abortC.signal);
  const callD = starter.ensure(home, origin, abortD.signal);
  await probeArrived.promise;
  assert.equal(probeCount, 2);
  abortC.abort(new Error("waiter C cancelled"));
  await assert.rejects(callC, /waiter C cancelled/);
  abortD.abort(new Error("waiter D cancelled"));
  await assert.rejects(callD, /waiter D cancelled/);
  await abortedObserved.promise;
  heldResponses = [];

  // Fresh caller after full cancellation starts a new probe and resolves cleanly.
  probeArrived = Promise.withResolvers<void>();
  const callE = starter.ensure(home, origin, t.signal);
  await probeArrived.promise;
  assert.equal(probeCount, 3);
  respondReady(heldResponses.shift()!);
  await callE;

  // 4. Closed starter refuses subsequent callers immediately before probing.
  starter.close();
  await assert.rejects(starter.ensure(home, origin, t.signal), { code: "actions.cancelled" });
  assert.equal(probeCount, 3);
});
