import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginEventRecoveryView } from "@molis-ai/molis-work-contracts/platform/plugin-events";
import type { ConnectorCallObservation } from "@molis-ai/molis-work-contracts/services/connector-host";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { assistantWords } from "../assistant/assistant-errors.js";
import { PLATFORM } from "./kinds.js";
import { withPersonNotices } from "./person-notices.js";

/**
 * A connection's notices (ASC-53, ASC-58): the connection code says when one of the person's connections needs them and when that is
 * over. One problem of one connection version is one
 * notice: its dedupe key is `connection:<id>:<revision>:<class>:<failing_since>`, so the same run never raises twice, whatever the person
 * did with it ("知道了" included), and a new run after the problem was over raises again.
 */

const FAILURE_KEYS = {
  denied: "workbench.assistant-connection.denied",
  reauth: "workbench.assistant-connection.reauth",
  unavailable: "workbench.assistant-connection.unavailable",
} as const;

export type ConnectionFailureClass = NonNullable<ConnectorCallObservation["failure_class"]>;

/**
 * A settings address a connection notice may carry: a path on this origin under `/settings/`, plain characters only (no scheme or host,
 * no `//`, `\`, `..`, fragment or control or space character). Anything else is not written; the notice is raised without a way to open it.
 */
export function connectionSettingsPathAllowed(path: string): boolean {
  return /^\/settings\/[a-z][a-z-]{0,40}(\?[A-Za-z0-9_.~%&=-]{0,400})?$/.test(path);
}

const dedupePrefix = (connectionId: string) => `connection:${connectionId}:`;

export interface ConnectionNoticeInput {
  connection_id: string;
  revision: string;
  failure_class: ConnectionFailureClass;
  failing_since: string;
  /** The connection's name as the person gave it. */
  name: string;
  settings_path: string;
}

/**
 * Raise the notice for one run of failures, once. A notice of an older version of the same connection is settled first: the version
 * changed, so that problem is no longer the one shown. Never throws: a notice that cannot be written leaves the connection's own work as it was.
 */
export function raiseConnectionNotice(home: string, input: ConnectionNoticeInput): boolean {
  try {
    const path = connectionSettingsPathAllowed(input.settings_path) ? input.settings_path : undefined;
    if (!path) hostLog.warn("connections", "notice_settings_path_refused", undefined, { connection_id: input.connection_id });
    const version = `${dedupePrefix(input.connection_id)}${input.revision}:`;
    return withPersonNotices(home, true, notices => {
      notices.over("upkeep", dedupePrefix(input.connection_id), version);
      return notices.raise("upkeep", null, { text: assistantWords(FAILURE_KEYS[input.failure_class], { name: input.name }), ...(path ? { settings_path: path } : {}) },
      `${version}${input.failure_class}:${input.failing_since}`);
    }) ?? false;
  } catch (error) {
    hostLog.warn("connections", "notice_unwritten", error, { connection_id: input.connection_id });
    return false;
  }
}

/**
 * The problem is over (a use or a check went through, the connection was reconnected, its key replaced, disabled, disconnected or
 * removed): its open notices are settled. `keepRevision` leaves those of that version, for a run that is still going.
 */
export function settleConnectionNotices(home: string, connectionId: string, keepRevision?: string): void {
  try {
    withPersonNotices(home, false, notices => notices.over("upkeep", dedupePrefix(connectionId),
      keepRevision === undefined ? undefined : `${dedupePrefix(connectionId)}${keepRevision}:`));
  } catch (error) { hostLog.warn("connections", "notice_unsettled", error, { connection_id: connectionId }); }
}

/** Where a `plugin` notice opens: the plugin settings, whose list shows the same reason on the plugin's row. */
const PLUGIN_SETTINGS = `/projects/${PERSONAL_SPACE_PROJECT_ID}/settings/plugins`;

/**
 * A preinstalled plugin the release no longer includes (129-6 ②): one notice for each such plugin and each release
 * that left it out, raised when the Home's install table is reconciled with that release. Its dedupe key is
 * `plugin-withdrawn:<release>:<plugin_id>`, so launching the same release again tells nothing new, and a later release that still leaves it
 * out tells it once more. `plugin` fills the sentence's `{plugin}` slot: the plugin's own name (`name_text` in its words where they can still
 * be read, else the Manifest's `name` it was installed with), for display only. Never throws: a notice that cannot be written leaves the
 * plugin's row in the settings to say it.
 */
export function raisePluginWithdrawnNotices(home: string, release: string, plugins: readonly { readonly plugin_id: string; readonly plugin: string }[]): void {
  if (!plugins.length) return;
  try {
    withPersonNotices(home, true, notices => {
      for (const { plugin_id, plugin } of plugins) {
        notices.raise("upkeep", null, { text: assistantWords("workbench.assistant-plugin.withdrawn", { plugin }),
          settings_path: PLUGIN_SETTINGS }, `plugin-withdrawn:${release}:${plugin_id}`);
      }
    });
  } catch (error) {
    hostLog.warn("plugins", "withdrawn_notice_unwritten", error, { count: plugins.length });
  }
}

/**
 * The person is told what the Assistant published for them (batch 111-1, publish-and-reference §4): which content, to which project, and where
 * it is recorded but not finished, so it will be carried out later. One notice for one version in one project, however often it is retried.
 */
export function raisePublishedNotices(home: string, version: { readonly version_uuid: string; readonly title: string }, projects: readonly { readonly project_id: string; readonly title: string; readonly finished: boolean }[]): void {
  withPersonNotices(home, true, notices => {
    for (const project of projects) {
      notices.raise(project.finished ? "done" : "stuck", project.project_id, { text: assistantWords(project.finished ? "workbench.assistant-notice.published" : "workbench.assistant-notice.publish-unfinished", { title: version.title, project: project.title }) },
        `published:${version.version_uuid}:${project.project_id}:${project.finished}`);
    }
  });
}

/**
 * Deliveries to a plugin that wait for the person's review in a project: one notice for each plugin, told again when a newer one joins them
 * and over when none is left. The market lists them.
 */
export function tellPluginEvents(home: string, projectId: string, waiting: readonly PluginEventRecoveryView[]): void {
  const prefix = "plugin-events:", latest = new Map(waiting.map(({ cursor, event }) => [`${prefix}${cursor.subscriber_plugin_id}:`, { by: cursor.subscriber_plugin_id, event: event?.event_id ?? "" }]));
  withPersonNotices(home, waiting.length > 0, notices => {
    for (const { key, partition_id } of notices.all.current()) {
      const mine = key.startsWith(prefix) && partition_id === projectId ? key.slice(0, key.indexOf(":", prefix.length) + 1) : undefined;
      if (mine !== undefined && !latest.has(mine)) notices.all.close({ owner_id: PLATFORM, partition_id: projectId, key_prefix: mine }, "over");
    }
    for (const [key, { by, event }] of latest) notices.raise("upkeep", projectId, { by, open: { surface: "market", project_id: projectId },
      text: { owner: "workbench", key: "workbench.notification.plugin-events" } }, `${key}${event}`);
  });
}
