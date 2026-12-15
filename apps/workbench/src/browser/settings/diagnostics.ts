import type {
  AgentDefinitionSource,
  AgentDefinitionsDiagnostics,
} from "@molis-ai/molis-work-contracts/services/agent-definitions";
import type {
  AssistantDiagnostics,
  AssistantRoundDiagnostics,
} from "@molis-ai/molis-work-contracts/services/assistant";
import { element as el, findPage, type SettingsContainer } from "./elements.js";
import { marked } from "../assistant/usage-format.js";
function bindRegistry(container: SettingsContainer) {
  const root = findPage(container, "[data-prompt-diagnostics]");
  if (!root || root.dataset.promptRegistryBound) return;
  root.dataset.promptRegistryBound = "1";
  const body = root.querySelector<HTMLElement>("[data-prompt-diagnostics-body]")!;
  const say = globalThis.t.text;
  const sourceTitle = (source: AgentDefinitionSource) =>
    say(source.kind === "system" ? "workbench.settings-prompts.system" : "workbench.settings-prompts.plugin") +
    " · " +
    source.title +
    ("state" in source && source.state === "disabled"
      ? " · " + say("workbench.settings-prompts.disabled-not-called-now")
      : "");
  const load = async () => {
    if (root.dataset.loaded) return;
    root.dataset.loaded = "1";
    try {
      const data = await molisWorkRequest<AgentDefinitionsDiagnostics>("/api/agent-definitions/diagnostics");
      const list = el("ul", "prompt-diagnostics-list");
      data.owners.forEach((owner) => {
        const item = el("li", "prompt-diagnostics-owner");
        const counts = [
          owner.prompts ? say("workbench.settings-prompts.role-part", { n: owner.prompts }) : "",
          owner.instructions
            ? say("workbench.settings-prompts.model-call-instructions", { n: owner.instructions })
            : "",
          owner.roles ? say("workbench.settings-prompts.character-part", { n: owner.roles }) : "",
          owner.edited ? say("workbench.settings-prompts.edited-2", { n: owner.edited }) : "",
        ]
          .filter(Boolean)
          .join(" · ");
        item.append(
          el("strong", "", sourceTitle(owner.source)),
          el("span", "settings-muted", counts || say("workbench.settings-prompts.no-prompts-registered")),
        );
        if (owner.issues.length) {
          const issues = el("ul", "prompt-diagnostics-issues");
          owner.issues.forEach((issue) =>
            issues.append(el("li", "prompt-diagnostics-issue prompt-diagnostics-issue--" + issue.level, issue.text)),
          );
          item.append(issues);
        }
        list.append(item);
      });
      body.replaceChildren(list);
    } catch (failure) {
      delete root.dataset.loaded;
      const note = el("p", "settings-form-error");
      molisWorkRequest.show(note, failure);
      body.replaceChildren(note);
    }
  };
  // The row's own <details>: a toggle does not bubble, so it is listened for where it happens.
  const fold = root.querySelector("details")!;
  fold.addEventListener("toggle", () => {
    if (fold.open) void load();
  });
}
export function mount(container: SettingsContainer) {
  bindRegistry(container);
  const root = findPage(container, "[data-agent-diagnostics]");
  if (!root || root.dataset.agentDiagnosticsBound) return;
  root.dataset.agentDiagnosticsBound = "1";
  const body = root.querySelector<HTMLElement>("[data-agent-diagnostics-body]")!;
  // An identifier, shown exactly and breakable so a long one never widens the page.
  const code = (text: unknown) => {
    const node = el("code", "", String(text));
    node.style.wordBreak = "break-all";
    return node;
  };
  const line = (...parts: (Node | string)[]) => {
    const node = el("span", "settings-muted");
    parts.forEach((part) => node.append(typeof part === "string" ? document.createTextNode(part) : part));
    return node;
  };
  const issue = (text: string, level?: string) =>
    el("li", "prompt-diagnostics-issue prompt-diagnostics-issue--" + (level || "warning"), text);
  const SLOT = {
    ready: "workbench.settings-agent-diagnostics.ready",
    disabled: "workbench.settings-agent-diagnostics.switched-off",
    unavailable: "workbench.settings-agent-diagnostics.unavailable",
  };
  const HOST: Record<string, string> = {
    absent: "workbench.settings-agent-diagnostics.none-2",
    unavailable: "workbench.settings-agent-diagnostics.unavailable",
    undetermined: "workbench.settings-agent-diagnostics.couldn-t-be-determined-treated-none",
  };
  const PHASE = {
    starting: "workbench.settings-agent-diagnostics.starting",
    running: "workbench.settings-agent-diagnostics.progress",
    "awaiting-review": "workbench.settings-agent-diagnostics.needs-approval",
    "awaiting-input": "workbench.settings-agent-diagnostics.needs-answer",
    paused: "workbench.settings-agent-diagnostics.paused",
    compacting: "workbench.settings-agent-diagnostics.compacting-context",
    completed: "common.control.done",
    failed: "workbench.settings-agent-diagnostics.failed",
    cancelled: "workbench.settings-agent-diagnostics.cancelled",
    stopped: "workbench.settings-agent-diagnostics.stopped",
    "reconcile-required": "workbench.settings-agent-diagnostics.review-outcome",
    unknown: "workbench.settings-agent-diagnostics.not-readable-runtime",
  };
  const PHASE_RING = {
    starting: "running",
    running: "running",
    "awaiting-review": "approval",
    "awaiting-input": "answer",
    paused: "paused",
    compacting: "running",
    completed: "round-ended",
    failed: "failed",
    cancelled: "cancelled",
    stopped: "stopped",
    "reconcile-required": "verify",
    unknown: "verify",
  };
  const MATERIAL: Record<string, string> = {
    selection: "workbench.settings-agent-diagnostics.selection",
    object: "workbench.settings-agent-diagnostics.object",
    text: "workbench.settings-agent-diagnostics.text",
    file: "workbench.settings-agent-diagnostics.file",
    image: "workbench.settings-agent-diagnostics.images",
    capability: "workbench.settings-agent-diagnostics.specified-capability",
    method: "workbench.settings-agent-diagnostics.method",
  };
  const LAYER: Record<string, string> = {
    base: "workbench.settings-agent-diagnostics.product-rules",
    role: "workbench.settings-agent-diagnostics.role",
    project: "workbench.settings-agent-diagnostics.project",
    task: "workbench.settings-agent-diagnostics.task",
  };
  const time = (iso: string) => {
    const date = new Date(iso);
    return Number.isFinite(date.getTime())
      ? globalThis.t.text("common.generated.formatted", {
          value: { kind: "date", at: date.toISOString(), style: "datetime-with-seconds" },
        })
      : String(iso || "");
  };

  const runtimePart = (runtime: AssistantDiagnostics["runtime"]) => {
    const section = el("section");
    section.append(
      el(
        "h3",
        "prompt-diagnostics-heading",
        globalThis.t.text("workbench.settings-agent-diagnostics.execution-service"),
      ),
    );
    if (!runtime) {
      section.append(
        el(
          "p",
          "settings-muted",
          globalThis.t.text(
            "workbench.settings-agent-diagnostics.current-execution-service-provided-no-assembly-record",
          ),
        ),
      );
      return section;
    }
    const list = el("ul", "prompt-diagnostics-list");
    const head = el("li", "prompt-diagnostics-owner");
    head.append(
      el("strong", "", runtime.app.app_id + " " + runtime.app.app_version),
      line(
        globalThis.t.text("workbench.settings-agent-diagnostics.status") +
          " " +
          runtime.state +
          " · " +
          globalThis.t.text("workbench.settings-agent-diagnostics.assembly-fingerprint") +
          " ",
        code(runtime.fingerprint),
      ),
    );
    list.append(head);
    const slots = el("li", "prompt-diagnostics-owner");
    slots.append(el("strong", "", globalThis.t.text("workbench.settings-agent-diagnostics.assembly-slots")));
    const slotList = el("ul", "prompt-diagnostics-issues");
    runtime.slots.forEach((slot) => {
      const words =
        globalThis.t.text("common.punctuation.label-value", {
          label: slot.slot,
          value: globalThis.t.text(SLOT[slot.state] ? SLOT[slot.state] : "common.text.unavailable"),
        }) +
        (slot.implementation ? " · " + slot.implementation + (slot.version ? " " + slot.version : "") : "") +
        (slot.fallback
          ? " · " + globalThis.t.text("workbench.settings-agent-diagnostics.using-fallback-implementation")
          : "") +
        (slot.why ? " · " + slot.why : "");
      const status = issue(words, slot.state === "ready" ? "info" : "warning");
      status.dataset.mwState = slot.state;
      slotList.append(status);
    });
    slots.append(slotList);
    list.append(slots);
    const host = el("li", "prompt-diagnostics-owner");
    host.append(
      el("strong", "", globalThis.t.text("workbench.settings-agent-diagnostics.local-capabilities")),
      line(
        globalThis.t.text("workbench.settings-agent-diagnostics.present-list", {
          items: runtime.host.effective.length
            ? globalThis.listArg(runtime.host.effective)
            : globalThis.t.text("workbench.settings-agent-diagnostics.none"),
        }),
      ),
    );
    if (runtime.host.not_present.length) {
      const missing = el("ul", "prompt-diagnostics-issues");
      runtime.host.not_present.forEach((item) =>
        missing.append(
          issue(
            globalThis.t.text("common.punctuation.label-value", {
              label: item.capability,
              value: globalThis.t.text(HOST[item.state] ? HOST[item.state] : "common.text.unavailable"),
            }) +
              (runtime.host.requested.includes(item.capability)
                ? " · " + globalThis.t.text("workbench.settings-agent-diagnostics.requested-app")
                : ""),
            runtime.host.requested.includes(item.capability) ? "warning" : "info",
          ),
        ),
      );
      host.append(missing);
    }
    list.append(host);
    const ledger = el("li", "prompt-diagnostics-owner");
    ledger.append(
      el("strong", "", globalThis.t.text("workbench.settings-agent-diagnostics.runs-that-weren-t-recorded")),
    );
    if (!runtime.ledger_failures.length)
      ledger.append(
        line(globalThis.t.text("workbench.settings-agent-diagnostics.none-every-turn-can-be-replayed-after-restart")),
      );
    else {
      const failures = el("ul", "prompt-diagnostics-issues");
      runtime.ledger_failures.forEach((entry) =>
        failures.append(
          issue(
            entry.kind +
              " #" +
              entry.seq +
              (entry.code ? " · " + entry.code : "") +
              (entry.detail ? " · " + entry.detail : ""),
          ),
        ),
      );
      ledger.append(
        line(globalThis.t.text("workbench.settings-agent-diagnostics.these-runs-can-t-be-replayed-after-restart")),
        failures,
      );
    }
    list.append(ledger);
    section.append(list);
    return section;
  };

  const roundItem = (round: AssistantRoundDiagnostics) => {
    const item = el("li", "prompt-diagnostics-owner");
    const status = line(
      globalThis.t.text(PHASE[round.phase] ? PHASE[round.phase] : "common.text.unavailable") +
        (round.stop_reason ? " · " + round.stop_reason : ""),
    );
    status.dataset.mwState = PHASE_RING[round.phase] || "verify";
    item.append(
      el(
        "strong",
        "",
        (round.work_title || globalThis.t.text("workbench.settings-agent-diagnostics.deleted-work")) +
          " · " +
          time(round.started_at),
      ),
      status,
      line(
        globalThis.t.text("workbench.settings-agent-diagnostics.runtime") + " ",
        code(round.run_id),
        " · " + globalThis.t.text("workbench.settings-agent-diagnostics.session") + " ",
        code(round.session_id || "—"),
        " · " + globalThis.t.text("workbench.settings-agent-diagnostics.work") + " ",
        code(round.work_id),
        " · " + globalThis.t.text("workbench.settings-agent-diagnostics.project") + " ",
        code(round.project_id),
      ),
    );
    const frozen = round.frozen;
    if (frozen) {
      item.append(
        line(
          globalThis.t.text("workbench.settings-agent-diagnostics.model") + " ",
          code(frozen.model_id),
          " · " + globalThis.t.text("workbench.settings-agent-diagnostics.role") + " ",
          code(frozen.role.id),
          " · " +
            globalThis.t.text("workbench.settings-agent-diagnostics.execute") +
            " " +
            frozen.execution +
            (frozen.character
              ? " · Character " +
                frozen.character.title +
                globalThis.t.text("common.punctuation.in-parens", {
                  value:
                    frozen.character.ref.kind === "personal"
                      ? frozen.character.ref.character_id
                      : frozen.character.ref.member_id,
                })
              : "") +
            (frozen.history === "digest"
              ? " · " + globalThis.t.text("workbench.settings-agent-diagnostics.earlier-turns-summarized")
              : "") +
            (frozen.thinking
              ? " · " +
                globalThis.t.text("workbench.settings-agent-diagnostics.thinking") +
                " " +
                (typeof frozen.thinking === "object"
                  ? globalThis.t.text("workbench.settings-agent-diagnostics.thinking-budget-count", {
                      count: frozen.thinking.budget_tokens,
                    })
                  : frozen.thinking)
              : ""),
        ),
      );
      if (frozen.prompts.length)
        item.append(
          line(
            globalThis.t.text("workbench.settings-agent-diagnostics.prompts-list", {
              items: globalThis.listArg(
                frozen.prompts.map(
                  (prompt) =>
                    prompt.prompt_id +
                    " " +
                    prompt.hash.slice(0, 8) +
                    globalThis.t.text("common.punctuation.in-parens", {
                      value:
                        globalThis.t.text(LAYER[prompt.layer] ? LAYER[prompt.layer] : "common.text.unavailable") +
                        (prompt.user_revision !== undefined
                          ? globalThis.t.text("common.punctuation.clause-separator") +
                            globalThis.t.text("workbench.settings-agent-diagnostics.version") +
                            " #" +
                            prompt.user_revision
                          : ""),
                    }),
                ),
              ),
            }),
          ),
        );
    } else
      item.append(
        line(
          globalThis.t.text("workbench.settings-agent-diagnostics.runtime-no-longer-holds-record-when-turn-started"),
        ),
      );
    if (round.materials.length)
      item.append(
        line(
          globalThis.t.text("workbench.settings-agent-diagnostics.materials-list", {
            items: globalThis.listArg(
              round.materials.map(
                (material) =>
                  material.title +
                  globalThis.t.text("common.punctuation.in-parens", {
                    value:
                      globalThis.t.text(MATERIAL[material.kind] ? MATERIAL[material.kind] : "common.text.unavailable") +
                      globalThis.t.text("common.punctuation.clause-separator") +
                      (material.explicit
                        ? globalThis.t.text("workbench.settings-agent-diagnostics.added")
                        : globalThis.t.text("workbench.settings-agent-diagnostics.page")) +
                      (material.draft
                        ? globalThis.t.text("common.punctuation.clause-separator") +
                          globalThis.t.text("workbench.settings-agent-diagnostics.unsaved-edits")
                        : "") +
                      (material.object
                        ? globalThis.t.text("common.punctuation.clause-separator") +
                          material.object.kind +
                          ":" +
                          material.object.id +
                          (material.object.version !== undefined && material.object.version !== null
                            ? "@" + material.object.version
                            : "")
                        : "") +
                      (material.capability
                        ? globalThis.t.text("common.punctuation.clause-separator") + material.capability.capability_id
                        : "") +
                      (material.method
                        ? globalThis.t.text("common.punctuation.clause-separator") +
                          (material.method.kind === "skill"
                            ? material.method.ref.skill_id +
                              " v" +
                              ("version" in material.method.ref ? material.method.ref.version : undefined)
                            : "method_id" in material.method
                              ? material.method.method_id
                              : undefined)
                        : ""),
                  }),
              ),
            ),
          }),
        ),
      );
    if (round.usage) {
      const usage = round.usage;
      const value = (field: keyof typeof usage.coverage) => marked(usage[field], usage.coverage[field]);
      item.append(
        line(
          globalThis.t.text("workbench.settings-agent-diagnostics.usage-cached", {
            input: value("input"),
            output: value("output"),
            cached: value("cached_input"),
          }),
        ),
      );
    }
    if (round.failures.length) {
      const failures = el("ul", "prompt-diagnostics-issues");
      // The runtime's summary often opens with the tool's name again: shown once. Its own words follow when the summary
      // alone only names a generic code: the developer needs which rule refused the call, not just its error kind.
      round.failures.forEach((failure) =>
        failures.append(
          issue(
            failure.tool +
              (failure.target ? " · " + failure.target : "") +
              (failure.state === "unknown"
                ? " · " + globalThis.t.text("workbench.settings-agent-diagnostics.outcome-unknown")
                : "") +
              globalThis.t.text("common.punctuation.label-separator") +
              (failure.summary.startsWith(failure.tool + " · ")
                ? failure.summary.slice(failure.tool.length + 3)
                : failure.summary) +
              (failure.detail && !failure.summary.includes(failure.detail) ? " · " + failure.detail : ""),
          ),
        ),
      );
      item.append(failures);
    }
    return item;
  };

  const load = async () => {
    if (root.dataset.loaded) return;
    root.dataset.loaded = "1";
    try {
      const data = await molisWorkRequest<AssistantDiagnostics>("/api/assistant/diagnostics");
      const rounds = el("section");
      rounds.append(
        el(
          "h3",
          "prompt-diagnostics-heading",
          globalThis.t.text("workbench.settings-agent-diagnostics.recent-assistant-turns"),
        ),
      );
      if (!data.rounds.length)
        rounds.append(
          el(
            "p",
            "settings-muted",
            globalThis.t.text("workbench.settings-agent-diagnostics.no-assistant-turns-last-7-days"),
          ),
        );
      else {
        const list = el("ul", "prompt-diagnostics-list");
        data.rounds.forEach((round) => list.append(roundItem(round)));
        rounds.append(list);
      }
      body.replaceChildren(runtimePart(data.runtime), rounds);
    } catch (failure) {
      delete root.dataset.loaded;
      const note = el("p", "settings-form-error");
      molisWorkRequest.show(note, failure);
      body.replaceChildren(note);
    }
  };
  // The row's own <details>: a toggle does not bubble, so it is listened for where it happens.
  const fold = root.querySelector("details")!;
  fold.addEventListener("toggle", () => {
    if (fold.open) void load();
  });
  if (location.hash === "#agent-diagnostics") {
    fold.open = true;
    void load();
  }
}
