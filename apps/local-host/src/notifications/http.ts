import type { IncomingMessage, ServerResponse } from "node:http";
import { pluginTabTitles } from "@molis-ai/molis-work-app-workbench";
import {
  ACTION_FIELD_CHOICE_KEYS,
  ActionError,
  bindActionHandler,
  PERSONAL_SPACE_PROJECT_ID,
  type ActionDefinition,
  type ActionProviderRegistration,
  type ActionSchema,
  type InferActionInput,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { NOTIFICATION_LEVELS, REMINDER_CHANNEL_ID } from "@molis-ai/molis-work-contracts/platform/notifications";
import {
  NOTIFICATION_LATER_CHANGED,
  type NotificationKindRef,
  type NotificationLater,
  type NotificationPutOff,
  type NotificationQuietInput,
  type NotificationQuietRule,
  type NotificationSettings,
  type PersonNotifications,
} from "@molis-ai/molis-work-contracts/services/notifications";
import { hostLog, localizeActionErrorResponse, webManagementAuthenticated } from "@molis-ai/molis-work-host-base";
import { createActionDefinition, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { webEffectControl } from "../authorization-settings-control.js";
import { attachPlatformDue, platformDueEntries } from "../partition-platform-services.js";
import { effectivePageDirectory } from "../plugin-directory.js";
import type { HostActionClients, HostAuthorizationAccess, HostHomeParts, HostProjects } from "../project-host-ports.js";
import { visibleProjects } from "../team-project-scope.js";
import { responseAbortSignal, webEntryDoor, webEntryProvider } from "../web-entry-actions.js";
import { readLocalWebBody, sendLocalWebJson, writeLocalJson } from "../web-http.js";
import type { LocalWebCatalogRunner } from "../web-project-settings.js";
import { earlierNotifications, notificationKinds, systemNotifications, withPersonNotices } from "./person-notices.js";
import { OWN_KINDS, PLATFORM } from "@molis-ai/molis-work-service-notifications";

// ---- Quiet times & Assistant quiet-time actions ----

/** The person's quiet times as the page and the Assistant write them; what one may say is checked by `@molis-ai/molis-work-service-notifications`. */
const text = { type: "string", minLength: 1 } as const;
export const kindRef = { type: "object", properties: { owner_id: text, channel_id: text }, required: ["owner_id", "channel_id"] } as const satisfies ActionSchema;
export const quietInput = { type: "object", properties: {
  kind: { type: "string", enum: ["places", "pause", "hours"], title: "places: while a page is in front; pause: until a time; hours: between two times every day" },
  surfaces: { type: "array", items: text, title: "Page IDs for places (every page if omitted)" },
  until: { type: "string", title: "End time for a pause (ISO 8601)" },
  from: { type: "string", pattern: "^([01][0-9]|2[0-3]):[0-5][0-9]$", title: "Daily start for hours (HH:MM)" }, to: { type: "string", pattern: "^([01][0-9]|2[0-3]):[0-5][0-9]$", title: "Daily end for hours (HH:MM)" },
  except: { type: "array", items: kindRef, title: "Kinds that still show a banner" },
  label: { type: "string", title: "The person’s own wording" },
  enabled: { type: "boolean" },
}, required: ["kind"] } as const satisfies ActionSchema;

/** Keep the option value literal for InferActionInput. Both title and $comment are standard JSON Schema annotations. */
const option = <const T extends keyof typeof ACTION_FIELD_CHOICE_KEYS>(value: T, title: string) => ({ const: value, title,
  $comment: "i18n:" + ACTION_FIELD_CHOICE_KEYS[value] } as const);

/** The same for the Assistant, in choices the confirmation card can show in the reader's words. */
const askedInput = { type: "object", properties: {
  kind: { type: "string", title: "Quiet time", oneOf: [option("places", "While selected pages are in front"), option("pause", "Until a time"), option("hours", "Between two times every day")] },
  surfaces: { ...quietInput.properties.surfaces, title: "Pages", description: "For places. Page IDs: home for project home, or an installed plugin’s ID. Omit for every page. Unknown pages are refused with the current list." },
  until: { ...quietInput.properties.until, title: "Until", description: "Must be in the future. Required for pause. Optional for places." },
  start_time: { ...quietInput.properties.from, title: "Daily start", description: "For hours, HH:MM." }, end_time: { ...quietInput.properties.to, title: "Daily end", description: "For hours, HH:MM. It may be the next morning." },
  except: { type: "array", title: "Still show banners for", items: { type: "string", oneOf: [option("confirm", "Waiting for approval or an answer"), option("stuck", "Did not succeed"), option("done", "Finished"), option("reminder", "Reminders from any plugin"),
    option("related", "New material related to the work"), option("upkeep", "A connection or plugin that needs attention"), option("directory-read", "A plugin read a local folder"), option("message", "Discussion messages")] } },
  except_plugin_kinds: { type: "array", title: "Plugin notifications that still show banners", items: { type: "string", pattern: "^[0-9a-f-]{36}/[a-z][a-z0-9-]*$" }, description: "The id of a plugin’s kind from notifications.quiet.list." },
  label: { ...quietInput.properties.label, title: "Name", description: "The person’s exact words, for example “No reminders while writing, except failures.”" },
}, required: ["kind", "label"] } as const satisfies ActionSchema;

/**
 * Adds a quiet time, or changes one (`Notifications.changeQuiet`), with the pages and kinds there are now. Reading the pages waits, so the
 * original call is checked again right before it is written (C-09).
 */
export async function saveQuiet(home: string, pages: () => Promise<readonly string[]>, input: NotificationQuietInput, beforeEffect: () => Promise<void>, ruleId?: string): Promise<NotificationQuietRule[]> {
  const installed = await pages();
  await beforeEffect();
  const kinds = notificationKinds(home).flatMap(group => group.kinds.map(({ channel_id }) => ({ owner_id: group.owner_id, channel_id })));
  return withPersonNotices(home, true, ({ all }) => all.changeQuiet(input, { pages: installed, kinds }, ruleId))!;
}

export function removeQuiet(home: string, ruleId: string): NotificationQuietRule[] {
  return withPersonNotices(home, false, ({ all }) => { all.removeQuietRule(ruleId); return all.quietRules(); }) ?? [];
}

export const NOTIFICATIONS_PROVIDER = "system.notifications";
const output = { type: "object", properties: { rules: { type: "array", title: "Current quiet times", items: { type: "object" } } }, required: ["rules"] } as const satisfies ActionSchema;
/** The person's own, in the personal space: the Host's permission service refuses them to a plugin calling as itself, whatever it holds (C-11). */
const define = <const S extends ActionSchema>(capability: string, operation: ActionShape, title: string, description: string, input: S, answer: ActionSchema = output) => ({
  ...createActionDefinition<InferActionInput<S>>(capability, operation, { title, description, scope: "home", space: "personal", audiences: ["user", "agent"], permissions: [], subject_kinds: [],
    input_schema: input, output_schema: answer }), provider_id: NOTIFICATIONS_PROVIDER });

/**
 * The quiet times as actions. The person can say 「写文档时不要提醒，没办成除外」 and the Assistant finds these like any capability; adding or removing
 * one is a change, so it stops at the person's confirmation. No action changes a level: that is the person's alone.
 */
export const QUIET_ACTIONS = {
  list: define("notifications.quiet.list", "query", "List quiet times", "List the person’s quiet times, and the plugin kinds that can be named in except_plugin_kinds.", { type: "object", properties: {} },
    { ...output, properties: { ...output.properties, kinds: { type: "array", title: "Plugin kinds", items: { type: "object" } } }, required: ["rules", "kinds"] }),
  add: define("notifications.quiet.add", "local_write", "Add quiet time",
    "Add the quiet time the person asked for. It holds back banners only; notifications still arrive in their list. Use places for selected pages (every page if surfaces is omitted), pause to stop until a time (until is required), hours for a daily period (start_time and end_time). Put the kinds that still show a banner in except: use stuck for “except failures”. Copy the person’s own wording into label.",
    askedInput),
  remove: define("notifications.quiet.remove", "local_write", "Remove quiet time", "Remove one quiet time. Read notifications.quiet.list first and use its rule_id.",
    { type: "object", required: ["rule_id"], properties: { rule_id: { ...text, title: "Quiet time ID" } } }),
} as const;

export function quietHandlers(home: string, pages: () => Promise<readonly string[]>) {
  return [
    bindActionHandler(QUIET_ACTIONS.list, () => ({ rules: withPersonNotices(home, false, ({ all }) => all.quietRules()) ?? [],
      kinds: notificationKinds(home).flatMap(group => group.plugin ? group.kinds.map(kind => ({ id: `${group.owner_id}/${kind.channel_id}`, plugin: group.name, name: kind.name })) : []) })),
    bindActionHandler(QUIET_ACTIONS.add, async ({ except = [], except_plugin_kinds = [] as readonly string[], start_time, end_time, ...asked }, caller) => ({ rules: await saveQuiet(home, pages, { ...asked, from: start_time, to: end_time, except: [
      ...except.flatMap((kind): NotificationKindRef[] => kind === REMINDER_CHANNEL_ID ? notificationKinds(home).flatMap(group => group.kinds.some(one => one.channel_id === kind) ? [{ owner_id: group.owner_id, channel_id: kind }] : [])
        : [{ owner_id: OWN_KINDS[kind].owner, channel_id: kind }]),
      ...except_plugin_kinds.map(id => ({ owner_id: id.slice(0, id.indexOf("/")), channel_id: id.slice(id.indexOf("/") + 1) })),
    ] }, async () => { await caller.beforeEffect(); }) })),
    bindActionHandler(QUIET_ACTIONS.remove, async (input, caller) => { await caller.beforeEffect(); return { rules: removeQuiet(home, input.rule_id) }; }),
  ];
}

// ---- Installed page choices for quiet times ----

/** The project's first page. It is a fixed entry of the workbench rail, not a plugin, so no project lists it. */
const PROJECT_HOME_PAGE = "home";

/**
 * The pages a quiet time can name, by the ids the workbench rail reports (PG-036). A page is available when the plugin
 * declares a rail or island entry and is on in at least one partition in the current catalog. The project home is always included.
 */
export function installedPagesPort(withCatalog: LocalWebCatalogRunner, homeDirectory: string): () => Promise<readonly string[]> {
  return () => withCatalog({ homeDirectory }, catalog => {
    const pages = new Set<string>([PROJECT_HOME_PAGE]);
    for (const project of visibleProjects(catalog.homeDirectory, catalog.listPartitions())) {
      const members = new Set(catalog.enabledPartitionPlugins(project.project_id));
      for (const entry of effectivePageDirectory(project.project_id, homeDirectory)) {
        if (members.has(entry.plugin_id) && entry.ui.views.some(view => view.slot === "navigator" || view.slot === "island")) pages.add(entry.plugin_id);
      }
    }
    return [...pages];
  });
}

/**
 * The same as the person picks them: each page id from `installedPagesPort` with the name the workbench rail
 * shows for it. A quiet time applies across projects, so names come from the whole Home’s directory.
 */
export function pageChoices(pages: readonly string[], homeDirectory: string): NotificationSettings["pages"] {
  const titles = pluginTabTitles(effectivePageDirectory(undefined, homeDirectory));
  return pages.map(page => ({ page_id: page, label: page === PROJECT_HOME_PAGE ? t.text("workbench.project-home.project-home") : titles[page] ?? t.text("workbench.immersive-shell.plugin") }));
}

// ---- Put-off ("later") due-registry wiring ----

/** Keeps the time something comes back at, or lets go of it: it comes back by itself only when it was put off to a time. */
export function keepLater(home: string, partitionId: string | null, notificationId: string, until: NotificationLater | null): void {
  const due = platformDueEntries(home, NOTIFICATIONS_PROVIDER), partition = partitionId ?? PERSONAL_SPACE_PROJECT_ID;
  if (until === null || until === NOTIFICATION_LATER_CHANGED) due.cancel(partition, notificationId);
  else due.register(partition, { entry_key: notificationId, due_at: until });
}

/** Puts one thing that waits in this space off, with what was told about it: the page's own way, and the Assistant's once the person has confirmed it. */
export function putOffWaiting(home: string, partitionId: string | null, one: Omit<NotificationPutOff, "partition_id">, also: readonly string[]): void {
  withPersonNotices(home, true, ({ all }) => keepLater(home, partitionId, all.putOff({ owner_id: PLATFORM }, { ...one, partition_id: partitionId }, also), one.until));
}

/**
 * Brings back what was put off when its time comes. The registry only says when to look: which times have come is read from what was put
 * off, so one put off again waits for its new time, and one whose time passed in a process that knew nothing of it is found at the start.
 */
export function bringBackWhenDue(home: string): () => void {
  const look = () => { withPersonNotices(home, false, notices => notices.all.comeBackDue()); };
  const detach = attachPlatformDue(home, NOTIFICATIONS_PROVIDER, { async due() { look(); }, missed: look });
  try { look(); } catch (error) { hostLog.warn("notifications", "put_off_not_read", error); }
  return detach;
}

// ---- Web entry actions & HTTP route ----

/**
 * What the person does with their notifications from the workbench: their levels, their quiet times, and one notification at a time. Only
 * their own page calls these. No plugin, Agent or client reaches them, so a level is never set by anyone else (S-notification-source).
 */
interface Entry {
  readonly home: string;
  readonly pages: () => Promise<readonly string[]>;
  /** Where an approval waits, by its id. */
  readonly placeOf: (reviewId: string) => string | undefined;
}
const door = webEntryDoor<Entry>("notifications");
const object = <const P extends Record<string, ActionSchema>, const R extends readonly (keyof P & string)[]>(properties: P, required: R) => ({ type: "object", properties, required }) as const;
const write = { scope: "home", effect: "local_write" } as const;

export const notificationActions = {
  levels: door.define({ capability_id: "notifications.levels.set", ...write, title: "设定通知档位", description: "本人为一种或几种通知选档位，或回到推荐。",
    input_schema: object({ levels: { type: "array", minItems: 1, items: object({ ...kindRef.properties, level: { enum: [...NOTIFICATION_LEVELS, null] } }, ["owner_id", "channel_id", "level"]) } }, ["levels"]),
  }, async ({ home }, { levels }, caller) => {
    await caller.beforeEffect();
    return withPersonNotices(home, true, ({ all }) => {
      for (const { level, ...kind } of levels) all.choose(kind, level as (typeof NOTIFICATION_LEVELS)[number] | null);
      return { choices: all.choices() };
    })!;
  }),
  saveQuiet: door.define({ capability_id: "notifications.quiet.save", ...write, title: "设定安静的时候", description: "本人添加或修改一段不弹横幅的时候。",
    input_schema: object({ quiet: quietInput, rule_id: text }, ["quiet"]),
  }, async ({ home, pages }, { quiet, rule_id }, caller) => ({ quiet: await saveQuiet(home, pages, quiet as NotificationQuietInput, async () => { await caller.beforeEffect(); }, rule_id) })),
  removeQuiet: door.define({ capability_id: "notifications.quiet.take_away", ...write, title: "去掉安静的时候", description: "本人去掉一段不弹横幅的时候。", input_schema: object({ rule_id: text }, ["rule_id"]),
  }, async ({ home }, { rule_id }, caller) => { await caller.beforeEffect(); return { quiet: removeQuiet(home, rule_id) }; }),
  mark: door.define({ capability_id: "notifications.mark", ...write, title: "记下通知已看、删掉或放回", description: "本人看过、删掉或放回一条通知，或看过一条对话的通知。",
    input_schema: object({ state: { enum: ["seen", "removed", "back"] }, notification_id: text, work_id: text }, ["state"]),
  }, async ({ home }, { state, notification_id, work_id }, caller) => {
    await caller.beforeEffect();
    withPersonNotices(home, false, notices => {
      if (state === "back") { if (notification_id) notices.all.putBack(notification_id); }
      else if (notification_id) notices.settle({ notice_id: notification_id }, state as "seen" | "removed");
      else if (work_id && state === "seen") notices.settle({ work_id }, "seen");
    });
    return {};
  }),
  later: door.define({ capability_id: "notifications.later", ...write, title: "以后再说", description: "本人把一条通知，或一件等着的事，放到以后。`until` 为空就是现在拿回来。`asks` 是它在等的批准，`also` 是替它办事的任务：说过的通知一起放。",
    input_schema: object({ until: { type: ["string", "null"] }, notification_id: text, object_id: text, partition_id: { type: ["string", "null"] }, mark: { type: "string" },
      asks: { type: "array", items: text }, also: { type: "array", items: text } }, ["until"]),
  }, async ({ home, placeOf }, { until, notification_id, object_id, partition_id = null, mark = "", asks = [], also = [] }, caller) => {
    if (until !== null && until !== NOTIFICATION_LATER_CHANGED && !(Date.parse(until) > Date.now())) throw new ActionError("actions.input_invalid", "Later must be in the future", { text_key: "workbench.notification.error-later-past" });
    await caller.beforeEffect();
    if (!notification_id && object_id && until !== null) putOffWaiting(home, partition_id, { object_id, mark, until }, [...also, ...asks.flatMap(id => placeOf(id) ?? [])]);
    else withPersonNotices(home, true, ({ all }) => {
      if (notification_id) { const kept = all.later(notification_id, until); if (kept) keepLater(home, partition_id, notification_id, until); }
      else if (object_id) for (const id of all.takeBack({ owner_id: PLATFORM, partition_id }, object_id)) keepLater(home, partition_id, id, null);
    });
    return {};
  }),
  banners: door.define({ capability_id: "notifications.banners.claim", ...write, title: "领取横幅", description: "这个窗口要弹出这几条横幅；每条只给先来的那个窗口。",
    input_schema: object({ banners: { type: "array", minItems: 1, items: text } }, ["banners"]),
  }, async ({ home }, { banners }, caller) => { await caller.beforeEffect(); return { banners: withPersonNotices(home, false, ({ all }) => all.claimBanners(banners)) ?? [] }; }),
};

export function notificationsProvider(home: string, pages: () => Promise<readonly string[]>): ActionProviderRegistration {
  const own = webEntryProvider(NOTIFICATIONS_PROVIDER, "通知", Object.values(notificationActions), { owner: "workbench", key: "workbench.provider.notifications" });
  return { ...own, definitions: [...own.definitions, ...Object.values(QUIET_ACTIONS)], handlers: [...own.handlers, ...quietHandlers(home, pages)] };
}

/** What Settings › Notifications shows, in the reader's language. */
export function notificationSettings(home: string, pages: NotificationSettings["pages"]): NotificationSettings {
  const kept = withPersonNotices(home, false, ({ all }) => ({ choices: all.choices(), quiet: all.quietRules() })) ?? { choices: [], quiet: [] };
  return { groups: notificationKinds(home).filter(group => group.kinds.length), ...kept, pages };
}

export interface NotificationsHttpPorts extends Entry {
  readonly host: HostActionClients & HostAuthorizationAccess & HostHomeParts & HostProjects;
  readonly assertAccountCurrent?: () => void;
  /** What counts now. */
  readonly current: () => Promise<PersonNotifications>;
}

const NOTIFICATIONS_PATH = "/api/notifications";
/** What the desktop shell reads for the system's banners and the Dock. */
const SYSTEM_PATH = NOTIFICATIONS_PATH + "/system";
type Change = (run: <Input>(definition: ActionDefinition<Input, unknown>) => Promise<unknown>) => Promise<unknown>;
/** Each change by the field only it carries; the schema of the change checks the rest. */
const CHANGES: readonly (readonly [field: string, change: Change])[] = [
  ["levels", run => run(notificationActions.levels.definition)], ["quiet", run => run(notificationActions.saveQuiet.definition)], ["rule_id", run => run(notificationActions.removeQuiet.definition)],
  ["banners", run => run(notificationActions.banners.definition)], ["until", run => run(notificationActions.later.definition)], ["state", run => run(notificationActions.mark.definition)],
];

/** `GET` reads a page of the earlier ones, or what the system shows now; `POST` makes one change, told apart by what it carries. */
export async function handleNotificationsHttp(request: IncomingMessage, response: ServerResponse, url: URL, ports: NotificationsHttpPorts): Promise<boolean> {
  const system = url.pathname === SYSTEM_PATH;
  if (!system && url.pathname !== NOTIFICATIONS_PATH || request.method !== "GET" && (system || request.method !== "POST")) return false;
  const control = webEffectControl(request, response, ports.host, ports.assertAccountCurrent);
  try {
    control.assertCurrent();
    if (!webManagementAuthenticated(request) || request.headers["x-molis-plugin-page"] !== undefined || request.headers["x-molis-context-page"] !== undefined)
      throw new ActionError("actions.forbidden", "Notifications belong to the person's own page", { text_key: "common.error.forbidden" });
    if (system) {
      const shown = systemNotifications(await ports.current());
      control.assertCurrent();
      sendLocalWebJson(response, 200, shown);
      return true;
    }
    if (request.method === "GET") {
      sendLocalWebJson(response, 200, earlierNotifications(ports.home, url.searchParams.get("cursor"), url.searchParams.get("notification_id")));
      return true;
    }
    const call = { host: ports.host, request, entry: { home: ports.home, pages: ports.pages, placeOf: ports.placeOf }, signal: responseAbortSignal(response), assertCurrent: control.assertCurrent };
    const body = await readLocalWebBody(request), change = CHANGES.find(([field]) => Object.hasOwn(body, field));
    if (!change) throw new ActionError("actions.input_invalid", "Unknown notification change", { text_key: "common.error.invalid" });
    const answer = await change[1](<Input>(definition: ActionDefinition<Input, unknown>) => door.invoke(call, definition, body as Input));
    control.assertCurrent();
    sendLocalWebJson(response, 200, answer);
  } catch (error) { const refusal = localizeActionErrorResponse(error); writeLocalJson(response, refusal.status, refusal.body); }
  return true;
}
