import type {} from "@molis-ai/molis-work-plugin-sdk";
import { statusOf } from "@molis-ai/molis-work-plugin-sdk/browser";
const readText = globalThis.t.text;
import type { AccountView, LoginCapabilities } from "@molis-ai/molis-work-contracts/services/account";
export interface AuthReply {
  verificationId: string;
  handle: string;
  nextStep: string;
  challengeHandle: string;
  retryAfterSeconds: number;
  account?: AccountView;
  remoteRevocation?: string;
  status?: string;
  browserStartUrl?: string;
}

export function accountRequests() {
  const page = new URL(location.href);
  let loginNonce = page.searchParams.get("accountLogin");
  const directEntry = document.body.hasAttribute("data-account-entry") && !loginNonce;
  const entryPath = "/api/personal/login?entry=1";
  const send = async <T = AuthReply>(
    path: string,
    body?: unknown,
    {
      headers,
      method,
      signal,
      opening,
    }: {
      headers?: Record<string, string>;
      method?: "PATCH";
      signal?: AbortSignal;
      opening?: () => void;
    } = {},
  ): Promise<T> => {
    // Only a new user action can start a fresh attempt. Never replay a password, challenge or callback.
    if (
      directEntry &&
      body !== undefined &&
      (path.startsWith("/auth/providers/") ||
        ["/auth/login/password", "/auth/verification-codes", "/auth/transactions"].includes(path))
    ) {
      // The desktop bridge forwards the retry nonce only on the original entry URL.
      const entry = await globalThis.molisWorkRequest<{ loginUrl: string }>(entryPath, {
        control: true,
        body: {},
        ...(loginNonce ? { headers: { "X-Molis-Account-Login": loginNonce } } : {}),
      });
      loginNonce = new URL(entry.loginUrl, location.origin).searchParams.get("accountLogin");
      if (!loginNonce) throw new Error(readText("common.error.account-page-expired"));
    }
    const observer = opening && loginNonce ? new AbortController() : undefined;
    if (observer && opening) {
      void globalThis
        .molisWorkRequest<{ data: { opening: boolean } }>("/api/account/auth/login/opening", {
          control: true,
          signal: observer.signal,
          headers: { "X-Molis-Account-Login": loginNonce! },
        })
        .then((reply) => {
          if (!observer.signal.aborted && reply.data.opening) opening();
        })
        .catch(() => {
          /* Progress is optional, the submission owns the final result. */
        });
    }
    try {
      const reply = await globalThis.molisWorkRequest<{ data: T }>("/api/account" + path, {
        control: true,
        ...(signal ? { signal } : {}),
        ...(method ? { method } : {}),
        ...(body === undefined ? {} : { body }),
        ...(headers || loginNonce
          ? { headers: { ...headers, ...(loginNonce ? { "X-Molis-Account-Login": loginNonce } : {}) } }
          : {}),
      });
      return reply.data;
    } finally {
      observer?.abort();
    }
  };

  const methods = async (): Promise<LoginCapabilities["methods"]> => {
    if (!directEntry) return (await send<LoginCapabilities>("/auth/capabilities")).methods;
    const cached = document.body.dataset.loginMethods;
    return cached
      ? JSON.parse(cached)
      : (await globalThis.molisWorkRequest<LoginCapabilities>(entryPath, { control: true })).methods;
  };
  return {
    send,
    request: <T = AuthReply>(path: string, body?: unknown, headers?: Record<string, string>, method?: "PATCH") =>
      send<T>(path, body, { ...(headers ? { headers } : {}), ...(method ? { method } : {}) }),
    methods,
    directEntry,
    get nonce() {
      return loginNonce;
    },
  };
}
export function loginError(error: unknown) {
  const failure = error as { code?: string; text_key?: string; body?: { text_key?: string; details?: { authCode?: string; reason?: string; retryAfterSeconds?: number } } };
  const code = failure.body?.details?.authCode || failure.code;
  const wait = failure.body?.details?.retryAfterSeconds;
  const textKey = typeof failure?.text_key === "string"
    ? failure.text_key
    : typeof failure?.body?.text_key === "string"
      ? failure.body.text_key
      : "";
  const textKeys: Record<string, string> = {
    "workbench.account.error.restart-verification": readText("workbench.account.error.restart-verification"),
    "workbench.account.error.provider-url-missing": readText("workbench.account.error.provider-url-missing"),
  };
  const texts: Record<string, string> = {
    INVALID_CREDENTIALS: readText("workbench.account.email-password-code-incorrect-please-try-again"),
    CHALLENGE_EXPIRED: readText("workbench.account.code-has-expired-request-new-code"),
    TRANSACTION_EXPIRED: readText("workbench.account.verification-expired-please-start-again"),
    RATE_LIMITED: readText("workbench.account.too-many-attempts-please-try-again-later"),
    IDENTITY_IN_USE: readText("workbench.account.sign-method-belongs-another-account"),
    LAST_LOGIN_METHOD: readText("workbench.account.keep-least-one-usable-sign-method-link-another"),
    VERSION_CONFLICT: readText("workbench.account.account-state-changed-go-back-reload-before-continuing"),
    SESSION_EXPIRED: readText("workbench.account.session-expired-please-sign-again"),
    REAUTH_REQUIRED: readText("workbench.account.verify-current-account-again"),
    FORBIDDEN: readText("workbench.account.do-not-have-permission-refresh-account-status"),
    TENANT_DISABLED: readText("workbench.account.tenant-disabled-contact-platform-administrator"),
    OWNER_TRANSFER_REQUIRED: readText("workbench.account.complete-ownership-transfer-before-leaving"),
    NOT_FOUND: readText("workbench.account.record-unavailable-refresh-try-again"),
    "account.invalid_configuration": readText("workbench.account.account-service-not-configured"),
    // Nothing opens here without a sign-in, so the page says what to do, not that local work goes on. A key store that cannot be read says so itself.
    ...(failure.body?.details?.reason === "credential_store" ? {} : { "account.unavailable": readText("workbench.account.service-out-of-reach") }),
    "account.timeout": readText("workbench.account.service-out-of-reach"),
    "actions.service_unavailable": readText("workbench.account.service-out-of-reach"),
  };
  return {
    code,
    wait,
    text:
      texts[code || ""] ||
      textKeys[textKey] ||
      // What only the Host can say: which part of the setup is missing, the port a sign-in needs, an operation still going on.
      ((code === "account.forbidden" || code === "account.unavailable" || code?.startsWith("actions.")) && failure instanceof Error && failure.message) ||
      readText("workbench.account.unable-complete-step-try-again-start-over"),
  };
}
export function nationalNumber(value: string) {
  return value.trim().replace(/[\s-]/gu, "").replace(/^\+86/u, "");
}
export function identifier(value: string) {
  const trimmed = value.trim(),
    number = nationalNumber(trimmed);
  return /^1[3-9][0-9]{9}$/u.test(number) ? "+86" + number : trimmed;
}
const remembered = "molis-work:remembered-identifier";
export function readIdentifier() {
  try {
    return localStorage.getItem(remembered) ?? "";
  } catch {
    return "";
  }
}
export function rememberIdentifier(value: string) {
  try {
    if (value) localStorage.setItem(remembered, value.trim());
    else localStorage.removeItem(remembered);
  } catch {
    /* Private browsing can disable persistence. */
  }
}
/**
 * Follows one authorization in the browser until it is done. A read with no answer says nothing about it, so the page keeps asking; only a
 * cancelled, expired or refused transaction, or a closed window whose authorization had not gone through, ends it.
 */
export function watchProvider<Reply extends { status?: string }>(
  request: (path: string, signal: AbortSignal) => Promise<Reply>,
  handle: string,
  popup: Window | null,
  success: (reply: Reply) => void,
  failed: (error?: unknown) => void,
) {
  let reading = new AbortController();
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const check = popup
    ? setInterval(() => {
        if (!popup.closed) return;
        clearInterval(check);
        closed = true;
        void listen(false);
      }, 350)
    : undefined;
  function stop() {
    reading.abort();
    clearInterval(check);
    clearTimeout(timer);
  }
  async function listen(wait: boolean) {
    reading.abort();
    clearTimeout(timer);
    const { signal } = (reading = new AbortController());
    try {
      const reply = await request("/auth/transactions/" + handle + (wait ? "/wait" : ""), signal);
      if (signal.aborted) return;
      if (reply.status === "CONSUMED") {
        stop();
        success(reply);
      } else if (closed || reply.status === "CANCELLED" || reply.status === "EXPIRED") {
        stop();
        failed();
      } else timer = setTimeout(() => void listen(true), wait ? 50 : 1000);
    } catch (error) {
      if (signal.aborted) return;
      const status = statusOf(error);
      if (wait || status === 0 || (status !== undefined && status >= 500)) {
        timer = setTimeout(() => void listen(false), 1000);
        return;
      }
      stop();
      failed(error);
    }
  }
  void listen(true);
  return stop;
}
