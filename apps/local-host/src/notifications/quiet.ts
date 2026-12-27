import { REMINDER_CHANNEL_ID } from "@molis-ai/molis-work-contracts/platform/notifications";
import { ACTION_FIELD_CHOICE_KEYS, type ActionSchema, bindActionHandler, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { NotificationKindRef, NotificationQuietInput, NotificationQuietRule } from "@molis-ai/molis-work-contracts/services/notifications";
import { type ActionShape, createActionDefinition } from "@molis-ai/molis-work-plugin-sdk";
import { notificationKinds, OWN_KINDS } from "./kinds.js";
import { withPersonNotices } from "./person-notices.js";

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
