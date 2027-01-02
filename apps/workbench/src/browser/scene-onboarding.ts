import type { JsonValue } from "@molis-ai/molis-work-contracts/platform/json";
import type { OwnedTextRef, TextRef, UiRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import type {
  BlueprintAdoptionApplyInput, BlueprintAdoptionApplyResult, BlueprintAdoptionPreviewResult, BlueprintAdoptionReadResult,
  BlueprintAdoptionTarget, BlueprintAdoptionUndoResult, BlueprintApplyStep, BlueprintDraftResult, BlueprintLibraryResult,
  BlueprintPreviewChange, BlueprintPreviewPart, BlueprintStepError, UndoStep,
} from "@molis-ai/molis-work-contracts/services/blueprints";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { readEventStream } from "./browser-utils.js";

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
  needs_connection: "workbench.scene.needs_connection",
  needs_choice: "workbench.scene.needs_choice",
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
  create: "workbench.scene.create",
  not_installed: "workbench.scene.not_installed",
  value_unavailable: "workbench.scene.value_unavailable",
  owner_unavailable: "workbench.scene.owner_unavailable",
  dependency_unmet: "workbench.scene.dependency_unmet",
  revision_changed: "workbench.scene.revision_changed",
  reused: "workbench.scene.reused",
  shared: "workbench.scene.shared",
  no_revert: "workbench.scene.no_revert",
} as const;

export const unfinishedSceneStep = (step?: BlueprintApplyStep | UndoStep) => !step || ["not_started", "pending_verification", "failed", "needs_install", "needs_connection"].includes(step.state)
  || (step.state === "skipped" && step.reason === "owner_unavailable");

type Words = (key: string, args?: Record<string, string | number>) => string;

/** Only the scene document needs these presentations. */
export function sceneSettingValues(words: (key: string) => string) {
  const locale = () => document.documentElement.lang;
  function describe(key: string, value: JsonValue) {
    if (typeof value === "boolean") return words(value ? "workbench.scene.on" : "workbench.scene.off");
    if (typeof value === "string") return value;
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      if (key === "assistant.lookback" && typeof value.count === "number") {
        const unit = value.unit === "hours" ? "hour" : value.unit === "days" ? "day" : value.unit === "weeks" ? "week" : undefined;
        if (unit) return new Intl.NumberFormat(locale(), { style: "unit", unit, unitDisplay: "long" }).format(value.count);
      }
    }
    return JSON.stringify(value, null, 2);
  }
  // Clone the component-board radio group so scope and boolean choices use the same keyboard-accessible control.
  function options(legend: string, name: string, items: readonly { value: string; label: string }[], initial: string) {
    const template = document.querySelector<HTMLTemplateElement>("[data-scene-options]")!;
    const field = template.content.firstElementChild!.cloneNode(true) as HTMLFieldSetElement;
    const row = field.querySelector("label")!;
    row.remove();
    field.querySelector("legend")!.textContent = legend;
    for (const item of items) {
      const label = row.cloneNode(true) as HTMLLabelElement;
      const input = label.querySelector("input")!;
      input.name = name; input.value = item.value; input.checked = item.value === initial;
      label.querySelector("span")!.textContent = item.label;
      field.append(label);
    }
    return { field, value: () => field.querySelector<HTMLInputElement>("input:checked")?.value ?? "" };
  }
  return { describe, options };
}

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
  // Inputs belong to this draft only. A successful preview acknowledges the submitted value, not any later edits.
  const inputs = new Map<string, string>();
  const pending = (part: BlueprintPreviewPart) => part.proposal.kind === "setting" && inputs.has(part.part_id)
    && inputs.get(part.part_id) !== (typeof part.proposal.value === "boolean" ? String(part.proposal.value) : printable(part.proposal.value));
  const titleOf = (part: BlueprintPreviewPart) => part.title ? name(part.title) : part.proposal.kind === "setting" ? part.proposal.key : part.part_id;
  function sceneContext(title: TextRef, purpose?: TextRef) {
    const context = frame.querySelector<HTMLElement>("[data-scene-context]")!, lead = frame.querySelector<HTMLElement>("[data-scene-purpose]")!;
    context.textContent = name(title); context.hidden = false;
    lead.textContent = purpose ? name(purpose) : ""; lead.hidden = !lead.textContent || lead.textContent === context.textContent;
  }
  function empty() { main.replaceChildren(); aside.replaceChildren(); bar.replaceChildren(); }
  function heading(parent: HTMLElement, text: string) { const h = node("h2", text); h.tabIndex = -1; parent.append(h); return h; }
  function field(parent: HTMLElement, label: string, value: string) { const dt = node("dt", label), dd = node("dd", value); parent.append(dt, dd); }
  function chooseTarget(current: BlueprintDraftResult["draft"], show: (dest: BlueprintAdoptionTarget, stillChosen: () => boolean) => Promise<void>) {
    empty(); sceneContext(current.blueprint.title, current.blueprint.purpose?.work); heading(main, words("workbench.scene.scope"));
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
      await show(dest, () => scope.value() === dest.kind && (dest.kind !== "new_project" || title.value.trim() === dest.display_name));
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
      if (active.tagName === "TEXTAREA" && same?.tagName === "TEXTAREA" && same.closest("details")?.open) {
        const before = active as HTMLTextAreaElement, after = same as HTMLTextAreaElement;
        after.focus();
        after.setSelectionRange(before.selectionStart, before.selectionEnd, before.selectionDirection);
        return;
      }
      (oldHeading === heading?.textContent ? same ?? heading : heading)?.focus();
    }
  }
  return { words, say, values, frame, project, error, main, aside, bar, name, node, pageUrl, button, link, printable, inputs, pending, titleOf, sceneContext, heading, field, chooseTarget, library, redraw };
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
  function failureWords(failure: BlueprintStepError): string {
    const fallback = words("workbench.scene.step-failed");
    if (!failure.text_key) return fallback;
    return say({ owner: failure.text_owner ?? "workbench", key: failure.text_key, args: textArgs(failure.text_args ?? {}), fallback });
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
    const unavailableReason = current?.state === "unavailable"
      ? (current.reason && current.reason in SCENE_WORD ? words(SCENE_WORD[current.reason as keyof typeof SCENE_WORD]) : words("workbench.scene.unavailable"))
      : words("workbench.scene.unavailable");
    // Only a setting has a value to compare; what the other parts do is said by the action below.
    if (key) field(details, words("workbench.scene.current"), current?.state === "present" ? page.values.describe(key, current.value) : unavailableReason);
    if (current?.state === "present" && current.setting_source) field(details, words("workbench.scene.source"), words(SCENE_WORD[current.setting_source]));
    if (current?.state === "present" && current.value_unavailable) {
      field(details, words("workbench.scene.status"), current.value_unavailable in SCENE_WORD ? words(SCENE_WORD[current.value_unavailable as keyof typeof SCENE_WORD]) : words("workbench.scene.value_unavailable"));
    }
    if (part.decision !== "skip" && part.decision !== "needs_install") field(details, words("workbench.scene.action"), words(SCENE_WORD[part.decision]));
    if (part.proposal.kind === "setting") field(details, words("workbench.scene.proposed"), page.values.describe(part.proposal.key, part.proposal.value));
    field(details, words("workbench.scene.scope"), words(part.device_only ? "workbench.scene.device-only" : SCENE_WORD[part.layer]));
    for (const consequence of part.consequences) field(details, words("workbench.scene.impact"), words(SCENE_WORD[consequence]));
    main.append(details);
    if (part.decision === "skip") main.append(node("p", words(SCENE_WORD[part.reason])));
    else main.append(check(part, words("workbench.scene.include")));
    if (state.editing && part.proposal.kind === "setting" && (part.decision !== "skip" || part.reason === "value_unavailable" || part.reason === "invalid_proposal")) {
      const proposal = part.proposal, edit = node("details");
      const type = part.correction_type ?? typeof proposal.value;
      const input = page.inputs.get(part.part_id);
      edit.open = page.pending(part);
      edit.append(node("summary", words("workbench.scene.edit")));
      if (type === "boolean") {
        const choice = page.values.options(words("workbench.scene.proposed"), "scene-boolean",
          [true, false].map(value => ({ value: String(value), label: printable(value) })), input ?? String(proposal.value));
        choice.field.addEventListener("change", () => page.inputs.set(part.part_id, choice.value()));
        const save = button(words("workbench.scene.refresh"), () => controls.edit({ part_id: part.part_id, proposal: { ...proposal, value: choice.value() === "true" } }));
        edit.append(choice.field, save);
      } else {
        const value = node("textarea");
        value.className = "mw-input"; value.setAttribute("aria-label", words("workbench.scene.proposed"));
        value.dataset.focus = "setting:" + part.part_id;
        value.value = input ?? printable(proposal.value);
        value.addEventListener("input", () => page.inputs.set(part.part_id, value.value));
        const save = button(words("workbench.scene.refresh"), async () => {
          let v: JsonValue;
          try { v = type === "string" ? value.value : JSON.parse(value.value); }
          catch { throw new Error(words("workbench.scene.invalid_proposal")); }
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
    const hasUndo = Boolean(undo || undone.size);
    let retry = false;
    for (const [index, part] of parts.entries()) {
      const step = hasUndo ? undone.get(part.part_id) : applied.get(part.part_id);
      const row = node("details"); row.open = unfinishedSceneStep(step); retry ||= row.open;
      const stepState = step?.state === "applied" && step.current ? step.current : step?.state ?? "not_started";
      // The owner may be offline or its new installation may no longer name the original setting.
      const title = part.title && "owner" in part.title && part.title.owner !== "workbench" && part.title.fallback === undefined
        ? name({ ...part.title, fallback: words("workbench.scene.position", { n: index + 1, total: parts.length }) }) : titleOf(part);
      const kept = step?.state === "skipped" && (step.reason === "revision_changed" || step.reason === "shared");
      row.append(node("summary", title + " · " + words(SCENE_WORD[kept ? step.reason : stepState])));
      if (step?.state === "needs_connection") row.append(link(words("workbench.scene.connect"), "/settings/connections"));
      if (step?.state === "failed") row.append(node("p", failureWords(step.error)));
      if (step?.state === "skipped" && !kept) row.append(node("p", words(SCENE_WORD[step.reason])));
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
      aside.append(node("p", words("workbench.scene.undo-scope")),
        button(words("workbench.scene.revert"), () => controls.reverse("revert")), button(words("workbench.scene.remove"), () => controls.reverse("remove")));
    }
  }
  page.redraw(() => {
    if (state.results) renderResults();
    else if (parts[cursor]) renderPreview(parts[cursor]!);
    else main.append(node("p", words("workbench.scene.empty-parts")));
  });
}

function connectSceneStream(
  request: UiRequest, readStream: typeof readEventStream, url: string,
  loadError: string, endedError: string,
  onMessage: (raw: string, event: string) => void, onFailure: (error: unknown) => void,
): AbortController {
  const connection = new AbortController();
  void (async () => {
    try {
      const response = await request<Response>(url, { as: "response", signal: connection.signal, headers: { accept: "text/event-stream" } });
      if (!response.ok || !response.body) throw new Error(loadError);
      await readStream(response.body, { message(raw, event) { if (!connection.signal.aborted) onMessage(raw, event); } });
      if (!connection.signal.aborted) throw new Error(endedError);
    } catch (e) {
      if (!connection.signal.aborted) onFailure(e);
    }
  })();
  return connection;
}

export function sceneOnboarding(request: UiRequest, readStream: typeof readEventStream,
  words: Words, say: (ref: OwnedTextRef) => string, makePage: typeof sceneReviewPage, renderReview: typeof renderSceneReview,
  settingValues: typeof sceneSettingValues) {
  const page = makePage(words, say, action, settingValues(words));
  const { frame, project, error, button, pageUrl, sceneContext } = page;
  const api = (project ? "/projects/" + encodeURIComponent(project) : "") + "/api/blueprints/";
  const params = new URLSearchParams(location.search);
  let busy = false, cursor = 0, all = false, stream: AbortController | undefined, adopted = "", viewingResult = false, targetCreated = false;
  let draft: BlueprintDraftResult["draft"] | undefined, preview: BlueprintAdoptionPreviewResult | undefined;
  let target: BlueprintAdoptionTarget, selection = new Set<string>(), changes: BlueprintPreviewChange[] = [];
  let original: BlueprintAdoptionApplyInput | undefined, targetProject: string | undefined;
  let undo: { operation: "remove" | "revert"; request_id: string } | undefined;
  const applied = new Map<string, BlueprintApplyStep>(), undone = new Map<string, UndoStep>();

  function report(e: unknown) { error.hidden = false; request.show(error, e, words("workbench.scene.load-error")); }
  async function action(run: () => Promise<void> | void) {
    if (busy) return;
    busy = true; error.hidden = true; frame.setAttribute("aria-busy", "true");
    let succeeded = false;
    try { await run(); succeeded = true; }
    catch (e) { report(e); }
    finally { busy = false; frame.setAttribute("aria-busy", "false"); if (succeeded && preview) draw(); }
  }
  function edit(change: BlueprintPreviewChange) {
    return showPreview(draft!, target, changes.filter(c => c.part_id !== change.part_id).concat(change));
  }
  function draw(): void {
    if (!preview) return;
    renderReview(page, { parts: preview.parts, cursor, selection, editing: Boolean(draft && !original),
      accepted: Boolean(original), adopted, destination: targetProject, targetCreated, undo: undo?.operation, applied, undone, all, results: viewingResult }, {
      select(id, checked) {
        if (busy) return;
        if (checked) selection.add(id); else selection.delete(id);
        rememberReview(); draw();
      },
      move(index) { cursor = index; rememberReview(); },
      expand(value) { all = value; },
      edit, submit, reverse,
    });
  }
  function setStatus(status: BlueprintAdoptionReadResult) {
    for (const step of status.apply_steps) applied.set(step.part_id, step);
    undo = status.latest_undo ?? undefined;
    undone.clear();
    for (const step of status.latest_undo?.steps ?? []) undone.set(step.part_id, step);
  }
  function remember(id: string, destination?: string | null) {
    adopted = id; targetProject = destination ?? undefined; viewingResult = true;
    history.replaceState(null, "", pageUrl(project, { adoption: id }));
  }
  function rememberReview() {
    if (preview && !adopted) history.replaceState({ cursor, part_ids: [...selection], request: original },
      "", pageUrl(project, { preview: preview.preview_id }));
  }
  function watch(id: string, opening?: "adoption" | "preview") {
    stream?.abort();
    const url = api + "events?id=" + encodeURIComponent(id) + (opening ? "&open=" + opening : "");
    stream = connectSceneStream(request, readStream, url, words("workbench.scene.load-error"), words("workbench.scene.stream-ended"), (raw, event) => {
      const data = JSON.parse(raw);
      if (event === "snapshot" && data.preview) {
        preview = data.preview;
        if (data.record) sceneContext(data.record.title);
        else if (data.draft) { restoreReview(data.preview, data.draft); return; }
      }
      if (event === "snapshot" && data.record) {
        if (data.target_created !== undefined) targetCreated = data.target_created;
        original = data.record.request; remember(data.record.adoption_id, data.record.target.project_id);
        if (data.status) setStatus(data.status);
      } else if (event === "target" || event === "progress") {
        if (data.target_created) targetCreated = true;
        remember(data.adoption_id, data.project_id);
        if (data.kind === "apply") applied.set(data.step.part_id, data.step);
        if (data.kind === "undo") { undo = data.undo; undone.set(data.step.part_id, data.step); }
      } else return;
      draw();
    }, e => { report(e); error.append(button(words("workbench.scene.reconnect"), () => watch(id, opening))); });
  }
  async function submit() {
    if (!preview) return;
    if (!original) {
      const waiting = preview.parts.findIndex(part => selection.has(part.part_id) && page.pending(part));
      if (waiting !== -1) {
        cursor = waiting; rememberReview(); draw();
        page.main.querySelector<HTMLElement>("details textarea, details input:checked")?.focus();
        throw new Error(words("workbench.scene.preview-edit-first"));
      }
    }
    original ??= { preview_id: preview.preview_id, part_ids: [...selection], request_id: crypto.randomUUID() };
    rememberReview(); draw();
    const done = await request<BlueprintAdoptionApplyResult>(api + "apply", { body: original });
    if (preview.target.kind === "new_project") targetCreated = true;
    remember(done.adoption_id, done.target.kind === "project" ? done.target.project_id : undefined);
    for (const step of done.steps) applied.set(step.part_id, step);
  }
  async function reverse(op: "revert" | "remove") {
    const attempt = undo ?? { operation: op, request_id: adopted + ":" + op };
    try {
      const done = await request<BlueprintAdoptionUndoResult>(api + attempt.operation, { body: { adoption_id: adopted, request_id: attempt.request_id } });
      undo = done.undo;
      for (const step of done.undo.steps) undone.set(step.part_id, step);
    } catch (failure) {
      if (preview) watch(preview.preview_id);
      throw failure;
    }
  }
  async function showPreview(current: BlueprintDraftResult["draft"], dest: BlueprintAdoptionTarget, edits: BlueprintPreviewChange[], stillChosen?: () => boolean) {
    const change = edits.at(-1);
    const sent = change && page.inputs.get(change.part_id);
    const result = await request<BlueprintAdoptionPreviewResult>(api + "preview", { body: {
      source: current.source, target: dest, part_ids: current.blueprint.parts.map(p => p.part_id), changes: edits,
    } });
    if (adopted || draft?.source.draft_id !== current.source.draft_id || draft.source.revision !== current.source.revision) return;
    if (stillChosen && !stillChosen()) throw new Error(words("workbench.scene.target-changed"));
    const edited = change && result.parts.find(p => p.part_id === change.part_id);
    if (edited && edited.decision === "skip" && edited.reason === "invalid_proposal") throw new Error(words("workbench.scene.invalid_proposal"));
    if (edited && page.inputs.get(edited.part_id) === sent) page.inputs.delete(edited.part_id);
    target = dest; preview = result; changes = edits; original = undefined;
    if (!change) { page.inputs.clear(); cursor = 0; selection = new Set(result.parts.filter(p => p.decision !== "skip").map(p => p.part_id)); }
    else selection = new Set(result.parts.filter(p => p.decision !== "skip" && selection.has(p.part_id)).map(p => p.part_id));
    rememberReview(); watch(result.preview_id);
  }
  function chooseTarget(current: BlueprintDraftResult["draft"]) {
    page.chooseTarget(current, (dest, stillChosen) => showPreview(current, dest, [], stillChosen));
  }
  async function start() {
    const draftId = params.get("draft"), adoptionId = params.get("adoption"), previewId = params.get("preview");
    if (draftId) {
      draft = (await request<BlueprintDraftResult>(api + "draft?id=" + encodeURIComponent(draftId))).draft; chooseTarget(draft); return;
    }
    if (adoptionId || previewId) { watch((adoptionId ?? previewId)!, adoptionId ? "adoption" : "preview"); return; }
    page.library(await request<BlueprintLibraryResult>(api + "library"),
      (list, cursor) => request<BlueprintLibraryResult>(api + "library?" + new URLSearchParams({ [list + "_cursor"]: cursor })));
  }
  function restoreReview(savedPreview: BlueprintAdoptionPreviewResult, current: BlueprintDraftResult["draft"]) {
    preview = savedPreview; target = preview.target; draft = current;
    sceneContext(draft.blueprint.title, draft.blueprint.purpose?.work);
    if (savedPreview.source.kind !== "draft" || draft.source.draft_id !== savedPreview.source.draft_id || draft.source.revision !== savedPreview.source.revision) {
      stream?.abort(); page.inputs.clear(); preview = undefined; chooseTarget(draft); return;
    }
    changes = preview.parts.map(p => ({ part_id: p.part_id, proposal: p.proposal }));
    const saved = history.state;
    selection = new Set(preview.parts.filter(p => p.decision !== "skip" && (!Array.isArray(saved?.part_ids) || saved.part_ids.includes(p.part_id))).map(p => p.part_id));
    cursor = Number.isInteger(saved?.cursor) && preview.parts[saved.cursor] ? saved.cursor : 0;
    original = saved?.request?.preview_id === savedPreview.preview_id ? saved.request : undefined;
    draw();
  }
  addEventListener("pagehide", () => { stream?.abort(); });
  void start().catch(report);
}
