import { type NotificationLevel, REMINDER_CHANNEL_ID } from "@molis-ai/molis-work-contracts/platform/notifications";
import type { OverviewKind } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { NotificationKindGroup } from "@molis-ai/molis-work-contracts/services/notifications";
import { pluginTextOwner, resolveManifestText, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pluginNameWords } from "@molis-ai/molis-work-ui-host";
import { installedPluginDeclarations } from "../effective-plugin-manifests.js";
import { isAvailableInstallState } from "../installed-release.js";
import { declarationText, directoryWordResolver } from "../ui-text-provider.js";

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
