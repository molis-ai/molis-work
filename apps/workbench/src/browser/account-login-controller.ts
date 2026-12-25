import { openAccountManagement } from "./account-tenants.js";
import { accountReloadHref } from "./account-desktop-nav.js";
import { openAccountTenants } from "./account-tenants.js";
import type { AccountView, LoginCapabilities } from "@molis-ai/molis-work-contracts/services/account";
import {
  type accountRequests,
  identifier,
  loginError,
  rememberIdentifier,
  watchProvider,
  type AuthReply,
} from "./account-auth-state.js";
import { loginField, loading, mark, markInvalid, node, rememberControl, surface } from "./account-login-view.js";
const readText = globalThis.t.text;

export function mountAccount(client: ReturnType<typeof accountRequests>, trigger: HTMLElement, onClose: () => void) {
  const { directEntry, request } = client;
  const { dialog, head, title, close, modes, form, message, social, help, isOpen } = surface(directEntry);
  form.addEventListener(
    "invalid",
    (event) => {
      if (event.target instanceof HTMLInputElement) event.target.setAttribute("aria-invalid", "true");
    },
    true,
  );
  let mode = "login",
    transaction: AuthReply | null = null,
    challenge: string | null = null,
    address = "",
    busy = false,
    generation = 0,
    retryAt = 0,
    timer: ReturnType<typeof setInterval> | undefined;
  let disposeManagement: (() => void) | undefined;
  let confirmed = false,
    retried = false;
  let methods: LoginCapabilities["methods"] | null = null;
  let stopWatching: (() => void) | undefined,
    providerWindow: Window | null = null;
  const buttons: [HTMLButtonElement, string][] = [];
  const cancel = () => {
    stopWatching?.();
    stopWatching = undefined;
    providerWindow?.close();
    providerWindow = null;
    const old = transaction;
    transaction = null;
    challenge = null;
    generation++;
    if (old)
      void request("/auth/transactions/" + old.handle + "/cancel", {}).catch(() => {
        /* Local page is already closed; Host expiry also fences abandoned attempts. */
      });
  };
  const field = (label: string, name: string, type: string, autocomplete: string) =>
    loginField(form, mode, label, name, type, autocomplete);
  const button = (text: string, action: () => void | Promise<void>, parent: HTMLElement = form) => {
    const b = node("button", readText(text), "mw-btn mw-btn--secondary");
    b.type = "button";
    b.onclick = action;
    parent.append(b);
    return b;
  };
  function draw() {
    clearInterval(timer);
    form.replaceChildren();
    form.toggleAttribute("data-account-login-method", !challenge && ["login", "email", "phone"].includes(mode));
    if (!methods) return;
    head.textContent =
      mode === "reset" || mode === "reset-ready" ? readText("workbench.account.recover-password") : title;
    form.hidden = !buttons.some(([b]) => !b.hidden) && mode !== "provider";
    if (form.hidden) return;
    buttons.forEach(([b, m]) => {
      b.disabled = busy;
      b.setAttribute("aria-pressed", String(m === mode));
    });
    if (mode === "provider") {
      form.append(node("p", readText("workbench.account.complete-authorization-browser-view-updates-automatically")));
      button("workbench.account.cancel-sign", () => {
        cancel();
        mode = "login";
        draw();
      });
      return;
    }
    if (challenge) {
      form.append(
        node(
          "p",
          readText(mode === "reset" ? "workbench.account.reset-recipient" : "workbench.account.code-recipient", {
            address: mode === "phone" ? address.replace(/^(\+86)(\d{3})\d{4}(\d{4})$/, "$1 $2****$3") : address,
          }),
          "mw-muted",
        ),
      );
      field("workbench.account.six-digit-code", "code", "text", "one-time-code");
      const resend = button("workbench.account.resend-code", () =>
        perform(async () => {
          if (mode === "phone" || mode === "email") {
            await sendCode(generation);
          } else {
            await request("/auth/transactions/" + transaction!.handle + "/resend", {});
            retryAt = Date.now() + 60000;
          }
        }),
      );
      resend.dataset.resend = "";
      const tick = () => {
        resend.disabled = busy || Date.now() < retryAt;
        resend.textContent =
          Date.now() < retryAt
            ? readText("workbench.account.resend-in", { seconds: Math.ceil((retryAt - Date.now()) / 1000) })
            : readText("workbench.account.resend-code");
      };
      timer = setInterval(tick, 1000);
      tick();
    } else if (mode === "reset-ready") {
      field("workbench.account.new-password-least-12-characters", "password", "password", "new-password");
      field("workbench.account.confirm-new-password", "confirm", "password", "new-password");
    } else {
      field(
        mode === "phone"
          ? "workbench.account.phone-field"
          : mode === "login"
            ? "workbench.account.email-or-phone"
            : "workbench.account.email",
        "address",
        mode === "phone" ? "tel" : mode === "login" ? "text" : "email",
        mode === "phone" ? "tel-national" : mode === "login" ? "username" : "email",
      );
      if (mode === "login") field("workbench.account.password", "password", "password", "current-password");
    }
    if (!challenge && (mode === "phone" || mode === "email")) {
      form.append(
        node(
          "p",
          readText(
            mode === "phone"
              ? "workbench.account.unregistered-phone-number-creates-account-after-verification"
              : "workbench.account.unregistered-email",
          ),
          "mw-muted",
        ),
      );
      const consent = node("label", "", "account-check"),
        check = node("input");
      check.type = "checkbox";
      check.required = true;
      const policy = node("a", readText("workbench.account.privacy-policy"));
      policy.href = "https://molis.ai/privacy";
      policy.target = "_blank";
      policy.rel = "noopener noreferrer";
      consent.append(check, document.createTextNode(readText("workbench.account.privacy-consent")), policy);
      form.append(consent);
    }
    if (mode === "login") {
      if (methods.includes("EMAIL_CODE"))
        button(
          "workbench.account.recover-password",
          () => switchMode("reset"),
          form.querySelector<HTMLElement>(".mw-field:has(input[name=password]) .account-label")!,
        ).className = "mw-btn mw-btn--link account-recover";
      rememberControl(form);
    } else if (challenge || mode === "reset" || mode === "reset-ready")
      // From a sign-in code, back to where the number or address was typed; from a reset, to the password.
      button("workbench.account.back-to-login", () =>
        switchMode(mode === "phone" || mode === "email" ? mode : "login"),
      ).className = "mw-btn mw-btn--link account-back";
    const submit = node(
      "button",
      readText(
        challenge
          ? "workbench.account.verify-continue"
          : mode === "reset-ready"
            ? "workbench.account.reset-password"
            : mode === "login"
              ? "workbench.account.sign"
              : "workbench.account.send-code",
      ),
      "mw-btn mw-btn--primary",
    );
    submit.type = "submit";
    submit.disabled = busy || !confirmed;
    form.append(submit);

    // The page itself does not take the focus as it opens; someone who pressed 重试 goes on in the form it brought back.
    if (!directEntry || challenge || retried || document.activeElement !== document.body)
      form.querySelector("input")?.focus({ preventScroll: true });
  }
  /** The one line under the form. What went wrong is marked as such: in red, behind the warning sign. */
  const say = (text = "", error = false) => {
    message.textContent = text;
    message.toggleAttribute("data-error", error);
    if (error) message.prepend(mark("circle-alert"));
  };
  const fail = (error: unknown) => {
    const issue = loginError(error);
    say(issue.text, true);
    if (issue.wait) retryAt = Date.now() + issue.wait * 1000;
    if (issue.code === "INVALID_CREDENTIALS" || issue.code === "INVALID_CODE" || issue.code === "CHALLENGE_EXPIRED")
      markInvalid(form);
  };
  async function perform(run: () => Promise<void>) {
    if (busy) return;
    const restore = loading(
      form,
      challenge || mode === "login" ? "workbench.account.signing-in" : "workbench.account.sending",
    );
    for (const toggle of form.querySelectorAll<HTMLButtonElement>(".account-reveal[aria-pressed=true]")) toggle.click();
    busy = true;
    say();
    form.setAttribute("aria-busy", "true");
    dialog.querySelectorAll<HTMLButtonElement>("button").forEach((b) => {
      if (b !== close) b.disabled = true;
    });
    try {
      await run();
    } catch (error) {
      if (isOpen()) fail(error);
    } finally {
      restore();
      busy = false;
      form.removeAttribute("aria-busy");
      if (isOpen()) {
        buttons.forEach(([b]) => (b.disabled = false));
        dialog.querySelectorAll<HTMLButtonElement>("button").forEach((b) => {
          b.disabled = b.hasAttribute("data-resend") && Date.now() < retryAt;
        });
      }
    }
  }
  function showAccount(account: Extract<AccountView, { state: "AUTHENTICATED" | "OFFLINE_CACHED" }>) {
    disposeManagement?.();
    disposeManagement = undefined;
    form.onsubmit = (e) => e.preventDefault();
    form.removeAttribute("data-account-login-method");
    transaction = null;
    challenge = null;
    clearInterval(timer);
    modes.replaceChildren();
    social.replaceChildren();
    form.replaceChildren();
    form.hidden = false;
    if (client.nonce && account.state === "AUTHENTICATED") {
      if (directEntry) {
        const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("molis-work-account") : null;
        // Workbench tabs read the account again on any message here; a sign-in page follows only this one.
        channel?.postMessage("signed-in");
        channel?.close();
      }
      if (dialog instanceof HTMLDialogElement) dialog.close();
      if (directEntry) {
        const opening = node("p", readText("workbench.account.opening-workbench"), "account-opening");
        opening.setAttribute("role", "status");
        form.append(opening);
        // D6-01: no address in the page carries a desktop flag; the native reload adds it while navigating.
        location.replace(accountReloadHref(location.origin, location.search, document.documentElement.dataset.nativeDesktop === "true"));
        return;
      }
      const status = node("main", readText("workbench.account.opening-workbench"), "arrival-stage");
      status.setAttribute("role", "status");
      status.dataset.accountLoginComplete = "";
      document.body.replaceChildren(status);
      if (typeof BroadcastChannel === "function") {
        const channel = new BroadcastChannel("molis-work-account");
        channel.postMessage({ login: client.nonce });
        channel.close();
      }
      setTimeout(() => {
        status.textContent = readText("workbench.account.close-sign-in-window");
      }, 5000);
      return;
    }
    if (!(dialog instanceof HTMLDialogElement)) return;
    help.hidden = false;
    form.append(node("p", account.user?.displayName || readText("workbench.account.signed")));
    if (account.state === "AUTHENTICATED") {
      const ui = [form, dialog, message, node, field, button, request, perform] as const,
        back = async () => {
          const view = await request<AccountView>("/session");
          if (isOpen() && (view.state === "AUTHENTICATED" || view.state === "OFFLINE_CACHED")) showAccount(view);
        };
      if (!client.nonce) {
        button("workbench.account.profile-security", () => {
          disposeManagement = openAccountManagement(ui, account.user, back);
        });
        button("workbench.account.personal-tenant-spaces", () => {
          disposeManagement = openAccountTenants(ui, account, back);
        });
      }
    }
    if (account.state === "OFFLINE_CACHED")
      say(readText("workbench.account.offline-account-status-cannot-be-confirmed"));
    if (!client.nonce) {
      const currentExit = button("workbench.account.sign-out", () => dialog.close());
      currentExit.dataset.personalAction = "logout";
      currentExit.dataset.accountLogoutScope = "CURRENT_LOGIN";
      const allExit = button("workbench.account.sign-out-on-all-products-and-devices", () => dialog.close());
      allExit.dataset.personalAction = "logout";
      allExit.dataset.accountLogoutScope = "ALL_MOLIS_PRODUCTS";
    }
    document
      .querySelectorAll("[data-unified-account-name]")
      .forEach((el) => (el.textContent = account.user?.displayName || readText("workbench.account.signed")));
  }
  async function sendCode(own: number) {
    const sent = await request("/auth/verification-codes", {
      purpose: "LOGIN",
      channel: mode === "phone" ? "SMS" : "EMAIL",
      address,
    });
    if (own !== generation) {
      void request("/auth/transactions/" + sent.verificationId + "/cancel", {}).catch(() => {
        /* A closed attempt also expires on the Host. */
      });
      return false;
    }
    transaction = { ...sent, handle: sent.verificationId };
    challenge = sent.verificationId;
    retryAt = Date.now() + Math.max(60, sent.retryAfterSeconds) * 1000;
    return true;
  }
  const submitStep = (body: unknown) => request("/auth/transactions/" + transaction!.handle + "/submit", body);
  async function startProvider(provider: string) {
    const external = (globalThis as typeof globalThis & { molisWorkOpenExternalUrl?: (url: string) => Promise<void> })
      .molisWorkOpenExternalUrl;
    if (busy || !confirmed) return;
    cancel();
    const own = generation;
    const popup = external ? null : window.open("about:blank", "_blank");
    if (popup) popup.opener = null;
    if (!external && !popup) {
      say(readText("workbench.account.allow-sign-window-open-try-again"), true);
      return;
    }
    providerWindow = popup;
    await perform(async () => {
      try {
        const result = await request("/auth/providers/" + provider + "/start", {});
        transaction = result;
        if (own !== generation) {
          cancel();
          return;
        }
        if (!result.browserStartUrl) throw Error("Provider URL missing");
        if (external) await external(result.browserStartUrl);
        else popup!.location.replace(result.browserStartUrl);
        mode = "provider";
        draw();
        stopWatching = watchProvider(
          client.send,
          result.handle,
          popup,
          (account) => {
            if (own !== generation || !isOpen()) return;
            showAccount(account);
            providerWindow?.close();
            providerWindow = null;
          },
          (error) => {
            if (own !== generation || !isOpen()) return;
            cancel();
            mode = "login";
            draw();
            if (error) fail(error);
            else say(readText("workbench.account.sign-was-not-completed-please-start-again"), true);
          },
        );
      } catch (error) {
        cancel();
        mode = "login";
        draw();
        throw error;
      }
    });
  }

  async function finish() {
    let result = await submitStep({ step: "COMPLETE" });
    if (result.account)
      showAccount(result.account as Extract<AccountView, { state: "AUTHENTICATED" | "OFFLINE_CACHED" }>);
    else {
      mode = "reset-ready";
      draw();
    }
  }
  form.onsubmit = (event: SubmitEvent) => {
    event.preventDefault();
    if (!confirmed) return;
    const values = new FormData(form),
      own = generation;
    void perform(async () => {
      const password = String(values.get("password") || "");
      if (values.has("confirm") && password !== values.get("confirm")) {
        say(readText("workbench.account.passwords-do-not-match"), true);
        markInvalid(form);
        return;
      }
      if (mode === "reset-ready") {
        await request("/password/reset", { resetHandle: transaction!.handle, newPassword: password });
        transaction = null;
        mode = "login";
        draw();
        say(readText("workbench.account.password-reset-please-sign-again"));
        return;
      }
      if (["login", "phone", "email"].includes(mode)) {
        if (!challenge) {
          address = identifier(String(values.get("address") || ""));
        }
        if (challenge || mode === "login") {
          const result = await client.send(
            challenge ? "/auth/login/code" : "/auth/login/password",
            challenge
              ? { verificationId: challenge, code: String(values.get("code") || "") }
              : { identifier: address, password },
            {
              opening: () => {
                if (own !== generation || !isOpen()) return;
                const submit = form.querySelector<HTMLButtonElement>("button[type=submit]");
                if (submit) {
                  submit.setAttribute("aria-live", "polite");
                  submit.textContent = readText("workbench.account.opening-workspace");
                }
              },
            },
          );
          if (own === generation && result.account?.state === "AUTHENTICATED") {
            if (mode === "login") rememberIdentifier(values.has("remember") ? String(values.get("address") || "") : "");
            showAccount(result.account);
          }
        } else if (await sendCode(own)) draw();
        return;
      }
      if (mode !== "reset") return;
      if (!transaction) {
        transaction = await request("/auth/transactions", { purpose: "PASSWORD_RESET", method: "EMAIL_CODE" });
        if (own !== generation) {
          cancel();
          return;
        }
      }
      if (challenge) {
        transaction = await submitStep({
          step: "VERIFY_CHALLENGE",
          challengeHandle: challenge,
          credential: String(values.get("code") || ""),
        });
        if (own !== generation) return;
        challenge = null;
        await finish();
        return;
      }
      address = String(values.get("address") || "").trim();
      const result = await submitStep({ step: "REQUEST_CHALLENGE", address });
      if (own !== generation) return;
      challenge = result.challengeHandle;
      retryAt = Date.now() + result.retryAfterSeconds * 1000;
      draw();
    });
  };
  function switchMode(next: string) {
    cancel();
    mode = next;
    address = "";
    retryAt = 0;
    say();
    draw();
  }
  const addModeButton = (next: string, modeButton: HTMLButtonElement) => {
    modeButton.className = "mw-toggle";
    buttons.push([modeButton, next]);
    modeButton.hidden = true;
  };
  addModeButton("login", button("workbench.account.sign-in-with-email", () => switchMode("login"), modes));
  addModeButton("email", button("workbench.account.sign-up-with-email", () => switchMode("email"), modes));
  addModeButton("phone", button("workbench.account.sign-in-with-phone-code", () => switchMode("phone"), modes));
  social.append(node("span", readText("workbench.account.other-methods"), "account-separator"));
  const addProviderButton = (provider: "GOOGLE" | "GITHUB", b: HTMLButtonElement) => {
    b.prepend(mark(provider));
    b.dataset.method = provider;
    b.hidden = true;
  };
  addProviderButton("GOOGLE", button("workbench.account.sign-in-with-google", () => startProvider("GOOGLE"), social));
  addProviderButton("GITHUB", button("workbench.account.sign-in-with-github", () => startProvider("GITHUB"), social));
  dialog.addEventListener("close", () => {
    disposeManagement?.();
    cancel();
    clearInterval(timer);
    form.reset();
    dialog.remove();
    onClose();
    const back = trigger.closest("details:not([open])")?.querySelector<HTMLElement>(":scope > summary") || trigger;
    // Opened from the account menu, which has closed: the focus goes back to the avatar that opened that menu.
    (back.checkVisibility()
      ? back
      : ([...document.querySelectorAll<HTMLElement>("[data-account-link]")].find((link) => link.checkVisibility()) ??
        back)
    ).focus();
  });

  function showMethods(available: LoginCapabilities["methods"], ready: boolean) {
    const previousMode = mode;
    const first = !methods;
    methods = available;
    confirmed = ready;
    const keys: Record<string, string> = { login: "ACCOUNT_PASSWORD", email: "EMAIL_CODE", phone: "PHONE_OTP" };
    const includes = (key: string) => available.some((value) => value === key);
    for (const [b, m] of buttons) b.hidden = !includes(keys[m]!);
    const visible = buttons.filter(([b]) => !b.hidden);
    modes.hidden = !visible.length;
    for (const b of social.querySelectorAll<HTMLButtonElement>("[data-method]")) {
      b.hidden = !includes(b.dataset.method!);
      b.disabled = !ready;
    }
    social.hidden = !social.querySelector("button:not([hidden])");
    if (!visible.some(([, key]) => key === mode)) mode = visible[0]?.[1] ?? "login";
    if (first || previousMode !== mode || !visible.length) draw();
    const recovery = form.querySelector<HTMLButtonElement>(".account-recover");
    if (recovery) recovery.hidden = !includes("EMAIL_CODE");
    const submit = form.querySelector<HTMLButtonElement>("button[type=submit]");
    if (submit) submit.disabled = !ready;
  }
  async function open() {
    if (!directEntry) {
      const account = await request<AccountView>("/session");
      if (!isOpen()) return;
      if (account.state === "AUTHENTICATED" || account.state === "OFFLINE_CACHED") {
        showAccount(account);
        if (!client.nonce && account.state === "AUTHENTICATED" && document.visibilityState === "visible")
          await request("/activity", { eventId: crypto.randomUUID(), kind: "OPEN" });
        return;
      }
      if (account.state === "EXPIRED")
        say(readText("workbench.account.session-expired-please-sign-again"));
    } else if (!document.body.dataset.loginMethods) {
      showMethods(["ACCOUNT_PASSWORD", "EMAIL_CODE", "PHONE_OTP", "GOOGLE", "GITHUB"], false);
    }
    const available = await client.methods();
    // No way to sign in is offered: said as such, with 重试, instead of a page with nothing on it.
    if (!available.length)
      throw Object.assign(new Error("No sign-in method is offered"), { code: "account.invalid_configuration" });
    if (isOpen()) showMethods(available, true);
  }
  const initialize = () =>
    void open().catch((error) => {
      if (!isOpen()) return;
      confirmed = false;
      methods = null;
      form.replaceChildren();
      modes.hidden = social.hidden = true;
      fail(error);
      button("common.control.retry", () => {
        retried = true;
        say();
        form.replaceChildren();
        initialize();
      }).focus({ preventScroll: true });
    });
  initialize();
  return dialog;
}
