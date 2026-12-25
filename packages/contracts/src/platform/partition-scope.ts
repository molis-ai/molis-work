/** The reserved identity of the personal partition. */
export const PERSONAL_SPACE_PROJECT_ID = "personal";
/** Every partition at once, where something of the person's may be used everywhere (`MemorySpaces`). No project has this id. */
export const MEMORY_EVERYWHERE = "*";

/**
 * Where a fact belongs once the `project_id: null` double track is gone (batch 110-1, specs/unified-partition-plugins §5.1, §6.2, R15).
 * A partition is a project or the personal space, whose id is `"personal"`: business objects, placement, search hits, the assistant's
 * working place and partition memory all name one. The person layer, `null`, sits above every partition — preferences, characters and the
 * person's global memory — and never means "the personal space". No business code reads `null` as personal.
 */
export type PartitionId = string;
/** How a search hit or a placement view names its partition to the person: the personal space, or a project by its title. */
export type PartitionLabel =
  | { readonly kind: "personal"; readonly partition_id: typeof PERSONAL_SPACE_PROJECT_ID }
  | { readonly kind: "project"; readonly partition_id: PartitionId; readonly title: string };
