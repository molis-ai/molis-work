import { createImeGuard } from "@molis-ai/molis-work-plugin-sdk/browser";
import { listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { TODO_PLUGIN_ID, type TodoBatch, type TodoCandidate, type TodoMaterialFailure } from "../contract.js";
import { actionFor, batchNoteRef, todoReplyLabel, type ApplyAction } from "../shared.js";
import { arrive, make, readTodoPages, type CandidateChoice, type CandidateDecision, type TodoPage } from "./page.js";

const uiText = globalThis.t;
const NOT_ORGANIZED: Record<TodoMaterialFailure, string> = { quota: "todo.review.not-organized-quota", permission: "todo.review.not-organized-permission", other: "todo.review.not-organized-other" };
type FieldName = "title" | "due_date" | "due_time" | "planned_date" | "notes";
const fieldNames = (): Record<FieldName, string> => ({
  title: uiText.text("todo.field.title-name"), due_date: uiText.text("todo.field.due-date"), due_time: uiText.text("todo.field.due-time"), planned_date: uiText.text("todo.field.planned-date"), notes: uiText.text("todo.field.notes"),
});
const fieldValue = (page: TodoPage, field: string, value: string | null | undefined): string =>
  value === null || value === undefined || value === "" ? uiText.text("todo.review.empty-value") : field.endsWith("date") ? page.dayLabel(value) : String(value);

/** A copied batch keeps its candidates’ IDs. Its choices and edits belong to that copy alone. */
export const choiceKey = (batch: TodoBatch, id: string) => JSON.stringify([batch.batch_id, id]);

/** What a candidate's choice is now (made on first sight from the candidate's own preselection). */
export function choiceFor(page: TodoPage, batch: TodoBatch, candidate: TodoCandidate): CandidateChoice {
  const key = choiceKey(batch, candidate.candidate_id);
  let choice = page.state.choices.get(key);
  if (!choice) { choice = { picked: candidate.selected, edits: {}, accept: new Set(), editing: false }; page.state.choices.set(key, choice); }
  return choice;
}

/** What "apply" would do for the kept candidates, in words. */
export function applyLabel(page: TodoPage, batch: TodoBatch): string {
  const counts: Record<ApplyAction, number> = { add: 0, merge: 0, update: 0, complete: 0, reopen: 0 };
  for (const candidate of batch.candidates) if (!candidate.decision && choiceFor(page, batch, candidate).picked) counts[actionFor(candidate)] += 1;
  const parts: string[] = [];
  if (counts.add) parts.push(uiText.text("todo.review.apply-add", { count: counts.add }));
  if (counts.merge) parts.push(uiText.text("todo.review.apply-merge", { count: counts.merge }));
  if (counts.update) parts.push(uiText.text("todo.review.apply-update", { count: counts.update }));
  if (counts.complete) parts.push(uiText.text("todo.review.apply-complete", { count: counts.complete }));
  if (counts.reopen) parts.push(uiText.text("todo.review.apply-reopen", { count: counts.reopen }));
  return globalThis.format.list.text(parts);
}

/** The decisions for the candidates the person kept, with their edits and accepted protected fields. */
export function keptDecisions(page: TodoPage, batch: TodoBatch): CandidateDecision[] {
  return batch.candidates.filter(candidate => !candidate.decision && choiceFor(page, batch, candidate).picked).map(candidate => {
    const choice = choiceFor(page, batch, candidate);
    const decision: CandidateDecision = { candidate_id: candidate.candidate_id, action: actionFor(candidate) };
    const edits = { ...choice.edits }, title = edits.title?.trim();
    if (title) edits.title = title;
    else delete edits.title;
    if (Object.keys(edits).length) decision.edits = edits;
    if (choice.accept.size) decision.accept_protected = [...choice.accept];
    return decision;
  });
}

function existingText(page: TodoPage, candidate: TodoCandidate): string {
  const existing = candidate.existing;
  if (!existing) return "";
  const names = fieldNames();
  const changes = Object.entries(existing.changes).map(([field, value]) => `${names[field as FieldName]} ${fieldValue(page, field, value)}`);
  if (existing.relation === "same") return uiText.text("todo.review.existing-same", { title: existing.title });
  if (existing.relation === "update") return uiText.text("todo.review.existing-update", { title: existing.title, changes: listArg(changes) });
  if (existing.relation === "conflict") return changes.length
    ? uiText.text("todo.review.existing-conflict-changes", { title: existing.title, changes: listArg(changes) })
    : uiText.text("todo.review.existing-conflict", { title: existing.title });
  if (existing.relation === "maybe_done") return existing.reason
    ? uiText.text("todo.review.existing-maybe-done-reason", { title: existing.title, reason: existing.reason })
    : uiText.text("todo.review.existing-maybe-done", { title: existing.title });
  return changes.length ? uiText.text("todo.review.existing-reopen-changes", { title: existing.title, changes: listArg(changes) })
    : uiText.text("todo.review.existing-reopen", { title: existing.title });
}

function editorField(candidate: TodoCandidate, label: string, field: FieldName, value: string): HTMLElement {
  const wrap = make("label", "todo-field");
  const node = field === "title" ? Object.assign(make("textarea", "mw-textarea"), { rows: 1 }) : Object.assign(make("input", "mw-input"), { type: "date" });
  if (field === "title") node.dataset.fit = "";
  node.value = value;
  node.dataset.todoCandidateField = field;
  node.dataset.candidate = candidate.candidate_id;
  wrap.append(make("span", "", label), node);
  return wrap;
}

function renderCandidate(page: TodoPage, batch: TodoBatch, candidate: TodoCandidate): HTMLElement {
  const names = fieldNames();
  const kindNames: Record<TodoCandidate["kind"], string> = {
    request: uiText.text("todo.review.kind-request"), commitment: uiText.text("todo.review.kind-commitment"), waiting: uiText.text("todo.review.kind-waiting"), suggestion: uiText.text("todo.review.kind-suggestion"),
  };
  const decidedAs: Record<string, string> = {
    added: uiText.text("todo.review.done-added"), merged: uiText.text("todo.review.done-merged"), updated: uiText.text("todo.review.done-updated"), ignored: uiText.text("todo.review.done-ignored"),
  };
  const choice = choiceFor(page, batch, candidate), row = make("article", "todo-candidate");
  row.dataset.todoCandidate = candidate.candidate_id;
  if (candidate.decision || choice.submitting) row.setAttribute("data-dimmed", "");
  const pick = make("input", "mw-check");
  pick.type = "checkbox";
  pick.dataset.todoPickCandidate = candidate.candidate_id;
  pick.checked = !candidate.decision && choice.picked;
  pick.disabled = Boolean(candidate.decision);
  pick.setAttribute("aria-label", uiText.text("todo.row.select", { title: candidate.title }));
  const body = make("div", "todo-candidate-body"), head = make("div", "todo-candidate-head");
  head.append(make("span", `todo-candidate-kind todo-candidate-kind--${candidate.kind}`, kindNames[candidate.kind]), make("strong", "", choice.edits.title?.trim() || candidate.title));
  if (candidate.unverified) head.append(make("span", "todo-candidate-unverified", uiText.text("todo.review.unverified")));
  body.append(head);
  const facts = make("div", "todo-meta"), due = choice.edits.due_date !== undefined ? choice.edits.due_date : candidate.due_date;
  const when = due ? [page.dayLabel(due), candidate.due_time].filter(Boolean).join(" ") : "";
  if (due) facts.append(make("span", "todo-meta-part todo-meta-part--due", candidate.due_phrase && due === candidate.due_date
    ? uiText.text("todo.review.due-phrase", { date: when, phrase: candidate.due_phrase }) : uiText.text("todo.quick.due", { date: when })));
  facts.append(make("span", "todo-meta-part", candidate.kind === "waiting"
    ? uiText.text("todo.review.waiting-who", { who: candidate.waiting?.who || uiText.text("todo.review.someone") })
    : uiText.text(candidate.owner.stated ? "todo.review.owner" : "todo.review.unsure", { who: candidate.owner.value || uiText.text("todo.actor.you") })));
  if (candidate.topic) facts.append(make("span", "todo-meta-part", candidate.topic));
  const planned = choice.edits.planned_date;
  if (planned) facts.append(make("span", "todo-meta-part", uiText.text("todo.quick.planned", { date: page.dayLabel(planned) })));
  else if (actionFor(candidate) === "add" && candidate.suggested_date && candidate.suggested_date !== due && !candidate.decision) {
    const suggest = make("button", "mw-btn mw-btn--link todo-candidate-suggest", uiText.text("todo.review.suggest-day", { day: page.dayLabel(candidate.suggested_date) }));
    suggest.type = "button";
    suggest.dataset.todoCandidateSuggest = candidate.candidate_id;
    facts.append(suggest);
  }
  body.append(facts);
  if (candidate.why) body.append(make("p", "todo-candidate-why", candidate.why));
  if (candidate.existing) {
    body.append(make("p", `todo-candidate-existing todo-candidate-existing--${candidate.existing.relation}`, existingText(page, candidate)));
    const action = actionFor(candidate);
    const replacements = action === "update" || action === "reopen" ? candidate.existing.protected : [];
    for (const entry of replacements) {
      const label = make("label", "mw-check-row todo-candidate-protected"), box = make("input", "mw-check");
      box.type = "checkbox";
      box.dataset.todoAcceptProtected = candidate.candidate_id;
      box.dataset.field = entry.field;
      box.checked = choice.accept.has(entry.field);
      box.disabled = Boolean(candidate.decision);
      label.append(box, make("span", "", uiText.text("todo.review.protected", { field: names[entry.field], value: fieldValue(page, entry.field, entry.value) })));
      body.append(label);
    }
  }
  if (candidate.unverified) body.append(make("p", "todo-candidate-uncertain", uiText.text("todo.review.unverified-hint")));
  for (const entry of candidate.evidence) {
    const quote = make("blockquote", "todo-candidate-evidence", uiText.text("common.punctuation.quoted", { value: entry.excerpt })), material = batch.materials[entry.material - 1];
    quote.append(make("small", "", ` — ${material ? (material.title || uiText.text("todo.batch.material-fallback", { n: material.index })) : uiText.text("todo.source.material")}`));
    body.append(quote);
  }
  if (candidate.uncertain.length) body.append(make("p", "todo-candidate-uncertain", uiText.text("todo.review.uncertain", { details: listArg(candidate.uncertain) })));
  if (choice.editing && !candidate.decision) {
    const editor = make("div", "todo-candidate-editor");
    editor.append(
      editorField(candidate, uiText.text("todo.field.what"), "title", choice.edits.title ?? candidate.title),
      editorField(candidate, uiText.text("todo.field.due-date"), "due_date", due || ""),
      editorField(candidate, uiText.text("todo.field.planned-date-long"), "planned_date", planned || ""),
    );
    body.append(editor);
  }
  const actions = make("div", "todo-candidate-actions");
  if (candidate.decision) actions.append(make("span", `mw-status mw-status--${candidate.decision.action === "ignored" ? "quiet" : "done"}`, decidedAs[candidate.decision.action]));
  else {
    if (actionFor(candidate) === "add") {
      const edit = make("button", "mw-btn mw-btn--ghost", choice.editing ? uiText.text("todo.review.collapse") : uiText.text("todo.review.edit"));
      edit.type = "button";
      edit.dataset.todoCandidateEditToggle = candidate.candidate_id;
      actions.append(edit);
    }
    const ignore = make("button", "mw-btn mw-btn--ghost", uiText.text("todo.review.ignore"));
    ignore.type = "button";
    ignore.dataset.todoCandidateIgnore = candidate.candidate_id;
    actions.append(ignore);
  }
  row.append(pick, body, actions);
  if (choice.submitting) row.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLButtonElement>("input,textarea,button").forEach(control => { control.disabled = true; });
  return row;
}

function renderBatchSection(page: TodoPage, batch: TodoBatch): HTMLElement {
  const section = make("section", "todo-batch-review"), head = make("header", "todo-batch-head");
  section.dataset.todoBatchReview = batch.batch_id;
  const open = batch.candidates.filter(candidate => !candidate.decision).map(candidate => choiceFor(page, batch, candidate));
  const submitting = open.filter(choice => choice.submitting);
  head.append(make("h2", "", batch.title || uiText.text("todo.batch.default-title", { count: batch.materials.length })),
    make("small", "", `${uiText.text("todo.review.open-count", { count: open.length })} · ${page.timeLabel(batch.created_at)}`));
  section.append(head);
  const noteLines = batch.note_entries
    ? batch.note_entries.map(entry => globalThis.say.text({ owner: TODO_PLUGIN_ID, ...batchNoteRef(entry, entry.kind === "material_unreadable" ? uiText.text("todo.batch.material-fallback", { n: entry.index }) : undefined) }))
    : batch.notes;
  for (const line of noteLines) section.append(make("p", "todo-muted", line));
  const read = make("details", "todo-batch-materials");
  read.append(make("summary", "", uiText.text("todo.review.read-count", { count: batch.materials.length })));
  for (const material of batch.materials) {
    const matTitle = material.title || uiText.text("todo.batch.material-fallback", { n: material.index });
    read.append(make("p", "todo-muted", material.read === "read" ? matTitle : uiText.text(
      material.read === "truncated" ? "todo.review.partly-read" : material.failure ? NOT_ORGANIZED[material.failure] : "todo.review.not-read", { title: matTitle })));
  }
  section.append(read);
  for (const reply of batch.raw_replies ?? []) {
    const raw = make("details", "todo-batch-raw");
    raw.dataset.todoRawReply = "";
    const { key, titles } = todoReplyLabel(batch, reply, n => uiText.text("todo.batch.material-fallback", { n }));
    raw.append(make("summary", "", uiText.text(key, { materials: listArg(titles) })), make("pre", "", reply.text));
    section.append(raw);
    if (reply.truncated) section.append(make("p", "todo-muted", uiText.text("common.model.answer-truncated")));
  }
  for (const candidate of batch.candidates) section.append(renderCandidate(page, batch, candidate));
  if (batch.reference_only.length) {
    const reference = make("details", "todo-batch-reference");
    reference.append(make("summary", "", uiText.text("todo.review.reference-count", { count: batch.reference_only.length })));
    for (const entry of batch.reference_only) reference.append(make("p", "todo-muted", `${entry.summary} — ${batch.materials[entry.material - 1]?.title ?? ""}`));
    section.append(reference);
  }
  const foot = make("footer", "todo-batch-foot"), label = applyLabel(page, batch);
  const apply = make("button", "mw-btn mw-btn--primary", label || uiText.text("todo.review.pick-first"));
  apply.type = "button";
  apply.dataset.todoApply = batch.batch_id;
  apply.disabled = !label || submitting.some(choice => choice.picked);
  const rest = open.filter(choice => !choice.picked).length;
  const ignoreRest = make("button", "mw-btn mw-btn--ghost", uiText.text("todo.review.ignore-rest", { count: rest }));
  ignoreRest.type = "button";
  ignoreRest.dataset.todoIgnoreRest = batch.batch_id;
  ignoreRest.hidden = rest === 0;
  ignoreRest.disabled = submitting.some(choice => !choice.picked);
  const close = make("button", "mw-btn mw-btn--ghost", uiText.text("todo.review.put-away"));
  close.type = "button";
  close.dataset.todoCloseBatch = batch.batch_id;
  close.disabled = submitting.length > 0 || page.state.closingBatches.has(batch.batch_id);
  foot.append(apply, ignoreRest, close);
  section.append(foot);
  return section;
}

function paintBatches(page: TodoPage, redraw: boolean): void {
  const { el, state } = page;
  const waiting = state.batches.reduce((sum, batch) => sum + batch.candidates.filter(candidate => !candidate.decision).length, 0);
  el.reviewToggle.hidden = !state.batches.length && state.view !== "review";
  el.reviewToggle.textContent = (el.reviewToggle.dataset.todoViewLabel ?? "") + (waiting ? ` ${waiting}` : "");
  if (state.view === "review" && redraw) page.renderReview();
}

/** A successful write carries the updated batch. A failed reread must not leave handled suggestions actionable. */
export function showAppliedBatch(page: TodoPage, batch: TodoBatch): void {
  const { batches } = page.state;
  const index = batches.findIndex(current => current.batch_id === batch.batch_id);
  if (index < 0 || batches[index]!.revision >= batch.revision) return;
  if (batch.status === "done") batches.splice(index, 1);
  else batches[index] = batch;
  paintBatches(page, true);
}

/** Organizing results waiting for the person: each candidate with its evidence, what applying it would do, and the choices to make. */
export function installReview(page: TodoPage): void {
  const { el, state } = page;
  const ime = createImeGuard(), { signal } = page.host.scope;
  ime.bind(el.reviewEl, signal);
  let deferred = false;
  const resume = () => {
    if (!deferred) return;
    deferred = false;
    requestAnimationFrame(() => { if (!signal.aborted) page.renderReview(); });
  };
  el.reviewEl.addEventListener("compositionend", resume, { signal });
  el.reviewEl.addEventListener("focusout", resume, { signal });
  const drawReview = () => {
    if (ime.active()) { deferred = true; return; }
    const field = document.activeElement?.closest<HTMLInputElement | HTMLTextAreaElement>("[data-todo-candidate-field]");
    const batchId = field?.closest<HTMLElement>("[data-todo-batch-review]")?.dataset.todoBatchReview;
    el.reviewEl.replaceChildren();
    if (!state.batches.length) {
      const none = make("div", "mw-empty");
      none.append(make("strong", "", uiText.text("todo.review.none-title")), make("p", "", uiText.text("todo.review.none-text")));
      el.reviewEl.append(none);
      return;
    }
    for (const batch of state.batches) el.reviewEl.append(renderBatchSection(page, batch));
    if (state.focusBatch) {
      const target = el.reviewEl.querySelector<HTMLElement>(`[data-todo-batch-review="${CSS.escape(state.focusBatch)}"]`);
      if (target) { target.scrollIntoView({ block: "start" }); arrive(target); }
      state.focusBatch = "";
    } else if (field && batchId && field.dataset.candidate && field.dataset.todoCandidateField) {
      const next = el.reviewEl.querySelector<HTMLInputElement | HTMLTextAreaElement>(
        `[data-todo-batch-review="${CSS.escape(batchId)}"] [data-candidate="${CSS.escape(field.dataset.candidate)}"][data-todo-candidate-field="${CSS.escape(field.dataset.todoCandidateField)}"]`,
      );
      next?.focus({ preventScroll: true });
      if (field.selectionStart !== null) next?.setSelectionRange(field.selectionStart, field.selectionEnd, field.selectionDirection ?? undefined);
    }
  };
  page.renderReview = () => page.settled(drawReview);
  page.loadBatches = async (signal) => {
    const seq = ++state.batchSeq;
    const batches = await readTodoPages<TodoBatch>(page.request, "/organize", signal);
    if (seq !== state.batchSeq || signal?.aborted) return;
    const redraw = !signal || state.focusBatch || JSON.stringify(batches) !== JSON.stringify(state.batches);
    state.batches = batches;
    paintBatches(page, Boolean(redraw));
  };
}
