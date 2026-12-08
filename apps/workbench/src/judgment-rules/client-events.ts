/**
 * Functions workbench, part of FUNCTIONS_CLIENT_FACTORY_SCRIPT joined in place: event wiring, trial runs, delete with undo and the first load.
 * A rule is live once saved (D-16), so there is no publish step, and deleting is undone from the list rather than confirmed first.
 */
export const FUNCTIONS_CLIENT_EVENTS_PART = `  const getRule = async (id) => (await req("GET", "/api/functions/" + encodeURIComponent(id))).function;
  /** What the undo creates again under the deleted rule's key: its full content as the delete returned it, so whatever used the key picks it up. */
  const recreateBody = (rec) => ({ definition: {
    name: rec.name, function_key: rec.function_key, primitive: rec.primitive || "choice", model: rec.model, instructions: rec.instructions,
    criteria: rec.criteria, scene_id: rec.scene_id ?? null, scene_version: rec.scene_version ?? null, scene_provider_id: rec.scene_provider_id ?? null,
    subject_kinds: rec.subject_kinds || [], scene_map: rec.scene_map || {}, action_map: rec.action_map || {},
  }, samples: (rec.samples || []).map((sample) => ({ id: sample.id, label: sample.label, input: sample.input })) });
  const offerUndoAction = (title, message, revert) => {
    const alert = bench.querySelector("template[data-functions-undo-alert]").content.firstElementChild.cloneNode(true);
    const strong = alert.querySelector("strong");
    if (strong && title) strong.textContent = title;
    const body = alert.querySelector("p");
    if (body) body.textContent = message;
    const undo = alert.querySelector("[data-functions-undo-act]");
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
  const offerUndo = (deleted) => {
    offerUndoAction(null, globalThis.t.text("workbench.client-events.rule-deleted-name", { name: deleted.name }), async () => {
      const payload = await write("POST", "/api/functions", recreateBody(deleted));
      await loadList();
      remember(payload.function);
    });
  };
  bench.addEventListener("molis-work:select-item", (event) => {
    const id = event.detail?.itemId;
    if (!id) { selectSeq++; openingId = null; return; }
    if (sel?.id === id) {
      bench.setAttribute("data-expanded", "true"); workspace.hidden = false; return;
    }
    if (openingId === id) return;
    openingId = id;
    const seq = ++selectSeq;
    void (async () => {
      if (sel && (saveTick || saving || dirty)) { clearTimeout(saveTick); saveTick = 0; await saveDraft(); }
      await loadCatalog();
      const rec = await getRule(id);
      if (seq === selectSeq) remember(rec);
    })().catch((error) => { if (seq === selectSeq) showNote(error, true); })
      .finally(() => { if (seq === selectSeq) openingId = null; });
  });
  const openCreate = () => {
    if (typeof createBox.showModal === "function") createBox.showModal();
    else createBox.setAttribute("open", "");
  };
  const closeCreate = () => {
    if (typeof createBox.close === "function") createBox.close();
    else createBox.removeAttribute("open");
  };

  bench.querySelector("[data-functions-new]").addEventListener("click", () => {
    showNote("", false);
    openCreate();
  });
  bench.querySelectorAll("[data-functions-create-close]").forEach((node) => {
    node.addEventListener("click", () => closeCreate());
  });
  let creating = false;
  createForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (creating) return;
    creating = true;
    const createNote = bench.querySelector("[data-functions-create-note]");
    createNote.textContent = "";
    const submitter = event.submitter;
    const primitive = submitter && submitter.value ? submitter.value : "choice";
    createForm.querySelectorAll("button").forEach((node) => { node.disabled = true; });
    try {
      if (dirty || saveTick || saving) await saveDraft();
      const payload = await write("POST", "/api/functions", { primitive });
      closeCreate();
      await loadList();
      remember(payload.function);
    } catch (error) {
      molisWorkRequest.show(createNote,error,globalThis.t.text("workbench.client-events.could-not-save"));
    } finally {
      creating = false;
      createForm.querySelectorAll("button").forEach((node) => { node.disabled = false; });
    }
  });
  bench.querySelector("[data-functions-back]").addEventListener("click", async () => {
    try {
      if (dirty || saveTick || saving) await saveDraft();
      closeEditor();
      await loadList();
    } catch (error) { showNote(error, true); }
  });
  deleteBtn.addEventListener("click", async () => {
    if (!sel) return;
    const rec = sel;
    deleteBtn.disabled = true;
    try {
      clearTimeout(saveTick); saveTick = 0;
      if (dirty || saving) await saveDraft();
      const payload = await write("POST", "/api/functions/" + encodeURIComponent(rec.id) + "/delete", {});
      if (sel?.id === rec.id) closeEditor();
      await loadList();
      offerUndo(payload.function);
    } catch (error) { if (sel?.id === rec.id) showNote(error, true); }
    finally { deleteBtn.disabled = false; }
  });
  /** A rule a plugin declared stays as declared; a person who wants it different saves a rule of their own from it, under a key not yet taken. */
  copyBtn.addEventListener("click", async () => {
    if (!sel) return;
    const rec = sel;
    const taken = new Set(records.map((item) => item.function_key));
    let key = rec.function_key + "_mine";
    for (let n = 2; taken.has(key); n += 1) key = rec.function_key + "_mine_" + n;
    const body = recreateBody(rec);
    body.definition.name = globalThis.t.text("workbench.client-events.own-copy-name", { name: rec.name });
    body.definition.function_key = key;
    copyBtn.disabled = true;
    try {
      const payload = await write("POST", "/api/functions", body);
      await loadList();
      remember(payload.function);
    } catch (error) { if (sel?.id === rec.id) showNote(error, true); }
    finally { copyBtn.disabled = false; }
  });
  addCrit.addEventListener("click", () => {
    if (!sel) return;
    if (prim(sel) === "score") addScoreRow("");
    else if (prim(sel) === "choice") addChoice(nextOptionKey(), "");
    paintPalette(sel);
    renderMap(sel);
    queueSave();
  });
  usagesEl?.addEventListener("click", async (event) => {
    const btnEl = event.target.closest("[data-functions-scene-bind]");
    const args = btnEl && configReads.get(btnEl);
    if (!args || btnEl.disabled || sel?.id !== args.id) return;
    const rec = sel;
    btnEl.disabled = true;
    try {
      await ruleRequest(rec, "configure", "POST", args);
      if (sel?.id === rec.id) await paintUses(sel);
    } catch (error) {
      if (sel?.id !== rec.id) return;
      await paintUses(sel);
      if (sel?.id !== rec.id) return;
      const status = document.createElement("p"); status.setAttribute("role", "alert");
      molisWorkRequest.show(status,error,globalThis.t.text("workbench.client-events.settings-weren-t-saved-please-retry")); usagesEl.append(status);
    }
  });
  bench.querySelector("[data-functions-destinations]").addEventListener("click", (event) => {
    const btnEl = event.target.closest("[data-functions-destination]");
    if (!btnEl || !sel || btnEl.disabled) return;
    const dst = btnEl.dataset.functionsDestination || "";
    if (prim(sel) === "score" && dst && dst !== "agent.mcp") {
      showNote(globalThis.t.text("workbench.client-events.score-only-for-agent"), true);
      return;
    }
    const ref = destRef(btnEl);
    if (dst === (sel.scene_id || "") && ref.scene_version === (sel.scene_version || null)
      && ref.scene_provider_id === (sel.scene_provider_id || null)) return;
    const nextDest = destOf(dst, { ...sel, ...ref });
    let nextSceneMap = dst && dst !== "agent.mcp" ? (sel.scene_map || {}) : {};
    if (prim(sel) === "noul" && nextDest?.kind === "event" && (nextDest.option_ids || []).length >= 2 && !nextSceneMap.true && !nextSceneMap.false) {
      const availableOpts = (nextDest.option_ids || []).filter((id) => optionOf(id, dst).availability?.available !== false);
      if (availableOpts.length >= 2) {
        nextSceneMap = { true: availableOpts[0], false: availableOpts[1] };
      }
    }
    sel = {
      ...sel,
      ...ref,
      scene_map: nextSceneMap,
      action_map: dst === "agent.mcp" ? (sel.action_map || {}) : {},
    };
    renderRoute(sel);
    syncPanel();
    renderReleaseFacts(sel);
    void paintUses(sel);
    queueSave();
  });
  paletteFind.addEventListener("input", () => { if (sel) paintPalette(sel); });
  form.addEventListener("submit", (event) => event.preventDefault());
  form.addEventListener("input", (event) => {
    if (event.target.matches("[data-functions-palette-search], [data-functions-preview-input]")) return;
    if (event.target.matches("[data-choice-key], [data-choice-description]")) {
      if (sel) renderMap({ ...sel, criteria: readCriteria(), scene_map: sceneMap(), action_map: actionMap() });
    }
    queueSave();
  });
  form.addEventListener("change", (event) => {
    if (event.target.matches("[data-functions-source]")) {
      if (sel) {
        sel = { ...sel, subject_kinds: readKinds(), scene_map: sceneMap(), action_map: actionMap() };
        renderRoute(sel);
        syncPanel();
      }
    }
    if (event.target.matches("[data-map-key]") && sel) {
      sel = { ...sel, scene_map: sceneMap(), action_map: actionMap(), criteria: readCriteria() };
      void paintUses(sel);
    }
    queueSave();
  });
  form.addEventListener("click", (event) => {
    const paletteAdd = event.target.closest("[data-palette-add]");
    if (paletteAdd && sel && prim(sel) === "choice") {
      const beh = optionOf(paletteAdd.dataset.paletteAdd);
      sel = { ...sel, scene_map: sceneMap(), action_map: actionMap() };
      if (beh.action_ref && destKey() === "agent.mcp") sel.action_map[beh.option_id] = beh.action_ref;
      if (!readKeys().includes(beh.option_id)) {
        addChoice(beh.option_id, optionTitle(beh));
      }
      paintPalette(sel);
      renderMap(sel);
      queueSave();
      return;
    }
    const removeChoice = event.target.closest("[data-choice-remove]");
    if (removeChoice && sel) {
      if (critEl.querySelectorAll("[data-choice-row]").length < 3) {
        showNote(globalThis.t.text("workbench.client-events.choice-needs-least-two-options"), true);
        return;
      }
      removeChoice.closest("[data-choice-row]").remove();
      paintPalette(sel);
      renderMap(sel);
      queueSave();
      return;
    }
    const removeScore = event.target.closest("[data-score-remove]");
    if (removeScore && sel) {
      if (critEl.querySelectorAll("[data-score-level]").length < 3) {
        showNote(globalThis.t.text("workbench.client-events.score-needs-least-two-levels"), true);
        return;
      }
      removeScore.closest(".functions-criterion").remove();
      [...critEl.querySelectorAll("[data-score-index]")].forEach((node, index) => { node.textContent = String(index); });
      queueSave();
    }
  });
  samplesEl.addEventListener("click", async (event) => {
    const load = event.target.closest("[data-sample-load]");
    const remove = event.target.closest("[data-sample-remove]");
    const row = event.target.closest("[data-sample-id]");
    if (!row || !sel) return;
    const sample = (sel.samples || []).find((item) => item.id === row.dataset.sampleId);
    if (load && sample) sampleText.value = sample.input || "";
    if (remove) {
      const origin = { id: sel.id, revision: editRevision };
      const removedSample = sample ? { input: sample.input || "", ...(sample.label ? { label: sample.label } : {}) } : null;
      try {
        await saveDraft();
        if (sel?.id !== origin.id) return;
        const payload = await write("POST", "/api/functions/" + encodeURIComponent(origin.id) + "/samples/delete", { sample_id: row.dataset.sampleId });
        remember(payload.function, origin);
        if (removedSample) {
          offerUndoAction(globalThis.t.text("common.control.undo"), removedSample.label || removedSample.input.slice(0, 60), async () => {
            const restored = await write("POST", "/api/functions/" + encodeURIComponent(origin.id) + "/samples", removedSample);
            remember(restored.function, { id: origin.id, revision: editRevision });
          });
        }
      } catch (error) { if (sel?.id === origin.id) showNote(error, true); }
    }
  });
  bench.querySelector("[data-functions-save-sample]").addEventListener("click", async () => {
    if (!sel) return;
    const origin = { id: sel.id, revision: editRevision }, input = sampleText.value;
    try {
      await saveDraft();
      const payload = await write("POST", "/api/functions/" + encodeURIComponent(origin.id) + "/samples", { input });
      remember(payload.function, origin);
    } catch (error) { if (sel?.id === origin.id) showNote(error, true); }
  });
  let previewing = false;
  const previewBtn = bench.querySelector("[data-functions-preview]");
  previewBtn.addEventListener("click", async () => {
    if (!sel || previewing) return;
    const previewId = sel.id;
    previewing = true;
    bench.querySelectorAll("[data-functions-col=look], [data-functions-col=fn]").forEach((node) => { node.inert = true; });
    previewBtn.disabled = true;
    previewBtn.textContent = globalThis.t.text("workbench.client-events.testing");
    showNote(globalThis.t.text("workbench.client-events.requesting-judgment-usually-takes-few-seconds"), false);
    try {
      await saveDraft();
      if (sel?.id !== previewId) return;
      const payload = await write("POST", "/api/functions/" + encodeURIComponent(previewId) + "/preview", { input: sampleText.value });
      if (sel?.id !== previewId) return;
      remember(payload.function);
    } catch (error) {
      if (sel?.id === previewId) {
        // The trial runs only on what is saved: a draft that cannot be saved is not tried, and the step that lacks something opens again.
        if (error.code === "functions.would_become_incomplete" || (error.code === "functions.invalid" && !promptInput.value.trim())) setStep("fn", true);
        showNote(error, true);
        if (error.code === "functions.provider_not_configured" || error.code === "actions.connection_required") {
          const link = document.createElement("a");
          const connection = new URL("/settings/connections", location.origin);
          connection.searchParams.set("connector", "model-api");
          const current = page.address();
          if (current.searchParams.has("project")) connection.searchParams.set("project", current.searchParams.get("project"));
          link.href = connection.pathname + connection.search;
          link.textContent = globalThis.t.text("workbench.client-events.connect-judgment-service");
          note.append(document.createTextNode(" "), link);
        }
      }
    } finally {
      previewing = false;
      bench.querySelectorAll("[data-functions-col=look], [data-functions-col=fn]").forEach((node) => { node.inert = false; });
      previewBtn.disabled = false;
      previewBtn.textContent = globalThis.t.text("workbench.client-events.preview");
    }
  });
  const load = () => loadCatalog().then(loadList).catch((error) => {
    empty.hidden = false;
    molisWorkRequest.show(empty.querySelector("p"),error,globalThis.t.text("workbench.client-events.request-failed"));
    let retry = empty.querySelector("button");
    if (!retry) {
      retry = document.createElement("button");
      retry.type = "button";
      retry.className = "mw-btn mw-btn--secondary";
      retry.textContent = globalThis.t.text("workbench.client-events.reload");
      retry.addEventListener("click", () => { retry.remove(); void load(); });
      empty.append(retry);
    }
  });
  rowsEl.addEventListener("click", (event) => {
    const row = event.target.closest("[data-function-id]");
    if (!row) return;
    bench.dispatchEvent(new CustomEvent("molis-work:select-item", { detail: { itemId: row.dataset.functionId } }));
  });
  void load().then(() => {
    const params = page.address().searchParams;
    const id = params.get("rule") || records.find(rec => rec.function_key === params.get("key"))?.id;
    if (id) bench.dispatchEvent(new CustomEvent("molis-work:select-item", { detail: { itemId: id } }));
    else if (params.get("key")) showNote(globalThis.t.text("workbench.client-events.judgment-rule-could-not-be-found-choose-another"), true);
  });
}
`;
