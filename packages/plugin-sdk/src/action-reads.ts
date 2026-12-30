import type { ActionView } from "@molis-ai/molis-work-contracts/platform/actions";

/** A look at what is already here: it asks nobody outside, calls no model and costs nothing extra. That something only reads does not say so by itself. */
export const readsInside = ({ operation, action }: Pick<ActionView, "operation" | "action">): boolean => operation === "query" && action.effect === "read" && !action.external
  && action.execution?.cost !== "metered" && !action.permissions.includes("model:invoke");
