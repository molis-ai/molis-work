import { mkdtemp, realpath, rm } from "node:fs/promises";
import type { TestContext } from "node:test";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { createPrologueNodeAdapter, type PrologueNodeAdapterOptions } from "@molis-ai/molis-work-service-agent-host";
import { type PrologueRunRef } from "@molis-ai/molis-work-service-agent-host/testing";
import { MemoryService, type MemoryBackendPort, type MemoryCaller, type MemoryProposal, openMemoryLedger } from "@molis-ai/molis-work-service-memory";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentMemoryCaller, AgentMemorySourceSnapshot, AgentMemorySourceRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { MemoryLedgerPort } from "@molis-ai/molis-work-contracts/services/memory";
import { acquireStorageOwner, type StorageOwner } from "@molis-ai/molis-work-storage";
import { memoryExtractor, memoryRuntimePolicy, prologueMemoryBackend, type MemoryRuntimePolicyOwner } from "@molis-ai/molis-work-app-local-host";
import { parseFencedMaterials } from "./fenced-materials.js";
import { sameProjectBoards } from "./board-permission.js";
import { testPermissionService } from "./test-permissions.js";
import { appStore, memoryRowId } from "./sdk-app-store.js";

type Generation = NonNullable<ReturnType<NonNullable<Parameters<typeof memoryExtractor>[1]>>>;
/** A bounded model response, passed through the production registered prompt, schema and extractor before the real SDK. */
export function scriptedMemoryExtraction() {
  let proposals: readonly (MemoryProposal & { replaces_text?: string })[] = [];
  /** What the Provider reported and whether a draft without a condition comes back with a blank one, as real models do. */
  /** promptIncludesCache is how the call's protocol reports input, as the Host gives it; left out, the fixture stands for no Host call. */
  let reply: { usage: Awaited<ReturnType<Generation>>["usage"]; blankTask: boolean; promptIncludesCache?: boolean } = { usage: [], blankTask: false };
  const generate: Generation = async (prompt, options) => {
    await options?.beforeDispatch?.();
    const data = parseFencedMaterials<{
      sources: Array<{ id: string; text: string }>; existing?: Array<{ id: string; text: string }>;
      destinations: Array<{ scope: string; replacement?: string; task?: string; slots: Record<string, string> }>;
    }>(prompt);
    const drafts = proposals.map(proposal => {
      const scope = proposal.scope === "personal" ? "user" : proposal.scope;
      const targets = proposal.supersedes ? (data.existing ?? []).filter(entry => proposal.replaces_text === undefined || entry.text === proposal.replaces_text) : [];
      if (proposal.supersedes && targets.length !== 1) throw new Error("Scripted correction needs one unambiguous existing text");
      // One ID per destination and kind; the extractor gives each draft naming it the next free slot behind it.
      const slot = data.destinations.find(destination => destination.scope === scope && destination.replacement === targets[0]?.id
        && destination.slots[proposal.kind])?.slots[proposal.kind];
      if (!slot) throw new Error("Scripted draft has no authorized destination");
      const quoted = data.sources.filter(source => source.text.includes(proposal.quote));
      return { slot_id: slot, text: proposal.text, suggested_basis: proposal.basis,
        ...(proposal.applies_when ? { applies_when: { task: proposal.applies_when } } : reply.blankTask ? { applies_when: { task: "" } } : {}),
        evidence: (quoted.length ? quoted : data.sources.slice(0, 1)).map(source => ({ source_id: source.id, quote: proposal.quote })) };
    });
    return { value: "{}", structured: { drafts }, run_ref: { kind: "run", id: "memory-extractor-fixture", revision: 1 } as PrologueRunRef,
      state: "completed", configuredModel: "bounded-fixture", reportedModels: [], usage: reply.usage, attempts: [], validateResult() {},
      ...(reply.promptIncludesCache === undefined ? {} : { prompt_includes_cache: reply.promptIncludesCache }) };
  };
  return { generate, set(next: typeof proposals) { proposals = next; }, reply(next: Partial<typeof reply>) { reply = { ...reply, ...next }; } };
}

/** Explicit original-input fixture. A request can resolve only declared identities in the person's allowed scopes. */
export function originalMemorySources(projects: readonly string[], now: () => number = Date.now) {
  const entries = new Map<string, AgentMemorySourceSnapshot>();
  const allowed = (caller: AgentMemoryCaller, request: AgentMemorySourceRequest) => caller.actor_id === LOCAL_PERSON_ACTOR_ID
    && (request.target.scope === "user" && request.target.owner === LOCAL_PERSON_ACTOR_ID
      || request.target.scope === "project" && caller.project_id === request.target.owner && projects.includes(request.target.owner));
  const port: NonNullable<NonNullable<PrologueNodeAdapterOptions["memory"]>["sources"]> = {
    async resolve(caller, request) { return allowed(caller, request) ? request.refs.flatMap(ref => {
      const source = entries.get(ref.event_id); return source?.version === ref.version ? [source] : [];
    }) : []; },
    async check(caller, request) { return allowed(caller, request) && request.identities.every(identity => {
      const source = entries.get(identity.event_id); if (!source) return false;
      const { text: _text, ...current } = source; return isDeepStrictEqual(current, identity);
    }); },
  };
  return { port, entries, add(event_id: string, text: string) {
    const source: AgentMemorySourceSnapshot = { event_id, version: "1", text, speaker: { kind: "person", id: LOCAL_PERSON_ACTOR_ID },
      derivation: "original", occurred_at_ms: now() };
    entries.set(event_id, source); return source;
  } };
}

/** Production policy and persistent owners; only the declared scratch projects exist. No classifier defaults. */
export async function memoryServiceHome(t: Pick<TestContext, "after" | "mock">, options: {
  projects: readonly string[]; now?: () => Date; projectTitle?: (id: string) => Promise<string>;
  sources?: NonNullable<PrologueNodeAdapterOptions["memory"]>["sources"];
  extractor?: NonNullable<PrologueNodeAdapterOptions["memory"]>["extractor"];
  generate?: Generation;
  /** Which business session an original source belongs to; the Host reads its own source identity format. */
  sourceSession?: (ref: { event_id: string; version: string }) => string | undefined;
  /** A Home that is there already; whoever made it removes it. */
  home?: string;
}) {
  const home = options.home ?? await realpath(await mkdtemp(join(tmpdir(), "molis-memory-service-")));
  const projects = new Set(options.projects);
  // NodeHost.readClock uses Date.now; the Service and its real storage owner must share this test's clock.
  if (options.now) t.mock.method(Date, "now", () => options.now!().getTime());
  let adapter: Awaited<ReturnType<typeof createPrologueNodeAdapter>> | undefined;
  let ledger: MemoryLedgerPort | undefined, service: MemoryService, alive = false;
  let storageOwner: StorageOwner | undefined;
  const person: MemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: options.projects[0] ?? null, consumer: "ui", person: true };
  const owner: MemoryRuntimePolicyOwner = {
    authorizeSessionPurge: (caller, target) => service.sessionClear.authorizePurge(caller, target),
    alive: () => alive, prefsFor: (scope, id) => service.prefsFor(LOCAL_PERSON_ACTOR_ID, scope, id),
    forgettingPhase: () => service.forgettingPhase(),
    owners: id => ledger!.owners(id), candidateOwners: id => ledger!.candidateOwners(id),
    projectExists: async id => projects.has(id), deletingProject: () => undefined,
  };
  const backend = () => prologueMemoryBackend(async () => adapter!.memory!);
  const open = async () => {
    storageOwner = acquireStorageOwner(join(home, "agent-runtime"));
    ledger = openMemoryLedger({ homeDirectory: home, storageOwner });
    adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "io.molis.work", appVersion: "1.0.0" }, storageRoot: join(home, "agent-runtime"), storageOwner,
      memory: { ...memoryRuntimePolicy(() => owner, options.extractor ?? (options.generate ? memoryExtractor(home, () => options.generate) : undefined)), ...(options.sources ? { sources: options.sources } : {}),
        promotion: { policy: "memory.write-gate", version: 1, decide: (caller, request) => service.promotion.decide(caller, request) } }, modelConfiguration: async () => { throw new Error("Memory fixture does not call a model"); } });
    service = new MemoryService({ backend: backend(), ledger, timeZone: "Asia/Shanghai", projectExists: async id => projects.has(id),
      ...(options.now ? { now: options.now } : {}), ...(options.projectTitle ? { projectTitle: options.projectTitle } : {}),
      ...(options.sourceSession ? { sourceSession: options.sourceSession } : {}) });
    alive = true;
    return service;
  };
  const close = async () => { alive = false; await adapter?.close(); adapter = undefined; ledger?.close(); ledger = undefined;
    storageOwner?.release(); storageOwner = undefined; };
  t.after(async () => { await close(); if (!options.home) await rm(home, { recursive: true, force: true }); });
  // RAC-2375: seed current SDK shape 2 via its public storage owner; unknown facts need no historical conversion or online exception.
  const seedUnclassified = async (scope: "user" | "project", ownerId: string, id: string, text: string) => {
    await close();
    const requireSdk = createRequire(new URL("../../horizontal/agent-host/package.json", import.meta.url));
    const { createNodeHost } = await import(requireSdk.resolve("@prologue/sdk/node"));
    const seedOwner = acquireStorageOwner(join(home, "agent-runtime"));
    let host: ReturnType<typeof createNodeHost> | undefined;
    const memoryOwner = `${scope}-${encodeURIComponent(ownerId).replaceAll("%", "_")}`;
    try {
      host = createNodeHost({ storageRoot: join(home, "agent-runtime") });
      await appStore(host, "io.molis.work").commit({ kind: "memories", id: memoryRowId(memoryOwner, id), expectedVersion: 0,
        metadata: { scope: `owner.${memoryOwner}`, rowId: id, version: 1, state: "active", shape: 2 },
        secureBody: new TextEncoder().encode(JSON.stringify({ id, scope, owner: ownerId, version: 1, text, origin: "别处写入", tags: [],
          status: "active", tombstoned: false, meta: {}, createdAtMs: 100, updatedAtMs: 100 })) });
    } finally { await host?.closeStorage(); seedOwner.release(); }
    return open();
  };
  /** Every stored row of one memory, its sealed body opened, read through the runtime's own store while the Service is closed. */
  const storedBodies = async (rowId: string): Promise<string[]> => {
    await close();
    const requireSdk = createRequire(new URL("../../horizontal/agent-host/package.json", import.meta.url));
    const { createNodeHost } = await import(requireSdk.resolve("@prologue/sdk/node"));
    const readOwner = acquireStorageOwner(join(home, "agent-runtime"));
    let host: ReturnType<typeof createNodeHost> | undefined;
    try {
      host = createNodeHost({ storageRoot: join(home, "agent-runtime") });
      const store = appStore(host, "io.molis.work");
      const rows = (await store.list({ kind: "memories" })).records.filter((record: { tombstoned?: boolean; metadata?: { rowId?: string } }) => !record.tombstoned && record.metadata?.rowId === rowId);
      return await Promise.all(rows.map(async (record: { id: string }) => new TextDecoder().decode(await store.readSecure({ kind: "memories", id: record.id }))));
    } finally { await host?.closeStorage(); readOwner.release(); }
  };
  /** Damages one memory's stored row, so that its body no longer reads as a memory. */
  const damage = async (scope: "user" | "project", ownerId: string, id: string): Promise<MemoryService> => {
    await close();
    const requireSdk = createRequire(new URL("../../horizontal/agent-host/package.json", import.meta.url));
    const { createNodeHost } = await import(requireSdk.resolve("@prologue/sdk/node"));
    const damageOwner = acquireStorageOwner(join(home, "agent-runtime"));
    let host: ReturnType<typeof createNodeHost> | undefined;
    try {
      host = createNodeHost({ storageRoot: join(home, "agent-runtime") });
      const store = appStore(host, "io.molis.work"), key = { kind: "memories", id: memoryRowId(`${scope}-${encodeURIComponent(ownerId).replaceAll("%", "_")}`, id) };
      const row = await store.get(key);
      await store.commit({ ...key, expectedVersion: row.version, metadata: row.metadata, secureBody: new TextEncoder().encode(JSON.stringify({ id, damaged: true })) });
    } finally { await host?.closeStorage(); damageOwner.release(); }
    return open();
  };
  return { home, open, close, seedUnclassified, storedBodies, damage, ledger: () => ledger!, adapter: () => adapter!, memory: () => adapter!.memory!, raw: (caller = person) => backend().withCaller(caller) };
}

/** Fault injection wraps the same bound backend the Service actually uses. It cannot replace caller authority. */
export function observeMemoryBackend(backend: MemoryBackendPort, observe: (bound: MemoryBackendPort) => MemoryBackendPort): MemoryBackendPort {
  return { ...observe(backend), withCaller: caller => observeMemoryBackend(backend.withCaller(caller), observe) };
}

/** One table: a suggestion is removed for good like a memory, by a bodiless tombstone and then the permanent removal of its id. */
export async function purgeCandidate(bound: Pick<MemoryBackendPort, "tombstone" | "remove">,
  input: { scope: Parameters<MemoryBackendPort["remove"]>[0]["scope"]; owner: string; candidate_id: string; expected_version: number; operation_id: string }): Promise<void> {
  const { candidate_id, ...at } = input;
  const tombstone = await bound.tombstone({ ...at, memory_id: candidate_id });
  await bound.remove({ ...at, memory_id: candidate_id, expected_version: tombstone.version, operation_id: `${input.operation_id}:remove` });
}
