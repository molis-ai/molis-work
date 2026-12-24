import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MemoryService } from "@molis-ai/molis-work-service-memory";
import { FIRST, killedRequests, person, request, SECOND, TWIN, type KilledRequest } from "./fixtures/memory-killed-process.js";
import { memoryServiceHome } from "./fixtures/memory-service-home.js";

// MR-02 (specs/memory-redesign): the process really ends, by SIGKILL, before each thing a request makes durable. After the next
// start nothing is half written, doubled by itself, or still readable once forgotten, and the same request sent again finishes what it began.
const CHILD = fileURLToPath(new URL("./fixtures/memory-killed-process.ts", import.meta.url)), AT_ONCE = 4;
type Seeded = Parameters<typeof request>[2];
type Home = Awaited<ReturnType<typeof memoryServiceHome>>;

const run = (home: string, what: KilledRequest, at: number, seeded: Seeded) => new Promise<{ signal: string | null; stdout: string; stderr: string }>(done => {
  execFile(process.execPath, ["--import", "tsx", CHILD, home, what, String(at)], { env: { ...process.env, SEEDED: JSON.stringify(seeded) } },
    (error, stdout, stderr) => done({ signal: (error as { signal?: string } | null)?.signal ?? null, stdout, stderr }));
});

async function seededHome(t: TestContext): Promise<{ home: string; seeded: Seeded }> {
  const f = await memoryServiceHome(t, { projects: ["project-a"] }), service = await f.open();
  // Upkeep merges only what was remembered automatically.
  const keep = async (text: string, name: string) => {
    const entry = await f.raw().write({ scope: "project", owner: "project-a", operation_id: `seed-${name}`, text, origin: `Seen: ${text}`, meta: { kind: "convention", source: "auto", basis: "repeated",
      approved_by: { by: "person" }, classification: { scenes: ["common"], lifecycle: "long-term" }, evidence: [{ kind: "said", text, at_ms: Date.now() }] } });
    await service.change(person(`confirm-${name}`), { action: "update", memory_id: entry.memory_id, expected_version: entry.version, text });
    return entry.memory_id;
  };
  const first = await keep(FIRST, "first"), twin = await keep(TWIN, "twin"), paused = await keep(SECOND, "paused");
  await service.change(person("pause"), { action: "disable", memory_id: paused });
  const seeded = { first, twin, pack: await service.exportScope(person(), "project") };
  await f.close();
  return { home: f.home, seeded };
}

/** What a person can see of it: every memory with its state, once, and what recent changes says. */
async function shown(f: Home, service: MemoryService) {
  const items = (await Promise.all((["project", "personal"] as const).map(scope => service.list(person(), { scope, states: ["active", "disabled"] })))).flatMap(page => page.items);
  return { memories: items.map(item => `${item.scope} ${item.state} ${item.text}`).sort(),
    changes: (await service.changes(person(), { scope: "all", limit: 100 })).map(change => `${change.scope} ${change.kind} ${change.by} ${change.state}`).sort(),
    unfinished: (await service.listOperations(person(), { scope: "project" })).items.length,
    // Everything the store still holds, merged and hidden ones included.
    stored: [...await f.raw().list("project", "project-a"), ...await f.raw().list("personal", LOCAL_PERSON_ACTOR_ID)].map(entry => entry.text).sort() };
}

for (const what of killedRequests) test(`a process killed anywhere in a ${what} leaves it whole after the next start`, { timeout: 240_000 }, async t => {
  const { home, seeded } = await seededHome(t), root = await realpath(await mkdtemp(join(tmpdir(), "molis-memory-killed-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const copy = async (name: string) => { const to = join(root, name); await cp(home, to, { recursive: true }); return to; };
  const opened = async <T>(at: string, look: (f: Home, service: MemoryService) => Promise<T>) => {
    const f = await memoryServiceHome(t, { projects: ["project-a"], home: at });
    try { return await look(f, await f.open()); } finally { await f.close(); }
  };
  const before = await opened(home, shown), whole = await copy("whole"), finished = await run(whole, what, 0, seeded);
  assert.equal(finished.signal, null, finished.stderr);
  const savedCopy = { move: `personal active ${FIRST}`, erase: "project active Deploys wait for the ••••" }[what as string];
  const { moments } = JSON.parse(finished.stdout) as { moments: number }, after = await opened(whole, shown);
  assert.ok(moments >= 3, `${moments} moments`);
  assert.notDeepEqual(after.memories, before.memories);

  let answers = 0;
  const killedAt = async (at: number) => {
    const place = await copy(`at-${at}`), killed = await run(place, what, at, seeded), where = `killed before moment ${at} of ${moments}`;
    assert.equal(killed.signal, "SIGKILL", `${where}: ${killed.stderr}`);
    await opened(place, async (f, service) => {
      const decided = f.ledger().forgetting.read().decisions.length > 0;
      assert.deepEqual((await service.resumeUnfinished(person(), ["project-a"])).failures, [], where);
      const next = await shown(f, service);
      assert.equal(new Set(next.memories).size, next.memories.length, `${where}: nothing twice`);
      // An import is many saves: each of them is there whole or not at all, a paused one until it is imported again not paused yet. Everything else is one thing.
      if (what === "import") for (const one of next.memories) assert.ok(before.memories.includes(one) || after.memories.includes(one) || one === `personal active ${SECOND}`, `${where}: ${one}`);
      // Until the original is given up nothing is finished without the person, who may have cancelled: the saved copy waits beside it.
      else if (savedCopy && !decided && next.memories.length > before.memories.length) assert.deepEqual(next.memories, [...before.memories, savedCopy].sort(), where);
      else assert.ok([before, after].some(state => JSON.stringify(state.memories) === JSON.stringify(next.memories)), `${where}: ${next.memories.join(" | ")}`);
      // What the person decided to forget is gone without them, for good.
      if (decided) assert.deepEqual([next.memories, next.stored, next.unfinished], [after.memories, after.stored, 0], where);

      // The same request again ends where an undisturbed one does, or says it cannot tell and changes nothing.
      const answered = await request(service, what, seeded).then(() => true, (error: { code?: string }) => { assert.equal(error.code, "memory.conflict", where); return false; });
      const again = await shown(f, service);
      if (answered) { answers += 1; assert.deepEqual(again, after, where); } else assert.deepEqual(again.memories, next.memories, where);
    });
    // Nothing of a memory is written outside Prologue's encrypted store, whenever the process ended.
    for (const file of await readdir(join(place, "home"))) {
      const held = await readFile(join(place, "home", file));
      for (const text of [FIRST, SECOND, "Notes are a table"]) assert.ok(!held.includes(text), `${where}: ${file} holds a memory's words`);
    }
  };
  const waiting = Array.from({ length: moments }, (_, index) => index + 1);
  await Promise.all(Array.from({ length: AT_ONCE }, async () => { for (let at = waiting.shift(); at !== undefined; at = waiting.shift()) await killedAt(at); }));
  assert.ok(answers * 2 >= moments, `most of the time the same request can still be answered: ${answers} of ${moments}`);
  t.diagnostic(`${moments} moments, ${answers} answered`);
});
