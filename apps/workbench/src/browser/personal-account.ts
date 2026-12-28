/** Browser-only account and space controls. No credentials are stored in this page. */
import type {} from "@molis-ai/molis-work-plugin-sdk";
import type { SyncDevicePreference } from "@molis-ai/molis-work-contracts/modules/sync-replication";
import { watchTypedInputs } from "@molis-ai/molis-work-design-system/unsaved-inputs";
import type { UiRequestPorts } from "@molis-ai/molis-work-ui-host";
import { pageSessionScope, type AccountIdentity } from "../account-cache-key.js";
import { accountCohort, accountFrameCohort, type AccountPreparation } from "./account-cohort.js";
import { accountTransition } from "./account-transition.js";
import { confirmUnsavedLeave } from "./page-dialog.js";
import { createAccountMenuController, openTeamSpaceSwitcher, requiredElement } from "./team-space-switcher.js";

interface AccountStatus {
  identity: AccountIdentity | null; space?: string; teamSpace?: boolean; configured: boolean; viewScope?: string;
  browserSessionTicket?: string; loginCompleted?: boolean; offline?: boolean; expired?: boolean;
  pageBinding?: string; accountGeneration?: number; accountChanged?: boolean; ready?: boolean; switching?: boolean; error?: string; loginPending?: boolean;
  preparation?: AccountPreparation | null;
}
interface AccountActionResult { loginUrl?: string; loginAttempt?: string; signedOut?: boolean }

const uiText = globalThis.t;
declare global {
  var molisWorkOpenExternalUrl: ((url: string) => Promise<void>) | undefined;
  interface Window { molisWorkUiTransport?: UiRequestPorts["intercept"] }
}

/** A busy computer can leave the first status check unanswered (the desktop proves the Host within 400 ms), so ask again before saying so. */
const REGISTRATION_RETRY_MS = [300, 1000, 2000];

/** The installation renders editable documents inert until their first account registration succeeds. */
function accountRegistration(retry: () => Promise<void>) {
  let pending = document.body.hasAttribute("data-account-registering");
  let dialog: HTMLDialogElement | undefined, retryButton: HTMLButtonElement | undefined;
  let retries = 0, timer: ReturnType<typeof setTimeout> | undefined;
  return {
    get pending() { return pending; },
    /** The check got no answer. The page stays inert meanwhile; only checks that keep failing reach the person. */
    unanswered() {
      if (!pending) return;
      const delay = REGISTRATION_RETRY_MS[retries++];
      if (delay === undefined) { this.failure(); return; }
      clearTimeout(timer);
      timer = setTimeout(() => { if (pending) void retry(); }, delay);
    },
    complete() {
      if (!pending) return;
      pending = false;
      clearTimeout(timer);
      document.body.removeAttribute("data-account-registering");
      document.body.inert = false;
      dialog?.close(); dialog?.remove(); dialog = undefined; retryButton = undefined;
    },
    failure() {
      if (!pending) return;
      clearTimeout(timer);
      retries = REGISTRATION_RETRY_MS.length;
      if (retryButton) retryButton.disabled = false;
      if (!dialog) {
        dialog = document.createElement("dialog");
        dialog.className = "mw-account-popover";
        dialog.style.cssText = "inset:0;margin:auto";
        dialog.setAttribute("aria-label", uiText.text("workbench.account-registration.request-failed-please-try-again"));
        dialog.addEventListener("cancel", event => event.preventDefault());
        const message = document.createElement("p"), button = document.createElement("button");
        message.textContent = uiText.text("workbench.account-registration.account-status-unavailable-right-now");
        button.type = "button"; button.className = "mw-btn mw-btn--secondary"; button.textContent = uiText.text("common.control.retry");
        button.dataset.accountRegistrationRetry = "";
        retryButton = button;
        button.addEventListener("click", () => {
          button.disabled = true;
          retries = 0;
          void retry();
        });
        dialog.append(message, button); document.body.append(dialog);
      }
      // A modal dialog can receive input while the business document remains inert.
      if (!dialog.open) dialog.showModal();
    },
  };
}

/** Consent belongs to the local Host, not browser storage or the cloud policy. */
function createSyncConsent() {
  type DeviceStatus = { available: true; device: SyncDevicePreference; policy: { spaceId: string } }
    | { available: false; expired?: boolean };
  let checking = false, dismissed = false, epoch = 0, currentSpace = "", dialog: HTMLDialogElement | null = null;
  const update = async (space: string) => {
    if (space !== currentSpace) { epoch++; currentSpace = space; dismissed = false; dialog?.close(); dialog?.remove(); dialog = null; }
    if (space !== "account" || dismissed || checking || dialog || document.hidden || document.querySelector("dialog[open]")) return;
    checking = true; const generation = epoch;
    try {
      const state = await molisWorkRequest<DeviceStatus>("/api/sync");
      if (generation !== epoch || !state.available || state.device.automatic !== null
        || !state.policy.spaceId || document.hidden || document.querySelector("dialog[open]")) return;
      const sheet = document.createElement("dialog"); dialog = sheet;
      sheet.className = "mw-dialog mw-dialog--form"; sheet.dataset.syncConsent = ""; sheet.setAttribute("aria-labelledby", "sync-consent-title");
      const shell = document.createElement("div"); shell.className = "mw-form mw-dialog__shell";
      const header = document.createElement("header"); header.className = "mw-form__header";
      const title = document.createElement("h2"); title.id = "sync-consent-title"; title.textContent = uiText.text("workbench.sync-consent.sync-device"); header.append(title);
      const body = document.createElement("div"); body.className = "mw-form__body";
      const text = document.createElement("p"); text.textContent = uiText.text("workbench.sync-consent.automatically-sync-selected-personal-space-content-local-space");
      const error = document.createElement("p"); error.className = "settings-form-error"; error.setAttribute("role", "alert"); error.hidden = true; body.append(text, error);
      const footer = document.createElement("footer"); footer.className = "mw-form__footer";
      const buttons: HTMLButtonElement[] = [];
      const close = () => { sheet.close(); sheet.remove(); dialog = null; };
      const dismiss = document.createElement("button");
      dismiss.type = "button"; dismiss.className = "mw-btn mw-btn--secondary"; dismiss.hidden = true;
      dismiss.textContent = uiText.text("common.control.close");
      dismiss.addEventListener("click", () => { dismissed = true; close(); });
      const choose = async (automatic: boolean) => {
        if (generation !== epoch || !sheet.isConnected || buttons.some(button => button.disabled)) return;
        buttons.forEach(button => { button.disabled = true; }); error.hidden = true;
        try {
          const saved = await molisWorkRequest<DeviceStatus>("/api/sync/device", {
            method: "PUT", headers: { "x-molis-sync-space": state.policy.spaceId }, body: { automatic },
          });
          if (generation !== epoch || !sheet.isConnected) return;
          // A paused service also returns HTTP 200. Only a matching device preference confirms the choice.
          if (saved.available && saved.policy.spaceId === state.policy.spaceId && saved.device.automatic === automatic) {
            close(); return;
          }
          error.textContent = !saved.available && saved.expired
            ? uiText.text("common.error.account-session-expired")
            : uiText.text("workbench.sync-consent.sync-temporarily-unavailable");
        } catch (failure) {
          if (!sheet.isConnected) return;
          molisWorkRequest.show(error, failure, uiText.text("workbench.sync-consent.sync-temporarily-unavailable"));
        } finally { buttons.forEach(button => { button.disabled = false; }); }
        error.hidden = false; dismiss.hidden = false;
      };
      for (const automatic of [true, false] as const) {
        const button = document.createElement("button"); button.type = "button"; button.className = "mw-btn mw-btn--" + (automatic ? "primary" : "secondary");
        button.textContent = automatic ? uiText.text("workbench.sync-consent.enable-auto-sync") : uiText.text("workbench.sync-consent.not-now");
        button.addEventListener("click", () => void choose(automatic)); buttons.push(button); footer.append(button);
      }
      buttons.push(dismiss); footer.append(dismiss);
      sheet.addEventListener("cancel", event => {
        event.preventDefault();
        if (dismiss.hidden) void choose(false);
        else dismiss.click();
      });
      shell.append(header, body, footer); sheet.append(shell); document.body.append(sheet); sheet.showModal(); buttons[1].focus();
    } catch { /* The sync settings page offers diagnostics and retry; account use stays available. */ }
    finally { checking = false; }
  };
  return { update };
}

function guardAccountRequests(transition: ReturnType<typeof accountTransition>): void {
  const originalTransport = window.molisWorkUiTransport;
  window.molisWorkUiTransport = (input, options) => {
    if (transition.preparing) {
      const path = new URL(input, location.href).pathname;
      // The same account's language choice is saved and checked while its editors stay locked.
      const language = transition.reloading && path === "/api/ui/locale" && (options.method === "POST" || options.method === "GET");
      if (!language && !path.startsWith("/api/personal/")) return Promise.reject(new Error(uiText.text("workbench.personal-account.switching-accounts-please-wait")));
    }
    return originalTransport?.(input, options) ?? null;
  };
}

// Install account storage isolation before the following business scripts read browser caches.
const transition = accountTransition();

function observeAccountNavigation(cohort: Pick<ReturnType<typeof accountCohort>, "close">, channel: BroadcastChannel | null, stopTimer: () => void, destination: string, onError: (error: unknown) => void): void {
  addEventListener("pagehide", event => { stopTimer(); channel?.close(); cohort.close(); if (event.persisted) void transition.invalidate(false).catch(onError); }); // Ordinary navigation retains the scope owner's closing actions.
  addEventListener("pageshow", event => {
    if (!event.persisted) return;
    void molisWorkRequest<AccountStatus>("/api/personal/status").then(async state => {
      const scope = pageSessionScope(document.querySelector<HTMLMetaElement>('meta[name="molis-work-page-session"]')?.content);
      if (!state.identity || !scope || state.viewScope !== scope) await transition.invalidate();
      location.replace(destination);
    }).catch(onError);
  });
}

/** What the question says and what its button does, per account change: the button names the step, the title asks, the body says why. */
const accountQuestions = () => ({
  switch: { title: uiText.text("workbench.personal-account.switch-accounts-question"), confirm: uiText.text("workbench.personal-account.switch-accounts-confirm"), unsaved: uiText.text("workbench.personal-account.switch-unsaved-or-running") },
  logout: { title: uiText.text("workbench.personal-account.sign-out-question"), confirm: uiText.text("workbench.personal-account.sign-out-confirm"), unsaved: uiText.text("workbench.personal-account.sign-out-unsaved-or-running") },
});

async function prepareAccountChange(notice: HTMLElement, intent: AccountPreparation["intent"], beforeAsk: () => void, signal?: AbortSignal): Promise<boolean> {
  requiredElement(notice, "[data-account-transition-message]").textContent = uiText.text("workbench.personal-account.switching-accounts-please-wait");
  let waiting: HTMLElement[] = [], answered = false;
  // Shares the exact unsaved-text / draft-flush prompt gate with language reload so unkept view text (`true`),
  // deadline timeouts (`'late'`), typed shell inputs, declared unsaved state, and browser-only drafts all ask once (ui-01, Decision 102, ASR-04).
  const confirmed = await confirmUnsavedLeave({
    transition,
    purpose: intent,
    signal,
    includeBrowserDrafts: true,
    includeBackgroundTasks: true,
    beforeAsk() {
      // While this page asks, it is not waiting: the "please wait" notice and its Cancel step aside for the dialog's own two answers.
      waiting = [...document.querySelectorAll<HTMLElement>("[data-account-transition-notice]")].filter(node => !node.hidden);
      for (const node of waiting) node.hidden = true;
      // The account menu that started this closes, so nothing floats beside the dialog.
      beforeAsk();
    },
    afterAsk(ok) {
      answered = ok;
      if (transition.preparing) for (const node of waiting) node.hidden = !ok;
    },
    prompt(state) {
      const question = accountQuestions()[intent];
      const body = state.declaredUnsaved || state.editedInputs || state.drafts || state.tasks
        ? question.unsaved
        : uiText.text("workbench.personal-account.text-not-saved-lost-on-leaving");
      return { title: question.title, body, confirmLabel: question.confirm };
    },
  });
  if (!confirmed) { signal?.throwIfAborted(); transition.resume(); return false; }
  signal?.throwIfAborted();
  // Only the window's own question names what is not sent yet: a frame, or a page with nothing to ask, answers for nobody.
  if (answered && window.parent === window) transition.agree();
  return true;
}

interface SessionState {
  loginWindow: Window | null;
  identity: AccountIdentity | null;
  space: string; configured: boolean; loaded: boolean; busy: boolean; checking: boolean;
  attempt: string; loginNonce: string; expires: number; revocationPending: boolean; refreshPending: boolean;
  expired: boolean; renewing: boolean; lastCheck: number; generation: number | undefined; leaving: boolean; retrySpace: string;
}

async function handlePersonalClick(
  button: HTMLButtonElement,
  s: SessionState,
  query: URLSearchParams,
  destination: string,
  cohort: ReturnType<typeof accountCohort>,
  menuController: ReturnType<typeof createAccountMenuController>,
  channel: BroadcastChannel | null,
  prepare: (signal: AbortSignal | undefined, intent: AccountPreparation["intent"]) => Promise<boolean>,
  cancelAttempt: () => Promise<void>,
  closeLoginWindow: () => void,
  leaveOldPage: () => void,
  setBusy: (value: boolean) => void,
  reportRequestFailure: (error: unknown) => void,
): Promise<void> {
  const action = button.dataset.personalAction ?? "";
  if (action === "cancel") { try { await cancelAttempt(); } catch (error) { reportRequestFailure(error); } return; }
  if (s.busy) return;
  if (action === "spaces") {
    if (!s.identity) { menuController.menu.querySelector<HTMLButtonElement>("[data-personal-action=login]")?.click(); return; }
    menuController.close();
    await openTeamSpaceSwitcher(async target => {
      setBusy(true);
      try {
        const preparation = await cohort.begin("switch");
        if (!preparation) return;
        const params = new URLSearchParams({ ...target, page: cohort.pageId, preparation });
        await molisWorkRequest("/api/personal/space?" + params, { method: "POST", body: {} });
        await transition.invalidate();
        location.replace(destination);
      } catch (error) {
        await cohort.cancel().catch(() => undefined);
        menuController.announce(uiText.text("workbench.personal-account.could-not-switch-space"), error);
      } finally { setBusy(false); }
    });
    return;
  }
  if (!["login", "switch", "logout", "retry"].includes(action)) return;
  setBusy(true); menuController.feedback(""); menuController.feedback("", true);
  try {
    if (action === "retry") {
      await molisWorkRequest("/api/personal/space?kind=" + s.retrySpace, { method: "POST", body: {}, fallback: uiText.text("workbench.personal-account.could-not-switch-space") });
      location.assign(destination); return;
    }
    if (action === "login" || action === "switch") {
      closeLoginWindow();
      if (!globalThis.molisWorkOpenExternalUrl) {
        // Open synchronously during the click, before awaiting the transaction.
        s.loginWindow = window.open("about:blank", "_blank");
        if (!s.loginWindow) throw new Error(uiText.text("workbench.personal-account.popup-blocked"));
        s.loginWindow.opener = null;
      }
      if (s.attempt) await cancelAttempt();
    }
    if (action === "logout" && s.attempt) { await cancelAttempt(); closeLoginWindow(); }
    // 重新登录 after expiry hands nothing over: the Host lets only the same person take the login back, so no page prepares or locks.
    const renew = action === "login" && s.expired;
    const preparation = s.identity && !renew ? await cohort.begin(action === "logout" ? "logout" : "switch") : undefined;
    if (!renew && (preparation === null || preparation === undefined && !await prepare(undefined, action === "logout" ? "logout" : "switch"))) { closeLoginWindow(); return; }
    if (preparation) query.set("preparation", preparation);
    if (action === "logout") query.set("scope", button.dataset.accountLogoutScope ?? "CURRENT_LOGIN");
    // Serialize cookie replacement with anonymous entry in every tab of this browser.
    const send = () => molisWorkRequest<AccountActionResult>("/api/personal/" + action + "?" + query, { method: "POST", body: {} });
    const result = await (action === "logout" && navigator.locks ? navigator.locks.request("molis-account-entry", send) : send());
    if (result.loginUrl) {
      s.renewing = renew;
      s.attempt = result.loginAttempt ?? ""; s.loginNonce = new URL(result.loginUrl, location.href).searchParams.get("accountLogin") ?? ""; s.expires = Date.now() + 600000;
      if (globalThis.molisWorkOpenExternalUrl) await globalThis.molisWorkOpenExternalUrl(result.loginUrl);
      else { if (!s.loginWindow) throw new Error(uiText.text("workbench.personal-account.window-closed")); s.loginWindow.location.replace(result.loginUrl); }
      menuController.feedback(uiText.text("workbench.personal-account.finish-signing-in"));
    } else if (result.signedOut) {
      channel?.postMessage("changed"); await transition.invalidate();
      s.revocationPending = false; s.attempt = ""; closeLoginWindow(); s.identity = null; menuController.paint();
      location.assign(destination); return;
    }
  } catch (error) { await cancelAttempt().catch(() => { /* A revoked account cannot be resumed by this page. */ }); closeLoginWindow(); reportRequestFailure(error); }
  finally { setBusy(false); if (s.revocationPending) { s.revocationPending = false; leaveOldPage(); } }
}

const init = () => {
  watchTypedInputs();
  const native = document.documentElement.dataset.nativeDesktop === "true";
  const query = new URLSearchParams({ returnTo: location.pathname + location.search + location.hash });
  let attemptValue = "";
  let timer: ReturnType<typeof setInterval> | undefined;
  const stopTimer = () => { if (timer !== undefined) { clearInterval(timer); timer = undefined; } };
  // Initial load, menu opening and focus refresh account state; only an in-progress login needs a polling loop.
  const syncTimer = () => {
    if (attemptValue && document.visibilityState === "visible") {
      timer ??= setInterval(() => { if (attemptValue && document.visibilityState === "visible") void update(); else stopTimer(); }, 3000);
    } else {
      stopTimer();
    }
  };
  // An expired login keeps its person here (BLIND-10): signing in again takes the same person's login back and this page stays.
  const s: SessionState = {
    loginWindow: null, identity: null, space: "local", configured: true, loaded: false, busy: false, checking: false,
    get attempt() { return attemptValue; },
    set attempt(value: string) { attemptValue = value; syncTimer(); },
    loginNonce: "", expires: 0, revocationPending: false, refreshPending: false, expired: false, renewing: false, lastCheck: 0, generation: undefined, leaving: false, retrySpace: "personal",
  };
  const closeLoginWindow = () => { s.loginWindow?.close(); s.loginWindow = null; };
  const menuController = createAccountMenuController(() => ({ identity: s.identity, space: s.space, configured: s.configured, loaded: s.loaded, busy: s.busy, preparing: transition.preparing, expired: s.expired }), () => void update());
  const { menu, notice, paint, feedback } = menuController;
  const reportRequestFailure = (error: unknown) => feedback(uiText.text("workbench.personal-account.request-failed"), true, error);
  const syncConsent = createSyncConsent();
  const registration = accountRegistration(() => update(true));
  const destination = "/";
  const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("molis-work-account") : null;
  guardAccountRequests(transition);
  const leaveOldPage = () => {
    const cleared = transition.invalidate();
    void cleared.catch(reportRequestFailure);
    if (s.busy || s.attempt) { s.revocationPending = true; return; }
    if (s.leaving) return;
    s.leaving = true; closeLoginWindow();
    void cleared.then(() => {
      for (const node of document.body.children) if (node instanceof HTMLElement) { node.inert = true; node.hidden = true; }
      location.replace(destination);
    }, () => { s.leaving = false; });
  };
  const prepare = (signal: AbortSignal | undefined, intent: AccountPreparation["intent"]) => prepareAccountChange(notice, intent, menuController.close, signal);
  const cohort = accountFrameCohort(prepare) ?? accountCohort(prepare, leaveOldPage, error => feedback(uiText.text("workbench.personal-account.draft-could-not-be-saved-return-page-try"), true, error));
  const cancelAttempt = async () => {
    const previous = s.attempt;
    if (previous) await molisWorkRequest("/api/personal/login-cancel?" + new URLSearchParams({ attempt: previous }), { method: "POST", body: {} });
    await cohort.cancel();
    if (s.attempt === previous) s.attempt = "";
  };
  query.set("page", cohort.pageId);
  const setBusy = (value: boolean) => { s.busy = value; menuController.setBusy(value); };
  document.addEventListener("click", event => {
    const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>("[data-personal-action]") : null;
    if (button) void handlePersonalClick(button, s, query, destination, cohort, menuController, channel, prepare, cancelAttempt, closeLoginWindow, leaveOldPage, setBusy, reportRequestFailure);
  });
  const update = async (force = false) => {
    if (s.checking) { if (force) s.refreshPending = true; return; }
    if (document.hidden && !s.attempt && !force) return;
    if (s.attempt && Date.now() > s.expires) { await cancelAttempt().catch(reportRequestFailure); feedback(uiText.text("workbench.personal-account.login-timeout"), true); }
    s.checking = true;
    try {
      const statusQuery = new URLSearchParams();
      cohort.registerStatus(statusQuery);
      if (native) statusQuery.set("desktop", "1");
      if (s.attempt) { statusQuery.set("pending", "1"); statusQuery.set("attempt", s.attempt); }
      const preparationRevision = cohort.revision, statusAttempt = s.attempt;
      s.lastCheck = Date.now();
      const state = await molisWorkRequest<AccountStatus>("/api/personal/status?" + statusQuery);
      if (statusAttempt !== s.attempt) { s.refreshPending = true; return; }
      // The Host reports completion only after the selected account environment is ready.
      // Queue feedback before any generation/entry navigation can replace this document.
      // The same person took their expired login back: same generation, same space, so this page carries on where it was.
      const renewed = s.attempt && state.loginCompleted && s.renewing && s.loaded && state.identity?.userId === s.identity?.userId && state.accountGeneration === s.generation;
      if (renewed) { s.attempt = ""; s.renewing = false; closeLoginWindow(); channel?.postMessage("changed"); feedback(uiText.text("workbench.personal-account.signed-in")); }
      else if (s.attempt && state.loginCompleted) {
        try { sessionStorage.setItem("molis-work-account-toast", "workbench.personal-account.signed-in"); } catch { /* The completed login does not depend on a toast. */ }
        s.attempt = ""; channel?.postMessage("changed"); leaveOldPage(); return;
      }
      if (state.accountChanged && !document.body.hasAttribute("data-account-entry") || s.loaded && s.generation !== undefined && s.generation !== state.accountGeneration) { if (s.attempt) channel?.postMessage("changed"); leaveOldPage(); return; }
      s.generation = state.accountGeneration;
      if (s.attempt && state.loginPending === false && !state.loginCompleted) {
        await cancelAttempt(); closeLoginWindow();
        // 重新登录 ended without the login coming back (another account was refused, or the window was left): say what is still true.
        if (s.renewing) feedback(uiText.text("workbench.personal-account.renew-not-finished"), true);
        s.renewing = false;
      }
      if (s.loaded && s.identity && !state.identity && !state.offline) { leaveOldPage(); return; }
      if (state.error || state.switching || state.ready === false && state.identity) {
        s.retrySpace = state.space === "local" ? "local" : "personal";
        transition.lock(); feedback(state.error || uiText.text("workbench.personal-account.switching-accounts-please-wait"), Boolean(state.error));
        registration.failure();
        const note = document.querySelector("[data-account-entry-status]"); if (note) note.textContent = state.error || uiText.text("workbench.personal-account.switching-accounts-please-wait");
        const retry = document.querySelector<HTMLButtonElement>("[data-personal-action=retry]"); if (retry) retry.hidden = !state.error;
        return;
      }
      if (native && state.browserSessionTicket) {
        const browserState = await molisWorkRequest<AccountStatus>("/api/personal/status?browser=1");
        if (browserState.identity?.userId !== state.identity?.userId || browserState.identity?.applicationId !== state.identity?.applicationId) {
          await molisWorkRequest("/api/personal/native-attach?ticket=" + encodeURIComponent(state.browserSessionTicket), { method: "POST", body: {}, fallback: uiText.text("workbench.personal-account.could-not-connect-account-space") });
        }
      }
      if (registration.pending && !state.identity) { leaveOldPage(); return; }
      if (state.identity) { await cohort.connect(state.pageBinding); if (preparationRevision === cohort.revision) cohort.observe(state.preparation); }
      if (document.body.hasAttribute("data-account-entry") && state.identity && state.ready) { location.replace(destination); return; }
      const pageToken = document.querySelector<HTMLMetaElement>('meta[name="molis-work-page-session"]')?.content;
      const currentSpace = state.teamSpace ? "team" : state.space || "local";
      const changed = (state.identity && state.viewScope && pageToken && state.viewScope !== pageSessionScope(pageToken)) || (s.loaded && s.space !== currentSpace);
      if (s.loaded && Boolean(state.expired) !== s.expired) menuController.announce(state.expired ? uiText.text("workbench.account-menu.login-expired-toast") : "");
      s.expired = Boolean(state.expired); s.identity = state.identity; s.space = currentSpace; s.configured = state.configured; s.loaded = true; paint();
      if (!changed) void syncConsent.update(s.space);
      if (changed) { await transition.invalidate(); closeLoginWindow(); location.assign(destination); return; }
      registration.complete(); menuController.clearLoading();
      if (s.attempt && s.loginWindow?.closed) { await cancelAttempt(); s.loginWindow = null; feedback(uiText.text("workbench.personal-account.login-not-finished")); }
      if (state.offline) feedback(uiText.text("workbench.personal-account.account-offline"));
    } catch (error) {
      registration.unanswered();
      if (!menu.hidden) feedback(uiText.text("workbench.personal-account.status-unavailable"), true, error);
    }
    finally { s.checking = false; if (s.refreshPending) { s.refreshPending = false; void update(true); } }
  };
  void update(registration.pending);
  document.addEventListener("visibilitychange", syncTimer);
  // Coming back to the window checks at most once a minute (a signed-in check asks the account service). With no account service,
  // or with this device offline, it does not check at all: the network coming back, opening the account menu and the other tabs do.
  addEventListener("focus", () => { if (s.configured && navigator.onLine && Date.now() - s.lastCheck >= 60_000) void update(); });
  addEventListener("online", () => void update(true));
  channel?.addEventListener("message", event => {
    // The login window finished. Taking an expired login back keeps this page: read the outcome instead of leaving.
    if (s.attempt && event.data?.login === s.loginNonce && !s.renewing) { s.attempt = ""; leaveOldPage(); return; }
    void update(true);
  });
  observeAccountNavigation(cohort, channel, stopTimer, destination, reportRequestFailure);
};
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, { once: true }); else init();

export {};
