import { sessionSourceFailure, type SessionPortFailureKind } from "@molis-ai/molis-work-service-sessions";

const sourceWords = {
  tool_missing: "workbench.sessions.reason-tool-missing",
  version_mismatch: "workbench.sessions.reason-version-mismatch",
  timed_out: "workbench.sessions.reason-timed-out",
  read_error: "workbench.sessions.reason-read-error",
  parse_error: "workbench.sessions.reason-parse-error",
  login_expired: "workbench.sessions.reason-login-expired",
  connection_removed: "workbench.sessions.reason-connection-removed",
  account_changed: "workbench.sessions.reason-account-changed",
} as const satisfies Record<SessionPortFailureKind, string>;

/** Sessions owns the code, retry policy and failure details. The local reader supplies its explanation. */
export function sourceFailure(kind: SessionPortFailureKind, diagnostic: string, retryable: boolean, text_key: string = sourceWords[kind]) {
  return Object.assign(sessionSourceFailure(kind, diagnostic, retryable), { text_key });
}
