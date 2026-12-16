import type {
  AuthorizationDetail,
  AgentDelegationNarrowInput,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import type { TextRef, OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { el, button, muted, problem } from "./controls.js";
import { scopeViews } from "../scope.js";
import { exactParameterView as exactView } from "../exact-parameters.js";
export type Keep = NonNullable<AgentDelegationNarrowInput["keep"]>;

export function narrowView(
  detail: HTMLElement,
  saveNarrow: (current: AuthorizationDetail, keep: Keep) => Promise<void>,
) {
  const ui = globalThis.t.text;
  const word = (value: string | TextRef) =>
    typeof value === "string" ? value : globalThis.say.text(value as OwnedTextRef);
  const titleOf = (item: { title: string; title_text?: TextRef }) =>
    item.title_text ? word(item.title_text) : item.title;
  const { scopeList, targetId } = scopeViews(el);
  let reportFailure: ((failure: unknown) => void) | undefined;
  function paintNarrowDetail(current: AuthorizationDetail, feedback?: string) {
    const removed = new Set<string | number>();
    detail.hidden = false;
    detail.replaceChildren();
    const head = el("div", "up-detail-head");
    head.append(
      el("h2", "", current.title),
      button(
        ui("common.control.close"),
        () => {
          detail.hidden = true;
          detail.replaceChildren();
        },
        "ghost",
        "sm",
      ),
    );
    detail.append(head);
    const scope = el("div", "authorization-scope"),
      change = el("div", "authorization-actions");
    const edits = current.changes.includes("narrow");
    const allowed = (key: string | number) => !removed.has(key);
    let selection: (() => Keep) | undefined, narrowBtn: HTMLButtonElement | undefined;
    const setAllowed = (key: string | number, on: boolean) => {
      on ? removed.delete(key) : removed.add(key);
      if (narrowBtn) narrowBtn.disabled = !removed.size;
    };
    const check = (labelText: string, checked: boolean, update: (checked: boolean) => void) => {
      const label = el("label", "settings-check"),
        box = el("input", "", "", { type: "checkbox", checked, disabled: !edits, onchange: () => update(box.checked) });
      label.append(box, labelText);
      return label;
    };
    if (current.candidates?.length) {
      const operationKey = (item: { scope_index: number }, index: number) => item.scope_index + ":" + index;
      const valueKey = (key: string, target: { key: string }, value: { id: string }) =>
        JSON.stringify([key, target.key, value.id]);
      scope.append(
        scopeList(current.candidates, (item) => {
          const group = el("section", "authorization-candidate");
          group.append(el("h3", "", item.title));
          if (item.exact_parameters)
            group.append(
              exactView(
                (tag) => document.createElement(tag),
                item.exact_parameters,
                ui("workbench.authorization.exact-parameters"),
              ),
            );
          if (item.operations)
            group.append(
              scopeList(item.operations, (operation, index) => {
                const key = operationKey(item, index);
                const field = el("fieldset", "authorization-operation");
                const toggle = check(titleOf(operation), allowed(key), (on) => {
                  setAllowed(key, on);
                  targets.disabled = !on;
                });
                const targets = el("fieldset", "authorization-targets");
                targets.disabled = !allowed(key);
                field.append(toggle, targets);
                targets.append(
                  scopeList(operation.targets, (target) => {
                    const options = el("fieldset", "authorization-targets");
                    options.append(
                      el("legend", "", titleOf(target)),
                      scopeList(target.values, (value) => {
                        const name = word(value.label);
                        if (target.values.length === 1) return value.id ? targetId(value.id, name) : muted(name);
                        const id = valueKey(key, target, value),
                          row = el("div");
                        row.append(
                          check(name, allowed(id), (on) => setAllowed(id, on)),
                          targetId(value.id, ui("workbench.authorization.object-id")),
                        );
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
      narrowBtn = button(
        ui("workbench.authorization.narrow"),
        () => void saveNarrow(current, selection!()),
        "secondary",
        "sm",
      );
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
