/**
 * Functions workbench, part of FUNCTIONS_CLIENT_FACTORY_SCRIPT joined in place: the editor, the list, loading and saving of rules.
 * A rule is live once saved (D-16): there is no draft, version or lock, and a save is not checked against an earlier read.
 */
export const FUNCTIONS_CLIENT_RECORDS_PART = `  /** The form as it was last filled from, or saved to, the selected rule: a save sends only what differs from it, so an edit made elsewhere to another field stays. */
  let savedBody = null;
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
    saveStatus.textContent = globalThis.t.text(fixed ? "workbench.client-records.plugin-rule-read-only" : "workbench.client-records.saves-automatically");
    bench.querySelector("[data-functions-kind-description]").textContent = prim(rec) === "noul"
      ? globalThis.t.text("workbench.client-records.yes-no-returns-probability-statement-such-whether-material")
      : prim(rec) === "score" ? globalThis.t.text("workbench.client-records.rating-returns-score-scale-such-urgency")
      : globalThis.t.text("workbench.client-records.choice-picks-one-results-such-follow-up-save");
    bench.setAttribute("data-expanded", "true");
    workspace.hidden = false;
    titleEl.textContent = rec.name;
    nameInput.value = rec.name;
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
      title.title = rec.name;
      title.textContent = rec.name;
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
      else if (!opts.preserveForm) { sel = next; titleEl.textContent = next.name; }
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
    const body = Object.fromEntries(Object.entries(form).filter(([field, value]) => JSON.stringify(value) !== JSON.stringify(savedBody?.[field])));
    const prev = savingById.get(rec.id) || null;
    const operation = (async () => {
      if (prev) await prev.catch(() => null);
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
  const persistDraft = async (savingId, body, revision) => {
    if (sel?.id === savingId) saveStatus.textContent = globalThis.t.text("workbench.client-records.saving");
    try {
      const payload = await write("POST", "/api/functions/" + encodeURIComponent(savingId), body);
      const saved = payload.function;
      rememberRecord(saved);
      if (sel?.id !== savingId) return saved;
      sel = saved;
      savedBody = { ...savedBody, ...body };
      if (revision === editRevision) dirty = false;
      saveStatus.textContent = dirty ? globalThis.t.text("workbench.client-records.changes-waiting-save") : globalThis.t.text("workbench.client-records.saved");
      titleEl.textContent = sel.name;
      // What the rule can now be used for follows what was saved: the save that finishes a rule is the one that makes it usable.
      renderPreview(sel); paintTrial(sel); void paintUses(sel);
      showNote("", false);
      return sel;
    } catch (error) {
      if (sel?.id === savingId) {
        saveStatus.textContent = globalThis.t.text(error?.code === "functions.would_become_incomplete" ? "workbench.client-records.not-saved-until-filled" : "workbench.client-records.not-saved-fix-issue-retry");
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
    saveStatus.textContent = globalThis.t.text("workbench.client-records.changes-waiting-save");
    clearTimeout(saveTick);
    saveTick = setTimeout(() => {
      void saveDraft().catch((error) => {
        // An edit that would leave a finished rule unfinished is said in the save status; the last saved rule stays in effect.
        if (sel?.id === savingId && error?.code !== "functions.would_become_incomplete") showNote(error, true);
      });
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
