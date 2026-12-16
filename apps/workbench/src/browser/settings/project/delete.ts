import type { UiRequestFailure } from "@molis-ai/molis-work-contracts/platform/ui";
import type { SettingsContainer } from "../elements.js";
export const bindDelete = (scope: SettingsContainer) => {
  (scope || document).querySelectorAll<HTMLDialogElement>("[data-project-delete-dialog]").forEach((dialog) => {
    if (dialog.dataset.bound === "1") return;
    dialog.dataset.bound = "1";
    const root = dialog.closest("[data-project-pane], .project-settings-page") || scope || document;
    const form = dialog.querySelector("form")!;
    const confirmation = form.elements.namedItem("delete_confirmed") as HTMLInputElement;
    const confirmRow = dialog.querySelector<HTMLElement>("[data-project-delete-confirm]")!;
    const submit = form.querySelector<HTMLButtonElement>("button[type=submit]")!;
    const error = dialog.querySelector<HTMLElement>("[data-project-delete-error]")!;
    const cancel = dialog.querySelector<HTMLButtonElement>("[data-project-delete-cancel]")!;
    const names = dialog.querySelector("[data-project-delete-scope] span")!;
    const description = dialog.querySelector(".runtime-plan-body > p[id]")!;
    // The default location's question (A3): its two option cards are the confirmation, so the checkbox goes while it shows.
    const question = dialog.querySelector<HTMLElement>("[data-project-delete-output]")!;
    const options = [...question.querySelectorAll<HTMLButtonElement>("[data-ix-option]")];
    const busyNotice = dialog.querySelector<HTMLElement>("[data-project-delete-busy]")!;
    const title = dialog.querySelector("header h2")!;
    const formBody = dialog.querySelector<HTMLElement>(".runtime-plan-body:not([data-project-delete-kept])")!;
    const kept = dialog.querySelector<HTMLElement>("[data-project-delete-kept]")!;
    const actions = dialog.querySelector<HTMLElement>("[data-project-delete-actions]")!;
    const done = dialog.querySelector<HTMLElement>("[data-project-delete-done]")!;
    let busy = false;
    let cleanupPending = false;
    // The last answer was lost on the way (the deletion may have started): the next try sends the same key and the same choice.
    let unsure = false;
    let deletionKey: string | null = null;
    let asks = false;
    let choice: string | null = null,
      scopeTurn = 0;
    // Once the deletion may have started the choice is fixed: another choice under the same key is refused.
    const locked = () => cleanupPending || unsure;
    const ready = () => !busy && (cleanupPending || (asks ? choice !== null : confirmation.checked));
    const label = () =>
      cleanupPending
        ? globalThis.t.text("workbench.project-settings.retry-cleanup")
        : asks && choice === "delete"
          ? globalThis.t.text("workbench.project-settings.delete-project-files")
          : asks && choice === "keep"
            ? globalThis.t.text("workbench.project-settings.delete-project")
            : globalThis.t.text("workbench.project-settings.confirm-project-deletion");
    const paintWords = () => {
      const summary = asks
        ? globalThis.t.text("workbench.project-settings.delete-project-data")
        : globalThis.t.text("workbench.project-settings-folds.delete-project-data");
      const action = busy ? globalThis.t.text("workbench.project-settings.deleting") : label();
      if (description.textContent !== summary) description.textContent = summary;
      if (submit.textContent !== action) submit.textContent = action;
    };
    const paint = () => {
      question.hidden = !asks;
      confirmRow.hidden = asks;
      options.forEach((option) => {
        const on = option.dataset.ixOption === choice;
        option.setAttribute("aria-checked", on ? "true" : "false");
        option.tabIndex = on || (choice === null && option === options[0]) ? 0 : -1;
        option.disabled = busy || locked();
      });
      confirmation.disabled = busy || locked();
      keepInstead.disabled = busy || locked();
      // Cleaning up what is left is the one way on, so the way around a busy refusal goes.
      if (cleanupPending) busyNotice.hidden = true;
      submit.disabled = !ready();
      paintWords();
    };
    const choose = (value: string, focus: boolean) => {
      if (busy || locked()) return;
      choice = value;
      busyNotice.hidden = true;
      paint();
      if (focus) options.find((option) => option.dataset.ixOption === value)?.focus();
    };
    options.forEach((option, index) => {
      option.addEventListener("click", () => choose(option.dataset.ixOption!, false));
      option.addEventListener("keydown", (event) => {
        const step =
          event.key === "ArrowDown" || event.key === "ArrowRight"
            ? 1
            : event.key === "ArrowUp" || event.key === "ArrowLeft"
              ? -1
              : 0;
        if (!step) return;
        event.preventDefault();
        choose(options[(index + step + options.length) % options.length].dataset.ixOption!, true);
      });
    });
    const keepInstead = dialog.querySelector<HTMLButtonElement>("[data-project-delete-keep-instead]")!;
    keepInstead.addEventListener("click", () => choose("keep", true));
    const loadScope = () => {
      const turn = ++scopeTurn,
        language = document.documentElement.dataset.uiLanguageTag;
      return molisWorkRequest<{ owners: { label: string }[]; default_output: string }>(
        "/api/settings/projects/" + encodeURIComponent(form.dataset.projectDelete!) + "/delete-scope",
      )
        .then((result) => {
          if (turn !== scopeTurn || !dialog.open || !dialog.isConnected) return;
          if (document.documentElement.dataset.uiLanguageTag === language)
            names.textContent = globalThis.format.list.text(result.owners.map((owner) => owner.label));
          // Only this initial output check sets the question. Preparing language HTML never checks it or changes the choice.
          if (!deletionKey) {
            asks = result.default_output === "has_files";
            paint();
          }
        })
        .catch(() => null);
    };
    const showKept = (path: string) => {
      title.textContent = globalThis.t.text("workbench.project-settings.project-deleted");
      formBody.hidden = actions.hidden = true;
      kept.hidden = done.hidden = false;
      kept.querySelector<HTMLElement>("[data-project-delete-kept-path]")!.textContent = path;
      const note = kept.querySelector<HTMLElement>("[data-project-delete-kept-note]")!;
      if (!asks)
        note.textContent =
          globalThis.t.text("workbench.project-settings.had-files-so-they-were-left-alone") + note.textContent;
      busy = true;
      requestAnimationFrame(() => done.querySelector("a")?.focus({ preventScroll: true }));
    };
    kept.querySelector<HTMLElement>("[data-project-delete-copy]")!.addEventListener("click", async (event) => {
      const path = kept.querySelector<HTMLElement>("[data-project-delete-kept-path]")!.textContent!;
      const button = event.currentTarget as HTMLButtonElement;
      if (window.molisCopy) {
        await window.molisCopy(button, () => path, {
          done: globalThis.t.text("workbench.project-settings.copied"),
          failed: globalThis.t.text("workbench.project-settings.couldn-t-copy"),
        });
        return;
      }
      try {
        await navigator.clipboard.writeText(path);
      } catch (caught) {
        molisWorkRequest.show(error, caught);
      }
    });
    done.querySelector("a")!.addEventListener("click", (event) => {
      event.preventDefault();
      location.assign(form.dataset.projectDirectoryHref!);
    });
    root.querySelector<HTMLElement>("[data-project-delete-open]")!?.addEventListener("click", () => {
      if (!deletionKey) {
        confirmation.checked = false;
        choice = null;
        asks = false;
        error.hidden = busyNotice.hidden = true;
        title.textContent = globalThis.t.text("workbench.project-settings-folds.delete-project");
      }
      paint();
      dialog.showModal();
      void loadScope();
    });
    cancel.addEventListener("click", () => {
      if (!busy) dialog.close();
    });
    dialog.addEventListener("cancel", (event) => {
      if (busy && kept.hidden) event.preventDefault();
    });
    confirmation.addEventListener("change", paint);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!ready()) return;
      deletionKey ||= crypto.randomUUID();
      busy = true;
      cancel.disabled = true;
      error.hidden = true;
      paint();
      try {
        const result = await molisWorkRequest<{ deletion: { cleanup_state: string }; kept_output_directory?: string }>(
          "/api/settings/projects/" + encodeURIComponent(form.dataset.projectDelete!) + "/delete",
          {
            body: {
              delete_confirmed: true,
              idempotency_key: deletionKey,
              ...(asks && choice ? { output_files: choice } : {}),
            },
            fallback: globalThis.t.text("workbench.project-settings.could-not-delete-project"),
          },
        );
        unsure = false;
        cleanupPending = result.deletion.cleanup_state !== "complete";
        if (cleanupPending)
          throw new Error(globalThis.t.text("workbench.project-settings.removed-project-data-pending"));
        busyNotice.hidden = true;
        if (result.kept_output_directory) {
          showKept(result.kept_output_directory);
          return;
        }
        location.assign(form.dataset.projectDirectoryHref!);
      } catch (caught) {
        busy = false;
        cancel.disabled = false;
        if ((caught as UiRequestFailure)?.code === "catalog.project_task_live") {
          // Tasks may still be writing into the folder: say so where the choice is, and offer the way that works now.
          // The deletion did not start, so the next try may choose again under a new key.
          deletionKey = null;
          unsure = false;
          const shown = !busyNotice.hidden;
          busyNotice.hidden = false;
          // First time it rises in; pressed again while it shows, it hops once instead of appearing again.
          busyNotice.classList.remove("is-nudged", "mw-alert--rise");
          void busyNotice.offsetWidth;
          busyNotice.classList.add(shown ? "is-nudged" : "mw-alert--rise");
          busyNotice.scrollIntoView({ block: "nearest" });
        } else {
          if (!cleanupPending) {
            // Refused before the deletion started: the choice is open again, so the next try is a new deletion under a new key
            // (the old key with another choice would be refused). When the answer was lost, the deletion may have started: keep both.
            unsure = ["ui_host.outcome_unknown", "ui_host.invalid_response", "actions.outcome_unknown"].includes(
              (caught as UiRequestFailure)?.code,
            );
            if (!unsure) deletionKey = null;
          }
          molisWorkRequest.show(error, caught);
          error.hidden = false;
          error.scrollIntoView({ block: "nearest" });
        }
        paint();
      }
    });
  });
};
