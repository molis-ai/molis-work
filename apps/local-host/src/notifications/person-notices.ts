import { existsSync } from "node:fs";
import type { NotificationChannelDeclaration } from "@molis-ai/molis-work-contracts/platform/notifications";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { NotificationReceipt, NotificationRecord, NotificationState, PersonNotification } from "@molis-ai/molis-work-contracts/services/notifications";
import { NOTIFICATION_HOME_TABLES, Notifications } from "@molis-ai/molis-work-service-notifications";
import { homeSqlitePath, openHomeBlockDatabase } from "@molis-ai/molis-work-storage";
import type { SavedFailure } from "../assistant/assistant-errors.js";
import { attentionChanged } from "@molis-ai/molis-work-service-attention";
import { OWN_KINDS, PLATFORM, type OwnKind } from "./kinds.js";

/** What a notification says and where it goes. */
export interface NoticeContent extends Pick<PersonNotification, "detail" | "open" | "settings_path"> {
  /** With `failure`, why it stopped: a line of its own. */
  readonly text: OwnedTextRef & { readonly failure?: SavedFailure };
  /** Where the approval it is about waits, for one that is about an approval: a conversation, or the operation when no round asked for it. */
  readonly place?: string;
  /** The plugin it came from, when the platform says it for one. */
  readonly by?: string;
  /** How many of the same it stands for. */
  readonly count?: number;
}
export type NewNotice = NoticeContent & { readonly work_id?: string };
export type StoredNotice = NotificationRecord<NoticeContent>;

/** The plugin installation something is said for, and where: the Host's stamp. */
export interface NoticeSource { readonly plugin_id: string; readonly install_id: string; readonly partition_id: string }
export type NoticeChannel = Pick<NotificationChannelDeclaration, "channel_id" | "recommended">;

/** Which of a conversation's notices are meant, or one notice. */
export type NoticeTarget = { readonly notice_id: string } | { readonly work_id: string; readonly kinds?: readonly OwnKind[] };

/** The person's notifications as the Host says them. Every page hears a change: notices are the person's, not one space's. */
export class PersonNotices {
  readonly all: Notifications<NoticeContent>;

  constructor(db: ReturnType<typeof openHomeBlockDatabase>, now?: () => Date) {
    this.all = new Notifications(db, { changed: () => attentionChanged(null), ...(now ? { now } : {}) });
  }

  /** Says it once: true when the person has not been told this yet. `space` is where it happened, null when it is nowhere in particular; `stands` for one said each time with all that stands. */
  raise(kind: OwnKind, space: string | null, notice: NewNotice, key: string, stands = false): boolean {
    const own: { owner: string; recommended: typeof OWN_KINDS[OwnKind]["recommended"]; waits?: true } = OWN_KINDS[kind], { work_id, ...content } = notice;
    const object_id = notice.open?.id ?? work_id ?? notice.place;
    return this.all.post({ owner_id: own.owner, partition_id: space, channel_id: kind, key, content, recommended: own.recommended, ...(own.waits ? { waits: true } : {}), ...(stands ? { stands } : {}),
      ...(work_id === undefined ? {} : { work_id }), ...(object_id === undefined ? {} : { object_id }) }).outcome !== "same";
  }

  /** What a plugin says, or the platform for it, under one of the kinds that plugin has. Each way of saying has keys of its own. */
  say(source: NoticeSource, { channel_id, recommended }: NoticeChannel, { work_id, ...content }: NewNotice, key: string, waits = false): NotificationReceipt {
    const object_id = content.open?.id ?? work_id;
    return this.all.post({ owner_id: source.plugin_id, install_id: source.install_id, partition_id: source.partition_id, channel_id, recommended, key, content,
      ...(waits ? { waits } : {}), ...(work_id === undefined ? {} : { work_id }), ...(object_id === undefined ? {} : { object_id }) });
  }

  /** Whether the platform ever told this, under whichever of its kinds. */
  told(space: string | null, key: string): boolean { return this.all.told(PLATFORM, space, key); }

  /** Whether something said under this key still stands. */
  stands(kind: OwnKind, key: string): boolean { return this.all.standing(OWN_KINDS[kind].owner, key).length > 0; }

  settle(target: NoticeTarget, state: Exclude<NotificationState, "new">): number {
    return this.all.close("notice_id" in target ? { notification_id: target.notice_id } : { work_id: target.work_id, ...(target.kinds ? { channels: target.kinds } : {}) }, state);
  }

  /** What was said of this kind under keys that start so is over, in every space; those that start with `keep` still stand. */
  over(kind: OwnKind, keyPrefix: string, keep?: string): number {
    return this.all.close({ owner_id: OWN_KINDS[kind].owner, channel_id: kind, key_prefix: keyPrefix, ...(keep === undefined ? {} : { keep_prefix: keep }) }, "over");
  }
}

/** The words of a notice, with why it stopped as a line of its own. */
export function noticeWords({ text: { failure, ...text }, detail = failure }: NoticeContent): { text: OwnedTextRef; detail?: OwnedTextRef } {
  return { text, ...(detail ? { detail } : {}) };
}

/** For a part of the Host that holds no store open. With `create` false, a Home that was never told anything stays as it is. */
export function withPersonNotices<T>(home: string, create: boolean, run: (notices: PersonNotices) => T): T | undefined {
  if (!create && !existsSync(homeSqlitePath(home, NOTIFICATION_HOME_TABLES.block))) return undefined;
  const db = openHomeBlockDatabase(home, NOTIFICATION_HOME_TABLES);
  try { return run(new PersonNotices(db)); } finally { db.close(); }
}
