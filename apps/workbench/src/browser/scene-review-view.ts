import type { sceneSettingValues } from "./scene-setting-values.js";
import type { BlueprintAdoptionTarget, BlueprintApplyStep, BlueprintDraftResult, BlueprintLibraryResult, BlueprintPreviewChange, BlueprintPreviewPart, BlueprintStepError, UndoStep } from "@molis-ai/molis-work-contracts/services/blueprints";
import type { OwnedTextRef, TextArg, TextRef } from "@molis-ai/molis-work-contracts/platform/ui";

export const SCENE_WORD = {
  project: "workbench.scene.project",
  current_project: "workbench.scene.current_project",
  personal: "workbench.scene.personal",
  new_project: "workbench.scene.new_project",
  provider_default: "workbench.scene.provider_default",
  reach: "workbench.scene.reach",
  cost: "workbench.scene.cost",
  external: "workbench.scene.external",
  schedule: "workbench.scene.schedule",
  applied: "workbench.scene.applied",
  changed: "workbench.scene.changed",
  failed: "workbench.scene.failed",
  not_started: "workbench.scene.not_started",
  pending_verification: "workbench.scene.pending_verification",
  needs_install: "workbench.scene.needs_install",
  needs_approval: "workbench.scene.needs_approval",
  skipped: "workbench.scene.skipped",
  restored: "workbench.scene.restored",
  detached: "workbench.scene.detached",
  not_selected: "workbench.scene.not_selected",
  scope_mismatch: "workbench.scene.scope_mismatch",
  invalid_proposal: "workbench.scene.invalid_proposal",
  undeclared: "workbench.scene.undeclared",
  owner_disabled: "workbench.scene.owner_disabled",
  reuse: "workbench.scene.reuse",
  update: "workbench.scene.update",
  unsupported: "workbench.scene.unsupported",
  value_unavailable: "workbench.scene.value_unavailable",
  owner_unavailable: "workbench.scene.owner_unavailable",
  dependency_unmet: "workbench.scene.dependency_unmet",
  revision_changed: "workbench.scene.revision_changed",
  reused: "workbench.scene.reused",
  shared: "workbench.scene.shared",
  no_revert: "workbench.scene.no_revert",
} as const;

type Words = (key: string, args?: Record<string, string | number>) => string;

export function sceneReviewPage(words: Words, say: (ref: OwnedTextRef) => string, action: (run: () => Promise<void> | void) => Promise<void>, values: ReturnType<typeof sceneSettingValues>) {
  const frame = document.querySelector<HTMLElement>("[data-scene-workspace]")!;
  const project = frame.dataset.project || "";
  const main = frame.querySelector<HTMLElement>("[data-scene-main]")!, aside = frame.querySelector<HTMLElement>("[data-scene-aside]")!;
  const bar = document.querySelector<HTMLElement>(".arrival-bar .bar-end")!, error = document.querySelector<HTMLElement>("[data-scene-error]")!;
  const name = (ref: TextRef | OwnedTextRef) => say("literal" in ref || "owner" in ref ? ref : { ...ref, owner: "workbench" });
  const node = <K extends keyof HTMLElementTagNameMap>(type: K, text?: string) => {
    const el = document.createElement(type);
    if (text !== undefined) el.textContent = text;
    return el;
  };
  const pageUrl = (ref = project, query?: Record<string, string>) => {
    const search = new URLSearchParams({ scene: "", ...query });
    return (ref ? "/projects/" + encodeURIComponent(ref) : "") + "/onboarding?" + search;
  };
  const button = (label: string, run: () => Promise<void> | void, primary = false) => {
    const control = node("button", label); control.type = "button"; control.dataset.focus = label;
    control.className = "mw-btn " + (primary ? "mw-btn--primary" : "mw-btn--ghost");
    control.addEventListener("click", () => void action(run));
    return control;
  };
  const link = (label: string, to: string) => { const a = node("a", label); a.className = "mw-btn mw-btn--ghost"; a.href = to; return a; };
  const printable = (v: unknown) => typeof v === "boolean" ? words(v ? "workbench.scene.on" : "workbench.scene.off") : typeof v === "string" ? v : JSON.stringify(v, null, 2);
  const titleOf = (part: BlueprintPreviewPart) => part.title ? name(part.title) : part.proposal.kind === "setting" ? part.proposal.key : part.part_id;
  function sceneContext(title: TextRef, purpose?: TextRef) {
    const context = frame.querySelector<HTMLElement>("[data-scene-context]")!, lead = frame.querySelector<HTMLElement>("[data-scene-purpose]")!;
    context.textContent = name(title); context.hidden = false;
    lead.textContent = purpose ? name(purpose) : ""; lead.hidden = !lead.textContent || lead.textContent === context.textContent;
  }
  function empty() { main.replaceChildren(); aside.replaceChildren(); bar.replaceChildren(); }
  function heading(parent: HTMLElement, text: string) { const h = node("h2", text); h.tabIndex = -1; parent.append(h); return h; }
  function field(parent: HTMLElement, label: string, value: string) { const dt = node("dt", label), dd = node("dd", value); parent.append(dt, dd); }
  function chooseTarget(current: BlueprintDraftResult["draft"], show: (dest: BlueprintAdoptionTarget) => Promise<void>) {
    empty(); sceneContext(current.blueprint.title, current.blueprint.purpose.work); heading(main, words("workbench.scene.scope"));
    const title = node("input"); title.value = name(current.blueprint.title); title.className = "mw-input";
    title.setAttribute("aria-label", words("workbench.scene.project-name"));
    const targets = project ? ["current_project", "personal", "new_project"] as const : ["personal", "new_project"] as const;
    const initial = !project && current.blueprint.parts.some(p => p.layer === "project") ? "new_project" : targets[0]!;
    const scope = values.options(words("workbench.scene.scope"), "scene-target", targets.map(value => ({ value, label: words(SCENE_WORD[value]) })), initial);
    const changed = () => { title.hidden = scope.value() !== "new_project"; };
    scope.field.addEventListener("change", changed); changed();
    main.append(scope.field, title);
    bar.append(button(words("workbench.scene.preview"), async () => {
      const target = scope.value();
      if (target === "new_project" && !title.value.trim()) { title.focus(); return; }
      const dest: BlueprintAdoptionTarget = target === "new_project" ? { kind: "new_project", display_name: title.value.trim() }
        : { kind: target === "current_project" ? "current_project" : "personal" };
      await show(dest);
    }, true));
  }
  /** Each list shows its first page and offers the next one while the owner says more follow (P1-10). */
  function library(records: BlueprintLibraryResult, more: (list: "drafts" | "adoptions", cursor: string) => Promise<BlueprintLibraryResult>) {
    empty(); heading(main, words("workbench.scene.drafts")); if (!records.drafts.length) main.append(node("p", words("workbench.scene.empty-drafts")));
    heading(aside, words("workbench.scene.history")); if (!records.adoptions.length) aside.append(node("p", words("workbench.scene.empty-history")));
    const draftLinks = (page: BlueprintLibraryResult) => page.drafts.map(item => link(name(item.title), pageUrl(project, { draft: item.source.draft_id })));
    const adoptionLinks = (page: BlueprintLibraryResult) => page.adoptions.map(item => link(name(item.title), pageUrl(project, { adoption: item.adoption_id })));
    const list = (parent: HTMLElement, kind: "drafts" | "adoptions", label: string, links: (page: BlueprintLibraryResult) => HTMLElement[], next: string | null) => {
      let cursor = next;
      const loadMore = button(label, async () => {
        if (!cursor) return;
        const page = await more(kind, cursor), added = links(page);
        loadMore.before(...added);
        cursor = kind === "drafts" ? page.drafts_next_cursor : page.adoptions_next_cursor;
        loadMore.hidden = !cursor;
        if (loadMore.hidden) added[0]?.focus();
      });
      loadMore.hidden = !cursor;
      parent.append(...links(records), loadMore);
    };
    list(main, "drafts", words("workbench.scene.more-drafts"), draftLinks, records.drafts_next_cursor);
    list(aside, "adoptions", words("workbench.scene.more-history"), adoptionLinks, records.adoptions_next_cursor);
  }
  function redraw(content: () => void) {
    const active = document.activeElement;
    const ownedFocus = active instanceof HTMLElement && (frame.contains(active) || bar.contains(active));
    const key = ownedFocus ? active.dataset.focus : undefined;
    const oldHeading = main.querySelector("h2")?.textContent;
    empty();
    content();
    if (ownedFocus) {
      const heading = main.querySelector<HTMLElement>("h2");
      const same = Array.from(document.querySelectorAll<HTMLElement>("[data-scene-workspace] [data-focus], .arrival-bar .bar-end [data-focus]"))
        .find(el => key && el.dataset.focus === key && !el.matches(":disabled"));
      (oldHeading === heading?.textContent ? same ?? heading : heading)?.focus();
    }
  }
  return { words, say, values, frame, project, error, main, aside, bar, name, node, pageUrl, button, link, printable, titleOf, sceneContext, heading, field, chooseTarget, library, redraw };
}

interface Review {
  parts: BlueprintPreviewPart[];
  cursor: number;
  selection: ReadonlySet<string>;
  editing: boolean;
  accepted: boolean;
  adopted: string;
  destination?: string;
  targetCreated: boolean;
  undo?: "revert" | "remove";
  applied: ReadonlyMap<string, BlueprintApplyStep>;
  undone: ReadonlyMap<string, UndoStep>;
  all: boolean;
  results: boolean;
}
interface Controls {
  select(id: string, checked: boolean): void;
  move(index: number): void;
  expand(all: boolean): void;
  edit(change: BlueprintPreviewChange): Promise<void>;
  submit(): Promise<void>;
  reverse(op: "revert" | "remove"): Promise<void>;
}
export function renderSceneReview(page: ReturnType<typeof sceneReviewPage>, state: Review, controls: Controls) {
  const { main, aside, bar, words, say, name, project, pageUrl, node, button, link, printable, titleOf, heading, field } = page;
  const { selection, cursor, parts, applied, undone, undo, adopted, destination: targetProject } = state;
  const ERROR_WORDS = {
    "blueprints.dependency_unmet": "workbench.blueprints.error.setting-temporarily-unreadable-retry",
    "blueprints.part_unsupported": "workbench.blueprints.error.part-not-previewed",
    "blueprints.step_conflict": "workbench.blueprints.error.adoption-progress-changed",
    "actions.forbidden": "common.error.forbidden",
    "actions.scope_mismatch": "common.error.forbidden",
    "actions.owner_mismatch": "common.error.forbidden",
    "actions.plugin_permission": "common.error.forbidden",
    "actions.home_mismatch": "common.error.forbidden",
    "actions.unauthenticated": "common.error.forbidden",
    "actions.plugin_disabled": "common.error.plugin-disabled",
    "actions.missing": "common.error.not-found",
    "actions.binding_missing": "common.error.not-found",
    "actions.judgment_deleted": "common.error.judgment-deleted",
    "actions.scene_missing": "common.error.not-found",
    "actions.recommendation_missing": "common.error.not-found",
    "actions.subject_unavailable": "common.error.not-found",
    "actions.conflict": "common.error.conflict",
    "actions.subject_changed": "common.error.conflict",
    "actions.binding_changed": "common.error.conflict",
    "actions.provider_changed": "common.error.conflict",
    "actions.host_replaced": "common.error.conflict",
    "actions.provider_replaced": "common.error.conflict",
    "actions.definition_changed": "common.error.conflict",
    "actions.configuration_changed": "common.error.conflict",
    "actions.expired": "common.error.conflict",
    "actions.scene_duplicate": "common.error.conflict",
    "actions.input_invalid": "common.error.invalid",
    "actions.project_required": "common.error.invalid",
    "actions.reference_invalid": "common.error.invalid",
    "actions.binding_invalid": "common.error.invalid",
    "actions.transport_invalid": "common.error.invalid",
    "actions.usage_invalid": "common.error.invalid",
    "actions.schema_invalid": "common.error.invalid",
    "actions.definition_invalid": "common.error.invalid",
    "actions.provider_invalid": "common.error.invalid",
    "actions.target_invalid": "common.error.invalid",
    "actions.scene_incompatible": "common.error.invalid",
    "actions.subject_incompatible": "common.error.invalid",
    "actions.subject_mismatch": "common.error.invalid",
    "actions.subject_ambiguous": "common.error.invalid",
    "actions.recommendation_incompatible": "common.error.invalid",
    "actions.gateway_mismatch": "common.error.invalid",
    "actions.home_required": "common.error.invalid",
    "actions.dependency_cycle": "common.error.invalid",
    "actions.provider_ambiguous": "common.error.same-name-choice",
    "actions.scene_ambiguous": "common.error.same-name-choice",
    "actions.input_too_large": "common.error.too-large",
    "actions.rate_limited": "common.error.rate-limited",
    "actions.cancelled": "common.error.cancelled",
    "actions.timeout": "common.error.timeout",
    "actions.connection_required": "common.error.connection-required",
    "actions.connection_unavailable": "common.error.connection-required",
    "actions.reauthorize": "common.error.connection-required",
    "actions.binding_required": "common.error.connection-required",
    "actions.binding_disabled": "common.error.connection-required",
    "actions.plugin_unavailable": "common.error.plugin-unavailable",
    "actions.service_unavailable": "common.error.unavailable",
    "actions.unavailable": "common.error.unavailable",
    "actions.host_closed": "common.error.unavailable",
    "actions.unredeemed": "common.error.unavailable",
    "actions.configuration_unavailable": "common.error.unavailable",
    "actions.dependency_unknown": "common.error.unavailable",
    "actions.dependency_missing": "common.error.unavailable",
    "actions.provider_stopped": "common.error.unavailable",
    "actions.stopped": "common.error.unavailable",
    "actions.source_unavailable": "common.error.unavailable",
    "actions.recommendation_unavailable": "common.error.unavailable",
    "actions.schema_unsupported": "common.error.unavailable",
    "actions.mcp_unavailable": "common.error.unavailable",
    "actions.discovery_required": "common.error.unavailable",
    "actions.host_context_missing": "common.error.unavailable",
    "actions.delivery_unknown": "common.error.upstream",
    "actions.execution_failed": "common.error.internal",
    "actions.judgment_failed": "common.error.internal",
    "actions.async_required": "common.error.internal",
    "actions.output_invalid": "common.error.internal",
    "actions.outcome_unknown": "common.error.outcome-unknown",
  } as const;
  function failureWords(part: BlueprintPreviewPart, failure: BlueprintStepError): string {
    const trimmed = failure.text_key?.trim() ?? "";
    if (failure.text_key && /^[a-z0-9-]+(?:\.[a-z0-9_-]+){1,4}$/.test(trimmed)) {
      const explicitOwner = part.title && "owner" in part.title && part.title.owner ? part.title.owner
        : part.summary && "owner" in part.summary && part.summary.owner ? part.summary.owner : "";
      const providerId = part.candidates.find((c): c is Extract<typeof c, { kind: "owner" }> => c.kind === "owner")?.action.provider_id ?? "";
      const partOwner = explicitOwner || providerId;
      const hostOwned = explicitOwner === "workbench" || explicitOwner.startsWith("molis.builtin.")
        || (!explicitOwner && (providerId.startsWith("system.") || providerId.startsWith("molis.builtin.")))
        || failure.code.startsWith("blueprints.") || failure.code.startsWith("actions.");
      const sharedRefusal = /^common\.(?:error\.(?:invalid|forbidden|not-found|conflict|too-large|rate-limited|cancelled|internal|upstream|unavailable|timeout)|scene-mismatch\.[a-z_]+|input-mismatch\.[a-z_]+)$/.test(trimmed);
      const owner = sharedRefusal ? "workbench"
        : trimmed.startsWith("workbench.") || trimmed.startsWith("common.") ? (hostOwned ? "workbench" : "")
        : partOwner && partOwner !== "workbench" ? partOwner : "";
      if (owner) {
        const args: TextArg[] = failure.text_args
          ? Object.entries(failure.text_args).flatMap(([argName, value]): TextArg[] =>
            !/^[A-Za-z_]\w*$/.test(argName) ? []
              : typeof value === "number" && Number.isFinite(value) ? [{ name: argName, kind: "number", number: value }]
              : typeof value === "string" ? [{ name: argName, kind: "text", text: value }] : [])
          : [];
        const fallback = "\uFFFC";
        const resolved = say({ owner, key: failure.text_key.trim(), ...(args.length ? { args } : {}), fallback });
        if (resolved !== fallback) return resolved;
      }
    }
    const codeKey = Object.hasOwn(ERROR_WORDS, failure.code) ? ERROR_WORDS[failure.code as keyof typeof ERROR_WORDS] : undefined;
    return words(codeKey ?? "workbench.scene.step-failed");
  }
  function check(part: BlueprintPreviewPart, label: string) {
    const row = node("label"), box = node("input"); box.type = "checkbox"; box.checked = selection.has(part.part_id);
    box.disabled = state.accepted || part.decision === "skip"; row.className = "ob-label"; box.dataset.focus = part.part_id + label;
    box.addEventListener("change", () => {
      controls.select(part.part_id, box.checked); box.checked = selection.has(part.part_id);
    });
    row.append(box, document.createTextNode(label)); return row;
  }
  function renderPreview(part: BlueprintPreviewPart) {
    heading(main, titleOf(part));
    if (part.summary) main.append(node("p", name(part.summary)));
    const current = part.candidates.find(c => c.kind === "owner")?.current, details = node("dl");
    const key = part.proposal.kind === "setting" ? part.proposal.key : "";
    field(details, words("workbench.scene.current"), current?.state === "present" ? page.values.describe(key, current.value) : current?.state === "unavailable" ? current.reason : words("workbench.scene.unavailable"));
    if (current?.state === "present" && current.setting_source) field(details, words("workbench.scene.source"), words(SCENE_WORD[current.setting_source]));
    if (current?.state === "present" && current.value_unavailable) field(details, words("workbench.scene.status"), current.value_unavailable);
    if (part.decision === "reuse" || part.decision === "update") field(details, words("workbench.scene.action"), words(SCENE_WORD[part.decision]));
    if (part.proposal.kind === "setting") field(details, words("workbench.scene.proposed"), page.values.describe(part.proposal.key, part.proposal.value));
    field(details, words("workbench.scene.scope"), words(part.device_only ? "workbench.scene.device-only" : SCENE_WORD[part.layer]));
    for (const consequence of part.consequences) field(details, words("workbench.scene.impact"), words(SCENE_WORD[consequence]));
    main.append(details);
    if (part.decision === "skip") main.append(node("p", words(SCENE_WORD[part.reason])));
    else main.append(check(part, words("workbench.scene.include")));
    if (state.editing && part.proposal.kind === "setting" && (part.decision !== "skip" || part.reason === "value_unavailable" || part.reason === "invalid_proposal")) {
      const proposal = part.proposal, edit = node("details");
      const type = part.correction_type ?? typeof proposal.value;
      edit.append(node("summary", words("workbench.scene.edit")));
      if (type === "boolean") {
        const choice = page.values.options(words("workbench.scene.proposed"), "scene-boolean",
          [true, false].map(value => ({ value: String(value), label: printable(value) })), String(proposal.value));
        const save = button(words("workbench.scene.refresh"), () => controls.edit({ part_id: part.part_id, proposal: { ...proposal, value: choice.value() === "true" } }));
        edit.append(choice.field, save);
      } else {
        const value = node("textarea");
        value.className = "mw-input"; value.setAttribute("aria-label", words("workbench.scene.proposed"));
        value.value = printable(proposal.value);
        const save = button(words("workbench.scene.refresh"), async () => {
          const v = type === "string" ? value.value : JSON.parse(value.value);
          await controls.edit({ part_id: part.part_id, proposal: { ...proposal, value: v } });
        });
        edit.append(value, save);
      }
      main.append(edit);
    }
    const prev = button(words("workbench.scene.previous"), () => controls.move(cursor - 1)), next = button(words("workbench.scene.next"), () => controls.move(cursor + 1));
    prev.disabled ||= cursor === 0; next.disabled ||= cursor === parts.length - 1;
    aside.append(node("p", words("workbench.scene.position", { n: cursor + 1, total: parts.length })), prev, next);
    const list = node("details"); list.open = state.all; list.append(node("summary", words("workbench.scene.all")));
    list.addEventListener("toggle", () => { if (list.isConnected) controls.expand(list.open); });
    const choices = node("ul");
    for (const entry of parts) { const li = node("li"); li.append(check(entry, titleOf(entry))); choices.append(li); }
    list.append(choices); aside.append(list);
    const apply = button(state.accepted ? words("workbench.scene.continue") : words("workbench.scene.apply", { n: selection.size }), controls.submit, true);
    apply.disabled = !selection.size; bar.append(apply);
  }
  function renderResults() {
    heading(main, words("workbench.scene.results"));
    const unfinished = (step?: BlueprintApplyStep | UndoStep) => !step || ["not_started", "pending_verification", "failed", "needs_install", "needs_approval"].includes(step.state)
      || (step.state === "skipped" && step.reason === "owner_unavailable");
    const hasUndo = Boolean(undo || undone.size);
    let retry = false;
    for (const [index, part] of parts.entries()) {
      const step = hasUndo ? undone.get(part.part_id) : applied.get(part.part_id);
      const row = node("details"); row.open = unfinished(step); retry ||= row.open;
      const state = step?.state === "applied" && step.current ? step.current : step?.state ?? "not_started";
      // The owner may be offline or its new installation may no longer name the original setting.
      const title = part.title && "owner" in part.title && part.title.owner !== "workbench" && part.title.fallback === undefined
        ? name({ ...part.title, fallback: words("workbench.scene.position", { n: index + 1, total: parts.length }) }) : titleOf(part);
      row.append(node("summary", title + " · " + words(SCENE_WORD[state])));
      if (step?.state === "needs_approval" && targetProject) {
        const search = new URLSearchParams({ openPlugin: "home", homePage: step.page_id, homeVersion: String(step.version), homeApproval: step.approval_request_id });
        row.append(link(words("workbench.scene.needs_approval"), "/projects/" + encodeURIComponent(targetProject) + "/?" + search));
      }
      if (step?.state === "failed") row.append(node("p", failureWords(part, step.error)));
      if (step?.state === "skipped") row.append(node("p", words(SCENE_WORD[step.reason])));
      if (step?.state === "pending_verification" && step.current)
        row.append(node("p", page.words(step.current === "owner_replaced" ? "workbench.scene.pending-owner-replaced" : "workbench.scene.pending-owner-unavailable")));
      if (part.proposal.kind === "setting") row.append(node("p", words("workbench.scene.proposed") + " · " + page.values.describe(part.proposal.key, part.proposal.value)));
      main.append(row);
    }
    if (targetProject && project !== targetProject && adopted) {
      bar.append(state.targetCreated ? link(words("workbench.scene.open-target"), pageUrl(targetProject, { adoption: adopted }))
        : button(words("workbench.scene.continue"), controls.submit, true));
      return;
    }
    if (retry && state.accepted) bar.append(button(words("workbench.scene.continue"), () => undo ? controls.reverse(undo) : controls.submit(), true));
    if (adopted && !hasUndo) {
      aside.append(button(words("workbench.scene.revert"), () => controls.reverse("revert")), button(words("workbench.scene.remove"), () => controls.reverse("remove")));
    }
  }
  page.redraw(() => {
    if (state.results) renderResults();
    else if (parts[cursor]) renderPreview(parts[cursor]!);
    else main.append(node("p", words("workbench.scene.empty-parts")));
  });
}
