export const SKIP_REASON = {
  hidden: "hidden",
  unsupported: "unsupported",
  tooLarge: "too_large",
  unreadable: "unreadable",
  missing: "missing",
  truncated: "truncated",
} as const;

export type ImportSkipReason = typeof SKIP_REASON[keyof typeof SKIP_REASON];
