/** Shared presentation in the settings, work summary and diagnostic clients. */
export const ASSISTANT_USAGE_FORMAT = String.raw`
  const MARK = { estimated: "workbench.assistant-side-context.estimated", partial: "workbench.assistant-side-context.partial", "partial-estimated": "workbench.assistant-side-context.partly-estimated" };
  const tag = (coverage) => MARK[coverage] ? globalThis.t.text("workbench.assistant-side-context.coverage-mark", { mark: globalThis.t.text(MARK[coverage]) }) : "", marked = (value, coverage) => coverage === "unknown" ? globalThis.t.text("workbench.assistant-side-context.unavailable") : globalThis.t.text("workbench.assistant-side-context.marked-value", { value: globalThis.format.number(value), mark: tag(coverage) });
  const subtotal = usage => usage.coverage.input === "unknown" && usage.coverage.output === "unknown"
    ? globalThis.t.text("workbench.assistant-side-context.unavailable")
    : globalThis.t.text("workbench.assistant-usage.tokens", { count: usage.input + usage.output })
      + (["input", "output"].some(field => ["estimated", "partial-estimated"].includes(usage.coverage[field])) ? tag("estimated") : "");
`;
