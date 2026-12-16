import { RISK_PLUGIN_ID } from "./identity.js";
import { riskPublication } from "./publication.js";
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
    if (!projectId) throw new ActionError("actions.scope_mismatch", "Risk runs only inside a project", { text_key: "common.error.forbidden" });
    if (!database || !directory) throw new ActionError("actions.unredeemed", "Risk needs its plugin database and the action directory", { text_key: "common.error.unavailable" });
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
    const fixedVersions = context.services?.fixedVersions;
    const publication = fixedVersions ? riskPublication.bind(fixedVersions, {
      snapshot: id => {
        const { title, statement, impact, likelihood, treatment, owner_name, status } = reader.get(id);
        const notes = reader.events(id).reverse().flatMap(event => event.kind === "note" && event.detail.text ? [event.detail.text] : []);
        return { title, statement, impact, likelihood, treatment, owner_name, status, notes,
          links: reader.links(id).map(link => link.subject) };
      },
      preview: risk => ({ media_type: "text/plain", text: [risk.title, risk.statement, risk.status,
        risk.impact, risk.likelihood, risk.owner_name, risk.treatment, ...risk.notes].filter(Boolean).join("\n") }),
      save: (snapshot, caller, copyId) => ports.write(caller, (store, tx) => {
        const id = `risk-${copyId}`;
        let risk = store.find(id, tx);
        if (!risk) {
          const now = ports.now();
          risk = store.create(tx, { ...snapshot, links: [] }, caller.actor_id, now, id);
          for (const note of snapshot.notes) store.addNote(tx, id, note, caller.actor_id, now);
        }
        return { surface: RISK_PLUGIN_ID, id, title: risk.title };
      }),
    }) : [];
    return { views: [riskUiContribution],
      actions: [...createRiskActionHandlers(ports), ...publication, ...createRiskSearchHandlers(read), ...createRiskPresentationHandlers(read)] };
  } };
}
