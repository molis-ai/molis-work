// The 2026-12-10 ruling bounds name and topic entry in the browser. API writes accept the full text.
export interface DiscussionTopicSummary {
  readonly id: string;
  readonly title: string;
  readonly updated_at: string;
  readonly reply_count?: number;
  readonly source_message_id?: string | null;
}

/** Sorts open discussion topics unread-first, then by most recent activity (`updated_at` desc). */
export function sortDiscussionTopics<T extends DiscussionTopicSummary>(
  topics: readonly T[],
  unread: Readonly<Record<string, boolean | number>> = {},
): T[] {
  return [...topics].sort((a, b) => {
    const aUnread = Boolean(unread[a.id]) ? 1 : 0;
    const bUnread = Boolean(unread[b.id]) ? 1 : 0;
    if (aUnread !== bUnread) return bUnread - aUnread;
    return String(b.updated_at || "").localeCompare(String(a.updated_at || ""));
  });
}
