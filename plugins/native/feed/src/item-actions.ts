import { objectSchema as closed, createActionDefinition } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { FEED_PLUGIN_ID } from "./constants.js";
import { modelReadsAction, bindActionHandler, retainActionAuthority, ActionError, defineSubjectOffersAction, type ActionAvailability, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type ActionReference, type InferActionInput, type ActionSchema, type ActionView, type SubjectActionOffer } from "@molis-ai/molis-work-contracts/platform/actions";
import type { FeedApplication } from "./application.js";
import { findGoalCreation, GOAL_KEEPER_ROLES, type promoteFeedItemToGoal } from "./goal-promotion.js";
import type { FeedItemPlace } from "./contract/feed.js";
import { admitToInbox } from "./application-support.js";
import type { FeedItemRecord } from "./projection.js";

const id = { type: "string", minLength: 1, maxLength: 200 } as const;
const item = { type: "object", properties: { item_id: { type: "string" }, revision: { type: "integer" }, disposition: { type: "string" } }, required: ["item_id", "revision"] };
const itemResult: ActionSchema = { type: "object", properties: { item }, required: ["item"] };
const waitingEntries = { type: "array", items: closed({ entry_id: id, reason: { type: "string" }, status: { enum: ["open", "in_progress"] }, detail: { type: "object" } }, ["entry_id", "reason", "status", "detail"]) } as const;
const placeSchema = closed({ disposition: { enum: ["inbox", "saved", "promoted", "archived"] }, ignored_from: { enum: ["inbox", "saved", "promoted", null] }, ignored: waitingEntries, waiting: waitingEntries }, ["disposition", "ignored_from", "ignored", "waiting"]);
/** `before` is where the item was; a call that moved nothing has none. */
const movedResult: ActionSchema = { type: "object", properties: { item, before: placeSchema }, required: ["item"] };
const putBack = { undo: { capability_id: "feed.items.put_back", input: { item_id: "item.item_id", revision: "item.revision", before: "before" } } } as const;
/** The entry adding made or reopened, and what closes it again; none when it was already waiting. */
const addedSchema = closed({ entry_id: id, revision: { type: "integer", minimum: 1 }, status: { enum: ["done", "dismissed"] } }, ["entry_id", "revision", "status"]);
type FeedInboxAdded = InferActionInput<typeof addedSchema>;
/** What an item action declares beyond the common shape: that it may run beside the queue, the actions it depends on, and that its records are a Session's. */
interface ItemActionExtras extends Pick<ActionDefinition["action"], "undo" | "nothing_to_undo"> { scheduling?: "concurrent"; required_actions?: ActionReference[]; required_roles?: readonly { readonly input_type: string; readonly output_type: string }[]; authorship?: "session" }
const define = <O>() => <const S extends ActionSchema>(suffix: string, title: string, description: string, input: S, output: ActionSchema, permissions: string[], extras: ItemActionExtras = {}) => {
  // An item's state also shows in its row on the project's Home, so the Home rereads Feed's slice after each item command.
  return createActionDefinition<InferActionInput<S>, O>(`feed.items.${suffix}`, "local_write", { title, description, ...extras,
    invalidates: ["self", "home"], audiences: ["user", "agent", "workflow", "mcp"], permissions,
    subject_kinds: ["feed_item"], input_subject: { id: "item_id" }, input_schema: input, output_schema: output });
};

export interface FeedItemResult { item: FeedItemRecord }
export interface FeedItemMoved extends FeedItemResult { before?: FeedItemPlace }
export interface FeedPromoteResult { item: FeedItemRecord; goal_id: string; created: boolean }
/** Each command acts on the item as it is now: on this machine the last action wins (spec slimming §5.8). */
export const feedItemActions = {
  offers: defineSubjectOffersAction("feed.items.offers", ["feed_item"], "Feed 可用动作", ["feed:read"], [
    { offer_id: "feed.inbox", title: "加入收件箱", action: { capability_id: "feed.items.inbox" } },
    { offer_id: "feed.save", title: "保存为资料", action: { capability_id: "feed.items.disposition" } },
    { offer_id: "feed.promote", title: "转为目标", action: { capability_id: "feed.items.promote" } },
    { offer_id: "feed.archive", title: "忽略", action: { capability_id: "feed.items.disposition" } },
    { offer_id: "feed.restore", title: "恢复到订阅", action: { capability_id: "feed.items.restore" } },
  ]),
  read: define<FeedItemResult>()("read", "标为已读", "Mark one Feed item as read without changing its destination.", closed({ item_id: id }, ["item_id"]), itemResult, ["feed:read", "feed:write"], { nothing_to_undo: true }),
  inbox: define<FeedItemResult & { added?: FeedInboxAdded }>()("inbox", "加入收件箱", "Send this item to Inbox and apply the current Inbox rules to decide the next step.",
    closed({ item_id: id }, ["item_id"]), { type: "object", properties: { item, added: addedSchema }, required: ["item"] }, ["feed:read", "feed:write", "inbox:write"],
    { scheduling: "concurrent", undo: { capability_id: "feed.items.leave_inbox", input: { item_id: "item.item_id", added: "added" } } }),
  leaveInbox: define<FeedItemResult>()("leave_inbox", "撤销加入收件箱", "Undo adding an item to Inbox with the added entry that call returned. The item stays in Feed. Refused if the entry was handled or raised again since.",
    closed({ item_id: id, added: addedSchema }, ["item_id", "added"]), itemResult, ["feed:read", "feed:write", "inbox:write"]),
  putBack: define<FeedItemResult>()("put_back", "撤销消息处理", "Undo saving, ignoring or restoring an item with the revision and before that call returned: its destination and its waiting Inbox entries. Refused if the item changed since.",
    closed({ item_id: id, revision: { type: "integer", minimum: 1 }, before: placeSchema }, ["item_id", "revision", "before"]), itemResult, ["feed:read", "feed:write"]),
  disposition: define<FeedItemMoved>()("disposition", "保存或忽略", "Save the item as material (saved) or ignore it (archived). The last choice takes effect.",
    closed({ item_id: id, disposition: { enum: ["saved", "archived"] } }, ["item_id", "disposition"]), movedResult, ["feed:read", "feed:write"], putBack),
  restore: define<FeedItemMoved>()("restore", "恢复到订阅", "Return an ignored or processed item to Feed.",
    closed({ item_id: id }, ["item_id"]), movedResult, ["feed:read", "feed:write"], putBack),
  undoIgnore: define<FeedItemMoved>()("undo_ignore", "撤销忽略", "Undo ignoring an item: put it back where it was when it was ignored (in Feed, saved, or made a goal) and reopen the Inbox entries ignoring closed. An item that is not ignored is left as it is.",
    closed({ item_id: id }, ["item_id"]), movedResult, ["feed:read", "feed:write"], putBack),
  promote: define<FeedPromoteResult>()("promote", "转为目标", "Create a goal with this item as reference input or reuse a valid linked goal. Only direct action by the person confirms a new goal. Requests by assistants, AI, workflows or external tools await that person's confirmation.",
    closed({ item_id: id }, ["item_id"]),
    { type: "object", properties: { item, goal_id: { type: "string" }, created: { type: "boolean" } }, required: ["item", "goal_id", "created"] },
    ["feed:read", "feed:write", "goals:read", "goals:write"], { authorship: "session", required_roles: GOAL_KEEPER_ROLES }),
} as const;
export const FEED_ITEM_ACTIONS: readonly ActionDefinition[] = Object.values(feedItemActions);

/** Whether a directory listing offers Feed's promotion as runnable now (Feed's own promote action, and an available plugin that makes goals from an object). */
export function promoteOffered(views: readonly ActionView[]): boolean {
  return views.some(view => view.capability_id === feedItemActions.promote.capability_id
    && view.provider.plugin_id === FEED_PLUGIN_ID && view.availability.available) && findGoalCreation(views) !== null;
}

export interface FeedItemActionPorts {
  inboxActive(itemId: string): boolean;
  /** Turning an item into a goal through the caller's action directory; absent where this installation may not delegate. */
  promotion?: {
    run(itemId: string, caller: ActionExecutionContext): ReturnType<typeof promoteFeedItemToGoal>;
    /** Whether the project keeps goals now, asked without a call: the action itself is unavailable where it does not. */
    availability(): ActionAvailability;
    /** Whether it can run for this caller now (the action that makes the goal is there and granted); the offer follows it. */
    offered(): Promise<boolean>;
  };
}

export function createFeedItemHandlers(feed: FeedApplication, board: string, ports: FeedItemActionPorts): ActionHandlerBinding[] {
  const moving = (itemId: string, move: () => FeedItemRecord): FeedItemMoved => {
    const { revision } = feed.getFeedItem(board, itemId), before = feed.place(board, itemId), item = move();
    return { item, ...(item.revision === revision ? {} : { before }) };
  };
  const ref = (definition: ActionDefinition) => ({ capability_id: definition.capability_id });
  return [
    bindActionHandler(feedItemActions.offers, async (input, caller) => {
      const model = modelReadsAction(caller);
      if (input.subject.kind !== "feed_item") throw new ActionError("actions.subject_mismatch", "Feed offers require a feed_item subject", { text_key: "common.error.invalid" });
      let current: FeedItemRecord;
      try { current = feed.getFeedItem(board, input.subject.id); } catch (error) {
        if (!(error instanceof ActionError) || error.code !== "feed.item_not_found") throw error;
        throw new ActionError("actions.subject_unavailable", "Feed item not found", { text_key: "feed.error.item-not-found" });
      }
      const at = { item_id: current.item_id };
      if (current.disposition === "archived") return { offers: [{ offer_id: "feed.restore", title: model ? "Restore to Feed" : (tryUiText("feed.item.offer.restore") ?? "Restore to Feed"), action: ref(feedItemActions.restore), input: at }] };
      const offers: SubjectActionOffer[] = [];
      if (!ports.inboxActive(current.item_id)) offers.push({ offer_id: "feed.inbox", title: model ? "Add to Inbox" : (tryUiText("feed.item.offer.inbox") ?? "Add to Inbox"), action: ref(feedItemActions.inbox), input: at });
      if (current.disposition !== "saved") offers.push({ offer_id: "feed.save", title: model ? "Save as material" : (tryUiText("feed.item.offer.save") ?? "Save as material"), action: ref(feedItemActions.disposition), input: { ...at, disposition: "saved" } });
      // The entry follows the action behind it: where Goals cannot be written through for this caller, promotion is not offered.
      if (!current.linked_goal_id && await ports.promotion?.offered()) offers.push({ offer_id: "feed.promote", title: model ? "Create a goal" : (tryUiText("feed.item.offer.promote") ?? "Create a goal"), action: ref(feedItemActions.promote), input: at });
      offers.push({ offer_id: "feed.archive", title: model ? "Dismiss" : (tryUiText("feed.item.offer.archive") ?? "Dismiss"), action: ref(feedItemActions.disposition), input: { ...at, disposition: "archived" } });
      return { offers };
    }),
    bindActionHandler(feedItemActions.read, input => ({ item: feed.markRead(board, input.item_id) })),
    // Not `async`: validation and admission run synchronously inside the Runtime's write transaction so any throw rolls back cleanly.
    bindActionHandler(feedItemActions.inbox, (input, caller) => {
      const item = feed.getFeedItem(board, input.item_id);
      const before = feed.manualEntry(board, item.item_id);
      const { entry } = admitToInbox(feed, board, item.item_id, caller.delegated_audience ?? caller.audience);
      // Admission starts the Inbox next-step judgment with this caller's authority, as the Workbench route always did. The
      // action runs beside the project's queue while the model answers, so it judges the exact entry it admitted and no other's.
      return feed.flushPendingInboxJudgments([entry.entry_id], retainActionAuthority(caller, feedItemActions.inbox))
        .then(() => ({ item, ...(before?.status === "open" || before?.status === "in_progress" ? {}
          : { added: { entry_id: entry.entry_id, revision: entry.revision, status: before?.status === "done" ? "done" as const : "dismissed" as const } }) }));
    }),
    bindActionHandler(feedItemActions.disposition, input => moving(input.item_id, () => feed.setDisposition(board, input.item_id, input.disposition))),
    bindActionHandler(feedItemActions.leaveInbox, input => ({ item: feed.leaveInbox(board, input.item_id, input.added) })),
    bindActionHandler(feedItemActions.putBack, input => ({ item: feed.putBack(board, input.item_id, input.revision, input.before as FeedItemPlace) })),
    bindActionHandler(feedItemActions.restore, input => moving(input.item_id, () => feed.restoreToFeed(board, input.item_id))),
    bindActionHandler(feedItemActions.undoIgnore, input => moving(input.item_id, () => feed.undoIgnore(board, input.item_id))),
    bindActionHandler(feedItemActions.promote, (input, caller) => ports.promotion!.run(input.item_id, caller), { availability: () => ports.promotion?.availability()
      ?? { available: false, code: "actions.plugin_unavailable", reason: "Goal promotion is unavailable in the project", text_key: "feed.error.goals-unavailable" } }),
  ];
}
