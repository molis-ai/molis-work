import { openAccountManagement, openAccountTenants, type AccountUi } from "./account-tenants.js";
import { accountReloadHref } from "./account-desktop-nav.js";
import type { AccountView, LoginCapabilities } from "@molis-ai/molis-work-contracts/services/account";
import {
  type accountRequests,
  identifier,
  loginError,
  rememberIdentifier,
  watchProvider,
  type AuthReply,
} from "./account-auth-state.js";
import {
  drawLoginForm,
  loading,
  loginField,
  mark,
  markInvalid,
  node,
  renderDirectOpeningStatus,
  renderSignedInDialog,
  renderStandaloneLoginComplete,
  surface,
  viewButton,
} from "./account-login-view.js";

const readText = globalThis.t.text;

type SignedInAccount = Extract<AccountView, { state: "AUTHENTICATED" | "OFFLINE_CACHED" }>;
type AccountClient = ReturnType<typeof accountRequests>;

interface AuthControllerState {
  mode: string;
  transaction: AuthReply | null;
  challenge: string | null;
  address: string;
  busy: boolean;
  generation: number;
  retryAt: number;
  timer: ReturnType<typeof setInterval> | undefined;
  disposeManagement: (() => void) | undefined;
  confirmed: boolean;
  retried: boolean;
  methods: LoginCapabilities["methods"] | null;
  stopWatching: (() => void) | undefined;
  providerWindow: Window | null;
}

interface AuthControllerActions {
  cancel(): void;
  draw(): void;
  say(text?: string, error?: boolean): void;
  fail(error: unknown): void;
  perform(run: () => Promise<void>): Promise<void>;
  showAccount(account: SignedInAccount): void;
  sendCode(own: number): Promise<boolean>;
}

function createProviderAuth(
  client: AccountClient,
  state: AuthControllerState,
  isOpen: () => boolean,
  actions: AuthControllerActions,
) {
  return async function startProvider(provider: string) {
    const external = (globalThis as typeof globalThis & { molisWorkOpenExternalUrl?: (url: string) => Promise<void> })
      .molisWorkOpenExternalUrl;
    if (state.busy || !state.confirmed) return;
    actions.cancel();
    const own = state.generation;
    const popup = external ? null : window.open("about:blank", "_blank");
    if (popup) popup.opener = null;
    if (!external && !popup) {
      actions.say(readText("workbench.account.allow-sign-window-open-try-again"), true);
      return;
    }
    state.providerWindow = popup;
    await actions.perform(async () => {
      try {
        const result = await client.request("/auth/providers/" + provider + "/start", {});
        state.transaction = result;
        if (own !== state.generation) {
          actions.cancel();
          return;
        }
        if (!result.browserStartUrl) throw Error("Provider URL missing");
        if (external) await external(result.browserStartUrl);
        else popup!.location.replace(result.browserStartUrl);
        state.mode = "provider";
        actions.draw();
        const failed = (error?: unknown) => {
          if (own !== state.generation || !isOpen()) return;
          actions.cancel();
          state.mode = "login";
          actions.draw();
          if (error) actions.fail(error);
          else actions.say(readText("workbench.account.sign-was-not-completed-please-start-again"), true);
        };
        state.stopWatching = watchProvider(
          (path, signal) => client.send(path, undefined, { signal }),
          result.handle,
          popup,
          ({ account }) => {
            if (account?.state !== "AUTHENTICATED") return failed(Error("Missing provider session"));
            if (own !== state.generation || !isOpen()) return;
            actions.showAccount(account);
            state.providerWindow?.close();
            state.providerWindow = null;
          },
          failed,
        );
      } catch (error) {
        actions.cancel();
        state.mode = "login";
        actions.draw();
        throw error;
      }
    });
  };
}

function createAuthSubmitHandler(
  client: AccountClient,
  form: HTMLFormElement,
  state: AuthControllerState,
  isOpen: () => boolean,
  actions: AuthControllerActions,
) {
  const submitStep = (body: unknown) => client.request("/auth/transactions/" + state.transaction!.handle + "/submit", body);
  async function finish() {
    const result = await submitStep({ step: "COMPLETE" });
    if (result.account) actions.showAccount(result.account as SignedInAccount);
    else {
      state.mode = "reset-ready";
      actions.draw();
    }
  }
  return (event: SubmitEvent) => {
    event.preventDefault();
    if (!state.confirmed) return;
    const values = new FormData(form),
      own = state.generation;
    void actions.perform(async () => {
      const password = String(values.get("password") || "");
      if (values.has("confirm") && password !== values.get("confirm")) {
        actions.say(readText("workbench.account.passwords-do-not-match"), true);
        markInvalid(form);
        return;
      }
      if (state.mode === "reset-ready") {
        await client.request("/password/reset", { resetHandle: state.transaction!.handle, newPassword: password });
        state.transaction = null;
        state.mode = "login";
        actions.draw();
        actions.say(readText("workbench.account.password-reset-please-sign-again"));
        return;
      }
      if (["login", "phone", "email"].includes(state.mode)) {
        if (!state.challenge) state.address = identifier(String(values.get("address") || ""));
        if (state.challenge || state.mode === "login") {
          const result = await client.send(
            state.challenge ? "/auth/login/code" : "/auth/login/password",
            state.challenge
              ? { verificationId: state.challenge, code: String(values.get("code") || "") }
              : { identifier: state.address, password },
            {
              opening: () => {
                if (own !== state.generation || !isOpen()) return;
                const submit = form.querySelector<HTMLButtonElement>("button[type=submit]");
                if (submit) {
                  submit.setAttribute("aria-live", "polite");
                  submit.textContent = readText("workbench.account.opening-workspace");
                }
              },
            },
          );
          if (own === state.generation && result.account?.state === "AUTHENTICATED") {
            if (state.mode === "login") rememberIdentifier(values.has("remember") ? String(values.get("address") || "") : "");
            actions.showAccount(result.account);
          }
        } else if (await actions.sendCode(own)) actions.draw();
        return;
      }
      if (state.mode !== "reset") return;
      if (!state.transaction) {
        state.transaction = await client.request("/auth/transactions", { purpose: "PASSWORD_RESET", method: "EMAIL_CODE" });
        if (own !== state.generation) {
          actions.cancel();
          return;
        }
      }
      if (state.challenge) {
        state.transaction = await submitStep({
          step: "VERIFY_CHALLENGE",
          challengeHandle: state.challenge,
          credential: String(values.get("code") || ""),
        });
        if (own !== state.generation) return;
        state.challenge = null;
        await finish();
        return;
      }
      state.address = String(values.get("address") || "").trim();
      const result = await submitStep({ step: "REQUEST_CHALLENGE", address: state.address });
      if (own !== state.generation) return;
      state.challenge = result.challengeHandle;
      state.retryAt = Date.now() + result.retryAfterSeconds * 1000;
      actions.draw();
    });
  };
}

function completeNonceLogin(
  client: AccountClient,
  dialog: HTMLElement,
  form: HTMLFormElement,
): void {
  if (client.directEntry) {
    const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("molis-work-account") : null;
    // Workbench tabs read the account again on any message here; a sign-in page follows only this one.
    channel?.postMessage("signed-in");
    channel?.close();
  }
  if (dialog instanceof HTMLDialogElement) dialog.close();
  if (client.directEntry) {
    renderDirectOpeningStatus(form);
    // D6-01: no address in the page carries a desktop flag; the native reload adds it while navigating.
    location.replace(accountReloadHref(location.origin, location.search, document.documentElement.dataset.nativeDesktop === "true"));
    return;
  }
  renderStandaloneLoginComplete(client.nonce!);
}

export function mountAccount(client: AccountClient, trigger: HTMLElement, onClose: () => void) {
  const { directEntry, request } = client;
  const { dialog, head, title, close, modes, form, message, social, help, isOpen, presentMethod } = surface(directEntry);
  form.addEventListener("invalid", (event) => {
    if (event.target instanceof HTMLInputElement) event.target.setAttribute("aria-invalid", "true");
  }, true);
  const state: AuthControllerState = {
    mode: "login", transaction: null, challenge: null, address: "", busy: false, generation: 0, retryAt: 0,
    timer: undefined, disposeManagement: undefined, confirmed: false, retried: false, methods: null,
    stopWatching: undefined, providerWindow: null,
  };
  const buttons: [HTMLButtonElement, string][] = [];
  const field = (label: string, name: string, type: string, autocomplete: string) => loginField(form, state.mode, label, name, type, autocomplete);
  const button = (text: string, action: () => void | Promise<void>, parent: HTMLElement = form) => viewButton(text, action, parent);
  const cancel = () => {
    state.stopWatching?.(); state.stopWatching = undefined;
    state.providerWindow?.close(); state.providerWindow = null;
    const old = state.transaction; state.transaction = null; state.challenge = null; state.generation++;
    if (old) void request("/auth/transactions/" + old.handle + "/cancel", {}).catch(() => { /* Local page is already closed; Host expiry also fences abandoned attempts. */ });
  };
  /** The one line under the form. What went wrong is marked as such: in red, behind the warning sign. */
  const say = (text = "", error = false) => {
    message.textContent = text; message.toggleAttribute("data-error", error);
    if (error) message.prepend(mark("circle-alert"));
  };
  const fail = (error: unknown) => {
    const issue = loginError(error);
    const shown = Object.assign(new Error(issue.text), {
      callId: (error as { callId?: string | null } | null)?.callId ?? null,
      recovery: (error as { recovery?: unknown } | null)?.recovery ?? null,
    });
    message.toggleAttribute("data-error", true);
    molisWorkRequest.show(message, shown, issue.text);
    message.prepend(mark("circle-alert"));
    if (issue.wait) state.retryAt = Date.now() + issue.wait * 1000;
    if (issue.code === "INVALID_CREDENTIALS" || issue.code === "INVALID_CODE" || issue.code === "CHALLENGE_EXPIRED") markInvalid(form);
  };
  const perform = async (run: () => Promise<void>) => {
    if (state.busy) return;
    const restore = loading(form, state.challenge || state.mode === "login" ? "workbench.account.signing-in" : "workbench.account.sending");
    for (const toggle of form.querySelectorAll<HTMLButtonElement>(".account-reveal[aria-pressed=true]")) toggle.click();
    state.busy = true; say(); form.setAttribute("aria-busy", "true");
    dialog.querySelectorAll<HTMLButtonElement>("button").forEach((b) => { if (b !== close) b.disabled = true; });
    try { await run(); } catch (error) { if (isOpen()) fail(error); } finally {
      restore(); state.busy = false; form.removeAttribute("aria-busy");
      if (isOpen()) {
        buttons.forEach(([b]) => (b.disabled = false));
        dialog.querySelectorAll<HTMLButtonElement>("button").forEach((b) => { b.disabled = b.hasAttribute("data-resend") && Date.now() < state.retryAt; });
      }
    }
  };
  const sendCode = async (own: number) => {
    const sent = await request("/auth/verification-codes", { purpose: "LOGIN", channel: state.mode === "phone" ? "SMS" : "EMAIL", address: state.address });
    if (own !== state.generation) {
      void request("/auth/transactions/" + sent.verificationId + "/cancel", {}).catch(() => { /* A closed attempt also expires on the Host. */ });
      return false;
    }
    state.transaction = { ...sent, handle: sent.verificationId }; state.challenge = sent.verificationId;
    state.retryAt = Date.now() + Math.max(60, sent.retryAfterSeconds) * 1000;
    return true;
  };
  const switchMode = (next: string) => { cancel(); state.mode = next; state.address = ""; state.retryAt = 0; say(); draw(); };
  const draw = () => {
    clearInterval(state.timer);
    state.timer = drawLoginForm({
      form, head, title, buttons, methods: state.methods, mode: state.mode, challenge: state.challenge, address: state.address,
      busy: () => state.busy, confirmed: state.confirmed, directEntry, retried: state.retried, retryAt: () => state.retryAt,
      onCancelProvider: () => { cancel(); state.mode = "login"; draw(); },
      onResend: () => perform(async () => {
        if (state.mode === "phone" || state.mode === "email") await sendCode(state.generation);
        else { await request("/auth/transactions/" + state.transaction!.handle + "/resend", {}); state.retryAt = Date.now() + 60000; }
      }),
      onSwitchMode: switchMode,
    });
  };
  const showAccount = (account: SignedInAccount) => {
    state.disposeManagement?.(); state.disposeManagement = undefined;
    form.onsubmit = (e) => e.preventDefault(); form.removeAttribute("data-account-login-method");
    state.transaction = null; state.challenge = null; clearInterval(state.timer);
    modes.replaceChildren(); social.replaceChildren(); form.replaceChildren(); form.hidden = false;
    if (client.nonce && account.state === "AUTHENTICATED") { completeNonceLogin(client, dialog, form); return; }
    if (!(dialog instanceof HTMLDialogElement)) return;
    const sendAccount: AccountUi[6] = (path, body, headers, method, signal) =>
      client.send(path, body, { ...(headers ? { headers } : {}), ...(method ? { method } : {}), ...(signal ? { signal } : {}) });
    const ui = [form, dialog, message, node, field, button, sendAccount, perform] as const;
    const back = async () => {
      const view = await request<AccountView>("/session");
      if (isOpen() && (view.state === "AUTHENTICATED" || view.state === "OFFLINE_CACHED")) showAccount(view);
    };
    renderSignedInDialog({
      dialog, form, help, account, hasNonce: Boolean(client.nonce), say,
      onOpenManagement: () => { if (account.state === "AUTHENTICATED") state.disposeManagement = openAccountManagement(ui, account.user, back); },
      onOpenTenants: () => { if (account.state === "AUTHENTICATED") state.disposeManagement = openAccountTenants(ui, account, back); },
    });
  };
  const actions: AuthControllerActions = { cancel, draw, say, fail, perform, showAccount, sendCode };
  const startProvider = createProviderAuth(client, state, isOpen, actions);
  form.onsubmit = createAuthSubmitHandler(client, form, state, isOpen, actions);
  const addModeButton = (next: "login" | "email" | "phone", modeButton: HTMLButtonElement) => {
    presentMethod(modeButton, next);
    buttons.push([modeButton, next]);
  };
  addModeButton("login", button("workbench.account.sign-in-with-email", () => switchMode("login"), modes));
  addModeButton("email", button("workbench.account.sign-up-with-email", () => switchMode("email"), modes));
  addModeButton("phone", button("workbench.account.sign-in-with-phone-code", () => switchMode("phone"), modes));
  social.append(node("span", readText("workbench.account.other-methods"), "account-separator"));
  const addProviderButton = (provider: "GOOGLE" | "GITHUB", b: HTMLButtonElement) => {
    presentMethod(b, provider);
    b.dataset.method = provider;
  };
  addProviderButton("GOOGLE", button("workbench.account.sign-in-with-google", () => startProvider("GOOGLE"), social));
  addProviderButton("GITHUB", button("workbench.account.sign-in-with-github", () => startProvider("GITHUB"), social));
  dialog.addEventListener("close", () => {
    state.disposeManagement?.(); cancel(); clearInterval(state.timer); form.reset(); dialog.remove(); onClose();
    const back = trigger.closest("details:not([open])")?.querySelector<HTMLElement>(":scope > summary") || trigger;
    // Opened from the account menu, which has closed: the focus goes back to the avatar that opened that menu.
    (back.checkVisibility() ? back : ([...document.querySelectorAll<HTMLElement>("[data-account-link]")].find((link) => link.checkVisibility()) ?? back)).focus();
  });
  const showMethods = (available: LoginCapabilities["methods"], ready: boolean) => {
    const previousMode = state.mode, first = !state.methods; state.methods = available; state.confirmed = ready;
    const keys: Record<string, string> = { login: "ACCOUNT_PASSWORD", email: "EMAIL_CODE", phone: "PHONE_OTP" };
    const includes = (key: string) => available.some((value) => value === key);
    for (const [b, m] of buttons) b.hidden = !includes(keys[m]!);
    const visible = buttons.filter(([b]) => !b.hidden); modes.hidden = !visible.length;
    for (const b of social.querySelectorAll<HTMLButtonElement>("[data-method]")) { b.hidden = !includes(b.dataset.method!); b.disabled = !ready; }
    social.hidden = !social.querySelector("button:not([hidden])");
    if (!visible.some(([, key]) => key === state.mode)) state.mode = visible[0]?.[1] ?? "login";
    if (first || previousMode !== state.mode || !visible.length) draw();
    const recovery = form.querySelector<HTMLButtonElement>(".account-recover"); if (recovery) recovery.hidden = !includes("EMAIL_CODE");
    const submit = form.querySelector<HTMLButtonElement>("button[type=submit]"); if (submit) submit.disabled = !ready;
  };
  const open = async () => {
    if (!directEntry) {
      const account = await request<AccountView>("/session");
      if (!isOpen()) return;
      if (account.state === "AUTHENTICATED" || account.state === "OFFLINE_CACHED") {
        showAccount(account);
        if (!client.nonce && account.state === "AUTHENTICATED" && document.visibilityState === "visible")
          await request("/activity", { eventId: crypto.randomUUID(), kind: "OPEN" });
        return;
      }
      if (account.state === "EXPIRED") say(readText("workbench.account.session-expired-please-sign-again"));
    } else if (!document.body.dataset.loginMethods) showMethods(["ACCOUNT_PASSWORD", "EMAIL_CODE", "PHONE_OTP", "GOOGLE", "GITHUB"], false);
    const available = await client.methods();
    // No way to sign in is offered: said as such, with 重试, instead of a page with nothing on it.
    if (!available.length) throw Object.assign(new Error("No sign-in method is offered"), { code: "account.invalid_configuration" });
    if (isOpen()) showMethods(available, true);
  };
  const initialize = () => void open().catch((error) => {
    if (!isOpen()) return;
    state.confirmed = false; state.methods = null; form.replaceChildren(); modes.hidden = social.hidden = true; fail(error);
    button("common.control.retry", () => { state.retried = true; say(); form.replaceChildren(); initialize(); }).focus({ preventScroll: true });
  });
  initialize();
  return dialog;
}
