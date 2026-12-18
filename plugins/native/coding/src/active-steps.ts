/** Active leaf steps only: excludes parent containers (`parent_id` targets), `skipped`, and `scope_removed` steps. */
export function activeLeafSteps<T extends { readonly id: string; readonly parent_id?: string; readonly skipped?: boolean; readonly scope_removed?: boolean }>(nodes: readonly T[]): T[] {
  const parentIds = new Set(nodes.flatMap(node => node.parent_id ? [node.parent_id] : []));
  return nodes.filter(node => !parentIds.has(node.id) && !node.skipped && !node.scope_removed);
}
