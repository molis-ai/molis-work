import type {} from "@molis-ai/molis-work-plugin-sdk";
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

export function accountRequests(localWorkbench = false) {
  const page = new URL(location.href);
  let loginNonce = page.searchParams.get("accountLogin");
  const directEntry = document.body.hasAttribute("data-account-entry") && !loginNonce;
  const installation = directEntry || localWorkbench;
  let attempt: string | undefined;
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
      installation &&
      body !== undefined &&
      (path.startsWith("/auth/providers/") ||
        ["/auth/login/password", "/auth/verification-codes", "/auth/transactions"].includes(path))
    ) {
      // The desktop bridge forwards the retry nonce only on the original entry URL.
      // The Host retains the initial destination for that form's verified retries.
      const start = localWorkbench && !loginNonce ? entryPath + "&space=local" : entryPath;
      const entry = await globalThis.molisWorkRequest<{ loginUrl: string; loginAttempt: string }>(start, {
        control: true,
        body: {},
        ...(loginNonce ? { headers: { "X-Molis-Account-Login": loginNonce } } : {}),
      });
      attempt = entry.loginAttempt;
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
    if (!installation) return (await send<LoginCapabilities>("/auth/capabilities")).methods;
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
    installation,
    release() {
      if (!localWorkbench || !attempt) return;
      const id = attempt;
      attempt = undefined;
      void globalThis.molisWorkRequest("/api/personal/login-cancel?" + new URLSearchParams({attempt:id}),
        {control:true,body:{}}).catch(() => { /* A superseded attempt cannot cancel the new owner. */ });
    },
    get nonce() {
      return loginNonce;
    },
  };
}
export function loginError(error: unknown) {
  const failure = error as { code?: string; body?: { details?: { authCode?: string; retryAfterSeconds?: number } } };
  const code = failure.body?.details?.authCode || failure.code;
  const wait = failure.body?.details?.retryAfterSeconds;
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
    "account.invalid_configuration": readText(
      "workbench.account.account-service-not-configured-local-features-remain-available",
    ),
  };
  return {
    code,
    wait,
    text:
      texts[code || ""] ||
      (code === "account.forbidden" && failure instanceof Error && failure.message) ||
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
export function watchProvider(
  request: ReturnType<typeof accountRequests>["send"],
  handle: string,
  popup: Window | null,
  success: (account: Extract<AccountView, { state: "AUTHENTICATED" }>) => void,
  failed: (error?: unknown) => void,
) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const check = popup
    ? setInterval(() => {
        if (popup.closed) {
          stop();
          failed();
        }
      }, 350)
    : undefined;
  function stop() {
    controller.abort();
    clearInterval(check);
    clearTimeout(timer);
  }
  const path = "/auth/transactions/" + handle;
  async function listen(wait: boolean) {
    try {
      const reply = await request(path + (wait ? "/wait" : ""), undefined, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (reply.status === "CONSUMED") {
        if (reply.account?.state !== "AUTHENTICATED") throw Error("Missing provider session");
        stop();
        success(reply.account);
        return;
      }
      if (reply.status === "CANCELLED" || reply.status === "EXPIRED") {
        stop();
        failed();
        return;
      }
      timer = setTimeout(() => void listen(true), wait ? 50 : 1000);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (wait) {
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
