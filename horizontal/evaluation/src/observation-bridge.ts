import {
  actionInputRevision,
  actionResultSubject,
  type ActionCallContext,
  type ActionClient,
  type ActionReference,
  type ActionView,
} from "@molis-ai/molis-work-contracts/platform/actions";
import {
  EVALUATION_PROVIDER_ID,
  type EvaluationDraftGap,
  type EvaluationRecordedAnswer,
  type EvaluationRecordedCapability,
  type EvaluationRunView,
  type EvaluationSampleDraft,
  type EvaluationSampleDraftInput,
  type EvaluationSampleInput,
  type EvaluationSampleView,
} from "@molis-ai/molis-work-contracts/services/evaluation";
import {
  OBSERVATION_EVIDENCE_LIST_MAX_RECORDS,
  OBSERVATION_FAILURE_CLASSES,
  OBSERVATION_PROVIDER_ID,
  observationActions,
  type ObservationCoverageGetInput,
  type ObservationCoverageGetOutput,
  type ObservationEvidenceItemView,
  type ObservationEvidenceListOutput,
  type ObservationHoldListOutput,
  type ObservationHoldPutResult,
  type ObservationHoldReleaseResult,
  type ObservationHoldView,
  type ObservationQueriedRecord,
  type ObservationQueryInput,
  type ObservationQueryOutput,
  type ObservationSummary,
  type ObservationSummaryInput,
  type ObservationSummaryTotals,
} from "@molis-ai/molis-work-contracts/services/observation";
import { isActionCommandRecord, MISSING_EVIDENCE } from "./unknown-and-funnel.js";

function obsRef(action: { readonly capability_id: string }): ActionReference {
  return { capability_id: action.capability_id, provider_id: OBSERVATION_PROVIDER_ID };
}

export function effectiveQueryForSample(
  sample: Pick<EvaluationSampleView, "project_id" | "query" | "window">,
  extra?: Partial<ObservationQueryInput>,
): ObservationQueryInput {
  return {
    ...sample.query,
    ...(sample.query.project_id === undefined && !sample.query.all_projects && sample.project_id !== undefined
      ? { project_id: sample.project_id }
      : {}),
    ...(sample.query.since === undefined && sample.window?.since ? { since: sample.window.since } : {}),
    ...(sample.query.until === undefined && sample.window?.until ? { until: sample.window.until } : {}),
    ...extra,
    use: "evaluation",
  };
}

export async function queryAllObservationRecords(
  client: ActionClient,
  nestedCaller: ActionCallContext,
  query: ObservationQueryInput,
): Promise<readonly ObservationQueriedRecord[]> {
  // `limit` is the caller's explicit ceiling. Without one, read the whole sample instead of silently stopping at the
  // observation action's page size: a large work is still one work, and a truncated prefix must not pass (PWA-51, OCL-14).
  const maxTotal = query.limit ?? Number.POSITIVE_INFINITY;
  const collected: ObservationQueriedRecord[] = [];
  let afterSeq = query.after_seq;
  while (collected.length < maxTotal) {
    const remaining = maxTotal - collected.length;
    const pageLimit = Number.isFinite(remaining) ? Math.min(500, remaining) : 500;
    const page = await client.invoke(nestedCaller, obsRef(observationActions.recordsQuery), {
      ...query,
      ...(afterSeq !== undefined ? { after_seq: afterSeq } : {}),
      limit: pageLimit,
      use: "evaluation",
    }) as ObservationQueryOutput;
    collected.push(...page.records);
    if (!page.has_more || page.next_seq === null || page.records.length === 0) break;
    afterSeq = page.next_seq;
  }
  return collected;
}

/**
 * Count exactly the records one run read, within the sample's own scope (`observation.records.summarize`). No records is no call: there is
 * nothing to count.
 */
export async function summarizeRunRecords(client: ActionClient, nestedCaller: ActionCallContext, sample: Pick<EvaluationSampleView, "project_id" | "query" | "window">,
  records: readonly ObservationQueriedRecord[]): Promise<ObservationSummaryTotals | undefined> {
  if (!records.length) return undefined;
  const { project_id, all_projects } = effectiveQueryForSample(sample);
  return summarizeRecords(client, nestedCaller, {
    record_ids: records.map(record => record.record_id),
    ...(project_id === undefined ? {} : { project_id }), ...(all_projects === undefined ? {} : { all_projects }),
  });
}

/** The platform's one count over what these conditions select, as an evaluation reads it. */
export async function summarizeRecords(client: ActionClient, caller: ActionCallContext, of: ObservationSummaryInput): Promise<ObservationSummaryTotals> {
  return (await client.invoke(caller, obsRef(observationActions.recordsSummarize), { ...of, use: "evaluation", include_simulated: true } satisfies ObservationSummaryInput) as ObservationSummary).totals;
}

/**
 * Count the records several attempts actually cited: each attempt as a group, and all of them together with nothing counted twice. The caller's
 * current observation scope and evaluation-use grant apply, including to a replay. A sample can be removed and registered again under the same ID
 * and version, so its current pins, and the accumulated sample hold, cannot supply missing members of a historical attempt.
 */
export async function summarizeRunEvidence(client: ActionClient, caller: ActionCallContext, runs: readonly EvaluationRunView[]):
  Promise<{ readonly totals?: ObservationSummaryTotals; readonly byRun: ReadonlyMap<string, ObservationSummaryTotals> }> {
  if (!runs.length) return { byRun: new Map() };
  const record_sets = runs.map(run => ({ id: run.run_id, record_ids: [...new Set(run.replay?.replay_record_ids
    ?? run.expectation_results.flatMap(expectation => expectation.evidence_refs.map(ref => ref.record_id)))] }));
  const summary = await client.invoke(caller, obsRef(observationActions.recordsSummarize), {
    group_by: "record_set", record_sets, use: "evaluation", all_projects: true, include_simulated: true,
  } satisfies ObservationSummaryInput) as ObservationSummary;
  return { totals: summary.totals, byRun: new Map(summary.groups.map(group => [group.key, group])) };
}

export async function fetchObservationEvidenceMap(
  client: ActionClient,
  nestedCaller: ActionCallContext,
  records: readonly ObservationQueriedRecord[],
): Promise<ReadonlyMap<string, readonly ObservationEvidenceItemView[]>> {
  // One call per page of records instead of one per record (BL-evaluation-read-cost); observation still checks each record.
  const ids = [...new Set(records.filter(record => record.evidence.length > 0).map(record => record.record_id))];
  const map = new Map<string, readonly ObservationEvidenceItemView[]>();
  for (let offset = 0; offset < ids.length; offset += OBSERVATION_EVIDENCE_LIST_MAX_RECORDS) {
    const out = await client.invoke(nestedCaller, obsRef(observationActions.evidenceList), {
      record_ids: ids.slice(offset, offset + OBSERVATION_EVIDENCE_LIST_MAX_RECORDS),
      use: "evaluation",
    }) as ObservationEvidenceListOutput;
    for (const record of out.records) map.set(record.record_id, record.items);
  }
  return map;
}

export interface CommandReceipt {
  readonly kind: string;
  readonly id: string;
  readonly revision: string;
  readonly previousRevision?: string | number;
}

function jsonEvidence(items: readonly ObservationEvidenceItemView[], role: string): unknown {
  const item = items.find(entry => entry.role === role);
  if (item?.status !== "available" || item.redacted || item.media_type !== "application/json") return;
  try { return JSON.parse(item.text); } catch { return; }
}

/** Interpret only an already retained success against its own provider's versioned result declaration. */
export async function readRetryReceipts(clientFor: (caller: ActionCallContext) => ActionClient, caller: ActionCallContext,
  records: readonly ObservationQueriedRecord[], evidenceByRecord: ReadonlyMap<string, readonly ObservationEvidenceItemView[]>): Promise<Map<string, CommandReceipt>> {
  const receipts = new Map<string, CommandReceipt>();
  const commands = records.filter(r => isActionCommandRecord(r));
  const failures = commands.filter(r => r.outcome === "failed" || r.outcome === "refused");
  for (const record of commands) {
    if (record.outcome !== "succeeded" || !record.provider_id || !failures.some(failed => failed.project_id === record.project_id
      && failed.work.call_id === record.work.call_id && failed.detail.action === record.detail.action && failed.provider_id === record.provider_id)) continue;
    const action = typeof record.detail.action === "string" ? record.detail.action.trim() : "";
    if (!action) continue;
    const scoped = { ...caller, project_id: record.project_id };
    const view = await clientFor(scoped).discoverOne(scoped, { capability_id: action, provider_id: record.provider_id });
    if (!view?.action.result_subject) continue;
    const items = evidenceByRecord.get(record.record_id) ?? [];
    const result = actionResultSubject(view.action, undefined, jsonEvidence(items, "result"));
    if (!result?.revision) continue;
    const previousRevision = actionInputRevision(view.action, jsonEvidence(items, "input"), result.subject.id);
    receipts.set(record.record_id, { ...result.subject, revision: result.revision, previousRevision });
  }
  return receipts;
}

/**
 * Refuses (`observation.use_disabled`) unless the person lets their work records be used for evaluation (S-evaluation-isolation ④). A question done in
 * an environment of its own reads none of their records, but that switch is how they turn evaluation off, so it is asked all the same.
 */
export async function assertEvaluationUse(client: ActionClient, nestedCaller: ActionCallContext): Promise<void> {
  await client.invoke(nestedCaller, obsRef(observationActions.coverageGet), { use: "evaluation", all_projects: true } satisfies ObservationCoverageGetInput);
}

export async function readObservationCoverage(
  client: ActionClient,
  nestedCaller: ActionCallContext,
  sample: Pick<EvaluationSampleView, "project_id" | "query" | "window">,
): Promise<ObservationCoverageGetOutput> {
  const scope = sample.query.all_projects
    ? { all_projects: true }
    : sample.project_id !== undefined
      ? { project_id: sample.project_id }
      : sample.query.project_id !== undefined
        ? { project_id: sample.query.project_id }
        : { all_projects: true };
  const since = sample.query.since ?? sample.window?.since;
  const until = sample.query.until ?? sample.window?.until;
  return await client.invoke(nestedCaller, obsRef(observationActions.coverageGet), {
    use: "evaluation" as const, ...scope,
    ...(since ? { since } : {}), ...(until ? { until } : {}),
  }) as ObservationCoverageGetOutput;
}

export async function resolveSampleHoldRecordIds(
  client: ActionClient,
  nestedCaller: ActionCallContext,
  sample: Pick<EvaluationSampleInput, "project_id" | "query" | "window" | "pinned_record_ids">,
): Promise<readonly string[]> {
  if (sample.pinned_record_ids !== undefined) {
    if (sample.pinned_record_ids.length === 0) await readObservationCoverage(client, nestedCaller, sample);
    return sample.pinned_record_ids;
  }
  const records = await queryAllObservationRecords(client, nestedCaller, effectiveQueryForSample(sample));
  return records.map(r => r.record_id);
}

function sampleHoldSeries(sampleId: string) {
  return { owner: EVALUATION_PROVIDER_ID, sample_id_prefix: `${sampleId}@`, hold_id_prefix: `eval:${sampleId}:v` };
}

export function sampleHoldTarget(sampleId: string, version: number, holdId?: string) {
  const series = sampleHoldSeries(sampleId);
  return { hold_id: holdId ?? series.hold_id_prefix + version, owner: series.owner, sample_id: series.sample_id_prefix + version };
}

export async function readSampleHold(client: ActionClient, caller: ActionCallContext, sample: Pick<EvaluationSampleView, "sample_id" | "version">): Promise<ObservationHoldView | undefined> {
  const target = sampleHoldTarget(sample.sample_id, sample.version);
  const result = await client.invoke(caller, obsRef(observationActions.holdsList), {
    sample_id: target.sample_id, include_expired: true,
  }) as ObservationHoldListOutput;
  return result.holds.find(hold => hold.owner === target.owner && hold.hold_id === target.hold_id);
}

export async function commitEvaluationSampleHold(
  client: ActionClient,
  nestedCaller: ActionCallContext,
  target: ReturnType<typeof sampleHoldTarget>,
  details: Partial<Pick<ObservationHoldView, "note" | "project_id" | "expires_at">>,
  recordIds: readonly string[],
  append: boolean,
): Promise<ObservationHoldView> {
  const result = await client.invoke(nestedCaller, obsRef(observationActions.holdsPut), {
    ...target, require_same_identity: true, append_records: append, record_ids: recordIds,
    ...(details.note !== undefined ? { note: details.note } : {}),
    ...(details.project_id !== undefined ? { project_id: details.project_id } : {}),
    ...(details.expires_at !== undefined ? { expires_at: details.expires_at } : {}),
  }) as ObservationHoldPutResult;
  return result.hold;
}

export async function releaseEvaluationSampleHolds(
  client: ActionClient,
  nestedCaller: ActionCallContext,
  targets: readonly ReturnType<typeof sampleHoldTarget>[],
  sample?: { readonly sample_id: string; readonly version?: number },
): Promise<readonly string[]> {
  const series = sample && sample.version === undefined ? sampleHoldSeries(sample.sample_id) : undefined;
  const exact = sample?.version === undefined ? targets : [...targets, sampleHoldTarget(sample.sample_id, sample.version)];
  if (!exact.length && !series) return [];
  const result = await client.invoke(nestedCaller, obsRef(observationActions.holdsRelease), {
    targets: exact, ...(series ? { version_series: series } : {}),
  }) as ObservationHoldReleaseResult;
  return result.released_hold_ids;
}

type Scalars = NonNullable<EvaluationRecordedAnswer["when"]>;
const scalarsOf = (value: unknown): Scalars => value === null || typeof value !== "object" || Array.isArray(value) ? {}
  : Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string | number | boolean] => ["string", "number", "boolean"].includes(typeof entry[1])));

const parsedEvidence = (item: ObservationEvidenceItemView | undefined): unknown => {
  if (item?.status !== "available") return undefined;
  try { return JSON.parse(item.text); } catch { return item.text; }
};

/**
 * The memories whose words the model was handed, by ID, in the order they came: those in a request of its that was answered, and those whose
 * words came back when it opened its memories itself. One only named there has its words in a request, or was never handed over.
 */
export function memoriesGiven({ records, evidence }: { readonly records: readonly ObservationQueriedRecord[]; readonly evidence: ReadonlyMap<string, readonly ObservationEvidenceItemView[]> }): readonly string[] {
  const opened = (record: ObservationQueriedRecord): readonly string[] => {
    const result = parsedEvidence(evidence.get(record.record_id)?.find(item => item.role === "result")) as { readonly items?: unknown } | undefined;
    return Array.isArray(result?.items) ? result.items.flatMap((item: { readonly memory_id?: unknown; readonly text?: unknown }) => typeof item?.memory_id === "string" && typeof item.text === "string" ? [item.memory_id] : []) : [];
  };
  return [...new Set(records.filter(record => record.outcome === "succeeded").flatMap(record =>
    record.fact === "agent.memory" && record.stage === "context" ? record.subjects.flatMap(subject => subject.kind === "memory" ? [subject.id] : [])
      : record.fact === "agent.tool" && record.stage === "list-memories" ? opened(record) : []))];
}

/** Whether looking for memories failed for one of these rounds, as it opened or when its AI looked them up. One stopped with its round did not fail. */
export const recallFailed = ({ records }: { readonly records: readonly ObservationQueriedRecord[] }): boolean => records.some(({ fact, stage, outcome, detail }) =>
  fact === "agent.tool" && stage === "list-memories" && outcome === "failed"
  || fact === "agent.memory" && stage === "recalled" && (detail.retrieval === "failed" || detail.retrieval === "timeout" || detail.retrieval === "unavailable"));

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
    missing.push({ what: "material", name: material_id, reason: MISSING_EVIDENCE });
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
    const inputs = made.map(record => scalarsOf(parsedEvidence(evidence.get(record.record_id)?.find(item => item.role === "input"))));
    // Only where the calls that kept their input differ does it say which answer belongs to which; one call's own wording is no condition for the
    // next time. A failed call keeps no input (S-18), so it never is one.
    const differ = new Set(made.flatMap((record, index) => record.outcome === "succeeded" ? [JSON.stringify(inputs[index])] : [])).size > 1;
    const answers = made.flatMap((record, index): EvaluationRecordedAnswer[] => {
      const when = differ && Object.keys(inputs[index]!).length ? { when: inputs[index]! } : {};
      if (record.outcome !== "succeeded") return [{ ...when, failure_class: OBSERVATION_FAILURE_CLASSES.find(sort => sort === record.detail.failure_class) ?? "unclassified" }];
      const result = evidence.get(record.record_id)?.find(item => item.role === "result");
      if (result?.status === "available") return [{ ...when, output: parsedEvidence(result) }];
      missing.push({ what: "result", name: view.action.title, reason: MISSING_EVIDENCE });
      return [];
    });
    capabilities.push(recordedOf(view, answers));
  }
  return { materials, capabilities, missing };
}
