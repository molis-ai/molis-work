import type {
  AssistantRule,
  AssistantRuleInput,
  AssistantNoticeKind,
} from "@molis-ai/molis-work-contracts/services/assistant";
import { element as el } from "../elements.js";
import { assistantRows } from "./rows.js";
interface Rules {
  rules: AssistantRule[];
  pages?: { page_id: string; label: string }[];
}
export function bindRules(root: HTMLElement) {
  const { note, settingRow, switchOf } = assistantRows(root);
  // Attention rules belong to the person, not to a project: always the Home's own route.
  const rulesApi = (path: string, payload?: object) =>
    molisWorkRequest<Rules>("/api/assistant" + path, { body: payload });
  // The pages a rule may name are the ones installed: the server sends them with the rules, so this page keeps no list of plugins.
  const pageNames: Record<string, string> = {};
  const surfaceName = (id: string) => pageNames[id] || globalThis.t.text("workbench.immersive-shell.plugin");
  const KIND: Record<string, string> = {
    failed: "workbench.settings-assistant.failed",
    "needs-decision": "workbench.settings-assistant.decision-needed",
    completed: "workbench.settings-assistant.done",
    result: "workbench.settings-assistant.result-returned",
    material: "workbench.settings-assistant.related-new-material",
    reminder: "workbench.settings-assistant.reminders",
    connection: "workbench.settings-assistant.service-connections-that-need",
    plugin: "workbench.settings-assistant.plugins-no-longer-included",
  };
  const rulesList = root.querySelector<HTMLElement>("[data-assistant-rules-list]")!;
  const rulesError = root.querySelector<HTMLElement>("[data-assistant-rules-error]")!;
  const surfacesBox = root.querySelector<HTMLElement>("[data-assistant-rule-surfaces]")!;
  const quietForm = root.querySelector<HTMLFormElement>("[data-assistant-rule-quiet]")!,
    quietLabel = quietForm.querySelector<HTMLElement>("[data-assistant-places-label]")!;
  const chosen = () =>
    [...surfacesBox.querySelectorAll<HTMLElement>('[aria-pressed="true"]')].map(
      (chip) => chip.dataset.assistantRuleSurface!,
    );
  const paintChosen = () => {
    const count = chosen().length;
    quietLabel.textContent = count
      ? globalThis.t.text("workbench.settings-assistant.places-count", { count })
      : globalThis.t.text("workbench.settings-assistant.choose-places");
  };
  const paintPages = (pages: NonNullable<Rules["pages"]>) => {
    const kept = new Set(chosen());
    surfacesBox.replaceChildren();
    pages.forEach(({ page_id: id, label: name }) => {
      pageNames[id] = name;
      const chip = el("button", "mw-choice"),
        label = el("span", "mw-choice__label", name),
        check = el("span", "mw-choice__check");
      chip.type = "button";
      chip.dataset.assistantRuleSurface = id;
      chip.setAttribute("aria-pressed", String(kept.has(id)));
      check.setAttribute("aria-hidden", "true");
      check.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#icon-check"></use></svg>';
      chip.append(label, check);
      chip.addEventListener("click", () => {
        chip.setAttribute("aria-pressed", String(chip.getAttribute("aria-pressed") !== "true"));
        paintChosen();
      });
      surfacesBox.append(chip);
    });
    paintChosen();
  };
  const quietRule = (rule: AssistantRule) =>
    rule.surfaces.length
      ? globalThis.t.text("workbench.settings-assistant.stay-quiet", {
          surfaces: globalThis.listArg(rule.surfaces.map(surfaceName)),
        })
      : globalThis.t.text("workbench.settings-assistant.stay-quiet-everywhere");
  const exceptions = (rule: AssistantRule) =>
    globalThis.listArg(
      rule.except.map((kind) => globalThis.t.text(KIND[kind] ? KIND[kind] : "common.text.unavailable")),
    );
  const describe = (rule: AssistantRule) => {
    const base =
      rule.kind === "pause" ? globalThis.t.text("workbench.settings-assistant.pause-notices") : quietRule(rule);
    const summary = rule.except.length
      ? globalThis.t.text("workbench.settings-assistant.still-notify", { rule: base, kinds: exceptions(rule) })
      : base;
    return rule.until
      ? globalThis.t.text("workbench.settings-assistant.until", {
          rule: summary,
          until: { kind: "date", at: rule.until, style: "datetime-with-seconds" },
        })
      : summary;
  };
  const ruleTitle = (rule: AssistantRule) => {
    if (rule.kind === "pause")
      return rule.until
        ? globalThis.t.text("workbench.settings-assistant.paused-until", {
            until: globalThis.format.date(rule.until, "time"),
          })
        : globalThis.t.text("workbench.settings-assistant.pause-notices");
    const summary = quietRule(rule);
    return rule.except.length
      ? globalThis.t.text("workbench.settings-assistant.excepted", { rule: summary, kinds: exceptions(rule) })
      : summary;
  };
  const paintRules = (rules: AssistantRule[]) => {
    rulesList.replaceChildren();
    if (!rules.length) {
      rulesList.append(
        note(globalThis.t.text("workbench.settings-assistant.no-rules-yet-when-something-needs-assistant-shows")),
      );
      return;
    }
    const list = el("ul", "mw-setting-list");
    rules.forEach((rule) => {
      const item = el("li");
      item.dataset.ruleId = rule.rule_id;
      const expired = rule.until && new Date(rule.until) <= new Date();
      // The person's own words for the rule when it has some; one made here is named from what it does.
      const title = rule.label || ruleTitle(rule);
      const { control, toggle } = switchOf(
        rule.enabled,
        globalThis.t.text("workbench.settings-assistant.enable-rule", { label: title }),
      );
      toggle.addEventListener(
        "change",
        () =>
          void run(() =>
            rulesApi("/rules", { rule_id: rule.rule_id, rule: Object.assign({}, rule, { enabled: toggle.checked }) }),
          ),
      );
      const remove = el("button", "mw-btn mw-btn--ghost mw-btn--sm", globalThis.t.text("common.control.delete"));
      remove.type = "button";
      remove.addEventListener("click", () => void run(() => rulesApi("/rules/remove", { rule_id: rule.rule_id })));
      item.append(
        settingRow(
          title,
          describe(rule) + (expired ? " · " + globalThis.t.text("workbench.settings-assistant.expired") : ""),
          [control, remove],
        ),
      );
      list.append(item);
    });
    rulesList.append(list);
  };
  const run = async (work: () => Promise<Rules>) => {
    rulesError.hidden = true;
    try {
      const data = await work();
      if (data.pages) paintPages(data.pages);
      paintRules(data.rules);
      return true;
    } catch (failure) {
      molisWorkRequest.show(rulesError, failure);
      rulesError.hidden = false;
      return false;
    }
  };
  // Adding a rule: the button waits for the answer, so a second press cannot add it twice; once added, the row closes again
  // and focus goes to the rule that was added (its switch), not to the page's start with the button that is now folded away.
  const add = async (form: HTMLFormElement, rule: AssistantRuleInput, added?: () => void) => {
    const submit = form.querySelector<HTMLButtonElement>('[type="submit"]')!;
    const before = new Set(
      [...rulesList.querySelectorAll<HTMLElement>("[data-rule-id]")].map((item) => item.dataset.ruleId),
    );
    submit.disabled = true;
    const done = await run(() => rulesApi("/rules", { rule }));
    submit.disabled = false;
    if (!done) return;
    added?.();
    form.querySelector("details")!.open = false;
    [...rulesList.querySelectorAll<HTMLElement>("[data-rule-id]")]
      .find((item) => !before.has(item.dataset.ruleId))
      ?.querySelector("input")
      ?.focus();
  };
  const exceptOf = (form: HTMLFormElement) =>
    [...form.querySelectorAll<HTMLInputElement>("[data-assistant-rule-except]")]
      .filter((box) => box.checked)
      .map((box) => box.dataset.assistantRuleExcept as AssistantNoticeKind);
  root.querySelector<HTMLFormElement>("[data-assistant-rule-quiet]")!.addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement,
      surfaces = chosen();
    const except = exceptOf(form);
    void add(form, { kind: "quiet", surfaces, except }, () => {
      surfacesBox
        .querySelectorAll<HTMLElement>('[aria-pressed="true"]')
        .forEach((chip) => chip.setAttribute("aria-pressed", "false"));
      paintChosen();
    });
  });
  root.querySelector<HTMLFormElement>("[data-assistant-rule-pause]")!.addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement,
      choice = form.querySelector<HTMLSelectElement>("[data-assistant-rule-duration]")!.value;
    const until =
      choice === "day"
        ? (() => {
            const end = new Date();
            end.setHours(23, 59, 0, 0);
            return end;
          })()
        : new Date(Date.now() + Number(choice) * 60000);
    const except = exceptOf(form);
    void add(form, { kind: "pause", surfaces: [], except, until: until.toISOString() });
  });
  void run(() => rulesApi("/rules"));
}
