import type {} from "@molis-ai/molis-work-plugin-sdk";
import type { AccountView, LoginCapabilities } from "@molis-ai/molis-work-contracts/services/account";
import { nationalNumber, readIdentifier, rememberIdentifier } from "./account-auth-state.js";

const readText = globalThis.t.text;

export const node = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = "") => {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  if (cls) el.className = cls;
  return el;
};

export function viewButton(text: string, action: () => void | Promise<void>, parent: HTMLElement) {
  const b = node("button", readText(text), "mw-btn mw-btn--secondary");
  b.type = "button";
  b.onclick = action;
  parent.append(b);
  return b;
}

const ns = "http://www.w3.org/2000/svg";
const providerPaths = {
  GOOGLE: [
    "M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v 2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1Z",
    "M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v 2.84C3.99 20.53 7.7 23 12 23Z",
    "M5.84 14.09a7 7 0 0 1 0-4.18V7.07H2.18A11 11 0 0 0 1 12c0 1.77.42 3.45 1.18 4.93l3.66-2.84Z",
    "M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53Z",
  ],
  GITHUB: [
    "M12 2a10 10 0 0 0-3.16 19.49c.5.09.68-.22.68-.48v-1.7c-2.78.6-3.37-1.34-3.37-1.34-.45-1.16-1.11-1.47-1.11-1.47-.91-.62.07-.6.07-.6 1 .07 1.53 1.03 1.53 1.03.9 1.53 2.34 1.09 2.91.83.09-.65.35-1.09.64-1.34-2.22-.25-4.56-1.11-4.56-4.95 0-1.09.39-1.98 1.03-2.68-.1-.25-.45-1.27.1-2.65 0 0 .84-.27 2.75 1.02A9.6 9.6 0 0 1 12 6.84c.85 0 1.71.11 2.5.33 1.91-1.29 2.75-1.02 2.75-1.02.55 1.38.2 2.4.1 2.65.64.7 1.03 1.59 1.03 2.68 0 3.85-2.34 4.7-4.57 4.95.36.31.68.92.68 1.85v 2.75c0 .27.18.58.69.48A10 10 0 0 0 12 2Z",
  ],
} as const;

export function mark(name: "eye" | "eye-off" | "circle-alert" | "GOOGLE" | "GITHUB") {
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "account-icon");
  if (name === "GOOGLE" || name === "GITHUB") {
    svg.setAttribute("fill", "currentColor");
    for (const d of providerPaths[name]) {
      const path = document.createElementNS(ns, "path");
      path.setAttribute("d", d);
      svg.append(path);
    }
  } else {
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.8");
    const use = document.createElementNS(ns, "use");
    use.setAttribute("href", "#icon-" + name);
    svg.append(use);
  }
  return svg;
}

export function surface(direct: boolean) {
  const entry = document.querySelector<HTMLElement>(".login-body");
  const dialog = direct || entry
    ? node("section", "", "account-dialog login-sheet account-card")
    : node("dialog", "", "mw-dialog account-dialog");
  dialog.setAttribute("aria-labelledby", "account-title");
  const title = direct ? readText("workbench.account.welcome") : readText("workbench.account.molis-account");
  const head = node("h2", title);
  head.id = "account-title";
  const close = node("button", readText("common.control.close"), "mw-btn mw-btn--ghost");
  close.type = "button";
  close.hidden = direct;
  close.onclick = () => {
    if (dialog instanceof HTMLDialogElement) dialog.close();
  };
  const modes = node("div", "", entry ? "account-modes" : "account-modes mw-toggle-group"),
    form = document.createElement("form"),
    message = node("p", "", "account-message");
  if (!entry) modes.setAttribute("data-view-switch", "");
  form.className = "account-form";
  message.setAttribute("role", "alert");
  const social = node("div", "", "account-social");
  const help = node("details", "", "mw-disclosure");
  const helpSummary = node("summary", readText("workbench.account.cant-use-sign-methods"));
  const helpLines = [
    node("p", readText("workbench.account.if-method-still-works-sign-verify-identity-profile")),
    node("p", readText("workbench.account.if-all-methods-lost-recover-original-method-through")),
    node("p", readText("workbench.account.molis-does-not-currently-offer-manual-account-recovery")),
  ];
  help.append(helpSummary, ...helpLines);

  dialog.append(head, close);
  if (entry) {
    const alternatives = node("div", "", "login-methods");
    alternatives.append(node("span", readText("workbench.account.other-sign-ins")), modes, social);
    dialog.append(form, message, alternatives, help);
  } else {
    if (direct) dialog.append(node("p", readText("workbench.account.welcome-detail"), "account-lead"));
    dialog.append(modes, form, message, social, help);
  }
  if (dialog instanceof HTMLDialogElement) {
    document.body.append(dialog);
    dialog.showModal();
  } else if (entry) {
    entry.querySelector<HTMLElement>("[data-account-entry-status]")?.setAttribute("hidden", "");
    entry.querySelector<HTMLElement>("[data-unified-account-link]")?.setAttribute("hidden", "");
    entry.append(dialog);
  } else document.querySelector(".arrival-stage")!.replaceChildren(dialog);
  const isOpen = () => (dialog instanceof HTMLDialogElement ? dialog.open : dialog.isConnected);
  const presentMethod = (button: HTMLButtonElement, method: "login" | "email" | "phone" | "GOOGLE" | "GITHUB") => {
    button.hidden = true;
    if (entry) {
      const icon = entry.querySelector<HTMLTemplateElement>(`[data-login-mark="${method}"]`)!;
      button.title = button.textContent ?? "";
      button.prepend(icon.content.firstElementChild!.cloneNode(true));
    } else if (method === "GOOGLE" || method === "GITHUB") {
      button.prepend(mark(method));
    } else {
      button.className = "mw-toggle";
    }
  };
  return { dialog, head, title, close, modes, form, message, social, help, isOpen, presentMethod };
}

export function loginField(
  form: HTMLFormElement,
  mode: string,
  label: string,
  name: string,
  type: string,
  autocomplete: string,
) {
  const wrap = node("div", "", "mw-field"),
    row = node("div", "", "account-label"),
    caption = node("label", readText(label));
  const input = node("input", "", "mw-input");
  input.id = "account-field-" + name;
  caption.htmlFor = input.id;
  row.append(caption);
  wrap.append(row);
  const box = node("div", "", "account-input");
  input.name = name;
  input.type = type;
  input.autocomplete = autocomplete as AutoFill;
  input.required = true;
  box.append(input);
  wrap.append(box);
  form.append(wrap);
  input.oninput = () => {
    input.removeAttribute("aria-invalid");
    if (name === "code") input.value = input.value.replace(/\s/gu, "");
    if (type === "tel") input.value = nationalNumber(input.value);
  };
  if (type === "password") {
    input.minLength = mode === "login" ? 1 : 12;
    input.maxLength = 128;
    const toggle = node("button", "", "mw-btn mw-btn--ghost mw-btn--sm account-reveal");
    toggle.type = "button";
    const mask = (visible: boolean) => {
      input.type = visible ? "text" : "password";
      toggle.setAttribute("aria-pressed", String(visible));
      toggle.setAttribute(
        "aria-label",
        readText(visible ? "workbench.account.hide-password" : "workbench.account.show-password"),
      );
      toggle.replaceChildren(mark(visible ? "eye-off" : "eye"));
    };
    mask(false);
    toggle.onclick = () => {
      mask(input.type === "password");
      input.focus();
    };
    box.append(toggle);
  }
  if (name === "code") {
    input.pattern = "[0-9]{6}";
    input.inputMode = "numeric";
  }
  if (name === "address") {
    input.maxLength = 254;
    if (type === "tel") {
      input.pattern = "1[3-9][0-9]{9}";
      input.inputMode = "tel";
      box.prepend(node("span", "+86", "account-prefix"));
    }
    if (mode === "login") input.value = readIdentifier();
  }
  return input;
}

export function rememberControl(form: HTMLFormElement) {
  const label = node("label", "", "account-check"),
    check = node("input");
  check.type = "checkbox";
  check.name = "remember";
  check.checked = !!readIdentifier();
  check.onchange = () => {
    if (!check.checked) rememberIdentifier("");
  };
  label.append(check, document.createTextNode(readText("workbench.account.remember")));
  form.append(label);
}

export function markInvalid(form: HTMLFormElement) {
  const input =
    form.querySelector<HTMLInputElement>("input[name=code],input[name=password]") ?? form.querySelector("input");
  if (input) {
    input.setAttribute("aria-invalid", "true");
    input.focus();
  }
}

export function loading(form: HTMLFormElement, label: string) {
  const submit = form.querySelector<HTMLButtonElement>("button[type=submit]");
  const text = submit?.textContent;
  if (submit) {
    submit.textContent = readText(label);
    submit.dataset.loading = "";
  }
  return () => {
    if (submit) {
      submit.textContent = text ?? "";
      delete submit.dataset.loading;
    }
  };
}

export interface DrawLoginFormOptions {
  readonly form: HTMLFormElement;
  readonly head: HTMLElement;
  readonly title: string;
  readonly buttons: readonly [HTMLButtonElement, string][];
  readonly methods: LoginCapabilities["methods"] | null;
  readonly mode: string;
  readonly challenge: string | null;
  readonly address: string;
  readonly busy: () => boolean;
  readonly confirmed: boolean;
  readonly directEntry: boolean;
  readonly retried: boolean;
  readonly retryAt: () => number;
  readonly onCancelProvider: () => void;
  readonly onResend: () => void | Promise<void>;
  readonly onSwitchMode: (mode: string) => void;
}

function appendPrivacyConsent(form: HTMLFormElement, mode: string): void {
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

/** Renders the active login / OTP / reset / OAuth-wait form and returns the resend timer if one was started. */
export function drawLoginForm(opts: DrawLoginFormOptions): ReturnType<typeof setInterval> | undefined {
  const { form, head, title, buttons, methods, mode, challenge, address, busy, confirmed, directEntry, retried, retryAt } = opts;
  form.replaceChildren();
  form.toggleAttribute("data-account-login-method", !challenge && ["login", "email", "phone"].includes(mode));
  if (!methods) return undefined;
  head.textContent =
    mode === "reset" || mode === "reset-ready" ? readText("workbench.account.recover-password") : title;
  form.hidden = !buttons.some(([b]) => !b.hidden) && mode !== "provider";
  if (form.hidden) return undefined;
  buttons.forEach(([b, m]) => {
    b.disabled = busy();
    b.setAttribute("aria-pressed", String(m === mode));
  });
  if (mode === "provider") {
    form.append(node("p", readText("workbench.account.complete-authorization-browser-view-updates-automatically")));
    viewButton("workbench.account.cancel-sign", opts.onCancelProvider, form);
    return undefined;
  }
  const field = (label: string, name: string, type: string, autocomplete: string) =>
    loginField(form, mode, label, name, type, autocomplete);
  let timer: ReturnType<typeof setInterval> | undefined;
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
    const resend = viewButton("workbench.account.resend-code", opts.onResend, form);
    resend.dataset.resend = "";
    const tick = () => {
      resend.disabled = busy() || Date.now() < retryAt();
      resend.textContent =
        Date.now() < retryAt()
          ? readText("workbench.account.resend-in", { seconds: Math.ceil((retryAt() - Date.now()) / 1000) })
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
  if (!challenge && (mode === "phone" || mode === "email")) appendPrivacyConsent(form, mode);
  if (mode === "login") {
    if (methods.includes("EMAIL_CODE"))
      viewButton(
        "workbench.account.recover-password",
        () => opts.onSwitchMode("reset"),
        form.querySelector<HTMLElement>(".mw-field:has(input[name=password]) .account-label")!,
      ).className = "mw-btn mw-btn--link account-recover";
    rememberControl(form);
  } else if (challenge || mode === "reset" || mode === "reset-ready")
    // From a sign-in code, back to where the number or address was typed; from a reset, to the password.
    viewButton("workbench.account.back-to-login", () =>
      opts.onSwitchMode(mode === "phone" || mode === "email" ? mode : "login"),
      form,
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
  submit.disabled = busy() || !confirmed;
  form.append(submit);

  // The page itself does not take the focus as it opens; someone who pressed 重试 goes on in the form it brought back.
  if (!directEntry || challenge || retried || document.activeElement !== document.body)
    form.querySelector("input")?.focus({ preventScroll: true });
  return timer;
}

export function renderDirectOpeningStatus(form: HTMLFormElement): void {
  const opening = node("p", readText("workbench.account.opening-workbench"), "account-opening");
  opening.setAttribute("role", "status");
  form.append(opening);
}

export function renderStandaloneLoginComplete(nonce: string): void {
  const status = node("main", readText("workbench.account.opening-workbench"), "arrival-stage");
  status.setAttribute("role", "status");
  status.dataset.accountLoginComplete = "";
  document.body.replaceChildren(status);
  if (typeof BroadcastChannel === "function") {
    const channel = new BroadcastChannel("molis-work-account");
    channel.postMessage({ login: nonce });
    channel.close();
  }
  setTimeout(() => {
    status.textContent = readText("workbench.account.close-sign-in-window");
  }, 5000);
}

export interface SignedInDialogViewOptions {
  readonly dialog: HTMLDialogElement;
  readonly form: HTMLFormElement;
  readonly help: HTMLElement;
  readonly account: Extract<AccountView, { state: "AUTHENTICATED" | "OFFLINE_CACHED" }>;
  readonly hasNonce: boolean;
  readonly say: (text?: string, error?: boolean) => void;
  readonly onOpenManagement: () => void;
  readonly onOpenTenants: () => void;
}

/** Renders the signed-in account dialog actions and updates synced display-name placeholders. */
export function renderSignedInDialog(opts: SignedInDialogViewOptions): void {
  const { dialog, form, help, account, hasNonce, say, onOpenManagement, onOpenTenants } = opts;
  help.hidden = false;
  form.append(node("p", account.user?.displayName || readText("workbench.account.signed")));
  if (account.state === "AUTHENTICATED" && !hasNonce) {
    viewButton("workbench.account.profile-security", onOpenManagement, form);
    viewButton("workbench.account.personal-tenant-spaces", onOpenTenants, form);
  }
  if (account.state === "OFFLINE_CACHED")
    say(readText("workbench.account.offline-account-status-cannot-be-confirmed"));
  if (!hasNonce) {
    const currentExit = viewButton("workbench.account.sign-out", () => dialog.close(), form);
    currentExit.dataset.personalAction = "logout";
    currentExit.dataset.accountLogoutScope = "CURRENT_LOGIN";
    const allExit = viewButton("workbench.account.sign-out-on-all-products-and-devices", () => dialog.close(), form);
    allExit.dataset.personalAction = "logout";
    allExit.dataset.accountLogoutScope = "ALL_MOLIS_PRODUCTS";
  }
  document
    .querySelectorAll("[data-unified-account-name]")
    .forEach((el) => (el.textContent = account.user?.displayName || readText("workbench.account.signed")));
}
