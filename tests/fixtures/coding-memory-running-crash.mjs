import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";

// A real SDK queue has durably changed queued -> running before it reads what the round was.
// Exit at that boundary without closing: recovery must reconcile, never automatically replay the uncertain attempt.
const [homeDirectory, projectId, taskKey] = process.argv.slice(2);
if (!homeDirectory || !projectId || !taskKey) throw new Error("explicit temporary Home, project and task are required");
globalThis.fetch = async () => { throw new Error("crash proof must dispatch no network request"); };
const host = new MolisWorkLocalHost({ homeDirectory });
const catalog = host.configurePersonalPlanning(homeDirectory, withMolisWorkProjectCatalog);
const service = ensureSystemAgentService(host, homeDirectory, catalog);
await service.ready;
const adapter = service.agentHost.adapter("prologue"), read = adapter.read.bind(adapter);
adapter.read = async (...asked) => {
  if (adapter.schedule.find(taskKey)?.state !== "running") return read(...asked);
  process.stdout.write("running-durable\n", () => process.exit(0));
  return new Promise(() => {});
};
setTimeout(() => {
  const task = service.agentHost.adapter("prologue").schedule.find(taskKey);
  throw new Error(`Original running queue did not read its round: ${task?.state ?? "missing"} (${task?.last_failure ?? "no failure recorded"})`);
}, 25_000);
