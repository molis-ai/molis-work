import type { ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import { goalRelationTypes } from "./goals.js";
import { nullableSchema as nullable } from "@molis-ai/molis-work-plugin-sdk";
import { text, identifier, boolean, object, enumeration } from "./goal-event-action-schemas.js";

const policyFields = { human_approval: boolean };
export const goalPolicySchema: ActionSchema = object(policyFields);
export const goalPolicyBindingSchema: ActionSchema = object({ policy_binding_id: text, goal_id: nullable(text), scope: enumeration(["project_default", "ancestor_minimum", "goal"]),
  policy: object(policyFields, []), state: enumeration(["active", "replaced", "withdrawn"]), created_by: text, reason: text, created_at: text });
export const goalRelationEndpoints = { from_goal_id: identifier, to_goal_id: identifier, type: { ...enumeration(goalRelationTypes),
  description: "For part_of, link child to parent. For depends_on, link the dependent goal to its prerequisite. Preserve the from-to direction for every type." } } as const;
export const goalRelationSchema: ActionSchema = object({ relation_id: text, project_id: text, ...goalRelationEndpoints, state: enumeration(["proposed", "active", "inactive"]),
  reason: text, created_by: text, created_at: text, deactivated_at: nullable(text) });
