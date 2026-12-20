import { cogniaCollection, cogniaSyncProjection } from "./replication.js";
import { createSyncJsonContent } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createCogniaActionHandlers } from "./actions.js";
import type { CogniaAiPorts } from "./ai.js";
import { scanCogniaDirectory } from "./directory.js";
import { cogniaManifest } from "./manifest.js";
import { cogniaRoutes } from "./plugin-routes.js";
import { promptBodies } from "./native-markdown.js";
import { CogniaStore, type CogniaStores } from "./store.js";
import { cogniaUiContribution } from "./ui.js";

/** Cognia in one partition (specs/unified-partition-plugins §4.2, batch 108): the knowledge library of the personal space or of a project it is enabled in. */
export function createCogniaPlugin(): PluginDefinition {
  return { manifest: cogniaManifest,
    syncProjection: (_id, scope) => ({ records: cogniaCollection(scope.projectId), content: createSyncJsonContent({ ...scope, ...cogniaSyncProjection }) }),
    prompt_bodies: promptBodies, async start(context) {
    // Permissions are checked lazily by each platform service on use (P1-34 / Decision 70 & 87).
    const database = context.services?.database, actions = context.services?.actions;
    if (!database) throw new ActionError("actions.unredeemed", "Cognia needs its plugin database", { text_key: "common.error.unavailable" });
    if (!actions) throw new ActionError("actions.unredeemed", "Cognia needs the action service", { text_key: "common.error.unavailable" });
    const stores: CogniaStores = {
      read: run => run(new CogniaStore({ get: (sql, parameters) => database.get(sql, parameters), all: (sql, parameters) => database.all(sql, parameters),
        run: () => { throw new ActionError("actions.execution_failed", "Write attempted through a read-only Cognia store", { text_key: "common.error.internal" }); } })),
      write: (caller, run) => database.transaction(() => caller.beforeEffect(), transaction => run(new CogniaStore(transaction))),
    };
    const model = (): CogniaAiPorts => {
      const service = context.services?.model, availability = service?.availability();
      return availability?.available ? { availability,
        complete: (prompt, request) => service!.complete(prompt, { ...request, system: "cognia-evidence" }),
      } : { availability };
    };
    return { views: [cogniaUiContribution], routes: cogniaRoutes(context),
      actions: createCogniaActionHandlers({ ...stores, fixedVersions: context.services.fixedVersions!, model, ai: caller => ({ ...model(), retrieval: context.services?.retrieval, signal: caller.signal }), actions,
        scan: (grantId, path, signal) => scanCogniaDirectory(context.services?.directory, grantId, path, signal) }) };
  } };
}
