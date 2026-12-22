import { join } from "node:path";
import { molisWorkHostProjectReference, MolisWorkLocalHost, pluginImageNamespace } from "@molis-ai/molis-work-app-local-host";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { imagesActions, imagesManifest, IMAGES_ACTION_PERMISSIONS } from "@molis-ai/molis-work-plugin-images";

// The person saves an image service in Settings before any MCP client runs (batch 108, UPP-15): the services are the person's
// (`person_settings`), which an MCP client may use but not write. Images uses only keyed services (decision 98): the person then picks an
// account for it on the connection card, which pins it to the service's origin (what `pinImageAccountByCard` writes). Prints the saved service as JSON on stdout.
const [home, projectId, baseUrl] = process.argv.slice(2);
if (!home || !projectId || !baseUrl) throw new Error("Missing fixture identity");
const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin" });
try {
  const ref = molisWorkHostProjectReference({ databasePath: join(home, `${projectId}.sqlite`), projectId });
  const person = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: projectId, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: IMAGES_ACTION_PERMISSIONS };
  const { connection } = await host.actionClient(ref).invoke(person, imagesActions.saveConnection,
    { name: "MCP provider", api_format: "openai-images", base_url: baseUrl, model: "fixture-image" }) as { connection: { id: string; base_url: string } };
  withConnectorConnections(home, store => {
    const account = store.createToken({ serviceId: "model-api", displayName: "MCP image account", token: "fixture-image-key" });
    store.assertTarget(account.connection_id, "model-api", connection.base_url);
    store.bind({ scopeId: "home", pluginId: pluginImageNamespace(imagesManifest.plugin_uuid), slotId: connection.id, serviceId: "model-api", connectionId: account.connection_id });
  });
  process.stdout.write(JSON.stringify(connection));
} finally { await host.close(); }
