import { githubSays } from "./words.js";

/** Interpret GitHub notification cursor identity and the read-only source-sync authorization shown to users (separate write actions request their own granted scopes). */
export function githubAccountPresentation(cursor: unknown, currentAccountLabel: string | null) {
  if (!cursor || typeof cursor !== "object" || Array.isArray(cursor)) return null;
  const record = cursor as Record<string, unknown>;
  if (record.provider !== "github") return null;
  const accountLabel = typeof record.account_login === "string" && record.account_login.trim()
    ? `@${record.account_login.trim()}`
    : currentAccountLabel;
  const scopes = Array.isArray(record.granted_scopes)
    ? record.granted_scopes.filter((scope): scope is string => typeof scope === "string" && Boolean(scope.trim()))
    : [];
  const authorizationKind = record.authorization_kind === "classic_pat_or_oauth_repo"
    ? "classic_pat_or_oauth_repo"
    : record.authorization_kind === "classic_pat_or_oauth_notifications"
      ? "classic_pat_or_oauth_notifications"
      : "unknown";
  const scopeCopy = authorizationKind === "classic_pat_or_oauth_repo"
    ? githubSays("github.account.scope-repo")
    : authorizationKind === "classic_pat_or_oauth_notifications"
      ? githubSays("github.account.scope-notifications")
      : githubSays("github.account.scope-unknown");
  return {
    account_label: accountLabel,
    scope: scopeCopy,
    authorization: {
      provider: "github",
      kind: authorizationKind,
      granted_scopes: scopes,
      // Source sync reads only; separate write actions declare their own POST/PATCH scopes.
      molis_work_http_methods: ["GET"],
    },
  };
}
