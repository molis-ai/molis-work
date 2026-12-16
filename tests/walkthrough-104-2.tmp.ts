// Temporary (104-2 UI walkthrough): an isolated Home on a fixed port with one project, no model configured. Deleted after the walkthrough.
import { randomUUID } from "node:crypto";
import { mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { addProjectPlugin, createProject, LocalHostHttpClient } from "@molis-ai/molis-work-test-kit/local-host-http";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { createSingleHomeTestWebServer } from "./fixtures/local-web-core.js";

const port = Number(process.env.WALK_PORT ?? 4319);
const home = await realpath(await mkdtemp(join(tmpdir(), "walk-104-2-")));
const host = new MolisWorkLocalHost({
  homeDirectory: home, completeText: null,
  workspacesFor: projectId => withMolisWorkProjectCatalog({ homeDirectory: home }, catalog => catalog.listWorkspaceDirectory(projectId)),
});
host.configurePersonalPlanning(home, withMolisWorkProjectCatalog);
const token = randomUUID();
const server = createSingleHomeTestWebServer({ homeDirectory: home, localHost: host, controlToken: token });
await new Promise<void>(resolve => server.listen(port, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${port}`, web = new LocalHostHttpClient({ origin, controlToken: token });
const project = await createProject(web, "走查项目");
for (const name of ["dataset", "lingguang", "pages", "todo"]) await addProjectPlugin(web, project.project_id, builtinPluginUuid(name)).catch(() => undefined);
console.log(JSON.stringify({ origin, home, project_id: project.project_id }));
const stop = async () => { server.closeAllConnections(); server.close(); await host.close(); process.exit(0); };
process.on("SIGTERM", stop); process.on("SIGINT", stop);
