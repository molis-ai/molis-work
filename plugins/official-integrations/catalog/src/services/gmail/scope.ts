/** Gmail Provider scope presets owned by the official Integration Plugin; their names are keys of Gmail's own words (`gmailSays`). */
export const GMAIL_SCOPE_PRESETS = [
  {
    value: "in:inbox is:unread",
    label_key: "gmail.scope.unread-inbox",
    description_key: "gmail.scope.unread-inbox-description",
    requiredLabels: ["INBOX", "UNREAD"],
  },
  {
    value: "in:inbox",
    label_key: "gmail.scope.inbox",
    description_key: "gmail.scope.inbox-description",
    requiredLabels: ["INBOX"],
  },
  {
    value: "is:starred",
    label_key: "gmail.scope.starred",
    description_key: "gmail.scope.starred-description",
    requiredLabels: ["STARRED"],
  },
  {
    value: "is:important",
    label_key: "gmail.scope.important",
    description_key: "gmail.scope.important-description",
    requiredLabels: ["IMPORTANT"],
  },
] as const;

export type GmailScope = typeof GMAIL_SCOPE_PRESETS[number]["value"];

export const GMAIL_DEFAULT_SCOPE: GmailScope = "in:inbox is:unread";

export function parseGmailScope(value: unknown): GmailScope | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().replace(/\s+/g, " ").toLowerCase();
  const preset = GMAIL_SCOPE_PRESETS.find((entry) => entry.value === normalized);
  return preset?.value ?? null;
}

export function normalizeGmailScope(value: unknown): GmailScope {
  return parseGmailScope(value) ?? GMAIL_DEFAULT_SCOPE;
}

export function gmailScopeMatchesLabels(
  scope: GmailScope,
  labelIds: readonly string[],
): boolean {
  const labels = new Set(labelIds.map((label) => label.toUpperCase()));
  const preset = GMAIL_SCOPE_PRESETS.find((entry) => entry.value === scope);
  return Boolean(preset?.requiredLabels.every((label) => labels.has(label)));
}
