import type { Runtime } from "@prologue/sdk";

type ModelRuntime = Pick<Runtime, "sessions">;
interface ModelSessions {
  active: Set<string>;
  scans: Set<Set<string>>;
}

// Session ids are facts of one live Runtime. Nothing is carried into a restarted Host.
const sessions = new WeakMap<ModelRuntime, ModelSessions>();
function sessionsFor(runtime: ModelRuntime): ModelSessions {
  let owned = sessions.get(runtime);
  if (!owned) {
    owned = { active: new Set(), scans: new Set() };
    sessions.set(runtime, owned);
  }
  return owned;
}

/** Only for Host inference, compaction and ending checks: no workspace and no tools that can write. */
export async function createModelSession(runtime: ModelRuntime) {
  const session = await runtime.sessions.create({ ephemeral: true });
  const owned = sessionsFor(runtime);
  const id = session.ephemeral === true ? session.ref.id : undefined;
  if (id) {
    owned.active.add(id);
    for (const scan of owned.scans) scan.add(id);
  }
  return { session, release() { if (id) owned.active.delete(id); } };
}

/** The SDK collects runs before pendings and effects. A call can start and finish while that one scan is in flight. */
export async function directoryOpenWork(runtime: Runtime) {
  const owned = sessionsFor(runtime), models = new Set(owned.active);
  owned.scans.add(models);
  try {
    return { open: await runtime.listOpenWork(), models };
  } finally { owned.scans.delete(models); }
}
