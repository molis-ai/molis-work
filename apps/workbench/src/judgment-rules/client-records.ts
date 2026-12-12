/**
 * Functions workbench, part of FUNCTIONS_CLIENT_FACTORY_SCRIPT joined in place: the editor, the list, loading and saving of rules.
 * A rule is live once saved (D-16): there is no draft, version or lock, and a save is not checked against an earlier read.
 */
export const FUNCTIONS_CLIENT_RECORDS_PART = `  /** The form as it was last filled from, or saved to, the selected rule: a save sends only what differs from it, so an edit made elsewhere to another field stays. */
  const ruleTitle = rec => rec.name || globalThis.t.text("workbench.index.untitled");
  let savedBody = null;
  /** What the usages panel last drew from: the rule as saved, not the form being edited. */
  let savedUses = null;
  const SCENE_FIELDS = ["scene_id", "scene_version", "scene_provider_id"];
  /** The save status. Saving and saved are said quietly; an edit that was not saved wears the attention mark, so the two never look alike. */
  const sayStatus = (key, unsaved = false) => {
    saveStatus.classList.toggle("mw-status", unsaved);
    saveStatus.classList.toggle("mw-status--attention", unsaved);
    const label = document.createElement("span");
    label.textContent = globalThis.t.text(key);
    saveStatus.replaceChildren(label);
  };
  /** The inputs a rule needs before it can decide (saysWhatItDecides): the instructions, and each option's description or level. */
  const neededInputs = () => [promptInput, ...critEl.querySelectorAll("[data-choice-description], [data-score-level]")];
  const clearUnfilled = () => neededInputs().forEach((input) => input.removeAttribute("aria-invalid"));
  /** Marks what the form still lacks and says which part, for a save refused because the rule would no longer decide anything. */
  const unfilledNote = () => {
    const empty = neededInputs().filter((input) => !input.value.trim() && !input.dataset.endpoint);
    clearUnfilled();
    empty.forEach((input) => input.setAttribute("aria-invalid", "true"));
    return globalThis.t.text(empty.includes(promptInput) ? "workbench.client-records.unfilled-instructions"
      : prim(sel) === "score" ? "workbench.client-records.unfilled-levels" : "workbench.client-records.unfilled-option-descriptions");
  };
  const fillEditor = (rec) => {
    const switching = sel?.id !== rec.id;
    sel = rec;
    if (switching) {
      dirty = false;
      bench.querySelector("[data-functions-subject-details]").open = Boolean(rec.subject_kinds?.length);
      paletteInfo.open = false;
      setStep("look");
      paletteFind.value = "";
    }
    const fixed = Boolean(rec.declared_by);
    sayStatus(fixed ? "workbench.client-records.plugin-rule-read-only" : "workbench.client-records.saves-automatically");
    clearUnfilled();
    bench.querySelector("[data-functions-kind-description]").textContent = prim(rec) === "noul"
      ? globalThis.t.text("workbench.client-records.yes-no-returns-probability-statement-such-whether-material")
      : prim(rec) === "score" ? globalThis.t.text("workbench.client-records.rating-returns-score-scale-such-urgency")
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
    list.querySelectorAll("[data-function-id]").forEach((row) => {
      const on = row.dataset.functionId === rec.id;
      row.classList.toggle("is-selected", on);
      row.setAttribute("aria-selected", String(on));
    });
    savedBody = draftBody();
    savedUses = usageShape(rec);
  };
  const closeEditor = () => {
    sel = null;
    const next = page.address(); next.searchParams.delete("rule"); next.searchParams.delete("key");
    page.replace(next);
    bench.setAttribute("data-expanded", "false");
    workspace.hidden = true;
    list.querySelectorAll("[data-function-id]").forEach((row) => {
      row.classList.remove("is-selected");
      row.setAttribute("aria-selected", "false");
    });
  };
  const renderList = () => {
    keepListScroll(() => paintList());
  };
  const rememberRecord = (rec) => {
    records = records.some((item) => item.id === rec.id)
      ? records.map((item) => item.id === rec.id ? rec : item) : [rec, ...records];
    renderList();
  };
  const paintList = () => {
    empty.hidden = records.length > 0;
    rowsEl.replaceChildren();
    records.forEach((rec) => {
      const item = document.createElement("article");
      item.className = "mw-stage-item";
      const row = document.createElement("button");
      row.type = "button";
      row.className = "mw-stage-entry directory-list-row" + (sel?.id === rec.id ? " is-selected" : "");
      row.dataset.functionId = rec.id;
      row.setAttribute("aria-selected", String(sel?.id === rec.id));
      const leading = document.createElement("span");
      leading.className = "mw-stage-leading";
      const title = document.createElement("strong");
      title.title = ruleTitle(rec);
      title.textContent = ruleTitle(rec);
      leading.append(title);
      const primitive = rec.primitive === "noul" ? globalThis.t.text("workbench.client-records.yes-no") : rec.primitive === "score" ? globalThis.t.text("workbench.client-records.rating") : globalThis.t.text("workbench.client-records.choice");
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
    const payload = api ? await api("/api/functions/catalog", "GET") : await req("GET", "/api/functions/catalog");
    if (payload.catalog) cat = payload.catalog;
    const subjects = bench.querySelector("[data-functions-subject-list]");
    if (cat.subjects.length && subjects) {
      const checked = new Set(sel?.subject_kinds || readKinds());
      subjects.replaceChildren();
      cat.subjects.forEach((subject) => {
        const label = document.createElement("label");
        label.className = "functions-chip";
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
  const loadList = async (opts = {}) => {
    const seq = ++listSeq;
    const payload = await req("GET", "/api/functions");
    if (seq !== listSeq) return;
    records = payload.functions || [];
    renderList();
    if (!sel) return;
    const next = records.find((item) => item.id === sel.id);
    if (next) {
      if (opts.remount) fillEditor(next);
      else if (!opts.preserveForm) { sel = next; titleEl.textContent = ruleTitle(next); }
      return;
    }
    // Deleted elsewhere. A save that just failed keeps what you wrote on the page, with its note; otherwise the editor closes and says why.
    if (opts.preserveForm) return;
    closeEditor(); showNote(globalThis.t.text("workbench.client-records.rule-was-deleted"), false);
  };
  const draftBody = () => ({
    name: nameInput.value,
    function_key: keyInput.value,
    instructions: promptInput.value,
    criteria: readCriteria(),
    ...sceneRef(),
    subject_kinds: readKinds(),
    scene_map: sceneMap(),
    action_map: actionMap(),
  });
  const savingById = new Map();
  let saving = null;
  /** Saves what the form holds; saves of one rule go one after another, so the last one written is the last one made. */
  const saveDraft = async () => {
    clearTimeout(saveTick); saveTick = 0;
    const rec = sel, revision = editRevision;
    if (!rec) return rec;
    const form = draftBody();
    const base = savedBody;
    const prev = savingById.get(rec.id) || null;
    const operation = (async () => {
      const prior = prev && await prev.catch(() => null);
      const baseline = sel?.id === rec.id ? savedBody : prior || base;
      const changed = (field) => JSON.stringify(form[field]) !== JSON.stringify(baseline?.[field]);
      // The scene is one choice: its id, version and plugin go together, or a move to a scene of the same version would lose the version.
      const sceneChanged = SCENE_FIELDS.some(changed);
      const body = Object.fromEntries(Object.entries(form).filter(([field]) => changed(field) || (sceneChanged && SCENE_FIELDS.includes(field))));
      return persistDraft(rec.id, body, revision);
    })();
    savingById.set(rec.id, operation);
    saving = operation;
    try { return await operation; }
    finally {
      if (savingById.get(rec.id) === operation) savingById.delete(rec.id);
      if (saving === operation) saving = savingById.values().next().value || null;
    }
  };
  /** What "where it is used" depends on: whether the rule is in effect, its key, its use and what it can answer. Wording alone does not. */
  const usageShape = (rec) => JSON.stringify(rec && [saysWhatItDecides(rec), rec.function_key, rec.scene_id, rec.scene_version, rec.scene_provider_id,
    rec.primitive, rec.subject_kinds, rec.scene_map, rec.action_map, rec.primitive === "choice" ? rec.criteria.map(({ description: _said, ...option }) => option) : rec.criteria]);
  const persistDraft = async (savingId, body, revision) => {
    if (sel?.id === savingId) sayStatus("workbench.client-records.saving");
    const previous = savedBody ? { ...savedBody } : null;
    try {
      const payload = await write("POST", "/api/functions/" + encodeURIComponent(savingId), body);
      const saved = payload.function;
      rememberRecord(saved);
      if (sel?.id !== savingId) return saved;
      const usesChanged = savedUses !== usageShape(saved);
      savedUses = usageShape(saved);
      sel = saved;
      savedBody = { ...savedBody, ...body };
      if (revision === editRevision) dirty = false;
      sayStatus(dirty ? "workbench.client-records.changes-waiting-save" : "workbench.client-records.saved");
      clearUnfilled();
      titleEl.textContent = ruleTitle(sel);
      // What the rule can now be used for follows what was saved: the save that finishes a rule is the one that makes it usable.
      renderPreview(sel); paintTrial(sel);
      if (usesChanged) void paintUses(sel);
      showNote("", false);
      if (previous && Object.keys(body).length > 0 && typeof offerUndoAction === "function") {
        const revert = Object.fromEntries(Object.keys(body).map((key) => [key, previous[key]]));
        offerUndoAction(globalThis.t.text("workbench.client-records.saved"), sel.name || "", async () => {
          const undone = await write("POST", "/api/functions/" + encodeURIComponent(savingId), revert);
          await loadList();
          remember(undone.function);
        });
      }
      return sel;
    } catch (error) {
      if (sel?.id === savingId) {
        sayStatus(error?.code === "functions.would_become_incomplete" ? "workbench.client-records.not-saved-unfilled" : "workbench.client-records.not-saved-fix-issue-retry", true);
        await loadList({ preserveForm: true }).catch(() => {});
      }
      throw error;
    }
  };
  const queueSave = () => {
    if (!sel) return;
    const savingId = sel.id;
    dirty = true;
    editRevision++;
    sayStatus("workbench.client-records.changes-waiting-save");
    clearTimeout(saveTick);
    saveTick = setTimeout(() => {
      void saveDraft().catch((error) => { if (sel?.id === savingId) showNote(error, true); });
    }, 280);
  };
  const remember = (rec, origin) => {
    rememberRecord(rec);
    if (origin && sel?.id !== origin.id) return;
    if (origin && editRevision !== origin.revision) {
      sel = { ...sel, samples: rec.samples };
      renderSamples(sel); return;
    }
    const next = page.address(); next.searchParams.set("rule", rec.id); next.searchParams.delete("key");
    page.replace(next);
    const listNote = bench.querySelector("[data-functions-list-note]");
    if (listNote) listNote.hidden = true;
    fillEditor(rec);
  };
`;
