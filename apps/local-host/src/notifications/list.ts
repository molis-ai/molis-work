import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { countsOnBadge, type NotificationPage, type PersonNotification, type PersonNotifications, type SystemNotifications } from "@molis-ai/molis-work-contracts/services/notifications";
import { runWithRegisteredText } from "@molis-ai/molis-work-host-base";
import { say } from "@molis-ai/molis-work-plugin-sdk/ui";
import { installedPluginDeclarations, partitionReachesPlugin } from "../effective-plugin-manifests.js";
import { readPartitionReachSync } from "../partition-plugin-scope.js";
import { pluginIdText } from "../ui-text-provider.js";
import { notificationKinds } from "./kinds.js";
import { noticeWords, type StoredNotice, withPersonNotices } from "./person-notices.js";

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
