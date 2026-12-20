import type { JudgmentRuleRecord as Rule } from "@molis-ai/molis-work-contracts/modules/functions";
import type { Context } from "./context.js";
import type { Fields } from "./fields.js";
import type { View } from "./view.js";
import type { Records } from "./records.js";

export function bindEvents(context: Context, fields: Fields, view: View, records: Records) {
  const {
    editor,
    bench,
    page,
    rowsEl,
    empty,
    workspace,
    deleteBtn,
    copyBtn,
    form,
    promptInput,
    addCrit,
    critEl,
    samplesEl,
    sampleText,
    note,
    usagesEl,
    createBox,
    createForm,
    paletteFind,
    destKey,
    req,
    write,
    destOf,
    optionOf,
    optionTitle,
  } = context;
  const { prim, destRef, readKinds, readKeys, sceneMap, actionMap, readDefinition, addScoreRow, nextOptionKey, addChoice } = fields;
  const { paintPalette, renderMap, renderRoute, renderReleaseFacts, ruleRequest, paintUses, syncPanel, setStep } = view;
  const { showNote, offerUndoAction, closeEditor, loadCatalog, loadList, isSaving, saveDraft, queueSave, remember } = records;
  const getRule = async (id: string) => (await req("GET", "/api/functions/" + encodeURIComponent(id))).function;
  /** What the undo creates again under the deleted rule's key: its full content as the delete returned it, so whatever used the key picks it up. */
  const recreateBody = (rec: Rule) => ({
    definition: {
      name: rec.name,
      function_key: rec.function_key,
      primitive: rec.primitive || "choice",
      model: rec.model,
      instructions: rec.instructions,
      criteria: rec.criteria,
      scene_id: rec.scene_id ?? null,
      scene_version: rec.scene_version ?? null,
      scene_provider_id: rec.scene_provider_id ?? null,
      subject_kinds: rec.subject_kinds || [],
      scene_map: rec.scene_map || {},
      action_map: rec.action_map || {},
    },
    samples: (rec.samples || []).map((sample) => ({ id: sample.id, label: sample.label, input: sample.input })),
  });
  const offerUndo = (deleted: Rule) => {
    offerUndoAction(null, globalThis.t.text("workbench.client-events.rule-deleted-name", { name: deleted.name }), async () => {
      const payload = await write("POST", "/api/functions", recreateBody(deleted));
      await loadList();
      remember(payload.function);
    });
  };
  bench.addEventListener("molis-work:select-item", (event) => {
    const id = (event as CustomEvent<{ itemId: string }>).detail?.itemId;
    if (!id) {
      editor.selectSeq++;
      editor.openingId = null;
      return;
    }
    if (editor.sel?.id === id) {
      bench.setAttribute("data-expanded", "true");
      workspace.hidden = false;
      return;
    }
    if (editor.openingId === id) return;
    editor.openingId = id;
    const seq = ++editor.selectSeq;
    void (async () => {
      if (editor.sel && (editor.saveTick || isSaving() || editor.dirty)) {
        clearTimeout(editor.saveTick);
        editor.saveTick = undefined;
        await saveDraft();
      }
      await loadCatalog();
      const rec = await getRule(id);
      if (seq === editor.selectSeq) remember(rec);
    })()
      .catch((error) => {
        if (seq === editor.selectSeq) showNote(error, true);
      })
      .finally(() => {
        if (seq === editor.selectSeq) editor.openingId = null;
      });
  });
  const openCreate = () => {
    if (typeof createBox.showModal === "function") createBox.showModal();
    else createBox.setAttribute("open", "");
  };
  const closeCreate = () => {
    if (typeof createBox.close === "function") createBox.close();
    else createBox.removeAttribute("open");
  };

  bench.querySelector<HTMLElement>("[data-functions-new]")!.addEventListener("click", () => {
    showNote("", false);
    openCreate();
  });
  bench.querySelectorAll<HTMLElement>("[data-functions-create-close]").forEach((node) => {
    node.addEventListener("click", () => closeCreate());
  });
  let creating = false;
  createForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (creating) return;
    creating = true;
    const createNote = bench.querySelector<HTMLElement>("[data-functions-create-note]")!;
    createNote.textContent = "";
    const submitter = event.submitter as HTMLButtonElement | null;
    const primitive = submitter && submitter.value ? submitter.value : "choice";
    createForm.querySelectorAll("button").forEach((node) => {
      node.disabled = true;
    });
    try {
      if (editor.dirty || editor.saveTick || isSaving()) await saveDraft();
      const payload = await write("POST", "/api/functions", { primitive });
      closeCreate();
      await loadList();
      remember(payload.function);
    } catch (error) {
      molisWorkRequest.show(createNote, error, globalThis.t.text("workbench.client-events.could-not-save"));
    } finally {
      creating = false;
      createForm.querySelectorAll("button").forEach((node) => {
        node.disabled = false;
      });
    }
  });
  bench.querySelector<HTMLElement>("[data-functions-back]")!.addEventListener("click", async () => {
    try {
      if (editor.dirty || editor.saveTick || isSaving()) await saveDraft();
      closeEditor();
      await loadList();
    } catch (error) {
      showNote(error, true);
    }
  });
  deleteBtn.addEventListener("click", async () => {
    if (!editor.sel) return;
    const rec = editor.sel;
    deleteBtn.disabled = true;
    try {
      clearTimeout(editor.saveTick);
      editor.saveTick = undefined;
      if (editor.dirty || isSaving()) await saveDraft();
      const payload = await write("POST", "/api/functions/" + encodeURIComponent(rec.id) + "/delete", {});
      if (editor.sel?.id === rec.id) closeEditor();
      await loadList();
      offerUndo(payload.function);
    } catch (error) {
      if (editor.sel?.id === rec.id) showNote(error, true);
    } finally {
      deleteBtn.disabled = false;
    }
  });
  /** A rule a plugin declared stays as declared; a person who wants it different saves a rule of their own from it, under a key not yet taken. */
  copyBtn.addEventListener("click", async () => {
    if (!editor.sel) return;
    const rec = editor.sel;
    const taken = new Set(editor.records.map((item) => item.function_key));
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
    } catch (error) {
      if (editor.sel?.id === rec.id) showNote(error, true);
    } finally {
      copyBtn.disabled = false;
    }
  });
  addCrit.addEventListener("click", () => {
    if (!editor.sel) return;
    if (prim(editor.sel) === "score") addScoreRow("");
    else if (prim(editor.sel) === "choice") addChoice(nextOptionKey(), "");
    paintPalette(editor.sel);
    renderMap(editor.sel);
    queueSave();
  });
  usagesEl?.addEventListener("click", async (event) => {
    const btnEl = (event.target as Element).closest<HTMLButtonElement>("[data-functions-scene-bind]")!;
    const args = btnEl && editor.configReads.get(btnEl);
    if (!args || btnEl.disabled || editor.sel?.id !== args.id) return;
    const rec = editor.sel;
    const hadFocus = document.activeElement === btnEl;
    const atIndex = [...usagesEl.querySelectorAll<HTMLButtonElement>("[data-functions-scene-bind]")].indexOf(btnEl);
    const restoreBindFocus = () => {
      if (!hadFocus) return;
      const buttons = [...usagesEl.querySelectorAll<HTMLButtonElement>("[data-functions-scene-bind]")];
      (buttons[atIndex] ?? buttons[buttons.length - 1])?.focus({ preventScroll: true });
    };
    btnEl.disabled = true;
    try {
      await ruleRequest(rec, "configure", "POST", args);
      if (editor.sel?.id === rec.id) { await paintUses(editor.sel); restoreBindFocus(); }
    } catch (error) {
      if (editor.sel?.id !== rec.id) return;
      await paintUses(editor.sel);
      if (editor.sel?.id !== rec.id) return;
      restoreBindFocus();
      const status = document.createElement("p");
      status.setAttribute("role", "alert");
      molisWorkRequest.show(status, error, globalThis.t.text("workbench.client-events.settings-weren-t-saved-please-retry"));
      usagesEl.append(status);
    }
  });
  bench.querySelector<HTMLElement>("[data-functions-destinations]")!.addEventListener("click", (event) => {
    const btnEl = (event.target as Element).closest<HTMLButtonElement>("[data-functions-destination]");
    if (!btnEl || !editor.sel || btnEl.disabled) return;
    const dst = btnEl.dataset.functionsDestination || "";
    if (prim(editor.sel) === "score" && dst && dst !== "agent.mcp") {
      showNote(globalThis.t.text("workbench.client-events.score-only-for-agent"), true);
      return;
    }
    const ref = destRef(btnEl);
    if (
      dst === (editor.sel.scene_id || "") &&
      ref.scene_version === (editor.sel.scene_version || null) &&
      ref.scene_provider_id === (editor.sel.scene_provider_id || null)
    )
      return;
    const nextDest = destOf(dst, { ...editor.sel, ...ref });
    let nextSceneMap = dst && dst !== "agent.mcp" ? editor.sel.scene_map || {} : {};
    if (
      prim(editor.sel) === "noul" &&
      nextDest?.kind === "event" &&
      (nextDest.option_ids || []).length >= 2 &&
      !nextSceneMap.true &&
      !nextSceneMap.false
    ) {
      const availableOpts = (nextDest.option_ids || []).filter((id) => optionOf(id, dst).availability?.available !== false);
      if (availableOpts.length >= 2) {
        nextSceneMap = { true: availableOpts[0], false: availableOpts[1] };
      }
    }
    editor.sel = {
      ...editor.sel,
      ...ref,
      scene_map: nextSceneMap,
      action_map: dst === "agent.mcp" ? editor.sel.action_map || {} : {},
    };
    renderRoute(editor.sel);
    syncPanel();
    renderReleaseFacts(editor.sel);
    void paintUses(editor.sel);
    queueSave();
  });
  paletteFind.addEventListener("input", () => {
    if (editor.sel) paintPalette(editor.sel);
  });
  form.addEventListener("submit", (event) => event.preventDefault());
  form.addEventListener("input", (event) => {
    if ((event.target as Element).matches("[data-functions-palette-search], [data-functions-preview-input]")) return;
    if ((event.target as Element).matches("[data-choice-key], [data-choice-description]")) {
      if (editor.sel) renderMap({ ...editor.sel, ...readDefinition(), scene_map: sceneMap(), action_map: actionMap() });
    }
    queueSave();
  });
  form.addEventListener("change", (event) => {
    if ((event.target as Element).matches("[data-functions-source]")) {
      if (editor.sel) {
        editor.sel = { ...editor.sel, subject_kinds: readKinds(), scene_map: sceneMap(), action_map: actionMap() };
        renderRoute(editor.sel);
        syncPanel();
      }
    }
    if ((event.target as Element).matches("[data-map-key]") && editor.sel) {
      editor.sel = { ...editor.sel, scene_map: sceneMap(), action_map: actionMap(), ...readDefinition() };
      void paintUses(editor.sel);
    }
    queueSave();
  });
  form.addEventListener("click", (event) => {
    const paletteAdd = (event.target as Element).closest<HTMLElement>("[data-palette-add]");
    if (paletteAdd && editor.sel && prim(editor.sel) === "choice") {
      const hadFocus = document.activeElement === paletteAdd;
      const allAdds = [...form.querySelectorAll<HTMLButtonElement>("[data-palette-add]")];
      const atIndex = allAdds.indexOf(paletteAdd as HTMLButtonElement);
      const beh = optionOf(paletteAdd.dataset.paletteAdd!);
      const actions = actionMap();
      editor.sel = { ...editor.sel, scene_map: sceneMap(), action_map: actions };
      if (beh.action_ref && destKey() === "agent.mcp") actions[beh.option_id] = beh.action_ref;
      if (!readKeys().includes(beh.option_id)) {
        addChoice(beh.option_id, optionTitle(beh));
      }
      paintPalette(editor.sel);
      renderMap(editor.sel);
      if (hadFocus) {
        const nextAdds = [...form.querySelectorAll<HTMLButtonElement>("[data-palette-add]:not(:disabled)")];
        (nextAdds[atIndex] ?? nextAdds[nextAdds.length - 1] ?? paletteFind)?.focus({ preventScroll: true });
      }
      queueSave();
      return;
    }
    const removeChoice = (event.target as Element).closest<HTMLElement>("[data-choice-remove]");
    if (removeChoice && editor.sel) {
      if (critEl.querySelectorAll<HTMLElement>("[data-choice-row]").length < 3) {
        showNote(globalThis.t.text("workbench.client-events.choice-needs-least-two-options"), true);
        return;
      }
      const hadFocus = document.activeElement === removeChoice;
      const atIndex = [...critEl.querySelectorAll<HTMLElement>("[data-choice-remove]")].indexOf(removeChoice);
      removeChoice.closest<HTMLElement>("[data-choice-row]")!.remove();
      paintPalette(editor.sel);
      renderMap(editor.sel);
      if (hadFocus) {
        const left = [...critEl.querySelectorAll<HTMLElement>("[data-choice-remove]")];
        (left[atIndex] ?? left[left.length - 1] ?? addCrit)?.focus({ preventScroll: true });
      }
      queueSave();
      return;
    }
    const removeScore = (event.target as Element).closest<HTMLElement>("[data-score-remove]");
    if (removeScore && editor.sel) {
      if (critEl.querySelectorAll<HTMLInputElement>("[data-score-level]").length < 3) {
        showNote(globalThis.t.text("workbench.client-events.score-needs-least-two-levels"), true);
        return;
      }
      const hadFocus = document.activeElement === removeScore;
      const atIndex = [...critEl.querySelectorAll<HTMLElement>("[data-score-remove]")].indexOf(removeScore);
      removeScore.closest<HTMLElement>(".capabilities-criterion")!.remove();
      [...critEl.querySelectorAll<HTMLElement>("[data-score-index]")].forEach((node, index) => {
        node.textContent = String(index);
      });
      if (hadFocus) {
        const left = [...critEl.querySelectorAll<HTMLElement>("[data-score-remove]")];
        (left[atIndex] ?? left[left.length - 1] ?? addCrit)?.focus({ preventScroll: true });
      }
      queueSave();
    }
  });
  samplesEl.addEventListener("click", async (event) => {
    const load = (event.target as Element).closest<HTMLElement>("[data-sample-load]")!;
    const remove = (event.target as Element).closest<HTMLElement>("[data-sample-remove]")!;
    const row = (event.target as Element).closest<HTMLElement>("[data-sample-id]");
    if (!row || !editor.sel) return;
    const sample = (editor.sel.samples || []).find((item) => item.id === row.dataset.sampleId);
    if (load && sample) sampleText.value = sample.input || "";
    if (remove) {
      const origin = { id: editor.sel.id, revision: editor.editRevision };
      const removedSample = sample ? { input: sample.input || "", ...(sample.label ? { label: sample.label } : {}) } : null;
      try {
        await saveDraft();
        if (editor.sel?.id !== origin.id) return;
        const payload = await write("POST", "/api/functions/" + encodeURIComponent(origin.id) + "/samples/delete", {
          sample_id: row.dataset.sampleId,
        });
        remember(payload.function, origin);
        if (removedSample) {
          offerUndoAction(globalThis.t.text("common.control.undo"), removedSample.label || removedSample.input, async () => {
            const restored = await write("POST", "/api/functions/" + encodeURIComponent(origin.id) + "/samples", removedSample);
            remember(restored.function, { id: origin.id, revision: editor.editRevision });
          });
        }
      } catch (error) {
        if (editor.sel?.id === origin.id) showNote(error, true);
      }
    }
  });
  bench.querySelector<HTMLButtonElement>("[data-functions-save-sample]")!.addEventListener("click", async () => {
    if (!editor.sel) return;
    const origin = { id: editor.sel.id, revision: editor.editRevision },
      input = sampleText.value;
    try {
      await saveDraft();
      const payload = await write("POST", "/api/functions/" + encodeURIComponent(origin.id) + "/samples", { input });
      remember(payload.function, origin);
    } catch (error) {
      if (editor.sel?.id === origin.id) showNote(error, true);
    }
  });
  let previewing = false;
  const previewBtn = bench.querySelector<HTMLButtonElement>("[data-functions-preview]")!;
  previewBtn.addEventListener("click", async () => {
    if (!editor.sel || previewing) return;
    const previewId = editor.sel.id;
    previewing = true;
    bench.querySelectorAll<HTMLElement>("[data-functions-col=look], [data-functions-col=fn]").forEach((node) => {
      node.inert = true;
    });
    previewBtn.disabled = true;
    previewBtn.textContent = globalThis.t.text("workbench.client-events.testing");
    showNote(globalThis.t.text("workbench.client-events.requesting-judgment-usually-takes-few-seconds"), false);
    try {
      await saveDraft();
      if (editor.sel?.id !== previewId) return;
      const payload = await write("POST", "/api/functions/" + encodeURIComponent(previewId) + "/preview", {
        input: sampleText.value,
      });
      if (editor.sel?.id !== previewId) return;
      remember(payload.function);
    } catch (error) {
      if (editor.sel?.id === previewId) {
        const { code } = error as { code?: string };
        // The trial runs only on what is saved: a draft that cannot be saved is not tried, and the step that lacks something opens again.
        if (code === "functions.would_become_incomplete" || (code === "functions.invalid" && !promptInput.value.trim()))
          setStep("fn", true);
        showNote(error, true);
        if (code === "functions.provider_not_configured" || code === "actions.connection_required") {
          const link = document.createElement("a");
          const connection = new URL("/settings/connections", location.origin);
          connection.searchParams.set("connector", "model-api");
          const current = page.address();
          if (current.searchParams.has("project")) connection.searchParams.set("project", current.searchParams.get("project")!);
          link.href = connection.pathname + connection.search;
          link.textContent = globalThis.t.text("workbench.client-events.connect-judgment-service");
          note.append(document.createTextNode(" "), link);
        }
      }
    } finally {
      previewing = false;
      bench.querySelectorAll<HTMLElement>("[data-functions-col=look], [data-functions-col=fn]").forEach((node) => {
        node.inert = false;
      });
      previewBtn.disabled = false;
      previewBtn.textContent = globalThis.t.text("workbench.client-events.preview");
    }
  });
  const load = () =>
    loadCatalog()
      .then(() => loadList())
      .catch((error) => {
        empty.hidden = false;
        molisWorkRequest.show(empty.querySelector("p")!, error, globalThis.t.text("workbench.client-events.request-failed"));
        if (!empty.querySelector("button")) {
          const retry = document.createElement("button");
          retry.type = "button";
          retry.className = "mw-btn mw-btn--secondary";
          retry.textContent = globalThis.t.text("workbench.client-events.reload");
          retry.addEventListener("click", () => {
            retry.remove();
            void load();
          });
          empty.append(retry);
        }
      });
  rowsEl.addEventListener("click", (event) => {
    const row = (event.target as Element).closest<HTMLElement>("[data-function-id]");
    if (!row) return;
    bench.dispatchEvent(new CustomEvent("molis-work:select-item", { detail: { itemId: row.dataset.functionId } }));
  });
  void load().then(() => {
    const params = page.address().searchParams;
    const id = params.get("rule") || editor.records.find((rec) => rec.function_key === params.get("key"))?.id;
    if (id) bench.dispatchEvent(new CustomEvent("molis-work:select-item", { detail: { itemId: id } }));
    else if (params.get("key"))
      showNote(globalThis.t.text("workbench.client-events.judgment-rule-could-not-be-found-choose-another"), true);
  });
}
