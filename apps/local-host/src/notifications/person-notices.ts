import { existsSync } from "node:fs";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { WorkExecutorNews } from "@molis-ai/molis-work-contracts/platform/actions";
import { REMINDER_CHANNEL_ID, type NotificationChannelDeclaration, type NotificationLevel } from "@molis-ai/molis-work-contracts/platform/notifications";
import type { OverviewKind } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import {
  countsOnBadge,
  type NotificationKindGroup,
  type NotificationPage,
  type NotificationReceipt,
  type NotificationRecord,
  type NotificationState,
  type PersonNotification,
  type PersonNotifications,
  type SystemNotifications,
} from "@molis-ai/molis-work-contracts/services/notifications";
import { hostLog, runWithRegisteredText } from "@molis-ai/molis-work-host-base";
import { dateArg, pluginTextOwner, resolveManifestText, say, t, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { attentionChanged } from "@molis-ai/molis-work-service-attention";
import { NOTIFICATION_HOME_TABLES, Notifications } from "@molis-ai/molis-work-service-notifications";
import { homeSqlitePath, openHomeBlockDatabase } from "@molis-ai/molis-work-storage";
import { pluginNameWords } from "@molis-ai/molis-work-ui-host";
import type { SavedFailure } from "../assistant/assistant-errors.js";
import { installedPluginDeclarations, partitionReachesPlugin } from "../effective-plugin-manifests.js";
import { isAvailableInstallState } from "../installed-release.js";
import { readPartitionReachSync, type PartitionReminder } from "../partition-plugin-scope.js";
import { declarationText, directoryWordResolver, pluginIdText } from "../ui-text-provider.js";

// ---- Notification kinds & platform metadata ----

type WordKey = `workbench.notification.${string}`;
interface KindWords { readonly name: WordKey; readonly about: WordKey }

export const PLATFORM = "system.platform", ASSISTANT = "system.assistant";
const DISCUSSIONS = "system.discussions";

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

const OWNER_NAME = {
  [PLATFORM]: "workbench.notification.owner-platform", [ASSISTANT]: "workbench.notification.owner-assistant", [DISCUSSIONS]: "workbench.notification.owner-discussions",
} as const;

/** The kinds of overview rows that carry a reminder time: a plugin that keeps one has the reminder kind without declaring it. */
const REMINDED: ReadonlySet<OverviewKind> = new Set(["task", "event"]);
const REMINDER_WORDS: KindWords = { name: "workbench.notification.kind-reminder", about: "workbench.notification.kind-reminder-about" };
const DAY_MS = 86_400_000;

/**
 * Every kind that can reach the person, by owner, in the reader's language: the platform's own first, then each installed plugin's. A plugin
 * with none is listed too, since the platform may say something for it.
 */
export function notificationKinds(home: string, now = Date.now()): NotificationKindGroup[] {
  const own = (Object.keys(OWNER_NAME) as (keyof typeof OWNER_NAME)[]).map(owner_id => ({ owner_id, name: t.text(OWNER_NAME[owner_id]),
    kinds: (Object.keys(OWN_KINDS) as OwnKind[]).filter(kind => OWN_KINDS[kind].owner === owner_id).map(kind =>
      ({ channel_id: kind, name: t.text(OWN_KINDS[kind].words.name), description: t.text(OWN_KINDS[kind].words.about), recommended: OWN_KINDS[kind].recommended })) }));
  const plugins = installedPluginDeclarations(home).flatMap((entry): NotificationKindGroup[] => {
    const { manifest, record } = entry;
    if (!manifest || !record || record.state === "uninstalled") return [];
    const reminded = manifest.overview_projection?.kinds.some(kind => REMINDED.has(kind)), channels = manifest.notifications?.channels ?? [];
    const word = directoryWordResolver(declarationText(entry, home)), owner = pluginTextOwner(manifest);
    return [{ owner_id: manifest.plugin_uuid, name: pluginNameWords(manifest, word).name, plugin: isAvailableInstallState(record) ? "on" : "off",
      ...(record.package_source !== "release" && Date.parse(record.installed_at) > now - DAY_MS ? { added: true as const } : {}),
      kinds: [
        ...(reminded ? [{ channel_id: REMINDER_CHANNEL_ID, name: t.text(REMINDER_WORDS.name), description: t.text(REMINDER_WORDS.about), recommended: "strong" as const }] : []),
        ...channels.map(kind => ({ channel_id: kind.channel_id, name: resolveManifestText(owner, kind.name, kind.name_text, word),
          description: resolveManifestText(owner, kind.description, kind.description_text, word), recommended: kind.recommended })),
      ] }];
  });
  return [...own, ...plugins];
}

// ---- PersonNotices store wrapper ----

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

// ---- Notification listing & system banner projection ----

/** Whether what a notification asks for still waits, by whoever it waits at (the approval queue, the conversation), and which approvals it is. */
type StillWaits = (notice: StoredNotice) => { readonly asks?: readonly string[] } | undefined;

const EARLIER_PAGE = 30;
/** How long the windows have a banner to themselves: one that has it in front sees to it that nothing pops up. */
const WINDOWS_FIRST_MS = 1500;

/** What the page shows of the notifications now, with this page in front: nothing that no longer waits, nothing of a plugin that is off, nothing from a project the person put away. */
export function personNotifications(home: string, surface: string | null, stillWaits: StillWaits): PersonNotifications {
  return withPersonNotices(home, false, ({ all }) => {
    const pause = all.quietRules().find(rule => rule.kind === "pause" && rule.enabled && rule.until !== undefined && Date.parse(rule.until) > Date.now());
    const now = all.current().flatMap(notice => { const still = notice.waits ? stillWaits(notice) : {}; return still ? [{ ...notice, ...still }] : []; });
    return { items: shown(home, now, notice => !notice.banner_due ? {} : all.quiet(notice, surface) ? { held: true } : { banner: true }),
      put_off: all.putOffs(), ...(pause?.until ? { paused: { rule_id: pause.rule_id, until: pause.until } } : {}) };
  }) ?? { items: [], put_off: [] };
}

export function earlierNotifications(home: string, cursor: string | null): { items: readonly PersonNotification[]; next_cursor: string | null } {
  return withPersonNotices(home, false, ({ all }) => {
    const page: NotificationPage<StoredNotice["content"]> = all.earlier(cursor, EARLIER_PAGE);
    return { items: shown(home, page.items, () => ({})).filter(notice => notice.level !== "silent"), next_cursor: page.next_cursor };
  }) ?? { items: [], next_cursor: null };
}

/** The same for the system's own banners and the number on the Dock. */
export function systemNotifications({ items }: PersonNotifications, now = Date.now()): SystemNotifications {
  const due = items.filter(one => one.banner && one.unseen).map(one => ({ one, left: Date.parse(one.arrived_at) + WINDOWS_FIRST_MS - now }));
  const early = due.filter(({ left }) => left > 0).map(({ left }) => left);
  return {
    badge: items.filter(countsOnBadge).length, standing: items.filter(one => one.level === "strong" && one.unseen).map(one => one.notification_id),
    banners: due.filter(({ left }) => left <= 0).map(({ one }) => ({ notification_id: one.notification_id, partition_id: one.partition_id, title: say.text(one.text),
      subtitle: [one.space, one.from, one.kind].filter(Boolean).join(" · "), body: one.detail ? say.text(one.detail) : "" })),
    ...(early.length ? { again_ms: Math.min(...early) } : {}),
  };
}

/** The space it was said in: whether that can be opened and its plugin is on there, and its name. A plugin turned on again, or a project taken back, shows it again. */
function spacesOf(home: string) {
  const spaces = new Map<string, ReturnType<typeof readPartitionReachSync>>(), manifests = new Map(installedPluginDeclarations(home).map(({ plugin_id, manifest }) => [plugin_id, manifest]));
  const spaceOf = (partition_id: string) => {
    if (!spaces.has(partition_id)) spaces.set(partition_id, readPartitionReachSync(home, partition_id));
    return spaces.get(partition_id);
  };
  return {
    stands({ partition_id, owner_id }: StoredNotice): boolean {
      if (partition_id === null) return true;
      const space = spaceOf(partition_id);
      // A Home that keeps no projects has none to be put away.
      if (space === undefined) return true;
      return space !== null && !space.recycled && (!manifests.has(owner_id) || partitionReachesPlugin(owner_id, manifests.get(owner_id) ?? undefined, space.reachable, space.disabled));
    },
    nameOf: ({ partition_id }: StoredNotice): string | undefined => partition_id === null || partition_id === PERSONAL_SPACE_PROJECT_ID ? undefined : spaceOf(partition_id)?.name,
  };
}

/**
 * A plugin's sentence in the reader's language: a page has the platform's words and its own plugin's, so another's are read here, from the
 * package its installation runs.
 */
function readable(home: string): (ref: OwnedTextRef) => OwnedTextRef {
  const readers = new Map<string, ReturnType<typeof pluginIdText>>();
  return ref => {
    if ("literal" in ref) return ref;
    if (!readers.has(ref.owner)) readers.set(ref.owner, pluginIdText(ref.owner, home));
    const reader = readers.get(ref.owner);
    return reader ? { literal: runWithRegisteredText(reader, () => say.text(ref)) } : ref;
  };
}

function shown(home: string, notices: readonly (StoredNotice & Pick<PersonNotification, "asks">)[], banner: (notice: StoredNotice) => Partial<Pick<PersonNotification, "banner" | "held">>): PersonNotification[] {
  if (!notices.length) return [];
  const groups = new Map(notificationKinds(home).map(group => [group.owner_id, group])), spaces = spacesOf(home), read = readable(home);
  return notices.flatMap((notice): PersonNotification[] => {
    const { level, content } = notice, group = groups.get(notice.owner_id), by = content.by === undefined ? group : groups.get(content.by);
    if (level === "off" || group === undefined || group.plugin === "off" || !spaces.stands(notice)) return [];
    const kind = group.kinds.find(one => one.channel_id === notice.channel_id), { text, detail } = noticeWords(content), space = spaces.nameOf(notice);
    return [{ notification_id: notice.notification_id, owner_id: notice.owner_id, channel_id: notice.channel_id, partition_id: notice.partition_id, level,
      unseen: notice.state === "new", ...(notice.waits ? { waits: true } : {}), arrived_at: notice.arrived_at, from: by?.name ?? group.name, ...(kind ? { kind: kind.name } : {}), ...(space === undefined ? {} : { space }),
      text: read(text), ...(detail ? { detail: read(detail) } : {}), ...(notice.work_id === undefined ? {} : { work_id: notice.work_id }), ...(content.open ? { open: content.open } : {}),
      ...(content.settings_path === undefined ? {} : { settings_path: content.settings_path }), ...(notice.asks?.length ? { asks: notice.asks } : {}), banner: false, ...banner(notice) }];
  });
}

// ---- Conversation part & subagent notices ----

/** What there is to tell of a conversation, each with its kind and its words, the last for one that has no name yet. */
export const NEWS = { asks: ["confirm", "workbench.assistant-notice.waiting-input", "workbench.assistant-notice.unnamed-waiting-input"], held: ["confirm", "workbench.assistant-notice.held", "workbench.assistant-notice.unnamed-held"],
  unfinished: ["stuck", "workbench.assistant-notice.failed", "workbench.assistant-notice.unnamed-failed"], done: ["done", "workbench.assistant-notice.completed", "workbench.assistant-notice.unnamed-completed"] } as const;

/** A name is its plugin's to give, at any length: a notice says it in one line. */
const NAME_CHARS = 120, shortName = (title: string): string => cutHead(title.replace(/\s+/gu, " ").trim(), NAME_CHARS);

/** Under what keys that a conversation of a plugin's own is told of, with whose it is. */
const OWN = "own:", ownKeys = (plugin_id: string) => `${OWN}${plugin_id}:`;

/** How long something stays worth telling with nobody here to tell it as it happened: over a long weekend. */
const LATE_NEWS_MS = 4 * 24 * 60 * 60 * 1000;

/**
 * Tells the person what a part of a plugin's conversation comes to (agent-host `dispatch/news.ts`), whether a role or another plugin does it: in the
 * name of the plugin whose conversation handed it out, and opened there; and what a conversation of a plugin the platform answers for comes to, which is
 * its own (`of` and `part` are the same). Opened by what that plugin's page knows it by (`item_id`) or, without one, its id. Each once; null: what was
 * told of it is over. Nothing else says whether a question still stands: it does until this takes it down.
 *
 * One that was handed over is both: a part of whoever handed it, and the plugin's own that has it. Each side tells its share under keys of its own,
 * so neither takes back what the other told.
 */
export function tellPart(home: string, { plugin_id, project_id }: { readonly plugin_id: string; readonly project_id: string }, of: { readonly id?: string; readonly title: string; readonly item_id?: string }, part: { readonly id: string; readonly title: string }, news: WorkExecutorNews | null, since?: string): void {
  const prefix = `${of.id === part.id ? ownKeys(plugin_id) : "part:"}${part.id}:`, once = news && prefix + news.key, kind = news && NEWS[news.what][0], item = of.item_id ?? of.id, title = shortName(kind === "confirm" && of.title || part.title);
  withPersonNotices(home, news !== null, notices => {
    notices.over("confirm", prefix, kind === "confirm" ? once! : undefined);
    // What came to be so with nobody here to tell it, too long ago by now, is not told anew; what was told of it stands.
    if (since !== undefined && Date.now() - Date.parse(since) > LATE_NEWS_MS) return;
    // An end is told once. A question is the conversation's, which the person knows, by the part's name while that has none; an exchange of their own in a part is that part's.
    if (news && kind && (kind === "confirm" || !notices.told(project_id, once!))) notices.raise(kind, project_id, { by: plugin_id, open: { surface: plugin_id, project_id, ...(item === undefined ? {} : { id: item, ...(of.title ? { title: of.title } : {}) }) },
      text: { owner: "workbench", ...(title ? { key: NEWS[news.what][1], args: textArgs({ title }) } : { key: NEWS[news.what][2] }) }, ...(news.said?.trim() ? { detail: { literal: news.said } } : {}) }, once!);
  });
}

/** How the last round of a conversation of a plugin's own ended is told no longer: another began, or the person put it away. */
export function endPassed(home: string, { plugin_id }: { readonly plugin_id: string }, { id }: { readonly id: string }): void {
  withPersonNotices(home, false, notices => { for (const ended of [NEWS.done[0], NEWS.unfinished[0]]) notices.over(ended, `${ownKeys(plugin_id)}${id}:`); });
}

/** What conversations of a plugin's own asked is asked no more where it is off, also what the person put off for later. */
export function ownAsksOver(home: string, isOff: (plugin_id: string, project_id: string) => boolean): void {
  withPersonNotices(home, false, notices => {
    for (const { key, partition_id } of notices.all.standing(PLATFORM, OWN)) if (partition_id !== null && isOff(key.slice(OWN.length, key.indexOf(":", OWN.length)), partition_id)) notices.over("confirm", key);
  });
}

// ---- Due reminder notices ----

/** What the line under a reminder says, by whether its time had passed and whether the computer was asleep or off meanwhile. */
const DETAIL = {
  due: "workbench.notification.reminder-due", missed: "workbench.notification.reminder-missed",
  interrupted: "workbench.notification.reminder-interrupted", "interrupted-missed": "workbench.notification.reminder-interrupted-missed",
} as const;
/** The kind of a reminder time in an overview, which a plugin that keeps one has by itself. */
const REMINDER = { channel_id: REMINDER_CHANNEL_ID, recommended: "strong" } as const;

/** The keys of what one due entry said, one for each of its times; the entry's own key is quoted, so none begins another. */
const keysOf = (source: PartitionReminder["source"], entryKey = "") => `reminder:${source}:${entryKey && `${JSON.stringify(entryKey)}@`}`;

/**
 * A reminder a plugin raised when its due entry fell due in one partition (batch 108): told once for the entry and its time, whichever
 * device or wake raised it. False when it was told before.
 */
export function tellReminder(notices: PersonNotices, reminder: PartitionReminder, timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone): boolean {
  const key = reminder.interrupted ? (reminder.late ? "interrupted-missed" : "interrupted") : (reminder.late ? "missed" : "due");
  // The entry's name as the person wrote it, kept whole (decision 91); a page shortens a long one on screen only.
  return notices.say(reminder, reminder.channel ?? REMINDER, { text: { literal: reminder.title },
    detail: reminder.body ?? { owner: "workbench", key: DETAIL[key], args: textArgs({ at: dateArg(reminder.due_at, "time", { time_zone: timeZone }) }) },
    // Without an object to open, the plugin's page is where it is.
    open: { surface: reminder.open?.surface ?? reminder.plugin_id, ...(reminder.open ? { id: reminder.open.id, title: reminder.title } : {}), project_id: reminder.partition_id } },
  keysOf(reminder.source, reminder.entry_key) + reminder.due_at).outcome !== "same";
}

type ReminderOwner = Pick<NoticeSource, "plugin_id" | "partition_id">;
const settleReminder = (home: string, run: (notices: PersonNotices) => void): boolean => {
  // Taking down what was told is a projection of the time that went: it cannot fail the write that moved it.
  try { withPersonNotices(home, false, run); return true; } catch (error) { hostLog.warn("notifications", "reminder_not_settled", error); return false; }
};

/** A plugin cancelled its own entry, or moved it to `dueAt`: what the entry said at another time is over. */
export function ownReminderMoved(home: string, { plugin_id, partition_id }: ReminderOwner, entryKey: string, dueAt?: string): void {
  const key_prefix = keysOf("plugin", entryKey);
  settleReminder(home, notices => { notices.all.close({ owner_id: plugin_id, partition_id, key_prefix, ...(dueAt === undefined ? {} : { keep_prefix: key_prefix + dueAt }) }, "over"); });
}

/** A plugin's overview was read again: what was told for a row that has lost its reminder time, or has another, is over. False when that could not be done now. */
export function overviewRemindersRead(home: string, { plugin_id, partition_id }: ReminderOwner, timeOf: (entryKey: string) => string | null): boolean {
  return settleReminder(home, ({ all }) => {
    const prefix = keysOf("overview");
    for (const told of all.standing(plugin_id, prefix)) {
      if (told.partition_id !== partition_id) continue;
      const at = told.key.lastIndexOf("@"), now = timeOf(JSON.parse(told.key.slice(prefix.length, at)) as string);
      if (now === null || Date.parse(now) !== Date.parse(told.key.slice(at + 1))) all.close({ notification_id: told.notification_id }, "over");
    }
  });
}
