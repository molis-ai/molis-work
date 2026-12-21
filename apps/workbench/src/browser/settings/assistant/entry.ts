import type { AssistantContribution } from "@molis-ai/molis-work-contracts/services/assistant";
import { element as el } from "../elements.js";
import { assistantRows, bindComputer, bindPreferences, bindRules, readMemorySummary, refreshUsage } from "./sections.js";

interface Capability {
  capability_id: string;
  provider_id: string;
  title: string;
  provider: string;
  description?: string;
  effect: string;
  expected: unknown;
  enabled: boolean;
  reversible: boolean;
  confirm_always?: boolean;
}
function restoreConflict(row: Capability, failure: unknown) {
  const { status, body } = failure as { status: number; body?: { details?: { current?: Capability } } };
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
  api: <T>(path: string, payload?: object) => Promise<T>,
  showCapError: (failure: unknown) => void,
  repaint: () => void,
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
      const { control, toggle } = switchOf(row.enabled, row.title);
      toggle.dataset.capabilityControl = "enabled";
      const save = async (patch: { enabled: boolean } | { confirm_always: boolean }) => {
        const saved = await api<Capability>("/capabilities", {
          capability_id: row.capability_id,
          provider_id: row.provider_id,
          expected: row.expected,
          ...patch,
        });
        window.dispatchEvent(new CustomEvent("molis:authorization-changed"));
        return saved;
      };
      toggle.addEventListener("change", async () => {
        toggle.disabled = true;
        showCapError(null);
        try {
          Object.assign(row, await save({ enabled: toggle.checked }));
          if (body.contains(item)) repaint();
        } catch (failure) {
          restoreConflict(row, failure);
          if (body.contains(item)) {
            repaint();
            showCapError(failure);
          }
        }
      });
      item.append(
        settingRow(row.title, row.description || "", [
          el("span", "assistant-capability-effect", EFFECT[row.effect] ? globalThis.t.text(EFFECT[row.effect]) : row.effect),
          control,
        ]),
      );
      if (row.reversible && row.enabled) {
        const ask = switchOf(Boolean(row.confirm_always));
        const box = ask.toggle;
        box.dataset.capabilityControl = "confirm_always";
        box.addEventListener("change", async () => {
          box.disabled = true;
          showCapError(null);
          try {
            Object.assign(row, await save({ confirm_always: box.checked }));
          } catch (failure) {
            restoreConflict(row, failure);
            if (body.contains(item)) {
              repaint();
              showCapError(failure);
            }
          } finally {
            box.disabled = false;
          }
        });
        item.append(settingRow(globalThis.t.text("workbench.settings-assistant.ask-me-before-each-run-can-be-undone"), "", [ask.control], "label", "mw-setting-row--sub"));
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
  let rows: Capability[] = [];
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
  const paint = () => paintCapabilities(body, search, rows, helpers, api, showCapError, paint);
  const load = async () => {
    const seq = ++loadSeq;
    const currentScope = scope;
    showCapError(null);
    body.replaceChildren(helpers.note(globalThis.t.text("workbench.settings-assistant.loading")));
    try {
      const data = await api<{ capabilities: Capability[] }>("/capabilities");
      if (seq !== loadSeq || scope !== currentScope || !root.isConnected) return;
      rows = data.capabilities;
      paint();
    } catch (failure) {
      if (seq !== loadSeq || scope !== currentScope || !root.isConnected) return;
      body.replaceChildren(helpers.problem(failure));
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
  bindRules(root);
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
