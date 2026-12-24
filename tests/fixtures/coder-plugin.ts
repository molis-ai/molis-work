import { ActionError, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { definePlugin } from "@molis-ai/molis-work-plugin-sdk";
import { EXECUTOR_MODES, standingOf, roleDefinitions, roleOfCapability } from "./work-executor-fake.js";

export const CODER = "e55dc738-7398-4f4e-b097-8b5e031a354c";
const PREFIX = "example.coder";

/** A plugin that works in the project's folder, and what it was given: a stand-in for Coding, which speaks the same six roles. */
export function coder() {
  const world = { workspace_id: null as string | null, given: [] as Record<string, any>[], runs: [] as Record<string, any>[], stops: [] as unknown[], /** It takes no work now. */ refuses: false, /** The person deleted its conversations. */ deleted: false };
  const definitions = roleDefinitions(PREFIX, "example_session");
  const handle = (role: string, input: Record<string, any>): unknown => {
    if (role === "state") return { modes: EXECUTOR_MODES, default_mode: "execute", images: false, workspace_id: world.workspace_id };
    if (role === "session.open") { const session_id = `session-${world.given.length + 1}`; return { session_id, runtime_session_id: session_id }; }
    if (role === "session.read" && world.deleted) throw new ActionError("example.session_unknown", "Session not found", { kind: "not_found", text_key: "common.error.not-found" });
    if (role === "session.read") return { session_id: input.session_id, title: "", mode: null, state: standingOf(world.runs.filter(run => run.of === input.session_id) as { phase: string }[]), runs: world.runs.filter(run => run.of === input.session_id), runtime_session_id: null, recovery: null, for_caller: null };
    if (role === "run.start") { if (world.refuses) throw new Error("No work is taken now"); world.given.push(input); const run_id = `run-${world.given.length}`; world.runs = [{ of: input.session_id, ref: { session_id: "r", run_id }, phase: "running", turns: [], activity: [] }]; return { run_id }; }
    if (role === "run.control") { world.stops.push(input); world.runs = world.runs.map(run => ({ ...run, phase: "stopped" })); return { accepted: true }; }
    return {};
  };
  const definition = definePlugin({ manifest: { plugin_uuid: CODER, name: "Coder", publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }], permissions: [], capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: definitions },
    async start() { return { actions: definitions.map(entry => ({ ...entry, handle: async (_context: ActionExecutionContext, input: unknown) => handle(roleOfCapability(PREFIX, entry.capability_id), input as Record<string, any>) })) }; } });
  return { world, definition };
}
