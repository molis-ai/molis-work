import type { AssistantContribution } from "@molis-ai/molis-work-contracts/services/assistant";
import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { actionButton, element as el } from "../elements.js";
import { assistantRows, bindComputer, bindPreferences, readMemorySummary, refreshUsage } from "./sections.js";

interface Capability {
  capability_id: string;
  provider_id: string;
  title: string;
  provider: string;
  description?: string;
  effect: string;
  expected: string;
  enabled: boolean;
  reversible: boolean;
  confirm_always?: boolean;
}
type Policy = Pick<Capability, "enabled" | "confirm_always" | "expected">;
type Change = { control: "enabled" | "confirm_always"; checked: boolean };
// The catalog is scoped, but the two switches share one policy version for this exact action.
const actionKey = (row: Capability) => JSON.stringify([row.capability_id, row.provider_id]);

function restoreConflict(row: Capability, failure: unknown) {
  const { status, body } = failure as { status: number; body?: { details?: { current?: Policy } } };
  if (status === 409 && body?.details?.current) Object.assign(row, body.details.current);
}

const EFFECT: Record<string, string> = {
  read: "workbench.settings-assistant.read",
  local_write: "workbench.settings-assistant.change",
  exec: "workbench.settings-assistant.exec",
  external_send: "workbench.settings-assistant.external-send",
  destructive: "workbench.settings-assistant.irreversible",
};
const AREA = {
  context: "workbench.settings-assistant.object-context",
  results: "workbench.settings-assistant.result-links",
  capabilities: "workbench.settings-assistant.capability-descriptions",
};

function bindOffers(root: HTMLElement, project: string) {
  const offers = root.querySelector<HTMLInputElement>("[data-assistant-offers]")!;
  const offersError = root.querySelector<HTMLElement>("[data-assistant-offers-error]")!;
  if (!offers || !project) return;
  const offersPath = "/projects/" + encodeURIComponent(project) + "/api/automation/recommendations/offers";
  void molisWorkRequest<{ enabled: boolean }>(offersPath, { method: "GET" }).then(
    (setting) => {
      offers.checked = setting.enabled === true;
      offers.disabled = false;
    },
    (failure) => {
      offersError.hidden = false;
      molisWorkRequest.show(offersError, failure);
    },
  );
  offers.addEventListener("change", async () => {
    const wanted = offers.checked;
    offers.disabled = true;
    offersError.hidden = true;
    try {
      offers.checked =
        (await molisWorkRequest<{ enabled: boolean }>(offersPath, { method: "POST", body: { enabled: wanted } })).enabled === true;
    } catch (failure) {
      offers.checked = !wanted;
      offersError.hidden = false;
      molisWorkRequest.show(offersError, failure);
    } finally {
      offers.disabled = false;
    }
  });
}

function renderContributions(data: { contributions: AssistantContribution[] }) {
  if (!data.contributions.length)
    return el("p", "mw-settings-section__note", globalThis.t.text("workbench.settings-assistant.no-plugin-opens-capabilities-assistant-here"));
  const list = el("ul", "prompt-diagnostics-list");
  data.contributions.forEach((item) => {
    const row = el("li", "prompt-diagnostics-owner");
    const facts = [
      globalThis.t.text("workbench.settings-assistant.capabilities") +
        " " +
        item.actions +
        globalThis.t.text("common.punctuation.in-parens", {
          value:
            globalThis.t.text("workbench.settings-assistant.read") +
            " " +
            item.reads +
            " · " +
            globalThis.t.text("workbench.settings-assistant.change") +
            " " +
            item.changes,
        }),
      item.readable_kinds.length
        ? globalThis.t.text("workbench.settings-assistant.readable-objects", { kinds: globalThis.listArg(item.readable_kinds) })
        : globalThis.t.text("workbench.settings-assistant.objects-cannot-be-read-back"),
      item.changes ? globalThis.t.text("workbench.settings-assistant.linked-changes") + " " + item.linked_changes + "/" + item.changes : "",
      item.searchable ? globalThis.t.text("workbench.settings-assistant.search") : "",
    ]
      .filter(Boolean)
      .join(" · ");
    row.append(el("strong", "", item.title), el("span", "settings-muted", facts));
    if (item.gaps.length) {
      const gaps = el("ul", "prompt-diagnostics-issues");
      item.gaps.forEach((gap) =>
        gaps.append(
          el(
            "li",
            "prompt-diagnostics-issue prompt-diagnostics-issue--warning",
            globalThis.t.text("common.punctuation.label-value", {
              label: globalThis.t.text(AREA[gap.area] ? AREA[gap.area] : "common.text.unavailable"),
              value: gap.text,
            }),
          ),
        ),
      );
      row.append(gaps);
    }
    list.append(row);
  });
  return list;
}

function paintCapabilities(
  body: HTMLElement,
  search: HTMLInputElement,
  rows: Capability[],
  helpers: ReturnType<typeof assistantRows>,
  pending: ReadonlyMap<string, Change>,
  save: (row: Capability, change: Change) => void,
) {
  const { settingRow, switchOf } = helpers;
  const active = document.activeElement instanceof HTMLElement && body.contains(document.activeElement) ? document.activeElement : null;
  const focusedItem = active?.closest?.<HTMLElement>("[data-capability-id]");
  const keepFocus =
    focusedItem && active?.dataset.capabilityControl
      ? { capabilityId: focusedItem.dataset.capabilityId!, providerId: focusedItem.dataset.providerId || "", control: active.dataset.capabilityControl }
      : null;
  const query = String(search.value || "").trim().toLowerCase();
  const shown = rows.filter(
    (row) => !query || [row.title, row.provider, row.description, row.capability_id].some((text) => String(text || "").toLowerCase().includes(query)),
  );
  body.replaceChildren();
  if (!shown.length) {
    body.append(
      el(
        "p",
        "mw-settings-section__note",
        rows.length
          ? globalThis.t.text("workbench.settings-assistant.no-matching-capabilities")
          : globalThis.t.text("workbench.settings-assistant.no-capabilities-open-assistant-here"),
      ),
    );
    return;
  }
  const groups = new Map<string, Capability[]>();
  shown.forEach((row) => {
    if (!groups.has(row.provider)) groups.set(row.provider, []);
    groups.get(row.provider)!.push(row);
  });
  groups.forEach((items, provider) => {
    const off = items.filter((row) => !row.enabled).length;
    body.append(el("h3", "mw-settings-subhead", provider + (off ? " · " + globalThis.t.text("workbench.settings-assistant.switched-off") + " " + off : "")));
    const list = el("ul", "mw-setting-list");
    items.forEach((row) => {
      const item = el("li", "assistant-capability");
      item.dataset.capabilityId = row.capability_id;
      item.dataset.providerId = row.provider_id;
      const saving = pending.get(actionKey(row));
      const policySwitch = (name: Change["control"], label?: string) => {
        const { control, toggle } = switchOf(saving?.control === name ? saving.checked : !!row[name], label);
        toggle.dataset.capabilityControl = name;
        toggle.disabled = !!saving;
        toggle.addEventListener("change", () => {
          if (toggle.disabled || !item.isConnected) return;
          for (const input of item.querySelectorAll("input")) input.disabled = true;
          save(row, { control: name, checked: toggle.checked });
        });
        return control;
      };
      item.append(
        settingRow(row.title, row.description || "", [
          el("span", "assistant-capability-effect", EFFECT[row.effect] ? globalThis.t.text(EFFECT[row.effect]) : row.effect),
          policySwitch("enabled", row.title),
        ]),
      );
      if (row.reversible && row.enabled) {
        item.append(settingRow(globalThis.t.text("workbench.settings-assistant.ask-me-before-each-run-can-be-undone"), "", [policySwitch("confirm_always")], "label", "mw-setting-row--sub"));
      }
      list.append(item);
    });
    body.append(list);
  });
  if (keepFocus) {
    const match = [...body.querySelectorAll<HTMLElement>("[data-capability-id]")].find(
      (node) => node.dataset.capabilityId === keepFocus.capabilityId && (node.dataset.providerId || "") === keepFocus.providerId,
    );
    match?.querySelector<HTMLElement>(`[data-capability-control="${keepFocus.control}"]:not(:disabled)`)?.focus({ preventScroll: true });
  }
}

export function mount(root: HTMLElement) {
  if (!root || root.dataset.assistantBound) return;
  root.dataset.assistantBound = "1";
  const project = root.dataset.project || "";
  const body = root.querySelector<HTMLElement>("[data-assistant-capabilities]")!;
  const capError = root.querySelector<HTMLElement>("[data-assistant-capabilities-error]")!;
  const search = root.querySelector<HTMLInputElement>("[data-assistant-capability-search]")!;
  const helpers = assistantRows(root);
  let scope = project ? "project" : "personal";
  const pending = new Map<string, Change>();
  let rows: Capability[] | undefined;
  let loadSeq = 0;
  let contribSeq = 0;
  const showCapError = (failure: unknown) => {
    if (!capError) return;
    if (!failure) {
      capError.hidden = true;
      capError.textContent = "";
      return;
    }
    molisWorkRequest.show(capError, failure);
    capError.hidden = false;
  };
  if (!project) {
    const group = root.querySelector<HTMLElement>("[data-assistant-scope-group]")!;
    if (group) group.hidden = true;
  }
  const base = () => (scope === "project" && project ? "/projects/" + encodeURIComponent(project) : "") + "/api/assistant";
  const api = <T>(path: string, payload?: object) => molisWorkRequest<T>(base() + path, { body: payload });
  const paint = () => {
    if (rows) paintCapabilities(body, search, rows, helpers, pending, save);
  };
  const notify = () => window.dispatchEvent(new CustomEvent("molis:authorization-changed"));
  const save = async (row: Capability, change: Change) => {
    const key = actionKey(row);
    pending.set(key, change);
    showCapError(null);
    let failure: unknown;
    try {
      const { capability_id, provider_id, expected } = row;
      Object.assign(row, await api<Policy>("/capabilities", {
        capability_id, provider_id, expected, [change.control]: change.checked,
      }));
    } catch (cause) {
      failure = cause;
    }
    pending.delete(key);
    if (!failure) notify();
    if (!root.isConnected || !rows) return;
    if (!rows.includes(row)) {
      if (rows.some(item => actionKey(item) === key)) void load();
      return;
    }
    if (stepOf(failure) === "check_result") {
      return void load(latest => {
        const actual = latest.find(item => actionKey(item) === key);
        if (actual?.[change.control] !== change.checked) showCapError(failure);
        if (actual && actual.expected !== row.expected) notify();
      });
    }
    if (failure) {
      restoreConflict(row, failure);
      showCapError(failure);
    }
    paint();
  };
  const load = async (verify?: (latest: Capability[]) => void) => {
    const seq = ++loadSeq;
    const current = () => seq === loadSeq && root.isConnected;
    const inFlight = [...pending.keys()];
    rows = undefined;
    showCapError(null);
    body.replaceChildren(helpers.note(globalThis.t.text("workbench.settings-assistant.loading")));
    try {
      const data = await api<{ capabilities: Capability[] }>("/capabilities");
      if (!current()) return;
      // A change may have finished after this catalog was read, before its reply reached this page.
      if (inFlight.some(key => !pending.has(key) && data.capabilities.some(row => actionKey(row) === key))) return void load(verify);
      rows = data.capabilities;
      verify?.(rows);
      paint();
    } catch (failure) {
      if (!current()) return;
      const retry = () => { if (current()) void load(verify); };
      const note = el("p", "settings-form-error");
      molisWorkRequest.show(note, failure, undefined, { retry });
      if (!stepOf(failure)) {
        const button = actionButton(globalThis.t.text("common.control.retry"));
        button.addEventListener("click", retry);
        note.append(" ", button);
      }
      body.replaceChildren(note);
    }
  };
  bindOffers(root, project);
  const contributions = root.querySelector<HTMLElement>("[data-assistant-contributions]")!;
  const contributionsFold = contributions.querySelector("details")!;
  const contributionsBody = root.querySelector<HTMLElement>("[data-assistant-contributions-body]")!;
  const loadContributions = async () => {
    if (contributions.dataset.loaded === scope) return;
    const seq = ++contribSeq;
    const currentScope = scope;
    contributions.dataset.loaded = currentScope;
    contributionsBody.replaceChildren(helpers.note(globalThis.t.text("workbench.settings-assistant.loading")));
    try {
      const data = await api<{ contributions: AssistantContribution[] }>("/contributions");
      if (seq !== contribSeq || scope !== currentScope || !root.isConnected) return;
      contributionsBody.replaceChildren(renderContributions(data));
    } catch (failure) {
      if (seq !== contribSeq || scope !== currentScope || !root.isConnected) return;
      delete contributions.dataset.loaded;
      contributionsBody.replaceChildren(helpers.problem(failure));
    }
  };
  root.querySelectorAll<HTMLElement>("[data-assistant-scope]").forEach((button) =>
    button.addEventListener("click", () => {
      scope = button.dataset.assistantScope!;
      root.querySelectorAll<HTMLElement>("[data-assistant-scope]").forEach((other) => other.setAttribute("aria-pressed", String(other === button)));
      contributions.dataset.loaded = "";
      contribSeq++;
      if (contributionsFold.open) void loadContributions();
      void load();
    }),
  );
  search.addEventListener("input", paint);
  contributionsFold.addEventListener("toggle", () => { if (contributionsFold.open) void loadContributions(); });
  readMemorySummary(root, project);
  bindPreferences(root);
  void refreshUsage(root);
  if (location.hash === "#contributions") {
    contributionsFold.open = true;
    void loadContributions();
  }
  void load();
  bindComputer(root);
}
