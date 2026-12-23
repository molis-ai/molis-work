import { existsSync } from "node:fs";
import { type NotificationLevel, REMINDER_CHANNEL_ID } from "@molis-ai/molis-work-contracts/platform/notifications";
import type { AssistantNotice } from "@molis-ai/molis-work-contracts/services/assistant";
import type { NotificationState } from "@molis-ai/molis-work-contracts/services/notifications";
import { NOTIFICATION_HOME_TABLES, Notifications } from "@molis-ai/molis-work-service-notifications";
import { homeSqlitePath, openHomeBlockDatabase } from "@molis-ai/molis-work-storage";
import type { SavedFailure } from "../assistant/assistant-errors.js";
import { attentionChanged } from "../attention-reader.js";

/** What a notification says, as the page's list takes it. */
type NoticeContent = Omit<AssistantNotice, "held" | "notice_id" | "created_at" | "work_id" | "text"> & { text: AssistantNotice["text"] & { failure?: SavedFailure } };
export type StoredNotice = NoticeContent & Pick<AssistantNotice, "notice_id" | "created_at" | "work_id">;
export type NewNotice = NoticeContent & Pick<AssistantNotice, "work_id">;

const PLATFORM = "system.platform";

/** The kinds the platform and the Assistant have of their own, each with its owner and the level it starts at (125.md, plan-125-3a). */
const OWN_KINDS = {
  /** Work that goes on only once the person has answered. */
  confirm: { owner: PLATFORM, recommended: "strong", waits: true },
  done: { owner: PLATFORM, recommended: "gentle" },
  stuck: { owner: PLATFORM, recommended: "gentle" },
  /** A connection or a plugin that needs a hand. */
  upkeep: { owner: PLATFORM, recommended: "gentle" },
  "directory-read": { owner: PLATFORM, recommended: "gentle" },
  /** Something new elsewhere that touches what the person is doing. */
  related: { owner: "system.assistant", recommended: "gentle" },
} as const satisfies Record<string, { owner: string; recommended: NotificationLevel; waits?: true }>;
export type OwnKind = keyof typeof OWN_KINDS;

/** Which of a conversation's notices are meant, or one notice. */
export type NoticeTarget = { readonly notice_id: string } | { readonly work_id: string; readonly kinds?: readonly OwnKind[] };

/** The person's notifications as the Host says and shows them. Every page hears a change: notices are the person's, not one space's. */
export class PersonNotices {
  readonly #all: Notifications<NoticeContent>;

  constructor(db: ReturnType<typeof openHomeBlockDatabase>, now?: () => Date) {
    this.#all = new Notifications(db, { changed: () => attentionChanged(null), ...(now ? { now } : {}) });
  }

  /** Says it once: true when the person has not been told this yet. `space` is where it happened, null when it is nowhere in particular. */
  raise(kind: OwnKind, space: string | null, notice: NewNotice, key: string): boolean {
    const { owner, ...level } = OWN_KINDS[kind], { work_id, ...content } = notice;
    return this.#all.post({ owner_id: owner, partition_id: space, channel_id: kind, key, content, ...level,
      ...(work_id === undefined ? {} : { work_id }), ...(notice.open ? { object_id: notice.open.id } : {}) }).outcome !== "same";
  }

  /** A plugin's reminder whose time has come, under the kind every plugin has. */
  remind(source: { readonly plugin_id: string; readonly install_id: string; readonly partition_id: string }, content: NoticeContent, key: string): boolean {
    return this.#all.post({ owner_id: source.plugin_id, install_id: source.install_id, partition_id: source.partition_id, channel_id: REMINDER_CHANNEL_ID,
      recommended: "strong", key, content, ...(content.open ? { object_id: content.open.id } : {}) }).outcome !== "same";
  }

  /** Whether the platform ever told this, under whichever of its kinds. */
  told(space: string | null, key: string): boolean { return this.#all.told(PLATFORM, space, key); }

  /** What the person has not seen, newest first. */
  open(): StoredNotice[] {
    return this.#all.unseen().filter(row => row.level === "strong" || row.level === "gentle")
      .map(({ content, notification_id, arrived_at, work_id }) => ({ ...content, notice_id: notification_id, created_at: arrived_at, ...(work_id === undefined ? {} : { work_id }) }));
  }

  settle(target: NoticeTarget, state: Exclude<NotificationState, "new">): number {
    return this.#all.close("notice_id" in target ? { notification_id: target.notice_id } : { work_id: target.work_id, ...(target.kinds ? { channels: target.kinds } : {}) }, state);
  }

  /** What was said under keys that start so is over, in every space; those that start with `keep` still stand. */
  over(kind: OwnKind, keyPrefix: string, keep?: string): number {
    return this.#all.close({ owner_id: OWN_KINDS[kind].owner, key_prefix: keyPrefix, ...(keep === undefined ? {} : { keep_prefix: keep }) }, "over");
  }

  /** A plugin's data is gone, in one space or in all: so is what it said there. */
  forgetInstallation(installId: string, space: string | null): void { this.#all.forgetInstallation(installId, space); }

  /** What is long past keeps only its key. */
  prune(): void { this.#all.prune(); }
}

/** For a part of the Host that holds no store open. With `create` false, a Home that was never told anything stays as it is. */
export function withPersonNotices<T>(home: string, create: boolean, run: (notices: PersonNotices) => T): T | undefined {
  if (!create && !existsSync(homeSqlitePath(home, NOTIFICATION_HOME_TABLES.block))) return undefined;
  const db = openHomeBlockDatabase(home, NOTIFICATION_HOME_TABLES);
  try { return run(new PersonNotices(db)); } finally { db.close(); }
}
