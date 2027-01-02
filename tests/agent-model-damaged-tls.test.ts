import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { MANAGED_CREDENTIAL_REF } from "@molis-ai/molis-work-contracts/services/models";
import type { AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
import { damagedTlsModel, type Damage } from "./fixtures/damaged-tls-model.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

/** One round against a model service whose connection is damaged as `damage` says, and how many times the request went out. */
async function round(t: TestContext, damage: readonly Damage[], credential = "fixture") {
  const home = await mkdtemp(join(tmpdir(), "model-tls-")), answer = await cogniaModelResponse("Ready").text();
  t.after(() => rm(home, { recursive: true, force: true }));
  const service = await damagedTlsModel(t, damage, response => { response.writeHead(200, { "content-type": "text/event-stream" }); response.end(answer); });
  const trusted = process.env.SSL_CERT_FILE;
  process.env.SSL_CERT_FILE = service.caFile;
  t.after(() => { if (trusted === undefined) delete process.env.SSL_CERT_FILE; else process.env.SSL_CERT_FILE = trusted; });
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards,
    app: { appId: "185e0e91-4a73-48ba-8cff-af333d4446fe", appVersion: "1.0.0" }, storageRoot: join(home, "runtime"),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: service.endpoint, model: "fixture", credential_ref: credential }),
    resolveCredential: () => "fixture-only" });
  t.after(() => adapter.close());
  const owner = { project_id: "board", plugin_id: "fixture", install_id: "install", actor_id: "owner", directory: { canonical_path: home, realpath_verified: true } };
  const handle = await adapter.start({ ...owner, session: await adapter.createSession({ ...owner, title: "Damaged connection" }), role_id: "reader", task: "Read the note",
    role: { role_id: "reader", execution: "read-only", prompts: [], host_tools: [] } });
  const ended = Promise.withResolvers<AgentRunView>();
  const off = adapter.observe(handle.ref, view => { if (["completed", "failed", "stopped", "cancelled"].includes(view.phase) && view.ended_at) ended.resolve(view); });
  const end = await ended.promise;
  off();
  return { phase: end.phase, failure: end.model_failure, sent: service.connections, said: end.turns.some(turn => turn.kind === "assistant" && turn.text === "Ready") };
}

for (const [what, name] of [["reset", "reset"], ["answer", "damaged on the way back"], ["request", "damaged on the way there"]] as const) {
  test(`a connection ${name} before any answer: the same request is sent once more and the round goes on`, { timeout: 60_000 }, async t => {
    assert.deepEqual(await round(t, [what]), { phase: "completed", failure: undefined, sent: 2, said: true });
  });
  test(`a connection ${name} every time: two sends and no more`, { timeout: 60_000 }, async t => {
    assert.deepEqual(await round(t, [what, what, what]), { phase: "failed", failure: "unreachable", sent: 2, said: false });
  });
  test(`a connection ${name} on a call of the Molis gateway: never sent again, since it may have been billed`, { timeout: 60_000 }, async t => {
    assert.deepEqual(await round(t, [what, what], MANAGED_CREDENTIAL_REF), { phase: "failed", failure: "unreachable", sent: 1, said: false });
  });
}
