import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { InvalidateTarget, InvalidateTopic } from "@molis-ai/molis-work-contracts/platform/refresh";
import { sourceDeletedAt, type SourceRecord } from "./contract/sources.js";
import { isHandInSource } from "./hand-in-sources.js";

export type FeedChange = (kind: string, id: string, topics: readonly InvalidateTopic[]) => void;

/** Owned by one transaction, including when several pulls are waiting concurrently. */
export class FeedChanges {
  private readonly subjects = new Map<string, ActionSubject>();
  private readonly topics = new Map<InvalidateTopic, Set<string>>();

  readonly add: FeedChange = (kind, id, topics) => {
    const key = JSON.stringify([kind, id]);
    this.subjects.set(key, { kind, id });
    for (const topic of topics) {
      let keys = this.topics.get(topic);
      if (!keys) this.topics.set(topic, keys = new Set());
      keys.add(key);
    }
  };

  targets(): InvalidateTarget[] {
    const groups = new Map<string, { topics: InvalidateTopic[]; subjects: ActionSubject[] }>();
    for (const [topic, keys] of this.topics) {
      const sorted = [...keys].sort(), key = JSON.stringify(sorted);
      const group = groups.get(key);
      if (group) group.topics.push(topic);
      else groups.set(key, { topics: [topic], subjects: sorted.map(id => this.subjects.get(id)!) });
    }
    return [...groups.values()];
  }
}

function scheduled(source?: SourceRecord) {
  return source && !sourceDeletedAt(source) && source.enabled && source.status !== "paused" && source.status !== "disconnected"
    && source.schedule.mode === "interval" && source.schedule.enabled ? source.schedule.next_pull_at : null;
}

export function sourceTopics(previous: SourceRecord | undefined, source: SourceRecord): InvalidateTopic[] {
  const topics: InvalidateTopic[] = ["self"];
  const visible = !sourceDeletedAt(source), wasVisible = !!previous && !sourceDeletedAt(previous);
  const changedLabel = previous?.name !== source.name, changedStatus = previous?.status !== source.status;
  if (!isHandInSource(source.source_id) && (wasVisible !== visible || visible && (changedLabel || changedStatus ||
    previous?.updated_at !== source.updated_at || previous?.description !== source.description))) topics.push("search");
  const due = scheduled(source), wasDue = scheduled(previous);
  if (due !== wasDue || due && changedLabel) topics.push("overview");
  const fault = (row?: SourceRecord) => row && !sourceDeletedAt(row) && (row.status === "disconnected" || row.status === "error" ||
    row.last_error_code === "feed.auth_required" || row.last_outcome === "failed" && !!row.last_error_code);
  if (fault(previous) || fault(source)) topics.push("mainline");
  if (wasVisible !== visible || changedLabel || changedStatus || fault(previous) || fault(source)) topics.push("home");
  return topics;
}
