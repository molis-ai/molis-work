import { riskCollection } from "./replication.js";
import { resolveActionSubject } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError, type ActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createRiskActionHandlers, type RiskActionPorts } from "./actions.js";
import { riskManifest } from "./manifest.js";
import { riskMethods } from "./methods.js";
import { createRiskPresentationHandlers } from "./presentation.js";
import { createRiskSearchHandlers } from "./search.js";
import { RiskStore } from "./store.js";
import { riskUiContribution } from "./ui.js";

/**
 * Risk as a Plugin Runtime plugin, one instance per project. Its tables are in its own library in the partition (`databases.partition`);
 * another plugin's object is read through that owner's reader, as the caller (`actions:delegate`), never by its tables.
 */
export function createRiskPlugin(): PluginDefinition {
  return { manifest: riskManifest,
    syncProjection: (_id, scope) => ({ records: riskCollection(scope.projectId) }),
    methods: riskMethods, async start(context) {
    // Permissions are checked lazily by each platform service on use (P1-34 / Decision 70 & 87).
    const projectId = context.project_id, database = context.services?.database, directory = context.services?.actions?.directory;
    if (!projectId) throw new ActionError("actions.scope_mismatch", "风险只属于一个项目");
    if (!database || !directory) throw new ActionError("actions.unredeemed", "风险需要插件库与动作目录服务");
    const reader = new RiskStore({ get: (sql, parameters) => database.get(sql, parameters), all: (sql, parameters) => database.all(sql, parameters) });
    const subjects: ActionClient = { discover: () => directory.discover(), discoverOne: (_caller, reference) => directory.discoverOne(reference), invoke: (_caller, reference, input) => directory.invoke(reference, input) };
    const read: RiskActionPorts["read"] = run => run(reader);
    const ports: RiskActionPorts = {
      read,
      write: (caller, run) => database.transaction(() => caller.beforeEffect(), tx => run(new RiskStore(tx), tx)),
      readSubject: async (subject, caller) => (await resolveActionSubject(subjects, caller, subject)).context,
      schedule: (reference, input) => directory.invoke(reference, input),
      now: () => new Date().toISOString(),
    };
    return { kind: "app", views: [riskUiContribution],
      actions: [...createRiskActionHandlers(ports), ...createRiskSearchHandlers(read), ...createRiskPresentationHandlers(read)] };
  } };
}
