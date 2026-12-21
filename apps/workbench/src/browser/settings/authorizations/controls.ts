import type {
  AgentDelegationNarrowInput,
  AuthorizationDetail,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import type { OwnedTextRef, TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { actionButton, element as el } from "../elements.js";
import { exactParameterView as exactView } from "../exact-parameters.js";
import { scopeViews } from "../scope.js";

export { el };
export const button = (label: string, onclick: () => void, variant = "secondary", size = "sm") => {
  const node = actionButton(label, variant, size);
  node.onclick = onclick;
  return node;
};
export const muted = (copy: string) => el("p", "mw-settings-section__note", copy);
export const problem = (node: HTMLElement, failure: unknown) => {
  molisWorkRequest.show(node, failure);
  node.hidden = false;
};

interface Grant {
  kind: string;
  project_id: string | null;
  every_space?: boolean;
  owner: string;
  status: string;
  source?: { kind: string } | null;
}

export const isUninstalled = (entry: Pick<Grant, "owner" | "status">) =>
  entry.owner === "uninstalled-plugin" || entry.status === "uninstalled";

export const scopeKindOf = (entry: Grant) => {
  if (entry.kind === "directory-grant") return entry.project_id ? "space" : entry.every_space ? "home" : "device";
  if (entry.project_id) return "space";
  if (["desktop-app", "computer", "browser", "local-directory"].includes(entry.owner)) return "device";
  return "home";
};

const isBlockedEntry = (entry: Grant) =>
  entry.status === "denied" ||
  entry.status === "blocked" ||
  ((entry.owner === "desktop-app" || entry.owner === "browser") && entry.status === "restricted");

export const originKindOf = (entry: Grant) => {
  if (isBlockedEntry(entry)) return "deny";
  if (entry.kind === "directory-grant") return "hand";
  if (entry.owner === "plugin" || entry.owner === "uninstalled-plugin") return "install";
  if (
    entry.source?.kind === "approval" ||
    ["work-delegation", "agent-review", "desktop-app", "command", "browser"].includes(entry.owner)
  )
    return "approve";
  return "hand";
};

export const groupKindOf = (entry: Grant) => {
  if (isBlockedEntry(entry)) return "deny";
  if (entry.kind === "directory-grant" || entry.owner === "local-directory" || entry.owner === "workspace") return "folders";
  if (entry.owner === "plugin" || entry.owner === "uninstalled-plugin") return "plugins";
  if (["work-delegation", "assistant-policy", "command", "assistant", "agent"].includes(entry.owner)) return "ai";
  if (["cross-space", "reference", "automation"].includes(entry.owner)) return "time";
  return "ext";
};

export const groupIconOf = (group: ReturnType<typeof groupKindOf>) =>
  ({ folders: "folder", ai: "zap", plugins: "package", ext: "link", time: "clock", deny: "blocked" })[group] || "lock";

export interface CommandTierState {
  readonly partition_id: string;
  readonly exists: boolean;
  readonly tier: "cautious" | "workspace-auto";
  readonly sandbox: boolean;
  readonly set_at: string | null;
}
type Tier = CommandTierState["tier"];
const TIER_HINT = {
  cautious: "workbench.authorization.command-tier-hint-cautious",
  "workspace-auto": "workbench.authorization.command-tier-hint-workspace",
};

export function commandTierView(
  part: (name: string) => HTMLElement,
  request: (project: string, tier?: Tier) => Promise<CommandTierState>,
) {
  const ui = globalThis.t.text;
  const section = part("tier"),
    row = part("tier-row"),
    toggle = part("tier-switch"),
    hint = part("tier-hint");
  const status = part("tier-status"),
    statusText = part("tier-status-text"),
    undo = part("tier-undo");
  const error = part("tier-error"),
    preview = part("tier-preview"),
    sandboxHint = part("tier-sandbox-hint"),
    set = part("tier-set");
  const choices = toggle.querySelectorAll<HTMLButtonElement>("[data-authorization-tier-choice]");
  let project: string | null = null;
  let state: CommandTierState | null = null;
  let undoTo: Tier | null = null;
  let saving = false;

  function paint() {
    section.hidden = !project || (!state && error.hidden);
    if (section.hidden) return;
    const on = state?.tier === "workspace-auto";
    const sandbox = state?.sandbox === true;
    const paused = on && !sandbox;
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
    hint.textContent = state ? ui(paused ? "workbench.authorization.command-tier-hint-paused" : TIER_HINT[state.tier]) : "";
    preview.hidden = on;
    sandboxHint.textContent = state
      ? ui(sandbox ? "workbench.authorization.command-tier-sandbox-present-hint" : "workbench.authorization.command-tier-sandbox-missing-hint")
      : "";
    set.hidden = !on || !state?.set_at;
    set.textContent =
      on && state?.set_at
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
      if (!undoing)
        statusText.textContent = ui(next.tier === "workspace-auto" ? "workbench.authorization.command-tier-on" : "workbench.authorization.command-tier-off");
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

  return {
    read(pid: string | null) {
      if (project !== pid) {
        project = pid;
        state = null;
        undoTo = null;
        status.hidden = error.hidden = section.hidden = true;
      }
      return pid ? request(pid) : Promise.resolve(null);
    },
    show(result: PromiseSettledResult<CommandTierState | null>) {
      const value = result.status === "fulfilled" ? result.value : null;
      state = value?.partition_id === project && value.exists ? value : null;
      if (result.status === "rejected") problem(error, result.reason);
      else error.hidden = true;
      paint();
    },
  };
}

export type Keep = NonNullable<AgentDelegationNarrowInput["keep"]>;

export function narrowView(
  detail: HTMLElement,
  saveNarrow: (current: AuthorizationDetail, keep: Keep) => Promise<void>,
) {
  const ui = globalThis.t.text;
  const word = (value: string | TextRef) => (typeof value === "string" ? value : globalThis.say.text(value as OwnedTextRef));
  const titleOf = (item: { title: string; title_text?: TextRef }) => (item.title_text ? word(item.title_text) : item.title);
  const { scopeList, targetId } = scopeViews(el);
  let reportFailure: ((failure: unknown) => void) | undefined;

  function paintNarrowDetail(current: AuthorizationDetail, feedback?: string) {
    const removed = new Set<string | number>();
    detail.hidden = false;
    detail.replaceChildren();
    const head = el("div", "up-detail-head");
    head.append(
      el("h2", "", current.title),
      button(ui("common.control.close"), () => {
        detail.hidden = true;
        detail.replaceChildren();
      }, "ghost", "sm"),
    );
    detail.append(head);
    const scope = el("div", "authorization-scope");
    const change = el("div", "authorization-actions");
    const edits = current.changes.includes("narrow");
    const allowed = (key: string | number) => !removed.has(key);
    let selection: (() => Keep) | undefined;
    let narrowBtn: HTMLButtonElement | undefined;
    const setAllowed = (key: string | number, on: boolean) => {
      if (on) removed.delete(key);
      else removed.add(key);
      if (narrowBtn) narrowBtn.disabled = !removed.size;
    };
    const check = (labelText: string, checked: boolean, update: (checked: boolean) => void) => {
      const label = el("label", "settings-check");
      label.append(el("input", "", "", { type: "checkbox", checked, disabled: !edits, onchange: (e) => update((e.currentTarget as HTMLInputElement).checked) }), labelText);
      return label;
    };
    if (current.candidates?.length) {
      const operationKey = (item: { scope_index: number }, index: number) => item.scope_index + ":" + index;
      const valueKey = (key: string, target: { key: string }, value: { id: string }) => JSON.stringify([key, target.key, value.id]);
      scope.append(
        scopeList(current.candidates, (item) => {
          const group = el("section", "authorization-candidate");
          group.append(el("h3", "", item.title));
          if (item.exact_parameters)
            group.append(exactView((tag) => document.createElement(tag), item.exact_parameters, ui("workbench.authorization.exact-parameters")));
          if (item.operations)
            group.append(
              scopeList(item.operations, (operation, index) => {
                const key = operationKey(item, index);
                const field = el("fieldset", "authorization-operation");
                const targets = el("fieldset", "authorization-targets", null, { disabled: !allowed(key) });
                field.append(
                  check(titleOf(operation), allowed(key), (on) => {
                    setAllowed(key, on);
                    targets.disabled = !on;
                  }),
                  targets,
                );
                targets.append(
                  scopeList(operation.targets, (target) => {
                    const options = el("fieldset", "authorization-targets");
                    options.append(
                      el("legend", "", titleOf(target)),
                      scopeList(target.values, (value) => {
                        const name = word(value.label);
                        if (target.values.length === 1) return value.id ? targetId(value.id, name) : muted(name);
                        const id = valueKey(key, target, value);
                        const row = el("div");
                        row.append(check(name, allowed(id), (on) => setAllowed(id, on)), targetId(value.id, ui("workbench.authorization.object-id")));
                        return row;
                      }),
                    );
                    return options;
                  }),
                );
                return field;
              }),
            );
          return group;
        }),
      );
      selection = () =>
        current.candidates!.flatMap((item) => {
          if (!item.operations) return allowed(item.scope_index) ? [{ scope_index: item.scope_index }] : [];
          const operations = item.operations.flatMap((operation, index) => {
            const key = operationKey(item, index);
            if (!allowed(key)) return [];
            const targets = operation.targets.map((target) => ({
              key: target.key,
              ids: target.values.filter((value) => allowed(valueKey(key, target, value))).map((value) => value.id),
            }));
            return targets.every((target) => target.ids.length) ? [{ row_index: index, targets }] : [];
          });
          return operations.length ? [{ scope_index: item.scope_index, operations }] : [];
        });
    }
    detail.append(scope);
    if (edits && selection) {
      narrowBtn = button(ui("workbench.authorization.narrow"), () => void saveNarrow(current, selection!()), "secondary", "sm");
      narrowBtn.disabled = !removed.size;
      change.append(narrowBtn);
    }
    const status = muted(feedback || "");
    status.setAttribute("role", "status");
    status.dataset.authorizationStatus = "";
    const err = el("p", "settings-form-error", "", { role: "alert", hidden: true });
    detail.append(change, status, err);
    reportFailure = (failure) => problem(err, failure);
  }

  return { paintNarrowDetail, report: (failure: unknown) => reportFailure?.(failure) };
}
