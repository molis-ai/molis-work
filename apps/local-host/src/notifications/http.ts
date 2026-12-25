import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError, PERSONAL_SPACE_PROJECT_ID, type ActionDefinition, type ActionProviderRegistration, type ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import { NOTIFICATION_LEVELS } from "@molis-ai/molis-work-contracts/platform/notifications";
import { NOTIFICATION_LATER_CHANGED, type NotificationQuietInput, type NotificationSettings, type PersonNotifications } from "@molis-ai/molis-work-contracts/services/notifications";
import { localizeActionErrorResponse, webManagementAuthenticated } from "@molis-ai/molis-work-host-base";
import { webEffectControl } from "../authorization-settings-control.js";
import type { HostActionClients, HostAuthorizationAccess, HostHomeParts, HostProjects } from "../project-host-ports.js";
import { responseAbortSignal, webEntryDoor, webEntryProvider } from "../web-entry-actions.js";
import { readLocalWebBody, sendLocalWebJson, writeLocalJson } from "../web-http.js";
import { notificationKinds, PLATFORM } from "./kinds.js";
import { keepLater } from "./later.js";
import { earlierNotifications, systemNotifications } from "./list.js";
import { withPersonNotices } from "./person-notices.js";
import { kindRef, NOTIFICATIONS_PROVIDER, QUIET_ACTIONS, quietHandlers, quietInput, removeQuiet, saveQuiet } from "./quiet.js";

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
const text = { type: "string", minLength: 1 } as const, object = <const P extends Record<string, ActionSchema>, const R extends readonly (keyof P & string)[]>(properties: P, required: R) => ({ type: "object", properties, required }) as const;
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
    withPersonNotices(home, true, ({ all }) => {
      if (notification_id) { const kept = all.later(notification_id, until); if (kept) keepLater(home, partition_id, notification_id, until); }
      else if (object_id && until !== null) keepLater(home, partition_id, all.putOff({ owner_id: PLATFORM }, { partition_id, object_id, mark, until }, [...also, ...asks.flatMap(id => placeOf(id) ?? [])]), until);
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
  /** What counts now, with no page in front. */
  readonly current: () => Promise<PersonNotifications>;
  readonly projectTitle: (projectId: string) => Promise<string | null>;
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
      const shown = await systemNotifications(await ports.current(), id => id === PERSONAL_SPACE_PROJECT_ID ? Promise.resolve(null) : ports.projectTitle(id));
      control.assertCurrent();
      sendLocalWebJson(response, 200, shown);
      return true;
    }
    if (request.method === "GET") { sendLocalWebJson(response, 200, earlierNotifications(ports.home, url.searchParams.get("cursor"))); return true; }
    const call = { host: ports.host, request, entry: { home: ports.home, pages: ports.pages, placeOf: ports.placeOf }, signal: responseAbortSignal(response), assertCurrent: control.assertCurrent };
    const body = await readLocalWebBody(request), change = CHANGES.find(([field]) => Object.hasOwn(body, field));
    if (!change) throw new ActionError("actions.input_invalid", "Unknown notification change", { text_key: "common.error.invalid" });
    const answer = await change[1](<Input>(definition: ActionDefinition<Input, unknown>) => door.invoke(call, definition, body as Input));
    control.assertCurrent();
    sendLocalWebJson(response, 200, answer);
  } catch (error) { const refusal = localizeActionErrorResponse(error); writeLocalJson(response, refusal.status, refusal.body); }
  return true;
}
