import { LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentReviewRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { ConnectorCallObservation } from "@molis-ai/molis-work-contracts/services/connector-host";
import { discussionPlace } from "@molis-ai/molis-work-contracts/services/im";
import { hostLog } from "@molis-ai/molis-work-host-base";
import type { ImUnread } from "@molis-ai/molis-work-module-local-collab";
import type { PluginEventBus } from "@molis-ai/molis-work-plugin-runtime";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { type AgentHost, type AgentReviewQueue, waitingPlace } from "@molis-ai/molis-work-service-agent-host";
import { attentionChanged } from "@molis-ai/molis-work-service-attention";
import { openHomeBlockDatabase } from "@molis-ai/molis-work-storage";
import { assistantWords } from "../assistant/assistant-errors.js";
import { assistantWorkForSession } from "../assistant/assistant-store.js";
import { ASSISTANT_HOME_TABLES } from "../assistant/assistant-tables.js";
import { withPersonNotices } from "./person-notices.js";
import { OWN_KINDS, type NewNotice, type OwnKind } from "@molis-ai/molis-work-service-notifications";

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

type ConnectionFailureClass = NonNullable<ConnectorCallObservation["failure_class"]>;

/**
 * A settings address a connection notice may carry: a path on this origin under `/settings/`, plain characters only (no scheme or host,
 * no `//`, `\`, `..`, fragment or control or space character). Anything else is not written; the notice is raised without a way to open it.
 */
function connectionSettingsPathAllowed(path: string): boolean {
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

/** What is told for one place: its newest thing, and the notice that stands for it. */
interface PlaceNews { readonly space: string; readonly newest: string; readonly notice: NewNotice }

/** One notice for each place where something is new or waits: told again when a newer thing comes there, and over when nothing is left. */
function tellByPlace(home: string, kind: OwnKind, prefix: string, places: ReadonlyMap<string, PlaceNews>, within: (space: string | null) => boolean = () => true): void {
  withPersonNotices(home, places.size > 0, notices => {
    const told = new Map([...places].map(([place, news]) => [`${prefix}:${place}:${news.newest}`, news])), { owner } = OWN_KINDS[kind];
    for (const { notification_id, key, partition_id } of notices.all.standing(owner, `${prefix}:`)) {
      if (within(partition_id) && !told.has(key)) notices.settle({ notice_id: notification_id }, "over");
    }
    for (const [key, { space, notice }] of told) notices.raise(kind, space, notice, key, true);
  });
}

/**
 * Deliveries to a plugin that wait for the person's review in a space, one notice for each line of deliveries that stopped. The market lists
 * them. Said when one stops and when one is decided, never by whoever reads the notices; one that stops again after a retry waits again.
 * Never throws: the delivery's own state is kept, and the next change tells it.
 */
export function tellPluginEvents(home: string, projectId: string, events: Pick<PluginEventBus, "recoveries">): void {
  try {
    tellByPlace(home, "upkeep", "plugin-events", new Map(events.recoveries(projectId).map(({ cursor: { subscriber_plugin_id: by, source_plugin_id, event_type_id, type_version, revision } }) =>
      [`${by}:${source_plugin_id}:${event_type_id}@${type_version}`, { space: projectId, newest: revision, notice: {
        by, open: { surface: "market", project_id: projectId }, text: { owner: "workbench", key: "workbench.notification.plugin-events" } } }])), space => space === projectId);
  } catch (error) {
    hostLog.warn("notifications", "plugin_events_untold", error, { project_id: projectId });
  }
}

/** What others said since the person last read, one notice for each discussion or topic. It only marks the icon until they ask for more. */
export function tellDiscussions(home: string, unread: readonly ImUnread[]): void {
  tellByPlace(home, "message", "discussion", new Map(unread.map(({ project_id, thread_id, message_id, title, topic_number, author, body }) => [`${project_id}:${thread_id ?? ""}`, { space: project_id, newest: message_id, notice: {
    open: { surface: "discussion", project_id, id: discussionPlace(thread_id, message_id) },
    text: topic_number
      ? { owner: "workbench", key: "workbench.notification.topic-message", args: textArgs({ author, room: title, number: topic_number }) }
      : { owner: "workbench", key: "workbench.notification.message", args: textArgs({ author, room: title }) },
    ...(body ? { detail: { literal: body } } : {}) } }])));
}

// ---- Approval review queue notices ----

/**
 * Tells the person when something waits for their approval, whichever plugin or AI asked (125-3a): one notice for a conversation, however
 * many approvals its round asks for, and one for an operation that no round asked for. It is over when nothing there waits any more.
 * Whether it still waits is the queue's answer alone, asked again each time the list is read.
 */
export function tellReviews(home: string, reviews: AgentReviewQueue, conversations: ConversationsOnRecord = { above: () => undefined, conversation: () => undefined }): () => void {
  return reviews.observeWaiting((request, waiting) => {
    try {
      const key = `review:${waitingPlace(request)}:`;
      withPersonNotices(home, waiting, notices => {
        // What it was told under before a restart may be answered by now: the one that waits first is what stands.
        notices.over("confirm", key, waiting ? `${key}${request.review_id}` : undefined);
        if (waiting) notices.raise("confirm", request.project_id, reviewNotice(home, request, conversations), `${key}${request.review_id}`);
      });
      // After a restart the same one waits again under the notice it already has: the pages only have to look again. No project is named,
      // since nothing in it is new material.
      attentionChanged(null);
    } catch (error) { hostLog.warn("notifications", "review_not_told", error, { review_id: request.review_id }); }
  });
}

/** What a sub-task or a part works for, and what is on record of a conversation (`AgentHost`). */
type ConversationsOnRecord = Pick<AgentHost, "above" | "conversation">;

/**
 * The person knows the conversation they started, and answers there: a work of the Assistant's is one, whoever handed it out; else it is the one of that
 * plugin's own that all of it is for, opened by what the plugin's page knows it by, as `tellPart` does.
 */
function reviewNotice(home: string, request: AgentReviewRequest, { above, conversation }: ConversationsOnRecord): NewNotice {
  const place = waitingPlace(request), { document, plugin_id, project_id } = request;
  // It is answered on the session's own page, where the rest of what the tool did is; several at once are one notice, so it names the session.
  if (request.operation?.kind === "external-session" && "action_text" in document && document.action_text && "key" in document.action_text) {
    return { place, open: { surface: plugin_id, project_id, id: place }, text: { owner: "workbench", key: "workbench.notification.session-waits", ...(document.action_text.args ? { args: document.action_text.args } : {}) } };
  }
  let work: ReturnType<typeof workOf>, own: { readonly id: string; readonly title?: string } | undefined;
  for (let session = request.run?.session_id; session !== undefined && !work; session = above(session)) {
    work = workOf(home, session);
    const at = conversation(session);
    if (at?.owner.plugin_id === plugin_id) own = { id: at.item_id ?? session, ...(at.title ? { title: at.title } : {}) };
  }
  if (work) return { work_id: work.work_id, place, text: { owner: "workbench", key: "workbench.assistant-notice.waiting-review", args: [{ name: "title", kind: "text", text: work.title }] } };
  return { place, by: plugin_id, open: { surface: plugin_id, project_id, ...own },
    text: "title_text" in document ? document.title_text : { owner: "workbench", key: "workbench.notification.step-waits" } };
}

function workOf(home: string, sessionId: string) {
  const db = openHomeBlockDatabase(home, ASSISTANT_HOME_TABLES);
  try { return assistantWorkForSession(db, LOCAL_PERSON_ACTOR_ID, sessionId); } finally { db.close(); }
}
