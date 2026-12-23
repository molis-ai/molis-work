import { DatabaseSync } from "node:sqlite";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MemoryExportPackage } from "@molis-ai/molis-work-contracts/services/memory";
import { MemoryService, type MemoryBackendPort, type MemoryCaller } from "@molis-ai/molis-work-service-memory";
import { memoryServiceHome } from "./memory-service-home.js";

/**
 * One request to a memory Home of its own process, ended by SIGKILL at the nth moment something is about to be made durable:
 * a commit of any database in the Home, or a change asked of Prologue. `at` 0 lets it finish and says how many there were.
 *   node --import tsx memory-killed-process.ts <home> <request> <at>
 */
export const killedRequests = ["write", "merge", "move", "erase", "forget", "clear", "import"] as const;
export type KilledRequest = (typeof killedRequests)[number];

export const FIRST = "Deploys wait for the smoke test", SECOND = "Releases need two reviews", TWIN = "Deploys wait for the smoke test to pass";
export const person = (operation_id?: string): MemoryCaller => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "ui", person: true, purpose: "management",
  ...(operation_id ? { operation_id } : {}) });

/** The same request again is the same call: `seeded` names what the Home held before. */
export function request(service: MemoryService, what: KilledRequest, seeded: { first: string; twin: string; pack: MemoryExportPackage }): Promise<unknown> {
  switch (what) {
    case "write": return service.write(person("request"), { scope: "project", text: "Notes are a table", kind: "convention" });
    case "merge": return service.upkeep(person("request"), { projects: ["project-a"], tidy: async () => ({ duplicates: [[seeded.first, seeded.twin]], conflicts: [] }) });
    case "move": return service.change(person("request"), { action: "move", memory_id: seeded.first, to: "personal" });
    case "erase": return service.change(person("request"), { action: "erase", memory_id: seeded.first, passage: "smoke test" });
    case "forget": return service.change(person("request"), { action: "remove", memory_id: seeded.first });
    case "clear": return service.clearScope(person("request"), "project");
    case "import": return service.importScope(person("request"), "personal", seeded.pack);
  }
}

const EFFECTS = new Set<PropertyKey>(["write", "update", "restore", "renew", "setMeta", "disable", "resume", "tombstone", "remove", "applyBatch", "clearScope"]);

if (process.argv[1]?.endsWith("memory-killed-process.ts")) {
  const [home, what, at] = process.argv.slice(2) as [string, KilledRequest, string], seeded = JSON.parse(process.env.SEEDED!) as Parameters<typeof request>[2];
  const f = await memoryServiceHome({ after() {}, mock: undefined as never }, { projects: ["project-a"], home });
  await f.open();
  let moments = 0, armed = true;
  const moment = () => { if (armed && ++moments === Number(at)) process.kill(process.pid, "SIGKILL"); };
  const exec = DatabaseSync.prototype.exec;
  DatabaseSync.prototype.exec = function (sql) { if (/^\s*COMMIT/i.test(sql)) moment(); return exec.call(this, sql); };
  const watched = (bound: MemoryBackendPort): MemoryBackendPort => new Proxy(bound, { get(target, key) {
    if (key === "withCaller") return (caller: MemoryCaller) => watched(target.withCaller(caller));
    const value: unknown = Reflect.get(target, key);
    return typeof value !== "function" || !EFFECTS.has(key) ? value : (...args: unknown[]) => { moment(); return Reflect.apply(value, target, args) as unknown; };
  } });
  // The same time zone as the Home that sends it again: what a memory says of where it comes from holds the day.
  await request(new MemoryService({ ledger: f.ledger(), backend: watched(f.raw()), timeZone: "Asia/Shanghai" }), what, seeded);
  armed = false;
  await f.close();
  process.stdout.write(JSON.stringify({ moments }));
}
