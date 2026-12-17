import type {
  JudgmentRuleRecord as Rule,
  JudgmentRuleAuthoringCatalog as Catalog,
} from "@molis-ai/molis-work-contracts/modules/functions";
import type { Context } from "./context.js";
import type { Fields } from "./fields.js";
import type { View } from "./view.js";

export type Records = ReturnType<typeof createRecords>;
export function createRecords(context: Context, fields: Fields, view: View) {
  const {
    editor,
    bench,
    page,
    api,
    list,
    rowsEl,
    empty,
    workspace,
    titleEl,
    deleteBtn,
    copyBtn,
    critEl,
    nameInput,
    keyInput,
    promptInput,
    sampleText,
    note,
    saveStatus,
    paletteFind,
    paletteInfo,
    undoEl,
    req,
    write,
    destTitle,
  } = context;
  const { prim, readKinds, sceneMap, actionMap, sceneRef, readDefinition } = fields;
  const {
    renderCriteria,
    renderRoute,
    renderSamples,
    renderPreview,
    renderReleaseFacts,
    saysWhatItDecides,
    paintTrial,
    paintUses,
    setStep,
  } = view;
  const keepListScroll = (paint: () => void) => {
    const top = list?.scrollTop || 0;
    paint();
    if (list) list.scrollTop = top;
  };
  const kindChip = (kind: string, label: string) => {
    const node = document.createElement("span");
    node.className = "mw-status plugin-stage-kind";
    node.dataset.kind = kind;
    node.textContent = label;
    return node;
  };
  const textCell = (className: string, text: string) => {
    const node = document.createElement("span");
    node.className = className;
    node.title = text;
    node.textContent = text;
    return node;
  };
  const functionMeta = (rec: Rule) => {
    const bits = [];
    const line = String(rec.instructions || "")
      .trim()
      .split("\n")[0]
      .trim();
    if (line) bits.push(line);
    if (rec.primitive === "choice" && Array.isArray(rec.criteria) && rec.criteria.length) {
      bits.push(rec.criteria.length + " " + globalThis.t.text("workbench.judgment-rules-client.options"));
    }
    if (rec.primitive === "score" && Array.isArray(rec.criteria) && rec.criteria.length) {
      bits.push(rec.criteria.length + " " + globalThis.t.text("workbench.judgment-rules-client.levels"));
    }
    if ((rec.samples || []).length)
      bits.push((rec.samples || []).length + " " + globalThis.t.text("workbench.judgment-rules-client.samples"));
    if (rec.last_preview) bits.push(globalThis.t.text("workbench.judgment-rules-client.tried"));
    return bits.join(" · ") || globalThis.t.text("workbench.judgment-rules-client.no-description-yet");
  };

  const showNote = (text: unknown, isError: boolean) => {
    // An edit that would leave a finished rule unfinished is not an error: the note says which part is missing, and the last saved rule stays in effect.
    if ((text as { code?: string } | null)?.code === "functions.would_become_incomplete") {
      text = unfilledNote();
      isError = false;
    }
    const aim = workspace.hidden ? bench.querySelector<HTMLElement>("[data-functions-list-note]")! : note;
    if (!aim) return;
    aim.hidden = !text;
    if (isError && text && typeof text === "object") molisWorkRequest.show(aim, text);
    else aim.textContent = String(text || "");
    aim.classList.toggle("is-error", Boolean(isError && text));
  };
  const offerUndoAction = (title: string | null, message: string, revert: () => Promise<void>) => {
    const alert = bench
      .querySelector<HTMLTemplateElement>("template[data-functions-undo-alert]")!
      .content.firstElementChild!.cloneNode(true) as HTMLElement;
    const strong = alert.querySelector("strong");
    if (strong && title) strong.textContent = title;
    const body = alert.querySelector("p");
    if (body) body.textContent = message;
    const undo = alert.querySelector<HTMLButtonElement>("[data-functions-undo-act]")!;
    undo.addEventListener("click", async () => {
      undo.disabled = true;
      try {
        await revert();
        undoEl.replaceChildren();
      } catch (error) {
        undo.disabled = false;
        showNote(error, true);
      }
    });
    undoEl.replaceChildren(alert);
  };
  /** The form as it was last filled from, or saved to, the selected rule: a save sends only what differs from it, so an edit made elsewhere to another field stays. */
  const ruleTitle = (rec: Rule) => rec.name || globalThis.t.text("workbench.index.untitled");
  let savedBody: Record<string, unknown> | null = null;
  /** What the usages panel last drew from: the rule as saved, not the form being edited. */
  let savedUses: string | null = null;
  const SCENE_FIELDS = ["scene_id", "scene_version", "scene_provider_id"];
  /** The save status. Saving and saved are said quietly; an edit that was not saved wears the attention mark, so the two never look alike. */
  const sayStatus = (key: string, unsaved = false) => {
    saveStatus.classList.toggle("mw-status", unsaved);
    saveStatus.classList.toggle("mw-status--attention", unsaved);
    const label = document.createElement("span");
    label.textContent = globalThis.t.text(key);
    saveStatus.replaceChildren(label);
  };
  /** The inputs a rule needs before it can decide (saysWhatItDecides): the instructions, and each option's description or level. */
  const neededInputs = () => [
    promptInput,
    ...critEl.querySelectorAll<HTMLInputElement>("[data-choice-description], [data-score-level]"),
  ];
  const clearUnfilled = () => neededInputs().forEach((input) => input.removeAttribute("aria-invalid"));
  /** Marks what the form still lacks and says which part, for a save refused because the rule would no longer decide anything. */
  const unfilledNote = () => {
    const empty = neededInputs().filter((input) => !input.value.trim() && !input.dataset.endpoint);
    clearUnfilled();
    empty.forEach((input) => input.setAttribute("aria-invalid", "true"));
    return globalThis.t.text(
      empty.includes(promptInput)
        ? "workbench.client-records.unfilled-instructions"
        : prim(editor.sel) === "score"
          ? "workbench.client-records.unfilled-levels"
          : "workbench.client-records.unfilled-option-descriptions",
    );
  };
  const fillEditor = (rec: Rule) => {
    const switching = editor.sel?.id !== rec.id;
    editor.sel = rec;
    if (switching) {
      editor.dirty = false;
      bench.querySelector<HTMLDetailsElement>("[data-functions-subject-details]")!.open = Boolean(rec.subject_kinds?.length);
      paletteInfo.open = false;
      setStep("look");
      paletteFind.value = "";
    }
    const fixed = Boolean(rec.declared_by);
    sayStatus(fixed ? "workbench.client-records.plugin-rule-read-only" : "workbench.client-records.saves-automatically");
    clearUnfilled();
    bench.querySelector<HTMLElement>("[data-functions-kind-description]")!.textContent =
      prim(rec) === "noul"
        ? globalThis.t.text("workbench.client-records.yes-no-returns-probability-statement-such-whether-material")
        : prim(rec) === "score"
          ? globalThis.t.text("workbench.client-records.rating-returns-score-scale-such-urgency")
          : globalThis.t.text("workbench.client-records.choice-picks-one-results-such-follow-up-save");
    bench.setAttribute("data-expanded", "true");
    workspace.hidden = false;
    titleEl.textContent = ruleTitle(rec);
    nameInput.value = rec.name;
    nameInput.placeholder = globalThis.t.text("workbench.index.untitled");
    keyInput.value = rec.function_key;
    promptInput.value = rec.instructions;
    nameInput.disabled = fixed;
    keyInput.disabled = fixed;
    promptInput.disabled = fixed;
    deleteBtn.hidden = fixed;
    copyBtn.hidden = !fixed;
    if (switching) sampleText.value = rec.last_preview?.input || "";
    renderRoute(rec);
    renderCriteria(rec);
    renderSamples(rec);
    renderPreview(rec);
    renderReleaseFacts(rec);
    void paintUses(rec);
    showNote(fixed ? globalThis.t.text("workbench.client-records.plugin-rule-save-own-copy") : "", false);
    list.querySelectorAll<HTMLElement>("[data-function-id]").forEach((row) => {
      const on = row.dataset.functionId === rec.id;
      row.classList.toggle("is-selected", on);
      row.setAttribute("aria-selected", String(on));
    });
    savedBody = draftBody();
    savedUses = usageShape(rec);
  };
  const closeEditor = () => {
    editor.sel = null;
    const next = page.address();
    next.searchParams.delete("rule");
    next.searchParams.delete("key");
    page.replace(next);
    bench.setAttribute("data-expanded", "false");
    workspace.hidden = true;
    list.querySelectorAll<HTMLElement>("[data-function-id]").forEach((row) => {
      row.classList.remove("is-selected");
      row.setAttribute("aria-selected", "false");
    });
  };
  const renderList = () => {
    keepListScroll(() => paintList());
  };
  const rememberRecord = (rec: Rule) => {
    editor.records = editor.records.some((item) => item.id === rec.id)
      ? editor.records.map((item) => (item.id === rec.id ? rec : item))
      : [rec, ...editor.records];
    renderList();
  };
  const paintList = () => {
    empty.hidden = editor.records.length > 0;
    rowsEl.replaceChildren();
    editor.records.forEach((rec: Rule) => {
      const item = document.createElement("article");
      item.className = "mw-stage-item";
      const row = document.createElement("button");
      row.type = "button";
      row.className = "mw-stage-entry directory-list-row" + (editor.sel?.id === rec.id ? " is-selected" : "");
      row.dataset.functionId = rec.id;
      row.setAttribute("aria-selected", String(editor.sel?.id === rec.id));
      const leading = document.createElement("span");
      leading.className = "mw-stage-leading";
      const title = document.createElement("strong");
      title.title = ruleTitle(rec);
      title.textContent = ruleTitle(rec);
      leading.append(title);
      const primitive =
        rec.primitive === "noul"
          ? globalThis.t.text("workbench.client-records.yes-no")
          : rec.primitive === "score"
            ? globalThis.t.text("workbench.client-records.rating")
            : globalThis.t.text("workbench.client-records.choice");
      row.append(
        leading,
        kindChip(rec.primitive || "choice", primitive),
        textCell("plugin-stage-fact", destTitle(rec)),
        textCell("plugin-stage-meta", functionMeta(rec)),
      );
      item.append(row);
      rowsEl.append(item);
    });
  };
  const loadCatalog = async () => {
    const payload = api
      ? await api<{ catalog: Catalog }>("/api/functions/catalog", "GET")
      : await req<{ catalog: Catalog }>("GET", "/api/functions/catalog");
    if (payload.catalog) editor.cat = payload.catalog;
    const subjects = bench.querySelector<HTMLElement>("[data-functions-subject-list]")!;
    if (editor.cat.subjects.length && subjects) {
      const checked = new Set(editor.sel?.subject_kinds || readKinds());
      subjects.replaceChildren();
      editor.cat.subjects.forEach((subject) => {
        const label = document.createElement("label");
        label.className = "capabilities-chip";
        const input = document.createElement("input");
        input.type = "checkbox";
        input.className = "mw-check";
        input.dataset.functionsSource = subject.subject_kind;
        input.checked = checked.has(subject.subject_kind);
        const title = document.createElement("span");
        title.textContent = subject.title;
        label.append(input, title);
        subjects.append(label);
      });
    }
  };
  const loadList = async (opts: { remount?: boolean; preserveForm?: boolean } = {}) => {
    const seq = ++editor.listSeq;
    const payload = await req<{ functions: Rule[] }>("GET", "/api/functions");
    if (seq !== editor.listSeq) return;
    editor.records = payload.functions || [];
    renderList();
    if (!editor.sel) return;
    const next = editor.records.find((item) => item.id === editor.sel!.id);
    if (next) {
      if (opts.remount) fillEditor(next);
      else if (!opts.preserveForm) {
        editor.sel = next;
        titleEl.textContent = ruleTitle(next);
      }
      return;
    }
    // Deleted elsewhere. A save that just failed keeps what you wrote on the page, with its note; otherwise the editor closes and says why.
    if (opts.preserveForm) return;
    closeEditor();
    showNote(globalThis.t.text("workbench.client-records.rule-was-deleted"), false);
  };
  const draftBody = () => ({
    name: nameInput.value,
    function_key: keyInput.value,
    instructions: promptInput.value,
    criteria: readDefinition().criteria,
    ...sceneRef(),
    subject_kinds: readKinds(),
    scene_map: sceneMap(),
    action_map: actionMap(),
  });
  const savingById = new Map<string, Promise<Rule>>();
  let saving: Promise<Rule> | null = null;
  const isSaving = () => saving !== null;
  /** Saves what the form holds; saves of one rule go one after another, so the last one written is the last one made. */
  const saveDraft = async () => {
    clearTimeout(editor.saveTick);
    editor.saveTick = undefined;
    const rec = editor.sel,
      revision = editor.editRevision;
    if (!rec) return rec;
    const form = draftBody();
    const base = savedBody;
    const prev = savingById.get(rec.id) || null;
    const operation = (async () => {
      const prior = prev && (await prev.catch(() => null));
      const baseline = editor.sel?.id === rec.id ? savedBody : prior || base;
      const changed = (field: string) =>
        JSON.stringify(form[field as keyof typeof form]) !== JSON.stringify(baseline?.[field as keyof typeof form]);
      // The scene is one choice: its id, version and plugin go together, or a move to a scene of the same version would lose the version.
      const sceneChanged = SCENE_FIELDS.some(changed);
      const body = Object.fromEntries(
        Object.entries(form).filter(([field]) => changed(field) || (sceneChanged && SCENE_FIELDS.includes(field))),
      );
      return persistDraft(rec.id, body, revision);
    })();
    savingById.set(rec.id, operation);
    saving = operation;
    try {
      return await operation;
    } finally {
      if (savingById.get(rec.id) === operation) savingById.delete(rec.id);
      if (saving === operation) saving = savingById.values().next().value || null;
    }
  };
  /** What "where it is used" depends on: whether the rule is in effect, its key, its use and what it can answer. Wording alone does not. */
  const usageShape = (rec: Rule) =>
    JSON.stringify(
      rec && [
        saysWhatItDecides(rec),
        rec.function_key,
        rec.scene_id,
        rec.scene_version,
        rec.scene_provider_id,
        rec.primitive,
        rec.subject_kinds,
        rec.scene_map,
        rec.action_map,
        rec.primitive === "choice" ? rec.criteria.map(({ description: _said, ...option }) => option) : rec.criteria,
      ],
    );
  const persistDraft = async (savingId: string, body: Record<string, unknown>, revision: number): Promise<Rule> => {
    if (editor.sel?.id === savingId) sayStatus("workbench.client-records.saving");
    const previous = savedBody ? { ...savedBody } : null;
    try {
      const payload = await write("POST", "/api/functions/" + encodeURIComponent(savingId), body);
      const saved = payload.function;
      rememberRecord(saved);
      if (editor.sel?.id !== savingId) return saved;
      const usesChanged = savedUses !== usageShape(saved);
      savedUses = usageShape(saved);
      editor.sel = saved;
      savedBody = { ...savedBody, ...body };
      if (revision === editor.editRevision) editor.dirty = false;
      sayStatus(editor.dirty ? "workbench.client-records.changes-waiting-save" : "workbench.client-records.saved");
      clearUnfilled();
      titleEl.textContent = ruleTitle(editor.sel);
      // What the rule can now be used for follows what was saved: the save that finishes a rule is the one that makes it usable.
      renderPreview(editor.sel);
      paintTrial(editor.sel);
      if (usesChanged) void paintUses(editor.sel);
      showNote("", false);
      if (previous && Object.keys(body).length > 0 && typeof offerUndoAction === "function") {
        const revert = Object.fromEntries(Object.keys(body).map((key) => [key, previous[key]]));
        offerUndoAction(globalThis.t.text("workbench.client-records.saved"), editor.sel.name || "", async () => {
          const undone = await write("POST", "/api/functions/" + encodeURIComponent(savingId), revert);
          await loadList();
          remember(undone.function);
        });
      }
      return editor.sel;
    } catch (error) {
      if (editor.sel?.id === savingId) {
        sayStatus(
          (error as { code?: string } | null)?.code === "functions.would_become_incomplete"
            ? "workbench.client-records.not-saved-unfilled"
            : "workbench.client-records.not-saved-fix-issue-retry",
          true,
        );
        await loadList({ preserveForm: true }).catch(() => {});
      }
      throw error;
    }
  };
  const queueSave = () => {
    if (!editor.sel) return;
    const savingId = editor.sel.id;
    editor.dirty = true;
    editor.editRevision++;
    sayStatus("workbench.client-records.changes-waiting-save");
    clearTimeout(editor.saveTick);
    editor.saveTick = setTimeout(() => {
      void saveDraft().catch((error) => {
        if (editor.sel?.id === savingId) showNote(error, true);
      });
    }, 280);
  };
  const remember = (rec: Rule, origin?: { id: string; revision: number }) => {
    rememberRecord(rec);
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
    const listNote = bench.querySelector<HTMLElement>("[data-functions-list-note]");
    if (listNote) listNote.hidden = true;
    fillEditor(rec);
  };

  return { showNote, offerUndoAction, closeEditor, loadCatalog, loadList, isSaving, saveDraft, queueSave, remember };
}
