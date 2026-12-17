import type { PluginSyncProjection, PluginSyncProjector } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { FEED_CONTENT_REPLICA_ID } from "./contract/feed.js";
import { SIGNAL_CONTENT_REPLICA_ID } from "./contract/signals.js";
import { isFeedBodyRef } from "./content-ledger.js";
import { feedRuleCollection } from "./replication.js";
import { feedBodyHolder, PROJECT_BODY_BATCH_SIZE } from "./history-pages.js";
import { messageSections, sourceSections } from "./sync-sections.js";

export interface FeedSyncBodyGroup {
  readonly source_id: string;
  readonly refs: readonly string[];
}

export interface FeedSyncHooks {
  /** Registers synced evidence bodies in Feed's Home reference ledger for this project. */
  holdSyncedBodies?(groups: readonly FeedSyncBodyGroup[]): Promise<void>;
  /** Wakes background reconciliation after synced message rows are applied or recovered. */
  onBodiesApplied?(): void;
  /** Re-arms due registrations after synced source rows are applied or recovered. */
  onSourcesApplied?(): void;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function asRows(value: unknown): readonly Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(asRecord).filter((row): row is Record<string, unknown> => row !== null) : [];
}

function parseStringArray(raw: unknown): string[] {
  if (typeof raw !== "string") return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function addRef(byHolder: Map<string, Set<string>>, sourceId: unknown, ref: unknown): void {
  if (typeof ref !== "string" || !isFeedBodyRef(ref)) return;
  const holder = feedBodyHolder(sourceId);
  let refs = byHolder.get(holder);
  if (!refs) {
    refs = new Set<string>();
    byHolder.set(holder, refs);
  }
  refs.add(ref);
}

/** Extracts all evidence body references grouped by holder source_id from a decoded `project_feed` payload. */
function extractMessageBodyGroups(value: unknown): FeedSyncBodyGroup[] {
  const wire = asRecord(value);
  const facts = asRecord(wire?.facts);
  if (!facts) return [];
  const byHolder = new Map<string, Set<string>>();

  const feedContent = asRecord(facts[FEED_CONTENT_REPLICA_ID]);
  if (feedContent) {
    const itemSource = new Map<string, unknown>();
    for (const item of asRows(feedContent.feed_items)) {
      if (typeof item.item_id === "string") {
        itemSource.set(item.item_id, item.source_id);
      }
    }
    for (const material of asRows(feedContent.feed_materials)) {
      const sourceId = typeof material.item_id === "string" ? itemSource.get(material.item_id) : null;
      addRef(byHolder, sourceId, material.content_ref);
    }
  }

  const signalContent = asRecord(facts[SIGNAL_CONTENT_REPLICA_ID]);
  if (signalContent) {
    const signalSource = new Map<string, unknown>();
    for (const signal of asRows(signalContent.signals)) {
      if (typeof signal.signal_id === "string") {
        signalSource.set(signal.signal_id, signal.source_id);
      }
      for (const ref of parseStringArray(signal.content_refs_json)) {
        addRef(byHolder, signal.source_id, ref);
      }
    }
    for (const revision of asRows(signalContent.signal_revisions)) {
      if (typeof revision.draft_json !== "string") continue;
      try {
        const draft = asRecord(JSON.parse(revision.draft_json));
        if (!draft || !Array.isArray(draft.content_refs)) continue;
        const sourceId = typeof revision.signal_id === "string"
          ? (signalSource.get(revision.signal_id) ?? draft.source_id)
          : draft.source_id;
        for (const ref of draft.content_refs) {
          addRef(byHolder, sourceId, ref);
        }
      } catch {
        // Invalid drafts are rejected by the section validator before this point.
      }
    }
  }

  const groups: FeedSyncBodyGroup[] = [];
  for (const [sourceId, refSet] of [...byHolder.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const refs = [...refSet].sort();
    for (let offset = 0; offset < refs.length; offset += PROJECT_BODY_BATCH_SIZE) {
      groups.push({ source_id: sourceId, refs: refs.slice(offset, offset + PROJECT_BODY_BATCH_SIZE) });
    }
  }
  return groups;
}

export const feedSyncProjection: PluginSyncProjector = (id, scope) => {
  switch (id) {
    case "capture_rules": return { records: feedRuleCollection(scope.projectId) };
    case "source_descriptions": return { sections: sourceSections };
    case "messages": return { sections: messageSections };
    default: throw new ActionError("actions.input_invalid", "Undeclared Feed sync collection", { text_key: "common.error.invalid" });
  }
};

export function liveFeedProjections(hooks: FeedSyncHooks): Record<string, PluginSyncProjection> {
  return {
    source_descriptions: { sections: sourceSections, afterApply: hooks.onSourcesApplied },
    messages: { sections: messageSections, afterApply: hooks.onBodiesApplied,
      ...(hooks.holdSyncedBodies ? { async holdContent(value: unknown) {
        const groups = extractMessageBodyGroups(value);
        if (!groups.length) return false;
        await hooks.holdSyncedBodies!(groups);
        return true;
      } } : {}),
    },
  };
}
