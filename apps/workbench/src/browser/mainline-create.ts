import type { MainlineItemCreateRequest, MainlineItemResult } from "@molis-ai/molis-work-contracts/services/mainline";
import { createImeGuard } from "@molis-ai/molis-work-plugin-sdk/browser";
import { renderToggle } from "@molis-ai/molis-work-plugin-sdk/ui";
import { runBusy } from "./browser-utils.js";
import { escapeHtml as e, icon, renderButton, t, type MainlineSourceView } from "./mainline-ui.js";

interface CreateHost {
  create(body: MainlineItemCreateRequest): Promise<MainlineItemResult>;
  created(): Promise<void>;
  showToast(message: unknown, isError?: boolean): void;
}

/** The project menu's new-item row edits in place. Only the choices depend on the current plugins. */
export function mountSwitcherCreate(box: HTMLElement, host: CreateHost) {
  const title = e(t.text("workbench.mainline.new-item"));
  const nameLabel = e(t.text("workbench.mainline.new-item-placeholder"));
  box.innerHTML = `<button class="mw-menu__item" type="button" data-ml-create-open aria-label="${title}" title="${title}">${icon("plus")}<span>${title}</span></button>
    <form class="mw-input-group ml-create-form" aria-label="${title}" data-ml-create-form hidden>
      <input class="mw-input" type="text" data-mainline-create-input placeholder="${nameLabel}" aria-label="${nameLabel}" autocomplete="off">
      <button class="ml-icon-btn" type="button" data-ml-create-close aria-label="${e(t.text("common.control.close"))}">${icon("x")}</button>
      <div class="mw-toggle-group" role="group" aria-label="${e(t.text("workbench.mainline.item-type"))}" data-ml-create-types hidden></div>
      ${renderButton({ variant: "primary", size: "sm", label: t.text("workbench.mainline.create"), key: "↵", type: "submit", disabled: true, attrs: { "data-ml-create-submit": "" } })}
      <div role="status" data-ml-create-notice hidden></div>
    </form>`;

  const open = box.querySelector<HTMLButtonElement>("[data-ml-create-open]")!;
  const form = box.querySelector<HTMLFormElement>("[data-ml-create-form]")!;
  const input = form.querySelector<HTMLInputElement>("[data-mainline-create-input]")!;
  const types = form.querySelector<HTMLElement>("[data-ml-create-types]")!;
  const submit = form.querySelector<HTMLButtonElement>("[data-ml-create-submit]")!;
  const notice = form.querySelector<HTMLElement>("[data-ml-create-notice]")!;
  let available: readonly MainlineSourceView[] = [], selected: MainlineSourceView | undefined;
  let lastChoices = "", saving = false;
  let replaced: MainlineSourceView | undefined;
  let attempt: { kind: string; name: string; id: string } | undefined;

  const setOpen = (on: boolean, focus = true) => {
    open.ariaLabel = open.title = open.querySelector("span")!.textContent = t.text(input.value.trim() ? "workbench.mainline.resume-draft" : "workbench.mainline.new-item");
    open.hidden = on;
    form.hidden = !on;
    if (focus) (on ? input : open).focus();
    if (on) form.scrollIntoView({ block: "nearest" });
  };
  open.addEventListener("click", () => setOpen(true));
  form.querySelector("[data-ml-create-close]")!.addEventListener("click", () => setOpen(false));
  const ime = createImeGuard();
  ime.bind(input);
  form.addEventListener("keydown", event => {
    if (ime.isActive(event)) {
      event.stopPropagation();
      if (event.key === "Enter" && !event.isComposing) event.preventDefault();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
    }
  });

  const choose = (kind: string, previous?: MainlineSourceView) => {
    selected = available.find(source => source.kind === kind);
    replaced = previous;
    notice.hidden = !previous;
    notice.textContent = previous ? t.text("workbench.mainline.source-unavailable", { kind: previous.label }) : "";
    for (const button of types.querySelectorAll<HTMLButtonElement>("[data-ml-create-kind]")) {
      button.setAttribute("aria-pressed", String(button.dataset.mlCreateKind === kind));
    }
  };
  types.addEventListener("click", event => {
    const kind = (event.target as Element).closest<HTMLElement>("[data-ml-create-kind]")?.dataset.mlCreateKind;
    if (kind === undefined) return;
    choose(kind);
    input.focus();
  });

  const syncSubmit = () => { submit.disabled = saving || !input.value.trim(); };
  input.addEventListener("input", syncSubmit);
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const name = input.value.trim(), kind = selected?.kind ?? "";
    if (saving || ime.active() || !name) return;
    // An unchanged retry must ask the source for the same object.
    let body: MainlineItemCreateRequest = { name };
    if (kind) {
      if (attempt?.name !== name || attempt.kind !== kind) attempt = { kind, name, id: crypto.randomUUID() };
      body = { create_as: { kind, name }, request_id: attempt.id };
    }
    saving = true;
    try {
      await runBusy(submit, () => host.create(body));
      attempt = undefined;
      if (input.value.trim() === name && ((selected?.kind ?? "") === kind || replaced?.kind === kind)) {
        input.value = "";
        choose("");
        setOpen(false, form.contains(document.activeElement));
      }
      host.showToast(t.text("workbench.mainline.created-toast", { name }));
      await host.created();
    } catch (error) {
      host.showToast(error, true);
    } finally {
      saving = false;
      syncSubmit();
    }
  });

  return (sources: readonly MainlineSourceView[]) => {
    available = sources.filter(source => source.create);
    const option = (kind: string, label: string) => renderToggle({
      label, attrs: { "data-ml-create-kind": kind, title: t.text("workbench.mainline.create-as", { kind: label }) },
    });
    const choices = available.length ? option("", t.text("workbench.mainline.plain-item"))
      + available.map(source => option(source.kind, source.label)).join("") : "";
    if (choices === lastChoices) return;
    lastChoices = choices;
    types.innerHTML = choices;
    types.hidden = !choices;
    const kind = selected?.kind ?? "";
    if (selected && !available.some(source => source.kind === kind)) choose("", selected);
    else choose(kind, replaced);
  };
}
