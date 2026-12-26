import { createPrologueNodeAdapter, AgentReviewQueue } from "@molis-ai/molis-work-service-agent-host";
import { join } from "node:path";
import { sameProjectBoards } from "./board-permission.js";
import { testPermissionService } from "./test-permissions.js";
const home = process.argv[2];
if (!home || !process.send) throw new Error("Expected isolated Home and IPC");
const projectId = process.argv[3], queue = new AgentReviewQueue({ permissions: testPermissionService() });
try {
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "io.molis.work", appVersion: "0.0.0" }, storageRoot: join(home, "agent-runtime"),
    reviewQueue: queue, modelConfiguration: async () => { throw new Error("This fixture must not call a model"); } });
  if (projectId) {
    await queue.refresh(projectId); await adapter.close();
    process.send({ unexpected_owner: true }); process.disconnect();
  } else { process.send({ ready: true }); setInterval(() => {}, 60_000); }
} catch (error) {
  // Told, not thrown: ended by an error nobody caught, Node 24.15 now and then waits for its own threads for ever, and never exits.
  process.send({ code: (error as { code?: string }).code }); process.disconnect();
}
