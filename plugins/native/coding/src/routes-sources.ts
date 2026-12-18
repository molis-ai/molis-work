import type { PluginRouteBinding } from "@molis-ai/molis-work-contracts/platform/plugin";
import { agentHostCapabilities as agent } from "@molis-ai/molis-work-contracts/services/agent-host";
import { readCitedSource } from "./materials.js";
import { type CodingActivation, selected } from "./route-activation.js";
import { codingActionControl, codingActions } from "./route-entry.js";
import { readRound } from "./rounds.js";
import { codingErrors } from "./words.js";

/**
 * A source an answer cites (91-4 CUI-11), read when the person opens its marker or the list at the answer's end. Only a material the
 * round gave a citation address is read, at the revision the round read; the Agent Host checks which session owns the round.
 */
export const sourceRoutes = (a: CodingActivation): PluginRouteBinding[] => [
  a.route("coding.cited-source", async (request, _api, execution, beforeWrite) => {
    const record = selected(a, request, execution), id = request.query.material;
    if (!record.runtime_session_id) throw codingErrors.invalid("Session has no execution", { key: "coding.server.session-no-run" });
    const session = { runtime_id: record.runtime_id, session_id: record.runtime_session_id };
    const run = await codingActions(a.context, beforeWrite).invoke(agent.readRun, [session, { session_id: session.session_id, run_id: request.params.runId! }]);
    const cited = readRound(a.context.services?.storage, run.ref)?.citations?.some(item => item.material_id === id);
    const material = cited ? run.frozen.text_materials.find(item => item.material_id === id) : undefined;
    if (!material?.material_ref || !material.read_revision) throw codingErrors.invalid("Material is not cited by this round", { key: "coding.citation.not-cited" });
    return { title: material.title ?? "", ...await readCitedSource(a.context, material.material_ref, material.read_revision, codingActionControl(beforeWrite)) };
  }),
];
