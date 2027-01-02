import { connectorSwitchLeft as switchLeft } from "../../../scripts/settings-helpers.js";
import type { Connected, ConnectionPage, Notice, SwitchReport, UsageRead } from "./page.js";

type SaveCheck = { touched: WeakSet<HTMLInputElement>; edited?: boolean; closed?: boolean; cancelRetry?: () => void };
type AccountForm = HTMLFormElement & { molisRetry?: ReturnType<typeof setTimeout>; molisCheck?: SaveCheck; molisSavedName?: string };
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
type Choices = (Node | undefined | null)[];

const UNSAVED_CODES = [
  "connector.read.refused",
  "connector.read.unreachable",
  "connector.read.answered",
  "connector.check.rate_limited",
];

function summarizePreview(context: ConnectionPage, node: HTMLElement, result: Preview) {
  const account = result.account || result.login || result.email;
  const tools = Array.isArray(result.tools) ? result.tools : null;
  context.output(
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
    const ul = context.make("ul");
    for (const row of rows.slice(0, 5)) {
      const li = context.make("li");
      li.textContent = row.title || row.name || row.subject || globalThis.t.text("workbench.connectors-settings.content-read");
      ul.append(li);
    }
    node.prepend(ul);
  }
}

const credentialValue = (form: AccountForm) => {
  const parts = [...form.querySelectorAll<HTMLInputElement>("[data-credential-part]")].map((input) => input.value.trim());
  return parts.length ? parts.join(form.dataset.credentialSeparator) : form.querySelector<HTMLInputElement>("[data-connector-token]")!.value.trim();
};
const keyInput = (form: AccountForm) => [...form.querySelectorAll<HTMLInputElement>("input[type=password]")].at(-1) || form.querySelector("input")!;
const closed = "[hidden], dialog:not([open]), details:not([open])";
// Invalidate the submission even if the person restores the original value or reopens the form.
// Keep only the state of the attempt, never a second copy of the key.
function watchEdits(context: ConnectionPage, form: AccountForm) {
  const invalidate = (reason: "edited" | "closed") => {
    const check = form.molisCheck;
    if (!check) return;
    check[reason] = true;
    check.cancelRetry?.();
  };
  const edit = (event: Event) => {
    if (event.target instanceof HTMLInputElement) form.molisCheck?.touched.add(event.target);
    invalidate("edited");
  };
  form.addEventListener("input", edit);
  form.addEventListener("reset", edit);
  if (form.hasAttribute("data-connection-rename")) return;
  if (form.hasAttribute("data-connector-auth"))
    context.detailOf(form)?.querySelector("[data-connector-new-name]")?.addEventListener("input", edit);
  const visibility = new MutationObserver((records) => {
    if (form.closest(closed) || records.some(({ attributeName, oldValue }) =>
      attributeName === "hidden" ? oldValue === null : oldValue !== null)) invalidate("closed");
  });
  for (let node: HTMLElement | null = form; node && node !== context.box; node = node.parentElement)
    visibility.observe(node, { attributeFilter: ["hidden", "open"], attributeOldValue: true });
}

const beginCheck = (context: ConnectionPage, form: AccountForm): SaveCheck => {
  if (!form.molisCheck) watchEdits(context, form);
  clearTimeout(form.molisRetry);
  delete form.molisRetry;
  form.querySelectorAll<HTMLElement>("[data-connector-key-error]").forEach((node) => node.remove());
  form.querySelectorAll<HTMLElement>("[aria-invalid]").forEach((input) => input.removeAttribute("aria-invalid"));
  form.molisCheck = { touched: new WeakSet() };
  return form.molisCheck;
};

function showUnsavedKeyError(context: ConnectionPage, form: AccountForm, result: HTMLElement, error: Failure, replacing: boolean, check: SaveCheck) {
  if (!UNSAVED_CODES.includes(error?.code)) return false;
  if (form.molisCheck !== check || !form.isConnected) return true;
  const name =
    form.closest<HTMLElement>("[data-connector-item]")?.querySelector("h2")?.textContent ||
    globalThis.t.text("workbench.connectors-settings.service");
  const kept = replacing
    ? globalThis.t.text("workbench.connectors-settings.new-key-wasn-t-put-current-key-keeps")
    : globalThis.t.text("workbench.connectors-settings.not-saved-yet-what-typed-still-here");
  const limited = error.code === "connector.check.rate_limited";
  const manual = () => context.output(result, context.glue(
    limited ? globalThis.t.text("workbench.connectors-settings.name-says-there-too-many-requests-that-s-2", { name }) : null,
    kept,
    check.edited ? globalThis.t.text("workbench.connectors-settings.key-edited") : null,
  ), true);
  if (check.edited) {
    manual();
    return true;
  }
  if (error.code === "connector.read.refused") {
    const input = keyInput(form);
    const note = context.make("p");
    note.className = "mw-field__error";
    note.setAttribute("role", "alert");
    note.dataset.connectorKeyError = "";
    note.textContent = replacing
      ? globalThis.t.text("workbench.connectors-settings.name-refused-new-key-current-key-keeps-working", { name })
      : globalThis.t.text("workbench.connectors-settings.name-refused-key-may-have-expired-been-copied", { name });
    input?.setAttribute("aria-invalid", "true");
    (form.matches(".settings-connection-inline") ? form : input?.closest("label") || form).append(note);
    context.output(result, kept, true);
    setTimeout(() => input?.focus());
    return true;
  }
  if (error.code === "connector.check.rate_limited") {
    const at = Date.parse(error.body?.details?.retry_at || "");
    if (check.closed || form.closest(closed) || !(at > Date.now())) {
      manual();
      return true;
    }
    const time = globalThis.format.date(new Date(at).toISOString(), "time");
    context.output(
      result,
      context.glue(
        globalThis.t.text("workbench.connectors-settings.name-says-there-too-many-requests-that-s", { name, time }),
        kept,
      ),
      true,
    );
    check.cancelRetry = () => {
      clearTimeout(form.molisRetry);
      delete form.molisRetry;
      delete check.cancelRetry;
      if (form.hasAttribute("data-connector-auth")) context.step(form, "key", 1, "cancelled");
      manual();
    };
    form.molisRetry = setTimeout(() => {
      if (form.molisCheck !== check || !form.isConnected) return;
      if (check.edited || check.closed || form.closest(closed) || form.querySelector<HTMLButtonElement>("button[type=submit]")?.disabled)
        check.cancelRetry?.();
      else form.requestSubmit();
    }, Math.min(at - Date.now(), 3600000) + 500);
    return true;
  }
  context.output(
    result,
    context.glue(
      error.code === "connector.read.unreachable"
        ? globalThis.t.text("workbench.connectors-settings.couldn-t-reach-name-so-key-wasn-t", { name })
        : globalThis.t.text("workbench.connectors-settings.name-didn-t-confirm-key-check-that-s", { name }),
      kept,
    ),
    true,
  );
  return true;
}

// Wait for the fresh page before replacing anything. The person can still type while
// either the save or the read is in flight. Keep edits only in the original controls.
async function showSavedChange(
  context: ConnectionPage, form: AccountForm, check: SaveCheck, service: string, result: HTMLElement, notice: Notice,
) {
  const keepForm = () => {
    if (form.molisCheck !== check || !form.isConnected) return true;
    if (!check.edited) return false;
    context.output(result, context.glue(notice.message, globalThis.t.text("workbench.connectors-settings.key-edited")));
    if (context.box.dataset.setupId) form.querySelectorAll("input").forEach((input) => { input.readOnly = true; });
    return true;
  };
  try {
    if (keepForm()) return;
    let next;
    try { next = await context.readPage(service); }
    catch {
      if (!keepForm()) context.output(result, globalThis.t.text("workbench.connectors-settings.connection-was-updated-but-page-couldn-t-refresh"), true);
      return;
    }
    if (next && !keepForm()) await context.reload(service, notice, next);
  } finally {
    // Erase submitted secrets even if only a name or one part of the key changed.
    if (form.molisCheck === check) form.querySelectorAll<HTMLInputElement>("input[type=password]").forEach((field) => {
      if (!check.touched.has(field)) field.value = "";
    });
  }
}

function bindKeySubmitForm(context: ConnectionPage, form: AccountForm) {
  const { box, api, resultFor, perform, connectionPath, output, detailOf, nameFor, step, settled } = context;
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (box.dataset.setupId && form.dataset.savedConnection) return;
    const submit = form.querySelector<HTMLButtonElement>("button[type=submit]")!;
    if (submit.disabled) return;
    const service = form.dataset.connectorAuth!;
    const result = resultFor(form);
    const check = beginCheck(context, form);
    step(form, "key", 1, "running");
    // A pending return closes the settings as soon as the service confirms the save.
    // There is no place to leave later edits in this case. Ordinary settings stay editable.
    const waiting = context.page.saved && document.querySelector("[data-settings-return-bar][data-return-bar-state=waiting]");
    const fields = waiting ? [...form.querySelectorAll<HTMLInputElement>("input:not([readonly])")] : [];
    const label = waiting && detailOf(form).querySelector<HTMLInputElement>("[data-connector-new-name]:not([readonly])");
    if (label) fields.push(label);
    for (const field of fields) field.readOnly = true;
    return perform(
      submit,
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
        const name = nameFor(detailOf(form));
        const rename = form.molisSavedName !== undefined && form.molisSavedName !== name ? { display_name: name } : {};
        let saved;
        try {
          saved = target
            ? await api<Saved>(connectionPath(target), { token, setup_id: box.dataset.setupId, ...rename }, "PATCH")
            : await api<Saved>("connections", {
                service_id: service,
                generation: form.dataset.serviceGeneration,
                display_name: name,
                token,
                setup_id: box.dataset.setupId,
              });
        } catch (failure) {
          const error = failure as Failure;
          if (!showUnsavedKeyError(context, form, result, error, Boolean(target), check)) throw error;
          if (form.molisCheck !== check) return;
          step(form, "key", 1, check.cancelRetry ? "hold" : check.edited ? "cancelled" : "failed");
          return;
        }
        if (form.molisCheck !== check || !form.isConnected) return;
        form.dataset.savedConnection = saved.connection.connection_id;
        if (box.dataset.setupId) {
          // This single-use request is already complete, even when the page cannot refresh.
          submit.remove();
          box.querySelector("[data-setup-cancel]")?.remove();
          const feedback = box.querySelector("[data-connector-feedback]");
          if (feedback) feedback.textContent = globalThis.t.text("workbench.settings-connector-request.connection-saved-check-use-its-capabilities-verify-what");
        } else {
          form.molisSavedName = name;
          submit.textContent = globalThis.t.text("workbench.connectors-settings.update-saved-connection");
        }
        step(form, "key", 2, "done");
        await showSavedChange(context, form, check, service, result, {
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
      () => step(form, "key", 0, "failed"),
    ).finally(() => {
      if (box.dataset.setupId && form.dataset.savedConnection) return;
      for (const field of fields) field.readOnly = false;
    });
  });
}

function confirmConnectionChange(scope: HTMLElement, action: "remove" | "disconnect") {
  const account = scope.dataset.connectionAccount!;
  const removing = action === "remove";
  return globalThis.molisWorkPageConfirm({
    title: globalThis.t.text(
      removing ? "workbench.settings-connector-account.remove-confirm-title" : "workbench.settings-connector-account.disconnect-confirm-title",
      { account },
    ),
    body: globalThis.t.text(
      removing ? "workbench.settings-connector-account.remove-confirm-body" : "workbench.settings-connector-account.disconnect-confirm-body",
    ),
    confirmLabel: globalThis.t.text(
      removing ? "workbench.settings-connector-account.remove" : "workbench.settings-connector-account.disconnect",
    ),
    tone: "danger",
  });
}

function bindConnectionManage(context: ConnectionPage) {
  const { api, connectionPath, reload, connectionAction } = context;
  connectionAction("[data-confirm-addresses]", async (scope, button) => {
    await api(connectionPath(scope.dataset.connectionScope!), { confirm_addresses: button.dataset.confirmAddresses, revision: button.dataset.revision }, "PATCH");
    await reload(scope.dataset.connectionService!, { id: scope.dataset.connectionScope!, message: globalThis.t.text("workbench.connectors-settings.connection-status-updated") });
  });
  connectionAction("[data-connection-disconnect], [data-connection-manage]", async (scope, button) => {
    const action = button.dataset.connectionManage;
    if (!action || action === "remove") {
      if (!await confirmConnectionChange(scope, action === "remove" ? "remove" : "disconnect")) return;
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

export function bindAccounts(context: ConnectionPage) {
  const { box, click, api, busy, resultFor, perform, completed, fail, connectionPath, output, reach } = context;
  box.querySelector<HTMLFormElement>("[data-connector-local]")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const submit = form.querySelector<HTMLButtonElement>("button[type=submit]");
    if (!submit || submit.disabled) return;
    return perform(submit, resultFor(form), async () => {
      const fields = [...form.querySelectorAll<HTMLInputElement>("[data-local-secret]")];
      const isolation = form.querySelector<HTMLInputElement>("[data-local-isolated]")!;
      const environment = Object.fromEntries(fields.map(input => [input.dataset.localSecret!, input.value]));
      // This plan can run only once. Keep the submitted isolation choice visible until it finishes.
      fields.forEach(input => { input.readOnly = true; });
      isolation.disabled = true;
      output(resultFor(form), globalThis.t.text("workbench.connectors-settings.starting-checking-local-program-closing-page-does-not"));
      try {
        const result = await api<Connected>("methods/local/connect", { setup_id: box.dataset.setupId, environment,
          isolated: isolation.checked }, "POST");
        fields.forEach(input => { input.value = ""; });
        submit.remove();
        box.querySelector("[data-setup-cancel]")?.remove();
        await completed(result, form.dataset.protocolService!, globalThis.t.text("workbench.connectors-settings.connection-saved-check-use-its-capabilities-verify-what"));
      } catch (failure) {
        const error = failure as Failure;
        if (error?.body?.details?.missing === "program") submit.textContent = submit.dataset.recheckLabel!;
        throw error;
      } finally {
        if (submit.isConnected) {
          fields.forEach(input => { input.readOnly = false; });
          isolation.disabled = false;
        }
      }
    });
  });
  click("[data-connection-check], [data-connection-preview]", async (button) => {
    const scope = button.closest<HTMLElement>("[data-connection-scope]")!;
    const id = scope.dataset.connectionScope!;
    const checking = button.hasAttribute("data-connection-check");
    busy(button, true);
    const result = scope.querySelector<HTMLElement>("[data-connection-result]")!;
    output(result, globalThis.t.text("workbench.connectors-settings.checking-account-permissions"));
    try {
      summarizePreview(context, result, await api<Preview>(connectionPath(id) + (checking ? "/verify" : "/preview"), {}));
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
  box.querySelectorAll<AccountForm>("[data-connector-auth]").forEach((form) => bindKeySubmitForm(context, form));
  box.querySelectorAll<AccountForm>("[data-connection-replace], [data-connection-rename]").forEach((form) =>
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const scope = form.closest<HTMLElement>("[data-connection-scope]")!;
      const replacing = form.hasAttribute("data-connection-replace");
      const result = scope.querySelector<HTMLElement>("[data-connection-result]")!;
      const submit = form.querySelector("button")!;
      if (submit.disabled) return;
      const check = beginCheck(context, form);
      return perform(submit, result, async () => {
        let saved;
        try {
          saved = await api<Saved>(
            connectionPath(scope.dataset.connectionScope!),
            replacing ? { token: credentialValue(form) } : { display_name: form.querySelector("input")!.value.trim() },
            "PATCH",
          );
        } catch (failure) {
          const error = failure as Failure;
          if (replacing && showUnsavedKeyError(context, form, result, error, true, check)) return;
          throw error;
        }
        const service = scope.dataset.connectionService!;
        if (!replacing) {
          return showSavedChange(context, form, check, service, result, { message: globalThis.t.text("workbench.connectors-settings.connection-name-updated") });
        }
        await showSavedChange(context, form, check, service, result, {
          id: scope.dataset.connectionScope!,
          message: globalThis.t.text(
            saved.verification
              ? "workbench.connectors-settings.new-key-checked-place"
              : "workbench.connectors-settings.new-key-place-check-where-used",
          ),
        });
      });
    }),
  );
  bindConnectionManage(context);
}

const switchReasons: Record<string, string> = {
  "connector.plugin_slots.installation_missing": "workbench.connectors-settings.plugin-that-used-gone",
  "connector.plugin_slots.usage_missing": "workbench.connectors-settings.no-longer-uses-old-connection",
  "connector.plugin_slots.project_required": "workbench.connectors-settings.open-project-belongs-choose-connection-plugin-s-connection",
  "connector.switch.target_unavailable": "workbench.connectors-settings.new-connection-isn-t-available-right-now-check",
};

const switchNotes = (read: UsageRead, report: SwitchReport) => {
  const providers = new Set<unknown>((read.usages || []).map((usage) => usage.source?.provider_id));
  const unseen = (report?.failed || []).filter((entry) => !providers.has(entry.provider_id)).length;
  return [
    ...(read.issues || []).map((issue) => globalThis.t.text("workbench.connectors-settings.couldn-t-check-issue", { issue })),
    ...(unseen ? [globalThis.t.text("workbench.connectors-settings.count-count-using-did-not-switch-may-still", { count: unseen })] : []),
  ];
};

const switchOutcome = (outcome: ReturnType<typeof switchLeft>, total: number, notes: string[] = []): [string, string[]] => {
  const lines = [
    ...outcome.left.map((entry) =>
      globalThis.t.text("workbench.connectors-settings.title-reason", {
        title: entry.title,
        reason: switchReasons[entry.code]
          ? globalThis.t.text(switchReasons[entry.code])
          : globalThis.t.text("workbench.connectors-settings.can-t-be-switched-one-step-yet-choose"),
      }),
    ),
    ...notes,
  ];
  if (outcome.left.length)
    return [globalThis.t.text("workbench.connectors-settings.moved-switched-count-not-moved", { switched: outcome.switched, count: outcome.left.length }), lines];
  if (notes.length)
    return [globalThis.t.text("workbench.connectors-settings.moved-count-not-everything-could-be-checked-moved", { count: outcome.switched }), lines];
  return [
    total || outcome.switched
      ? globalThis.t.text("workbench.connectors-settings.all-moved-count", { count: outcome.switched })
      : globalThis.t.text("workbench.connectors-settings.nothing-was-found-using-so-there-nothing-switch"),
    [],
  ];
};

function listInto(make: ConnectionPage["make"], node: HTMLElement, lines: string[]) {
  if (!lines.length) return;
  const list = make("ul");
  for (const line of lines) {
    const item = make("li");
    item.textContent = line;
    list.append(item);
  }
  node.append(list);
}

function offerConnectionReplacement(context: ConnectionPage, panel: HTMLElement, newId: string | undefined, oldId: string) {
  const { make, itemOf, output, say, glue, fail, busy, api, connectionPath, reload, usagesOf, rereadUsages } = context;
  const rows = [...panel.querySelectorAll<HTMLElement>("[data-connection-row]")];
  const find = (id?: string) => rows.find((node) => node.dataset.connectionRow === id);
  const row = find(newId);
  const old = find(oldId);
  const service = panel.dataset.connectorDetail!;
  const mcp = old?.dataset.connectionAuth === "mcp";
  if (!row || !old || row === old || row.dataset.connectionService !== service || old.dataset.connectionService !== service || row.dataset.connectionAuth !== old.dataset.connectionAuth)
    return false;
  if (
    mcp
      ? !row.dataset.connectionEndpoint || row.dataset.connectionEndpoint !== old.dataset.connectionEndpoint || !old.querySelector<HTMLElement>('[data-connection-method="mcp"]')!
      : !old.querySelector<HTMLElement>("[data-connection-switch]")!
  )
    return false;
  const result = row.querySelector<HTMLElement>("[data-connection-result]")!;
  const name = old.dataset.connectionName || "";
  const link = () => (mcp ? panel.querySelector<HTMLElement>('[data-connector-next-link][data-connector-next-kind="mcp-tools"]')?.cloneNode(true) : null);
  let shown: Choices;
  const controls = (nodes: Choices) => {
    shown = nodes;
    const actions = make("div");
    actions.className = "settings-connector-actions";
    actions.append(...nodes.filter((node): node is Node => Boolean(node)));
    result.append(actions);
    result.focus();
  };
  const show = (message: string, lines: string[], nodes: Choices, error: boolean, notes: string[] = []) => {
    output(result, message, error);
    listInto(make, result, lines);
    for (const note of notes) {
      const text = make("p");
      text.textContent = note;
      result.append(text);
    }
    for (const line of [...lines, ...notes]) say(line, error);
    controls(nodes);
  };
  const run = async (node: HTMLButtonElement | null, step: () => Promise<void>) => {
    busy(node, true);
    try {
      await step();
    } catch (error) {
      fail(result, error);
      controls(shown);
    } finally {
      busy(node, false);
    }
  };
  const btn = (label: string, tone: string, step: (node: HTMLButtonElement) => Promise<void>) => {
    const node = make("button");
    node.type = "button";
    node.className = "mw-btn mw-btn--" + tone;
    node.textContent = label;
    node.addEventListener("click", () => run(node, () => step(node)));
    return node;
  };
  const keep = btn(globalThis.t.text("workbench.connectors-settings.keep"), "secondary", async () => {
    output(result, globalThis.t.text("workbench.connectors-settings.old-name-kept-both-connections-work-remove-its", { name }));
    result.focus();
  });
  const remove = btn(globalThis.t.text("workbench.connectors-settings.remove-old-connection"), "danger-outline", async (node) => {
    if (!await confirmConnectionChange(old, "remove")) {
      busy(node, false);
      node.focus({ preventScroll: true });
      return;
    }
    if (!node.isConnected) return;
    await api(connectionPath(oldId) + "/manage", { action: "remove", expected_revision: old.dataset.connectionRevision });
    await reload(service, { message: globalThis.t.text("workbench.connectors-settings.removed-name", { name }) });
  });
  const intro = globalThis.t.text(
    mcp ? "workbench.connectors-settings.logged-again-place-name" : "workbench.connectors-settings.account-was-added-replace-name",
    { name },
  );
  result.tabIndex = -1;
  result.dataset.connectionReplacement = oldId;
  shown = [remove, keep];
  output(result, globalThis.t.text("workbench.connectors-settings.checking-what-uses-name", { name }));
  run(null, async () => {
    const read = await usagesOf(oldId);
    const usages = read.usages || [];
    const item = itemOf(panel);
    const issues = (read.issues || []).map((issue) => globalThis.t.text("workbench.connectors-settings.couldn-t-check-issue", { issue }));
    result.scrollIntoView({ block: "center" });
    if (!usages.length)
      return show(glue(intro, globalThis.t.text("workbench.connectors-settings.nothing-that-can-be-checked-was-found-using")), [], [remove, keep, link()], false, issues);
    const move = btn(
      globalThis.t.text("workbench.connectors-settings.move-what-uses-name-one-count", { name, count: usages.length }),
      "primary",
      async (node) => {
        let report;
        try {
          report = await api<SwitchReport>(connectionPath(newId!) + "/switch", { from_connection_id: oldId });
        } finally {
          rereadUsages(item);
        }
        const outcome = switchLeft(report, usages);
        node.remove();
        const [message, lines] = switchOutcome(outcome, usages.length, switchNotes(read, report));
        show(message, lines, [remove, keep, link()], lines.length > 0 && !outcome.switched);
      },
    );
    show(
      glue(intro, globalThis.t.text("workbench.connectors-settings.found-count-count-where-could-be-checked-can", { count: usages.length })),
      usages.map((usage) => usage.title),
      [move, remove, keep, link()],
      false,
      issues,
    );
  });
  return true;
}

export function bindSwitching(context: ConnectionPage) {
  const { click, make, itemOf, detailOf, output, glue, perform, api, connectionPath, usagesOf, rereadUsages, expand, unname, resultFor, reveal, editAddress } = context;
  click("[data-connection-reauthorize]", (button) => {
    const panel = detailOf(button);
    const method = button.dataset.connectionMethod;
    // An address the person typed signs in again in the box it was typed in, with its header and waits.
    if (editAddress(button.dataset.connectionReauthorize!)) return;
    const area = panel.querySelector<HTMLElement>('[data-protocol="' + method + '"]');
    if (!area) return;
    if (button.dataset.addScope) area.dataset.addScope = button.dataset.addScope;
    else delete area.dataset.addScope;
    expand(area);
    unname(panel);
    if (method === "oauth") {
      area.dataset.connectionId = button.dataset.connectionReauthorize;
      delete area.dataset.replaces;
    } else {
      delete area.dataset.connectionId;
      area.dataset.replaces = button.dataset.connectionReauthorize;
      const old = button.closest<HTMLElement>("[data-connection-row]")!;
      const endpoint = old.dataset.connectionEndpoint;
      const field = area.querySelector<HTMLInputElement>('[data-protocol-field="endpoint"]')!;
      if (endpoint && field) field.value = endpoint;
      const authentication = area.querySelector<HTMLSelectElement>('select[data-protocol-field="authentication"]');
      if (authentication) {
        authentication.value = old.dataset.mcpAuthentication || "oauth";
        for (const secret of area.querySelectorAll<HTMLInputElement>('[data-protocol-field="token"], [data-protocol-field="client_secret"]'))
          secret.value = "";
      }
      const named = panel.querySelector<HTMLInputElement>("[data-connector-new-name]");
      if (named && !named.value.trim()) {
        const label = globalThis.t.text("workbench.connectors-settings.name-logged-again-date", {
          name: old.dataset.connectionName || "",
          date: globalThis.format.date(new Date().toISOString(), "month-day"),
        });
        expand(named);
        named.value = named.dataset.prefilled = [...label].slice(0, 100).join("");
      }
    }
    output(
      resultFor(area),
      globalThis.t.text(
        method === "oauth"
          ? "workbench.connectors-settings.sign-same-account-connect-another-one-use-switch"
          : "workbench.connectors-settings.logging-again-makes-new-connection-leaves-one-once",
      ),
    );
    reveal(area);
    area.querySelector<HTMLButtonElement>("[data-protocol-start]")?.focus({ preventScroll: true });
  });
  click("[data-connection-switch]", (button) => {
    const scope = button.closest<HTMLElement>("[data-connection-row]")!;
    const chooser = scope.querySelector<HTMLElement>("[data-connection-switch-panel]")!;
    if (!chooser) return;
    chooser.hidden = false;
    button.setAttribute("aria-expanded", "true");
    (chooser.querySelector<HTMLInputElement>("input:checked") || chooser.querySelector("input")!)?.focus();
  });
  const closeSwitch = (scope: HTMLElement, focus?: boolean) => {
    scope.querySelector<HTMLElement>("[data-connection-switch-panel]")!.hidden = true;
    const opener = scope.querySelector<HTMLElement>("[data-connection-switch]");
    opener?.setAttribute("aria-expanded", "false");
    if (focus) opener?.focus();
  };
  click("[data-connection-switch-cancel]", (button) => closeSwitch(button.closest<HTMLElement>("[data-connection-row]")!, true));
  click("[data-connection-switch-go]", (button) => {
    const scope = button.closest<HTMLElement>("[data-connection-row]")!;
    const chooser = scope.querySelector<HTMLElement>("[data-connection-switch-panel]")!;
    const item = itemOf(scope);
    const from = scope.dataset.connectionScope!;
    const to = chooser.querySelector<HTMLInputElement>("input:checked")?.value;
    const result = scope.querySelector<HTMLElement>("[data-connection-result]")!;
    if (to === "add") {
      const panel = detailOf(scope);
      const area = panel.querySelector<HTMLElement>('[data-connector-add] [data-protocol="oauth"]') || panel.querySelector<HTMLElement>('[data-protocol="oauth"]')!;
      if (!area) return;
      closeSwitch(scope);
      expand(area);
      unname(panel);
      delete area.dataset.connectionId;
      area.dataset.replaces = from;
      reveal(area);
      area.querySelector<HTMLButtonElement>("[data-protocol-start]")?.click();
      return;
    }
    if (!to) return;
    return perform(
      button,
      result,
      async () => {
        const read = await usagesOf(from, true);
        const usages = read.usages || [];
        const report = await api<SwitchReport>(connectionPath(to) + "/switch", { from_connection_id: from });
        const outcome = switchLeft(report, usages);
        closeSwitch(scope, true);
        const [message, lines] = switchOutcome(outcome, usages.length, switchNotes(read, report));
        output(
          result,
          glue(message, lines.length ? "" : globalThis.t.text("workbench.connectors-settings.original-account-stays-keeps-working")),
          lines.length > 0 && !outcome.switched,
        );
        listInto(make, result, lines);
        rereadUsages(item);
      },
      () => rereadUsages(item),
    );
  });
  return (panel: HTMLElement, newId: string | undefined, oldId: string) => offerConnectionReplacement(context, panel, newId, oldId);
}
