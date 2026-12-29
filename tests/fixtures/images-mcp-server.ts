import { join } from "node:path";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { IMAGES_ACTION_PERMISSIONS } from "@molis-ai/molis-work-plugin-images";
import { createActionMcpPorts, handleMcpMessage, serveMcpStdio } from "@molis-ai/molis-work-app-mcp";

// Explicit fixture launch grants. Production client grant management is tested separately.
const [home, projectId, access] = process.argv.slice(2);
if (!home || !projectId) throw new Error("Missing fixture identity");
const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin" });
const ref = molisWorkHostProjectReference({ databasePath: join(home, `${projectId}.sqlite`), projectId: projectId });
// The first MCP discovery opens the project through the real Host. Images does not need a Goals board.
const ports = createActionMcpPorts({ service: host.actionClient(ref), serverInfo: { name: "images-actions", version: "1" },
  context: () => ({ actor_id: `fixture-${projectId}`, project_id: projectId, audience: "mcp", principal: { kind: "mcp_client", client_id: `fixture-${projectId}` }, permissions: access === "read" ? ["images:read"] : IMAGES_ACTION_PERMISSIONS }),
});
try { await serveMcpStdio({ handleMessage: message => handleMcpMessage(message, ports) }); }
finally { await host.close(); }
