import type { Connected } from "./page.js";
type KeyForm = HTMLFormElement & { molisRetry?: ReturnType<typeof setTimeout> };
type Failure = { code: string; body?: { details?: { missing?: string; retry_at?: string } } };
type Item = { title?: string; name?: string; subject?: string };
interface Preview {
  account?: string;
  login?: string;
  email?: string;
  tools?: Item[];
  items?: Item[];
}
interface Saved {
  connection: { connection_id: string };
  verification?: unknown;
}
import type { ConnectionPage } from "./page.js";

export function bindAccounts(context: ConnectionPage) {
  const {
    box,
    click,
    api,
    busy,
    resultFor,
    perform,
    completed,
    fail,
    connectionPath,
    output,
    make,
    reach,
    glue,
    itemOf,
    detailOf,
    nameFor,
    step,
    showState,
    restoreState,
    reload,
    settled,
    connectionAction,
  } = context;
  const summarize = (node: HTMLElement, result: Preview) => {
    const account = result.account || result.login || result.email;
    const tools = Array.isArray(result.tools) ? result.tools : null;
    output(
      node,
      tools
        ? globalThis.t.text("workbench.connectors-settings.connected-count-tool-s-available", { count: tools.length })
        : account
          ? globalThis.t.text("workbench.connectors-settings.connection-check-passed-account", { account })
          : globalThis.t.text("workbench.connectors-settings.connection-check-passed"),
      false,
      result,
    );
    const rows = tools || (Array.isArray(result.items) ? result.items : null);
    if (rows) {
      const ul = make("ul");
      for (const row of rows.slice(0, 5)) {
        const li = make("li");
        li.textContent = row.title || row.name || row.subject || globalThis.t.text("workbench.connectors-settings.content-read");
        ul.append(li);
      }
      node.prepend(ul);
    }
  };
  box.querySelector<HTMLFormElement>("[data-connector-local]")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const submit = form.querySelector<HTMLButtonElement>("button[type=submit]")!;
    return perform(submit, resultFor(form), async () => {
      const environment = Object.fromEntries(
        [...form.querySelectorAll<HTMLInputElement>("[data-local-secret]")].map((input) => [
          input.dataset.localSecret!,
          input.value,
        ]),
      );
      output(
        resultFor(form),
        globalThis.t.text("workbench.connectors-settings.starting-checking-local-program-closing-page-does-not"),
      );
      // D5-04: the program is the person's own; when it is not on this machine the request stays prepared, so the same button
      // checks again once they have installed it.
      try {
        const result = await api<Connected>(
          "methods/local/connect",
          { setup_id: box.dataset.setupId, environment },
          "POST",
        );
        form.querySelectorAll("input").forEach((input) => {
          input.value = "";
        });
        await completed(
          result,
          form.dataset.protocolService!,
          globalThis.t.text("workbench.connectors-settings.connection-saved-check-use-its-capabilities-verify-what"),
        );
      } catch (failure) {
        const error = failure as Failure;
        if (error?.body?.details?.missing === "program") submit.textContent = submit.dataset.recheckLabel!;
        throw error;
      }
    });
  });
  click("[data-connection-check], [data-connection-preview]", async (button) => {
    const scope = button.closest<HTMLElement>("[data-connection-scope]")!,
      id = scope.dataset.connectionScope!,
      checking = button.hasAttribute("data-connection-check");
    busy(button, true);
    const result = scope.querySelector<HTMLElement>("[data-connection-result]")!;
    output(result, globalThis.t.text("workbench.connectors-settings.checking-account-permissions"));
    try {
      summarize(result, await api<Preview>(connectionPath(id) + (checking ? "/verify" : "/preview"), {}));
      if (checking) reach(id, "connected", new Date().toISOString());
    } catch (failure) {
      const error = failure as Failure;
      fail(result, error);
      const retry = error?.code === "connector.check.rate_limited" ? error.body?.details?.retry_at : undefined;
      if (checking) reach(id, retry ? "limited" : "failed", retry || new Date().toISOString());
    } finally {
      busy(button, false);
    }
  });
  const credentialValue = (form: KeyForm) => {
    const parts = [...form.querySelectorAll<HTMLInputElement>("[data-credential-part]")].map((input) => input.value.trim());
    return parts.length
      ? parts.join(form.dataset.credentialSeparator)
      : form.querySelector<HTMLInputElement>("[data-connector-token]")!.value.trim();
  };
  // A key the host checks before it saves it (§13.1, §13.6 ④d): one the check did not pass is not saved and stays in its field. A
  // refused key is said under that field, with the old key still in use when it was a replacement; a rate limit is the service's,
  // and the same key is asked again by itself at the time the service gave, unless the person has typed since.
  const unsavedCodes = [
    "connector.read.refused",
    "connector.read.unreachable",
    "connector.read.answered",
    "connector.check.rate_limited",
  ];
  const keyInput = (form: KeyForm) =>
    [...form.querySelectorAll<HTMLInputElement>("input[type=password]")].at(-1) || form.querySelector("input")!;
  const clearUnsaved = (form: KeyForm) => {
    clearTimeout(form.molisRetry);
    form.querySelectorAll<HTMLElement>("[data-connector-key-error]").forEach((node) => node.remove());
    form.querySelectorAll<HTMLElement>("[aria-invalid]").forEach((input) => input.removeAttribute("aria-invalid"));
  };
  const unsaved = (form: KeyForm, result: HTMLElement, error: Failure, replacing: boolean) => {
    if (!unsavedCodes.includes(error?.code)) return false;
    const name =
      form.closest<HTMLElement>("[data-connection-item]")?.querySelector<HTMLElement>(".settings-connection-row__identity strong")
        ?.textContent || globalThis.t.text("workbench.connectors-settings.service");
    const kept = replacing
      ? globalThis.t.text("workbench.connectors-settings.new-key-wasn-t-put-current-key-keeps")
      : globalThis.t.text("workbench.connectors-settings.not-saved-yet-what-typed-still-here");
    if (error.code === "connector.read.refused") {
      const input = keyInput(form),
        note = make("p");
      note.className = "mw-field__error";
      note.setAttribute("role", "alert");
      note.dataset.connectorKeyError = "";
      note.textContent = replacing
        ? globalThis.t.text("workbench.connectors-settings.name-refused-new-key-current-key-keeps-working", { name })
        : globalThis.t.text("workbench.connectors-settings.name-refused-key-may-have-expired-been-copied", { name });
      input?.setAttribute("aria-invalid", "true");
      (form.matches(".settings-connection-inline") ? form : input?.closest("label") || form).append(note);
      output(result, kept, true);
      setTimeout(() => input?.focus()); // after the form is unlocked
      return true;
    }
    if (error.code === "connector.check.rate_limited") {
      const at = Date.parse(error.body?.details?.retry_at || "");
      const time = at > Date.now() ? globalThis.format.date(new Date(at).toISOString(), "time") : "";
      output(
        result,
        glue(
          time
            ? globalThis.t.text("workbench.connectors-settings.name-says-there-too-many-requests-that-s", { name, time })
            : globalThis.t.text("workbench.connectors-settings.name-says-there-too-many-requests-that-s-2", { name }),
          kept,
        ),
        true,
      );
      if (time)
        form.molisRetry = setTimeout(
          () => {
            if (form.isConnected && !form.querySelector<HTMLButtonElement>("button[type=submit]")?.disabled) form.requestSubmit();
          },
          Math.min(at - Date.now(), 3600000) + 500,
        );
      return true;
    }
    output(
      result,
      glue(
        error.code === "connector.read.unreachable"
          ? globalThis.t.text("workbench.connectors-settings.couldn-t-reach-name-so-key-wasn-t", { name })
          : globalThis.t.text("workbench.connectors-settings.name-didn-t-confirm-key-check-that-s", { name }),
        kept,
      ),
      true,
    );
    return true;
  };
  box
    .querySelectorAll<KeyForm>("[data-connector-auth], [data-connection-replace]")
    .forEach((form) => form.addEventListener("input", () => clearTimeout(form.molisRetry)));
  box.querySelectorAll<KeyForm>("[data-connector-auth]").forEach((form) =>
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const service = form.dataset.connectorAuth!,
        result = resultFor(form),
        item = itemOf(form);
      clearUnsaved(form);
      step(form, "key", 1, "running");
      showState(item, "running");
      return perform(
        form.querySelector<HTMLButtonElement>("button[type=submit]")!,
        result,
        async () => {
          const token = credentialValue(form);
          output(
            result,
            globalThis.t.text(
              form.hasAttribute("data-platform-key")
                ? "workbench.connectors-settings.saving-key"
                : "workbench.connectors-settings.checking-key-s-saved-only-once-passes",
            ),
          );
          const target = form.dataset.savedConnection || box.dataset.setupConnection;
          let saved;
          try {
            saved = target
              ? await api<Saved>(connectionPath(target), { token, setup_id: box.dataset.setupId }, "PATCH")
              : await api<Saved>("connections", {
                  service_id: service,
                  generation: form.dataset.serviceGeneration,
                  display_name: nameFor(detailOf(form)),
                  token,
                  setup_id: box.dataset.setupId,
                });
          } catch (failure) {
            const error = failure as Failure;
            if (!unsaved(form, result, error, Boolean(target))) throw error;
            restoreState(item);
            step(form, "key", 1, error.code === "connector.check.rate_limited" ? "hold" : "failed");
            return;
          }
          form.querySelectorAll("input").forEach((input) => {
            input.value = "";
          });
          form.dataset.savedConnection = saved.connection.connection_id;
          step(form, "key", 2, "done");
          await reload(service, {
            id: saved.connection.connection_id,
            message: globalThis.t.text(
              saved.verification
                ? "workbench.connectors-settings.key-checked-saved"
                : form.hasAttribute("data-platform-key")
                  ? "workbench.connectors-settings.key-saved-finish-setting-up-check-where-used"
                  : "workbench.connectors-settings.key-saved-check-where-used",
            ),
          });
          settled();
        },
        () => {
          restoreState(item);
          step(form, "key", 0, "failed");
        },
      );
    }),
  );
  box.querySelectorAll<KeyForm>("[data-connection-replace], [data-connection-rename]").forEach((form) =>
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const scope = form.closest<HTMLElement>("[data-connection-scope]")!,
        replacing = form.hasAttribute("data-connection-replace");
      const result = scope.querySelector<HTMLElement>("[data-connection-result]")!;
      if (replacing) clearUnsaved(form);
      return perform(form.querySelector("button")!, result, async () => {
        let saved;
        try {
          saved = await api<Saved>(
            connectionPath(scope.dataset.connectionScope!),
            replacing ? { token: credentialValue(form) } : { display_name: form.querySelector("input")!.value.trim() },
            "PATCH",
          );
        } catch (failure) {
          const error = failure as Failure;
          if (replacing && unsaved(form, result, error, true)) return;
          throw error;
        }
        await reload(scope.dataset.connectionService!, {
          message: !replacing
            ? globalThis.t.text("workbench.connectors-settings.connection-name-updated")
            : globalThis.t.text(
                saved.verification
                  ? "workbench.connectors-settings.new-key-checked-place"
                  : "workbench.connectors-settings.new-key-place-check-where-used",
              ),
        });
      });
    }),
  );
  connectionAction("[data-confirm-addresses]", async (scope, button) => {
    await api(
      connectionPath(scope.dataset.connectionScope!),
      { confirm_addresses: button.dataset.confirmAddresses, revision: button.dataset.revision },
      "PATCH",
    );
    await reload(scope.dataset.connectionService!, {
      id: scope.dataset.connectionScope!,
      message: globalThis.t.text("workbench.connectors-settings.connection-status-updated"),
    });
  });
  connectionAction("[data-connection-disconnect], [data-connection-manage]", async (scope, button) => {
    const action = button.dataset.connectionManage;
    if (!action || action === "remove") {
      const account =
        scope.querySelector<HTMLElement>(".connection-facts strong")?.textContent?.trim() ||
        scope.querySelector<HTMLElement>("h4")?.textContent?.trim() ||
        scope
          .closest<HTMLElement>("[data-connector-item]")
          ?.querySelector<HTMLElement>(".settings-connection-row__identity strong")
          ?.textContent?.trim() ||
        scope.dataset.connectionService ||
        "";
      const removing = action === "remove";
      const confirmed = await globalThis.molisWorkPageConfirm({
        title: globalThis.t.text(
          removing
            ? "workbench.settings-connector-account.remove-confirm-title"
            : "workbench.settings-connector-account.disconnect-confirm-title",
          { account },
        ),
        body: globalThis.t.text(
          removing
            ? "workbench.settings-connector-account.remove-confirm-body"
            : "workbench.settings-connector-account.disconnect-confirm-body",
        ),
        confirmLabel: globalThis.t.text(
          removing
            ? "workbench.settings-connector-account.remove"
            : "workbench.settings-connector-account.disconnect",
        ),
        tone: "danger",
      });
      if (!confirmed) return;
    }
    const result = await api<{ verification?: { reason?: string } }>(
      connectionPath(scope.dataset.connectionScope!) + (action ? "/manage" : ""),
      action ? { action, expected_revision: scope.dataset.connectionRevision } : undefined,
      action ? "POST" : "DELETE",
    );
    await reload(scope.dataset.connectionService!, {
      message:
        result.verification?.reason ||
        globalThis.t.text(
          action
            ? "workbench.connectors-settings.connection-status-updated"
            : "workbench.connectors-settings.account-disconnected-other-accounts-unaffected-sources-that-used",
        ),
    });
  });
}
