import type { AgentReviewRow } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { BackgroundTasksReadResult, HomeBackgroundTasksReadResult, WorkLineReadResult } from "@molis-ai/molis-work-contracts/services/mainline";
import type { PersonNotifications } from "@molis-ai/molis-work-contracts/services/notifications";

/** What one `/api/attention` read says. A part left out was not read that time. */
export interface AttentionRead {
  readonly line?: WorkLineReadResult | null;
  readonly tasks?: BackgroundTasksReadResult | null;
  readonly background_tasks?: HomeBackgroundTasksReadResult | null;
  readonly notifications?: PersonNotifications | null;
}

/**
 * What waits on the person, read once for a page and kept in this one place (batch 122). `shell/attention.ts` is its only writer: it reads
 * `/api/attention` when the Host says something changed, keeps the answer here and then says so on the page (`molis-work:attention`).
 * Whoever shows some of it asks here instead of keeping a copy, so what was answered in one place is gone from every other with the
 * same read. The bar, the page of matters, the list of notifications and the cards beside a page all draw from it.
 */
export interface AttentionStore {
  /** The latest of each part; a part that was not read the last time stays as it was. */
  read(): AttentionRead;
  keep(next: AttentionRead): void;
  /** The approvals that wait in this project, read once for a change however many places show one. `again`: asked anew, after an answer or on a timer. */
  reviews(route: string, again?: boolean): Promise<readonly AgentReviewRow[]>;
}

function createAttentionStore(): AttentionStore {
  let latest: AttentionRead = {}, held: { route: string; rows: Promise<readonly AgentReviewRow[]> } | undefined;
  return {
    read: () => latest,
    keep(next) {
      latest = { ...latest, ...Object.fromEntries(Object.entries(next).filter(([, value]) => value !== undefined)) };
      held = undefined;
    },
    reviews(route, again = false) {
      if (held && held.route === route && !again) return held.rows;
      const rows = molisWorkRequest<{ reviews?: AgentReviewRow[] }>(route + "/api/agent/reviews?status=pending").then(result => result.reviews ?? []), mine = held = { route, rows };
      // One that failed is asked again by the next who wants it.
      rows.catch(() => { if (held === mine) held = undefined; });
      return rows;
    },
  };
}

/**
 * Whether the line is read for the whole project and not only for the matter in hand. The person says so with the bar's own switch
 * (`workLineScope`); the page of matters asks for it while it is in view (`workLineWhole`), which leaves their choice as it was.
 */
export const lineIsWhole = (): boolean => document.body.dataset.workLineScope === "project" || document.body.dataset.workLineWhole !== undefined;

declare global { var molisWorkAttention: AttentionStore | undefined; }
/** The page's programs are bundles of their own and share one store. */
export const attentionStore = (): AttentionStore => globalThis.molisWorkAttention ??= createAttentionStore();
