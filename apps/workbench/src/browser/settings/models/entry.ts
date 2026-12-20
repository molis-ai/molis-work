import type { UiRequestFailure } from "@molis-ai/molis-work-contracts/platform/ui";
import { updateConnectionProgress, type ConnectionProgressState } from "../../service-connection-item.js";
import type { ModelOptions } from "../page.js";
import { clearPrice, discardReference } from "./price.js";
import { modelFields } from "./fields.js";
import { bindFallback } from "./fallback.js";

type Control = HTMLButtonElement | HTMLInputElement | HTMLSelectElement;
interface ReleasedKey {
  connection_id: string;
  revision: string;
}
interface SavedProvider {
  checked: boolean;
  first_model_ready?: boolean;
  health?: { status: string };
  released_key?: ReleasedKey;
}
const bound = new WeakSet<HTMLElement>();
export function mount(root: HTMLElement, options: ModelOptions, otherTabs: BroadcastChannel | null) {
  if (bound.has(root)) return;
  bound.add(root);
  const { find, noKey, canPrice, credential, snapshotProvider, invalidField } = modelFields(root);
  const showPrices = () => {
    const hidden = !canPrice();
    for (const editor of root.querySelectorAll<HTMLElement>("[data-model-price]")) editor.hidden = hidden;
  };
  showPrices();
  let busy = false;
  let dirty = false;
  const status = (text: string, failed?: boolean, undo?: () => Promise<void>) => {
    const line = find("[data-model-status]");
    line.replaceChildren();
    line.append(document.createTextNode(text));
    if (undo) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "mw-btn mw-btn--ghost mw-btn--sm";
      btn.dataset.modelUndoRemove = "";
      btn.textContent = globalThis.t.text("common.control.undo");
      btn.addEventListener("click", () => {
        void undo();
      });
      line.append(document.createTextNode(" "), btn);
    }
    line.toggleAttribute("data-failed", Boolean(failed));
    line.setAttribute("aria-live", failed ? "assertive" : "polite");
    if (failed) line.scrollIntoView({ block: "nearest" });
  };
  const showFailure = (error: unknown) => {
    status("", true);
    molisWorkRequest.show(find("[data-model-status]"), error, globalThis.t.text("workbench.settings-models.operation-failed-input-preserved"));
  };
  // A refused key is said under its own field (§13.1), and goes once the person changes it.
  let edits = 0,
    recheck: ReturnType<typeof setTimeout> | undefined;
  const keyControl = () => {
    const field = find<HTMLElement>("[data-model-key-field]");
    return field && !field.hidden
      ? find<HTMLInputElement>("[data-model-api-key]")
      : find<HTMLSelectElement>("[data-model-connection]");
  };
  const clearRefusal = () => {
    root.querySelectorAll<HTMLElement>("[data-model-key-error]").forEach((node) => node.remove());
    root.querySelectorAll<HTMLElement>("[aria-invalid]").forEach((node) => node.removeAttribute("aria-invalid"));
  };
  const progress = (at: number, state: ConnectionProgressState) => {
    const node = find("[data-connection-progress]");
    if (!node) return;
    // Direct save skips the connection check, including when validating or saving fails.
    if (state === "running") find("[data-model-check-progress]").hidden = false;
    updateConnectionProgress(node, { at, state });
  };
  const markEdited = () => {
    edits += 1;
    dirty = true;
    // A retry and its progress describe the submitted values, never the draft after another edit.
    if (recheck !== undefined) {
      clearTimeout(recheck);
      recheck = undefined;
    }
    for (const node of root.querySelectorAll<HTMLElement>("[data-model-limited], [data-model-check-progress]")) node.hidden = true;
  };
  const showOptions = (row: HTMLElement, open: boolean) => {
    row.querySelector<HTMLElement>(".model-options")!.hidden = !open;
    row.querySelector("[data-model-options-toggle]")!.setAttribute("aria-expanded", String(open));
  };
  root.addEventListener("input", (event) => {
    const target = event.target as HTMLInputElement;
    // The backup model saves on its own (below): it is not part of the provider form.
    if (target.closest?.("[data-model-fallback]")) return;
    // Filtering the fetched list changes nothing on the form.
    if (target.closest?.("[data-model-picker]")) {
      const words = target.value.trim().toLowerCase();
      picks().forEach((o) => {
        o.hidden = Boolean(words) && !o.textContent!.toLowerCase().includes(words);
      });
      return;
    }
    if (target.matches?.("[data-model-api-key], [data-model-connection]")) clearRefusal();
    if (target.matches("[data-model-id]")) discardReference(target.closest<HTMLElement>("[data-model-row]")!);
    if (target.matches("[data-model-api-format], [data-model-base-url]")) discardReference(root);
    target.closest("[data-model-price]")?.querySelector("[data-price-reference]")?.remove();
    markEdited();
    status(globalThis.t.text("workbench.settings-models.unsaved-changes"));
  });
  const picks = () => [...root.querySelectorAll<HTMLButtonElement>("[data-model-pick]")];
  const ids = () => [...root.querySelectorAll<HTMLInputElement>("[data-model-rows] [data-model-id]")];
  const focusDraft = () => {
    // Address and format are folded away when already supplied by the template.
    const first = find<HTMLInputElement>(".model-form :is([data-model-name], [data-model-base-url]):not(.model-advanced *)");
    (first ?? (noKey() ? ids()[0] ?? find("[data-model-add]") : keyControl()))?.focus();
    if (first?.matches("[data-model-name]")) first.select();
  };
  const focusProvider = (id: string) => {
    const rows = [...root.querySelectorAll<HTMLButtonElement>("[data-model-provider]")];
    (rows.find((row) => row.dataset.modelProvider === id) ?? rows[0] ?? find("[data-model-template]"))?.focus();
  };
  // Keep the very same form while looking at other providers. Never serialize an unfinished key to restore it.
  const choose = (show: boolean) => {
    root.querySelectorAll<HTMLElement>("[data-model-selection]").forEach((node) => { node.hidden = !show; });
    root.querySelectorAll<HTMLElement>("[data-model-main]").forEach((node) => { node.hidden = show; });
    if (show) {
      const selected = find('[data-model-template][aria-pressed="true"]');
      const manual = find("[data-model-add-provider]");
      (selected ?? (find("[data-model-draft]") ? manual : find("[data-model-template]") ?? manual))?.focus();
    } else if (find("[data-model-draft]")) focusDraft();
    else find("[data-model-choose]")?.focus();
  };
  const markListed = () => {
    const listed = ids().map((input) => input.value.trim());
    picks().forEach((o) => o.setAttribute("aria-selected", String(listed.includes(o.dataset.modelPick!))));
  };
  const pick = (id: string) => {
    if (ids().some((input) => input.value.trim() === id))
      return status(globalThis.t.text("workbench.settings-models.model-already-list", { model: id }));
    let input = ids().find((field) => !field.value.trim());
    if (!input) {
      find("[data-model-rows]").append(find<HTMLTemplateElement>("[data-model-row-template]").content.cloneNode(true));
      input = ids().at(-1)!;
    }
    input.value = id;
    showPrices();
    markEdited();
    markListed();
    status(globalThis.t.text("workbench.settings-models.added-model-save-use", { model: id }));
  };
  root.addEventListener("keydown", (event) => {
    const target = event.target as Element;
    if (event.isComposing || event.keyCode === 229) return;
    const first = target.matches?.("[data-model-picker] input") && picks().find((o) => !o.hidden);
    // The save button shows ↵: Enter in one of the form's text fields saves, as it says.
    if (
      !first &&
      event.key === "Enter" &&
      target.matches?.("[data-model-detail] input:not([type=checkbox]):not([role=combobox])")
    ) {
      event.preventDefault();
      find("[data-model-save]")?.click();
      return;
    }
    if (!first || !["ArrowDown", "Enter"].includes(event.key)) return;
    event.preventDefault();
    if (event.key === "Enter") pick(first.dataset.modelPick!);
    else first.focus();
  });
  const refresh = async (query = "") => {
    clearTimeout(recheck);
    recheck = undefined;
    edits += 1;
    const doc = new DOMParser().parseFromString(
      await molisWorkRequest<string>("/settings/models" + query, {
        as: "text",
        fallback: globalThis.t.text("workbench.settings-models.cannot-load-model-settings"),
      }),
      "text/html",
    );
    const replacement = doc.querySelector<HTMLElement>("[data-model-settings]");
    if (!replacement) throw new Error(globalThis.t.text("workbench.settings-models.model-settings-page-incomplete"));
    clearTimeout(recheck);
    recheck = undefined;
    edits += 1;
    root.replaceChildren(...replacement.childNodes);
    showPrices();
    bindFallback(root);
    dirty = false;
  };
  const mutate = <T>(path: string, body: unknown, method: "POST" | "DELETE" = "POST") =>
    molisWorkRequest<T>("/api/settings/models/" + path, {
      method,
      body,
      fallback: globalThis.t.text("workbench.settings-models.model-settings-operation-failed"),
    });
  // A key the save or removal left with no model using it: it stays in Connectors until the person removes it.
  const released = (key?: ReleasedKey) => {
    const box = find("[data-model-released]");
    if (!box || !key) return;
    box.dataset.connection = key.connection_id;
    box.dataset.revision = key.revision;
    box.hidden = false;
    box.querySelector("p")!.textContent = globalThis.t.text(
      "workbench.settings-models.previous-key-no-longer-used-any-model-still",
    );
  };
  // A save the check refused: nothing was written, and a saved provider keeps working on what it had (§13.1). A refused key is
  // said under its field; a rate limit says it is the service's and checks again by itself in a minute unless the form changed.
  const refused = (failure: unknown) => {
    const error = failure as Partial<UiRequestFailure>;
    const name = find<HTMLInputElement>("[data-model-name]")?.value || "",
      kept = find("[data-model-detail]")?.hasAttribute("data-model-saved");
    const unsaved = kept
      ? globalThis.t.text("workbench.settings-models.nothing-was-saved-current-setup-keeps-working")
      : globalThis.t.text("workbench.settings-models.not-saved-yet-what-typed-still-here");
    if (error?.code === "model_provider.key_rejected") {
      progress(0, "failed");
      // A saved provider is replacing its key only when a new one was typed or another saved connection chosen; otherwise the
      // key refused is the one it uses now, and "the old one keeps working" would be untrue. "Use a new key" with the field left
      // empty chooses no connection (an empty value), so it sends nothing new.
      const select = find<HTMLSelectElement>("[data-model-connection]"),
        typed = find<HTMLInputElement>("[data-model-key-field]:not([hidden]) [data-model-api-key]")?.value.trim();
      const replacing =
        !kept ||
        Boolean(typed) ||
        Boolean(
          select?.value &&
            select.value !== (select.querySelector<HTMLOptionElement>("option[selected]")! ?? select.options[0])?.value,
        );
      const control = keyControl(),
        note = document.createElement("p");
      note.className = "mw-field__error";
      note.setAttribute("role", "alert");
      note.dataset.modelKeyError = "";
      note.textContent = !kept
        ? globalThis.t.text("workbench.settings-models.name-refused-key-may-have-expired-been-copied", { name })
        : replacing
          ? globalThis.t.text("workbench.settings-models.name-refused-new-key-current-key-keeps-working", { name })
          : globalThis.t.text("workbench.settings-models.name-refused-key-uses-now-may-have-expired", { name });
      control?.setAttribute("aria-invalid", "true");
      control?.closest<HTMLElement>(".model-field")?.append(note);
      setTimeout(() => control?.focus()); // after the form is unlocked
      return status(replacing ? unsaved : globalThis.t.text("workbench.settings-models.nothing-was-saved"), true);
    }
    if (error?.code === "model_provider.rate_limited") {
      progress(1, "hold");
      clearTimeout(recheck);
      const box = find("[data-model-limited]"),
        seen = edits,
        wait = 60000,
        providerId = find("[data-model-detail]")?.dataset.modelDetail;
      const time = globalThis.t.text("common.generated.formatted", {
        value: { kind: "date", at: new Date(Date.now() + wait).toISOString(), style: "time" },
      });
      // What was kept is said once, on the status line.
      box.querySelector("p")!.textContent = globalThis.t.text(
        "workbench.settings-models.services-side-not-something-typed-wrong-checks-again",
        { minutes: 1, time },
      );
      box.hidden = false;
      recheck = setTimeout(() => {
        if (
          root.isConnected &&
          box.isConnected &&
          !box.closest("[hidden]") &&
          edits === seen &&
          find("[data-model-detail]")?.dataset.modelDetail === providerId
        )
          find("[data-model-recheck]")?.click();
      }, wait);
      return status(unsaved, true);
    }
    progress(1, "failed");
    showFailure(error);
  };
  const expectedConnectionUpdatedAt = (detail: HTMLElement): string | undefined => {
    if (noKey()) return undefined;
    const cred = credential();
    if ("api_key" in cred && cred.api_key) return undefined;
    const select = find<HTMLSelectElement>("[data-model-connection]");
    if (select?.value) return select.selectedOptions[0]?.dataset.connectionUpdated || undefined;
    return detail.dataset.modelConnectionUpdated || undefined;
  };
  root.addEventListener("click", async (event) => {
    const button = (event.target as Element).closest("button");
    if (!button || !root.contains(button) || busy) return;
    const detail = find("[data-model-detail]");
    const provider = detail?.dataset.modelDetail!;
    const query = provider ? "?provider=" + encodeURIComponent(provider) : "";
    let locked: Control[] = [];
    const begin = () => {
      busy = true;
      root.setAttribute("aria-busy", "true");
      locked = [...root.querySelectorAll<Control>("button,input,select")].filter((control) => !control.disabled);
      locked.forEach((control) => {
        control.disabled = true;
      });
    };
    try {
      if (button.matches("[data-price-clear]")) {
        const editor = button.closest<HTMLElement>("[data-model-price]")!;
        clearPrice(editor);
        editor.querySelector("input")!.dispatchEvent(new Event("input", { bubbles: true }));
        return;
      }
      if (button.matches("[data-model-choose]")) return choose(true);
      if (button.matches("[data-model-resume]")) return choose(false);
      if (detail?.hasAttribute("data-model-draft") &&
          (button.matches('[data-model-template][aria-pressed="true"]') ||
            (button.matches("[data-model-add-provider]") && !find('[data-model-template][aria-pressed="true"]')))) {
        return choose(false);
      }
      if (button.matches("[data-model-options-toggle]")) {
        showOptions(button.closest<HTMLElement>("[data-model-row]")!, button.getAttribute("aria-expanded") !== "true");
        return;
      }
      if (button.matches("[data-model-add]")) {
        find("[data-model-rows]").append(find<HTMLTemplateElement>("[data-model-row-template]").content.cloneNode(true));
        showPrices();
        ids().at(-1)?.focus();
        markEdited();
        return;
      }
      if (button.matches("[data-model-remove]")) {
        const row = button.closest<HTMLElement>("[data-model-row]")!;
        const neighbour = row.nextElementSibling ?? row.previousElementSibling;
        row.remove();
        (neighbour?.querySelector<HTMLInputElement>("[data-model-id]") ?? find("[data-model-add]")).focus();
        markEdited();
        markListed();
        return;
      }
      if (button.matches("[data-model-pick]")) {
        pick(button.dataset.modelPick!);
        return;
      }
      if (button.matches("[data-model-fetch]")) {
        begin();
        status(globalThis.t.text("workbench.settings-models.asking-service-its-models"));
        const { models = [] } = await mutate<{ models?: { model_id: string; display_name?: string }[] }>(
          encodeURIComponent(provider) + "/models",
          {
            base_url: find<HTMLInputElement>("[data-model-base-url]").value,
            api_format: find<HTMLSelectElement>("[data-model-api-format]").value,
            auth_mode: noKey() ? "none" : "key",
            ...credential(),
          },
        );
        const picker = find("[data-model-picker]"),
          input = picker.querySelector("input")!;
        picker.querySelector<HTMLElement>("[role=listbox]")!.replaceChildren(
          ...models.map((model) => {
            const option = document.createElement("button");
            option.type = "button";
            option.setAttribute("role", "option");
            option.dataset.modelPick = option.textContent = model.model_id;
            if (model.display_name) {
              const name = document.createElement("span");
              name.className = "model-picker-name";
              name.textContent = model.display_name;
              option.append(name);
            }
            return option;
          }),
        );
        picker.hidden = false;
        input.value = "";
        input.setAttribute("aria-expanded", String(models.length > 0));
        markListed();
        status(
          models.length
            ? globalThis.t.text("workbench.settings-models.service-offers-count-count-pick-one-add", { count: models.length })
            : globalThis.t.text("workbench.settings-models.service-listed-no-models-type-model-name-instead"),
        );
        if (models.length) setTimeout(() => input.focus());
        return;
      }
      if (button.matches("[data-model-provider-remove]")) {
        const removedId = provider;
        const restore = JSON.parse(detail.dataset.modelRestore!) as Record<string, unknown>;
        begin();
        const result = await mutate<{ released_key?: ReleasedKey }>(encodeURIComponent(removedId), {
          expected_updated_at: detail.dataset.modelUpdated,
        }, "DELETE");
        if (result.released_key?.connection_id) restore.connection_id = result.released_key.connection_id;
        const restoreConnectionUpdatedAt = result.released_key?.revision || (restore.connection_id ? detail.dataset.modelConnectionUpdated : "");
        if (restoreConnectionUpdatedAt) restore.expected_connection_updated_at = restoreConnectionUpdatedAt;
        await refresh();
        status(globalThis.t.text("workbench.settings-models.provider-removed"), false, async () => {
          begin();
          try {
            // Restore the saved snapshot only while the removed provider is still absent.
            await mutate(encodeURIComponent(removedId), { ...restore, expected_updated_at: null });
            await refresh("?provider=" + encodeURIComponent(removedId));
            status(globalThis.t.text("workbench.settings-models.saved-next-run-test-model-verify-its-response"));
          } catch (error) {
            showFailure(error);
          } finally {
            busy = false;
            root.removeAttribute("aria-busy");
            locked.forEach((control) => {
              if (control.isConnected) control.disabled = false;
            });
          }
        });
        released(result.released_key);
      } else if (button.matches("[data-model-save], [data-model-recheck], [data-model-save-check]")) {
        // Direct save is the primary path (D-16); explicit check-and-save verifies the connection before writing.
        const checking = button.matches("[data-model-save-check], [data-model-recheck]");
        const wrong = invalidField();
        if (wrong) {
          status(wrong[1], true);
          showOptions(wrong[0].closest<HTMLElement>("[data-model-row]")!, true);
          wrong[0].focus();
          return;
        }
        clearTimeout(recheck);
        clearRefusal();
        find("[data-model-limited]").hidden = true;
        begin();
        status(
          globalThis.t.text(
            checking ? "workbench.settings-models.checking-connection-then-saving" : "workbench.settings-models.saving",
          ),
        );
        if (checking) progress(1, "running");
        else if (detail.hasAttribute("data-model-draft")) find("[data-model-check-progress]").hidden = true;
        const expectedConnection = expectedConnectionUpdatedAt(detail);
        const saved = await mutate<SavedProvider>(encodeURIComponent(provider), {
          ...snapshotProvider(),
          expected_updated_at: detail.dataset.modelUpdated || undefined,
          ...(expectedConnection ? { expected_connection_updated_at: expectedConnection } : {}),
          check_connection: checking,
        });
        dirty = false;
        const adding = detail.hasAttribute("data-model-draft");
        await refresh(adding ? "" : query);
        if (adding) focusProvider(provider);
        status(
          globalThis.t.text(
            saved.checked
              ? "workbench.settings-models.connection-check-passed-saved-applies-next-run"
              : "workbench.settings-models.saved-next-run-test-model-verify-its-response",
          ),
        );
        released(saved.released_key);
        if (saved.first_model_ready) otherTabs?.postMessage("ready");
        await options.saved?.({ first: Boolean(saved.first_model_ready), ready: saved.health?.status === "ready" });
      } else if (button.matches("[data-model-test]")) {
        if (dirty || detail.hasAttribute("data-model-draft")) {
          status(globalThis.t.text("workbench.settings-models.save-configuration-before-testing-model"));
          return;
        }
        begin();
        status(globalThis.t.text("workbench.settings-models.waiting-model"));
        const result = await mutate<{ model_id: string; message: string }>(encodeURIComponent(provider) + "/test", {
          model_id: button.closest<HTMLElement>("[data-model-row]")!.querySelector<HTMLInputElement>("[data-model-id]")!.value,
        });
        status(globalThis.t.text("workbench.settings-models.test-result", { model: result.model_id, message: result.message }));
      } else if (button.matches("[data-model-released-keep]")) {
        find("[data-model-released]").hidden = true;
        status(globalThis.t.text("workbench.settings-models.old-key-kept-can-remove-connectors"));
      } else if (button.matches("[data-model-released-remove]")) {
        begin();
        const box = find("[data-model-released]");
        await molisWorkRequest("/api/settings/connectors/connections/" + encodeURIComponent(box.dataset.connection!) + "/manage", {
          method: "POST",
          body: { action: "remove", expected_revision: box.dataset.revision },
          fallback: globalThis.t.text("workbench.settings-models.could-not-remove-old-key-remove-connectors"),
        });
        // Only the list of keys changes; what is being edited stays.
        root.querySelectorAll<HTMLOptionElement>("[data-model-connection] option").forEach((option) => {
          if (option.value === box.dataset.connection) option.remove();
        });
        box.hidden = true;
        status(globalThis.t.text("workbench.settings-models.old-key-removed"));
      } else if (
        button.matches(
          "[data-model-provider], [data-model-add-provider], [data-model-template], [data-model-refresh], [data-model-discard], [data-model-back]",
        )
      ) {
        if (dirty && !button.matches("[data-model-discard]")) {
          if (detail?.hasAttribute("data-model-draft")) choose(false);
          status(globalThis.t.text("workbench.settings-models.save-discard-changes-before-switching"), true);
          return;
        }
        begin();
        let next = "";
        if (button.matches("[data-model-add-provider]")) next = "?new=1";
        else if (button.dataset.modelTemplate) next = "?new=1&template=" + encodeURIComponent(button.dataset.modelTemplate);
        else if (button.dataset.modelProvider) next = "?provider=" + encodeURIComponent(button.dataset.modelProvider);
        else if (button.matches("[data-model-discard]") && !detail.hasAttribute("data-model-draft")) next = query;
        await refresh(next);
        if (find("[data-model-draft]")) focusDraft();
        else if (find("[data-model-detail]")) find("[data-model-back]")?.focus();
        else focusProvider(provider);
      }
    } catch (error) {
      if (button.matches("[data-model-save], [data-model-recheck], [data-model-save-check]")) refused(error);
      else showFailure(error);
    } finally {
      busy = false;
      root.removeAttribute("aria-busy");
      locked.forEach((control) => {
        if (control.isConnected) control.disabled = false;
      });
    }
  });
  const syncKeyField = () => {
    const field = find<HTMLElement>("[data-model-key-field]");
    const selected = find<HTMLSelectElement>("[data-model-connection]")?.value;
    if (field) field.hidden = Boolean(selected);
  };
  syncKeyField();
  root.addEventListener("change", (event) => {
    const target = event.target as HTMLInputElement;
    if (target.matches("[data-model-connection]")) syncKeyField();
    if (target.matches("[data-model-thinking]")) {
      const field = find("[data-model-thinking-budget-field]");
      if (field) field.hidden = target.value !== "budget";
    }
    if (target.matches("[data-model-no-key]")) {
      showPrices();
      const area = find("[data-model-key-area]");
      if (area) area.hidden = target.checked;
      const steps = find("[data-connection-progress]");
      if (steps) {
        steps.dataset.steps = JSON.stringify([
          globalThis.t.text(target.checked ? "workbench.settings-models.model-id" : "workbench.settings-models.enter-key"),
          globalThis.t.text(target.checked ? "workbench.settings-models.check-service" : "workbench.settings-models.check-key"),
          globalThis.t.text("workbench.settings-models.ready"),
        ]);
        updateConnectionProgress(steps, { at: 0, state: "running" });
      }
      clearRefusal();
    }
    if (!target.matches("[data-model-api-format]")) return;
    showPrices();
    const required = find<HTMLOptionElement>("[data-model-prompt-cache] option[value=required]");
    if (required) required.disabled = target.value !== "anthropic-messages";
    if (required?.disabled && required.selected) find<HTMLSelectElement>("[data-model-prompt-cache]").value = "off";
  });
  bindFallback(root);
  const onBeforeUnload = (event: BeforeUnloadEvent) => {
    if (!root.isConnected) {
      window.removeEventListener("beforeunload", onBeforeUnload);
      return;
    }
    if (dirty) {
      event.preventDefault();
      event.returnValue = "";
    }
  };
  window.addEventListener("beforeunload", onBeforeUnload);
}
