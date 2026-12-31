/** One action as a draft's Manifest declares it, for a test that is about something else than its declaration. */
export const declaredAction = (capability_id: string, given: { readonly query?: true; readonly effect?: string; readonly permissions?: readonly string[]; readonly scheduling?: "concurrent" } = {}) => ({
  capability_id, operation: given.query ? "query" : "command",
  action: { title: capability_id, description: capability_id, kind: given.query ? "query" : "operation", scope: "project", effect: given.effect ?? (given.query ? "read" : "local_write"),
    audiences: ["user", "agent", "plugin"], permissions: given.permissions ?? [], subject_kinds: [], input_schema: { type: "object" }, output_schema: {}, ...(given.scheduling ? { scheduling: given.scheduling } : {}) },
});
