import { openAccountManagement, openAccountTenants } from "./account-tenants.js";
import { expandLoginOpening, rememberLoginOpening } from "./login-arrival.js";
import type {} from "@molis-ai/molis-work-plugin-sdk";
import type { AccountView, LoginCapabilities } from "@molis-ai/molis-work-contracts/services/account";

const uiText = globalThis.t;
interface AuthReply { verificationId: string; handle: string; nextStep: string; challengeHandle: string; retryAfterSeconds: number; account?: AccountView; remoteRevocation?: string; status?: string; browserStartUrl?: string }
type SignedAccount = Extract<AccountView, { state: "AUTHENTICATED" | "OFFLINE_CACHED" }>;

const loginNonce = new URL(location.href).searchParams.get("accountLogin");
const directEntry = !!loginNonce && new URL(location.href).searchParams.get("accountEntry") === "1";
const readText = uiText.text;
const accountRequest = <T = AuthReply>(path: string, body?: unknown, headers?: Record<string, string>, method?: "PATCH") =>
  globalThis.molisWorkRequest("/api/account" + path, {
    control: true, ...(method ? { method } : {}), ...(body === undefined ? {} : { body }),
    ...((headers || loginNonce) ? { headers: { ...headers, ...(loginNonce ? { "X-Molis-Account-Login": loginNonce } : {}) } } : {}),
  }).then(reply => (reply as { data: T }).data);

let openedPanel: HTMLElement | null = null;
const node = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = "") => { const el = document.createElement(tag); if (text) el.textContent = text; if (cls) el.className = cls; return el; };

function accountWords(code: string | undefined): string | undefined {
  return code ? ({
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
    "account.invalid_configuration": readText("workbench.account.account-service-not-configured-local-features-remain-available"),
  } as Record<string, string>)[code] : undefined;
}

function showAccountError(message: HTMLElement, error: unknown): number {
  const failure = error as { code?: string; callId?: unknown; recovery?: unknown; body?: { details?: { authCode?: string; retryAfterSeconds?: number } } } | null;
  const wait = failure?.body?.details?.retryAfterSeconds;
  const words = accountWords(failure?.body?.details?.authCode || failure?.code);
  const shown = words ? Object.assign(new Error(words), typeof failure?.callId === "string" ? { callId: failure.callId } : {},
    typeof failure?.recovery === "string" ? { recovery: failure.recovery } : {}) : error;
  molisWorkRequest.show(message, shown, readText("workbench.account.unable-complete-step-try-again-start-over"));
  if (wait) { message.append(" " + Math.ceil(wait) + "s"); return Date.now() + wait * 1000; }
  return 0;
}

function appendField(form: HTMLFormElement, entry: HTMLElement | null, mode: string, label: string, name: string, type: string, autocomplete: string) {
  const wrap = node("label", "", "mw-field"), input = node("input", "", "mw-input");
  input.name = name; input.type = type; input.setAttribute("autocomplete", autocomplete); input.required = true;
  if (type === "password") input.minLength = mode === "login" ? 1 : 12;
  if (name === "code") { input.pattern = "[0-9]{6}"; input.inputMode = "numeric"; }
  if (name === "address" && mode === "phone") { input.pattern = "1[3-9][0-9]{9}"; input.inputMode = "tel"; }
  if (entry && mode === "login") { wrap.classList.add("login-field", "mw-input-group"); input.placeholder = " "; }
  wrap.append(node("span", readText(label)), input);
  form.append(wrap);
  return input;
}

const labeledButton = (text: string, action: () => void | Promise<void>, parent: HTMLElement) => {
  const b = node("button", text, "mw-btn mw-btn--secondary"); b.type = "button"; b.onclick = action; parent.append(b); return b;
};

function decorateMethod(mark: (name: string) => Node | undefined, target: HTMLButtonElement, name: string, shortName?: string) {
  const logo = mark(name);
  if (!logo) return;
  const circle = node("span"); circle.append(logo);
  target.title = target.textContent ?? "";
  if (shortName) { target.setAttribute("aria-label", target.textContent ?? ""); target.textContent = shortName; }
  target.prepend(circle);
}

function createShell(trigger: HTMLElement, onClose: () => void) {
  const entry = trigger.closest<HTMLElement>(".login-body");
  const status = entry?.querySelector<HTMLElement>("[data-account-entry-status]") ?? null;
  const retry = entry?.querySelector<HTMLButtonElement>("[data-account-entry-retry]") ?? null;
  const mark = (name: string) => entry?.querySelector<HTMLTemplateElement>(`[data-login-mark="${name}"]`)?.content.cloneNode(true);
  const dialog = entry ? null : node("dialog", "", "mw-dialog account-dialog");
  const panel = dialog ?? node("section", "", "account-dialog login-sheet");
  openedPanel = panel;
  panel.setAttribute("aria-labelledby", "account-title");
  const head = node("h2", readText("workbench.account.molis-account")); head.id = "account-title";
  const close = node("button", readText("common.control.close"), "mw-btn mw-btn--ghost");
  close.hidden = directEntry; close.type = "button"; close.onclick = () => { if (dialog) dialog.close(); else onClose(); };
  const modes = node("div", "", "account-modes mw-toggle-group"), form = node("form", "", "account-form"), message = node("p", "", "account-message");
  message.setAttribute("role", "status"); message.setAttribute("aria-live", "polite");
  const social = node("div", "", "account-social");
  const help = node("details", "", "mw-disclosure"); help.hidden = true;
  help.append(
    node("summary", readText("workbench.account.cant-use-sign-methods")),
    node("p", readText("workbench.account.if-method-still-works-sign-verify-identity-profile")),
    node("p", readText("workbench.account.if-all-methods-lost-recover-original-method-through")),
    node("p", readText("workbench.account.molis-does-not-currently-offer-manual-account-recovery")),
  );
  const alternatives = entry ? node("div", "", "login-methods") : null;
  if (alternatives) {
    alternatives.hidden = true;
    alternatives.append(node("span", readText("workbench.account.other-sign-ins")), modes, social);
    panel.append(head, close, form, message, alternatives, help);
  } else panel.append(head, close, modes, form, message, social, help);
  if (entry) {
    head.hidden = trigger.hidden = modes.hidden = social.hidden = true;
    entry.insertBefore(panel, retry);
    if (!directEntry) panel.addEventListener("keydown", event => { if (event.key === "Escape") onClose(); });
  } else if (dialog) {
    if (directEntry) dialog.addEventListener("cancel", event => event.preventDefault());
    document.body.append(dialog); dialog.showModal();
  }
  const button = (key: string, action: () => void | Promise<void>, parent: HTMLElement = form) => labeledButton(readText(key), action, parent);
  return [entry, status, retry, mark, dialog, panel, head, close, modes, form, message, social, help, alternatives, button] as const;
}
type ShellTuple = ReturnType<typeof createShell>;

function renderAccountForm(
  sh: ShellTuple, mode: string, challenge: string | null, address: string, busy: boolean,
  getRetryAt: () => number, methods: LoginCapabilities["methods"], buttons: [HTMLButtonElement, string][],
  onCancelProvider: () => void, onResend: () => Promise<void>, onSwitch: (next: string) => void,
  onDefaultMode: () => string,
): [string, ReturnType<typeof setInterval> | undefined] {
  const [entry, , , mark, , , head, , modes, form, , social, , alternatives, button] = sh;
  const field = (label: string, name: string, type: string, autocomplete: string) => appendField(form, entry, mode, label, name, type, autocomplete);
  let timer: ReturnType<typeof setInterval> | undefined;
  form.replaceChildren();
  if (entry) {
    if (mode === "login" && !methods.includes("ACCOUNT_PASSWORD")) mode = buttons.find(([b]) => !b.hidden)?.[1] ?? "social";
    const recovering = mode === "reset" || mode === "reset-ready";
    head.hidden = false;
    head.textContent = recovering ? readText("workbench.account.recover-password") : mode === "phone" ? readText("workbench.account.sign-in-with-phone-code") : mode === "signup" ? readText("workbench.account.sign-up-with-email") : mode === "login" ? readText("workbench.account.welcome-back") : readText("workbench.account.sign");
    const choosing = !challenge && ["login", "signup", "phone", "social"].includes(mode);
    modes.hidden = !choosing || buttons.filter(([b]) => !b.hidden).length < 2;
    social.hidden = !choosing || !social.querySelector("button:not([hidden])");
    if (alternatives) { alternatives.hidden = modes.hidden && social.hidden; alternatives.dataset.socialOnly = String(mode === "social"); }
    form.hidden = mode === "social";
    if (form.hidden) return [mode, timer];
  }
  buttons.forEach(([b, m]) => { b.disabled = busy; b.setAttribute("aria-pressed", String(m === mode)); });
  if (mode === "unavailable") return [mode, timer];
  if (mode === "provider") { form.append(node("p", readText("workbench.account.complete-authorization-browser-view-updates-automatically"))); button("workbench.account.cancel-sign", onCancelProvider); return [mode, timer]; }
  if (challenge) {
    form.append(node("p", readText(mode === "reset" ? "workbench.account.reset-recipient" : "workbench.account.code-recipient", { address: mode === "phone" ? address.replace(/^(\+86)(\d{3})\d{4}(\d{4})$/, "$1 $2****$3") : address }), "mw-muted"));
    field("workbench.account.six-digit-code", "code", "text", "one-time-code");
    const resend = button("workbench.account.resend-code", onResend); resend.dataset.resend = "";
    const tick = () => { const left = getRetryAt() - Date.now(); resend.disabled = busy || left > 0; resend.textContent = readText("workbench.account.resend-code") + (left > 0 ? " (" + Math.ceil(left / 1000) + ")" : ""); };
    timer = setInterval(tick, 1000); tick();
  } else if (mode === "reset-ready") { field("workbench.account.new-password-least-12-characters", "password", "password", "new-password"); field("workbench.account.confirm-new-password", "confirm", "password", "new-password"); }
  else { field(mode === "phone" ? "workbench.account.china-mainland-phone-number-86" : mode === "login" ? "workbench.account.email-or-phone" : "workbench.account.email", "address", mode === "phone" ? "tel" : mode === "login" ? "text" : "email", mode === "phone" ? "tel-national" : mode === "login" ? "username" : "email"); if (mode === "login") field("workbench.account.password", "password", "password", "current-password"); }
  if (!challenge && (mode === "phone" || mode === "signup")) {
    form.append(node("p", readText("workbench.account.unregistered-phone-number-creates-account-after-verification"), "mw-muted"));
    const consent = node("label"), check = node("input"); check.type = "checkbox"; check.required = true;
    const policy = node("a", readText("workbench.account.privacy-policy")); policy.href = "https://molis.ai/privacy"; policy.target = "_blank"; policy.rel = "noopener noreferrer";
    consent.append(check, document.createTextNode(readText("workbench.account.privacy-consent")), policy); form.append(consent);
  }
  if (mode === "login" && methods.includes("EMAIL_CODE")) {
    const recover = button("workbench.account.recover-password", () => onSwitch("reset")); recover.className = "mw-btn mw-btn--link account-back";
    const password = form.querySelector('input[name="password"]')?.closest("label");
    if (entry && password) { const row = node("div", "", "login-password mw-input-group"); password.classList.remove("mw-input-group"); row.append(password, recover); form.append(row); }
  } else if (challenge || mode === "reset" || mode === "reset-ready") button("workbench.account.back-to-login", () => onSwitch(onDefaultMode())).className = "mw-btn mw-btn--link account-back";
  const submit = node("button", readText(challenge ? "workbench.account.verify-continue" : mode === "reset-ready" ? "workbench.account.reset-password" : mode === "login" ? "workbench.account.sign" : "workbench.account.send-code"), "mw-btn mw-btn--primary");
  submit.type = "submit"; submit.disabled = busy;
  const arrow = mark("submit"); if (arrow) submit.append(arrow);
  form.append(submit); form.querySelector("input")?.focus();
  return [mode, timer];
}

function renderSignedAccount(
  sh: ShellTuple, mode: string, initial: SignedAccount, isOpen: () => boolean, closePanel: () => void,
  perform: (run: () => Promise<void>) => Promise<void>, setDisposeMgmt: (fn: () => void) => void,
): Promise<void> {
  const [entry, status, retry, , dialog, , head, , modes, form, message, social, help, alternatives, button] = sh;
  const field = (label: string, name: string, type: string, autocomplete: string) => appendField(form, entry, mode, label, name, type, autocomplete);
  async function show(account: SignedAccount) {
    form.onsubmit = e => e.preventDefault();
    if (entry && loginNonce && account.state === "OFFLINE_CACHED" && retry) {
      if (alternatives) alternatives.hidden = true; head.hidden = form.hidden = true; form.replaceChildren();
      message.textContent = readText("workbench.account.offline-account-status-cannot-be-confirmed"); retry.hidden = false;
      retry.onclick = () => perform(async () => {
        retry.disabled = true;
        try { const next = await accountRequest<AccountView>("/session"); if (!isOpen()) return; if (next.state === "AUTHENTICATED" || next.state === "OFFLINE_CACHED") await show(next); else location.replace("/"); }
        finally { retry.disabled = false; }
      });
      retry.focus(); return;
    }
    if (loginNonce && account.state === "AUTHENTICATED") {
      if (retry) retry.hidden = true;
      if (directEntry && entry) { entry.inert = true; try { await expandLoginOpening(entry); } catch { /* ignore */ } rememberLoginOpening(); }
      if (status) { status.dataset.accountLoginComplete = ""; status.textContent = readText("workbench.account.opening-workbench"); }
      closePanel();
      if (directEntry) { location.replace("/"); return; }
      if (typeof BroadcastChannel === "function") { const channel = new BroadcastChannel("molis-work-account"); channel.postMessage({ login: loginNonce }); channel.close(); }
      if (status) setTimeout(() => { status.textContent = readText("workbench.account.close-sign-in-window"); }, 5000);
      return;
    }
    modes.replaceChildren(); social.replaceChildren(); form.replaceChildren(); help.hidden = false;
    form.append(node("p", account.user?.displayName || readText("workbench.account.signed")));
    if (dialog && !loginNonce && account.state === "AUTHENTICATED") {
      const ui = [form, dialog, message, node, field, button, accountRequest, perform] as const;
      const back = async () => { const view = await accountRequest<AccountView>("/session"); if (dialog.open && (view.state === "AUTHENTICATED" || view.state === "OFFLINE_CACHED")) await show(view); };
      button("workbench.account.profile-security", () => { setDisposeMgmt(openAccountManagement(ui, account.user, back)); });
      button("workbench.account.personal-tenant-spaces", () => { setDisposeMgmt(openAccountTenants(ui, account, back)); });
    }
    if (account.state === "OFFLINE_CACHED") message.textContent = readText("workbench.account.offline-account-status-cannot-be-confirmed");
    for (const [scope, label] of (loginNonce ? [] : [["CURRENT_LOGIN", readText("workbench.account.sign-out")], ["ALL_MOLIS_PRODUCTS", readText("workbench.account.sign-out-on-all-products-and-devices")]])) {
      const exit = labeledButton(label!, closePanel, form); exit.dataset.personalAction = "logout"; exit.dataset.accountLogoutScope = scope;
    }
    document.querySelectorAll("[data-unified-account-name]").forEach(el => { el.textContent = account.user?.displayName || readText("workbench.account.signed"); });
  }
  return show(initial);
}

function openAccountPanel(trigger: HTMLElement) {
  let mode = "unavailable", transaction: AuthReply | null = null, challenge: string | null = null, address = "", busy = false, generation = 0, retryAt = 0;
  let timer: ReturnType<typeof setInterval> | undefined, providerTimer: ReturnType<typeof setTimeout> | undefined, providerWindow: Window | null = null;
  let disposeManagement: (() => void) | undefined, methods: LoginCapabilities["methods"] | null = null;
  const buttons: [HTMLButtonElement, string][] = [];
  const cancel = () => {
    clearTimeout(providerTimer); providerWindow?.close(); providerWindow = null;
    const old = transaction; transaction = null; challenge = null; generation++;
    if (old) void accountRequest("/auth/transactions/" + old.handle + "/cancel", {}).catch(() => {});
  };
  const finishClose = () => {
    disposeManagement?.(); cancel(); clearInterval(timer); form.reset(); panel.remove(); openedPanel = null;
    if (entry) {
      if (!directEntry && !status?.hasAttribute("data-account-login-complete")) {
        if (status) status.textContent = "";
        if (retry) retry.hidden = true;
        trigger.hidden = false; trigger.focus();
      }
      return;
    }
    const back = trigger.closest("details:not([open])")?.querySelector<HTMLElement>(":scope > summary") || trigger;
    (back.checkVisibility() ? back : [...document.querySelectorAll<HTMLElement>("[data-account-link]")].find(link => link.checkVisibility()) ?? back).focus();
  };
  const sh = createShell(trigger, finishClose);
  const [entry, status, retry, mark, dialog, panel, , close, modes, form, message, social] = sh;
  const isOpen = () => dialog ? dialog.open : openedPanel === panel;
  const closePanel = () => { if (dialog) dialog.close(); else finishClose(); };
  const fail = (error: unknown) => { const next = showAccountError(message, error); if (next) retryAt = next; };
  const availableMode = () => entry ? buttons.find(([b]) => !b.hidden)?.[1] ?? "social"
    : methods?.includes("ACCOUNT_PASSWORD") ? "login" : methods?.includes("PHONE_OTP") ? "phone" : methods?.includes("EMAIL_CODE") ? "signup" : "unavailable";
  const submitStep = (body: unknown) => accountRequest("/auth/transactions/" + transaction!.handle + "/submit", body);
  const switchMode = (next: string) => { cancel(); mode = next; address = ""; retryAt = 0; message.textContent = ""; delete message.dataset.error; draw(); };
  const draw = () => {
    clearInterval(timer);
    if (!methods) { form.replaceChildren(); return; }
    [mode, timer] = renderAccountForm(sh, mode, challenge, address, busy, () => retryAt, methods, buttons,
      () => { cancel(); mode = availableMode(); draw(); },
      () => perform(async () => { if (mode === "phone" || mode === "signup") { await sendCode(generation); } else { await accountRequest("/auth/transactions/" + transaction!.handle + "/resend", {}); retryAt = Date.now() + 60000; } }),
      switchMode, availableMode);
  };
  const showAccount = (account: SignedAccount) => {
    disposeManagement?.(); disposeManagement = undefined; transaction = null; challenge = null; clearInterval(timer);
    return renderSignedAccount(sh, mode, account, isOpen, closePanel, perform, fn => { disposeManagement = fn; });
  };
  async function perform(run: () => Promise<void>) {
    if (busy) return;
    busy = true; message.textContent = ""; delete message.dataset.error; form.setAttribute("aria-busy", "true");
    const submit = entry && form.querySelector("button[type=submit]"); submit?.setAttribute("data-loading", "");
    panel.querySelectorAll<HTMLButtonElement>("button").forEach(b => { if (b !== close) b.disabled = true; });
    try { await run(); }
    catch (error) { if (isOpen()) { message.dataset.error = ""; fail(error); } }
    finally {
      busy = false; form.removeAttribute("aria-busy"); submit?.removeAttribute("data-loading");
      if (isOpen()) panel.querySelectorAll<HTMLButtonElement>("button").forEach(b => { b.disabled = b.hasAttribute("data-resend") && Date.now() < retryAt; });
    }
  }
  async function sendCode(own: number) {
    const sent = await accountRequest("/auth/verification-codes", { purpose: "LOGIN", channel: mode === "phone" ? "SMS" : "EMAIL", address });
    if (own !== generation) { void accountRequest("/auth/transactions/" + sent.verificationId + "/cancel", {}).catch(() => {}); return false; }
    transaction = { ...sent, handle: sent.verificationId }; challenge = sent.verificationId; retryAt = Date.now() + sent.retryAfterSeconds * 1000; return true;
  }
  async function startProvider(provider: string) {
    const external = (globalThis as typeof globalThis & { molisWorkOpenExternalUrl?: (url: string) => Promise<void> }).molisWorkOpenExternalUrl;
    if (busy) return; cancel(); const own = generation;
    const popup = external ? null : window.open("about:blank", "_blank"); if (popup) popup.opener = null;
    if (!external && !popup) { message.dataset.error = ""; message.textContent = readText("workbench.account.allow-sign-window-open-try-again"); return; }
    providerWindow = popup;
    await perform(async () => {
      try {
        transaction = await accountRequest("/auth/transactions", { purpose: "LOGIN", method: provider }); if (own !== generation) { cancel(); return; }
        const result = await submitStep({ step: "START_PROVIDER" }); if (own !== generation) { cancel(); return; }
        if (!result.browserStartUrl) throw Object.assign(new Error("Provider URL missing"), { text_key: "workbench.account.error.provider-url-missing" });
        if (external) await external(result.browserStartUrl); else popup!.location.replace(result.browserStartUrl);
        mode = "provider"; draw();
        const poll = async () => {
          if (own !== generation || !isOpen()) return;
          try {
            const st = await accountRequest("/auth/transactions/" + transaction!.handle); if (own !== generation) return;
            if (st.status === "CONSUMED") { const account = await accountRequest<AccountView>("/session"); if (own !== generation) return; if (account.state !== "AUTHENTICATED" && !(entry && account.state === "OFFLINE_CACHED")) throw Object.assign(new Error("Session missing"), { text_key: "workbench.account.session-expired-please-sign-again" }); providerWindow?.close(); providerWindow = null; await showAccount(account); return; }
            if (["CANCELLED", "EXPIRED"].includes(st.status || "") || popup?.closed) { cancel(); mode = availableMode(); draw(); message.dataset.error = ""; message.textContent = readText("workbench.account.sign-was-not-completed-please-start-again"); return; }
            providerTimer = setTimeout(() => void poll(), 1000);
          } catch (error) { if (own === generation) { cancel(); mode = availableMode(); draw(); message.dataset.error = ""; fail(error); } }
        };
        providerTimer = setTimeout(() => void poll(), 750);
      } catch (error) { cancel(); mode = availableMode(); draw(); throw error; }
    });
  }
  form.onsubmit = (event: SubmitEvent) => {
    event.preventDefault(); const values = new FormData(form), own = generation;
    void perform(async () => {
      const password = String(values.get("password") || "");
      if (values.has("confirm") && password !== values.get("confirm")) { message.dataset.error = ""; message.textContent = readText("workbench.account.passwords-do-not-match"); return; }
      if (mode === "reset-ready") { await accountRequest("/password/reset", { resetHandle: transaction!.handle, newPassword: password }); transaction = null; mode = availableMode(); draw(); message.textContent = readText("workbench.account.password-reset-please-sign-again"); return; }
      if (["login", "phone", "signup"].includes(mode)) {
        if (!challenge) { address = String(values.get("address") || "").trim(); if (/^1[3-9][0-9]{9}$/.test(address)) address = "+86" + address; }
        if (challenge || mode === "login") {
          const result = await accountRequest(challenge ? "/auth/login/code" : "/auth/login/password", challenge ? { verificationId: challenge, code: String(values.get("code") || "") } : { identifier: address, password });
          if (own === generation && result.account) await showAccount(result.account as SignedAccount);
        } else if (await sendCode(own)) draw();
        return;
      }
      if (mode !== "reset") return;
      if (!transaction) { transaction = await accountRequest("/auth/transactions", { purpose: "PASSWORD_RESET", method: "EMAIL_CODE" }); if (own !== generation) { cancel(); return; } }
      if (challenge) {
        transaction = await submitStep({ step: "VERIFY_CHALLENGE", challengeHandle: challenge, credential: String(values.get("code") || "") }); if (own !== generation) return;
        challenge = null; const completed = await submitStep({ step: "COMPLETE" });
        if (completed.account) await showAccount(completed.account as SignedAccount); else { mode = "reset-ready"; draw(); }
        return;
      }
      address = String(values.get("address") || "").trim();
      const result = await submitStep({ step: "REQUEST_CHALLENGE", address }); if (own !== generation) return;
      challenge = result.challengeHandle; retryAt = Date.now() + result.retryAfterSeconds * 1000; draw();
    });
  };
  for (const [next, label] of [["login", readText("workbench.account.sign-in-with-email")], ["signup", readText("workbench.account.sign-up-with-email")], ["phone", readText("workbench.account.sign-in-with-phone-code")]] as const) {
    const modeButton = labeledButton(label, () => switchMode(next), modes);
    if (entry) decorateMethod(mark, modeButton, next); else modeButton.className = "mw-toggle";
    buttons.push([modeButton, next]); modeButton.hidden = true;
  }
  for (const [provider, label] of [["GOOGLE", readText("workbench.account.sign-in-with-google")], ["GITHUB", readText("workbench.account.sign-in-with-github")]] as const) {
    const b = labeledButton(label, () => startProvider(provider), social);
    decorateMethod(mark, b, provider, provider === "GOOGLE" ? "Google" : "GitHub"); b.dataset.method = provider; b.hidden = true;
  }
  dialog?.addEventListener("close", finishClose);
  const load = async () => {
    await perform(async () => {
      if (status) status.textContent = readText("workbench.shell.opening-sign-in");
      if (retry) retry.hidden = true;
      const account = await accountRequest<AccountView>("/session"); if (!isOpen()) return;
      if (account.state === "AUTHENTICATED" || account.state === "OFFLINE_CACHED") {
        if (status) status.textContent = "";
        await showAccount(account);
        if (!loginNonce && account.state === "AUTHENTICATED" && document.visibilityState === "visible") await accountRequest("/activity", { eventId: crypto.randomUUID(), kind: "OPEN" });
        return;
      }
      const available = (await accountRequest<LoginCapabilities>("/auth/capabilities")).methods; if (!isOpen()) return;
      if (entry && !available.length) throw Object.assign(Error("No available sign-in methods"), { code: "account.invalid_configuration" });
      methods = available;
      const methodByMode: Record<string, LoginCapabilities["methods"][number]> = { login: "ACCOUNT_PASSWORD", signup: "EMAIL_CODE", phone: "PHONE_OTP" };
      buttons.forEach(([b, m]) => { b.hidden = !available.includes(methodByMode[m]!); });
      social.querySelectorAll<HTMLElement>("[data-method]").forEach(b => { b.hidden = !available.some(method => method === b.dataset.method); });
      if (status) status.textContent = "";
      mode = availableMode(); draw();
      if (account.state === "EXPIRED") message.textContent = readText("workbench.account.session-expired-please-sign-again");
    });
    if (retry && status && isOpen() && !methods && message.hasAttribute("data-error")) { status.textContent = ""; retry.hidden = false; retry.onclick = load; retry.focus(); }
  };
  void load();
}

document.addEventListener("click", event => {
  const trigger = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-unified-account-link]") : null;
  if (!trigger) return;
  event.preventDefault();
  if (openedPanel) { openedPanel.focus(); return; }
  openAccountPanel(trigger);
});
if (loginNonce) document.querySelector<HTMLElement>("[data-unified-account-link]")?.click();
