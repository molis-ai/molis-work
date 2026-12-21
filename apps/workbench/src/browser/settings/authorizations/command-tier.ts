import { problem } from "./controls.js";

export interface CommandTierState {
  readonly partition_id: string;
  readonly exists: boolean;
  readonly tier: "cautious" | "workspace-auto";
  readonly sandbox: boolean;
  readonly set_at: string | null;
  /** The person's consent to run commands on this computer while it has no working sandbox (D-28); shown only where it is offered. */
  readonly unsandboxed: { readonly allowed: boolean; readonly set_at: string | null; readonly offered: boolean };
}
type Tier = CommandTierState["tier"];
export type CommandTierChange = { readonly tier: Tier } | { readonly unsandboxed: boolean };
const HINT = {
  cautious: "workbench.authorization.command-tier-hint-cautious",
  "workspace-auto": "workbench.authorization.command-tier-hint-workspace",
};

export function commandTierView(
  part: (name: string) => HTMLElement,
  request: (project: string, change?: CommandTierChange) => Promise<CommandTierState>,
) {
  const ui = globalThis.t.text;
  const section = part("tier"), row = part("tier-row"), toggle = part("tier-switch"), hint = part("tier-hint");
  const status = part("tier-status"), statusText = part("tier-status-text"), undo = part("tier-undo");
  const error = part("tier-error"), preview = part("tier-preview"), sandboxHint = part("tier-sandbox-hint"), set = part("tier-set");
  const choices = toggle.querySelectorAll<HTMLButtonElement>("[data-authorization-tier-choice]");
  const consent = part("tier-consent"), consentTitle = part("tier-consent-title"), consentCheck = part("tier-consent-check") as HTMLInputElement;
  const consentStatus = part("tier-consent-status"), consentMark = part("tier-consent-mark"), consentText = part("tier-consent-status-text");
  const consentUndo = part("tier-consent-undo"), consentSet = part("tier-consent-set");
  let project: string | null = null;
  let state: CommandTierState | null = null;
  let undoTo: Tier | null = null;
  let saving = false;
  // The consent's own outcome line: what was just done, and whether 「撤销」 can put it back.
  let consentSaving = false, consentUndoTo: boolean | null = null;

  function paint() {
    section.hidden = !project || (!state && error.hidden);
    if (section.hidden) return;
    const on = state?.tier === "workspace-auto", sandbox = state?.sandbox === true, paused = on && !sandbox;
    toggle.setAttribute("aria-busy", String(saving));
    for (const choice of choices) {
      const value = choice.dataset.authorizationTierChoice;
      const needsSandbox = value === "workspace-auto" && !on && !sandbox;
      choice.setAttribute("aria-pressed", String(value === state?.tier));
      choice.disabled = !state || saving || needsSandbox;
      if (needsSandbox) choice.setAttribute("aria-describedby", "command-tier-sandbox");
      else choice.removeAttribute("aria-describedby");
    }
    for (const mark of section.querySelectorAll<HTMLElement>("[data-authorization-tier-sandbox]")) {
      mark.hidden = !state || (mark.dataset.authorizationTierSandbox === "present") !== sandbox;
    }
    if (paused) row.setAttribute("data-paused", "");
    else row.removeAttribute("data-paused");
    hint.textContent = !state ? "" : ui(paused ? "workbench.authorization.command-tier-hint-paused"
      : state.tier === "cautious" && !sandbox ? "workbench.authorization.command-tier-hint-cautious-nosb" : HINT[state.tier]);
    preview.hidden = on;
    const allowed = state?.unsandboxed.allowed === true;
    sandboxHint.textContent = state
      ? ui(sandbox ? "workbench.authorization.command-tier-sandbox-present-hint"
        : allowed ? "workbench.authorization.command-tier-sandbox-missing-hint-on" : "workbench.authorization.command-tier-sandbox-missing-hint")
      : "";
    paintConsent(allowed);
    set.hidden = !on || !state?.set_at;
    set.textContent = on && state?.set_at
      ? ui("workbench.authorization.command-tier-set", { time: { kind: "date", at: state.set_at, style: "datetime" } })
      : "";
  }

  /** Only while there is no working sandbox: the three facts, the person's tick, and what the last change did. */
  function paintConsent(allowed: boolean) {
    consent.hidden = !state?.unsandboxed.offered;
    if (consent.hidden) return;
    consentTitle.textContent = ui(allowed ? "workbench.authorization.command-tier-consent-title-on" : "workbench.authorization.command-tier-consent-title");
    // Kept enabled while saving so the keyboard stays on it; a press meanwhile is undone in the change handler.
    consentCheck.checked = consentSaving ? consentCheck.checked : allowed;
    consentCheck.setAttribute("aria-busy", String(consentSaving));
    consentCheck.setAttribute("aria-disabled", String(consentSaving));
    const outcome = consentSaving || consentUndoTo !== null;
    consentStatus.hidden = !outcome;
    consentMark.hidden = consentSaving;
    consentUndo.hidden = consentSaving;
    consentText.textContent = consentSaving ? ui("workbench.authorization.command-tier-consent-saving")
      : consentUndoTo === null ? "" : ui(allowed ? "workbench.authorization.command-tier-consent-on" : "workbench.authorization.command-tier-consent-off");
    const setAt = state?.unsandboxed.set_at;
    consentSet.hidden = outcome || !allowed || !setAt;
    consentSet.textContent = !consentSet.hidden && setAt ? ui("workbench.authorization.command-tier-consent-set", { time: { kind: "date", at: setAt, style: "datetime" } }) : "";
  }

  async function saveConsent(allowed: boolean, undoing: boolean) {
    if (!state || consentSaving) return;
    const { partition_id: pid } = state, before = state.unsandboxed.allowed;
    consentSaving = true;
    error.hidden = true;
    paint();
    try {
      const next = await request(pid, { unsandboxed: allowed });
      if (project !== pid || !section.isConnected) return;
      state = next;
      consentUndoTo = undoing ? null : before;
    } catch (failure) {
      if (project === pid && section.isConnected) problem(error, failure);
    } finally {
      consentSaving = false;
      paint();
      if (undoing && project === pid) consentCheck.focus({ preventScroll: true });
    }
  }

  async function save(tier: Tier, undoing: boolean) {
    if (!state || saving) return;
    const { partition_id: pid, tier: before } = state;
    saving = true;
    error.hidden = true;
    paint();
    try {
      const next = await request(pid, { tier });
      if (project !== pid || !section.isConnected) return;
      state = next;
      undoTo = undoing ? null : before;
      status.hidden = undoing;
      if (!undoing) statusText.textContent = ui(next.tier === "workspace-auto" ? "workbench.authorization.command-tier-on" : "workbench.authorization.command-tier-off");
    } catch (failure) {
      if (project === pid && section.isConnected) problem(error, failure);
    } finally {
      saving = false;
      paint();
      if (undoing && project === pid && status.hidden) toggle.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
    }
  }

  for (const choice of choices) {
    choice.addEventListener("click", () => {
      const tier = choice.dataset.authorizationTierChoice;
      if (choice.disabled || tier === state?.tier || (tier !== "cautious" && tier !== "workspace-auto")) return;
      void save(tier, false);
    });
  }
  undo.addEventListener("click", () => {
    if (undoTo) void save(undoTo, true);
  });
  consentCheck.addEventListener("change", () => {
    if (consentSaving) { consentCheck.checked = !consentCheck.checked; return; }
    if (!state) return;
    void saveConsent(consentCheck.checked, false);
  });
  consentUndo.addEventListener("click", () => {
    if (consentUndoTo !== null) void saveConsent(consentUndoTo, true);
  });

  function read(pid: string | null) {
    if (project !== pid) {
      project = pid;
      state = null;
      undoTo = null;
      consentUndoTo = null;
      status.hidden = error.hidden = section.hidden = true;
    }
    return pid ? request(pid) : Promise.resolve(null);
  }

  function show(result: PromiseSettledResult<CommandTierState | null>) {
    const value = result.status === "fulfilled" ? result.value : null;
    state = value?.partition_id === project && value.exists ? value : null;
    if (result.status === "rejected") problem(error, result.reason);
    else error.hidden = true;
    paint();
  }

  return { read, show };
}
