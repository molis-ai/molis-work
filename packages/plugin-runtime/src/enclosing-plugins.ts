import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";

/**
 * The other plugins a plugin's call made inside `outer` passes through (`ActionCallContext.enclosing_plugins`, outermost first): those `outer`
 * itself passed through, the plugin whose action directory handed `outer` on (`delegated_by`) and `outer`'s plugin principal, never `self`. A
 * person's, Agent's or workflow's call adds none. The Host's permission service asks each of them about what a called action names, as it
 * asks the caller (C-11: the intersection only narrows; 统筹 12-05 security review), on every road a plugin reaches another provider by: its
 * own calls, its dynamic dependencies, the jobs it keeps and the calls its action directory hands on.
 */
export function enclosingPluginsOf(outer: Pick<ActionCallContext, "principal" | "enclosing_plugins" | "delegated_by"> | undefined, self: string):
  { readonly enclosing_plugins?: readonly string[] } {
  if (!outer) return {};
  const through = [...(outer.enclosing_plugins ?? []), ...(outer.delegated_by !== undefined ? [outer.delegated_by] : []),
    ...(outer.principal?.kind === "plugin" ? [outer.principal.plugin_uuid] : [])];
  const unique = [...new Set(through)].filter(id => id !== self);
  return unique.length ? { enclosing_plugins: Object.freeze(unique) } : {};
}
