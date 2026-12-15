import { problem } from "./controls.js";

export interface CommandTierState {
  readonly partition_id: string;
  readonly exists: boolean;
  readonly tier: "cautious" | "workspace-auto";
  readonly sandbox: boolean;
  readonly set_at: string | null;
}
type Tier = CommandTierState["tier"];
const HINT = {
  cautious: "workbench.authorization.command-tier-hint-cautious",
  "workspace-auto": "workbench.authorization.command-tier-hint-workspace",
};

export function commandTierView(
  part: (name: string) => HTMLElement,
  request: (project: string, tier?: Tier) => Promise<CommandTierState>,
) {
  const ui = globalThis.t.text;
  const section = part("tier"), row = part("tier-row"), toggle = part("tier-switch"), hint = part("tier-hint");
  const status = part("tier-status"), statusText = part("tier-status-text"), undo = part("tier-undo");
  const error = part("tier-error"), preview = part("tier-preview"), sandboxHint = part("tier-sandbox-hint"), set = part("tier-set");
  const choices = toggle.querySelectorAll<HTMLButtonElement>("[data-authorization-tier-choice]");
  let project: string | null = null;
  let state: CommandTierState | null = null;
  let undoTo: Tier | null = null;
  let saving = false;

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
    hint.textContent = state ? ui(paused ? "workbench.authorization.command-tier-hint-paused" : HINT[state.tier]) : "";
    preview.hidden = on;
    sandboxHint.textContent = state
      ? ui(sandbox ? "workbench.authorization.command-tier-sandbox-present-hint" : "workbench.authorization.command-tier-sandbox-missing-hint")
      : "";
    set.hidden = !on || !state?.set_at;
    set.textContent = on && state?.set_at
      ? ui("workbench.authorization.command-tier-set", { time: { kind: "date", at: state.set_at, style: "datetime" } })
      : "";
  }

  async function save(tier: Tier, undoing: boolean) {
    if (!state || saving) return;
    const { partition_id: pid, tier: before } = state;
    saving = true;
    error.hidden = true;
    paint();
    try {
      const next = await request(pid, tier);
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

  function read(pid: string | null) {
    if (project !== pid) {
      project = pid;
      state = null;
      undoTo = null;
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
