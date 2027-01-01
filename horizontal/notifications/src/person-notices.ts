import type { WorkExecutorNews } from "@molis-ai/molis-work-contracts/platform/actions";
import type { NotificationChannelDeclaration, NotificationLevel } from "@molis-ai/molis-work-contracts/platform/notifications";
import { pluginErrors, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { NotificationReceipt, NotificationRecord, NotificationState, PersonNotification } from "@molis-ai/molis-work-contracts/services/notifications";
import type { openHomeBlockDatabase } from "@molis-ai/molis-work-storage";
import { Notifications, type NotificationsOptions } from "./notifications.js";

/*
 * What the platform says to the person itself: the kinds it has, the words of a conversation's news, and how each is kept beside what plugins say.
 */

type WordKey = `workbench.notification.${string}`;
export interface KindWords { readonly name: WordKey; readonly about: WordKey }

export const PLATFORM = "system.platform", ASSISTANT = "system.assistant";
export const DISCUSSIONS = "system.discussions";

/** The kinds the platform has of its own, each with its owner and the level it starts at (125.md, plan-125-3a). */
export const OWN_KINDS = {
  /** Work that goes on only once the person has answered. */
  confirm: { owner: PLATFORM, recommended: "strong", waits: true, words: { name: "workbench.notification.kind-confirm", about: "workbench.notification.kind-confirm-about" } },
  done: { owner: PLATFORM, recommended: "gentle", words: { name: "workbench.notification.kind-done", about: "workbench.notification.kind-done-about" } },
  stuck: { owner: PLATFORM, recommended: "gentle", words: { name: "workbench.notification.kind-stuck", about: "workbench.notification.kind-stuck-about" } },
  /** A connection or a plugin that needs a hand. */
  upkeep: { owner: PLATFORM, recommended: "gentle", words: { name: "workbench.notification.kind-upkeep", about: "workbench.notification.kind-upkeep-about" } },
  "directory-read": { owner: PLATFORM, recommended: "gentle", words: { name: "workbench.notification.kind-directory-read", about: "workbench.notification.kind-directory-read-about" } },
  /** Something new elsewhere that touches what the person is doing. */
  related: { owner: ASSISTANT, recommended: "gentle", words: { name: "workbench.notification.kind-related", about: "workbench.notification.kind-related-about" } },
  /** What others say in a discussion. */
  message: { owner: DISCUSSIONS, recommended: "silent", words: { name: "workbench.notification.kind-message", about: "workbench.notification.kind-message-about" } },
} as const satisfies Record<string, { owner: string; recommended: NotificationLevel; waits?: true; words: KindWords }>;
export type OwnKind = keyof typeof OWN_KINDS;

/** What a notification says and where it goes. */
export interface NoticeContent extends Pick<PersonNotification, "detail" | "open" | "settings_path"> {
  /** With `failure`, why it stopped: a line of its own. */
  readonly text: OwnedTextRef & { readonly failure?: Extract<OwnedTextRef, { readonly key: string }> };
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
type NoticeTarget = { readonly notice_id: string } | { readonly work_id: string; readonly kinds?: readonly OwnKind[] };

/** The person's notifications as the Host says them. Every page hears a change: notices are the person's, not one space's. */
export class PersonNotices {
  readonly all: Notifications<NoticeContent>;

  /** `changed`: tells the pages; whoever opens this says how. */
  constructor(db: ReturnType<typeof openHomeBlockDatabase>, options: NotificationsOptions & Required<Pick<NotificationsOptions, "changed">>) {
    this.all = new Notifications(db, options);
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
  stands(kind: OwnKind, key: string): boolean { return this.standing(kind, key).length > 0; }

  /** What was said of this kind under keys that start so and is not over, what the person put off for later included. */
  standing(kind: OwnKind, keyPrefix: string): string[] { return this.all.standing(OWN_KINDS[kind].owner, keyPrefix).map(({ key }) => key); }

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

/** What there is to tell of a conversation, each with its kind and its words, the last for one that has no name yet. */
export const NEWS = { asks: ["confirm", "workbench.assistant-notice.waiting-input", "workbench.assistant-notice.unnamed-waiting-input"], held: ["confirm", "workbench.assistant-notice.held", "workbench.assistant-notice.unnamed-held"],
  unfinished: ["stuck", "workbench.assistant-notice.failed", "workbench.assistant-notice.unnamed-failed"], done: ["done", "workbench.assistant-notice.completed", "workbench.assistant-notice.unnamed-completed"] } as const satisfies Record<WorkExecutorNews["what"], readonly [OwnKind, string, string]>;

/** The kind a plugin says something under: only one its own Manifest declares (S-notification-source). */
export function declaredChannel(manifest: Pick<PluginManifest, "notifications" | "name">, channelId: unknown): NotificationChannelDeclaration {
  const channel = manifest.notifications?.channels.find(one => one.channel_id === channelId);
  if (!channel) throw pluginErrors.notification_channel_not_declared(`${manifest.name} does not declare notification kind ${String(channelId)} in notifications.channels`, { key: "common.error.invalid" });
  return channel;
}
