import type { JudgmentRuleAuthoringCatalog as Catalog, JudgmentRuleRecord as Rule } from "@molis-ai/molis-work-contracts/modules/functions";
import { actionButton, element as el } from "../elements.js";
import { createContext, createFields, type Context, type Fields, type Host } from "./context.js";
import { createView, type View } from "./view.js";

const USE_FIELDS = ["use_id", "use_owner"];

/** A plugin's rule also comes with its name in the page's language. */
const ruleTitle = (rec: Rule & { readonly title?: string }) => rec.title || rec.name || globalThis.t.text("workbench.index.untitled");
const functionMeta = (rec: Rule) => {
  const bits = [];
  const line = String(rec.instructions || "").trim().split("\n")[0].trim();
  if (line) bits.push(line);
  if (rec.primitive === "choice" && Array.isArray(rec.criteria) && rec.criteria.length)
    bits.push(globalThis.t.text("workbench.judgment-rules-client.options", { count: rec.criteria.length }));
  if (rec.primitive === "score" && Array.isArray(rec.criteria) && rec.criteria.length)
    bits.push(globalThis.t.text("workbench.judgment-rules-client.levels", { count: rec.criteria.length }));
  if ((rec.samples || []).length)
    bits.push(globalThis.t.text("workbench.judgment-rules-client.samples", { count: rec.samples.length }));
  if (rec.last_preview) bits.push(globalThis.t.text("workbench.judgment-rules-client.tried"));
  return bits.join(" · ") || globalThis.t.text("workbench.judgment-rules-client.no-description-yet");
};
const recreateBody = (rec: Rule) => ({
  definition: {
    name: rec.name,
    function_key: rec.function_key,
    primitive: rec.primitive || "choice",
    instructions: rec.instructions,
    criteria: rec.criteria,
    use_id: rec.use_id ?? null,
    use_owner: rec.use_owner ?? null,
    subject_kinds: rec.subject_kinds || [],
    option_map: rec.option_map || {},
    action_map: rec.action_map || {},
  },
  samples: (rec.samples || []).map((sample) => ({ id: sample.id, label: sample.label, input: sample.input })),
});
const restoreFocusAt = (root: Element, selector: string, atIndex: number, fallback?: HTMLElement | null) => {
  const buttons = [...root.querySelectorAll<HTMLElement>(selector)];
  (buttons[atIndex] ?? buttons[buttons.length - 1] ?? fallback)?.focus({ preventScroll: true });
};

function kindChip(kind: string) {
  const chip = el(
    "span",
    "mw-status plugin-stage-kind",
    kind === "noul"
      ? globalThis.t.text("workbench.client-records.yes-no")
      : kind === "score"
        ? globalThis.t.text("workbench.client-records.rating")
        : globalThis.t.text("workbench.client-records.choice"),
  );
  chip.dataset.kind = kind;
  return chip;
}

function paintRuleList(context: Context) {
  const { editor, rowsEl, empty, destTitle } = context;
  empty.hidden = editor.records.length > 0;
  rowsEl.replaceChildren();
  editor.records.forEach((rec) => {
    const item = el("article", "mw-stage-item");
    const row = el("button", "mw-stage-entry directory-list-row" + (editor.sel?.id === rec.id ? " is-selected" : ""), null, { type: "button" });
    row.dataset.functionId = rec.id;
    row.setAttribute("aria-selected", String(editor.sel?.id === rec.id));
    const leading = el("span", "mw-stage-leading");
    leading.append(el("strong", "", ruleTitle(rec), { title: ruleTitle(rec) }));
    const chip = kindChip(rec.primitive || "choice");
    const meta = functionMeta(rec);
    row.append(leading, chip, el("span", "plugin-stage-fact", destTitle(rec), { title: destTitle(rec) }), el("span", "plugin-stage-meta", meta, { title: meta }));
    item.append(row);
    rowsEl.append(item);
  });
}

function showRecordNote(context: Context, unfilledNote: () => string, text: unknown, isError: boolean) {
  if ((text as { code?: string } | null)?.code === "functions.would_become_incomplete") {
    text = unfilledNote();
    isError = false;
  }
  const aim = context.workspace.hidden ? context.bench.querySelector<HTMLElement>("[data-functions-list-note]")! : context.note;
  if (!aim) return;
  aim.hidden = !text;
  if (isError && text && typeof text === "object") molisWorkRequest.show(aim, text);
  else aim.textContent = String(text || "");
  aim.classList.toggle("is-error", Boolean(isError && text));
}

function offerRecordUndo(
  context: Context,
  showNote: (text: unknown, isError: boolean) => void,
  title: string | null,
  message: string,
  revert: () => Promise<void>,
) {
  const alert = context.bench.querySelector<HTMLTemplateElement>("template[data-functions-undo-alert]")!.content.firstElementChild!.cloneNode(true) as HTMLElement;
  const strong = alert.querySelector("strong");
  if (strong && title) strong.textContent = title;
  const body = alert.querySelector("p");
  if (body) body.textContent = message;
  const undo = alert.querySelector<HTMLButtonElement>("[data-functions-undo-act]")!;
  undo.addEventListener("click", async () => {
    undo.disabled = true;
    try {
      await revert();
      alert.remove();
    } catch (error) {
      if (!context.undoEl.contains(alert)) return;
      undo.disabled = false;
      showNote(error, true);
    }
  });
  context.undoEl.replaceChildren(alert);
}

function fillRecordEditor(
  context: Context,
  fields: Fields,
  view: View,
  rec: Rule,
  sayStatus: (key: string, unsaved?: boolean) => void,
  clearUnfilled: () => void,
  showNote: (text: unknown, isError: boolean) => void,
) {
  const { editor, bench, list, workspace, titleEl, deleteBtn, copyBtn, nameInput, keyInput, promptInput, sampleText, paletteFind, paletteInfo } = context;
  const switching = editor.sel?.id !== rec.id;
  editor.sel = rec;
  if (switching) {
    context.form.inert = false;
    editor.dirty = false;
    // A kind the settings no longer list is shown only on the rule that has it.
    bench.querySelectorAll("[data-functions-unlisted-kind]").forEach((label) => label.remove());
    bench.querySelector<HTMLDetailsElement>("[data-functions-subject-details]")!.open = Boolean(rec.subject_kinds?.length);
    paletteInfo.open = false;
    view.setStep("look");
    paletteFind.value = "";
  }
  const fixed = Boolean(rec.declared_by);
  sayStatus(fixed ? "workbench.client-records.plugin-rule-read-only" : "workbench.client-records.saves-automatically");
  clearUnfilled();
  bench.querySelector<HTMLElement>("[data-functions-kind-description]")!.textContent =
    fields.prim(rec) === "noul"
      ? globalThis.t.text("workbench.client-records.yes-no-returns-probability-statement-such-whether-material")
      : fields.prim(rec) === "score"
        ? globalThis.t.text("workbench.client-records.rating-returns-score-scale-such-urgency")
        : globalThis.t.text("workbench.client-records.choice-picks-one-results-such-follow-up-save");
  bench.setAttribute("data-expanded", "true");
  workspace.hidden = false;
  titleEl.textContent = ruleTitle(rec);
  nameInput.value = fixed ? ruleTitle(rec) : rec.name;
  nameInput.placeholder = globalThis.t.text("workbench.index.untitled");
  keyInput.value = rec.function_key;
  promptInput.value = rec.instructions;
  nameInput.disabled = keyInput.disabled = promptInput.disabled = fixed;
  deleteBtn.hidden = fixed;
  copyBtn.hidden = !fixed;
  if (switching) sampleText.value = rec.last_preview?.input || "";
  view.renderRoute(rec);
  view.renderCriteria(rec);
  view.renderSamples(rec);
  view.renderPreview(rec);
  view.renderReleaseFacts(rec);
  void view.paintUses(rec);
  showNote(fixed ? globalThis.t.text("workbench.client-records.plugin-rule-save-own-copy") : "", false);
  list.querySelectorAll<HTMLElement>("[data-function-id]").forEach((row) => {
    const on = row.dataset.functionId === rec.id;
    row.classList.toggle("is-selected", on);
    row.setAttribute("aria-selected", String(on));
  });
}

async function loadRuleCatalog(context: Context, readKinds: () => string[]) {
  const { editor, bench, api, req } = context;
  const payload = api
    ? await api<{ catalog: Catalog }>("/api/functions/catalog", "GET")
    : await req<{ catalog: Catalog }>("GET", "/api/functions/catalog");
  if (payload.catalog) editor.cat = payload.catalog;
  const subjects = bench.querySelector<HTMLElement>("[data-functions-subject-list]")!;
  if (!editor.cat.subjects.length || !subjects) return;
  const checked = new Set(editor.sel?.subject_kinds || readKinds());
  subjects.replaceChildren(
    ...editor.cat.subjects.map((subject) => {
      const label = el("label", "capabilities-chip");
      const input = el("input", "mw-check", null, { type: "checkbox", checked: checked.has(subject.subject_kind) });
      input.dataset.functionsSource = subject.subject_kind;
      label.append(input, el("span", "", subject.title));
      return label;
    }),
  );
}

interface DraftHooks {
  savedBody: Record<string, unknown> | null;
  savedUses: string | null;
  sayStatus(key: string, unsaved?: boolean): void;
  clearUnfilled(): void;
  showNote(text: unknown, isError: boolean): void;
  offerUndoAction(title: string | null, message: string, revert: () => Promise<void>): void;
  rememberRecord(rec: Rule): void;
  usageShape(rec: Rule): string;
  writeAndOpen(path: string, body: unknown): Promise<void>;
  remember(rec: Rule, origin?: { id: string; revision: number }): void;
}

function applySavedRule(
  context: Context,
  view: View,
  hooks: DraftHooks,
  savingId: string,
  body: Record<string, unknown>,
  revision: number,
  previous: Record<string, unknown> | null,
  saved: Rule,
): Rule {
  const { editor, titleEl } = context;
  const usesChanged = hooks.savedUses !== hooks.usageShape(saved);
  hooks.savedUses = hooks.usageShape(saved);
  hooks.savedBody = { ...hooks.savedBody, ...body };
  if (revision !== editor.editRevision) return saved;
  editor.sel = saved;
  editor.dirty = false;
  hooks.sayStatus("workbench.client-records.saved");
  hooks.clearUnfilled();
  titleEl.textContent = ruleTitle(editor.sel);
  view.renderPreview(editor.sel);
  view.paintTrial(editor.sel);
  if (usesChanged) void view.paintUses(editor.sel);
  hooks.showNote("", false);
  if (previous && Object.keys(body).length > 0) {
    const revert = Object.fromEntries(Object.keys(body).map((key) => [key, previous[key]]));
    hooks.offerUndoAction(globalThis.t.text("workbench.client-records.saved"), editor.sel.name || "",
      () => hooks.writeAndOpen("/api/functions/" + encodeURIComponent(savingId), revert));
  }
  return editor.sel;
}

function closeRecordEditor(context: Context) {
  const { editor, bench, page, list } = context;
  editor.selectSeq++;
  editor.openingId = null;
  editor.sel = null;
  const next = page.address();
  next.searchParams.delete("rule");
  next.searchParams.delete("key");
  page.replace(next);
  bench.setAttribute("data-expanded", "false");
  context.workspace.hidden = true;
  list.querySelectorAll<HTMLElement>("[data-function-id]").forEach((row) => {
    row.classList.remove("is-selected");
    row.setAttribute("aria-selected", "false");
  });
}

type Records = ReturnType<typeof createRecords>;
function createRecords(context: Context, fields: Fields, view: View) {
  const { editor, bench, page, list, titleEl, critEl, nameInput, keyInput, promptInput, saveStatus, req, write } = context;
  const { prim, readKinds, optionMap, actionMap, useRef, readDefinition } = fields;
  const { renderSamples, saysWhatItDecides } = view;
  const neededInputs = () => [promptInput, ...critEl.querySelectorAll<HTMLInputElement>("[data-choice-description], [data-score-level]")];
  const clearUnfilled = () => neededInputs().forEach((input) => input.removeAttribute("aria-invalid"));
  const unfilledNote = () => {
    const unfilled = neededInputs().filter((input) => !input.value.trim() && !input.dataset.endpoint);
    clearUnfilled();
    unfilled.forEach((input) => input.setAttribute("aria-invalid", "true"));
    return globalThis.t.text(
      unfilled.includes(promptInput)
        ? "workbench.client-records.unfilled-instructions"
        : prim(editor.sel) === "score"
          ? "workbench.client-records.unfilled-levels"
          : "workbench.client-records.unfilled-option-descriptions",
    );
  };
  const showNote = (text: unknown, isError: boolean) => showRecordNote(context, unfilledNote, text, isError);
  const offerUndoAction = (title: string | null, message: string, revert: () => Promise<void>) =>
    offerRecordUndo(context, showNote, title, message, revert);
  const renderList = () => {
    const top = list.scrollTop;
    paintRuleList(context);
    list.scrollTop = top;
  };
  const closeEditor = () => closeRecordEditor(context);
  const listNote = bench.querySelector<HTMLElement>("[data-functions-list-note]")!;
  const loadList = async () => {
    const seq = ++editor.listSeq, opened = editor.sel;
    const payload = await req<{ functions: Rule[] }>("GET", "/api/functions").catch(error => {
      if (seq === editor.listSeq) throw error;
    });
    if (!payload || seq !== editor.listSeq) return;
    editor.records = payload.functions;
    renderList();
    if (!opened || opened !== editor.sel || editor.dirty) return;
    const next = editor.records.find(item => item.id === opened.id);
    if (next) {
      editor.sel = next;
      titleEl.textContent = ruleTitle(next);
    } else {
      closeEditor();
      showNote(globalThis.t.text("workbench.client-records.rule-was-deleted"), false);
    }
  };
  // A confirmed write is complete. Only the directory can fail here, and retry only reads it.
  const refreshList = () => {
    listNote.hidden = true;
    void loadList().catch(error => {
      listNote.hidden = false;
      molisWorkRequest.show(listNote, error, undefined, { retry: refreshList });
    });
  };
  const draftBody = () => ({
    name: nameInput.value, function_key: keyInput.value, instructions: promptInput.value,
    criteria: readDefinition().criteria, ...useRef(), subject_kinds: readKinds(), option_map: optionMap(), action_map: actionMap(),
  });
  const hooks: DraftHooks = {
    savedBody: null,
    savedUses: null,
    sayStatus(key, unsaved = false) {
      saveStatus.classList.toggle("mw-status", unsaved);
      saveStatus.classList.toggle("mw-status--attention", unsaved);
      saveStatus.replaceChildren(el("span", "", globalThis.t.text(key)));
    },
    clearUnfilled,
    showNote,
    offerUndoAction,
    rememberRecord(rec) {
      editor.records = editor.records.some((item) => item.id === rec.id)
        ? editor.records.map((item) => (item.id === rec.id ? rec : item))
        : [rec, ...editor.records];
      renderList();
    },
    usageShape: (rec) =>
      JSON.stringify(
        rec && [
          saysWhatItDecides(rec), rec.function_key, rec.use_id, rec.use_owner,
          rec.primitive, rec.subject_kinds, rec.option_map, rec.action_map,
          rec.primitive === "choice" ? rec.criteria.map(({ description: _said, ...option }) => option) : rec.criteria,
        ],
      ),
    async writeAndOpen(path, body) {
      const seq = editor.selectSeq;
      const { function: saved } = await write("POST", path, body);
      if (seq === editor.selectSeq && !editor.dirty) hooks.remember(saved);
      else hooks.rememberRecord(saved);
      refreshList();
    },
    remember(rec, origin) {
      hooks.rememberRecord(rec);
      if (origin && editor.sel?.id !== origin.id) return;
      if (origin && editor.editRevision !== origin.revision) {
        editor.sel = { ...editor.sel!, samples: rec.samples };
        renderSamples(editor.sel);
        return;
      }
      const next = page.address();
      next.searchParams.set("rule", rec.id);
      next.searchParams.delete("key");
      page.replace(next);
      listNote.hidden = true;
      fillEditor(rec);
    },
  };
  const fillEditor = (rec: Rule) => {
    fillRecordEditor(context, fields, view, rec, hooks.sayStatus, clearUnfilled, showNote);
    hooks.savedBody = draftBody();
    hooks.savedUses = hooks.usageShape(rec);
  };
  const savingById = new Map<string, Promise<Rule>>();
  const saveDraft = async () => {
    clearTimeout(editor.saveTick);
    editor.saveTick = undefined;
    const rec = editor.sel, revision = editor.editRevision;
    if (!rec || rec.declared_by || (!editor.dirty && !savingById.has(rec.id))) return rec;
    const savingId = rec.id;
    const form = draftBody(), base = hooks.savedBody, prev = savingById.get(savingId) || null;
    const operation = (async () => {
      const prior = prev && (await prev.catch(() => null));
      const baseline = editor.sel?.id === savingId ? hooks.savedBody : prior || base;
      const changed = (field: string) => JSON.stringify(form[field as keyof typeof form]) !== JSON.stringify(baseline?.[field as keyof typeof form]);
      const useChanged = USE_FIELDS.some(changed);
      const body = Object.fromEntries(Object.entries(form).filter(([field]) => changed(field) || (useChanged && USE_FIELDS.includes(field))));
      if (!Object.keys(body).length) {
        if (editor.sel?.id === savingId && revision === editor.editRevision) {
          editor.dirty = false;
          hooks.sayStatus("workbench.client-records.saved");
        }
        return prior || rec;
      }
      if (editor.sel?.id === savingId) hooks.sayStatus("workbench.client-records.saving");
      const previous = hooks.savedBody ? { ...hooks.savedBody } : null;
      try {
        const saved = (await write("POST", "/api/functions/" + encodeURIComponent(savingId), body)).function;
        hooks.rememberRecord(saved);
        if (editor.sel?.id !== savingId) return saved;
        return applySavedRule(context, view, hooks, savingId, body, revision, previous, saved);
      } catch (error) {
        if (editor.sel?.id === savingId) {
          hooks.sayStatus(
            (error as { code?: string } | null)?.code === "functions.would_become_incomplete"
              ? "workbench.client-records.not-saved-unfilled"
              : "workbench.client-records.not-saved-fix-issue-retry",
            true,
          );
          void loadList().catch(() => {});
        }
        throw error;
      }
    })();
    savingById.set(savingId, operation);
    try { return await operation; }
    finally {
      if (savingById.get(savingId) === operation) savingById.delete(savingId);
    }
  };
  const saveBeforeLeaving = async () => {
    const seq = editor.selectSeq;
    await saveDraft();
    return seq === editor.selectSeq;
  };
  const queueSave = () => {
    if (!editor.sel || editor.sel.declared_by) return;
    editor.selectSeq++;
    editor.openingId = null;
    const savingId = editor.sel.id;
    editor.dirty = true;
    editor.editRevision++;
    hooks.sayStatus("workbench.client-records.changes-waiting-save");
    clearTimeout(editor.saveTick);
    editor.saveTick = setTimeout(() => { void saveDraft().catch((error) => { if (editor.sel?.id === savingId) showNote(error, true); }); }, 280);
  };
  return {
    showNote, offerUndoAction, closeEditor, loadCatalog: () => loadRuleCatalog(context, readKinds),
    loadList, refreshList, saveBeforeLeaving, saveDraft, queueSave, remember: hooks.remember, writeAndOpen: hooks.writeAndOpen,
    forget(id: string) {
      if (editor.sel?.id === id) closeEditor();
      editor.records = editor.records.filter(row => row.id !== id);
      renderList();
    },
  };
}

function bindFormActions(context: Context, fields: Fields, view: View, records: Records) {
  const { editor, form, critEl, addCrit, paletteFind, destKey, optionOf, optionTitle } = context;
  const { prim, readKinds, readKeys, optionMap, actionMap, readDefinition, addChoice } = fields;
  const { paintPalette, renderMap, renderRoute, paintUses, syncPanel } = view;
  const { showNote, queueSave } = records;
  form.addEventListener("submit", (event) => event.preventDefault());
  form.addEventListener("input", (event) => {
    const target = event.target as Element;
    if (target.matches("[data-functions-palette-search], [data-functions-preview-input]")) return;
    if (target.matches("[data-choice-key], [data-choice-description]") && editor.sel)
      renderMap({ ...editor.sel, ...readDefinition(), option_map: optionMap(), action_map: actionMap() });
    queueSave();
  });
  form.addEventListener("change", (event) => {
    if ((event.target as Element).matches("[data-functions-palette-search], [data-functions-preview-input]")) return;
    if ((event.target as Element).matches("[data-functions-source]")) {
      if (editor.sel) {
        editor.sel = { ...editor.sel, subject_kinds: readKinds(), option_map: optionMap(), action_map: actionMap() };
        renderRoute(editor.sel);
        syncPanel();
      }
    }
    if ((event.target as Element).matches("[data-map-key]") && editor.sel) {
      editor.sel = { ...editor.sel, option_map: optionMap(), action_map: actionMap(), ...readDefinition() };
      void paintUses(editor.sel);
    }
    queueSave();
  });
  form.addEventListener("click", (event) => {
    const target = event.target as Element;
    const paletteAdd = target.closest<HTMLElement>("[data-palette-add]");
    if (paletteAdd && editor.sel && prim(editor.sel) === "choice") {
      const hadFocus = document.activeElement === paletteAdd;
      const atIndex = [...form.querySelectorAll<HTMLButtonElement>("[data-palette-add]")].indexOf(paletteAdd as HTMLButtonElement);
      const beh = optionOf(paletteAdd.dataset.paletteAdd!);
      const actions = actionMap();
      editor.sel = { ...editor.sel, option_map: optionMap(), action_map: actions };
      if (beh.action_ref && destKey() === "agent.mcp") actions[beh.option_id] = beh.action_ref;
      if (!readKeys().includes(beh.option_id)) addChoice(beh.option_id, optionTitle(beh));
      paintPalette(editor.sel);
      renderMap(editor.sel);
      if (hadFocus) restoreFocusAt(form, "[data-palette-add]:not(:disabled)", atIndex, paletteFind);
      queueSave();
      return;
    }
    const removeChoice = target.closest<HTMLElement>("[data-choice-remove]");
    if (removeChoice && editor.sel) {
      if (critEl.querySelectorAll<HTMLElement>("[data-choice-row]").length < 3)
        return showNote(globalThis.t.text("workbench.client-events.choice-needs-least-two-options"), true);
      const hadFocus = document.activeElement === removeChoice;
      const atIndex = [...critEl.querySelectorAll<HTMLElement>("[data-choice-remove]")].indexOf(removeChoice);
      removeChoice.closest<HTMLElement>("[data-choice-row]")!.remove();
      paintPalette(editor.sel);
      renderMap(editor.sel);
      if (hadFocus) restoreFocusAt(critEl, "[data-choice-remove]", atIndex, addCrit);
      queueSave();
      return;
    }
    const removeScore = target.closest<HTMLElement>("[data-score-remove]");
    if (removeScore && editor.sel) {
      if (critEl.querySelectorAll<HTMLInputElement>("[data-score-level]").length < 3)
        return showNote(globalThis.t.text("workbench.client-events.score-needs-least-two-levels"), true);
      const hadFocus = document.activeElement === removeScore;
      const atIndex = [...critEl.querySelectorAll<HTMLElement>("[data-score-remove]")].indexOf(removeScore);
      removeScore.closest<HTMLElement>(".capabilities-criterion")!.remove();
      [...critEl.querySelectorAll<HTMLElement>("[data-score-index]")].forEach((node, index) => { node.textContent = String(index); });
      if (hadFocus) restoreFocusAt(critEl, "[data-score-remove]", atIndex, addCrit);
      queueSave();
    }
  });
}

function bindSamplesAndPreview(context: Context, view: View, records: Records) {
  const { editor, bench, promptInput, samplesEl, sampleText, note, write } = context;
  const { setStep } = view;
  const { showNote, offerUndoAction, saveDraft, remember } = records;
  samplesEl.addEventListener("click", async (event) => {
    const target = event.target as Element;
    const row = target.closest<HTMLElement>("[data-sample-id]");
    if (!row || !editor.sel) return;
    const sample = (editor.sel.samples || []).find((item) => item.id === row.dataset.sampleId);
    if (target.closest("[data-sample-load]") && sample) sampleText.value = sample.input || "";
    if (!target.closest("[data-sample-remove]")) return;
    const origin = { id: editor.sel.id, revision: editor.editRevision };
    const removedSample = sample ? { input: sample.input || "", ...(sample.label ? { label: sample.label } : {}) } : null;
    try {
      await saveDraft();
      if (editor.sel?.id !== origin.id) return;
      const payload = await write("POST", "/api/functions/" + encodeURIComponent(origin.id) + "/samples/delete", { sample_id: row.dataset.sampleId });
      remember(payload.function, origin);
      if (removedSample) {
        offerUndoAction(globalThis.t.text("common.control.undo"), removedSample.label || removedSample.input, async () => {
          const revision = editor.editRevision;
          const restored = await write("POST", "/api/functions/" + encodeURIComponent(origin.id) + "/samples", removedSample);
          remember(restored.function, { id: origin.id, revision });
        });
      }
    } catch (error) {
      if (editor.sel?.id === origin.id) showNote(error, true);
    }
  });
  const saveSample = bench.querySelector<HTMLButtonElement>("[data-functions-save-sample]")!;
  saveSample.addEventListener("click", async () => {
    if (!editor.sel || saveSample.disabled) return;
    const origin = { id: editor.sel.id, revision: editor.editRevision }, input = sampleText.value;
    saveSample.disabled = true;
    try {
      await saveDraft();
      if (editor.sel?.id !== origin.id) return;
      remember((await write("POST", "/api/functions/" + encodeURIComponent(origin.id) + "/samples", { input })).function, origin);
    } catch (error) {
      if (editor.sel?.id === origin.id) showNote(error, true);
    } finally { saveSample.disabled = false; }
  });
  let previewing = false;
  const previewBtn = bench.querySelector<HTMLButtonElement>("[data-functions-preview]")!;
  previewBtn.addEventListener("click", async () => {
    if (!editor.sel || previewing) return;
    const previewId = editor.sel.id, revision = editor.editRevision, input = sampleText.value;
    previewing = true;
    bench.querySelectorAll<HTMLElement>("[data-functions-col=look], [data-functions-col=fn]").forEach((node) => { node.inert = true; });
    previewBtn.disabled = true;
    previewBtn.textContent = globalThis.t.text("workbench.client-events.testing");
    showNote(globalThis.t.text("workbench.client-events.requesting-judgment-usually-takes-few-seconds"), false);
    try {
      await saveDraft();
      if (editor.sel?.id !== previewId) return;
      const payload = await write("POST", "/api/functions/" + encodeURIComponent(previewId) + "/preview", { input });
      if (editor.sel?.id === previewId) remember(payload.function, { id: previewId, revision });
    } catch (error) {
      if (editor.sel?.id === previewId) {
        const { code } = error as { code?: string };
        if (code === "functions.would_become_incomplete" || (code === "functions.invalid" && !promptInput.value.trim())) setStep("fn", true);
        showNote(error, true);
        if (code === "actions.model_required") {
          note.append(" ", el("a", "", globalThis.t.text("workbench.connection-lines.judgment-choose-model"), { href: "/settings/models" }));
        }
      }
    } finally {
      previewing = false;
      bench.querySelectorAll<HTMLElement>("[data-functions-col=look], [data-functions-col=fn]").forEach((node) => { node.inert = false; });
      previewBtn.disabled = false;
      previewBtn.textContent = globalThis.t.text("workbench.client-events.preview");
    }
  });
}

function bindRuleSelectionAndDest(context: Context, fields: Fields, view: View, records: Records) {
  const { editor, bench, rowsEl, workspace, usagesEl, paletteFind, req, destOf, optionOf } = context;
  const { prim, destRef } = fields;
  const { paintPalette, renderRoute, renderReleaseFacts, ruleRequest, paintUses, syncPanel } = view;
  const { showNote, loadCatalog, saveBeforeLeaving, queueSave, remember } = records;
  bench.addEventListener("molis-work:select-item", (event) => {
    const id = (event as CustomEvent<{ itemId: string }>).detail?.itemId;
    if (!id) { editor.selectSeq++; editor.openingId = null; return; }
    if (editor.sel?.id === id) { editor.selectSeq++; editor.openingId = null; bench.setAttribute("data-expanded", "true"); workspace.hidden = false; return; }
    if (editor.openingId === id) return;
    editor.openingId = id;
    const seq = ++editor.selectSeq;
    void (async () => {
      if (!await saveBeforeLeaving()) return;
      await loadCatalog();
      const rec = (await req("GET", "/api/functions/" + encodeURIComponent(id))).function;
      if (seq === editor.selectSeq) remember(rec);
    })()
      .catch((error) => { if (seq === editor.selectSeq) showNote(error, true); })
      .finally(() => { if (seq === editor.selectSeq) editor.openingId = null; });
  });
  usagesEl?.addEventListener("click", async (event) => {
    const btnEl = (event.target as Element).closest<HTMLButtonElement>("[data-functions-place]")!;
    const args = btnEl && editor.configReads.get(btnEl);
    const twin = (event.target as Element).closest<HTMLButtonElement>("[data-functions-namesake]");
    if (twin && !twin.disabled && editor.sel && (twin.dataset.functionsNamesake === editor.sel.function_key || twin.dataset.own === editor.sel.id)) {
      const rec = editor.sel;
      twin.disabled = true;
      try {
        await req("POST", "/api/functions/namesakes", { function_key: twin.dataset.functionsNamesake, own_id: twin.dataset.own, use_own: twin.dataset.useOwn === "true" });
        if (editor.sel?.id === rec.id) await paintUses(editor.sel);
      } catch (error) { if (editor.sel?.id === rec.id) { await paintUses(rec); if (editor.sel?.id === rec.id) showNote(error, true); } }
      return;
    }
    if (!args || btnEl.disabled || editor.sel?.id !== args.id) return;
    const rec = editor.sel, hadFocus = document.activeElement === btnEl;
    const atIndex = [...usagesEl.querySelectorAll<HTMLButtonElement>("[data-functions-place]")].indexOf(btnEl);
    btnEl.disabled = true;
    try {
      await ruleRequest(rec, "configure", "POST", args);
      if (editor.sel?.id !== rec.id) return;
      await paintUses(editor.sel);
      if (hadFocus) restoreFocusAt(usagesEl, "[data-functions-place]", atIndex);
    } catch (error) {
      if (editor.sel?.id !== rec.id) return;
      await paintUses(editor.sel);
      if (editor.sel?.id !== rec.id) return;
      if (hadFocus) restoreFocusAt(usagesEl, "[data-functions-place]", atIndex);
      const status = el("p", "", null, { role: "alert" });
      molisWorkRequest.show(status, error, globalThis.t.text("workbench.client-events.settings-weren-t-saved-please-retry"));
      usagesEl.append(status);
    }
  });
  bench.querySelector<HTMLElement>("[data-functions-destinations]")!.addEventListener("click", (event) => {
    const btnEl = (event.target as Element).closest<HTMLButtonElement>("[data-functions-destination]");
    if (!btnEl || !editor.sel || btnEl.disabled) return;
    const dst = btnEl.dataset.functionsDestination || "";
    if (prim(editor.sel) === "score" && dst && dst !== "agent.mcp")
      return showNote(globalThis.t.text("workbench.client-events.score-only-for-agent"), true);
    const ref = destRef(btnEl);
    if (dst === (editor.sel.use_id || "") && ref.use_owner === (editor.sel.use_owner || null)) return;
    const nextDest = destOf(dst, { ...editor.sel, ...ref });
    let nextOptionMap = dst && dst !== "agent.mcp" ? editor.sel.option_map || {} : {};
    if (prim(editor.sel) === "noul" && nextDest?.kind === "event" && (nextDest.option_ids || []).length >= 2 && !nextOptionMap.true && !nextOptionMap.false) {
      const availableOpts = (nextDest.option_ids || []).filter((id) => optionOf(id, dst, ref).availability?.available !== false);
      if (availableOpts.length >= 2) nextOptionMap = { true: availableOpts[0], false: availableOpts[1] };
    }
    editor.sel = { ...editor.sel, ...ref, option_map: nextOptionMap, action_map: dst === "agent.mcp" ? editor.sel.action_map || {} : {} };
    renderRoute(editor.sel); syncPanel(); renderReleaseFacts(editor.sel); void paintUses(editor.sel); queueSave();
  });
  paletteFind.addEventListener("input", () => { if (editor.sel) paintPalette(editor.sel); });
  rowsEl.addEventListener("click", (event) => {
    const row = (event.target as Element).closest<HTMLElement>("[data-function-id]");
    if (row) bench.dispatchEvent(new CustomEvent("molis-work:select-item", { detail: { itemId: row.dataset.functionId } }));
  });
}

function bindEvents(context: Context, fields: Fields, view: View, records: Records) {
  const { editor, bench, page, empty, deleteBtn, copyBtn, addCrit, createBox, createForm, write } = context;
  const { prim, addScoreRow, nextOptionKey, addChoice } = fields;
  const { paintPalette, renderMap } = view;
  const { showNote, offerUndoAction, closeEditor, loadCatalog, loadList, refreshList, saveBeforeLeaving, queueSave, writeAndOpen } = records;
  const openCreate = () => (typeof createBox.showModal === "function" ? createBox.showModal() : createBox.setAttribute("open", ""));
  const closeCreate = () => (typeof createBox.close === "function" ? createBox.close() : createBox.removeAttribute("open"));
  bindFormActions(context, fields, view, records);
  bindRuleSelectionAndDest(context, fields, view, records);
  bindSamplesAndPreview(context, view, records);
  bench.querySelector<HTMLElement>("[data-functions-new]")!.addEventListener("click", () => { showNote("", false); openCreate(); });
  bench.querySelectorAll<HTMLElement>("[data-functions-create-close]").forEach((node) => node.addEventListener("click", closeCreate));
  let creating = false;
  createForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (creating) return;
    creating = true;
    const createNote = bench.querySelector<HTMLElement>("[data-functions-create-note]")!;
    createNote.textContent = "";
    const primitive = (event.submitter as HTMLButtonElement | null)?.value || "choice";
    createForm.querySelectorAll("button").forEach((node) => { node.disabled = true; });
    try {
      if (!await saveBeforeLeaving()) return;
      await writeAndOpen("/api/functions", { primitive });
      closeCreate();
    } catch (error) {
      molisWorkRequest.show(createNote, error, globalThis.t.text("workbench.client-events.could-not-save"));
    } finally {
      creating = false;
      createForm.querySelectorAll("button").forEach((node) => { node.disabled = false; });
    }
  });
  bench.querySelector<HTMLElement>("[data-functions-back]")!.addEventListener("click", async () => {
    try {
      if (!await saveBeforeLeaving()) return;
      closeEditor();
      refreshList();
    } catch (error) { showNote(error, true); }
  });
  deleteBtn.addEventListener("click", async () => {
    if (!editor.sel) return;
    const rec = editor.sel;
    deleteBtn.disabled = true;
    try {
      if (!await saveBeforeLeaving()) return;
      context.form.inert = true;
      const deleted = (await write("POST", "/api/functions/" + encodeURIComponent(rec.id) + "/delete", {})).function;
      records.forget(deleted.id);
      offerUndoAction(null, globalThis.t.text("workbench.client-events.rule-deleted-name", { name: deleted.name }),
        () => writeAndOpen("/api/functions", recreateBody(deleted)));
      refreshList();
    } catch (error) {
      if (editor.sel?.id === rec.id) showNote(error, true);
    } finally { context.form.inert = false; deleteBtn.disabled = false; }
  });
  copyBtn.addEventListener("click", async () => {
    if (!editor.sel) return;
    const rec = editor.sel, taken = new Set(editor.records.map((item) => item.function_key));
    let key = rec.function_key + "_mine";
    for (let n = 2; taken.has(key); n += 1) key = rec.function_key + "_mine_" + n;
    const body = recreateBody(rec);
    // It keeps the name: a rule of one's own under the same name is what may stand in for this one.
    body.definition.function_key = key;
    body.definition.name = ruleTitle(rec);
    copyBtn.disabled = true;
    try {
      await writeAndOpen("/api/functions", body);
    } catch (error) {
      if (editor.sel?.id === rec.id) showNote(error, true);
    } finally { copyBtn.disabled = false; }
  });
  addCrit.addEventListener("click", () => {
    if (!editor.sel) return;
    if (prim(editor.sel) === "score") addScoreRow("");
    else if (prim(editor.sel) === "choice") addChoice(nextOptionKey(), "");
    paintPalette(editor.sel); renderMap(editor.sel); queueSave();
  });
  const load = () =>
    loadCatalog()
      .then(() => loadList())
      .catch((error) => {
        empty.hidden = false;
        molisWorkRequest.show(empty.querySelector("p")!, error, globalThis.t.text("workbench.client-events.request-failed"));
        if (!empty.querySelector("button")) {
          const retry = actionButton(globalThis.t.text("workbench.client-events.reload"), "secondary", "");
          retry.addEventListener("click", () => { retry.remove(); void load(); });
          empty.append(retry);
        }
      });
  void load().then(() => {
    const params = page.address().searchParams;
    const id = params.get("rule") || editor.records.find((rec) => rec.function_key === params.get("key"))?.id;
    if (id) bench.dispatchEvent(new CustomEvent("molis-work:select-item", { detail: { itemId: id } }));
    else if (params.get("key")) showNote(globalThis.t.text("workbench.client-events.judgment-rule-could-not-be-found-choose-another"), true);
  });
}

export function mountRules(host: Host) {
  const { root } = host;
  const bench = "matches" in root && root.matches("[data-functions=workbench]") ? root : root.querySelector<HTMLElement>("[data-functions=workbench]");
  if (!bench || bench.dataset.bound === "1") return;
  bench.dataset.bound = "1";
  const context = createContext(bench, host);
  const fields = createFields(context);
  const view = createView(context, fields);
  const records = createRecords(context, fields, view);
  bindEvents(context, fields, view, records);
}
