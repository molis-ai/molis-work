import { ActionError, findSubjectReader, isPlacementRelationPart, placementRelationType, SUBJECT_CONTEXT_TYPE, SUBJECT_REFERENCE_TYPE, type ActionReference, type ActionView, type PlacementRelationCreateInput, type PlacementRelationResult } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginActionDirectory } from "@molis-ai/molis-work-contracts/platform/plugin";
import { sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import type { FeedApplication } from "./application.js";
import { feedErrors } from "./contract/feed.js";
import { feedDisplayTitle } from "./helpers.js";

/**
 * What a promotion needs of whoever keeps goals, declared so a client is asked for both at once: reading an object, and the part of a
 * 「挂到…」 relation that makes a new target from one. Which plugin that is, `findGoalCreation` says.
 */
export const GOAL_KEEPER_ROLES = [{ input_type: SUBJECT_REFERENCE_TYPE, output_type: SUBJECT_CONTEXT_TYPE },
  { input_type: placementRelationType("create", "input"), output_type: placementRelationType("create", "output") }] as const;

/** Whoever keeps goals here and can make one from an object: the provider that reads `goal` objects, by its relation's `create` part. */
export function findGoalCreation(views: readonly ActionView[]): ActionReference | null {
  const reader = findSubjectReader(views, "goal");
  const found = reader.found !== "one" ? undefined : views.find(view => view.provider.provider_id === reader.view.provider.provider_id
    && view.availability.available && isPlacementRelationPart(view.action, "create"));
  return found ? { capability_id: found.capability_id, provider_id: found.provider.provider_id } : null;
}

export interface FeedGoalPromotionPorts {
  feed: FeedApplication;
  /** Whether the goal can still take work: it exists and is neither archived nor in the trash. */
  goalLive(goalId: string): Promise<boolean>;
  /** Makes the goal with the item as its input, in one call of its owner's action as the caller, and says which one it is. */
  createGoal(input: PlacementRelationCreateInput): Promise<string>;
  /** Runs the writes as one commit: the Host's synchronous transaction, or the Runtime's commit (which settles after the call's authority is checked again). */
  transaction<T>(operation: () => T): T | Promise<T>;
  /** Awaited before Feed writes: the call may have been withdrawn while the goal was made. */
  beforeEffect(): Promise<void>;
}

/**
 * Promote an item to a goal, or reuse the live goal it already has. The goal's owner makes the goal, takes the item as its input and decides
 * from the trusted caller whether the person asked; Feed keeps only the item's link. The two writes are separate, so a failure between them
 * leaves a goal no item points to; retrying with the same content asks for that goal again. Only the item's title goes
 * along, as the goal's name; its text was written by others and stays in the item. Once the goal is made, the item is linked to it whatever
 * happened to the item meanwhile: edited (spec slimming §5.8, no version check on one machine) or ignored (the promotion was asked first).
 */
export async function promoteFeedItemToGoal(ports: FeedGoalPromotionPorts, projectId: string, itemId: string) {
  const { feed } = ports;
  const item = feed.getItem(projectId, itemId);
  if (item.disposition === "archived") throw feedErrors.invalid_transition("Cannot promote an ignored Feed item", { key: "feed.error.item-ignored" });
  if (item.linked_goal_id && await ports.goalLive(item.linked_goal_id)) return { item, goal_id: item.linked_goal_id, created: false };
  // Another pull can bring the same material under a new event ID or in a different order.
  const materials = new Set(item.materials.map(m => sha256Json([m.title, m.canonical_url, m.content_hash, m.preview])));
  // Saving or dismissing and restoring an item changes read.revision. Identify the request by the item and its source content.
  const content = sha256Json([item.title, item.summary, item.body, item.body_omitted, item.url, item.author, item.attachments, [...materials].sort()]);
  // Localize only the proposed name. The source title stays empty when the item has none.
  const goalId = await ports.createGoal({ subject: { kind: "feed_item", id: item.item_id }, name: feedDisplayTitle(item),
    request_id: `feed-promote-${item.item_id}-${content}`, read: { title: item.title, revision: String(item.revision) } });
  await ports.beforeEffect();
  return await ports.transaction(() => {
    const ignored = feed.getItem(projectId, itemId).disposition === "archived";
    return { item: ignored ? feed.attachGoal(projectId, itemId, goalId) : feed.linkGoal(projectId, itemId, goalId, "promoted"), goal_id: goalId, created: true };
  });
}

/** Makes the goal through the caller's action directory (`services.actions.directory`, S-43), so the owner's own checks apply. */
export async function createGoalThroughDirectory(directory: PluginActionDirectory, input: PlacementRelationCreateInput): Promise<string> {
  const creation = findGoalCreation(await directory.discover());
  if (!creation) throw new ActionError("actions.plugin_unavailable", "No plugin makes goals from an object in the project", { text_key: "feed.error.goals-unavailable" });
  const { targets } = await directory.invoke<PlacementRelationResult>(creation, input);
  const goal = targets[0];
  if (goal?.kind !== "goal") throw new ActionError("actions.output_invalid", "The new goal was not returned", { text_key: "common.error.internal" });
  return goal.id;
}
