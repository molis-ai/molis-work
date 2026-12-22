import { existsSync } from "node:fs";
import { LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ConnectorCallObservation } from "@molis-ai/molis-work-contracts/services/connector-host";
import { homeSqlitePath, openHomeSqliteDatabase } from "@molis-ai/molis-work-storage";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { ASSISTANT_STORE_NAME, AssistantStore } from "./assistant-store.js";
import { assistantWords } from "./assistant-errors.js";
import { registerConnectorNoticeCallbacks } from "@molis-ai/molis-work-service-connectors";

/**
 * The Assistant's side of a connection's notices (ASC-53, ASC-58): the connection code says when one of the person's connections needs
 * them and when that is over; the notices are the Assistant's own rows, written only here. One problem of one connection version is one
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

export function withAssistantNotices<T>(home: string, create: boolean, run: (store: AssistantStore) => T): T | undefined {
  // Settling needs no Assistant library; one is made only to raise a notice.
  if (!create && !existsSync(homeSqlitePath(home, ASSISTANT_STORE_NAME))) return undefined;
  const db = openHomeSqliteDatabase(home, ASSISTANT_STORE_NAME);
  try { return run(new AssistantStore(db)); } finally { db.close(); }
}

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
 * changed, so that problem is no longer the one shown. Never throws: a notice the Assistant cannot write leaves the connection's own work as it was.
 */
export function raiseConnectionNotice(home: string, input: ConnectionNoticeInput): boolean {
  try {
    const path = connectionSettingsPathAllowed(input.settings_path) ? input.settings_path : undefined;
    if (!path) hostLog.warn("connections", "notice_settings_path_refused", undefined, { connection_id: input.connection_id });
    const version = `${dedupePrefix(input.connection_id)}${input.revision}:`;
    return withAssistantNotices(home, true, store => {
      store.settleNoticesByDedupe(LOCAL_PERSON_ACTOR_ID, dedupePrefix(input.connection_id), "resolved", version);
      return store.raiseNotice(LOCAL_PERSON_ACTOR_ID, { kind: "connection", work_title: input.name,
        text: assistantWords(FAILURE_KEYS[input.failure_class], { name: input.name }), ...(path ? { settings_path: path } : {}) },
      `${version}${input.failure_class}:${input.failing_since}`) !== null;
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
    withAssistantNotices(home, false, store => store.settleNoticesByDedupe(LOCAL_PERSON_ACTOR_ID, dedupePrefix(connectionId), "resolved",
      keepRevision === undefined ? undefined : `${dedupePrefix(connectionId)}${keepRevision}:`));
  } catch (error) { hostLog.warn("connections", "notice_unsettled", error, { connection_id: connectionId }); }
}

registerConnectorNoticeCallbacks({ raise: raiseConnectionNotice, settle: settleConnectionNotices });

/** Where a `plugin` notice opens: the plugin settings, whose list shows the same reason on the plugin's row. */
const PLUGIN_SETTINGS = `/projects/${PERSONAL_SPACE_PROJECT_ID}/settings/plugins`;

/**
 * The Assistant's side of a preinstalled plugin the release no longer includes (129-6 ②): one notice for each such plugin and each release
 * that left it out, raised when the Home's install table is reconciled with that release. Its dedupe key is
 * `plugin-withdrawn:<release>:<plugin_id>`, so launching the same release again tells nothing new, and a later release that still leaves it
 * out tells it once more. `plugin` fills the sentence's `{plugin}` slot: the plugin's own name (`name_text` in its words where they can still
 * be read, else the Manifest's `name` it was installed with), for display only. Never throws: a notice the Assistant cannot write leaves the
 * plugin's row in the settings to say it.
 */
export function raisePluginWithdrawnNotices(home: string, release: string, plugins: readonly { readonly plugin_id: string; readonly plugin: string }[]): void {
  if (!plugins.length) return;
  try {
    withAssistantNotices(home, true, store => {
      for (const { plugin_id, plugin } of plugins) {
        store.raiseNotice(LOCAL_PERSON_ACTOR_ID, { kind: "plugin", work_title: plugin, text: assistantWords("workbench.assistant-plugin.withdrawn", { plugin }),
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
  withAssistantNotices(home, true, store => {
    for (const project of projects) {
      store.raiseNotice(LOCAL_PERSON_ACTOR_ID, { kind: "result", work_title: version.title, text: assistantWords(project.finished ? "workbench.assistant-notice.published" : "workbench.assistant-notice.publish-unfinished", { title: version.title, project: project.title }) },
        `published:${version.version_uuid}:${project.project_id}:${project.finished}`);
    }
  });
}
