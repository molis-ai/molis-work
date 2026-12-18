import type { ActionCallContext, ActionClient, ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type {
  EvaluationDraftGap, EvaluationRecordedAnswer, EvaluationRecordedCapability, EvaluationSampleDraft, EvaluationSampleDraftInput,
} from "@molis-ai/molis-work-contracts/services/evaluation";
import type { ObservationEvidenceItemView, ObservationQueriedRecord } from "@molis-ai/molis-work-contracts/services/observation";
import { fetchObservationEvidenceMap, queryAllObservationRecords } from "./observation-bridge.js";
import { unknownReasonForMissingEvidence } from "./unknown-and-funnel.js";

type Scalars = NonNullable<EvaluationRecordedAnswer["when"]>;
const scalarsOf = (value: unknown): Scalars => value === null || typeof value !== "object" || Array.isArray(value) ? {}
  : Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string | number | boolean] => ["string", "number", "boolean"].includes(typeof entry[1])));

const parsed = (item: ObservationEvidenceItemView | undefined): unknown => {
  if (item?.status !== "available") return undefined;
  try { return JSON.parse(item.text); } catch { return item.text; }
};

const recordedOf = (view: ActionView, answers: readonly EvaluationRecordedAnswer[]): EvaluationRecordedCapability => ({
  capability_id: view.capability_id, provider_id: view.provider.provider_id, provider_title: view.provider.title, title: view.action.title, description: view.action.description ?? view.action.title,
  effect: view.action.effect, input_schema: view.action.input_schema as Readonly<Record<string, unknown>>, answers,
});

/**
 * One finished round as the parts of a question: the text materials it was given and, for each action it called, what came back then, in order.
 * The records are read as any evaluation reads them, so what they left out or lost is missing here too and is named, never filled in. A call that
 * failed has no content on record, only its class (S-18).
 */
export async function draftSample(clientFor: (caller: ActionCallContext) => ActionClient, caller: ActionCallContext, { project_id, run_id }: EvaluationSampleDraftInput,
): Promise<EvaluationSampleDraft> {
  const client = clientFor(caller);
  const records = await queryAllObservationRecords(client, caller, { project_id, run_id });
  const evidence = await fetchObservationEvidenceMap(client, caller, records);
  const missing: EvaluationDraftGap[] = [];
  const materials = records.filter(record => record.fact === "agent.materials").flatMap(record => (evidence.get(record.record_id) ?? []).flatMap(item => {
    const [kind, ...rest] = item.role.split(":"), material_id = rest.join(":");
    if (!material_id) return [];
    if (kind === "material" && item.status === "available") return [{ material_id, title: material_id, text: item.text }];
    missing.push({ what: "material", name: material_id, reason: item.status === "missing" ? unknownReasonForMissingEvidence(item.reason) : "evidence_missing" });
    return [];
  }));

  const calls = new Map<string, ObservationQueriedRecord[]>();
  for (const record of records) {
    if (record.fact !== "action.call" || !record.provider_id || typeof record.detail.action !== "string") continue;
    const key = JSON.stringify([record.provider_id, record.detail.action]);
    calls.set(key, [...calls.get(key) ?? [], record]);
  }
  const capabilities: EvaluationRecordedCapability[] = [];
  for (const [key, made] of calls) {
    const [provider_id, capability_id] = JSON.parse(key) as [string, string];
    // What the action is now is asked in its project, where it was called: a person's own client answers only for their own scope.
    const scoped = { ...caller, project_id }, view = await clientFor(scoped).discoverOne(scoped, { provider_id, capability_id });
    if (!view) { missing.push({ what: "capability", name: capability_id, reason: "evidence_missing" }); continue; }
    const inputs = made.map(record => scalarsOf(parsed(evidence.get(record.record_id)?.find(item => item.role === "input"))));
    // Only where the calls that kept their input differ does it say which answer belongs to which; one call's own wording is no condition for the
    // next time. A failed call keeps no input (S-18), so it never is one.
    const differ = new Set(made.flatMap((record, index) => record.outcome === "succeeded" ? [JSON.stringify(inputs[index])] : [])).size > 1;
    const answers = made.flatMap((record, index): EvaluationRecordedAnswer[] => {
      const when = differ && Object.keys(inputs[index]!).length ? { when: inputs[index]! } : {};
      if (record.outcome !== "succeeded") return [{ ...when, failure_class: typeof record.detail.failure_class === "string" ? record.detail.failure_class : "unclassified" }];
      const result = evidence.get(record.record_id)?.find(item => item.role === "result");
      if (result?.status === "available") return [{ ...when, output: parsed(result) }];
      missing.push({ what: "result", name: view.action.title, reason: result?.status === "missing" ? unknownReasonForMissingEvidence(result.reason) : "evidence_missing" });
      return [];
    });
    capabilities.push(recordedOf(view, answers));
  }
  return { materials, capabilities, missing };
}
