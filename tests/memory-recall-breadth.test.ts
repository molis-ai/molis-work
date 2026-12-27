import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openAccess } from "./fixtures/memory-service-home.js";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostTextGeneration } from "@molis-ai/molis-work-service-models";
import { memoryRuntimePolicy, prologueMemoryBackend, type MemoryRuntimePolicyOwner } from "@molis-ai/molis-work-app-local-host/testing";
import { createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { bindableSpaces, defaultPrefs, MemoryService, openMemoryLedger, switchesOf } from "@molis-ai/molis-work-service-memory";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { modelMemorySelection } from "../apps/local-host/dist/memory/memory-upkeep.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
import { untilSetup } from "./fixtures/connector-assistant-model.js";
import { parseFencedMaterials } from "./fixtures/fenced-materials.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

const project = "breadth", coding = "4195638c-0ef3-4d89-9f95-e97baad5e8c8", PERSONAL = 1_000;
const caller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project, consumer: "agent", plugin_id: coding, current_scene: "coding" } as const;
const person = { ...caller, consumer: "ui", person: true, purpose: "management" } as const;

// MR-10: every readable memory is ranked before any is left out, so a person's own memories never push a project's out unseen.
test("the project memory that fits the task is found behind a thousand personal ones, and the model reads at most a hundred", { timeout: 180_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-memory-breadth-")), ledger = openMemoryLedger({ homeDirectory: home }), sent: string[] = [];
  const endpoint = await loopbackModel(t, (_url, init) => { sent.push(String(init.body)); return cogniaModelResponse("Ready."); });
  for (const key of ["personal", "project-default"]) ledger.savePrefs(caller.actor_id, key, { ...defaultPrefs(), auto: false });
  let service!: MemoryService, offered: { position: number; text: string }[] = [];
  const owner: MemoryRuntimePolicyOwner = { alive: () => true, forgettingPhase: () => service.forgettingPhase(),
    prefsIn: space => { const { scope, project_id } = switchesOf(space); return service.prefsFor(caller.actor_id, scope, project_id); },
    cards: () => ({ access: () => "usual", inFull: false }), lastKnown: () => ({ spaces: [] }), bindableSpaces: (who, automatic) => bindableSpaces(who, { prefsFor: (...of) => service.prefsFor(...of), access: openAccess, gives: () => true }, automatic),
    projectExists: async id => id === project, deletingProject: () => undefined };
  const choose: HostTextGeneration = async (prompt, options) => {
    await options?.beforeDispatch?.();
    offered = parseFencedMaterials<{ candidates: typeof offered }>(prompt).candidates;
    return { value: "{}", structured: { positions: offered.filter(one => one.text.includes("PROJECT_ONLY")).map(one => one.position) }, run_ref: { kind: "run", id: "choose", revision: 1 } as never,
      state: "completed", configuredModel: "fixture", reportedModels: [], usage: [], attempts: [], validateResult() {} };
  };
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "io.molis.work", appVersion: "1.0.0" }, storageRoot: join(home, "agent-runtime"),
    memory: memoryRuntimePolicy(() => owner, undefined, undefined, modelMemorySelection(home, () => choose)),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "test-only" });
  t.after(async () => { await adapter.close(); ledger.close(); await rm(home, { recursive: true, force: true }); });
  const backend = prologueMemoryBackend(async () => adapter.memory!).withCaller(person);
  service = new MemoryService({ access: openAccess, ledger, backend: prologueMemoryBackend(async () => adapter.memory!) });
  const write = (space: string, text: string, id: string) => backend.write({ text, origin: "person", operation_id: id,
    meta: { kind: "convention", source: "manual", approved_by: { by: "person" }, applies_when: { spaces: [space] }, classification: { scenes: ["common"], lifecycle: "long-term" } } });
  for (let from = 0; from < PERSONAL; from += 100) await Promise.all(Array.from({ length: 100 }, (_, index) => write("*", `My own release habit number ${from + index}`, `personal-${from + index}`)));
  await write(project, "PROJECT_ONLY release checklist: freeze the blue pipeline first", "project");
  const session = await adapter.createSession({ project_id: project, plugin_id: coding, install_id: "coding", actor_id: caller.actor_id, role_id: "reader", title: "Release" });
  const task = "Release checklist for the blue pipeline", started = await adapter.start({ project_id: project, plugin_id: coding, install_id: "coding", actor_id: caller.actor_id, session, role_id: "reader", task,
    role: { role_id: "reader", execution: "read-only", host_tools: [], prompts: [], memory: (await service.forRun(caller, { query: task }))! } });
  const view = await untilSetup(async () => { const read = await adapter.read(started.ref); return read.phase === "completed" ? read : undefined; }, "the round ends", 60_000);
  assert.equal(offered.length, 100, "the best hundred of everything that matches");
  assert.match(offered[0]!.text, /PROJECT_ONLY/, "ranked across both spaces");
  assert.equal(view.memory_recalled?.injected.length, 1);
  assert.match(sent.at(-1)!, /PROJECT_ONLY/);
});
