import type { MemoryPage, MemoryRecord, MemoryMeta, MemorySourceIdentity, MemorySourceSnapshot } from "@prologue/sdk";
import type { AgentMemoryPage, AgentMemoryEntry as Entry, AgentMemoryMeta as Meta, AgentMemoryCandidateEntry as Candidate, AgentMemorySourceIdentity, AgentMemorySourceSnapshot } from "@molis-ai/molis-work-contracts/services/agent-host";

type SdkMeta = MemoryMeta;
/** The SDK boundary owns the complete value translation, shared by public reads and promotion callbacks. */
export const sourceIdentityView = (source: MemorySourceIdentity): AgentMemorySourceIdentity => ({ event_id: source.eventId, version: source.version,
  speaker: { ...source.speaker }, derivation: source.derivation, occurred_at_ms: source.occurredAtMs,
  ...(source.about ? { about: { event_id: source.about.eventId, version: source.about.version } } : {}) });
export const sourceSnapshotView = (source: MemorySourceSnapshot): AgentMemorySourceSnapshot => ({ ...sourceIdentityView(source), text: source.text });
export const sourceIdentityToSdk = (source: AgentMemorySourceIdentity): MemorySourceIdentity => ({ eventId: source.event_id, version: source.version,
  speaker: { ...source.speaker }, derivation: source.derivation, occurredAtMs: source.occurred_at_ms,
  ...(source.about ? { about: { eventId: source.about.event_id, version: source.about.version } } : {}) });

/**
 * Work's three applicability dimensions as the SDK's generic tags: one fixed key each. The SDK intersects across keys and
 * unions within one, as the dimensions always did. An object is its exact (plugin, kind, id) triple, kept as JSON text.
 */
const TAG_PLUGIN = "plugin", TAG_KIND = "object-kind", TAG_OBJECT = "object";
interface Dimensions { plugins?: string[]; object_kinds?: string[]; objects?: { plugin_id: string; kind: string; id: string }[] }
export const dimensionTags = (dimensions: { readonly plugins?: readonly string[]; readonly object_kinds?: readonly string[];
  readonly objects?: readonly { plugin_id: string; kind: string; id: string }[] }): Record<string, string[]> => ({
  ...(dimensions.plugins ? { [TAG_PLUGIN]: [...dimensions.plugins] } : {}),
  ...(dimensions.object_kinds ? { [TAG_KIND]: [...dimensions.object_kinds] } : {}),
  ...(dimensions.objects ? { [TAG_OBJECT]: dimensions.objects.map(obj => JSON.stringify([obj.plugin_id, obj.kind, obj.id])) } : {}),
});
const objectOf = (text: string) => {
  const triple: unknown = JSON.parse(text);
  if (!Array.isArray(triple) || triple.length !== 3 || !triple.every(part => typeof part === "string")) throw new Error("Invalid stored memory audience tuple");
  return { plugin_id: triple[0] as string, kind: triple[1] as string, id: triple[2] as string };
};
export const tagDimensions = (tags: Readonly<Record<string, readonly string[]>> | undefined): Dimensions => ({
  ...(tags?.[TAG_PLUGIN] ? { plugins: [...tags[TAG_PLUGIN]] } : {}),
  ...(tags?.[TAG_KIND] ? { object_kinds: [...tags[TAG_KIND]] } : {}),
  ...(tags?.[TAG_OBJECT] ? { objects: tags[TAG_OBJECT].map(objectOf) } : {}),
});

export const toSdkMemoryMeta = (meta: Meta): SdkMeta => ({
  ...(meta.classification ? { classification: structuredClone(meta.classification) } : {}),
  ...(meta.session_ref ? { sessionRef: { ...meta.session_ref } } : {}),
  ...(meta.kind !== undefined ? { kind: meta.kind } : {}), ...(meta.source !== undefined ? { source: meta.source } : {}), ...(meta.basis !== undefined ? { basis: meta.basis } : {}),
  ...(meta.applies_when ? { appliesWhen: { ...(meta.applies_when.plugins || meta.applies_when.object_kinds || meta.applies_when.objects ? { tags: dimensionTags(meta.applies_when) } : {}),
    ...(meta.applies_when.task !== undefined ? { task: meta.applies_when.task } : {}),
    ...(meta.applies_when.from_ms !== undefined ? { fromMs: meta.applies_when.from_ms } : {}), ...(meta.applies_when.until_ms !== undefined ? { untilMs: meta.applies_when.until_ms } : {}) } } : {}),
  ...(meta.evidence ? { evidence: meta.evidence.map(one => ({ kind: one.kind, ...(one.text !== undefined ? { text: one.text } : {}), ...(one.ref !== undefined ? { ref: one.ref } : {}), ...(one.at_ms !== undefined ? { atMs: one.at_ms } : {}) })) } : {}),
  ...(meta.expires_at_ms !== undefined ? { expiresAtMs: meta.expires_at_ms } : {}), ...(meta.approved_by ? { approvedBy: meta.approved_by } : {}),
  ...(meta.namespace !== undefined ? { namespace: meta.namespace } : {}),
});
export const fromSdkMemoryMeta = (meta: SdkMeta): Meta => ({
  ...(meta.classification ? { classification: { scenes: [...meta.classification.scenes], lifecycle: meta.classification.lifecycle,
    ...(meta.classification.extra ? { extra: Object.fromEntries(Object.entries(meta.classification.extra).map(([key, values]) => [key, [...values]])) } : {}) } } : {}),
  ...(meta.sessionRef ? { session_ref: { ...meta.sessionRef } } : {}),
  ...(meta.kind !== undefined ? { kind: meta.kind } : {}), ...(meta.source !== undefined ? { source: meta.source } : {}), ...(meta.basis !== undefined ? { basis: meta.basis } : {}),
  ...(meta.appliesWhen ? { applies_when: { ...tagDimensions(meta.appliesWhen.tags), ...(meta.appliesWhen.task !== undefined ? { task: meta.appliesWhen.task } : {}),
    ...(meta.appliesWhen.fromMs !== undefined ? { from_ms: meta.appliesWhen.fromMs } : {}), ...(meta.appliesWhen.untilMs !== undefined ? { until_ms: meta.appliesWhen.untilMs } : {}) } } : {}),
  ...(meta.evidence ? { evidence: meta.evidence.map(one => ({ kind: one.kind, ...(one.text !== undefined ? { text: one.text } : {}), ...(one.ref !== undefined ? { ref: one.ref } : {}), ...(one.atMs !== undefined ? { at_ms: one.atMs } : {}) })) } : {}),
  ...(meta.expiresAtMs !== undefined ? { expires_at_ms: meta.expiresAtMs } : {}), ...(meta.approvedBy ? { approved_by: { ...meta.approvedBy } } : {}),
  ...(meta.namespace !== undefined ? { namespace: meta.namespace } : {}),
});
export const memoryView = (entry: MemoryRecord): Entry => ({ memory_id: entry.ref.id, scope: entry.scope as Entry["scope"], owner: entry.owner,
  text: entry.text, origin: entry.origin, tags: [...entry.tags], version: entry.version, meta: fromSdkMemoryMeta(entry.meta ?? {}),
  tombstoned: entry.tombstoned === true,
  ...(entry.disabled ? { disabled: { ...(entry.disabled.reason === undefined ? {} : { reason: entry.disabled.reason }), at_ms: entry.disabled.atMs } } : {}),
  ...(entry.key ? { key: { ...entry.key } } : {}),
  created_at_ms: entry.createdAtMs ?? 0, updated_at_ms: entry.updatedAtMs ?? 0 });
export const candidateView = (item: MemoryRecord): Candidate => ({ candidate_id: item.ref.id, version: item.version,
  ...(item.replacement ? { replacement: { memory_id: item.replacement.ref.id, expected_version: item.replacement.expectedVersion } } : {}),
  ...(item.suggestedBasis === undefined ? {} : { suggested_basis: item.suggestedBasis }),
  ...(item.sources ? { sources: item.sources.map(sourceIdentityView) } : {}), scope: item.scope as Candidate["scope"], owner: item.owner,
  text: item.text, origin: item.origin, tags: [...item.tags], meta: fromSdkMemoryMeta(item.meta), created_at_ms: item.createdAtMs });

/** Translate the whole management page without changing its cursor, counts or hidden costs. */
export function memoryPageView(page: MemoryPage): AgentMemoryPage {
  return { ...page, items: page.items.map(memoryView), cost: {
    directory_entries: page.cost.directoryEntries, directory_enumerations: page.cost.directoryEnumerations,
    directory_traversal: page.cost.directoryTraversal, metadata_reads: page.cost.metadataReads, body_reads: page.cost.bodyReads,
  } };
}
