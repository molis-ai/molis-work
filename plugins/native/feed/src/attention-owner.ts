import type { AttentionApi } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import { FEED_PLUGIN_ID } from "./identity.js";
import type { FeedAttentionPort } from "./store/items/types.js";

/**
 * Feed's port over the host's Attention Module (a fixture's, where no platform serves Feed): every entry it writes or finds is recorded
 * under Feed's plugin UUID, as the platform's `services.attention` records it by itself (`createFeedRuntimePorts`).
 */
export function feedOwnedAttention(attention: AttentionApi): FeedAttentionPort {
  const own = (projectId: string) => attention.query.list(projectId).filter(entry => entry.owner_plugin_uuid === FEED_PLUGIN_ID);
  return {
    query: {
      list: own,
      get: (projectId, entryId) => attention.query.get(projectId, entryId),
      findForSubject: (projectId, subjectType, subjectId) => attention.query.findForSubject(projectId, subjectType, subjectId, FEED_PLUGIN_ID),
      seenForSubject: (projectId, subjectType, subjectId) => attention.query.findForSubject(projectId, subjectType, subjectId, FEED_PLUGIN_ID),
    },
    commands: {
      create: input => attention.commands.create({ ...input, owner_plugin_uuid: FEED_PLUGIN_ID }),
      ensureFeedItem: (projectId, itemId, reason, detail) => attention.commands.create({ project_id: projectId, owner_plugin_uuid: FEED_PLUGIN_ID,
        subject_type: "feed_item", subject_id: itemId, reason, detail }),
      setStatus: (projectId, entryId, status) => attention.commands.setStatus(projectId, entryId, status),
      deleteSubject: (projectId, subjectType, subjectId) => attention.commands.deleteSubject(projectId, subjectType, subjectId, FEED_PLUGIN_ID),
    },
  };
}
